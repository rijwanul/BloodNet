// Resources (রিসোর্সেস): public list, user submissions (with admin approval)
// and the admin management endpoints. Rows live in external_sources.
import { ok, err, readJson, nowIso, maskMobile, DELETED_USER_LABEL } from "../lib/util.js";
import { getSettings, setSettings } from "../lib/settings.js";
import { getCurrentUser } from "../lib/authctx.js";
import { hasPermission, isAnyAdmin } from "../lib/permissions.js";
import { logActivity } from "../lib/activity.js";
import { addNotification } from "../lib/notifications.js";
import { uploadToImgbb } from "../lib/imgbb.js";
import { bumpWindowCounter } from "../lib/kvstore.js";
import {
  DIVISIONS, SORT_MODES, PAGE_SIZE, orderByFor, resourceSettings, isNewResource,
  cleanResourceFields, isHttpUrl,
} from "../lib/resources.js";

const FIELDS = ["name", "url", "description", "logo_url", "category_id", "division", "area"];
const MAX_PER_HOUR = 5;
const MAX_OPEN_PER_USER = 50;
const OTHERS_NAME = "অন্যান্য";

async function categoryIdSet(db) {
  const { results } = await db.prepare("SELECT id FROM resource_categories").all();
  return new Set(results.map((r) => r.id));
}

async function loadCategories(db) {
  const { results } = await db.prepare("SELECT id, name FROM resource_categories ORDER BY sort_order ASC, id ASC").all();
  return results;
}

// Resolves the logo from a request body: an uploaded image (base64) or a URL.
// Returns { logo } (string, "" = none) or { error }. `undefined` means unchanged.
async function resolveLogo(env, user, body) {
  if (body.logoBase64) {
    const settings = await getSettings(env.DB);
    try {
      const { url } = await uploadToImgbb(settings.imgbb_api_key, String(body.logoBase64));
      return { logo: url };
    } catch (e) {
      await logActivity(env.DB, { actorUser: user, category: "system", actionText: `রিসোর্স লোগো আপলোড ব্যর্থ হয়েছে: ${String(e.message || e)}` });
      return { error: "লোগো আপলোড ব্যর্থ হয়েছে।" };
    }
  }
  if (body.logoUrl !== undefined) {
    const u = String(body.logoUrl || "").trim();
    if (!u) return { logo: "" };
    if (!isHttpUrl(u)) return { error: "লোগোর লিংক সঠিক নয়" };
    return { logo: u };
  }
  return { logo: undefined };
}

function contributorLabel(row, settings) {
  if (!row.submitted_by) return null;
  if (row.user_deleted) return DELETED_USER_LABEL;
  const who = (row.username_display || "").trim() || maskMobile(row.mobile || "", settings);
  return who || null;
}

function publicShape(row, rs, settings) {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    description: row.description || "",
    logoUrl: row.logo_url || "",
    categoryId: row.category_id,
    categoryName: row.category_name || "",
    division: row.division,
    area: row.area || "",
    isNew: isNewResource(row.approved_at, rs.newDays),
    contributor: contributorLabel(row, settings),
  };
}

