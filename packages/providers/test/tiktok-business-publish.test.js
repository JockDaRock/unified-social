import { describe, it, expect } from "vitest";
import {
  buildBusinessPostInfo,
  hasVideoPublish,
  mapBusinessPublishError,
  permalinkOf,
  plainBusinessReason,
  publishBusinessVideo,
  tokenInfo,
  urlProperty,
  validateBusiness,
  videoSettings,
} from "../src/tiktok-business/publish.js";
import { classifyBusinessError } from "../src/tiktok-business/client.js";
import { businessScopesForApp } from "../src/tiktok-business/guide.js";
import { resolvePostMode } from "../src/tiktok/direct.js";
import * as tt from "../src/tiktok/adapter.js";
import { ProviderError } from "../src/lib/http.js";

const BIZ = "https://business-api.tiktok.com/open_api/v1.3";

function fakeHttp(routes) {
  const calls = [];
  return {
    calls,
    async request(req) {
      calls.push(req);
      const r = routes.find(
        ([m, prefix]) => (req.method ?? "GET") === m && String(req.url).startsWith(prefix),
      );
      if (!r) throw new Error("unexpected " + (req.method ?? "GET") + " " + req.url);
      const res = typeof r[2] === "function" ? r[2](req) : r[2];
      const status = res.status ?? 200;
      if (status >= 400) {
        const e = classifyBusinessError(status, res.data);
        throw new ProviderError(e.message, { provider: "tiktok_business", ...e });
      }
      return { status, data: res.data ?? null, headers: new Headers(res.headers ?? {}) };
    },
  };
}
const ok = (data) => ({ data: { code: 0, message: "OK", data } });
const tokens = {
  accessToken: "BAT",
  refreshToken: "BRT",
  expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  openId: "bizopenid",
};
const acOf = (http) => ({
  app: { clientId: "awlogin", clientSecret: "loginsecret" },
  businessApp: { clientId: "appid123", clientSecret: "appsecret", extra: {} },
  tokens: { accessToken: "LAT", refreshToken: "LRT", expiresAt: tokens.expiresAt },
  businessTokens: tokens,
  flags: {},
  http,
  account: {
    externalId: "loginopenid",
    handle: "northwind.coffee",
    meta: { tiktokPostMode: "business", businessOpenId: "bizopenid" },
    businessScopes: "user.info.basic,video.publish",
  },
});
const settingsBody = ok({
  privacy_level_options: ["PUBLIC_TO_EVERYONE"],
  comment_disabled: true,
  duet_disabled: false,
  stitch_disabled: false,
  max_video_post_duration_sec: 60,
});
const variant = (extra = {}) => ({
  text: "Morning batch",
  media: [{ type: "video", url: "https://media.example.org/m/abc/clip.mp4", durationMs: 12_000 }],
  ...extra,
});

