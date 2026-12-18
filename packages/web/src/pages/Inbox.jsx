import { useMemo, useState } from "react";
import { plural } from "../lib/plural.js";
import { EXAMPLE_ACCOUNTS } from "@unified-social/core/example-data";
import { api } from "../api.js";
import { Avatar, Icon, PIcon, Thumb } from "../lib/icons.jsx";
import { P, PK, charCount, platformName } from "../lib/platforms.js";
import { ago, fmtLim } from "../lib/format.js";
import { useApp } from "../state/app.jsx";
import { demoStore, useDemo } from "../state/demo-store.js";
import { useApi } from "../state/useApi.js";
import {
  AiOffNote,
  EmptyState,
  NeedsReconnectBanner,
  Notice,
  Seg,
  useAction,
} from "../ui/common.jsx";
import { agoMinutes, buildRows, childrenByPost, postIdOf } from "../lib/inbox-threads.js";
import { MentionTextArea, liveMentions } from "../ui/mentions.jsx";

const TONES = ["Friendly", "Professional", "Playful", "Empathetic"];
const TYPE_LABEL = { post: "Post", comment: "Comment", reply: "Reply", mention: "Mention" };
const VIEWS = [
  ["all", "All"],
  ["post", "Posts"],
  ["needs_reply", "Needs reply"],
  ["mention", "Mentions"],
];
const DEMO_NOW = Date.UTC(2026, 9, 23, 15, 0, 0);
const PRIO_COLOR = { Urgent: "#f87171", High: "#f59e0b" };

/** API inbox item -> the shape the inbox view renders. */
export function normalizeItem(i) {
  const pending = i.drafts?.find((d) => d.status === "draft" || d.status === "failed") ?? null;
  const sent = i.drafts?.find((d) => d.status === "sent") ?? null;
  const k = (ext) => (ext ? `${i.account_id}:${ext}` : null);
  const isPost = i.type === "post";
  const own = Boolean(i.is_own);
  return {
    id: i.id,
    platform: i.platform,
    type: i.type,
    isOwn: own,
    author: i.author ?? (own ? (i.account_name ?? i.account_handle) : "Unknown"),
    handle: i.author ? (i.platform === "x" ? `@${i.author}` : i.author) : "",
    ago: ago(i.received_at),
    ts: i.received_at ? Date.parse(i.received_at) : 0,
    sentiment: i.sentiment ?? null,
    intent: i.intent ?? null,
    priority: i.priority ?? null,
    unread: i.status === "open" && !own,
    status: i.status,
    on: isPost
      ? (i.text ?? "").slice(0, 90)
      : (i.post_text?.slice(0, 90) ??
        (i.type === "mention"
          ? `Mentioned ${i.account_handle ?? i.account_name}`
          : `Post on ${i.account_handle ?? i.account_name}`)),
    hasPostContext: Boolean(i.post_text),
    text: i.text ?? "",
    permalink: i.permalink,
    mediaUrl: i.media_url ?? null,
    accountId: i.account_id,
    account: i.account_handle ?? i.account_name,
    prior: i.prior_interactions ?? 0,
    key: k(i.external_id),
    postKey: k(i.post_external_id ?? (isPost ? i.external_id : null)),
    parentKey: k(i.external_parent_id),
    commentCount: i.comment_count ?? null,
    likes: i.like_count ?? null,
    needsReply: Boolean(i.needs_reply),
    unanswered: Boolean(i.needs_reply),
    draft: pending,
    sentReply: sent,
  };
}

/** Example thread -> the same view shape (keys are the example ids). */
function demoItem(t, sent, ownReplied) {
  const acct = EXAMPLE_ACCOUNTS.find((a) => a.platform === t.platform);
  const needs = !t.isOwn && !sent[t.id] && !ownReplied.has(t.id);
  return {
    ...t,
    isOwn: Boolean(t.isOwn),
    ts: DEMO_NOW - agoMinutes(t.ago) * 60_000,
    key: t.id,
    postKey: t.type === "post" ? t.id : (t.postId ?? null),
    parentKey: t.parentId ?? t.postId ?? null,
    accountId: acct?.id ?? t.platform,
    account: acct?.handle ?? t.platform,
    needsReply: needs,
    unanswered: needs,
  };
}

