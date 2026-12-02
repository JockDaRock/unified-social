import { createGraph, GRAPH_VERSION } from "./graph.js";
import { ProviderError } from "../lib/http.js";

/**
 * Meta OAuth (Facebook Login / Facebook Login for Business), server-side code flow.
 *  - Login dialog + code exchange: https://developers.facebook.com/docs/facebook-login/guides/advanced/manual-flow
 *  - config_id for FLB configurations: https://developers.facebook.com/docs/facebook-login/facebook-login-for-business
 *  - Long-lived user token (~60 days) and non-expiring Page tokens:
 *    https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived
 *  - Page discovery (/me/accounts) and linked IG account (instagram_business_account):
 *    https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/get-started
 *  - Token inspection: GET /debug_token (https://developers.facebook.com/docs/graph-api/reference/debug_token)
 */

const REQUIRED_PAGE_TASKS = ["CREATE_CONTENT", "MODERATE"];
const iso = (sec) => (sec ? new Date(sec * 1000).toISOString() : null);

export function authorizeUrl({ app, redirectUri, state, scopes }) {
  const u = new URL(`https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`);
  u.searchParams.set("client_id", app.clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("state", state);
  u.searchParams.set("response_type", "code");
  if (app.extra?.configId) u.searchParams.set("config_id", app.extra.configId);
  else u.searchParams.set("scope", scopes.join(","));
  return u.toString();
}

/** Short-lived user token -> long-lived user token (about 60 days). */
async function toLongLived(graph, app, token) {
  const data = await graph.get("/oauth/access_token", {
    operation: "oauth.long_lived",
    query: {
      grant_type: "fb_exchange_token",
      client_id: app.clientId,
      client_secret: app.clientSecret,
      fb_exchange_token: token,
    },
  });
  const now = Math.floor(Date.now() / 1000);
  return {
    accessToken: data.access_token,
    expiresAt: data.expires_in ? iso(now + Number(data.expires_in)) : null,
  };
}

/** List Pages (with Page tokens) and their linked Instagram professional accounts. */
export async function discover(graph, userToken, { userExpiresAt } = {}) {
  const me = await graph.get("/me", {
    token: userToken,
    query: { fields: "id,name" },
    operation: "me",
  });
  const pages = await graph.paged("/me/accounts", {
    token: userToken,
    operation: "me.accounts",
    query: {
      fields: "id,name,access_token,tasks,instagram_business_account{id,username,name}",
      limit: 100,
    },
  });
  const accounts = [];
  const warnings = [];
  if (pages.length === 0) {
    warnings.push(
      'No Facebook Pages were returned. During login, make sure you choose your Pages (and Instagram accounts) on the "what can this app access" step, and that your Facebook account manages the Page.',
    );
  }
  for (const p of pages) {
    const tasks = p.tasks ?? [];
    const missing = REQUIRED_PAGE_TASKS.filter((t) => tasks.length && !tasks.includes(t));
    const w = [];
    if (missing.length)
      w.push(
        `Your role on this Page lacks ${missing.join(", ")}; publishing or replying may fail.`,
      );
    if (!p.access_token) w.push("Meta did not return a Page token for this Page.");
    accounts.push({
      platform: "facebook",
      externalId: p.id,
      handle: null,
      displayName: p.name,
      selectable: Boolean(p.access_token),
      capabilities: ["publish", "native_schedule", "comments", "analytics"],
      tokens: { accessToken: p.access_token, expiresAt: null }, // Page tokens from a long-lived user token do not expire
      meta: { userId: me.id, userName: me.name, tasks, userTokenExpiresAt: userExpiresAt ?? null },
      warnings: w,
    });
    const ig = p.instagram_business_account;
    if (ig?.id) {
      accounts.push({
        platform: "instagram",
        externalId: ig.id,
        handle: ig.username ?? null,
        displayName: ig.name ?? ig.username ?? null,
        selectable: Boolean(p.access_token),
        capabilities: ["publish", "comments", "analytics"],
        // The content publishing guide lists "Facebook Page access token" for Instagram API with
        // Facebook Login, so the IG account uses the linked Page's (non-expiring) token.
        tokens: { accessToken: p.access_token, expiresAt: null },
        meta: { pageId: p.id, pageName: p.name, userId: me.id },
        warnings: [],
      });
    }
  }
  return { accounts, warnings, user: me };
}

export async function exchange({ app, redirectUri, code, http }) {
  const graph = createGraph({ http, appSecret: app.clientSecret });
  const short = await graph.get("/oauth/access_token", {
    operation: "oauth.code_exchange",
    query: {
      client_id: app.clientId,
      redirect_uri: redirectUri,
      client_secret: app.clientSecret,
      code,
    },
  });
  const long = await toLongLived(graph, app, short.access_token);
  return discover(graph, long.accessToken, { userExpiresAt: long.expiresAt });
}

export async function fromPastedToken({ app, token, http }) {
  const graph = createGraph({ http, appSecret: app.clientSecret });
  const long = await toLongLived(graph, app, token);
  return discover(graph, long.accessToken, { userExpiresAt: long.expiresAt });
}

/** Validate a token with /debug_token, using the app access token "{app-id}|{app-secret}". */
export async function health({ app, tokens, http, connector }) {
  if (!tokens.accessToken)
    throw new ProviderError("No token stored", { provider: "meta", kind: "auth" });
  const graph = createGraph({ http, appSecret: app.clientSecret });
  const res = await graph.get("/debug_token", {
    operation: "debug_token",
    query: { input_token: tokens.accessToken, access_token: `${app.clientId}|${app.clientSecret}` },
  });
  const d = res.data ?? {};
  if (!d.is_valid) {
    return {
      ok: false,
      detail: d.error?.message ?? "Token is no longer valid. Reconnect in Setup.",
    };
  }
  const granted = d.scopes ?? [];
  const wanted = connector?.scopes ?? [];
  const missing = wanted.filter((s) => granted.length && !granted.includes(s));
  return {
    ok: true,
    expiresAt: d.expires_at ? iso(d.expires_at) : null,
    scopes: granted,
    missingScopes: missing,
    detail: missing.length ? `Not granted: ${missing.join(", ")}` : "Token valid",
  };
}
