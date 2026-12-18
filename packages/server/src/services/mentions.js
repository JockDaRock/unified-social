import { linkedin } from "@unified-social/providers";
import { badRequest, notFound } from "./http-errors.js";

const iso = (d) => new Date(d).toISOString();
const ORG_URN = /^urn:li:organization:\d+$/;
const PERSON_URN = /^urn:li:(person|member):/;
export const MAX_MENTIONS = 20;

const parseList = (s) => {
  try {
    const v = JSON.parse(s || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

const isWord = (c) => c != null && /[\p{L}\p{N}_]/u.test(c);

/**
 * LinkedIn Page mentions: lookup, the per-workspace list of known/recent Pages, and validation of
 * mentions saved with post variants and reply drafts.
 */
export function createMentionsService({ db, connections, now = () => new Date() }) {
  const pageRow = db.prepare(
    "SELECT * FROM linkedin_mention_pages WHERE workspace_id = ? AND urn = ?",
  );

  function remember(workspaceId, page, accountId) {
    db.prepare(
      "INSERT INTO linkedin_mention_pages (workspace_id, urn, name, vanity, url, account_id, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT (workspace_id, urn) DO UPDATE SET name = excluded.name, vanity = excluded.vanity, url = excluded.url, account_id = excluded.account_id, resolved_at = excluded.resolved_at",
    ).run(workspaceId, page.urn, page.name, page.vanity, page.url, accountId ?? null, iso(now()));
  }

  function markUsed(workspaceId, mentions) {
    const st = db.prepare(
      "UPDATE linkedin_mention_pages SET last_used_at = ?, use_count = use_count + 1 WHERE workspace_id = ? AND urn = ?",
    );
    for (const urn of new Set((mentions ?? []).map((m) => m.urn)))
      st.run(iso(now()), workspaceId, urn);
  }

  /** Connected LinkedIn accounts of the workspace (Pages first). */
  function linkedInAccounts(workspaceId) {
    return db
      .prepare(
        "SELECT a.* FROM social_accounts a JOIN account_members m ON m.account_id = a.id WHERE m.workspace_id = ? AND a.platform = 'linkedin' AND a.status <> 'disconnected' ORDER BY a.id",
      )
      .all(workspaceId);
  }

  function pickAccount(workspaceId, accountId) {
    if (accountId != null) {
      const r = connections.getAccountRow(Number(accountId));
      if (workspaceId != null && !connections.isMember(r.id, workspaceId))
        throw notFound("Account " + accountId + " not found");
      if (r.platform !== "linkedin")
        throw badRequest("Account " + accountId + " is not a LinkedIn account.");
      if (r.status === "disconnected")
        throw badRequest("Account " + accountId + " is disconnected. Reconnect it in Setup.");
      return r;
    }
    const all = linkedInAccounts(workspaceId);
    const page = all.find((a) => String(a.external_id ?? "").includes(":organization:"));
    const r = page ?? all[0];
    if (!r)
      throw badRequest(
        "No connected LinkedIn account in this workspace. Connect LinkedIn in Setup to look up Pages.",
      );
    return r;
  }

  /**
   * Resolve a Page from a URL, vanity name or URN with a connected LinkedIn account's token.
   * Stores it as a known Page for the workspace.
   */
  async function lookup({ query, accountId }, workspaceId) {
    const ref = linkedin.parsePageRef(query);
    const acc = pickAccount(workspaceId, accountId);
    const page = await linkedin.lookupOrganization(connections.accountContext(acc.id), ref);
    remember(workspaceId, page, acc.id);
    const row = pageRow.get(workspaceId, page.urn);
    return {
      ...page,
      accountId: acc.id,
      // What the editor inserts for this Page (display text) and the mention to save with it.
      insertText: "@" + page.name,
      mention: { text: "@" + page.name, urn: page.urn, name: page.name, type: "organization" },
      lastUsedAt: row?.last_used_at ?? null,
    };
  }

  /** Pages looked up in this workspace; recently mentioned ones first, then recently looked up. */
  function recent(workspaceId, { limit = 10 } = {}) {
    return db
      .prepare(
        "SELECT urn, name, vanity, url, last_used_at, resolved_at, use_count FROM linkedin_mention_pages WHERE workspace_id = ? ORDER BY (last_used_at IS NULL), last_used_at DESC, resolved_at DESC LIMIT ?",
      )
      .all(workspaceId, Math.max(1, Math.min(50, Number(limit) || 10)))
      .map((r) => ({
        type: "organization",
        urn: r.urn,
        name: r.name,
        vanity: r.vanity,
        url: r.url,
        insertText: "@" + r.name,
        mention: { text: "@" + r.name, urn: r.urn, name: r.name, type: "organization" },
        lastUsedAt: r.last_used_at,
        resolvedAt: r.resolved_at,
        useCount: r.use_count,
      }));
  }

  const occurrences = (text, needle) => {
    const out = [];
    if (!needle) return out;
    let i = text.indexOf(needle);
    while (i >= 0) {
      out.push(i);
      i = text.indexOf(needle, i + 1);
    }
    return out;
  };

  /**
   * Validate and normalize mentions for a text.
   * Input: [{ text?, urn, name?, start? }]. text defaults to "@" + the Page's exact name.
   * Returns { mentions, dropped }:
   *  - strict (mentions sent by the caller): any problem is a 400 with a clear message.
   *  - not strict (mentions carried over from the stored version after the text changed): a
   *    mention whose text no longer occurs is dropped and reported in dropped.
   */
  function normalize(input, text, { platform, workspaceId, strict = true, where = "post" } = {}) {
    if (input == null) return { mentions: [], dropped: [] };
    if (!Array.isArray(input)) throw badRequest("mentions must be a list.");
    if (!input.length) return { mentions: [], dropped: [] };
    if (platform !== "linkedin") {
      if (!strict) return { mentions: [], dropped: [] };
      throw badRequest(
        "Mentions are supported for LinkedIn only; remove mentions from the " +
          (platform ?? "other") +
          " " +
          where +
          ".",
      );
    }
    if (input.length > MAX_MENTIONS)
      throw badRequest("At most " + MAX_MENTIONS + " mentions per " + where + ".");
    const s = String(text ?? "");
    const mentions = [];
    const dropped = [];
    const taken = [];
    const drop = (m, reason) => {
      if (strict) throw badRequest(reason);
      dropped.push({ ...m, reason });
    };
    for (const raw of input) {
      if (!raw || typeof raw !== "object") throw badRequest("Each mention must be an object.");
      const urn = String(raw.urn ?? "").trim();
      if (PERSON_URN.test(urn) || raw.type === "person")
        throw badRequest(
          "Mentioning people on LinkedIn isn't supported yet (only Pages). Remove the person mention " +
            (urn || "") +
            ".",
        );
      if (!ORG_URN.test(urn))
        throw badRequest(
          'Mention URN "' +
            urn +
            '" is not a LinkedIn Page (expected urn:li:organization:<id>). Look the Page up first.',
        );
      const known = pageRow.get(workspaceId, urn);
      if (!known) {
        drop(
          raw,
          "LinkedIn Page " +
            urn +
            " hasn't been looked up in this workspace. Resolve it first (GET /v1/linkedin/mentions/lookup or the MCP tool lookup_linkedin_mention) and use the urn it returns.",
        );
        continue;
      }
      if (raw.name != null && raw.name !== known.name) {
        drop(
          raw,
          'Mention name "' +
            raw.name +
            "\" doesn't match the Page's exact name \"" +
            known.name +
            '". LinkedIn shows a mention as plain text unless the name matches exactly.',
        );
        continue;
      }
      const mtext = raw.text != null ? String(raw.text) : "@" + known.name;
      if (mtext !== known.name && mtext !== "@" + known.name) {
        drop(
          raw,
          'Mention text "' +
            mtext +
            '" must be the Page\'s exact name "' +
            known.name +
            '" or "@' +
            known.name +
            '".',
        );
        continue;
      }
      const free = (i) => !taken.some(([a, b]) => i < b && i + mtext.length > a);
      let start;
      if (raw.start != null) {
        const at = Number(raw.start);
        if (!Number.isInteger(at) || s.slice(at, at + mtext.length) !== mtext || !free(at)) {
          // Carried-over mention whose position moved: look for its text elsewhere.
          const found = strict ? [] : occurrences(s, mtext).filter(free);
          if (!found.length) {
            drop(
              raw,
              'Mention "' +
                mtext +
                '" is not at position ' +
                raw.start +
                " in the " +
                where +
                " text.",
            );
            continue;
          }
          start = found[0];
        } else start = at;
      } else {
        const found = occurrences(s, mtext).filter(free);
        // Prefer a whole word ("@Cisco" not inside "@CiscoLive").
        start =
          found.find(
            (i) => !isWord(s[i + mtext.length]) && (mtext.startsWith("@") || !isWord(s[i - 1])),
          ) ??
          found[0] ??
          null;
        if (start == null) {
          drop(
            raw,
            'Mention "' +
              mtext +
              "\" doesn't appear in the " +
              where +
              " text. Write it exactly as given (LinkedIn needs the Page's exact name).",
          );
          continue;
        }
      }
      taken.push([start, start + mtext.length]);
      mentions.push({
        text: mtext,
        start,
        length: mtext.length,
        urn,
        name: known.name,
        type: "organization",
      });
    }
    mentions.sort((a, b) => a.start - b.start);
    return { mentions, dropped };
  }

  /**
   * Before approval: LinkedIn mentions that no longer sit in their text (e.g. the text was edited
   * without resending mentions). Returns messages; empty when all is well.
   */
  function staleProblems(text, mentions) {
    const list = Array.isArray(mentions) ? mentions : parseList(mentions);
    const s = String(text ?? "");
    return list
      .filter((m) => s.slice(m.start, m.start + m.length) !== m.text)
      .map(
        (m) =>
          'LinkedIn mention "' +
          m.text +
          '" is no longer in the text at its saved position. Edit the post and pick the Page again, or remove the mention.',
      );
  }

  return {
    lookup,
    recent,
    normalize,
    markUsed,
    staleProblems,
    parseStored: parseList,
  };
}
