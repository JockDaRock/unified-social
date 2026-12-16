/**
 * TikTok Accounts API video publishing (TikTok API for Business, v1.3). Official sources,
 * checked 2026-12-16:
 *  - Publish: https://business-api.tiktok.com/portal/docs/publish-a-public-video-post-to-an-owned-account/v1.3
 *    POST /business/video/publish/ { business_id (= open_id), video_url, post_info } -> data.share_id.
 *    video_url must be public (min recommended TTL 30 minutes) and on a verified URL property.
 *    Limits: 6 video posts per minute, 15 per day per TikTok account.
 *  - Status: https://business-api.tiktok.com/portal/docs/get-the-publishing-status-of-a-tiktok-post/v1.3
 *    GET /business/publish/status/?business_id&publish_id (= share_id) -> status
 *    PROCESSING_DOWNLOAD | PUBLISH_COMPLETE | FAILED | SEND_TO_USER_INBOX, post_ids (only when public;
 *    up to three minutes after completion), reason (when FAILED).
 *  - Settings: https://business-api.tiktok.com/portal/docs/get-the-post-privacy-settings-of-a-tiktok-account/v1.3
 *    GET /business/video/settings/?business_id -> comment/duet/stitch_disabled, max_video_post_duration_sec.
 *  - Scopes: https://business-api.tiktok.com/portal/docs/obtain-the-authorized-creator-permissions/v1.3
 *    POST /tt_user/token_info/get/ { app_id, access_token } -> data.scope.
 *  - Failure reasons: https://business-api.tiktok.com/portal/docs/post-publishing-events/v1.3
 *  - URL properties: https://business-api.tiktok.com/portal/docs/manage-url-properties/v1.3
 *    POST /business/property/add/ and /business/property/verify/ { app_id, secret, url_property_meta }.
 */
import { ProviderError } from "../lib/http.js";
import { TTB_API, classifyOAuth } from "./oauth.js";
import { createBusinessClient } from "./client.js";
import { businessIdOf } from "./insights.js";

const PROVIDER = "tiktok_business";
export const TTB_PUBLISH_SCOPE = "video.publish";
export const TTB_CAPTION_MAX = 2200;
export const TTB_MIN_DURATION_SEC = 3;
/** Polls inside the publish call (status/fetch has no documented rate limit; keep it light). */
export const TTB_STATUS_POLLS = 6;
export const TTB_STATUS_INTERVAL_MS = 10_000;

export const hasVideoPublish = (scopes) =>
  String(scopes ?? "")
    .split(/[\s,]+/)
    .includes(TTB_PUBLISH_SCOPE);

/** POST /tt_user/token_info/get/: the scopes really granted to this access token. */
export async function tokenInfo({ app, tokens, http }) {
  const res = await http.request({
    provider: PROVIDER,
    operation: "token_info",
    method: "POST",
    url: `${TTB_API}/open_api/v1.3/tt_user/token_info/get/`,
    json: { app_id: app.clientId, access_token: tokens.accessToken },
    classify: classifyOAuth,
  });
  const body = res.data ?? {};
  if (typeof body.code === "number" && body.code !== 0)
    throw new ProviderError(`TikTok Accounts API: ${body.message ?? `code ${body.code}`}`, {
      provider: PROVIDER,
      kind: /token/i.test(String(body.message)) ? "auth" : "invalid",
      code: body.code,
    });
  const d = body.data ?? {};
  return { scope: d.scope ?? "", creatorId: d.creator_id ?? null, appId: d.app_id ?? null };
}

/** GET /business/video/settings/ normalised (same shape as Login Kit creator info). */
export async function videoSettings(ac) {
  const biz = createBusinessClient(ac);
  const res = await biz.api("/business/video/settings/", {
    method: "GET",
    query: { business_id: businessIdOf(ac) },
  });
  const d = res.data?.data ?? {};
  return {
    source: "business",
    avatarUrl: ac.account?.meta?.avatarUrl ?? null,
    username: ac.account?.handle ?? null,
    nickname: ac.account?.displayName ?? null,
    privacyLevelOptions: Array.isArray(d.privacy_level_options) ? d.privacy_level_options : [],
    commentDisabled: d.comment_disabled === true,
    duetDisabled: d.duet_disabled === true,
    stitchDisabled: d.stitch_disabled === true,
    maxVideoPostDurationSec:
      typeof d.max_video_post_duration_sec === "number" ? d.max_video_post_duration_sec : null,
  };
}

/**
 * The variant's settings for a Business API post (options.tiktok). Comments, duets and stitches
 * default to allowed, as on TikTok (disable_* default false), unless the post turns them off.
 */
export function businessSettings(variant) {
  const o = variant?.options?.tiktok ?? {};
  return {
    allowComment: o.allowComment !== false,
    allowDuet: o.allowDuet !== false,
    allowStitch: o.allowStitch !== false,
    yourBrand: o.yourBrand === true,
    brandedContent: o.brandedContent === true,
    isAigc: o.isAigc === true,
  };
}

