/** Compact number like the mock: 1.2K, 2.41M. */
export const fmt = (n) => {
  if (n == null || Number.isNaN(n)) return "—";
  const a = Math.abs(n);
  if (a >= 1e6) return (n / 1e6).toFixed(2).replace(/\.?0+$/, "") + "M";
  if (a >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
  return String(Math.round(n));
};
export const fmtLim = (n) => (n >= 10000 ? fmt(n) : n.toLocaleString("en-US"));
export const pct = (n, d = 1) => (n == null ? "—" : `${n.toFixed(d)}%`);
export const signed = (n, d = 1, unit = "%") =>
  n == null ? null : `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(d)}${unit}`;

/** "4m", "2h", "3d" since an ISO time. */
export function ago(iso, now = Date.now()) {
  if (!iso) return "";
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Short zone label for a time zone, e.g. "CT" for America/Chicago. */
export function tzLabel(tz, at = new Date()) {
  const short = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName")?.value;
  if (short && /^[CEMP][SD]T$/.test(short)) return short[0] + "T"; // CST/CDT -> CT like the mock
  return short ?? tz;
}

export const fmtDateTime = (iso, tz) =>
  iso
    ? `${new Date(iso).toLocaleString("en-US", { timeZone: tz, month: "short", day: "numeric" })} · ${new Date(iso).toLocaleString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" })} ${tzLabel(tz, new Date(iso))}`
    : "";
export const fmtDay = (iso, tz) =>
  new Date(iso).toLocaleDateString("en-US", {
    timeZone: tz,
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
export const fmtTime = (iso, tz) =>
  new Date(iso).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });

/** Wall-clock parts of an instant in a time zone. */
export function zonedParts(iso, tz) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(new Date(iso))
      .map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** Convert a wall-clock date ("2026-10-23") + time ("08:00") in `tz` to an ISO instant. */
export function zonedToIso(date, time, tz) {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  let guess = Date.UTC(y, m - 1, d, hh, mm);
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(new Date(guess).toISOString(), tz);
    const [gy, gm, gd] = p.date.split("-").map(Number);
    const [gh, gmin] = p.time.split(":").map(Number);
    const diff = Date.UTC(y, m - 1, d, hh, mm) - Date.UTC(gy, gm - 1, gd, gh, gmin);
    if (!diff) break;
    guess += diff;
  }
  return new Date(guess).toISOString();
}
