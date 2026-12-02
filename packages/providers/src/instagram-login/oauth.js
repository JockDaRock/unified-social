import { createGraph, classifyGraphError, IG_GRAPH_BASE } from "../meta/graph.js";
import { ProviderError } from "../lib/http.js";

/**
 * Instagram API with Instagram Login ("Business Login for Instagram"), server-side code flow.
 * Checked 2026-10-23 against:
 *  - Business Login guide (authorize URL, code exchange, long-lived token, `#_` suffix, 1h codes):
 *    https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/business-login/
 *  - Refresh: https://developers.facebook.com/docs/instagram-platform/reference/refresh_access_token/
 *    (token at least 24 hours old and still valid; it expires if not refreshed within 60 days)
 *  - /me fields (user_id = the IG professional account id, username, name, account_type):
 *    https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/get-started/
 * The Oauth Authorize reference page lists api.instagram.com/oauth/authorize while the guide uses
 * www.instagram.com/oauth/authorize; the guide is followed (docs/PLATFORM-NOTES.md).
 */
export const IG_AUTHORIZE_URL = "https://www.instagram.com/oauth/authorize";
export const IG_TOKEN_URL = "https://api.instagram.com/oauth/access_token";
export const IG_LONG_LIVED_URL = "https://graph.instagram.com/access_token";
export const IG_REFRESH_URL = "https://graph.instagram.com/refresh_access_token";
export const ME_FIELDS = "user_id,username,name,account_type,profile_picture_url";
/** A token can be refreshed once it is 24 hours old. */
export const MIN_TOKEN_AGE_MS = 24 * 3600_000;

const PROVIDER = "instagram_login";

/** api.instagram.com errors look like {error_type, code, error_message}; graph errors use {error:{}}. */
export function classifyIgError(status, data) {
  if (data?.error && typeof data.error === "object")
    return classifyGraphError(status, data, "Instagram");
  const message = `Instagram: ${data?.error_message ?? data?.error_description ?? `HTTP ${status}`}`;
  const type = String(data?.error_type ?? "");
  if (status === 401 || /OAuth/i.test(type)) return { kind: "auth", message, code: data?.code };
  if (status === 429) return { kind: "rate_limit", message };
  if (status >= 500) return { kind: "server", message };
  return { kind: "invalid", message, code: data?.code };
}

const iso = (ms) => new Date(ms).toISOString();
/** Some responses wrap the object in data: [ {...} ] (the docs show both shapes). */
const unwrap = (d) => (Array.isArray(d?.data) ? (d.data[0] ?? {}) : (d ?? {}));

