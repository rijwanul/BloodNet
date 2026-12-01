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
    "এটি একটি কমিউনিটি-ভিত্তিক রক্তদাতা নেটওয়ার্ক। আমাদের উদ্দেশ্য সহজ: কারো রক্তের প্রয়োজন হলে যেন দ্রুত ইচ্ছুক রক্তদাতা খুঁজে পাওয়া যায়, আর যাঁরা রক্ত দিতে প্রস্তুত তাঁদের কাছে যেন সহজে পৌঁছানো যায়।\n\n" +
    "রক্তদাতারা নিজের ইচ্ছায় যুক্ত হন, নিজের প্রস্তুতি ON/OFF করেন এবং নিজের কোন তথ্য দেখা যাবে তা নিজেই ঠিক করেন। রক্তের প্রয়োজনে থাকা মানুষ রক্তের গ্রুপ অনুযায়ী এভেইলেবল ডোনার খুঁজে কল করতে পারেন এবং কল শেষে কী হলো তা জানিয়ে পরের জনকে সাহায্য করেন।\n\n" +
    "নিচের প্রতিটি পার্টনার ইনিশিয়েটিভ একই প্ল্যাটফর্মে নিজের নামে কাজ করে, যাতে প্রতিটি কমিউনিটি নিজের মানুষদের সেবা দিতে পারে অথচ একটি নির্ভরযোগ্য সিস্টেম ব্যবহার করতে পারে।",
  about_intro_en:
    "This is a community-driven blood donor network. Its purpose is simple: when someone needs blood, they should be able to find willing donors quickly, and people who are ready to donate should be easy to reach.\n\n" +
    "Donors join voluntarily, switch their availability ON or OFF, and decide which of their information is visible. People who need blood can look up available donors by blood group, call them, and report back what happened so that the next person gets better information.\n\n" +
    "Each partner initiative below runs on the same platform under its own name, so every community can serve its own people while sharing one reliable system.",
  about_bloodbag_bn: "আমরা BloodBag থেকে অনুপ্রাণিত। এই উদ্যোগ সেই পাইলট প্রোগ্রামগুলোরই ধারাবাহিকতা।",
  about_bloodbag_en: "We are inspired by BloodBag. This initiative is a continuation of those pilot programs.",
};
export const ABOUT_KEYS = Object.keys(ABOUT_DEFAULTS);
export const BLOODBAG_URL = "https://www.bloodbag.app";

export function aboutTexts(settings) {
  const out = {};
  for (const k of ABOUT_KEYS) out[k] = (settings[k] && String(settings[k]).trim()) || ABOUT_DEFAULTS[k];
  return out;
}
