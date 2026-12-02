import { describe, expect, it } from "vitest";
import { plural } from "../src/lib/plural.js";
import { approvePlan, defaultMode, whenLabel } from "../src/lib/publish.js";

const tz = "America/Chicago";
const now = Date.parse("2026-11-04T18:00:00Z");
const base = { platforms: ["X", "LinkedIn"], targets: [], tz, now };

describe("approvePlan", () => {
  it("defaults to schedule (never to publishing) when no option was stored", () => {
    expect(defaultMode({})).toBe("schedule");
    expect(defaultMode({ publish_mode: "now" })).toBe("now");
  });
  it("publish now says exactly that", () => {
    const p = approvePlan({ ...base, mode: "now" });
    expect(p.error).toBeUndefined();
    expect(p.ok).toBe("Approve & publish now to X, LinkedIn");
    expect(p.button).toBe("Approve & publish now");
  });
  it("schedule names the time in the user's zone", () => {
    const at = "2026-11-30T16:00:00Z";
    const p = approvePlan({ ...base, mode: "schedule", at });
    expect(whenLabel(at, tz)).toBe("Nov 30, 10:00 AM CT");
    expect(p.ok).toBe("Approve & schedule for Nov 30, 10:00 AM CT");
  });
  it("blocks a missing, past or too-soon time", () => {
    expect(approvePlan({ ...base, mode: "schedule", at: null }).error).toBeTruthy();
    expect(
      approvePlan({ ...base, mode: "schedule", at: "2026-11-01T00:00:00Z" }).error,
    ).toBeTruthy();
    expect(
      approvePlan({ ...base, mode: "schedule", at: new Date(now + 30_000).toISOString() }).error,
    ).toBeTruthy();
  });
});

describe("plural", () => {
  it("picks singular for exactly 1", () => {
    expect(plural(1, "post")).toBe("1 post");
    expect(plural(0, "post")).toBe("0 posts");
    expect(plural(2, "reply", "replies")).toBe("2 replies");
    expect(plural(1200, "like")).toBe("1,200 likes");
  });
});
