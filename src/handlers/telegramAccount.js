// Account features of the Telegram bot, in private chats: connecting a
// BloodNet account, and the commands a connected person can use.
//
//   /start <code>          finish connecting (the link from the website)
//   /start, /help          short help
//   /menu                  the main menu (also shown by /start and /help)
//   /status                see / change availability (ON, OFF, pause 2h/6h/today/until a date)
//   /donated               add a donation: pick or type the date, then the hospital (optional)
//   /profile               a forwardable message with the public profile and an "ওপেন প্রোফাইল" button
//   /connect               a button that opens the website's connection page
//   /disconnect            disconnect (asks to confirm)
//   /stop-notification     stop all Telegram messages from us
//   /start-notification    start them again
//   /stop-sms              stop all SMS (asks to confirm)
//   /start-sms             start SMS again
//
// Everything else (blood-group questions, /blood, ...) is NOT handled here:
// handleAccountMessage returns false and telegram.js carries on exactly as
// before. A person is identified by their Telegram user id only.
import { sendMessage, answerCallbackQuery, editMessageText } from "../lib/telegramApi.js";
import { getSettings } from "../lib/settings.js";
import { logActivity } from "../lib/activity.js";
import { nowIso } from "../lib/util.js";
import { applyPrefsUpdate, parsePrefs } from "../lib/msgprefs.js";
import { telegramFeatureOn, getPrimaryBot } from "../lib/telegramMessages.js";
import { applyEligibility, recordDonation, dhakaToday } from "../lib/eligibility.js";
import { bnDate, bnDhakaDateTime } from "../lib/notifications.js";
import { strangerProfileView } from "./profile.js";

export const PAIR_TTL_SECONDS = 15 * 60;   // how long a connect code works
const CONV_TTL_SECONDS = 10 * 60;          // how long the bot waits for the next typed answer
const MAX_MOBILE_TRIES = 3;

const BN_TO_EN = { "০": "0", "১": "1", "২": "2", "৩": "3", "৪": "4", "৫": "5", "৬": "6", "৭": "7", "৮": "8", "৯": "9" };

// Any way of writing a Bangladeshi mobile -> 01XXXXXXXXX (or "" if it is not one).
export function normalizeMobile(text) {
  let d = String(text || "").replace(/[০-৯]/g, (c) => BN_TO_EN[c]).replace(/\D/g, "");
  if (d.startsWith("880")) d = "0" + d.slice(3);
  else if (d.startsWith("88") && d.length === 13) d = d.slice(2);
  return /^01[3-9]\d{8}$/.test(d) ? d : "";
}

