import { ok, err, readJson, isValidBdMobile, genOtp, hashPassword, verifyPassword, nowIso } from "../lib/util.js";
import { getSettings, settingInt } from "../lib/settings.js";
import { storeOtp, verifyOtp, bumpWindowCounter, peekWindowCounter, resetWindowCounter, hasFlag } from "../lib/limits.js";
import { dispatchOtp, sendNotificationSms, renderSmsTemplate } from "../lib/sms.js";
import { createSessionCookie, clearSessionCookie, getCurrentUser, publicUserFields, bumpSessionVersion } from "../lib/authctx.js";
import { logActivity } from "../lib/activity.js";
import { sendTelegramToUser } from "../lib/telegramMessages.js";
import { genAndClaimRandomSlug } from "../lib/donorbd.js";

const OTP_PURPOSES = ["register", "reset", "change_mobile"];

export async function handleCheckMobile(request, env) {
  const url = new URL(request.url);
  const mobile = (url.searchParams.get("mobile") || "").trim();
  if (!isValidBdMobile(mobile)) return err("সঠিক মোবাইল নাম্বার দিন");
  // This answers "does this number have an account?" without login (the
  // login screen needs it), so it is limited per IP to stop bulk scanning
  // for registered numbers. Generous because many mobile users share one
  // carrier IP; 0 = no limit (Site Settings, "লগইন সুরক্ষা").
  const settings = await getSettings(env.DB);
  const perIp = settingInt(settings, "check_mobile_limit_ip", 60);
  if (perIp > 0) {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const r = await bumpWindowCounter(env, `checkmobile:${ip}`, perIp, 60);
    if (!r.allowed) return err("অনেকবার চেষ্টা করা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।", 429, { retryAfterSeconds: r.retryAfterSeconds });
  }
  const existing = await env.DB.prepare("SELECT id FROM users WHERE mobile = ? AND deleted = 0").bind(mobile).first();
  return ok({ exists: !!existing });
}

export async function handleOtpSend(request, env) {
  const body = await readJson(request);
  const mobile = (body.mobile || "").trim();
  const purpose = body.purpose;
  if (!isValidBdMobile(mobile)) return err("সঠিক মোবাইল নাম্বার দিন");
  if (!OTP_PURPOSES.includes(purpose)) return err("Invalid OTP purpose");

  // An OTP for a new login number is only sent to a logged-in user who has
  // just confirmed their password (see handleMobileChangeVerify). Anyone else
  // asking for this purpose gets nothing, so it cannot be used to send SMS.
  if (purpose === "change_mobile") {
    const me = await getCurrentUser(request, env);
    if (!me) return err("লগইন প্রয়োজন", 401);
    if (!(await hasFlag(env, `mobunlock:${me.id}`))) {
      return err("সময় শেষ হয়েছে অথবা পাসওয়ার্ড নিশ্চিত করা হয়নি। আবার পাসওয়ার্ড দিয়ে নিশ্চিত করুন।", 403, { code: "locked" });
    }
  }

  const settings = await getSettings(env.DB);
  // Per-IP limit, only for NEW numbers (register / change mobile): that is
  // how SMS is pumped to random numbers. Password-reset OTPs go only to
  // registered numbers, which have their own per-number and daily caps, so
  // they don't use it - many real users share one mobile-carrier IP.
  // 0 = no IP limit.
  const ipHourLimit = settingInt(settings, "otp_limit_per_ip_hour", 20);
  if ((purpose === "register" || purpose === "change_mobile") && ipHourLimit > 0) {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const ipLimit = await bumpWindowCounter(env, `otpip:${ip}`, ipHourLimit, 60);
    if (!ipLimit.allowed) return err("অনেকবার চেষ্টা করা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।", 429, { retryAfterSeconds: ipLimit.retryAfterSeconds });
  }

  const existing = await env.DB.prepare("SELECT id, is_admin, is_root_admin FROM users WHERE mobile = ? AND deleted = 0").bind(mobile).first();
  if (purpose === "register" && existing) return err("এই মোবাইল নাম্বারে ইতিমধ্যে একাউন্ট আছে");
  if (purpose === "change_mobile" && existing) return err("এই মোবাইল নাম্বার ইতিমধ্যে ব্যবহৃত হচ্ছে");
  if (purpose === "reset" && !existing) {
    // Do not reveal whether the account exists.
    return ok({ sent: true });
  }

  const limited = await checkOtpSendLimits(env, settings, mobile);
  if (limited) return limited;

  const code = genOtp();
  // Admin accounts (root included) always get a real OTP by SMS: the manual
  // OTP and test mode never apply to them, so those settings cannot be used
  // to reset an admin's password.
  const otpSettings = isAdminRow(existing) ? { ...settings, manual_otp: "", otp_test_mode: "0" } : settings;
  const manual = (otpSettings.manual_otp || "").trim();
  if (!manual) {
    await storeOtp(env, purpose, mobile, code);
  }
  const result = await dispatchOtp(env.DB, otpSettings, mobile, code);
  if (result.overLimit) {
    // Still reports sent:true (OTP flow continues to the code-entry step
    // even though nothing was actually delivered) but includes the
    // admin-configurable message so the frontend can show it under the
    // OTP input, per spec, rather than a generic failure.
    return ok({ sent: true, overLimitMessage: result.overLimitMessage });
  }
  return ok({ sent: true });
}

