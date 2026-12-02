// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { colOf } from "../src/lib/board.js";
import { mediaIssues } from "../src/lib/media.js";
import { IMPLEMENTED, P, PK } from "../src/lib/platforms.js";
import {
  DEFAULT_YT,
  isYouTubeShort,
  shortsWarning,
  willBeShort,
  ytOptionsPayload,
} from "../src/lib/youtube.js";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach } from "vitest";
import { YoutubeFields } from "../src/pages/YoutubeFields.jsx";

afterEach(() => cleanup());

const vertical = {
  type: "video",
  mediaId: "med_aaaaaaaaaaaaaaaaaaaaaaaa",
  durationMs: 20_000,
  width: 1080,
  height: 1920,
  name: "short.mp4",
};
const landscape = { ...vertical, width: 1920, height: 1080, durationMs: 200_000, name: "talk.mp4" };

describe("YouTube platform presence", () => {
  it("is implemented, red, and listed after Instagram", () => {
    expect(IMPLEMENTED.has("youtube")).toBe(true);
    expect(P.youtube.bg).toBe("#FF0000");
    expect(PK).toContain("youtube");
    expect(PK.indexOf("youtube")).toBeGreaterThan(PK.indexOf("instagram"));
  });
});

describe("YouTube Shorts helpers", () => {
  it("auto-detects vertical or square videos of 3 minutes or less", () => {
    expect(isYouTubeShort([vertical])).toBe(true);
    expect(isYouTubeShort([landscape])).toBe(false);
    expect(willBeShort({ shorts: "auto" }, [vertical])).toBe(true);
    expect(willBeShort({ shorts: false }, [vertical])).toBe(false);
    expect(shortsWarning({ shorts: true }, [landscape])).toMatch(/may not qualify as a Short/);
    expect(shortsWarning({ shorts: true }, [vertical])).toBeNull();
  });
});

describe("YoutubeFields", () => {
  it("defaults Made for Kids and synthetic disclosure to off, and warns on a non-Short toggle", () => {
    const calls = [];
    const yt = { ...DEFAULT_YT, title: "Launch", shorts: true };
    render(
      <YoutubeFields yt={yt} setYt={(next) => calls.push(next)} media={[landscape]} ro={false} />,
    );
    expect(screen.getByTestId("yt-title").value).toBe("Launch");
    expect(screen.getByTestId("yt-made-for-kids").checked).toBe(false);
    expect(screen.getByTestId("yt-synthetic").checked).toBe(false);
    expect(screen.getByTestId("yt-community-note").textContent).toMatch(/Community posts/);
    expect(screen.getByTestId("yt-shorts-warning").textContent).toMatch(/wider than it is tall/);
    fireEvent.change(screen.getByTestId("yt-privacy"), { target: { value: "unlisted" } });
    expect(calls.at(-1).privacy).toBe("unlisted");
    expect(mediaIssues("youtube", [])).toContain("YouTube posts need exactly one video.");
    expect(ytOptionsPayload({ ...DEFAULT_YT, title: "T", madeForKids: false }).madeForKids).toBe(
      false,
    );
  });
});

describe("Kanban inbox status", () => {
  it("places TikTok inbox posts in the Published column", () => {
    expect(colOf("inbox")).toBe("published");
  });
});
