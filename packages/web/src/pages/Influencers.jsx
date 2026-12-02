import { useState } from "react";
import { plural } from "../lib/plural.js";
import { api } from "../api.js";
import { Avatar, Icon, PIcon, Thumb } from "../lib/icons.jsx";
import { P } from "../lib/platforms.js";
import { useApp } from "../state/app.jsx";
import { demoStore, useDemo } from "../state/demo-store.js";
import { useApi } from "../state/useApi.js";
import { BdSwitch } from "./Trends.jsx";
import { AiOffNote, EmptyState, Notice, useAction } from "../ui/common.jsx";
import { CampaignMenu } from "../ui/campaigns.jsx";

function DemoReply({ inf, post, i }) {
  const app = useApp();
  const d = useDemo();
  const key = `${inf.id}:${i}`;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(post.reply);
  const queued = d.queued[key];
  return (
    <div className="ireply">
      <div className="h">
        <Icon n="sparkles" s={12} />
        Suggested reply
      </div>
      {editing ? (
        <textarea
          className="medit"
          style={{ minHeight: 70 }}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      ) : (
        <div style={{ fontSize: 12.5 }}>{text}</div>
      )}
      <div className="row" style={{ marginTop: 8, gap: 6 }}>
        {queued ? (
          <button className="btn sm ok">
            <Icon n="check" />
            Queued
          </button>
        ) : (
          <button
            className="btn sm pri"
            onClick={() => {
              demoStore.set((st) => ({
                queued: { ...st.queued, [key]: true },
                posts: [
                  {
                    id: `q${key}`,
                    status: "draft",
                    platforms: [inf.platform],
                    ai: true,
                    time: `Reply to ${inf.handle}`,
                    content: text,
                  },
                  ...st.posts,
                ],
              }));
              setEditing(false);
              app.toast("Reply queued in Publishing › Drafts / Pending");
            }}
          >
            <Icon n="send" s={13} />
            Queue reply
          </button>
        )}
        <button className="btn sm" onClick={() => setEditing(!editing)}>
          <Icon n="edit" s={13} />
          {editing ? "Done" : "Edit"}
        </button>
        <button
          className="btn sm"
          title="Regenerate"
          onClick={() => app.toast("Regenerating… (example data)")}
        >
          <Icon n="refresh" s={13} />
        </button>
      </div>
    </div>
  );
}

const RANGES = [
  ["any", "Any followers", undefined, undefined],
  ["s", "Under 10K", undefined, 9999],
  ["m", "10K–100K", 10000, 100000],
  ["l", "100K–1M", 100000, 1000000],
  ["xl", "Over 1M", 1000000, undefined],
];

function RealReply({ post, inf, reload }) {
  const app = useApp();
  const [busy, run] = useAction();
  const s = post.suggestions[0];
  const [editing, setEditing] = useState(!s);
  const [text, setText] = useState(s?.text ?? "");
  const [camps, setCamps] = useState([]);
  const where = P[inf.platform]?.name ?? "the platform";
  const save = () =>
    run(
      "save",
      () => api(`/influencer-posts/${post.id}/replies`, { method: "POST", body: { text } }),
      "Reply saved",
    ).then((r) => {
      if (r) {
        setEditing(false);
        reload();
      }
    });
  const queue = () =>
    run(
      "queue",
      () =>
        api(`/engagement-suggestions/${s.id}/queue`, {
          method: "POST",
          body: {
            ...(text && text !== s.text ? { text } : {}),
            ...(camps.length ? { campaignIds: camps } : {}),
          },
        }),
      `Saved to Publishing › Drafts. Reply on ${where} from the post link; nothing is sent automatically.`,
    ).then((r) => {
      if (r) {
        setEditing(false);
        reload();
        app.refresh();
      }
    });
  const regen = () =>
    run(
      "regen",
      () => api(`/influencers/${inf.id}/replies/suggest`, { method: "POST", body: { max: 3 } }),
      (r) => `${plural(r.suggestions.length, "new suggestion")}`,
    ).then((r) => {
      if (r) {
        const mine = r.suggestions.find((x) => x.postId === post.id);
        if (mine) setText(mine.text);
        reload();
      }
    });
  return (
    <div className="ireply" data-testid="engagement-reply">
      <div className="h">
        <Icon n="sparkles" s={12} />
        {s
          ? `Suggested reply · ${s.origin === "ai" ? "in-app AI" : s.origin === "agent" ? "your agent" : "you"}`
          : "Write a reply"}
      </div>
      {editing ? (
        <textarea
          className="medit"
          style={{ minHeight: 70 }}
          value={text}
          placeholder={`Something genuine to say on ${inf.handle}’s post…`}
          onChange={(e) => setText(e.target.value)}
        />
      ) : (
        <div style={{ fontSize: 12.5 }}>{text}</div>
      )}
      <div className="row" style={{ marginTop: 8, gap: 6 }}>
        {!s ? (
          <button className="btn sm pri" disabled={!text.trim() || !!busy} onClick={save}>
            <Icon n="check" s={13} />
            Save reply
          </button>
        ) : s.draftPostId ? (
          <a className="btn sm ok" href="#/publishing">
            <Icon n="check" />
            Queued
          </a>
        ) : (
          <>
            <CampaignMenu value={camps} onChange={setCamps} />
            <button className="btn sm pri" disabled={!!busy} onClick={queue}>
              <Icon n="send" s={13} />
              Queue reply
            </button>
          </>
        )}
        {s && (
          <button className="btn sm" onClick={() => setEditing(!editing)}>
            <Icon n="edit" s={13} />
            {editing ? "Done" : "Edit"}
          </button>
        )}
        {app.aiOn && (
          <button
            className="btn sm"
            title="Regenerate with in-app AI"
            disabled={!!busy}
            onClick={regen}
          >
            <Icon n="refresh" s={13} />
          </button>
        )}
        {post.url && (
          <a
            className="faint"
            style={{ marginLeft: "auto", fontSize: 11.5 }}
            href={post.url}
            target="_blank"
            rel="noreferrer"
          >
            Open on {where} ↗
          </a>
        )}
      </div>
    </div>
  );
}

