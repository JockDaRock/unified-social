import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { createConnectorRegistry, ProviderError } from "@unified-social/providers";
import { buildServer } from "../src/index.js";
import { createMockHttp, parseBody } from "../../../test-support/mock-http.js";

const host = "127.0.0.1:4777";
let ctx, app, mock, owner;

/** A fake connector that behaves like a real one but talks to https://auth.example. */
function fakeConnector() {
  return {
    id: "x",
    name: "Fake X",
    appPlatform: "x",
    accountPlatforms: ["x"],
    redirect: { defaultHost: "127.0.0.1", hosts: ["127.0.0.1"], path: "/oauth/x/callback" },
    usesPkce: true,
    scopes: ["a"],
    appFields: [
      { key: "clientId" },
      { key: "clientSecret", secret: true },
      { key: "clientType", extra: true, options: ["public", "confidential"] },
    ],
    guide: { title: "fake", steps: [] },
    validateApp: () => [],
    authorizeUrl: ({ app, redirectUri, state, pkce }) =>
      `https://auth.example/authorize?client_id=${app.clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}&code_challenge=${pkce.challenge}`,
    async exchange({ app, code, codeVerifier, redirectUri, http }) {
      const { data } = await http.request({
        provider: "fake",
        operation: "oauth.token",
        method: "POST",
        url: "https://auth.example/token",
        form: {
          code,
          code_verifier: codeVerifier,
          redirect_uri: redirectUri,
          client_id: app.clientId,
        },
      });
      return {
        accounts: [
          {
            platform: "x",
            externalId: "42",
            handle: "alex",
            displayName: "Alex",
            capabilities: ["publish"],
            tokens: {
              accessToken: data.access_token,
              refreshToken: data.refresh_token,
              expiresAt: "2099-01-01T00:00:00.000Z",
            },
          },
          { platform: "x", externalId: "43", handle: "other", tokens: { accessToken: "AT2" } },
        ],
      };
    },
    async health({ tokens }) {
      if (tokens.accessToken === "bad")
        throw new ProviderError("expired", { provider: "fake", kind: "auth" });
      return { ok: true };
    },
    async refresh({ tokens }) {
      return {
        accessToken: `${tokens.refreshToken}-new-access`,
        refreshToken: "RT-rotated",
        expiresAt: "2099-02-01T00:00:00.000Z",
      };
    },
    async revoke() {},
  };
}

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-wizard-")) });
  mock = createMockHttp();
  app = await buildServer({
    ctx,
    fetch: mock.fetch,
    connectors: createConnectorRegistry([fakeConnector()]),
  });
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

const saveApp = () =>
  app.inject({
    method: "PUT",
    url: "/v1/developer-apps/x",
    headers: owner,
    payload: {
      clientId: "client-123456",
      clientSecret: "test-client-secret-not-real",
      extra: { clientType: "confidential" },
    },
  });

async function runOAuth() {
  await saveApp();
  const start = (
    await app.inject({ method: "POST", url: "/v1/oauth/x/start", headers: owner })
  ).json();
  const state = new URL(start.authorizeUrl).searchParams.get("state");
  let tokenBody;
  mock
    .origin("https://auth.example")
    .intercept({ path: "/token", method: "POST", body: (b) => ((tokenBody = parseBody(b)), true) })
    .reply(200, { access_token: "AT1", refresh_token: "RT1", expires_in: 7200 });
  const cb = await app.inject({
    url: `/v1/oauth/x/callback?state=${state}&code=CODE1`,
    headers: { host },
  });
  return { start, state, cb, tokenBody: () => tokenBody };
}

