/**
 * Publishing board model shared by the real board and Example data mode.
 * Columns follow the mockup; "Missed" is added only when held (missed) posts exist.
 * planMove() encodes the approval guardrails for drag-and-drop: approval, scheduling and
 * publishing are explicit owner actions (each one confirms), and nothing leaves Scheduled or
 * Published by dragging.
 */
export const COLS = [
  { id: "ai", n: "AI Suggested", c: "#a78bfa" },
  { id: "pending", n: "Drafts / Pending", c: "#f59e0b" },
  { id: "approved", n: "Approved", c: "#22c55e" },
  { id: "scheduled", n: "Scheduled", c: "#22d3ee" },
  { id: "published", n: "Published", c: "#64748b" },
];
export const MISSED_COL = { id: "missed", n: "Missed", c: "#f87171" };

export function colOf(status) {
  switch (status) {
    case "suggested":
      return "ai";
    case "draft":
    case "pending":
    case "failed":
      return "pending";
    case "approved":
      return "approved";
    case "scheduled":
    case "publishing":
      return "scheduled";
    case "published":
    case "inbox":
      return "published";
    case "missed":
      return "missed";
    default:
      return null; // cancelled: not on the board
  }
}

export const colsFor = (posts) =>
  posts.some((p) => p.status === "missed") ? [...COLS, MISSED_COL] : COLS;
export const colInfo = (status) =>
  [...COLS, MISSED_COL].find((c) => c.id === colOf(status)) ?? {
    id: "cancelled",
    n: "Cancelled",
    c: "#64748b",
  };

/**
 * What dropping a post with `status` onto column `to` does.
 * kinds: noop | deny{msg} | status{status} (PATCH; clears any approval) |
 *        approve{mode} (opens the Approve dialog: approve + publish now or schedule, per the
 *        post's publish option; `mode` preselects one) | publish (an approved, held post)
 */
export function planMove(status, to) {
  const from = colOf(status);
  if (from === to) return { kind: "noop" };
  if (status === "publishing") return { kind: "deny", msg: "This post is publishing right now." };
  if (from === "published") return { kind: "deny", msg: "Published posts can’t be moved." };
  if (from === "scheduled")
    return { kind: "deny", msg: "Open the post and cancel the schedule before moving it." };
  switch (to) {
    case "ai":
      return { kind: "status", status: "suggested" };
    case "pending":
      return { kind: "status", status: "draft" };
    case "approved":
      return { kind: "approve", mode: null };
    case "scheduled":
      return { kind: "approve", mode: "schedule" };
    case "published":
      return status === "approved" ? { kind: "publish" } : { kind: "approve", mode: "now" };
    case "missed":
      return {
        kind: "deny",
        msg: "Posts land in Missed only when a scheduled time passes while the app is off.",
      };
    default:
      return { kind: "deny", msg: "Can’t move there." };
  }
}
