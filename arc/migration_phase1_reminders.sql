-- Phase 1: reminders (limit, unknown-date, per-run cap), "ON again" SMS claim
-- flag, and the home-page "last donation date" chip.
-- Run this in the Cloudflare D1 console BEFORE deploying the matching code.
-- Safe to run once. Each ALTER adds a column and fails harmlessly with
-- "duplicate column name" if it was already applied; the INSERT is idempotent.

ALTER TABLE users ADD COLUMN eligibility_reminder_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN wake_sms_pending INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN date_chip_dismissed_at TEXT DEFAULT NULL;
ALTER TABLE users ADD COLUMN date_chip_dismissed_date TEXT DEFAULT NULL;

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('eligibility_reminder_max', '3'),
  ('sms_batch_per_run', '8'),
  ('sms_eligibility_unknown_date', '({siteTitle}) আপনার সর্বশেষ রক্তদানের তারিখ জানা নেই। আপডেট করে নিন, রক্তদানের জন্য প্রস্তুত থাকলে ON করুন।'),
  ('sms_enabled_eligibility_unknown_date', '0'),
  ('eligibility_unknown_date_since', '');
