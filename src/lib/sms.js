import { logActivity } from "./activity.js";
import { settingBool, settingInt } from "./settings.js";
import { smsBlockedByUser } from "./msgprefs.js";

// Which SMS types count as "user-initiated" (the recipient's own action
// triggered it - they typed their number and asked for something) vs
// "system" (triggered by someone/something else - an admin, another
// user's call, or automation). Two separate daily caps apply per spec.
const USER_INITIATED_TYPES = new Set(["otp", "account_created_self"]);
// Everything else (account_created_import, password_reset_by_admin,
// eligibility_change_by_call, donation_reminder, or no typeKey at all) is
// treated as "system" by default.

function todayIsoDate() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

// Sends a plain SMS via the configured bulk-SMS gateway (bdbulksms.net /
// GreenSMS-compatible token API). Uses multipart FormData with fields:
// token, message, to - matching the provider's documented JS example.
//
// The gateway returns JSON: a single object for one recipient, or an array
// of objects when sending to multiple numbers. Each object looks like:
//   { "to": "+8801xxxxxxx", "message": "...", "status": "SENT", "statusmsg": "..." }
//   { "to": "+8801xxxxxxx", "message": "...", "status": "FAILED", "statusmsg": "..." }
async function sendViaGreenSms(apiKey, mobile, message) {
  const form = new FormData();
  form.set("token", apiKey);
  form.set("message", message);
  form.set("to", mobile);
  const res = await fetch("https://api.bdbulksms.net/api.php?json", {
    method: "POST",
    body: form,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`SMS পাঠাতে ব্যর্থ (${res.status}): ${text}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`অজানা রেসপন্স: ${text}`);
  }
  const entries = Array.isArray(parsed) ? parsed : [parsed];
  const success = entries.some((e) => String(e.status || "").toUpperCase() === "SENT");
  const failedMsgs = entries.filter((e) => String(e.status || "").toUpperCase() !== "SENT").map((e) => e.statusmsg || e.status);

  if (!success) {
    throw new Error(failedMsgs.length ? failedMsgs.join(" | ") : `অজানা রেসপন্স: ${text}`);
  }
  return { raw: text, entries };
}

// The variables EVERY SMS template can use. All of them are available in all
// templates (a variable is not tied to one particular SMS); one that has no
// meaningful value for the SMS being sent is simply empty. Keep this list in
// sync with the legend in the admin SMS settings page (public/js/views-admin.js).
//   siteTitle - the site name (always)
//   state     - the recipient's current donor availability, "ON" or "OFF"
//               (empty when the recipient is not a donor / not registered)
//   toggle    - the opposite of state: "OFF" when state is ON, else "ON"
//   otp       - the one-time code (only the OTP SMS has one)
//   password  - the new password (only account-created / import / reset SMS)
//   status    - the call outcome label (only the call-status SMS)
export const SMS_VARIABLES = ["siteTitle", "state", "toggle", "otp", "password", "status"];

// Builds the full variable set for one SMS to one recipient. Always returns
// every variable in SMS_VARIABLES (empty string when there is no value), so a
// template using any of them never shows a raw "{name}" to the recipient.
// `extra` carries the values the calling event knows (otp, password, status).
// state/toggle come from the recipient's CURRENT row, so callers should send
// the SMS after they have updated the donor's eligibility.
export async function buildSmsVars(db, settings, mobile, extra = {}) {
  let row = null;
  if (mobile) row = await db.prepare("SELECT is_donor, eligibility_status FROM users WHERE mobile = ? AND deleted = 0").bind(mobile).first();
  return smsVarsFromRow(settings, row, extra);
}

// Same as buildSmsVars but from a user row the caller already has (needs
// is_donor and eligibility_status), so batch senders need no extra query.
export function smsVarsFromRow(settings, row, extra = {}) {
  let state = "";
  let toggle = "";
  if (row && row.is_donor) {
    const on = row.eligibility_status === "on";
    state = on ? "ON" : "OFF";
    toggle = on ? "OFF" : "ON";
  }
  return { siteTitle: settings.site_title || "", state, toggle, otp: "", password: "", status: "", ...extra };
}

// Renders the template stored under settings[templateKey] for this recipient.
export async function renderSmsTemplate(db, settings, templateKey, mobile, extra = {}) {
  const vars = await buildSmsVars(db, settings, mobile, extra);
  return fillTemplate(settings[templateKey], vars, settings);
}

// Fills {placeholder} tokens in an SMS template. siteTitle is ALWAYS
// available regardless of what the caller passes (individual call sites
// used to forget to include it, which is why {siteTitle} sometimes showed
// up literally in sent messages) - explicit vars still win if a caller
// deliberately overrides it.
export function fillTemplate(template, vars, settings = null) {
  const merged = settings ? { siteTitle: settings.site_title || "", ...vars } : vars;
  return (template || "").replace(/\{(\w+)\}/g, (_, k) => (k in merged ? merged[k] : `{${k}}`));
}

// Checks the recipient's daily SMS cap (user-initiated or system,
// whichever `typeKey` maps to) and, if under the limit, atomically bumps
// the counter and returns {allowed:true}. If the stored counters are from
// a previous day (sms_count_date != today), they're lazily reset to 0
// first - this is a safety net alongside the scheduled daily reset job, so
// a request arriving right at midnight or if the scheduled job is ever
// delayed doesn't undercount against yesterday's totals.
// Also updates the recipient's highest-single-day-SMS record when this
// send makes their running today's-total exceed it.
async function checkAndBumpSmsLimit(db, settings, mobile, typeKey) {
  const isUserInitiated = typeKey && USER_INITIATED_TYPES.has(typeKey);
  const limitKey = isUserInitiated ? "sms_daily_limit_user_initiated" : "sms_daily_limit_system";
  const countCol = isUserInitiated ? "sms_user_initiated_count" : "sms_system_count";
  const overrideCol = isUserInitiated ? "sms_user_initiated_limit_override" : "sms_system_limit_override";
  const limit = settingInt(settings, limitKey, 3);
  const today = todayIsoDate();

  const user = await db.prepare(`SELECT id, ${countCol} as cnt, sms_count_date, ${overrideCol} as override_limit FROM users WHERE mobile = ?`).bind(mobile).first();
  if (!user) return { allowed: true, isUserInitiated }; // not a registered user (e.g. a number typed into a form pre-signup) - no cap applies

  const currentCount = user.sms_count_date === today ? user.cnt : 0;
  const effectiveLimit = Number.isFinite(user.override_limit) && user.override_limit !== null ? user.override_limit : limit;

  if (currentCount >= effectiveLimit) {
    return { allowed: false, isUserInitiated };
  }

  const otherCol = isUserInitiated ? "sms_system_count" : "sms_user_initiated_count";
  // One statement bumps the counter and returns the new totals (fewer D1
  // queries per SMS, which matters for the Free plan's per-run limit).
  let fresh;
  if (user.sms_count_date !== today) {
    // Date rolled over - reset BOTH counters together so they stay in sync
    // with sms_count_date, not just the one being incremented.
    fresh = await db
      .prepare(`UPDATE users SET ${countCol} = 1, ${otherCol} = 0, sms_count_date = ? WHERE id = ? RETURNING sms_user_initiated_count, sms_system_count, sms_highest_daily_count`)
      .bind(today, user.id)
      .first();
  } else {
    fresh = await db
      .prepare(`UPDATE users SET ${countCol} = ${countCol} + 1 WHERE id = ? RETURNING sms_user_initiated_count, sms_system_count, sms_highest_daily_count`)
      .bind(user.id)
      .first();
  }

  return { allowed: true, isUserInitiated };
}

// ---------------------------------------------------------------------
// Batch sending: many different messages in ONE call to the gateway
// (POST https://api.bdbulksms.net/api.php?json with
//  { token, smsdata: [{ to, message }, ...] } -> [{ to, status, statusmsg }, ...]).
// Use this anywhere several SMS go out at once, instead of one request each:
// the Cloudflare Free plan allows only ~50 subrequests per run.
// ---------------------------------------------------------------------

// 01XXXXXXXXX -> 8801XXXXXXXXX (the format the gateway documents).
export function toGatewayNumber(mobile) {
  const d = String(mobile).replace(/\D/g, "");
  return d.startsWith("88") ? d : d.startsWith("0") ? "88" + d : "880" + d;
}
// "+8801749139144" (as the gateway echoes it) -> 01749139144
export function fromGatewayNumber(to) {
  const d = String(to).replace(/\D/g, "");
  return d.length >= 11 ? "0" + d.slice(-10) : d;
}

// One gateway call for a whole list. Returns one { mobile, sent, statusmsg }
// per ENTRY, in order. Throws only when the whole call failed (HTTP error,
// unreadable reply); a bad individual number just comes back as sent:false.
export async function sendBulkViaGreenSms(apiKey, entries) {
  const res = await fetch("https://api.bdbulksms.net/api.php?json", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: apiKey, smsdata: entries.map((e) => ({ to: toGatewayNumber(e.mobile), message: e.message })) }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`SMS পাঠাতে ব্যর্থ (${res.status}): ${text}`);
  let parsed;
  try { parsed = JSON.parse(text); } catch { throw new Error(`অজানা রেসপন্স: ${text}`); }
  const arr = Array.isArray(parsed) ? parsed : [parsed];
  const byNumber = new Map();
  for (const r of arr) byNumber.set(fromGatewayNumber(r.to), r);
  return entries.map((e) => {
    const r = byNumber.get(e.mobile);
    if (!r) return { mobile: e.mobile, sent: false, statusmsg: "গেটওয়ের রেসপন্সে এই নাম্বার নেই" };
    return { mobile: e.mobile, sent: String(r.status || "").toUpperCase() === "SENT", statusmsg: r.statusmsg || r.status || "" };
  });
}

// Records the outcome of real gateway sends: +1 on users.sms_total_sent for
// each number that got an SMS (all types, OTP and the stop notice included)
// and the daily site counters shown on the SMS analytics page. One D1 batch =
// one subrequest, and any failure here is swallowed: statistics must never
// break a send.
async function recordSmsOutcome(db, typeKey, sentMobiles, failedCount) {
  try {
    const type = typeKey || "other";
    const stmts = [];
    for (let i = 0; i < sentMobiles.length; i += 90) {
      const chunk = sentMobiles.slice(i, i + 90);
      stmts.push(db.prepare(`UPDATE users SET sms_total_sent = sms_total_sent + 1 WHERE mobile IN (${chunk.map(() => "?").join(",")})`).bind(...chunk));
    }
    const rows = [];
    if (sentMobiles.length) rows.push(["sms_sent", sentMobiles.length], [`sms_sent:${type}`, sentMobiles.length]);
    if (failedCount) rows.push(["sms_failed", failedCount], [`sms_failed:${type}`, failedCount]);
    if (rows.length) {
      stmts.push(
        db
          .prepare(`INSERT INTO stat_counters (day, key, count) VALUES ${rows.map(() => "(date('now'), ?, ?)").join(",")} ON CONFLICT(day, key) DO UPDATE SET count = count + excluded.count`)
          .bind(...rows.flat())
      );
    }
    if (stmts.length) await db.batch(stmts);
  } catch {
    /* statistics only */
  }
}

// Adds 1 to sms_notification_count for these numbers (the "stop SMS notice"
// counter), in chunks that respect D1's 100-parameter limit.
async function bumpNotificationCounts(db, mobiles) {
  for (let i = 0; i < mobiles.length; i += 90) {
    const chunk = mobiles.slice(i, i + 90);
    await db.prepare(`UPDATE users SET sms_notification_count = sms_notification_count + 1 WHERE mobile IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).run();
  }
}

