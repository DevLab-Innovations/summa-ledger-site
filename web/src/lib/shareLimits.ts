/**
 * Limits on creating share links, so nobody can fill the database.
 *
 * POST /api/shares needs no login, so usage is counted per network address and
 * day. A ceiling on the whole database backs that up when many addresses are
 * used. Reading and revoking links are never limited.
 */

import { createHmac } from 'crypto';
import { NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { db } from './db';
import { shareUsage } from './schema';

/** Links one network can create per day. The app allows 10 active links. */
export const MAX_LINKS_PER_DAY = 40;

/** Encrypted data one network can upload per day. A full link is about 60 MB. */
export const MAX_BYTES_PER_DAY = 200 * 1024 * 1024;

/** Neon's Free plan stops accepting writes at 512 MB. Override on a larger plan. */
const DEFAULT_MAX_DATABASE_MB = 450;

/**
 * Counts an upload and returns the error to send if it is over a limit, or null
 * if it can go ahead. Throws if the database fails.
 */
export async function checkShareLimits(
  headers: Headers,
  usage: { links: number; bytes: number }
): Promise<NextResponse | null> {
  const maxBytes = Number(process.env.MAX_DATABASE_MB || DEFAULT_MAX_DATABASE_MB) * 1024 * 1024;
  const [database] = await db
    .select({ full: sql<boolean>`pg_database_size(current_database()) > ${maxBytes}::bigint` })
    .from(sql`(select 1) as one`);
  if (database.full) {
    console.error('[share limits] Database is over MAX_DATABASE_MB. New shares are refused.');
    return NextResponse.json({ error: 'Sharing is temporarily unavailable.' }, { status: 507 });
  }

  // One statement, so parallel requests can't slip past the limit.
  const [today] = await db
    .insert(shareUsage)
    .values({ client: clientKey(headers), ...usage })
    .onConflictDoUpdate({
      target: shareUsage.client,
      set: {
        links: sql`${shareUsage.links} + ${usage.links}`,
        bytes: sql`${shareUsage.bytes} + ${usage.bytes}`,
      },
    })
    .returning({ links: shareUsage.links, bytes: shareUsage.bytes });

  if (today.links > MAX_LINKS_PER_DAY || today.bytes > MAX_BYTES_PER_DAY) {
    return NextResponse.json(
      { error: 'Daily limit for creating share links reached. Try again tomorrow.' },
      { status: 429 }
    );
  }
  return null;
}

/**
 * Hash of the caller's network and today's date. DATABASE_URL is the key because
 * it is already secret on the server; without a key, addresses could be guessed.
 */
function clientKey(headers: Headers): string {
  const day = new Date().toISOString().slice(0, 10);
  // Vercel sets x-real-ip itself, so a caller can't choose it.
  const network = networkOf(headers.get('x-real-ip') ?? 'unknown');
  return createHmac('sha256', process.env.DATABASE_URL ?? '')
    .update(`${day} ${network}`)
    .digest('hex');
}

/** An IPv6 user controls a whole /64, so count that as one. IPv4 is unchanged. */
export function networkOf(ip: string): string {
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [head, tail] = ip.toLowerCase().split('::');
  const start = head.split(':').filter(Boolean);
  const end = tail?.split(':').filter(Boolean) ?? [];
  const gap = Array<string>(Math.max(0, 8 - start.length - end.length)).fill('0');
  return [...start, ...gap, ...end]
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':');
}
