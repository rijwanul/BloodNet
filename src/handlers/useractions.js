// Admin actions from the "বিস্তারিত" popup: availability, last donation date
// and the one-time password rollback. All need manage_users, none can touch
// the root account unless the root admin does it, and every one is written
// to the activity log. The donor gets an in-app notice for availability and
// donation-date changes made for them.
import { ok, err, readJson, nowIso } from "../lib/util.js";
import { getSettings, settingInt } from "../lib/settings.js";
import { logActivity } from "../lib/activity.js";
import { addNotification } from "../lib/notifications.js";
import { bumpSessionVersion } from "../lib/authctx.js";
import { PASSWORD_ROLLBACK_DAYS, rollbackInfo } from "../lib/password.js";
import { fillTemplate, smsVarsFromRow, sendNotificationSms } from "../lib/sms.js";
import { sendTelegramToUser } from "../lib/telegramMessages.js";
import { requirePerm } from "./admin.js";

export const DEFAULT_SMS_PASSWORD_ROLLBACK = "({siteTitle}) আপনার পাসওয়ার্ড আগের পাসওয়ার্ডে ফিরিয়ে দেওয়া হয়েছে। আপনি না চেয়ে থাকলে এখনই যোগাযোগ করুন।";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const todayUtc = () => new Date().toISOString().slice(0, 10);

async function loadTarget(request, env, idStr) {
  const { user: admin, resp } = await requirePerm(request, env, "manage_users");
  if (resp) return { resp };
  const id = parseInt(idStr, 10);
  const target = id ? await env.DB.prepare("SELECT * FROM users WHERE id = ? AND deleted = 0").bind(id).first() : null;
  if (!target) return { resp: err("ইউজার পাওয়া যায়নি", 404) };
  if (target.is_root_admin && !admin.is_root_admin) return { resp: err("রুট অ্যাডমিন পরিবর্তন করার অনুমতি নেই", 403) };
  return { admin, target };
}

