import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import {
  CAPABILITIES,
  ROLE_CAPS,
  can,
  capsOf,
  deniedMessage,
  effectiveCaps,
} from "../src/permissions.js";
import { hashPassword, verifyPassword, passwordProblem } from "../src/password.js";
import { backupDatabase, verifyDataFile, formatVerify } from "../src/backup.js";
import { openDb } from "../src/db.js";

describe("capability map", () => {
  it("roles nest: viewer ⊂ editor ⊂ publisher ⊂ admin ⊂ owner", () => {
    const order = ["viewer", "editor", "publisher", "admin", "owner"];
    for (let i = 1; i < order.length; i++)
      for (const c of capsOf(order[i - 1]))
        expect(capsOf(order[i]).has(c), `${order[i]} ${c}`).toBe(true);
    expect(capsOf("owner").size).toBe(Object.keys(CAPABILITIES).length);
  });
  it("matches the decided table", () => {
    const table = {
      "posts.read": ["viewer", "editor", "publisher", "admin"],
      "analytics.read": ["viewer", "editor", "publisher", "admin"],
      "posts.create": ["editor", "publisher", "admin"],
      "posts.edit": ["editor", "publisher", "admin"],
      "media.upload": ["editor", "publisher", "admin"],
      "campaigns.edit": ["editor", "publisher", "admin"],
      "replies.draft": ["editor", "publisher", "admin"],
      "posts.approve": ["publisher", "admin"],
      "posts.schedule": ["publisher", "admin"],
      "posts.publish": ["publisher", "admin"],
      "posts.edit_any": ["publisher", "admin"],
      "posts.unschedule": ["publisher", "admin"],
      "replies.send": ["publisher", "admin"],
      "campaigns.delete": ["admin"],
      "accounts.manage": ["admin"],
      "workspace.settings": ["admin"],
      "users.manage": ["admin"],
      "settings.global": [],
      "workspaces.manage": [],
      "network.manage": [],
      "users.global": [],
    };
    for (const [cap, roles] of Object.entries(table))
      for (const r of ["viewer", "editor", "publisher", "admin"])
        expect(ROLE_CAPS[r].has(cap), `${r} ${cap}`).toBe(roles.includes(r));
    for (const cap of Object.keys(table)) expect(can("owner", cap)).toBe(true);
  });
  it("token scopes narrow but never widen the role", () => {
    expect([...effectiveCaps("viewer", ["full"])].sort()).toEqual([...capsOf("viewer")].sort());
    expect(effectiveCaps("viewer", ["posts.approve"]).size).toBe(0);
    expect(effectiveCaps("admin", ["read"]).has("posts.create")).toBe(false);
    expect([...effectiveCaps("admin", ["analytics"])].sort()).toEqual([
      "analytics.read",
      "workspace.read",
    ]);
    expect(effectiveCaps("editor", ["drafting"]).has("posts.create")).toBe(true);
    expect(effectiveCaps(null, ["full"]).size).toBe(0);
    expect(effectiveCaps("owner", ["read"]).has("settings.global")).toBe(false);
  });
  it("explains denials in plain words", () => {
    expect(deniedMessage("editor", "posts.approve")).toBe(
      "Your role (Editor) can't approve posts.",
    );
    expect(deniedMessage("admin", "posts.create", { token: true })).toMatch(/token's scopes/);
    expect(deniedMessage(null, "posts.read")).toMatch(/don't have a role/);
  });
});

describe("passwords", () => {
  it("scrypt hashes verify, differ per salt, and reject wrong passwords", async () => {
    const a = await hashPassword("correct horse battery");
    const b = await hashPassword("correct horse battery");
    expect(a).not.toBe(b);
    expect(a).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(await verifyPassword("correct horse battery", a)).toBe(true);
    expect(await verifyPassword("wrong horse battery", a)).toBe(false);
    expect(passwordProblem("short")).toMatch(/10 characters/);
    expect(passwordProblem("aaaaaaaaaaaa")).toBeTruthy();
    expect(passwordProblem("a fine passphrase")).toBeNull();
  });
});

describe("backup and verify-data", () => {
  it("backs up next to the db and verify-data is stable and read-only", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "us-bk-"));
    const file = path.join(dir, "unified-social.db");
    const db = openDb(file);
    db.prepare(
      "INSERT INTO posts (workspace_id, status, content, scheduled_at) VALUES (1, 'scheduled', 'x', '2026-11-20T16:00:00.000Z')",
    ).run();
    db.close();
    const before = verifyDataFile(file);
    const mtime = fs.statSync(file).mtimeMs;
    expect(verifyDataFile(file)).toEqual(before);
    expect(fs.statSync(file).mtimeMs).toBe(mtime);
    expect(before.find((r) => r.name === "scheduled_posts").count).toBe(1);
    const dest = await backupDatabase(file);
    expect(path.dirname(dest)).toBe(dir);
    expect(verifyDataFile(dest)).toEqual(before);
    expect(formatVerify(before)).toMatch(/posts\s+count=\s+1\s+sha=[0-9a-f]{16}/);
  });
});
