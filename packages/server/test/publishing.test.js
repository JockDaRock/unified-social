import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { createJobRunner, listJobs, enqueue } from "@unified-social/jobs";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const host = "127.0.0.1:4777";
const G = "https://graph.facebook.com";
const A = "https://api.x.com";
let ctx, app, mock, owner, agent, svc, ids;

function seedAccount(platform, externalId, handle, token, extra = {}) {
  const appRow = svc.apps.row(platform === "x" ? "x" : "facebook");
  const tokenRef = ctx.vault.put(token);
  const refreshRef = extra.refreshToken ? ctx.vault.put(extra.refreshToken) : null;
  const info = ctx.db
    .prepare(
      "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, refresh_token_ref, token_expires_at, developer_app_id, meta, status) VALUES (?,?,?,?,?,?,?,?,?, 'connected')",
    )
    .run(
      platform,
      externalId,
      handle,
      handle,
      tokenRef,
      refreshRef,
      extra.expiresAt ?? null,
      appRow.id,
      JSON.stringify(extra.meta ?? {}),
    );
  return Number(info.lastInsertRowid);
}

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-pub-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
  svc.apps.putApp("meta", { clientId: "1234567", clientSecret: "test-meta-app-secret" });
  svc.apps.putApp("x", { clientId: "Q2xpZW50SUQxMjM0NTY", extra: { clientType: "public" } });
  const future = new Date(Date.now() + 3600_000).toISOString();
  ids = {
    fb: seedAccount("facebook", "PAGE1", "Acme Co", "PAGETOKEN"),
    ig: seedAccount("instagram", "IG1", "alexbrand", "PAGETOKEN", { meta: { pageId: "PAGE1" } }),
    x: seedAccount("x", "42", "alex", "XAT", { refreshToken: "XRT", expiresAt: future }),
  };
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });

describe("approval guardrails", () => {
  it("agents can draft and edit drafts but never approve, schedule, publish or send", async () => {
    const res = await inject(agent, "POST", "/v1/posts", {
      content: "From an agent",
      variants: [{ accountId: ids.x }],
    });
    expect(res.statusCode).toBe(201);
    const post = res.json();
    expect(post).toMatchObject({ status: "draft", origin: "agent:mcp" });
    expect(
      (await inject(agent, "PATCH", `/v1/posts/${post.id}`, { content: "Edited by agent" })).json()
        .content,
    ).toBe("Edited by agent");
    for (const action of ["approve", "schedule", "publish-now", "cancel"]) {
      const r = await inject(agent, "POST", `/v1/posts/${post.id}/${action}`, {});
      expect(r.statusCode, action).toBe(403);
    }
    await inject(owner, "POST", `/v1/posts/${post.id}/approve`, { publish: "hold" });
    expect(
      (await inject(agent, "PATCH", `/v1/posts/${post.id}`, { content: "sneaky" })).statusCode,
    ).toBe(409);
    expect((await inject(agent, "POST", "/v1/sync", {})).statusCode).toBe(403);
    mock.assertDone(); // no external calls happened
  });

  it("refuses to approve invalid variants and never publishes unapproved posts", async () => {
    const post = (
      await inject(owner, "POST", "/v1/posts", {
        content: "IG needs media",
        variants: [{ accountId: ids.ig }],
      })
    ).json();
    expect(post.variants[0].validation[0]).toContain("at least one image");
    expect(
      (await inject(owner, "POST", `/v1/posts/${post.id}/approve`, { publish: "hold" })).statusCode,
    ).toBe(400);
    const ok = (
      await inject(owner, "POST", "/v1/posts", {
        content: "draft",
        variants: [{ accountId: ids.x }],
      })
    ).json();
    expect((await inject(owner, "POST", `/v1/posts/${ok.id}/publish-now`)).statusCode).toBe(409);
    // A publish job for an unapproved post fails permanently without touching the network.
    enqueue(ctx.db, { type: "publish", payload: { postId: ok.id, variantId: ok.variants[0].id } });
    const runner = createJobRunner({
      db: ctx.db,
      handlers: svc.jobHandlers,
      logger: { info() {}, error() {} },
    });
    await runner.runOnce();
    expect(listJobs(ctx.db)[0]).toMatchObject({ state: "failed", attempts: 1 });
    expect(listJobs(ctx.db)[0].last_error).toContain("not approved");
    mock.assertDone();
  });
});

