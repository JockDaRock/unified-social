#!/usr/bin/env node
/**
 * Consistent, read-only snapshot of a Unified Social data dir for moving it to another machine.
 *
 *   node scripts/snapshot-for-transfer.js <outDir> [--data-dir DIR]
 *
 * - The database is copied with SQLite's online backup API through a READ-ONLY connection, so it
 *   is safe while the app runs (never copy a live .db / -wal file by hand).
 * - config.json, vault.key (the key that decrypts stored platform tokens) and media/ are copied.
 * - media-manifest.json lists every media file with size and SHA-256 (plus the key, config and
 *   database hashes); verify-snapshot.txt is `verify-data` run on the snapshot.
 * Nothing in the data dir is written.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { resolveDataDir, verifyData, formatVerify } from "@unified-social/core";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const Database = createRequire(path.join(root, "packages/core/package.json"))("better-sqlite3");

const args = process.argv.slice(2);
const outDir = args.find((a) => !a.startsWith("--"));
const di = args.indexOf("--data-dir");
if (!outDir) {
  console.error("Usage: node scripts/snapshot-for-transfer.js <outDir> [--data-dir DIR]");
  process.exit(2);
}
const src = resolveDataDir(di >= 0 ? { dataDir: args[di + 1] } : {});
const out = path.resolve(outDir);
if (fs.existsSync(out) && fs.readdirSync(out).length) {
  console.error(`${out} is not empty`);
  process.exit(2);
}
fs.mkdirSync(out, { recursive: true });

const live = new Database(path.join(src, "unified-social.db"), {
  readonly: true,
  fileMustExist: true,
});
await live.backup(path.join(out, "unified-social.db"));
live.close();
for (const f of ["config.json", "vault.key"]) fs.copyFileSync(path.join(src, f), path.join(out, f));
if (fs.existsSync(path.join(src, "media")))
  fs.cpSync(path.join(src, "media"), path.join(out, "media"), { recursive: true });
else fs.mkdirSync(path.join(out, "media"));

const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const walk = (d) =>
  fs
    .readdirSync(d, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const list = (base) =>
  walk(base)
    .map((f) => ({
      rel: path.relative(base, f).split(path.sep).join("/"),
      size: fs.statSync(f).size,
      sha: sha(f),
    }))
    .sort((a, b) => a.rel.localeCompare(b.rel));
const media = list(path.join(out, "media"));
const liveMedia = fs.existsSync(path.join(src, "media")) ? list(path.join(src, "media")) : [];
const manifest = {
  stamp: new Date().toISOString(),
  mediaMatchesLive: JSON.stringify(media) === JSON.stringify(liveMedia),
  media,
  keySha: sha(path.join(out, "vault.key")),
  configSha: sha(path.join(out, "config.json")),
  dbSha: sha(path.join(out, "unified-social.db")),
};
fs.writeFileSync(path.join(out, "media-manifest.json"), JSON.stringify(manifest, null, 1));
const db = new Database(path.join(out, "unified-social.db"), { readonly: true });
const report = formatVerify(verifyData(db));
db.close();
fs.writeFileSync(path.join(out, "verify-snapshot.txt"), report);
console.log(`Snapshot: ${out}`);
console.log(report);
console.log(
  `media: ${media.length} files, ${media.reduce((n, m) => n + m.size, 0)} bytes, identical to live: ${manifest.mediaMatchesLive}`,
);
