import fs from "node:fs";
import { AGENT, errorSchema } from "./schemas.js";
import { MAX_BASE64_BYTES, DEFAULT_MAX_VIDEO_BYTES, isUploadId } from "../services/media.js";
import { badRequest } from "../services/http-errors.js";

const mediaItem = {
  type: "object",
  additionalProperties: true,
  properties: {
    mediaId: { type: "string" },
    type: { type: "string", enum: ["image", "video"] },
    mimeType: { type: "string" },
    name: { type: "string" },
    size: { type: "integer" },
    width: { type: ["integer", "null"] },
    height: { type: ["integer", "null"] },
    durationMs: { type: ["integer", "null"] },
    source: { type: "string" },
    createdAt: { type: "string" },
    missing: { type: "boolean" },
  },
};
const mediaIdParam = {
  type: "object",
  required: ["mediaId"],
  properties: { mediaId: { type: "string", pattern: "^med_[a-f0-9]{24}$" } },
};
const uploadIdParam = {
  type: "object",
  required: ["uploadId"],
  properties: { uploadId: { type: "string", pattern: "^upl_[a-f0-9]{24}$" } },
};
const RAW_TYPES = /^(image\/|video\/|application\/octet-stream)/;

function asStream(body) {
  if (!body) return null;
  if (typeof body.pipe === "function" || typeof body[Symbol.asyncIterator] === "function")
    return body;
  return null;
}

/**
 * Media store routes. Uploads work from any authenticated caller: the PC's UI, paired LAN
 * devices, and agents (MCP upload_media). Posts then reference `{ type, mediaId }`.
 */
