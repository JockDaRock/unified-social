import fs from "node:fs";
import path from "node:path";
import Fastify from "fastify";
import swagger from "@fastify/swagger";
import fastifyStatic from "@fastify/static";
import {
  isAllowedHost,
  isAllowedOrigin,
  isPrivateAddress,
  lanHostCheck,
  tokenMatches,
} from "./security.js";
import {
  resolvePrincipal,
  resolveWorkspaceId,
  agentAllowed,
  parseCookies,
  sessionCookieName,
} from "./auth.js";
import { auditContext, permissions } from "@unified-social/core";
import { routeCap } from "./route-caps.js";
import { HttpError } from "./services/http-errors.js";
import crypto from "node:crypto";
import { createServices } from "./services/index.js";
import { errorHandler } from "./services/http-errors.js";
import { systemRoutes, usageRoutes } from "./routes/system.js";
import { setupRoutes } from "./routes/setup.js";
import { accountRoutes } from "./routes/accounts.js";
import { settingsRoutes } from "./routes/settings.js";
import { postRoutes } from "./routes/posts.js";
import { campaignRoutes } from "./routes/campaigns.js";
import { userAnalyticsRoutes } from "./routes/user-analytics.js";
import { inboxRoutes } from "./routes/inbox.js";
import { discoverRoutes } from "./routes/discover.js";
import { assistRoutes } from "./routes/assist.js";
import { oauthCallbackRoutes } from "./routes/oauth-callback.js";
import { workspaceRoutes } from "./routes/workspaces.js";
import { networkRoutes } from "./routes/network.js";
import { mediaRoutes } from "./routes/media.js";
import { userRoutes } from "./routes/users.js";
import { publicMediaRoutes } from "./routes/public-media.js";
import { localTls, startHttpsRedirectListener } from "./local-tls.js";
import { standbyFetch } from "./standby.js";

export { createServices } from "./services/index.js";
export { createUsersService } from "./services/users.js";
export { standbyRequested, standbyFetch, applyInternetEnv, StandbyError } from "./standby.js";
export const VERSION = "0.2.0";
const PUBLIC_PATHS = new Set([
  "/v1/health",
  "/v1/openapi.json",
  "/v1/network/cert.pem",
  "/v1/pairing/claim",
]);
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const PROXY_HEADERS = [
  "x-forwarded-for",
  "x-forwarded-host",
  "forwarded",
  "cf-connecting-ip",
  "x-real-ip",
];
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const lockedOut = (reply, wait) =>
  reply
    .code(429)
    .header("retry-after", String(wait))
    .send({
      error: "locked_out",
      message: `Too many failed sign-in attempts from this address. Try again in ${Math.ceil(wait / 60)} minute(s).`,
    });

/** The configured public URL (https only), or null. */
export function internetUrl(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password ? u : null;
  } catch {
    return null;
  }
}

/** Security headers for remote listeners (HSTS on the internet listener). */
function securityHeaders(reply, hsts) {
  reply.header("x-frame-options", "DENY");
  reply.header("x-content-type-options", "nosniff");
  reply.header("referrer-policy", "no-referrer");
  if (hsts) reply.header("strict-transport-security", "max-age=31536000");
}

/**
 * Internet-mode request checks: HTTPS (directly or X-Forwarded-Proto from a trusted proxy), Host
 * equal to the public URL's host, and Origin (when sent) equal to the public origin.
 * @returns {{ status: number, body: object } | null}
 */
export function internetProblem(
  req,
  pub,
  uiOrigin = null,
  trustGatewayHttp = false,
  trustGatewayHost = false,
) {
  if (!pub)
    return {
      status: 503,
      body: {
        error: "internet_not_configured",
        message: "Internet mode needs an https publicUrl.",
      },
    };
  if (req.protocol !== "https" && !trustGatewayHttp)
    return {
      status: 403,
      body: {
        error: "https_required",
        message: "Internet mode only accepts HTTPS (directly or via a trusted reverse proxy).",
      },
    };
  const host = String(req.host ?? req.headers.host ?? "").toLowerCase();
  if (
    !trustGatewayHost &&
    host !== pub.host.toLowerCase() &&
    host !== `${pub.hostname.toLowerCase()}:443`
  )
    return {
      status: 403,
      body: { error: "forbidden_host", message: `Use ${pub.origin}` },
    };
  const origin = req.headers.origin;
  if (origin && origin !== pub.origin && origin !== uiOrigin)
    return {
      status: 403,
      body: { error: "forbidden_origin", message: "Cross-origin requests are not allowed" },
    };
  return null;
}

export const AGENT_KEYS_OFF_MESSAGE =
  "Agent keys and other non-personal tokens are turned off over the internet on this installation. Use a personal token instead (Authorization: Bearer usp_...; create one under your profile > Personal tokens), the same one your MCP connection uses.";

