import os from "node:os";
import path from "node:path";

/**
 * Resolve the per-user data directory.
 * Order: explicit argument, UNIFIED_SOCIAL_HOME, then the OS convention.
 * @param {{ dataDir?: string, env?: NodeJS.ProcessEnv, platform?: string, home?: string }} [opts]
 * @returns {string}
 */
export function resolveDataDir(opts = {}) {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const home = opts.home ?? os.homedir();
  if (opts.dataDir) return path.resolve(opts.dataDir);
  if (env.UNIFIED_SOCIAL_HOME) return path.resolve(env.UNIFIED_SOCIAL_HOME);
  // Use the target platform's path flavour so results are correct (and testable) on any host OS.
  const p = platform === "win32" ? path.win32 : path.posix;
  if (platform === "darwin")
    return p.join(home, "Library", "Application Support", "unified-social");
  if (platform === "win32") {
    const appData = env.APPDATA ?? p.join(home, "AppData", "Roaming");
    return p.join(appData, "unified-social");
  }
  const xdg = env.XDG_DATA_HOME ?? p.join(home, ".local", "share");
  return p.join(xdg, "unified-social");
}
