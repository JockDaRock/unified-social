import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createHttp,
  DEFAULT_CONNECTORS,
  getProvider,
  createPkcePair,
  ProviderError,
} from "../src/index.js";
import { estimatePostCreate, X_PRICES } from "../src/x/pricing.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const A = "https://api.x.com";
const xc = DEFAULT_CONNECTORS.find((c) => c.id === "x");
const x = getProvider("x");
const publicApp = {
  clientId: "Q2xpZW50SUQxMjM0NTY",
  clientSecret: null,
  extra: { clientType: "public" },
};
const confApp = {
  clientId: "Q2xpZW50SUQxMjM0NTY",
  clientSecret: "SEKRET",
  extra: { clientType: "confidential", ownedReads: "yes" },
};

let mock, http, ledger, saved;
const spend = (cap = Infinity) => ({
  guard: ({ op, usd }) => {
    const mtd = ledger.reduce((s, r) => s + r.units * r.unitCost, 0);
    if (mtd + usd > cap) throw new ProviderError("cap", { provider: "x", kind: "spend_cap" });
    ledger.push({ guard: op, units: 0, unitCost: 0 });
  },
  record: (r) => ledger.push(r),
});
const future = () => new Date(Date.now() + 3600_000).toISOString();
const ac = (over = {}) => ({
  app: publicApp,
  http,
  account: { externalId: "42", handle: "alex", syncState: {} },
  tokens: { accessToken: "AT", refreshToken: "RT", expiresAt: future() },
  saveTokens: (t) => saved.push(t),
  spend: spend(),
  ...over,
});

beforeEach(() => {
  mock = createMockHttp();
  http = createHttp({ fetch: mock.fetch });
  ledger = [];
  saved = [];
});
afterEach(async () => mock.close());

describe("x oauth", () => {
  it("builds a PKCE S256 authorize URL with the requested scopes", () => {
    const pkce = createPkcePair();
    const u = new URL(
      xc.authorizeUrl({
        app: publicApp,
        redirectUri: "http://127.0.0.1:4777/oauth/x/callback",
        state: "S",
        pkce,
      }),
    );
    expect(u.origin + u.pathname).toBe("https://x.com/i/oauth2/authorize");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      response_type: "code",
      client_id: publicApp.clientId,
      redirect_uri: "http://127.0.0.1:4777/oauth/x/callback",
      scope: "tweet.read tweet.write users.read offline.access media.write",
      code_challenge: pkce.challenge,
      code_challenge_method: "S256",
    });
  });

  it("public client: exchanges the code with client_id + verifier, then reads /users/me", async () => {
    const tok = on(mock, A, "POST", "/2/oauth2/token", 200, {
      token_type: "bearer",
      expires_in: 7200,
      access_token: "AT1",
      refresh_token: "RT1",
      scope: "tweet.read users.read",
    });
    const me = on(mock, A, "GET", "/2/users/me", 200, {
      data: { id: "42", name: "Alex", username: "alex" },
    });
    const res = await xc.exchange({
      app: publicApp,
      redirectUri: "http://127.0.0.1:4777/oauth/x/callback",
      code: "C",
      codeVerifier: "V",
      http,
      spend: spend(),
    });
    expect(tok[0].body).toEqual({
      code: "C",
      grant_type: "authorization_code",
      redirect_uri: "http://127.0.0.1:4777/oauth/x/callback",
      code_verifier: "V",
      client_id: publicApp.clientId,
    });
    expect(tok[0].headers.authorization).toBeUndefined();
    expect(me[0].headers.authorization).toBe("Bearer AT1");
    expect(res.accounts[0]).toMatchObject({
      platform: "x",
      externalId: "42",
      handle: "alex",
      tokens: { accessToken: "AT1", refreshToken: "RT1" },
    });
    expect(new Date(res.accounts[0].tokens.expiresAt).getTime()).toBeGreaterThan(
      Date.now() + 7000_000,
    );
    expect(ledger.filter((r) => r.op)).toEqual([{ op: "read.user", units: 1, unitCost: 0.01 }]);
  });

  it("confidential client: uses HTTP Basic and omits client_id", async () => {
    const tok = on(mock, A, "POST", "/2/oauth2/token", 200, {
      access_token: "AT1",
      expires_in: 7200,
    });
    on(mock, A, "GET", "/2/users/me", 200, { data: { id: "42", username: "alex" } });
    const res = await xc.exchange({
      app: confApp,
      redirectUri: "r",
      code: "C",
      codeVerifier: "V",
      http,
    });
    expect(tok[0].headers.authorization).toBe(
      `Basic ${Buffer.from(`${confApp.clientId}:SEKRET`).toString("base64")}`,
    );
    expect(tok[0].body.client_id).toBeUndefined();
    expect(res.warnings[0]).toContain("refresh token");
  });

  it("refreshes (keeping the old refresh token if none is returned) and maps invalid_grant to auth", async () => {
    on(mock, A, "POST", "/2/oauth2/token", 200, { access_token: "AT2", expires_in: 7200 });
    const t = await xc.refresh(ac());
    expect(t).toMatchObject({ accessToken: "AT2", refreshToken: "RT" });
    on(mock, A, "POST", "/2/oauth2/token", 400, {
      error: "invalid_grant",
      error_description: "Value passed for the token was invalid.",
    });
    await expect(xc.refresh(ac())).rejects.toMatchObject({ kind: "auth" });
  });

  it("health makes no billed call while the token is fresh, and refreshes when expired", async () => {
    expect(await xc.health(ac())).toMatchObject({ ok: true });
    on(mock, A, "POST", "/2/oauth2/token", 200, {
      access_token: "AT3",
      refresh_token: "RT3",
      expires_in: 7200,
    });
    const h = await xc.health(
      ac({
        tokens: {
          accessToken: "old",
          refreshToken: "RT",
          expiresAt: new Date(Date.now() - 1000).toISOString(),
        },
      }),
    );
    expect(h).toMatchObject({ ok: true, detail: "Token refreshed" });
    expect(saved[0]).toMatchObject({ accessToken: "AT3", refreshToken: "RT3" });
    mock.assertDone();
  });

  it("revokes refresh and access tokens on disconnect", async () => {
    const rv = on(mock, A, "POST", "/2/oauth2/revoke", 200, { revoked: true }, { times: 2 });
    await xc.revoke(ac());
    expect(rv.map((r) => r.body.token_type_hint)).toEqual(["refresh_token", "access_token"]);
    expect(rv[0].body.client_id).toBe(publicApp.clientId);
  });
});

