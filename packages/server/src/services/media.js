import crypto from "node:crypto";
import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import os from "node:os";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { isPrivateAddress } from "../security.js";
import { badRequest, notFound, HttpError } from "./http-errors.js";
import { probeVideo } from "@unified-social/providers";

/**
 * Media store for post images and videos.
 *
 * Files uploaded from the web UI (any device, including paired LAN devices) or by agents
 * (upload_media / POST /v1/media with base64, a public https URL, or the chunked upload
 * session) are streamed to `<data dir>/media/<id><ext>` and referenced from posts as
 * `{ type, mediaId }`. At publish time the id is resolved to the stored file, so adapters
 * can stream it instead of loading the whole video into memory.
 *
 * Limits (see docs/MEDIA.md): the store accepts the largest file we will keep; each
 * platform's own limits are checked per variant by its adapter (validate()).
 */
export const MEDIA_TYPES = {
  "image/jpeg": { type: "image", ext: ".jpg" },
  "image/png": { type: "image", ext: ".png" },
  "image/gif": { type: "image", ext: ".gif" },
  "image/webp": { type: "image", ext: ".webp" },
  "video/mp4": { type: "video", ext: ".mp4" },
  "video/quicktime": { type: "video", ext: ".mov" },
};
const MB = 1024 * 1024;
const GB = 1024 * MB;
/** Largest image we store (X: 5 MB images / 15 MB GIFs; Instagram 8 MB JPEG; LinkedIn by pixels). */
export const MAX_IMAGE_BYTES = 20 * MB;
/** Default largest video we store (YouTube long-form; 4 GiB). Override with config.media.maxVideoBytes. */
export const DEFAULT_MAX_VIDEO_BYTES = 4 * GB;
/** @deprecated use DEFAULT_MAX_VIDEO_BYTES or the service's maxVideoBytes */
export const MAX_VIDEO_BYTES = DEFAULT_MAX_VIDEO_BYTES;
/** Largest file an agent may send inline as base64 (keeps MCP/JSON requests reasonable). */
export const MAX_BASE64_BYTES = 25 * MB;
/** Default chunk size for resumable / MCP uploads. */
export const DEFAULT_CHUNK_BYTES = 8 * MB;
const FETCH_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 3;
const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

export const isMediaId = (v) => typeof v === "string" && /^med_[a-f0-9]{24}$/.test(v);
export const isUploadId = (v) => typeof v === "string" && /^upl_[a-f0-9]{24}$/.test(v);

export function fmtSize(n) {
  if (!Number.isFinite(n) || n < 0) return "0 B";
  if (n >= GB && n % GB === 0) return `${n / GB} GB`;
  if (n >= GB) return `${(n / GB).toFixed(1).replace(/\.0$/, "")} GB`;
  if (n >= MB && n % MB === 0) return `${n / MB} MB`;
  if (n >= MB) return `${(n / MB).toFixed(1).replace(/\.0$/, "")} MB`;
  return `${n} B`;
}

export function parseMaxVideoBytes(value, fallback = DEFAULT_MAX_VIDEO_BYTES) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < MB) return fallback;
  return Math.floor(n);
}

const limitOf = (type, maxVideo) => (type === "video" ? maxVideo : MAX_IMAGE_BYTES);

/** Sniff the real type from the first bytes (the claimed type must match it). */
export function sniffMime(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return "image/png";
  if (buf.subarray(0, 6).toString("latin1") === "GIF87a") return "image/gif";
  if (buf.subarray(0, 6).toString("latin1") === "GIF89a") return "image/gif";
  if (
    buf.subarray(0, 4).toString("latin1") === "RIFF" &&
    buf.subarray(8, 12).toString("latin1") === "WEBP"
  )
    return "image/webp";
  if (buf.subarray(4, 8).toString("latin1") === "ftyp") {
    const brand = buf.subarray(8, 12).toString("latin1");
    return brand === "qt  " ? "video/quicktime" : "video/mp4";
  }
  return null;
}

