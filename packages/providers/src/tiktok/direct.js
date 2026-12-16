/**
 * TikTok Direct Post (Content Posting API, video.publish). Official sources, checked 2026-12-15:
 *  - Get started:        https://developers.tiktok.com/doc/content-posting-api-get-started
 *  - Query Creator Info: https://developers.tiktok.com/doc/content-posting-api-reference-query-creator-info
 *  - Post a Video Directly (init): https://developers.tiktok.com/doc/content-posting-api-reference-direct-post
 *  - Get Post Status:    https://developers.tiktok.com/doc/content-posting-api-reference-get-video-status
 *  - Chunk rules:        https://developers.tiktok.com/doc/content-posting-api-reference-send-video-file
 *  - UX rules:           https://developers.tiktok.com/doc/content-sharing-guidelines
 *
 * Flow: creator_info/query before every post (it can say the creator can't post right now, and
 * gives the privacy options, interaction settings and max duration) -> video/init with post_info +
 * FILE_UPLOAD source_info -> PUT the chunks -> status/fetch until PUBLISH_COMPLETE or FAILED.
 * Until the app passes TikTok's Content Posting API audit, every direct post is private
 * (SELF_ONLY) and only private accounts can be posted to (unaudited_client_can_only_post_to_private_accounts).
 */
import { ProviderError } from "../lib/http.js";
import { planChunks, sourceInfoFor, uploadChunks, videoFile } from "./upload.js";

const PROVIDER = "tiktok";
export const TT_PUBLISH_SCOPE = "video.publish";
/** post_info.title: "Maximum: 2,200 UTF-16 runes" (Post a Video Directly). */
export const TT_TITLE_MAX = 2200;
/** privacy_level values (Post a Video Directly / Query Creator Info). */
export const TT_PRIVACY_LEVELS = [
  "PUBLIC_TO_EVERYONE",
  "MUTUAL_FOLLOW_FRIENDS",
  "FOLLOWER_OF_CREATOR",
  "SELF_ONLY",
];
export const TT_POST_MODES = ["inbox", "direct", "business"];
/** Status polling: Get Post Status allows 30 requests per minute per token. */
export const TT_STATUS_POLLS = 24;
export const TT_STATUS_INTERVAL_MS = 5000;

