import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createUsageService } from "../src/services/usage.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const host = "127.0.0.1:4777";
const W = "https://www.linkedin.com";
const API = "https://api.linkedin.com";
let ctx, app, mock, owner, agent, svc;

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-li-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

const inject = (method, url, payload, headers = owner) =>
  app.inject({ method, url, headers, payload });

async function oauth(connector, tokenBody, mockRest) {
  const start = (await inject("POST", `/v1/oauth/${connector}/start`)).json();
  const au = new URL(start.authorizeUrl);
  const tok = on(mock, W, "POST", "/oauth/v2/accessToken", 200, tokenBody);
  mockRest();
  const cb = await app.inject({
    url: `/v1/oauth/${connector}/callback?code=AQT1&state=${au.searchParams.get("state")}`,
    headers: { host },
  });
  expect(cb.statusCode).toBe(302);
  const did = new URLSearchParams(cb.headers.location.split("?")[1]).get("discovery");
  return { au, tok, did };
}

async function connectPersonal({ expiresIn = 5184000 } = {}) {
  const saved = await inject("PUT", "/v1/developer-apps/linkedin", {
    clientId: "77abcdef12",
    clientSecret: "LISECRET",
  });
  expect(saved.statusCode).toBe(200);
  const r = await oauth(
    "linkedin",
    { access_token: "LIAT", expires_in: expiresIn, scope: "openid profile w_member_social" },
    () =>
      on(mock, API, "GET", "/v2/userinfo", 200, {
        sub: "abc123",
        name: "Alex Rivera",
        picture: "https://media.licdn.com/p.jpg",
      }),
  );
  const conn = (
    await inject("POST", `/v1/oauth/discoveries/${r.did}/connect`, { indexes: [0] })
  ).json();
  return { ...r, account: conn.accounts[0] };
}

const CMA_SCOPES =
  "r_basicprofile w_member_social r_organization_social w_organization_social w_organization_social_feed rw_organization_admin";

async function connectCma() {
  const saved = await inject("PUT", "/v1/developer-apps/linkedin_cma", {
    clientId: "88cmaapp99",
    clientSecret: "CMASECRET",
    extra: { scopes: CMA_SCOPES },
  });
  expect(saved.statusCode).toBe(200);
  const r = await oauth(
    "linkedin_cma",
    { access_token: "CMAAT", expires_in: 5184000, scope: CMA_SCOPES.replace(/ /g, ",") },
    () => {
      on(mock, API, "GET", "/v2/me", 200, {
        id: "abc123",
        localizedFirstName: "Alex",
        localizedLastName: "Rivera",
        vanityName: "alexrivera",
      });
      on(mock, API, "GET", "/rest/organizationAcls", 200, {
        elements: [
          { organization: "urn:li:organization:111", role: "ADMINISTRATOR", state: "APPROVED" },
          { organization: "urn:li:organization:222", role: "ADMINISTRATOR", state: "APPROVED" },
        ],
      });
      on(mock, API, "GET", "/rest/organizations/111", 200, {
        localizedName: "Acme Co",
        vanityName: "acmeco",
      });
      on(mock, API, "GET", "/rest/organizations/222", 200, {
        localizedName: "Side Project",
        vanityName: "side",
      });
    },
  );
  return r;
}

