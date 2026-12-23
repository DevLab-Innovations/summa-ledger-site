/**
 * GET /api/shares/[id]/receipts/[receiptId] — Fetch one encrypted receipt photo.
 *
 * Returns the raw ciphertext. The share viewer decrypts it in the browser with
 * the key from the URL fragment and the IV from the decrypted snapshot.
 */

import { NextRequest, NextResponse } from 'next/server';
import { and, eq, gt, sql } from 'drizzle-orm';
import { db } from '@/src/lib/db';
import { shareLinks, shareReceipts } from '@/src/lib/schema';
import { isValidId } from '@/src/lib/shareRequests';

type RouteContext = { params: { id: string; receiptId: string } };

export async function GET(_request: NextRequest, { params }: RouteContext): Promise<NextResponse> {
  const { id, receiptId } = params;

  if (!isValidId(id) || !isValidId(receiptId)) {
    return NextResponse.json({ error: 'Invalid ID.' }, { status: 400 });
  }

  let base64: string | undefined;
  try {
    const rows = await db
      .select({ data: sql<string>`encode(${shareReceipts.data}, 'base64')` })
      .from(shareReceipts)
      .innerJoin(shareLinks, eq(shareLinks.id, shareReceipts.shareId))
      .where(
        and(
          eq(shareReceipts.shareId, id),
          eq(shareReceipts.id, receiptId),
          eq(shareLinks.revoked, false),
          gt(shareLinks.expiresAt, new Date())
        )
      )
      .limit(1);
    base64 = rows[0]?.data;
  } catch (err) {
    console.error(`[GET /api/shares/${id}/receipts] Database query failed:`, err);
    return NextResponse.json({ error: 'Failed to retrieve receipt photo.' }, { status: 500 });
  }

  if (!base64) {
    return NextResponse.json({ error: 'Receipt photo not found.' }, { status: 404 });
  }

  return new NextResponse(Buffer.from(base64, 'base64'), {
    status: 200,
    headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' },
  });
}
