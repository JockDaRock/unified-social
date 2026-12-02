import { notFound, badRequest } from "./http-errors.js";
import { addN, engRate, publicationMetrics } from "./post-metrics.js";

const DAY_MS = 86400_000;
/** Post statuses after an approval (a post edited after approval goes back to draft). */
const OUTCOME = {
  published: "published",
  scheduled: "scheduled",
  publishing: "scheduled",
  failed: "failed",
  missed: "failed",
  approved: "held",
  cancelled: "cancelled",
};
const emptyCounts = () => ({
  approved: 0,
  published: 0,
  scheduled: 0,
  failed: 0,
  held: 0,
  cancelled: 0,
  created: 0,
});

/**
 * Analytics > By user: performance of posts by the person responsible for publishing them.
 *
 * Responsible = the user who last approved the post (Approve applies publish now / schedule;
 * migration 022 `approved_by_user_id`). If no approver is recorded, whoever hit publish now /
 * schedule (`published_by_user_id`). For scheduled posts that is the approver, never the job
 * runner. Personal API/MCP tokens count as their user; workspace agent keys can't approve, so they
 * are never responsible. Posts nobody can be attributed to are grouped as "Unknown".
 *
 * Posts edited back to draft (Suggested/Draft/Pending) don't count for anyone: editing voids the
 * approval, and re-approving credits whoever approves it then.
 * Workspace agent-key drafts are credited to the installation owner as creator (`created`).
 *
 * Period: a post is in the period when its activity time falls in it: its first publication time
 * if published, otherwise when publish now / schedule was applied, otherwise its approval time.
 * Metrics are each publication's latest synced lifetime counts (same rules as campaigns).
 */
