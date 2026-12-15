import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { PNG } from "pngjs";
import jpeg from "jpeg-js";
import { openContext } from "@unified-social/core";
import { createJobRunner, listJobs } from "@unified-social/jobs";
import { buildServer, createServices } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const PUB = "https://social.example.com";
const host = "127.0.0.1:4777";
const G = "https://graph.facebook.com";
const A = "https://api.x.com";
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
let ctx, app, inet, mock, svc, owner, agent, clock, ids;

const jpegBytes = (w = 64, h = 64) =>
  jpeg.encode({ data: Buffer.alloc(w * h * 4, 200), width: w, height: h }, 80).data;
function pngBytes(w = 40, h = 40) {
  const p = new PNG({ width: w, height: h });
  p.data.fill(0); // fully transparent black -> white after flattening
  return PNG.sync.write(p);
}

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

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-pubmedia-")) });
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
  inet = await buildServer({ ctx, services: svc, internet: ctx.config.internet });
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
  svc.apps.putApp("meta", { clientId: "1234567", clientSecret: "APPSECRET" });
  svc.apps.putApp("x", { clientId: "Q2xpZW50SUQxMjM0NTY", extra: { clientType: "public" } });
  ids = {
    ig: seedAccount("instagram", "IG1", "alexbrand", "PAGETOKEN", { meta: { pageId: "PAGE1" } }),
    x: seedAccount("x", "42", "alex", "XAT", {
      refreshToken: "XRT",
      expiresAt: new Date(Date.now() + 365 * DAY).toISOString(),
    }),
  };
});
afterEach(async () => {
  await inet.close();
  await app.close();
  await mock.close();
  ctx.db.close();
});

const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });
const viaTunnel = {
  host: "social.example.com",
  "x-forwarded-proto": "https",
  "x-forwarded-for": "157.240.1.1",
};
const pubGet = (url, headers = {}, method = "GET") =>
  inet.inject({ method, url, headers: { ...viaTunnel, ...headers }, remoteAddress: "127.0.0.1" });
const pathOf = (url) => new URL(url).pathname;
const links = () => ctx.db.prepare("SELECT * FROM public_media_links ORDER BY created_at").all();

async function upload(bytes, mimeType, who = owner) {
  const r = await inject(who, "POST", "/v1/media", {
    dataBase64: Buffer.from(bytes).toString("base64"),
    mimeType,
    name: `pic${mimeType === "image/png" ? ".png" : ".jpg"}`,
  });
  expect(r.statusCode).toBe(200);
  return r.json();
}

function mockIgPublish({ onCreate } = {}) {
  on(mock, G, "GET", "/v26.0/IG1/content_publishing_limit", 200, {
    data: [{ quota_usage: 0, config: { quota_total: 100 } }],
  });
  const create = on(mock, G, "POST", "/v26.0/IG1/media", 200, () => {
    onCreate?.(create);
    return { id: "CONT" };
  });
  on(mock, G, "GET", "/v26.0/CONT", 200, { status_code: "FINISHED" });
  on(mock, G, "POST", "/v26.0/IG1/media_publish", 200, { id: "IGM" });
  on(mock, G, "GET", "/v26.0/IGM", 200, { permalink: "https://www.instagram.com/p/z/" });
  return create;
}