// ---------------------------------------------------------------- PUBLIC
// Shared by the site page and the developer API (/api/v1/resources).
export async function resourcesPayload(env, params) {
  const settings = await getSettings(env.DB);
  const rs = resourceSettings(settings);
  const sort = SORT_MODES.includes(params.get("sort")) ? params.get("sort") : rs.defaultSort;
  const division = params.get("division") || "";
  const page = Math.max(1, Math.min(500, parseInt(params.get("page"), 10) || 1));
  const categories = await loadCategories(env.DB);

  // category: an id, or the category name (e.g. "Website")
  let category = NaN;
  const rawCat = (params.get("category") || "").trim();
  if (rawCat) {
    category = /^\d+$/.test(rawCat) ? parseInt(rawCat, 10) : (categories.find((c) => c.name.toLowerCase() === rawCat.toLowerCase()) || { id: -1 }).id;
  }

  const where = ["r.status = 'approved'"];
  const binds = [];
  if (Number.isFinite(category)) { where.push("r.category_id = ?"); binds.push(category); }
  if (DIVISIONS.includes(division)) {
    // A nationwide resource is useful in every division, so it always matches.
    if (division === DIVISIONS[0]) where.push("r.division = ?");
    else where.push("(r.division = ? OR r.division = '" + DIVISIONS[0] + "')");
    binds.push(division);
  }

  const rows = await env.DB.prepare(
    `SELECT r.*, c.name AS category_name, u.username_display, u.mobile, u.deleted AS user_deleted
       FROM external_sources r
       LEFT JOIN resource_categories c ON c.id = r.category_id
       LEFT JOIN users u ON u.id = r.submitted_by
      WHERE ${where.join(" AND ")}
      ORDER BY ${orderByFor(sort)}
      LIMIT ? OFFSET ?`
  ).bind(...binds, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE).all();

  // What is worth offering in the filters: only categories and divisions that
  // really have approved resources (counted over all of them, not just the
  // current filter, so the choices do not vanish as you pick one).
  const { results: combos } = await env.DB.prepare(
    "SELECT category_id, division, COUNT(*) AS c FROM external_sources WHERE status = 'approved' GROUP BY category_id, division"
  ).all();
  const catCount = new Map();
  const divCount = new Map();
  for (const r of combos) {
    catCount.set(r.category_id, (catCount.get(r.category_id) || 0) + r.c);
    divCount.set(r.division, (divCount.get(r.division) || 0) + r.c);
  }
  const filterOptions = {
    categories: categories.filter((c) => catCount.get(c.id) > 0),
    divisions: DIVISIONS.filter((d) => divCount.get(d) > 0),
  };

  return {
    resources: rows.results.slice(0, PAGE_SIZE).map((r) => publicShape(r, rs, settings)),
    page,
    hasMore: rows.results.length > PAGE_SIZE,
    sort,
    categories,
    divisions: DIVISIONS,
    filterOptions,
    settings: rs,
  };
}

export async function handleResourcesList(request, env, ctx) {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheKey = new Request(request.url, { method: "GET" });
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }
  const payload = await resourcesPayload(env, new URL(request.url).searchParams);
  const resp = ok(payload, { headers: { "Cache-Control": "public, s-maxage=60" } });
  if (cache && ctx) ctx.waitUntil(cache.put(cacheKey, resp.clone()));
  return resp;
}

// ------------------------------------------------------------ USER (own)
function ownShape(row, rs, settings) {
  let pending = null;
  try { pending = row.pending_edit ? JSON.parse(row.pending_edit) : null; } catch { pending = null; }
  return {
    ...publicShape(row, rs, settings),
    status: row.status,
    hasPendingEdit: !!pending,
    pendingEdit: pending,
    rejectReason: row.reject_reason || "",
  };
}

export async function handleMyResources(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  const settings = await getSettings(env.DB);
  const rs = resourceSettings(settings);
  const [rows, categories] = await Promise.all([
    env.DB.prepare(
      `SELECT r.*, c.name AS category_name FROM external_sources r
         LEFT JOIN resource_categories c ON c.id = r.category_id
        WHERE r.submitted_by = ? ORDER BY r.id DESC LIMIT 100`
    ).bind(user.id).all(),
    loadCategories(env.DB),
  ]);
  return ok({ resources: rows.results.map((r) => ownShape(r, rs, settings)), categories, divisions: DIVISIONS });
}

