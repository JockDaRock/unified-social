import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createHttp, brightdata as bd, ProviderError } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";

const B = "https://api.brightdata.com";
let mock, http, client;
beforeEach(() => {
  mock = createMockHttp();
  http = createHttp({ fetch: mock.fetch });
  client = bd.createBrightDataClient({ http, apiKey: "k-123" });
});
afterEach(async () => mock.close());

describe("bright data client", () => {
  it("needs a key", () => {
    expect(() => bd.createBrightDataClient({ http, apiKey: "" })).toThrow(ProviderError);
  });

  it("triggers, polls progress and downloads a snapshot", async () => {
    const t = on(mock, B, "POST", "/datasets/v3/trigger", 200, { snapshot_id: "s_1" });
    const req = bd.requestFor("tiktok", "keyword", { term: "cold foam", records: 5 });
    expect(await client.trigger(req)).toBe("s_1");
    expect(t[0].query).toEqual({
      dataset_id: "gd_lu702nij2f790tmv9h",
      include_errors: "true",
      type: "discover_new",
      discover_by: "keyword",
    });
    expect(t[0].headers.authorization ?? t._headers.authorization).toBe("Bearer k-123");
    on(mock, B, "GET", "/datasets/v3/progress/s_1", 200, { status: "running" });
    expect(await client.progress("s_1")).toMatchObject({ status: "running" });
    on(mock, B, "GET", "/datasets/v3/snapshot/s_1", 202, { status: "building" });
    expect(await client.download("s_1")).toBeNull();
    const d = on(mock, B, "GET", "/datasets/v3/snapshot/s_1", 200, [{ post_id: "1" }]);
    expect(await client.download("s_1")).toEqual([{ post_id: "1" }]);
    expect(d[0].query.format).toBe("json");
  });

  it("classifies 429 as a rate limit with a back-off and 401 as auth", async () => {
    on(mock, B, "GET", "/datasets/v3/progress/s", 429, {}, { headers: { "retry-after": "90" } });
    const e = await client.progress("s").catch((x) => x);
    expect(e.kind).toBe("rate_limit");
    expect(e.retryAfterSec).toBe(90);
    on(mock, B, "GET", "/datasets/v3/snapshots", 401, { error: "bad key" });
    expect((await client.test("gd_lu702nij2f790tmv9h").catch((x) => x)).kind).toBe("auth");
  });

  it("builds profile URLs only for the right site (public pages, no logins)", () => {
    expect(bd.profileUrl("tiktok", "@brew")).toBe("https://www.tiktok.com/@brew");
    expect(bd.profileUrl("linkedin", "https://www.linkedin.com/in/jane-doe")).toBe(
      "https://www.linkedin.com/in/jane-doe/",
    );
    expect(() => bd.profileUrl("facebook", "https://evil.example/x")).toThrow();
    expect(bd.handleFromUrl("facebook", "https://www.facebook.com/BlueBottleCoffee/")).toBe(
      "BlueBottleCoffee",
    );
  });

  it("normalizes records and spots error records", () => {
    expect(bd.isErrorRecord({ error: "dead_page" })).toBe(true);
    const n = bd.normalizeRecord("reddit", {
      post_id: "r1",
      url: "https://www.reddit.com/r/coffee/comments/r1/",
      user_posted: "beanhead",
      title: "Foam",
      description: "tips",
      num_upvotes: 10,
      num_comments: 2,
      date_posted: "2026-10-21T10:00:00.000Z",
    });
    expect(n).toMatchObject({
      externalId: "r1",
      likes: 10,
      comments: 2,
      author: { handle: "beanhead" },
    });
    expect(n.text).toContain("Foam");
  });
});
