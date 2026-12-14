import { useEffect, useState } from "react";
import { api, apiUrl, setDeviceToken } from "../api.js";
import { Icon } from "../lib/icons.jsx";
import { clientConfigs, MAC_CA_PATH } from "../lib/client-configs.js";
import { fmtDateTime } from "../lib/format.js";
import { useApp } from "../state/app.jsx";
import { useApi } from "../state/useApi.js";
import { Copyable, EmptyState, Notice, Seg, useAction } from "../ui/common.jsx";
import { PublicMediaStatus } from "../ui/media.jsx";

/** Pairing screen shown on another device (network mode) that has no device token yet. */
export function PairDevice({ signInHref } = {}) {
  const [code, setCode] = useState("");
  const [name, setName] = useState(() => guessDeviceName());
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const pair = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(apiUrl("/pairing/claim"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: code.trim(), name: name.trim() }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.message ?? `HTTP ${r.status}`);
      setDeviceToken(j.token);
      window.location.hash = "#/inbox";
      window.location.reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="app" style={{ gridTemplateColumns: "1fr" }}>
      <div style={{ display: "grid", placeItems: "center", height: "100vh" }}>
        <div className="card pad" style={{ maxWidth: 460, width: "100%" }} data-testid="pair">
          <div className="row" style={{ gap: 10, marginBottom: 10 }}>
            <Icon n="link" s={18} />
            <b style={{ fontSize: 15 }}>Pair this device with Unified Social</b>
          </div>
          <div className="muted" style={{ fontSize: 12.5, marginBottom: 12 }}>
            On the PC running Unified Social, open <b>Network access</b> and click{" "}
            <b>Pair a device</b>. Type the 8-character code here. Codes work once and expire after
            10 minutes.
          </div>
          <div className="flbl">Pairing code</div>
          <div className="fld" style={{ marginBottom: 10 }}>
            <Icon n="key" />
            <input
              autoFocus
              value={code}
              maxLength={12}
              placeholder="XXXX-XXXX"
              style={{ letterSpacing: 2, textTransform: "uppercase" }}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && code.trim() && pair()}
              data-testid="pair-code"
            />
          </div>
          <div className="flbl">Name for this device</div>
          <div className="fld" style={{ marginBottom: 12 }}>
            <Icon n="users" />
            <input
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              data-testid="pair-name"
            />
          </div>
          {error && (
            <div style={{ marginBottom: 10 }}>
              <Notice kind="bad" testid="pair-error">
                {error}
              </Notice>
            </div>
          )}
          <button
            className="btn pri"
            disabled={busy || !code.trim()}
            onClick={pair}
            data-testid="pair-submit"
          >
            <Icon n="check" s={14} />
            Pair
          </button>
          <div className="help" style={{ marginTop: 10 }}>
            The PC shows the devices it trusts and can revoke this one at any time. Connecting
            social accounts (platform sign-ins) still happens on the PC.
            {signInHref && (
              <>
                {" "}
                Have a Unified Social account? <a href={signInHref}>Sign in</a>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function guessDeviceName() {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return "Android device";
  if (/Mac OS X/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows PC";
  if (/Linux/.test(ua)) return "Linux computer";
  return "Device";
}

function Switch({ checked, onChange, label, testid, disabled }) {
  return (
    <label className="switch">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        data-testid={testid}
      />
      <span className="tr" />
      <span>{label}</span>
    </label>
  );
}

const Block = ({ value, testid }) => (
  <div style={{ position: "relative" }}>
    <pre
      data-testid={testid}
      style={{
        whiteSpace: "pre-wrap",
        wordBreak: "break-all",
        fontSize: 11.5,
        padding: "10px 12px",
        border: "1px solid var(--border)",
        background: "var(--panel2)",
        borderRadius: 8,
        margin: 0,
      }}
    >
      {value}
    </pre>
    <CopyBtn value={value} />
  </div>
);

function CopyBtn({ value }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn sm"
      style={{ position: "absolute", top: 6, right: 6 }}
      onClick={() =>
        navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        })
      }
    >
      <Icon n={copied ? "check" : "copy"} s={12} />
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

function Section({ icon, title, children, right, testid }) {
  return (
    <div className="card pad" style={{ marginBottom: 14 }} data-testid={testid}>
      <div className="row" style={{ marginBottom: 10 }}>
        <Icon n={icon} />
        <b>{title}</b>
        {right && <div style={{ marginLeft: "auto" }}>{right}</div>}
      </div>
      {children}
    </div>
  );
}

function Settings({ net, reload, remote }) {
  const app = useApp();
  const [busy, run] = useAction();
  const [port, setPort] = useState(String(net.saved.port));
  const save = async (body, okMsg) => {
    const r = await run("save", () => api("/network", { method: "PUT", body }), okMsg);
    if (r) reload();
  };
  const toggle = async (on) => {
    if (on) {
      const ok = await app.confirm({
        title: "Turn on network mode?",
        body: "Unified Social will listen on your local network so paired devices and HTTP MCP clients can reach it. Only private network addresses are accepted. Windows will ask to allow Node.js through the firewall: allow it on Private networks only.",
        ok: "Turn on",
      });
      if (!ok) return;
    }
    save({ enabled: on }, on ? "Network mode is on" : "Network mode is off");
  };
  const scheme = async (k) => {
    if (k === "http") {
      const ok = await app.confirm({
        title: "Use plain HTTP?",
        body: "Without HTTPS, device tokens, agent keys and your data cross the network unencrypted, and anyone on the same Wi-Fi can read them. Use this only on a network you fully trust, for a client that cannot use the certificate.",
        ok: "Use plain HTTP",
        danger: true,
      });
      if (!ok) return;
    }
    save({ plainHttp: k === "http" }, k === "http" ? "Plain HTTP on" : "HTTPS on");
  };
  return (
    <Section
      icon="settings"
      title="Network mode"
      testid="network-settings"
      right={
        <span
          className={`pill ${net.status === "listening" ? "ok" : net.status === "failed" ? "bad" : ""}`}
          data-testid="network-status"
        >
          {net.status === "listening"
            ? `On · ${net.scheme.toUpperCase()} · port ${net.port}`
            : net.status === "failed"
              ? "Failed to start"
              : "Off"}
        </span>
      }
    >
      <div className="muted" style={{ fontSize: 12.5, marginBottom: 12, maxWidth: 720 }}>
        Off by default. When on, a second listener serves the web UI and MCP to devices on your
        local network (private addresses only). This PC keeps using{" "}
        <code>{net.localMcpUrl.replace(/\/v1\/mcp$/, "")}</code>, and connecting accounts stays on
        this PC.
      </div>
      {remote && (
        <div style={{ marginBottom: 10 }}>
          <Notice kind="info">Change these settings on the PC running Unified Social.</Notice>
        </div>
      )}
      <div className="row" style={{ gap: 18, flexWrap: "wrap", alignItems: "center" }}>
        <Switch
          checked={net.saved.enabled}
          disabled={remote || Boolean(busy)}
          onChange={toggle}
          label="Allow access from my network"
          testid="network-toggle"
        />
        <div className="row" style={{ gap: 6 }}>
          <span className="flbl" style={{ margin: 0 }}>
            Port
          </span>
          <div className="fld" style={{ width: 96 }}>
            <input
              value={port}
              disabled={remote}
              inputMode="numeric"
              onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))}
              data-testid="network-port"
            />
          </div>
          {Number(port) !== net.saved.port && (
            <button
              className="btn sm pri"
              disabled={Boolean(busy)}
              onClick={() => save({ port: Number(port) }, "Port saved")}
            >
              Save
            </button>
          )}
        </div>
        {!remote && (
          <Seg
            small
            value={net.saved.plainHttp ? "http" : "https"}
            options={[
              ["https", "HTTPS (recommended)"],
              ["http", "Plain HTTP"],
            ]}
            onChange={scheme}
          />
        )}
      </div>
      {net.source === "flag" && (
        <div className="help" style={{ marginTop: 8 }}>
          Turned on for this run with <code>--lan</code>. Changing a setting here saves it and
          replaces the flag.
        </div>
      )}
      {net.error && (
        <div style={{ marginTop: 10 }}>
          <Notice kind="bad" testid="network-error">
            {net.error}
          </Notice>
        </div>
      )}
      {(net.warnings ?? []).map((w) => (
        <div key={w} style={{ marginTop: 10 }}>
          <Notice kind="warn" testid="network-warning">
            {w}
          </Notice>
        </div>
      ))}
      <div style={{ marginTop: 10 }}>
        <Notice kind="info" testid="firewall-note">
          {net.firewallNote}
        </Notice>
      </div>
    </Section>
  );
}

