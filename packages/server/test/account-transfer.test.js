import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const host = "127.0.0.1:4777";
const A = "https://api.x.com";
const WS = "x-unified-social-workspace";
let ctx, app, mock, svc, owner, agent, b, c;

const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });
const inWs = (headers, id) => ({ ...headers, [WS]: String(id) });
const accountsIn = async (ws) =>
  (await inject(inWs(owner, ws), "GET", "/v1/accounts?includeDisconnected=true")).json();
const row = (id) => ctx.db.prepare("SELECT * FROM social_accounts WHERE id = ?").get(id);

function seedAccount(workspaceId, platform, externalId, handle, { refresh } = {}) {
  const appRow = svc.apps.row(platform === "x" ? "x" : "facebook");
  return Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, refresh_token_ref, token_expires_at, developer_app_id, workspace_id, connector, status) VALUES (?,?,?,?,?,?,?,?,?,?, 'connected')",
      )
      .run(
        platform,
        externalId,
        handle,
        handle,
        ctx.vault.put(`AT-${handle}`),
        refresh ? ctx.vault.put(refresh) : null,
        new Date(Date.now() + 3600_000).toISOString(),
        appRow.id,
        workspaceId,
        platform === "x" ? "x" : "meta",
      ).lastInsertRowid,
  );
}

function seedPost(workspaceId, status, accountIds, { published = false } = {}) {
  const postId = Number(
    ctx.db
      .prepare("INSERT INTO posts (workspace_id, status, content) VALUES (?, ?, ?)")
      .run(workspaceId, status, `${status} post`).lastInsertRowid,
  );
  const variants = accountIds.map((a) =>
    Number(
      ctx.db
        .prepare(
          "INSERT INTO post_variants (post_id, account_id, text, status) VALUES (?, ?, 'hi', ?)",
        )
        .run(postId, a, published ? "published" : status === "scheduled" ? "queued" : "pending")
        .lastInsertRowid,
    ),
  );
  if (published)
    for (const v of variants)
      ctx.db
        .prepare(
          "INSERT INTO publications (variant_id, external_post_id, url, published_at) VALUES (?, ?, ?, ?)",
        )
        .run(v, `ext-${v}`, `https://x.com/i/${v}`, new Date().toISOString());
  return { postId, variants };
}

const inbox = (accountId, ext) =>
  ctx.db
    .prepare(
      "INSERT INTO inbox_items (account_id, type, external_id, author, text, status, received_at) VALUES (?, 'mention', ?, 'fan', 'hello', 'open', ?)",
    )
    .run(accountId, ext, new Date().toISOString());

beforeEach(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "us-xfer-"));
  ctx = openContext({ dataDir });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
  svc.apps.putApp("meta", { clientId: "1234567", clientSecret: "test-meta-app-secret" });
  svc.apps.putApp("x", { clientId: "Q2xpZW50SUQxMjM0NTY", extra: { clientType: "public" } });
  b = (await inject(owner, "POST", "/v1/workspaces", { name: "Client B" })).json();
  c = (await inject(owner, "POST", "/v1/workspaces", { name: "Client C" })).json();
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

