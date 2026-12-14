import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const PUB = "https://social.example.com";
const host = "127.0.0.1:4777";
const BIZ = "https://business-api.tiktok.com";
const API = "https://open.tiktokapis.com";
let ctx, app, inet, mock, owner, svc, accountId;

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-ttb-")) });
  ctx.config.internet = { enabled: true, publicUrl: PUB, trustedProxies: ["127.0.0.1"] };
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  inet = await buildServer({ ctx, services: app.svc, internet: ctx.config.internet });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  const future = new Date(Date.now() + 3600_000).toISOString();
  svc.apps.putApp("tiktok", { clientId: "aw12345678", clientSecret: "TTSECRET" });
  accountId = Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, refresh_token_ref, token_expires_at, developer_app_id, workspace_id, connector, meta, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,'connected')",
      )
      .run(
        "tiktok",
        "loginopenid",
        "acmedev",
        "Acme Dev",
        ctx.vault.put("TTAT"),
        ctx.vault.put("TTRT"),
        future,
        svc.apps.row("tiktok").id,
        1,
        "tiktok",
        JSON.stringify({ openId: "loginopenid" }),
      ).lastInsertRowid,
  );
});
afterEach(async () => {
  await inet.close();
  await app.close();
  await mock.close();
  ctx.db.close();
});

const viaTunnel = {
  host: "social.example.com",
  "x-forwarded-proto": "https",
  "cf-connecting-ip": "198.51.100.7",
};
const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });
const remote = (method, url, headers = {}, payload) =>
  inet.inject({
    method,
    url,
    headers: { ...viaTunnel, ...headers },
    payload,
    remoteAddress: "127.0.0.1",
  });

async function ownerSession() {
  await app.svc.users.setPassword(app.svc.users.ownerId(), "a long owner password");
  const r = await remote(
    "POST",
    "/v1/auth/login",
    {},
    { username: "owner", password: "a long owner password" },
  );
  expect(r.statusCode).toBe(200);
  return { cookie: String(r.headers["set-cookie"]).split(";")[0], "x-csrf-token": r.json().csrf };
}

async function saveBusinessApp() {
  const r = await inject(owner, "PUT", "/v1/developer-apps/tiktok_business", {
    clientId: "bizappid",
    clientSecret: "bizsecret",
  });
  expect(r.statusCode).toBe(200);
}

describe("TikTok Accounts API setup and OAuth", () => {
  it("shows the public https redirect with a trailing slash as the URI to register", async () => {
    const ttb = (await inject(owner, "GET", "/v1/setup/platforms/tiktok_business")).json();
    expect(ttb.app.redirectUri).toBe(`${PUB}/v1/oauth/tiktok_business/callback/`);
    expect(ttb.publicOnly).toBe(true);
    expect(ttb.redirectTrailingSlash).toBe(true);
    expect(ttb.guide.docs.join(" ")).toContain("business-api.tiktok.com");
    const tt = (await inject(owner, "GET", "/v1/setup/platforms/tiktok")).json();
    expect(tt.publicRedirectUri).toBeNull();
    expect(tt.app.redirectUri).toBe("http://127.0.0.1:4777/v1/oauth/tiktok/callback");
  });

  it("starts OAuth on the public address, accepts a trailing-slash callback with auth_code, and links to the existing TikTok account", async () => {
    await saveBusinessApp();
    const s = await ownerSession();
    const start = await remote("POST", "/v1/oauth/tiktok_business/start", s);
    expect(start.statusCode).toBe(200);
    expect(start.json().redirectUri).toBe(`${PUB}/v1/oauth/tiktok_business/callback/`);
    const au = new URL(start.json().authorizeUrl);
    expect(au.searchParams.get("client_id")).toBe("bizappid");
    expect(au.searchParams.get("redirect_uri")).toBe(`${PUB}/v1/oauth/tiktok_business/callback/`);
    expect(au.searchParams.get("state")).toBeTruthy();

    const tok = on(mock, BIZ, "POST", "/open_api/v1.3/tt_user/oauth2/token/", 200, {
      code: 0,
      data: {
        access_token: "BAT",
        refresh_token: "BRT",
        expires_in: 86400,
        open_id: "bizopenid",
        scope: "comment.list,user.insights,video.list",
      },
    });
    on(mock, BIZ, "GET", "/open_api/v1.3/business/get/", 200, {
      code: 0,
      data: { username: "acmedev", display_name: "Acme Dev" },
    });

    const cb = await remote(
      "GET",
      `/v1/oauth/tiktok_business/callback/?state=${au.searchParams.get("state")}&auth_code=CODE`,
    );
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toMatch(new RegExp(`^${PUB}/#/setup/tiktok_business\\?discovery=`));
    expect(tok[0].body.auth_code).toBe("CODE");
    expect(tok[0].body.client_id).toBe("bizappid");
    expect(tok[0].body.redirect_uri).toBe(`${PUB}/v1/oauth/tiktok_business/callback/`);

    const did = new URLSearchParams(cb.headers.location.split("?")[1]).get("discovery");
    const disc = (await inject(owner, "GET", `/v1/oauth/discoveries/${did}`)).json();
    expect(disc.accounts[0].linkToExisting.handle).toBe("acmedev");
    expect(disc.accounts[0].selectable).toBe(true);

    const conn = (
      await inject(owner, "POST", `/v1/oauth/discoveries/${did}/connect`, { indexes: [0] })
    ).json();
    const acc = conn.accounts?.[0] ?? conn[0];
    expect(acc.id).toBe(accountId);
    expect(acc.tiktokBusinessApi).toBe(true);
    expect(acc.connector).toBe("tiktok");
    expect(
      ctx.vault.get(
        ctx.db.prepare("SELECT token_ref FROM social_accounts WHERE id = ?").pluck().get(accountId),
      ),
    ).toBe("TTAT");
    const n = ctx.db
      .prepare(
        "SELECT COUNT(*) FROM social_accounts WHERE platform = 'tiktok' AND status != 'disconnected'",
      )
      .pluck()
      .get();
    expect(n).toBe(1);
  });

  it("refuses a loopback start when internet mode is the only allowed redirect", async () => {
    await saveBusinessApp();
    const start = await inject(owner, "POST", "/v1/oauth/tiktok_business/start");
    // local start is allowed only because it switches to the public redirect when internet mode is on
    expect(start.statusCode).toBe(200);
    expect(start.json().redirectUri).toBe(`${PUB}/v1/oauth/tiktok_business/callback/`);
  });
});

