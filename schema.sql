-- BloodNet v2 (bnetv2) D1 Schema
-- SQLite dialect (Cloudflare D1)

PRAGMA foreign_keys = ON;

-- ============================================================
-- USERS
-- role model: every row is a "user". is_admin + permissions_json
-- control admin capabilities. is_donor toggles donor-mode features.
-- All auth (admin or donor or plain requester) shares this table.
-- ============================================================
CREATE TABLE IF NOT EXISTS users (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  mobile              TEXT NOT NULL UNIQUE,             -- 11 digit BD mobile, login identifier
  password_hash       TEXT NOT NULL,
  name                TEXT DEFAULT NULL,
  username_slug       TEXT UNIQUE DEFAULT NULL,          -- claimed or auto-generated (lowercase stored, original case in username_display)
  username_display    TEXT DEFAULT NULL,                 -- preserves user's chosen capitalization
  is_admin            INTEGER NOT NULL DEFAULT 0,        -- 0/1
  is_root_admin       INTEGER NOT NULL DEFAULT 0,        -- 0/1, single root account from CF secret
  permissions_json     TEXT DEFAULT '[]',                 -- JSON array of granular admin permission keys
  is_donor            INTEGER NOT NULL DEFAULT 0,        -- 0/1
  blood_group         TEXT DEFAULT NULL,                 -- A+, A-, B+, B-, O+, O-, AB+, AB-
  last_donation_date  TEXT DEFAULT NULL,                 -- ISO date
  donor_note          TEXT DEFAULT NULL,
  donor_note_updated_at TEXT DEFAULT NULL,
  eligibility_status   TEXT NOT NULL DEFAULT 'off',       -- 'on' | 'snoozed' | 'off'
  eligibility_snooze_until TEXT DEFAULT NULL,             -- ISO datetime, NULL = indefinite ("যতদিন না নিজে চালু করি")
  eligibility_snooze_reason TEXT DEFAULT NULL,
  next_intended_donation_date TEXT DEFAULT NULL,          -- used when admin sets wait-timeline to 0
  location_id         INTEGER DEFAULT NULL REFERENCES locations(id) ON DELETE SET NULL,
  address_summary      TEXT DEFAULT NULL,
  profile_pic_url      TEXT DEFAULT NULL,
  profile_pic_delete_url TEXT DEFAULT NULL,               -- imgbb delete url
  extra_donation_count INTEGER NOT NULL DEFAULT 0,        -- undisclosed bulk-added past donations
  total_calls_made     INTEGER NOT NULL DEFAULT 0,
  total_calls_received  INTEGER NOT NULL DEFAULT 0,
  donors_managed_count  INTEGER NOT NULL DEFAULT 0,        -- times requester successfully got blood via this account
  call_sort_rank        INTEGER NOT NULL DEFAULT 0,        -- higher = pushed later in eligible list (unresponsive penalty)
  last_served_at        TEXT DEFAULT NULL,                 -- last time shown/locked to a requester
  locked_by_requester_id INTEGER DEFAULT NULL,              -- donor is currently held for this requester's active call session
  lock_expires_at        TEXT DEFAULT NULL,                 -- mirrors the KV lock TTL; lets the eligibility query exclude locked donors cheaply
  visibility_json        TEXT DEFAULT NULL,                 -- JSON map of field -> 'public'|'patients_only'|'hidden'
  must_change_password    INTEGER NOT NULL DEFAULT 0,
  disabled               INTEGER NOT NULL DEFAULT 0,
  deleted                INTEGER NOT NULL DEFAULT 0,
  donorbd_slug_registered INTEGER NOT NULL DEFAULT 0,       -- whether current username_slug has a live donor.bd entry
  eligibility_off_since TEXT DEFAULT NULL,                   -- when the donor manually turned eligibility off (used to delay the reopen-reminder SMS below - NOT set for 'snoozed', only for a deliberate 'off')
  eligibility_reopen_note_sent_at TEXT DEFAULT NULL,          -- when the reopen-reminder SMS below was last sent, for its repeat-suppression window
  pending_donation_prompt INTEGER NOT NULL DEFAULT 0,       -- 1 = donor said "can_donate" on a call and hasn't logged/declined yet
  pending_donation_prompt_at TEXT DEFAULT NULL,              -- when the prompt was raised, for the 48h SMS reminder
  donation_reminder_sent INTEGER NOT NULL DEFAULT 0,        -- guards against sending the 48h reminder more than once per prompt
  last_eligibility_change_note TEXT DEFAULT NULL,            -- e.g. "আপনাকে 01892****23 কল করেছিলো। ষ্ট্যাটাস: ..." shown on /quick
  public_profile_view    TEXT NOT NULL DEFAULT 'tabs',        -- 'tabs' | 'list' - donor-configurable public profile layout
  sms_user_initiated_count INTEGER NOT NULL DEFAULT 0,        -- resets daily (see scheduled sweep); user-initiated SMS sent today
  sms_system_count        INTEGER NOT NULL DEFAULT 0,         -- resets daily; system-initiated SMS sent today
  sms_count_date           TEXT DEFAULT NULL,                  -- date (YYYY-MM-DD) the two counters above are for - lets a late-arriving request detect a stale count and reset lazily even if the scheduled sweep hasn't run yet
  sms_user_initiated_limit_override INTEGER DEFAULT NULL,      -- admin per-user override of the site-wide daily limit; NULL = use site default
  sms_system_limit_override INTEGER DEFAULT NULL,              -- admin per-user override of the site-wide daily limit; NULL = use site default
  sms_highest_daily_count  INTEGER NOT NULL DEFAULT 0,         -- this number's highest-ever single-day SMS total since the last monthly/manual reset
  sms_highest_daily_date   TEXT DEFAULT NULL,                  -- which date achieved sms_highest_daily_count
  telegram_user_id       TEXT DEFAULT NULL,                   -- the connected Telegram account (one person = one Telegram account; unique index below)
  telegram_chat_id       TEXT DEFAULT NULL,                   -- private chat the bot writes to
  telegram_bot_id        INTEGER DEFAULT NULL,                -- which bot they connected through (it sends their messages)
  telegram_connected_at  TEXT DEFAULT NULL,
  message_prefs          TEXT DEFAULT NULL,                   -- JSON: {"sms_all_off":true,"sms":{"<type>":false}}; missing = on. OTP is never optional.
  sms_total_sent INTEGER NOT NULL DEFAULT 0,                  -- every SMS that really went out to this number (all types, OTP included)
  sms_notification_count INTEGER NOT NULL DEFAULT 0,          -- SMS sent to this number so far (everything except OTP and the stop notice)
  sms_notice_last_total  INTEGER NOT NULL DEFAULT 0,          -- sms_notification_count at the time the last "stop SMS" notice went out
  still_on_due_at TEXT DEFAULT NULL,                           -- when the next "still ON" reminder is due (stamped by the cron for ON donors, cleared whenever availability changes)
  on_since TEXT DEFAULT NULL,                                  -- start of the current continuous ON period (stamped by the cron, cleared whenever availability changes)
  still_on_count INTEGER NOT NULL DEFAULT 0,                   -- "still ON" reminders sent while continuously ON
  eligibility_reminder_count INTEGER NOT NULL DEFAULT 0,      -- reminders sent in the current OFF period; reset when the donor turns ON or deliberately turns OFF
  wake_sms_pending       INTEGER NOT NULL DEFAULT 0,          -- 1 = a pause ended by itself and the "ON again" SMS is still to be sent (claimed atomically before sending)
  date_chip_dismissed_at TEXT DEFAULT NULL,                   -- when the home-page "last donation date" chip was dismissed (hidden for 30 days)
  date_chip_dismissed_date TEXT DEFAULT NULL,                 -- the last_donation_date value at dismissal ('' = unknown); a different date shows the chip again
  session_version        INTEGER NOT NULL DEFAULT 0,          -- stored in the session cookie; raising it ends older sessions (password change/reset)
  mobile_history_json    TEXT DEFAULT NULL,                   -- the previous two login numbers [{mobile, changedAt, by, byName}], admin view only
  telegram_username      TEXT DEFAULT NULL,                   -- Telegram @username when they connected (admin view only)
  prev_password_hash     TEXT DEFAULT NULL,                   -- the password before the latest change, for ONE admin rollback (src/lib/password.js)
  prev_password_at       TEXT DEFAULT NULL,                   -- when that change happened; the rollback window runs from here
  created_at             TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at             TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_telegram_user ON users(telegram_user_id) WHERE telegram_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_mobile ON users(mobile);
CREATE INDEX IF NOT EXISTS idx_users_username ON users(username_slug);
CREATE INDEX IF NOT EXISTS idx_users_eligibility ON users(is_donor, eligibility_status, blood_group);
CREATE INDEX IF NOT EXISTS idx_users_lock ON users(locked_by_requester_id, lock_expires_at);

-- ============================================================
-- DONATIONS (explicit, dated entries)
-- ============================================================
CREATE TABLE IF NOT EXISTS donations (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hospital_name  TEXT DEFAULT NULL,
  donation_date  TEXT DEFAULT NULL,                     -- NULL = date not remembered, hospital_name may still be set
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_donations_user ON donations(user_id, donation_date DESC);

-- ============================================================
-- NOTIFICATIONS (in-app history shown on the More page; newest 10 per user)
-- kind: call_outcome | call_alert | wake
-- ============================================================
CREATE TABLE IF NOT EXISTS notifications (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,
  text          TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  dismissed_at  TEXT DEFAULT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, id DESC);

-- ============================================================
-- CALLS (requester -> donor contact attempts)
-- ============================================================
CREATE TABLE IF NOT EXISTS calls (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  requester_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  donor_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blood_group    TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'pending',
    -- pending | no_status | no_answer | not_picked_up | cannot_donate | can_donate | not_called
  cannot_reason  TEXT DEFAULT NULL,
    -- for cannot_donate: not_yet_eligible | far_away | busy_today | no_reason_given
    -- for not_called: note_reason | blood_not_needed | <free text up to 30 chars, when "other" is chosen>
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_users_on_since ON users(eligibility_status, on_since);
CREATE INDEX IF NOT EXISTS idx_users_still_on ON users(eligibility_status, still_on_due_at);
CREATE INDEX IF NOT EXISTS idx_calls_requester ON calls(requester_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_calls_donor ON calls(donor_id, created_at DESC);

-- ============================================================
-- SEEK EXCLUSIONS
-- Once a donor has been served to a requester (and the requester moved on
-- - unresponsive, declined, etc), that donor should not be served to the
-- SAME requester again within the same seeking session. Rows are pruned by
-- the app once they age past the rolling call-limit window so a fresh
-- session naturally starts clean.
-- ============================================================
CREATE TABLE IF NOT EXISTS seek_exclusions (
  requester_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  donor_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blood_group    TEXT NOT NULL,                         -- exclusions are scoped per blood group, not global to the requester
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (requester_id, donor_id, blood_group)
);
CREATE INDEX IF NOT EXISTS idx_seek_exclusions_requester ON seek_exclusions(requester_id, created_at);

-- ============================================================
-- LOCATIONS (admin-managed, up to 2 levels deep)
-- ============================================================
CREATE TABLE IF NOT EXISTS locations (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_id  INTEGER DEFAULT NULL REFERENCES locations(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- ============================================================
-- EXTERNAL SOURCES (shown when donor list is exhausted)
-- ============================================================
-- This table also holds the user-facing "resources" (রিসোর্সেস) list.
-- show_in_seek = 1 keeps a row in the seek page / Telegram "no donor" links.
-- status: approved | pending | rejected. For an approved row that was edited
-- by its owner, pending_edit holds the proposed changes (JSON) until approval.
CREATE TABLE IF NOT EXISTS external_sources (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  url           TEXT NOT NULL,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  description   TEXT,
  logo_url      TEXT,
  category_id   INTEGER,
  division      TEXT NOT NULL DEFAULT 'সমগ্র বাংলাদেশ',
  area          TEXT,
  show_in_seek  INTEGER NOT NULL DEFAULT 0,
  status        TEXT NOT NULL DEFAULT 'approved',
  submitted_by  INTEGER,
  approved_at   TEXT,
  ever_approved INTEGER NOT NULL DEFAULT 1,
  pending_edit  TEXT,
  reject_reason TEXT,
  created_at    TEXT,
  updated_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_external_sources_status ON external_sources(status);
CREATE INDEX IF NOT EXISTS idx_external_sources_owner ON external_sources(submitted_by);

CREATE TABLE IF NOT EXISTS resource_categories (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- ============================================================
-- MULTISITE BRANDING (মাল্টিসাইট ব্র্যান্ডিং)
-- Per-domain/subdomain override of site title, favicon and logo. Only
-- consulted when settings.multisite_branding_enabled = '1' - see
-- handlePublicSettings in admin.js. `domain` is matched against the
-- request's hostname exactly as typed in the browser's URL bar (e.g.
-- "chittagong.example.com" or "example.com"), so it must be stored
-- lowercase and without a scheme/path/port.
-- ============================================================
CREATE TABLE IF NOT EXISTS multisite_brands (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  domain     TEXT NOT NULL UNIQUE,
  site_title TEXT,
  logo_url   TEXT,
  favicon_url TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_primary INTEGER NOT NULL DEFAULT 0,
  email1 TEXT,
  email2 TEXT,
  social_json TEXT,
  description TEXT,
  show_in_about INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_multisite_brands_domain ON multisite_brands(domain);

-- ============================================================
-- SETTINGS (key/value store for all admin-configurable options)
-- ============================================================
CREATE TABLE IF NOT EXISTS settings (
  key         TEXT PRIMARY KEY,
  value       TEXT
);

-- ============================================================
-- ACTIVITY LOG
-- ============================================================
CREATE TABLE IF NOT EXISTS activity_log (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id  INTEGER DEFAULT NULL,
  actor_label    TEXT DEFAULT NULL,      -- resolved display label, kept even if user later deleted
  category       TEXT NOT NULL,          -- account | settings | call | donation | admin | system
  action_text    TEXT NOT NULL,
  target_label   TEXT DEFAULT NULL,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_activity_log_created ON activity_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_log_category ON activity_log(category);
CREATE INDEX IF NOT EXISTS idx_activity_log_actor ON activity_log(actor_user_id);

-- ============================================================
-- SMS HIGHEST-DAILY-COUNT HISTORY
-- Each row is a past "highest daily SMS" record that was displaced by a
-- new record or cleared by an admin reset. The CURRENT record lives on
-- users.sms_highest_daily_count/sms_highest_daily_date directly (not
-- here) so "what's the current record" is always a single cheap query;
-- this table is purely the "Previous Highest Daily SMS Receivers" list.
-- ============================================================
CREATE TABLE IF NOT EXISTS sms_daily_record_history (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  mobile       TEXT NOT NULL,            -- snapshot, not a FK - survives the user being deleted later
  count        INTEGER NOT NULL,
  record_date  TEXT NOT NULL,            -- the date that count was achieved on
  reset_at     TEXT NOT NULL DEFAULT (datetime('now')) -- when this record was displaced/cleared
);
CREATE INDEX IF NOT EXISTS idx_sms_daily_record_history_reset ON sms_daily_record_history(reset_at DESC);

-- ============================================================
-- Rate-limit counters and OTP codes (src/lib/limits.js). Kept in D1, not
-- KV: the Free plan allows only 1,000 KV writes a day. expires_at is epoch
-- milliseconds; the cron deletes expired rows.
-- ============================================================
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_expires ON rate_limits(expires_at);

CREATE TABLE IF NOT EXISTS otp_codes (
  key TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_otp_codes_expires ON otp_codes(expires_at);

-- ============================================================
-- STAT COUNTERS (daily event counts for the admin dashboard)
-- Used by the seek list view (তালিকা ভিউ): list page views, successful
-- calls, taps on a donor that turned out to be unavailable, etc. One row per
-- (UTC day, event key); written by src/lib/stats.js.
-- ============================================================
CREATE TABLE IF NOT EXISTS stat_counters (
  day    TEXT NOT NULL,                 -- YYYY-MM-DD (UTC)
  key    TEXT NOT NULL,                 -- e.g. list_view, list_claim_ok, list_unavailable:O+
  count  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, key)
);

-- ============================================================
-- DEFAULT SETTINGS SEED
-- ============================================================
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('site_title', 'BloodNet v2'),
  ('logo_url', ''),
  ('favicon_url', ''),
  ('social_preview_url', ''),
  ('theme_color', '#c0152f'),
  ('welcome_heading', 'রক্তের প্রয়োজনে আমরা পাশে'),
  ('welcome_subheading', 'রক্তের প্রয়োজনে খুঁজে নিন ডোনারদের'),
  ('welcome_small_text', '(বর্তমানে শুধুমাত্র চট্টগ্রাম শহরের জন্য প্রযোজ্য)'),
  ('call_limit_count', '20'),
  ('call_limit_minutes', '15'),
  ('donor_lock_minutes', '15'),
  ('otp_required_for_number_change', '1'),
  ('otp_test_mode', '0'),
  ('manual_otp', ''),
  ('session_days', '90'),
  ('sms_enabled_account_created_self', '1'),
  ('sms_enabled_account_created_import', '1'),
  ('sms_enabled_otp', '1'),
  ('sms_enabled_password_reset', '1'),
  ('sms_password_reset_by_admin', 'আপনার পাসওয়ার্ড এডমিন কর্তৃক পরিবর্তন করা হয়েছে। নতুন পাসওয়ার্ড: {password}'),
  ('imgbb_api_key', ''),
  ('greensms_api_key', ''),
  ('donorbd_api_key', ''),
  ('donorbd_base_url', ''),
  ('donorbd_check_before_claim', '1'),
  ('eligibility_wait_months', '3'),
  ('self_deletion_enabled', '1'),
  ('sms_account_created_self', '{siteTitle} এ জয়েন করার জন্য ধন্যবাদ!'),
  ('sms_account_created_import', 'আপনার একটি একাউন্ট ইম্পোর্ট করা হয়েছে। পাস: {password}'),
  ('sms_otp', 'আপনার OTP: {otp}'),
  ('call_status_timer_seconds', '20'),
  ('show_seek_option', '1'),
  ('show_join_option', '1'),
  ('profile_share_base_url', ''),
  ('default_avatars_json', '[]'),
  ('sms_enabled_eligibility_change_by_call', '1'),
  ('sms_eligibility_change_by_call', 'আপনার এলিজিবিলিটি একটি কলের কারণে পরিবর্তন হয়েছে। ষ্ট্যাটাস: {status}'),
  ('sms_enabled_donation_reminder', '1'),
  ('sms_donation_reminder', '({siteTitle}) সম্প্রতি রক্তদান করেছেন? এন্ট্রি বা ষ্ট্যাটাস আপডেট করে নিন!'),
  ('sms_eligibility_reopened', '{siteTitle} রক্তদানের সময় হয়েছে। করে থাকলে প্রোফাইল আপডেট করে নিন এখনই!'),
  ('sms_enabled_eligibility_reopened', '1'),
  ('eligibility_reopen_delay_days', '15'),
  ('eligibility_reopen_repeat_days', '15'),
  ('eligibility_reminder_max', '3'),
  ('sms_batch_per_run', '4'),
  ('sms_eligibility_unknown_date', '({siteTitle}) আপনার সর্বশেষ রক্তদানের তারিখ জানা নেই। আপডেট করে নিন, রক্তদানের জন্য প্রস্তুত থাকলে ON করুন।'),
  ('sms_enabled_eligibility_unknown_date', '0'),
  ('sms_still_on_reminder', '({siteTitle}) আপনার ডোনেশন status এখনো ON আছে। রক্তদানের জন্য প্রস্তুত না থাকলে প্রোফাইলে গিয়ে OFF করে দিন।'),
  ('sms_enabled_still_on_reminder', '1'),
  ('still_on_reminder_gap_days', '30'),
  ('still_on_reminder_max', '5'),
  ('eligibility_unknown_date_since', ''),
  ('sms_enabled_promotional', '1'),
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
  ('tg_stop_notice', '📩 SMS বেশি লাগছে? সকল SMS বন্ধ করতে লিখুন /stop-sms 🙂'),
  ('sms_stop_notice_threshold', '20'),
  ('sms_stop_notice', '(BN) সকল এসএমএস বন্ধ করতে ভিজিট- blood.iiuc.net/stop-sms'),
  ('sms_enabled_stop_notice', '1'),
  ('whatsapp_seek_message', 'আসসালামুআলাইকুম। আশা করি ভালো আছেন। {bloodGroup} রক্তদাতা খুঁজছিলাম। আপনি কি এভেইলেবল আছেন?'),
  ('sms_daily_limit_user_initiated', '3'),
  ('sms_daily_limit_system', '3'),
  ('sms_over_limit_otp_message', 'আপনার দৈনিক এসএমএস লিমিট শেষ হয়েছে। 01883-600680 নাম্বারে কল করুন'),
  ('sms_highest_daily_reset_month', ''),
  ('seek_list_enabled', '1'),
  ('list_view_limit_count', '12'),
  ('list_call_limit_count', '10'),
  ('list_daily_call_cap', '30'),
  ('list_max_pages', '3'),
  ('max_pending_calls', '1'),
  ('pending_block_hours', '24'),
  ('multisite_branding_enabled', '0'),
  ('resources_default_sort', 'latest_bottom'),
  ('resources_new_days', '15'),
  ('resources_default_image', ''),
  ('dev_enabled', '1'),
  ('dev_auto_approve', '1'),
  ('dev_default_max_keys', '10'),
  ('dev_default_limit_month', '10000'),
  ('dev_default_limit_total', '0'),
  ('dev_default_endpoint_month', '0'),
  ('dev_default_endpoint_total', '0'),
  ('show_logout_button', '0'),
  ('reserved_usernames', ''),
  ('mask_visible_digits', '4'),
  ('activity_log_auto_purge_enabled', '0'),
  ('activity_log_auto_purge_days', '30'),
  ('telegram_cooldown_minutes', '10'),
  ('sms_mobile_changed', '({siteTitle}) আপনার একাউন্টের মোবাইল নাম্বার পরিবর্তন করা হয়েছে। আপনি না করে থাকলে এখনই যোগাযোগ করুন।');

-- ============================================================
-- TELEGRAM BOTS (src/handlers/telegram.js, admin.js). Each bot's webhook is
-- POST /api/telegram/webhook/:id, checked against webhook_secret. The
-- primary bot (is_primary = 1) is the one users connect their account to.
-- telegram_messages logs bot replies (admin "টেলিগ্রাম বটস ও লগ").
-- ============================================================
CREATE TABLE IF NOT EXISTS telegram_bots (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  name               TEXT NOT NULL,
  bot_token          TEXT NOT NULL,
  bot_username       TEXT,
  webhook_secret     TEXT NOT NULL,
  enabled_dm         INTEGER NOT NULL DEFAULT 1,
  enabled_groups     INTEGER NOT NULL DEFAULT 1,
  is_active          INTEGER NOT NULL DEFAULT 1,
  is_primary         INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS telegram_messages (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  bot_id             INTEGER REFERENCES telegram_bots(id),
  chat_id            TEXT NOT NULL,
  chat_type          TEXT NOT NULL,        -- 'private' | 'group' | 'supergroup' | 'guest'
  chat_title         TEXT,
  from_user_id       TEXT,
  from_username      TEXT,
  from_display_name  TEXT,
  trigger_type       TEXT NOT NULL,        -- 'command' | 'mention' | 'freeform' | 'guest_mention' | 'reply_fallback'
  message_text       TEXT NOT NULL,
  matched_blood_group TEXT,
  reply_tier         TEXT,
  reply_text         TEXT,
  inbound_message_id TEXT NOT NULL,
  outbound_message_id TEXT,
  created_at         TEXT NOT NULL,
  deleted_at         TEXT
);
CREATE INDEX IF NOT EXISTS idx_telegram_messages_created_at ON telegram_messages(created_at);
CREATE INDEX IF NOT EXISTS idx_telegram_messages_chat_id ON telegram_messages(chat_id);

-- ============================================================
-- DEVELOPERS + API KEYS (ডেভেলপারস). Usage rows are never deleted.
-- ============================================================
CREATE TABLE IF NOT EXISTS developers (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL UNIQUE REFERENCES users(id),
  name            TEXT NOT NULL,
  mobile          TEXT NOT NULL,
  facebook_url    TEXT NOT NULL,
  other_links     TEXT,
  purpose         TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending',
  reject_reason   TEXT,
  max_keys        INTEGER,
  limit_month     INTEGER,
  limit_total     INTEGER,
  endpoint_limits TEXT,
  created_at      TEXT NOT NULL,
  approved_at     TEXT,
  updated_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_developers_status ON developers(status);

CREATE TABLE IF NOT EXISTS api_keys (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  developer_id INTEGER NOT NULL REFERENCES developers(id),
  name         TEXT NOT NULL,
  key_hash     TEXT UNIQUE,
  key_enc      TEXT,
  status       TEXT NOT NULL DEFAULT 'active',
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  ended_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_api_keys_dev ON api_keys(developer_id);

CREATE TABLE IF NOT EXISTS api_usage_day (
  day          TEXT NOT NULL,
  key_id       INTEGER NOT NULL,
  developer_id INTEGER NOT NULL,
  endpoint     TEXT NOT NULL,
  count        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, key_id, endpoint)
);
CREATE INDEX IF NOT EXISTS idx_api_usage_day_dev ON api_usage_day(developer_id);

CREATE TABLE IF NOT EXISTS api_usage_month (
  month        TEXT NOT NULL,
  developer_id INTEGER NOT NULL,
  endpoint     TEXT NOT NULL,
  count        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (month, developer_id, endpoint)
);
CREATE INDEX IF NOT EXISTS idx_api_usage_month_dev ON api_usage_month(developer_id);


INSERT OR IGNORE INTO resource_categories (id, name, sort_order) VALUES
  (1, 'Android App', 1), (2, 'iOS App', 2), (3, 'App', 3), (4, 'Website', 4),
  (5, 'Initiative', 5), (6, 'Club', 6), (7, 'Organization', 7), (8, 'অন্যান্য', 8);

INSERT OR IGNORE INTO external_sources (name, url, sort_order, category_id, show_in_seek, created_at, updated_at) VALUES
  ('BloodBag', 'https://www.bloodbag.app/new-blood-request', 1, 8, 1, datetime('now'), datetime('now'));

INSERT OR IGNORE INTO locations (id, parent_id, name, sort_order) VALUES
  (1, NULL, 'চট্টগ্রাম শহর', 1);
