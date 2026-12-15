import { useState } from "react";
import { plural } from "../lib/plural.js";
import {
  EXAMPLE_ACC_METRICS,
  EXAMPLE_AI_ANALYTICS,
  EXAMPLE_DATA_SOURCES,
  EXAMPLE_TODAY,
  EXAMPLE_TOP_POSTS,
} from "@unified-social/core/example-data";
import { api } from "../api.js";
import { Icon, PIcon, Thumb } from "../lib/icons.jsx";
import { P, PK } from "../lib/platforms.js";
import { fmt, pct, signed } from "../lib/format.js";
import { LineChart, Mini, rng } from "../lib/charts.jsx";
import { useApp } from "../state/app.jsx";
import { useApi } from "../state/useApi.js";
import {
  AiOffNote,
  EmptyState,
  NeedsReconnectBanner,
  Notice,
  Seg,
  useAction,
} from "../ui/common.jsx";
import { UserAnalytics, ViewSwitch } from "./UserAnalytics.jsx";

const RANGES = [
  ["7D", "7D"],
  ["30D", "30D"],
  ["90D", "90D"],
  ["QTD", "QTD"],
];
const METRICS = [
  ["views", "Views"],
  ["eng", "Engagement %"],
  ["followers", "Followers"],
];
const dayLabel = (d) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
const rangeDays = (r, today = new Date()) => {
  if (r !== "QTD") return { "7D": 7, "30D": 30, "90D": 90 }[r];
  const q = new Date(Date.UTC(today.getUTCFullYear(), Math.floor(today.getUTCMonth() / 3) * 3, 1));
  return Math.max(1, Math.ceil((today - q) / 86400_000));
};

function Kpi({ label, icon, value, delta, up, note, series, na }) {
  return (
    <div className="card kpi" data-testid="kpi">
      <div className="l">
        <Icon n={icon} s={14} />
        {label}
      </div>
      <div className={`v ${na ? "na" : ""}`}>{value}</div>
      <div className={`d ${delta == null ? "faint" : up ? "up" : "down"}`}>
        {delta == null ? (note ?? "no previous data") : `${up ? "▲" : "▼"} ${delta}`}
        {label.includes("*") && delta != null && (
          <span className="faint" style={{ fontWeight: 500 }}>
            {" "}
            · *see note
          </span>
        )}
      </div>
      <Mini d={series ?? []} c={up === false ? "#f87171" : "#22c55e"} />
    </div>
  );
}

function Toolbar({ range, setRange, mode, setMode, from, to, onExport, aiButton }) {
  return (
    <div className="toolbar">
      <ViewSwitch value="overview" />
      <Seg value={range} onChange={setRange} options={RANGES} />
      <button className="btn" title="Change the period with 7D / 30D / 90D / QTD">
        <Icon n="cal" />
        {from} – {to}
        <Icon n="chev" />
      </button>
      <span className="faint" style={{ fontSize: 12 }}>
        compared with previous period
      </span>
      <div style={{ marginLeft: "auto" }}>
        <Seg
          value={mode}
          onChange={setMode}
          options={[
            ["combined", "Combined"],
            ["per", "Per account"],
          ]}
        />
      </div>
      <button className="btn" onClick={onExport} data-testid="export">
        <Icon n="download" />
        Export
      </button>
      {aiButton}
    </div>
  );
}

function PerfCard({ metric, setMetric, mode, sets, labels, legend, aiRow, empty }) {
  return (
    <div className="card" data-testid="perf-chart">
      <div className="card-h">
        <h3>Performance over time</h3>
        <div style={{ marginLeft: 10 }}>
          <Seg value={metric} onChange={setMetric} options={METRICS} />
        </div>
        <div className="r legend">
          {mode === "combined" ? (
            <span>
              <i style={{ background: "#7c5cff" }} />
              All accounts
            </span>
          ) : (
            legend.map((l) => (
              <span key={l.key} title={l.title} data-testid="legend-item">
                <i
                  style={{
                    background: l.dash ? "transparent" : l.c,
                    opacity: l.op ?? 1,
                    ...(l.dash ? { border: `1.5px dashed ${l.c}` } : {}),
                  }}
                />
                {l.label}
              </span>
            ))
          )}
        </div>
      </div>
      <div style={{ padding: "8px 12px 2px" }}>
        {empty ?? <LineChart sets={sets} labels={labels} metric={metric} />}
      </div>
      {aiRow}
    </div>
  );
}