describe("signed links: issue, verify, expire, revoke", () => {
  it("is unguessable, bound to one file, expires on time and can be revoked", async () => {
    const m = await upload(jpegBytes(), "image/jpeg");
    const l = svc.publicMedia.issue(m.mediaId, { purpose: "test" });
    expect(l.url).toMatch(
      /^https:\/\/social\.example\.com\/m\/[a-f0-9]{32}\.\d+\.[\w-]{43}\/image\.jpg$/,
    );
    expect(Date.parse(l.expiresAt) - clock.getTime()).toBe(360 * MIN);
    const token = pathOf(l.url).split("/")[2];
    expect(svc.publicMedia.resolve(token).status).toBe(200);
    // Tampering with the expiry or signature is "not found".
    const [id, exp, sig] = token.split(".");
    expect(svc.publicMedia.resolve(`${id}.${Number(exp) + 3600}.${sig}`).status).toBe(404);
    expect(svc.publicMedia.resolve(`${id}.${exp}.${"A".repeat(43)}`).status).toBe(404);
    expect(svc.publicMedia.resolve("../../etc/passwd").status).toBe(404);
    // Expiry.
    clock = new Date(clock.getTime() + 361 * MIN);
    expect(svc.publicMedia.resolve(token).status).toBe(410);
    // Revocation.
    const l2 = svc.publicMedia.issue(m.mediaId, { purpose: "test" });
    const t2 = pathOf(l2.url).split("/")[2];
    svc.publicMedia.revoke([l2.id]);
    expect(svc.publicMedia.resolve(t2).status).toBe(410);
  });

  it("TTL is configurable (clamped to 15 min .. 24 h)", async () => {
    const m = await upload(jpegBytes(), "image/jpeg");
    ctx.config.media.publicLinks = { ttlMinutes: 90 };
    expect(
      Date.parse(svc.publicMedia.issue(m.mediaId, { purpose: "t" }).expiresAt) - clock.getTime(),
    ).toBe(90 * MIN);
    ctx.config.media.publicLinks = { ttlMinutes: 99999 };
    expect(
      Date.parse(svc.publicMedia.issue(m.mediaId, { purpose: "t" }).expiresAt) - clock.getTime(),
    ).toBe(DAY);
  });

  it("refuses to mint when not publicly hosted, with an actionable reason", async () => {
    const m = await upload(jpegBytes(), "image/jpeg");
    ctx.config.internet.enabled = false;
    expect(() => svc.publicMedia.issue(m.mediaId, { purpose: "t" })).toThrow(
      /internet mode is off/,
    );
    const st = (await inject(owner, "GET", "/v1/media/public-links")).json();
    expect(st).toMatchObject({ available: false, reason: "internet mode is off", baseUrl: null });
    ctx.config.internet.enabled = true;
    const on2 = (await inject(owner, "GET", "/v1/media/public-links")).json();
    expect(on2).toMatchObject({ available: true, baseUrl: `${PUB}/m/`, ttlMinutes: 360 });
  });
});

