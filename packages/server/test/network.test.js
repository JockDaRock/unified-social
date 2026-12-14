import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { handleStreamableHttp } from "@unified-social/mcp";
import { openContext } from "@unified-social/core";
import { buildServer, createServices, startServer } from "../src/index.js";
import {
  createAuthLimiter,
  isPrivateAddress,
  lanAddresses,
  lanHostCheck,
  lanHostnames,
} from "../src/security.js";
import { fingerprintOf, lanTls } from "../src/local-tls.js";

const LAN_IP = "192.168.1.40";
const PEER = "192.168.1.50";
const NAMES = {
  dns: ["my-pc", "my-pc.local", "localhost"],
  ips: [LAN_IP, "127.0.0.1", "::1"],
  lanIps: [LAN_IP],
  hostnames: ["my-pc", "my-pc.local"],
};

describe("network helpers", () => {
  it("isPrivateAddress accepts private, link-local and loopback only", () => {
    for (const ip of [
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.0.7",
      "169.254.10.1",
      "127.0.0.1",
      "::1",
      "fd12:3456::1",
      "fe80::1%eth0",
      "::ffff:192.168.1.5",
    ])
      expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of [
      "8.8.8.8",
      "172.32.0.1",
      "100.64.0.1",
      "192.169.0.1",
      "2001:4860::8888",
      "::ffff:8.8.8.8",
      "",
      undefined,
      "999.1.1.1",
      "localhost",
    ])
      expect(isPrivateAddress(ip), String(ip)).toBe(false);
  });

  it("lanAddresses keeps non-internal private IPv4; lanHostnames adds .local", () => {
    expect(
      lanAddresses({
        lo: [{ address: "127.0.0.1", family: "IPv4", internal: true }],
        eth0: [
          { address: "192.168.1.40", family: "IPv4", internal: false },
          { address: "fe80::1", family: "IPv6", internal: false },
        ],
        wifi: [
          { address: "169.254.3.3", family: 4, internal: false },
          { address: "8.8.8.8", family: "IPv4", internal: false },
          { address: "10.0.0.9", family: 4, internal: false },
        ],
      }),
    ).toEqual(["192.168.1.40", "10.0.0.9"]);
    expect(lanHostnames("my-pc")).toEqual(["my-pc", "my-pc.local"]);
    expect(lanHostnames("bad host!")).toEqual([]);
  });

  it("lanHostCheck allows loopback + the PC's names, and same-scheme origins", () => {
    const c = lanHostCheck({ names: () => ["my-pc.local", LAN_IP], scheme: () => "https" });
    expect(c.host(`${LAN_IP}:4780`)).toBe(true);
    expect(c.host("my-pc.local:4780")).toBe(true);
    expect(c.host("127.0.0.1:4780")).toBe(true);
    expect(c.host("evil.example:4780")).toBe(false);
    expect(c.host("192.168.1.21:4780")).toBe(false);
    expect(c.origin(undefined)).toBe(true);
    expect(c.origin(`https://${LAN_IP}:4780`)).toBe(true);
    expect(c.origin(`http://${LAN_IP}:4780`)).toBe(false);
    expect(c.origin("https://evil.example")).toBe(false);
  });

  it("the auth limiter locks an address out after max failures, then lets it retry", () => {
    let t = 0;
    const l = createAuthLimiter({ max: 3, windowMs: 1000, lockMs: 5000, now: () => t });
    l.fail("a");
    l.fail("a");
    expect(l.retryAfter("a")).toBe(0);
    l.fail("a");
    expect(l.retryAfter("a")).toBe(5);
    expect(l.retryAfter("b")).toBe(0);
    expect(l.locked()).toEqual(["a"]);
    t = 5001;
    expect(l.retryAfter("a")).toBe(0);
    // Failures outside the window start a new count.
    l.fail("c");
    t = 7000;
    l.fail("c");
    l.fail("c");
    expect(l.retryAfter("c")).toBe(0);
  });
});

