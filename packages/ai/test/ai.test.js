import { describe, it, expect } from "vitest";
import { createAiClient, buildRequest, AiDisabledError } from "../src/index.js";

const msgs = [{ role: "user", content: "hi" }];

describe("ai", () => {
  it("is disabled by default", async () => {
    const ai = createAiClient({ enabled: false });
    expect(ai.enabled).toBe(false);
    await expect(ai.complete({ messages: msgs })).rejects.toBeInstanceOf(AiDisabledError);
  });

  it("builds requests for each provider style", () => {
    const o = buildRequest(
      { provider: "openai", baseUrl: "http://h/v1/", apiKey: "k", model: "m" },
      { system: "s", messages: msgs },
    );
    expect(o.url).toBe("http://h/v1/chat/completions");
    expect(o.headers.authorization).toBe("Bearer k");
    expect(o.body.messages[0].role).toBe("system");
    const a = buildRequest(
      { provider: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "k", model: "m" },
      { system: "s", messages: msgs },
    );
    expect(a.url).toBe("https://api.anthropic.com/v1/messages");
    expect(a.headers["x-api-key"]).toBe("k");
    expect(a.body.system).toBe("s");
    const l = buildRequest(
      { provider: "ollama", baseUrl: "http://localhost:11434", model: "m" },
      { messages: msgs },
    );
    expect(l.url).toBe("http://localhost:11434/api/chat");
    expect(l.body.stream).toBe(false);
  });

  it("calls the configured endpoint when enabled", async () => {
    const calls = [];
    const fakeFetch = async (url, init) => {
      calls.push({ url, init });
      return { ok: true, json: async () => ({ message: { content: "hello" } }) };
    };
    const ai = createAiClient(
      { enabled: true, provider: "ollama", baseUrl: "http://localhost:11434", model: "llama3" },
      { fetch: fakeFetch },
    );
    expect(await ai.complete({ messages: msgs })).toBe("hello");
    expect(calls[0].url).toBe("http://localhost:11434/api/chat");
  });
});
