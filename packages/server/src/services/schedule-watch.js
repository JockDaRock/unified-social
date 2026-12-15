/**
 * Scheduled-posts safety net, run from the job worker loop (read-only).
 *
 * A post in Scheduled must have, for every target that isn't published yet, a live publish job
 * (queued or running) or a native schedule on the platform. If one doesn't, the post would sit in
 * Scheduled forever and never go out (what happened to post 155 on Nov 26, 2026). This check
 * only logs a warning; it never publishes, re-queues or changes any data. The same list is
 * available read-only at GET /v1/posts/scheduler-check.
 *
 * Logging: when the set of stranded posts changes, and as a reminder every `remindMs`.
 */
export function createScheduleWatch({ posts, logger = console, remindMs = 6 * 3600_000 }) {
  let lastKey = "";
  let lastLog = 0;
  function run(t = new Date()) {
    const stranded = posts.strandedScheduled();
    const key = stranded
      .map((p) => `${p.postId}:${p.targets.map((x) => x.variantId).join(",")}`)
      .join(";");
    const now = t.getTime();
    if (stranded.length && (key !== lastKey || now - lastLog >= remindMs)) {
      for (const p of stranded) {
        const targets = p.targets
          .map(
            (x) =>
              `${x.platform}${x.account ? ` @${x.account}` : ""} (target ${x.variantId}, ${x.status})`,
          )
          .join(", ");
        logger.warn?.(
          `[scheduler] post ${p.postId} is Scheduled for ${p.scheduledAt} but will not publish: ${targets} has no queued job or native schedule. Nothing was changed; open the post and approve it again, or move it to Drafts.`,
        );
      }
      lastLog = now;
    } else if (!stranded.length && lastKey) {
      logger.info?.("[scheduler] every scheduled post has a live publish job again");
    }
    lastKey = key;
    return stranded;
  }
  return { run };
}
