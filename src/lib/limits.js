// Rate-limit counters and OTP codes, kept in D1 instead of KV.
//
// Why D1: on the Cloudflare Free plan KV allows only 1,000 writes a day,
// while D1 allows about 100,000 row writes. Every counter bump and every
// OTP used to be a KV write, so ordinary traffic (or someone requesting
// OTPs in a loop) could use up the day's KV writes and break OTP and donor
// search for everyone until midnight UTC. D1 also lets the OTP attempt
// counter be increased atomically, so parallel guesses cannot all see
// "0 attempts" the way they could with KV.
//
// Tables (schema.sql, arc/migration_d1_limits.sql): rate_limits, otp_codes.
// Until that migration has been run, everything here falls back to the old
// KV behaviour, so deploying the code first does not break anything.
// Expired rows are removed by the cron (purgeExpiredLimits).

const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;

function isMissingTable(e) {
  return /no such table/i.test(String((e && e.message) || e));
}

// Fixed-window counter: the window starts at the first hit and resets once
// windowMinutes have passed. Returns { allowed: true, remaining } and counts
// the hit, or { allowed: false, retryAfterSeconds } without counting it.
// A request that is already over the limit costs one row read and no write.
export async function bumpWindowCounter(env, key, limitCount, windowMinutes) {
  const now = Date.now();
  const windowMs = Math.max(1, windowMinutes) * 60 * 1000;
  try {
    const row = await env.DB.prepare("SELECT count, expires_at FROM rate_limits WHERE key = ?").bind(key).first();
    if (row && row.expires_at > now && row.count >= limitCount) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((row.expires_at - now) / 1000)) };
    }
    // One statement: start a new window if the old one ended, otherwise add
    // one (capped at limit + 1 so a lost race reads as "over the limit").
    const fresh = await env.DB
      .prepare(
        `INSERT INTO rate_limits (key, count, expires_at) VALUES (?1, 1, ?2 + ?3)
         ON CONFLICT(key) DO UPDATE SET
           count = CASE WHEN rate_limits.expires_at <= ?2 THEN 1
                        WHEN rate_limits.count >= ?4 THEN ?4 + 1
                        ELSE rate_limits.count + 1 END,
           expires_at = CASE WHEN rate_limits.expires_at <= ?2 THEN ?2 + ?3 ELSE rate_limits.expires_at END
         RETURNING count, expires_at`
      )
      .bind(key, now, windowMs, limitCount)
      .first();
    if (fresh.count > limitCount) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((fresh.expires_at - now) / 1000)) };
    }
    return { allowed: true, remaining: limitCount - fresh.count };
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    return kvBumpWindowCounter(env.KV, key, limitCount, windowMinutes);
  }
}

// Reads a counter without changing it: { blocked, retryAfterSeconds }.
export async function peekWindowCounter(env, key, limitCount) {
  const now = Date.now();
  try {
    const row = await env.DB.prepare("SELECT count, expires_at FROM rate_limits WHERE key = ?").bind(key).first();
    if (row && row.expires_at > now && row.count >= limitCount) {
      return { blocked: true, retryAfterSeconds: Math.max(1, Math.ceil((row.expires_at - now) / 1000)) };
    }
    return { blocked: false };
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    return { blocked: false };
  }
}

// Removes a counter (e.g. failed-login counter after a successful login).
export async function resetWindowCounter(env, key) {
  try {
    await env.DB.prepare("DELETE FROM rate_limits WHERE key = ?").bind(key).run();
  } catch (e) {
    if (!isMissingTable(e)) throw e;
  }
}

// The previous KV implementation, used only until the D1 migration is run.
async function kvBumpWindowCounter(kv, key, limitCount, windowMinutes) {
  const raw = await kv.get(key);
  const now = Date.now();
  let state = raw ? JSON.parse(raw) : { count: 0, windowStart: now };
  const windowMs = windowMinutes * 60 * 1000;
  if (now - state.windowStart > windowMs) state = { count: 0, windowStart: now };
  if (state.count >= limitCount) {
    const retryAfterMs = windowMs - (now - state.windowStart);
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
  }
  state.count += 1;
  await kv.put(key, JSON.stringify(state), { expirationTtl: Math.ceil(windowMs / 1000) + 5 });
  return { allowed: true, remaining: limitCount - state.count };
}