export async function handleResourceCreate(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  const body = await readJson(request);
  const clean = cleanResourceFields(body, await categoryIdSet(env.DB));
  if (clean.error) return err(clean.error);

  const recent = await env.DB.prepare("SELECT COUNT(*) c FROM external_sources WHERE submitted_by = ? AND created_at > datetime('now', '-1 hour')").bind(user.id).first();
  if (recent.c >= MAX_PER_HOUR) return err("অনেকগুলো রিসোর্স জমা দিয়েছেন। কিছুক্ষণ পর আবার চেষ্টা করুন।", 429);
  const open = await env.DB.prepare("SELECT COUNT(*) c FROM external_sources WHERE submitted_by = ?").bind(user.id).first();
  if (open.c >= MAX_OPEN_PER_USER) return err("আপনি সর্বোচ্চ সংখ্যক রিসোর্স জমা দিয়েছেন।", 429);

  const logo = await resolveLogo(env, user, body);
  if (logo.error) return err(logo.error);

  const v = clean.value;
  const now = nowIso();
  const res = await env.DB.prepare(
    `INSERT INTO external_sources
       (name, url, sort_order, description, logo_url, category_id, division, area, show_in_seek,
        status, submitted_by, ever_approved, created_at, updated_at)
     VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM external_sources), ?, ?, ?, ?, ?, 0, 'pending', ?, 0, ?, ?)`
  ).bind(v.name, v.url, v.description, logo.logo || null, v.category_id, v.division, v.area, user.id, now, now).run();
  await logActivity(env.DB, { actorUser: user, category: "settings", actionText: `নতুন রিসোর্স জমা দিয়েছেন: ${v.name}` });
  return ok({ id: res.meta.last_row_id, status: "pending" });
}

export async function handleResourceUpdate(request, env, id) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  const row = await env.DB.prepare("SELECT * FROM external_sources WHERE id = ? AND submitted_by = ?").bind(id, user.id).first();
  if (!row) return err("রিসোর্স পাওয়া যায়নি", 404);
  const body = await readJson(request);
  const clean = cleanResourceFields(body, await categoryIdSet(env.DB));
  if (clean.error) return err(clean.error);
  const logo = await resolveLogo(env, user, body);
  if (logo.error) return err(logo.error);

  const next = { ...clean.value, logo_url: logo.logo === undefined ? (row.logo_url || "") : logo.logo };
  const now = nowIso();

  if (row.ever_approved && row.status === "approved") {
    // Approved entry: the public keeps seeing the old version until the
    // admin approves. Only the fields that really changed are stored.
    const diff = {};
    for (const f of FIELDS) {
      const cur = row[f] == null ? "" : String(row[f]);
      const nv = next[f] == null ? "" : String(next[f]);
      if (cur !== nv) diff[f] = next[f];
    }
    const pending = Object.keys(diff).length ? JSON.stringify(diff) : null;
    await env.DB.prepare("UPDATE external_sources SET pending_edit = ?, updated_at = ? WHERE id = ?").bind(pending, now, id).run();
    await logActivity(env.DB, { actorUser: user, category: "settings", actionText: `রিসোর্স এডিট করেছেন (অনুমোদনের অপেক্ষায়): ${row.name}` });
    return ok({ status: "approved", hasPendingEdit: !!pending });
  }

  // Never approved yet (pending or rejected): update in place, back to pending.
  await env.DB.prepare(
    `UPDATE external_sources SET name = ?, url = ?, description = ?, logo_url = ?, category_id = ?, division = ?, area = ?,
            status = 'pending', reject_reason = NULL, pending_edit = NULL, updated_at = ? WHERE id = ?`
  ).bind(next.name, next.url, next.description, next.logo_url || null, next.category_id, next.division, next.area, now, id).run();
  await logActivity(env.DB, { actorUser: user, category: "settings", actionText: `রিসোর্স এডিট করেছেন: ${next.name}` });
  return ok({ status: "pending" });
}

