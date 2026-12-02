import path from "node:path";
import { resolveDataDir } from "./paths.js";
import { loadConfig, saveConfig, defaultConfig, DEFAULT_PORT } from "./config.js";
import { openDb, migrate } from "./db.js";
import { createVault } from "./vault.js";
import { audit, auditContext } from "./audit.js";
import {
  backupDatabase,
  backupBeforeMigrate,
  verifyData,
  verifyDataFile,
  formatVerify,
} from "./backup.js";
import { pendingMigrations } from "./db.js";
import * as permissions from "./permissions.js";
import * as password from "./password.js";
import { writePrivateFile, mkdirPrivate } from "./fsutil.js";

export { resolveDataDir, loadConfig, saveConfig, defaultConfig, DEFAULT_PORT };
export { openDb, migrate, createVault, audit, writePrivateFile, mkdirPrivate };
export {
  auditContext,
  backupDatabase,
  backupBeforeMigrate,
  verifyData,
  verifyDataFile,
  formatVerify,
};
export { pendingMigrations, permissions, password };
/** The SQLite driver (for tools and tests that open a database without migrating it). */
export { default as Database } from "better-sqlite3";

/** Path of the SQLite database in a data dir. */
export const dbFile = (dataDir) => path.join(dataDir, "unified-social.db");

/**
 * Open everything the service needs from one data dir.
 * @param {{ dataDir?: string }} [opts]
 */
export function openContext(opts = {}) {
  const dataDir = resolveDataDir(opts);
  const config = loadConfig(dataDir);
  const db = openDb(path.join(dataDir, "unified-social.db"));
  const vault = createVault(db, path.join(dataDir, "vault.key"));
  return { dataDir, config, db, vault };
}