function RealProfile({ id, onChanged }) {
  const app = useApp();
  const [busy, run] = useAction();
  const [data, error, reload] = useApi(`/influencers/${id}`);
  if (error) return <Notice kind="bad">{error}</Notice>;
  if (!data) return <div className="faint pad">Loading…</div>;
  const sel = data.influencer;
  const track = () =>
    run(
      "track",
      () => api(`/influencers/${id}`, { method: "PATCH", body: { tracked: !sel.tracked } }),
      sel.tracked ? `Stopped tracking ${sel.handle}` : `Tracking ${sel.handle}`,
    ).then((r) => {
      if (r) {
        reload();
        onChanged();
      }
    });
  const viaBd = sel.sourceLabel === "Bright Data";
  const refresh = async () => {
    if (viaBd && !(await confirmBd(app, sel.platform, `Refresh ${sel.handle} now?`, "Refresh")))
      return;
    return run(
      "refresh",
      () => api(`/influencers/${id}/refresh`, { method: "POST" }),
      (r) => r.skipped ?? (r.run ? "Collecting posts in the background…" : "Updated"),
    ).then((r) => r && reload());
  };
  const setDaily = async (on) => {
    if (
      on &&
      !(await confirmBd(app, sel.platform, `Refresh ${sel.handle} daily?`, "Turn on daily refresh"))
    )
      return;
    const r = await run(
      "daily",
      () => api(`/influencers/${id}/brightdata`, { method: "PUT", body: { enabled: on } }),
      on ? "Daily refresh on (Bright Data, billed)" : "Daily refresh off",
    );
    if (r) reload();
  };
  return (
    <>
      <div className="iprof">
        <Avatar name={sel.name} s={48} />
        <div className="grow">
          <div className="row" style={{ gap: 6 }}>
            <b style={{ fontSize: 14.5 }}>{sel.name}</b>
            <a href={sel.url} target="_blank" rel="noreferrer" title="Open profile">
              <PIcon p={sel.platform} s={18} />
            </a>
          </div>
          <div className="faint" style={{ fontSize: 11.5 }}>
            {sel.handle}
            {sel.location ? ` · ${sel.location}` : ""}
            {sel.sourceLabel ? ` · via ${sel.sourceLabel}` : ""}
            {sel.pending && (
              <span className="pill info" style={{ marginLeft: 6 }} data-testid="bd-pending">
                collecting…
              </span>
            )}
          </div>
          <div className="muted clamp3" style={{ fontSize: 12, marginTop: 3 }}>
            {sel.bio}
          </div>
        </div>
        <div style={{ textAlign: "center" }}>
          <div className="gradnum">{sel.relevance}</div>
          <div className="faint" style={{ fontSize: 10.5 }}>
            relevance
          </div>
        </div>
      </div>
      <div
        className="row"
        style={{
          padding: "10px 14px",
          borderBottom: "1px solid var(--border)",
          gap: 18,
          fontSize: 12,
        }}
      >
        <span>
          <b>{sel.followers}</b> <span className="faint">followers</span>
        </span>
        <span>
          <b>{sel.engRate}</b> <span className="faint">eng.</span>
        </span>
        <span>
          <b>{sel.avgViews}</b> <span className="faint">avg views</span>
        </span>
        <div className="row" style={{ marginLeft: "auto", gap: 6 }}>
          <button
            className="btn sm"
            title={
              sel.platform === "x"
                ? "Re-read recent posts (billed X read)"
                : viaBd
                  ? "Re-read recent posts (Bright Data, billed; at most once a day)"
                  : "Re-read recent posts (free)"
            }
            disabled={!!busy}
            onClick={refresh}
          >
            <Icon n="refresh" s={13} />
          </button>
          {viaBd && (
            <label
              className="switch"
              title="Refresh this creator through Bright Data once a day (billed)"
              data-testid="bd-daily"
            >
              <input
                type="checkbox"
                checked={Boolean(sel.bdEnabled)}
                disabled={!!busy}
                onChange={(e) => setDaily(e.target.checked)}
              />
              <span className="tr" />
              <span>Daily</span>
            </label>
          )}
          <button
            className={`btn sm ${sel.tracked ? "ok" : ""}`}
            disabled={!!busy}
            onClick={track}
            data-testid="track"
          >
            <Icon n={sel.tracked ? "check" : "plus"} s={13} />
            {sel.tracked ? "Tracking" : "Track"}
          </button>
        </div>
      </div>
      <div style={{ padding: "12px 14px 0" }} className="flbl">
        Recent posts & suggested engagement
      </div>
      {data.recentPosts.map((p) => (
        <div className="ipost" key={p.id}>
          <div className="row" style={{ alignItems: "flex-start", gap: 10 }}>
            {p.mediaUrl && <Thumb url={p.mediaUrl} video={p.isVideo} w={46} h={46} />}
            <div className="grow">
              <div className="clamp3">{p.text}</div>
              <div className="stats" style={{ marginTop: 4 }}>
                <span>
                  <Icon n="eye" />
                  {p.stats[0]}
                </span>
                <span>
                  <Icon n="heart" />
                  {p.stats[1]}
                </span>
                <span>
                  <Icon n="msg" />
                  {p.stats[2]}
                </span>
                {p.ago && <span>{p.ago} ago</span>}
              </div>
            </div>
          </div>
          <RealReply
            key={`${p.id}:${p.suggestions[0]?.id ?? 0}`}
            post={p}
            inf={sel}
            reload={reload}
          />
        </div>
      ))}
      {data.recentPosts.length === 0 && (
        <EmptyState icon="eye" sm title="No recent posts stored">
          {sel.pending
            ? "Bright Data is collecting this creator’s public posts; they appear here within a few minutes."
            : "Refresh to read this creator’s latest posts."}
        </EmptyState>
      )}
      {!app.aiOn && data.recentPosts.length > 0 && (
        <div className="pad">
          <AiOffNote compact>AI replies off · write your own or use your agent (MCP)</AiOffNote>
        </div>
      )}
    </>
  );
}

