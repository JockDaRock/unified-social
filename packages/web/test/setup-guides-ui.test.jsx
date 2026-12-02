// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import App from "../src/App.jsx";
import { asList } from "../src/pages/Setup.jsx";
import { demoStore } from "../src/state/demo-store.js";
import { youtubeConnector } from "../../providers/src/youtube/connector.js";
import { tiktokConnector } from "../../providers/src/tiktok/connector.js";
import { youtubeGuide } from "../../providers/src/youtube/guide.js";
import { tiktokGuide } from "../../providers/src/tiktok/guide.js";

const SETTINGS = {
  demoMode: false,
  timezone: "America/Chicago",
  ownerName: "",
  workspaceName: "",
  missedPosts: { policy: "hold", autoPublishWindowMinutes: 0 },
  spendCaps: { x: { monthlyUsd: 5 } },
};

function platformView(connector, guide = connector.guide) {
  return {
    id: connector.id,
    name: connector.name,
    implemented: true,
    scopes: connector.scopes,
    supportsPastedToken: false,
    supportsPastedRedirect: Boolean(connector.supportsPastedRedirect),
    appFields: connector.appFields,
    app: {
      configured: false,
      clientId: "",
      extra: {},
      hasSecret: false,
      redirectUri: `http://127.0.0.1:4777${connector.redirect.path}`,
    },
    accounts: [],
    guide,
  };
}

let views;

function routes(path, method) {
  if (method !== "GET") return {};
  if (path === "/workspaces") return [{ id: 1, name: "Default", color: "#7c5cff" }];
  if (path === "/settings") return SETTINGS;
  if (path === "/accounts") return [];
  if (path === "/setup/status")
    return {
      firstRun: false,
      platforms: [
        { id: "youtube", name: "YouTube", implemented: true, appConfigured: false },
        { id: "tiktok", name: "TikTok", implemented: true, appConfigured: false },
      ],
      ai: { enabled: false },
    };
  if (path === "/ai/status") return { enabled: false };
  if (path === "/health") return { status: "ok" };
  if (path === "/setup/platforms/youtube") return views.youtube;
  if (path === "/setup/platforms/tiktok") return views.tiktok;
  if (path.startsWith("/inbox")) return [];
  if (path === "/posts") return [];
  if (path.startsWith("/campaigns")) return [];
  if (path === "/me") return { role: "owner" };
  return {};
}

beforeEach(() => {
  views = {
    youtube: platformView(youtubeConnector),
    tiktok: platformView(tiktokConnector),
  };
  localStorage.clear();
  sessionStorage.setItem("unified-social.token", "test-token");
  demoStore.reset();
  globalThis.fetch = vi.fn(async (url, opts = {}) => {
    const path = String(url).replace(/^\/v1/, "");
    const method = opts.method ?? "GET";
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

const renderAt = async (hash) => {
  window.location.hash = hash;
  render(<App />);
  await screen.findByTestId("topbar");
};

async function expectSetupRenders(id, guide) {
  await renderAt(`#/setup/${id}`);
  const page = await screen.findByTestId(`setup-${id}`);
  expect(screen.queryByText("This screen hit an error")).toBeNull();
  expect(page.textContent).not.toMatch(/docs\.map is not a function/);
  expect(page.textContent).toContain(guide.title);
  expect(page.textContent).toContain(guide.summary);
  expect(page.textContent).toContain(guide.steps[0].title);
  for (const d of guide.docs) {
    const link = page.querySelector(`a[href="${d}"]`);
    expect(link, `missing official docs link ${d}`).toBeTruthy();
  }
}

describe("asList", () => {
  it("normalizes strings, null, and arrays so Setup can always map", () => {
    expect(asList(["a", "b"])).toEqual(["a", "b"]);
    expect(asList("https://example.com/docs")).toEqual(["https://example.com/docs"]);
    expect(asList(null)).toEqual([]);
    expect(asList(undefined)).toEqual([]);
    expect(asList("")).toEqual([]);
  });
});

describe("YouTube and TikTok setup screens (real guides)", () => {
  it("renders the real YouTube guide without crashing", async () => {
    expect(Array.isArray(youtubeGuide.docs)).toBe(true);
    await expectSetupRenders("youtube", youtubeGuide);
    expect(screen.getByTestId("setup-youtube").textContent).toContain(
      "https://developers.google.com/youtube/v3/getting-started",
    );
    expect(screen.getByTestId("setup-youtube").textContent).toContain(
      "https://support.google.com/cloud/answer/15544987",
    );
  });

  it("renders the real TikTok guide without crashing", async () => {
    expect(Array.isArray(tiktokGuide.docs)).toBe(true);
    await expectSetupRenders("tiktok", tiktokGuide);
  });

  it("does not crash when a guide still ships docs as a string", async () => {
    views.youtube = platformView(youtubeConnector, {
      ...youtubeGuide,
      docs: "https://developers.google.com/youtube/v3/getting-started",
      prerequisites: "A Google account that owns the channel.",
    });
    await renderAt("#/setup/youtube");
    const page = await screen.findByTestId("setup-youtube");
    expect(screen.queryByText("This screen hit an error")).toBeNull();
    expect(page.textContent).not.toMatch(/docs\.map is not a function/);
    expect(
      page.querySelector('a[href="https://developers.google.com/youtube/v3/getting-started"]'),
    ).toBeTruthy();
    expect(page.textContent).toContain("Before you start");
    expect(page.textContent).toContain("A Google account that owns the channel.");
  });
});
