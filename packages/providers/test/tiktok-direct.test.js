import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import * as tt from "../src/tiktok/adapter.js";
import {
  resolvePostMode,
  buildPostInfo,
  validateDirect,
  pollStatus,
  queryCreatorInfo,
  plainTikTokError,
  directPostError,
  TT_NO_SCOPE_MESSAGE,
} from "../src/tiktok/direct.js";
import { authorizeUrl } from "../src/tiktok/oauth.js";
import { scopesForApp, TT_SCOPES } from "../src/tiktok/guide.js";
import { tiktokConnector } from "../src/tiktok/connector.js";
import { classifyTikTokError } from "../src/tiktok/client.js";
import { ProviderError } from "../src/lib/http.js";
import { buildMp4 } from "../../../test-support/mp4.js";

const API = "https://open.tiktokapis.com";
const SCOPES_DIRECT = "user.info.basic,video.upload,video.publish";

/** Like lib/http: a non-2xx throws a ProviderError carrying the body as detail. */
function fakeHttp(routes) {
  const calls = [];
  return {
    calls,
    async request(req) {
      calls.push(req);
      const i = routes.findIndex(
        ([m, prefix]) => (req.method ?? "GET") === m && String(req.url).startsWith(prefix),
      );
      if (i < 0) throw new Error(`unexpected ${req.method ?? "GET"} ${req.url}`);
      const r = routes[i];
      // a route with a list of responses answers them in order (status polling)
      const res = Array.isArray(r[2]) ? (r[2].length > 1 ? r[2].shift() : r[2][0]) : r[2];
      const status = res.status ?? 200;
      if (status >= 400) {
        const e = classifyTikTokError(status, res.data);
        throw new ProviderError(e.message, { provider: "tiktok", status, detail: res.data, ...e });
      }
      return { status, data: res.data ?? null, headers: new Headers() };
    },
  };
}

const videoPath = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tt-direct-"));
  const file = path.join(dir, "clip.mp4");
  fs.writeFileSync(file, buildMp4({ width: 1080, height: 1920, durationMs: 12_000 }));
  return file;
};

const acOf = (http, account = {}) => ({
  app: { clientId: "aw12345678", clientSecret: "secret", extra: {} },
  tokens: {
    accessToken: "AT",
    refreshToken: "RT",
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  },
  http,
  flags: {},
  account: { externalId: "openid1", handle: "alex", meta: {}, scopes: "video.upload", ...account },
});

const creatorBody = (over = {}) => ({
  data: {
    creator_avatar_url: "https://p16.example/avatar.jpg",
    creator_username: "acmedev",
    creator_nickname: "Acme Dev",
    privacy_level_options: ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"],
    comment_disabled: false,
    duet_disabled: true,
    stitch_disabled: false,
    max_video_post_duration_sec: 300,
    ...over,
  },
  error: { code: "ok", message: "", log_id: "L1" },
});
const creator = {
  privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"],
  commentDisabled: false,
  duetDisabled: true,
  stitchDisabled: false,
  maxVideoPostDurationSec: 60,
};
const ok = (data) => ({ status: 200, data: { data, error: { code: "ok", message: "" } } });
const noSleep = async () => {};

describe("TikTok posting mode", () => {
  it("defaults to inbox", () => {
    expect(resolvePostMode({ meta: {}, scopes: SCOPES_DIRECT })).toEqual({
      mode: "inbox",
      requested: "inbox",
      fallback: false,
      blocked: false,
      message: null,
    });
    expect(resolvePostMode(undefined).mode).toBe("inbox");
  });
  it("uses direct when chosen and video.publish was granted", () => {
    const m = resolvePostMode({ meta: { tiktokPostMode: "direct" }, scopes: SCOPES_DIRECT });
    expect(m).toMatchObject({ mode: "direct", fallback: false });
  });
  it("stays in Direct Post, blocked with a clear message, when video.publish is missing", () => {
    const m = resolvePostMode({
      meta: { tiktokPostMode: "direct" },
      scopes: "video.upload,video.list",
    });
    expect(m).toEqual({
      mode: "direct",
      requested: "direct",
      fallback: true,
      blocked: true,
      message: TT_NO_SCOPE_MESSAGE,
    });
    expect(m.message).toMatch(/video\.publish/);
    expect(m.message).toMatch(/Reconnect/);
  });
});

