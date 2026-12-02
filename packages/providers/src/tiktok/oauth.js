import crypto from "node:crypto";
import { ProviderError } from "../lib/http.js";
import { TT_SCOPES } from "./guide.js";

export const TT_AUTHORIZE = "https://www.tiktok.com/v2/auth/authorize/";
export const TT_TOKEN = "https://open.tiktokapis.com/v2/oauth/token/";
export const TT_REVOKE = "https://open.tiktokapis.com/v2/oauth/revoke/";
const PROVIDER = "tiktok";

export function authorizeUrl({ app, redirectUri, state, pkce }) {
  const u = new URL(TT_AUTHORIZE);
  u.searchParams.set("client_key", app.clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", (app.extra?.scopes || TT_SCOPES.join(",")).replaceAll(" ", ","));
  u.searchParams.set("state", state);
  if (pkce?.verifier || pkce?.challenge) {
    // TikTok Desktop Login Kit wants the hex SHA-256 of the verifier, not base64url.
    const challenge = pkce.verifier
      ? crypto.createHash("sha256").update(pkce.verifier).digest("hex")
      : pkce.challenge;
    u.searchParams.set("code_challenge", challenge);
    u.searchParams.set("code_challenge_method", "S256");
  }
  return u.toString();
}

export function toTokens(d, now = Date.now()) {
  const data = d?.data ?? d;
  if (!data?.access_token) {
    const reason =
      d?.error_description ||
      d?.error?.message ||
      d?.error ||
      data?.error_description ||
      data?.error;
    throw new ProviderError(
      `TikTok did not return an access token${reason ? `: ${typeof reason === "string" ? reason : JSON.stringify(reason)}` : "."}`,
      {
        provider: PROVIDER,
        kind: "invalid",
      },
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
    tokenType: "Bearer",
  };
}

export const classifyOAuth = (status, data) => {
  const msg = `TikTok: ${data?.error?.message ?? data?.error_description ?? data?.error ?? `HTTP ${status}`}`;
  if (status === 429) return { kind: "rate_limit", message: msg };
  if (status >= 500) return { kind: "server", message: msg };
  if (status === 401) return { kind: "auth", message: msg };
  return { kind: "invalid", message: msg };
};

async function tokenRequest(http, body) {
  const res = await http.request({
    provider: PROVIDER,
    method: "POST",
    url: TT_TOKEN,
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
    classify: classifyOAuth,
  });
  return toTokens(res.data);
}

export async function exchangeCode({ app, redirectUri, code, codeVerifier, http }) {
  return tokenRequest(http, {
    client_key: app.clientId,
    client_secret: app.clientSecret,
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
  });
}

export async function refreshTokens({ app, tokens, http }) {
  if (!tokens.refreshToken)
    throw new ProviderError("TikTok session expired. Reconnect the account.", {
      provider: PROVIDER,
      kind: "auth",
    });
  const next = await tokenRequest(http, {
    client_key: app.clientId,
    client_secret: app.clientSecret,
    grant_type: "refresh_token",
    refresh_token: tokens.refreshToken,
  });
  return { ...tokens, ...next, refreshToken: next.refreshToken ?? tokens.refreshToken };
}
