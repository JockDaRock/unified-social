export const errorSchema = {
  type: "object",
  properties: { error: { type: "string" }, message: { type: "string" } },
  additionalProperties: true,
};

/** Read-only routes agents (MCP) may call. */
export const AGENT = { agent: true };

export const idParam = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "integer", minimum: 1 } },
};

export const connectorParam = {
  type: "object",
  required: ["connector"],
  properties: {
    connector: {
      type: "string",
      enum: ["meta", "x", "instagram_login", "linkedin", "linkedin_cma", "youtube", "tiktok", "tiktok_business"],
    },
  },
};

export const accountSchema = {
  type: "object",
  additionalProperties: true,
  properties: {
    id: { type: "integer" },
    platform: { type: "string" },
    externalId: { type: "string" },
    handle: { type: ["string", "null"] },
    displayName: { type: ["string", "null"] },
    status: { type: "string" },
    capabilities: { type: "array", items: { type: "string" } },
    tokenExpiresAt: { type: ["string", "null"] },
    hasRefreshToken: { type: "boolean" },
    lastHealthAt: { type: ["string", "null"] },
    lastError: { type: ["string", "null"] },
  },
};
