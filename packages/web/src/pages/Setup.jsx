import { useState } from "react";
import { api } from "../api.js";
import { Icon, PIcon } from "../lib/icons.jsx";
import { fmtDateTime } from "../lib/format.js";
import { go } from "../router.js";
import { useApp } from "../state/app.jsx";
import { useApi } from "../state/useApi.js";
import { Copyable, EmptyState, Linkify, Notice, StatusPill } from "../ui/common.jsx";
import { TransferModal } from "./AccountTransfer.jsx";
import { PublicMediaStatus } from "../ui/media.jsx";

const ICONS = {
  meta: ["facebook", "instagram"],
  x: ["x"],
  instagram_login: ["instagram"],
  linkedin: ["linkedin"],
  linkedin_cma: ["linkedin"],
  youtube: ["youtube"],
  tiktok: ["tiktok"],
  tiktok_business: ["tiktok"],
  reddit: ["reddit"],
};
const icons = (id) => (ICONS[id] ?? []).map((p) => <PIcon key={p} p={p} s={22} />);

/** Coerce a guide field to an array so a string or missing value cannot crash the screen. */
export function asList(value) {
  if (Array.isArray(value)) return value;
  if (value == null || value === "") return [];
  return [value];
}

export function Setup() {
  const app = useApp();
  const [status, error] = useApi("/setup/status");
  if (error) return <Notice kind="bad">{error}</Notice>;
  if (!status) return <div className="faint">Loading…</div>;
  const connected = status.platforms.reduce((n, p) => n + p.connectedAccounts, 0);
  const steps = [
    [
      "Create your own developer app",
      "Free on each platform. We show you exactly where to click.",
      status.platforms.some((p) => p.appConfigured),
    ],
    [
      "Paste its keys here",
      "Stored encrypted in the local vault on this computer; they never leave it.",
      status.platforms.some((p) => p.appConfigured),
    ],
    [
      "Connect and pick accounts",
      "Approve on the platform, then choose which Pages or profiles to add.",
      connected > 0,
    ],
  ];
  return (
    <div className="page" data-testid="setup-overview">
      {app.health?.via === "lan" && (
        <div style={{ marginBottom: 14 }}>
          <Notice kind="warn" testid="setup-remote-note">
            {REMOTE_OAUTH_NOTE}
          </Notice>
        </div>
      )}
      {app.demo && (
        <div style={{ marginBottom: 14 }}>
          <Notice kind="warn">
            Example data mode is on. Setup always shows your real configuration; nothing here is
            example data.
          </Notice>
        </div>
      )}
      {status.firstRun && (
        <div
          className="card pad"
          style={{
            marginBottom: 14,
            background: "linear-gradient(160deg,rgba(124,92,255,.16),rgba(34,211,238,.06))",
          }}
        >
          <div className="row" style={{ alignItems: "flex-start", gap: 12 }}>
            <div className="logo" style={{ padding: 0 }}>
              <div className="mark">
                <Icon n="sparkles" s={18} />
              </div>
            </div>
            <div className="grow">
              <b style={{ fontSize: 15 }}>Welcome to Unified Social</b>
              <div className="muted" style={{ marginTop: 4 }}>
                Everything runs on this computer with your own API keys. Connect a platform below
                (about 10 minutes each), or turn on{" "}
                <a className="lnk" href="#/settings">
                  Example data
                </a>{" "}
                in Settings to look around first.
              </div>
            </div>
          </div>
        </div>
      )}
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-h">
          <h3>How connecting works</h3>
          <div className="r faint" style={{ fontSize: 11.5 }}>
            {connected} account{connected === 1 ? "" : "s"} connected
          </div>
        </div>
        <div className="grid3" style={{ gap: 0 }}>
          {steps.map(([t, d, done], i) => (
            <div
              key={t}
              className={`step ${done ? "done" : ""}`}
              style={{ borderBottom: 0, borderRight: i < 2 ? "1px solid var(--border)" : 0 }}
            >
              <span className="num">{done ? <Icon n="check" s={12} /> : i + 1}</span>
              <div>
                <b>{t}</b>
                <span className="muted" style={{ fontSize: 12 }}>
                  {d}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="grid3">
        {status.platforms.map((p) => (
          <a
            className="card pcard"
            href={`#/setup/${p.id}`}
            key={p.id}
            data-testid={`platform-${p.id}`}
          >
            <div className="row">
              {icons(p.id)}
              <h4 style={{ marginLeft: 4 }}>{p.name}</h4>
              <span style={{ marginLeft: "auto" }}>
                {!p.implemented ? (
                  <span className="pill">coming soon</span>
                ) : p.needsAttention > 0 ? (
                  <span className="pill warn">{p.needsAttention} need attention</span>
                ) : p.connectedAccounts > 0 ? (
                  <span className="pill ok">{p.connectedAccounts} connected</span>
                ) : p.appConfigured ? (
                  <span className="pill info">ready to connect</span>
                ) : (
                  <span className="pill">not set up</span>
                )}
              </span>
            </div>
            <div className="muted" style={{ fontSize: 12 }}>
              {p.connectedAccounts > 0
                ? `${p.connectedAccounts} account${p.connectedAccounts > 1 ? "s" : ""} connected.`
                : p.appConfigured
                  ? "App keys saved. Connect your account next."
                  : p.implemented
                    ? "Create a developer app and paste its keys."
                    : "The guide is ready; the connector arrives in a later build."}
            </div>
            <span className="cta">{p.appConfigured ? "Manage" : "Set up"} →</span>
          </a>
        ))}
        <a className="card pcard" href="#/settings/ai" data-testid="platform-ai">
          <div className="row">
            <span className="spark">
              <Icon n="sparkles" s={20} />
            </span>
            <h4 style={{ marginLeft: 4 }}>AI assistant</h4>
            <span style={{ marginLeft: "auto" }}>
              {status.ai.enabled ? (
                <span className="pill ok">on</span>
              ) : (
                <span className="pill">optional</span>
              )}
            </span>
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            {status.ai.enabled
              ? "Suggested replies, ideas and summaries are on."
              : "Off. The app works fully without it, and your own agent can drive drafts via MCP."}
          </div>
          <span className="cta">Configure →</span>
        </a>
        <a className="card pcard" href="#/setup/brightdata" data-testid="platform-brightdata">
          <div className="row">
            {["tiktok", "reddit", "linkedin", "facebook"].map((p) => (
              <PIcon key={p} p={p} s={22} />
            ))}
            <h4 style={{ marginLeft: 4 }}>Bright Data</h4>
            <span style={{ marginLeft: "auto" }}>
              {status.brightdata?.enabled ? (
                <span className="pill ok">on</span>
              ) : status.brightdata?.hasApiKey ? (
                <span className="pill info">key saved</span>
              ) : (
                <span className="pill">optional · paid</span>
              )}
            </span>
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            {status.brightdata?.enabled
              ? "Public TikTok, Reddit, LinkedIn and Facebook data is available for Trends and Influencers."
              : "Off. Adds public TikTok, Reddit, LinkedIn and Facebook data to Trends and Influencers with your own key (billed per record)."}
          </div>
          <span className="cta">{status.brightdata?.hasApiKey ? "Manage" : "Set up"} →</span>
        </a>
      </div>
    </div>
  );
}

function AppForm({ platform, onSaved }) {
  const app = useApp();
  const fields = platform.appFields;
  const [values, setValues] = useState(() => ({
    clientId: platform.app.clientId ?? "",
    clientSecret: "",
    ...platform.app.extra,
  }));
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setValues((s) => ({ ...s, [k]: v }));
  async function save(e) {
    e.preventDefault();
    const extra = {};
    for (const f of fields.filter((f) => f.extra)) extra[f.key] = values[f.key] ?? null;
    const body = { clientId: values.clientId, extra };
    if (values.clientSecret) body.clientSecret = values.clientSecret;
    setBusy(true);
    try {
      await api(`/developer-apps/${platform.id}`, { method: "PUT", body });
      app.toast("Saved. The secret is encrypted in the local vault.", "ok");
      set("clientSecret", "");
      onSaved();
    } catch (err) {
      app.toast(err.message, "bad");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="form" onSubmit={save} data-testid="app-form">
      {fields.map((f) => (
        <div key={f.key}>
          <div className="flbl">
            {f.label}
            {f.required && " *"}
          </div>
          {f.multi ? (
            <MultiPick
              options={f.options}
              value={values[f.key] ?? ""}
              onChange={(v) => set(f.key, v)}
            />
          ) : (
            <div className="fld">
              <Icon n={f.secret ? "key" : "settings"} />
              {f.options ? (
                <select value={values[f.key] ?? ""} onChange={(e) => set(f.key, e.target.value)}>
                  <option value="">(default)</option>
                  {f.options.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type={f.secret ? "password" : "text"}
                  autoComplete="off"
                  value={values[f.key] ?? ""}
                  placeholder={
                    f.secret && platform.app.hasSecret
                      ? "•••••••• stored (leave blank to keep)"
                      : ""
                  }
                  onChange={(e) => set(f.key, e.target.value)}
                />
              )}
            </div>
          )}
          {f.help && <div className="help">{f.help}</div>}
        </div>
      ))}
      <div className="row">
        <button type="submit" className="btn pri" disabled={busy}>
          <Icon n="check" />
          Save app
        </button>
        {platform.app.hasSecret && (
          <button
            type="button"
            className="btn"
            onClick={async () => {
              const ok = await app.confirm({
                title: "Remove the stored secret?",
                body: "Connected accounts keep working until their tokens need refreshing.",
                ok: "Remove",
                danger: true,
              });
              if (!ok) return;
              await api(`/developer-apps/${platform.id}`, {
                method: "PUT",
                body: { clientId: values.clientId, clientSecret: null },
              }).catch((e) => app.toast(e.message, "bad"));
              onSaved();
            }}
          >
            Remove stored secret
          </button>
        )}
      </div>
    </form>
  );
}

/** Checkbox list for a multi-value app field (stored space-separated, e.g. OAuth scopes). */
function MultiPick({ options, value, onChange }) {
  const on = new Set(
    String(value)
      .split(/[\s,]+/)
      .filter(Boolean),
  );
  const toggle = (o) => {
    const next = new Set(on);
    if (next.has(o)) next.delete(o);
    else next.add(o);
    onChange(options.filter((x) => next.has(x)).join(" "));
  };
  return (
    <div className="multipick" data-testid="multi-pick">
      {options.map((o) => (
        <label key={o} className={on.has(o) ? "on" : ""}>
          <input type="checkbox" checked={on.has(o)} onChange={() => toggle(o)} />
          <code>{o}</code>
        </label>
      ))}
    </div>
  );
}

/**
 * Start the platform's OAuth login for the current workspace. Same tab, so the session token
 * survives the round trip; the callback lands on #/setup/<id>?discovery=…&workspace=….
 */
export const REMOTE_OAUTH_NOTE =
  "You are using Unified Social from another device. Connecting an account (the platform sign-in) only works on the PC running Unified Social, because the sign-in must return to localhost there. Open Setup on the PC to connect; everything else works from here.";

export async function startConnect(id, app) {
  if (app.health?.via === "lan") {
    app.toast(
      "Connect accounts on the PC: platform sign-ins must return to localhost there.",
      "bad",
    );
    return;
  }
  try {
    const { authorizeUrl } = await api(`/oauth/${id}/start`, { method: "POST" });
    window.location.assign(authorizeUrl);
  } catch (e) {
    app.toast(e.message, "bad");
  }
}

/** Start OAuth tied to an existing account so the callback updates that row in place. */
export async function startReconnect(a, app) {
  if (app.health?.via === "lan") {
    app.toast(
      "Reconnect accounts on the PC: platform sign-ins must return to localhost there.",
      "bad",
    );
    return;
  }
  try {
    const { authorizeUrl } = await api(`/oauth/${a.connector || a.platform}/reconnect`, {
      method: "POST",
      body: { accountId: a.id },
    });
    window.location.assign(authorizeUrl);
  } catch (e) {
    app.toast(e.message, "bad");
  }
}

function Discovery({ id, onDone }) {
  const [disc, error] = useApi(`/oauth/discoveries/${id}`);
  if (error) return <Notice kind="bad">{error}</Notice>;
  if (!disc) return <div className="faint">Loading discovered accounts…</div>;
  return <DiscoveryPicker id={id} disc={disc} onDone={onDone} />;
}

/** Hints for getting more accounts into the next login. */
export const MORE_HINT = {
  meta: "Missing a Page or Instagram account? Connect again and choose “Edit settings” (or “Edit access”) in the Facebook dialog to share more Pages; every Page you share shows up here.",
  x: "X signs in one account per login. To add another, switch to that account on x.com (or log out there) and press Connect again.",
  instagram_login:
    "Instagram signs in one account per login. To add another, press Connect again and sign in with the other account when Instagram asks.",
  linkedin:
    "This app connects the LinkedIn member who signs in (your personal profile). For Company Pages, set up the separate “LinkedIn Pages (Community Management)” app in Setup.",
  linkedin_cma:
    "Every Page where you are an approved administrator shows up after one sign-in. Missing a Page? Ask a Page admin to make you an Administrator (Page > Admin tools > Manage admins), then connect again.",
};

function DiscoveryPicker({ id, disc, onDone }) {
  const app = useApp();
  const selectable = disc.accounts.filter((a) => a.selectable !== false);
  const [picked, setPicked] = useState(() => new Set(selectable.map((a) => a.index)));
  const [busy, setBusy] = useState(false);
  const toggle = (i) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(i)) n.delete(i);
      else n.add(i);
      return n;
    });
  const wsName = app.workspace?.name ?? "this workspace";
  const allOn = selectable.length > 0 && selectable.every((a) => picked.has(a.index));
  return (
    <div
      className="card"
      style={{ marginBottom: 14, borderColor: "rgba(124,92,255,.55)" }}
      data-testid="discovery"
    >
      <div className="card-h">
        <h3>Choose accounts to connect</h3>
        <span className="faint" style={{ fontSize: 12 }}>
          to <b>{wsName}</b> · {disc.accounts.length} found
        </span>
        {selectable.length > 1 && (
          <div className="r">
            <button
              className="btn sm"
              onClick={() => setPicked(new Set(allOn ? [] : selectable.map((a) => a.index)))}
              data-testid="discovery-all"
            >
              {allOn ? "Select none" : "Select all"}
            </button>
          </div>
        )}
      </div>
      {disc.warnings?.map((w, i) => (
        <div className="pad" key={i} style={{ paddingBottom: 0 }}>
          <Notice kind="warn">{w}</Notice>
        </div>
      ))}
      {disc.accounts.length === 0 && (
        <EmptyState icon="users" sm title="No accounts found">
          Check that you granted access to your accounts (Pages, profiles) during login.
        </EmptyState>
      )}
      {disc.accounts.map((a) => (
        <label
          className={`pick ${a.selectable === false ? "off" : ""}`}
          key={a.index}
          data-testid="discovery-account"
        >
          <input
            type="checkbox"
            checked={picked.has(a.index)}
            disabled={a.selectable === false}
            onChange={() => toggle(a.index)}
          />
          <PIcon p={a.platform} s={20} />
          <div className="grow">
            <b>{a.displayName ?? a.handle}</b>
            {a.handle && a.displayName && <span className="faint"> @{a.handle}</span>}
            {a.warnings?.map((w, i) => (
              <div className="faint" style={{ fontSize: 11.5 }} key={i}>
                ⚠ {w}
              </div>
            ))}
            {a.otherConnector && (
              <div className="faint" style={{ fontSize: 11.5 }}>
                Already connected through “{a.otherConnector.name}”. Connect each account with one
                connector only: disconnect it there first.
              </div>
            )}
            {a.connectedElsewhere && (
              <div className="faint" style={{ fontSize: 11.5 }}>
                Already connected in “{a.connectedElsewhere.workspaceName}”. To use it here, open
                Accounts in that workspace and choose “Duplicate to workspace…” (or “Move to
                workspace…”).
              </div>
            )}
            {a.linkToExisting && (
              <div className="faint" style={{ fontSize: 11.5 }}>
                Will attach comments and insights to the existing TikTok account
                {a.linkToExisting.handle ? ` @${a.linkToExisting.handle}` : ""}. Draft publishing
                stays on the Login Kit connection.
              </div>
            )}
          </div>
          {a.alreadyConnected && <span className="pill">already connected · will update</span>}
          {a.linkToExisting && !a.alreadyConnected && (
            <span className="pill">link to existing @{a.linkToExisting.handle}</span>
          )}
          {a.connectedElsewhere && (
            <span className="pill warn">in “{a.connectedElsewhere.workspaceName}”</span>
          )}
          {a.otherConnector && <span className="pill warn">via {a.otherConnector.name}</span>}
        </label>
      ))}
      <div className="pad">
        <div className="row" style={{ flexWrap: "wrap", gap: 10 }}>
          <button
            className="btn pri"
            disabled={picked.size === 0 || busy}
            data-testid="discovery-connect"
            onClick={async () => {
              setBusy(true);
              try {
                await api(`/oauth/discoveries/${id}/connect`, {
                  method: "POST",
                  body: { indexes: [...picked] },
                });
                app.toast(
                  `Connected ${picked.size} account${picked.size > 1 ? "s" : ""} to ${wsName}`,
                  "ok",
                );
                onDone();
              } catch (e) {
                app.toast(e.message, "bad");
              }
              setBusy(false);
            }}
          >
            <Icon n="plug" />
            Connect {picked.size} account{picked.size === 1 ? "" : "s"} to {wsName}
          </button>
        </div>
        {MORE_HINT[disc.connector ?? id] && (
          <div className="help" style={{ marginTop: 8 }}>
            {MORE_HINT[disc.connector ?? id]}
          </div>
        )}
      </div>
    </div>
  );
}

export function AccountsTable({ accounts, onChange, tz }) {
  return (
    <table className="t" data-testid="accounts-table">
      <thead>
        <tr>
          <th>Account</th>
          <th>Status</th>
          <th>Token</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {accounts.map((a) => (
          <AccountRow key={a.id} a={a} onChange={onChange} tz={tz} />
        ))}
      </tbody>
    </table>
  );
}

const linkedinKind = (a) => {
  const kind = a.meta?.kind === "person" ? "Profile" : "Company Page";
  const via = a.connector === "linkedin_cma" ? "Community Management app" : "personal app";
  return `${a.handle ? " · " : ""}${kind} · via ${via}`;
};

/**
 * TikTok downloads Business API videos from this Unified Social's public media links, so the
 * links' domain must be a verified URL property on the TikTok for Business app. Add it (TikTok
 * returns a DNS TXT value), then check it after the TXT record is in place.
 */
function TikTokUrlProperty() {
  const app = useApp();
  const [domain, setDomain] = useState(() => window.location.hostname);
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async (action) => {
    setBusy(true);
    try {
      const out = await api("/tiktok-business/url-property", {
        method: "POST",
        body: { action, url: domain.trim(), propertyType: 1 },
      });
      setInfo(out);
      if (action === "verify")
        app.toast(
          out.status === 1 ? "TikTok verified the domain" : "TikTok hasn't verified the domain yet",
          out.status === 1 ? "ok" : "bad",
        );
    } catch (err) {
      app.toast(err.message, "bad");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div style={{ marginTop: 4 }} data-testid="tiktok-url-property">
      <div className="faint">
        TikTok downloads the video from this app's public media links. Their domain must be a
        verified URL property on your TikTok for Business app.
      </div>
      <div className="row" style={{ gap: 6, marginTop: 3 }}>
        <input
          className="inp"
          style={{ fontSize: 11.5, padding: "2px 6px", width: 180 }}
          value={domain}
          aria-label="Media domain"
          onChange={(e) => setDomain(e.target.value)}
        />
        <button className="btn sm" disabled={busy || !domain.trim()} onClick={() => run("add")}>
          Add domain
        </button>
        <button className="btn sm" disabled={busy || !domain.trim()} onClick={() => run("verify")}>
          Check verification
        </button>
      </div>
      {info && (
        <div className="faint" style={{ marginTop: 3 }} data-testid="tiktok-url-property-info">
          {info.status === 1
            ? "Verified."
            : "Pending: add a DNS TXT record on " +
              info.url +
              " with this value, then Check verification: "}
          {info.status !== 1 && info.signature && <code>{info.signature}</code>}
        </div>
      )}
    </div>
  );
}

/** TikTok posting mode: inbox drafts (default), Direct Post or Business API (public). */
function TikTokModeControl({ a, busy, act }) {
  const pm = a.tiktokPostMode ?? { mode: "inbox", requested: "inbox", fallback: false };
  return (
    <div style={{ marginTop: 4, fontSize: 11.5 }} data-testid="tiktok-mode">
      <label className="row" style={{ gap: 6 }}>
        <span className="faint">Posting:</span>
        <select
          className="inp"
          style={{ fontSize: 11.5, padding: "2px 6px" }}
          value={pm.requested}
          disabled={!!busy}
          data-testid="tiktok-mode-select"
          onChange={(e) =>
            act(
              "mode",
              () =>
                api(`/accounts/${a.id}/settings`, {
                  method: "PATCH",
                  body: { tiktokPostMode: e.target.value },
                }),
              e.target.value === "direct"
                ? "TikTok account switched to Direct Post"
                : e.target.value === "business"
                  ? "TikTok account switched to Business API (public)"
                  : "TikTok account switched to inbox drafts",
            )
          }
        >
          <option value="inbox">Inbox drafts (finish in TikTok)</option>
          <option value="direct">Direct Post</option>
          <option value="business">Business API (public)</option>
        </select>
      </label>
      {pm.fallback && (
        <div
          className="faint"
          style={{ marginTop: 3, color: "var(--warn)" }}
          data-testid="tiktok-mode-fallback"
        >
          ⚠ {pm.message}
        </div>
      )}
      {pm.mode === "direct" && (
        <div className="faint" style={{ marginTop: 3 }}>
          Until TikTok audits this app, Direct Post works only while the TikTok account is private,
          and posts are visible to the creator only.
        </div>
      )}
      {pm.requested === "business" && (
        <div style={{ marginTop: 3 }}>
          {pm.mode === "business" && (
            <div className="faint">
              Approved posts publish publicly through the TikTok Accounts API.
            </div>
          )}
          <button
            className="btn sm"
            style={{ marginTop: 3 }}
            disabled={!!busy}
            data-testid="tiktok-business-check"
            onClick={() =>
              act(
                "bizcheck",
                () => api(`/accounts/${a.id}/tiktok/business-check`, { method: "POST" }),
                "Checked the TikTok Accounts API permissions",
              )
            }
          >
            Check permissions
          </button>
          <TikTokUrlProperty />
        </div>
      )}
    </div>
  );
}

function AccountRow({ a, onChange, tz }) {
  const app = useApp();
  const [busy, setBusy] = useState(null);
  const [transfer, setTransfer] = useState(null); // "move" | "duplicate"
  const shared = (a.sharedWith ?? []).length > 0;
  const live = a.status !== "disconnected";
  const act = async (label, fn, okMsg) => {
    setBusy(label);
    try {
      const r = await fn();
      if (r?.ok === false) app.toast(r.detail ?? "Unhealthy", "bad");
      else if (okMsg) app.toast(okMsg, "ok");
    } catch (e) {
      app.toast(e.message, "bad");
    }
    setBusy(null);
    onChange();
  };
  return (
    <tr data-testid="account-row">
      <td>
        <div className="row">
          <PIcon p={a.platform} s={22} />
          <div>
            <b>{a.displayName ?? a.handle}</b>
            {(a.handle || a.platform === "linkedin") && (
              <div className="faint" style={{ fontSize: 11.5 }}>
                {a.handle && `@${a.handle}`}
                {a.connector === "instagram_login" && " · via Instagram Login"}
                {a.platform === "linkedin" && linkedinKind(a)}
              </div>
            )}
            {shared && (
              <span
                className="pill info"
                style={{ marginTop: 4 }}
                data-testid="shared-pill"
                title={a.linked ? "Shared into this workspace" : "Also used in other workspaces"}
              >
                <Icon n="layers" s={11} />
                Shared with {a.sharedWith.map((m) => m.name).join(", ")}
              </span>
            )}
            {a.meta?.limitations?.length > 0 && (
              <div className="faint" style={{ fontSize: 11.5 }} data-testid="limitations">
                {a.meta.limitations.map((l, i) => (
                  <div key={i}>⚠ {l}</div>
                ))}
              </div>
            )}
            {a.platform === "tiktok" && live && <TikTokModeControl a={a} busy={busy} act={act} />}
          </div>
        </div>
      </td>
      <td>
        <StatusPill status={a.status} />
        {a.tokenExpiresSoon && a.status !== "needs_reauth" && (
          <span className="pill warn" style={{ marginLeft: 6 }} data-testid="needs-reconnect">
            Needs reconnect
          </span>
        )}
        {a.lastError && (
          <div
            className="down"
            style={{ fontSize: 11.5, fontWeight: 500, marginTop: 3 }}
            data-testid={a.status === "needs_reauth" ? "reconnect-reason" : undefined}
          >
            {a.status === "needs_reauth" && <strong>Needs reconnect: </strong>}
            {a.lastError}
          </div>
        )}
        {a.status === "needs_reauth" &&
          a.platform === "youtube" &&
          !/Testing/.test(a.lastError ?? "") && (
            <div
              className="faint"
              style={{ fontSize: 11.5, marginTop: 3 }}
              data-testid="youtube-testing-hint"
            >
              If this keeps happening about every 7 days, the Google OAuth app is probably still in
              Testing, where Google expires refresh tokens after 7 days. Publish it (Google Auth
              Platform &gt; Audience &gt; Publish app), then reconnect once.
            </div>
          )}
      </td>
      <td className="faint" style={{ fontSize: 11.5 }}>
        {a.tokenExpiresAt ? `expires ${fmtDateTime(a.tokenExpiresAt, tz)}` : "no expiry"}
        {a.reconnectBy && !a.refreshable && (
          <div>no refresh token: reconnect before it expires</div>
        )}
        <div>checked {a.lastHealthAt ? fmtDateTime(a.lastHealthAt, tz) : "never"}</div>
      </td>
      <td>
        <div className="row" style={{ justifyContent: "flex-end", flexWrap: "wrap" }}>
          {live && a.platform === "youtube" && app.can("accounts.manage") && (
            <button
              className={a.status === "needs_reauth" ? "btn sm pri" : "btn sm"}
              disabled={!!busy}
              data-testid="reconnect-account"
              onClick={() => startReconnect(a, app)}
            >
              <Icon n="plug" s={13} />
              {busy === "reconnect" ? "Opening…" : "Reconnect"}
            </button>
          )}
          <button
            className="btn sm"
            disabled={!!busy}
            onClick={() =>
              act("health", () => api(`/accounts/${a.id}/health`, { method: "POST" }), "Healthy")
            }
          >
            <Icon n="refresh" s={13} />
            {busy === "health" ? "Checking…" : "Check"}
          </button>
          {(a.hasRefreshToken || a.refreshable) && (
            <button
              className="btn sm"
              disabled={!!busy}
              onClick={() =>
                act(
                  "refresh",
                  () => api(`/accounts/${a.id}/refresh`, { method: "POST" }),
                  "Token refreshed",
                )
              }
            >
              <Icon n="key" s={13} />
              Refresh token
            </button>
          )}
          {live && (
            <>
              <button
                className="btn sm"
                disabled={!!busy}
                onClick={() => setTransfer("move")}
                data-testid="move-account"
                title="Move to workspace…"
              >
                <Icon n="arrowr" s={13} />
                Move to workspace…
              </button>
              <button
                className="btn sm"
                disabled={!!busy}
                onClick={() => setTransfer("duplicate")}
                data-testid="duplicate-account"
                title="Duplicate to workspace…"
              >
                <Icon n="copy" s={13} />
                Duplicate to workspace…
              </button>
            </>
          )}
          <button
            className="btn sm"
            style={{ color: "#f87171" }}
            disabled={!!busy}
            data-testid="disconnect-account"
            onClick={async () => {
              const who = a.handle ?? a.displayName;
              if (shared) {
                let n = 0;
                try {
                  n = (await api(`/accounts/${a.id}/transfer-preview?mode=remove`)).unpublishedPosts
                    .count;
                } catch {
                  /* the confirm still explains what happens */
                }
                const others = a.sharedWith.map((m) => `“${m.name}”`).join(", ");
                const ok = await app.confirm({
                  title: `Remove ${who} from “${app.workspace?.name}”?`,
                  body:
                    `It stays connected in ${others}; tokens are kept and nothing is revoked.` +
                    (n
                      ? ` ${n} unpublished post${n === 1 ? "" : "s"} here will drop it as a target.`
                      : ""),
                  ok: "Remove from workspace",
                  danger: true,
                });
                if (ok)
                  act(
                    "disconnect",
                    () => api(`/accounts/${a.id}`, { method: "DELETE" }),
                    "Removed from this workspace",
                  );
                return;
              }
              const ok = await app.confirm({
                title: `Disconnect ${who}?`,
                body: "Local tokens are deleted; history is kept.",
                ok: "Disconnect",
                danger: true,
              });
              if (ok)
                act(
                  "disconnect",
                  () => api(`/accounts/${a.id}`, { method: "DELETE" }),
                  "Disconnected",
                );
            }}
          >
            {shared ? "Remove from workspace" : "Disconnect"}
          </button>
        </div>
        {transfer && (
          <TransferModal
            a={a}
            mode={transfer}
            onClose={() => setTransfer(null)}
            onDone={onChange}
          />
        )}
      </td>
    </tr>
  );
}

function XUsage() {
  const [u] = useApi("/usage?provider=x");
  if (!u) return null;
  const pctUsed = u.capUsd ? Math.min(100, (u.monthToDateUsd / u.capUsd) * 100) : 0;
  return (
    <div className="card pad" data-testid="x-usage">
      <div className="flbl">X spend this month (estimate)</div>
      <div className="row" style={{ alignItems: "baseline" }}>
        <b style={{ fontSize: 20 }}>${u.monthToDateUsd.toFixed(3)}</b>
        <span className="faint">of ${u.capUsd ?? "∞"} cap</span>
        {u.blocked > 0 && <span className="pill warn">{u.blocked} blocked</span>}
      </div>
      <div className="score" style={{ marginTop: 8 }}>
        <div className="bar" style={{ width: "100%" }}>
          <i style={{ width: `${pctUsed}%` }} />
        </div>
      </div>
      <div className="help">
        {u.note} Change the cap in{" "}
        <a className="lnk" href="#/settings">
          Settings
        </a>
        .
      </div>
    </div>
  );
}

export function SetupPlatform({ id, query }) {
  const app = useApp();
  const [p, error, reload] = useApi(`/setup/platforms/${id}`);
  const igLike = id === "meta" || id === "instagram_login";
  const [pubMedia] = useApi(igLike ? "/media/public-links" : null);
  const [pasted, setPasted] = useState("");
  const [pastedUrl, setPastedUrl] = useState("");
  if (error) return <Notice kind="bad">{error}</Notice>;
  if (!p) return <div className="faint">Loading…</div>;
  const g = p.guide;
  const accounts = p.accounts.filter((a) => a.status !== "disconnected");
  const reloadAll = () => {
    reload();
    app.refresh();
  };
  const connect = () => startConnect(id, app);
  const step = (n, done, title, children) => (
    <div className="card" style={{ marginBottom: 14 }}>
      <div className="card-h">
        <span className={`step ${done ? "done" : ""}`} style={{ padding: 0, border: 0 }}>
          <span className="num">{done ? <Icon n="check" s={12} /> : n}</span>
        </span>
        <h3>{title}</h3>
      </div>
      <div className="pad">{children}</div>
    </div>
  );
  return (
    <div className="page" data-testid={`setup-${id}`}>
      <div className="page-h">
        <a className="btn sm" href="#/setup">
          ← Setup
        </a>
        {icons(id)}
        <h2>{g.title}</h2>
        {!p.implemented && <span className="pill">coming soon</span>}
      </div>
      <p className="muted" style={{ marginBottom: 14, maxWidth: 820 }}>
        {g.summary ?? g.intro}
      </p>
      {igLike && pubMedia && (
        <div style={{ marginBottom: 14, maxWidth: 820 }}>
          <PublicMediaStatus status={pubMedia} />
        </div>
      )}
      {query.error && (
        <div style={{ marginBottom: 14 }}>
          <Notice kind="bad">Connection failed: {query.error}</Notice>
        </div>
      )}
      {query.reconnected && (
        <div style={{ marginBottom: 14 }}>
          <Notice kind="ok" testid="reconnect-success">
            Account reconnected. Tokens were updated in place; posts, analytics and history are
            unchanged.
          </Notice>
        </div>
      )}
      {query.discovery && (
        <Discovery
          id={query.discovery}
          onDone={() => {
            go(`/setup/${id}`);
            reloadAll();
          }}
        />
      )}
      <div className="grid2">
        <div>
          <div className="card" style={{ marginBottom: 14 }}>
            <div className="card-h">
              <h3>Create your developer app</h3>
              <div className="r faint" style={{ fontSize: 11.5 }}>
                about 10 minutes
              </div>
            </div>
            {g.accountTypes && (
              <div
                className="pad"
                style={{ borderBottom: "1px solid var(--border)" }}
                data-testid="account-types"
              >
                <Notice kind="warn">
                  <b>{g.accountTypes.title}.</b> <Linkify text={g.accountTypes.body} />
                </Notice>
              </div>
            )}
            {asList(g.prerequisites).length > 0 && (
              <div className="pad" style={{ borderBottom: "1px solid var(--border)" }}>
                <div className="flbl">Before you start</div>
                <ul className="list-plain">
                  {asList(g.prerequisites).map((t, i) => (
                    <li key={i}>
                      <Linkify text={t} />
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="steps">
              {asList(g.steps).map((s, i) => (
                <div className="step" key={i}>
                  <span className="num">{i + 1}</span>
                  <div>
                    <b>{s.title}</b>
                    <span className="muted">
                      <Linkify text={s.body} />
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="card pad" style={{ marginBottom: 14 }}>
            <div className="flbl">Permissions requested</div>
            <div className="scopes">
              {asList(p.scopes).map((s) => (
                <code key={s}>{typeof s === "string" ? s : (s?.scope ?? String(s))}</code>
              ))}
            </div>
            <div className="flbl" style={{ marginTop: 14 }}>
              Official docs
            </div>
            <ul className="list-plain">
              {asList(g.docs).map((d) => (
                <li key={d}>
                  <a className="lnk" href={d} target="_blank" rel="noreferrer">
                    {d}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>
        <div>
          {step(
            1,
            p.app.configured,
            "Register this redirect URI",
            <>
              <Copyable value={p.app.redirectUri} />
              <div className="help">
                {p.redirectTrailingSlash
                  ? "Register it exactly as shown, including the trailing slash."
                  : "Register it exactly as shown, with no trailing slash."}
              </div>
              {p.publicRedirectUri && (
                <div style={{ marginTop: 8 }} data-testid="public-redirect">
                  <div className="help">
                    To connect from your internet address too, also register:
                  </div>
                  <Copyable value={p.publicRedirectUri} />
                </div>
              )}
              {p.redirectNote && (
                <div className="help" data-testid="redirect-note">
                  <Linkify text={p.redirectNote} />
                </div>
              )}
              {p.httpsListener?.status === "failed" && (
                <div style={{ marginTop: 8 }}>
                  <Notice kind="warn">
                    The local https listener could not start ({p.httpsListener.error}). Another
                    program may be using that port. Connecting still works: use “Paste the
                    redirected URL” below.
                  </Notice>
                </div>
              )}
            </>,
          )}
          {step(
            2,
            p.app.configured,
            "Paste your app keys",
            <AppForm platform={p} onSaved={reloadAll} key={p.app.updatedAt ?? "new"} />,
          )}
          {step(
            3,
            accounts.length > 0,
            "Connect",
            <>
              {!p.implemented && (
                <div style={{ marginBottom: 10 }}>
                  <Notice kind="warn">
                    The connection flow for this platform is not available in this build yet.
                  </Notice>
                </div>
              )}
              <button
                className="btn pri"
                disabled={!p.app.configured || !p.implemented}
                onClick={connect}
                data-testid="connect"
              >
                <Icon n="plug" />
                {accounts.length > 0 ? "Add another account" : `Connect with ${p.name}`}
              </button>
              {accounts.length > 0 && MORE_HINT[id] && <div className="help">{MORE_HINT[id]}</div>}
              {!p.app.configured && p.implemented && (
                <div className="help">Save your app keys first.</div>
              )}
              {p.supportsPastedToken && (
                <details style={{ marginTop: 12 }}>
                  <summary>Redirect not working? Paste a token instead</summary>
                  <div className="help" style={{ marginBottom: 8 }}>
                    <Linkify text={g.fallback} />
                  </div>
                  <div className="fld">
                    <textarea
                      value={pasted}
                      onChange={(e) => setPasted(e.target.value)}
                      rows={3}
                      placeholder="EAAG…"
                    />
                  </div>
                  <button
                    className="btn sm"
                    style={{ marginTop: 8 }}
                    disabled={!p.app.configured || pasted.length < 10}
                    onClick={async () => {
                      try {
                        const r = await api(`/oauth/${id}/token`, {
                          method: "POST",
                          body: { token: pasted },
                        });
                        setPasted("");
                        go(`/setup/${id}?discovery=${r.discoveryId}`);
                      } catch (e) {
                        app.toast(e.message, "bad");
                      }
                    }}
                  >
                    Use pasted token
                  </button>
                </details>
              )}
              {p.supportsPastedRedirect && (
                <details style={{ marginTop: 12 }} data-testid="paste-redirect">
                  <summary>
                    Browser showed an error after approving? Paste the redirected URL
                  </summary>
                  <div className="help" style={{ marginBottom: 8 }}>
                    <Linkify text={g.pasteRedirect} />
                  </div>
                  <div className="fld">
                    <input
                      type="text"
                      autoComplete="off"
                      value={pastedUrl}
                      onChange={(e) => setPastedUrl(e.target.value)}
                      placeholder={`${app.health?.via === "internet" && p.publicRedirectUri ? p.publicRedirectUri : p.app.redirectUri}?code=…&state=…`}
                    />
                  </div>
                  <button
                    className="btn sm"
                    style={{ marginTop: 8 }}
                    disabled={!p.app.configured || !pastedUrl.includes("code=")}
                    onClick={async () => {
                      try {
                        const r = await api(`/oauth/${id}/redirect-url`, {
                          method: "POST",
                          body: { url: pastedUrl },
                        });
                        setPastedUrl("");
                        go(`/setup/${id}?discovery=${r.discoveryId}`);
                      } catch (e) {
                        app.toast(e.message, "bad");
                      }
                    }}
                  >
                    Finish connecting
                  </button>
                </details>
              )}
            </>,
          )}
          {id === "x" && <XUsage />}
        </div>
      </div>
      <div className="card" style={{ marginTop: 14 }}>
        <div className="card-h">
          <h3>Connected accounts</h3>
          <span className="faint" style={{ fontSize: 12 }}>
            in {app.workspace?.name ?? "this workspace"}
          </span>
        </div>
        {accounts.length === 0 ? (
          <EmptyState icon="users" sm title="None yet">
            Accounts you connect for {p.name} show up here with their token status.
          </EmptyState>
        ) : (
          <AccountsTable accounts={accounts} onChange={reloadAll} tz={app.tz} />
        )}
      </div>
    </div>
  );
}
