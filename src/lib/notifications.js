// In-app notification history (the More page). Only the newest
// MAX_NOTIFICATIONS per user are kept.
import { maskMobile } from "./util.js";

export const MAX_NOTIFICATIONS = 10;

// "Someone is about to call you": written when a patient reveals a donor's
// number. A is the caller's name, falling back to their username.
export async function addCallAlert(env, settings, requester, donorId) {
  const who = (requester.name || "").trim() || (requester.username_display || "").trim() || "একজন";
  const caller = `${who} (${maskMobile(requester.mobile, settings)})`;
  await addNotification(env.DB, donorId, "call_alert", `${caller} কিছুক্ষণের মধ্যে আপনাকে কল করতে পারেন।`);
  // Same alert on Telegram, if the donor is connected (one query for them).
  const donor = await env.DB.prepare("SELECT * FROM users WHERE id = ? AND telegram_chat_id IS NOT NULL").bind(donorId).first();
  if (donor) {
    const { sendTelegramToUser } = await import("./telegramMessages.js");
    await sendTelegramToUser(env, settings, donor, "call_alert", { caller });
  }
}

export async function addNotification(db, userId, kind, text) {
  if (!userId || !text) return;
  await db.prepare("INSERT INTO notifications (user_id, kind, text) VALUES (?, ?, ?)").bind(userId, kind, text).run();
  await db
    .prepare("DELETE FROM notifications WHERE user_id = ? AND id NOT IN (SELECT id FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT ?)")
    .bind(userId, userId, MAX_NOTIFICATIONS)
    .run();
}

// ---------------------------------------------------------------------
// "Update your last donation date" reminder. It is an ordinary stored
// notification (kind "date_reminder"): it shows on the home page and on the
// notifications page, can be dismissed (stays in the history), and is removed
// by "Clear all" like any other.
//
// When a new one is created: a donor has none yet, and the reminder is not
// being held back by an earlier dismissal. A dismissal (or Clear all) holds it
// back for DATE_CHIP_HIDE_DAYS days, unless the donation date changes, which
// brings it back at once. The held-back state lives in users.date_chip_dismissed_*.
// ---------------------------------------------------------------------
export const DATE_CHIP_HIDE_DAYS = 30;
const BN_MONTHS = ["জানুয়ারি", "ফেব্রুয়ারি", "মার্চ", "এপ্রিল", "মে", "জুন", "জুলাই", "আগষ্ট", "সেপ্টেম্বর", "অক্টোবর", "নভেম্বর", "ডিসেম্বর"];
const toBn = (v) => String(v).replace(/\d/g, (d) => "০১২৩৪৫৬৭৮৯"[d]);

export function dateChipVisible(user) {
  if (!user.date_chip_dismissed_at) return true;
  const current = user.last_donation_date || "";
  if ((user.date_chip_dismissed_date || "") !== current) return true;
  const dismissed = new Date(user.date_chip_dismissed_at.replace(" ", "T") + "Z").getTime();
  if (!Number.isFinite(dismissed)) return true;
  return Date.now() - dismissed >= DATE_CHIP_HIDE_DAYS * 86400 * 1000;
}

// "2026-11-05" -> "০৫ নভেম্বর ২০২৬"
export function bnDate(iso) {
  const [y, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return `${toBn(String(d).padStart(2, "0"))} ${BN_MONTHS[m - 1]} ${toBn(y)}`;
}

// A UTC timestamp ("2026-11-05 14:30:00") shown in Dhaka time: "০৫ নভেম্বর ২০২৬, ০৮:৩০ PM"
export function bnDhakaDateTime(utc) {
  const d = new Date(String(utc).replace(" ", "T") + "Z");
  if (!Number.isFinite(d.getTime())) return String(utc);
  const dh = new Date(d.getTime() + 6 * 3600 * 1000);
  const h = dh.getUTCHours();
  const hh = String(h % 12 || 12).padStart(2, "0");
  return `${bnDate(dh.toISOString().slice(0, 10))}, ${toBn(hh)}:${toBn(String(dh.getUTCMinutes()).padStart(2, "0"))} ${h >= 12 ? "PM" : "AM"}`;
}

export function dateReminderText(lastDonationDate) {
  if (!lastDonationDate) return "সর্বশেষ রক্তদানের তারিখ আপডেট করতে ক্লিক করুন";
  return `আপনার সর্বশেষ রক্তদানের তারিখ: ${bnDate(lastDonationDate)}`;
}

// Makes sure a donor has the reminder when they should (see above). Cheap: one
// query when nothing needs doing. Call before listing a donor's notifications.
export async function ensureDateReminder(db, user) {
  if (!user || !user.is_donor || user.deleted) return;
  if (!dateChipVisible(user)) return;
  const text = dateReminderText(user.last_donation_date);
  const existing = await db
    .prepare("SELECT id, text FROM notifications WHERE user_id = ? AND kind = 'date_reminder' AND dismissed_at IS NULL ORDER BY id DESC LIMIT 1")
    .bind(user.id)
    .first();
  if (!existing) await addNotification(db, user.id, "date_reminder", text);
  else if (existing.text !== text) await db.prepare("UPDATE notifications SET text = ? WHERE id = ?").bind(text, existing.id).run();
}

// Holds the reminder back (dismissed or cleared) for the current date value.
export async function holdBackDateReminder(db, user) {
  await db
    .prepare("UPDATE users SET date_chip_dismissed_at = datetime('now'), date_chip_dismissed_date = ? WHERE id = ?")
    .bind(user.last_donation_date || "", user.id)
    .run();
}

// ---------------------------------------------------------------------
// Home page stack: at most HOME_STACK_MAX undismissed notifications (newest
// first, any kind except call_outcome, which has its own banner). `more` is
// how many further undismissed ones exist.
// ---------------------------------------------------------------------
export const HOME_STACK_MAX = 3;

export async function homeNotifications(db, userId) {
  const { results } = await db
    .prepare("SELECT id, kind, text, created_at FROM notifications WHERE user_id = ? AND dismissed_at IS NULL AND kind != 'call_outcome' ORDER BY id DESC LIMIT ?")
    .bind(userId, HOME_STACK_MAX + 1 + MAX_NOTIFICATIONS)
    .all();
  return { notifications: results.slice(0, HOME_STACK_MAX), more: Math.max(0, results.length - HOME_STACK_MAX) };
}