describe("LinkedIn setup and connection (mocked HTTP)", () => {
  it("lists both app setups with their scopes, steps and redirect URIs", async () => {
    const p = (await inject("GET", "/v1/setup/platforms/linkedin")).json();
    expect(p.scopes).toEqual(["openid", "profile", "w_member_social"]);
    expect(p.guide.steps.map((s) => s.title).join(" | ")).toMatch(/two free products/);
    const saved = (
      await inject("PUT", "/v1/developer-apps/linkedin_cma", {
        clientId: "88cmaapp99",
        clientSecret: "CMASECRET",
        extra: { scopes: "w_organization_social rw_organization_admin" },
      })
    ).json();
    expect(saved.redirectUri).toBe("http://localhost:4777/v1/oauth/linkedin_cma/callback");
    expect(saved.hasSecret).toBe(true);
    expect(JSON.stringify(saved)).not.toContain("CMASECRET");
    const cma = (await inject("GET", "/v1/setup/platforms/linkedin_cma")).json();
    expect(cma.scopes).toEqual(["w_organization_social", "rw_organization_admin"]);
    // Stored in the additive connector_apps table, not developer_apps.
    expect(ctx.db.prepare("SELECT platform FROM connector_apps").all()).toEqual([
      { platform: "linkedin_cma" },
    ]);
    const bad = await inject("PUT", "/v1/developer-apps/linkedin_cma", {
      clientId: "88cmaapp99",
      extra: { scopes: "w_organization_social not_a_scope" },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("connects the personal profile with OIDC and shows Needs reconnect before expiry", async () => {
    const { au, tok, account } = await connectPersonal({ expiresIn: 3 * 86400 });
    expect(au.searchParams.get("scope")).toBe("openid profile w_member_social");
    expect(au.searchParams.get("redirect_uri")).toBe(
      "http://localhost:4777/v1/oauth/linkedin/callback",
    );
    expect(tok[0].body).toMatchObject({
      grant_type: "authorization_code",
      code: "AQT1",
      client_id: "77abcdef12",
    });
    expect(account).toMatchObject({
      platform: "linkedin",
      connector: "linkedin",
      externalId: "urn:li:person:abc123",
      displayName: "Alex Rivera",
      capabilities: ["publish"],
      refreshable: false,
      autoRefresh: false,
      tokenExpiresSoon: true,
    });
    expect(account.meta.limitations.join(" ")).toMatch(/Community Management API/);
    expect(svc.connections.refreshCandidates()).toEqual([]);
    const r = await inject("POST", `/v1/accounts/${account.id}/refresh`);
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toMatch(/refresh token/);
    expect(svc.connections.getAccountRow(account.id).status).toBe("connected");
    // Inbox: nothing to read for profiles, and no API call made.
    const s = (await inject("POST", "/v1/sync", { accountId: account.id, kind: "inbox" })).json();
    expect(JSON.stringify(s)).toMatch(/r_member_social is closed/);
    mock.assertDone();
  });

  it("refreshes automatically when LinkedIn granted a refresh token", async () => {
    await inject("PUT", "/v1/developer-apps/linkedin", {
      clientId: "77abcdef12",
      clientSecret: "S",
    });
    const r = await oauth(
      "linkedin",
      {
        access_token: "A1",
        expires_in: 3 * 86400,
        refresh_token: "R1",
        refresh_token_expires_in: 31536000,
        scope: "openid profile w_member_social",
      },
      () => on(mock, API, "GET", "/v2/userinfo", 200, { sub: "abc123", name: "Alex Rivera" }),
    );
    const a = (
      await inject("POST", `/v1/oauth/discoveries/${r.did}/connect`, { indexes: [0] })
    ).json().accounts[0];
    expect(a).toMatchObject({ refreshable: true, autoRefresh: true, hasRefreshToken: true });
    expect(a.tokenExpiresSoon).toBeUndefined();
    expect(svc.connections.refreshCandidates()).toEqual([a.id]);
    const ref = on(mock, W, "POST", "/oauth/v2/accessToken", 200, {
      access_token: "A2",
      expires_in: 5184000,
      refresh_token: "R1",
    });
    await svc.connections.refreshDue();
    expect(ref[0].body).toMatchObject({ grant_type: "refresh_token", refresh_token: "R1" });
    expect(svc.connections.refreshCandidates()).toEqual([]);
  });

  it("connects several Pages and the profile from one CMA sign-in, then publishes, syncs and replies", async () => {
    const { did } = await connectCma();
    const d = (await inject("GET", `/v1/oauth/discoveries/${did}`)).json();
    expect(d.accounts.map((a) => [a.externalId, a.displayName, a.selectable])).toEqual([
      ["urn:li:person:abc123", "Alex Rivera", true],
      ["urn:li:organization:111", "Acme Co", true],
      ["urn:li:organization:222", "Side Project", true],
    ]);
    expect(JSON.stringify(d)).not.toContain("CMAAT");
    const accounts = (
      await inject("POST", `/v1/oauth/discoveries/${did}/connect`, { indexes: [0, 1, 2] })
    ).json().accounts;
    const page = accounts.find((a) => a.externalId === "urn:li:organization:111");
    expect(page).toMatchObject({
      connector: "linkedin_cma",
      handle: "acmeco",
      capabilities: ["publish", "comments", "reply", "mentions", "analytics"],
    });

    // Publish as the Page through the approval flow.
    const p = (
      await inject("POST", "/v1/posts", {
        content: "Hello #LinkedIn",
        variants: [{ accountId: page.id }],
      })
    ).json();
    await inject("POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    const post = on(mock, API, "POST", "/rest/posts", 201, "", {
      headers: { "x-restli-id": "urn:li:share:555" },
    });
    const res = (await inject("POST", `/v1/posts/${p.id}/publish-now`)).json();
    expect(res.post.status).toBe("published");
    expect(res.post.variants[0].publication).toMatchObject({
      external_post_id: "urn:li:share:555",
      url: "https://www.linkedin.com/feed/update/urn:li:share:555/",
    });
    expect(post[0].body).toMatchObject({
      author: "urn:li:organization:111",
      commentary: "Hello {hashtag|\\#|LinkedIn}",
    });
    expect(post[0].headers["linkedin-version"]).toBe("202610");

    // Inbox: posts + notifications (comments, mentions).
    on(mock, API, "GET", "/rest/posts", 200, {
      elements: [{ id: "urn:li:share:555", commentary: "Hello", publishedAt: Date.now() - 1000 }],
    });
    on(mock, API, "GET", "/rest/organizationalEntityNotifications", 200, {
      elements: [
        {
          action: "COMMENT",
          lastModifiedAt: Date.now() - 500,
          sourcePost: "urn:li:activity:9",
          decoratedSourcePost: { entity: "urn:li:share:555" },
          decoratedGeneratedActivity: {
            comment: {
              entity: "urn:li:comment:(urn:li:activity:9,42)",
              owner: "urn:li:person:zz",
              text: "Congrats!",
            },
          },
        },
      ],
    });
    const sync = (await inject("POST", "/v1/sync", { accountId: page.id, kind: "inbox" })).json();
    expect(JSON.stringify(sync)).not.toMatch(/error/i);
    const list = (await inject("GET", "/v1/inbox?platform=linkedin&status=all")).json();
    const comment = list.find((i) => i.type === "comment");
    expect(comment).toMatchObject({ text: "Congrats!", author: "LinkedIn member" });

    // An agent drafts a reply; it goes out only after the owner approves.
    const draft = (
      await inject("POST", `/v1/inbox/${comment.id}/reply-drafts`, { text: "Thank you!" }, agent)
    ).json();
    const sent = on(
      mock,
      API,
      "POST",
      "/rest/socialActions/urn%3Ali%3Acomment%3A%28urn%3Ali%3Aactivity%3A9%2C42%29/comments",
      201,
      { id: "43", object: "urn:li:share:555" },
    );
    const ok = (await inject("POST", `/v1/reply-drafts/${draft.id}/approve-send`)).json();
    expect(JSON.stringify(ok)).toMatch(/sent/);
    expect(sent[0].body).toEqual({
      actor: "urn:li:organization:111",
      object: "urn:li:share:555",
      message: { text: "Thank you!" },
      parentComment: "urn:li:comment:(urn:li:activity:9,42)",
    });

    // Every LinkedIn API call was counted against the local daily budget (none billed).
    const calls = ctx.db
      .prepare("SELECT COUNT(*) n, SUM(cost) c FROM usage_ledger WHERE provider = 'linkedin'")
      .get();
    expect(calls.n).toBe(4);
    expect(calls.c).toBe(0);
    mock.assertDone();
  });

  it("a reconnect updates the token of the member's other connected accounts", async () => {
    const first = await connectCma();
    await inject("POST", `/v1/oauth/discoveries/${first.did}/connect`, { indexes: [0, 1, 2] });
    const second = await connectCma();
    // Reconnect only one Page; the others get the new token too.
    await inject("POST", `/v1/oauth/discoveries/${second.did}/connect`, { indexes: [1] });
    const rows = ctx.db
      .prepare("SELECT token_ref FROM social_accounts WHERE connector = 'linkedin_cma'")
      .all();
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => ctx.vault.get(r.token_ref))).toEqual(["CMAAT", "CMAAT", "CMAAT"]);
  });

  it("stops at the local daily call budget with a rate_limit error", () => {
    const config = { linkedin: { dailyCallsPerMember: 2, dailyCallsPerApp: 3 } };
    let t = new Date("2026-10-23T10:00:00Z");
    const u = createUsageService({ db: ctx.db, config, now: () => t });
    const c = { appPlatform: "linkedin_cma", dailyCallBudget: { provider: "linkedin" } };
    const app1 = { clientId: "88cmaapp99" };
    const b1 = u.callBudgetFor(c, app1, { meta: { memberUrn: "urn:li:person:a" } });
    const b2 = u.callBudgetFor(c, app1, { meta: { memberUrn: "urn:li:person:b" } });
    b1.take("x");
    b1.take("x");
    expect(() => b1.take("x")).toThrow(/2\/2 for this member/);
    b2.take("x");
    expect(() => b2.take("x")).toThrow(/3\/3 for the app/);
    t = new Date("2026-10-24T00:00:01Z");
    expect(() => b1.take("x")).not.toThrow();
    expect(u.callBudgetFor({ appPlatform: "x" }, app1, {})).toBeUndefined();
  });

  it("keeps the last calls of the day for publishing: syncs stop early, posts still go out", () => {
    const config = {
      linkedin: { dailyCallsPerMember: 10, dailyCallsPerApp: 100, publishReserve: 3 },
    };
    const t = new Date("2026-10-23T10:00:00Z");
    const u = createUsageService({ db: ctx.db, config, now: () => t });
    const c = { appPlatform: "linkedin_cma", dailyCallBudget: { provider: "linkedin" } };
    const b = u.callBudgetFor(
      c,
      { clientId: "88cmaapp99" },
      { meta: { memberUrn: "urn:li:person:a" } },
    );
    for (let i = 0; i < 7; i++) b.take("posts.byAuthor");
    expect(b.remaining().member).toBe(0);
    expect(() => b.take("shareStatistics.daily")).toThrow(/kept for publishing/);
    b.take("images.initializeUpload");
    b.take("posts.create");
    b.take("posts.create");
    expect(() => b.take("posts.create")).toThrow(/10\/10 for this member/);
  });
});
