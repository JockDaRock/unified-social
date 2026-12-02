import { ProviderError } from "@unified-social/providers";

const NAMES = { x: "X", brightdata: "Bright Data", linkedin: "LinkedIn" };
const NOTES = {
  x: "Estimates from X's published per-request prices. X's Developer Console billing is authoritative (it deduplicates repeat reads within a 24h UTC window).",
  brightdata:
    "Estimates at your configured price per record (pay as you go: $1.50 per 1,000 records). Bright Data bills every delivered record, including error records for bad inputs; its Control Panel billing is authoritative. Runs still in progress count against the cap at their maximum.",
};

/**
 * Local cost ledger + monthly spending caps for pay-per-use APIs (X, Bright Data).
 * Estimates come from the provider's published unit prices (see providers/src/x/pricing.js); the
 * provider's own billing is authoritative. Months are calendar months in UTC.
 */
export function createUsageService({ db, config, now = () => new Date() }) {
  const monthStart = (d = now()) =>
    new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();

  function monthToDate(provider) {
    return db
      .prepare(
        "SELECT COALESCE(SUM(cost), 0) AS c FROM usage_ledger WHERE provider = ? AND at >= ?",
      )
      .get(provider, monthStart()).c;
  }

  const capOf = (provider) => {
    const v = config.spendCaps?.[provider]?.monthlyUsd;
    return typeof v === "number" ? v : null;
  };

  // Money committed but not yet in the ledger (Bright Data runs still collecting).
  const reservedFns = {};
  const reserved = (provider) => round(reservedFns[provider]?.() ?? 0);
  const setReserved = (provider, fn) => {
    reservedFns[provider] = fn;
  };

  function spendFor(provider, accountId = null) {
    const cap = () => capOf(provider);
    return {
      /** Throw kind=spend_cap if this call could push month-to-date spend over the cap. */
      guard({ op, usd }) {
        const c = cap();
        if (c === null) return;
        const mtd = monthToDate(provider) + reserved(provider);
        if (mtd + (usd ?? 0) > c + 1e-9 || (c === 0 && (usd ?? 0) >= 0)) {
          db.prepare(
            "INSERT INTO usage_ledger (provider, operation, units, unit_cost, cost, account_id, detail, at) VALUES (?, ?, 0, 0, 0, ?, ?, ?)",
          ).run(
            provider,
            `blocked:${op}`,
            accountId,
            JSON.stringify({ estimateUsd: usd, monthToDateUsd: round(mtd), capUsd: c }),
            now().toISOString(),
          );
          throw new ProviderError(
            `Monthly ${NAMES[provider] ?? provider.toUpperCase()} spending cap reached: estimated $${round(mtd)} spent of $${c} this month, and ${op} could cost up to $${round(usd)}. Raise the cap in Settings to continue.`,
            {
              provider,
              kind: "spend_cap",
              monthToDateUsd: round(mtd),
              capUsd: c,
              estimateUsd: usd,
            },
          );
        }
      },
      record({ op, units, unitCost, detail }) {
        db.prepare(
          "INSERT INTO usage_ledger (provider, operation, units, unit_cost, cost, account_id, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(
          provider,
          op,
          units,
          unitCost,
          units * unitCost,
          accountId,
          detail ? JSON.stringify(detail) : null,
          now().toISOString(),
        );
      },
    };
  }

  function summary(provider = "x") {
    const mtd = monthToDate(provider);
    const cap = capOf(provider);
    const byOperation = db
      .prepare(
        "SELECT operation, SUM(units) AS units, SUM(cost) AS cost, COUNT(*) AS calls FROM usage_ledger WHERE provider = ? AND at >= ? GROUP BY operation ORDER BY cost DESC",
      )
      .all(provider, monthStart())
      .map((r) => ({ ...r, cost: round(r.cost) }));
    return {
      provider,
      monthStart: monthStart(),
      monthToDateUsd: round(mtd),
      reservedUsd: reserved(provider),
      capUsd: cap,
      remainingUsd: cap === null ? null : round(Math.max(0, cap - mtd - reserved(provider))),
      blocked: byOperation
        .filter((o) => o.operation.startsWith("blocked:"))
        .reduce((n, o) => n + o.calls, 0),
      byOperation,
      note: NOTES[provider] ?? null,
    };
  }

  /**
   * Daily API call budget for connectors with `dailyCallBudget` (LinkedIn). Each call is one
   * free (cost 0) ledger row tagged with the member and app; the budget stops calls at
   * config[provider].dailyCallsPerMember / dailyCallsPerApp, under LinkedIn's own daily limits
   * (Development tier: 100 per member, 500 per app; reset at midnight UTC).
   */
  function callBudgetFor(connector, app, account, accountId = null) {
    const provider = connector?.dailyCallBudget?.provider;
    if (!provider) return undefined;
    const member = account?.meta?.memberUrn ?? account?.externalId ?? "unknown";
    const appKey = `${connector.appPlatform}:${app?.clientId ?? "none"}`;
    const count = (field, value, day) =>
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM usage_ledger WHERE provider = ? AND at >= ? AND operation NOT LIKE 'blocked:%' AND json_extract(detail, '$.${field}') = ?`,
        )
        .get(provider, day, value).n;
    const limitsOf = () => {
      const limits = config[provider] ?? {};
      const perMember = limits.dailyCallsPerMember ?? 90;
      const perApp = limits.dailyCallsPerApp ?? 450;
      // Never more than 30% of the smaller limit, so tiny test/dev limits still allow syncs.
      const reserve = Math.min(
        limits.publishReserve ?? 25,
        Math.floor(Math.min(perMember, perApp) * 0.3),
      );
      return { perMember, perApp, reserve };
    };
    const usedMemberToday = (day) =>
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM usage_ledger WHERE provider = ? AND at >= ? AND operation NOT LIKE 'blocked:%' AND json_extract(detail, '$.app') = ? AND json_extract(detail, '$.member') = ?",
        )
        .get(provider, day, appKey, member).n;
    const today = () => {
      const t = now();
      return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate())).toISOString();
    };
    return {
      /** Calls a non-publishing caller (sync, analytics, backfill) may still make today. */
      remaining() {
        const { perMember, perApp, reserve } = limitsOf();
        const day = today();
        return {
          member: Math.max(0, perMember - reserve - usedMemberToday(day)),
          app: Math.max(0, perApp - reserve - count("app", appKey, day)),
        };
      },
      take(op) {
        const t = now();
        const day = new Date(
          Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()),
        ).toISOString();
        const { perMember, perApp, reserve } = limitsOf();
        const usedApp = count("app", appKey, day);
        const usedMember = usedMemberToday(day);
        // Publishing keeps the last `reserve` calls of the day: syncs, analytics and backfills
        // stop earlier, so a busy sync day can never block a scheduled post.
        const keep = isPublishOp(op) ? 0 : reserve;
        if (usedMember >= perMember - keep || usedApp >= perApp - keep) {
          const reset = new Date(Date.parse(day) + 86400_000);
          throw new ProviderError(
            `Local ${NAMES[provider] ?? provider} call budget for today is used up (${usedMember}/${perMember} for this member, ${usedApp}/${perApp} for the app${keep ? `; the last ${keep} calls are kept for publishing` : ""}). It resets at midnight UTC (${reset.toISOString()}); limits are in config.${provider}.`,
            {
              provider,
              kind: "rate_limit",
              retryAfterSec: Math.max(60, Math.ceil((reset.getTime() - t.getTime()) / 1000)),
              localBudget: true,
            },
          );
        }
        db.prepare(
          "INSERT INTO usage_ledger (provider, operation, units, unit_cost, cost, account_id, detail, at) VALUES (?, ?, 1, 0, 0, ?, ?, ?)",
        ).run(provider, op, accountId, JSON.stringify({ member, app: appKey }), t.toISOString());
      },
      /** Calls used today (for the UI / tests). */
      used() {
        const t = now();
        const day = new Date(
          Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()),
        ).toISOString();
        return { app: count("app", appKey, day), member: count("member", member, day) };
      },
    };
  }

  return { monthToDate, spendFor, summary, setReserved, reserved, callBudgetFor };
}

const round = (n) => Math.round((n ?? 0) * 10000) / 10000;

/** API operations that are part of publishing a post (never held back by the sync reserve). */
const PUBLISH_OPS =
  /^(posts\.create|posts\.get|images\.|videos\.|comments\.create|link_preview|download)/;
export const isPublishOp = (op) => PUBLISH_OPS.test(String(op ?? ""));
