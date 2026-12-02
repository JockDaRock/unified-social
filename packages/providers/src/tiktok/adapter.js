/**
 * TikTok: Display API analytics + Content Posting upload-to-inbox (Login Kit).
 * Comments and official insights use the TikTok Accounts API when a Business
 * app is connected (tokens on ac.businessTokens).
 */
import { ProviderError } from "../lib/http.js";
import { createTikTokClient } from "./client.js";
import { chunkedInboxUpload } from "./upload.js";
import {
  listBusinessComments,
  replyToBusinessComment,
  fetchBusinessInsights,
} from "../tiktok-business/insights.js";

const PROVIDER = "tiktok";
const CAPTION_MAX = 4000;

/** True when a TikTok Accounts API token is attached, or the legacy config flag is on and tokens exist. */
export function businessEnabled(ac) {
  if (ac.businessTokens?.accessToken) return true;
  if (ac.flags?.tiktokBusinessApi || ac.app?.extra?.businessApi)
    return Boolean(ac.businessTokens?.accessToken);
  return false;
}

export function validate(variant) {
  const errors = [];
  const videos = (variant.media ?? []).filter((m) => m.type === "video" && !m.missing);
  if (videos.length !== 1) errors.push("TikTok posts need exactly one video.");
  const text = String(variant.text ?? "");
  if (text.length > CAPTION_MAX)
    errors.push(`TikTok captions can be at most ${CAPTION_MAX} characters.`);
  return errors;
}

export function canNativeSchedule() {
  return false;
}

export async function publish(ac, variant) {
  const errors = validate(variant);
  if (errors.length)
    throw new ProviderError(errors.join(" "), { provider: PROVIDER, kind: "invalid" });
  const video = (variant.media ?? []).find((m) => m.type === "video");
  const tt = createTikTokClient(ac);
  const uploaded = await chunkedInboxUpload(tt, { item: video });
  return {
    externalId: uploaded.publishId,
    url: null,
    status: "inbox",
  };
}

export async function listOwnPosts(ac, { cursor, max = 20 } = {}) {
  if (!ac.tokens?.accessToken) return [];
  const tt = createTikTokClient(ac);
  const res = await tt.api(
    "/v2/video/list/?fields=id,title,create_time,cover_image_url,share_url,video_description,duration,like_count,comment_count,share_count,view_count",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      json: { max_count: max, ...(cursor ? { cursor } : {}) },
    },
  );
  const data = res.data?.data ?? {};
  return (data.videos ?? []).map((v) => ({
    externalId: v.id,
    text: v.title ?? v.video_description ?? "",
    url: v.share_url ?? null,
    createdAt: v.create_time ? new Date(Number(v.create_time) * 1000).toISOString() : null,
    metrics: {
      view_count: Number(v.view_count ?? 0),
      like_count: Number(v.like_count ?? 0),
      comment_count: Number(v.comment_count ?? 0),
      share_count: Number(v.share_count ?? 0),
    },
  }));
}

export async function fetchInbox(ac) {
  const posts = (await listOwnPosts(ac, { max: 20 })).map((p) => ({
    type: "post",
    externalId: p.externalId,
    postExternalId: p.externalId,
    text: p.text,
    url: p.url,
    createdAt: p.createdAt,
    receivedAt: p.createdAt,
    permalink: p.url,
    isOwn: true,
  }));
  if (!businessEnabled(ac)) {
    return {
      items: posts,
      skipped: [
        {
          kind: "needs_access",
          message:
            "TikTok comments need the TikTok Accounts API. Create an app at business-api.tiktok.com, then connect it under Setup → TikTok Accounts API. Public videos still appear here.",
        },
      ],
    };
  }
  const comments = await listBusinessComments(ac);
  return { items: [...posts, ...comments] };
}

export async function reply(ac, item, text) {
  if (!businessEnabled(ac))
    throw new ProviderError(
      "TikTok replies need the TikTok Accounts API. Connect it under Setup → TikTok Accounts API.",
      { provider: PROVIDER, kind: "permission" },
    );
  if (!item.postExternalId)
    throw new ProviderError("This comment is missing its video id, so it cannot be replied to.", {
      provider: PROVIDER,
      kind: "invalid",
    });
  return replyToBusinessComment(ac, item, text);
}

/** Hint shown when the stored TikTok token predates the user.info.stats scope. */
export const TT_STATS_RECONNECT =
  "Reconnect TikTok to grant user.info.stats (follower, likes and video counts).";

export async function fetchMetrics(ac, { since, until, history = false }) {
  // Display API has no history (lifetime counters only). Accounts API profile metrics
  // look back at most 60 days.
  if (history) {
    if (!businessEnabled(ac)) return { snapshots: [], posts: [], skipped: [] };
    const biz = await fetchBusinessInsights(ac, { since, until });
    return { snapshots: biz.snapshots, posts: [], skipped: biz.skipped };
  }
  const posts = await listOwnPosts(ac, { max: 20 });
  const snapshots = [];
  const day = (d) => new Date(d).toISOString().slice(0, 10);
  const end = day(until ?? new Date());
  const skipped = [];
  if (ac.tokens?.accessToken) {
    let views = 0;
    let engagements = 0;
    for (const p of posts) {
      views += p.metrics.view_count;
      engagements += p.metrics.like_count + p.metrics.comment_count + p.metrics.share_count;
    }
    snapshots.push({
      targetType: "account",
      metric: "views",
      date: end,
      value: views,
      source: "tiktok.video.list",
    });
    snapshots.push({
      targetType: "account",
      metric: "engagements",
      date: end,
      value: engagements,
      source: "tiktok.video.list",
    });
    // follower_count / likes_count / video_count need user.info.stats
    // (https://developers.tiktok.com/doc/tiktok-api-v2-get-user-info). A token granted before that
    // scope was requested gets scope_not_authorized: keep the other metrics, ask for a reconnect.
    try {
      const tt = createTikTokClient(ac);
      const res = await tt.api("/v2/user/info/?fields=follower_count,likes_count,video_count");
      const u = res.data?.data?.user ?? {};
      const stat = (metric, v) =>
        typeof v === "number" &&
        snapshots.push({
          targetType: "account",
          metric,
          date: end,
          value: v,
          source: "tiktok.user.info",
        });
      stat("followers", u.follower_count);
      stat("likes_total", u.likes_count);
      stat("video_count", u.video_count);
      if (typeof u.follower_count !== "number")
        skipped.push({
          kind: "needs_scope",
          scope: "user.info.stats",
          message: TT_STATS_RECONNECT,
        });
    } catch (err) {
      if (err.kind === "auth" || err.kind === "rate_limit") throw err;
      skipped.push({
        kind: err.kind === "permission" || err.kind === "invalid" ? "needs_scope" : "error",
        scope: "user.info.stats",
        message: TT_STATS_RECONNECT,
        detail: err.message,
      });
    }
  }
  if (!businessEnabled(ac)) {
    skipped.push({
      kind: "needs_access",
      message:
        "Official TikTok insights need the TikTok Accounts API. Connect it under Setup → TikTok Accounts API. Public video totals from the Display API are shown instead.",
    });
  } else {
    const biz = await fetchBusinessInsights(ac, { since, until });
    snapshots.push(...biz.snapshots);
    skipped.push(...biz.skipped);
  }
  return { snapshots, posts, skipped };
}
