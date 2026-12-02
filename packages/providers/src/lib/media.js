import fs from "node:fs";
import path from "node:path";

/**
 * Post media items: { type: 'image'|'video', url?: string (public https), path?: string (local file),
 * mimeType?: string, altText?: string }
 */
const MIME = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
};

export function mimeOf(item) {
  if (item.mimeType) return item.mimeType;
  const ext = path.extname(item.path ?? new URL(item.url ?? "file:///x").pathname).toLowerCase();
  return MIME[ext] ?? "application/octet-stream";
}

/** Absolute path of a local media file (Windows paths like C:\\Users\\... work). */
export function localPathOf(item) {
  if (!item?.path) return null;
  return path.resolve(item.path);
}

/** Read a local media file (path.resolve keeps Windows paths like C:\\Users\\... working). */
export function readLocal(item) {
  const file = localPathOf(item);
  const data = fs.readFileSync(file);
  return { data, size: data.length, name: path.basename(file), mimeType: mimeOf(item), path: file };
}

/** Size of a local file without loading it. */
export function localStat(item) {
  const file = localPathOf(item);
  const st = fs.statSync(file);
  return { size: st.size, name: path.basename(file), mimeType: mimeOf(item), path: file };
}

/**
 * Read a slice of a local file (for chunked platform uploads).
 * @param {string} file
 * @param {number} offset
 * @param {number} length
 */
export function readSlice(file, offset, length) {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(length);
    const n = fs.readSync(fd, buf, 0, length, offset);
    return n === length ? buf : buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

export const isPublicUrl = (u) => {
  try {
    const url = new URL(u);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
};
