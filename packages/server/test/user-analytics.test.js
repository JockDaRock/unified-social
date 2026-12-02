import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "@unified-social/mcp";
import { Database, migrate, openContext, verifyData } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";
import { makeUser, bearer } from "../../../test-support/users.js";

const host = "127.0.0.1:4777";
const A = "https://api.x.com";
let ctx, app, mock, owner, agent, svc, ids;

function seedAccount(platform, externalId, handle, token, extra = {}) {
  const appRow = svc.apps.row(platform === "x" ? "x" : "facebook");
  const info = ctx.db
    .prepare(
      "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, refresh_token_ref, token_expires_at, developer_app_id, meta, status, workspace_id) VALUES (?,?,?,?,?,?,?,?,?, 'connected', ?)",
    )
    .run(
      platform,
      externalId,
      handle,
      handle,
      ctx.vault.put(token),
      extra.refreshToken ? ctx.vault.put(extra.refreshToken) : null,
      extra.expiresAt ?? null,
      appRow.id,
      JSON.stringify(extra.meta ?? {}),
      extra.workspaceId ?? 1,
    );
  return Number(info.lastInsertRowid);
}

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-uan-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
  svc.apps.putApp("meta", { clientId: "1234567", clientSecret: "test-meta-app-secret" });
  svc.apps.putApp("x", { clientId: "Q2xpZW50SUQxMjM0NTY", extra: { clientType: "public" } });
  const future = new Date(Date.now() + 3600_000).toISOString();
  ids = {
    fb: seedAccount("facebook", "PAGE1", "Acme Co", "PAGETOKEN"),
    x: seedAccount("x", "42", "alex", "XAT", { refreshToken: "XRT", expiresAt: future }),
  };
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });
const as = (token, extra = {}) => ({ host, ...bearer(token), ...extra });
const post = (id) => ctx.db.prepare("SELECT * FROM posts WHERE id = ?").get(id);
const draft = async (who = owner, extra = {}) => {
  const r = await inject(who, "POST", "/v1/posts", {
    content: "Hello X",
    variants: [{ accountId: ids.x }],
    ...extra,
  });
  expect(r.statusCode).toBe(201);
  return r.json();
};
let tweet = 1000;
const mockTweet = () => on(mock, A, "POST", "/2/tweets", 201, { data: { id: String(++tweet) } });
const metric = (publicationId, m, value, date = "2026-11-19") =>
  ctx.db
    .prepare(
      "INSERT INTO metric_snapshots (target_type, target_id, metric, date, value, source) VALUES ('post', ?, ?, ?, ?, 'x')",
    )
    .run(publicationId, m, date, value);
const pubOf = (postId) =>
  ctx.db
    .prepare(
      "SELECT pub.id FROM publications pub JOIN post_variants v ON v.id = pub.variant_id WHERE v.post_id = ? ORDER BY pub.id",
    )
    .pluck()
    .all(postId);

