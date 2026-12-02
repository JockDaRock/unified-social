/**
 * Optional in-app AI. Disabled by default: with AI off the app works fully and agents can
 * drive it via MCP instead.
 *
 * Provider styles: "openai" (OpenAI-compatible /chat/completions), "anthropic"
 * (Anthropic-compatible /v1/messages) and "ollama" (Ollama-style /api/chat).
 * Each is configured with baseUrl + apiKey (+ model).
 */

export const PROVIDER_STYLES = ["openai", "anthropic", "ollama"];

export class AiDisabledError extends Error {
  constructor() {
    super("In-app AI is disabled. Enable it in Settings, or drive the app from an agent via MCP.");
    this.name = "AiDisabledError";
    this.code = "AI_DISABLED";
  }
}

const trimSlash = (s) => String(s ?? "").replace(/\/+$/, "");

/**
 * Build the HTTP request for a chat completion in the given provider style.
 * @param {{ provider: string, baseUrl: string, apiKey?: string, model: string }} cfg
 * @param {{ system?: string, messages: {role:'user'|'assistant', content:string}[], maxTokens?: number }} req
 */
export function buildRequest(cfg, { system, messages, maxTokens = 512 }) {
  const base = trimSlash(cfg.baseUrl);
  const headers = { "content-type": "application/json" };
  if (cfg.provider === "openai") {
    if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
    const msgs = system ? [{ role: "system", content: system }, ...messages] : messages;
    return {
      url: `${base}/chat/completions`,
      headers,
      body: { model: cfg.model, messages: msgs, max_tokens: maxTokens },
    };
  }
  if (cfg.provider === "anthropic") {
    if (cfg.apiKey) headers["x-api-key"] = cfg.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    return {
      url: `${base}/v1/messages`,
      headers,
      body: { model: cfg.model, max_tokens: maxTokens, messages, ...(system ? { system } : {}) },
    };
  }
  if (cfg.provider === "ollama") {
    if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
    const msgs = system ? [{ role: "system", content: system }, ...messages] : messages;
    return {
      url: `${base}/api/chat`,
      headers,
      body: { model: cfg.model, messages: msgs, stream: false },
    };
  }
  throw new Error(`Unknown AI provider style: ${cfg.provider}`);
}

/** Extract the text from a provider response body. */
export function parseResponse(provider, json) {
  if (provider === "openai") return json?.choices?.[0]?.message?.content ?? "";
  if (provider === "anthropic")
    return (json?.content ?? [])
      .filter((c) => c.type === "text")
      .map((c) => c.text)
      .join("");
  if (provider === "ollama") return json?.message?.content ?? "";
  throw new Error(`Unknown AI provider style: ${provider}`);
}

/**
 * @param {{ enabled: boolean, provider?: string, baseUrl?: string, model?: string }} aiConfig
 * @param {{ apiKey?: string, fetch?: typeof fetch }} [deps]
 */
export function createAiClient(aiConfig, deps = {}) {
  const enabled = Boolean(
    aiConfig?.enabled && aiConfig.provider && aiConfig.baseUrl && aiConfig.model,
  );
  const doFetch = deps.fetch ?? globalThis.fetch;
  return {
    enabled,
    status() {
      return {
        enabled,
        provider: enabled ? aiConfig.provider : null,
        model: enabled ? aiConfig.model : null,
        styles: PROVIDER_STYLES,
      };
    },
    /** @param {{ system?: string, messages: any[], maxTokens?: number }} req */
    async complete(req) {
      if (!enabled) throw new AiDisabledError();
      const cfg = { ...aiConfig, apiKey: deps.apiKey };
      const { url, headers, body } = buildRequest(cfg, req);
      const res = await doFetch(url, { method: "POST", headers, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(`AI provider returned HTTP ${res.status}`);
      return parseResponse(cfg.provider, await res.json());
    },
  };
}
