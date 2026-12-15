import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createHttp, getProvider } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const G = "https://graph.facebook.com";
const IGG = "https://graph.instagram.com";
const V = "/v26.0";
const app = { clientId: "1234567", clientSecret: "APPSECRET", extra: {} };
const fb = getProvider("facebook");
const ig = getProvider("instagram");
const NOW = new Date("2026-12-14T15:00:00Z");

let mock, http;
beforeEach(() => {
  mock = createMockHttp();
  http = createHttp({ fetch: mock.fetch });
});
afterEach(async () => {
  await mock.close();
});

const fbAc = () => ({
  app,
  http,
  account: { externalId: "PAGE1" },
  tokens: { accessToken: "PAGETOKEN" },
});
const igAc = (connector) => ({
  app,
  http,
  account: { externalId: "IG1", ...(connector ? { connector } : {}) },
  tokens: { accessToken: "PAGETOKEN" },
});
const fbInsights = (views, reactions = { like: 3, love: 1 }) => ({
  data: [
    { name: "post_media_view", period: "lifetime", values: [{ value: views }] },
    { name: "post_total_media_view_unique", period: "lifetime", values: [{ value: views - 10 }] },
    { name: "post_clicks", period: "lifetime", values: [{ value: 7 }] },
    { name: "post_reactions_by_type_total", period: "lifetime", values: [{ value: reactions }] },
  ],
});
const fbCounts = {
  shares: { count: 2 },
  comments: { data: [], summary: { total_count: 5 } },
  reactions: { data: [], summary: { total_count: 4 } },
};
const byMetric = (snaps, id) =>
  Object.fromEntries(snaps.filter((s) => s.externalId === id).map((s) => [s.metric, s.value]));

describe("facebook per-post insights", () => {
  it("reads lifetime post insights + counts for page post ids and resolves photo ids via page_story_id", async () => {
    // A natively scheduled photo stored its photo id; its feed post is page_story_id.
    const photo = on(mock, G, "GET", `${V}/PHOTO9`, 200, {
      page_story_id: "PAGE1_777",
      id: "PHOTO9",
    });
    const ins1 = on(mock, G, "GET", `${V}/PAGE1_777/insights`, 200, fbInsights(120));
    on(mock, G, "GET", `${V}/PAGE1_777`, 200, fbCounts);
    on(mock, G, "GET", `${V}/PAGE1_555/insights`, 200, fbInsights(40, { like: 1 }));
    on(mock, G, "GET", `${V}/PAGE1_555`, 200, {
      comments: { summary: { total_count: 0 } },
      reactions: { summary: { total_count: 1 } },
    });
    const res = await fb.fetchPostMetrics(
      fbAc(),
      [{ externalId: "PHOTO9" }, { externalId: "PAGE1_555" }],
      { now: NOW },
    );
    expect(photo[0].query.fields).toBe("page_story_id");
    expect(ins1[0].query).toMatchObject({
      metric:
        "post_media_view,post_total_media_view_unique,post_clicks,post_reactions_by_type_total",
      period: "lifetime",
    });
    expect(ins1[0].query.appsecret_proof).toBeTruthy();
    expect(res.read).toBe(2);
    expect(res.failed).toEqual([]);
    // Keyed by the STORED id so the snapshot attaches to the publication.
    expect(byMetric(res.snapshots, "PHOTO9")).toEqual({
      post_media_view: 120,
      post_total_media_view_unique: 110,
      post_clicks: 7,
      reactions: 4,
      comments: 5,
      shares: 2,
      post_engagements: 11,
    });
    expect(byMetric(res.snapshots, "PAGE1_555")).toMatchObject({
      post_media_view: 40,
      reactions: 1,
      comments: 0,
      shares: 0,
      post_engagements: 1,
    });
    expect(res.snapshots.every((s) => s.targetType === "post" && s.date === "2026-12-14")).toBe(
      true,
    );
  });

  it("falls back to {page}_{id} when the photo lookup fails, and retries rejected metrics one by one", async () => {
    on(mock, G, "GET", `${V}/123`, 400, {
      error: { code: 100, message: "Unsupported get request" },
    });
    on(mock, G, "GET", `${V}/PAGE1_123/insights`, 400, {
      error: { code: 100, message: "invalid metric" },
    });
    on(mock, G, "GET", `${V}/PAGE1_123/insights`, 200, {
      data: [{ name: "post_media_view", values: [{ value: 9 }] }],
    });
    on(
      mock,
      G,
      "GET",
      `${V}/PAGE1_123/insights`,
      400,
      { error: { code: 100, message: "invalid metric" } },
      { times: 3 },
    );
    on(mock, G, "GET", `${V}/PAGE1_123`, 200, fbCounts);
    const res = await fb.fetchPostMetrics(fbAc(), [{ externalId: "123" }], { now: NOW });
    expect(byMetric(res.snapshots, "123")).toMatchObject({
      post_media_view: 9,
      post_engagements: 11,
    });
    expect(res.failed[0]).toMatchObject({ externalId: "123", partial: true });
    expect(res.failed[0].reason).toMatch(/post_clicks/);
  });

  it("one failing post never stops the others; a rate limit stops the loop and notes the rest", async () => {
    on(mock, G, "GET", `${V}/PAGE1_1/insights`, 400, {
      error: { code: 10, message: "(#10) no access" },
    });
    on(mock, G, "GET", `${V}/PAGE1_2/insights`, 200, fbInsights(50));
    on(mock, G, "GET", `${V}/PAGE1_2`, 200, fbCounts);
    on(mock, G, "GET", `${V}/PAGE1_3/insights`, 400, {
      error: { code: 80001, message: "too many calls" },
    });
    const slept = [];
    const res = await fb.fetchPostMetrics(
      fbAc(),
      [
        { externalId: "PAGE1_1" },
        { externalId: "PAGE1_2" },
        { externalId: "PAGE1_3" },
        { externalId: "PAGE1_4" },
      ],
      { now: NOW, sleep: async (ms) => slept.push(ms) },
    );
    expect(res.read).toBe(1);
    expect(byMetric(res.snapshots, "PAGE1_2").post_media_view).toBe(50);
    expect(res.failed.map((f) => f.externalId)).toEqual(["PAGE1_1", "PAGE1_3", "PAGE1_4"]);
    expect(res.failed[0].kind).toBe("permission");
    expect(res.failed[2].reason).toMatch(/Not read/);
    expect(slept).toEqual([200, 200]);
  });
});

