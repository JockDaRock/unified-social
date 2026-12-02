import { ProviderError } from "../lib/http.js";
import { classifyLinkedInError, splitScopes } from "./client.js";

/**
 * LinkedIn OAuth 2.0 (3-legged, authorization code). Checked 2026-10-23 against:
 *  - Authorization Code Flow (authorize URL, space-delimited scope, POST accessToken with
 *    form-encoded client_id/client_secret, 60-day access tokens, "requesting a different scope
 *    invalidates previous tokens"):
 *    https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow
 *  - Programmatic refresh tokens (approved Marketing Developer Platform partners only; 365-day
 *    refresh token whose TTL does not reset on refresh; grant_type=refresh_token):
 *    https://learn.microsoft.com/en-us/linkedin/shared/authentication/programmatic-refresh-tokens
 */
export const LI_AUTHORIZE_URL = "https://www.linkedin.com/oauth/v2/authorization";
export const LI_TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
const PROVIDER = "linkedin";
const iso = (ms) => new Date(ms).toISOString();

export function authorizeUrl({ app, redirectUri, state, scopes }) {
  const u = new URL(LI_AUTHORIZE_URL);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", app.clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("state", state);
  // URLSearchParams encodes the spaces as "+", which is valid form encoding of a space-delimited
  // list; LinkedIn's example uses %20. Build it with %20 to match the docs exactly.
  return `${u.toString()}&scope=${scopes.map(encodeURIComponent).join("%20")}`;
}

/** Token endpoint response -> stored tokens (+ what was granted). */
export function toTokens(d, now = Date.now()) {
  if (!d?.access_token)
    throw new ProviderError("LinkedIn did not return an access token.", {
      provider: PROVIDER,
      kind: "invalid",
    });
  return {
    accessToken: d.access_token,
    refreshToken: d.refresh_token ?? null,
    expiresAt: d.expires_in ? iso(now + Number(d.expires_in) * 1000) : null,
    refreshTokenExpiresAt: d.refresh_token_expires_in
      ? iso(now + Number(d.refresh_token_expires_in) * 1000)
      : null,
    scope: splitScopes(d.scope),
    issuedAt: iso(now),
  };
}

const classify = (status, data, headers) => {
  // The token endpoint answers {error, error_description}.
  if (data?.error && status === 400)
    return {
      kind: /invalid_grant|expired|revoked/i.test(`${data.error} ${data.error_description}`)
        ? "auth"
        : "invalid",
      message: `LinkedIn: ${data.error_description ?? data.error}`,
    };
  return classifyLinkedInError(status, data, headers);
};

export async function exchangeCode({ app, redirectUri, code, http, now = Date.now() }) {
  const { data } = await http.request({
    provider: PROVIDER,
    operation: "oauth.code_exchange",
    method: "POST",
    url: LI_TOKEN_URL,
    form: {
      grant_type: "authorization_code",
      code,
      client_id: app.clientId,
      client_secret: app.clientSecret,
      redirect_uri: redirectUri,
    },
    classify,
  });
  return toTokens(data, now);
}

/**
 * Refresh with a programmatic refresh token. Only approved MDP partners get one; without it the
 * member must sign in again before the 60-day access token expires.
 */
export async function refresh(ac, now = Date.now()) {
  if (!ac.tokens?.refreshToken)
    throw new ProviderError(
      "LinkedIn did not issue a refresh token for this app (only approved Marketing Developer Platform partners get them). Reconnect this account before the token expires.",
      { provider: PROVIDER, kind: "auth" },
    );
  const { data } = await ac.http.request({
    provider: PROVIDER,
    operation: "oauth.refresh",
    method: "POST",
    url: LI_TOKEN_URL,
    form: {
      grant_type: "refresh_token",
      refresh_token: ac.tokens.refreshToken,
      client_id: ac.app.clientId,
      client_secret: ac.app.clientSecret,
    },
    classify,
  });
  const t = toTokens(data, now);
  return { accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt };
}