describe("attribution is recorded going forward", () => {
  it("owner approve + publish now from the dashboard: owner created, approved and published", async () => {
    const p = await draft();
    mockTweet();
    const r = await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "now" });
    expect(r.statusCode).toBe(200);
    const row = post(p.id);
    const oid = svc.users.ownerId();
    expect(row).toMatchObject({
      status: "published",
      created_by_user_id: oid,
      created_via: "dashboard",
      approved_by_user_id: oid,
      approved_by_actor: "user",
      approved_via: "dashboard",
      published_by_user_id: oid,
      published_via: "dashboard",
      publish_action: "now",
      attribution_source: "live",
    });
    expect(row.approved_at).toBeTruthy();
    expect(row.publish_requested_at).toBeTruthy();
  });

  it("a Publisher's personal token approves over the API (api) or MCP (mcp); agent keys never own a post", async () => {
    const pub = await makeUser(svc, "pat", { 1: "publisher" });
    // Agent (workspace key over MCP) drafts: credited to the owner as creator, channel mcp.
    const a = await draft({ ...agent, "x-unified-social-actor": "mcp" });
    expect(post(a.id)).toMatchObject({
      created_by_user_id: svc.users.ownerId(),
      created_by_actor: "agent:mcp",
      created_via: "mcp",
      origin: "agent:mcp",
    });
    // A named non-MCP agent (agent:script) is the api channel, still credited to the owner.
    const a2 = await draft({ ...agent, "x-unified-social-actor": "script" });
    expect(post(a2.id)).toMatchObject({
      created_by_user_id: svc.users.ownerId(),
      created_via: "api",
    });
    // An agent key can't approve at all.
    expect(
      (await inject(agent, "POST", `/v1/posts/${a.id}/approve`, { publish: "now" })).statusCode,
    ).toBe(403);

    mockTweet();
    const r = await inject(as(pub.token), "POST", `/v1/posts/${a.id}/approve`, { publish: "now" });
    expect(r.statusCode).toBe(200);
    expect(post(a.id)).toMatchObject({
      approved_by_user_id: pub.user.id,
      approved_by_actor: "user:pat",
      approved_via: "api",
      published_by_user_id: pub.user.id,
      publish_action: "now",
    });

    const b = await draft(as(pub.token, { "x-unified-social-actor": "mcp" }));
    expect(post(b.id)).toMatchObject({ created_by_user_id: pub.user.id, created_via: "mcp" });
    mockTweet();
    await inject(
      as(pub.token, { "x-unified-social-actor": "mcp" }),
      "POST",
      `/v1/posts/${b.id}/approve`,
      {
        publish: "now",
      },
    );
    expect(post(b.id)).toMatchObject({ approved_by_user_id: pub.user.id, approved_via: "mcp" });
  });

  it("scheduled posts: the approver stays responsible when the job runner publishes", async () => {
    const pub = await makeUser(svc, "sam", { 1: "publisher" });
    const p = await draft();
    const at = new Date(Date.now() + 2 * 3600_000).toISOString();
    const r = await inject(as(pub.token), "POST", `/v1/posts/${p.id}/approve`, {
      publish: "schedule",
      at,
    });
    expect(r.statusCode).toBe(200);
    expect(post(p.id)).toMatchObject({
      status: "scheduled",
      approved_by_user_id: pub.user.id,
      published_by_user_id: pub.user.id,
      publish_action: "schedule",
    });
    mockTweet();
    await svc.posts.publishVariant(p.variants[0].id);
    expect(post(p.id)).toMatchObject({
      status: "published",
      approved_by_user_id: pub.user.id,
      published_by_user_id: pub.user.id,
      published_by_actor: "user:sam",
    });
  });
});

