import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import https from "node:https";
import crypto from "node:crypto";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { listJobs } from "@unified-social/jobs";
import { buildServer, startServer } from "../src/index.js";
import { generateSelfSignedCert, localTls, startHttpsRedirectListener } from "../src/local-tls.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const host = "127.0.0.1:4777";
const IGG = "https://graph.instagram.com";
const IGA = "https://api.instagram.com";
const IGID = "17841400000000001";
const DAY = 86400_000;
let ctx, app, mock, owner, svc;

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-iglogin-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

const inject = (method, url, payload) => app.inject({ method, url, headers: owner, payload });

function mockLogin({ userId = IGID, username = "alexbrand" } = {}) {
  on(mock, IGA, "POST", "/oauth/access_token", 200, {
    data: [{ access_token: "IGSHORT", user_id: userId, permissions: "instagram_business_basic" }],
  });
  on(mock, IGG, "GET", "/access_token", 200, { access_token: "IGLONG", expires_in: 5183944 });
  on(mock, IGG, "GET", "/v26.0/me", 200, {
    data: [{ id: "AS1", user_id: userId, username, name: "Alex Brand", account_type: "BUSINESS" }],
  });
}

async function saveApp() {
  const r = await inject("PUT", "/v1/developer-apps/instagram_login", {
    clientId: "9876543",
    clientSecret: "IGSECRET",
  });
  expect(r.statusCode).toBe(200);
  return r.json();
}

async function login(opts) {
  const start = (await inject("POST", "/v1/oauth/instagram_login/start")).json();
  const state = new URL(start.authorizeUrl).searchParams.get("state");
  mockLogin(opts);
  const cb = await app.inject({
    url: `/v1/oauth/instagram_login/callback?code=AQD1%23_&state=${state}`,
    headers: { host },
  });
  expect(cb.statusCode).toBe(302);
  const did = new URL(cb.headers.location.replace("#/", "")).searchParams.get("discovery");
  return { did, start };
}

function seedMetaIg(externalId, handle) {
  const appRow = svc.apps.row("facebook");
  return Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, developer_app_id, status) VALUES ('instagram',?,?,?,?,?,'connected')",
      )
      .run(externalId, handle, handle, ctx.vault.put("PAGETOKEN"), appRow.id).lastInsertRowid,
  );
}

