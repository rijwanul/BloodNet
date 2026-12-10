// Admin "বিস্তারিত" popup: everything the platform holds about one user in a
// single read, including what the user keeps hidden from the public. Because
// it is private data it needs its own permission (view_user_details), every
// open is written to the activity log, and one admin can open it a limited
// number of times per hour.
import { ok, err, maskMobile } from "../lib/util.js";
import { getSettings, settingInt } from "../lib/settings.js";
import { logActivity } from "../lib/activity.js";
import { bumpWindowCounter } from "../lib/limits.js";
import { PERMISSIONS } from "../lib/permissions.js";
import { parsePrefs, SMS_PREF_TYPES } from "../lib/msgprefs.js";
import { statusLabel } from "../lib/callLabels.js";
import { parseMobileHistory } from "../lib/mobilechange.js";
import { rollbackInfo, PASSWORD_ROLLBACK_DAYS } from "../lib/password.js";
import { DEFAULT_VISIBILITY } from "./profile.js";
import { requirePerm } from "./admin.js";

// "Name (0171*****22)": the name, else the username, then the masked number.
export function maskedPersonLabel(name, username, mobile, settings) {
  const who = String(name || "").trim() || String(username || "").trim();
  const masked = mobile ? maskMobile(mobile, settings) : "";
  return who && masked ? `${who} (${masked})` : who || masked;
}

const safeJson = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };
const clip = (t, n) => (t && t.length > n ? t.slice(0, n) + "…" : t || "");
const optional = async (p, fallback) => { try { return await p; } catch (e) { if (/no such (table|column)/i.test(String((e && e.message) || e))) return fallback; throw e; } };

