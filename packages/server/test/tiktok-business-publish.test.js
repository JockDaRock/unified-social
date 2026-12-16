import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { createJobRunner, listJobs } from "@unified-social/jobs";
import { buildServer, createServices } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";
import { buildMp4 } from "../../../test-support/mp4.js";

// TikTok Business API (public) posting mode: Accounts API connection, video.publish scope check,
// public media link for video_url, publish + status polling, follow-up job and error mapping.
const PUB = "https://social.example.com";
const host = "127.0.0.1:4777";
const BIZ = "https://business-api.tiktok.com";
const V = "/open_api/v1.3";
let ctx, app, mock, owner, agent, svc, accountId, clock;

const settings = {
  code: 0,
  message: "OK",
  data: {
    privacy_level_options: ["PUBLIC_TO_EVERYONE"],
    comment_disabled: false,
    duet_disabled: true,
    stitch_disabled: false,
    max_video_post_duration_sec: 600,
  },
};
const ok = (data) => ({ code: 0, message: "OK", request_id: "R", data });

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-ttbp-")) });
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
  owner = { host, authorization: "Bearer " + ctx.config.apiToken };
  agent = { host, authorization: "Bearer " + ctx.config.agentToken };
  svc.apps.putApp("tiktok", { clientId: "aw12345678", clientSecret: "TTSECRET" });
  svc.apps.putApp("tiktok_business", { clientId: "bizappid", clientSecret: "bizsecret" });
  accountId = Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, refresh_token_ref, token_expires_at, developer_app_id, workspace_id, connector, meta, scopes, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'connected')",
      )
      .run(
        "tiktok",
        "loginopenid",
        "northwind.coffee",
        "Northwind Coffee",
        ctx.vault.put("TTAT"),
        ctx.vault.put("TTRT"),
        new Date(clock.getTime() + 3600_000).toISOString(),
        svc.apps.row("tiktok").id,
        1,
        "tiktok",
        JSON.stringify({ openId: "loginopenid" }),
        "user.info.basic,video.upload",
      ).lastInsertRowid,
  );
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });
const account = async () => {
  const all = (await inject(owner, "GET", "/v1/accounts")).json();
  return (Array.isArray(all) ? all : all.accounts).find((a) => a.id === accountId);
};
const links = () => ctx.db.prepare("SELECT * FROM public_media_links").all();

function attachBusiness(scopes) {
  ctx.db
    .prepare(
      "INSERT INTO account_api_tokens (account_id, kind, token_ref, refresh_token_ref, token_expires_at, scopes, open_id, status) VALUES (?, 'tiktok_business', ?, ?, ?, ?, ?, 'connected')",
    )
    .run(
      accountId,
      ctx.vault.put("BAT"),
      ctx.vault.put("BRT"),
      new Date(clock.getTime() + 3600_000).toISOString(),
      scopes,
      "bizopenid",
    );
}
const setMode = (mode) =>
  inject(owner, "PATCH", "/v1/accounts/" + accountId + "/settings", { tiktokPostMode: mode });

async function uploadVideo(durationMs = 12_000) {
  const r = await inject(owner, "POST", "/v1/media", {
    dataBase64: buildMp4({ width: 1080, height: 1920, durationMs }).toString("base64"),
    mimeType: "video/mp4",
    name: "clip.mp4",
  });
  expect(r.statusCode).toBe(200);
  return r.json().mediaId;
}
async function draftBusiness(tiktok = {}) {
  const mediaId = await uploadVideo();
  const r = await inject(agent, "POST", "/v1/posts", {
    content: "Fresh roast, posted publicly",
    variants: [{ accountId, media: [{ type: "video", mediaId }], options: { tiktok } }],
  });
  expect(r.statusCode).toBe(201);
  return r.json();
}

