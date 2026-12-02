import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { describe, it, expect } from "vitest";
import { migrate } from "../src/index.js";

describe("010_account_workspaces migration", () => {
  it("is additive: existing accounts stay as they are and each is a home member", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "us-acctws-mig-"));
    const db = new Database(path.join(dir, "unified-social.db"));
    db.pragma("foreign_keys = ON");
    migrate(db, { until: "009_linkedin.sql" });
    db.prepare(
      "INSERT OR IGNORE INTO workspaces (id, name) VALUES (1, 'Default'), (2, 'Client B')",
    ).run();
    const a = db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, status, token_ref, workspace_id) VALUES ('x','42','alex','connected',NULL,1)",
      )
      .run().lastInsertRowid;
    const before = db.prepare("SELECT * FROM social_accounts").all();

    expect(migrate(db)).toContain("010_account_workspaces.sql");
    expect(db.prepare("SELECT * FROM social_accounts").all()).toEqual(before);
    expect(db.prepare("SELECT * FROM account_members").all()).toEqual([
      { account_id: a, workspace_id: 1, is_home: 1 },
    ]);
    db.prepare("INSERT INTO account_workspaces (account_id, workspace_id) VALUES (?, 2)").run(a);
    expect(
      db
        .prepare("SELECT workspace_id FROM account_members WHERE account_id = ? ORDER BY 1")
        .pluck()
        .all(a),
    ).toEqual([1, 2]);
    // Links go away with the workspace or the account.
    db.prepare("DELETE FROM workspaces WHERE id = 2").run();
    expect(db.prepare("SELECT COUNT(*) FROM account_workspaces").pluck().get()).toBe(0);
    expect(migrate(db)).toEqual([]);
    db.close();
  });
});
