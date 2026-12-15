import { createGraph, GRAPH_VERSION, IG_GRAPH_BASE } from "./graph.js";
import { ProviderError } from "../lib/http.js";
import { readLocal } from "../lib/media.js";

/**
 * Instagram (professional account linked to a Page) adapter via the Instagram API with Facebook Login.
 *  - Content publishing (containers, carousels of up to 20 items, reels, resumable upload,
 *    status_code polling, media_publish, 24h container expiry, publishing limit, alt_text on images,
 *    and "Access Tokens: Facebook Page access token" for the Facebook Login flavour):
 *    https://developers.facebook.com/docs/instagram-platform/content-publishing
 *  - content_publishing_limit: https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit
 *  - Comments/replies: https://developers.facebook.com/docs/instagram-platform/comment-moderation (Page token, GET /{media}/comments, POST /{comment}/replies)
 *  - Insights: https://developers.facebook.com/docs/instagram-platform/insights
 *
 * image_url must be on a public server and JPEG. Uploaded images (media store) are handed to
 * Instagram through the server's public media links (services/public-media.js): the publisher
 * swaps { mediaId } for a short-lived signed https URL right before the container is created, and
 * converts PNG to JPEG. That needs a publicly hosted installation (internet mode). Videos (reels)
 * can be a public video_url (including a public media link) or, for Facebook Login accounts, a
 * local file via the resumable upload (rupload.facebook.com).
 * Image and reel specs: https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media
 */
export const IG_CAROUSEL_MAX = 20; // "Carousels are limited to 20 images, videos, or a mix of the two."
// IG User Media reference: caption "Maximum 2200 characters, 30 hashtags, and 20 @ tags."
// https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media
export const IG_CAPTION_MAX = 2200;
export const IG_HASHTAGS_MAX = 30;
export const IG_MENTIONS_MAX = 20;
export const IG_POLL_MAX = 5; // docs: query status once per minute for no more than 5 minutes
export const IG_POLL_MS = 60_000;
export const IG_DAILY_METRICS_TOTAL = [
  "views",
  "accounts_engaged",
  "total_interactions",
  "likes",
  "comments",
  "shares",
  "saves",
];

/**
 * Accounts connected with the Instagram Login connector use graph.instagram.com and their own
 * Instagram User token; the endpoints and fields below are the same for both login types.
 */
export const LOCAL_VIDEO_IG_LOGIN =
  "Instagram Login accounts can't upload a video file directly; Instagram has to download it from a public web address. Options: (1) turn on internet mode with your public https address (Network access) so the upload is shared through a temporary link when the post publishes; (2) upload the video somewhere public yourself and put its public https URL (MP4/MOV) on the post instead of the upload; or (3) connect this account with the Facebook Login connector, which can upload video files.";

/** Shown when uploaded media would need a public link but this installation isn't public. */
export const IG_PUBLIC_HOSTING_REQUIRED =
  "Instagram downloads each image from a public web address, and this Unified Social isn't publicly hosted (internet mode is off or not ready), so it can't share uploaded files with Instagram. Options: (1) turn on internet mode with your public https address (Network access) so uploads are shared through a temporary link when the post publishes; or (2) upload the image somewhere public yourself and put its public https URL on the post instead of the upload (JPEG, up to 8 MB).";
/** Instagram accepts JPEG only; PNG uploads are converted automatically. */
export const IG_IMAGE_FORMAT =
  "Instagram only accepts JPEG images (PNG is converted automatically). Convert GIF and WebP images to JPEG first.";
export const IG_IMAGE_LOCAL_PATH =
  "Instagram can't use an image from a file path. Options: (1) upload it to Unified Social (the file picker, upload_media or POST /v1/media); with internet mode on it is shared with Instagram through a temporary public link; or (2) upload the image somewhere public yourself and put its public https URL on the post (JPEG, up to 8 MB).";