// Batch version of sendNotificationSms. `entries` = [{ mobile, message }].
// Applies the same rules per recipient (admin on/off for the type, the
// person's own preferences, optionally the daily cap) and then sends everything
// that is left in ONE gateway call. Returns { results: [{ mobile, sent, reason }], sentCount }.
//   typeKey           - same meaning as for sendNotificationSms
//   enforceDailyLimit - false for deliberate admin campaigns (promotional bulk)
//   rows              - optional Map(mobile -> { id, message_prefs }) if the caller already loaded them
export async function sendNotificationSmsBatch(db, settings, entries, typeKey = null, { enforceDailyLimit = true, rows = null, actor = null } = {}) {
  const results = new Map();
  const mark = (mobile, sent, reason) => results.set(mobile, { mobile, sent, reason });
  if (!entries.length) return { results: [], sentCount: 0 };

  if (typeKey && !settingBool(settings, `sms_enabled_${typeKey}`, true)) {
    entries.forEach((e) => mark(e.mobile, false, "type_disabled"));
    await logActivity(db, { category: "system", actionText: `SMS পাঠানো হয়নি (এডমিন কর্তৃক "${typeKey}" ধরনের এসএমএস বন্ধ রাখা হয়েছে): ${entries.length} জন` });
    return { results: entries.map((e) => results.get(e.mobile)), sentCount: 0 };
  }

  // The person's own choices.
  let prefRows = rows;
  if (!prefRows) {
    prefRows = new Map();
    if (typeKey && typeKey !== "otp") {
      const mobiles = entries.map((e) => e.mobile);
      for (let i = 0; i < mobiles.length; i += 90) {
        const chunk = mobiles.slice(i, i + 90);
        const { results: found } = await db.prepare(`SELECT id, mobile, message_prefs FROM users WHERE deleted = 0 AND mobile IN (${chunk.map(() => "?").join(",")})`).bind(...chunk).all();
        for (const r of found) prefRows.set(r.mobile, r);
      }
    }
  }

  const toSend = [];
  for (const e of entries) {
    const r = prefRows.get(e.mobile);
    if (r && smsBlockedByUser(r.message_prefs, typeKey)) { mark(e.mobile, false, "user_opted_out"); continue; }
    if (enforceDailyLimit) {
      const lim = await checkAndBumpSmsLimit(db, settings, e.mobile, typeKey);
      if (!lim.allowed) { mark(e.mobile, false, "over_limit"); continue; }
    }
    toSend.push(e);
  }

  if (toSend.length) {
    const apiKey = settings.greensms_api_key;
    if (!apiKey) {
      toSend.forEach((e) => mark(e.mobile, false, "no_api_key"));
      await logActivity(db, { category: "system", actionText: `SMS পাঠানো যায়নি (GreenSMS API Key সেট করা নেই): ${toSend.length} জন` });
    } else {
      try {
        const out = await sendBulkViaGreenSms(apiKey, toSend);
        out.forEach((o) => mark(o.mobile, o.sent, o.sent ? null : o.statusmsg));
      } catch (e) {
        const detail = String(e.message || e);
        toSend.forEach((x) => mark(x.mobile, false, detail));
      }
    }
  }

  const list = entries.map((e) => results.get(e.mobile));
  const sentMobiles = list.filter((r) => r.sent).map((r) => r.mobile);
  await recordSmsOutcome(db, typeKey, sentMobiles, list.filter((r) => !r.sent && r.reason !== "user_opted_out" && r.reason !== "type_disabled" && r.reason !== "over_limit" && r.reason !== "no_api_key").length);
  if (sentMobiles.length && typeKey && typeKey !== "otp" && typeKey !== "stop_notice") await bumpNotificationCounts(db, sentMobiles);
  const failed = list.filter((r) => !r.sent && r.reason !== "user_opted_out");
  await logActivity(db, {
    actorUser: actor,
    category: actor ? "admin" : "system",
    actionText: `ব্যাচ SMS${typeKey ? ` (${typeKey})` : ""}: ${sentMobiles.length} জনকে পাঠানো হয়েছে, ${list.filter((r) => r.reason === "user_opted_out").length} জন বন্ধ রেখেছেন, ${failed.length} জনকে যায়নি${failed.length ? " (" + failed.slice(0, 5).map((f) => `${f.mobile}: ${f.reason}`).join("; ") + (failed.length > 5 ? "…" : "") + ")" : ""}`,
  });
  return { results: list, sentCount: sentMobiles.length };
}