/** Minimal in-memory vault (the real one is tested in core). */
const memVault = () => {
  const m = new Map();
  return {
    get: (id) => m.get(id) ?? null,
    put: (v, id) => (m.set(id, v), id),
    delete: (id) => m.delete(id),
  };
};

describe("LAN certificate", () => {
  it("issues a server cert from a local CA with SANs for the LAN IPs and hostnames", () => {
    const vault = memVault();
    const t = lanTls(vault, { dns: NAMES.dns, ips: NAMES.ips });
    const leaf = new crypto.X509Certificate(t.leaf);
    const ca = new crypto.X509Certificate(t.ca);
    expect(leaf.subjectAltName).toContain("DNS:my-pc.local");
    expect(leaf.subjectAltName).toContain("DNS:my-pc");
    expect(leaf.subjectAltName).toContain("DNS:localhost");
    expect(leaf.subjectAltName).toContain(`IP Address:${LAN_IP}`);
    expect(leaf.subjectAltName).toContain("IP Address:127.0.0.1");
    expect(leaf.checkIssued(ca)).toBe(true);
    expect(leaf.verify(ca.publicKey)).toBe(true);
    expect(ca.ca).toBe(true);
    expect(leaf.ca).toBe(false);
    expect(t.cert).toContain(t.leaf.trim());
    expect(t.cert).toContain(t.ca.trim());
    // Server certs stay under Apple's 398-day limit.
    expect(new Date(leaf.validTo) - new Date(leaf.validFrom)).toBeLessThanOrEqual(398 * 86400_000);
    // Same names -> same cert; a new IP -> a new server cert from the same CA.
    expect(lanTls(vault, { dns: NAMES.dns, ips: NAMES.ips }).leaf).toBe(t.leaf);
    const moved = lanTls(vault, { dns: NAMES.dns, ips: ["192.168.1.77", "127.0.0.1"] });
    expect(moved.leaf).not.toBe(t.leaf);
    expect(fingerprintOf(moved.ca)).toBe(fingerprintOf(t.ca));
    expect(new crypto.X509Certificate(moved.leaf).subjectAltName).toContain(
      "IP Address:192.168.1.77",
    );
  });
});

let ctx, svc, local, lan, dataDir, owner, t;
const injectLan = (method, url, { headers = {}, payload, ip = PEER } = {}) =>
  lan.inject({
    method,
    url,
    payload,
    remoteAddress: ip,
    headers: { host: `${LAN_IP}:4780`, ...headers },
  });
const injectLocal = (method, url, payload) =>
  local.inject({ method, url, payload, headers: owner });
const bearer = (tok) => ({ authorization: `Bearer ${tok}` });

async function pair(name = "Mac") {
  const { code } = (await injectLocal("POST", "/v1/network/pairing-codes")).json();
  const r = await injectLan("POST", "/v1/pairing/claim", { payload: { code, name } });
  expect(r.statusCode).toBe(200);
  return r.json();
}

