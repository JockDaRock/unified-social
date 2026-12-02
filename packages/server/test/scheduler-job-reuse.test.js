import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { createJobRunner, listJobs, scheduleJob } from "@unified-social/jobs";
import { createScheduleWatch } from "../src/services/schedule-watch.js";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const host = "127.0.0.1:4777";
const G = "https://graph.facebook.com";
const A = "https://api.x.com";
let ctx, app, mock, owner, svc, ids;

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
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-sched-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };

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
const quiet = { info() {}, warn() {}, error() {} };
const T = () => new Date(Date.now() + 86400_000); // tomorrow (native FB schedule allowed too)
const pubJobs = (postId) =>
  listJobs(ctx.db).filter((j) => j.type === "publish" && j.payload.postId === postId);
const liveFor = (postId, variantId) =>
  pubJobs(postId).filter(
    (j) => j.payload.variantId === variantId && ["queued", "running"].includes(j.state),
  );
const draft = async (variants, content = "hello") =>
  (await inject(owner, "POST", "/v1/posts", { content, variants })).json();
const approveAt = (id, at) =>
  inject(owner, "POST", `/v1/posts/${id}/approve`, { publish: "schedule", at: at.toISOString() });
const get = async (id) => (await inject(owner, "GET", `/v1/posts/${id}`)).json();
/** What the editor does when you save a scheduled post: cancel, PATCH, approve again. */
async function editorResave(id, at, { withVariants }) {
  const post = await get(id);
  expect((await inject(owner, "POST", `/v1/posts/${id}/cancel`)).statusCode).toBe(200);
  const patch = withVariants
    ? {
        content: post.content,
        variants: post.variants.map((v) => ({
          accountId: v.accountId,
          text: v.text,
          media: v.media.map((m) => ({ type: m.type, url: m.url })),
        })),
        scheduledAt: at.toISOString(),
      }
    : { content: `${post.content}!` };
  expect((await inject(owner, "PATCH", `/v1/posts/${id}`, patch)).statusCode).toBe(200);
  const r = await approveAt(id, at);
  expect(r.statusCode).toBe(200);
  return r.json();
}
/** Pre-fix data: a cancel that did NOT rename the key (what prod rows like job 14198 look like). */
const legacyCancel = (postId) =>
  ctx.db
    .prepare(
      "UPDATE jobs SET state = 'cancelled' WHERE state = 'queued' AND json_extract(payload, '$.postId') = ?",
    )
    .run(postId);

describe("scheduleJob (jobs package)", () => {
  const job = (over = {}) => ({
    type: "publish",
    payload: { postId: 1, variantId: 1, platform: "x" },
    runAt: new Date(Date.now() + 60_000),
    idempotencyKey: "publish:1:T",
    maxAttempts: 4,
    ...over,
  });
  it("creates, keeps a live job (no duplicate), revives cancelled/missed/failed, never revives done", () => {
    const a = scheduleJob(ctx.db, job());
    expect(a.action).toBe("created");
    expect(scheduleJob(ctx.db, job())).toMatchObject({ id: a.id, action: "existing" });
    for (const state of ["cancelled", "missed", "failed"]) {
      ctx.db
        .prepare("UPDATE jobs SET state = ?, attempts = 3, last_error = 'boom' WHERE id = ?")
        .run(state, a.id);
      const later = new Date(Date.now() + 7200_000);
      expect(scheduleJob(ctx.db, job({ runAt: later }))).toMatchObject({
        id: a.id,
        action: "revived",
      });
      expect(ctx.db.prepare("SELECT * FROM jobs WHERE id = ?").get(a.id)).toMatchObject({
        state: "queued",
        attempts: 0,
        last_error: null,
        run_at: later.toISOString(),
      });
    }
    ctx.db.prepare("UPDATE jobs SET state = 'done' WHERE id = ?").run(a.id);
    const b = scheduleJob(ctx.db, job());
    expect(b).toMatchObject({ action: "created", key: "publish:1:T#2" });
    expect(ctx.db.prepare("SELECT state FROM jobs WHERE id = ?").pluck().get(a.id)).toBe("done");
    expect(scheduleJob(ctx.db, job())).toMatchObject({ id: b.id, action: "existing" });
  });
  it("never takes over a key held by a different job (reused variant row id)", () => {
    const other = scheduleJob(ctx.db, job({ payload: { postId: 9, variantId: 1, platform: "x" } }));
    ctx.db.prepare("UPDATE jobs SET state = 'cancelled' WHERE id = ?").run(other.id);
    const mine = scheduleJob(ctx.db, job());
    expect(mine.id).not.toBe(other.id);
    expect(ctx.db.prepare("SELECT state FROM jobs WHERE id = ?").pluck().get(other.id)).toBe(
      "cancelled",
    );
  });
});

