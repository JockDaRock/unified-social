// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import App from "../src/App.jsx";
import { demoStore } from "../src/state/demo-store.js";
import { toCard } from "../src/pages/Publishing.jsx";
import { TikTokDeclaration, TikTokFields } from "../src/pages/TikTokFields.jsx";
import {
  DEFAULT_TT,
  TT_INBOX_LABEL,
  privacyChoices,
  ttIssues,
  ttOptionsPayload,
  commercialLabel,
} from "../src/lib/tiktok.js";

const SETTINGS = {
  demoMode: false,
  timezone: "America/Chicago",
  ownerName: "",
  workspaceName: "",
  missedPosts: { policy: "hold", autoPublishWindowMinutes: 0 },
  spendCaps: {},
};
const DIRECT = { mode: "direct", requested: "direct", fallback: false, message: null };
const TT = {
  id: 21,
  platform: "tiktok",
  handle: "acmedev",
  displayName: "Acme Dev",
  status: "connected",
  tiktokPostMode: DIRECT,
  tiktokDirectScope: true,
};
const CREATOR = {
  accountId: 21,
  avatarUrl: "https://p16.example/a.jpg",
  username: "acmedev",
  nickname: "Acme Dev",
  privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"],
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
      account: "acmedev",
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

describe("TikTok helpers", () => {
  it("has no privacy default and every interaction off by default", () => {
    expect(DEFAULT_TT).toMatchObject({
      privacyLevel: "",
      allowComment: false,
      allowDuet: false,
      allowStitch: false,
      commercialContent: false,
    });
    expect(ttIssues(DEFAULT_TT, { creator: CREATOR })).toContain(
      "TikTok: choose who can view this post.",
    );
  });
  it("blocks approval on missing disclosure, private branded content, long videos and a creator who can't post", () => {
    const tt = { ...DEFAULT_TT, privacyLevel: "SELF_ONLY", commercialContent: true };
    expect(ttIssues(tt, { creator: CREATOR }).join(" ")).toMatch(
      /promotes yourself, a third party, or both/,
    );
    expect(ttIssues({ ...tt, brandedContent: true }, { creator: CREATOR }).join(" ")).toMatch(
      /Branded content visibility cannot be set to private/,
    );
    expect(
      ttIssues(
        { ...DEFAULT_TT, privacyLevel: "SELF_ONLY" },
        { creator: CREATOR, media: [{ ...video, durationMs: 90_000 }] },
      ).join(" "),
    ).toMatch(/90 seconds long; this account can post videos up to 60 seconds/);
    expect(
      ttIssues(
        { ...DEFAULT_TT, privacyLevel: "SELF_ONLY" },
        { creatorError: "daily limit reached" },
      )[0],
    ).toMatch(/daily limit reached/);
    expect(ttIssues({ ...DEFAULT_TT, privacyLevel: "SELF_ONLY" }, { creator: CREATOR })).toEqual(
      [],
    );
  });
  it("disables Only me while Branded content is on and labels commercial content", () => {
    const tt = { ...DEFAULT_TT, commercialContent: true, brandedContent: true };
    expect(privacyChoices(tt, CREATOR).find((c) => c.value === "SELF_ONLY")).toMatchObject({
      disabled: true,
      title: "Branded content visibility cannot be set to private.",
    });
    expect(commercialLabel(tt)).toMatch(/Paid partnership/);
    expect(commercialLabel({ ...tt, brandedContent: false, yourBrand: true })).toMatch(
      /Promotional content/,
    );
    expect(ttOptionsPayload({ ...DEFAULT_TT, yourBrand: true })).toMatchObject({
      yourBrand: false,
    });
  });
});

describe("TikTok Direct Post fields", () => {
  const renderFields = (tt, creatorState = { creator: CREATOR }) => {
    const set = vi.fn();
    render(
      <TikTokFields tt={tt} setTt={set} account={TT} creatorState={creatorState} media={[video]} />,
    );
    return set;
  };
  it("shows the creator, a privacy dropdown with no default, and greys out turned-off interactions", () => {
    const set = renderFields(DEFAULT_TT);
    expect(screen.getByTestId("tt-creator").textContent).toMatch(/Acme Dev/);
    const sel = screen.getByTestId("tt-privacy");
    expect(sel.value).toBe("");
    expect(sel.options[0].textContent).toBe("Select who can view this post");
    expect([...sel.options].slice(1).map((o) => o.value)).toEqual(CREATOR.privacyLevelOptions);
    expect(screen.getByTestId("tt-comment").checked).toBe(false);
    expect(screen.getByTestId("tt-stitch").checked).toBe(false);
    expect(screen.getByTestId("tt-duet").disabled).toBe(true); // creator turned duets off
    expect(screen.getByTestId("tt-comment").disabled).toBe(false);
    expect(screen.getByText(/it may take a few minutes for the content to process/)).toBeTruthy();
    fireEvent.change(sel, { target: { value: "SELF_ONLY" } });
    expect(set.mock.calls.at(-1)[0].privacyLevel).toBe("SELF_ONLY");
  });
  it("disables Branded content when privacy is Only me", () => {
    renderFields({ ...DEFAULT_TT, privacyLevel: "SELF_ONLY", commercialContent: true });
    expect(screen.getByTestId("tt-branded").disabled).toBe(true);
    expect(screen.getByTestId("tt-your-brand").disabled).toBe(false);
    expect(screen.getByTestId("tt-disclosure-hint").textContent).toMatch(/promotes yourself/);
  });
  it("stops when creator info says the creator can't post", () => {
    renderFields(DEFAULT_TT, {
      creator: null,
      error: "This TikTok account has reached TikTok's daily limit.",
    });
    expect(screen.getByTestId("tt-creator-error").textContent).toMatch(/can't post right now/);
    expect(screen.getByTestId("tt-privacy").disabled).toBe(true);
  });
  it("shows the inbox note or the scope fallback when not in Direct Post mode", () => {
    render(
      <TikTokFields
        tt={DEFAULT_TT}
        setTt={() => {}}
        account={{ ...TT, tiktokPostMode: undefined }}
      />,
    );
    expect(screen.getByTestId("tt-inbox-mode")).toBeTruthy();
    cleanup();
    render(
      <TikTokFields
        tt={DEFAULT_TT}
        setTt={() => {}}
        account={{
          ...TT,
          tiktokPostMode: {
            mode: "inbox",
            requested: "direct",
            fallback: true,
            message: "needs video.publish",
          },
        }}
      />,
    );
    expect(screen.getByTestId("tt-fallback").textContent).toMatch(/video\.publish/);
  });
  it("uses the Music Usage / Branded Content Policy declarations", () => {
    render(<TikTokDeclaration tt={DEFAULT_TT} />);
    expect(screen.getByTestId("tt-declaration").textContent).toBe(
      "By posting, you agree to TikTok's Music Usage Confirmation.",
    );
    cleanup();
    render(
      <TikTokDeclaration tt={{ ...DEFAULT_TT, commercialContent: true, brandedContent: true }} />,
    );
    expect(screen.getByTestId("tt-declaration").textContent).toBe(
      "By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation.",
    );
  });
});

describe("TikTok in the post editor", () => {
  it("loads creator info, blocks Approve until a privacy level is picked, and saves options.tiktok", async () => {
    await open9();
    await screen.findByTestId("tt-creator");
    expect(calls.some((c) => c.path === "/accounts/21/tiktok/creator-info")).toBe(true);
    const approve = screen.getByTestId("approve");
    expect(approve.title).toBe("TikTok: choose who can view this post.");
    expect(screen.getByTestId("tt-declaration")).toBeTruthy();
    fireEvent.change(screen.getByTestId("tt-privacy"), {
      target: { value: "MUTUAL_FOLLOW_FRIENDS" },
    });
    fireEvent.click(screen.getByTestId("tt-comment"));
    fireEvent.click(screen.getByTestId("save-draft"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const body = JSON.parse(calls.find((c) => c.method === "PATCH").body);
    expect(body.variants[0].options).toEqual({
      tiktok: {
        privacyLevel: "MUTUAL_FOLLOW_FRIENDS",
        allowComment: true,
        allowDuet: false,
        allowStitch: false,
        commercialContent: false,
        yourBrand: false,
        brandedContent: false,
        isAigc: false,
      },
    });
  });

  it("shows a neutral 'Waiting in TikTok inbox' notice for an inbox post", async () => {
    state.posts = [POST("published", "inbox")];
    state.account = { ...TT, tiktokPostMode: undefined };
    await open9();
    const n = await screen.findByTestId("tiktok-inbox-notice");
    expect(n.textContent).toMatch(/Waiting in TikTok inbox/);
    expect(n.className).toBe("notice warn");
  });
});

describe("Kanban TikTok inbox label", () => {
  it("says 'Waiting in TikTok inbox' instead of an error", () => {
    const card = toCard(POST("published", "inbox"), "America/Chicago");
    expect(card.inboxHint).toBe(TT_INBOX_LABEL);
    expect(card.time).toBe("Waiting in TikTok inbox");
    expect(card.warn).toBeNull();
    expect(JSON.stringify(card)).not.toMatch(/finish in the TikTok app/);
  });
});
