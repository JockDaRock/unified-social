import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";

/**
 * LinkedIn Page mentions in the editor.
 *
 * Typing "@" in a LinkedIn text opens a picker: paste a LinkedIn Page URL (or vanity name) to
 * look the Page up, or pick one of the Pages mentioned recently in this workspace. Picking one
 * inserts "@<Exact Page name>" and records the mention { text, urn, name } next to the text.
 * Unified Social formats it for LinkedIn when the post is published.
 */

/** Mentions whose text still sits at the saved position (or, without one, still occurs). */
export function liveMentions(text, mentions) {
  const s = String(text ?? "");
  return (mentions ?? []).filter((m) =>
    Number.isInteger(m.start)
      ? s.slice(m.start, m.start + m.text.length) === m.text
      : s.includes(m.text),
  );
}

/** The "@query" the caret is in, if any: { start, query } with start at the "@". */
export function mentionQueryAt(text, caret) {
  const s = String(text ?? "");
  let i = caret - 1;
  while (i >= 0 && !/\s/.test(s[i]) && s[i] !== "@") i--;
  if (i < 0 || s[i] !== "@") return null;
  if (i > 0 && /[\p{L}\p{N}_@]/u.test(s[i - 1])) return null;
  return { start: i, query: s.slice(i + 1, caret) };
}

