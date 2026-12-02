import { describe, expect, it } from "vitest";
import { agoMinutes, buildRows, childrenByPost, postIdOf } from "../src/lib/inbox-threads.js";

const it_ = (id, type, extra = {}) => ({
  id,
  type,
  key: `1:${id}`,
  postKey: type === "post" ? `1:${id}` : null,
  parentKey: null,
  isOwn: false,
  needsReply: false,
  ts: 0,
  ...extra,
});
const items = [
  it_("P1", "post", { isOwn: true, ts: 100 }),
  it_("C1", "comment", { postKey: "1:P1", parentKey: "1:P1", needsReply: true, ts: 200 }),
  it_("R1", "reply", { postKey: "1:P1", parentKey: "1:C1", isOwn: true, ts: 300 }),
  it_("C2", "comment", { postKey: "1:P1", needsReply: true, ts: 150 }),
  it_("P2", "post", { isOwn: true, ts: 250 }),
  it_("M1", "mention", { needsReply: true, ts: 260 }),
  it_("O1", "comment", { postKey: "1:GONE", needsReply: true, ts: 50 }),
];
const ids = (rows) => rows.map((r) => `${"  ".repeat(r.depth)}${r.item.id}`);

describe("inbox threads", () => {
  it("parses example 'ago' strings", () => {
    expect([agoMinutes("4m"), agoMinutes("2h"), agoMinutes("3d"), agoMinutes("")]).toEqual([
      4, 120, 4320, 0,
    ]);
  });

  it("orders a post's thread oldest first with replies under their comment", () => {
    expect(
      childrenByPost(items)
        .get("1:P1")
        .map((r) => [r.item.id, r.depth]),
    ).toEqual([
      ["C2", 1],
      ["C1", 1],
      ["R1", 2],
    ]);
  });

  it("groups children under collapsed posts, newest activity first", () => {
    const rows = buildRows(items, { view: "all" });
    // P1's newest activity is R1 (300), so it sorts above M1 (260) and P2 (250).
    expect(ids(rows)).toEqual(["P1", "M1", "P2", "O1"]);
    expect(rows[0]).toMatchObject({ count: 3, needs: 2, expanded: false });
    expect(ids(buildRows(items, { view: "all", expanded: new Set(["P1"]) }))).toEqual([
      "P1",
      "  C2",
      "  C1",
      "    R1",
      "M1",
      "P2",
      "O1",
    ]);
  });

  it("Posts, Needs reply and Mentions views", () => {
    expect(ids(buildRows(items, { view: "post" }))).toEqual(["P1", "P2"]);
    expect(ids(buildRows(items, { view: "needs_reply" }))).toEqual(["M1", "C1", "C2", "O1"]);
    expect(ids(buildRows(items, { view: "mention" }))).toEqual(["M1"]);
  });

  it("finds the post row that holds an item", () => {
    expect(postIdOf(items, items[2])).toBe("P1");
    expect(postIdOf(items, items[0])).toBe("P1");
    expect(postIdOf(items, items[6])).toBeNull();
  });
});