describe("rescheduling for the same time keeps a live publish job", () => {
  it("rescheduled-after-edit case: the edited post holds the newest variant row id; then a fake-clock run publishes it", async () => {
    const at = T();
    const a = await draft([{ accountId: ids.x }], "first");
    const b = await draft([{ accountId: ids.x }], "second");
    const c = await draft([{ accountId: ids.x }], "third (newest row)");
    for (const p of [a, b, c]) expect((await approveAt(p.id, at)).statusCode).toBe(200);
    const oldVid = c.variants[0].id;
    const r = await editorResave(c.id, at, { withVariants: true });
    // SQLite reused the newest rowid: same variant id, same idempotency key as the cancelled job.
    expect(r.variants[0].id).toBe(oldVid);
    expect(r.status).toBe("scheduled");
    expect(liveFor(c.id, oldVid)).toHaveLength(1);
    expect(svc.posts.strandedScheduled()).toEqual([]);
    // Cancelled job's key was renamed, so it can't block anything.
    const cancelled = pubJobs(c.id).filter((j) => j.state === "cancelled");
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0].idempotency_key).toBe(
      `publish:${oldVid}:${at.toISOString()}:cancelled:${cancelled[0].id}`,
    );
    // Fake clock at the scheduled time: all three publish.
    let fakeNow = new Date(at.getTime() + 1000);
    const runner = createJobRunner({
      db: ctx.db,
      handlers: svc.jobHandlers,
      now: () => fakeNow,
      logger: quiet,
    });
    for (const n of ["11", "12", "13"]) on(mock, A, "POST", "/2/tweets", 201, { data: { id: n } });
    expect((await runner.runOnce()).ran).toBe(3);
    for (const p of [a, b, c]) expect((await get(p.id)).status).toBe("published");
    mock.assertDone();
  });

  it("legacy cancelled rows (key not renamed, like prod job 14198) are revived, not reused silently", async () => {
    const at = T();
    const p = await draft([{ accountId: ids.x }]);
    await approveAt(p.id, at);
    const first = pubJobs(p.id)[0];
    legacyCancel(p.id);
    ctx.db.prepare("UPDATE posts SET status = 'draft' WHERE id = ?").run(p.id);
    const r = (await approveAt(p.id, at)).json();
    expect(r.results[0]).toMatchObject({ mode: "local", jobId: first.id, job: "revived" });
    expect(liveFor(p.id, p.variants[0].id).map((j) => j.id)).toEqual([first.id]);
  });

  for (const withVariants of [true, false]) {
    it(`unschedule, edit (${withVariants ? "with" : "without"} the account list), reschedule same time: exactly one live job per target`, async () => {
      const at = T();
      const p = await draft([
        { accountId: ids.x },
        { accountId: ids.ig, media: [{ type: "image", url: "https://cdn.example/a.jpg" }] },
      ]);
      await approveAt(p.id, at);
      const r = await editorResave(p.id, at, { withVariants });
      expect(r.status).toBe("scheduled");
      for (const v of r.variants) expect(liveFor(p.id, v.id)).toHaveLength(1);
      expect(pubJobs(p.id).filter((j) => j.state === "queued")).toHaveLength(2);
      // Resaving again without changes still leaves exactly one live job per target.
      const r2 = await editorResave(p.id, at, { withVariants });
      for (const v of r2.variants) expect(liveFor(p.id, v.id)).toHaveLength(1);
      expect(svc.posts.strandedScheduled()).toEqual([]);
    });
  }

  it("re-approving after a missed job revives it", async () => {
    const at = T();
    const p = await draft([{ accountId: ids.x }]);
    await approveAt(p.id, at);
    const job = pubJobs(p.id)[0];
    const runner = createJobRunner({
      db: ctx.db,
      handlers: svc.jobHandlers,
      now: () => new Date(at.getTime() + 3 * 3600_000),
      getMissedPolicy: () => ({ policy: "hold", autoPublishWindowMinutes: 0 }),
      logger: quiet,
    });
    expect(await runner.runOnce()).toEqual({ ran: 0, held: 1 });
    expect((await get(p.id)).status).toBe("missed");
    const r = (await approveAt(p.id, at)).json();
    expect(r.status).toBe("scheduled");
    expect(r.results[0]).toMatchObject({ jobId: job.id, job: "revived" });
    expect(liveFor(p.id, p.variants[0].id)).toHaveLength(1);
  });

  it("native (Facebook) path: confirm job is renamed on cancel and revived/created on reschedule, never duplicated", async () => {
    const at = T();
    const p = await draft([{ accountId: ids.fb }]);
    on(mock, G, "POST", "/v26.0/PAGE1/feed", 200, { id: "PAGE1_1" });
    expect((await approveAt(p.id, at)).json().results[0].mode).toBe("native");
    const confirms = () =>
      listJobs(ctx.db).filter((j) => j.type === "confirm_remote" && j.payload.postId === p.id);
    expect(confirms().map((j) => j.state)).toEqual(["queued"]);
    on(mock, G, "DELETE", "/v26.0/PAGE1_1", 200, { success: true });
    await inject(owner, "POST", `/v1/posts/${p.id}/cancel`);
    expect(confirms()[0].idempotency_key).toMatch(/:cancelled:\d+$/);
    await inject(owner, "PATCH", `/v1/posts/${p.id}`, { content: "hello again" });
    on(mock, G, "POST", "/v26.0/PAGE1/feed", 200, { id: "PAGE1_2" });
    const r = (await approveAt(p.id, at)).json();
    expect(r.status).toBe("scheduled");
    expect(confirms().filter((j) => j.state === "queued")).toHaveLength(1);
    // Legacy (unrenamed) cancelled confirm job: revived instead of reused as if live.
    const live = confirms().find((j) => j.state === "queued");
    ctx.db.prepare("UPDATE jobs SET state = 'cancelled' WHERE id = ?").run(live.id);
    ctx.db.prepare("UPDATE posts SET status = 'draft' WHERE id = ?").run(p.id);
    on(mock, G, "POST", "/v26.0/PAGE1/feed", 200, { id: "PAGE1_3" });
    const r2 = (await approveAt(p.id, at)).json();
    expect(r2.status).toBe("scheduled");
    expect(
      confirms()
        .filter((j) => j.state === "queued")
        .map((j) => j.id),
    ).toEqual([live.id]);
    mock.assertDone();
  });

  it("invariant: if a target can't be scheduled, the post is not left Scheduled (clear 409) and nothing stays queued", async () => {
    const at = T();
    const p = await draft([{ accountId: ids.fb }, { accountId: ids.x }]);
    on(mock, G, "POST", "/v26.0/PAGE1/feed", 400, {
      error: { message: "Invalid parameter", code: 100 },
    });
    const r = await approveAt(p.id, at);
    expect(r.statusCode).toBe(409);
    expect(r.json().message).toMatch(
      /Couldn't schedule post \d+ for every account \(facebook.*Nothing was scheduled\. Fix the problem and approve again\./,
    );
    const post = await get(p.id);
    expect(post.status).toBe("approved");
    expect(pubJobs(p.id).filter((j) => ["queued", "running"].includes(j.state))).toEqual([]);
    expect(svc.posts.strandedScheduled()).toEqual([]);
  });
});

