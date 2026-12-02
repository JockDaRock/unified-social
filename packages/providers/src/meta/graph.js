import crypto from "node:crypto";
import { ProviderError } from "../lib/http.js";

/**
 * Minimal Graph API client.
 * - Version: v26.0, the latest at the time of writing (Graph API changelog:
 *   https://developers.facebook.com/docs/graph-api/changelog).
 * - Every call with a user/Page token carries appsecret_proof (HMAC-SHA256 of the token keyed with
 *   the app secret): https://developers.facebook.com/docs/graph-api/securing-requests
 * - Errors use the Graph error object {error:{message,type,code,error_subcode}}:
 *   https://developers.facebook.com/docs/graph-api/guides/error-handling
 */
export const GRAPH_VERSION = "v26.0";
export const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;
// Instagram API with Instagram Login uses graph.instagram.com with Instagram User tokens
// (content-publishing and comment-moderation pages, "Host URL").
export const IG_GRAPH_BASE = `https://graph.instagram.com/${GRAPH_VERSION}`;

const RATE_LIMIT_CODES = new Set([4, 17, 32, 341, 613, 80001, 80002, 80004]);
const PERMISSION_CODES = new Set([10, 3, 200, 299]);

/** Map a Graph error onto ProviderError kinds. label prefixes the message ("Meta", "Instagram"). */
export function classifyGraphError(status, data, label = "Meta") {
  const e = data?.error ?? {};
  const code = Number(e.code);
  const base = {
    code,
    subcode: e.error_subcode,
    message: `${label}: ${e.message ?? `HTTP ${status}`}`,
  };
  if (code === 190 || code === 102 || status === 401) return { ...base, kind: "auth" };
  if (RATE_LIMIT_CODES.has(code)) return { ...base, kind: "rate_limit" };
  if (PERMISSION_CODES.has(code) || (code >= 200 && code <= 299) || code === 368)
    return { ...base, kind: "permission" };
  if (code === 1 || code === 2 || status >= 500) return { ...base, kind: "server" };
  return { ...base, kind: "invalid" };
}

export const appSecretProof = (token, secret) =>
  crypto.createHmac("sha256", secret).update(token).digest("hex");

/**
 * @param {{ http: any, appSecret: string, provider?: string, base?: string, proof?: boolean }} opts
 *   base: API root (default graph.facebook.com). proof: send appsecret_proof (default true).
 *   UNVERIFIED whether graph.instagram.com accepts appsecret_proof, so the Instagram Login
 *   connector turns it off (docs/PLATFORM-NOTES.md).
 */
export function createGraph({
  http,
  appSecret,
  provider = "meta",
  base = GRAPH_BASE,
  proof = true,
}) {
  const label = base === IG_GRAPH_BASE ? "Instagram" : "Meta";
  const classify = (status, data) => classifyGraphError(status, data, label);
  const withProof = (token, query = {}) =>
    token
      ? proof
        ? { ...query, access_token: token, appsecret_proof: appSecretProof(token, appSecret) }
        : { ...query, access_token: token }
      : query;

  async function call(method, path, { token, query, form, body, headers, operation, url } = {}) {
    const { data } = await http.request({
      provider,
      operation: operation ?? `${method} ${path.replace(/\d{5,}/g, "{id}")}`,
      method,
      url: url ?? `${base}${path}`,
      query: withProof(token, query),
      form,
      body,
      headers,
      classify,
    });
    if (data?.error) {
      // Some Graph errors arrive with HTTP 200; treat them like failures.
      const info = classify(200, data);
      throw new ProviderError(info.message, { provider, status: 200, ...info, detail: data });
    }
    return data;
  }

  /** Follow `paging.next` up to maxPages. */
  async function paged(path, opts, maxPages = 5) {
    const out = [];
    let next = null;
    for (let i = 0; i < maxPages; i++) {
      const data = next
        ? await call("GET", "", { ...opts, url: next, query: {} })
        : await call("GET", path, opts);
      out.push(...(data?.data ?? []));
      next = data?.paging?.next;
      if (!next) break;
    }
    return out;
  }

  return {
    get: (path, opts) => call("GET", path, opts),
    post: (path, opts) => call("POST", path, opts),
    del: (path, opts) => call("DELETE", path, opts),
    paged,
  };
}