function Toolbar({ items, f, setF, total }) {
  const cnt = (k) => items.filter((x) => x.platform === k).length;
  const accounts = [
    ...new Map(
      items
        .filter((x) => f.p === "all" || x.platform === f.p)
        .map((x) => [
          String(x.accountId),
          { id: String(x.accountId), label: x.account, p: x.platform },
        ]),
    ).values(),
  ];
  const present = PK.filter((k) => cnt(k) > 0 || ["x", "facebook", "instagram"].includes(k));
  return (
    <div className="toolbar">
      <button
        className={`chip ${f.p === "all" ? "on" : ""}`}
        onClick={() => setF({ ...f, p: "all", a: "all" })}
      >
        All platforms <span className="n">{total}</span>
      </button>
      {present.map((k) => (
        <button
          key={k}
          className={`chip ${f.p === k ? "on" : ""}`}
          onClick={() => setF({ ...f, p: k, a: "all" })}
          data-testid={`chip-${k}`}
        >
          <PIcon p={k} s={15} />
          {P[k].name}
          <span className="n">{cnt(k)}</span>
        </button>
      ))}
      {accounts.length > 1 && (
        <select
          className="sel"
          value={f.a}
          onChange={(e) => setF({ ...f, a: e.target.value })}
          data-testid="account-filter"
          aria-label="Account"
        >
          <option value="all">All accounts</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {f.p === "all" ? `${P[a.p]?.name ?? a.p} · ` : ""}
              {a.label}
            </option>
          ))}
        </select>
      )}
      <span className="sep" />
      <Seg
        value={f.s}
        onChange={(s) => setF({ ...f, s })}
        options={[
          ["all", "All"],
          ["positive", "Positive"],
          ["neutral", "Neutral"],
          ["negative", "Negative"],
        ]}
      />
      <button
        className={`btn sm ${f.unanswered ? "pri" : ""}`}
        style={{ marginLeft: "auto" }}
        onClick={() => setF({ ...f, unanswered: !f.unanswered })}
        data-testid="unanswered"
      >
        <Icon n="filter" />
        Unanswered
      </button>
    </div>
  );
}

function ThreadList({ rows, counts, sel, setSel, f, setF, toggle, empty, replied }) {
  return (
    <div className="card tlist" data-testid="thread-list">
      <div className="card-h">
        <h3>Conversations</h3>
        <span className="faint">{counts.all}</span>
        <div className="r">
          <Seg
            small
            value={f.t}
            onChange={(t) => setF({ ...f, t })}
            options={VIEWS.map(([k, label]) => [
              k,
              <span key={k} data-testid={`view-${k}`}>
                {label}
                {k === "needs_reply" && counts.needs > 0 ? (
                  <span className="seg-n">{counts.needs}</span>
                ) : null}
              </span>,
            ])}
          />
        </div>
      </div>
      {rows.map((r) =>
        r.item.type === "post" && r.depth === 0 ? (
          <PostRow key={r.item.id} r={r} sel={sel} setSel={setSel} toggle={toggle} />
        ) : (
          <ItemRow
            key={r.item.id}
            x={r.item}
            depth={r.depth}
            sel={sel}
            setSel={setSel}
            replied={replied}
          />
        ),
      )}
      {rows.length === 0 && empty}
    </div>
  );
}

