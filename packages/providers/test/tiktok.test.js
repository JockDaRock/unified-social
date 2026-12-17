import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import * as tt from "../src/tiktok/adapter.js";
import { tiktokConnector } from "../src/tiktok/connector.js";
import { authorizeUrl, TT_AUTHORIZE } from "../src/tiktok/oauth.js";
import { TT_SCOPES, tiktokGuide } from "../src/tiktok/guide.js";
import { classifyTikTokError } from "../src/tiktok/client.js";
import { ProviderError } from "../src/lib/http.js";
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
      if (status >= 400) {
        const e = classifyTikTokError(status, res.data);
        throw new ProviderError(e.message, { provider: "tiktok", ...e });
      }
      return { status, data: res.data ?? null, headers: new Headers(res.headers ?? {}) };
    },
  };
}

const videoPath = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tt-vid-"));
  const file = path.join(dir, "clip.mp4");
  fs.writeFileSync(file, buildMp4({ width: 1080, height: 1920, durationMs: 12_000 }));
  return file;
};

const acOf = (http, extra = {}) => ({
  app: { clientId: "aw12345678", clientSecret: "secret", extra: extra.extra ?? {} },
  tokens: {
    accessToken: "AT",
    refreshToken: "RT",
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  },
  http,
  flags: extra.flags ?? {},
  account: { externalId: "openid1", handle: "alex", ...extra.account },
});

describe("TikTok guide and Desktop Login Kit", () => {
  it("registers the 127.0.0.1 loopback redirect and requires PKCE", () => {
    expect(tiktokGuide.notes.join(" ")).toContain("http://127.0.0.1:4777/oauth/tiktok/callback");
    expect(tiktokConnector.redirect.defaultHost).toBe("127.0.0.1");
    expect(tiktokConnector.usesPkce).toBe(true);
    expect(TT_SCOPES).toEqual(expect.arrayContaining(["video.upload", "video.list"]));
    const url = authorizeUrl({
      app: { clientId: "aw1" },
      redirectUri: "http://127.0.0.1:4777/oauth/tiktok/callback",
      state: "st",
      pkce: { challenge: "ch" },
    });
    expect(url.startsWith(TT_AUTHORIZE)).toBe(true);
    const u = new URL(url);
    expect(u.searchParams.get("client_key")).toBe("aw1");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
  });

  it("uses the hex SHA-256 of the verifier as the Desktop PKCE challenge", async () => {
    const crypto = await import("node:crypto");
    const verifier = "a".repeat(50);
    const u = new URL(
      authorizeUrl({
        app: { clientId: "aw1" },
        redirectUri: "http://127.0.0.1:4777/oauth/tiktok/callback",
        state: "st",
        pkce: { verifier, challenge: "base64url-ignored" },
      }),
    );
    expect(u.searchParams.get("code_challenge")).toBe(
      crypto.createHash("sha256").update(verifier).digest("hex"),
    );
  });
});

