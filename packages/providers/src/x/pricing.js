/**
 * X API pay-per-use unit prices, copied from https://docs.x.com/x-api/getting-started/pricing
 * (checked 2026-10-21). Used ONLY for local estimates and the user's spending cap; X's own billing
 * in the Developer Console is authoritative (deduplication within a 24h UTC window means real
 * charges can be lower than these estimates).
 */
export const X_PRICES = {
  postRead: 0.005, // Posts: Read, per resource
  ownedRead: 0.001, // Owned Reads (/users/{id}/tweets, /users/{id}/mentions, ... when the user owns the app), per resource
  userRead: 0.01, // User: Read, per resource
  postCreate: 0.015, // Post: Create, per request
  postCreateWithUrl: 0.2, // Post: Create (with URL), per request
  countsRecent: 0.005, // Counts: Recent, per request (checked 2026-10-23)
  trends: 0.01, // Trends, per request (checked 2026-10-23; not used by the collectors yet)
  mediaUpload: 0, // NOT LISTED on the pricing page (unverified); estimated at $0 and recorded as unpriced
};

const URL_RE = /\bhttps?:\/\/\S+|\bwww\.\S+\.\S+/i;
export const hasUrl = (text = "") => URL_RE.test(text);

/** Estimated cost of creating a post. Replies are priced like normal posts (conservative; "summoned" is not assumed). */
export function estimatePostCreate(text) {
  return hasUrl(text)
    ? { unitCost: X_PRICES.postCreateWithUrl, op: "post.create_with_url" }
    : { unitCost: X_PRICES.postCreate, op: "post.create" };
}

/** Unit price for reading own timeline / mentions. */
export const timelineUnit = (ownedReads) => (ownedReads ? X_PRICES.ownedRead : X_PRICES.postRead);
