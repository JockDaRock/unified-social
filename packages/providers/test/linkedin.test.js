import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import * as li from "../src/linkedin/adapter.js";
import { encKey, qs, raw, list, classifyLinkedInError } from "../src/linkedin/client.js";
import { linkedinConnector, linkedinCmaConnector } from "../src/linkedin/connector.js";
import { ProviderError } from "../src/lib/http.js";

/** Fake http: routes are [method, urlPrefix, response | (req) => response]. */
function fakeHttp(routes) {
  const calls = [];
  return {
    calls,
    async request(req) {
      calls.push(req);
      const r = routes.find(
        ([m, prefix]) => (req.method ?? "GET") === m && req.url.startsWith(prefix),
      );
      if (!r) throw new Error(`unexpected ${req.method ?? "GET"} ${req.url}`);
      const res = typeof r[2] === "function" ? r[2](req) : r[2];
      if (res.status >= 400) {
        const e = req.classify(res.status, res.data, new Headers());
        throw new ProviderError(e.message, { provider: "linkedin", ...e });
      }
      return {
        status: res.status ?? 200,
        data: res.data ?? null,
        headers: new Headers(res.headers ?? {}),
      };
    },
  };
}

const R = "https://api.linkedin.com/rest";
const T0 = Date.now();
const ORG = "urn:li:organization:12345";
const ME = "urn:li:person:abc123";
const orgAc = (http, extra = {}) => ({
  app: { extra: { apiVersion: "202610" } },
  tokens: { accessToken: "AT" },
  http,
  account: {
    externalId: ORG,
    displayName: "Acme Co",
    capabilities: ["publish", "comments", "reply", "mentions", "analytics"],
    meta: { kind: "organization", urn: ORG, memberUrn: ME, grantedScopes: [] },
    syncState: {},
    ...extra,
  },
});
const personAc = (http, caps = ["publish"], scopes = ["openid", "profile", "w_member_social"]) => ({
  app: { extra: {} },
  tokens: { accessToken: "AT" },
  http,
  account: {
    externalId: ME,
    displayName: "Alex Rivera",
    capabilities: caps,
    meta: { kind: "person", urn: ME, memberUrn: ME, grantedScopes: scopes },
  },
});

describe("LinkedIn Rest.li encoding and little text", () => {
  it("encodes path keys fully and keeps List()/() syntax in queries", () => {
    expect(encKey("urn:li:comment:(urn:li:activity:1,2)")).toBe(
      "urn%3Ali%3Acomment%3A%28urn%3Ali%3Aactivity%3A1%2C2%29",
    );
    expect(
      qs({ q: "author", author: ORG, ids: raw(list(["urn:li:share:1", "urn:li:share:2"])) }),
    ).toBe(
      "q=author&author=urn%3Ali%3Aorganization%3A12345&ids=List(urn%3Ali%3Ashare%3A1,urn%3Ali%3Ashare%3A2)",
    );
  });

  it("escapes reserved characters and keeps hashtags", () => {
    const t = "Launch (beta) #AI_news & 50% *off* @team";
    const l = li.toLittleText(t);
    expect(l).toBe("Launch \\(beta\\) {hashtag|\\#|AI\\_news} & 50% \\*off\\* \\@team");
    expect(li.fromLittleText(l)).toBe(t);
    expect(li.fromLittleText("Hi @[Acme Co](urn:li:organization:1)")).toBe("Hi Acme Co");
    expect(li.toLittleText("https://x.com/a#frag")).toBe("https://x.com/a\\#frag");
  });

  it("validates media combinations, types and length", () => {
    expect(li.validate({ text: "x".repeat(3001) })[0]).toMatch(/3000/);
    expect(
      li.validate({
        text: "a",
        media: [
          { type: "video", path: "a.mp4" },
          { type: "image", path: "b.png" },
        ],
      })[0],
    ).toMatch(/either one video/);
    expect(li.validate({ text: "a", media: [{ type: "image", path: "b.webp" }] })[0]).toMatch(
      /JPG, PNG or GIF/,
    );
    expect(
      li.validate({
        text: "a",
        media: Array.from({ length: 21 }, () => ({ type: "image", path: "b.png" })),
      })[0],
    ).toMatch(/20 images/);
    expect(li.validate({ text: "ok" })).toEqual([]);
  });

  it("classifies 403 as a CMA permission hint and 429 as a daily rate limit", () => {
    expect(classifyLinkedInError(403, { message: "Not enough permissions" })).toMatchObject({
      kind: "permission",
      needsCma: true,
    });
    expect(classifyLinkedInError(429, {})).toMatchObject({ kind: "rate_limit" });
    expect(classifyLinkedInError(401, {})).toMatchObject({ kind: "auth" });
  });
});

