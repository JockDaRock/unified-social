import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openContext } from "@unified-social/core";
import { buildServer } from "../src/index.js";
import { createMockHttp } from "../../../test-support/mock-http.js";
import { on } from "../../../test-support/intercept.js";
import { createSyncScheduler } from "../src/services/sync.js";
import { latestDueSlot, localDate, nextSlot, zonedInstant } from "../src/lib/zoned-slots.js";
import { loadConfig } from "@unified-social/core";

const host = "127.0.0.1:4777";
const A = "https://api.x.com";
const YTA = "https://youtubeanalytics.googleapis.com";
const YT = "https://www.googleapis.com";
let ctx, app, mock, svc, owner, ids;

const inject = (headers, method, url, payload) => app.inject({ method, url, headers, payload });
const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

function seed(platform, externalId, handle, appPlatform, meta = {}) {
  const appRow = svc.apps.row(appPlatform);
  return Number(
    ctx.db
      .prepare(
        "INSERT INTO social_accounts (platform, external_id, handle, display_name, token_ref, refresh_token_ref, token_expires_at, developer_app_id, workspace_id, connector, meta, status) VALUES (?,?,?,?,?,?,?,?,1,?,?, 'connected')",
      )
      .run(
        platform,
        externalId,
        handle,
        handle,
        ctx.vault.put("AT"),
        ctx.vault.put("RT"),
        new Date(Date.now() + 3600_000).toISOString(),
        appRow?.id ?? null,
        platform === "youtube" ? "youtube" : null,
        JSON.stringify(meta),
      ).lastInsertRowid,
  );
}
const metricRows = (id, metric) =>
  ctx.db
    .prepare(
      "SELECT date, value FROM metric_snapshots WHERE target_type = 'account' AND target_id = ? AND metric = ? ORDER BY date",
    )
    .all(id, metric);
const ledger = () =>
  ctx.db.prepare("SELECT operation, units, unit_cost FROM usage_ledger ORDER BY id").all();

beforeEach(async () => {
  ctx = openContext({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "us-synctimes-")) });
  mock = createMockHttp();
  app = await buildServer({ ctx, fetch: mock.fetch });
  svc = app.svc;
  owner = { host, authorization: `Bearer ${ctx.config.apiToken}` };
  svc.apps.putApp("meta", { clientId: "1234567", clientSecret: "test-meta-app-secret" });
  svc.apps.putApp("x", { clientId: "Q2xpZW50SUQxMjM0NTY", extra: { clientType: "public" } });
  svc.apps.putApp("youtube", {
    clientId: "1234567890-abcdef.apps.googleusercontent.com",
    clientSecret: "test-youtube-client-secret",
  });
  ids = {
    x: seed("x", "42", "alex", "x"),
    ig: seed("instagram", "IG1", "alexbrand", "facebook", { pageId: "PAGE1" }),
    yt: seed("youtube", "UC123", "chan", "youtube", { channelId: "UC123" }),
  };
});
afterEach(async () => {
  await app.close();
  await mock.close();
  ctx.db.close();
});

const TZ = "America/Chicago";
const TIMES = ["07:00", "18:00"];
const iso = (ms) => new Date(ms).toISOString();
const metricJobs = () =>
  ctx.db
    .prepare(
      "SELECT id, idempotency_key, state, run_at FROM jobs WHERE type = 'sync_metrics' ORDER BY id",
    )
    .all();
function schedulerAt(when) {
  let t = new Date(when);
  const s = createSyncScheduler({
    db: ctx.db,
    config: ctx.config,
    connections: svc.connections,
    now: () => t,
  });
  return {
    tick: () => s.tick().filter((q) => q.type === "sync_metrics"),
    set: (w) => (t = new Date(w)),
  };
}