// Limits on sending OTPs, so the paid SMS gateway cannot be used to flood a
// number or to drain the SMS balance. They apply to EVERY number, registered
// or not (the per-person daily SMS cap only knows registered users). All are
// admin settings with safe defaults. Returns an error response, or null.
async function checkOtpSendLimits(env, settings, mobile) {
  const gapSeconds = settingInt(settings, "otp_min_gap_seconds", 60);
  if (gapSeconds > 0) {
    const gap = await bumpWindowCounter(env, `otpgap:${mobile}`, 1, gapSeconds / 60);
    if (!gap.allowed) return err(`একটু আগেই এই নাম্বারে OTP পাঠানো হয়েছে। ${gap.retryAfterSeconds} সেকেন্ড পর আবার চেষ্টা করুন।`, 429, { retryAfterSeconds: gap.retryAfterSeconds });
  }
  const numberMsg = "এই নাম্বারে অনেকবার OTP পাঠানো হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।";
  const perHour = await bumpWindowCounter(env, `otpnumh:${mobile}`, settingInt(settings, "otp_limit_per_number_hour", 3), 60);
  if (!perHour.allowed) return err(numberMsg, 429, { retryAfterSeconds: perHour.retryAfterSeconds });
  const perDay = await bumpWindowCounter(env, `otpnumd:${mobile}`, settingInt(settings, "otp_limit_per_number_day", 5), 24 * 60);
  if (!perDay.allowed) return err(numberMsg, 429, { retryAfterSeconds: perDay.retryAfterSeconds });
  const global = await bumpWindowCounter(env, "otpglobal", settingInt(settings, "otp_limit_global_day", 300), 24 * 60);
  if (!global.allowed) return err("এই মুহূর্তে OTP পাঠানো সম্ভব হচ্ছে না। কিছুক্ষণ পর আবার চেষ্টা করুন।", 429, { retryAfterSeconds: global.retryAfterSeconds });
  if (global.remaining === 0) {
    await logActivity(env.DB, { category: "system", actionText: "সতর্কতা: আজকের সর্বোচ্চ OTP সংখ্যা পূর্ণ হয়েছে। এরপর ২৪ ঘণ্টা পর্যন্ত নতুন OTP যাবে না (এসএমএস সেটিংসে লিমিট বাড়ানো যায়)।" });
  }
  return null;
}

async function checkOtp(env, settings, purpose, mobile, code) {
  let manual = (settings.manual_otp || "").trim();
  if (manual) {
    // Never for an admin account (see handleOtpSend).
    const row = await env.DB.prepare("SELECT is_admin, is_root_admin FROM users WHERE mobile = ? AND deleted = 0").bind(mobile).first();
    if (isAdminRow(row)) manual = "";
  }
  return verifyOtp(env, purpose, mobile, code, manual || null);
}

function isAdminRow(row) {
  return !!(row && (row.is_admin || row.is_root_admin));
}

