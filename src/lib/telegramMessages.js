// Telegram messages sent to a connected user's own chat (not the public
// blood-group bot replies in telegram.js). Every type has an admin on/off
// switch and an admin-editable text (settings tg_enabled_<key> and tg_<key>),
// and, for the ones a person may control, a switch on their own Telegram page.
//
// Telegram follows each type's own switch only: it does not use the SMS
// daily limit or the SMS API key. OTPs and passwords are NEVER sent here.
import { sendMessage } from "./telegramApi.js";
import { fillTemplate, smsVarsFromRow } from "./sms.js";
import { logActivity } from "./activity.js";
import { parsePrefs, telegramBlockedByUser } from "./msgprefs.js";

// user:      the person can switch this type on/off themselves (Telegram page)
// donorOnly: only people in donor mode ever get it
// defaultOn: what a MISSING admin switch means
export const TELEGRAM_TYPES = [
  { key: "call_status", user: true, donorOnly: true, defaultOn: true,
    label: "কল ষ্ট্যাটাস", hint: "কেউ আপনাকে কল করার পর ষ্ট্যাটাস এর মাধ্যমে আপনি রক্ত দিতে পারবেন কিনা জানালে।",
    defaultText: "📞 কলের খবর! আপনার এলিজিবিলিটি একটি কলের কারণে পরিবর্তন হয়েছে। ষ্ট্যাটাস: {status} 🩸" },
  { key: "donation_reminder", user: true, donorOnly: true, defaultOn: true,
    label: "রক্তদানের তথ্য আপডেট রিমাইন্ডার", hint: "কলে রক্ত দিতে পারবেন বলার ৪৮ ঘন্টা পরেও আপডেট না করলে",
    defaultText: "🩸 ({siteTitle}) সম্প্রতি রক্তদান করেছেন? এন্ট্রি বা ষ্ট্যাটাস আপডেট করে দিন, আমরা অপেক্ষায় আছি! 😊" },
  { key: "eligibility_reopened", user: true, donorOnly: true, defaultOn: true,
    label: "ON করার রিমাইন্ডার", hint: "সাময়িক বিরতি শেষ হলে, অথবা অনেকদিন OFF থাকলে",
    defaultText: "🎉 {siteTitle}: রক্তদানের সময় হয়েছে! করে থাকলে প্রোফাইল আপডেট করে নিন এখনই। আপনার ডোনেশন status এখন {state}। ❤️" },
  { key: "eligibility_unknown_date", user: true, donorOnly: true, defaultOn: false,
    label: "শেষ রক্তদানের তারিখ আপডেট রিমাইন্ডার", hint: "শেষ রক্তদানের তারিখ জানা না থাকলে",
    defaultText: "🗓 ({siteTitle}) আপনার সর্বশেষ রক্তদানের তারিখ জানা নেই! একটু আপডেট করে দিন 🙏 রক্তদানের জন্য প্রস্তুত থাকলে ON করে দিন 🩸" },
  { key: "call_alert", user: true, donorOnly: true, defaultOn: true,
    label: "কল আসছে", hint: "কেউ আপনার নাম্বার দেখে কল করতে যাচ্ছেন জানালে",
    defaultText: "📞 {caller} কিছুক্ষণের মধ্যে আপনাকে কল করতে পারেন। ফোনটা হাতের কাছে রাখুন! 😉" },
  { key: "availability_changed", user: true, donorOnly: true, defaultOn: true,
    label: "ডোনেশন status পরিবর্তন", hint: "আপনি ওয়েবসাইটে ON/OFF করলে নিশ্চিতকরণ",
    defaultText: "🔄 আপনার ডোনেশন status {state} করা হয়েছে! 👍" },
  { key: "password_changed", user: true, donorOnly: false, defaultOn: true,
    label: "পাসওয়ার্ড পরিবর্তন", hint: "আপনার পাসওয়ার্ড বদলালে (পাসওয়ার্ড লেখা থাকে না)",
    defaultText: "🔐 আপনার {siteTitle} একাউন্টের পাসওয়ার্ড পরিবর্তন করা হয়েছে। আপনি না করে থাকলে এখনই পাসওয়ার্ড বদলে নিন! 🚨" },
  // The two below only follow the master "all Telegram messages" switch.
  { key: "sms_turned_off", user: false, donorOnly: false, defaultOn: true,
    label: "SMS বন্ধ হয়েছে", hint: "",
    defaultText: "🔕 আপনার সকল SMS বন্ধ করা হয়েছে। আবার চালু করতে লিখুন /start-sms 📩" },
  { key: "stop_notice", user: false, donorOnly: false, defaultOn: true,
    label: "সকল SMS বন্ধ করার নোটিশ", hint: "",
    defaultText: "📩 SMS বেশি লাগছে? সকল SMS বন্ধ করতে লিখুন /stop-sms 🙂" },
];

