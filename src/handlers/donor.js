import { ok, err, readJson, isValidBdMobile, nowIso, verifyPassword } from "../lib/util.js";
import { bumpWindowCounter, peekWindowCounter, resetWindowCounter, setFlag, hasFlag, clearFlag } from "../lib/limits.js";
import { applyMobileChange } from "../lib/mobilechange.js";
import { getSettings, settingBool, settingInt } from "../lib/settings.js";
import { getCurrentUser, createSessionCookie } from "../lib/authctx.js";
import { logActivity } from "../lib/activity.js";
import { checkOtp } from "./auth.js";
import { sendTelegramToUser } from "../lib/telegramMessages.js";
import { applyEligibility, recordDonation } from "../lib/eligibility.js";
import { dateChipVisible, DATE_CHIP_HIDE_DAYS, ensureDateReminder, holdBackDateReminder, homeNotifications } from "../lib/notifications.js";

function requireDonor(user) {
  return user && user.is_donor && !user.deleted;
}

export async function handleDonorStatus(request, env) {
  const user = await getCurrentUser(request, env);
  if (!requireDonor(user)) return err("লগইন অথবা ডোনার একাউন্ট প্রয়োজন", 401);
  await ensureDateReminder(env.DB, user);
  return ok({
    eligibilityStatus: user.eligibility_status,
    snoozeUntil: user.eligibility_snooze_until,
    snoozeReason: user.eligibility_snooze_reason,
    note: user.donor_note,
    lastDonationDate: user.last_donation_date,
    lastEligibilityChangeNote: user.last_eligibility_change_note,
    pendingDonationPrompt: !!user.pending_donation_prompt,
    dateChipVisible: dateChipVisible(user),
    // Undismissed in-app notifications for the home stack. Call outcomes are
    // left out: they already have their own banner (lastEligibilityChangeNote).
    ...(await (async () => {
      const home = await homeNotifications(env.DB, user.id);
      return { notifications: home.notifications, moreNotifications: home.more };
    })()),
  });
}

export { DATE_CHIP_HIDE_DAYS, dateChipVisible };

export async function handleDismissDateChip(request, env) {
  const user = await getCurrentUser(request, env);
  if (!requireDonor(user)) return err("লগইন অথবা ডোনার একাউন্ট প্রয়োজন", 401);
  await holdBackDateReminder(env.DB, user);
  await env.DB.prepare("UPDATE notifications SET dismissed_at = datetime('now') WHERE user_id = ? AND kind = 'date_reminder' AND dismissed_at IS NULL").bind(user.id).run();
  return ok({ dismissed: true });
}

// Persists dismissing the call-status banner on /quick, server-side -
// previously this only removed the DOM node, so the banner reappeared on
// the very next refresh even though the donor had already acknowledged
// it. Clearing the column is safe here since nothing else reads
// last_eligibility_change_note as a source of truth for eligibility
// itself (it's purely a display note).
export async function handleDismissEligibilityNote(request, env) {
  const user = await getCurrentUser(request, env);
  if (!requireDonor(user)) return err("লগইন অথবা ডোনার একাউন্ট প্রয়োজন", 401);
  await env.DB.prepare("UPDATE users SET last_eligibility_change_note = NULL WHERE id = ?").bind(user.id).run();
  return ok({ dismissed: true });
}

export async function handleDonorEligibility(request, env) {
  const user = await getCurrentUser(request, env);
  if (!requireDonor(user)) return err("লগইন অথবা ডোনার একাউন্ট প্রয়োজন", 401);
  const body = await readJson(request);
  const r = await applyEligibility(env, user, body); // action: 'on' | 'off' (+ snoozeType, snoozeDate)
  if (!r.ok) return err(r.error);
  // The website confirms an ON/OFF on Telegram too (the bot itself replies directly).
  await sendTelegramToUser(env, await getSettings(env.DB), { ...user, eligibility_status: r.status === "on" ? "on" : "off" }, "availability_changed");
  return ok({ status: r.status === "on" ? "on" : "updated" });
}

