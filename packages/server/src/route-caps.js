/**
 * Route -> capability, for EVERY /v1 route (and /mcp). The server's request hook looks the route
 * up here and checks the caller's capabilities (core/permissions.js) before the handler runs.
 * A route missing from this table is owner-only (fail closed); a test checks every registered
 * route is listed.
 *
 *  "public"  no auth (health, OpenAPI, LAN certificate, pairing claim, sign-in and invite pages)
 *  "self"    any signed-in caller, about themselves (whoami, me, tokens, workspace list)
 *  other     a capability from core/permissions.js, checked in the request's workspace
 *
 * Some routes add a finer check in the handler with the same map (e.g. editing a post needs
 * posts.edit while it's Suggested/Draft/Pending and posts.edit_any after that).
 */
export const ROUTE_CAPS = {
  "GET /v1/health": "public",
  "GET /v1/openapi.json": "public",
  "GET /v1/oauth/meta/callback": "public",
  "GET /v1/oauth/meta/callback/": "public",
  "GET /v1/oauth/x/callback": "public",
  "GET /v1/oauth/x/callback/": "public",
  "GET /v1/oauth/instagram_login/callback": "public",
  "GET /v1/oauth/instagram_login/callback/": "public",
  "GET /v1/oauth/linkedin/callback": "public",
  "GET /v1/oauth/linkedin/callback/": "public",
  "GET /v1/oauth/linkedin_cma/callback": "public",
  "GET /v1/oauth/linkedin_cma/callback/": "public",
  "GET /v1/oauth/youtube/callback": "public",
  "GET /v1/oauth/youtube/callback/": "public",
  "GET /v1/oauth/tiktok/callback": "public",
  "GET /v1/oauth/tiktok/callback/": "public",
  "GET /v1/oauth/tiktok_business/callback": "public",
  "GET /v1/oauth/tiktok_business/callback/": "public",
  "GET /v1/m/:token/:name": "public",
  "GET /v1/m/*": "public",
  "GET /v1/network/cert.pem": "public",
  "POST /v1/pairing/claim": "public",
  "POST /v1/auth/login": "public",
  "GET /v1/auth/invites/:code": "public",
  "POST /v1/auth/invites/:code/accept": "public",
  "GET /v1/auth/session": "public",
  "POST /v1/auth/logout": "self",

  "GET /v1/whoami": "self",
  "GET /v1/me": "self",
  "PATCH /v1/me": "self",
  "PUT /v1/me/password": "self",
  "GET /v1/me/tokens": "self",
  "POST /v1/me/tokens": "self",
  "DELETE /v1/me/tokens/:id": "self",

  "GET /v1/users": "users.manage",
  "PUT /v1/users/:userId/roles/:workspaceId": "self", // checked per target workspace
  "POST /v1/users/:userId/disable": "users.global",
  "POST /v1/users/:userId/enable": "users.global",
  "DELETE /v1/users/:userId": "users.global",
  "POST /v1/users/:userId/password-reset": "users.global",
  "DELETE /v1/users/:userId/tokens/:id": "users.global",
  "GET /v1/invites": "users.manage",
  "POST /v1/invites": "users.manage",
  "DELETE /v1/invites/:id": "users.manage",

  "GET /v1/providers": "workspace.read",
  "GET /v1/jobs": "workspace.read",
  "GET /v1/audit-events": "workspace.read",
  "GET /v1/usage": "workspace.read",
  "GET /v1/setup/status": "workspace.read",
  "GET /v1/setup/platforms/:connector": "workspace.read",
  "GET /v1/settings": "workspace.read",
  "GET /v1/settings/ai": "workspace.read",
  "GET /v1/settings/brightdata": "workspace.read",
  "GET /v1/ai/status": "workspace.read",

  "GET /v1/workspaces": "self",
  "POST /v1/workspaces": "workspaces.manage",
  "GET /v1/workspaces/:workspaceId": "self", // handler: must have a role there
  "PATCH /v1/workspaces/:workspaceId": "self", // handler: workspace.settings in THAT workspace
  "DELETE /v1/workspaces/:workspaceId": "workspaces.manage",
  "GET /v1/workspaces/:workspaceId/accounts": "self", // handler: must have a role there
  "POST /v1/workspaces/:workspaceId/agent-key/rotate": "agent_keys.manage",

  "PUT /v1/developer-apps/:connector": "developer_apps.manage",
  "DELETE /v1/developer-apps/:connector": "developer_apps.manage",
  "POST /v1/oauth/:connector/start": "accounts.manage",
  "POST /v1/oauth/:connector/token": "accounts.manage",
  "POST /v1/oauth/:connector/redirect-url": "accounts.manage",
  "GET /v1/oauth/discoveries/:id": "accounts.manage",
  "POST /v1/oauth/discoveries/:id/connect": "accounts.manage",
  "GET /v1/accounts": "workspace.read",
  "POST /v1/accounts/:id/health": "accounts.manage",
  "POST /v1/accounts/:id/refresh": "accounts.manage",
  "DELETE /v1/accounts/:id": "accounts.manage",
  "GET /v1/accounts/:id/transfer-preview": "accounts.transfer",
  "POST /v1/accounts/:id/move": "accounts.transfer",
  "POST /v1/accounts/:id/duplicate": "accounts.transfer",

  "PATCH /v1/settings": "settings.global",
  "PUT /v1/settings/ai": "settings.global",
  "PUT /v1/settings/brightdata": "settings.global",
  "POST /v1/settings/brightdata/test": "settings.global",
  "POST /v1/ai/test": "settings.global",

  "GET /v1/posts": "posts.read",
  "GET /v1/posts/:id": "posts.read",
  "GET /v1/posts/scheduler-check": "posts.read",
  "POST /v1/posts": "posts.create",
  "PATCH /v1/posts/:id": "posts.edit", // handler: posts.edit_any once approved; campaigns.edit for retag-only
  "DELETE /v1/posts/:id": "posts.delete",
  "POST /v1/posts/:id/approve": "posts.approve", // handler: + schedule/publish for the option applied
  "POST /v1/posts/:id/schedule": "posts.schedule",
  "POST /v1/posts/:id/publish-now": "posts.publish",
  "POST /v1/posts/:id/cancel": "posts.unschedule",

  "GET /v1/campaigns": "campaigns.read",
  "GET /v1/campaigns/:id": "campaigns.read",
  "GET /v1/campaigns/:id/analytics": "campaigns.read",
  "POST /v1/campaigns": "campaigns.edit",
  "PATCH /v1/campaigns/:id": "campaigns.edit",
  "POST /v1/campaigns/:id/archive": "campaigns.edit",
  "POST /v1/campaigns/:id/unarchive": "campaigns.edit",
  "DELETE /v1/campaigns/:id": "campaigns.delete",

  "GET /v1/inbox": "inbox.read",
  "GET /v1/inbox/counts": "inbox.read",
  "GET /v1/inbox/:id/thread": "inbox.read",
  "POST /v1/inbox/:id/status": "inbox.triage",
  "POST /v1/inbox/:id/moderate": "replies.send",
  "POST /v1/inbox/:id/reply-drafts": "replies.draft",
  "PATCH /v1/reply-drafts/:id": "replies.draft",
  "POST /v1/reply-drafts/:id/approve-send": "replies.send",

  "GET /v1/analytics/summary": "analytics.read",
  "GET /v1/analytics/overview": "analytics.read",
  "GET /v1/analytics/users": "analytics.read",
  "GET /v1/analytics/users/:userId": "analytics.read",
  "POST /v1/sync": "sync.run",

  "GET /v1/trends": "discover.read",
  "POST /v1/trends/refresh": "discover.edit",
  "GET /v1/trends/ideas": "discover.read",
  "POST /v1/trends/ideas": "discover.edit",
  "POST /v1/trends/ideas/generate": "ai.use",
  "POST /v1/trends/ideas/:id/send": "posts.create",
  "GET /v1/influencers": "discover.read",
  "POST /v1/influencers/search": "discover.edit",
  "POST /v1/influencers": "discover.edit",
  "GET /v1/influencers/:id": "discover.read",
  "PATCH /v1/influencers/:id": "discover.edit",
  "PUT /v1/influencers/:id/brightdata": "discover.manage",
  "GET /v1/brightdata/estimate": "discover.read",
  "GET /v1/brightdata/runs": "discover.read",
  "DELETE /v1/influencers/:id": "discover.manage",
  "POST /v1/influencers/:id/refresh": "discover.edit",
  "POST /v1/influencers/:id/replies/suggest": "ai.use",
  "POST /v1/influencer-posts/:id/replies": "replies.draft",
  "POST /v1/engagement-suggestions/:id/queue": "replies.draft",
  "GET /v1/topics": "discover.read",
  "POST /v1/topics": "discover.edit",
  "PATCH /v1/topics/:id": "discover.manage",
  "DELETE /v1/topics/:id": "discover.manage",

  "POST /v1/ai/reply-suggestion": "ai.use",
  "POST /v1/ai/classify-inbox": "ai.use",
  "POST /v1/ai/adapt": "ai.use",
  "POST /v1/ai/rewrite": "ai.use",
  "POST /v1/ai/ideas": "ai.use",
  "POST /v1/ai/analytics-summary": "ai.use",
  "POST /v1/ai/copilot": "ai.use",

  "GET /v1/network": "network.manage",
  "PUT /v1/network": "network.manage",
  "GET /v1/network/internet": "network.manage",
  "PUT /v1/network/internet": "network.manage",
  "POST /v1/network/pairing-codes": "network.manage",
  "GET /v1/network/devices": "network.manage",
  "DELETE /v1/network/devices/:id": "network.manage",
  "GET /v1/network/agent-keys": "agent_keys.manage",

  "GET /v1/media": "media.read",
  "GET /v1/media/limits": "media.read",
  "GET /v1/media/public-links": "media.read",
  "POST /v1/media": "media.upload",
  "POST /v1/media/upload": "media.upload",
  "POST /v1/media/uploads": "media.upload",
  "PUT /v1/media/uploads/:uploadId": "media.upload",
  "POST /v1/media/uploads/:uploadId/complete": "media.upload",
  "GET /v1/media/:mediaId": "media.read",
  "GET /v1/media/:mediaId/content": "media.read",
};

/** Capability for a route ("METHOD /url" as registered); unknown routes are owner-only. */
export function routeCap(method, url) {
  return ROUTE_CAPS[`${method} ${url}`] ?? "owner";
}
