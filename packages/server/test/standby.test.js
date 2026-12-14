import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterAll } from "vitest";
import { openContext } from "@unified-social/core";
import { createHttp } from "@unified-social/providers";
import { buildServer } from "../src/index.js";
import { StandbyError, applyInternetEnv, standbyFetch, standbyRequested } from "../src/standby.js";

const host = "127.0.0.1:4777";
const apps = [];
afterAll(async () => Promise.all(apps.map((a) => a.close())));

async function server(opts = {}) {
  const ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-standby-")) });
  const app = await buildServer({ ctx, ...opts });
  apps.push(app);
  return { ctx, app };
}

describe("standby mode", () => {
  it("is requested by --standby or UNIFIED_SOCIAL_STANDBY", () => {
    expect(standbyRequested({ flags: {}, env: {} })).toBe(false);
    expect(standbyRequested({ flags: { standby: true }, env: {} })).toBe(true);
    for (const v of ["1", "true", "YES", " on "])
      expect(standbyRequested({ flags: {}, env: { UNIFIED_SOCIAL_STANDBY: v } })).toBe(true);
    for (const v of ["", "0", "false", "no"])
      expect(standbyRequested({ flags: {}, env: { UNIFIED_SOCIAL_STANDBY: v } })).toBe(false);
    expect(
      standbyRequested({ flags: { standby: false }, env: { UNIFIED_SOCIAL_STANDBY: "1" } }),
    ).toBe(false);
  });

  it("standbyFetch refuses every request and reports only the origin", async () => {
    const seen = [];
    const f = standbyFetch({ onBlocked: (o) => seen.push(o) });
    await expect(f("https://graph.facebook.com/v21.0/me?access_token=SECRET")).rejects.toThrow(
      StandbyError,
    );
    expect(seen).toEqual(["https://graph.facebook.com"]);
    const err = await f("https://api.x.com/2/tweets").catch((e) => e);
    expect(err.code).toBe("standby_outbound_blocked");
    expect(err.message).not.toContain("SECRET");
  });

  it("provider HTTP calls fail before leaving the process", async () => {
    let reached = false;
    const http = createHttp({ fetch: standbyFetch({ onBlocked: () => (reached = true) }) });
    await expect(
      http.request({
        provider: "x",
        operation: "post",
        method: "POST",
        url: "https://api.x.com/2/tweets",
        json: {},
      }),
    ).rejects.toThrow();
    expect(reached).toBe(true);
  });

  it("health reports standby, and the services' outbound fetch is blocked", async () => {
    let real = 0;
    const { app, ctx } = await server({
      standby: true,
      fetch: async () => {
        real += 1;
        return new Response("{}");
      },
    });
    const res = await app.inject({ url: "/v1/health", headers: { host } });
    expect(res.json()).toMatchObject({ status: "ok", standby: true });
    // AI is the simplest path through the services' shared fetch.
    ctx.config.ai = {
      enabled: true,
      provider: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "m",
      apiKeySecretId: null,
    };
    app.svc.ai.rebuild();
    await expect(
      app.svc.ai.client.complete({ messages: [{ role: "user", content: "hi" }] }),
    ).rejects.toThrow(/Standby mode/);
    expect(real).toBe(0);
  });

  it("is off by default", async () => {
    const { app } = await server();
    const res = await app.inject({ url: "/v1/health", headers: { host } });
    expect(res.json().standby).toBe(false);
  });
});

describe("UNIFIED_SOCIAL_INTERNET_URL", () => {
  it("turns internet mode on in memory with split-deployment settings", () => {
    const cfg = { internet: { enabled: false, port: 4781, trustedProxies: ["127.0.0.1"] } };
    expect(
      applyInternetEnv(cfg, {
        UNIFIED_SOCIAL_INTERNET_URL: "https://social.example.com/unified-social/",
        UNIFIED_SOCIAL_UI_URL: "https://www.example.com/analytics/unified-social/",
        UNIFIED_SOCIAL_INTERNET_BIND_HOST: "0.0.0.0",
        UNIFIED_SOCIAL_TRUST_GATEWAY_HTTP: "true",
        UNIFIED_SOCIAL_TRUST_GATEWAY_HOST: "true",
        UNIFIED_SOCIAL_TRUSTED_PROXIES: "10.0.0.0/8, 127.0.0.1",
      }),
    ).toBe("https://social.example.com/unified-social");
    expect(cfg.internet).toEqual({
      enabled: true,
      port: 4781,
      bindHost: "0.0.0.0",
      publicUrl: "https://social.example.com/unified-social",
      uiUrl: "https://www.example.com/analytics/unified-social",
      trustGatewayHttp: true,
      trustGatewayHost: true,
      trustedProxies: ["10.0.0.0/8", "127.0.0.1"],
    });
  });
  it("does nothing when unset and refuses http", () => {
    const cfg = { internet: { enabled: false } };
    expect(applyInternetEnv(cfg, {})).toBeNull();
    expect(cfg.internet.enabled).toBe(false);
    expect(() => applyInternetEnv(cfg, { UNIFIED_SOCIAL_INTERNET_URL: "http://x.io" })).toThrow();
  });
});