describe("setup wizard API", () => {
  it("reports first-run status", async () => {
    const s = (await app.inject({ url: "/v1/setup/status", headers: owner })).json();
    expect(s.firstRun).toBe(true);
    expect(s.platforms[0]).toMatchObject({ id: "x", appConfigured: false, connectedAccounts: 0 });
  });

  it("stores the app secret only in the encrypted vault and never returns it", async () => {
    const res = await saveApp();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      configured: true,
      hasSecret: true,
      redirectUri: "http://127.0.0.1:4777/v1/oauth/x/callback",
    });
    expect(res.body).not.toContain("test-client-secret");
    const row = ctx.db.prepare("SELECT * FROM developer_apps").get();
    expect(JSON.stringify(row)).not.toContain("test-client-secret");
    const secret = ctx.db
      .prepare("SELECT ciphertext FROM secrets WHERE id = ?")
      .get(row.secret_ref);
    expect(Buffer.from(secret.ciphertext).toString("utf8")).not.toContain("test-client-secret");
    expect(ctx.vault.get(row.secret_ref)).toBe("test-client-secret-not-real");
    const view = await app.inject({ url: "/v1/setup/platforms/x", headers: owner });
    expect(view.body).not.toContain("test-client-secret");
    expect(fs.readFileSync(path.join(ctx.dataDir, "config.json"), "utf8")).not.toContain(
      "test-client-secret",
    );
  });

  it("keeps the secret when omitted and removes it when null", async () => {
    await saveApp();
    const keep = await app.inject({
      method: "PUT",
      url: "/v1/developer-apps/x",
      headers: owner,
      payload: { clientId: "client-123456" },
    });
    expect(keep.json().hasSecret).toBe(true);
    const drop = await app.inject({
      method: "PUT",
      url: "/v1/developer-apps/x",
      headers: owner,
      payload: { clientId: "client-123456", clientSecret: null },
    });
    expect(drop.json().hasSecret).toBe(false);
    expect(ctx.db.prepare("SELECT COUNT(*) n FROM secrets").get().n).toBe(0);
  });

  it("runs OAuth via the local callback, then lets the user pick accounts", async () => {
    const { start, cb, tokenBody } = await runOAuth();
    expect(start.redirectUri).toBe("http://127.0.0.1:4777/v1/oauth/x/callback");
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toMatch(/^http:\/\/127\.0\.0\.1:4777\/#\/setup\/x\?discovery=/);
    expect(tokenBody()).toMatchObject({ code: "CODE1", redirect_uri: start.redirectUri });
    expect(tokenBody().code_verifier.length).toBeGreaterThanOrEqual(43);
    const did = new URL(cb.headers.location.replace("#/", "")).searchParams.get("discovery");

    const disc = await app.inject({ url: `/v1/oauth/discoveries/${did}`, headers: owner });
    expect(disc.json().accounts.map((a) => a.handle)).toEqual(["alex", "other"]);
    expect(disc.body).not.toContain("AT1");
    expect(disc.body).not.toContain("RT1");

    const conn = await app.inject({
      method: "POST",
      url: `/v1/oauth/discoveries/${did}/connect`,
      headers: owner,
      payload: { indexes: [0] },
    });
    expect(conn.statusCode).toBe(200);
    expect(conn.json().accounts[0]).toMatchObject({
      handle: "alex",
      status: "connected",
      hasRefreshToken: true,
    });
    expect(conn.body).not.toContain("AT1");
    const acc = ctx.db.prepare("SELECT * FROM social_accounts").get();
    expect(ctx.vault.get(acc.token_ref)).toBe("AT1");
    expect(ctx.vault.get(acc.refresh_token_ref)).toBe("RT1");
    // Discovery is single-use.
    expect(
      (await app.inject({ url: `/v1/oauth/discoveries/${did}`, headers: owner })).statusCode,
    ).toBe(404);
    // External call was audited without secrets.
    const ev = ctx.db
      .prepare("SELECT * FROM audit_events WHERE action = 'external.fake.oauth.token'")
      .get();
    expect(ev).toBeTruthy();
    expect(ev.detail).not.toContain("CODE1");
    mock.assertDone();
  });

  it("rejects unknown, reused and denied OAuth states", async () => {
    const { state } = await runOAuth();
    const reused = await app.inject({
      url: `/v1/oauth/x/callback?state=${state}&code=CODE2`,
      headers: { host },
    });
    expect(reused.headers.location).toContain("error=");
    const forged = await app.inject({
      url: `/v1/oauth/x/callback?state=nope&code=x`,
      headers: { host },
    });
    expect(decodeURIComponent(forged.headers.location)).toContain(
      "Unknown or already-used OAuth state",
    );
    const start = (
      await app.inject({ method: "POST", url: "/v1/oauth/x/start", headers: owner })
    ).json();
    const st = new URL(start.authorizeUrl).searchParams.get("state");
    const denied = await app.inject({
      url: `/v1/oauth/x/callback?state=${st}&error=access_denied`,
      headers: { host },
    });
    expect(decodeURIComponent(denied.headers.location)).toContain("not granted");
  });

  it("refuses OAuth start before the app is saved", async () => {
    const res = await app.inject({ method: "POST", url: "/v1/oauth/x/start", headers: owner });
    expect(res.statusCode).toBe(400);
  });

  it("checks health, refreshes tokens and disconnects", async () => {
    const { cb } = await runOAuth();
    const did = new URL(cb.headers.location.replace("#/", "")).searchParams.get("discovery");
    const [acc] = (
      await app.inject({
        method: "POST",
        url: `/v1/oauth/discoveries/${did}/connect`,
        headers: owner,
        payload: { indexes: [0] },
      })
    ).json().accounts;

    expect(
      (
        await app.inject({ method: "POST", url: `/v1/accounts/${acc.id}/health`, headers: owner })
      ).json().ok,
    ).toBe(true);
    const r = (
      await app.inject({ method: "POST", url: `/v1/accounts/${acc.id}/refresh`, headers: owner })
    ).json();
    expect(r.tokenExpiresAt).toBe("2099-02-01T00:00:00.000Z");
    const row = ctx.db.prepare("SELECT * FROM social_accounts WHERE id = ?").get(acc.id);
    expect(ctx.vault.get(row.token_ref)).toBe("RT1-new-access");
    expect(ctx.vault.get(row.refresh_token_ref)).toBe("RT-rotated");

    ctx.vault.put("bad", row.token_ref);
    const h = (
      await app.inject({ method: "POST", url: `/v1/accounts/${acc.id}/health`, headers: owner })
    ).json();
    expect(h).toMatchObject({ ok: false, kind: "auth" });
    expect(h.account.status).toBe("needs_reauth");

    const del = await app.inject({
      method: "DELETE",
      url: `/v1/accounts/${acc.id}`,
      headers: owner,
    });
    expect(del.json()).toMatchObject({ ok: true, revoked: true });
    expect((await app.inject({ url: "/v1/accounts", headers: owner })).json()).toEqual([]);
    expect(ctx.db.prepare("SELECT COUNT(*) n FROM secrets").get().n).toBe(1); // only the app secret remains
  });

  it("blocks agents from connecting, refreshing or changing apps", async () => {
    const agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
    for (const [method, url] of [
      ["PUT", "/v1/developer-apps/x"],
      ["POST", "/v1/oauth/x/start"],
      ["DELETE", "/v1/accounts/1"],
      ["PUT", "/v1/settings/ai"],
      ["POST", "/v1/ai/test"],
    ]) {
      const res = await app.inject({ method, url, headers: agent, payload: {} });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }
    expect((await app.inject({ url: "/v1/setup/status", headers: agent })).statusCode).toBe(200);
  });
});

