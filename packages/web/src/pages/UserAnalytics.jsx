import { useState } from "react";
import { Icon, PIcon } from "../lib/icons.jsx";
import { colInfo } from "../lib/board.js";
import { fmt, fmtDateTime, pct } from "../lib/format.js";
import { platformName } from "../lib/platforms.js";
import { plural } from "../lib/plural.js";
import { go } from "../router.js";
import { useApp } from "../state/app.jsx";
import { useApi } from "../state/useApi.js";
import { EmptyState, Notice, Seg } from "../ui/common.jsx";
import { RoleBadge } from "./Users.jsx";

/**
 * Analytics > By user: who is responsible for publishing (the approver; Approve applies publish
 * now or schedule) and how their posts performed. Data: GET /v1/analytics/users[/:userId].
 */
export const RANGES = [
  ["7D", "7D"],
  ["30D", "30D"],
  ["90D", "90D"],
  ["QTD", "QTD"],
  ["ALL", "All time"],
];
export function rangeDays(r, today = new Date()) {
  if (r === "ALL") return 3650;
  if (r !== "QTD") return { "7D": 7, "30D": 30, "90D": 90 }[r];
  const q = new Date(Date.UTC(today.getUTCFullYear(), Math.floor(today.getUTCMonth() / 3) * 3, 1));
  return Math.max(1, Math.ceil((today - q) / 86400_000));
}
const day = (iso) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** Overview | By user switch shown at the start of every Analytics toolbar. */
export function ViewSwitch({ value }) {
  return (
    <Seg
      value={value}
      onChange={(v) => go(v === "users" ? "/analytics/users" : "/analytics")}
      options={[
        ["overview", "Overview"],
        ["users", "By user"],
      ]}
    />
  );
}

const OUTCOME = {
  published: ["Published", "published"],
  scheduled: ["Scheduled", "scheduled"],
  failed: ["Failed", "failed"],
  held: ["Approved", "approved"],
  cancelled: ["Cancelled", "cancelled"],
};
const VIA = { dashboard: "Dashboard", api: "API", mcp: "MCP" };

function Avatar({ u, s = 28 }) {
  const label = u.unknown
    ? "?"
    : String(u.displayName ?? "?")
        .slice(0, 2)
        .toUpperCase();
  return (
    <span
      className="avatar"
      style={{
        width: s,
        height: s,
        fontSize: s < 30 ? 11 : 13,
        background: u.unknown ? "var(--panel3)" : "var(--grad)",
        color: u.unknown ? "var(--muted)" : "#fff",
      }}
    >
      {label}
    </span>
  );
}

function Who({ u, sub = true }) {
  return (
    <div className="row" style={{ gap: 9, minWidth: 0 }}>
      <Avatar u={u} />
      <div style={{ minWidth: 0 }}>
        <b className="ell" style={{ display: "block" }}>
          {u.displayName}
        </b>
        {sub && (
          <div className="faint" style={{ fontSize: 11 }}>
            {u.unknown
              ? "approver not recorded"
              : u.deleted
                ? "deleted user"
                : u.username
                  ? `@${u.username}`
                  : ""}
          </div>
        )}
      </div>
    </div>
  );
}

function Kpis({ items, testid }) {
  return (
    <div className="kpis" data-testid={testid}>
      {items.map(([l, ic, v, note]) => (
        <div key={l} className="card kpi">
          <div className="l">
            <Icon n={ic} s={14} />
            {l}
          </div>
          <div className={`v ${v == null || v === "—" ? "na" : ""}`}>{v ?? "—"}</div>
          <div className="d faint">{note ?? " "}</div>
        </div>
      ))}
    </div>
  );
}

function kpiItems(c, t, publications) {
  return [
    ["Posts approved", "check", c.approved, "approve = publish now or schedule"],
    ["Published", "send", c.published, plural(publications ?? 0, "publication")],
    ["Scheduled", "clock", c.scheduled, c.held ? `${c.held} approved, not scheduled` : null],
    ["Failed", "alert", c.failed, c.cancelled ? `${c.cancelled} cancelled` : null],
    ["Views / impressions", "eye", fmt(t.views), "latest lifetime counts"],
    [
      "Engagement rate",
      "heart",
      t.engRate == null ? "—" : pct(t.engRate),
      t.engagements == null ? "engagements ÷ views" : `${fmt(t.engagements)} engagements`,
    ],
  ];
}