describe("LinkedIn publishing (fake HTTP)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "li-media-"));
  const png = path.join(dir, "a.png");
  fs.writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const mp4 = path.join(dir, "v.mp4");
  fs.writeFileSync(mp4, Buffer.alloc(10, 1));

  it("posts text with a link as an article card (title from the page)", async () => {
    const http = fakeHttp([
      [
        "GET",
        "https://example.com/",
        { data: { raw: '<meta property="og:title" content="Example &amp; Co"><title>x</title>' } },
      ],
      ["POST", `${R}/posts`, { status: 201, headers: { "x-restli-id": "urn:li:share:9" } }],
    ]);
    const out = await li.publish(personAc(http), { text: "Read https://example.com/ #news" });
    expect(out).toEqual({
      externalId: "urn:li:share:9",
      url: "https://www.linkedin.com/feed/update/urn:li:share:9/",
      scheduledRemote: false,
    });
    const post = http.calls.at(-1);
    expect(post.headers).toMatchObject({
      "linkedin-version": "202610",
      "x-restli-protocol-version": "2.0.0",
      authorization: "Bearer AT",
    });
    expect(post.json).toMatchObject({
      author: ME,
      commentary: "Read https://example.com/ {hashtag|\\#|news}",
      visibility: "PUBLIC",
      lifecycleState: "PUBLISHED",
      content: { article: { source: "https://example.com/", title: "Example & Co" } },
    });
  });

  it("uploads one image, then several as a multi-image post, as the Page", async () => {
    let n = 0;
    const http = fakeHttp([
      [
        "POST",
        `${R}/images?action=initializeUpload`,
        () => ({
          data: {
            value: {
              uploadUrl: `https://www.linkedin.com/dms-uploads/${++n}`,
              image: `urn:li:image:${n}`,
            },
          },
        }),
      ],
      ["PUT", "https://www.linkedin.com/dms-uploads/", { status: 201 }],
      ["POST", `${R}/posts`, { status: 201, headers: { "x-restli-id": "urn:li:share:10" } }],
    ]);
    await li.publish(orgAc(http), {
      text: "One",
      media: [{ type: "image", path: png, altText: "logo" }],
    });
    expect(http.calls.find((c) => c.url.includes("initializeUpload")).json).toEqual({
      initializeUploadRequest: { owner: ORG },
    });
    expect(http.calls.at(-1).json.content).toEqual({
      media: { id: "urn:li:image:1", altText: "logo" },
    });
    await li.publish(orgAc(http), {
      text: "Two",
      media: [
        { type: "image", path: png },
        { type: "image", path: png },
      ],
    });
    expect(http.calls.at(-1).json.content).toEqual({
      multiImage: { images: [{ id: "urn:li:image:2" }, { id: "urn:li:image:3" }] },
    });
    expect(http.calls.at(-1).json.author).toBe(ORG);
  });

  it("uploads a video in parts with ETags, finalizes and waits for AVAILABLE", async () => {
    const http = fakeHttp([
      [
        "POST",
        `${R}/videos?action=initializeUpload`,
        {
          data: {
            value: {
              video: "urn:li:video:7",
              uploadToken: "",
              uploadInstructions: [
                { uploadUrl: "https://www.linkedin.com/dms-uploads/v1", firstByte: 0, lastByte: 4 },
                { uploadUrl: "https://www.linkedin.com/dms-uploads/v2", firstByte: 5, lastByte: 9 },
              ],
            },
          },
        },
      ],
      ["PUT", "https://www.linkedin.com/dms-uploads/v1", { headers: { etag: '"e1"' } }],
      ["PUT", "https://www.linkedin.com/dms-uploads/v2", { headers: { etag: '"e2"' } }],
      ["POST", `${R}/videos?action=finalizeUpload`, { status: 200 }],
      ["GET", `${R}/videos/urn%3Ali%3Avideo%3A7`, { data: { status: "AVAILABLE" } }],
      ["POST", `${R}/posts`, { status: 201, headers: { "x-restli-id": "urn:li:ugcPost:11" } }],
    ]);
    const out = await li.publish(
      personAc(http),
      { text: "Clip", media: [{ type: "video", path: mp4 }] },
      { sleep: async () => {} },
    );
    expect(out.externalId).toBe("urn:li:ugcPost:11");
    const puts = http.calls.filter((c) => c.method === "PUT");
    expect(puts.map((p) => p.body.length)).toEqual([5, 5]);
    expect(
      http.calls.find((c) => c.url.includes("finalizeUpload")).json.finalizeUploadRequest,
    ).toEqual({ video: "urn:li:video:7", uploadToken: "", uploadedPartIds: ["e1", "e2"] });
    expect(http.calls.at(-1).json.content).toEqual({ media: { id: "urn:li:video:7" } });
  });

  it("refuses Page posting without w_organization_social with a CMA hint", async () => {
    const ac = orgAc(fakeHttp([]));
    ac.account.capabilities = [];
    await expect(li.publish(ac, { text: "x" })).rejects.toMatchObject({
      kind: "permission",
      needsCma: true,
    });
  });
});

