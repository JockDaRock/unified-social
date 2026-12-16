import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { createJobRunner, listJobs } from "@unified-social/jobs";
import { buildServer, createServices } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

// Facebook Page video posts through the posts service: stored videos go to Facebook by a public
// media link (file_url) when the installation is publicly hosted, otherwise by chunked upload.
// All Meta calls are mocked; nothing is published.
const PUB = "https://social.example.com";
const host = "127.0.0.1:4777";
const G = "https://graph.facebook.com";
const V = "/v26.0";
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
let ctx, app, mock, svc, owner, clock, fbId;

function seedFacebook() {
  const appRow = svc.apps.row("facebook");
  return Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, developer_app_id, meta, status, connector) VALUES ('facebook','PAGE1','acmepage','Acme Page',?,?, '{}', 'connected', NULL)",
      )
      .run(ctx.vault.put("PAGETOKEN"), appRow.id).lastInsertRowid,
  );
}

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-fbvideo-")) });
  ctx.config.internet = { enabled: true, publicUrl: PUB, trustedProxies: ["127.0.0.1"] };
  mock = createMockHttp();
  clock = new Date("2026-12-16T18:00:00.000Z");
  svc = createServices({
    ctx,
    port: 4777,
    fetch: mock.fetch,
    now: () => clock,
    sleep: async () => {},
  });
  app = await buildServer({ ctx, services: svc });
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  svc.apps.putApp("meta", { clientId: "1234567", clientSecret: "APPSECRET" });
  fbId = seedFacebook();
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

const inject = (method, url, payload) => app.inject({ method, url, headers: owner, payload });
const links = () => ctx.db.prepare("SELECT * FROM public_media_links ORDER BY created_at").all();
const bytes = (n) => Buffer.alloc(n, 3);

async function uploadVideo(n = 2500) {
  const r = await inject("POST", "/v1/media", {
    dataBase64: bytes(n).toString("base64"),
    mimeType: "video/mp4",
    name: "clip.mp4",
  });
  expect(r.statusCode).toBe(200);
  return r.json();
}
async function draft(media, extra = {}) {
  const r = await inject("POST", "/v1/posts", {
    content: "Watch this",
    variants: [{ accountId: fbId, media, ...extra }],
  });
  expect(r.statusCode).toBe(201);
  return r.json();
}
// Status read answers "upload complete"; the next read of the same path answers the permalink.
function mockVideoReads(id = "VID1") {
  let n = 0;
  return on(
    mock,
    G,
    "GET",
    `${V}/${id}`,
    200,
    () =>
      ++n === 1
        ? { status: { video_status: "processing", uploading_phase: { status: "complete" } } }
        : { permalink_url: `/PAGE1/videos/${id}/` },
    { times: 2 },
  );
}
// start / transfer / finish on the same path, answered in order
function mockChunked(size, { chunk = 1000 } = {}) {
  const transfers = Math.ceil(size / chunk);
  let n = 0;
  return on(
    mock,
    G,
    "POST",
    `${V}/PAGE1/videos`,
    200,
    () => {
      n++;
      if (n === 1)
        return {
          upload_session_id: "S1",
          video_id: "VID9",
          start_offset: "0",
          end_offset: String(Math.min(chunk, size)),
        };
      if (n <= transfers + 1) {
        const from = Math.min((n - 1) * chunk, size);
        return { start_offset: String(from), end_offset: String(Math.min(from + chunk, size)) };
      }
      return { success: true };
    },
    { times: transfers + 2 },
  );
}

