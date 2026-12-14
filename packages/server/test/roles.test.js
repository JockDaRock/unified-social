import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { ROUTE_CAPS } from "../src/route-caps.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { makeUser, bearer } from "../../../test-support/users.js";

const host = "127.0.0.1:4777";
let ctx, app, mock, svc, owner, agent, xId, u;

function seedAccount(platform, ext, handle, workspaceId = 1) {
  return Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, meta, status, workspace_id) VALUES (?,?,?,?,?,'{}','connected',?)",
      )
      .run(platform, ext, handle, handle, ctx.vault.put("T"), workspaceId).lastInsertRowid,
  );
}

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-roles-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, ...bearer(ctx.config.apiToken) };
  agent = { host, ...bearer(ctx.config.agentToken) };
  svc.apps.putApp("x", { clientId: "Q2xpZW50SUQxMjM0NTY", extra: { clientType: "public" } });
  xId = seedAccount("x", "42", "alex");
  const ws2 = (
    await app.inject({
      method: "POST",
      url: "/v1/workspaces",
      headers: owner,
      payload: { name: "Client B" },
    })
  ).json();
  u = {
    ws2: ws2.id,
    viewer: await makeUser(svc, "vera", { 1: "viewer" }),
    editor: await makeUser(svc, "eddie", { 1: "editor", [ws2.id]: "viewer" }),
    publisher: await makeUser(svc, "pam", { 1: "publisher" }),
    admin: await makeUser(svc, "ada", { 1: "admin" }),
  };
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

const as = (who) =>
  who === "owner" ? owner : who === "agent" ? agent : { host, ...bearer(u[who].token) };
const call = (who, method, url, payload, extra = {}) =>
  app.inject({ method, url, headers: { ...as(who), ...extra }, payload });
const draft = async (who = "owner", extra = {}) =>
  (
    await call(who, "POST", "/v1/posts", {
      content: "Hello",
      variants: [{ accountId: xId }],
      ...extra,
    })
  ).json();
const setStatus = (id, status, at = null) =>
  ctx.db.prepare("UPDATE posts SET status = ?, scheduled_at = ? WHERE id = ?").run(status, at, id);
const future = () => new Date(Date.now() + 3 * 3600_000).toISOString();

describe("every route has a capability", () => {
  it("each registered /v1 route is listed in ROUTE_CAPS (no route is unchecked)", () => {
    const missing = app.routeTable
      .filter((r) => r.url.startsWith("/v1/"))
      .map((r) => `${r.method} ${r.url}`)
      .filter((k) => !(k in ROUTE_CAPS));
    expect(missing).toEqual([]);
  });
});

