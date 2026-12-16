/**
 * TikTok editor helpers: posting mode, Direct Post settings and the inbox status label.
 * UX rules: https://developers.tiktok.com/doc/content-sharing-guidelines (checked 2026-12-15).
 */

/** Neutral status for a draft uploaded to the creator's TikTok inbox (not an error). */
export const TT_INBOX_LABEL = "Waiting in TikTok inbox";
export const TT_INBOX_DETAIL =
  "The video is in the TikTok app's inbox. Open TikTok on the phone signed in to this account to finish and post it.";

export const TT_PRIVACY_LABELS = {
  PUBLIC_TO_EVERYONE: "Everyone",
  MUTUAL_FOLLOW_FRIENDS: "Friends (followers you follow back)",
  FOLLOWER_OF_CREATOR: "Followers",
  SELF_ONLY: "Only me",
};

export const TT_MUSIC_URL = "https://www.tiktok.com/legal/page/global/music-usage-confirmation/en";
export const TT_BC_URL = "https://www.tiktok.com/legal/page/global/bc-policy/en";
export const TT_DISCLOSURE_HINT =
  "You need to indicate if your content promotes yourself, a third party, or both.";
export const TT_BRANDED_PRIVATE_HINT = "Branded content visibility cannot be set to private.";
export const TT_PROCESSING_NOTE =
  "After it posts, it may take a few minutes for the content to process and be visible on the TikTok profile.";

/** Defaults per the guidelines: no privacy chosen, interactions off, commercial content off. */
export const DEFAULT_TT = {
  privacyLevel: "",
  allowComment: false,
  allowDuet: false,
  allowStitch: false,
  commercialContent: false,
  yourBrand: false,
  brandedContent: false,
  isAigc: false,
};

/** The account's posting mode as the server reports it (publicAccount().tiktokPostMode). */
export function postModeOf(account) {
  const m = account?.tiktokPostMode;
  if (m && typeof m === "object") return m;
  return { mode: "inbox", requested: "inbox", fallback: false, message: null };
}
export const isDirect = (account) => postModeOf(account).mode === "direct";
export const isBusiness = (account) => postModeOf(account).mode === "business";

/** TikTok Accounts API: caption limit and minimum video length (publish endpoint). */
export const TT_BIZ_CAPTION_MAX = 2200;
export const TT_BIZ_PUBLIC_NOTE =
  "Posts publicly to this TikTok account through the TikTok Accounts API once approved. TikTok allows 15 API posts per day per account. It can take a few minutes for TikTok to download and process the video.";

/**
 * Editor state from a saved variant. Business API mode: comments, duets and stitches default to
 * allowed (TikTok's own default); Direct Post: everything off by default (Content Sharing Guidelines).
 */
export function ttOptionsFromVariant(v, mode = null) {
  const o = v?.options?.tiktok ?? {};
  const allow = (k) => (mode === "business" ? o[k] !== false : o[k] === true);
  return {
    ...DEFAULT_TT,
    privacyLevel: typeof o.privacyLevel === "string" ? o.privacyLevel : "",
    allowComment: allow("allowComment"),
    allowDuet: allow("allowDuet"),
    allowStitch: allow("allowStitch"),
    commercialContent: o.commercialContent === true,
    yourBrand: o.yourBrand === true,
    brandedContent: o.brandedContent === true,
    isAigc: o.isAigc === true,
  };
}

/** options.tiktok for a Business API (public) post. */
export function ttBusinessPayload(tt) {
  return {
    allowComment: tt.allowComment === true,
    allowDuet: tt.allowDuet === true,
    allowStitch: tt.allowStitch === true,
    yourBrand: tt.yourBrand === true,
    brandedContent: tt.brandedContent === true,
    commercialContent: tt.yourBrand === true || tt.brandedContent === true,
    isAigc: tt.isAigc === true,
  };
}