// Generic notification SMS (account created, password reset, etc).
// `typeKey`, when provided, is checked against the admin's per-type on/off
// toggle (settings.sms_enabled_<typeKey>, default on) before sending -
// letting the admin panel turn specific SMS categories off without
// touching the GreenSMS API key itself. Every outcome (sent, skipped
// because the type is off, skipped because no API key is set, or failed)
// is logged to the Activity Log, per spec "All SMS should be logged".
export async function sendNotificationSms(db, settings, mobile, message, typeKey = null) {
  if (typeKey && !settingBool(settings, `sms_enabled_${typeKey}`, true)) {
    await logActivity(db, {
      category: "system",
      actionText: `SMS পাঠানো হয়নি (এডমিন কর্তৃক "${typeKey}" ধরনের এসএমএস বন্ধ রাখা হয়েছে): ${mobile}`,
    });
    return { sent: false, reason: "type_disabled" };
  }

  // The recipient's own choice. Checked before the daily cap, so an SMS the
  // person turned off is skipped silently: it does not use up any of their
  // daily limit and is not logged as a send. Test sends (no typeKey) and OTP
  // are never blocked.
  let recipient = null;
  if (typeKey && typeKey !== "otp") {
    recipient = await db.prepare("SELECT id, message_prefs FROM users WHERE mobile = ? AND deleted = 0").bind(mobile).first();
    if (recipient && smsBlockedByUser(recipient.message_prefs, typeKey)) {
      return { sent: false, reason: "user_opted_out" };
    }
  }

  // Daily SMS cap - checked BEFORE actually sending, so a number that's
  // already at its limit never gets another message regardless of how
  // many different features try to notify it in the same day.
  const limitCheck = await checkAndBumpSmsLimit(db, settings, mobile, typeKey);
  if (!limitCheck.allowed) {
    await logActivity(db, {
      category: "sms over limit",
      actionText: `SMS পাঠানো হয়নি (দৈনিক ${limitCheck.isUserInitiated ? "ইউজার-উদ্যোগী" : "সিস্টেম"} লিমিট শেষ): ${mobile}`,
    });
    return { sent: false, reason: "over_limit" };
  }

  const apiKey = settings.greensms_api_key;
  if (!apiKey) {
    await logActivity(db, {
      category: "system",
      actionText: `SMS পাঠানো যায়নি (GreenSMS API Key সেট করা নেই): ${mobile}`,
    });
    return { sent: false, reason: "no_api_key" };
  }
  try {
    const result = await sendViaGreenSms(apiKey, mobile, message);
    await logActivity(db, {
      category: "system",
      actionText: `SMS পাঠানো হয়েছে${typeKey ? ` (${typeKey})` : ""}: ${mobile}`,
    });
    await recordSmsOutcome(db, typeKey, [mobile], 0);
    if (recipient && typeKey !== "stop_notice") await countSmsAndMaybeSendStopNotice(db, settings, mobile, recipient.id);
    return { sent: true, raw: result.raw };
  } catch (e) {
    const detail = String(e.message || e);
    await recordSmsOutcome(db, typeKey, [], 1);
    await logActivity(db, {
      category: "system",
      actionText: `SMS পাঠাতে ব্যর্থ: ${mobile} - ${detail}`,
    });
    return { sent: false, reason: detail };
  }
}

