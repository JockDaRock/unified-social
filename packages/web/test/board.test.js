import { describe, expect, it } from "vitest";
import { colOf, colsFor, planMove } from "../src/lib/board.js";

describe("publishing board guardrails", () => {
  it("maps API statuses onto the mockup's columns", () => {
    expect(colOf("suggested")).toBe("ai");
    expect(colOf("draft")).toBe("pending");
    expect(colOf("failed")).toBe("pending");
    expect(colOf("publishing")).toBe("scheduled");
    expect(colOf("cancelled")).toBeNull();
  });

  it("adds a Missed column only when held posts exist", () => {
    expect(colsFor([{ status: "draft" }]).map((c) => c.id)).not.toContain("missed");
    expect(colsFor([{ status: "missed" }]).map((c) => c.id)).toContain("missed");
  });

  it("never publishes or schedules without an explicit approval step", () => {
    expect(planMove("draft", "published")).toEqual({ kind: "approve", mode: "now" });
    expect(planMove("suggested", "published")).toEqual({ kind: "approve", mode: "now" });
    expect(planMove("draft", "scheduled")).toEqual({ kind: "approve", mode: "schedule" });
    expect(planMove("approved", "scheduled")).toEqual({ kind: "approve", mode: "schedule" });
    expect(planMove("approved", "published").kind).toBe("publish");
    expect(planMove("draft", "approved")).toEqual({ kind: "approve", mode: null });
  });

  it("does not let cards leave Scheduled or Published by dragging", () => {
    for (const to of ["ai", "pending", "approved", "published"])
      expect(planMove("scheduled", to).kind).toBe("deny");
    for (const to of ["ai", "pending", "approved", "scheduled"])
      expect(planMove("published", to).kind).toBe("deny");
    expect(planMove("publishing", "pending").kind).toBe("deny");
    expect(planMove("draft", "missed").kind).toBe("deny");
  });

  it("moves between AI Suggested and Drafts with a status edit", () => {
    expect(planMove("suggested", "pending")).toEqual({ kind: "status", status: "draft" });
    expect(planMove("draft", "ai")).toEqual({ kind: "status", status: "suggested" });
    expect(planMove("approved", "pending")).toEqual({ kind: "status", status: "draft" });
  });
});
