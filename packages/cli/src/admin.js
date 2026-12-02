import fs from "node:fs";
import {
  audit,
  backupBeforeMigrate,
  backupDatabase,
  dbFile,
  formatVerify,
  openContext,
  resolveDataDir,
  verifyDataFile,
} from "@unified-social/core";
import { createUsersService } from "@unified-social/server";

/** Read a line from stdin; hidden (no echo) on a terminal. */
export function readSecret(prompt, { input = process.stdin, output = process.stdout } = {}) {
  return new Promise((resolve, reject) => {
    if (!input.isTTY) {
      let buf = "";
      input.setEncoding("utf8");
      const onData = (d) => {
        buf += d;
        const i = buf.indexOf("\n");
        if (i >= 0) {
          input.off("data", onData);
          input.pause();
          resolve(buf.slice(0, i).replace(/\r$/, ""));
        }
      };
      input.on("data", onData);
      input.on("end", () => resolve(buf.replace(/\r?\n$/, "")));
      input.on("error", reject);
      return;
    }
    output.write(prompt);
    input.setRawMode(true);
    input.resume();
    input.setEncoding("utf8");
    let pw = "";
    const onData = (ch) => {
      if (ch === "\u0003") {
        input.setRawMode(false);
        reject(new Error("Cancelled"));
      } else if (ch === "\r" || ch === "\n") {
        input.setRawMode(false);
        input.pause();
        input.off("data", onData);
        output.write("\n");
        resolve(pw);
      } else if (ch === "\u007f" || ch === "\b") pw = pw.slice(0, -1);
      else pw += ch;
    };
    input.on("data", onData);
  });
}

/** `unified-social verify-data`: counts + checksums, read-only. */
export function verifyDataCommand(flags, log = console.log) {
  const file = dbFile(resolveDataDir({ dataDir: flags["data-dir"] }));
  if (!fs.existsSync(file)) throw new Error(`No database at ${file}`);
  const rows = verifyDataFile(file);
  log(`Database: ${file}`);
  log(`Checked:  ${new Date().toISOString()}`);
  log(formatVerify(rows));
  if (flags.json) log(JSON.stringify(rows));
  return rows;
}

/** `unified-social backup`: consistent copy next to the database. */
export async function backupCommand(flags, log = console.log) {
  const file = dbFile(resolveDataDir({ dataDir: flags["data-dir"] }));
  const dest = await backupDatabase(file, { reason: "manual" });
  log(`Backed up ${file}\n       to ${dest}`);
  return dest;
}

/**
 * `unified-social owner-login [--username NAME] [--password-stdin] [--unlock-only]`: local
 * recovery on the PC. Creates the owner's sign-in (or resets its password), clears any lockout.
 * Needs access to the data dir, so it only works on the PC itself.
 */
export async function ownerLoginCommand(
  flags,
  { log = console.log, readPassword = readSecret } = {},
) {
  const dataDir = resolveDataDir({ dataDir: flags["data-dir"] });
  await backupBeforeMigrate(dbFile(dataDir), { log });
  const ctx = openContext({ dataDir });
  try {
    const users = createUsersService({
      db: ctx.db,
      config: ctx.config,
      auditFn: (e) => audit(ctx.db, e),
    });
    let password = null;
    if (!flags["unlock-only"]) {
      password = await readPassword("New owner password (at least 10 characters): ");
      if (!flags["password-stdin"]) {
        const again = await readPassword("Repeat it: ");
        if (again !== password) throw new Error("The passwords don't match. Nothing changed.");
      }
    }
    const u = await users.recoverOwner({
      username: typeof flags.username === "string" ? flags.username : undefined,
      password,
    });
    log(
      `Owner sign-in ${password ? "set" : "unlocked"}: username "${u.username}". Existing access (this PC's token link, paired devices, agent keys) is unchanged.`,
    );
    return u;
  } finally {
    ctx.db.close();
  }
}
