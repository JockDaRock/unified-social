import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";
import { buildMp4 } from "../../../test-support/mp4.js";

const host = "127.0.0.1:4777";
const API = "https://open.tiktokapis.com";
const DIRECT_SCOPES = "user.info.basic,video.upload,video.list,video.publish";
let ctx, app, mock, owner, agent, svc, accountId;

const creatorInfo = {
  data: {
    creator_avatar_url: "https://p16.example/a.jpg",
    creator_username: "acmedev",
    creator_nickname: "Acme Dev",
    privacy_level_options: ["FOLLOWER_OF_CREATOR", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"],
    comment_disabled: false,
    duet_disabled: false,
    stitch_disabled: true,
    max_video_post_duration_sec: 600,
  },
  error: { code: "ok", message: "", log_id: "L" },
};

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-ttd-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
  svc.apps.putApp("tiktok", { clientId: "aw12345678", clientSecret: "TTSECRET" });
  const future = new Date(Date.now() + 3600_000).toISOString();
  accountId = Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, refresh_token_ref, token_expires_at, developer_app_id, workspace_id, connector, meta, scopes, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'connected')",
      )
      .run(
        "tiktok",
        "openid1",
        "acmedev",
        "Acme Dev",
        ctx.vault.put("TTAT"),
        ctx.vault.put("TTRT"),
        future,
        svc.apps.row("tiktok").id,
        1,
        "tiktok",
        JSON.stringify({ openId: "openid1" }),
        DIRECT_SCOPES,
      ).lastInsertRowid,
  );
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });
const account = async () =>
  (await inject(owner, "GET", "/v1/accounts")).json().find((a) => a.id === accountId);

async function uploadVideo() {
  const up = await app.inject({
    method: "POST",
    url: "/v1/media/upload?name=clip.mp4",
    headers: { ...owner, "content-type": "video/mp4" },
    payload: buildMp4({ width: 1080, height: 1920, durationMs: 12_000 }),
  });
  return up.json().mediaId;
}