describe("TikTok OAuth scopes for Direct Post", () => {
  const url = (extra) =>
    new URL(
      authorizeUrl({
        app: { clientId: "aw1", extra },
        redirectUri: "http://127.0.0.1:4777/oauth/tiktok/callback",
        state: "st",
        pkce: { challenge: "ch" },
      }),
    ).searchParams.get("scope");
  it("asks for video.publish unless Direct Post is off for the app", () => {
    expect(url({}).split(",")).toEqual([...TT_SCOPES, "video.publish"]);
    expect(url({ directPost: "off" })).not.toContain("video.publish");
    expect(url({ directPost: "on" }).split(",")).toEqual([...TT_SCOPES, "video.publish"]);
    expect(url({ directPost: "on", scopes: "user.info.basic video.upload" })).toBe(
      "user.info.basic,video.upload,video.publish",
    );
    expect(scopesForApp({ extra: { directPost: "on", scopes: "video.publish" } })).toEqual([
      "video.publish",
    ]);
    // reconnecting an account set to Direct Post asks for video.publish even if the app is off
    expect(
      scopesForApp({ extra: { directPost: "off" } }, { meta: { tiktokPostMode: "direct" } }),
    ).toContain("video.publish");
    expect(scopesForApp({ extra: { directPost: "off" } }, { meta: {} })).not.toContain(
      "video.publish",
    );
  });
  it("offers a Direct Post on/off app setting", () => {
    const f = tiktokConnector.appFields.find((x) => x.key === "directPost");
    expect(f).toMatchObject({ extra: true, options: ["off", "on"] });
  });
});

describe("TikTok Direct Post init payload", () => {
  const v = (tiktok, text = "Caption #launch") => ({ text, options: { tiktok } });
  it("uses the chosen privacy and keeps interactions off unless allowed", () => {
    const info = buildPostInfo(
      v({ privacyLevel: "PUBLIC_TO_EVERYONE", allowComment: true, allowDuet: true }),
      creator,
      { durationMs: 12_000 },
    );
    expect(info).toEqual({
      privacy_level: "PUBLIC_TO_EVERYONE",
      title: "Caption #launch",
      disable_comment: false,
      disable_duet: true, // the creator turned duets off
      disable_stitch: true, // not allowed on the post (default off)
      brand_content_toggle: false,
      brand_organic_toggle: false,
    });
  });
  it("sends the commercial content disclosure and AI label", () => {
    const info = buildPostInfo(
      v({
        privacyLevel: "MUTUAL_FOLLOW_FRIENDS",
        commercialContent: true,
        yourBrand: true,
        brandedContent: true,
        isAigc: true,
      }),
      creator,
      {},
    );
    expect(info).toMatchObject({
      brand_content_toggle: true,
      brand_organic_toggle: true,
      is_aigc: true,
    });
    // disclosure flags are ignored while commercial content is off
    const off = buildPostInfo(
      v({ privacyLevel: "SELF_ONLY", commercialContent: false, brandedContent: true }),
      creator,
      {},
    );
    expect(off).toMatchObject({ brand_content_toggle: false, brand_organic_toggle: false });
  });
  it("requires a privacy choice and the guideline disclosure rules", () => {
    expect(validateDirect(v({}))).toContain(
      "TikTok Direct Post: choose who can view this post (there is no default).",
    );
    expect(
      validateDirect(v({ privacyLevel: "SELF_ONLY", commercialContent: true })).join(" "),
    ).toMatch(/promotes yourself, a third party, or both/);
    expect(
      validateDirect(
        v({ privacyLevel: "SELF_ONLY", commercialContent: true, brandedContent: true }),
      ),
    ).toContain("TikTok Direct Post: branded content visibility cannot be set to private.");
    expect(validateDirect(v({ privacyLevel: "SELF_ONLY" }, "x".repeat(2201))).join(" ")).toMatch(
      /2200/,
    );
    expect(validateDirect(v({ privacyLevel: "SELF_ONLY" }))).toEqual([]);
  });
  it("rejects a privacy level the creator isn't offered, and videos that are too long", () => {
    expect(() => buildPostInfo(v({ privacyLevel: "FOLLOWER_OF_CREATOR" }), creator, {})).toThrow(
      /Who can view/,
    );
    expect(() =>
      buildPostInfo(v({ privacyLevel: "SELF_ONLY" }), creator, { durationMs: 61_000 }),
    ).toThrow(/61 seconds long; this TikTok account can post videos up to 60 seconds/);
  });
  it("adapter.validate runs the Direct Post checks only for direct accounts", () => {
    const variant = { text: "hi", media: [{ type: "video", path: "/x.mp4" }], options: {} };
    expect(tt.validate(variant)).toEqual([]);
    expect(
      tt.validate(variant, {
        account: { meta: { tiktokPostMode: "direct" }, scopes: "video.upload" },
      }),
    ).toEqual([TT_NO_SCOPE_MESSAGE]);
    expect(
      tt.validate(variant, {
        account: { meta: { tiktokPostMode: "direct" }, scopes: SCOPES_DIRECT },
      }),
    ).toContain("TikTok Direct Post: choose who can view this post (there is no default).");
  });
});

