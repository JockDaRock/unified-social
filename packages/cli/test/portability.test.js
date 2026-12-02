import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const manifests = [
  path.join(root, "package.json"),
  ...fs
    .readdirSync(path.join(root, "packages"))
    .map((d) => path.join(root, "packages", d, "package.json"))
    .filter((f) => fs.existsSync(f)),
];

// npm runs scripts with cmd.exe on Windows, so scripts must avoid POSIX-only syntax.
const POSIX_ONLY = /(^|\s)(rm|cp|mv|chmod|export|cat|grep|sed)\s|\$\(|\$[A-Z_]+|;\s|\bNODE_ENV=/;

describe("portability", () => {
  it("npm scripts contain no POSIX-only shell syntax", () => {
    for (const file of manifests) {
      const { scripts = {} } = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const [name, cmd] of Object.entries(scripts)) {
        expect(POSIX_ONLY.test(cmd), `${path.relative(root, file)} script "${name}": ${cmd}`).toBe(
          false,
        );
      }
    }
  });
});
