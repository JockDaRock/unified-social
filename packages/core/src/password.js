import crypto from "node:crypto";

// scrypt (node:crypto), N=2^15, r=8, p=1: ~32 MiB and ~50-100 ms per hash on a desktop CPU.
const N = 2 ** 15;
const R = 8;
const P = 1;
const KEYLEN = 32;
const MAXMEM = 128 * N * R * 2;

const scrypt = (pw, salt, n, r, p) =>
  new Promise((resolve, reject) =>
    crypto.scrypt(pw, salt, KEYLEN, { N: n, r, p, maxmem: MAXMEM * 2 }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );

export const MIN_PASSWORD = 10;

/** Reason a password is too weak, or null. */
export function passwordProblem(pw) {
  if (typeof pw !== "string" || pw.length < MIN_PASSWORD)
    return `Use at least ${MIN_PASSWORD} characters.`;
  if (pw.length > 256) return "Use at most 256 characters.";
  if (/^(.)\1+$/.test(pw)) return "Don't repeat one character.";
  return null;
}

/** "scrypt$N$r$p$salt$hash" (base64url). */
export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw.normalize("NFKC"), salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export async function verifyPassword(pw, stored) {
  if (typeof pw !== "string" || typeof stored !== "string") return false;
  const [kind, n, r, p, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !hash) return false;
  const want = Buffer.from(hash, "base64url");
  const got = await scrypt(pw.normalize("NFKC"), Buffer.from(salt, "base64url"), +n, +r, +p);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** Random secret for sessions, tokens and invite codes. */
export const randomSecret = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");
/** Only SHA-256 hashes of sessions, tokens and codes are stored. */
export const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
