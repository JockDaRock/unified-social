import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { extractJson } from "../src/services/assist.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const host = "127.0.0.1:4777";
const AI = "https://ai.example.test";
let ctx, app, mock, owner, agent, svc, xId, fbId;

const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });

function seed(platform, externalId, handle) {
  const appRow = svc.apps.row(platform === "x" ? "x" : "facebook");
  return Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, developer_app_id, status) VALUES (?,?,?,?,?,?, 'connected')",
      )
      .run(platform, externalId, handle, handle, ctx.vault.put("T"), appRow.id).lastInsertRowid,
  );
}
const enableAi = () =>
  inject(owner, "PUT", "/v1/settings/ai", {
    enabled: true,
    provider: "openai",
    baseUrl: `${AI}/v1`,
    model: "test-model",
    apiKey: "sk-test",
  });
const aiReply = (content) =>
  on(mock, AI, "POST", "/v1/chat/completions", 200, { choices: [{ message: { content } }] });

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-ui-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
  svc.apps.putApp("meta", { clientId: "1234567", clientSecret: "test-meta-app-secret" });
  svc.apps.putApp("x", { clientId: "Q2xpZW50SUQxMjM0NTY", extra: { clientType: "public" } });
  xId = seed("x", "42", "alex");
  fbId = seed("facebook", "PAGE1", "Acme Co");
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

describe("example data mode", () => {
  it("is off by default and toggled in settings", async () => {
    expect((await inject(owner, "GET", "/v1/settings")).json().demoMode).toBe(false);
    const r = await inject(owner, "PATCH", "/v1/settings", { demoMode: true });
    expect(r.json().demoMode).toBe(true);
    expect((await inject(agent, "PATCH", "/v1/settings", { demoMode: false })).statusCode).toBe(
      403,
    );
  });

  it("trends and influencers are empty with a reason, or flagged example data in demo mode", async () => {
    const t = (await inject(owner, "GET", "/v1/trends")).json();
    expect(t).toMatchObject({
      example: false,
      configured: true, // X is connected; there is just no topic yet
      trends: [],
      posts: [],
      ideas: [],
    });
    expect(t.reason).toMatch(/Add a topic/);
    expect(t.sources.find((s) => s.id === "x_search")).toMatchObject({
      available: true,
      built: true,
      enabled: false,
    });
    const i = (await inject(agent, "GET", "/v1/influencers")).json();
    expect(i).toMatchObject({ example: false, influencers: [] });

    await inject(owner, "PATCH", "/v1/settings", { demoMode: true });
    const td = (await inject(owner, "GET", "/v1/trends")).json();
    expect(td.example).toBe(true);
    expect(td.trends[0].label).toBe("#PumpkinSpiceSeason");
    expect((await inject(owner, "GET", "/v1/influencers")).json().influencers).toHaveLength(6);
    // Real data endpoints never return example rows.
    expect((await inject(owner, "GET", "/v1/posts")).json()).toEqual([]);
  });

  it("topics are real and de-duplicated; agents add them, only the owner turns on X", async () => {
    const r = await inject(owner, "POST", "/v1/topics", { name: "Specialty coffee" });
    expect(r.statusCode).toBe(201);
    expect(
      (await inject(owner, "POST", "/v1/topics", { name: "specialty COFFEE" })).statusCode,
    ).toBe(400);
    await inject(owner, "POST", "/v1/topics", { name: "Latte art", kind: "influencer" });
    expect((await inject(owner, "GET", "/v1/trends")).json().topics.map((x) => x.name)).toEqual([
      "Specialty coffee",
    ]);
    expect((await inject(owner, "GET", "/v1/influencers")).json().subjects).toHaveLength(1);
    const a = await inject(agent, "POST", "/v1/topics", { name: "Cold foam" });
    expect(a.statusCode).toBe(201);
    expect(a.json()).toMatchObject({ xEnabled: false, igEnabled: true });
    const patch = (h) => inject(h, "PATCH", `/v1/topics/${a.json().id}`, { xEnabled: true });
    expect((await patch(agent)).statusCode).toBe(403);
    expect((await patch(owner)).json().xEnabled).toBe(true);
    // X is connected here but nothing has been collected yet.
    const t = (await inject(owner, "GET", "/v1/trends?topic=Cold%20foam")).json();
    expect(t).toMatchObject({ configured: true, trends: [] });
    expect(t.reason).toMatch(/No data yet/);
    expect((await inject(owner, "DELETE", `/v1/topics/${r.json().id}`)).statusCode).toBe(200);
  });
});

