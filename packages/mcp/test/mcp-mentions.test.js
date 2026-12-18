import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/index.js";

async function connect(call) {
  const server = createMcpServer({ call });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const page = {
  type: "organization",
  urn: "urn:li:organization:1063",
  name: "Cisco",
  vanity: "cisco",
  insertText: "@Cisco",
  mention: { text: "@Cisco", urn: "urn:li:organization:1063", name: "Cisco", type: "organization" },
};

describe("mcp LinkedIn Page mentions", () => {
  it("lookup_linkedin_mention looks a Page up, or lists recent Pages without a query", async () => {
    const calls = [];
    const client = await connect(async (path, opts) => {
      calls.push({ path, opts });
      return path.includes("recent") ? [page] : page;
    });
    const tools = (await client.listTools()).tools;
    const tool = tools.find((t) => t.name === "lookup_linkedin_mention");
    expect(tool.annotations?.readOnlyHint ?? true).toBe(true);
    expect(tool.description).toMatch(/insertText/);
    expect(tool.description).toMatch(/propose_post, update_draft or draft_reply/);

    const found = await client.callTool({
      name: "lookup_linkedin_mention",
      arguments: { query: "https://www.linkedin.com/company/cisco/", accountId: 2 },
    });
    expect(JSON.stringify(found)).toContain("urn:li:organization:1063");
    const recent = await client.callTool({ name: "lookup_linkedin_mention", arguments: {} });
    expect(JSON.stringify(recent)).toContain("@Cisco");
    expect(calls.map((c) => [c.path, c.opts?.method ?? "GET"])).toEqual([
      [
        "/linkedin/mentions/lookup?q=https%3A%2F%2Fwww.linkedin.com%2Fcompany%2Fcisco%2F&accountId=2",
        "GET",
      ],
      ["/linkedin/mentions/recent", "GET"],
    ]);
  });

  it("propose_post, update_draft and draft_reply pass mentions through", async () => {
    const calls = [];
    const client = await connect(async (path, opts) => {
      calls.push({ path, opts });
      return { id: 1, variants: [{ mentions: [page.mention] }] };
    });
    const mentions = [{ text: "@Cisco", urn: "urn:li:organization:1063" }];
    const proposed = await client.callTool({
      name: "propose_post",
      arguments: {
        content: "Thanks @Cisco",
        variants: [{ accountId: 3, mentions }],
      },
    });
    expect(JSON.stringify(proposed)).toContain("urn:li:organization:1063");
    await client.callTool({
      name: "update_draft",
      arguments: { id: 1, variants: [{ accountId: 3, text: "Hi @Cisco", mentions }] },
    });
    await client.callTool({
      name: "draft_reply",
      arguments: { inboxItemId: 9, text: "Thanks @Cisco!", mentions },
    });
    expect(calls[0].opts.body.variants).toEqual([{ accountId: 3, mentions }]);
    expect(calls[1]).toMatchObject({
      path: "/posts/1",
      opts: {
        method: "PATCH",
        body: { variants: [{ accountId: 3, text: "Hi @Cisco", mentions }] },
      },
    });
    expect(calls[2]).toEqual({
      path: "/inbox/9/reply-drafts",
      opts: { method: "POST", body: { text: "Thanks @Cisco!", tone: undefined, mentions } },
    });
    const tools = (await client.listTools()).tools;
    for (const name of ["propose_post", "update_draft", "draft_reply"])
      expect(tools.find((t) => t.name === name).description).toMatch(/lookup_linkedin_mention/);
    expect(tools.some((t) => /approve|schedule|publish|send/.test(t.name))).toBe(false);
  });
});
