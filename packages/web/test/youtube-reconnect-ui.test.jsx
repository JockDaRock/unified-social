// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "../src/App.jsx";
import { demoStore } from "../src/state/demo-store.js";
import { youtubeConnector } from "../../providers/src/youtube/connector.js";

const YT = {
  id: 11,
  platform: "youtube",
  connector: "youtube",
  handle: "acmedevchannel",
  displayName: "Acme Dev",
  status: "needs_reauth",
  lastError: "Google: Token has been expired or revoked.",
  needsReconnect: true,
};
const SETTINGS = {
  demoMode: false,
  timezone: "America/Chicago",
  ownerName: "",
  workspaceName: "",
  missedPosts: { policy: "hold", autoPublishWindowMinutes: 0 },
  spendCaps: { x: { monthlyUsd: 5 } },
};

let state;
let calls;
let assign;
function routes(path, method) {
  if (path === "/workspaces") return [{ id: 1, name: "Default", color: "#7c5cff" }];
  if (path === "/settings") return SETTINGS;
  if (path === "/accounts") return state.accounts;
  if (path === "/setup/status")
    return {
      firstRun: false,
      platforms: [{ id: "youtube", name: "YouTube", implemented: true, appConfigured: true }],
      ai: { enabled: false },
    };
  if (path === "/ai/status") return { enabled: false };
  if (path === "/health") return { status: "ok", via: "local" };
  if (path === "/setup/platforms/youtube")
    return {
      id: "youtube",
      name: "YouTube",
      implemented: true,
      appFields: youtubeConnector.appFields,
      app: {
        configured: true,
        clientId: "cid",
        extra: {},
        hasSecret: true,
        redirectUri: "http://127.0.0.1:4777/oauth/youtube/callback",
      },
      accounts: state.accounts,
      guide: { title: "YouTube", summary: "s", steps: [], docs: [], prerequisites: [] },
    };
  if (path === "/posts" || path.startsWith("/inbox") || path.startsWith("/campaigns")) return [];
  if (path.startsWith("/analytics/overview"))
    return {
      dates: [],
      kpis: {
        followers: {},
        views: {},
        impressions: {},
        posts: {},
        mentions: {},
        engagementRate: {},
      },
      series: { combined: { views: [] }, perAccount: [] },
      accounts: [],
    };
  if (path === "/me") return { role: "owner", capabilities: ["accounts.manage"] };
  if (method === "POST" && path === "/oauth/youtube/reconnect")
    return {
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth?reconnect=1",
      redirectUri: "http://127.0.0.1:4777/oauth/youtube/callback",
      expiresInSec: 600,
    };
  return {};
}

beforeEach(() => {
  state = { accounts: [YT] };
  calls = [];
  localStorage.clear();
  sessionStorage.setItem("unified-social.token", "test-token");
  demoStore.reset();
  assign = vi.fn();
  vi.stubGlobal("location", { ...window.location, hash: "", assign });
  globalThis.fetch = vi.fn(async (url, opts = {}) => {
    const path = String(url).replace(/^\/v1/, "");
    const method = opts.method ?? "GET";
    calls.push({ path, method, body: opts.body });
    return new Response(JSON.stringify(routes(path, method)), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = "";
});
const renderAt = async (hash) => {
  window.location.hash = hash;
  render(<App />);
  await screen.findByTestId("topbar");
};

describe("YouTube reconnect UI", () => {
  it("shows a Reconnect button that starts OAuth tied to the account", async () => {
    await renderAt("#/setup/youtube");
    const btn = await screen.findByTestId("reconnect-account");
    expect(btn.textContent).toMatch(/Reconnect/);
    expect(btn.className).toMatch(/pri/);
    fireEvent.click(btn);
    await waitFor(() =>
      expect(calls.some((c) => c.path === "/oauth/youtube/reconnect" && c.method === "POST")).toBe(
        true,
      ),
    );
    const body = JSON.parse(calls.find((c) => c.path === "/oauth/youtube/reconnect").body);
    expect(body).toEqual({ accountId: 11 });
    expect(assign).toHaveBeenCalledWith("https://accounts.google.com/o/oauth2/v2/auth?reconnect=1");
  });

  it("shows a success notice after the callback and links to Setup from the banner and sidebar", async () => {
    await renderAt("#/setup/youtube?reconnected=11");
    expect((await screen.findByTestId("reconnect-success")).textContent).toMatch(/reconnected/i);
    cleanup();
    await renderAt("#/inbox");
    const banner = await screen.findByTestId("needs-reconnect-banner");
    expect(banner.textContent).toMatch(/acmedevchannel/);
    expect(screen.getByTestId("needs-reconnect-banner-link").getAttribute("href")).toBe(
      "#/setup/youtube",
    );
    const side = document.querySelector(".acct a");
    expect(side.getAttribute("href")).toBe("#/setup/youtube");
  });
});