export function createUserAnalyticsService({ db, users, now }) {
  const ownerId = () => users.ownerId();

  function period(days) {
    const d = days == null ? 30 : Number(days);
    if (!Number.isInteger(d) || d < 1 || d > 3650)
      throw badRequest("days must be a whole number from 1 to 3650.");
    const end = new Date(now().getTime());
    const from = new Date(end.getTime() - d * DAY_MS);
    return { days: d, from: from.toISOString(), to: end.toISOString() };
  }

  /** Posts in the workspace that someone approved (or published/scheduled), with activity time. */
  function attributedPosts(workspaceId, { from, to }) {
    return db
      .prepare(
        `SELECT p.*,
                COALESCE(p.approved_by_user_id, p.published_by_user_id) AS responsible_user_id,
                (SELECT MIN(pub.published_at) FROM post_variants v JOIN publications pub ON pub.variant_id = v.id
                  WHERE v.post_id = p.id AND pub.published_at IS NOT NULL) AS first_published_at,
                (SELECT GROUP_CONCAT(DISTINCT a.platform) FROM post_variants v JOIN social_accounts a ON a.id = v.account_id
                  WHERE v.post_id = p.id) AS platforms
           FROM posts p
          WHERE p.workspace_id = ?
            -- Edited back to draft after approval: the approval no longer stands, so the post
            -- drops out of the approver's numbers (a later approval credits the new approver).
            AND p.status NOT IN ('suggested','draft','pending')
            AND (p.approved_at IS NOT NULL OR p.publish_requested_at IS NOT NULL
                 OR p.status IN ('approved','scheduled','publishing','published','failed','missed'))`,
      )
      .all(workspaceId)
      .map((p) => ({
        ...p,
        activity_at:
          p.first_published_at ?? p.publish_requested_at ?? p.approved_at ?? p.updated_at,
      }))
      .filter((p) => p.activity_at >= from && p.activity_at <= to);
  }

  const pubsStmt = () =>
    db.prepare(
      `SELECT pub.id, pub.url, pub.published_at, v.post_id, a.platform, a.handle, a.display_name
         FROM post_variants v JOIN publications pub ON pub.variant_id = v.id
         JOIN social_accounts a ON a.id = v.account_id
        WHERE v.post_id = ? AND pub.published_at IS NOT NULL ORDER BY pub.id`,
    );

  /** Who a bucket is: user info, their role in this workspace, or "Unknown". */
  function person(userId, workspaceId) {
    if (userId == null)
      return {
        userId: null,
        username: null,
        displayName: "Unknown",
        role: null,
        deleted: false,
        unknown: true,
      };
    const u = users.get(userId);
    if (!u)
      return {
        userId,
        username: null,
        displayName: `User ${userId}`,
        role: null,
        deleted: true,
        unknown: false,
      };
    return {
      userId: u.id,
      username: u.username,
      displayName: u.displayName,
      role: u.isOwner ? "owner" : users.roleIn(u.id, workspaceId),
      deleted: u.status === "deleted",
      unknown: false,
    };
  }

  /** Aggregate posts into per-user buckets (Map key: user id or "unknown"). */
  function aggregate(workspaceId, range) {
    const posts = attributedPosts(workspaceId, range);
    const metricsOf = publicationMetrics(db);
    const pubsOf = pubsStmt();
    const buckets = new Map();
    const bucket = (userId) => {
      const key = userId ?? "unknown";
      if (!buckets.has(key))
        buckets.set(key, {
          userId: userId ?? null,
          counts: emptyCounts(),
          actions: { now: 0, schedule: 0 },
          channels: { dashboard: 0, api: 0, mcp: 0 },
          publications: 0,
          postsWithMetrics: 0,
          views: null,
          engagements: null,
          platforms: {},
          posts: [],
        });
      return buckets.get(key);
    };
    for (const p of posts) {
      const b = bucket(p.responsible_user_id);
      const outcome = OUTCOME[p.status] ?? p.status;
      b.counts.approved += 1;
      if (b.counts[outcome] != null) b.counts[outcome] += 1;
      if (p.publish_action === "now" || p.publish_action === "schedule")
        b.actions[p.publish_action] += 1;
      const via = p.approved_via ?? p.published_via;
      if (via && b.channels[via] != null) b.channels[via] += 1;
      let views = null;
      let engagements = null;
      const pubs = pubsOf.all(p.id).map((x) => {
        const m = metricsOf(x.id);
        views = addN(views, m.views);
        engagements = addN(engagements, m.engagements);
        const pl = (b.platforms[x.platform] ??= {
          platform: x.platform,
          posts: new Set(),
          publications: 0,
          views: null,
          engagements: null,
        });
        pl.posts.add(p.id);
        pl.publications += 1;
        pl.views = addN(pl.views, m.views);
        pl.engagements = addN(pl.engagements, m.engagements);
        return {
          publicationId: x.id,
          platform: x.platform,
          account: x.handle ?? x.display_name,
          url: x.url,
          publishedAt: x.published_at,
          views: m.views,
          engagements: m.engagements,
        };
      });
      b.publications += pubs.length;
      if (views != null || engagements != null) b.postsWithMetrics += 1;
      b.views = addN(b.views, views);
      b.engagements = addN(b.engagements, engagements);
      b.posts.push({
        id: p.id,
        status: p.status,
        outcome,
        content: p.content,
        platforms: p.platforms ? p.platforms.split(",") : [],
        activityAt: p.activity_at,
        approvedAt: p.approved_at,
        approvedVia: p.approved_via,
        approvedBy: p.approved_by_user_id,
        publishedBy: p.published_by_user_id,
        publishAction: p.publish_action,
        publishVia: p.published_via,
        publishRequestedAt: p.publish_requested_at,
        scheduledAt: p.scheduled_at,
        publishedAt: p.first_published_at,
        createdBy: p.created_by_user_id,
        createdVia: p.created_via,
        origin: p.origin,
        attributionSource: p.attribution_source,
        views,
        engagements,
        engRate: engRate(views, engagements),
        publications: pubs,
      });
    }
    // Posts created in the period (by created_at): drafting activity, shown next to approvals.
    for (const r of db
      .prepare(
        "SELECT created_by_user_id AS uid, COUNT(*) AS n FROM posts WHERE workspace_id = ? AND created_at >= ? AND created_at <= ? AND created_by_user_id IS NOT NULL GROUP BY created_by_user_id",
      )
      .all(workspaceId, range.from, range.to))
      bucket(r.uid).counts.created += r.n;
    return buckets;
  }

  function shape(b, workspaceId, { withPosts = false, top = 3 } = {}) {
    const platforms = Object.values(b.platforms)
      .map((p) => ({
        platform: p.platform,
        posts: p.posts.size,
        publications: p.publications,
        views: p.views,
        engagements: p.engagements,
        engRate: engRate(p.views, p.engagements),
      }))
      .sort((x, y) => (y.views ?? -1) - (x.views ?? -1) || x.platform.localeCompare(y.platform));
    const byViews = [...b.posts]
      .filter((p) => p.views != null)
      .sort((x, y) => y.views - x.views || y.id - x.id);
    return {
      ...person(b.userId, workspaceId),
      counts: b.counts,
      actions: b.actions,
      channels: b.channels,
      publications: b.publications,
      postsWithMetrics: b.postsWithMetrics,
      totals: {
        views: b.views,
        engagements: b.engagements,
        engRate: engRate(b.views, b.engagements),
      },
      platforms,
      topPosts: byViews.slice(0, top).map(postSummary),
      ...(withPosts
        ? {
            posts: [...b.posts].sort((x, y) =>
              x.activityAt < y.activityAt ? 1 : x.activityAt > y.activityAt ? -1 : y.id - x.id,
            ),
          }
        : {}),
    };
  }
  const postSummary = (p) => ({
    id: p.id,
    content: p.content,
    platforms: p.platforms,
    outcome: p.outcome,
    publishedAt: p.publishedAt,
    views: p.views,
    engagements: p.engagements,
    engRate: p.engRate,
    url: p.publications.find((x) => x.url)?.url ?? null,
  });

  const NOTES = [
    "Responsible = the user who approved the post (Approve applies publish now or schedule). For scheduled posts that is the approver, not the job that publishes later. Personal API and MCP tokens count as their user; workspace agent keys can draft but never approve.",
    "A post is in the period by its first publication time, or (not yet published) by when it was approved or scheduled.",
    "Views are impressions where the platform reports them (X, LinkedIn) and views for Meta, TikTok and YouTube. Totals use each publication's latest synced lifetime counts; posts without synced metrics count in the post totals but not in views or engagement.",
    "Posts edited back to draft after approval don't count for anyone until they're approved again. Drafted counts workspace agent-key drafts for the owner.",
    "Unknown = posts approved before attribution was recorded whose approver isn't in the audit log.",
  ];

  /**
   * Comparison across users for a workspace and period: every workspace member and the owner
   * (zeros included), plus "Unknown" when some posts can't be attributed.
   */
  function byUser({ workspaceId, days } = {}) {
    const range = period(days);
    const buckets = aggregate(workspaceId, range);
    for (const m of users.membersOf(workspaceId))
      if (!buckets.has(m.id)) buckets.set(m.id, emptyBucket(m.id));
    const list = [...buckets.values()].map((b) => shape(b, workspaceId));
    list.sort(
      (x, y) =>
        Number(x.unknown) - Number(y.unknown) ||
        y.counts.approved - x.counts.approved ||
        (y.totals.views ?? -1) - (x.totals.views ?? -1) ||
        String(x.displayName).localeCompare(String(y.displayName)),
    );
    const all = [...buckets.values()].flatMap((b) => b.posts);
    const sum = (k) => list.reduce((n, u) => addN(n, u.totals[k]), null);
    const views = sum("views");
    const engagements = sum("engagements");
    const totals = emptyCounts();
    for (const u of list) for (const k of Object.keys(totals)) totals[k] += u.counts[k];
    return {
      workspaceId,
      days: range.days,
      from: range.from,
      to: range.to,
      totals: {
        ...totals,
        publications: list.reduce((n, u) => n + u.publications, 0),
        views,
        engagements,
        engRate: engRate(views, engagements),
      },
      users: list,
      topPosts: all
        .filter((p) => p.views != null)
        .sort((x, y) => y.views - x.views || y.id - x.id)
        .slice(0, 5)
        .map((p) => {
          const owner = p.approvedBy ?? p.publishedBy ?? null;
          return { ...postSummary(p), responsible: person(owner, workspaceId) };
        }),
      notes: NOTES,
    };
  }
  function emptyBucket(userId) {
    return {
      userId,
      counts: emptyCounts(),
      actions: { now: 0, schedule: 0 },
      channels: { dashboard: 0, api: 0, mcp: 0 },
      publications: 0,
      postsWithMetrics: 0,
      views: null,
      engagements: null,
      platforms: {},
      posts: [],
    };
  }

  /**
   * One user's posts and metrics in a workspace (`userId` "unknown" for unattributed posts).
   * A user is visible here only if they're the owner, have a role in this workspace, or are
   * responsible for posts in it, so ids from other workspaces don't reveal anyone.
   */
  function userDetail({ workspaceId, userId, days } = {}) {
    const range = period(days);
    const key = userId === "unknown" ? "unknown" : Number(userId);
    if (key !== "unknown" && !Number.isInteger(key))
      throw badRequest('userId must be a user id or "unknown".');
    const buckets = aggregate(workspaceId, range);
    let b = buckets.get(key);
    if (!b) {
      const visible =
        key !== "unknown" &&
        (key === ownerId() ||
          users.roleIn(key, workspaceId) != null ||
          db
            .prepare(
              "SELECT 1 FROM posts WHERE workspace_id = ? AND (approved_by_user_id = ? OR published_by_user_id = ? OR created_by_user_id = ?) LIMIT 1",
            )
            .get(workspaceId, key, key, key));
      if (!visible && key !== "unknown")
        throw notFound(`User ${userId} has no role or posts in this workspace.`);
      b = emptyBucket(key === "unknown" ? null : key);
    }
    return {
      workspaceId,
      days: range.days,
      from: range.from,
      to: range.to,
      ...shape(b, workspaceId, { withPosts: true, top: 5 }),
      notes: NOTES,
    };
  }

  return { byUser, userDetail };
}
