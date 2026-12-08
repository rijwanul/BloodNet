import { getSettings, setSettings, settingInt } from "./settings.js";
import { sendNotificationSms, renderSmsTemplate } from "./sms.js";
import { logActivity } from "./activity.js";
import { nowIso } from "./util.js";
import { addNotification } from "./notifications.js";
import { sendTelegramToUser, telegramFeatureOn, tgEnabledByAdmin, TELEGRAM_TYPES } from "./telegramMessages.js";

// Is this Telegram message type switched on by the admin (and the whole
// connection feature on)? Telegram follows its own switches, not the SMS ones.
function tgOn(settings, key) {
  const t = TELEGRAM_TYPES.find((x) => x.key === key);
  return !!t && telegramFeatureOn(settings) && tgEnabledByAdmin(settings, t);
}
// The columns the Telegram sender needs from a users row.
const TG_COLS = "name, is_donor, eligibility_status, message_prefs, telegram_chat_id, telegram_bot_id";

// Finds donors who said "can_donate" on a call (pending_donation_prompt=1),
// where 48h have passed since that prompt and no reminder has been sent
// yet for it, and sends the configurable reminder SMS. Runs on whatever
// cron schedule is set in wrangler.toml (e.g. hourly).
export async function runDonationReminderSweep(env, limit) {
  const settings = await getSettings(env.DB);
  const smsOn = settings.sms_enabled_donation_reminder !== "0";
  const telegramOn = tgOn(settings, "donation_reminder");
  if (!smsOn && !telegramOn) return 0;

  const { results } = await env.DB
    .prepare(
      `SELECT id, mobile, ${TG_COLS} FROM users
       WHERE deleted = 0 AND pending_donation_prompt = 1 AND donation_reminder_sent = 0
         AND pending_donation_prompt_at IS NOT NULL
         AND pending_donation_prompt_at <= datetime('now', '-48 hours')
       ORDER BY id LIMIT ?`
    )
    .bind(limit || batchLimit(settings))
    .all();

  for (const donor of results) {
    if (smsOn) {
      const msg = await renderSmsTemplate(env.DB, settings, "sms_donation_reminder", donor.mobile);
      await sendNotificationSms(env.DB, settings, donor.mobile, msg, "donation_reminder"); // logs every send itself
    }
    if (telegramOn) await sendTelegramToUser(env, settings, donor, "donation_reminder");
    await env.DB.prepare("UPDATE users SET donation_reminder_sent = 1 WHERE id = ?").bind(donor.id).run();
  }
  return results.length;
}

// If auto-purge is enabled, deletes activity_log rows older than the
// admin-configured cutoff. Kept as its own function (not folded into
// runDonationReminderSweep) so worker.js can wrap each independently -
// a failure in one sweep shouldn't stop the other from running.
export async function runActivityLogAutoPurge(env) {
  const settings = await getSettings(env.DB);
  if (settings.activity_log_auto_purge_enabled !== "1") return;
  const days = parseInt(settings.activity_log_auto_purge_days, 10) || 30;
  const result = await env.DB.prepare("DELETE FROM activity_log WHERE created_at < datetime('now', ?)").bind(`-${days} days`).run();
  if (result.meta.changes > 0) {
    await logActivity(env.DB, {
      category: "system",
      actionText: `স্বয়ংক্রিয় এক্টিভিটি লগ পার্জ সম্পন্ন হয়েছে (${days} দিনের পুরনো, ${result.meta.changes}টি এন্ট্রি মুছে ফেলা হয়েছে)`,
    });
  }
}

