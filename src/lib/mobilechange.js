// Changing an account's login mobile number (by the user or by an admin).
//
// What it does besides the update itself:
//  - keeps the previous two numbers on the account (users.mobile_history_json,
//    shown only to admins) with the date and who changed them, so a hijacked
//    account can be traced without writing full numbers into the activity log;
//  - ends every session of that account (session_version) - the caller gives
//    the person who changed their own number a fresh cookie;
//  - sends an SMS to the OLD number, so the real owner always learns about
//    it. It is a security notice: it ignores the user's SMS preferences and
//    the admin's per-type switches.
// Until arc/migration_mobile_history.sql is run the history is skipped and
// everything else still works.
import { nowIso } from "./util.js";
import { bumpSessionVersion } from "./authctx.js";
import { fillTemplate, smsVarsFromRow, sendNotificationSms } from "./sms.js";
import { logActivity } from "./activity.js";

export const DEFAULT_SMS_MOBILE_CHANGED = "({siteTitle}) আপনার একাউন্টের মোবাইল নাম্বার পরিবর্তন করা হয়েছে। আপনি না করে থাকলে এখনই যোগাযোগ করুন।";

export function parseMobileHistory(json) {
  try {
    const list = JSON.parse(json || "[]");
    return Array.isArray(list) ? list.slice(0, 2) : [];
  } catch {
    return [];
  }
}

// by: { kind: "self" } or { kind: "admin", name }
// Returns { newVersion } (null when the session_version column is missing).
export async function applyMobileChange(env, settings, user, newMobile, by) {
  const oldMobile = user.mobile;
  const history = [
    { mobile: oldMobile, changedAt: nowIso(), by: by.kind, byName: by.name || null },
    ...parseMobileHistory(user.mobile_history_json),
  ].slice(0, 2);
  try {
    await env.DB
      .prepare("UPDATE users SET mobile = ?, mobile_history_json = ?, updated_at = ? WHERE id = ?")
      .bind(newMobile, JSON.stringify(history), nowIso(), user.id)
      .run();
  } catch (e) {
    if (!/no such column/i.test(String((e && e.message) || e))) throw e;
    await env.DB.prepare("UPDATE users SET mobile = ?, updated_at = ? WHERE id = ?").bind(newMobile, nowIso(), user.id).run();
  }
  const newVersion = await bumpSessionVersion(env, user.id);

  // The old number is no longer a registered user, so no per-person SMS cap
  // applies to it; the request limits (password / OTP) bound how often this
  // can be triggered.
  try {
    const template = settings.sms_mobile_changed || DEFAULT_SMS_MOBILE_CHANGED;
    const message = fillTemplate(template, smsVarsFromRow(settings, null), settings);
    await sendNotificationSms(env.DB, settings, oldMobile, message);
  } catch {
    await logActivity(env.DB, { category: "system", actionText: "মোবাইল পরিবর্তনের নোটিশ এসএমএস পাঠানো যায়নি" });
  }
  return { newVersion };
}
