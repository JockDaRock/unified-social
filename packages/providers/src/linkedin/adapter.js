import { ProviderError } from "../lib/http.js";
import { mimeOf, readLocal } from "../lib/media.js";
import { CMA_HINT, createLinkedInClient, encKey, list, raw, splitScopes } from "./client.js";
import { commentMessage, toLittleTextWithMentions } from "./mentions.js";

export { parsePageRef, lookupOrganization } from "./mentions.js";

/**
 * LinkedIn adapter (profiles and Pages). Checked 2026-10-23 against:
 *  - Posts API (POST /rest/posts, 201 + x-restli-id, author finder needs r_organization_social
 *    for Pages and the closed r_member_social for members, no URL scraping for articles):
 *    https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api
 *  - Little text format (escape | { } @ [ ] ( ) < > # \ * _ ~, hashtags {hashtag|\#|tag}):
 *    https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format
 *  - Images API (initializeUpload -> PUT uploadUrl; JPG, GIF, PNG under 36,152,320 pixels):
 *    https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api
 *  - MultiImage (2 to 20 images): .../community-management/shares/multiimage-post-api
 *  - Videos API (initializeUpload -> PUT each part -> finalizeUpload with ETags; MP4, 3 s to
 *    30 min, up to 5 GB): .../community-management/shares/videos-api
 *  - Comments API (socialActions/{urn}/comments; nested replies use parentComment; a comment's
 *    key is urn:li:comment:({object},{id})): .../community-management/shares/comments-api
 *  - Organization notifications (pull, 60 days; COMMENT, SHARE_MENTION):
 *    .../community-management/organizations/organization-social-action-notifications
 *  - Page share and follower statistics, follower count (networkSizes):
 *    .../organizations/share-statistics, .../organizations/follower-statistics,
 *    .../organizations/organization-lookup-api
 *  - Member post and follower analytics: .../members/post-statistics, .../members/follower-statistics
 */
const PROVIDER = "linkedin";
/** UNVERIFIED: LinkedIn's posting docs don't state the commentary limit; 3,000 is the app's. */
export const LI_MAX_CHARS = 3000;
export const LI_MAX_IMAGES = 20; // MultiImage: 2 to 20
export const LI_IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif"];
export const LI_MAX_VIDEO_BYTES = 5 * 1024 ** 3;
// Images/Videos API (learn.microsoft.com/linkedin/marketing/community-management/shares, 2026-09):
// images under 36,152,320 pixels (JPG/GIF/PNG); feed videos MP4, 75 KB to 500 MB.
export const LI_MAX_IMAGE_PIXELS = 36_152_320;
export const LI_VIDEO_MIN_BYTES = 75 * 1024;
export const LI_VIDEO_MAX_BYTES = 500 * 1024 * 1024;
const DAY = 86400_000;

export const POST_URL = (urn) => `https://www.linkedin.com/feed/update/${urn}/`;

const fail = (message, kind = "invalid", extra = {}) =>
  new ProviderError(message, { provider: PROVIDER, kind, ...extra });

export const kindOf = (ac) =>
  ac.account?.meta?.kind ??
  (String(ac.account?.externalId ?? "").includes(":organization:") ? "organization" : "person");
const authorOf = (ac) => ac.account?.meta?.urn ?? ac.account?.externalId;
const grantedOf = (ac) =>
  ac.account?.meta?.grantedScopes?.length
    ? ac.account.meta.grantedScopes
    : splitScopes(ac.account?.scopes);
const can = (ac, cap) => (ac.account?.capabilities ?? []).includes(cap);

// ---- little text -------------------------------------------------------------------------

