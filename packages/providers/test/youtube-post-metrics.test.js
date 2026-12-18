import { describe, it, expect } from "vitest";
import * as yt from "../src/youtube/adapter.js";
import { YT_LIMITS, classifyYoutubeError } from "../src/youtube/client.js";
import { ProviderError } from "../src/lib/http.js";

function fakeHttp(handler) {
  const calls = [];
  return {
    calls,
    async request(req) {
      calls.push(req);
      const res = handler(req);
      const status = res.status ?? 200;
      const headers = new Headers();
      if (status >= 300) {
        const e = classifyYoutubeError(status, res.data, headers);
        throw new ProviderError(e.message, { provider: "youtube", ...e });
      }
      return { status, data: res.data ?? null, headers };
    },
  };
}
function quota(usedGeneral = 0) {
  const used = { general: usedGeneral, "videos.insert": 0 };
  return {
    used,
    guard(bucket, units) {
      if (used[bucket] + units > YT_LIMITS[bucket])
        throw new ProviderError("quota exceeded", { provider: "youtube", kind: "quota" });
    },
    consume(bucket, units) {
      used[bucket] += units;
    },
  };
}
const acOf = (http, q = quota()) => ({
  app: { clientId: "cid", clientSecret: "s" },
  tokens: {
    accessToken: "AT",
    refreshToken: "RT",
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  },
  http,
  quota: q,
  account: { externalId: "UC1", meta: { channelId: "UC1" } },
});
const NOW = new Date("2026-12-18T04:00:00Z");

describe("YouTube fetchPostMetrics", () => {
  it("reads statistics in batches of 50 ids, 1 quota unit per call", async () => {
    const ids = Array.from({ length: 120 }, (_, i) => "v" + i);
    const http = fakeHttp((req) => {
      const u = new URLSearchParams(req.query);
      expect(u.get("part")).toBe("statistics");
      const list = u.get("id").split(",");
      expect(list.length).toBeLessThanOrEqual(50);
      return {
        data: {
          items: list.map((id) => ({
            id,
            statistics: { viewCount: "7", likeCount: "2", commentCount: "1" },
          })),
        },
      };
    });
    const q = quota();
    const r = await yt.fetchPostMetrics(
      acOf(http, q),
      ids.map((externalId) => ({ externalId })),
      { now: NOW },
    );
    expect(http.calls).toHaveLength(3);
    expect(q.used.general).toBe(3);
    expect(r.read).toBe(120);
    expect(r.failed).toEqual([]);
    expect(r.snapshots).toHaveLength(360);
    expect(r.snapshots[0]).toEqual({
      targetType: "post",
      externalId: "v0",
      metric: "view_count",
      date: "2026-12-18",
      value: 7,
    });
  });

  it("notes videos YouTube does not return and skips counts that are hidden", async () => {
    const http = fakeHttp(() => ({
      data: { items: [{ id: "a", statistics: { viewCount: "12", commentCount: "0" } }] },
    }));
    const r = await yt.fetchPostMetrics(acOf(http), [{ externalId: "a" }, { externalId: "gone" }], {
      now: NOW,
    });
    expect(r.read).toBe(1);
    expect(r.snapshots.map((s) => [s.metric, s.value])).toEqual([
      ["view_count", 12],
      ["comment_count", 0],
    ]);
    expect(r.failed).toEqual([expect.objectContaining({ externalId: "gone" })]);
  });

  it("respects the local quota guard without throwing", async () => {
    const http = fakeHttp(() => ({ data: { items: [] } }));
    const r = await yt.fetchPostMetrics(
      acOf(http, quota(YT_LIMITS.general)),
      [{ externalId: "a" }],
      { now: NOW },
    );
    expect(http.calls).toHaveLength(0);
    expect(r.snapshots).toEqual([]);
    expect(r.failed).toEqual([expect.objectContaining({ externalId: "a", kind: "quota" })]);
  });

  it("keeps earlier batches when a later batch fails", async () => {
    const ids = Array.from({ length: 60 }, (_, i) => "v" + i);
    let n = 0;
    const http = fakeHttp((req) => {
      if (++n === 2) return { status: 500, data: { error: { message: "boom" } } };
      const list = new URLSearchParams(req.query).get("id").split(",");
      return { data: { items: list.map((id) => ({ id, statistics: { viewCount: "1" } })) } };
    });
    const r = await yt.fetchPostMetrics(
      acOf(http),
      ids.map((externalId) => ({ externalId })),
      { now: NOW },
    );
    expect(r.read).toBe(50);
    expect(r.failed).toHaveLength(10);
  });
});
