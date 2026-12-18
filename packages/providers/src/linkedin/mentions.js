/**
 * LinkedIn Page mentions: parsing what the user or agent gives (Page URL, vanity name, URN) and
 * turning stored mentions into what LinkedIn publishes.
 *
 * Checked 2026-12-18 against:
 *  - Little text format (mention element @[Name](urn:li:organization:123); reserved characters
 *    | { } @ [ ] ( ) < > # \ * _ ~ escaped with a backslash):
 *    https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/little-text-format
 *  - Posts API, "Mentions and Hashtags using Posts commentary" (the annotated text must match the
 *    organization's full name, case sensitive, otherwise it shows as plain text):
 *    https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api
 *  - Comments API, "Comment Mentioning" (message.attributes [{ start, length, value }]):
 *    https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/comments-api
 *  - Organization Lookup by vanity name (companies, showcase pages and schools):
 *    https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-lookup-api
 */
import { ProviderError } from "../lib/http.js";
import { createLinkedInClient, enc } from "./client.js";

const fail = (message, kind = "invalid", extra = {}) =>
  new ProviderError(message, { provider: "linkedin", kind, ...extra });

export const ORG_URN = /^urn:li:organization:\d+$/;
export const PERSON_URN = /^urn:li:(person|member):/;

const RESERVED = /[|{}@[\]()<>#\\*_~]/g;
const esc = (s) => s.replace(RESERVED, (c) => "\\" + c);

// Same hashtag rule as adapter.js toLittleText (kept in step by the tests).
const HASHTAG = /(^|[^\p{L}\p{N}_&/])#([\p{L}\p{N}_]+)/gu;

/** Escape plain text exactly like toLittleText does. */
function plain(s) {
  let out = "";
  let last = 0;
  for (const m of s.matchAll(HASHTAG)) {
    const start = m.index + m[1].length;
    out += esc(s.slice(last, start)) + "{hashtag|\\#|" + esc(m[2]) + "}";
    last = start + 1 + m[2].length;
  }
  return out + esc(s.slice(last));
}

/**
 * Escape s[from, to) like toLittleText, judging a hashtag at from by the real previous character.
 */
function plainBetween(s, from, to) {
  if (from >= to) return "";
  const chunk = s.slice(from, to);
  if (from === 0) return plain(chunk);
  const before = s[from - 1];
  const boundary = /[\p{L}\p{N}_&/]/u.test(before) ? "a" : " ";
  return plain(boundary + chunk).slice(1);
}

/**
 * Mentions that still sit where they say in the text, sorted, without overlaps.
 * Offsets are UTF-16 code units (JavaScript string indexes).
 */
export function placeMentions(text, mentions) {
  const s = String(text ?? "");
  const out = [];
  for (const m of mentions ?? []) {
    if (!m || typeof m !== "object") continue;
    const length = m.length ?? String(m.text ?? "").length;
    if (!Number.isInteger(m.start) || !Number.isInteger(length) || length <= 0) continue;
    if (m.start < 0 || m.start + length > s.length) continue;
    if (m.text != null && s.slice(m.start, m.start + length) !== m.text) continue;
    if (!ORG_URN.test(String(m.urn ?? "")) || !m.name) continue;
    out.push({ ...m, length });
  }
  out.sort((a, b) => a.start - b.start);
  const kept = [];
  for (const m of out) {
    const prev = kept[kept.length - 1];
    if (prev && m.start < prev.start + prev.length) continue;
    kept.push(m);
  }
  return kept;
}

/**
 * Plain text plus stored mentions -> LinkedIn little text.
 * Each mention { start, text, name, urn } becomes @[Exact Name](urn) (whether the display text
 * is "@Name" or "Name"); everything else is escaped exactly as toLittleText does.
 * With no (valid) mentions the result is toLittleText(text).
 */
export function toLittleTextWithMentions(text, mentions, toLittleText) {
  const s = String(text ?? "");
  const spans = placeMentions(s, mentions);
  if (!spans.length) return toLittleText(s);
  let out = "";
  let pos = 0;
  for (const m of spans) {
    out += plainBetween(s, pos, m.start);
    // The display text ("@Name" or "Name") becomes the little-text mention element @[Name](urn).
    out += "@[" + esc(m.name) + "](" + m.urn + ")";
    pos = m.start + m.length;
  }
  return out + plainBetween(s, pos, s.length);
}

/**
 * Comment/reply message for the Comments API. Mentions go in message.attributes with start and
 * length over message.text. Without mentions: { text }, as before.
 */
export function commentMessage(text, mentions) {
  const s = String(text ?? "");
  const spans = placeMentions(s, mentions);
  if (!spans.length) return { text: s };
  return {
    text: s,
    attributes: spans.map((m) => ({
      start: m.start,
      length: m.length,
      value: { organization: { organization: m.urn } },
    })),
  };
}

const PERSON_MSG =
  "That is a person. Mentioning people on LinkedIn isn't supported yet; Pages only (paste a Page URL like https://www.linkedin.com/company/<name>).";

/**
 * What the user pasted -> { vanity } or { id } of an organization.
 * Accepts linkedin.com/company/<vanity>, /showcase/<vanity>, /school/<vanity> (with or without
 * scheme, www or a country subdomain, trailing slash or query), a bare vanity name, a numeric id,
 * or urn:li:organization:<id>. Person profiles (/in/<name>) are refused.
 */
export function parsePageRef(input) {
  let s = String(input ?? "").trim();
  if (!s) throw fail("Paste a LinkedIn Page URL or enter its vanity name.");
  if (PERSON_URN.test(s)) throw fail(PERSON_MSG);
  const urn = /^urn:li:(?:organization|organizationBrand|school):(\d+)$/.exec(s);
  if (urn) return { id: urn[1] };
  if (/^\d+$/.test(s)) return { id: s };
  s = s.replace(/^@/, "");
  if (/linkedin\.com/i.test(s) || /^https?:\/\//i.test(s) || s.includes("/")) {
    let u;
    try {
      u = new URL(/^https?:\/\//i.test(s) ? s : "https://" + s.replace(/^\/+/, ""));
    } catch {
      throw fail('"' + input + "\" isn't a LinkedIn Page URL or vanity name.");
    }
    if (!/(^|\.)linkedin\.com$/i.test(u.hostname))
      throw fail(
        '"' +
          input +
          "\" isn't a LinkedIn URL. Use a Page URL like https://www.linkedin.com/company/<name>.",
      );
    const parts = u.pathname
      .split("/")
      .filter(Boolean)
      .map((p) => {
        try {
          return decodeURIComponent(p);
        } catch {
          return p;
        }
      });
    if (parts[0] === "in" || parts[0] === "pub") throw fail(PERSON_MSG);
    if (!["company", "showcase", "school"].includes(parts[0]) || !parts[1])
      throw fail(
        '"' +
          input +
          "\" isn't a LinkedIn Page URL. Use https://www.linkedin.com/company/<name> (showcase and school Pages work too).",
      );
    return vanityOrId(parts[1], input);
  }
  if (/\s/.test(s))
    throw fail(
      "LinkedIn doesn't let apps search Pages by name. Paste the Page URL (https://www.linkedin.com/company/<name>) or enter its vanity name.",
    );
  return vanityOrId(s, input);
}

function vanityOrId(v, input) {
  if (/^\d+$/.test(v)) return { id: v };
  if (!/^[\p{L}\p{N}_.&'%-]+$/u.test(v))
    throw fail('"' + input + "\" isn't a valid LinkedIn Page vanity name.");
  return { vanity: v };
}

const shape = (o) => ({
  type: "organization",
  urn: "urn:li:organization:" + o.id,
  id: String(o.id),
  name: o.localizedName ?? Object.values(o.name?.localized ?? {})[0] ?? null,
  vanity: o.vanityName ?? null,
  organizationType: o.primaryOrganizationType ?? null,
  url: o.vanityName ? "https://www.linkedin.com/company/" + o.vanityName + "/" : null,
});

/**
 * Look up one LinkedIn Page with this account's token. Read-only; one LinkedIn call.
 * @returns {Promise<{ type, urn, id, name, vanity, organizationType, url }>}
 */
export async function lookupOrganization(ac, ref) {
  const li = createLinkedInClient(ac);
  let org;
  if (ref.vanity) {
    const { data } = await li.call({
      path: "/organizations",
      query: { q: "vanityName", vanityName: ref.vanity },
      operation: "organizations.byVanityName",
    });
    org = (data?.elements ?? []).find((e) => e?.id != null) ?? null;
    if (!org)
      throw fail(
        'No LinkedIn Page found for "' + ref.vanity + '". Check the Page URL or vanity name.',
        "not_found",
      );
  } else {
    const { data } = await li.call({
      url: "https://api.linkedin.com/rest/organizationsLookup?ids=List(" + enc(ref.id) + ")",
      operation: "organizations.lookup",
    });
    org = data?.results?.[String(ref.id)] ?? null;
    if (!org) throw fail("No LinkedIn Page found with id " + ref.id + ".", "not_found");
  }
  const out = shape(org);
  if (!out.name) throw fail("LinkedIn returned the Page without a name.", "server");
  return out;
}