/** Width/height of PNG, GIF, JPEG and WebP images (null when unknown). */
export function imageSize(buf, mime) {
  try {
    if (mime === "image/png") return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (mime === "image/gif") return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    if (mime === "image/webp") {
      const kind = buf.subarray(12, 16).toString("latin1");
      if (kind === "VP8X")
        return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      if (kind === "VP8 ")
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      if (kind === "VP8L") {
        const b = buf.readUInt32LE(21);
        return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
      }
    }
    if (mime === "image/jpeg") {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) return null;
        const marker = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        i += 2 + len;
      }
    }
  } catch {
    /* unknown */
  }
  return null;
}

/** Addresses the PC must never be made to fetch from (loopback, LAN, link-local, CGNAT, ...). */
export function isPublicAddress(ip) {
  if (!net.isIP(ip)) return false;
  if (isPrivateAddress(ip)) return false;
  let a = ip.toLowerCase();
  const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) a = mapped[1];
  if (net.isIPv4(a)) {
    const [b0, b1] = a.split(".").map(Number);
    if (b0 === 0 || b0 >= 224) return false;
    if (b0 === 100 && b1 >= 64 && b1 <= 127) return false; // CGNAT 100.64/10
    if (b0 === 192 && b1 === 0) return false; // 192.0.0/24, 192.0.2/24
    if (b0 === 198 && (b1 === 18 || b1 === 19)) return false; // benchmarking
    return true;
  }
  if (a === "::" || a.startsWith("ff") || a.startsWith("2001:db8")) return false;
  if (a.startsWith("64:ff9b:") || a.startsWith("::ffff:")) return false;
  return true;
}

function safeNameOf(name, ext) {
  return (
    String(name ?? "")
      .replace(/^.*[\\/]/, "")
      .replace(/[^\w.\- ()]+/g, "_")
      .slice(0, 120) || `upload${ext}`
  );
}

function resolveMime({ sniffed, claimed }) {
  const mime = sniffed ?? claimed;
  const kind = MEDIA_TYPES[mime];
  if (!kind)
    throw badRequest(
      `Unsupported media type ${claimed || "(unknown)"}. Use JPEG, PNG, GIF or WebP images, or MP4/MOV videos.`,
    );
  if (claimed && sniffed && MEDIA_TYPES[claimed] && MEDIA_TYPES[claimed].type !== kind.type)
    throw badRequest(`The file is a ${sniffed}, not ${claimed}.`);
  if (!sniffed && kind.type === "image")
    throw badRequest("The file does not look like a JPEG, PNG, GIF or WebP image.");
  return { mime, kind };
}

/**
 * @param {{ db: any, dataDir?: string, audit: Function, now?: () => Date, fetch?: typeof fetch,
 *   lookup?: (host: string) => Promise<Array<{ address: string }>>,
 *   maxVideoBytes?: number }} deps
 */
