import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { isAllowedHost, isAllowedOrigin } from "../src/security.js";

let app;
let ctx;
const host = "127.0.0.1:4777";

beforeAll(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-server-")) });
  app = await buildServer({ ctx });
});
afterAll(async () => app?.close());

const auth = () => ({ host, authorization: `Bearer ${ctx.config.apiToken}` });

describe("server", () => {
  it("serves /v1/health without auth", async () => {
    const res = await app.inject({ url: "/v1/health", headers: { host } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "ok", ai: { enabled: false } });
  });

  it("requires the local token for other /v1 routes", async () => {
    expect((await app.inject({ url: "/v1/posts", headers: { host } })).statusCode).toBe(401);
    expect((await app.inject({ url: "/v1/posts", headers: auth() })).statusCode).toBe(200);
  });

  it("rejects non-loopback Host and foreign Origin", async () => {
    expect(
      (await app.inject({ url: "/v1/health", headers: { host: "evil.example:4777" } })).statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ url: "/v1/health", headers: { host, origin: "https://evil.example" } }))
        .statusCode,
    ).toBe(403);
    expect(isAllowedHost("localhost:1")).toBe(true);
    expect(isAllowedOrigin("http://127.0.0.1:5173")).toBe(true);
  });

  it("creates drafts and audits them", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/posts",
      headers: {
        host,
        authorization: `Bearer ${ctx.config.agentToken}`,
        "x-unified-social-actor": "test",
      },
      payload: { content: "Hello from a test" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ status: "draft", origin: "agent:test" });
    const events = (await app.inject({ url: "/v1/audit-events", headers: auth() })).json();
    expect(events[0]).toMatchObject({ action: "post.create_draft", actor: "agent:test" });
  });

  it("derives the role from the token, not from a header", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/posts",
      headers: { ...auth(), "x-unified-social-actor": "agent:spoof" },
      payload: { content: "owner post" },
    });
    expect(res.json().origin).toBe("user");
    const agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
    expect((await app.inject({ url: "/v1/whoami", headers: agent })).json()).toMatchObject({
      role: "agent",
    });
    const denied = await app.inject({
      method: "PATCH",
      url: "/v1/settings",
      headers: agent,
      payload: {},
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe("owner_only");
  });

  it("publishes an OpenAPI 3.1 document", async () => {
    const doc = (await app.inject({ url: "/v1/openapi.json", headers: { host } })).json();
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths)).toContain("/v1/posts");
  });

  it("lists providers without opt-in integrations", async () => {
    const ids = (await app.inject({ url: "/v1/providers", headers: auth() }))
      .json()
      .map((p) => p.id);
    expect(ids).not.toContain("reddit");
    expect(ids).toContain("tiktok");
  });
});
