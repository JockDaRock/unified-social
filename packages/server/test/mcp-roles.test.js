import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { handleStreamableHttp } from "@unified-social/mcp";
import { openContext } from "@unified-social/core";
import { startServer } from "../src/index.js";
import { makeUser, bearer } from "../../../test-support/users.js";

let ctx, app, port;
const clients = [];
beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-mcproles-")) });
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
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/v1/mcp`), {
      requestInit: { headers: bearer(token) },
    }),
  );
  clients.push(c);
  return c;
}
const text = (r) => r.content[0].text;

describe("HTTP MCP with personal tokens: same capability checks as the dashboard", () => {
  it("a Viewer's tools read but can't write, with a clear role message", async () => {
    const v = await makeUser(app.svc, "vera", { 1: "viewer" });
    const c = await connect(v.token);
    const { tools } = await c.listTools();
    expect(tools.length).toBe(38); // same tool set as agent keys
    const list = await c.callTool({ name: "list_posts", arguments: {} });
    expect(list.isError).toBeFalsy();
    const p = await c.callTool({ name: "propose_post", arguments: { content: "hi" } });
    expect(p.isError).toBe(true);
    expect(text(p)).toMatch(/^Your role \(Viewer\) can't create posts/);
    const camp = await c.callTool({ name: "create_campaign", arguments: { name: "C" } });
    expect(text(camp)).toMatch(/Your role \(Viewer\) can't create or edit campaigns/);
  });
  it("an Editor drafts and creates campaigns; audit shows the user and token", async () => {
    const e = await makeUser(app.svc, "eddie", { 1: "editor" });
    const c = await connect(e.token);
    const p = await c.callTool({ name: "propose_post", arguments: { content: "from mcp" } });
    expect(p.isError).toBeFalsy();
    const post = JSON.parse(text(p));
    expect(
      (await c.callTool({ name: "create_campaign", arguments: { name: "Launch" } })).isError,
    ).toBeFalsy();
    const row = ctx.db
      .prepare(
        "SELECT actor, user_id, token_id FROM audit_events WHERE resource = ? AND action = 'post.create_draft'",
      )
      .get(`post:${post.id}`);
    expect(row).toEqual({ actor: "user:eddie", user_id: e.user.id, token_id: e.tokenId });
    // Downgrade: the very next tool call is refused.
    app.svc.users.setRole(app.svc.users.ownerId(), e.user.id, 1, "viewer");
    const again = await c.callTool({ name: "propose_post", arguments: { content: "again" } });
    expect(text(again)).toMatch(/Your role \(Viewer\) can't create posts/);
  });
  it("a read-only token of a Publisher can't draft", async () => {
    const pu = await makeUser(app.svc, "pam", { 1: "publisher" }, { scopes: ["read"] });
    const c = await connect(pu.token);
    const r = await c.callTool({ name: "propose_post", arguments: { content: "x" } });
    expect(text(r)).toMatch(/token's scopes/);
  });
  it("revoked tokens are refused at the MCP endpoint; agent keys work as before", async () => {
    const v = await makeUser(app.svc, "vera", { 1: "viewer" });
    app.svc.users.revokeToken(v.user.id, v.tokenId);
    await expect(connect(v.token)).rejects.toThrow();
    const a = await connect(ctx.config.agentToken);
    const d = await a.callTool({ name: "propose_post", arguments: { content: "agent" } });
    expect(d.isError).toBeFalsy();
  });

  it("list_workspaces is filtered to assignments; an Admin only sees their workspaces", async () => {
    const mk = async (name) => app.svc.workspaces.create({ name }, { actor: "user" }).id;
    const ws2 = await mk("Client B");
    const ws3 = await mk("Client C");
    const p = await makeUser(app.svc, "pam", { 1: "publisher", [ws2]: "viewer" });
    const c = await connect(p.token);
    const names = (r) =>
      JSON.parse(text(r))
        .map((w) => w.id)
        .sort();
    expect(names(await c.callTool({ name: "list_workspaces", arguments: {} }))).toEqual([1, ws2]);
    const denied = await c.callTool({ name: "list_posts", arguments: { workspace: ws3 } });
    expect(denied.isError).toBe(true);
    // Different role per workspace: Viewer in ws2.
    const v = await c.callTool({
      name: "propose_post",
      arguments: { content: "x", workspace: ws2 },
    });
    expect(text(v)).toMatch(/Your role \(Viewer\) can't create posts/);
    const a = await makeUser(app.svc, "ada", { 1: "admin", [ws2]: "admin" });
    const later = await mk("Later");
    const ca = await connect(a.token);
    expect(names(await ca.callTool({ name: "list_workspaces", arguments: {} }))).toEqual([1, ws2]);
    const deniedLater = await ca.callTool({
      name: "propose_post",
      arguments: { content: "x", workspace: later },
    });
    expect(deniedLater.isError).toBe(true);
    const ok = await ca.callTool({
      name: "propose_post",
      arguments: { content: "x", workspace: ws2 },
    });
    expect(ok.isError).toBeFalsy();
    // Narrowed Admin token.
    const t = app.svc.users.createToken(a.user.id, { name: "n", workspaceIds: [ws2] });
    const cn = await connect(t.token);
    expect(names(await cn.callTool({ name: "list_workspaces", arguments: {} }))).toEqual([ws2]);
  });
});
