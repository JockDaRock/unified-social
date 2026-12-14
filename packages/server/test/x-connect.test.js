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
const A = "https://api.x.com";
let ctx, app, mock, owner;

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-x-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

describe("X connection end to end (mocked X API)", () => {
  it("connects via PKCE on 127.0.0.1 and tracks estimated spend", async () => {
    const saved = await app.inject({
      method: "PUT",
      url: "/v1/developer-apps/x",
      headers: owner,
      payload: { clientId: "Q2xpZW50SUQxMjM0NTY", extra: { clientType: "public" } },
    });
    expect(saved.json()).toMatchObject({
      hasSecret: false,
      redirectUri: "http://127.0.0.1:4777/v1/oauth/x/callback",
    });
    const conf = await app.inject({
      method: "PUT",
      url: "/v1/developer-apps/x",
      headers: owner,
      payload: { clientId: "Q2xpZW50SUQxMjM0NTY", extra: { clientType: "confidential" } },
    });
    expect(conf.statusCode).toBe(400);

    const start = (
      await app.inject({ method: "POST", url: "/v1/oauth/x/start", headers: owner })
    ).json();
    const au = new URL(start.authorizeUrl);
    expect(au.searchParams.get("code_challenge_method")).toBe("S256");
    const tok = on(mock, A, "POST", "/2/oauth2/token", 200, {
      access_token: "AT",
      refresh_token: "RT",
      expires_in: 7200,
      scope: "tweet.read tweet.write users.read offline.access media.write",
    });
    on(mock, A, "GET", "/2/users/me", 200, { data: { id: "42", name: "Alex", username: "alex" } });
    const cb = await app.inject({
      url: `/v1/oauth/x/callback?state=${au.searchParams.get("state")}&code=CODE`,
      headers: { host },
    });
    expect(cb.statusCode).toBe(302);
    expect(tok[0].body.code_verifier.length).toBeGreaterThanOrEqual(43);
    const did = new URLSearchParams(cb.headers.location.split("?")[1]).get("discovery");
    const conn = (
      await app.inject({
        method: "POST",
        url: `/v1/oauth/discoveries/${did}/connect`,
        headers: owner,
        payload: { indexes: [0] },
      })
    ).json();
    expect(conn.accounts[0]).toMatchObject({
      platform: "x",
      handle: "alex",
      hasRefreshToken: true,
    });

    const usage = (await app.inject({ url: "/v1/usage", headers: owner })).json();
    expect(usage).toMatchObject({ provider: "x", monthToDateUsd: 0.01, capUsd: 5 });

    // Disconnect revokes at X, then deletes local tokens.
    on(mock, A, "POST", "/2/oauth2/revoke", 200, { revoked: true }, { times: 2 });
    const del = (
      await app.inject({
        method: "DELETE",
        url: `/v1/accounts/${conn.accounts[0].id}`,
        headers: owner,
      })
    ).json();
    expect(del).toEqual({ ok: true, revoked: true });
    mock.assertDone();
  });
});

describe("usage service / spending cap", () => {
  it("blocks once the estimated month-to-date spend would exceed the cap and logs the block", () => {
    const config = { spendCaps: { x: { monthlyUsd: 0.03 } } };
    let t = new Date("2026-10-31T23:00:00Z");
    const u = createUsageService({ db: ctx.db, config, now: () => t });
    const s = u.spendFor("x", null);
    s.guard({ op: "post.create", usd: 0.015 });
    s.record({ op: "post.create", units: 1, unitCost: 0.015 });
    s.guard({ op: "post.create", usd: 0.015 });
    s.record({ op: "post.create", units: 1, unitCost: 0.015 });
    expect(() => s.guard({ op: "post.create", usd: 0.015 })).toThrow(/spending cap reached/);
    const sum = u.summary("x");
    expect(sum).toMatchObject({ monthToDateUsd: 0.03, capUsd: 0.03, remainingUsd: 0, blocked: 1 });
    // A new UTC month starts from zero.
    t = new Date("2026-11-01T00:00:01Z");
    expect(() => s.guard({ op: "post.create", usd: 0.015 })).not.toThrow();
    // Cap 0 blocks everything; no cap configured means no limit.
    config.spendCaps.x.monthlyUsd = 0;
    expect(() => s.guard({ op: "read.user", usd: 0 })).toThrow();
    expect(() => u.spendFor("facebook").guard({ op: "x", usd: 100 })).not.toThrow();
  });
});
