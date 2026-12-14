import { useState } from "react";
import { api, serviceUrl } from "../api.js";
import { Icon } from "../lib/icons.jsx";
import { fmtDateTime } from "../lib/format.js";
import { useApp } from "../state/app.jsx";
import { useApi } from "../state/useApi.js";
import { Copyable, EmptyState, Modal, Notice, Seg, useAction } from "../ui/common.jsx";

export const ROLE_INFO = {
  viewer: { label: "Viewer", desc: "Reads everything; changes nothing." },
  editor: {
    label: "Editor",
    desc: "Creates posts, edits Suggested/Draft/Pending posts, uploads media, edits campaigns, drafts replies.",
  },
  publisher: {
    label: "Publisher",
    desc: "Editor + approve, schedule, publish, send replies, move posts back to Draft.",
  },
  admin: {
    label: "Admin",
    desc: "In each assigned workspace: delete campaigns, connect accounts, workspace settings, and invite/manage Viewer, Editor and Publisher. Only the owner grants Admin.",
  },
  owner: { label: "Owner", desc: "Everything, in every workspace. Can't be changed." },
};

export function RoleBadge({ role }) {
  const cls = { owner: "ok", admin: "info", publisher: "info", editor: "", viewer: "" }[role] ?? "";
  return (
    <span className={`pill ${cls}`} data-testid="role-badge">
      {ROLE_INFO[role]?.label ?? role}
    </span>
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

const rowStyle = { gap: 10, padding: "8px 0", borderTop: "1px solid var(--border)" };

const WS_ROLES = ["viewer", "editor", "publisher", "admin"];

/** Rows of { workspaceId, role } with add/remove, used by the invite dialog. */
function AssignmentRows({ rows, setRows, workspaces, roles = WS_ROLES }) {
  const used = new Set(rows.map((r) => r.workspaceId));
  const free = workspaces.filter((w) => !used.has(w.id));
  return (
    <div style={{ display: "grid", gap: 6 }} data-testid="assign-rows">
      {rows.map((r, i) => (
        <div key={r.workspaceId} className="row" style={{ gap: 8 }}>
          <select
            className="sel"
            style={{ flex: 1 }}
            value={r.workspaceId}
            onChange={(e) =>
              setRows(
                rows.map((x, j) => (j === i ? { ...x, workspaceId: Number(e.target.value) } : x)),
              )
            }
          >
            {workspaces
              .filter((w) => w.id === r.workspaceId || !used.has(w.id))
              .map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
          </select>
          <select
            className="sel"
            value={r.role}
            onChange={(e) =>
              setRows(rows.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)))
            }
            data-testid={`assign-role-${r.workspaceId}`}
          >
            {roles.map((x) => (
              <option key={x} value={x}>
                {ROLE_INFO[x].label}
              </option>
            ))}
          </select>
          <button
            className="iconbtn"
            title="Remove"
            disabled={rows.length === 1}
            onClick={() => setRows(rows.filter((_, j) => j !== i))}
          >
            <Icon n="x" s={14} />
          </button>
        </div>
      ))}
      {free.length > 0 && (
        <button
          className="btn sm"
          style={{ justifySelf: "start" }}
          onClick={() => setRows([...rows, { workspaceId: free[0].id, role: "viewer" }])}
          data-testid="assign-add"
        >
          <Icon n="plus" s={12} />
          Add another workspace
        </button>
      )}
    </div>
  );
}

function InviteDialog({ onClose, onDone, workspaces }) {
  const app = useApp();
  const assignable = app.role === "owner" ? WS_ROLES : ["viewer", "editor", "publisher"];
  const [rows, setRows] = useState([
    { workspaceId: app.workspace?.id ?? workspaces[0]?.id, role: "editor" },
  ]);
  const [note, setNote] = useState("");
  const [hours, setHours] = useState("72");
  const [made, setMade] = useState(null);
  const [busy, run] = useAction();
  const create = async () => {
    const r = await run("invite", () =>
      api("/invites", {
        method: "POST",
        body: {
          roles: rows,
          note: note.trim() || undefined,
          expiresInHours: Number(hours),
        },
      }),
    );
    if (r) {
      setMade(r);
      onDone();
    }
  };
  return (
    <Modal small onClose={onClose} testid="invite-dialog">
      <div className="mh">
        <h2>Invite someone</h2>
        <button
          className="iconbtn"
          style={{ marginLeft: "auto" }}
          onClick={onClose}
          aria-label="Close"
        >
          <Icon n="x" />
        </button>
      </div>
      <div className="mpad">
        {made ? (
          <>
            <Notice kind="ok">
              Send this link to them privately. It works once and expires{" "}
              {fmtDateTime(made.expiresAt)}.
            </Notice>
            <div style={{ marginTop: 10 }} data-testid="invite-link">
              <Copyable value={made.url} />
            </div>
            <div className="help" style={{ marginTop: 8 }}>
              They choose their own username and password. The link isn't shown again; revoke it
              below if it goes to the wrong person.
            </div>
          </>
        ) : (
          <>
            <div className="flbl">Workspaces and roles</div>
            <AssignmentRows
              rows={rows}
              setRows={setRows}
              workspaces={workspaces}
              roles={assignable}
            />
            <div className="help" style={{ marginTop: 6 }}>
              {assignable.map((r) => `${ROLE_INFO[r].label}: ${ROLE_INFO[r].desc}`).join(" ")}
            </div>
            <div className="flbl" style={{ marginTop: 12 }}>
              Note (who it's for)
            </div>
            <div className="fld" style={{ marginBottom: 10 }}>
              <input
                value={note}
                maxLength={120}
                placeholder="e.g. Sam, freelance copywriter"
                onChange={(e) => setNote(e.target.value)}
                data-testid="invite-note"
              />
            </div>
            <div className="flbl">Link expires after</div>
            <Seg
              value={hours}
              onChange={setHours}
              options={[
                ["24", "1 day"],
                ["72", "3 days"],
                ["168", "7 days"],
              ]}
            />
          </>
        )}
      </div>
      <div className="mf">
        <div className="row" style={{ marginLeft: "auto" }}>
          <button className="btn" onClick={onClose}>
            {made ? "Done" : "Cancel"}
          </button>
          {!made && (
            <button
              className="btn pri"
              disabled={Boolean(busy)}
              onClick={create}
              data-testid="invite-create"
            >
              <Icon n="link" s={13} />
              Create invite link
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** One person and their workspace assignments (Admin included, assigned per workspace). */
function UserRow({ u, me, isOwner, workspaces, assignable, busy, run, reload, onReset, onDelete }) {
  const app = useApp();
  const [adding, setAdding] = useState("");
  const locked = u.isOwner || u.id === me;
  const assigned = new Set((u.roles ?? []).map((r) => r.workspaceId));
  const free = workspaces.filter((w) => !assigned.has(w.id));
  const setRole = async (workspaceId, role) => {
    if (role === null) {
      const ok = await app.confirm({
        title: `Remove ${u.displayName} from ${workspaces.find((w) => w.id === workspaceId)?.name}?`,
        body: "They lose access to that workspace at once, including through their tokens.",
        ok: "Remove",
        danger: true,
      });
      if (!ok) return;
    }
    const r = await run(
      `role${u.id}`,
      () => api(`/users/${u.id}/roles/${workspaceId}`, { method: "PUT", body: { role } }),
      role ? `${u.displayName} is now ${ROLE_INFO[role].label} there` : "Removed",
    );
    if (r) reload();
  };
  const toggle = async () => {
    const disable = u.status === "active";
    if (disable) {
      const ok = await app.confirm({
        title: `Disable ${u.displayName}?`,
        body: "Signs them out everywhere and stops their tokens at once. Their access is kept so you can re-enable them.",
        ok: "Disable",
        danger: true,
      });
      if (!ok) return;
    }
    const r = await run(`st${u.id}`, () =>
      api(`/users/${u.id}/${disable ? "disable" : "enable"}`, { method: "POST" }),
    );
    if (r) reload();
  };
  return (
    <div
      style={{ padding: "10px 0", borderTop: "1px solid var(--border)" }}
      data-testid={`user-${u.username}`}
    >
      <div className="row" style={{ gap: 10 }}>
        <span
          className="avatar"
          style={{ width: 28, height: 28, fontSize: 11, background: "var(--grad)" }}
        >
          {u.displayName.slice(0, 2).toUpperCase()}
        </span>
        <div style={{ minWidth: 0 }}>
          <b style={{ opacity: u.status === "active" ? 1 : 0.5 }}>{u.displayName}</b>
          {u.id === me && <span className="faint"> (you)</span>}
          <div className="faint" style={{ fontSize: 11.5 }}>
            @{u.username}
            {u.isOwner
              ? " · installation owner"
              : u.lastLoginAt
                ? ` · last sign-in ${fmtDateTime(u.lastLoginAt)}`
                : " · never signed in"}
            {u.lockedUntil ? " · locked after failed sign-ins" : ""}
          </div>
        </div>
        <div className="row" style={{ marginLeft: "auto", gap: 8 }}>
          {u.status !== "active" && <span className="pill bad">Disabled</span>}
          {u.isOwner && (
            <span className="pill ok" data-testid="role-badge">
              Owner (all workspaces)
            </span>
          )}
          {isOwner && !u.isOwner && (
            <>
              {app.me?.via === "local" && (
                <button className="btn sm" onClick={() => onReset(u)} title="One-time reset link">
                  <Icon n="key" s={12} />
                  Reset password
                </button>
              )}
              <button className="btn sm" onClick={toggle} data-testid={`toggle-${u.username}`}>
                {u.status === "active" ? "Disable" : "Enable"}
              </button>
              <button
                className="btn sm"
                style={{ color: "#f87171" }}
                onClick={() => onDelete(u)}
                data-testid={`delete-${u.username}`}
              >
                <Icon n="trash" s={12} />
                Delete
              </button>
            </>
          )}
        </div>
      </div>
      {!u.isOwner && (
        <div
          className="row"
          style={{ gap: 6, flexWrap: "wrap", margin: "8px 0 0 38px" }}
          data-testid={`assignments-${u.username}`}
        >
          {(u.roles ?? []).length === 0 && (
            <span className="pill warn">Not in any workspace yet</span>
          )}
          {(u.roles ?? []).map((r) => (
            <span key={r.workspaceId} className="chip on" style={{ gap: 6, paddingRight: 4 }}>
              {r.workspaceName}
              {locked || (r.role === "admin" && !isOwner) ? (
                <b style={{ marginLeft: 4 }}>{ROLE_INFO[r.role]?.label}</b>
              ) : (
                <>
                  <select
                    className="sel"
                    style={{ height: 24, padding: "0 6px", fontSize: 12 }}
                    value={r.role}
                    disabled={Boolean(busy)}
                    onChange={(e) => setRole(r.workspaceId, e.target.value)}
                    data-testid={`role-select-${u.username}-${r.workspaceId}`}
                  >
                    {(r.role === "admin" && isOwner ? WS_ROLES : assignable).map((x) => (
                      <option key={x} value={x}>
                        {ROLE_INFO[x].label}
                      </option>
                    ))}
                  </select>
                  <button
                    className="iconbtn"
                    style={{ width: 22, height: 22 }}
                    title="Remove from workspace"
                    onClick={() => setRole(r.workspaceId, null)}
                  >
                    <Icon n="x" s={12} />
                  </button>
                </>
              )}
            </span>
          ))}
          {!locked && free.length > 0 && (
            <select
              className="sel"
              style={{ height: 28, fontSize: 12 }}
              value={adding}
              onChange={(e) => {
                const id = Number(e.target.value);
                setAdding("");
                if (id) setRole(id, assignable.includes("viewer") ? "viewer" : assignable[0]);
              }}
              data-testid={`assign-add-${u.username}`}
            >
              <option value="">+ Add to workspace…</option>
              {free.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
    </div>
  );
}

function DeleteUserDialog({ user, onClose, onDone }) {
  const [typed, setTyped] = useState("");
  const [busy, run] = useAction();
  const match = typed.trim() === user.username;
  const go = async () => {
    const r = await run(
      "del",
      () => api(`/users/${user.id}`, { method: "DELETE" }),
      `${user.displayName} deleted`,
    );
    if (r) {
      onDone();
      onClose();
    }
  };
  return (
    <Modal small onClose={onClose} testid="delete-user-dialog">
      <div className="mh">
        <h2>Delete {user.displayName}?</h2>
        <button
          className="iconbtn"
          style={{ marginLeft: "auto" }}
          onClick={onClose}
          aria-label="Close"
        >
          <Icon n="x" />
        </button>
      </div>
      <div className="mpad">
        <Notice kind="bad">
          This permanently removes their sign-in. Sessions and API/MCP tokens stop at once, and they
          lose every workspace role. Their posts, campaigns and audit history stay. You can invite
          the username <b>@{user.username}</b> again afterward.
        </Notice>
        <div className="flbl" style={{ marginTop: 12 }}>
          Type <b>{user.username}</b> to confirm
        </div>
        <div className="fld">
          <input
            autoFocus
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={user.username}
            data-testid="delete-user-confirm"
            autoComplete="off"
          />
        </div>
      </div>
      <div className="mf">
        <div className="row" style={{ marginLeft: "auto" }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn"
            style={{ color: "#f87171" }}
            disabled={!match || Boolean(busy)}
            onClick={go}
            data-testid="delete-user-submit"
          >
            <Icon n="trash" s={13} />
            Delete user
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** #/users: every person, their access (Admin of all workspaces, or assignments), invites. */
export function UsersRoles() {
  const app = useApp();
  const [data, error, reload] = useApi("/users?all=true");
  const [invites, , reloadInv] = useApi("/invites");
  const [inviting, setInviting] = useState(false);
  const [reset, setReset] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [busy, run] = useAction();
  if (!app.can("users.manage"))
    return (
      <div className="page">
        <Notice kind="warn">Your role ({app.roleLabel}) can't manage users here.</Notice>
      </div>
    );
  if (error) return <Notice kind="bad">{error}</Notice>;
  if (!data) return <div className="faint">Loading…</div>;
  const me = app.me?.user?.id;
  const isOwner = app.role === "owner";
  const workspaces = data.workspaces ?? app.workspaces.map((w) => ({ id: w.id, name: w.name }));
  const makeReset = async (u) => {
    const r = await run(`rs${u.id}`, () =>
      api(`/users/${u.id}/password-reset`, { method: "POST" }),
    );
    if (r) setReset({ user: u, ...r });
  };
  const revokeInvite = async (i) => {
    const r = await run(
      `inv${i.id}`,
      () => api(`/invites/${i.id}`, { method: "DELETE" }),
      "Invite revoked",
    );
    if (r) reloadInv();
  };
  const pending = (invites ?? []).filter((i) => i.status === "pending");
  return (
    <div className="page" data-testid="users-page">
      <Section
        icon="users"
        title="People"
        testid="users-members"
        right={
          <button
            className="btn pri sm"
            onClick={() => setInviting(true)}
            data-testid="invite-open"
          >
            <Icon n="plus" s={13} />
            Invite someone
          </button>
        }
      >
        <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
          The owner has every workspace. Everyone else — including Admins — sees only the workspaces
          they're added to, with a role in each. Changes apply on their next click, tokens included.
        </div>
        {data.users.map((u) => (
          <UserRow
            key={u.id}
            u={u}
            me={me}
            isOwner={isOwner}
            workspaces={workspaces}
            assignable={
              data.assignableRoles ?? (isOwner ? WS_ROLES : ["viewer", "editor", "publisher"])
            }
            busy={busy}
            run={run}
            reload={reload}
            onReset={makeReset}
            onDelete={setDeleting}
          />
        ))}
      </Section>
      <Section icon="link" title="Pending invites" testid="users-invites">
        {pending.length === 0 ? (
          <EmptyState sm icon="link" title="No pending invites" />
        ) : (
          pending.map((i) => (
            <div key={i.id} className="row" style={rowStyle} data-testid={`invite-${i.id}`}>
              <b>{i.note || "Invite"}</b>
              {i.roles.map((r) => (
                <span key={r.workspaceId} className="chip on">
                  {r.workspaceName} · {ROLE_INFO[r.role]?.label}
                </span>
              ))}
              <span className="faint" style={{ fontSize: 11.5 }}>
                expires {fmtDateTime(i.expiresAt)}
              </span>
              <button
                className="btn sm"
                style={{ marginLeft: "auto" }}
                onClick={() => revokeInvite(i)}
              >
                Revoke
              </button>
            </div>
          ))
        )}
      </Section>
      <Section icon="eye" title="What each role can do" testid="users-roles-help">
        <div style={{ display: "grid", gap: 6 }}>
          {[...WS_ROLES, "admin", "owner"].map((r) => (
            <div key={r} className="row" style={{ gap: 10, alignItems: "flex-start" }}>
              <div style={{ width: 84 }}>
                <RoleBadge role={r} />
              </div>
              <span className="muted" style={{ fontSize: 12.5 }}>
                {ROLE_INFO[r].desc}
              </span>
            </div>
          ))}
        </div>
      </Section>
      {inviting && (
        <InviteDialog
          onClose={() => setInviting(false)}
          onDone={reloadInv}
          workspaces={workspaces}
        />
      )}
      {deleting && (
        <DeleteUserDialog user={deleting} onClose={() => setDeleting(null)} onDone={reload} />
      )}
      {reset && (
        <Modal small onClose={() => setReset(null)}>
          <div className="mh">
            <h2>Password reset link for {reset.user.displayName}</h2>
          </div>
          <div className="mpad">
            <Copyable value={reset.url} />
            <div className="help" style={{ marginTop: 8 }}>
              Works once, for 24 hours. Their current password keeps working until they use it.
            </div>
          </div>
          <div className="mf">
            <div className="row" style={{ marginLeft: "auto" }}>
              <button className="btn pri" onClick={() => setReset(null)}>
                Done
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

const SCOPES = [
  ["full", "Everything my role allows"],
  ["drafting", "Drafting (create & edit posts, media, replies)"],
  ["analytics", "Analytics (read stats only)"],
  ["read", "Read-only"],
];

function tokenStatus(t) {
  if (t.status === "revoked") return <span className="pill">Revoked</span>;
  if (t.status === "expired") return <span className="pill warn">Expired</span>;
  return <span className="pill ok">Active</span>;
}

/** #/tokens: every user's own personal API/MCP tokens. */
export function MyTokens() {
  const app = useApp();
  const [tokens, error, reload] = useApi("/me/tokens");
  const [name, setName] = useState("");
  const [scope, setScope] = useState("full");
  const [wsOnly, setWsOnly] = useState(false);
  const [picked, setPicked] = useState(() => new Set());
  const [days, setDays] = useState("90");
  const [made, setMade] = useState(null);
  const [busy, run] = useAction();
  if (app.me && !app.me.user)
    return (
      <div className="page">
        <Notice>
          Personal tokens belong to signed-in people. Agent keys are under Network access.
        </Notice>
      </div>
    );
  if (error) return <Notice kind="bad">{error}</Notice>;
  const create = async () => {
    const r = await run("create", () =>
      api("/me/tokens", {
        method: "POST",
        body: {
          name: name.trim(),
          scopes: [scope],
          workspaceIds: wsOnly && picked.size ? [...picked] : null,
          expiresInDays: days === "never" ? null : Number(days),
        },
      }),
    );
    if (r) {
      setMade(r);
      setName("");
      reload();
    }
  };
  const revoke = async (t) => {
    const ok = await app.confirm({
      title: `Revoke “${t.name}”?`,
      body: "Anything using it stops working at once.",
      ok: "Revoke",
      danger: true,
    });
    if (!ok) return;
    const r = await run(
      `rv${t.id}`,
      () => api(`/me/tokens/${t.id}`, { method: "DELETE" }),
      "Token revoked",
    );
    if (r) reload();
  };
  const wsName = (id) => app.workspaces?.find((w) => w.id === id)?.name ?? `#${id}`;
  return (
    <div className="page" data-testid="tokens-page">
      <Section icon="key" title="Create a personal token" testid="token-create">
        <div className="muted" style={{ fontSize: 12, marginBottom: 10 }}>
          For scripts and MCP clients (Claude, Cursor…). A token can never do more than your role (
          {app.roleLabel}) — if your role changes, the token follows on its next use.
        </div>
        <div className="fields" style={{ gridTemplateColumns: "1.2fr 1fr" }}>
          <div>
            <div className="flbl">Name</div>
            <div className="fld">
              <input
                value={name}
                maxLength={60}
                placeholder="e.g. Claude on my laptop"
                onChange={(e) => setName(e.target.value)}
                data-testid="token-name"
              />
            </div>
          </div>
          <div>
            <div className="flbl">Access</div>
            <select
              className="sel"
              style={{ width: "100%" }}
              value={scope}
              onChange={(e) => setScope(e.target.value)}
              data-testid="token-scope"
            >
              {SCOPES.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="row" style={{ gap: 14, margin: "10px 0", flexWrap: "wrap" }}>
          <label className="row" style={{ gap: 6, fontSize: 12.5 }}>
            <input
              type="checkbox"
              checked={wsOnly}
              onChange={(e) => {
                setWsOnly(e.target.checked);
                if (e.target.checked && !picked.size && app.workspace)
                  setPicked(new Set([app.workspace.id]));
              }}
              data-testid="token-limit"
            />
            Limit to specific workspaces
          </label>
          <div className="row" style={{ gap: 6 }}>
            <span className="muted" style={{ fontSize: 12.5 }}>
              Expires
            </span>
            <Seg
              small
              value={days}
              onChange={setDays}
              options={[
                ["30", "30 days"],
                ["90", "90 days"],
                ["365", "1 year"],
                ["never", "Never"],
              ]}
            />
          </div>
          <button
            className="btn pri"
            style={{ marginLeft: "auto" }}
            disabled={Boolean(busy) || !name.trim() || (wsOnly && !picked.size)}
            onClick={create}
            data-testid="token-submit"
          >
            <Icon n="plus" s={13} />
            Create token
          </button>
        </div>
        {wsOnly && (
          <div
            className="row"
            style={{ gap: 6, flexWrap: "wrap", marginBottom: 10 }}
            data-testid="token-workspaces"
          >
            {app.workspaces.map((w) => (
              <button
                key={w.id}
                className={`chip ${picked.has(w.id) ? "on" : ""}`}
                onClick={() => {
                  const next = new Set(picked);
                  if (next.has(w.id)) next.delete(w.id);
                  else next.add(w.id);
                  setPicked(next);
                }}
                data-testid={`token-ws-${w.id}`}
              >
                {picked.has(w.id) && <Icon n="check" s={12} />}
                {w.name}
              </button>
            ))}
          </div>
        )}
        {made && (
          <div data-testid="token-made">
            <Notice kind="ok">
              Copy “{made.name}” now — it isn't shown again (only its hash is stored).
            </Notice>
            <div style={{ marginTop: 8 }}>
              <Copyable value={made.token} />
            </div>
          </div>
        )}
      </Section>
      <Section icon="list" title="Your tokens" testid="token-list">
        {tokens && tokens.length === 0 && <EmptyState sm icon="key" title="No tokens yet" />}
        {(tokens ?? []).map((t) => (
          <div key={t.id} className="row" style={rowStyle} data-testid={`token-${t.id}`}>
            <div style={{ minWidth: 0 }}>
              <b style={{ opacity: t.status === "active" ? 1 : 0.5 }}>{t.name}</b>{" "}
              <code className="faint" style={{ fontSize: 11 }}>
                {t.prefix}…
              </code>
              <div className="faint" style={{ fontSize: 11.5 }}>
                {t.scopes.join(", ")} ·{" "}
                {t.workspaceIds?.length
                  ? t.workspaceIds.map(wsName).join(", ")
                  : "all my workspaces"}{" "}
                · created {fmtDateTime(t.createdAt)} ·{" "}
                {t.expiresAt ? `expires ${fmtDateTime(t.expiresAt)}` : "never expires"} ·{" "}
                {t.lastUsedAt
                  ? `last used ${fmtDateTime(t.lastUsedAt)}${t.lastUsedIp ? ` from ${t.lastUsedIp}` : ""}`
                  : "never used"}
              </div>
            </div>
            <div className="row" style={{ marginLeft: "auto", gap: 8 }}>
              {tokenStatus(t)}
              {t.status === "active" && (
                <button
                  className="btn sm"
                  onClick={() => revoke(t)}
                  data-testid={`token-revoke-${t.id}`}
                >
                  Revoke
                </button>
              )}
            </div>
          </div>
        ))}
      </Section>
      <Section icon="bot" title="Use it with MCP" testid="token-mcp">
        <div className="muted" style={{ fontSize: 12.5 }}>
          Point your MCP client at <code>{serviceUrl("/mcp")}</code> with the header{" "}
          <code>Authorization: Bearer usp_…</code>. If your role can't do something, the tool
          answers with a clear message such as “Your role (Editor) can't approve posts.”
        </div>
      </Section>
    </div>
  );
}