function Addresses({ net }) {
  if (!net.enabled) return null;
  return (
    <Section icon="link" title="Addresses" testid="network-urls">
      <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
        Open one of these on another device. The <code>.local</code> name needs mDNS (Bonjour); use
        the IP address if it does not resolve.
      </div>
      <div style={{ display: "grid", gap: 6 }}>
        {net.urls.map((u) => (
          <Copyable key={u} value={`${u}/`} />
        ))}
        {net.urls.length === 0 && (
          <div className="faint">No private LAN address found on this PC.</div>
        )}
      </div>
      {net.cert && !net.cert.error && (
        <div style={{ marginTop: 14 }} data-testid="network-cert">
          <div className="row" style={{ marginBottom: 6 }}>
            <b style={{ fontSize: 12.5 }}>Certificate</b>
            <a
              className="btn sm"
              style={{ marginLeft: "auto" }}
              href={apiUrl("/network/cert.pem")}
              download="unified-social-local-ca.pem"
              data-testid="cert-download"
            >
              <Icon n="download" s={13} />
              Download CA certificate
            </a>
          </div>
          <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
            HTTPS uses a certificate from a local CA created on this PC (“Unified Social local CA”).
            Browsers warn until you trust it on the other device; check that the fingerprint matches
            before you do.
          </div>
          <div className="flbl">CA SHA-256 fingerprint</div>
          <code
            style={{ wordBreak: "break-all", display: "block", padding: 8 }}
            data-testid="ca-fingerprint"
          >
            {net.cert.caFingerprint}
          </code>
          <div className="help">
            Covers {[...net.cert.dns, ...net.cert.ips].join(", ")}. Server certificate valid until{" "}
            {fmtDateTime(net.cert.notAfter)}; a new one is made when this PC’s address changes.
          </div>
        </div>
      )}
    </Section>
  );
}

