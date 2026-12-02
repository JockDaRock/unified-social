/**
 * Grouping for the Unified Inbox: posts are parents, their comments and replies are children.
 * Works on the view shape both inbox modes produce:
 *   { id, type, isOwn, needsReply, key, postKey, parentKey, ts }  (ts: epoch ms, larger = newer)
 * `key` identifies the item on its platform, `postKey` the post it belongs to (a post's postKey is
 * its own key) and `parentKey` the comment a reply answers. Keys include the account so two
 * accounts can never share a thread.
 */

/** "4m" / "2h" / "3d" -> minutes ago (example data has no timestamps). */
export function agoMinutes(s) {
  const m = /^(\d+)\s*([mhd])/.exec(String(s ?? ""));
  if (!m) return 0;
  return Number(m[1]) * { m: 1, h: 60, d: 1440 }[m[2]];
}

/** postKey -> children of that post, in conversation order (each comment then its replies). */
export function childrenByPost(items) {
  const byPost = new Map();
  for (const it of items) {
    if (it.type === "post" || !it.postKey) continue;
    if (!byPost.has(it.postKey)) byPost.set(it.postKey, []);
    byPost.get(it.postKey).push(it);
  }
  for (const [k, list] of byPost) byPost.set(k, orderTree(list, k));
  return byPost;
}

/** Comments oldest first, each followed by its replies (depth 1 = comment, 2 = reply). */
export function orderTree(list, postKey) {
  const asc = [...list].sort((a, b) => a.ts - b.ts);
  const keys = new Set(asc.map((x) => x.key));
  const kids = new Map();
  const roots = [];
  for (const it of asc) {
    const p =
      it.parentKey && it.parentKey !== postKey && keys.has(it.parentKey) ? it.parentKey : null;
    if (p) {
      if (!kids.has(p)) kids.set(p, []);
      kids.get(p).push(it);
    } else roots.push(it);
  }
  const out = [];
  const walk = (it, depth) => {
    out.push({ item: it, depth });
    for (const c of kids.get(it.key) ?? []) walk(c, Math.min(depth + 1, 2));
  };
  roots.forEach((r) => walk(r, 1));
  return out;
}

/**
 * Rows for the conversation list.
 * view: "all" (posts with their threads, plus items whose post is not in the inbox),
 *       "post" (posts only), "needs_reply" (flat), "mention" (flat).
 * Returns [{ item, depth, count?, needs?, expanded? }]. depth 0 = a top row.
 */
export function buildRows(items, { view = "all", expanded = new Set() } = {}) {
  const newest = (a, b) => b.ts - a.ts;
  if (view === "needs_reply")
    return items
      .filter((i) => i.needsReply)
      .sort(newest)
      .map((item) => ({ item, depth: 0 }));
  if (view === "mention")
    return items
      .filter((i) => i.type === "mention")
      .sort(newest)
      .map((item) => ({ item, depth: 0 }));
  const kids = childrenByPost(items);
  const posts = items.filter((i) => i.type === "post");
  const postKeys = new Set(posts.map((p) => p.key));
  // A post sorts by its latest activity (its newest comment counts).
  const activity = (p) => Math.max(p.ts, ...(kids.get(p.key) ?? []).map((c) => c.item.ts));
  const roots = posts.map((p) => ({ item: p, ts: activity(p) }));
  if (view !== "post")
    for (const i of items)
      if (i.type !== "post" && !(i.postKey && postKeys.has(i.postKey)))
        roots.push({ item: i, ts: i.ts });
  roots.sort((a, b) => b.ts - a.ts);
  const rows = [];
  for (const { item } of roots) {
    if (item.type !== "post") {
      rows.push({ item, depth: 0 });
      continue;
    }
    const children = kids.get(item.key) ?? [];
    const open = expanded.has(item.id);
    rows.push({
      item,
      depth: 0,
      count: children.length,
      needs: children.filter((c) => c.item.needsReply).length,
      expanded: open,
    });
    if (open) rows.push(...children);
  }
  return rows;
}

/** The post row id that holds an item (for auto-expanding the selected item's thread). */
export function postIdOf(items, item) {
  if (!item || item.type === "post") return item?.id ?? null;
  return items.find((p) => p.type === "post" && p.key === item.postKey)?.id ?? null;
}
