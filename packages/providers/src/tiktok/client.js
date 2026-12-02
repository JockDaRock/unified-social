import { ProviderError } from "../lib/http.js";
import { refreshTokens } from "./oauth.js";

export const TT_API = "https://open.tiktokapis.com";
const PROVIDER = "tiktok";

export function classifyTikTokError(status, data) {
  const err = data?.error;
  const code = err?.code ?? data?.code ?? "";
  const msg = `TikTok: ${err?.message ?? data?.message ?? code ?? `HTTP ${status}`}`;
  // A token granted before a scope was added: not an auth failure, the user must reconnect.
  if (/scope_not_authorized|scope_permission_missed/i.test(String(code)))
    return { kind: "permission", message: msg, detail: { code } };
  if (status === 401 || /access_token|unauthenticated/i.test(`${code} ${msg}`))
    return { kind: "auth", message: msg };
  if (status === 403) return { kind: "permission", message: msg };
  if (status === 404) return { kind: "not_found", message: msg };
  if (status === 429) return { kind: "rate_limit", message: msg, retryAfterSec: 60 };
  if (status >= 500) return { kind: "server", message: msg };
  return { kind: "invalid", message: msg };
}

export function createTikTokClient(ac) {
  const http = ac.http;
  let tokens = ac.tokens;

  async function authHeaders() {
    return { authorization: `Bearer ${tokens.accessToken}` };
  }

  async function refreshIfNeeded() {
    const exp = tokens.expiresAt ? Date.parse(tokens.expiresAt) : 0;
    if (exp && exp - Date.now() > 60_000) return;
    if (!tokens.refreshToken) return;
    const next = await refreshTokens({ ...ac, tokens });
    tokens = { ...tokens, ...next };
    ac.saveTokens?.(tokens);
  }

  async function request(opts) {
    await refreshIfNeeded();
    const doCall = async () =>
      http.request({
        provider: PROVIDER,
        classify: classifyTikTokError,
        ...opts,
        headers: { ...(await authHeaders()), ...(opts.headers ?? {}) },
      });
    try {
      return await doCall();
    } catch (err) {
      if (err?.kind === "auth" && tokens.refreshToken) {
        const next = await refreshTokens({ ...ac, tokens });
        tokens = { ...tokens, ...next };
        ac.saveTokens?.(tokens);
        return doCall();
      }
      throw err;
    }
  }

  function api(path, opts = {}) {
    return request({ url: `${TT_API}${path}`, ...opts });
  }

  return { request, api, tokens: () => tokens };
}

export { ProviderError };
