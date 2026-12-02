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
    onCall({
      provider: req.provider,
      operation: req.operation,
      method,
      url: redactUrl(url),
      status: res.status,
      ms: Date.now() - started,
    });
    const ok = req.ok ? req.ok(res.status, res) : res.ok;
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