export function MentionTextArea({
  value,
  onChange,
  mentions = [],
  onMentions,
  accountId,
  enabled = true,
  textareaRef,
  ...rest
}) {
  const ref = useRef(null);
  const [pick, setPick] = useState(null); // { start, query }
  const [q, setQ] = useState("");
  const [recent, setRecent] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [resolved, setResolved] = useState(null);
  const closedAt = useRef(null);
  const [above, setAbove] = useState(false);

  const setRef = (el) => {
    ref.current = el;
    if (textareaRef) textareaRef.current = el;
  };

  const detect = (el) => {
    if (!enabled || !el) return;
    const found = mentionQueryAt(el.value, el.selectionStart ?? el.value.length);
    if (!found) {
      setPick(null);
      return;
    }
    if (closedAt.current === found.start) return;
    if (!pick || pick.start !== found.start) {
      setQ(found.query);
      setError(null);
      setResolved(null);
    }
    // Open upward when there is little room below (e.g. the Inbox reply box).
    const rect = el.getBoundingClientRect();
    setAbove(window.innerHeight - rect.bottom < 340 && rect.top > 340);
    setPick(found);
  };

  useEffect(() => {
    if (!pick) return;
    let alive = true;
    api("/linkedin/mentions/recent?limit=8")
      .then((r) => alive && setRecent(Array.isArray(r) ? r : []))
      .catch(() => alive && setRecent([]));
    return () => {
      alive = false;
    };
  }, [Boolean(pick)]); // eslint-disable-line react-hooks/exhaustive-deps

  const lookup = async () => {
    const query = q.trim();
    if (!query) return;
    setBusy(true);
    setError(null);
    setResolved(null);
    try {
      const params = new URLSearchParams({ q: query });
      if (accountId) params.set("accountId", String(accountId));
      setResolved(await api("/linkedin/mentions/lookup?" + params.toString()));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const choose = (page) => {
    const el = ref.current;
    const text = String(value ?? "");
    const start = pick.start;
    const caret = el?.selectionStart ?? text.length;
    const insert = page.insertText ?? "@" + page.name;
    const after = text.slice(caret);
    const spacer = after.startsWith(" ") || after.startsWith("\n") ? "" : " ";
    const next = text.slice(0, start) + insert + spacer + after;
    const delta = insert.length + spacer.length - (caret - start);
    const moved = (mentions ?? [])
      .filter((m) => !(m.start >= start && m.start < caret))
      .map((m) =>
        Number.isInteger(m.start) && m.start >= caret ? { ...m, start: m.start + delta } : m,
      );
    onChange(next);
    onMentions?.([
      ...moved,
      {
        text: insert,
        start,
        length: insert.length,
        urn: page.urn,
        name: page.name,
        type: "organization",
      },
    ]);
    setPick(null);
    closedAt.current = null;
    requestAnimationFrame(() => {
      const pos = start + insert.length + spacer.length;
      el?.focus();
      el?.setSelectionRange(pos, pos);
    });
  };

  const close = () => {
    closedAt.current = pick?.start ?? null;
    setPick(null);
  };

  const shown = liveMentions(value, mentions);
  const ql = q.trim().toLowerCase();
  const recentShown = recent.filter(
    (p) =>
      !ql ||
      p.name.toLowerCase().includes(ql) ||
      String(p.vanity ?? "")
        .toLowerCase()
        .includes(ql),
  );

  return (
    <div className="mention-wrap">
      <textarea
        {...rest}
        ref={setRef}
        value={value}
        onChange={(e) => {
          closedAt.current = null;
          onChange(e.target.value);
          const el = e.target;
          requestAnimationFrame(() => detect(el));
        }}
        onClick={(e) => detect(e.target)}
        onKeyUp={(e) => {
          if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) detect(e.target);
        }}
        onKeyDown={(e) => {
          if (pick && e.key === "Escape") {
            e.preventDefault();
            close();
          }
          if (pick && e.key === "Enter" && resolved) {
            e.preventDefault();
            choose(resolved);
          }
        }}
        // Moving focus into the picker (its paste field takes focus) must not close it.
        onBlur={(e) => {
          const wrap = e.currentTarget.parentElement;
          setTimeout(() => {
            if (!wrap?.contains(document.activeElement)) setPick(null);
          }, 200);
        }}
      />
      {pick && (
        <div
          className={"pop left mention-pop" + (above ? " above" : "")}
          data-testid="mention-picker"
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="hd">Mention a LinkedIn Page</div>
          <div className="row" style={{ gap: 6, padding: "2px 6px 6px" }}>
            <input
              className="mention-input"
              style={{ flex: 1, minWidth: 0 }}
              value={q}
              placeholder="Paste a LinkedIn Page URL or vanity name"
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (resolved) choose(resolved);
                  else lookup();
                }
                if (e.key === "Escape") close();
              }}
              data-testid="mention-query"
            />
            <button
              type="button"
              className="btn sm"
              onClick={lookup}
              disabled={busy || !q.trim()}
              data-testid="mention-lookup"
            >
              {busy ? "Looking up…" : "Look up"}
            </button>
          </div>
          {error && (
            <div className="empty down" data-testid="mention-error">
              {error}
            </div>
          )}
          {resolved && (
            <button
              type="button"
              className="it"
              onClick={() => choose(resolved)}
              data-testid="mention-result"
            >
              <span className="mention-badge">in</span>
              <span>
                <b>{resolved.name}</b>
                {resolved.vanity && (
                  <span className="faint"> · linkedin.com/company/{resolved.vanity}</span>
                )}
              </span>
            </button>
          )}
          {recentShown.length > 0 && <div className="hd">Recent Pages</div>}
          {recentShown.map((p) => (
            <button
              type="button"
              key={p.urn}
              className="it"
              onClick={() => choose(p)}
              data-testid="mention-recent"
            >
              <span className="mention-badge">in</span>
              <span>
                {p.name}
                {p.vanity && <span className="faint"> · {p.vanity}</span>}
              </span>
            </button>
          ))}
          <div className="empty">
            LinkedIn doesn't let apps search Pages by name. Paste the Page URL, e.g.
            linkedin.com/company/cisco. People can't be mentioned yet.
          </div>
        </div>
      )}
      {enabled && shown.length > 0 && (
        <div
          className="row mention-chips"
          style={{ gap: 6, flexWrap: "wrap", marginTop: 6 }}
          data-testid="mention-chips"
        >
          <span className="faint" style={{ fontSize: 11.5 }}>
            LinkedIn Page mentions:
          </span>
          {shown.map((m) => (
            <span key={m.urn + ":" + m.start} className="chip on mention-chip" title={m.urn}>
              @{m.name}
            </span>
          ))}
        </div>
      )}
      {enabled && !pick && (
        <div className="faint" style={{ fontSize: 11.5, marginTop: 4 }}>
          Type @ to mention a LinkedIn Page.
        </div>
      )}
    </div>
  );
}
