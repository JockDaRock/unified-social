import { Icon, PIcon } from "../lib/icons.jsx";
import { P, connectorOf } from "../lib/platforms.js";
import { useApp } from "../state/app.jsx";
import { EmptyState } from "../ui/common.jsx";
import { AccountsTable, MORE_HINT, startConnect } from "./Setup.jsx";

/**
 * Second connectors for a platform: Instagram Login next to Facebook Login, and the LinkedIn
 * Community Management app (Pages) next to the personal LinkedIn app.
 */
const ALT = {
  instagram: {
    id: "instagram_login",
    main: " (Facebook Login)",
    label: "Add with Instagram Login",
  },
  linkedin: {
    id: "linkedin_cma",
    main: " (personal profile)",
    label: "Add Pages (Community Management)",
  },
};

/** Platforms shown on this page, in order, with the connector that adds them. */
const SECTIONS = [
  { platform: "facebook", title: "Facebook Pages" },
  { platform: "instagram", title: "Instagram" },
  { platform: "x", title: "X" },
  { platform: "linkedin", title: "LinkedIn" },
  { platform: "youtube", title: "YouTube" },
  { platform: "tiktok", title: "TikTok" },
  { platform: "reddit", title: "Reddit" },
];

/** #/accounts: every account in the current workspace, grouped by platform. */
export function Accounts() {
  const app = useApp();
  const accounts = app.accounts ?? [];
  const live = accounts.filter((a) => a.status !== "disconnected");
  const conn = Object.fromEntries((app.setup?.platforms ?? []).map((p) => [p.id, p]));
  const wsName = app.workspace?.name ?? "this workspace";
  // A platform gets a section when it has accounts here or its developer app is set up.
  const sections = SECTIONS.filter(
    (s) =>
      live.some((a) => a.platform === s.platform) ||
      [connectorOf(s.platform), ALT[s.platform]?.id].some(
        (id) => id && conn[id]?.appConfigured && conn[id]?.implemented,
      ),
  );
  return (
    <div className="page" data-testid="accounts">
      {app.demo && (
        <div className="notice warn" style={{ marginBottom: 14 }}>
          <Icon n="alert" />
          <div>Example data mode is on. This page always shows your real connected accounts.</div>
        </div>
      )}
      <div className="muted" style={{ fontSize: 12.5, marginBottom: 14 }}>
        {live.length} account{live.length === 1 ? "" : "s"} in <b>{wsName}</b>. A workspace can hold
        several accounts on each platform; each one has its own token and can be disconnected on its
        own.
      </div>
      {sections.length === 0 ? (
        <div className="card">
          <EmptyState
            icon="plug"
            title="Connect an account"
            actions={
              <a className="btn pri" href="#/setup">
                <Icon n="plug" />
                Open Setup
              </a>
            }
          >
            Connect X, Facebook Pages or Instagram professional accounts with your own developer
            app. Tokens stay encrypted on this computer.
          </EmptyState>
        </div>
      ) : (
        sections.map(({ platform, title }) => {
          const isReady = (id) => conn[id]?.appConfigured && conn[id]?.implemented;
          // Instagram can also come from Instagram Login; LinkedIn Pages from the CMA app.
          const altDef = ALT[platform];
          const alt = altDef && isReady(altDef.id) ? altDef.id : null;
          const g = alt && !isReady(connectorOf(platform)) ? alt : connectorOf(platform);
          const rows = live.filter((a) => a.platform === platform);
          const ready = isReady(g);
          return (
            <div
              className="card"
              style={{ marginBottom: 14 }}
              key={platform}
              data-testid={`accounts-${platform}`}
            >
              <div className="card-h">
                <PIcon p={platform} s={18} />
                <h3>{title}</h3>
                <span className="pill">{rows.length}</span>
                <div className="r row" style={{ gap: 6 }}>
                  <a className="btn sm" href={`#/setup/${g}`}>
                    <Icon n="settings" s={13} />
                    Manage app
                  </a>
                  <button
                    className="btn sm pri"
                    disabled={!ready}
                    title={
                      ready
                        ? (MORE_HINT[g] ?? "")
                        : `Set up your ${P[platform]?.name ?? platform} developer app in Setup first.`
                    }
                    onClick={() => startConnect(g, app)}
                    data-testid={`add-account-${platform}`}
                  >
                    <Icon n="plus" s={13} />
                    {rows.length ? "Add another account" : "Add account"}
                    {alt && g !== alt ? altDef.main : ""}
                  </button>
                  {alt && g !== alt && (
                    <button
                      className="btn sm"
                      onClick={() => startConnect(alt, app)}
                      data-testid={`add-account-${alt}`}
                      title={MORE_HINT[alt]}
                    >
                      <Icon n="plus" s={13} />
                      {altDef.label}
                    </button>
                  )}
                </div>
              </div>
              {rows.length ? (
                <AccountsTable accounts={rows} onChange={app.refresh} tz={app.tz} />
              ) : (
                <EmptyState icon="users" sm title={`No ${title} accounts in ${wsName} yet`}>
                  {MORE_HINT[g]}
                </EmptyState>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}
