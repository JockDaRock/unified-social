/**
 * Persistent job queue + runner backed by the SQLite `jobs` table.
 * Jobs are rows, so a restart or sleep never loses them.
 *
 * Missed-post policy (decided): overdue `publish` jobs are HELD (state 'missed', post status
 * 'missed') unless they are within the user's opt-in auto-publish window.
 */

const iso = (d) => new Date(d).toISOString();

/**
 * @param {import("better-sqlite3").Database} db
 * @param {{ type: string, payload?: object, runAt?: Date|string, idempotencyKey?: string, maxAttempts?: number }} job
 * @returns {number} job id (existing id if the idempotency key was already used)
 */
export function enqueue(
  db,
  { type, payload = {}, runAt = new Date(), idempotencyKey, maxAttempts = 3 },
) {
  if (idempotencyKey) {
    const existing = db
      .prepare("SELECT id FROM jobs WHERE idempotency_key = ?")
      .get(idempotencyKey);
    if (existing) return existing.id;
  }
  const info = db
    .prepare(
      "INSERT INTO jobs (type, payload, run_at, idempotency_key, max_attempts) VALUES (?, ?, ?, ?, ?)",
    )
    .run(type, JSON.stringify(payload), iso(runAt), idempotencyKey ?? null, maxAttempts);
  return Number(info.lastInsertRowid);
}

/**
 * SET clause for cancelling jobs. The idempotency key gets a `:cancelled:<id>` suffix so a
 * cancelled job can never block a later reschedule that builds the same key (e.g. the same
 * variant id and time after an unschedule / edit / re-approve).
 * Use: `UPDATE jobs SET ${CANCEL_JOB_SET}, updated_at = ? WHERE ...`
 */
export const CANCEL_JOB_SET =
  "state = 'cancelled', idempotency_key = CASE WHEN idempotency_key IS NULL THEN NULL ELSE idempotency_key || ':cancelled:' || id END";

/** Job states a (re)schedule may bring back to `queued`. `done` is never revived. */
export const REVIVABLE_STATES = new Set(["cancelled", "missed", "failed"]);

/**
 * Queue a job for a schedule, reusing its idempotency key safely:
 * - no job with the key: insert one (`created`);
 * - the same job (same type and payload) is queued or running: keep it (`existing`, no duplicate);
 * - the same job is cancelled, missed or failed: revive it (queued, new run_at, attempts 0,
 *   error cleared) (`revived`);
 * - the key is held by a done job, or by a different job (e.g. a deleted variant whose row id
 *   was reused): leave that row alone and use the next free key `<key>#2`, `#3`, ...
 * Always ends with exactly one live (queued or running) job for this payload and key family.
 * @returns {{ id: number, action: 'created'|'existing'|'revived', key: string, state: string }}
 */
export function scheduleJob(db, { type, payload = {}, runAt, idempotencyKey, maxAttempts = 3 }) {
  if (!idempotencyKey) throw new Error("scheduleJob needs an idempotencyKey");
  const body = JSON.stringify(payload);
  const at = iso(runAt);
  const tx = db.transaction(() => {
    for (let n = 1; n < 1000; n++) {
      const key = n === 1 ? idempotencyKey : `${idempotencyKey}#${n}`;
      const ex = db
        .prepare("SELECT id, type, payload, state FROM jobs WHERE idempotency_key = ?")
        .get(key);
      if (!ex) {
        const info = db
          .prepare(
            "INSERT INTO jobs (type, payload, run_at, idempotency_key, max_attempts) VALUES (?, ?, ?, ?, ?)",
          )
          .run(type, body, at, key, maxAttempts);
        return { id: Number(info.lastInsertRowid), action: "created", key, state: "queued" };
      }
      const same = ex.type === type && ex.payload === body;
      if (!same) continue;
      if (ex.state === "queued" || ex.state === "running")
        return { id: ex.id, action: "existing", key, state: ex.state };
      if (REVIVABLE_STATES.has(ex.state)) {
        db.prepare(
          "UPDATE jobs SET state = 'queued', run_at = ?, attempts = 0, last_error = NULL, max_attempts = ?, updated_at = ? WHERE id = ?",
        ).run(at, maxAttempts, iso(new Date()), ex.id);
        return { id: ex.id, action: "revived", key, state: "queued" };
      }
      // done: never revived; try the next key.
    }
    throw new Error(`No free idempotency key for ${idempotencyKey}`);
  });
  return tx();
}

/** @param {import("better-sqlite3").Database} db */
export function listJobs(db, { state } = {}) {
  const rows = state
    ? db.prepare("SELECT * FROM jobs WHERE state = ? ORDER BY run_at").all(state)
    : db.prepare("SELECT * FROM jobs ORDER BY run_at").all();
  return rows.map((r) => ({ ...r, payload: JSON.parse(r.payload) }));
}

