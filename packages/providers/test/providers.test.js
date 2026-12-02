import { describe, it, expect } from "vitest";
import { listProviders, getProvider, ADAPTER_METHODS, NotImplementedError } from "../src/index.js";
import { DEFAULT_CONNECTORS } from "../src/connectors.js";

describe("providers", () => {
  it("hides opt-in integrations unless enabled", () => {
    const ids = listProviders({}).map((p) => p.id);
    expect(ids).toEqual(["x", "facebook", "instagram", "linkedin", "youtube", "tiktok"]);
    const withOptIn = listProviders({
      integrations: { reddit: { enabled: true }, brightdata: { enabled: true } },
    });
    expect(withOptIn.map((p) => p.id)).toContain("reddit");
    expect(withOptIn.map((p) => p.id)).toContain("brightdata");
  });

  it("every adapter implements the contract", async () => {
    for (const p of listProviders({
      integrations: { reddit: { enabled: true }, brightdata: { enabled: true } },
    })) {
      for (const m of ADAPTER_METHODS) expect(typeof p[m]).toBe("function");
    }
    await expect(getProvider("reddit").publish({}, {})).rejects.toBeInstanceOf(NotImplementedError);
    expect(
      ["x", "facebook", "instagram", "linkedin", "youtube", "tiktok"].every(
        (id) => getProvider(id).implemented,
      ),
    ).toBe(true);
  });

  it("TikTok publish is the unaudited inbox-draft path", () => {
    const t = getProvider("tiktok");
    expect(t.implemented).toBe(true);
    expect(t.capabilities).toEqual(
      expect.arrayContaining(["publish", "private_draft", "analytics"]),
    );
  });
});

describe("setup guide shape", () => {
  it("every exported guide has the shape Setup expects", () => {
    expect(DEFAULT_CONNECTORS.length).toBeGreaterThan(0);
    for (const c of DEFAULT_CONNECTORS) {
      const g = c.guide;
      expect(g, c.id).toBeTruthy();
      expect(typeof g.title).toBe("string");
      expect(typeof g.summary).toBe("string");
      expect(g.summary.length).toBeGreaterThan(0);
      expect(Array.isArray(g.docs), `${c.id}.docs must be an array`).toBe(true);
      expect(g.docs.length).toBeGreaterThan(0);
      for (const d of g.docs) {
        expect(typeof d).toBe("string");
        expect(d).toMatch(/^https:\/\//);
      }
      expect(Array.isArray(g.steps), `${c.id}.steps must be an array`).toBe(true);
      expect(g.steps.length).toBeGreaterThan(0);
      for (const s of g.steps) {
        expect(typeof s.title).toBe("string");
        expect(typeof s.body).toBe("string");
      }
      expect(Array.isArray(g.permissions), `${c.id}.permissions must be an array`).toBe(true);
      expect(g.permissions.map((p) => p.scope)).toEqual(
        c.scopes ?? g.permissions.map((p) => p.scope),
      );
      if (g.prerequisites !== undefined) {
        expect(Array.isArray(g.prerequisites)).toBe(true);
        for (const row of g.prerequisites) expect(typeof row).toBe("string");
      }
      if (g.fallback !== undefined) expect(typeof g.fallback).toBe("string");
      if (g.pasteRedirect !== undefined) expect(typeof g.pasteRedirect).toBe("string");
    }
  });

  it("YouTube official docs include Data API, OAuth installed/web, and Google Auth Platform help", () => {
    const docs = DEFAULT_CONNECTORS.find((c) => c.id === "youtube").guide.docs.join("\n");
    expect(docs).toContain("https://developers.google.com/youtube/v3/getting-started");
    expect(docs).toContain("https://developers.google.com/identity/protocols/oauth2/native-app");
    expect(docs).toContain("https://developers.google.com/identity/protocols/oauth2/web-server");
    expect(docs).toContain("https://support.google.com/cloud/answer/15544987");
  });
});
