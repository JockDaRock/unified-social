import { ProviderError } from "@unified-social/providers";
import { pacificDay, YT_LIMITS } from "@unified-social/providers";

/**
 * Local counters for free-tier API quotas (YouTube Data API). Not a billing ledger.
 * Days use America/Los_Angeles so they line up with YouTube's midnight-PT reset.
 */
export function createQuotaService({ db, now = () => new Date() }) {
  function row(provider, bucket, day) {
    return (
      db
        .prepare("SELECT units FROM api_quota_usage WHERE provider = ? AND bucket = ? AND day = ?")
        .get(provider, bucket, day)?.units ?? 0
    );
  }

  function snapshot(provider, at = now()) {
    const day = pacificDay(at);
    if (provider === "youtube") {
      const uploads = row("youtube", "videos.insert", day);
      const general = row("youtube", "general", day);
      return {
        provider: "youtube",
        day,
        timezone: "America/Los_Angeles",
        videosInsert: { used: uploads, limit: YT_LIMITS["videos.insert"] },
        general: { used: general, limit: YT_LIMITS.general },
      };
    }
    return { provider, day, buckets: {} };
  }

  function forProvider(provider) {
    return {
      snapshot: () => snapshot(provider),
      guard(bucket, units) {
        if (!units) return;
        const day = pacificDay(now());
        const limit = provider === "youtube" ? YT_LIMITS[bucket] : null;
        if (!limit) return;
        const used = row(provider, bucket, day);
        if (used + units > limit) {
          const what =
            bucket === "videos.insert"
              ? `YouTube upload quota (${used} of ${limit} videos.insert calls used today, Pacific Time)`
              : `YouTube Data API quota (${used} of ${limit} units used today, Pacific Time)`;
          throw new ProviderError(
            `${what}. This call needs ${units} more. Wait until midnight Pacific Time, or request a quota increase in Google Cloud.`,
            { provider, kind: "quota", detail: { bucket, used, limit, units } },
          );
        }
      },
      consume(bucket, units) {
        if (!units) return;
        const day = pacificDay(now());
        db.prepare(
          `INSERT INTO api_quota_usage (provider, bucket, day, units) VALUES (?, ?, ?, ?)
           ON CONFLICT (provider, bucket, day) DO UPDATE SET units = units + excluded.units`,
        ).run(provider, bucket, day, units);
      },
    };
  }

  return { snapshot, forProvider };
}
