/**
 * Post media helpers for the editor. Items: { type, mediaId? (upload on the PC), url? (public
 * https), path? (file on the PC), altText?, name?, size?, mimeType?, missing? (server: the PC
 * can't read it) }.
 */
export const ACCEPT = "image/jpeg,image/png,image/gif,image/webp,video/mp4,video/quicktime";
const MB = 1024 * 1024;
/** Store limits (images 20 MB, videos 4 GB by default). The server is the authority. */
export const DEFAULT_MAX_UPLOAD = { image: 20 * MB, video: 4 * 1024 * MB };
export let MAX_UPLOAD = { ...DEFAULT_MAX_UPLOAD };
export function setMaxUpload(limits) {
  if (!limits) return MAX_UPLOAD;
  MAX_UPLOAD = {
    image: limits.maxImageBytes ?? DEFAULT_MAX_UPLOAD.image,
    video: limits.maxVideoBytes ?? DEFAULT_MAX_UPLOAD.video,
  };
  return MAX_UPLOAD;
}

/** A path the PC can't read (e.g. an agent on a Mac attached /Users/...): show "missing". */
export const isMissing = (m) => Boolean(m?.missing);
export const nameOf = (m) =>
  m?.name ?? (m?.path ? String(m.path).split(/[\\/]/).pop() : m?.url ? m.url.split("/").pop() : "");

/** What a post save sends (read-only fields from GET are dropped). */
export const cleanMedia = (m) => ({
  type: m.type,
  ...(m.mediaId ? { mediaId: m.mediaId } : {}),
  ...(m.url ? { url: m.url } : {}),
  ...(m.path && !m.mediaId && !m.url ? { path: m.path } : {}),
  ...(m.altText ? { altText: m.altText } : {}),
});

/** Quick client-side check of media against one platform (the server's validate() is final). */
export function mediaIssues(platform, media) {
  const out = [];
  const list = media ?? [];
  const missing = list.filter(isMissing);
  if (missing.length)
    out.push(
      `${missing.length === 1 ? "1 media file isn’t" : `${missing.length} media files aren’t`} on this PC.`,
    );
  const videos = list.filter((m) => m.type === "video");
  const images = list.filter((m) => m.type !== "video");
  if (platform === "x") {
    if (list.length > 4) out.push("X posts carry at most 4 media items.");
    for (const m of list) {
      if (!m.size) continue;
      const gif = m.mimeType === "image/gif";
      const max = m.type === "video" ? 512 * MB : gif ? 15 * MB : 5 * MB;
      if (m.size > max)
        out.push(
          `${nameOf(m) || "A file"} is over X’s ${m.type === "video" ? "512 MB video" : gif ? "15 MB GIF" : "5 MB image"} limit.`,
        );
    }
  }
  if (platform === "linkedin") {
    if (videos.length > 1 || (videos.length && images.length))
      out.push("LinkedIn takes one video or up to 20 images, not both.");
    if (images.length > 20) out.push("LinkedIn posts carry at most 20 images.");
  }
  if (platform === "instagram") {
    if (!list.length) out.push("Instagram needs at least one image or video.");
    if (images.some((m) => !m.url))
      out.push("Instagram images must be a public https JPEG URL; uploads can’t be used there.");
  }
  if (platform === "facebook" && videos.length) {
    if (videos.length > 1) out.push("Facebook takes one video per post.");
    else if (images.length) out.push("A Facebook video post can’t also carry photos.");
  }
  if (platform === "youtube") {
    if (videos.length !== 1) out.push("YouTube posts need exactly one video.");
  }
  if (platform === "tiktok") {
    if (videos.length !== 1) out.push("TikTok posts need exactly one video.");
  }
  return out;
}

/** Do the post's accounts carry different media? (the editor edits one shared list) */
export const mediaDiffers = (variants) =>
  new Set((variants ?? []).map((v) => JSON.stringify((v.media ?? []).map(cleanMedia)))).size > 1;
