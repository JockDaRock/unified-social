import { ProviderError } from "../lib/http.js";
import { TTB_API, refreshTokens } from "./oauth.js";

export { TTB_API };
const PROVIDER = "tiktok_business";

/**
 * Business API often returns HTTP 200 with `{ code: 0, data }` on success and a
 * non-zero `code` on failure. Login Kit-style `{ error: { code, message } }` is also handled.
 */
export function classifyBusinessError(status, data) {
  const bizCode = typeof data?.code === "number" ? data.code : null;
  const err = data?.error;
  const code = err?.code ?? bizCode ?? "";
  const msg = `TikTok Accounts API: ${data?.message ?? err?.message ?? code ?? `HTTP ${status}`}`;
  const text = `${code} ${msg}`;
  if (bizCode && bizCode !== 0 && status < 400) {
    if (/access.?token|unauthorized|unauthenticated|40100|40001/i.test(text))
      return { kind: "auth", message: msg, code: bizCode };
    if (/rate.?limit|too many|40100|40130/i.test(text))
      return { kind: "rate_limit", message: msg, code: bizCode, retryAfterSec: 60 };
    if (/permission|scope|40300/i.test(text))
      return { kind: "permission", message: msg, code: bizCode };
    return { kind: "invalid", message: msg, code: bizCode };
  }
  if (/scope_not_authorized|scope_permission_missed/i.test(String(code)))
    return { kind: "permission", message: msg, detail: { code } };
  if (status === 401 || /access_token|unauthenticated/i.test(text))
    return { kind: "auth", message: msg };
  if (status === 403) return { kind: "permission", message: msg };
  if (status === 404) return { kind: "not_found", message: msg };
  if (status === 429) return { kind: "rate_limit", message: msg, retryAfterSec: 60 };
  if (status >= 500) return { kind: "server", message: msg };
  return { kind: "invalid", message: msg };
}

function serializeQuery(query = {}) {
  const out = {};
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null) continue;
    // Business API array params (e.g. fields) are sent as a JSON array in the query string.
    out[k] = Array.isArray(v) ? JSON.stringify(v) : v;
  }
  return out;
}

export function createBusinessClient(ac) {
  const http = ac.http;
  const app = ac.businessApp ?? ac.app;
  let tokens = ac.businessTokens ?? ac.tokens;

  async function authHeaders() {
    return { "Access-Token": tokens.accessToken };
  }

  async function refreshIfNeeded() {
    const exp = tokens.expiresAt ? Date.parse(tokens.expiresAt) : 0;
    if (exp && exp - Date.now() > 60_000) return;
    if (!tokens.refreshToken || !app?.clientId) return;
    const next = await refreshTokens({ app, tokens, http });
    tokens = { ...tokens, ...next };
    ac.saveBusinessTokens?.(tokens);
  }

  async function request(opts) {
    await refreshIfNeeded();
    const doCall = async () => {
      const res = await http.request({
        provider: PROVIDER,
        classify: classifyBusinessError,
        ...opts,
        query: serializeQuery(opts.query),
        headers: { ...(await authHeaders()), ...(opts.headers ?? {}) },
      });
      const data = res.data;
      if (data && typeof data.code === "number" && data.code !== 0) {
        const e = classifyBusinessError(res.status ?? 200, data);
        throw new ProviderError(e.message, { provider: PROVIDER, ...e });
      }
      return res;
    };
    try {
      return await doCall();
    } catch (err) {
      if (err?.kind === "auth" && tokens.refreshToken && app?.clientId) {
        const next = await refreshTokens({ app, tokens, http });
        tokens = { ...tokens, ...next };
        ac.saveBusinessTokens?.(tokens);
        return doCall();
      }
      throw err;
    }
  }

  function api(path, opts = {}) {
    const p = path.startsWith("/") ? path : `/${path}`;
    return request({ url: `${TTB_API}/open_api/v1.3${p}`, ...opts });
  }

  return { request, api, tokens: () => tokens };
}

export { ProviderError };
