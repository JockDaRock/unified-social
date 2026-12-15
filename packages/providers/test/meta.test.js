import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createHttp, DEFAULT_CONNECTORS, getProvider } from "../src/index.js";
import { appSecretProof, classifyGraphError } from "../src/meta/graph.js";
import { canNativeSchedule, resolvePagePostId } from "../src/meta/facebook.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const G = "https://graph.facebook.com";
const V = "/v26.0";
const app = { clientId: "1234567", clientSecret: "APPSECRET", extra: {} };
const meta = DEFAULT_CONNECTORS.find((c) => c.id === "meta");
const fb = getProvider("facebook");
const ig = getProvider("instagram");

let mock, calls, http;
beforeEach(() => {
  mock = createMockHttp();
  calls = [];
  http = createHttp({ fetch: mock.fetch, onCall: (c) => calls.push(c) });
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
const igAc = () => ({
  app,
  http,
  account: { externalId: "IG1", handle: "alexbrand" },
  tokens: { accessToken: "PAGETOKEN" },
});
const noSleep = async () => {};

describe("meta oauth", () => {
  it("builds the login dialog URL with scopes, or config_id for FLB configurations", () => {
    const u = new URL(
      meta.authorizeUrl({
        app,
        redirectUri: "http://localhost:4777/oauth/meta/callback",
        state: "S",
      }),
    );
    expect(u.origin + u.pathname).toBe("https://www.facebook.com/v26.0/dialog/oauth");
    expect(u.searchParams.get("response_type")).toBe("code");
    expect(u.searchParams.get("scope")).toContain("pages_manage_posts");
    expect(u.searchParams.get("scope")).toContain("instagram_content_publish");
    const c = new URL(
      meta.authorizeUrl({
        app: { ...app, extra: { configId: "999" } },
        redirectUri: "x",
        state: "S",
      }),
    );
    expect(c.searchParams.get("config_id")).toBe("999");
    expect(c.searchParams.has("scope")).toBe(false);
  });

  it("exchanges the code, upgrades to a long-lived token and discovers Pages + linked IG accounts", async () => {
    const code = on(
      mock,
      G,
      "GET",
      `${V}/oauth/access_token`,
      200,
      (u) =>
        u.searchParams.get("grant_type") === "fb_exchange_token"
          ? { access_token: "LONGUSER", token_type: "bearer", expires_in: 5183944 }
          : { access_token: "SHORTUSER", token_type: "bearer", expires_in: 3600 },
      { times: 2 },
    );
    const me = on(mock, G, "GET", `${V}/me`, 200, { id: "U1", name: "Alex" });
    const accts = on(mock, G, "GET", `${V}/me/accounts`, 200, {
      data: [
        {
          id: "PAGE1",
          name: "Acme Co",
          access_token: "PAGETOKEN",
          tasks: ["MANAGE", "CREATE_CONTENT", "MODERATE"],
          instagram_business_account: { id: "IG1", username: "alexbrand" },
        },
        { id: "PAGE2", name: "Read-only Page", access_token: "PT2", tasks: ["ANALYZE"] },
      ],
    });
    const res = await meta.exchange({
      app,
      redirectUri: "http://localhost:4777/oauth/meta/callback",
      code: "CODE",
      http,
    });
    expect(code[0].query).toMatchObject({
      client_id: "1234567",
      client_secret: "APPSECRET",
      code: "CODE",
      redirect_uri: "http://localhost:4777/oauth/meta/callback",
    });
    expect(code[1].query).toMatchObject({
      grant_type: "fb_exchange_token",
      fb_exchange_token: "SHORTUSER",
    });
    expect(me[0].query.appsecret_proof).toBe(appSecretProof("LONGUSER", "APPSECRET"));
    expect(accts[0].query.fields).toContain("instagram_business_account");
    expect(res.accounts.map((a) => [a.platform, a.externalId])).toEqual([
      ["facebook", "PAGE1"],
      ["instagram", "IG1"],
      ["facebook", "PAGE2"],
    ]);
    expect(res.accounts[0].tokens).toEqual({ accessToken: "PAGETOKEN", expiresAt: null });
    expect(res.accounts[1]).toMatchObject({ handle: "alexbrand", meta: { pageId: "PAGE1" } });
    expect(res.accounts[2].warnings[0]).toContain("CREATE_CONTENT");
    // Audit records never contain tokens or secrets.
    expect(JSON.stringify(calls)).not.toMatch(/APPSECRET|SHORTUSER|LONGUSER|PAGETOKEN|CODE&/);
  });

  it("warns when no Pages are returned", async () => {
    on(mock, G, "GET", `${V}/oauth/access_token`, 200, { access_token: "L", expires_in: 100 });
    on(mock, G, "GET", `${V}/me`, 200, { id: "U1", name: "Alex" });
    on(mock, G, "GET", `${V}/me/accounts`, 200, { data: [] });
    const res = await meta.fromPastedToken({ app, token: "PASTED", http });
    expect(res.accounts).toEqual([]);
    expect(res.warnings[0]).toContain("No Facebook Pages");
  });

  it("surfaces an expired pasted token (code 190) as kind=auth", async () => {
    on(mock, G, "GET", `${V}/oauth/access_token`, 400, {
      error: {
        message: "Error validating access token: Session has expired",
        type: "OAuthException",
        code: 190,
        error_subcode: 463,
      },
    });
    const err = await meta.fromPastedToken({ app, token: "OLD", http }).catch((e) => e);
    expect(err).toMatchObject({ kind: "auth", code: 190, subcode: 463 });
  });

  it("checks health with debug_token and the app token", async () => {
    const dbg = on(mock, G, "GET", `${V}/debug_token`, 200, {
      data: { is_valid: true, expires_at: 0, scopes: ["pages_show_list", "pages_manage_posts"] },
    });
    const h = await meta.health({ app, http, tokens: { accessToken: "PAGETOKEN" } });
    expect(dbg[0].query.access_token).toBe("1234567|APPSECRET");
    expect(dbg[0].query.input_token).toBe("PAGETOKEN");
    expect(h).toMatchObject({ ok: true, expiresAt: null });
    expect(h.missingScopes).toContain("instagram_content_publish");
    on(mock, G, "GET", `${V}/debug_token`, 200, {
      data: { is_valid: false, error: { message: "The session was invalidated" } },
    });
    expect(await meta.health({ app, http, tokens: { accessToken: "X" } })).toMatchObject({
      ok: false,
      detail: "The session was invalidated",
    });
  });

  it("classifies Graph error codes", () => {
    expect(classifyGraphError(400, { error: { code: 4 } }).kind).toBe("rate_limit");
    expect(classifyGraphError(400, { error: { code: 17 } }).kind).toBe("rate_limit");
    expect(classifyGraphError(403, { error: { code: 200 } }).kind).toBe("permission");
    expect(classifyGraphError(400, { error: { code: 368 } }).kind).toBe("permission");
    expect(classifyGraphError(400, { error: { code: 100 } }).kind).toBe("invalid");
    expect(classifyGraphError(500, { error: { code: 2 } }).kind).toBe("server");
  });
});

describe("facebook pages", () => {
  it("publishes a text post now", async () => {
    const r = on(mock, G, "POST", `${V}/PAGE1/feed`, 200, { id: "PAGE1_111" });
    const out = await fb.publish(fbAc(), { text: "Hello" });
    expect(r[0].body).toEqual({ message: "Hello" });
    expect(r[0].query.appsecret_proof).toBe(appSecretProof("PAGETOKEN", "APPSECRET"));
    expect(out).toEqual({
      externalId: "PAGE1_111",
      url: "https://www.facebook.com/PAGE1_111",
      scheduledRemote: false,
    });
  });

  it("natively schedules a link post 10 minutes to 30 days ahead", async () => {
    const now = new Date("2026-10-22T12:00:00Z");
    const at = new Date("2026-10-23T12:00:00Z");
    const r = on(mock, G, "POST", `${V}/PAGE1/feed`, 200, { id: "PAGE1_222" });
    const out = await fb.publish(
      fbAc(),
      { text: "Read this", link: "https://example.com" },
      { scheduleAt: at, now },
    );
    expect(r[0].body).toMatchObject({
      message: "Read this",
      link: "https://example.com",
      published: "false",
      scheduled_publish_time: String(at.getTime() / 1000),
    });
    expect(out.scheduledRemote).toBe(true);
    expect(canNativeSchedule({ text: "x" }, new Date(now.getTime() + 5 * 60_000), now)).toBe(false);
    expect(canNativeSchedule({ text: "x" }, new Date(now.getTime() + 31 * 86400_000), now)).toBe(
      false,
    );
    await expect(
      fb.publish(fbAc(), { text: "x" }, { scheduleAt: new Date(now.getTime() + 60_000), now }),
    ).rejects.toMatchObject({ kind: "invalid" });
  });

  it("publishes a photo by URL with a caption, and a local photo as multipart", async () => {
    const r = on(
      mock,
      G,
      "POST",
      `${V}/PAGE1/photos`,
      200,
      { id: "PH1", post_id: "PAGE1_333" },
      { times: 2 },
    );
    const out = await fb.publish(fbAc(), {
      text: "Pic",
      media: [{ type: "image", url: "https://cdn.example/a.jpg" }],
    });
    expect(r[0].body).toEqual({ url: "https://cdn.example/a.jpg", caption: "Pic" });
    expect(out.externalId).toBe("PAGE1_333");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "us-media-"));
    const file = path.join(dir, "local.png");
    fs.writeFileSync(file, crypto.randomBytes(64));
    await fb.publish(fbAc(), { text: "Local", media: [{ type: "image", path: file }] });
    const raw = Buffer.from(r[1].rawBody).toString("utf8");
    expect(String(r[1].headers["content-type"] ?? r[1].headers["Content-Type"] ?? "")).toContain(
      "multipart/form-data",
    );
    expect(raw).toContain('name="source"; filename="local.png"');
    expect(raw).toContain('name="caption"');
  });

  it("publishes a multi-photo post with attached_media", async () => {
    let n = 0;
    on(mock, G, "POST", `${V}/PAGE1/photos`, 200, () => ({ id: `P${++n}` }), { times: 2 });
    const feed = on(mock, G, "POST", `${V}/PAGE1/feed`, 200, { id: "PAGE1_444" });
    await fb.publish(fbAc(), {
      text: "Two",
      media: [
        { type: "image", url: "https://c/1.jpg" },
        { type: "image", url: "https://c/2.jpg" },
      ],
    });
    expect(feed[0].body).toMatchObject({
      message: "Two",
      "attached_media[0]": '{"media_fbid":"P1"}',
      "attached_media[1]": '{"media_fbid":"P2"}',
    });
  });

  it("rejects empty posts and unusable video combinations before calling Meta", async () => {
    expect(fb.validate({ text: "" })).toHaveLength(1);
    expect(fb.validate({ text: "", media: [{ type: "video", url: "https://c/v.mp4" }] })).toEqual(
      [],
    );
    expect(
      fb.validate({
        text: "x",
        media: [
          { type: "video", url: "https://c/a.mp4" },
          { type: "video", url: "https://c/b.mp4" },
        ],
      }),
    ).toEqual(["A Facebook post can carry one video."]);
    expect(
      fb.validate({
        text: "x",
        media: [
          { type: "video", url: "https://c/a.mp4" },
          { type: "image", url: "https://c/a.jpg" },
        ],
      }),
    ).toEqual(["A Facebook video post can't also carry photos. Post the video on its own."]);
    expect(
      fb.validate({
        text: "x",
        link: "https://e.com",
        media: [{ type: "video", url: "https://c/a.mp4" }],
      }),
    ).toEqual(["A Facebook video post can't carry a link. Put the link in the text instead."]);
    expect(fb.validate({ text: "x", media: [{ type: "video" }] })).toEqual([
      "The video needs a public URL or a local file path.",
    ]);
    expect(fb.validate({ text: "x", media: [{ type: "image" }] })).toEqual([
      "Each photo needs a URL or a local file path.",
    ]);
    await expect(
      fb.publish(fbAc(), {
        text: "x",
        media: [
          { type: "video", url: "https://c/v.mp4" },
          { type: "image", url: "https://c/v.jpg" },
        ],
      }),
    ).rejects.toMatchObject({ kind: "invalid" });
    expect(calls).toHaveLength(0);
  });

  it("maps rate limiting and expired tokens", async () => {
    on(mock, G, "POST", `${V}/PAGE1/feed`, 400, {
      error: { message: "Application request limit reached", code: 4 },
    });
    await expect(fb.publish(fbAc(), { text: "x" })).rejects.toMatchObject({
      kind: "rate_limit",
      code: 4,
    });
    on(mock, G, "POST", `${V}/PAGE1/feed`, 400, {
      error: { message: "Error validating access token", code: 190, error_subcode: 467 },
    });
    await expect(fb.publish(fbAc(), { text: "x" })).rejects.toMatchObject({ kind: "auth" });
  });

  it("reads Page posts, visitor posts, tagged posts, comments and replies into inbox items", async () => {
    const feed = on(mock, G, "GET", `${V}/PAGE1/feed`, 200, {
      data: [
        {
          id: "PAGE1_1",
          message: "post",
          created_time: "2026-10-20T10:00:00+0000",
          permalink_url: "https://www.facebook.com/acmeco/posts/1",
          full_picture: "https://scontent.example/p1.jpg",
          from: { id: "PAGE1", name: "Acme Co" },
          comments: { data: [], summary: { total_count: 2 } },
        },
        {
          id: "PAGE1_2",
          message: "Do you ship to Canada?",
          created_time: "2026-10-20T09:00:00+0000",
          from: { id: "U7", name: "Visitor" },
          comments: { data: [], summary: { total_count: 0 } },
        },
        { id: "PAGE1_3", message: "scheduled", is_published: false, from: { id: "PAGE1" } },
      ],
    });
    on(mock, G, "GET", `${V}/PAGE1_1/comments`, 200, {
      data: [
        {
          id: "C1",
          from: { id: "U9", name: "Fan" },
          message: "Love it",
          created_time: "2026-10-20T11:00:00+0000",
          comments: {
            data: [
              { id: "C1R1", from: { id: "PAGE1", name: "Acme Co" }, message: "thanks" },
              { id: "C1R2", from: { id: "U8", name: "Other" }, message: "+1" },
            ],
          },
        },
      ],
    });
    on(mock, G, "GET", `${V}/PAGE1/tagged`, 200, {
      data: [
        { id: "PAGE1_2", message: "dup of a visitor post" },
        {
          id: "U5_9",
          message: "Great coffee at @Acme Co",
          created_time: "2026-10-19T08:00:00+0000",
        },
      ],
    });
    const { items, skipped } = await fb.fetchInbox(fbAc());
    expect(skipped).toEqual([]);
    expect(feed[0].query.fields).toContain("comments.limit(0).summary(true)");
    expect(items.map((i) => [i.type, i.externalId, i.parentExternalId, i.isOwn])).toEqual([
      ["post", "PAGE1_1", null, true],
      ["comment", "C1", null, false],
      ["reply", "C1R1", "C1", true],
      ["reply", "C1R2", "C1", false],
      ["post", "PAGE1_2", null, false],
      ["mention", "U5_9", null, false],
    ]);
    expect(items[0]).toMatchObject({
      commentCount: 2,
      mediaUrl: "https://scontent.example/p1.jpg",
      permalink: "https://www.facebook.com/acmeco/posts/1",
    });
    expect(items[1]).toMatchObject({
      author: "Fan",
      postExternalId: "PAGE1_1",
      receivedAt: "2026-10-20T11:00:00.000Z",
    });
    expect(items[4]).toMatchObject({ author: "Visitor", postExternalId: "PAGE1_2" });
    // `from` may be missing on other people's posts: still "not own".
    expect(items[5]).toMatchObject({ author: null, isOwn: false, postExternalId: "U5_9" });
  });

  it("skips the tagged read when the permission is missing", async () => {
    on(mock, G, "GET", `${V}/PAGE1/feed`, 200, { data: [] });
    on(mock, G, "GET", `${V}/PAGE1/tagged`, 403, {
      error: {
        code: 10,
        message: "(#10) This endpoint requires the 'pages_read_user_content' permission",
      },
    });
    const { items, skipped } = await fb.fetchInbox(fbAc());
    expect(items).toEqual([]);
    expect(skipped).toEqual([expect.objectContaining({ what: "tagged" })]);
  });

  it("replies to a comment as the Page", async () => {
    const r = on(mock, G, "POST", `${V}/C1/comments`, 200, { id: "C1_REPLY" });
    expect(await fb.reply(fbAc(), { externalId: "C1" }, "Thank you!")).toEqual({
      externalId: "C1_REPLY",
    });
    expect(r[0].body).toEqual({ message: "Thank you!" });
  });

  it("fetches daily insights and skips metrics Meta rejects", async () => {
    let call = 0;
    on(mock, G, "GET", `${V}/PAGE1/insights`, 400, {
      error: { code: 100, message: "(#100) The value must be a valid insights metric" },
    });
    on(
      mock,
      G,
      "GET",
      `${V}/PAGE1/insights`,
      200,
      (u) => {
        call++;
        const m = u.searchParams.get("metric");
        return {
          data: [
            {
              name: m,
              period: "day",
              values: [{ value: 10 * call, end_time: "2026-10-21T07:00:00+0000" }],
            },
          ],
        };
      },
      { times: 3 },
    );
    on(mock, G, "GET", `${V}/PAGE1/insights`, 400, {
      error: { code: 100, message: "invalid metric" },
    });
    const res = await fb.fetchMetrics(fbAc(), {
      since: "2026-10-20T00:00:00Z",
      until: "2026-10-21T00:00:00Z",
    });
    expect(res.snapshots).toHaveLength(3);
    expect(res.snapshots[0]).toMatchObject({
      targetType: "account",
      metric: "page_media_view",
      date: "2026-10-21",
      value: 10,
    });
    expect(res.skipped).toEqual(["page_follows"]);
  });
});

