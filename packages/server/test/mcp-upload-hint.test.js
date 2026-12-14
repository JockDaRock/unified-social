import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { handleStreamableHttp } from "@unified-social/mcp";
import { openContext } from "@unified-social/core";
import { buildServer, createServices } from "../src/index.js";
import { makeUser, bearer } from "../../../test-support/users.js";

const PUB = "https://social.example.com/v1/unified-social";
let ctx, svc, inet, lan;
beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-mcphint-")) });
  ctx.config.internet = { enabled: true, publicUrl: PUB, trustedProxies: ["127.0.0.1"] };
  svc = createServices({ ctx, port: 4777 });
  svc.network.names = () => ({ dns: ["my-pc.local"], ips: ["192.168.1.40"] });
  inet = await buildServer({
    ctx,
    services: svc,
    internet: ctx.config.internet,
    mcpHttp: handleStreamableHttp,
  });
  lan = await buildServer({
    ctx,
    services: svc,
    lanListener: true,
    https: null,
    mcpHttp: handleStreamableHttp,
  });
});
afterEach(async () => {
  await inet.close();
  await lan.close();
  ctx.db.close();
});

const viaTunnel = {
  host: "social.example.com",
  "x-forwarded-proto": "https",
  "cf-connecting-ip": "198.51.100.7",
};
const rpc = (method, params = {}) => ({ jsonrpc: "2.0", id: 1, method, params });
const accept = {
  accept: "application/json, text/event-stream",
  "content-type": "application/json",
};
const pub = (method, url, headers = {}, payload) =>
  inet.inject({
    method,
    url,
    headers: { ...viaTunnel, ...headers },
    payload,
    remoteAddress: "127.0.0.1",
  });
async function uploadDescription(app, headers) {
  const r = await app.inject({
    method: "POST",
    url: "/v1/mcp",
    headers: { ...accept, ...headers },
    payload: rpc("tools/list"),
    remoteAddress: headers.remoteAddress ?? "127.0.0.1",
  });
  expect(r.statusCode).toBe(200);
  return r.json().result.tools.find((t) => t.name === "upload_media").description;
}

describe("MCP upload hint names the caller's credential", () => {
  it("internet + personal token: personal token, no --cacert, both upload options", async () => {
    const u = await makeUser(svc, "alex2", { 1: "editor" });
    const d = await uploadDescription(inet, { ...viaTunnel, ...bearer(u.token) });
    expect(d).toContain(
      `curl -sS -H "Authorization: Bearer $UNIFIED_SOCIAL_TOKEN" -H "X-Unified-Social-Workspace: <id>" -H "Content-Type: image/png" --data-binary @FILE "${PUB}/media/upload?name=FILE"`,
    );
    expect(d).toContain("replace <id> with the workspace id from list_workspaces");
    expect(d).toContain("the same personal token (Bearer usp_...) as this MCP connection");
    expect(d).not.toContain("--cacert");
    expect(d).not.toContain("AGENT_KEY");
    expect(d).not.toContain(u.token); // never echoes the secret
    expect(d).toContain("call upload_media with dataBase64");
    expect(d).toContain("start_media_upload / append_media_upload / finish_media_upload");
    expect(d).toContain("public https url");
  });

  it("LAN + agent key: agent key wording (http LAN: no --cacert)", async () => {
    const d = await uploadDescription(lan, {
      host: "192.168.1.40:4780",
      remoteAddress: "192.168.1.50",
      ...bearer(ctx.config.agentToken),
    });
    expect(d).toContain('-H "Authorization: Bearer $UNIFIED_SOCIAL_AGENT_KEY"');
    expect(d).toContain("the same agent key as this MCP connection");
    expect(d).not.toContain("--cacert");
    expect(d).not.toContain("X-Unified-Social-Workspace"); // agent keys are fixed to one workspace
  });
});

describe("agent keys over the internet (allowAgentKeys off): same refusal, clearer message", () => {
  it("/v1 answers 401 agent_keys_disabled; public routes still answer; /mcp explains too", async () => {
    const r = await pub("GET", "/v1/posts", bearer(ctx.config.agentToken));
    expect(r.statusCode).toBe(401);
    expect(r.json().error).toBe("agent_keys_disabled");
    expect(r.json().message).toContain("personal token");
    expect((await pub("GET", "/v1/health", bearer(ctx.config.agentToken))).statusCode).toBe(200);
    const m = await pub(
      "POST",
      "/v1/mcp",
      { ...accept, ...bearer(ctx.config.agentToken) },
      rpc("tools/list"),
    );
    expect(m.statusCode).toBe(401);
    expect(m.json().error.message).toContain("personal token");
    // With allowAgentKeys on, agent keys work as before.
    ctx.config.internet.allowAgentKeys = true;
    expect((await pub("GET", "/v1/posts", bearer(ctx.config.agentToken))).statusCode).toBe(200);
  });
});
