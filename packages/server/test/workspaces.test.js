import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext, loadConfig } from "@unified-social/core";
import { createJobRunner } from "@unified-social/jobs";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const host = "127.0.0.1:4777";
const G = "https://graph.facebook.com";
const A = "https://api.x.com";
const WS = "x-unified-social-workspace";
let ctx, app, mock, svc, dataDir, owner, agent;

const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });
const inWs = (headers, id) => ({ ...headers, [WS]: String(id) });
const authOf = (req) => {
  const h = req.headers;
  if (Array.isArray(h)) {
    const i = h.findIndex((x) => String(x).toLowerCase() === "authorization");
    return h[i + 1];
  }
  return h.authorization ?? h.Authorization;
};

function seedAccount(workspaceId, platform, externalId, handle, token) {
  const appRow = svc.apps.row(platform === "x" ? "x" : "facebook");
  return Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, developer_app_id, workspace_id, status) VALUES (?,?,?,?,?,?,?, 'connected')",
      )
      .run(platform, externalId, handle, handle, ctx.vault.put(token), appRow.id, workspaceId)
      .lastInsertRowid,
  );
}

async function createWs(name) {
  const r = await inject(owner, "POST", "/v1/workspaces", { name });
  expect(r.statusCode).toBe(201);
  return r.json();
}

beforeEach(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "us-ws-"));
  ctx = openContext({ dataDir });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  agent = { host, authorization: `Bearer ${ctx.config.agentToken}` };
  svc.apps.putApp("meta", { clientId: "1234567", clientSecret: "test-meta-app-secret" });
  svc.apps.putApp("x", { clientId: "Q2xpZW50SUQxMjM0NTY", extra: { clientType: "public" } });
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