// Counts one more SMS for this person (everything except OTP and the stop
// notice itself). Every X SMS (admin setting, default 20) they also get ONE
// extra SMS telling them how to stop all SMS. The notice is not counted, and
// it is only marked as sent when it really went out, so if the daily limit
// blocks it, it is simply tried again with the next SMS.
async function countSmsAndMaybeSendStopNotice(db, settings, mobile, userId) {
  const row = await db
    .prepare("UPDATE users SET sms_notification_count = sms_notification_count + 1 WHERE id = ? RETURNING sms_notification_count AS total, sms_notice_last_total AS last_total")
    .bind(userId)
    .first();
  const threshold = settingInt(settings, "sms_stop_notice_threshold", 20);
  if (!row || threshold <= 0 || !settings.sms_stop_notice) return;
  if (!settingBool(settings, "sms_enabled_stop_notice", true)) return;
  if (row.total - row.last_total < threshold) return;
  const msg = await renderSmsTemplate(db, settings, "sms_stop_notice", mobile);
  const r = await sendNotificationSms(db, settings, mobile, msg, "stop_notice");
  if (r.sent) {
    await db.prepare("UPDATE users SET sms_notice_last_total = ? WHERE id = ?").bind(row.total, userId).run();
    // The same notice on Telegram (how to stop SMS from there), for a connected person.
    const u = await db.prepare("SELECT * FROM users WHERE id = ? AND telegram_chat_id IS NOT NULL").bind(userId).first();
    if (u) {
      const { sendTelegramToUser } = await import("./telegramMessages.js");
      await sendTelegramToUser({ DB: db }, settings, u, "stop_notice");
    }
  }
}

