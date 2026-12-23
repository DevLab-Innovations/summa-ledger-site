/**
 * GET  /api/shares/[id] — Fetch an encrypted share snapshot.
 * DELETE /api/shares/[id] — Revoke a share link.
 *
 * GET is called by the browser share viewer (/s/[id]) after extracting the
 * share ID from the URL path. The server returns the encrypted blob; the
 * browser decrypts it using the key from the URL fragment (#k=...).
 *
 * DELETE is called by the iOS app when the user revokes a share. The caller
 * sends the revoke token returned at creation time as `Authorization: Bearer
 * <token>`. The server checks it against the stored hash, then deletes the
 * encrypted snapshot and its receipt photos.
 */

import { NextRequest, NextResponse } from 'next/server';
import { eq, sql } from 'drizzle-orm';
import { db } from '@/src/lib/db';
import { shareLinks } from '@/src/lib/schema';
import { verifyRevokeToken } from '@/src/lib/crypto';
import { isValidId, parseBearerToken } from '@/src/lib/shareRequests';
import type { GetShareResponse } from '@/src/types/share';

type RouteContext = { params: { id: string } };

// ---------------------------------------------------------------------------
// GET /api/shares/[id]
// ---------------------------------------------------------------------------

export async function GET(_request: NextRequest, { params }: RouteContext): Promise<NextResponse> {
  const { id } = params;

  if (!isValidId(id)) {
    return NextResponse.json({ error: 'Invalid share ID.' }, { status: 400 });
  }

  let row;
  try {
    const rows = await db.select().from(shareLinks).where(eq(shareLinks.id, id)).limit(1);
    row = rows[0];
  } catch (err) {
    console.error(`[GET /api/shares/${id}] Database query failed:`, err);
    return NextResponse.json(
      { error: 'Failed to retrieve share. Please try again.' },
      { status: 500 }
    );
  }

  // Return 404 for not found, expired, or revoked — indistinguishable to the
  // caller to prevent share-ID enumeration.
  if (!row || row.revoked || new Date(row.expiresAt) < new Date()) {
    return NextResponse.json({ error: 'Share not found or has expired.' }, { status: 404 });
  }

  // Increment view count atomically via SQL — fire-and-forget, non-critical.
  incrementViewCount(id).catch((err) => {
    console.warn(`[GET /api/shares/${id}] Failed to increment view_count:`, err);
  });

  const response: GetShareResponse = {
    encryptedSnapshot: row.snapshot,
    iv: row.iv,
    expiresAt: row.expiresAt.toISOString(),
    viewCount: row.viewCount + 1,
  };

  return NextResponse.json(response, {
    status: 200,
    headers: {
      // Share data should not be cached — it expires and can be revoked.
      'Cache-Control': 'no-store',
    },
  });
}

// ---------------------------------------------------------------------------
// DELETE /api/shares/[id]
// ---------------------------------------------------------------------------

export async function DELETE(
  request: NextRequest,
  { params }: RouteContext
): Promise<NextResponse> {
  const { id } = params;

  if (!isValidId(id)) {
    return NextResponse.json({ error: 'Invalid share ID.' }, { status: 400 });
  }

  const revokeToken = parseBearerToken(request.headers.get('authorization'));
  if (!revokeToken) {
    return NextResponse.json(
      { error: 'Authorization: Bearer <revoke token> is required.' },
      { status: 401 }
    );
  }

  try {
    const rows = await db
      .select({ revokeTokenHash: shareLinks.revokeTokenHash })
      .from(shareLinks)
      .where(eq(shareLinks.id, id))
      .limit(1);

    // 404 for both not-found and token-mismatch, so a caller can't learn
    // whether a share ID is valid.
    if (!rows[0] || !verifyRevokeToken(revokeToken, rows[0].revokeTokenHash)) {
      return NextResponse.json({ error: 'Share not found.' }, { status: 404 });
    }

    // Receipt photos are removed with the share (ON DELETE CASCADE).
    await db.delete(shareLinks).where(eq(shareLinks.id, id));
  } catch (err) {
    console.error(`[DELETE /api/shares/${id}] Database error:`, err);
    return NextResponse.json(
      { error: 'Failed to revoke share. Please try again.' },
      { status: 500 }
    );
  }

  return new NextResponse(null, { status: 204 });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function incrementViewCount(id: string): Promise<void> {
  await db
    .update(shareLinks)
    .set({ viewCount: sql`${shareLinks.viewCount} + 1` })
    .where(eq(shareLinks.id, id));
}
