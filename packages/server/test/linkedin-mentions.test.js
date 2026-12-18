import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const host = "127.0.0.1:4777";
const W = "https://www.linkedin.com";
const API = "https://api.linkedin.com";
let ctx, app, mock, owner, agent, page;

const inject = (method, url, payload, headers = owner) =>
  app.inject({ method, url, headers, payload });

const CMA_SCOPES =
  "r_basicprofile w_member_social r_organization_social w_organization_social w_organization_social_feed rw_organization_admin";

async function connectCma() {
  await inject("PUT", "/v1/developer-apps/linkedin_cma", {
    clientId: "88cmaapp99",
    clientSecret: "CMASECRET",
    extra: { scopes: CMA_SCOPES },
  });
  const start = (await inject("POST", "/v1/oauth/linkedin_cma/start")).json();
  const au = new URL(start.authorizeUrl);
  on(mock, W, "POST", "/oauth/v2/accessToken", 200, {
    access_token: "CMAAT",
    expires_in: 5184000,
    scope: CMA_SCOPES.replace(/ /g, ","),
  });
  on(mock, API, "GET", "/v2/me", 200, {
    id: "abc123",
    localizedFirstName: "Alex",
    localizedLastName: "Rivera",
    vanityName: "alexrivera",
  });
  on(mock, API, "GET", "/rest/organizationAcls", 200, {
    elements: [
      { organization: "urn:li:organization:111", role: "ADMINISTRATOR", state: "APPROVED" },
    ],
  });
  on(mock, API, "GET", "/rest/organizations/111", 200, {
    localizedName: "Acme Co",
    vanityName: "acmeco",
  });
  const cb = await app.inject({
    url: `/oauth/linkedin_cma/callback?code=AQT1&state=${au.searchParams.get("state")}`,
    headers: { host },
  });
  const did = new URLSearchParams(cb.headers.location.split("?")[1]).get("discovery");
  const accounts = (
    await inject("POST", `/v1/oauth/discoveries/${did}/connect`, { indexes: [0, 1] })
  ).json().accounts;
  page = accounts.find((a) => a.externalId === "urn:li:organization:111");
}

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-li-mentions-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
  await connectCma();
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

function mockLookup(vanity, id, name) {
  return on(mock, API, "GET", "/rest/organizations", 200, {
    elements: [{ id, localizedName: name, vanityName: vanity }],
  });
}

async function lookupCisco(headers = owner) {
  mockLookup("cisco", 1063, "Cisco");
  const r = await inject(
    "GET",
    "/v1/linkedin/mentions/lookup?q=" +
      encodeURIComponent("https://www.linkedin.com/company/cisco/"),
    undefined,
    headers,
  );
  expect(r.statusCode).toBe(200);
  return r.json();
}

function seedFacebook() {
  app.svc.apps.putApp("meta", { clientId: "1234567", clientSecret: "APPSECRET" });
  const appRow = app.svc.apps.row("facebook");
  const info = ctx.db
    .prepare(
      "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, developer_app_id, meta, status) VALUES (?,?,?,?,?,?,?, 'connected')",
    )
    .run("facebook", "PAGE1", "Acme Co", "Acme Co", ctx.vault.put("PAGETOKEN"), appRow.id, "{}");
  return Number(info.lastInsertRowid);
}

describe("migration 026", () => {
  it("adds mentions columns defaulting to [] and the known-Pages table", () => {
    const cols = (t) =>
      ctx.db
        .prepare(`PRAGMA table_info(${t})`)
        .all()
        .find((c) => c.name === "mentions");
    expect(cols("post_variants")).toMatchObject({ dflt_value: "'[]'", notnull: 1 });
    expect(cols("reply_drafts")).toMatchObject({ dflt_value: "'[]'", notnull: 1 });
    expect(
      ctx.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'linkedin_mention_pages'",
        )
        .get(),
    ).toBeTruthy();
    expect(
      ctx.db
        .prepare("SELECT name FROM schema_migrations WHERE name = '026_linkedin_mentions.sql'")
        .get(),
    ).toBeTruthy();
  });

  it("existing posts without mentions publish exactly as before", async () => {
    const p = (
      await inject("POST", "/v1/posts", {
        content: "Hello @Cisco #AI",
        variants: [{ accountId: page.id }],
      })
    ).json();
    expect(p.variants[0].mentions).toEqual([]);
    await inject("POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    const post = on(mock, API, "POST", "/rest/posts", 201, "", {
      headers: { "x-restli-id": "urn:li:share:1" },
    });
    await inject("POST", `/v1/posts/${p.id}/publish-now`);
    expect(post[0].body.commentary).toBe("Hello \\@Cisco {hashtag|\\#|AI}");
  });
});

