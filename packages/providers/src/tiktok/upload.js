import { localStat, readSlice } from "../lib/media.js";
import { ProviderError } from "../lib/http.js";

/** TikTok FILE_UPLOAD chunks: 5–64 MB except the last. 10 MiB stays in that range. */
export const TT_CHUNK = 10 * 1024 * 1024;

function videoFile(item) {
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
  const chunkSize = file.size < TT_CHUNK ? file.size : TT_CHUNK;
  const total = Math.max(1, Math.ceil(file.size / chunkSize));
  const init = await tt.api("/v2/post/publish/inbox/video/init/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    json: {
      source_info: {
        source: "FILE_UPLOAD",
        video_size: file.size,
        chunk_size: chunkSize,
        total_chunk_count: total,
      },
    },
  });
  const data = init.data?.data ?? init.data ?? {};
  const uploadUrl = data.upload_url;
  const publishId = data.publish_id;
  if (!uploadUrl || !publishId)
    throw new ProviderError("TikTok did not return an inbox upload URL.", {
      provider: "tiktok",
      kind: "server",
    });
  for (let i = 0, off = 0; i < total; i++) {
    const len = Math.min(chunkSize, file.size - off);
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
    off = end + 1;
  }
  return { publishId };
}
