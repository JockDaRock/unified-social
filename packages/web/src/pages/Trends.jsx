import { useState } from "react";
import { plural } from "../lib/plural.js";
import { api } from "../api.js";
import { Avatar, Icon, PIcon, Thumb } from "../lib/icons.jsx";
import { Spark } from "../lib/charts.jsx";
import { rng } from "../lib/charts.jsx";
import { useApp } from "../state/app.jsx";
import { demoStore, useDemo } from "../state/demo-store.js";
import { useApi } from "../state/useApi.js";
import { AiOffNote, EmptyState, Notice, Seg, useAction } from "../ui/common.jsx";
import { CampaignMenu } from "../ui/campaigns.jsx";

const WINDOWS = [
  ["24h", "24h"],
  ["7d", "7 days"],
  ["30d", "30 days"],
];
const sparkData = (seed) => {
  const r = rng(seed);
  return Array.from({ length: 12 }, (_, i) => 10 + i * i * 0.35 + r() * 8);
};
export const momLabel = (m) => (m == null ? "new" : `${m >= 0 ? "+" : ""}${m}%`);
const momClass = (t) => (t.momentum == null ? "new" : t.hot ? "hot" : t.momentum < 0 ? "down" : "");
const when = (iso) =>
  iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : null;

function SourceChip({ s }) {
  const state = !s.built
    ? ["", "not built"]
    : !s.available
      ? ["", "not set up"]
      : s.enabled
        ? ["ok", "on"]
        : ["warn", "off"];
  return (
    <span className="chip" title={s.note} data-testid={`source-${s.id}`}>
      <span className={`pill ${state[0]}`}>{state[1]}</span>
      {s.name}
      <span className="faint">
        · {s.cost}
        {s.budget ? ` · ${s.budget.used}/${s.budget.max} hashtags this week` : ""}
      </span>
    </span>
  );
}

/** Owner switch for the billed X source on one topic/subject, with the cost estimate. */
export function XSwitch({ topic: t, source: x, busy, run, reload, app }) {
  if (!x?.available || !t) return null;
  const setX = (on) =>
    run(
      "x",
      () => api(`/topics/${t.id}`, { method: "PATCH", body: { xEnabled: on } }),
      on ? `X search on for “${t.name}” (billed)` : `X search off for “${t.name}”`,
    ).then(() => reload());
  return (
    <label className="switch" title={x.estimate?.basis} data-testid="x-toggle">
      <input
        type="checkbox"
        checked={t.xEnabled}
        disabled={!!busy}
        onChange={async (e) => {
          if (!e.target.checked) return setX(false);
          const ok = await app.confirm({
            title: `Turn on X search for “${t.name}”?`,
            body: `X search is billed: about $${x.estimate.xPerRefreshUsd.toFixed(3)} per refresh (≈ $${x.estimate.xMonthlyUsd.toFixed(2)}/month at one refresh every ${x.estimate.xRefreshHours}h, worst case), counted against your X spending cap.`,
            ok: "Turn on X",
          });
          if (ok) setX(true);
        }}
      />
      <span className="tr" />
      <span>
        X search <span className="faint">≈ ${x.estimate?.xPerRefreshUsd.toFixed(3)}/refresh</span>
      </span>
    </label>
  );
}