// A typed date: 20-11-2026, 20/11/2026, 20.11.2026 or 2026-11-20 (Bengali digits ok)
// -> "YYYY-MM-DD", or null when it is not a real date.
export function parseUserDate(text) {
  const t = String(text || "").replace(/[০-৯]/g, (c) => BN_TO_EN[c]).trim();
  let y, mo, d;
  let m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else {
    m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    if (!m) return null;
    d = +m[1]; mo = +m[2]; y = +m[3];
  }
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function baseUrl(env) { return (env.PUBLIC_SEEK_BASE_URL || "").replace(/\/+$/, ""); }
const convKey = (botId, chatId) => `tgconv:${botId}:${chatId}`;
export const pairKey = (code) => `tgpair:${code}`;

const HELP_TEXT =
  "🤖 আমি যা যা পারি:\n" +
  "/menu 🏠 মেইন মেনু\n" +
  "/status 🩸 ডোনেশন status দেখুন ও বদলান\n" +
  "/donated 💉 রক্তদানের তথ্য যোগ করুন\n" +
  "/profile 👤 প্রোফাইল (বন্ধুদের ফরোয়ার্ড করুন!)\n" +
  "/stop-notification 🔕 টেলিগ্রাম নোটিফিকেশন বন্ধ\n" +
  "/start-notification 🔔 টেলিগ্রাম নোটিফিকেশন চালু\n" +
  "/stop-sms 📵 সব SMS বন্ধ\n" +
  "/start-sms 📩 SMS আবার চালু\n" +
  "/disconnect 🔌 একাউন্ট ডিসকানেক্ট";

async function say(bot, chatId, text, options = {}) {
  return sendMessage(bot.bot_token, chatId, text, options);
}
function connectButton(env) {
  return { reply_markup: { inline_keyboard: [[{ text: "🔗 কানেক্ট করুন", url: `${baseUrl(env)}/telegram` }]] } };
}

const MENU_BUTTON = { reply_markup: { inline_keyboard: [[{ text: "🏠 মেইন মেনু", callback_data: "m:menu" }]] } };

function mainMenu(env, user) {
  const prefs = parsePrefs(user.message_prefs);
  const rows = [];
  if (user.is_donor) {
    rows.push([{ text: "🩸 আমার অবস্থা", callback_data: "m:status" }, { text: "💉 রক্ত দিয়েছি", callback_data: "m:donated" }]);
  } else {
    rows.push([{ text: "🩸 ডোনার মোড চালু করুন", url: `${baseUrl(env)}/join` }]);
  }
  rows.push([{ text: "👤 আমার প্রোফাইল", callback_data: "m:profile" }]);
  rows.push([{ text: prefs.sms_all_off ? "📩 SMS চালু করুন" : "📵 SMS বন্ধ করুন", callback_data: "m:sms" }]);
  rows.push([{ text: prefs.tg_all_off ? "🔔 নোটিফিকেশন চালু করুন" : "🔕 নোটিফিকেশন বন্ধ করুন", callback_data: "m:notif" }]);
  rows.push([{ text: "🔌 ডিসকানেক্ট", callback_data: "m:disc" }, { text: "🙋 সাহায্য", callback_data: "m:help" }]);
  return { reply_markup: { inline_keyboard: rows } };
}

async function showMenu(env, bot, chatId, user, intro) {
  const text = `${intro ? intro + "\n\n" : ""}🏠 মেইন মেনু। কী করতে চান, রক্তযোদ্ধা? 🦸`;
  await say(bot, chatId, text, mainMenu(env, user));
  return text;
}

function statusLine(user) {
  if (user.eligibility_status === "on") return "🟢 ডোনেশন status: ON";
  if (user.eligibility_status === "snoozed") {
    return `😴 ডোনেশন status: সাময়িক বিরতি${user.eligibility_snooze_until ? ` (${bnDhakaDateTime(user.eligibility_snooze_until)} পর্যন্ত)` : ""}`;
  }
  return "🔴 ডোনেশন status: OFF";
}

async function showStatus(env, bot, chatId, user) {
  if (!user.is_donor) {
    const t = "🙈 আপনি এখন ডোনার মোডে নেই। রক্তযোদ্ধা হতে নিচের বাটনে ক্লিক করুন! 🩸";
    await say(bot, chatId, t, { reply_markup: { inline_keyboard: [[{ text: "🩸 ডোনার মোড চালু করুন", url: `${baseUrl(env)}/join` }]] } });
    return t;
  }
  const text = [statusLine(user), `💉 সর্বশেষ রক্তদান: ${user.last_donation_date ? bnDate(user.last_donation_date) : "জানা নেই"}`, "", "কী করবেন, বেছে নিন 👇", "(OFF করলে নিজে ON না করা পর্যন্ত বন্ধ থাকবে)"].join("\n");
  await say(bot, chatId, text, {
    reply_markup: { inline_keyboard: [
      [{ text: "✅ ON করুন", callback_data: "st:on" }, { text: "⛔ OFF করুন", callback_data: "st:off" }],
      [{ text: "⏱ ২ ঘন্টা", callback_data: "st:2h" }, { text: "⏰ ৬ ঘন্টা", callback_data: "st:6h" }],
      [{ text: "🌙 আজকের জন্য", callback_data: "st:today" }, { text: "📅 তারিখ দিন", callback_data: "st:date" }],
      [{ text: "🏠 মেইন মেনু", callback_data: "m:menu" }],
    ] },
  });
  return text;
}

// st:on | st:off | st:2h | st:6h | st:today
async function changeStatus(env, bot, chatId, user, kind) {
  if (!user.is_donor) return showStatus(env, bot, chatId, user);
  const r = kind === "on"
    ? await applyEligibility(env, user, { action: "on" }, "টেলিগ্রাম")
    : await applyEligibility(env, user, { action: "off", snoozeType: kind === "today" ? "today_off" : kind === "off" ? undefined : kind }, "টেলিগ্রাম");
  let t;
  if (r.status === "on") t = "🟢 আপনার ডোনেশন status ON করা হয়েছে। রক্তের জন্য আপনি তৈরি! 💪";
  else if (r.status === "off") t = "🔴 আপনার ডোনেশন status OFF করা হয়েছে। আবার চালু না করা পর্যন্ত OFF থাকবে, একটু জিরিয়ে নিন 😴";
  else t = `😴 আপনার ডোনেশন status ${bnDhakaDateTime(r.until)} পর্যন্ত বিরতিতে থাকবে, তারপর নিজে থেকে ON হবে। ⏰`;
  await say(bot, chatId, t, MENU_BUTTON);
  return t;
}

async function askSnoozeDate(env, bot, chatId, user) {
  await env.KV.put(convKey(bot.id, chatId), JSON.stringify({ step: "await_snooze_date", userId: user.id }), { expirationTtl: CONV_TTL_SECONDS });
  const t = "📅 কোন তারিখ পর্যন্ত বিরতিতে থাকবেন? তারিখটা লিখে ফেলুন (যেমন 25-12-2026) ✍️";
  await say(bot, chatId, t);
  return t;
}

async function askDonationDate(env, bot, chatId, user) {
  if (!user.is_donor) return showStatus(env, bot, chatId, user);
  await env.KV.put(convKey(bot.id, chatId), JSON.stringify({ step: "await_donation_date", userId: user.id }), { expirationTtl: CONV_TTL_SECONDS });
  const t = "💉 কবে রক্ত দিয়েছেন? নিচে বেছে নিন, নয়তো তারিখ লিখে দিন (যেমন 20-11-2026) ✍️";
  await say(bot, chatId, t, { reply_markup: { inline_keyboard: [[{ text: "☀️ আজ", callback_data: "dn:today" }, { text: "🌤 গতকাল", callback_data: "dn:yest" }]] } });
  return t;
}

async function askHospital(env, bot, chatId, user, date) {
  await env.KV.put(convKey(bot.id, chatId), JSON.stringify({ step: "await_hospital", userId: user.id, date }), { expirationTtl: CONV_TTL_SECONDS });
  const t = `📅 তারিখ: ${bnDate(date)}\n🏥 কোন হাসপাতালে রক্ত দিয়েছেন? নামটা লিখে দিন, না চাইলে Skip চাপুন 👇`;
  await say(bot, chatId, t, { reply_markup: { inline_keyboard: [[{ text: "⏭ Skip", callback_data: "dn:skip" }]] } });
  return t;
}

async function finishDonation(env, bot, chatId, user, date, hospitalName) {
  await env.KV.delete(convKey(bot.id, chatId));
  const r = await recordDonation(env, user, { date, hospitalName }, "টেলিগ্রাম");
  const tail = r.onNow ? "🟢 আপনার ডোনেশন status ON আছে।" : `😴 আপনার ডোনেশন status ${bnDhakaDateTime(r.until)} পর্যন্ত বিরতিতে থাকবে, তারপর নিজে থেকে ON হবে।`;
  const t = `🎉 ধন্যবাদ, রক্তযোদ্ধা! রক্তদানের তথ্য যোগ হয়েছে (${bnDate(date)}${hospitalName ? `, ${hospitalName}` : ""})।\n${tail}`;
  await say(bot, chatId, t, MENU_BUTTON);
  return t;
}

// The date for the donation: not in the future, not absurdly old.
function donationDateError(date) {
  if (date > dhakaToday()) return "🙈 ভবিষ্যতের তারিখ তো দেওয়া যাবে না! আবার লিখুন।";
  if (date < "1980-01-01") return "🤔 তারিখটি সঠিক মনে হচ্ছে না। আবার লিখুন।";
  return null;
}

// A forwardable summary of the public profile: only what a stranger sees on the
// profile page (never the mobile number), plus the link as a button AND as text.
async function showProfile(env, bot, chatId, user) {
  const settings = await getSettings(env.DB);
  const v = await strangerProfileView(env, user);
  const base = ((settings.profile_share_base_url || "").trim() || baseUrl(env)).replace(/\/+$/, "");
  const url = v.username ? `${base}/${v.username}` : null;
  const bn = (n) => String(n).replace(/\d/g, (d) => "০১২৩৪৫৬৭৮৯"[d]);
  // Name and blood group each get their own line and emoji. No name: no name line
  // (never a "no name" placeholder).
  const lines = [];
  const name = (v.name || "").trim();
  if (name) lines.push(`👤 ${name}`);
  if (v.isDonor && v.bloodGroup) lines.push(`🩸 রক্তের গ্রুপ: ${v.bloodGroup}`);
  if (v.isDonor && v.eligibilityLabel) lines.push(`${v.eligibilityLabel === "চালু আছে" ? "🟢" : v.eligibilityLabel === "বন্ধ" ? "🔴" : "😴"} ডোনেশন status: ${v.eligibilityLabel === "চালু আছে" ? "ON" : v.eligibilityLabel === "বন্ধ" ? "OFF" : v.eligibilityLabel}`);
  if (v.totalDonations !== null && v.totalDonations > 0) lines.push(`💉 মোট রক্তদান: ${bn(v.totalDonations)} বার`);
  if (v.lastDonationDate) lines.push(`📅 সর্বশেষ রক্তদান: ${bnDate(v.lastDonationDate)}`);
  if (v.locationName) lines.push(`📍 এলাকা: ${v.locationName}`);
  if (v.addressSummary) lines.push(`🏠 ঠিকানা: ${v.addressSummary}`);
  if (v.note) lines.push(`📝 নোট: ${v.note}`);
  if (!lines.length) lines.push("🙂 প্রোফাইলে এখনো কোনো তথ্য নেই।");
  if (url) lines.push("", url);
  const text = lines.join("\n");
  await say(bot, chatId, text, url ? { reply_markup: { inline_keyboard: [[{ text: "🔗 ওপেন প্রোফাইল", url }]] } } : {});

  // A new / half-empty profile: a SEPARATE message below (so the profile message above
  // stays clean and forwardable) with buttons to finish the profile on the website.
  const missing = [];
  if (!name) missing.push("নাম");
  if (!user.address_summary && !user.location_id) missing.push("ঠিকানা বা এলাকা");
  if (missing.length) {
    const site = baseUrl(env);
    await say(bot, chatId, `✨ আপনার প্রোফাইলে এখনো কিছু তথ্য নেই (${missing.join(", ")})। ওয়েবসাইট থেকে যোগ করে নিন, তাহলে সবাই আপনাকে সহজে চিনবে! 😊`, {
      reply_markup: { inline_keyboard: [[{ text: "✏️ প্রোফাইল এডিট", url: `${site}/profile/edit` }, { text: "🔐 প্রাইভেসি", url: `${site}/profile/privacy` }]] },
    });
  }
  return text;
}

async function findUserByTelegram(env, telegramUserId) {
  return env.DB.prepare("SELECT * FROM users WHERE telegram_user_id = ? AND deleted = 0").bind(String(telegramUserId)).first();
}

async function savePrefs(env, user, patch) {
  const next = applyPrefsUpdate(user.message_prefs, patch);
  await env.DB.prepare("UPDATE users SET message_prefs = ? WHERE id = ?").bind(next, user.id).run();
  return next;
}

// The log row for an account message. Typed mobile numbers and connect codes
// are never stored word for word.
async function logAccount(env, bot, message, text, replyText, secret) {
  const chat = message.chat || {};
  await env.DB
    .prepare(
      `INSERT INTO telegram_messages (bot_id, chat_id, chat_type, chat_title, from_user_id, from_username, from_display_name, trigger_type,
         message_text, matched_blood_group, reply_tier, reply_text, inbound_message_id, outbound_message_id, created_at)
       VALUES (?, ?, 'private', NULL, ?, ?, ?, 'account', ?, NULL, 'account', ?, ?, NULL, ?)`
    )
    .bind(
      bot.id, String(chat.id), message.from ? String(message.from.id) : null, (message.from && message.from.username) || null,
      message.from ? [message.from.first_name, message.from.last_name].filter(Boolean).join(" ") : null,
      secret ? "[গোপন]" : text, replyText || null, String(message.message_id || ""), nowIso()
    )
    .run();
}

// Returns true when the message was an account message (handled here).
export async function handleAccountMessage(env, bot, message) {
  const settings = await getSettings(env.DB);
  if (!telegramFeatureOn(settings)) return false;
  const chat = message.chat || {};
  const from = message.from;
  if (chat.type !== "private" || !from) return false;
  const text = (message.text || "").trim();
  if (!text) return false;

  const cmdMatch = text.match(/^\/([A-Za-z][A-Za-z_-]*)(?:@\S+)?(?:\s+(\S+))?/);
  const cmd = cmdMatch ? cmdMatch[1].toLowerCase() : null;
  const arg = cmdMatch ? cmdMatch[2] || null : null;
  const reply = async (t, options) => { await say(bot, chat.id, t, options); return t; };

  // ---- waiting for a typed answer (the mobile number)?
  const conv = await env.KV.get(convKey(bot.id, chat.id));
  if (conv && !cmd) {
    const state = JSON.parse(conv);
    if (state.step === "await_mobile") {
      const out = await continuePairing(env, bot, chat, from, state, text);
      await logAccount(env, bot, message, text, out, true);
      return true;
    }
    // typed answers for /status (a date) and /donated (a date, then a hospital)
    const who = await findUserByTelegram(env, from.id);
    if (!who || who.id !== state.userId) { await env.KV.delete(convKey(bot.id, chat.id)); return false; }
    let out = null;
    if (state.step === "await_snooze_date") {
      const date = parseUserDate(text);
      if (!date) out = await reply("🤷 তারিখটি বুঝতে পারিনি। এভাবে লিখুন: 25-12-2026");
      else if (date <= dhakaToday()) out = await reply("🙈 ভবিষ্যতের তারিখ লিখুন (আজকের পরের কোনো দিন)।");
      else {
        await env.KV.delete(convKey(bot.id, chat.id));
        const r = await applyEligibility(env, who, { action: "off", snoozeType: "until_date", snoozeDate: date }, "টেলিগ্রাম");
        out = `😴 আপনার ডোনেশন status ${bnDhakaDateTime(r.until)} পর্যন্ত বিরতিতে থাকবে, তারপর নিজে থেকে ON হবে। ⏰`;
        await say(bot, chat.id, out, MENU_BUTTON);
      }
    } else if (state.step === "await_donation_date") {
      const date = parseUserDate(text);
      const bad = !date ? "🤷 তারিখটি বুঝতে পারিনি। এভাবে লিখুন: 20-11-2026" : donationDateError(date);
      if (bad) out = await reply(bad);
      else out = await askHospital(env, bot, chat.id, who, date);
    } else if (state.step === "await_hospital") {
      out = await finishDonation(env, bot, chat.id, who, state.date, text.slice(0, 100));
    }
    if (out !== null) { await logAccount(env, bot, message, text, out, false); return true; }
  }
  if (!cmd) return false;
  if (conv && cmd !== "start") await env.KV.delete(convKey(bot.id, chat.id)); // a command cancels any waiting question

  const known = ["start", "help", "menu", "status", "donated", "profile", "connect", "disconnect", "stop-notification", "start-notification", "stop-sms", "start-sms"];
  if (!known.includes(cmd)) return false;

  const user = await findUserByTelegram(env, from.id);
  let out;

  if (cmd === "start" && arg) {
    out = await beginPairing(env, bot, chat, from, arg, user);
    await logAccount(env, bot, message, text, out, true);
    return true;
  }

  if (cmd === "start" || cmd === "help" || cmd === "menu") {
    out = user
      ? await showMenu(env, bot, chat.id, user, cmd === "help" ? HELP_TEXT : "")
      : await reply("👋 স্বাগতম! আমি BloodNet-এর রক্তদাতা-বন্ধু বট 🩸\nআপনার একাউন্টের সাথে কানেক্ট করতে নিচের বাটনে ক্লিক করুন, তারপর ওয়েবসাইটের “কানেক্ট” বাটন চাপুন 👇", connectButton(env));
  } else if (cmd === "connect") {
    out = user
      ? await reply("✅ আপনার একাউন্ট তো আগেই কানেক্টেড! ডিসকানেক্ট করতে /disconnect লিখুন।")
      : await reply("🔗 কানেক্ট করতে নিচের বাটনে ক্লিক করুন। ওয়েবসাইটে লগইন করে “কানেক্ট” বাটন চাপলেই আমরা এখানে মিলব! 🤝", connectButton(env));
  } else if (!user) {
    out = await reply("🔒 এই কাজের জন্য আগে আপনার একাউন্ট কানেক্ট করতে হবে।", connectButton(env));
  } else if (cmd === "status") {
    out = await showStatus(env, bot, chat.id, user);
  } else if (cmd === "donated") {
    out = await askDonationDate(env, bot, chat.id, user);
  } else if (cmd === "profile") {
    out = await showProfile(env, bot, chat.id, user);
  } else if (cmd === "disconnect") {
    out = await reply("😢 সত্যিই এই টেলিগ্রাম একাউন্ট ডিসকানেক্ট করতে চান? আপনার খবর আর এখানে আসবে না।", {
      reply_markup: { inline_keyboard: [[{ text: "✅ হ্যাঁ", callback_data: "disc:yes" }, { text: "❌ না", callback_data: "disc:no" }]] },
    });
  } else if (cmd === "stop-notification") {
    await savePrefs(env, user, { tgAllOff: true });
    out = await reply("🔕 টেলিগ্রাম নোটিফিকেশন বন্ধ করা হয়েছে। আবার চালু করতে লিখুন /start-notification");
  } else if (cmd === "start-notification") {
    await savePrefs(env, user, { tgAllOff: false });
    out = await reply("🔔 টেলিগ্রাম নোটিফিকেশন চালু করা হয়েছে। আবার সব খবর পাবেন! 😊");
  } else if (cmd === "stop-sms") {
    if (parsePrefs(user.message_prefs).sms_all_off) {
      out = await reply("📵 আপনার সকল SMS আগে থেকেই বন্ধ আছে। চালু করতে লিখুন /start-sms");
    } else {
      out = await reply("🤔 আপনি কি আমাদের কাছ থেকে সকল এসএমএস পাওয়া বন্ধ করতে চান?", {
        reply_markup: { inline_keyboard: [[{ text: "✅ হ্যাঁ", callback_data: "sms:yes" }, { text: "❌ না", callback_data: "sms:no" }]] },
      });
    }
  } else if (cmd === "start-sms") {
    await savePrefs(env, user, { smsAllOff: false });
    await logActivity(env.DB, { actorUser: user, category: "settings", actionText: "এসএমএস আবার চালু করেছেন (টেলিগ্রাম)" });
    out = await reply("📩 SMS আবার চালু করা হয়েছে! 🎉");
  }
  await logAccount(env, bot, message, text, out, false);
  return true;
}

// /start <code>
async function beginPairing(env, bot, chat, from, code, user) {
  const say2 = async (t, options) => { await say(bot, chat.id, t, options); return t; };
  const raw = await env.KV.get(pairKey(code));
  if (!raw) return say2("⏰ কোডটি ভুল অথবা মেয়াদ শেষ হয়ে গেছে। ওয়েবসাইট থেকে আবার কানেক্ট করুন।", connectButton(env));
  const primary = await getPrimaryBot(env.DB);
  if (primary && primary.id !== bot.id) {
    return say2(`👉 অনুগ্রহ করে @${primary.bot_username} বটে কানেক্ট করুন।`);
  }
  const { userId } = JSON.parse(raw);
  const target = await env.DB.prepare("SELECT id, telegram_user_id, deleted FROM users WHERE id = ?").bind(userId).first();
  if (!target || target.deleted) return say2("🤷 একাউন্টটি পাওয়া যায়নি।");
  if (target.telegram_user_id) {
    return say2(String(target.telegram_user_id) === String(from.id)
      ? "✅ এই টেলিগ্রাম একাউন্ট ইতিমধ্যে আপনার একাউন্টের সাথে কানেক্টেড আছে।"
      : "🚫 এই BloodNet একাউন্ট আগে থেকেই অন্য একটি টেলিগ্রাম একাউন্টের সাথে কানেক্টেড। আগে সেটি ডিসকানেক্ট করুন।");
  }
  if (user) return say2("🚫 এই টেলিগ্রাম একাউন্ট ইতিমধ্যে অন্য একটি BloodNet একাউন্টের সাথে কানেক্টেড। আগে /disconnect করুন।");
  await env.KV.put(convKey(bot.id, chat.id), JSON.stringify({ step: "await_mobile", userId, code, tries: 0 }), { expirationTtl: CONV_TTL_SECONDS });
  return say2("🔐 নিশ্চিত করতে আপনার BloodNet একাউন্টের মোবাইল নাম্বারটি লিখুন (যেমন 01XXXXXXXXX) ✍️");
}

// The typed mobile number.
async function continuePairing(env, bot, chat, from, state, text) {
  const say2 = async (t, options) => { await say(bot, chat.id, t, options); return t; };
  const target = await env.DB.prepare("SELECT id, mobile, name, telegram_user_id, deleted FROM users WHERE id = ?").bind(state.userId).first();
  if (!target || target.deleted) { await env.KV.delete(convKey(bot.id, chat.id)); return say2("🤷 একাউন্টটি পাওয়া যায়নি।"); }
  const typed = normalizeMobile(text);
  if (typed && typed === target.mobile) {
    try {
      // Also remember their Telegram username (shown to admins in the user
      // details popup); until arc/migration_user_details.sql is run the
      // column does not exist and only the id is stored.
      let r;
      try {
        r = await env.DB
          .prepare("UPDATE users SET telegram_user_id = ?, telegram_chat_id = ?, telegram_bot_id = ?, telegram_connected_at = ?, telegram_username = ? WHERE id = ? AND telegram_user_id IS NULL")
          .bind(String(from.id), String(chat.id), bot.id, nowIso(), from.username || null, target.id)
          .run();
      } catch (e) {
        if (!/no such column/i.test(String((e && e.message) || e))) throw e;
        r = await env.DB
          .prepare("UPDATE users SET telegram_user_id = ?, telegram_chat_id = ?, telegram_bot_id = ?, telegram_connected_at = ? WHERE id = ? AND telegram_user_id IS NULL")
          .bind(String(from.id), String(chat.id), bot.id, nowIso(), target.id)
          .run();
      }
      if (!r.meta || r.meta.changes !== 1) { await env.KV.delete(convKey(bot.id, chat.id)); return say2("✅ এই একাউন্ট ইতিমধ্যে কানেক্টেড।"); }
    } catch {
      // the unique index: this Telegram account already belongs to another user
      await env.KV.delete(convKey(bot.id, chat.id));
      return say2("🚫 এই টেলিগ্রাম একাউন্ট ইতিমধ্যে অন্য একটি BloodNet একাউন্টের সাথে কানেক্টেড।");
    }
    await env.KV.delete(convKey(bot.id, chat.id));
    await env.KV.delete(pairKey(state.code));
    await logActivity(env.DB, { actorUser: target, category: "account", actionText: "টেলিগ্রাম একাউন্ট কানেক্ট করেছেন" });
    await say(bot, chat.id, "🎉 কানেকশন সফল হয়েছে! এখন থেকে আপনার জরুরি আপডেট এখানেই পাবেন 🚀");
    const fresh = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(target.id).first();
    await showMenu(env, bot, chat.id, fresh);
    return "কানেকশন সফল হয়েছে";
  }
  const tries = (state.tries || 0) + 1;
  if (tries >= MAX_MOBILE_TRIES) {
    await env.KV.delete(convKey(bot.id, chat.id));
    await env.KV.delete(pairKey(state.code));
    return say2("🚫 নাম্বার মিলছে না, তাই কোডটি বাতিল করা হয়েছে। ওয়েবসাইট থেকে আবার কানেক্ট করুন।", connectButton(env));
  }
  await env.KV.put(convKey(bot.id, chat.id), JSON.stringify({ ...state, tries }), { expirationTtl: CONV_TTL_SECONDS });
  return say2(`🤔 নাম্বার মিলছে না। আবার লিখুন (আর ${MAX_MOBILE_TRIES - tries} বার চেষ্টা করা যাবে)।`);
}

// Inline-button taps: "disc:yes|no", "sms:yes|no", "m:<menu item>", "st:<status>", "dn:<donation step>".
export async function handleAccountCallback(env, bot, cq) {
  const settings = await getSettings(env.DB);
  if (!telegramFeatureOn(settings)) return false;
  const data = String(cq.data || "");
  if (!/^(disc|sms):(yes|no)$/.test(data) && !/^(m|st|dn):[a-z0-9]+$/.test(data)) return false;
  const msg = cq.message || {};
  const chatId = msg.chat && msg.chat.id;
  await answerCallbackQuery(bot.bot_token, cq.id);
  if (!chatId || !cq.from) return true;
  const edit = (t) => editMessageText(bot.bot_token, chatId, msg.message_id, t);
  const log = async (reply) => logAccount(env, bot, { chat: msg.chat, from: cq.from, message_id: msg.message_id }, `[বাটন] ${data}`, reply, false);

  const user = await findUserByTelegram(env, cq.from.id);
  if (!user) { await edit("🙅 আপনার একাউন্ট কানেক্টেড নেই।"); return true; }
  const [kind, answer] = data.split(":");

  // ---- confirmations
  if (kind === "disc" || kind === "sms") {
    if (answer === "no") { await edit("👍 ঠিক আছে, কিছু পরিবর্তন করা হয়নি।"); return true; }
    if (kind === "disc") {
      await env.DB.prepare("UPDATE users SET telegram_user_id = NULL, telegram_chat_id = NULL, telegram_bot_id = NULL, telegram_connected_at = NULL WHERE id = ?").bind(user.id).run();
      await logActivity(env.DB, { actorUser: user, category: "account", actionText: "টেলিগ্রাম একাউন্ট ডিসকানেক্ট করেছেন" });
      await edit("👋 ডিসকানেক্ট করা হয়েছে। আবার কানেক্ট করতে লিখুন /connect");
    } else {
      await savePrefs(env, user, { smsAllOff: true });
      await logActivity(env.DB, { actorUser: user, category: "settings", actionText: "সকল এসএমএস বন্ধ করেছেন (টেলিগ্রাম)" });
      await edit("📵 সকল SMS বন্ধ করা হয়েছে। আপনি শুধুমাত্র OTP সংক্রান্ত SMS পাবেন। আবার চালু করতে লিখুন /start-sms");
    }
    return true;
  }

  // ---- main menu
  if (kind === "m") {
    let out = "";
    if (answer === "menu") out = await showMenu(env, bot, chatId, user);
    else if (answer === "status") out = await showStatus(env, bot, chatId, user);
    else if (answer === "donated") out = await askDonationDate(env, bot, chatId, user);
    else if (answer === "profile") out = await showProfile(env, bot, chatId, user);
    else if (answer === "help") out = await showMenu(env, bot, chatId, user, HELP_TEXT);
    else if (answer === "disc") {
      out = "😢 সত্যিই এই টেলিগ্রাম একাউন্ট ডিসকানেক্ট করতে চান? আপনার খবর আর এখানে আসবে না।";
      await say(bot, chatId, out, { reply_markup: { inline_keyboard: [[{ text: "✅ হ্যাঁ", callback_data: "disc:yes" }, { text: "❌ না", callback_data: "disc:no" }]] } });
    } else if (answer === "sms") {
      if (parsePrefs(user.message_prefs).sms_all_off) {
        await savePrefs(env, user, { smsAllOff: false });
        await logActivity(env.DB, { actorUser: user, category: "settings", actionText: "এসএমএস আবার চালু করেছেন (টেলিগ্রাম)" });
        out = await showMenu(env, bot, chatId, { ...user, message_prefs: applyPrefsUpdate(user.message_prefs, { smsAllOff: false }) }, "📩 SMS আবার চালু করা হয়েছে! 🎉");
      } else {
        out = "🤔 আপনি কি আমাদের কাছ থেকে সকল এসএমএস পাওয়া বন্ধ করতে চান?";
        await say(bot, chatId, out, { reply_markup: { inline_keyboard: [[{ text: "✅ হ্যাঁ", callback_data: "sms:yes" }, { text: "❌ না", callback_data: "sms:no" }]] } });
      }
    } else if (answer === "notif") {
      const off = !parsePrefs(user.message_prefs).tg_all_off;
      const next = await savePrefs(env, user, { tgAllOff: off });
      out = await showMenu(env, bot, chatId, { ...user, message_prefs: next }, off ? "🔕 টেলিগ্রাম নোটিফিকেশন বন্ধ করা হয়েছে।" : "🔔 টেলিগ্রাম নোটিফিকেশন চালু করা হয়েছে।");
    }
    await log(out);
    return true;
  }

  // ---- /status buttons
  if (kind === "st") {
    const out = answer === "date" ? await askSnoozeDate(env, bot, chatId, user) : await changeStatus(env, bot, chatId, user, answer);
    await log(out);
    return true;
  }

  // ---- /donated buttons
  if (kind === "dn") {
    let out = "";
    if (!user.is_donor) out = await showStatus(env, bot, chatId, user);
    else if (answer === "today" || answer === "yest") {
      const today = dhakaToday();
      const date = answer === "today" ? today : new Date(new Date(`${today}T00:00:00Z`).getTime() - 86400000).toISOString().slice(0, 10);
      out = await askHospital(env, bot, chatId, user, date);
    } else if (answer === "skip") {
      const raw = await env.KV.get(convKey(bot.id, chatId));
      const state = raw ? JSON.parse(raw) : null;
      if (state && state.step === "await_hospital" && state.userId === user.id) out = await finishDonation(env, bot, chatId, user, state.date, null);
      else { out = "⏰ সময় শেষ হয়ে গেছে। /donated লিখে আবার শুরু করুন।"; await say(bot, chatId, out); }
    }
    await log(out);
    return true;
  }
  return true;
}
