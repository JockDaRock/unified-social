import { tokenMatches } from "./security.js";

/**
 * Resolve the caller from the bearer token. The role comes from WHICH token was presented, never
 * from a header, so an agent cannot promote itself.
 *  - owner: config.apiToken (browser UI, CLI). Full access.
 *  - agent: a workspace agent key (MCP server, other local agents). Read + draft only, and only
 *    inside the one workspace the key belongs to (`workspaceId`).
 * @param {(token: string|null) => number|null} [workspaceForAgentKey] maps an agent key to its
 *   workspace; without it the legacy single `config.agentToken` is accepted for workspace 1.
 * @param {{ ownerToken?: boolean, deviceForToken?: (token: string) => { id: number, name: string } | null }} [lan]
 *   on the LAN listener (network mode): `ownerToken: false` refuses the owner token (devices pair
 *   instead), and `deviceForToken` maps a paired device's token to the device. A paired device
 *   acts as the owner (`device` set, `remote: true`).
 * @returns {{ role: 'owner'|'agent', actor: string, workspaceId?: number, device?: object, remote?: boolean } | null}
 */
export function resolvePrincipal(headers, config, workspaceForAgentKey, lan) {
  const auth = headers.authorization;
  const bearer = typeof auth === "string" && auth.startsWith("Bearer ") ? auth.slice(7) : null;
  if (lan) {
    if (lan.ownerToken !== false && tokenMatches(auth, config.apiToken))
      return { role: "owner", actor: "user", remote: true };
    const device = bearer && lan.deviceForToken ? lan.deviceForToken(bearer) : null;
    if (device)
      return {
        role: "owner",
        actor: `device:${device.id}`,
        device: { id: device.id, name: device.name },
        remote: true,
      };
  } else if (tokenMatches(auth, config.apiToken)) return { role: "owner", actor: "user" };
  let workspaceId = null;
  if (workspaceForAgentKey) {
    const given = typeof auth === "string" && auth.startsWith("Bearer ") ? auth.slice(7) : null;
    workspaceId = workspaceForAgentKey(given);
  } else if (config.agentToken && tokenMatches(auth, config.agentToken)) {
    workspaceId = 1;
  }
  if (workspaceId == null) return null;
  const name = headers["x-unified-social-actor"];
  const clean = typeof name === "string" && /^[\w.-]{1,48}$/.test(name) ? name : "mcp";
  return { role: "agent", actor: `agent:${clean.replace(/^agent:/, "")}`, workspaceId };
}

export const WORKSPACE_HEADER = "x-unified-social-workspace";

/**
 * The workspace a request acts in.
 *  - agent: always the key's own workspace; naming a different one is refused.
 *  - owner: the `X-Unified-Social-Workspace: <id>` header, or the oldest workspace when absent.
 * @returns {{ workspaceId?: number, error?: { status: number, body: object } }}
 */
export function resolveWorkspaceId(headers, principal, defaultId) {
  const raw = headers[WORKSPACE_HEADER];
  let asked = null;
  if (raw !== undefined && raw !== "") {
    if (!/^\d{1,9}$/.test(String(raw)))
      return {
        error: {
          status: 400,
          body: {
            error: "bad_request",
            message: "X-Unified-Social-Workspace must be a workspace id",
          },
        },
      };
    asked = Number(raw);
  }
  if (principal.role === "agent") {
    if (asked != null && asked !== principal.workspaceId)
      return {
        error: {
          status: 403,
          body: {
            error: "workspace_forbidden",
            message: `This agent key belongs to workspace ${principal.workspaceId} and cannot act in workspace ${asked}. Each workspace has its own agent key.`,
          },
        },
      };
    return { workspaceId: principal.workspaceId };
  }
  return { workspaceId: asked ?? defaultId() };
}

/**
 * Agents may call a route only when it is explicitly marked `config: { agent: true }`.
 * Everything that approves, schedules, publishes, sends, connects or changes settings is owner-only.
 */
export function agentAllowed(routeConfig) {
  return routeConfig?.agent === true;
}

// ---- cookies (no extra dependency) -------------------------------------------------------------

/** Parse a Cookie header into { name: value }. */
export function parseCookies(header) {
  const out = {};
  if (typeof header !== "string") return out;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    try {
      out[k] ??= decodeURIComponent(v);
    } catch {
      /* ignore malformed */
    }
  }
  return out;
}

/** Session cookie name: `__Host-` prefixed (Secure, Path=/, no Domain) on HTTPS. */
export const sessionCookieName = (secure) => (secure ? "__Host-us_session" : "us_session");

/** Set-Cookie value for the session: httpOnly, SameSite=Strict, Secure on HTTPS. */
export function sessionCookie(value, { secure, maxAgeSec = 14 * 86400 }) {
  return [
    `${sessionCookieName(secure)}=${value ? encodeURIComponent(value) : ""}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${value ? maxAgeSec : 0}`,
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}
