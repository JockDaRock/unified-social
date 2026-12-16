import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import jpeg from "jpeg-js";
import { HttpError } from "./http-errors.js";
import { MEDIA_TYPES } from "./media.js";

/**
 * Public media links: short-lived, signed URLs for ONE stored media file, so platforms that
 * download media by URL (Instagram's image_url / video_url) can fetch an uploaded image or video
 * from this installation's public address.
 *
 *  - URL: <internet publicUrl>/m/<linkId>.<expiresUnix>.<hmac>/<image.jpg|video.mp4>
 *    The HMAC (SHA-256, secret kept in the vault) covers link id, media id, rendition and expiry;
 *    the link row adds revocation and access logging. The file name is cosmetic.
 *  - Served only by the internet-mode listener (GET/HEAD /m/...), unauthenticated, with Range
 *    support; any other listener answers 404. Nothing else becomes public.
 *  - Minted only when a post is actually being published (the job runner or Publish now calls
 *    prepareInstagram right before the container is created), never at draft/approve/schedule
 *    time, so a post scheduled weeks ahead (or retried, rescheduled, delayed) always gets a fresh
 *    link whose lifetime starts at publish time.
 *  - Expire after media.publicLinks.ttlMinutes (default 6 h, 15 min..24 h; Instagram containers
 *    themselves expire after 24 h). Revoked as soon as the post is published; on a failed attempt
 *    they are cut to a short grace period (Instagram may still be downloading), and the retry
 *    mints new ones.
 *  - PNG images are converted to JPEG (Instagram accepts JPEG only) into <media dir>/public/.
 */
export const PUBLIC_MEDIA_PREFIX = "/m/";
const SECRET_ID = "public_media_links.hmac";
const MIN = 60_000;
export const PUBLIC_LINK_DEFAULTS = Object.freeze({
  ttlMinutes: 360,
  graceMinutes: 15,
  rateLimitPerMinute: 600,
  // auto: a public link whenever public hosting is available, except for apps on Facebook Login for
  //   Business (the only login that may use the resumable upload); link: always a link;
  //   upload: the resumable upload for Facebook Login accounts (Instagram Login always uses a link).
  instagramVideo: "auto",
});
const TOKEN_RE = /^([a-f0-9]{32})\.(\d{9,11})\.([A-Za-z0-9_-]{43})$/;
const IG_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
/** TikTok Accounts API video links: at least 90 minutes (TikTok: TTL 30+ min, 1 h download limit). */
export const TIKTOK_MIN_TTL_MIN = 90;

const withoutPath = (m) => {
  const out = { ...m };
  delete out.path;
  return out;
};
const clamp = (v, lo, hi, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;
};

export const PUBLIC_MEDIA_UNAVAILABLE = (reason) =>
  `Instagram downloads media from a public web address, and this Unified Social isn't publicly hosted (${reason}), so it can't share uploaded files with Instagram. Options: (1) turn on internet mode with your public https address (Network access) so uploads are shared through a temporary link when the post publishes; or (2) upload the file somewhere public yourself and put its public https URL on the post instead of the upload (JPEG up to 8 MB for images, MP4/MOV for videos).`;

/**
 * @param {{ db: any, vault: any, media: any, config: any, audit: Function, now?: () => Date,
 *   publicOrigin: () => string|null, internetState: () => any }} deps
 */
