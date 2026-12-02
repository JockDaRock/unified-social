import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { agentKeysFor } from "../src/main.js";

const dirWith = (cfg) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "us-cli-keys-"));
  fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify(cfg));
  return dir;
};

describe("mcp agent keys", () => {
  it("uses one key per workspace and re-reads config.json", () => {
    const dir = dirWith({ agentToken: "legacy", workspaceAgentTokens: { 1: "legacy", 3: "k3" } });
    const keys = agentKeysFor(dir);
    expect(keys()).toEqual([
      { workspaceId: 1, token: "legacy" },
      { workspaceId: 3, token: "k3" },
    ]);
    fs.writeFileSync(
      path.join(dir, "config.json"),
      JSON.stringify({ workspaceAgentTokens: { 1: "legacy", 3: "rotated" } }),
    );
    expect(keys()[1]).toEqual({ workspaceId: 3, token: "rotated" });
  });

  it("--workspace limits and orders the keys; the legacy token maps to workspace 1", () => {
    const dir = dirWith({ agentToken: "legacy", workspaceAgentTokens: { 2: "k2" } });
    expect(agentKeysFor(dir, "2,1")()).toEqual([
      { workspaceId: 2, token: "k2" },
      { workspaceId: 1, token: "legacy" },
    ]);
    expect(() => agentKeysFor(dir, "abc")).toThrow("--workspace");
  });
});
