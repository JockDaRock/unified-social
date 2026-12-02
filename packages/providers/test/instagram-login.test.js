import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createHttp, DEFAULT_CONNECTORS, getProvider } from "../src/index.js";
import { cleanCode, classifyIgError } from "../src/instagram-login/oauth.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const IGG = "https://graph.instagram.com";
const IGA = "https://api.instagram.com";
const app = { clientId: "9876543", clientSecret: "IGSECRET", extra: {} };
const igLogin = DEFAULT_CONNECTORS.find((c) => c.id === "instagram_login");
const ig = getProvider("instagram");
const REDIRECT = "https://localhost:4778/oauth/instagram_login/callback";

let mock, http;
beforeEach(() => {
  mock = createMockHttp();
  http = createHttp({ fetch: mock.fetch });
});
afterEach(async () => {
  await mock.close();
});

const ac = () => ({
  connector: igLogin,
  app,
  http,
  account: { externalId: "17841400000000001", handle: "alexbrand" },
  tokens: { accessToken: "IGLONG" },
});

describe("Instagram Login connector (mocked HTTP)", () => {
  it("is registered with its own app, the IG Login scopes and an https redirect", () => {
    expect(igLogin).toMatchObject({
      name: "Instagram (Instagram Login)",
      appPlatform: "instagram",
      accountPlatforms: ["instagram"],
      redirect: { scheme: "https", path: "/oauth/instagram_login/callback" },
    });
    expect(igLogin.scopes).toEqual([
      "instagram_business_basic",
      "instagram_business_content_publish",
      "instagram_business_manage_comments",
      "instagram_business_manage_insights",
    ]);
    expect(igLogin.validateApp({ clientId: "abc", hasSecret: false })).toHaveLength(2);
    expect(igLogin.guide.accountTypes.body).toMatch(/Switch to professional account/);
  });

  it("builds the www.instagram.com authorize URL", () => {
    const u = new URL(igLogin.authorizeUrl({ app, redirectUri: REDIRECT, state: "S1" }));
    expect(u.origin + u.pathname).toBe("https://www.instagram.com/oauth/authorize");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      client_id: "9876543",
      redirect_uri: REDIRECT,
      response_type: "code",
      scope: igLogin.scopes.join(","),
      state: "S1",
      force_reauth: "true",
    });
  });

  it("exchanges the code, gets a long-lived token and reads /me (no appsecret_proof)", async () => {
    const code = on(mock, IGA, "POST", "/oauth/access_token", 200, {
      data: [
        {
          access_token: "IGSHORT",
          user_id: "17841400000000001",
          permissions: "instagram_business_basic,instagram_business_content_publish",
        },
      ],
    });
    const long = on(mock, IGG, "GET", "/access_token", 200, {
      access_token: "IGLONG",
      token_type: "bearer",
      expires_in: 5183944,
    });
    const me = on(mock, IGG, "GET", "/v26.0/me", 200, {
      data: [
        {
          id: "APPSCOPED1",
          user_id: "17841400000000001",
          username: "alexbrand",
          name: "Alex Brand",
          account_type: "MEDIA_CREATOR",
        },
      ],
    });
    const now = Date.parse("2026-10-23T15:00:00Z");
    const r = await igLogin.exchange({ app, redirectUri: REDIRECT, code: "AQDcode#_", http, now });
    expect(code[0].body).toEqual({
      client_id: "9876543",
      client_secret: "IGSECRET",
      grant_type: "authorization_code",
      redirect_uri: REDIRECT,
      code: "AQDcode",
    });
    expect(long[0].query).toEqual({
      grant_type: "ig_exchange_token",
      client_secret: "IGSECRET",
      access_token: "IGSHORT",
    });
    expect(me[0].query.access_token).toBe("IGLONG");
    expect(me[0].query.appsecret_proof).toBeUndefined();
    expect(r.accounts).toHaveLength(1);
    expect(r.accounts[0]).toMatchObject({
      platform: "instagram",
      externalId: "17841400000000001",
      handle: "alexbrand",
      displayName: "Alex Brand",
      selectable: true,
      scopes: "instagram_business_basic,instagram_business_content_publish",
      tokens: { accessToken: "IGLONG", expiresAt: new Date(now + 5183944_000).toISOString() },
      meta: { login: "instagram", appScopedId: "APPSCOPED1", accountType: "MEDIA_CREATOR" },
    });
  });

  it("accepts the flat token response and flags personal accounts", async () => {
    on(mock, IGA, "POST", "/oauth/access_token", 200, { access_token: "S", user_id: 5 });
    on(mock, IGG, "GET", "/access_token", 200, { access_token: "L", expires_in: 100 });
    on(mock, IGG, "GET", "/v26.0/me", 200, {
      user_id: "5",
      username: "me",
      account_type: "PERSONAL",
    });
    const r = await igLogin.exchange({ app, redirectUri: REDIRECT, code: "c", http });
    expect(r.accounts[0]).toMatchObject({ externalId: "5", selectable: false });
    expect(r.accounts[0].warnings[0]).toMatch(/personal Instagram account/);
  });

  it("maps Instagram OAuth errors (a reused code) to a readable error", async () => {
    on(mock, IGA, "POST", "/oauth/access_token", 400, {
      error_type: "OAuthException",
      code: 400,
      error_message: "This authorization code has been used",
    });
    await expect(
      igLogin.exchange({ app, redirectUri: REDIRECT, code: "c", http }),
    ).rejects.toMatchObject({
      kind: "auth",
      message: "Instagram: This authorization code has been used",
    });
    expect(classifyIgError(500, {}).kind).toBe("server");
    expect(cleanCode(" abc#_ ")).toBe("abc");
  });

  it("refreshes a long-lived token with ig_refresh_token", async () => {
    const seen = on(mock, IGG, "GET", "/refresh_access_token", 200, {
      access_token: "IGNEW",
      token_type: "bearer",
      expires_in: 5184000,
    });
    const now = Date.parse("2026-10-23T15:00:00Z");
    const t = await igLogin.refresh(ac(), now);
    expect(seen[0].query).toEqual({ grant_type: "ig_refresh_token", access_token: "IGLONG" });
    expect(t).toEqual({
      accessToken: "IGNEW",
      expiresAt: new Date(now + 5184000_000).toISOString(),
    });
  });

  it("health reads /me and spots a token for another account", async () => {
    on(mock, IGG, "GET", "/v26.0/me", 200, { user_id: "17841400000000001", username: "alexbrand" });
    expect(await igLogin.health(ac())).toMatchObject({ ok: true });
    on(mock, IGG, "GET", "/v26.0/me", 200, { user_id: "999", username: "other" });
    expect(await igLogin.health(ac())).toMatchObject({ ok: false });
    on(mock, IGG, "GET", "/v26.0/me", 400, {
      error: { message: "Error validating access token", type: "OAuthException", code: 190 },
    });
    await expect(igLogin.health(ac())).rejects.toMatchObject({
      kind: "auth",
      message: "Instagram: Error validating access token",
    });
  });
});

