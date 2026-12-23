/**
 * Drizzle ORM schema for Summa Ledger web server.
 *
 * Wave 11D scope: share_links and share_receipts.
 * Stubs for user_snapshots and share_access_log are included as comments so
 * that Wave 11A/11B implementation can add them without reworking migrations.
 *
 * IMPORTANT: This schema stores only encrypted blobs. The server is
 * zero-knowledge with respect to expense content — it cannot read the data
 * stored in the `snapshot` column or in `share_receipts`. Don't add columns
 * that describe a report in readable form (label, date range, merchant...).
 */

import {
  pgTable,
  text,
  integer,
  bigint,
  boolean,
  timestamp,
  primaryKey,
  customType,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

// ---------------------------------------------------------------------------
// share_links — encrypted expense snapshots for peer sharing (11D)
// ---------------------------------------------------------------------------

export const shareLinks = pgTable('share_links', {
  /**
   * nanoid(12) share identifier. Appears in the public URL path /s/{id}.
   * 12 base62 chars = ~71 bits of entropy — adequate for a URL identifier
   * when combined with rate limiting.
   */
  id: text('id').primaryKey(),

  /**
   * AES-256-GCM encrypted JSON blob, base64-encoded.
   * Content is a serialized ShareSnapshot (see src/types/share.ts).
   * The server never has the decryption key.
   */
  snapshot: text('snapshot').notNull(),

  /**
   * Base64-encoded 12-byte GCM initialization vector.
   * Required for decryption; not sensitive on its own.
   */
  iv: text('iv').notNull(),

  /** When this share expires. Server returns 404 after this time. */
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),

  /** When this row was created. */
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),

  /** Number of times this share has been viewed (fetched via GET /api/shares/[id]). */
  viewCount: integer('view_count').notNull().default(0),

  /**
   * SHA-256 hex digest of the revoke token. The server makes the token when the
   * share is created and returns it once. The app sends it back to add receipt
   * photos and to revoke, so only the original sharer can do either.
   */
  revokeTokenHash: text('revoke_token_hash').notNull(),

  /**
   * Set on shares revoked before revoking deleted the row. Those return 404
   * until the daily cleanup removes them.
   */
  revoked: boolean('revoked').notNull().default(false),
});

export type ShareLink = typeof shareLinks.$inferSelect;
export type NewShareLink = typeof shareLinks.$inferInsert;

// ---------------------------------------------------------------------------
// share_receipts — encrypted receipt photos belonging to a share
// ---------------------------------------------------------------------------

export const shareReceipts = pgTable(
  'share_receipts',
  {
    /** Deleting the share deletes its photos. */
    shareId: text('share_id')
      .notNull()
      .references(() => shareLinks.id, { onDelete: 'cascade' }),

    /** Random ID made by the app, referenced from the encrypted snapshot. */
    id: text('id').notNull(),

    /** AES-256-GCM ciphertext || 16-byte tag. */
    data: bytea('data').notNull(),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({ pk: primaryKey({ columns: [table.shareId, table.id] }) })
);

// ---------------------------------------------------------------------------
// share_usage — daily limits on creating shares (see src/lib/shareLimits.ts)
// ---------------------------------------------------------------------------

export const shareUsage = pgTable('share_usage', {
  /** Keyed hash of the network address and date. Never a readable address. */
  client: text('client').primaryKey(),
  links: integer('links').notNull().default(0),
  bytes: bigint('bytes', { mode: 'number' }).notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// user_snapshots — full encrypted snapshots for web dashboard (Wave 11A/11B)
// (schema stub — table is created in a later migration)
// ---------------------------------------------------------------------------

// export const userSnapshots = pgTable("user_snapshots", { ... });

// ---------------------------------------------------------------------------
// share_access_log — per-view access audit log (Wave 11D optional)
// ---------------------------------------------------------------------------

// export const shareAccessLog = pgTable("share_access_log", { ... });
