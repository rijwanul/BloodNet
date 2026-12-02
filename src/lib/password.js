// Password updates that keep the previous password hash for ONE rollback.
//
// Every password change (own change, forgot-password reset, admin reset)
// goes through setPasswordHash, which moves the old hash into
// prev_password_hash / prev_password_at. An admin can then restore it once,
// within PASSWORD_ROLLBACK_DAYS days (src/handlers/useractions.js). A second
// password change overwrites it, so only the latest previous password is
// ever kept, and a rollback (or its expiry) leaves nothing behind.
// Until arc/migration_password_rollback.sql is run the previous hash is not
// kept and everything else works as before.
import { nowIso } from "./util.js";

export const PASSWORD_ROLLBACK_DAYS = 7;

// whereSql / whereBinds pick the users (e.g. "id = ?" / [id]).
export async function setPasswordHash(env, whereSql, whereBinds, newHash, mustChange) {
  const now = nowIso();
  try {
    await env.DB
      .prepare(`UPDATE users SET prev_password_hash = password_hash, prev_password_at = ?, password_hash = ?, must_change_password = ?, updated_at = ? WHERE ${whereSql}`)
      .bind(now, newHash, mustChange ? 1 : 0, now, ...whereBinds)
      .run();
  } catch (e) {
    if (!/no such column/i.test(String((e && e.message) || e))) throw e;
    await env.DB
      .prepare(`UPDATE users SET password_hash = ?, must_change_password = ?, updated_at = ? WHERE ${whereSql}`)
      .bind(newHash, mustChange ? 1 : 0, now, ...whereBinds)
      .run();
  }
}

// { available, changedAt } for the details popup. Never exposes the hash.
export function rollbackInfo(userRow) {
  const at = userRow.prev_password_at;
  if (!userRow.prev_password_hash || !at) return { available: false, changedAt: null };
  const ageMs = Date.now() - new Date(String(at).replace(" ", "T") + "Z").getTime();
  return { available: ageMs <= PASSWORD_ROLLBACK_DAYS * 24 * 3600 * 1000, changedAt: at };
}
