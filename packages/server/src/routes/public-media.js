import fs from "node:fs";
import { PUBLIC_MEDIA_PREFIX } from "../services/public-media.js";

/**
 * GET/HEAD /m/<token>/<name>: the public media link endpoint (services/public-media.js).
 *
 * Registered on every listener but only the internet-mode listener serves files; elsewhere it is
 * a plain 404 (Instagram can only reach the public address anyway). Not under /v1, so the API's
 * auth hook doesn't apply: the signed, expiring, revocable token IS the authorization, and it
 * names exactly one stored file. No listing, no other paths, no query parameters honoured.
 */
export function publicMediaRoutes(app, { svc, mode }) {
  const pm = svc.publicMedia;
  const notFound = (reply, status = 404, error = "not_found") =>
    reply
      .code(status)
      .header("cache-control", "no-store")
      .send({ error, message: status === 410 ? "This media link has expired." : "Not found." });

  async function handler(req, reply) {
    reply.header("x-robots-tag", "noindex, nofollow");
    if (mode !== "internet" || !pm) return notFound(reply);
    const ip = req.ip;
    if (!pm.allow(ip))
      return reply
        .code(429)
        .header("retry-after", "60")
        .header("cache-control", "no-store")
        .send({ error: "rate_limited", message: "Too many requests." });
    const name = String(req.params.name ?? "");
    if (!/^[\w.-]{1,64}$/.test(name)) return notFound(reply);
    const r = pm.resolve(req.params.token);
    if (r.status !== 200) {
      req.log?.info?.({ ip, status: r.status }, "public media link refused");
      return notFound(reply, r.status, r.error);
    }
    pm.recordAccess(r.row, ip);
    const size = r.size;
    reply
      .header("content-type", r.mime)
      .header("accept-ranges", "bytes")
      // Never cached by Cloudflare or anyone else, so revocation and expiry take effect at once.
      .header("cache-control", "private, no-store")
      .header("content-disposition", "inline")
      .header("cross-origin-resource-policy", "cross-origin");
    let start = 0;
    let end = size - 1;
    const range = req.headers.range;
    if (typeof range === "string" && range.startsWith("bytes=")) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
      let ok = Boolean(m) && (m[1] !== "" || m[2] !== "");
      if (ok) {
        if (m[1] === "") {
          // suffix range: last N bytes
          const n = Number(m[2]);
          start = Math.max(0, size - n);
        } else {
          start = Number(m[1]);
          if (m[2] !== "") end = Math.min(Number(m[2]), size - 1);
        }
        ok = start <= end && start < size;
      }
      if (!ok)
        return reply
          .code(416)
          .header("content-range", `bytes */${size}`)
          .removeHeader("content-type")
          .send();
      reply.code(206).header("content-range", `bytes ${start}-${end}/${size}`);
    }
    reply.header("content-length", String(end - start + 1));
    if (req.method === "HEAD") return reply.send();
    return reply.send(fs.createReadStream(r.file, { start, end }));
  }

  const opts = { schema: { hide: true }, exposeHeadRoute: false };
  app.get(`${PUBLIC_MEDIA_PREFIX}:token/:name`, opts, handler);
  app.head(`${PUBLIC_MEDIA_PREFIX}:token/:name`, opts, handler);
  // Anything else under /m/ (no name, deeper paths, the bare prefix): 404, never the SPA.
  app.get(`${PUBLIC_MEDIA_PREFIX}*`, opts, async (_req, reply) => notFound(reply));
}
