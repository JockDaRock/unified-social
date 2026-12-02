import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");

/**
 * Open (and migrate) the SQLite database.
 * @param {string} file path to the db file, or ":memory:"
 */
export function openDb(file) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db);
  return db;
}

/**
 * Migration files not yet applied. `hasHistory` is false for a brand-new database.
 * @returns {string[] & { hasHistory: boolean }}
 */
export function pendingMigrations(db) {
  const hasTable = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'")
    .get();
  const done = new Set(
    hasTable ? db.prepare("SELECT name FROM schema_migrations").pluck().all() : [],
  );
  const list = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql") && !done.has(f))
    .sort();
  return Object.assign(list, { hasHistory: done.size > 0 });
}

/**
 * Apply pending .sql migrations in filename order. Each runs in a transaction.
 * @param {import("better-sqlite3").Database} db
 * @param {{ until?: string }} [opts] stop after this migration file (tests use it to build an
 *   older schema and check the upgrade path)
 * @returns {string[]} names of migrations applied in this call
 */
export function migrate(db, { until } = {}) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  const done = new Set(db.prepare("SELECT name FROM schema_migrations").pluck().all());
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const applied = [];
  for (const f of files) {
    if (until && f > until) break;
    if (done.has(f)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, f), "utf8");
    db.transaction(() => {
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)").run(
        f,
        new Date().toISOString(),
      );
    })();
    applied.push(f);
  }
  return applied;
}
