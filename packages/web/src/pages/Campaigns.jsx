import { useState } from "react";
import { plural } from "../lib/plural.js";
import { api } from "../api.js";
import { Icon, PIcon } from "../lib/icons.jsx";
import { colInfo } from "../lib/board.js";
import { fmt, fmtDateTime, pct, zonedParts } from "../lib/format.js";
import { platformName } from "../lib/platforms.js";
import { go } from "../router.js";
import { useApp } from "../state/app.jsx";
import { useApi } from "../state/useApi.js";
import { CAMPAIGN_COLORS } from "../ui/campaigns.jsx";
import { EmptyState, Modal, Notice, Seg, useAction } from "../ui/common.jsx";

/** Board stages shown in the counts and the stacked bar (same colors as the Kanban). */
const STAGES = [
  ["suggested", "AI suggested", "AI suggested"],
  ["draft", "draft", "drafts"],
  ["approved", "approved", "approved"],
  ["scheduled", "scheduled", "scheduled"],
  ["published", "published", "published"],
];
const stageText = ([k, one, many], counts) => plural(counts[k], one, many);
const stageColor = (k) => colInfo(k === "draft" ? "draft" : k).c;
const dates = (c) =>
  c.startsOn || c.endsOn
    ? `${c.startsOn ? fmtD(c.startsOn) : "…"} – ${c.endsOn ? fmtD(c.endsOn) : "…"}`
    : "No dates";
function fmtD(day) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function StageBar({ counts }) {
  const total = counts?.total ?? 0;
  return (
    <>
      <div className="stage-bar">
        {total > 0 &&
          STAGES.map(([k]) =>
            counts[k] ? (
              <span
                key={k}
                style={{ width: `${(counts[k] / total) * 100}%`, background: stageColor(k) }}
              />
            ) : null,
          )}
      </div>
      <div className="row faint" style={{ gap: 10, fontSize: 11.5, flexWrap: "wrap" }}>
        {total === 0
          ? "No posts yet"
          : STAGES.filter(([k]) => counts[k]).map((st) => (
              <span key={st[0]} className="row" style={{ gap: 4 }}>
                <span className="camp-dot" style={{ background: stageColor(st[0]) }} />
                {stageText(st, counts)}
              </span>
            ))}
      </div>
    </>
  );
}

