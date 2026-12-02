import { MockAgent, fetch as undiciFetch } from "undici";

/**
 * Mocked HTTP for tests: undici MockAgent with real network disabled.
 * Any request without a matching interceptor fails, so tests can never hit the internet.
 */
export function createMockHttp() {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const fetch = async (url, init = {}) => {
    // Production code uses Node's global FormData (from Node's bundled undici). Serialize it here so
    // the npm undici used for mocking sees the same multipart bytes and boundary header.
    if (init.body instanceof globalThis.FormData) {
      const r = new Response(init.body);
      init = {
        ...init,
        headers: { ...(init.headers ?? {}), "content-type": r.headers.get("content-type") },
        body: Buffer.from(await r.arrayBuffer()),
      };
    }
    return undiciFetch(url, { ...init, dispatcher: agent });
  };
  return {
    agent,
    fetch,
    origin: (o) => agent.get(o),
    assertDone: () => agent.assertNoPendingInterceptors(),
    close: () => agent.close(),
  };
}

/** Parse a form-urlencoded or JSON request body captured by an interceptor. */
export function parseBody(body) {
  if (!body) return {};
  const s = typeof body === "string" ? body : Buffer.from(body).toString("utf8");
  try {
    return JSON.parse(s);
  } catch {
    return Object.fromEntries(new URLSearchParams(s));
  }
}