function PostRow({ r, sel, setSel, toggle }) {
  const x = r.item;
  return (
    <div
      className={`titem post ${x.id === sel ? "on" : ""}`}
      onClick={() => setSel(x.id)}
      data-testid="post-row"
    >
      <div className="av">
        {x.thumb || x.mediaUrl ? (
          <Thumb t={x.thumb} url={x.mediaUrl} w={36} h={36} fs={17} className="thumb sq" />
        ) : (
          <Avatar name={x.author} s={36} />
        )}
        <PIcon p={x.platform} s={17} />
      </div>
      <div className="grow">
        <div className="row" style={{ gap: 5, paddingRight: 14 }}>
          <b className="ell">{x.isOwn ? "Your post" : x.author}</b>
          <span className="meta" style={{ whiteSpace: "nowrap" }}>
            · {x.isOwn ? x.account : "Post on your Page"} · {x.ago}
          </span>
        </div>
        <div className="clamp2" style={{ color: "var(--muted)", marginTop: 2 }}>
          {x.text}
        </div>
        <div className="row" style={{ marginTop: 7, gap: 6 }}>
          {r.count > 0 ? (
            <button
              className={`cnt ${r.expanded ? "open" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                toggle(x.id);
              }}
              aria-expanded={r.expanded}
              data-testid="post-toggle"
              title={r.expanded ? "Collapse comments" : "Show comments"}
            >
              <Icon n="msg" s={12} />
              {plural(r.count, "comment")}
              <Icon n="chev" s={12} className="i chev" />
            </button>
          ) : (
            <span className="cnt none">
              <Icon n="msg" s={12} />
              {x.commentCount ? plural(x.commentCount, "comment") : "No comments yet"}
            </span>
          )}
          {r.needs > 0 && (
            <span className="sent negative" data-testid="post-needs">
              {r.needs} need{r.needs === 1 ? "s" : ""} reply
            </span>
          )}
          {!x.isOwn && x.needsReply && <span className="sent negative">Needs reply</span>}
          {!x.isOwn && (x.draft || x.ai) && !x.sentReply && (
            <span className="ai-tag">✦ Reply ready</span>
          )}
        </div>
      </div>
      {!x.isOwn && x.needsReply && <span className="unread" />}
    </div>
  );
}

function ItemRow({ x, depth, sel, setSel, replied }) {
  const child = depth > 0;
  return (
    <div
      className={`titem ${child ? `child d${depth}` : ""} ${x.id === sel ? "on" : ""}`}
      onClick={() => setSel(x.id)}
      data-testid={child ? "thread-child" : "thread-item"}
    >
      <div className="av">
        <Avatar name={x.author} s={child ? 28 : 36} color={x.isOwn ? "#6b3f1d" : undefined} />
        {!child && <PIcon p={x.platform} s={17} />}
      </div>
      <div className="grow">
        <div className="row" style={{ gap: 5, paddingRight: 14 }}>
          <b className="ell">{x.isOwn ? `${x.author} (you)` : x.author}</b>
          <span className="meta" style={{ whiteSpace: "nowrap" }}>
            · {TYPE_LABEL[x.type] ?? x.type} · {x.ago}
          </span>
        </div>
        {!child && (
          <div className="meta ell" style={{ margin: "1px 0 3px" }}>
            on {x.on}
          </div>
        )}
        <div className="clamp2" style={{ color: "var(--muted)" }}>
          {x.text}
        </div>
        {!x.isOwn && (
          <div className="row" style={{ marginTop: child ? 5 : 7, gap: 6 }}>
            {x.sentiment && <span className={`sent ${x.sentiment}`}>{x.sentiment}</span>}
            {replied(x) ? (
              <span className="sent positive">✓ Replied</span>
            ) : x.draft || x.ai ? (
              <span className="ai-tag">✦ Reply ready</span>
            ) : null}
            {x.priority === "Urgent" && <span className="sent negative">Urgent</span>}
          </div>
        )}
      </div>
      {x.needsReply && x.unread !== false && !replied(x) && <span className="unread" />}
    </div>
  );
}

function Insights({ t, onAnalyze, canAnalyze }) {
  return (
    <div className="insights" data-testid="insights">
      {t.intent ? (
        <span className="chip">
          <span className="spark">
            <Icon n="sparkles" />
          </span>
          Intent: {t.intent}
        </span>
      ) : null}
      <span className="chip">
        Sentiment:{" "}
        {t.sentiment ? (
          <span className={`sent ${t.sentiment}`}>{t.sentiment}</span>
        ) : (
          <span className="faint">not analyzed</span>
        )}
      </span>
      <span className="chip">
        Priority:{" "}
        {t.priority ? (
          <b style={{ color: PRIO_COLOR[t.priority] ?? "var(--text)" }}>{t.priority}</b>
        ) : (
          <span className="faint">—</span>
        )}
      </span>
      {t.context && <span className="chip">{t.context}</span>}
      {!t.context && t.prior > 0 && <span className="chip">{t.prior} prior interactions</span>}
      {canAnalyze && !t.sentiment && (
        <button className="chip" onClick={onAnalyze} data-testid="analyze">
          <span className="spark">
            <Icon n="sparkles" />
          </span>
          Analyze with AI
        </button>
      )}
    </div>
  );
}

function ThreadHead({ t, onDone, demo }) {
  return (
    <div className="card-h">
      <Avatar name={t.author} s={34} />
      <div style={{ minWidth: 0 }}>
        <div className="row" style={{ gap: 6 }}>
          <h3>{t.author}</h3>
          <PIcon p={t.platform} s={16} />
        </div>
        <div className="faint ell" style={{ fontSize: 11.5 }}>
          {t.handle} ·{" "}
          {t.type === "post" && t.isOwn
            ? `your ${platformName(t.platform)} post`
            : t.type === "post"
              ? `post on your ${platformName(t.platform)} Page`
              : `${platformName(t.platform)} ${(TYPE_LABEL[t.type] ?? t.type).toLowerCase()}`}
        </div>
      </div>
      <div className="r">
        {t.permalink || demo ? (
          <a
            className="btn sm"
            href={t.permalink ?? "#/inbox"}
            target={t.permalink ? "_blank" : undefined}
            rel="noreferrer"
          >
            <Icon n="link" />
            Open on {platformName(t.platform)}
          </a>
        ) : (
          <button
            className="btn sm"
            disabled
            title="The platform did not return a link for this item"
          >
            <Icon n="link" />
            Open on {platformName(t.platform)}
          </button>
        )}
        {!t.isOwn && (
          <>
            <button
              className="btn sm"
              disabled={!demo}
              title={demo ? undefined : "Team assignment arrives in a later phase"}
            >
              Assign
            </button>
            <button className="btn sm" onClick={onDone} data-testid="mark-done">
              <Icon n="check" />
              Mark done
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function OrigBox({ t, label, title, meta, onOpen }) {
  return (
    <div className={`orig ${onOpen ? "link" : ""}`} onClick={onOpen} data-testid="orig">
      {t.thumb || t.mediaUrl ? (
        <Thumb t={t.thumb} url={t.mediaUrl} w={54} h={54} />
      ) : (
        <Thumb platform={t.platform} w={54} h={54} />
      )}
      <div style={{ minWidth: 0 }}>
        <div className="olabel faint">{label}</div>
        <b>{title}</b>
        <div className="faint" style={{ fontSize: 11.5, marginTop: 2 }}>
          {meta}
        </div>
      </div>
      {onOpen && (
        <span
          className="faint"
          style={{ marginLeft: "auto", fontSize: 11.5, whiteSpace: "nowrap" }}
        >
          View thread <Icon n="arrowr" s={12} />
        </span>
      )}
    </div>
  );
}

function Msg({ m, brand, onClick, depth = 0, focus }) {
  return (
    <div
      className={`msg ${m.isOwn ? "me" : ""} ${depth > 1 ? "nested" : ""} ${focus ? "focus" : ""} ${onClick ? "link" : ""}`}
      onClick={onClick}
      data-testid="thread-msg"
    >
      <Avatar
        name={m.isOwn ? brand : m.author}
        s={depth > 1 ? 26 : 30}
        color={m.isOwn ? "#6b3f1d" : undefined}
      />
      <div>
        {!m.isOwn && depth > 0 && (
          <div className="faint" style={{ fontSize: 11, marginBottom: 3 }}>
            <b style={{ color: "var(--text)" }}>{m.author}</b>
            {m.needsReply ? (
              <span className="sent negative" style={{ marginLeft: 6 }}>
                needs reply
              </span>
            ) : null}
          </div>
        )}
        <div className="bub">{m.text}</div>
        <div
          className="faint"
          style={{ fontSize: 11, marginTop: 3, textAlign: m.isOwn ? "right" : undefined }}
        >
          {m.ago} ago
          {m.isOwn ? ` · ${m.sentBy ? `sent by ${m.sentBy}` : "you"}` : ""}
          {m.likes ? ` · ♥ ${m.likes}` : ""}
        </div>
      </div>
    </div>
  );
}

function ThreadBody({ t, post, replies = [], onOpenPost, ownerName, brand, children }) {
  const p = post ?? t;
  return (
    <div className="tbody">
      <OrigBox
        t={{ ...t, thumb: post?.thumb ?? t.thumb, mediaUrl: post?.mediaUrl ?? t.mediaUrl }}
        label={t.type === "mention" ? "Where you were mentioned" : "Your post"}
        title={post?.text ? post.text.slice(0, 90) : t.on}
        meta={
          t.origMeta ??
          (t.type === "mention"
            ? "Public mention"
            : `Posted by ${t.account}${p.commentCount ? ` · ${plural(p.commentCount, "comment")}` : ""}`)
        }
        onOpen={post && onOpenPost ? () => onOpenPost(post.id) : undefined}
      />
      <Msg m={{ ...t, isOwn: false }} brand={brand} />
      {replies.map((r) => (
        <Msg key={r.item.id} m={r.item} brand={brand} depth={2} />
      ))}
      {t.sentText && (
        <Msg
          m={{
            isOwn: true,
            text: t.sentText,
            ago: t.sentWhen?.replace(/ ago$/, "") ?? "now",
            sentBy: ownerName || "you",
          }}
          brand={brand}
        />
      )}
      {children}
    </div>
  );
}

/** A post with its comments and replies, oldest first. */
function PostThread({ t, rows, brand, onSelect, children }) {
  const needs = rows.filter((r) => r.item.needsReply).length;
  const meta = [
    t.isOwn ? `Posted by ${t.account}` : `Posted on your Page by ${t.author}`,
    t.likes ? plural(t.likes, "like") : null,
    plural(t.commentCount ?? rows.length, "comment"),
    needs ? `${needs} need${needs === 1 ? "s" : ""} reply` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="tbody" data-testid="post-thread">
      <OrigBox t={t} label={t.isOwn ? "Your post" : "Visitor post"} title={t.text} meta={meta} />
      {!t.isOwn && <Msg m={t} brand={brand} />}
      {rows.length === 0 ? (
        <div className="faint" style={{ fontSize: 12 }}>
          No comments synced for this post yet.
        </div>
      ) : (
        <div className="tree" data-testid="comment-tree">
          {rows.map((r) => (
            <Msg
              key={r.item.id}
              m={r.item}
              brand={brand}
              depth={r.depth}
              onClick={r.item.isOwn ? undefined : () => onSelect(r.item.id)}
            />
          ))}
        </div>
      )}
      {rows.length < (t.commentCount ?? 0) && (
        <div className="faint" style={{ fontSize: 11.5 }}>
          Showing the {plural(rows.length, "comment")} synced so far.{" "}
          {t.permalink && (
            <a href={t.permalink} target="_blank" rel="noreferrer">
              See all on {platformName(t.platform)}
            </a>
          )}
        </div>
      )}
      {children}
    </div>
  );
}

function ReplyBox({
  t,
  ai,
  tone,
  setTone,
  text,
  setText,
  onSend,
  onRegenerate,
  busy,
  limit,
  draftBy,
  mentions = [],
  setMentions,
  mentionAccountId,
  mentionsOn = false,
}) {
  const app = useApp();
  const n = charCount(text);
  return (
    <div className={`aibox ${ai ? "" : "plain"}`} data-testid="reply-box">
      <div className="in">
        <div className="row">
          {ai && <span className="ai-tag">✦ AI</span>}
          <b>{ai ? "Suggested reply" : "Reply"}</b>
          <span className="faint" style={{ fontSize: 11.5 }}>
            {ai
              ? `in your brand voice · fits ${platformName(t.platform)} norms`
              : draftBy
                ? `drafted by ${draftBy}`
                : `reply on ${platformName(t.platform)}`}
          </span>
          {ai && (
            <div className="row" style={{ marginLeft: "auto" }}>
              <span className="faint" style={{ fontSize: 11.5 }}>
                Tone
              </span>
              <select
                className="sel"
                value={tone}
                onChange={(e) => setTone(e.target.value)}
                data-testid="tone"
              >
                {TONES.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            </div>
          )}
        </div>
        <MentionTextArea
          id="reply"
          value={text}
          onChange={(v) => setText(v)}
          enabled={mentionsOn}
          accountId={mentionAccountId}
          mentions={mentions}
          onMentions={setMentions}
          placeholder={ai ? "Click Regenerate to draft a reply…" : "Write a reply…"}
        />
        <div className="row">
          <button
            className="btn pri"
            disabled={!text.trim() || !!busy || (limit && n > limit) || !app.can("replies.send")}
            title={
              app.can("replies.send")
                ? undefined
                : `Your role (${app.roleLabel}) can't send replies`
            }
            onClick={onSend}
            data-testid="approve-send"
          >
            <Icon n="check" />
            {busy === "send" ? "Sending…" : "Approve & send"}
          </button>
          <button className="btn" onClick={() => document.getElementById("reply")?.focus()}>
            <Icon n="edit" />
            Edit
          </button>
          {ai && (
            <button
              className="btn"
              disabled={!!busy}
              onClick={onRegenerate}
              data-testid="regenerate"
            >
              <Icon n="refresh" />
              {busy === "regen" ? "Writing…" : "Regenerate"}
            </button>
          )}
          <span
            className={limit && n > limit ? "down" : "faint"}
            style={{ marginLeft: "auto", fontSize: 11.5 }}
          >
            {limit ? `${n} / ${fmtLim(limit)} chars` : `${n} chars`}
          </span>
        </div>
        {!ai && (
          <div style={{ marginTop: 10 }}>
            <AiOffNote>AI reply suggestions are off.</AiOffNote>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Filters + grouping shared by both modes. Platform and account narrow everything; sentiment and
 * Unanswered narrow comments/replies/mentions (a post stays when one of its comments matches).
 */
function useInboxView(all, initialSel) {
  const [f, setF] = useState({ p: "all", s: "all", t: "all", a: "all", unanswered: false });
  const [selState, setSelState] = useState(initialSel ?? null);
  const [expanded, setExpanded] = useState(() => {
    const it = all.find((x) => x.id === initialSel);
    const pid = postIdOf(all, it);
    return new Set(pid != null && it?.type !== "post" ? [pid] : []);
  });
  const scoped = all.filter(
    (x) =>
      x.status !== "archived" &&
      (f.p === "all" || x.platform === f.p) &&
      (f.a === "all" || String(x.accountId) === f.a),
  );
  const narrowing = f.s !== "all" || f.unanswered;
  const leaf = (x) => (f.s === "all" || x.sentiment === f.s) && (!f.unanswered || x.needsReply);
  const leaves = scoped.filter((x) => x.type !== "post" && leaf(x));
  const filtered = scoped.filter((x) =>
    x.type !== "post" ? leaf(x) : !narrowing || leaf(x) || leaves.some((c) => c.postKey === x.key),
  );
  const rows = buildRows(filtered, { view: f.t, expanded });
  const counts = { all: scoped.length, needs: scoped.filter((x) => x.needsReply).length };
  const sel =
    rows.find((r) => r.item.id === selState)?.item.id ??
    (all.some((x) => x.id === selState) ? selState : rows[0]?.item.id);
  const toggle = (id) =>
    setExpanded((e) => {
      const n = new Set(e);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const setSel = (id) => {
    setSelState(id);
    const it = all.find((x) => x.id === id);
    const pid = postIdOf(all, it);
    if (pid != null && it?.type !== "post") setExpanded((e) => new Set(e).add(pid));
  };
  return { f, setF, rows, counts, sel, setSel, toggle };
}

/** What the right pane needs about an item's thread. */
function threadContext(all, t) {
  if (!t) return {};
  const kids = childrenByPost(all);
  if (t.type === "post") return { rows: kids.get(t.key) ?? [] };
  const post = all.find((p) => p.type === "post" && p.key === t.postKey) ?? null;
  const rows = post ? (kids.get(post.key) ?? []) : [];
  const replies = rows.filter((r) => r.item.parentKey === t.key);
  return { post, replies };
}

/* ------------------------------ Example data ------------------------------ */
function DemoInbox({ selId }) {
  const app = useApp();
  const d = useDemo();
  const all = useMemo(() => {
    const ownReplied = new Set(
      d.threads.filter((t) => t.isOwn && t.parentId).map((t) => t.parentId),
    );
    return d.threads.map((t) => demoItem(t, d.sent, ownReplied));
  }, [d.threads, d.sent]);
  const v = useInboxView(all, selId ?? "t1");
  const t = all.find((x) => x.id === v.sel) ?? all[0];
  const [tone, setTone] = useState("Friendly");
  const [edits, setEdits] = useState({});
  const text = t.ai ? (edits[`${t.id}:${tone}`] ?? t.ai[tone]) : "";
  const ctx = threadContext(all, t);
  const view = {
    ...t,
    origMeta:
      t.type === "mention"
        ? "Public mention · 1 of 3 mentions from this user"
        : "Posted by Northwind Coffee Co. · 1,284 engagements · 96 comments",
    context: "Follower since 2023 · 6 prior interactions",
    likes: t.type === "post" ? t.likes : 14,
    sentText: d.sent[t.id],
  };
  const lim = t.platform === "x" ? 280 : P[t.platform].limit;
  const canReply = !t.isOwn && !d.sent[t.id] && t.ai;
  return (
    <div className="fill">
      <Toolbar items={all} f={v.f} setF={v.setF} total={all.length} />
      <div className="inbox">
        <ThreadList
          rows={v.rows}
          counts={v.counts}
          sel={v.sel}
          setSel={v.setSel}
          f={v.f}
          setF={v.setF}
          toggle={v.toggle}
          replied={(x) => Boolean(d.sent[x.id])}
          empty={
            <div style={{ padding: 30, textAlign: "center" }} className="faint">
              No conversations match these filters
            </div>
          }
        />
        <div className="card thread" data-testid="thread">
          <ThreadHead t={view} demo onDone={() => app.toast("Marked done (example data)")} />
          {t.type === "post" ? (
            <PostThread t={view} rows={ctx.rows} brand="Northwind Coffee" onSelect={v.setSel}>
              {!t.isOwn && <Insights t={view} />}
            </PostThread>
          ) : (
            <ThreadBody
              t={view}
              post={ctx.post}
              replies={ctx.replies}
              onOpenPost={v.setSel}
              ownerName="Alex"
              brand="Northwind Coffee"
            >
              {!t.isOwn && <Insights t={view} />}
            </ThreadBody>
          )}
          {canReply && (
            <ReplyBox
              t={t}
              ai
              tone={tone}
              setTone={setTone}
              text={text}
              setText={(val) => setEdits({ ...edits, [`${t.id}:${tone}`]: val })}
              limit={lim}
              onSend={() => {
                demoStore.set((s) => ({ sent: { ...s.sent, [t.id]: text } }));
                app.toast(
                  `Reply approved & sent to ${platformName(t.platform)} (example data, nothing was sent)`,
                );
              }}
              onRegenerate={() => {
                const next = TONES[(TONES.indexOf(tone) + 1) % TONES.length];
                setTone(next);
                app.toast(`Regenerated with a ${next.toLowerCase()} tone`);
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------- Real data ------------------------------- */
function RealInbox({ selId }) {
  // Everything (own posts included) so threads read in full; filters run in the browser.
  const [raw, error, reload] = useApi("/inbox?status=all&limit=500");
  const all = useMemo(() => (raw ?? []).map(normalizeItem), [raw]);
  return raw && !error ? (
    <RealInboxView all={all} selId={selId} reload={reload} />
  ) : error ? (
    <Notice kind="bad">{error}</Notice>
  ) : (
    <div className="faint">Loading…</div>
  );
}

function RealInboxView({ all, selId, reload }) {
  const app = useApp();
  const v = useInboxView(all, selId ? Number(selId) : null);
  const { f } = v;
  const t = all.find((x) => x.id === v.sel);
  const [tone, setTone] = useState("Friendly");
  const [texts, setTexts] = useState({});
  /** LinkedIn Page mentions per inbox item, edited in the reply box. */
  const [mentionMap, setMentionMap] = useState({});
  const [busy, run] = useAction();
  const text = t ? (texts[t.id] ?? t.draft?.text ?? "") : "";
  const refreshAll = async () => {
    await reload();
    app.refresh();
  };

  if (app.liveAccounts.length === 0)
    return (
      <div className="card" data-testid="inbox-empty">
        <EmptyState
          icon="inbox"
          title="Connect an account to fill your inbox"
          actions={
            <a className="btn pri" href="#/setup">
              <Icon n="plug" />
              Connect an account
            </a>
          }
        >
          Your posts and their comments, replies and mentions from your Facebook Pages, Instagram
          and X accounts land here. Nothing is posted without your approval.
        </EmptyState>
      </div>
    );

  const sync = () =>
    run(
      "sync",
      () => api("/sync", { method: "POST", body: { kind: "inbox" } }),
      (r) => `Synced: ${r.results.reduce((n, x) => n + (x.added ?? 0), 0)} new`,
    ).then(refreshAll);

  const listEmpty =
    all.length === 0 ? (
      <EmptyState
        icon="inbox"
        title={f.unanswered ? "No open conversations" : "No conversations yet"}
        sm
        actions={
          <button className="btn sm" onClick={sync} disabled={!!busy}>
            <Icon n="refresh" />
            {busy === "sync" ? "Syncing…" : "Sync now"}
          </button>
        }
      >
        Posts, comments and mentions sync automatically every{" "}
        {app.settings?.sync?.inboxMinutes ?? 15} min (X every{" "}
        {app.settings?.sync?.xInboxMinutes ?? 60} min; X reads count toward your spending cap.
        LinkedIn Pages every {app.settings?.sync?.linkedinInboxMinutes ?? 180} min to stay under
        LinkedIn's daily call limits; LinkedIn profiles have no Inbox because LinkedIn doesn't let
        apps read a member's comments).
      </EmptyState>
    ) : (
      <div style={{ padding: 30, textAlign: "center" }} className="faint">
        No conversations match these filters
      </div>
    );

  const send = async () => {
    const r = await run(
      "send",
      async () => {
        let d = t.draft;
        const mentions =
          t.platform === "linkedin"
            ? liveMentions(text, mentionMap[t.id] ?? d?.mentions ?? []).map(
                ({ text, urn, name, start }) => ({ text, urn, name, start }),
              )
            : undefined;
        const sameMentions =
          JSON.stringify(mentions ?? []) ===
          JSON.stringify(
            (d?.mentions ?? []).map(({ text, urn, name, start }) => ({ text, urn, name, start })),
          );
        if (d && (d.text !== text || !sameMentions))
          d = await api(`/reply-drafts/${d.id}`, {
            method: "PATCH",
            body: { text, ...(mentions ? { mentions } : {}) },
          });
        if (!d)
          d = await api(`/inbox/${t.id}/reply-drafts`, {
            method: "POST",
            body: {
              text,
              tone: app.aiOn ? tone : undefined,
              ...(mentions?.length ? { mentions } : {}),
            },
          });
        return api(`/reply-drafts/${d.id}/approve-send`, { method: "POST" });
      },
      `Reply approved & sent to ${platformName(t.platform)}`,
    );
    if (r) setTexts({ ...texts, [t.id]: undefined });
    refreshAll();
  };
  const regenerate = async () => {
    const d = await run("regen", () =>
      api("/ai/reply-suggestion", { method: "POST", body: { inboxItemId: t.id, tone } }),
    );
    if (d) {
      setTexts({ ...texts, [t.id]: d.text });
      reload();
    }
  };
  const view = t && {
    ...t,
    sentText: t.sentReply?.text,
    sentWhen: t.sentReply ? ago(t.sentReply.created_at) + " ago" : null,
  };
  const ctx = threadContext(all, t);
  const brand = app.settings?.workspaceName || t?.account;
  const insights = t && (
    <Insights
      t={view}
      canAnalyze={app.aiOn}
      onAnalyze={() =>
        run(
          "analyze",
          () => api("/ai/classify-inbox", { method: "POST", body: { ids: [t.id] } }),
          "Analyzed",
        ).then(reload)
      }
    />
  );
  const ttNeedsAccess = (app.liveAccounts ?? []).some(
    (a) => a.platform === "tiktok" && a.status === "connected" && !a.tiktokBusinessApi,
  );
  return (
    <div className="fill">
      <Toolbar items={all} f={f} setF={v.setF} total={all.length} />
      <NeedsReconnectBanner accounts={app.liveAccounts} />
      {ttNeedsAccess && (
        <div className="notice warn" data-testid="tt-needs-access" style={{ margin: "10px 0 0" }}>
          TikTok comments and official insights need the TikTok Accounts API (TikTok API for
          Business). Apply at business-api.tiktok.com, then connect the app under Setup → TikTok
          Accounts API. Public videos still appear here and in Analytics.
        </div>
      )}
      <div className="inbox">
        <ThreadList
          rows={v.rows}
          counts={v.counts}
          sel={v.sel}
          setSel={v.setSel}
          f={f}
          setF={v.setF}
          toggle={v.toggle}
          replied={(x) => Boolean(x.sentReply)}
          empty={listEmpty}
        />
        <div className="card thread" data-testid="thread">
          {!t ? (
            <EmptyState icon="msg" title="Select a conversation">
              Pick a post, comment, reply or mention on the left to see its thread and reply.
            </EmptyState>
          ) : (
            <>
              <ThreadHead
                t={view}
                onDone={() =>
                  run(
                    "done",
                    () =>
                      api(`/inbox/${t.id}/status`, { method: "POST", body: { status: "done" } }),
                    "Marked done",
                  ).then(refreshAll)
                }
              />
              {t.type === "post" ? (
                <PostThread t={view} rows={ctx.rows} brand={brand} onSelect={v.setSel}>
                  {!t.isOwn && insights}
                </PostThread>
              ) : (
                <ThreadBody
                  t={view}
                  post={ctx.post}
                  replies={ctx.replies}
                  onOpenPost={v.setSel}
                  ownerName={app.settings?.ownerName}
                  brand={brand}
                >
                  {!t.isOwn && insights}
                </ThreadBody>
              )}
              {["comment", "reply"].includes(t.type) &&
                t.platform === "youtube" &&
                app.can("replies.send") &&
                t.status !== "rejected" && (
                  <div className="inbox-mod" data-testid="yt-moderate">
                    {t.status !== "held" && (
                      <button
                        className="btn sm"
                        data-testid="yt-mod-hold"
                        disabled={!!busy}
                        onClick={() =>
                          run(
                            "mod",
                            () =>
                              api(`/inbox/${t.id}/moderate`, {
                                method: "POST",
                                body: { action: "hold" },
                              }),
                            "Held for review on YouTube",
                          ).then(refreshAll)
                        }
                      >
                        Hold
                      </button>
                    )}
                    {t.status === "held" && (
                      <button
                        className="btn sm"
                        data-testid="yt-mod-approve"
                        disabled={!!busy}
                        onClick={() =>
                          run(
                            "mod",
                            () =>
                              api(`/inbox/${t.id}/moderate`, {
                                method: "POST",
                                body: { action: "approve" },
                              }),
                            "Approved on YouTube",
                          ).then(refreshAll)
                        }
                      >
                        Approve
                      </button>
                    )}
                    <button
                      className="btn sm"
                      data-testid="yt-mod-reject"
                      disabled={!!busy}
                      onClick={() =>
                        run(
                          "mod",
                          () =>
                            api(`/inbox/${t.id}/moderate`, {
                              method: "POST",
                              body: { action: "reject" },
                            }),
                          "Rejected on YouTube",
                        ).then(refreshAll)
                      }
                    >
                      Reject
                    </button>
                  </div>
                )}
              {!t.isOwn && !t.sentReply && t.status === "open" && (
                <ReplyBox
                  t={t}
                  ai={app.aiOn}
                  tone={tone}
                  setTone={setTone}
                  text={text}
                  setText={(v) => setTexts({ ...texts, [t.id]: v })}
                  busy={busy}
                  limit={t.platform === "x" ? 280 : null}
                  draftBy={t.draft?.created_by}
                  mentionsOn={t.platform === "linkedin"}
                  mentionAccountId={t.accountId}
                  mentions={mentionMap[t.id] ?? t.draft?.mentions ?? []}
                  setMentions={(li) => setMentionMap({ ...mentionMap, [t.id]: li })}
                  onSend={send}
                  onRegenerate={regenerate}
                />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function Inbox({ selId }) {
  const { demo } = useApp();
  return demo ? <DemoInbox selId={selId} key="demo" /> : <RealInbox selId={selId} key="real" />;
}