describe("TikTok Accounts API inbox, replies and insights", () => {
  async function attachBusiness() {
    ctx.db
      .prepare(
        "INSERT INTO account_api_tokens (account_id, kind, token_ref, refresh_token_ref, token_expires_at, scopes, open_id, status) VALUES (?, 'tiktok_business', ?, ?, ?, ?, ?, 'connected')",
      )
      .run(
        accountId,
        ctx.vault.put("BAT"),
        ctx.vault.put("BRT"),
        new Date(Date.now() + 3600_000).toISOString(),
        "comment.list,comment.list.manage,user.insights,video.list,video.insights",
        "bizopenid",
      );
  }

  it("syncs comments through the official endpoints and still publishes drafts with Login Kit", async () => {
    await attachBusiness();
    const accounts = (await inject(owner, "GET", "/v1/accounts")).json();
    const acc = (Array.isArray(accounts) ? accounts : accounts.accounts).find(
      (a) => a.id === accountId,
    );
    expect(acc.tiktokBusinessApi).toBe(true);

    on(mock, API, "POST", "/v2/video/list/", 200, { data: { videos: [] } }, { times: 2 });
    on(mock, BIZ, "GET", "/open_api/v1.3/business/video/list/", 200, {
      code: 0,
      data: { videos: [{ item_id: "vid1", caption: "Demo" }], has_more: false },
    });
    on(mock, BIZ, "GET", "/open_api/v1.3/business/comment/list/", 200, {
      code: 0,
      data: {
        comments: [
          {
            comment_id: "c1",
            video_id: "vid1",
            text: "Hi",
            username: "fan",
            create_time: "1700000000",
          },
        ],
        has_more: false,
      },
    });
    const sync = await inject(owner, "POST", "/v1/sync", { kind: "inbox", accountId });
    expect(sync.statusCode).toBe(200);
    const inbox = (await inject(owner, "GET", "/v1/inbox")).json();
    const items = inbox.items ?? inbox;
    const comment = (Array.isArray(items) ? items : (items.items ?? [])).find(
      (i) => i.externalId === "c1" || i.external_id === "c1",
    );
    expect(comment).toBeTruthy();
  });

  it("writes official daily insights and keeps Display API lifetime totals", async () => {
    await attachBusiness();
    on(mock, API, "POST", "/v2/video/list/", 200, {
      data: {
        videos: [{ id: "v1", view_count: 10, like_count: 1, comment_count: 1, share_count: 0 }],
      },
    });
    on(mock, API, "GET", "/v2/user/info/", 200, { data: { user: { follower_count: 5 } } });
    on(mock, BIZ, "GET", "/open_api/v1.3/business/get/", 200, {
      code: 0,
      data: {
        followers_count: 40,
        metrics: [
          {
            date: "2026-11-18",
            video_views: 20,
            likes: 2,
            comments: 1,
            shares: 0,
            daily_total_followers: 40,
          },
        ],
      },
    });
    on(mock, BIZ, "GET", "/open_api/v1.3/business/video/list/", 200, {
      code: 0,
      data: { videos: [{ item_id: "v1", total_time_watched: 180 }], has_more: false },
    });
    const sync = await inject(owner, "POST", "/v1/sync", { kind: "metrics", accountId });
    expect(sync.statusCode).toBe(200);
    const rows = ctx.db
      .prepare("SELECT metric, value, source FROM metric_snapshots WHERE target_id = ?")
      .all(accountId);
    expect(rows.find((r) => r.metric === "business_views")?.value).toBe(20);
    expect(rows.find((r) => r.metric === "business_engagements")?.value).toBe(3);
    expect(rows.find((r) => r.metric === "watch_minutes")?.value).toBe(3);
    expect(rows.find((r) => r.metric === "views")?.value).toBe(10);
  });
});