// Daily reset of the two SMS counters - the primary mechanism (the lazy
// per-request check in sms.js's checkAndBumpSmsLimit is a safety net for
// gaps between scheduled runs, not a substitute for this). Also handles
// the monthly automatic reset of the highest-daily-SMS record: if the
// calendar month has changed since sms_highest_daily_reset_month, every
// user's current record is archived into sms_daily_record_history and
// their live record cleared, exactly like a manual admin reset would do.
export async function runSmsDailyReset(env) {
  const settings = await getSettings(env.DB);
  const currentMonth = new Date().toISOString().slice(0, 7); // "YYYY-MM"
  if ((settings.sms_highest_daily_reset_month || "") !== currentMonth) {
    await archiveAndClearSmsRecords(env.DB);
    await setSettings(env.DB, { sms_highest_daily_reset_month: currentMonth });
  }
  // Counters themselves are reset lazily per-user on their next SMS (see
  // checkAndBumpSmsLimit's sms_count_date check) rather than a bulk UPDATE
  // here - a bulk UPDATE across every user row daily is unnecessary write
  // volume when the lazy check already guarantees correctness.
}

async function archiveAndClearSmsRecords(db) {
  const { results } = await db.prepare("SELECT id, mobile, sms_highest_daily_count, sms_highest_daily_date FROM users WHERE sms_highest_daily_count > 0").all();
  for (const u of results) {
    await db
      .prepare("INSERT INTO sms_daily_record_history (mobile, count, record_date) VALUES (?, ?, ?)")
      .bind(u.mobile, u.sms_highest_daily_count, u.sms_highest_daily_date)
      .run();
  }
  await db.prepare("UPDATE users SET sms_highest_daily_count = 0, sms_highest_daily_date = NULL").run();
}

// ---------------------------------------------------------------------
// Eligibility reminders and "pause ended" SMS
//
// Cloudflare's Free plan allows only ~50 subrequests (D1 queries, fetches)
// per invocation, so everything below works on a small batch per run (the
// admin setting sms_batch_per_run, default 4) and leaves the rest for the
// next run. With a 5-minute cron that still clears a backlog quickly.
// ---------------------------------------------------------------------

export const DEFAULT_BATCH_PER_RUN = 4;

// SQL fragment: this donor has not switched off all SMS, nor this SMS type
// (see lib/msgprefs.js). Keeps opted-out donors out of the per-run batch
// instead of letting them use up its slots every run.
function notOptedOut(prefKey) {
  return `COALESCE(json_extract(message_prefs, '$.sms_all_off'), 0) = 0 AND COALESCE(json_extract(message_prefs, '$.sms.${prefKey}'), 1) != 0`;
}

// SQL fragment: this donor can be reached by a channel that is switched on: SMS
// (not opted out) and/or Telegram (connected and not opted out).
function reachable(prefKey, smsEnabled, tgEnabled) {
  const parts = [];
  if (smsEnabled) parts.push(`(${notOptedOut(prefKey)})`);
  if (tgEnabled) {
    parts.push(`(telegram_chat_id IS NOT NULL AND COALESCE(json_extract(message_prefs, '$.tg_all_off'), 0) = 0 AND COALESCE(json_extract(message_prefs, '$.telegram.${prefKey}'), 1) != 0)`);
  }
  return parts.length ? `(${parts.join(" OR ")})` : "0";
}

function batchLimit(settings) {
  const n = settingInt(settings, "sms_batch_per_run", DEFAULT_BATCH_PER_RUN);
  return n > 0 ? n : DEFAULT_BATCH_PER_RUN;
}