describe("LinkedIn inbox, replies and analytics (fake HTTP)", () => {
  it("has no inbox for personal profiles and makes no calls", async () => {
    const http = fakeHttp([]);
    const r = await li.fetchInbox(personAc(http));
    expect(r.items).toEqual([]);
    expect(r.skipped[0].reason).toMatch(/r_member_social is closed/);
    expect(http.calls).toHaveLength(0);
  });

  it("reads Page posts plus comments and mentions from notifications (2 calls)", async () => {
    const http = fakeHttp([
      [
        "GET",
        `${R}/posts?q=author&author=urn%3Ali%3Aorganization%3A12345`,
        {
          data: {
            elements: [
              { id: "urn:li:share:1", commentary: "Hello \\(world\\)", publishedAt: 1761000000000 },
            ],
          },
        },
      ],
      [
        "GET",
        `${R}/organizationalEntityNotifications?q=criteria&actions=List(COMMENT,SHARE_MENTION)`,
        {
          data: {
            elements: [
              {
                action: "COMMENT",
                lastModifiedAt: T0 - 2000,
                sourcePost: "urn:li:activity:5",
                decoratedSourcePost: { entity: "urn:li:share:1" },
                decoratedGeneratedActivity: {
                  comment: {
                    entity: "urn:li:comment:(urn:li:activity:5, 77)",
                    owner: "urn:li:person:zz",
                    text: "Nice!",
                  },
                },
              },
              {
                action: "SHARE_MENTION",
                lastModifiedAt: T0 - 1000,
                generatedActivity: "urn:li:share:2",
                decoratedGeneratedActivity: {
                  share: { owner: "urn:li:person:yy", text: "Thanks Acme Co" },
                },
              },
            ],
          },
        },
      ],
    ]);
    const r = await li.fetchInbox(orgAc(http));
    expect(http.calls).toHaveLength(2);
    expect(http.calls[0].headers["x-restli-method"]).toBe("FINDER");
    expect(r.items.map((i) => [i.type, i.externalId, i.text])).toEqual([
      ["post", "urn:li:share:1", "Hello (world)"],
      ["comment", "urn:li:comment:(urn:li:activity:5,77)", "Nice!"],
      ["mention", "urn:li:share:2", "Thanks Acme Co"],
    ]);
    expect(r.items[1]).toMatchObject({
      postExternalId: "urn:li:share:1",
      author: "LinkedIn member",
      isOwn: false,
    });
    expect(r.syncState.notificationsSince).toBe(T0 - 999);
  });

  it("falls back to per-post comments without rw_organization_admin", async () => {
    const http = fakeHttp([
      [
        "GET",
        `${R}/posts?`,
        { data: { elements: [{ id: "urn:li:share:1", commentary: "P", publishedAt: 1 }] } },
      ],
      [
        "GET",
        `${R}/socialActions/urn%3Ali%3Ashare%3A1/comments`,
        {
          data: {
            elements: [
              {
                id: "8",
                object: "urn:li:activity:5",
                actor: ORG,
                message: { text: "Ours" },
                created: { time: 2 },
              },
              {
                id: "9",
                object: "urn:li:activity:5",
                actor: "urn:li:person:q",
                message: { text: "Q?" },
                created: { time: 3 },
                parentComment: "urn:li:comment:(urn:li:activity:5,8)",
              },
            ],
          },
        },
      ],
    ]);
    const ac = orgAc(http);
    ac.account.capabilities = ["publish", "comments", "reply"];
    const r = await li.fetchInbox(ac);
    expect(r.items.slice(1).map((i) => [i.type, i.externalId, i.isOwn])).toEqual([
      ["comment", "urn:li:comment:(urn:li:activity:5,8)", true],
      ["reply", "urn:li:comment:(urn:li:activity:5,9)", false],
    ]);
    expect(r.skipped[0].what).toBe("mentions");
  });

  it("replies as the Page, nesting under the top-level comment", async () => {
    const http = fakeHttp([
      [
        "POST",
        `${R}/socialActions/`,
        (req) => ({ status: 201, data: { id: "99", object: req.json.object } }),
      ],
    ]);
    const out = await li.reply(
      orgAc(http),
      {
        type: "reply",
        externalId: "urn:li:comment:(urn:li:activity:5,9)",
        parentExternalId: "urn:li:comment:(urn:li:activity:5,8)",
        postExternalId: "urn:li:share:1",
      },
      "Thanks!",
    );
    const c = http.calls[0];
    expect(c.url).toBe(
      `${R}/socialActions/urn%3Ali%3Acomment%3A%28urn%3Ali%3Aactivity%3A5%2C8%29/comments`,
    );
    expect(c.json).toEqual({
      actor: ORG,
      object: "urn:li:share:1",
      message: { text: "Thanks!" },
      parentComment: "urn:li:comment:(urn:li:activity:5,8)",
    });
    expect(out.externalId).toBe("urn:li:comment:(urn:li:share:1,99)");
    await li.reply(
      orgAc(http),
      { type: "post", externalId: "urn:li:share:1", postExternalId: "urn:li:share:1" },
      "Hi",
    );
    expect(http.calls[1].json).toEqual({
      actor: ORG,
      object: "urn:li:share:1",
      message: { text: "Hi" },
    });
    await expect(
      li.reply(personAc(http), { type: "post", externalId: "urn:li:share:1" }, "x"),
    ).rejects.toThrow(/sent as a Page/);
  });

  it("collects Page daily share/follower statistics and per-post lifetime stats", async () => {
    const day = Date.UTC(2026, 9, 21);
    const http = fakeHttp([
      [
        "GET",
        `${R}/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=urn%3Ali%3Aorganization%3A12345&timeIntervals=`,
        {
          data: {
            elements: [
              {
                timeRange: { start: day, end: day + 86400000 },
                totalShareStatistics: {
                  impressionCount: 100,
                  uniqueImpressionsCount: 80,
                  clickCount: 5,
                  likeCount: 3,
                  commentCount: 1,
                  shareCount: 1,
                },
              },
            ],
          },
        },
      ],
      [
        "GET",
        `${R}/organizationalEntityFollowerStatistics`,
        {
          data: {
            elements: [
              {
                timeRange: { start: day },
                followerGains: { organicFollowerGain: 4, paidFollowerGain: 1 },
              },
            ],
          },
        },
      ],
      [
        "GET",
        `${R}/networkSizes/urn%3Ali%3Aorganization%3A12345`,
        { data: { firstDegreeSize: 321 } },
      ],
      [
        "GET",
        `${R}/posts?`,
        { data: { elements: [{ id: "urn:li:share:1", commentary: "P", publishedAt: 1 }] } },
      ],
      [
        "GET",
        `${R}/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=urn%3Ali%3Aorganization%3A12345&shares=List(urn%3Ali%3Ashare%3A1)`,
        {
          data: {
            elements: [
              {
                share: "urn:li:share:1",
                totalShareStatistics: {
                  impressionCount: 50,
                  likeCount: 2,
                  commentCount: 1,
                  clickCount: 0,
                  shareCount: 0,
                },
              },
            ],
          },
        },
      ],
    ]);
    const r = await li.fetchMetrics(orgAc(http), {
      since: new Date(day),
      until: new Date(day + 86400000),
    });
    const v = (m, t = "account") =>
      r.snapshots.find((s) => s.metric === m && s.targetType === t)?.value;
    expect([
      v("impressions"),
      v("engagements"),
      v("followers_gained"),
      v("followers"),
      v("impressions", "post"),
    ]).toEqual([100, 10, 5, 321, 50]);
    expect(r.posts[0].metrics).toEqual({ like_count: 2, reply_count: 1 });
    expect(http.calls[0].url).toContain("timeIntervals=(timeRange:(start:");
  });

  it("skips profile analytics without CMA scopes (no calls)", async () => {
    const http = fakeHttp([]);
    const r = await li.fetchMetrics(personAc(http));
    expect(r.snapshots).toEqual([]);
    expect(r.skipped[0].reason).toMatch(/Community Management API/);
    expect(http.calls).toHaveLength(0);
  });

  it("reads profile creator analytics with r_member_postAnalytics", async () => {
    const http = fakeHttp([
      [
        "GET",
        `${R}/memberCreatorPostAnalytics?q=me&queryType=`,
        (req) => ({
          data: {
            elements: [
              {
                count: req.url.includes("IMPRESSION") ? 40 : 2,
                dateRange: { start: { year: 2026, month: 10, day: 21 } },
              },
            ],
          },
        }),
      ],
      [
        "GET",
        `${R}/memberFollowersCount?q=me`,
        { data: { elements: [{ memberFollowersCount: 900 }] } },
      ],
    ]);
    const ac = personAc(
      http,
      ["publish", "analytics"],
      ["r_member_postAnalytics", "r_member_profileAnalytics"],
    );
    const r = await li.fetchMetrics(ac, {
      since: new Date(Date.UTC(2026, 9, 21)),
      until: new Date(Date.UTC(2026, 9, 22)),
    });
    const v = (m) => r.snapshots.find((s) => s.metric === m)?.value;
    expect([v("impressions"), v("engagements"), v("followers")]).toEqual([40, 6, 900]);
    expect(http.calls[0].url).toContain(
      "dateRange=(start:(day:18,month:10,year:2026),end:(day:22,month:10,year:2026))",
    );
  });

  it("history backfill reads only the daily series: exact range, no follower or post reads", async () => {
    const http = fakeHttp([
      [
        "GET",
        `${R}/memberCreatorPostAnalytics?q=me&queryType=`,
        {
          data: {
            elements: [{ count: 3, dateRange: { start: { year: 2026, month: 1, day: 5 } } }],
          },
        },
      ],
    ]);
    const ac = personAc(
      http,
      ["publish", "analytics"],
      ["r_member_postAnalytics", "r_member_profileAnalytics"],
    );
    const r = await li.fetchMetrics(ac, {
      since: new Date(Date.UTC(2026, 0, 1)),
      until: new Date(Date.UTC(2026, 0, 31)),
      history: true,
    });
    expect(http.calls.every((c) => c.url.includes("memberCreatorPostAnalytics"))).toBe(true);
    expect(http.calls[0].url).toContain(
      "dateRange=(start:(day:1,month:1,year:2026),end:(day:31,month:1,year:2026))",
    );
    expect(r.snapshots.some((x) => x.metric === "followers")).toBe(false);
    expect(r.snapshots.find((x) => x.metric === "impressions")).toMatchObject({
      date: "2026-01-05",
      value: 3,
    });
  });

  it("uses the local call budget for every API call", async () => {
    let taken = 0;
    const ac = orgAc(fakeHttp([["GET", `${R}/posts?`, { data: { elements: [] } }]]));
    ac.budget = {
      take: () => {
        if (++taken > 1)
          throw new ProviderError("budget", { provider: "linkedin", kind: "rate_limit" });
      },
    };
    await li.listOwnPosts(ac);
    await expect(li.listOwnPosts(ac)).rejects.toMatchObject({ kind: "rate_limit" });
  });
});