describe("workspaces API", () => {
  it("starts with Default, creates, renames and refuses duplicate names", async () => {
    expect((await inject(owner, "GET", "/v1/workspaces")).json()).toMatchObject([
      { id: 1, name: "Default", current: true, accounts: 0 },
    ]);
    const b = await createWs("Client B");
    expect(b).toMatchObject({ name: "Client B", accounts: 0 });
    expect((await inject(owner, "POST", "/v1/workspaces", { name: "client b" })).statusCode).toBe(
      409,
    );
    const renamed = await inject(owner, "PATCH", `/v1/workspaces/${b.id}`, { name: "Bakery" });
    expect(renamed.json().name).toBe("Bakery");
    const list = (await inject(inWs(owner, b.id), "GET", "/v1/workspaces")).json();
    expect(list.find((w) => w.current).name).toBe("Bakery");
    // The new workspace has its own agent key, saved in config.json.
    const saved = loadConfig(dataDir);
    expect(Object.keys(saved.workspaceAgentTokens).sort()).toEqual(["1", String(b.id)]);
    expect(saved.workspaceAgentTokens["1"]).toBe(ctx.config.agentToken);
    expect(saved.workspaceAgentTokens[String(b.id)]).not.toBe(ctx.config.agentToken);
  });

  it("rejects unknown and malformed workspace headers", async () => {
    const r = await inject(inWs(owner, 99), "GET", "/v1/posts");
    expect(r.statusCode).toBe(404);
    expect(r.json().error).toBe("workspace_not_found");
    expect((await inject(inWs(owner, "abc"), "GET", "/v1/posts")).statusCode).toBe(400);
    // Listing workspaces still works with a stale header so the UI can recover.
    expect((await inject(inWs(owner, 99), "GET", "/v1/workspaces")).statusCode).toBe(200);
  });

  it("isolates accounts, posts, inbox, topics, analytics and audit per workspace", async () => {
    const b = await createWs("Client B");
    const a1 = seedAccount(1, "x", "42", "alex", "TOK-A");
    const b1 = seedAccount(b.id, "x", "77", "client", "TOK-B");
    ctx.db
      .prepare(
        "INSERT INTO inbox_items (account_id, external_id, type, text, received_at) VALUES (?, 'c1', 'mention', 'hi A', '2026-10-01T00:00:00Z'), (?, 'c2', 'mention', 'hi B', '2026-10-01T00:00:00Z')",
      )
      .run(a1, b1);
    const B = inWs(owner, b.id);

    expect((await inject(owner, "GET", "/v1/accounts")).json().map((a) => a.id)).toEqual([a1]);
    expect((await inject(B, "GET", "/v1/accounts")).json().map((a) => a.id)).toEqual([b1]);
    expect(
      (await inject(owner, "GET", `/v1/workspaces/${b.id}/accounts`)).json().map((a) => a.id),
    ).toEqual([b1]);

    const pb = (
      await inject(B, "POST", "/v1/posts", { content: "B post", variants: [{ accountId: b1 }] })
    ).json();
    expect(pb.workspace_id).toBe(b.id);
    // A post cannot target another workspace's account.
    const cross = await inject(owner, "POST", "/v1/posts", {
      content: "x",
      variants: [{ accountId: b1 }],
    });
    expect(cross.statusCode).toBe(400);
    expect(cross.json().message).toContain("not in this workspace");

    expect((await inject(owner, "GET", "/v1/posts")).json()).toEqual([]);
    expect((await inject(B, "GET", "/v1/posts")).json().map((p) => p.id)).toEqual([pb.id]);
    // Ids from another workspace are "not found".
    for (const [m, u] of [
      ["GET", `/v1/posts/${pb.id}`],
      ["PATCH", `/v1/posts/${pb.id}`],
      ["POST", `/v1/posts/${pb.id}/approve`],
      ["DELETE", `/v1/accounts/${b1}`],
      ["POST", `/v1/accounts/${b1}/health`],
    ]) {
      const r = await inject(owner, m, u, m === "PATCH" ? { content: "hijack" } : undefined);
      expect(r.statusCode, `${m} ${u}`).toBe(404);
    }

    expect((await inject(owner, "GET", "/v1/inbox")).json().map((i) => i.text)).toEqual(["hi A"]);
    expect((await inject(B, "GET", "/v1/inbox")).json().map((i) => i.text)).toEqual(["hi B"]);
    const itemB = (await inject(B, "GET", "/v1/inbox")).json()[0];
    expect(
      (await inject(owner, "POST", `/v1/inbox/${itemB.id}/reply-drafts`, { text: "x" })).statusCode,
    ).toBe(404);

    await inject(B, "POST", "/v1/topics", { name: "sourdough" });
    expect((await inject(owner, "GET", "/v1/topics")).json()).toEqual([]);
    expect((await inject(B, "GET", "/v1/topics")).json().map((t) => t.name)).toEqual(["sourdough"]);
    // Same topic name is fine in another workspace.
    expect((await inject(owner, "POST", "/v1/topics", { name: "sourdough" })).statusCode).toBe(201);

    const ovA = (await inject(owner, "GET", "/v1/analytics/overview?days=7")).json();
    expect(ovA.accounts.map((a) => a.accountId ?? a.id)).toEqual([a1]);

    const auditB = (await inject(B, "GET", "/v1/audit-events")).json();
    expect(auditB.some((e) => e.resource === `post:${pb.id}`)).toBe(true);
    const auditA = (await inject(owner, "GET", "/v1/audit-events")).json();
    expect(auditA.some((e) => e.resource === `post:${pb.id}`)).toBe(false);
  });

  it("binds each agent key to one workspace", async () => {
    const b = await createWs("Client B");
    const b1 = seedAccount(b.id, "x", "77", "client", "TOK-B");
    const a1 = seedAccount(1, "x", "42", "alex", "TOK-A");
    const agentB = { host, authorization: `Bearer ${ctx.config.workspaceAgentTokens[b.id]}` };

    // The legacy agent token is Default's key.
    expect((await inject(agent, "GET", "/v1/whoami")).json()).toMatchObject({
      role: "agent",
      workspaceId: 1,
      workspace: { id: 1, name: "Default" },
    });
    expect((await inject(agent, "GET", "/v1/accounts")).json().map((a) => a.id)).toEqual([a1]);
    const forbidden = await inject(inWs(agent, b.id), "GET", "/v1/accounts");
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error).toBe("workspace_forbidden");
    expect((await inject(agent, "GET", `/v1/workspaces/${b.id}/accounts`)).statusCode).toBe(403);

    expect((await inject(agentB, "GET", "/v1/workspaces")).json().map((w) => w.id)).toEqual([b.id]);
    expect((await inject(agentB, "GET", "/v1/accounts")).json().map((a) => a.id)).toEqual([b1]);
    const draft = await inject(agentB, "POST", "/v1/posts", {
      content: "agent draft",
      variants: [{ accountId: b1 }],
    });
    expect(draft.statusCode).toBe(201);
    expect(draft.json()).toMatchObject({ status: "draft", workspace_id: b.id });
    expect(
      (
        await inject(agentB, "POST", "/v1/posts", {
          content: "x",
          variants: [{ accountId: a1 }],
        })
      ).statusCode,
    ).toBe(400);
    // Agents never approve, and never manage workspaces.
    expect((await inject(agentB, "POST", `/v1/posts/${draft.json().id}/approve`)).statusCode).toBe(
      403,
    );
    expect((await inject(agentB, "POST", "/v1/workspaces", { name: "Mine" })).statusCode).toBe(403);
    expect(
      (
        await inject(agentB, "DELETE", `/v1/workspaces/${b.id}`, {
          confirmName: "Client B",
        })
      ).statusCode,
    ).toBe(403);

    // Rotating replaces the key immediately.
    await inject(owner, "POST", `/v1/workspaces/${b.id}/agent-key/rotate`);
    expect((await inject(agentB, "GET", "/v1/accounts")).statusCode).toBe(401);
  });

  it("deletes a workspace with its data and vault tokens, never the last one", async () => {
    const b = await createWs("Client B");
    const keyB = ctx.config.workspaceAgentTokens[b.id];
    const b1 = seedAccount(b.id, "facebook", "PB", "Bakery", "TOK-B");
    const a1 = seedAccount(1, "facebook", "PA", "Cafe", "TOK-A");
    const tokB = ctx.db
      .prepare("SELECT token_ref FROM social_accounts WHERE id = ?")
      .pluck()
      .get(b1);
    const tokA = ctx.db
      .prepare("SELECT token_ref FROM social_accounts WHERE id = ?")
      .pluck()
      .get(a1);
    const B = inWs(owner, b.id);
    await inject(B, "POST", "/v1/posts", { content: "B", variants: [{ accountId: b1 }] });
    await inject(B, "POST", "/v1/topics", { name: "bread" });

    const wrong = await inject(owner, "DELETE", `/v1/workspaces/${b.id}`, {
      confirmName: "client b",
    });
    expect(wrong.statusCode).toBe(400);
    // straight vs curly quotes and stray spaces are forgiven
    const q = await inject(owner, "POST", "/v1/workspaces", { name: "Acme brand" });
    const qdel = await inject(owner, "DELETE", `/v1/workspaces/${q.json().id}`, {
      confirmName: " Acme brand ",
    });
    expect(qdel.statusCode).toBe(200);
    const del = await inject(owner, "DELETE", `/v1/workspaces/${b.id}`, {
      confirmName: "Client B",
    });
    expect(del.statusCode).toBe(200);
    expect(del.json().counts).toMatchObject({ posts: 1, accounts: 1, topics: 1 });

    expect(ctx.db.prepare("SELECT COUNT(*) FROM posts").pluck().get()).toBe(0);
    expect(ctx.db.prepare("SELECT id FROM social_accounts").pluck().all()).toEqual([a1]);
    expect(ctx.vault.get(tokB)).toBeNull();
    expect(ctx.vault.get(tokA)).toBe("TOK-A"); // other workspaces untouched
    expect(svc.apps.row("facebook")).toBeTruthy(); // developer apps are shared and kept
    expect(loadConfig(dataDir).workspaceAgentTokens[b.id]).toBeUndefined();
    expect(
      (await inject({ host, authorization: `Bearer ${keyB}` }, "GET", "/v1/posts")).statusCode,
    ).toBe(401);
    const ev = ctx.db.prepare("SELECT * FROM audit_events WHERE action = 'workspace.delete'").get();
    expect(ev.workspace_id).toBeNull();

    const last = await inject(owner, "DELETE", "/v1/workspaces/1", { confirmName: "Default" });
    expect(last.statusCode).toBe(409);
    expect(last.json().message).toContain("last workspace");
  });

  it("settings.workspaceName is the current workspace's name", async () => {
    const b = await createWs("Client B");
    expect((await inject(inWs(owner, b.id), "GET", "/v1/settings")).json().workspaceName).toBe(
      "Client B",
    );
    await inject(owner, "PATCH", "/v1/settings", { workspaceName: "Northwind" });
    expect((await inject(owner, "GET", "/v1/workspaces")).json().map((w) => w.name)).toEqual([
      "Northwind",
      "Client B",
    ]);
  });
});