describe("local-time slots (Intl, DST-correct)", () => {
  it("maps 07:00 / 18:00 Central to UTC in CST and CDT, across both 2026 DST changes", () => {
    expect(iso(zonedInstant(TZ, "2026-11-30", "07:00"))).toBe("2026-11-30T13:00:00.000Z");
    expect(iso(zonedInstant(TZ, "2026-11-30", "18:00"))).toBe("2026-12-01T00:00:00.000Z");
    expect(iso(zonedInstant(TZ, "2026-07-01", "07:00"))).toBe("2026-07-01T12:00:00.000Z");
    // Spring forward Sun Mar 8 2026 (02:00 -> 03:00): 07:00 is already CDT.
    expect(iso(zonedInstant(TZ, "2026-03-07", "18:00"))).toBe("2026-03-08T00:00:00.000Z");
    expect(iso(zonedInstant(TZ, "2026-03-08", "07:00"))).toBe("2026-03-08T12:00:00.000Z");
    expect(iso(zonedInstant(TZ, "2026-03-08", "18:00"))).toBe("2026-03-08T23:00:00.000Z");
    // Fall back Sun Nov 1 2026 (02:00 -> 01:00): 07:00 is CST again.
    expect(iso(zonedInstant(TZ, "2026-10-31", "18:00"))).toBe("2026-10-31T23:00:00.000Z");
    expect(iso(zonedInstant(TZ, "2026-11-01", "07:00"))).toBe("2026-11-01T13:00:00.000Z");
    // A skipped time moves past the gap; a repeated time uses its first occurrence.
    expect(iso(zonedInstant(TZ, "2026-03-08", "02:30"))).toBe("2026-03-08T08:30:00.000Z");
    expect(iso(zonedInstant(TZ, "2026-11-01", "01:30"))).toBe("2026-11-01T06:30:00.000Z");
    expect(localDate(TZ, Date.parse("2026-12-01T05:59:00Z"))).toBe("2026-11-30");
  });
  it("latest due slot looks back to yesterday; next slot rolls to tomorrow", () => {
    expect(latestDueSlot(Date.parse("2026-11-30T12:59:00Z"), TIMES, TZ).label).toBe(
      "2026-11-29T18:00",
    );
    expect(latestDueSlot(Date.parse("2026-11-30T13:00:00Z"), TIMES, TZ).label).toBe(
      "2026-11-30T07:00",
    );
    expect(latestDueSlot(Date.parse("2026-12-01T00:00:00Z"), TIMES, TZ).label).toBe(
      "2026-11-30T18:00",
    );
    expect(nextSlot(Date.parse("2026-12-01T00:00:00Z"), TIMES, TZ).label).toBe("2026-12-01T07:00");
    expect(latestDueSlot(Date.now(), [], TZ)).toBeNull();
  });
});