describe("TikTok Direct Post publish, polling and errors (mocked HTTP)", () => {
  it("queries creator info, inits with the post settings, uploads in chunks and polls status", async () => {
    const file = videoPath();
    const size = fs.statSync(file).size;
    const http = fakeHttp([
      ["POST", API + "/v2/post/publish/creator_info/query/", { status: 200, data: creatorBody() }],
      [
        "POST",
        API + "/v2/post/publish/video/init/",
        ok({ publish_id: "v_pub_1", upload_url: "https://upload.example/d1" }),
      ],
      ["PUT", "https://upload.example/d1", { status: 201, data: {} }],
      [
        "POST",
        API + "/v2/post/publish/status/fetch/",
        [
          ok({ status: "PROCESSING_UPLOAD", uploaded_bytes: 10 }),
          ok({ status: "PROCESSING_DOWNLOAD" }),
          ok({ status: "PUBLISH_COMPLETE", publicaly_available_post_id: ["7300000000000000001"] }),
        ],
      ],
    ]);
    const ac = acOf(http, { meta: { tiktokPostMode: "direct" }, scopes: SCOPES_DIRECT });
    const out = await tt.publish(
      ac,
      {
        text: "Live from the launch",
        media: [{ type: "video", path: file, mimeType: "video/mp4", durationMs: 12_000 }],
        options: { tiktok: { privacyLevel: "SELF_ONLY", allowComment: true } },
      },
      { sleep: noSleep },
    );
    expect(out).toMatchObject({
      mode: "direct",
      status: "published",
      publishId: "v_pub_1",
      postId: "7300000000000000001",
      externalId: "7300000000000000001",
      url: "https://www.tiktok.com/@acmedev/video/7300000000000000001",
      tiktokStatus: "PUBLISH_COMPLETE",
    });
    const paths = http.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`);
    expect(paths).toEqual([
      "POST /v2/post/publish/creator_info/query/",
      "POST /v2/post/publish/video/init/",
      "PUT /d1",
      "POST /v2/post/publish/status/fetch/",
      "POST /v2/post/publish/status/fetch/",
      "POST /v2/post/publish/status/fetch/",
    ]);
    const init = http.calls[1].json;
    expect(init.post_info).toEqual({
      privacy_level: "SELF_ONLY",
      title: "Live from the launch",
      disable_comment: false,
      disable_duet: true,
      disable_stitch: true,
      brand_content_toggle: false,
      brand_organic_toggle: false,
    });
    expect(init.source_info).toEqual({
      source: "FILE_UPLOAD",
      video_size: size,
      chunk_size: size,
      total_chunk_count: 1,
    });
    expect(http.calls[2].headers["content-range"]).toBe(`bytes 0-${size - 1}/${size}`);
    expect(http.calls[3].json).toEqual({ publish_id: "v_pub_1" });
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });

  it("keeps the publish id when TikTok returns no post id (private or still in moderation)", async () => {
    const http = fakeHttp([
      ["POST", API + "/v2/post/publish/status/fetch/", [ok({ status: "PUBLISH_COMPLETE" })]],
    ]);
    const st = await pollStatus({ api: (p, o) => http.request({ ...o, url: API + p }) }, "p1", {
      sleep: noSleep,
    });
    expect(st).toEqual({ status: "PUBLISH_COMPLETE", postIds: [] });
  });

  it("drops a post id that JSON rounding has made unsafe", async () => {
    const http = fakeHttp([
      [
        "POST",
        API + "/v2/post/publish/status/fetch/",
        [
          ok({
            status: "PUBLISH_COMPLETE",
            publicaly_available_post_id: [Number.MAX_SAFE_INTEGER + 2, 12345],
          }),
        ],
      ],
    ]);
    const st = await pollStatus({ api: (p, o) => http.request({ ...o, url: API + p }) }, "p1", {
      sleep: noSleep,
    });
    expect(st.postIds).toEqual(["12345"]);
  });

  it("stops polling after the budget and reports the last status", async () => {
    const http = fakeHttp([
      ["POST", API + "/v2/post/publish/status/fetch/", [ok({ status: "PROCESSING_UPLOAD" })]],
    ]);
    const slept = [];
    const st = await pollStatus({ api: (p, o) => http.request({ ...o, url: API + p }) }, "p1", {
      sleep: async (ms) => slept.push(ms),
      polls: 3,
      intervalMs: 5000,
    });
    expect(st.status).toBe("PROCESSING_UPLOAD");
    expect(http.calls).toHaveLength(3);
    expect(slept).toEqual([5000, 5000]);
  });

  it("maps a FAILED status's fail_reason to a plain message", async () => {
    const http = fakeHttp([
      [
        "POST",
        API + "/v2/post/publish/status/fetch/",
        [ok({ status: "FAILED", fail_reason: "file_format_check_failed" })],
      ],
    ]);
    const err = await pollStatus({ api: (p, o) => http.request({ ...o, url: API + p }) }, "p1", {
      sleep: noSleep,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.message).toBe(
      "TikTok doesn't support this video format. (file_format_check_failed)",
    );
    expect(err.kind).toBe("invalid");
  });

  it("maps unaudited_client_can_only_post_to_private_accounts on init to a plain message", async () => {
    const file = videoPath();
    const http = fakeHttp([
      ["POST", API + "/v2/post/publish/creator_info/query/", { status: 200, data: creatorBody() }],
      [
        "POST",
        API + "/v2/post/publish/video/init/",
        {
          status: 403,
          data: {
            error: {
              code: "unaudited_client_can_only_post_to_private_accounts",
              message: "Please review our integration guidelines",
              log_id: "L2",
            },
          },
        },
      ],
    ]);
    const ac = acOf(http, { meta: { tiktokPostMode: "direct" }, scopes: SCOPES_DIRECT });
    const err = await tt
      .publish(
        ac,
        {
          text: "x",
          media: [{ type: "video", path: file, mimeType: "video/mp4" }],
          options: { tiktok: { privacyLevel: "SELF_ONLY" } },
        },
        { sleep: noSleep },
      )
      .catch((e) => e);
    expect(err.message).toMatch(
      /must be set to private until the app passes TikTok's Content Posting API audit/,
    );
    expect(err.code).toBe("unaudited_client_can_only_post_to_private_accounts");
    expect(err.kind).toBe("permission");
    expect(http.calls).toHaveLength(2); // nothing uploaded
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });

  it("stops before init when creator info says the creator can't post (HTTP 200 error body)", async () => {
    const http = fakeHttp([
      [
        "POST",
        API + "/v2/post/publish/creator_info/query/",
        {
          status: 200,
          data: { data: {}, error: { code: "spam_risk_too_many_posts", message: "" } },
        },
      ],
    ]);
    const err = await queryCreatorInfo({
      api: (p, o) => http.request({ ...o, url: API + p }),
    }).catch((e) => e);
    expect(err.message).toMatch(/daily limit for posts/);
    expect(err.kind).toBe("quota");
  });

  it("maps scope_not_authorized and keeps rate limits retryable", () => {
    expect(plainTikTokError("scope_not_authorized")).toMatch(/video\.publish/);
    expect(plainTikTokError("privacy_level_option_mismatch")).toMatch(/Who can view/);
    expect(plainTikTokError("nope")).toBeNull();
    expect(directPostError("rate_limit_exceeded").kind).toBe("rate_limit");
    expect(directPostError("something_new", { message: "Odd" }).message).toBe("TikTok: Odd");
  });

  it("fails with a clear Reconnect message, and sends nothing, when Direct Post lacks video.publish", async () => {
    const file = videoPath();
    const http = fakeHttp([]);
    const ac = acOf(http, { meta: { tiktokPostMode: "direct" }, scopes: "video.upload" });
    await expect(
      tt.publish(ac, { text: "x", media: [{ type: "video", path: file, mimeType: "video/mp4" }] }),
    ).rejects.toThrow(/missing video\.publish — click Reconnect/);
    expect(http.calls ?? []).toHaveLength(0);
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });

  it("creatorInfo needs the video.publish scope", async () => {
    const http = fakeHttp([]);
    await expect(tt.creatorInfo(acOf(http, { scopes: "video.upload" }))).rejects.toThrow(
      /video\.publish/,
    );
    const http2 = fakeHttp([
      ["POST", API + "/v2/post/publish/creator_info/query/", { status: 200, data: creatorBody() }],
    ]);
    const info = await tt.creatorInfo(acOf(http2, { scopes: SCOPES_DIRECT }));
    expect(info).toEqual({
      avatarUrl: "https://p16.example/avatar.jpg",
      username: "acmedev",
      nickname: "Acme Dev",
      privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"],
      commentDisabled: false,
      duetDisabled: true,
      stitchDisabled: false,
      maxVideoPostDurationSec: 300,
    });
  });
});
