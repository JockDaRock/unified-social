import { createGraph } from "./graph.js";
import { ProviderError } from "../lib/http.js";
import { readLocal, mimeOf } from "../lib/media.js";

/**
 * Facebook Page adapter.
 *  - Posts, links, scheduling: https://developers.facebook.com/docs/pages-api/posts
 *    (scheduled_publish_time must be 10 minutes to 30 days ahead; permalink https://www.facebook.com/{page-post-id})
 *  - Photos (url or multipart file, `caption`, multi-photo via attached_media, `temporary` for scheduled):
 *    https://developers.facebook.com/docs/graph-api/reference/page/photos/
 *  - Comments: https://developers.facebook.com/docs/pages-api/comments-mentions
 *  - Page insights: https://developers.facebook.com/docs/graph-api/reference/insights
 */
export const FB_SCHEDULE_MIN_MS = 10 * 60_000;
export const FB_SCHEDULE_MAX_MS = 30 * 24 * 3600_000;
export const FB_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
// page_impressions*, page_fans and post_impressions* are deprecated; these replace them
// (Graph API changelog, Nov 15 2025 / Jun 15 2026 deprecations).
export const FB_PAGE_METRICS = [
  "page_media_view",
  "page_total_media_view_unique",
  "page_post_engagements",
  "page_follows",
];

const graphFor = (ac) =>
  createGraph({ http: ac.http, appSecret: ac.app.clientSecret, provider: "facebook" });

/** Can this variant use Meta's native scheduling at `at`? */
export function canNativeSchedule(variant, at, now = new Date()) {
  if (!at) return false;
  const delta = new Date(at).getTime() - now.getTime();
  const media = variant.media ?? [];
  const imagesOnly = media.every((m) => m.type === "image");
  return delta >= FB_SCHEDULE_MIN_MS && delta <= FB_SCHEDULE_MAX_MS && imagesOnly;
}

export function validate(variant) {
  const errors = [];
  const media = variant.media ?? [];
  if (!variant.text?.trim() && !variant.link && media.length === 0)
    errors.push("Facebook post needs text, a link or a photo.");
  if (media.some((m) => m.type === "video"))
    errors.push("Facebook video posts are not supported in this version (Video API).");
  if (media.length > 1 && variant.link)
    errors.push("Facebook multi-photo posts cannot also carry a link.");
  for (const m of media)
    if (!m.url && !m.path) errors.push("Each photo needs a URL or a local file path.");
  return errors;
}

function scheduleParams(scheduleAt) {
  return scheduleAt
    ? {
        published: false,
        scheduled_publish_time: Math.floor(new Date(scheduleAt).getTime() / 1000),
      }
    : {};
}

async function uploadPhoto(graph, ac, item, params) {
  const pageId = ac.account.externalId;
  if (item.url) {
    return graph.post(`/${pageId}/photos`, {
      token: ac.tokens.accessToken,
      operation: "page.photos",
      form: { url: item.url, ...params },
    });
  }
  const file = readLocal(item);
  if (file.size > FB_PHOTO_MAX_BYTES)
    throw new ProviderError("Facebook photos cannot exceed 10MB", {
      provider: "facebook",
      kind: "invalid",
    });
  const fd = new FormData();
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== null) fd.set(k, String(v));
  fd.set("source", new Blob([file.data], { type: mimeOf(item) }), file.name);
  return graph.post(`/${pageId}/photos`, {
    token: ac.tokens.accessToken,
    operation: "page.photos.upload",
    body: fd,
  });
}

/**
 * Publish (or natively schedule) a Page post.
 * @param {object} ac account context
 * @param {{ text?: string, link?: string, media?: object[] }} variant
 * @param {{ scheduleAt?: string|Date|null, now?: Date }} [opts] scheduleAt => Meta native scheduling
 */
