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
const API = "https://www.googleapis.com";
const OAUTH = "https://oauth2.googleapis.com";
const ANALYTICS = "https://youtubeanalytics.googleapis.com";
let ctx, app, mock, owner, agent, svc, accountId;

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-yt-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
  svc.apps.putApp("youtube", {
    clientId: "1234567890-abcdef.apps.googleusercontent.com",
    clientSecret: "test-youtube-client-secret",
  });
  const future = new Date(Date.now() + 3600_000).toISOString();
  accountId = Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, refresh_token_ref, token_expires_at, developer_app_id, workspace_id, connector, meta, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,'connected')",
      )
      .run(
        "youtube",
        "UC123",
        "alex",
        "Alex Rivera",
        ctx.vault.put("YTAT"),
        ctx.vault.put("YTRT"),
        future,
        null,
        1,
        "youtube",
        JSON.stringify({ channelId: "UC123", uploadsPlaylist: "UU123" }),
      ).lastInsertRowid,
  );
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });
const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

describe("YouTube OAuth connect", () => {
  it("starts a loopback 127.0.0.1:4777 flow and connects multiple channels", async () => {
    const start = (await inject(owner, "POST", "/v1/oauth/youtube/start")).json();
    const au = new URL(start.authorizeUrl);
    expect(au.searchParams.get("redirect_uri")).toBe(
      "http://127.0.0.1:4777/v1/oauth/youtube/callback",
    );
    expect(au.searchParams.get("access_type")).toBe("offline");
    expect(au.searchParams.get("prompt")).toBe("consent");
    expect(au.searchParams.get("code_challenge_method")).toBe("S256");
    on(mock, OAUTH, "POST", "/token", 200, {
      access_token: "NEWAT",
      refresh_token: "NEWRT",
      expires_in: 3600,
      scope: "https://www.googleapis.com/auth/youtube.upload",
    });
    on(mock, API, "GET", "/youtube/v3/channels", 200, {
      items: [
        {
          id: "UC1",
          snippet: { title: "Main", customUrl: "@main" },
          contentDetails: { relatedPlaylists: { uploads: "UU1" } },
        },
        {
          id: "UC2",
          snippet: { title: "Brand", customUrl: "@brand" },
          contentDetails: { relatedPlaylists: { uploads: "UU2" } },
        },
      ],
    });
    const cb = await app.inject({
      url: `/v1/oauth/youtube/callback?code=CODE&state=${au.searchParams.get("state")}`,
      headers: { host },
    });
    expect(cb.statusCode).toBe(302);
    const did = new URLSearchParams(cb.headers.location.split("?")[1]).get("discovery");
    const conn = (
      await inject(owner, "POST", `/v1/oauth/discoveries/${did}/connect`, { indexes: [0, 1] })
    ).json();
    expect(conn.accounts).toHaveLength(2);
    expect(conn.accounts.map((a) => a.handle).sort()).toEqual(["brand", "main"]);
  });
});

