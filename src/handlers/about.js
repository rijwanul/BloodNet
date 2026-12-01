// Public About page data and the admin editor for its text.
import { ok, err, readJson } from "../lib/util.js";
import { getSettings, setSettings } from "../lib/settings.js";
import { getCurrentUser } from "../lib/authctx.js";
import { hasPermission, isAnyAdmin } from "../lib/permissions.js";
import { logActivity } from "../lib/activity.js";
import { ABOUT_KEYS, ABOUT_DEFAULTS, BLOODBAG_LINKS, aboutTexts } from "../lib/footer.js";

export async function handleAbout(request, env) {
  const settings = await getSettings(env.DB);
  let rows = [];
  try {
    rows = (await env.DB.prepare("SELECT * FROM multisite_brands WHERE show_in_about = 1 ORDER BY sort_order ASC, id ASC").all()).results;
  } catch { /* not migrated yet */ }
  // The site being visited is not listed as its own partner.
  const hostname = new URL(request.url).hostname.toLowerCase();
  rows = rows.filter((r) => r.domain !== hostname);
  const t = aboutTexts(settings);
  return ok({
    introBn: t.about_intro_bn,
    introEn: t.about_intro_en,
    bloodbagBn: t.about_bloodbag_bn,
    bloodbagEn: t.about_bloodbag_en,
    bloodbagLinks: BLOODBAG_LINKS,
    partners: rows.map((r) => ({
      title: r.site_title || settings.site_title || r.domain,
      logoUrl: r.logo_url || settings.logo_url || "",
      description: r.description || "",
      url: "https://" + r.domain,
      domain: r.domain,
    })),
  });
}

async function requireSiteAdmin(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return { resp: err("লগইন প্রয়োজন", 401) };
  if (!isAnyAdmin(user)) return { resp: err("অ্যাডমিন অ্যাক্সেস প্রয়োজন", 403) };
  if (!hasPermission(user, "manage_site_settings")) return { resp: err("এই অংশে আপনার অনুমতি নেই", 403) };
  return { user };
}

export async function handleAboutTextGet(request, env) {
  const { resp } = await requireSiteAdmin(request, env);
  if (resp) return resp;
  return ok({ texts: aboutTexts(await getSettings(env.DB)) });
}

export async function handleAboutTextUpdate(request, env) {
  const { user, resp } = await requireSiteAdmin(request, env);
  if (resp) return resp;
  const body = await readJson(request);
  const out = {};
  for (const k of ABOUT_KEYS) {
    if (body[k] === undefined) continue;
    const v = String(body[k]).trim();
    if (v.length > 4000) return err("লেখা অনেক বড় (সর্বোচ্চ ৪০০০ অক্ষর)");
    // Empty means "use the built-in default text".
    out[k] = v === ABOUT_DEFAULTS[k] ? "" : v;
  }
  if (!Object.keys(out).length) return err("কোনো পরিবর্তন নেই");
  await setSettings(env.DB, out);
  await logActivity(env.DB, { actorUser: user, category: "settings", actionText: "আমাদের সম্পর্কে পেইজের লেখা আপডেট করেছেন" });
  return ok({ texts: aboutTexts(await getSettings(env.DB)) });
}