function Pairing({ remote }) {
  const [code, setCode] = useState(null);
  const [left, setLeft] = useState(0);
  const [busy, run] = useAction();
  const [devices, , reload] = useApi("/network/devices");
  const app = useApp();
  useEffect(() => {
    if (!code) return undefined;
    const t = setInterval(() => {
      const s = Math.max(0, Math.round((new Date(code.expiresAt) - Date.now()) / 1000));
      setLeft(s);
      if (s === 0) setCode(null);
    }, 1000);
    return () => clearInterval(t);
  }, [code]);
  useEffect(() => {
    if (!code) return undefined;
    const t = setInterval(reload, 3000); // show the device as soon as it pairs
    return () => clearInterval(t);
  }, [code, reload]);
  const create = async () => {
    const r = await run("code", () => api("/network/pairing-codes", { method: "POST" }));
    if (r) {
      setCode(r);
      setLeft(Math.round((new Date(r.expiresAt) - Date.now()) / 1000));
    }
  };
  const revoke = async (d) => {
    const ok = await app.confirm({
      title: `Revoke “${d.name}”?`,
      body: d.current
        ? "This device loses access at once and has to pair again."
        : "That device loses access at once. It can pair again with a new code from this PC.",
      ok: "Revoke",
      danger: true,
    });
    if (!ok) return;
    const r = await run(
      "revoke",
      () => api(`/network/devices/${d.id}`, { method: "DELETE" }),
      "Device revoked",
    );
    if (r) reload();
  };
  const active = (devices ?? []).filter((d) => !d.revokedAt);
  const revoked = (devices ?? []).filter((d) => d.revokedAt);
  return (
    <Section
      icon="users"
      title="Paired devices"
      testid="network-devices"
      right={
        !remote && (
          <button
            className="btn pri sm"
            disabled={Boolean(busy)}
            onClick={create}
            data-testid="pair-create"
          >
            <Icon n="plus" s={13} />
            Pair a device
          </button>
        )
      }
    >
      {code && (
        <div
          className="card pad"
          style={{ marginBottom: 12, textAlign: "center" }}
          data-testid="pair-code-box"
        >
          <div className="muted" style={{ fontSize: 12 }}>
            On the other device, open one of the addresses above and type:
          </div>
          <div
            style={{ fontSize: 30, fontWeight: 700, letterSpacing: 6, margin: "8px 0" }}
            data-testid="pair-code-value"
          >
            {code.code}
          </div>
          <div className="faint" style={{ fontSize: 12 }}>
            Works once · expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
          </div>
        </div>
      )}
      <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
        A paired browser can do everything you can here except connect accounts, change network
        settings and pair or revoke other devices. Your owner token never leaves this PC.
      </div>
      {devices && active.length === 0 && <EmptyState sm icon="users" title="No paired devices" />}
      <div style={{ display: "grid", gap: 6 }}>
        {[...active, ...revoked].map((d) => (
          <div
            key={d.id}
            className="row"
            style={{ gap: 10, padding: "6px 0", borderTop: "1px solid var(--border)" }}
            data-testid={`device-${d.id}`}
          >
            <b style={{ opacity: d.revokedAt ? 0.5 : 1 }}>{d.name}</b>
            {d.current && <span className="pill ok">This device</span>}
            {d.revokedAt && <span className="pill">Revoked</span>}
            <span className="faint" style={{ fontSize: 11.5 }}>
              paired {fmtDateTime(d.createdAt)}
              {d.lastSeenAt ? ` · last seen ${fmtDateTime(d.lastSeenAt)}` : ""}
              {d.lastIp ? ` · ${d.lastIp}` : ""}
            </span>
            {!d.revokedAt && (!remote || d.current) && (
              <button
                className="btn sm danger"
                style={{ marginLeft: "auto" }}
                onClick={() => revoke(d)}
                data-testid={`revoke-${d.id}`}
              >
                <Icon n="trash" s={12} />
                Revoke
              </button>
            )}
          </div>
        ))}
      </div>
    </Section>
  );
}

