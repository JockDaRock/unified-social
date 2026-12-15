import { AGENT, connectorParam, errorSchema } from "./schemas.js";

export async function setupRoutes(app, { svc }) {
  const { connectors, apps, connections } = svc;

  // Developer apps are shared by every workspace; the accounts listed are this workspace's.
  const platformView = (id, workspaceId) => {
    const c = connectors.get(id);
    const all = connections.listAccounts({ workspaceId });
    const accounts =
      c.linkMode === "secondary"
        ? all.filter((a) => c.accountPlatforms.includes(a.platform) && a.status !== "disconnected")
        : all.filter((a) => a.connector === c.id);
    const publicRedirectUri = svc.publicRedirectUriFor?.(id) ?? null;
    return {
      id: c.id,
      name: c.name,
      accountPlatforms: c.accountPlatforms,
      implemented: Boolean(c.authorizeUrl),
      supportsPastedToken: Boolean(c.fromPastedToken),
      supportsPastedRedirect: Boolean(c.supportsPastedRedirect),
      redirectScheme: c.redirect.scheme ?? "http",
      redirectNote: c.guide?.redirectNote ?? null,
      publicOnly: Boolean(c.redirect.publicOnly),
      redirectTrailingSlash: Boolean(c.redirect.path?.endsWith("/")),
      httpsListener:
        c.redirect.scheme === "https"
          ? { status: svc.httpsRedirect.status, error: svc.httpsRedirect.error }
          : null,
      scopes: c.scopesFor ? c.scopesFor(apps.getApp(c.id)) : c.scopes,
      redirectHosts: c.redirect.hosts,
      appFields: c.appFields,
      guide: c.guide,
      app: (() => {
        const view = apps.publicView(id);
        if (c.redirect.publicOnly && publicRedirectUri)
          return { ...view, redirectUri: publicRedirectUri };
        return view;
      })(),
      // The redirect URI used when you connect from the internet-mode address (null when
      // internet mode is off or the platform only accepts 127.0.0.1). For publicOnly
      // connectors this is also the primary URI shown above.
      publicRedirectUri: c.redirect.publicOnly ? null : publicRedirectUri,
      accounts,
    };
  };

  app.get(
    "/setup/status",
    {
      config: AGENT,
      schema: {
        tags: ["setup"],
        summary: "First-run status: which platforms are configured and connected",
      },
    },
    async (req) => {
      const platforms = [...connectors.keys()].map((id) => {
        const v = platformView(id, req.workspace.id);
        return {
          id,
          name: v.name,
          implemented: v.implemented,
          appConfigured: v.app.configured,
          connectedAccounts: v.accounts.filter((a) =>
            id === "tiktok_business" ? a.tiktokBusinessApi : a.status !== "disconnected",
          ).length,
          needsAttention: v.accounts.filter(
            (a) => ["needs_reauth", "error"].includes(a.status) || a.tokenExpiresSoon,
          ).length,
        };
      });
      return {
        firstRun: platforms.every((p) => !p.appConfigured && p.connectedAccounts === 0),
        platforms,
        ai: { enabled: svc.config.ai.enabled },
        brightdata: (({ enabled, hasApiKey, platforms }) => ({ enabled, hasApiKey, platforms }))(
          svc.brightdata.view(),
        ),
      };
    },
  );

  app.get(
    "/setup/platforms/:connector",
    {
      config: AGENT,
      schema: {
        tags: ["setup"],
        summary: "Setup guide, redirect URI, app status and accounts for one platform",
        params: connectorParam,
      },
    },
    async (req) => platformView(req.params.connector, req.workspace.id),
  );

  app.put(
    "/developer-apps/:connector",
    {
      schema: {
        tags: ["setup"],
        summary:
          "Save your own developer app (BYO keys). The secret is stored only in the encrypted vault.",
        params: connectorParam,
        body: {
          type: "object",
          required: ["clientId"],
          additionalProperties: false,
          properties: {
            clientId: { type: "string", minLength: 1, maxLength: 200 },
            clientSecret: {
              type: ["string", "null"],
              maxLength: 500,
              description: "Omit to keep the stored secret; null or empty to remove it",
            },
            extra: { type: "object", additionalProperties: { type: ["string", "null"] } },
          },
        },
        response: { 400: errorSchema },
      },
    },
    async (req) => {
      const view = apps.putApp(req.params.connector, req.body);
      svc.audit({
        actor: req.principal.actor,
        action: "developer_app.save",
        resource: `connector:${req.params.connector}`,
        detail: { clientId: view.clientId, hasSecret: view.hasSecret, extra: view.extra },
      });
      return view;
    },
  );

  app.delete(
    "/developer-apps/:connector",
    {
      schema: {
        tags: ["setup"],
        summary: "Remove the developer app and its vaulted secret",
        params: connectorParam,
      },
    },
    async (req) => {
      const removed = apps.deleteApp(req.params.connector);
      svc.audit({
        actor: req.principal.actor,
        action: "developer_app.delete",
        resource: `connector:${req.params.connector}`,
      });
      return { removed };
    },
  );

  app.post(
    "/oauth/:connector/start",
    {
      schema: {
        tags: ["setup"],
        summary:
          "Begin OAuth for the current workspace: returns the provider authorize URL (open it in this browser tab). Repeat to add more accounts.",
        params: connectorParam,
        response: {
          200: {
            type: "object",
            properties: {
              authorizeUrl: { type: "string" },
              redirectUri: { type: "string" },
              expiresInSec: { type: "integer" },
            },
          },
          400: errorSchema,
        },
      },
    },
    async (req) => {
      const viaPublic = req.via === "internet";
      if (!viaPublic && connectors.get(req.params.connector)?.redirect.scheme === "https")
        await svc.httpsRedirect.ensure();
      const { authorizeUrl, redirectUri, expiresInSec } = connections.startOAuth(
        req.params.connector,
        req.workspace.id,
        { viaPublic },
      );
      return { authorizeUrl, redirectUri, expiresInSec };
    },
  );

  app.post(
    "/oauth/:connector/reconnect",
    {
      schema: {
        tags: ["setup"],
        summary:
          "Reconnect an existing account: start OAuth tied to that row, then update its tokens in place when the same account comes back.",
        params: connectorParam,
        body: {
          type: "object",
          required: ["accountId"],
          additionalProperties: false,
          properties: { accountId: { type: "integer", minimum: 1 } },
        },
        response: {
          200: {
            type: "object",
            properties: {
              authorizeUrl: { type: "string" },
              redirectUri: { type: "string" },
              expiresInSec: { type: "integer" },
            },
          },
          400: errorSchema,
        },
      },
    },
    async (req) => {
      const viaPublic = req.via === "internet";
      if (!viaPublic && connectors.get(req.params.connector)?.redirect.scheme === "https")
        await svc.httpsRedirect.ensure();
      const { authorizeUrl, redirectUri, expiresInSec } = connections.startOAuth(
        req.params.connector,
        req.workspace.id,
        { viaPublic, accountId: req.body.accountId },
      );
      return { authorizeUrl, redirectUri, expiresInSec };
    },
  );

  app.post(
    "/oauth/:connector/token",
    {
      schema: {
        tags: ["setup"],
        summary: "Fallback: discover accounts from a pasted user token (Meta Graph API Explorer)",
        params: connectorParam,
        body: {
          type: "object",
          required: ["token"],
          additionalProperties: false,
          properties: { token: { type: "string", minLength: 10, maxLength: 2000 } },
        },
      },
    },
    async (req) =>
      connections.fromPastedToken(req.params.connector, req.body.token, req.workspace.id),
  );

  app.post(
    "/oauth/:connector/redirect-url",
    {
      schema: {
        tags: ["setup"],
        summary:
          "Fallback: finish an OAuth login from the full redirected URL copied out of the browser address bar (code + state)",
        params: connectorParam,
        body: {
          type: "object",
          required: ["url"],
          additionalProperties: false,
          properties: { url: { type: "string", minLength: 10, maxLength: 4000 } },
        },
        response: { 400: errorSchema },
      },
    },
    async (req) =>
      connections.finishFromRedirectUrl(req.params.connector, req.body.url, {
        viaPublic: req.via === "internet",
      }),
  );

  app.get(
    "/oauth/discoveries/:id",
    {
      schema: {
        tags: ["setup"],
        summary: "Accounts discovered by an OAuth flow, awaiting your selection (no tokens)",
        params: { type: "object", properties: { id: { type: "string", format: "uuid" } } },
      },
    },
    async (req) => connections.getDiscovery(req.params.id, req.workspace.id),
  );

  app.post(
    "/oauth/discoveries/:id/connect",
    {
      schema: {
        tags: ["setup"],
        summary:
          "Connect the selected discovered accounts (any number at once) to the current workspace. An account already connected in another workspace is refused (409).",
        params: { type: "object", properties: { id: { type: "string", format: "uuid" } } },
        body: {
          type: "object",
          required: ["indexes"],
          additionalProperties: false,
          properties: {
            indexes: { type: "array", minItems: 1, items: { type: "integer", minimum: 0 } },
          },
        },
      },
    },
    async (req) => ({
      accounts: connections.connectDiscovered(req.params.id, req.body.indexes, req.workspace.id),
    }),
  );
}