describe("board moves and delete", () => {
  it("moves between Suggested and Drafts; edits clear approval; deletes respect status", async () => {
    const p = (
      await inject(agent, "POST", "/v1/posts", {
        content: "idea",
        status: "suggested",
        variants: [{ accountId: xId }],
      })
    ).json();
    expect(
      (await inject(agent, "PATCH", `/v1/posts/${p.id}`, { status: "draft" })).json().status,
    ).toBe("draft");
    await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    expect(
      (await inject(owner, "PATCH", `/v1/posts/${p.id}`, { status: "draft" })).json().status,
    ).toBe("draft");
    expect((await inject(agent, "DELETE", `/v1/posts/${p.id}`)).statusCode).toBe(403);
    await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    await inject(owner, "POST", `/v1/posts/${p.id}/schedule`, {
      at: new Date(Date.now() + 3600_000).toISOString(),
    });
    expect((await inject(owner, "DELETE", `/v1/posts/${p.id}`)).statusCode).toBe(409);
    await inject(owner, "POST", `/v1/posts/${p.id}/cancel`);
    expect((await inject(owner, "DELETE", `/v1/posts/${p.id}`)).json()).toEqual({
      ok: true,
      id: p.id,
    });
    expect((await inject(owner, "GET", `/v1/posts/${p.id}`)).statusCode).toBe(404);
  });
});

describe("analytics overview", () => {
  it("builds KPIs, series and a per-account table from stored snapshots only", async () => {
    const ins = ctx.db.prepare(
      "INSERT INTO metric_snapshots (target_type, target_id, metric, date, value, source) VALUES ('account', ?, ?, ?, ?, 'facebook')",
    );
    const d = (n) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
    ins.run(fbId, "page_media_view", d(1), 1000);
    ins.run(fbId, "page_media_view", d(2), 500);
    ins.run(fbId, "page_post_engagements", d(1), 50);
    ins.run(fbId, "page_follows", d(1), 321);
    ins.run(fbId, "page_media_view", d(9), 750); // previous 7-day period: only 1 of 7 days
    const o = (await inject(agent, "GET", "/v1/analytics/overview?days=7")).json();
    expect(o.dates).toHaveLength(7);
    expect(o.kpis.views).toMatchObject({ value: 1500, reporting: 1 });
    // A previous period with too few days is not compared (the old +92,675% bug).
    expect(o.kpis.views.delta).toBeNull();
    expect(o.kpis.views.deltaNote).toBe("not enough history");
    for (const n of [7, 8, 10, 11, 12, 13]) ins.run(fbId, "page_media_view", d(n), 100); // full previous week
    const o2 = (await inject(agent, "GET", "/v1/analytics/overview?days=7")).json();
    expect(o2.kpis.views.compared).toBe(1);
    expect(o2.kpis.views.delta).toBeCloseTo(((1500 - 1350) / 1350) * 100);
    expect(o.kpis.followers.value).toBe(321);
    const fb = o.accounts.find((a) => a.platform === "facebook");
    expect(fb).toMatchObject({
      views: 1500,
      engagements: 50,
      impressions: "views",
      source: "Page insights",
    });
    expect(fb.engRate).toBeCloseTo((50 / 1500) * 100);
    const x = o.accounts.find((a) => a.platform === "x");
    expect(x).toMatchObject({ views: null, followers: null });
    expect(o.series.combined.views.filter((v) => v != null)).toEqual([500, 1000]);
  });

  it("labels X lifetime totals, keeps them out of period sums, and charts their daily change", async () => {
    const ins = ctx.db.prepare(
      "INSERT INTO metric_snapshots (target_type, target_id, metric, date, value, source) VALUES ('account', ?, ?, ?, ?, 'x')",
    );
    const d = (n) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
    ins.run(xId, "recent_posts.impression_count", d(2), 1000);
    ins.run(xId, "recent_posts.impression_count", d(1), 1300);
    ins.run(xId, "recent_posts.impression_count", d(0), 1250); // window shifted: not negative
    for (const m of ["like_count", "retweet_count", "reply_count", "quote_count"]) {
      ins.run(xId, `recent_posts.${m}`, d(1), 10);
      ins.run(xId, `recent_posts.${m}`, d(0), 12);
    }
    ins.run(xId, "followers", d(0), 5000);
    ins.run(fbId, "page_media_view", d(1), 100);
    const o = (await inject(agent, "GET", "/v1/analytics/overview?days=7")).json();
    const x = o.accounts.find((a) => a.platform === "x");
    expect(x).toMatchObject({
      viewsKind: "lifetime",
      views: null,
      lifetimeViews: 1250,
      lifetimeEngagements: 48,
      followers: 5000,
      label: "@alex",
    });
    expect(o.kpis.views.value).toBe(100); // Facebook only
    expect(o.kpis.views.lifetime).toMatchObject({ accounts: 1, value: 1250 });
    expect(o.kpis.followers.value).toBe(5000);
    const px = o.series.perAccount.find((s) => s.accountId === xId);
    expect(px.derived).toMatch(/daily change/);
    expect(px.views.slice(-2)).toEqual([300, 0]);
    expect(o.series.combined.views.at(-2)).toBe(100); // X deltas are not in the combined line
  });
});

