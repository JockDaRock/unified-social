/**
 * Provider adapter contract (per account platform). OAuth lives in connectors (./connectors.js);
 * adapters act for one connected account, given an account context `ac`
 * ({ app, account, tokens, http, saveTokens }) built by the server.
 *
 * @typedef {Object} ProviderAdapter
 * @property {string} id                 e.g. "x", "facebook"
 * @property {string} name               display name
 * @property {boolean} optIn             true for integrations that are off by default (reddit, brightdata)
 * @property {boolean} [implemented]     false for scaffold stubs
 * @property {string[]} capabilities     e.g. ["publish","comments","analytics"]
 * @property {(ctx: object) => string[]} effectiveCapabilities  capabilities given the user's developer-app tier
 * @property {(variant: object) => string[]} validate             validation errors for a post variant
 * @property {(variant: object, at: any, now?: Date) => boolean} canNativeSchedule
 * @property {(ac: object, variant: object, opts?: object) => Promise<{externalId: string, url?: string, scheduledRemote?: boolean}>} publish
 * @property {(ac: object, opts?: object) => Promise<{items: object[], syncState?: object}>} fetchInbox
 * @property {(ac: object, item: object, text: string) => Promise<{externalId: string}>} reply
 * @property {(ac: object, opts: {since: any, until: any}) => Promise<{snapshots: object[]}>} fetchMetrics
 * @property {(ac: object, opts?: object) => Promise<object[]>} listOwnPosts
 */

export class NotImplementedError extends Error {
  constructor(provider, method) {
    super(`${provider}.${method} is not implemented yet (scaffold stub)`);
    this.name = "NotImplementedError";
    this.code = "NOT_IMPLEMENTED";
  }
}

/**
 * Build a stub adapter that satisfies the contract.
 * @param {{ id: string, name: string, capabilities: string[], optIn?: boolean, effectiveCapabilities?: (ctx: object) => string[], notes?: string }} spec
 * @returns {ProviderAdapter}
 */
export function defineStubAdapter(spec) {
  const stub = (method) => async () => {
    throw new NotImplementedError(spec.id, method);
  };
  return {
    id: spec.id,
    name: spec.name,
    optIn: spec.optIn ?? false,
    capabilities: spec.capabilities,
    notes: spec.notes ?? "",
    effectiveCapabilities: spec.effectiveCapabilities ?? (() => spec.capabilities),
    implemented: false,
    validate: () => [],
    canNativeSchedule: () => false,
    publish: stub("publish"),
    fetchInbox: stub("fetchInbox"),
    reply: stub("reply"),
    fetchMetrics: stub("fetchMetrics"),
    listOwnPosts: stub("listOwnPosts"),
  };
}

export const ADAPTER_METHODS = [
  "validate",
  "canNativeSchedule",
  "publish",
  "fetchInbox",
  "reply",
  "fetchMetrics",
  "listOwnPosts",
];