export async function handleResourceDelete(request, env, id) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  const row = await env.DB.prepare("SELECT name FROM external_sources WHERE id = ? AND submitted_by = ?").bind(id, user.id).first();
  if (!row) return err("রিসোর্স পাওয়া যায়নি", 404);
  await env.DB.prepare("DELETE FROM external_sources WHERE id = ? AND submitted_by = ?").bind(id, user.id).run();
  await logActivity(env.DB, { actorUser: user, category: "settings", actionText: `রিসোর্স ডিলিট করেছেন: ${row.name}` });
  return ok({ deleted: true });
}

// ----------------------------------------------------------------- ADMIN
async function requireResourcesAdmin(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return { user: null, resp: err("লগইন প্রয়োজন", 401) };
  if (!isAnyAdmin(user)) return { user: null, resp: err("অ্যাডমিন অ্যাক্সেস প্রয়োজন", 403) };
  if (!hasPermission(user, "manage_external_sources")) return { user: null, resp: err("এই অংশে আপনার অনুমতি নেই", 403) };
  return { user, resp: null };
}

function adminShape(row) {
  let pending = null;
  try { pending = row.pending_edit ? JSON.parse(row.pending_edit) : null; } catch { pending = null; }
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    description: row.description || "",
    logoUrl: row.logo_url || "",
    categoryId: row.category_id,
    categoryName: row.category_name || "",
    division: row.division,
    area: row.area || "",
    showInSeek: !!row.show_in_seek,
    status: row.status,
    everApproved: !!row.ever_approved,
    pendingEdit: pending,
    rejectReason: row.reject_reason || "",
    sortOrder: row.sort_order,
    approvedAt: row.approved_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    contributor: row.submitted_by
      ? (row.user_deleted
        ? { id: row.submitted_by, name: DELETED_USER_LABEL, username: "", mobile: "", deleted: true }
        : { id: row.submitted_by, name: row.user_name || "", username: row.username_display || "", mobile: row.mobile || "" })
      : null,
  };
}

const ADMIN_SELECT = `SELECT r.*, c.name AS category_name, u.name AS user_name, u.username_display, u.mobile, u.deleted AS user_deleted
  FROM external_sources r
  LEFT JOIN resource_categories c ON c.id = r.category_id
  LEFT JOIN users u ON u.id = r.submitted_by`;

export async function handleAdminResourcesList(request, env) {
  const { resp } = await requireResourcesAdmin(request, env);
  if (resp) return resp;
  const url = new URL(request.url);
  const filter = url.searchParams.get("filter") || "all";
  const where = filter === "pending" ? "WHERE r.status = 'pending' OR r.pending_edit IS NOT NULL"
    : filter === "rejected" ? "WHERE r.status = 'rejected'" : "";
  const order = filter === "pending" ? "ORDER BY r.updated_at ASC, r.id ASC" : "ORDER BY r.sort_order ASC, r.id ASC";
  const [rows, categories, pendingCount, settings] = await Promise.all([
    env.DB.prepare(`${ADMIN_SELECT} ${where} ${order} LIMIT ${filter === "none" ? 0 : 500}`).all(),
    loadCategories(env.DB),
    env.DB.prepare("SELECT COUNT(*) c FROM external_sources WHERE status = 'pending' OR pending_edit IS NOT NULL").first(),
    getSettings(env.DB),
  ]);
  return ok({
    resources: rows.results.map(adminShape),
    categories,
    divisions: DIVISIONS,
    pendingCount: pendingCount.c,
    settings: resourceSettings(settings),
  });
}

export async function handleAdminResourceCreate(request, env) {
  const { user: admin, resp } = await requireResourcesAdmin(request, env);
  if (resp) return resp;
  const body = await readJson(request);
  const clean = cleanResourceFields(body, await categoryIdSet(env.DB));
  if (clean.error) return err(clean.error);
  const logo = await resolveLogo(env, admin, body);
  if (logo.error) return err(logo.error);
  const v = clean.value;
  const now = nowIso();
  const res = await env.DB.prepare(
    `INSERT INTO external_sources
       (name, url, sort_order, description, logo_url, category_id, division, area, show_in_seek,
        status, submitted_by, approved_at, ever_approved, created_at, updated_at)
     VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM external_sources), ?, ?, ?, ?, ?, ?, 'approved', NULL, ?, 1, ?, ?)`
  ).bind(v.name, v.url, v.description, logo.logo || null, v.category_id, v.division, v.area, body.showInSeek ? 1 : 0, now, now, now).run();
  await logActivity(env.DB, { actorUser: admin, category: "settings", actionText: `রিসোর্স যোগ করেছেন: ${v.name}` });
  return ok({ id: res.meta.last_row_id });
}

