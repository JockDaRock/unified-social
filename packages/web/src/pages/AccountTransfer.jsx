import { useEffect, useState } from "react";
import { plural } from "../lib/plural.js";
import { api } from "../api.js";
import { Icon, PIcon } from "../lib/icons.jsx";
import { useApp } from "../state/app.jsx";
import { Modal, Notice } from "../ui/common.jsx";

const COPY = {
  move: {
    title: "Move to workspace",
    ok: "Move account",
    done: (to) => `Moved to “${to}”`,
  },
  duplicate: {
    title: "Duplicate to workspace",
    ok: "Duplicate account",
    done: (to) => `Now also in “${to}”`,
  },
};

/**
 * Workspace picker + confirmation for "Move to workspace…" and "Duplicate to workspace…".
 * The server preview (`/accounts/:id/transfer-preview`) supplies the unpublished-post count,
 * the blockers and the X cost note, so the dialog shows exactly what will happen.
 */
export function TransferModal({ a, mode, onClose, onDone }) {
  const app = useApp();
  const c = COPY[mode];
  const here = app.workspace?.id;
  const member = new Set([here, ...(a.sharedWith ?? []).map((m) => m.workspaceId)]);
  const choices = (app.workspaces ?? []).filter((w) => w.id !== here);
  const [target, setTarget] = useState(
    choices.find((w) => !member.has(w.id))?.id ?? choices[0]?.id ?? null,
  );
  // Preview results are keyed by target so a stale answer never shows for a new pick.
  const [res, setRes] = useState({ target: null, prev: null, err: null });
  const prev = res.target === target ? res.prev : null;
  const err = res.target === target ? res.err : null;
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!target) return;
    let live = true;
    api(`/accounts/${a.id}/transfer-preview?mode=${mode}&targetWorkspaceId=${target}`)
      .then((p) => live && setRes({ target, prev: p, err: null }))
      .catch((e) => live && setRes({ target, prev: null, err: e.message }));
    return () => {
      live = false;
    };
  }, [a.id, mode, target]);

  const go = async () => {
    setBusy(true);
    try {
      await api(`/accounts/${a.id}/${mode}`, {
        method: "POST",
        body: { targetWorkspaceId: target },
      });
      app.toast(c.done(prev?.to?.name ?? "workspace"), "ok");
      onClose();
      await app.refresh();
      onDone?.();
    } catch (e) {
      app.toast(e.message, "bad");
      setBusy(false);
    }
  };

  const name = a.displayName ?? a.handle;
  const n = prev?.unpublishedPosts?.count ?? 0;
  return (
    <Modal small onClose={onClose} testid="transfer-modal">
      <div className="mh">
        <h2>{c.title}</h2>
        <button className="iconbtn" style={{ marginLeft: "auto" }} onClick={onClose}>
          <Icon n="x" />
        </button>
      </div>
      <div className="mpad">
        <div className="row" style={{ marginBottom: 12 }}>
          <PIcon p={a.platform} s={22} />
          <div>
            <b>{name}</b>
            {a.handle && <span className="faint"> @{a.handle}</span>}
            <div className="faint" style={{ fontSize: 11.5 }}>
              in “{app.workspace?.name}”
            </div>
          </div>
        </div>
        {choices.length === 0 ? (
          <Notice kind="info">
            There is no other workspace yet. Create one on the{" "}
            <a className="lnk" href="#/workspaces">
              Workspaces
            </a>{" "}
            page first.
          </Notice>
        ) : (
          <>
            <div className="flbl">{mode === "move" ? "Move to" : "Also use in"}</div>
            <div className="card" style={{ padding: 0, marginBottom: 12 }}>
              {choices.map((w) => (
                <label
                  key={w.id}
                  className={`pick ${member.has(w.id) ? "off" : ""}`}
                  data-testid="transfer-target"
                >
                  <input
                    type="radio"
                    name="target"
                    checked={target === w.id}
                    disabled={member.has(w.id)}
                    onChange={() => setTarget(w.id)}
                  />
                  <span
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: 3,
                      background: w.color ?? "var(--accent)",
                      flex: "none",
                    }}
                  />
                  <div className="grow">
                    <b>{w.name}</b>
                    <div className="faint" style={{ fontSize: 11.5 }}>
                      {member.has(w.id)
                        ? "Already has this account"
                        : `${plural(w.accounts ?? 0, "account")} · ${plural(w.posts ?? 0, "post")}`}
                    </div>
                  </div>
                </label>
              ))}
            </div>
            {err && <Notice kind="bad">{err}</Notice>}
            {prev?.blockers?.map((b) => (
              <Notice key={b.code} kind="bad" testid="transfer-blocker">
                {b.message}
              </Notice>
            ))}
            {prev?.allowed && mode === "move" && (
              <div data-testid="transfer-summary">
                <Notice kind={n ? "warn" : "info"}>
                  {n ? (
                    <>
                      <b>{plural(n, "unpublished post")}</b> in “{app.workspace?.name}” target this
                      account. They’ll drop it as a target; a post left with no account goes back to
                      Draft.
                    </>
                  ) : (
                    <>No unpublished posts here target this account.</>
                  )}
                </Notice>
                <div className="help">
                  Its inbox, analytics, sync history and settings move with it. Published posts stay
                  in “{app.workspace?.name}”. Tokens are not touched, so there’s nothing to
                  reconnect.
                </div>
              </div>
            )}
            {prev?.allowed && mode === "duplicate" && (
              <div data-testid="transfer-summary">
                <Notice kind="info">
                  Both workspaces share one connection: a token refresh or reconnect applies to
                  both, and removing it from one leaves the other connected.
                </Notice>
                <div className="help" data-testid="transfer-cost">
                  {prev.costNote} The inbox and analytics are shared too: a reply or “Done” in one
                  workspace shows in both. Drafts and scheduled posts stay separate.
                </div>
              </div>
            )}
          </>
        )}
      </div>
      <div className="mf">
        <div className="row" style={{ marginLeft: "auto" }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className={`btn pri`}
            disabled={!prev?.allowed || busy}
            onClick={go}
            data-testid="transfer-confirm"
          >
            {busy ? "Working…" : c.ok}
          </button>
        </div>
      </div>
    </Modal>
  );
}
