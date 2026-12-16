import { badRequest, HttpError } from "./http-errors.js";

/**
 * Optional in-app AI helpers (off by default). Every helper only drafts: replies become reply
 * drafts, ideas become 'suggested' posts, adaptations/rewrites are returned to the editor.
 * Nothing here approves, schedules, publishes or sends.
 */
export const TONES = ["Friendly", "Professional", "Playful", "Empathetic"];

const PLATFORM_NAMES = {
  x: "X",
  facebook: "Facebook",
  instagram: "Instagram",
  linkedin: "LinkedIn",
  tiktok: "TikTok",
  reddit: "Reddit",
};
// Only limits confirmed in official docs are passed to the model (see docs/PLATFORM-NOTES.md).
const VERIFIED_LIMITS = { x: 280, instagram: 2200 };

/** Pull the first JSON object/array out of a model reply. */
export function extractJson(text) {
  const s = String(text ?? "");
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fence ? fence[1] : s;
  const start = body.search(/[[{]/);
  if (start < 0) throw new Error("AI reply did not contain JSON");
  const open = body[start];
  const close = open === "{" ? "}" : "]";
  const end = body.lastIndexOf(close);
  return JSON.parse(body.slice(start, end + 1));
}

export function createAssistService({
  db,
  ai,
  posts,
  inbox,
  analytics,
  connections,
  audit,
  config,
  scope,
}) {
  const client = () => ai.client;
  const ensureEnabled = () => {
    if (!client().status().enabled)
      throw new HttpError(
        409,
        "ai_disabled",
        "In-app AI is off. Turn it on in Settings → AI, or drive drafts from an agent via MCP.",
      );
  };
  const brand = () => "the brand's own voice: friendly, clear and concise";
  const ask = async (system, user, maxTokens = 600) => {
    ensureEnabled();
    return String(
      await client().complete({ system, messages: [{ role: "user", content: user }], maxTokens }),
    ).trim();
  };
  const model = () => config.ai.model ?? null;

  async function suggestReply({ inboxItemId, tone = "Friendly" }, principal) {
    scope.assertIn(principal.workspaceId, "inbox", inboxItemId);
    const item = inbox.getItem(inboxItemId);
    const limit = VERIFIED_LIMITS[item.platform];
    const text = await ask(
      `You write replies for a brand's social media inbox in ${brand()}. Tone: ${tone}. Reply with the reply text only, no quotes.${limit ? ` Keep it under ${limit} characters.` : ""}`,
      `Platform: ${PLATFORM_NAMES[item.platform] ?? item.platform}\nType: ${item.type}\nFrom: ${item.author ?? "unknown"}\n${item.post_text ? `On our post: ${item.post_text}\n` : ""}Message: ${item.text}`,
      300,
    );
    const existing = db
      .prepare(
        "SELECT * FROM reply_drafts WHERE inbox_item_id = ? AND status = 'draft' AND created_by = 'ai' ORDER BY id DESC",
      )
      .get(inboxItemId);
    let id;
    if (existing) {
      db.prepare("UPDATE reply_drafts SET text = ?, tone = ?, model = ? WHERE id = ?").run(
        text,
        tone,
        model(),
        existing.id,
      );
      id = existing.id;
    } else {
      id = Number(
        db
          .prepare(
            "INSERT INTO reply_drafts (inbox_item_id, text, tone, model, status, created_by) VALUES (?, ?, ?, ?, 'draft', 'ai')",
          )
          .run(inboxItemId, text, tone, model()).lastInsertRowid,
      );
    }
    audit({
      actor: principal.actor,
      action: "ai.reply_suggestion",
      resource: `inbox:${inboxItemId}`,
      detail: { tone },
    });
    return db.prepare("SELECT * FROM reply_drafts WHERE id = ?").get(id);
  }

  async function classifyInbox({ ids } = {}, principal) {
    ensureEnabled();
    const rows = ids?.length
      ? db
          .prepare(
            `SELECT i.* FROM inbox_items i JOIN social_accounts a ON a.id = i.account_id
             WHERE a.id IN (SELECT account_id FROM account_members WHERE workspace_id = ?) AND i.id IN (${ids.map(() => "?").join(",")})`,
          )
          .all(principal.workspaceId, ...ids)
      : db
          .prepare(
            `SELECT i.* FROM inbox_items i JOIN social_accounts a ON a.id = i.account_id
             WHERE a.id IN (SELECT account_id FROM account_members WHERE workspace_id = ?) AND i.status = 'open' AND i.sentiment IS NULL ORDER BY i.received_at DESC LIMIT 20`,
          )
          .all(principal.workspaceId);
    if (!rows.length) return { classified: 0 };
    const out = await ask(
      'Classify each social media message. Reply with JSON only: [{"id":number,"sentiment":"positive|neutral|negative","intent":"short label, e.g. Question · Location","priority":"Urgent|High|Normal|Low"}]',
      rows.map((r) => `id=${r.id} [${r.type}] ${r.author ?? ""}: ${r.text}`).join("\n"),
      800,
    );
    let parsed;
    try {
      parsed = extractJson(out);
    } catch {
      throw new HttpError(
        502,
        "ai_bad_output",
        "The AI reply could not be read as JSON. Try again.",
      );
    }
    const up = db.prepare(
      "UPDATE inbox_items SET sentiment = ?, intent = ?, priority = ?, classified_by = 'ai' WHERE id = ?",
    );
    let n = 0;
    for (const c of Array.isArray(parsed) ? parsed : []) {
      if (!rows.some((r) => r.id === c.id)) continue;
      const sentiment = ["positive", "neutral", "negative"].includes(c.sentiment)
        ? c.sentiment
        : null;
      const priority = ["Urgent", "High", "Normal", "Low"].includes(c.priority) ? c.priority : null;
      up.run(sentiment, String(c.intent ?? "").slice(0, 80) || null, priority, c.id);
      n++;
    }
    audit({
      actor: principal.actor,
      workspaceId: principal.workspaceId,
      action: "ai.classify_inbox",
      detail: { classified: n },
    });
    return { classified: n };
  }

  async function adapt({ content, platforms }, principal) {
    if (!platforms?.length) throw badRequest("Pick at least one platform.");
    const out = await ask(
      `You adapt one social post for several platforms in ${brand()}. Keep the meaning; follow each platform's norms (hashtags, length, tone). Reply with JSON only: {"<platform>": "text", ...} using exactly these keys: ${platforms.join(", ")}.`,
      `${platforms.map((p) => `${p}${VERIFIED_LIMITS[p] ? ` (max ${VERIFIED_LIMITS[p]} characters)` : ""}`).join(", ")}\n\nPost:\n${content}`,
      1500,
    );
    let parsed;
    try {
      parsed = extractJson(out);
    } catch {
      throw new HttpError(
        502,
        "ai_bad_output",
        "The AI reply could not be read as JSON. Try again.",
      );
    }
    const variants = {};
    for (const p of platforms) if (typeof parsed[p] === "string") variants[p] = parsed[p].trim();
    audit({
      actor: principal.actor,
      workspaceId: principal.workspaceId,
      action: "ai.adapt",
      detail: { platforms },
    });
    return { variants };
  }

  async function rewrite({ content, instruction, platform }, principal) {
    const limit = VERIFIED_LIMITS[platform];
    const text = await ask(
      `You rewrite social posts in ${brand()}. Reply with the rewritten post only.${limit ? ` Keep it under ${limit} characters.` : ""}`,
      `${instruction ? `Instruction: ${instruction}\n` : ""}Post:\n${content}`,
      800,
    );
    audit({
      actor: principal.actor,
      workspaceId: principal.workspaceId,
      action: "ai.rewrite",
      detail: { platform: platform ?? null },
    });
    return { text };
  }

  async function ideas({ count = 3, topic } = {}, principal) {
    const accounts = connections
      .listAccounts({ workspaceId: principal.workspaceId })
      .filter((a) => a.status === "connected");
    const platforms = [...new Set(accounts.map((a) => a.platform))];
    const recent = db
      .prepare("SELECT content FROM posts WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 8")
      .pluck()
      .all(principal.workspaceId);
    const out = await ask(
      `You suggest social media post ideas in ${brand()}. Reply with JSON only: [{"title":"short","content":"full post text","platforms":[...]}]. Use only these platforms: ${platforms.join(", ") || "x"}.`,
      `Give ${count} fresh ideas${topic ? ` about “${topic}”` : ""}. Avoid repeating these recent posts:\n${recent.map((c) => `- ${c.slice(0, 140)}`).join("\n")}`,
      1500,
    );
    let parsed;
    try {
      parsed = extractJson(out);
    } catch {
      throw new HttpError(
        502,
        "ai_bad_output",
        "The AI reply could not be read as JSON. Try again.",
      );
    }
    const created = [];
    for (const idea of (Array.isArray(parsed) ? parsed : []).slice(0, count)) {
      if (!idea?.content) continue;
      const variants = (idea.platforms ?? [])
        .map((p) => accounts.find((a) => a.platform === p))
        .filter(Boolean)
        .map((a) => ({ accountId: a.id }));
      created.push(
        posts.createDraft(
          { content: String(idea.content).slice(0, 10000), variants, status: "suggested" },
          { ...principal, actor: "ai" },
        ),
      );
    }
    audit({
      actor: principal.actor,
      workspaceId: principal.workspaceId,
      action: "ai.ideas",
      detail: { created: created.length, topic: topic ?? null },
    });
    return { posts: created };
  }

  async function analyticsSummary({ days = 30 } = {}, principal) {
    const o = analytics.overview({ days, workspaceId: principal.workspaceId });
    if (!o.accounts.length) throw badRequest("Connect an account and sync analytics first.");
    const text = await ask(
      "You are a social media analyst. In 2 short sentences, summarise what changed and suggest one action. Use only the numbers given; say if data is missing.",
      JSON.stringify({ kpis: o.kpis, accounts: o.accounts, notes: o.notes }),
      250,
    );
    audit({
      actor: principal.actor,
      workspaceId: principal.workspaceId,
      action: "ai.analytics_summary",
      detail: { days },
    });
    return { text };
  }

  async function copilot({ question }, principal) {
    const w = principal.workspaceId;
    const counts = {
      openInbox: db
        .prepare(
          "SELECT COUNT(*) FROM inbox_items i JOIN social_accounts a ON a.id = i.account_id WHERE a.id IN (SELECT account_id FROM account_members WHERE workspace_id = ?) AND i.status = 'open'",
        )
        .pluck()
        .get(w),
      drafts: db
        .prepare(
          "SELECT COUNT(*) FROM posts WHERE workspace_id = ? AND status IN ('draft','suggested')",
        )
        .pluck()
        .get(w),
      scheduled: db
        .prepare("SELECT COUNT(*) FROM posts WHERE workspace_id = ? AND status = 'scheduled'")
        .pluck()
        .get(w),
    };
    const text = await ask(
      "You are the Copilot inside a local social media manager. You can explain and suggest, but you cannot publish or send anything; the user approves everything. Be brief.",
      `Workspace: ${JSON.stringify(counts)}\nQuestion: ${question}`,
      500,
    );
    audit({ actor: principal.actor, workspaceId: principal.workspaceId, action: "ai.copilot" });
    return { text };
  }

  return { suggestReply, classifyInbox, adapt, rewrite, ideas, analyticsSummary, copilot, TONES };
}
