import { useState } from "react";
import { api } from "../api.js";
import { go } from "../router.js";
import { Icon, initials } from "../lib/icons.jsx";
import { useApp } from "../state/app.jsx";
import { Modal, useAction } from "../ui/common.jsx";

/** The coloured initials square used in the switcher and on the Workspaces page. */
export function WsMark({ ws, s = 22 }) {
  return (
    <span
      className="wsmark"
      style={{ background: ws?.color ?? "var(--accent)", width: s, height: s }}
      aria-hidden
    >
      {initials(ws?.name ?? "?")}
    </span>
  );
}

/** "New workspace" dialog: creates it, switches to it and opens Setup to add its accounts. */
export function NewWorkspaceModal({ onClose }) {
  const app = useApp();
  const [name, setName] = useState("");
  const [busy, run] = useAction();
  const create = async () => {
    const ws = await run("create", () =>
      api("/workspaces", { method: "POST", body: { name: name.trim() } }),
    );
    if (!ws) return;
    await app.switchWorkspace(ws.id);
    app.toast(`Workspace “${ws.name}” created. Connect its accounts.`, "ok");
    onClose();
    go("/setup");
  };
  return (
    <Modal small onClose={onClose} testid="new-workspace">
      <div className="mh">
        <h2>New workspace</h2>
        <button className="iconbtn" style={{ marginLeft: "auto" }} onClick={onClose}>
          <Icon n="x" />
        </button>
      </div>
      <div className="mpad">
        <div className="flbl">Name</div>
        <div className="fld">
          <Icon n="sparkles" />
          <input
            autoFocus
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && name.trim() && create()}
            placeholder="e.g. Client: Acme Coffee"
            data-testid="new-workspace-name"
          />
        </div>
        <div className="help">
          A workspace has its own accounts, posts, inbox, analytics, topics and agent key. Your
          developer apps (X, Meta) are shared, so you don’t set them up again.
        </div>
      </div>
      <div className="mf">
        <div className="row" style={{ marginLeft: "auto" }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn pri"
            disabled={!name.trim() || busy}
            onClick={create}
            data-testid="new-workspace-create"
          >
            Create workspace
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Delete dialog: the user types the workspace name to confirm. */
function sameName(a, b) {
  const norm = (v) =>
    String(v ?? "")
      .trim()
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"');
  return norm(a) === norm(b);
}

function DeleteWorkspaceModal({ ws, onClose }) {
  const app = useApp();
  const [typed, setTyped] = useState("");
  const [busy, run] = useAction();
  const del = async () => {
    const r = await run("delete", () =>
      api(`/workspaces/${ws.id}`, { method: "DELETE", body: { confirmName: typed } }),
    );
    if (!r) return;
    app.toast(`Deleted “${ws.name}”`, "ok");
    onClose();
    await app.refresh(); // falls back to another workspace if this one was current
  };
  return (
    <Modal small onClose={onClose} testid="delete-workspace">
      <div className="mh">
        <h2>Delete “{ws.name}”?</h2>
      </div>
      <div className="mpad">
        <div className="notice bad">
          <Icon n="alert" />
          <div>
            This permanently removes the workspace’s {ws.accounts} connected account
            {ws.accounts === 1 ? "" : "s"} (their tokens are deleted from this computer and revoked
            where the platform allows it), {ws.posts} post{ws.posts === 1 ? "" : "s"}, its inbox,
            analytics, topics, activity log and agent key. Nothing is deleted on X, Facebook or
            Instagram. Developer apps and other workspaces are not touched.
          </div>
        </div>
        <div className="muted" style={{ marginTop: 12, marginBottom: 6, fontSize: 12.5 }}>
          Type <b style={{ color: "var(--text)" }}>{ws.name}</b> to confirm (exactly as shown)
        </div>
        <div className="fld">
          <input
            autoFocus
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            data-testid="delete-workspace-name"
          />
        </div>
      </div>
      <div className="mf">
        <div className="row" style={{ marginLeft: "auto" }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn danger"
            disabled={!sameName(typed, ws.name) || busy}
            onClick={del}
            data-testid="delete-workspace-ok"
          >
            Delete workspace
          </button>
        </div>
      </div>
    </Modal>
  );
}

function WorkspaceCard({ ws, only }) {
  const app = useApp();
  const [name, setName] = useState(ws.name);
  const [busy, run] = useAction();
  const [deleting, setDeleting] = useState(false);
  const current = app.workspace?.id === ws.id;
  const rename = async () => {
    const r = await run(
      "rename",
      () => api(`/workspaces/${ws.id}`, { method: "PATCH", body: { name: name.trim() } }),
      "Workspace renamed",
    );
    if (r) app.refresh();
  };
  const rotate = async () => {
    const ok = await app.confirm({
      title: "Replace this workspace’s agent key?",
      body: "MCP clients using the old key stop working for this workspace at once. `unified-social mcp` reads the new key from config.json automatically on its next call.",
      ok: "Replace key",
    });
    if (ok)
      await run(
        "rotate",
        () => api(`/workspaces/${ws.id}/agent-key/rotate`, { method: "POST" }),
        "Agent key replaced",
      );
  };
  return (
    <div className="card pad" data-testid={`workspace-${ws.id}`}>
      <div className="row" style={{ gap: 10, marginBottom: 10 }}>
        <WsMark ws={ws} s={28} />
        <div className="fld" style={{ flex: 1 }}>
          <input
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
            aria-label="Workspace name"
          />
        </div>
        {name.trim() && name.trim() !== ws.name && (
          <button className="btn sm pri" disabled={busy} onClick={rename}>
            Save
          </button>
        )}
      </div>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        {current ? (
          <span className="pill ok">Current</span>
        ) : (
          <button className="btn sm" onClick={() => app.switchWorkspace(ws.id)}>
            <Icon n="check" s={13} />
            Switch to this workspace
          </button>
        )}
        <span className="pill">
          {ws.accounts} account{ws.accounts === 1 ? "" : "s"}
        </span>
        <span className="pill">
          {ws.posts} post{ws.posts === 1 ? "" : "s"}
        </span>
        <span className="faint" style={{ fontSize: 11.5 }}>
          id {ws.id}
        </span>
        <div className="row" style={{ marginLeft: "auto", gap: 6 }}>
          <button className="btn sm" disabled={busy} onClick={rotate}>
            <Icon n="key" s={13} />
            Replace agent key
          </button>
          <button
            className="btn sm danger"
            disabled={only}
            title={only ? "You can’t delete the last workspace. Create another one first." : ""}
            onClick={() => setDeleting(true)}
            data-testid={`delete-workspace-${ws.id}`}
          >
            <Icon n="trash" s={13} />
            Delete
          </button>
        </div>
      </div>
      {deleting && <DeleteWorkspaceModal ws={ws} onClose={() => setDeleting(false)} />}
    </div>
  );
}

/** #/workspaces: create, rename, switch and delete workspaces. */
export function Workspaces() {
  const app = useApp();
  const [creating, setCreating] = useState(false);
  const list = app.workspaces;
  return (
    <div className="page" data-testid="workspaces">
      <div className="row" style={{ marginBottom: 14 }}>
        <div className="muted" style={{ fontSize: 12.5, maxWidth: 640 }}>
          Each workspace is a separate brand or client with its own accounts, posts, inbox,
          analytics, topics and activity log. Developer apps, AI settings and the X spend cap are
          shared by all workspaces on this computer.
        </div>
        <button
          className="btn pri"
          style={{ marginLeft: "auto" }}
          onClick={() => setCreating(true)}
          data-testid="workspaces-new"
        >
          <Icon n="plus" s={14} />
          New workspace
        </button>
      </div>
      <div style={{ display: "grid", gap: 12 }}>
        {list.map((ws) => (
          <WorkspaceCard key={`${ws.id}:${ws.name}`} ws={ws} only={list.length <= 1} />
        ))}
      </div>
      <div className="card pad" style={{ marginTop: 14 }}>
        <div className="row" style={{ marginBottom: 6 }}>
          <Icon n="bot" />
          <b>Agents (MCP) and workspaces</b>
        </div>
        <div className="muted" style={{ fontSize: 12 }}>
          Every workspace has its own agent key in <code>config.json</code>, and a key only works in
          its own workspace. <code>unified-social mcp</code> loads all of them, so your agent can
          call <code>list_workspaces</code> and pass <code>workspace</code> to any tool. To give an
          agent just one client, run{" "}
          <code>unified-social mcp --workspace {app.workspace?.id ?? 1}</code>. Agents still only
          draft and propose; approving, scheduling, publishing and sending stay with you.
        </div>
      </div>
      {creating && <NewWorkspaceModal onClose={() => setCreating(false)} />}
    </div>
  );
}