describe("facebook video posts", () => {
  it("validates one video per post, no photos or link next to it", async () => {
    const v = await uploadVideo(100);
    const ok = await draft([{ type: "video", mediaId: v.mediaId }]);
    expect(ok.variants[0].validation).toEqual([]);
    const mixed = await draft([
      { type: "video", mediaId: v.mediaId },
      { type: "image", url: "https://cdn.example/a.jpg" },
    ]);
    expect(mixed.variants[0].validation.join(" ")).toContain("can't also carry photos");
    const two = await draft([
      { type: "video", mediaId: v.mediaId },
      { type: "video", url: "https://cdn.example/b.mp4" },
    ]);
    expect(two.variants[0].validation).toContain("A Facebook post can carry one video.");
    // approval is refused while validation fails
    const r = await inject("POST", `/v1/posts/${two.id}/approve`, { publish: "now" });
    expect(r.statusCode).toBeGreaterThanOrEqual(400);
  });

  it("publicly hosted: publish now hands Facebook a public media link (file_url) and keeps it for the grace period", async () => {
    const v = await uploadVideo();
    const p = await draft([{ type: "video", mediaId: v.mediaId }]);
    const create = on(mock, G, "POST", `${V}/PAGE1/videos`, 200, { id: "VID1" });
    mockVideoReads();
    const r = await inject("POST", `/v1/posts/${p.id}/approve`, { publish: "now" });
    expect(r.statusCode).toBe(200);
    expect(r.json().status).toBe("published");
    expect(create[0].body.file_url).toMatch(
      /^https:\/\/social\.example\.com\/m\/[a-f0-9]{32}\.\d+\.[\w-]{43}\/video\.mp4$/,
    );
    expect(create[0].body.description).toBe("Watch this");
    const got = (await inject("GET", `/v1/posts/${p.id}`)).json().variants[0];
    expect(got.status).toBe("published");
    expect(got.publication.external_post_id).toBe("VID1");
    expect(got.publication.url).toBe("https://www.facebook.com/PAGE1/videos/VID1/");
    // Meta downloads on its side, so the link stays valid for graceMinutes (15), not revoked at once.
    const [l] = links();
    expect(l.purpose).toBe("facebook.publish");
    expect(l.revoked_at).toBeNull();
    expect(Date.parse(l.expires_at) - clock.getTime()).toBeLessThanOrEqual(15 * MIN);
    mock.assertDone();
  });

  it("publicly hosted: a video scheduled 2 days ahead is scheduled natively on Facebook with a link minted now", async () => {
    const v = await uploadVideo();
    const p = await draft([{ type: "video", mediaId: v.mediaId }]);
    const at = new Date(clock.getTime() + 2 * DAY);
    const create = on(mock, G, "POST", `${V}/PAGE1/videos`, 200, { id: "VID1" });
    on(mock, G, "GET", `${V}/VID1`, 200, {
      status: { video_status: "processing", uploading_phase: { status: "complete" } },
    });
    await inject("POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    const r = await inject("POST", `/v1/posts/${p.id}/schedule`, { at: at.toISOString() });
    expect(r.statusCode).toBe(200);
    expect(r.json().results[0]).toMatchObject({ mode: "native", externalId: "VID1" });
    expect(create[0].body).toMatchObject({
      published: "false",
      scheduled_publish_time: String(at.getTime() / 1000),
    });
    expect(create[0].body.file_url).toContain("/m/");
    const got = (await inject("GET", `/v1/posts/${p.id}`)).json();
    expect(got.status).toBe("scheduled");
    expect(got.variants[0].status).toBe("scheduled_remote");
    expect(links()).toHaveLength(1);
    mock.assertDone();
  });

  it("not publicly hosted: publish now uploads the file in chunks and mints no link", async () => {
    ctx.config.internet.enabled = false;
    const v = await uploadVideo(2500);
    const p = await draft([{ type: "video", mediaId: v.mediaId }]);
    expect(p.variants[0].validation).toEqual([]);
    const calls = mockChunked(2500);
    on(mock, G, "GET", `${V}/VID9`, 200, { permalink_url: "/PAGE1/videos/VID9/" });
    const r = await inject("POST", `/v1/posts/${p.id}/approve`, { publish: "now" });
    expect(r.statusCode).toBe(200);
    expect(r.json().status).toBe("published");
    expect(calls[0].body).toEqual({ upload_phase: "start", file_size: "2500" });
    expect(calls.at(-1).body).toMatchObject({
      upload_phase: "finish",
      upload_session_id: "S1",
      description: "Watch this",
    });
    expect(links()).toEqual([]);
    const got = (await inject("GET", `/v1/posts/${p.id}`)).json().variants[0];
    expect(got.publication.external_post_id).toBe("VID9");
  });

  it("not publicly hosted: a scheduled video is queued for the local runner (no native schedule) and then uploaded", async () => {
    ctx.config.internet.enabled = false;
    const v = await uploadVideo(2500);
    const p = await draft([{ type: "video", mediaId: v.mediaId }]);
    const at = new Date(clock.getTime() + 2 * DAY);
    await inject("POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    const r = await inject("POST", `/v1/posts/${p.id}/schedule`, { at: at.toISOString() });
    expect(r.statusCode).toBe(200);
    expect(r.json().results[0].mode).toBe("local");
    const calls = mockChunked(2500);
    on(mock, G, "GET", `${V}/VID9`, 200, { permalink_url: "/PAGE1/videos/VID9/" });
    const runner = createJobRunner({
      db: ctx.db,
      handlers: svc.jobHandlers,
      now: () => clock,
      logger: { info() {}, error() {} },
    });
    clock = new Date(at.getTime() + 1000);
    expect((await runner.runOnce()).ran).toBe(1);
    expect(listJobs(ctx.db).find((j) => j.type === "publish").state).toBe("done");
    expect(calls[0].body.upload_phase).toBe("start");
    expect((await inject("GET", `/v1/posts/${p.id}`)).json().status).toBe("published");
  });

  it("prepareFacebook links stored videos only, keeps the local path, and leaves everything else alone", async () => {
    const v = await uploadVideo(100);
    const items = [
      { type: "video", mediaId: v.mediaId, path: "/data/clip.mp4" },
      { type: "video", url: "https://cdn.example/b.mp4" },
      { type: "image", mediaId: "whatever" },
    ];
    const out = svc.publicMedia.prepareFacebook(items, { variantId: 7 });
    expect(out.media[0].url).toMatch(/^https:\/\/social\.example\.com\/m\//);
    expect(out.media[0].path).toBe("/data/clip.mp4");
    expect(out.media[1]).toEqual(items[1]);
    expect(out.media[2]).toEqual(items[2]);
    expect(out.linkIds).toHaveLength(1);
    expect(links()[0]).toMatchObject({ purpose: "facebook.publish", variant_id: 7 });
    ctx.config.internet.enabled = false;
    const off = svc.publicMedia.prepareFacebook(items);
    expect(off.media).toEqual(items);
    expect(off.linkIds).toEqual([]);
  });

  it("an external public URL needs no link and no hosting", async () => {
    ctx.config.internet.enabled = false;
    const url = "https://cdn.example/clip.mp4";
    const p = await draft([{ type: "video", url }]);
    expect(p.variants[0].validation).toEqual([]);
    const create = on(mock, G, "POST", `${V}/PAGE1/videos`, 200, { id: "VID1" });
    mockVideoReads();
    const r = await inject("POST", `/v1/posts/${p.id}/approve`, { publish: "now" });
    expect(r.json().status).toBe("published");
    expect(create[0].body.file_url).toBe(url);
    expect(links()).toEqual([]);
  });

  it("a failed upload keeps Meta's explanation in the variant's last_error", async () => {
    ctx.config.internet.enabled = false;
    const url = "https://cdn.example/clip.mp4";
    const p = await draft([{ type: "video", url }]);
    on(mock, G, "POST", `${V}/PAGE1/videos`, 400, {
      error: { message: "Unable to fetch video file from URL.", code: 389, fbtrace_id: "TR1" },
    });
    await inject("POST", `/v1/posts/${p.id}/approve`, { publish: "now" });
    const got = (await inject("GET", `/v1/posts/${p.id}`)).json().variants[0];
    expect(got.status).toBe("failed");
    expect(got.lastError).toContain("Unable to fetch video file from URL.");
    expect(got.lastError).toContain("389");
    expect(got.lastError.length).toBeLessThanOrEqual(1000);
  });
});

// Drafts saved before Facebook video posting kept the old validation result in
// post_variants.validation. The editor's Approve only saves when something changed, so approving
// such a draft unchanged used to fail with "Fix validation errors first: facebook: ...".
describe("facebook video drafts saved before video posting", () => {
  const OLD = "Facebook video posts are not supported in this version (Video API).";
  const storeOldValidation = (postId, errors = [OLD]) =>
    ctx.db
      .prepare("UPDATE post_variants SET validation = ? WHERE post_id = ?")
      .run(JSON.stringify(errors), postId);

  it("re-checks the saved validation on read, so the stale 'not supported' error is gone", async () => {
    const v = await uploadVideo(100);
    const p = await draft([{ type: "video", mediaId: v.mediaId }]);
    storeOldValidation(p.id);
    const got = (await inject("GET", `/v1/posts/${p.id}`)).json();
    expect(got.variants[0].validation).toEqual([]);
    const list = (await inject("GET", "/v1/posts")).json();
    const rows = Array.isArray(list) ? list : (list.posts ?? list.items ?? []);
    const mine = rows.find((x) => x.id === p.id);
    if (mine) expect(mine.variants[0].validation).toEqual([]);
  });

  it("approves and publishes such a draft without saving it again", async () => {
    const url = "https://cdn.example/clip.mp4";
    const p = await draft([{ type: "video", url }]);
    storeOldValidation(p.id);
    on(mock, G, "POST", `${V}/PAGE1/videos`, 200, { id: "VID1" });
    mockVideoReads("VID1");
    const r = await inject("POST", `/v1/posts/${p.id}/approve`, { publish: "now" });
    expect(r.statusCode).toBe(200);
    const got = (await inject("GET", `/v1/posts/${p.id}`)).json();
    expect(got.status).toBe("published");
  });

  it("still reports real Facebook validation errors on read and blocks approval", async () => {
    const v = await uploadVideo(100);
    const p = await draft([
      { type: "video", mediaId: v.mediaId },
      { type: "image", url: "https://cdn.example/a.jpg" },
    ]);
    storeOldValidation(p.id, []); // saved result says fine; the live check must still object
    const got = (await inject("GET", `/v1/posts/${p.id}`)).json();
    expect(got.variants[0].validation.join(" ")).toContain("can't also carry photos");
    const r = await inject("POST", `/v1/posts/${p.id}/approve`, { publish: "now" });
    expect(r.statusCode).toBe(400);
    expect(r.json().error?.message ?? r.json().message ?? "").toContain(
      "Fix validation errors first",
    );
  });
});