const BD_TRACK = ["tiktok", "linkedin", "facebook"];
const TRACK_HINT = {
  instagram: "@username to track",
  x: "@username to track",
  tiktok: "@username or profile link",
  linkedin: "profile link or name-id",
  facebook: "Page link or name",
};

/** Bright Data confirm: what one creator refresh costs, plus the platform's terms warning. */
async function confirmBd(app, platform, title, ok) {
  const e = await api(`/brightdata/estimate?platform=${platform}`);
  return app.confirm({
    title,
    body: (
      <>
        Reads this creator’s public profile and recent posts through Bright Data (no logins). Billed
        per record: about ${e.perRunUsd.toFixed(3)} per refresh ({e.records} records max), counted
        against your Bright Data spending cap. Posts arrive in the background within minutes;
        refreshes run at most every {e.refreshHours}h.
        {e.warning && (
          <span style={{ display: "block", marginTop: 8, color: "#fbbf24" }}>{e.warning}</span>
        )}
      </>
    ),
    ok,
  });
}

function TrackForm({ subject, sources, reload }) {
  const app = useApp();
  const [platform, setPlatform] = useState("instagram");
  const [handle, setHandle] = useState("");
  const [busy, run] = useAction();
  const bdOn = BD_TRACK.filter((k) => sources?.find((s) => s.id === k)?.available);
  const add = async () => {
    if (!handle.trim()) return;
    if (
      BD_TRACK.includes(platform) &&
      !(await confirmBd(app, platform, `Track ${handle.trim()} on ${P[platform].name}?`, "Track"))
    )
      return;
    return run(
      "track",
      () =>
        api("/influencers", {
          method: "POST",
          body: {
            platform,
            handle: handle.trim(),
            subject: subject ? String(subject.id) : undefined,
          },
        }),
      (r) =>
        r.run
          ? `Tracking ${r.influencer.handle}; collecting posts…`
          : `Tracking ${r.influencer.handle}`,
    ).then((r) => {
      if (r) {
        setHandle("");
        reload(r.influencer.id);
      }
    });
  };
  return (
    <div className="row" style={{ gap: 6 }}>
      <select
        className="sel"
        value={platform}
        onChange={(e) => setPlatform(e.target.value)}
        data-testid="track-platform"
      >
        <option value="instagram">Instagram</option>
        <option value="x">X</option>
        {bdOn.map((k) => (
          <option key={k} value={k}>
            {P[k].name} (Bright Data)
          </option>
        ))}
      </select>
      <div className="search" style={{ width: 170 }}>
        <Icon n="plus" />
        <input
          placeholder={TRACK_HINT[platform]}
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
          data-testid="track-handle"
        />
      </div>
      <button
        className="btn sm"
        disabled={!handle.trim() || !!busy}
        onClick={add}
        title={
          platform === "x"
            ? "X lookup ≈ $0.06 (billed)"
            : BD_TRACK.includes(platform)
              ? "Bright Data (billed per record)"
              : "Free (Business/Creator accounts)"
        }
      >
        {busy ? "Looking up…" : "Track"}
      </button>
    </div>
  );
}

