import fs from "node:fs";
import { localStat, mimeOf, readSlice } from "../lib/media.js";
import { ProviderError } from "../lib/http.js";
import { YT_UPLOAD, classifyYoutubeError } from "./client.js";

/** Resumable upload chunks must be multiples of 256 KiB except the last (upload guide). */
export const YT_CHUNK = 256 * 1024 * 32; // 8 MiB

function videoFile(item) {
  if (item.path) {
    const info = localStat(item);
    return {
      ...info,
      mimeType: item.mimeType ?? info.mimeType,
      slice: (off, len) => readSlice(info.path, off, len),
    };
  }
  throw new ProviderError("YouTube uploads need a local video file (mediaId or path).", {
    provider: "youtube",
    kind: "invalid",
  });
}

/**
 * Resumable videos.insert, then optional thumbnails.set.
 * https://developers.google.com/youtube/v3/guides/uploading_a_video
 */
export async function resumableUpload(yt, { item, snippet, status, thumbnailPath }) {
  const file = videoFile(item);
  const mime = file.mimeType || "video/mp4";
  const init = await yt.request({
    method: "POST",
    operation: "videos.insert",
    url: `${YT_UPLOAD}/videos`,
    query: { uploadType: "resumable", part: "snippet,status" },
    headers: {
      "content-type": "application/json; charset=UTF-8",
      "x-upload-content-type": mime,
      "x-upload-content-length": String(file.size),
    },
    json: { snippet, status },
  });
  const session = init.headers?.get?.("location") ?? init.headers?.get?.("Location");
  if (!session)
    throw new ProviderError("YouTube did not return a resumable upload URL.", {
      provider: "youtube",
      kind: "server",
    });
  let last;
  for (let off = 0; off < file.size;) {
    const len = Math.min(YT_CHUNK, file.size - off);
    const chunk = file.slice(off, len);
    const end = off + chunk.length - 1;
    last = await yt.request({
      method: "PUT",
      operation: "videos.insert.upload",
      url: session,
      headers: {
        "content-type": mime,
        "content-length": String(chunk.length),
        "content-range": `bytes ${off}-${end}/${file.size}`,
      },
      body: chunk,
      cost: { bucket: "general", units: 0 },
      ok: (s) => s === 308 || (s >= 200 && s < 300),
      classify: classifyYoutubeError,
    });
    off = end + 1;
  }
  const video = last?.data;
  const id = video?.id;
  if (!id)
    throw new ProviderError("YouTube did not return a video id.", {
      provider: "youtube",
      kind: "server",
    });
  if (thumbnailPath) {
    const thumb = fs.readFileSync(thumbnailPath);
    const thumbMime = mimeOf({ path: thumbnailPath }) || "image/jpeg";
    await yt.request({
      method: "POST",
      operation: "thumbnails.set",
      url: `${YT_UPLOAD}/thumbnails/set`,
      query: { videoId: id },
      headers: { "content-type": thumbMime, "content-length": String(thumb.length) },
      body: thumb,
    });
  }
  return video;
}
