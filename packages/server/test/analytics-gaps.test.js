import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { BACKFILL } from "../src/services/analytics.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const host = "127.0.0.1:4777";
const G = "https://graph.facebook.com";
const A = "https://api.x.com";
const YTA = "https://youtubeanalytics.googleapis.com";
const YT = "https://www.googleapis.com";
let ctx, app, mock, svc, owner, ids;

const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });
const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

function seed(platform, externalId, handle, appPlatform, meta = {}) {
  const appRow = svc.apps.row(appPlatform);
  return Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, refresh_token_ref, token_expires_at, developer_app_id, workspace_id, connector, meta, status) VALUES (?,?,?,?,?,?,?,?,1,?,?, 'connected')",
      )
      .run(
        platform,
        externalId,
        handle,
        handle,
        ctx.vault.put("AT"),
        ctx.vault.put("RT"),
        new Date(Date.now() + 3600_000).toISOString(),
        appRow?.id ?? null,
        platform === "youtube" ? "youtube" : null,
        JSON.stringify(meta),
      ).lastInsertRowid,
  );
}
const metricRows = (id, metric) =>
  ctx.db
    .prepare(
      "SELECT date, value FROM metric_snapshots WHERE target_type = 'account' AND target_id = ? AND metric = ? ORDER BY date",
    )
    .all(id, metric);
const ledger = () =>
  ctx.db.prepare("SELECT operation, units, unit_cost FROM usage_ledger ORDER BY id").all();

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-an-gaps-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  svc.apps.putApp("meta", { clientId: "1234567", clientSecret: "test-meta-app-secret" });
  svc.apps.putApp("x", { clientId: "Q2xpZW50SUQxMjM0NTY", extra: { clientType: "public" } });
  svc.apps.putApp("youtube", {
    clientId: "1234567890-abcdef.apps.googleusercontent.com",
    clientSecret: "test-youtube-client-secret",
  });
  ids = {
    x: seed("x", "42", "alex", "x"),
    ig: seed("instagram", "IG1", "alexbrand", "facebook", { pageId: "PAGE1" }),
    yt: seed("youtube", "UC123", "chan", "youtube", { channelId: "UC123" }),
  };
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

describe("X follower counts", () => {
  it("reads users/me once per account per UTC day and records it at the User: Read price", async () => {
    on(mock, A, "GET", "/2/users/42/tweets", 200, {
      data: [{ id: "1", text: "hi", public_metrics: { impression_count: 50, like_count: 2 } }],
    });
    const me = on(mock, A, "GET", "/2/users/me", 200, {
      data: {
        id: "42",
        public_metrics: { followers_count: 777, following_count: 5, tweet_count: 90 },
      },
    });
    const r1 = (
      await inject(owner, "POST", "/v1/sync", { accountId: ids.x, kind: "metrics" })
    ).json();
    expect(r1.results[0].error).toBeUndefined();
    expect(me[0].query["user.fields"]).toBe("public_metrics");
    expect(metricRows(ids.x, "followers")).toEqual([{ date: day(0), value: 777 }]);
    const ops = ledger().filter((l) => l.operation === "read.user_metrics");
    expect(ops).toEqual([{ operation: "read.user_metrics", units: 1, unit_cost: 0.01 }]);
    const before = ledger().length;
    // Same UTC day: no billed X reads at all (no interceptors left, so any call would fail).
    const r2 = (
      await inject(owner, "POST", "/v1/sync", { accountId: ids.x, kind: "metrics" })
    ).json();
    expect(r2.results[0].error).toBeUndefined();
    expect(r2.results[0].snapshots).toBe(0);
    expect(ledger().length).toBe(before);
    const o = (await inject(owner, "GET", "/v1/analytics/overview?days=30")).json();
    expect(o.accounts.find((a) => a.accountId === ids.x).followers).toBe(777);
  });

  it("skips the follower read (without failing the sync) when the spending cap would be crossed", async () => {
    // Today's post metrics are already stored, so only the follower read is due.
    ctx.db
      .prepare(
        "INSERT INTO metric_snapshots (target_type, target_id, metric, date, value, source) VALUES ('account', ?, 'recent_posts.impression_count', ?, 50, 'x')",
      )
      .run(ids.x, day(0));
    ctx.db
      .prepare(
        "INSERT INTO usage_ledger (provider, operation, units, unit_cost, cost, account_id, detail, at) VALUES ('x','seed',1,4.995,4.995,NULL,NULL,?)",
      )
      .run(new Date().toISOString());
    ctx.config.spendCaps = { ...(ctx.config.spendCaps ?? {}), x: { monthlyUsd: 5 } };
    const r = (
      await inject(owner, "POST", "/v1/sync", { accountId: ids.x, kind: "metrics" })
    ).json();
    expect(r.results[0].error).toBeUndefined();
    expect(r.results[0].skipped[0]).toMatchObject({ what: "followers" });
    expect(r.results[0].skipped[0].reason).toMatch(/spending cap/);
    expect(metricRows(ids.x, "followers")).toEqual([]);
    expect(ledger().some((l) => l.operation === "blocked:read.user_metrics")).toBe(true);
  });
});