export async function publish(ac, variant, opts = {}) {
  const errors = validate(variant);
  if (errors.length)
    throw new ProviderError(errors.join(" "), { provider: "facebook", kind: "invalid" });
  const graph = graphFor(ac);
  const pageId = ac.account.externalId;
  const token = ac.tokens.accessToken;
  const media = variant.media ?? [];
  const scheduleAt = opts.scheduleAt ?? null;
  if (scheduleAt && !canNativeSchedule(variant, scheduleAt, opts.now ?? new Date())) {
    throw new ProviderError("Meta native scheduling needs a time 10 minutes to 30 days ahead.", {
      provider: "facebook",
      kind: "invalid",
    });
  }
  const sched = scheduleParams(scheduleAt);
  let postId;

  if (media.length === 0) {
    const r = await graph.post(`/${pageId}/feed`, {
      token,
      operation: "page.feed",
      form: { message: variant.text || undefined, link: variant.link || undefined, ...sched },
    });
    postId = r.id;
  } else if (media.length === 1) {
    const r = await uploadPhoto(graph, ac, media[0], {
      caption: variant.text || undefined,
      ...sched,
    });
    postId = r.post_id ?? r.id;
  } else {
    const ids = [];
    for (const m of media) {
      const r = await uploadPhoto(
        graph,
        ac,
        m,
        scheduleAt ? { published: false, temporary: true } : { published: false },
      );
      ids.push(r.id);
    }
    const form = { message: variant.text || undefined, ...sched };
    ids.forEach((id, i) => (form[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id })));
    if (scheduleAt) form.unpublished_content_type = "SCHEDULED";
    const r = await graph.post(`/${pageId}/feed`, {
      token,
      operation: "page.feed.multi_photo",
      form,
    });
    postId = r.id;
  }
  return {
    externalId: postId,
    url: `https://www.facebook.com/${postId}`,
    scheduledRemote: Boolean(scheduleAt),
  };
}

/** Cancel a natively scheduled post (DELETE /{page-post-id}). */
export async function cancelRemote(ac, externalId) {
  await graphFor(ac).del(`/${externalId}`, {
    token: ac.tokens.accessToken,
    operation: "post.delete",
  });
  return { ok: true };
}

export async function listOwnPosts(ac, { limit = 25 } = {}) {
  const graph = graphFor(ac);
  const data = await graph.get(`/${ac.account.externalId}/feed`, {
    token: ac.tokens.accessToken,
    operation: "page.feed.read",
    query: { fields: "id,message,created_time", limit },
  });
  return (data.data ?? []).map((p) => ({
    externalId: p.id,
    text: p.message ?? "",
    createdAt: p.created_time,
    url: `https://www.facebook.com/${p.id}`,
  }));
}

// Page feed fields read for the inbox. `from` tells Page posts from visitor posts; the
// comments summary gives the comment count without reading every comment.
// https://developers.facebook.com/docs/graph-api/reference/v26.0/page/feed/
const FEED_FIELDS =
  "id,message,created_time,permalink_url,full_picture,from,is_published,comments.limit(0).summary(true)";
// https://developers.facebook.com/docs/graph-api/reference/page/tagged/
const TAGGED_FIELDS = "id,message,created_time,permalink_url,full_picture,from";

const isoOf = (t) => (t ? new Date(t).toISOString() : null);

function postItem(p, pageId, type = "post") {
  // `from` is the Page for its own posts. For other people's posts Meta may omit `from`
  // ("returned only if the user making the request is the same user who created the post"),
  // so a missing `from` means "someone else".
  const own = p.from?.id === pageId;
  return {
    type,
    externalId: p.id,
    parentExternalId: null,
    postExternalId: p.id,
    author: p.from?.name ?? null,
    authorId: p.from?.id ?? null,
    text: p.message ?? "",
    receivedAt: isoOf(p.created_time),
    permalink: p.permalink_url ?? `https://www.facebook.com/${p.id}`,
    isOwn: own,
    commentCount: p.comments?.summary?.total_count ?? null,
    mediaUrl: p.full_picture ?? null,
  };
}

/**
 * Pull the Page's recent feed into normalized inbox items:
 *  - posts by the Page (type "post", own) and posts by visitors (type "post", by others; the
 *    feed includes visitor posts and needs pages_read_engagement + pages_read_user_content),
 *  - comments and replies on those posts (the Page's own replies are kept, marked own, so
 *    threads read in full),
 *  - public posts the Page is tagged in (GET /{page-id}/tagged) as mentions.
 * A failing tagged read (missing permission) is skipped and reported, not fatal.
 */
