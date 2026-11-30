-- Migration: seek list view (তালিকা ভিউ)
-- Run ONCE against the existing remote D1 database. Safe to re-run
-- (IF NOT EXISTS / INSERT OR IGNORE throughout) if it's interrupted partway.
--
--   wrangler d1 execute bnetv2_db --remote --file=arc/migration_seek_list_view.sql
--
-- The feature itself works without this migration: every setting below falls
-- back to the same default in code, and the statistics writer ignores a
-- missing table. Run it to get the dashboard counters and to make the
-- settings visible/editable with their defaults.

CREATE TABLE IF NOT EXISTS stat_counters (
  day    TEXT NOT NULL,
  key    TEXT NOT NULL,
  count  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, key)
);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('seek_list_enabled', '1'),
  ('list_view_limit_count', '12'),
  ('list_call_limit_count', '10'),
  ('list_daily_call_cap', '30'),
  ('list_max_pages', '3'),
  ('max_pending_calls', '1'),
  ('pending_block_hours', '24');