const CLIENTS = [
  ["claudeCode", "Claude Code"],
  ["claudeDesktop", "Claude Desktop (macOS)"],
  ["cursor", "Cursor"],
];

function AgentKeys({ net }) {
  const app = useApp();
  const [keys, , reloadKeys] = useApi("/network/agent-keys");
  const [shown, setShown] = useState({});
  const [busy, run] = useAction();
  const [client, setClient] = useState("claudeCode");
  const [wsId, setWsId] = useState(null);
  const [base, setBase] = useState(null);
  const list = keys ?? [];
  const ws = list.find((k) => k.workspaceId === wsId) ?? list[0];
  const baseUrl = base ?? net.urls[0] ?? `https://<PC-IP>:${net.port}`;
  const cfg = ws
    ? clientConfigs({
        baseUrl,
        workspaceName: ws.workspaceName,
        key: shown[ws.workspaceId] ? ws.key : null,
      })
    : null;
  const rotate = async (k) => {
    const ok = await app.confirm({
      title: `Replace the agent key for “${k.workspaceName}”?`,
      body: "MCP clients using the old key (stdio or HTTP) stop working for this workspace at once. Paste the new key into their configs.",
      ok: "Replace key",
    });
    if (!ok) return;
    const r = await run(
      "rotate",
      () => api(`/workspaces/${k.workspaceId}/agent-key/rotate`, { method: "POST" }),
      "Agent key replaced",
    );
    if (r) reloadKeys();
  };
  return (
    <>
      <Section icon="key" title="Agent keys (MCP)" testid="network-keys">
        <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
          HTTP MCP at <code>{net.mcpUrls[0] ?? `${baseUrl}/v1/mcp`}</code> (and{" "}
          <code>{net.localMcpUrl}</code> on this PC) uses the same per-workspace agent keys as{" "}
          <code>unified-social mcp</code>. A key works in its own workspace only, so add one MCP
          entry per workspace. Agents still only read, draft and propose.
        </div>
        <div style={{ display: "grid", gap: 6 }}>
          {list.map((k) => (
            <div
              key={k.workspaceId}
              className="row"
              style={{ gap: 8 }}
              data-testid={`agent-key-${k.workspaceId}`}
            >
              <b style={{ minWidth: 120 }}>{k.workspaceName}</b>
              <code
                style={{
                  flex: 1,
                  padding: "6px 8px",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
                data-testid="agent-key-value"
              >
                {shown[k.workspaceId] ? k.key : "•".repeat(24)}
              </code>
              <button
                className="btn sm"
                onClick={() => setShown((s) => ({ ...s, [k.workspaceId]: !s[k.workspaceId] }))}
                data-testid="agent-key-reveal"
              >
                <Icon n="eye" s={12} />
                {shown[k.workspaceId] ? "Hide" : "Show"}
              </button>
              {shown[k.workspaceId] && <CopyBtnInline value={k.key} />}
              <button className="btn sm" disabled={Boolean(busy)} onClick={() => rotate(k)}>
                <Icon n="refresh" s={12} />
                Rotate
              </button>
            </div>
          ))}
        </div>
      </Section>
      {cfg && (
        <Section icon="bot" title="Client setup" testid="network-clients">
          <div className="row" style={{ gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
            <Seg small value={client} options={CLIENTS} onChange={setClient} />
            {list.length > 1 && (
              <select
                className="sel"
                value={ws.workspaceId}
                onChange={(e) => setWsId(Number(e.target.value))}
                aria-label="Workspace"
              >
                {list.map((k) => (
                  <option key={k.workspaceId} value={k.workspaceId}>
                    {k.workspaceName}
                  </option>
                ))}
              </select>
            )}
            {net.urls.length > 1 && (
              <select
                className="sel"
                value={baseUrl}
                onChange={(e) => setBase(e.target.value)}
                aria-label="Address"
              >
                {net.urls.map((u) => (
                  <option key={u}>{u}</option>
                ))}
              </select>
            )}
          </div>
          {!shown[ws.workspaceId] && (
            <div className="help" style={{ marginBottom: 8 }}>
              <code>&lt;AGENT_KEY&gt;</code> is a placeholder: click Show next to the key above to
              fill it in.
            </div>
          )}
          {cfg.caDownload && (
            <>
              <div className="flbl">
                1. On the Mac, save the CA certificate and check its fingerprint
              </div>
              <Block value={cfg.caDownload} testid="cfg-ca" />
              <div className="help" style={{ marginBottom: 10 }}>
                The fingerprint must match the one under Addresses. Replace <code>&lt;you&gt;</code>{" "}
                in the paths below with your macOS user name.
              </div>
            </>
          )}
          {client === "claudeCode" && (
            <>
              <div className="flbl">{cfg.caDownload ? "2. " : ""}Add the server (terminal)</div>
              <Block value={cfg.claudeCode} testid="cfg-claude-code" />
              <div className="help">
                Tested with Claude Code 2.1.312. Keep <code>NODE_EXTRA_CA_CERTS</code> in your shell
                profile (e.g. <code>~/.zshrc</code>) so every <code>claude</code> run trusts the
                certificate. Check with <code>claude mcp list</code>.
              </div>
            </>
          )}
          {client === "claudeDesktop" && (
            <>
              <div className="flbl">
                {cfg.caDownload ? "2. " : ""}~/Library/Application
                Support/Claude/claude_desktop_config.json
              </div>
              <Block value={cfg.claudeDesktop} testid="cfg-claude-desktop" />
              <div className="help">
                Uses <code>mcp-remote</code> (needs Node.js on the Mac). Restart Claude Desktop
                after saving. The mcp-remote bridge was tested; Claude Desktop itself was not.
                Settings → Connectors cannot reach a private address, so use this file. See
                docs/NETWORK.md if Claude Desktop cannot reach the PC (a reported macOS issue).
              </div>
            </>
          )}
          {client === "cursor" && (
            <>
              <div className="flbl">
                {cfg.caDownload ? "2. " : ""}~/.cursor/mcp.json (recommended: via mcp-remote)
              </div>
              <Block value={cfg.cursorRemote} testid="cfg-cursor" />
              <div className="flbl" style={{ marginTop: 10 }}>
                Or Cursor’s built-in HTTP client (not tested)
              </div>
              <Block value={cfg.cursorUrl} testid="cfg-cursor-url" />
              <div className="help">
                Cursor does not document how to trust a self-signed CA for its built-in HTTP client,
                so the mcp-remote form (which takes <code>NODE_EXTRA_CA_CERTS</code>) is the
                reliable one.
              </div>
            </>
          )}
          <div className="help" style={{ marginTop: 10 }}>
            CA path used: <code>{MAC_CA_PATH}</code>
          </div>
        </Section>
      )}
    </>
  );
}

function CopyBtnInline({ value }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn sm"
      onClick={() =>
        navigator.clipboard?.writeText(value).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        })
      }
    >
      <Icon n={copied ? "check" : "copy"} s={12} />
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/** #/network: network mode (LAN access), certificate, paired devices, agent keys, client configs. */
/** Internet mode (opt-in, PC only): public URL + HTTPS via a trusted proxy or its own cert. */
function Internet({ remote }) {
  const app = useApp();
  const [inet, error, reload] = useApi(remote ? null : "/network/internet");
  const [pubMedia, , reloadPubMedia] = useApi(remote ? null : "/media/public-links");
  const [busy, run] = useAction();
  const [url, setUrl] = useState(null);
  const [uiUrl, setUiUrl] = useState(null);
  const [proxies, setProxies] = useState(null);
  if (remote || error || !inet) return null;
  const u = url ?? inet.publicUrl ?? "";
  const ui = uiUrl ?? inet.uiUrl ?? "";
  const pr = proxies ?? (inet.trustedProxies ?? []).join(", ");
  const save = async (enabled) => {
    if (enabled) {
      const ok = await app.confirm({
        title: "Put Unified Social on the internet?",
        body: "Only signed-in people and personal tokens work there (no owner link, no paired devices, no agent keys unless you allow them). Point your HTTPS tunnel or proxy at the internet port, never at the PC port. See docs/NETWORK.md.",
        ok: "Turn on",
        danger: true,
      });
      if (!ok) return;
    }
    const r = await run(
      "inet",
      () =>
        api("/network/internet", {
          method: "PUT",
          body: {
            enabled,
            publicUrl: u.trim(),
            uiUrl: ui.trim(),
            trustedProxies: pr
              .split(",")
              .map((x) => x.trim())
              .filter(Boolean),
          },
        }),
      enabled ? "Internet mode on" : "Internet mode off",
    );
    if (r) {
      reload();
      reloadPubMedia?.();
    }
  };
  return (
    <Section
      icon="ext"
      title="Internet access (advanced)"
      testid="network-internet"
      right={
        <span
          className={`pill ${inet.enabled ? (inet.status === "listening" ? "ok" : "warn") : ""}`}
        >
          {inet.enabled ? `On · ${inet.status}` : "Off"}
        </span>
      }
    >
      <div className="muted" style={{ fontSize: 12, marginBottom: 10 }}>
        Lets invited people sign in from anywhere through an HTTPS tunnel or reverse proxy (for
        example Cloudflare Tunnel or Caddy) pointed at <code>127.0.0.1:{inet.port}</code>.
      </div>
      <div className="fields" style={{ gridTemplateColumns: "1fr 1fr" }}>
        <div>
          <div className="flbl">Public API URL</div>
          <div className="fld">
            <input
              value={u}
              placeholder="https://api.example.com/unified-social"
              onChange={(e) => setUrl(e.target.value)}
              data-testid="internet-url"
            />
          </div>
        </div>
        <div>
          <div className="flbl">Separate UI URL (optional)</div>
          <div className="fld">
            <input
              value={ui}
              placeholder="https://www.example.com/unified-social"
              onChange={(e) => setUiUrl(e.target.value)}
            />
          </div>
        </div>
        <div>
          <div className="flbl">Trusted proxy addresses</div>
          <div className="fld">
            <input value={pr} onChange={(e) => setProxies(e.target.value)} />
          </div>
        </div>
      </div>
      {[...(inet.problems ?? []), ...(inet.error ? [inet.error] : [])].map((p) => (
        <div key={p} style={{ marginTop: 8 }}>
          <Notice kind="bad">{p}</Notice>
        </div>
      ))}
      {pubMedia && (
        <div style={{ marginTop: 8 }}>
          <PublicMediaStatus status={pubMedia} />
        </div>
      )}
      {inet.enabled &&
        inet.warnings.map((w) => (
          <div key={w} style={{ marginTop: 8 }}>
            <Notice kind="warn">{w}</Notice>
          </div>
        ))}
      <div className="row" style={{ marginTop: 10 }}>
        <button
          className={`btn ${inet.enabled ? "" : "pri"}`}
          disabled={Boolean(busy)}
          onClick={() => save(!inet.enabled)}
          data-testid="internet-toggle"
        >
          {inet.enabled ? "Turn off" : "Turn on internet mode"}
        </button>
        {inet.enabled && (
          <button className="btn" disabled={Boolean(busy)} onClick={() => save(true)}>
            Save
          </button>
        )}
      </div>
    </Section>
  );
}

export function Network() {
  const [net, error, reload] = useApi("/network");
  if (error) return <Notice kind="bad">{error}</Notice>;
  if (!net) return <div className="faint">Loading…</div>;
  const remote = net.via === "lan";
  return (
    <div className="page" data-testid="network">
      <Settings key={`${net.saved.port}`} net={net} reload={reload} remote={remote} />
      <Addresses net={net} />
      {(net.enabled || remote) && <Pairing remote={remote} />}
      <AgentKeys net={net} />
      <Internet remote={remote} />
    </div>
  );
}
