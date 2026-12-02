import { enqueue } from "@unified-social/jobs";
import { brightdata as bd, ProviderError } from "@unified-social/providers";
import { badRequest, HttpError } from "./http-errors.js";

/**
 * Bright Data (opt-in, paid, owner only). See docs/PLATFORM-NOTES.md, "Bright Data".
 *
 *  - Off by default. The owner adds an API key (encrypted vault), turns Bright Data on, and turns
 *    on each platform separately (TikTok and LinkedIn show a terms warning first).
 *  - Each collection is a "run": one trigger -> snapshot. The trigger is a single quick POST; the
 *    background job runner polls progress (brightdata_poll jobs) and ingests the records, so no
 *    HTTP request ever waits for Bright Data.
 *  - Spending: estimate = max records × price per record. Runs are blocked when month-to-date
 *    spend + runs still in progress + this estimate would pass spendCaps.brightdata.monthlyUsd.
 *    Actual cost (records delivered × price) is written to the usage ledger when a run finishes.
 *  - Public data only: inputs are public profile URLs or keywords. No logins or cookies, ever.
 */
const ACTIVE = ["queued", "running"];
export const WARN_PLATFORMS = {
  tiktok:
    "TikTok's terms prohibit unauthorized scraping, and TikTok's developer terms don't allow building your own creator-discovery tool. Bright Data is a separate third-party source, but using it for TikTok may still breach TikTok's terms. Use at your own risk; public data only.",
  linkedin:
    "LinkedIn's User Agreement prohibits scraping, and LinkedIn has sued data scrapers (Proxycurl, 2025). Bright Data is a separate third-party source, but using it for LinkedIn may still breach LinkedIn's terms. Use at your own risk; public data only.",
  reddit:
    "Reddit's User Agreement doesn't allow automated collection without Reddit's permission. Bright Data is a separate third-party source, but using it for Reddit may still breach Reddit's terms. Public posts only.",
  facebook:
    "Meta's terms don't allow automated collection without Meta's permission. Bright Data is a separate third-party source, but using it for Facebook Pages may still breach Meta's terms. Public Pages only.",
};

