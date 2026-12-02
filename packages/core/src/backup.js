import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Database from "better-sqlite3";
import { pendingMigrations } from "./db.js";

const stamp = (d = new Date()) => d.toISOString().replace(/[:.]/g, "-").replace("Z", "Z");

/**
 * Consistent online backup (better-sqlite3 .backup()) next to the database:
 * `<db>.backup-<timestamp>[-reason].db`. Returns the backup path.
 */
export async function backupDatabase(file, { reason = "manual", db: open } = {}) {
  const dest = path.join(
    path.dirname(file),
    `${path.basename(file, ".db")}.backup-${stamp()}-${reason}.db`,
  );
  const db = open ?? new Database(file, { fileMustExist: true });
  try {
    await db.backup(dest);
  } finally {
    if (!open) db.close();
  }
  return dest;
}

/**
 * Before migrating an existing database: when migrations are pending, take a backup first and
 * log where it went. A brand-new database (no schema yet) needs no backup.
 * @returns {Promise<string|null>} backup path, or null when nothing was pending
 */
export async function backupBeforeMigrate(file, { log = console.log } = {}) {
  if (!fs.existsSync(file)) return null;
  const db = new Database(file, { fileMustExist: true });
  try {
    const pending = pendingMigrations(db);
    if (!pending.length || !pending.hasHistory) return null;
    const dest = await backupDatabase(file, { reason: "pre-migrate", db });
    log(
      `[backup] ${pending.length} migration(s) pending (${pending.join(", ")}); database backed up to ${dest}`,
    );
    return dest;
  } finally {
    db.close();
  }
}

const sha = (rows) =>
  crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex").slice(0, 16);

/**
 * Counts and checksums of the data that matters for a safe upgrade: campaigns, posts,
 * post_campaigns, scheduled posts (ids + times) and media references. Read-only. Run before and
 * after an upgrade and compare: every line should match.
 */
export function verifyData(db) {
  const has = (t) =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t) != null;
  const cols = (t) =>
    db
      .prepare(`PRAGMA table_info(${t})`)
      .all()
      .map((c) => c.name);
  const q = (sql) => db.prepare(sql).all();
  const out = [];
  const add = (name, rows) => out.push({ name, count: rows.length, checksum: sha(rows) });
  add("workspaces", has("workspaces") ? q("SELECT id, name FROM workspaces ORDER BY id") : []);
  add("social_accounts", q("SELECT id, platform, external_id FROM social_accounts ORDER BY id"));
  add(
    "campaigns",
    has("campaigns")
      ? q("SELECT id, workspace_id, name, status, starts_on, ends_on FROM campaigns ORDER BY id")
      : [],
  );
  add(
    "posts",
    q(
      `SELECT id, ${cols("posts").includes("workspace_id") ? "workspace_id" : "NULL AS w"}, status, content, scheduled_at FROM posts ORDER BY id`,
    ),
  );
  add(
    "post_campaigns",
    has("post_campaigns")
      ? q("SELECT post_id, campaign_id FROM post_campaigns ORDER BY post_id, campaign_id")
      : [],
  );
  add(
    "scheduled_posts",
    q(
      "SELECT id, status, scheduled_at FROM posts WHERE status IN ('scheduled','publishing','approved') AND scheduled_at IS NOT NULL ORDER BY id",
    ),
  );
  add("post_variants", q("SELECT id, post_id, account_id, media FROM post_variants ORDER BY id"));
  add(
    "media_files",
    has("media_files")
      ? q("SELECT id, workspace_id, type, name, size, sha256 FROM media_files ORDER BY id")
      : [],
  );
  add(
    "pending_jobs",
    q("SELECT id, type, run_at, state FROM jobs WHERE state IN ('queued','running') ORDER BY id"),
  );
  return out;
}

export function formatVerify(rows) {
  const w = Math.max(...rows.map((r) => r.name.length));
  return rows
    .map((r) => `${r.name.padEnd(w)}  count=${String(r.count).padStart(6)}  sha=${r.checksum}`)
    .join("\n");
}

/** verifyData on a database file, opened read-only (never migrates or writes). */
export function verifyDataFile(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return verifyData(db);
  } finally {
    db.close();
  }
}