export function authorizeUrl({ app, redirectUri, state, scopes }) {
  const u = new URL(IG_AUTHORIZE_URL);
  u.searchParams.set("client_id", app.clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", scopes.join(","));
  u.searchParams.set("state", state);
  // Lets you pick a different Instagram account on "Add another account".
  u.searchParams.set("force_reauth", "true");
  return u.toString();
}

/** Codes come back with "#_" appended; the guide says to strip it. */
export const cleanCode = (code) =>
  String(code ?? "")
    .trim()
    .replace(/#_$/, "");

async function igRequest(http, req) {
  const { data } = await http.request({ provider: PROVIDER, classify: classifyIgError, ...req });
  if (data?.error_message || (data?.error && typeof data.error === "object")) {
    const info = classifyIgError(200, data);
    throw new ProviderError(info.message, {
      provider: PROVIDER,
      status: 200,
      ...info,
      detail: data,
    });
  }
  return data;
}

/** Short-lived token -> long-lived token (about 60 days). */
export async function toLongLived(http, app, shortToken, now = Date.now()) {
  const d = await igRequest(http, {
    operation: "oauth.long_lived",
    method: "GET",
    url: IG_LONG_LIVED_URL,
    query: {
      grant_type: "ig_exchange_token",
      client_secret: app.clientSecret,
      access_token: shortToken,
    },
  });
  if (!d.access_token)
    throw new ProviderError("Instagram did not return a long-lived token.", {
      provider: PROVIDER,
      kind: "invalid",
    });
  return {
    accessToken: d.access_token,
    expiresAt: d.expires_in ? iso(now + Number(d.expires_in) * 1000) : null,
  };
}

const graphOf = (http) =>
  createGraph({ http, appSecret: null, provider: PROVIDER, base: IG_GRAPH_BASE, proof: false });

/** GET /me with the account's token. */
export async function me(http, token) {
  return unwrap(
    await graphOf(http).get("/me", { token, operation: "me", query: { fields: ME_FIELDS } }),
  );
}

/** The logged-in Instagram professional account, shaped for the account picker. */
export async function discover(http, tokens, { permissions = [], tokenUserId } = {}) {
  const u = await me(http, tokens.accessToken);
  const igId = String(u.user_id ?? tokenUserId ?? u.id ?? "");
  if (!igId)
    throw new ProviderError("Instagram did not return the account id.", {
      provider: PROVIDER,
      kind: "invalid",
    });
  const warnings = [];
  const type = String(u.account_type ?? "").toUpperCase();
  if (type === "PERSONAL")
    warnings.push(
      "This is a personal Instagram account. The Instagram API works only with professional accounts (Business or Creator). Switch it to a free Creator account in the Instagram app, then connect again.",
    );
  return {
    accounts: [
      {
        platform: "instagram",
        externalId: igId,
        handle: u.username ?? null,
        displayName: u.name || u.username || null,
        selectable: type !== "PERSONAL",
        capabilities: ["publish", "comments", "analytics"],
        scopes: permissions.length ? permissions.join(",") : null,
        tokens: { accessToken: tokens.accessToken, expiresAt: tokens.expiresAt ?? null },
        meta: {
          login: "instagram",
          appScopedId: u.id ?? null,
          accountType: u.account_type ?? null,
          tokenIssuedAt: tokens.issuedAt ?? null,
        },
        warnings,
      },
    ],
    warnings: [],
  };
}

export async function exchange({ app, redirectUri, code, http, now = Date.now() }) {
  const d = await igRequest(http, {
    operation: "oauth.code_exchange",
    method: "POST",
    url: IG_TOKEN_URL,
    form: {
      client_id: app.clientId,
      client_secret: app.clientSecret,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
      code: cleanCode(code),
    },
  });
  const row = unwrap(d);
  if (!row.access_token)
    throw new ProviderError("Instagram did not return an access token.", {
      provider: PROVIDER,
      kind: "invalid",
    });
  const long = await toLongLived(http, app, row.access_token, now);
  const permissions = Array.isArray(row.permissions)
    ? row.permissions
    : String(row.permissions ?? "")
        .split(",")
        .filter(Boolean);
  return discover(http, { ...long, issuedAt: iso(now) }, { permissions, tokenUserId: row.user_id });
}

/**
 * Refresh a long-lived token: GET graph.instagram.com/refresh_access_token. Meta requires the
 * token to be at least 24 hours old and still valid.
 */
export async function refresh(ac, now = Date.now()) {
  if (!ac.tokens?.accessToken)
    throw new ProviderError("No token stored. Reconnect.", { provider: PROVIDER, kind: "auth" });
  const d = await igRequest(ac.http, {
    operation: "oauth.refresh",
    method: "GET",
    url: IG_REFRESH_URL,
    query: { grant_type: "ig_refresh_token", access_token: ac.tokens.accessToken },
  });
  if (!d.access_token)
    throw new ProviderError("Instagram did not return a refreshed token.", {
      provider: PROVIDER,
      kind: "auth",
    });
  return {
    accessToken: d.access_token,
    expiresAt: d.expires_in ? iso(now + Number(d.expires_in) * 1000) : null,
  };
}

/** Health: GET /me with the stored token. An auth error marks the account "Needs reconnect". */
export async function health(ac) {
  if (!ac.tokens?.accessToken)
    throw new ProviderError("No token stored", { provider: PROVIDER, kind: "auth" });
  const u = await me(ac.http, ac.tokens.accessToken);
  const id = String(u.user_id ?? "");
  if (id && ac.account?.externalId && id !== String(ac.account.externalId))
    return { ok: false, detail: `This token belongs to @${u.username ?? id}. Reconnect.` };
  return { ok: true, detail: `Token valid for @${u.username ?? id}` };
}