export function createPublicMediaService({
  db,
  vault,
  media,
  config,
  audit,
  now = () => new Date(),
  publicOrigin,
  internetState,
}) {
  let key = null;
  const secret = () => {
    if (key) return key;
    let b64 = vault.get(SECRET_ID);
    if (!b64) {
      b64 = crypto.randomBytes(32).toString("base64");
      vault.put(b64, SECRET_ID);
    }
    key = Buffer.from(b64, "base64");
    return key;
  };
  const sign = (id, mediaId, rendition, exp) =>
    crypto
      .createHmac("sha256", secret())
      .update(`${id}.${mediaId}.${rendition}.${exp}`)
      .digest("base64url");

  function settings() {
    const c = config.media?.publicLinks ?? {};
    return {
      ttlMinutes: clamp(c.ttlMinutes, 15, 24 * 60, PUBLIC_LINK_DEFAULTS.ttlMinutes),
      graceMinutes: clamp(c.graceMinutes, 0, 120, PUBLIC_LINK_DEFAULTS.graceMinutes),
      rateLimitPerMinute: clamp(c.rateLimitPerMinute, 10, 100_000, 600),
      instagramVideo:
        c.instagramVideo === "link" || c.instagramVideo === "upload" ? c.instagramVideo : "auto",
    };
  }

  /** Why links can't be served right now (null = they can). */
  function unavailableReason() {
    const inet = config.internet ?? {};
    if (!inet.enabled) return "internet mode is off";
    if (!publicOrigin()) return "internet mode needs an https public URL";
    const st = internetState?.();
    if (st?.status === "failed")
      return `the internet listener failed to start: ${st.error ?? "unknown error"}`;
    return null;
  }
  const available = () => unavailableReason() === null;

  function status() {
    const reason = unavailableReason();
    const s = settings();
    const at = now().toISOString();
    const active = db
      .prepare(
        "SELECT COUNT(*) FROM public_media_links WHERE revoked_at IS NULL AND expires_at > ?",
      )
      .pluck()
      .get(at);
    return {
      available: reason === null,
      reason,
      baseUrl: reason === null ? `${publicOrigin()}${PUBLIC_MEDIA_PREFIX}` : null,
      listener: internetState?.()?.status ?? "off",
      activeLinks: active,
      ...s,
    };
  }

  // ---- renditions ---------------------------------------------------------------------------
  const renditionDir = () => path.join(media.dir, "public");
  /** Path of a JPEG copy of a PNG upload (made once, then reused). */
  function jpegOf(row) {
    const src = media.pathOf(row.id);
    if (!src)
      throw new HttpError(400, "media_missing", `Uploaded media ${row.name} is missing.`, {
        kind: "invalid",
      });
    const out = path.join(renditionDir(), `${row.id}.jpg`);
    if (fs.existsSync(out)) return out;
    let png;
    try {
      png = PNG.sync.read(fs.readFileSync(src));
    } catch (err) {
      throw Object.assign(
        new HttpError(
          400,
          "image_convert_failed",
          `Couldn't convert ${row.name} to JPEG for Instagram (${err.message}). Upload a JPEG instead.`,
        ),
        { kind: "invalid" },
      );
    }
    const { width, height, data } = png;
    // Flatten transparency onto white (JPEG has no alpha).
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3] / 255;
      if (a < 1) {
        data[i] = Math.round(data[i] * a + 255 * (1 - a));
        data[i + 1] = Math.round(data[i + 1] * a + 255 * (1 - a));
        data[i + 2] = Math.round(data[i + 2] * a + 255 * (1 - a));
        data[i + 3] = 255;
      }
    }
    let buf = null;
    for (const q of [90, 80, 70, 60]) {
      buf = jpeg.encode({ data, width, height }, q).data;
      if (buf.length <= IG_IMAGE_MAX_BYTES) break;
    }
    if (buf.length > IG_IMAGE_MAX_BYTES)
      throw Object.assign(
        new HttpError(
          400,
          "image_too_large",
          `${row.name} is larger than Instagram's 8 MB limit even as a JPEG.`,
        ),
        { kind: "invalid" },
      );
    fs.mkdirSync(renditionDir(), { recursive: true });
    const tmp = `${out}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, out);
    return out;
  }
  function fileFor(row, rendition) {
    if (rendition === "jpeg") {
      const f = path.join(renditionDir(), `${row.id}.jpg`);
      return fs.existsSync(f) ? { file: f, mime: "image/jpeg", ext: ".jpg" } : null;
    }
    const f = media.pathOf(row.id);
    return f ? { file: f, mime: row.mime_type, ext: MEDIA_TYPES[row.mime_type]?.ext ?? "" } : null;
  }

  // ---- links --------------------------------------------------------------------------------
  function sweep() {
    // Keep a week of expired rows for the access log, then drop them.
    const cutoff = new Date(now().getTime() - 7 * 24 * 60 * MIN).toISOString();
    db.prepare("DELETE FROM public_media_links WHERE expires_at < ?").run(cutoff);
  }

  /**
   * Mint a link for one uploaded file. Throws (kind "invalid") when not publicly hosted.
   * @param {string} mediaId
   * @param {{ purpose: string, variantId?: number|null, rendition?: 'original'|'jpeg', ttlMs?: number }} o
   */
  function issue(mediaId, { purpose, variantId = null, rendition = "original", ttlMs } = {}) {
    const reason = unavailableReason();
    if (reason)
      throw Object.assign(
        new HttpError(409, "public_media_unavailable", PUBLIC_MEDIA_UNAVAILABLE(reason)),
        {
          kind: "invalid",
        },
      );
    const row = media.row(mediaId);
    if (!row || !fileFor(row, rendition))
      throw Object.assign(
        new HttpError(400, "media_missing", `Uploaded media ${mediaId} is missing.`),
        {
          kind: "invalid",
        },
      );
    sweep();
    const t = now().getTime();
    const ttl = ttlMs ?? settings().ttlMinutes * MIN;
    const exp = Math.floor((t + ttl) / 1000);
    const id = crypto.randomBytes(16).toString("hex");
    db.prepare(
      "INSERT INTO public_media_links (id, media_id, workspace_id, rendition, purpose, variant_id, expires_at, created_at) VALUES (?,?,?,?,?,?,?,?)",
    ).run(
      id,
      mediaId,
      row.workspace_id ?? null,
      rendition,
      purpose,
      variantId,
      new Date(exp * 1000).toISOString(),
      new Date(t).toISOString(),
    );
    const name = `${row.type === "video" ? "video" : "image"}${fileFor(row, rendition).ext}`;
    const token = `${id}.${exp}.${sign(id, mediaId, rendition, exp)}`;
    audit({
      actor: "system",
      action: "media.public_link.issue",
      resource: `media:${mediaId}`,
      detail: {
        linkId: id,
        purpose,
        variantId,
        rendition,
        expiresAt: new Date(exp * 1000).toISOString(),
      },
      workspaceId: row.workspace_id ?? null,
    });
    return {
      id,
      url: `${publicOrigin()}${PUBLIC_MEDIA_PREFIX}${token}/${name}`,
      expiresAt: new Date(exp * 1000).toISOString(),
    };
  }

  /**
   * Revoke links. `graceMs` > 0 shortens them to now+grace instead (a failed attempt: the
   * platform may still be downloading); 0 revokes immediately (published).
   */
  function revoke(ids, { graceMs = 0, reason = "published" } = {}) {
    if (!ids?.length) return 0;
    const at = now();
    let n = 0;
    const tx = db.transaction(() => {
      for (const id of ids) {
        n +=
          graceMs > 0
            ? db
                .prepare(
                  "UPDATE public_media_links SET expires_at = MIN(expires_at, ?) WHERE id = ? AND revoked_at IS NULL",
                )
                .run(new Date(at.getTime() + graceMs).toISOString(), id).changes
            : db
                .prepare(
                  "UPDATE public_media_links SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
                )
                .run(at.toISOString(), id).changes;
      }
    });
    tx();
    audit({
      actor: "system",
      action: "media.public_link.revoke",
      detail: { ids, graceMs, reason },
      workspaceId: null,
    });
    return n;
  }

  /**
   * Check a token from the URL. Returns { status: 200, file, mime, size, row } or
   * { status: 404|410, error }. Never says which part failed beyond gone vs not found.
   */
  function resolve(token) {
    const m = TOKEN_RE.exec(String(token ?? ""));
    if (!m) return { status: 404, error: "not_found" };
    const [, id, expRaw, sig] = m;
    const row = db.prepare("SELECT * FROM public_media_links WHERE id = ?").get(id);
    if (!row) return { status: 404, error: "not_found" };
    const want = Buffer.from(sign(id, row.media_id, row.rendition, Number(expRaw)));
    const given = Buffer.from(sig);
    if (want.length !== given.length || !crypto.timingSafeEqual(want, given))
      return { status: 404, error: "not_found" };
    const t = now().getTime();
    if (Number(expRaw) * 1000 <= t || Date.parse(row.expires_at) <= t || row.revoked_at)
      return { status: 410, error: "expired" };
    const mrow = media.row(row.media_id);
    const f = mrow && fileFor(mrow, row.rendition);
    if (!f) return { status: 410, error: "expired" };
    let size;
    try {
      size = fs.statSync(f.file).size;
    } catch {
      return { status: 410, error: "expired" };
    }
    return { status: 200, row, file: f.file, mime: f.mime, size };
  }

  function recordAccess(row, ip) {
    db.prepare(
      "UPDATE public_media_links SET access_count = access_count + 1, last_access_at = ?, last_access_ip = ? WHERE id = ?",
    ).run(now().toISOString(), ip ?? null, row.id);
    if (row.access_count === 0)
      audit({
        actor: "system",
        action: "media.public_link.fetch",
        resource: `media:${row.media_id}`,
        detail: { linkId: row.id, ip: ip ?? null, purpose: row.purpose },
        workspaceId: row.workspace_id ?? null,
      });
  }

  // Requests per address per minute on /m/ (video downloads use many Range requests).
  const hits = new Map();
  function allow(ip) {
    const t = now().getTime();
    const limit = settings().rateLimitPerMinute;
    const e = hits.get(ip);
    if (!e || t - e.start >= MIN) {
      hits.set(ip, { start: t, n: 1 });
      if (hits.size > 10_000) for (const [k, v] of hits) if (t - v.start >= MIN) hits.delete(k);
      return true;
    }
    e.n += 1;
    return e.n <= limit;
  }

  /**
   * Instagram: swap uploaded media for public links right before the containers are created.
   * Images always (PNG -> JPEG); videos for Instagram Login accounts (no resumable upload there)
   * and, when public hosting is available, for plain Facebook Login accounts too (the resumable
   * upload only works for Facebook Login for Business apps). Facebook Login for Business keeps the
   * resumable upload unless media.publicLinks.instagramVideo is "link"; "upload" forces it for
   * every Facebook Login account. `forceLink` is the publisher's fallback after a rejected
   * resumable upload. Items with a public URL are left alone.
   * @param {object[]} items resolved media ({ mediaId, path, ... })
   * @param {{ variantId?: number, connector?: string, loginForBusiness?: boolean, forceLink?: boolean }} o
   * @returns {{ media: object[], linkIds: string[] }}
   */
  function prepareInstagram(
    items,
    { variantId = null, connector, loginForBusiness = false, forceLink = false } = {},
  ) {
    const igLogin = connector === "instagram_login";
    const linkIds = [];
    const out = [];
    try {
      for (const m of items ?? []) {
        if (m.url || !m.mediaId) {
          out.push(m);
          continue;
        }
        const row = media.row(m.mediaId);
        if (m.type === "image") {
          const mime = row?.mime_type ?? m.mimeType;
          let rendition = "original";
          if (mime === "image/png") {
            if (!available()) issue(m.mediaId, { purpose: "instagram.publish" }); // throws the clear error
            jpegOf(row);
            rendition = "jpeg";
          } else if (mime !== "image/jpeg")
            throw Object.assign(
              new HttpError(
                400,
                "unsupported_image",
                "Instagram only accepts JPEG images (PNG is converted automatically). Convert GIF and WebP images to JPEG first.",
              ),
              { kind: "invalid" },
            );
          const l = issue(m.mediaId, { purpose: "instagram.publish", variantId, rendition });
          linkIds.push(l.id);
          out.push({ ...withoutPath(m), url: l.url, mimeType: "image/jpeg" });
          continue;
        }
        const mode = settings().instagramVideo;
        const wantsLink = forceLink || mode === "link" || (mode === "auto" && !loginForBusiness);
        const useLink = igLogin || (wantsLink && available());
        if (!useLink) {
          out.push(m);
          continue;
        }
        const l = issue(m.mediaId, { purpose: "instagram.publish", variantId });
        linkIds.push(l.id);
        out.push({ ...withoutPath(m), url: l.url });
      }
    } catch (err) {
      revoke(linkIds, { reason: "prepare_failed" });
      throw err;
    }
    return { media: out, linkIds };
  }

  /**
   * Facebook: a stored video goes to Facebook by file_url (a public link) whenever this installation
   * is publicly hosted; the local path stays on the item so the publisher can still upload the file in
   * chunks if Facebook can't fetch the link. Not publicly hosted: the item is left alone and the file
   * is uploaded in chunks. Photos and items that already have a public URL are left alone.
   * https://developers.facebook.com/docs/graph-api/reference/page/videos/ (file_url)
   * @param {object[]} items resolved media ({ mediaId, path, ... })
   * @param {{ variantId?: number }} [o]
   * @returns {{ media: object[], linkIds: string[] }}
   */
  function prepareFacebook(items, { variantId = null } = {}) {
    const linkIds = [];
    const out = [];
    try {
      for (const m of items ?? []) {
        if (m.type !== "video" || m.url || !m.mediaId || !available()) {
          out.push(m);
          continue;
        }
        const l = issue(m.mediaId, { purpose: "facebook.publish", variantId });
        linkIds.push(l.id);
        out.push({ ...m, url: l.url });
      }
    } catch (err) {
      revoke(linkIds, { reason: "prepare_failed" });
      throw err;
    }
    return { media: out, linkIds };
  }

  /**
   * TikTok Accounts API: a stored video goes to TikTok as video_url, which TikTok downloads after
   * the publish call returns. TikTok recommends a TTL of at least 30 minutes and gives up after a
   * one-hour download, so these links live at least TIKTOK_MIN_TTL_MIN (longer if the configured
   * TTL is longer) and are not revoked when the publish call returns. Not publicly hosted: throws,
   * since TikTok has no upload alternative on this API.
   * https://business-api.tiktok.com/portal/docs/publish-a-public-video-post-to-an-owned-account/v1.3
   */
  function prepareTikTok(items, { variantId = null } = {}) {
    const linkIds = [];
    const out = [];
    try {
      for (const m of items ?? []) {
        if (m.type !== "video" || m.url || !m.mediaId) {
          out.push(m);
          continue;
        }
        if (!available())
          throw Object.assign(
            new HttpError(
              409,
              "public_media_unavailable",
              `TikTok Business API publishing downloads the video from a public web address, and this Unified Social isn't publicly hosted (${unavailableReason()}). Turn on internet mode (Network access) or put a public video URL on the post.`,
            ),
            { kind: "invalid" },
          );
        const ttlMs = Math.max(settings().ttlMinutes, TIKTOK_MIN_TTL_MIN) * MIN;
        const l = issue(m.mediaId, { purpose: "tiktok.publish", variantId, ttlMs });
        linkIds.push(l.id);
        out.push({ ...m, url: l.url });
      }
    } catch (err) {
      revoke(linkIds, { reason: "prepare_failed" });
      throw err;
    }
    return { media: out, linkIds };
  }

  return {
    settings,
    status,
    available,
    unavailableReason,
    issue,
    revoke,
    resolve,
    recordAccess,
    allow,
    prepareInstagram,
    prepareFacebook,
    prepareTikTok,
    jpegOf,
    sweep,
  };
}