// Sends the "you are ON again" SMS to donors flagged wake_sms_pending=1 (set
// whenever a pause ends by itself, wherever that is noticed first: a search,
// a profile page, or the cron). Each donor is CLAIMED first with a single
// UPDATE ... RETURNING that clears the flag, so even if a request and the
// cron (or two requests) run at the same moment, exactly one of them gets a
// given donor and the SMS is never sent twice. Returns how many were sent.
export async function sendPendingWakeSms(env, limit = 3) {
  const settings = await getSettings(env.DB);
  const { results } = await env.DB
    .prepare(
      `UPDATE users SET wake_sms_pending = 0
       WHERE id IN (SELECT id FROM users WHERE wake_sms_pending = 1 ORDER BY id LIMIT ?)
       RETURNING id, mobile, deleted, ${TG_COLS}`
    )
    .bind(limit)
    .all();

  let sent = 0;
  for (const donor of results) {
    // Only a donor who is still ON should hear "you are ON again".
    if (!donor.is_donor || donor.deleted || donor.eligibility_status !== "on") continue;
    // In-app history entry (More page), whatever happens with the SMS.
    await addNotification(env.DB, donor.id, "wake", "আপনার সাময়িক বিরতি শেষ হয়েছে। আপনি এখন ON আছেন।");
    if (tgOn(settings, "eligibility_reopened")) await sendTelegramToUser(env, settings, donor, "eligibility_reopened");
    if (settings.sms_enabled_eligibility_reopened === "0") continue;
    const msg = await renderSmsTemplate(env.DB, settings, "sms_eligibility_reopened", donor.mobile);
    const result = await sendNotificationSms(env.DB, settings, donor.mobile, msg, "eligibility_reopened");
    if (result.sent) sent++;
  }
  return results.length;
}

// Flips donors whose pause (snooze) has expired back to ON and flags them
// for the "ON again" SMS. Safe to call from anywhere, any number of times.
// Returns the number of donors that were flipped.
export async function wakeExpiredSnoozes(db) {
  const r = await db
    .prepare(
      `UPDATE users SET eligibility_status = 'on', eligibility_snooze_until = NULL, eligibility_snooze_reason = NULL,
         eligibility_reminder_count = 0, still_on_due_at = NULL, still_on_count = 0, on_since = NULL, wake_sms_pending = 1
       WHERE is_donor = 1 AND eligibility_status = 'snoozed' AND eligibility_snooze_until IS NOT NULL
         AND eligibility_snooze_until <= datetime('now')`
    )
    .run();
  return (r.meta && r.meta.changes) || 0;
}

// Trigger 2: donors whose pause just expired. This DOES flip them to ON (a
// pause always meant to auto-resume) and sends the "ON again" SMS. The
// reactive wake in seek.js / profile.js flips them too (so search results
// are right immediately) and now ALSO sends the SMS straight away in the
// background; this sweep is the safety net that catches anything missed.
export async function runEligibilitySnoozeWakeSweep(env, limit) {
  const settings = await getSettings(env.DB);
  await wakeExpiredSnoozes(env.DB);
  return sendPendingWakeSms(env, limit || batchLimit(settings));
}

