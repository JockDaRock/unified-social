import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import {
  Database,
  backupBeforeMigrate,
  dbFile,
  loadConfig,
  migrate,
  openContext,
  verifyData,
  verifyDataFile,
} from "@unified-social/core";
import { buildServer } from "../src/index.js";

const PRE = "013_publish_mode_campaigns.sql";
const T = (h) => new Date(Date.UTC(2026, 10, 20, h, 0, 0)).toISOString();

/** A pre-feature (migration 013) database with realistic data. */
function seedPreFeature(file) {
  const db = new Database(file);
  db.pragma("foreign_keys = ON");
  migrate(db, { until: PRE });
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  run("INSERT OR IGNORE INTO workspaces (id, name, color) VALUES (1, 'Default', '#7c5cff')");
  run("INSERT INTO workspaces (id, name, color) VALUES (2, 'Client B', '#22c55e')");
  run("INSERT INTO workspaces (id, name, color) VALUES (5, 'Gap Ids', NULL)");
  const acct = (id, platform, ext, ws) =>
    run(
      "INSERT INTO social_accounts (id, platform, external_id, handle, display_name, status, workspace_id, meta) VALUES (?,?,?,?,?,'connected',?,'{}')",
      id,
      platform,
      ext,
      `${platform}-${ext}`,
      `${platform} ${ext}`,
      ws,
    );
  acct(3, "x", "42", 1);
  acct(4, "facebook", "PAGE1", 1);
  acct(9, "linkedin", "urn:li:organization:1", 2);
  const media = (id, ws) =>
    run(
      "INSERT INTO media_files (id, workspace_id, type, mime_type, name, size, sha256, created_by, created_at) VALUES (?,?, 'image', 'image/png', ?, 1234, ?, 'user', ?)",
      id,
      ws,
      `${id}.png`,
      `sha-${id}`,
      T(1),
    );
  media("m_aaa111", 1);
  media("m_bbb222", 1);
  media("m_ccc333", 2);
  const camp = (id, ws, name) =>
    run(
      "INSERT INTO campaigns (id, workspace_id, name, color, starts_on, ends_on, brief, status, created_by, created_at, updated_at) VALUES (?,?,?, '#f472b6', '2026-11-01', '2026-11-30', 'brief', 'active', 'user', ?, ?)",
      id,
      ws,
      name,
      T(2),
      T(2),
    );
  camp(10, 1, "Holiday launch");
  camp(11, 1, "Newsletter");
  camp(12, 2, "Client B spring");
  const post = (id, ws, status, at, mode, content) =>
    run(
      "INSERT INTO posts (id, workspace_id, status, origin, content, scheduled_at, publish_mode, created_at, updated_at) VALUES (?,?,?, 'user', ?,?,?,?,?)",
      id,
      ws,
      status,
      content,
      at,
      mode,
      T(3),
      T(3),
    );
  post(100, 1, "draft", null, null, "no campaigns");
  post(101, 1, "scheduled", T(16), "schedule", "one campaign, scheduled");
  post(102, 1, "scheduled", T(18), "schedule", "two campaigns, scheduled");
  post(103, 1, "approved", T(20), "schedule", "approved with time");
  post(104, 2, "published", null, "now", "client B published");
  post(107, 1, "suggested", null, null, "ai idea");
  const variant = (id, p, a, mediaJson) =>
    run(
      "INSERT INTO post_variants (id, post_id, account_id, text, media) VALUES (?,?,?,?,?)",
      id,
      p,
      a,
      "t",
      mediaJson,
    );
  variant(200, 100, 3, "[]");
  variant(201, 101, 3, JSON.stringify([{ type: "image", mediaId: "m_aaa111" }]));
  variant(
    202,
    102,
    4,
    JSON.stringify([
      { type: "image", mediaId: "m_bbb222" },
      { type: "image", mediaId: "m_aaa111" },
    ]),
  );
  variant(203, 103, 3, JSON.stringify([{ type: "image", path: "C:\\Users\\alex\\pic.png" }]));
  variant(204, 104, 9, JSON.stringify([{ type: "image", mediaId: "m_ccc333" }]));
  const link = (p, c) =>
    run(
      "INSERT INTO post_campaigns (post_id, campaign_id, added_by, added_at) VALUES (?,?, 'user', ?)",
      p,
      c,
      T(4),
    );
  link(101, 10);
  link(102, 10);
  link(102, 11);
  link(103, 11);
  link(104, 12);
  run(
    "INSERT INTO jobs (id, type, payload, run_at, state) VALUES (500, 'publish', ?, ?, 'queued'), (501, 'publish', ?, ?, 'queued')",
    JSON.stringify({ postId: 101 }),
    T(16),
    JSON.stringify({ postId: 102 }),
    T(18),
  );
  run(
    "INSERT INTO audit_events (actor, action, resource, workspace_id) VALUES ('user', 'post.schedule', 'post:101', 1)",
  );
  db.close();
}

