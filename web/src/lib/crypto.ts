/**
 * Server-side cryptographic utilities for Summa Ledger Wave 11D.
 *
 * NOTE: These helpers run in the Node.js runtime (Vercel serverless functions).
 * They use the Node.js `crypto` module, NOT the Web Crypto API.
 *
 * The client-side viewer (app/s/[id]/page.tsx) uses the Web Crypto API
 * (window.crypto.subtle) for decryption — that code lives in the browser.
 *
 * What the server does:
 *   - Hashes revoke tokens (SHA-256) before storing in the database.
 *     The raw token is never persisted.
 *   - Does NOT encrypt or decrypt snapshot data. That is the client's job.
 */

import { createHash, timingSafeEqual } from "crypto";

// ---------------------------------------------------------------------------
// Revoke token
// ---------------------------------------------------------------------------

/**
 * Compute the SHA-256 hex digest of a revoke token.
 *
 * POST /api/shares makes the raw token and returns it to the iOS app once. The
 * app sends it back to add receipt photos and to revoke. We store only the
 * hash, never the raw token.
 *
 * @param rawToken - The random token returned when the share was created.
 * @returns Hex-encoded SHA-256 digest.
 */
export function hashRevokeToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

/**
 * Constant-time comparison of a submitted revoke token against the stored hash.
 *
 * Timing-safe to prevent hash-length oracle attacks.
 *
 * @param rawToken - The token from the Authorization header.
 * @param storedHash - The SHA-256 hex digest stored in the database.
 * @returns True if the token matches the stored hash.
 */
export function verifyRevokeToken(
  rawToken: string,
  storedHash: string
): boolean {
  const submittedHash = hashRevokeToken(rawToken);
  // Both digests are 64 hex chars (256 bits) — same byte length, safe to compare.
  return timingSafeEqual(
    Buffer.from(submittedHash, "hex"),
    Buffer.from(storedHash, "hex")
  );
}

// ---------------------------------------------------------------------------
// Expiry helpers
// ---------------------------------------------------------------------------

type ExpiresIn = "48h" | "7d" | "30d";

const EXPIRY_MS: Record<ExpiresIn, number> = {
  "48h": 48 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};

/**
 * Compute an absolute expiry Date from a relative duration string.
 *
 * @param expiresIn - One of "48h", "7d", or "30d".
 * @returns A Date object set to `now + duration`.
 */
export function computeExpiresAt(expiresIn: ExpiresIn): Date {
  return new Date(Date.now() + EXPIRY_MS[expiresIn]);
}

// ---------------------------------------------------------------------------
// Share ID generation
// ---------------------------------------------------------------------------

/**
 * Generates a cryptographically random share ID.
 *
 * We use nanoid from the application layer (app/api/shares/route.ts) rather
 * than here because nanoid is an ESM-only package that integrates better with
 * the route module bundler. This utility exists to document the expected
 * entropy and format.
 *
 * Expected: 12 character base62 string (~71 bits of entropy).
 */
export const SHARE_ID_ALPHABET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export const SHARE_ID_LENGTH = 12;