const RESERVED = /[|{}@[\]()<>#\\*_~]/g;
const esc = (s) => s.replace(RESERVED, (c) => `\\${c}`);

/** Plain text -> LinkedIn little text: reserved characters escaped, #hashtags kept as hashtags. */
export function toLittleText(text) {
  const s = String(text ?? "");
  let out = "";
  let last = 0;
  for (const m of s.matchAll(/(^|[^\p{L}\p{N}_&/])#([\p{L}\p{N}_]+)/gu)) {
    const start = m.index + m[1].length;
    out += esc(s.slice(last, start)) + `{hashtag|\\#|${esc(m[2])}}`;
    last = start + 1 + m[2].length;
  }
  return out + esc(s.slice(last));
}

/** Little text -> plain text for the Inbox (hashtags, mentions and escapes resolved). */
export function fromLittleText(text) {
  return String(text ?? "")
    .replace(/\{hashtag\|\\?#\|((?:\\.|[^}])*)\}/g, (_, t) => `#${t}`)
    .replace(/@\[((?:\\.|[^\]])*)\]\(urn:li:[^)]+\)/g, (_, n) => n)
    .replace(/\\(.)/g, "$1");
}

// ---- validate / publish ------------------------------------------------------------------

const firstUrl = (t) => /https?:\/\/[^\s<>"]+/.exec(String(t ?? ""))?.[0]?.replace(/[).,!?]+$/, "");

export function validate(variant) {
  const errors = [];
  const media = variant.media ?? [];
  const text = String(variant.text ?? "");
  if (!text.trim() && media.length === 0 && !variant.link)
    errors.push("LinkedIn post needs text, a link or media.");
  if ([...text].length > LI_MAX_CHARS)
    errors.push(`LinkedIn posts are limited to ${LI_MAX_CHARS} characters here.`);
  const videos = media.filter((m) => m.type === "video");
  const images = media.filter((m) => m.type !== "video");
  if (videos.length > 1 || (videos.length && images.length))
    errors.push("A LinkedIn post carries either one video or up to 20 images, not both.");
  if (images.length > LI_MAX_IMAGES)
    errors.push(`LinkedIn posts can carry at most ${LI_MAX_IMAGES} images.`);
  for (const m of media) {
    if (!m.path && !m.url) errors.push("Each media item needs a local file or URL.");
    const mime = m.mimeType ?? (m.path || m.url ? mimeOf(m) : null);
    if (m.type === "video" && mime && mime !== "video/mp4" && mime !== "application/octet-stream")
      errors.push("LinkedIn videos must be MP4.");
    if (m.type !== "video" && mime && mime.startsWith("image/") && !LI_IMAGE_TYPES.includes(mime))
      errors.push("LinkedIn images must be JPG, PNG or GIF.");
    if (m.type !== "video" && m.width && m.height && m.width * m.height >= LI_MAX_IMAGE_PIXELS)
      errors.push("LinkedIn images must have fewer than 36,152,320 pixels.");
    if (
      m.type === "video" &&
      m.size &&
      (m.size < LI_VIDEO_MIN_BYTES || m.size > LI_VIDEO_MAX_BYTES)
    )
      errors.push("LinkedIn videos must be between 75 KB and 500 MB.");
  }
  return errors;
}

async function loadBytes(ac, item) {
  if (item.path) return readLocal(item);
  const res = await ac.http.request({
    provider: "media",
    operation: "download",
    url: item.url,
    responseType: "buffer",
  });
  const type = item.mimeType ?? res.headers.get("content-type")?.split(";")[0] ?? mimeOf(item);
  return { data: res.data, size: res.data.length, name: "media", mimeType: type };
}

export async function uploadImage(li, ac, owner, item) {
  const file = await loadBytes(ac, item);
  if (!LI_IMAGE_TYPES.includes(file.mimeType))
    throw fail(`LinkedIn images must be JPG, PNG or GIF (got ${file.mimeType}).`);
  const { data } = await li.call({
    method: "POST",
    path: "/images",
    query: { action: "initializeUpload" },
    json: { initializeUploadRequest: { owner } },
    operation: "images.initializeUpload",
  });
  const v = data?.value;
  if (!v?.uploadUrl || !v?.image)
    throw fail("LinkedIn did not return an image upload URL.", "server");
  await li.upload({
    url: v.uploadUrl,
    data: file.data,
    operation: "images.upload",
    contentType: file.mimeType,
  });
  return v.image;
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function uploadVideo(li, ac, owner, item, opts = {}) {
  const file = await loadBytes(ac, item);
  if (file.size > LI_MAX_VIDEO_BYTES) throw fail("LinkedIn videos can be at most 5 GB.");
  const { data } = await li.call({
    method: "POST",
    path: "/videos",
    query: { action: "initializeUpload" },
    json: {
      initializeUploadRequest: {
        owner,
        fileSizeBytes: file.size,
        uploadCaptions: false,
        uploadThumbnail: false,
      },
    },
    operation: "videos.initializeUpload",
  });
  const v = data?.value;
  if (!v?.video || !v?.uploadInstructions?.length)
    throw fail("LinkedIn did not return video upload instructions.", "server");
  const etags = [];
  for (const part of v.uploadInstructions) {
    const res = await li.upload({
      url: part.uploadUrl,
      data: file.data.subarray(Number(part.firstByte), Number(part.lastByte) + 1),
      operation: "videos.upload_part",
    });
    const etag = res.headers.get("etag");
    if (!etag) throw fail("LinkedIn's video upload returned no ETag.", "server");
    etags.push(etag.replace(/^W\//, "").replace(/"/g, ""));
  }
  await li.call({
    method: "POST",
    path: "/videos",
    query: { action: "finalizeUpload" },
    json: {
      finalizeUploadRequest: {
        video: v.video,
        uploadToken: v.uploadToken ?? "",
        uploadedPartIds: etags,
      },
    },
    operation: "videos.finalizeUpload",
  });
  // Wait (briefly) for processing. Each check is one API call, so this is capped; the post is
  // created anyway after the last check.
  const sleep = opts.sleep ?? defaultSleep;
  for (let i = 0; i < (opts.videoChecks ?? 6); i++) {
    await sleep(opts.videoCheckMs ?? 5000);
    let status;
    try {
      const r = await li.call({ path: `/videos/${encKey(v.video)}`, operation: "videos.get" });
      status = r.data?.status;
    } catch (err) {
      if (err.kind === "permission" || err.kind === "not_found") break; // write-only scope
      throw err;
    }
    if (status === "AVAILABLE") break;
    if (status === "PROCESSING_FAILED") throw fail("LinkedIn could not process the video.");
  }
  return v.video;
}

/** Article card fields from the page itself (LinkedIn doesn't scrape URLs for API posts). */
export async function linkPreview(ac, url) {
  const host = (() => {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return url;
    }
  })();
  try {
    const res = await ac.http.request({
      provider: "media",
      operation: "link_preview",
      url,
      headers: { accept: "text/html" },
    });
    const html = String(res.data?.raw ?? "");
    const meta = (p) =>
      new RegExp(`<meta[^>]+(?:property|name)=["']${p}["'][^>]*content=["']([^"']*)["']`, "i").exec(
        html,
      )?.[1] ??
      new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${p}["']`, "i").exec(
        html,
      )?.[1];
    const title =
      meta("og:title") ?? /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() ?? host;
    return {
      title: decode(title).slice(0, 400) || host,
      description: decode(meta("og:description") ?? "").slice(0, 400) || null,
    };
  } catch {
    return { title: host, description: null };
  }
}

const decode = (s) =>
  String(s)
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

export async function publish(ac, variant, opts = {}) {
  const errors = validate(variant);
  if (errors.length) throw fail(errors.join(" "));
  if (!can(ac, "publish"))
    throw fail(
      kindOf(ac) === "organization"
        ? `Posting as this Page needs w_organization_social. ${CMA_HINT}`
        : "Posting needs w_member_social (Share on LinkedIn). Add the product to your app and reconnect.",
      "permission",
      { needsCma: kindOf(ac) === "organization" },
    );
  const li = createLinkedInClient(ac);
  const author = authorOf(ac);
  const media = variant.media ?? [];
  let content;
  const video = media.find((m) => m.type === "video");
  if (video) {
    const id = await uploadVideo(li, ac, author, video, opts);
    content = { media: { id } };
  } else if (media.length === 1) {
    const id = await uploadImage(li, ac, author, media[0]);
    content = { media: { id, ...(media[0].altText ? { altText: media[0].altText } : {}) } };
  } else if (media.length > 1) {
    const images = [];
    for (const m of media)
      images.push({
        id: await uploadImage(li, ac, author, m),
        ...(m.altText ? { altText: m.altText } : {}),
      });
    content = { multiImage: { images } };
  } else {
    const link = variant.link ?? firstUrl(variant.text);
    if (link) {
      const p = await linkPreview(ac, link);
      content = {
        article: {
          source: link,
          title: p.title,
          ...(p.description ? { description: p.description } : {}),
        },
      };
    }
  }
  const body = {
    author,
    commentary: toLittleTextWithMentions(
      variant.text ?? "",
      variant.mentions ?? variant.options?.mentions,
      toLittleText,
    ),
    visibility: "PUBLIC",
    distribution: {
      feedDistribution: "MAIN_FEED",
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
    ...(content ? { content } : {}),
  };
  const res = await li.call({
    method: "POST",
    path: "/posts",
    json: body,
    operation: "posts.create",
  });
  const id = res.headers.get("x-restli-id") ?? res.data?.id;
  if (!id) throw fail("LinkedIn created the post but returned no id.", "server");
  return { externalId: id, url: POST_URL(id), scheduledRemote: false };
}

// ---- reading -----------------------------------------------------------------------------

function toOwnPost(p) {
  return {
    externalId: p.id,
    text: fromLittleText(p.commentary),
    createdAt: p.publishedAt ?? p.createdAt ?? null,
    url: POST_URL(p.id),
    metrics: null,
  };
}

/** Recent posts by a Page (r_organization_social). Members' own posts can't be read (closed). */
export async function listOwnPosts(ac, { count = 10 } = {}) {
  if (kindOf(ac) !== "organization") return [];
  const li = createLinkedInClient(ac);
  const { data } = await li.call({
    path: "/posts",
    query: {
      q: "author",
      author: authorOf(ac),
      count: Math.min(100, count),
      sortBy: "LAST_MODIFIED",
    },
    restliMethod: "FINDER",
    operation: "posts.byAuthor",
  });
  return (data?.elements ?? []).filter((p) => p.id).map(toOwnPost);
}

/** Stable key for a comment: urn:li:comment:({object},{id}) (Comments API). */
export const commentKey = (c) =>
  c.object && c.id
    ? `urn:li:comment:(${c.object},${c.id})`
    : String(c.commentUrn ?? "").replace(/\s+/g, "");
const ms = (t) => (t ? new Date(Number(t)).toISOString() : null);

function commentItem(ac, c, postUrn) {
  const own = c.actor === authorOf(ac);
  return {
    type: c.parentComment ? "reply" : "comment",
    externalId: commentKey(c),
    parentExternalId: c.parentComment ?? postUrn,
    postExternalId: postUrn,
    // Other members' names need profile access LinkedIn doesn't grant for commenters.
    author: own ? (ac.account.displayName ?? ac.account.handle) : "LinkedIn member",
    authorId: c.actor ?? null,
    text: c.message?.text ?? "",
    receivedAt: ms(c.created?.time),
    permalink: POST_URL(postUrn),
    isOwn: own,
    likeCount: c.likesSummary?.totalLikes ?? null,
  };
}

const PERSON_INBOX_SKIP = {
  what: "inbox",
  reason:
    "LinkedIn doesn't let apps read a member's own posts or comments (r_member_social is closed), so personal profiles have no Inbox.",
};

/**
 * Page inbox, kept small for the Development tier's 100 calls per member per day:
 *  - the Page's recent posts (1 call)
 *  - with rw_organization_admin: comments and mentions from the notifications pull (1 call),
 *    else comments on the newest `commentPosts` posts (1 call each).
 */
export async function fetchInbox(
  ac,
  { postCount = 10, commentPosts = 3, mentionDetails = 3 } = {},
) {
  if (kindOf(ac) !== "organization")
    return { items: [], syncState: {}, skipped: [PERSON_INBOX_SKIP] };
  const li = createLinkedInClient(ac);
  const state = ac.account?.syncState ?? {};
  const items = [];
  const skipped = [];
  const syncState = {};
  let posts = [];
  if (can(ac, "comments")) {
    try {
      posts = await listOwnPosts(ac, { count: postCount });
      for (const p of posts)
        items.push({
          type: "post",
          externalId: p.externalId,
          postExternalId: p.externalId,
          author: ac.account.displayName ?? ac.account.handle,
          authorId: authorOf(ac),
          text: p.text,
          receivedAt: ms(p.createdAt),
          permalink: p.url,
          isOwn: true,
        });
    } catch (err) {
      if (err.kind !== "permission") throw err;
      skipped.push({ what: "posts", reason: err.message });
    }
  } else
    skipped.push({
      what: "posts",
      reason: `Reading Page posts needs r_organization_social. ${CMA_HINT}`,
    });

  let notified = false;
  if (can(ac, "mentions")) {
    const since = state.notificationsSince ?? Date.now() - 7 * DAY;
    try {
      const { data } = await li.call({
        path: "/organizationalEntityNotifications",
        query: {
          q: "criteria",
          actions: raw(list(["COMMENT", "SHARE_MENTION"])),
          organizationalEntity: authorOf(ac),
          timeRange: raw(`(start:${since})`),
          count: 50,
        },
        operation: "notifications.criteria",
      });
      notified = true;
      let newest = since;
      let details = 0;
      for (const n of data?.elements ?? []) {
        newest = Math.max(newest, Number(n.lastModifiedAt ?? 0));
        const gen = n.decoratedGeneratedActivity ?? {};
        if (n.action === "COMMENT" && gen.comment) {
          const c = gen.comment;
          const key = String(c.entity ?? n.generatedActivity ?? "").replace(/\s+/g, "");
          const postUrn = n.decoratedSourcePost?.entity ?? n.sourcePost;
          const own = c.owner === authorOf(ac);
          items.push({
            type: "comment",
            externalId: key,
            parentExternalId: postUrn,
            postExternalId: postUrn,
            author: own ? ac.account.displayName : "LinkedIn member",
            authorId: c.owner ?? null,
            text: c.text ?? "",
            receivedAt: ms(n.lastModifiedAt),
            permalink: POST_URL(postUrn),
            isOwn: own,
          });
        } else if (n.action === "SHARE_MENTION" && n.generatedActivity) {
          const urn = n.generatedActivity;
          let text = gen.share?.text ?? null;
          if (text == null && details < mentionDetails) {
            details++;
            try {
              const r = await li.call({ path: `/posts/${encKey(urn)}`, operation: "posts.get" });
              text = fromLittleText(r.data?.commentary ?? "");
            } catch (err) {
              if (err.kind === "auth") throw err;
            }
          }
          items.push({
            type: "mention",
            externalId: urn,
            postExternalId: urn,
            author: "LinkedIn member",
            authorId: gen.share?.owner ?? null,
            text: text ?? "Mentioned your Page (open on LinkedIn to read it).",
            receivedAt: ms(n.lastModifiedAt),
            permalink: POST_URL(urn),
          });
        }
      }
      syncState.notificationsSince = newest + 1;
    } catch (err) {
      if (err.kind !== "permission") throw err;
      skipped.push({ what: "mentions", reason: err.message });
    }
  } else
    skipped.push({ what: "mentions", reason: `Mentions need rw_organization_admin. ${CMA_HINT}` });

  if (!notified && posts.length) {
    const newest = [...posts]
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
      .slice(0, commentPosts);
    for (const p of newest) {
      try {
        const { data } = await li.call({
          path: `/socialActions/${encKey(p.externalId)}/comments`,
          query: { count: 50 },
          operation: "comments.list",
        });
        for (const c of data?.elements ?? []) items.push(commentItem(ac, c, p.externalId));
      } catch (err) {
        if (err.kind !== "permission" && err.kind !== "not_found") throw err;
        skipped.push({ what: "comments", reason: err.message });
        break;
      }
    }
  }
  return { items, syncState, skipped };
}

/** Comment as the Page: on a post, or nested under a comment (one level, like LinkedIn). */
export async function reply(ac, item, text, opts = {}) {
  if (kindOf(ac) !== "organization")
    throw fail("Replies are sent as a Page; personal profiles have no Inbox on LinkedIn.");
  if (!can(ac, "reply"))
    throw fail(`Replying as the Page needs w_organization_social_feed. ${CMA_HINT}`, "permission", {
      needsCma: true,
    });
  const li = createLinkedInClient(ac);
  const isComment = String(item.externalId).startsWith("urn:li:comment:");
  // LinkedIn nests one level: a reply to a reply goes under its top-level comment.
  const parent = !isComment
    ? null
    : item.type === "reply" && String(item.parentExternalId ?? "").startsWith("urn:li:comment:")
      ? item.parentExternalId
      : item.externalId;
  const activity = parent ? /^urn:li:comment:\((urn:li:[a-zA-Z]+:\d+),/.exec(parent)?.[1] : null;
  const object = item.postExternalId ?? activity ?? item.externalId;
  const target = parent ?? item.externalId;
  const res = await li.call({
    method: "POST",
    path: `/socialActions/${encKey(target)}/comments`,
    json: {
      actor: authorOf(ac),
      object,
      message: commentMessage(text, opts?.mentions),
      ...(parent ? { parentComment: parent } : {}),
    },
    operation: "comments.create",
  });
  const d = res.data ?? {};
  const externalId =
    (d.object && d.id ? commentKey(d) : null) ??
    d.commentUrn ??
    res.headers.get("x-resourceidentity-urn") ??
    res.headers.get("x-restli-id");
  return { externalId, url: POST_URL(object) };
}

// ---- metrics -----------------------------------------------------------------------------

const dayOf = (msOrDate) => new Date(msOrDate).toISOString().slice(0, 10);
const mdy = (d) => {
  const x = new Date(d);
  return `(day:${x.getUTCDate()},month:${x.getUTCMonth() + 1},year:${x.getUTCFullYear()})`;
};

async function orgMetrics(ac, li, { since, until, history = false }) {
  const org = authorOf(ac);
  const snapshots = [];
  const skipped = [];
  const push = (metric, date, value) =>
    typeof value === "number" && snapshots.push({ targetType: "account", metric, date, value });
  // Data arrives late (follower statistics end 2 days back): re-read a 3-day window; snapshots upsert.
  const start = history ? since.getTime() : since.getTime() - 3 * DAY;
  const end = until.getTime();
  const interval = raw(`(timeRange:(start:${start},end:${end}),timeGranularityType:DAY)`);
  const guarded = async (what, fn) => {
    try {
      await fn();
    } catch (err) {
      if (err.kind !== "permission" && err.kind !== "invalid") throw err;
      skipped.push({ what, reason: err.message });
    }
  };
  await guarded("share_statistics", async () => {
    const { data } = await li.call({
      path: "/organizationalEntityShareStatistics",
      query: { q: "organizationalEntity", organizationalEntity: org, timeIntervals: interval },
      operation: "shareStatistics.daily",
    });
    for (const e of data?.elements ?? []) {
      const s = e.totalShareStatistics ?? {};
      const d = dayOf(e.timeRange?.start ?? start);
      push("impressions", d, s.impressionCount);
      push("unique_impressions", d, s.uniqueImpressionsCount);
      push("clicks", d, s.clickCount);
      push("likes", d, s.likeCount);
      push("comments", d, s.commentCount);
      push("shares", d, s.shareCount);
      push(
        "engagements",
        d,
        (s.clickCount ?? 0) + (s.likeCount ?? 0) + (s.commentCount ?? 0) + (s.shareCount ?? 0),
      );
    }
  });
  await guarded("follower_statistics", async () => {
    const { data } = await li.call({
      path: "/organizationalEntityFollowerStatistics",
      query: { q: "organizationalEntity", organizationalEntity: org, timeIntervals: interval },
      operation: "followerStatistics.daily",
    });
    for (const e of data?.elements ?? []) {
      const g = e.followerGains ?? {};
      push(
        "followers_gained",
        dayOf(e.timeRange?.start ?? start),
        (g.organicFollowerGain ?? 0) + (g.paidFollowerGain ?? 0),
      );
    }
  });
  // Point-in-time follower count and recent-post lifetime stats: live sync only, not backfill.
  if (history) return { snapshots, posts: [], skipped };
  await guarded("followers", async () => {
    const { data } = await li.call({
      path: `/networkSizes/${encKey(org)}`,
      query: { edgeType: "COMPANY_FOLLOWED_BY_MEMBER" },
      operation: "networkSizes.followers",
    });
    push("followers", dayOf(end), data?.firstDegreeSize);
  });
  // Lifetime statistics for the Page's recent posts: one finder call for all of them.
  let posts = [];
  await guarded("post_statistics", async () => {
    posts = await listOwnPosts(ac, { count: 20 });
    const shares = posts.map((p) => p.externalId).filter((u) => u.startsWith("urn:li:share:"));
    const ugc = posts.map((p) => p.externalId).filter((u) => u.startsWith("urn:li:ugcPost:"));
    if (!shares.length && !ugc.length) return;
    const { data } = await li.call({
      path: "/organizationalEntityShareStatistics",
      query: {
        q: "organizationalEntity",
        organizationalEntity: org,
        ...(shares.length ? { shares: raw(list(shares)) } : {}),
        ...(ugc.length ? { ugcPosts: raw(list(ugc)) } : {}),
      },
      operation: "shareStatistics.posts",
    });
    const today = dayOf(end);
    for (const e of data?.elements ?? []) {
      const id = e.share ?? e.ugcPost;
      const s = e.totalShareStatistics ?? {};
      const m = {
        impressions: s.impressionCount,
        clicks: s.clickCount,
        likes: s.likeCount,
        comments: s.commentCount,
        shares: s.shareCount,
      };
      const p = posts.find((x) => x.externalId === id);
      if (p) p.metrics = { like_count: s.likeCount ?? 0, reply_count: s.commentCount ?? 0 };
      for (const [metric, value] of Object.entries(m))
        if (typeof value === "number")
          snapshots.push({ targetType: "post", externalId: id, metric, date: today, value });
    }
  });
  return { snapshots, posts, skipped };
}

async function memberMetrics(ac, li, { since, until, history = false }) {
  const g = grantedOf(ac);
  const snapshots = [];
  const skipped = [];
  const start = history ? since : new Date(since.getTime() - 3 * DAY);
  const range = raw(`(start:${mdy(start)},end:${mdy(until)})`);
  const totals = {};
  if (g.includes("r_member_postAnalytics")) {
    for (const [type, metric] of [
      ["IMPRESSION", "impressions"],
      ["REACTION", "reactions"],
      ["COMMENT", "comments"],
      ["RESHARE", "reshares"],
    ]) {
      try {
        const { data } = await li.call({
          path: "/memberCreatorPostAnalytics",
          query: { q: "me", queryType: type, aggregation: "DAILY", dateRange: range },
          operation: `memberPostAnalytics.${type.toLowerCase()}`,
        });
        for (const e of data?.elements ?? []) {
          const s = e.dateRange?.start;
          if (!s || typeof e.count !== "number") continue;
          const d = `${s.year}-${String(s.month).padStart(2, "0")}-${String(s.day).padStart(2, "0")}`;
          snapshots.push({ targetType: "account", metric, date: d, value: e.count });
          if (metric !== "impressions") totals[d] = (totals[d] ?? 0) + e.count;
        }
      } catch (err) {
        if (err.kind !== "permission" && err.kind !== "invalid") throw err;
        skipped.push({ what: metric, reason: err.message });
      }
    }
    for (const [d, v] of Object.entries(totals))
      snapshots.push({ targetType: "account", metric: "engagements", date: d, value: v });
  } else
    skipped.push({
      what: "post_analytics",
      reason: `Profile post analytics need r_member_postAnalytics. ${CMA_HINT}`,
    });
  if (history) return { snapshots, posts: [], skipped };
  if (g.includes("r_member_profileAnalytics")) {
    try {
      const { data } = await li.call({
        path: "/memberFollowersCount",
        query: { q: "me" },
        operation: "memberFollowersCount.lifetime",
      });
      const v = data?.elements?.[0]?.memberFollowersCount;
      if (typeof v === "number")
        snapshots.push({
          targetType: "account",
          metric: "followers",
          date: dayOf(until),
          value: v,
        });
    } catch (err) {
      if (err.kind !== "permission" && err.kind !== "invalid") throw err;
      skipped.push({ what: "followers", reason: err.message });
    }
  } else
    skipped.push({
      what: "followers",
      reason: `Profile follower counts need r_member_profileAnalytics. ${CMA_HINT}`,
    });
  return { snapshots, posts: [], skipped };
}

/** Daily snapshots: Page share/follower statistics, or a member's creator analytics (CMA only). */
export async function fetchMetrics(ac, range = {}) {
  const until = range.until ?? new Date(new Date().setUTCHours(0, 0, 0, 0));
  const since = range.since ?? new Date(until.getTime() - DAY);
  if (!can(ac, "analytics"))
    return {
      snapshots: [],
      posts: [],
      skipped: [
        {
          what: "analytics",
          reason: `LinkedIn analytics need the Community Management API. ${CMA_HINT}`,
        },
      ],
    };
  const li = createLinkedInClient(ac);
  const history = Boolean(range.history);
  return kindOf(ac) === "organization"
    ? orgMetrics(ac, li, { since, until, history })
    : memberMetrics(ac, li, { since, until, history });
}