describe("Viewer / Analyst: read everything, change nothing", () => {
  it("reads posts, campaigns, analytics, inbox, trends and influencers", async () => {
    for (const url of [
      "/v1/posts",
      "/v1/campaigns",
      "/v1/analytics/overview",
      "/v1/inbox",
      "/v1/trends",
      "/v1/influencers",
      "/v1/accounts",
      "/v1/settings",
    ]) {
      const r = await call("viewer", "GET", url);
      expect(r.statusCode, url).toBe(200);
    }
  });
  it("is refused every change with a clear message", async () => {
    const p = await draft();
    const cases = [
      ["POST", "/v1/posts", { content: "x" }, /Your role \(Viewer\) can't create posts/],
      ["PATCH", `/v1/posts/${p.id}`, { content: "y" }, /can't edit draft posts/],
      ["POST", "/v1/campaigns", { name: "C" }, /can't create or edit campaigns/],
      ["POST", `/v1/posts/${p.id}/approve`, { publish: "hold" }, /can't approve posts/],
      ["PATCH", "/v1/settings", { ownerName: "x" }, /can't change global settings/],
      ["POST", "/v1/media/upload?name=a.png", "x", /can't upload media/],
    ];
    for (const [m, url, body, msg] of cases) {
      const r = await call("viewer", m, url, body);
      expect(r.statusCode, url).toBe(403);
      expect(r.json().error).toBe("forbidden_role");
      expect(r.json().message).toMatch(msg);
    }
  });
});

describe("Editor", () => {
  it("creates and edits drafts, uploads media, creates and edits campaigns", async () => {
    const p = await draft("editor");
    expect(p.status).toBe("draft");
    expect(
      (await call("editor", "PATCH", `/v1/posts/${p.id}`, { content: "edited" })).statusCode,
    ).toBe(200);
    const c = await call("editor", "POST", "/v1/campaigns", { name: "Launch" });
    expect(c.statusCode).toBe(201);
    expect(
      (await call("editor", "PATCH", `/v1/campaigns/${c.json().id}`, { brief: "b" })).statusCode,
    ).toBe(200);
  });
  it("can't approve, schedule, publish, delete campaigns, or edit approved/scheduled posts", async () => {
    const p = await draft();
    const c = (await call("owner", "POST", "/v1/campaigns", { name: "C" })).json();
    const deny = async (m, url, body, msg) => {
      const r = await call("editor", m, url, body);
      expect(r.statusCode, `${m} ${url}`).toBe(403);
      expect(r.json().message).toMatch(msg);
    };
    await deny(
      "POST",
      `/v1/posts/${p.id}/approve`,
      { publish: "hold" },
      /Your role \(Editor\) can't approve posts/,
    );
    await deny("POST", `/v1/posts/${p.id}/schedule`, { at: future() }, /can't schedule posts/);
    await deny("POST", `/v1/posts/${p.id}/publish-now`, {}, /can't publish posts/);
    await deny("DELETE", `/v1/campaigns/${c.id}`, undefined, /can't delete campaigns/);
    await deny("DELETE", `/v1/posts/${p.id}`, undefined, /can't delete posts/);
    setStatus(p.id, "scheduled", future());
    await deny(
      "PATCH",
      `/v1/posts/${p.id}`,
      { content: "sneaky" },
      /can't edit approved, scheduled or published posts/,
    );
    setStatus(p.id, "approved");
    await deny("PATCH", `/v1/posts/${p.id}`, { status: "draft" }, /can't edit approved/);
    await deny("POST", `/v1/posts/${p.id}/cancel`, {}, /can't move posts back to Draft/);
    expect(ctx.db.prepare("SELECT content FROM posts WHERE id = ?").pluck().get(p.id)).toBe(
      "Hello",
    );
  });
  it("can't change settings, connect accounts or manage users", async () => {
    for (const [m, url, body] of [
      ["PATCH", "/v1/settings", { ownerName: "x" }],
      ["DELETE", `/v1/accounts/${xId}`, undefined],
      ["POST", "/v1/oauth/x/start", {}],
      ["GET", "/v1/users", undefined],
      ["POST", "/v1/invites", { role: "viewer" }],
      ["PATCH", "/v1/workspaces/1", { name: "Renamed" }],
    ]) {
      const r = await call("editor", m, url, body);
      expect(r.statusCode, `${m} ${url}`).toBe(403);
    }
  });
});

describe("Publisher", () => {
  it("approves (hold / schedule), edits scheduled posts and moves them back to Draft", async () => {
    const p = await draft("editor");
    const held = await call("publisher", "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    expect(held.statusCode).toBe(200);
    expect(held.json().action).toBe("approved");
    const s = await call("publisher", "POST", `/v1/posts/${p.id}/approve`, {
      publish: "schedule",
      at: future(),
    });
    expect(s.statusCode).toBe(200);
    expect(s.json().action).toBe("scheduled");
    expect((await call("publisher", "POST", `/v1/posts/${p.id}/cancel`, {})).statusCode).toBe(200);
    expect(
      (await call("publisher", "PATCH", `/v1/posts/${p.id}`, { content: "fixed" })).statusCode,
    ).toBe(200);
  });
  it("can't delete campaigns, change settings or manage users", async () => {
    const c = (await call("owner", "POST", "/v1/campaigns", { name: "C" })).json();
    expect((await call("publisher", "DELETE", `/v1/campaigns/${c.id}`)).json().message).toMatch(
      /Your role \(Publisher\) can't delete campaigns/,
    );
    expect((await call("publisher", "PATCH", "/v1/settings", { ownerName: "x" })).statusCode).toBe(
      403,
    );
    expect((await call("publisher", "GET", "/v1/users")).statusCode).toBe(403);
  });
});

describe("Admin", () => {
  it("deletes campaigns, manages users and workspace settings in their workspace", async () => {
    const c = (await call("owner", "POST", "/v1/campaigns", { name: "C" })).json();
    expect((await call("admin", "DELETE", `/v1/campaigns/${c.id}`)).statusCode).toBe(200);
    const list = await call("admin", "GET", "/v1/users");
    expect(list.statusCode).toBe(200);
    expect(list.json().users.map((x) => x.username)).toEqual(
      expect.arrayContaining(["owner", "vera", "eddie", "pam", "ada"]),
    );
    const inv = await call("admin", "POST", "/v1/invites", { role: "editor" });
    expect(inv.statusCode).toBe(201);
    expect(inv.json().url).toMatch(/#\/invite\//);
    const r = await call("admin", "PUT", `/v1/users/${u.viewer.user.id}/roles/1`, {
      role: "editor",
    });
    expect(r.statusCode).toBe(200);
    expect((await call("admin", "PATCH", "/v1/workspaces/1", { name: "Renamed" })).statusCode).toBe(
      200,
    );
  });
  it("can't touch global settings, the owner, or grant Admin", async () => {
    expect((await call("admin", "PATCH", "/v1/settings", { ownerName: "x" })).statusCode).toBe(403);
    expect((await call("admin", "POST", "/v1/workspaces", { name: "New" })).statusCode).toBe(403);
    expect((await call("admin", "GET", "/v1/network")).statusCode).toBe(403);
    // Admin of workspace 1 can't grant Admin there (owner only), and can't touch ws2 at all.
    const grant = await call("admin", "PUT", `/v1/users/${u.editor.user.id}/roles/1`, {
      role: "admin",
    });
    expect(grant.statusCode).toBe(403);
    expect(grant.json().error).toBe("owner_only");
    expect(
      (
        await call("admin", "PUT", `/v1/users/${u.editor.user.id}/roles/${u.ws2}`, {
          role: "viewer",
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await call("admin", "PUT", `/v1/users/${svc.users.ownerId()}/roles/1`, { role: "viewer" }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await call("admin", "POST", "/v1/invites", {
          roles: [{ workspaceId: 1, role: "admin" }],
        })
      ).statusCode,
    ).toBe(403);
    expect((await call("admin", "POST", `/v1/users/${u.viewer.user.id}/disable`)).statusCode).toBe(
      403,
    );
  });
});

describe("owner and agent keys keep their access", () => {
  it("the owner token can do everything it could before", async () => {
    const p = await draft();
    expect(
      (await call("owner", "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" })).statusCode,
    ).toBe(200);
    expect((await call("owner", "PATCH", "/v1/settings", { ownerName: "Alex" })).statusCode).toBe(
      200,
    );
    expect((await call("owner", "GET", "/v1/users?all=true")).json().users.length).toBe(5);
    const me = (await call("owner", "GET", "/v1/me")).json();
    expect(me.role).toBe("owner");
    expect(me.user.isOwner).toBe(true);
  });
  it("agent keys still draft but can't approve (same messages as before)", async () => {
    const p = await draft("agent");
    expect(p.status).toBe("draft");
    const r = await call("agent", "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe("owner_only");
  });
});

describe("workspace isolation", () => {
  it("users only see and act in workspaces they have a role in", async () => {
    const ws = (await call("viewer", "GET", "/v1/workspaces")).json();
    expect(ws.map((w) => w.id)).toEqual([1]);
    expect(ws[0].role).toBe("viewer");
    const r = await call("viewer", "GET", "/v1/posts", undefined, {
      "x-unified-social-workspace": String(u.ws2),
    });
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe("workspace_forbidden");
    expect((await call("viewer", "GET", `/v1/workspaces/${u.ws2}`)).statusCode).toBe(403);
    // The editor is a Viewer in workspace 2: reads there, can't create there.
    const h = { "x-unified-social-workspace": String(u.ws2) };
    expect((await call("editor", "GET", "/v1/posts", undefined, h)).statusCode).toBe(200);
    const c = await call("editor", "POST", "/v1/posts", { content: "x" }, h);
    expect(c.json().message).toMatch(/Your role \(Viewer\) can't create posts/);
  });
});

describe("personal tokens: scopes ∩ CURRENT role", () => {
  it("a read-only token of an Admin can't write; an analytics token can't read posts", async () => {
    const ro = svc.users.createToken(u.admin.user.id, { name: "ro", scopes: ["read"] });
    const r = await app.inject({
      method: "POST",
      url: "/v1/campaigns",
      headers: { host, ...bearer(ro.token) },
      payload: { name: "x" },
    });
    expect(r.statusCode).toBe(403);
    expect(r.json().message).toMatch(/token's scopes/);
    const an = svc.users.createToken(u.admin.user.id, { name: "an", scopes: ["analytics"] });
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/v1/analytics/overview",
          headers: { host, ...bearer(an.token) },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/v1/posts",
          headers: { host, ...bearer(an.token) },
        })
      ).statusCode,
    ).toBe(403);
  });
  it("a full-scope token never exceeds the role (Viewer token stays read-only)", async () => {
    const r = await call("viewer", "POST", "/v1/posts", { content: "x" });
    expect(r.statusCode).toBe(403);
  });
  it("downgrading or disabling the owner of a token takes effect on the very next request", async () => {
    expect((await call("editor", "POST", "/v1/posts", { content: "a" })).statusCode).toBe(201);
    await call("admin", "PUT", `/v1/users/${u.editor.user.id}/roles/1`, { role: "viewer" });
    const r = await call("editor", "POST", "/v1/posts", { content: "b" });
    expect(r.statusCode).toBe(403);
    expect(r.json().message).toMatch(/Viewer/);
    await call("owner", "POST", `/v1/users/${u.editor.user.id}/disable`);
    expect((await call("editor", "GET", "/v1/posts")).statusCode).toBe(401);
  });
  it("revoked and expired tokens stop working; only hashes are stored; last use is shown", async () => {
    expect((await call("viewer", "GET", "/v1/posts")).statusCode).toBe(200);
    const list = (await app.inject({ method: "GET", url: "/v1/me/tokens", headers: owner })).json();
    expect(Array.isArray(list)).toBe(true);
    const row = ctx.db.prepare("SELECT * FROM api_tokens WHERE id = ?").get(u.viewer.tokenId);
    expect(row.token_hash).not.toContain(u.viewer.token);
    expect(JSON.stringify(row)).not.toContain(u.viewer.token);
    expect(row.last_used_at).toBeTruthy();
    svc.users.revokeToken(u.viewer.user.id, u.viewer.tokenId);
    expect((await call("viewer", "GET", "/v1/posts")).statusCode).toBe(401);
    const t = svc.users.createToken(u.viewer.user.id, { name: "short", expiresInDays: 1 });
    ctx.db
      .prepare("UPDATE api_tokens SET expires_at = ? WHERE id = ?")
      .run("2020-01-01T00:00:00.000Z", t.id);
    expect(
      (await app.inject({ method: "GET", url: "/v1/posts", headers: { host, ...bearer(t.token) } }))
        .statusCode,
    ).toBe(401);
  });
  it("tokens can't mint tokens; a token limited to one workspace stays there", async () => {
    const r = await call("editor", "POST", "/v1/me/tokens", { name: "x" });
    expect(r.statusCode).toBe(403);
    const one = svc.users.createToken(u.editor.user.id, { name: "ws1", workspaceId: 1 });
    const h = { host, ...bearer(one.token), "x-unified-social-workspace": String(u.ws2) };
    expect((await app.inject({ method: "GET", url: "/v1/posts", headers: h })).statusCode).toBe(
      403,
    );
  });
  it("audit rows record which user and token acted", async () => {
    const p = await draft("editor");
    const row = ctx.db
      .prepare(
        "SELECT actor, user_id, token_id FROM audit_events WHERE action = 'post.create_draft' AND resource = ?",
      )
      .get(`post:${p.id}`);
    expect(row).toEqual({
      actor: "user:eddie",
      user_id: u.editor.user.id,
      token_id: u.editor.tokenId,
    });
    const o = await draft("owner");
    const orow = ctx.db
      .prepare(
        "SELECT actor, user_id, token_id FROM audit_events WHERE action = 'post.create_draft' AND resource = ?",
      )
      .get(`post:${o.id}`);
    expect(orow).toEqual({ actor: "user", user_id: svc.users.ownerId(), token_id: null });
  });
});

describe("sign-in sessions", () => {
  const login = (username, password, extra = {}) =>
    app.inject({
      method: "POST",
      url: "/v1/auth/login",
      headers: { host, ...extra },
      payload: { username, password },
    });
  const cookieOf = (r) => String(r.headers["set-cookie"]).split(";")[0];

  it("sets an httpOnly SameSite=Strict cookie; writes need the CSRF token", async () => {
    const r = await login("eddie", u.editor.password);
    expect(r.statusCode).toBe(200);
    const sc = String(r.headers["set-cookie"]);
    expect(sc).toMatch(/HttpOnly/);
    expect(sc).toMatch(/SameSite=Strict/);
    const cookie = cookieOf(r);
    const { csrf } = r.json();
    const h = { host, cookie };
    expect((await app.inject({ method: "GET", url: "/v1/posts", headers: h })).statusCode).toBe(
      200,
    );
    const no = await app.inject({
      method: "POST",
      url: "/v1/posts",
      headers: h,
      payload: { content: "x" },
    });
    expect(no.statusCode).toBe(403);
    expect(no.json().error).toBe("csrf_failed");
    const ok = await app.inject({
      method: "POST",
      url: "/v1/posts",
      headers: { ...h, "x-csrf-token": csrf },
      payload: { content: "x" },
    });
    expect(ok.statusCode).toBe(201);
    const sess = (await app.inject({ method: "GET", url: "/v1/auth/session", headers: h })).json();
    expect(sess.user.username).toBe("eddie");
    expect(sess.csrf).toBe(csrf);
    await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: { ...h, "x-csrf-token": csrf },
    });
    expect((await app.inject({ method: "GET", url: "/v1/posts", headers: h })).statusCode).toBe(
      401,
    );
  });
  it("locks the account after 5 wrong passwords and the address after 10", async () => {
    for (let i = 0; i < 5; i++)
      expect((await login("pam", "wrong password!")).statusCode).toBe(401);
    const locked = await login("pam", u.publisher.password);
    expect(locked.statusCode).toBe(429);
    expect(locked.json().message).toMatch(/Too many failed/);
    for (let i = 0; i < 5; i++) await login("nobody", "wrong password!");
    expect((await login("vera", u.viewer.password)).statusCode).toBe(429);
  });
  it("invites are the only way in: bad codes fail, used codes can't be reused", async () => {
    const inv = svc.users.createInvite(svc.users.ownerId(), {
      roles: [{ workspaceId: 1, role: "viewer" }],
    });
    const prev = await app.inject({
      method: "GET",
      url: `/v1/auth/invites/${inv.code}`,
      headers: { host },
    });
    expect(prev.json().roles[0].role).toBe("viewer");
    const acc = await app.inject({
      method: "POST",
      url: `/v1/auth/invites/${inv.code}/accept`,
      headers: { host },
      payload: { username: "newbie", password: "a long enough pass" },
    });
    expect(acc.statusCode).toBe(200);
    expect(String(acc.headers["set-cookie"])).toMatch(/us_session=/);
    const again = await app.inject({
      method: "POST",
      url: `/v1/auth/invites/${inv.code}/accept`,
      headers: { host },
      payload: { username: "other", password: "a long enough pass" },
    });
    expect(again.statusCode).toBe(410);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/v1/auth/invites/notarealcode123",
          headers: { host },
        })
      ).statusCode,
    ).toBe(410);
    const hash = ctx.db
      .prepare("SELECT password_hash FROM users WHERE username = 'newbie'")
      .pluck()
      .get();
    expect(hash).toMatch(/^scrypt\$32768\$8\$1\$/);
  });
  it("the owner can set a password on the PC and sign in with it; old access keeps working", async () => {
    const r = await app.inject({
      method: "PUT",
      url: "/v1/me/password",
      headers: owner,
      payload: { password: "alexs new password" },
    });
    expect(r.statusCode).toBe(200);
    expect((await login("owner", "alexs new password")).statusCode).toBe(200);
    expect((await call("owner", "GET", "/v1/posts")).statusCode).toBe(200);
  });
});

describe("local listener refuses proxied requests", () => {
  it("a tunnel pointed at the PC port gets 403 even with the owner token", async () => {
    const r = await app.inject({
      method: "GET",
      url: "/v1/posts",
      headers: { ...owner, "x-forwarded-for": "203.0.113.9" },
    });
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe("proxied_to_local_port");
    const cf = await app.inject({
      method: "GET",
      url: "/v1/health",
      headers: { host, "cf-connecting-ip": "203.0.113.9" },
    });
    expect(cf.statusCode).toBe(403);
  });
});

describe("internet mode protections", () => {
  let inet;
  const PUB = "https://social.example.com";
  beforeEach(async () => {
    inet = await buildServer({
      ctx,
      services: svc,
      internet: { publicUrl: PUB, trustedProxies: ["127.0.0.1"] },
    });
  });
  afterEach(() => inet.close());
  const viaProxy = {
    host: "social.example.com",
    "x-forwarded-proto": "https",
    "x-forwarded-for": "198.51.100.7",
  };
  const req = (method, url, headers = {}, payload) =>
    inet.inject({
      method,
      url,
      headers: { ...viaProxy, ...headers },
      payload,
      remoteAddress: "127.0.0.1",
    });

  it("requires HTTPS, the public Host and the public Origin", async () => {
    const plain = await inet.inject({
      method: "GET",
      url: "/v1/health",
      headers: { host: "social.example.com" },
      remoteAddress: "127.0.0.1",
    });
    expect(plain.json().error).toBe("https_required");
    // X-Forwarded-Proto from an untrusted peer is ignored.
    const spoof = await inet.inject({
      method: "GET",
      url: "/v1/health",
      headers: viaProxy,
      remoteAddress: "203.0.113.5",
    });
    expect(spoof.json().error).toBe("https_required");
    expect((await req("GET", "/v1/health", { host: "evil.example.com" })).json().error).toBe(
      "forbidden_host",
    );
    expect(
      (await req("GET", "/v1/health", { origin: "https://evil.example.com" })).json().error,
    ).toBe("forbidden_origin");
    const ok = await req("GET", "/v1/health", { origin: PUB });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["strict-transport-security"]).toBeTruthy();
    expect(ok.json().via).toBe("internet");
  });
  it("accepts HTTP only behind an explicitly trusted gateway", async () => {
    const gateway = await buildServer({
      ctx,
      services: svc,
      internet: {
        publicUrl: PUB,
        uiUrl: "https://testing.example.com/app",
        trustGatewayHttp: true,
      },
    });
    try {
      const inject = (headers = {}) =>
        gateway.inject({
          method: "GET",
          url: "/v1/health",
          headers: { host: "social.example.com", ...headers },
          remoteAddress: "10.0.0.5",
        });
      expect((await inject()).statusCode).toBe(200);
      expect((await inject({ host: "evil.example.com" })).json().error).toBe("forbidden_host");
      expect((await inject({ origin: "https://evil.example.com" })).json().error).toBe(
        "forbidden_origin",
      );
    } finally {
      await gateway.close();
    }
  });
  it("accepts a rewritten Host only behind an explicitly trusted gateway", async () => {
    const gateway = await buildServer({
      ctx,
      services: svc,
      internet: {
        publicUrl: PUB,
        uiUrl: "https://testing.example.com/app",
        trustGatewayHttp: true,
        trustGatewayHost: true,
      },
    });
    try {
      const inject = (headers = {}) =>
        gateway.inject({
          method: "GET",
          url: "/v1/health",
          headers: { host: "unified-social.default.svc.cluster.local", ...headers },
          remoteAddress: "10.0.0.5",
        });
      expect((await inject()).statusCode).toBe(200);
      expect((await inject({ origin: "https://evil.example.com" })).json().error).toBe(
        "forbidden_origin",
      );
    } finally {
      await gateway.close();
    }
  });
  it("refuses local shortcuts: owner token, agent keys, pairing codes, OAuth", async () => {
    expect((await req("GET", "/v1/posts", bearer(ctx.config.apiToken))).statusCode).toBe(401);
    expect((await req("GET", "/v1/posts", bearer(ctx.config.agentToken))).statusCode).toBe(401);
    expect(
      (await req("POST", "/v1/pairing/claim", {}, { code: "ABCD-EFGH", name: "x" })).statusCode,
    ).toBe(403);
    // TikTok's desktop login only returns to 127.0.0.1: its callback stays PC-only here.
    expect((await req("GET", "/v1/oauth/tiktok/callback?code=1&state=2")).statusCode).toBe(403);
    // Callbacks that may use the public redirect URI are state-checked (unknown state -> error).
    const cb = await req("GET", "/v1/oauth/x/callback?code=1&state=2");
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toMatch(/^https:\/\/social\.example\.com\/#\/setup\/x\?error=/);
    // /v1/oauth needs a signed-in owner over the internet.
    expect((await req("POST", "/v1/oauth/x/start", bearer(u.admin.token))).statusCode).toBe(403);
  });
  it("sign-in sets a Secure __Host- cookie; personal tokens work; PC-only settings stay on the PC", async () => {
    const r = await req(
      "POST",
      "/v1/auth/login",
      {},
      { username: "ada", password: u.admin.password },
    );
    expect(r.statusCode).toBe(200);
    const sc = String(r.headers["set-cookie"]);
    expect(sc).toMatch(/^__Host-us_session=/);
    expect(sc).toMatch(/Secure/);
    expect((await req("GET", "/v1/posts", bearer(u.viewer.token))).statusCode).toBe(200);
    await svc.users.setPassword(svc.users.ownerId(), "owner password here");
    const o = await req(
      "POST",
      "/v1/auth/login",
      {},
      { username: "owner", password: "owner password here" },
    );
    const cookie = String(o.headers["set-cookie"]).split(";")[0];
    const put = await req(
      "PUT",
      "/v1/network",
      { cookie, "x-csrf-token": o.json().csrf },
      { enabled: true },
    );
    expect(put.statusCode).toBe(403);
    expect(put.json().error).toBe("pc_only");
  });
});