export function createBrightDataService({ db, config, vault, http, usage, audit, now }) {
  const iso = () => now().toISOString();
  const s = () => {
    const c = config.integrations?.brightdata ?? {};
    return {
      enabled: false,
      apiKeySecretId: null,
      pricePerRecordUsd: bd.PAYG_PRICE_PER_RECORD_USD,
      refreshHours: 24,
      trendRecordsPerTerm: 10,
      creatorPosts: 10,
      maxRecordsPerRun: 100,
      pollSeconds: 30,
      maxPollMinutes: 60,
      ...c,
      platforms: { tiktok: false, reddit: false, linkedin: false, facebook: false, ...c.platforms },
      datasets: { ...bd.DEFAULT_DATASETS, ...c.datasets },
    };
  };
  let ingest = async () => ({ stored: 0 });

  const reservedUsd = () =>
    db
      .prepare(
        `SELECT COALESCE(SUM(estimate_usd), 0) FROM brightdata_runs WHERE status IN (${ACTIVE.map(() => "?").join(",")})`,
      )
      .pluck()
      .get(...ACTIVE);
  usage.setReserved("brightdata", reservedUsd);

  const hasKey = () => Boolean(s().apiKeySecretId && vault.get(s().apiKeySecretId));
  /** Can Bright Data run for this platform right now (owner turned it and the platform on)? */
  const ready = (platform) => {
    const c = s();
    return Boolean(c.enabled && c.apiKeySecretId && c.platforms[platform]);
  };
  const readyPlatforms = (list = bd.BD_PLATFORMS) => list.filter(ready);
  const client = () => bd.createBrightDataClient({ http, apiKey: vault.get(s().apiKeySecretId) });
  const cap = () => config.spendCaps?.brightdata?.monthlyUsd ?? null;
  const round = (n) => Math.round((n ?? 0) * 10000) / 10000;

  function recordsFor(kind) {
    const c = s();
    const n =
      kind === "trend" || kind === "creator_search" ? c.trendRecordsPerTerm : c.creatorPosts;
    return Math.max(1, Math.min(n, c.maxRecordsPerRun));
  }
  /** Worst-case cost of one run (every record billed). */
  const estimateRun = (kind) => round(recordsFor(kind) * s().pricePerRecordUsd);

  function view() {
    const c = s();
    const sum = usage.summary("brightdata");
    return {
      enabled: Boolean(c.enabled),
      hasApiKey: Boolean(c.apiKeySecretId),
      platforms: c.platforms,
      datasets: c.datasets,
      defaultDatasets: bd.DEFAULT_DATASETS,
      pricePerRecordUsd: c.pricePerRecordUsd,
      refreshHours: c.refreshHours,
      trendRecordsPerTerm: c.trendRecordsPerTerm,
      creatorPosts: c.creatorPosts,
      maxRecordsPerRun: c.maxRecordsPerRun,
      monthlyCapUsd: cap(),
      monthToDateUsd: sum.monthToDateUsd,
      reservedUsd: sum.reservedUsd,
      remainingUsd: sum.remainingUsd,
      warnings: WARN_PLATFORMS,
      activeRuns: db
        .prepare(
          `SELECT COUNT(*) FROM brightdata_runs WHERE status IN (${ACTIVE.map(() => "?").join(",")})`,
        )
        .pluck()
        .get(...ACTIVE),
    };
  }

  /** Owner only (route). */
  function update(b, principal, persistConfig) {
    const cur = config.integrations.brightdata ?? {};
    const next = {
      ...cur,
      platforms: { ...s().platforms, ...cur.platforms },
      datasets: { ...s().datasets, ...cur.datasets },
    };
    if (b.apiKey === null || b.apiKey === "") {
      if (next.apiKeySecretId) vault.delete(next.apiKeySecretId);
      next.apiKeySecretId = null;
    } else if (typeof b.apiKey === "string") {
      next.apiKeySecretId = vault.put(b.apiKey.trim(), next.apiKeySecretId ?? undefined);
    }
    if (typeof b.enabled === "boolean") next.enabled = b.enabled;
    if (next.enabled && !next.apiKeySecretId)
      throw badRequest("Add your Bright Data API key before turning Bright Data on.");
    if (b.platforms) Object.assign(next.platforms, b.platforms);
    if (b.datasets)
      for (const [k, v] of Object.entries(b.datasets)) {
        if (!(k in bd.DEFAULT_DATASETS)) throw badRequest(`Unknown dataset ${k}`);
        const id = String(v ?? "").trim() || bd.DEFAULT_DATASETS[k];
        if (!/^gd_[a-z0-9]{6,40}$/.test(id))
          throw badRequest(`${k}: dataset IDs look like gd_xxxxxxxx (see scrapers.json).`);
        next.datasets[k] = id;
      }
    for (const k of [
      "pricePerRecordUsd",
      "refreshHours",
      "trendRecordsPerTerm",
      "creatorPosts",
      "maxRecordsPerRun",
    ])
      if (typeof b[k] === "number") next[k] = b[k];
    config.integrations.brightdata = next;
    if (typeof b.monthlyCapUsd === "number")
      config.spendCaps.brightdata = { ...config.spendCaps.brightdata, monthlyUsd: b.monthlyCapUsd };
    persistConfig();
    audit({
      actor: principal.actor,
      action: "settings.brightdata.update",
      detail: {
        enabled: next.enabled,
        hasApiKey: Boolean(next.apiKeySecretId),
        platforms: next.platforms,
        monthlyCapUsd: config.spendCaps.brightdata?.monthlyUsd,
        changed: Object.keys(b).filter((k) => k !== "apiKey"),
        apiKeyChanged: "apiKey" in b,
      },
    });
    return view();
  }

  async function test() {
    if (!s().apiKeySecretId)
      return { ok: false, error: "no_key", message: "Add your API key first." };
    const started = Date.now();
    try {
      const r = await client().test(s().datasets.tiktokPosts);
      return { ok: true, ms: Date.now() - started, ...r };
    } catch (err) {
      return {
        ok: false,
        error: err.kind ?? "error",
        message:
          err.kind === "auth"
            ? "Bright Data rejected the API key (401). Check it in Account settings → API keys."
            : err.message,
        ms: Date.now() - started,
      };
    }
  }

  // ---------- runs ----------
  const runRow = (id) => db.prepare("SELECT * FROM brightdata_runs WHERE id = ?").get(id);
  const publicRun = (r) => ({
    id: r.id,
    kind: r.kind,
    platform: r.platform,
    topicId: r.topic_id,
    influencerId: r.influencer_id,
    term: r.term,
    targetUrl: r.target_url,
    datasetId: r.dataset_id,
    status: r.status,
    maxRecords: r.max_records,
    estimateUsd: r.estimate_usd,
    records: r.records,
    costUsd: r.cost_usd,
    error: r.error,
    createdAt: r.created_at,
    finishedAt: r.finished_at,
  });
  function listRuns(ws, { topicId, influencerId, active, limit = 50 } = {}) {
    const where = ["workspace_id = ?"];
    const vals = [ws];
    if (topicId) {
      where.push("topic_id = ?");
      vals.push(topicId);
    }
    if (influencerId) {
      where.push("influencer_id = ?");
      vals.push(influencerId);
    }
    if (active) where.push(`status IN ('queued','running')`);
    return db
      .prepare(
        `SELECT * FROM brightdata_runs WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?`,
      )
      .all(...vals, limit)
      .map(publicRun);
  }

  /**
   * Guard, trigger and queue polling for one collection. Returns the run (status running), or
   * throws (spend cap, auth, rate limit…) with the run marked failed.
   */
  async function start({
    ws,
    kind,
    platform,
    topicId = null,
    influencerId = null,
    term,
    url,
    actor,
  }) {
    if (!ready(platform))
      throw new HttpError(
        403,
        "brightdata_off",
        `Bright Data for ${bd.PLATFORM_NAMES[platform] ?? platform} is off. The owner turns it on in Settings → Bright Data.`,
      );
    const c = s();
    const max = recordsFor(kind);
    const est = round(max * c.pricePerRecordUsd);
    const spend = usage.spendFor("brightdata");
    spend.guard({ op: `${kind}.${platform}`, usd: est });
    const req = bd.requestFor(platform, kind === "creator" ? "profile" : "keyword", {
      term,
      url,
      records: max,
      datasets: c.datasets,
    });
    const at = iso();
    const id = Number(
      db
        .prepare(
          `INSERT INTO brightdata_runs (workspace_id, kind, platform, topic_id, influencer_id, term, target_url, dataset_id, discover_by,
            status, max_records, estimate_usd, actor, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,'queued',?,?,?,?,?)`,
        )
        .run(
          ws,
          kind,
          platform,
          topicId,
          influencerId,
          term ?? null,
          url ?? null,
          req.datasetId,
          req.discoverBy,
          max,
          est,
          actor,
          at,
          at,
        ).lastInsertRowid,
    );
    try {
      const snapshotId = await client().trigger(req);
      db.prepare(
        "UPDATE brightdata_runs SET snapshot_id = ?, status = 'running', updated_at = ? WHERE id = ?",
      ).run(snapshotId, iso(), id);
      schedulePoll(id, 0);
    } catch (err) {
      finish(id, "failed", { error: err.message });
      throw err;
    }
    audit({
      actor,
      workspaceId: ws,
      action: "brightdata.trigger",
      resource: `brightdata_run:${id}`,
      detail: { kind, platform, datasetId: req.datasetId, maxRecords: max, estimateUsd: est },
    });
    return publicRun(runRow(id));
  }

  function schedulePoll(id, polls, delaySec) {
    const sec = delaySec ?? s().pollSeconds;
    enqueue(db, {
      type: "brightdata_poll",
      payload: { runId: id },
      runAt: new Date(now().getTime() + sec * 1000),
      idempotencyKey: `brightdata_poll:${id}:${polls}`,
      maxAttempts: 1,
    });
  }

  function finish(id, status, { records = null, error = null } = {}) {
    const r = runRow(id);
    const price = s().pricePerRecordUsd;
    const cost = records != null ? round(records * price) : null;
    db.prepare(
      "UPDATE brightdata_runs SET status = ?, records = ?, cost_usd = ?, error = ?, updated_at = ?, finished_at = ? WHERE id = ?",
    ).run(status, records, cost, error ? String(error).slice(0, 1000) : null, iso(), iso(), id);
    if (records)
      usage.spendFor("brightdata").record({
        op: `${r.kind}.${r.platform}`,
        units: records,
        unitCost: price,
        detail: { runId: id, datasetId: r.dataset_id, snapshotId: r.snapshot_id },
      });
  }

  /** Job handler: one progress check; downloads + ingests when ready, else polls again later. */
  async function poll(runId) {
    const r = runRow(runId);
    if (!r || !ACTIVE.includes(r.status)) return { skipped: true };
    const polls = r.polls + 1;
    db.prepare("UPDATE brightdata_runs SET polls = ?, updated_at = ? WHERE id = ?").run(
      polls,
      iso(),
      runId,
    );
    if (!s().apiKeySecretId) {
      finish(runId, "failed", { error: "The Bright Data API key was removed." });
      return { status: "failed" };
    }
    const tooOld = now().getTime() - new Date(r.created_at).getTime() > s().maxPollMinutes * 60_000;
    try {
      const p = await client().progress(r.snapshot_id);
      if (p.status === "failed" || p.status === "canceled") {
        finish(runId, "failed", { error: p.error ?? `Snapshot ${p.status}` });
        return { status: "failed" };
      }
      if (p.status !== "ready") {
        if (tooOld) {
          finish(runId, "timeout", {
            error: `Still ${p.status} after ${s().maxPollMinutes} minutes; check the snapshot in the Bright Data Control Panel.`,
          });
          return { status: "timeout" };
        }
        schedulePoll(runId, polls);
        return { status: p.status };
      }
      const records = await client().download(r.snapshot_id);
      if (records === null) {
        schedulePoll(runId, polls);
        return { status: "building" };
      }
      // Bright Data bills every delivered record (error records too), so cost counts them all.
      const out = await ingest(r, records);
      finish(runId, "processed", { records: records.length, error: out.errors || null });
      return { status: "processed", records: records.length, ...out };
    } catch (err) {
      if (err instanceof ProviderError && ["rate_limit", "server", "network"].includes(err.kind)) {
        if (tooOld) {
          finish(runId, "timeout", { error: err.message });
          return { status: "timeout" };
        }
        // Never retry a 429 at once: Bright Data blocks the IP after 25 of them in 5 minutes.
        schedulePoll(runId, polls, Math.max(s().pollSeconds, err.retryAfterSec ?? 60));
        return { status: "retry", error: err.message };
      }
      finish(runId, "failed", { error: err.message });
      return { status: "failed", error: err.message };
    }
  }

  /** Scheduler safety net: re-queue a poll for runs whose poll job was lost (crash, restart). */
  function resumeStale() {
    const cutoff = new Date(now().getTime() - 10 * 60_000).toISOString();
    const stale = db
      .prepare("SELECT id, polls FROM brightdata_runs WHERE status = 'running' AND updated_at < ?")
      .all(cutoff);
    for (const r of stale)
      enqueue(db, {
        type: "brightdata_poll",
        payload: { runId: r.id },
        runAt: now(),
        idempotencyKey: `brightdata_poll:${r.id}:resume:${r.polls}`,
        maxAttempts: 1,
      });
    return stale.length;
  }

  return {
    view,
    update,
    resumeStale,
    test,
    ready,
    readyPlatforms,
    hasKey,
    estimateRun,
    recordsFor,
    settings: s,
    start,
    poll,
    listRuns,
    reservedUsd,
    setIngest: (fn) => {
      ingest = fn;
    },
  };
}

/** Agents may only spend on Bright Data where the owner turned it on. */
export function agentBdGuard(principal, allowed, what = "this") {
  if (principal?.role === "agent" && !allowed)
    throw new HttpError(
      403,
      "owner_only",
      `Bright Data runs are billed. Turn on Bright Data for ${what} in Unified Social first; then agents can refresh it.`,
    );
}
