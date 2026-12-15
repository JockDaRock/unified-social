import { describe, it, expect } from "vitest";
import {
  authorizeUrl,
  authCodeFromQuery,
  toTokens,
  TTB_AUTHORIZE,
  TTB_TOKEN,
  TTB_REFRESH,
  exchangeCode,
  refreshTokens,
} from "../src/tiktok-business/oauth.js";
import {
  classifyBusinessError,
  TTB_API,
} from "../src/tiktok-business/client.js";
import { tiktokBusinessConnector } from "../src/tiktok-business/connector.js";
import { TTB_SCOPES, tiktokBusinessGuide } from "../src/tiktok-business/guide.js";
import * as tt from "../src/tiktok/adapter.js";
import { ProviderError } from "../src/lib/http.js";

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
        const e = classifyBusinessError(status, res.data);
        throw new ProviderError(e.message, { provider: "tiktok_business", ...e });
      }
      return { status, data: res.data ?? null, headers: new Headers(res.headers ?? {}) };
    },
  };
}

const tokens = {
  accessToken: "BAT",
  refreshToken: "BRT",
  expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  openId: "bizopenid",
};

const acOf = (http, extra = {}) => ({
  app: { clientId: "awlogin", clientSecret: "loginsecret" },
  businessApp: { clientId: "appid123", clientSecret: "appsecret", extra: {} },
  tokens:
    extra.loginTokens === null
      ? {}
      : (extra.loginTokens ?? {
          accessToken: "LAT",
          refreshToken: "LRT",
          expiresAt: tokens.expiresAt,
        }),
  businessTokens: extra.businessTokens === null ? null : (extra.businessTokens ?? tokens),
  flags: extra.flags ?? {},
  http,
  account: {
    externalId: "loginopenid",
    handle: "acmedev",
    meta: { businessOpenId: "bizopenid" },
  },
  saveBusinessTokens: extra.saveBusinessTokens,
});

describe("TikTok Accounts API guide and OAuth", () => {
  it("uses a public https redirect with a trailing slash and no PKCE", () => {
    expect(tiktokBusinessConnector.redirect.path).toBe("/oauth/tiktok_business/callback/");
    expect(tiktokBusinessConnector.redirect.publicOk).toBe(true);
    expect(tiktokBusinessConnector.redirect.publicOnly).toBe(true);
    expect(tiktokBusinessConnector.usesPkce).toBe(false);
    expect(tiktokBusinessGuide.docs.join(" ")).toContain("business-api.tiktok.com");
    expect(tiktokBusinessGuide.steps.map((s) => s.title).join(" ")).toMatch(
      /Access Application Form/,
    );
    expect(TTB_SCOPES).toEqual(
      expect.arrayContaining([
        "comment.list",
        "comment.list.manage",
        "user.insights",
        "video.insights",
      ]),
    );
  });

  it("constructs the authorize URL with client_id, state and disable_auto_auth, and extras can override", () => {
    const url = authorizeUrl({
      app: { clientId: "APP", extra: {} },
      redirectUri: "https://social.example.com/oauth/tiktok_business/callback/",
      state: "st",
    });
    expect(url.startsWith(TTB_AUTHORIZE)).toBe(true);
    const u = new URL(url);
    expect(u.searchParams.get("client_id")).toBe("APP");
    expect(u.searchParams.get("client_key")).toBeNull();
    expect(u.searchParams.get("redirect_uri")).toBe(
      "https://social.example.com/oauth/tiktok_business/callback/",
    );
    expect(u.searchParams.get("response_type")).toBe("code");
    expect(u.searchParams.get("state")).toBe("st");
    expect(u.searchParams.get("disable_auto_auth")).toBe("1");
    expect(u.searchParams.get("scope")).toContain("comment.list");

    const overridden = new URL(
      authorizeUrl({
        app: {
          clientId: "APP",
          extra: {
            authorizeUrl: "https://www.tiktok.com/v2/auth/authorize",
            clientIdParam: "client_key",
            disableAutoAuth: "0",
            scopes: "user.insights,comment.list",
          },
        },
        redirectUri: "https://social.example.com/oauth/tiktok_business/callback/",
        state: "st",
      }),
    );
    expect(overridden.searchParams.get("client_key")).toBe("APP");
    expect(overridden.searchParams.get("disable_auto_auth")).toBeNull();
    expect(overridden.searchParams.get("scope")).toBe("user.insights,comment.list");
  });

  it("accepts auth_code or code on the callback and exchanges JSON at the Business token endpoint", async () => {
    expect(authCodeFromQuery({ auth_code: "A" })).toBe("A");
    expect(authCodeFromQuery({ code: "C" })).toBe("C");
    const http = fakeHttp([
      [
        "POST",
        TTB_TOKEN,
        {
          data: {
            code: 0,
            data: {
              access_token: "AT",
              refresh_token: "RT",
              expires_in: 86400,
              open_id: "oid",
              scope: "comment.list,user.insights",
              token_type: "Bearer",
            },
          },
        },
      ],
    ]);
    const tok = await exchangeCode({
      app: { clientId: "APP", clientSecret: "SEC" },
      redirectUri: "https://social.example.com/oauth/tiktok_business/callback/",
      code: "A",
      http,
    });
    expect(tok.accessToken).toBe("AT");
    expect(tok.openId).toBe("oid");
    expect(http.calls[0].json).toEqual({
      client_id: "APP",
      client_secret: "SEC",
      grant_type: "authorization_code",
      auth_code: "A",
      redirect_uri: "https://social.example.com/oauth/tiktok_business/callback/",
    });
    expect(http.calls[0].url).toBe(TTB_TOKEN);
  });

  it("treats a non-zero Business API code as an error even when HTTP is 200", () => {
    expect(() => toTokens({ code: 40001, message: "No token" })).toThrow(/40001|No token/);
  });

  it("refreshes with JSON at /tt_user/oauth2/refresh_token/", async () => {
    const http = fakeHttp([
      [
        "POST",
        TTB_REFRESH,
        {
          data: {
            code: 0,
            data: { access_token: "AT2", refresh_token: "RT2", expires_in: 86400, open_id: "oid" },
          },
        },
      ],
    ]);
    const next = await refreshTokens({
      app: { clientId: "APP", clientSecret: "SEC" },
      tokens: { refreshToken: "RT" },
      http,
    });
    expect(next.accessToken).toBe("AT2");
    expect(http.calls[0].json.grant_type).toBe("refresh_token");
  });
});

