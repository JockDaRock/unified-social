/**
 * Editor text logic (pure; unit-tested). The post has "Text for all platforms" (content) plus
 * optional "<Platform> only" versions (per). Same rule as the server (core/post-text.js): the
 * text for all platforms may be empty only when every selected platform has its own text.
 */
import { missingText, storedContent } from "@unified-social/core/post-text";

const blank = (s) => typeof s !== "string" || !s.trim();

/** Per-platform versions that count: an emptied version falls back to the text for all platforms. */
export function ownText(per, p) {
  return blank(per?.[p]) ? null : per[p];
}

/** What platform `p` publishes: its own version, else the text for all platforms. */
export function effectiveText({ content, per }, p) {
  return ownText(per, p) ?? content ?? "";
}

/** Validation messages for the selected platforms (empty array = can be saved). */
export function textProblems({ content, per }, platforms) {
  return missingText(
    content,
    platforms.map((p) => ({ platform: p, text: ownText(per, p) })),
  );
}

/** The main text to save (blank -> the first platform's own text, as the server does). */
export function contentToSave({ content, per }, platforms) {
  return storedContent(
    content,
    platforms.map((p) => ({ platform: p, text: ownText(per, p) })),
  );
}

/**
 * One platform selected: the editor shows a single box holding what that platform publishes.
 * Typing in it sets the post text and drops that platform's separate version, so there is never
 * a hidden second text.
 */
export function setSingleText(m, p, text) {
  const per = { ...m.per };
  delete per[p];
  return { content: text, per };
}

/** Platforms with their own version, among the selected ones. */
export function customized({ per }, platforms) {
  return platforms.filter((p) => per?.[p] != null);
}
