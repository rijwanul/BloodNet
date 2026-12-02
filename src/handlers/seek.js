import { seekSources } from "../lib/resources.js";
import { cachedResponse } from "../lib/cache.js";
import { bumpWindowCounter } from "../lib/limits.js";
import { ok, err, readJson, isValidBloodGroup, nowIso, maskMobile, BLOOD_GROUPS } from "../lib/util.js";
import { getSettings, settingInt } from "../lib/settings.js";
import { getCurrentUser, publicUserFields } from "../lib/authctx.js";
import { getLock, setLock, clearLock, findLockForDonor, checkAndBumpRateLimit } from "../lib/kvstore.js";
import { logActivity } from "../lib/activity.js";
import { sendNotificationSms, renderSmsTemplate } from "../lib/sms.js";
import { addNotification, addCallAlert } from "../lib/notifications.js";
import { sendTelegramToUser } from "../lib/telegramMessages.js";
import { wakeExpiredSnoozes, sendPendingWakeSms } from "../lib/scheduled.js";
import { statusLabel, callActionWords, CANNOT_REASON_LABELS_BN as CANNOT_REASON_LABELS } from "../lib/callLabels.js";

// Flips expired pauses back to ON (so searches are correct immediately) and
// flags those donors for the "ON again" SMS. Returns how many were flipped.
export async function wakeSnoozedDonors(db) {
  return wakeExpiredSnoozes(db);
}

// Same, plus sends the SMS right away in the background (at most 3 donors
// per request to stay inside the Free plan's subrequest limit; the cron
// sends whatever is left).
export async function wakeSnoozedDonorsAndNotify(env) {
  const n = await wakeExpiredSnoozes(env.DB);
  if (n > 0) await sendPendingWakeSms(env, 3);
}

export async function releaseExpiredLocks(db) {
  await db
    .prepare("UPDATE users SET locked_by_requester_id = NULL, lock_expires_at = NULL WHERE lock_expires_at IS NOT NULL AND lock_expires_at <= datetime('now')")
    .run();
}

// Rows older than the rolling call-limit window are pruned lazily so a
// fresh seeking session (after the requester's rate-limit window resets)
// naturally starts without old exclusions lingering forever.
export async function pruneOldExclusions(db, requesterId, windowMinutes) {
  await db
    .prepare(`DELETE FROM seek_exclusions WHERE requester_id = ? AND created_at <= datetime('now', '-${Math.max(1, windowMinutes)} minutes')`)
    .bind(requesterId)
    .run();
}

// Donors available right now, WITHOUT writing anything: a pause that has
// already run out counts as ON here, and the cron (or a logged-in search)
// flips the row itself. Public pages use this so an anonymous request never
// causes a D1 write.
export const AVAILABLE_NOW_SQL = `is_donor = 1 AND deleted = 0 AND (eligibility_status = 'on'
  OR (eligibility_status = 'snoozed' AND eligibility_snooze_until IS NOT NULL AND eligibility_snooze_until <= datetime('now')))`;

export async function handleSeekCount(request, env, ctx) {
  const url = new URL(request.url);
  const bloodGroup = url.searchParams.get("bloodGroup");
  if (!isValidBloodGroup(bloodGroup)) return err("সঠিক রক্তের গ্রুপ দিন");
  // A donor searching for blood of their own group should not see
  // themselves counted as an eligible donor for their own request - they
  // are the requester in this moment, not an eligible candidate for it.
  // Logged-out visitors all get the same answer, so theirs is edge-cached.
  const requester = await getCurrentUser(request, env);
  if (!requester) return cachedResponse(request, ctx, 30, () => seekCountResponse(env, bloodGroup, 0));
  return seekCountResponse(env, bloodGroup, requester.id);
}

async function seekCountResponse(env, bloodGroup, excludeId) {
  const row = await env.DB
    .prepare(`SELECT COUNT(*) as c FROM users WHERE ${AVAILABLE_NOW_SQL} AND blood_group = ? AND id != ?`)
    .bind(bloodGroup, excludeId)
    .first();
  // This endpoint needs no login (getCurrentUser above returns null
  // gracefully when logged out), so it's the earliest point the frontend
  // can know the count is zero - bundling externalSources here lets the
  // seek page show alternative resources immediately instead of forcing
  // a logged-out visitor through the mobile-number gate first only to
  // land on the exact same "no donors" message afterwards.
  let externalSources = [];
  if (row.c === 0) {
    externalSources = await seekSources(env.DB);
  }
  return ok({ count: row.c, externalSources });
}

export function donorPublicShape(d, settings) {
  const vis = safeJson(d.visibility_json) || {};
  // Inside the active /seek flow the requester is by definition a logged-in
  // patient actively being matched to this donor, so every visibility tier
  // except "hidden" is shown here (this is precisely what "patients_only"
  // means - visible ONLY in this context, not on the general public page).
  const isVisible = (field, def) => (vis[field] || def) !== "hidden";
  return {
    id: d.id,
    name: d.name || "নাম প্রদান করেননি",
    username: d.username_display,
    profilePicUrl: d.profile_pic_url,
    bloodGroup: d.blood_group,
    totalDonations: (d.extra_donation_count || 0) + (d.explicit_donation_count || 0),
    addressSummary: isVisible("address_summary", "patients_only") ? d.address_summary : null,
    lastDonationDate: isVisible("last_donation_date", "patients_only") ? d.last_donation_date : null,
    note: d.donor_note || null,
    mobileMasked: maskMobile(d.mobile, settings),
  };
}

