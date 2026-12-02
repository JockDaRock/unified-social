import { useState } from "react";
import { Icon } from "../lib/icons.jsx";
import { platformName } from "../lib/platforms.js";
import { tzLabel, zonedParts, zonedToIso } from "../lib/format.js";
import { approvePlan, defaultMode } from "../lib/publish.js";
import { Modal } from "./common.jsx";

/**
 * Drag-to-approve: pick the publish option (prefilled from the post: its stored option and
 * suggested time) and confirm with the exact action, same wording as the post editor.
 */
export function ApproveDialog({ card, tz, mode: forced, onClose, onConfirm }) {
  const [now] = useState(() => Date.now());
  const [mode, setMode] = useState(forced ?? defaultMode(card));
  const init =
    card.scheduledAt && Date.parse(card.scheduledAt) > now + 60_000
      ? card.scheduledAt
      : (card.scheduledAt ?? null);
  const parts = init ? zonedParts(init, tz) : null;
  const [date, setDate] = useState(parts?.date ?? "");
  const [time, setTime] = useState(parts?.time ?? "");
  const at = date && time ? zonedToIso(date, time, tz) : null;
  const plan = approvePlan({
    mode,
    at,
    platforms: card.platforms.map(platformName),
    targets: card.targets ?? [],
    tz,
    now,
  });
  return (
    <Modal small onClose={onClose} testid="approve-dialog">
      <div className="mh">
        <h2>{plan.title ?? "Approve post"}</h2>
      </div>
      <div className="mpad">
        <PublishOption
          mode={mode}
          setMode={setMode}
          date={date}
          time={time}
          setDate={setDate}
          setTime={setTime}
          tz={tz}
        />
        {plan.error ? (
          <div className="down" style={{ fontSize: 12, marginTop: 10 }} data-testid="approve-error">
            {plan.error}
          </div>
        ) : (
          <div className="muted" style={{ fontSize: 12.5, marginTop: 10 }}>
            {plan.body}
          </div>
        )}
      </div>
      <div className="mf">
        <div className="row" style={{ marginLeft: "auto" }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn ok"
            disabled={Boolean(plan.error)}
            onClick={() => onConfirm(mode, mode === "schedule" ? at : null, plan)}
            data-testid="approve-ok"
          >
            <Icon n="check" />
            {plan.ok ?? "Approve"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** "Publish immediately on approval" / "Schedule for <date> <time>" picker. */
export function PublishOption({ mode, setMode, date, time, setDate, setTime, tz, ro, fbNote }) {
  return (
    <div data-testid="publish-option">
      <div className="flbl">When to publish</div>
      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
        <button
          type="button"
          className={`chip ${mode === "now" ? "on" : ""}`}
          disabled={ro}
          onClick={() => setMode("now")}
          data-testid="opt-now"
        >
          <Icon n="send" s={13} />
          Publish immediately on approval
        </button>
        <button
          type="button"
          className={`chip ${mode === "schedule" ? "on" : ""}`}
          disabled={ro}
          onClick={() => setMode("schedule")}
          data-testid="opt-schedule"
        >
          <Icon n="cal" s={13} />
          Schedule for a date and time
        </button>
      </div>
      {mode === "schedule" && (
        <div className="fields" style={{ gridTemplateColumns: "1fr 1fr", marginTop: 8 }}>
          <div>
            <div className="flbl">Date</div>
            <div className="fld">
              <Icon n="cal" />
              <input
                type="date"
                value={date}
                readOnly={ro}
                onChange={(e) => setDate(e.target.value)}
                data-testid="post-date"
              />
            </div>
          </div>
          <div>
            <div className="flbl">Time ({tzLabel(tz)})</div>
            <div className="fld">
              <Icon n="clock" />
              <input
                type="time"
                value={time}
                readOnly={ro}
                onChange={(e) => setTime(e.target.value)}
                data-testid="post-time"
              />
            </div>
          </div>
        </div>
      )}
      {mode === "schedule" && fbNote && (
        <div className="faint" style={{ fontSize: 11.5, marginTop: 6 }}>
          Facebook uses Meta’s native scheduling (10 minutes to 30 days ahead). Other platforms
          publish from this computer at that time, so leave Unified Social running.
        </div>
      )}
    </div>
  );
}

/** Small colored campaign chips (cards, lists). */
export function CampaignChips({ campaigns, max = 3 }) {
  if (!campaigns?.length) return null;
  const shown = campaigns.slice(0, max);
  return (
    <div
      className="row"
      style={{ gap: 4, flexWrap: "wrap", marginTop: 6 }}
      data-testid="camp-chips"
    >
      {shown.map((c) => (
        <span
          key={c.id}
          className="camp-chip"
          style={{ background: `${c.color}22`, color: c.color, borderColor: `${c.color}55` }}
          title={`Campaign: ${c.name}`}
        >
          <span className="camp-dot" style={{ background: c.color }} />
          {c.name}
        </span>
      ))}
      {campaigns.length > max && (
        <span className="faint" style={{ fontSize: 11 }}>
          +{campaigns.length - max}
        </span>
      )}
    </div>
  );
}
