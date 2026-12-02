// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "../src/App.jsx";
import { demoStore } from "../src/state/demo-store.js";

const SETTINGS = {
  demoMode: false,
  timezone: "America/Chicago",
  ownerName: "",
  workspaceName: "",
  missedPosts: { policy: "hold", autoPublishWindowMinutes: 0 },
  spendCaps: { x: { monthlyUsd: 5 } },
};
const kp = { value: null, delta: null };
const OVERVIEW = {
  days: 30,
  from: "2026-09-22",
  to: "2026-10-22",
  dates: ["2026-10-21", "2026-10-22"],
  kpis: {
    followers: kp,
    views: kp,
    impressions: kp,
    posts: { value: 0, delta: 0 },
    mentions: { value: 0, delta: null },
    engagementRate: kp,
  },
  series: {
    combined: { views: [null, null], eng: [null, null], followers: [null, null] },
    perAccount: [],
  },
  topPosts: [],
  accounts: [],
  notes: ["note"],
};
const SOURCES = [
  { id: "x_search", name: "X search", available: false },
  { id: "brightdata", name: "Bright Data (opt-in)", available: false },
];
const ACCOUNT = { id: 1, platform: "x", handle: "me", displayName: "Me", status: "connected" };
const DRAFT = {
  id: 7,
  status: "draft",
  origin: "user",
  content: "Hello from a real draft",
  scheduled_at: null,
  updated_at: "2026-10-22T05:00:00Z",
  variants: [
    {
      id: 1,
      accountId: 1,
      platform: "x",
      text: "Hello from a real draft",
      media: [],
      validation: [],
      status: "pending",
      publication: null,
    },
  ],
};

const X2 = { id: 2, platform: "x", handle: "second", displayName: "Second", status: "connected" };
const DISCOVERY = {
  id: 5,
  connector: "meta",
  workspaceId: 1,
  warnings: [],
  accounts: [
    { index: 0, platform: "facebook", displayName: "Page One", selectable: true },
    { index: 1, platform: "facebook", displayName: "Page Two", selectable: true },
    { index: 2, platform: "instagram", handle: "ig_one", displayName: "IG One", selectable: true },
    {
      index: 3,
      platform: "facebook",
      displayName: "Client Page",
      selectable: false,
      connectedElsewhere: { workspaceId: 2, workspaceName: "Client B" },
    },
  ],
};
const META_VIEW = {
  id: "meta",
  name: "Meta",
  implemented: true,
  scopes: ["pages_show_list"],
  supportsPastedToken: false,
  appFields: [],
  app: { configured: true, clientId: "123", extra: {}, hasSecret: true, redirectUri: "http://x" },
  accounts: [],
  guide: { title: "Meta", summary: "s", steps: [], docs: [], prerequisites: [] },
};

const IG_LOGIN_VIEW = {
  id: "instagram_login",
  name: "Instagram (Instagram Login)",
  implemented: true,
  scopes: ["instagram_business_basic"],
  supportsPastedToken: false,
  supportsPastedRedirect: true,
  redirectScheme: "https",
  redirectNote: "The redirect URL must be https.",
  httpsListener: { status: "listening", error: null },
  appFields: [],
  app: {
    configured: true,
    clientId: "9876543",
    extra: {},
    hasSecret: true,
    redirectUri: "https://localhost:4778/oauth/instagram_login/callback",
  },
  accounts: [],
  guide: {
    title: "Instagram (Instagram Login)",
    summary: "s",
    accountTypes: { title: "Personal accounts are not supported", body: "Switch to Creator." },
    steps: [],
    docs: [],
    prerequisites: [],
    pasteRedirect: "Paste the address from the browser bar.",
  },
};

const CAMPAIGN = {
  id: 3,
  name: "Holiday launch",
  color: "#f472b6",
  startsOn: "2026-11-01",
  endsOn: "2026-12-31",
  brief: "Gift guide push",
  status: "active",
  counts: { total: 2, suggested: 0, draft: 1, approved: 0, scheduled: 1, published: 0 },
};
const CAMP_ANALYTICS = {
  campaignId: 3,
  publishedPosts: 1,
  publications: 2,
  totals: { views: 1200, engagements: 60, engRate: 5 },
  platforms: [{ platform: "x", publications: 2, views: 1200, engagements: 60, engRate: 5 }],
  notes: [],
};
const body = (i = 0) => JSON.parse(calls.filter((c) => c.method !== "GET")[i].body ?? "{}");