function safeJson(s) {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return {};
  }
}

// True once the number has actually been revealed for this requester+donor
// pair (a 'pending' or later-status calls row exists) - used to tell the
// frontend to skip straight past the reveal+countdown UI on a page refresh
// instead of restarting the 20-second timer from zero every time.
async function hasCallStarted(db, requesterId, donorId) {
  const row = await db.prepare("SELECT id FROM calls WHERE requester_id = ? AND donor_id = ? ORDER BY created_at DESC LIMIT 1").bind(requesterId, donorId).first();
  return !!row;
}

// Same as donorPublicShape, plus the real number - but ONLY when this
// requester has already revealed it for this donor (a calls row exists), so
// a refresh can show the same number again without a new reveal/fetch.
async function donorShapeForRequester(db, requesterId, d, settings) {
  const shape = donorPublicShape(d, settings);
  const alreadyCalled = await hasCallStarted(db, requesterId, d.id);
  if (alreadyCalled) shape.mobile = d.mobile;
  return { donor: shape, alreadyCalled };
}

export async function handleSeekLock(request, env) {
  // getCurrentUser only reads the session cookie/DB row; readJson only reads
  // the request body stream. Neither touches the other, so they run together
  // instead of one after another.
  const [requester, body] = await Promise.all([getCurrentUser(request, env), readJson(request)]);
  if (!requester) return err("রক্তদাতা খুঁজতে লগইন প্রয়োজন", 401);
  const bloodGroup = body.bloodGroup;
  if (!isValidBloodGroup(bloodGroup)) return err("সঠিক রক্তের গ্রুপ দিন");

  // Housekeeping (waking snoozed donors, releasing expired locks) is
  // intentionally SKIPPED here so the very first donor of a search returns
  // as fast as possible. From the 2nd donor onward this same housekeeping
  // runs as background work inside /api/seek/prefetch (see below) while the
  // frontend has already moved on to a donor it prefetched earlier, so it
  // costs nothing on the critical path there either. The hourly cron job
  // is the fallback if a requester's whole session only ever sees one donor.
  // Settings and the existing-lock check are independent (a D1 read and a
  // KV read), so they run together too.
  const [settings, existingLock] = await Promise.all([getSettings(env.DB), getLock(env.KV, requester.id, bloodGroup)]);
  const limitMinutes = settingInt(settings, "call_limit_minutes", 15);

  // Re-serve the same donor if this requester already has an active lock
  // FOR THIS BLOOD GROUP specifically - lets a page refresh return to the
  // same donor instead of re-rolling, without leaking a stale lock from a
  // previously (or simultaneously) browsed different blood group. Each
  // blood group gets its own independent lock, so a requester who starts
  // an O+ search, backs out, and starts an A+ search gets a genuinely fresh
  // A+ match instead of being stuck with whatever donor O+ had locked.
  //
  // The exclusion prune below doesn't depend on this lookup (or vice versa),
  // so on a refresh of an existing donor the two overlap instead of the
  // prune adding a whole extra round trip after the fact.
  let prunePromise = null;
  if (existingLock) {
    prunePromise = pruneOldExclusions(env.DB, requester.id, limitMinutes);
    const [donor] = await Promise.all([
      env.DB.prepare("SELECT u.*, (SELECT COUNT(*) FROM donations WHERE user_id = u.id) as explicit_donation_count FROM users u WHERE id = ? AND deleted = 0").bind(existingLock.donorId).first(),
      prunePromise,
    ]);
    if (donor) return ok({ ...(await donorShapeForRequester(env.DB, requester.id, donor, settings)), bloodGroup });
    await clearLock(env.KV, requester.id, bloodGroup);
  }

  const limitCount = settingInt(settings, "call_limit_count", 20);
  // Prune (if not already kicked off above) and the rate-limit bump don't
  // depend on each other either - both must finish before the SELECT below,
  // but neither needs to wait for the other first.
  const [, rate] = await Promise.all([
    prunePromise || pruneOldExclusions(env.DB, requester.id, limitMinutes),
    checkAndBumpRateLimit(env, requester.id, limitCount, limitMinutes),
  ]);
  if (!rate.allowed) {
    return err(
      `আপনার লিমিট শেষ হয়েছে। আপনি ${limitMinutes} মিনিট এর মধ্যে সর্বোচ্চ ${limitCount} জন ডোনারের সাথে যোগাযোগ করতে পারবেন। অনুগ্রহ করে অপেক্ষা করুন।`,
      429,
      { retryAfterSeconds: rate.retryAfterSeconds }
    );
  }

  // Never re-serve a donor already shown to THIS requester in the current
  // session, even if they've since cycled back to eligible/top-of-queue -
  // other requesters can still be shown them. A requester also never gets
  // matched to themselves, even if they happen to be an eligible donor of
  // the exact group they're searching for.
  const donor = await env.DB
    .prepare(
      `SELECT u.*, (SELECT COUNT(*) FROM donations WHERE user_id = u.id) as explicit_donation_count
       FROM users u
       WHERE is_donor = 1 AND blood_group = ? AND eligibility_status = 'on' AND deleted = 0
         AND id != ?
         AND (locked_by_requester_id IS NULL OR lock_expires_at <= datetime('now'))
         AND id NOT IN (SELECT donor_id FROM seek_exclusions WHERE requester_id = ? AND blood_group = ?)
       ORDER BY call_sort_rank ASC, total_calls_received ASC, id ASC
       LIMIT 1`
    )
    .bind(bloodGroup, requester.id, requester.id, bloodGroup)
    .first();

  if (!donor) {
    // Session-exhausted: no eligible donor remains for this requester+group
    // that hasn't already been shown to them. Per spec, this counts as the
    // seeking session ending - if they come back and pick the same blood
    // group again later (even seconds later), it should behave as a brand
    // new request, so donors already shown in the now-finished session
    // become eligible to be shown again. Clearing the exclusions here means
    // the NEXT /api/seek/lock call for this requester+group starts fresh,
    // rather than waiting on the unrelated call-limit rate-window to expire.
    // Neither of these depends on the other's result.
    const [, sources] = await Promise.all([
      env.DB.prepare("DELETE FROM seek_exclusions WHERE requester_id = ? AND blood_group = ?").bind(requester.id, bloodGroup).run(),
      seekSources(env.DB),
    ]);
    return ok({ donor: null, externalSources: sources });
  }

  const lockMinutes = settingInt(settings, "donor_lock_minutes", 15);
  const lockExpiresAt = new Date(Date.now() + lockMinutes * 60000).toISOString().replace("T", " ").slice(0, 19);
  // The lock UPDATE, the KV lock and the exclusion INSERT are three
  // independent writes - none needs another's result, so they run together
  // instead of three round trips back to back.
  await Promise.all([
    env.DB.prepare("UPDATE users SET locked_by_requester_id = ?, lock_expires_at = ? WHERE id = ?").bind(requester.id, lockExpiresAt, donor.id).run(),
    setLock(env.KV, requester.id, donor.id, lockMinutes, bloodGroup),
    env.DB.prepare("INSERT OR IGNORE INTO seek_exclusions (requester_id, donor_id, blood_group, created_at) VALUES (?, ?, ?, ?)").bind(requester.id, donor.id, bloodGroup, nowIso()).run(),
  ]);

  return ok({ donor: donorPublicShape(donor, settings), bloodGroup });
}