const PC_ONLY_MESSAGE =
  "This only works on the PC running Unified Social. Connecting accounts (OAuth sign-ins) must return to localhost on the PC, and network settings, pairing codes and other devices are managed there too.";

/** Path prefix -> kind of row that `:id` names (used by the workspace guard). */
const ID_SCOPES = [
  ["/v1/accounts/:id", "account"],
  ["/v1/posts/:id", "post"],
  ["/v1/campaigns/:id", "campaign"],
  ["/v1/inbox/:id", "inbox"],
  ["/v1/reply-drafts/:id", "reply"],
  ["/v1/topics/:id", "topic"],
  ["/v1/influencers/:id", "influencer"],
  ["/v1/trends/ideas/:id", "idea"],
  ["/v1/influencer-posts/:id", "influencer_post"],
  ["/v1/engagement-suggestions/:id", "suggestion"],
];
export function scopeOfRoute(url = "") {
  return ID_SCOPES.find(([prefix]) => url === prefix || url.startsWith(`${prefix}/`))?.[1] ?? null;
}

const FALLBACK_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Unified Social</title></head>
<body style="font-family:system-ui;background:#0b0d12;color:#e6e8ee;padding:40px">
<h1>Unified Social</h1><p>The API is running, but the web UI has not been built yet.</p>
<p>Run <code>npm run build</code> in the repo, then restart.</p></body></html>`;

/**
 * Build the Fastify app (does not listen).
 *
 * `lanListener: true` builds the network-mode (LAN) app instead: it accepts only private/link-local
 * source addresses, allows the PC's LAN names as Host, locks out addresses after repeated failed
 * auth, refuses the owner token (devices pair with a one-time code instead), and refuses OAuth
 * and `config.localOnly` routes. `https` is passed to Fastify (the LAN app's TLS key/cert).
 * `mcpHttp` (injected by the CLI, from @unified-social/mcp) serves Streamable HTTP MCP at /mcp.
 * @param {{ ctx: { db: any, config: any, vault: any, dataDir?: string }, webDir?: string, logger?: boolean|object, port?: number, fetch?: typeof fetch, connectors?: Map<string, any>, services?: any, extraRoutes?: (v1: any, deps: any) => Promise<void>, lanListener?: boolean, https?: { key: string, cert: string } | null, mcpHttp?: (o: { req: any, res: any, body: any, client: any }) => Promise<void> }} opts
 */
export async function buildServer({
  ctx,
  webDir,
  logger = false,
  port,
  fetch,
  connectors,
  services,
  extraRoutes,
  lanListener = false,
  internet = null,
  https = null,
  mcpHttp,
  standby = false,
}) {
  const mode = internet ? "internet" : lanListener ? "lan" : "local";
  // Marks this app's own internal calls (MCP over HTTP -> app.inject), never sent by clients.
  const INTERNAL = crypto.randomBytes(24).toString("hex");
  const isInternal = (req) => safeEqual(req.headers["x-unified-social-internal"] ?? "", INTERNAL);
  const app = Fastify({
    logger,
    ...(https ? { https } : {}),
    ...(mode === "internet" && internet.trustedProxies?.length
      ? { trustProxy: internet.trustedProxies }
      : {}),
  });
  const svc =
    services ??
    createServices({
      ctx,
      port: port ?? ctx.config.port,
      fetch: standby
        ? standbyFetch({
            onBlocked: (origin) => console.warn(`[standby] blocked outbound call to ${origin}`),
          })
        : fetch,
      connectors,
    });
  if (!services) svc.standby = Boolean(standby);
  app.decorate("svc", svc);
  /** Every registered route (method, url, config); the permission test checks each has a capability. */
  const routeTable = [];
  app.decorate("routeTable", routeTable);
  app.addHook("onRoute", (r) => {
    for (const m of [r.method].flat())
      if (m !== "HEAD") routeTable.push({ method: m, url: r.url, config: r.config ?? {} });
  });
  app.setErrorHandler(errorHandler);
  const network = svc.network;
  const limiter = network.limiter;
  const lanCheck = lanHostCheck({
    names: () => {
      const n = network.names();
      return [...n.dns, ...n.ips.map((ip) => (ip.includes(":") ? `[${ip}]` : ip))];
    },
    scheme: () => (https ? "https" : "http"),
  });
  const pcOnly = (reply) => reply.code(403).send({ error: "pc_only", message: PC_ONLY_MESSAGE });

  const users = svc.users;
  const isPublicRoute = (req) => routeCap(req.method, req.routeOptions?.url) === "public";
  const pub = mode === "internet" ? internetUrl(internet?.publicUrl) : null;
  const uiUrl = mode === "internet" && internet?.uiUrl ? internetUrl(internet.uiUrl) : null;
  const uiOrigin = uiUrl?.origin ?? null;
  if (uiOrigin && uiOrigin !== pub?.origin) {
    app.addHook("onRequest", (req, reply, done) => {
      if (req.headers.origin === uiOrigin) {
        reply.header("access-control-allow-origin", uiOrigin);
        reply.header("access-control-allow-credentials", "true");
        reply.header("vary", "Origin");
      }
      done();
    });
  }
  const publicCallbackPaths = new Set(
    [...svc.connectors.values()]
      .filter((c) => c.redirect.publicOk !== false)
      .flatMap((c) => {
        const path = `/v1${c.redirect.path}`;
        return path.endsWith("/") ? [path, path.slice(0, -1)] : [path, `${path}/`];
      }),
  );
  // MCP over HTTP calls this app's own routes with app.inject; on the internet listener those
  // internal calls carry the public host and HTTPS so they pass the same checks.
  app.decorate("listenerMode", mode);
  app.decorate("publicUrl", pub);
  app.decorate("uiUrl", uiUrl ?? pub);

  app.addHook("onRequest", async (req, reply) => {
    const url = req.url.split("?")[0];
    if (mode === "lan") {
      if (!isPrivateAddress(req.ip)) {
        return reply.code(403).send({
          error: "forbidden_network",
          message: "Network mode accepts only devices on your local network",
        });
      }
      const wait = limiter.retryAfter(req.ip);
      if (wait > 0) return lockedOut(reply, wait);
      if (!lanCheck.host(req.headers.host)) {
        return reply.code(403).send({
          error: "forbidden_host",
          message: "Use this PC's LAN address or hostname",
        });
      }
      if (!lanCheck.origin(req.headers.origin)) {
        return reply
          .code(403)
          .send({ error: "forbidden_origin", message: "Cross-origin requests are not allowed" });
      }
      req.via = "lan";
      if (url.startsWith("/v1/oauth/")) return pcOnly(reply);
    } else if (mode === "internet") {
      const bad = isInternal(req)
        ? null
        : internetProblem(
            req,
            pub,
            uiOrigin,
            Boolean(internet?.trustGatewayHttp),
            Boolean(internet?.trustGatewayHost),
          );
      if (bad) return reply.code(bad.status).send(bad.body);
      if (req.method === "OPTIONS" && req.headers.origin === uiOrigin) {
        const requested = req.headers["access-control-request-headers"];
        if (requested) reply.header("access-control-allow-headers", requested);
        reply.header("access-control-allow-methods", "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS");
        return reply.code(204).send();
      }
      const wait = limiter.retryAfter(req.ip);
      if (wait > 0) return lockedOut(reply, wait);
      req.via = "internet";
      securityHeaders(reply, true);
      // OAuth over the internet: only the platform callbacks that may use the public redirect URI
      // (state-checked, single use), and the remaining /v1/oauth routes for the signed-in owner
      // (checked after authentication below). TikTok desktop and the rest stay PC-only.
      if (url.startsWith("/v1/oauth/") && publicCallbackPaths.has(url)) req.oauthCallback = true;
      else if (url.startsWith("/v1/oauth/")) {
        const callback = url.includes("/callback") || url.endsWith("/callback/");
        if (callback) return pcOnly(reply);
        req.ownerOnlyRemote = true;
      }
      if (url === "/v1/pairing/claim" || url === "/v1/network/cert.pem")
        return reply.code(403).send({
          error: "local_only",
          message: "Pairing codes and the LAN certificate work on your local network only.",
        });
    } else {
      if (!isAllowedHost(req.headers.host)) {
        return reply
          .code(403)
          .send({ error: "forbidden_host", message: "Only loopback hosts are allowed" });
      }
      if (!isAllowedOrigin(req.headers.origin)) {
        return reply
          .code(403)
          .send({ error: "forbidden_origin", message: "Cross-origin requests are not allowed" });
      }
      // A tunnel or reverse proxy pointed at the loopback port would make internet requests
      // look local. Refuse proxied requests here; internet mode has its own listener.
      if (!isInternal(req) && PROXY_HEADERS.some((h) => req.headers[h]))
        return reply.code(403).send({
          error: "proxied_to_local_port",
          message:
            "This port is for the PC only. Point your tunnel or reverse proxy at the internet-mode port instead (docs/NETWORK.md).",
        });
      req.via = "local";
    }
    if (!url.startsWith("/v1/")) return;
    // These /v1 endpoints use purpose-built authorization in their handlers: one-time OAuth state,
    // a signed media token, or MCP bearer validation. Host/origin and listener checks above still run.
    if (req.oauthCallback || url.startsWith("/v1/m/") || url === "/v1/mcp") return;
    const remote = mode !== "local";
    const fail = () => {
      if (remote) limiter.fail(req.ip);
    };
    const publicRoute = PUBLIC_PATHS.has(url) || isPublicRoute(req);
    let principal = authenticate(req, { mode, remote });
    // An agent key on the internet listener counts as "no credential", exactly as before (public
    // routes still answer); only the 401 message is more specific.
    if (principal?.error?.anonymous && publicRoute) principal = null;
    if (principal?.error) {
      fail();
      return reply.code(principal.error.status).send(principal.error.body);
    }
    if (!principal) {
      if (publicRoute) return;
      fail();
      return reply.code(401).send({
        error: "unauthorized",
        message:
          mode === "lan"
            ? "Pair this device first (Network access > Pair a device on the PC), or sign in with your username and password. The PC's owner token is not accepted over the network."
            : mode === "internet"
              ? "Sign in first (or send a personal API token)."
              : "Missing or invalid local token",
      });
    }
    // Cookie-authenticated writes need the CSRF token (header X-CSRF-Token).
    if (principal.kind === "session" && !SAFE_METHODS.has(req.method) && !publicRoute) {
      const given = req.headers["x-csrf-token"];
      if (typeof given !== "string" || !safeEqual(given, principal.csrf))
        return reply.code(403).send({
          error: "csrf_failed",
          message: "Missing or invalid CSRF token. Reload the page and try again.",
        });
    }
    // Channel the action came through (post attribution): MCP clients send
    // X-Unified-Social-Actor: mcp; personal tokens and agent keys otherwise count as the API;
    // sessions, paired devices and the PC's owner key are the dashboard.
    principal.channel = channelOf(principal, req.headers);
    if (publicRoute) {
      req.principal = principal;
      req.access = accessFor(principal, null);
      return;
    }
    if (remote && req.routeOptions?.config?.localOnly) return pcOnly(reply);
    if (req.ownerOnlyRemote && principal.role !== "owner")
      return reply.code(403).send({
        error: "owner_only",
        message:
          "Over the internet, only the owner can connect accounts. Ask the owner, or connect on the server through an SSH tunnel.",
      });
    if (principal.role === "agent" && !agentAllowed(req.routeOptions?.config)) {
      return reply.code(403).send({
        error: "owner_only",
        message:
          "Agents can read and draft only. Approving, scheduling, publishing, sending and settings are owner-only (use the Unified Social UI).",
      });
    }
    req.principal = principal;

    // Workspace context: one mechanism for every caller (see auth.js resolveWorkspaceId).
    const routeCfg = req.routeOptions?.config ?? {};
    const memberOf = principal.role === "user" ? users.workspaceIdsOf(principal.userId) : null;
    const { workspaceId, error } = resolveWorkspaceId(req.headers, principal, () =>
      memberOf
        ? (memberOf.find(
            (id) => !principal.tokenWorkspaceIds || principal.tokenWorkspaceIds.includes(id),
          ) ?? null)
        : svc.workspaces.defaultId(),
    );
    if (error) return reply.code(error.status).send(error.body);
    const cap = routeCap(req.method, req.routeOptions?.url);
    if (memberOf && workspaceId != null && !memberOf.includes(workspaceId))
      return reply.code(403).send({
        error: "workspace_forbidden",
        message: `You don't have access to workspace ${workspaceId}. Ask its Admin or the owner for an invite.`,
      });
    if (principal.tokenWorkspaceIds && !principal.tokenWorkspaceIds.includes(workspaceId))
      return reply.code(403).send({
        error: "workspace_forbidden",
        message: `This token only works in workspace${principal.tokenWorkspaceIds.length === 1 ? "" : "s"} ${principal.tokenWorkspaceIds.join(", ")}.`,
      });
    const ws = workspaceId == null ? null : svc.workspaces.find(workspaceId);
    if (!ws && !(routeCfg.anyWorkspace && principal.role === "owner")) {
      if (!(memberOf && workspaceId == null && cap === "self"))
        return reply.code(memberOf && workspaceId == null ? 403 : 404).send(
          memberOf && workspaceId == null
            ? {
                error: "no_workspace",
                message:
                  "You haven't been added to any workspaces yet. Ask an Admin or the owner to add you.",
              }
            : {
                error: "workspace_not_found",
                message: `Workspace ${workspaceId} does not exist (it may have been deleted). List workspaces with GET /v1/workspaces.`,
              },
        );
    }
    req.workspace = ws ?? (memberOf ? null : svc.workspaces.find(svc.workspaces.defaultId()));

    // Capabilities (core/permissions.js): the route's capability in this workspace, from the
    // caller's CURRENT role, narrowed by token scopes. Agent keys keep their own gate above.
    req.access = accessFor(principal, req.workspace?.id ?? null);
    if (principal.role !== "agent" && cap !== "self" && cap !== "public" && !req.access.can(cap))
      return reply.code(403).send(req.access.deny(cap));
  });

  // Audit rows record the signed-in user and personal token of the request.
  app.addHook("onRequest", (req, _reply, done) => {
    const p = req.principal;
    if (!p) return done();
    auditContext.run({ userId: p.userId ?? null, tokenId: p.tokenId ?? null }, done);
  });

  /**
   * Who is calling. Bearer first (owner token on the PC, LAN device, personal token, agent key),
   * then the session cookie. Internet mode accepts only sessions and personal tokens (and agent
   * keys if internet.allowAgentKeys is set).
   */
  function authenticate(req, { mode: m }) {
    const auth = req.headers.authorization;
    const bearer = typeof auth === "string" && auth.startsWith("Bearer ") ? auth.slice(7) : null;
    if (bearer) {
      if (bearer.startsWith("usp_")) {
        const t = users.tokenFor(bearer, req.ip);
        if (!t) return null;
        return {
          role: t.user.is_owner ? "owner" : "user",
          kind: "token",
          actor: t.user.is_owner ? "user" : `user:${t.user.username}`,
          userId: t.user.id,
          username: t.user.username,
          tokenId: t.token.id,
          tokenWorkspaceIds: svc.users.tokenWorkspaces(t.token),
          scopes: t.scopes,
          remote: m !== "local",
        };
      }
      if (m === "internet") {
        // Same refusal (401, counted as a failed attempt); the message says why.
        if (!ctx.config.internet?.allowAgentKeys)
          return {
            error: {
              status: 401,
              anonymous: true,
              body: { error: "agent_keys_disabled", message: AGENT_KEYS_OFF_MESSAGE },
            },
          };
        const wid = svc.workspaces.workspaceForAgentKey(bearer);
        return wid == null ? null : resolvePrincipal(req.headers, ctx.config, () => wid);
      }
      const p = resolvePrincipal(
        req.headers,
        ctx.config,
        svc.workspaces.workspaceForAgentKey,
        m === "lan"
          ? { ownerToken: false, deviceForToken: (t) => network.deviceForToken(t, req.ip) }
          : undefined,
      );
      if (!p) return null;
      return p.role === "owner"
        ? { ...p, kind: p.device ? "device" : "owner-token", userId: users.ownerId() }
        : { ...p, kind: "agent" };
    }
    const cookies = parseCookies(req.headers.cookie);
    const raw = cookies[sessionCookieName(true)] ?? cookies[sessionCookieName(false)];
    if (!raw) return null;
    const s = users.sessionFor(raw);
    if (!s) return null;
    return {
      role: s.user.is_owner ? "owner" : "user",
      kind: "session",
      actor: s.user.is_owner ? "user" : `user:${s.user.username}`,
      userId: s.user.id,
      username: s.user.username,
      sessionId: s.session.id,
      csrf: s.csrf,
      remote: m !== "local",
    };
  }

  /** { role, caps, can(cap), require(cap), deny(cap) } for a principal in a workspace. */
  function accessFor(principal, workspaceId) {
    if (principal.role === "agent")
      return {
        role: "agent",
        caps: null,
        can: () => true,
        require: () => {},
        deny: () => ({ error: "owner_only", message: "Agents can read and draft only." }),
      };
    const role = principal.role === "owner" ? "owner" : users.roleIn(principal.userId, workspaceId);
    const caps = permissions.effectiveCaps(role, principal.scopes ?? null);
    const deny = (cap) => ({
      error: "forbidden_role",
      message:
        cap === "owner"
          ? "Only the installation owner can do this."
          : permissions.deniedMessage(role, cap, { token: Boolean(principal.tokenId) }),
      capability: cap,
      role,
    });
    const can = (cap) => (cap === "owner" ? role === "owner" && !principal.scopes : caps.has(cap));
    return {
      role,
      caps,
      can,
      deny,
      require: (cap) => {
        if (!can(cap)) {
          const d = deny(cap);
          throw new HttpError(403, d.error, d.message, { capability: cap, role });
        }
      },
    };
  }
  app.decorate("accessFor", accessFor);

  // Every route with a row id in its path is guarded: a row from another workspace is answered
  // with 404 before the handler runs. The kind comes from the path prefix (or `config.scope`).
  app.addHook("preHandler", async (req) => {
    if (!req.workspace || req.params?.id == null) return;
    const kind = req.routeOptions?.config?.scope ?? scopeOfRoute(req.routeOptions?.url);
    if (kind) svc.scope.assertIn(req.workspace.id, kind, req.params.id);
  });

  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "Unified Social local API",
        version: VERSION,
        description:
          "Local-only REST API on 127.0.0.1. Auth: Bearer <owner token> (UI/CLI, full access) or Bearer <workspace agent key> (MCP: read + draft only, one workspace). Workspace context: send `X-Unified-Social-Workspace: <id>` (owner; defaults to the oldest workspace). Agent keys are fixed to their own workspace.",
      },
      servers: [{ url: `http://127.0.0.1:${port ?? ctx.config.port}` }],
      components: { securitySchemes: { localToken: { type: "http", scheme: "bearer" } } },
      security: [{ localToken: [] }],
    },
  });

  const deps = { svc, version: VERSION };
  await app.register(
    async (v1) => {
      await systemRoutes(v1, deps);
      await workspaceRoutes(v1, deps);
      await usageRoutes(v1, deps);
      await setupRoutes(v1, deps);
      await accountRoutes(v1, deps);
      await settingsRoutes(v1, deps);
      await postRoutes(v1, deps);
      await campaignRoutes(v1, deps);
      await userAnalyticsRoutes(v1, deps);
      await inboxRoutes(v1, deps);
      await discoverRoutes(v1, deps);
      await assistRoutes(v1, deps);
      await networkRoutes(v1, deps);
      await mediaRoutes(v1, deps);
      await userRoutes(v1, deps);
      if (extraRoutes) await extraRoutes(v1, deps);
      v1.get("/openapi.json", { schema: { hide: true } }, async () => app.swagger());
    },
    { prefix: "/v1" },
  );
  await oauthCallbackRoutes(app, deps);
  // Public media links (/v1/m/<token>/<name>): served by the internet listener only.
  publicMediaRoutes(app, { svc, mode });
  if (mcpHttp) mcpRoutes(app, { svc, config: ctx.config, mcpHttp, mode, internal: INTERNAL });
  // MCP clients probe OAuth discovery; answer JSON 404 instead of the SPA's index.html.
  app.get("/.well-known/*", { schema: { hide: true } }, async (_req, reply) =>
    reply.code(404).send({ error: "not_found" }),
  );

  const hasUi = webDir && fs.existsSync(path.join(webDir, "index.html"));
  if (hasUi) {
    await app.register(fastifyStatic, { root: webDir, prefix: "/" });
    app.setNotFoundHandler((req, reply) =>
      req.url.startsWith("/v1/")
        ? reply.code(404).send({ error: "not_found" })
        : reply.sendFile("index.html"),
    );
  } else {
    app.get("/", { schema: { hide: true } }, async (_req, reply) =>
      reply.type("text/html").send(FALLBACK_HTML),
    );
  }

  return app;
}