// Reminds an OFF donor that they can turn availability back on.
//
// Who is reminded (all must hold):
//  - is_donor = 1 and eligibility_status = 'off' (a deliberate OFF, or a new
//    donor who never turned ON; paused/snoozed donors wake up by themselves)
//  - fewer than eligibility_reminder_max reminders sent in this OFF period
//    (the count resets when the donor turns ON or deliberately turns OFF)
//  - the clock has run: first reminder at (OFF time + first-delay days), then
//    every eligibility_reopen_repeat_days. The OFF time is eligibility_off_since
//    (stamped when someone becomes a donor or deliberately turns OFF); donors
//    OFF from before this feature existed have none, so their clock starts at
//    settings.eligibility_reminders_since (the first time this sweep ran).
//  Known last donation date: older than the wait timeline (as before).
//  Unknown last donation date: only while the admin switch
//  sms_enabled_eligibility_unknown_date is on, and the clock never starts
//  before the moment that switch was turned on.
// Notification only: it never turns the donor ON.
export async function runEligibilityReopenSweep(env, limit) {
  const settings = await getSettings(env.DB);

  // Self-healing activation stamp for donors with no recorded OFF time.
  let activatedAt = settings.eligibility_reminders_since;
  if (!activatedAt) {
    activatedAt = nowIso();
    await setSettings(env.DB, { eligibility_reminders_since: activatedAt });
  }

  const max = limit || batchLimit(settings);
  const smsKnown = settings.sms_enabled_eligibility_reopened !== "0";
  const smsUnknown = settings.sms_enabled_eligibility_unknown_date === "1";
  const tgKnown = tgOn(settings, "eligibility_reopened");
  const tgUnknown = tgOn(settings, "eligibility_unknown_date");
  const knownOn = smsKnown || tgKnown;
  const unknownOn = smsUnknown || tgUnknown;
  let unknownSince = settings.eligibility_unknown_date_since;
  if (unknownOn && !unknownSince) {
    unknownSince = nowIso();
    await setSettings(env.DB, { eligibility_unknown_date_since: unknownSince });
  }
  if (!knownOn && !unknownOn) return 0;

  const waitMonths = parseInt(settings.eligibility_wait_months, 10) || 3;
  const delayDays = parseInt(settings.eligibility_reopen_delay_days, 10) || 15;
  const repeatDays = parseInt(settings.eligibility_reopen_repeat_days, 10) || 15;
  const maxReminders = settingInt(settings, "eligibility_reminder_max", 3);
  if (maxReminders <= 0) return 0;

  let used = 0;

  async function handle(rows, templateKey, typeKey, smsEnabled, tgEnabled) {
    for (const donor of rows) {
      let sentAny = false;
      if (smsEnabled) {
        const msg = await renderSmsTemplate(env.DB, settings, templateKey, donor.mobile);
        sentAny = (await sendNotificationSms(env.DB, settings, donor.mobile, msg, typeKey)).sent;
      }
      if (tgEnabled && (await sendTelegramToUser(env, settings, donor, typeKey)).sent) sentAny = true;
      const result = { sent: sentAny };
      used++;
      // The timestamp is recorded whether or not the send worked, so a
      // provider outage does not cause a retry burst every run; the next
      // attempt waits out the repeat window. The reminder is only COUNTED
      // when an SMS really went out.
      await env.DB
        .prepare("UPDATE users SET eligibility_reopen_note_sent_at = datetime('now'), eligibility_reminder_count = eligibility_reminder_count + ? WHERE id = ?")
        .bind(result.sent ? 1 : 0, donor.id)
        .run();
    }
  }

  if (knownOn) {
    const { results } = await env.DB
      .prepare(
        `SELECT id, mobile, ${TG_COLS} FROM users
         WHERE deleted = 0 AND is_donor = 1 AND eligibility_status = 'off'
           AND eligibility_reminder_count < ?
           AND ${reachable("eligibility_reopened", smsKnown, tgKnown)}
           AND last_donation_date IS NOT NULL
           AND date(last_donation_date, '+' || ? || ' months') <= date('now')
           AND datetime(COALESCE(eligibility_off_since, ?), '+' || ? || ' days') <= datetime('now')
           AND (eligibility_reopen_note_sent_at IS NULL OR datetime(eligibility_reopen_note_sent_at, '+' || ? || ' days') <= datetime('now'))
         ORDER BY id LIMIT ?`
      )
      .bind(maxReminders, waitMonths, activatedAt, delayDays, repeatDays, max)
      .all();
    await handle(results, "sms_eligibility_reopened", "eligibility_reopened", smsKnown, tgKnown);
  }

  if (unknownOn && used < max) {
    const { results } = await env.DB
      .prepare(
        `SELECT id, mobile, ${TG_COLS} FROM users
         WHERE deleted = 0 AND is_donor = 1 AND eligibility_status = 'off'
           AND eligibility_reminder_count < ?
           AND ${reachable("eligibility_unknown_date", smsUnknown, tgUnknown)}
           AND last_donation_date IS NULL
           AND datetime(MAX(COALESCE(eligibility_off_since, ?), ?), '+' || ? || ' days') <= datetime('now')
           AND (eligibility_reopen_note_sent_at IS NULL OR datetime(eligibility_reopen_note_sent_at, '+' || ? || ' days') <= datetime('now'))
         ORDER BY id LIMIT ?`
      )
      .bind(maxReminders, activatedAt, unknownSince, delayDays, repeatDays, max - used)
      .all();
    await handle(results, "sms_eligibility_unknown_date", "eligibility_unknown_date", smsUnknown, tgUnknown);
  }
  return used;
}