describe("Business API posting mode", () => {
  it("needs an Accounts API grant with video.publish, else falls back to the inbox with a reason", () => {
    const meta = { tiktokPostMode: "business" };
    expect(resolvePostMode({ meta, businessScopes: null })).toMatchObject({
      mode: "inbox",
      fallback: true,
    });
    expect(resolvePostMode({ meta, businessScopes: null }).message).toMatch(/isn't connected/);
    const noScope = resolvePostMode({ meta, businessScopes: "video.list" });
    expect(noScope).toMatchObject({ mode: "inbox", fallback: true });
    expect(noScope.message).toMatch(/Video Publish/);
    expect(resolvePostMode({ meta, businessScopes: "video.list,video.publish" }).mode).toBe(
      "business",
    );
    // Login Kit video.publish does not count for Business mode
    expect(resolvePostMode({ meta, scopes: "video.publish", businessScopes: "" }).mode).toBe(
      "inbox",
    );
    expect(hasVideoPublish("a, video.publish")).toBe(true);
  });

  it("asks for video.publish on the authorize URL by default", () => {
    expect(businessScopesForApp({ extra: {} })).toContain("video.publish");
    expect(businessScopesForApp({ extra: { videoPublish: "off" } })).not.toContain("video.publish");
    expect(businessScopesForApp({ extra: { scopes: "user.info.basic" } })).toEqual([
      "user.info.basic",
    ]);
  });

  it("asks the server for a public link only in Business mode", () => {
    expect(tt.needsPublicVideoLink(acOf(fakeHttp([])))).toBe(true);
    expect(tt.needsPublicVideoLink({ account: { meta: {} } })).toBe(false);
  });
});

describe("post_info and checks", () => {
  it("allows interactions by default, honours account settings and maps disclosure", () => {
    const pi = buildBusinessPostInfo(
      variant({ options: { tiktok: { allowDuet: false, brandedContent: true, isAigc: true } } }),
      { commentDisabled: true, maxVideoPostDurationSec: 60 },
      { durationMs: 12_000 },
    );
    expect(pi).toEqual({
      caption: "Morning batch",
      disable_comment: true, // turned off on the account
      disable_duet: true,
      disable_stitch: false,
      is_brand_organic: false,
      is_branded_content: true,
      is_ai_generated: true,
    });
  });

  it("refuses a video longer than the account's maximum", () => {
    expect(() =>
      buildBusinessPostInfo(variant(), { maxVideoPostDurationSec: 60 }, { durationMs: 61_000 }),
    ).toThrow(/up to 60 seconds/);
  });

  it("validates caption length, public hosting and minimum length", () => {
    expect(validateBusiness(variant({ text: "x".repeat(2201) }))).toEqual([
      "TikTok captions can be at most 2200 characters.",
    ]);
    const local = { text: "", media: [{ type: "video", mediaId: 4, durationMs: 2000 }] };
    const errs = validateBusiness(local, { publicMedia: false });
    expect(errs.join(" ")).toMatch(/isn't publicly hosted/);
    expect(errs.join(" ")).toMatch(/at least 3 seconds/);
  });
});

describe("publishing", () => {
  it("reads settings, publishes the public URL and polls until TikTok has the post id", async () => {
    let polls = 0;
    const http = fakeHttp([
      ["GET", BIZ + "/business/video/settings/", settingsBody],
      ["POST", BIZ + "/business/video/publish/", ok({ share_id: "v_pub_url~v1.1" })],
      [
        "GET",
        BIZ + "/business/publish/status/",
        () =>
          ++polls < 2
            ? ok({ status: "PROCESSING_DOWNLOAD" })
            : ok({ status: "PUBLISH_COMPLETE", post_ids: ["7450000000000000001"] }),
      ],
    ]);
    const slept = [];
    const out = await publishBusinessVideo(acOf(http), variant(), variant().media[0], {
      sleep: async (ms) => slept.push(ms),
    });
    const pub = http.calls.find((c) => c.url.includes("/video/publish/"));
    expect(pub.json).toMatchObject({
      business_id: "bizopenid",
      video_url: "https://media.example.org/m/abc/clip.mp4",
      post_info: { caption: "Morning batch", disable_comment: true },
    });
    expect(pub.headers["Access-Token"] ?? pub.headers["access-token"]).toBe("BAT");
    const s = http.calls.find((c) => c.url.includes("/settings/"));
    expect(s.query?.business_id ?? new URL(s.url).searchParams.get("business_id")).toBe(
      "bizopenid",
    );
    expect(slept).toEqual([10_000]);
    expect(out).toMatchObject({
      externalId: "7450000000000000001",
      publishId: "v_pub_url~v1.1",
      status: "published",
      mode: "business",
      keepPublicLinks: false,
      followUp: null,
      url: "https://www.tiktok.com/@northwind.coffee/video/7450000000000000001",
    });
  });

  it("hands over to the follow-up while TikTok is still downloading", async () => {
    const http = fakeHttp([
      ["GET", BIZ + "/business/video/settings/", settingsBody],
      ["POST", BIZ + "/business/video/publish/", ok({ share_id: "S2" })],
      ["GET", BIZ + "/business/publish/status/", ok({ status: "PROCESSING_DOWNLOAD" })],
    ]);
    const out = await publishBusinessVideo(acOf(http), variant(), variant().media[0], {
      sleep: async () => {},
      polls: 2,
    });
    expect(out).toMatchObject({
      externalId: "S2",
      keepPublicLinks: true,
      followUp: { publishId: "S2" },
    });
  });

  it("turns a FAILED reason into a plain message", async () => {
    const http = fakeHttp([
      ["GET", BIZ + "/business/video/settings/", settingsBody],
      ["POST", BIZ + "/business/video/publish/", ok({ share_id: "S3" })],
      [
        "GET",
        BIZ + "/business/publish/status/",
        ok({ status: "FAILED", reason: "spam_risk_too_many_posts" }),
      ],
    ]);
    await expect(
      publishBusinessVideo(acOf(http), variant(), variant().media[0], { sleep: async () => {} }),
    ).rejects.toThrow(/too many posts/);
    expect(plainBusinessReason("video_pull_failed")).toMatch(/one-hour/);
    expect(plainBusinessReason("new_reason")).toBe("TikTok: new_reason");
  });

  it("names the exact domain when the video URL isn't a verified URL property", async () => {
    const http = fakeHttp([
      ["GET", BIZ + "/business/video/settings/", settingsBody],
      [
        "POST",
        BIZ + "/business/video/publish/",
        { data: { code: 40002, message: "video_url domain is not verified", data: {} } },
      ],
    ]);
    const err = await publishBusinessVideo(acOf(http), variant(), variant().media[0], {
      sleep: async () => {},
    }).catch((e) => e);
    expect(err.message).toContain("media.example.org isn't a verified URL property");
    expect(err.message).toContain("https://media.example.org/m/");
  });

  it("maps permission and rate limit errors", () => {
    const perm = mapBusinessPublishError(
      new ProviderError("No permission", { provider: "tiktok_business", kind: "permission" }),
    );
    expect(perm.message).toMatch(/Video Publish/);
    const rl = mapBusinessPublishError(
      new ProviderError("Too many", { provider: "tiktok_business", kind: "rate_limit" }),
    );
    expect(rl.message).toMatch(/6 posts per minute and 15 per day/);
  });

  it("needs a public link", async () => {
    await expect(
      publishBusinessVideo(acOf(fakeHttp([])), variant(), { type: "video", mediaId: 4 }),
    ).rejects.toThrow(/public link/);
  });

  it("normalizes video settings like creator info", async () => {
    const http = fakeHttp([["GET", BIZ + "/business/video/settings/", settingsBody]]);
    expect(await videoSettings(acOf(http))).toMatchObject({
      source: "business",
      username: "northwind.coffee",
      commentDisabled: true,
      maxVideoPostDurationSec: 60,
    });
  });
});

describe("token_info and URL properties", () => {
  it("reads the granted scopes with the app id (no Access-Token header)", async () => {
    const http = fakeHttp([
      [
        "POST",
        BIZ + "/tt_user/token_info/get/",
        ok({ app_id: "appid123", creator_id: "c1", scope: "user.info.basic,video.publish" }),
      ],
    ]);
    const info = await tokenInfo({ app: { clientId: "appid123" }, tokens, http });
    expect(http.calls[0].json).toEqual({ app_id: "appid123", access_token: "BAT" });
    expect(info).toEqual({
      scope: "user.info.basic,video.publish",
      creatorId: "c1",
      appId: "appid123",
    });
  });

  it("adds and verifies a domain property", async () => {
    const http = fakeHttp([
      [
        "POST",
        BIZ + "/business/property/verify/",
        ok({
          url_property_info: {
            url: "media.example.org",
            property_type: 1,
            property_status: 1,
            signature: "sig",
          },
        }),
      ],
    ]);
    const out = await urlProperty({
      app: { clientId: "appid123", clientSecret: "appsecret" },
      http,
      action: "verify",
      url: "media.example.org",
      propertyType: 1,
    });
    expect(http.calls[0].json).toEqual({
      app_id: "appid123",
      secret: "appsecret",
      url_property_meta: { url: "media.example.org", property_type: 1 },
    });
    expect(out).toMatchObject({ status: 1, propertyType: 1 });
    expect(permalinkOf("@a", "1")).toBe("https://www.tiktok.com/@a/video/1");
  });
});