describe("Instagram adapter on Instagram Login accounts", () => {
  it("lists posts and comments on graph.instagram.com with the account token", async () => {
    const media = on(mock, IGG, "GET", "/v26.0/17841400000000001/media", 200, {
      data: [
        {
          id: "M1",
          caption: "Hello",
          timestamp: "2026-10-22T12:00:00+0000",
          permalink: "https://www.instagram.com/p/M1/",
          comments_count: 1,
          like_count: 4,
          media_type: "IMAGE",
          media_url: "https://cdn.example/m1.jpg",
        },
      ],
    });
    const comments = on(mock, IGG, "GET", "/v26.0/M1/comments", 200, {
      data: [{ id: "C1", text: "Nice", username: "fan", timestamp: "2026-10-22T13:00:00+0000" }],
    });
    const { items } = await ig.fetchInbox(ac());
    expect(media[0].query.access_token).toBe("IGLONG");
    expect(media[0].query.appsecret_proof).toBeUndefined();
    expect(comments).toHaveLength(1);
    expect(items.map((i) => [i.type, i.externalId, i.isOwn])).toEqual([
      ["post", "M1", true],
      ["comment", "C1", false],
    ]);
  });

  it("publishes an image through graph.instagram.com", async () => {
    on(mock, IGG, "GET", "/v26.0/17841400000000001/content_publishing_limit", 200, {
      data: [{ quota_usage: 1, config: { quota_total: 100 } }],
    });
    const create = on(mock, IGG, "POST", "/v26.0/17841400000000001/media", 200, { id: "CONT1" });
    on(mock, IGG, "GET", "/v26.0/CONT1", 200, { status_code: "FINISHED" });
    const pub = on(mock, IGG, "POST", "/v26.0/17841400000000001/media_publish", 200, { id: "M9" });
    on(mock, IGG, "GET", "/v26.0/M9", 200, { permalink: "https://www.instagram.com/p/M9/" });
    const r = await ig.publish(ac(), {
      text: "Launch",
      media: [{ type: "image", url: "https://cdn.example/a.jpg" }],
    });
    expect(create[0].body).toMatchObject({
      image_url: "https://cdn.example/a.jpg",
      caption: "Launch",
    });
    expect(pub[0].body).toEqual({ creation_id: "CONT1" });
    expect(r).toMatchObject({ externalId: "M9", url: "https://www.instagram.com/p/M9/" });
  });

  it("refuses a local video before any call (resumable upload is Facebook Login only)", async () => {
    await expect(
      ig.publish(ac(), { text: "", media: [{ type: "video", path: "/tmp/v.mp4" }] }),
    ).rejects.toMatchObject({
      kind: "invalid",
      message: expect.stringMatching(/public https URL \(MP4\/MOV\)/),
    });
  });
});
