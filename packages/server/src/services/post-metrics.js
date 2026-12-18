/**
 * Post-level performance from the stored metric snapshots (normalized names per platform), shared
 * by campaign analytics and Analytics > By user so both count a post the same way.
 *  - views: impressions where the platform reports them (X impression_count, LinkedIn
 *    impressions), views for Meta / TikTok / YouTube (YouTube: view_count).
 *  - engagements: the platform's single total when it reports one, otherwise the sum of the parts.
 * Each value is the publication's latest synced lifetime count; null when nothing is synced yet.
 */

/** Post-level metric names (latest lifetime value per publication) that count as views. */
export const VIEW_METRICS = [
  "impression_count",
  "views",
  "impressions",
  "post_media_view",
  "view_count",
];
/** Single "total engagement" metrics; when none is reported the parts below are summed. */
export const ENG_TOTAL = ["total_interactions", "engagements", "post_engagements"];
export const ENG_PARTS = [
  "like_count",
  "retweet_count",
  "reply_count",
  "quote_count",
  "likes",
  "comments",
  "shares",
  "saved",
  "comment_count",
];

/** engagements ÷ views × 100, or null when it can't be computed. */
export const engRate = (views, engagements) =>
  views && engagements != null ? (engagements / views) * 100 : null;

/** @returns {(publicationId: number) => { views: number|null, engagements: number|null }} */
export function publicationMetrics(db) {
  const latestStmt = db.prepare(
    `SELECT metric, value FROM metric_snapshots m
      WHERE target_type = 'post' AND target_id = ?
        AND date = (SELECT MAX(date) FROM metric_snapshots x WHERE x.target_type = 'post' AND x.target_id = m.target_id AND x.metric = m.metric)`,
  );
  return (publicationId) => {
    const m = Object.fromEntries(latestStmt.all(publicationId).map((r) => [r.metric, r.value]));
    const vk = VIEW_METRICS.find((k) => m[k] != null);
    const ek = ENG_TOTAL.find((k) => m[k] != null);
    const parts = ENG_PARTS.filter((k) => m[k] != null);
    return {
      views: vk ? m[vk] : null,
      engagements: ek ? m[ek] : parts.length ? parts.reduce((n, k) => n + m[k], 0) : null,
    };
  };
}

/** Add a nullable number to a nullable running total. */
export const addN = (total, v) => (v == null ? total : (total ?? 0) + v);
