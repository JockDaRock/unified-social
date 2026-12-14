// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "../src/App.jsx";
import { clientConfigs } from "../src/lib/client-configs.js";
import { demoStore } from "../src/state/demo-store.js";

const NET = {
  enabled: true,
  source: "setting",
  saved: { enabled: true, port: 4780, plainHttp: false },
  port: 4780,
  scheme: "https",
  plainHttp: false,
  status: "listening",
  error: null,
  urls: ["https://192.168.1.40:4780", "https://my-pc.local:4780"],
  mcpUrls: ["https://192.168.1.40:4780/v1/mcp", "https://my-pc.local:4780/v1/mcp"],
  localMcpUrl: "http://127.0.0.1:4777/v1/mcp",
  cert: {
    caFingerprint: "AA:BB:CC",
    serverFingerprint: "DD",
    notAfter: "2027-11-30T00:00:00.000Z",
    dns: ["my-pc", "my-pc.local", "localhost"],
    ips: ["192.168.1.40", "127.0.0.1"],
  },
  firewallNote: "Windows: allow Node.js on Private networks only.",
  warnings: [],
  via: "local",
};
let calls;
let health;
let net;
function routes(path, method) {
  if (path === "/health") return { status: "ok", via: health };
  if (path === "/pairing/claim")
    return method === "POST" ? { token: "usd_test_device_token", device: { id: 3 } } : {};
  if (path === "/network/pairing-codes")
    return { code: "ABCD-EFGH", expiresAt: new Date(Date.now() + 600_000).toISOString() };
  if (method === "DELETE") return { id: 2, revokedAt: "now" };
  if (method === "PUT" && path === "/network") return net;
  if (path === "/network") return net;
  if (path === "/network/devices")
    return [
      {
        id: 2,
        name: "Alex's Mac",
        createdAt: "2026-10-29T12:00:00Z",
        lastSeenAt: null,
        lastIp: "192.168.1.50",
        revokedAt: null,
      },
    ];
  if (path === "/network/agent-keys")
    return [{ workspaceId: 1, workspaceName: "Default", key: "agentkey-secret-1" }];
  if (path === "/workspaces")
    return [{ id: 1, name: "Default", color: "#7c5cff", accounts: 0, posts: 0 }];
  if (path === "/settings")
    return {
      demoMode: false,
      timezone: "America/Chicago",
      missedPosts: { policy: "hold" },
      spendCaps: { x: { monthlyUsd: 5 } },
    };
  if (path === "/setup/status") return { firstRun: false, platforms: [], ai: { enabled: false } };
  if (path === "/ai/status") return { enabled: false };
  if (path === "/accounts" || path === "/posts") return [];
  return {};
}

beforeEach(() => {
  calls = [];
  health = "local";
  net = NET;
  localStorage.clear();
  sessionStorage.clear();
  demoStore.reset();
  globalThis.fetch = vi.fn(async (url, opts = {}) => {
    const path = String(url).replace(/^\/v1/, "");
    const method = opts.method ?? "GET";
    calls.push({ path, method, body: opts.body, headers: opts.headers });
    return new Response(JSON.stringify(routes(path, method)), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
});
afterEach(() => {
  cleanup();
  window.location.hash = "";
});

describe("Network access page", () => {
  it("shows URLs, fingerprint, cert download, firewall note, devices and hidden agent keys", async () => {
    sessionStorage.setItem("unified-social.token", "owner");
    window.location.hash = "#/network";
    render(<App />);
    const page = await screen.findByTestId("network");
    expect(within(page).getByTestId("network-status").textContent).toMatch(
      /On · HTTPS · port 4780/,
    );
    expect(within(page).getByTestId("network-urls").textContent).toMatch(/192\.168\.1\.40:4780/);
    expect(within(page).getByTestId("ca-fingerprint").textContent).toBe("AA:BB:CC");
    expect(within(page).getByTestId("cert-download").getAttribute("href")).toBe(
      "/v1/network/cert.pem",
    );
    expect(within(page).getByTestId("firewall-note").textContent).toMatch(/Private networks only/);
    expect(await within(page).findByTestId("device-2")).toBeTruthy();
    // Keys are hidden and configs use placeholders until revealed.
    const keys = await within(page).findByTestId("network-keys");
    expect(keys.textContent).not.toMatch(/agentkey-secret-1/);
    expect(within(page).getByTestId("cfg-claude-code").textContent).toMatch(/<AGENT_KEY>/);
    fireEvent.click(within(keys).getByTestId("agent-key-reveal"));
    expect(within(keys).getByTestId("agent-key-value").textContent).toBe("agentkey-secret-1");
    expect(within(page).getByTestId("cfg-claude-code").textContent).toMatch(
      /Bearer agentkey-secret-1/,
    );
    // Pairing code with a countdown.
    fireEvent.click(within(page).getByTestId("pair-create"));
    expect((await within(page).findByTestId("pair-code-value")).textContent).toBe("ABCD-EFGH");
    // Revoke asks first.
    fireEvent.click(within(page).getByTestId("revoke-2"));
    fireEvent.click(await screen.findByTestId("confirm-ok"));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "DELETE" && c.path === "/network/devices/2")).toBe(
        true,
      ),
    );
  });

  it("turning plain HTTP on warns first", async () => {
    sessionStorage.setItem("unified-social.token", "owner");
    window.location.hash = "#/network";
    render(<App />);
    const page = await screen.findByTestId("network");
    fireEvent.click(within(page).getByText("Plain HTTP"));
    const dlg = await screen.findByTestId("confirm");
    expect(dlg.textContent).toMatch(/unencrypted/);
    fireEvent.click(within(dlg).getByTestId("confirm-ok"));
    await waitFor(() => {
      const put = calls.find((c) => c.method === "PUT" && c.path === "/network");
      expect(JSON.parse(put.body)).toEqual({ plainHttp: true });
    });
  });
});