/** Create / edit form. */
function CampaignForm({ initial, onClose, onSaved }) {
  const app = useApp();
  const [busy, run] = useAction();
  const [f, setF] = useState(() => ({
    name: initial?.name ?? "",
    color: initial?.color ?? CAMPAIGN_COLORS[(app.campaigns?.length ?? 0) % CAMPAIGN_COLORS.length],
    startsOn: initial?.startsOn ?? "",
    endsOn: initial?.endsOn ?? "",
    brief: initial?.brief ?? "",
  }));
  const set = (p) => setF((x) => ({ ...x, ...p }));
  const save = () =>
    run(
      "save",
      () =>
        api(initial ? `/campaigns/${initial.id}` : "/campaigns", {
          method: initial ? "PATCH" : "POST",
          body: { ...f, startsOn: f.startsOn || null, endsOn: f.endsOn || null },
        }),
      initial ? "Campaign saved" : "Campaign created",
    ).then((c) => c && onSaved(c));
  return (
    <Modal small onClose={onClose} testid="campaign-form">
      <div className="mh">
        <h2>{initial ? "Edit campaign" : "New campaign"}</h2>
      </div>
      <div className="mpad">
        <div className="flbl">Name</div>
        <div className="fld">
          <input
            value={f.name}
            autoFocus
            placeholder="e.g. Holiday gift guide"
            onChange={(e) => set({ name: e.target.value })}
            data-testid="campaign-name"
          />
        </div>
        <div className="flbl">Color</div>
        <div className="row" style={{ gap: 6 }}>
          {CAMPAIGN_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={c}
              onClick={() => set({ color: c })}
              style={{
                width: 22,
                height: 22,
                borderRadius: "50%",
                background: c,
                border: f.color === c ? "2px solid var(--text)" : "2px solid transparent",
              }}
            />
          ))}
        </div>
        <div className="fields" style={{ gridTemplateColumns: "1fr 1fr" }}>
          <div>
            <div className="flbl">Starts (optional)</div>
            <div className="fld">
              <Icon n="cal" />
              <input
                type="date"
                value={f.startsOn}
                onChange={(e) => set({ startsOn: e.target.value })}
              />
            </div>
          </div>
          <div>
            <div className="flbl">Ends (optional)</div>
            <div className="fld">
              <Icon n="cal" />
              <input
                type="date"
                value={f.endsOn}
                onChange={(e) => set({ endsOn: e.target.value })}
              />
            </div>
          </div>
        </div>
        <div className="flbl">Brief</div>
        <textarea
          className="medit"
          style={{ minHeight: 90 }}
          placeholder="Goal, audience, key messages, hashtags. MCP agents read this with get_campaign."
          value={f.brief}
          onChange={(e) => set({ brief: e.target.value })}
          data-testid="campaign-brief"
        />
      </div>
      <div className="mf">
        <div className="row" style={{ marginLeft: "auto" }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn pri"
            disabled={!f.name.trim() || !!busy}
            onClick={save}
            data-testid="campaign-save"
          >
            <Icon n="check" />
            {initial ? "Save" : "Create campaign"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Month grid of the campaign's scheduled and published posts. */
function MiniCalendar({ posts, tz, color }) {
  const dated = posts
    .map((p) => ({ ...p, when: p.publishedAt ?? p.scheduledAt }))
    .filter((p) => p.when && ["scheduled", "published", "missed"].includes(p.stage));
  const anchor =
    dated.find((p) => p.stage === "scheduled")?.when ??
    dated[dated.length - 1]?.when ??
    new Date().toISOString();
  const [ym, setYm] = useState(() => zonedParts(anchor, tz).date.slice(0, 7));
  const [y, m] = ym.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const start = new Date(first.getTime() - first.getUTCDay() * 86400_000);
  const days = Array.from({ length: 42 }, (_, i) => new Date(start.getTime() + i * 86400_000));
  const byDay = {};
  for (const p of dated) (byDay[zonedParts(p.when, tz).date] ??= []).push(p);
  const shift = (n) => {
    const d = new Date(Date.UTC(y, m - 1 + n, 1));
    setYm(d.toISOString().slice(0, 7));
  };
  return (
    <div data-testid="campaign-calendar">
      <div className="row" style={{ marginBottom: 8 }}>
        <b>
          {first.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}
        </b>
        <div className="row" style={{ marginLeft: "auto", gap: 4 }}>
          <button className="btn sm" onClick={() => shift(-1)} aria-label="Previous month">
            ‹
          </button>
          <button className="btn sm" onClick={() => shift(1)} aria-label="Next month">
            ›
          </button>
        </div>
      </div>
      <div className="mini-cal faint" style={{ fontSize: 10.5, marginBottom: 4 }}>
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
          <span key={d} style={{ paddingLeft: 5 }}>
            {d}
          </span>
        ))}
      </div>
      <div className="mini-cal">
        {days.map((d) => {
          const key = d.toISOString().slice(0, 10);
          return (
            <div key={key} className={`d ${d.getUTCMonth() !== m - 1 ? "out" : ""}`}>
              {d.getUTCDate()}
              {(byDay[key] ?? []).map((p) => (
                <span
                  key={p.id}
                  className="ev"
                  title={`${colInfo(p.status).n} · ${fmtDateTime(p.when, tz)} · ${p.content}`}
                  style={{
                    background: `${p.stage === "published" ? "#64748b" : color}33`,
                    color: p.stage === "published" ? "var(--muted)" : color,
                  }}
                  onClick={() => go(`/publishing/post/${p.id}`)}
                >
                  {p.content}
                </span>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CampaignDetail({ id }) {
  const app = useApp();
  const [c, err, reload] = useApi(`/campaigns/${id}`);
  const [a] = useApi(`/campaigns/${id}/analytics`);
  const [editing, setEditing] = useState(false);
  const [busy, run] = useAction();
  if (err)
    return (
      <div className="card camp-pad">
        <EmptyState icon="alert" title="Campaign not found">
          {err}
        </EmptyState>
      </div>
    );
  if (!c) return <div className="card faint">Loading…</div>;
  const after = () => {
    reload();
    app.refresh();
  };
  const archive = () =>
    run(
      "archive",
      () =>
        api(`/campaigns/${c.id}/${c.status === "archived" ? "unarchive" : "archive"}`, {
          method: "POST",
        }),
      c.status === "archived" ? "Campaign restored" : "Campaign archived",
    ).then(after);
  const remove = async () => {
    const ok = await app.confirm({
      title: `Delete “${c.name}”?`,
      body: `The ${plural(c.counts.total, "post")} in it stay on the board; only the campaign and its links are removed. Archive instead to keep its history.`,
      ok: "Delete campaign",
      danger: true,
    });
    if (!ok) return;
    run("delete", () => api(`/campaigns/${c.id}`, { method: "DELETE" }), "Campaign deleted").then(
      (r) => {
        if (!r) return;
        app.refresh();
        go("/campaigns");
      },
    );
  };
  const t = a?.totals ?? {};
  return (
    <div className="fill" data-testid="campaign-detail">
      <div className="toolbar">
        <a className="btn" href="#/campaigns">
          ‹ All campaigns
        </a>
        <span className="camp-dot" style={{ background: c.color, width: 12, height: 12 }} />
        <b style={{ fontSize: 15 }}>{c.name}</b>
        {c.status === "archived" && <span className="status-pill">Archived</span>}
        <span className="faint" style={{ fontSize: 12 }}>
          {dates(c)}
        </span>
        <div className="row" style={{ marginLeft: "auto" }}>
          {app.can("campaigns.edit") && (
            <>
              <button className="btn" onClick={() => setEditing(true)} data-testid="campaign-edit">
                <Icon n="edit" />
                Edit
              </button>
              <button className="btn" onClick={archive} disabled={!!busy}>
                <Icon n={c.status === "archived" ? "refresh" : "pause"} />
                {c.status === "archived" ? "Restore" : "Archive"}
              </button>
            </>
          )}
          {app.can("campaigns.delete") && (
            <button
              className="btn"
              style={{ color: "#f87171" }}
              onClick={remove}
              disabled={!!busy}
              data-testid="campaign-delete"
            >
              <Icon n="trash" />
              Delete
            </button>
          )}
          {app.can("posts.create") && (
            <a className="btn pri" href="#/publishing/new">
              <Icon n="plus" />
              New post
            </a>
          )}
        </div>
      </div>
      {c.brief && (
        <div className="card camp-pad" style={{ whiteSpace: "pre-wrap", fontSize: 13 }}>
          <div className="flbl" style={{ marginTop: 0 }}>
            Brief
          </div>
          {c.brief}
        </div>
      )}
      <div className="kpis" data-testid="campaign-kpis">
        {[
          ["Posts", "kanban", c.counts.total, null],
          [
            "Published",
            "send",
            a?.publishedPosts ?? 0,
            plural(a?.publications ?? 0, "publication"),
          ],
          ["Views / impressions", "eye", fmt(t.views), "latest lifetime counts"],
          ["Engagements", "heart", fmt(t.engagements), null],
          [
            "Engagement rate",
            "target",
            t.engRate == null ? "—" : pct(t.engRate),
            "engagements ÷ views",
          ],
        ].map(([l, ic, v, note]) => (
          <div key={l} className="card kpi camp-pad">
            <div className="l">
              <Icon n={ic} s={14} />
              {l}
            </div>
            <div className={`v ${v == null || v === "—" ? "na" : ""}`}>{v ?? "—"}</div>
            <div className="d faint">{note ?? " "}</div>
          </div>
        ))}
      </div>
      <div className="g2" style={{ display: "grid", gridTemplateColumns: "1.2fr 1fr", gap: 14 }}>
        <div className="card camp-pad">
          <div className="row" style={{ marginBottom: 6 }}>
            <b>Timeline</b>
            <span className="faint" style={{ fontSize: 11.5, marginLeft: "auto" }}>
              Scheduled and published posts
            </span>
          </div>
          <MiniCalendar posts={c.posts} tz={app.tz} color={c.color} />
        </div>
        <div className="card camp-pad">
          <b>By platform</b>
          {a?.platforms?.length ? (
            <table className="t" style={{ marginTop: 8 }} data-testid="campaign-platforms">
              <thead>
                <tr>
                  <th>Platform</th>
                  <th>Posts</th>
                  <th>Views</th>
                  <th>Engagements</th>
                  <th>Rate</th>
                </tr>
              </thead>
              <tbody>
                {a.platforms.map((p) => (
                  <tr key={p.platform}>
                    <td>
                      <span className="row" style={{ gap: 6 }}>
                        <PIcon p={p.platform} s={16} />
                        {platformName(p.platform)}
                      </span>
                    </td>
                    <td>{p.publications}</td>
                    <td>{fmt(p.views)}</td>
                    <td>{fmt(p.engagements)}</td>
                    <td>{p.engRate == null ? "—" : pct(p.engRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="faint" style={{ fontSize: 12.5, marginTop: 8 }}>
              No published posts with synced metrics yet. Numbers appear after the next analytics
              sync.
            </div>
          )}
          <div className="faint" style={{ fontSize: 11, marginTop: 10 }}>
            A post in more than one campaign counts fully in each. Meta reports views instead of
            impressions.
          </div>
        </div>
      </div>
      <div className="card camp-pad">
        <div className="row" style={{ marginBottom: 8 }}>
          <b>Posts</b>
          <StageCounts counts={c.counts} />
        </div>
        {c.posts.length === 0 ? (
          <div className="faint" style={{ fontSize: 12.5 }}>
            No posts yet. Open any post and pick this campaign, or choose it when sending ideas from
            Trends and Influencers.
          </div>
        ) : (
          <table className="t" data-testid="campaign-posts">
            <tbody>
              {c.posts.map((p) => (
                <tr
                  key={p.id}
                  style={{ cursor: "pointer" }}
                  onClick={() => go(`/publishing/post/${p.id}`)}
                >
                  <td style={{ width: 110 }}>
                    <span
                      className="status-pill"
                      style={{ background: `${colInfo(p.status).c}22`, color: colInfo(p.status).c }}
                    >
                      {colInfo(p.status).n}
                    </span>
                  </td>
                  <td style={{ width: 90 }}>
                    <span className="pis">
                      {p.platforms.map((k) => (
                        <PIcon key={k} p={k} s={15} />
                      ))}
                    </span>
                  </td>
                  <td className="ell" style={{ maxWidth: 420 }}>
                    {p.content}
                  </td>
                  <td className="faint" style={{ width: 170, fontSize: 12 }}>
                    {p.publishedAt
                      ? `Published ${fmtDateTime(p.publishedAt, app.tz)}`
                      : p.scheduledAt
                        ? fmtDateTime(p.scheduledAt, app.tz)
                        : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {editing && (
        <CampaignForm
          initial={c}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            after();
          }}
        />
      )}
    </div>
  );
}

function StageCounts({ counts }) {
  return (
    <span className="faint" style={{ fontSize: 11.5, marginLeft: "auto" }}>
      {STAGES.filter(([k]) => counts[k])
        .map((st) => stageText(st, counts))
        .join(" · ") || "—"}
    </span>
  );
}

export function Campaigns({ id }) {
  const app = useApp();
  const [show, setShow] = useState("active");
  const [creating, setCreating] = useState(false);
  if (app.demo)
    return (
      <div className="card camp-pad">
        <EmptyState icon="target" title="Campaigns use your real posts">
          Turn off Example data in Settings to group posts into campaigns, see their schedule and
          combined results.
        </EmptyState>
      </div>
    );
  if (id) return <CampaignDetail id={id} key={id} />;
  const list = (app.campaigns ?? []).filter((c) => show === "all" || c.status === show);
  return (
    <div className="fill" data-testid="campaigns-page">
      <div className="toolbar">
        <Seg
          value={show}
          onChange={setShow}
          options={[
            ["active", "Active"],
            ["archived", "Archived"],
            ["all", "All"],
          ]}
        />
        <span className="faint" style={{ fontSize: 11.5 }}>
          A post can be in any number of campaigns
        </span>
        {app.can("campaigns.edit") && (
          <button
            className="btn pri"
            style={{ marginLeft: "auto" }}
            onClick={() => setCreating(true)}
            data-testid="new-campaign-page"
          >
            <Icon n="plus" />
            New campaign
          </button>
        )}
      </div>
      {list.length === 0 ? (
        <div className="card camp-pad">
          <EmptyState icon="target" title={show === "active" ? "No campaigns yet" : "Nothing here"}>
            Campaigns group posts (drafts, scheduled or already published) so you can plan a launch
            and see how it did across platforms. MCP agents can create them and draft into them too.
          </EmptyState>
        </div>
      ) : (
        <div className="camp-grid">
          {list.map((c) => (
            <div
              key={c.id}
              className="card camp-card camp-pad"
              style={{ "--camp": c.color }}
              onClick={() => go(`/campaigns/${c.id}`)}
              data-testid="campaign-card"
            >
              <div className="row">
                <b>{c.name}</b>
                {c.status === "archived" && (
                  <span className="status-pill" style={{ marginLeft: "auto" }}>
                    Archived
                  </span>
                )}
              </div>
              <div className="faint" style={{ fontSize: 11.5, marginTop: 2 }}>
                {dates(c)} · {plural(c.counts.total, "post")}
              </div>
              {c.brief && (
                <div className="clamp3 muted" style={{ fontSize: 12, marginTop: 6 }}>
                  {c.brief}
                </div>
              )}
              <StageBar counts={c.counts} />
            </div>
          ))}
        </div>
      )}
      <Notice kind="info">
        Results on a campaign page add up its published posts’ latest synced metrics across
        platforms. A post in two campaigns counts fully in both.
      </Notice>
      {creating && (
        <CampaignForm
          onClose={() => setCreating(false)}
          onSaved={(c) => {
            setCreating(false);
            app.refresh();
            go(`/campaigns/${c.id}`);
          }}
        />
      )}
    </div>
  );
}
