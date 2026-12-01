// Developers (ডেভেলপারস): registration, API keys and usage for users, plus the
// admin management endpoints. See also src/lib/developers.js and apiv1.js.
import { ok, err, readJson, nowIso, isValidBdMobile, DELETED_USER_LABEL } from "../lib/util.js";
import { getSettings, setSettings } from "../lib/settings.js";
import { getCurrentUser } from "../lib/authctx.js";
import { hasPermission, isAnyAdmin } from "../lib/permissions.js";
import { logActivity } from "../lib/activity.js";
import { addNotification } from "../lib/notifications.js";
import {
  ENDPOINTS, generateApiKey, hashApiKey, encryptApiKey, decryptApiKey,
  devDefaults, effectiveLimits, cleanLimitInput, usageSummary, usageReport,
} from "../lib/developers.js";

const LINK_TYPES = ["linkedin", "github", "website", "other"];
const OPEN_KEY_STATUSES = "('active','disabled')";

function parseJson(s, fallback) {
  try { const v = JSON.parse(s); return v ?? fallback; } catch { return fallback; }
}

function cleanUrl(raw, maxLen = 300) {
  let u = String(raw || "").trim();
  if (!u) return null;
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  if (u.length > maxLen) return null;
  try {
    const x = new URL(u);
    if (!/^https?:$/.test(x.protocol) || !x.hostname.includes(".")) return null;
    return u;
  } catch { return null; }
}

function isFacebookUrl(u) {
  try {
    const h = new URL(u).hostname.toLowerCase();
    return ["facebook.com", "fb.com", "fb.me"].some((d) => h === d || h.endsWith("." + d));
  } catch { return false; }
}

function devShape(d) {
  return {
    id: d.id,
    status: d.status,
    name: d.name,
    mobile: d.mobile,
    facebookUrl: d.facebook_url,
    otherLinks: parseJson(d.other_links, []),
    purpose: d.purpose,
    rejectReason: d.reject_reason || "",
    createdAt: d.created_at,
    approvedAt: d.approved_at,
  };
}

async function createKey(env, developerId, name) {
  const key = generateApiKey();
  const res = await env.DB
    .prepare("INSERT INTO api_keys (developer_id, name, key_hash, key_enc, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)")
    .bind(developerId, name, await hashApiKey(key), await encryptApiKey(env, key), nowIso())
    .run();
  return { id: res.meta.last_row_id, key };
}

function cleanKeyName(raw) {
  const n = String(raw || "").trim();
  if (!n || n.length > 40) return null;
  return n;
}

// ------------------------------------------------------------------ USER
async function userAndDev(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return { resp: err("লগইন প্রয়োজন", 401) };
  const dev = await env.DB.prepare("SELECT * FROM developers WHERE user_id = ?").bind(user.id).first();
  return { user, dev };
}

export async function handleDeveloperMe(request, env) {
  const { user, dev, resp } = await userAndDev(request, env);
  if (resp) return resp;
  const settings = await getSettings(env.DB);
  const defaults = devDefaults(settings);
  const out = {
    enabled: defaults.enabled,
    user: { name: user.name || "", username: user.username_display || "", mobile: user.mobile },
    developer: dev ? devShape(dev) : null,
  };
  if (dev && dev.status === "approved") {
    const [summary, report] = await Promise.all([usageSummary(env.DB, dev, settings), usageReport(env.DB, dev.id)]);
    out.maxKeys = summary.limits.maxKeys;
    out.limits = summary.limits;
    out.used = summary.used;
    out.keys = report.keys.filter((k) => k.status === "active" || k.status === "disabled");
    out.report = report;
    out.endpoints = ENDPOINTS;
  }
  return ok(out);
}

