/**
 * Post text rules shared by the editor (web), the REST API and MCP (via the API).
 *
 * A post has a main text ("Text for all platforms", posts.content) and optional per-platform /
 * per-account versions (post_variants.text). Each target publishes its own text if it has one,
 * else the main text. The main text is optional when every target has its own text: the rule is
 * only that no target ends up with *no* text. (Per-platform rules such as "X needs text or media"
 * are separate and unchanged: they live in each provider's validate().)
 */

/** Plain display names, for error messages. */
export const PLATFORM_NAMES = {
  linkedin: "LinkedIn",
  x: "X",
  facebook: "Facebook",
  instagram: "Instagram",
  youtube: "YouTube",
  tiktok: "TikTok",
  reddit: "Reddit",
};

const blank = (s) => typeof s !== "string" || !s.trim();
const nameOf = (p) => PLATFORM_NAMES[p] ?? p ?? "an account";

/**
 * What text is missing, as messages naming the platforms (empty array = fine).
 * @param {string|undefined|null} content main text
 * @param {Array<{platform?: string, text?: string|null}>} targets selected accounts with their own
 *   text (null/undefined = uses the main text)
 */
export function missingText(content, targets = []) {
  if (!blank(content)) return [];
  if (!targets.length) return ["Write the post text."];
  const missing = [];
  for (const t of targets) {
    if (blank(t.text) && !missing.includes(nameOf(t.platform))) missing.push(nameOf(t.platform));
  }
  if (!missing.length) return [];
  const list =
    missing.length === 1
      ? missing[0]
      : `${missing.slice(0, -1).join(", ")} and ${missing[missing.length - 1]}`;
  return [`Add text for ${list} (or fill in the text for all platforms).`];
}

/**
 * The main text to store: the given one, or (when it is blank and every target has its own text)
 * the first target's text, so lists, cards and analytics always have something to show.
 */
export function storedContent(content, targets = []) {
  if (!blank(content)) return content;
  return targets.find((t) => !blank(t.text))?.text ?? content ?? "";
}
