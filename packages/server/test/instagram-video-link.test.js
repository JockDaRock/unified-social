import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import jpeg from "jpeg-js";
import { openContext } from "@unified-social/core";
import { buildServer, createServices } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";
import { buildMp4 } from "../../../test-support/mp4.js";

const PUB = "https://social.example.com";
const host = "127.0.0.1:4777";
const G = "https://graph.facebook.com";
const RU = "https://rupload.facebook.com";
const DAY = 24 * 60 * 60_000;
let ctx, app, mock, svc, owner, clock, ids;

const jpegBytes = () =>
  jpeg.encode({ data: Buffer.alloc(64 * 64 * 4, 200), width: 64, height: 64 }, 80).data;

function seedAccount(platform, externalId, handle, token, extra = {}) {
  const appRow = svc.apps.row(platform === "x" ? "x" : "facebook");
  return Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, refresh_token_ref, token_expires_at, developer_app_id, meta, status, connector) VALUES (?,?,?,?,?,?,?,?,?, 'connected', ?)",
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
        extra.connector ?? null,
      ).lastInsertRowid,
  );
}

async function setup({ loginForBusiness = false } = {}) {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-igvideo-")) });
  ctx.config.internet = { enabled: true, publicUrl: PUB, trustedProxies: ["127.0.0.1"] };
  mock = createMockHttp();
  clock = new Date("2026-11-20T18:00:00.000Z");
  svc = createServices({
    ctx,
    port: 4777,
    fetch: mock.fetch,
    now: () => clock,
    sleep: async () => {},
  });
  app = await buildServer({ ctx, services: svc });
  owner = { host, authorization: "Bearer " + ctx.config.apiToken };
  svc.apps.putApp("meta", {
    clientId: "1234567",
    clientSecret: "APPSECRET",
    ...(loginForBusiness ? { extra: { configId: "999" } } : {}),
  });
  svc.apps.putApp("x", { clientId: "Q2xpZW50SUQxMjM0NTY", extra: { clientType: "public" } });
  ids = {
    ig: seedAccount("instagram", "IG1", "alexbrand", "PAGETOKEN", { meta: { pageId: "PAGE1" } }),
    x: seedAccount("x", "42", "alex", "XAT", {
      refreshToken: "XRT",
      expiresAt: new Date(Date.now() + 365 * DAY).toISOString(),
    }),
  };
}
afterEach(async () => {
  await app?.close();
  await mock?.close();
  ctx?.db.close();
  app = mock = ctx = null;
});

const inject = (method, url, payload) => app.inject({ method, url, headers: owner, payload });

async function uploadVideo() {
  const r = await app.inject({
    method: "POST",
    url: "/v1/media/upload?name=reel.mp4",
    headers: { ...owner, "content-type": "video/mp4" },
    payload: buildMp4({ width: 1080, height: 1920, durationMs: 20_000 }),
  });
  expect([200, 201]).toContain(r.statusCode);
  return r.json();
}
async function reelPost() {
  const m = await uploadVideo();
  const r = await inject("POST", "/v1/posts", {
    content: "Reel",
    variants: [{ accountId: ids.ig, media: [{ type: "video", mediaId: m.mediaId }] }],
  });
  expect(r.statusCode).toBe(201);
  return r.json();
}
const publishNow = (id) => inject("POST", "/v1/posts/" + id + "/approve", { publish: "now" });
const audits = (action) =>
  ctx.db
    .prepare("SELECT * FROM audit_events WHERE action = ? ORDER BY id")
    .all(action)
    .map((e) => ({ ...e, detail: JSON.parse(e.detail ?? "null") }));

function mockContainers(n, { limitTimes = n } = {}) {
  on(
    mock,
    G,
    "GET",
    "/v26.0/IG1/content_publishing_limit",
    200,
    {
      data: [{ quota_usage: 0, config: { quota_total: 100 } }],
    },
    { times: limitTimes },
  );
  let i = 0;
  const create = on(mock, G, "POST", "/v26.0/IG1/media", 200, () => ({ id: "C" + ++i }), {
    times: n,
  });
  return create;
}
function mockFinish(container) {
  on(mock, G, "GET", "/v26.0/" + container, 200, { status_code: "FINISHED" });
  on(mock, G, "POST", "/v26.0/IG1/media_publish", 200, { id: "IGM" });
  on(mock, G, "GET", "/v26.0/IGM", 200, { permalink: "https://www.instagram.com/reel/z/" });
}