// ---------------------------------------------------------------------------
// Prefetch queue (speeds up the 2nd donor onwards)
//
// While a requester is looking at a donor they already hold (locked), the
// client asks /api/seek/prefetch for the NEXT couple of candidates. These are
// NOT locked and do NOT count toward the call limit - they are only a short,
// server-decided list kept in KV (requester + blood group). A candidate only
// becomes "shown" through /api/seek/claim, which atomically locks the donor,
// applies the rate limit and records the exclusion, exactly like /lock does.
// The client never sends ids to exclude and can only claim donors that are in
// its server-side queue, so it can't page through the donor pool.
// ---------------------------------------------------------------------------
const PREFETCH_DEPTH = 2;
const queueKey = (requesterId, bloodGroup) => `seekq:${requesterId}:${bloodGroup}`;

async function readQueue(kv, requesterId, bloodGroup) {
  try {
    const raw = await kv.get(queueKey(requesterId, bloodGroup));
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((n) => Number.isInteger(n)) : [];
  } catch {
    return [];
  }
}

async function writeQueue(kv, requesterId, bloodGroup, ids, ttlMinutes) {
  const key = queueKey(requesterId, bloodGroup);
  if (!ids.length) return kv.delete(key);
  return kv.put(key, JSON.stringify(ids), { expirationTtl: Math.max(60, ttlMinutes * 60) });
}

// Same eligibility rules /lock uses to pick a donor.
export const ELIGIBLE_SQL = `is_donor = 1 AND blood_group = ? AND eligibility_status = 'on' AND deleted = 0
  AND id != ?
  AND (locked_by_requester_id IS NULL OR lock_expires_at <= datetime('now'))
  AND id NOT IN (SELECT donor_id FROM seek_exclusions WHERE requester_id = ? AND blood_group = ?)`;

// Minimal preview only - enough to draw the name/photo/masked number at once.
// Address, note and last-donation date arrive with the claim response.
function donorPreviewShape(d, settings) {
  return {
    id: d.id,
    name: d.name || "নাম প্রদান করেননি",
    username: d.username_display,
    profilePicUrl: d.profile_pic_url,
    bloodGroup: d.blood_group,
    totalDonations: (d.extra_donation_count || 0) + (d.explicit_donation_count || 0),
    mobileMasked: maskMobile(d.mobile, settings),
  };
}

export const DONOR_WITH_COUNT_SQL = "SELECT u.*, (SELECT COUNT(*) FROM donations WHERE user_id = u.id) as explicit_donation_count FROM users u";

