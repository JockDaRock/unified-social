/**
 * Accounts API comments and insights.
 * Endpoints: https://business-api.tiktok.com/portal/docs/get-comments-on-an-owned-video/v1.3
 *            https://business-api.tiktok.com/portal/docs/reply-to-an-existing-comment-on-an-owned-video/v1.3
 *            https://business-api.tiktok.com/portal/docs/get-profile-data-of-a-tiktok-account/v1.3
 *            https://business-api.tiktok.com/portal/docs/get-post-data-of-a-tiktok-account/v1.3
 */
import { createBusinessClient } from "./client.js";

const PROFILE_FIELDS = [
  "username",
  "display_name",
  "followers_count",
  "video_views",
  "unique_video_views",
  "likes",
  "comments",
  "shares",
  "profile_views",
  "daily_total_followers",
  "daily_new_followers",
  "daily_lost_followers",
  "is_business_account",
  "has_advanced_access",
];

const VIDEO_FIELDS = [
  "item_id",
  "create_time",
  "caption",
  "share_url",
  "likes",
  "comments",
  "shares",
  "favorites",
  "video_views",
  "reach",
  "total_time_watched",
  "average_time_watched",
];

const day = (d) => new Date(d).toISOString().slice(0, 10);

export function businessIdOf(ac) {
  return ac.businessTokens?.openId || ac.account?.meta?.businessOpenId || ac.account?.externalId;
}

export function businessClientOf(ac) {
  return createBusinessClient(ac);
}

/** List owned posts (paginated). video_id for comments is item_id. */
export async function listBusinessVideos(ac, { max = 40 } = {}) {
  const biz = businessClientOf(ac);
  const id = businessIdOf(ac);
  const videos = [];
  let cursor;
  while (videos.length < max) {
    const res = await biz.api("/business/video/list/", {
      method: "GET",
      query: {
        business_id: id,
        fields: VIDEO_FIELDS,
        max_count: Math.min(20, max - videos.length),
        ...(cursor != null ? { cursor } : {}),
      },
    });
    const data = res.data?.data ?? {};
    for (const v of data.videos ?? []) videos.push(v);
    if (!data.has_more) break;
    cursor = data.cursor;
    if (cursor == null) break;
  }
  return videos;
}

function mapComment(c, videoId) {
  return {
    type: "comment",
    externalId: String(c.comment_id ?? c.id),
    postExternalId: String(c.video_id ?? videoId ?? ""),
    text: c.text ?? "",
    author: c.username ?? c.display_name ?? "",
    receivedAt: c.create_time ? new Date(Number(c.create_time) * 1000).toISOString() : null,
    meta: {
      parentCommentId: c.parent_comment_id ?? null,
      status: c.status ?? null,
      likes: c.likes ?? null,
    },
  };
}

/** Comments on owned videos, newest videos first, pages of comments per video. */
export async function listBusinessComments(ac, { maxVideos = 20 } = {}) {
  const biz = businessClientOf(ac);
  const id = businessIdOf(ac);
  const videos = await listBusinessVideos(ac, { max: maxVideos });
  const items = [];
  for (const v of videos) {
    const videoId = v.item_id ?? v.video_id;
    if (!videoId) continue;
    let cursor = 0;
    for (;;) {
      const res = await biz.api("/business/comment/list/", {
        method: "GET",
        query: {
          business_id: id,
          video_id: videoId,
          include_replies: true,
          max_count: 30,
          cursor,
          sort_field: "create_time",
          sort_order: "desc",
        },
      });
      const data = res.data?.data ?? {};
      for (const c of data.comments ?? []) {
        items.push(mapComment(c, videoId));
        for (const r of c.reply_list ?? []) items.push(mapComment(r, videoId));
      }
      if (!data.has_more) break;
      cursor = data.cursor;
      if (cursor == null) break;
    }
  }
  return items;
}

export async function replyToBusinessComment(ac, item, text) {
  const biz = businessClientOf(ac);
  const res = await biz.api("/business/comment/reply/create/", {
    method: "POST",
    json: {
      business_id: businessIdOf(ac),
      video_id: item.postExternalId,
      comment_id: item.externalId,
      text,
    },
  });
  const d = res.data?.data ?? res.data ?? {};
  return { externalId: d.comment_id ?? d.id ?? null };
}

