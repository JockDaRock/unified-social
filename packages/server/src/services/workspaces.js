import crypto from "node:crypto";
import { badRequest, conflict, notFound } from "./http-errors.js";

const COLORS = ["#7c5cff", "#10b981", "#f59e0b", "#ef4444", "#0ea5e9", "#ec4899", "#14b8a6"];
const newKey = () => crypto.randomBytes(32).toString("base64url");

/**
 * Workspaces: separate sets of accounts, posts, inbox, analytics, topics and audit events.
 *
 * - Developer apps (BYO Meta/X keys), the vault, AI settings and the X spending cap are per
 *   install and shared by all workspaces: one Meta app can connect Pages in many workspaces.
 * - Each workspace has its own agent (MCP) key in config.json (`workspaceAgentTokens`). An agent
 *   key reaches only its own workspace; only the owner token can switch between workspaces.
 *   The legacy `agentToken` is the Default workspace's key, so existing MCP setups keep working.
 */
export function createWorkspacesService({
  db,
  vault,
  config,
  connections,
  transfer,
  audit,
  persistConfig,
}) {
  const row = (id) => db.prepare("SELECT * FROM workspaces WHERE id = ?").get(Number(id)) ?? null;

  function view(r) {
    const n = (sql) => db.prepare(sql).pluck().get(r.id);
    return {
      id: r.id,
      name: r.name,
      color: r.color,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      accounts: n(
        "SELECT COUNT(*) FROM social_accounts WHERE id IN (SELECT account_id FROM account_members WHERE workspace_id = ?) AND status != 'disconnected'",
      ),
      posts: n("SELECT COUNT(*) FROM posts WHERE workspace_id = ?"),
    };
  }

  const list = () => db.prepare("SELECT * FROM workspaces ORDER BY id").all().map(view);
  const find = (id) => {
    const r = row(id);
    return r ? { id: r.id, name: r.name, color: r.color } : null;
  };
  function get(id) {
    const r = row(id);
    if (!r) throw notFound(`Workspace ${id} not found`);
    return view(r);
  }
  /** The workspace used when the owner sends no workspace header: the oldest one. */
  const defaultId = () => db.prepare("SELECT MIN(id) FROM workspaces").pluck().get();

  function cleanName(name, exceptId) {
    const n = String(name ?? "")
      .trim()
      .replace(/\s+/g, " ");
    if (!n) throw badRequest("Workspace name is required.");
    if (n.length > 60) throw badRequest("Workspace name must be 60 characters or fewer.");
    const dup = db
      .prepare("SELECT id FROM workspaces WHERE lower(name) = lower(?) AND id != ?")
      .get(n, exceptId ?? 0);
    if (dup) throw conflict(`A workspace named “${n}” already exists.`);
    return n;
  }
  const cleanColor = (c) => {
    if (c == null || c === "") return null;
    if (!/^#[0-9a-f]{6}$/i.test(c)) throw badRequest("color must look like #7c5cff");
    return c.toLowerCase();
  };

  /** Make sure every workspace has an agent key and no key outlives its workspace. */
  function ensureAgentKeys() {
    const keys = (config.workspaceAgentTokens ??= {});
    const ids = new Set(db.prepare("SELECT id FROM workspaces").pluck().all().map(String));
    let changed = false;
    for (const id of ids) {
      if (!keys[id]) {
        keys[id] = id === "1" && config.agentToken ? config.agentToken : newKey();
        changed = true;
      }
    }
    for (const id of Object.keys(keys)) {
      if (!ids.has(id)) {
        delete keys[id];
        changed = true;
      }
    }
    return changed;
  }

  /** One-time: carry the old single-workspace name (Settings) over to the Default workspace. */
  function adoptLegacyName() {
    const legacy = String(config.workspaceName ?? "").trim();
    if (!legacy) return false;
    const d = row(1);
    const taken = db
      .prepare("SELECT id FROM workspaces WHERE lower(name) = lower(?) AND id != 1")
      .get(legacy);
    if (d && d.name === "Default" && !taken && legacy.length <= 60)
      db.prepare("UPDATE workspaces SET name = ?, updated_at = ? WHERE id = 1").run(
        legacy,
        new Date().toISOString(),
      );
    config.workspaceName = "";
    return true;
  }

  function init() {
    const a = adoptLegacyName();
    const b = ensureAgentKeys();
    if (a || b) persistConfig();
  }

  function create({ name, color }, principal) {
    const n = cleanName(name);
    const count = db.prepare("SELECT COUNT(*) FROM workspaces").pluck().get();
    const info = db
      .prepare("INSERT INTO workspaces (name, color, updated_at) VALUES (?, ?, ?)")
      .run(n, cleanColor(color) ?? COLORS[count % COLORS.length], new Date().toISOString());
    const id = Number(info.lastInsertRowid);
    ensureAgentKeys();
    persistConfig();
    audit({
      actor: principal.actor,
      action: "workspace.create",
      resource: `workspace:${id}`,
      workspaceId: id,
      detail: { name: n },
    });
    return get(id);
  }

  function update(id, { name, color }, principal) {
    const r = row(id);
    if (!r) throw notFound(`Workspace ${id} not found`);
    const n = name === undefined ? r.name : cleanName(name, r.id);
    const c = color === undefined ? r.color : cleanColor(color);
    db.prepare("UPDATE workspaces SET name = ?, color = ?, updated_at = ? WHERE id = ?").run(
      n,
      c,
      new Date().toISOString(),
      r.id,
    );
    audit({
      actor: principal.actor,
      action: "workspace.update",
      resource: `workspace:${r.id}`,
      workspaceId: r.id,
      detail: { name: n, previousName: r.name, color: c },
    });
    return get(r.id);
  }

  /** Replace a workspace's agent key; MCP servers re-read config.json on every call. */
  function rotateAgentKey(id, principal) {
    const r = row(id);
    if (!r) throw notFound(`Workspace ${id} not found`);
    config.workspaceAgentTokens[String(r.id)] = newKey();
    if (r.id === 1) config.agentToken = config.workspaceAgentTokens["1"];
    persistConfig();
    audit({
      actor: principal.actor,
      action: "workspace.agent_key_rotate",
      resource: `workspace:${r.id}`,
      workspaceId: r.id,
    });
    return { ok: true };
  }

  /**
   * Delete a workspace and everything in it: accounts (tokens removed from the vault; X tokens
   * are revoked at X first, best effort), posts, inbox, analytics, topics, jobs, pending OAuth
   * discoveries, its audit events and its agent key. Developer apps are shared and kept.
   * Refuses to delete the last workspace and requires the exact name as confirmation.
   */
  // Typed confirmation: ignore surrounding spaces and curly vs straight quotes
  // (a keyboard types ' where the name may contain ’).
  function sameName(a, b) {
    const norm = (v) =>
      String(v ?? "")
        .trim()
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u201C\u201D]/g, '"');
    return norm(a) === norm(b);
  }

  async function remove(id, { confirmName, revoke = true } = {}, principal) {
    const r = row(id);
    if (!r) throw notFound(`Workspace ${id} not found`);
    if (db.prepare("SELECT COUNT(*) FROM workspaces").pluck().get() <= 1)
      throw conflict("You can't delete the last workspace. Create another one first.");
    if (sameName(confirmName, r.name) === false)
      throw badRequest(`To confirm, type the workspace name exactly: “${r.name}”.`);

    // Shared accounts (Duplicate to workspace…) stay connected in their other workspaces: drop
    // this workspace's links and hand accounts homed here to another member before deleting.
    const handedOver = transfer ? transfer.releaseWorkspace(r.id) : [];
    const live = db
      .prepare("SELECT id FROM social_accounts WHERE workspace_id = ? AND status != 'disconnected'")
      .pluck()
      .all(r.id);
    const revoked = [];
    for (const accountId of live) {
      try {
        const out = await connections.disconnect(accountId, { revoke });
        revoked.push({ accountId, revoked: out.revoked });
      } catch (err) {
        revoked.push({ accountId, error: err.message }); // tokens are still deleted below
      }
    }

    const secrets = [];
    const counts = {};
    const run = (key, sql, ...args) => {
      counts[key] = (counts[key] ?? 0) + db.prepare(sql).run(...args).changes;
    };
    const ACC = "SELECT id FROM social_accounts WHERE workspace_id = ?";
    const POSTS = "SELECT id FROM posts WHERE workspace_id = ?";
    const VARIANTS = `SELECT v.id FROM post_variants v WHERE v.post_id IN (${POSTS}) OR v.account_id IN (${ACC})`;
    db.transaction(() => {
      for (const s of db
        .prepare(
          "SELECT token_ref, refresh_token_ref FROM social_accounts WHERE workspace_id = ? AND (token_ref IS NOT NULL OR refresh_token_ref IS NOT NULL)",
        )
        .all(r.id))
        secrets.push(s.token_ref, s.refresh_token_ref);
      for (const d of db
        .prepare("SELECT secret_ref FROM oauth_discoveries WHERE workspace_id = ?")
        .all(r.id))
        secrets.push(d.secret_ref);
      run(
        "jobs",
        `DELETE FROM jobs WHERE json_extract(payload, '$.postId') IN (${POSTS})
           OR json_extract(payload, '$.accountId') IN (${ACC})
           OR json_extract(payload, '$.variantId') IN (${VARIANTS})`,
        r.id,
        r.id,
        r.id,
        r.id,
      );
      run(
        "metrics",
        `DELETE FROM metric_snapshots WHERE (target_type = 'account' AND target_id IN (${ACC}))
           OR (target_type = 'post' AND target_id IN (SELECT id FROM publications WHERE variant_id IN (${VARIANTS})))`,
        r.id,
        r.id,
        r.id,
      );
      run(
        "approvals",
        `DELETE FROM approvals WHERE (subject_type = 'post' AND subject_id IN (${POSTS}))
           OR (subject_type = 'reply_draft' AND subject_id IN (
             SELECT d.id FROM reply_drafts d JOIN inbox_items i ON i.id = d.inbox_item_id WHERE i.account_id IN (${ACC})))`,
        r.id,
        r.id,
      );
      run("posts", "DELETE FROM posts WHERE workspace_id = ?", r.id); // post_campaigns cascade
      run("campaigns", "DELETE FROM campaigns WHERE workspace_id = ?", r.id);
      run(
        "inbox",
        `DELETE FROM inbox_items WHERE account_id IN (${ACC})`, // reply drafts cascade
        r.id,
      );
      run("accounts", "DELETE FROM social_accounts WHERE workspace_id = ?", r.id);
      run("topics", "DELETE FROM topics WHERE workspace_id = ?", r.id);
      run("topics", "DELETE FROM trend_signals WHERE workspace_id = ?", r.id);
      run("topics", "DELETE FROM trend_ideas WHERE workspace_id = ?", r.id); // snapshots/posts cascade
      run("influencers", "DELETE FROM influencers WHERE workspace_id = ?", r.id);
      run("oauth", "DELETE FROM oauth_states WHERE workspace_id = ?", r.id);
      run("oauth", "DELETE FROM oauth_discoveries WHERE workspace_id = ?", r.id);
      run("auditEvents", "DELETE FROM audit_events WHERE workspace_id = ?", r.id);
      db.prepare("DELETE FROM linkedin_mention_pages WHERE workspace_id = ?").run(r.id);
      db.prepare("DELETE FROM workspaces WHERE id = ?").run(r.id);
      for (const s of secrets.filter(Boolean)) vault.delete(s);
    })();
    ensureAgentKeys();
    persistConfig();
    audit({
      actor: principal.actor,
      action: "workspace.delete",
      resource: `workspace:${r.id}`,
      workspaceId: null, // install-wide record that survives the workspace
      detail: {
        name: r.name,
        counts,
        revoked,
        handedOver,
        secretsDeleted: secrets.filter(Boolean).length,
      },
    });
    return { ok: true, deleted: { id: r.id, name: r.name }, counts, handedOver };
  }

  /** Which workspace an agent key belongs to (constant-time compare per key). */
  function workspaceForAgentKey(given) {
    if (!given) return null;
    const g = Buffer.from(given);
    for (const [id, key] of Object.entries(config.workspaceAgentTokens ?? {})) {
      const k = Buffer.from(String(key));
      if (k.length === g.length && crypto.timingSafeEqual(k, g)) return Number(id);
    }
    return null;
  }

  return {
    list,
    get,
    find,
    defaultId,
    create,
    update,
    remove,
    rotateAgentKey,
    init,
    ensureAgentKeys,
    workspaceForAgentKey,
  };
}
