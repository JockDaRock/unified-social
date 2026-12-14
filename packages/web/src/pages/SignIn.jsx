import { useEffect, useState } from "react";
import { apiUrl, setCsrf } from "../api.js";
import { Icon } from "../lib/icons.jsx";
import { Notice } from "../ui/common.jsx";

const ROLE_NAMES = { viewer: "Viewer", editor: "Editor", publisher: "Publisher", admin: "Admin" };

async function post(path, body) {
  const r = await fetch(apiUrl(path), {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message ?? `HTTP ${r.status}`);
  return j;
}

function Shell({ children, testid, wide }) {
  return (
    <div className="app" style={{ gridTemplateColumns: "1fr" }}>
      <div style={{ display: "grid", placeItems: "center", minHeight: "100vh", padding: 20 }}>
        <div
          className="card pad"
          style={{ maxWidth: wide ? 520 : 420, width: "100%" }}
          data-testid={testid}
        >
          <div className="logo" style={{ padding: "0 0 14px" }}>
            <div className="mark">
              <Icon n="sparkles" s={18} />
            </div>
            <div>
              <b>Unified Social</b>
              <small>local-first · your keys</small>
            </div>
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}

/** Username + password sign-in (invite-only accounts; there is no sign-up). */
export function SignIn({ via }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await post("/auth/login", { username: username.trim(), password });
      setCsrf(r.csrf);
      window.location.hash = "#/";
      window.location.reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Shell testid="sign-in">
      <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 4 }}>Sign in</div>
      <div className="muted" style={{ fontSize: 12.5, marginBottom: 14 }}>
        Accounts are invite-only. Ask the workspace Admin for an invite link if you don't have one.
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (username.trim() && password) submit();
        }}
      >
        <div className="flbl">Username</div>
        <div className="fld" style={{ marginBottom: 10 }}>
          <Icon n="users" />
          <input
            autoFocus
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            data-testid="login-username"
          />
        </div>
        <div className="flbl">Password</div>
        <div className="fld" style={{ marginBottom: 12 }}>
          <Icon n="key" />
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            data-testid="login-password"
          />
        </div>
        {error && (
          <div style={{ marginBottom: 10 }}>
            <Notice kind="bad" testid="login-error">
              {error}
            </Notice>
          </div>
        )}
        <button
          className="btn pri"
          style={{ width: "100%", justifyContent: "center" }}
          disabled={busy || !username.trim() || !password}
          data-testid="login-submit"
        >
          <Icon n="check" s={14} />
          Sign in
        </button>
      </form>
      <div className="help" style={{ marginTop: 12 }}>
        {via === "lan" ? (
          <>
            Your own device? <a href="#/">Pair it with a code from the PC</a> instead.
          </>
        ) : via === "local" ? (
          <>On the PC, the start command opens Unified Social without a password.</>
        ) : (
          <>5 wrong passwords lock the account for 15 minutes.</>
        )}
      </div>
    </Shell>
  );
}

/** #/invite/<code>: accept an invite (create your account) or a password reset. */
export function AcceptInvite({ code }) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  const [f, setF] = useState({ username: "", displayName: "", password: "", again: "" });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    fetch(apiUrl(`/auth/invites/${encodeURIComponent(code)}`), { credentials: "include" })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.message ?? `HTTP ${r.status}`);
        setInfo(j);
      })
      .catch((e) => setError(e.message));
  }, [code]);
  const reset = info?.kind === "reset";
  const mismatch = f.again && f.password !== f.again;
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await post(
        `/auth/invites/${encodeURIComponent(code)}/accept`,
        reset
          ? { password: f.password }
          : {
              username: f.username.trim(),
              displayName: f.displayName.trim() || undefined,
              password: f.password,
            },
      );
      setCsrf(r.csrf);
      window.location.hash = "#/";
      window.location.reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  if (error && !info)
    return (
      <Shell testid="invite">
        <Notice kind="bad" testid="invite-error">
          {error}
        </Notice>
        <a className="btn" style={{ marginTop: 12 }} href="#/">
          Go to sign in
        </a>
      </Shell>
    );
  if (!info) return <Shell testid="invite">Loading…</Shell>;
  const set = (p) => setF((x) => ({ ...x, ...p }));
  return (
    <Shell testid="invite" wide>
      <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 4 }}>
        {reset ? `Choose a new password for ${info.username}` : "You're invited to Unified Social"}
      </div>
      {!reset && (
        <div className="muted" style={{ fontSize: 12.5, marginBottom: 12 }}>
          This invite gives you:
          <div className="row" style={{ gap: 6, flexWrap: "wrap", marginTop: 6 }}>
            {info.roles.map((r) => (
              <span key={r.workspaceName} className="chip on" data-testid="invite-role">
                {r.workspaceName} · {ROLE_NAMES[r.role] ?? r.role}
              </span>
            ))}
          </div>
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {!reset && (
          <div className="fields" style={{ gridTemplateColumns: "1fr 1fr", marginBottom: 10 }}>
            <div>
              <div className="flbl">Username</div>
              <div className="fld">
                <Icon n="users" />
                <input
                  autoFocus
                  autoComplete="username"
                  value={f.username}
                  onChange={(e) => set({ username: e.target.value })}
                  placeholder="e.g. sam.k"
                  data-testid="invite-username"
                />
              </div>
            </div>
            <div>
              <div className="flbl">Display name (optional)</div>
              <div className="fld">
                <input
                  value={f.displayName}
                  onChange={(e) => set({ displayName: e.target.value })}
                  placeholder="Sam Kim"
                  data-testid="invite-display"
                />
              </div>
            </div>
          </div>
        )}
        <div className="flbl">Password</div>
        <div className="fld" style={{ marginBottom: 8 }}>
          <Icon n="key" />
          <input
            type="password"
            autoComplete="new-password"
            value={f.password}
            onChange={(e) => set({ password: e.target.value })}
            placeholder="At least 10 characters"
            data-testid="invite-password"
          />
        </div>
        <div className="flbl">Repeat password</div>
        <div className="fld" style={{ marginBottom: 12 }}>
          <Icon n="key" />
          <input
            type="password"
            autoComplete="new-password"
            value={f.again}
            onChange={(e) => set({ again: e.target.value })}
            data-testid="invite-again"
          />
        </div>
        {(error || mismatch) && (
          <div style={{ marginBottom: 10 }}>
            <Notice kind="bad" testid="invite-error">
              {mismatch ? "The passwords don't match." : error}
            </Notice>
          </div>
        )}
        <button
          className="btn pri"
          style={{ width: "100%", justifyContent: "center" }}
          disabled={busy || mismatch || f.password.length < 10 || (!reset && !f.username.trim())}
          data-testid="invite-submit"
        >
          <Icon n="check" s={14} />
          {reset ? "Set password and sign in" : "Create account and sign in"}
        </button>
      </form>
      <div className="help" style={{ marginTop: 10 }}>
        Expires {new Date(info.expiresAt).toLocaleString()}. Passwords are stored as salted scrypt
        hashes.
      </div>
    </Shell>
  );
}
