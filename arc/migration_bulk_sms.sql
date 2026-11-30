-- Promotional SMS switch and the admin "Send bulk SMS" module.
-- Run in the Cloudflare D1 console BEFORE deploying the matching code.
-- No new columns or tables: it only adds one setting (promotional SMS is ON by default).

INSERT OR IGNORE INTO settings (key, value) VALUES ('sms_enabled_promotional', '1');