/**
 * Daily profile metrics from /business/get/, plus a one-day watch-time snapshot from
 * lifetime total_time_watched on /business/video/list/ when that field is present.
 */
export async function fetchBusinessInsights(ac, { since, until } = {}) {
  const biz = businessClientOf(ac);
  const id = businessIdOf(ac);
  const end = day(until ?? new Date(Date.now() - 86400_000));
  const start = day(since ?? new Date(Date.now() - 8 * 86400_000));
  const snapshots = [];
  const skipped = [];
  try {
    const res = await biz.api("/business/get/", {
      method: "GET",
      query: { business_id: id, start_date: start, end_date: end, fields: PROFILE_FIELDS },
    });
    const d = res.data?.data ?? {};
    const endDay = end;
    for (const row of dailyRows(d)) {
      const date = row.date;
      if (!date) continue;
      const views = num(row.video_views ?? row.views);
      const likes = num(row.likes);
      const comments = num(row.comments);
      const shares = num(row.shares);
      if (views != null)
        snapshots.push({
          targetType: "account",
          metric: "business_views",
          date,
          value: views,
          source: "tiktok.business.get",
        });
      if (likes != null || comments != null || shares != null)
        snapshots.push({
          targetType: "account",
          metric: "business_engagements",
          date,
          value: (likes ?? 0) + (comments ?? 0) + (shares ?? 0),
          source: "tiktok.business.get",
        });
      const followers = num(row.daily_total_followers ?? row.followers_count);
      if (followers != null)
        snapshots.push({
          targetType: "account",
          metric: "followers",
          date,
          value: followers,
          source: "tiktok.business.get",
        });
    }
    if (typeof d.followers_count === "number" && !snapshots.some((s) => s.metric === "followers")) {
      snapshots.push({
        targetType: "account",
        metric: "followers",
        date: endDay,
        value: d.followers_count,
        source: "tiktok.business.get",
      });
    }
  } catch (err) {
    skipped.push({
      kind: err.kind === "permission" ? "needs_scope" : "error",
      scope: "user.insights",
      message: err.message,
    });
  }
  try {
    const videos = await listBusinessVideos(ac, { max: 40 });
    let watched = 0;
    let any = false;
    for (const v of videos) {
      const t = num(v.total_time_watched);
      if (t != null) {
        watched += t;
        any = true;
      }
    }
    if (any)
      snapshots.push({
        targetType: "account",
        metric: "watch_minutes",
        date: end,
        value: Math.round(watched / 60),
        source: "tiktok.business.video.list",
      });
  } catch (err) {
    skipped.push({
      kind: err.kind === "permission" ? "needs_scope" : "error",
      scope: "video.insights",
      message: err.message,
    });
  }
  return { snapshots, skipped };
}

function num(v) {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * /business/get/ may return daily series as `metrics: [{ date, video_views, ... }]`,
 * as parallel arrays, or as objects keyed by date. Accept all of those shapes.
 */
function dailyRows(d) {
  if (Array.isArray(d.metrics) && d.metrics.length)
    return d.metrics.map((m) => ({ ...m, date: m.date ?? m.metrics_date }));
  const keys = [
    "video_views",
    "likes",
    "comments",
    "shares",
    "daily_total_followers",
    "followers_count",
    "unique_video_views",
    "profile_views",
  ];
  // `{ video_views: [{ date, value }], likes: [...] }`
  if (keys.some((k) => Array.isArray(d[k]) && d[k][0] && typeof d[k][0] === "object")) {
    const byDate = new Map();
    for (const k of keys) {
      for (const row of d[k] ?? []) {
        const date = row.date ?? row.metrics_date;
        if (!date) continue;
        const cur = byDate.get(date) ?? { date };
        cur[k] = row.value ?? row[k] ?? row.count;
        byDate.set(date, cur);
      }
    }
    return [...byDate.values()];
  }
  return [];
}
