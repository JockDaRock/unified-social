import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { describe, it, expect } from "vitest";
import { openDb, migrate, createVault } from "../src/index.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "us-ws-mig-"));

/** A database exactly as the previous release left it (migrations 001-003) with real data. */
function seedPre004(dir) {
  const file = path.join(dir, "unified-social.db");
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db, { until: "003_ui.sql" });
  const vault = createVault(db, path.join(dir, "vault.key"));
  const appSecret = vault.put("meta-app-secret");
  const tok = vault.put("page-token-1");
  const xTok = vault.put("x-access");
  const xRefresh = vault.put("x-refresh");
  const app = db
    .prepare(
      "INSERT INTO developer_apps (platform, client_id, secret_ref) VALUES ('facebook','123',?)",
    )
    .run(appSecret).lastInsertRowid;
  const page = db
    .prepare(
      "INSERT INTO social_accounts (platform, external_id, handle, status, token_ref, developer_app_id) VALUES ('facebook','P1','Cafe','connected',?,?)",
    )
    .run(tok, app).lastInsertRowid;
  db.prepare(
    "INSERT INTO social_accounts (platform, external_id, handle, status, token_ref, refresh_token_ref) VALUES ('x','U1','me','connected',?,?)",
  ).run(xTok, xRefresh);
  const post = db
    .prepare("INSERT INTO posts (content, status, origin) VALUES ('hi','draft','user')")
    .run().lastInsertRowid;
  db.prepare(
    "INSERT INTO post_variants (post_id, account_id, text, status) VALUES (?, ?, 'hi', 'pending')",
  ).run(post, page);
  db.prepare(
    "INSERT INTO inbox_items (account_id, external_id, type, text, received_at) VALUES (?, 'c1', 'comment', 'nice', '2026-10-01T00:00:00Z')",
  ).run(page);
  db.prepare("INSERT INTO topics (name, kind) VALUES ('coffee','trend')").run();
  db.prepare("INSERT INTO audit_events (actor, action) VALUES ('user','account.connect')").run();
  const secrets = db.prepare("SELECT id, ciphertext, iv, tag FROM secrets ORDER BY id").all();
  db.close();
  return { file, secrets, ids: { appSecret, tok, xTok, xRefresh } };
}

describe("migration 004: workspaces", () => {
  it("puts all existing data into the Default workspace and leaves the vault untouched", () => {
    const dir = tmp();
    const { file, secrets, ids } = seedPre004(dir);

    const db = openDb(file); // applies 004 like the app does at start
    expect(db.prepare("SELECT name FROM schema_migrations").pluck().all()).toContain(
      "004_workspaces.sql",
    );
    expect(db.prepare("SELECT id, name FROM workspaces").all()).toEqual([
      { id: 1, name: "Default" },
    ]);
    for (const t of ["social_accounts", "posts", "topics", "audit_events"])
      expect(
        db.prepare(`SELECT DISTINCT workspace_id FROM ${t}`).pluck().all(),
        `${t} should be in Default`,
      ).toEqual([1]);
    // Nothing was dropped or cascaded away.
    expect(db.prepare("SELECT COUNT(*) FROM social_accounts").pluck().get()).toBe(2);
    expect(db.prepare("SELECT COUNT(*) FROM post_variants").pluck().get()).toBe(1);
    expect(db.prepare("SELECT COUNT(*) FROM inbox_items").pluck().get()).toBe(1);

    // Vault rows are byte-for-byte identical and still decrypt with the same key.
    expect(db.prepare("SELECT id, ciphertext, iv, tag FROM secrets ORDER BY id").all()).toEqual(
      secrets,
    );
    const vault = createVault(db, path.join(dir, "vault.key"));
    expect(vault.get(ids.tok)).toBe("page-token-1");
    expect(vault.get(ids.xRefresh)).toBe("x-refresh");
    expect(vault.get(ids.appSecret)).toBe("meta-app-secret");
    const acc = db.prepare("SELECT token_ref FROM social_accounts WHERE external_id='P1'").get();
    expect(acc.token_ref).toBe(ids.tok);

    // Re-opening is a no-op.
    db.close();
    const again = openDb(file);
    expect(again.prepare("SELECT COUNT(*) FROM workspaces").pluck().get()).toBe(1);
    again.close();
  });

  it("new rows default to workspace 1 and workspace names are unique (case-insensitive)", () => {
    const db = openDb(":memory:");
    db.prepare("INSERT INTO posts (content, status, origin) VALUES ('x','draft','user')").run();
    expect(db.prepare("SELECT workspace_id FROM posts").pluck().get()).toBe(1);
    db.prepare("INSERT INTO workspaces (name) VALUES ('Clients')").run();
    expect(() => db.prepare("INSERT INTO workspaces (name) VALUES ('clients')").run()).toThrow();
  });
});