describe("analytics by user", () => {
  async function seedActivity() {
    const pat = await makeUser(svc, "pat", { 1: "publisher" });
    const vic = await makeUser(svc, "vic", { 1: "viewer" });
    const ed = await makeUser(svc, "ed", { 1: "editor" });
    const approveNow = async (who, extra) => {
      const p = await draft(as(ed.token), extra);
      mockTweet();
      const r = await inject(who, "POST", `/v1/posts/${p.id}/approve`, { publish: "now" });
      expect(r.statusCode).toBe(200);
      return p.id;
    };
    const p1 = await approveNow(as(pat.token));
    const p2 = await approveNow(as(pat.token), {
      variants: [{ accountId: ids.x, text: "second" }],
    });
    const p3 = await approveNow(owner);
    metric(pubOf(p1)[0], "impression_count", 900, "2026-11-18");
    metric(pubOf(p1)[0], "impression_count", 1000);
    metric(pubOf(p1)[0], "like_count", 40);
    metric(pubOf(p1)[0], "reply_count", 10);
    metric(pubOf(p2)[0], "impression_count", 200);
    metric(pubOf(p2)[0], "like_count", 2);
    // p3: published, no metrics synced yet.
    return { pat, vic, ed, p1, p2, p3 };
  }

  it("aggregates per user: counts, platforms, views, engagements, rate, top posts, no-metrics posts", async () => {
    const { pat, ed, p1, p3 } = await seedActivity();
    const r = await inject(owner, "GET", "/v1/analytics/users?days=30");
    expect(r.statusCode).toBe(200);
    const body = r.json();
    const u = body.users.find((x) => x.userId === pat.user.id);
    expect(u.counts).toMatchObject({ approved: 2, published: 2, scheduled: 0, failed: 0 });
    expect(u.actions).toEqual({ now: 2, schedule: 0 });
    expect(u.channels).toEqual({ dashboard: 0, api: 2, mcp: 0 });
    expect(u.totals).toEqual({ views: 1200, engagements: 52, engRate: (52 / 1200) * 100 });
    expect(u.platforms).toEqual([
      {
        platform: "x",
        posts: 2,
        publications: 2,
        views: 1200,
        engagements: 52,
        engRate: (52 / 1200) * 100,
      },
    ]);
    expect(u.topPosts[0]).toMatchObject({ id: p1, views: 1000, engagements: 50 });
    expect(u.role).toBe("publisher");
    const o = body.users.find((x) => x.role === "owner");
    expect(o.counts).toMatchObject({ approved: 1, published: 1 });
    expect(o.totals).toEqual({ views: null, engagements: null, engRate: null });
    expect(o.postsWithMetrics).toBe(0);
    // Every member appears (zeros included); the editor drafted all three.
    const e = body.users.find((x) => x.userId === ed.user.id);
    expect(e.counts).toMatchObject({ approved: 0, created: 3 });
    expect(body.users.some((x) => x.username === "vic")).toBe(true);
    expect(body.users.some((x) => x.unknown)).toBe(false);
    expect(body.totals).toMatchObject({ approved: 3, published: 3, views: 1200, engagements: 52 });
    expect(body.topPosts[0]).toMatchObject({ id: p1, responsible: { userId: pat.user.id } });

    const d = await inject(owner, "GET", `/v1/analytics/users/${svc.users.ownerId()}`);
    expect(d.statusCode).toBe(200);
    expect(d.json().posts.map((p) => p.id)).toEqual([p3]);
    expect(d.json().posts[0]).toMatchObject({
      views: null,
      outcome: "published",
      createdBy: ed.user.id,
    });
  });

  it("period filter, failed / scheduled outcomes, back-to-draft drops out, and the Unknown bucket", async () => {
    const pat = await makeUser(svc, "pat", { 1: "publisher" });
    // Scheduled.
    const s = await draft();
    await inject(as(pat.token), "POST", `/v1/posts/${s.id}/approve`, {
      publish: "schedule",
      at: new Date(Date.now() + 86400_000).toISOString(),
    });
    // Failed publish (X returns 403).
    const f = await draft();
    on(mock, A, "POST", "/2/tweets", 403, { title: "Forbidden", detail: "nope" });
    await inject(as(pat.token), "POST", `/v1/posts/${f.id}/approve`, { publish: "now" });
    expect(post(f.id).status).toBe("failed");
    // An old post approved 100 days ago with no recorded approver -> Unknown, outside 30D.
    const old = new Date(Date.now() - 100 * 86400_000).toISOString();
    ctx.db
      .prepare(
        "INSERT INTO posts (content, status, origin, workspace_id, approved_at, attribution_source, updated_at) VALUES ('old', 'approved', 'user', 1, ?, 'unknown', ?)",
      )
      .run(old, old);
    const r = (await inject(owner, "GET", "/v1/analytics/users?days=30")).json();
    const u = r.users.find((x) => x.userId === pat.user.id);
    expect(u.counts).toMatchObject({ approved: 2, scheduled: 1, failed: 1, published: 0 });
    expect(u.actions).toEqual({ now: 1, schedule: 1 });
    expect(r.users.some((x) => x.unknown)).toBe(false);
    const all = (await inject(owner, "GET", "/v1/analytics/users?days=3650")).json();
    const unk = all.users.find((x) => x.unknown);
    expect(unk).toMatchObject({
      userId: null,
      displayName: "Unknown",
      counts: { approved: 1, held: 1 },
    });
    expect(all.users.at(-1).unknown).toBe(true);
    const ud = await inject(owner, "GET", "/v1/analytics/users/unknown?days=3650");
    expect(ud.json().posts).toHaveLength(1);
    // Editing an approved post sends it back to draft: it drops out of the approver's numbers.
    const h = await draft();
    await inject(as(pat.token), "POST", `/v1/posts/${h.id}/approve`, { publish: "hold" });
    let mine = (await inject(owner, "GET", `/v1/analytics/users/${pat.user.id}`)).json();
    expect(mine.posts.find((p) => p.id === h.id)).toMatchObject({ outcome: "held" });
    expect(mine.counts.approved).toBe(3);
    await inject(owner, "PATCH", `/v1/posts/${h.id}`, { content: "edited" });
    expect(post(h.id).status).toBe("draft");
    mine = (await inject(owner, "GET", `/v1/analytics/users/${pat.user.id}`)).json();
    expect(mine.posts.some((p) => p.id === h.id)).toBe(false);
    expect(mine.counts.approved).toBe(2);
    expect(mine.counts).not.toHaveProperty("returned");
    // Re-approved by someone else: the new approver gets the credit.
    const quinn = await makeUser(svc, "quinn", { 1: "publisher" });
    await inject(as(quinn.token), "POST", `/v1/posts/${h.id}/approve`, { publish: "hold" });
    const list = (await inject(owner, "GET", "/v1/analytics/users")).json();
    expect(list.users.find((x) => x.userId === quinn.user.id).counts.approved).toBe(1);
    expect(list.users.find((x) => x.userId === pat.user.id).counts.approved).toBe(2);
    expect((await inject(owner, "GET", "/v1/analytics/users?days=0")).statusCode).toBe(400);
  });

  it("roles and workspace scoping: Viewers read; other workspaces stay hidden; agents read", async () => {
    const { vic, pat } = await seedActivity();
    const ws2 = svc.workspaces.create({ name: "Client B" }, { role: "owner", actor: "user" });
    const other = await makeUser(svc, "olga", { [ws2.id]: "publisher" });
    // Viewer sees the workspace comparison and drill-in.
    const v = await inject(as(vic.token), "GET", "/v1/analytics/users");
    expect(v.statusCode).toBe(200);
    expect(
      (await inject(as(vic.token), "GET", `/v1/analytics/users/${pat.user.id}`)).statusCode,
    ).toBe(200);
    // ...but not a workspace they aren't in.
    const no = await inject(
      as(vic.token, { "x-unified-social-workspace": String(ws2.id) }),
      "GET",
      "/v1/analytics/users",
    );
    expect(no.statusCode).toBe(403);
    // A user only in another workspace doesn't show in workspace 1 and can't be looked up.
    expect(v.json().users.some((x) => x.userId === other.user.id)).toBe(false);
    expect(
      (await inject(as(vic.token), "GET", `/v1/analytics/users/${other.user.id}`)).statusCode,
    ).toBe(404);
    // Olga sees only her workspace (default = her one workspace) with no workspace-1 posts.
    const o = (await inject(as(other.token), "GET", "/v1/analytics/users")).json();
    expect(o.workspaceId).toBe(ws2.id);
    expect(o.totals.approved).toBe(0);
    // Owner sees every workspace.
    const ow = await inject(
      { ...owner, "x-unified-social-workspace": String(ws2.id) },
      "GET",
      "/v1/analytics/users",
    );
    expect(ow.statusCode).toBe(200);
    // A token scoped without analytics.read is refused; the analytics preset works.
    const narrow = svc.users.createToken(vic.user.id, { name: "camp", scopes: ["campaigns.read"] });
    expect((await inject(as(narrow.token), "GET", "/v1/analytics/users")).statusCode).toBe(403);
    const an = svc.users.createToken(vic.user.id, { name: "an", scopes: ["analytics"] });
    expect((await inject(as(an.token), "GET", "/v1/analytics/users")).statusCode).toBe(200);
    // Workspace agent keys read analytics like the other analytics routes.
    expect((await inject(agent, "GET", "/v1/analytics/users")).statusCode).toBe(200);
  });

  it("MCP get_user_analytics calls the comparison and the drill-in", async () => {
    const calls = [];
    const server = createMcpServer({
      call: async (p) => {
        calls.push(p);
        return { ok: true };
      },
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const tool = (args) => client.callTool({ name: "get_user_analytics", arguments: args });
    expect((await tool({ days: 7 })).isError).toBeFalsy();
    await tool({ userId: 5 });
    await tool({ userId: "unknown", days: 90 });
    expect(calls).toEqual([
      "/analytics/users?days=7",
      "/analytics/users/5",
      "/analytics/users/unknown?days=90",
    ]);
    await client.close();
  });
});

describe("backfill from the audit log (migration 022)", () => {
  it("attributes existing posts from audit events and origin, marks the rest unknown, changes nothing else", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "us-uan-bf-"));
    const db = new Database(path.join(dir, "t.db"));
    db.pragma("foreign_keys = ON");
    migrate(db, { until: "020_tiktok_business.sql" });
    const run = (sql, ...a) => db.prepare(sql).run(...a);
    const T = (d) => new Date(Date.UTC(2026, 10, d, 12)).toISOString();
    const ownerId = db.prepare("SELECT id FROM users WHERE is_owner = 1").pluck().get();
    run(
      "INSERT INTO users (id, username, created_at, updated_at) VALUES (7, 'pat', ?, ?)",
      T(1),
      T(1),
    );
    // A deleted user: renamed row, former_username kept.
    run(
      "INSERT INTO users (id, username, former_username, deleted_at, created_at, updated_at) VALUES (8, 'deleted-8', 'dee', ?, ?, ?)",
      T(5),
      T(1),
      T(5),
    );
    const mk = (id, status, origin, extra = "") =>
      run(
        `INSERT INTO posts (id, content, status, origin, workspace_id, created_at, updated_at, scheduled_at) VALUES (?, ?, ?, ?, 1, ?, ?, ${extra || "NULL"})`,
        id,
        `post ${id}`,
        status,
        origin,
        T(2),
        T(3),
      );
    const ev = (actor, action, postId, at, userId = null, tokenId = null) =>
      run(
        "INSERT INTO audit_events (actor, action, resource, at, workspace_id, user_id, token_id) VALUES (?, ?, ?, ?, 1, ?, ?)",
        actor,
        action,
        `post:${postId}`,
        at,
        userId,
        tokenId,
      );
    // 1: pre-users era, owner via actor "user", published now.
    mk(1, "published", "user");
    ev("user", "post.create_draft", 1, T(2));
    ev("user", "post.approve", 1, T(3));
    ev("user", "post.publish_now", 1, T(3));
    ev("system", "post.published", 1, T(3));
    // 2: drafted by an agent over MCP, approved by pat with a personal token, scheduled.
    mk(2, "scheduled", "agent:mcp", `'${T(25)}'`);
    ev("agent:mcp", "post.create_draft", 2, T(2));
    ev("user:pat", "post.approve", 2, T(4), 7, 3);
    ev("user:pat", "post.schedule", 2, T(4), 7, 3);
    // 3: deleted user (actor name only), approved twice: the last approval wins.
    mk(3, "published", "user:dee");
    ev("user", "post.approve", 3, T(3));
    ev("user:dee", "post.approve", 3, T(4));
    ev("user:dee", "post.publish_now", 3, T(4));
    // 4: approved (approvals row) but no audit event: unknown.
    mk(4, "approved", "user");
    run(
      "INSERT INTO approvals (subject_type, subject_id, requested_by, decision, decided_at) VALUES ('post', 4, 'user', 'approved', ?)",
      T(6),
    );
    // 5: a draft nobody approved; device actor.
    mk(5, "draft", "device:2");
    // 6: a published post whose audit trail is gone entirely.
    mk(6, "published", "ai");
    // 7: an agent-key draft with no audit event (origin only): owner as creator.
    mk(7, "draft", "agent:claude");
    const before = verifyData(db);
    const cols = db.prepare("SELECT * FROM posts ORDER BY id").all();
    migrate(db);
    const get = (id) => db.prepare("SELECT * FROM posts WHERE id = ?").get(id);
    expect(get(1)).toMatchObject({
      created_by_user_id: ownerId,
      created_via: "dashboard",
      approved_by_user_id: ownerId,
      approved_at: T(3),
      approved_via: "dashboard",
      published_by_user_id: ownerId,
      publish_action: "now",
      attribution_source: "audit",
    });
    expect(get(2)).toMatchObject({
      created_by_user_id: ownerId,
      created_by_actor: "agent:mcp",
      created_via: "mcp",
      approved_by_user_id: 7,
      approved_via: "api",
      published_by_user_id: 7,
      publish_action: "schedule",
      publish_requested_at: T(4),
      attribution_source: "audit",
    });
    expect(get(3)).toMatchObject({
      created_by_user_id: 8,
      approved_by_user_id: 8,
      approved_by_actor: "user:dee",
      approved_at: T(4),
      attribution_source: "audit",
    });
    expect(get(4)).toMatchObject({
      approved_by_user_id: null,
      approved_at: T(6),
      attribution_source: "unknown",
    });
    expect(get(5)).toMatchObject({
      created_by_user_id: ownerId,
      approved_by_user_id: null,
      approved_at: null,
      attribution_source: "audit",
    });
    expect(get(6)).toMatchObject({
      created_by_user_id: null,
      created_by_actor: "ai",
      created_via: "app",
      approved_by_user_id: null,
      attribution_source: "unknown",
    });
    expect(get(7)).toMatchObject({
      created_by_user_id: ownerId,
      created_by_actor: "agent:claude",
      created_via: "api",
      attribution_source: "audit",
    });
    // Every pre-existing column and row is unchanged (updated_at included).
    const after = db.prepare("SELECT * FROM posts ORDER BY id").all();
    expect(
      after.map((r) => Object.fromEntries(Object.keys(cols[0]).map((k) => [k, r[k]]))),
    ).toEqual(cols);
    expect(verifyData(db)).toEqual(before);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
