/**
 * YouTube Data API v3 + Analytics API adapter.
 * Official sources (checked 2026-11-15) are cited in guide.js and docs/PLATFORM-NOTES.md.
 */
import { ProviderError } from "../lib/http.js";
import { isYouTubeShort } from "../lib/video-meta.js";
import { createYoutubeClient, YT_ANALYTICS } from "./client.js";
import { resumableUpload } from "./upload.js";
import { YT_CATEGORIES } from "./guide.js";

const PROVIDER = "youtube";
const TITLE_MAX = 100;
const DESC_MAX = 5000;

export function validate(variant) {
  const errors = [];
  const videos = (variant.media ?? []).filter((m) => m.type === "video" && !m.missing);
  const images = (variant.media ?? []).filter((m) => m.type === "image");
  if (videos.length !== 1) errors.push("YouTube posts need exactly one video.");
  const opts = variant.options ?? {};
  const title = String(opts.title ?? "").trim();
  if (!title) errors.push("YouTube needs a title.");
  if (title.length > TITLE_MAX)
    errors.push(`YouTube titles can be at most ${TITLE_MAX} characters.`);
  const desc = String(variant.text ?? opts.description ?? "");
  if (desc.length > DESC_MAX)
    errors.push(`YouTube descriptions can be at most ${DESC_MAX} characters.`);
  const privacy = opts.privacyStatus ?? "public";
  if (!["public", "unlisted", "private"].includes(privacy))
    errors.push("Privacy must be public, unlisted or private.");
  if (opts.categoryId && !YT_CATEGORIES.some((c) => c.id === String(opts.categoryId)))
    errors.push("Pick a YouTube category.");
  if (videos[0] && opts.shorts === true) {
    const v = videos[0];
    if (
      v.width &&
      v.height &&
      v.durationMs != null &&
      !isYouTubeShort({ width: v.width, height: v.height, durationMs: v.durationMs })
    ) {
      // Warning only — YouTube still accepts the upload as long-form. The UI shows the warning.
    }
  }
  void images;
  return errors;
}

/**
 * Native schedule (status.publishAt) only when the intended post-publish privacy is public.
 * publishAt requires the video to be private and never published; YouTube then publishes it
 * publicly at that time. Unlisted or private scheduled posts use the local runner instead.
 */
export function canNativeSchedule(variant, at, now = new Date()) {
  const privacy = variant.options?.privacyStatus ?? "public";
  if (privacy !== "public") return false;
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return false;
  const min = new Date(now.getTime() + 60_000);
  return when >= min;
}

function tagsOf(opts) {
  if (Array.isArray(opts.tags))
    return opts.tags
      .map(String)
      .map((s) => s.trim())
      .filter(Boolean);
  if (typeof opts.tags === "string")
    return opts.tags
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  return undefined;
}

function snippetOf(variant) {
  const opts = variant.options ?? {};
  const snippet = {
    title: String(opts.title ?? "").trim(),
    description: String(variant.text ?? opts.description ?? ""),
    categoryId: String(opts.categoryId ?? "22"),
  };
  const tags = tagsOf(opts);
  if (tags?.length) snippet.tags = tags;
  return snippet;
}

function statusOf(variant, { scheduleAt } = {}) {
  const opts = variant.options ?? {};
  const status = {
    selfDeclaredMadeForKids: opts.madeForKids === true,
    privacyStatus: "private",
  };
  if (opts.containsSyntheticMedia === true) status.containsSyntheticMedia = true;
  if (scheduleAt) {
    status.privacyStatus = "private";
    status.publishAt = new Date(scheduleAt).toISOString();
  } else {
    status.privacyStatus = opts.privacyStatus ?? "public";
  }
  return status;
}

