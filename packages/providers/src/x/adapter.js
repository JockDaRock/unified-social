import { ProviderError } from "../lib/http.js";
import { readLocal, mimeOf, localStat, readSlice } from "../lib/media.js";
import { createXClient } from "./client.js";
import { X_PRICES, estimatePostCreate, timelineUnit } from "./pricing.js";

/**
 * X adapter.
 *  - Create post: POST /2/tweets {text, reply.in_reply_to_tweet_id, media.media_ids}
 *    https://docs.x.com/x-api/posts/create-post
 *  - Media (chunked v2): POST /2/media/upload/initialize -> /{id}/append (multipart, <=5MB segments)
 *    -> /{id}/finalize -> GET /2/media/upload?command=STATUS  (scope media.write)
 *    https://docs.x.com/x-api/media/quickstart/media-upload-chunked
 *  - Own posts: GET /2/users/{id}/tweets  https://docs.x.com/x-api/users/get-posts
 *  - Mentions:  GET /2/users/{id}/mentions https://docs.x.com/x-api/users/get-mentions
 */
export const X_SEGMENT_BYTES = 5 * 1024 * 1024;
export const X_MAX_MEDIA = 4; // create-post schema: media.media_ids maxItems 4
// Media file sizes (https://docs.x.com/x-api/media/quickstart/media-upload-chunked, checked 2026-10):
// tweet_image 5 MB, tweet_gif 15 MB, tweet_video 512 MB (default tier).
export const X_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const X_MAX_GIF_BYTES = 15 * 1024 * 1024;
export const X_MAX_VIDEO_BYTES = 512 * 1024 * 1024;
const mb = (n) => `${Math.round(n / 1024 / 1024)} MB`;

const ownedReads = (ac) => ac.app?.extra?.ownedReads === "yes";

export function validate(variant) {
  const errors = [];
  const media = variant.media ?? [];
  if (!variant.text?.trim() && media.length === 0) errors.push("X post needs text or media.");
  if (media.length > X_MAX_MEDIA)
    errors.push(`X posts can carry at most ${X_MAX_MEDIA} media items.`);
  for (const m of media) {
    if (!m.path && !m.url) errors.push("Each media item needs a local file or URL.");
    if (!m.size) continue;
    const mime = m.mimeType ?? "";
    const max =
      m.type === "video"
        ? X_MAX_VIDEO_BYTES
        : mime === "image/gif"
          ? X_MAX_GIF_BYTES
          : X_MAX_IMAGE_BYTES;
    if (m.size > max)
      errors.push(
        `X ${m.type === "video" ? "videos" : mime === "image/gif" ? "GIFs" : "images"} can be at most ${mb(max)}${m.name ? ` (${m.name} is ${(m.size / 1024 / 1024).toFixed(1)} MB)` : ""}.`,
      );
  }
  return errors;
}

const categoryOf = (mime) =>
  mime === "image/gif" ? "tweet_gif" : mime.startsWith("video/") ? "tweet_video" : "tweet_image";

async function loadBytes(ac, item) {
  if (item.path) return readLocal(item);
  // Public URL: download it (audited like every external call) so it can be uploaded to X.
  const res = await ac.http.request({
    provider: "media",
    operation: "download",
    url: item.url,
    responseType: "buffer",
  });
  const data = res.data;
  const type = item.mimeType ?? res.headers.get("content-type")?.split(";")[0] ?? mimeOf(item);
  return { data, size: data.length, name: "media", mimeType: type };
}

function localFile(item) {
  const info = localStat(item);
  return {
    ...info,
    slice: (off, len) => readSlice(info.path, off, len),
  };
}

