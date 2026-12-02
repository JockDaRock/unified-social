import { describe, it, expect } from "vitest";
import { xDiscover, igDiscover, X_PRICES } from "../src/index.js";

describe("X discovery helpers", () => {
  it("builds self-serve queries without retweets, within 512 chars", () => {
    expect(xDiscover.buildQuery("#ColdFoam")).toBe("#ColdFoam -is:retweet");
    expect(xDiscover.buildQuery("cold foam")).toBe('"cold foam" -is:retweet');
    expect(xDiscover.buildQuery('say "hi" there')).toBe('"say hi there" -is:retweet');
    expect(xDiscover.buildQuery("a ".repeat(400)).length).toBeLessThanOrEqual(512);
  });
  it("estimates worst-case cost from the published prices", () => {
    expect(X_PRICES).toMatchObject({ postRead: 0.005, userRead: 0.01, countsRecent: 0.005 });
    expect(xDiscover.estimateTermRefresh(10)).toBe(0.155);
    expect(xDiscover.estimateCreatorLookup(10)).toBe(0.06);
  });
  it("rejects invalid usernames before calling X", async () => {
    await expect(xDiscover.lookupCreator({}, "not a user!")).rejects.toMatchObject({
      kind: "invalid",
    });
  });
});

describe("Instagram discovery helpers", () => {
  it("normalizes hashtags", () => {
    expect(igDiscover.normalizeHashtag("#Cold Foam!")).toBe("coldfoam");
    expect(igDiscover.normalizeHashtag("café_au_lait")).toBe("café_au_lait");
    expect(igDiscover.IG_HASHTAG_WEEKLY_MAX).toBe(30);
  });
  it("refuses Instagram Login accounts (Facebook Login only)", async () => {
    const ac = {
      app: { clientSecret: "s" },
      account: { externalId: "IG1", connector: "instagram_login" },
      tokens: { accessToken: "t" },
      http: {},
    };
    await expect(igDiscover.hashtagId(ac, "coldfoam")).rejects.toMatchObject({
      kind: "permission",
    });
  });
});
