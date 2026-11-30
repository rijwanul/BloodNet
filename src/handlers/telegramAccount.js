// Account features of the Telegram bot, in private chats: connecting a
// BloodNet account, and the commands a connected person can use.
//
//   /start <code>          finish connecting (the link from the website)
//   /start, /help          short help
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

function baseUrl(env) { return (env.PUBLIC_SEEK_BASE_URL || "").replace(/\/+$/, ""); }
const convKey = (botId, chatId) => `tgconv:${botId}:${chatId}`;
export const pairKey = (code) => `tgpair:${code}`;

const HELP_TEXT =
  "কমান্ডসমূহ:\n" +
  "/stop-notification - টেলিগ্রাম নোটিফিকেশন বন্ধ\n" +
  "/start-notification - টেলিগ্রাম নোটিফিকেশন চালু\n" +
  "/stop-sms - সকল SMS বন্ধ\n" +
  "/start-sms - SMS আবার চালু\n" +
  "/disconnect - একাউন্ট ডিসকানেক্ট";

async function say(bot, chatId, text, options = {}) {
  return sendMessage(bot.bot_token, chatId, text, options);
}
function connectButton(env) {
  return { reply_markup: { inline_keyboard: [[{ text: "কানেকশন পেজ খুলুন", url: `${baseUrl(env)}/telegram` }]] } };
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
  }
  if (!cmd) return false;
  if (conv && cmd !== "start") await env.KV.delete(convKey(bot.id, chat.id)); // a command cancels any waiting question

  const known = ["start", "help", "connect", "disconnect", "stop-notification", "start-notification", "stop-sms", "start-sms"];
  if (!known.includes(cmd)) return false;

  const user = await findUserByTelegram(env, from.id);
  let out;

  if (cmd === "start" && arg) {
    out = await beginPairing(env, bot, chat, from, arg, user);
    await logAccount(env, bot, message, text, out, true);
    return true;
  }

  if (cmd === "start" || cmd === "help") {
    out = user
      ? await reply(`আপনি কানেক্টেড আছেন${user.name ? ` (${user.name})` : ""}।\n\n${HELP_TEXT}`)
      : await reply("স্বাগতম! আপনার BloodNet একাউন্টের সাথে কানেক্ট করতে নিচের বাটনে ক্লিক করুন, তারপর ওয়েবসাইটের “কানেক্ট” বাটন চাপুন।", connectButton(env));
  } else if (cmd === "connect") {
    out = user
      ? await reply("আপনার একাউন্ট ইতিমধ্যে কানেক্টেড আছে। ডিসকানেক্ট করতে /disconnect লিখুন।")
      : await reply("কানেক্ট করতে নিচের বাটনে ক্লিক করুন। ওয়েবসাইটে লগইন করে “কানেক্ট” বাটন চাপলে এই বটে ফিরে আসবেন।", connectButton(env));
  } else if (!user) {
    out = await reply("এই কমান্ড ব্যবহার করতে আগে আপনার একাউন্ট কানেক্ট করতে হবে।", connectButton(env));
  } else if (cmd === "disconnect") {
    out = await reply("আপনি কি সত্যিই এই টেলিগ্রাম একাউন্ট ডিসকানেক্ট করতে চান?", {
      reply_markup: { inline_keyboard: [[{ text: "হ্যাঁ, ডিসকানেক্ট করুন", callback_data: "disc:yes" }, { text: "না", callback_data: "disc:no" }]] },
    });
  } else if (cmd === "stop-notification") {
    await savePrefs(env, user, { tgAllOff: true });
    out = await reply("টেলিগ্রাম নোটিফিকেশন বন্ধ করা হয়েছে। আবার চালু করতে /start-notification লিখুন।");
  } else if (cmd === "start-notification") {
    await savePrefs(env, user, { tgAllOff: false });
    out = await reply("টেলিগ্রাম নোটিফিকেশন চালু করা হয়েছে।");
  } else if (cmd === "stop-sms") {
    if (parsePrefs(user.message_prefs).sms_all_off) {
      out = await reply("আপনার সকল SMS আগে থেকেই বন্ধ আছে। চালু করতে /start-sms লিখুন।");
    } else {
      out = await reply("আপনি কি আমাদের কাছ থেকে সকল এসএমএস পাওয়া বন্ধ করতে চান?", {
        reply_markup: { inline_keyboard: [[{ text: "হ্যাঁ, বন্ধ করুন", callback_data: "sms:yes" }, { text: "না", callback_data: "sms:no" }]] },
      });
    }
  } else if (cmd === "start-sms") {
    await savePrefs(env, user, { smsAllOff: false });
    await logActivity(env.DB, { actorUser: user, category: "settings", actionText: "এসএমএস আবার চালু করেছেন (টেলিগ্রাম)" });
    out = await reply("SMS আবার চালু করা হয়েছে।");
  }
  await logAccount(env, bot, message, text, out, false);
  return true;
}

