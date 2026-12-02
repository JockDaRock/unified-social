import { ProviderError } from "../lib/http.js";
import { X_SCOPES } from "./guide.js";

/**
 * X OAuth 2.0 Authorization Code with PKCE.
 * https://docs.x.com/fundamentals/authentication/oauth-2-0/user-access-token
 *  - authorize: https://x.com/i/oauth2/authorize (code_challenge_method=S256)
 *  - token/refresh: POST https://api.x.com/2/oauth2/token (application/x-www-form-urlencoded)
 *  - revoke: POST https://api.x.com/2/oauth2/revoke
 *  - Public clients (Native App / SPA) send client_id in the body; confidential clients (Web App /
 *    Automated App) authenticate with HTTP Basic (client_id:client_secret).
 *  - Access tokens last 2 hours; a refresh token is issued only with offline.access.
 */
export const X_AUTHORIZE = "https://x.com/i/oauth2/authorize";
export const X_TOKEN = "https://api.x.com/2/oauth2/token";
export const X_REVOKE = "https://api.x.com/2/oauth2/revoke";

export const clientTypeOf = (app) =>
  app.extra?.clientType ?? (app.clientSecret ? "confidential" : "public");

function clientAuth(app) {
  if (clientTypeOf(app) === "confidential") {
    if (!app.clientSecret)
      throw new ProviderError("This X app is confidential but no Client Secret is stored.", {
        provider: "x",
        kind: "invalid",
      });
    const basic = Buffer.from(`${app.clientId}:${app.clientSecret}`).toString("base64");
    return { headers: { authorization: `Basic ${basic}` }, form: {} };
  }
  return { headers: {}, form: { client_id: app.clientId } };
}

export function authorizeUrl({ app, redirectUri, state, pkce }) {
  const u = new URL(X_AUTHORIZE);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", app.clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("scope", X_SCOPES.join(" "));
  u.searchParams.set("state", state);
  u.searchParams.set("code_challenge", pkce.challenge);
  u.searchParams.set("code_challenge_method", "S256");
  return u.toString();
}

const toTokens = (data, now = Date.now()) => ({
  accessToken: data.access_token,
  refreshToken: data.refresh_token ?? null,
  expiresAt: data.expires_in ? new Date(now + Number(data.expires_in) * 1000).toISOString() : null,
  scope: data.scope ?? null,
});

const classifyToken = (status, data) => {
  // OAuth errors: {"error":"invalid_request","error_description":"..."}
  const msg = `X: ${data?.error_description ?? data?.error ?? data?.detail ?? `HTTP ${status}`}`;
  if (status === 429) return { kind: "rate_limit", message: msg };
  if (status >= 500) return { kind: "server", message: msg };
  if (data?.error === "invalid_grant" || data?.error === "invalid_client" || status === 401)
    return { kind: "auth", message: msg };
  return { kind: "invalid", message: msg };
};

export async function exchangeCode({ app, redirectUri, code, codeVerifier, http }) {
  const auth = clientAuth(app);
  const { data } = await http.request({
    provider: "x",
    operation: "oauth.token",
    method: "POST",
    url: X_TOKEN,
    headers: auth.headers,
    form: {
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
      ...auth.form,
    },
    classify: classifyToken,
  });
  return toTokens(data);
}

export async function refreshTokens({ app, tokens, http }) {
  if (!tokens.refreshToken)
    throw new ProviderError("No X refresh token stored (offline.access missing). Reconnect.", {
      provider: "x",
      kind: "auth",
    });
  const auth = clientAuth(app);
  const { data } = await http.request({
    provider: "x",
    operation: "oauth.refresh",
    method: "POST",
    url: X_TOKEN,
    headers: auth.headers,
    form: { refresh_token: tokens.refreshToken, grant_type: "refresh_token", ...auth.form },
    classify: classifyToken,
  });
  const next = toTokens(data);
  return { ...next, refreshToken: next.refreshToken ?? tokens.refreshToken };
}

export async function revokeToken({ app, tokens, http }) {
  const auth = clientAuth(app);
  for (const [token, hint] of [
    [tokens.refreshToken, "refresh_token"],
    [tokens.accessToken, "access_token"],
  ]) {
    if (!token) continue;
    await http.request({
      provider: "x",
      operation: "oauth.revoke",
      method: "POST",
      url: X_REVOKE,
      headers: auth.headers,
      form: { token, token_type_hint: hint, ...auth.form },
      classify: classifyToken,
    });
  }
}
