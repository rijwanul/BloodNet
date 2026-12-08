ALTER TABLE users ADD COLUMN still_on_due_at TEXT DEFAULT NULL;
ALTER TABLE users ADD COLUMN still_on_count INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_users_still_on ON users(eligibility_status, still_on_due_at);
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('sms_still_on_reminder', '({siteTitle}) আপনার ডোনেশন status এখনো ON আছে। রক্তদানের জন্য প্রস্তুত না থাকলে প্রোফাইলে গিয়ে OFF করে দিন।'),
  ('sms_enabled_still_on_reminder', '1'),
  ('still_on_reminder_gap_days', '30'),
  ('still_on_reminder_max', '5');