// users.on_since = when this donor's current continuous ON period started
// (used by the bulk SMS "ON for X days" filter and the reminder). Every change
// of availability clears it (the same places that reset the reminder counter);
// here ON donors without one get it stamped. It is therefore accurate to within
// one cron run, and for donors already ON it starts from the first run after
// this feature was added.
async function stampOnSince(db) {
  await db
    .prepare(
      `UPDATE users SET on_since = datetime('now')
       WHERE id IN (SELECT id FROM users WHERE eligibility_status = 'on' AND on_since IS NULL AND is_donor = 1 AND deleted = 0 LIMIT 200)`
    )
    .run();
}

// "Still ON" reminder: a donor who stays ON for a long time gets a short SMS
// asking them to switch OFF if they are not ready to donate any more. Every
// donor has their own clock (users.still_on_due_at):
//  - an ON donor with no clock yet gets one stamped here (now + gap days), so
//    switching the feature on never sends a backlog all at once;
//  - every change of availability clears the clock and the counter (all the
//    places that reset eligibility_reminder_count), so it restarts when the
//    donor turns ON again and a donor who turns OFF is left alone;
//  - when the clock is due the SMS goes out (up to still_on_reminder_max times
//    in one continuous ON period), then the clock moves on by gap days.
// The partial reads stay small: both queries use idx_users_still_on.
export async function runStillOnReminderSweep(env, limit) {
  const settings = await getSettings(env.DB);
  const smsOn = settings.sms_enabled_still_on_reminder !== "0";
  const maxReminders = settingInt(settings, "still_on_reminder_max", 5);
  if (!smsOn || maxReminders <= 0) return 0;
  const gapDays = Math.max(1, settingInt(settings, "still_on_reminder_gap_days", 30));

  await env.DB
    .prepare(
      `UPDATE users SET still_on_due_at = datetime('now', '+' || ? || ' days')
       WHERE id IN (SELECT id FROM users WHERE eligibility_status = 'on' AND still_on_due_at IS NULL AND is_donor = 1 AND deleted = 0 LIMIT 200)`
    )
    .bind(gapDays)
    .run();

  const { results } = await env.DB
    .prepare(
      `SELECT id, mobile FROM users
       WHERE eligibility_status = 'on' AND still_on_due_at IS NOT NULL AND still_on_due_at <= datetime('now')
         AND is_donor = 1 AND deleted = 0 AND still_on_count < ?
         AND ${notOptedOut("still_on_reminder")}
       ORDER BY still_on_due_at LIMIT ?`
    )
    .bind(maxReminders, limit || batchLimit(settings))
    .all();

  for (const donor of results) {
    const msg = await renderSmsTemplate(env.DB, settings, "sms_still_on_reminder", donor.mobile);
    const r = await sendNotificationSms(env.DB, settings, donor.mobile, msg, "still_on_reminder");
    // The clock moves on whether or not the send worked, so a provider outage
    // does not cause a retry burst; only a real send is counted.
    await env.DB
      .prepare("UPDATE users SET still_on_due_at = datetime('now', '+' || ? || ' days'), still_on_count = still_on_count + ? WHERE id = ?")
      .bind(gapDays, r.sent ? 1 : 0, donor.id)
      .run();
  }
  return results.length;
}

// One cron entry point for both eligibility SMS jobs, sharing one per-run
// budget so a single invocation stays inside the Free plan's subrequest limit.
export async function runEligibilitySweeps(env) {
  const settings = await getSettings(env.DB);
  const budget = batchLimit(settings);
  await stampOnSince(env.DB);
  let left = budget - (await runEligibilitySnoozeWakeSweep(env, budget));
  if (left > 0) left -= await runDonationReminderSweep(env, left);
  if (left > 0) left -= await runEligibilityReopenSweep(env, left);
  if (left > 0) await runStillOnReminderSweep(env, left);
}
