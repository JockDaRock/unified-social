import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { makeUser, bearer } from "../../../test-support/users.js";

const host = "127.0.0.1:4777";
const WS = "x-unified-social-workspace";
let ctx, app, mock, svc, owner, ws2, ws3, admin, pub, ed;

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-ascope-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, ...bearer(ctx.config.apiToken) };
  const mk = async (name) =>
    (
      await app.inject({
        method: "POST",
        url: "/v1/workspaces",
        headers: owner,
        payload: { name },
      })
    ).json().id;
  ws2 = await mk("Client B");
  ws3 = await mk("Client C");
  // Admin of workspace 1 and ws2 only (not ws3).
  admin = await makeUser(svc, "ada", { 1: "admin", [ws2]: "admin" });
  pub = await makeUser(svc, "pam", { 1: "publisher", [ws2]: "viewer" });
  ed = await makeUser(svc, "eddie", { [ws2]: "editor" });
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

const call = (token, method, url, payload, ws) =>
  app.inject({
    method,
    url,
    headers: { host, ...bearer(token), ...(ws ? { [WS]: String(ws) } : {}) },
    payload,
  });

describe("per-workspace Admin", () => {
  it("manages only assigned workspaces; a later workspace needs an explicit Admin assignment", async () => {
    const later = (
      await app.inject({
        method: "POST",
        url: "/v1/workspaces",
        headers: owner,
        payload: { name: "Later" },
      })
    ).json().id;
    const list = (await call(admin.token, "GET", "/v1/workspaces")).json();
    expect(list.map((w) => w.id).sort()).toEqual([1, ws2].sort());
    expect(list.every((w) => w.role === "admin")).toBe(true);
    // Settings and invites in their workspaces.
    expect(
      (await call(admin.token, "PATCH", `/v1/workspaces/1`, { name: "Default" }, 1)).statusCode,
    ).toBe(200);
    const inv = await call(
      admin.token,
      "POST",
      "/v1/invites",
      {
        roles: [
          { workspaceId: 1, role: "editor" },
          { workspaceId: ws2, role: "viewer" },
        ],
      },
      1,
    );
    expect(inv.statusCode).toBe(201);
    expect(inv.json().roles).toHaveLength(2);
    // Outside their assignments: denied.
    expect((await call(admin.token, "GET", "/v1/posts", null, ws3)).statusCode).toBe(403);
    expect((await call(admin.token, "GET", "/v1/posts", null, later)).statusCode).toBe(403);
    // Owner-only powers stay owner-only.
    expect((await call(admin.token, "POST", "/v1/workspaces", { name: "Nope" })).statusCode).toBe(
      403,
    );
    expect((await call(admin.token, "PATCH", "/v1/settings", { ownerName: "x" })).statusCode).toBe(
      403,
    );
    expect((await call(admin.token, "GET", "/v1/network")).statusCode).toBe(403);
  });

  it("can invite/assign Viewer/Editor/Publisher in their workspaces; only the owner grants Admin", async () => {
    // Admin can promote to Publisher in their workspace.
    expect(
      (
        await call(admin.token, "PUT", `/v1/users/${ed.user.id}/roles/${ws2}`, {
          role: "publisher",
        })
      ).statusCode,
    ).toBe(200);
    expect(svc.users.roleIn(ed.user.id, ws2)).toBe("publisher");
    // Can't grant Admin.
    const grant = await call(admin.token, "PUT", `/v1/users/${ed.user.id}/roles/${ws2}`, {
      role: "admin",
    });
    expect(grant.statusCode).toBe(403);
    expect(grant.json().error).toBe("owner_only");
    expect(
      (
        await call(admin.token, "POST", "/v1/invites", {
          roles: [{ workspaceId: 1, role: "admin" }],
        })
      ).statusCode,
    ).toBe(403);
    // Can't change another Admin.
    const other = await makeUser(svc, "otto", { 1: "admin" });
    expect(
      (await call(admin.token, "PUT", `/v1/users/${other.user.id}/roles/1`, { role: "viewer" }))
        .statusCode,
    ).toBe(403);
    // Owner can grant Admin in a specific workspace.
    const ok = await call(ctx.config.apiToken, "PUT", `/v1/users/${pub.user.id}/roles/${ws3}`, {
      role: "admin",
    });
    expect(ok.statusCode).toBe(200);
    expect(svc.users.roleIn(pub.user.id, ws3)).toBe("admin");
    expect(svc.users.roleIn(pub.user.id, 1)).toBe("publisher"); // unchanged elsewhere
    // Owner-made Admin invite for one workspace.
    const inv = await call(ctx.config.apiToken, "POST", "/v1/invites", {
      roles: [{ workspaceId: ws3, role: "admin" }],
    });
    expect(inv.statusCode).toBe(201);
    const u = await svc.users.acceptInvite(inv.json().code, {
      username: "newadmin",
      password: "long-password-1",
    });
    expect(u.roles).toEqual([expect.objectContaining({ workspaceId: ws3, role: "admin" })]);
  });
});

describe("workspace-assigned users", () => {
  it("are denied outside their workspaces and only list their own (REST)", async () => {
    const list = (await call(pub.token, "GET", "/v1/workspaces")).json();
    expect(list.map((w) => [w.id, w.role])).toEqual([
      [1, "publisher"],
      [ws2, "viewer"],
    ]);
    const r = await call(pub.token, "GET", "/v1/posts", null, ws3);
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe("workspace_forbidden");
    const p = await call(pub.token, "POST", "/v1/posts", { content: "hi", variants: [] }, ws2);
    expect(p.statusCode).toBe(403);
    expect(p.json().message).toMatch(/Viewer/);
  });

  it("with no assignments see a clear message", async () => {
    const lone = await makeUser(svc, "lonely", { [ws3]: "viewer" });
    await call(ctx.config.apiToken, "PUT", `/v1/users/${lone.user.id}/roles/${ws3}`, {
      role: null,
    });
    expect((await call(lone.token, "GET", "/v1/workspaces")).json()).toEqual([]);
    const posts = await call(lone.token, "GET", "/v1/posts");
    expect(posts.statusCode).toBe(403);
    expect(posts.json()).toMatchObject({ error: "no_workspace" });
    expect(posts.json().message).toMatch(/haven't been added to any workspaces yet/);
  });
});

describe("token workspace restriction", () => {
  it("covers the user's workspaces unless narrowed; a narrowed one stays put", async () => {
    expect((await call(admin.token, "GET", "/v1/posts", null, ws2)).statusCode).toBe(200);
    const t = svc.users.createToken(admin.user.id, { name: "one", workspaceIds: [1] });
    expect(t.workspaceIds).toEqual([1]);
    expect((await call(t.token, "GET", "/v1/posts", null, 1)).statusCode).toBe(200);
    const r = await call(t.token, "GET", "/v1/posts", null, ws2);
    expect(r.statusCode).toBe(403);
    expect(r.json().message).toMatch(/only works in workspace 1/);
    expect((await call(t.token, "GET", "/v1/workspaces")).json().map((w) => w.id)).toEqual([1]);
    expect(() => svc.users.createToken(ed.user.id, { name: "x", workspaceIds: [1] })).toThrow(
      /role in workspace 1/,
    );
  });
});