describe("publishing", () => {
  it("publishes an approved post to X now and audits the external call", async () => {
    const p = (
      await inject(owner, "POST", "/v1/posts", {
        content: "Hello X",
        variants: [{ accountId: ids.x }],
      })
    ).json();
    await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    on(mock, A, "POST", "/2/tweets", 201, { data: { id: "1001" } });
    const res = (await inject(owner, "POST", `/v1/posts/${p.id}/publish-now`)).json();
    expect(res.post.status).toBe("published");
    expect(res.post.variants[0].publication).toMatchObject({
      external_post_id: "1001",
      url: "https://x.com/alex/status/1001",
    });
    expect(
      ctx.db
        .prepare("SELECT COUNT(*) n FROM audit_events WHERE action = 'external.x.posts.create'")
        .get().n,
    ).toBe(1);
    expect((await inject(owner, "GET", "/v1/usage")).json().monthToDateUsd).toBe(0.015);
  });

  it("schedules FB natively and runs X + IG from the job runner at the scheduled time", async () => {
    const at = new Date(Date.now() + 2 * 3600_000);
    const p = (
      await inject(owner, "POST", "/v1/posts", {
        content: "Launch day",
        variants: [
          { accountId: ids.fb },
          { accountId: ids.ig, media: [{ type: "image", url: "https://cdn.example/launch.jpg" }] },
          { accountId: ids.x },
        ],
      })
    ).json();
    await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    const fbCall = on(mock, G, "POST", "/v26.0/PAGE1/feed", 200, { id: "PAGE1_9" });
    const sched = (
      await inject(owner, "POST", `/v1/posts/${p.id}/schedule`, { at: at.toISOString() })
    ).json();
    expect(sched.results.map((r) => r.mode)).toEqual(["native", "local", "local"]);
    expect(fbCall[0].body).toMatchObject({
      published: "false",
      scheduled_publish_time: String(Math.floor(at.getTime() / 1000)),
    });
    expect(sched.post.status).toBe("scheduled");

    // Nothing runs before the time.
    let fakeNow = new Date();
    const runner = createJobRunner({
      db: ctx.db,
      handlers: svc.jobHandlers,
      now: () => fakeNow,
      logger: { info() {}, error() {} },
    });
    expect((await runner.runOnce()).ran).toBe(0);

    on(mock, G, "GET", "/v26.0/IG1/content_publishing_limit", 200, {
      data: [{ quota_usage: 0, config: { quota_total: 100 } }],
    });
    on(mock, G, "POST", "/v26.0/IG1/media", 200, { id: "CONT" });
    on(mock, G, "GET", "/v26.0/CONT", 200, { status_code: "FINISHED" });
    on(mock, G, "POST", "/v26.0/IG1/media_publish", 200, { id: "IGM" });
    on(mock, G, "GET", "/v26.0/IGM", 200, { permalink: "https://www.instagram.com/p/z/" });
    on(mock, A, "POST", "/2/tweets", 201, { data: { id: "1002" } });
    fakeNow = new Date(at.getTime() + 1000);
    expect((await runner.runOnce()).ran).toBe(2);
    let post = (await inject(owner, "GET", `/v1/posts/${p.id}`)).json();
    expect(post.variants.map((v) => v.status)).toEqual([
      "scheduled_remote",
      "published",
      "published",
    ]);
    expect(post.status).toBe("publishing");
    // Confirmation job marks the Meta-scheduled variant published 5 minutes later.
    fakeNow = new Date(at.getTime() + 6 * 60_000);
    await runner.runOnce();
    post = (await inject(owner, "GET", `/v1/posts/${p.id}`)).json();
    expect(post.status).toBe("published");
    mock.assertDone();
  });

  it("holds overdue publish jobs as missed (computer was asleep)", async () => {
    const at = new Date(Date.now() + 3600_000);
    const p = (
      await inject(owner, "POST", "/v1/posts", { content: "x", variants: [{ accountId: ids.x }] })
    ).json();
    await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    await inject(owner, "POST", `/v1/posts/${p.id}/schedule`, { at: at.toISOString() });
    const runner = createJobRunner({
      db: ctx.db,
      handlers: svc.jobHandlers,
      now: () => new Date(at.getTime() + 3 * 3600_000),
      getMissedPolicy: () => ctx.config.missedPosts,
      logger: { info() {}, error() {} },
    });
    expect(await runner.runOnce()).toEqual({ ran: 0, held: 1 });
    expect((await inject(owner, "GET", `/v1/posts/${p.id}`)).json().status).toBe("missed");
    mock.assertDone();
  });

  it("backs off on X rate limits using x-rate-limit-reset, then succeeds", async () => {
    const at = new Date(Date.now() + 3600_000);
    const p = (
      await inject(owner, "POST", "/v1/posts", { content: "rl", variants: [{ accountId: ids.x }] })
    ).json();
    await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    await inject(owner, "POST", `/v1/posts/${p.id}/schedule`, { at: at.toISOString() });
    const reset = Math.floor(Date.now() / 1000) + 600;
    on(
      mock,
      A,
      "POST",
      "/2/tweets",
      429,
      { title: "Too Many Requests" },
      { headers: { "x-rate-limit-reset": String(reset) } },
    );
    let fakeNow = new Date(at.getTime() + 1000);
    const runner = createJobRunner({
      db: ctx.db,
      handlers: svc.jobHandlers,
      now: () => fakeNow,
      logger: { info() {}, error() {} },
    });
    await runner.runOnce();
    const job = listJobs(ctx.db).find((j) => j.type === "publish");
    expect(job.state).toBe("queued");
    expect(new Date(job.run_at).getTime()).toBeGreaterThan(fakeNow.getTime() + 500_000);
    on(mock, A, "POST", "/2/tweets", 201, { data: { id: "1003" } });
    fakeNow = new Date(new Date(job.run_at).getTime() + 1000);
    expect((await runner.runOnce()).ran).toBe(1);
    expect((await inject(owner, "GET", `/v1/posts/${p.id}`)).json().status).toBe("published");
  });

  it("fails permanently (no retry) when the X spending cap is reached", async () => {
    ctx.config.spendCaps.x.monthlyUsd = 0.01;
    const p = (
      await inject(owner, "POST", "/v1/posts", {
        content: "too expensive",
        variants: [{ accountId: ids.x }],
      })
    ).json();
    await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    const res = (await inject(owner, "POST", `/v1/posts/${p.id}/publish-now`)).json();
    expect(res.results[0]).toMatchObject({ kind: "spend_cap" });
    expect(res.post.status).toBe("failed");
    expect((await inject(owner, "GET", "/v1/usage")).json().blocked).toBe(1);
    mock.assertDone();
  });

  it("marks the account needs_reauth when Meta says the token expired", async () => {
    const p = (
      await inject(owner, "POST", "/v1/posts", { content: "fb", variants: [{ accountId: ids.fb }] })
    ).json();
    await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    on(mock, G, "POST", "/v26.0/PAGE1/feed", 400, {
      error: { message: "Error validating access token", code: 190, error_subcode: 463 },
    });
    const res = (await inject(owner, "POST", `/v1/posts/${p.id}/publish-now`)).json();
    expect(res.results[0].kind).toBe("auth");
    const acc = (await inject(owner, "GET", "/v1/accounts")).json().find((a) => a.id === ids.fb);
    expect(acc.status).toBe("needs_reauth");
  });

  it("cancels a Meta natively scheduled post with DELETE", async () => {
    const p = (
      await inject(owner, "POST", "/v1/posts", {
        content: "later",
        variants: [{ accountId: ids.fb }],
      })
    ).json();
    await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    on(mock, G, "POST", "/v26.0/PAGE1/feed", 200, { id: "PAGE1_77" });
    await inject(owner, "POST", `/v1/posts/${p.id}/schedule`, {
      at: new Date(Date.now() + 86400_000).toISOString(),
    });
    const del = on(mock, G, "DELETE", "/v26.0/PAGE1_77", 200, { success: true });
    const res = (await inject(owner, "POST", `/v1/posts/${p.id}/cancel`)).json();
    expect(res.remote).toEqual([{ variantId: p.variants[0].id, ok: true }]);
    expect(del).toHaveLength(1);
    expect(res.post.status).toBe("cancelled");
    expect(listJobs(ctx.db).every((j) => j.state === "cancelled")).toBe(true);
  });
});

