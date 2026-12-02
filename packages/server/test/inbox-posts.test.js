import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { storeInboxItems } from "../src/services/inbox-store.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const host = "127.0.0.1:4777";
const G = "https://graph.facebook.com";
const A = "https://api.x.com";
const WS = "x-unified-social-workspace";
let ctx, app, mock, svc, owner, agent, ids;

const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });
const NOW = "2026-10-23T15:00:00.000Z";

function seedAccount(platform, externalId, handle, token, workspaceId = 1, meta = {}) {
  const appRow = svc.apps.row(platform === "x" ? "x" : "facebook");
  return Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, developer_app_id, workspace_id, meta, status) VALUES (?,?,?,?,?,?,?,?, 'connected')",
      )
      .run(
        platform,
        externalId,
        handle,
        handle,
        ctx.vault.put(token),
        appRow.id,
        workspaceId,
        JSON.stringify(meta),
      ).lastInsertRowid,
  );
}

const post = (externalId, extra = {}) => ({
  type: "post",
  externalId,
  text: `post ${externalId}`,
  isOwn: true,
  receivedAt: "2026-10-20T10:00:00.000Z",
  ...extra,
});
const comment = (externalId, postExternalId, extra = {}) => ({
  type: "comment",
  externalId,
  postExternalId,
  author: "fan",
  text: `comment ${externalId}`,
  receivedAt: "2026-10-20T11:00:00.000Z",
  ...extra,
});

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-inbox-posts-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
  svc.apps.putApp("meta", { clientId: "1234567", clientSecret: "test-meta-app-secret" });
  svc.apps.putApp("x", { clientId: "Q2xpZW50SUQxMjM0NTY", extra: { clientType: "public" } });
  ids = {
    fb: seedAccount("facebook", "PAGE1", "Acme Co", "PAGETOKEN"),
    ig: seedAccount("instagram", "IG1", "alexbrand", "PAGETOKEN", 1, { pageId: "PAGE1" }),
    x: seedAccount("x", "42", "alex", "XAT"),
  };
  storeInboxItems(
    ctx.db,
    ids.ig,
    [
      post("M1", { commentCount: 3, mediaUrl: "https://cdn.example/m1.jpg" }),
      comment("IC1", "M1"),
      {
        ...comment("IC1R", "M1"),
        type: "reply",
        parentExternalId: "IC1",
        author: "alexbrand",
        isOwn: true,
      },
      { ...comment("IC1R2", "M1"), type: "reply", parentExternalId: "IC1", author: "fan2" },
      comment("IC2", "M1", { receivedAt: "2026-10-20T12:00:00.000Z" }),
      post("M2"),
    ],
    NOW,
  );
  storeInboxItems(
    ctx.db,
    ids.fb,
    [
      post("PAGE1_9", { isOwn: false, author: "Visitor", text: "Do you ship to Canada?" }),
      { type: "mention", externalId: "U5_9", postExternalId: "U5_9", text: "tagged you" },
    ],
    NOW,
  );
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

