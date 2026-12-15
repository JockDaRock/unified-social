import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";
import { makeUser, bearer } from "../../../test-support/users.js";

const PUB = "https://social.example.com";
const host = "127.0.0.1:4777";
const A = "https://api.x.com";
let ctx, app, inet, mock, owner;

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-puboauth-")) });
  ctx.config.internet = { enabled: true, publicUrl: PUB, trustedProxies: ["127.0.0.1"] };
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  inet = await buildServer({ ctx, services: app.svc, internet: ctx.config.internet });
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  await app.inject({
    method: "PUT",
    url: "/v1/developer-apps/x",
    headers: owner,
    payload: { clientId: "Q2xpZW50SUQxMjM0NTY", extra: { clientType: "public" } },
  });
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

describe("OAuth through the public (internet-mode) address", () => {
  it("lists the public redirect URI next to the loopback one (none for TikTok)", async () => {
    const x = (await app.inject({ url: "/v1/setup/platforms/x", headers: owner })).json();
    expect(x.app.redirectUri).toBe("http://127.0.0.1:4777/oauth/x/callback");
    expect(x.publicRedirectUri).toBe(`${PUB}/oauth/x/callback`);
    const yt = (await app.inject({ url: "/v1/setup/platforms/youtube", headers: owner })).json();
    expect(yt.publicRedirectUri).toBe(`${PUB}/oauth/youtube/callback`);
    const tt = (await app.inject({ url: "/v1/setup/platforms/tiktok", headers: owner })).json();
    expect(tt.publicRedirectUri).toBeNull();
    const ttb = (
      await app.inject({ url: "/v1/setup/platforms/tiktok_business", headers: owner })
    ).json();
    expect(ttb.app.redirectUri).toBe(`${PUB}/oauth/tiktok_business/callback/`);
    expect(ttb.publicOnly).toBe(true);
  });

  it("the signed-in owner connects X end to end on the public address", async () => {
    const s = await ownerSession();
    const start = await remote("POST", "/v1/oauth/x/start", s);
    expect(start.statusCode).toBe(200);
    expect(start.json().redirectUri).toBe(`${PUB}/oauth/x/callback`);
    const au = new URL(start.json().authorizeUrl);
    expect(au.searchParams.get("redirect_uri")).toBe(`${PUB}/oauth/x/callback`);
    const tok = on(mock, A, "POST", "/2/oauth2/token", 200, {
      access_token: "AT",
      refresh_token: "RT",
      expires_in: 7200,
      scope: "tweet.read tweet.write users.read offline.access media.write",
    });
    on(mock, A, "GET", "/2/users/me", 200, { data: { id: "42", name: "Alex", username: "alex" } });
    // The platform sends the browser back without our cookie (cross-site); the state is the proof.
    const cb = await remote(
      "GET",
      `/oauth/x/callback?state=${au.searchParams.get("state")}&code=C`,
    );
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toMatch(new RegExp(`^${PUB}/#/setup/x\\?discovery=`));
    expect(tok[0].body.redirect_uri).toBe(`${PUB}/oauth/x/callback`);
  });

  it("the loopback flow is unchanged, and a state never finishes on the other address", async () => {
    const local = (
      await app.inject({ method: "POST", url: "/v1/oauth/x/start", headers: owner })
    ).json();
    expect(local.redirectUri).toBe("http://127.0.0.1:4777/oauth/x/callback");
    const state = new URL(local.authorizeUrl).searchParams.get("state");
    const cross = await remote("GET", `/oauth/x/callback?state=${state}&code=C`);
    expect(cross.statusCode).toBe(302);
    expect(decodeURIComponent(cross.headers.location)).toContain(
      "different Unified Social address",
    );
  });

  it("refuses non-owners and loopback-only platforms over the internet", async () => {
    const admin = await makeUser(app.svc, "ada", { 1: "admin" });
    expect((await remote("POST", "/v1/oauth/x/start", bearer(admin.token))).json().error).toBe(
      "owner_only",
    );
    await app.inject({
      method: "PUT",
      url: "/v1/developer-apps/tiktok",
      headers: owner,
      payload: { clientId: "awtiktokclientkey", clientSecret: "s3cret-s3cret" },
    });
    const s = await ownerSession();
    const tt = await remote("POST", "/v1/oauth/tiktok/start", s);
    expect(tt.statusCode).toBe(403);
    expect(tt.json().message).toMatch(/SSH tunnel/);
    expect((await remote("GET", "/oauth/tiktok/callback?state=a&code=b")).statusCode).toBe(403);
  });

  it("reconnects a YouTube account over the internet using the existing public callback URI", async () => {
    const API = "https://www.googleapis.com";
    const OAUTH = "https://oauth2.googleapis.com";
    app.svc.apps.putApp("youtube", {
      clientId: "1234567890-abcdef.apps.googleusercontent.com",
      clientSecret: "GOCSPX-secret",
    });
    const ytId = Number(
      ctx.db
        .prepare(
          "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, refresh_token_ref, token_expires_at, workspace_id, connector, meta, status, last_error) VALUES ('youtube','UC123','chan','chan',?,?,?,1,'youtube',?,'needs_reauth','expired')",
        )
        .run(
          ctx.vault.put("OLDAT"),
          ctx.vault.put("OLDRT"),
          new Date().toISOString(),
          JSON.stringify({ channelId: "UC123" }),
        ).lastInsertRowid,
    );
    const admin = await makeUser(app.svc, "ada2", { 1: "admin" });
    expect(
      (
        await remote("POST", "/v1/oauth/youtube/reconnect", bearer(admin.token), {
          accountId: ytId,
        })
      ).json().error,
    ).toBe("owner_only");
    const s = await ownerSession();
    const start = await remote("POST", "/v1/oauth/youtube/reconnect", s, { accountId: ytId });
    expect(start.statusCode).toBe(200);
    expect(start.json().redirectUri).toBe(`${PUB}/oauth/youtube/callback`);
    const au = new URL(start.json().authorizeUrl);
    expect(au.searchParams.get("redirect_uri")).toBe(`${PUB}/oauth/youtube/callback`);
    on(mock, OAUTH, "POST", "/token", 200, {
      access_token: "NEWAT",
      refresh_token: "NEWRT",
      expires_in: 3600,
    });
    on(mock, API, "GET", "/youtube/v3/channels", 200, {
      items: [
        {
          id: "UC123",
          snippet: { title: "Chan", customUrl: "@chan" },
          contentDetails: { relatedPlaylists: { uploads: "UU123" } },
        },
      ],
    });
    const cb = await remote(
      "GET",
      `/oauth/youtube/callback?state=${au.searchParams.get("state")}&code=C`,
    );
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toBe(`${PUB}/#/setup/youtube?reconnected=${ytId}&workspace=1`);
    const row = ctx.db
      .prepare("SELECT status, last_error FROM social_accounts WHERE id = ?")
      .get(ytId);
    expect(row).toEqual({ status: "connected", last_error: null });
  });
});
