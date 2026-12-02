// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "../src/App.jsx";
import { demoStore } from "../src/state/demo-store.js";

const READ = ["workspace.read", "posts.read", "campaigns.read", "analytics.read", "inbox.read"];
const EDITOR = [...READ, "posts.create", "posts.edit", "campaigns.edit", "replies.draft"];
const ADMIN = [
  ...EDITOR,
  "posts.approve",
  "posts.schedule",
  "posts.publish",
  "posts.edit_any",
  "posts.delete",
  "posts.unschedule",
  "replies.send",
  "campaigns.delete",
  "accounts.manage",
  "workspace.settings",
  "users.manage",
];
let calls;
let me;
let session;
let health;
const user = (role) => ({
  user: { id: 2, username: "sam", displayName: "Sam Kim", isOwner: false },
  kind: "session",
  via: "lan",
  role,
  roleLabel: role[0].toUpperCase() + role.slice(1),
  capabilities: { viewer: READ, editor: EDITOR, admin: ADMIN }[role],
  token: null,
  csrf: "csrf-1",
});
const POSTS = [
  {
    id: 7,
    status: "draft",
    origin: "user",
    content: "Fall launch teaser",
    scheduled_at: null,
    updated_at: "2026-11-01T12:00:00Z",
    variants: [
      {
        id: 14,
        accountId: 14,
        platform: "x",
        text: "Fall launch teaser",
        media: [],
        validation: [],
        status: "pending",
      },
    ],
  },
];
function routes(path, method) {
  if (path === "/health") return [200, { status: "ok", via: health }];
  if (path === "/auth/session") return session ? [200, session] : [401, { error: "auth" }];
  if (path === "/auth/login") return [200, { user: user("editor").user, csrf: "csrf-new" }];
  if (path.startsWith("/auth/invites/abc123"))
    return method === "POST"
      ? [200, { user: user("editor").user, csrf: "csrf-inv" }]
      : [
          200,
          {
            kind: "invite",
            roles: [{ workspaceId: 1, workspaceName: "Default", role: "editor" }],
            expiresAt: "2026-11-07T12:00:00Z",
          },
        ];
  if (path === "/me") return [200, me];
  if (path === "/users")
    return [
      200,
      {
        workspaceId: 1,
        users: [
          {
            id: 1,
            username: "owner",
            displayName: "Alex Rivera",
            isOwner: true,
            globalRole: "owner",
            status: "active",
            roles: [],
          },
          {
            id: 4,
            username: "ada",
            displayName: "Ada Admin",
            globalRole: null,
            status: "active",
            roles: [
              { workspaceId: 1, workspaceName: "Default", role: "admin" },
              { workspaceId: 2, workspaceName: "Client B", role: "admin" },
            ],
          },
          {
            id: 3,
            username: "lee",
            displayName: "Lee Park",
            globalRole: null,
            status: "active",
            roles: [{ workspaceId: 1, workspaceName: "Default", role: "viewer" }],
          },
        ],
        workspaces: [
          { id: 1, name: "Default" },
          { id: 2, name: "Client B" },
        ],
        assignableRoles: ["viewer", "editor", "publisher"],
      },
    ];
  if (path === "/invites") return [200, []];
  if (path.startsWith("/users/3/roles/")) return [200, { ok: true }];
  if (path === "/me/tokens")
    return method === "POST"
      ? [
          201,
          {
            id: 9,
            token: "usp_test_token_once",
            name: "Claude",
            scopes: ["full"],
            status: "active",
          },
        ]
      : [200, []];
  if (path === "/workspaces")
    return [200, [{ id: 1, name: "Default", color: "#7c5cff", accounts: 0, posts: 1 }]];
  if (path === "/settings") return [200, { demoMode: false, timezone: "America/Chicago" }];
  if (path === "/setup/status") return [200, { firstRun: false, platforms: [], ai: {} }];
  if (path === "/ai/status") return [200, { enabled: false }];
  if (path === "/posts/7") return [200, POSTS[0]];
  if (path.startsWith("/posts")) return [200, POSTS];
  if (path === "/accounts")
    return [
      200,
      [{ id: 14, platform: "x", handle: "acme", displayName: "Acme", status: "connected" }],
    ];
  return [200, {}];
}