describe("move an account to another workspace", () => {
  it("moves the account with its history and drops unpublished targets in the source", async () => {
    const x = seedAccount(1, "x", "42", "alex");
    const fb = seedAccount(1, "facebook", "P1", "page");
    inbox(x, "m1");
    ctx.db
      .prepare(
        "INSERT INTO metric_snapshots (target_type, target_id, metric, date, value, source) VALUES ('account', ?, 'followers', '2026-10-01', 10, 'x')",
      )
      .run(x);
    const draft = seedPost(1, "draft", [x, fb]);
    const approved = seedPost(1, "approved", [x]);
    const scheduled = seedPost(1, "scheduled", [x]);
    ctx.db
      .prepare("INSERT INTO jobs (type, payload, run_at) VALUES ('publish', ?, ?)")
      .run(
        JSON.stringify({ postId: scheduled.postId, variantId: scheduled.variants[0] }),
        new Date(Date.now() + 86400_000).toISOString(),
      );
    const published = seedPost(1, "published", [x], { published: true });

    const prev = await inject(
      owner,
      "GET",
      `/v1/accounts/${x}/transfer-preview?mode=move&targetWorkspaceId=${b.id}`,
    );
    expect(prev.statusCode).toBe(200);
    expect(prev.json()).toMatchObject({
      allowed: true,
      from: { id: 1 },
      to: { id: b.id, name: "Client B" },
      unpublishedPosts: { count: 3 },
    });

    const r = await inject(owner, "POST", `/v1/accounts/${x}/move`, { targetWorkspaceId: b.id });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, droppedTargets: 3, postsUpdated: 3 });

    // The account (same row, same tokens) is now in B only.
    expect((await accountsIn(1)).map((a) => a.id)).toEqual([fb]);
    expect((await accountsIn(b.id)).map((a) => a.id)).toEqual([x]);
    expect(row(x).token_ref).toBeTruthy();
    // Its inbox and analytics went with it.
    const inboxB = (await inject(inWs(owner, b.id), "GET", "/v1/inbox?status=all")).json();
    expect(inboxB.items ?? inboxB).toHaveLength(1);
    const inboxA = (await inject(owner, "GET", "/v1/inbox?status=all")).json();
    expect(inboxA.items ?? inboxA).toHaveLength(0);
    // Source posts: targets dropped; a post left with no target is back to Draft, job cancelled.
    const post = (id) => ctx.db.prepare("SELECT * FROM posts WHERE id = ?").get(id);
    const vs = (id) =>
      ctx.db.prepare("SELECT account_id FROM post_variants WHERE post_id = ?").pluck().all(id);
    expect(vs(draft.postId)).toEqual([fb]);
    expect(post(approved.postId).status).toBe("draft");
    expect(post(scheduled.postId).status).toBe("draft");
    expect(ctx.db.prepare("SELECT state FROM jobs WHERE type = 'publish'").pluck().all()).toEqual([
      "cancelled",
    ]);
    // Published history stays intact in the source workspace.
    expect(post(published.postId)).toMatchObject({ status: "published", workspace_id: 1 });
    expect(vs(published.postId)).toEqual([x]);
    // Audited in both workspaces.
    const audits = ctx.db
      .prepare("SELECT workspace_id FROM audit_events WHERE action = 'account.move'")
      .pluck()
      .all();
    expect(audits.sort()).toEqual([1, b.id].sort());
  });

  it("blocks conflicts: already there, same account in target, in-flight posts, same workspace", async () => {
    const x = seedAccount(1, "x", "42", "alex");
    seedAccount(b.id, "x", "42:archived:9", "alex"); // same X user, live in B
    const r = await inject(owner, "POST", `/v1/accounts/${x}/move`, { targetWorkspaceId: b.id });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ code: "same_account_in_target" });

    const same = await inject(owner, "POST", `/v1/accounts/${x}/move`, { targetWorkspaceId: 1 });
    expect(same.statusCode).toBe(400);

    const p = seedPost(1, "publishing", [x]);
    const fly = await inject(owner, "POST", `/v1/accounts/${x}/move`, { targetWorkspaceId: c.id });
    expect(fly.statusCode).toBe(409);
    expect(fly.json()).toMatchObject({ code: "in_flight", blockers: [{ postIds: [p.postId] }] });

    ctx.db.prepare("UPDATE posts SET status = 'cancelled' WHERE id = ?").run(p.postId);
    await inject(owner, "POST", `/v1/accounts/${x}/duplicate`, { targetWorkspaceId: c.id });
    const again = await inject(owner, "POST", `/v1/accounts/${x}/move`, {
      targetWorkspaceId: c.id,
    });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: "already_in_target" });
    const missing = await inject(owner, "POST", `/v1/accounts/${x}/move`, {
      targetWorkspaceId: 999,
    });
    expect(missing.statusCode).toBe(404);
  });

  it("moves a shared account's link without touching its home", async () => {
    const x = seedAccount(1, "x", "42", "alex");
    await inject(owner, "POST", `/v1/accounts/${x}/duplicate`, { targetWorkspaceId: b.id });
    const r = await inject(inWs(owner, b.id), "POST", `/v1/accounts/${x}/move`, {
      targetWorkspaceId: c.id,
    });
    expect(r.statusCode).toBe(200);
    expect(row(x).workspace_id).toBe(1);
    expect((await accountsIn(b.id)).length).toBe(0);
    expect((await accountsIn(c.id))[0]).toMatchObject({ id: x, linked: true });
  });
});

