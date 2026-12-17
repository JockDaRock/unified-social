import { localStat, readSlice } from "../lib/media.js";
import { ProviderError } from "../lib/http.js";

/**
 * TikTok FILE_UPLOAD chunk rules (Send a Video File to TikTok, "Chunk restrictions", checked
 * 2026-12-15):
 *  - total_chunk_count must equal video_size / chunk_size rounded DOWN;
 *  - each chunk is 5 MB to 64 MB; the final chunk may be larger than chunk_size, up to 128 MB,
 *    to take the trailing bytes;
 *  - a video smaller than 5 MB is sent whole, with chunk_size equal to its size;
 *  - a video larger than 64 MB must be sent in more than one chunk; 1 to 1,000 chunks.
 * https://developers.tiktok.com/doc/content-posting-api-reference-send-video-file#chunk_restrictions
 * Decimal MB, so every limit holds whichever way TikTok counts a megabyte.
 */
export const TT_MB = 1_000_000;
export const TT_MIN_CHUNK = 5 * TT_MB;
export const TT_MAX_CHUNK = 64 * TT_MB;
/** Chunk size used when a video has to be split (10 MB, inside 5 to 64 MB). */
export const TT_CHUNK = 10 * TT_MB;

/**
 * How to split a video of `size` bytes for FILE_UPLOAD.
 * Videos up to 64 MB go up whole as one chunk (chunk_size = video_size, total_chunk_count = 1).
 * Larger videos use 10 MB chunks, total_chunk_count = floor(size / chunk_size), and the last
 * chunk carries the trailing bytes (at most just under 20 MB, well under 128 MB).
 * @param {number} size
 * @returns {{ chunkSize: number, total: number, chunks: { offset: number, length: number }[] }}
 */
export function planChunks(size) {
  if (!Number.isInteger(size) || size <= 0)
    throw new ProviderError("The TikTok video file is empty.", {
      provider: "tiktok",
      kind: "invalid",
    });
  let chunkSize;
  let total;
  if (size <= TT_MAX_CHUNK) {
    chunkSize = size;
    total = 1;
  } else {
    chunkSize = TT_CHUNK;
    total = Math.floor(size / chunkSize);
  }
  if (total > 1000)
    throw new ProviderError("The TikTok video is too large to upload (more than 1,000 chunks).", {
      provider: "tiktok",
      kind: "invalid",
    });
  const chunks = [];
  for (let i = 0; i < total; i++) {
    const offset = i * chunkSize;
    // The last chunk runs to the end of the file and so includes any trailing bytes.
    const end = i === total - 1 ? size : offset + chunkSize;
    chunks.push({ offset, length: end - offset });
  }
  return { chunkSize, total, chunks };
}

export function videoFile(item) {
  if (item.path) {
    const info = localStat(item);
    return {
      ...info,
      mimeType: item.mimeType ?? info.mimeType,
      slice: (off, len) => readSlice(info.path, off, len),
    };
  }
  throw new ProviderError("TikTok uploads need a local video file (mediaId or path).", {
    provider: "tiktok",
    kind: "invalid",
  });
}

/**
 * Content Posting API — upload to inbox (draft). Not Direct Post.
 * https://developers.tiktok.com/doc/content-posting-api-reference-upload-video
 */
export async function chunkedInboxUpload(tt, { item }) {
  const file = videoFile(item);
  const plan = planChunks(file.size);
  const init = await tt.api("/v2/post/publish/inbox/video/init/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    json: { source_info: sourceInfoFor(file, plan) },
  });
  const data = init.data?.data ?? init.data ?? {};
  const uploadUrl = data.upload_url;
  const publishId = data.publish_id;
  if (!uploadUrl || !publishId)
    throw new ProviderError("TikTok did not return an inbox upload URL.", {
      provider: "tiktok",
      kind: "server",
    });
  await uploadChunks(tt, { uploadUrl, file, plan });
  return { publishId };
}

/** FILE_UPLOAD source_info for a file and its chunk plan (same for inbox and Direct Post). */
export function sourceInfoFor(file, plan = planChunks(file.size)) {
  return {
    source: "FILE_UPLOAD",
    video_size: file.size,
    chunk_size: plan.chunkSize,
    total_chunk_count: plan.total,
  };
}

/**
 * PUT each planned chunk to the upload_url, in order (Send a Video File to TikTok).
 * https://developers.tiktok.com/doc/content-posting-api-reference-send-video-file
 */
export async function uploadChunks(tt, { uploadUrl, file, plan = planChunks(file.size) }) {
  for (const { offset: off, length: len } of plan.chunks) {
    const chunk = file.slice(off, len);
    const end = off + chunk.length - 1;
    await tt.request({
      method: "PUT",
      url: uploadUrl,
      headers: {
        "content-type": file.mimeType || "video/mp4",
        "content-length": String(chunk.length),
        "content-range": `bytes ${off}-${end}/${file.size}`,
      },
      body: chunk,
    });
  }
}
