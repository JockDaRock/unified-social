import fs from "node:fs";
import crypto from "node:crypto";
import { writePrivateFile } from "./fsutil.js";

/**
 * Minimal secrets vault: AES-256-GCM, ciphertext stored in the `secrets` table.
 *
 * SCAFFOLD NOTE: the master key is kept in a 0600 file in the data dir. Phase 1 moves it into the
 * OS keychain (library still to be chosen) with a passphrase fallback.
 *
 * @param {import("better-sqlite3").Database} db
 * @param {string} keyFile
 */
export function createVault(db, keyFile) {
  let key;
  if (fs.existsSync(keyFile)) {
    key = Buffer.from(fs.readFileSync(keyFile, "utf8").trim(), "base64");
  } else {
    key = crypto.randomBytes(32);
    writePrivateFile(keyFile, key.toString("base64"));
  }
  if (key.length !== 32) throw new Error("Vault key must be 32 bytes");

  return {
    /** @param {string} plaintext @param {string} [id] @returns {string} secret id */
    put(plaintext, id = crypto.randomUUID()) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      db.prepare(
        "INSERT INTO secrets (id, ciphertext, iv, tag) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT(id) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, tag = excluded.tag",
      ).run(id, ciphertext, iv, tag);
      return id;
    },
    /** @param {string} id @returns {string|null} */
    get(id) {
      const row = db.prepare("SELECT ciphertext, iv, tag FROM secrets WHERE id = ?").get(id);
      if (!row) return null;
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, row.iv);
      decipher.setAuthTag(row.tag);
      return Buffer.concat([decipher.update(row.ciphertext), decipher.final()]).toString("utf8");
    },
    /** @param {string} id */
    delete(id) {
      db.prepare("DELETE FROM secrets WHERE id = ?").run(id);
    },
  };
}