describe("LinkedIn Page lookup API", () => {
  it("resolves a Page URL with the connected LinkedIn token and remembers it", async () => {
    const r = await lookupCisco(agent);
    expect(r).toMatchObject({
      type: "organization",
      urn: "urn:li:organization:1063",
      name: "Cisco",
      vanity: "cisco",
      insertText: "@Cisco",
      mention: { text: "@Cisco", urn: "urn:li:organization:1063", name: "Cisco" },
      accountId: page.id,
    });
    const recent = (await inject("GET", "/v1/linkedin/mentions/recent")).json();
    expect(recent.map((x) => [x.urn, x.name])).toEqual([["urn:li:organization:1063", "Cisco"]]);
    mock.assertDone();
  });

  it("rejects person profiles, name searches and a non-LinkedIn account", async () => {
    const person = await inject(
      "GET",
      "/v1/linkedin/mentions/lookup?q=https://www.linkedin.com/in/someone",
    );
    expect(person.statusCode).toBe(400);
    expect(person.json().message ?? person.json().error).toMatch(/person/i);
    const name = await inject("GET", "/v1/linkedin/mentions/lookup?q=Cisco%20Systems");
    expect(name.statusCode).toBe(400);
    expect(name.json().message ?? name.json().error).toMatch(/search Pages by name/);
    // Seed a non-LinkedIn account use: accountId of nothing
    const bad = await inject("GET", "/v1/linkedin/mentions/lookup?q=cisco&accountId=9999");
    expect(bad.statusCode).toBeGreaterThanOrEqual(400);
  });
});

describe("mentions on posts", () => {
  it("stores a looked-up Page mention and publishes it as little text", async () => {
    await lookupCisco();
    const created = await inject(
      "POST",
      "/v1/posts",
      {
        content: "Thanks @Cisco for the (great) #AI event",
        variants: [
          {
            accountId: page.id,
            mentions: [{ text: "@Cisco", urn: "urn:li:organization:1063" }],
          },
        ],
      },
      agent,
    );
    expect(created.statusCode).toBe(201);
    const p = created.json();
    expect(p.variants[0].mentions).toEqual([
      {
        text: "@Cisco",
        start: 7,
        length: 6,
        urn: "urn:li:organization:1063",
        name: "Cisco",
        type: "organization",
      },
    ]);
    await inject("POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    const post = on(mock, API, "POST", "/rest/posts", 201, "", {
      headers: { "x-restli-id": "urn:li:share:2" },
    });
    const res = (await inject("POST", `/v1/posts/${p.id}/publish-now`)).json();
    expect(res.post.status).toBe("published");
    expect(post[0].body.commentary).toBe(
      "Thanks @[Cisco](urn:li:organization:1063) for the \\(great\\) {hashtag|\\#|AI} event",
    );
  });

  it("rejects unknown, person and mismatched mentions with a clear error", async () => {
    await lookupCisco();
    const mk = (mentions, extra = {}) =>
      inject("POST", "/v1/posts", {
        content: "Thanks @Cisco",
        variants: [{ accountId: page.id, mentions }],
        ...extra,
      });
    const unknown = await mk([{ text: "@Cisco", urn: "urn:li:organization:999" }]);
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().message ?? unknown.json().error).toMatch(/hasn't been looked up/);
    const person = await mk([{ text: "@Cisco", urn: "urn:li:person:abc" }]);
    expect(person.statusCode).toBe(400);
    expect(person.json().message ?? person.json().error).toMatch(/people/i);
    const wrongName = await mk([{ text: "@cisco", urn: "urn:li:organization:1063" }]);
    expect(wrongName.statusCode).toBe(400);
    const missing = await mk([{ text: "@Cisco", urn: "urn:li:organization:1063" }]);
    expect(missing.statusCode).toBe(201);
    const gone = await inject("POST", "/v1/posts", {
      content: "No mention here",
      variants: [
        { accountId: page.id, mentions: [{ text: "@Cisco", urn: "urn:li:organization:1063" }] },
      ],
    });
    expect(gone.statusCode).toBe(400);
    expect(gone.json().message ?? gone.json().error).toMatch(/doesn't appear/);
    const wrongStart = await mk([{ text: "@Cisco", urn: "urn:li:organization:1063", start: 0 }]);
    expect(wrongStart.statusCode).toBe(400);
  });

  it("carries mentions over on edit, relocates them, and drops them when the text is gone", async () => {
    await lookupCisco();
    const p = (
      await inject("POST", "/v1/posts", {
        content: "Thanks @Cisco",
        variants: [
          { accountId: page.id, mentions: [{ text: "@Cisco", urn: "urn:li:organization:1063" }] },
        ],
      })
    ).json();
    // Edit without resending mentions: kept.
    const same = (
      await inject("PATCH", `/v1/posts/${p.id}`, {
        variants: [{ accountId: page.id, text: "Big thanks @Cisco!" }],
      })
    ).json();
    expect(same.variants[0].mentions).toMatchObject([{ text: "@Cisco", start: 11 }]);
    expect(same.droppedMentions).toBeUndefined();
    // Text no longer contains the mention: dropped and reported.
    const dropped = (
      await inject("PATCH", `/v1/posts/${p.id}`, {
        variants: [{ accountId: page.id, text: "Big thanks everyone!" }],
      })
    ).json();
    expect(dropped.variants[0].mentions).toEqual([]);
    expect(dropped.droppedMentions).toMatchObject([{ text: "@Cisco", accountId: page.id }]);
  });

  it("clears mentions with [] and rejects mentions on other platforms", async () => {
    await lookupCisco();
    const p = (
      await inject("POST", "/v1/posts", {
        content: "Thanks @Cisco",
        variants: [
          { accountId: page.id, mentions: [{ text: "@Cisco", urn: "urn:li:organization:1063" }] },
        ],
      })
    ).json();
    const cleared = (
      await inject("PATCH", `/v1/posts/${p.id}`, {
        variants: [{ accountId: page.id, text: "Thanks @Cisco", mentions: [] }],
      })
    ).json();
    expect(cleared.variants[0].mentions).toEqual([]);
    const fb = seedFacebook();
    const other = await inject("POST", "/v1/posts", {
      content: "Thanks @Cisco",
      variants: [
        { accountId: fb, mentions: [{ text: "@Cisco", urn: "urn:li:organization:1063" }] },
      ],
    });
    expect(other.statusCode).toBe(400);
    expect(other.json().message ?? other.json().error).toMatch(/LinkedIn only/);
    const badAcc = await inject("GET", "/v1/linkedin/mentions/lookup?q=cisco&accountId=" + fb);
    expect(badAcc.statusCode).toBe(400);
    expect(badAcc.json().message ?? badAcc.json().error).toMatch(/not a LinkedIn account/);
  });
});

