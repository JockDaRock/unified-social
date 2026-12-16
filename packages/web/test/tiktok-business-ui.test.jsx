// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "../src/App.jsx";
import { demoStore } from "../src/state/demo-store.js";
import { TikTokFields } from "../src/pages/TikTokFields.jsx";
import { ttBusinessIssues, ttBusinessPayload, ttOptionsFromVariant } from "../src/lib/tiktok.js";

const SETTINGS = {
  demoMode: false,
  timezone: "America/Chicago",
  ownerName: "",
  workspaceName: "",
  missedPosts: { policy: "hold", autoPublishWindowMinutes: 0 },
  spendCaps: {},
};
const DIRECT = { mode: "business", requested: "business", fallback: false, message: null };
const TT = {
  id: 21,
  platform: "tiktok",
  handle: "northwind.coffee",
  displayName: "Northwind Coffee",
  status: "connected",
  tiktokPostMode: DIRECT,
  tiktokDirectScope: true,
};
const CREATOR = {
  accountId: 21,
  avatarUrl: "https://p16.example/a.jpg",
  username: "northwind.coffee",
  nickname: "Northwind Coffee",
  source: "business",
  privacyLevelOptions: ["PUBLIC_TO_EVERYONE"],
  commentDisabled: false,
  duetDisabled: true,
  stitchDisabled: false,
  maxVideoPostDurationSec: 60,
};
const video = {
  type: "video",
  mediaId: "med_" + "a".repeat(24),
  durationMs: 12_000,
  width: 1080,
  height: 1920,
  name: "clip.mp4",
};
const POST = (status = "draft", vstatus = "pending") => ({
  id: 9,
  status,
  origin: "user",
  content: "Live from the launch",
  scheduled_at: null,
  updated_at: "2026-12-15T05:00:00Z",
  variants: [
    {
      id: 31,
      accountId: 21,
      platform: "tiktok",
      account: "northwind.coffee",
      text: "Live from the launch",
      media: [video],
      options: {},
      validation: [],
      status: vstatus,
      tiktokPostMode: DIRECT,
      publication: vstatus === "inbox" ? { published_at: "2026-12-15T06:00:00Z" } : null,
    },
  ],
});

let state, calls;
function routes(path, method) {
  if (method !== "GET") return state.posts[0];
  if (path === "/workspaces") return [{ id: 1, name: "Default", color: "#7c5cff" }];
  if (path === "/settings") return SETTINGS;
  if (path === "/accounts") return [state.account];
  if (path === "/setup/status") return { firstRun: false, platforms: [], ai: { enabled: false } };
  if (path === "/ai/status") return { enabled: false };
  if (path === "/posts") return state.posts;
  if (path === "/posts/9") return state.posts[0];
  if (path === "/accounts/21/tiktok/creator-info") return state.creator;
  return {};
}

beforeEach(() => {
  state = { posts: [POST()], account: TT, creator: CREATOR };
  calls = [];
  localStorage.clear();
  sessionStorage.setItem("unified-social.token", "test-token");
  demoStore.reset();
  globalThis.URL.createObjectURL = vi.fn(() => "blob:thumb");
  globalThis.fetch = vi.fn(async (url, opts = {}) => {
    const path = String(url).replace(/^\/v1/, "");
    const method = opts.method ?? "GET";
    calls.push({ path, method, body: opts.body });
    if (path.endsWith("/content")) return new Response("x", { status: 200 });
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

const open9 = async () => {
  window.location.hash = "#/publishing/post/9";
  render(<App />);
  return screen.findByTestId("tiktok-fields");
};

describe("TikTok Business API helpers", () => {
  it("defaults interactions to allowed for business mode and builds the payload", () => {
    const tt = ttOptionsFromVariant({ options: { tiktok: { allowDuet: false } } }, "business");
    expect(tt).toMatchObject({ allowComment: true, allowDuet: false, allowStitch: true });
    expect(ttOptionsFromVariant({ options: {} }, "direct").allowComment).toBe(false);
    expect(ttBusinessPayload({ ...tt, yourBrand: true })).toEqual({
      allowComment: true,
      allowDuet: false,
      allowStitch: true,
      yourBrand: true,
      brandedContent: false,
      commercialContent: true,
      isAigc: false,
    });
  });
  it("blocks approval on a long caption, a long video or a settings error", () => {
    expect(ttBusinessIssues({}, { text: "x".repeat(2201) })[0]).toMatch(/2200/);
    expect(
      ttBusinessIssues({}, { creator: CREATOR, media: [{ ...video, durationMs: 90_000 }] }).length,
    ).toBe(1);
    expect(ttBusinessIssues({}, { creatorError: "no access" })[0]).toMatch(/no access/);
    expect(ttBusinessIssues({}, { creator: CREATOR, media: [video], text: "ok" })).toEqual([]);
  });
});

describe("TikTok Business API fields", () => {
  it("shows the public note, no privacy dropdown, and greys out turned-off interactions", () => {
    const set = vi.fn();
    render(
      <TikTokFields
        tt={ttOptionsFromVariant({}, "business")}
        setTt={set}
        account={TT}
        creatorState={{ creator: CREATOR }}
        media={[video]}
      />,
    );
    expect(screen.getByText(/Business API \(public\)/)).toBeTruthy();
    expect(screen.getByTestId("tt-biz-note").textContent).toMatch(/publicly/);
    expect(screen.queryByTestId("tt-privacy")).toBeNull();
    expect(screen.getByTestId("tt-biz-allowComment").checked).toBe(true);
    expect(screen.getByTestId("tt-biz-allowDuet").disabled).toBe(true); // turned off on the account
    expect(screen.getByTestId("tt-biz-yourBrand").checked).toBe(false);
    fireEvent.click(screen.getByTestId("tt-biz-brandedContent"));
    expect(set.mock.calls.at(-1)[0].brandedContent).toBe(true);
  });
});

describe("TikTok Business API in the post editor", () => {
  it("loads the account's post settings, has no Content Posting declaration and saves options.tiktok", async () => {
    await open9();
    await screen.findByTestId("tt-creator");
    expect(calls.some((c) => c.path === "/accounts/21/tiktok/creator-info")).toBe(true);
    expect(screen.queryByTestId("tt-declaration")).toBeNull();
    fireEvent.click(screen.getByTestId("tt-biz-yourBrand"));
    fireEvent.click(screen.getByTestId("tt-biz-allowStitch"));
    fireEvent.click(screen.getByTestId("save-draft"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const body = JSON.parse(calls.find((c) => c.method === "PATCH").body);
    expect(body.variants[0].options).toEqual({
      tiktok: {
        allowComment: true,
        allowDuet: true,
        allowStitch: false,
        yourBrand: true,
        brandedContent: false,
        commercialContent: true,
        isAigc: false,
      },
    });
  });
});
