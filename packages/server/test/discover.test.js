import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { momentumOf, relevanceScore, compact, termsOf } from "../src/services/discover.js";
import { createJobHandlers, createSyncScheduler } from "../src/services/sync.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const host = "127.0.0.1:4777";
const G = "https://graph.facebook.com";
const A = "https://api.x.com";
let ctx, app, mock, svc, owner, agent, ids;
const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });

function seedAccount(platform, externalId, handle, token, meta = {}) {
  const appRow = svc.apps.row(platform === "x" ? "x" : "facebook");
  return Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, developer_app_id, workspace_id, meta, status) VALUES (?,?,?,?,?,?,1,?, 'connected')",
      )
      .run(
        platform,
        externalId,
        handle,
        handle,
        ctx.vault.put(token),
        appRow.id,
        JSON.stringify(meta),
      ).lastInsertRowid,
  );
}

const igMedia = (id, extra = {}) => ({
  id,
  caption: `#coldfoam recipe ${id}`,
  like_count: 900,
  comments_count: 40,
  media_type: "IMAGE",
  media_url: `https://cdn.example/${id}.jpg`,
  permalink: `https://www.instagram.com/p/${id}/`,
  timestamp: "2026-10-22T12:00:00+0000",
  ...extra,
});
const tweet = (id, author, extra = {}) => ({
  id,
  text: `cold foam is everywhere ${id}`,
  author_id: author,
  created_at: "2026-10-23T09:00:00.000Z",
  public_metrics: { impression_count: 12000, like_count: 300, reply_count: 20, retweet_count: 5 },
  ...extra,
});
const xUser = (id, username, followers) => ({
  id,
  username,
  name: username.toUpperCase(),
  description: "coffee nerd",
  location: "Austin, TX",
  public_metrics: { followers_count: followers, tweet_count: 500 },
});

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-discover-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
  svc.apps.putApp("meta", { clientId: "1234567", clientSecret: "test-meta-app-secret" });
  svc.apps.putApp("x", { clientId: "Q2xpZW50SUQxMjM0NTY", extra: { clientType: "public" } });
  ids = {
    ig: seedAccount("instagram", "IG1", "alexbrand", "PAGETOKEN", { pageId: "PAGE1" }),
  };
});
afterEach(async () => {
  await app.close();
  mock.assertDone?.();
});

describe("helpers", () => {
  it("formats, ranks and computes momentum from snapshot history", () => {
    expect(compact(3_200_000)).toBe("3.2M");
    expect(compact(null)).toBe("—");
    expect(termsOf({ name: "Cold foam", keywords: '["#coldfoam","cold foam"]' })).toEqual([
      "Cold foam",
      "#coldfoam",
    ]);
    const posts = [{ text: "Cold foam all day", likes: 50, comments: 0 }, { text: "latte" }];
    expect(relevanceScore(posts, ["cold foam"], 5)).toBe(65);
    const d = (h) => new Date(Date.parse("2026-10-23T12:00:00Z") - h * 3600_000).toISOString();
    const snaps = [
      { volume: 100, captured_at: d(24 * 8) },
      { volume: 150, captured_at: d(24 * 3) },
      { volume: 300, captured_at: d(0) },
    ];
    expect(momentumOf(snaps, "7d")).toBe(200);
    expect(momentumOf([{ volume: 5, captured_at: d(0) }], "7d")).toBeNull();
  });
});