/**
 * dashboard | api | mcp for a request's principal (see the post attribution columns, migration 022).
 * @param {{ kind?: string, actor?: string }} principal
 */
export function channelOf(principal, headers = {}) {
  const hdr = headers["x-unified-social-actor"];
  if (hdr === "mcp" || principal.actor === "agent:mcp") return "mcp";
  if (principal.kind === "token" || principal.kind === "agent" || principal.role === "agent")
    return "api";
  return "dashboard";
}

/**
 * Streamable HTTP MCP at /v1/mcp (stateless; POST only). Auth: Bearer <workspace agent key>; the
 * key fixes the workspace. Tool calls go through this app's own /v1 routes (app.inject), so
 * every agent guardrail (read + draft only, workspace scoping, audit) is the same as stdio MCP.
 */
function mcpRoutes(app, { svc, config, mcpHttp, mode, internal }) {
  const lan = mode !== "local";
  const rpcError = (reply, status, message) =>
    reply.code(status).send({ jsonrpc: "2.0", error: { code: -32001, message }, id: null });
  const injectFetch = async (url, init = {}) => {
    const u = new URL(url);
    const res = await app.inject({
      method: init.method ?? "GET",
      url: u.pathname + u.search,
      headers: { ...init.headers, host: "127.0.0.1", "x-unified-social-internal": internal },
      payload: init.body,
      remoteAddress: "127.0.0.1",
    });
    return {
      ok: res.statusCode >= 200 && res.statusCode < 300,
      status: res.statusCode,
      json: async () => JSON.parse(res.body),
      text: async () => res.body,
    };
  };
  // Big enough for upload_media with base64 (25 MB decoded is about 34 MB of JSON).
  app.post(
    "/v1/mcp",
    { schema: { hide: true }, bodyLimit: 40 * 1024 * 1024 },
    async (req, reply) => {
      const auth = req.headers.authorization;
      const token = typeof auth === "string" && auth.startsWith("Bearer ") ? auth.slice(7) : null;
      // Personal token: the MCP tools act as that user, in every workspace they have a role in
      // (or the token's one workspace), with the same capability checks as the dashboard.
      if (token?.startsWith("usp_")) {
        const t = svc.users.tokenFor(token, req.ip);
        if (!t) {
          if (lan) svc.network.limiter.fail(req.ip);
          return rpcError(reply, 401, "Invalid, expired or revoked personal token.");
        }
        const only = svc.users.tokenWorkspaces(t.token);
        const ids = svc.users.workspaceIdsOf(t.user.id).filter((id) => !only || only.includes(id));
        if (!ids.length)
          return rpcError(reply, 403, "Your account has no role in any workspace yet.");
        return serve(
          req,
          reply,
          ids.map((workspaceId) => ({ workspaceId, token })),
          "personal",
        );
      }
      const agentOk = mode !== "internet" || config.internet?.allowAgentKeys;
      const workspaceId = token && agentOk ? svc.workspaces.workspaceForAgentKey(token) : null;
      if (!workspaceId) {
        if (lan) svc.network.limiter.fail(req.ip);
        // Same refusal as before; just say why when an agent key meets the internet listener.
        if (token && !agentOk) return rpcError(reply, 401, AGENT_KEYS_OFF_MESSAGE);
        const ownerish =
          token && (tokenMatches(auth, config.apiToken) || svc.network.deviceForToken(token));
        return ownerish
          ? rpcError(
              reply,
              403,
              "MCP needs a workspace agent key (Network access > Agent keys), not the owner or a device token.",
            )
          : rpcError(
              reply,
              401,
              "Missing or invalid key (Authorization: Bearer <personal token or workspace agent key>)",
            );
      }
      return serve(req, reply, [{ workspaceId, token }], "agent");
    },
  );
  async function serve(req, reply, keys, credential) {
    reply.hijack();
    const scheme = req.protocol === "https" || req.socket?.encrypted ? "https" : "http";
    await mcpHttp({
      req: req.raw,
      res: reply.raw,
      body: req.body,
      uploadUrl:
        mode === "internet"
          ? `${svc.publicOrigin()}/media/upload`
          : `${scheme}://${req.headers.host}/v1/media/upload`,
      // The upload hint names this connection's credential, and only the LAN listener's
      // self-signed local CA needs --cacert (the internet address has a real certificate).
      credential,
      selfSignedCa: mode === "lan" && scheme === "https",
      client: {
        baseUrl: "http://127.0.0.1",
        keys,
        fetch: injectFetch,
      },
    });
  }
  const notAllowed = async (_req, reply) =>
    reply
      .code(405)
      .header("allow", "POST")
      .send({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Method not allowed (stateless server: POST only)" },
        id: null,
      });
  app.get("/v1/mcp", { schema: { hide: true } }, notAllowed);
  app.delete("/v1/mcp", { schema: { hide: true } }, notAllowed);
}