export const IG_IMAGE_MAX_BYTES = 8 * 1024 * 1024; // "File size: 8 MB maximum."
export const IG_REEL_MAX_BYTES = 300 * 1024 * 1024; // Reels: "File size: 300MB maximum"
export const IG_REEL_MIN_MS = 3_000; // "Duration: 15 mins maximum, 3 seconds minimum"
export const IG_REEL_MAX_MS = 15 * 60_000;

export const usesInstagramLogin = (ac) =>
  (ac.connector?.id ?? ac.account?.connector) === "instagram_login";

const graphFor = (ac) =>
  usesInstagramLogin(ac)
    ? createGraph({
        http: ac.http,
        appSecret: ac.app?.clientSecret,
        provider: "instagram",
        base: IG_GRAPH_BASE,
        proof: false,
      })
    : createGraph({ http: ac.http, appSecret: ac.app.clientSecret, provider: "instagram" });

/**
 * @param {object} variant
 * @param {{ publicMedia?: boolean, connector?: string }} [ctx] publicMedia: can uploaded media get
 *   a public link right now (undefined = unknown, e.g. inside publish() after links were minted);
 *   connector: the account's connector (instagram_login can't use the resumable upload).
 */
export function validate(variant, ctx = {}) {
  const errors = [];
  const media = variant.media ?? [];
  if (media.length === 0) errors.push("Instagram posts need at least one image or video.");
  const caption = variant.text ?? "";
  if ([...caption].length > IG_CAPTION_MAX)
    errors.push(`Instagram captions allow at most ${IG_CAPTION_MAX} characters.`);
  if ((caption.match(/#[\p{L}\p{N}_]+/gu) ?? []).length > IG_HASHTAGS_MAX)
    errors.push(`Instagram captions allow at most ${IG_HASHTAGS_MAX} hashtags.`);
  if ((caption.match(/@[\w.]+/g) ?? []).length > IG_MENTIONS_MAX)
    errors.push(`Instagram captions allow at most ${IG_MENTIONS_MAX} @ tags.`);
  if (media.length > IG_CAROUSEL_MAX)
    errors.push(`Instagram carousels allow at most ${IG_CAROUSEL_MAX} items.`);
  for (const m of media) {
    if (m.type === "image" && !m.url) {
      if (!m.mediaId) errors.push(IG_IMAGE_LOCAL_PATH);
      else if (ctx.publicMedia === false) errors.push(IG_PUBLIC_HOSTING_REQUIRED);
      if (m.mediaId && m.mimeType && !["image/jpeg", "image/png"].includes(m.mimeType))
        errors.push(IG_IMAGE_FORMAT);
      if (m.mediaId && m.mimeType === "image/jpeg" && m.size > IG_IMAGE_MAX_BYTES)
        errors.push("Instagram images can be at most 8 MB.");
    }
    if (m.type === "video" && !m.url) {
      if (!m.path && !m.mediaId) errors.push("Instagram videos need a public URL or a local file.");
      if (ctx.connector === "instagram_login" && !(m.mediaId && ctx.publicMedia))
        errors.push(LOCAL_VIDEO_IG_LOGIN);
      if (m.size > IG_REEL_MAX_BYTES) errors.push("Instagram videos can be at most 300 MB.");
      if (media.length === 1 && m.durationMs != null) {
        if (m.durationMs < IG_REEL_MIN_MS)
          errors.push("Instagram reels must be at least 3 seconds.");
        if (m.durationMs > IG_REEL_MAX_MS)
          errors.push("Instagram reels can be at most 15 minutes.");
      }
    }
  }
  return [...new Set(errors)];
}

/** Throws kind=quota when the 24h publishing quota is used up. */
export async function checkPublishingLimit(ac) {
  const data = await graphFor(ac).get(`/${ac.account.externalId}/content_publishing_limit`, {
    token: ac.tokens.accessToken,
    operation: "ig.content_publishing_limit",
    query: { fields: "quota_usage,config" },
  });
  const row = data.data?.[0] ?? {};
  const usage = Number(row.quota_usage ?? 0);
  const total = Number(row.config?.quota_total ?? 0);
  if (total && usage >= total) {
    throw new ProviderError(
      `Instagram publishing limit reached (${usage}/${total} in the last 24h).`,
      { provider: "instagram", kind: "quota" },
    );
  }
  return { usage, total, durationSec: row.config?.quota_duration ?? null };
}

async function createContainer(graph, ac, params, operation = "ig.media.create") {
  const r = await graph.post(`/${ac.account.externalId}/media`, {
    token: ac.tokens.accessToken,
    operation,
    form: params,
  });
  return r.id;
}

/** Upload a local video to a resumable container: POST rupload.facebook.com/ig-api-upload/{ver}/{container}. */
async function resumableUpload(ac, containerId, item) {
  const file = readLocal(item);
  try {
    await ac.http.request({
      provider: "instagram",
      operation: "ig.rupload",
      method: "POST",
      url: `https://rupload.facebook.com/ig-api-upload/${GRAPH_VERSION}/${containerId}`,
      headers: {
        authorization: `OAuth ${ac.tokens.accessToken}`,
        offset: "0",
        file_size: String(file.size),
      },
      body: file.data,
    });
  } catch (err) {
    // The resumable upload is only for apps on Facebook Login for Business; plain Facebook Login
    // gets a 400 here. A 4xx (other than a rate limit) means "give Instagram a public link
    // instead": the publisher retries the whole post once with video_url.
    if (err instanceof ProviderError && err.status >= 400 && err.status < 500 && err.status !== 429)
      err.fallback = "public_link";
    throw err;
  }
}

/** Poll status_code until FINISHED (or fail on ERROR/EXPIRED/timeout). */
export async function waitForContainer(
  ac,
  id,
  { sleep, pollMs = IG_POLL_MS, maxPolls = IG_POLL_MAX } = {},
) {
  const graph = graphFor(ac);
  for (let i = 0; i < maxPolls; i++) {
    const s = await graph.get(`/${id}`, {
      token: ac.tokens.accessToken,
      operation: "ig.container.status",
      query: { fields: "status_code,status" },
    });
    if (s.status_code === "FINISHED" || s.status_code === "PUBLISHED") return s.status_code;
    if (s.status_code === "ERROR" || s.status_code === "EXPIRED") {
      throw new ProviderError(`Instagram container ${s.status_code}: ${s.status ?? ""}`.trim(), {
        provider: "instagram",
        kind: "invalid",
      });
    }
    if (i < maxPolls - 1) await (sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(pollMs);
  }
  throw new ProviderError("Instagram media is still processing after 5 minutes; try again later.", {
    provider: "instagram",
    kind: "server",
    retryAfterSec: 60,
  });
}

async function childOrSingle(graph, ac, m, { caption, carouselItem, reelForVideo }) {
  const p = {};
  if (caption) p.caption = caption;
  if (carouselItem) p.is_carousel_item = true;
  if (m.type === "image") {
    if (!m.url)
      throw new ProviderError(m.mediaId ? IG_PUBLIC_HOSTING_REQUIRED : IG_IMAGE_LOCAL_PATH, {
        provider: "instagram",
        kind: "invalid",
      });
    p.image_url = m.url;
    if (m.altText) p.alt_text = m.altText;
    return createContainer(graph, ac, p);
  }
  p.media_type = carouselItem ? "VIDEO" : reelForVideo ? "REELS" : "VIDEO";
  if (m.url) {
    p.video_url = m.url;
    return createContainer(graph, ac, p);
  }
  if (usesInstagramLogin(ac))
    // "Only for apps that have implemented Facebook Login for Business" (content-publishing page).
    throw new ProviderError(LOCAL_VIDEO_IG_LOGIN, { provider: "instagram", kind: "invalid" });
  p.upload_type = "resumable";
  const id = await createContainer(graph, ac, p, "ig.media.create_resumable");
  await resumableUpload(ac, id, m);
  return id;
}

/**
 * Publish now: image, carousel (2..20 items) or reel. Instagram has no API scheduling, so scheduled
 * posts are published by the local job runner at the scheduled time.
 * @param {object} ac
 * @param {{ text?: string, media: object[] }} variant
 * @param {{ sleep?: (ms:number)=>Promise<void>, pollMs?: number }} [opts]
 */
export async function publish(ac, variant, opts = {}) {
  const errors = validate(variant);
  if (usesInstagramLogin(ac) && (variant.media ?? []).some((m) => m.type === "video" && !m.url))
    errors.push(LOCAL_VIDEO_IG_LOGIN);
  if (errors.length)
    throw new ProviderError(errors.join(" "), { provider: "instagram", kind: "invalid" });
  await checkPublishingLimit(ac);
  const graph = graphFor(ac);
  const media = variant.media;
  const caption = variant.text || undefined;
  let creationId;
  if (media.length === 1) {
    creationId = await childOrSingle(graph, ac, media[0], { caption, reelForVideo: true });
    await waitForContainer(ac, creationId, opts);
  } else {
    const children = [];
    for (const m of media) {
      const id = await childOrSingle(graph, ac, m, { carouselItem: true });
      await waitForContainer(ac, id, opts);
      children.push(id);
    }
    creationId = await createContainer(
      graph,
      ac,
      { media_type: "CAROUSEL", children: children.join(","), caption },
      "ig.media.create_carousel",
    );
    await waitForContainer(ac, creationId, opts);
  }
  const pub = await graph.post(`/${ac.account.externalId}/media_publish`, {
    token: ac.tokens.accessToken,
    operation: "ig.media_publish",
    form: { creation_id: creationId },
  });
  let url;
  try {
    url =
      (
        await graph.get(`/${pub.id}`, {
          token: ac.tokens.accessToken,
          operation: "ig.media.permalink",
          query: { fields: "permalink" },
        })
      ).permalink ?? null;
  } catch {
    url = null; // the post is live; a missing permalink is not a failure
  }
  return { externalId: pub.id, url, scheduledRemote: false, containerId: creationId };
}

// IG Media fields: https://developers.facebook.com/docs/instagram-platform/reference/instagram-media
const MEDIA_FIELDS =
  "id,caption,timestamp,permalink,comments_count,like_count,media_type,media_url,thumbnail_url";

export async function listOwnPosts(ac, { limit = 25 } = {}) {
  const data = await graphFor(ac).get(`/${ac.account.externalId}/media`, {
    token: ac.tokens.accessToken,
    operation: "ig.media.list",
    query: { fields: MEDIA_FIELDS, limit },
  });
  return (data.data ?? []).map((m) => ({
    externalId: m.id,
    text: m.caption ?? "",
    createdAt: m.timestamp,
    url: m.permalink ?? null,
    commentsCount: m.comments_count ?? null,
    likeCount: m.like_count ?? null,
    mediaType: m.media_type ?? null,
    // Videos and reels have a thumbnail_url; media_url is the video file itself.
    mediaUrl: (m.media_type === "VIDEO" ? m.thumbnail_url : m.media_url) ?? m.thumbnail_url ?? null,
  }));
}

/**
 * Recent own media as "post" items plus the comments and replies on them. The account's own
 * comments are kept (marked own, so they never count as needing a reply) so threads read in full.
 */
export async function fetchInbox(ac, { postLimit = 10 } = {}) {
  const graph = graphFor(ac);
  const token = ac.tokens.accessToken;
  const own = (ac.account.handle ?? "").replace(/^@/, "").toLowerCase();
  const posts = await listOwnPosts(ac, { limit: postLimit });
  const items = [];
  for (const post of posts) {
    items.push({
      type: "post",
      externalId: post.externalId,
      parentExternalId: null,
      postExternalId: post.externalId,
      author: ac.account.handle ?? null,
      authorId: ac.account.externalId ?? null,
      text: post.text,
      receivedAt: post.createdAt ? new Date(post.createdAt).toISOString() : null,
      permalink: post.url,
      isOwn: true,
      commentCount: post.commentsCount,
      likeCount: post.likeCount,
      mediaUrl: post.mediaUrl,
    });
    if (post.commentsCount === 0) continue;
    const data = await graph.get(`/${post.externalId}/comments`, {
      token,
      operation: "ig.media.comments",
      query: {
        fields: "id,text,username,timestamp,replies{id,text,username,timestamp}",
        limit: 50,
      },
    });
    const mine = (c) => Boolean(own) && (c.username ?? "").toLowerCase() === own;
    for (const c of data.data ?? []) {
      items.push(toItem(c, "comment", post, null, mine(c)));
      for (const r of c.replies?.data ?? []) items.push(toItem(r, "reply", post, c.id, mine(r)));
    }
  }
  return { items };
}

const toItem = (c, type, post, parentId, isOwn = false) => ({
  type,
  externalId: c.id,
  parentExternalId: parentId,
  postExternalId: post.externalId,
  author: c.username ?? null,
  authorId: null,
  text: c.text ?? "",
  receivedAt: c.timestamp ? new Date(c.timestamp).toISOString() : null,
  permalink: post.url,
  isOwn,
});

/** Reply to a comment: POST /{ig-comment-id}/replies {message}. Replies to replies go to the top comment. */
export async function reply(ac, item, text) {
  const target =
    item.type === "reply" && item.parentExternalId ? item.parentExternalId : item.externalId;
  const r = await graphFor(ac).post(`/${target}/replies`, {
    token: ac.tokens.accessToken,
    operation: "ig.comment.reply",
    form: { message: text },
  });
  return { externalId: r.id };
}

/**
 * Account insights for one day window. reach is time_series; the others are total_value metrics.
 * Data can lag up to 48h.
 */
export async function fetchMetrics(ac, { since, until, history = false }) {
  const graph = graphFor(ac);
  const base = { period: "day", since: toUnix(since), until: toUnix(until) };
  const snapshots = [];
  const skipped = [];
  const day = new Date(since).toISOString().slice(0, 10);
  try {
    const r = await graph.get(`/${ac.account.externalId}/insights`, {
      token: ac.tokens.accessToken,
      operation: "ig.insights.reach",
      query: { ...base, metric: "reach" },
    });
    for (const s of r.data ?? [])
      for (const v of s.values ?? [])
        snapshots.push({
          targetType: "account",
          metric: s.name,
          date: new Date(v.end_time).toISOString().slice(0, 10),
          value: v.value,
        });
  } catch (err) {
    if (err.kind !== "invalid") throw err;
    skipped.push("reach");
  }
  try {
    const r = await graph.get(`/${ac.account.externalId}/insights`, {
      token: ac.tokens.accessToken,
      operation: "ig.insights.total_value",
      query: { ...base, metric: IG_DAILY_METRICS_TOTAL.join(","), metric_type: "total_value" },
    });
    for (const s of r.data ?? [])
      if (typeof s.total_value?.value === "number")
        snapshots.push({
          targetType: "account",
          metric: s.name,
          date: day,
          value: s.total_value.value,
        });
  } catch (err) {
    if (err.kind !== "invalid") throw err;
    skipped.push(...IG_DAILY_METRICS_TOTAL);
  }
  // Follower count is a point-in-time field on the IG user (not an insight), so it is read only
  // on the live sync, never during a history backfill.
  // https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user
  if (!history) {
    try {
      const me = await graph.get(`/${ac.account.externalId}`, {
        token: ac.tokens.accessToken,
        operation: "ig.user.followers",
        query: { fields: "followers_count,media_count" },
      });
      const today = new Date(until ?? Date.now()).toISOString().slice(0, 10);
      if (typeof me?.followers_count === "number")
        snapshots.push({
          targetType: "account",
          metric: "followers",
          date: today,
          value: me.followers_count,
        });
      if (typeof me?.media_count === "number")
        snapshots.push({
          targetType: "account",
          metric: "media_count",
          date: today,
          value: me.media_count,
        });
    } catch (err) {
      // A failed follower read never loses the insights above.
      if (err.kind === "auth") throw err;
      skipped.push("followers_count");
    }
  }
  return { snapshots, skipped };
}

/**
 * Per-media lifetime insights (IG Media insights:
 * https://developers.facebook.com/docs/instagram-platform/reference/instagram-media/insights).
 * views replaced impressions for media created after July 2, 2024. All of these are available for
 * FEED posts (images and carousel albums; insights exist on the album, not its children) and REELS.
 */
export const IG_MEDIA_METRICS = [
  "views",
  "reach",
  "total_interactions",
  "likes",
  "comments",
  "shares",
  "saved",
];
const IG_MEDIA_CORE = ["views", "total_interactions"];
// "Media posted before business account conversion" (IG error 100, subcode 2108006).
const IG_PRE_PROFESSIONAL = 2108006;

const insightValue = (s) =>
  typeof s?.total_value?.value === "number"
    ? s.total_value.value
    : typeof s?.values?.[0]?.value === "number"
      ? s.values[0].value
      : null;

/**
 * Lifetime insights for each given published media, as post-level snapshots dated today (UTC)
 * keyed by the media id. A metric the media type rejects is retried with the core metrics
 * (views, total_interactions), then one by one. One failing media is noted in `failed` and never
 * stops the others; a rate limit stops the loop (the next daily sync reads the rest).
 * @param {object} ac account context
 * @param {{ externalId: string }[]} posts
 * @param {{ sleep?: (ms: number) => Promise<void>, gapMs?: number, now?: Date }} [opts]
 */
export async function fetchPostMetrics(ac, posts, { sleep, gapMs = 200, now = new Date() } = {}) {
  const graph = graphFor(ac);
  const token = ac.tokens.accessToken;
  const date = now.toISOString().slice(0, 10);
  const snapshots = [];
  const failed = [];
  let read = 0;
  const insights = async (id, metrics) =>
    (
      await graph.get(`/${id}/insights`, {
        token,
        operation: "ig.media.insights",
        query: { metric: metrics.join(",") },
      })
    ).data ?? [];
  for (let i = 0; i < posts.length; i++) {
    const externalId = String(posts[i].externalId);
    if (i > 0 && sleep && gapMs) await sleep(gapMs);
    try {
      let series;
      let partial = false;
      try {
        series = await insights(externalId, IG_MEDIA_METRICS);
      } catch (err) {
        if (err.kind !== "invalid" || err.subcode === IG_PRE_PROFESSIONAL) throw err;
        partial = true;
        try {
          series = await insights(externalId, IG_MEDIA_CORE);
        } catch (e) {
          if (e.kind !== "invalid" || e.subcode === IG_PRE_PROFESSIONAL) throw e;
          series = [];
          for (const m of IG_MEDIA_CORE) {
            try {
              series.push(...(await insights(externalId, [m])));
            } catch (e2) {
              if (e2.kind !== "invalid") throw e2;
            }
          }
        }
      }
      const rows = [];
      for (const s of series) {
        const v = insightValue(s);
        if (v != null)
          rows.push({ targetType: "post", externalId, metric: s.name, date, value: v });
      }
      if (!rows.length) {
        failed.push({ externalId, reason: "No insights returned for this media" });
        continue;
      }
      snapshots.push(...rows);
      read++;
      if (partial)
        failed.push({ externalId, partial: true, reason: "Only some metrics were available" });
    } catch (err) {
      if (err.kind === "rate_limit") {
        failed.push(
          ...posts.slice(i).map((p) => ({
            externalId: String(p.externalId),
            reason: `Not read: ${err.message}`,
          })),
        );
        break;
      }
      failed.push({
        externalId,
        reason:
          err.subcode === IG_PRE_PROFESSIONAL
            ? "Posted before the account became a professional account; Instagram has no insights for it"
            : err.message,
        kind: err.kind ?? null,
      });
    }
  }
  return { snapshots, read, failed };
}

const toUnix = (d) => Math.floor(new Date(d).getTime() / 1000);