describe("history backfill", () => {
  it("YouTube: one ranged Analytics report, no point-in-time subscriber write, and a rolling live window", async () => {
    const seen = on(mock, YTA, "GET", "/v2/reports", 200, {
      columnHeaders: [
        "day",
        "views",
        "estimatedMinutesWatched",
        "subscribersGained",
        "subscribersLost",
        "likes",
        "comments",
        "shares",
      ].map((name) => ({ name })),
      rows: [
        [day(-200), 30, 90, 1, 0, 1, 0, 0],
        [day(-40), 10, 20, 0, 0, 0, 0, 0],
      ],
    });
    const r = await svc.analytics.backfillStep(ids.yt, { run: "t1" });
    expect(r).toMatchObject({ requests: 1, done: true });
    expect(seen[0].query.startDate).toBe(day(-BACKFILL.youtube.days));
    expect(seen[0].query.endDate).toBe(day(0));
    expect(metricRows(ids.yt, "views").map((x) => x.date)).toEqual([day(-200), day(-40)]);
    expect(metricRows(ids.yt, "watch_minutes").map((x) => x.value)).toEqual([90, 20]);
    expect(metricRows(ids.yt, "followers")).toEqual([]);

    // Live sync: rolling 30-day window, plus today's subscriber count.
    const live = on(mock, YTA, "GET", "/v2/reports", 200, { columnHeaders: [], rows: [] });
    on(mock, YT, "GET", "/youtube/v3/channels", 200, {
      items: [{ statistics: { subscriberCount: "40200" } }],
    });
    await svc.analytics.syncAccount(ids.yt);
    expect(live[0].query.startDate).toBe(day(-30));
    expect(metricRows(ids.yt, "followers")).toEqual([{ date: day(0), value: 40200 }]);
  });

  it("Instagram: one day per request, skips stored days without a call, queues spaced steps", async () => {
    for (const n of [-1, -2])
      ctx.db
        .prepare(
          "INSERT INTO metric_snapshots (target_type, target_id, metric, date, value, source) VALUES ('account', ?, 'views', ?, 5, 'instagram')",
        )
        .run(ids.ig, day(n));
    const s1 = await svc.analytics.backfillStep(ids.ig, { run: "t2" });
    expect(s1).toMatchObject({ requests: 0, skippedRanges: 2, next: day(-2), done: false });
    const job = ctx.db
      .prepare(
        "SELECT payload, run_at FROM jobs WHERE type = 'backfill_metrics' AND idempotency_key = ?",
      )
      .get(`backfill_metrics:t2:${ids.ig}:${day(-2)}`);
    expect(JSON.parse(job.payload)).toEqual({ accountId: ids.ig, cursor: day(-2), run: "t2" });
    expect(Date.parse(job.run_at)).toBeGreaterThan(Date.now() + 10_000);

    const calls = on(
      mock,
      G,
      "GET",
      "/v26.0/IG1/insights",
      200,
      (u) =>
        u.searchParams.get("metric") === "reach"
          ? { data: [] }
          : { data: [{ name: "views", total_value: { value: 11 } }] },
      { times: 4 },
    );
    const s2 = await svc.analytics.backfillStep(ids.ig, { run: "t2", cursor: day(-2) });
    expect(s2).toMatchObject({ requests: 2, next: day(-4) });
    expect(calls).toHaveLength(4); // reach + total_value for 2 days; no followers read
    expect(metricRows(ids.ig, "views").map((x) => x.date)).toEqual([
      day(-4),
      day(-3),
      day(-2),
      day(-1),
    ]);
    expect(metricRows(ids.ig, "followers")).toEqual([]);
    // Re-running the same step is free: the days are stored now.
    const s3 = await svc.analytics.backfillStep(ids.ig, { run: "t3", cursor: day(-2) });
    expect(s3.requests).toBe(0);
  });

  it("defers a budgeted (LinkedIn-style) backfill step to tomorrow when the day's calls are not spare", async () => {
    const realCtx = svc.connections.accountContext;
    svc.connections.accountContext = (id) => ({
      ...realCtx(id),
      account: { ...realCtx(id).account, platform: "linkedin" },
      budget: { remaining: () => ({ member: 5, app: 300 }), take() {} },
    });
    try {
      const r = await svc.analytics.backfillStep(ids.yt, { run: "t4", cursor: day(-30) });
      expect(r.deferred).toMatch(/T01:00:00.000Z$/);
      const job = ctx.db
        .prepare(
          "SELECT payload, run_at FROM jobs WHERE type = 'backfill_metrics' AND idempotency_key LIKE ?",
        )
        .get(`backfill_metrics:t4:${ids.yt}:${day(-30)}:defer:%`);
      expect(JSON.parse(job.payload)).toEqual({ accountId: ids.yt, cursor: day(-30), run: "t4" });
      expect(job.run_at.slice(0, 10)).toBe(day(1));
    } finally {
      svc.connections.accountContext = realCtx;
    }
  });

  it("is queued once per account by the scheduler, never for X, and on demand via /v1/sync", async () => {
    const q1 = svc.scheduler.tick().filter((q) => q.type === "backfill_metrics");
    const q2 = svc.scheduler.tick().filter((q) => q.type === "backfill_metrics");
    expect(q1.map((q) => q.accountId).sort()).toEqual([ids.ig, ids.yt].sort());
    expect(q2.map((q) => q.jobId)).toEqual(q1.map((q) => q.jobId));
    const r = (await inject(owner, "POST", "/v1/sync", { kind: "backfill" })).json();
    expect(r.jobs.map((j) => j.platform).sort()).toEqual(["instagram", "youtube"]);
  });
});
