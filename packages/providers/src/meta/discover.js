import { ProviderError } from "../lib/http.js";
import { createGraph } from "./graph.js";
import { usesInstagramLogin } from "./instagram.js";

/**
 * Instagram collectors for Trends and Influencers (free; Graph API rate limits apply).
 * Verified 2026-10-23 (docs/PLATFORM-NOTES.md):
 *  - Hashtag Search (GET /ig_hashtag_search, /{hashtag-id}/top_media|recent_media) is "Available
 *    for the Instagram API with Facebook Login" and needs the Instagram Public Content Access
 *    feature (App Review + business verification) and instagram_basic. Max 30 unique hashtags per
 *    IG user per 7 days; requesting top_media counts too. `username` cannot be requested on
 *    hashtag media, so hashtag posts have no author.
 *  - Business Discovery (GET /{ig-user-id}?fields=business_discovery.username(x){...}) needs
 *    instagram_basic, instagram_manage_insights, pages_read_engagement; Facebook Login. Only
 *    Business/Creator accounts, no age-gated ones. Only fields marked Public are requested.
 *  - Both are subject to Platform Rate Limits (not Instagram BUC limits).
 * Instagram Login (graph.instagram.com) is not listed for either, so those accounts are refused.
 */
export const IG_HASHTAG_WEEKLY_MAX = 30;
const HASHTAG_MEDIA_FIELDS =
  "id,caption,comments_count,like_count,media_type,media_url,permalink,timestamp";
const BD_MEDIA_FIELDS =
  "id,caption,comments_count,like_count,view_count,media_type,media_url,thumbnail_url,permalink,timestamp";
const BD_USER_FIELDS = "id,username,biography,followers_count,media_count,website";

export const FACEBOOK_LOGIN_ONLY =
  "Instagram hashtag search and Business Discovery only work with the Facebook Login connector. Connect this Instagram account through Meta (Facebook Login) to use them.";

function graph(ac) {
  if (usesInstagramLogin(ac)) {
    throw new ProviderError(FACEBOOK_LOGIN_ONLY, { provider: "instagram", kind: "permission" });
  }
  return createGraph({ http: ac.http, appSecret: ac.app.clientSecret, provider: "instagram" });
}

/** "#Cold Foam!" -> "coldfoam" (Instagram hashtags are letters, digits and underscores). */
export const normalizeHashtag = (term) =>
  String(term)
    .toLowerCase()
    .replace(/^#/, "")
    .replace(/[^\p{L}\p{N}_]/gu, "");

const mapMedia = (m) => ({
  externalId: m.id,
  text: m.caption ?? "",
  postedAt: m.timestamp ?? null,
  url: m.permalink ?? null,
  views: m.view_count ?? null,
  likes: m.like_count ?? null,
  comments: m.comments_count ?? null,
  isVideo: m.media_type === "VIDEO",
  mediaUrl: (m.media_type === "VIDEO" ? m.thumbnail_url : m.media_url) ?? m.thumbnail_url ?? null,
});

export async function hashtagId(ac, hashtag) {
  const data = await graph(ac).get("/ig_hashtag_search", {
    token: ac.tokens.accessToken,
    operation: "ig.hashtag_search",
    query: { user_id: ac.account.externalId, q: hashtag },
  });
  return data.data?.[0]?.id ?? null;
}

/** Most popular public media for a hashtag (no authors: `username` is not available). */
export async function hashtagTopMedia(ac, id, { limit = 25 } = {}) {
  const data = await graph(ac).get(`/${id}/top_media`, {
    token: ac.tokens.accessToken,
    operation: "ig.hashtag_top_media",
    query: {
      user_id: ac.account.externalId,
      fields: HASHTAG_MEDIA_FIELDS,
      limit: Math.max(1, Math.min(50, limit)),
    },
  });
  return (data.data ?? []).map(mapMedia);
}

/** Public profile + recent media of another Business/Creator account, by username. */
export async function businessDiscovery(ac, username, { mediaLimit = 12 } = {}) {
  const u = String(username).replace(/^@/, "").trim().toLowerCase();
  if (!/^[a-z0-9._]{1,30}$/.test(u)) {
    throw new ProviderError(`“${username}” is not a valid Instagram username.`, {
      provider: "instagram",
      kind: "invalid",
    });
  }
  const n = Math.max(1, Math.min(50, mediaLimit));
  const data = await graph(ac).get(`/${ac.account.externalId}`, {
    token: ac.tokens.accessToken,
    operation: "ig.business_discovery",
    query: {
      fields: `business_discovery.username(${u}){${BD_USER_FIELDS},media.limit(${n}){${BD_MEDIA_FIELDS}}}`,
    },
  });
  const bd = data.business_discovery;
  if (!bd) return null;
  return {
    externalId: bd.id,
    name: bd.username,
    handle: bd.username,
    bio: bd.biography ?? null,
    url: bd.website ?? null,
    followers: bd.followers_count ?? null,
    postCount: bd.media_count ?? null,
    posts: (bd.media?.data ?? []).map((m) => ({
      ...mapMedia(m),
      url: m.permalink ?? `https://www.instagram.com/${bd.username}/`,
    })),
  };
}