/**
 * Build and listen on loopback only. Fastify's "localhost" host binds every loopback address
 * (127.0.0.1 and ::1), so http://localhost:PORT works on Windows where localhost may resolve to
 * ::1 first. If IPv6 is unavailable, we fall back to 127.0.0.1.
 * `lan` ({ enabled: true, port?, plainHttp? }, from `start --lan`) turns network mode on for this
 * run; otherwise the saved setting (config.network) decides. `mcpHttp` enables /mcp.
 * @param {{ ctx: any, webDir?: string, logger?: boolean|object, port?: number, lan?: { enabled?: boolean, port?: number, plainHttp?: boolean } | null, mcpHttp?: Function }} opts
 */
export async function startServer(opts) {
  const port = opts.port ?? opts.ctx.config.port;
  const { lan, ...rest } = opts;
  const app = await buildServer({ ...rest, port });
  attachHttpsRedirect(app, port); // adds an onClose hook, so it must run before listen()
  attachLan(app, { ...opts, port });
  attachInternet(app, { ...opts, port });
  if (lan) app.svc.network.setOverride(lan);
  try {
    await app.listen({ host: "localhost", port });
  } catch (err) {
    if (err?.code === "EADDRINUSE") throw err;
    await app.listen({ host: "127.0.0.1", port });
  }
  // Start it now when a connector that needs it already has its app saved; otherwise it starts
  // on the first "Connect" for that connector.
  const svc = app.svc;
  const needed = [...svc.connectors.values()].some(
    (c) => c.redirect.scheme === "https" && svc.apps.publicView(c.id).configured,
  );
  if (needed) await svc.httpsRedirect.ensure();
  await svc.network.controller.apply();
  await svc.internet.controller.apply();
  return app;
}

