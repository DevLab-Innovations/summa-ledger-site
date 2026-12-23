/**
 * POST /api/shares — Create a new accountant share link.
 *
 * Called by the iOS app when the user taps "Generate Share Link" on the Share
 * screen. No authentication is required, so daily limits apply (shareLimits.ts).
 *
 * Security notes:
 *   - The server never receives the encryption key — it is embedded in the
 *     URL fragment by the iOS app after this endpoint returns.
 *   - The label, date range and receipt details are inside the encrypted
 *     snapshot. Nothing readable about the report is accepted or stored.
 *   - We store only the SHA-256 hash of the revoke token, never the raw token.
 */

import { NextRequest, NextResponse } from 'next/server';
import { nanoid } from 'nanoid';
import { db } from '@/src/lib/db';
import { shareLinks } from '@/src/lib/schema';
import { hashRevokeToken, computeExpiresAt } from '@/src/lib/crypto';
import { checkShareLimits } from '@/src/lib/shareLimits';
import { MAX_ENCRYPTED_LENGTH, validateCreateShareRequest } from '@/src/lib/shareRequests';
import type { CreateShareResponse } from '@/src/types/share';

export async function POST(request: NextRequest): Promise<NextResponse> {
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Request body must be valid JSON.' }, { status: 400 });
  }

  const parsed = validateCreateShareRequest(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const { encryptedSnapshot, iv, expiresIn } = parsed.data;

  if (encryptedSnapshot.length > MAX_ENCRYPTED_LENGTH) {
    return NextResponse.json(
      { error: `Snapshot exceeds maximum size of ${MAX_ENCRYPTED_LENGTH / 1024 / 1024} MB.` },
      { status: 413 }
    );
  }

  const shareId = nanoid(12);
  const expiresAt = computeExpiresAt(expiresIn);

  // Returned ONCE for the iOS app to store. It authorises receipt uploads and
  // revocation. We store only the hash.
  const revokeToken = nanoid(32);

  try {
    const refusal = await checkShareLimits(request.headers, {
      links: 1,
      bytes: encryptedSnapshot.length,
    });
    if (refusal) return refusal;

    await db.insert(shareLinks).values({
      id: shareId,
      snapshot: encryptedSnapshot,
      iv,
      expiresAt,
      revokeTokenHash: hashRevokeToken(revokeToken),
    });
  } catch (err) {
    console.error('[POST /api/shares] Database error:', err);
    return NextResponse.json(
      { error: 'Failed to create share link. Please try again.' },
      { status: 500 }
    );
  }

  const response: CreateShareResponse = {
    shareId,
    expiresAt: expiresAt.toISOString(),
    revokeToken,
  };

  return NextResponse.json(response, { status: 201 });
}
