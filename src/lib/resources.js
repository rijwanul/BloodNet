// Shared bits for the resources (রিসোর্সেস) feature. Rows live in the
// external_sources table (see schema.sql).

export const DIVISIONS = ["সমগ্র বাংলাদেশ", "ঢাকা", "চট্টগ্রাম", "রাজশাহী", "খুলনা", "বরিশাল", "সিলেট", "রংপুর", "ময়মনসিংহ"];
export const SORT_MODES = ["latest_top", "latest_bottom", "az", "za", "manual"];
export const DEFAULT_SORT = "latest_bottom";
export const DEFAULT_NEW_DAYS = 15;
export const PAGE_SIZE = 20;

// Resources shown on the seek page, seek list and Telegram "no donor" reply:
// approved + marked "show in seek page". Falls back to the old query if the
// resources migration has not been run yet, so the seek page never breaks.
export async function seekSources(db) {
  try {
    const { results } = await db
      .prepare("SELECT name, url FROM external_sources WHERE status = 'approved' AND show_in_seek = 1 ORDER BY sort_order ASC, id ASC")
      .all();
    return results;
  } catch {
    const { results } = await db.prepare("SELECT name, url FROM external_sources ORDER BY sort_order ASC").all();
    return results;
  }
}

export function orderByFor(sort) {
  switch (sort) {
    case "latest_top": return "COALESCE(r.approved_at, r.created_at, '') DESC, r.id DESC";
    case "az": return "r.name COLLATE NOCASE ASC, r.id ASC";
    case "za": return "r.name COLLATE NOCASE DESC, r.id DESC";
    case "manual": return "r.sort_order ASC, r.id ASC";
    default: return "COALESCE(r.approved_at, r.created_at, '') ASC, r.id ASC"; // latest_bottom
  }
}

export function resourceSettings(settings) {
  const sort = SORT_MODES.includes(settings.resources_default_sort) ? settings.resources_default_sort : DEFAULT_SORT;
  const days = parseInt(settings.resources_new_days, 10);
  return {
    defaultSort: sort,
    newDays: Number.isFinite(days) && days >= 0 ? days : DEFAULT_NEW_DAYS,
    defaultImage: settings.resources_default_image || "",
  };
}

// "2026-11-15 10:00:00" (UTC, from datetime('now')) -> ms
export function sqlTimeMs(s) {
  if (!s) return NaN;
  return new Date(String(s).replace(" ", "T") + "Z").getTime();
}

export function isNewResource(approvedAt, newDays) {
  const t = sqlTimeMs(approvedAt);
  if (!Number.isFinite(t) || !(newDays > 0)) return false;
  return Date.now() - t < newDays * 86400 * 1000;
}

// Cleans and validates the user-editable fields. Returns { value } or { error }.
// `categoryIds` is the set of existing category ids.
export function cleanResourceFields(body, categoryIds) {
  const name = String(body.name || "").trim();
  if (!name) return { error: "রিসোর্সের নাম দিন" };
  if (name.length > 80) return { error: "নাম সর্বোচ্চ ৮০ অক্ষরের হতে পারবে" };

  let url = String(body.url || "").trim();
  if (!url) return { error: "লিংক দিন" };
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;
  if (url.length > 500) return { error: "লিংক অনেক বড়" };
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".")) throw new Error("bad");
  } catch {
    return { error: "সঠিক লিংক দিন" };
  }

  const description = String(body.description || "").trim();
  if (description.length > 300) return { error: "বিবরণ সর্বোচ্চ ৩০০ অক্ষরের হতে পারবে" };

  const categoryId = parseInt(body.categoryId, 10);
  if (!categoryIds.has(categoryId)) return { error: "ক্যাটাগরি বেছে নিন" };

  const division = String(body.division || "");
  if (!DIVISIONS.includes(division)) return { error: "বিভাগ বেছে নিন" };

  const area = String(body.area || "").trim();
  if (area.length > 100) return { error: "এলাকা সর্বোচ্চ ১০০ অক্ষরের হতে পারবে" };

  return { value: { name, url, description, category_id: categoryId, division, area } };
}

export function isHttpUrl(v) {
  return /^https?:\/\/\S+$/i.test(String(v || "")) && String(v).length <= 500;
}
