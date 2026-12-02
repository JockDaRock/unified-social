import { fmt } from "./format.js";

/** Seeded RNG (from the mock) for example sparklines. */
export function rng(seed) {
  let s = seed % 2147483647 || 1;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

const clean = (d) => d.map((v, i) => [i, v]).filter(([, v]) => v != null && !Number.isNaN(v));

/** KPI mini line (mock's mini()). */
export function Mini({ d, c }) {
  const pts = clean(d ?? []);
  if (pts.length < 2)
    return <svg className="mini" viewBox="0 0 100 24" preserveAspectRatio="none" />;
  const vals = pts.map(([, v]) => v);
  const mx = Math.max(...vals);
  const mn = Math.min(...vals);
  const n = d.length - 1 || 1;
  const s = pts
    .map(
      ([i, v]) =>
        `${((i / n) * 100).toFixed(1)},${(22 - ((v - mn) / (mx - mn || 1)) * 19).toFixed(1)}`,
    )
    .join(" ");
  return (
    <svg className="mini" viewBox="0 0 100 24" preserveAspectRatio="none">
      <polyline
        points={s}
        fill="none"
        stroke={c}
        strokeWidth="1.6"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/** Trend sparkline (mock's sparkLine()). */
export function Spark({ d, c }) {
  const vals = d.filter((v) => v != null);
  const mx = Math.max(...vals);
  const mn = Math.min(...vals);
  const s = d
    .map(
      (v, i) =>
        `${((i / (d.length - 1)) * 100).toFixed(1)},${(26 - ((v - mn) / (mx - mn || 1)) * 22).toFixed(1)}`,
    )
    .join(" ");
  return (
    <svg
      viewBox="0 0 100 28"
      style={{ width: 56, height: 22, flex: "none" }}
      preserveAspectRatio="none"
    >
      <polyline
        points={s}
        fill="none"
        stroke={c}
        strokeWidth="1.8"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/** Performance-over-time chart (mock's lineChart()). Null points are skipped. */
export function LineChart({ sets, labels, W = 860, H = 180, metric }) {
  const pad = { l: 48, r: 14, t: 12, b: 26 };
  const all = sets.flatMap((s) => s.d).filter((v) => v != null);
  let mx = Math.max(...all);
  let mn = Math.min(...all);
  mn = metric === "followers" ? mn * 0.97 : 0;
  const span = mx - mn || 1;
  mx += span * 0.08;
  const X = (i) => pad.l + (i * (W - pad.l - pad.r)) / Math.max(1, labels.length - 1);
  const Y = (v) => pad.t + (H - pad.t - pad.b) * (1 - (v - mn) / (mx - mn || 1));
  const grid = [0, 1, 2, 3, 4].map((j) => {
    const v = mn + ((mx - mn) * j) / 4;
    const y = Y(v);
    return (
      <g key={j}>
        <line
          x1={pad.l}
          x2={W - pad.r}
          y1={y}
          y2={y}
          stroke="var(--border)"
          strokeDasharray={j ? "3 4" : undefined}
        />
        <text x={pad.l - 8} y={y + 4} textAnchor="end" fill="var(--faint)" fontSize="10.5">
          {metric === "eng" ? `${v.toFixed(1)}%` : fmt(v)}
        </text>
      </g>
    );
  });
  const step = Math.ceil(labels.length / 8);
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: "100%", height: "auto", display: "block" }}
      data-testid="line-chart"
    >
      <defs>
        <linearGradient id="ag" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#7c5cff" stopOpacity=".38" />
          <stop offset="1" stopColor="#7c5cff" stopOpacity="0" />
        </linearGradient>
      </defs>
      {grid}
      {labels.map((l, i) =>
        i % step === 0 ? (
          <text key={i} x={X(i)} y={H - 6} textAnchor="middle" fill="var(--faint)" fontSize="10.5">
            {l}
          </text>
        ) : null,
      )}
      {sets.map((s, k) => {
        const pts = clean(s.d);
        if (!pts.length) return null;
        const path = "M" + pts.map(([i, v]) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(" L");
        const [li, lv] = pts[pts.length - 1];
        return (
          <g key={k}>
            {s.area && (
              <path d={`${path} L${X(li)},${Y(mn)} L${X(pts[0][0])},${Y(mn)} Z`} fill="url(#ag)" />
            )}
            <path
              d={path}
              fill="none"
              stroke={s.c}
              strokeOpacity={s.op ?? 1}
              strokeWidth={s.area ? 2.5 : 1.8}
              strokeDasharray={s.dash ? "5 4" : undefined}
              strokeLinejoin="round"
            />
            {!s.area && (
              // Last point marker, so a series with a single day (just started) is still visible.
              <circle cx={X(li)} cy={Y(lv)} r="2.8" fill={s.c} fillOpacity={s.op ?? 1} />
            )}
            {s.area && (
              <circle
                cx={X(li)}
                cy={Y(lv)}
                r="4"
                fill="#7c5cff"
                stroke="var(--panel)"
                strokeWidth="2"
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}