describe("duplicate an account to another workspace", () => {
  it("shares one row and one credential; X is synced once", async () => {
    const x = seedAccount(1, "x", "42", "alex", { refresh: "RT1" });
    inbox(x, "m1");
    const prev = (
      await inject(
        owner,
        "GET",
        `/v1/accounts/${x}/transfer-preview?mode=duplicate&targetWorkspaceId=${b.id}`,
      )
    ).json();
    expect(prev).toMatchObject({ allowed: true, unpublishedPosts: { count: 0 } });
    expect(prev.costNote).toMatch(/No extra X API cost/);

    const r = await inject(owner, "POST", `/v1/accounts/${x}/duplicate`, {
      targetWorkspaceId: b.id,
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().account).toMatchObject({ id: x, linked: true, homeWorkspaceId: 1 });

    const inA = (await accountsIn(1))[0];
    const inB = (await accountsIn(b.id))[0];
    expect(inA).toMatchObject({ id: x, linked: false, sharedWith: [{ workspaceId: b.id }] });
    expect(inB).toMatchObject({
      id: x,
      linked: true,
      sharedWith: [{ workspaceId: 1, home: true }],
    });
    expect(ctx.db.prepare("SELECT COUNT(*) FROM social_accounts").pluck().get()).toBe(1);
    // One row means one sync: the scheduler sees the account once (no double X billing).
    expect(svc.connections.listAccounts({ workspaceId: "all" })).toHaveLength(1);
    // The shared inbox shows in both workspaces; workspace counts include the shared account.
    for (const ws of [1, b.id]) {
      const items = (await inject(inWs(owner, ws), "GET", "/v1/inbox?status=all")).json();
      expect(items.items ?? items).toHaveLength(1);
    }
    const wss = (await inject(owner, "GET", "/v1/workspaces")).json();
    expect(wss.find((w) => w.id === b.id).accounts).toBe(1);
    // Posts in B can target it.
    const post = await inject(inWs(owner, b.id), "POST", "/v1/posts", {
      content: "hello from B",
      variants: [{ accountId: x }],
    });
    expect(post.statusCode).toBe(201);

    const dup = await inject(owner, "POST", `/v1/accounts/${x}/duplicate`, {
      targetWorkspaceId: b.id,
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ code: "already_in_target" });
  });

  it("a token refresh in either workspace updates the one shared credential", async () => {
    const x = seedAccount(1, "x", "42", "alex", { refresh: "RT1" });
    await inject(owner, "POST", `/v1/accounts/${x}/duplicate`, { targetWorkspaceId: b.id });
    const tok = on(mock, A, "POST", "/2/oauth2/token", 200, {
      access_token: "AT2",
      refresh_token: "RT2",
      expires_in: 7200,
      scope: "tweet.read users.read offline.access",
    });
    const r = await inject(inWs(owner, b.id), "POST", `/v1/accounts/${x}/refresh`);
    expect(r.statusCode).toBe(200);
    expect(tok[0].body.refresh_token).toBe("RT1");
    const after = row(x);
    expect(ctx.vault.get(after.token_ref)).toBe("AT2");
    expect(ctx.vault.get(after.refresh_token_ref)).toBe("RT2");
    // Workspace A uses the rotated token too: same row, same refs.
    expect((await accountsIn(1))[0].id).toBe(x);
    expect((await accountsIn(b.id))[0].tokenExpiresAt).toBe(
      (await accountsIn(1))[0].tokenExpiresAt,
    );
  });

  it("reconnecting in the linked workspace updates the shared row instead of conflicting", async () => {
    const x = seedAccount(1, "x", "42", "alex", { refresh: "RT1" });
    await inject(owner, "POST", `/v1/accounts/${x}/duplicate`, { targetWorkspaceId: b.id });
    const start = (await inject(inWs(owner, b.id), "POST", "/v1/oauth/x/start")).json();
    const state = new URL(start.authorizeUrl).searchParams.get("state");
    on(mock, A, "POST", "/2/oauth2/token", 200, {
      access_token: "AT9",
      refresh_token: "RT9",
      expires_in: 7200,
      scope: "tweet.read tweet.write users.read offline.access media.write",
    });
    on(mock, A, "GET", "/2/users/me", 200, { data: { id: "42", name: "Alex", username: "alex" } });
    const cb = await app.inject({
      url: `/v1/oauth/x/callback?state=${state}&code=C`,
      headers: { host },
    });
    const did = new URLSearchParams(cb.headers.location.split("?")[1]).get("discovery");
    const disc = (await inject(inWs(owner, b.id), "GET", `/v1/oauth/discoveries/${did}`)).json();
    expect(disc.accounts[0]).toMatchObject({ alreadyConnected: true, connectedElsewhere: null });
    const conn = await inject(inWs(owner, b.id), "POST", `/v1/oauth/discoveries/${did}/connect`, {
      indexes: [0],
    });
    expect(conn.statusCode).toBe(200);
    expect(conn.json().accounts[0].id).toBe(x);
    expect(ctx.vault.get(row(x).token_ref)).toBe("AT9");
    expect(row(x).workspace_id).toBe(1);
  });

  it("removing it from one workspace keeps the other's tokens; the last removal disconnects", async () => {
    const x = seedAccount(1, "x", "42", "alex", { refresh: "RT1" });
    await inject(owner, "POST", `/v1/accounts/${x}/duplicate`, { targetWorkspaceId: b.id });
    const draftA = seedPost(1, "draft", [x]);
    const revoke = on(mock, A, "POST", "/2/oauth2/revoke", 200, {});
    const prev = (
      await inject(owner, "GET", `/v1/accounts/${x}/transfer-preview?mode=remove`)
    ).json();
    expect(prev.unpublishedPosts.count).toBe(1);

    // Remove from the home workspace: B becomes home; nothing is revoked or deleted.
    const tokenRef = row(x).token_ref;
    const r = await inject(owner, "DELETE", `/v1/accounts/${x}`);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ unshared: true, revoked: null, droppedTargets: 1 });
    expect(revoke).toHaveLength(0);
    expect(row(x)).toMatchObject({ workspace_id: b.id, status: "connected", token_ref: tokenRef });
    expect(ctx.vault.get(tokenRef)).toBe("AT-alex");
    expect(await accountsIn(1)).toEqual([]);
    expect((await accountsIn(b.id))[0]).toMatchObject({ id: x, linked: false, sharedWith: [] });
    expect(
      ctx.db
        .prepare("SELECT COUNT(*) FROM post_variants WHERE post_id = ?")
        .pluck()
        .get(draftA.postId),
    ).toBe(0);
    expect(
      ctx.db
        .prepare("SELECT COUNT(*) FROM audit_events WHERE action = 'account.unshare'")
        .pluck()
        .get(),
    ).toBe(1);

    // Now unshared: a normal disconnect (tokens deleted).
    const last = await inject(inWs(owner, b.id), "DELETE", `/v1/accounts/${x}?revoke=false`);
    expect(last.statusCode).toBe(200);
    expect(row(x)).toMatchObject({ status: "disconnected", token_ref: null });
  });

  it("deleting a workspace hands its shared accounts to the other workspace", async () => {
    const x = seedAccount(b.id, "x", "42", "alex", { refresh: "RT1" });
    const y = seedAccount(1, "x", "43", "other");
    await inject(inWs(owner, b.id), "POST", `/v1/accounts/${x}/duplicate`, {
      targetWorkspaceId: 1,
    });
    await inject(owner, "POST", `/v1/accounts/${y}/duplicate`, { targetWorkspaceId: b.id });
    inbox(x, "m1");
    const revoke = on(mock, A, "POST", "/2/oauth2/revoke", 200, {});
    const del = await inject(owner, "DELETE", `/v1/workspaces/${b.id}`, {
      confirmName: "Client B",
    });
    expect(del.statusCode).toBe(200);
    expect(del.json().handedOver).toEqual([x]);
    expect(revoke).toHaveLength(0);
    expect(row(x)).toMatchObject({ workspace_id: 1, status: "connected" });
    expect(ctx.vault.get(row(x).token_ref)).toBe("AT-alex");
    expect(row(y)).toMatchObject({ workspace_id: 1, status: "connected" });
    expect((await accountsIn(1)).map((a) => a.id).sort()).toEqual([x, y].sort());
    const items = (await inject(owner, "GET", "/v1/inbox?status=all")).json();
    expect(items.items ?? items).toHaveLength(1);
  });
});

describe("permissions", () => {
  it("agent keys can't move, duplicate or preview; other workspaces' accounts are hidden", async () => {
    const x = seedAccount(1, "x", "42", "alex");
    for (const [m, u, body] of [
      ["GET", `/v1/accounts/${x}/transfer-preview?mode=move&targetWorkspaceId=${b.id}`],
      ["POST", `/v1/accounts/${x}/move`, { targetWorkspaceId: b.id }],
      ["POST", `/v1/accounts/${x}/duplicate`, { targetWorkspaceId: b.id }],
    ]) {
      const r = await inject(agent, m, u, body);
      expect(r.statusCode).toBe(403);
      expect(r.json().error).toBe("owner_only");
    }
    // The owner acting from workspace B can't reach A's account.
    const r = await inject(inWs(owner, b.id), "POST", `/v1/accounts/${x}/move`, {
      targetWorkspaceId: c.id,
    });
    expect(r.statusCode).toBe(404);
    expect(row(x).workspace_id).toBe(1);
    // And the MCP server exposes no tool for it.
    const mcp = fs.readFileSync(new URL("../../mcp/src/index.js", import.meta.url), "utf8");
    expect(mcp).not.toMatch(/\/move|\/duplicate|transfer-preview/);
  });
});
