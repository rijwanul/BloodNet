// Site settings are stored as rows in D1 `settings` (key/value).
// getSettings() loads them all into a plain object; callers should fetch
// once per request and pass the object around rather than re-querying.

//
// The settings table has 100+ rows and nearly every request reads it, often
// more than once, which used most of the Free plan's daily D1 read budget.
// So the result is kept in memory for SETTINGS_CACHE_MS per Worker
// instance. Saving settings clears it at once in the instance that saved;
// other instances pick the change up within SETTINGS_CACHE_MS.
const SETTINGS_CACHE_MS = 30 * 1000;
let cached = null;
let cachedAt = 0;

export async function getSettings(db) {
  if (cached && Date.now() - cachedAt < SETTINGS_CACHE_MS) return { ...cached };
  const { results } = await db.prepare("SELECT key, value FROM settings").all();
  const out = {};
  for (const row of results) out[row.key] = row.value;
  cached = out;
  cachedAt = Date.now();
  return { ...out };
}

export function clearSettingsCache() {
  cached = null;
}

export async function setSetting(db, key, value) {
  clearSettingsCache();
  await db
    .prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(key, String(value))
    .run();
}

export async function setSettings(db, obj) {
  const stmts = Object.entries(obj).map(([k, v]) =>
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, String(v))
  );
  clearSettingsCache();
  if (stmts.length) await db.batch(stmts);
}

export function settingBool(settings, key, fallback = false) {
  if (!(key in settings)) return fallback;
  return settings[key] === "1" || settings[key] === "true";
}

export function settingInt(settings, key, fallback = 0) {
  const v = parseInt(settings[key], 10);
  return Number.isFinite(v) ? v : fallback;
}