/** Checks with no API call (on save and on read). */
export function validateBusiness(variant, ctx = {}) {
  const errors = [];
  const text = String(variant?.text ?? "");
  if (text.length > TTB_CAPTION_MAX)
    errors.push(`TikTok captions can be at most ${TTB_CAPTION_MAX} characters.`);
  const video = (variant?.media ?? []).find((m) => m.type === "video");
  if (video && !video.url && ctx.publicMedia === false)
    errors.push(
      "TikTok Business API publishing downloads the video from a public web address, and this Unified Social isn't publicly hosted. Turn on internet mode (Network access) or put a public video URL on the post.",
    );
  const ms = video?.durationMs ?? video?.duration_ms;
  if (typeof ms === "number" && ms < TTB_MIN_DURATION_SEC * 1000)
    errors.push("TikTok videos must be at least 3 seconds long.");
  return errors;
}

/** post_info for /business/video/publish/ from the post and the account's current settings. */
export function buildBusinessPostInfo(variant, settings, item) {
  const s = businessSettings(variant);
  const ms = item?.durationMs ?? item?.duration_ms;
  const max = settings?.maxVideoPostDurationSec;
  if (typeof ms === "number" && typeof max === "number" && ms / 1000 > max)
    throw new ProviderError(
      `This video is ${Math.ceil(ms / 1000)} seconds long; this TikTok account can post videos up to ${max} seconds.`,
      { provider: PROVIDER, kind: "invalid" },
    );
  const caption = String(variant.text ?? "");
  return {
    ...(caption ? { caption } : {}),
    // A setting the account has turned off can only be sent as disabled.
    disable_comment: !s.allowComment || Boolean(settings?.commentDisabled),
    disable_duet: !s.allowDuet || Boolean(settings?.duetDisabled),
    disable_stitch: !s.allowStitch || Boolean(settings?.stitchDisabled),
    is_brand_organic: s.yourBrand,
    is_branded_content: s.brandedContent,
    ...(s.isAigc ? { is_ai_generated: true } : {}),
  };
}

/** Plain messages for publish failure reasons (Post publishing events, Failure reasons). */
const REASONS = {
  file_format_check_failed: "TikTok couldn't use this video file's format (MP4, MOV or WebM).",
  duration_check_failed: "TikTok rejected the video's length.",
  frame_rate_check_failed: "TikTok needs a frame rate between 23 and 60 FPS.",
  picture_size_check_failed: "TikTok needs the video to be at least 360 pixels high and wide.",
  internal: "TikTok had an internal problem. Try again.",
  video_pull_failed:
    "TikTok couldn't download the video from the public link (connection error or the one-hour download limit). Check that the server is reachable and try again.",
  photo_pull_failed: "TikTok couldn't download the photo from the public link.",
  auth_removed: "The TikTok account removed this app's access while the video was processing.",
  spam_risk_too_many_posts:
    "This TikTok account has made too many posts through the API in the last 24 hours. Post from the TikTok app or try tomorrow.",
  spam_risk_user_banned_from_posting: "TikTok has blocked this account from making new posts.",
  spam_risk_text: "TikTok flagged the caption as risky or spam.",
  spam_risk: "TikTok rejected the post as a high spam risk.",
  publish_cancelled: "The post was cancelled.",
};
export const plainBusinessReason = (r) => (r ? (REASONS[r] ?? `TikTok: ${r}`) : null);

/** The domain to verify for a URL, e.g. "us.example.io" from https://us.example.io/m/... */
export const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
};

/**
 * Map a publish API error to a plain message. TikTok's docs don't list the exact code for an
 * unverified video URL, so it's recognised from the message text (UNVERIFIED wording).
 */
export function mapBusinessPublishError(err, { videoUrl } = {}) {
  const text = `${err?.message ?? ""} ${err?.responseBody ?? ""}`;
  const host = hostOf(videoUrl);
  if (
    /(url|domain|propert).{0,80}(verif|owner)|(verif|owner).{0,80}(url|domain|propert)/i.test(text)
  ) {
    const e = new ProviderError(
      `TikTok won't download the video because ${host ?? "the media domain"} isn't a verified URL property for this TikTok for Business app. Verify the domain ${host ?? "of the public media links"} (DNS TXT record) or the URL prefix ${host ? `https://${host}/m/` : "of the media links"} with TikTok, then publish again.`,
      { provider: PROVIDER, kind: "invalid", code: err?.code, responseBody: err?.responseBody },
    );
    e.mapped = true;
    return e;
  }
  if (err?.kind === "permission")
    return Object.assign(
      new ProviderError(
        "The TikTok Accounts API connection doesn't have the Video Publish permission. Reconnect it under Setup → TikTok Accounts API after Video Publish is enabled for the app.",
        {
          provider: PROVIDER,
          kind: "permission",
          code: err?.code,
          responseBody: err?.responseBody,
        },
      ),
      { mapped: true },
    );
  if (err?.kind === "rate_limit")
    return Object.assign(
      new ProviderError(
        "TikTok allows 6 posts per minute and 15 per day per account through the API. Try again later.",
        { provider: PROVIDER, kind: "rate_limit", code: err?.code },
      ),
      { mapped: true },
    );
  return err;
}