export function createMediaService({
  db,
  dataDir,
  audit,
  now = () => new Date(),
  fetch: doFetch,
  lookup,
  maxVideoBytes,
}) {
  const cap = parseMaxVideoBytes(maxVideoBytes, DEFAULT_MAX_VIDEO_BYTES);
  const root = dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "us-media-"));
  const dir = path.join(root, "media");
  const incoming = path.join(dir, "incoming");
  const resolveHost = lookup ?? ((host) => dns.lookup(host, { all: true, verbatim: true }));
  const fetchImpl = doFetch ?? globalThis.fetch;

  const fileOf = (row) => path.join(dir, `${row.id}${MEDIA_TYPES[row.mime_type]?.ext ?? ""}`);
  const toItem = (row) => ({
    mediaId: row.id,
    type: row.type,
    mimeType: row.mime_type,
    name: row.name,
    size: row.size,
    width: row.width ?? null,
    height: row.height ?? null,
    durationMs: row.duration_ms ?? null,
    source: row.source,
    createdAt: row.created_at,
  });
  const row = (id) =>
    isMediaId(id) ? db.prepare("SELECT * FROM media_files WHERE id = ?").get(id) : undefined;

  const limits = () => ({
    maxImageBytes: MAX_IMAGE_BYTES,
    maxVideoBytes: cap,
    maxBase64Bytes: MAX_BASE64_BYTES,
    chunkBytes: DEFAULT_CHUNK_BYTES,
  });

  function insertRow(rec) {
    fs.mkdirSync(dir, { recursive: true });
    db.prepare(
      `INSERT INTO media_files (id, workspace_id, type, mime_type, name, size, sha256, width, height, duration_ms, source, source_url, created_by, created_at)
       VALUES (@id, @workspace_id, @type, @mime_type, @name, @size, @sha256, @width, @height, @duration_ms, @source, @source_url, @created_by, @created_at)`,
    ).run(rec);
    audit({
      actor: rec.created_by,
      action: "media.upload",
      resource: `media:${rec.id}`,
      workspaceId: rec.workspace_id ?? null,
      detail: { type: rec.type, mimeType: rec.mime_type, size: rec.size, source: rec.source },
    });
    return toItem(rec);
  }

  async function dimensionsOf(kind, mime, filePath, head) {
    if (kind.type === "image") {
      const need = mime === "image/jpeg" ? 1 * MB : 64 * 1024;
      const peek = head && head.length >= need ? head : readPrefix(filePath, need);
      const dims = imageSize(peek, mime);
      return { width: dims?.width ?? null, height: dims?.height ?? null, durationMs: null };
    }
    const probed = await probeVideo(filePath);
    return {
      width: probed?.width ?? null,
      height: probed?.height ?? null,
      durationMs: probed?.durationMs ?? null,
    };
  }

  async function hashFile(filePath) {
    const hash = crypto.createHash("sha256");
    for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
    return hash.digest("hex");
  }

  function assertSize(kind, size) {
    const max = limitOf(kind.type, cap);
    if (size > max)
      throw new HttpError(
        413,
        "media_too_large",
        `${kind.type === "video" ? "Videos" : "Images"} can be at most ${fmtSize(max)} (this one is ${fmtSize(size)}).`,
      );
    if (size <= 0) throw badRequest("The file is empty.");
  }

  /**
   * Promote a file already on disk into the media store (streamed: we hash and probe, then move).
   * `head` is an optional prefix already read for sniffing.
   */
  async function saveFromFile(
    { filePath, mimeType, name, source = "upload", sourceUrl, size, sha256, head },
    principal,
    workspaceId,
  ) {
    const st = fs.statSync(filePath);
    const bytes = size ?? st.size;
    const prefix = head ?? readPrefix(filePath, 64);
    const claimed = String(mimeType ?? "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    const { mime, kind } = resolveMime({ sniffed: sniffMime(prefix), claimed });
    assertSize(kind, bytes);
    const dims = await dimensionsOf(kind, mime, filePath, prefix);
    const id = `med_${crypto.randomBytes(12).toString("hex")}`;
    const rec = {
      id,
      workspace_id: workspaceId ?? null,
      type: kind.type,
      mime_type: mime,
      name: safeNameOf(name, kind.ext),
      size: bytes,
      sha256: sha256 ?? (await hashFile(filePath)),
      width: dims.width,
      height: dims.height,
      duration_ms: dims.durationMs,
      source,
      source_url: sourceUrl ?? null,
      created_by: principal.actor,
      created_at: now().toISOString(),
    };
    fs.mkdirSync(dir, { recursive: true });
    const dest = fileOf(rec);
    fs.renameSync(filePath, dest);
    try {
      return insertRow(rec);
    } catch (err) {
      try {
        fs.unlinkSync(dest);
      } catch {
        /* ignore */
      }
      throw err;
    }
  }

  function readPrefix(filePath, n = 64) {
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(n);
      const got = fs.readSync(fd, buf, 0, n, 0);
      return buf.subarray(0, got);
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Stream a readable into a temp file, capped, hashed, then saveFromFile. */
  async function saveFromStream(
    { stream, mimeType, name, source = "upload", sourceUrl, declaredSize },
    principal,
    workspaceId,
  ) {
    if (declaredSize && declaredSize > cap)
      throw new HttpError(
        413,
        "media_too_large",
        `The file is too large (${fmtSize(declaredSize)}).`,
      );
    fs.mkdirSync(incoming, { recursive: true });
    const tmp = path.join(incoming, `tmp_${crypto.randomBytes(12).toString("hex")}`);
    const hash = crypto.createHash("sha256");
    let size = 0;
    let head = Buffer.alloc(0);
    const file = fs.createWriteStream(tmp);
    const counter = new Transform({
      transform(chunk, _enc, cb) {
        size += chunk.length;
        if (size > cap) {
          cb(new HttpError(413, "media_too_large", `The file is too large (${fmtSize(size)}).`));
          return;
        }
        if (head.length < 64) head = Buffer.concat([head, chunk]).subarray(0, 64);
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    try {
      await pipeline(stream, counter, file);
    } catch (err) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
      throw err;
    }
    return await saveFromFile(
      {
        filePath: tmp,
        mimeType,
        name,
        source,
        sourceUrl,
        size,
        sha256: hash.digest("hex"),
        head,
      },
      principal,
      workspaceId,
    );
  }

  /** Store bytes. Small payloads (tests, images, base64) still use a Buffer. */
  async function save(
    { data, mimeType, name, source = "upload", sourceUrl },
    principal,
    workspaceId,
  ) {
    if (!Buffer.isBuffer(data) || data.length === 0) throw badRequest("The file is empty.");
    const sniffed = sniffMime(data);
    const claimed = String(mimeType ?? "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    const { mime, kind } = resolveMime({ sniffed, claimed });
    assertSize(kind, data.length);
    fs.mkdirSync(incoming, { recursive: true });
    const tmp = path.join(incoming, `tmp_${crypto.randomBytes(12).toString("hex")}`);
    fs.writeFileSync(tmp, data);
    return await saveFromFile(
      {
        filePath: tmp,
        mimeType: mime,
        name,
        source,
        sourceUrl,
        size: data.length,
        sha256: crypto.createHash("sha256").update(data).digest("hex"),
        head: data.subarray(0, 64),
      },
      principal,
      workspaceId,
    );
  }

  async function fromBase64({ dataBase64, mimeType, name }, principal, workspaceId) {
    const b64 = String(dataBase64 ?? "")
      .replace(/^data:[^;,]+;base64,/, "")
      .replace(/\s+/g, "");
    if (!b64 || !/^[A-Za-z0-9+/_-]+=*$/.test(b64))
      throw badRequest("dataBase64 is not valid base64.");
    const data = Buffer.from(b64, "base64");
    if (data.length > MAX_BASE64_BYTES)
      throw new HttpError(
        413,
        "media_too_large",
        `Inline (base64) uploads are limited to ${fmtSize(MAX_BASE64_BYTES)}; send a larger file with the chunked upload (start_media_upload / append_media_upload) or POST /v1/media/uploads.`,
      );
    return save({ data, mimeType, name }, principal, workspaceId);
  }

  /** Download a public https URL onto the PC (no LAN/loopback targets, size-capped, audited). */
  async function fromUrl({ url, name }, principal, workspaceId) {
    let current;
    try {
      current = new URL(url);
    } catch {
      throw badRequest("url is not a valid URL.");
    }
    let res;
    for (let hop = 0; ; hop++) {
      if (current.protocol !== "https:") throw badRequest("Only https:// media URLs are fetched.");
      if (current.username || current.password)
        throw badRequest("URLs with credentials are refused.");
      const host = current.hostname.replace(/^\[|\]$/g, "");
      const addrs = net.isIP(host) ? [{ address: host }] : await resolveHost(host).catch(() => []);
      if (!addrs.length) throw badRequest(`Could not resolve ${host}.`);
      if (!addrs.every((a) => isPublicAddress(a.address)))
        throw badRequest(
          `${host} is not a public internet address; the PC only fetches public https URLs.`,
        );
      const started = Date.now();
      try {
        res = await fetchImpl(current.href, {
          redirect: "manual",
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          headers: { accept: "image/*,video/*" },
        });
      } catch (err) {
        throw badRequest(`Could not download ${current.host}: ${err.message}`);
      } finally {
        audit({
          actor: "system",
          action: "external.media.download",
          resource: `${current.origin}${current.pathname}`,
          detail: { status: res?.status ?? 0, ms: Date.now() - started, for: principal.actor },
        });
      }
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        if (hop >= MAX_REDIRECTS) throw badRequest("Too many redirects.");
        current = new URL(res.headers.get("location"), current);
        continue;
      }
      break;
    }
    if (!res.ok) throw badRequest(`Downloading the media failed: HTTP ${res.status}.`);
    const mime = res.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    const max = MEDIA_TYPES[mime]?.type === "video" ? cap : MAX_IMAGE_BYTES;
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > cap || (declared > max && MEDIA_TYPES[mime]))
      throw new HttpError(413, "media_too_large", `The file is too large (${fmtSize(declared)}).`);
    const fileName = name ?? decodeURIComponent(current.pathname.split("/").pop() || "");
    if (!res.body) throw badRequest("The download had no body.");
    return saveFromStream(
      {
        stream: res.body,
        mimeType: mime,
        name: fileName,
        source: "url",
        sourceUrl: current.href,
        declaredSize: declared || undefined,
      },
      principal,
      workspaceId,
    );
  }

  function sessionPath(id) {
    return path.join(incoming, `${id}.bin`);
  }
  function sessionMetaPath(id) {
    return path.join(incoming, `${id}.json`);
  }
  function readSession(id, workspaceId) {
    if (!isUploadId(id)) throw notFound(`Upload ${id} not found`);
    const metaFile = sessionMetaPath(id);
    if (!fs.existsSync(metaFile)) throw notFound(`Upload ${id} not found`);
    const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
    if (meta.workspaceId != null && workspaceId != null && meta.workspaceId !== workspaceId)
      throw notFound(`Upload ${id} not found`);
    if (Date.now() - Date.parse(meta.createdAt) > UPLOAD_TTL_MS) {
      forgetSession(id);
      throw notFound(`Upload ${id} expired. Start a new upload.`);
    }
    return meta;
  }
  function writeSession(meta) {
    fs.mkdirSync(incoming, { recursive: true });
    fs.writeFileSync(sessionMetaPath(meta.uploadId), JSON.stringify(meta));
  }
  function forgetSession(id) {
    for (const p of [sessionPath(id), sessionMetaPath(id)]) {
      try {
        fs.unlinkSync(p);
      } catch {
        /* ignore */
      }
    }
  }
  function sweepIncoming() {
    if (!fs.existsSync(incoming)) return;
    const cutoff = Date.now() - UPLOAD_TTL_MS;
    for (const name of fs.readdirSync(incoming)) {
      if (!name.endsWith(".json")) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(incoming, name), "utf8"));
        if (Date.parse(meta.createdAt) < cutoff) forgetSession(meta.uploadId);
      } catch {
        /* ignore */
      }
    }
  }

  /** Start a chunked upload session (for large MCP / API uploads). */
  function startUpload({ name, mimeType, size }, principal, workspaceId) {
    sweepIncoming();
    if (size != null && Number(size) > cap)
      throw new HttpError(
        413,
        "media_too_large",
        `Videos can be at most ${fmtSize(cap)} (this one is ${fmtSize(Number(size))}).`,
      );
    const uploadId = `upl_${crypto.randomBytes(12).toString("hex")}`;
    const meta = {
      uploadId,
      name: name ?? "upload",
      mimeType: mimeType ?? null,
      declaredSize: size == null ? null : Number(size),
      received: 0,
      createdAt: now().toISOString(),
      createdBy: principal.actor,
      workspaceId: workspaceId ?? null,
    };
    fs.mkdirSync(incoming, { recursive: true });
    fs.writeFileSync(sessionPath(uploadId), Buffer.alloc(0));
    writeSession(meta);
    return { uploadId, chunkBytes: DEFAULT_CHUNK_BYTES, received: 0, maxVideoBytes: cap };
  }

  /** Append a chunk at `offset` (must be the next byte, or a retry of already-received bytes). */
  function appendUpload(uploadId, { offset, data }, principal, workspaceId) {
    const meta = readSession(uploadId, workspaceId);
    if (meta.createdBy && principal?.actor && meta.createdBy !== principal.actor) {
      // Same workspace is enough; agents and the UI may share a session started by either.
    }
    if (!Buffer.isBuffer(data) || data.length === 0) throw badRequest("The chunk is empty.");
    const off = offset == null ? meta.received : Number(offset);
    if (!Number.isInteger(off) || off < 0)
      throw badRequest("offset must be a non-negative integer.");
    if (off > meta.received)
      throw badRequest(`offset ${off} skips bytes (received ${meta.received} so far).`);
    const overlap = meta.received - off;
    const fresh = overlap >= data.length ? Buffer.alloc(0) : data.subarray(overlap);
    const next = meta.received + fresh.length;
    if (next > cap)
      throw new HttpError(
        413,
        "media_too_large",
        `The file is too large (${fmtSize(next)}; max ${fmtSize(cap)}).`,
      );
    if (meta.declaredSize != null && next > meta.declaredSize)
      throw badRequest(`Chunk would exceed the declared size (${fmtSize(meta.declaredSize)}).`);
    if (fresh.length) {
      const fd = fs.openSync(sessionPath(uploadId), "a");
      try {
        fs.writeSync(fd, fresh);
      } finally {
        fs.closeSync(fd);
      }
    }
    meta.received = next;
    writeSession(meta);
    return {
      uploadId,
      received: meta.received,
      declaredSize: meta.declaredSize,
      complete: meta.declaredSize != null && meta.received === meta.declaredSize,
    };
  }

  async function appendUploadStream(uploadId, { offset, stream }, principal, workspaceId) {
    const meta = readSession(uploadId, workspaceId);
    const off = offset == null ? meta.received : Number(offset);
    if (!Number.isInteger(off) || off < 0)
      throw badRequest("offset must be a non-negative integer.");
    if (off > meta.received)
      throw badRequest(`offset ${off} skips bytes (received ${meta.received} so far).`);
    let skip = meta.received - off;
    const fd = fs.openSync(sessionPath(uploadId), "a");
    try {
      for await (const c of stream) {
        let buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
        if (skip) {
          if (buf.length <= skip) {
            skip -= buf.length;
            continue;
          }
          buf = buf.subarray(skip);
          skip = 0;
        }
        const next = meta.received + buf.length;
        if (next > cap)
          throw new HttpError(
            413,
            "media_too_large",
            `The file is too large (${fmtSize(next)}; max ${fmtSize(cap)}).`,
          );
        if (meta.declaredSize != null && next > meta.declaredSize)
          throw badRequest(`Chunk would exceed the declared size (${fmtSize(meta.declaredSize)}).`);
        fs.writeSync(fd, buf);
        meta.received = next;
      }
    } finally {
      fs.closeSync(fd);
    }
    writeSession(meta);
    return {
      uploadId,
      received: meta.received,
      declaredSize: meta.declaredSize,
      complete: meta.declaredSize != null && meta.received === meta.declaredSize,
    };
  }

  async function completeUpload(uploadId, principal, workspaceId) {
    const meta = readSession(uploadId, workspaceId);
    if (meta.received <= 0) throw badRequest("No bytes were uploaded.");
    const tmp = sessionPath(uploadId);
    let item;
    try {
      item = await saveFromFile(
        {
          filePath: tmp,
          mimeType: meta.mimeType,
          name: meta.name,
          source: "upload",
          size: meta.received,
        },
        principal,
        workspaceId,
      );
    } finally {
      try {
        fs.unlinkSync(sessionMetaPath(uploadId));
      } catch {
        /* moved or missing */
      }
    }
    return item;
  }

  /** Metadata of a stored file in `workspaceId` (404 for other workspaces). */
  function get(id, workspaceId) {
    const r = row(id);
    if (!r || (workspaceId != null && r.workspace_id != null && r.workspace_id !== workspaceId))
      throw notFound(`Media ${id} not found`);
    return { ...toItem(r), missing: !fs.existsSync(fileOf(r)) };
  }

  /** Absolute path of a stored file (null when the id is unknown or the file is gone). */
  function pathOf(id) {
    const r = row(id);
    if (!r) return null;
    const f = fileOf(r);
    return fs.existsSync(f) ? f : null;
  }

  function list(workspaceId) {
    return db
      .prepare(
        "SELECT * FROM media_files WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 200",
      )
      .all(workspaceId)
      .map(toItem);
  }

  return {
    dir,
    maxVideoBytes: cap,
    limits,
    save,
    saveFromStream,
    saveFromFile,
    fromBase64,
    fromUrl,
    startUpload,
    appendUpload,
    appendUploadStream,
    completeUpload,
    get,
    pathOf,
    list,
    row,
  };
}
