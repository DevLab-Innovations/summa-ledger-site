/**
 * POST /api/shares/[id]/receipts — Add one encrypted receipt photo to a share.
 *
 * Called by the iOS app right after it creates a share, once per photo. Photos
 * are sent one at a time because Vercel limits a request body to 4.5 MB.
 *
 * The photo is encrypted on the device with the share's key. Which expense it
 * belongs to, its type and its IV are inside the encrypted snapshot, so this
 * server stores only a random ID and bytes it can't read.
 */

import { NextRequest, NextResponse } from 'next/server';
import { and, eq, ne, sql } from 'drizzle-orm';
import { db } from '@/src/lib/db';
import { shareLinks, shareReceipts } from '@/src/lib/schema';
import { verifyRevokeToken } from '@/src/lib/crypto';
import { checkShareLimits } from '@/src/lib/shareLimits';
import {
  MAX_ENCRYPTED_LENGTH,
  MAX_RECEIPTS_PER_SHARE,
  MAX_RECEIPT_BYTES_PER_SHARE,
  isValidId,
  parseBearerToken,
  validateUploadReceiptRequest,
} from '@/src/lib/shareRequests';

type RouteContext = { params: { id: string } };

export async function POST(request: NextRequest, { params }: RouteContext): Promise<NextResponse> {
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Request body must be valid JSON.' }, { status: 400 });
  }

  const parsed = validateUploadReceiptRequest(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const { receiptId, encryptedImage } = parsed.data;
  if (encryptedImage.length > MAX_ENCRYPTED_LENGTH) {
    return NextResponse.json({ error: 'Receipt photo is too large.' }, { status: 413 });
  }

  try {
    const rows = await db
      .select({
        revokeTokenHash: shareLinks.revokeTokenHash,
        revoked: shareLinks.revoked,
        expiresAt: shareLinks.expiresAt,
      })
      .from(shareLinks)
      .where(eq(shareLinks.id, id))
      .limit(1);
    const share = rows[0];

    if (
      !share ||
      share.revoked ||
      share.expiresAt < new Date() ||
      !verifyRevokeToken(revokeToken, share.revokeTokenHash)
    ) {
      return NextResponse.json({ error: 'Share not found.' }, { status: 404 });
    }

    // Leave out this ID, so retrying the photo that reached the limit succeeds.
    const [stored] = await db
      .select({
        count: sql<number>`count(*)::int`,
        bytes: sql<number>`coalesce(sum(octet_length(${shareReceipts.data})), 0)::int`,
      })
      .from(shareReceipts)
      .where(and(eq(shareReceipts.shareId, id), ne(shareReceipts.id, receiptId)));

    // Buffer accepts both base64 alphabets; Postgres' decode() only the standard one.
    const image = Buffer.from(encryptedImage, 'base64');
    if (
      stored.count >= MAX_RECEIPTS_PER_SHARE ||
      stored.bytes + image.byteLength > MAX_RECEIPT_BYTES_PER_SHARE
    ) {
      return NextResponse.json(
        { error: 'This share has reached its receipt photo limit.' },
        { status: 413 }
      );
    }

    const refusal = await checkShareLimits(request.headers, {
      links: 0,
      bytes: image.byteLength,
    });
    if (refusal) return refusal;

    // A repeat of the same ID is a retry after a lost response, not a new photo.
    await db
      .insert(shareReceipts)
      .values({
        shareId: id,
        id: receiptId,
        data: sql`decode(${image.toString('base64')}, 'base64')`,
      })
      .onConflictDoNothing();
  } catch (err) {
    console.error(`[POST /api/shares/${id}/receipts] Database error:`, err);
    return NextResponse.json(
      { error: 'Failed to store receipt photo. Please try again.' },
      { status: 500 }
    );
  }

  return new NextResponse(null, { status: 201 });
}
