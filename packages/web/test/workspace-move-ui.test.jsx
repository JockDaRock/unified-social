// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
const X = {
  id: 7,
  platform: "x",
  connector: "x",
  handle: "alex",
  displayName: "Alex",
  status: "connected",
  linked: false,
  sharedWith: [],
  meta: {},
};
const WORKSPACES = [
  { id: 1, name: "Default", color: "#7c5cff", accounts: 1, posts: 3 },
  { id: 2, name: "Client B", color: "#10b981", accounts: 0, posts: 0 },
  { id: 3, name: "Client C", color: "#f59e0b", accounts: 2, posts: 1 },
];

let state;
let calls;
function routes(path, method) {
  if (method === "POST" && /\/accounts\/7\/(move|duplicate)$/.test(path))
    return { ok: true, droppedTargets: 2 };
  if (method === "DELETE") return { ok: true, unshared: true };
  if (method !== "GET") return {};
  if (path === "/workspaces") return WORKSPACES;
  if (path === "/settings") return SETTINGS;
  if (path === "/accounts") return state.accounts;
  if (path === "/setup/status")
    return {
      firstRun: false,
      platforms: [{ id: "x", name: "x", implemented: true, appConfigured: true }],
      ai: { enabled: false },
    };
  if (path === "/ai/status") return { enabled: false };
  if (path === "/posts") return [];
  if (path.startsWith("/accounts/7/transfer-preview")) {
    const q = new URLSearchParams(path.split("?")[1]);
    const to = WORKSPACES.find((w) => w.id === Number(q.get("targetWorkspaceId"))) ?? null;
    const blocked = to?.id === 3;
    return {
      mode: q.get("mode"),
      from: { id: 1, name: "Default" },
      to,
      allowed: !blocked,
      blockers: blocked
        ? [{ code: "same_account_in_target", message: "“Client C” already has this X account." }]
        : [],
      unpublishedPosts: { count: 2, posts: [] },
      costNote:
        q.get("mode") === "duplicate" ? "No extra X API cost: one shared connection." : null,
    };
  }
  return {};
}

beforeEach(() => {
  state = { accounts: [X] };
  calls = [];
  localStorage.clear();
  sessionStorage.setItem("unified-social.token", "test-token");
  demoStore.reset();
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
  window.location.hash = "";
});
const renderAccounts = async () => {
  window.location.hash = "#/accounts";
  render(<App />);
  await screen.findByTestId("topbar");
  return screen.findByTestId("accounts-x");
};

describe("Move / Duplicate to workspace", () => {
  it("Move shows the picker, the unpublished-post count and posts the target", async () => {
    const card = await renderAccounts();
    fireEvent.click(within(card).getByTestId("move-account"));
    const modal = await screen.findByTestId("transfer-modal");
    const targets = within(modal).getAllByTestId("transfer-target");
    expect(targets.map((t) => t.textContent)).toEqual([
      expect.stringMatching(/Client B/),
      expect.stringMatching(/Client C/),
    ]);
    const summary = await within(modal).findByTestId("transfer-summary");
    expect(summary.textContent).toMatch(/2 unpublished posts/);
    expect(summary.textContent).toMatch(/inbox, analytics, sync history and settings move/);
    fireEvent.click(within(modal).getByTestId("transfer-confirm"));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.path === "/accounts/7/move")).toBe(true),
    );
    const post = calls.find((c) => c.path === "/accounts/7/move");
    expect(JSON.parse(post.body)).toEqual({ targetWorkspaceId: 2 });
  });

  it("Duplicate explains the shared connection and X cost; blockers disable confirm", async () => {
    const card = await renderAccounts();
    fireEvent.click(within(card).getByTestId("duplicate-account"));
    const modal = await screen.findByTestId("transfer-modal");
    expect((await within(modal).findByTestId("transfer-cost")).textContent).toMatch(
      /No extra X API cost/,
    );
    expect(within(modal).getByTestId("transfer-confirm").disabled).toBe(false);
    fireEvent.click(within(modal).getAllByTestId("transfer-target")[1].querySelector("input"));
    expect((await within(modal).findByTestId("transfer-blocker")).textContent).toMatch(
      /already has this X account/,
    );
    expect(within(modal).getByTestId("transfer-confirm").disabled).toBe(true);
  });

  it("a shared account shows its workspaces and removes only from this one", async () => {
    state.accounts = [{ ...X, sharedWith: [{ workspaceId: 2, name: "Client B", home: false }] }];
    const card = await renderAccounts();
    expect(within(card).getByTestId("shared-pill").textContent).toMatch(/Shared with Client B/);
    const btn = within(card).getByTestId("disconnect-account");
    expect(btn.textContent).toBe("Remove from workspace");
    // The duplicate picker greys out workspaces that already have the account.
    fireEvent.click(within(card).getByTestId("duplicate-account"));
    const modal = await screen.findByTestId("transfer-modal");
    const b = within(modal).getAllByTestId("transfer-target")[0];
    expect(b.textContent).toMatch(/Already has this account/);
    expect(b.querySelector("input").disabled).toBe(true);
    fireEvent.click(within(modal).getByText("Cancel"));
    fireEvent.click(btn);
    const confirm = await screen.findByTestId("confirm");
    expect(confirm.textContent).toMatch(/stays connected in “Client B”; tokens are kept/);
    expect(confirm.textContent).toMatch(/2 unpublished posts here will drop it/);
  });
});