/** Owner switch for Bright Data (billed, opt-in) on one topic/subject: estimate + terms warning. */
export function BdSwitch({ topic: t, source: b, busy, run, reload, app }) {
  if (!b?.available || !t) return null;
  const set = (on) =>
    run(
      "bd",
      () => api(`/topics/${t.id}`, { method: "PATCH", body: { bdEnabled: on } }),
      on ? `Bright Data on for “${t.name}” (billed)` : `Bright Data off for “${t.name}”`,
    ).then(() => reload());
  const e = b.estimate;
  return (
    <label className="switch" title={e?.basis} data-testid="bd-toggle">
      <input
        type="checkbox"
        checked={Boolean(t.bdEnabled)}
        disabled={!!busy}
        onChange={async (ev) => {
          if (!ev.target.checked) return set(false);
          const ok = await app.confirm({
            title: `Turn on Bright Data for “${t.name}”?`,
            body: (
              <>
                Collects public {b.platforms.map((p) => PNAME[p] ?? p).join(" and ")} posts for this
                topic’s terms. Billed by Bright Data per record: about $
                {e.bdPerRefreshUsd.toFixed(3)} per refresh ({e.bdRecordsPerRefresh} records max, ≈ $
                {e.bdMonthlyUsd.toFixed(2)}/month at one refresh every {e.bdRefreshHours}h, worst
                case), counted against your Bright Data spending cap. Results arrive in the
                background within minutes.
                {b.warning && (
                  <span style={{ display: "block", marginTop: 8, color: "#fbbf24" }}>
                    {b.warning}
                  </span>
                )}
              </>
            ),
            ok: "Turn on Bright Data",
          });
          if (ok) set(true);
        }}
      />
      <span className="tr" />
      <span>
        Bright Data <span className="faint">≈ ${e?.bdPerRefreshUsd.toFixed(3)}/refresh</span>
      </span>
    </label>
  );
}

const PNAME = { tiktok: "TikTok", reddit: "Reddit", linkedin: "LinkedIn", facebook: "Facebook" };

