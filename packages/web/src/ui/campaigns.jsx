import { useState } from "react";
import { api } from "../api.js";
import { Icon } from "../lib/icons.jsx";
import { useApp } from "../state/app.jsx";

export const CAMPAIGN_COLORS = [
  "#22d3ee",
  "#a78bfa",
  "#f59e0b",
  "#22c55e",
  "#f472b6",
  "#f87171",
  "#60a5fa",
  "#facc15",
];

/** Create a campaign; returns it (and refreshes the app's campaign list). */
export async function createCampaign(app, body) {
  const c = await api("/campaigns", { method: "POST", body });
  await app.refresh();
  return c;
}

/**
 * Multi-select campaign picker (0..n) with inline create. Archived campaigns stay visible only
 * when the post is already in them.
 */
export function CampaignPicker({ value, onChange, saved, compact }) {
  const app = useApp();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const all = app.campaigns ?? [];
  // Roles that can't tag posts (Viewer) see the post's campaigns, read-only.
  const ro = !app.can("campaigns.edit");
  const list = all.filter((c) =>
    ro ? value.includes(c.id) : c.status === "active" || value.includes(c.id),
  );
  const toggle = (id) =>
    onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  const add = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const c = await createCampaign(app, {
        name: name.trim(),
        color: CAMPAIGN_COLORS[all.length % CAMPAIGN_COLORS.length],
      });
      setName("");
      setAdding(false);
      onChange([...value, c.id]);
    } catch (e) {
      app.toast(e.message, "bad");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-testid="campaign-picker">
      {!compact && (
        <div className="flbl">
          Campaigns{" "}
          <span className="faint" style={{ fontWeight: 400 }}>
            {ro
              ? ""
              : `· optional, any number${saved ? " · saved right away, doesn’t change approval" : ""}`}
          </span>
        </div>
      )}
      <div className="camp-pick">
        {ro &&
          list.map((c) => (
            <span
              key={c.id}
              className="chip on"
              data-testid={`camp-${c.id}`}
              style={{ cursor: "default" }}
            >
              <span className="camp-dot" style={{ background: c.color }} />
              {c.name}
            </span>
          ))}
        {ro && list.length === 0 && (
          <span className="faint" style={{ fontSize: 11.5 }}>
            Not in a campaign
          </span>
        )}
        {!ro &&
          list.map((c) => (
            <button
              type="button"
              key={c.id}
              className={`chip ${value.includes(c.id) ? "on" : ""}`}
              onClick={() => toggle(c.id)}
              data-testid={`camp-${c.id}`}
              aria-pressed={value.includes(c.id)}
            >
              <span className="camp-dot" style={{ background: c.color }} />
              {c.name}
              {value.includes(c.id) && <Icon n="check" s={12} />}
            </button>
          ))}
        {ro ? null : adding ? (
          <span className="row" style={{ gap: 4 }}>
            <span className="fld" style={{ padding: "3px 8px", width: 180 }}>
              <input
                autoFocus
                placeholder="Campaign name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") add();
                  if (e.key === "Escape") setAdding(false);
                }}
                data-testid="new-campaign-name"
              />
            </span>
            <button
              type="button"
              className="btn sm pri"
              disabled={busy || !name.trim()}
              onClick={add}
              data-testid="new-campaign-add"
            >
              Add
            </button>
          </span>
        ) : (
          <button
            type="button"
            className="chip"
            onClick={() => setAdding(true)}
            data-testid="new-campaign"
          >
            <Icon n="plus" s={12} />
            New campaign
          </button>
        )}
        {!ro && list.length === 0 && !adding && (
          <span className="faint" style={{ fontSize: 11.5 }}>
            No campaigns yet
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * Compact "Campaigns (n)" button with a drop-down picker, for "Send to Kanban" / "Queue reply":
 * the post created there joins the picked campaigns. Hidden when there are no campaigns and the
 * user can still create one inline from the drop-down.
 */
export function CampaignMenu({ value, onChange }) {
  const [open, setOpen] = useState(false);
  const app = useApp();
  const names = (app.campaigns ?? []).filter((c) => value.includes(c.id)).map((c) => c.name);
  return (
    <span style={{ position: "relative" }}>
      <button
        type="button"
        className={`btn sm ${value.length ? "ok" : ""}`}
        onClick={() => setOpen(!open)}
        title={names.length ? `Campaigns: ${names.join(", ")}` : "Add the new post to campaigns"}
        data-testid="campaign-menu"
      >
        <Icon n="target" s={13} />
        {value.length ? `Campaigns (${value.length})` : "Campaign"}
      </button>
      {open && (
        <div
          className="card"
          style={{
            position: "absolute",
            zIndex: 30,
            right: 0,
            top: "calc(100% + 4px)",
            width: 300,
            padding: 10,
            boxShadow: "var(--shadow)",
          }}
          data-testid="campaign-menu-pop"
        >
          <div className="flbl" style={{ marginTop: 0 }}>
            Add the post to campaigns
          </div>
          <CampaignPicker value={value} onChange={onChange} compact />
          <div className="row" style={{ marginTop: 8 }}>
            <button
              type="button"
              className="btn sm"
              style={{ marginLeft: "auto" }}
              onClick={() => setOpen(false)}
            >
              Done
            </button>
          </div>
        </div>
      )}
    </span>
  );
}