describe("inbox posts and threads", () => {
  it("filters by type, platform and account; own items never need a reply", async () => {
    const get = async (qs) => (await inject(agent, "GET", `/v1/inbox?${qs}`)).json();
    const all = await get("status=all");
    expect(all).toHaveLength(8);
    expect((await get("status=all&type=post")).map((i) => i.external_id).sort()).toEqual([
      "M1",
      "M2",
      "PAGE1_9",
    ]);
    const needs = await get("type=needs_reply");
    // IC1 is answered by the account's own reply IC1R (synced from the platform).
    expect(needs.map((i) => i.external_id).sort()).toEqual(["IC1R2", "IC2", "PAGE1_9", "U5_9"]);
    expect(needs.every((i) => i.is_own === false && i.needs_reply === true)).toBe(true);
    expect((await get("status=all&type=mention")).map((i) => i.external_id)).toEqual(["U5_9"]);
    expect((await get("status=all&platform=facebook")).map((i) => i.platform)).toEqual([
      "facebook",
      "facebook",
    ]);
    expect(await get(`status=all&accountId=${ids.x}`)).toEqual([]);
    const m1 = all.find((i) => i.external_id === "M1");
    expect(m1).toMatchObject({
      type: "post",
      is_own: true,
      status: "done",
      comment_count: 3,
      thread_count: 4,
      thread_needs_reply: 2,
      media_url: "https://cdn.example/m1.jpg",
    });
    // The default (open) view no longer shows own posts or replies.
    expect((await get("")).some((i) => i.is_own)).toBe(false);
    expect((await inject(agent, "GET", "/v1/inbox/counts")).json()).toEqual({
      all: 8,
      posts: 3,
      mentions: 1,
      needsReply: 4,
    });
    expect((await inject(agent, "GET", "/v1/inbox?type=bogus")).statusCode).toBe(400);
  });

  it("a sent reply takes the item out of needs_reply", async () => {
    const ic2 = svc.inbox
      .list({ workspaceId: 1, type: "comment" })
      .find((i) => i.external_id === "IC2");
    ctx.db
      .prepare("INSERT INTO reply_drafts (inbox_item_id, text, status) VALUES (?, 'ok', 'sent')")
      .run(ic2.id);
    const needs = svc.inbox.list({ workspaceId: 1, type: "needs_reply" }).map((i) => i.external_id);
    expect(needs).not.toContain("IC2");
  });

  it("an own reply synced from the platform also answers its parent", async () => {
    const needs = () =>
      svc.inbox.list({ workspaceId: 1, type: "needs_reply" }).map((i) => i.external_id);
    expect(needs()).not.toContain("IC1"); // answered by IC1R
    expect(needs()).toContain("IC2");
    storeInboxItems(
      ctx.db,
      ids.ig,
      [{ ...comment("IC2R", "M1"), type: "reply", parentExternalId: "IC2", isOwn: true }],
      NOW,
    );
    expect(needs()).not.toContain("IC2");
  });

  it("returns a post thread with nested replies from the post or any child", async () => {
    const items = svc.inbox.list({ workspaceId: 1, status: "all" });
    const id = (ext) => items.find((i) => i.external_id === ext).id;
    for (const start of ["M1", "IC1R2"]) {
      const t = (await inject(agent, "GET", `/v1/inbox/${id(start)}/thread`)).json();
      expect(t.post).toMatchObject({ external_id: "M1", type: "post", is_own: true });
      expect(t.focusId).toBe(id(start));
      expect(t.count).toBe(4);
      expect(t.needsReply).toBe(2);
      expect(t.comments.map((c) => [c.external_id, c.replies.map((r) => r.external_id)])).toEqual([
        ["IC1", ["IC1R", "IC1R2"]],
        ["IC2", []],
      ]);
    }
  });

  it("returns a synthetic post when only comments were synced", async () => {
    storeInboxItems(ctx.db, ids.ig, [comment("OLD1", "M_OLD")], NOW);
    const old = svc.inbox
      .list({ workspaceId: 1, type: "comment" })
      .find((i) => i.external_id === "OLD1");
    const t = (await inject(owner, "GET", `/v1/inbox/${old.id}/thread`)).json();
    expect(t.post).toMatchObject({ synthetic: true, external_id: "M_OLD", id: null });
    expect(t.comments.map((c) => c.external_id)).toEqual(["OLD1"]);
  });

  it("refuses a reply draft on the account's own post but allows one on a visitor post", async () => {
    const items = svc.inbox.list({ workspaceId: 1, status: "all", type: "post" });
    const own = items.find((i) => i.external_id === "M1");
    const visitor = items.find((i) => i.external_id === "PAGE1_9");
    expect(
      (await inject(agent, "POST", `/v1/inbox/${own.id}/reply-drafts`, { text: "hi" })).statusCode,
    ).toBe(400);
    const d = (
      await inject(agent, "POST", `/v1/inbox/${visitor.id}/reply-drafts`, { text: "Yes, we do!" })
    ).json();
    // A visitor post is answered with a comment on it: POST /{post-id}/comments.
    const send = on(mock, G, "POST", "/v26.0/PAGE1_9/comments", 200, { id: "PAGE1_9_C" });
    const sent = (await inject(owner, "POST", `/v1/reply-drafts/${d.id}/approve-send`)).json();
    expect(sent).toMatchObject({ status: "sent", external_reply_id: "PAGE1_9_C" });
    expect(send[0].body).toEqual({ message: "Yes, we do!" });
  });

  it("keeps workspaces apart", async () => {
    const ws2 = (await inject(owner, "POST", "/v1/workspaces", { name: "Second" })).json();
    const other = seedAccount("instagram", "IG2", "other", "T2", ws2.id);
    storeInboxItems(ctx.db, other, [post("Z1"), comment("ZC1", "Z1")], NOW);
    const z1 = ctx.db.prepare("SELECT id FROM inbox_items WHERE external_id = 'Z1'").pluck().get();
    expect((await inject(owner, "GET", `/v1/inbox/${z1}/thread`)).statusCode).toBe(404);
    const inWs2 = { ...owner, [WS]: String(ws2.id) };
    expect((await inject(inWs2, "GET", `/v1/inbox/${z1}/thread`)).json().count).toBe(1);
    const list = (await inject(inWs2, "GET", "/v1/inbox?status=all")).json();
    expect(list.map((i) => i.external_id).sort()).toEqual(["Z1", "ZC1"]);
    expect((await inject(inWs2, "GET", "/v1/inbox/counts")).json().all).toBe(2);
  });

  it("re-syncing a post refreshes its text and counts but keeps its status", async () => {
    const m1 = () => ctx.db.prepare("SELECT * FROM inbox_items WHERE external_id = 'M1'").get();
    ctx.db.prepare("UPDATE inbox_items SET status = 'archived' WHERE external_id = 'M1'").run();
    const r = storeInboxItems(
      ctx.db,
      ids.ig,
      [post("M1", { text: "edited", commentCount: 5 })],
      NOW,
    );
    expect(r).toEqual({ added: 0, updated: 1 });
    expect(m1()).toMatchObject({ text: "edited", comment_count: 5, status: "archived" });
    expect(m1().media_url).toBe("https://cdn.example/m1.jpg");
  });

  // Regression: the hourly X inbox sync only read mentions, so X posts were missing from the
  // Unified Inbox's Posts view until the daily metrics sync ran.
  it("shows X posts in the inbox after an inbox sync, keeping the mentions since_id", async () => {
    ctx.db
      .prepare("UPDATE social_accounts SET sync_state = ? WHERE id = ?")
      .run(JSON.stringify({ mentionsSinceId: "50" }), ids.x);
    on(mock, A, "GET", "/2/users/42/tweets", 200, {
      data: [{ id: "700", text: "Hello from X", created_at: "2026-10-23T09:00:00.000Z" }],
      meta: { newest_id: "700" },
    });
    const ment = on(mock, A, "GET", "/2/users/42/mentions", 200, { data: [], meta: {} });
    const r = await inject(owner, "POST", "/v1/sync", { accountId: ids.x, kind: "inbox" });
    expect(r.statusCode).toBe(200);
    expect(ment[0].query.since_id).toBe("50");
    const posts = (await inject(owner, "GET", "/v1/inbox?type=post&platform=x&status=all")).json();
    expect(posts.map((p) => [p.external_id ?? p.externalId, p.text])).toEqual([
      ["700", "Hello from X"],
    ]);
    expect(
      JSON.parse(
        ctx.db.prepare("SELECT sync_state FROM social_accounts WHERE id = ?").get(ids.x).sync_state,
      ),
    ).toEqual({ mentionsSinceId: "50", tweetsSinceId: "700" });
    ctx.db.prepare("DELETE FROM inbox_items WHERE account_id = ?").run(ids.x);
    ctx.db.prepare("UPDATE social_accounts SET sync_state = '{}' WHERE id = ?").run(ids.x);
  });

  it("stores X posts read for metrics as own posts and threads own replies", async () => {
    on(mock, A, "GET", "/2/users/42/tweets", 200, {
      data: [
        {
          id: "100",
          text: "Launch day",
          created_at: "2026-10-22T10:00:00.000Z",
          conversation_id: "100",
          public_metrics: { reply_count: 2, like_count: 9, retweet_count: 1 },
        },
        {
          id: "101",
          text: "@fan thanks!",
          conversation_id: "100",
          referenced_tweets: [{ type: "replied_to", id: "99" }],
          public_metrics: { reply_count: 0, like_count: 1 },
        },
      ],
    });
    const r = await inject(owner, "POST", "/v1/sync", { accountId: ids.x, kind: "metrics" });
    expect(r.statusCode).toBe(200);
    const rows = ctx.db
      .prepare(
        "SELECT type, external_id, external_parent_id, post_external_id, is_own, status, comment_count, like_count FROM inbox_items WHERE account_id = ? ORDER BY external_id",
      )
      .all(ids.x);
    expect(rows).toEqual([
      {
        type: "post",
        external_id: "100",
        external_parent_id: null,
        post_external_id: "100",
        is_own: 1,
        status: "done",
        comment_count: 2,
        like_count: 9,
      },
      {
        type: "reply",
        external_id: "101",
        external_parent_id: "99",
        post_external_id: "100",
        is_own: 1,
        status: "done",
        comment_count: 0,
        like_count: 1,
      },
    ]);
  });
});