describe("LAN listener (network mode)", () => {
  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "us-lan-"));
    ctx = openContext({ dataDir });
    t = new Date("2026-10-29T12:00:00Z");
    svc = createServices({ ctx, port: 4777, now: () => t });
    svc.network.names = () => NAMES;
    local = await buildServer({ ctx, services: svc, mcpHttp: handleStreamableHttp });
    lan = await buildServer({
      ctx,
      services: svc,
      lanListener: true,
      mcpHttp: handleStreamableHttp,
    });
    owner = { host: "127.0.0.1:4777", ...bearer(ctx.config.apiToken) };
  });
  afterEach(async () => {
    await lan.close();
    await local.close();
    ctx.db.close();
  });

  it("refuses public and CGNAT source addresses and foreign Host headers", async () => {
    expect((await injectLan("GET", "/v1/health", { ip: "8.8.8.8" })).json().error).toBe(
      "forbidden_network",
    );
    expect((await injectLan("GET", "/v1/health", { ip: "100.64.1.1" })).statusCode).toBe(403);
    const ok = await injectLan("GET", "/v1/health");
    expect(ok.statusCode).toBe(200);
    expect(ok.json().via).toBe("lan");
    expect(
      (await injectLan("GET", "/v1/health", { headers: { host: "my-pc.local:4780" } })).statusCode,
    ).toBe(200);
    const evil = await injectLan("GET", "/v1/health", { headers: { host: "evil.example" } });
    expect(evil.json().error).toBe("forbidden_host");
    const origin = await injectLan("GET", "/v1/health", {
      headers: { origin: "https://evil.example" },
    });
    expect(origin.json().error).toBe("forbidden_origin");
    // The loopback app keeps its loopback-only Host check.
    const r = await local.inject({
      method: "GET",
      url: "/v1/health",
      headers: { host: `${LAN_IP}:4777` },
    });
    expect(r.json().error).toBe("forbidden_host");
    expect((await injectLocal("GET", "/v1/health")).json().via).toBe("local");
  });

  it("does not accept the owner token over the network", async () => {
    const r = await injectLan("GET", "/v1/accounts", { headers: bearer(ctx.config.apiToken) });
    expect(r.statusCode).toBe(401);
    expect(r.json().message).toMatch(/Pair this device/);
    expect((await injectLocal("GET", "/v1/accounts")).statusCode).toBe(200);
  });

  it("pairs a device with a one-time code; the device token works until revoked", async () => {
    const { token, device } = await pair("Alex's Mac");
    expect(token).toMatch(/^usd_/);
    expect(device).toMatchObject({ name: "Alex's Mac", lastIp: PEER, revokedAt: null });
    // Only a hash is stored.
    const row = ctx.db.prepare("SELECT token_hash FROM paired_devices").get();
    expect(row.token_hash).not.toContain(token);
    expect(row.token_hash).toBe(crypto.createHash("sha256").update(token).digest("hex"));
    const who = (await injectLan("GET", "/v1/whoami", { headers: bearer(token) })).json();
    expect(who).toMatchObject({ role: "owner", actor: `device:${device.id}`, remote: true });
    expect((await injectLan("GET", "/v1/posts", { headers: bearer(token) })).statusCode).toBe(200);
    // Devices list (from the PC) and the device's own view of it.
    const list = (await injectLocal("GET", "/v1/network/devices")).json();
    expect(list).toHaveLength(1);
    expect(
      (await injectLan("GET", "/v1/network/devices", { headers: bearer(token) })).json()[0].current,
    ).toBe(true);
    // Revoke from the PC: the token stops working at once.
    expect(
      (await injectLocal("DELETE", `/v1/network/devices/${device.id}`)).json().revokedAt,
    ).toBeTruthy();
    expect((await injectLan("GET", "/v1/posts", { headers: bearer(token) })).statusCode).toBe(401);
    const audit = ctx.db
      .prepare("SELECT action FROM audit_events WHERE action LIKE 'network.%' ORDER BY id")
      .pluck()
      .all();
    expect(audit).toEqual(["network.pairing_code", "network.device_pair", "network.device_revoke"]);
  });

  it("pairing codes work once, expire after 10 minutes, and a new code replaces the old", async () => {
    const a = (await injectLocal("POST", "/v1/network/pairing-codes")).json();
    expect(a.code).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    const b = (await injectLocal("POST", "/v1/network/pairing-codes")).json();
    expect(
      (await injectLan("POST", "/v1/pairing/claim", { payload: { code: a.code } })).statusCode,
    ).toBe(400);
    // Lower case and no dash are accepted.
    const ok = await injectLan("POST", "/v1/pairing/claim", {
      payload: { code: b.code.replace("-", "").toLowerCase() },
    });
    expect(ok.statusCode).toBe(200);
    expect(
      (await injectLan("POST", "/v1/pairing/claim", { payload: { code: b.code } })).statusCode,
    ).toBe(400);
    const c = (await injectLocal("POST", "/v1/network/pairing-codes")).json();
    t = new Date(t.getTime() + 10 * 60_000 + 1);
    expect(
      (await injectLan("POST", "/v1/pairing/claim", { payload: { code: c.code } })).statusCode,
    ).toBe(400);
  });

  it("keeps OAuth, network settings, pairing codes and other devices on the PC", async () => {
    const { token } = await pair();
    const { device: other } = await pair("iPad");
    const h = { headers: bearer(token) };
    for (const [m, u, p] of [
      ["POST", "/v1/oauth/x/start"],
      ["GET", "/v1/oauth/redirect-url"],
      ["GET", "/v1/oauth/x/callback?code=1&state=2"],
      ["PUT", "/v1/network", { enabled: false }],
      ["POST", "/v1/network/pairing-codes"],
      ["DELETE", `/v1/network/devices/${other.id}`],
    ]) {
      const r = await injectLan(m, u, { ...h, payload: p });
      expect(r.statusCode, `${m} ${u}`).toBe(403);
      expect(r.json().error).toBe("pc_only");
    }
    // A device may read status and agent keys (to set up MCP clients on it).
    expect((await injectLan("GET", "/v1/network", h)).json().via).toBe("lan");
    const keys = (await injectLan("GET", "/v1/network/agent-keys", h)).json();
    expect(keys).toEqual([
      { workspaceId: 1, workspaceName: "Default", key: ctx.config.agentToken },
    ]);
    // Agent keys are not owners: they cannot read other keys.
    expect(
      (
        await injectLan("GET", "/v1/network/agent-keys", { headers: bearer(ctx.config.agentToken) })
      ).json().error,
    ).toBe("owner_only");
  });

  it("locks out an address after repeated failed auth (429 + Retry-After)", async () => {
    for (let i = 0; i < 20; i++)
      await injectLan("POST", "/v1/pairing/claim", { payload: { code: "AAAA-AAAA" } });
    const r = await injectLan("GET", "/v1/health");
    expect(r.statusCode).toBe(429);
    expect(Number(r.headers["retry-after"])).toBeGreaterThan(0);
    // Other devices and the PC are not affected.
    expect((await injectLan("GET", "/v1/health", { ip: "192.168.1.51" })).statusCode).toBe(200);
    expect((await injectLocal("GET", "/v1/health")).statusCode).toBe(200);
    // Bad bearer tokens count too.
    for (let i = 0; i < 20; i++)
      await injectLan("GET", "/v1/posts", { ip: "10.0.0.5", headers: bearer("usd_nope") });
    expect((await injectLan("GET", "/v1/health", { ip: "10.0.0.5" })).statusCode).toBe(429);
  });

  it("network settings: PUT validates the port and saves to config", async () => {
    expect(
      (
        await local.inject({
          method: "PUT",
          url: "/v1/network",
          headers: owner,
          payload: { port: 80 },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await local.inject({
          method: "PUT",
          url: "/v1/network",
          headers: owner,
          payload: { port: 4777 },
        })
      ).statusCode,
    ).toBe(400);
    const r = await local.inject({
      method: "PUT",
      url: "/v1/network",
      headers: owner,
      payload: { port: 4790, plainHttp: true },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ enabled: false, port: 4790, scheme: "http", plainHttp: true });
    expect(r.json().warnings.join(" ")).toMatch(/unencrypted/);
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, "config.json"), "utf8"));
    expect(saved.network).toEqual({ enabled: false, port: 4790, plainHttp: true });
  });

  it("serves the CA certificate publicly and /.well-known as JSON 404", async () => {
    const r = await injectLan("GET", "/v1/network/cert.pem");
    expect(r.statusCode).toBe(200);
    expect(r.body).toMatch(/^-----BEGIN CERTIFICATE-----/);
    expect(r.body).not.toMatch(/PRIVATE KEY/);
    expect(r.headers["content-disposition"]).toMatch(/unified-social-local-ca\.pem/);
    const wk = await injectLan("GET", "/.well-known/oauth-protected-resource");
    expect(wk.statusCode).toBe(404);
    expect(wk.json().error).toBe("not_found");
  });

  it("/mcp: agent key required; owner and device tokens refused; POST only", async () => {
    const init = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "t", version: "1" },
      },
    };
    const accept = {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    };
    const none = await injectLan("POST", "/v1/mcp", { headers: accept, payload: init });
    expect(none.statusCode).toBe(401);
    expect(none.json().error.message).toMatch(/agent key/);
    const own = await injectLan("POST", "/v1/mcp", {
      headers: { ...accept, ...bearer(ctx.config.apiToken) },
      payload: init,
    });
    expect(own.statusCode).toBe(403);
    const { token } = await pair();
    expect(
      (
        await injectLan("POST", "/v1/mcp", {
          headers: { ...accept, ...bearer(token) },
          payload: init,
        })
      ).statusCode,
    ).toBe(403);
    expect((await injectLan("GET", "/v1/mcp")).statusCode).toBe(405);
    const ok = await injectLan("POST", "/v1/mcp", {
      headers: { ...accept, ...bearer(ctx.config.agentToken) },
      payload: init,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().result.serverInfo.name).toBeTruthy();
  });
});

