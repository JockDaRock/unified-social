import { ProviderError } from "../lib/http.js";
import { createXClient } from "./client.js";
import { X_PRICES } from "./pricing.js";

/**
 * X collectors for Trends and Influencers. All billed (pay-per-use), so every call goes through
 * the spend guard first and records what X returned afterwards. Endpoints and limits
 * (docs/PLATFORM-NOTES.md, checked 2026-10-23):
 *  - GET /2/tweets/search/recent   max_results 10..100, query <= 512 chars (self-serve),
 *    sort_order recency|relevancy, 450/15min per app, 300/15min per user. Posts: Read $0.005/post.
 *  - GET /2/tweets/counts/recent   last 7 days, granularity minute|hour|day, 300/15min per app.
 *    Counts: Recent $0.005 per request.
 *  - GET /2/users/by/username/:u   300/15min per app, 900/15min per user. User: Read $0.010.
 *  - GET /2/users/:id/tweets       max_results 5..100. Posts: Read $0.005/post (not an owned read).
 * Expanded authors (includes.users) are recorded at User: Read, conservatively: it is
 * UNVERIFIED whether X bills expansions as separate resources.
 */
export const X_QUERY_MAX = 512;
const TWEET_FIELDS = "created_at,public_metrics,author_id,attachments";
const USER_FIELDS = "username,name,description,location,public_metrics,profile_image_url";
const MEDIA_FIELDS = "preview_image_url,url,type";
const clampResults = (n, min = 10) => Math.max(min, Math.min(100, Math.floor(n || min)));

/** "#ColdFoam" -> "#ColdFoam", "cold foam" -> "\"cold foam\"", plus no retweets. */
export function buildQuery(term) {
  const t = String(term).trim().replace(/"/g, "");
  const core = /^[#@$]\S+$/.test(t) || !/\s/.test(t) ? t : `"${t}"`;
  return `${core} -is:retweet`.slice(0, X_QUERY_MAX);
}

/** Worst-case cost of one topic-term refresh: counts request + posts + one author per post. */
export function estimateTermRefresh(maxResults = 10) {
  const n = clampResults(maxResults);
  return round(X_PRICES.countsRecent + n * X_PRICES.postRead + n * X_PRICES.userRead);
}
/** Worst-case cost of looking up one creator and reading their recent posts. */
export function estimateCreatorLookup(postCount = 10) {
  return round(X_PRICES.userRead + clampResults(postCount, 5) * X_PRICES.postRead);
}
const round = (n) => Math.round(n * 10000) / 10000;

const mapUser = (u) =>
  u && {
    externalId: u.id,
    name: u.name ?? u.username,
    handle: u.username,
    bio: u.description ?? null,
    location: u.location ?? null,
    followers: u.public_metrics?.followers_count ?? null,
    postCount: u.public_metrics?.tweet_count ?? null,
    avatarUrl: u.profile_image_url ?? null,
  };

function mapPost(p, users, media) {
  const u = users.find((x) => x.id === p.author_id);
  const m = (p.attachments?.media_keys ?? [])
    .map((k) => media.find((x) => x.media_key === k))
    .find(Boolean);
  const pm = p.public_metrics ?? {};
  return {
    externalId: p.id,
    text: p.text ?? "",
    postedAt: p.created_at ?? null,
    url: u ? `https://x.com/${u.username}/status/${p.id}` : `https://x.com/i/status/${p.id}`,
    views: pm.impression_count ?? null,
    likes: pm.like_count ?? null,
    comments: pm.reply_count ?? null,
    reposts: pm.retweet_count ?? null,
    mediaUrl: m ? (m.type === "photo" ? m.url : m.preview_image_url) : null,
    isVideo: m ? m.type !== "photo" : false,
    author: mapUser(u) ?? { externalId: p.author_id },
  };
}

/** Daily post counts for the last 7 days (one billed request). */
export async function countRecent(ac, term) {
  const x = createXClient(ac);
  const res = await x.call({
    path: "/tweets/counts/recent",
    operation: "tweets.counts.recent",
    query: { query: buildQuery(term), granularity: "day" },
    cost: { op: "trends.counts_recent", usd: X_PRICES.countsRecent },
  });
  x.record({ op: "trends.counts_recent", units: 1, unitCost: X_PRICES.countsRecent });
  const series = (res.data?.data ?? []).map((b) => ({ start: b.start, count: b.tweet_count ?? 0 }));
  const total = res.data?.meta?.total_tweet_count ?? series.reduce((s, b) => s + (b.count ?? 0), 0);
  return { total, series };
}

/** Most relevant recent posts for a term, with their authors. */
export async function searchRecent(
  ac,
  term,
  { maxResults = 10, op = "trends.search_recent" } = {},
) {
  const x = createXClient(ac);
  const n = clampResults(maxResults);
  const res = await x.call({
    path: "/tweets/search/recent",
    operation: "tweets.search.recent",
    query: {
      query: buildQuery(term),
      max_results: n,
      sort_order: "relevancy",
      "tweet.fields": TWEET_FIELDS,
      expansions: "author_id,attachments.media_keys",
      "user.fields": USER_FIELDS,
      "media.fields": MEDIA_FIELDS,
    },
    cost: { op, usd: n * X_PRICES.postRead + n * X_PRICES.userRead },
  });
  const posts = res.data?.data ?? [];
  const users = res.data?.includes?.users ?? [];
  const media = res.data?.includes?.media ?? [];
  x.record({ op, units: posts.length, unitCost: X_PRICES.postRead });
  if (users.length)
    x.record({
      op: `${op}.users_expansion`,
      units: users.length,
      unitCost: X_PRICES.userRead,
      detail: { conservative: true },
    });
  return posts.map((p) => mapPost(p, users, media));
}

/** A creator by @username plus their recent posts (billed). */
export async function lookupCreator(ac, username, { postCount = 10 } = {}) {
  const x = createXClient(ac);
  const handle = String(username).replace(/^@/, "").trim();
  if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) {
    throw new ProviderError(`“${username}” is not a valid X username.`, {
      provider: "x",
      kind: "invalid",
    });
  }
  const u = await x.call({
    path: `/users/by/username/${handle}`,
    operation: "users.by_username",
    query: { "user.fields": USER_FIELDS },
    cost: { op: "influencers.user_lookup", usd: estimateCreatorLookup(postCount) },
  });
  x.record({ op: "influencers.user_lookup", units: 1, unitCost: X_PRICES.userRead });
  const user = u.data?.data;
  if (!user) return null;
  const posts = await creatorPosts(ac, user.id, { postCount, x, user });
  return { ...mapUser(user), posts };
}

/** Recent original posts of an X user (billed per post). */
export async function creatorPosts(
  ac,
  userId,
  { postCount = 10, x = createXClient(ac), user } = {},
) {
  const n = clampResults(postCount, 5);
  const res = await x.call({
    path: `/users/${userId}/tweets`,
    operation: "users.tweets",
    query: {
      max_results: n,
      exclude: "retweets,replies",
      "tweet.fields": TWEET_FIELDS,
      expansions: "attachments.media_keys",
      "media.fields": MEDIA_FIELDS,
    },
    cost: { op: "influencers.user_posts", usd: n * X_PRICES.postRead },
  });
  const posts = res.data?.data ?? [];
  x.record({ op: "influencers.user_posts", units: posts.length, unitCost: X_PRICES.postRead });
  const users = user ? [user] : [];
  return posts.map((p) =>
    mapPost({ ...p, author_id: p.author_id ?? userId }, users, res.data?.includes?.media ?? []),
  );
}