function Toolbar({ range, setRange, from, to, onExport, back }) {
  return (
    <div className="toolbar">
      {back ?? <ViewSwitch value="users" />}
      <Seg value={range} onChange={setRange} options={RANGES} />
      <span
        className="btn"
        style={{ cursor: "default" }}
        title="Change the period with the buttons"
      >
        <Icon n="cal" />
        {day(from)} – {day(to)}
      </span>
      <span className="faint" style={{ fontSize: 12 }}>
        posts by who approved them
      </span>
      {onExport && (
        <button
          className="btn"
          style={{ marginLeft: "auto" }}
          onClick={onExport}
          data-testid="export-users"
        >
          <Icon n="download" />
          Export
        </button>
      )}
    </div>
  );
}

function ChannelChips({ channels }) {
  const on = Object.entries(channels).filter(([, n]) => n > 0);
  if (!on.length) return <span className="faint">—</span>;
  return (
    <span className="row" style={{ gap: 4, flexWrap: "wrap" }}>
      {on.map(([k, n]) => (
        <span key={k} className="pill" title={`${n} approved via ${VIA[k]}`}>
          {VIA[k]} {n}
        </span>
      ))}
    </span>
  );
}

function ViewsBars({ users }) {
  const rows = users.filter((u) => u.totals.views != null);
  const max = Math.max(1, ...rows.map((u) => u.totals.views));
  return (
    <div className="card" data-testid="views-by-user">
      <div className="card-h">
        <h3>Views by user</h3>
        <div className="r">
          <span className="faint" style={{ fontSize: 11.5 }}>
            posts each person approved
          </span>
        </div>
      </div>
      <div style={{ padding: "4px 14px 14px" }}>
        {rows.length === 0 ? (
          <div className="faint" style={{ fontSize: 12.5, padding: "10px 0" }}>
            No synced views yet. Numbers appear after the next analytics sync.
          </div>
        ) : (
          rows.map((u) => (
            <div
              key={u.userId ?? "unknown"}
              className="row"
              style={{ gap: 10, marginTop: 10, cursor: "pointer" }}
              onClick={() => go(`/analytics/users/${u.userId ?? "unknown"}`)}
            >
              <div style={{ width: 150, minWidth: 0 }}>
                <Who u={u} sub={false} />
              </div>
              <div
                className="grow"
                style={{ background: "var(--panel3)", borderRadius: 6, height: 12 }}
              >
                <div
                  style={{
                    width: `${Math.max(2, (u.totals.views / max) * 100)}%`,
                    height: 12,
                    borderRadius: 6,
                    background: u.unknown ? "var(--muted)" : "#7c5cff",
                  }}
                />
              </div>
              <b style={{ width: 54, textAlign: "right", fontSize: 12.5 }}>{fmt(u.totals.views)}</b>
              <span className="faint" style={{ width: 48, textAlign: "right", fontSize: 11.5 }}>
                {u.totals.engRate == null ? "—" : pct(u.totals.engRate)}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function TopPosts({ rows, title = "Top posts", withWho }) {
  return (
    <div className="card" data-testid="user-top-posts">
      <div className="card-h">
        <h3>{title}</h3>
        <div className="r">
          <span className="faint" style={{ fontSize: 11.5 }}>
            by views
          </span>
        </div>
      </div>
      {rows.length === 0 && (
        <EmptyState icon="send" sm title="No top posts yet">
          Published posts show up here once the platform reports their views.
        </EmptyState>
      )}
      {rows.map((p) => (
        <div
          className="toppost"
          key={p.id}
          style={{ cursor: "pointer" }}
          onClick={() => go(`/publishing/post/${p.id}`)}
        >
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="row" style={{ gap: 6 }}>
              {p.platforms.map((k) => (
                <PIcon key={k} p={k} s={16} />
              ))}
              <b className="ell" style={{ fontSize: 12.5 }}>
                {p.content}
              </b>
            </div>
            <div className="faint row" style={{ fontSize: 11.5, marginTop: 4, gap: 4 }}>
              <Icon n="eye" s={12} /> {fmt(p.views)} views
              {p.engRate != null ? ` · ${pct(p.engRate)} engagement` : ""}
              {withWho && p.responsible ? ` · ${p.responsible.displayName}` : ""}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function downloadCsv(name, users) {
  const head = [
    "user",
    "username",
    "role",
    "approved",
    "published",
    "scheduled",
    "failed",
    "held",
    "cancelled",
    "created",
    "publish_now",
    "scheduled_action",
    "via_dashboard",
    "via_api",
    "via_mcp",
    "publications",
    "views",
    "engagements",
    "eng_rate_pct",
  ];
  const esc = (v) =>
    v == null ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v;
  const csv = [
    head.join(","),
    ...users.map((u) =>
      [
        u.displayName,
        u.username,
        u.role,
        u.counts.approved,
        u.counts.published,
        u.counts.scheduled,
        u.counts.failed,
        u.counts.held,
        u.counts.cancelled,
        u.counts.created,
        u.actions.now,
        u.actions.schedule,
        u.channels.dashboard,
        u.channels.api,
        u.channels.mcp,
        u.publications,
        u.totals.views,
        u.totals.engagements,
        u.totals.engRate == null ? null : u.totals.engRate.toFixed(2),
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

/* ------------------------------ comparison ------------------------------ */
export function UsersView({ data, range, setRange }) {
  const d = data;
  const t = d.totals;
  const cell = (v, f = (x) => x) => (v == null ? <span className="faint">—</span> : f(v));
  const anyActivity = d.users.some((u) => u.counts.approved > 0 || u.counts.created > 0);
  return (
    <>
      <Toolbar
        range={range}
        setRange={setRange}
        from={d.from}
        to={d.to}
        onExport={() =>
          downloadCsv(
            `unified-social-by-user-${d.from.slice(0, 10)}-${d.to.slice(0, 10)}.csv`,
            d.users,
          )
        }
      />
      <Kpis testid="user-kpis" items={kpiItems(t, t, t.publications)} />
      <div className="card" style={{ marginBottom: 14 }} data-testid="by-user">
        <div className="card-h">
          <h3>By user</h3>
          <div className="r">
            <span className="faint" style={{ fontSize: 11.5 }}>
              Responsible = who approved the post · click a person for their posts
            </span>
          </div>
        </div>
        <table className="t">
          <thead>
            <tr>
              <th>User</th>
              <th>Role</th>
              <th className="n">Approved</th>
              <th className="n">Published</th>
              <th className="n">Scheduled</th>
              <th className="n">Failed</th>
              <th className="n" title="Publish now / Schedule">
                Now / Sched.
              </th>
              <th>Via</th>
              <th>Platforms</th>
              <th className="n">Views</th>
              <th className="n">Engagements</th>
              <th className="n">Eng. rate</th>
              <th className="n" title="Posts they drafted in this period">
                Drafted
              </th>
            </tr>
          </thead>
          <tbody>
            {d.users.map((u) => (
              <tr
                key={u.userId ?? "unknown"}
                style={{ cursor: "pointer" }}
                onClick={() => go(`/analytics/users/${u.userId ?? "unknown"}`)}
                data-testid={`user-row-${u.username ?? "unknown"}`}
              >
                <td style={{ maxWidth: 220 }}>
                  <Who u={u} />
                </td>
                <td>{u.role ? <RoleBadge role={u.role} /> : <span className="faint">—</span>}</td>
                <td className="n">
                  <b>{u.counts.approved}</b>
                </td>
                <td className="n">{u.counts.published}</td>
                <td className="n">{u.counts.scheduled}</td>
                <td className={`n ${u.counts.failed ? "down" : ""}`}>{u.counts.failed}</td>
                <td className="n">
                  {u.actions.now} / {u.actions.schedule}
                </td>
                <td>
                  <ChannelChips channels={u.channels} />
                </td>
                <td>
                  <span className="pis">
                    {u.platforms.length ? (
                      u.platforms.map((p) => <PIcon key={p.platform} p={p.platform} s={15} />)
                    ) : (
                      <span className="faint">—</span>
                    )}
                  </span>
                </td>
                <td className="n">{cell(u.totals.views, fmt)}</td>
                <td className="n">{cell(u.totals.engagements, fmt)}</td>
                <td className="n">{cell(u.totals.engRate, (v) => pct(v))}</td>
                <td className="n faint">{u.counts.created}</td>
              </tr>
            ))}
            <tr className="tot">
              <td>All users</td>
              <td />
              <td className="n">{t.approved}</td>
              <td className="n">{t.published}</td>
              <td className="n">{t.scheduled}</td>
              <td className="n">{t.failed}</td>
              <td className="n">
                {d.users.reduce((n, u) => n + u.actions.now, 0)} /{" "}
                {d.users.reduce((n, u) => n + u.actions.schedule, 0)}
              </td>
              <td />
              <td />
              <td className="n">{cell(t.views, fmt)}</td>
              <td className="n">{cell(t.engagements, fmt)}</td>
              <td className="n">{cell(t.engRate, (v) => pct(v))}</td>
              <td className="n">{t.created}</td>
            </tr>
          </tbody>
        </table>
        {!anyActivity && (
          <EmptyState icon="users" sm title="No approvals in this period">
            When someone approves a post (publish now or schedule), it counts here for them.
          </EmptyState>
        )}
      </div>
      <div className="agrid">
        <ViewsBars users={d.users} />
        <TopPosts rows={d.topPosts} withWho />
      </div>
      <div className="foot">
        <Icon n="info" s={13} />
        <span>{d.notes.join(" ")}</span>
      </div>
    </>
  );
}

/* -------------------------------- one user ------------------------------- */
export function UserDetailView({ data, range, setRange }) {
  const app = useApp();
  const u = data;
  return (
    <div data-testid="user-detail">
      <Toolbar
        range={range}
        setRange={setRange}
        from={u.from}
        to={u.to}
        back={
          <a className="btn" href="#/analytics/users">
            ‹ All users
          </a>
        }
      />
      <div className="row" style={{ gap: 12, margin: "0 0 14px" }}>
        <Avatar u={u} s={40} />
        <div>
          <b style={{ fontSize: 16 }}>{u.displayName}</b>
          <div className="faint" style={{ fontSize: 12 }}>
            {u.unknown
              ? "Posts approved before attribution was recorded, with no approver in the audit log"
              : `${u.username ? `@${u.username} · ` : ""}${plural(u.counts.created, "post")} drafted · approved via ${
                  Object.entries(u.channels)
                    .filter(([, n]) => n)
                    .map(([k, n]) => `${VIA[k]} (${n})`)
                    .join(", ") || "—"
                }`}
          </div>
        </div>
        {u.role && (
          <span style={{ marginLeft: 6 }}>
            <RoleBadge role={u.role} />
          </span>
        )}
      </div>
      <Kpis testid="user-detail-kpis" items={kpiItems(u.counts, u.totals, u.publications)} />
      <div className="agrid">
        <div className="card" data-testid="user-platforms">
          <div className="card-h">
            <h3>By platform</h3>
            <div className="r">
              <span className="faint" style={{ fontSize: 11.5 }}>
                Meta, TikTok and YouTube report views instead of impressions
              </span>
            </div>
          </div>
          {u.platforms.length ? (
            <table className="t">
              <thead>
                <tr>
                  <th>Platform</th>
                  <th className="n">Posts</th>
                  <th className="n">Views</th>
                  <th className="n">Engagements</th>
                  <th className="n">Rate</th>
                </tr>
              </thead>
              <tbody>
                {u.platforms.map((p) => (
                  <tr key={p.platform}>
                    <td>
                      <span className="row" style={{ gap: 6 }}>
                        <PIcon p={p.platform} s={16} />
                        {platformName(p.platform)}
                      </span>
                    </td>
                    <td className="n">{p.posts}</td>
                    <td className="n">{fmt(p.views)}</td>
                    <td className="n">{fmt(p.engagements)}</td>
                    <td className="n">{p.engRate == null ? "—" : pct(p.engRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="faint" style={{ fontSize: 12.5, padding: "4px 14px 14px" }}>
              No published posts in this period.
            </div>
          )}
        </div>
        <TopPosts rows={u.topPosts} />
      </div>
      <div className="card" style={{ marginTop: 14 }} data-testid="user-posts">
        <div className="card-h">
          <h3>Posts</h3>
          <div className="r">
            <span className="faint" style={{ fontSize: 11.5 }}>
              {plural(u.posts.length, "post")} this period · newest first
            </span>
          </div>
        </div>
        {u.posts.length === 0 ? (
          <div className="faint" style={{ fontSize: 12.5, padding: "4px 14px 14px" }}>
            Nothing approved by {u.unknown ? "an unknown user" : u.displayName} in this period.
          </div>
        ) : (
          <table className="t">
            <thead>
              <tr>
                <th>Outcome</th>
                <th>Platforms</th>
                <th>Post</th>
                <th>Action</th>
                <th>When</th>
                <th className="n">Views</th>
                <th className="n">Eng.</th>
                <th className="n">Rate</th>
              </tr>
            </thead>
            <tbody>
              {u.posts.map((p) => {
                const [label, col] = OUTCOME[p.outcome] ?? [p.outcome, p.status];
                const c = colInfo(col).c;
                return (
                  <tr
                    key={p.id}
                    style={{ cursor: "pointer" }}
                    onClick={() => go(`/publishing/post/${p.id}`)}
                  >
                    <td style={{ width: 110 }}>
                      <span
                        className="status-pill"
                        style={{ background: `${c}22`, color: c }}
                        title={p.status}
                      >
                        {label}
                      </span>
                    </td>
                    <td style={{ width: 80 }}>
                      <span className="pis">
                        {p.platforms.map((k) => (
                          <PIcon key={k} p={k} s={15} />
                        ))}
                      </span>
                    </td>
                    <td className="ell" style={{ maxWidth: 360 }}>
                      {p.content}
                    </td>
                    <td style={{ fontSize: 12 }}>
                      {p.publishAction === "schedule"
                        ? "Scheduled"
                        : p.publishAction === "now"
                          ? "Publish now"
                          : "Approved"}
                      {(p.approvedVia ?? p.publishVia) && (
                        <span className="faint"> · {VIA[p.approvedVia ?? p.publishVia]}</span>
                      )}
                      {p.attributionSource === "audit" && (
                        <span className="faint" title="Attributed from the audit log">
                          {" "}
                          · from log
                        </span>
                      )}
                    </td>
                    <td className="faint" style={{ width: 170, fontSize: 12 }}>
                      {p.publishedAt
                        ? fmtDateTime(p.publishedAt, app.tz)
                        : p.scheduledAt && p.outcome === "scheduled"
                          ? `For ${fmtDateTime(p.scheduledAt, app.tz)}`
                          : fmtDateTime(p.activityAt, app.tz)}
                    </td>
                    <td className="n">{fmt(p.views)}</td>
                    <td className="n">{fmt(p.engagements)}</td>
                    <td className="n">{p.engRate == null ? "—" : pct(p.engRate)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      <div className="foot">
        <Icon n="info" s={13} />
        <span>{u.notes.join(" ")}</span>
      </div>
    </div>
  );
}

/* ------------------------------ example data ----------------------------- */
const EX_USER = (id, name, username, role, c, now, sched, via, views, eng, platforms) => ({
  userId: id,
  username,
  displayName: name,
  role,
  deleted: false,
  unknown: false,
  counts: { held: 0, cancelled: 0, ...c },
  actions: { now, schedule: sched },
  channels: via,
  publications: c.published,
  postsWithMetrics: c.published,
  totals: { views, engagements: eng, engRate: views ? (eng / views) * 100 : null },
  platforms: platforms.map((p) => ({ platform: p, posts: 1, publications: 1 })),
  topPosts: [],
});
export function exampleByUser(days) {
  const m = days / 30;
  const r = (n) => Math.round(n * m);
  const users = [
    EX_USER(
      1,
      "Alex Rivera",
      "owner",
      "owner",
      { approved: r(14), published: r(11), scheduled: r(2), failed: r(1), created: r(9) },
      r(5),
      r(9),
      { dashboard: r(12), api: r(2), mcp: 0 },
      r(48200),
      r(2210),
      ["linkedin", "x", "instagram"],
    ),
    EX_USER(
      2,
      "Maya Chen",
      "maya",
      "publisher",
      { approved: r(9), published: r(8), scheduled: r(1), failed: 0, created: r(12) },
      r(2),
      r(7),
      { dashboard: r(6), api: 0, mcp: r(3) },
      r(31900),
      r(1650),
      ["instagram", "tiktok", "facebook"],
    ),
    EX_USER(
      3,
      "Sam Ortiz",
      "sam",
      "admin",
      { approved: r(4), published: r(3), scheduled: r(1), failed: 0, created: r(2) },
      r(1),
      r(3),
      { dashboard: r(4), api: 0, mcp: 0 },
      r(9400),
      r(310),
      ["youtube", "linkedin"],
    ),
    EX_USER(
      4,
      "Priya N.",
      "priya",
      "editor",
      { approved: 0, published: 0, scheduled: 0, failed: 0, created: r(15) },
      0,
      0,
      { dashboard: 0, api: 0, mcp: 0 },
      null,
      null,
      [],
    ),
  ];
  const sum = (f) => users.reduce((n, u) => n + (f(u) ?? 0), 0);
  const views = sum((u) => u.totals.views);
  const engagements = sum((u) => u.totals.engagements);
  const to = new Date("2026-10-20T12:00:00Z");
  return {
    days,
    from: new Date(to - days * 86400_000).toISOString(),
    to: to.toISOString(),
    totals: {
      approved: sum((u) => u.counts.approved),
      published: sum((u) => u.counts.published),
      scheduled: sum((u) => u.counts.scheduled),
      failed: sum((u) => u.counts.failed),
      held: 0,
      cancelled: 0,
      created: sum((u) => u.counts.created),
      publications: sum((u) => u.publications),
      views,
      engagements,
      engRate: (engagements / views) * 100,
    },
    users,
    topPosts: [
      {
        id: 1,
        content: "Our Q4 product drop is live — here's what's new",
        platforms: ["instagram"],
        views: r(12400),
        engRate: 5.2,
        responsible: users[1],
      },
      {
        id: 2,
        content: "Behind the scenes: building the new studio",
        platforms: ["linkedin"],
        views: r(9800),
        engRate: 4.1,
        responsible: users[0],
      },
      {
        id: 3,
        content: "3 tips for faster onboarding",
        platforms: ["x"],
        views: r(6100),
        engRate: 2.9,
        responsible: users[0],
      },
    ],
    notes: ["All figures are example data."],
  };
}

/* --------------------------------- page --------------------------------- */
export function UserAnalytics({ userId }) {
  const { demo } = useApp();
  const [range, setRange] = useState("30D");
  const days = rangeDays(range);
  const path = demo
    ? null
    : userId
      ? `/analytics/users/${encodeURIComponent(userId)}?days=${days}`
      : `/analytics/users?days=${days}`;
  const [d, error] = useApi(path);
  if (demo) {
    if (userId)
      return (
        <div className="card">
          <EmptyState icon="users" title="Example data">
            Connect an account to see each person&apos;s posts.
          </EmptyState>
        </div>
      );
    return <UsersView data={exampleByUser(days)} range={range} setRange={setRange} />;
  }
  if (error) return <Notice kind="bad">{error}</Notice>;
  if (!d) return <div className="faint">Loading…</div>;
  return userId ? (
    <UserDetailView data={d} range={range} setRange={setRange} />
  ) : (
    <UsersView data={d} range={range} setRange={setRange} />
  );
}
