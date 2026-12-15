import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import * as yt from "../src/youtube/adapter.js";
import {
  createYoutubeClient,
  pacificDay,
  YT_LIMITS,
  classifyYoutubeError,
} from "../src/youtube/client.js";
import { youtubeConnector } from "../src/youtube/connector.js";
import { authorizeUrl, YT_AUTHORIZE } from "../src/youtube/oauth.js";
import { YT_SCOPES, youtubeGuide } from "../src/youtube/guide.js";
import { ProviderError } from "../src/lib/http.js";
import { isYouTubeShort } from "../src/lib/video-meta.js";
import { buildMp4 } from "../../../test-support/mp4.js";

function fakeHttp(routes) {
  const calls = [];
  return {
    calls,
    async request(req) {
      calls.push(req);
      const r = routes.find(
        ([m, prefix]) => (req.method ?? "GET") === m && String(req.url).startsWith(prefix),
      );
      if (!r) throw new Error(`unexpected ${req.method ?? "GET"} ${req.url}`);
      const res = typeof r[2] === "function" ? r[2](req) : r[2];
      const status = res.status ?? 200;
      const headers = new Headers(res.headers ?? {});
      const ok = req.ok ? req.ok(status) : status >= 200 && status < 300;
      if (!ok) {
        const e = (req.classify ?? classifyYoutubeError)(status, res.data, headers);
        throw new ProviderError(e.message, { provider: "youtube", ...e });
      }
      return { status, data: res.data ?? null, headers };
    },
  };
}

function memQuota() {
  const used = { "videos.insert": 0, general: 0 };
  return {
    snapshot: () => ({
      videosInsert: { used: used["videos.insert"], limit: YT_LIMITS["videos.insert"] },
      general: { used: used.general, limit: YT_LIMITS.general },
    }),
    guard(bucket, units) {
      if (!units) return;
      const limit = YT_LIMITS[bucket];
      if (used[bucket] + units > limit) {
        throw new ProviderError("quota exceeded", {
          provider: "youtube",
          kind: "quota",
          detail: { bucket, used: used[bucket], limit, units },
        });
      }
    },
    consume(bucket, units) {
      if (!units) return;
      used[bucket] = (used[bucket] ?? 0) + units;
    },
  };
}

const videoPath = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-vid-"));
  const file = path.join(dir, "clip.mp4");
  fs.writeFileSync(file, buildMp4({ width: 1080, height: 1920, durationMs: 15_000 }));
  return file;
};

const acOf = (http, extra = {}) => ({
  app: { clientId: "cid.apps.googleusercontent.com", clientSecret: "secret" },
  tokens: {
    accessToken: "AT",
    refreshToken: "RT",
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  },
  http,
  quota: extra.quota ?? memQuota(),
  account: {
    externalId: "UC123",
    handle: "alex",
    displayName: "Alex Rivera",
    meta: { channelId: "UC123", uploadsPlaylist: "UU123" },
    ...extra.account,
  },
  saveTokens: extra.saveTokens,
});

const variant = (file, options = {}) => ({
  text: "A long-form description",
  media: [{ type: "video", path: file, mimeType: "video/mp4" }],
  options: { title: "Launch day", privacyStatus: "public", madeForKids: false, ...options },
});

