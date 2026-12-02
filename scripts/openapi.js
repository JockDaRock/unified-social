// Regenerate docs/openapi.json from the route schemas (cross-platform; no shell features).
// Usage: npm run openapi
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openContext } from "@unified-social/core";
import { buildServer } from "@unified-social/server";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function generateOpenApi() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "us-openapi-"));
  const ctx = openContext({ dataDir });
  const app = await buildServer({ ctx, port: 4777 });
  await app.ready();
  const doc = app.swagger();
  await app.close();
  ctx.db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  return doc;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const doc = await generateOpenApi();
  const out = path.join(root, "docs", "openapi.json");
  fs.writeFileSync(out, JSON.stringify(doc, null, 2) + "\n");
  console.log(`Wrote ${path.relative(root, out)} (${Object.keys(doc.paths).length} paths)`);
}
