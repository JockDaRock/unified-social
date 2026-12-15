/**
 * Small HTTP client shared by provider adapters.
 *  - `fetch` is injected (global fetch in production; undici MockAgent in tests).
 *  - Every request is reported to `onCall` so the server can audit external calls.
 *  - Errors are normalised into ProviderError with a `kind` the services can act on.
 */

export class ProviderError extends Error {
  /**
   * @param {string} message
   * @param {{ provider: string, kind: 'auth'|'rate_limit'|'permission'|'invalid'|'quota'|'spend_cap'|'network'|'server'|'not_found'|'unknown', status?: number, code?: any, retryAfterSec?: number, detail?: any }} info
   */
  constructor(message, info) {
    super(message);
    this.name = "ProviderError";
    Object.assign(this, info);
  }
}

const BODY_MAX = 500;
const SECRET_KEYS =
  /token|secret|authorization|password|apikey|api_key|client_key|signature|proof|cookie/i;

/**
 * A short, token-free rendering of a platform's error response body, for last_error and the audit
 * log. JSON keys that look secret are masked, bearer/OAuth/access-token strings are masked, and the
 * result is capped at 500 characters. Returns null when the body is empty.
 * @param {any} data parsed JSON, or { raw: text } when the body was not JSON
 */
export function trimErrorBody(data) {
  if (data === undefined || data === null || data === "") return null;
  let text;
  try {
    text =
      typeof data === "string"
        ? data
        : JSON.stringify(data, (k, v) => (k && SECRET_KEYS.test(k) ? "REDACTED" : v));
  } catch {
    return null;
  }
  if (!text || text === "{}" || text === "null") return null;
  text = text
    .replace(/\b(Bearer|OAuth|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 REDACTED")
    .replace(
      /((?:access_token|refresh_token|client_secret|appsecret_proof|fb_exchange_token|input_token|code)=)[^&\s"']+/gi,
      "$1REDACTED",
    )
    .replace(/\b(?:EAA|IGQ|IGAA|ya29\.)[A-Za-z0-9._-]{20,}/g, "REDACTED");
  text = text.replace(/\s+/g, " ").trim();
  return text.length > BODY_MAX ? text.slice(0, BODY_MAX) + "..." : text;
}

/** Strip secrets from a URL before it is logged or audited. */
export function redactUrl(url) {
  try {
    const u = new URL(url);
    for (const k of [
      "access_token",
      "client_secret",
      "fb_exchange_token",
      "input_token",
      "appsecret_proof",
      "code",
      "auth_code",
      "refresh_token",
    ]) {
      if (u.searchParams.has(k)) u.searchParams.set(k, "REDACTED");
    }
    return u.toString();
  } catch {
    return "invalid-url";
  }
}

/**
 * @param {{ fetch?: typeof fetch, onCall?: (info: object) => void, classify?: (status: number, body: any, headers: Headers) => object|null }} [opts]
 */
export function createHttp(opts = {}) {
  const doFetch = opts.fetch ?? globalThis.fetch;
  const onCall = opts.onCall ?? (() => {});

  /**
   * @param {{ provider: string, operation: string, classify?: Function, responseType?: 'json'|'buffer', method?: string, url: string, query?: Record<string, any>, headers?: Record<string,string>, json?: any, form?: Record<string, any>, body?: any }} req
   */
  async function request(req) {
    const method = req.method ?? "GET";
    const url = new URL(req.url);
    for (const [k, v] of Object.entries(req.query ?? {})) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    const headers = { ...(req.headers ?? {}) };
    let body = req.body;
    if (req.json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(req.json);
    } else if (req.form) {
      headers["content-type"] = "application/x-www-form-urlencoded";
      const f = new URLSearchParams();
      for (const [k, v] of Object.entries(req.form))
        if (v !== undefined && v !== null) f.set(k, String(v));
      body = f.toString();
    }
    const started = Date.now();
    let res;
    try {
      res = await doFetch(url.toString(), { method, headers, body });
    } catch (err) {
      onCall({
        provider: req.provider,
        operation: req.operation,
        method,
        url: redactUrl(url),
        status: 0,
        ms: Date.now() - started,
        error: String(err?.message ?? err),
      });
      throw new ProviderError(
        `${req.provider}: network error calling ${req.operation}: ${err?.message ?? err}`,
        {
          provider: req.provider,
          kind: "network",
        },
      );
    }
    let data;
    if (req.responseType === "buffer" && res.ok) {
      data = Buffer.from(await res.arrayBuffer());
    } else {
      const text = await res.text();
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { raw: text };
      }
    }
    const ok = req.ok ? req.ok(res.status, res) : res.ok;
    // A failed call keeps the platform's own explanation (trimmed, token-free) in the audit log.
    const responseBody = ok ? null : trimErrorBody(data);
    onCall({
      provider: req.provider,
      operation: req.operation,
      method,
      url: redactUrl(url),
      status: res.status,
      ms: Date.now() - started,
      ...(responseBody ? { responseBody } : {}),
    });
    if (!ok) {
      const info =
        req.classify?.(res.status, data, res.headers) ??
        opts.classify?.(res.status, data, res.headers) ??
        defaultClassify(res.status, res.headers);
      throw new ProviderError(
        info.message ?? `${req.provider} ${req.operation} failed with HTTP ${res.status}`,
        {
          provider: req.provider,
          status: res.status,
          detail: data,
          responseBody,
          ...info,
        },
      );
    }
    return { status: res.status, data, headers: res.headers };
  }

  return { request };
}

function defaultClassify(status, headers) {
  if (status === 401) return { kind: "auth" };
  if (status === 403) return { kind: "permission" };
  if (status === 404) return { kind: "not_found" };
  if (status === 429) {
    const ra = Number(headers?.get?.("retry-after"));
    return { kind: "rate_limit", retryAfterSec: Number.isFinite(ra) ? ra : undefined };
  }
  if (status >= 500) return { kind: "server" };
  return { kind: "invalid" };
}