export async function publish(ac, variant, opts = {}) {
  const errors = validate(variant);
  if (errors.length)
    throw new ProviderError(errors.join(" "), { provider: PROVIDER, kind: "invalid" });
  const scheduleAt = opts.scheduleAt;
  const native = scheduleAt && canNativeSchedule(variant, scheduleAt, opts.now ?? new Date());
  const video = (variant.media ?? []).find((m) => m.type === "video");
  const thumb = variant.options?.thumbnailMediaId
    ? ((variant.media ?? []).find((m) => m.mediaId === variant.options.thumbnailMediaId) ?? {
        path: opts.thumbnailPath,
      })
    : null;
  const yt = createYoutubeClient(ac);
  const uploaded = await resumableUpload(yt, {
    item: video,
    snippet: snippetOf(variant),
    status: statusOf(variant, { scheduleAt: native ? scheduleAt : undefined }),
    thumbnailPath: thumb?.path ?? opts.thumbnailPath ?? null,
  });
  const id = uploaded.id;
  return {
    externalId: id,
    url: `https://www.youtube.com/watch?v=${id}`,
    scheduledRemote: Boolean(native),
  };
}

export async function cancelRemote(ac, externalId) {
  const yt = createYoutubeClient(ac);
  await yt.api("videos.delete", "/videos", { method: "DELETE", query: { id: externalId } });
}

async function listUploads(yt, ac, { pageToken, max = 50 } = {}) {
  const playlist = ac.account?.meta?.uploadsPlaylist;
  if (playlist) {
    const res = await yt.api("playlistItems.list", "/playlistItems", {
      query: {
        part: "snippet,contentDetails",
        playlistId: playlist,
        maxResults: String(Math.min(max, 50)),
        ...(pageToken ? { pageToken } : {}),
      },
    });
    return res.data;
  }
  const res = await yt.api("videos.list", "/videos", {
    query: {
      part: "snippet,status,statistics,contentDetails",
      mine: "true",
      maxResults: String(Math.min(max, 50)),
    },
  });
  return res.data;
}

export async function listOwnPosts(ac, { limit = 25 } = {}) {
  const yt = createYoutubeClient(ac);
  const data = await listUploads(yt, ac, { max: limit });
  const items = data.items ?? [];
  const ids = items
    .map((it) => it.contentDetails?.videoId ?? it.id)
    .filter(Boolean)
    .join(",");
  let details = items;
  if (ids && items[0]?.kind !== "youtube#video") {
    const res = await yt.api("videos.list", "/videos", {
      query: { part: "snippet,status,statistics,contentDetails", id: ids },
    });
    details = res.data?.items ?? [];
  }
  return details.map((v) => ({
    externalId: v.id,
    text: v.snippet?.title ?? "",
    url: `https://www.youtube.com/watch?v=${v.id}`,
    createdAt: v.snippet?.publishedAt ?? null,
    metrics: {
      view_count: Number(v.statistics?.viewCount ?? 0),
      like_count: Number(v.statistics?.likeCount ?? 0),
      comment_count: Number(v.statistics?.commentCount ?? 0),
    },
  }));
}

function mapComment(c, videoId, type = "comment") {
  const sn = c.snippet ?? c.topLevelComment?.snippet ?? {};
  const id = c.id ?? c.topLevelComment?.id;
  return {
    type,
    externalId: id,
    postExternalId: videoId ?? sn.videoId,
    text: sn.textDisplay ?? sn.textOriginal ?? "",
    author: sn.authorDisplayName ?? "",
    authorId: sn.authorChannelId?.value ?? null,
    createdAt: sn.publishedAt ?? null,
    parentExternalId: type === "reply" ? (sn.parentId ?? null) : null,
    receivedAt: sn.publishedAt ?? null,
    permalink: videoId ? `https://www.youtube.com/watch?v=${videoId}&lc=${id}` : null,
    likeCount: sn.likeCount ?? null,
    raw: { moderationStatus: sn.moderationStatus ?? null },
  };
}