// POST /api/admin/users/:id/availability  { action: "on" | "off" | "snooze", until?: "YYYY-MM-DD" }
export async function handleUserAvailability(request, env, idStr) {
  const { admin, target, resp } = await loadTarget(request, env, idStr);
  if (resp) return resp;
  if (!target.is_donor) return err("এই ইউজার ডোনার মোডে নেই");
  const body = await readJson(request);
  const now = nowIso();
  let summary;
  let notice;
  if (body.action === "on") {
    await env.DB
      .prepare("UPDATE users SET eligibility_status = 'on', eligibility_snooze_until = NULL, eligibility_snooze_reason = NULL, pending_donation_prompt = 0, eligibility_off_since = NULL, eligibility_reopen_note_sent_at = NULL, eligibility_reminder_count = 0, still_on_due_at = NULL, still_on_count = 0, on_since = NULL, wake_sms_pending = 0, updated_at = ? WHERE id = ?")
      .bind(now, target.id)
      .run();
    summary = "চালু";
    notice = "এডমিন আপনার এভেইলেবিলিটি চালু করেছেন।";
  } else if (body.action === "off") {
    await env.DB
      .prepare("UPDATE users SET eligibility_status = 'off', eligibility_snooze_until = NULL, eligibility_snooze_reason = ?, eligibility_off_since = ?, eligibility_reopen_note_sent_at = NULL, eligibility_reminder_count = 0, still_on_due_at = NULL, still_on_count = 0, on_since = NULL, wake_sms_pending = 0, updated_at = ? WHERE id = ?")
      .bind("এডমিন কর্তৃক বন্ধ", now, now, target.id)
      .run();
    summary = "বন্ধ (যতদিন না চালু করা হয়)";
    notice = "এডমিন আপনার এভেইলেবিলিটি বন্ধ করেছেন। আপনি নিজে আবার চালু করতে পারবেন।";
  } else if (body.action === "snooze") {
    const until = String(body.until || "");
    if (!ISO_DATE.test(until) || Number.isNaN(Date.parse(until))) return err("সঠিক তারিখ দিন");
    const maxDate = new Date(Date.now() + 730 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    if (until <= todayUtc()) return err("ভবিষ্যতের একটি তারিখ দিন");
    if (until > maxDate) return err("তারিখ সর্বোচ্চ ২ বছরের মধ্যে হতে হবে");
    await env.DB
      .prepare("UPDATE users SET eligibility_status = 'snoozed', eligibility_snooze_until = ?, eligibility_snooze_reason = ?, updated_at = ? WHERE id = ?")
      .bind(`${until} 00:00:00`, "এডমিন কর্তৃক তারিখ পর্যন্ত স্থগিত", now, target.id)
      .run();
    summary = `${until} পর্যন্ত স্থগিত`;
    notice = `এডমিন আপনার এভেইলেবিলিটি ${until} পর্যন্ত স্থগিত করেছেন।`;
  } else {
    return err("Invalid action");
  }
  await addNotification(env.DB, target.id, "admin_change", notice);
  await logActivity(env.DB, { actorUser: admin, category: "admin", actionText: `এভেইলেবিলিটি পরিবর্তন: {{u:${target.id}}} -> ${summary}` });
  return ok({ updated: true, summary });
}

// POST /api/admin/users/:id/last-donation  { date: "YYYY-MM-DD" | null }
export async function handleUserLastDonation(request, env, idStr) {
  const { admin, target, resp } = await loadTarget(request, env, idStr);
  if (resp) return resp;
  const body = await readJson(request);
  const date = body.date ? String(body.date) : null;
  if (date) {
    if (!ISO_DATE.test(date) || Number.isNaN(Date.parse(date))) return err("সঠিক তারিখ দিন");
    if (date > todayUtc()) return err("ভবিষ্যতের তারিখ দেওয়া যাবে না");
    if (date < "1960-01-01") return err("সঠিক তারিখ দিন");
  }
  await env.DB
    .prepare("UPDATE users SET last_donation_date = ?, eligibility_reopen_note_sent_at = NULL, updated_at = ? WHERE id = ?")
    .bind(date, nowIso(), target.id)
    .run();
  await addNotification(env.DB, target.id, "admin_change", date ? `এডমিন আপনার শেষ রক্তদানের তারিখ ${date} করেছেন।` : "এডমিন আপনার শেষ রক্তদানের তারিখ মুছে দিয়েছেন।");
  await logActivity(env.DB, { actorUser: admin, category: "admin", actionText: `শেষ রক্তদানের তারিখ পরিবর্তন: {{u:${target.id}}} -> ${date || "মুছে দেওয়া হয়েছে"}` });
  return ok({ updated: true, date });
}

// POST /api/admin/users/:id/password-rollback  { requireChange?: boolean }
// Restores the password the user had before their latest change - once, and
// only within PASSWORD_ROLLBACK_DAYS days. Ends every session, tells the user
// by SMS (a security notice, not switchable off) and Telegram. Only the root
// admin can do it for an admin account; nobody does it for themselves.
export async function handleUserPasswordRollback(request, env, idStr) {
  const { admin, target, resp } = await loadTarget(request, env, idStr);
  if (resp) return resp;
  if (target.is_root_admin) return err("রুট এডমিনের পাসওয়ার্ড রোলব্যাক করা যাবে না", 403);
  if (target.id === admin.id) return err("নিজের পাসওয়ার্ড এখান থেকে ফেরানো যাবে না", 403);
  if (target.is_admin && !admin.is_root_admin) return err("এডমিনের পাসওয়ার্ড শুধু রুট এডমিন ফেরাতে পারবেন", 403);
  const info = rollbackInfo(target);
  if (!info.available) return err(`ফিরিয়ে দেওয়ার মতো পাসওয়ার্ড নেই (পরিবর্তনের পর ${PASSWORD_ROLLBACK_DAYS} দিনের মধ্যে, একবারই)`);
  const body = await readJson(request);
  await env.DB
    .prepare("UPDATE users SET password_hash = prev_password_hash, prev_password_hash = NULL, prev_password_at = NULL, must_change_password = ?, updated_at = ? WHERE id = ? AND prev_password_hash IS NOT NULL")
    .bind(body.requireChange ? 1 : 0, nowIso(), target.id)
    .run();
  await bumpSessionVersion(env, target.id);
  const settings = await getSettings(env.DB);
  try {
    const message = fillTemplate(DEFAULT_SMS_PASSWORD_ROLLBACK, smsVarsFromRow(settings, null), settings);
    await sendNotificationSms(env.DB, settings, target.mobile, message);
    await sendTelegramToUser(env, settings, target, "password_changed");
  } catch {
    await logActivity(env.DB, { category: "system", actionText: "পাসওয়ার্ড রোলব্যাকের নোটিশ পাঠানো যায়নি" });
  }
  await logActivity(env.DB, { actorUser: admin, category: "admin", actionText: `পাসওয়ার্ড আগের অবস্থায় ফিরিয়েছেন: {{u:${target.id}}}${body.requireChange ? " (নতুন পাসওয়ার্ড বাধ্যতামূলক)" : ""}` });
  return ok({ rolledBack: true });
}