describe("x adapter", () => {
  it("creates a text post and records the $0.015 estimate", async () => {
    const r = on(mock, A, "POST", "/2/tweets", 201, { data: { id: "1001", text: "hi" } });
    const out = await x.publish(ac(), { text: "hi" });
    expect(r[0].body).toEqual({ text: "hi" });
    expect(out).toEqual({
      externalId: "1001",
      url: "https://x.com/alex/status/1001",
      scheduledRemote: false,
    });
    expect(ledger.filter((l) => l.op)).toEqual([{ op: "post.create", units: 1, unitCost: 0.015 }]);
  });

  it("prices posts containing a URL at $0.200", () => {
    expect(estimatePostCreate("see https://example.com")).toEqual({
      unitCost: 0.2,
      op: "post.create_with_url",
    });
    expect(estimatePostCreate("plain")).toEqual({
      unitCost: X_PRICES.postCreate,
      op: "post.create",
    });
  });

  it("replies with reply.in_reply_to_tweet_id", async () => {
    const r = on(mock, A, "POST", "/2/tweets", 201, { data: { id: "1002" } });
    await x.reply(ac(), { externalId: "999" }, "thanks!");
    expect(r[0].body).toEqual({ text: "thanks!", reply: { in_reply_to_tweet_id: "999" } });
  });

  it("uploads media in <=5MB chunks, waits for processing, then attaches it", async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "us-x-")), "clip.mp4");
    fs.writeFileSync(file, Buffer.alloc(5 * 1024 * 1024 + 10, 7));
    const init = on(mock, A, "POST", "/2/media/upload/initialize", 200, {
      data: { id: "777", expires_after_secs: 86400 },
    });
    const app = on(mock, A, "POST", "/2/media/upload/777/append", 200, {}, { times: 2 });
    on(mock, A, "POST", "/2/media/upload/777/finalize", 200, {
      data: { id: "777", processing_info: { state: "pending", check_after_secs: 2 } },
    });
    const st = on(mock, A, "GET", "/2/media/upload", 200, {
      data: { id: "777", processing_info: { state: "succeeded" } },
    });
    const tw = on(mock, A, "POST", "/2/tweets", 201, { data: { id: "1003" } });
    const sleeps = [];
    await x.publish(
      ac(),
      { text: "video", media: [{ type: "video", path: file }] },
      { sleep: async (ms) => sleeps.push(ms) },
    );
    expect(init[0].body).toEqual({
      media_type: "video/mp4",
      total_bytes: 5 * 1024 * 1024 + 10,
      media_category: "tweet_video",
    });
    expect(app).toHaveLength(2);
    expect(String(app[0].headers["content-type"])).toContain("multipart/form-data");
    expect(st[0].query).toEqual({ command: "STATUS", media_id: "777" });
    expect(sleeps).toEqual([2000]);
    expect(tw[0].body).toEqual({ text: "video", media: { media_ids: ["777"] } });
  });

  it("refreshes once on 401 and retries", async () => {
    on(mock, A, "POST", "/2/tweets", 401, {
      title: "Unauthorized",
      status: 401,
      detail: "Unauthorized",
    });
    on(mock, A, "POST", "/2/oauth2/token", 200, {
      access_token: "AT-NEW",
      refresh_token: "RT-NEW",
      expires_in: 7200,
    });
    const ok = on(mock, A, "POST", "/2/tweets", 201, { data: { id: "1004" } });
    await x.publish(ac(), { text: "retry" });
    expect(ok[0].headers.authorization).toBe("Bearer AT-NEW");
    expect(saved[0]).toMatchObject({ accessToken: "AT-NEW", refreshToken: "RT-NEW" });
  });

  it("refreshes proactively when the access token is about to expire", async () => {
    on(mock, A, "POST", "/2/oauth2/token", 200, { access_token: "AT-PRE", expires_in: 7200 });
    const ok = on(mock, A, "POST", "/2/tweets", 201, { data: { id: "1005" } });
    await x.publish(
      ac({
        tokens: {
          accessToken: "AT",
          refreshToken: "RT",
          expiresAt: new Date(Date.now() + 10_000).toISOString(),
        },
      }),
      { text: "pre" },
    );
    expect(ok[0].headers.authorization).toBe("Bearer AT-PRE");
  });

  it("maps 429 with x-rate-limit-reset to rate_limit + retryAfterSec", async () => {
    const reset = Math.floor(Date.now() / 1000) + 90;
    on(
      mock,
      A,
      "POST",
      "/2/tweets",
      429,
      { title: "Too Many Requests" },
      {
        headers: {
          "x-rate-limit-limit": "100",
          "x-rate-limit-remaining": "0",
          "x-rate-limit-reset": String(reset),
        },
      },
    );
    const err = await x.publish(ac(), { text: "x" }).catch((e) => e);
    expect(err).toMatchObject({ kind: "rate_limit", status: 429 });
    expect(err.retryAfterSec).toBeGreaterThan(80);
    expect(err.retryAfterSec).toBeLessThanOrEqual(91);
  });

  it("blocks the call before any HTTP when the spending cap would be exceeded", async () => {
    const err = await x.publish(ac({ spend: spend(0.01) }), { text: "over cap" }).catch((e) => e);
    expect(err.kind).toBe("spend_cap");
    mock.assertDone();
  });

  it("reads mentions incrementally into inbox items with owned-read pricing", async () => {
    const tl = on(mock, A, "GET", "/2/users/42/tweets", 200, { data: [], meta: {} });
    const m = on(mock, A, "GET", "/2/users/42/mentions", 200, {
      data: [
        {
          id: "2001",
          text: "@alex hi",
          author_id: "7",
          created_at: "2026-10-21T10:00:00.000Z",
          conversation_id: "1990",
          referenced_tweets: [{ type: "replied_to", id: "1995" }],
        },
        { id: "2000", text: "self", author_id: "42" },
      ],
      includes: { users: [{ id: "7", username: "fan", name: "Fan" }] },
      meta: { newest_id: "2001", result_count: 2 },
    });
    const res = await x.fetchInbox(
      ac({
        app: confApp,
        account: { externalId: "42", handle: "alex", syncState: { mentionsSinceId: "1999" } },
      }),
    );
    expect(m[0].query).toMatchObject({
      since_id: "1999",
      max_results: "20",
      expansions: "author_id",
    });
    expect(res.items).toEqual([
      {
        type: "mention",
        externalId: "2001",
        parentExternalId: "1995",
        postExternalId: "1990",
        author: "fan",
        authorId: "7",
        text: "@alex hi",
        receivedAt: "2026-10-21T10:00:00.000Z",
        permalink: "https://x.com/fan/status/2001",
      },
    ]);
    expect(res.syncState).toEqual({ mentionsSinceId: "2001" });
    expect(tl[0].query).toMatchObject({ max_results: "10" });
    expect(tl[0].query.since_id).toBeUndefined();
    expect(ledger.filter((l) => l.op)).toEqual([
      { op: "read.tweets", units: 0, unitCost: 0.001, detail: { ownedReads: true } },
      { op: "read.mentions", units: 2, unitCost: 0.001, detail: { ownedReads: true } },
      { op: "read.users_expansion", units: 1, unitCost: 0.01, detail: { conservative: true } },
    ]);
  });

  // Regression: X posts never reached the Unified Inbox because the inbox sync only read mentions
  // (own posts came only from the daily metrics sync).
  it("reads the account's own posts into the inbox, incrementally by since_id", async () => {
    const tl = on(mock, A, "GET", "/2/users/42/tweets", 200, {
      data: [
        {
          id: "3002",
          text: "@fan thanks",
          author_id: "42",
          created_at: "2026-10-23T12:05:00.000Z",
          conversation_id: "3001",
          referenced_tweets: [{ type: "replied_to", id: "2999" }],
          public_metrics: { reply_count: 0, like_count: 1 },
        },
        {
          id: "3001",
          text: "Launch day",
          author_id: "42",
          created_at: "2026-10-23T12:00:00.000Z",
          conversation_id: "3001",
          public_metrics: { reply_count: 4, like_count: 12 },
        },
      ],
      meta: { newest_id: "3002", result_count: 2 },
    });
    on(mock, A, "GET", "/2/users/42/mentions", 200, { data: [], meta: { result_count: 0 } });
    const acct = { externalId: "42", handle: "alex", syncState: { mentionsSinceId: "2001" } };
    const res = await x.fetchInbox(ac({ account: acct }));
    expect(tl[0].query.since_id).toBeUndefined();
    expect(res.items).toEqual([
      {
        type: "reply",
        externalId: "3002",
        parentExternalId: "2999",
        postExternalId: "3001",
        author: "alex",
        authorId: "42",
        text: "@fan thanks",
        receivedAt: "2026-10-23T12:05:00.000Z",
        permalink: "https://x.com/alex/status/3002",
        isOwn: true,
        commentCount: 0,
        likeCount: 1,
      },
      {
        type: "post",
        externalId: "3001",
        parentExternalId: null,
        postExternalId: "3001",
        author: "alex",
        authorId: "42",
        text: "Launch day",
        receivedAt: "2026-10-23T12:00:00.000Z",
        permalink: "https://x.com/alex/status/3001",
        isOwn: true,
        commentCount: 4,
        likeCount: 12,
      },
    ]);
    // Mentions since_id is kept (merged by the caller); the own timeline gets its own since_id.
    expect(res.syncState).toEqual({ tweetsSinceId: "3002" });
    mock.assertDone();
    // Next sync asks only for newer posts.
    const tl2 = on(mock, A, "GET", "/2/users/42/tweets", 200, { data: [], meta: {} });
    on(mock, A, "GET", "/2/users/42/mentions", 200, { data: [], meta: {} });
    await x.fetchInbox(
      ac({ account: { ...acct, syncState: { mentionsSinceId: "2001", tweetsSinceId: "3002" } } }),
    );
    expect(tl2[0].query).toMatchObject({ since_id: "3002", max_results: "20" });
  });

  it("collects public_metrics for own posts", async () => {
    on(mock, A, "GET", "/2/users/42/tweets", 200, {
      data: [
        {
          id: "1001",
          text: "hi",
          public_metrics: {
            like_count: 3,
            retweet_count: 1,
            reply_count: 0,
            quote_count: 0,
            impression_count: 120,
          },
        },
      ],
    });
    const res = await x.fetchMetrics(ac());
    expect(res.snapshots.find((s) => s.metric === "impression_count")).toMatchObject({
      targetType: "post",
      externalId: "1001",
      value: 120,
    });
    expect(ledger.find((l) => l.op === "read.tweets")).toMatchObject({ units: 1, unitCost: 0.005 });
  });

  it("validates media count (max 4) and empty posts", () => {
    expect(x.validate({ text: "" })).toHaveLength(1);
    expect(
      x.validate({ text: "a", media: Array(5).fill({ type: "image", path: "a.jpg" }) })[0],
    ).toContain("at most 4");
  });
});