/** The OAuth grant's scopes (TikTok returns them comma-separated) as a Set. */
export function scopeSet(scopes) {
  return new Set(
    String(scopes ?? "")
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
}
export const hasPublishScope = (scopes) => scopeSet(scopes).has(TT_PUBLISH_SCOPE);

export const TT_NO_SCOPE_MESSAGE =
  "Direct Post is turned on for this TikTok account, but its sign-in doesn't include the video.publish permission, so posts go to the TikTok inbox as drafts instead. Turn on Direct Post for the TikTok app in Setup → TikTok (and in the TikTok developer portal), then reconnect the account.";

export const TT_NO_BUSINESS_MESSAGE =
  "This TikTok account is set to publish through the TikTok Accounts API, but it isn't connected to it, so posts go to the TikTok inbox as drafts instead. Connect it under Setup → TikTok Accounts API.";
export const TT_NO_BUSINESS_SCOPE_MESSAGE =
  "This TikTok account is set to publish through the TikTok Accounts API, but that connection doesn't include the Video Publish permission (video.publish), so posts go to the TikTok inbox as drafts instead. Make sure the TikTok for Business app has TikTok Accounts → Video Publish, then reconnect under Setup → TikTok Accounts API.";

/**
 * Which posting mode an account uses. meta.tiktokPostMode is "inbox" (default), "direct" (Content
 * Posting API Direct Post; needs video.publish on the Login Kit grant) or "business" (TikTok
 * Accounts API public publishing; needs video.publish on the Accounts API grant). A mode that
 * isn't ready falls back to inbox with a message saying why.
 * @param {{ meta?: any, scopes?: string|null, businessScopes?: string|null }} account
 *   businessScopes: the Accounts API grant's scopes, null when it isn't connected
 * @returns {{ mode: 'inbox'|'direct'|'business', requested: 'inbox'|'direct'|'business', fallback: boolean, message: string|null }}
 */
export function resolvePostMode(account) {
  const want = account?.meta?.tiktokPostMode;
  const requested = want === "direct" || want === "business" ? want : "inbox";
  if (requested === "inbox") return { mode: "inbox", requested, fallback: false, message: null };
  if (requested === "business") {
    const b = account?.businessScopes;
    if (b == null)
      return { mode: "inbox", requested, fallback: true, message: TT_NO_BUSINESS_MESSAGE };
    if (scopeSet(b).has(TT_PUBLISH_SCOPE))
      return { mode: "business", requested, fallback: false, message: null };
    return { mode: "inbox", requested, fallback: true, message: TT_NO_BUSINESS_SCOPE_MESSAGE };
  }
  if (hasPublishScope(account?.scopes))
    return { mode: "direct", requested, fallback: false, message: null };
  return { mode: "inbox", requested, fallback: true, message: TT_NO_SCOPE_MESSAGE };
}

/** Plain-English messages for TikTok's Direct Post error codes and fail reasons. */
const PLAIN = {
  unaudited_client_can_only_post_to_private_accounts:
    "This TikTok account must be set to private until the app passes TikTok's Content Posting API audit; until then posts can only be visible to the creator (Only me). Make the account private in the TikTok app and try again, or switch the account back to inbox drafts.",
  privacy_level_option_mismatch:
    "The chosen 'Who can view' setting isn't one TikTok offers this account right now. Open the post, pick a visibility from the list again, and approve.",
  reached_active_user_cap:
    "This TikTok app has reached its daily limit of accounts that can post. Try again tomorrow.",
  spam_risk_too_many_posts:
    "This TikTok account has reached TikTok's daily limit for posts made through apps. Try again later, or post from the TikTok app.",
  spam_risk_user_banned_from_posting:
    "TikTok has blocked this account from making new posts. Check the account in the TikTok app.",
  scope_not_authorized:
    "This TikTok account hasn't granted the video.publish permission. Reconnect it in Setup after Direct Post is turned on for the app.",
  access_token_invalid: "The TikTok sign-in has expired. Reconnect the account in Setup.",
  url_ownership_unverified:
    "TikTok can't fetch the video from that address because the domain isn't verified for this app.",
  rate_limit_exceeded: "TikTok is rate-limiting requests. Wait a minute and try again.",
  invalid_param: "TikTok rejected the post settings.",
  // fail_reason values (Get Post Status)
  auth_removed: "The TikTok account removed this app's access while the video was uploading.",
  duration_check_failed: "TikTok rejected the video's length.",
  file_format_check_failed: "TikTok doesn't support this video format.",
  frame_rate_check_failed: "TikTok doesn't support this video's frame rate.",
  internal: "TikTok had an internal problem. Try again.",
  picture_size_check_failed: "TikTok doesn't support this picture size.",
  publish_cancelled: "The post was cancelled.",
  spam_risk: "TikTok's Trust and Safety team blocked this post as risky.",
  spam_risk_text: "TikTok's Trust and Safety team flagged the caption as risky or spam.",
  video_pull_failed: "TikTok couldn't download the video.",
};
const KIND = {
  reached_active_user_cap: "quota",
  spam_risk_too_many_posts: "quota",
  rate_limit_exceeded: "rate_limit",
  access_token_invalid: "auth",
  internal: "server",
};

/** @returns {string|null} a plain message for a TikTok error code or fail_reason */
export function plainTikTokError(code) {
  return code ? (PLAIN[code] ?? null) : null;
}

/** A ProviderError for a TikTok error code (from a 200 body, a non-2xx body or a fail_reason). */
export function directPostError(code, { message, status, responseBody, logId } = {}) {
  const plain = plainTikTokError(code);
  const base = plain ?? (message ? `TikTok: ${message}` : `TikTok: ${code}`);
  const err = new ProviderError(`${base}${plain && code ? ` (${code})` : ""}`, {
    provider: PROVIDER,
    kind: KIND[code] ?? "invalid",
    code,
    ...(status ? { status } : {}),
    ...(responseBody ? { responseBody } : {}),
    ...(logId ? { detail: { logId } } : {}),
  });
  err.mapped = true;
  return err;
}

/** Re-throw an HTTP error from tt.api with TikTok's code mapped to a plain message. */
function rethrow(err) {
  const code = err?.detail?.error?.code ?? err?.detail?.code ?? err?.code;
  if (!code || !PLAIN[code] || err.mapped) throw err;
  const e = directPostError(code, {
    status: err.status,
    responseBody: err.responseBody,
    logId: err?.detail?.error?.log_id,
  });
  // keep the HTTP classification (auth refresh, rate limit, permission, server)
  if (err.kind) e.kind = err.kind;
  throw e;
}

/** Some errors come back with HTTP 200 and error.code != "ok": always check it. */
function checkBody(res) {
  const err = res.data?.error;
  if (err && err.code && err.code !== "ok")
    throw directPostError(err.code, { message: err.message, logId: err.log_id });
  return res.data?.data ?? {};
}

/**
 * Query Creator Info (POST, no body). Normalised for the editor and the publish checks.
 * @returns {Promise<{ avatarUrl: string|null, username: string|null, nickname: string|null, privacyLevelOptions: string[], commentDisabled: boolean, duetDisabled: boolean, stitchDisabled: boolean, maxVideoPostDurationSec: number|null }>}
 */
export async function queryCreatorInfo(tt) {
  let res;
  try {
    res = await tt.api("/v2/post/publish/creator_info/query/", {
      method: "POST",
      headers: { "content-type": "application/json; charset=UTF-8" },
    });
  } catch (err) {
    rethrow(err);
  }
  return normCreatorInfo(checkBody(res));
}

export function normCreatorInfo(d = {}) {
  return {
    avatarUrl: d.creator_avatar_url ?? null,
    username: d.creator_username ?? null,
    nickname: d.creator_nickname ?? null,
    privacyLevelOptions: Array.isArray(d.privacy_level_options) ? d.privacy_level_options : [],
    commentDisabled: d.comment_disabled === true,
    duetDisabled: d.duet_disabled === true,
    stitchDisabled: d.stitch_disabled === true,
    maxVideoPostDurationSec:
      typeof d.max_video_post_duration_sec === "number" ? d.max_video_post_duration_sec : null,
  };
}

/** The variant's TikTok Direct Post settings (options.tiktok), normalised. */
export function directSettings(variant) {
  const o = variant?.options?.tiktok ?? {};
  const commercial = o.commercialContent === true;
  return {
    privacyLevel: typeof o.privacyLevel === "string" && o.privacyLevel ? o.privacyLevel : null,
    allowComment: o.allowComment === true,
    allowDuet: o.allowDuet === true,
    allowStitch: o.allowStitch === true,
    commercialContent: commercial,
    yourBrand: commercial && o.yourBrand === true,
    brandedContent: commercial && o.brandedContent === true,
    isAigc: o.isAigc === true,
  };
}

/**
 * Checks that need no API call (run on save and on every read): a privacy level chosen by the
 * user, a disclosure choice when commercial content is on, branded content not private, caption
 * length. Duration and the creator's own settings are checked at publish time against creator_info.
 */
export function validateDirect(variant) {
  const s = directSettings(variant);
  const errors = [];
  if (!s.privacyLevel)
    errors.push("TikTok Direct Post: choose who can view this post (there is no default).");
  else if (!TT_PRIVACY_LEVELS.includes(s.privacyLevel))
    errors.push(`TikTok Direct Post: unknown privacy level ${s.privacyLevel}.`);
  if (s.commercialContent && !s.yourBrand && !s.brandedContent)
    errors.push(
      "TikTok Direct Post: you need to indicate if your content promotes yourself, a third party, or both.",
    );
  if (s.brandedContent && s.privacyLevel === "SELF_ONLY")
    errors.push("TikTok Direct Post: branded content visibility cannot be set to private.");
  const text = String(variant?.text ?? "");
  if (text.length > TT_TITLE_MAX)
    errors.push(`TikTok Direct Post captions can be at most ${TT_TITLE_MAX} characters.`);
  return errors;
}

/** Duration of the video in seconds when known (media durationMs). */
const durationSec = (item) => {
  const ms = item?.durationMs ?? item?.duration_ms;
  return typeof ms === "number" ? ms / 1000 : null;
};

/**
 * post_info for video/init from the user's choices and the creator's current settings. Throws a
 * plain ProviderError when the choices don't fit the creator (privacy not offered, too long).
 */
export function buildPostInfo(variant, creator, item) {
  const s = directSettings(variant);
  const problems = validateDirect(variant);
  if (problems.length)
    throw new ProviderError(problems.join(" "), { provider: PROVIDER, kind: "invalid" });
  if (!creator.privacyLevelOptions.includes(s.privacyLevel))
    throw directPostError("privacy_level_option_mismatch");
  const secs = durationSec(item);
  if (
    secs != null &&
    creator.maxVideoPostDurationSec != null &&
    secs > creator.maxVideoPostDurationSec
  )
    throw new ProviderError(
      `This video is ${Math.ceil(secs)} seconds long; this TikTok account can post videos up to ${creator.maxVideoPostDurationSec} seconds.`,
      { provider: PROVIDER, kind: "invalid" },
    );
  const title = String(variant.text ?? "");
  return {
    privacy_level: s.privacyLevel,
    ...(title ? { title } : {}),
    // A setting the creator has turned off stays off, whatever the post asked for.
    disable_comment: !s.allowComment || creator.commentDisabled,
    disable_duet: !s.allowDuet || creator.duetDisabled,
    disable_stitch: !s.allowStitch || creator.stitchDisabled,
    brand_content_toggle: s.brandedContent,
    brand_organic_toggle: s.yourBrand,
    ...(s.isAigc ? { is_aigc: true } : {}),
  };
}

/**
 * Poll Get Post Status until PUBLISH_COMPLETE or FAILED (or the poll budget runs out, in which
 * case the post is reported as still processing; TikTok keeps processing on its side).
 * @returns {Promise<{ status: string, postIds: string[] }>}
 */
export async function pollStatus(
  tt,
  publishId,
  { sleep, polls = TT_STATUS_POLLS, intervalMs = TT_STATUS_INTERVAL_MS } = {},
) {
  const wait = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let last = { status: "PROCESSING_UPLOAD", postIds: [] };
  for (let i = 0; i < polls; i++) {
    let res;
    try {
      res = await tt.api("/v2/post/publish/status/fetch/", {
        method: "POST",
        headers: { "content-type": "application/json; charset=UTF-8" },
        json: { publish_id: publishId },
      });
    } catch (err) {
      rethrow(err);
    }
    const d = checkBody(res);
    // The field is spelled "publicaly_available_post_id" in TikTok's API. TikTok documents the
    // ids as int64 numbers; JSON.parse rounds numbers above 2^53, so a rounded id is dropped
    // rather than stored wrong (the publish_id is kept instead).
    const ids = (d.publicaly_available_post_id ?? [])
      .filter((x) => typeof x === "string" || Number.isSafeInteger(x))
      .map(String);
    last = { status: d.status ?? "UNKNOWN", postIds: ids };
    if (d.status === "FAILED") throw directPostError(d.fail_reason ?? "internal");
    if (d.status === "PUBLISH_COMPLETE") return last;
    if (i < polls - 1) await wait(intervalMs);
  }
  return last;
}

/**
 * Direct Post one video: creator info -> init -> chunked upload -> status.
 * @returns {Promise<{ externalId: string, publishId: string, postId: string|null, url: string|null, status: 'published', tiktokStatus: string, creator: object }>}
 */
export async function directPostVideo(tt, variant, item, opts = {}) {
  const creator = await queryCreatorInfo(tt);
  const postInfo = buildPostInfo(variant, creator, item);
  const file = videoFile(item);
  const plan = planChunks(file.size);
  let init;
  try {
    init = await tt.api("/v2/post/publish/video/init/", {
      method: "POST",
      headers: { "content-type": "application/json; charset=UTF-8" },
      json: { post_info: postInfo, source_info: sourceInfoFor(file, plan) },
    });
  } catch (err) {
    rethrow(err);
  }
  const data = checkBody(init);
  if (!data.publish_id || !data.upload_url)
    throw new ProviderError("TikTok did not return an upload URL for the direct post.", {
      provider: PROVIDER,
      kind: "server",
    });
  await uploadChunks(tt, { uploadUrl: data.upload_url, file, plan });
  const st = await pollStatus(tt, data.publish_id, opts);
  const postId = st.postIds[0] ?? null;
  // UNVERIFIED URL shape (not in the Content Posting docs): tiktok.com/@username/video/id.
  // The post id is only returned after the post is public and has passed moderation.
  const url =
    postId && creator.username
      ? `https://www.tiktok.com/@${creator.username}/video/${postId}`
      : null;
  return {
    externalId: postId ?? data.publish_id,
    publishId: data.publish_id,
    postId,
    url,
    status: "published",
    tiktokStatus: st.status,
    creator: { username: creator.username, nickname: creator.nickname },
  };
}
