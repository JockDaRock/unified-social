import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const host = "127.0.0.1:4777";
const B = "https://api.brightdata.com";
const KEY = "test-brightdata-key-not-real";
let ctx, app, mock, svc, owner, agent;
const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });

const ttPost = (id, user, extra = {}) => ({
  url: `https://www.tiktok.com/@${user}/video/${id}`,
  post_id: id,
  description: `cold foam hack ${id} #coldfoam`,
  create_time: "2026-10-22T15:00:00.000Z",
  digg_count: 5200,
  comment_count: 140,
  play_count: 98000,
  profile_username: user,
  profile_url: `https://www.tiktok.com/@${user}`,
  profile_followers: 120000,
  profile_biography: "coffee at home",
  preview_image: `https://p16.example/${id}.jpg`,
  post_type: "video",
  ...extra,
});
const rdPost = (id) => ({
  post_id: id,
  url: `https://www.reddit.com/r/coffee/comments/${id}/`,
  user_posted: "beanhead",
  title: `Cold foam at home ${id}`,
  description: "Frother tips",
  num_comments: 33,
  num_upvotes: 410,
  date_posted: "2026-10-21T10:00:00.000Z",
  community_name: "coffee",
});

async function enable(extra = {}) {
  const r = await inject(owner, "PUT", "/v1/settings/brightdata", {
    apiKey: KEY,
    enabled: true,
    platforms: { tiktok: true, reddit: true, linkedin: false, facebook: false },
    ...extra,
  });
  expect(r.statusCode).toBe(200);
  return r.json();
}
async function topic(name, kind = "trend", keywords = []) {
  const r = await inject(owner, "POST", "/v1/topics", { name, kind, keywords });
  expect(r.statusCode).toBe(201);
  const t = r.json();
  await inject(owner, "PATCH", `/v1/topics/${t.id}`, { igEnabled: false });
  return t;
}
const runs = () => svc.db.prepare("SELECT * FROM brightdata_runs ORDER BY id").all();
const pollJobs = () =>
  svc.db
    .prepare("SELECT * FROM jobs WHERE type = 'brightdata_poll' AND state = 'queued' ORDER BY id")
    .all();

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-bd-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
});
afterEach(async () => {
  await app.close();
  mock.assertDone?.();
});

describe("Bright Data settings", () => {
  it("is off by default and nothing can run", async () => {
    const v = (await inject(owner, "GET", "/v1/settings/brightdata")).json();
    expect(v).toMatchObject({ enabled: false, hasApiKey: false, monthlyCapUsd: 5 });
    expect(v.platforms).toEqual({ tiktok: false, reddit: false, linkedin: false, facebook: false });
    expect(v.datasets.tiktokPosts).toBe("gd_lu702nij2f790tmv9h");
    const t = await topic("Cold foam");
    const tr = (await inject(owner, "GET", `/v1/trends?topic=${t.id}`)).json();
    expect(tr.sources.find((s) => s.id === "brightdata")).toMatchObject({
      available: false,
      enabled: false,
    });
    const r = await inject(owner, "PATCH", `/v1/topics/${t.id}`, { bdEnabled: true });
    expect(r.statusCode).toBe(400);
    const add = await inject(owner, "POST", "/v1/influencers", {
      platform: "tiktok",
      handle: "brewbabe",
    });
    expect(add.statusCode).toBe(400);
    expect(add.json().message).toMatch(/Bright Data/);
  });

  it("stores the key in the vault, never returns it, and is owner only", async () => {
    const denied = await inject(agent, "PUT", "/v1/settings/brightdata", { enabled: true });
    expect(denied.statusCode).toBe(403);
    expect(
      (await inject(owner, "PUT", "/v1/settings/brightdata", { enabled: true })).statusCode,
    ).toBe(400); // needs a key first
    const v = await enable();
    expect(v).toMatchObject({ enabled: true, hasApiKey: true });
    expect(JSON.stringify(v)).not.toContain(KEY);
    const s = (await inject(agent, "GET", "/v1/settings")).json();
    expect(JSON.stringify(s)).not.toContain(KEY);
    expect(s.integrations.brightdata.hasApiKey).toBe(true);
    expect(svc.vault.get(ctx.config.integrations.brightdata.apiKeySecretId)).toBe(KEY);
    expect(JSON.stringify(ctx.config)).not.toContain(KEY);
    // Dataset IDs are validated; empty restores the default.
    expect(
      (await inject(owner, "PUT", "/v1/settings/brightdata", { datasets: { tiktokPosts: "x" } }))
        .statusCode,
    ).toBe(400);
    const d = await inject(owner, "PUT", "/v1/settings/brightdata", {
      datasets: { tiktokPosts: "gd_abc123def456" },
      monthlyCapUsd: 12,
    });
    expect(d.json()).toMatchObject({
      datasets: { tiktokPosts: "gd_abc123def456" },
      monthlyCapUsd: 12,
    });
    // Removing the key.
    const rm = await inject(owner, "PUT", "/v1/settings/brightdata", {
      apiKey: null,
      enabled: false,
    });
    expect(rm.json().hasApiKey).toBe(false);
  });

  it("tests the connection with a free snapshot-list call", async () => {
    await enable();
    const seen = on(mock, B, "GET", "/datasets/v3/snapshots", 200, []);
    const r = (await inject(owner, "POST", "/v1/settings/brightdata/test")).json();
    expect(r.ok).toBe(true);
    expect(seen[0].query).toMatchObject({ dataset_id: "gd_lu702nij2f790tmv9h", limit: "1" });
    expect(seen._headers.authorization ?? seen[0].headers.authorization).toBe(`Bearer ${KEY}`);
    on(mock, B, "GET", "/datasets/v3/snapshots", 401, { error: "Unauthorized" });
    const bad = (await inject(owner, "POST", "/v1/settings/brightdata/test")).json();
    expect(bad).toMatchObject({ ok: false, error: "auth" });
    expect((await inject(agent, "POST", "/v1/settings/brightdata/test")).statusCode).toBe(403);
  });
});