describe("safety net (read-only)", () => {
  it("finds a Scheduled post with no live job, logs it once (and when it changes), exposes it read-only, changes nothing", async () => {
    const at = T();
    const ok = await draft([{ accountId: ids.x }], "fine");
    const bad = await draft(
      [{ accountId: ids.ig, media: [{ type: "image", url: "https://cdn.example/a.jpg" }] }],
      "stuck",
    );
    await approveAt(ok.id, at);
    await approveAt(bad.id, at);
    legacyCancel(bad.id); // leftover cancelled job: post stays Scheduled
    const snap = () =>
      JSON.stringify([
        ctx.db.prepare("SELECT * FROM jobs ORDER BY id").all(),
        ctx.db.prepare("SELECT id, status, scheduled_at, updated_at FROM posts ORDER BY id").all(),
        ctx.db.prepare("SELECT * FROM post_variants ORDER BY id").all(),
      ]);
    const before = snap();
    const stranded = svc.posts.strandedScheduled();
    expect(stranded).toEqual([
      expect.objectContaining({
        postId: bad.id,
        targets: [
          expect.objectContaining({
            variantId: bad.variants[0].id,
            platform: "instagram",
            status: "queued",
          }),
        ],
      }),
    ]);
    const api = (await inject(owner, "GET", "/v1/posts/scheduler-check")).json();
    expect(api.ok).toBe(false);
    expect(api.stranded.map((s) => s.postId)).toEqual([bad.id]);
    // Worker loop check: warns once, not again until something changes.
    const warns = [];
    const watch = createScheduleWatch({
      posts: svc.posts,
      logger: { warn: (m) => warns.push(m), info() {} },
    });
    const runner = createJobRunner({
      db: ctx.db,
      handlers: {},
      now: () => new Date(),
      logger: quiet,
      checks: [{ name: "scheduled-posts", everyMs: 0, run: (t) => watch.run(t) }],
    });
    await runner.runOnce();
    await runner.runOnce();
    expect(warns).toHaveLength(1);
    expect(warns[0]).toMatch(
      new RegExp(
        `post ${bad.id} is Scheduled .* instagram @alexbrand .* no queued job or native schedule\\. Nothing was changed`,
      ),
    );
    expect(snap()).toBe(before);
  });
});