/**
 * Decide what to do with a due job given lateness and policy.
 * @param {{ type: string, run_at: string }} job
 * @param {Date} now
 * @param {{ policy: 'hold'|'auto', autoPublishWindowMinutes: number }} missed
 * @param {number} graceMs lateness tolerated before a publish counts as missed (normal tick jitter)
 * @returns {'run'|'hold'}
 */
export function decide(job, now, missed, graceMs = 2 * 60_000) {
  if (job.type !== "publish") return "run";
  // A retry (after a rate limit or transient error) is not a missed post.
  if ((job.attempts ?? 0) > 0) return "run";
  const lateMs = now.getTime() - new Date(job.run_at).getTime();
  if (lateMs <= graceMs) return "run";
  const windowMs = (missed?.autoPublishWindowMinutes ?? 0) * 60_000;
  if (missed?.policy === "auto" && lateMs <= windowMs) return "run";
  return "hold";
}

/**
 * `checks` are read-only health checks run from the worker loop every `everyMs` (e.g. the
 * scheduled-posts safety net). They must not change data; errors are logged, never fatal.
 * @param {{ db: import("better-sqlite3").Database, handlers: Record<string,(payload:any, job:any)=>Promise<void>|void>, getMissedPolicy?: () => any, tickMs?: number, now?: () => Date, logger?: Console, checks?: Array<{ name: string, everyMs: number, run: (now: Date) => any }> }} opts
 */
export function createJobRunner({
  db,
  handlers,
  getMissedPolicy = () => ({ policy: "hold", autoPublishWindowMinutes: 0 }),
  tickMs = 5_000,
  now = () => new Date(),
  logger = console,
  checks = [],
}) {
  let timer = null;
  let lastTick = null;
  let running = false;
  const lastCheck = new Map();

  function runChecks(t) {
    for (const c of checks) {
      const last = lastCheck.get(c.name);
      if (last != null && t.getTime() - last < c.everyMs) continue;
      lastCheck.set(c.name, t.getTime());
      try {
        c.run(t);
      } catch (err) {
        logger.error?.(`[jobs] check ${c.name} failed: ${err?.message ?? err}`);
      }
    }
  }

  const setState = db.prepare(
    "UPDATE jobs SET state = ?, last_error = ?, attempts = ?, updated_at = ? WHERE id = ?",
  );

  async function runOnce() {
    if (running) return { ran: 0, held: 0 };
    running = true;
    let ran = 0;
    let held = 0;
    try {
      const t = now();
      if (lastTick && t - lastTick > tickMs * 6) {
        logger.info?.(
          `[jobs] gap of ${Math.round((t - lastTick) / 1000)}s detected (sleep?); catching up`,
        );
      }
      lastTick = t;
      runChecks(t);
      const due = db
        .prepare("SELECT * FROM jobs WHERE state = 'queued' AND run_at <= ? ORDER BY run_at")
        .all(iso(t));
      for (const job of due) {
        const action = decide(job, t, getMissedPolicy());
        if (action === "hold") {
          setState.run(
            "missed",
            "held: overdue (missed-post policy)",
            job.attempts,
            iso(t),
            job.id,
          );
          const payload = JSON.parse(job.payload);
          if (payload.postId) {
            db.prepare("UPDATE posts SET status = 'missed', updated_at = ? WHERE id = ?").run(
              iso(t),
              payload.postId,
            );
          }
          held++;
          continue;
        }
        const handler = handlers[job.type];
        const attempts = job.attempts + 1;
        if (!handler) {
          setState.run("failed", `no handler for ${job.type}`, attempts, iso(t), job.id);
          continue;
        }
        setState.run("running", null, attempts, iso(t), job.id);
        try {
          await handler(JSON.parse(job.payload), job);
          setState.run("done", null, attempts, iso(now()), job.id);
          ran++;
        } catch (err) {
          // Permanent errors (bad input, permissions, spend cap, not approved) are not retried.
          const next = err?.permanent || attempts >= job.max_attempts ? "failed" : "queued";
          setState.run(next, String(err?.message ?? err), attempts, iso(now()), job.id);
          if (next === "queued") {
            // Back off: provider Retry-After / rate-limit reset when known, else 1, 2, 4... minutes.
            const delayMs = err?.retryAfterSec
              ? err.retryAfterSec * 1000
              : 60_000 * 2 ** (attempts - 1);
            db.prepare("UPDATE jobs SET run_at = ? WHERE id = ?").run(
              iso(now().getTime() + delayMs),
              job.id,
            );
          }
        }
      }
    } finally {
      running = false;
    }
    return { ran, held };
  }

  return {
    runOnce,
    start() {
      if (timer) return;
      // Reset jobs left 'running' by a crash so they are retried.
      db.prepare("UPDATE jobs SET state = 'queued' WHERE state = 'running'").run();
      runOnce().catch((e) => logger.error?.(e));
      timer = setInterval(() => runOnce().catch((e) => logger.error?.(e)), tickMs);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