describe("inbox + analytics", () => {
  it("syncs comments, lets an agent draft a reply, and sends only after owner approval", async () => {
    on(mock, G, "GET", "/v26.0/PAGE1/feed", 200, {
      data: [{ id: "PAGE1_1", message: "post", from: { id: "PAGE1", name: "Page" } }],
    });
    on(mock, G, "GET", "/v26.0/PAGE1/tagged", 200, { data: [] });
    on(mock, G, "GET", "/v26.0/PAGE1_1/comments", 200, {
      data: [
        {
          id: "C1",
          from: { id: "U9", name: "Fan" },
          message: "When is the next drop?",
          created_time: "2026-10-21T10:00:00+0000",
        },
      ],
    });
    const sync = (
      await inject(owner, "POST", "/v1/sync", { accountId: ids.fb, kind: "inbox" })
    ).json();
    // The Page's own post is stored too (type "post", own, so never "needs reply").
    expect(sync.results[0]).toMatchObject({ kind: "inbox", fetched: 2, added: 2, posts: 1 });
    const items = (await inject(agent, "GET", "/v1/inbox")).json();
    expect(items[0]).toMatchObject({
      platform: "facebook",
      author: "Fan",
      text: "When is the next drop?",
    });
    const draft = (
      await inject(agent, "POST", `/v1/inbox/${items[0].id}/reply-drafts`, { text: "Friday!" })
    ).json();
    expect(draft).toMatchObject({ status: "draft", created_by: "agent:mcp" });
    expect(
      (await inject(agent, "POST", `/v1/reply-drafts/${draft.id}/approve-send`)).statusCode,
    ).toBe(403);
    const send = on(mock, G, "POST", "/v26.0/C1/comments", 200, { id: "C1_R" });
    const sent = (await inject(owner, "POST", `/v1/reply-drafts/${draft.id}/approve-send`)).json();
    expect(sent).toMatchObject({ status: "sent", external_reply_id: "C1_R" });
    expect(send[0].body).toEqual({ message: "Friday!" });
    expect((await inject(owner, "GET", "/v1/inbox?status=replied")).json()).toHaveLength(1);
    // Re-sync does not duplicate.
    on(mock, G, "GET", "/v26.0/PAGE1/feed", 200, {
      data: [{ id: "PAGE1_1", from: { id: "PAGE1" } }],
    });
    on(mock, G, "GET", "/v26.0/PAGE1_1/comments", 200, {
      data: [{ id: "C1", from: { id: "U9", name: "Fan" }, message: "When is the next drop?" }],
    });
    on(mock, G, "GET", "/v26.0/PAGE1/tagged", 200, { data: [] });
    expect(
      (await inject(owner, "POST", "/v1/sync", { accountId: ids.fb, kind: "inbox" })).json()
        .results[0].added,
    ).toBe(0);
  });

  it("stores X mentions with since_id and daily IG insights snapshots", async () => {
    on(mock, A, "GET", "/2/users/42/tweets", 200, { data: [], meta: { result_count: 0 } });
    on(mock, A, "GET", "/2/users/42/mentions", 200, {
      data: [{ id: "5", text: "@alex yo", author_id: "7" }],
      includes: { users: [{ id: "7", username: "fan" }] },
      meta: { newest_id: "5" },
    });
    await inject(owner, "POST", "/v1/sync", { accountId: ids.x, kind: "inbox" });
    expect(
      JSON.parse(
        ctx.db.prepare("SELECT sync_state FROM social_accounts WHERE id = ?").get(ids.x).sync_state,
      ),
    ).toEqual({ mentionsSinceId: "5" });
    on(
      mock,
      G,
      "GET",
      "/v26.0/IG1/insights",
      200,
      (u) =>
        u.searchParams.get("metric") === "reach"
          ? {
              data: [
                { name: "reach", values: [{ value: 42, end_time: "2026-10-21T07:00:00+0000" }] },
              ],
            }
          : { data: [{ name: "views", total_value: { value: 99 } }] },
      { times: 2 },
    );
    const r = (
      await inject(owner, "POST", "/v1/sync", { accountId: ids.ig, kind: "metrics" })
    ).json();
    expect(r.results[0]).toMatchObject({ stored: 2 });
    const summary = (await inject(agent, "GET", "/v1/analytics/summary?days=365")).json();
    const igSum = summary.find((s) => s.platform === "instagram");
    expect(Object.keys(igSum.metrics).sort()).toEqual(["reach", "views"]);
  });

  it("queues periodic sync jobs idempotently", () => {
    const first = svc.scheduler.tick();
    const second = svc.scheduler.tick();
    expect(first.filter((q) => q.type !== "backfill_metrics")).toHaveLength(6);
    // One-time history backfill for the accounts with a free history API (not X).
    const backfill = first.filter((q) => q.type === "backfill_metrics");
    expect(backfill.length).toBeGreaterThan(0);
    expect(backfill.every((q) => q.accountId !== ids.x)).toBe(true);
    expect(second.map((q) => q.jobId)).toEqual(first.map((q) => q.jobId));
  });
});
