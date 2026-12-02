import { ProviderError } from "../lib/http.js";

/**
 * Authenticated LinkedIn API client for one account. Checked 2026-10-23 against:
 *  - Versioning (Linkedin-Version: YYYYMM, X-Restli-Protocol-Version: 2.0.0, /rest base; each
 *    version is supported for at least a year):
 *    https://learn.microsoft.com/en-us/linkedin/marketing/versioning
 *  - Rest.li 2.0 query syntax (List(...), (key:value) objects, URL-encoded URNs):
 *    https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/protocol-version
 *  - Rate limits (per app and per member per 24 h, reset at midnight UTC, HTTP 429):
 *    https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/rate-limits
 *  - Development tier (500 calls/app/day, 100 calls/member/day, no BATCH_GET, no webhooks):
 *    https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access
 * Every API call first takes one unit of the local daily call budget (ac.budget), so a busy
 * sync can't burn the whole Development-tier allowance; the budget resets at midnight UTC.
 */
export const LI_REST = "https://api.linkedin.com/rest";
export const LI_V2 = "https://api.linkedin.com/v2";
/** Latest version listed in LinkedIn's Marketing API versioning table on 2026-10-23. */
export const LI_DEFAULT_VERSION = "202610";
const PROVIDER = "linkedin";

export const CMA_HINT =
  "This needs the Community Management API on your LinkedIn app (a separate app, approved by LinkedIn). Until it is approved this feature stays off.";

/** URL-encode a Rest.li 2.0 query value (parentheses stay: they are Rest.li syntax). */
export const enc = (v) => encodeURIComponent(String(v));
/**
 * URL-encode a resource key for the path. Protocol 2.0 encodes the whole key, including "(" and
 * ")" (comment URNs contain them).
 */
export const encKey = (v) => enc(v).replace(/\(/g, "%28").replace(/\)/g, "%29");
/** Rest.li 2.0 list: List(a,b) with encoded items. */
export const list = (items) => `List(${items.map(enc).join(",")})`;
/** Rest.li 2.0 object: (k:v,k2:(..)) — values that are already Rest.li (objects) pass through. */
export const obj = (o) =>
  `(${Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k}:${typeof v === "object" && v.restli ? v.restli : enc(v)}`)
    .join(",")})`;
export const raw = (restli) => ({ restli });

/** Query string with Rest.li 2.0 values left as built (callers encode with enc/list/obj). */
export function qs(params) {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}=${typeof v === "object" && v.restli ? v.restli : enc(v)}`)
    .join("&");
}

export function classifyLinkedInError(status, data, headers) {
  const detail =
    data?.message ??
    data?.error_description ??
    data?.serviceErrorCode ??
    data?.error ??
    `HTTP ${status}`;
  const message = `LinkedIn: ${detail}`;
  if (status === 401) return { kind: "auth", message, code: data?.serviceErrorCode };
  if (status === 403)
    return {
      kind: "permission",
      message: `${message}. ${CMA_HINT}`,
      code: data?.serviceErrorCode,
      needsCma: true,
    };
  if (status === 404) return { kind: "not_found", message };
  // LinkedIn documents an error for a missing or sunset Linkedin-Version header without naming
  // the status code (UNVERIFIED: 426 is what partners report); both are matched here.
  if (status === 426 || (status === 400 && /version/i.test(String(detail))))
    return {
      kind: "invalid",
      message: `${message}. The LinkedIn API version is no longer supported: update "API version" in Setup (versions are listed at https://learn.microsoft.com/en-us/linkedin/marketing/versioning).`,
    };
  if (status === 429) {
    const ra = Number(headers?.get?.("retry-after"));
    return {
      kind: "rate_limit",
      message: `${message}. LinkedIn's daily limit for this app or member is used up; it resets at midnight UTC.`,
      retryAfterSec: Number.isFinite(ra) && ra > 0 ? ra : undefined,
    };
  }
  if (status >= 500) return { kind: "server", message };
  return { kind: "invalid", message, code: data?.serviceErrorCode };
}

const noBudget = { take: () => {} };

/**
 * @param {{ app: any, tokens: any, http: any, budget?: { take: (op: string) => void } }} ac
 */
export function createLinkedInClient(ac) {
  const budget = ac.budget ?? noBudget;
  const version = String(ac.app?.extra?.apiVersion || LI_DEFAULT_VERSION);
  const token = ac.tokens?.accessToken;

  /**
   * @param {{ method?: string, path?: string, url?: string, query?: object, json?: any, operation: string, restliMethod?: string, headers?: object, v2?: boolean }} req
   * @returns {Promise<{ status: number, data: any, headers: Headers }>}
   */
  async function call(req) {
    if (!token)
      throw new ProviderError("No LinkedIn token stored. Reconnect.", {
        provider: PROVIDER,
        kind: "auth",
      });
    budget.take(req.operation);
    const base = req.v2 ? LI_V2 : LI_REST;
    const q = req.query ? qs(req.query) : "";
    const url = (req.url ?? `${base}${req.path}`) + (q ? `?${q}` : "");
    const headers = {
      authorization: `Bearer ${token}`,
      ...(req.v2 ? {} : { "linkedin-version": version }),
      "x-restli-protocol-version": "2.0.0",
      ...(req.restliMethod ? { "x-restli-method": req.restliMethod } : {}),
      ...(req.headers ?? {}),
    };
    return ac.http.request({
      provider: PROVIDER,
      operation: req.operation,
      method: req.method ?? "GET",
      url,
      headers,
      json: req.json,
      classify: classifyLinkedInError,
    });
  }

  /** Upload bytes to a LinkedIn-issued upload URL (not an API call: no budget unit). */
  async function upload({ url, data, operation, contentType = "application/octet-stream" }) {
    return ac.http.request({
      provider: PROVIDER,
      operation,
      method: "PUT",
      url,
      // UNVERIFIED whether the upload URL needs the bearer token; LinkedIn's samples send it.
      headers: { authorization: `Bearer ${token}`, "content-type": contentType },
      body: data,
      classify: classifyLinkedInError,
    });
  }

  return { call, upload, version };
}

/** Scope list from a token response or stored string ("a b", "a,b"). */
export const splitScopes = (s) =>
  Array.isArray(s)
    ? s
    : String(s ?? "")
        .split(/[\s,]+/)
        .filter(Boolean);