describe("facebook page videos", () => {
  const VID = "https://cdn.example/clip.mp4";
  const localVideo = (bytes) => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "us-fbvid-")), "clip.mp4");
    fs.writeFileSync(file, bytes);
    return file;
  };
  const statusOk = () =>
    on(mock, G, "GET", `${V}/VID1`, 200, {
      status: { video_status: "processing", uploading_phase: { status: "complete" } },
    });

  it("publishes a video by file_url with the text as description and reads the permalink", async () => {
    const r = on(mock, G, "POST", `${V}/PAGE1/videos`, 200, { id: "VID1" });
    const st = statusOk();
    const pl = on(mock, G, "GET", `${V}/VID1`, 200, { permalink_url: "/PAGE1/videos/VID1/" });
    const out = await fb.publish(fbAc(), { text: "Watch", media: [{ type: "video", url: VID }] });
    expect(r[0].body).toEqual({ file_url: VID, description: "Watch" });
    expect(r[0].query.appsecret_proof).toBe(appSecretProof("PAGETOKEN", "APPSECRET"));
    expect(st[0].query.fields).toBe("status");
    expect(pl).toHaveLength(1);
    expect(out).toEqual({
      externalId: "VID1",
      url: "https://www.facebook.com/PAGE1/videos/VID1/",
      scheduledRemote: false,
    });
  });

  it("falls back to facebook.com/{video-id} when the permalink can't be read", async () => {
    on(mock, G, "POST", `${V}/PAGE1/videos`, 200, { id: "VID1" });
    on(mock, G, "GET", `${V}/VID1`, 500, { error: { message: "boom", code: 2 } }, { times: 2 });
    const out = await fb.publish(fbAc(), { media: [{ type: "video", url: VID }] });
    expect(out).toMatchObject({ externalId: "VID1", url: "https://www.facebook.com/VID1" });
  });

  it("natively schedules a file_url video with published=false and scheduled_publish_time", async () => {
    const now = new Date("2026-12-16T12:00:00Z");
    const at = new Date("2026-12-18T12:00:00Z");
    const r = on(mock, G, "POST", `${V}/PAGE1/videos`, 200, { id: "VID1" });
    statusOk();
    const out = await fb.publish(
      fbAc(),
      { text: "Soon", media: [{ type: "video", url: VID }] },
      { scheduleAt: at, now },
    );
    expect(r[0].body).toEqual({
      file_url: VID,
      description: "Soon",
      published: "false",
      scheduled_publish_time: String(at.getTime() / 1000),
    });
    expect(out).toEqual({
      externalId: "VID1",
      url: "https://www.facebook.com/VID1",
      scheduledRemote: true,
    });
    // No permalink read for a video that isn't live yet: only the status read happened.
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(1);
  });

  it("decides native scheduling for videos: only when Facebook can fetch the file", () => {
    const now = new Date("2026-12-16T12:00:00Z");
    const at = new Date(now.getTime() + 86400_000);
    expect(canNativeSchedule({ media: [{ type: "video", url: VID }] }, at, now)).toBe(true);
    // an uploaded file needs a public media link; a bare local path never qualifies
    expect(canNativeSchedule({ media: [{ type: "video", mediaId: "m1" }] }, at, now)).toBe(false);
    expect(
      canNativeSchedule({ media: [{ type: "video", mediaId: "m1" }] }, at, now, {
        publicMedia: true,
      }),
    ).toBe(true);
    expect(
      canNativeSchedule({ media: [{ type: "video", path: "/x/v.mp4" }] }, at, now, {
        publicMedia: true,
      }),
    ).toBe(false);
    expect(
      canNativeSchedule({ link: "https://e.com", media: [{ type: "video", url: VID }] }, at, now),
    ).toBe(false);
    // the 10 minute and 30 day window still applies
    expect(
      canNativeSchedule(
        { media: [{ type: "video", url: VID }] },
        new Date(now.getTime() + 60_000),
        now,
      ),
    ).toBe(false);
    expect(
      canNativeSchedule(
        { media: [{ type: "video", url: VID }] },
        new Date(now.getTime() + 31 * 86400_000),
        now,
      ),
    ).toBe(false);
    // photos and text are unchanged
    expect(canNativeSchedule({ media: [{ type: "image", url: "https://c/a.jpg" }] }, at, now)).toBe(
      true,
    );
    expect(canNativeSchedule({ text: "x" }, at, now)).toBe(true);
    expect(
      canNativeSchedule(
        {
          media: [
            { type: "video", url: VID },
            { type: "image", url: "https://c/a.jpg" },
          ],
        },
        at,
        now,
      ),
    ).toBe(false);
  });

  it("refuses to schedule a local-file video (it would need the chunked upload)", async () => {
    const file = localVideo(Buffer.alloc(100, 1));
    const now = new Date("2026-12-16T12:00:00Z");
    await expect(
      fb.publish(
        fbAc(),
        { media: [{ type: "video", path: file }] },
        { scheduleAt: new Date(now.getTime() + 86400_000), now },
      ),
    ).rejects.toMatchObject({ kind: "invalid" });
    expect(calls).toHaveLength(0);
  });

  it("uploads a local file in the byte ranges Meta asks for, then finishes with the description", async () => {
    const bytes = crypto.randomBytes(2500);
    const file = localVideo(bytes);
    // The mock matches by method + path, so the phases are answered in call order.
    const rounds = [
      { start_offset: "1000", end_offset: "2000" },
      { start_offset: "2000", end_offset: "2500" },
      { start_offset: "2500", end_offset: "2500" },
    ];
    let n = 0;
    const all = on(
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
            end_offset: "1000",
          };
        if (n <= 4) return rounds[n - 2];
        return { success: true };
      },
      { times: 5 },
    );
    on(mock, G, "GET", `${V}/VID9`, 200, {
      permalink_url: "https://www.facebook.com/PAGE1/videos/VID9/",
    });
    const out = await fb.publish(fbAc(), {
      text: "Local clip",
      media: [{ type: "video", path: file }],
    });
    expect(all).toHaveLength(5);
    expect(all[0].body).toEqual({ upload_phase: "start", file_size: "2500" });
    const part = (i) => Buffer.from(all[i].rawBody).toString("latin1");
    expect(String(all[1].headers["content-type"])).toContain("multipart/form-data");
    expect(part(1)).toContain('name="upload_phase"');
    expect(part(1)).toContain("transfer");
    expect(part(1)).toContain('name="upload_session_id"');
    expect(part(1)).toContain('name="start_offset"');
    expect(part(1)).toContain('name="video_file_chunk"; filename="clip.mp4"');
    // the chunks together are exactly the file
    const chunkOf = (i) => {
      const raw = Buffer.from(all[i].rawBody);
      const head = raw.indexOf(Buffer.from("\r\n\r\n", "latin1"), raw.indexOf("video_file_chunk"));
      const end = raw.lastIndexOf(Buffer.from("\r\n--", "latin1"));
      return raw.subarray(head + 4, end);
    };
    expect(Buffer.concat([chunkOf(1), chunkOf(2), chunkOf(3)]).equals(bytes)).toBe(true);
    expect(all[4].body).toEqual({
      upload_phase: "finish",
      upload_session_id: "S1",
      description: "Local clip",
    });
    expect(out).toEqual({
      externalId: "VID9",
      url: "https://www.facebook.com/PAGE1/videos/VID9/",
      scheduledRemote: false,
    });
  });

  it("falls back from a rejected file_url to the chunked upload of the local file", async () => {
    const file = localVideo(Buffer.alloc(300, 7));
    let n = 0;
    const all = on(
      mock,
      G,
      "POST",
      `${V}/PAGE1/videos`,
      200,
      () => {
        n++;
        if (n === 1)
          return { error: { message: "Unable to fetch video file from URL.", code: 389 } };
        if (n === 2)
          return {
            upload_session_id: "S2",
            video_id: "VID3",
            start_offset: "0",
            end_offset: "300",
          };
        if (n === 3) return { start_offset: "300", end_offset: "300" };
        return { success: true };
      },
      { times: 4 },
    );
    on(mock, G, "GET", `${V}/VID3`, 404, {});
    const out = await fb.publish(fbAc(), {
      text: "x",
      media: [{ type: "video", url: "https://pub.example/m/t/video.mp4", path: file }],
    });
    expect(all[0].body).toMatchObject({ file_url: "https://pub.example/m/t/video.mp4" });
    expect(all[1].body).toEqual({ upload_phase: "start", file_size: "300" });
    expect(out.externalId).toBe("VID3");
  });

  it("does not hide errors: a rejected URL with no local file, auth and permission errors", async () => {
    on(mock, G, "POST", `${V}/PAGE1/videos`, 400, {
      error: { message: "Unable to fetch video file from URL.", code: 389 },
    });
    await expect(
      fb.publish(fbAc(), { media: [{ type: "video", url: VID }] }),
    ).rejects.toMatchObject({ kind: "invalid", code: 389 });
    on(mock, G, "POST", `${V}/PAGE1/videos`, 403, {
      error: { message: "(#200) Permissions error", code: 200 },
    });
    const file = localVideo(Buffer.alloc(10, 1));
    // a permission error is not retried as an upload
    await expect(
      fb.publish(fbAc(), { media: [{ type: "video", url: VID, path: file }] }),
    ).rejects.toMatchObject({ kind: "permission" });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(2);
  });

  it("keeps Meta's error body (masked, at most 500 characters) on the ProviderError", async () => {
    on(mock, G, "POST", `${V}/PAGE1/videos`, 400, {
      error: { code: 100, access_token: "EAAB" + "z".repeat(40), message: "x".repeat(900) },
    });
    const err = await fb.publish(fbAc(), { media: [{ type: "video", url: VID }] }).catch((e) => e);
    expect(err.status).toBe(400);
    expect(err.responseBody.length).toBeLessThanOrEqual(503);
    expect(err.responseBody).toContain("REDACTED");
    expect(err.responseBody).not.toContain("EAAB");
    expect(err.message).not.toContain("EAAB");
  });

  it("gives a Graph error that arrives with HTTP 200 the same masked, trimmed body", async () => {
    on(mock, G, "POST", `${V}/PAGE1/videos`, 200, {
      error: { code: 100, access_token: "EAAB" + "z".repeat(40), message: "y".repeat(900) },
    });
    const err = await fb.publish(fbAc(), { media: [{ type: "video", url: VID }] }).catch((e) => e);
    expect(err.status).toBe(200);
    expect(err.responseBody.length).toBeLessThanOrEqual(503);
    expect(err.responseBody).toContain("REDACTED");
    expect(err.responseBody).not.toContain("EAAB");
    expect(err.message).not.toContain("EAAB");
  });

  it("fails the post with Meta's message when the video status reports an error", async () => {
    on(mock, G, "POST", `${V}/PAGE1/videos`, 200, { id: "VID1" });
    on(mock, G, "GET", `${V}/VID1`, 200, {
      status: {
        video_status: "error",
        processing_phase: { status: "error", error: { message: "Resolution too low." } },
      },
    });
    await expect(fb.publish(fbAc(), { media: [{ type: "video", url: VID }] })).rejects.toThrow(
      /Resolution too low/,
    );
  });

  it("waits while the upload is in progress, then carries on", async () => {
    on(mock, G, "POST", `${V}/PAGE1/videos`, 200, { id: "VID1" });
    let i = 0;
    on(
      mock,
      G,
      "GET",
      `${V}/VID1`,
      200,
      () =>
        ++i < 3
          ? { status: { video_status: "uploading", uploading_phase: { status: "in_progress" } } }
          : i === 3
            ? { status: { video_status: "processing", uploading_phase: { status: "complete" } } }
            : { permalink_url: "/PAGE1/videos/VID1/" },
      { times: 4 },
    );
    const sleeps = [];
    const out = await fb.publish(
      fbAc(),
      { media: [{ type: "video", url: VID }] },
      { sleep: async (ms) => sleeps.push(ms) },
    );
    expect(sleeps).toEqual([5000, 5000]);
    expect(out.url).toBe("https://www.facebook.com/PAGE1/videos/VID1/");
  });

  it("resolves the stored video id to {page}_{video} for post insights when the photo lookup fails", async () => {
    on(mock, G, "GET", `${V}/VID1`, 400, {
      error: { message: "Tried accessing nonexisting field", code: 100 },
    });
    expect(await resolvePagePostId(fbAc(), "VID1")).toBe("PAGE1_VID1");
    expect(await resolvePagePostId(fbAc(), "PAGE1_77")).toBe("PAGE1_77");
  });
});

