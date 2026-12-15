import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const host = "127.0.0.1:4777";
const G = "https://graph.facebook.com";
const V = "/v26.0";
let ctx, app, mock, svc, owner, fbId, igId, campId;

const inject = (method, url, payload) => app.inject({ method, url, headers: owner, payload });
const ago = (days) => new Date(Date.now() - days * 86400_000).toISOString();

function seedAccount(platform, externalId, status = "connected") {
  return Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, developer_app_id, workspace_id, meta, status) VALUES (?,?,?,?,?,?,1,?,?)",
      )
      .run(
        platform,
        externalId,
        platform,
        platform,
        ctx.vault.put("PAGETOKEN"),
        svc.apps.row("facebook")?.id ?? null,
        JSON.stringify(platform === "instagram" ? { pageId: "PAGE1" } : {}),
        status,
      ).lastInsertRowid,
  );
}
function seedPublication(accountId, externalId, publishedAt, { campaign = true } = {}) {
  const postId = Number(
    ctx.db
      .prepare("INSERT INTO posts (workspace_id, status, content) VALUES (1, 'published', 'hi')")
      .run().lastInsertRowid,
  );
  const variantId = Number(
    ctx.db
      .prepare("INSERT INTO post_variants (post_id, account_id, text) VALUES (?, ?, 'hi')")
      .run(postId, accountId).lastInsertRowid,
  );
  const pubId = Number(
    ctx.db
      .prepare(
        "INSERT INTO publications (variant_id, external_post_id, url, published_at) VALUES (?,?,?,?)",
      )
      .run(variantId, externalId, `https://example.com/${externalId}`, publishedAt).lastInsertRowid,
  );
  if (campaign)
    ctx.db
      .prepare(
        "INSERT INTO post_campaigns (post_id, campaign_id, added_by, added_at) VALUES (?, ?, 'user', ?)",
      )
      .run(postId, campId, ago(0));
  return pubId;
}
const postRows = (pubId) =>
  Object.fromEntries(
    ctx.db
      .prepare(
        "SELECT metric, value FROM metric_snapshots WHERE target_type = 'post' AND target_id = ?",
      )
      .all(pubId)
      .map((r) => [r.metric, r.value]),
  );
const fbPageInsights = () =>
  on(mock, G, "GET", `${V}/PAGE1/insights`, 200, {
    data: [{ name: "page_media_view", values: [{ value: 10, end_time: ago(0) }] }],
  });
const igAccountInsights = () => {
  on(mock, G, "GET", `${V}/IG1/insights`, 200, { data: [] }, { times: 2 });
  on(mock, G, "GET", `${V}/IG1`, 200, { followers_count: 5, media_count: 9 });
};

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-meta-post-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  svc.apps.putApp("meta", { clientId: "1234567", clientSecret: "APPSECRET" });
  fbId = seedAccount("facebook", "PAGE1");
  igId = seedAccount("instagram", "IG1");
  const t = ago(0);
  campId = Number(
    ctx.db
      .prepare(
        "INSERT INTO campaigns (workspace_id, name, created_by, created_at, updated_at) VALUES (1, 'Dec newsletter', 'user', ?, ?)",
      )
      .run(t, t).lastInsertRowid,
  );
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