describe("Bright Data trends", () => {
  it("only the owner turns it on; refresh triggers runs that the job runner finishes", async () => {
    await enable();
    const t = await topic("Cold foam");
    expect(
      (await inject(agent, "PATCH", `/v1/topics/${t.id}`, { bdEnabled: true })).statusCode,
    ).toBe(403);
    // Agent refresh with Bright Data off for the topic: nothing billed.
    const r0 = (await inject(agent, "POST", "/v1/trends/refresh", { topic: "Cold foam" })).json();
    expect(r0.skipped).toMatch(/No source/);
    const on1 = (await inject(owner, "PATCH", `/v1/topics/${t.id}`, { bdEnabled: true })).json();
    expect(on1.bdEnabled).toBe(true);
    expect(on1.estimate).toMatchObject({
      bdPlatforms: ["tiktok", "reddit"],
      bdRecordsPerRefresh: 20,
    });
    expect(on1.estimate.bdPerRefreshUsd).toBeCloseTo(0.03);

    const trig = on(mock, B, "POST", "/datasets/v3/trigger", 200, { snapshot_id: "s_tt1" });
    const trig2 = on(mock, B, "POST", "/datasets/v3/trigger", 200, { snapshot_id: "s_rd1" });
    const res = await inject(agent, "POST", "/v1/trends/refresh", { topic: "Cold foam" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ran.brightdata).toBe(true);
    expect(body.results.filter((x) => x.pending)).toHaveLength(2);
    expect(trig[0].query).toMatchObject({
      dataset_id: "gd_lu702nij2f790tmv9h",
      type: "discover_new",
      discover_by: "keyword",
      include_errors: "true",
    });
    expect(trig[0].body).toEqual({
      input: [{ search_keyword: "Cold foam", num_of_posts: 10 }],
      limit_per_input: 10,
    });
    expect(trig2[0].query.dataset_id).toBe("gd_lvz8ah06191smkebj4");
    expect(trig2[0].body.input[0]).toEqual({
      keyword: "Cold foam",
      date: "Past week",
      num_of_posts: 10,
    });
    expect(runs().map((r) => r.status)).toEqual(["running", "running"]);
    // In-progress runs reserve their maximum against the cap.
    const u = (await inject(owner, "GET", "/v1/usage?provider=brightdata")).json();
    expect(u.reservedUsd).toBeCloseTo(0.03);
    const jobs = pollJobs();
    expect(jobs).toHaveLength(2);
    expect(new Date(jobs[0].run_at).getTime()).toBeGreaterThan(Date.now() + 20_000);

    // Poll 1: still running -> another poll is queued.
    on(mock, B, "GET", "/datasets/v3/progress/s_tt1", 200, { status: "running" });
    expect((await svc.jobHandlers.brightdata_poll({ runId: runs()[0].id })).status).toBe("running");
    expect(pollJobs()).toHaveLength(3);
    // Poll 2: ready -> download, ingest, record usage.
    on(mock, B, "GET", "/datasets/v3/progress/s_tt1", 200, { status: "ready" });
    on(mock, B, "GET", "/datasets/v3/snapshot/s_tt1", 200, [
      ttPost("701", "brewbabe"),
      ttPost("702", "foamking", { digg_count: 800 }),
      { error: "Page not found", error_code: "dead_page", input: {} },
    ]);
    const done = await svc.jobHandlers.brightdata_poll({ runId: runs()[0].id });
    expect(done).toMatchObject({ status: "processed", records: 3, stored: 2 });
    on(mock, B, "GET", "/datasets/v3/progress/s_rd1", 200, { status: "ready" });
    on(mock, B, "GET", "/datasets/v3/snapshot/s_rd1", 200, [rdPost("r1")]);
    await svc.jobHandlers.brightdata_poll({ runId: runs()[1].id });
    expect(runs().map((r) => r.status)).toEqual(["processed", "processed"]);
    expect(runs()[0].cost_usd).toBeCloseTo(0.0045);

    const tr = (await inject(agent, "GET", `/v1/trends?topic=${t.id}`)).json();
    expect(tr.trends[0]).toMatchObject({ term: "Cold foam", sources: ["Bright Data"] });
    expect(tr.trends[0].platforms).toEqual(["tiktok", "reddit"]);
    const tt = tr.posts.find((p) => p.platform === "tiktok");
    expect(tt).toMatchObject({
      source: "brightdata",
      sourceLabel: "Bright Data",
      handle: "@brewbabe",
    });
    expect(tr.posts.find((p) => p.platform === "reddit").sourceLabel).toBe("Bright Data");
    const usage = (await inject(owner, "GET", "/v1/usage?provider=brightdata")).json();
    expect(usage.monthToDateUsd).toBeCloseTo(0.006);
    expect(usage.reservedUsd).toBe(0);
    expect(usage.note).toMatch(/per record/);

    // Throttled to once per refreshHours (24h), even when asked again.
    const again = (
      await inject(owner, "POST", "/v1/trends/refresh", { topic: "Cold foam" })
    ).json();
    expect(again.skipped ?? again.results[0].skipped).toMatch(/10 minutes|at most every 24h/);
    svc.db.prepare("UPDATE topics SET last_x_at = NULL, last_ig_at = NULL").run();
    const lr = (await inject(agent, "GET", "/v1/brightdata/runs")).json();
    expect(lr).toHaveLength(2);
    expect(lr[0]).toMatchObject({ status: "processed", platform: "reddit", records: 1 });
  });

  it("blocks runs that would pass the monthly cap (in-progress runs count)", async () => {
    await enable({ monthlyCapUsd: 0.02 });
    const t = await topic("Cold foam");
    await inject(owner, "PATCH", `/v1/topics/${t.id}`, { bdEnabled: true });
    on(mock, B, "POST", "/datasets/v3/trigger", 200, { snapshot_id: "s1" });
    const r = (await inject(owner, "POST", "/v1/trends/refresh", { topic: "Cold foam" })).json();
    // TikTok fits ($0.015 of $0.02), Reddit would not.
    expect(runs()).toHaveLength(1);
    expect(r.errors[0]).toMatch(/Monthly Bright Data spending cap reached/);
    const led = svc.db
      .prepare("SELECT operation FROM usage_ledger WHERE provider = 'brightdata'")
      .pluck()
      .all();
    expect(led).toEqual(["blocked:trend.reddit"]);
  });

  it("backs off on 429 instead of retrying at once, and fails cleanly", async () => {
    await enable();
    const t = await topic("Cold foam");
    await inject(owner, "PATCH", `/v1/topics/${t.id}`, { bdEnabled: true });
    await inject(owner, "PUT", "/v1/settings/brightdata", { platforms: { reddit: false } });
    on(mock, B, "POST", "/datasets/v3/trigger", 200, { snapshot_id: "s9" });
    await inject(owner, "POST", "/v1/trends/refresh", { topic: "Cold foam" });
    const id = runs()[0].id;
    on(
      mock,
      B,
      "GET",
      "/datasets/v3/progress/s9",
      429,
      { error: "Too many requests" },
      {
        headers: { "retry-after": "120" },
      },
    );
    const before = pollJobs().length;
    const r = await svc.jobHandlers.brightdata_poll({ runId: id });
    expect(r.status).toBe("retry");
    const jobs = pollJobs();
    expect(jobs).toHaveLength(before + 1);
    expect(new Date(jobs.at(-1).run_at).getTime()).toBeGreaterThan(Date.now() + 110_000);
    on(mock, B, "GET", "/datasets/v3/progress/s9", 200, {
      status: "failed",
      error_message: "bad input",
    });
    expect((await svc.jobHandlers.brightdata_poll({ runId: id })).status).toBe("failed");
    expect(runs()[0]).toMatchObject({ status: "failed", error: "bad input" });
    const u = (await inject(owner, "GET", "/v1/usage?provider=brightdata")).json();
    expect(u.reservedUsd).toBe(0);
  });
});

describe("Bright Data creators", () => {
  it("tracks TikTok / LinkedIn / Facebook creators; agents only where the owner turned it on", async () => {
    await enable({ platforms: { tiktok: true, linkedin: true, facebook: true } });
    await topic("Home baristas", "influencer");
    const est = (await inject(agent, "GET", "/v1/brightdata/estimate?platform=linkedin")).json();
    expect(est).toMatchObject({ available: true, records: 10 });
    expect(est.warning).toMatch(/LinkedIn/);
    const denied = await inject(agent, "POST", "/v1/influencers", {
      platform: "tiktok",
      handle: "@brewbabe",
      subject: "Home baristas",
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toBe("owner_only");

    const trig = on(mock, B, "POST", "/datasets/v3/trigger", 200, { snapshot_id: "c1" });
    const add = await inject(owner, "POST", "/v1/influencers", {
      platform: "tiktok",
      handle: "@brewbabe",
      subject: "Home baristas",
    });
    expect(add.statusCode).toBe(201);
    const a = add.json();
    expect(a.run).toMatchObject({ status: "running", kind: "creator", platform: "tiktok" });
    expect(a.influencer).toMatchObject({
      handle: "@brewbabe",
      platform: "tiktok",
      pending: true,
      sourceLabel: "Bright Data",
    });
    expect(trig[0].query).toMatchObject({ discover_by: "profile_url", type: "discover_new" });
    expect(trig[0].body.input).toEqual([
      { url: "https://www.tiktok.com/@brewbabe", num_of_posts: 10 },
    ]);

    on(mock, B, "GET", "/datasets/v3/progress/c1", 200, { status: "ready" });
    on(mock, B, "GET", "/datasets/v3/snapshot/c1", 200, [
      ttPost("801", "brewbabe"),
      ttPost("802", "brewbabe"),
    ]);
    await svc.jobHandlers.brightdata_poll({ runId: a.run.id });
    const inf = (await inject(agent, "GET", `/v1/influencers/${a.influencer.id}`)).json();
    expect(inf.influencer).toMatchObject({
      followers: "120K",
      pending: false,
      bio: "coffee at home",
    });
    expect(inf.recentPosts).toHaveLength(2);
    const list = (
      await inject(agent, "GET", "/v1/influencers?subject=Home%20baristas&platform=tiktok")
    ).json();
    expect(list.influencers).toHaveLength(1);
    expect(list.sources.find((s) => s.id === "tiktok")).toMatchObject({
      available: true,
      via: "brightdata",
    });

    // Agents can't refresh it until the owner turns on its daily refresh.
    expect(
      (await inject(agent, "POST", `/v1/influencers/${a.influencer.id}/refresh`)).statusCode,
    ).toBe(403);
    expect(
      (
        await inject(agent, "PUT", `/v1/influencers/${a.influencer.id}/brightdata`, {
          enabled: true,
        })
      ).statusCode,
    ).toBe(403);
    const onr = await inject(owner, "PUT", `/v1/influencers/${a.influencer.id}/brightdata`, {
      enabled: true,
    });
    expect(onr.json().influencer.bdEnabled).toBe(true);
    // ...and even then at most once per refreshHours.
    const again = (
      await inject(agent, "POST", `/v1/influencers/${a.influencer.id}/refresh`)
    ).json();
    expect(again.skipped).toMatch(/at most every 24h/);

    // Facebook Page by link: collect_by_url with num_of_posts + profile data.
    const fbt = on(mock, B, "POST", "/datasets/v3/trigger", 200, { snapshot_id: "f1" });
    const fb = (
      await inject(owner, "POST", "/v1/influencers", {
        platform: "facebook",
        handle: "https://www.facebook.com/BlueBottleCoffee/",
      })
    ).json();
    expect(fb.influencer.handle).toBe("@BlueBottleCoffee");
    expect(fbt[0].query.dataset_id).toBe("gd_lkaxegm826bjpoo9m5");
    expect(fbt[0].query.discover_by).toBeUndefined();
    expect(fbt[0].body.input[0]).toEqual({
      url: "https://www.facebook.com/BlueBottleCoffee",
      num_of_posts: 10,
      include_profile_data: true,
    });
    // LinkedIn profile: posts discover_by_profile_url.
    const lit = on(mock, B, "POST", "/datasets/v3/trigger", 200, { snapshot_id: "l1" });
    await inject(owner, "POST", "/v1/influencers", { platform: "linkedin", handle: "jane-doe" });
    expect(lit[0].query).toMatchObject({
      dataset_id: "gd_lyy3tktm25m4avu764",
      discover_by: "profile_url",
    });
    expect(lit[0].body).toEqual({
      input: [{ url: "https://www.linkedin.com/in/jane-doe/" }],
      limit_per_input: 10,
    });
    on(mock, B, "GET", "/datasets/v3/progress/l1", 200, { status: "ready" });
    on(mock, B, "GET", "/datasets/v3/snapshot/l1", 200, [
      {
        url: "https://www.linkedin.com/posts/jane-doe_1",
        id: "li1",
        use_url: "https://www.linkedin.com/in/jane-doe",
        user_name: "Jane Doe",
        user_title: "Coffee educator",
        post_text: "Home barista tips",
        date_posted: "2026-10-20T08:00:00.000Z",
        num_likes: 210,
        num_comments: 14,
        user_followers: 8800,
      },
    ]);
    const lrun = runs().find((r) => r.snapshot_id === "l1");
    await svc.jobHandlers.brightdata_poll({ runId: lrun.id });
    const li = (await inject(owner, "GET", `/v1/influencers/${lrun.influencer_id}`)).json();
    expect(li.influencer).toMatchObject({ name: "Jane Doe", followers: "8.8K", engRate: "2.5%" });
  });

  it("subject search finds TikTok creators by keyword when the owner turned it on", async () => {
    await enable();
    const subj = await topic("Home baristas", "influencer");
    await inject(owner, "PATCH", `/v1/topics/${subj.id}`, { bdEnabled: true });
    const trig = on(mock, B, "POST", "/datasets/v3/trigger", 200, { snapshot_id: "k1" });
    const r = (
      await inject(agent, "POST", "/v1/influencers/search", { subject: "Home baristas" })
    ).json();
    expect(r.refresh.ran.brightdata).toBe(true);
    expect(trig[0].query.discover_by).toBe("keyword");
    expect(r.reason).toMatch(/background/);
    on(mock, B, "GET", "/datasets/v3/progress/k1", 200, { status: "ready" });
    on(mock, B, "GET", "/datasets/v3/snapshot/k1", 200, [
      ttPost("901", "foamking"),
      ttPost("902", "latteart"),
    ]);
    await svc.jobHandlers.brightdata_poll({ runId: runs()[0].id });
    const list = (await inject(agent, "GET", "/v1/influencers?subject=Home%20baristas")).json();
    expect(list.influencers.map((i) => i.handle).sort()).toEqual(["@foamking", "@latteart"]);
    expect(list.influencers[0].sourceLabel).toBe("Bright Data");
  });
});
