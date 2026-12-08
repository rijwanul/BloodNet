import { seekSources } from "../lib/resources.js";
import { statusLabel } from "../lib/callLabels.js";
// Seek LIST view (তালিকা ভিউ): shows up to maxPages x 10 eligible donors of a
// blood group at once (cards on mobile, a table on desktop) so a patient can
// scan area/last-donation/note and pick a donor, instead of being shown one
// donor at a time. See public/js/views-seeklist.js for the UI.
//
// Design rules (agreed for this feature):
//  - VIEWING and REVEALING are separate. The list never contains a number and
//    never locks anyone. A donor is only locked, and a number only revealed,
//    when the patient taps "কল করুন" on that one row (handleSeekListClaim).
//  - Claim is only possible for donors in the requester's own server-side
//    snapshot (a KV list of at most maxPages x 10 donor ids), so the endpoint
//    cannot be used to page through the whole donor pool.
//  - One unfinished call at a time: a claim is refused while the requester
//    still has a recent 'pending' call (max_pending_calls, default 1). The
//    pending-row insert below is a single atomic statement, so two taps at
//    the same moment cannot both get through.
//  - The list view has its OWN limits and counters (page views, reveals per
//    window, reveals per day) kept in KV under separate keys, so it never
//    drains - or is drained by - the one-by-one flow's `ratelimit:` counter.
//  - Locked donors are simply left out of the list (never shown greyed out):
//    that would reveal which donors are being called right now.
import { ok, err, readJson, isValidBloodGroup, nowIso, maskMobile, DELETED_USER_LABEL } from "../lib/util.js";
import { addCallAlert } from "../lib/notifications.js";
import { getSettings, settingInt, settingBool } from "../lib/settings.js";
import { getCurrentUser } from "../lib/authctx.js";
import { getLock, setLock, clearLock } from "../lib/kvstore.js";
import { bumpWindowCounter } from "../lib/limits.js";
import { bumpStat } from "../lib/stats.js";
import {
  wakeSnoozedDonorsAndNotify,
  releaseExpiredLocks,
  pruneOldExclusions,
  donorPublicShape,
  ELIGIBLE_SQL,
  DONOR_WITH_COUNT_SQL,
  countNumberReveal,
} from "./seek.js";

const PAGE_SIZE = 10;
const SNAPSHOT_TTL_SECONDS = 10 * 60;
// Silent re-checks of the visible page (after a failed tap, on tab refocus)
// are cheap and cannot reveal anything new (they only ever return donors from
// the existing snapshot), so they get a generous fixed cap instead of the
// strict page-view limit.
const RECHECK_LIMIT = 40;

const MSG_DISABLED = "তালিকা আকারে দেখার সুবিধা বর্তমানে বন্ধ আছে।";
const MSG_VIEW_LIMIT = "অল্প সময়ে অনেকবার তালিকা দেখা হয়েছে। অনুগ্রহ করে কিছুক্ষণ অপেক্ষা করুন।";
const MSG_UNAVAILABLE = "এই ডোনার বর্তমানে এভেইলেবল নেই। সম্ভবত লিষ্ট লোড হওয়ার পর ওনার সাথে অন্য কেউ যোগাযোগ করেছেন।";
const MSG_NOT_IN_LIST = "এই ডোনার আপনার তালিকায় নেই। অনুগ্রহ করে তালিকা রিফ্রেশ করুন।";
const MSG_PENDING = "আগের কলের ষ্ট্যাটাস আপডেট করুন, তারপর পরের ডোনারকে কল করতে পারবেন।";
const MSG_DAILY = "আজকের জন্য তালিকা থেকে কল করার সীমা শেষ হয়েছে। অনুগ্রহ করে পরে আবার চেষ্টা করুন।";

// ELIGIBLE_SQL (from seek.js) is written for the users table without an
// alias; this copy qualifies the id columns so it can sit in a query that
// aliases users as u (same transform seek.js's prefetch uses).
const ELIGIBLE_U = ELIGIBLE_SQL.replace(/\bid\b/g, "u.id");

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const inPlaceholders = (arr) => arr.map(() => "?").join(",");

function listEnabled(settings) {
  return settingBool(settings, "seek_list_enabled", true);
}

function track(ctx, db, key) {
  const p = bumpStat(db, key);
  if (ctx && ctx.waitUntil) ctx.waitUntil(p);
  return p;
}

// ---------------------------------------------------------------- snapshot
const snapKey = (requesterId, bloodGroup) => `seeklist:${requesterId}:${bloodGroup}`;