describe("in-app AI helpers", () => {
  it("are refused with 409 ai_disabled while AI is off, and owner-only", async () => {
    const r = await inject(owner, "POST", "/v1/ai/rewrite", { content: "hi" });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe("ai_disabled");
    expect((await inject(agent, "POST", "/v1/ai/rewrite", { content: "hi" })).statusCode).toBe(403);
  });

  it("suggests a reply as a draft (no send), classifies, and creates idea suggestions", async () => {
    await enableAi();
    const item = Number(
      ctx.db
        .prepare(
          "INSERT INTO inbox_items (account_id, type, external_id, author, text, received_at, status) VALUES (?, 'mention', 'm1', 'dev', 'waited 25 min', ?, 'open')",
        )
        .run(xId, new Date().toISOString()).lastInsertRowid,
    );
    const seen = aiReply("Sorry about the wait!");
    const draft = (
      await inject(owner, "POST", "/v1/ai/reply-suggestion", {
        inboxItemId: item,
        tone: "Empathetic",
      })
    ).json();
    expect(draft).toMatchObject({
      text: "Sorry about the wait!",
      tone: "Empathetic",
      created_by: "ai",
      status: "draft",
    });
    expect(seen[0].body.messages[0].content).toMatch(/under 280 characters/);
    aiReply(
      '```json\n[{"id":' +
        item +
        ',"sentiment":"negative","intent":"Complaint · Wait","priority":"Urgent"}]\n```',
    );
    expect((await inject(owner, "POST", "/v1/ai/classify-inbox", {})).json()).toEqual({
      classified: 1,
    });
    const listed = (await inject(owner, "GET", "/v1/inbox")).json()[0];
    expect(listed).toMatchObject({
      sentiment: "negative",
      intent: "Complaint · Wait",
      priority: "Urgent",
    });
    expect(listed.drafts[0].created_by).toBe("ai");

    aiReply('[{"title":"t","content":"Idea one","platforms":["x","facebook"]}]');
    const ideas = (await inject(owner, "POST", "/v1/ai/ideas", { count: 1 })).json();
    expect(ideas.posts[0]).toMatchObject({
      status: "suggested",
      origin: "ai",
      content: "Idea one",
    });
    expect(ideas.posts[0].variants.map((v) => v.platform).sort()).toEqual(["facebook", "x"]);

    aiReply('{"x":"short","facebook":"longer"}');
    expect(
      (
        await inject(owner, "POST", "/v1/ai/adapt", {
          content: "hello",
          platforms: ["x", "facebook"],
        })
      ).json(),
    ).toEqual({ variants: { x: "short", facebook: "longer" } });
    const audit = ctx.db
      .prepare("SELECT action FROM audit_events WHERE action LIKE 'ai.%'")
      .pluck()
      .all();
    expect(audit).toEqual(
      expect.arrayContaining(["ai.reply_suggestion", "ai.classify_inbox", "ai.ideas", "ai.adapt"]),
    );
  });

  it("extractJson handles fences and surrounding prose", () => {
    expect(extractJson('Sure! {"a":1} hope that helps')).toEqual({ a: 1 });
    expect(() => extractJson("nope")).toThrow();
  });
});
