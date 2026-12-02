import { useState } from "react";
import { plural } from "../lib/plural.js";
import { api } from "../api.js";
import { Icon, PIcon, Thumb } from "../lib/icons.jsx";
import { P, PK, platformName } from "../lib/platforms.js";
import { ago, fmtDateTime, tzLabel, zonedParts } from "../lib/format.js";
import { colOf, colsFor, colInfo, planMove } from "../lib/board.js";
import { go } from "../router.js";
import { useApp } from "../state/app.jsx";
import { demoStore, useDemo } from "../state/demo-store.js";
import { AiOffNote, EmptyState, Modal, Seg } from "../ui/common.jsx";
import { PostModal } from "./PostModal.jsx";
import { ApproveDialog, CampaignChips } from "../ui/publish.jsx";

/** Real API post -> board card. */
export function toCard(p, tz) {
  const platforms = [...new Set(p.variants.map((v) => v.platform))];
  const pubAt = p.variants
    .map((v) => v.publication?.published_at)
    .filter(Boolean)
    .sort()[0];
  const img = p.variants.flatMap((v) => v.media).find((m) => m.type === "image" && m.url);
  const failed = p.variants.find((v) => v.status === "failed" && v.lastError);
  const sentToInbox = p.status === "inbox" || p.variants.some((v) => v.status === "inbox");
  // AI-drafted: in-app AI, a workspace agent key, or anything created through MCP (including a
  // personal token; origin is "agent:mcp" since migration 023, created_via covers older rows).
  const ai = p.origin === "ai" || p.origin.startsWith("agent") || p.created_via === "mcp";
  let time;
  switch (p.status) {
    case "suggested":
      time = p.scheduled_at ? `Suggested: ${fmtDateTime(p.scheduled_at, tz)}` : "AI suggestion";
      break;
    case "approved":
      time = "Approved · not scheduled";
      break;
    case "scheduled":
    case "publishing":
      time = fmtDateTime(p.scheduled_at, tz);
      break;
    case "published":
      time = sentToInbox
        ? "Sent to TikTok inbox — finish in the TikTok app"
        : pubAt
          ? `Published ${fmtDateTime(pubAt, tz)}`
          : "Published";
      break;
    case "inbox":
      time = "Sent to TikTok inbox — finish in the TikTok app";
      break;
    case "missed":
      time = `Missed · was ${fmtDateTime(p.scheduled_at, tz)}`;
      break;
    case "failed":
      time = "Failed to publish";
      break;
    default:
      time = `Draft · edited ${ago(p.updated_at)} ago`;
  }
  return {
    id: p.id,
    status: p.status,
    platforms,
    ai,
    origin: p.origin,
    thumbUrl: img?.url,
    time,
    content: p.content,
    warn: failed ? `${platformName(failed.platform)}: ${failed.lastError}` : null,
    scheduledAt: p.scheduled_at,
    publishMode: p.publish_mode ?? null,
    campaigns: p.campaigns ?? [],
    targets: p.variants.map(
      (v) =>
        `${platformName(v.platform)}${v.account ? ` ${v.platform === "x" || v.platform === "instagram" ? "@" : ""}${v.account}` : ""}`,
    ),
    when: p.status === "published" || p.status === "inbox" ? pubAt : p.scheduled_at,
    inboxHint:
      p.status === "inbox" || p.variants.some((v) => v.status === "inbox")
        ? "Sent to TikTok inbox — finish in the TikTok app"
        : null,
  };
}

const MONTHS = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};
/** Example cards carry labels like "Oct 9 · 184K views"; recover a day for the calendar. */
function demoWhen(c) {
  if (c.scheduledAt) return c.scheduledAt;
  const m = /([A-Z][a-z]{2}) (\d{1,2})\b/.exec(c.time ?? "");
  return m && m[1] in MONTHS
    ? new Date(Date.UTC(2026, MONTHS[m[1]], Number(m[2]), 17)).toISOString()
    : null;
}

