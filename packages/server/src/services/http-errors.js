/** Map service/provider errors onto HTTP replies. */
export class HttpError extends Error {
  constructor(statusCode, error, message, extra = {}) {
    super(message);
    this.statusCode = statusCode;
    this.error = error;
    Object.assign(this, extra);
  }
}

export const badRequest = (msg, extra) => new HttpError(400, "bad_request", msg, extra);
export const notFound = (msg = "Not found") => new HttpError(404, "not_found", msg);
export const conflict = (msg, extra) => new HttpError(409, "conflict", msg, extra);

const KIND_STATUS = {
  auth: 401,
  permission: 403,
  rate_limit: 429,
  quota: 429,
  spend_cap: 402,
  invalid: 400,
  not_found: 404,
  network: 502,
  server: 502,
  not_implemented: 501,
};

/** Fastify error handler: keeps provider details but never echoes tokens. */
export function errorHandler(err, _req, reply) {
  if (err instanceof HttpError) {
    const { statusCode, error, message, ...rest } = err;
    delete rest.stack;
    return reply.code(statusCode).send({ error, message, ...rest });
  }
  if (err?.name === "ProviderError") {
    const status = KIND_STATUS[err.kind] ?? 502;
    if (err.retryAfterSec) reply.header("retry-after", String(err.retryAfterSec));
    return reply.code(status).send({
      error: `provider_${err.kind}`,
      message: err.message,
      provider: err.provider,
      providerStatus: err.status,
      code: err.code,
      retryAfterSec: err.retryAfterSec,
    });
  }
  if (err?.code === "NOT_IMPLEMENTED") {
    return reply.code(501).send({ error: "not_implemented", message: err.message });
  }
  if (err?.validation) {
    return reply.code(400).send({ error: "bad_request", message: err.message });
  }
  if (err?.statusCode && err.statusCode < 500) {
    return reply.code(err.statusCode).send({ error: "bad_request", message: err.message });
  }
  reply.log?.error?.(err);
  return reply.code(500).send({ error: "internal", message: err?.message ?? "Internal error" });
}