/**
 * Network mode: a second Fastify app (buildServer with `lanListener: true`) on 0.0.0.0:<network port>,
 * sharing this app's services. `network.controller.apply()` starts, restarts (port, scheme or
 * certificate changed) or stops it to match the setting; it is re-checked every 5 minutes so a
 * new DHCP address gets a new certificate. A listener that fails to start (port taken) is not
 * fatal: the error is shown in Network access and printed by the CLI.
 * @param {any} app the loopback app
 * @param {{ ctx: any, webDir?: string, logger?: any, port: number, mcpHttp?: Function }} opts
 */
function attachLan(app, opts) {
  const svc = app.svc;
  const network = svc.network;
  const state = network.state;
  let current = null;
  let chain = Promise.resolve();
  async function run() {
    const e = network.effective();
    let tls;
    try {
      tls = e.enabled && !e.plainHttp ? network.tls() : null;
    } catch (err) {
      Object.assign(state, { status: "failed", error: `certificate: ${err.message ?? err}` });
      return network.status();
    }
    const key = JSON.stringify([e.enabled, e.port, e.plainHttp, tls?.cert ?? null]);
    if (current?.key === key) return network.status();
    if (current) {
      const old = current;
      current = null;
      await old.app.close();
      Object.assign(state, { status: "off", port: null, scheme: null, startedAt: null });
    }
    if (!e.enabled) {
      state.error = null;
      return network.status();
    }
    try {
      const lanApp = await buildServer({
        ctx: opts.ctx,
        webDir: opts.webDir,
        logger: opts.logger,
        port: opts.port,
        services: svc,
        lanListener: true,
        https: tls ? { key: tls.key, cert: tls.cert } : null,
        mcpHttp: opts.mcpHttp,
      });
      // Refuse non-private peers before TLS or HTTP parsing (the onRequest hook checks again).
      lanApp.server.on("connection", (sock) => {
        if (!isPrivateAddress(sock.remoteAddress)) sock.destroy();
      });
      await lanApp.listen({ host: "0.0.0.0", port: e.port });
      current = { app: lanApp, key };
      Object.assign(state, {
        status: "listening",
        port: lanApp.server.address()?.port ?? e.port,
        scheme: tls ? "https" : "http",
        error: null,
        startedAt: new Date().toISOString(),
      });
    } catch (err) {
      Object.assign(state, {
        status: "failed",
        port: null,
        error:
          err?.code === "EADDRINUSE"
            ? `Port ${e.port} is already in use. Pick another port in Network access.`
            : String(err?.code ?? err?.message ?? err),
      });
    }
    return network.status();
  }
  network.controller.apply = () => {
    chain = chain.then(run, run);
    return chain;
  };
  const timer = setInterval(() => {
    if (network.effective().enabled) network.controller.apply().catch(() => {});
  }, 5 * 60_000);
  timer.unref?.();
  app.addHook("onClose", async () => {
    clearInterval(timer);
    await chain.catch(() => {});
    await current?.app.close();
    current = null;
  });
}

