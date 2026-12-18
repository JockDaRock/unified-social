import { badRequest, notFound } from "./http-errors.js";
import { publicationMetrics } from "./post-metrics.js";

const iso = (d) => new Date(d).toISOString();
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
/** Board stage of a post status (matches the web board's columns). */
const STAGE = {
  suggested: "suggested",
  draft: "draft",
  pending: "draft",
  failed: "draft",
  approved: "approved",
  scheduled: "scheduled",
  publishing: "scheduled",
  published: "published",
  missed: "missed",
  cancelled: "cancelled",
};

/**
 * Campaigns: per-workspace planning groups (name, color, optional dates, brief, active/archived).
 * Posts join campaigns many-to-many (post_campaigns): a post can be in none, one or several, and
 * links can change at any time without touching the post's approval or schedule.
 * Analytics: a post in two campaigns counts fully in each (totals are not split).
 */
export function createCampaignsService({ db, audit, now }) {
  const row = (id) => db.prepare("SELECT * FROM campaigns WHERE id = ?").get(Number(id));
  const shape = (c) => ({
    id: c.id,
    workspaceId: c.workspace_id,
    name: c.name,
    color: c.color,
    startsOn: c.starts_on,
    endsOn: c.ends_on,
    brief: c.brief,
    status: c.status,
    createdBy: c.created_by,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
    counts: counts(c.id),
  });
  function counts(id) {
    const out = { total: 0, suggested: 0, draft: 0, approved: 0, scheduled: 0, published: 0 };
    for (const r of db
      .prepare(
        "SELECT p.status, COUNT(*) AS n FROM post_campaigns pc JOIN posts p ON p.id = pc.post_id WHERE pc.campaign_id = ? AND p.deleted_at IS NULL GROUP BY p.status",
      )
      .all(id)) {
      const k = STAGE[r.status] ?? r.status;
      out[k] = (out[k] ?? 0) + r.n;
      out.total += r.n;
    }
    return out;
  }
  const get = (id) => {
    const c = row(id);
    if (!c) throw notFound(`Campaign ${id} not found`);
    return c;
  };

  function validate(b, cur = {}) {
    const name = b.name ?? cur.name;
    if (!name || !String(name).trim()) throw badRequest("A campaign needs a name.");
    if (b.color != null && !COLOR.test(b.color))
      throw badRequest("color must be a hex color like #22d3ee.");
    for (const k of ["startsOn", "endsOn"])
      if (b[k] != null && b[k] !== "" && !DAY.test(b[k]))
        throw badRequest(`${k} must be a date like 2026-11-30.`);
    const s = b.startsOn !== undefined ? b.startsOn || null : (cur.starts_on ?? null);
    const e = b.endsOn !== undefined ? b.endsOn || null : (cur.ends_on ?? null);
    if (s && e && e < s) throw badRequest("The end date is before the start date.");
    if (b.status != null && !["active", "archived"].includes(b.status))
      throw badRequest('status must be "active" or "archived".');
    return { name: String(name).trim(), s, e };
  }

  /** @param {{ workspaceId: number, status?: 'active'|'archived'|'all' }} o */
  function list({ workspaceId, status = "active" } = {}) {
    const rows =
      status === "all"
        ? db
            .prepare(
              "SELECT * FROM campaigns WHERE workspace_id = ? ORDER BY status, name COLLATE NOCASE",
            )
            .all(workspaceId)
        : db
            .prepare(
              "SELECT * FROM campaigns WHERE workspace_id = ? AND status = ? ORDER BY name COLLATE NOCASE",
            )
            .all(workspaceId, status);
    return rows.map(shape);
  }

  /** One campaign with its posts (id, status, content, platforms, times). */
  function detail(id) {
    const c = shape(get(id));
    const posts = db
      .prepare(
        `SELECT p.id, p.status, p.content, p.scheduled_at, p.publish_mode, p.origin, p.updated_at,
                (SELECT GROUP_CONCAT(DISTINCT a.platform) FROM post_variants v JOIN social_accounts a ON a.id = v.account_id WHERE v.post_id = p.id) AS platforms,
                (SELECT MIN(pub.published_at) FROM post_variants v JOIN publications pub ON pub.variant_id = v.id WHERE v.post_id = p.id) AS published_at
           FROM post_campaigns pc JOIN posts p ON p.id = pc.post_id
          WHERE pc.campaign_id = ? AND p.deleted_at IS NULL ORDER BY COALESCE(p.scheduled_at, p.updated_at)`,
      )
      .all(c.id)
      .map((p) => ({
        id: p.id,
        status: p.status,
        stage: STAGE[p.status] ?? p.status,
        content: p.content,
        scheduledAt: p.scheduled_at,
        publishMode: p.publish_mode,
        publishedAt: p.published_at,
        origin: p.origin,
        platforms: p.platforms ? p.platforms.split(",") : [],
      }));
    return { ...c, posts };
  }

  function create(b, principal, workspaceId) {
    const { name, s, e } = validate(b);
    const t = iso(now());
    const id = Number(
      db
        .prepare(
          "INSERT INTO campaigns (workspace_id, name, color, starts_on, ends_on, brief, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          workspaceId,
          name,
          b.color ?? "#22d3ee",
          s,
          e,
          b.brief ?? "",
          b.status ?? "active",
          principal.actor,
          t,
          t,
        ).lastInsertRowid,
    );
    audit({
      actor: principal.actor,
      action: "campaign.create",
      resource: `campaign:${id}`,
      detail: { name },
    });
    return detail(id);
  }

  function update(id, b, principal) {
    const cur = get(id);
    const { name, s, e } = validate(b, cur);
    db.prepare(
      "UPDATE campaigns SET name = ?, color = ?, starts_on = ?, ends_on = ?, brief = ?, status = ?, updated_at = ? WHERE id = ?",
    ).run(
      name,
      b.color ?? cur.color,
      s,
      e,
      b.brief ?? cur.brief,
      b.status ?? cur.status,
      iso(now()),
      cur.id,
    );
    audit({
      actor: principal.actor,
      action:
        b.status && b.status !== cur.status
          ? `campaign.${b.status === "archived" ? "archive" : "unarchive"}`
          : "campaign.update",
      resource: `campaign:${cur.id}`,
      detail: { fields: Object.keys(b) },
    });
    return detail(cur.id);
  }

  /** Owner-only. Removes the campaign and its links; the posts themselves are untouched. */
  function remove(id, principal) {
    const cur = get(id);
    const n = db
      .prepare("SELECT COUNT(*) FROM post_campaigns WHERE campaign_id = ?")
      .pluck()
      .get(cur.id);
    // Audit first: after the delete the resource no longer resolves to a workspace.
    audit({
      actor: principal.actor,
      action: "campaign.delete",
      resource: `campaign:${cur.id}`,
      workspaceId: cur.workspace_id,
      detail: { name: cur.name, postsUnlinked: n },
    });
    db.prepare("DELETE FROM campaigns WHERE id = ?").run(cur.id);
    return { ok: true, id: cur.id, postsUnlinked: n };
  }

  /**
   * Combined analytics of the campaign's published posts across platforms, from the stored
   * post-level metric snapshots (latest lifetime value per publication). A post that is in two
   * campaigns counts fully in each.
   */
  function analytics(id) {
    const c = get(id);
    const pubs = db
      .prepare(
        `SELECT pub.id, pub.url, pub.published_at, v.post_id, a.platform
           FROM post_campaigns pc JOIN post_variants v ON v.post_id = pc.post_id
           JOIN publications pub ON pub.variant_id = v.id JOIN social_accounts a ON a.id = v.account_id
          WHERE pc.campaign_id = ? AND pub.published_at IS NOT NULL`,
      )
      .all(c.id);
    const metricsOf = publicationMetrics(db);
    const per = {};
    const items = pubs.map((p) => {
      const { views, engagements } = metricsOf(p.id);
      const b = (per[p.platform] ??= {
        platform: p.platform,
        publications: 0,
        views: null,
        engagements: null,
      });
      b.publications += 1;
      if (views != null) b.views = (b.views ?? 0) + views;
      if (engagements != null) b.engagements = (b.engagements ?? 0) + engagements;
      return {
        publicationId: p.id,
        postId: p.post_id,
        platform: p.platform,
        url: p.url,
        publishedAt: p.published_at,
        views,
        engagements,
      };
    });
    const platforms = Object.values(per).map((b) => ({
      ...b,
      engRate: b.views && b.engagements != null ? (b.engagements / b.views) * 100 : null,
    }));
    const sum = (k) => {
      const v = platforms.map((b) => b[k]).filter((x) => x != null);
      return v.length ? v.reduce((n, x) => n + x, 0) : null;
    };
    const views = sum("views");
    const engagements = sum("engagements");
    return {
      campaignId: c.id,
      publishedPosts: new Set(pubs.map((p) => p.post_id)).size,
      publications: pubs.length,
      totals: {
        views,
        engagements,
        engRate: views && engagements != null ? (engagements / views) * 100 : null,
      },
      platforms,
      items,
      notes: [
        "Views are impressions where the platform reports them (X impression_count, LinkedIn impressions) and views for Meta (which replaced impressions).",
        "Totals use each publication's latest synced lifetime counts. A post in more than one campaign counts fully in each campaign.",
      ],
    };
  }

  return { list, detail, create, update, remove, analytics, row };
}
