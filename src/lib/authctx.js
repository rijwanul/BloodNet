import { signJwt, verifyJwt } from "./jwt.js";
import { getCookie } from "./util.js";

const COOKIE_NAME = "bn2_session";
const DEFAULT_SESSION_DAYS = 90;

// sessionVersion is the user's users.session_version when the session is
// created. Raising that column (bumpSessionVersion) ends every session made
// before it, e.g. after a password change or reset.
export async function createSessionCookie(userId, request, env, sessionDays, sessionVersion = 0) {
  const days = Number.isFinite(sessionDays) && sessionDays > 0 ? sessionDays : DEFAULT_SESSION_DAYS;
  const seconds = days * 24 * 60 * 60;
  const token = await signJwt({ uid: userId, sv: sessionVersion || 0 }, env.JWT_SECRET, seconds);
  const secure = isHttps(request) ? " Secure;" : "";
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${seconds}; HttpOnly;${secure} SameSite=Lax`;
}

export function clearSessionCookie(request) {
  const secure = isHttps(request) ? " Secure;" : "";
  return `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly;${secure} SameSite=Lax`;
}

// Browsers silently refuse to store a "Secure" cookie unless the page was
// loaded over HTTPS. Production (workers.dev / custom domains on Cloudflare)
// is always HTTPS, but local `wrangler dev` over plain http:// is not - so
// the flag is only added when the incoming request is actually secure,
// otherwise login would appear to "not stick" during local testing.
function isHttps(request) {
  if (!request) return true; // default to the safer flag when unknown
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return true;
  }
}

export async function getCurrentUser(request, env) {
  const token = getCookie(request, COOKIE_NAME);
  if (!token) return null;
  const payload = await verifyJwt(token, env.JWT_SECRET);
  if (!payload || !payload.uid) return null;
  const user = await env.DB.prepare("SELECT * FROM users WHERE id = ? AND deleted = 0").bind(payload.uid).first();
  if (!user) return null;
  if (user.disabled) return null;
  // Tokens from before session versions existed carry no sv (= 0), and an
  // un-migrated users table has no column (= 0), so both keep working.
  if ((payload.sv || 0) !== (user.session_version || 0)) return null;
  return user;
}

// Ends every existing session of these users (their tokens no longer match).
// Returns the new version for a single user, or null if the column does not
// exist yet (migration not run) - then nothing changes.
export async function bumpSessionVersion(env, userIds) {
  const ids = [].concat(userIds).filter((n) => Number.isInteger(n));
  if (!ids.length) return null;
  try {
    const { results } = await env.DB
      .prepare(`UPDATE users SET session_version = COALESCE(session_version, 0) + 1 WHERE id IN (${ids.map(() => "?").join(",")}) RETURNING session_version`)
      .bind(...ids)
      .all();
    return ids.length === 1 && results[0] ? results[0].session_version : null;
  } catch (e) {
    if (/no such column/i.test(String((e && e.message) || e))) return null;
    throw e;
  }
}

export function publicUserFields(u) {
  if (!u) return null;
  return {
    id: u.id,
    mobile: u.mobile,
    name: u.name,
    username: u.username_display,
    isAdmin: !!u.is_admin,
    isRootAdmin: !!u.is_root_admin,
    permissions: JSON.parse(u.permissions_json || "[]"),
    isDonor: !!u.is_donor,
    bloodGroup: u.blood_group,
    mustChangePassword: !!u.must_change_password,
    profilePicUrl: u.profile_pic_url,
  };
}
