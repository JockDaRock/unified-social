import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { openContext } from "@unified-social/core";
import { buildServer } from "@unified-social/server";
import { createMcpServer, createApiClient } from "../src/index.js";

let ctx, app, wsB, accA, accB;

/** fetch() that goes straight into the Fastify app (no network). */
const injectFetch = async (url, init = {}) => {
  const u = new URL(url);
  const r = await app.inject({
    method: init.method ?? "GET",
    url: u.pathname + u.search,
    headers: { ...init.headers, host: "127.0.0.1:4777" },
    payload: init.body,
  });
  return { ok: r.statusCode < 400, status: r.statusCode, json: async () => r.json() };
};

async function mcpWith(keys) {
  const call = createApiClient({ baseUrl: "http://127.0.0.1:4777", keys, fetch: injectFetch });
  const server = createMcpServer({ call });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}
const tool = async (client, name, args = {}) => {
  const res = await client.callTool({ name, arguments: args });
  return res.isError ? { error: res.content[0].text } : JSON.parse(res.content[0].text);
};
const allKeys = () =>
  Object.entries(ctx.config.workspaceAgentTokens)
    .map(([id, token]) => ({ workspaceId: Number(id), token }))
    .sort((a, b) => a.workspaceId - b.workspaceId);

function seed(workspaceId, externalId, handle) {
  return Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, token_ref, workspace_id, status) VALUES ('x', ?, ?, ?, ?, 'connected')",
      )
      .run(externalId, handle, ctx.vault.put("T"), workspaceId).lastInsertRowid,
  );
}

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-mcp-ws-")) });
  app = await buildServer({ ctx });
  wsB = app.svc.workspaces.create({ name: "Client B" }, { actor: "user" });
  accA = seed(1, "1", "default_acct");
  accB = seed(wsB.id, "2", "client_acct");
});
afterEach(async () => {
  await app.close();
  ctx.db.close();
});

describe("MCP workspaces (against the real local API)", () => {
  it("lists workspaces and routes each tool to the named workspace", async () => {
    const client = await mcpWith(allKeys);
    expect((await tool(client, "list_workspaces")).map((w) => w.name)).toEqual([
      "Default",
      "Client B",
    ]);
    expect((await tool(client, "list_accounts")).map((a) => a.id)).toEqual([accA]);
    expect(
      (await tool(client, "list_accounts", { workspace: "client b" })).map((a) => a.id),
    ).toEqual([accB]);
    expect((await tool(client, "list_accounts", { workspace: wsB.id })).map((a) => a.id)).toEqual([
      accB,
    ]);

    const post = await tool(client, "propose_post", {
      content: "for B",
      variants: [{ accountId: accB }],
      workspace: "Client B",
    });
    expect(post).toMatchObject({ status: "draft", workspace_id: wsB.id, origin: "agent:mcp" });
    expect(await tool(client, "list_posts")).toEqual([]);
    expect((await tool(client, "list_posts", { workspace: wsB.id })).map((p) => p.id)).toEqual([
      post.id,
    ]);
    // An id from another workspace is not found, and accounts can't be mixed across workspaces.
    expect((await tool(client, "get_post", { id: post.id })).error).toContain("404");
    expect(
      (
        await tool(client, "propose_post", {
          content: "mix",
          variants: [{ accountId: accB }],
        })
      ).error,
    ).toContain("not in this workspace");
    expect((await tool(client, "list_posts", { workspace: "Nope" })).error).toContain(
      "Unknown workspace",
    );
  });

  it("a server limited to one workspace key cannot reach the others", async () => {
    const onlyB = () => allKeys().filter((k) => k.workspaceId === wsB.id);
    const client = await mcpWith(onlyB);
    expect((await tool(client, "list_workspaces")).map((w) => w.id)).toEqual([wsB.id]);
    expect((await tool(client, "list_accounts")).map((a) => a.id)).toEqual([accB]);
    expect((await tool(client, "list_accounts", { workspace: 1 })).error).toContain(
      "no agent key for workspace 1",
    );
    // Even a forged header with B's key is refused by the API itself.
    const r = await injectFetch("http://127.0.0.1:4777/v1/accounts", {
      headers: {
        authorization: `Bearer ${onlyB()[0].token}`,
        "x-unified-social-workspace": "1",
      },
    });
    expect(r.status).toBe(403);
  });

  it("the legacy single token still works for the Default workspace", async () => {
    const call = createApiClient({
      baseUrl: "http://127.0.0.1:4777",
      token: ctx.config.agentToken,
      fetch: injectFetch,
    });
    expect((await call("/accounts")).map((a) => a.id)).toEqual([accA]);
  });
});