describe("mentions on inbox replies", () => {
  async function seedComment() {
    const info = ctx.db
      .prepare(
        "INSERT INTO inbox_items (account_id, type, external_id, author, text, status, received_at) VALUES (?, 'comment', ?, 'Someone', 'Nice post', 'open', ?)",
      )
      .run(page.id, "urn:li:comment:(urn:li:activity:9,42)", new Date().toISOString());
    return Number(info.lastInsertRowid);
  }

  it("stores reply mentions and sends them as message.attributes after approval", async () => {
    await lookupCisco();
    const itemId = await seedComment();
    const draft = await inject(
      "POST",
      `/v1/inbox/${itemId}/reply-drafts`,
      { text: "Thanks @Cisco!", mentions: [{ urn: "urn:li:organization:1063" }] },
      agent,
    );
    expect(draft.statusCode).toBe(201);
    expect(draft.json().mentions).toMatchObject([{ text: "@Cisco", start: 7, length: 6 }]);
    const sent = on(
      mock,
      API,
      "POST",
      "/rest/socialActions/urn%3Ali%3Acomment%3A%28urn%3Ali%3Aactivity%3A9%2C42%29/comments",
      201,
      { id: "43", object: "urn:li:share:555" },
    );
    const ok = await inject("POST", `/v1/reply-drafts/${draft.json().id}/approve-send`);
    expect(ok.statusCode).toBe(200);
    expect(sent[0].body.message).toEqual({
      text: "Thanks @Cisco!",
      attributes: [
        {
          start: 7,
          length: 6,
          value: { organization: { organization: "urn:li:organization:1063" } },
        },
      ],
    });
  });

  it("drops a carried-over reply mention when its text is edited away", async () => {
    await lookupCisco();
    const itemId = await seedComment();
    const draft = (
      await inject("POST", `/v1/inbox/${itemId}/reply-drafts`, {
        text: "Thanks @Cisco!",
        mentions: [{ urn: "urn:li:organization:1063" }],
      })
    ).json();
    const upd = (
      await inject("PATCH", `/v1/reply-drafts/${draft.id}`, { text: "Thanks everyone!" })
    ).json();
    expect(upd.mentions).toEqual([]);
    expect(upd.droppedMentions).toMatchObject([{ text: "@Cisco" }]);
  });
});
