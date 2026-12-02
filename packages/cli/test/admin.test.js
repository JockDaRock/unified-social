import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { openContext, password } from "@unified-social/core";
import { backupCommand, ownerLoginCommand, verifyDataCommand } from "../src/admin.js";

const fresh = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "us-cli-admin-"));
  openContext({ dataDir: dir }).db.close();
  return dir;
};

describe("CLI: verify-data, backup, owner-login", () => {
  it("verify-data prints counts and checksums for the key tables", () => {
    const dir = fresh();
    const out = [];
    const rows = verifyDataCommand({ "data-dir": dir }, (l) => out.push(l));
    const names = rows.map((r) => r.name);
    for (const n of ["campaigns", "posts", "post_campaigns", "scheduled_posts", "media_files"])
      expect(names).toContain(n);
    expect(out.join("\n")).toMatch(/scheduled_posts\s+count=\s+0\s+sha=/);
  });
  it("backup writes a timestamped copy next to the database", async () => {
    const dir = fresh();
    const dest = await backupCommand({ "data-dir": dir }, () => {});
    expect(path.dirname(dest)).toBe(dir);
    expect(fs.existsSync(dest)).toBe(true);
  });
  it("owner-login sets the owner's password and clears a lockout; nothing else changes", async () => {
    const dir = fresh();
    const ctx0 = openContext({ dataDir: dir });
    ctx0.db
      .prepare(
        "UPDATE users SET locked_until = '2999-01-01T00:00:00.000Z', status = 'disabled' WHERE is_owner = 1",
      )
      .run();
    const tokenBefore = ctx0.config.apiToken;
    ctx0.db.close();
    const answers = ["recovery passphrase 1", "recovery passphrase 1"];
    const u = await ownerLoginCommand(
      { "data-dir": dir, username: "alex" },
      { log: () => {}, readPassword: async () => answers.shift() },
    );
    expect(u.username).toBe("alex");
    const ctx = openContext({ dataDir: dir });
    const row = ctx.db.prepare("SELECT * FROM users WHERE is_owner = 1").get();
    expect(row.status).toBe("active");
    expect(row.locked_until).toBeNull();
    expect(await password.verifyPassword("recovery passphrase 1", row.password_hash)).toBe(true);
    expect(ctx.config.apiToken).toBe(tokenBefore);
    ctx.db.close();
    await expect(
      ownerLoginCommand({ "data-dir": dir }, { log: () => {}, readPassword: async () => "x" }),
    ).rejects.toThrow();
  });
});