function Card({ c, onOpen, onDragStart, onDragEnd }) {
  const app = useApp();
  // Moving a card changes its status, so only roles that can edit any post may drag.
  const movable =
    app.can("posts.edit_any") && c.status !== "published" && c.status !== "publishing";
  return (
    <div
      className="kc"
      draggable={movable}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", String(c.id));
        e.currentTarget.classList.add("drag");
        onDragStart(c);
      }}
      onDragEnd={(e) => {
        e.currentTarget.classList.remove("drag");
        onDragEnd();
      }}
      onClick={() => onOpen(c)}
      data-testid="kcard"
    >
      {c.thumb && (
        <div className="thumb" style={{ background: c.thumb.g }}>
          {c.thumb.e}
          {c.thumb.v && <span className="play">▶</span>}
        </div>
      )}
      {!c.thumb && c.thumbUrl && (
        <div
          className="thumb"
          style={{
            backgroundImage: `url("${c.thumbUrl}")`,
            backgroundSize: "cover",
            backgroundPosition: "center",
          }}
        />
      )}
      <div className="row" style={{ marginBottom: 6 }}>
        <div className="pis">
          {c.platforms.map((k) => (
            <PIcon key={k} p={k} s={17} />
          ))}
        </div>
        {c.ai && (
          <span className="ai-tag" style={{ marginLeft: "auto" }}>
            ✦ AI
          </span>
        )}
      </div>
      <div className="txt clamp3">{c.content}</div>
      <CampaignChips campaigns={c.campaigns} />
      {c.warn && (
        <div className="warn">
          <Icon n="alert" s={12} />
          <span className="ell">{c.warn}</span>
        </div>
      )}
      {c.inboxHint && (
        <div className="warn" data-testid="tiktok-inbox-status">
          <Icon n="info" s={12} />
          <span className="ell">{c.inboxHint}</span>
        </div>
      )}
      <div className="ft">
        <Icon n={c.status === "published" ? "eye" : c.status === "scheduled" ? "cal" : "clock"} />
        <span className="ell">{c.time}</span>
      </div>
    </div>
  );
}

