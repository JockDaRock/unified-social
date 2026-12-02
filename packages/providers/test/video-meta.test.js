import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import { parseMp4Meta, isYouTubeShort, probeVideo } from "../src/lib/video-meta.js";
import { buildMp4 } from "../../../test-support/mp4.js";

const tmp = [];
const write = (buf, ext = ".mp4") => {
  const f = path.join(os.tmpdir(), `us-mp4-${Date.now()}-${tmp.length}${ext}`);
  fs.writeFileSync(f, buf);
  tmp.push(f);
  return f;
};
afterEach(() => {
  for (const f of tmp) {
    try {
      fs.unlinkSync(f);
    } catch {
      /* ignore */
    }
  }
  tmp.length = 0;
});

describe("parseMp4Meta", () => {
  it("reads width, height and duration from the moov atom", () => {
    const file = write(buildMp4({ width: 1080, height: 1920, durationMs: 45_000 }));
    expect(parseMp4Meta(file)).toEqual({ width: 1080, height: 1920, durationMs: 45_000 });
  });

  it("returns null for a non-mp4 file", () => {
    const file = write(Buffer.from("hello world"), ".bin");
    expect(parseMp4Meta(file)).toBeNull();
  });
});

describe("isYouTubeShort", () => {
  it("is true for vertical or square videos up to 3 minutes", () => {
    expect(isYouTubeShort({ width: 1080, height: 1920, durationMs: 59_000 })).toBe(true);
    expect(isYouTubeShort({ width: 1080, height: 1080, durationMs: 180_000 })).toBe(true);
  });

  it("is false for landscape, longer than 3 minutes, or missing metadata", () => {
    expect(isYouTubeShort({ width: 1920, height: 1080, durationMs: 30_000 })).toBe(false);
    expect(isYouTubeShort({ width: 1080, height: 1920, durationMs: 180_001 })).toBe(false);
    expect(isYouTubeShort({ width: null, height: 1920, durationMs: 10_000 })).toBe(false);
  });
});

describe("probeVideo", () => {
  it("falls back to the moov parser when ffprobe is missing or unhelpful", async () => {
    const file = write(buildMp4({ width: 720, height: 1280, durationMs: 12_000 }));
    const got = await probeVideo(file);
    expect(got.width).toBe(720);
    expect(got.height).toBe(1280);
    expect(got.durationMs).toBe(12_000);
    expect(["mp4", "ffprobe"]).toContain(got.source);
  });
});
