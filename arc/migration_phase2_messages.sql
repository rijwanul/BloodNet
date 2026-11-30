-- Phase 2: More page (notification history, SMS preferences), SMS counter and
-- the "stop all SMS" notice.
-- Run in the Cloudflare D1 console BEFORE deploying the matching code (after
-- migration_phase1_reminders.sql). A "duplicate column name" error on an ALTER
-- means it was already applied; continue with the next statement.

ALTER TABLE users ADD COLUMN message_prefs TEXT DEFAULT NULL;
ALTER TABLE users ADD COLUMN sms_notification_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN sms_notice_last_total INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS notifications (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,
  text          TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  dismissed_at  TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, id DESC);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('sms_stop_notice_threshold', '20'),
  ('sms_stop_notice', '(BN) সকল এসএমএস বন্ধ করতে ভিজিট- blood.iiuc.net/stop-sms'),
  ('sms_enabled_stop_notice', '1');

-- The per-run SMS batch default was lowered from 8 to 4 to stay inside the Free
-- plan's per-run query limit. This only changes it if it is still the old default.
UPDATE settings SET value = '4' WHERE key = 'sms_batch_per_run' AND value = '8';