describe("Business API posting mode", () => {
  it("falls back to the inbox until the Accounts API is connected with video.publish", async () => {
    await setMode("business");
    let m = (await account()).tiktokPostMode;
    expect(m).toMatchObject({ mode: "inbox", requested: "business", fallback: true });
    expect(m.message).toMatch(/TikTok Accounts API/);

    attachBusiness("user.info.basic,video.list,comment.list");
    m = (await account()).tiktokPostMode;
    expect(m).toMatchObject({ mode: "inbox", requested: "business", fallback: true });
    expect(m.message).toMatch(/video\.publish/);

    ctx.db.prepare("UPDATE account_api_tokens SET scopes = ?").run("user.info.basic,video.publish");
    expect((await account()).tiktokPostMode).toMatchObject({ mode: "business", fallback: false });
  });

  it("checks the real scopes with token_info and stores them", async () => {
    attachBusiness("user.info.basic");
    const ti = on(
      mock,
      BIZ,
      "POST",
      V + "/tt_user/token_info/get/",
      200,
      ok({
        app_id: "bizappid",
        creator_id: "bizopenid",
        scope: "user.info.basic,video.list,video.publish",
      }),
    );
    const denied = await inject(
      agent,
      "POST",
      "/v1/accounts/" + accountId + "/tiktok/business-check",
    );
    expect(denied.statusCode).toBe(403);
    const r = await inject(owner, "POST", "/v1/accounts/" + accountId + "/tiktok/business-check");
    expect(r.statusCode).toBe(200);
    expect(ti[0].body).toEqual({ app_id: "bizappid", access_token: "BAT" });
    expect(r.json()).toMatchObject({ videoPublish: true });
    expect(ctx.db.prepare("SELECT scopes FROM account_api_tokens").get().scopes).toContain(
      "video.publish",
    );
  });

  it("returns the Accounts API post settings as creator info", async () => {
    attachBusiness("video.publish");
    await setMode("business");
    const s = on(mock, BIZ, "GET", V + "/business/video/settings/", 200, settings);
    const r = await inject(agent, "GET", "/v1/accounts/" + accountId + "/tiktok/creator-info");
    expect(r.statusCode).toBe(200);
    expect(s[0].query.business_id).toBe("bizopenid");
    expect(r.json()).toMatchObject({
      source: "business",
      duetDisabled: true,
      maxVideoPostDurationSec: 600,
    });
  });
});

