import { parseBody } from "./mock-http.js";

/**
 * Register an interceptor matching METHOD + path prefix, recording each matched request.
 * Returns the array of captured requests ({ path, query, body, headers }).
 */
export function on(mock, origin, method, pathPrefix, status, data, { headers, times = 1 } = {}) {
  const seen = [];
  const pool = mock.origin(origin);
  const i = pool
    .intercept({
      method,
      path: (p) => p.split("?")[0] === pathPrefix,
      body: (b) => {
        seen._body = b;
        return true;
      },
      headers: (h) => {
        seen._headers = h;
        return true;
      },
    })
    .reply((opts) => {
      const u = new URL(opts.path, origin);
      seen.push({
        path: u.pathname,
        query: Object.fromEntries(u.searchParams),
        body: typeof opts.body === "string" ? parseBody(opts.body) : opts.body,
        rawBody: opts.body,
        headers: opts.headers,
      });
      return {
        statusCode: status,
        data: typeof data === "function" ? data(u) : data,
        responseOptions: { headers: { "content-type": "application/json", ...(headers ?? {}) } },
      };
    });
  if (times > 1) i.times(times);
  return seen;
}
