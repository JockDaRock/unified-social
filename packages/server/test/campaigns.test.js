import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { listJobs } from "@unified-social/jobs";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const host = "127.0.0.1:4777";
const A = "https://api.x.com";
let ctx, app, mock, owner, agent, svc, ids;

function seedAccount(platform, externalId, handle, token, extra = {}) {
  const appRow = svc.apps.row(platform === "x" ? "x" : "facebook");
  const tokenRef = ctx.vault.put(token);
  const refreshRef = extra.refreshToken ? ctx.vault.put(extra.refreshToken) : null;
  const info = ctx.db
    .prepare(
      "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, refresh_token_ref, token_expires_at, developer_app_id, meta, status) VALUES (?,?,?,?,?,?,?,?,?, 'connected')",
    )
    .run(
      platform,
      externalId,
      handle,
      handle,
      tokenRef,
      refreshRef,
      extra.expiresAt ?? null,
      appRow.id,
      JSON.stringify(extra.meta ?? {}),
    );
  return Number(info.lastInsertRowid);
}

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-camp-")) });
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
    ig: seedAccount("instagram", "IG1", "alexbrand", "PAGETOKEN", { meta: { pageId: "PAGE1" } }),
    x: seedAccount("x", "42", "alex", "XAT", { refreshToken: "XRT", expiresAt: future }),
  };
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });
const draft = async (extra = {}, who = owner) =>
  (
    await inject(who, "POST", "/v1/posts", {
      content: "Hello X",
      variants: [{ accountId: ids.x }],
      ...extra,
    })
  ).json();
const status = (id) => ctx.db.prepare("SELECT status FROM posts WHERE id = ?").pluck().get(id);
const approvals = (id) =>
  ctx.db
    .prepare("SELECT COUNT(*) FROM approvals WHERE subject_type = 'post' AND subject_id = ?")
    .pluck()
    .get(id);

describe("approve applies the publish option", () => {
  it("publish now: approve + publish in one step", async () => {
    const p = await draft({ publishMode: "now" });
    expect(p.publish_mode).toBe("now");
    on(mock, A, "POST", "/2/tweets", 201, { data: { id: "1001" } });
    const r = await inject(owner, "POST", `/v1/posts/${p.id}/approve`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ action: "published", status: "published" });
    expect(approvals(p.id)).toBe(1);
  });

  it("schedule: a suggested time makes approve schedule (local job for X)", async () => {
    const at = new Date(Date.now() + 2 * 3600_000).toISOString();
    const p = await draft({ scheduledAt: at });
    expect(p.publish_mode).toBe("schedule");
    const r = (await inject(owner, "POST", `/v1/posts/${p.id}/approve`)).json();
    expect(r).toMatchObject({ action: "scheduled", status: "scheduled", scheduled_at: at });
    expect(r.results[0].mode).toBe("local");
    expect(listJobs(ctx.db).filter((j) => j.type === "publish")).toHaveLength(1);
    mock.assertDone();
  });

  it("the request body overrides the stored option", async () => {
    const p = await draft({ publishMode: "now" });
    const at = new Date(Date.now() + 3600_000).toISOString();
    const r = (
      await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "schedule", at })
    ).json();
    expect(r).toMatchObject({ action: "scheduled", publish_mode: "schedule", scheduled_at: at });
    mock.assertDone();
  });

  it("no option and no time: 400, nothing approved or published", async () => {
    const p = await draft();
    const r = await inject(owner, "POST", `/v1/posts/${p.id}/approve`);
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe("publish_option_required");
    expect(status(p.id)).toBe("draft");
    expect(approvals(p.id)).toBe(0);
  });

  it("a past or too-soon time is blocked before approving", async () => {
    const p = await draft({ scheduledAt: new Date(Date.now() - 60_000).toISOString() });
    const r = await inject(owner, "POST", `/v1/posts/${p.id}/approve`);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toMatchObject({ error: "schedule_time_passed" });
    expect(r.json().message).toMatch(/Pick a new time or switch to publish immediately/);
    const soon = new Date(Date.now() + 20_000).toISOString();
    expect(
      (await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "schedule", at: soon }))
        .statusCode,
    ).toBe(400);
    expect(status(p.id)).toBe("draft");
    expect(approvals(p.id)).toBe(0);
    mock.assertDone();
  });

  it("a missed post is re-approved with a new time or immediately", async () => {
    const p = await draft({ scheduledAt: new Date(Date.now() - 3600_000).toISOString() });
    ctx.db.prepare("UPDATE posts SET status = 'missed' WHERE id = ?").run(p.id);
    expect((await inject(owner, "POST", `/v1/posts/${p.id}/approve`)).statusCode).toBe(400);
    on(mock, A, "POST", "/2/tweets", 201, { data: { id: "1002" } });
    const r = (await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "now" })).json();
    expect(r.action).toBe("published");
  });

  it("hold approves only; a held post can then be approved again to schedule", async () => {
    const p = await draft();
    const r = (
      await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" })
    ).json();
    expect(r).toMatchObject({ action: "approved", status: "approved" });
    const at = new Date(Date.now() + 3600_000).toISOString();
    const s = (
      await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "schedule", at })
    ).json();
    expect(s.status).toBe("scheduled");
    expect(approvals(p.id)).toBe(1);
  });

  it("agents can set the option and time but never approve", async () => {
    const at = new Date(Date.now() + 3600_000).toISOString();
    const p = await draft({ publishMode: "schedule", scheduledAt: at }, agent);
    expect(p).toMatchObject({ publish_mode: "schedule", status: "draft" });
    expect(
      (await inject(agent, "PATCH", `/v1/posts/${p.id}`, { publishMode: "now" })).json()
        .publish_mode,
    ).toBe("now");
    expect((await inject(agent, "POST", `/v1/posts/${p.id}/approve`, {})).statusCode).toBe(403);
    expect(
      (await inject(owner, "POST", "/v1/posts", { content: "x", publishMode: "later" })).statusCode,
    ).toBe(400);
  });
});