beforeEach(() => {
  calls = [];
  me = user("viewer");
  session = null;
  health = "lan";
  localStorage.clear();
  sessionStorage.clear();
  demoStore.reset();
  globalThis.fetch = vi.fn(async (url, opts = {}) => {
    const path = String(url).replace(/^\/v1/, "").split("?")[0];
    const method = opts.method ?? "GET";
    calls.push({ path, method, body: opts.body, headers: opts.headers ?? {} });
    const [status, body] = routes(path, method);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  });
  delete window.location;
  window.location = new URL("http://localhost/");
  window.location.reload = vi.fn();
});
afterEach(() => {
  cleanup();
});

describe("sign-in and invites", () => {
  it("LAN still defaults to pairing, with a sign-in link; sign-in posts and stores CSRF", async () => {
    render(<App />);
    expect(await screen.findByTestId("pair")).toBeTruthy();
    window.location.hash = "#/signin";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    fireEvent.change(await screen.findByTestId("login-username"), { target: { value: "sam" } });
    fireEvent.change(screen.getByTestId("login-password"), { target: { value: "long-password" } });
    fireEvent.click(screen.getByTestId("login-submit"));
    await waitFor(() => expect(sessionStorage.getItem("unified-social.csrf")).toBe("csrf-new"));
    expect(calls.find((c) => c.path === "/auth/login").body).toMatch(/"username":"sam"/);
  });

  it("the invite page shows the role and creates the account", async () => {
    window.location.hash = "#/invite/abc123";
    render(<App />);
    const page = await screen.findByTestId("invite");
    expect((await within(page).findByTestId("invite-role")).textContent).toMatch(
      /Default · Editor/,
    );
    fireEvent.change(screen.getByTestId("invite-username"), { target: { value: "sam" } });
    fireEvent.change(screen.getByTestId("invite-password"), { target: { value: "long-password" } });
    fireEvent.change(screen.getByTestId("invite-again"), { target: { value: "long-password" } });
    fireEvent.click(screen.getByTestId("invite-submit"));
    await waitFor(() => expect(sessionStorage.getItem("unified-social.csrf")).toBe("csrf-inv"));
  });
});

