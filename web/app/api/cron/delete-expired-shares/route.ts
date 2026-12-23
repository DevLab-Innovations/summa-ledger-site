/**
 * GET /api/cron/delete-expired-shares — Delete expired and revoked shares.
 *
 * Run daily by Vercel Cron (see vercel.json), so encrypted reports aren't kept
 * after their link stops working. It needs no secret: it only removes data that
 * can no longer be opened, and running it again does nothing.
 */

import { NextResponse } from 'next/server';
import { eq, lt, or } from 'drizzle-orm';
import { db } from '@/src/lib/db';
import { shareLinks } from '@/src/lib/schema';

// Without this, Next.js would run the handler once at build time and cache it.
export const dynamic = 'force-dynamic';

export async function GET(): Promise<NextResponse> {
  try {
    await db
      .delete(shareLinks)
      .where(or(lt(shareLinks.expiresAt, new Date()), eq(shareLinks.revoked, true)));
  } catch (err) {
    console.error('[cron delete-expired-shares] Database delete failed:', err);
    return NextResponse.json({ error: 'Cleanup failed.' }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