describe("TikTok posting mode setting", () => {
  it("defaults to inbox and switches to direct (owner only)", async () => {
    expect((await account()).tiktokPostMode).toMatchObject({ mode: "inbox", requested: "inbox" });
    expect((await account()).tiktokDirectScope).toBe(true);
    const denied = await inject(agent, "PATCH", `/v1/accounts/${accountId}/settings`, {
      tiktokPostMode: "direct",
    });
    expect(denied.statusCode).toBe(403);
    const bad = await inject(owner, "PATCH", `/v1/accounts/${accountId}/settings`, {
      tiktokPostMode: "now",
    });
    expect(bad.statusCode).toBe(400);
    const res = await inject(owner, "PATCH", `/v1/accounts/${accountId}/settings`, {
      tiktokPostMode: "direct",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().tiktokPostMode).toMatchObject({ mode: "direct", fallback: false });
    // stored in meta next to what the connector saved
    const meta = JSON.parse(
      ctx.db.prepare("SELECT meta FROM social_accounts WHERE id = ?").get(accountId).meta,
    );
    expect(meta).toEqual({ openId: "openid1", tiktokPostMode: "direct" });
  });

  it("blocks Direct Post with a Reconnect message when the sign-in lacks video.publish", async () => {
    ctx.db
      .prepare("UPDATE social_accounts SET scopes = ? WHERE id = ?")
      .run("video.upload", accountId);
    await inject(owner, "PATCH", `/v1/accounts/${accountId}/settings`, {
      tiktokPostMode: "direct",
    });
    const m = (await account()).tiktokPostMode;
    expect(m).toMatchObject({ mode: "direct", requested: "direct", fallback: true, blocked: true });
    expect(m.message).toMatch(/video\.publish/);
  });

  it("asks for video.publish when Direct Post is on for the app", async () => {
    svc.apps.putApp("tiktok", {
      clientId: "aw12345678",
      clientSecret: "TTSECRET",
      extra: { directPost: "on" },
    });
    const start = (await inject(owner, "POST", "/v1/oauth/tiktok/start")).json();
    expect(new URL(start.authorizeUrl).searchParams.get("scope")).toContain("video.publish");
  });
});

describe("Direct Post without video.publish never goes to the inbox", () => {
  it("asks for video.publish by default and when reconnecting a Direct Post account, not when off", async () => {
    const scope = async (method, url) =>
      new URL((await inject(owner, method, url)).json().authorizeUrl).searchParams.get("scope");
    expect(await scope("POST", "/v1/oauth/tiktok/start")).toContain("video.publish");
    svc.apps.putApp("tiktok", {
      clientId: "aw12345678",
      clientSecret: "TTSECRET",
      extra: { directPost: "off" },
    });
    expect(await scope("POST", "/v1/oauth/tiktok/start")).not.toContain("video.publish");
    await inject(owner, "PATCH", `/v1/accounts/` + accountId + "/settings", {
      tiktokPostMode: "direct",
    });
    const rc = await inject(owner, "POST", "/v1/oauth/tiktok/reconnect", { accountId });
    expect(rc.statusCode).toBe(200);
    expect(new URL(rc.json().authorizeUrl).searchParams.get("scope")).toContain("video.publish");
  });

  it("blocks approval and publishing, and calls no inbox endpoint", async () => {
    ctx.db
      .prepare("UPDATE social_accounts SET scopes = ? WHERE id = ?")
      .run("video.upload", accountId);
    await inject(owner, "PATCH", `/v1/accounts/` + accountId + "/settings", {
      tiktokPostMode: "direct",
    });
    const mediaId = await uploadVideo();
    const draft = await inject(agent, "POST", "/v1/posts", {
      content: "Direct please",
      variants: [
        {
          accountId,
          media: [{ type: "video", mediaId }],
          options: { tiktok: { privacyLevel: "SELF_ONLY" } },
        },
      ],
    });
    expect(draft.statusCode).toBe(201);
    const post = draft.json();
    expect(post.variants[0].tiktokPostMode).toMatchObject({ mode: "direct", blocked: true });
    expect(post.variants[0].validation.join(" ")).toMatch(
      /missing video\.publish — click Reconnect/,
    );
    const res = await inject(owner, "POST", `/v1/posts/` + post.id + "/approve", {
      publish: "now",
    });
    expect(res.statusCode).toBe(400);
    const got = (await inject(owner, "GET", `/v1/posts/` + post.id)).json().variants[0];
    expect(got.status).not.toBe("inbox");
    expect(got.publication).toBeFalsy();
  });
});

describe("TikTok Direct Post through the API", () => {
  beforeEach(async () => {
    await inject(owner, "PATCH", `/v1/accounts/${accountId}/settings`, {
      tiktokPostMode: "direct",
    });
  });

  it("returns creator info to agents", async () => {
    on(mock, API, "POST", "/v2/post/publish/creator_info/query/", 200, creatorInfo);
    const res = await inject(agent, "GET", `/v1/accounts/${accountId}/tiktok/creator-info`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      accountId,
      nickname: "Acme Dev",
      privacyLevelOptions: ["FOLLOWER_OF_CREATOR", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"],
      stitchDisabled: true,
      maxVideoPostDurationSec: 600,
    });
  });

  it("blocks approval until a privacy level is chosen, then posts directly", async () => {
    const mediaId = await uploadVideo();
    const draft = await inject(agent, "POST", "/v1/posts", {
      content: "Direct from Unified Social",
      variants: [{ accountId, media: [{ type: "video", mediaId }] }],
    });
    expect(draft.statusCode).toBe(201);
    const post = draft.json();
    expect(post.variants[0].validation).toContain(
      "TikTok Direct Post: choose who can view this post (there is no default).",
    );
    expect(post.variants[0].tiktokPostMode.mode).toBe("direct");
    const early = await inject(owner, "POST", `/v1/posts/${post.id}/approve`, { publish: "now" });
    expect(early.statusCode).toBe(400);

    const edited = await inject(agent, "PATCH", `/v1/posts/${post.id}`, {
      variants: [
        {
          accountId,
          media: [{ type: "video", mediaId }],
          options: {
            tiktok: { privacyLevel: "SELF_ONLY", allowComment: true, allowStitch: true },
          },
        },
      ],
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().variants[0].validation).toEqual([]);

    const ci = on(mock, API, "POST", "/v2/post/publish/creator_info/query/", 200, creatorInfo);
    const init = on(mock, API, "POST", "/v2/post/publish/video/init/", 200, {
      data: { publish_id: "v_pub_7", upload_url: "https://open.tiktokapis.com/v2/upload/d7" },
      error: { code: "ok", message: "" },
    });
    on(mock, API, "PUT", "/v2/upload/d7", 201, {});
    on(mock, API, "POST", "/v2/post/publish/status/fetch/", 200, {
      data: { status: "PUBLISH_COMPLETE" },
      error: { code: "ok", message: "" },
    });
    const published = await inject(owner, "POST", `/v1/posts/${post.id}/approve`, {
      publish: "now",
    });
    expect(published.statusCode).toBe(200);
    expect(ci).toHaveLength(1);
    expect(init[0].body.post_info).toEqual({
      privacy_level: "SELF_ONLY",
      title: "Direct from Unified Social",
      disable_comment: false,
      disable_duet: true,
      disable_stitch: true, // the creator has stitches off
      brand_content_toggle: false,
      brand_organic_toggle: false,
    });
    const got = (await inject(owner, "GET", `/v1/posts/${post.id}`)).json();
    expect(got.status).toBe("published");
    expect(got.variants[0].status).toBe("published");
    // private post: no public post id yet, so the publish id is what we keep
    expect(got.variants[0].publication.external_post_id).toBe("v_pub_7");
    const audit = ctx.db
      .prepare("SELECT detail FROM audit_events WHERE action = 'post.published' ORDER BY id DESC")
      .get();
    expect(JSON.parse(audit.detail)).toMatchObject({
      publishId: "v_pub_7",
      mode: "direct",
      platformStatus: "PUBLISH_COMPLETE",
    });
  });

  it("records TikTok's plain error when the unaudited app posts to a public account", async () => {
    const mediaId = await uploadVideo();
    const post = (
      await inject(agent, "POST", "/v1/posts", {
        content: "x",
        variants: [
          {
            accountId,
            media: [{ type: "video", mediaId }],
            options: { tiktok: { privacyLevel: "SELF_ONLY" } },
          },
        ],
      })
    ).json();
    on(mock, API, "POST", "/v2/post/publish/creator_info/query/", 200, creatorInfo);
    on(mock, API, "POST", "/v2/post/publish/video/init/", 403, {
      error: {
        code: "unaudited_client_can_only_post_to_private_accounts",
        message: "Please review our integration guidelines",
      },
    });
    await inject(owner, "POST", `/v1/posts/${post.id}/approve`, { publish: "now" });
    const got = (await inject(owner, "GET", `/v1/posts/${post.id}`)).json();
    expect(got.variants[0].status).toBe("failed");
    expect(got.variants[0].lastError).toMatch(/must be set to private until the app passes/);
  });
});
