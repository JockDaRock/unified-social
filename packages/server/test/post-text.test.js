import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { handleStreamableHttp } from "@unified-social/mcp";
import { openContext } from "@unified-social/core";
import { missingText, storedContent } from "@unified-social/core/post-text";
import { startServer } from "../src/index.js";
import { bearer } from "../../../test-support/users.js";

let ctx, app, port, ids;
const clients = [];
function seed(platform, handle) {
  const appRow = app.svc.apps.row(platform === "x" ? "x" : "facebook");
  return Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, developer_app_id, meta, status, workspace_id) VALUES (?,?,?,?,?,?,'{}','connected',1)",
      )
      .run(platform, `ext-${handle}`, handle, handle, ctx.vault.put("TOKEN"), appRow.id)
      .lastInsertRowid,
  );
}
beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-posttext-")) });
  app = await startServer({ ctx, port: 0, mcpHttp: handleStreamableHttp });
  port = app.server.address().port;
  app.svc.apps.putApp("meta", { clientId: "1234567", clientSecret: "test-meta-app-secret" });
  app.svc.apps.putApp("x", { clientId: "Q2xpZW50SUQxMjM0NTY", extra: { clientType: "public" } });
  ids = {
    x: seed("x", "AcmeDev"),
    ig: seed("instagram", "acmedev_ig"),
    fb: seed("facebook", "AcmeDev"),
  };
});
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  await app.close();
  ctx.db.close();
});
const api = (method, url, payload, token = ctx.config.apiToken) =>
  app.inject({ method, url, headers: { host: `127.0.0.1:${port}`, ...bearer(token) }, payload });
async function mcp(token) {
  const c = new Client({ name: "t", version: "1" });
  await c.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/v1/mcp`), {
      requestInit: { headers: bearer(token) },
    }),
  );
  clients.push(c);
  return c;
}
const count = () => ctx.db.prepare("SELECT COUNT(*) FROM posts").pluck().get();

describe("post text rule (shared)", () => {
  it("main text optional only when every target has its own text", () => {
    expect(missingText("", [{ platform: "x", text: "hi" }])).toEqual([]);
    expect(missingText("main", [{ platform: "x" }])).toEqual([]);
    expect(missingText(" ", [{ platform: "x", text: "hi" }, { platform: "instagram" }])).toEqual([
      "Add text for Instagram (or fill in the text for all platforms).",
    ]);
    expect(missingText(undefined, [])).toEqual(["Write the post text."]);
    expect(storedContent("", [{ text: "" }, { text: "first" }])).toBe("first");
  });
});

describe("REST: tailored-only posts are valid; missing text is named", () => {
  it("X-only post with text only on the X variant saves; main text stored from it", async () => {
    const r = await api("POST", "/v1/posts", {
      content: " ",
      variants: [{ accountId: ids.x, text: "some text here" }],
    });
    expect(r.statusCode).toBe(201);
    expect(r.json().content).toBe("some text here");
    expect(r.json().variants[0].text).toBe("some text here");
    // content can also be left out entirely
    const r2 = await api("POST", "/v1/posts", {
      variants: [
        { accountId: ids.x, text: "x words" },
        { accountId: ids.fb, text: "fb words" },
      ],
    });
    expect(r2.statusCode).toBe(201);
    expect(r2.json().variants.map((v) => v.text)).toEqual(["x words", "fb words"]);
  });

  it("a platform left without text is a 400 naming it; nothing is created", async () => {
    const before = count();
    const r = await api("POST", "/v1/posts", {
      content: "",
      variants: [{ accountId: ids.x, text: "x words" }, { accountId: ids.ig }],
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toBe(
      "Add text for Instagram (or fill in the text for all platforms).",
    );
    expect((await api("POST", "/v1/posts", { content: "" })).json().message).toBe(
      "Write the post text.",
    );
    expect(count()).toBe(before);
  });

  it("PATCH: emptying the main text works when variants keep their own text, else 400", async () => {
    const p = (
      await api("POST", "/v1/posts", {
        content: "shared",
        variants: [{ accountId: ids.x }, { accountId: ids.fb, text: "fb only" }],
      })
    ).json();
    const bad = await api("PATCH", `/v1/posts/${p.id}`, {
      content: "",
      variants: [{ accountId: ids.x }, { accountId: ids.fb, text: "fb only" }],
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().message).toBe("Add text for X (or fill in the text for all platforms).");
    expect((await api("GET", `/v1/posts/${p.id}`)).json().content).toBe("shared");
    const ok = await api("PATCH", `/v1/posts/${p.id}`, {
      content: "",
      variants: [
        { accountId: ids.x, text: "x only" },
        { accountId: ids.fb, text: "fb only" },
      ],
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().content).toBe("x only");
  });

  it("per-platform rules are unchanged: an explicit empty X text with a main text still flags X", async () => {
    const r = await api("POST", "/v1/posts", {
      content: "shared",
      variants: [{ accountId: ids.x, text: "" }],
    });
    expect(r.statusCode).toBe(201);
    expect(r.json().variants[0].validation).toContain("X post needs text or media.");
  });
});

describe("MCP propose_post with only per-account text", () => {
  it("works without content; a missing platform text is reported by name", async () => {
    const c = await mcp(ctx.config.agentToken);
    const ok = await c.callTool({
      name: "propose_post",
      arguments: { variants: [{ accountId: ids.x, text: "only for X" }] },
    });
    expect(ok.isError).toBeFalsy();
    const post = JSON.parse(ok.content[0].text);
    expect(post.content).toBe("only for X");
    expect(post.variants[0].text).toBe("only for X");
    const bad = await c.callTool({
      name: "propose_post",
      arguments: {
        content: "",
        variants: [{ accountId: ids.x, text: "x" }, { accountId: ids.ig }],
      },
    });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toMatch(
      /Add text for Instagram \(or fill in the text for all platforms\)\./,
    );
  });
});
