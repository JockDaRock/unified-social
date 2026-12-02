/**
 * Tiny argv parser: `start --port 4800 --no-open --data-dir ./x`.
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const [command = "start", ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    if (key.startsWith("no-")) {
      flags[key.slice(3)] = false;
    } else if (rest[i + 1] && !rest[i + 1].startsWith("--")) {
      flags[key] = rest[++i];
    } else {
      flags[key] = true;
    }
  }
  return { command, flags };
}
