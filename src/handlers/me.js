import { ok, err, readJson } from "../lib/util.js";
import { getSettings } from "../lib/settings.js";
import { getCurrentUser } from "../lib/authctx.js";
import { logActivity } from "../lib/activity.js";
import { parsePrefs, visibleSmsTypes, applyPrefsUpdate } from "../lib/msgprefs.js";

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
  if (body.smsAllOff !== undefined) {
    await logActivity(env.DB, { actorUser: user, category: "settings", actionText: body.smsAllOff ? "সকল এসএমএস বন্ধ করেছেন" : "এসএমএস আবার চালু করেছেন" });
  }
  const settings = await getSettings(env.DB);
  return ok({ smsAllOff: parsePrefs(next).sms_all_off, sms: visibleSmsTypes(settings, next, user) });
}

// ----------------------------------------------------------- notifications
export async function handleNotificationsList(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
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
  return ok({ cleared: true });
}

export async function handleNotificationDismiss(request, env, id) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  await env.DB
    .prepare("UPDATE notifications SET dismissed_at = datetime('now') WHERE id = ? AND user_id = ? AND dismissed_at IS NULL")
    .bind(id, user.id)
    .run();
  return ok({ dismissed: true });
}