describe("GET /m/... on the public listener", () => {
  it("serves exactly the linked file with type, length, HEAD and Range; no caching", async () => {
    const bytes = jpegBytes(120, 90);
    const m = await upload(bytes, "image/jpeg");
    const l = svc.publicMedia.issue(m.mediaId, { purpose: "test" });
    const r = await pubGet(pathOf(l.url));
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toBe("image/jpeg");
    expect(Number(r.headers["content-length"])).toBe(bytes.length);
    expect(r.headers["cache-control"]).toBe("private, no-store");
    expect(r.headers["accept-ranges"]).toBe("bytes");
    expect(Buffer.compare(r.rawPayload, Buffer.from(bytes))).toBe(0);
    const h = await pubGet(pathOf(l.url), {}, "HEAD");
    expect(h.statusCode).toBe(200);
    expect(Number(h.headers["content-length"])).toBe(bytes.length);
    expect(h.rawPayload.length).toBe(0);
    const part = await pubGet(pathOf(l.url), { range: "bytes=2-11" });
    expect(part.statusCode).toBe(206);
    expect(part.headers["content-range"]).toBe(`bytes 2-11/${bytes.length}`);
    expect(Buffer.compare(part.rawPayload, Buffer.from(bytes).subarray(2, 12))).toBe(0);
    const tail = await pubGet(pathOf(l.url), { range: "bytes=-4" });
    expect(tail.statusCode).toBe(206);
    expect(Buffer.compare(tail.rawPayload, Buffer.from(bytes).subarray(-4))).toBe(0);
    const bad = await pubGet(pathOf(l.url), { range: `bytes=${bytes.length + 5}-` });
    expect(bad.statusCode).toBe(416);
    expect(bad.headers["content-range"]).toBe(`bytes */${bytes.length}`);
    // Access is logged.
    expect(links()[0].access_count).toBeGreaterThan(0);
    expect(links()[0].last_access_ip).toBe("157.240.1.1");
  });

  it("404s tampered tokens, traversal, bare prefixes and other media; 410 after expiry", async () => {
    const a = await upload(jpegBytes(), "image/jpeg");
    await upload(jpegBytes(30, 30), "image/jpeg");
    const l = svc.publicMedia.issue(a.mediaId, { purpose: "test" });
    const token = pathOf(l.url).split("/")[2];
    const [id, exp, sig] = token.split(".");
    const tamperedSig = `${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`;
    const tamperedToken = `${id}.${exp}.${tamperedSig}`;
    for (const u of [
      "/m/",
      "/m/x",
      `/m/${token}`,
      `/m/${token}/a/b`,
      `/m/${token}/..%2F..%2Fconfig.json`,
      "/m/../v1/posts",
      `/m/${tamperedToken}/image.jpg`,
      `/m/${a.mediaId}/image.jpg`,
      "/m/%2e%2e/%2e%2e/etc/passwd",
    ]) {
      const r = await pubGet(u);
      expect([404, 401], u).toContain(r.statusCode);
      expect(r.headers["content-type"] ?? "", u).not.toMatch(/image|html/);
    }
    clock = new Date(clock.getTime() + 7 * 60 * MIN);
    expect((await pubGet(pathOf(l.url))).statusCode).toBe(410);
  });

  it("is internet-listener only; the API stays authenticated", async () => {
    const m = await upload(jpegBytes(), "image/jpeg");
    const l = svc.publicMedia.issue(m.mediaId, { purpose: "test" });
    // The PC's loopback listener doesn't serve links.
    const local = await app.inject({ url: pathOf(l.url), headers: { host } });
    expect(local.statusCode).toBe(404);
    // Wrong host / plain http are refused by the internet checks before the route runs.
    expect((await pubGet(pathOf(l.url), { host: "evil.example" })).statusCode).toBe(403);
    expect((await pubGet(pathOf(l.url), { "x-forwarded-proto": "http" })).statusCode).toBe(403);
    // Nothing else became public: media content and status still need auth.
    expect((await pubGet(`/v1/media/${m.mediaId}/content`)).statusCode).toBe(401);
    expect((await pubGet("/v1/media/public-links")).statusCode).toBe(401);
    expect((await pubGet("/v1/media")).statusCode).toBe(401);
  });

  it("rate-limits per address", async () => {
    ctx.config.media.publicLinks = { rateLimitPerMinute: 10 };
    const m = await upload(jpegBytes(), "image/jpeg");
    const l = svc.publicMedia.issue(m.mediaId, { purpose: "test" });
    const codes = [];
    for (let i = 0; i < 12; i++) codes.push((await pubGet(pathOf(l.url), {}, "HEAD")).statusCode);
    expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true);
    expect(codes.at(-1)).toBe(429);
    clock = new Date(clock.getTime() + MIN);
    expect((await pubGet(pathOf(l.url), {}, "HEAD")).statusCode).toBe(200);
  });
});

