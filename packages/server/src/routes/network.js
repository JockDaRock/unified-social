import { errorSchema, idParam } from "./schemas.js";
import { HttpError } from "../services/http-errors.js";

/** Routes only the PC itself (loopback listener) may call; refused on the LAN listener. */
export const LOCAL_ONLY = { localOnly: true };

const networkSchema = {
  type: "object",
  additionalProperties: true,
  properties: {
    enabled: { type: "boolean" },
    source: { type: "string", enum: ["setting", "flag"] },
    port: { type: "integer" },
    scheme: { type: "string", enum: ["https", "http"] },
    plainHttp: { type: "boolean" },
    status: { type: "string", enum: ["off", "listening", "failed"] },
    error: { type: ["string", "null"] },
    urls: { type: "array", items: { type: "string" } },
    mcpUrls: { type: "array", items: { type: "string" } },
    via: { type: "string", enum: ["local", "lan"] },
  },
};
const deviceSchema = {
  type: "object",
  additionalProperties: true,
  properties: {
    id: { type: "integer" },
    name: { type: "string" },
    createdAt: { type: "string" },
    lastSeenAt: { type: ["string", "null"] },
    lastIp: { type: ["string", "null"] },
    revokedAt: { type: ["string", "null"] },
  },
};

/**
 * Network mode (LAN access): status and settings, the local CA certificate, one-time pairing
 * codes, paired devices and the agent keys for HTTP MCP clients. Owner only; changing settings,
 * creating pairing codes and revoking other devices only from the PC (loopback).
 */
export async function networkRoutes(app, { svc }) {
  const { network } = svc;

  app.get(
    "/network",
    {
      schema: {
        tags: ["network"],
        summary:
          "Network mode status: LAN URLs, HTTP MCP URLs, certificate fingerprints and the firewall note",
        response: { 200: networkSchema },
      },
    },
    async (req) => ({ ...network.status(), via: req.via ?? "local" }),
  );

  app.put(
    "/network",
    {
      config: LOCAL_ONLY,
      schema: {
        tags: ["network"],
        summary:
          "Turn network mode on or off, or change its port / plain-HTTP opt-in (PC only). Starts, restarts or stops the LAN listener.",
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            enabled: { type: "boolean" },
            port: { type: "integer" },
            plainHttp: { type: "boolean" },
          },
        },
        response: { 200: networkSchema, 400: errorSchema },
      },
    },
    async (req) => ({ ...(await network.update(req.body, req.principal)), via: "local" }),
  );

  app.get(
    "/network/internet",
    {
      schema: {
        tags: ["network"],
        summary: "Internet mode settings and status (owner)",
        response: { 200: { type: "object", additionalProperties: true } },
      },
    },
    async () => svc.internet.status(),
  );

  app.put(
    "/network/internet",
    {
      config: LOCAL_ONLY,
      schema: {
        tags: ["network"],
        summary:
          "Turn internet mode on or off (PC only). Requires an https publicUrl and either tlsCertFile + tlsKeyFile (direct HTTPS) or trustedProxies (a reverse proxy / tunnel terminating HTTPS). Only signed-in users and personal tokens are accepted there.",
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            enabled: { type: "boolean" },
            port: { type: "integer" },
            bindHost: { type: "string", maxLength: 64 },
            publicUrl: { type: "string", maxLength: 300 },
            uiUrl: { type: "string", maxLength: 300 },
            trustedProxies: {
              type: "array",
              items: { type: "string", maxLength: 64 },
              maxItems: 20,
            },
            tlsCertFile: { type: ["string", "null"], maxLength: 500 },
            tlsKeyFile: { type: ["string", "null"], maxLength: 500 },
            allowAgentKeys: { type: "boolean" },
          },
        },
        response: { 200: { type: "object", additionalProperties: true }, 400: errorSchema },
      },
    },
    async (req) => {
      svc.internet.update(req.body, req.principal);
      return svc.internet.controller.apply();
    },
  );

  app.get(
    "/network/cert.pem",
    {
      schema: {
        tags: ["network"],
        summary:
          "The local CA certificate (PEM) to trust on other devices. Public: it holds no secret.",
        security: [],
      },
    },
    async (_req, reply) =>
      reply
        .type("application/x-pem-file")
        .header("content-disposition", 'attachment; filename="unified-social-local-ca.pem"')
        .send(network.tls().ca),
  );

  app.post(
    "/network/pairing-codes",
    {
      config: LOCAL_ONLY,
      schema: {
        tags: ["network"],
        summary:
          "Create a one-time pairing code (PC only; valid 10 minutes, one at a time). Type it on the other device.",
      },
    },
    async (req) => network.createPairingCode(req.principal),
  );

  app.post(
    "/pairing/claim",
    {
      schema: {
        tags: ["network"],
        summary:
          "Pair this device with a one-time code from the PC. Returns a device token (shown once). No auth; failed attempts count toward the lockout.",
        security: [],
        body: {
          type: "object",
          required: ["code"],
          additionalProperties: false,
          properties: {
            code: { type: "string", maxLength: 20 },
            name: { type: "string", maxLength: 60 },
          },
        },
        response: { 400: errorSchema, 429: errorSchema },
      },
    },
    async (req) => {
      try {
        return network.claim({
          code: req.body.code,
          name: req.body.name,
          ip: req.ip,
          userAgent: req.headers["user-agent"],
        });
      } catch (err) {
        network.limiter.fail(req.ip);
        throw err;
      }
    },
  );

  app.get(
    "/network/devices",
    {
      schema: {
        tags: ["network"],
        summary: "Paired devices (newest first; revoked ones last)",
        response: { 200: { type: "array", items: deviceSchema } },
      },
    },
    async (req) =>
      network.listDevices().map((d) => ({ ...d, current: req.principal.device?.id === d.id })),
  );

  app.delete(
    "/network/devices/:id",
    {
      schema: {
        tags: ["network"],
        summary:
          "Revoke a paired device; its token stops working at once. From the PC any device; from a paired device only itself.",
        params: idParam,
        response: { 200: deviceSchema, 403: errorSchema, 404: errorSchema },
      },
    },
    async (req) => {
      const self = req.principal.device;
      if (self && self.id !== req.params.id)
        throw new HttpError(
          403,
          "pc_only",
          "Revoke other devices from the PC running Unified Social (Network access).",
        );
      return network.revokeDevice(req.params.id, req.principal);
    },
  );

  app.get(
    "/network/agent-keys",
    {
      schema: {
        tags: ["network"],
        summary:
          "Every workspace's agent key for HTTP MCP clients (owner only). Replace one with POST /v1/workspaces/:id/agent-key/rotate.",
      },
    },
    async () => network.agentKeys(svc.workspaces.list()),
  );
}
