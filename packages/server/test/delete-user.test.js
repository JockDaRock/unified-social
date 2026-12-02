import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { makeUser, bearer } from "../../../test-support/users.js";

const host = "127.0.0.1:4777";
const T = () => new Date().toISOString();
let ctx, app, mock, svc, owner, victim, admin, postId;

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-del-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, ...bearer(ctx.config.apiToken) };
  victim = await makeUser(svc, "sam.k", { 1: "editor" });
  admin = await makeUser(svc, "ada", { 1: "admin" });
  const t = T();
  ctx.db
    .prepare(
      "INSERT INTO campaigns (workspace_id, name, color, status, created_by, created_at, updated_at) VALUES (1, 'Keep me', '#7c5cff', 'active', 'user:sam.k', ?, ?)",
    )
    .run(t, t);
  const campId = ctx.db.prepare("SELECT id FROM campaigns WHERE name = 'Keep me'").pluck().get();
  ctx.db
    .prepare(
      "INSERT INTO posts (workspace_id, status, origin, content, created_at, updated_at) VALUES (1, 'draft', 'user:sam.k', 'Sam''s draft', ?, ?)",
    )
    .run(t, t);
  postId = ctx.db.prepare("SELECT id FROM posts ORDER BY id DESC").pluck().get();
  ctx.db
    .prepare(
      "INSERT INTO post_campaigns (post_id, campaign_id, added_by, added_at) VALUES (?, ?, 'user:sam.k', ?)",
    )
    .run(postId, campId, t);
  ctx.db
    .prepare(
      "INSERT INTO audit_events (actor, action, resource, workspace_id, user_id) VALUES ('user:sam.k', 'post.create_draft', ?, 1, ?)",
    )
    .run(`post:${postId}`, victim.user.id);
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

describe("DELETE /v1/users/:userId (owner only)", () => {
  it("soft-deletes: access dies at once, posts/campaigns/audit survive, username can be re-invited", async () => {
    const beforePosts = ctx.db.prepare("SELECT COUNT(*) FROM posts").pluck().get();
    const beforeCamps = ctx.db.prepare("SELECT COUNT(*) FROM campaigns").pluck().get();
    const beforeLinks = ctx.db.prepare("SELECT COUNT(*) FROM post_campaigns").pluck().get();
    const beforeAudit = ctx.db
      .prepare("SELECT COUNT(*) FROM audit_events WHERE user_id = ?")
      .pluck()
      .get(victim.user.id);

    const r = await app.inject({
      method: "DELETE",
      url: `/v1/users/${victim.user.id}`,
      headers: owner,
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      status: "deleted",
      formerUsername: "sam.k",
      username: null,
    });
    expect(r.json().displayName).toMatch(/Deleted user \(sam\.k\)/);

    expect(
      (
        await app.inject({
          method: "GET",
          url: "/v1/me",
          headers: { host, ...bearer(victim.token) },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/v1/auth/login",
          headers: { host },
          payload: { username: "sam.k", password: victim.password },
        })
      ).statusCode,
    ).toBe(401);

    const users = (
      await app.inject({ method: "GET", url: "/v1/users?all=true", headers: owner })
    ).json().users;
    expect(
      users.find((u) => u.username === "sam.k" || u.formerUsername === "sam.k"),
    ).toBeUndefined();
    expect(
      ctx.db
        .prepare("SELECT COUNT(*) FROM workspace_members WHERE user_id = ?")
        .pluck()
        .get(victim.user.id),
    ).toBe(0);
    expect(
      ctx.db
        .prepare("SELECT COUNT(*) FROM api_tokens WHERE user_id = ? AND revoked_at IS NULL")
        .pluck()
        .get(victim.user.id),
    ).toBe(0);

    expect(ctx.db.prepare("SELECT COUNT(*) FROM posts").pluck().get()).toBe(beforePosts);
    expect(ctx.db.prepare("SELECT COUNT(*) FROM campaigns").pluck().get()).toBe(beforeCamps);
    expect(ctx.db.prepare("SELECT COUNT(*) FROM post_campaigns").pluck().get()).toBe(beforeLinks);
    expect(
      ctx.db
        .prepare("SELECT COUNT(*) FROM audit_events WHERE user_id = ?")
        .pluck()
        .get(victim.user.id),
    ).toBe(beforeAudit);
    expect(svc.users.get(victim.user.id).displayName).toMatch(/Deleted user/);

    const inv = await app.inject({
      method: "POST",
      url: "/v1/invites",
      headers: owner,
      payload: { roles: [{ workspaceId: 1, role: "viewer" }] },
    });
    const again = await svc.users.acceptInvite(inv.json().code, {
      username: "sam.k",
      password: "brand-new-password-1",
      displayName: "Sam Again",
    });
    expect(again.username).toBe("sam.k");
    expect(again.id).not.toBe(victim.user.id);
  });

  it("can't delete the owner or yourself; Admins get 403", async () => {
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/v1/users/${svc.users.ownerId()}`,
          headers: owner,
        })
      ).json().error,
    ).toBe("owner_protected");
    expect(svc.users.deleteUser.bind(null, victim.user.id, victim.user.id)).toThrow(/own account/);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/v1/users/${victim.user.id}`,
          headers: { host, ...bearer(admin.token) },
        })
      ).statusCode,
    ).toBe(403);
  });

  it("revokes pending invites they created; other pending invites stay", async () => {
    const pending = (
      await app.inject({
        method: "POST",
        url: "/v1/invites",
        headers: { host, ...bearer(admin.token) },
        payload: { roles: [{ workspaceId: 1, role: "viewer" }], note: "from ada" },
      })
    ).json();
    const raw = (
      await app.inject({
        method: "POST",
        url: "/v1/invites",
        headers: owner,
        payload: { roles: [{ workspaceId: 1, role: "viewer" }], note: "victim-sent" },
      })
    ).json();
    ctx.db
      .prepare("UPDATE user_invites SET created_by = ? WHERE id = ?")
      .run(victim.user.id, raw.id);

    await app.inject({ method: "DELETE", url: `/v1/users/${victim.user.id}`, headers: owner });

    expect(
      ctx.db.prepare("SELECT revoked_at FROM user_invites WHERE id = ?").pluck().get(raw.id),
    ).toBeTruthy();
    expect(
      ctx.db.prepare("SELECT revoked_at FROM user_invites WHERE id = ?").pluck().get(pending.id),
    ).toBeNull();
  });
});