describe("Meta per-post insights in sync_metrics", () => {
  it("stores Facebook post insights for recent publications (photo ids and page post ids) and campaigns show them", async () => {
    const photo = seedPublication(fbId, "PHOTO9", ago(3));
    const story = seedPublication(fbId, "PAGE1_555", ago(10));
    const old = seedPublication(fbId, "PAGE1_OLD", ago(200), { campaign: false });
    fbPageInsights();
    on(mock, G, "GET", `${V}/PAGE1_555/insights`, 200, {
      data: [{ name: "post_media_view", values: [{ value: 40 }] }],
    });
    on(mock, G, "GET", `${V}/PAGE1_555`, 200, {
      reactions: { summary: { total_count: 2 } },
      comments: { summary: { total_count: 1 } },
    });
    on(mock, G, "GET", `${V}/PHOTO9`, 200, { page_story_id: "PAGE1_777" });
    on(mock, G, "GET", `${V}/PAGE1_777/insights`, 200, {
      data: [
        { name: "post_media_view", values: [{ value: 120 }] },
        { name: "post_reactions_by_type_total", values: [{ value: { like: 3 } }] },
      ],
    });
    on(mock, G, "GET", `${V}/PAGE1_777`, 200, {
      shares: { count: 1 },
      reactions: { summary: { total_count: 3 } },
      comments: { summary: { total_count: 2 } },
    });
    const r = (await inject("POST", "/v1/sync", { accountId: fbId, kind: "metrics" })).json();
    expect(r.results[0].error).toBeUndefined();
    expect(r.results[0].postMetrics).toMatchObject({ publications: 2, read: 2, failed: [] });
    expect(postRows(photo)).toMatchObject({ post_media_view: 120, post_engagements: 6 });
    expect(postRows(story)).toMatchObject({ post_media_view: 40, post_engagements: 3, shares: 0 });
    expect(postRows(old)).toEqual({}); // outside the 90-day window: not read
    // No account-level roll-up rows from the per-post reads.
    expect(
      ctx.db
        .prepare(
          "SELECT COUNT(*) FROM metric_snapshots WHERE target_type = 'account' AND metric LIKE 'recent_posts.%'",
        )
        .pluck()
        .get(),
    ).toBe(0);
    const a = (await inject("GET", `/v1/campaigns/${campId}/analytics`)).json();
    const fbRow = a.platforms.find((p) => p.platform === "facebook");
    expect(fbRow).toMatchObject({ publications: 2, views: 160, engagements: 9 });
    const audit = ctx.db
      .prepare("SELECT detail FROM audit_events WHERE action = 'sync.metrics' ORDER BY id DESC")
      .pluck()
      .get();
    expect(JSON.parse(audit).postMetrics).toMatchObject({ publications: 2, read: 2, stored: 10 });
  });

  it("stores Instagram media insights; one failing media keeps the rest and the account metrics", async () => {
    const ok = seedPublication(igId, "M1", ago(2));
    const bad = seedPublication(igId, "M2", ago(4));
    igAccountInsights();
    on(mock, G, "GET", `${V}/M1/insights`, 200, {
      data: [
        { name: "views", values: [{ value: 300 }] },
        { name: "total_interactions", values: [{ value: 25 }] },
        { name: "likes", values: [{ value: 20 }] },
      ],
    });
    on(mock, G, "GET", `${V}/M2/insights`, 400, {
      error: { code: 10, message: "(#10) Not enough viewers" },
    });
    const r = (await inject("POST", "/v1/sync", { accountId: igId, kind: "metrics" })).json();
    expect(r.results[0].error).toBeUndefined();
    expect(r.results[0].postMetrics.read).toBe(1);
    expect(r.results[0].postMetrics.failed).toEqual([
      expect.objectContaining({ externalId: "M2", kind: "permission" }),
    ]);
    expect(postRows(ok)).toEqual({ views: 300, total_interactions: 25, likes: 20 });
    expect(postRows(bad)).toEqual({});
    expect(
      ctx.db
        .prepare(
          "SELECT value FROM metric_snapshots WHERE target_type = 'account' AND target_id = ? AND metric = 'followers'",
        )
        .pluck()
        .get(igId),
    ).toBe(5);
    const a = (await inject("GET", `/v1/campaigns/${campId}/analytics`)).json();
    expect(a.platforms.find((p) => p.platform === "instagram")).toMatchObject({
      publications: 2,
      views: 300,
      engagements: 25,
    });
    const o = (await inject("GET", "/v1/analytics/overview?days=30")).json();
    expect(o.topPosts[0]).toMatchObject({ platform: "instagram", views: 300 });
  });

  it("makes no per-post calls for an account that needs a reconnect, or with no recent publications", async () => {
    const nr = seedAccount("facebook", "PAGE2", "needs_reauth");
    seedPublication(nr, "PAGE2_1", ago(1));
    expect(await svc.analytics.syncAccount(nr)).toEqual({ accountId: nr, skipped: "needs_reauth" });
    fbPageInsights();
    const r = await svc.analytics.syncAccount(fbId);
    expect(r.postMetrics).toMatchObject({ publications: 0, read: 0 });
  });

  it("the sync_metrics job passes a wider postDays window through to the per-post read", async () => {
    const old = seedPublication(fbId, "PAGE1_OLD", ago(120));
    fbPageInsights();
    on(mock, G, "GET", `${V}/PAGE1_OLD/insights`, 200, {
      data: [{ name: "post_media_view", values: [{ value: 7 }] }],
    });
    on(mock, G, "GET", `${V}/PAGE1_OLD`, 200, {});
    const r = await svc.analytics.syncAccount(fbId, { postDays: 180 });
    expect(r.postMetrics.read).toBe(1);
    expect(postRows(old)).toMatchObject({ post_media_view: 7, shares: 0, post_engagements: 0 });
  });
});