async function readSnapshotIds(kv, requesterId, bloodGroup, maxIds) {
  try {
    const raw = await kv.get(snapKey(requesterId, bloodGroup));
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || !Array.isArray(obj.ids)) return null;
    // Sliced to the CURRENT maxIds so lowering list_max_pages takes effect
    // immediately even for a snapshot built under the old, higher value.
    return obj.ids.filter((n) => Number.isInteger(n)).slice(0, maxIds);
  } catch {
    return null;
  }
}

async function writeSnapshot(kv, requesterId, bloodGroup, ids) {
  await kv.put(snapKey(requesterId, bloodGroup), JSON.stringify({ ids, builtAt: Date.now() }), { expirationTtl: SNAPSHOT_TTL_SECONDS });
}

// Small deterministic hash so each requester gets a different (but stable)
// order of the same donors inside a group of PAGE_SIZE.
function mix(a, b) {
  let x = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35);
  x ^= x >>> 15;
  x = Math.imul(x, 0x2c1b3c6d);
  x ^= x >>> 12;
  return x >>> 0;
}

// The fairness order (call_sort_rank, total_calls_received, id) is kept
// between groups of PAGE_SIZE - page 1 still holds the 10 donors who should
// be served first - but inside each group the order is varied per requester,
// so several patients opening the list at the same time do not all see the
// same donor at the top and race for him.
function varyOrderPerRequester(ids, requesterId) {
  const out = [];
  for (let i = 0; i < ids.length; i += PAGE_SIZE) {
    const band = ids.slice(i, i + PAGE_SIZE);
    band.sort((a, b) => mix(requesterId, a) - mix(requesterId, b));
    out.push(...band);
  }
  return out;
}

async function buildSnapshot(env, requester, bloodGroup, settings, maxIds) {
  await pruneOldExclusions(env.DB, requester.id, settingInt(settings, "call_limit_minutes", 15));
  const { results } = await env.DB
    .prepare(
      `SELECT u.id FROM users u WHERE ${ELIGIBLE_U}
       ORDER BY u.call_sort_rank ASC, u.total_calls_received ASC, u.id ASC LIMIT ?`
    )
    .bind(bloodGroup, requester.id, requester.id, bloodGroup, maxIds)
    .all();
  return varyOrderPerRequester(results.map((r) => r.id), requester.id);
}

// ids from the snapshot that are STILL eligible, free and not yet shown to
// this requester, in snapshot order.
async function availableIdsOf(env, requester, bloodGroup, ids) {
  if (!ids.length) return [];
  const { results } = await env.DB
    .prepare(`SELECT u.id FROM users u WHERE ${ELIGIBLE_U} AND u.id IN (${inPlaceholders(ids)})`)
    .bind(bloodGroup, requester.id, requester.id, bloodGroup, ...ids)
    .all();
  const ok_ = new Set(results.map((r) => r.id));
  return ids.filter((id) => ok_.has(id));
}

async function rowsFor(env, ids, settings) {
  if (!ids.length) return [];
  const { results } = await env.DB.prepare(`${DONOR_WITH_COUNT_SQL} WHERE u.id IN (${inPlaceholders(ids)})`).bind(...ids).all();
  const byId = new Map(results.map((r) => [r.id, r]));
  const lastCalls = await lastCallsFor(env.DB, ids);
  return ids.map((id) => byId.get(id)).filter(Boolean).map((d) => {
    const shaped = donorPublicShape(d, settings);
    shaped.lastCall = lastCalls.get(d.id) || null;
    return shaped;
  });
}

// Latest call that got a real outcome (pending / skipped / not_called are
// left out) per donor, one query for the whole page.
async function lastCallsFor(db, ids) {
  const out = new Map();
  if (!ids.length) return out;
  const { results } = await db
    .prepare(
      `SELECT c.donor_id, c.status, c.created_at
       FROM calls c
       WHERE c.id IN (
         SELECT (SELECT c2.id FROM calls c2
                 WHERE c2.donor_id = u.id AND c2.status IN ('no_answer','not_picked_up','cannot_donate','can_donate')
                 ORDER BY c2.created_at DESC, c2.id DESC LIMIT 1)
         FROM users u WHERE u.id IN (${inPlaceholders(ids)})
       )`
    )
    .bind(...ids)
    .all();
  for (const r of results) out.set(r.donor_id, { text: statusLabel(r.status), at: r.created_at });
  return out;
}