describe("YouTube guide, OAuth and Shorts detection", () => {
  it("lists production redirect URIs and the three scopes to justify", () => {
    expect(youtubeGuide.notes.join(" ")).toContain("http://127.0.0.1:4777/oauth/youtube/callback");
    expect(youtubeGuide.notes.join(" ")).toContain("http://localhost:4777/oauth/youtube/callback");
    expect(YT_SCOPES).toEqual([
      "https://www.googleapis.com/auth/youtube.upload",
      "https://www.googleapis.com/auth/youtube.force-ssl",
      "https://www.googleapis.com/auth/yt-analytics.readonly",
    ]);
    const url = authorizeUrl({
      app: { clientId: "cid" },
      redirectUri: "http://127.0.0.1:4777/oauth/youtube/callback",
      state: "st",
      pkce: { challenge: "ch" },
    });
    expect(url).toMatch(new RegExp("^" + YT_AUTHORIZE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    const u = new URL(url);
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(youtubeConnector.redirect.defaultHost).toBe("127.0.0.1");
    expect(youtubeConnector.usesPkce).toBe(true);
  });

  it("treats square or vertical videos of 3 minutes or less as Shorts", () => {
    expect(isYouTubeShort({ width: 1080, height: 1920, durationMs: 59_000 })).toBe(true);
    expect(isYouTubeShort({ width: 1080, height: 1080, durationMs: 180_000 })).toBe(true);
    expect(isYouTubeShort({ width: 1920, height: 1080, durationMs: 30_000 })).toBe(false);
    expect(isYouTubeShort({ width: 1080, height: 1920, durationMs: 181_000 })).toBe(false);
  });
});

describe("YouTube validate and native schedule", () => {
  it("requires exactly one video and a title", () => {
    expect(yt.validate({ text: "hi", media: [], options: { title: "T" } })).toContain(
      "YouTube posts need exactly one video.",
    );
    expect(
      yt.validate({ text: "hi", media: [{ type: "video", path: "/v.mp4" }], options: {} }),
    ).toContain("YouTube needs a title.");
  });

  it("only natively schedules public videos at least a minute ahead", () => {
    const now = new Date("2026-11-15T18:00:00Z");
    const later = new Date("2026-11-15T19:00:00Z");
    expect(yt.canNativeSchedule({ options: { privacyStatus: "public" } }, later, now)).toBe(true);
    expect(yt.canNativeSchedule({ options: { privacyStatus: "unlisted" } }, later, now)).toBe(
      false,
    );
    expect(yt.canNativeSchedule({ options: { privacyStatus: "private" } }, later, now)).toBe(false);
    expect(yt.canNativeSchedule({ options: { privacyStatus: "public" } }, now, now)).toBe(false);
  });
});

describe("YouTube publish, inbox, moderation and analytics (mocked HTTP)", () => {
  it("uploads with a resumable session; 308 chunks do not consume videos.insert", async () => {
    const file = videoPath();
    const size = fs.statSync(file).size;
    const quota = memQuota();
    const http = fakeHttp([
      [
        "POST",
        "https://www.googleapis.com/upload/youtube/v3/videos",
        {
          status: 200,
          headers: {
            location: "https://www.googleapis.com/upload/youtube/v3/resumable?upload_id=u1",
          },
          data: {},
        },
      ],
      [
        "PUT",
        "https://www.googleapis.com/upload/youtube/v3/resumable",
        (req) => {
          const range = req.headers["content-range"];
          if (range && !range.endsWith(`/${size}`)) throw new Error(range);
          if (
            size > 8 * 1024 * 1024 &&
            range &&
            !range.startsWith(`bytes ${size - (size % (8 * 1024 * 1024))}`)
          ) {
            return { status: 308, data: {} };
          }
          return { status: 200, data: { id: "vid1" } };
        },
      ],
    ]);
    const out = await yt.publish(acOf(http, { quota }), variant(file), {});
    expect(out).toEqual({
      externalId: "vid1",
      url: "https://www.youtube.com/watch?v=vid1",
      scheduledRemote: false,
    });
    expect(quota.snapshot().videosInsert.used).toBe(1);
    expect(http.calls.filter((c) => c.method === "PUT").every((c) => c.cost?.units === 0)).toBe(
      true,
    );
    const init = http.calls.find((c) => c.method === "POST");
    expect(init.json.status.selfDeclaredMadeForKids).toBe(false);
    expect(init.json.status.containsSyntheticMedia).toBeUndefined();
    expect(init.json.snippet.title).toBe("Launch day");
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });

  it("sets publishAt and keeps the video private when natively scheduling a public post", async () => {
    const file = videoPath();
    const http = fakeHttp([
      [
        "POST",
        "https://www.googleapis.com/upload/youtube/v3/videos",
        {
          status: 200,
          headers: {
            location: "https://www.googleapis.com/upload/youtube/v3/resumable?upload_id=u1",
          },
        },
      ],
      [
        "PUT",
        "https://www.googleapis.com/upload/youtube/v3/resumable",
        { status: 200, data: { id: "vid2" } },
      ],
    ]);
    const when = new Date("2026-11-16T18:00:00Z");
    await yt.publish(acOf(http), variant(file), {
      scheduleAt: when,
      now: new Date("2026-11-15T18:00:00Z"),
    });
    const body = http.calls[0].json;
    expect(body.status.privacyStatus).toBe("private");
    expect(body.status.publishAt).toBe(when.toISOString());
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });

  it("cancels a natively scheduled video with videos.delete", async () => {
    const http = fakeHttp([
      ["DELETE", "https://www.googleapis.com/youtube/v3/videos", { status: 204, data: {} }],
    ]);
    await yt.cancelRemote(acOf(http), "vid2");
    expect(http.calls[0].query.id).toBe("vid2");
  });

  it("lists comment threads and replies, and maps hold/approve/reject", async () => {
    const http = fakeHttp([
      [
        "GET",
        "https://www.googleapis.com/youtube/v3/commentThreads",
        {
          status: 200,
          data: {
            items: [
              {
                id: "th1",
                snippet: {
                  videoId: "vid1",
                  topLevelComment: {
                    id: "c1",
                    snippet: {
                      authorDisplayName: "Ada",
                      authorChannelId: { value: "UCada" },
                      textDisplay: "Nice",
                      publishedAt: "2026-11-14T12:00:00Z",
                      likeCount: 3,
                      moderationStatus: "published",
                    },
                  },
                  totalReplyCount: 1,
                },
                replies: {
                  comments: [
                    {
                      id: "c2",
                      snippet: {
                        parentId: "c1",
                        authorDisplayName: "Alex",
                        textDisplay: "Thanks",
                        publishedAt: "2026-11-14T13:00:00Z",
                        likeCount: 0,
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      ],
      [
        "GET",
        "https://www.googleapis.com/youtube/v3/playlistItems",
        { status: 200, data: { items: [] } },
      ],
      [
        "POST",
        "https://www.googleapis.com/youtube/v3/comments/setModerationStatus",
        { status: 204, data: {} },
      ],
    ]);
    const inbox = await yt.fetchInbox(acOf(http));
    const comments = inbox.items.filter((i) => i.type === "comment" || i.type === "reply");
    expect(comments).toHaveLength(2);
    expect(comments[0].externalId).toBe("c1");
    expect(comments[0].author).toBe("Ada");
    await yt.moderate(acOf(http), { externalId: "c1" }, "hold");
    expect(http.calls.at(-1).query.moderationStatus).toBe("heldForReview");
    expect(http.calls.at(-1).query.id).toBe("c1");
  });

  it("stores Analytics views, watch minutes, sub changes and engagements; followers come from subscriberCount", async () => {
    const http = fakeHttp([
      [
        "GET",
        "https://youtubeanalytics.googleapis.com/v2/reports",
        {
          status: 200,
          data: {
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
            rows: [["2026-11-14", 10, 4, 2, 1, 3, 1, 1]],
          },
        },
      ],
      [
        "GET",
        "https://www.googleapis.com/youtube/v3/channels",
        { status: 200, data: { items: [{ statistics: { subscriberCount: "4120" } }] } },
      ],
    ]);
    const { snapshots } = await yt.fetchMetrics(acOf(http), {
      since: new Date("2026-11-14T00:00:00Z"),
      until: new Date("2026-11-15T00:00:00Z"),
    });
    const at = (m) => snapshots.find((s) => s.metric === m);
    expect(at("views").value).toBe(10);
    expect(at("watch_minutes").value).toBe(4);
    expect(at("subscribers_gained").value).toBe(2);
    expect(at("subscribers_lost").value).toBe(1);
    expect(at("engagements").value).toBe(5);
    expect(at("followers").value).toBe(4120);
    expect(at("followers").source).toBe("youtube.channels.statistics");
    expect(snapshots.every((s) => s.metric !== "adImpressions" && s.metric !== "impressions")).toBe(
      true,
    );
  });

  it("refuses a videos.insert once the local 100-upload budget is gone", async () => {
    const quota = memQuota();
    quota.consume("videos.insert", 100);
    const http = fakeHttp([]);
    const client = createYoutubeClient(acOf(http, { quota }));
    await expect(
      client.api("videos.insert", "/videos", {
        method: "POST",
        url: "https://www.googleapis.com/upload/youtube/v3/videos",
      }),
    ).rejects.toMatchObject({ kind: "quota" });
    expect(http.calls).toHaveLength(0);
  });

  it("classifies quotaExceeded as a quota error", () => {
    const e = classifyYoutubeError(403, {
      error: { errors: [{ reason: "quotaExceeded" }], message: "quota" },
    });
    expect(e.kind).toBe("quota");
    expect(e.message).toMatch(/midnight Pacific Time/);
  });
});

describe("pacificDay", () => {
  it("uses America/Los_Angeles so the bucket lines up with YouTube's reset", () => {
    // 1:30am US Central on 16 Nov 2026 is still 15 Nov in Pacific Time.
    expect(pacificDay(new Date("2026-11-16T07:30:00Z"))).toBe("2026-11-15");
    expect(pacificDay(new Date("2026-11-16T08:30:00Z"))).toBe("2026-11-16");
  });
});

describe("YouTube token refresh is shared across clients", () => {
  const expired = () => new Date(Date.now() - 1000).toISOString();
  const routes = (refreshRes) => [
    ["POST", "https://oauth2.googleapis.com/token", refreshRes],
    ["GET", "https://www.googleapis.com/youtube/v3/", { status: 200, data: { items: [] } }],
  ];
  const refreshes = (http) =>
    http.calls.filter((c) => String(c.url).startsWith("https://oauth2.googleapis.com/token"))
      .length;

  it("refreshes once when a later client reuses the same account context (inbox + own posts)", async () => {
    const http = fakeHttp(routes({ status: 200, data: { access_token: "AT2", expires_in: 3600 } }));
    const saved = [];
    const ac = {
      app: { clientId: "cid", clientSecret: "sec" },
      tokens: { accessToken: "AT1", refreshToken: "RT", expiresAt: expired() },
      http,
      saveTokens: (t) => saved.push(t),
    };
    await createYoutubeClient(ac).api("commentThreads.list", "/commentThreads");
    await createYoutubeClient(ac).api("playlistItems.list", "/playlistItems");
    expect(refreshes(http)).toBe(1);
    expect(saved).toHaveLength(1);
    expect(ac.tokens.accessToken).toBe("AT2");
    expect(ac.tokens.refreshToken).toBe("RT"); // Google omitted it: keep the stored one
  });

  it("shares one in-flight refresh between concurrent calls", async () => {
    const inner = fakeHttp(
      routes({ status: 200, data: { access_token: "AT2", expires_in: 3600 } }),
    );
    const http = {
      calls: inner.calls,
      async request(req) {
        if (String(req.url).startsWith("https://oauth2.googleapis.com/token"))
          await new Promise((r) => setTimeout(r, 20)); // slow token endpoint
        return inner.request(req);
      },
    };
    const ac = {
      app: { clientId: "cid", clientSecret: "sec" },
      tokens: { accessToken: "AT1", refreshToken: "RT", expiresAt: expired() },
      http,
    };
    await Promise.all([
      createYoutubeClient(ac).api("commentThreads.list", "/commentThreads"),
      createYoutubeClient(ac).api("videos.list", "/videos"),
      createYoutubeClient(ac).api("playlistItems.list", "/playlistItems"),
    ]);
    expect(refreshes(http)).toBe(1);
  });

  it("surfaces invalid_grant as an auth error after a single refresh attempt", async () => {
    const http = fakeHttp(
      routes({
        status: 400,
        data: { error: "invalid_grant", error_description: "Token has been expired or revoked." },
      }),
    );
    const ac = {
      app: { clientId: "cid", clientSecret: "sec" },
      tokens: { accessToken: "AT1", refreshToken: "RT", expiresAt: expired() },
      http,
    };
    const err = await createYoutubeClient(ac)
      .api("commentThreads.list", "/commentThreads")
      .catch((e) => e);
    expect(err.kind).toBe("auth");
    expect(err.message).toMatch(/expired or revoked/);
    expect(refreshes(http)).toBe(1);
  });
});