function Board({ cards, onOpen, onDrop, onNew }) {
  const cols = colsFor(cards);
  const [drag, setDrag] = useState(null);
  const [over, setOver] = useState(null);
  return (
    <div className={`kb ${cols.length > 5 ? "six" : ""}`} data-testid="board">
      {cols.map((col) => {
        const cs = cards.filter((p) => colOf(p.status) === col.id);
        const deny =
          drag && planMove(drag.status, col.id).kind === "deny" && colOf(drag.status) !== col.id;
        return (
          <div
            key={col.id}
            className={`col ${over === col.id ? (deny ? "deny" : "over") : ""}`}
            data-col={col.id}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(col.id);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) setOver(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              if (drag) onDrop(drag, col.id);
              setDrag(null);
            }}
          >
            <div className="colh">
              <span className="dt" style={{ background: col.c }} />
              {col.n}
              <span className="c">{cs.length}</span>
              <span style={{ marginLeft: "auto" }} className={col.id === "ai" ? "spark" : "faint"}>
                {col.id === "ai" ? <Icon n="sparkles" s={14} /> : "⋯"}
              </span>
            </div>
            <div className="colb">
              {cs.map((c) => (
                <Card
                  key={c.id}
                  c={c}
                  onOpen={onOpen}
                  onDragStart={setDrag}
                  onDragEnd={() => setDrag(null)}
                />
              ))}
              {col.id === "pending" && onNew && (
                <button className="addcard" onClick={onNew}>
                  + Add draft
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Calendar({ cards, tz, onOpen, anchor }) {
  const [month, setMonth] = useState(() => {
    const p = zonedParts(anchor, tz).date.split("-").map(Number);
    return { y: p[0], m: p[1] - 1 };
  });
  const first = new Date(Date.UTC(month.y, month.m, 1));
  const days = new Date(Date.UTC(month.y, month.m + 1, 0)).getUTCDate();
  const lead = first.getUTCDay();
  const today = zonedParts(new Date().toISOString(), tz).date;
  const byDay = {};
  for (const c of cards) {
    if (!c.when) continue;
    const d = zonedParts(c.when, tz).date;
    (byDay[d] ??= []).push(c);
  }
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push(null);
  for (let d = 1; d <= days; d++)
    cells.push(`${month.y}-${String(month.m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  const step = (n) =>
    setMonth(({ y, m }) => ({
      y: m + n < 0 ? y - 1 : m + n > 11 ? y + 1 : y,
      m: (m + n + 12) % 12,
    }));
  const undated = cards.filter((c) => !c.when && c.status !== "published").length;
  return (
    <div className="card" data-testid="calendar">
      <div className="card-h">
        <button className="iconbtn" onClick={() => step(-1)} title="Previous month">
          <Icon n="chev" style={{ transform: "rotate(90deg)" }} />
        </button>
        <h3>
          {first.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}
        </h3>
        <button className="iconbtn" onClick={() => step(1)} title="Next month">
          <Icon n="chev" style={{ transform: "rotate(-90deg)" }} />
        </button>
        <div className="r faint" style={{ fontSize: 11.5 }}>
          Times in {tzLabel(tz)}
          {undated ? ` · ${undated} unscheduled post${undated > 1 ? "s" : ""} on the board` : ""}
        </div>
      </div>
      <div className="cal" style={{ margin: "0 14px 14px" }}>
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
          <div key={d} className="dh">
            {d}
          </div>
        ))}
        {cells.map((d, i) => (
          <div key={i} className={`dc ${d === today ? "today" : ""} ${d ? "" : "out"}`}>
            {d && <div className="dn">{Number(d.slice(8))}</div>}
            {(byDay[d] ?? []).slice(0, 3).map((c) => (
              <button
                key={c.id}
                className="ev"
                onClick={() => onOpen(c)}
                style={{ borderLeft: `3px solid ${colInfo(c.status).c}` }}
              >
                <span className="pis">
                  {c.platforms.slice(0, 3).map((k) => (
                    <PIcon key={k} p={k} s={12} />
                  ))}
                </span>
                <span className="ell">{c.content}</span>
              </button>
            ))}
            {(byDay[d]?.length ?? 0) > 3 && (
              <div className="faint" style={{ fontSize: 10.5 }}>
                +{byDay[d].length - 3} more
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function List({ cards, onOpen }) {
  return (
    <div className="card" data-testid="list">
      <table className="t">
        <thead>
          <tr>
            <th>Post</th>
            <th>Platforms</th>
            <th>Status</th>
            <th>When</th>
          </tr>
        </thead>
        <tbody>
          {cards.map((c) => {
            const col = colInfo(c.status);
            return (
              <tr key={c.id} onClick={() => onOpen(c)} style={{ cursor: "pointer" }}>
                <td style={{ maxWidth: 520 }}>
                  <div className="row">
                    {c.thumb ? <Thumb t={c.thumb} w={34} h={34} /> : null}
                    <span className="ell">{c.content}</span>
                    {c.ai && <span className="ai-tag">✦ AI</span>}
                  </div>
                </td>
                <td>
                  <div className="pis">
                    {c.platforms.map((k) => (
                      <PIcon key={k} p={k} s={16} />
                    ))}
                  </div>
                </td>
                <td>
                  <span className="status-pill" style={{ background: `${col.c}22`, color: col.c }}>
                    ● {c.status === "failed" ? "Failed" : col.n}
                  </span>
                </td>
                <td className="faint">{c.time}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Shared page: `cards`, `apply(card, plan, at?)` performs a move. */
function PublishingView({
  cards,
  apply,
  onIdeas,
  ideasBusy,
  tz,
  demo,
  anchor,
  emptyState,
  campaigns,
}) {
  const app = useApp();
  const [view, setView] = useState("board");
  const [pf, setPf] = useState(null);
  const [aiOnly, setAiOnly] = useState(false);
  const [approving, setApproving] = useState(null);
  const [camp, setCamp] = useState("");
  const shown = cards.filter(
    (c) =>
      colOf(c.status) &&
      (!pf || c.platforms.includes(pf)) &&
      (!aiOnly || c.ai) &&
      (!camp ||
        (camp === "none" ? !c.campaigns?.length : c.campaigns?.some((x) => String(x.id) === camp))),
  );
  const open = (c) => go(`/publishing/post/${c.id}`);
  const onDrop = async (c, to) => {
    const plan = planMove(c.status, to);
    if (plan.kind === "noop") return;
    if (plan.kind === "deny") return app.toast(plan.msg, "bad");
    // Approving always goes through the dialog: it shows the publish option and confirms the
    // exact action (publish now / schedule for <time>), the same wording as the post editor.
    if (plan.kind === "approve") return setApproving({ c, mode: plan.mode });
    if (plan.kind === "publish") {
      const ok = await app.confirm({
        title: "Publish now?",
        body: `This publishes to ${c.platforms.map(platformName).join(", ")} immediately${demo ? " (example data: nothing is actually posted)" : ""}.`,
        ok: "Publish now",
      });
      if (!ok) return;
    }
    if (plan.kind === "status" && c.status === "approved") {
      const ok = await app.confirm({
        title: "Move back?",
        body: "Moving an approved post out of Approved clears its approval.",
        ok: "Move",
      });
      if (!ok) return;
    }
    apply(c, plan);
  };
  return (
    <div className="fill">
      <div className="toolbar">
        <Seg
          value={view}
          onChange={setView}
          options={[
            ["board", "Board"],
            ["calendar", "Calendar"],
            ["list", "List"],
          ]}
        />
        <button className={`chip ${!pf ? "on" : ""}`} onClick={() => setPf(null)}>
          All platforms
        </button>
        {PK.map((k) => (
          <button
            key={k}
            className={`chip ${pf === k ? "on" : ""}`}
            style={{ padding: "4px 6px" }}
            onClick={() => setPf(pf === k ? null : k)}
            title={P[k].name}
          >
            <PIcon p={k} s={16} />
          </button>
        ))}
        <span className="sep" />
        <button className={`chip ${aiOnly ? "on" : ""}`} onClick={() => setAiOnly(!aiOnly)}>
          <span className="ai-tag">✦ AI</span>
          AI-created only
        </button>
        {campaigns?.length > 0 && (
          <select
            className="sel"
            value={camp}
            onChange={(e) => setCamp(e.target.value)}
            data-testid="campaign-filter"
            title="Show posts in one campaign"
          >
            <option value="">All campaigns</option>
            {campaigns.map((x) => (
              <option key={x.id} value={String(x.id)}>
                {x.name}
                {x.status === "archived" ? " (archived)" : ""}
              </option>
            ))}
            <option value="none">No campaign</option>
          </select>
        )}
        {view === "board" && app.can("posts.edit_any") && (
          <span className="faint" style={{ fontSize: 11.5 }}>
            Drag cards between columns
          </span>
        )}
        <div className="row" style={{ marginLeft: "auto" }}>
          {onIdeas ? (
            <button
              className="btn ai"
              onClick={onIdeas}
              disabled={ideasBusy}
              data-testid="generate-ideas"
            >
              <Icon n="sparkles" />
              {ideasBusy ? "Generating…" : "Generate ideas"}
            </button>
          ) : (
            <AiOffNote compact>AI ideas off · use MCP</AiOffNote>
          )}
          {app.can("posts.create") && (
            <button
              className="btn pri"
              onClick={() => go("/publishing/new")}
              data-testid="new-post"
            >
              <Icon n="plus" />
              New post
            </button>
          )}
        </div>
      </div>
      {emptyState && cards.length === 0 ? (
        emptyState
      ) : view === "board" ? (
        <Board
          cards={shown}
          onOpen={open}
          onDrop={onDrop}
          onNew={app.can("posts.create") ? () => go("/publishing/new") : null}
        />
      ) : view === "calendar" ? (
        <Calendar cards={shown} tz={tz} onOpen={open} anchor={anchor} />
      ) : (
        <List cards={shown} onOpen={open} />
      )}
      {approving && (
        <ApproveDialog
          card={approving.c}
          mode={approving.mode}
          tz={tz}
          onClose={() => setApproving(null)}
          onConfirm={(mode, at, p) => {
            setApproving(null);
            apply(approving.c, { kind: "approve", mode, at, done: p.done });
          }}
        />
      )}
    </div>
  );
}

function DemoPublishing({ postId }) {
  const app = useApp();
  const d = useDemo();
  const tz = "America/Chicago";
  const update = (id, patch) =>
    demoStore.set((st) => ({ posts: st.posts.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));
  const apply = (c, plan) => {
    const col = (s) => colInfo(s).n;
    if (plan.kind === "status")
      update(c.id, {
        status: plan.status,
        time: plan.status === "suggested" ? "AI suggestion" : "Draft · just now",
      });
    if (plan.kind === "approve" && plan.mode === "now")
      update(c.id, { status: "published", time: "Published just now" });
    if (plan.kind === "approve" && plan.mode === "schedule")
      update(c.id, {
        status: "scheduled",
        scheduledAt: plan.at,
        publishMode: "schedule",
        time: fmtDateTime(plan.at, tz),
      });
    if (plan.kind === "publish") update(c.id, { status: "published", time: "Published just now" });
    const s =
      plan.kind === "approve"
        ? plan.mode === "now"
          ? "published"
          : "scheduled"
        : ({ publish: "published" }[plan.kind] ?? plan.status);
    app.toast(`Moved to ${col(s)}`);
  };
  const card = postId && postId !== "new" ? d.posts.find((p) => String(p.id) === postId) : null;
  return (
    <>
      <PublishingView
        cards={d.posts}
        apply={apply}
        tz={tz}
        demo
        anchor="2026-10-20T17:00:00Z"
        onIdeas={() =>
          app.toast("Generating 3 new post ideas from this week’s trends… (example data)")
        }
      />
      {postId && (postId === "new" || card) && (
        <PostModal key={postId} demo card={card} onClose={() => go("/publishing")} />
      )}
    </>
  );
}
export { demoWhen };

function RealPublishing({ postId }) {
  const app = useApp();
  const [busy, setBusy] = useState(false);
  const tz = app.tz;
  const cards = (app.posts ?? []).map((p) => toCard(p, tz));
  const act = async (fn, msg) => {
    try {
      await fn();
      app.toast(msg, "ok");
    } catch (e) {
      app.toast(e.message, "bad");
    }
    app.refresh();
  };
  const apply = (c, plan) => {
    const post = (path, body) => api(`/posts/${c.id}${path}`, { method: "POST", body });
    if (plan.kind === "status")
      return act(
        () => api(`/posts/${c.id}`, { method: "PATCH", body: { status: plan.status } }),
        `Moved to ${colInfo(plan.status).n}`,
      );
    if (plan.kind === "approve")
      return act(
        () =>
          post(
            "/approve",
            plan.mode === "now" ? { publish: "now" } : { publish: "schedule", at: plan.at },
          ),
        plan.done,
      );
    if (plan.kind === "publish") return act(() => post("/publish-now"), "Published");
  };
  const ideas = app.aiOn
    ? async () => {
        setBusy(true);
        try {
          const r = await api("/ai/ideas", { method: "POST", body: { count: 3 } });
          app.toast(`Added ${plural(r.posts.length, "idea")} to AI Suggested`, "ok");
          app.refresh();
        } catch (e) {
          app.toast(e.message, "bad");
        } finally {
          setBusy(false);
        }
      }
    : null;
  const raw = postId && postId !== "new" ? app.posts?.find((p) => String(p.id) === postId) : null;
  const empty =
    app.liveAccounts.length === 0 ? (
      <div className="card">
        <EmptyState
          icon="kanban"
          title="Connect an account to start publishing"
          actions={
            <a className="btn pri" href="#/setup">
              <Icon n="plug" />
              Connect an account
            </a>
          }
        >
          Drafts, approvals and schedules live on this board. Connect X, Facebook or Instagram first
          so posts have somewhere to go.
        </EmptyState>
      </div>
    ) : null;
  return (
    <>
      <PublishingView
        cards={cards}
        apply={apply}
        tz={tz}
        anchor={new Date().toISOString()}
        onIdeas={ideas}
        ideasBusy={busy}
        emptyState={empty}
        campaigns={app.campaigns}
      />
      {postId && (postId === "new" || raw) && (
        <PostModal
          key={`${postId}:${raw?.updated_at ?? ""}`}
          post={raw}
          card={raw ? toCard(raw, tz) : null}
          onClose={() => go("/publishing")}
        />
      )}
      {postId && postId !== "new" && app.loaded && !raw && <MissingPost />}
    </>
  );
}

function MissingPost() {
  return (
    <Modal small onClose={() => go("/publishing")}>
      <div className="mpad">
        <EmptyState icon="alert" sm title="Post not found">
          It may have been deleted.
        </EmptyState>
      </div>
      <div className="mf">
        <button className="btn" style={{ marginLeft: "auto" }} onClick={() => go("/publishing")}>
          Close
        </button>
      </div>
    </Modal>
  );
}

export function Publishing({ postId }) {
  const { demo } = useApp();
  return demo ? (
    <DemoPublishing key="demo" postId={postId} />
  ) : (
    <RealPublishing key="real" postId={postId} />
  );
}