describe("legacy single-workspace config", () => {
  it("names Default after the old workspaceName setting once", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "us-ws-legacy-"));
    const c = openContext({ dataDir: dir });
    c.config.workspaceName = "Northwind Coffee";
    const a = await buildServer({ ctx: c });
    expect(a.svc.workspaces.list().map((w) => w.name)).toEqual(["Northwind Coffee"]);
    expect(loadConfig(dir).workspaceName).toBe("");
    expect(loadConfig(dir).workspaceAgentTokens["1"]).toBe(c.config.agentToken);
    await a.close();
    c.db.close();
  });
});

describe("multiple accounts per workspace (Meta picker, mocked Graph API)", () => {
  const PAGES = [
    {
      id: "PAGE1",
      name: "Acme Co",
      access_token: "PT1",
      tasks: ["CREATE_CONTENT", "MODERATE", "MANAGE"],
      instagram_business_account: { id: "IG1", username: "alexbrand" },
    },
    {
      id: "PAGE2",
      name: "Acme Bakery",
      access_token: "PT2",
      tasks: ["CREATE_CONTENT", "MODERATE", "MANAGE"],
      instagram_business_account: { id: "IG2", username: "acmebakery" },
    },
    {
      id: "PAGE3",
      name: "Acme Events",
      access_token: "PT3",
      tasks: ["CREATE_CONTENT", "MODERATE", "MANAGE"],
    },
  ];

  async function metaLogin(headers) {
    const start = (await inject(headers, "POST", "/v1/oauth/meta/start")).json();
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
    on(mock, G, "GET", "/v26.0/me/accounts", 200, { data: PAGES });
    const cb = await app.inject({
      url: `/v1/oauth/meta/callback?state=${state}&code=C0DE`,
      headers: { host: "localhost:4777" },
    });
    expect(cb.statusCode).toBe(302);
    return new URLSearchParams(cb.headers.location.split("?")[1]);
  }

  it("lists every Page and Instagram account and connects several at once", async () => {
    const q = await metaLogin(owner);
    expect(q.get("workspace")).toBe("1");
    const disc = (await inject(owner, "GET", `/v1/oauth/discoveries/${q.get("discovery")}`)).json();
    expect(disc.accounts.map((a) => `${a.platform}:${a.externalId}`)).toEqual([
      "facebook:PAGE1",
      "instagram:IG1",
      "facebook:PAGE2",
      "instagram:IG2",
      "facebook:PAGE3",
    ]);
    expect(disc.accounts.every((a) => a.selectable !== false && !a.connectedElsewhere)).toBe(true);
    const conn = await inject(owner, "POST", `/v1/oauth/discoveries/${disc.id}/connect`, {
      indexes: [0, 1, 2, 3, 4],
    });
    expect(conn.statusCode).toBe(200);
    expect(conn.json().accounts).toHaveLength(5);
    const accounts = (await inject(owner, "GET", "/v1/accounts")).json();
    expect(accounts.filter((a) => a.platform === "facebook")).toHaveLength(3);
    expect(accounts.filter((a) => a.platform === "instagram")).toHaveLength(2);
    // Each Page keeps its own token.
    const refs = ctx.db
      .prepare("SELECT external_id, token_ref FROM social_accounts WHERE platform='facebook'")
      .all();
    expect(refs.map((r) => ctx.vault.get(r.token_ref))).toEqual(["PT1", "PT2", "PT3"]);

    // Logging in again in the same workspace updates the rows instead of duplicating them.
    const again = await metaLogin(owner);
    const d2 = (
      await inject(owner, "GET", `/v1/oauth/discoveries/${again.get("discovery")}`)
    ).json();
    expect(d2.accounts.every((a) => a.alreadyConnected)).toBe(true);
    await inject(owner, "POST", `/v1/oauth/discoveries/${d2.id}/connect`, { indexes: [0, 2] });
    expect((await inject(owner, "GET", "/v1/accounts")).json()).toHaveLength(5);

    // Each account can be disconnected on its own.
    const page2 = accounts.find((a) => a.externalId === "PAGE2");
    expect((await inject(owner, "DELETE", `/v1/accounts/${page2.id}`)).statusCode).toBe(200);
    expect((await inject(owner, "GET", "/v1/accounts")).json()).toHaveLength(4);
  });

  it("blocks an account that is connected in another workspace, allows it after disconnect", async () => {
    const first = await metaLogin(owner);
    await inject(owner, "POST", `/v1/oauth/discoveries/${first.get("discovery")}/connect`, {
      indexes: [0],
    });
    const b = await createWs("Client B");
    const B = inWs(owner, b.id);
    const q = await metaLogin(B);
    expect(q.get("workspace")).toBe(String(b.id));
    const did = q.get("discovery");
    // The discovery belongs to workspace B only.
    expect((await inject(owner, "GET", `/v1/oauth/discoveries/${did}`)).statusCode).toBe(404);
    const disc = (await inject(B, "GET", `/v1/oauth/discoveries/${did}`)).json();
    expect(disc.accounts[0]).toMatchObject({
      externalId: "PAGE1",
      selectable: false,
      connectedElsewhere: { workspaceId: 1, workspaceName: "Default" },
    });
    expect(disc.accounts[2]).toMatchObject({ externalId: "PAGE2", selectable: true });
    const blocked = await inject(B, "POST", `/v1/oauth/discoveries/${did}/connect`, {
      indexes: [0, 2],
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().message).toContain("already connected in workspace “Default”");
    // Nothing was connected by the refused request (all or nothing).
    expect((await inject(B, "GET", "/v1/accounts")).json()).toEqual([]);

    // Disconnect it in Default, then it can move to B; Default keeps its history row.
    const page1 = (await inject(owner, "GET", "/v1/accounts")).json()[0];
    await inject(owner, "DELETE", `/v1/accounts/${page1.id}?revoke=false`);
    const q2 = await metaLogin(B);
    const ok = await inject(B, "POST", `/v1/oauth/discoveries/${q2.get("discovery")}/connect`, {
      indexes: [0, 2],
    });
    expect(ok.statusCode).toBe(200);
    expect((await inject(B, "GET", "/v1/accounts")).json().map((a) => a.externalId)).toEqual([
      "PAGE1",
      "PAGE2",
    ]);
    const old = (await inject(owner, "GET", "/v1/accounts?includeDisconnected=true")).json();
    expect(old).toMatchObject([{ id: page1.id, externalId: "PAGE1", status: "disconnected" }]);
  });
});

describe("publishing per account", () => {
  it("the scheduler publishes each variant with its own account's token", async () => {
    const b = await createWs("Client B");
    const future = new Date(Date.now() + 3600_000).toISOString();
    const put = (ws, ext, handle, tok) => {
      const id = seedAccount(ws, "x", ext, handle, tok);
      ctx.db
        .prepare("UPDATE social_accounts SET token_expires_at = ? WHERE id = ?")
        .run(future, id);
      return id;
    };
    const x1 = put(b.id, "71", "one", "TOK-ONE");
    const x2 = put(b.id, "72", "two", "TOK-TWO");
    put(1, "42", "alex", "TOK-DEFAULT");
    const B = inWs(owner, b.id);
    const p = (
      await inject(B, "POST", "/v1/posts", {
        content: "two X accounts",
        variants: [{ accountId: x1 }, { accountId: x2 }],
      })
    ).json();
    await inject(B, "POST", `/v1/posts/${p.id}/approve`, { publish: "hold" });
    const at = new Date(Date.now() + 600_000);
    await inject(B, "POST", `/v1/posts/${p.id}/schedule`, { at: at.toISOString() });
    const jobs = (await inject(B, "GET", "/v1/jobs")).json();
    expect(jobs.filter((j) => j.type === "publish")).toHaveLength(2);
    expect((await inject(owner, "GET", "/v1/jobs")).json()).toEqual([]);

    const seen = on(mock, A, "POST", "/2/tweets", 201, { data: { id: "1" } }, { times: 2 });
    const runner = createJobRunner({
      db: ctx.db,
      handlers: svc.jobHandlers,
      now: () => new Date(at.getTime() + 1000),
      logger: { info() {}, error() {} },
    });
    expect((await runner.runOnce()).ran).toBe(2);
    expect(seen.map(authOf).sort()).toEqual(["Bearer TOK-ONE", "Bearer TOK-TWO"]);
  });
});