export async function fetchInbox(ac, { postLimit = 10 } = {}) {
  const graph = graphFor(ac);
  const token = ac.tokens.accessToken;
  const pageId = ac.account.externalId;
  const feed = await graph.get(`/${pageId}/feed`, {
    token,
    operation: "page.feed.read",
    query: { fields: FEED_FIELDS, limit: postLimit },
  });
  const items = [];
  const skipped = [];
  const seen = new Set();
  for (const p of feed.data ?? []) {
    if (p.is_published === false) continue; // scheduled or unpublished drafts
    const post = postItem(p, pageId);
    items.push(post);
    seen.add(p.id);
    if (post.commentCount === 0) continue;
    const data = await graph.get(`/${p.id}/comments`, {
      token,
      operation: "post.comments",
      query: {
        fields: "id,from,message,created_time,comments{id,from,message,created_time}",
        limit: 50,
      },
    });
    for (const c of data.data ?? []) {
      items.push(toItem(c, { type: "comment", postId: p.id, parentId: null, pageId }));
      for (const r of c.comments?.data ?? [])
        items.push(toItem(r, { type: "reply", postId: p.id, parentId: c.id, pageId }));
    }
  }
  try {
    const tagged = await graph.get(`/${pageId}/tagged`, {
      token,
      operation: "page.tagged",
      query: { fields: TAGGED_FIELDS, limit: postLimit },
    });
    for (const p of tagged.data ?? []) {
      if (seen.has(p.id) || p.from?.id === pageId) continue;
      items.push(postItem(p, pageId, "mention"));
    }
  } catch (err) {
    if (err.kind !== "permission" && err.kind !== "invalid") throw err;
    skipped.push({ what: "tagged", reason: err.message });
  }
  return { items, skipped };
}

function toItem(c, { type, postId, parentId, pageId }) {
  return {
    type,
    externalId: c.id,
    parentExternalId: parentId,
    postExternalId: postId,
    author: c.from?.name ?? null,
    authorId: c.from?.id ?? null,
    text: c.message ?? "",
    receivedAt: isoOf(c.created_time),
    permalink: `https://www.facebook.com/${c.id}`,
    isOwn: Boolean(pageId) && c.from?.id === pageId,
  };
}

/**
 * Reply as the Page: POST /{object-id}/comments {message}. The object is the comment, or the post
 * itself for a visitor post or a post the Page is tagged in (pages_manage_engagement).
 */
export async function reply(ac, item, text) {
  const r = await graphFor(ac).post(`/${item.externalId}/comments`, {
    token: ac.tokens.accessToken,
    operation: "comment.reply",
    form: { message: text },
  });
  return { externalId: r.id };
}

/**
 * Daily Page insights. Metrics Meta rejects (error 100, e.g. after a deprecation) are retried one
 * by one and skipped, so one bad metric does not lose the rest.
 */
// Page insights are daily series (page_follows included), so a backfill uses the same call with a
// longer since/until range (at most 93 days per request).
export async function fetchMetrics(ac, { since, until }) {
  const graph = graphFor(ac);
  const q = (metric) => ({
    token: ac.tokens.accessToken,
    operation: "page.insights",
    query: { metric, period: "day", since: toUnix(since), until: toUnix(until) },
  });
  let series = [];
  const skipped = [];
  try {
    series =
      (await graph.get(`/${ac.account.externalId}/insights`, q(FB_PAGE_METRICS.join(",")))).data ??
      [];
  } catch (err) {
    if (err.kind !== "invalid") throw err;
    for (const m of FB_PAGE_METRICS) {
      try {
        series.push(...((await graph.get(`/${ac.account.externalId}/insights`, q(m))).data ?? []));
      } catch (e) {
        if (e.kind !== "invalid") throw e;
        skipped.push(m);
      }
    }
  }
  const snapshots = [];
  for (const s of series) {
    for (const v of s.values ?? []) {
      if (typeof v.value !== "number") continue;
      snapshots.push({
        targetType: "account",
        metric: s.name,
        date: dayOf(v.end_time),
        value: v.value,
      });
    }
  }
  return { snapshots, skipped };
}

/**
 * Per-post lifetime insights for the Page's own published posts (Pages API post insights:
 * https://developers.facebook.com/docs/graph-api/reference/insights, "Page Post" metrics).
 * post_impressions* are deprecated above v25; post_media_view replaced them. Needs read_insights +
 * pages_read_engagement and a Page token from someone with the ANALYZE task.
 */
