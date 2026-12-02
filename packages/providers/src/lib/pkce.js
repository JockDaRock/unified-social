import crypto from "node:crypto";

/** RFC 7636 PKCE pair using the S256 method. */
export function createPkcePair() {
  const verifier = crypto.randomBytes(48).toString("base64url"); // 64 chars, within 43–128
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge, method: "S256" };
}

export function randomState() {
  return crypto.randomBytes(24).toString("base64url");
}