export async function fetchInbox(ac) {
  const yt = createYoutubeClient(ac);
  const channelId = ac.account?.meta?.channelId ?? ac.account?.externalId;
  const res = await yt.api("commentThreads.list", "/commentThreads", {
    query: {
      part: "snippet,replies",
      allThreadsRelatedToChannelId: channelId,
      maxResults: "50",
      textFormat: "plainText",
    },
  });
  const items = [];
  for (const th of res.data?.items ?? []) {
    const videoId = th.snippet?.videoId;
    const top = th.snippet?.topLevelComment;
    if (top) items.push(mapComment(top, videoId, "comment"));
    for (const r of th.replies?.comments ?? []) items.push(mapComment(r, videoId, "reply"));
  }
  const posts = (await listOwnPosts(ac, { limit: 25 })).map((p) => ({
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
  return { items: [...posts, ...items] };
}

export async function reply(ac, item, text) {
  const yt = createYoutubeClient(ac);
  const videoId = item.postExternalId;
  if (!item.externalId || item.type === "post") {
    const res = await yt.api("commentThreads.insert", "/commentThreads", {
      method: "POST",
      query: { part: "snippet" },
      json: {
        snippet: {
          channelId: ac.account?.meta?.channelId ?? ac.account?.externalId,
          videoId,
          topLevelComment: { snippet: { textOriginal: text } },
        },
      },
    });
    const id = res.data?.id ?? res.data?.snippet?.topLevelComment?.id;
    return { externalId: id };
  }
  const res = await yt.api("comments.insert", "/comments", {
    method: "POST",
    query: { part: "snippet" },
    json: { snippet: { parentId: item.externalId, textOriginal: text } },
  });
  return { externalId: res.data?.id };
}

/** YouTube comment moderation: held → heldForReview, published, rejected. */
export async function moderate(ac, item, action) {
  const map = {
    hold: "heldForReview",
    held: "heldForReview",
    approve: "published",
    published: "published",
    reject: "rejected",
    rejected: "rejected",
  };
  const status = map[action];
  if (!status)
    throw new ProviderError("Moderation must be hold, approve or reject.", {
      provider: PROVIDER,
      kind: "invalid",
    });
  const yt = createYoutubeClient(ac);
  await yt.api("comments.setModerationStatus", "/comments/setModerationStatus", {
    method: "POST",
    query: { id: item.externalId, moderationStatus: status },
  });
  return { ok: true, status: action };
}

function dayRange(since, until) {
  const iso = (d) => new Date(d).toISOString().slice(0, 10);
  return { startDate: iso(since), endDate: iso(until) };
}

/**
 * YouTube Analytics data lags 48-72 h and a report stops at the last day where every metric is
 * processed (https://developers.google.com/youtube/analytics/data_model), so a 1-day window is
 * usually empty. The live sync re-reads a rolling window and upserts every returned day; a
 * history backfill passes its own range.
 */
export const YT_ROLLING_DAYS = 30;

export async function fetchMetrics(ac, { since, until, history = false }) {
  const yt = createYoutubeClient(ac);
  const end = new Date(until ?? Date.now());
  const start = history
    ? new Date(since)
    : new Date(
        Math.min(new Date(since ?? end).getTime(), end.getTime() - YT_ROLLING_DAYS * 86400_000),
      );
  const { startDate, endDate } = dayRange(start, end);
  const ids = ac.account?.meta?.channelId ?? ac.account?.externalId;
  const res = await yt.request({
    operation: "analytics.reports.query",
    url: `${YT_ANALYTICS}/reports`,
    query: {
      ids: `channel==${ids}`,
      startDate,
      endDate,
      metrics:
        "views,estimatedMinutesWatched,subscribersGained,subscribersLost,likes,comments,shares",
      dimensions: "day",
    },
  });
  const headers = res.data?.columnHeaders ?? [];
  const cols = headers.map((h) => h.name);
  const idx = (n) => cols.indexOf(n);
  const snapshots = [];
  const push = (metric, date, value) =>
    snapshots.push({ targetType: "account", metric, date, value, source: "youtube.analytics" });
  for (const row of res.data?.rows ?? []) {
    const date = row[idx("day")];
    push("views", date, Number(row[idx("views")] ?? 0));
    push("watch_minutes", date, Number(row[idx("estimatedMinutesWatched")] ?? 0));
    push("subscribers_gained", date, Number(row[idx("subscribersGained")] ?? 0));
    push("subscribers_lost", date, Number(row[idx("subscribersLost")] ?? 0));
    push(
      "engagements",
      date,
      Number(row[idx("likes")] ?? 0) +
        Number(row[idx("comments")] ?? 0) +
        Number(row[idx("shares")] ?? 0),
    );
  }
  // subscriberCount is point-in-time: only on the live sync.
  if (history) return { snapshots };
  const ch = await yt.api("channels.list", "/channels", {
    query: { part: "statistics", id: ids },
  });
  const subs = Number(ch.data?.items?.[0]?.statistics?.subscriberCount ?? 0);
  const endDay = endDate;
  snapshots.push({
    targetType: "account",
    metric: "followers",
    date: endDay,
    value: subs,
    source: "youtube.channels.statistics",
  });
  return { snapshots };
}

/** videos.list accepts at most 50 ids per call (1 quota unit each, general bucket). */
export const YT_POST_METRICS_BATCH = 50;

/**
 * Lifetime statistics (views, likes, comments) for each given published video, as post-level
 * snapshots dated today (UTC) and keyed by the video id, so they attach to the publication like
 * X, LinkedIn and Meta. Read with the free Data API videos.list (part=statistics), 50 ids per
 * call; each call goes through the local quota guard. A video missing from the response
 * (deleted or not visible to this channel) is noted in failed. A failed batch (quota, auth,
 * network) notes its videos and stops; the next sync reads them again. Never throws.
 * @param {object} ac account context
 * @param {{ externalId: string }[]} posts
 * @param {{ now?: Date }} [opts]
 */
export async function fetchPostMetrics(ac, posts, { now = new Date() } = {}) {
  const yt = createYoutubeClient(ac);
  const date = now.toISOString().slice(0, 10);
  const ids = [...new Set(posts.map((p) => String(p.externalId)).filter(Boolean))];
  const snapshots = [];
  const failed = [];
  let read = 0;
  const count = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  for (let i = 0; i < ids.length; i += YT_POST_METRICS_BATCH) {
    const batch = ids.slice(i, i + YT_POST_METRICS_BATCH);
    let items;
    try {
      const res = await yt.api("videos.list", "/videos", {
        query: {
          part: "statistics",
          id: batch.join(","),
          maxResults: String(YT_POST_METRICS_BATCH),
        },
      });
      items = res.data?.items ?? [];
    } catch (err) {
      failed.push(
        ...ids.slice(i).map((externalId) => ({
          externalId,
          reason: "Not read: " + err.message,
          kind: err.kind ?? null,
        })),
      );
      break;
    }
    const byId = new Map(items.map((v) => [String(v.id), v.statistics ?? {}]));
    for (const externalId of batch) {
      const st = byId.get(externalId);
      if (!st) {
        failed.push({
          externalId,
          reason: "Video not returned by YouTube (deleted or unavailable)",
        });
        continue;
      }
      const values = {
        view_count: count(st.viewCount),
        like_count: count(st.likeCount),
        comment_count: count(st.commentCount),
      };
      const present = Object.entries(values).filter(([, v]) => v != null);
      if (!present.length) {
        failed.push({ externalId, reason: "No statistics returned for this video" });
        continue;
      }
      for (const [metric, value] of present)
        snapshots.push({ targetType: "post", externalId, metric, date, value });
      read++;
    }
  }
  return { snapshots, read, failed };
}

export { YT_CATEGORIES };
