import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const host = "127.0.0.1:4777";
const G = "https://graph.facebook.com";
let ctx, app, mock, owner;

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-meta-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

describe("Meta connection end to end (mocked Graph API)", () => {
  it("validates the App ID, connects a Page and its Instagram account", async () => {
    const bad = await app.inject({
      method: "PUT",
      url: "/v1/developer-apps/meta",
      headers: owner,
      payload: { clientId: "abc", clientSecret: "s" },
    });
    expect(bad.statusCode).toBe(400);
    const saved = await app.inject({
      method: "PUT",
      url: "/v1/developer-apps/meta",
      headers: owner,
      payload: { clientId: "1234567", clientSecret: "test-meta-app-secret" },
    });
    expect(saved.json().redirectUri).toBe("http://localhost:4777/v1/oauth/meta/callback");
    const alt = await app.inject({
      method: "PUT",
      url: "/v1/developer-apps/meta",
      headers: owner,
      payload: { clientId: "1234567", extra: { redirectHost: "127.0.0.1" } },
    });
    expect(alt.json()).toMatchObject({
      hasSecret: true,
      redirectUri: "http://127.0.0.1:4777/v1/oauth/meta/callback",
    });

    const platform = (await app.inject({ url: "/v1/setup/platforms/meta", headers: owner })).json();
    expect(platform).toMatchObject({ implemented: true, supportsPastedToken: true });
    expect(platform.guide.steps.length).toBeGreaterThan(4);

    const start = (
      await app.inject({ method: "POST", url: "/v1/oauth/meta/start", headers: owner })
    ).json();
    const state = new URL(start.authorizeUrl).searchParams.get("state");
    on(
      mock,
      G,
      "GET",
      "/v26.0/oauth/access_token",
      200,
      (u) => ({ access_token: u.searchParams.get("code") ? "SHORT" : "LONG", expires_in: 5183944 }),
      { times: 2 },
    );
    on(mock, G, "GET", "/v26.0/me", 200, { id: "U1", name: "Alex" });
    on(mock, G, "GET", "/v26.0/me/accounts", 200, {
      data: [
        {
          id: "PAGE1",
          name: "Acme Co",
          access_token: "PAGETOKEN",
          tasks: ["CREATE_CONTENT", "MODERATE", "MANAGE"],
          instagram_business_account: { id: "IG1", username: "alexbrand" },
        },
      ],
    });
    const cb = await app.inject({
      url: `/v1/oauth/meta/callback?state=${state}&code=C0DE`,
      headers: { host: "localhost:4777" },
    });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toMatch(/^http:\/\/127\.0\.0\.1:4777\/#\/setup\/meta\?discovery=/);
    const did = new URLSearchParams(cb.headers.location.split("?")[1]).get("discovery");
    const disc = (await app.inject({ url: `/v1/oauth/discoveries/${did}`, headers: owner })).json();
    expect(disc.accounts.map((a) => a.platform)).toEqual(["facebook", "instagram"]);
    const conn = (
      await app.inject({
        method: "POST",
        url: `/v1/oauth/discoveries/${did}/connect`,
        headers: owner,
        payload: { indexes: [0, 1] },
      })
    ).json();
    expect(conn.accounts.map((a) => a.handle ?? a.displayName)).toEqual(["Acme Co", "alexbrand"]);
    expect(conn.accounts[0].hasRefreshToken).toBe(false);

    const status = (await app.inject({ url: "/v1/setup/status", headers: owner })).json();
    expect(status.platforms.find((p) => p.id === "meta")).toMatchObject({
      appConfigured: true,
      connectedAccounts: 2,
    });

    // Refresh is not applicable to non-expiring Page tokens.
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/v1/accounts/${conn.accounts[0].id}/refresh`,
          headers: owner,
        })
      ).statusCode,
    ).toBe(400);
    // The app cannot be deleted while accounts use it.
    expect(
      (await app.inject({ method: "DELETE", url: "/v1/developer-apps/meta", headers: owner }))
        .statusCode,
    ).toBe(400);
  });

  it("handles a denied login (error_reason=user_denied)", async () => {
    await app.inject({
      method: "PUT",
      url: "/v1/developer-apps/meta",
      headers: owner,
      payload: { clientId: "1234567", clientSecret: "test-meta-app-secret" },
    });
    const start = (
      await app.inject({ method: "POST", url: "/v1/oauth/meta/start", headers: owner })
    ).json();
    const state = new URL(start.authorizeUrl).searchParams.get("state");
    const cb = await app.inject({
      url: `/v1/oauth/meta/callback?state=${state}&error=access_denied&error_reason=user_denied&error_description=Permissions+error`,
      headers: { host },
    });
    expect(decodeURIComponent(cb.headers.location)).toContain("not granted");
    expect(
      ctx.db.prepare("SELECT COUNT(*) n FROM audit_events WHERE action = 'oauth.denied'").get().n,
    ).toBe(1);
  });
});
