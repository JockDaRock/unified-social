import { IC } from "./icons-data.js";
import { P } from "./platforms.js";

/** Stroke icon from the mockup set. */
export function Icon({ n, s, className = "i", style }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      style={s ? { width: s, height: s, ...style } : style}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: IC[n] ?? "" }}
    />
  );
}

const TTP =
  "M16 3c.3 2.3 1.8 3.9 4 4.1v3.1c-1.5 0-2.8-.4-4-1.2v6.3A5.7 5.7 0 1 1 10.3 9.6v3.2a2.6 2.6 0 1 0 2.6 2.5V3z";

/** Platform badge icon (same rendering as the mock's pi()). */
export function PIcon({ p, s = 18 }) {
  const m = P[p];
  if (!m) return null;
  let g = m.g;
  let fs = Math.round(s * 0.6);
  if (g === "ig")
    g = (
      <svg
        viewBox="0 0 24 24"
        style={{ width: s * 0.68, height: s * 0.68 }}
        fill="none"
        stroke="#fff"
        strokeWidth="2.4"
      >
        <rect x="3" y="3" width="18" height="18" rx="5.5" />
        <circle cx="12" cy="12" r="4.2" />
        <circle cx="17.4" cy="6.6" r="1" fill="#fff" stroke="none" />
      </svg>
    );
  else if (g === "tt")
    g = (
      <svg viewBox="0 0 24 24" style={{ width: s * 0.66, height: s * 0.66 }}>
        <path d={TTP} fill="#25F4EE" transform="translate(-.8,-.6)" />
        <path d={TTP} fill="#FE2C55" transform="translate(.8,.6)" />
        <path d={TTP} fill="#fff" />
      </svg>
    );
  else if (g === "yt")
    g = (
      <svg viewBox="0 0 24 24" style={{ width: s * 0.7, height: s * 0.7 }} fill="#fff">
        <path d="M8.5 6.8v10.4L18.2 12z" />
      </svg>
    );
  else if (g === "rd")
    g = (
      <svg viewBox="0 0 24 24" style={{ width: s * 0.74, height: s * 0.74 }} fill="#fff">
        <ellipse cx="12" cy="14.5" rx="8" ry="5.6" />
        <circle cx="19" cy="10" r="1.9" />
        <circle cx="5" cy="10" r="1.9" />
        <circle cx="17" cy="4" r="1.5" />
        <path d="M12 9 13 3.8l4 .4" stroke="#fff" strokeWidth="1.2" fill="none" />
        <circle cx="9" cy="13.8" r="1.2" fill="#FF4500" />
        <circle cx="15" cy="13.8" r="1.2" fill="#FF4500" />
      </svg>
    );
  else if (p === "linkedin") fs = Math.round(s * 0.55);
  return (
    <span
      className={`pi ${m.cls ?? ""}`}
      title={m.name}
      style={{
        width: s,
        height: s,
        background: m.bg,
        fontSize: fs,
        borderRadius: Math.round(s * 0.28),
      }}
    >
      {g}
    </span>
  );
}

const AV_COLORS = [
  "#7c5cff",
  "#0ea5e9",
  "#f97316",
  "#10b981",
  "#e11d48",
  "#a855f7",
  "#eab308",
  "#14b8a6",
  "#6366f1",
];
export const initials = (name) =>
  String(name ?? "?")
    .replace(/[^A-Za-z ]/g, " ")
    .trim()
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase() || "?";

export function Avatar({ name, s = 36, color }) {
  let h = 0;
  for (const c of String(name ?? "")) h = (h * 31 + c.charCodeAt(0)) % 997;
  return (
    <div
      className="avatar"
      style={{
        width: s,
        height: s,
        fontSize: Math.round(s * 0.36),
        background: color ?? AV_COLORS[h % AV_COLORS.length],
      }}
    >
      {initials(name)}
    </div>
  );
}

/** Thumbnail: example-data gradient+emoji, a real image URL, or a platform placeholder. */
export function Thumb({ t, w, h, fs, url, video, platform, className = "thumb", style }) {
  if (url)
    return (
      <div
        className={className}
        style={{ width: w, height: h, background: "var(--panel3)", ...style }}
      >
        <img src={url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        {video && <span className="play">▶</span>}
      </div>
    );
  if (t)
    return (
      <div
        className={className}
        style={{
          width: w,
          height: h,
          background: t.g,
          fontSize: fs ?? Math.round((h ?? 60) * 0.46),
          ...style,
        }}
      >
        {t.e}
        {t.v ? <span className="play">▶</span> : null}
      </div>
    );
  return (
    <div
      className={className}
      style={{ width: w, height: h, background: "var(--panel3)", ...style }}
    >
      {platform ? <PIcon p={platform} s={Math.round((h ?? 54) * 0.48)} /> : <Icon n="img" />}
    </div>
  );
}