describe("Accounts API comments and insights (mocked HTTP)", () => {
  const biz = (path) => `${TTB_API}/open_api/v1.3${path}`;

  it("lists comments per video and replies with business_id, video_id, comment_id and text", async () => {
    const http = fakeHttp([
      [
        "GET",
        biz("/business/video/list/"),
        {
          data: {
            code: 0,
            data: { videos: [{ item_id: "vid1", caption: "Hello" }], has_more: false },
          },
        },
      ],
      [
        "GET",
        biz("/business/comment/list/"),
        {
          data: {
            code: 0,
            data: {
              comments: [
                {
                  comment_id: "c1",
                  video_id: "vid1",
                  text: "Nice",
                  username: "fan",
                  create_time: "1700000000",
                },
              ],
              has_more: false,
            },
          },
        },
      ],
    ]);
    const inbox = await tt.fetchInbox(acOf(http, { loginTokens: null }));
    expect(inbox.items.find((i) => i.type === "comment")).toMatchObject({
      externalId: "c1",
      postExternalId: "vid1",
      text: "Nice",
      author: "fan",
    });
    const commentCall = http.calls.find((c) => String(c.url).includes("/business/comment/list/"));
    expect(commentCall.query.business_id).toBe("bizopenid");
    expect(commentCall.query.video_id).toBe("vid1");
    expect(commentCall.headers["Access-Token"]).toBe("BAT");

    const replyHttp = fakeHttp([
      [
        "POST",
        biz("/business/comment/reply/create/"),
        { data: { code: 0, data: { comment_id: "r1" } } },
      ],
    ]);
    const out = await tt.reply(
      acOf(replyHttp),
      { externalId: "c1", postExternalId: "vid1" },
      "Thanks",
    );
    expect(out.externalId).toBe("r1");
    expect(replyHttp.calls[0].json).toEqual({
      business_id: "bizopenid",
      video_id: "vid1",
      comment_id: "c1",
      text: "Thanks",
    });
  });

  it("stores official daily views, engagements, followers and watch minutes", async () => {
    const http = fakeHttp([
      [
        "GET",
        biz("/business/get/"),
        {
          data: {
            code: 0,
            data: {
              followers_count: 1000,
              metrics: [
                {
                  date: "2026-11-18",
                  video_views: 50,
                  likes: 4,
                  comments: 1,
                  shares: 1,
                  daily_total_followers: 999,
                },
              ],
            },
          },
        },
      ],
      [
        "GET",
        biz("/business/video/list/"),
        {
          data: {
            code: 0,
            data: { videos: [{ item_id: "v1", total_time_watched: 120 }], has_more: false },
          },
        },
      ],
    ]);
    const { snapshots, skipped } = await tt.fetchMetrics(acOf(http, { loginTokens: null }), {
      since: new Date("2026-11-18T00:00:00Z"),
      until: new Date("2026-11-18T00:00:00Z"),
    });
    expect(skipped.some((s) => s.kind === "needs_access")).toBe(false);
    expect(snapshots.find((s) => s.metric === "business_views")).toMatchObject({
      date: "2026-11-18",
      value: 50,
      source: "tiktok.business.get",
    });
    expect(snapshots.find((s) => s.metric === "business_engagements").value).toBe(6);
    expect(snapshots.find((s) => s.metric === "followers" && s.date === "2026-11-18").value).toBe(
      999,
    );
    expect(snapshots.find((s) => s.metric === "watch_minutes").value).toBe(2);
    expect(http.calls.every((c) => String(c.url).startsWith(TTB_API))).toBe(true);
    expect(http.calls.some((c) => String(c.url).includes("/v2/business/"))).toBe(false);
  });

  it("still flags needs_access when no Business token is attached", async () => {
    const http = fakeHttp([]);
    const inbox = await tt.fetchInbox(acOf(http, { businessTokens: null, loginTokens: null }));
    expect(inbox.skipped[0].kind).toBe("needs_access");
    expect(inbox.skipped[0].message).toMatch(/business-api.tiktok.com/);
    await expect(
      tt.reply(
        acOf(http, { businessTokens: null }),
        { externalId: "c1", postExternalId: "v" },
        "x",
      ),
    ).rejects.toMatchObject({ kind: "permission" });
  });
});