export async function handleRegister(request, env) {
  const body = await readJson(request);
  const mobile = (body.mobile || "").trim();
  const password = body.password || "";
  const otp = body.otp || "";
  if (!isValidBdMobile(mobile)) return err("সঠিক মোবাইল নাম্বার দিন");
  if (password.length < 4) return err("পাসওয়ার্ড কমপক্ষে ৪ অক্ষরের হতে হবে");

  const settings = await getSettings(env.DB);
  const result = await checkOtp(env, settings, "register", mobile, otp);
  if (result !== "ok") return err(otpErrorMessage(result));

  const existing = await env.DB.prepare("SELECT id FROM users WHERE mobile = ? AND deleted = 0").bind(mobile).first();
  if (existing) return err("এই মোবাইল নাম্বারে ইতিমধ্যে একাউন্ট আছে");

  const passwordHash = await hashPassword(password);
  // Every account gets a random shareable username at creation time (per
  // spec) so no profile is ever left without a bookmarkable URL - the
  // donor can still change it later via the normal username-claim flow.
  // Also registered on donor.bd immediately (donorbd_slug_registered
  // tracks whether that succeeded - if not, the admin panel's "claim
  // unregistered slugs" sweep will retry it later).
  const baseUrl = new URL(request.url).origin;
  const { slug: randomSlug, donorbdRegistered } = await genAndClaimRandomSlug(env.DB, settings, baseUrl);
  const res = await env.DB
    .prepare("INSERT INTO users (mobile, password_hash, username_slug, username_display, donorbd_slug_registered, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(mobile, passwordHash, randomSlug.toLowerCase(), randomSlug, donorbdRegistered ? 1 : 0, nowIso(), nowIso())
    .run();
  const userId = res.meta.last_row_id;

  const msg = await renderSmsTemplate(env.DB, settings, "sms_account_created_self", mobile);
  await sendNotificationSms(env.DB, settings, mobile, msg, "account_created_self");
  await logActivity(env.DB, { actorLabel: mobile, category: "account", actionText: `নতুন একাউন্ট তৈরি হয়েছে (${mobile})` });

  const cookie = await createSessionCookie(userId, request, env, settingInt(settings, "session_days", 90));
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(userId).first();
  return ok({ user: publicUserFields(user) }, { headers: { "Set-Cookie": cookie } });
}

export async function handleLogin(request, env) {
  const body = await readJson(request);
  const mobile = (body.mobile || "").trim();
  const password = body.password || "";
  if (!isValidBdMobile(mobile)) return err("সঠিক মোবাইল নাম্বার দিন");

  // Wrong-password limits: per number (default 5 in 15 minutes) and per IP
  // (default 50 in an hour, 0 = off; generous because many mobile users
  // share one carrier IP). Set in admin Site Settings. Only failures are counted, so a normal login
  // costs no extra write; a blocked attempt costs one read.
  const settings = await getSettings(env.DB);
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const acctKey = `loginfail:${mobile}`;
  const ipKey = `loginfailip:${ip}`;
  const acctLimit = Math.max(1, settingInt(settings, "login_fail_limit_account", 5));
  const acctWindow = Math.max(1, settingInt(settings, "login_fail_window_minutes", 15));
  const ipLimit = settingInt(settings, "login_fail_limit_ip", 50); // 0 = no IP limit
  const checks = [await peekWindowCounter(env, acctKey, acctLimit)];
  if (ipLimit > 0) checks.push(await peekWindowCounter(env, ipKey, ipLimit));
  for (const blocked of checks) {
    if (blocked.blocked) {
      const minutes = Math.max(1, Math.ceil(blocked.retryAfterSeconds / 60));
      return err(`অনেকবার ভুল পাসওয়ার্ড দেওয়া হয়েছে। ${minutes} মিনিট পর আবার চেষ্টা করুন, অথবা "পাসওয়ার্ড ভুলে গেছেন?" ব্যবহার করুন।`, 429, { retryAfterSeconds: blocked.retryAfterSeconds });
    }
  }
  const failed = async (message) => {
    await Promise.all([
      bumpWindowCounter(env, acctKey, acctLimit, acctWindow),
      ipLimit > 0 ? bumpWindowCounter(env, ipKey, ipLimit, 60) : null,
    ]);
    return err(message);
  };

  await maybeBootstrapRootAdmin(env, mobile);

  const user = await env.DB.prepare("SELECT * FROM users WHERE mobile = ? AND deleted = 0").bind(mobile).first();
  if (!user) return failed("মোবাইল নাম্বার অথবা পাসওয়ার্ড সঠিক নয়");
  if (user.disabled) return err("এই একাউন্টটি নিষ্ক্রিয় করা হয়েছে");
  const validPw = await verifyPassword(password, user.password_hash);
  if (!validPw) return failed("মোবাইল নাম্বার অথবা পাসওয়ার্ড সঠিক নয়");
  await resetWindowCounter(env, acctKey);

  const cookie = await createSessionCookie(user.id, request, env, settingInt(settings, "session_days", 90), user.session_version || 0);
  await logActivity(env.DB, { actorUser: user, category: "account", actionText: "লগইন করেছেন" });
  return ok({ user: publicUserFields(user) }, { headers: { "Set-Cookie": cookie } });
}

async function maybeBootstrapRootAdmin(env, mobile) {
  if (!env.ROOT_ADMIN_MOBILE || mobile !== env.ROOT_ADMIN_MOBILE) return;
  const rootExists = await env.DB.prepare("SELECT id FROM users WHERE is_root_admin = 1").first();
  if (rootExists) return;

  const passwordHash = await hashPassword(env.ROOT_ADMIN_PASSWORD || crypto.randomUUID());

  // A regular account may already be using this number (e.g. created via
  // /seek or /join while testing, before ROOT_ADMIN_MOBILE was set as a
  // secret). Inserting a second row with the same mobile would violate the
  // UNIQUE(mobile) constraint, so promote the existing row instead.
  const existingByMobile = await env.DB.prepare("SELECT id FROM users WHERE mobile = ?").bind(mobile).first();
  if (existingByMobile) {
    await env.DB
      .prepare(
        "UPDATE users SET password_hash = ?, is_admin = 1, is_root_admin = 1, must_change_password = 1, disabled = 0, deleted = 0, updated_at = ? WHERE id = ?"
      )
      .bind(passwordHash, nowIso(), existingByMobile.id)
      .run();
    return;
  }

  await env.DB
    .prepare(
      "INSERT INTO users (mobile, password_hash, name, is_admin, is_root_admin, must_change_password, created_at, updated_at) VALUES (?, ?, 'Root Admin', 1, 1, 1, ?, ?)"
    )
    .bind(mobile, passwordHash, nowIso(), nowIso())
    .run();
}

export async function handleForgotPasswordReset(request, env) {
  const body = await readJson(request);
  const mobile = (body.mobile || "").trim();
  const otp = body.otp || "";
  const newPassword = body.newPassword || "";
  if (!isValidBdMobile(mobile)) return err("সঠিক মোবাইল নাম্বার দিন");
  if (newPassword.length < 4) return err("পাসওয়ার্ড কমপক্ষে ৪ অক্ষরের হতে হবে");

  const settings = await getSettings(env.DB);
  const result = await checkOtp(env, settings, "reset", mobile, otp);
  if (result !== "ok") return err(otpErrorMessage(result));

  const user = await env.DB.prepare("SELECT * FROM users WHERE mobile = ? AND deleted = 0").bind(mobile).first();
  if (!user) return ok({ reset: true }); // never reveal existence

  const passwordHash = await hashPassword(newPassword);
  await env.DB.prepare("UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?")
    .bind(passwordHash, nowIso(), user.id)
    .run();
  // A reset means the old password may be known to someone else: end every
  // session (the reset page logs in again right after this).
  await bumpSessionVersion(env, user.id);
  await logActivity(env.DB, { actorUser: user, category: "account", actionText: "পাসওয়ার্ড রিসেট করেছেন (ভুলে যাওয়া পাসওয়ার্ড)" });
  await sendTelegramToUser(env, settings, user, "password_changed");
  return ok({ reset: true });
}

export async function handleChangePassword(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  const body = await readJson(request);
  const oldPassword = body.oldPassword || "";
  const newPassword = body.newPassword || "";
  if (newPassword.length < 4) return err("পাসওয়ার্ড কমপক্ষে ৪ অক্ষরের হতে হবে");
  const validOld = await verifyPassword(oldPassword, user.password_hash);
  if (!validOld) return err("বর্তমান পাসওয়ার্ড সঠিক নয়");
  const passwordHash = await hashPassword(newPassword);
  await env.DB.prepare("UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?")
    .bind(passwordHash, nowIso(), user.id)
    .run();
  // Log out every other session, but keep this one: it gets a fresh cookie
  // with the new session version.
  const settings = await getSettings(env.DB);
  const newVersion = await bumpSessionVersion(env, user.id);
  const headers = {};
  if (newVersion !== null) {
    headers["Set-Cookie"] = await createSessionCookie(user.id, request, env, settingInt(settings, "session_days", 90), newVersion);
  }
  await logActivity(env.DB, { actorUser: user, category: "account", actionText: "পাসওয়ার্ড পরিবর্তন করেছেন" });
  await sendTelegramToUser(env, settings, user, "password_changed");
  return ok({ changed: true }, { headers });
}

export async function handleLogout(request, env) {
  return ok({ loggedOut: true }, { headers: { "Set-Cookie": clearSessionCookie(request) } });
}

export async function handleMe(request, env) {
  const user = await getCurrentUser(request, env);
  return ok({ user: publicUserFields(user) });
}

function otpErrorMessage(result) {
  if (result === "expired") return "OTP মেয়াদ উত্তীর্ণ হয়েছে, আবার চেষ্টা করুন";
  if (result === "too_many_attempts") return "অনেকবার ভুল চেষ্টা হয়েছে, নতুন OTP নিন";
  return "OTP সঠিক নয়";
}

export { checkOtp, otpErrorMessage };