// ---------------------------------------------------------------- OTP

const otpKey = (purpose, mobile) => `otp:${purpose}:${mobile}`;

export async function storeOtp(env, purpose, mobile, code) {
  const key = otpKey(purpose, mobile);
  try {
    await env.DB
      .prepare("INSERT INTO otp_codes (key, code, attempts, expires_at) VALUES (?, ?, 0, ?) ON CONFLICT(key) DO UPDATE SET code = excluded.code, attempts = 0, expires_at = excluded.expires_at")
      .bind(key, code, Date.now() + OTP_TTL_MS)
      .run();
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    await env.KV.put(key, JSON.stringify({ code, attempts: 0 }), { expirationTtl: OTP_TTL_MS / 1000 });
  }
}

// Returns 'ok' | 'invalid' | 'expired' | 'too_many_attempts'.
// The attempt is counted BEFORE the code is compared, in one statement, so
// at most OTP_MAX_ATTEMPTS guesses are ever compared per code, however many
// requests arrive at the same time.
export async function verifyOtp(env, purpose, mobile, code, overrideCode = null) {
  if (overrideCode) {
    // Manual/fixed admin OTP mode - no stored state needed at all.
    return safeEqual(String(code), String(overrideCode)) ? "ok" : "invalid";
  }
  const key = otpKey(purpose, mobile);
  try {
    const row = await env.DB
      .prepare("UPDATE otp_codes SET attempts = attempts + 1 WHERE key = ? AND expires_at > ? AND attempts < ? RETURNING code")
      .bind(key, Date.now(), OTP_MAX_ATTEMPTS)
      .first();
    if (!row) {
      const existing = await env.DB.prepare("SELECT attempts, expires_at FROM otp_codes WHERE key = ?").bind(key).first();
      if (existing && existing.expires_at > Date.now()) {
        await env.DB.prepare("DELETE FROM otp_codes WHERE key = ?").bind(key).run();
        return "too_many_attempts";
      }
      return "expired";
    }
    if (!safeEqual(String(code), String(row.code))) return "invalid";
    await env.DB.prepare("DELETE FROM otp_codes WHERE key = ?").bind(key).run();
    return "ok";
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    return kvVerifyOtp(env.KV, key, code);
  }
}

async function kvVerifyOtp(kv, key, code) {
  const raw = await kv.get(key);
  if (!raw) return "expired";
  const data = JSON.parse(raw);
  if (data.attempts >= OTP_MAX_ATTEMPTS) {
    await kv.delete(key);
    return "too_many_attempts";
  }
  if (data.code !== code) {
    data.attempts += 1;
    await kv.put(key, JSON.stringify(data), { expirationTtl: OTP_TTL_MS / 1000 });
    return "invalid";
  }
  await kv.delete(key);
  return "ok";
}

// Constant-time string comparison (same length check leaks only the length).
export function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Cron: deletes expired counters and OTP codes (indexed, cheap).
export async function purgeExpiredLimits(env) {
  const now = Date.now();
  try {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM rate_limits WHERE expires_at <= ?").bind(now),
      env.DB.prepare("DELETE FROM otp_codes WHERE expires_at <= ?").bind(now),
    ]);
  } catch (e) {
    if (!isMissingTable(e)) throw e;
  }
}

// ---------------------------------------------------------------- flags
// Short-lived "confirmed" markers (for example "this user just proved their
// password", used before changing the login number). Kept in rate_limits like
// the counters; falls back to KV until that table exists.
export async function setFlag(env, key, minutes) {
  const expires = Date.now() + minutes * 60 * 1000;
  try {
    await env.DB
      .prepare("INSERT INTO rate_limits (key, count, expires_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = 1, expires_at = excluded.expires_at")
      .bind(key, expires)
      .run();
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    await env.KV.put(key, "1", { expirationTtl: Math.max(60, Math.round(minutes * 60)) });
  }
}

export async function hasFlag(env, key) {
  try {
    const row = await env.DB.prepare("SELECT expires_at FROM rate_limits WHERE key = ?").bind(key).first();
    return !!(row && row.expires_at > Date.now());
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    return !!(await env.KV.get(key));
  }
}

export async function clearFlag(env, key) {
  await resetWindowCounter(env, key);
  try { await env.KV.delete(key); } catch { /* nothing stored in KV */ }
}
