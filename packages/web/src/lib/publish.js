import { tzLabel } from "./format.js";

/**
 * What Approve does, shared by the post editor and the board's drag-to-approve dialog so both say
 * exactly the same thing. Modes: "now" = approve + publish immediately; "schedule" = approve +
 * schedule for `at`. With no time picked the editor defaults to "schedule" and asks for a time,
 * so approving never publishes by accident.
 */
export const whenLabel = (iso, tz) => {
  const d = new Date(iso);
  const day = d.toLocaleString("en-US", { timeZone: tz, month: "short", day: "numeric" });
  const time = d.toLocaleString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  return `${day}, ${time} ${tzLabel(tz, d)}`;
};

/** Default publish option of a post: its stored option, else "schedule" (needs a time). */
export const defaultMode = (post) => post?.publish_mode ?? post?.publishMode ?? "schedule";

/**
 * @param {{ mode: 'now'|'schedule', at: string|null, platforms: string[], targets: string[], tz: string, now?: number }} o
 * @returns {{ error: string } | { title: string, body: string, ok: string, done: string, button: string }}
 */
export function approvePlan({ mode, at, platforms, targets, tz, now = Date.now() }) {
  const where = platforms.join(", ") || "the selected accounts";
  const accounts = targets.length ? targets.join(", ") : where;
  if (mode === "now")
    return {
      title: "Approve and publish now?",
      body: `Approving publishes this post immediately to ${accounts}. Only you can approve; MCP agents can’t.`,
      ok: `Approve & publish now to ${where}`,
      button: "Approve & publish now",
      done: `Published to ${where}`,
    };
  if (!at)
    return {
      error: "Pick a date and time to schedule, or choose “Publish immediately on approval”.",
    };
  if (Date.parse(at) < now + 60_000)
    return {
      error:
        "That time has passed or is less than a minute away. Pick a new time or switch to “Publish immediately on approval”.",
    };
  const label = whenLabel(at, tz);
  return {
    title: "Approve and schedule?",
    body: `Approving schedules this post for ${label} on ${accounts}. It publishes then without asking again${
      platforms.includes("Facebook") ? " (Facebook uses Meta’s native scheduling)" : ""
    }; unschedule it any time before.`,
    ok: `Approve & schedule for ${label}`,
    button: `Approve & schedule · ${label}`,
    done: `Scheduled for ${label}`,
  };
}
