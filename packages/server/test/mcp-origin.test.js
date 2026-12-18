import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { handleStreamableHttp } from "@unified-social/mcp";
import { Database, migrate, openContext } from "@unified-social/core";
import { startServer } from "../src/index.js";
import { makeUser, bearer } from "../../../test-support/users.js";

let ctx, app, port;
const clients = [];
beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-mcporigin-")) });
  app = await startServer({ ctx, port: 0, mcpHttp: handleStreamableHttp });
  port = app.server.address().port;
});
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  await app.close();
  ctx.db.close();
});
async function connect(token) {
  const c = new Client({ name: "t", version: "1" });
  await c.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: bearer(token) },
    }),
  );
  clients.push(c);
  return c;
}
const row = (id) =>
  ctx.db
    .prepare(
      "SELECT origin, created_by_user_id, created_by_actor, created_via FROM posts WHERE id = ?",
    )
    .get(id);
const api = (token, method, url, payload) =>
  app.inject({
    method,
    url,
    headers: { host: `127.0.0.1:${port}`, ...bearer(token) },
    payload,
  });

describe("MCP drafts are AI-labelled whatever the credential; attribution and roles unchanged", () => {
  it("personal token over MCP: origin agent:mcp, created_by = the user, role still applies", async () => {
    const e = await makeUser(app.svc, "eddie", { 1: "editor" });
    const c = await connect(e.token);
    const r = await c.callTool({ name: "propose_post", arguments: { content: "from mcp" } });
    expect(r.isError).toBeFalsy();
    const post = JSON.parse(r.content[0].text);
    expect(row(post.id)).toEqual({
      origin: "agent:mcp",
      created_by_user_id: e.user.id,
      created_by_actor: "user:eddie",
      created_via: "mcp",
    });
    // The Editor keeps editing their draft through MCP (origin doesn't gate permissions)...
    const up = await c.callTool({
      name: "update_draft",
      arguments: { id: post.id, content: "edited" },
    });
    expect(up.isError).toBeFalsy();
    // ...and user analytics still credit the user as creator.
    const ua = await api(ctx.config.apiToken, "GET", "/v1/analytics/users?days=30");
    expect(ua.statusCode).toBe(200);
    const mine = ua.json().users.find((u) => u.userId === e.user.id);
    expect(mine.counts.created).toBe(1);
  });

  it("the same personal token over REST (not MCP) keeps origin = the user; agent keys unchanged", async () => {
    const e = await makeUser(app.svc, "eddie", { 1: "editor" });
    const r = await api(e.token, "POST", "/v1/posts", { content: "from api" });
    expect(r.statusCode).toBe(201);
    expect(row(r.json().id)).toMatchObject({ origin: "user:eddie", created_via: "api" });
    const own = await api(ctx.config.apiToken, "POST", "/v1/posts", { content: "owner" });
    expect(row(own.json().id).origin).toBe("user");
    const a = await connect(ctx.config.agentToken);
    const d = JSON.parse(
      (await a.callTool({ name: "propose_post", arguments: { content: "agent" } })).content[0].text,
    );
    expect(row(d.id)).toMatchObject({ origin: "agent:mcp", created_via: "mcp" });
  });

  it("an owner personal token over MCP is labelled AI and the owner can still approve in the app", async () => {
    // The owner's own personal token (like a Mac agent through mcp-remote).
    const tok = app.svc.users.createToken(app.svc.users.ownerId(), { name: "mac" }).token;
    const c = await connect(tok);
    const p = JSON.parse(
      (await c.callTool({ name: "propose_post", arguments: { content: "owner via mcp" } }))
        .content[0].text,
    );
    expect(row(p.id)).toMatchObject({
      origin: "agent:mcp",
      created_by_actor: "user",
      created_via: "mcp",
    });
    const ok = await api(ctx.config.apiToken, "POST", `/v1/posts/${p.id}/approve`, {
      publish: "hold",
    });
    // Refused only for having no account picked: nothing about who drafted it.
    expect(ok.json().message).toBe("Pick at least one account before approving.");
  });
});

describe("migration 023 relabels exactly origin='user' AND created_via='mcp'", () => {
  it("changes only origin on matching rows and logs each id", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "us-m023-")), "db.sqlite");
    const db = new Database(file);
    db.pragma("foreign_keys = ON");
    migrate(db, { until: "022_post_attribution.sql" });
    db.prepare("INSERT OR IGNORE INTO workspaces (id, name) VALUES (1, 'Default')").run();
    const ins = db.prepare(
      "INSERT INTO posts (id, content, status, origin, scheduled_at, workspace_id, created_by_actor, created_via, created_at, updated_at) VALUES (?,?,?,?,?,1,?,?,?,?)",
    );
    const T = "2026-11-20T10:00:00.000Z";
    ins.run(
      1,
      "Thanksgiving 1",
      "scheduled",
      "user",
      "2026-11-26T17:00:00.000Z",
      "user",
      "mcp",
      T,
      T,
    );
    ins.run(
      2,
      "Thanksgiving 2",
      "scheduled",
      "user",
      "2026-11-26T17:00:00.000Z",
      "user",
      "mcp",
      T,
      T,
    );
    ins.run(3, "dashboard", "draft", "user", null, "user", "dashboard", T, T);
    ins.run(4, "agent", "draft", "agent:mcp", null, "agent:mcp", "mcp", T, T);
    ins.run(5, "sam via mcp", "draft", "user:sam", null, "user:sam", "mcp", T, T);
    ins.run(6, "api", "draft", "user", null, "user", "api", T, T);
    const snap = () =>
      db
        .prepare(
          "SELECT id, content, status, scheduled_at, created_by_actor, created_via, updated_at FROM posts ORDER BY id",
        )
        .all();
    const hash = (x) => crypto.createHash("sha256").update(JSON.stringify(x)).digest("hex");
    const before = hash(snap());
    expect(migrate(db)).toEqual([
      "023_mcp_posts_ai_origin.sql",
      "024_oauth_reconnect.sql",
      "025_post_deleted_at.sql",
      "026_linkedin_mentions.sql",
    ]);
    expect(hash(snap())).toBe(before);
    expect(db.prepare("SELECT id, origin FROM posts ORDER BY id").all()).toEqual([
      { id: 1, origin: "agent:mcp" },
      { id: 2, origin: "agent:mcp" },
      { id: 3, origin: "user" },
      { id: 4, origin: "agent:mcp" },
      { id: 5, origin: "user:sam" },
      { id: 6, origin: "user" },
    ]);
    expect(
      db
        .prepare(
          "SELECT resource FROM audit_events WHERE action = 'post.origin_relabel' ORDER BY id",
        )
        .pluck()
        .all(),
    ).toEqual(["post:1", "post:2"]);
    db.close();
  });
});