export function Influencers() {
  const app = useApp();
  const [subjectSel, setSubject] = useState(null);
  const [selId, setSel] = useState(null);
  const [newSubject, setNewSubject] = useState("");
  const [platform, setPlatform] = useState("");
  const [range, setRange] = useState("any");
  const [loc, setLoc] = useState("");
  const [busy, run] = useAction();
  const r = RANGES.find((x) => x[0] === range);
  const qs = new URLSearchParams(
    Object.entries({
      subject: subjectSel,
      platform,
      minFollowers: r[2],
      maxFollowers: r[3],
    }).filter(([, v]) => v != null && v !== ""),
  ).toString();
  const [data, error, reload] = useApi(`/influencers${qs ? `?${qs}` : ""}`);
  if (error) return <Notice kind="bad">{error}</Notice>;
  if (!data) return <div className="faint">Loading…</div>;
  const ex = data.example;
  const subject = subjectSel ?? data.subjects[0]?.name ?? null;
  const list = data.influencers.filter(
    (x) => ex || !loc || (x.location ?? "").toLowerCase().includes(loc.toLowerCase()),
  );
  const sel = list.find((x) => x.id === selId) ?? list[0];
  const search = () =>
    run(
      "search",
      () =>
        api("/influencers/search", {
          method: "POST",
          body: { subject: data.subject ? String(data.subject.id) : undefined },
        }),
      (res) =>
        res.refresh.skipped ??
        (res.refresh.errors.length
          ? `Searched with problems: ${res.refresh.errors[0]}`
          : plural(res.totalMatches, "creator")),
    ).then(() => reload());
  const addSubject = async () => {
    const name = newSubject.trim();
    if (!name) return;
    if (ex) return app.toast("Subjects can’t be changed in Example data mode");
    const r = await run(
      "add",
      () => api("/topics", { method: "POST", body: { name, kind: "influencer" } }),
      `Following “${name}”`,
    );
    if (r) {
      setNewSubject("");
      setSubject(name);
      reload();
    }
  };
  return (
    <>
      <div className="toolbar">
        <span className="faint" style={{ fontWeight: 600, fontSize: 12 }}>
          Subject
        </span>
        {data.subjects.map((t) => (
          <button
            key={t.id}
            className={`chip ${subject === t.name ? "on" : ""}`}
            onClick={() => setSubject(t.name)}
          >
            {t.name}
            {!ex && (
              <span
                className="n"
                title="Remove"
                onClick={(e) => {
                  e.stopPropagation();
                  run(
                    "del",
                    () => api(`/topics/${t.id}`, { method: "DELETE" }),
                    `Removed “${t.name}”`,
                  ).then(() => {
                    if (subjectSel === t.name) setSubject(null);
                    reload();
                  });
                }}
              >
                ✕
              </span>
            )}
          </button>
        ))}
        <div className="search" style={{ width: 190, marginLeft: 4 }}>
          <Icon n={ex ? "search" : "plus"} />
          <input
            placeholder={ex ? "Find a subject…" : "Add a subject…"}
            value={newSubject}
            onChange={(e) => setNewSubject(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addSubject()}
            data-testid="add-subject"
          />
        </div>
        <span className="sep" />
        {ex ? (
          <>
            <button className="btn sm">
              All platforms <Icon n="chev" s={13} />
            </button>
            <button className="btn sm">
              10K–500K followers <Icon n="chev" s={13} />
            </button>
            <button className="btn sm">
              Midwest <Icon n="chev" s={13} />
            </button>
          </>
        ) : (
          <>
            <select
              className="sel"
              value={platform}
              onChange={(e) => setPlatform(e.target.value)}
              data-testid="filter-platform"
            >
              <option value="">All platforms</option>
              <option value="instagram">Instagram</option>
              <option value="x">X</option>
              {BD_TRACK.filter((k) => data.sources.find((s) => s.id === k)?.available).map((k) => (
                <option key={k} value={k}>
                  {P[k].name}
                </option>
              ))}
            </select>
            <select
              className="sel"
              value={range}
              onChange={(e) => setRange(e.target.value)}
              data-testid="filter-followers"
            >
              {RANGES.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
            <div className="search" style={{ width: 140 }}>
              <Icon n="search" />
              <input
                placeholder="Any location"
                value={loc}
                onChange={(e) => setLoc(e.target.value)}
                data-testid="filter-location"
              />
            </div>
          </>
        )}
      </div>
      {!ex && (
        <div className="card pad" style={{ marginBottom: 14 }} data-testid="influencer-sources">
          <div className="row" style={{ alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
            <div className="grow">
              {data.reason && (
                <b style={{ fontSize: 13.5, display: "block", marginBottom: 8 }}>{data.reason}</b>
              )}
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                {data.sources.map((s) => (
                  <span key={s.id} className="chip" title={s.note}>
                    <span
                      className={`pill ${s.built && s.available ? (s.enabled ? "ok" : "warn") : ""}`}
                    >
                      {!s.built
                        ? "not available"
                        : !s.available
                          ? "not set up"
                          : s.enabled
                            ? "on"
                            : "off"}
                    </span>
                    {s.name}
                    {s.cost && <span className="faint">· {s.cost}</span>}
                  </span>
                ))}
              </div>
            </div>
            <div
              style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-end" }}
            >
              <BdSwitch
                topic={data.subject}
                source={data.brightdata}
                busy={busy}
                run={run}
                reload={reload}
                app={app}
              />
              <TrackForm
                subject={data.subject}
                sources={data.sources}
                reload={(id) => {
                  setSel(id);
                  reload();
                }}
              />
              {(data.subject?.xEnabled ||
                (data.subject?.bdEnabled && data.brightdata?.available)) && (
                <button
                  className="btn sm"
                  disabled={!!busy}
                  onClick={search}
                  data-testid="search-now"
                >
                  <Icon n="search" />
                  {busy === "search"
                    ? "Searching…"
                    : data.subject?.xEnabled
                      ? "Search X now"
                      : "Search TikTok now"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      <div className="igrid">
        <div>
          <div className="card" data-testid="influencer-list">
            <div className="card-h">
              <h3 className="ell">Top influencers{subject ? ` · ${subject}` : ""}</h3>
              <span className="faint">
                {list.length} of {data.totalMatches} matches
              </span>
              <div className="r">
                <span className="faint" style={{ fontSize: 11.5 }}>
                  Sorted by relevance
                </span>
              </div>
            </div>
            {list.length > 0 ? (
              <table className="t">
                <thead>
                  <tr>
                    <th>Creator</th>
                    <th>Platform</th>
                    <th className="n">Followers</th>
                    <th className="n">Eng. rate</th>
                    <th>Relevance</th>
                    <th>Active</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((x) => (
                    <tr
                      key={x.id}
                      className={x.id === sel?.id ? "sel" : ""}
                      onClick={() => setSel(x.id)}
                    >
                      <td>
                        <div className="row" style={{ whiteSpace: "nowrap" }}>
                          <Avatar name={x.name} s={30} />
                          <div>
                            <b>{x.name}</b>
                            <div className="faint" style={{ fontSize: 11.5 }}>
                              {x.handle}
                              {x.sourceLabel === "Bright Data" ? " · via Bright Data" : ""}
                              {x.pending && (
                                <span className="pill info" style={{ marginLeft: 6 }}>
                                  collecting…
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div className="row">
                          <PIcon p={x.platform} s={18} />
                          {P[x.platform].name}
                        </div>
                      </td>
                      <td className="n">{x.followers}</td>
                      <td className="n">{x.engRate}</td>
                      <td>
                        <div className="score">
                          <div className="bar">
                            <i style={{ width: `${x.relevance}%` }} />
                          </div>
                          <b>{x.relevance}</b>
                        </div>
                      </td>
                      <td className="faint">{x.lastActive}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <EmptyState
                icon="users"
                title={
                  data.subjects.length ? "No creators found yet" : "Add a subject to find creators"
                }
              >
                {data.subjects.length
                  ? "Track creators by @username above, or turn on X search for this subject to find them automatically (billed). They’re ranked by relevance and engagement."
                  : "Type a subject above, e.g. “specialty coffee” or “Chicago food”."}
              </EmptyState>
            )}
          </div>
          {data.why && (
            <div className="card" style={{ marginTop: 14, padding: 14 }}>
              <div className="row" style={{ marginBottom: 6 }}>
                {ex && <span className="ai-tag">✦ AI</span>}
                <b>{ex ? "Why these creators" : "How they’re ranked"}</b>
              </div>
              <div className="muted" style={{ fontSize: 12.5 }}>
                {data.why}
              </div>
            </div>
          )}
        </div>
        <div className="card" data-testid="influencer-profile">
          {!ex && sel ? (
            <RealProfile key={sel.id} id={sel.id} onChanged={reload} />
          ) : sel ? (
            <>
              <div className="iprof">
                <Avatar name={sel.name} s={48} />
                <div className="grow">
                  <div className="row" style={{ gap: 6 }}>
                    <b style={{ fontSize: 14.5 }}>{sel.name}</b>
                    <PIcon p={sel.platform} s={18} />
                  </div>
                  <div className="faint" style={{ fontSize: 11.5 }}>
                    {sel.handle} · {sel.location}
                  </div>
                  <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>
                    {sel.bio}
                  </div>
                </div>
                <div style={{ textAlign: "center" }}>
                  <div className="gradnum">{sel.relevance}</div>
                  <div className="faint" style={{ fontSize: 10.5 }}>
                    relevance
                  </div>
                </div>
              </div>
              <div
                className="row"
                style={{
                  padding: "10px 14px",
                  borderBottom: "1px solid var(--border)",
                  gap: 18,
                  fontSize: 12,
                }}
              >
                <span>
                  <b>{sel.followers}</b> <span className="faint">followers</span>
                </span>
                <span>
                  <b>{sel.engRate}</b> <span className="faint">eng.</span>
                </span>
                <span>
                  <b>{sel.avgViews}</b> <span className="faint">avg views</span>
                </span>
                <button
                  className="btn sm"
                  style={{ marginLeft: "auto" }}
                  onClick={() => app.toast(`Tracking ${sel.name} (example data)`)}
                >
                  <Icon n="plus" s={13} />
                  Track
                </button>
              </div>
              <div style={{ padding: "12px 14px 0" }} className="flbl">
                Recent posts & suggested engagement
              </div>
              {data.recentPosts.map((p, i) => (
                <div className="ipost" key={i}>
                  <div className="row" style={{ alignItems: "flex-start", gap: 10 }}>
                    <Thumb t={p.thumb} w={46} h={46} />
                    <div className="grow">
                      <div>{p.text}</div>
                      <div className="stats" style={{ marginTop: 4 }}>
                        <span>
                          <Icon n="eye" />
                          {p.stats[0]}
                        </span>
                        <span>
                          <Icon n="heart" />
                          {p.stats[1]}
                        </span>
                        <span>
                          <Icon n="msg" />
                          {p.stats[2]}
                        </span>
                        <span>{p.ago} ago</span>
                      </div>
                    </div>
                  </div>
                  <DemoReply key={`${sel.id}-${i}`} inf={sel} post={p} i={i} />
                </div>
              ))}
            </>
          ) : (
            <EmptyState icon="users" title="Creator profile">
              Select a creator to see their recent posts and suggested replies. Replies you queue go
              to Publishing › Drafts / Pending for approval.
            </EmptyState>
          )}
        </div>
      </div>
    </>
  );
}