export const FB_POST_METRICS = [
  "post_media_view",
  "post_total_media_view_unique",
  "post_clicks",
  "post_reactions_by_type_total",
];
// Public counts on the post object (one cheap read): reactions, comments and shares.
const FB_POST_COUNT_FIELDS =
  "shares,comments.limit(0).summary(true),reactions.limit(0).summary(true)";

/**
 * The page post id ({page-id}_{post-id}) for a stored publication id. Single-photo posts made
 * through /{page}/photos (natively scheduled ones in particular) store the photo id; the photo's
 * page_story_id is its feed post. When that read fails, fall back to {page-id}_{id}.
 */
export async function resolvePagePostId(ac, externalId, graph = graphFor(ac)) {
  const id = String(externalId);
  if (id.includes("_")) return id;
  try {
    const r = await graph.get(`/${id}`, {
      token: ac.tokens.accessToken,
      operation: "photo.page_story_id",
      query: { fields: "page_story_id" },
    });
    if (r?.page_story_id) return String(r.page_story_id);
  } catch (err) {
    if (err.kind === "rate_limit" || err.kind === "auth") throw err;
  }
  return `${ac.account.externalId}_${id}`;
}

const sumValues = (v) =>
  typeof v === "number"
    ? v
    : v && typeof v === "object"
      ? Object.values(v).reduce((n, x) => n + (typeof x === "number" ? x : 0), 0)
      : null;

/**
 * Lifetime metrics for each of the given published posts, as post-level snapshots dated today
 * (UTC) and keyed by the stored id, so they attach to the publication like X and LinkedIn.
 * Stores post_media_view (views), post_total_media_view_unique, post_clicks, reactions,
 * comments, shares and post_engagements (reactions + comments + shares).
 * One failing post is noted in `failed` and never stops the others; a rate limit stops the loop
 * and the remaining posts are noted as skipped (the next daily sync reads them again).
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
  for (let i = 0; i < posts.length; i++) {
    const externalId = String(posts[i].externalId);
    if (i > 0 && sleep && gapMs) await sleep(gapMs);
    try {
      const postId = await resolvePagePostId(ac, externalId, graph);
      const values = {};
      const insights = async (metric) =>
        (
          await graph.get(`/${postId}/insights`, {
            token,
            operation: "post.insights",
            query: { metric, period: "lifetime" },
          })
        ).data ?? [];
      let series = [];
      const notes = [];
      try {
        series = await insights(FB_POST_METRICS.join(","));
      } catch (err) {
        if (err.kind !== "invalid") throw err;
        // A rejected metric (deprecation, post type) fails the whole request: retry one by one.
        for (const m of FB_POST_METRICS) {
          try {
            series.push(...(await insights(m)));
          } catch (e) {
            if (e.kind !== "invalid") throw e;
            notes.push(m);
          }
        }
      }
      for (const s of series) {
        const v = sumValues(s.values?.[0]?.value);
        if (v == null) continue;
        values[s.name === "post_reactions_by_type_total" ? "reactions" : s.name] = v;
      }
      try {
        const c = await graph.get(`/${postId}`, {
          token,
          operation: "post.counts",
          query: { fields: FB_POST_COUNT_FIELDS },
        });
        const reactions = c?.reactions?.summary?.total_count;
        if (typeof reactions === "number") values.reactions = reactions;
        const comments = c?.comments?.summary?.total_count;
        if (typeof comments === "number") values.comments = comments;
        values.shares = typeof c?.shares?.count === "number" ? c.shares.count : 0;
      } catch (err) {
        if (err.kind === "rate_limit" || err.kind === "auth") throw err;
        notes.push("counts");
      }
      const parts = ["reactions", "comments", "shares"].filter((k) => values[k] != null);
      if (parts.length) values.post_engagements = parts.reduce((n, k) => n + values[k], 0);
      if (!Object.keys(values).length) {
        failed.push({ externalId, postId, reason: `No insights returned (${notes.join(", ")})` });
        continue;
      }
      for (const [metric, value] of Object.entries(values))
        snapshots.push({ targetType: "post", externalId, metric, date, value });
      read++;
      if (notes.length)
        failed.push({ externalId, postId, partial: true, reason: `Skipped ${notes.join(", ")}` });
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
      failed.push({ externalId, reason: err.message, kind: err.kind ?? null });
    }
  }
  return { snapshots, read, failed };
}

const toUnix = (d) => Math.floor(new Date(d).getTime() / 1000);
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
