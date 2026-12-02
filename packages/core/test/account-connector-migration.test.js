import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { describe, it, expect } from "vitest";
import { openDb, migrate, createVault } from "../src/index.js";

describe("migration 006: account connector", () => {
  it("adds a nullable connector column; existing accounts and the vault are untouched", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "us-conn-mig-"));
    const file = path.join(dir, "unified-social.db");
    const pre = new Database(file);
    pre.pragma("foreign_keys = ON");
    migrate(pre, { until: "005_inbox_posts.sql" });
    const vault = createVault(pre, path.join(dir, "vault.key"));
    for (const [platform, id] of [
      ["facebook", "P1"],
      ["instagram", "IG1"],
    ]) {
      pre
        .prepare(
          "INSERT INTO social_accounts (platform, external_id, handle, status, token_ref) VALUES (?,?,?,'connected',?)",
        )
        .run(platform, id, id, vault.put(`token-${id}`));
    }
    const secrets = pre.prepare("SELECT id, ciphertext, iv, tag FROM secrets ORDER BY id").all();
    pre.close();

    const db = openDb(file);
    expect(db.prepare("SELECT name FROM schema_migrations").pluck().all()).toContain(
      "006_account_connector.sql",
    );
    expect(
      db.prepare("SELECT platform, external_id, status, connector FROM social_accounts").all(),
    ).toEqual([
      { platform: "facebook", external_id: "P1", status: "connected", connector: null },
      { platform: "instagram", external_id: "IG1", status: "connected", connector: null },
    ]);
    expect(db.prepare("SELECT id, ciphertext, iv, tag FROM secrets ORDER BY id").all()).toEqual(
      secrets,
    );
    const v = createVault(db, path.join(dir, "vault.key"));
    const refs = db.prepare("SELECT token_ref FROM social_accounts ORDER BY id").pluck().all();
    expect(refs.map((r) => v.get(r))).toEqual(["token-P1", "token-IG1"]);
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").pluck().all(),
    ).toContain("idx_accounts_connector");
    db.close();
    openDb(file).close(); // re-opening is a no-op
  });
});
