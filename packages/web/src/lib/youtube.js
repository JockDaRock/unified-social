/** YouTube editor helpers. Category ids match videoCategories.list (US, assignable). */
export const YT_CATEGORIES = [
  { id: "1", title: "Film & Animation" },
  { id: "2", title: "Autos & Vehicles" },
  { id: "10", title: "Music" },
  { id: "15", title: "Pets & Animals" },
  { id: "17", title: "Sports" },
  { id: "19", title: "Travel & Events" },
  { id: "20", title: "Gaming" },
  { id: "22", title: "People & Blogs" },
  { id: "23", title: "Comedy" },
  { id: "24", title: "Entertainment" },
  { id: "25", title: "News & Politics" },
  { id: "26", title: "Howto & Style" },
  { id: "27", title: "Education" },
  { id: "28", title: "Science & Technology" },
  { id: "29", title: "Nonprofits & Activism" },
];

export const DEFAULT_YT = {
  title: "",
  tags: "",
  categoryId: "22",
  privacy: "public",
  madeForKids: false,
  containsSyntheticMedia: false,
  shorts: "auto", // "auto" | true | false
  thumbnailMediaId: "",
};

/** Square or vertical, 3 minutes or less — YouTube's published Shorts rule (no API flag). */
export function isYouTubeShort(media) {
  const v = (media ?? []).find((m) => m.type === "video");
  if (!v) return false;
  const ms = v.durationMs ?? v.duration_ms;
  if (ms == null || ms > 3 * 60 * 1000) return false;
  if (!v.width || !v.height) return false;
  return v.width <= v.height;
}

export function ytOptionsFromVariant(v) {
  const o = v?.options ?? {};
  return {
    ...DEFAULT_YT,
    title: o.title ?? "",
    tags: Array.isArray(o.tags) ? o.tags.join(", ") : (o.tags ?? ""),
    categoryId: String(o.categoryId ?? "22"),
    privacy: o.privacyStatus ?? o.privacy ?? "public",
    madeForKids: o.madeForKids === true,
    containsSyntheticMedia: o.containsSyntheticMedia === true,
    shorts: o.shorts === true || o.short === true ? true : o.shorts === false ? false : "auto",
    thumbnailMediaId: o.thumbnailMediaId ?? "",
  };
}

export function ytOptionsPayload(yt) {
  const tags = String(yt.tags ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    title: String(yt.title ?? "").trim(),
    tags,
    categoryId: yt.categoryId || "22",
    privacyStatus: yt.privacy || "public",
    madeForKids: yt.madeForKids === true,
    containsSyntheticMedia: yt.containsSyntheticMedia === true,
    shorts: yt.shorts === "auto" ? undefined : yt.shorts === true,
    ...(yt.thumbnailMediaId ? { thumbnailMediaId: yt.thumbnailMediaId } : {}),
  };
}

export function willBeShort(yt, media) {
  if (yt.shorts === true) return true;
  if (yt.shorts === false) return false;
  return isYouTubeShort(media);
}

export function shortsWarning(yt, media) {
  const video = (media ?? []).find((m) => m.type === "video");
  if (yt.shorts !== true || !video) return null;
  if (isYouTubeShort(media)) return null;
  const parts = [];
  const ms = video.durationMs ?? video.duration_ms;
  if (ms != null && ms > 3 * 60 * 1000) parts.push("longer than 3 minutes");
  if (video.width && video.height && video.width > video.height)
    parts.push("wider than it is tall");
  if (!parts.length) parts.push("missing duration or dimensions, so it may not qualify");
  return `This video may not qualify as a Short (${parts.join(", ")}). YouTube treats square or vertical videos of 3 minutes or less as Shorts; there is no API flag.`;
}
