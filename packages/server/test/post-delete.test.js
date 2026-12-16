import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";
import { buildMp4 } from "../../../test-support/mp4.js";

const host = "127.0.0.1:4777";
const API = "https://open.tiktokapis.com";
let ctx, app, mock, owner, agent, svc, accountId;

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-del-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
  svc.apps.putApp("tiktok", { clientId: "aw12345678", clientSecret: "TTSECRET" });
  const future = new Date(Date.now() + 3600_000).toISOString();
  accountId = Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, refresh_token_ref, token_expires_at, developer_app_id, workspace_id, connector, meta, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,'connected')",
      )
      .run(
        "tiktok",
        "openid1",
        "alex",
        "Alex Rivera",
        ctx.vault.put("TTAT"),
        ctx.vault.put("TTRT"),
        future,
        svc.apps.row("tiktok").id,
        1,
        "tiktok",
        JSON.stringify({ openId: "openid1" }),
      ).lastInsertRowid,
  );
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });
const listIds = async () => {
  const r = (await inject(owner, "GET", "/v1/posts")).json();
  return (Array.isArray(r) ? r : r.posts).map((p) => p.id);
};

async function tiktokInboxPost() {
  const bytes = buildMp4({ width: 1080, height: 1920, durationMs: 12_000 });
  const up = await app.inject({
    method: "POST",
    url: "/v1/media/upload?name=clip.mp4",
    headers: { ...owner, "content-type": "video/mp4" },
    payload: bytes,
  });
  const media = up.json();
  const post = (
    await inject(agent, "POST", "/v1/posts", {
      content: "Test post",
      variants: [{ accountId, media: [{ type: "video", mediaId: media.mediaId }] }],
    })
  ).json();
  on(mock, API, "POST", "/v2/post/publish/inbox/video/init/", 200, {
    data: { publish_id: "pub_99", upload_url: "https://open.tiktokapis.com/v2/upload/u99" },
  });
  on(mock, API, "PUT", "/v2/upload/u99", 200, {});
  expect(
    (await inject(owner, "POST", `/v1/posts/${post.id}/approve`, { publish: "now" })).statusCode,
  ).toBe(200);
  const got = (await inject(owner, "GET", `/v1/posts/${post.id}`)).json();
  expect(got.status).toBe("published");
  expect(got.variants[0].status).toBe("inbox");
  return post.id;
}

describe("Deleting posts", () => {
  it("soft-deletes a post sent to the TikTok inbox and keeps its variants and publications", async () => {
    const id = await tiktokInboxPost();
    const variantId = ctx.db.prepare("SELECT id FROM post_variants WHERE post_id = ?").get(id).id;
    ctx.db
      .prepare(
        "INSERT INTO metric_snapshots (target_type, target_id, metric, date, value, source) VALUES ('post', ?, 'views', '2026-12-16', 5, 'test')",
      )
      .run(ctx.db.prepare("SELECT id FROM publications WHERE variant_id = ?").get(variantId).id);

    const callsBefore = mock.calls?.length;
    const del = await inject(owner, "DELETE", `/v1/posts/${id}`);
    expect(del.statusCode).toBe(200);
    expect(del.json()).toEqual({ ok: true, id, softDeleted: true });

    // Hidden from the dashboard and API, but the rows and history stay.
    expect(await listIds()).not.toContain(id);
    expect((await inject(owner, "GET", `/v1/posts/${id}`)).statusCode).toBe(404);
    const row = ctx.db.prepare("SELECT status, deleted_at FROM posts WHERE id = ?").get(id);
    expect(row.status).toBe("published");
    expect(row.deleted_at).toBeTruthy();
    expect(
      ctx.db.prepare("SELECT status FROM post_variants WHERE id = ?").get(variantId).status,
    ).toBe("inbox");
    expect(
      ctx.db.prepare("SELECT COUNT(*) n FROM publications WHERE variant_id = ?").get(variantId).n,
    ).toBe(1);
    // Deleting again: already gone.
    expect((await inject(owner, "DELETE", `/v1/posts/${id}`)).statusCode).toBe(404);
    const audit = ctx.db
      .prepare("SELECT detail FROM audit_events WHERE action = 'post.delete' AND resource = ?")
      .get(`post:${id}`);
    expect(JSON.parse(audit.detail)).toMatchObject({ soft: true, status: "published" });
    if (callsBefore != null) expect(mock.calls.length).toBe(callsBefore);
  });

  it("still hard-deletes drafts", async () => {
    const post = (
      await inject(owner, "POST", "/v1/posts", {
        content: "draft",
        variants: [{ accountId }],
      })
    ).json();
    const del = await inject(owner, "DELETE", `/v1/posts/${post.id}`);
    expect(del.statusCode).toBe(200);
    expect(del.json()).toEqual({ ok: true, id: post.id });
    expect(ctx.db.prepare("SELECT 1 FROM posts WHERE id = ?").get(post.id)).toBeUndefined();
  });

  it("still refuses to delete a scheduled post until it is cancelled", async () => {
    const post = (
      await inject(owner, "POST", "/v1/posts", {
        content: "later",
        variants: [{ accountId }],
      })
    ).json();
    ctx.db.prepare("UPDATE posts SET status = 'scheduled' WHERE id = ?").run(post.id);
    const del = await inject(owner, "DELETE", `/v1/posts/${post.id}`);
    expect(del.statusCode).toBe(409);
    expect(del.json().message ?? del.json().error).toMatch(/cancel it first/);
  });
});