const TABLES = [
  "workspaces",
  "social_accounts",
  "media_files",
  "campaigns",
  "posts",
  "post_variants",
  "post_campaigns",
  "jobs",
];
/** Columns added by 022_post_attribution.sql (backfilled from the audit log). */
const ATTRIBUTION_COLUMNS = [
  "created_by_user_id",
  "created_by_actor",
  "created_via",
  "approved_by_user_id",
  "approved_by_actor",
  "approved_at",
  "approved_via",
  "published_by_user_id",
  "published_by_actor",
  "published_via",
  "publish_action",
  "publish_requested_at",
  "attribution_source",
];
const snapshot = (db) =>
  Object.fromEntries(
    TABLES.map((t) => [
      t,
      db
        .prepare(`SELECT * FROM ${t} ORDER BY rowid`)
        .all()
        // Additive columns added after 013 must not fail historical fixture compares; every
        // other column (status, content, schedule, updated_at, ...) must be byte-identical.
        .map(({ duration_ms: _d, deleted_at: _del, mentions: _m, ...rest }) => {
          for (const c of ATTRIBUTION_COLUMNS) delete rest[c];
          return rest;
        }),
    ]),
  );

let dir;
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("users & roles migration is safe for existing data and access", () => {
  it("backs up, keeps every row/id/link/time/media ref, and old keys + owner session work the same", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "us-migsafe-"));
    const config = loadConfig(dir); // creates config.json with the owner token and agent keys
    const file = dbFile(dir);
    seedPreFeature(file);
    const before = new Database(file, { readonly: true });
    const snap = snapshot(before);
    const auditBefore = before
      .prepare("SELECT id, actor, action, resource, workspace_id FROM audit_events ORDER BY id")
      .all();
    before.close();
    const verifyBefore = verifyDataFile(file);

    // 1. Automatic backup before migrating, next to the database.
    const logs = [];
    const backup = await backupBeforeMigrate(file, { log: (l) => logs.push(l) });
    expect(backup).toMatch(/unified-social\.backup-.*-pre-migrate\.db$/);
    expect(path.dirname(backup)).toBe(dir);
    expect(logs.join("\n")).toContain(backup);
    const b = new Database(backup, { readonly: true });
    expect(snapshot(b)).toEqual(snap);
    expect(b.prepare("SELECT MAX(name) FROM schema_migrations").pluck().get()).toBe(PRE);
    b.close();

    // 2. Migrate (as `unified-social start` does) and compare everything.
    const ctx = openContext({ dataDir: dir });
    const applied = ctx.db
      .prepare("SELECT name FROM schema_migrations WHERE name > ?")
      .pluck()
      .all(PRE);
    expect(applied).toEqual([
      "014_users_roles.sql",
      "015_global_admin.sql",
      "016_admin_scoped.sql",
      "017_user_delete.sql",
      "018_media_duration.sql",
      "019_youtube_quota.sql",
      "020_tiktok_business.sql",
      "021_public_media_links.sql",
      "022_post_attribution.sql",
      "023_mcp_posts_ai_origin.sql",
      "024_oauth_reconnect.sql",
      "025_post_deleted_at.sql",
      "026_linkedin_mentions.sql",
    ]);
    expect(snapshot(ctx.db)).toEqual(snap);
    expect(
      ctx.db
        .prepare(
          "SELECT id, actor, action, resource, workspace_id FROM audit_events WHERE id <= ? ORDER BY id",
        )
        .all(auditBefore.at(-1).id),
    ).toEqual(auditBefore);
    expect(verifyData(ctx.db)).toEqual(verifyBefore);
    // Specific checks a human would ask about.
    expect(
      ctx.db
        .prepare("SELECT campaign_id FROM post_campaigns WHERE post_id = 102 ORDER BY 1")
        .pluck()
        .all(),
    ).toEqual([10, 11]);
    expect(
      ctx.db.prepare("SELECT COUNT(*) FROM post_campaigns WHERE post_id = 100").pluck().get(),
    ).toBe(0);
    expect(ctx.db.prepare("SELECT scheduled_at FROM posts WHERE id = 101").pluck().get()).toBe(
      T(16),
    );
    expect(
      JSON.parse(
        ctx.db.prepare("SELECT media FROM post_variants WHERE id = 202").pluck().get(),
      ).map((m) => m.mediaId),
    ).toEqual(["m_bbb222", "m_aaa111"]);
    // The owner exists, with no password needed.
    const ownerRow = ctx.db.prepare("SELECT * FROM users WHERE is_owner = 1").get();
    expect(ownerRow).toMatchObject({ username: "owner", password_hash: null, status: "active" });
    expect(ctx.db.prepare("SELECT COUNT(*) FROM users").pluck().get()).toBe(1);
    // Re-running is a no-op.
    expect(migrate(ctx.db)).toEqual([]);
    expect(await backupBeforeMigrate(file, { log: () => {} })).toBeNull();

    // 3. Old access paths authorize exactly the same things.
    const app = await buildServer({ ctx });
    const host = "127.0.0.1:4777";
    const as = (token, extra = {}) => ({ host, authorization: `Bearer ${token}`, ...extra });
    const get = (token, url, extra) =>
      app.inject({ method: "GET", url, headers: as(token, extra) });
    // Owner (loopback token, the #token= link the start command opens).
    expect(config.apiToken).toBe(ctx.config.apiToken);
    const ownerPosts = (await get(ctx.config.apiToken, "/v1/posts")).json();
    expect(ownerPosts.map((p) => p.id).sort()).toEqual([100, 101, 102, 103, 107]);
    const sched = (await get(ctx.config.apiToken, "/v1/posts/101")).json();
    expect(sched.scheduled_at).toBe(T(16));
    expect(sched.campaigns.map((c) => c.id)).toEqual([10]);
    expect(
      (await get(ctx.config.apiToken, "/v1/campaigns/10")).json().posts.map((p) => p.id),
    ).toEqual([101, 102]);
    expect((await get(ctx.config.apiToken, "/v1/settings")).statusCode).toBe(200);
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/v1/settings",
          headers: as(ctx.config.apiToken),
          payload: { ownerName: "Alex" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await get(ctx.config.apiToken, "/v1/posts", { "x-unified-social-workspace": "2" }))
        .json()
        .map((p) => p.id),
    ).toEqual([104]);
    // Agent keys: workspace 1 (legacy agentToken) and workspace 2's own key.
    const k1 = ctx.config.agentToken;
    const k2 = ctx.config.workspaceAgentTokens["2"];
    expect(k2).toBeTruthy();
    expect(
      (await get(k1, "/v1/posts"))
        .json()
        .map((p) => p.id)
        .sort(),
    ).toEqual([100, 101, 102, 103, 107]);
    expect((await get(k2, "/v1/posts")).json().map((p) => p.id)).toEqual([104]);
    expect((await get(k2, "/v1/posts", { "x-unified-social-workspace": "1" })).statusCode).toBe(
      403,
    );
    const d = await app.inject({
      method: "POST",
      url: "/v1/posts",
      headers: as(k1),
      payload: { content: "agent draft" },
    });
    expect(d.statusCode).toBe(201);
    const appr = await app.inject({
      method: "POST",
      url: "/v1/posts/100/approve",
      headers: as(k1),
      payload: { publish: "hold" },
    });
    expect(appr.statusCode).toBe(403);
    expect(appr.json().error).toBe("owner_only");
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: "/v1/posts/101",
          headers: as(k1),
          payload: { content: "x" },
        })
      ).statusCode,
    ).toBe(409);
    // Owner still approves.
    const ok = await app.inject({
      method: "POST",
      url: "/v1/posts/100/approve",
      headers: as(ctx.config.apiToken),
      payload: { publish: "hold" },
    });
    expect(ok.statusCode).toBe(200);
    await app.close();
    ctx.db.close();
  });

  it("a database at 015 with a global Admin converts to per-workspace Admin on 016", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "us-mig16-"));
    loadConfig(dir);
    const file = dbFile(dir);
    seedPreFeature(file);
    const db = new Database(file);
    db.pragma("foreign_keys = ON");
    migrate(db, { until: "015_global_admin.sql" });
    const t = "2026-11-06T00:00:00.000Z";
    // Installation-wide Admin under 015 (no memberships).
    db.prepare(
      "INSERT INTO users (id, username, password_hash, global_role, created_at, updated_at) VALUES (8, 'ada', 'x', 'admin', ?, ?)",
    ).run(t, t);
    // A 014-era per-workspace admin row that 015's code remapped to Publisher at read time.
    db.prepare(
      "INSERT INTO users (id, username, password_hash, created_at, updated_at) VALUES (7, 'legacy', 'x', ?, ?)",
    ).run(t, t);
    db.prepare(
      "INSERT INTO workspace_members (user_id, workspace_id, role, created_at, updated_at) VALUES (7, 2, 'admin', ?, ?)",
    ).run(t, t);
    // Ada already has an unrelated Publisher row in workspace 1; 016 must bump it to admin.
    db.prepare(
      "INSERT INTO workspace_members (user_id, workspace_id, role, created_at, updated_at) VALUES (8, 1, 'publisher', ?, ?)",
    ).run(t, t);
    // Pending Admin-of-everything invite.
    db.prepare(
      "INSERT INTO user_invites (code_hash, kind, roles, global_role, created_by, created_at, expires_at) VALUES ('h', 'invite', '[]', 'admin', 1, ?, ?)",
    ).run(t, "2099-01-01T00:00:00.000Z");
    const snap = snapshot(db);
    db.close();
    const verifyBefore = verifyDataFile(file);
    await backupBeforeMigrate(file, { log: () => {} });
    const ctx = openContext({ dataDir: dir });
    expect(
      ctx.db
        .prepare("SELECT name FROM schema_migrations WHERE name > ?")
        .pluck()
        .all("015_global_admin.sql"),
    ).toEqual([
      "016_admin_scoped.sql",
      "017_user_delete.sql",
      "018_media_duration.sql",
      "019_youtube_quota.sql",
      "020_tiktok_business.sql",
      "021_public_media_links.sql",
      "022_post_attribution.sql",
      "023_mcp_posts_ai_origin.sql",
      "024_oauth_reconnect.sql",
      "025_post_deleted_at.sql",
      "026_linkedin_mentions.sql",
    ]);
    expect(snapshot(ctx.db)).toEqual(snap);
    expect(verifyData(ctx.db)).toEqual(verifyBefore);
    const app = await buildServer({ ctx });
    const svc = app.svc;
    // Ada is Admin of every workspace that existed at conversion (1, 2, 5 from seed).
    expect(svc.users.roleIn(8, 1)).toBe("admin");
    expect(svc.users.roleIn(8, 2)).toBe("admin");
    expect(svc.users.roleIn(8, 5)).toBe("admin");
    expect(ctx.db.prepare("SELECT global_role FROM users WHERE id = 8").pluck().get()).toBe(null);
    // Legacy per-workspace admin row reads as Admin again (015 remapping is gone).
    expect(svc.users.roleIn(7, 2)).toBe("admin");
    expect(svc.users.roleIn(7, 1)).toBe(null);
    // Pending invite now lists Admin of every current workspace.
    const inv = ctx.db
      .prepare("SELECT roles, global_role FROM user_invites WHERE code_hash = 'h'")
      .get();
    expect(inv.global_role).toBe(null);
    expect(
      JSON.parse(inv.roles)
        .map((r) => r.workspaceId)
        .sort(),
    ).toEqual([1, 2, 5]);
    expect(JSON.parse(inv.roles).every((r) => r.role === "admin")).toBe(true);
    // Owner unchanged.
    expect(svc.users.roleIn(svc.users.ownerId(), 1)).toBe("owner");
    await app.close();
    ctx.db.close();
  });

  it("a database at 016 gains deleted_at/former_username and keeps every row", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "us-mig17-"));
    loadConfig(dir);
    const file = dbFile(dir);
    seedPreFeature(file);
    const db = new Database(file);
    db.pragma("foreign_keys = ON");
    migrate(db, { until: "016_admin_scoped.sql" });
    const t = "2026-11-09T00:00:00.000Z";
    db.prepare(
      "INSERT INTO users (id, username, password_hash, created_at, updated_at) VALUES (9, 'deleteme', 'x', ?, ?)",
    ).run(t, t);
    db.prepare(
      "INSERT INTO workspace_members (user_id, workspace_id, role, created_at, updated_at) VALUES (9, 1, 'editor', ?, ?)",
    ).run(t, t);
    const snap = snapshot(db);
    db.close();
    const verifyBefore = verifyDataFile(file);
    await backupBeforeMigrate(file, { log: () => {} });
    const ctx = openContext({ dataDir: dir });
    expect(
      ctx.db
        .prepare("SELECT name FROM schema_migrations WHERE name > ?")
        .pluck()
        .all("016_admin_scoped.sql"),
    ).toEqual([
      "017_user_delete.sql",
      "018_media_duration.sql",
      "019_youtube_quota.sql",
      "020_tiktok_business.sql",
      "021_public_media_links.sql",
      "022_post_attribution.sql",
      "023_mcp_posts_ai_origin.sql",
      "024_oauth_reconnect.sql",
      "025_post_deleted_at.sql",
      "026_linkedin_mentions.sql",
    ]);
    expect(snapshot(ctx.db)).toEqual(snap);
    expect(verifyData(ctx.db)).toEqual(verifyBefore);
    const cols = ctx.db
      .prepare("PRAGMA table_info(users)")
      .all()
      .map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(["deleted_at", "former_username"]));
    expect(ctx.db.prepare("SELECT deleted_at FROM users WHERE id = 9").pluck().get()).toBeNull();
    ctx.db.close();
  });

  it("a database at 017 gains duration_ms on media_files and keeps every media row", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "us-mig18-"));
    loadConfig(dir);
    const file = dbFile(dir);
    seedPreFeature(file);
    const db = new Database(file);
    db.pragma("foreign_keys = ON");
    migrate(db, { until: "017_user_delete.sql" });
    const snap = snapshot(db);
    const ids = db.prepare("SELECT id FROM media_files ORDER BY id").pluck().all();
    db.close();
    const verifyBefore = verifyDataFile(file);
    await backupBeforeMigrate(file, { log: () => {} });
    const ctx = openContext({ dataDir: dir });
    expect(
      ctx.db
        .prepare("SELECT name FROM schema_migrations WHERE name > ?")
        .pluck()
        .all("017_user_delete.sql"),
    ).toEqual([
      "018_media_duration.sql",
      "019_youtube_quota.sql",
      "020_tiktok_business.sql",
      "021_public_media_links.sql",
      "022_post_attribution.sql",
      "023_mcp_posts_ai_origin.sql",
      "024_oauth_reconnect.sql",
      "025_post_deleted_at.sql",
      "026_linkedin_mentions.sql",
    ]);
    expect(snapshot(ctx.db)).toEqual(snap);
    expect(verifyData(ctx.db)).toEqual(verifyBefore);
    const cols = ctx.db
      .prepare("PRAGMA table_info(media_files)")
      .all()
      .map((c) => c.name);
    expect(cols).toContain("duration_ms");
    expect(ctx.db.prepare("SELECT id FROM media_files ORDER BY id").pluck().all()).toEqual(ids);
    expect(
      ctx.db.prepare("SELECT duration_ms FROM media_files WHERE id = ?").pluck().get(ids[0]),
    ).toBeNull();
    ctx.db.close();
  });

  it("a database at 018 gains api_quota_usage and stays empty until used", async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "us-mig19-"));
    loadConfig(dir);
    const file = dbFile(dir);
    seedPreFeature(file);
    const db = new Database(file);
    db.pragma("foreign_keys = ON");
    migrate(db, { until: "018_media_duration.sql" });
    const snap = snapshot(db);
    db.close();
    const verifyBefore = verifyDataFile(file);
    await backupBeforeMigrate(file, { log: () => {} });
    const ctx = openContext({ dataDir: dir });
    expect(
      ctx.db
        .prepare("SELECT name FROM schema_migrations WHERE name > ?")
        .pluck()
        .all("018_media_duration.sql"),
    ).toEqual([
      "019_youtube_quota.sql",
      "020_tiktok_business.sql",
      "021_public_media_links.sql",
      "022_post_attribution.sql",
      "023_mcp_posts_ai_origin.sql",
      "024_oauth_reconnect.sql",
      "025_post_deleted_at.sql",
      "026_linkedin_mentions.sql",
    ]);
    expect(snapshot(ctx.db)).toEqual(snap);
    expect(verifyData(ctx.db)).toEqual(verifyBefore);
    const cols = ctx.db
      .prepare("PRAGMA table_info(api_quota_usage)")
      .all()
      .map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(["provider", "bucket", "day", "units"]));
    expect(ctx.db.prepare("SELECT COUNT(*) FROM api_quota_usage").pluck().get()).toBe(0);
    ctx.db.close();
  });
});