describe("network mode end to end (real listeners)", () => {
  let app, client;
  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "us-lan-e2e-"));
    ctx = openContext({ dataDir });
  });
  afterEach(async () => {
    await client?.close().catch(() => {});
    client = null;
    await app?.close();
    ctx.db.close();
  });

  it("HTTPS listener: trusted with the CA, refused without it", async () => {
    app = await startServer({ ctx, port: 0, lan: { enabled: true, port: 0 } });
    const s = app.svc.network.status();
    expect(s).toMatchObject({
      status: "listening",
      scheme: "https",
      enabled: true,
      source: "flag",
    });
    const ca = app.svc.network.tls().ca;
    const get = (opts) =>
      new Promise((resolve, reject) => {
        https
          .get(
            { host: "127.0.0.1", port: s.port, path: "/v1/health", agent: false, ...opts },
            (res) => {
              let b = "";
              res.on("data", (d) => (b += d));
              res.on("end", () => resolve(JSON.parse(b)));
            },
          )
          .on("error", reject);
      });
    expect((await get({ ca })).via).toBe("lan");
    await expect(get({})).rejects.toThrow(/self[- ]signed/i);
    // Turning it off from the UI stops the listener.
    const off = await app.inject({
      method: "PUT",
      url: "/v1/network",
      headers: { host: "127.0.0.1", ...bearer(ctx.config.apiToken) },
      payload: { enabled: false },
    });
    expect(off.json()).toMatchObject({ enabled: false, status: "off", source: "setting" });
    await expect(get({ ca })).rejects.toThrow(/ECONNREFUSED/);
  });

  it("MCP SDK client over the LAN listener: same tools and agent guardrails as stdio", async () => {
    app = await startServer({
      ctx,
      port: 0,
      lan: { enabled: true, port: 0, plainHttp: true },
      mcpHttp: handleStreamableHttp,
    });
    const { port } = app.svc.network.status();
    const second = (
      await app.inject({
        method: "POST",
        url: "/v1/workspaces",
        headers: { host: "127.0.0.1", ...bearer(ctx.config.apiToken) },
        payload: { name: "Client B" },
      })
    ).json();
    client = new Client({ name: "test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/v1/mcp`), {
        requestInit: { headers: bearer(ctx.config.agentToken) },
      }),
    );
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(38);
    const ws = await client.callTool({ name: "list_workspaces", arguments: {} });
    const listed = JSON.parse(ws.content[0].text);
    expect(listed.map((w) => w.name)).toEqual(["Default"]);
    // The key is fixed to its workspace.
    const other = await client.callTool({
      name: "list_posts",
      arguments: { workspace: second.id },
    });
    expect(other.isError).toBe(true);
    // Drafting works and is audited as the agent.
    const draft = await client.callTool({
      name: "create_post_draft",
      arguments: { content: "Hello from HTTP MCP" },
    });
    expect(draft.isError).toBeFalsy();
    const post = JSON.parse(draft.content[0].text);
    expect(post.status).toBe("draft");
    const actors = ctx.db
      .prepare("SELECT DISTINCT actor FROM audit_events WHERE actor LIKE 'agent:%'")
      .pluck()
      .all();
    expect(actors).toContain("agent:mcp");
  });
});