describe("settings + AI page API", () => {
  it("persists spend caps and missed-post settings", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: "/v1/settings",
      headers: owner,
      payload: {
        spendCaps: { x: { monthlyUsd: 12.5 } },
        missedPosts: { policy: "auto", autoPublishWindowMinutes: 30 },
      },
    });
    expect(res.json().spendCaps.x.monthlyUsd).toBe(12.5);
    const saved = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, "config.json"), "utf8"));
    expect(saved.spendCaps.x.monthlyUsd).toBe(12.5);
    expect(saved.missedPosts).toEqual({ policy: "auto", autoPublishWindowMinutes: 30 });
  });

  it("stores the AI key in the vault, hides it and runs the test button", async () => {
    const put = await app.inject({
      method: "PUT",
      url: "/v1/settings/ai",
      headers: owner,
      payload: {
        enabled: true,
        provider: "openai",
        baseUrl: "https://llm.example/v1",
        model: "m1",
        apiKey: "sk-test-123",
      },
    });
    expect(put.json()).toMatchObject({ enabled: true, hasApiKey: true });
    expect(put.body).not.toContain("sk-test-123");
    expect(fs.readFileSync(path.join(ctx.dataDir, "config.json"), "utf8")).not.toContain(
      "sk-test-123",
    );
    let auth;
    mock
      .origin("https://llm.example")
      .intercept({
        path: "/v1/chat/completions",
        method: "POST",
        headers: (h) => ((auth = h.authorization), true),
      })
      .reply(200, { choices: [{ message: { content: "OK" } }] });
    const t = (await app.inject({ method: "POST", url: "/v1/ai/test", headers: owner })).json();
    expect(t).toMatchObject({ ok: true, reply: "OK" });
    expect(auth).toBe("Bearer sk-test-123");
    expect(
      ctx.db
        .prepare("SELECT COUNT(*) n FROM audit_events WHERE action = 'external.ai.complete'")
        .get().n,
    ).toBe(1);
  });

  it("refuses to enable AI without provider, URL and model, and reports provider errors", async () => {
    expect(
      (
        await app.inject({
          method: "PUT",
          url: "/v1/settings/ai",
          headers: owner,
          payload: { enabled: true },
        })
      ).statusCode,
    ).toBe(400);
    await app.inject({
      method: "PUT",
      url: "/v1/settings/ai",
      headers: owner,
      payload: {
        enabled: true,
        provider: "ollama",
        baseUrl: "http://127.0.0.1:11434",
        model: "llama3",
      },
    });
    mock
      .origin("http://127.0.0.1:11434")
      .intercept({ path: "/api/chat", method: "POST" })
      .reply(500, {});
    const t = (await app.inject({ method: "POST", url: "/v1/ai/test", headers: owner })).json();
    expect(t.ok).toBe(false);
    expect(t.message).toContain("500");
  });
});