export async function handleDeveloperRegister(request, env) {
  const { user, dev, resp } = await userAndDev(request, env);
  if (resp) return resp;
  const settings = await getSettings(env.DB);
  const defaults = devDefaults(settings);
  if (!defaults.enabled) return err("ডেভেলপার রেজিস্ট্রেশন এখন বন্ধ আছে");
  if (dev && dev.status !== "rejected") return err("আপনি আগেই আবেদন করেছেন");

  const body = await readJson(request);
  // The username always comes from the logged-in account; a different value
  // means the form was tampered with.
  if (String(body.username || "").trim().toLowerCase() !== String(user.username_slug || "").toLowerCase()) {
    return err("ইউজারনেম পরিবর্তন করা যায় না", 403);
  }
  const name = String(body.name || "").trim();
  if (name.length < 2 || name.length > 80) return err("সঠিক নাম দিন");
  const mobile = String(body.mobile || "").trim();
  if (!isValidBdMobile(mobile)) return err("সঠিক মোবাইল নাম্বার দিন");
  const facebook = cleanUrl(body.facebookUrl);
  if (!facebook || !isFacebookUrl(facebook)) return err("সঠিক ফেইসবুক একাউন্টের লিংক দিন");
  const purpose = String(body.purpose || "").trim();
  if (purpose.length < 10) return err("API কোথায় ব্যবহার করবেন তা একটু বিস্তারিত লিখুন");
  if (purpose.length > 1000) return err("বিবরণ সর্বোচ্চ ১০০০ অক্ষরের হতে পারবে");

  const others = [];
  for (const l of (Array.isArray(body.otherLinks) ? body.otherLinks : []).slice(0, 4)) {
    const url = cleanUrl(l && l.url);
    if (!String(l && l.url || "").trim()) continue;
    if (!url) return err("অন্য লিংকগুলো সঠিক নয়");
    others.push({ type: LINK_TYPES.includes(l.type) ? l.type : "other", url });
  }

  const auto = defaults.autoApprove;
  const now = nowIso();
  let developerId;
  if (dev) {
    await env.DB.prepare(
      `UPDATE developers SET name = ?, mobile = ?, facebook_url = ?, other_links = ?, purpose = ?, status = ?, reject_reason = NULL,
              approved_at = ?, updated_at = ? WHERE id = ?`
    ).bind(name, mobile, facebook, JSON.stringify(others), purpose, auto ? "approved" : "pending", auto ? now : null, now, dev.id).run();
    developerId = dev.id;
  } else {
    const r = await env.DB.prepare(
      `INSERT INTO developers (user_id, name, mobile, facebook_url, other_links, purpose, status, created_at, approved_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(user.id, name, mobile, facebook, JSON.stringify(others), purpose, auto ? "approved" : "pending", now, auto ? now : null, now).run();
    developerId = r.meta.last_row_id;
  }
  if (auto) {
    const has = await env.DB.prepare("SELECT COUNT(*) c FROM api_keys WHERE developer_id = ?").bind(developerId).first();
    if (!has.c) await createKey(env, developerId, "Default");
  }
  await logActivity(env.DB, { actorUser: user, category: "settings", actionText: `ডেভেলপার হিসেবে আবেদন করেছেন${auto ? " (স্বয়ংক্রিয় অনুমোদন)" : ""}` });
  return ok({ status: auto ? "approved" : "pending" });
}

async function approvedDev(request, env) {
  const r = await userAndDev(request, env);
  if (r.resp) return r;
  if (!r.dev || r.dev.status !== "approved") return { resp: err("ডেভেলপার একাউন্ট চালু নেই", 403) };
  const settings = await getSettings(env.DB);
  if (!devDefaults(settings).enabled) return { resp: err("ডেভেলপার সুবিধা এখন বন্ধ আছে", 403) };
  return { ...r, settings };
}

async function ownKey(env, dev, id) {
  return env.DB.prepare(`SELECT * FROM api_keys WHERE id = ? AND developer_id = ? AND status IN ${OPEN_KEY_STATUSES}`).bind(id, dev.id).first();
}

export async function handleKeyCreate(request, env) {
  const { dev, settings, resp } = await approvedDev(request, env);
  if (resp) return resp;
  const name = cleanKeyName((await readJson(request)).name);
  if (!name) return err("key-এর নাম দিন (সর্বোচ্চ ৪০ অক্ষর)");
  const max = effectiveLimits(dev, settings).maxKeys;
  const count = await env.DB.prepare(`SELECT COUNT(*) c FROM api_keys WHERE developer_id = ? AND status IN ${OPEN_KEY_STATUSES}`).bind(dev.id).first();
  if (max > 0 && count.c >= max) return err(`সর্বোচ্চ ${max}টি key তৈরি করা যায়`);
  const { id } = await createKey(env, dev.id, name);
  return ok({ id });
}

export async function handleKeyUpdate(request, env, id) {
  const { dev, resp } = await approvedDev(request, env);
  if (resp) return resp;
  const key = await ownKey(env, dev, id);
  if (!key) return err("key পাওয়া যায়নি", 404);
  const body = await readJson(request);
  let name = key.name;
  let status = key.status;
  if (body.name !== undefined) {
    name = cleanKeyName(body.name);
    if (!name) return err("key-এর নাম দিন (সর্বোচ্চ ৪০ অক্ষর)");
  }
  if (body.status !== undefined) {
    if (!["active", "disabled"].includes(body.status)) return err("সঠিক স্ট্যাটাস দিন");
    status = body.status;
  }
  await env.DB.prepare("UPDATE api_keys SET name = ?, status = ? WHERE id = ?").bind(name, status, id).run();
  return ok({ updated: true });
}

export async function handleKeyReveal(request, env, id) {
  const { dev, resp } = await approvedDev(request, env);
  if (resp) return resp;
  const key = await ownKey(env, dev, id);
  if (!key || !key.key_enc) return err("key পাওয়া যায়নি", 404);
  const plain = await decryptApiKey(env, key.key_enc);
  if (!plain) return err("key পড়া যায়নি, রিজেনারেট করুন");
  return ok({ key: plain });
}

// The old key stops working at once; its usage history stays with it.
export async function handleKeyRegenerate(request, env, id) {
  const { dev, resp } = await approvedDev(request, env);
  if (resp) return resp;
  const key = await ownKey(env, dev, id);
  if (!key) return err("key পাওয়া যায়নি", 404);
  const fresh = generateApiKey();
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare("UPDATE api_keys SET status = 'retired', key_hash = NULL, key_enc = NULL, ended_at = ? WHERE id = ?").bind(now, id),
    env.DB.prepare("INSERT INTO api_keys (developer_id, name, key_hash, key_enc, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)")
      .bind(dev.id, key.name, await hashApiKey(fresh), await encryptApiKey(env, fresh), now),
  ]);
  return ok({ regenerated: true });
}

// Hidden from the developer, kept (without the secret) for the admin's history.
export async function handleKeyDelete(request, env, id) {
  const { dev, resp } = await approvedDev(request, env);
  if (resp) return resp;
  const key = await ownKey(env, dev, id);
  if (!key) return err("key পাওয়া যায়নি", 404);
  await env.DB.prepare("UPDATE api_keys SET status = 'deleted', key_hash = NULL, key_enc = NULL, ended_at = ? WHERE id = ?").bind(nowIso(), id).run();
  return ok({ deleted: true });
}

// ----------------------------------------------------------------- ADMIN
async function requireDevAdmin(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return { resp: err("লগইন প্রয়োজন", 401) };
  if (!isAnyAdmin(user)) return { resp: err("অ্যাডমিন অ্যাক্সেস প্রয়োজন", 403) };
  if (!hasPermission(user, "manage_developers")) return { resp: err("এই অংশে আপনার অনুমতি নেই", 403) };
  return { user };
}

export async function handleAdminDevelopersList(request, env) {
  const { resp } = await requireDevAdmin(request, env);
  if (resp) return resp;
  const filter = new URL(request.url).searchParams.get("filter") || "all";
  const where = filter === "pending" ? "WHERE d.status = 'pending'" : "";
  const [rows, pending, settings] = await Promise.all([
    env.DB.prepare(
      `SELECT d.*, u.username_display, u.name AS account_name, u.mobile AS account_mobile, u.deleted AS user_deleted,
              (SELECT COUNT(*) FROM api_keys k WHERE k.developer_id = d.id AND k.status IN ${OPEN_KEY_STATUSES}) AS key_count,
              (SELECT COALESCE(SUM(m.count), 0) FROM api_usage_month m WHERE m.developer_id = d.id) AS total_hits
         FROM developers d JOIN users u ON u.id = d.user_id ${where}
        ORDER BY d.id DESC LIMIT 300`
    ).all(),
    env.DB.prepare("SELECT COUNT(*) c FROM developers WHERE status = 'pending'").first(),
    getSettings(env.DB),
  ]);
  return ok({
    developers: rows.results.map((d) => ({
      ...devShape(d),
      limitMonth: d.limit_month,
      limitTotal: d.limit_total,
      maxKeys: d.max_keys,
      endpointLimits: parseJson(d.endpoint_limits, {}),
      username: d.user_deleted ? "" : (d.username_display || ""),
      userDeleted: !!d.user_deleted,
      accountName: d.user_deleted ? DELETED_USER_LABEL : (d.account_name || ""),
      accountMobile: d.user_deleted ? "" : d.account_mobile,
      keyCount: d.key_count,
      totalHits: d.total_hits,
    })),
    pendingCount: pending.c,
    settings: devDefaults(settings),
    endpoints: ENDPOINTS,
  });
}

export async function handleAdminDeveloperSettings(request, env) {
  const { user: admin, resp } = await requireDevAdmin(request, env);
  if (resp) return resp;
  const b = await readJson(request);
  const out = {};
  if (b.enabled !== undefined) out.dev_enabled = b.enabled ? "1" : "0";
  if (b.autoApprove !== undefined) out.dev_auto_approve = b.autoApprove ? "1" : "0";
  const nums = { maxKeys: "dev_default_max_keys", limitMonth: "dev_default_limit_month", limitTotal: "dev_default_limit_total", endpointMonth: "dev_default_endpoint_month", endpointTotal: "dev_default_endpoint_total" };
  for (const [k, col] of Object.entries(nums)) {
    if (b[k] === undefined) continue;
    const n = cleanLimitInput(b[k]);
    if (n.error || n.value === null) return err("সংখ্যা সঠিক নয় (০ মানে আনলিমিটেড)");
    out[col] = String(n.value);
  }
  if (!Object.keys(out).length) return err("কোনো পরিবর্তন নেই");
  await setSettings(env.DB, out);
  await logActivity(env.DB, { actorUser: admin, category: "settings", actionText: "ডেভেলপার সেটিংস আপডেট করেছেন" });
  return ok({ settings: devDefaults(await getSettings(env.DB)) });
}

async function loadDev(env, id) {
  return env.DB.prepare("SELECT * FROM developers WHERE id = ?").bind(id).first();
}

export async function handleAdminDeveloperApprove(request, env, id) {
  const { user: admin, resp } = await requireDevAdmin(request, env);
  if (resp) return resp;
  const dev = await loadDev(env, id);
  if (!dev) return err("ডেভেলপার পাওয়া যায়নি", 404);
  const now = nowIso();
  await env.DB.prepare("UPDATE developers SET status = 'approved', reject_reason = NULL, approved_at = COALESCE(approved_at, ?), updated_at = ? WHERE id = ?").bind(now, now, id).run();
  const has = await env.DB.prepare("SELECT COUNT(*) c FROM api_keys WHERE developer_id = ?").bind(id).first();
  if (!has.c) await createKey(env, id, "Default");
  if (dev.status === "pending" || dev.status === "rejected") {
    await addNotification(env.DB, dev.user_id, "developer_approved", "আপনার ডেভেলপার একাউন্ট অনুমোদিত হয়েছে। এখন More থেকে ডেভেলপারস পেজে গিয়ে API key ব্যবহার করুন।");
  }
  await logActivity(env.DB, { actorUser: admin, category: "settings", actionText: `ডেভেলপার চালু করেছেন: ${dev.name}` });
  return ok({ approved: true });
}

export async function handleAdminDeveloperReject(request, env, id) {
  const { user: admin, resp } = await requireDevAdmin(request, env);
  if (resp) return resp;
  const dev = await loadDev(env, id);
  if (!dev) return err("ডেভেলপার পাওয়া যায়নি", 404);
  const reason = String((await readJson(request)).reason || "").trim().slice(0, 200);
  if (!reason) return err("বাতিলের কারণ লিখুন");
  await env.DB.prepare("UPDATE developers SET status = 'rejected', reject_reason = ?, updated_at = ? WHERE id = ?").bind(reason, nowIso(), id).run();
  await addNotification(env.DB, dev.user_id, "developer_rejected", `আপনার ডেভেলপার আবেদন অনুমোদন করা হয়নি। কারণ: ${reason}`);
  await logActivity(env.DB, { actorUser: admin, category: "settings", actionText: `ডেভেলপার আবেদন বাতিল করেছেন: ${dev.name}` });
  return ok({ rejected: true });
}

export async function handleAdminDeveloperSuspend(request, env, id, suspend) {
  const { user: admin, resp } = await requireDevAdmin(request, env);
  if (resp) return resp;
  const dev = await loadDev(env, id);
  if (!dev) return err("ডেভেলপার পাওয়া যায়নি", 404);
  await env.DB.prepare("UPDATE developers SET status = ?, updated_at = ? WHERE id = ?").bind(suspend ? "suspended" : "approved", nowIso(), id).run();
  await logActivity(env.DB, { actorUser: admin, category: "settings", actionText: `ডেভেলপার ${suspend ? "সাসপেন্ড" : "আবার চালু"} করেছেন: ${dev.name}` });
  return ok({ updated: true });
}

export async function handleAdminDeveloperLimits(request, env, id) {
  const { user: admin, resp } = await requireDevAdmin(request, env);
  if (resp) return resp;
  const dev = await loadDev(env, id);
  if (!dev) return err("ডেভেলপার পাওয়া যায়নি", 404);
  const b = await readJson(request);
  const maxKeys = cleanLimitInput(b.maxKeys);
  const month = cleanLimitInput(b.limitMonth);
  const total = cleanLimitInput(b.limitTotal);
  if (maxKeys.error || month.error || total.error) return err("সংখ্যা সঠিক নয় (ফাঁকা মানে ডিফল্ট, ০ মানে আনলিমিটেড)");
  const eps = {};
  for (const ep of ENDPOINTS) {
    const o = (b.endpointLimits || {})[ep] || {};
    const m = cleanLimitInput(o.month);
    const t = cleanLimitInput(o.total);
    if (m.error || t.error) return err("সংখ্যা সঠিক নয় (ফাঁকা মানে ডিফল্ট, ০ মানে আনলিমিটেড)");
    if (m.value !== null || t.value !== null) eps[ep] = { month: m.value, total: t.value };
  }
  await env.DB.prepare("UPDATE developers SET max_keys = ?, limit_month = ?, limit_total = ?, endpoint_limits = ?, updated_at = ? WHERE id = ?")
    .bind(maxKeys.value, month.value, total.value, Object.keys(eps).length ? JSON.stringify(eps) : null, nowIso(), id).run();
  await logActivity(env.DB, { actorUser: admin, category: "settings", actionText: `ডেভেলপারের লিমিট বদলেছেন: ${dev.name}` });
  return ok({ updated: true });
}

// Developer > key name > usage (the secret keys are never shown here).
export async function handleAdminDeveloperUsage(request, env, id) {
  const { resp } = await requireDevAdmin(request, env);
  if (resp) return resp;
  const dev = await loadDev(env, id);
  if (!dev) return err("ডেভেলপার পাওয়া যায়নি", 404);
  const settings = await getSettings(env.DB);
  const [summary, report] = await Promise.all([usageSummary(env.DB, dev, settings), usageReport(env.DB, dev.id)]);
  return ok({ developer: devShape(dev), limits: summary.limits, used: summary.used, report, endpoints: ENDPOINTS });
}

// Small counts for the admin menu badges.
export async function handleAdminPendingCounts(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user || !isAnyAdmin(user)) return err("অ্যাডমিন অ্যাক্সেস প্রয়োজন", 403);
  const out = { resources: 0, developers: 0 };
  if (hasPermission(user, "manage_external_sources")) {
    out.resources = (await env.DB.prepare("SELECT COUNT(*) c FROM external_sources WHERE status = 'pending' OR pending_edit IS NOT NULL").first()).c;
  }
  if (hasPermission(user, "manage_developers")) {
    try { out.developers = (await env.DB.prepare("SELECT COUNT(*) c FROM developers WHERE status = 'pending'").first()).c; } catch { /* not migrated yet */ }
  }
  return ok(out);
}