describe("Instagram Login: wizard and connection (mocked HTTP)", () => {
  it("shows the https redirect URI, the account-type note and the paste fallback", async () => {
    const view = await saveApp();
    expect(view.redirectUri).toBe("https://localhost:4778/v1/oauth/instagram_login/callback");
    const p = (await inject("GET", "/v1/setup/platforms/instagram_login")).json();
    expect(p).toMatchObject({
      name: "Instagram (Instagram Login)",
      implemented: true,
      supportsPastedToken: false,
      supportsPastedRedirect: true,
      redirectScheme: "https",
      app: { configured: true, hasSecret: true },
    });
    expect(p.redirectNote).toMatch(/https/);
    expect(p.guide.accountTypes.title).toMatch(/Personal accounts are not supported/);
    expect(p.guide.steps.map((s) => s.title)).toContain("Register the redirect URL");
    const status = (await inject("GET", "/v1/setup/status")).json();
    expect(status.platforms.map((x) => x.id)).toEqual([
      "meta",
      "x",
      "instagram_login",
      "linkedin",
      "linkedin_cma",
      "youtube",
      "tiktok",
      "tiktok_business",
    ]);
    // Its app is separate from the Meta (Facebook Login) app.
    expect((await inject("GET", "/v1/setup/platforms/meta")).json().app.configured).toBe(false);
  });

  it("connects through the callback; the account is stored with its connector", async () => {
    await saveApp();
    const { did, start } = await login();
    const u = new URL(start.authorizeUrl);
    expect(u.searchParams.get("redirect_uri")).toBe(
      "https://localhost:4778/v1/oauth/instagram_login/callback",
    );
    const disc = (await inject("GET", `/v1/oauth/discoveries/${did}`)).json();
    expect(disc.accounts).toHaveLength(1);
    expect(disc.accounts[0]).toMatchObject({ externalId: IGID, selectable: true });
    expect(JSON.stringify(disc)).not.toContain("IGLONG");
    const res = await inject("POST", `/v1/oauth/discoveries/${did}/connect`, { indexes: [0] });
    expect(res.statusCode).toBe(200);
    const [acc] = res.json().accounts;
    expect(acc).toMatchObject({
      platform: "instagram",
      connector: "instagram_login",
      handle: "alexbrand",
      refreshable: true,
      autoRefresh: true,
    });
    expect(new Date(acc.tokenExpiresAt).getTime()).toBeGreaterThan(Date.now() + 59 * DAY);
    const row = ctx.db.prepare("SELECT * FROM social_accounts WHERE id = ?").get(acc.id);
    expect(row.connector).toBe("instagram_login");
    expect(ctx.vault.get(row.token_ref)).toBe("IGLONG");
    // Listed under its own connector, not under Facebook Login.
    expect(
      (await inject("GET", "/v1/setup/platforms/instagram_login")).json().accounts,
    ).toHaveLength(1);
    expect((await inject("GET", "/v1/setup/platforms/meta")).json().accounts).toHaveLength(0);
  });

  it("finishes from a pasted redirected URL, and rejects other URLs", async () => {
    await saveApp();
    const start = (await inject("POST", "/v1/oauth/instagram_login/start")).json();
    const state = new URL(start.authorizeUrl).searchParams.get("state");
    const wrong = await inject("POST", "/v1/oauth/instagram_login/redirect-url", {
      url: `https://evil.example/oauth/instagram_login/callback?code=X&state=${state}`,
    });
    expect(wrong.statusCode).toBe(400);
    mockLogin();
    const ok = await inject("POST", "/v1/oauth/instagram_login/redirect-url", {
      url: `https://localhost:4778/v1/oauth/instagram_login/callback?code=AQD1&state=${state}#_`,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().discoveryId).toMatch(/[0-9a-f-]{36}/);
    // The state was consumed: pasting again fails.
    const again = await inject("POST", "/v1/oauth/instagram_login/redirect-url", {
      url: `https://localhost:4778/v1/oauth/instagram_login/callback?code=AQD1&state=${state}`,
    });
    expect(again.statusCode).toBe(400);
  });
});

describe("Instagram Login: cross-connector duplicates", () => {
  it("blocks an account already connected through Facebook Login (same IG user id)", async () => {
    svc.apps.putApp("meta", { clientId: "1234567", clientSecret: "test-meta-app-secret" });
    const metaId = seedMetaIg(IGID, "alexbrand");
    await saveApp();
    const { did } = await login();
    const disc = (await inject("GET", `/v1/oauth/discoveries/${did}`)).json();
    expect(disc.accounts[0]).toMatchObject({
      selectable: false,
      alreadyConnected: false,
      otherConnector: { connector: "meta", name: "Facebook + Instagram" },
    });
    const res = await inject("POST", `/v1/oauth/discoveries/${did}/connect`, { indexes: [0] });
    expect(res.statusCode).toBe(409);
    expect(res.json().message).toMatch(/already connected through “Facebook \+ Instagram”/);
    // The Facebook Login row is untouched.
    const row = ctx.db.prepare("SELECT * FROM social_accounts WHERE id = ?").get(metaId);
    expect(row).toMatchObject({ connector: null, status: "connected" });
    expect(ctx.vault.get(row.token_ref)).toBe("PAGETOKEN");
  });

  it("falls back to the username when the ids differ", async () => {
    svc.apps.putApp("meta", { clientId: "1234567", clientSecret: "test-meta-app-secret" });
    seedMetaIg("IGFB1", "AlexBrand");
    await saveApp();
    const { did } = await login({ userId: "999", username: "alexbrand" });
    const res = await inject("POST", `/v1/oauth/discoveries/${did}/connect`, { indexes: [0] });
    expect(res.statusCode).toBe(409);
  });

  it("allows it once the Facebook Login account is disconnected, and reconnecting updates", async () => {
    svc.apps.putApp("meta", { clientId: "1234567", clientSecret: "test-meta-app-secret" });
    const metaId = seedMetaIg(IGID, "alexbrand");
    await inject("DELETE", `/v1/accounts/${metaId}`);
    await saveApp();
    let { did } = await login();
    const first = await inject("POST", `/v1/oauth/discoveries/${did}/connect`, { indexes: [0] });
    expect(first.statusCode).toBe(200);
    expect(first.json().accounts[0]).toMatchObject({ id: metaId, connector: "instagram_login" });
    ({ did } = await login());
    const disc = (await inject("GET", `/v1/oauth/discoveries/${did}`)).json();
    expect(disc.accounts[0]).toMatchObject({ alreadyConnected: true, otherConnector: null });
    const again = await inject("POST", `/v1/oauth/discoveries/${did}/connect`, { indexes: [0] });
    expect(again.json().accounts[0].id).toBe(metaId);
  });
});

describe("Instagram Login: token refresh job", () => {
  async function connected() {
    await saveApp();
    const { did } = await login();
    return (await inject("POST", `/v1/oauth/discoveries/${did}/connect`, { indexes: [0] })).json()
      .accounts[0].id;
  }
  const setToken = (id, { issuedDaysAgo, expiresInDays }) => {
    const r = ctx.db.prepare("SELECT meta FROM social_accounts WHERE id = ?").get(id);
    const meta = {
      ...JSON.parse(r.meta),
      tokenIssuedAt: new Date(Date.now() - issuedDaysAgo * DAY).toISOString(),
    };
    ctx.db
      .prepare("UPDATE social_accounts SET meta = ?, token_expires_at = ? WHERE id = ?")
      .run(JSON.stringify(meta), new Date(Date.now() + expiresInDays * DAY).toISOString(), id);
  };

  it("queues refresh_tokens and refreshes tokens that are due", async () => {
    const id = await connected();
    expect(svc.connections.refreshCandidates()).toEqual([]); // fresh token: nothing due
    svc.scheduler.tick();
    expect(listJobs(ctx.db).filter((j) => j.type === "refresh_tokens")).toHaveLength(1);
    svc.scheduler.tick();
    expect(listJobs(ctx.db).filter((j) => j.type === "refresh_tokens")).toHaveLength(1);

    setToken(id, { issuedDaysAgo: 35, expiresInDays: 25 });
    const seen = on(mock, IGG, "GET", "/refresh_access_token", 200, {
      access_token: "IGNEW",
      expires_in: 5184000,
    });
    await svc.jobHandlers.refresh_tokens({});
    expect(seen[0].query).toEqual({ grant_type: "ig_refresh_token", access_token: "IGLONG" });
    const row = ctx.db.prepare("SELECT * FROM social_accounts WHERE id = ?").get(id);
    expect(ctx.vault.get(row.token_ref)).toBe("IGNEW");
    expect(row.status).toBe("connected");
    expect(new Date(row.token_expires_at).getTime()).toBeGreaterThan(Date.now() + 59 * DAY);
    expect(JSON.parse(row.meta).tokenIssuedAt).toBeTruthy();
    expect(svc.connections.refreshCandidates()).toEqual([]);
  });

  it("marks the account Needs reconnect when the refresh is refused", async () => {
    const id = await connected();
    setToken(id, { issuedDaysAgo: 55, expiresInDays: 5 });
    on(mock, IGG, "GET", "/refresh_access_token", 400, {
      error: { message: "Error validating access token", type: "OAuthException", code: 190 },
    });
    await svc.jobHandlers.refresh_tokens({});
    const row = ctx.db.prepare("SELECT * FROM social_accounts WHERE id = ?").get(id);
    expect(row.status).toBe("needs_reauth");
    expect(row.last_error).toMatch(/Token refresh failed/);
    expect(ctx.vault.get(row.token_ref)).toBe("IGLONG"); // the stored token is not dropped
  });

  it("keeps retrying after a network error, and flags an already-expired token", async () => {
    const id = await connected();
    setToken(id, { issuedDaysAgo: 55, expiresInDays: 5 });
    on(mock, IGG, "GET", "/refresh_access_token", 503, {});
    await svc.jobHandlers.refresh_tokens({});
    let row = ctx.db.prepare("SELECT * FROM social_accounts WHERE id = ?").get(id);
    expect(row.status).toBe("error");
    expect(svc.connections.refreshCandidates()).toEqual([id]);
    setToken(id, { issuedDaysAgo: 61, expiresInDays: -1 });
    await svc.jobHandlers.refresh_tokens({});
    row = ctx.db.prepare("SELECT * FROM social_accounts WHERE id = ?").get(id);
    expect(row.status).toBe("needs_reauth");
    expect(row.last_error).toMatch(/expired/);
  });

  it("refuses a manual refresh before the token is 24 hours old", async () => {
    const id = await connected();
    const res = await inject("POST", `/v1/accounts/${id}/refresh`);
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/24 hours/);
  });
});

