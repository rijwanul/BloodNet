-- Phase 3: connect a BloodNet account to Telegram, Telegram messages, account
-- commands in the bot.
-- Run in the Cloudflare D1 console BEFORE deploying the matching code (after the
-- earlier migrations, and after arc/migration_telegram_bot.sql which creates
-- telegram_bots). A "duplicate column name" error on an ALTER means it was
-- already applied; continue with the next statement.

ALTER TABLE users ADD COLUMN telegram_user_id TEXT DEFAULT NULL;
ALTER TABLE users ADD COLUMN telegram_chat_id TEXT DEFAULT NULL;
ALTER TABLE users ADD COLUMN telegram_bot_id INTEGER DEFAULT NULL;
ALTER TABLE users ADD COLUMN telegram_connected_at TEXT DEFAULT NULL;

-- one Telegram account can belong to only one person
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_telegram_user ON users(telegram_user_id) WHERE telegram_user_id IS NOT NULL;

ALTER TABLE telegram_bots ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0;

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('telegram_connect_enabled', '1'),
  ('tg_enabled_call_status', '1'),
  ('tg_call_status', '📞 কলের খবর! আপনার এলিজিবিলিটি একটি কলের কারণে পরিবর্তন হয়েছে। ষ্ট্যাটাস: {status} 🩸'),
  ('tg_enabled_donation_reminder', '1'),
  ('tg_donation_reminder', '🩸 ({siteTitle}) সম্প্রতি রক্তদান করেছেন? এন্ট্রি বা ষ্ট্যাটাস আপডেট করে দিন, আমরা অপেক্ষায় আছি! 😊'),
  ('tg_enabled_eligibility_reopened', '1'),
  ('tg_eligibility_reopened', '🎉 {siteTitle}: রক্তদানের সময় হয়েছে! করে থাকলে প্রোফাইল আপডেট করে নিন এখনই। আপনার ডোনেশন status এখন {state}। ❤️'),
  ('tg_enabled_eligibility_unknown_date', '0'),
  ('tg_eligibility_unknown_date', '🗓 ({siteTitle}) আপনার সর্বশেষ রক্তদানের তারিখ জানা নেই! একটু আপডেট করে দিন 🙏 রক্তদানের জন্য প্রস্তুত থাকলে ON করে দিন 🩸'),
  ('tg_enabled_call_alert', '1'),
  ('tg_call_alert', '📞 {caller} কিছুক্ষণের মধ্যে আপনাকে কল করতে পারেন। ফোনটা হাতের কাছে রাখুন! 😉'),
  ('tg_enabled_availability_changed', '1'),
  ('tg_availability_changed', '🔄 আপনার ডোনেশন status {state} করা হয়েছে! 👍'),
  ('tg_enabled_password_changed', '1'),
  ('tg_password_changed', '🔐 আপনার {siteTitle} একাউন্টের পাসওয়ার্ড পরিবর্তন করা হয়েছে। আপনি না করে থাকলে এখনই পাসওয়ার্ড বদলে নিন! 🚨'),
  ('tg_enabled_sms_turned_off', '1'),
  ('tg_sms_turned_off', '🔕 আপনার সকল SMS বন্ধ করা হয়েছে। আবার চালু করতে লিখুন /start-sms 📩'),
  ('tg_enabled_stop_notice', '1'),
  ('tg_stop_notice', '📩 SMS বেশি লাগছে? সকল SMS বন্ধ করতে লিখুন /stop-sms 🙂');