// "না, সম্প্রতি রক্তদান করিনি" - dismisses the pending-donation prompt
// raised after a "can_donate" call outcome, without logging an actual
// donation, and turns eligibility back on if it's currently off/snoozed
// because of that same call.
export async function handleDonorDismissDonationPrompt(request, env) {
  const user = await getCurrentUser(request, env);
  if (!requireDonor(user)) return err("লগইন অথবা ডোনার একাউন্ট প্রয়োজন", 401);
  await env.DB
    .prepare(
      "UPDATE users SET pending_donation_prompt = 0, donation_reminder_sent = 0, eligibility_status = 'on', eligibility_snooze_until = NULL, eligibility_snooze_reason = NULL, eligibility_off_since = NULL, eligibility_reopen_note_sent_at = NULL, eligibility_reminder_count = 0, still_on_due_at = NULL, still_on_count = 0, on_since = NULL, wake_sms_pending = 0, updated_at = ? WHERE id = ?"
    )
    .bind(nowIso(), user.id)
    .run();
  await logActivity(env.DB, { actorUser: user, category: "settings", actionText: "সম্প্রতি রক্তদান করেননি বলে জানিয়েছেন, এলিজিবিলিটি পুনরায় চালু করা হয়েছে" });
  return ok({ status: "on" });
}

// Lets a donor turn donor mode off entirely (distinct from pausing
// eligibility) - available from both the profile "অন্যান্য" tab and Settings.
export async function handleDonorModeOff(request, env) {
  const user = await getCurrentUser(request, env);
  if (!requireDonor(user)) return err("লগইন অথবা ডোনার একাউন্ট প্রয়োজন", 401);
  await env.DB
    .prepare("UPDATE users SET is_donor = 0, eligibility_status = 'off', eligibility_snooze_until = NULL, updated_at = ? WHERE id = ?")
    .bind(nowIso(), user.id)
    .run();
  await logActivity(env.DB, { actorUser: user, category: "account", actionText: "ডোনার মোড বন্ধ করেছেন" });
  return ok({ isDonor: false });
}

export async function handleDonorNote(request, env) {
  const user = await getCurrentUser(request, env);
  if (!requireDonor(user)) return err("লগইন অথবা ডোনার একাউন্ট প্রয়োজন", 401);
  const body = await readJson(request);
  const note = (body.note || "").slice(0, 300);
  await env.DB
    .prepare("UPDATE users SET donor_note = ?, donor_note_updated_at = ?, updated_at = ? WHERE id = ?")
    .bind(note, nowIso(), nowIso(), user.id)
    .run();
  return ok({ note });
}

export async function handleDirectDonationEntry(request, env) {
  const user = await getCurrentUser(request, env);
  if (!requireDonor(user)) return err("লগইন অথবা ডোনার একাউন্ট প্রয়োজন", 401);
  const body = await readJson(request);
  await recordDonation(env, user, { date: body.date || new Date().toISOString().slice(0, 10), hospitalName: body.hospitalName || null });
  return ok({ recorded: true });
}

// Checked BEFORE sending an OTP for a mobile-number change, so a number
// that's already taken never triggers a wasted/misleading OTP send.
export async function handleDonorCheckNewMobile(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  const url = new URL(request.url);
  const newMobile = (url.searchParams.get("mobile") || "").trim();
  if (!isValidBdMobile(newMobile)) return err("সঠিক মোবাইল নাম্বার দিন");
  if (!(await hasFlag(env, `mobunlock:${user.id}`))) return err(MOBILE_LOCKED_MSG, 403, { code: "locked" });
  // Limited per user so a logged-in account can't be used to scan which
  // numbers are registered.
  const r = await bumpWindowCounter(env, `checknewmobile:${user.id}`, 10, 60);
  if (!r.allowed) return err("অনেকবার চেষ্টা করা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।", 429, { retryAfterSeconds: r.retryAfterSeconds });
  const exists = await env.DB.prepare("SELECT id FROM users WHERE mobile = ? AND id != ? AND deleted = 0").bind(newMobile, user.id).first();
  return ok({ available: !exists });
}

const MOBILE_LOCKED_MSG = "সময় শেষ হয়েছে অথবা পাসওয়ার্ড নিশ্চিত করা হয়নি। আবার পাসওয়ার্ড দিয়ে নিশ্চিত করুন।";
const MOBILE_UNLOCK_MINUTES = 10;