describe("local https listener for the redirect", () => {
  it("makes a valid self-signed certificate for localhost", () => {
    const c = generateSelfSignedCert({ now: new Date("2026-10-23T12:00:00Z") });
    const x = new crypto.X509Certificate(c.cert);
    expect(x.verify(x.publicKey)).toBe(true);
    expect(x.subjectAltName).toContain("DNS:localhost");
    expect(x.subjectAltName).toContain("IP Address:127.0.0.1");
    expect(x.checkHost("localhost")).toBe("localhost");
    expect(new Date(x.validTo).getTime()).toBeGreaterThan(Date.parse("2027-10-01"));
  });

  it("stores it under its own vault ids and reuses it", () => {
    const before = ctx.db.prepare("SELECT COUNT(*) AS n FROM secrets").get().n;
    const a = localTls(ctx.vault);
    const b = localTls(ctx.vault);
    expect(b.cert).toBe(a.cert);
    expect(ctx.db.prepare("SELECT COUNT(*) AS n FROM secrets").get().n).toBe(before + 2);
  });

  it("forwards only the callback path to the http server, keeping the query", async () => {
    const tls = generateSelfSignedCert();
    const l = await startHttpsRedirectListener({
      port: 0,
      targetPort: 4777,
      paths: ["/v1/oauth/instagram_login/callback"],
      tls,
      logger: { info() {} },
    });
    const get = (p, hostHeader = "localhost") =>
      new Promise((resolve, reject) => {
        https
          .get(
            {
              host: "127.0.0.1",
              port: l.port,
              path: p,
              ca: tls.cert,
              servername: "localhost",
              headers: { host: hostHeader },
            },
            (res) => {
              res.resume();
              resolve(res);
            },
          )
          .on("error", reject);
      });
    try {
      const ok = await get("/v1/oauth/instagram_login/callback?code=A%23_&state=S");
      expect(ok.statusCode).toBe(302);
      expect(ok.headers.location).toBe(
        "http://127.0.0.1:4777/v1/oauth/instagram_login/callback?code=A%23_&state=S",
      );
      expect((await get("/v1/health")).statusCode).toBe(404);
      expect((await get("/v1/oauth/instagram_login/callback", "evil.example")).statusCode).toBe(
        404,
      );
    } finally {
      await l.close();
    }
  });

  it("startServer starts the listener on port + 1 when the Instagram Login app is saved", async () => {
    await saveApp();
    const port = 41000 + Math.floor(Math.random() * 2000);
    const live = await startServer({ ctx, port, logger: false });
    try {
      expect(live.svc.httpsRedirect).toMatchObject({ status: "listening", port: port + 1 });
      const res = await new Promise((resolve, reject) => {
        https
          .get(
            {
              host: "127.0.0.1",
              port: port + 1,
              path: "/v1/oauth/instagram_login/callback?code=A&state=S",
              rejectUnauthorized: false,
            },
            (r) => {
              r.resume();
              resolve(r);
            },
          )
          .on("error", reject);
      });
      expect(res.headers.location).toBe(
        `http://127.0.0.1:${port}/v1/oauth/instagram_login/callback?code=A&state=S`,
      );
    } finally {
      await live.close();
    }
  });
});