describe("instagram", () => {
  const limitOk = () =>
    on(mock, G, "GET", `${V}/IG1/content_publishing_limit`, 200, {
      data: [{ quota_usage: 3, config: { quota_total: 100, quota_duration: 86400 } }],
    });

  it("publishes an image: checks the limit, creates a container, waits, publishes", async () => {
    const lim = limitOk();
    const create = on(mock, G, "POST", `${V}/IG1/media`, 200, { id: "CONT1" });
    on(mock, G, "GET", `${V}/CONT1`, 200, { status_code: "FINISHED" });
    const pub = on(mock, G, "POST", `${V}/IG1/media_publish`, 200, { id: "MEDIA1" });
    on(mock, G, "GET", `${V}/MEDIA1`, 200, { permalink: "https://www.instagram.com/p/abc/" });
    const out = await ig.publish(
      igAc(),
      { text: "Caption", media: [{ type: "image", url: "https://cdn.example/a.jpg" }] },
      { sleep: noSleep },
    );
    expect(lim[0].query.fields).toBe("quota_usage,config");
    expect(create[0].body).toEqual({ caption: "Caption", image_url: "https://cdn.example/a.jpg" });
    expect(pub[0].body).toEqual({ creation_id: "CONT1" });
    expect(out).toMatchObject({ externalId: "MEDIA1", url: "https://www.instagram.com/p/abc/" });
  });

  it("refuses to publish when the 24h publishing quota is used up", async () => {
    on(mock, G, "GET", `${V}/IG1/content_publishing_limit`, 200, {
      data: [{ quota_usage: 100, config: { quota_total: 100, quota_duration: 86400 } }],
    });
    await expect(
      ig.publish(
        igAc(),
        { media: [{ type: "image", url: "https://c/a.jpg" }] },
        { sleep: noSleep },
      ),
    ).rejects.toMatchObject({ kind: "quota" });
    mock.assertDone();
  });

  it("publishes a carousel of child containers", async () => {
    limitOk();
    let n = 0;
    const create = on(mock, G, "POST", `${V}/IG1/media`, 200, () => ({ id: `C${++n}` }), {
      times: 3,
    });
    on(mock, G, "GET", `${V}/C1`, 200, { status_code: "FINISHED" });
    on(mock, G, "GET", `${V}/C2`, 200, { status_code: "FINISHED" });
    on(mock, G, "GET", `${V}/C3`, 200, { status_code: "FINISHED" });
    on(mock, G, "POST", `${V}/IG1/media_publish`, 200, { id: "M2" });
    on(mock, G, "GET", `${V}/M2`, 200, { permalink: "https://www.instagram.com/p/c/" });
    await ig.publish(
      igAc(),
      {
        text: "Set",
        media: [
          { type: "image", url: "https://c/1.jpg" },
          { type: "video", url: "https://c/2.mp4" },
        ],
      },
      { sleep: noSleep },
    );
    expect(create[0].body).toMatchObject({
      is_carousel_item: "true",
      image_url: "https://c/1.jpg",
    });
    expect(create[1].body).toMatchObject({
      is_carousel_item: "true",
      media_type: "VIDEO",
      video_url: "https://c/2.mp4",
    });
    expect(create[2].body).toEqual({ media_type: "CAROUSEL", children: "C1,C2", caption: "Set" });
  });

  it("uploads a local reel with the resumable upload and polls until FINISHED", async () => {
    limitOk();
    const create = on(mock, G, "POST", `${V}/IG1/media`, 200, { id: "R1" });
    const up = on(mock, "https://rupload.facebook.com", "POST", "/ig-api-upload/v26.0/R1", 200, {
      success: true,
      message: "Upload successful.",
    });
    const st = on(
      mock,
      G,
      "GET",
      `${V}/R1`,
      200,
      (() => {
        let i = 0;
        return () => ({ status_code: ++i < 3 ? "IN_PROGRESS" : "FINISHED" });
      })(),
      { times: 3 },
    );
    on(mock, G, "POST", `${V}/IG1/media_publish`, 200, { id: "M3" });
    on(mock, G, "GET", `${V}/M3`, 500, {});
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "us-reel-")), "clip.mp4");
    fs.writeFileSync(file, Buffer.alloc(1234, 1));
    const sleeps = [];
    const out = await ig.publish(
      igAc(),
      { text: "Reel", media: [{ type: "video", path: file }] },
      { sleep: async (ms) => sleeps.push(ms) },
    );
    expect(create[0].body).toMatchObject({
      media_type: "REELS",
      upload_type: "resumable",
      caption: "Reel",
    });
    expect(up[0].headers.authorization).toBe("OAuth PAGETOKEN");
    expect(up[0].headers.offset).toBe("0");
    expect(up[0].headers.file_size).toBe("1234");
    expect(st).toHaveLength(3);
    expect(sleeps).toEqual([60000, 60000]);
    expect(out).toMatchObject({ externalId: "M3", url: null });
  });

  it("tags a rejected (4xx) resumable upload so the publisher can fall back to a public link", async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "us-reel-")), "clip.mp4");
    fs.writeFileSync(file, Buffer.alloc(100, 1));
    for (const [status, fallback] of [
      [400, "public_link"],
      [403, "public_link"],
      [429, undefined],
      [500, undefined],
    ]) {
      limitOk();
      on(mock, G, "POST", `${V}/IG1/media`, 200, { id: "R" + status });
      on(mock, "https://rupload.facebook.com", "POST", `/ig-api-upload/v26.0/R${status}`, status, {
        debug_info: { message: "nope" },
      });
      const err = await ig
        .publish(igAc(), { media: [{ type: "video", path: file }] }, { sleep: async () => {} })
        .catch((e) => e);
      expect(err.status).toBe(status);
      expect(err.fallback).toBe(fallback);
      expect(err.responseBody).toContain("nope");
    }
  });

  it("fails on container ERROR and on processing timeout", async () => {
    limitOk();
    on(mock, G, "POST", `${V}/IG1/media`, 200, { id: "E1" });
    on(mock, G, "GET", `${V}/E1`, 200, {
      status_code: "ERROR",
      status: "Error: media type not supported",
    });
    await expect(
      ig.publish(
        igAc(),
        { media: [{ type: "image", url: "https://c/a.jpg" }] },
        { sleep: noSleep },
      ),
    ).rejects.toMatchObject({ kind: "invalid" });
    limitOk();
    on(mock, G, "POST", `${V}/IG1/media`, 200, { id: "T1" });
    on(mock, G, "GET", `${V}/T1`, 200, { status_code: "IN_PROGRESS" }, { times: 5 });
    await expect(
      ig.publish(
        igAc(),
        { media: [{ type: "video", url: "https://c/v.mp4" }] },
        { sleep: noSleep },
      ),
    ).rejects.toMatchObject({ kind: "server" });
  });

  it("rejects images from a file path (they must be uploaded or a public URL)", () => {
    expect(
      ig.validate({ media: [{ type: "image", path: "C:\\Users\\alex\\pic.jpg" }] })[0],
    ).toContain("upload it to Unified Social");
  });

  it("not-public messages offer both options: internet mode, or your own public https URL", () => {
    const img = {
      type: "image",
      mediaId: "med_" + "a".repeat(24),
      mimeType: "image/jpeg",
      size: 9,
    };
    for (const msg of [
      ig.validate({ media: [img] }, { publicMedia: false })[0],
      ig.validate({ media: [{ type: "image", path: "/x.jpg" }] })[0],
      ig.validate(
        { media: [{ type: "video", mediaId: "med_" + "b".repeat(24), path: "/v.mp4" }] },
        { publicMedia: false, connector: "instagram_login" },
      )[0],
    ]) {
      expect(msg).toContain("internet mode");
      expect(msg).toContain("public https URL");
      expect(msg).toContain("(2)");
    }
    // Media that is already a public URL never triggers it, public hosting or not.
    expect(
      ig.validate(
        {
          media: [
            { type: "image", url: "https://cdn.example/a.jpg" },
            { type: "video", url: "https://cdn.example/b.mp4" },
          ],
        },
        { publicMedia: false, connector: "instagram_login" },
      ),
    ).toEqual([]);
  });

  it("uploaded images need public hosting; JPEG/PNG only; 8 MB; reel length and size", () => {
    const img = (o = {}) => ({
      type: "image",
      mediaId: "med_" + "a".repeat(24),
      mimeType: "image/jpeg",
      size: 1000,
      ...o,
    });
    expect(ig.validate({ media: [img()] }, { publicMedia: true })).toEqual([]);
    expect(ig.validate({ media: [img({ mimeType: "image/png" })] }, { publicMedia: true })).toEqual(
      [],
    );
    expect(ig.validate({ media: [img()] }, { publicMedia: false })[0]).toContain(
      "isn't publicly hosted",
    );
    expect(
      ig.validate({ media: [img({ mimeType: "image/webp" })] }, { publicMedia: true })[0],
    ).toContain("only accepts JPEG");
    expect(
      ig.validate({ media: [img({ size: 9 * 1024 * 1024 })] }, { publicMedia: true })[0],
    ).toContain("8 MB");
    const vid = (o = {}) => ({
      type: "video",
      mediaId: "med_" + "b".repeat(24),
      path: "/x.mp4",
      size: 1000,
      durationMs: 10_000,
      ...o,
    });
    expect(ig.validate({ media: [vid()] }, { publicMedia: false })).toEqual([]);
    expect(
      ig.validate({ media: [vid()] }, { publicMedia: false, connector: "instagram_login" })[0],
    ).toContain("Instagram Login");
    expect(
      ig.validate({ media: [vid()] }, { publicMedia: true, connector: "instagram_login" }),
    ).toEqual([]);
    expect(ig.validate({ media: [vid({ durationMs: 1000 })] }, {})[0]).toContain(
      "at least 3 seconds",
    );
    expect(ig.validate({ media: [vid({ size: 301 * 1024 * 1024 })] }, {})[0]).toContain("300 MB");
  });

  it("reads comments + replies and replies to the top-level comment", async () => {
    on(mock, G, "GET", `${V}/IG1/media`, 200, {
      data: [
        {
          id: "M1",
          caption: "c",
          timestamp: "2026-10-20T10:00:00+0000",
          permalink: "https://www.instagram.com/p/x/",
          comments_count: 2,
        },
        { id: "M0", comments_count: 0 },
      ],
    });
    on(mock, G, "GET", `${V}/M1/comments`, 200, {
      data: [
        {
          id: "IC1",
          text: "nice",
          username: "fan1",
          timestamp: "2026-10-20T11:00:00+0000",
          replies: {
            data: [
              { id: "IC1R", text: "ty", username: "AlexBrand" },
              { id: "IC1R2", text: "agree", username: "fan2" },
            ],
          },
        },
      ],
    });
    const { items } = await ig.fetchInbox(igAc());
    expect(items.map((i) => [i.type, i.externalId, i.isOwn])).toEqual([
      ["post", "M1", true],
      ["comment", "IC1", false],
      ["reply", "IC1R", true], // the account's own reply, kept for the thread
      ["reply", "IC1R2", false],
      ["post", "M0", true],
    ]);
    expect(items[0]).toMatchObject({ commentCount: 2, postExternalId: "M1", text: "c" });
    const r = on(mock, G, "POST", `${V}/IC1/replies`, 200, { id: "MYREPLY" });
    await ig.reply(igAc(), items[3], "Thanks!");
    expect(r[0].body).toEqual({ message: "Thanks!" });
  });

  it("fetches reach (time series) and total_value insights", async () => {
    on(
      mock,
      G,
      "GET",
      `${V}/IG1/insights`,
      200,
      (u) =>
        u.searchParams.get("metric") === "reach"
          ? {
              data: [
                {
                  name: "reach",
                  period: "day",
                  values: [{ value: 50, end_time: "2026-10-21T07:00:00+0000" }],
                },
              ],
            }
          : {
              data: [
                { name: "views", total_value: { value: 120 } },
                { name: "likes", total_value: { value: 7 } },
              ],
            },
      { times: 2 },
    );
    on(mock, G, "GET", `${V}/IG1`, 200, { followers_count: 3812, media_count: 410, id: "IG1" });
    const res = await ig.fetchMetrics(igAc(), {
      since: "2026-10-20T00:00:00Z",
      until: "2026-10-21T00:00:00Z",
    });
    expect(res.snapshots).toEqual([
      { targetType: "account", metric: "reach", date: "2026-10-21", value: 50 },
      { targetType: "account", metric: "views", date: "2026-10-20", value: 120 },
      { targetType: "account", metric: "likes", date: "2026-10-20", value: 7 },
      { targetType: "account", metric: "followers", date: "2026-10-21", value: 3812 },
      { targetType: "account", metric: "media_count", date: "2026-10-21", value: 410 },
    ]);
  });

  it("skips the point-in-time follower read during a history backfill", async () => {
    on(mock, G, "GET", `${V}/IG1/insights`, 200, { data: [] }, { times: 2 });
    const res = await ig.fetchMetrics(igAc(), {
      since: "2026-09-20T00:00:00Z",
      until: "2026-09-21T00:00:00Z",
      history: true,
    });
    expect(res.snapshots).toEqual([]);
  });

  it("keeps the insights when the follower read fails", async () => {
    on(
      mock,
      G,
      "GET",
      `${V}/IG1/insights`,
      200,
      { data: [{ name: "views", total_value: { value: 5 } }] },
      { times: 2 },
    );
    on(mock, G, "GET", `${V}/IG1`, 500, { error: { message: "boom", code: 2 } });
    const res = await ig.fetchMetrics(igAc(), {
      since: "2026-10-20T00:00:00Z",
      until: "2026-10-21T00:00:00Z",
    });
    expect(res.snapshots.some((s) => s.metric === "views")).toBe(true);
    expect(res.skipped).toContain("followers_count");
  });
});
