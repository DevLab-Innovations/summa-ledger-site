/**
 * Validation and limits for the share link API.
 *
 * Pure functions with no server dependencies, so the iOS app's tests can check
 * the requests the app sends against the same rules the server applies.
 */

import type { CreateShareRequest, UploadReceiptRequest } from '../types/share';

/**
 * Maximum base64 length of an encrypted snapshot or receipt photo.
 * Vercel functions reject request bodies over 4.5 MB.
 */
export const MAX_ENCRYPTED_LENGTH = 4 * 1024 * 1024;

/** Maximum receipt photos in one share. Mirrored by the iOS app. */
export const MAX_RECEIPTS_PER_SHARE = 300;

/** Maximum stored size of all receipt photos in one share. */
export const MAX_RECEIPT_BYTES_PER_SHARE = 60 * 1024 * 1024;

export type ParseResult<T> = { ok: true; data: T } | { ok: false; error: string };

const VALID_EXPIRY = ['48h', '7d', '30d'] as const;

export function validateCreateShareRequest(body: unknown): ParseResult<CreateShareRequest> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const { encryptedSnapshot, iv, expiresIn } = body as Record<string, unknown>;

  if (typeof encryptedSnapshot !== 'string' || !isBase64(encryptedSnapshot)) {
    return { ok: false, error: 'encryptedSnapshot is required and must be base64.' };
  }
  if (typeof iv !== 'string' || !isBase64(iv)) {
    return { ok: false, error: 'iv is required and must be base64.' };
  }
  if (!VALID_EXPIRY.includes(expiresIn as (typeof VALID_EXPIRY)[number])) {
    return { ok: false, error: 'expiresIn must be one of: 48h, 7d, 30d.' };
  }

  // Only these fields are kept. Anything readable a client might add, such as
  // a label, is dropped here and never stored.
  return {
    ok: true,
    data: { encryptedSnapshot, iv, expiresIn: expiresIn as CreateShareRequest['expiresIn'] },
  };
}

export function validateUploadReceiptRequest(body: unknown): ParseResult<UploadReceiptRequest> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }

  const { receiptId, encryptedImage } = body as Record<string, unknown>;

  if (typeof receiptId !== 'string' || !isValidId(receiptId)) {
    return { ok: false, error: 'receiptId is required and must be 8-32 URL-safe characters.' };
  }
  if (typeof encryptedImage !== 'string' || !isBase64(encryptedImage)) {
    return { ok: false, error: 'encryptedImage is required and must be base64.' };
  }

  return { ok: true, data: { receiptId, encryptedImage } };
}

/**
 * Share and receipt IDs: URL-safe alphabet only. Rejecting anything else
 * prevents injection and path traversal before the database query.
 */
export function isValidId(id: string): boolean {
  return /^[A-Za-z0-9_-]{8,32}$/.test(id);
}

/** Reads the revoke token from an `Authorization: Bearer <token>` header. */
export function parseBearerToken(header: string | null): string | null {
  return header?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1] ?? null;
}

/** Loose base64 check: standard and URL-safe alphabets, optional padding. */
function isBase64(str: string): boolean {
  return /^[A-Za-z0-9+/\-_]+=*$/.test(str);
}