export async function handleSeekPrefetch(request, env, ctx) {
  const requester = await getCurrentUser(request, env);
  if (!requester) return ok({ candidates: [] });
  const body = await readJson(request);
  const bloodGroup = body.bloodGroup;
  if (!isValidBloodGroup(bloodGroup)) return ok({ candidates: [] });

  // Only while the requester is actually looking at a donor they hold.
  const lock = await getLock(env.KV, requester.id, bloodGroup);
  if (!lock) return ok({ candidates: [] });

  // Housekeeping skipped for the 1st donor (handleSeekLock) runs here in the
  // background: it doesn't block this response (the frontend already has a
  // donor on screen and is only warming up the next one), but it completes
  // before the NEXT prefetch/claim call, so a donor who just woke from snooze
  // or whose lock just expired becomes selectable again within one donor's
  // worth of browsing, not only on the hourly cron.
  if (ctx && ctx.waitUntil) {
    ctx.waitUntil(wakeSnoozedDonorsAndNotify(env));
    ctx.waitUntil(releaseExpiredLocks(env.DB));
  }

  // Settings (D1) and the current queue (KV) don't depend on each other.
  const [settings, queued] = await Promise.all([getSettings(env.DB), readQueue(env.KV, requester.id, bloodGroup)]);
  const lockMinutes = settingInt(settings, "donor_lock_minutes", 15);

  // 1. Keep queued donors that are still valid (nobody grabbed / switched off).
  let kept = [];
  if (queued.length) {
    const ph = queued.map(() => "?").join(",");
    const { results } = await env.DB
      .prepare(`${DONOR_WITH_COUNT_SQL} WHERE ${ELIGIBLE_SQL.replace(/\bid\b/g, "u.id")} AND u.id IN (${ph})`)
      .bind(bloodGroup, requester.id, requester.id, bloodGroup, ...queued)
      .all();
    const byId = new Map(results.map((r) => [r.id, r]));
    kept = queued.map((id) => byId.get(id)).filter(Boolean);
  }

  // 2. Top up to PREFETCH_DEPTH with the next donors in the normal order.
  const need = PREFETCH_DEPTH - kept.length;
  let fresh = [];
  if (need > 0) {
    const exclude = kept.map((d) => d.id);
    const notIn = exclude.length ? ` AND u.id NOT IN (${exclude.map(() => "?").join(",")})` : "";
    const { results } = await env.DB
      .prepare(
        `${DONOR_WITH_COUNT_SQL} WHERE ${ELIGIBLE_SQL.replace(/\bid\b/g, "u.id")}${notIn}
         ORDER BY u.call_sort_rank ASC, u.total_calls_received ASC, u.id ASC LIMIT ?`
      )
      .bind(bloodGroup, requester.id, requester.id, bloodGroup, ...exclude, need)
      .all();
    fresh = results;
  }

  const all = [...kept, ...fresh];
  await writeQueue(env.KV, requester.id, bloodGroup, all.map((d) => d.id), lockMinutes);
  return ok({ candidates: all.map((d) => donorPreviewShape(d, settings)) });
}

export async function handleSeekClaim(request, env, ctx) {
  const [requester, body] = await Promise.all([getCurrentUser(request, env), readJson(request)]);
  if (!requester) return err("রক্তদাতা খুঁজতে লগইন প্রয়োজন", 401);
  const bloodGroup = body.bloodGroup;
  const donorId = parseInt(body.donorId, 10);
  if (!isValidBloodGroup(bloodGroup) || !donorId) return err("সঠিক তথ্য দিন");

  // Same background housekeeping as prefetch (see comment there) - fired
  // here too since claim can, in principle, be called without a prefetch
  // immediately before it.
  if (ctx && ctx.waitUntil) {
    ctx.waitUntil(wakeSnoozedDonorsAndNotify(env));
    ctx.waitUntil(releaseExpiredLocks(env.DB));
  }

  // These three don't depend on each other: the existing-lock check (KV),
  // settings (D1) and the prefetch queue (KV) are read together instead of
  // one after another. The rare cost is fetching settings/queue in the
  // (uncommon) case the existing-lock check ends up short-circuiting anyway.
  const [existingLock, settings, queued] = await Promise.all([
    getLock(env.KV, requester.id, bloodGroup),
    getSettings(env.DB),
    readQueue(env.KV, requester.id, bloodGroup),
  ]);
  // Already holding a donor for this group (e.g. a refresh/duplicate tap)?
  // Let the normal /lock path re-serve it instead of claiming a second one.
  if (existingLock) return err("এই গ্রুপে আপনার একটি ডোনার আগে থেকেই আছে", 409, { code: "has_lock" });

  const lockMinutes = settingInt(settings, "donor_lock_minutes", 15);

  // Only donors the server itself queued for this requester can be claimed.
  if (!queued.includes(donorId)) return err("ডোনার পাওয়া যায়নি", 409, { code: "not_in_queue" });
  const remaining = queued.filter((id) => id !== donorId);

  // Atomic claim: succeeds only if the donor is still eligible and free.
  const lockExpiresAt = new Date(Date.now() + lockMinutes * 60000).toISOString().replace("T", " ").slice(0, 19);
  const claim = await env.DB
    .prepare(
      `UPDATE users SET locked_by_requester_id = ?, lock_expires_at = ?
       WHERE ${ELIGIBLE_SQL}
         AND id = ?`
    )
    .bind(requester.id, lockExpiresAt, bloodGroup, requester.id, requester.id, bloodGroup, donorId)
    .run();
  if (!claim.meta || claim.meta.changes !== 1) {
    await writeQueue(env.KV, requester.id, bloodGroup, remaining, lockMinutes);
    return err("ডোনারটি আর পাওয়া যাচ্ছে না", 409, { code: "unavailable" });
  }

  // Rate limit counts here (when a donor is actually shown), not on prefetch.
  const limitMinutes = settingInt(settings, "call_limit_minutes", 15);
  const limitCount = settingInt(settings, "call_limit_count", 20);
  const rate = await checkAndBumpRateLimit(env, requester.id, limitCount, limitMinutes);
  if (!rate.allowed) {
    await env.DB.prepare("UPDATE users SET locked_by_requester_id = NULL, lock_expires_at = NULL WHERE id = ? AND locked_by_requester_id = ?").bind(donorId, requester.id).run();
    return err(
      `আপনার লিমিট শেষ হয়েছে। আপনি ${limitMinutes} মিনিট এর মধ্যে সর্বোচ্চ ${limitCount} জন ডোনারের সাথে যোগাযোগ করতে পারবেন। অনুগ্রহ করে অপেক্ষা করুন।`,
      429,
      { retryAfterSeconds: rate.retryAfterSeconds }
    );
  }

  // The final donor SELECT doesn't need any of these three writes to have
  // finished first (it only needs donorId, already known), so it runs
  // alongside them instead of waiting for all three to land first.
  const [donor] = await Promise.all([
    env.DB.prepare(`${DONOR_WITH_COUNT_SQL} WHERE u.id = ?`).bind(donorId).first(),
    setLock(env.KV, requester.id, donorId, lockMinutes, bloodGroup),
    env.DB
      .prepare("INSERT OR IGNORE INTO seek_exclusions (requester_id, donor_id, blood_group, created_at) VALUES (?, ?, ?, ?)")
      .bind(requester.id, donorId, bloodGroup, nowIso())
      .run(),
    writeQueue(env.KV, requester.id, bloodGroup, remaining, lockMinutes),
  ]);
  return ok({ donor: donorPublicShape(donor, settings), bloodGroup });
}

