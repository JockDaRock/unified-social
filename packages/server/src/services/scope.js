import { notFound } from "./http-errors.js";

/**
 * Which workspace a row belongs to. Used by the route guard (`config.scope`) and by services that
 * receive ids in request bodies, so one workspace can never read or change another's rows.
 * A row from another workspace is reported as "not found" (its existence is not revealed).
 */
const OWNER_SQL = {
  account: "SELECT workspace_id FROM social_accounts WHERE id = ?",
  post: "SELECT workspace_id FROM posts WHERE id = ?",
  campaign: "SELECT workspace_id FROM campaigns WHERE id = ?",
  inbox:
    "SELECT a.workspace_id FROM inbox_items i JOIN social_accounts a ON a.id = i.account_id WHERE i.id = ?",
  reply:
    "SELECT a.workspace_id FROM reply_drafts r JOIN inbox_items i ON i.id = r.inbox_item_id JOIN social_accounts a ON a.id = i.account_id WHERE r.id = ?",
  topic: "SELECT workspace_id FROM topics WHERE id = ?",
  influencer: "SELECT workspace_id FROM influencers WHERE id = ?",
  idea: "SELECT workspace_id FROM trend_ideas WHERE id = ?",
  influencer_post:
    "SELECT i.workspace_id FROM influencer_posts p JOIN influencers i ON i.id = p.influencer_id WHERE p.id = ?",
  suggestion:
    "SELECT i.workspace_id FROM engagement_suggestions s JOIN influencer_posts p ON p.id = s.influencer_post_id JOIN influencers i ON i.id = p.influencer_id WHERE s.id = ?",
};
// Accounts can be shared with more than one workspace (account_workspaces, migration 010), so
// account-owned rows belong to every workspace the account is a member of.
const MEMBER_SQL = {
  account: "SELECT 1 FROM account_members WHERE account_id = ? AND workspace_id = ?",
  inbox:
    "SELECT 1 FROM inbox_items i JOIN account_members m ON m.account_id = i.account_id WHERE i.id = ? AND m.workspace_id = ?",
  reply:
    "SELECT 1 FROM reply_drafts r JOIN inbox_items i ON i.id = r.inbox_item_id JOIN account_members m ON m.account_id = i.account_id WHERE r.id = ? AND m.workspace_id = ?",
};
const LABEL = {
  account: "Account",
  post: "Post",
  campaign: "Campaign",
  inbox: "Inbox item",
  reply: "Reply draft",
  topic: "Topic",
  influencer: "Influencer",
  idea: "Idea",
  influencer_post: "Post",
  suggestion: "Suggestion",
};

export function createScope(db) {
  const stmts = Object.fromEntries(
    Object.entries(OWNER_SQL).map(([k, sql]) => [k, db.prepare(sql).pluck()]),
  );
  const members = Object.fromEntries(
    Object.entries(MEMBER_SQL).map(([k, sql]) => [k, db.prepare(sql).pluck()]),
  );

  /** Home workspace of the row (for shared accounts: the account's home). @returns {number|null} */
  function workspaceOf(kind, id) {
    const st = stmts[kind];
    if (!st) throw new Error(`Unknown scope kind ${kind}`);
    return st.get(Number(id)) ?? null;
  }

  /** Throw 404 unless row `id` of `kind` belongs to `workspaceId`. */
  function assertIn(workspaceId, kind, id) {
    if (members[kind]) {
      if (!members[kind].get(Number(id), Number(workspaceId)))
        throw notFound(`${LABEL[kind]} ${id} not found in this workspace`);
      return;
    }
    const w = workspaceOf(kind, id);
    if (w == null || w !== Number(workspaceId))
      throw notFound(`${LABEL[kind]} ${id} not found in this workspace`);
  }

  /** Workspace of an audit resource like "post:12"; null when it is not workspace data. */
  function workspaceOfResource(resource) {
    const m = /^(account|post|campaign|inbox|reply|topic|influencer|idea):(\d+)$/.exec(
      resource ?? "",
    );
    return m ? workspaceOf(m[1], m[2]) : null;
  }

  return { workspaceOf, assertIn, workspaceOfResource };
}
