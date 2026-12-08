// The donor-availability actions, shared by the website and the Telegram bot so
// both behave identically (same columns, same resets).
import { nowIso } from "./util.js";
import { logActivity } from "./activity.js";
import { getSettings } from "./settings.js";

const DHAKA_OFFSET_MINUTES = 6 * 60; // GMT+6, no DST

// Today's date in Dhaka, as YYYY-MM-DD.
export function dhakaToday() {
  return new Date(Date.now() + DHAKA_OFFSET_MINUTES * 60 * 1000).toISOString().slice(0, 10);
}

const SNOOZE_PRESETS = {
  // "আজকের জন্য বন্ধ" means end of today in Dhaka local time, not UTC -
  // the Worker runtime's Date object is always UTC, so end-of-day has to
  // be computed by shifting into Dhaka's wall-clock day first.
  today: () => {
    const now = new Date();
    const dhakaNow = new Date(now.getTime() + DHAKA_OFFSET_MINUTES * 60 * 1000);
    dhakaNow.setUTCHours(23, 59, 59, 0);
    return new Date(dhakaNow.getTime() - DHAKA_OFFSET_MINUTES * 60 * 1000);
  },
  "2h": () => new Date(Date.now() + 2 * 3600 * 1000),
  "6h": () => new Date(Date.now() + 6 * 3600 * 1000),
};
const utcString = (d) => d.toISOString().replace("T", " ").slice(0, 19);

// action: "on" | "off". For "off", snoozeType: "today_off" | "2h" | "6h" |
// "until_date" (needs snoozeDate YYYY-MM-DD) | anything else = until the
// donor turns it on themselves. Returns { ok, status: "on"|"off"|"snoozed",
// label, until } or { ok: false, error }.
export async function applyEligibility(env, user, { action, snoozeType, snoozeDate }, via = "") {
  const where = via ? ` (${via})` : "";
  if (action === "on") {
    await env.DB
      .prepare("UPDATE users SET eligibility_status = 'on', eligibility_snooze_until = NULL, eligibility_snooze_reason = NULL, pending_donation_prompt = 0, eligibility_off_since = NULL, eligibility_reopen_note_sent_at = NULL, eligibility_reminder_count = 0, still_on_due_at = NULL, still_on_count = 0, on_since = NULL, wake_sms_pending = 0, updated_at = ? WHERE id = ?")
      .bind(nowIso(), user.id)
      .run();
    await logActivity(env.DB, { actorUser: user, category: "settings", actionText: `নিজের এলিজিবিলিটি চালু করেছেন${where}` });
    return { ok: true, status: "on" };
  }
  if (action !== "off") return { ok: false, error: "Invalid action" };

  let until = null;
  let label = "";
  if (snoozeType === "today_off") {
    label = "আজকের জন্য বন্ধ";
    until = utcString(SNOOZE_PRESETS.today());
  } else if (snoozeType === "2h" || snoozeType === "6h") {
    label = snoozeType === "2h" ? "২ঘন্টার জন্য স্থগিত" : "৬ ঘন্টার জন্য স্থগিত";
    until = utcString(SNOOZE_PRESETS[snoozeType]());
  } else if (snoozeType === "until_date") {
    if (!snoozeDate) return { ok: false, error: "তারিখ নির্বাচন করুন" };
    label = "তারিখ পর্যন্ত স্থগিত";
    // Stored as a UTC timestamp (like every other snooze value and how the wake
    // check compares against datetime('now')), not a timezone-naive local midnight.
    until = utcString(new Date(`${snoozeDate}T00:00:00`));
  }
  if (until) {
    await env.DB
      .prepare("UPDATE users SET eligibility_status = 'snoozed', eligibility_snooze_until = ?, eligibility_snooze_reason = ?, updated_at = ? WHERE id = ?")
      .bind(until, label, nowIso(), user.id)
      .run();
  } else {
    // 'যতদিন আমি নিজে চালু না করি' - indefinite, no auto wake. eligibility_off_since
    // stamps this deliberate choice; the reopen reminders are measured from it.
    label = "যতদিন না নিজে চালু করেন";
    await env.DB
      .prepare("UPDATE users SET eligibility_status = 'off', eligibility_snooze_until = NULL, eligibility_snooze_reason = ?, eligibility_off_since = ?, eligibility_reopen_note_sent_at = NULL, eligibility_reminder_count = 0, still_on_due_at = NULL, still_on_count = 0, on_since = NULL, wake_sms_pending = 0, updated_at = ? WHERE id = ?")
      .bind(label, nowIso(), nowIso(), user.id)
      .run();
  }
  await logActivity(env.DB, { actorUser: user, category: "settings", actionText: `নিজের এলিজিবিলিটি বন্ধ/স্থগিত করেছেন (${label})${where}` });
  return { ok: true, status: until ? "snoozed" : "off", label, until };
}

// Adds a donation and applies the wait period: the donor is paused until the
// donation date plus the site's wait timeline; if that is already over (an old
// date) they are simply ON. Returns { onNow, until }.
export async function recordDonation(env, user, { date, hospitalName }, via = "") {
  const settings = await getSettings(env.DB);
  const waitMonths = parseInt(settings.eligibility_wait_months || "3", 10);
  await env.DB
    .prepare("INSERT INTO donations (user_id, hospital_name, donation_date, created_at) VALUES (?, ?, ?, ?)")
    .bind(user.id, hospitalName || null, date, nowIso())
    .run();

  const until = new Date(date);
  until.setMonth(until.getMonth() + (waitMonths || 3));
  let onNow;
  if (until.getTime() <= Date.now()) {
    // The wait is already over: available now, so switch ON directly (a pause that
    // is already expired would flag a pointless "you are ON again" SMS).
    onNow = true;
    await env.DB
      .prepare(
        "UPDATE users SET last_donation_date = ?, eligibility_status = 'on', eligibility_snooze_until = NULL, eligibility_snooze_reason = NULL, eligibility_off_since = NULL, eligibility_reopen_note_sent_at = NULL, eligibility_reminder_count = 0, still_on_due_at = NULL, still_on_count = 0, on_since = NULL, wake_sms_pending = 0, pending_donation_prompt = 0, donation_reminder_sent = 0, updated_at = ? WHERE id = ?"
      )
      .bind(date, nowIso(), user.id)
      .run();
  } else {
    onNow = false;
    await env.DB
      .prepare(
        "UPDATE users SET last_donation_date = ?, eligibility_status = 'snoozed', eligibility_snooze_until = ?, eligibility_snooze_reason = 'সাম্প্রতিক রক্তদান', eligibility_off_since = NULL, eligibility_reopen_note_sent_at = NULL, eligibility_reminder_count = 0, still_on_due_at = NULL, still_on_count = 0, on_since = NULL, pending_donation_prompt = 0, donation_reminder_sent = 0, updated_at = ? WHERE id = ?"
      )
      .bind(date, utcString(until), nowIso(), user.id)
      .run();
  }
  await logActivity(env.DB, { actorUser: user, category: "donation", actionText: `রক্তদানের তথ্য যোগ করেছেন (${date})${via ? ` (${via})` : ""}` });
  return { onNow, until: utcString(until) };
}