describe("Business API publishing", () => {
  beforeEach(async () => {
    attachBusiness("user.info.basic,video.publish");
    await setMode("business");
  });

  it("publishes from a public media link, keeps the link while TikTok downloads, and the follow-up stores the post id", async () => {
    const post = await draftBusiness({ allowComment: true, allowDuet: true, yourBrand: true });
    expect(post.variants[0].tiktokPostMode.mode).toBe("business");
    expect(post.variants[0].validation).toEqual([]);
    on(mock, BIZ, "GET", V + "/business/video/settings/", 200, settings);
    const pub = on(
      mock,
      BIZ,
      "POST",
      V + "/business/video/publish/",
      200,
      ok({ share_id: "v_pub_url~v1.42" }),
    );
    const st = on(
      mock,
      BIZ,
      "GET",
      V + "/business/publish/status/",
      200,
      ok({ status: "PROCESSING_DOWNLOAD" }),
      { times: 6 },
    );
    const r = await inject(owner, "POST", "/v1/posts/" + post.id + "/approve", { publish: "now" });
    expect(r.statusCode).toBe(200);
    const hdrs = pub._headers ?? pub[0].headers ?? {};
    const hv = Array.isArray(hdrs)
      ? hdrs[hdrs.findIndex((x) => String(x).toLowerCase() === "access-token") + 1]
      : Object.entries(hdrs).find(([k]) => k.toLowerCase() === "access-token")?.[1];
    expect(hv).toBe("BAT");
    expect(pub[0].body.business_id).toBe("bizopenid");
    expect(pub[0].body.video_url.startsWith(PUB + "/m/")).toBe(true);
    expect(pub[0].body.post_info).toMatchObject({
      caption: "Fresh roast, posted publicly",
      disable_comment: false,
      disable_duet: true, // turned off on the account
      disable_stitch: false, // Business API default: allowed unless the post turns it off
      is_brand_organic: true,
      is_branded_content: false,
    });
    expect(st[0].query.publish_id).toBe("v_pub_url~v1.42");
    // the link outlives the publish call by at least 30 minutes (90 here)
    const l = links();
    expect(l).toHaveLength(1);
    expect(l[0].purpose).toBe("tiktok.publish");
    expect(l[0].revoked_at ?? null).toBeNull();
    expect(new Date(l[0].expires_at).getTime() - clock.getTime()).toBeGreaterThanOrEqual(
      90 * 60_000,
    );

    let got = (await inject(owner, "GET", "/v1/posts/" + post.id)).json().variants[0];
    expect(got.status).toBe("published");
    expect(got.publication.external_post_id).toBe("v_pub_url~v1.42");
    const job = listJobs(ctx.db).find((j) => j.type === "tiktok_publish_status");
    expect(job).toBeTruthy();

    on(
      mock,
      BIZ,
      "GET",
      V + "/business/publish/status/",
      200,
      ok({ status: "PUBLISH_COMPLETE", post_ids: ["7451234567890"] }),
    );
    clock = new Date(clock.getTime() + 3 * 60_000 + 1000);
    const runner = createJobRunner({
      db: ctx.db,
      handlers: svc.jobHandlers,
      now: () => clock,
      logger: { info() {}, error() {} },
    });
    await runner.runOnce();
    got = (await inject(owner, "GET", "/v1/posts/" + post.id)).json().variants[0];
    expect(got.publication.external_post_id).toBe("7451234567890");
    expect(got.publication.url).toBe(
      "https://www.tiktok.com/@northwind.coffee/video/7451234567890",
    );
  });

  it("finishes in the publish call when TikTok already has the post id", async () => {
    const post = await draftBusiness();
    on(mock, BIZ, "GET", V + "/business/video/settings/", 200, settings);
    on(mock, BIZ, "POST", V + "/business/video/publish/", 200, ok({ share_id: "v_pub_url~v1.43" }));
    on(
      mock,
      BIZ,
      "GET",
      V + "/business/publish/status/",
      200,
      ok({ status: "PUBLISH_COMPLETE", post_ids: ["7451"] }),
    );
    const r = await inject(owner, "POST", "/v1/posts/" + post.id + "/approve", { publish: "now" });
    expect(r.statusCode).toBe(200);
    const got = (await inject(owner, "GET", "/v1/posts/" + post.id)).json().variants[0];
    expect(got.publication.external_post_id).toBe("7451");
    expect(listJobs(ctx.db).some((j) => j.type === "tiktok_publish_status")).toBe(false);
    // business defaults: interactions allowed unless the post turns them off
    expect(links()[0].revoked_at).toBeTruthy();
  });

  it("marks the variant failed with a plain reason when the follow-up sees FAILED", async () => {
    const post = await draftBusiness();
    on(mock, BIZ, "GET", V + "/business/video/settings/", 200, settings);
    on(mock, BIZ, "POST", V + "/business/video/publish/", 200, ok({ share_id: "S9" }));
    on(
      mock,
      BIZ,
      "GET",
      V + "/business/publish/status/",
      200,
      ok({ status: "PROCESSING_DOWNLOAD" }),
      { times: 6 },
    );
    await inject(owner, "POST", "/v1/posts/" + post.id + "/approve", { publish: "now" });
    on(
      mock,
      BIZ,
      "GET",
      V + "/business/publish/status/",
      200,
      ok({ status: "FAILED", reason: "frame_rate_check_failed" }),
    );
    clock = new Date(clock.getTime() + 3 * 60_000 + 1000);
    const runner = createJobRunner({
      db: ctx.db,
      handlers: svc.jobHandlers,
      now: () => clock,
      logger: { info() {}, error() {} },
    });
    await runner.runOnce();
    const got = (await inject(owner, "GET", "/v1/posts/" + post.id)).json().variants[0];
    expect(got.status).toBe("failed");
    expect(got.lastError).toMatch(/frame rate/i);
  });

  it("names the domain to verify when TikTok rejects an unverified video URL", async () => {
    const post = await draftBusiness();
    on(mock, BIZ, "GET", V + "/business/video/settings/", 200, settings);
    on(mock, BIZ, "POST", V + "/business/video/publish/", 200, {
      code: 40002,
      message: "The domain of video_url has not been verified for this app",
      data: {},
    });
    await inject(owner, "POST", "/v1/posts/" + post.id + "/approve", { publish: "now" });
    const got = (await inject(owner, "GET", "/v1/posts/" + post.id)).json().variants[0];
    expect(got.status).toBe("failed");
    expect(got.lastError).toContain("social.example.com");
    expect(got.lastError).toContain("https://social.example.com/m/");
  });

  it("refuses to publish when this installation isn't publicly hosted", async () => {
    const post = await draftBusiness();
    ctx.config.internet.enabled = false;
    const res = await inject(owner, "POST", "/v1/posts/" + post.id + "/approve", {
      publish: "now",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/isn't publicly hosted/);
  });
});

describe("URL property helper", () => {
  it("adds the media domain with the app id and secret and returns the DNS TXT value", async () => {
    const add = on(
      mock,
      BIZ,
      "POST",
      V + "/business/property/add/",
      200,
      ok({
        url_property_info: {
          url: "social.example.com",
          property_type: 1,
          property_status: 0,
          signature: "tiktok-developers-site-verification=abc",
        },
      }),
    );
    const denied = await inject(agent, "POST", "/v1/tiktok-business/url-property", {
      action: "add",
      url: "social.example.com",
      propertyType: 1,
    });
    expect(denied.statusCode).toBe(403);
    const r = await inject(owner, "POST", "/v1/tiktok-business/url-property", {
      action: "add",
      url: "social.example.com",
      propertyType: 1,
    });
    expect(r.statusCode).toBe(200);
    expect(add[0].body).toEqual({
      app_id: "bizappid",
      secret: "bizsecret",
      url_property_meta: { url: "social.example.com", property_type: 1 },
    });
    expect(r.json()).toMatchObject({
      status: 0,
      signature: "tiktok-developers-site-verification=abc",
    });
  });
});