/** Chunked upload; returns the media id once processing succeeded. */
export async function uploadMedia(x, ac, item, { sleep } = {}) {
  const streamed = Boolean(item.path);
  const file = streamed ? localFile(item) : await loadBytes(ac, item);
  const mime = file.mimeType;
  const cost = { op: "media.upload", usd: X_PRICES.mediaUpload };
  const init = await x.call({
    method: "POST",
    path: "/media/upload/initialize",
    operation: "media.initialize",
    json: { media_type: mime, total_bytes: file.size, media_category: categoryOf(mime) },
    cost,
  });
  const id = init.data?.data?.id;
  if (!id)
    throw new ProviderError("X did not return a media id", { provider: "x", kind: "server" });
  for (let seg = 0, off = 0; off < file.size; seg++, off += X_SEGMENT_BYTES) {
    const piece = streamed
      ? file.slice(off, Math.min(X_SEGMENT_BYTES, file.size - off))
      : file.data.subarray(off, off + X_SEGMENT_BYTES);
    const fd = new FormData();
    fd.set("segment_index", String(seg));
    fd.set("media", new Blob([piece], { type: mime }), file.name);
    await x.call({
      method: "POST",
      path: `/media/upload/${id}/append`,
      operation: "media.append",
      body: fd,
    });
  }
  const fin = await x.call({
    method: "POST",
    path: `/media/upload/${id}/finalize`,
    operation: "media.finalize",
  });
  let info = fin.data?.data?.processing_info;
  for (let i = 0; info && info.state !== "succeeded"; i++) {
    if (info.state === "failed")
      throw new ProviderError(`X media processing failed: ${info.error?.message ?? ""}`.trim(), {
        provider: "x",
        kind: "invalid",
      });
    if (i >= 60)
      throw new ProviderError("X media still processing; try again later.", {
        provider: "x",
        kind: "server",
        retryAfterSec: 60,
      });
    await (sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(
      (info.check_after_secs ?? 1) * 1000,
    );
    const st = await x.call({
      path: "/media/upload",
      operation: "media.status",
      query: { command: "STATUS", media_id: id },
    });
    info = st.data?.data?.processing_info;
  }
  x.record({
    op: "media.upload",
    units: 1,
    unitCost: X_PRICES.mediaUpload,
    detail: { unpriced: true, bytes: file.size },
  });
  return id;
}

/**
 * @param {object} ac account context (+ spend)
 * @param {{ text?: string, media?: object[], replyTo?: string }} variant
 */
export async function publish(ac, variant, opts = {}) {
  const errors = validate(variant);
  if (errors.length) throw new ProviderError(errors.join(" "), { provider: "x", kind: "invalid" });
  const x = createXClient(ac);
  const est = estimatePostCreate(variant.text);
  // Check the cap for the post itself before spending anything on uploads.
  ac.spend?.guard({ op: est.op, usd: est.unitCost });
  const mediaIds = [];
  for (const m of variant.media ?? []) mediaIds.push(await uploadMedia(x, ac, m, opts));
  const body = { text: variant.text ?? "" };
  if (variant.replyTo) body.reply = { in_reply_to_tweet_id: String(variant.replyTo) };
  if (mediaIds.length) body.media = { media_ids: mediaIds };
  const res = await x.call({
    method: "POST",
    path: "/tweets",
    operation: "posts.create",
    json: body,
    cost: { op: est.op, usd: est.unitCost },
  });
  x.record({ op: est.op, units: 1, unitCost: est.unitCost });
  const id = res.data?.data?.id;
  const handle = ac.account?.handle;
  return {
    externalId: id,
    url: handle ? `https://x.com/${handle}/status/${id}` : `https://x.com/i/web/status/${id}`,
    scheduledRemote: false,
  };
}

const TWEET_FIELDS =
  "created_at,public_metrics,conversation_id,in_reply_to_user_id,author_id,referenced_tweets";

/** Read a user timeline endpoint with cost guard + record. */
async function readTimeline(x, ac, kind, { sinceId, maxResults }) {
  const unit = timelineUnit(ownedReads(ac));
  const userUnit = X_PRICES.userRead;
  const expand = kind === "mentions";
  // Worst case: every returned post plus (for mentions) one expanded author per post.
  const worst = maxResults * unit + (expand ? maxResults * userUnit : 0);
  const res = await x.call({
    path: `/users/${ac.account.externalId}/${kind}`,
    operation: `users.${kind}`,
    query: {
      max_results: maxResults,
      since_id: sinceId,
      "tweet.fields": TWEET_FIELDS,
      ...(expand ? { expansions: "author_id", "user.fields": "username,name" } : {}),
    },
    cost: { op: `read.${kind}`, usd: worst },
  });
  const posts = res.data?.data ?? [];
  const users = res.data?.includes?.users ?? [];
  x.record({
    op: `read.${kind}`,
    units: posts.length,
    unitCost: unit,
    detail: { ownedReads: ownedReads(ac) },
  });
  // Expanded users are recorded conservatively at User: Read (unverified whether X bills includes).
  if (users.length)
    x.record({
      op: "read.users_expansion",
      units: users.length,
      unitCost: userUnit,
      detail: { conservative: true },
    });
  return { posts, users, meta: res.data?.meta ?? {} };
}

export async function listOwnPosts(ac, { maxResults = 20, sinceId } = {}) {
  const x = createXClient(ac);
  const { posts } = await readTimeline(x, ac, "tweets", { maxResults: clamp(maxResults), sinceId });
  return posts.map((p) => toOwnPost(ac, p));
}

function toOwnPost(ac, p) {
  return {
    externalId: p.id,
    text: p.text,
    createdAt: p.created_at,
    url: `https://x.com/${ac.account.handle}/status/${p.id}`,
    metrics: p.public_metrics ?? null,
    conversationId: p.conversation_id ?? null,
    replyTo: p.referenced_tweets?.find((r) => r.type === "replied_to")?.id ?? null,
  };
}

/**
 * A post from the account's own timeline as an own inbox item: a "post", or an own "reply"
 * (threaded under its conversation) when it answers another post.
 */
export function ownPostItem(ac, p) {
  const isReply = Boolean(p.replyTo);
  return {
    type: isReply ? "reply" : "post",
    externalId: p.externalId,
    parentExternalId: isReply ? p.replyTo : null,
    postExternalId: isReply ? (p.conversationId ?? p.replyTo) : p.externalId,
    author: ac.account?.handle ?? null,
    authorId: ac.account?.externalId ?? null,
    text: p.text ?? "",
    receivedAt: p.createdAt ? new Date(p.createdAt).toISOString() : null,
    permalink: p.url ?? null,
    isOwn: true,
    commentCount: p.metrics?.reply_count ?? null,
    likeCount: p.metrics?.like_count ?? null,
  };
}

/**
 * Inbox items for the X account, both read incrementally with since_id so each sync is billed
 * only for posts it hasn't seen (X bills per post returned):
 *  - its own recent posts (GET /2/users/{id}/tweets) as "post" items (own replies thread under
 *    their conversation). The first sync reads the last `postResults` posts.
 *  - mentions (GET /2/users/{id}/mentions) by other people.
 * Returns the new since_ids for both timelines.
 */
export async function fetchInbox(ac, { maxResults = 20, postResults = 10 } = {}) {
  const x = createXClient(ac);
  const state = ac.account?.syncState ?? {};
  const own = await readTimeline(x, ac, "tweets", {
    maxResults: clamp(state.tweetsSinceId ? maxResults : postResults),
    sinceId: state.tweetsSinceId,
  });
  const ownItems = own.posts.map((p) => ownPostItem(ac, toOwnPost(ac, p)));
  const { posts, users, meta } = await readTimeline(x, ac, "mentions", {
    maxResults: clamp(maxResults),
    sinceId: state.mentionsSinceId,
  });
  const byId = new Map(users.map((u) => [u.id, u]));
  const items = posts
    .filter((p) => p.author_id !== ac.account.externalId)
    .map((p) => ({
      type: "mention",
      externalId: p.id,
      parentExternalId: p.referenced_tweets?.find((r) => r.type === "replied_to")?.id ?? null,
      postExternalId: p.conversation_id ?? null,
      author: byId.get(p.author_id)?.username ?? null,
      authorId: p.author_id ?? null,
      text: p.text,
      receivedAt: p.created_at ? new Date(p.created_at).toISOString() : null,
      permalink: `https://x.com/${byId.get(p.author_id)?.username ?? "i/web"}/status/${p.id}`,
    }));
  const syncState = {};
  if (meta.newest_id) syncState.mentionsSinceId = meta.newest_id;
  if (own.meta.newest_id) syncState.tweetsSinceId = own.meta.newest_id;
  return { items: [...ownItems, ...items], syncState };
}

/** Reply = create a post with reply.in_reply_to_tweet_id. */
export async function reply(ac, item, text) {
  const r = await publish(ac, { text, replyTo: item.externalId });
  return { externalId: r.externalId, url: r.url };
}

/**
 * The account's follower count: GET /2/users/me?user.fields=public_metrics, one User: Read
 * (https://docs.x.com/x-api/users/user-lookup-me). Billed, so the analytics service calls it at
 * most once per account per UTC day.
 */
export async function fetchFollowers(ac) {
  const x = createXClient(ac);
  const res = await x.call({
    path: "/users/me",
    operation: "users.me.public_metrics",
    query: { "user.fields": "public_metrics" },
    cost: { op: "read.user_metrics", usd: X_PRICES.userRead },
  });
  x.record({ op: "read.user_metrics", units: 1, unitCost: X_PRICES.userRead });
  const m = res.data?.data?.public_metrics ?? {};
  return {
    followers: typeof m.followers_count === "number" ? m.followers_count : null,
    following: typeof m.following_count === "number" ? m.following_count : null,
    posts: typeof m.tweet_count === "number" ? m.tweet_count : null,
  };
}

/**
 * Per-post public metrics for recent own posts (likes, reposts, replies, quotes, impressions...)
 * and, when asked, the follower count. Both are billed reads: `posts: false` / `followers: false`
 * skip them (the analytics service does that once they are stored for the current UTC day).
 * X has no history API on this tier, so a backfill reads nothing.
 */
export async function fetchMetrics(
  ac,
  { maxResults = 20, history = false, posts: readPosts = true, followers = false } = {},
) {
  if (history) return { snapshots: [], posts: [] };
  const snapshots = [];
  const day = new Date().toISOString().slice(0, 10);
  let posts = [];
  if (readPosts) {
    posts = await listOwnPosts(ac, { maxResults });
    for (const p of posts) {
      for (const [metric, value] of Object.entries(p.metrics ?? {})) {
        if (typeof value === "number")
          snapshots.push({
            targetType: "post",
            externalId: p.externalId,
            metric,
            date: day,
            value,
          });
      }
    }
  }
  const skipped = [];
  if (followers) {
    let f = {};
    try {
      f = await fetchFollowers(ac);
    } catch (err) {
      // Keep the post metrics when only the follower read fails (spend cap, outage...).
      if (err.kind === "auth") throw err;
      skipped.push({ what: "followers", reason: err.message });
    }
    for (const [metric, value] of Object.entries({
      followers: f.followers,
      following: f.following,
      tweet_count: f.posts,
    }))
      if (typeof value === "number")
        snapshots.push({ targetType: "account", metric, date: day, value });
  }
  return { snapshots, posts, skipped };
}

const clamp = (n) => Math.max(5, Math.min(100, Number(n) || 20)); // max_results is 5..100