function TopPosts({ rows, empty }) {
  return (
    <div className="card" data-testid="top-posts">
      <div className="card-h">
        <h3>Top posts</h3>
        <div className="r">
          <span className="faint" style={{ fontSize: 11.5 }}>
            by views
          </span>
        </div>
      </div>
      {rows.length === 0 && empty}
      {rows.map((x, i) => (
        <div className="toppost" key={i}>
          <Thumb t={x.thumb} platform={x.thumb ? undefined : x.platform} w={44} h={44} />
          <div className="grow">
            <div className="row" style={{ gap: 6 }}>
              <PIcon p={x.platform} s={16} />
              <b className="ell" style={{ fontSize: 12.5 }}>
                {x.title}
              </b>
            </div>
            <div className="faint row" style={{ fontSize: 11.5, marginTop: 4, gap: 4 }}>
              <Icon n="eye" s={12} /> {fmt(x.views)} views
              {x.eng != null ? ` · ${x.eng}% engagement` : ""}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function ByPlatform({ rows, total, note }) {
  const cell = (v, f = fmt) => (v == null ? <span className="faint">—</span> : f(v));
  return (
    <div className="card" style={{ marginTop: 14 }} data-testid="by-platform">
      <div className="card-h">
        <h3>By platform</h3>
        <div className="r">
          <span className="faint" style={{ fontSize: 11.5 }}>
            {note}
          </span>
        </div>
      </div>
      <table className="t">
        <thead>
          <tr>
            <th>Account</th>
            <th className="n">Followers</th>
            <th className="n">Growth</th>
            <th className="n">Views</th>
            <th className="n">Watch min</th>
            <th className="n">Impressions*</th>
            <th className="n">Posts</th>
            <th className="n">Mentions</th>
            <th className="n">Eng. rate</th>
            <th>Data source</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>
                <div className="row">
                  <PIcon p={r.platform} s={18} />
                  <b>{r.name}</b>
                </div>
              </td>
              <td className="n">{cell(r.followers)}</td>
              <td className={`n ${r.growth != null ? (r.growth >= 0 ? "up" : "down") : ""}`}>
                {cell(r.growth, (v) => signed(v))}
              </td>
              <td className="n">
                {r.viewsKind === "lifetime" && r.views == null ? (
                  r.lifetimeViews == null ? (
                    cell(null)
                  ) : (
                    <span title="Lifetime total over the most recent posts (the platform reports no per-day views); not in the period totals">
                      {fmt(r.lifetimeViews)}{" "}
                      <span className="faint" style={{ fontSize: 10.5 }}>
                        lifetime
                      </span>
                    </span>
                  )
                ) : (
                  cell(r.views)
                )}
              </td>
              <td className="n">{cell(r.watchMinutes)}</td>
              <td className="n">
                {r.impressions === "views" ? (
                  <span className="faint">= views</span>
                ) : (
                  cell(r.impressions)
                )}
              </td>
              <td className="n">{cell(r.posts, (v) => v)}</td>
              <td className="n">{cell(r.mentions, (v) => v)}</td>
              <td className="n">{cell(r.engRate, (v) => pct(v))}</td>
              <td className="faint" style={{ fontSize: 11.5 }}>
                {r.source}
                {r.notice && (
                  <div style={{ marginTop: 3, color: "#f59e0b" }} data-testid="account-notice">
                    {r.notice}
                  </div>
                )}
              </td>
            </tr>
          ))}
          {total && (
            <tr className="tot">
              <td>All accounts</td>
              <td className="n">{cell(total.followers)}</td>
              <td className={`n ${total.growth != null ? "up" : ""}`}>
                {cell(total.growth, (v) => signed(v))}
              </td>
              <td className="n">{cell(total.views)}</td>
              <td className="n">{cell(total.watchMinutes)}</td>
              <td className="n">{cell(total.impressions)}</td>
              <td className="n">{cell(total.posts, (v) => v)}</td>
              <td className="n">{cell(total.mentions, (v) => v.toLocaleString("en-US"))}</td>
              <td className="n">{cell(total.engRate, (v) => pct(v))}</td>
              <td />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function downloadCsv(name, rows) {
  const head = [
    "account",
    "platform",
    "followers",
    "growth_pct",
    "views",
    "lifetime_views_recent_posts",
    "watch_minutes",
    "impressions",
    "posts",
    "mentions",
    "eng_rate_pct",
    "data_source",
  ];
  const esc = (v) =>
    v == null ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v;
  const csv = [
    head.join(","),
    ...rows.map((r) =>
      [
        r.name,
        r.platform,
        r.followers,
        r.growth,
        r.views,
        r.lifetimeViews,
        r.watchMinutes,
        r.impressions,
        r.posts,
        r.mentions,
        r.engRate,
        r.source,
      ]
        .map(esc)
        .join(","),
    ),
  ].join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ------------------------------ Example data ------------------------------ */
function exSeries(k, n, metric) {
  const r = rng(PK.indexOf(k) * 97 + (metric === "views" ? 7 : metric === "eng" ? 13 : 29) + n);
  const a = EXAMPLE_ACC_METRICS[k];
  const base = { views: a.v ? a.v / 30 : 600, eng: a.er || 1.5, followers: a.f }[metric];
  const out = [];
  let v = base * (1 - a.df / 100);
  for (let i = 0; i < n; i++) {
    if (metric === "followers") {
      v += ((base * (a.df / 100)) / n) * (0.4 + r() * 1.2);
      out.push(v);
    } else {
      const spike = r() > 0.92 ? 1.7 : 1;
      out.push(base * (0.7 + r() * 0.45 + (i / n) * 0.25) * spike);
    }
  }
  return out;
}

function DemoAnalytics() {
  const app = useApp();
  const [range, setRange] = useState("30D");
  const [mode, setMode] = useState("combined");
  const [metric, setMetric] = useState("views");
  const n = { "7D": 7, "30D": 30, "90D": 90, QTD: 20 }[range];
  const mul = n / 30;
  const end = new Date(`${EXAMPLE_TODAY}T12:00:00Z`);
  const labels = [];
  for (let i = n - 1; i >= 0; i--)
    labels.push(dayLabel(new Date(end - i * 86400_000).toISOString().slice(0, 10)));
  const A = EXAMPLE_ACC_METRICS;
  const sum = (f) => PK.reduce((s, k) => s + (A[k][f] || 0), 0);
  const tf = sum("f");
  const tv = sum("v") * mul;
  const ti = PK.reduce((s, k) => s + (A[k].im || A[k].v || 0), 0) * mul;
  const tp = Math.round(sum("po") * mul);
  const tm = Math.round(sum("me") * mul);
  const r = rng(5);
  const md = (up) => Array.from({ length: 14 }, (_, i) => 50 + (up ? i * 2 : -i * 1.2) + r() * 14);
  const K = [
    ["Followers / subs", fmt(tf), "+3.2%", true, "users"],
    ["Views", fmt(tv), "+12.8%", true, "eye"],
    ["Impressions / views*", fmt(ti), "+9.1%", true, "target"],
    ["Posts published", tp, "+6 vs prev.", true, "send"],
    ["Mentions", fmt(tm), "+18.4%", true, "msg"],
    ["Engagement rate", "4.7%", "−0.3 pts", false, "heart"],
  ];
  const legendKeys = PK.filter((k) => metric !== "views" || A[k].v);
  const sets =
    mode === "combined"
      ? (() => {
          const per = PK.map((k) => exSeries(k, n, metric));
          return [
            {
              d: per[0].map((_, i) =>
                metric === "eng"
                  ? per.reduce((s, x) => s + x[i], 0) / PK.length
                  : per.reduce((s, x) => s + x[i], 0),
              ),
              c: "#7c5cff",
              area: true,
            },
          ];
        })()
      : legendKeys.map((k) => ({ d: exSeries(k, n, metric), c: P[k].chart }));
  const rlab = { "7D": "Oct 14", "30D": "Sep 21", "90D": "Jul 23", QTD: "Oct 1" }[range];
  const rows = PK.map((k) => ({
    key: k,
    platform: k,
    name: P[k].name,
    followers: A[k].f,
    growth: A[k].df,
    views: A[k].v ? A[k].v * mul : null,
    watchMinutes: k === "youtube" ? Math.round((A[k].v * mul) / 4) : null,
    impressions: A[k].im ? A[k].im * mul : k === "reddit" || k === "youtube" ? null : "views",
    posts: Math.round(A[k].po * mul),
    mentions: Math.round(A[k].me * mul),
    engRate: A[k].er,
    source: EXAMPLE_DATA_SOURCES[k],
  }));
  return (
    <>
      <Toolbar
        range={range}
        setRange={setRange}
        mode={mode}
        setMode={setMode}
        from={rlab}
        to="Oct 20, 2026"
        onExport={() => downloadCsv("unified-social-example-analytics.csv", rows)}
        aiButton={
          <button className="btn ai" onClick={() => app.toast("Writing a summary of this period…")}>
            <Icon n="sparkles" />
            AI summary
          </button>
        }
      />
      <div className="kpis">
        {K.map(([l, v, d, up, i]) => (
          <Kpi key={l} label={l} icon={i} value={v} delta={d} up={up} series={md(up)} />
        ))}
      </div>
      <div className="agrid">
        <PerfCard
          metric={metric}
          setMetric={setMetric}
          mode={mode}
          sets={sets}
          labels={labels}
          legend={legendKeys.map((k) => ({ key: k, c: P[k].chart, label: P[k].name }))}
          aiRow={
            <div
              className="row"
              style={{ padding: "2px 14px 12px", gap: 8, alignItems: "flex-start" }}
            >
              <span className="ai-tag">✦ AI</span>
              <span className="muted" style={{ fontSize: 12 }}>
                {EXAMPLE_AI_ANALYTICS}
              </span>
            </div>
          }
        />
        <TopPosts rows={EXAMPLE_TOP_POSTS.map((x) => ({ ...x, views: x.views }))} />
      </div>
      <ByPlatform
        rows={rows}
        note="* Meta replaced “impressions” with “views” (IG Apr 2025 · FB Nov 2025), so those rows show views"
        total={{
          followers: tf,
          growth: 3.2,
          views: tv,
          watchMinutes: Math.round((A.youtube.v * mul) / 4),
          impressions: ti,
          posts: tp,
          mentions: tm,
          engRate: 4.7,
        }}
      />
      <div className="foot">
        <Icon n="info" s={13} />
        <span>
          * Meta replaced “impressions” with “views” (Instagram Apr 2025, Facebook Pages Nov 2025)
          and TikTok reports views, so for those accounts this column uses views. LinkedIn and X
          still report impressions. Reddit exposes few metrics. All figures are example data.
        </span>
      </div>
    </>
  );
}

/* -------------------------------- Real data ------------------------------- */
function RealAnalytics() {
  const app = useApp();
  const [range, setRange] = useState("30D");
  const [mode, setMode] = useState("combined");
  const [metric, setMetric] = useState("views");
  const [summary, setSummary] = useState(null);
  const [busy, run] = useAction();
  const days = rangeDays(range);
  const [o, error, reload] = useApi(`/analytics/overview?days=${days}`);
  if (error) return <Notice kind="bad">{error}</Notice>;
  if (!o) return <div className="faint">Loading…</div>;
  const k = o.kpis;
  const series = o.series.combined;
  const up = (v) => (v == null ? null : v >= 0);
  const labels = o.dates.map(dayLabel);
  const per = o.series.perAccount.filter((s) => s[metric].some((v) => v != null));
  // One line per account: platform colour, lighter for a second account on the same platform,
  // dashed when it is the day-over-day change of a lifetime total (X, TikTok).
  const seen = {};
  const perSets = per.map((s) => {
    const n = (seen[s.platform] = (seen[s.platform] ?? 0) + 1);
    const dash = Boolean(s.derived) && metric !== "followers";
    return {
      key: s.accountId,
      d: s[metric],
      c: P[s.platform]?.chart ?? "#888",
      op: [1, 0.6, 0.4, 0.3][n - 1] ?? 0.3,
      dash,
      label:
        `${P[s.platform]?.name ?? s.platform} ${s.label ?? ""}${dash ? " (≈ daily change)" : ""}`.trim(),
      title: dash ? `${s.derived}; approximate` : undefined,
    };
  });
  const sets = mode === "combined" ? [{ d: series[metric], c: "#7c5cff", area: true }] : perSets;
  const hasData = sets.some((s) => s.d.filter((v) => v != null).length > 0);
  const sync = () =>
    run(
      "sync",
      () => api("/sync", { method: "POST", body: { kind: "metrics" } }),
      "Analytics synced",
    ).then(() => reload());
  const rows = o.accounts.map((a) => ({
    key: a.accountId,
    platform: a.platform,
    name: a.account,
    ...a,
  }));
  const total = {
    followers: k.followers.value,
    growth: null,
    views: k.views.value,
    watchMinutes: k.watchMinutes?.value ?? null,
    impressions: k.impressions.value,
    posts: k.posts.value,
    mentions: k.mentions.value,
    engRate: k.engagementRate.value,
  };
  const na = (kp) => kp.value == null;
  const reporting = (kp) =>
    kp.value == null
      ? "not collected yet"
      : kp.reporting != null && kp.reporting < o.accounts.length
        ? `${kp.reporting} of ${plural(o.accounts.length, "account")} ${kp.reporting === 1 ? "reports" : "report"} this`
        : null;
  return (
    <>
      <Toolbar
        range={range}
        setRange={(r) => {
          setRange(r);
          setSummary(null);
        }}
        mode={mode}
        setMode={setMode}
        from={dayLabel(o.from)}
        to={`${dayLabel(o.to)}, ${o.to.slice(0, 4)}`}
        onExport={() => downloadCsv(`unified-social-analytics-${o.from}-${o.to}.csv`, rows)}
        aiButton={
          app.aiOn ? (
            <button
              className="btn ai"
              disabled={!!busy}
              onClick={() =>
                run("ai", () =>
                  api("/ai/analytics-summary", { method: "POST", body: { days } }),
                ).then((r) => r && setSummary(r.text))
              }
              data-testid="ai-summary"
            >
              <Icon n="sparkles" />
              {busy === "ai" ? "Writing…" : "AI summary"}
            </button>
          ) : null
        }
      />
      <NeedsReconnectBanner accounts={app.liveAccounts} />
      {app.liveAccounts.length === 0 && (
        <div className="card" style={{ marginBottom: 14 }}>
          <EmptyState
            icon="chart"
            sm
            title="Connect an account to see analytics"
            actions={
              <a className="btn pri" href="#/setup">
                <Icon n="plug" />
                Connect an account
              </a>
            }
          >
            Unified Social saves a daily snapshot of each account’s insights on this computer, so
            your history builds up from the day you connect.
          </EmptyState>
        </div>
      )}
      <div className="kpis">
        <Kpi
          label="Followers / subs"
          icon="users"
          value={fmt(k.followers.value)}
          na={na(k.followers)}
          delta={null}
          note={reporting(k.followers)}
          series={series.followers}
        />
        <Kpi
          label="Views"
          icon="eye"
          value={fmt(k.views.value)}
          na={na(k.views)}
          delta={signed(k.views.delta)}
          up={up(k.views.delta)}
          note={
            [k.views.value != null ? k.views.deltaNote : null, reporting(k.views)]
              .filter(Boolean)
              .join(" · ") || null
          }
          series={series.views}
        />
        <Kpi
          label="Watch minutes"
          icon="clock"
          value={fmt(k.watchMinutes?.value)}
          na={k.watchMinutes == null || k.watchMinutes.value == null}
          delta={signed(k.watchMinutes?.delta)}
          up={up(k.watchMinutes?.delta)}
          note={
            k.watchMinutes?.value == null
              ? "YouTube only"
              : (k.watchMinutes.deltaNote ?? reporting(k.watchMinutes))
          }
          series={series.watchMinutes ?? []}
        />
        <Kpi
          label="Impressions / views*"
          icon="target"
          value={fmt(k.impressions.value)}
          na={na(k.impressions)}
          delta={signed(k.impressions.delta)}
          up={up(k.impressions.delta)}
          note={k.impressions.value == null ? "not collected yet" : "*see note"}
          series={series.views}
        />
        <Kpi
          label="Posts published"
          icon="send"
          value={k.posts.value}
          delta={
            k.posts.delta
              ? `${k.posts.delta > 0 ? "+" : "−"}${Math.abs(k.posts.delta)} vs prev.`
              : null
          }
          up={k.posts.delta >= 0}
          series={[]}
        />
        <Kpi
          label="Mentions"
          icon="msg"
          value={fmt(k.mentions.value)}
          delta={signed(k.mentions.delta)}
          up={up(k.mentions.delta)}
          series={[]}
        />
        <Kpi
          label="Engagement rate"
          icon="heart"
          value={k.engagementRate.value == null ? "—" : pct(k.engagementRate.value)}
          na={na(k.engagementRate)}
          delta={signed(k.engagementRate.delta, 1, " pts")}
          up={up(k.engagementRate.delta)}
          note={k.engagementRate.value != null ? k.engagementRate.deltaNote : undefined}
          series={series.eng}
        />
      </div>
      <div className="agrid">
        <PerfCard
          metric={metric}
          setMetric={setMetric}
          mode={mode}
          sets={sets}
          labels={labels}
          legend={perSets}
          empty={
            hasData ? null : (
              <div className="chart-empty" data-testid="chart-empty">
                <div>
                  No daily {METRICS.find((m) => m[0] === metric)[1].toLowerCase()} snapshots in this
                  period yet.{" "}
                  {app.settings?.sync?.analyticsTimes?.length
                    ? `Analytics sync daily at ${app.settings.sync.analyticsTimes.join(" and ")} (${app.settings.sync.timeZone ?? app.settings.timezone ?? "local time"}).`
                    : `Analytics sync every ${app.settings?.sync?.analyticsHours ?? 24} h.`}
                  <div style={{ marginTop: 8 }}>
                    <button className="btn sm" onClick={sync} disabled={!!busy}>
                      <Icon n="refresh" />
                      {busy === "sync" ? "Syncing…" : "Sync now"}
                    </button>
                  </div>
                </div>
              </div>
            )
          }
          aiRow={
            <div style={{ padding: "2px 14px 12px" }}>
              {summary ? (
                <div className="row" style={{ gap: 8, alignItems: "flex-start" }}>
                  <span className="ai-tag">✦ AI</span>
                  <span className="muted" style={{ fontSize: 12 }}>
                    {summary}
                  </span>
                </div>
              ) : app.aiOn ? (
                <span className="faint" style={{ fontSize: 11.5 }}>
                  Click AI summary for a two-sentence read of this period.
                </span>
              ) : (
                <AiOffNote>AI summaries are off.</AiOffNote>
              )}
            </div>
          }
        />
        <TopPosts
          rows={o.topPosts.map((t) => ({ platform: t.platform, title: t.text, views: t.views }))}
          empty={
            <EmptyState icon="send" sm title="No top posts yet">
              Posts you publish from Unified Social show up here once the platform reports their
              views.
            </EmptyState>
          }
        />
      </div>
      <ByPlatform
        rows={rows}
        note="* Meta reports views instead of impressions, so Facebook and Instagram rows show views"
        total={rows.length ? total : null}
      />
      <div className="foot">
        <Icon n="info" s={13} />
        <span>{o.notes.join(" ")}</span>
      </div>
    </>
  );
}

/** #/analytics (overview), #/analytics/users (by user), #/analytics/users/:id (one person). */
export function Analytics({ sub, userId } = {}) {
  const { demo } = useApp();
  if (sub === "users") return <UserAnalytics key={userId ?? "all"} userId={userId} />;
  return demo ? <DemoAnalytics key="demo" /> : <RealAnalytics key="real" />;
}
