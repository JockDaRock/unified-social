/**
 * Video width, height and duration. Prefers `ffprobe` when it is on PATH (no package
 * dependency). Falls back to a plain-JS parse of the MP4/MOV moov atom.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import { once } from "node:events";

const FFPROBE_MS = 15_000;

function u32(buf, i) {
  return buf.readUInt32BE(i);
}

function u64(buf, i) {
  const hi = u32(buf, i);
  const lo = u32(buf, i + 4);
  return hi * 0x100000000 + lo;
}

/** Read one ISO-BMFF box header at `off`. Returns null at EOF or if truncated. */
function readBox(fd, off, fileSize) {
  if (off + 8 > fileSize) return null;
  const head = Buffer.alloc(16);
  let n = fs.readSync(fd, head, 0, 8, off);
  if (n < 8) return null;
  let size = u32(head, 0);
  const type = head.subarray(4, 8).toString("latin1");
  let hdr = 8;
  if (size === 1) {
    n = fs.readSync(fd, head, 8, 8, off + 8);
    if (n < 8) return null;
    size = u64(head, 8);
    hdr = 16;
  } else if (size === 0) {
    size = fileSize - off;
  }
  if (size < hdr || off + size > fileSize) return null;
  return { type, size, hdr, off, end: off + size };
}

function readExact(fd, off, len) {
  const buf = Buffer.alloc(len);
  const n = fs.readSync(fd, buf, 0, len, off);
  if (n < len) return null;
  return buf;
}

function walk(fd, start, end, fileSize, onBox) {
  let off = start;
  while (off + 8 <= end) {
    const box = readBox(fd, off, fileSize);
    if (!box || box.end > end) break;
    onBox(box);
    off = box.end;
  }
}

function parseMvhd(buf) {
  if (!buf || buf.length < 20) return null;
  const version = buf[0];
  if (version === 1 && buf.length >= 28) {
    const timescale = u32(buf, 20);
    const duration = u64(buf, 24);
    return timescale ? Math.round((duration / timescale) * 1000) : null;
  }
  if (version === 0 && buf.length >= 20) {
    const timescale = u32(buf, 12);
    const duration = u32(buf, 16);
    return timescale ? Math.round((duration / timescale) * 1000) : null;
  }
  return null;
}

/** tkhd width/height are 16.16 fixed-point at the end of the box payload. */
function parseTkhd(buf) {
  if (!buf || buf.length < 4) return null;
  // width/height are the last 8 bytes of the full box payload (after version/flags + fields).
  if (buf.length < 8) return null;
  const width = u32(buf, buf.length - 8) / 65536;
  const height = u32(buf, buf.length - 4) / 65536;
  if (!width || !height) return null;
  return { width: Math.round(width), height: Math.round(height) };
}

/**
 * Parse an MP4/MOV file for duration (ms) and the first non-zero visual track size.
 * @param {string} filePath
 * @returns {{ width: number|null, height: number|null, durationMs: number|null }|null}
 */
export function parseMp4Meta(filePath) {
  const stat = fs.statSync(filePath);
  const fd = fs.openSync(filePath, "r");
  try {
    let durationMs = null;
    let dims = null;
    const fileSize = stat.size;
    const visit = (box) => {
      if (box.type === "moov" || box.type === "trak" || box.type === "mdia") {
        walk(fd, box.off + box.hdr, box.end, fileSize, visit);
        return;
      }
      if (box.type === "mvhd") {
        const buf = readExact(fd, box.off + box.hdr, box.size - box.hdr);
        durationMs = parseMvhd(buf) ?? durationMs;
        return;
      }
      if (box.type === "tkhd" && !dims) {
        const buf = readExact(fd, box.off + box.hdr, box.size - box.hdr);
        dims = parseTkhd(buf);
      }
    };
    walk(fd, 0, fileSize, fileSize, visit);
    if (durationMs == null && !dims) return null;
    return { width: dims?.width ?? null, height: dims?.height ?? null, durationMs };
  } finally {
    fs.closeSync(fd);
  }
}

function runFfprobe(filePath) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "ffprobe",
      [
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        "-select_streams",
        "v:0",
        filePath,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const out = [];
    const err = [];
    child.stdout.on("data", (c) => out.push(c));
    child.stderr.on("data", (c) => err.push(c));
    const t = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("ffprobe timed out"));
    }, FFPROBE_MS);
    child.on("error", (e) => {
      clearTimeout(t);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(t);
      if (code !== 0) {
        reject(new Error(Buffer.concat(err).toString("utf8") || `ffprobe exited ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(out).toString("utf8") || "{}"));
      } catch (e) {
        reject(e);
      }
    });
  });
}

function fromFfprobe(json) {
  const stream = (json.streams ?? []).find((s) => s.codec_type === "video") ?? json.streams?.[0];
  const width = Number(stream?.width) || null;
  const height = Number(stream?.height) || null;
  const dur =
    Number(stream?.duration) ||
    Number(json.format?.duration) ||
    (stream?.duration_ts && stream?.time_base
      ? Number(stream.duration_ts) * Number(stream.time_base.split("/")[0]) || null
      : null);
  const durationMs = Number.isFinite(dur) && dur > 0 ? Math.round(dur * 1000) : null;
  if (width == null && height == null && durationMs == null) return null;
  return { width, height, durationMs, source: "ffprobe" };
}

/**
 * Probe a local video file. Never throws: returns nulls when nothing could be read.
 * @param {string} filePath
 */
export async function probeVideo(filePath) {
  try {
    const json = await runFfprobe(filePath);
    const got = fromFfprobe(json);
    if (got) return got;
  } catch {
    /* no ffprobe or it failed; try the moov atom */
  }
  try {
    const parsed = parseMp4Meta(filePath);
    return parsed
      ? { ...parsed, source: "mp4" }
      : { width: null, height: null, durationMs: null, source: null };
  } catch {
    return { width: null, height: null, durationMs: null, source: null };
  }
}

/** A square or vertical video up to 3 minutes is a YouTube Short (Help Center, 15 Oct 2024+). */
export function isYouTubeShort({ width, height, durationMs }) {
  if (!width || !height || durationMs == null) return false;
  if (durationMs > 3 * 60 * 1000) return false;
  return width <= height;
}

/** @deprecated used only so callers can `await` probe without hanging on a stray ffprobe */
export async function drainFfprobe(child) {
  if (child) await once(child, "close").catch(() => {});
}