describe("instagram per-media insights", () => {
  it("reads views, total_interactions and the parts per media (feed, carousel, reel)", async () => {
    const r = on(mock, G, "GET", `${V}/M1/insights`, 200, {
      data: [
        { name: "views", period: "lifetime", values: [{ value: 300 }] },
        { name: "reach", period: "lifetime", values: [{ value: 200 }] },
        { name: "total_interactions", period: "lifetime", values: [{ value: 25 }] },
        { name: "likes", period: "lifetime", values: [{ value: 20 }] },
        { name: "comments", period: "lifetime", values: [{ value: 2 }] },
        { name: "shares", period: "lifetime", values: [{ value: 1 }] },
        { name: "saved", period: "lifetime", values: [{ value: 2 }] },
      ],
    });
    on(mock, G, "GET", `${V}/M2/insights`, 200, {
      data: [
        { name: "views", total_value: { value: 80 } },
        { name: "total_interactions", total_value: { value: 4 } },
      ],
    });
    const res = await ig.fetchPostMetrics(igAc(), [{ externalId: "M1" }, { externalId: "M2" }], {
      now: NOW,
    });
    expect(r[0].query.metric).toBe("views,reach,total_interactions,likes,comments,shares,saved");
    expect(byMetric(res.snapshots, "M1")).toEqual({
      views: 300,
      reach: 200,
      total_interactions: 25,
      likes: 20,
      comments: 2,
      shares: 1,
      saved: 2,
    });
    expect(byMetric(res.snapshots, "M2")).toEqual({ views: 80, total_interactions: 4 });
    expect(res.read).toBe(2);
  });

  it("retries with the core metrics when the media type rejects one, and skips media posted before going professional", async () => {
    on(mock, G, "GET", `${V}/M3/insights`, 400, {
      error: { code: 100, message: "metric not supported" },
    });
    const core = on(mock, G, "GET", `${V}/M3/insights`, 200, {
      data: [
        { name: "views", values: [{ value: 11 }] },
        { name: "total_interactions", values: [{ value: 1 }] },
      ],
    });
    on(mock, G, "GET", `${V}/OLD/insights`, 400, {
      error: {
        code: 100,
        error_subcode: 2108006,
        message: "Media posted before business account conversion",
      },
    });
    on(mock, G, "GET", `${V}/M4/insights`, 200, { data: [] });
    const res = await ig.fetchPostMetrics(
      igAc(),
      [{ externalId: "M3" }, { externalId: "OLD" }, { externalId: "M4" }],
      { now: NOW },
    );
    expect(core[0].query.metric).toBe("views,total_interactions");
    expect(byMetric(res.snapshots, "M3")).toEqual({ views: 11, total_interactions: 1 });
    expect(res.failed.find((f) => f.externalId === "OLD").reason).toMatch(/professional/);
    expect(res.failed.find((f) => f.externalId === "M4").reason).toMatch(/No insights/);
    expect(res.failed.find((f) => f.externalId === "M3").partial).toBe(true);
  });

  it("uses graph.instagram.com for Instagram Login accounts", async () => {
    const r = on(mock, IGG, "GET", `${V}/M5/insights`, 200, {
      data: [{ name: "views", values: [{ value: 5 }] }],
    });
    const res = await ig.fetchPostMetrics(igAc("instagram_login"), [{ externalId: "M5" }], {
      now: NOW,
    });
    expect(r).toHaveLength(1);
    expect(r[0].query.appsecret_proof).toBeUndefined();
    expect(byMetric(res.snapshots, "M5")).toEqual({ views: 5 });
  });
});