describe("trends", () => {
  it("collects Instagram hashtags for free, snapshots them and tracks the 30/7d budget", async () => {
    const topic = (
      await inject(agent, "POST", "/v1/topics", { name: "Cold foam", keywords: ["#coldbrew"] })
    ).json();
    expect(topic.terms).toEqual(["Cold foam", "#coldbrew"]);
    const s1 = on(mock, G, "GET", "/v26.0/ig_hashtag_search", 200, { data: [{ id: "H1" }] });
    const m1 = on(mock, G, "GET", "/v26.0/H1/top_media", 200, {
      data: [
        igMedia("A"),
        igMedia("B", { media_type: "VIDEO", thumbnail_url: "https://cdn.example/b.jpg" }),
      ],
    });
    const s2 = on(mock, G, "GET", "/v26.0/ig_hashtag_search", 200, { data: [{ id: "H2" }] });
    on(mock, G, "GET", "/v26.0/H2/top_media", 200, { data: [igMedia("C")] });

    const r = (await inject(agent, "POST", "/v1/trends/refresh", { topic: "Cold foam" })).json();
    expect(r.errors).toEqual([]);
    expect(r.ran).toEqual({ ig: true, x: false, brightdata: false }); // X is not connected and is off by default
    expect(s1[0].query).toMatchObject({ user_id: "IG1", q: "coldfoam" });
    expect(s2[0].query.q).toBe("coldbrew");
    expect(m1[0].query.fields).toContain("like_count");
    expect(m1[0].query.fields).not.toContain("username");

    const t = (await inject(agent, "GET", "/v1/trends?topic=Cold%20foam")).json();
    expect(t.reason).toBeNull();
    expect(t.trends.map((x) => x.term)).toEqual(["Cold foam", "#coldbrew"]);
    expect(t.trends[0]).toMatchObject({
      platforms: ["instagram"],
      volumeValue: 1880,
      volume: "1.9K eng.",
      momentum: null,
    });
    expect(t.posts).toHaveLength(3);
    expect(t.posts.find((p) => p.text.includes("B"))).toMatchObject({
      isVideo: true,
      mediaUrl: "https://cdn.example/b.jpg",
      handle: "#coldfoam",
    });
    const src = t.sources.find((x) => x.id === "ig_hashtag");
    expect(src).toMatchObject({ enabled: true, cost: "free", budget: { used: 2, max: 30 } });

    // Re-asking within 10 minutes is a no-op (rate limit friendly).
    const again = (
      await inject(agent, "POST", "/v1/trends/refresh", { topic: "Cold foam" })
    ).json();
    expect(again.skipped).toMatch(/10 minutes/);

    // Cached hashtag ids are reused and don't count twice against the weekly budget.
    on(mock, G, "GET", "/v26.0/H1/top_media", 200, { data: [igMedia("A", { like_count: 5000 })] });
    on(mock, G, "GET", "/v26.0/H2/top_media", 200, { data: [] });
    await svc.discover.refreshTopic(topic.id, { force: true });
    expect(svc.discover.sources(1, null)[0].budget.used).toBe(2);
    expect(ctx.db.prepare("SELECT COUNT(*) FROM trend_snapshots").pluck().get()).toBe(4);
  });

  it("refuses new hashtags once 30 were used this week, without calling Instagram", async () => {
    const at = new Date().toISOString();
    const ins = ctx.db.prepare(
      "INSERT INTO ig_hashtag_usage (account_id, hashtag, hashtag_id, first_queried_at, last_queried_at) VALUES (?,?,?,?,?)",
    );
    for (let i = 0; i < 30; i++) ins.run(ids.ig, `tag${i}`, `H${i}`, at, at);
    await inject(owner, "POST", "/v1/topics", { name: "Matcha" });
    const r = (await inject(owner, "POST", "/v1/trends/refresh", {})).json();
    expect(r.errors[0]).toMatch(/30 unique hashtags per 7 days/);
    const t = (await inject(owner, "GET", "/v1/trends")).json();
    expect(t.reason).toMatch(/Last refresh had problems/);
  });

  it("X search is billed, owner-enabled per topic and stops at the spending cap", async () => {
    seedAccount("x", "42", "alex", "XAT");
    const topic = (await inject(agent, "POST", "/v1/topics", { name: "Cold foam" })).json();
    expect(topic.estimate.xPerRefreshUsd).toBe(0.155);
    // Agents can't turn on a billed source.
    expect(
      (await inject(agent, "PATCH", `/v1/topics/${topic.id}`, { xEnabled: true })).statusCode,
    ).toBe(403);
    await inject(owner, "PATCH", `/v1/topics/${topic.id}`, { xEnabled: true, igEnabled: false });

    const days = [1000, 1000, 1000, 1500, 1500, 1500, 400]; // last day is partial
    const counts = on(mock, A, "GET", "/2/tweets/counts/recent", 200, {
      data: days.map((n, i) => ({ start: `2026-10-${17 + i}T00:00:00.000Z`, tweet_count: n })),
      meta: { total_tweet_count: 7900 },
    });
    const search = on(mock, A, "GET", "/2/tweets/search/recent", 200, {
      data: [tweet("T1", "U1"), tweet("T2", "U2")],
      includes: { users: [xUser("U1", "brewlab", 48000), xUser("U2", "foamqueen", 9000)] },
    });
    const r = (await inject(agent, "POST", "/v1/trends/refresh", {})).json();
    expect(r.ran).toEqual({ ig: false, x: true, brightdata: false });
    expect(counts[0].query).toMatchObject({ query: '"Cold foam" -is:retweet', granularity: "day" });
    expect(search[0].query).toMatchObject({ max_results: "10", sort_order: "relevancy" });

    const t = (await inject(agent, "GET", "/v1/trends")).json();
    expect(t.trends[0]).toMatchObject({
      platforms: ["x"],
      volume: "7.9K posts",
      volumeKind: "posts",
      series: days,
      momentum: 50, // no history yet: last 3 full days vs the 3 before
    });
    expect(t.posts[0]).toMatchObject({
      platform: "x",
      handle: "@brewlab",
      url: "https://x.com/brewlab/status/T1",
      stats: ["12K", "300", "20"],
    });
    // Usage ledger: 1 counts ($0.005) + 2 posts ($0.01) + 2 users ($0.02).
    const usage = (await inject(owner, "GET", "/v1/usage")).json();
    expect(usage.monthToDateUsd).toBeCloseTo(0.035, 5);

    // Spending cap: nothing is sent to X once the estimate would exceed it.
    ctx.config.spendCaps.x.monthlyUsd = 0.037;
    const blocked = await svc.discover.refreshTopic(topic.id, { force: true });
    expect(blocked.errors).toHaveLength(1); // stops after the first block
    expect(blocked.errors[0]).toMatch(/spending cap/i);
  });

  it("ideas: agents add and send them to Kanban as suggested posts; AI generation is owner only", async () => {
    await inject(owner, "POST", "/v1/topics", { name: "Cold foam" });
    const idea = await inject(agent, "POST", "/v1/trends/ideas", {
      topic: "Cold foam",
      title: "Cold foam at home",
      format: "Instagram Reel",
      content: "3 ways to make cold foam at home ☕",
      platforms: ["instagram"],
    });
    expect(idea.statusCode).toBe(201);
    expect(idea.json().origin).toBe("agent");
    const sent = (await inject(agent, "POST", `/v1/trends/ideas/${idea.json().id}/send`)).json();
    expect(sent.post).toMatchObject({
      status: "suggested",
      content: "3 ways to make cold foam at home ☕",
    });
    expect(sent.post.variants[0].accountId).toBe(ids.ig);
    const again = (await inject(agent, "POST", `/v1/trends/ideas/${idea.json().id}/send`)).json();
    expect(again.post.id).toBe(sent.post.id);
    expect((await inject(agent, "GET", "/v1/trends")).json().ideas[0].postId).toBe(sent.post.id);

    expect((await inject(agent, "POST", "/v1/trends/ideas/generate", {})).statusCode).toBe(403);
    const off = await inject(owner, "POST", "/v1/trends/ideas/generate", {});
    expect(off.statusCode).toBe(409);
    expect(off.json().error).toBe("ai_disabled");
  });

  it("the hourly refresh_trends job refreshes due topics and prunes old posts", async () => {
    await inject(owner, "POST", "/v1/topics", { name: "Matcha" });
    const sched = createSyncScheduler({
      db: ctx.db,
      config: ctx.config,
      connections: svc.connections,
      now: () => new Date(),
      discover: svc.discover,
    });
    const q = sched.tick();
    expect(q.some((j) => j.type === "refresh_trends")).toBe(true);
    on(mock, G, "GET", "/v26.0/ig_hashtag_search", 200, { data: [{ id: "HM" }] });
    on(mock, G, "GET", "/v26.0/HM/top_media", 200, { data: [igMedia("M")] });
    await createJobHandlers(svc).refresh_trends({});
    expect(ctx.db.prepare("SELECT COUNT(*) FROM trend_snapshots").pluck().get()).toBe(1);
    // Not due again until trends.refreshHours have passed.
    await createJobHandlers(svc).refresh_trends({});
    expect(ctx.db.prepare("SELECT COUNT(*) FROM trend_snapshots").pluck().get()).toBe(1);
  });
});

