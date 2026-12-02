import { useEffect, useMemo, useRef, useState } from "react";
import {
  EXAMPLE_ACCOUNTS,
  EXAMPLE_BRAND,
  EXAMPLE_COPILOT,
} from "@unified-social/core/example-data";
import { api, signOut } from "../api.js";
import { go } from "../router.js";
import { Icon, PIcon, initials } from "../lib/icons.jsx";
import { useApp } from "../state/app.jsx";
import { useDemo } from "../state/demo-store.js";
import { Modal, statusDot } from "./common.jsx";
import { NewWorkspaceModal, WsMark } from "../pages/Workspaces.jsx";

export const VIEWS = [
  {
    id: "inbox",
    name: "Unified Inbox",
    ic: "inbox",
    sub: "Comments, replies & mentions across every account",
  },
  { id: "analytics", name: "Analytics", ic: "chart", sub: null },
  { id: "trends", name: "Trends", ic: "trend", sub: "What’s rising in the topics you follow" },
  { id: "influencers", name: "Influencers", ic: "users", sub: "Creators worth engaging with" },
  {
    id: "publishing",
    name: "Publishing",
    ic: "kanban",
    sub: "Every post, from AI idea to published",
  },
  {
    id: "campaigns",
    name: "Campaigns",
    ic: "target",
    sub: "Group posts into campaigns and see how they did together",
  },
];
export const MANAGE = [
  {
    id: "setup",
    name: "Setup",
    ic: "plug",
    sub: "Connect accounts with your own developer apps",
    cap: "accounts.manage",
  },
  {
    id: "accounts",
    name: "Accounts",
    ic: "users",
    sub: "Every account in this workspace, by platform",
  },
  {
    id: "workspaces",
    name: "Workspaces",
    ic: "layers",
    sub: "Separate brands or clients, each with its own accounts",
  },
  {
    id: "settings",
    name: "Settings",
    ic: "settings",
    sub: "Preferences, guardrails and example data",
    cap: "settings.global",
  },
  {
    id: "network",
    name: "Network access",
    ic: "link",
    sub: "Use Unified Social from other devices on your network, and HTTP MCP",
    cap: "network.manage",
  },
  {
    id: "users",
    name: "Users & roles",
    ic: "users",
    sub: "Who can see and change this workspace",
    cap: "users.manage",
  },
  {
    id: "tokens",
    name: "My tokens",
    ic: "key",
    sub: "Personal API and MCP tokens, limited to your role",
    cap: "person",
  },
];

/** Manage items this user may open (the server enforces the same rules). */
export const visibleManage = (app) =>
  MANAGE.filter((v) =>
    v.cap === "person" ? Boolean(app.me?.user) && !app.me?.token : !v.cap || app.can(v.cap),
  );

function useSidebarData() {
  const app = useApp();
  const d = useDemo();
  if (app.demo)
    return {
      accounts: EXAMPLE_ACCOUNTS,
      counts: { inbox: 24, publishing: d.posts.filter((p) => p.status !== "published").length },
    };
  return {
    accounts: app.liveAccounts,
    counts: {
      inbox: app.inbox?.length ?? 0,
      publishing: (app.posts ?? []).filter((p) => !["published", "cancelled"].includes(p.status))
        .length,
    },
  };
}

function Copilot() {
  const app = useApp();
  const [open, setOpen] = useState(false);
  if (app.demo)
    return (
      <div className="copilot" data-testid="copilot">
        <b>
          <span className="spark">
            <Icon n="sparkles" />
          </span>
          AI Copilot
        </b>
        <p>{EXAMPLE_COPILOT}</p>
        <button
          className="btn ai sm"
          style={{ width: "100%", justifyContent: "center" }}
          onClick={() => app.toast("Copilot is example data in this mode")}
        >
          <Icon n="sparkles" />
          Ask Copilot
        </button>
      </div>
    );
  if (!app.aiOn)
    return (
      <div className="copilot" data-testid="copilot">
        <b>
          <span className="spark">
            <Icon n="sparkles" />
          </span>
          AI Copilot
        </b>
        <p>
          In-app AI is off. Everything works without it, and agents can drive Unified Social via
          MCP.
        </p>
        {app.can("settings.global") && (
          <a
            className="btn sm"
            style={{ width: "100%", justifyContent: "center" }}
            href="#/settings/ai"
          >
            <Icon n="settings" />
            Set up AI (optional)
          </a>
        )}
      </div>
    );
  const aiDrafts = (app.inbox ?? []).filter((i) =>
    i.drafts?.some((d) => d.status === "draft" && d.created_by === "ai"),
  ).length;
  const ideas = (app.posts ?? []).filter((p) => p.status === "suggested").length;
  return (
    <div className="copilot" data-testid="copilot">
      <b>
        <span className="spark">
          <Icon n="sparkles" />
        </span>
        AI Copilot
      </b>
      <p>
        {aiDrafts} {aiDrafts === 1 ? "reply" : "replies"} drafted · {ideas} post{" "}
        {ideas === 1 ? "idea" : "ideas"} waiting for review.
      </p>
      <button
        className="btn ai sm"
        style={{ width: "100%", justifyContent: "center" }}
        onClick={() => setOpen(true)}
      >
        <Icon n="sparkles" />
        Ask Copilot
      </button>
      {open && <CopilotModal onClose={() => setOpen(false)} />}
    </div>
  );
}

