// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
const PAGE = {
  id: 11,
  platform: "linkedin",
  connector: "linkedin_cma",
  handle: "northwind",
  displayName: "Northwind Coffee",
  status: "connected",
  meta: { kind: "organization" },
};
const PROFILE = {
  id: 12,
  platform: "linkedin",
  connector: "linkedin",
  handle: null,
  displayName: "Alex Rivera",
  status: "connected",
  tokenExpiresAt: "2026-10-28T12:00:00Z",
  tokenExpiresSoon: true,
  reconnectBy: "2026-10-28T12:00:00Z",
  refreshable: false,
  meta: {
    kind: "person",
    limitations: ["Profile analytics need Community Management API approval."],
  },
};
const CMA_VIEW = {
  id: "linkedin_cma",
  name: "LinkedIn Pages (Community Management)",
  implemented: true,
  scopes: ["r_organization_social", "w_organization_social"],
  supportsPastedToken: false,
  supportsPastedRedirect: true,
  appFields: [
    { key: "clientId", label: "Client ID", required: true },
    { key: "clientSecret", label: "Primary Client Secret", secret: true, required: true },
    {
      key: "scopes",
      label: "Permissions your app has",
      extra: true,
      multi: true,
      options: ["r_organization_social", "w_organization_social", "rw_organization_admin"],
    },
  ],
  app: {
    configured: true,
    clientId: "86abcdefgh",
    extra: { scopes: "r_organization_social" },
    hasSecret: true,
    redirectUri: "http://localhost:4777/oauth/linkedin_cma/callback",
  },
  accounts: [],
  guide: { title: "LinkedIn Pages", summary: "s", steps: [], docs: [], prerequisites: [] },
};
const READY = (id) => ({ id, name: id, implemented: true, appConfigured: true });

let state;
let calls;
function routes(path, method) {
  if (method !== "GET") return {};
  if (path === "/workspaces") return [{ id: 1, name: "Default", color: "#7c5cff" }];
  if (path === "/settings") return SETTINGS;
  if (path === "/accounts") return state.accounts;
  if (path === "/setup/status")
    return {
      firstRun: false,
      platforms: [READY("linkedin"), READY("linkedin_cma")],
      ai: { enabled: false },
    };
  if (path === "/ai/status") return { enabled: false };
  if (path === "/setup/platforms/linkedin_cma") return CMA_VIEW;
  if (path === "/posts") return [];
  return {};
}

beforeEach(() => {
  state = { accounts: [PAGE, PROFILE] };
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
const renderAt = async (hash) => {
  window.location.hash = hash;
  render(<App />);
  await screen.findByTestId("topbar");
};

describe("LinkedIn UI", () => {
  it("Accounts shows Page and Profile rows, Needs reconnect and both add buttons", async () => {
    await renderAt("#/accounts");
    const card = await screen.findByTestId("accounts-linkedin");
    const rows = card.querySelectorAll("[data-testid=account-row]");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toMatch(/Company Page · via Community Management app/);
    expect(rows[1].textContent).toMatch(/Profile · via personal app/);
    expect(rows[1].querySelector("[data-testid=needs-reconnect]")).toBeTruthy();
    expect(rows[1].textContent).toMatch(/need Community Management API approval/);
    expect(screen.getByTestId("add-account-linkedin").textContent).toMatch(/personal profile/);
    expect(screen.getByTestId("add-account-linkedin_cma").textContent).toMatch(/Add Pages/);
  });

  it("the CMA app form saves the ticked scopes as one space-separated string", async () => {
    await renderAt("#/setup/linkedin_cma");
    const pick = await screen.findByTestId("multi-pick");
    const boxes = pick.querySelectorAll("input");
    expect(boxes[0].checked).toBe(true);
    fireEvent.click(boxes[2]);
    fireEvent.click(screen.getByText("Save app"));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    const body = JSON.parse(calls.find((c) => c.method === "PUT").body);
    expect(body.extra.scopes).toBe("r_organization_social rw_organization_admin");
  });

  it("the post modal previews LinkedIn with a fold and a link card", async () => {
    state.accounts = [PAGE];
    await renderAt("#/publishing/new");
    const long = `${"Fall menu is here. ".repeat(14)}https://northwind.example/fall`;
    fireEvent.change(await screen.findByTestId("post-content"), { target: { value: long } });
    const text = await screen.findByTestId("li-text");
    expect(text.textContent).toMatch(/see more/);
    expect(screen.getByTestId("li-card").textContent).toMatch(/northwind.example/);
    fireEvent.click(screen.getByText("see more"));
    expect(screen.getByTestId("li-text").textContent).not.toMatch(/see more/);
  });
});
