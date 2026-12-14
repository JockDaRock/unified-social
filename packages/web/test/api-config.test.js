// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

async function loadApi(config) {
  vi.resetModules();
  if (config === undefined) delete globalThis.__UNIFIED_SOCIAL_CONFIG__;
  else globalThis.__UNIFIED_SOCIAL_CONFIG__ = config;
  return import("../src/api.js");
}

afterEach(() => {
  delete globalThis.__UNIFIED_SOCIAL_CONFIG__;
});

describe("frontend runtime API configuration", () => {
  it("uses and normalizes the runtime API base", async () => {
    const { apiUrl, serviceUrl } = await loadApi({
      apiBaseUrl: "https://api.example.com/v1/unified-social/",
    });
    expect(apiUrl("/health")).toBe("https://api.example.com/v1/unified-social/health");
    expect(serviceUrl("/mcp")).toBe("https://api.example.com/v1/unified-social/mcp");
  });

  it("falls back to the same-origin /v1 API for local debugging", async () => {
    const { apiUrl } = await loadApi();
    expect(apiUrl("/health")).toBe("/v1/health");
  });

  it("rejects unsafe runtime API URLs", async () => {
    await expect(loadApi({ apiBaseUrl: "javascript:alert(1)" })).rejects.toThrow(/HTTP\(S\)/);
    await expect(loadApi({ apiBaseUrl: "https://user:pass@example.com/v1" })).rejects.toThrow(
      /without credentials/,
    );
    await expect(loadApi({ apiBaseUrl: "https://api.example.com/v1?x=1" })).rejects.toThrow(
      /query or fragment/,
    );
  });
});