describe("LinkedIn connectors", () => {
  it("personal app asks only for OIDC + w_member_social; CMA app for the ticked scopes", () => {
    const u = new URL(
      linkedinConnector.authorizeUrl({
        app: { clientId: "77abcdef12" },
        redirectUri: "http://localhost:4777/oauth/linkedin/callback",
        state: "S",
      }),
    );
    expect(u.origin + u.pathname).toBe("https://www.linkedin.com/oauth/v2/authorization");
    expect(u.searchParams.get("scope")).toBe("openid profile w_member_social");
    expect(u.searchParams.get("response_type")).toBe("code");
    const app = {
      clientId: "77abcdef12",
      extra: { scopes: "w_organization_social r_organization_social rw_organization_admin" },
    };
    expect(linkedinCmaConnector.scopesFor(app)).toEqual([
      "w_organization_social",
      "r_organization_social",
      "rw_organization_admin",
    ]);
    expect(
      new URL(
        linkedinCmaConnector.authorizeUrl({
          app,
          redirectUri: "http://localhost:4777/oauth/linkedin_cma/callback",
          state: "S",
        }),
      ).searchParams.get("scope"),
    ).toBe("w_organization_social r_organization_social rw_organization_admin");
  });

  it("validates the app form", () => {
    expect(
      linkedinConnector.validateApp({
        clientId: "bad id",
        hasSecret: false,
        extra: { apiVersion: "2026" },
      }),
    ).toHaveLength(3);
    expect(
      linkedinConnector.validateApp({
        clientId: "77abcdef12",
        hasSecret: true,
        extra: { apiVersion: "202610" },
      }),
    ).toEqual([]);
  });
});