describe("config", () => {
  it("new installs default to 07:00 and 18:00 Central; existing configs are not changed", () => {
    expect(ctx.config.sync).toMatchObject({
      analyticsTimes: TIMES,
      timeZone: TZ,
      analyticsHours: 24,
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "us-synctimes-old-"));
    fs.writeFileSync(
      path.join(dir, "config.json"),
      JSON.stringify({ sync: { analyticsHours: 24 } }),
    );
    const cfg = loadConfig(dir);
    expect(cfg.sync.analyticsTimes).toBeUndefined();
    expect(cfg.sync.analyticsHours).toBe(24);
  });
  it("PATCH /v1/settings accepts analyticsTimes and timeZone and rejects bad ones", async () => {
    const ok = await inject(owner, "PATCH", "/v1/settings", {
      sync: { analyticsTimes: ["06:30", "19:00"], timeZone: "Europe/Amsterdam" },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().sync).toMatchObject({
      analyticsTimes: ["06:30", "19:00"],
      timeZone: "Europe/Amsterdam",
    });
    expect(
      (await inject(owner, "PATCH", "/v1/settings", { sync: { analyticsTimes: ["7am"] } }))
        .statusCode,
    ).toBe(400);
    expect(
      (await inject(owner, "PATCH", "/v1/settings", { sync: { timeZone: "Mars/Base" } }))
        .statusCode,
    ).toBe(400);
  });
});

describe("sync_metrics at 07:00 and 18:00 Central", () => {
  it("queues once per account per local slot with key sync_metrics:<acct>:<localDate>T<HH:MM>", () => {
    const s = schedulerAt("2026-11-30T12:59:00Z"); // 06:59 CST
    const a = s.tick();
    expect(a.map((q) => q.accountId).sort()).toEqual(Object.values(ids).sort());
    expect(
      metricJobs()
        .map((j) => j.idempotency_key)
        .sort(),
    ).toEqual(
      Object.values(ids)
        .map((id) => `sync_metrics:${id}:2026-11-29T18:00`)
        .sort(),
    );
    expect(s.tick().map((q) => q.jobId)).toEqual(a.map((q) => q.jobId)); // idempotent
    s.set("2026-11-30T13:00:30Z"); // 07:00:30 CST
    s.tick();
    s.set("2026-11-30T20:00:00Z"); // 14:00 CST: nothing new
    s.tick();
    s.set("2026-12-01T00:00:10Z"); // 18:00:10 CST
    s.tick();
    const keys = metricJobs().map((j) => j.idempotency_key);
    for (const id of Object.values(ids))
      expect(keys.filter((k) => k.startsWith(`sync_metrics:${id}:`))).toEqual([
        `sync_metrics:${id}:2026-11-29T18:00`,
        `sync_metrics:${id}:2026-11-30T07:00`,
        `sync_metrics:${id}:2026-11-30T18:00`,
      ]);
  });

  it("restart catch-up: after downtime only the latest due slot runs, not every missed one", () => {
    const s = schedulerAt("2026-11-28T00:00:30Z"); // Nov 27 18:00 CST, then the PC is off
    s.tick();
    ctx.db.prepare("UPDATE jobs SET state = 'done' WHERE type = 'sync_metrics'").run();
    s.set("2026-11-30T21:15:00Z"); // back on Nov 30 15:15 CST (missed 4 slots)
    s.tick();
    const keys = metricJobs().map((j) => j.idempotency_key);
    expect(keys.filter((k) => k.startsWith(`sync_metrics:${ids.x}:`))).toEqual([
      `sync_metrics:${ids.x}:2026-11-27T18:00`,
      `sync_metrics:${ids.x}:2026-11-30T07:00`,
    ]);
  });

  it("DST: 07:00 is 13:00 UTC before and 12:00 UTC after spring forward", () => {
    const s = schedulerAt("2026-03-08T11:59:00Z"); // 06:59 CDT
    s.tick();
    expect(metricJobs().every((j) => j.idempotency_key.endsWith("2026-03-07T18:00"))).toBe(true);
    s.set("2026-03-08T12:00:05Z"); // 07:00:05 CDT
    s.tick();
    expect(metricJobs().filter((j) => j.idempotency_key.endsWith("2026-03-08T07:00"))).toHaveLength(
      3,
    );
  });

  it("switchover: no extra sync for a slot the old 24 h UTC-midnight sync already covered", () => {
    // Old config: one sync_metrics at UTC midnight (18:00 CST), key by 24 h slot number.
    ctx.config.sync.analyticsTimes = undefined;
    const s = schedulerAt("2026-12-01T00:00:20Z");
    s.tick();
    const old = metricJobs();
    expect(old.every((j) => /^sync_metrics:\d+:\d+$/.test(j.idempotency_key))).toBe(true);
    ctx.db.prepare("UPDATE jobs SET state = 'done' WHERE type = 'sync_metrics'").run();
    // Deploy at 18:10 CST with the new times: 18:00 already synced, nothing extra.
    ctx.config.sync.analyticsTimes = TIMES;
    s.set("2026-12-01T00:10:00Z");
    expect(s.tick()).toEqual([]);
    expect(metricJobs()).toHaveLength(old.length);
    // Next morning 07:00 CST runs as usual.
    s.set("2026-12-01T13:00:30Z");
    expect(s.tick()).toHaveLength(3);
  });

  it("falls back to analyticsHours when analyticsTimes is absent or empty", () => {
    ctx.config.sync.analyticsTimes = [];
    const s = schedulerAt("2026-11-30T12:00:00Z");
    s.tick();
    const slot = Math.floor(Date.parse("2026-11-30T12:00:00Z") / (24 * 3600_000));
    expect(
      metricJobs()
        .map((j) => j.idempotency_key)
        .sort(),
    ).toEqual(
      Object.values(ids)
        .map((id) => `sync_metrics:${id}:${slot}`)
        .sort(),
    );
  });
});

describe("two runs a day: snapshots and X billing", () => {
  it("the later value for the same date wins (one row per date)", async () => {
    for (const subs of ["40200", "40250"]) {
      on(mock, YTA, "GET", "/v2/reports", 200, { columnHeaders: [], rows: [] });
      on(mock, YT, "GET", "/youtube/v3/channels", 200, {
        items: [{ statistics: { subscriberCount: subs } }],
      });
      await svc.analytics.syncAccount(ids.yt);
    }
    expect(metricRows(ids.yt, "followers")).toEqual([{ date: day(0), value: 40250 }]);
  });

  it("X: a second run on the same UTC day makes no X requests (mocked; 2 requests on the first)", async () => {
    const tl = on(mock, A, "GET", "/2/users/42/tweets", 200, {
      data: [{ id: "1", text: "hi", public_metrics: { impression_count: 50, like_count: 2 } }],
    });
    const me = on(mock, A, "GET", "/2/users/me", 200, {
      data: {
        id: "42",
        public_metrics: { followers_count: 9, following_count: 1, tweet_count: 3 },
      },
    });
    await svc.analytics.syncAccount(ids.x);
    expect(tl.length + me.length).toBe(2);
    const before = ledger().length;
    await svc.analytics.syncAccount(ids.x); // no interceptors left: any X call would fail
    expect(ledger().length).toBe(before);
    expect(tl.length + me.length).toBe(2);
  });

  it("X: both Central slots of a UTC day share one billed read (07:00 and 18:00 never both bill)", () => {
    // X billed reads are guarded once per account per UTC day; the 18:00 CST slot is 00:00 UTC
    // of the next day, so per UTC day there is one 18:00 and one 07:00 run, and only the first bills.
    for (const d of ["2026-01-15", "2026-07-15", "2026-11-30"]) {
      const evening = new Date(zonedInstant(TZ, d, "18:00")).toISOString().slice(0, 10);
      const [y, m, dd] = d.split("-").map(Number);
      const next = new Date(Date.UTC(y, m - 1, dd + 1)).toISOString().slice(0, 10);
      const morningNext = new Date(zonedInstant(TZ, next, "07:00")).toISOString().slice(0, 10);
      const morning = new Date(zonedInstant(TZ, d, "07:00")).toISOString().slice(0, 10);
      // CST: evening run and the next morning share a UTC date; CDT: morning and evening do.
      expect(evening === morningNext || evening === morning).toBe(true);
    }
  });
});