describe("Pairing from another device", () => {
  it("without a token on the LAN shows the pair screen, then stores the device token", async () => {
    health = "lan";
    const reload = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, reload, hash: "", pathname: "/" },
    });
    render(<App />);
    fireEvent.change(await screen.findByTestId("pair-code"), { target: { value: "abcd-efgh" } });
    fireEvent.click(screen.getByTestId("pair-submit"));
    await waitFor(() =>
      expect(localStorage.getItem("unified-social.device-token")).toBe("usd_test_device_token"),
    );
    const claim = calls.find((c) => c.path === "/pairing/claim");
    expect(JSON.parse(claim.body).code).toBe("abcd-efgh");
    expect(reload).toHaveBeenCalled();
  });

  it("without a token on the PC shows the start-command help instead", async () => {
    render(<App />);
    expect(await screen.findByText(/Open Unified Social from its start command/)).toBeTruthy();
    expect(screen.queryByTestId("pair")).toBeNull();
  });

  it("a paired device sends its device token and Setup explains OAuth stays on the PC", async () => {
    health = "lan";
    localStorage.setItem("unified-social.device-token", "usd_test_device_token");
    window.location.hash = "#/setup";
    render(<App />);
    expect((await screen.findByTestId("setup-remote-note")).textContent).toMatch(
      /only works on the PC/,
    );
    const c = calls.find((x) => x.path === "/workspaces");
    expect(c.headers.authorization).toBe("Bearer usd_test_device_token");
  });
});

describe("client configs", () => {
  it("builds Claude Code, Claude Desktop (mcp-remote) and Cursor configs", () => {
    const c = clientConfigs({
      baseUrl: "https://192.168.1.40:4780",
      workspaceName: "Client B",
      key: "K",
    });
    expect(c.claudeCode).toMatch(
      /claude mcp add --transport http unified-social-client-b https:\/\/192\.168\.1\.40:4780\/v1\/mcp/,
    );
    expect(c.claudeCode).toMatch(/--header "Authorization: Bearer K"/);
    expect(c.claudeCode).toMatch(/NODE_EXTRA_CA_CERTS/);
    const desk = JSON.parse(c.claudeDesktop).mcpServers["unified-social-client-b"];
    expect(desk.args).toEqual([
      "-y",
      "mcp-remote@0.15.2",
      "https://192.168.1.40:4780/v1/mcp",
      "--header",
      "Authorization:${AUTH_HEADER}",
    ]);
    expect(desk.env).toMatchObject({
      AUTH_HEADER: "Bearer K",
      NODE_EXTRA_CA_CERTS: expect.stringMatching(/\.pem$/),
    });
    expect(JSON.parse(c.cursorUrl).mcpServers["unified-social-client-b"]).toEqual({
      url: "https://192.168.1.40:4780/v1/mcp",
      headers: { Authorization: "Bearer K" },
    });
    const h = clientConfigs({ baseUrl: "http://192.168.1.40:4780" });
    expect(JSON.parse(h.claudeDesktop).mcpServers["unified-social-workspace"].args).toContain(
      "--allow-http",
    );
    expect(h.claudeCode).toMatch(/<AGENT_KEY>/);
    expect(h.caDownload).toBeNull();
  });
});
