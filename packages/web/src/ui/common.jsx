import { useEffect, useState } from "react";
import { Icon } from "../lib/icons.jsx";
import { useApp } from "../state/app.jsx";

/** Setup page for a connected account (connector id, e.g. youtube, not always the platform). */
export function setupHref(a) {
  return `#/setup/${a.connector || a.platform}`;
}

/** Compact banner when one or more accounts need a reconnect, linking to Setup. */
export function NeedsReconnectBanner({ accounts }) {
  const list = (accounts ?? []).filter((a) => a.status === "needs_reauth");
  if (!list.length) return null;
  const a = list[0];
  const more =
    list.length > 1 ? ` and ${list.length - 1} other account${list.length === 2 ? "" : "s"}` : "";
  const who = a.handle ?? a.displayName ?? a.platform;
  return (
    <div style={{ marginBottom: 14 }} data-testid="needs-reconnect-banner">
      <Notice kind="warn">
        @{who} needs a reconnect{more}.{" "}
        <a className="lnk" href={setupHref(a)} data-testid="needs-reconnect-banner-link">
          Open Setup to reconnect
        </a>
        .
      </Notice>
    </div>
  );
}

export function Notice({ kind = "info", children, testid }) {
  const icon = { ok: "check", bad: "alert", warn: "alert", info: "info" }[kind];
  return (
    <div className={`notice ${kind}`} data-testid={testid}>
      <Icon n={icon} />
      <div className="grow">{children}</div>
    </div>
  );
}

/** Designed empty state: what is missing and what to do about it. */
export function EmptyState({ icon = "info", title, children, actions, sm, testid }) {
  return (
    <div className={`empty-state ${sm ? "sm" : ""}`} data-testid={testid ?? "empty-state"}>
      <div className="ei">
        <Icon n={icon} s={20} />
      </div>
      {title && <h4>{title}</h4>}
      {children && <p>{children}</p>}
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}

/** Shown in place of AI features when in-app AI is off. */
export function AiOffNote({ children, compact }) {
  if (compact)
    return (
      <a
        className="ainote compact"
        href="#/settings/ai"
        data-testid="ai-off-note"
        title="In-app AI is off. Turn it on in Settings → AI, or drive drafts from your own agent via MCP."
      >
        <Icon n="bot" s={13} />
        {children ?? "AI off"}
      </a>
    );
  return (
    <div className="ainote" data-testid="ai-off-note">
      <Icon n="bot" />
      <span>
        {children ?? "In-app AI is off."} You can turn it on in{" "}
        <a className="lnk" href="#/settings/ai">
          Settings → AI
        </a>
        , or drive drafts from your own agent via MCP.
      </span>
    </div>
  );
}

export function Seg({ value, options, onChange, small }) {
  return (
    <div className="seg">
      {options.map(([k, label]) => (
        <button
          key={k}
          type="button"
          className={value === k ? "on" : ""}
          style={small ? { padding: "4px 8px", fontSize: 11.5 } : undefined}
          onClick={() => onChange(k)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function Copyable({ value }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy">
      <code data-testid="copy-value">{value}</code>
      <button
        type="button"
        className="btn pri sm"
        onClick={() =>
          navigator.clipboard?.writeText(value).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
        }
      >
        <Icon n={copied ? "check" : "copy"} s={13} />
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

const STATUS = {
  connected: ["ok", "Connected"],
  needs_reauth: ["warn", "Needs reconnect"],
  error: ["bad", "Error"],
  disconnected: ["", "Disconnected"],
  pending: ["warn", "Pending"],
};
export function StatusPill({ status }) {
  const [cls, label] = STATUS[status] ?? ["", status];
  return <span className={`pill ${cls}`}>{label}</span>;
}
export const statusDot = (s) =>
  ({ connected: "", needs_reauth: "pend", pending: "pend", error: "bad" })[s] ?? "off";

/** Render text, turning bare https:// URLs into links. */
export function Linkify({ text }) {
  return String(text)
    .split(/(https:\/\/[^\s)]+)/g)
    .map((p, i) =>
      p.startsWith("https://") ? (
        <a key={i} className="lnk" href={p} target="_blank" rel="noreferrer">
          {p}
        </a>
      ) : (
        p
      ),
    );
}

export function Modal({ children, onClose, small, testid }) {
  useEffect(() => {
    const k = (e) => e.key === "Escape" && onClose?.();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="mback open" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={`modal ${small ? "sm" : ""}`} data-testid={testid}>
        {children}
      </div>
    </div>
  );
}

export function ToastHost() {
  const { toastMsg } = useApp();
  return (
    <div className={`toast ${toastMsg ? "show" : ""}`} role="status">
      {toastMsg && (
        <>
          <span
            className={toastMsg.kind === "bad" ? "down" : "spark"}
            style={{ display: "inline-flex" }}
          >
            <Icon
              n={toastMsg.kind === "bad" ? "alert" : toastMsg.kind === "ok" ? "check" : "sparkles"}
              s={14}
            />
          </span>
          {toastMsg.msg}
        </>
      )}
    </div>
  );
}

export function ConfirmHost() {
  const { confirmState: c, closeConfirm } = useApp();
  if (!c) return null;
  return (
    <Modal small onClose={() => closeConfirm(false)} testid="confirm">
      <div className="mh">
        <h2>{c.title}</h2>
      </div>
      <div className="mpad">
        <div className="muted">{c.body}</div>
      </div>
      <div className="mf">
        <div className="row" style={{ marginLeft: "auto" }}>
          <button className="btn" onClick={() => closeConfirm(false)}>
            Cancel
          </button>
          <button
            className={`btn ${c.danger ? "danger" : "pri"}`}
            onClick={() => closeConfirm(true)}
            data-testid="confirm-ok"
          >
            {c.ok ?? "OK"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Run an async action with toast feedback; returns the result or undefined on error. */
export function useAction() {
  const { toast } = useApp();
  const [busy, setBusy] = useState(null);
  const run = async (label, fn, okMsg) => {
    setBusy(label);
    try {
      const r = await fn();
      if (okMsg) toast(typeof okMsg === "function" ? okMsg(r) : okMsg, "ok");
      return r;
    } catch (e) {
      toast(e.message, "bad");
      return undefined;
    } finally {
      setBusy(null);
    }
  };
  return [busy, run];
}