// A call can flip a donor's eligibility a person might want to correct
// (e.g. tapped "রক্ত দিতে পারবে না" by mistake). This lets the requester
// resubmit a different status for the SAME call attempt instead of it
// being permanent the moment one status is picked.
//
// Two ways in:
//  - donorId (the normal /seek flow) - resolves against whichever call row
//    is tied to a currently-LIVE lock, as before.
//  - callId (the site-wide /calls history page's "আপডেট করুন" button on an
//    old pending entry) - directly targets that exact row, ownership-
//    checked, with no lock requirement at all, since by the time someone
//    is updating history from that page the seek session is long over.
const VALID_CALL_STATUSES = new Set(["no_answer", "not_picked_up", "cannot_donate", "can_donate", "not_called", "skipped"]);

export async function handleSeekCallStatus(request, env) {
  const requester = await getCurrentUser(request, env);
  if (!requester) return err("লগইন প্রয়োজন", 401);
  const body = await readJson(request);
  const { donorId, callId, status } = body;
  if (!VALID_CALL_STATUSES.has(status)) return err("অবৈধ ষ্ট্যাটাস");
  // The "কাষ্টম ব্যখ্যা" free-text reason (not_called only) is
  // capped at 100 chars, matching the frontend input's maxlength - trimmed
  // and hard-capped server-side too so a direct API call can't bypass the
  // UI limit. Fixed reason keys (note_reason, blood_not_needed, other,
  // not_yet_eligible, etc) pass through untouched since they're well
  // under 100 chars anyway.
  const cannotReason = typeof body.cannotReason === "string" ? body.cannotReason.trim().slice(0, 100) : body.cannotReason;

  if (callId) {
    const row = await env.DB.prepare("SELECT id, donor_id, blood_group, status, cannot_reason, created_at, updated_at FROM calls WHERE id = ? AND requester_id = ?").bind(callId, requester.id).first();
    if (!row) return err("এন্ট্রি পাওয়া যায়নি অথবা আপনার নয়", 404);
    // A status given by callId (the seek list view, or a late update from the
    // /calls history page) can still land while this requester's KV lock for
    // that donor is alive. It must be released here too, otherwise the KV lock
    // lingers until it expires on its own and wrongly blocks the requester's
    // next call with "already holding a donor". An expired or different lock
    // is left alone (heldLock stays null).
    const kvLock = await getLock(env.KV, requester.id, row.blood_group);
    const heldLock = kvLock && kvLock.donorId === row.donor_id ? kvLock : null;
    return applyCallStatus(env, requester, row.donor_id, row.id, row, status, cannotReason, heldLock, false);
  }

  const donor = await env.DB.prepare("SELECT * FROM users WHERE id = ? AND deleted = 0").bind(donorId).first();
  if (!donor) return err("ডোনার পাওয়া যায়নি");

  // Whether this is "the same call attempt" (update in place, allows the
  // "ভুল হয়েছে?" correction) vs "a new call attempt on a returning session"
  // (insert a fresh row, so the same donor can accumulate multiple distinct
  // call statuses over time) hinges on whether requester+donor currently
  // have a LIVE lock - not merely whether any calls row exists between them
  // at all. A requester who completed a session (saw "no more donors",
  // clicked আবার শুরু করুন, etc) and later calls the SAME donor again via a
  // brand new session has no active lock at that point, so this correctly
  // creates a new call record instead of overwriting the earlier one.
  const lock = await findLockForDonor(env.KV, requester.id, donor.id, BLOOD_GROUPS);
  const existingCall = lock
    ? await env.DB
        .prepare("SELECT id, status, cannot_reason, created_at, updated_at FROM calls WHERE requester_id = ? AND donor_id = ? ORDER BY created_at DESC LIMIT 1")
        .bind(requester.id, donor.id)
        .first()
    : null;

  if (existingCall) {
    return applyCallStatus(env, requester, donor.id, existingCall.id, existingCall, status, cannotReason, lock, false);
  }

  // A status may only be given for a donor this requester was really
  // matched with: either they hold a live lock on the donor (checked above),
  // or the number was revealed to them recently and the call is still
  // 'pending' (the lock ran out before they picked a status). Anyone else
  // could otherwise pause any donor just by sending their id.
  if (!lock) {
    const settings = await getSettings(env.DB);
    const pendingHours = Math.max(1, settingInt(settings, "pending_block_hours", 24));
    const pendingCall = await env.DB
      .prepare("SELECT id, status, cannot_reason, created_at, updated_at FROM calls WHERE requester_id = ? AND donor_id = ? AND status = 'pending' AND created_at >= datetime('now', ?) ORDER BY created_at DESC LIMIT 1")
      .bind(requester.id, donor.id, `-${pendingHours} hours`)
      .first();
    if (!pendingCall) return err("এই ডোনারের জন্য ষ্ট্যাটাস দেওয়া যাবে না", 403);
    return applyCallStatus(env, requester, donor.id, pendingCall.id, pendingCall, status, cannotReason, null, false);
  }

  // Live lock but no call row yet (e.g. skipped before revealing the number,
  // or a new session's call to a donor already called in an earlier,
  // now-finished session) - this is a fresh row.
  const ins = await env.DB
    .prepare("INSERT INTO calls (requester_id, donor_id, blood_group, status, cannot_reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(requester.id, donor.id, donor.blood_group, status, cannotReason || null, nowIso(), nowIso())
    .run();
  // "skipped" means the requester explicitly chose NOT to call this donor -
  // counting it toward "calls made/received" would misrepresent both
  // sides' stats (a donor's "total calls received" should mean calls, not
  // skips), so these counters only move for every other status.
  if (status !== "skipped") {
    await env.DB.prepare("UPDATE users SET total_calls_made = total_calls_made + 1 WHERE id = ?").bind(requester.id).run();
    await env.DB.prepare("UPDATE users SET total_calls_received = total_calls_received + 1 WHERE id = ?").bind(donor.id).run();
  }
  return applyCallStatus(env, requester, donor.id, ins.meta.last_row_id, null, status, cannotReason, lock, true);
}

// Shared tail end: applies the eligibility side effects, sends the
// notification SMS, releases any lock, and logs the activity entry.
// skipRowWrite true means the caller already inserted the row itself (the
// brand-new-call path above) so this only needs to act on side effects,
// never write status again here; otherwise this UPDATEs the given row.
// Statuses that pause the donor.
const PAUSING_STATUSES = new Set(["cannot_donate", "can_donate"]);

// "YYYY-MM-DD HH:MM:SS" (UTC, as stored) -> Date.
function parseDbTime(s) {
  return s ? new Date(String(s).replace(" ", "T") + "Z") : null;
}

// prev = the call row as it was before this status ({ status, cannot_reason,
// created_at, updated_at }), or null for a brand-new row.
//
// Rules:
//  - Submitting the same status again changes nothing.
//  - A status only affects the donor (pause, SMS, Telegram, notification)
//    within pending_block_hours (default 24) of the call. Later it is only
//    saved in the requester's history, so an old call can't be used to pause
//    a donor again months later.
//  - The donor's SMS/Telegram goes out once per call, never on a correction.
//  - A correction from a pausing status ("can / can't donate") to a
//    non-pausing one turns the donor back ON, but only if their current
//    pause is the one this call set.
async function applyCallStatus(env, requester, donorId, callRowId, prev, status, cannotReason, lock, skipRowWrite) {
  const donor = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(donorId).first();
  const settings = await getSettings(env.DB);
  const waitMonths = settingInt(settings, "eligibility_wait_months", 3);
  const prevStatus = prev ? prev.status : null;
  const isCorrection = !!prevStatus && prevStatus !== "pending";

  // Release the lock (conditional on holding it: a late status update must
  // not wipe a lock another requester has since taken on the same donor).
  const releaseLocks = () => Promise.all([
    env.DB.prepare("UPDATE users SET locked_by_requester_id = NULL, lock_expires_at = NULL WHERE id = ? AND locked_by_requester_id = ?").bind(donor.id, requester.id).run(),
    lock ? clearLock(env.KV, requester.id, lock.bloodGroup) : Promise.resolve(),
  ]);

  if (isCorrection && prevStatus === status && (prev.cannot_reason || null) === (cannotReason || null)) {
    await releaseLocks();
    return ok({ recorded: true, callId: callRowId, unchanged: true });
  }

  if (!skipRowWrite) {
    await env.DB
      .prepare("UPDATE calls SET status = ?, cannot_reason = ?, updated_at = ? WHERE id = ?")
      .bind(status, cannotReason || null, nowIso(), callRowId)
      .run();
  }

  const windowHours = Math.max(1, settingInt(settings, "pending_block_hours", 24));
  const calledAt = prev ? parseDbTime(prev.created_at) : null;
  const withinWindow = !calledAt || Date.now() - calledAt.getTime() <= windowHours * 3600 * 1000;
  if (!withinWindow) {
    await Promise.all([
      releaseLocks(),
      logActivity(env.DB, {
        actorUser: requester,
        category: "call",
        actionText: `{{u:${requester.id}}} -> {{u:${donor.id}}} কলের ষ্ট্যাটাস দেরিতে দিয়েছেন: ${statusLabel(status, cannotReason)} (শুধু হিস্টোরিতে সংরক্ষিত, ডোনারের উপর প্রভাব নেই)`,
      }),
    ]);
    return ok({ recorded: true, callId: callRowId, historyOnly: true });
  }

  const noteForDonor = `আপনাকে ${maskMobile(requester.mobile, settings)} কল করেছিলো। ষ্ট্যাটাস: ${statusLabel(status, cannotReason)}`;
  let eligibilityChanged = false;

  // Undo this call's own pause when it is corrected to a non-pausing status.
  if (isCorrection && PAUSING_STATUSES.has(prevStatus) && !PAUSING_STATUSES.has(status) && donor.eligibility_status === "snoozed") {
    const setAt = parseDbTime(prev.updated_at);
    const until = parseDbTime(donor.eligibility_snooze_until);
    if (setAt && until) {
      const expected = new Date(setAt.getTime());
      expected.setMonth(expected.getMonth() + Math.max(1, waitMonths || 3));
      if (Math.abs(until.getTime() - expected.getTime()) <= 10 * 60 * 1000) {
        await env.DB
          .prepare("UPDATE users SET eligibility_status = 'on', eligibility_snooze_until = NULL, eligibility_snooze_reason = NULL, pending_donation_prompt = 0, last_eligibility_change_note = ? WHERE id = ?")
          .bind(noteForDonor, donor.id)
          .run();
        if (prevStatus === "can_donate") {
          await env.DB.prepare("UPDATE users SET donors_managed_count = MAX(0, donors_managed_count - 1) WHERE id = ?").bind(requester.id).run();
        }
      }
    }
  }

  if (status === "no_answer" || status === "not_picked_up") {
    // Push to bottom of the eligible list instead of disturbing them again soon.
    await env.DB.prepare("UPDATE users SET call_sort_rank = ?, last_eligibility_change_note = ? WHERE id = ?").bind(Date.now(), noteForDonor, donor.id).run();
  } else if (status === "cannot_donate") {
    // All call-triggered eligibility changes are a TEMPORARY pause only,
    // capped at the admin's eligibility wait timeline - never permanently off.
    const until = new Date();
    until.setMonth(until.getMonth() + Math.max(1, waitMonths || 3));
    const untilIso = until.toISOString().replace("T", " ").slice(0, 19);
    const reasonLabel = CANNOT_REASON_LABELS[cannotReason] || cannotReason || "";
    await env.DB
      .prepare("UPDATE users SET eligibility_status = 'snoozed', eligibility_snooze_until = ?, eligibility_snooze_reason = ?, last_eligibility_change_note = ? WHERE id = ?")
      .bind(untilIso, reasonLabel, noteForDonor, donor.id)
      .run();
    eligibilityChanged = true;
  } else if (status === "can_donate") {
    if (!isCorrection) {
      await env.DB.prepare("UPDATE users SET donors_managed_count = donors_managed_count + 1 WHERE id = ?").bind(requester.id).run();
    }
    // Donor said yes: pause eligibility (capped at the wait timeline) and
    // flag a pending-donation prompt so /quick can surface the shortcut
    // and, if unanswered after 48h, trigger a reminder SMS.
    const until = new Date();
    until.setMonth(until.getMonth() + Math.max(1, waitMonths || 3));
    await env.DB
      .prepare(
        "UPDATE users SET eligibility_status = 'snoozed', eligibility_snooze_until = ?, last_eligibility_change_note = ?, pending_donation_prompt = 1, pending_donation_prompt_at = ?, donation_reminder_sent = 0 WHERE id = ?"
      )
      .bind(until.toISOString().replace("T", " ").slice(0, 19), noteForDonor, nowIso(), donor.id)
      .run();
    eligibilityChanged = true;
  }

  // These operations don't depend on each other's results, so they run
  // concurrently instead of one-after-another - this was the main source of
  // the noticeable delay between tapping a status button and seeing the
  // "ষ্ট্যাটাস সংরক্ষণ করা হয়েছে" confirmation, since each round-trip to
  // D1/KV/the SMS provider was previously awaited in sequence.
  await Promise.all([
    // The donor's eligibility was already updated above, so {state}/{toggle}
    // in this SMS reflect the new (paused) availability.
    // The same news on Telegram (own switch, own text), for a connected donor.
    // Only for the first status of a call, never for a correction.
    eligibilityChanged && !isCorrection
      ? sendTelegramToUser(env, settings, { ...donor, eligibility_status: "snoozed" }, "call_status", { status: statusLabel(status, cannotReason) })
      : Promise.resolve(),
    eligibilityChanged && !isCorrection && settings.sms_enabled_eligibility_change_by_call !== "0"
      ? renderSmsTemplate(env.DB, settings, "sms_eligibility_change_by_call", donor.mobile, { status: statusLabel(status, cannotReason) }).then((msg) =>
          sendNotificationSms(env.DB, settings, donor.mobile, msg, "eligibility_change_by_call")
        )
      : Promise.resolve(),
    // Release the lock only for terminal outcomes; no_answer/not_picked_up frees it too (requester should move on).
    // Conditional on holding the lock: a late status update (e.g. from call
    // history, after this requester's own lock expired) must not wipe a lock
    // another requester has since taken on the same donor.
    releaseLocks(),
    ["no_answer", "not_picked_up", "cannot_donate", "can_donate"].includes(status) ? addNotification(env.DB, donor.id, "call_outcome", noteForDonor) : Promise.resolve(),
    logActivity(env.DB, {
      actorUser: requester,
      category: "call",
      // {{u:ID}} is replaced by the person's name and masked number (linked) when the log is shown.
      actionText: `{{u:${requester.id}}} ${callActionWords(status, cannotReason).verb} -> {{u:${donor.id}}}। ${callActionWords(status, cannotReason).tail}${isCorrection ? " (সংশোধিত)" : ""}`,
    }),
  ]);

  return ok({ recorded: true, callId: callRowId });
}

// Daily cap on how many donor numbers one account can reveal, across the
// one-by-one flow and the list view together (setting seek_daily_reveal_cap,
// default 40, 0 = no cap). Counted only when a NEW number is revealed.
// Without it one account could collect a large part of the donor list over
// a few days. Returns an error response when the cap is reached, else null.
export async function countNumberReveal(env, settings, requester) {
  const cap = settingInt(settings, "seek_daily_reveal_cap", 40);
  if (cap <= 0) return null;
  const r = await bumpWindowCounter(env, `reveals:${requester.id}`, cap, 24 * 60);
  if (!r.allowed) {
    return err(`আজকের জন্য ডোনারের নাম্বার দেখার সীমা (${cap} জন) শেষ হয়েছে। অনুগ্রহ করে পরে আবার চেষ্টা করুন।`, 429, { code: "daily_reveal_cap", retryAfterSeconds: r.retryAfterSeconds });
  }
  if (r.remaining === 0) {
    await logActivity(env.DB, { actorUser: requester, category: "call", actionText: `২৪ ঘণ্টায় সর্বোচ্চ ${cap} জন ডোনারের নাম্বার দেখার সীমা পূর্ণ হয়েছে` });
  }
  return null;
}

export async function handleSeekDonorNumber(request, env) {
  const requester = await getCurrentUser(request, env);
  if (!requester) return err("লগইন প্রয়োজন", 401);
  const url = new URL(request.url);
  const donorId = parseInt(url.searchParams.get("donorId"), 10);
  const bloodGroup = url.searchParams.get("bloodGroup");
  if (!donorId) return err("সঠিক ডোনার আইডি দিন");

  // Only reveal the real number if this donor is actually currently locked
  // to this requester - prevents scraping numbers by guessing donor ids.
  // Checks the specific blood-group lock the frontend is currently on
  // first (cheap, single KV read); falls back to scanning all groups only
  // if that's missing, so an older client that hasn't sent bloodGroup yet
  // still works during rollout.
  const lock = (bloodGroup && (await getLock(env.KV, requester.id, bloodGroup))) || (await findLockForDonor(env.KV, requester.id, donorId, BLOOD_GROUPS));
  if (!lock || lock.donorId !== donorId) {
    return err("এই ডোনারের সাথে আপনার কোনো সক্রিয় লক নেই", 403);
  }

  const donor = await env.DB.prepare("SELECT mobile, blood_group FROM users WHERE id = ? AND deleted = 0").bind(donorId).first();
  if (!donor) return err("ডোনার পাওয়া যায়নি", 404);

  // Record the call attempt as "pending" the moment the number is actually
  // revealed (i.e. the requester is about to place the call), not only once
  // a status is later chosen. Without this, a requester who calls and then
  // closes the app before picking a status left no trace at all - now that
  // shows up in both parties' call history as "ষ্ট্যাটাস আপডেট করা হয়নি"
  // instead of silently not existing. handleSeekCallStatus updates this
  // same row (treating it like a correction) once a real status comes in.
  const existing = await env.DB
    .prepare("SELECT id FROM calls WHERE requester_id = ? AND donor_id = ? ORDER BY created_at DESC LIMIT 1")
    .bind(requester.id, donorId)
    .first();
  if (!existing) {
    const capped = await countNumberReveal(env, await getSettings(env.DB), requester);
    if (capped) return capped;
    await env.DB
      .prepare("INSERT INTO calls (requester_id, donor_id, blood_group, status, created_at, updated_at) VALUES (?, ?, ?, 'pending', ?, ?)")
      .bind(requester.id, donorId, donor.blood_group, nowIso(), nowIso())
      .run();
    await env.DB.prepare("UPDATE users SET total_calls_made = total_calls_made + 1 WHERE id = ?").bind(requester.id).run();
    await env.DB.prepare("UPDATE users SET total_calls_received = total_calls_received + 1 WHERE id = ?").bind(donorId).run();
    await addCallAlert(env, await getSettings(env.DB), requester, donorId);
  }

  return ok({ mobile: donor.mobile });
}

// Lets the /seek page restore exactly where a logged-in requester left off
// on refresh: if they have an active donor lock FOR THE GIVEN BLOOD GROUP,
// return that donor (identical shape to /api/seek/lock). Requires
// bloodGroup now since locks are scoped per group - without knowing which
// group the frontend is currently showing, there could be several
// simultaneously-active locks (one per group) and no way to pick the
// right one.
export async function handleSeekState(request, env) {
  const requester = await getCurrentUser(request, env);
  if (!requester) return ok({ active: false });
  const url = new URL(request.url);
  const bloodGroup = url.searchParams.get("bloodGroup");
  if (!isValidBloodGroup(bloodGroup)) return ok({ active: false });
  await releaseExpiredLocks(env.DB);
  const lock = await getLock(env.KV, requester.id, bloodGroup);
  if (!lock) return ok({ active: false });
  const settings = await getSettings(env.DB);
  const donor = await env.DB
    .prepare("SELECT u.*, (SELECT COUNT(*) FROM donations WHERE user_id = u.id) as explicit_donation_count FROM users u WHERE id = ? AND deleted = 0")
    .bind(lock.donorId)
    .first();
  if (!donor) return ok({ active: false });
  return ok({ active: true, ...(await donorShapeForRequester(env.DB, requester.id, donor, settings)), bloodGroup, lockExpiresAt: lock.expiresAt || null });
}

export async function handleExternalSources(request, env) {
  return ok({ sources: await seekSources(env.DB) });
}
