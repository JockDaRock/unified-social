import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { describe, it, expect } from "vitest";
import { migrate } from "../src/index.js";

describe("migration 008 (Bright Data)", () => {
  it("is additive: existing topics and influencers keep their data, Bright Data starts off", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "us-bd-mig-"));
    const db = new Database(path.join(dir, "unified-social.db"));
    db.pragma("foreign_keys = ON");
    migrate(db, { until: "007_trends_influencers.sql" });
    db.prepare(
      "INSERT INTO topics (name, keywords, kind, workspace_id) VALUES ('Cold foam','[]','trend',1)",
    ).run();
    db.prepare(
      "INSERT INTO influencers (name, handles, followers, source, workspace_id, platform, handle) VALUES ('Bee','[]','1K','instagram',1,'instagram','@bee')",
    ).run();
    migrate(db);
    expect(db.prepare("SELECT name, bd_enabled, last_bd_at FROM topics").get()).toEqual({
      name: "Cold foam",
      bd_enabled: 0,
      last_bd_at: null,
    });
    expect(db.prepare("SELECT handle, bd_enabled FROM influencers").get()).toEqual({
      handle: "@bee",
      bd_enabled: 0,
    });
    const t = db.prepare("SELECT id FROM topics").pluck().get();
    db.prepare(
      "INSERT INTO brightdata_runs (workspace_id, kind, platform, topic_id, dataset_id, max_records, estimate_usd, created_at, updated_at) VALUES (1,'trend','tiktok',?, 'gd_x', 10, 0.015, '2026-10-23', '2026-10-23')",
    ).run(t);
    expect(db.prepare("SELECT status FROM brightdata_runs").pluck().get()).toBe("queued");
    // Deleting the topic removes its runs.
    db.prepare("DELETE FROM topics").run();
    expect(db.prepare("SELECT COUNT(*) FROM brightdata_runs").pluck().get()).toBe(0);
  });
});