// Edits every field directly. With approve = true it also approves a pending
// submission / pending edit using the values in the body.
export async function handleAdminResourceUpdate(request, env, id) {
  const { user: admin, resp } = await requireResourcesAdmin(request, env);
  if (resp) return resp;
  const row = await env.DB.prepare("SELECT * FROM external_sources WHERE id = ?").bind(id).first();
  if (!row) return err("রিসোর্স পাওয়া যায়নি", 404);
  const body = await readJson(request);
  const clean = cleanResourceFields(body, await categoryIdSet(env.DB));
  if (clean.error) return err(clean.error);
  const logo = await resolveLogo(env, admin, body);
  if (logo.error) return err(logo.error);
  const v = clean.value;
  const logoUrl = logo.logo === undefined ? row.logo_url : (logo.logo || null);
  const now = nowIso();
  const firstApproval = !row.ever_approved;
  const approve = !!body.approve || (row.status === "approved" && !row.pending_edit);
  const keepStatus = row.status !== "approved" && !body.approve; // keep a pending row pending unless approved

  await env.DB.prepare(
    `UPDATE external_sources SET name = ?, url = ?, description = ?, logo_url = ?, category_id = ?, division = ?, area = ?,
            show_in_seek = ?, status = ?, pending_edit = ?, reject_reason = NULL,
            ever_approved = ?, approved_at = ?, updated_at = ? WHERE id = ?`
  ).bind(
    v.name, v.url, v.description, logoUrl, v.category_id, v.division, v.area,
    body.showInSeek ? 1 : 0,
    keepStatus ? row.status : "approved",
    approve ? null : row.pending_edit,
    (approve || row.ever_approved) ? 1 : 0,
    firstApproval && approve ? now : row.approved_at,
    now, id
  ).run();
  await logActivity(env.DB, { actorUser: admin, category: "settings", actionText: `${body.approve ? "রিসোর্স অনুমোদন করেছেন" : "রিসোর্স আপডেট করেছেন"}: ${v.name}` });
  return ok({ updated: true });
}

export async function handleAdminResourceReject(request, env, id) {
  const { user: admin, resp } = await requireResourcesAdmin(request, env);
  if (resp) return resp;
  const row = await env.DB.prepare("SELECT * FROM external_sources WHERE id = ?").bind(id).first();
  if (!row) return err("রিসোর্স পাওয়া যায়নি", 404);
  const body = await readJson(request);
  const reason = String(body.reason || "").trim().slice(0, 200);
  if (!reason) return err("বাতিলের কারণ লিখুন");
  const now = nowIso();
  const isEdit = row.ever_approved && row.status === "approved";
  if (isEdit) {
    // The old approved version stays live; only the proposed edit is dropped.
    await env.DB.prepare("UPDATE external_sources SET pending_edit = NULL, updated_at = ? WHERE id = ?").bind(now, id).run();
  } else {
    await env.DB.prepare("UPDATE external_sources SET status = 'rejected', reject_reason = ?, updated_at = ? WHERE id = ?").bind(reason, now, id).run();
  }
  if (row.submitted_by) {
    const text = isEdit
      ? `আপনার রিসোর্স "${row.name}"-এর এডিট অনুমোদন করা হয়নি। কারণ: ${reason}`
      : `আপনার রিসোর্স "${row.name}" অনুমোদন করা হয়নি। কারণ: ${reason}`;
    await addNotification(env.DB, row.submitted_by, "resource_rejected", text);
  }
  await logActivity(env.DB, { actorUser: admin, category: "settings", actionText: `রিসোর্স বাতিল করেছেন: ${row.name}` });
  return ok({ rejected: true });
}