describe("influencers", () => {
  it("tracks an Instagram creator via Business Discovery and drafts engagement replies", async () => {
    await inject(owner, "POST", "/v1/topics", { name: "Latte art", kind: "influencer" });
    const bd = on(mock, G, "GET", "/v26.0/IG1", 200, {
      business_discovery: {
        id: "B1",
        username: "latteartdaily",
        biography: "Latte art every day",
        followers_count: 120000,
        media_count: 800,
        website: "https://latteart.example",
        media: {
          data: [
            igMedia("L1", {
              caption: "Latte art tulip tutorial",
              like_count: 4000,
              comments_count: 200,
            }),
            igMedia("L2", {
              caption: "Morning espresso",
              like_count: 2000,
              comments_count: 100,
              view_count: 30000,
              media_type: "VIDEO",
            }),
          ],
        },
      },
    });
    const r = await inject(agent, "POST", "/v1/influencers", {
      platform: "instagram",
      handle: "@LatteArtDaily",
      subject: "Latte art",
    });
    expect(r.statusCode).toBe(201);
    expect(bd[0].query.fields).toMatch(/^business_discovery\.username\(latteartdaily\)/);
    const inf = r.json();
    expect(inf.influencer).toMatchObject({
      handle: "@latteartdaily",
      platform: "instagram",
      followers: "120K",
      engRate: "2.6%",
      tracked: true,
    });
    const list = (await inject(agent, "GET", "/v1/influencers?subject=Latte%20art")).json();
    expect(list.influencers).toHaveLength(1);
    expect(list.influencers[0].relevance).toBe(51); // 1 of 2 posts mention it (35) + 2.6/5 of 30 (16)
    expect(list.why).toMatch(/70%/);
    expect(
      (await inject(agent, "GET", "/v1/influencers?subject=Latte%20art&minFollowers=200000")).json()
        .influencers,
    ).toHaveLength(0);

    const postId = inf.recentPosts[0].id;
    const s = await inject(agent, "POST", `/v1/influencer-posts/${postId}/replies`, {
      text: "That tulip is perfect! 🌷",
    });
    expect(s.statusCode).toBe(201);
    const qd = (
      await inject(agent, "POST", `/v1/engagement-suggestions/${s.json().id}/queue`, {
        text: "That tulip is perfect! What milk do you use?",
      })
    ).json();
    expect(qd.post).toMatchObject({
      status: "draft",
      content: "That tulip is perfect! What milk do you use?",
    });
    expect(qd.replyTo).toMatch(/instagram\.com\/p\//);
    const detail = (await inject(agent, "GET", `/v1/influencers/${inf.influencer.id}`)).json();
    const sug = detail.recentPosts.find((p) => p.id === postId).suggestions[0];
    expect(sug).toMatchObject({ origin: "agent", draftPostId: qd.post.id });

    // In-app AI is owner-only and off by default.
    expect(
      (await inject(agent, "POST", `/v1/influencers/${inf.influencer.id}/replies/suggest`, {}))
        .statusCode,
    ).toBe(403);
    expect(
      (await inject(owner, "POST", `/v1/influencers/${inf.influencer.id}/replies/suggest`, {}))
        .statusCode,
    ).toBe(409);
    expect((await inject(agent, "DELETE", `/v1/influencers/${inf.influencer.id}`)).statusCode).toBe(
      403,
    );
    expect((await inject(owner, "DELETE", `/v1/influencers/${inf.influencer.id}`)).statusCode).toBe(
      200,
    );
  });

  it("finds X creators by search for subjects with X on; agents can't trigger billed lookups otherwise", async () => {
    seedAccount("x", "42", "alex", "XAT");
    const subj = (
      await inject(owner, "POST", "/v1/topics", { name: "Cold brew", kind: "influencer" })
    ).json();
    // X off: agent lookup refused before any call to X.
    const refused = await inject(agent, "POST", "/v1/influencers", {
      platform: "x",
      handle: "brewlab",
      subject: "Cold brew",
    });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().message).toMatch(/billed/);

    await inject(owner, "PATCH", `/v1/topics/${subj.id}`, { xEnabled: true });
    const search = on(mock, A, "GET", "/2/tweets/search/recent", 200, {
      data: [tweet("T1", "U1", { text: "Cold brew ratio guide" }), tweet("T2", "U2")],
      includes: { users: [xUser("U1", "brewlab", 48000), xUser("U2", "foamqueen", 9000)] },
    });
    const res = (
      await inject(agent, "POST", "/v1/influencers/search", { subject: "Cold brew" })
    ).json();
    expect(search).toHaveLength(1);
    expect(res.refresh.errors).toEqual([]);
    expect(res.influencers.map((i) => i.handle).sort()).toEqual(["@brewlab", "@foamqueen"]);
    expect(res.influencers.find((i) => i.handle === "@brewlab")).toMatchObject({
      followers: "48K",
      location: "Austin, TX",
      url: "https://x.com/brewlab",
    });
    // Counts are only used for trend topics (no interceptor registered: a call would fail).

    const look = on(mock, A, "GET", "/2/users/by/username/beanscene", 200, {
      data: xUser("U9", "beanscene", 2000),
    });
    const tl = on(mock, A, "GET", "/2/users/U9/tweets", 200, { data: [tweet("T9", "U9")] });
    const add = await inject(agent, "POST", "/v1/influencers", {
      platform: "x",
      handle: "beanscene",
      subject: "Cold brew",
    });
    expect(add.statusCode).toBe(201);
    expect(look).toHaveLength(1);
    expect(tl[0].query).toMatchObject({ exclude: "retweets,replies", max_results: "10" });
  });

  it("refuses TikTok, LinkedIn and Facebook discovery with the reason, and Instagram Login accounts", async () => {
    for (const platform of ["tiktok", "linkedin", "facebook"]) {
      const r = await inject(agent, "POST", "/v1/influencers", { platform, handle: "someone" });
      expect(r.statusCode).toBe(400);
    }
    ctx.db.prepare("UPDATE social_accounts SET status = 'disconnected' WHERE id = ?").run(ids.ig);
    const r = await inject(agent, "POST", "/v1/influencers", {
      platform: "instagram",
      handle: "someone",
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toMatch(/Meta \(Facebook Login\)/);
  });

  it("keeps workspaces apart", async () => {
    await inject(owner, "POST", "/v1/topics", { name: "Cold foam" });
    const idea = (
      await inject(owner, "POST", "/v1/trends/ideas", { title: "t", content: "c" })
    ).json();
    const ws2 = (await inject(owner, "POST", "/v1/workspaces", { name: "Other" })).json();
    const other = { ...owner, "x-unified-social-workspace": String(ws2.id) };
    expect((await inject(other, "POST", `/v1/trends/ideas/${idea.id}/send`)).statusCode).toBe(404);
    expect((await inject(other, "GET", "/v1/trends")).json().topics).toEqual([]);
  });
});