describe("Instagram publishing uses public links minted at publish time", () => {
  it("a post scheduled 3 weeks ahead gets its link only when the job runs (agent-uploaded media, multi-platform)", async () => {
    // Media attached by an agent (MCP upload_media -> POST /v1/media), draft created by the agent.
    const m = await upload(jpegBytes(), "image/jpeg", agent);
    const draft = await inject(agent, "POST", "/v1/posts", {
      content: "Launch",
      variants: [
        { accountId: ids.ig, media: [{ type: "image", mediaId: m.mediaId }] },
        { accountId: ids.x },
      ],
    });
    expect(draft.statusCode).toBe(201);
    const p = draft.json();
    expect(p.variants[0].validation).toEqual([]);
    const at = new Date(clock.getTime() + 21 * DAY);
    await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    const s = await inject(owner, "POST", `/v1/posts/${p.id}/schedule`, { at: at.toISOString() });
    expect(s.statusCode).toBe(200);
    // Nothing is minted at draft, approve or schedule time.
    expect(links()).toEqual([]);
    expect(JSON.stringify((await inject(owner, "GET", `/v1/posts/${p.id}`)).json())).not.toContain(
      "/m/",
    );

    const runner = createJobRunner({
      db: ctx.db,
      handlers: svc.jobHandlers,
      now: () => clock,
      logger: { info() {}, error() {} },
    });
    let seenDuringCreate = null;
    const create = mockIgPublish({
      onCreate: () => {
        // Instagram fetches the image while the container is created: the link works then.
        const url = create._body ? new URLSearchParams(create._body).get("image_url") : null;
        seenDuringCreate = url && svc.publicMedia.resolve(pathOf(url).split("/")[2]).status;
      },
    });
    on(mock, A, "POST", "/2/tweets", 201, { data: { id: "1002" } });
    clock = new Date(at.getTime() + 1000);
    expect((await runner.runOnce()).ran).toBe(2);
    const imageUrl = create[0].body.image_url;
    expect(imageUrl.startsWith(`${PUB}/m/`)).toBe(true);
    expect(seenDuringCreate).toBe(200);
    const [row] = links();
    expect(row.created_at).toBe(clock.toISOString());
    // TTL counted from publish time (3 weeks after the post was created), not creation.
    expect(Date.parse(row.expires_at) - clock.getTime()).toBe(360 * MIN);
    expect(row.variant_id).toBe(p.variants[0].id);
    // Published -> revoked at once.
    expect(row.revoked_at).toBe(clock.toISOString());
    expect((await pubGet(pathOf(imageUrl))).statusCode).toBe(410);
    const post = (await inject(owner, "GET", `/v1/posts/${p.id}`)).json();
    expect(post.status).toBe("published");
    mock.assertDone();
  });

  it("a retried job mints a fresh link; the failed attempt's link only survives the grace period", async () => {
    const m = await upload(jpegBytes(), "image/jpeg");
    const p = (
      await inject(owner, "POST", "/v1/posts", {
        content: "Retry me",
        variants: [{ accountId: ids.ig, media: [{ type: "image", mediaId: m.mediaId }] }],
      })
    ).json();
    const at = new Date(clock.getTime() + 2 * DAY);
    await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    await inject(owner, "POST", `/v1/posts/${p.id}/schedule`, { at: at.toISOString() });
    const runner = createJobRunner({
      db: ctx.db,
      handlers: svc.jobHandlers,
      now: () => clock,
      logger: { info() {}, error() {} },
    });
    // Attempt 1: the container never finishes (5 polls) -> retryable server error.
    on(mock, G, "GET", "/v26.0/IG1/content_publishing_limit", 200, {
      data: [{ quota_usage: 0, config: { quota_total: 100 } }],
    });
    const first = on(mock, G, "POST", "/v26.0/IG1/media", 200, { id: "SLOW" });
    on(mock, G, "GET", "/v26.0/SLOW", 200, { status_code: "IN_PROGRESS" }, { times: 5 });
    clock = new Date(at.getTime() + 1000);
    await runner.runOnce();
    const job = listJobs(ctx.db).find((j) => j.type === "publish");
    expect(job.state).toBe("queued");
    const [l1] = links();
    expect(l1.revoked_at).toBeNull();
    expect(Date.parse(l1.expires_at) - clock.getTime()).toBe(15 * MIN); // grace period
    // Attempt 2, hours later (delayed past the first link's lifetime): a new link from now.
    clock = new Date(Math.max(Date.parse(job.run_at), clock.getTime()) + 8 * 60 * MIN);
    const second = mockIgPublish();
    expect((await runner.runOnce()).ran).toBe(1);
    const all = links();
    expect(all).toHaveLength(2);
    expect(all[1].id).not.toBe(all[0].id);
    expect(all[1].created_at).toBe(clock.toISOString());
    expect(second[0].body.image_url).not.toBe(first[0].body.image_url);
    expect((await pubGet(pathOf(first[0].body.image_url))).statusCode).toBe(410);
    expect((await inject(owner, "GET", `/v1/posts/${p.id}`)).json().status).toBe("published");
  });

  it("PNG uploads are converted to JPEG for Instagram", async () => {
    const m = await upload(pngBytes(), "image/png");
    const p = (
      await inject(owner, "POST", "/v1/posts", {
        content: "png",
        variants: [{ accountId: ids.ig, media: [{ type: "image", mediaId: m.mediaId }] }],
      })
    ).json();
    expect(p.variants[0].validation).toEqual([]);
    let served = null;
    const create = mockIgPublish({
      onCreate: () => {
        const url = new URLSearchParams(create._body).get("image_url");
        const r = svc.publicMedia.resolve(pathOf(url).split("/")[2]);
        served = { mime: r.mime, head: fs.readFileSync(r.file).subarray(0, 3) };
      },
    });
    const r = await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "now" });
    expect(r.json().status).toBe("published");
    expect(create[0].body.image_url).toMatch(/\/image\.jpg$/);
    expect(served.mime).toBe("image/jpeg");
    expect([...served.head]).toEqual([0xff, 0xd8, 0xff]);
  });

  it("not publicly hosted: clear validation error (live), and a clear permanent publish failure", async () => {
    const m = await upload(jpegBytes(), "image/jpeg");
    ctx.config.internet.enabled = false;
    const p = (
      await inject(owner, "POST", "/v1/posts", {
        content: "local only",
        variants: [{ accountId: ids.ig, media: [{ type: "image", mediaId: m.mediaId }] }],
      })
    ).json();
    expect(p.variants[0].validation.join(" ")).toContain("isn't publicly hosted");
    const ap = await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    expect(ap.statusCode).toBe(400);
    expect(ap.json().message).toContain("internet mode");
    // Turning internet mode on clears it without re-saving the draft.
    ctx.config.internet.enabled = true;
    expect((await inject(owner, "GET", `/v1/posts/${p.id}`)).json().variants[0].validation).toEqual(
      [],
    );
    const at = new Date(clock.getTime() + DAY);
    await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    await inject(owner, "POST", `/v1/posts/${p.id}/schedule`, { at: at.toISOString() });
    // ...and off again before the scheduled time: the job fails with the actionable message.
    ctx.config.internet.enabled = false;
    const runner = createJobRunner({
      db: ctx.db,
      handlers: svc.jobHandlers,
      now: () => clock,
      logger: { info() {}, error() {} },
    });
    on(mock, G, "GET", "/v26.0/IG1/content_publishing_limit", 200, {
      data: [{ quota_usage: 0, config: { quota_total: 100 } }],
    });
    clock = new Date(at.getTime() + 1000);
    await runner.runOnce();
    const job = listJobs(ctx.db).find((j) => j.type === "publish");
    expect(job.state).toBe("failed");
    const post = (await inject(owner, "GET", `/v1/posts/${p.id}`)).json();
    expect(post.variants[0].lastError).toContain("isn't publicly hosted");
    expect(links()).toEqual([]);
  });

  it("your own public URLs still work without internet mode: validate, approve, publish now and scheduled", async () => {
    ctx.config.internet.enabled = false;
    const own = "https://cdn.example/launch.jpg";
    const mk = async () =>
      (
        await inject(owner, "POST", "/v1/posts", {
          content: "own url",
          variants: [{ accountId: ids.ig, media: [{ type: "image", url: own }] }],
        })
      ).json();
    // Publish now.
    const p = await mk();
    expect(p.variants[0].validation).toEqual([]);
    const create = mockIgPublish();
    const r = await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "now" });
    expect(r.statusCode).toBe(200);
    expect(r.json().status).toBe("published");
    expect(create[0].body.image_url).toBe(own);
    // Scheduled weeks ahead, run by the job runner.
    const q = await mk();
    const at = new Date(clock.getTime() + 14 * DAY);
    await inject(owner, "POST", `/v1/posts/${q.id}/approve`, { publish: "hold" });
    expect(
      (await inject(owner, "POST", `/v1/posts/${q.id}/schedule`, { at: at.toISOString() }))
        .statusCode,
    ).toBe(200);
    const runner = createJobRunner({
      db: ctx.db,
      handlers: svc.jobHandlers,
      now: () => clock,
      logger: { info() {}, error() {} },
    });
    const create2 = mockIgPublish();
    clock = new Date(at.getTime() + 1000);
    expect((await runner.runOnce()).ran).toBe(1);
    expect(create2[0].body.image_url).toBe(own);
    expect((await inject(owner, "GET", `/v1/posts/${q.id}`)).json().status).toBe("published");
    // No public links were ever needed.
    expect(links()).toEqual([]);
    mock.assertDone();
  });

  it("the not-public message names both options in validation, approval and job failures", async () => {
    ctx.config.internet.enabled = false;
    const m = await upload(jpegBytes(), "image/jpeg");
    const p = (
      await inject(owner, "POST", "/v1/posts", {
        content: "upload",
        variants: [{ accountId: ids.ig, media: [{ type: "image", mediaId: m.mediaId }] }],
      })
    ).json();
    const v = p.variants[0].validation.join(" ");
    expect(v).toContain("turn on internet mode");
    expect(v).toContain("put its public https URL on the post");
    const ap = (
      await inject(owner, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" })
    ).json();
    expect(ap.message).toContain("put its public https URL on the post");
    expect(() => svc.publicMedia.issue(m.mediaId, { purpose: "t" })).toThrow(
      /internet mode is off.*\(2\) upload the file somewhere public yourself/,
    );
  });

  it("plain Facebook Login videos use a link; Login for Business keeps the resumable upload; Instagram Login uses a link", async () => {
    const vid = (await upload(jpegBytes(), "image/jpeg")).mediaId; // any stored file stands in
    const item = () => [{ type: "video", mediaId: vid, path: "/x/v.mp4" }];
    // Plain Facebook Login: the resumable upload is not allowed there, so a video goes by link.
    const plain = svc.publicMedia.prepareInstagram(item(), { connector: "meta" });
    expect(plain.media[0].url.startsWith(PUB + "/m/")).toBe(true);
    expect(plain.media[0].path).toBeUndefined();
    expect(plain.linkIds).toHaveLength(1);
    // Facebook Login for Business keeps the resumable upload by default...
    const biz = svc.publicMedia.prepareInstagram(item(), {
      connector: "meta",
      loginForBusiness: true,
    });
    expect(biz.media[0].url).toBeUndefined();
    expect(biz.linkIds).toEqual([]);
    // ...unless links are forced in settings or by the publisher's fallback.
    expect(
      svc.publicMedia.prepareInstagram(item(), {
        connector: "meta",
        loginForBusiness: true,
        forceLink: true,
      }).media[0].url,
    ).toBeTruthy();
    ctx.config.media.publicLinks = { instagramVideo: "link" };
    expect(
      svc.publicMedia.prepareInstagram(item(), { connector: "meta", loginForBusiness: true })
        .media[0].url,
    ).toBeTruthy();
    // "upload" forces the resumable upload for Facebook Login accounts.
    ctx.config.media.publicLinks = { instagramVideo: "upload" };
    expect(
      svc.publicMedia.prepareInstagram(item(), { connector: "meta" }).media[0].url,
    ).toBeUndefined();
    ctx.config.media.publicLinks = {};
    // Not publicly hosted: nothing to link to, so the upload path stays.
    ctx.config.internet.enabled = false;
    expect(
      svc.publicMedia.prepareInstagram(item(), { connector: "meta" }).media[0].url,
    ).toBeUndefined();
    ctx.config.internet.enabled = true;
    // Instagram Login: no resumable upload exists, so a stored video always goes by link.
    const r2 = svc.publicMedia.prepareInstagram(item(), { connector: "instagram_login" });
    expect(r2.media[0].url.startsWith(PUB + "/m/")).toBe(true);
    expect(r2.media[0].path).toBeUndefined();
    expect(r2.linkIds).toHaveLength(1);
  });
});
