import { ProviderError } from "../lib/http.js";
import { refreshTokens } from "./oauth.js";

/**
 * Authenticated X API v2 client for one account.
 *  - Bearer user access token; refreshed shortly before expiry and once on HTTP 401.
 *  - Rate limits: HTTP 429 with x-rate-limit-limit / x-rate-limit-remaining / x-rate-limit-reset
 *    (epoch seconds): https://docs.x.com/x-api/fundamentals/rate-limits
 *  - Every billable call goes through `spend.guard` first (estimate vs the user's monthly cap) and
 *    `spend.record` afterwards (actual resources returned).
 */
export const X_API = "https://api.x.com/2";

export function classifyXError(status, data, headers) {
  const detail =
    data?.detail ?? data?.title ?? data?.errors?.[0]?.message ?? data?.error ?? `HTTP ${status}`;
  const message = `X: ${detail}`;
  if (status === 401) return { kind: "auth", message };
  if (status === 429) {
    const reset = Number(headers?.get?.("x-rate-limit-reset"));
    const retryAfterSec =
      Number.isFinite(reset) && reset > 0
        ? Math.max(1, Math.ceil(reset - Date.now() / 1000))
        : undefined;
    return {
      kind: "rate_limit",
      message,
      retryAfterSec,
      rateLimit: {
        limit: headers?.get?.("x-rate-limit-limit"),
        remaining: headers?.get?.("x-rate-limit-remaining"),
        reset: headers?.get?.("x-rate-limit-reset"),
      },
    };
  }
  if (status === 402)
    return { kind: "quota", message: `${message} (X credits exhausted or billing limit reached)` };
  if (status === 403) return { kind: "permission", message };
  if (status === 404) return { kind: "not_found", message };
  if (status >= 500) return { kind: "server", message };
  return { kind: "invalid", message };
}

const noSpend = { guard: () => {}, record: () => {} };

/**
 * @param {{ app: any, account?: any, tokens: any, http: any, saveTokens?: (t: object) => void, spend?: { guard: (est: {op: string, usd: number}) => void, record: (r: {op: string, units: number, unitCost: number, detail?: any}) => void }, now?: () => number }} ac
 */
export function createXClient(ac) {
  const spend = ac.spend ?? noSpend;
  const now = ac.now ?? (() => Date.now());
  let tokens = { ...ac.tokens };

  async function refresh() {
    tokens = await refreshTokens({ app: ac.app, tokens, http: ac.http });
    ac.saveTokens?.(tokens);
    return tokens;
  }

  async function ensureFresh() {
    if (
      tokens.expiresAt &&
      tokens.refreshToken &&
      new Date(tokens.expiresAt).getTime() - now() < 60_000
    )
      await refresh();
  }

  /**
   * @param {{ method?: string, path: string, query?: object, json?: any, body?: any, headers?: object, operation: string, url?: string, cost?: { op: string, usd: number } }} req
   */
  async function call(req) {
    if (req.cost) spend.guard(req.cost);
    await ensureFresh();
    const send = () =>
      ac.http.request({
        provider: "x",
        operation: req.operation,
        method: req.method ?? "GET",
        url: req.url ?? `${X_API}${req.path}`,
        query: req.query,
        json: req.json,
        body: req.body,
        headers: { ...(req.headers ?? {}), authorization: `Bearer ${tokens.accessToken}` },
        classify: classifyXError,
      });
    try {
      return await send();
    } catch (err) {
      if (
        err instanceof ProviderError &&
        err.kind === "auth" &&
        tokens.refreshToken &&
        !req._retried
      ) {
        await refresh();
        req._retried = true;
        return send();
      }
      throw err;
    }
  }

  return {
    call,
    refresh,
    record: (r) => spend.record(r),
    get tokens() {
      return tokens;
    },
  };
}
