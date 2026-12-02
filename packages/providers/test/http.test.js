import { describe, it, expect, afterEach } from "vitest";
import { createHttp, redactUrl, ProviderError, createPkcePair } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import crypto from "node:crypto";

let mock;
afterEach(async () => {
  await mock?.close();
  mock = null;
});

describe("http layer", () => {
  it("redacts secrets in URLs", () => {
    const u = redactUrl("https://graph.example/x?access_token=abc&client_secret=s&fields=id");
    expect(u).not.toContain("abc");
    expect(u).not.toContain("=s&");
    expect(u).toContain("fields=id");
  });

  it("reports each call and classifies 429 with Retry-After", async () => {
    mock = createMockHttp();
    const calls = [];
    const http = createHttp({ fetch: mock.fetch, onCall: (c) => calls.push(c) });
    mock
      .origin("https://api.example")
      .intercept({ path: "/a?access_token=T" })
      .reply(429, { e: 1 }, { headers: { "retry-after": "30" } });
    const err = await http
      .request({
        provider: "p",
        operation: "op",
        url: "https://api.example/a",
        query: { access_token: "T" },
      })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ kind: "rate_limit", retryAfterSec: 30, status: 429 });
    expect(calls[0]).toMatchObject({ provider: "p", operation: "op", status: 429 });
    expect(calls[0].url).not.toContain("=T");
  });

  it("maps network failures to kind=network (no real network: MockAgent blocks it)", async () => {
    mock = createMockHttp();
    const http = createHttp({ fetch: mock.fetch });
    const err = await http
      .request({ provider: "p", operation: "op", url: "https://unmocked.example/" })
      .catch((e) => e);
    expect(err.kind).toBe("network");
  });

  it("sends JSON and form bodies", async () => {
    mock = createMockHttp();
    const http = createHttp({ fetch: mock.fetch });
    const seen = [];
    const pool = mock.origin("https://api.example");
    pool
      .intercept({ path: "/j", method: "POST", body: (b) => (seen.push(b), true) })
      .reply(200, { ok: 1 });
    pool
      .intercept({ path: "/f", method: "POST", body: (b) => (seen.push(b), true) })
      .reply(200, { ok: 2 });
    await http.request({
      provider: "p",
      operation: "j",
      method: "POST",
      url: "https://api.example/j",
      json: { a: 1 },
    });
    const r = await http.request({
      provider: "p",
      operation: "f",
      method: "POST",
      url: "https://api.example/f",
      form: { b: "x y", skip: undefined },
    });
    // undici may evaluate a body matcher more than once.
    expect([...new Set(seen)]).toEqual(['{"a":1}', "b=x+y"]);
    expect(r.data).toEqual({ ok: 2 });
  });

  it("creates RFC 7636 S256 PKCE pairs", () => {
    const { verifier, challenge, method } = createPkcePair();
    expect(method).toBe("S256");
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(challenge).toBe(crypto.createHash("sha256").update(verifier).digest("base64url"));
  });
});
