// Footer (social links, contact emails) and the About page content.
// Per-site values live on multisite_brands; the primary site is the fallback.

export const SOCIAL_KEYS = ["facebook", "facebook_group", "telegram", "whatsapp", "youtube", "instagram", "x", "linkedin", "github", "website"];

function parseJson(s, fallback) {
  try { const v = JSON.parse(s); return v && typeof v === "object" ? v : fallback; } catch { return fallback; }
}

export function cleanHttpUrl(raw, maxLen = 300) {
  let u = String(raw || "").trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  if (u.length > maxLen) return null;
  try {
    const x = new URL(u);
    if (!/^https?:$/.test(x.protocol) || !x.hostname.includes(".")) return null;
    return u;
  } catch { return null; }
}

export function cleanEmail(raw) {
  const e = String(raw || "").trim();
  if (!e) return "";
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 100 ? e : null;
}

// Validates the footer-related fields of a multisite form. Returns { value } or { error }.
export function cleanFooterFields(body) {
  const email1 = cleanEmail(body.email1);
  const email2 = cleanEmail(body.email2);
  if (email1 === null || email2 === null) return { error: "ইমেইল ঠিকানা সঠিক নয়" };
  const socials = {};
  const given = body.social && typeof body.social === "object" ? body.social : {};
  for (const k of SOCIAL_KEYS) {
    const u = cleanHttpUrl(given[k]);
    if (u === null) return { error: "সোশ্যাল মিডিয়া লিংক সঠিক নয়" };
    if (u) socials[k] = u;
  }
  const description = String(body.description || "").trim();
  if (description.length > 200) return { error: "সংক্ষিপ্ত বিবরণ সর্বোচ্চ ২০০ অক্ষরের হতে পারবে" };
  return {
    value: {
      email1, email2, description,
      social_json: Object.keys(socials).length ? JSON.stringify(socials) : null,
      is_primary: body.isPrimary ? 1 : 0,
      show_in_about: body.showInAbout === false ? 0 : 1,
    },
  };
}

// What the footer shows for a visitor on `hostname`.
// - socials: the site's own (no fallback)
// - emails: the site's own, else the primary site's
// - unlisted domain, or multisite switched off: the primary site's footer
export function footerFor(rows, multisiteEnabled, hostname) {
  const primary = rows.find((r) => r.is_primary) || null;
  const own = multisiteEnabled ? rows.find((r) => r.domain === hostname) || null : null;
  const src = own || primary;
  if (!src) return { socials: {}, emails: [] };
  const socials = {};
  const raw = parseJson(src.social_json, {});
  for (const k of SOCIAL_KEYS) if (raw[k]) socials[k] = raw[k];
  let emails = [src.email1, src.email2].filter(Boolean);
  if (!emails.length && primary) emails = [primary.email1, primary.email2].filter(Boolean);
  return { socials, emails };
}

// ---- About page: default text (editable by the admin) ----
export const ABOUT_DEFAULTS = {
  about_intro_bn:
    "আমাদের উদ্দেশ্য মহান রাব্বুল আলামিন আল্লাহ (সুবহানাহু ওয়া তাআলা) -এর সৃষ্টি, মানুষের রক্তের প্রয়োজনে পাশে দাঁড়ানোর প্রচেষ্টার মাধ্যমে আল্লাহর সন্তুষ্টি অর্জনের চেষ্টা করা। এটি একটি কমিউনিটি-ভিত্তিক রক্তদাতা নেটওয়ার্ক, যেখানে রক্তের প্রয়োজনে থাকা মানুষ রক্তের গ্রুপ বেছে দ্রুত উপযুক্ত রক্তদাতার কাছে পৌঁছাতে পারেন, আর রক্তদাতারা কখন প্রস্তুত থাকবেন তা নিজেই নিয়ন্ত্রণ করেন।\n\n" +
    "Blood Network সর্বপ্রথম IIUC Blood Network হিসেবে আত্মপ্রকাশ করে এবং পরবর্তীতে ধীরে ধীরে অন্যান্য প্রতিষ্ঠানের সাথে সংযুক্তির চেষ্টা বজায় রাখে। আমরা চাই যেকোনো প্রতিষ্ঠান বা ব্যক্তি শুরু থেকে নয়, একটি কার্যকর ভিত্তির ওপর দাঁড়িয়ে নিজেদের রক্তদান উদ্যোগ শুরু করতে পারুক - আগের উদ্যোগগুলো যা শিখেছে তা কাজে লাগিয়ে, এবং যে সমস্যাগুলো এখনো রয়ে গেছে তার জন্য নতুন ধারণা যোগ করে।\n\n" +
    "নিচের প্রতিটি পার্টনার ইনিশিয়েটিভ একই প্ল্যাটফর্মে নিজের নামে কাজ করে, যাতে প্রতিটি কমিউনিটি নিজের মানুষদের সেবা দিতে পারে অথচ একটি নির্ভরযোগ্য সিস্টেম ব্যবহার করতে পারে।",
  about_intro_en:
    "Our goal is to seek the pleasure of our Rabb, Allah (SWT), by helping His creation, people in need of blood. This is a community-driven blood donor network where someone who needs blood can choose a blood group and quickly reach suitable donors, while donors stay in control of when they are available.\n\n" +
    "Blood Network first appeared as IIUC Blood Network and has since been gradually working to connect with other institutions. We want any organization or individual to be able to start a blood-donation initiative from a working foundation instead of from scratch: building on what earlier initiatives have already learned, and bringing new ideas to the problems that remain.\n\n" +
    "Each partner initiative below runs on the same platform under its own name, so every community can serve its own people while sharing one reliable system.",
  about_bloodbag_bn: "এই প্রজেক্টটি BloodBag থেকে অনুপ্রাণিত। এবং ব্লাডব্যাগ এর পাইলট প্রজেক্টের ধারাবাহিকতা হিসেবে বিবেচিত হতে পারে।",
  about_bloodbag_en: "This project is inspired by BloodBag, and can be considered a continuation of BloodBag's pilot project.",
};
export const ABOUT_KEYS = Object.keys(ABOUT_DEFAULTS);
export const BLOODBAG_LINKS = [
  { label: "bloodbag.org", url: "https://bloodbag.org" },
  { label: "bloodbag.app", url: "https://bloodbag.app" },
];

export function aboutTexts(settings) {
  const out = {};
  for (const k of ABOUT_KEYS) out[k] = (settings[k] && String(settings[k]).trim()) || ABOUT_DEFAULTS[k];
  return out;
}
