import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";
import { createSyncScheduler } from "../src/services/sync.js";

const host = "127.0.0.1:4777";
let ctx, app, mock, svc, owner, yt;

function seedYoutube() {
  const appRow = svc.apps.row("youtube");
  return Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, refresh_token_ref, token_expires_at, developer_app_id, workspace_id, connector, meta, status) VALUES ('youtube','UC123','chan','chan',?,?,?,?,1,'youtube',?, 'connected')",
      )
      .run(
        ctx.vault.put("AT"),
        ctx.vault.put("RT"),
        new Date(Date.now() - 60_000).toISOString(), // access token already expired
        appRow?.developerAppId ?? null,
        JSON.stringify({ channelId: "UC123" }),
      ).lastInsertRowid,
  );
}

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-yt-reauth-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  svc.apps.putApp("youtube", {
    clientId: "1234567890-abcdef.apps.googleusercontent.com",
    clientSecret: "GOCSPX-secret",
  });
  yt = seedYoutube();
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

const row = () =>
  ctx.db.prepare("SELECT status, last_error FROM social_accounts WHERE id = ?").get(yt);
const refreshCalls = () =>
  ctx.db
    .prepare("SELECT count(*) n FROM audit_events WHERE action = 'external.youtube.oauth.refresh'")
    .get().n;

function invalidGrant() {
  return on(
    mock,
    "https://oauth2.googleapis.com",
    "POST",
    "/token",
    400,
    { error: "invalid_grant", error_description: "Token has been expired or revoked." },
    { times: 50 },
  );
}

describe("YouTube invalid_grant: needs reconnect, no hammering", () => {
  it("marks the account needs_reauth with a reason that mentions Google's 7-day Testing expiry", async () => {
    invalidGrant();
    await expect(svc.inbox.syncAccount(yt)).rejects.toMatchObject({
      kind: "auth",
      permanent: true,
    });
    const r = row();
    expect(r.status).toBe("needs_reauth");
    expect(r.last_error).toMatch(/Token has been expired or revoked/);
    expect(r.last_error).toMatch(/Testing/);
    expect(r.last_error).toMatch(/Publish app/);
  });

  it("exposes needsReconnect and reconnectReason in the accounts API", async () => {
    invalidGrant();
    await svc.inbox.syncAccount(yt).catch(() => {});
    const res = await app.inject({ method: "GET", url: "/v1/accounts", headers: owner });
    expect(res.statusCode).toBe(200);
    const list = res.json().accounts ?? res.json();
    const a = list.find((x) => x.id === yt);
    expect(a.status).toBe("needs_reauth");
    expect(a.needsReconnect).toBe(true);
    expect(a.reconnectReason).toMatch(/Reconnect this account/);
    expect(a.reconnectReason).toMatch(/7 days/);
  });

  it("stops queueing sync jobs for the account until it is reconnected", async () => {
    const sched = createSyncScheduler({
      db: ctx.db,
      config: ctx.config,
      connections: svc.connections,
      now: () => new Date(),
    });
    const before = sched.tick().filter((q) => q.accountId === yt);
    expect(before.length).toBeGreaterThan(0);
    ctx.db.prepare("UPDATE social_accounts SET status = 'needs_reauth' WHERE id = ?").run(yt);
    ctx.db.prepare("DELETE FROM jobs").run();
    const after = sched.tick().filter((q) => q.accountId === yt);
    expect(after).toEqual([]);
  });

  it("a sync job already queued for a needs_reauth account makes no Google call", async () => {
    invalidGrant();
    ctx.db.prepare("UPDATE social_accounts SET status = 'needs_reauth' WHERE id = ?").run(yt);
    const before = refreshCalls();
    expect(await svc.inbox.syncAccount(yt)).toMatchObject({ skipped: "needs_reauth" });
    expect(await svc.analytics.syncAccount(yt)).toMatchObject({ skipped: "needs_reauth" });
    expect(refreshCalls()).toBe(before);
  });
});
