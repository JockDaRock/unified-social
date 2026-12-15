import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";
import { makeUser, bearer } from "../../../test-support/users.js";

const host = "127.0.0.1:4777";
const API = "https://www.googleapis.com";
const OAUTH = "https://oauth2.googleapis.com";
let ctx, app, mock, svc, owner, accountId;

function seedYoutube({ status = "needs_reauth", externalId = "UC123", handle = "chan" } = {}) {
  const appRow = svc.apps.row("youtube");
  return Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, refresh_token_ref, token_expires_at, developer_app_id, workspace_id, connector, meta, status, last_error) VALUES ('youtube',?,?,?,?,?,?,?,1,'youtube',?,?,?)",
      )
      .run(
        externalId,
        handle,
        handle,
        ctx.vault.put("OLDAT"),
        ctx.vault.put("OLDRT"),
        new Date(Date.now() - 60_000).toISOString(),
        appRow?.developerAppId ?? null,
        JSON.stringify({ channelId: externalId, uploadsPlaylist: "UU123" }),
        status,
        status === "needs_reauth" ? "Google: Token has been expired or revoked." : null,
      ).lastInsertRowid,
  );
}

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-yt-reconnect-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  svc.apps.putApp("youtube", {
    clientId: "1234567890-abcdef.apps.googleusercontent.com",
    clientSecret: "GOCSPX-secret",
  });
  accountId = seedYoutube();
  ctx.db
    .prepare(
      "INSERT INTO posts (status, origin, content, workspace_id, created_at, updated_at) VALUES ('published','user','hello',1,?,?)",
    )
    .run(new Date().toISOString(), new Date().toISOString());
  const postId = ctx.db.prepare("SELECT id FROM posts ORDER BY id DESC").get().id;
  ctx.db
    .prepare(
      "INSERT INTO post_variants (post_id, account_id, text, media, options, validation, status) VALUES (?,?,?,?,?,?, 'published')",
    )
    .run(postId, accountId, "hello", "[]", "{}", "[]");
  ctx.db
    .prepare(
      "INSERT INTO metric_snapshots (target_type, target_id, metric, date, value, source) VALUES ('account', ?, 'views', '2026-12-01', 42, 'youtube')",
    )
    .run(accountId);
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });

function googleReturns(channels) {
  on(mock, OAUTH, "POST", "/token", 200, {
    access_token: "NEWAT",
    refresh_token: "NEWRT",
    expires_in: 3600,
    scope: "https://www.googleapis.com/auth/youtube.upload",
  });
  on(mock, API, "GET", "/youtube/v3/channels", 200, {
    items: channels.map((ch) => ({
      id: ch.id,
      snippet: { title: ch.title, customUrl: ch.handle },
      contentDetails: { relatedPlaylists: { uploads: ch.uploads ?? "UU" + ch.id } },
    })),
  });
}

async function startReconnect(id = accountId, headers = owner) {
  return inject(headers, "POST", "/v1/oauth/youtube/reconnect", { accountId: id });
}

function row(id = accountId) {
  return ctx.db
    .prepare(
      "SELECT id, status, last_error, token_ref, refresh_token_ref, created_at FROM social_accounts WHERE id = ?",
    )
    .get(id);
}

function history() {
  return {
    posts: ctx.db.prepare("SELECT count(*) n FROM posts").get().n,
    variants: ctx.db
      .prepare("SELECT count(*) n FROM post_variants WHERE account_id = ?")
      .get(accountId).n,
    snapshots: ctx.db
      .prepare(
        "SELECT count(*) n FROM metric_snapshots WHERE target_type = 'account' AND target_id = ?",
      )
      .get(accountId).n,
  };
}