/**
 * Internet mode: a separate listener (buildServer with `internet`) on internet.bindHost:port.
 * Off unless explicitly enabled and fully configured; failures are shown, not fatal.
 */
function attachInternet(app, opts) {
  const svc = app.svc;
  const inet = svc.internet;
  const state = inet.state;
  let current = null;
  let chain = Promise.resolve();
  async function run() {
    const c = inet.cfg();
    const ready = c.enabled && inet.problems(c).length === 0;
    let tls;
    try {
      tls = ready ? inet.tls(c) : null;
    } catch (err) {
      Object.assign(state, { status: "failed", error: `certificate: ${err.code ?? err.message}` });
      return inet.status();
    }
    const key = JSON.stringify([ready, c, tls?.cert ?? null]);
    if (current?.key === key) return inet.status();
    if (current) {
      const old = current;
      current = null;
      await old.app.close();
      Object.assign(state, { status: "off", port: null, startedAt: null });
    }
    if (!ready) {
      state.error = c.enabled ? inet.problems(c).join(" ") : null;
      return inet.status();
    }
    try {
      const netApp = await buildServer({
        ctx: opts.ctx,
        webDir: opts.webDir,
        logger: opts.logger,
        port: opts.port,
        services: svc,
        internet: c,
        https: tls,
        mcpHttp: opts.mcpHttp,
      });
      await netApp.listen({ host: c.bindHost || "127.0.0.1", port: c.port });
      current = { app: netApp, key };
      Object.assign(state, {
        status: "listening",
        port: netApp.server.address()?.port ?? c.port,
        error: null,
        startedAt: new Date().toISOString(),
      });
    } catch (err) {
      Object.assign(state, {
        status: "failed",
        port: null,
        error:
          err?.code === "EADDRINUSE"
            ? `Port ${c.port} is already in use.`
            : String(err?.code ?? err?.message ?? err),
      });
    }
    return inet.status();
  }
  inet.controller.apply = () => {
    chain = chain.then(run, run);
    return chain;
  };
  app.addHook("onClose", async () => {
    await chain.catch(() => {});
    await current?.app.close();
    current = null;
  });
}

/**
 * The loopback https listener for connectors with an https redirect URL (port + portOffset).
 * Failing to start (port taken) is not fatal: the wizard's "paste the redirected URL" fallback
 * still works, and the error is shown in the wizard.
 */
function attachHttpsRedirect(app, port) {
  const svc = app.svc;
  const https = [...svc.connectors.values()].filter((c) => c.redirect.scheme === "https");
  const state = svc.httpsRedirect;
  if (https.length === 0) return;
  let pending = null;
  let listener = null;
  state.ensure = () => {
    if (listener) return Promise.resolve(state);
    pending ??= (async () => {
      try {
        listener = await startHttpsRedirectListener({
          port: port + (https[0].redirect.portOffset ?? 1),
          targetPort: port,
          paths: https.map((c) => `/v1${c.redirect.path}`),
          tls: localTls(svc.vault),
        });
        Object.assign(state, { status: "listening", port: listener.port, error: null });
      } catch (err) {
        Object.assign(state, { status: "failed", error: String(err.code ?? err.message) });
      } finally {
        pending = null;
      }
      return state;
    })();
    return pending;
  };
  app.addHook("onClose", async () => {
    await listener?.close();
  });
}
