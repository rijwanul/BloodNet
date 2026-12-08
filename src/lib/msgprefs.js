// Per-user message preferences (stored as JSON in users.message_prefs).
//
//   { "sms_all_off": true, "sms": { "donation_reminder": false, ... } }
//
// A missing key means ON. The only SMS a user can never switch off is the
// OTP (they asked for it themselves, and without it they cannot log in).

// The SMS types a person can switch on/off, as shown on the SMS preferences page.
//   donorOnly - only people in donor mode ever receive this SMS, so only they
//               are shown the row (patients get none of these)
//   hidden    - never shown (the SMS can no longer happen to an existing user)
//   key       - the preference key stored in message_prefs.sms
//   typeKeys  - the sendNotificationSms type keys it covers
//   adminKey  - the admin settings key; "0" there hides the row from users
//   adminDefaultOn - whether a MISSING admin setting means enabled
export const SMS_PREF_TYPES = [
  { key: "eligibility_change_by_call", typeKeys: ["eligibility_change_by_call"], adminKey: "sms_enabled_eligibility_change_by_call", adminDefaultOn: true,
    donorOnly: true, label: "কল ষ্ট্যাটাস", hint: "কেউ আপনাকে কল করার পর ষ্ট্যাটাস এর মাধ্যমে আপনি রক্ত দিতে পারবেন কিনা জানালে।" },
  { key: "donation_reminder", typeKeys: ["donation_reminder"], adminKey: "sms_enabled_donation_reminder", adminDefaultOn: true, donorOnly: true,
    label: "রক্তদানের তথ্য আপডেট রিমাইন্ডার", hint: "কলে রক্ত দিতে পারবেন বলার ৪৮ ঘন্টা পরেও আপডেট না করলে" },
  { key: "eligibility_reopened", typeKeys: ["eligibility_reopened"], adminKey: "sms_enabled_eligibility_reopened", adminDefaultOn: true, donorOnly: true,
    label: "ON করার রিমাইন্ডার", hint: "সাময়িক বিরতি শেষ হলে, অথবা অনেকদিন OFF থাকলে" },
  { key: "eligibility_unknown_date", typeKeys: ["eligibility_unknown_date"], adminKey: "sms_enabled_eligibility_unknown_date", adminDefaultOn: false, donorOnly: true,
    label: "শেষ রক্তদানের তারিখ আপডেট রিমাইন্ডার", hint: "শেষ রক্তদানের তারিখ জানা না থাকলে" },
  { key: "still_on_reminder", typeKeys: ["still_on_reminder"], adminKey: "sms_enabled_still_on_reminder", adminDefaultOn: true, donorOnly: true,
    label: "এখনো ON আছেন রিমাইন্ডার", hint: "অনেকদিন ধরে ON থাকলে, প্রস্তুত না থাকলে OFF করার জন্য" },
  // Not shown to users (their account already exists, so they can never get
  // this SMS again). The master "all SMS off" switch still covers it.
  { key: "account_created", typeKeys: ["account_created_self", "account_created_import"], adminKey: null, adminDefaultOn: true, hidden: true,
    label: "একাউন্ট তৈরির বার্তা", hint: "একাউন্ট খোলা হলে" },
  { key: "password_reset", typeKeys: ["password_reset"], adminKey: "sms_enabled_password_reset", adminDefaultOn: true,
    label: "পাসওয়ার্ড রিসেটের বার্তা", hint: "এডমিন পাসওয়ার্ড রিসেট করলে" },
  { key: "promotional", typeKeys: ["promotional"], adminKey: "sms_enabled_promotional", adminDefaultOn: true,
    label: "প্রোমোশনাল এসএমএস", hint: "নতুন ক্যাম্পেইন, ঘোষণা বা অনুরোধ সংক্রান্ত SMS" },
];

const PREF_KEY_BY_TYPE = {};
for (const t of SMS_PREF_TYPES) for (const k of t.typeKeys) PREF_KEY_BY_TYPE[k] = t.key;

export function parsePrefs(json) {
  const empty = { sms_all_off: false, sms: {}, tg_all_off: false, telegram: {} };
  if (!json) return empty;
  try {
    const p = JSON.parse(json);
    return {
      sms_all_off: !!p.sms_all_off,
      sms: p.sms && typeof p.sms === "object" ? p.sms : {},
      tg_all_off: !!p.tg_all_off,
      telegram: p.telegram && typeof p.telegram === "object" ? p.telegram : {},
    };
  } catch {
    return empty;
  }
}

// True when this person must NOT receive a Telegram message of this type:
// they switched all Telegram messages off (/stop-notification, or the bot was
// blocked), or that type. The two system types follow only the master switch.
export function telegramBlockedByUser(prefsJson, typeKey) {
  const p = parsePrefs(prefsJson);
  if (p.tg_all_off) return true;
  return p.telegram[typeKey] === false;
}

// True when this person must NOT receive an SMS of this type. OTP is never
// blocked. The "stop notice" is blocked only by the master switch.
export function smsBlockedByUser(prefsJson, typeKey) {
  if (!typeKey || typeKey === "otp") return false;
  const p = parsePrefs(prefsJson);
  if (p.sms_all_off) return true;
  const prefKey = PREF_KEY_BY_TYPE[typeKey];
  return prefKey ? p.sms[prefKey] === false : false;
}

// The admin-enabled rows a person may control, merged with their choices.
// `user` ({ is_donor }) decides which rows apply to them: a patient is never
// sent the donor-only SMS, so does not see those rows.
export function visibleSmsTypes(settings, prefsJson, user = null) {
  const p = parsePrefs(prefsJson);
  return SMS_PREF_TYPES.filter((t) => {
    if (t.hidden) return false;
    if (t.donorOnly && !(user && user.is_donor)) return false;
    if (!t.adminKey) return true;
    const v = settings[t.adminKey];
    return v === undefined ? t.adminDefaultOn : v !== "0" && (t.adminDefaultOn || v === "1");
  }).map((t) => ({ key: t.key, label: t.label, hint: t.hint, enabled: p.sms[t.key] !== false }));
}

// Applies a partial update { smsAllOff?, sms?: {key: bool}, tgAllOff?, telegram?: {key: bool} }
// and returns the new JSON string. Fields not mentioned are kept as they were.
export function applyPrefsUpdate(prefsJson, body) {
  const p = parsePrefs(prefsJson);
  if (body.smsAllOff !== undefined) p.sms_all_off = !!body.smsAllOff;
  if (body.tgAllOff !== undefined) p.tg_all_off = !!body.tgAllOff;
  const apply = (target, update, known) => {
    if (!update || typeof update !== "object") return;
    for (const [k, v] of Object.entries(update)) {
      if (!known.has(k)) continue;
      if (v === false) target[k] = false;
      else delete target[k];
    }
  };
  apply(p.sms, body.sms, new Set(SMS_PREF_TYPES.map((t) => t.key)));
  apply(p.telegram, body.telegram, new Set(TELEGRAM_PREF_KEYS));
  return JSON.stringify(p);
}

// Keys a person may switch for Telegram (kept here, not imported from
// telegramMessages.js, to avoid a circular import).
const TELEGRAM_PREF_KEYS = ["call_status", "donation_reminder", "eligibility_reopened", "eligibility_unknown_date", "call_alert", "availability_changed", "password_changed"];
