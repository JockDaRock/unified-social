/**
 * Daily local-time slots ("07:00", "18:00" in America/Chicago), DST-correct, with Intl only.
 */

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** Valid, sorted, de-duplicated "HH:MM" list (invalid entries dropped). */
export function normalizeTimes(times) {
  if (!Array.isArray(times)) return [];
  return [...new Set(times.filter((s) => typeof s === "string" && HHMM.test(s)))].sort();
}

/** True if `tz` is an IANA zone Intl knows. */
export function isTimeZone(tz) {
  if (typeof tz !== "string" || !tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const fmtCache = new Map();
function fmt(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

/** Wall-clock parts of instant `ms` in `tz`. */
export function zonedParts(tz, ms) {
  const o = {};
  for (const p of fmt(tz).formatToParts(new Date(ms))) o[p.type] = p.value;
  return {
    year: Number(o.year),
    month: Number(o.month),
    day: Number(o.day),
    hour: Number(o.hour),
    minute: Number(o.minute),
    second: Number(o.second),
  };
}

const pad = (n) => String(n).padStart(2, "0");

/** Local calendar date "YYYY-MM-DD" of instant `ms` in `tz`. */
export function localDate(tz, ms) {
  const p = zonedParts(tz, ms);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** Offset of `tz` at instant `ms` (local wall time minus UTC), in ms. */
function offsetMs(tz, ms) {
  const p = zonedParts(tz, ms);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * UTC instant (ms) of local `date` "YYYY-MM-DD" at `hhmm` in `tz`. A time skipped by a DST
 * jump (e.g. 02:30 on the spring-forward day) maps to the same wall time after the jump
 * (03:30); a repeated time (fall back) maps to its first occurrence.
 */
export function zonedInstant(tz, date, hhmm) {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = hhmm.split(":").map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  // Candidate instants using the offsets just before and after; keep the ones that land on the
  // requested wall time, earliest first.
  const offs = [
    ...new Set([
      offsetMs(tz, wall - 86400_000),
      offsetMs(tz, wall + 86400_000),
      offsetMs(tz, wall),
    ]),
  ];
  const exact = offs
    .map((o) => wall - o)
    .filter((t) => {
      const p = zonedParts(tz, t);
      return p.year === y && p.month === m && p.day === d && p.hour === hh && p.minute === mm;
    })
    .sort((a, b) => a - b);
  if (exact.length) return exact[0];
  // In a DST gap: shift by the jump, i.e. use the offset from before the change.
  return wall - Math.min(...offs);
}

/** The local date one calendar day before `date`. */
function prevDate(date) {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d - 1));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/**
 * The latest slot that is due at `nowMs` (its time has passed), looking at today and yesterday
 * in `tz`. Only the latest one: after downtime, missed earlier slots are not all replayed.
 * @returns {{ date: string, time: string, label: string, at: number } | null}
 */
export function latestDueSlot(nowMs, times, tz) {
  const list = normalizeTimes(times);
  if (!list.length) return null;
  const today = localDate(tz, nowMs);
  let best = null;
  for (const date of [today, prevDate(today)]) {
    for (const time of list) {
      const at = zonedInstant(tz, date, time);
      if (at <= nowMs && (!best || at > best.at))
        best = { date, time, label: `${date}T${time}`, at };
    }
  }
  return best;
}

/** The next slot strictly after `nowMs` (for display). */
export function nextSlot(nowMs, times, tz) {
  const list = normalizeTimes(times);
  if (!list.length) return null;
  let date = localDate(tz, nowMs);
  for (let i = 0; i < 3; i++) {
    for (const time of list) {
      const at = zonedInstant(tz, date, time);
      if (at > nowMs) return { date, time, label: `${date}T${time}`, at };
    }
    const [y, m, d] = date.split("-").map(Number);
    const t = new Date(Date.UTC(y, m - 1, d + 1));
    date = `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
  }
  return null;
}
