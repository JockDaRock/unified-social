import { Component, useEffect, useState } from "react";
import { EXAMPLE_ACCOUNTS } from "@unified-social/core/example-data";
import { apiUrl, initToken, loadSession, signOut } from "./api.js";
import { Icon } from "./lib/icons.jsx";
import { AcceptInvite, SignIn } from "./pages/SignIn.jsx";
import { MyTokens, UsersRoles } from "./pages/Users.jsx";
import { Network, PairDevice } from "./pages/Network.jsx";
import { useHashRoute } from "./router.js";
import { AppProvider, useApp } from "./state/app.jsx";
import { MANAGE, Sidebar, Topbar, VIEWS } from "./ui/Shell.jsx";
import { Notice } from "./ui/common.jsx";
import { ConfirmHost, EmptyState, ToastHost } from "./ui/common.jsx";
import { Inbox } from "./pages/Inbox.jsx";
import { Analytics } from "./pages/Analytics.jsx";
import { Trends } from "./pages/Trends.jsx";
import { Influencers } from "./pages/Influencers.jsx";
import { Publishing } from "./pages/Publishing.jsx";
import { Campaigns } from "./pages/Campaigns.jsx";
import { Setup, SetupPlatform } from "./pages/Setup.jsx";
import { Accounts } from "./pages/Accounts.jsx";
import { AiSettings, Settings } from "./pages/Settings.jsx";
import { BrightDataSettings } from "./pages/BrightData.jsx";
import { Workspaces } from "./pages/Workspaces.jsx";

/** Resolve the hash route to { view id, element }. */
export function resolveRoute(route, app) {
  const [a, b, c] = route.parts;
  const first = !a ? (!app.demo && app.setup?.firstRun ? "setup" : "inbox") : a;
  switch (first) {
    case "inbox":
      return { id: "inbox", el: <Inbox selId={b} /> };
    case "analytics":
      return { id: "analytics", el: <Analytics sub={b} userId={c} /> };
    case "trends":
      return { id: "trends", el: <Trends /> };
    case "influencers":
      return { id: "influencers", el: <Influencers /> };
    case "publishing":
      return {
        id: "publishing",
        el: <Publishing postId={b === "new" ? "new" : b === "post" ? c : undefined} />,
      };
    case "campaigns":
      return { id: "campaigns", el: <Campaigns id={b} /> };
    case "setup":
      return {
        id: "setup",
        el:
          b === "brightdata" ? (
            <BrightDataSettings from="setup" />
          ) : b ? (
            <SetupPlatform id={b} query={route.query} key={b} />
          ) : (
            <Setup />
          ),
        ...(b === "brightdata"
          ? { title: "Bright Data", sub: "Optional paid public data for trends and creators" }
          : {}),
      };
    case "accounts":
      return { id: "accounts", el: <Accounts /> };
    case "workspaces":
      return { id: "workspaces", el: <Workspaces /> };
    case "network":
      return { id: "network", el: <Network /> };
    case "users":
      return { id: "users", el: <UsersRoles /> };
    case "tokens":
      return { id: "tokens", el: <MyTokens /> };
    case "settings":
      if (b === "brightdata")
        return {
          id: "settings",
          el: <BrightDataSettings />,
          title: "Bright Data",
          sub: "Optional paid public data for trends and creators",
        };
      return b === "ai"
        ? {
            id: "settings",
            el: <AiSettings />,
            title: "AI settings",
            sub: "Optional in-app AI with your own provider key",
          }
        : { id: "settings", el: <Settings /> };
    default:
      return {
        id: null,
        el: (
          <div className="card">
            <EmptyState
              icon="alert"
              title="Page not found"
              actions={
                <a className="btn pri" href="#/inbox">
                  Go to Inbox
                </a>
              }
            />
          </div>
        ),
        title: "Not found",
      };
  }
}

/** Keeps a crash in one screen from blanking the whole app. */
class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="card">
        <EmptyState
          icon="alert"
          title="This screen hit an error"
          actions={
            <button className="btn" onClick={() => this.setState({ error: null })}>
              Try again
            </button>
          }
        >
          {String(this.state.error.message ?? this.state.error)}
        </EmptyState>
      </div>
    );
  }
}

