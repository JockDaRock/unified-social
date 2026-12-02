// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "../src/App.jsx";
import { demoStore } from "../src/state/demo-store.js";

const WARN = {
  tiktok: "TikTok's terms prohibit unauthorized scraping. Use at your own risk.",
  linkedin: "LinkedIn's User Agreement prohibits scraping. Use at your own risk.",
  reddit: "Reddit note",
  facebook: "Meta note",
};
const DEF = {
  tiktokPosts: "gd_lu702nij2f790tmv9h",
  redditPosts: "gd_lvz8ah06191smkebj4",
  linkedinPosts: "gd_lyy3tktm25m4avu764",
  facebookPagePosts: "gd_lkaxegm826bjpoo9m5",
};
const BD_VIEW = {
  enabled: false,
  hasApiKey: false,
  platforms: { tiktok: false, reddit: false, linkedin: false, facebook: false },
  datasets: DEF,
  defaultDatasets: DEF,
  pricePerRecordUsd: 0.0015,
  refreshHours: 24,
  trendRecordsPerTerm: 10,
  creatorPosts: 10,
  maxRecordsPerRun: 100,
  monthlyCapUsd: 5,
  monthToDateUsd: 0.12,
  reservedUsd: 0.03,
  remainingUsd: 4.85,
  warnings: WARN,
  activeRuns: 1,
};
const BD_SOURCE = {
  id: "brightdata",
  name: "Bright Data (opt-in)",
  built: true,
  available: true,
  enabled: false,
  platforms: ["tiktok", "reddit"],
  cost: "≈ $0.030 per refresh",
  estimate: {
    bdPerRefreshUsd: 0.03,
    bdMonthlyUsd: 0.9,
    bdRefreshHours: 24,
    bdRecordsPerRefresh: 20,
  },
  warning: WARN.tiktok,
};

let state, calls;
function routes(path, method) {
  if (method === "POST" && path === "/settings/brightdata/test") return { ok: true, ms: 120 };
  if (method === "POST" && path === "/influencers")
    return { influencer: { id: 30, handle: "@brewbabe" }, run: { id: 1, status: "running" } };
  if (method !== "GET") return {};
  if (path === "/workspaces") return [{ id: 1, name: "Default", color: "#7c5cff" }];
  if (path === "/settings")
    return {
      demoMode: false,
      timezone: "America/Chicago",
      missedPosts: { policy: "hold", autoPublishWindowMinutes: 0 },
      spendCaps: { x: { monthlyUsd: 5 }, brightdata: { monthlyUsd: 5 } },
      integrations: { brightdata: state.bd },
    };
  if (path === "/accounts" || path === "/posts" || path.startsWith("/inbox")) return [];
  if (path === "/ai/status") return { enabled: false };
  if (path === "/health") return { status: "ok" };
  if (path === "/setup/status")
    return { firstRun: false, platforms: [], ai: { enabled: false }, brightdata: state.bd };
  if (path === "/settings/brightdata") return state.bd;
  if (path.startsWith("/brightdata/estimate"))
    return {
      available: true,
      records: 10,
      perRunUsd: 0.015,
      refreshHours: 24,
      warning: WARN.tiktok,
    };
  if (path.startsWith("/trends")) return state.trends;
  if (/^\/influencers\/\d+$/.test(path)) return state.influencer;
  if (path.startsWith("/influencers")) return state.influencers;
  return {};
}

