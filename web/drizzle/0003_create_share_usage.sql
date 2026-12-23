-- Migration: 0003_create_share_usage
-- Daily limits on creating share links.
--
-- One row per network per day. `client` is a keyed hash of the network address
-- and the date, so the table holds no addresses and a network can't be followed
-- from one day to the next. Rows are deleted by the daily cleanup and never
-- refer to a share.

CREATE TABLE IF NOT EXISTS share_usage (
  client     TEXT        PRIMARY KEY,
  links      INTEGER     NOT NULL DEFAULT 0,
  bytes      BIGINT      NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