describe("YouTube reconnect in place", () => {
  it("updates the same account row when Google returns the same channel", async () => {
    const before = { ...row(), ...history(), token: ctx.vault.get(row().token_ref) };
    expect(before.status).toBe("needs_reauth");
    expect(before.token).toBe("OLDAT");
    const start = await startReconnect();
    expect(start.statusCode).toBe(200);
    expect(start.json().redirectUri).toBe("http://127.0.0.1:4777/oauth/youtube/callback");
    const au = new URL(start.json().authorizeUrl);
    expect(au.searchParams.get("access_type")).toBe("offline");
    expect(au.searchParams.get("prompt")).toBe("consent");
    googleReturns([{ id: "UC123", title: "Chan", handle: "@chan" }]);
    const cb = await app.inject({
      url: `/oauth/youtube/callback?code=CODE&state=${au.searchParams.get("state")}`,
      headers: { host },
    });
    expect(cb.statusCode).toBe(302);
    const loc = new URL(cb.headers.location);
    expect(loc.hash).toBe(`#/setup/youtube?reconnected=${accountId}&workspace=1`);
    expect(loc.searchParams.toString() || loc.hash).not.toMatch(/discovery=/);

    const after = row();
    expect(after.id).toBe(accountId);
    expect(after.status).toBe("connected");
    expect(after.last_error).toBeNull();
    expect(after.created_at).toBe(before.created_at);
    expect(ctx.vault.get(after.token_ref)).toBe("NEWAT");
    expect(ctx.vault.get(after.refresh_token_ref)).toBe("NEWRT");
    expect(history()).toEqual({
      posts: before.posts,
      variants: before.variants,
      snapshots: before.snapshots,
    });
    expect(
      ctx.db.prepare("SELECT count(*) n FROM social_accounts WHERE platform = 'youtube'").get().n,
    ).toBe(1);
    const a = (await inject(owner, "GET", "/v1/accounts")).json().find((x) => x.id === accountId);
    expect(a.status).toBe("connected");
    expect(a.needsReconnect).toBe(false);
    expect(a.reconnectReason).toBeNull();
  });

  it("does not overwrite or add an account when Google returns a different channel", async () => {
    const before = { ...row(), token: ctx.vault.get(row().token_ref), err: row().last_error };
    const start = await startReconnect();
    const au = new URL(start.json().authorizeUrl);
    googleReturns([{ id: "UCOTHER", title: "Other", handle: "@other" }]);
    const cb = await app.inject({
      url: `/oauth/youtube/callback?code=CODE&state=${au.searchParams.get("state")}`,
      headers: { host },
    });
    expect(cb.statusCode).toBe(302);
    const loc = decodeURIComponent(cb.headers.location);
    expect(loc).toMatch(/#\/setup\/youtube\?error=/);
    expect(loc).toMatch(/different YouTube account/);
    expect(loc).toMatch(/other/);
    expect(loc).toMatch(/@chan/);
    expect(loc).not.toMatch(/reconnected=/);

    const after = row();
    expect(after.id).toBe(accountId);
    expect(after.status).toBe("needs_reauth");
    expect(after.last_error).toBe(before.err);
    expect(ctx.vault.get(after.token_ref)).toBe("OLDAT");
    expect(
      ctx.db.prepare("SELECT count(*) n FROM social_accounts WHERE platform = 'youtube'").get().n,
    ).toBe(1);
    expect(history()).toEqual({ posts: 1, variants: 1, snapshots: 1 });
  });

  it("a regular Connect of the same channel also upserts the existing row (including after disconnect)", async () => {
    await inject(owner, "DELETE", `/v1/accounts/${accountId}`);
    expect(row().status).toBe("disconnected");
    const start = await inject(owner, "POST", "/v1/oauth/youtube/start");
    const au = new URL(start.json().authorizeUrl);
    googleReturns([{ id: "UC123", title: "Chan", handle: "@chan" }]);
    const cb = await app.inject({
      url: `/oauth/youtube/callback?code=CODE&state=${au.searchParams.get("state")}`,
      headers: { host },
    });
    const did = new URL(cb.headers.location).hash.split("discovery=")[1].split("&")[0];
    const conn = (
      await inject(owner, "POST", `/v1/oauth/discoveries/${did}/connect`, { indexes: [0] })
    ).json();
    expect(conn.accounts).toHaveLength(1);
    expect(conn.accounts[0].id).toBe(accountId);
    expect(row().status).toBe("connected");
    expect(history().variants).toBe(1);
  });

  it("is allowed for an admin on the PC and refused for an editor", async () => {
    const admin = await makeUser(svc, "ada", { 1: "admin" });
    const editor = await makeUser(svc, "ed", { 1: "editor" });
    expect((await startReconnect(accountId, bearer(admin.token))).statusCode).toBe(200);
    expect((await startReconnect(accountId, bearer(editor.token))).statusCode).toBe(403);
  });

  it("refuses a reconnect for a disconnected account or a different connector", async () => {
    ctx.db
      .prepare("UPDATE social_accounts SET status = 'disconnected' WHERE id = ?")
      .run(accountId);
    const dis = await startReconnect();
    expect(dis.statusCode).toBe(400);
    expect(dis.json().message).toMatch(/disconnected/i);
    const other = seedYoutube({ status: "connected", externalId: "UC999", handle: "other" });
    // Pretend this row is X so the youtube reconnect route rejects it.
    ctx.db
      .prepare("UPDATE social_accounts SET platform = 'x', connector = 'x' WHERE id = ?")
      .run(other);
    const wrong = await startReconnect(other);
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().message).toMatch(/not a YouTube account/);
  });
});