let state;
let calls;
function routes(path, method) {
  if (method !== "GET") return {};
  if (path === "/workspaces") return state.workspaces;
  if (path === "/settings") return { ...SETTINGS, demoMode: state.demo };
  if (path === "/accounts") return state.accounts;
  if (path === "/setup/status")
    return { firstRun: !state.accounts.length, platforms: [], ai: { enabled: false } };
  if (path === "/ai/status") return { enabled: false };
  if (path === "/health") return { status: "ok" };
  if (path.startsWith("/inbox")) return state.inbox ?? [];
  if (path.startsWith("/oauth/discoveries/")) return DISCOVERY;
  if (path === "/setup/platforms/meta") return META_VIEW;
  if (path === "/setup/platforms/instagram_login") return IG_LOGIN_VIEW;
  if (path === "/posts") return state.posts;
  if (path.startsWith("/campaigns?")) return state.campaigns ?? [];
  if (/^\/campaigns\/\d+\/analytics$/.test(path)) return CAMP_ANALYTICS;
  if (/^\/campaigns\/\d+$/.test(path)) return state.campaignDetail;
  if (path.startsWith("/analytics/overview")) return state.overview ?? OVERVIEW;
  if (path.startsWith("/trends") && state.trends) return state.trends;
  if (/^\/influencers\/\d+$/.test(path) && state.influencer) return state.influencer;
  if (path.startsWith("/influencers") && state.influencers) return state.influencers;
  if (path.startsWith("/trends"))
    return {
      example: false,
      configured: false,
      reason: "Trends need a data source — enable Bright Data (opt-in) or X search.",
      topics: [],
      trends: [],
      posts: [],
      ideas: [],
      sources: SOURCES,
    };
  return {};
}

