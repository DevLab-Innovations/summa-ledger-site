/**
 * Shared types for the Summa Ledger peer sharing feature (Wave 11D).
 *
 * SECURITY NOTE: ShareSnapshot is encrypted client-side (AES-256-GCM) before
 * being sent to the server. The decryption key NEVER reaches the server — it
 * travels only in the URL fragment (#k=...) which browsers do not include in
 * HTTP requests. The server is therefore zero-knowledge with respect to the
 * expense data it stores.
 *
 * The iOS app imports these types (src/services/WebShareService.ts), so the two
 * sides can't drift apart. Keep this file free of imports.
 */

/** Version 1 of the share snapshot format. */
export interface ShareSnapshot {
  version: 1;

  /** ISO 8601 timestamp when the snapshot was generated on the iOS device. */
  generatedAt: string;

  /** Inclusive date range covered by this snapshot (YYYY-MM-DD). */
  dateRange: {
    from: string;
    to: string;
  };

  /**
   * Label the user gave the share, e.g. "Q1 2025 for Jane CPA". Shown in the
   * viewer header. Encrypted with the rest, so the server can't read it.
   */
  label: string;

  /**
   * Optional display name for the report owner.
   * User explicitly opts in to include this — default is omitted.
   */
  ownerName?: string;

  /** ISO 4217 currency code, e.g. "USD". */
  currency: string;

  /** Flat list of all expense entries in the date range. */
  expenses: ShareExpense[];

  /** Mileage log entries in the date range. */
  mileage: ShareMileageEntry[];

  /** Pre-computed per-category summaries (derived from expenses). */
  categoryTotals: CategoryTotal[];

  /** Pre-computed grand totals for the snapshot. */
  totals: SnapshotTotals;
}

/** A single expense entry as included in a share snapshot. */
export interface ShareExpense {
  /** Local SQLite row ID. */
  id: number;

  /** ISO date (YYYY-MM-DD). */
  date: string;

  /** Merchant / payee name. Null if not recorded. */
  merchant: string | null;

  /** Category name (string label, not ID). */
  category: string;

  /** Positive monetary amount in the snapshot's currency. */
  amount: number;

  /** User-entered note / description. Null if not recorded. */
  description: string | null;

  /** Payment method label, e.g. "Credit Card". Null if not recorded. */
  paymentMethod: string | null;

  /** Project or client label. Null if not recorded. */
  projectClient: string | null;

  /** Receipt photos. Empty when there are none or the user left them out. */
  receipts: ShareReceipt[];
}

/**
 * A receipt photo, stored separately from the snapshot because of its size.
 * It's encrypted with the same key as the snapshot and its own IV.
 */
export interface ShareReceipt {
  /** Random ID. Fetch the ciphertext from /api/shares/{shareId}/receipts/{id}. */
  id: string;

  /** Base64-encoded 12-byte GCM initialization vector for this photo. */
  iv: string;

  /** Image type of the decrypted photo. */
  mimeType: string;
}

/** A single mileage log entry included in a share snapshot. */
export interface ShareMileageEntry {
  /** ISO date (YYYY-MM-DD). */
  date: string;

  /** Distance driven in miles. */
  miles: number;

  /** IRS (or user-configured) reimbursement rate per mile. */
  rate: number;

  /** Computed deduction amount (miles * rate). */
  amount: number;

  /** Business purpose of the trip. */
  purpose: string;

  /** Starting address or location label. Null if not recorded. */
  startLocation: string | null;

  /** Ending address or location label. Null if not recorded. */
  endLocation: string | null;
}

/** Aggregated total for a single category within the snapshot. */
export interface CategoryTotal {
  category: string;
  expenseCount: number;
  totalAmount: number;
}

/** High-level totals for the entire snapshot. */
export interface SnapshotTotals {
  totalExpenses: number;
  totalMileage: number;
  expenseCount: number;
  mileageCount: number;
}

// ---------------------------------------------------------------------------
// API request / response shapes
// ---------------------------------------------------------------------------

/**
 * Request body for POST /api/shares.
 *
 * The iOS app encrypts the ShareSnapshot with AES-256-GCM before sending.
 * Only the encrypted ciphertext and the IV are transmitted to the server.
 * The decryption key is embedded in the URL fragment by the iOS app and is
 * never sent to the server.
 */
export interface CreateShareRequest {
  /**
   * Base64-encoded AES-256-GCM ciphertext of the JSON-serialized ShareSnapshot.
   */
  encryptedSnapshot: string;

  /** Base64-encoded 12-byte GCM initialization vector. */
  iv: string;

  /** How long until the share link expires. */
  expiresIn: '48h' | '7d' | '30d';
}

/** Response body for POST /api/shares on success. */
export interface CreateShareResponse {
  /** The nanoid(12) share identifier, used in the URL path /s/{shareId}. */
  shareId: string;

  /** ISO 8601 timestamp when the share expires. */
  expiresAt: string;

  /**
   * Returned once. Send as `Authorization: Bearer <token>` to add receipt
   * photos or revoke the share. The server keeps only its hash.
   */
  revokeToken: string;
}

/** Request body for POST /api/shares/[id]/receipts. */
export interface UploadReceiptRequest {
  /** Random ID that also appears in the encrypted snapshot (ShareReceipt.id). */
  receiptId: string;

  /** Base64-encoded AES-256-GCM ciphertext of the image. */
  encryptedImage: string;
}

/**
 * Response body for GET /api/shares/[id].
 *
 * The browser uses `encryptedSnapshot` + `iv` together with the key from the
 * URL fragment to decrypt the expense data via the Web Crypto API.
 */
export interface GetShareResponse {
  encryptedSnapshot: string;
  iv: string;
  expiresAt: string;
  viewCount: number;
}
