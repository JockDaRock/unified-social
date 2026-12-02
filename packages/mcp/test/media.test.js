import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/index.js";

const MAC_PATH = "/Users/alex/Pictures/launch-day.png";
const MID = "med_" + "c".repeat(24);

async function connect(opts) {
  const server = createMcpServer(opts);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}
const recorder = () => {
  const calls = [];
  const call = async (path, opts) => {
    calls.push({ path, opts });
    if (path.startsWith("/media")) return { mediaId: MID, type: "image", name: "x.png" };
    return { id: 7, status: "draft" };
  };
  return { calls, call };
};
const text = (r) => r.content[0].text;

describe("MCP media", () => {
  it("upload_media sends base64 or a URL to POST /media and needs exactly one source", async () => {
    const { calls, call } = recorder();
    const client = await connect({ call });
    const r = await client.callTool({
      name: "upload_media",
      arguments: { dataBase64: "iVBORw0KGgo=", mimeType: "image/png", name: "a.png" },
    });
    expect(JSON.parse(text(r)).mediaId).toBe(MID);
    await client.callTool({
      name: "upload_media",
      arguments: { url: "https://cdn.example/a.jpg" },
    });
    expect(calls.map((c) => [c.path, c.opts.method, c.opts.body])).toEqual([
      ["/media", "POST", { dataBase64: "iVBORw0KGgo=", mimeType: "image/png", name: "a.png" }],
      ["/media", "POST", { url: "https://cdn.example/a.jpg" }],
    ]);
    const none = await client.callTool({ name: "upload_media", arguments: {} });
    expect(none.isError).toBe(true);
    expect(text(none)).toMatch(/exactly one/);
  });

  it("over HTTP (another computer) a local path is refused with how to upload, incl. curl", async () => {
    const { calls, call } = recorder();
    const client = await connect({
      call,
      uploadUrl: "https://my-pc.local:4780/v1/media/upload",
    });
    const r = await client.callTool({
      name: "propose_post",
      arguments: {
        content: "Acme skills",
        variants: [{ accountId: 14, media: [{ type: "image", path: MAC_PATH }] }],
      },
    });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain(MAC_PATH);
    expect(text(r)).toMatch(/upload_media/);
    expect(text(r)).toMatch(
      /curl .*--cacert .*--data-binary @FILE "https:\/\/my-pc.local:4780\/v1\/media\/upload\?name=FILE"/,
    );
    expect(calls).toEqual([]); // nothing was drafted
    const up = await client.callTool({ name: "upload_media", arguments: { path: MAC_PATH } });
    expect(up.isError).toBe(true);
    const tools = (await client.listTools()).tools;
    const desc = tools.find((t) => t.name === "upload_media").description;
    expect(desc).toMatch(/not available over HTTP/);
  });

  it("the curl hint names the connection's credential; --cacert only for the LAN local CA", async () => {
    const { call } = recorder();
    const errText = async (opts) => {
      const client = await connect({ call, ...opts });
      const r = await client.callTool({
        name: "propose_post",
        arguments: {
          content: "x",
          variants: [{ accountId: 1, media: [{ type: "image", path: MAC_PATH }] }],
        },
      });
      return text(r);
    };
    const personal = await errText({
      uploadUrl: "https://social.example.com/v1/media/upload",
      credential: "personal",
      selfSignedCa: false,
    });
    expect(personal).toContain('-H "Authorization: Bearer $UNIFIED_SOCIAL_TOKEN"');
    expect(personal).toContain("the same personal token (Bearer usp_...) as this MCP connection");
    expect(personal).not.toContain("--cacert");
    expect(personal).toContain("call upload_media with dataBase64");
    expect(personal).toContain("through this same MCP connection");
    const lanAgent = await errText({
      uploadUrl: "https://my-pc.local:4780/v1/media/upload",
      credential: "agent",
      selfSignedCa: true,
    });
    expect(lanAgent).toContain("--cacert ~/.unified-social/unified-social-local-ca.pem");
    expect(lanAgent).toContain("the same agent key as this MCP connection");
  });

  it("over stdio (same PC) paths are read and uploaded, then replaced by mediaId", async () => {
    const { calls, call } = recorder();
    const reads = [];
    const client = await connect({
      call,
      localFiles: true,
      readFile: async (p) => {
        reads.push(p);
        return Buffer.from([0x89, 0x50, 0x4e, 0x47]);
      },
    });
    const file = "C:\\Users\\alex\\Pictures\\launch-day.png";
    const r = await client.callTool({
      name: "propose_post",
      arguments: {
        content: "Acme skills",
        variants: [
          { accountId: 13, media: [{ type: "image", path: file, altText: "Skills" }] },
          {
            accountId: 14,
            text: "Short X version",
            media: [{ type: "image", path: file, altText: "Skills" }],
          },
        ],
      },
    });
    expect(r.isError).toBeFalsy();
    expect(reads).toEqual([file]); // read once for both accounts
    expect(calls[0].path).toBe("/media/upload?name=launch-day.png");
    expect(calls[0].opts.raw.contentType).toBe("image/png");
    expect(calls[1].path).toBe("/posts");
    expect(calls[1].opts.body.variants).toEqual([
      { accountId: 13, media: [{ type: "image", mediaId: MID, altText: "Skills" }] },
      {
        accountId: 14,
        text: "Short X version",
        media: [{ type: "image", mediaId: MID, altText: "Skills" }],
      },
    ]);
  });

  it("stdio: an unreadable path gives a clear error and drafts nothing", async () => {
    const { calls, call } = recorder();
    const client = await connect({
      call,
      localFiles: true,
      readFile: async () => {
        throw Object.assign(new Error("nope"), { code: "ENOENT" });
      },
    });
    const r = await client.callTool({
      name: "update_draft",
      arguments: {
        id: 7,
        variants: [{ accountId: 14, media: [{ type: "image", path: MAC_PATH }] }],
      },
    });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/Can't read .*launch-day.png.*ENOENT/);
    expect(calls).toEqual([]);
  });

  it("update_draft sends per-account tailored text and mediaId items untouched", async () => {
    const { calls, call } = recorder();
    const client = await connect({ call });
    await client.callTool({
      name: "update_draft",
      arguments: {
        id: 7,
        content: "Long LinkedIn copy",
        variants: [
          { accountId: 13 },
          { accountId: 14, text: "Short X copy", media: [{ type: "image", mediaId: MID }] },
        ],
      },
    });
    expect(calls[0]).toEqual({
      path: "/posts/7",
      opts: {
        method: "PATCH",
        body: {
          content: "Long LinkedIn copy",
          variants: [
            { accountId: 13 },
            { accountId: 14, text: "Short X copy", media: [{ type: "image", mediaId: MID }] },
          ],
        },
      },
    });
  });
});