export async function mediaRoutes(app, { svc }) {
  const { media } = svc;
  const cap = () => media.maxVideoBytes ?? DEFAULT_MAX_VIDEO_BYTES;

  app.get(
    "/media",
    {
      config: AGENT,
      schema: {
        tags: ["media"],
        summary: "Media uploaded to this workspace (newest first, up to 200)",
        response: { 200: { type: "array", items: mediaItem } },
      },
    },
    async (req) => media.list(req.workspace.id),
  );

  app.get(
    "/media/limits",
    {
      config: AGENT,
      schema: {
        tags: ["media"],
        summary: "Upload size limits for this installation",
        response: {
          200: {
            type: "object",
            additionalProperties: true,
            properties: {
              maxImageBytes: { type: "integer" },
              maxVideoBytes: { type: "integer" },
              maxBase64Bytes: { type: "integer" },
              chunkBytes: { type: "integer" },
            },
          },
        },
      },
    },
    async () => media.limits(),
  );

  app.get(
    "/media/public-links",
    {
      config: AGENT,
      schema: {
        tags: ["media"],
        summary: "Public media links status (how Instagram gets uploaded images and videos)",
        description:
          "Instagram downloads media from a public URL. When this installation is publicly hosted (internet mode with an https publicUrl), uploaded media is shared with Instagram through short-lived signed links at <publicUrl>/m/..., minted only at publish time and revoked once Instagram has the file. available=false means Instagram posts with uploaded media will fail until internet mode is on (`reason` says why); posts whose Instagram media are public https URLs you host yourself (JPEG for images) work either way.",
        response: {
          200: {
            type: "object",
            additionalProperties: true,
            properties: {
              available: { type: "boolean" },
              reason: { type: ["string", "null"] },
              baseUrl: { type: ["string", "null"] },
              listener: { type: "string" },
              activeLinks: { type: "integer" },
              ttlMinutes: { type: "integer" },
              graceMinutes: { type: "integer" },
              instagramVideo: { type: "string" },
            },
          },
        },
      },
    },
    async () => {
      const s = svc.publicMedia.status();
      delete s.rateLimitPerMinute;
      return s;
    },
  );

  app.post(
    "/media",
    {
      config: AGENT,
      bodyLimit: Math.ceil(MAX_BASE64_BYTES * 1.4) + 64 * 1024,
      schema: {
        tags: ["media"],
        summary: "Upload media as base64, or have the PC download a public https URL",
        description: `Body: { dataBase64, mimeType, name? } (decoded size up to ${MAX_BASE64_BYTES / 1024 / 1024} MB) or { url, name? } (public https only; the PC downloads and stores it). Returns { mediaId, ... }; use it in a post as { "type": "image", "mediaId": "med_..." }. Large files: POST /v1/media/upload (raw stream) or the chunked session at POST /v1/media/uploads.`,
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            dataBase64: { type: "string" },
            mimeType: { type: "string", maxLength: 100 },
            url: { type: "string", maxLength: 2000 },
            name: { type: "string", maxLength: 200 },
          },
        },
        response: { 200: mediaItem, 400: errorSchema, 413: errorSchema },
      },
    },
    async (req) => {
      const { dataBase64, url, mimeType, name } = req.body ?? {};
      if (Boolean(dataBase64) === Boolean(url))
        throw badRequest("Send either dataBase64 (with mimeType) or url.");
      return url
        ? media.fromUrl({ url, name }, req.principal, req.workspace.id)
        : media.fromBase64({ dataBase64, mimeType, name }, req.principal, req.workspace.id);
    },
  );

  app.post(
    "/media/uploads",
    {
      config: AGENT,
      schema: {
        tags: ["media"],
        summary: "Start a chunked upload for a large file",
        description:
          "Returns an uploadId. Send chunks with PUT /v1/media/uploads/:uploadId (raw bytes and ?offset=, or JSON { offset, dataBase64 }), then POST .../complete.",
        body: {
          type: "object",
          additionalProperties: false,
          properties: {
            name: { type: "string", maxLength: 200 },
            mimeType: { type: "string", maxLength: 100 },
            size: { type: "integer" },
          },
        },
        response: {
          200: {
            type: "object",
            additionalProperties: true,
            properties: {
              uploadId: { type: "string" },
              chunkBytes: { type: "integer" },
              received: { type: "integer" },
              maxVideoBytes: { type: "integer" },
            },
          },
          400: errorSchema,
          413: errorSchema,
        },
      },
    },
    async (req) => media.startUpload(req.body ?? {}, req.principal, req.workspace.id),
  );

  // Raw stream upload (web UI file picker / drag-and-drop) and raw chunk append.
  await app.register(async (raw) => {
    // Remove the buffered parser by overriding: pass the payload stream through.
    raw.addContentTypeParser(RAW_TYPES, function (_req, payload, done) {
      done(null, payload);
    });
    raw.post(
      "/media/upload",
      {
        config: AGENT,
        bodyLimit: cap() + 1024,
        schema: {
          tags: ["media"],
          summary: "Upload a file (raw bytes streamed to disk; Content-Type image/* or video/*)",
          description:
            "Images up to 20 MB (JPEG, PNG, GIF, WebP), videos up to the configured cap (default 4 GB; MP4, MOV). `?name=` sets the file name.",
          querystring: {
            type: "object",
            properties: { name: { type: "string", maxLength: 200 } },
          },
          response: { 200: mediaItem, 400: errorSchema, 413: errorSchema },
        },
      },
      async (req) => {
        const type = req.headers["content-type"];
        const name = req.query.name;
        if (Buffer.isBuffer(req.body)) {
          return media.save(
            { data: req.body, mimeType: type, name },
            req.principal,
            req.workspace.id,
          );
        }
        const stream = asStream(req.body);
        if (!stream)
          throw badRequest(
            "Send the file as the request body with Content-Type image/* or video/*.",
          );
        const declared = Number(req.headers["content-length"] ?? 0) || undefined;
        return media.saveFromStream(
          { stream, mimeType: type, name, declaredSize: declared },
          req.principal,
          req.workspace.id,
        );
      },
    );

    raw.put(
      "/media/uploads/:uploadId",
      {
        config: AGENT,
        bodyLimit: cap() + 1024,
        schema: {
          tags: ["media"],
          summary: "Append a chunk to a chunked upload (raw body or JSON { offset, dataBase64 })",
          params: uploadIdParam,
          querystring: {
            type: "object",
            properties: { offset: { type: "integer" } },
          },
          response: {
            200: {
              type: "object",
              additionalProperties: true,
              properties: {
                uploadId: { type: "string" },
                received: { type: "integer" },
                declaredSize: { type: ["integer", "null"] },
                complete: { type: "boolean" },
              },
            },
            400: errorSchema,
            404: errorSchema,
            413: errorSchema,
          },
        },
      },
      async (req) => {
        if (!isUploadId(req.params.uploadId)) throw badRequest("Invalid uploadId.");
        const offset = req.query.offset != null ? Number(req.query.offset) : undefined;
        if (
          req.body &&
          typeof req.body === "object" &&
          !Buffer.isBuffer(req.body) &&
          !asStream(req.body)
        ) {
          const { offset: off, dataBase64 } = req.body;
          const b64 = String(dataBase64 ?? "")
            .replace(/^data:[^;,]+;base64,/, "")
            .replace(/\s+/g, "");
          if (!b64) throw badRequest("dataBase64 is required.");
          const data = Buffer.from(b64, "base64");
          return media.appendUpload(
            req.params.uploadId,
            { offset: off ?? offset, data },
            req.principal,
            req.workspace.id,
          );
        }
        if (Buffer.isBuffer(req.body)) {
          return media.appendUpload(
            req.params.uploadId,
            { offset, data: req.body },
            req.principal,
            req.workspace.id,
          );
        }
        const stream = asStream(req.body);
        if (!stream)
          throw badRequest("Send the chunk as raw bytes or JSON { offset, dataBase64 }.");
        return media.appendUploadStream(
          req.params.uploadId,
          { offset, stream },
          req.principal,
          req.workspace.id,
        );
      },
    );
  });

  app.post(
    "/media/uploads/:uploadId/complete",
    {
      config: AGENT,
      schema: {
        tags: ["media"],
        summary: "Finish a chunked upload and store the file",
        params: uploadIdParam,
        response: { 200: mediaItem, 400: errorSchema, 404: errorSchema },
      },
    },
    async (req) => media.completeUpload(req.params.uploadId, req.principal, req.workspace.id),
  );

  app.get(
    "/media/:mediaId",
    {
      config: AGENT,
      schema: {
        tags: ["media"],
        summary: "Metadata of one upload",
        params: mediaIdParam,
        response: { 200: mediaItem, 404: errorSchema },
      },
    },
    async (req) => media.get(req.params.mediaId, req.workspace.id),
  );

  app.get(
    "/media/:mediaId/content",
    {
      config: AGENT,
      schema: {
        tags: ["media"],
        summary: "The file itself (for thumbnails and previews)",
        params: mediaIdParam,
      },
    },
    async (req, reply) => {
      const info = media.get(req.params.mediaId, req.workspace.id);
      const file = media.pathOf(info.mediaId);
      if (!file) return reply.code(404).send({ error: "not_found", message: "File is missing" });
      return reply
        .header("content-type", info.mimeType)
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "default-src 'none'; sandbox")
        .header("cache-control", "private, max-age=86400")
        .header("content-length", info.size)
        .send(fs.createReadStream(file));
    },
  );
}