// OTP-specific send flow implementing the admin-configurable behaviour:
//  1) Manual OTP set (settings.manual_otp non-empty) -> that fixed code is
//     valid everywhere; nothing is actually sent, nothing is logged.
//  2) Manual OTP empty + Test Mode on -> a random OTP is generated and
//     stored, but instead of sending real SMS it is written to the
//     Activity Log so admins/testers can read it.
//  3) Manual OTP empty + Test Mode off -> real OTP generated, stored, and
//     sent via GreenSMS using the configured sms_otp template (subject to
//     the sms_enabled_otp on/off toggle).
// Returns { mode, code } - code is null when a real SMS was dispatched
// (caller should NOT reveal it), and non-null in manual/test modes only
// for internal bookkeeping (still never returned to the client response).
export async function dispatchOtp(db, settings, mobile, code) {
  const manual = (settings.manual_otp || "").trim();
  if (manual) {
    return { mode: "manual" }; // verification will compare against settings.manual_otp directly
  }
  const testMode = settings.otp_test_mode === "1" || settings.otp_test_mode === "true";
  if (testMode) {
    await logActivity(db, {
      category: "system",
      actionText: `[OTP টেস্ট মোড] ${mobile} এর জন্য OTP: ${code}`,
    });
    return { mode: "test" };
  }
  const message = await renderSmsTemplate(db, settings, "sms_otp", mobile, { otp: code });
  const result = await sendNotificationSms(db, settings, mobile, message, "otp");
  if (result.reason === "over_limit") {
    // Distinct from a generic send failure - the frontend shows the
    // admin-configurable "call us" message under the OTP input for this
    // case specifically, rather than a plain "couldn't send OTP" error.
    return { mode: "live", sent: false, overLimit: true, overLimitMessage: settings.sms_over_limit_otp_message || "আপনার দৈনিক এসএমএস লিমিট শেষ হয়েছে। 01883-600680 নাম্বারে কল করুন" };
  }
  return { mode: "live", sent: result.sent };
}