beforeEach(() => {
  state = {
    demo: false,
    accounts: [],
    posts: [],
    workspaces: [
      { id: 1, name: "Default", color: "#7c5cff", accounts: 0, posts: 0 },
      { id: 2, name: "Client B", color: "#22c55e", accounts: 0, posts: 0 },
    ],
  };
  localStorage.clear();
  calls = [];
  sessionStorage.setItem("unified-social.token", "test-token");
  demoStore.reset();
  globalThis.fetch = vi.fn(async (url, opts = {}) => {
    const path = String(url).replace(/^\/v1/, "");
    const method = opts.method ?? "GET";
    calls.push({ path, method, ws: opts.headers?.["x-unified-social-workspace"], body: opts.body });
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
const mutations = () =>
  calls.filter((c) => c.method !== "GET").map(({ path, method }) => ({ path, method }));
const dt = () => ({ dataTransfer: { setData() {}, effectAllowed: "" } });

describe("web UI (real data)", () => {
  it("shows designed empty states, no example badge, and the AI-off note", async () => {
    await renderAt("#/inbox");
    expect(await screen.findByText("Connect an account to fill your inbox")).toBeTruthy();
    expect(screen.queryByTestId("example-badge")).toBeNull();
    expect(screen.getByTestId("connect-cta")).toBeTruthy();
    expect(screen.getByTestId("copilot").textContent).toMatch(/In-app AI is off/);
  });

  it("Trends explains the missing data source", async () => {
    await renderAt("#/trends");
    expect(await screen.findByText(/Trends need a data source/)).toBeTruthy();
    expect(screen.getByTestId("ai-off-note")).toBeTruthy();
  });

  it("Trends shows real snapshots: sparkline, 'new' momentum, posts for the selected term, Send to Kanban", async () => {
    const topic = {
      id: 3,
      name: "Cold foam",
      kind: "trend",
      xEnabled: false,
      lastRefreshedAt: null,
    };
    state.trends = {
      example: false,
      configured: true,
      reason: null,
      window: "7d",
      topics: [topic],
      topic,
      sources: [
        {
          id: "ig_hashtag",
          name: "Instagram hashtags",
          built: true,
          available: true,
          enabled: true,
          cost: "free",
          budget: { used: 2, max: 30 },
        },
        {
          id: "x_search",
          name: "X search",
          built: true,
          available: true,
          enabled: false,
          cost: "≈ $0.155 per refresh",
          estimate: { xPerRefreshUsd: 0.155, xMonthlyUsd: 4.65, xRefreshHours: 24 },
        },
      ],
      trends: [
        {
          term: "Cold foam",
          label: "Cold foam",
          platforms: ["x"],
          volume: "7.9K posts",
          momentum: 50,
          hot: false,
          series: [1, 2, 3],
        },
        {
          term: "#coldbrew",
          label: "#coldbrew",
          platforms: ["instagram"],
          volume: "1.9K eng.",
          momentum: null,
          hot: false,
          series: [],
        },
      ],
      posts: [
        {
          id: 1,
          term: "Cold foam",
          platform: "x",
          author: "BREWLAB",
          handle: "@brewlab",
          ago: "2h",
          text: "X post about foam",
          stats: ["12K", "300", "20"],
        },
        {
          id: 2,
          term: "#coldbrew",
          platform: "instagram",
          author: "Instagram post",
          handle: "#coldbrew",
          ago: "1d",
          text: "IG brew post",
          stats: ["—", "900", "40"],
        },
      ],
      ideas: [
        {
          id: 5,
          title: "Cold foam at home",
          format: "Instagram Reel",
          content: "3 ways",
          platforms: ["instagram"],
          origin: "agent",
          postId: null,
        },
      ],
    };
    await renderAt("#/trends");
    expect(await screen.findByText("X post about foam")).toBeTruthy();
    expect(screen.queryByText("IG brew post")).toBeNull();
    expect(screen.getByText("new")).toBeTruthy();
    expect(screen.getByText("+50%")).toBeTruthy();
    expect(screen.getByTestId("source-ig_hashtag").textContent).toMatch(/2\/30 hashtags/);
    fireEvent.click(screen.getByText("#coldbrew", { selector: "b" }));
    expect(await screen.findByText("IG brew post")).toBeTruthy();
    fireEvent.click(screen.getByText("Send to Kanban"));
    await waitFor(() =>
      expect(mutations()).toContainEqual({ path: "/trends/ideas/5/send", method: "POST" }),
    );
    // Turning on X asks first (billed) and is a PATCH on the topic.
    fireEvent.click(screen.getByTestId("x-toggle").querySelector("input"));
    expect((await screen.findByTestId("confirm")).textContent).toMatch(/\$0\.155 per refresh/);
    fireEvent.click(screen.getByTestId("confirm-ok"));
    await waitFor(() => expect(mutations()).toContainEqual({ path: "/topics/3", method: "PATCH" }));
  });

  it("Influencers: filters query the API, the profile loads posts and Queue reply makes a draft", async () => {
    const subject = { id: 4, name: "Latte art", kind: "influencer", xEnabled: false };
    const inf = {
      id: 9,
      name: "latteartdaily",
      handle: "@latteartdaily",
      platform: "instagram",
      followers: "120K",
      engRate: "2.6%",
      relevance: 51,
      avgViews: "30K",
      location: "",
      bio: "Latte art every day",
      url: "https://latteart.example",
      lastActive: "1d",
      tracked: true,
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
      why: "Ranked by how many of their recent posts mention it (70%)",
      sources: [
        {
          id: "ig_business_discovery",
          name: "Instagram Business Discovery",
          built: true,
          available: true,
          enabled: true,
          cost: "free",
        },
      ],
    };
    state.influencer = {
      influencer: inf,
      subjects: [subject],
      recentPosts: [
        {
          id: 11,
          text: "Tulip tutorial",
          url: "https://www.instagram.com/p/L1/",
          stats: ["—", "4K", "200"],
          ago: "1d",
          suggestions: [
            { id: 21, postId: 11, text: "Perfect tulip!", origin: "agent", draftPostId: null },
          ],
        },
      ],
    };
    await renderAt("#/influencers");
    expect(await screen.findByText("Tulip tutorial")).toBeTruthy();
    expect(screen.getByText("Perfect tulip!")).toBeTruthy();
    fireEvent.change(screen.getByTestId("filter-followers"), { target: { value: "l" } });
    await waitFor(() =>
      expect(
        calls.some((c) => c.path === "/influencers?minFollowers=100000&maxFollowers=1000000"),
      ).toBe(true),
    );
    fireEvent.click(await screen.findByText("Queue reply"));
    await waitFor(() =>
      expect(mutations()).toContainEqual({
        path: "/engagement-suggestions/21/queue",
        method: "POST",
      }),
    );
    expect(screen.getByTestId("influencer-sources").textContent).toMatch(/Business Discovery/);
  });

  it("Analytics renders KPIs from the overview with 'not collected' placeholders", async () => {
    await renderAt("#/analytics");
    expect(await screen.findByText("Connect an account to see analytics")).toBeTruthy();
    expect(screen.getAllByTestId("kpi")).toHaveLength(7);
    expect(screen.getByTestId("chart-empty")).toBeTruthy();
  });

  it("Analytics labels per-account lines, lifetime totals and the TikTok reconnect notice", async () => {
    state.accounts = [ACCOUNT, X2];
    const acc = (id, platform, label, extra = {}) => ({
      accountId: id,
      platform,
      account: label.replace("@", ""),
      label,
      followers: null,
      growth: null,
      views: null,
      lifetimeViews: null,
      watchMinutes: null,
      impressions: null,
      posts: 0,
      mentions: 0,
      engRate: null,
      source: "src",
      notice: null,
      ...extra,
    });
    state.overview = {
      ...OVERVIEW,
      kpis: {
        ...OVERVIEW.kpis,
        views: { value: 100, delta: null, deltaNote: "not enough history", reporting: 1 },
      },
      series: {
        combined: { views: [50, 50], eng: [null, null], followers: [null, null] },
        perAccount: [
          {
            accountId: 1,
            platform: "x",
            label: "@me",
            derived: "daily change",
            views: [null, 30],
            eng: [null, null],
            followers: [null, null],
          },
          {
            accountId: 2,
            platform: "x",
            label: "@second",
            derived: "daily change",
            views: [null, 10],
            eng: [null, null],
            followers: [null, null],
          },
          {
            accountId: 3,
            platform: "facebook",
            label: "Page",
            derived: null,
            views: [50, 50],
            eng: [null, null],
            followers: [null, null],
          },
        ],
      },
      accounts: [
        acc(1, "x", "@me", { viewsKind: "lifetime", lifetimeViews: 9166 }),
        acc(2, "x", "@second", { viewsKind: "lifetime" }),
        acc(4, "tiktok", "@tt", {
          viewsKind: "lifetime",
          notice: "Reconnect TikTok to grant user.info.stats (follower, likes and video counts).",
        }),
      ],
    };
    await renderAt("#/analytics");
    expect((await screen.findAllByTestId("kpi"))[1].textContent).toMatch(/not enough history/);
    expect(screen.getByTestId("by-platform").textContent).toMatch(/9.2K\s*lifetime/);
    expect(screen.getByTestId("account-notice").textContent).toMatch(/Reconnect TikTok/);
    fireEvent.click(screen.getByText("Per account"));
    const legend = screen.getAllByTestId("legend-item").map((e) => e.textContent);
    expect(legend).toEqual([
      "X @me (≈ daily change)",
      "X @second (≈ daily change)",
      "Facebook Page",
    ]);
  });

  it("Settings has the Example data switch, off by default", async () => {
    await renderAt("#/settings");
    const t = await screen.findByTestId("demo-toggle");
    expect(t.checked).toBe(false);
  });

  it("dragging a draft to Published asks to approve & publish now, then posts that option", async () => {
    state.accounts = [ACCOUNT];
    state.posts = [DRAFT];
    await renderAt("#/publishing");
    const kc = (await screen.findByText("Hello from a real draft")).closest("[data-testid=kcard]");
    const col = document.querySelector('[data-col="published"]');
    fireEvent.dragStart(kc, dt());
    fireEvent.dragOver(col, dt());
    fireEvent.drop(col, dt());
    const dlg = await screen.findByTestId("approve-dialog");
    expect(mutations()).toEqual([]);
    expect(screen.getByTestId("approve-ok").textContent).toMatch(/Approve & publish now to X/);
    expect(dlg.textContent).toMatch(/Publish immediately on approval/);
    fireEvent.click(screen.getByTestId("approve-ok"));
    await waitFor(() =>
      expect(mutations()).toEqual([{ path: "/posts/7/approve", method: "POST" }]),
    );
    expect(body()).toEqual({ publish: "now" });
  });

  it("approving by drag defaults to scheduling and blocks until a future time is set", async () => {
    state.accounts = [ACCOUNT];
    state.posts = [DRAFT];
    await renderAt("#/publishing");
    const kc = (await screen.findByText("Hello from a real draft")).closest("[data-testid=kcard]");
    fireEvent.dragStart(kc, dt());
    fireEvent.drop(document.querySelector('[data-col="approved"]'), dt());
    await screen.findByTestId("approve-dialog");
    expect(screen.getByTestId("approve-error").textContent).toMatch(/Pick a date and time/i);
    expect(screen.getByTestId("approve-ok").disabled).toBe(true);
    fireEvent.change(screen.getByTestId("post-date"), { target: { value: "2020-01-01" } });
    fireEvent.change(screen.getByTestId("post-time"), { target: { value: "09:00" } });
    expect(screen.getByTestId("approve-error").textContent).toMatch(/passed|minute/);
    fireEvent.change(screen.getByTestId("post-date"), { target: { value: "2099-11-30" } });
    fireEvent.change(screen.getByTestId("post-time"), { target: { value: "10:00" } });
    const ok = screen.getByTestId("approve-ok");
    expect(ok.disabled).toBe(false);
    expect(ok.textContent).toMatch(/Approve & schedule for Nov 30, 10:00 AM CT/);
    expect(mutations()).toEqual([]);
    fireEvent.click(ok);
    await waitFor(() =>
      expect(mutations()).toEqual([{ path: "/posts/7/approve", method: "POST" }]),
    );
    expect(body()).toEqual({ publish: "schedule", at: "2099-11-30T16:00:00.000Z" });
  });

  it("shows campaign chips on cards and filters the board by campaign", async () => {
    state.accounts = [ACCOUNT];
    state.campaigns = [CAMPAIGN];
    state.posts = [
      { ...DRAFT, campaigns: [{ id: 3, name: "Holiday launch", color: "#f472b6" }] },
      { ...DRAFT, id: 8, content: "Untagged post", campaigns: [] },
    ];
    await renderAt("#/publishing");
    expect(await screen.findByText("Untagged post")).toBeTruthy();
    expect(document.querySelectorAll(".camp-chip").length).toBeGreaterThan(0);
    fireEvent.change(screen.getByTestId("campaign-filter"), { target: { value: "3" } });
    expect(screen.queryByText("Untagged post")).toBeNull();
    expect(screen.getByText("Hello from a real draft")).toBeTruthy();
    fireEvent.change(screen.getByTestId("campaign-filter"), { target: { value: "none" } });
    expect(screen.queryByText("Hello from a real draft")).toBeNull();
    expect(screen.getByText("Untagged post")).toBeTruthy();
  });

  it("lists campaigns with stage counts and shows a campaign's combined results", async () => {
    state.campaigns = [CAMPAIGN];
    state.campaignDetail = {
      ...CAMPAIGN,
      posts: [
        {
          id: 7,
          status: "scheduled",
          stage: "scheduled",
          content: "Gift guide teaser",
          scheduledAt: "2026-11-20T16:00:00Z",
          publishedAt: null,
          platforms: ["x"],
        },
      ],
    };
    await renderAt("#/campaigns");
    const card = await screen.findByTestId("campaign-card");
    expect(card.textContent).toMatch(/Holiday launch/);
    expect(card.textContent).toMatch(/1 draft(?!s)/);
    expect(card.textContent).toMatch(/2 posts/);
    expect(card.textContent).toMatch(/1 scheduled/);
    expect(screen.getByText(/counts fully in both/)).toBeTruthy();
    window.location.hash = "#/campaigns/3";
    await screen.findByTestId("campaign-detail");
    expect(await screen.findByTestId("campaign-platforms")).toBeTruthy();
    expect(screen.getByTestId("campaign-kpis").textContent).toMatch(/1\.2K|1,200/);
    expect(screen.getByTestId("campaign-calendar").textContent).toMatch(/Gift guide teaser/);
    expect(screen.getByText(/counts fully in each/)).toBeTruthy();
  });

  it("uses singular and plural stage counts on the Campaigns page", async () => {
    state.campaigns = [
      {
        ...CAMPAIGN,
        counts: { total: 1, suggested: 0, draft: 1, approved: 0, scheduled: 0, published: 0 },
      },
      {
        ...CAMPAIGN,
        id: 4,
        name: "Two drafts",
        counts: { total: 2, suggested: 0, draft: 2, approved: 0, scheduled: 0, published: 0 },
      },
    ];
    await renderAt("#/campaigns");
    const [one, two] = await screen.findAllByTestId("campaign-card");
    expect(one.textContent).toMatch(/1 post(?!s)/);
    expect(one.textContent).toMatch(/1 draft(?!s)/);
    expect(one.textContent).not.toMatch(/1 drafts|1 posts/);
    expect(two.textContent).toMatch(/2 posts/);
    expect(two.textContent).toMatch(/2 drafts/);
  });

  it("Send to Kanban from Trends can add the new post to campaigns", async () => {
    state.campaigns = [CAMPAIGN];
    state.trends = {
      example: false,
      configured: true,
      topics: [],
      trends: [],
      posts: [],
      sources: SOURCES,
      ideas: [
        {
          id: 11,
          origin: "ai",
          title: "Gift idea",
          content: "Idea body",
          platforms: ["x"],
          postId: null,
        },
      ],
    };
    await renderAt("#/trends");
    fireEvent.click(await screen.findByTestId("campaign-menu"));
    fireEvent.click(await screen.findByTestId("camp-3"));
    fireEvent.click(screen.getByText("Send to Kanban"));
    await waitFor(() =>
      expect(mutations()).toEqual([{ path: "/trends/ideas/11/send", method: "POST" }]),
    );
    expect(body()).toEqual({ campaignIds: [3] });
  });
});

describe("post editor (real data)", () => {
  it("saves a new draft to the connected account and never approves on its own", async () => {
    state.accounts = [ACCOUNT];
    await renderAt("#/publishing/new");
    fireEvent.change(await screen.findByTestId("post-content"), {
      target: { value: "Fresh post" },
    });
    fireEvent.click(screen.getByTestId("save-draft"));
    await waitFor(() => expect(mutations()).toEqual([{ path: "/posts", method: "POST" }]));
    const body = JSON.parse(
      globalThis.fetch.mock.calls.find(([, o]) => o?.method === "POST")[1].body,
    );
    expect(body).toMatchObject({
      content: "Fresh post",
      status: "draft",
      variants: [{ accountId: 1, text: "Fresh post" }],
    });
  });
});

describe("web UI (Example data mode)", () => {
  beforeEach(() => {
    state.demo = true;
  });

  it("shows the Example data badge and the mockup's sample content", async () => {
    await renderAt("#/publishing");
    expect(screen.getByTestId("example-badge").textContent).toMatch(/Example data/);
    expect(await screen.findAllByTestId("kcard")).toHaveLength(14);
    expect(screen.getByText("Northwind Coffee Co.")).toBeTruthy();
  });

  it("never mixes in real posts and never writes to the API", async () => {
    state.accounts = [ACCOUNT];
    state.posts = [DRAFT];
    await renderAt("#/publishing");
    await screen.findAllByTestId("kcard");
    expect(screen.queryByText("Hello from a real draft")).toBeNull();
    // Drag an example approved post to Published, confirm: only the in-tab store changes.
    const kc = screen.getByText(/Our Lakeview location turns 5/).closest("[data-testid=kcard]");
    fireEvent.dragStart(kc, dt());
    fireEvent.drop(document.querySelector('[data-col="published"]'), dt());
    fireEvent.click(await screen.findByTestId("confirm-ok"));
    await waitFor(() =>
      expect(demoStore.get().posts.find((p) => p.id === "p8").status).toBe("published"),
    );
    expect(mutations()).toEqual([]);
  });

  it("the post modal shows per-platform counts and marks unverified limits", async () => {
    await renderAt("#/publishing/post/p9");
    const counts = await screen.findByTestId("counts");
    expect(counts.textContent).toMatch(/\/280/);
    expect(counts.textContent).toMatch(/≈/);
    await act(async () => {});
  });
});

describe("workspaces and multiple accounts", () => {
  it("the switcher lists workspaces and switching scopes every request to that workspace", async () => {
    await renderAt("#/inbox");
    fireEvent.click(screen.getByTestId("brand-switcher").querySelector("button"));
    expect(screen.getByTestId("switch-workspace-2").textContent).toMatch(/Client B/);
    calls = [];
    fireEvent.click(screen.getByTestId("switch-workspace-2"));
    await waitFor(() => expect(calls.some((c) => c.path === "/accounts")).toBe(true));
    expect(calls.filter((c) => c.path !== "/workspaces").every((c) => c.ws === "2")).toBe(true);
    expect(localStorage.getItem("unified-social.workspace")).toBe("2");
    await waitFor(() =>
      expect(screen.getByTestId("brand-switcher").textContent).toMatch(/Client B/),
    );
  });

  it("falls back to the first workspace when the stored one no longer exists", async () => {
    localStorage.setItem("unified-social.workspace", "99");
    await renderAt("#/inbox");
    expect(localStorage.getItem("unified-social.workspace")).toBe("1");
    expect(calls.find((c) => c.path === "/accounts").ws).toBe("1");
  });

  it("New workspace creates it and switches to it", async () => {
    await renderAt("#/workspaces");
    fireEvent.click(screen.getByTestId("workspaces-new"));
    fireEvent.change(screen.getByTestId("new-workspace-name"), { target: { value: "Acme" } });
    const realFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url, opts = {}) => {
      if (opts.method === "POST" && String(url).endsWith("/workspaces")) {
        calls.push({ path: "/workspaces", method: "POST", body: opts.body });
        state.workspaces = [...state.workspaces, { id: 3, name: "Acme", accounts: 0, posts: 0 }];
        return new Response(JSON.stringify({ id: 3, name: "Acme" }), { status: 201 });
      }
      return realFetch(url, opts);
    });
    fireEvent.click(screen.getByTestId("new-workspace-create"));
    await waitFor(() => expect(localStorage.getItem("unified-social.workspace")).toBe("3"));
    expect(JSON.parse(calls.find((c) => c.method === "POST").body)).toEqual({ name: "Acme" });
  });

  it("deleting needs the typed name and the last workspace can't be deleted", async () => {
    await renderAt("#/workspaces");
    fireEvent.click(await screen.findByTestId("delete-workspace-2"));
    const ok = screen.getByTestId("delete-workspace-ok");
    expect(ok.disabled).toBe(true);
    fireEvent.change(screen.getByTestId("delete-workspace-name"), {
      target: { value: "client b" },
    });
    expect(ok.disabled).toBe(true);
    fireEvent.change(screen.getByTestId("delete-workspace-name"), {
      target: { value: "Client B" },
    });
    expect(ok.disabled).toBe(false);
    fireEvent.click(ok);
    await waitFor(() => expect(mutations()).toEqual([{ path: "/workspaces/2", method: "DELETE" }]));
    expect(JSON.parse(calls.find((c) => c.method === "DELETE").body)).toEqual({
      confirmName: "Client B",
    });
    cleanup();
    state.workspaces = state.workspaces.slice(0, 1);
    await renderAt("#/workspaces");
    expect((await screen.findByTestId("delete-workspace-1")).disabled).toBe(true);
  });

  it("Accounts lists every account per platform with Add another account", async () => {
    state.accounts = [ACCOUNT, X2];
    await renderAt("#/accounts");
    const x = await screen.findByTestId("accounts-x");
    expect(x.querySelectorAll("[data-testid=account-row]")).toHaveLength(2);
    expect(screen.getByTestId("add-account-x").textContent).toMatch(/Add another account/);
  });

  it("the Meta picker connects several Pages and IG accounts at once, skipping ones in another workspace", async () => {
    await renderAt("#/setup/meta?discovery=5");
    const rows = await screen.findAllByTestId("discovery-account");
    expect(rows).toHaveLength(4);
    expect(rows[3].querySelector("input").disabled).toBe(true);
    expect(rows[3].textContent).toMatch(/Client B/);
    const btn = screen.getByTestId("discovery-connect");
    expect(btn.textContent).toMatch(/Connect 3 accounts to Default/);
    fireEvent.click(screen.getByTestId("discovery-all")); // select none
    expect(btn.textContent).toMatch(/Connect 0 accounts/);
    fireEvent.click(screen.getByTestId("discovery-all")); // select all selectable
    fireEvent.click(btn);
    await waitFor(() =>
      expect(mutations()).toEqual([{ path: "/oauth/discoveries/5/connect", method: "POST" }]),
    );
    expect(JSON.parse(calls.find((c) => c.method === "POST").body)).toEqual({
      indexes: [0, 1, 2],
    });
  });

  it("the Instagram Login step shows the https redirect URI, account types and the paste fallback", async () => {
    await renderAt("#/setup/instagram_login");
    expect((await screen.findByTestId("account-types")).textContent).toMatch(
      /Personal accounts are not supported/,
    );
    expect(document.body.textContent).toContain(
      "https://localhost:4778/oauth/instagram_login/callback",
    );
    expect(screen.getByTestId("redirect-note").textContent).toMatch(/https/);
    const paste = screen.getByTestId("paste-redirect");
    const btn = paste.querySelector("button");
    expect(btn.disabled).toBe(true);
    fireEvent.change(paste.querySelector("input"), {
      target: { value: "https://localhost:4778/oauth/instagram_login/callback?code=A&state=S" },
    });
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);
    await waitFor(() =>
      expect(mutations()).toEqual([
        { path: "/oauth/instagram_login/redirect-url", method: "POST" },
      ]),
    );
  });

  it("the post editor targets specific accounts when a platform has several", async () => {
    state.accounts = [ACCOUNT, X2];
    await renderAt("#/publishing/new");
    fireEvent.change(await screen.findByTestId("post-content"), {
      target: { value: "Two accounts" },
    });
    expect(screen.getByTestId("account-chip-1").className).toMatch(/on/);
    expect(screen.getByTestId("account-chip-2").className).not.toMatch(/on/);
    fireEvent.click(screen.getByTestId("account-chip-2"));
    fireEvent.click(screen.getByTestId("save-draft"));
    await waitFor(() => expect(mutations()).toEqual([{ path: "/posts", method: "POST" }]));
    const body = JSON.parse(calls.find((c) => c.method === "POST").body);
    expect(body.variants.map((v) => v.accountId)).toEqual([1, 2]);
  });

  it("Example data mode still works in any workspace", async () => {
    state.demo = true;
    localStorage.setItem("unified-social.workspace", "2");
    await renderAt("#/publishing");
    expect(await screen.findAllByTestId("kcard")).toHaveLength(14);
    expect(screen.getByTestId("brand-switcher").textContent).toMatch(/Northwind Coffee Co./);
    expect(mutations()).toEqual([]);
  });
});

const IG = { id: 3, platform: "instagram", handle: "alexbrand", status: "connected" };
const FB = { id: 4, platform: "facebook", handle: "Acme Co", status: "connected" };
const row = (id, account, extra) => ({
  id,
  account_id: account.id,
  platform: account.platform,
  account_handle: account.handle,
  status: "open",
  is_own: false,
  needs_reply: false,
  drafts: [],
  received_at: "2026-10-23T14:00:00Z",
  ...extra,
});
const API_INBOX = [
  row(1, IG, {
    type: "post",
    external_id: "M1",
    post_external_id: "M1",
    text: "Fall menu drop",
    is_own: true,
    status: "done",
    comment_count: 2,
    received_at: "2026-10-23T10:00:00Z",
  }),
  row(2, IG, {
    type: "comment",
    external_id: "C1",
    post_external_id: "M1",
    author: "fan1",
    text: "Is it vegan?",
    needs_reply: true,
    received_at: "2026-10-23T11:00:00Z",
  }),
  row(3, IG, {
    type: "reply",
    external_id: "C1R",
    external_parent_id: "C1",
    post_external_id: "M1",
    author: "alexbrand",
    text: "Yes it is!",
    is_own: true,
    status: "done",
    received_at: "2026-10-23T12:00:00Z",
  }),
  row(4, FB, {
    type: "post",
    external_id: "PAGE_9",
    post_external_id: "PAGE_9",
    author: "Visitor",
    text: "Do you ship to Canada?",
    needs_reply: true,
    received_at: "2026-10-23T09:00:00Z",
  }),
];

describe("inbox: posts and threads", () => {
  it("example data shows posts with expandable threads and the new chips", async () => {
    state.demo = true;
    await renderAt("#/inbox");
    const posts = await screen.findAllByTestId("post-row");
    expect(posts.length).toBe(4);
    // t1 is selected first, so its post (ip1) is expanded with its comments under it.
    expect(screen.getAllByTestId("thread-child").length).toBeGreaterThanOrEqual(3);
    for (const k of ["all", "post", "needs_reply", "mention"])
      expect(screen.getByTestId(`view-${k}`)).toBeTruthy();
    fireEvent.click(screen.getAllByTestId("post-toggle")[0]);
    expect(screen.queryAllByTestId("thread-child")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("view-post"));
    expect(screen.queryAllByTestId("thread-item")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("view-needs_reply"));
    expect(screen.queryAllByTestId("post-row").map((r) => r.textContent)).toEqual([
      expect.stringMatching(/Priya Shah/),
    ]);
    // Own replies never need a reply; t9 is answered by the brand's own reply t10.
    expect(screen.getByTestId("thread-list").textContent).not.toMatch(/Ben Kowalski/);
    expect(screen.getByTestId("account-filter")).toBeTruthy();
    expect(mutations()).toEqual([]);
  });

  it("real data: own post thread has no reply box, a visitor post does", async () => {
    state.accounts = [IG, FB];
    state.inbox = API_INBOX;
    await renderAt("#/inbox/1");
    expect(calls.some((c) => c.path === "/inbox?status=all&limit=500")).toBe(true);
    const thread = await screen.findByTestId("post-thread");
    expect(thread.textContent).toMatch(/Your post/);
    expect(thread.textContent).toMatch(/Is it vegan\?/);
    expect(thread.textContent).toMatch(/Yes it is!/);
    expect(screen.queryByTestId("reply-box")).toBeNull();
    const [igPost] = screen.getAllByTestId("post-row");
    expect(igPost.textContent).toMatch(/2 comments/);
    expect(igPost.textContent).toMatch(/1 needs reply/);
    // Facebook only, then the visitor post.
    fireEvent.click(screen.getByTestId("chip-facebook"));
    const rows = screen.getAllByTestId("post-row");
    expect(rows).toHaveLength(1);
    fireEvent.click(rows[0]);
    expect((await screen.findByTestId("post-thread")).textContent).toMatch(/Visitor post/);
    expect(screen.getByTestId("reply-box")).toBeTruthy();
  });

  it("real data: Needs reply lists only other people's open items", async () => {
    state.accounts = [IG, FB];
    state.inbox = API_INBOX;
    await renderAt("#/inbox");
    fireEvent.click(await screen.findByTestId("view-needs_reply"));
    const text = screen.getByTestId("thread-list").textContent;
    expect(text).toMatch(/Is it vegan/);
    expect(text).toMatch(/Do you ship to Canada/);
    expect(text).not.toMatch(/Yes it is!/);
    expect(text).not.toMatch(/Fall menu drop/);
    fireEvent.change(screen.getByTestId("account-filter"), { target: { value: "3" } });
    expect(screen.getByTestId("thread-list").textContent).not.toMatch(/Canada/);
  });
});
