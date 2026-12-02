/**
 * TikTok Accounts API OAuth (TikTok API for Business).
 *
 * Official sources (checked 2026-11-19):
 *  - Authorization: https://business-api.tiktok.com/portal/docs/accounts-api-authorization/v1.3
 *    Authorize URL shape shown as https://www.tiktok.com/v2/auth/authorize?{parameters};
 *    docs say you may add `state` and `&disable_auto_auth=1`. They do not list every query
 *    parameter. Defaults below use `client_id` (the token endpoint's name for the App ID),
 *    `response_type=code`, `redirect_uri`, `scope`, `state`, and `disable_auto_auth=1`.
 *    Each of those is overridable via app.extra if a generated portal URL differs.
 *  - Authentication: https://business-api.tiktok.com/portal/docs/accounts-api-authentication/v1.3
 *    POST JSON to /open_api/v1.3/tt_user/oauth2/token/ and /tt_user/oauth2/refresh_token/.
 *  - The redirect may carry `auth_code` (the token field name) or `code`; we accept either.
 */
import { ProviderError } from "../lib/http.js";
import { TTB_SCOPES } from "./guide.js";

export const TTB_AUTHORIZE = "https://www.tiktok.com/v2/auth/authorize/";
export const TTB_API = "https://business-api.tiktok.com";
export const TTB_TOKEN = `${TTB_API}/open_api/v1.3/tt_user/oauth2/token/`;
export const TTB_REFRESH = `${TTB_API}/open_api/v1.3/tt_user/oauth2/refresh_token/`;
export const TTB_REVOKE = `${TTB_API}/open_api/v1.3/tt_user/oauth2/revoke/`;
const PROVIDER = "tiktok_business";

export function authorizeUrl({ app, redirectUri, state }) {
  const extra = app.extra ?? {};
  const base = String(extra.authorizeUrl || TTB_AUTHORIZE).trim() || TTB_AUTHORIZE;
  const u = new URL(base);
  const clientParam = extra.clientIdParam === "client_key" ? "client_key" : "client_id";
  u.searchParams.set(clientParam, app.clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("response_type", extra.responseType || "code");
  u.searchParams.set("scope", (extra.scopes || TTB_SCOPES.join(",")).replaceAll(" ", ","));
  u.searchParams.set("state", state);
  // Default on: otherwise a previous grant skips the permission page.
  if (extra.disableAutoAuth !== "0") u.searchParams.set("disable_auto_auth", "1");
  return u.toString();
}

/** Authorization code from the callback query (`auth_code` or `code`). */
export function authCodeFromQuery(query = {}) {
  const v = query.auth_code || query.code || query.authCode;
  return v ? String(v) : "";
}

export function toTokens(body, now = Date.now()) {
  // Success is HTTP 200 with `{ code: 0, data: { access_token, ... } }`.
  if (body && typeof body.code === "number" && body.code !== 0) {
    throw new ProviderError(`TikTok Accounts API: ${body.message ?? `code ${body.code}`}`, {
      provider: PROVIDER,
      kind: "invalid",
      code: body.code,
      detail: { requestId: body.request_id ?? null },
    });
  }
  const data = body?.data ?? body;
  if (!data?.access_token) {
    const reason =
      body?.message ||
      body?.error_description ||
      body?.error?.message ||
      body?.error ||
      data?.error_description ||
      data?.error;
    throw new ProviderError(
      `TikTok Accounts API did not return an access token${reason ? `: ${typeof reason === "string" ? reason : JSON.stringify(reason)}` : "."}`,
      { provider: PROVIDER, kind: "invalid" },
    );
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    expiresAt: data.expires_in
      ? new Date(now + Number(data.expires_in) * 1000).toISOString()
      : null,
    scope: data.scope ?? null,
    openId: data.open_id ?? null,
    tokenType: data.token_type ?? "Bearer",
    refreshExpiresAt: data.refresh_token_expires_in
      ? new Date(now + Number(data.refresh_token_expires_in) * 1000).toISOString()
      : null,
  };
}

export const classifyOAuth = (status, data) => {
  const msg = `TikTok Accounts API: ${data?.message ?? data?.error?.message ?? data?.error_description ?? data?.error ?? `HTTP ${status}`}`;
  if (status === 429 || data?.code === 40100) return { kind: "rate_limit", message: msg };
  if (status >= 500) return { kind: "server", message: msg };
  if (status === 401) return { kind: "auth", message: msg };
  if (typeof data?.code === "number" && data.code !== 0)
    return { kind: "invalid", message: msg, code: data.code };
  return { kind: "invalid", message: msg };
};

async function tokenRequest(http, url, json) {
  const res = await http.request({
    provider: PROVIDER,
    method: "POST",
    url,
    json,
    classify: classifyOAuth,
  });
  return toTokens(res.data);
}

export async function exchangeCode({ app, redirectUri, code, http }) {
  return tokenRequest(http, TTB_TOKEN, {
    client_id: app.clientId,
    client_secret: app.clientSecret,
    grant_type: "authorization_code",
    auth_code: code,
    redirect_uri: redirectUri,
  });
}

export async function refreshTokens({ app, tokens, http }) {
  if (!tokens.refreshToken)
    throw new ProviderError("TikTok Accounts API session expired. Reconnect in Setup.", {
      provider: PROVIDER,
      kind: "auth",
    });
  const next = await tokenRequest(http, TTB_REFRESH, {
    client_id: app.clientId,
    client_secret: app.clientSecret,
    grant_type: "refresh_token",
    refresh_token: tokens.refreshToken,
  });
  return { ...tokens, ...next, refreshToken: next.refreshToken ?? tokens.refreshToken };
}

export async function revokeToken({ app, tokens, http }) {
  if (!tokens?.accessToken) return;
  await http.request({
    provider: PROVIDER,
    method: "POST",
    url: TTB_REVOKE,
    json: {
      client_id: app.clientId,
      client_secret: app.clientSecret,
      access_token: tokens.accessToken,
    },
    classify: classifyOAuth,
  });
}