describe("YouTube publish, inbox, analytics and quota", () => {
  it("lets an agent draft YouTube options and the owner publish a resumable upload", async () => {
    const bytes = buildMp4({ width: 1080, height: 1920, durationMs: 20_000 });
    const up = await app.inject({
      method: "POST",
      url: "/v1/media/upload?name=short.mp4",
      headers: { ...owner, "content-type": "video/mp4" },
      payload: bytes,
    });
    expect([200, 201]).toContain(up.statusCode);
    const media = up.json();
    expect(media.type).toBe("video");
    expect(media.durationMs).toBe(20_000);
    const draft = await inject(agent, "POST", "/v1/posts", {
      content: "A description",
      variants: [
        {
          accountId,
          options: { title: "Short one", privacyStatus: "public", madeForKids: false },
          media: [{ type: "video", mediaId: media.mediaId }],
        },
      ],
    });
    expect(draft.statusCode).toBe(201);
    const post = draft.json();
    expect(post.variants[0].options.title).toBe("Short one");
    expect(post.variants[0].validation).toEqual([]);
    expect((await inject(agent, "POST", `/v1/posts/${post.id}/approve`, {})).statusCode).toBe(403);

    on(
      mock,
      API,
      "POST",
      "/upload/youtube/v3/videos",
      200,
      {},
      {
        headers: {
          location: "https://www.googleapis.com/upload/youtube/v3/resumable?upload_id=u1",
        },
      },
    );
    on(mock, API, "PUT", "/upload/youtube/v3/resumable", 200, { id: "vidYT" });
    const published = await inject(owner, "POST", `/v1/posts/${post.id}/approve`, {
      publish: "now",
    });
    expect(published.statusCode).toBe(200);
    expect(published.json().status ?? published.json().post?.status).toBe("published");
    const got = (await inject(owner, "GET", `/v1/posts/${post.id}`)).json();
    expect(got.status).toBe("published");
    expect(got.variants[0].publication.external_post_id).toBe("vidYT");
  });

  it("syncs comments, allows hold/approve/reject, and records analytics without ad impressions", async () => {
    on(mock, API, "GET", "/youtube/v3/commentThreads", 200, {
      items: [
        {
          id: "th1",
          snippet: {
            videoId: "vidYT",
            topLevelComment: {
              id: "c1",
              snippet: {
                authorDisplayName: "Ada",
                authorChannelId: { value: "UCada" },
                textOriginal: "Nice work",
                publishedAt: "2026-11-14T12:00:00Z",
                likeCount: 2,
              },
            },
          },
        },
      ],
    });
    on(mock, API, "GET", "/youtube/v3/playlistItems", 200, { items: [] });
    const sync = await inject(owner, "POST", "/v1/sync", { kind: "inbox", accountId });
    expect(sync.statusCode).toBe(200);
    const inbox = (await inject(owner, "GET", "/v1/inbox?platform=youtube&status=all")).json();
    const items = Array.isArray(inbox) ? inbox : inbox.items;
    const comment = items.find((i) => i.external_id === "c1");
    expect(comment.author).toBe("Ada");
    on(mock, API, "POST", "/youtube/v3/comments/setModerationStatus", 204, {});
    const held = await inject(owner, "POST", `/v1/inbox/${comment.id}/moderate`, {
      action: "hold",
    });
    expect(held.statusCode).toBe(200);
    expect(held.json().status).toBe("held");
    expect(
      (await inject(agent, "POST", `/v1/inbox/${comment.id}/moderate`, { action: "approve" }))
        .statusCode,
    ).toBe(403);

    on(mock, ANALYTICS, "GET", "/v2/reports", 200, (u) => ({
      columnHeaders: [
        { name: "day" },
        { name: "views" },
        { name: "estimatedMinutesWatched" },
        { name: "subscribersGained" },
        { name: "subscribersLost" },
        { name: "likes" },
        { name: "comments" },
        { name: "shares" },
      ],
      // A rolling window: rows for several recent days (data lags 2-3 days, so not today).
      rows:
        u.searchParams.get("startDate") <= day(-30)
          ? [
              [day(-5), 12, 5, 1, 0, 2, 1, 0],
              [day(-4), 8, 3, 0, 0, 2, 1, 1],
            ]
          : [],
    }));
    on(mock, API, "GET", "/youtube/v3/channels", 200, {
      items: [{ statistics: { subscriberCount: "4120" } }],
    });
    const metrics = await inject(owner, "POST", "/v1/sync", { kind: "metrics", accountId });
    expect(metrics.statusCode).toBe(200);
    const overview = (await inject(owner, "GET", "/v1/analytics/overview?days=30")).json();
    const row = overview.accounts.find((a) => a.accountId === accountId);
    expect(row.views).toBe(20);
    expect(row.watchMinutes).toBe(8);
    const per = overview.series.perAccount.find((p) => p.accountId === accountId);
    expect(per.views.filter((v) => v != null)).toEqual([12, 8]);
    expect(per.watchMinutes.filter((v) => v != null)).toEqual([5, 3]);
    expect(row.engagements).toBe(7);
    expect(row.followers).toBe(4120);
    expect(row.impressions).toBeNull();
    expect(overview.kpis.impressions.value).toBeNull();
    expect(overview.kpis.watchMinutes.value).toBe(8);

    const usage = (await inject(owner, "GET", "/v1/usage?provider=youtube")).json();
    expect(usage.videosInsert.limit).toBe(100);
    expect(usage.general.limit).toBe(10_000);
  });
});
