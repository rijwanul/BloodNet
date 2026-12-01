// Developers (ডেভেলপারস) and API keys: key crypto, Bangladesh-time periods,
// effective limits and usage counting. Usage rows are never deleted, so the
// history of removed or regenerated keys stays available to the admin.

export const ENDPOINTS = ["resources", "stats_donors"];
export const ENDPOINT_LABELS = { resources: "GET /api/v1/resources", stats_donors: "GET /api/v1/stats/donors" };
export const KEY_STATUS_LABELS = { active: "চালু", disabled: "বন্ধ", retired: "পুরনো (রিজেনারেট হয়েছে)", deleted: "মুছে ফেলা" };

// ---- key generation, hashing, reversible storage ----
function b64url(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function unb64url(str) {
  str = str.replace(/-/g, "+").replace(/_/g, "/");
  while (str.length % 4) str += "=";
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function generateApiKey() {
  return "bnk_" + b64url(crypto.getRandomValues(new Uint8Array(24)));
}

export async function hashApiKey(key) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function aesKey(env) {
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(env.JWT_SECRET || "") + ":api-keys"));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// Keys can be shown to their owner again, so they are stored encrypted (not
// only hashed). The hash is what API requests are looked up by.
export async function encryptApiKey(env, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(env), new TextEncoder().encode(key)));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv, 0);
  out.set(ct, iv.length);
  return b64url(out);
}

export async function decryptApiKey(env, enc) {
  try {
    const all = unb64url(enc);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: all.slice(0, 12) }, await aesKey(env), all.slice(12));
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

// ---- Bangladesh time (UTC+6): limits reset at midnight there ----
export function bdNow(offsetMs = 0) {
  return new Date(Date.now() + 6 * 3600 * 1000 + offsetMs);
}
export function bdDay(offsetDays = 0) {
  return bdNow(offsetDays * 86400 * 1000).toISOString().slice(0, 10);
}
export function bdMonth() {
  return bdNow().toISOString().slice(0, 7);
}

