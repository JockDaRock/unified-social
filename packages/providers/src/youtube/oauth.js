import { ProviderError } from "../lib/http.js";
import { YT_SCOPES } from "./guide.js";

/** Google OAuth 2.0 (authorization code). https://developers.google.com/identity/protocols/oauth2 */
export const YT_AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth";
export const YT_TOKEN = "https://oauth2.googleapis.com/token";
export const YT_REVOKE = "https://oauth2.googleapis.com/revoke";
const PROVIDER = "youtube";

export function authorizeUrl({ app, redirectUri, state, pkce }) {
  const u = new URL(YT_AUTHORIZE);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", app.clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("scope", YT_SCOPES.join(" "));
  u.searchParams.set("state", state);
  u.searchParams.set("access_type", "offline");
  u.searchParams.set("prompt", "consent");
  u.searchParams.set("include_granted_scopes", "true");
  if (pkce?.challenge) {
    u.searchParams.set("code_challenge", pkce.challenge);
    u.searchParams.set("code_challenge_method", "S256");
  }
  return u.toString();
}

export function toTokens(d, now = Date.now()) {
  if (!d?.access_token)
    throw new ProviderError("Google did not return an access token.", {
      provider: PROVIDER,
      kind: "invalid",
    });
  return {
    accessToken: d.access_token,
    refreshToken: d.refresh_token ?? null,
    expiresAt: d.expires_in ? new Date(now + Number(d.expires_in) * 1000).toISOString() : null,
    scope: d.scope ?? null,
    tokenType: d.token_type ?? "Bearer",
  };
}

export const classifyOAuth = (status, data) => {
  const msg = `Google: ${data?.error_description ?? data?.error ?? `HTTP ${status}`}`;
  if (status === 429) return { kind: "rate_limit", message: msg };
  if (status >= 500) return { kind: "server", message: msg };
  if (data?.error === "invalid_grant" || data?.error === "invalid_client" || status === 401)
    return { kind: "auth", message: msg };
  return { kind: "invalid", message: msg };
};

export async function exchangeCode({ app, redirectUri, code, codeVerifier, http }) {
  if (!app.clientSecret)
    throw new ProviderError("The Google OAuth client secret is required.", {
      provider: PROVIDER,
      kind: "invalid",
    });
  const form = {
    grant_type: "authorization_code",
    code,
    client_id: app.clientId,
    client_secret: app.clientSecret,
    redirect_uri: redirectUri,
  };
  if (codeVerifier) form.code_verifier = codeVerifier;
  const { data } = await http.request({
    provider: PROVIDER,
    operation: "oauth.token",
    method: "POST",
    url: YT_TOKEN,
    form,
    classify: classifyOAuth,
  });
  return toTokens(data);
}

export async function refreshTokens(ac) {
  const { app, tokens, http } = ac;
  if (!tokens.refreshToken)
    throw new ProviderError("No Google refresh token. Reconnect the YouTube account.", {
      provider: PROVIDER,
      kind: "auth",
    });
  const { data } = await http.request({
    provider: PROVIDER,
    operation: "oauth.refresh",
    method: "POST",
    url: YT_TOKEN,
    form: {
      grant_type: "refresh_token",
      refresh_token: tokens.refreshToken,
      client_id: app.clientId,
      client_secret: app.clientSecret,
    },
    classify: classifyOAuth,
  });
  const next = toTokens(data);
  // Google may omit the refresh token on refresh; keep the existing one.
  if (!next.refreshToken) next.refreshToken = tokens.refreshToken;
  return next;
}

export async function revokeToken(ac) {
  const token = ac.tokens.accessToken ?? ac.tokens.refreshToken;
  if (!token) return;
  await ac.http
    .request({
      provider: PROVIDER,
      operation: "oauth.revoke",
      method: "POST",
      url: YT_REVOKE,
      form: { token },
      classify: classifyOAuth,
    })
    .catch(() => {});
}