describe("role-aware UI", () => {
  it("a Viewer sees a read-only banner, no New post, no admin nav; writes carry CSRF", async () => {
    session = user("viewer");
    window.location.hash = "#/publishing";
    render(<App />);
    expect(await screen.findByTestId("read-only-banner")).toBeTruthy();
    await screen.findByTestId("view-publishing");
    expect(screen.queryByTestId("new-post")).toBeNull();
    expect(screen.queryByTestId("nav-users")).toBeNull();
    expect(screen.queryByTestId("nav-network")).toBeNull();
    expect(screen.queryByTestId("nav-settings")).toBeNull();
    expect(screen.getByTestId("nav-tokens")).toBeTruthy();
    expect(screen.getByTestId("user-menu")).toBeTruthy();
  });

  it("an Editor can create posts but not approve or delete", async () => {
    session = user("editor");
    me = user("editor");
    window.location.hash = "#/publishing/post/7";
    render(<App />);
    const modal = await screen.findByTestId("post-modal");
    expect(within(modal).getByTestId("save-draft")).toBeTruthy();
    expect(within(modal).queryByTestId("approve")).toBeNull();
    expect(within(modal).getByTestId("delete-post").disabled).toBe(true);
    expect(screen.queryByTestId("read-only-banner")).toBeNull();
  });

  it("an Admin manages roles on the Users page (PUT with the CSRF header)", async () => {
    session = user("admin");
    me = user("admin");
    window.location.hash = "#/users";
    render(<App />);
    const sel = await screen.findByTestId("role-select-lee-1");
    expect(screen.getByTestId("user-owner").textContent).toMatch(
      /Alex Rivera.*Owner \(all workspaces\)/,
    );
    expect(screen.getByTestId("assignments-ada").textContent).toMatch(/Default.*Admin/);
    expect(screen.getByTestId("assignments-ada").textContent).toMatch(/Client B.*Admin/);
    // An Admin can't change another Admin's role (shown read-only).
    expect(screen.queryByTestId("role-select-ada-1")).toBeNull();
    fireEvent.change(sel, { target: { value: "publisher" } });
    await waitFor(() => expect(calls.some((c) => c.path === "/users/3/roles/1")).toBe(true));
    const put = calls.find((c) => c.path === "/users/3/roles/1");
    expect(put.method).toBe("PUT");
    expect(put.headers["x-csrf-token"]).toBe("csrf-1");
  });

  it("My tokens shows a new token once", async () => {
    session = user("editor");
    me = user("editor");
    window.location.hash = "#/tokens";
    render(<App />);
    fireEvent.change(await screen.findByTestId("token-name"), { target: { value: "Claude" } });
    fireEvent.click(screen.getByTestId("token-submit"));
    expect((await screen.findByTestId("token-made")).textContent).toMatch(/usp_test_token_once/);
    const body = JSON.parse(calls.find((c) => c.path === "/me/tokens" && c.method === "POST").body);
    expect(body).toMatchObject({ name: "Claude", scopes: ["full"], workspaceIds: null });
    fireEvent.click(screen.getByTestId("token-limit"));
    fireEvent.change(screen.getByTestId("token-name"), { target: { value: "Narrow" } });
    fireEvent.click(screen.getByTestId("token-submit"));
    await waitFor(() =>
      expect(calls.filter((c) => c.path === "/me/tokens" && c.method === "POST").length).toBe(2),
    );
    const b2 = JSON.parse(
      calls.filter((c) => c.path === "/me/tokens" && c.method === "POST")[1].body,
    );
    expect(b2.workspaceIds).toEqual([1]);
  });

  it("an Admin adds someone to another workspace; the invite dialog has no Admin option", async () => {
    session = user("admin");
    me = user("admin");
    window.location.hash = "#/users";
    render(<App />);
    fireEvent.change(await screen.findByTestId("assign-add-lee"), { target: { value: "2" } });
    await waitFor(() => expect(calls.some((c) => c.path === "/users/3/roles/2")).toBe(true));
    expect(JSON.parse(calls.find((c) => c.path === "/users/3/roles/2").body)).toEqual({
      role: "viewer",
    });
    fireEvent.click(screen.getByTestId("invite-open"));
    const dlg = await screen.findByTestId("invite-dialog");
    expect(dlg.textContent).not.toMatch(/Admin \(all workspaces\)/);
    fireEvent.click(within(dlg).getByTestId("assign-add"));
    fireEvent.click(within(dlg).getByTestId("invite-create"));
    await waitFor(() =>
      expect(calls.some((c) => c.path === "/invites" && c.method === "POST")).toBe(true),
    );
    const inv = JSON.parse(calls.find((c) => c.path === "/invites" && c.method === "POST").body);
    expect(inv.roles).toEqual([
      { workspaceId: 1, role: "editor" },
      { workspaceId: 2, role: "viewer" },
    ]);
  });

  it("a Viewer's post window hides the campaign toggles and New campaign", async () => {
    session = user("viewer");
    window.location.hash = "#/publishing/post/7";
    render(<App />);
    const modal = await screen.findByTestId("post-modal");
    expect(within(modal).queryByTestId("new-campaign")).toBeNull();
    expect(within(modal).queryByRole("button", { pressed: true })).toBeNull();
  });

  it("someone with no workspaces sees a clear screen", async () => {
    session = { ...user("viewer"), role: null, roleLabel: null, capabilities: null };
    me = session;
    window.location.hash = "#/inbox";
    render(<App />);
    expect((await screen.findByTestId("no-workspaces")).textContent).toMatch(
      /You haven't been added to any workspaces yet/,
    );
  });

  it("the owner can delete a user after typing the username", async () => {
    session = {
      user: { id: 1, username: "owner", displayName: "Alex Rivera", isOwner: true },
      kind: "session",
      via: "local",
      role: "owner",
      roleLabel: "Owner",
      capabilities: ADMIN.concat([
        "users.global",
        "settings.global",
        "network.manage",
        "agent_keys.manage",
      ]),
      token: null,
      csrf: "csrf-1",
    };
    me = session;
    // Extend routes for DELETE
    const prev = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url, opts = {}) => {
      const path = String(url).replace(/^\/v1/, "").split("?")[0];
      const method = opts.method ?? "GET";
      calls.push({ path, method, body: opts.body, headers: opts.headers ?? {} });
      if (method === "DELETE" && path === "/users/3")
        return new Response(JSON.stringify({ id: 3, status: "deleted", formerUsername: "lee" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      return prev(url, opts);
    });
    window.location.hash = "#/users";
    render(<App />);
    fireEvent.click(await screen.findByTestId("delete-lee"));
    const dlg = await screen.findByTestId("delete-user-dialog");
    expect(dlg.textContent).toMatch(/Type.*lee.*to confirm/);
    fireEvent.change(screen.getByTestId("delete-user-confirm"), { target: { value: "lee" } });
    fireEvent.click(screen.getByTestId("delete-user-submit"));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "DELETE" && c.path === "/users/3")).toBe(true),
    );
  });
});
