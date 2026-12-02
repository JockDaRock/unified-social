import { describe, it, expect } from "vitest";
import { openDb } from "@unified-social/core";
import { enqueue, listJobs, createJobRunner, decide } from "../src/index.js";

describe("jobs", () => {
  it("dedupes by idempotency key", () => {
    const db = openDb(":memory:");
    const a = enqueue(db, { type: "noop", idempotencyKey: "k1" });
    const b = enqueue(db, { type: "noop", idempotencyKey: "k1" });
    expect(a).toBe(b);
    expect(listJobs(db)).toHaveLength(1);
  });

  it("runs due jobs and holds overdue publish jobs by default", async () => {
    const db = openDb(":memory:");
    const postId = Number(
      db.prepare("INSERT INTO posts (content, status) VALUES ('hi','scheduled')").run()
        .lastInsertRowid,
    );
    const now = new Date("2026-10-22T13:00:00Z");
    enqueue(db, { type: "noop", runAt: new Date(now - 1000) });
    enqueue(db, { type: "publish", payload: { postId }, runAt: new Date(now - 3 * 3600_000) });
    const seen = [];
    const runner = createJobRunner({
      db,
      handlers: { noop: (p) => seen.push(p) },
      now: () => now,
      logger: {},
    });
    const res = await runner.runOnce();
    expect(res).toEqual({ ran: 1, held: 1 });
    expect(listJobs(db, { state: "missed" })).toHaveLength(1);
    expect(db.prepare("SELECT status FROM posts WHERE id=?").pluck().get(postId)).toBe("missed");
  });

  it("auto-publishes inside the opt-in window only", () => {
    const now = new Date("2026-10-22T13:00:00Z");
    const job = { type: "publish", run_at: new Date(now - 10 * 60_000).toISOString() };
    expect(decide(job, now, { policy: "hold", autoPublishWindowMinutes: 30 })).toBe("hold");
    expect(decide(job, now, { policy: "auto", autoPublishWindowMinutes: 30 })).toBe("run");
    expect(decide(job, now, { policy: "auto", autoPublishWindowMinutes: 5 })).toBe("hold");
  });
});