describe("Instagram video on plain Facebook Login", () => {
  beforeEach(() => setup());

  it("goes by public link (no resumable upload, which Meta rejects for this login)", async () => {
    const post = await reelPost();
    const create = mockContainers(1);
    mockFinish("C1");
    const r = await publishNow(post.id);
    expect(r.statusCode).toBe(200);
    expect(r.json().status).toBe("published");
    expect(create[0].body.media_type).toBe("REELS");
    expect(create[0].body.upload_type).toBeUndefined();
    expect(create[0].body.video_url).toMatch(/^https:\/\/social\.example\.com\/m\/[a-f0-9]{32}\./);
    mock.assertDone();
  });

  it("without public hosting it still tries the resumable upload", async () => {
    ctx.config.internet.enabled = false;
    const post = await reelPost();
    const create = mockContainers(1);
    on(mock, RU, "POST", "/ig-api-upload/v26.0/C1", 200, { success: true });
    mockFinish("C1");
    expect((await publishNow(post.id)).json().status).toBe("published");
    expect(create[0].body.upload_type).toBe("resumable");
    mock.assertDone();
  });
});

describe("Instagram resumable upload rejected (4xx)", () => {
  beforeEach(() => setup({ loginForBusiness: true }));

  it("falls back to a public link once, and audits it with Meta's reason", async () => {
    const post = await reelPost();
    const create = mockContainers(2);
    on(mock, RU, "POST", "/ig-api-upload/v26.0/C1", 400, {
      debug_info: { retriable: false, type: "ProcessingFailedError", message: "Unsupported app" },
    });
    mockFinish("C2");
    const r = await publishNow(post.id);
    expect(r.json().status).toBe("published");
    expect(create[0].body.upload_type).toBe("resumable");
    expect(create[1].body.upload_type).toBeUndefined();
    expect(create[1].body.video_url).toMatch(/^https:\/\/social\.example\.com\/m\//);
    const fb = audits("post.publish_fallback_link");
    expect(fb).toHaveLength(1);
    expect(fb[0].detail.responseBody).toContain("Unsupported app");
    // The failed upload call itself carries the body in the audit log.
    const call = audits("external.instagram.ig.rupload")[0].detail;
    expect(call.status).toBe(400);
    expect(call.responseBody).toContain("ProcessingFailedError");
    mock.assertDone();
  });

  it("does not fall back on a 5xx, and keeps Meta's explanation in last_error and the audit", async () => {
    const post = await reelPost();
    mockContainers(1);
    on(mock, RU, "POST", "/ig-api-upload/v26.0/C1", 500, {
      error: { message: "Service temporarily unavailable", access_token: "EAAB" + "x".repeat(40) },
    });
    const r = await publishNow(post.id);
    expect(r.json().status).toBe("failed");
    const v = ctx.db.prepare("SELECT status, last_error FROM post_variants").get();
    expect(v.status).toBe("failed");
    expect(v.last_error).toContain("instagram ig.rupload failed with HTTP 500");
    expect(v.last_error).toContain("Service temporarily unavailable");
    const failed = audits("post.publish_failed")[0].detail;
    expect(failed.status).toBe(500);
    expect(failed.responseBody).toContain("Service temporarily unavailable");
    const everything = JSON.stringify([v, failed, audits("external.instagram.ig.rupload")]);
    expect(everything).not.toMatch(/EAAB|PAGETOKEN/);
    expect(audits("post.publish_fallback_link")).toHaveLength(0);
    mock.assertDone();
  });

  it("with no public hosting the original 4xx stands (no fallback possible)", async () => {
    ctx.config.internet.enabled = false;
    const post = await reelPost();
    mockContainers(1);
    on(mock, RU, "POST", "/ig-api-upload/v26.0/C1", 400, { error: { message: "Bad upload" } });
    const r = await publishNow(post.id);
    expect(r.json().status).toBe("failed");
    expect(ctx.db.prepare("SELECT last_error FROM post_variants").get().last_error).toContain(
      "Bad upload",
    );
    mock.assertDone();
  });

  it('media.publicLinks.instagramVideo = "link" skips the resumable upload entirely', async () => {
    ctx.config.media.publicLinks = { instagramVideo: "link" };
    const post = await reelPost();
    const create = mockContainers(1);
    mockFinish("C1");
    expect((await publishNow(post.id)).json().status).toBe("published");
    expect(create[0].body.video_url).toMatch(/^https:\/\/social\.example\.com\/m\//);
    mock.assertDone();
  });
});

describe("a post that already published somewhere", () => {
  beforeEach(() => setup());

  async function halfPublishedPost() {
    const jpg = await app.inject({
      method: "POST",
      url: "/v1/media",
      headers: owner,
      payload: {
        dataBase64: jpegBytes().toString("base64"),
        mimeType: "image/jpeg",
        name: "a.jpg",
      },
    });
    const media = jpg.json();
    const r = await inject("POST", "/v1/posts", {
      content: "Hello",
      variants: [
        { accountId: ids.x, text: "Hello on X" },
        { accountId: ids.ig, media: [{ type: "image", mediaId: media.mediaId }] },
      ],
    });
    expect(r.statusCode).toBe(201);
    const post = r.json();
    const xv = post.variants.find((v) => v.platform === "x");
    // X went out; Instagram failed (the post is "failed", like post 220).
    ctx.db
      .prepare(
        "INSERT INTO publications (variant_id, external_post_id, url, published_at, scheduled_remote) VALUES (?, '111', 'https://x.com/alex/status/111', ?, 0)",
      )
      .run(xv.id, clock.toISOString());
    ctx.db.prepare("UPDATE post_variants SET status = 'published' WHERE id = ?").run(xv.id);
    ctx.db.prepare("UPDATE post_variants SET status = 'failed' WHERE id != ?").run(xv.id);
    ctx.db.prepare("UPDATE posts SET status = 'failed' WHERE id = ?").run(post.id);
    return { post, xv, media };
  }

  it("editing the draft keeps the published variant and its publication record", async () => {
    const { post, xv, media } = await halfPublishedPost();
    const r = await inject("PATCH", "/v1/posts/" + post.id, {
      content: "Hello again",
      variants: [
        { accountId: ids.x, text: "Hello again on X" },
        { accountId: ids.ig, media: [{ type: "image", mediaId: media.mediaId }] },
      ],
    });
    expect(r.statusCode).toBe(200);
    const edited = r.json();
    const keptX = edited.variants.find((v) => v.platform === "x");
    expect(keptX.id).toBe(xv.id);
    expect(keptX.status).toBe("published");
    expect(keptX.text).toBe("Hello on X"); // published history is not rewritten
    expect(keptX.publication.url).toBe("https://x.com/alex/status/111");
    expect(edited.variants).toHaveLength(2);
    expect(ctx.db.prepare("SELECT COUNT(*) n FROM publications").get().n).toBe(1);
    // Dropping the published account from the edit still keeps it.
    const r2 = await inject("PATCH", "/v1/posts/" + post.id, {
      variants: [{ accountId: ids.ig, media: [{ type: "image", mediaId: media.mediaId }] }],
    });
    expect(
      r2
        .json()
        .variants.map((v) => v.platform)
        .sort(),
    ).toEqual(["instagram", "x"]);
  });

  it("publish now after the edit publishes only Instagram: X is not posted twice", async () => {
    const { post, media } = await halfPublishedPost();
    await inject("PATCH", "/v1/posts/" + post.id, {
      content: "Hello again",
      variants: [
        { accountId: ids.x, text: "Hello again on X" },
        { accountId: ids.ig, media: [{ type: "image", mediaId: media.mediaId }] },
      ],
    });
    const create = mockContainers(1);
    mockFinish("C1");
    const r = await publishNow(post.id);
    expect(r.statusCode).toBe(200);
    expect(r.json().status).toBe("published");
    expect(create).toHaveLength(1);
    expect(audits("post.published").map((e) => e.detail.platform)).toEqual(["instagram"]);
    expect(ctx.db.prepare("SELECT COUNT(*) n FROM publications").get().n).toBe(2);
    mock.assertDone(); // no X call was mocked: any X post would have failed the test
  });

  it("refuses to publish a variant that already has a publication, whatever its status says", async () => {
    const { xv } = await halfPublishedPost();
    ctx.db.prepare("UPDATE post_variants SET status = 'pending' WHERE id = ?").run(xv.id);
    ctx.db
      .prepare(
        "UPDATE posts SET status = 'publishing' WHERE id = (SELECT post_id FROM post_variants WHERE id = ?)",
      )
      .run(xv.id);
    ctx.db
      .prepare(
        "INSERT INTO approvals (subject_type, subject_id, requested_by, decision, decided_at) SELECT 'post', post_id, 'user', 'approved', ? FROM post_variants WHERE id = ?",
      )
      .run(clock.toISOString(), xv.id);
    await expect(svc.posts.publishVariant(xv.id)).rejects.toMatchObject({
      statusCode: 409,
      permanent: true,
    });
    expect(ctx.db.prepare("SELECT COUNT(*) n FROM publications").get().n).toBe(1);
    // Nothing was called on X (the mock would have rejected an unmocked request).
    expect(audits("post.published")).toHaveLength(0);
  });

  it("a natively scheduled (not yet published) Facebook variant is not treated as published", async () => {
    const { post, xv } = await halfPublishedPost();
    ctx.db
      .prepare(
        "UPDATE publications SET scheduled_remote = 1, published_at = NULL WHERE variant_id = ?",
      )
      .run(xv.id);
    ctx.db.prepare("UPDATE post_variants SET status = 'cancelled' WHERE id = ?").run(xv.id);
    const r = await inject("PATCH", "/v1/posts/" + post.id, {
      variants: [{ accountId: ids.x, text: "Fresh" }],
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().variants.map((v) => v.text)).toEqual(["Fresh"]);
  });
});
