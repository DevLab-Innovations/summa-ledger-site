/**
 * Unit tests for the share link crypto helpers. The route handlers are tested
 * in routes.test.ts.
 *
 * Coverage target: 90%+ of src/lib/crypto.ts
 */

import {
  hashRevokeToken,
  verifyRevokeToken,
  computeExpiresAt,
  SHARE_ID_ALPHABET,
  SHARE_ID_LENGTH,
} from "../../src/lib/crypto";

// ---------------------------------------------------------------------------
// hashRevokeToken
// ---------------------------------------------------------------------------

describe("hashRevokeToken", () => {
  it("returns a 64-character hex string (SHA-256)", () => {
    const hash = hashRevokeToken("test-token-abc123");
    expect(hash).toHaveLength(64);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is deterministic — same input produces same output", () => {
    const token = "stable-token-value";
    expect(hashRevokeToken(token)).toBe(hashRevokeToken(token));
  });

  it("produces different hashes for different tokens", () => {
    expect(hashRevokeToken("token-a")).not.toBe(hashRevokeToken("token-b"));
  });

  it("handles empty string input without throwing", () => {
    expect(() => hashRevokeToken("")).not.toThrow();
    expect(hashRevokeToken("")).toHaveLength(64);
  });

  it("handles unicode input", () => {
    const hash = hashRevokeToken("token-with-unicode-🔑");
    expect(hash).toHaveLength(64);
  });
});

// ---------------------------------------------------------------------------
// verifyRevokeToken
// ---------------------------------------------------------------------------

describe("verifyRevokeToken", () => {
  it("returns true when the raw token matches the stored hash", () => {
    const token = "my-secret-revoke-token";
    const storedHash = hashRevokeToken(token);
    expect(verifyRevokeToken(token, storedHash)).toBe(true);
  });

  it("returns false when the token does not match the stored hash", () => {
    const token = "correct-token";
    const storedHash = hashRevokeToken(token);
    expect(verifyRevokeToken("wrong-token", storedHash)).toBe(false);
  });

  it("returns false for an empty string vs a real hash", () => {
    const storedHash = hashRevokeToken("real-token");
    expect(verifyRevokeToken("", storedHash)).toBe(false);
  });

  it("is timing-safe — does not throw when inputs differ in value", () => {
    // This test documents expected non-throw behaviour of timingSafeEqual.
    // Both inputs must be the same byte length (64 hex chars = 32 bytes)
    // for our implementation to work — which they always are since both are
    // SHA-256 digests.
    const storedHash = hashRevokeToken("token-a");
    expect(() => verifyRevokeToken("token-b", storedHash)).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// computeExpiresAt
// ---------------------------------------------------------------------------

describe("computeExpiresAt", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("48h: returns a date 48 hours in the future", () => {
    const expiry = computeExpiresAt("48h");
    const expected = new Date("2026-01-03T00:00:00Z");
    expect(expiry.getTime()).toBe(expected.getTime());
  });

  it("7d: returns a date 7 days in the future", () => {
    const expiry = computeExpiresAt("7d");
    const expected = new Date("2026-01-08T00:00:00Z");
    expect(expiry.getTime()).toBe(expected.getTime());
  });

  it("30d: returns a date 30 days in the future", () => {
    const expiry = computeExpiresAt("30d");
    const expected = new Date("2026-01-31T00:00:00Z");
    expect(expiry.getTime()).toBe(expected.getTime());
  });

  it("returns a Date instance", () => {
    expect(computeExpiresAt("7d")).toBeInstanceOf(Date);
  });
});

// ---------------------------------------------------------------------------
// SHARE_ID constants
// ---------------------------------------------------------------------------

describe("SHARE_ID constants", () => {
  it("alphabet is 62 characters (base62)", () => {
    expect(SHARE_ID_ALPHABET).toHaveLength(62);
    // Verify uniqueness — no duplicate chars
    expect(new Set(SHARE_ID_ALPHABET).size).toBe(62);
  });

  it("alphabet contains only alphanumeric characters", () => {
    expect(SHARE_ID_ALPHABET).toMatch(/^[0-9A-Za-z]+$/);
  });

  it("SHARE_ID_LENGTH is 12", () => {
    expect(SHARE_ID_LENGTH).toBe(12);
  });
});