export async function handleAdminResourceDelete(request, env, id) {
  const { user: admin, resp } = await requireResourcesAdmin(request, env);
  if (resp) return resp;
  await env.DB.prepare("DELETE FROM external_sources WHERE id = ?").bind(id).run();
  await logActivity(env.DB, { actorUser: admin, category: "settings", actionText: `রিসোর্স ডিলিট করেছেন (id ${id})` });
  return ok({ deleted: true });
}

export async function handleAdminResourcesReorder(request, env) {
  const { resp } = await requireResourcesAdmin(request, env);
  if (resp) return resp;
  const body = await readJson(request);
  const ids = Array.isArray(body.ids) ? body.ids.map((n) => parseInt(n, 10)).filter(Number.isFinite).slice(0, 500) : [];
  if (!ids.length) return err("কোনো আইটেম নেই");
  await env.DB.batch(ids.map((rid, i) => env.DB.prepare("UPDATE external_sources SET sort_order = ? WHERE id = ?").bind(i + 1, rid)));
  return ok({ reordered: true });
}

// ------------------------------------------------------------ categories
export async function handleAdminCategoryCreate(request, env) {
  const { user: admin, resp } = await requireResourcesAdmin(request, env);
  if (resp) return resp;
  const name = String((await readJson(request)).name || "").trim();
  if (!name || name.length > 40) return err("ক্যাটাগরির নাম দিন (সর্বোচ্চ ৪০ অক্ষর)");
  const dup = await env.DB.prepare("SELECT id FROM resource_categories WHERE LOWER(name) = LOWER(?)").bind(name).first();
  if (dup) return err("এই নামে ক্যাটাগরি আছে");
  const res = await env.DB.prepare("INSERT INTO resource_categories (name, sort_order) VALUES (?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM resource_categories))").bind(name).run();
  await logActivity(env.DB, { actorUser: admin, category: "settings", actionText: `রিসোর্স ক্যাটাগরি যোগ করেছেন: ${name}` });
  return ok({ id: res.meta.last_row_id });
}

export async function handleAdminCategoryUpdate(request, env, id) {
  const { user: admin, resp } = await requireResourcesAdmin(request, env);
  if (resp) return resp;
  const name = String((await readJson(request)).name || "").trim();
  if (!name || name.length > 40) return err("ক্যাটাগরির নাম দিন (সর্বোচ্চ ৪০ অক্ষর)");
  const dup = await env.DB.prepare("SELECT id FROM resource_categories WHERE LOWER(name) = LOWER(?) AND id != ?").bind(name, id).first();
  if (dup) return err("এই নামে ক্যাটাগরি আছে");
  await env.DB.prepare("UPDATE resource_categories SET name = ? WHERE id = ?").bind(name, id).run();
  await logActivity(env.DB, { actorUser: admin, category: "settings", actionText: `রিসোর্স ক্যাটাগরি আপডেট করেছেন: ${name}` });
  return ok({ updated: true });
}

