#!/usr/bin/env node
/**
 * On the receiving machine: check a restored data dir against the snapshot's media-manifest.json
 * (every media file's size and SHA-256, plus vault.key and config.json). Read-only.
 *
 *   node scripts/check-transfer.js <dataDir> <media-manifest.json>
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const [dir, manifestFile] = process.argv.slice(2);
if (!dir || !manifestFile) {
  console.error("Usage: node scripts/check-transfer.js <dataDir> <media-manifest.json>");
  process.exit(2);
}
const m = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const walk = (d) =>
  fs
    .readdirSync(d, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const base = path.join(dir, "media");
const here = walk(base)
  .map((f) => ({
    rel: path.relative(base, f).split(path.sep).join("/"),
    size: fs.statSync(f).size,
    sha: sha(f),
  }))
  .sort((a, b) => a.rel.localeCompare(b.rel));
const checks = {
  media: JSON.stringify(here) === JSON.stringify(m.media),
  vaultKey: sha(path.join(dir, "vault.key")) === m.keySha,
  config: sha(path.join(dir, "config.json")) === m.configSha,
};
console.log(
  `media files ${here.length} (manifest ${m.media.length}), bytes ${here.reduce((n, x) => n + x.size, 0)}; media identical: ${checks.media}; vault.key: ${checks.vaultKey}; config.json: ${checks.config}`,
);
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
