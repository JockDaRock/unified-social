import { ALL } from "./platforms/index.js";

export { NotImplementedError, defineStubAdapter, ADAPTER_METHODS } from "./adapter.js";
export * as platforms from "./platforms/index.js";
export { ProviderError, createHttp, redactUrl } from "./lib/http.js";
export { createPkcePair, randomState } from "./lib/pkce.js";
export { createConnectorRegistry, DEFAULT_CONNECTORS } from "./connectors.js";
export { instagramLoginConnector } from "./instagram-login/connector.js";
export { linkedinConnector, linkedinCmaConnector } from "./linkedin/connector.js";
export { youtubeConnector } from "./youtube/connector.js";
export { tiktokConnector } from "./tiktok/connector.js";
export { tiktokBusinessConnector } from "./tiktok-business/connector.js";
export * as tiktok from "./tiktok/adapter.js";
export * as tiktokDirect from "./tiktok/direct.js";
export * as tiktokBusinessPublish from "./tiktok-business/publish.js";
export * as youtube from "./youtube/adapter.js";
export * as linkedin from "./linkedin/adapter.js";
export * as xDiscover from "./x/discover.js";
export * as igDiscover from "./meta/discover.js";
export { X_PRICES } from "./x/pricing.js";
export * as brightdata from "./brightdata/index.js";

/**
 * List adapters available to this user. Opt-in integrations appear only when enabled in config.
 * @param {{ integrations?: Record<string, { enabled?: boolean }> }} [config]
 */
export function listProviders(config = {}) {
  const integrations = config.integrations ?? {};
  return ALL.filter((a) => !a.optIn || integrations[a.id]?.enabled === true);
}

/** @param {string} id */
export function getProvider(id) {
  return ALL.find((a) => a.id === id) ?? null;
}

export { probeVideo, parseMp4Meta, isYouTubeShort } from "./lib/video-meta.js";

export { pacificDay, YT_LIMITS, YT_COST, classifyYoutubeError } from "./youtube/client.js";
export { YT_SCOPES, YT_CATEGORIES, youtubeGuide } from "./youtube/guide.js";
