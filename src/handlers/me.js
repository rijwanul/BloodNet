import { ok, err, readJson } from "../lib/util.js";
import { getSettings } from "../lib/settings.js";
import { getCurrentUser } from "../lib/authctx.js";
import { logActivity } from "../lib/activity.js";
import { ensureDateReminder, holdBackDateReminder, homeNotifications } from "../lib/notifications.js";
import { parsePrefs, visibleSmsTypes, applyPrefsUpdate } from "../lib/msgprefs.js";
import { visibleTelegramTypes, telegramFeatureOn, getPrimaryBot, sendTelegramToUser } from "../lib/telegramMessages.js";
import { PAIR_TTL_SECONDS, pairKey } from "./telegramAccount.js";

// ---------------------------------------------------------------- messages
// GET /api/me/messages -> what the More page shows: the master "all SMS" state
// and one row per SMS type the admin has switched on.
export async function handleMessagesGet(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  const settings = await getSettings(env.DB);
  return ok({
    smsAllOff: parsePrefs(user.message_prefs).sms_all_off,
    sms: visibleSmsTypes(settings, user.message_prefs, user),
  });
}

// PUT /api/me/messages { smsAllOff?: bool, sms?: { <type>: bool } }
export async function handleMessagesUpdate(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  const body = await readJson(request);
  const next = applyPrefsUpdate(user.message_prefs, body);
  await env.DB.prepare("UPDATE users SET message_prefs = ? WHERE id = ?").bind(next, user.id).run();
  const settings = await getSettings(env.DB);
  if (body.smsAllOff !== undefined) {
    await logActivity(env.DB, { actorUser: user, category: "settings", actionText: body.smsAllOff ? "সকল এসএমএস বন্ধ করেছেন" : "এসএমএস আবার চালু করেছেন" });
    // Switched off just now: tell them on Telegram too (how to turn it back on).
    if (body.smsAllOff && !parsePrefs(user.message_prefs).sms_all_off) {
      await sendTelegramToUser(env, settings, { ...user, message_prefs: next }, "sms_turned_off");
    }
  }
  return ok({ smsAllOff: parsePrefs(next).sms_all_off, sms: visibleSmsTypes(settings, next, user) });
}

// ----------------------------------------------------------- notifications
export async function handleNotificationsList(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  await ensureDateReminder(env.DB, user);
  const { results } = await env.DB
    .prepare("SELECT id, kind, text, created_at, dismissed_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 10")
    .bind(user.id)
    .all();
  return ok({ notifications: results });
}

export async function handleNotificationsClear(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  await env.DB.prepare("DELETE FROM notifications WHERE user_id = ?").bind(user.id).run();
  // Clearing counts as dismissing the date reminder: it will not pop straight
  // back (it returns after 30 days, or at once if the donation date changes).
  await holdBackDateReminder(env.DB, user);
  return ok({ cleared: true });
}

// Home page stack for any logged-in user (donors get the same data inside
// /api/donor/status).
export async function handleNotificationsHome(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  const home = await homeNotifications(env.DB, user.id);
  return ok({ notifications: home.notifications, moreNotifications: home.more });
}

// "আরো N টি নটিফিকেশন": dismisses everything still stacked on the home page.
export async function handleNotificationsDismissAll(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  const reminder = await env.DB.prepare("SELECT id FROM notifications WHERE user_id = ? AND kind = 'date_reminder' AND dismissed_at IS NULL LIMIT 1").bind(user.id).first();
  await env.DB.prepare("UPDATE notifications SET dismissed_at = datetime('now') WHERE user_id = ? AND dismissed_at IS NULL AND kind != 'call_outcome'").bind(user.id).run();
  if (reminder) await holdBackDateReminder(env.DB, user);
  return ok({ dismissed: true });
}

export async function handleNotificationDismiss(request, env, id) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  const row = await env.DB.prepare("SELECT kind FROM notifications WHERE id = ? AND user_id = ? AND dismissed_at IS NULL").bind(id, user.id).first();
  if (row) {
    await env.DB.prepare("UPDATE notifications SET dismissed_at = datetime('now') WHERE id = ? AND user_id = ?").bind(id, user.id).run();
    if (row.kind === "date_reminder") await holdBackDateReminder(env.DB, user);
  }
  return ok({ dismissed: true });
}

// ---------------------------------------------------------------- telegram
async function telegramState(env, user) {
  const settings = await getSettings(env.DB);
  const primary = await getPrimaryBot(env.DB);
  const prefs = parsePrefs(user.message_prefs);
  return {
    available: telegramFeatureOn(settings) && !!primary,
    botUsername: primary ? primary.bot_username : null,
    connected: !!user.telegram_user_id,
    connectedAt: user.telegram_connected_at || null,
    tgAllOff: prefs.tg_all_off,
    types: visibleTelegramTypes(settings, user.message_prefs, user),
  };
}

export async function handleTelegramGet(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  return ok(await telegramState(env, user));
}

// POST /api/me/telegram/connect -> { url } : a single-use code (15 minutes) in a
// t.me link to the primary bot. The code is tied to THIS logged-in account; in
// the chat the person then also types their BloodNet mobile number.
export async function handleTelegramConnect(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  const settings = await getSettings(env.DB);
  const primary = await getPrimaryBot(env.DB);
  if (!telegramFeatureOn(settings) || !primary || !primary.bot_username) return err("টেলিগ্রাম কানেকশন এখন চালু নেই");
  if (user.telegram_user_id) return err("আপনার একাউন্ট ইতিমধ্যে কানেক্টেড");
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  const code = Array.from(bytes).map((b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
  const oldCode = await env.KV.get(`tgpairuser:${user.id}`);
  if (oldCode) await env.KV.delete(pairKey(oldCode));
  await env.KV.put(pairKey(code), JSON.stringify({ userId: user.id }), { expirationTtl: PAIR_TTL_SECONDS });
  await env.KV.put(`tgpairuser:${user.id}`, code, { expirationTtl: PAIR_TTL_SECONDS });
  return ok({ url: `https://t.me/${primary.bot_username}?start=${code}`, expiresInSeconds: PAIR_TTL_SECONDS });
}

export async function handleTelegramDisconnect(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  await env.DB.prepare("UPDATE users SET telegram_user_id = NULL, telegram_chat_id = NULL, telegram_bot_id = NULL, telegram_connected_at = NULL WHERE id = ?").bind(user.id).run();
  await logActivity(env.DB, { actorUser: user, category: "account", actionText: "টেলিগ্রাম একাউন্ট ডিসকানেক্ট করেছেন" });
  return ok({ disconnected: true });
}

// PUT /api/me/telegram { tgAllOff?, telegram?: { type: bool } }
export async function handleTelegramUpdate(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  const body = await readJson(request);
  const next = applyPrefsUpdate(user.message_prefs, { tgAllOff: body.tgAllOff, telegram: body.telegram });
  await env.DB.prepare("UPDATE users SET message_prefs = ? WHERE id = ?").bind(next, user.id).run();
  return ok(await telegramState(env, { ...user, message_prefs: next }));
}