describe("TikTok inbox upload and Display API (mocked HTTP)", () => {
  it("validates a single video and chunk-uploads it to the inbox", async () => {
    expect(tt.validate({ text: "hi", media: [] })).toContain(
      "TikTok posts need exactly one video.",
    );
    const file = videoPath();
    const size = fs.statSync(file).size;
    const http = fakeHttp([
      [
        "POST",
        "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/",
        {
          status: 200,
          data: { data: { publish_id: "pub_1", upload_url: "https://upload.example/u1" } },
        },
      ],
      ["PUT", "https://upload.example/u1", { status: 200, data: {} }],
    ]);
    const out = await tt.publish(acOf(http), {
      text: "Draft caption",
      media: [{ type: "video", path: file, mimeType: "video/mp4" }],
    });
    expect(out).toEqual({
      externalId: "pub_1",
      publishId: "pub_1",
      url: null,
      status: "inbox",
      mode: "inbox",
    });
    const init = http.calls[0].json.source_info;
    expect(init.source).toBe("FILE_UPLOAD");
    expect(init.video_size).toBe(size);
    expect(http.calls[1].headers["content-range"]).toBe(`bytes 0-${size - 1}/${size}`);
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });

  it("lists public videos for analytics and flags comments as needs access until the Business API is on", async () => {
    const videos = {
      status: 200,
      data: {
        data: {
          videos: [
            {
              id: "v1",
              title: "Latte art",
              create_time: 1700000000,
              share_url: "https://www.tiktok.com/@alex/video/v1",
              view_count: 10,
              like_count: 2,
              comment_count: 1,
              share_count: 1,
            },
          ],
        },
      },
    };
    const http = fakeHttp([
      ["POST", "https://open.tiktokapis.com/v2/video/list/", videos],
      [
        "GET",
        "https://open.tiktokapis.com/v2/user/info/",
        { data: { data: { user: { follower_count: 3 } } } },
      ],
    ]);
    const inbox = await tt.fetchInbox(acOf(http));
    expect(inbox.items[0].type).toBe("post");
    expect(inbox.skipped[0].kind).toBe("needs_access");
    const { snapshots, skipped } = await tt.fetchMetrics(acOf(http), {
      until: new Date("2026-11-15T00:00:00Z"),
    });
    expect(snapshots.find((s) => s.metric === "views").value).toBe(10);
    expect(snapshots.find((s) => s.metric === "engagements").value).toBe(4);
    expect(skipped.map((x) => x.kind)).toEqual(["needs_access"]);
    expect(snapshots.find((x) => x.metric === "followers").value).toBe(3);
    await expect(tt.reply(acOf(http), { externalId: "c1" }, "Hi")).rejects.toMatchObject({
      kind: "permission",
    });
  });

  it("reads follower, likes and video counts with user.info.stats", async () => {
    const http = fakeHttp([
      ["POST", "https://open.tiktokapis.com/v2/video/list/", { data: { data: { videos: [] } } }],
      [
        "GET",
        "https://open.tiktokapis.com/v2/user/info/",
        { data: { data: { user: { follower_count: 1234, likes_count: 99, video_count: 7 } } } },
      ],
    ]);
    const { snapshots, skipped } = await tt.fetchMetrics(acOf(http), {
      until: new Date("2026-11-15T00:00:00Z"),
    });
    const get = (m) => snapshots.find((s) => s.metric === m);
    expect(get("followers")).toMatchObject({ value: 1234, date: "2026-11-15" });
    expect(get("likes_total").value).toBe(99);
    expect(get("video_count").value).toBe(7);
    expect(skipped.some((s) => s.kind === "needs_scope")).toBe(false);
    expect(http.calls.find((c) => String(c.url).includes("user/info")).url).toContain(
      "fields=follower_count,likes_count,video_count",
    );
  });

  it("keeps syncing and asks for a reconnect when the token lacks user.info.stats", async () => {
    const http = fakeHttp([
      ["POST", "https://open.tiktokapis.com/v2/video/list/", { data: { data: { videos: [] } } }],
      [
        "GET",
        "https://open.tiktokapis.com/v2/user/info/",
        {
          status: 401,
          data: {
            error: {
              code: "scope_not_authorized",
              message: "The user did not authorize the scope required for completing this request.",
            },
          },
        },
      ],
    ]);
    const { snapshots, skipped } = await tt.fetchMetrics(acOf(http), {
      until: new Date("2026-11-15T00:00:00Z"),
    });
    expect(snapshots.find((s) => s.metric === "views").value).toBe(0);
    expect(snapshots.find((s) => s.metric === "followers")).toBeUndefined();
    const need = skipped.find((s) => s.kind === "needs_scope");
    expect(need.scope).toBe("user.info.stats");
    expect(need.message).toMatch(/Reconnect TikTok/);
    // Not treated as an expired token: no refresh, so the account is not marked as errored.
    expect(http.calls.some((c) => String(c.url).includes("/oauth/token"))).toBe(false);
  });

  it("requests user.info.stats in the default scopes and backfills nothing", async () => {
    const u = new URL(
      authorizeUrl({ app: { clientId: "ck" }, redirectUri: "http://127.0.0.1:4777/x", state: "s" }),
    );
    expect(u.searchParams.get("scope").split(",")).toContain("user.info.stats");
    expect(await tt.fetchMetrics({}, { history: true })).toEqual({
      snapshots: [],
      posts: [],
      skipped: [],
    });
  });
});