export const TELEGRAM_VARIABLES = [...["siteTitle", "state", "toggle", "otp", "password", "status"], "caller"];

export function tgEnabledByAdmin(settings, type) {
  const v = settings[`tg_enabled_${type.key}`];
  if (v === undefined) return type.defaultOn;
  return type.defaultOn ? v !== "0" : v === "1";
}

// Types a person sees on their Telegram page: admin-enabled, user-controllable,
// and applicable to their role.
export function visibleTelegramTypes(settings, prefsJson, user) {
  const p = parsePrefs(prefsJson);
  return TELEGRAM_TYPES.filter((t) => t.user && tgEnabledByAdmin(settings, t) && (!t.donorOnly || (user && user.is_donor)))
    .map((t) => ({ key: t.key, label: t.label, hint: t.hint, enabled: p.telegram[t.key] !== false }));
}

export function telegramFeatureOn(settings) {
  return settings.telegram_connect_enabled !== "0";
}

export async function getPrimaryBot(db) {
  return db.prepare("SELECT * FROM telegram_bots WHERE is_primary = 1 AND is_active = 1 LIMIT 1").first();
}

// Sends one Telegram message of this type to the person, if every rule allows
// it. `user` is a users row (needs id, mobile, is_donor, eligibility_status,
// telegram_chat_id, telegram_bot_id, message_prefs). Never throws.
// Returns { sent, reason }.
export async function sendTelegramToUser(env, settings, user, typeKey, extra = {}) {
  try {
    const type = TELEGRAM_TYPES.find((t) => t.key === typeKey);
    if (!type || !user) return { sent: false, reason: "unknown" };
    if (!telegramFeatureOn(settings) || !tgEnabledByAdmin(settings, type)) return { sent: false, reason: "type_disabled" };
    if (!user.telegram_chat_id || !user.telegram_bot_id) return { sent: false, reason: "not_connected" };
    if (type.donorOnly && !user.is_donor) return { sent: false, reason: "not_applicable" };
    if (telegramBlockedByUser(user.message_prefs, typeKey)) return { sent: false, reason: "user_opted_out" };

    const bot = await env.DB.prepare("SELECT id, bot_token FROM telegram_bots WHERE id = ? AND is_active = 1").bind(user.telegram_bot_id).first();
    if (!bot) return { sent: false, reason: "no_bot" };

    const template = settings[`tg_${typeKey}`] || type.defaultText;
    const vars = { ...smsVarsFromRow(settings, user, extra), caller: "", ...extra };
    const text = fillTemplate(template, vars, settings);
    const res = await sendMessage(bot.bot_token, user.telegram_chat_id, text);
    if (!res.ok) {
      // The person blocked the bot: treat as "all Telegram messages off" so we
      // stop trying. /start-notification (or messaging the bot) turns it back on.
      if (res.errorCode === 403) {
        await env.DB
          .prepare("UPDATE users SET message_prefs = json_set(COALESCE(message_prefs, '{}'), '$.tg_all_off', json('true')) WHERE id = ?")
          .bind(user.id)
          .run();
      }
      await logActivity(env.DB, { category: "system", actionText: `টেলিগ্রাম মেসেজ পাঠানো যায়নি (${typeKey}): ${user.mobile} - ${res.description}` });
      return { sent: false, reason: res.description };
    }
    await logActivity(env.DB, { category: "system", actionText: `টেলিগ্রাম মেসেজ পাঠানো হয়েছে (${typeKey}): ${user.mobile}` });
    return { sent: true };
  } catch (e) {
    return { sent: false, reason: String((e && e.message) || e) };
  }
}
