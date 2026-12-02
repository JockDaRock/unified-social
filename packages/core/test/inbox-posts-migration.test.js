import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { describe, it, expect } from "vitest";
import { openDb, migrate, createVault } from "../src/index.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "us-inbox-mig-"));

/** A database exactly as the previous release left it (migrations 001-004) with real data. */
function seedPre005(dir) {
  const file = path.join(dir, "unified-social.db");
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  migrate(db, { until: "004_workspaces.sql" });
  const vault = createVault(db, path.join(dir, "vault.key"));
  const tok = vault.put("page-token-1");
  const page = db
    .prepare(
      "INSERT INTO social_accounts (platform, external_id, handle, status, token_ref) VALUES ('facebook','P1','Cafe','connected',?)",
    )
    .run(tok).lastInsertRowid;
  const item = db
    .prepare(
      "INSERT INTO inbox_items (account_id, external_id, type, text, status, post_external_id, received_at) VALUES (?, 'c1', 'comment', 'nice', 'open', 'P1_1', '2026-10-01T00:00:00Z')",
    )
    .run(page).lastInsertRowid;
  db.prepare(
    "INSERT INTO reply_drafts (inbox_item_id, text, status) VALUES (?, 'thanks', 'draft')",
  ).run(item);
  const secrets = db.prepare("SELECT id, ciphertext, iv, tag FROM secrets ORDER BY id").all();
  db.close();
  return { file, secrets };
}

describe("migration 005: inbox posts", () => {
  it("adds columns without touching existing items, drafts or the vault", () => {
    const dir = tmp();
    const { file, secrets } = seedPre005(dir);
    const db = openDb(file);
    expect(db.prepare("SELECT name FROM schema_migrations").pluck().all()).toContain(
      "005_inbox_posts.sql",
    );
    expect(
      db
        .prepare(
          "SELECT external_id, type, text, status, post_external_id, is_own, comment_count, like_count, media_url, updated_at FROM inbox_items",
        )
        .all(),
    ).toEqual([
      {
        external_id: "c1",
        type: "comment",
        text: "nice",
        status: "open",
        post_external_id: "P1_1",
        is_own: 0,
        comment_count: null,
        like_count: null,
        media_url: null,
        updated_at: null,
      },
    ]);
    expect(db.prepare("SELECT text, status FROM reply_drafts").all()).toEqual([
      { text: "thanks", status: "draft" },
    ]);
    expect(db.prepare("SELECT id, ciphertext, iv, tag FROM secrets ORDER BY id").all()).toEqual(
      secrets,
    );
    const vault = createVault(db, path.join(dir, "vault.key"));
    const ref = db.prepare("SELECT token_ref FROM social_accounts").pluck().get();
    expect(vault.get(ref)).toBe("page-token-1");
    // "post" is accepted as a type (inbox_items.type has no CHECK constraint).
    db.prepare(
      "INSERT INTO inbox_items (account_id, external_id, type, is_own, status) VALUES (1, 'P1_1', 'post', 1, 'done')",
    ).run();
    const idx = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").pluck().all();
    expect(idx).toEqual(expect.arrayContaining(["idx_inbox_thread", "idx_inbox_type"]));
    db.close();
    // Opening again is a no-op.
    const again = openDb(file);
    expect(again.prepare("SELECT COUNT(*) FROM inbox_items").pluck().get()).toBe(2);
    again.close();
  });
});