// Step 1 of changing the login number: the current password. Only after it
// is verified does the account stay "unlocked" for 10 minutes, and only then
// do checking a new number, sending the OTP for it and the change itself
// work. So no OTP SMS goes out for someone who has not proved who they are.
// Wrong passwords are limited like at login: 5 per hour per user.
export async function handleMobileChangeVerify(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  const body = await readJson(request);
  const failKey = `changemobilefail:${user.id}`;
  const blocked = await peekWindowCounter(env, failKey, 5);
  if (blocked.blocked) {
    const minutes = Math.max(1, Math.ceil(blocked.retryAfterSeconds / 60));
    return err(`অনেকবার ভুল পাসওয়ার্ড দেওয়া হয়েছে। ${minutes} মিনিট পর আবার চেষ্টা করুন।`, 429, { retryAfterSeconds: blocked.retryAfterSeconds });
  }
  if (!(await verifyPassword(String(body.password || ""), user.password_hash))) {
    await bumpWindowCounter(env, failKey, 5, 60);
    return err("বর্তমান পাসওয়ার্ড সঠিক নয়");
  }
  await resetWindowCounter(env, failKey);
  await setFlag(env, `mobunlock:${user.id}`, MOBILE_UNLOCK_MINUTES);
  return ok({ unlocked: true, expiresInSeconds: MOBILE_UNLOCK_MINUTES * 60 });
}

export async function handleDonorChangeMobile(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  const body = await readJson(request);
  const newMobile = (body.newMobile || "").trim();
  const otp = body.otp || "";
  if (!isValidBdMobile(newMobile)) return err("সঠিক মোবাইল নাম্বার দিন");

  // The password step (handleMobileChangeVerify) must have been passed in
  // the last 10 minutes, also when the OTP is switched off, so a stolen
  // session alone cannot move the account to another phone.
  const unlockKey = `mobunlock:${user.id}`;
  if (!(await hasFlag(env, unlockKey))) return err(MOBILE_LOCKED_MSG, 403, { code: "locked" });

  const exists = await env.DB.prepare("SELECT id FROM users WHERE mobile = ? AND id != ? AND deleted = 0").bind(newMobile, user.id).first();
  if (exists) return err("এই মোবাইল নাম্বার ইতিমধ্যে ব্যবহৃত হচ্ছে");
  if (newMobile === user.mobile) return err("এটি আপনার বর্তমান নাম্বার");

  const settings = await getSettings(env.DB);
  const otpRequired = settingBool(settings, "otp_required_for_number_change", true);
  if (otpRequired) {
    const result = await checkOtp(env, settings, "change_mobile", newMobile, otp);
    if (result !== "ok") return err("OTP সঠিক নয় অথবা মেয়াদ উত্তীর্ণ");
  }

  await clearFlag(env, unlockKey);
  // Ends all other sessions, keeps this one (fresh cookie), tells the old number.
  const { newVersion } = await applyMobileChange(env, settings, user, newMobile, { kind: "self" });
  const headers = {};
  if (newVersion !== null) headers["Set-Cookie"] = await createSessionCookie(user.id, request, env, settingInt(settings, "session_days", 90), newVersion);
  await logActivity(env.DB, { actorUser: user, category: "account", actionText: `মোবাইল নাম্বার পরিবর্তন করেছেন` });
  return ok({ mobile: newMobile }, { headers });
}

export async function handleDonorChangeLocation(request, env) {
  const user = await getCurrentUser(request, env);
  if (!requireDonor(user)) return err("লগইন অথবা ডোনার একাউন্ট প্রয়োজন", 401);
  const body = await readJson(request);
  const locationId = body.locationId || null;
  const addressSummary = (body.addressSummary || "").slice(0, 200);
  await env.DB
    .prepare("UPDATE users SET location_id = ?, address_summary = ?, updated_at = ? WHERE id = ?")
    .bind(locationId, addressSummary, nowIso(), user.id)
    .run();
  await logActivity(env.DB, { actorUser: user, category: "account", actionText: "এলাকা পরিবর্তন করেছেন" });
  return ok({ updated: true });
}
