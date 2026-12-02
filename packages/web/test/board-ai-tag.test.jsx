import { describe, expect, it } from "vitest";
import { toCard } from "../src/pages/Publishing.jsx";

const post = (o) => ({
  id: 1,
  status: "scheduled",
  scheduled_at: "2026-11-26T17:00:00.000Z",
  updated_at: "2026-11-23T17:00:00.000Z",
  content: "Happy Thanksgiving",
  variants: [],
  campaigns: [],
  ...o,
});

describe("board AI tag", () => {
  it("tags in-app AI, agent keys and anything created through MCP (personal tokens too)", () => {
    expect(toCard(post({ origin: "ai" }), "America/Chicago").ai).toBe(true);
    expect(toCard(post({ origin: "agent:mcp", created_via: "mcp" }), "UTC").ai).toBe(true);
    // Older personal-token MCP rows (origin "user") are still tagged via created_via.
    expect(toCard(post({ origin: "user", created_via: "mcp" }), "UTC").ai).toBe(true);
    expect(toCard(post({ origin: "user", created_via: "dashboard" }), "UTC").ai).toBe(false);
    expect(toCard(post({ origin: "user:sam", created_via: "api" }), "UTC").ai).toBe(false);
  });
});