// /start <code>
async function beginPairing(env, bot, chat, from, code, user) {
  const say2 = async (t, options) => { await say(bot, chat.id, t, options); return t; };
  const raw = await env.KV.get(pairKey(code));
  if (!raw) return say2("কোডটি ভুল অথবা মেয়াদ শেষ হয়ে গেছে। ওয়েবসাইট থেকে আবার কানেক্ট করুন।", connectButton(env));
  const primary = await getPrimaryBot(env.DB);
  if (primary && primary.id !== bot.id) {
    return say2(`অনুগ্রহ করে @${primary.bot_username} বটে কানেক্ট করুন।`);
  }
  const { userId } = JSON.parse(raw);
  const target = await env.DB.prepare("SELECT id, telegram_user_id, deleted FROM users WHERE id = ?").bind(userId).first();
  if (!target || target.deleted) return say2("একাউন্টটি পাওয়া যায়নি।");
  if (target.telegram_user_id) {
    return say2(String(target.telegram_user_id) === String(from.id)
      ? "এই টেলিগ্রাম একাউন্ট ইতিমধ্যে আপনার একাউন্টের সাথে কানেক্টেড আছে।"
      : "এই BloodNet একাউন্ট আগে থেকেই অন্য একটি টেলিগ্রাম একাউন্টের সাথে কানেক্টেড। আগে সেটি ডিসকানেক্ট করুন।");
  }
  if (user) return say2("এই টেলিগ্রাম একাউন্ট ইতিমধ্যে অন্য একটি BloodNet একাউন্টের সাথে কানেক্টেড। আগে /disconnect করুন।");
  await env.KV.put(convKey(bot.id, chat.id), JSON.stringify({ step: "await_mobile", userId, code, tries: 0 }), { expirationTtl: CONV_TTL_SECONDS });
  return say2("নিশ্চিত করতে আপনার BloodNet একাউন্টের মোবাইল নাম্বারটি লিখুন (যেমন 01XXXXXXXXX)।");
}

// The typed mobile number.
async function continuePairing(env, bot, chat, from, state, text) {
  const say2 = async (t, options) => { await say(bot, chat.id, t, options); return t; };
  const target = await env.DB.prepare("SELECT id, mobile, name, telegram_user_id, deleted FROM users WHERE id = ?").bind(state.userId).first();
  if (!target || target.deleted) { await env.KV.delete(convKey(bot.id, chat.id)); return say2("একাউন্টটি পাওয়া যায়নি।"); }
  const typed = normalizeMobile(text);
  if (typed && typed === target.mobile) {
    try {
      const r = await env.DB
        .prepare("UPDATE users SET telegram_user_id = ?, telegram_chat_id = ?, telegram_bot_id = ?, telegram_connected_at = ? WHERE id = ? AND telegram_user_id IS NULL")
        .bind(String(from.id), String(chat.id), bot.id, nowIso(), target.id)
        .run();
      if (!r.meta || r.meta.changes !== 1) { await env.KV.delete(convKey(bot.id, chat.id)); return say2("এই একাউন্ট ইতিমধ্যে কানেক্টেড।"); }
    } catch {
      // the unique index: this Telegram account already belongs to another user
      await env.KV.delete(convKey(bot.id, chat.id));
      return say2("এই টেলিগ্রাম একাউন্ট ইতিমধ্যে অন্য একটি BloodNet একাউন্টের সাথে কানেক্টেড।");
    }
    await env.KV.delete(convKey(bot.id, chat.id));
    await env.KV.delete(pairKey(state.code));
    await logActivity(env.DB, { actorUser: target, category: "account", actionText: "টেলিগ্রাম একাউন্ট কানেক্ট করেছেন" });
    return say2(`কানেকশন সফল হয়েছে! এখন থেকে আপনার জরুরি আপডেট এখানে পাবেন।\n\n${HELP_TEXT}`);
  }
  const tries = (state.tries || 0) + 1;
  if (tries >= MAX_MOBILE_TRIES) {
    await env.KV.delete(convKey(bot.id, chat.id));
    await env.KV.delete(pairKey(state.code));
    return say2("নাম্বার মিলছে না, তাই কোডটি বাতিল করা হয়েছে। ওয়েবসাইট থেকে আবার কানেক্ট করুন।", connectButton(env));
  }
  await env.KV.put(convKey(bot.id, chat.id), JSON.stringify({ ...state, tries }), { expirationTtl: CONV_TTL_SECONDS });
  return say2(`নাম্বার মিলছে না। আবার লিখুন (আর ${MAX_MOBILE_TRIES - tries} বার চেষ্টা করা যাবে)।`);
}

// Inline-button taps: "disc:yes|no", "sms:yes|no".
export async function handleAccountCallback(env, bot, cq) {
  const settings = await getSettings(env.DB);
  if (!telegramFeatureOn(settings)) return false;
  const data = String(cq.data || "");
  if (!/^(disc|sms):(yes|no)$/.test(data)) return false;
  const msg = cq.message || {};
  const chatId = msg.chat && msg.chat.id;
  await answerCallbackQuery(bot.bot_token, cq.id);
  if (!chatId || !cq.from) return true;
  const edit = (t) => editMessageText(bot.bot_token, chatId, msg.message_id, t);

  const user = await findUserByTelegram(env, cq.from.id);
  if (!user) { await edit("আপনার একাউন্ট কানেক্টেড নেই।"); return true; }
  const [kind, answer] = data.split(":");
  if (answer === "no") { await edit("ঠিক আছে, কিছু পরিবর্তন করা হয়নি।"); return true; }

  if (kind === "disc") {
    await env.DB.prepare("UPDATE users SET telegram_user_id = NULL, telegram_chat_id = NULL, telegram_bot_id = NULL, telegram_connected_at = NULL WHERE id = ?").bind(user.id).run();
    await logActivity(env.DB, { actorUser: user, category: "account", actionText: "টেলিগ্রাম একাউন্ট ডিসকানেক্ট করেছেন" });
    await edit("ডিসকানেক্ট করা হয়েছে। আবার কানেক্ট করতে /connect লিখুন।");
  } else {
    await savePrefs(env, user, { smsAllOff: true });
    await logActivity(env.DB, { actorUser: user, category: "settings", actionText: "সকল এসএমএস বন্ধ করেছেন (টেলিগ্রাম)" });
    await edit("সকল SMS বন্ধ করা হয়েছে। আপনি শুধুমাত্র OTP সংক্রান্ত SMS পাবেন। আবার চালু করতে /start-sms লিখুন।");
  }
  return true;
}
