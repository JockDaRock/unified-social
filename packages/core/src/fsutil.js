import fs from "node:fs";

const IS_WINDOWS = process.platform === "win32";

/**
 * Write a file that should only be readable by the current user.
 * POSIX: mode 0600 (and chmod in case the file already existed with wider permissions).
 * Windows: POSIX modes are not applied; files in %APPDATA% are already per-user via ACLs,
 * so the chmod call is skipped.
 * @param {string} file
 * @param {string|Buffer} data
 */
export function writePrivateFile(file, data) {
  fs.writeFileSync(file, data, IS_WINDOWS ? undefined : { mode: 0o600 });
  if (!IS_WINDOWS) {
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      // Best effort (e.g. filesystems without POSIX permissions).
    }
  }
}

/** Create a directory that should only be accessible by the current user. */
export function mkdirPrivate(dir) {
  fs.mkdirSync(dir, IS_WINDOWS ? { recursive: true } : { recursive: true, mode: 0o700 });
}
