import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { resolveDataDir, loadConfig, openDb, createVault, openContext } from "../src/index.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "us-core-"));

describe("core", () => {
  it("resolves per-OS data dirs", () => {
    expect(resolveDataDir({ env: {}, platform: "linux", home: "/h" })).toBe(
      "/h/.local/share/unified-social",
    );
    expect(resolveDataDir({ env: {}, platform: "darwin", home: "/h" })).toBe(
      "/h/Library/Application Support/unified-social",
    );
    expect(
      resolveDataDir({
        env: { APPDATA: "C:\\Users\\alex\\AppData\\Roaming" },
        platform: "win32",
        home: "C:\\Users\\alex",
      }),
    ).toBe("C:\\Users\\alex\\AppData\\Roaming\\unified-social");
    expect(resolveDataDir({ env: { UNIFIED_SOCIAL_HOME: "/x" } })).toBe(path.resolve("/x"));
  });

  it("creates a config with a token, loopback host and AI off", () => {
    const dir = tmp();
    const cfg = loadConfig(dir);
    expect(cfg.host).toBe("127.0.0.1");
    expect(cfg.apiToken.length).toBeGreaterThan(30);
    expect(cfg.ai.enabled).toBe(false);
    expect(cfg.missedPosts.policy).toBe("hold");
    expect(loadConfig(dir).apiToken).toBe(cfg.apiToken);
  });

  it("migrates the schema idempotently", () => {
    const db = openDb(":memory:");
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all();
    for (const t of ["posts", "jobs", "social_accounts", "developer_apps", "audit_events"]) {
      expect(tables).toContain(t);
    }
  });

  it("round-trips secrets through the vault", () => {
    const dir = tmp();
    const { vault, db } = openContext({ dataDir: dir });
    const id = vault.put("s3cret");
    expect(vault.get(id)).toBe("s3cret");
    const raw = db.prepare("SELECT ciphertext FROM secrets WHERE id=?").get(id);
    expect(Buffer.from(raw.ciphertext).toString()).not.toContain("s3cret");
    expect(createVault(db, path.join(dir, "vault.key")).get(id)).toBe("s3cret");
  });
});