/** Real data: which sources feed this topic, what X would cost, and Refresh now. */
function SourcesNote({ data, busy, run, reload, app }) {
  const t = data.topic;
  const x = data.sources.find((s) => s.id === "x_search");
  const bd = data.sources.find((s) => s.id === "brightdata");
  const refresh = () =>
    run(
      "refresh",
      () => api("/trends/refresh", { method: "POST", body: { topic: String(t.id) } }),
      (r) =>
        r.skipped
          ? r.skipped
          : r.errors.length
            ? `Refreshed with problems: ${r.errors[0]}`
            : "Refreshed",
    ).then(reload);
  return (
    <div className="card pad" style={{ marginBottom: 14 }} data-testid="trends-source">
      <div className="row" style={{ alignItems: "flex-start", gap: 12 }}>
        <div className="grow">
          {data.reason && (
            <b style={{ fontSize: 13.5, display: "block", marginBottom: 8 }}>{data.reason}</b>
          )}
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            {data.sources.map((s) => (
              <SourceChip key={s.id} s={s} />
            ))}
          </div>
          <div className="faint" style={{ fontSize: 11.5, marginTop: 8 }}>
            {t
              ? `${t.lastRefreshedAt ? `Last refreshed ${when(t.lastRefreshedAt)}` : "Not refreshed yet"} · refreshes automatically; every refresh is kept as history for momentum.`
              : "Your topics are saved, so trends start filling in on the next refresh."}
          </div>
        </div>
        {t && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 8,
              alignItems: "flex-end",
              flex: "none",
            }}
          >
            <XSwitch topic={t} source={x} busy={busy} run={run} reload={reload} app={app} />
            <BdSwitch topic={t} source={bd} busy={busy} run={run} reload={reload} app={app} />
            <button
              className="btn sm"
              disabled={!!busy}
              onClick={refresh}
              data-testid="refresh-trends"
            >
              <Icon n="refresh" />
              {busy === "refresh" ? "Refreshing…" : "Refresh now"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function IdeaCard({ s, busy, run, reload, app }) {
  const [camps, setCamps] = useState([]);
  return (
    <div className="sugg" data-testid="idea">
      <div className="fmt">
        {s.format ?? "Content idea"}
        <span className="faint" style={{ fontWeight: 500 }}>
          {" "}
          · {s.origin === "ai" ? "in-app AI" : s.origin === "agent" ? "from your agent" : "you"}
        </span>
      </div>
      <h4>{s.title}</h4>
      {s.hook && <div className="hook">{s.hook}</div>}
      <div className="clamp3 faint" style={{ margin: "4px 0 8px", fontSize: 12 }}>
        {s.content}
      </div>
      <div className="row">
        <div className="pis">
          {s.platforms.map((k) => (
            <PIcon key={k} p={k} s={18} />
          ))}
        </div>
        {s.term && (
          <span className="faint" style={{ fontSize: 11.5 }}>
            {s.term}
          </span>
        )}
        {s.postId ? (
          <a className="btn sm ok" style={{ marginLeft: "auto" }} href="#/publishing">
            <Icon n="check" />
            In Kanban
          </a>
        ) : (
          <span className="row" style={{ marginLeft: "auto", gap: 6 }}>
            <CampaignMenu value={camps} onChange={setCamps} />
            <button
              className="btn sm pri"
              disabled={!!busy}
              onClick={() =>
                run(
                  `send${s.id}`,
                  () =>
                    api(`/trends/ideas/${s.id}/send`, {
                      method: "POST",
                      ...(camps.length ? { body: { campaignIds: camps } } : {}),
                    }),
                  "Added to Publishing › AI Suggested",
                ).then((r) => {
                  if (r) {
                    reload();
                    app.refresh();
                  }
                })
              }
            >
              <Icon n="send" />
              Send to Kanban
            </button>
          </span>
        )}
      </div>
    </div>
  );
}

export function Trends() {
  const app = useApp();
  const d = useDemo();
  const [win, setWin] = useState("7d");
  const [topicSel, setTopic] = useState(null);
  const [sel, setSel] = useState(0);
  const [filter, setFilter] = useState("all");
  const [newTopic, setNewTopic] = useState("");
  const [busy, run] = useAction();
  const [data, error, reload] = useApi(
    `/trends?window=${win}${topicSel ? `&topic=${encodeURIComponent(topicSel)}` : ""}`,
  );
  if (error) return <Notice kind="bad">{error}</Notice>;
  if (!data) return <div className="faint">Loading…</div>;
  const ex = data.example;
  const topics = data.topics;
  const topic = topicSel ?? topics[0]?.name ?? null;
  const trend = data.trends[sel] ?? data.trends[0];
  const posts = data.posts.filter(
    (p) => (filter === "all" || p.platform === filter) && (ex || !trend || p.term === trend.term),
  );
  const bdPlatforms = data.sources.find((s) => s.id === "brightdata")?.platforms ?? [];
  const filters = ex
    ? ["tiktok", "instagram", "x", "reddit"]
    : [
        ...new Set([
          "instagram",
          "x",
          ...bdPlatforms,
          ...data.posts.map((p) => p.platform).filter((k) => k === "tiktok" || k === "reddit"),
        ]),
      ];
  const addTopic = async () => {
    const name = newTopic.trim();
    if (!name) return;
    if (ex) {
      app.toast("Topics can’t be changed in Example data mode");
      return;
    }
    const r = await run(
      "topic",
      () => api("/topics", { method: "POST", body: { name } }),
      `Following “${name}”`,
    );
    if (r) {
      setNewTopic("");
      setTopic(name);
      setSel(0);
      reload();
    }
  };
  const generate = () =>
    ex
      ? app.toast("Generating more ideas… (example data)")
      : run(
          "ideas",
          () =>
            api("/trends/ideas/generate", {
              method: "POST",
              body: { count: 3, topic: data.topic ? String(data.topic.id) : undefined },
            }),
          (r) => `Added ${plural(r.ideas.length, "idea")}`,
        ).then((r) => r && reload());
  return (
    <>
      <div className="toolbar">
        <span className="faint" style={{ fontWeight: 600, fontSize: 12 }}>
          Topics
        </span>
        {topics.map((t) => (
          <button
            key={t.id}
            className={`chip ${topic === t.name ? "on" : ""}`}
            onClick={() => {
              setTopic(t.name);
              setSel(0);
            }}
          >
            {t.name}
            {!ex && (
              <span
                className="n"
                title="Unfollow"
                onClick={(e) => {
                  e.stopPropagation();
                  run(
                    "del",
                    () => api(`/topics/${t.id}`, { method: "DELETE" }),
                    `Unfollowed “${t.name}”`,
                  ).then(() => {
                    if (topicSel === t.name) setTopic(null);
                    reload();
                  });
                }}
              >
                ✕
              </span>
            )}
          </button>
        ))}
        <div className="search" style={{ width: 210, marginLeft: 4 }}>
          <Icon n="plus" />
          <input
            placeholder="Add a topic or hashtag…"
            value={newTopic}
            onChange={(e) => setNewTopic(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addTopic()}
            data-testid="add-topic"
          />
        </div>
        <div style={{ marginLeft: "auto" }}>
          <Seg value={win} onChange={setWin} options={WINDOWS} />
        </div>
      </div>
      {!ex && <SourcesNote data={data} busy={busy} run={run} reload={reload} app={app} />}
      <div className="tgrid">
        <div className="card" data-testid="trend-list">
          <div className="card-h">
            <span style={{ color: "#f87171", display: "inline-flex" }}>
              <Icon n="flame" />
            </span>
            <h3 className="ell">{topic ? `Trending in “${topic}”` : "Trending"}</h3>
          </div>
          {data.trends.map((t, i) => {
            const series = ex ? sparkData(i * 11 + 3) : t.series;
            return (
              <div
                key={t.label}
                className={`trend ${sel === i ? "on" : ""}`}
                onClick={() => setSel(i)}
              >
                <span className="rank">{i + 1}</span>
                <div className="grow">
                  <b className="ell" style={{ display: "block" }}>
                    {t.label}
                  </b>
                  <div className="row" style={{ gap: 4, marginTop: 3 }}>
                    {t.platforms.map((k) => (
                      <PIcon key={k} p={k} s={14} />
                    ))}
                    <span
                      className="faint ell"
                      style={{ fontSize: 11, marginLeft: 3, minWidth: 0 }}
                      title={
                        !ex && t.sources?.length ? `Sources: ${t.sources.join(", ")}` : undefined
                      }
                    >
                      {t.volume}
                      {!ex && t.sources?.length ? ` · ${t.sources.join(" + ")}` : ""}
                    </span>
                  </div>
                </div>
                {series?.length >= 2 ? (
                  <Spark d={series} c={t.hot ? "#f87171" : "#22c55e"} />
                ) : (
                  <span style={{ width: 56, flex: "none" }} />
                )}
                <span
                  className={`mom ${ex ? (t.hot ? "hot" : "") : momClass(t)}`}
                  title={
                    t.momentum == null
                      ? "Not enough history yet; momentum appears after a few refreshes."
                      : undefined
                  }
                >
                  {ex ? `+${t.momentum}%` : momLabel(t.momentum)}
                </span>
              </div>
            );
          })}
          {data.trends.length === 0 && (
            <EmptyState
              icon="trend"
              sm
              title={topics.length ? "No trend data yet" : "Add a topic to follow"}
            >
              {topics.length
                ? "Trends for this topic appear after the next refresh."
                : "Type a topic or hashtag above, e.g. “specialty coffee” or #PumpkinSpiceSeason."}
            </EmptyState>
          )}
          <div className="foot" style={{ padding: "0 14px 12px" }}>
            <Icon n="info" s={13} />
            <span>
              {ex
                ? "Momentum = 7-day change in post volume. Sources: X search, TikTok trends, IG hashtags, Reddit, plus third-party data."
                : "Volume: X = posts in the last 7 days; Instagram = likes + comments on the hashtag’s top posts; Bright Data (TikTok, Reddit) = engagement on the collected public posts. Momentum = change vs. the stored refresh one window ago."}
            </span>
          </div>
        </div>
        <div className="card" data-testid="trend-posts">
          <div className="card-h">
            <h3 className="ell">Trending posts{trend ? ` · ${trend.label}` : ""}</h3>
            <div className="r">
              <div className="seg">
                <button className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>
                  All
                </button>
                {filters.map((k) => (
                  <button key={k} className={filter === k ? "on" : ""} onClick={() => setFilter(k)}>
                    <PIcon p={k} s={14} />
                  </button>
                ))}
              </div>
            </div>
          </div>
          {posts.slice(0, 12).map((f, i) => (
            <div className="fpost" key={f.id ?? i}>
              <div className="row">
                <Avatar name={f.author} s={30} />
                <div className="grow ell">
                  <b>{f.author}</b>{" "}
                  <span className="faint">
                    {f.handle} · {f.ago}
                    {!ex && f.sourceLabel ? ` · via ${f.sourceLabel}` : ""}
                  </span>
                </div>
                {f.url ? (
                  <a href={f.url} target="_blank" rel="noreferrer" title="Open post">
                    <PIcon p={f.platform} s={18} />
                  </a>
                ) : (
                  <PIcon p={f.platform} s={18} />
                )}
              </div>
              <div className="row" style={{ alignItems: "flex-start", marginTop: 8, gap: 12 }}>
                <div className="grow clamp3">
                  {f.text}
                  <div className="stats">
                    <span>
                      <Icon n="eye" />
                      {f.stats[0]}
                    </span>
                    <span>
                      <Icon n="heart" />
                      {f.stats[1]}
                    </span>
                    <span>
                      <Icon n="msg" />
                      {f.stats[2]}
                    </span>
                  </div>
                </div>
                {f.thumb && <Thumb t={f.thumb} w={60} h={60} />}
                {f.mediaUrl && <Thumb url={f.mediaUrl} video={f.isVideo} w={60} h={60} />}
              </div>
              {f.why && (
                <div className="why">
                  <span className="spark">
                    <Icon n="sparkles" s={13} />
                  </span>
                  <span>
                    <b>Why it’s working:</b> {f.why}
                  </span>
                </div>
              )}
            </div>
          ))}
          {posts.length === 0 && (
            <EmptyState icon="eye" sm title="No trending posts yet">
              Top posts for the selected trend show up here after a refresh.
            </EmptyState>
          )}
        </div>
        <div className="card" data-testid="trend-ideas">
          <div className="card-h">
            <span className="spark">
              <Icon n="sparkles" />
            </span>
            <h3>AI content ideas for you</h3>
            {(ex || (app.aiOn && data.topic)) && (
              <div className="r">
                <button
                  className="btn sm"
                  disabled={!!busy}
                  onClick={generate}
                  data-testid="more-ideas"
                >
                  <Icon n="refresh" />
                  {busy === "ideas" ? "Thinking…" : "More"}
                </button>
              </div>
            )}
          </div>
          {ex &&
            data.ideas.map((s, i) => (
              <div className="sugg" key={i}>
                <div className="row" style={{ alignItems: "flex-start" }}>
                  <div className="grow">
                    <div className="fmt">{s.format}</div>
                    <h4>{s.title}</h4>
                  </div>
                  <Thumb t={s.thumb} w={44} h={44} />
                </div>
                <div className="hook">{s.hook}</div>
                <div className="row">
                  <div className="pis">
                    {s.platforms.map((k) => (
                      <PIcon key={k} p={k} s={18} />
                    ))}
                  </div>
                  <span className="faint" style={{ fontSize: 11.5 }}>
                    Est. reach {s.reach}
                  </span>
                  {d.kanbanIdeas[i] ? (
                    <button className="btn sm ok" style={{ marginLeft: "auto" }}>
                      <Icon n="check" />
                      In Kanban
                    </button>
                  ) : (
                    <button
                      className="btn sm pri"
                      style={{ marginLeft: "auto" }}
                      onClick={() => {
                        demoStore.set((st) => ({
                          kanbanIdeas: { ...st.kanbanIdeas, [i]: true },
                          posts: [
                            {
                              id: `n${i}`,
                              status: "suggested",
                              platforms: s.platforms,
                              ai: true,
                              thumb: s.thumb,
                              time: "Not scheduled yet",
                              content: `${s.title.replace(/[“”]/g, "")}. ${s.hook.replace(/^Hook: /, "")}`,
                            },
                            ...st.posts,
                          ],
                        }));
                        app.toast("Added to Publishing › AI Suggested");
                      }}
                    >
                      <Icon n="send" />
                      Send to Kanban
                    </button>
                  )}
                </div>
              </div>
            ))}
          {!ex &&
            data.ideas.map((s) => (
              <IdeaCard key={s.id} s={s} busy={busy} run={run} reload={reload} app={app} />
            ))}
          {!ex && data.ideas.length === 0 && app.aiOn && (
            <EmptyState icon="sparkles" sm title="Ideas from your trends">
              Click More to draft post ideas{topic ? ` about “${topic}”` : ""}. Send the ones you
              like to Publishing › AI Suggested; nothing is published without your approval.
            </EmptyState>
          )}
          {!ex && !app.aiOn && (
            <div className="pad">
              <AiOffNote>
                In-app AI is off. Your agent can still add ideas here with the MCP
                add_trend_suggestion tool.
              </AiOffNote>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
