-- Migration: 0002_create_share_receipts
-- Encrypted receipt photos for accountant share links.
--
-- Each row is AES-256-GCM ciphertext made on the device. The server can't
-- decrypt it. The matching expense, image type and IV are inside the encrypted
-- snapshot, so nothing here says what a photo shows.
--
-- share_links.label and share_links.receipt_urls are no longer read or written.
-- The label now lives inside the encrypted snapshot.

CREATE TABLE IF NOT EXISTS share_receipts (
  share_id   TEXT        NOT NULL REFERENCES share_links (id) ON DELETE CASCADE,

  -- Random ID made by the app, referenced from the encrypted snapshot
  id         TEXT        NOT NULL,

  -- AES-256-GCM ciphertext followed by the 16-byte tag
  data       BYTEA       NOT NULL,

  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (share_id, id)
);