/** GET /business/publish/status/ */
export async function publishStatus(ac, publishId) {
  const biz = createBusinessClient(ac);
  const res = await biz.api("/business/publish/status/", {
    method: "GET",
    query: { business_id: businessIdOf(ac), publish_id: publishId },
  });
  const d = res.data?.data ?? {};
  return {
    status: d.status ?? "UNKNOWN",
    postIds: (d.post_ids ?? [])
      .filter((x) => typeof x === "string" || Number.isSafeInteger(x))
      .map(String),
    reason: d.reason ?? null,
  };
}

/** UNVERIFIED URL shape (not in the Accounts API docs): tiktok.com/@username/video/id. */
export const permalinkOf = (handle, postId) =>
  handle && postId
    ? `https://www.tiktok.com/@${String(handle).replace(/^@/, "")}/video/${postId}`
    : null;

/**
 * Publish one video publicly. item.url must be a public link (the server mints one).
 * Polls status briefly; if TikTok is still downloading, returns processing and the server
 * checks again later.
 */
export async function publishBusinessVideo(
  ac,
  variant,
  item,
  { sleep, polls = TTB_STATUS_POLLS, intervalMs = TTB_STATUS_INTERVAL_MS } = {},
) {
  if (!item?.url)
    throw new ProviderError(
      "TikTok Business API publishing needs a public link to the video, and none could be made. Turn on internet mode (Network access) so uploads get a temporary public link.",
      { provider: PROVIDER, kind: "invalid" },
    );
  const settings = await videoSettings(ac);
  const postInfo = buildBusinessPostInfo(variant, settings, item);
  const biz = createBusinessClient(ac);
  let res;
  try {
    res = await biz.api("/business/video/publish/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      json: { business_id: businessIdOf(ac), video_url: item.url, post_info: postInfo },
    });
  } catch (err) {
    throw mapBusinessPublishError(err, { videoUrl: item.url });
  }
  const shareId = res.data?.data?.share_id;
  if (!shareId)
    throw new ProviderError("TikTok did not return a publish id.", {
      provider: PROVIDER,
      kind: "server",
    });
  const wait = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let st = { status: "PROCESSING_DOWNLOAD", postIds: [], reason: null };
  for (let i = 0; i < polls; i++) {
    if (i > 0) await wait(intervalMs);
    st = await publishStatus(ac, shareId);
    if (st.status === "FAILED") {
      const e = new ProviderError(plainBusinessReason(st.reason ?? "internal"), {
        provider: PROVIDER,
        kind: st.reason === "internal" || st.reason === "video_pull_failed" ? "server" : "invalid",
        code: st.reason,
      });
      e.mapped = true;
      throw e;
    }
    if (st.status === "PUBLISH_COMPLETE" && st.postIds.length) break;
  }
  const postId = st.postIds[0] ?? null;
  const done = st.status === "PUBLISH_COMPLETE" && Boolean(postId);
  return {
    externalId: postId ?? shareId,
    publishId: shareId,
    postId,
    url: permalinkOf(ac.account?.handle, postId),
    status: "published",
    tiktokStatus: st.status,
    mode: "business",
    // TikTok may still be downloading: keep the public link alive and check again later.
    keepPublicLinks: st.status !== "PUBLISH_COMPLETE",
    followUp: !done ? { publishId: shareId } : null,
  };
}

/**
 * URL property helpers (owner-triggered from Setup). property_type 1 = domain (DNS TXT record),
 * 2 = URL prefix (signature file under the prefix).
 */
export async function urlProperty({ app, http, action, url, propertyType }) {
  const path = action === "verify" ? "verify" : "add";
  const res = await http.request({
    provider: PROVIDER,
    operation: `property_${path}`,
    method: "POST",
    url: `${TTB_API}/open_api/v1.3/business/property/${path}/`,
    json: {
      app_id: app.clientId,
      secret: app.clientSecret,
      url_property_meta: { url, property_type: propertyType },
    },
    classify: classifyOAuth,
  });
  const body = res.data ?? {};
  if (typeof body.code === "number" && body.code !== 0)
    throw new ProviderError(`TikTok Accounts API: ${body.message ?? `code ${body.code}`}`, {
      provider: PROVIDER,
      kind: "invalid",
      code: body.code,
    });
  const info = body.data?.url_property_info ?? body.data ?? {};
  return {
    url: info.url ?? url,
    propertyType: info.property_type ?? propertyType,
    status: info.property_status ?? null, // 0 pending, 1 verified
    signature: info.signature ?? null,
    fileName: info.file_name ?? null,
  };
}