describe("campaigns", () => {
  const mk = async (b, who = owner) => inject(who, "POST", "/v1/campaigns", b);

  it("CRUD, archive, agents can create/update but not delete", async () => {
    const c = await mk({
      name: "Holiday launch",
      color: "#f59e0b",
      startsOn: "2026-11-20",
      endsOn: "2026-12-31",
      brief: "Gift guide",
    });
    expect(c.statusCode).toBe(201);
    const id = c.json().id;
    expect(c.json()).toMatchObject({
      name: "Holiday launch",
      status: "active",
      counts: { total: 0 },
    });
    const a = await mk({ name: "Agent plan" }, agent);
    expect(a.statusCode).toBe(201);
    expect(
      (await inject(agent, "PATCH", `/v1/campaigns/${a.json().id}`, { brief: "Updated" })).json()
        .brief,
    ).toBe("Updated");
    expect((await inject(agent, "DELETE", `/v1/campaigns/${id}`)).statusCode).toBe(403);
    expect(
      (await mk({ name: "Bad", startsOn: "2026-12-02", endsOn: "2026-12-01" })).statusCode,
    ).toBe(400);
    await inject(owner, "POST", `/v1/campaigns/${id}/archive`);
    expect((await inject(owner, "GET", "/v1/campaigns")).json().map((x) => x.name)).toEqual([
      "Agent plan",
    ]);
    expect((await inject(owner, "GET", "/v1/campaigns?status=all")).json()).toHaveLength(2);
    const del = (await inject(owner, "DELETE", `/v1/campaigns/${id}`)).json();
    expect(del).toMatchObject({ ok: true, postsUnlinked: 0 });
    const acts = ctx.db
      .prepare("SELECT action FROM audit_events WHERE action LIKE 'campaign.%'")
      .pluck()
      .all();
    expect(acts).toEqual(
      expect.arrayContaining([
        "campaign.create",
        "campaign.update",
        "campaign.archive",
        "campaign.delete",
      ]),
    );
  });

  it("posts have 0..n campaigns; retagging never changes status; filter by campaignId", async () => {
    const c1 = (await mk({ name: "A" })).json().id;
    const c2 = (await mk({ name: "B" })).json().id;
    const none = await draft();
    expect(none.campaigns).toEqual([]);
    const both = await draft({ campaignIds: [c1, c2] }, agent);
    expect(both.campaigns.map((c) => c.name)).toEqual(["A", "B"]);
    const at = new Date(Date.now() + 3600_000).toISOString();
    const sch = await draft({ campaignIds: [c1], scheduledAt: at });
    await inject(owner, "POST", `/v1/posts/${sch.id}/approve`);
    expect(status(sch.id)).toBe("scheduled");
    // add a scheduled post to another campaign: stays scheduled (agents too)
    const r = (
      await inject(agent, "PATCH", `/v1/posts/${sch.id}`, { campaignIds: [c1, c2] })
    ).json();
    expect(r).toMatchObject({ status: "scheduled" });
    expect(r.campaigns).toHaveLength(2);
    const inB = (await inject(owner, "GET", `/v1/posts?campaignId=${c2}`)).json().map((p) => p.id);
    expect(inB.sort()).toEqual([both.id, sch.id].sort());
    const det = (await inject(agent, "GET", `/v1/campaigns/${c2}`)).json();
    expect(det.counts).toMatchObject({ total: 2, draft: 1, scheduled: 1 });
    expect(det.posts.map((p) => p.id).sort()).toEqual([both.id, sch.id].sort());
    // remove all
    expect(
      (await inject(owner, "PATCH", `/v1/posts/${both.id}`, { campaignIds: [] })).json().campaigns,
    ).toEqual([]);
    expect(
      (await inject(owner, "PATCH", `/v1/posts/${both.id}`, { campaignIds: [9999] })).statusCode,
    ).toBe(400);
    // deleting a campaign keeps the posts
    await inject(owner, "DELETE", `/v1/campaigns/${c2}`);
    expect(
      (await inject(owner, "GET", `/v1/posts/${sch.id}`)).json().campaigns.map((c) => c.id),
    ).toEqual([c1]);
  });

  it("analytics combine published posts across platforms; shared posts count in each", async () => {
    const c1 = (await mk({ name: "A" })).json().id;
    const c2 = (await mk({ name: "B" })).json().id;
    const p = await draft({ campaignIds: [c1, c2] });
    const v = ctx.db.prepare("SELECT id FROM post_variants WHERE post_id = ?").pluck().get(p.id);
    const pub = Number(
      ctx.db
        .prepare(
          "INSERT INTO publications (variant_id, external_post_id, url, published_at) VALUES (?, '1', 'u', ?)",
        )
        .run(v, new Date().toISOString()).lastInsertRowid,
    );
    ctx.db.prepare("UPDATE posts SET status = 'published' WHERE id = ?").run(p.id);
    const snap = ctx.db.prepare(
      "INSERT INTO metric_snapshots (target_type, target_id, metric, date, value, source) VALUES ('post', ?, ?, ?, ?, 'x')",
    );
    snap.run(pub, "impression_count", "2026-11-01", 100);
    snap.run(pub, "impression_count", "2026-11-02", 400);
    snap.run(pub, "like_count", "2026-11-02", 30);
    snap.run(pub, "reply_count", "2026-11-02", 10);
    for (const c of [c1, c2]) {
      const a = (await inject(agent, "GET", `/v1/campaigns/${c}/analytics`)).json();
      expect(a.totals).toMatchObject({ views: 400, engagements: 40, engRate: 10 });
      expect(a.platforms[0]).toMatchObject({ platform: "x", publications: 1 });
    }
  });

  it("send to Kanban (trend idea) can pick campaigns", async () => {
    const c = (await mk({ name: "Trends" })).json().id;
    const idea = Number(
      ctx.db
        .prepare(
          "INSERT INTO trend_ideas (workspace_id, title, content, platforms, created_at) VALUES (1, 't', 'Idea text', '[\"x\"]', ?)",
        )
        .run(new Date().toISOString()).lastInsertRowid,
    );
    const r = await inject(agent, "POST", `/v1/trends/ideas/${idea}/send`, { campaignIds: [c] });
    expect(r.statusCode).toBe(200);
    expect(r.json().post).toMatchObject({ status: "suggested" });
    expect(r.json().post.campaigns.map((x) => x.id)).toEqual([c]);
  });

  it("is workspace-scoped and removed with its workspace", async () => {
    const c = (await mk({ name: "Mine" })).json().id;
    const ws = (await inject(owner, "POST", "/v1/workspaces", { name: "Other" })).json();
    const other = { ...owner, "x-unified-social-workspace": String(ws.id) };
    expect((await inject(other, "GET", `/v1/campaigns/${c}`)).statusCode).toBe(404);
    expect((await inject(other, "GET", "/v1/campaigns")).json()).toEqual([]);
    const oc = (await inject(other, "POST", "/v1/campaigns", { name: "Theirs" })).json().id;
    const p = await draft();
    expect(
      (await inject(owner, "PATCH", `/v1/posts/${p.id}`, { campaignIds: [oc] })).statusCode,
    ).toBe(400);
    const name = ws.name;
    const del = await inject(owner, "DELETE", `/v1/workspaces/${ws.id}`, { confirmName: name });
    expect(del.statusCode).toBe(200);
    expect(ctx.db.prepare("SELECT COUNT(*) FROM campaigns WHERE id = ?").pluck().get(oc)).toBe(0);
    expect(ctx.db.prepare("SELECT COUNT(*) FROM campaigns WHERE id = ?").pluck().get(c)).toBe(1);
  });
});