export async function handleUserDetails(request, env, idStr) {
  const { user: admin, resp } = await requirePerm(request, env, "view_user_details");
  if (resp) return resp;
  const id = parseInt(idStr, 10);
  if (!id) return err("ইউজার পাওয়া যায়নি", 404);

  const opens = await bumpWindowCounter(env, `userdetails:${admin.id}`, 120, 60);
  if (!opens.allowed) return err("অনেকবার ইউজারের বিস্তারিত দেখা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।", 429, { retryAfterSeconds: opens.retryAfterSeconds });

  const u = await env.DB.prepare("SELECT * FROM users WHERE id = ? AND deleted = 0").bind(id).first();
  if (!u) return err("ইউজার পাওয়া যায়নি", 404);
  const settings = await getSettings(env.DB);
  const label = maskedPersonLabel(u.name, u.username_display, u.mobile, settings);
  // The same admin opening the same profile again within 30 minutes of the
  // last logged view is not logged again (fixed window from the logged view).
  const firstView = await bumpWindowCounter(env, `udview:${admin.id}:${id}`, 1, 30);
  if (firstView.allowed) await logActivity(env.DB, { actorUser: admin, category: "admin", actionText: `ইউজারের বিস্তারিত তথ্য দেখেছেন: ${label}` });

  const basic = {
    id: u.id, name: u.name || null, username: u.username_display || null, isAdmin: !!u.is_admin, isRootAdmin: !!u.is_root_admin,
    disabled: !!u.disabled, createdAt: u.created_at, label,
  };
  // The root account's private details are for the root admin only.
  if (u.is_root_admin && !admin.is_root_admin) return ok({ restricted: true, user: basic });

  const person = (name, username, mobile, deleted) => (deleted ? "Deleted User" : maskedPersonLabel(name, username, mobile, settings));
  const callRow = (r, otherIsDonor) => ({
    id: r.id, createdAt: r.created_at, bloodGroup: r.blood_group,
    status: statusLabel(r.status, r.cannot_reason),
    other: person(r.o_name, r.o_username, r.o_mobile, r.o_deleted),
    direction: otherIsDonor ? "made" : "received",
  });

  const [loc, donations, donationCount, made, received, notifications, activity, bot] = await Promise.all([
    u.location_id ? env.DB.prepare("SELECT name FROM locations WHERE id = ?").bind(u.location_id).first() : Promise.resolve(null),
    env.DB.prepare("SELECT id, hospital_name, donation_date FROM donations WHERE user_id = ? ORDER BY donation_date DESC, id DESC LIMIT 10").bind(u.id).all(),
    env.DB.prepare("SELECT COUNT(*) AS c FROM donations WHERE user_id = ?").bind(u.id).first(),
    env.DB.prepare(`SELECT c.id, c.status, c.cannot_reason, c.blood_group, c.created_at, o.name AS o_name, o.username_display AS o_username, o.mobile AS o_mobile, o.deleted AS o_deleted
        FROM calls c JOIN users o ON o.id = c.donor_id WHERE c.requester_id = ? ORDER BY c.id DESC LIMIT 10`).bind(u.id).all(),
    env.DB.prepare(`SELECT c.id, c.status, c.cannot_reason, c.blood_group, c.created_at, o.name AS o_name, o.username_display AS o_username, o.mobile AS o_mobile, o.deleted AS o_deleted
        FROM calls c JOIN users o ON o.id = c.requester_id WHERE c.donor_id = ? ORDER BY c.id DESC LIMIT 10`).bind(u.id).all(),
    env.DB.prepare("SELECT kind, text, created_at, dismissed_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 10").bind(u.id).all(),
    env.DB.prepare("SELECT category, action_text, created_at FROM activity_log WHERE actor_user_id = ? ORDER BY id DESC LIMIT 50").bind(u.id).all(),
    u.telegram_bot_id ? optional(env.DB.prepare("SELECT name, bot_username FROM telegram_bots WHERE id = ?").bind(u.telegram_bot_id).first(), null) : Promise.resolve(null),
  ]);

  // Telegram: who they connected as, and the messages exchanged with the bot.
  const connected = !!u.telegram_user_id;
  let tgUsername = u.telegram_username || null;
  let tgLog = [];
  if (connected) {
    const rows = await optional(
      env.DB.prepare("SELECT created_at, chat_type, trigger_type, message_text, reply_text, from_username FROM telegram_messages WHERE from_user_id = ? OR chat_id = ? ORDER BY id DESC LIMIT 50")
        .bind(String(u.telegram_user_id), String(u.telegram_chat_id || "")).all(), { results: [] });
    tgLog = rows.results.map((m) => ({ createdAt: m.created_at, chatType: m.chat_type, trigger: m.trigger_type, text: clip(m.message_text, 300), reply: clip(m.reply_text, 300) }));
    if (!tgUsername) { const m = rows.results.find((r) => r.from_username); if (m) tgUsername = m.from_username; }
  }

  const prefs = parsePrefs(u.message_prefs);
  const smsLabel = Object.fromEntries(SMS_PREF_TYPES.map((t) => [t.key, t.label]));
  const perms = safeJson(u.permissions_json, []);
  const permLabel = Object.fromEntries(PERMISSIONS.map((p) => [p.key, p.label]));
  const vis = { ...DEFAULT_VISIBILITY, ...(safeJson(u.visibility_json, {}) || {}) };

  return ok({
    restricted: false,
    user: {
      ...basic,
      mobile: u.mobile,
      mobileHistory: parseMobileHistory(u.mobile_history_json),
      updatedAt: u.updated_at,
      mustChangePassword: !!u.must_change_password,
      passwordRollback: { ...rollbackInfo(u), days: PASSWORD_ROLLBACK_DAYS },
      permissions: u.is_admin ? perms.map((k) => ({ key: k, label: permLabel[k] || k })) : [],
      donor: {
        isDonor: !!u.is_donor, bloodGroup: u.blood_group, eligibilityStatus: u.eligibility_status,
        snoozeUntil: u.eligibility_snooze_until, snoozeReason: u.eligibility_snooze_reason, offSince: u.eligibility_off_since,
        lastDonationDate: u.last_donation_date, nextIntendedDonationDate: u.next_intended_donation_date,
        note: u.donor_note, address: u.address_summary, location: loc ? loc.name : null, lastEligibilityChangeNote: u.last_eligibility_change_note,
      },
      privacy: { visibility: vis, publicProfileView: u.public_profile_view || "tabs" },
      counters: {
        callsMade: u.total_calls_made, callsReceived: u.total_calls_received, donorsManaged: u.donors_managed_count,
        donations: donationCount ? donationCount.c : 0, extraDonations: u.extra_donation_count || 0,
      },
      sms: {
        allOff: prefs.sms_all_off,
        off: Object.entries(prefs.sms).filter(([, v]) => v === false).map(([k]) => smsLabel[k] || k),
        userInitiatedToday: u.sms_count_date ? u.sms_user_initiated_count : 0, systemToday: u.sms_count_date ? u.sms_system_count : 0, countDate: u.sms_count_date,
        userLimitOverride: u.sms_user_initiated_limit_override, systemLimitOverride: u.sms_system_limit_override,
        total: u.sms_notification_count, totalSent: u.sms_total_sent,
        defaultUserLimit: settingInt(settings, "sms_daily_limit_user_initiated", 3), defaultSystemLimit: settingInt(settings, "sms_daily_limit_system", 3),
      },
      telegram: {
        connected, telegramId: connected ? String(u.telegram_user_id) : null, username: tgUsername, bot: bot ? { name: bot.name, username: bot.bot_username } : null,
        connectedAt: u.telegram_connected_at, allOff: prefs.tg_all_off,
        off: Object.entries(prefs.telegram).filter(([, v]) => v === false).map(([k]) => k),
      },
    },
    donations: donations.results.map((d) => ({ id: d.id, hospital: d.hospital_name, date: d.donation_date })),
    callsMade: made.results.map((r) => callRow(r, true)),
    callsReceived: received.results.map((r) => callRow(r, false)),
    notifications: notifications.results.map((n) => ({ kind: n.kind, text: clip(n.text, 200), createdAt: n.created_at, dismissed: !!n.dismissed_at })),
    activity: activity.results.map((a) => ({ category: a.category, text: a.action_text, createdAt: a.created_at })),
    telegramLog: tgLog,
  });
}
