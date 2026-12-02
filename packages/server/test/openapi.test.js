import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { generateOpenApi } from "../../../scripts/openapi.js";

const committed = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../docs/openapi.json",
);

// Building the whole server to generate the spec took 7.2 s on Windows under full-suite load,
// past Vitest's 5 s default, so this test gets its own longer timeout.
const OPENAPI_TIMEOUT_MS = 30_000;

describe("OpenAPI spec", () => {
  it(
    "docs/openapi.json is up to date with the route schemas (run `npm run openapi`)",
    {
      timeout: OPENAPI_TIMEOUT_MS,
    },
    async () => {
      const doc = await generateOpenApi();
      const saved = JSON.parse(fs.readFileSync(committed, "utf8"));
      expect(saved).toEqual(JSON.parse(JSON.stringify(doc)));
      for (const p of [
        "/v1/setup/status",
        "/v1/developer-apps/{connector}",
        "/v1/oauth/{connector}/start",
        "/v1/posts/{id}/approve",
        "/v1/inbox",
        "/v1/inbox/counts",
        "/v1/inbox/{id}/thread",
        "/v1/usage",
        "/v1/settings/ai",
        "/v1/ai/test",
      ]) {
        expect(Object.keys(doc.paths)).toContain(p);
      }
    },
  );
});