// ---- limits ----
function intOrNull(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
function parseJson(s, fallback) {
  try { const v = JSON.parse(s); return v && typeof v === "object" ? v : fallback; } catch { return fallback; }
}

export function devDefaults(settings) {
  const n = (k, d) => { const v = parseInt(settings[k], 10); return Number.isFinite(v) && v >= 0 ? v : d; };
  return {
    enabled: settings.dev_enabled !== "0",
    autoApprove: settings.dev_auto_approve !== "0",
    maxKeys: n("dev_default_max_keys", 10),
    limitMonth: n("dev_default_limit_month", 10000),
    limitTotal: n("dev_default_limit_total", 0),
    endpointMonth: n("dev_default_endpoint_month", 0),
    endpointTotal: n("dev_default_endpoint_total", 0),
  };
}

// 0 = unlimited. A developer-specific value (when set) wins over the default.
export function effectiveLimits(dev, settings) {
  const d = devDefaults(settings);
  const ov = parseJson(dev.endpoint_limits, {});
  const perEndpoint = {};
  for (const ep of ENDPOINTS) {
    const o = ov[ep] || {};
    perEndpoint[ep] = {
      month: intOrNull(o.month) ?? d.endpointMonth,
      total: intOrNull(o.total) ?? d.endpointTotal,
    };
  }
  return {
    maxKeys: intOrNull(dev.max_keys) ?? d.maxKeys,
    month: intOrNull(dev.limit_month) ?? d.limitMonth,
    total: intOrNull(dev.limit_total) ?? d.limitTotal,
    perEndpoint,
  };
}

export function cleanLimitInput(v) {
  if (v === null || v === undefined || String(v).trim() === "") return { value: null };
  const n = parseInt(v, 10);
  if (!Number.isFinite(n) || n < 0 || n > 1e9) return { error: true };
  return { value: n };
}

// Reads the developer's counters (one query) and returns usage vs limits.
export async function usageSummary(db, dev, settings) {
  const limits = effectiveLimits(dev, settings);
  const month = bdMonth();
  const { results } = await db.prepare("SELECT month, endpoint, count FROM api_usage_month WHERE developer_id = ?").bind(dev.id).all();
  const used = { month: 0, total: 0, perEndpoint: {} };
  for (const ep of ENDPOINTS) used.perEndpoint[ep] = { month: 0, total: 0 };
  for (const r of results) {
    used.total += r.count;
    if (r.month === month) used.month += r.count;
    const e = used.perEndpoint[r.endpoint] || (used.perEndpoint[r.endpoint] = { month: 0, total: 0 });
    e.total += r.count;
    if (r.month === month) e.month += r.count;
  }
  return { limits, used };
}

// Which limit (if any) blocks one more call to `endpoint`.
export function blockedBy(summary, endpoint) {
  const { limits: l, used: u } = summary;
  if (l.month > 0 && u.month >= l.month) return "monthly limit (all endpoints)";
  if (l.total > 0 && u.total >= l.total) return "all-time limit (all endpoints)";
  const le = l.perEndpoint[endpoint] || { month: 0, total: 0 };
  const ue = u.perEndpoint[endpoint] || { month: 0, total: 0 };
  if (le.month > 0 && ue.month >= le.month) return "monthly limit for this endpoint";
  if (le.total > 0 && ue.total >= le.total) return "all-time limit for this endpoint";
  return null;
}

// Two upserts (daily + monthly counters) and, at most every 10 minutes per key,
// a last-used stamp - all in one batch to stay light on the Free plan.
export function recordHitStatements(db, keyId, developerId, endpoint) {
  const day = bdDay();
  const month = bdMonth();
  return [
    db.prepare("INSERT INTO api_usage_day (day, key_id, developer_id, endpoint, count) VALUES (?, ?, ?, ?, 1) ON CONFLICT(day, key_id, endpoint) DO UPDATE SET count = count + 1").bind(day, keyId, developerId, endpoint),
    db.prepare("INSERT INTO api_usage_month (month, developer_id, endpoint, count) VALUES (?, ?, ?, 1) ON CONFLICT(month, developer_id, endpoint) DO UPDATE SET count = count + 1").bind(month, developerId, endpoint),
    db.prepare("UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ? AND (last_used_at IS NULL OR last_used_at < datetime('now', '-10 minutes'))").bind(keyId),
  ];
}

// Per-key usage (every key ever created, including deleted/retired ones) plus
// month-by-month totals. Used by the developer's own page and the admin popup.
export async function usageReport(db, developerId) {
  const today = bdDay();
  const d7 = bdDay(-6);
  const month = bdMonth();
  const [keys, perKey, months] = await Promise.all([
    db.prepare("SELECT id, name, status, created_at, last_used_at, ended_at FROM api_keys WHERE developer_id = ? ORDER BY id ASC").bind(developerId).all(),
    db.prepare(
      `SELECT key_id, endpoint, SUM(count) AS total,
              SUM(CASE WHEN day = ? THEN count ELSE 0 END) AS today,
              SUM(CASE WHEN day >= ? THEN count ELSE 0 END) AS d7,
              SUM(CASE WHEN substr(day, 1, 7) = ? THEN count ELSE 0 END) AS month
         FROM api_usage_day WHERE developer_id = ? GROUP BY key_id, endpoint`
    ).bind(today, d7, month, developerId).all(),
    db.prepare("SELECT month, endpoint, count FROM api_usage_month WHERE developer_id = ? ORDER BY month DESC LIMIT 60").bind(developerId).all(),
  ]);
  const byKey = new Map();
  for (const r of perKey.results) {
    if (!byKey.has(r.key_id)) byKey.set(r.key_id, {});
    byKey.get(r.key_id)[r.endpoint] = { today: r.today, d7: r.d7, month: r.month, total: r.total };
  }
  return {
    keys: keys.results.map((k) => ({
      id: k.id, name: k.name, status: k.status, createdAt: k.created_at, lastUsedAt: k.last_used_at, endedAt: k.ended_at,
      endpoints: byKey.get(k.id) || {},
    })),
    months: months.results,
  };
}