function CopilotModal({ onClose }) {
  const [q, setQ] = useState("");
  const [a, setA] = useState(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal small onClose={onClose} testid="copilot-modal">
      <div className="mh">
        <span className="ai-tag">✦ AI</span>
        <h2>Ask Copilot</h2>
        <button className="iconbtn" style={{ marginLeft: "auto" }} onClick={onClose}>
          <Icon n="x" />
        </button>
      </div>
      <div className="mpad">
        <div className="fld">
          <textarea
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="What should I post this week? Which replies are urgent?"
            style={{ background: "none", border: 0, outline: 0, width: "100%", minHeight: 70 }}
          />
        </div>
        {a && <div className="notice info">{a}</div>}
        <div className="faint" style={{ fontSize: 11.5 }}>
          Copilot can explain and suggest. It cannot publish or send anything.
        </div>
      </div>
      <div className="mf">
        <div className="row" style={{ marginLeft: "auto" }}>
          <button className="btn" onClick={onClose}>
            Close
          </button>
          <button
            className="btn ai"
            disabled={!q.trim() || busy}
            onClick={async () => {
              setBusy(true);
              try {
                setA((await api("/ai/copilot", { method: "POST", body: { question: q } })).text);
              } catch (e) {
                setA(e.message);
              }
              setBusy(false);
            }}
          >
            <Icon n="sparkles" />
            {busy ? "Thinking…" : "Ask"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function Sidebar({ current }) {
  const { accounts, counts } = useSidebarData();
  const app = useApp();
  const { demo } = app;
  return (
    <aside className="side" data-testid="sidebar">
      <div className="logo">
        <div className="mark">
          <Icon n="sparkles" s={18} />
        </div>
        <div>
          <b>Unified Social</b>
          <small>local-first · your keys</small>
        </div>
      </div>
      <div className="navlbl">Workspace</div>
      <div>
        {VIEWS.map((v) => (
          <a
            key={v.id}
            className={`nav ${current === v.id ? "on" : ""}`}
            href={`#/${v.id}`}
            data-testid={`nav-${v.id}`}
          >
            <Icon n={v.ic} />
            {v.name}
            {(v.id === "inbox" || v.id === "publishing") && (
              <span className="cnt">{counts[v.id] || ""}</span>
            )}
          </a>
        ))}
      </div>
      <div className="navlbl">Connected accounts</div>
      <div>
        {accounts.map((a) => (
          <div className="acct" key={a.id} title={a.note ?? a.lastError ?? a.status}>
            <a href={demo ? "#/accounts" : `#/setup/${a.platform === "x" ? "x" : "meta"}`}>
              <PIcon p={a.platform} s={18} />
              <span className="ell">{a.handle ?? a.displayName}</span>
              <span className={`st ${statusDot(a.status)}`} />
            </a>
          </div>
        ))}
        {accounts.length === 0 && app.can("accounts.manage") && (
          <a className="acct add" href="#/setup" data-testid="connect-cta">
            <Icon n="plus" s={14} />
            Connect an account
          </a>
        )}
      </div>
      <div className="navlbl">Manage</div>
      <div className="navsub">
        {visibleManage(app).map((v) => (
          <a
            key={v.id}
            className={`nav ${current === v.id ? "on" : ""}`}
            href={`#/${v.id}`}
            data-testid={`nav-${v.id}`}
          >
            <Icon n={v.ic} />
            {v.name}
          </a>
        ))}
      </div>
      <Copilot />
    </aside>
  );
}

function SearchBox() {
  const app = useApp();
  const d = useDemo();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    const k = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        ref.current?.focus();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);
  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    const pages = [...VIEWS, ...MANAGE]
      .filter((v) => v.name.toLowerCase().includes(s))
      .map((v) => ({ k: `v${v.id}`, label: v.name, icon: v.ic, href: `#/${v.id}` }));
    const posts = (
      app.demo
        ? d.posts
        : (app.posts ?? []).map((p) => ({
            ...p,
            platforms: p.variants?.map((v) => v.platform) ?? [],
          }))
    )
      .filter((p) => p.content?.toLowerCase().includes(s))
      .slice(0, 6)
      .map((p) => ({
        k: `p${p.id}`,
        label: p.content,
        platform: p.platforms?.[0],
        icon: "kanban",
        href: `#/publishing/post/${p.id}`,
      }));
    const inbox = (app.demo ? d.threads : (app.inbox ?? []))
      .filter((t) => `${t.author} ${t.text}`.toLowerCase().includes(s))
      .slice(0, 6)
      .map((t) => ({
        k: `i${t.id}`,
        label: `${t.author ?? "?"}: ${t.text}`,
        platform: t.platform,
        icon: "inbox",
        href: `#/inbox/${t.id}`,
      }));
    return [
      ["Pages", pages],
      ["Posts", posts],
      ["Inbox", inbox],
    ].filter(([, r]) => r.length);
  }, [q, app.demo, app.posts, app.inbox, d.posts, d.threads]);
  const first = results[0]?.[1][0];
  return (
    <div className="search" data-testid="search">
      <Icon n="search" />
      <input
        ref={ref}
        value={q}
        placeholder="Search posts, people, topics…"
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && first) {
            window.location.hash = first.href.slice(1);
            setOpen(false);
          }
          if (e.key === "Escape") ref.current?.blur();
        }}
      />
      <kbd>⌘K</kbd>
      {open && q.trim() && (
        <div className="pop">
          {results.length === 0 && <div className="empty">No matches for “{q}”.</div>}
          {results.map(([h, items]) => (
            <div key={h}>
              <div className="hd">{h}</div>
              {items.map((r) => (
                <a key={r.k} className="it" href={r.href}>
                  {r.platform ? <PIcon p={r.platform} s={15} /> : <Icon n={r.icon} s={14} />}
                  <span className="ell">{r.label}</span>
                </a>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Menu({ button, children, testid }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => !ref.current?.contains(e.target) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <div className="relative" ref={ref} data-testid={testid}>
      {button(() => setOpen((o) => !o))}
      {open && (
        <div className="pop" onClick={() => setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  );
}

function useNotifications() {
  const app = useApp();
  if (app.demo)
    return [
      {
        k: "d1",
        icon: "alert",
        text: "Dev Patel’s complaint on X is marked Urgent",
        href: "#/inbox",
      },
      { k: "d2", icon: "cal", text: "3 posts are scheduled this week", href: "#/publishing" },
      { k: "d3", icon: "info", text: "Reddit API access is pending approval", href: "#/accounts" },
    ];
  const n = [];
  for (const a of app.liveAccounts)
    if (a.status === "needs_reauth" || a.status === "error")
      n.push({
        k: `a${a.id}`,
        icon: "alert",
        text: `${a.handle ?? a.displayName} needs attention: ${a.lastError ?? a.status}`,
        href: `#/setup/${a.platform === "x" ? "x" : "meta"}`,
      });
  const missed = (app.posts ?? []).filter((p) => p.status === "missed").length;
  if (missed)
    n.push({
      k: "missed",
      icon: "clock",
      text: `${missed} missed ${missed === 1 ? "post is" : "posts are"} held for your review`,
      href: "#/publishing",
    });
  const failed = (app.posts ?? []).filter((p) => p.status === "failed").length;
  if (failed)
    n.push({
      k: "failed",
      icon: "alert",
      text: `${failed} ${failed === 1 ? "post" : "posts"} failed to publish`,
      href: "#/publishing",
    });
  return n;
}

export function Topbar({ title, sub }) {
  const app = useApp();
  const notes = useNotifications();
  const [creating, setCreating] = useState(false);
  const ws = app.workspace;
  const brandName = app.demo ? EXAMPLE_BRAND.name : ws?.name || "My workspace";
  const owner = app.demo ? "Alex Rivera" : app.settings?.ownerName;
  return (
    <header className="top" data-testid="topbar">
      <h1 id="ttl">{title}</h1>
      {sub && <span className="sub">· {sub}</span>}
      <SearchBox />
      {app.demo && (
        <a
          className="badge-ex"
          href="#/settings"
          title="All names, handles, numbers and posts are made up. Turn off in Settings."
          data-testid="example-badge"
        >
          <Icon n="info" />
          Example data
        </a>
      )}
      <Menu
        testid="brand-switcher"
        button={(t) => (
          <button className="brand" onClick={t} title="Switch workspace">
            {app.demo ? <span className="bl">{EXAMPLE_BRAND.emoji}</span> : <WsMark ws={ws} />}
            {brandName}
            <span className="faint" style={{ display: "inline-flex" }}>
              <Icon n="chev" />
            </span>
          </button>
        )}
      >
        <div className="hd">Workspaces</div>
        {app.workspaces.map((w) => (
          <button
            key={w.id}
            className={`it ${w.id === ws?.id ? "on" : ""}`}
            onClick={() => w.id !== ws?.id && app.switchWorkspace(w.id)}
            data-testid={`switch-workspace-${w.id}`}
          >
            <WsMark ws={w} s={18} />
            <span className="ell" style={{ flex: 1 }}>
              {w.name}
            </span>
            <span className="faint" style={{ fontSize: 11 }}>
              {w.accounts} acct{w.accounts === 1 ? "" : "s"}
            </span>
            {w.id === ws?.id && <Icon n="check" s={14} />}
          </button>
        ))}
        {app.demo && (
          <div className="empty">
            Example data is on, so every workspace shows the same made-up brand. Turn it off in
            Settings to see each workspace’s real data.
          </div>
        )}
        <button className="it" onClick={() => setCreating(true)} data-testid="new-workspace-open">
          <Icon n="plus" s={14} />
          New workspace…
        </button>
        <a className="it" href="#/workspaces">
          <Icon n="settings" s={14} />
          Manage workspaces
        </a>
      </Menu>
      {creating && <NewWorkspaceModal onClose={() => setCreating(false)} />}
      <button
        className="iconbtn"
        onClick={app.toggleTheme}
        title="Toggle light/dark"
        data-testid="theme-toggle"
      >
        <Icon n={app.theme === "dark" ? "sun" : "moon"} />
      </button>
      <Menu
        testid="notifications"
        button={(t) => (
          <button className="iconbtn" onClick={t} title="Notifications">
            <Icon n="bell" />
            {notes.length > 0 && <span className="dot" />}
          </button>
        )}
      >
        <div className="hd">Notifications</div>
        {notes.length === 0 && <div className="empty">You’re all caught up.</div>}
        {notes.map((n) => (
          <a key={n.k} className="it" href={n.href}>
            <Icon n={n.icon} s={14} />
            <span>{n.text}</span>
          </a>
        ))}
      </Menu>
      {app.me?.user && !(app.role === "owner" && app.me.kind !== "session") ? (
        <UserMenu />
      ) : (
        <button
          className="avatar"
          style={{ background: "linear-gradient(135deg,#f59e0b,#ef4444)" }}
          title={owner ? owner : "Set your name in Settings"}
          onClick={() => go("/settings")}
        >
          {owner ? initials(owner) : <Icon n="users" s={15} />}
        </button>
      )}
    </header>
  );
}

/** Signed-in people (not the PC's owner link): who you are, your role here, tokens, sign out. */
function UserMenu() {
  const app = useApp();
  const u = app.me.user;
  return (
    <Menu
      testid="user-menu"
      button={(t) => (
        <button
          className="avatar"
          style={{ background: "linear-gradient(135deg,#f59e0b,#ef4444)" }}
          title={`${u.displayName} · ${app.roleLabel}`}
          onClick={t}
          data-testid="user-menu-open"
        >
          {initials(u.displayName)}
        </button>
      )}
    >
      <div className="hd" style={{ textTransform: "none" }}>
        <b>{u.displayName}</b> · @{u.username}
      </div>
      <div className="empty" style={{ paddingTop: 0 }}>
        {app.roleLabel} in {app.workspace?.name ?? "this workspace"}
      </div>
      <a className="it" href="#/tokens">
        <Icon n="key" s={14} />
        My tokens
      </a>
      {app.me.kind === "session" && (
        <button className="it" onClick={() => signOut()} data-testid="sign-out">
          <Icon n="arrowr" s={14} />
          Sign out
        </button>
      )}
    </Menu>
  );
}