// -------------------------------------------------------- pending calls
// Recent 'pending' calls (number revealed, no status given yet) of this
// requester. Only calls newer than pending_block_hours count: older ones are
// left to the /calls history page, otherwise accounts with an old backlog of
// never-updated calls would be blocked from the very first tap.
async function pendingCallsFor(db, requesterId, settings) {
  const hours = settingInt(settings, "pending_block_hours", 24);
  const { results } = await db
    .prepare(
      `SELECT c.id, c.donor_id, c.blood_group, c.created_at, u.name, u.username_display, u.mobile, u.deleted
       FROM calls c JOIN users u ON u.id = c.donor_id
       WHERE c.requester_id = ? AND c.status = 'pending' AND c.created_at >= datetime('now', ?)
       ORDER BY c.created_at DESC LIMIT 10`
    )
    .bind(requesterId, `-${hours} hours`)
    .all();
  return results.map((r) => {
    if (r.deleted) return { id: r.id, donorId: r.donor_id, bloodGroup: r.blood_group, createdAt: r.created_at, label: DELETED_USER_LABEL };
    const masked = maskMobile(r.mobile, settings);
    const who = r.name || r.username_display;
    return { id: r.id, donorId: r.donor_id, bloodGroup: r.blood_group, createdAt: r.created_at, label: who ? `${who} (${masked})` : masked };
  });
}

async function externalSources(db) {
  return seekSources(db);
}

// ------------------------------------------------------------------ LIST
// POST /api/seek/list { bloodGroup, page }
//   -> { mode: "page", donors, page, totalPages, total, pending, ... }
// POST /api/seek/list { bloodGroup, page, have: [ids on screen] }
//   -> { mode: "recheck", keep, backfill, totalPages, pending, ... }
//   Silent re-check of what is already on screen: which of those donors are
//   still available, plus replacements to append at the BOTTOM (nothing the
//   patient is looking at moves).
export async function handleSeekList(request, env, ctx) {
  const [requester, body] = await Promise.all([getCurrentUser(request, env), readJson(request)]);
  if (!requester) return err("রক্তদাতা খুঁজতে লগইন প্রয়োজন", 401);
  const bloodGroup = body.bloodGroup;
  if (!isValidBloodGroup(bloodGroup)) return err("সঠিক রক্তের গ্রুপ দিন");

  const settings = await getSettings(env.DB);
  if (!listEnabled(settings)) return err(MSG_DISABLED, 403, { code: "list_disabled" });

  const maxPages = clamp(settingInt(settings, "list_max_pages", 3), 1, 10);
  const maxIds = maxPages * PAGE_SIZE;
  const windowMinutes = settingInt(settings, "call_limit_minutes", 15);
  const viewLimit = settingInt(settings, "list_view_limit_count", 12);
  const maxPending = clamp(settingInt(settings, "max_pending_calls", 1), 1, 5);
  const have = Array.isArray(body.have)
    ? body.have.map((n) => parseInt(n, 10)).filter((n) => Number.isInteger(n)).slice(0, PAGE_SIZE)
    : [];
  let page = clamp(parseInt(body.page, 10) || 1, 1, maxPages);

  // Same background housekeeping the one-by-one flow does after its first
  // donor: wake snoozed donors, release expired locks.
  if (ctx && ctx.waitUntil) {
    ctx.waitUntil(wakeSnoozedDonorsAndNotify(env));
    ctx.waitUntil(releaseExpiredLocks(env.DB));
  }

  let ids = await readSnapshotIds(env.KV, requester.id, bloodGroup, maxIds);
  const isRecheck = have.length > 0 && !!ids;

  // Limits: a real page load is strictly limited; a silent re-check of an
  // existing snapshot only has a generous cap (see RECHECK_LIMIT).
  if (isRecheck) {
    const r = await bumpWindowCounter(env, `listrecheck:${requester.id}`, RECHECK_LIMIT, windowMinutes);
    if (!r.allowed) return err(MSG_VIEW_LIMIT, 429, { retryAfterSeconds: r.retryAfterSeconds });
  } else {
    const r = await bumpWindowCounter(env, `listview:${requester.id}`, viewLimit, windowMinutes);
    if (!r.allowed) return err(MSG_VIEW_LIMIT, 429, { retryAfterSeconds: r.retryAfterSeconds });
    track(ctx, env.DB, "list_view");
  }

  if (!ids) {
    ids = await buildSnapshot(env, requester, bloodGroup, settings, maxIds);
    if (ids.length) await writeSnapshot(env.KV, requester.id, bloodGroup, ids);
  }

  const [available, pending] = await Promise.all([availableIdsOf(env, requester, bloodGroup, ids), pendingCallsFor(env.DB, requester.id, settings)]);
  const total = available.length;
  const totalPages = Math.max(1, Math.min(maxPages, Math.ceil(total / PAGE_SIZE)));
  const common = { total, totalPages, pending, maxPending, bloodGroup };

  // Nothing left in this snapshot: drop it so the next load rebuilds from the
  // current pool (the 31st+ donors only become visible this way, and only at
  // the cost of a counted page view).
  if (!total) {
    if (ids.length) await env.KV.delete(snapKey(requester.id, bloodGroup));
    return ok({ mode: "page", donors: [], page: 1, ...common, externalSources: await externalSources(env.DB) });
  }

  if (isRecheck) {
    const availSet = new Set(available);
    const keep = have.filter((id) => availSet.has(id));
    const need = have.length - keep.length;
    let backfillIds = [];
    if (need > 0) {
      const haveSet = new Set(have);
      const startIdx = keep.length ? Math.max(...keep.map((id) => available.indexOf(id))) + 1 : (page - 1) * PAGE_SIZE;
      backfillIds = available.slice(startIdx).filter((id) => !haveSet.has(id)).slice(0, need);
    }
    return ok({ mode: "recheck", keep, backfill: await rowsFor(env, backfillIds, settings), ...common });
  }

  if (page > totalPages) page = totalPages;
  const pageIds = available.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  return ok({ mode: "page", donors: await rowsFor(env, pageIds, settings), page, ...common });
}