export async function handleAdminCategoryDelete(request, env, id) {
  const { user: admin, resp } = await requireResourcesAdmin(request, env);
  if (resp) return resp;
  const cat = await env.DB.prepare("SELECT name FROM resource_categories WHERE id = ?").bind(id).first();
  if (!cat) return err("ক্যাটাগরি পাওয়া যায়নি", 404);
  if (cat.name === OTHERS_NAME) return err(`"${OTHERS_NAME}" ক্যাটাগরি ডিলিট করা যাবে না`);
  let others = await env.DB.prepare("SELECT id FROM resource_categories WHERE name = ?").bind(OTHERS_NAME).first();
  if (!others) {
    const r = await env.DB.prepare("INSERT INTO resource_categories (name, sort_order) VALUES (?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM resource_categories))").bind(OTHERS_NAME).run();
    others = { id: r.meta.last_row_id };
  }
  await env.DB.batch([
    env.DB.prepare("UPDATE external_sources SET category_id = ? WHERE category_id = ?").bind(others.id, id),
    env.DB.prepare("DELETE FROM resource_categories WHERE id = ?").bind(id),
  ]);
  await logActivity(env.DB, { actorUser: admin, category: "settings", actionText: `রিসোর্স ক্যাটাগরি ডিলিট করেছেন: ${cat.name}` });
  return ok({ deleted: true });
}

export async function handleAdminCategoriesReorder(request, env) {
  const { resp } = await requireResourcesAdmin(request, env);
  if (resp) return resp;
  const body = await readJson(request);
  const ids = Array.isArray(body.ids) ? body.ids.map((n) => parseInt(n, 10)).filter(Number.isFinite).slice(0, 100) : [];
  if (!ids.length) return err("কোনো আইটেম নেই");
  await env.DB.batch(ids.map((cid, i) => env.DB.prepare("UPDATE resource_categories SET sort_order = ? WHERE id = ?").bind(i + 1, cid)));
  return ok({ reordered: true });
}

// -------------------------------------------------------------- settings
export async function handleAdminResourceSettingsUpdate(request, env) {
  const { user: admin, resp } = await requireResourcesAdmin(request, env);
  if (resp) return resp;
  const body = await readJson(request);
  const out = {};
  if (body.defaultSort !== undefined) {
    if (!SORT_MODES.includes(body.defaultSort)) return err("সর্টিং অপশন সঠিক নয়");
    out.resources_default_sort = body.defaultSort;
  }
  if (body.newDays !== undefined) {
    const d = parseInt(body.newDays, 10);
    if (!Number.isFinite(d) || d < 0 || d > 365) return err("দিনের সংখ্যা ০ থেকে ৩৬৫ এর মধ্যে দিন");
    out.resources_new_days = String(d);
  }
  if (body.defaultImageBase64 || body.defaultImageUrl !== undefined) {
    const logo = await resolveLogo(env, admin, { logoBase64: body.defaultImageBase64, logoUrl: body.defaultImageUrl });
    if (logo.error) return err(logo.error.replace("লোগো", "ছবি"));
    out.resources_default_image = logo.logo || "";
  }
  if (!Object.keys(out).length) return err("কোনো পরিবর্তন নেই");
  await setSettings(env.DB, out);
  await logActivity(env.DB, { actorUser: admin, category: "settings", actionText: "রিসোর্স সেটিংস আপডেট করেছেন" });
  return ok({ settings: resourceSettings({ ...(await getSettings(env.DB)) }) });
}

// Uploads one image (base64, sent when a picture is pasted into a link box) to
// ImgBB and returns its URL. Login required, limited per person.
export async function handleImageUpload(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  const body = await readJson(request);
  const b64 = String(body.imageBase64 || "");
  if (!b64) return err("ছবি পাওয়া যায়নি");
  if (b64.length > 2_500_000) return err("ছবিটি অনেক বড়");
  const limit = await bumpWindowCounter(env.KV, `imgupload:${user.id}`, 20, 60);
  if (!limit.allowed) return err("অনেকগুলো ছবি আপলোড হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।", 429);
  const settings = await getSettings(env.DB);
  try {
    const { url } = await uploadToImgbb(settings.imgbb_api_key, b64);
    return ok({ url });
  } catch (e) {
    await logActivity(env.DB, { actorUser: user, category: "system", actionText: `পেস্ট করা ছবি আপলোড ব্যর্থ হয়েছে: ${String(e.message || e)}` });
    return err("আপলোড ব্যর্থ হয়েছে।");
  }
}