function Layout() {
  const app = useApp();
  const route = useHashRoute();
  if (!app.loaded)
    return (
      <div className="app">
        <aside className="side" />
        <div className="main">
          <div className="top" />
        </div>
      </div>
    );
  if (app.noWorkspace) return <NoWorkspaces />;
  const r = resolveRoute(route, app);
  const meta = [...VIEWS, ...MANAGE].find((v) => v.id === r.id);
  const n = app.demo ? EXAMPLE_ACCOUNTS.length : app.liveAccounts.length;
  const sub =
    r.sub ??
    (r.id === "analytics"
      ? n
        ? `Performance across ${n} connected account${n === 1 ? "" : "s"}`
        : "No accounts connected yet"
      : meta?.sub);
  return (
    <div className="app">
      <Sidebar current={r.id} />
      <div className="main">
        <Topbar title={r.title ?? meta?.name ?? ""} sub={sub} />
        <main className="view" id="view" data-testid={`view-${r.id ?? "missing"}`}>
          {app.readOnly && (
            <div style={{ marginBottom: 12 }}>
              <Notice testid="read-only-banner">
                You're a <b>{app.roleLabel}</b> in {app.workspace?.name ?? "this workspace"}: you
                can see everything, but changes are turned off. Ask an Admin if you need more.
              </Notice>
            </div>
          )}
          <ErrorBoundary key={`${app.workspace?.id ?? 0}:${route.path}`}>{r.el}</ErrorBoundary>
        </main>
      </div>
      <ToastHost />
      <ConfirmHost />
    </div>
  );
}

/** Signed in, but not an Admin and not added to any workspace. */
function NoWorkspaces() {
  const app = useApp();
  const u = app.me.user;
  return (
    <div className="app" style={{ gridTemplateColumns: "1fr" }}>
      <div style={{ display: "grid", placeItems: "center", height: "100vh" }}>
        <div className="card" style={{ maxWidth: 520 }} data-testid="no-workspaces">
          <EmptyState
            icon="layers"
            title="You haven't been added to any workspaces yet"
            actions={
              <>
                <button className="btn" onClick={() => app.refresh()} data-testid="no-ws-refresh">
                  <Icon n="refresh" s={13} />
                  Check again
                </button>
                {app.me.kind === "session" && (
                  <button className="btn" onClick={() => signOut()} data-testid="sign-out">
                    Sign out
                  </button>
                )}
              </>
            }
          >
            You're signed in as <b>{u.displayName}</b> (@{u.username}), but nobody has given you
            access to a workspace. Ask an Admin or the owner to add you to the workspaces you need;
            they'll appear here as soon as they do.
          </EmptyState>
        </div>
      </div>
    </div>
  );
}

function NoToken() {
  return (
    <div className="app" style={{ gridTemplateColumns: "1fr" }}>
      <div style={{ display: "grid", placeItems: "center", height: "100vh" }}>
        <div className="card" style={{ maxWidth: 520 }}>
          <EmptyState icon="key" title="Open Unified Social from its start command">
            This tab has no local session token. Run <code>unified-social start</code> (it opens the
            right URL), or <code>unified-social token --url</code> and open the link it prints.
            <div style={{ marginTop: 10 }}>
              Have a Unified Social account? <a href="#/signin">Sign in</a>
            </div>
          </EmptyState>
        </div>
      </div>
    </div>
  );
}

/** No token: on the LAN (network mode) offer pairing; on the PC explain how to open the UI. */
function Unauthed({ via }) {
  const route = useHashRoute();
  if (route.parts[0] === "invite" && route.parts[1]) return <AcceptInvite code={route.parts[1]} />;
  if (route.parts[0] !== "signin") {
    // Unchanged defaults: pairing on the LAN, the start-command hint on the PC.
    if (via === "lan") return <PairDevice signInHref="#/signin" />;
    if (via === "local") return <NoToken />;
  }
  return <SignIn via={via} />;
}

export default function App() {
  // The sign-in, invite and pairing pages render before AppProvider applies the theme.
  useState(() => {
    document.documentElement.dataset.theme ??=
      localStorage.getItem("unified-social.theme") ?? "dark";
  });
  const [token] = useState(() => Boolean(initToken()));
  // No bearer token: maybe a signed-in person (httpOnly session cookie), else sign in / pair.
  const [state, setState] = useState(token ? "authed" : null);
  const [via, setVia] = useState("local");
  useEffect(() => {
    if (token) return;
    Promise.all([
      loadSession(),
      fetch(apiUrl("/health"), { credentials: "include" })
        .then((r) => r.json())
        .then((h) => h.via ?? "local")
        .catch(() => "local"),
    ]).then(([s, v]) => {
      setVia(v);
      setState(s && !window.location.hash.startsWith("#/invite/") ? "authed" : "anon");
    });
  }, [token]);
  if (state === null) return null;
  if (state === "anon") return <Unauthed via={via} />;
  return (
    <AppProvider>
      <Layout />
    </AppProvider>
  );
}