// ------------------------------------------------------------------ CLAIM
// POST /api/seek/list-claim { bloodGroup, donorId }
// "Call" on one row = claim + lock + reveal in a single step: the donor is
// locked to this requester, the pending call row is created and the real
// number is returned. Failing statuses use err(..., { code }) so the client
// can react: unavailable | not_in_list | pending_calls | 429.
export async function handleSeekListClaim(request, env, ctx) {
  const [requester, body] = await Promise.all([getCurrentUser(request, env), readJson(request)]);
  if (!requester) return err("রক্তদাতা খুঁজতে লগইন প্রয়োজন", 401);
  const bloodGroup = body.bloodGroup;
  const donorId = parseInt(body.donorId, 10);
  if (!isValidBloodGroup(bloodGroup) || !donorId) return err("সঠিক তথ্য দিন");

  const [settings, existingLock] = await Promise.all([getSettings(env.DB), getLock(env.KV, requester.id, bloodGroup)]);
  if (!listEnabled(settings)) return err(MSG_DISABLED, 403, { code: "list_disabled" });

  const maxPages = clamp(settingInt(settings, "list_max_pages", 3), 1, 10);
  const lockMinutes = settingInt(settings, "donor_lock_minutes", 15);
  const windowMinutes = settingInt(settings, "call_limit_minutes", 15);
  const callLimit = settingInt(settings, "list_call_limit_count", 10);
  const dailyCap = settingInt(settings, "list_daily_call_cap", 30);
  const maxPending = clamp(settingInt(settings, "max_pending_calls", 1), 1, 5);
  const pendingHours = settingInt(settings, "pending_block_hours", 24);

  // 1. One unfinished call at a time.
  const pending = await pendingCallsFor(env.DB, requester.id, settings);
  if (pending.length >= maxPending) {
    track(ctx, env.DB, "list_claim_pending_block");
    return err(MSG_PENDING, 409, { code: "pending_calls", pending });
  }

  // 2. A donor this requester was only SHOWN (one-by-one flow) but never
  // called holds a lock too. Having reached this point there is no recent
  // pending call, so that donor was never revealed: choosing another donor
  // from the list is "moving on" and releases it, instead of dead-ending the
  // patient with "you already hold a donor".
  if (existingLock) {
    await Promise.all([
      env.DB
        .prepare("UPDATE users SET locked_by_requester_id = NULL, lock_expires_at = NULL WHERE id = ? AND locked_by_requester_id = ?")
        .bind(existingLock.donorId, requester.id)
        .run(),
      clearLock(env.KV, requester.id, bloodGroup),
    ]);
  }

  // 3. Only donors from this requester's own snapshot can be claimed.
  const ids = await readSnapshotIds(env.KV, requester.id, bloodGroup, maxPages * PAGE_SIZE);
  if (!ids || !ids.includes(donorId)) return err(MSG_NOT_IN_LIST, 409, { code: "not_in_list" });

  // 4. Atomic lock: succeeds only if the donor is still eligible and free.
  const lockExpiresAt = new Date(Date.now() + lockMinutes * 60000).toISOString().replace("T", " ").slice(0, 19);
  const claim = await env.DB
    .prepare(`UPDATE users SET locked_by_requester_id = ?, lock_expires_at = ? WHERE ${ELIGIBLE_SQL} AND id = ?`)
    .bind(requester.id, lockExpiresAt, bloodGroup, requester.id, requester.id, bloodGroup, donorId)
    .run();
  if (!claim.meta || claim.meta.changes !== 1) {
    track(ctx, env.DB, "list_claim_unavailable");
    track(ctx, env.DB, `list_unavailable:${bloodGroup}`);
    return err(MSG_UNAVAILABLE, 409, { code: "unavailable" });
  }
  const releaseLock = () =>
    env.DB.prepare("UPDATE users SET locked_by_requester_id = NULL, lock_expires_at = NULL WHERE id = ? AND locked_by_requester_id = ?").bind(donorId, requester.id).run();

  // 5. Reveal limits - counted here (a real reveal), not on viewing. A
  // failed (unavailable) claim above never consumes any of this.
  const rate = await bumpWindowCounter(env, `listcalls:${requester.id}`, callLimit, windowMinutes);
  if (!rate.allowed) {
    await releaseLock();
    track(ctx, env.DB, "list_claim_limited");
    return err(
      `আপনার লিমিট শেষ হয়েছে। আপনি ${windowMinutes} মিনিট এর মধ্যে সর্বোচ্চ ${callLimit} জন ডোনারকে তালিকা থেকে কল করতে পারবেন। অনুগ্রহ করে অপেক্ষা করুন।`,
      429,
      { code: "rate_limit", retryAfterSeconds: rate.retryAfterSeconds }
    );
  }
  const daily = await bumpWindowCounter(env, `listdaily:${requester.id}`, dailyCap, 24 * 60);
  if (!daily.allowed) {
    await releaseLock();
    track(ctx, env.DB, "list_claim_limited");
    return err(MSG_DAILY, 429, { code: "daily_cap", retryAfterSeconds: daily.retryAfterSeconds });
  }
  // The shared daily cap on revealed numbers (both flows together).
  const capped = await countNumberReveal(env, settings, requester);
  if (capped) {
    await releaseLock();
    track(ctx, env.DB, "list_claim_limited");
    return capped;
  }

  // 6. The pending call row, created in ONE statement that also re-checks
  // the pending cap, so two simultaneous taps cannot both slip past step 1.
  const donor = await env.DB.prepare(`${DONOR_WITH_COUNT_SQL} WHERE u.id = ?`).bind(donorId).first();
  const nowStr = nowIso();
  const ins = await env.DB
    .prepare(
      `INSERT INTO calls (requester_id, donor_id, blood_group, status, created_at, updated_at)
       SELECT ?, ?, ?, 'pending', ?, ?
       WHERE (SELECT COUNT(*) FROM calls WHERE requester_id = ? AND status = 'pending' AND created_at >= datetime('now', ?)) < ?`
    )
    .bind(requester.id, donorId, donor.blood_group, nowStr, nowStr, requester.id, `-${pendingHours} hours`, maxPending)
    .run();
  if (!ins.meta || ins.meta.changes !== 1) {
    await releaseLock();
    track(ctx, env.DB, "list_claim_pending_block");
    return err(MSG_PENDING, 409, { code: "pending_calls", pending: await pendingCallsFor(env.DB, requester.id, settings) });
  }

  await Promise.all([
    setLock(env.KV, requester.id, donorId, lockMinutes, bloodGroup),
    env.DB
      .prepare("INSERT OR IGNORE INTO seek_exclusions (requester_id, donor_id, blood_group, created_at) VALUES (?, ?, ?, ?)")
      .bind(requester.id, donorId, bloodGroup, nowStr)
      .run(),
    env.DB.prepare("UPDATE users SET total_calls_made = total_calls_made + 1 WHERE id = ?").bind(requester.id).run(),
    env.DB.prepare("UPDATE users SET total_calls_received = total_calls_received + 1 WHERE id = ?").bind(donorId).run(),
    addCallAlert(env, settings, requester, donorId),
  ]);
  track(ctx, env.DB, "list_claim_ok");

  return ok({
    callId: ins.meta.last_row_id,
    createdAt: nowStr,
    mobile: donor.mobile,
    donor: donorPublicShape(donor, settings),
    bloodGroup,
  });
}
