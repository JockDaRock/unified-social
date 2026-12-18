import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const host = "127.0.0.1:4777";
const API = "https://www.googleapis.com";
const ANALYTICS = "https://youtubeanalytics.googleapis.com";
let ctx, app, mock, svc, owner, accountId, campId;

const inject = (method, url, payload) => app.inject({ method, url, headers: owner, payload });
const ago = (days) => new Date(Date.now() - days * 86400_000).toISOString();
const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

function seedPublication(accountId, externalId, publishedAt, { campaign = true } = {}) {
  const postId = Number(
    ctx.db
      .prepare("INSERT INTO posts (workspace_id, status, content) VALUES (1, 'published', 'short')")
      .run().lastInsertRowid,
  );
  const variantId = Number(
    ctx.db
      .prepare("INSERT INTO post_variants (post_id, account_id, text) VALUES (?, ?, 'short')")
      .run(postId, accountId).lastInsertRowid,
  );
  const pubId = Number(
    ctx.db
      .prepare(
        "INSERT INTO publications (variant_id, external_post_id, url, published_at) VALUES (?,?,?,?)",
      )
      .run(variantId, externalId, "https://www.youtube.com/watch?v=" + externalId, publishedAt)
      .lastInsertRowid,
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
const accountMetrics = () =>
  on(mock, ANALYTICS, "GET", "/v2/reports", 200, {
    columnHeaders: [
      { name: "day" },
      { name: "views" },
      { name: "estimatedMinutesWatched" },
      { name: "subscribersGained" },
      { name: "subscribersLost" },
      { name: "likes" },
      { name: "comments" },
      { name: "shares" },
    ],
    rows: [[day(-3), 40, 9, 1, 0, 3, 1, 0]],
  }) &&
  on(mock, API, "GET", "/youtube/v3/channels", 200, {
    items: [{ statistics: { subscriberCount: "4120" } }],
  });

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-yt-post-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: "Bearer " + ctx.config.apiToken };
  svc.apps.putApp("youtube", {
    clientId: "1234567890-abcdef.apps.googleusercontent.com",
    clientSecret: "GOCSPX-secret",
  });
  accountId = Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, refresh_token_ref, token_expires_at, developer_app_id, workspace_id, connector, meta, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,'connected')",
      )
      .run(
        "youtube",
        "UC123",
        "alex",
        "Alex Rivera",
        ctx.vault.put("YTAT"),
        ctx.vault.put("YTRT"),
        new Date(Date.now() + 3600_000).toISOString(),
        null,
        1,
        "youtube",
        JSON.stringify({ channelId: "UC123", uploadsPlaylist: "UU123" }),
      ).lastInsertRowid,
  );
  const t = ago(0);
  campId = Number(
    ctx.db
      .prepare(
        "INSERT INTO campaigns (workspace_id, name, created_by, created_at, updated_at) VALUES (1, 'Shorts', 'user', ?, ?)",
      )
      .run(t, t).lastInsertRowid,
  );
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

describe("YouTube per-video statistics in sync_metrics", () => {
  it("stores each published video's views, likes and comments; campaigns and top posts show them", async () => {
    const a = seedPublication(accountId, "vidA", ago(2));
    const b = seedPublication(accountId, "vidB", ago(1));
    const old = seedPublication(accountId, "vidOld", ago(150), { campaign: false });
    accountMetrics();
    on(mock, API, "GET", "/youtube/v3/videos", 200, {
      items: [
        { id: "vidA", statistics: { viewCount: "274", likeCount: "10", commentCount: "3" } },
        { id: "vidB", statistics: { viewCount: "35", likeCount: "2", commentCount: "1" } },
        { id: "vidOld", statistics: { viewCount: "900", likeCount: "40", commentCount: "5" } },
      ],
    });
    const r = (await inject("POST", "/v1/sync", { accountId, kind: "metrics" })).json();
    expect(r.results[0].error).toBeUndefined();
    expect(r.results[0].postMetrics).toMatchObject({ publications: 3, read: 3, failed: [] });
    expect(postRows(a)).toEqual({ view_count: 274, like_count: 10, comment_count: 3 });
    expect(postRows(b)).toEqual({ view_count: 35, like_count: 2, comment_count: 1 });
    // Older than Meta's 90-day window: YouTube still reads it (one cheap call per 50 videos).
    expect(postRows(old)).toEqual({ view_count: 900, like_count: 40, comment_count: 5 });

    const an = (await inject("GET", "/v1/campaigns/" + campId + "/analytics")).json();
    expect(an.platforms.find((p) => p.platform === "youtube")).toMatchObject({
      publications: 2,
      views: 309,
      engagements: 16,
    });
    const o = (await inject("GET", "/v1/analytics/overview?days=30")).json();
    expect(o.topPosts.map((p) => p.platform)).toContain("youtube");
    // Account-level analytics are unchanged.
    const row = o.accounts.find((x) => x.accountId === accountId);
    expect(row.views).toBe(40);
    expect(row.followers).toBe(4120);
  });

  it("a failed videos.list (quota) keeps the account-level metrics and notes the videos", async () => {
    const a = seedPublication(accountId, "vidA", ago(2));
    accountMetrics();
    on(mock, API, "GET", "/youtube/v3/videos", 403, {
      error: { errors: [{ reason: "quotaExceeded" }], message: "quota" },
    });
    const r = (await inject("POST", "/v1/sync", { accountId, kind: "metrics" })).json();
    expect(r.results[0].error).toBeUndefined();
    expect(r.results[0].postMetrics.read).toBe(0);
    expect(r.results[0].postMetrics.failed).toEqual([
      expect.objectContaining({ externalId: "vidA", kind: "quota" }),
    ]);
    expect(postRows(a)).toEqual({});
    const o = (await inject("GET", "/v1/analytics/overview?days=30")).json();
    expect(o.accounts.find((x) => x.accountId === accountId).followers).toBe(4120);
  });

  it("makes no videos.list call when the account has no published videos", async () => {
    accountMetrics();
    const r = await svc.analytics.syncAccount(accountId);
    expect(r.postMetrics).toMatchObject({ publications: 0, read: 0 });
  });
});
