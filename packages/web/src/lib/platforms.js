/**
 * Platform look (from the mockup) keyed by the API's platform ids.
 * `limit` is the character limit used for counts; `limitVerified` says whether it comes from the
 * platform's official docs (see docs/PLATFORM-NOTES.md). Unverified limits are shown with a note.
 */
export const P = {
  linkedin: {
    key: "li",
    name: "LinkedIn",
    bg: "#0A66C2",
    g: "in",
    chart: "#3b8fe0",
    limit: 3000,
    limitVerified: false,
  },
  x: {
    key: "x",
    name: "X",
    bg: "#000",
    g: "X",
    chart: "var(--xc)",
    limit: 280,
    limitVerified: true,
    cls: "x",
  },
  facebook: {
    key: "fb",
    name: "Facebook",
    bg: "#1877F2",
    g: "f",
    chart: "#8b5cf6",
    limit: 63206,
    limitVerified: false,
  },
  instagram: {
    key: "ig",
    name: "Instagram",
    bg: "linear-gradient(45deg,#f9a03f,#e1306c 50%,#833ab4)",
    g: "ig",
    chart: "#e1306c",
    limit: 2200,
    limitVerified: true,
  },
  youtube: {
    key: "yt",
    name: "YouTube",
    bg: "#FF0000",
    g: "yt",
    chart: "#ff4d4d",
    limit: 5000,
    limitVerified: true,
    limitNote: "description limit; title is 100",
  },
  tiktok: {
    key: "tt",
    name: "TikTok",
    bg: "#010101",
    g: "tt",
    chart: "var(--ttc)",
    limit: 4000,
    limitVerified: false,
    cls: "x",
  },
  reddit: {
    key: "rd",
    name: "Reddit",
    bg: "#FF4500",
    g: "rd",
    chart: "#ff6a2b",
    limit: 300,
    limitVerified: false,
    limitNote: "title limit",
  },
};
export const PK = ["linkedin", "x", "facebook", "instagram", "youtube", "tiktok", "reddit"];
/** Platforms with a real adapter in this build (others are shown but cannot be connected yet). */
export const IMPLEMENTED = new Set(["x", "facebook", "instagram", "linkedin", "youtube", "tiktok"]);
export const platformName = (p) => P[p]?.name ?? p;
/** Which setup connector covers a platform. */
export const connectorOf = (p) => (p === "facebook" || p === "instagram" ? "meta" : p);
export const limitOf = (p) => P[p]?.limit ?? 10000;
/** Characters as the user sees them (code points; X's weighted counting is approximated). */
export const charCount = (s) => [...String(s ?? "")].length;