beforeEach(() => {
  state = { bd: structuredClone(BD_VIEW) };
  calls = [];
  localStorage.clear();
  sessionStorage.setItem("unified-social.token", "test-token");
  demoStore.reset();
  globalThis.fetch = vi.fn(async (url, opts = {}) => {
    const path = String(url).replace(/^\/v1/, "");
    const method = opts.method ?? "GET";
    calls.push({ path, method, body: opts.body ? JSON.parse(opts.body) : undefined });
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
const muts = () => calls.filter((c) => c.method !== "GET");

describe("Bright Data UI", () => {
  it("Settings links to Bright Data, which is off with every platform off", async () => {
    await renderAt("#/settings");
    expect((await screen.findByTestId("bd-card")).textContent).toMatch(/off/);
    window.location.hash = "#/settings/brightdata";
    await screen.findByTestId("bd-form");
    expect(screen.getByTestId("bd-enabled").checked).toBe(false);
    expect(screen.getByTestId("bd-enabled").disabled).toBe(true); // needs a key first
    for (const k of ["tiktok", "reddit", "linkedin", "facebook"])
      expect(screen.getByTestId(`bd-platform-${k}`).checked).toBe(false);
    expect(screen.getByTestId("bd-usage").textContent).toMatch(/\$0\.12 spent.*\$0\.03 reserved/);
  });

  it("TikTok asks for the terms warning first; Save sends the key once, Test calls the test route", async () => {
    await renderAt("#/settings/brightdata");
    await screen.findByTestId("bd-form");
    fireEvent.change(screen.getByTestId("bd-key"), { target: { value: "k-secret" } });
    fireEvent.click(screen.getByTestId("bd-enabled"));
    fireEvent.click(screen.getByTestId("bd-platform-tiktok"));
    expect((await screen.findByTestId("confirm")).textContent).toMatch(/TikTok's terms/);
    fireEvent.click(screen.getByTestId("confirm-ok"));
    await waitFor(() => expect(screen.getByTestId("bd-platform-tiktok").checked).toBe(true));
    fireEvent.click(screen.getByTestId("bd-test"));
    expect((await screen.findByTestId("bd-test-result")).textContent).toMatch(/Connected/);
    const put = muts().find((c) => c.path === "/settings/brightdata");
    expect(put.method).toBe("PUT");
    expect(put.body).toMatchObject({
      apiKey: "k-secret",
      enabled: true,
      platforms: { tiktok: true, reddit: false, linkedin: false, facebook: false },
      monthlyCapUsd: 5,
      maxRecordsPerRun: 100,
    });
    expect(muts().map((c) => c.path)).toContain("/settings/brightdata/test");
  });

  it("Setup lists Bright Data as an optional paid step", async () => {
    await renderAt("#/setup");
    const card = await screen.findByTestId("platform-brightdata");
    expect(card.getAttribute("href")).toBe("#/setup/brightdata");
    expect(card.textContent).toMatch(/optional · paid/);
    window.location.hash = "#/setup/brightdata";
    expect((await screen.findByTestId("bd-steps")).textContent).toMatch(/Create an API key/);
  });

  it("Trends: the per-topic switch shows the estimate and warning; data carries source labels", async () => {
    const topic = { id: 3, name: "Cold foam", kind: "trend", xEnabled: false, bdEnabled: false };
    state.trends = {
      example: false,
      configured: true,
      reason: null,
      topics: [topic],
      topic,
      sources: [BD_SOURCE],
      trends: [
        {
          term: "Cold foam",
          label: "Cold foam",
          platforms: ["tiktok", "reddit"],
          sources: ["Bright Data"],
          volume: "12K eng.",
          momentum: null,
          series: [],
        },
      ],
      posts: [
        {
          id: 1,
          term: "Cold foam",
          platform: "tiktok",
          author: "brewbabe",
          handle: "@brewbabe",
          ago: "1d",
          text: "cold foam hack",
          stats: ["98K", "5.2K", "140"],
          source: "brightdata",
          sourceLabel: "Bright Data",
        },
      ],
      ideas: [],
    };
    await renderAt("#/trends");
    expect((await screen.findByText("cold foam hack")).closest(".fpost").textContent).toMatch(
      /via Bright Data/,
    );
    expect(screen.getByTestId("trend-list").textContent).toMatch(/Bright Data/);
    fireEvent.click(screen.getByTestId("bd-toggle").querySelector("input"));
    const c = (await screen.findByTestId("confirm")).textContent;
    expect(c).toMatch(/\$0\.030 per refresh/);
    expect(c).toMatch(/TikTok's terms/);
    fireEvent.click(screen.getByTestId("confirm-ok"));
    await waitFor(() =>
      expect(muts()).toContainEqual({
        path: "/topics/3",
        method: "PATCH",
        body: { bdEnabled: true },
      }),
    );
  });

  it("Influencers: track a TikTok creator after the cost confirm; pending creators show it", async () => {
    const subject = { id: 4, name: "Home baristas", kind: "influencer", xEnabled: false };
    const inf = {
      id: 30,
      name: "brewbabe",
      handle: "@brewbabe",
      platform: "tiktok",
      followers: "—",
      engRate: "—",
      relevance: 0,
      avgViews: "—",
      bio: "",
      url: "https://www.tiktok.com/@brewbabe",
      lastActive: "—",
      tracked: true,
      sourceLabel: "Bright Data",
      bdEnabled: false,
      pending: true,
    };
    state.influencers = {
      example: false,
      configured: true,
      reason: null,
      subjects: [subject],
      subject,
      totalMatches: 1,
      influencers: [inf],
      recentPosts: [],
      sources: [
        {
          id: "tiktok",
          name: "TikTok",
          via: "brightdata",
          built: true,
          available: true,
          enabled: true,
        },
        { id: "linkedin", name: "LinkedIn", via: "brightdata", built: true, available: false },
      ],
      brightdata: { ...BD_SOURCE, platforms: ["tiktok"] },
    };
    state.influencer = { influencer: inf, subjects: [subject], recentPosts: [] };
    await renderAt("#/influencers");
    expect(await screen.findByTestId("bd-pending")).toBeTruthy();
    const sel = screen.getByTestId("track-platform");
    expect([...sel.options].map((o) => o.value)).toEqual(["instagram", "x", "tiktok"]);
    fireEvent.change(sel, { target: { value: "tiktok" } });
    fireEvent.change(screen.getByTestId("track-handle"), { target: { value: "@brewbabe" } });
    fireEvent.click(screen.getByText("Track"));
    expect((await screen.findByTestId("confirm")).textContent).toMatch(/\$0\.015 per refresh/);
    fireEvent.click(screen.getByTestId("confirm-ok"));
    await waitFor(() =>
      expect(muts().find((c) => c.path === "/influencers")?.body).toMatchObject({
        platform: "tiktok",
        handle: "@brewbabe",
      }),
    );
    // Daily refresh is an owner switch with the same confirm.
    fireEvent.click(screen.getByTestId("bd-daily").querySelector("input"));
    fireEvent.click(await screen.findByTestId("confirm-ok"));
    await waitFor(() =>
      expect(muts()).toContainEqual({
        path: "/influencers/30/brightdata",
        method: "PUT",
        body: { enabled: true },
      }),
    );
  });
});