/** Why a Business API post can't be approved yet. */
export function ttBusinessIssues(tt, { creator, creatorError, media, text } = {}) {
  const out = [];
  if (creatorError) out.push(`TikTok: ${creatorError}`);
  if (String(text ?? "").length > TT_BIZ_CAPTION_MAX)
    out.push(`TikTok: captions can be at most ${TT_BIZ_CAPTION_MAX} characters.`);
  const v = (media ?? []).find((m) => m.type === "video");
  const ms = v?.durationMs ?? v?.duration_ms;
  if (typeof ms === "number" && ms < 3000)
    out.push("TikTok: videos must be at least 3 seconds long.");
  const d = durationIssue(media, creator);
  if (d) out.push(d);
  return out;
}

/** options.tiktok for the API (only for accounts in Direct Post mode). */
export function ttOptionsPayload(tt) {
  const commercial = tt.commercialContent === true;
  return {
    ...(tt.privacyLevel ? { privacyLevel: tt.privacyLevel } : {}),
    allowComment: tt.allowComment === true,
    allowDuet: tt.allowDuet === true,
    allowStitch: tt.allowStitch === true,
    commercialContent: commercial,
    yourBrand: commercial && tt.yourBrand === true,
    brandedContent: commercial && tt.brandedContent === true,
    isAigc: tt.isAigc === true,
  };
}

/** Privacy choices to offer: the creator's options, minus "Only me" while Branded content is on. */
export function privacyChoices(tt, creator) {
  return (creator?.privacyLevelOptions ?? []).map((v) => ({
    value: v,
    label: TT_PRIVACY_LABELS[v] ?? v,
    disabled: v === "SELF_ONLY" && tt.commercialContent && tt.brandedContent,
    title:
      v === "SELF_ONLY" && tt.commercialContent && tt.brandedContent
        ? TT_BRANDED_PRIVATE_HINT
        : undefined,
  }));
}

/**
 * Why a Direct Post can't be approved yet (empty when it can). creator is the Query Creator Info
 * result (null while loading); an error loading it blocks too.
 */
export function ttIssues(tt, { creator, creatorError, media } = {}) {
  const out = [];
  if (creatorError) out.push(`TikTok: ${creatorError}`);
  if (!tt.privacyLevel) out.push("TikTok: choose who can view this post.");
  else if (creator && !creator.privacyLevelOptions.includes(tt.privacyLevel))
    out.push("TikTok: that visibility isn't available for this account. Choose another.");
  if (tt.commercialContent && !tt.yourBrand && !tt.brandedContent)
    out.push(`TikTok: ${TT_DISCLOSURE_HINT}`);
  if (tt.commercialContent && tt.brandedContent && tt.privacyLevel === "SELF_ONLY")
    out.push(`TikTok: ${TT_BRANDED_PRIVATE_HINT}`);
  const d = durationIssue(media, creator);
  if (d) out.push(d);
  return out;
}

export function durationIssue(media, creator) {
  const v = (media ?? []).find((m) => m.type === "video");
  const ms = v?.durationMs ?? v?.duration_ms;
  const max = creator?.maxVideoPostDurationSec;
  if (typeof ms !== "number" || typeof max !== "number") return null;
  return ms / 1000 > max
    ? `TikTok: this video is ${Math.ceil(ms / 1000)} seconds long; this account can post videos up to ${max} seconds.`
    : null;
}

/** How the content will be labeled on TikTok, per the guidelines. */
export function commercialLabel(tt) {
  if (!tt.commercialContent) return null;
  if (tt.brandedContent) return "Your photo/video will be labeled as 'Paid partnership'";
  if (tt.yourBrand) return "Your photo/video will be labeled as 'Promotional content'";
  return null;
}

/** The consent declaration shown before Approve. */
export function declaration(tt) {
  return tt.commercialContent && tt.brandedContent
    ? { lead: "By posting, you agree to TikTok's", links: ["bc", "music"] }
    : { lead: "By posting, you agree to TikTok's", links: ["music"] };
}

/** Status label for a published/inbox card or variant. */
export function inboxLabel(status) {
  return status === "inbox" ? TT_INBOX_LABEL : null;
}
