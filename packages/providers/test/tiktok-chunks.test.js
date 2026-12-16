import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import {
  planChunks,
  chunkedInboxUpload,
  TT_CHUNK,
  TT_MIN_CHUNK,
  TT_MAX_CHUNK,
} from "../src/tiktok/upload.js";

// TikTok FILE_UPLOAD chunk rules (Send a Video File to TikTok, "Chunk restrictions"):
// total_chunk_count = floor(video_size / chunk_size); chunks 5-64 MB; final chunk up to 128 MB;
// videos under 5 MB sent whole; videos over 64 MB in more than one chunk; 1-1,000 chunks.
const MB = 1_000_000;
const MAX_FINAL = 128 * MB;

function checkPlan(size) {
  const plan = planChunks(size);
  const { chunkSize, total, chunks } = plan;
  expect(total).toBe(Math.max(1, Math.floor(size / chunkSize)));
  expect(total).toBe(chunks.length);
  expect(total).toBeGreaterThanOrEqual(1);
  expect(total).toBeLessThanOrEqual(1000);
  if (size < TT_MIN_CHUNK) {
    expect(chunkSize).toBe(size);
    expect(total).toBe(1);
  }
  if (size > TT_MAX_CHUNK) expect(total).toBeGreaterThan(1);
  let off = 0;
  chunks.forEach((c, i) => {
    expect(c.offset).toBe(off);
    off += c.length;
    const last = i === chunks.length - 1;
    if (!last) {
      expect(c.length).toBe(chunkSize);
      expect(c.length).toBeGreaterThanOrEqual(TT_MIN_CHUNK);
      expect(c.length).toBeLessThanOrEqual(TT_MAX_CHUNK);
    } else {
      expect(c.length).toBeGreaterThanOrEqual(Math.min(chunkSize, size));
      expect(c.length).toBeLessThanOrEqual(MAX_FINAL);
      if (size >= TT_MIN_CHUNK) expect(c.length).toBeGreaterThanOrEqual(TT_MIN_CHUNK);
    }
  });
  expect(off).toBe(size); // every byte is sent exactly once
  return plan;
}

describe("TikTok FILE_UPLOAD chunk plan", () => {
  it("sends videos under 5 MB whole, as one chunk", () => {
    for (const size of [1, 4_194_304, TT_MIN_CHUNK - 1]) {
      const p = checkPlan(size);
      expect(p).toMatchObject({ chunkSize: size, total: 1 });
    }
  });

  it("sends videos from 5 MB up to 64 MB whole, as one chunk", () => {
    for (const size of [TT_MIN_CHUNK, 10 * 1024 * 1024, 20_554_898, 50_000_123, TT_MAX_CHUNK]) {
      const p = checkPlan(size);
      expect(p).toMatchObject({ chunkSize: size, total: 1 });
    }
  });

  it("the failed acmedev video (20,554,898 bytes) is one chunk, not two", () => {
    // Old code: chunk_size 10 MiB, total_chunk_count ceil(20554898 / 10485760) = 2, rejected by TikTok.
    expect(planChunks(20_554_898)).toEqual({
      chunkSize: 20_554_898,
      total: 1,
      chunks: [{ offset: 0, length: 20_554_898 }],
    });
  });

  it("splits videos over 64 MB with total_chunk_count = floor(size / chunk_size)", () => {
    const exact = checkPlan(7 * TT_CHUNK); // exact multiple: no trailing bytes
    expect(exact.total).toBe(7);
    expect(exact.chunks.at(-1).length).toBe(TT_CHUNK);

    const smallRest = checkPlan(7 * TT_CHUNK + 123); // remainder far below the 5 MB minimum
    expect(smallRest.total).toBe(7);
    expect(smallRest.chunks.at(-1).length).toBe(TT_CHUNK + 123);

    const bigRest = checkPlan(7 * TT_CHUNK + TT_CHUNK - 1);
    expect(bigRest.total).toBe(7);
    expect(bigRest.chunks.at(-1).length).toBe(2 * TT_CHUNK - 1);

    const justOver = checkPlan(TT_MAX_CHUNK + 1);
    expect(justOver.total).toBe(6);
  });

  it("handles large files", () => {
    for (const size of [500_000_123, 1024 * MB, 4 * 1024 * MB]) checkPlan(size);
  });

  it("rejects an empty file", () => {
    expect(() => planChunks(0)).toThrow(/empty/);
  });
});

describe("TikTok inbox upload sends the planned chunks (mocked HTTP)", () => {
  function fakeFile(size) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tt-chunk-"));
    const file = path.join(dir, "clip.mp4");
    const fd = fs.openSync(file, "w");
    fs.ftruncateSync(fd, size); // sparse file: cheap even for large sizes
    fs.closeSync(fd);
    return file;
  }

  async function upload(size) {
    const file = fakeFile(size);
    const calls = [];
    const tt = {
      async api(p, req) {
        calls.push({ url: p, ...req });
        return {
          data: { data: { publish_id: "pub_1", upload_url: "https://upload.example/u1" } },
        };
      },
      async request(req) {
        calls.push(req);
        return { status: 206, data: null, headers: new Headers() };
      },
    };
    try {
      const out = await chunkedInboxUpload(tt, { item: { path: file, mimeType: "video/mp4" } });
      expect(out).toEqual({ publishId: "pub_1" });
    } finally {
      fs.rmSync(path.dirname(file), { recursive: true, force: true });
    }
    return calls;
  }

  it("uploads the 20,554,898-byte video as a single whole-file PUT", async () => {
    const size = 20_554_898;
    const calls = await upload(size);
    expect(calls[0].json.source_info).toEqual({
      source: "FILE_UPLOAD",
      video_size: size,
      chunk_size: size,
      total_chunk_count: 1,
    });
    const puts = calls.slice(1);
    expect(puts).toHaveLength(1);
    expect(puts[0].headers["content-range"]).toBe(`bytes 0-${size - 1}/${size}`);
    expect(puts[0].headers["content-length"]).toBe(String(size));
  });

  it("uploads a large video in order, the last chunk carrying the trailing bytes", async () => {
    const size = 7 * TT_CHUNK + 123;
    const calls = await upload(size);
    expect(calls[0].json.source_info).toMatchObject({
      video_size: size,
      chunk_size: TT_CHUNK,
      total_chunk_count: 7,
    });
    const puts = calls.slice(1);
    expect(puts).toHaveLength(7);
    expect(puts[0].headers["content-range"]).toBe(`bytes 0-${TT_CHUNK - 1}/${size}`);
    expect(puts[6].headers["content-range"]).toBe(`bytes ${6 * TT_CHUNK}-${size - 1}/${size}`);
    expect(puts[6].headers["content-length"]).toBe(String(TT_CHUNK + 123));
    expect(puts.reduce((n, p) => n + p.body.length, 0)).toBe(size);
  });
});
