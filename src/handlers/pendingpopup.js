import { ok, err, readJson, maskMobile, DELETED_USER_LABEL } from "../lib/util.js";
import { getCurrentUser } from "../lib/authctx.js";
import { getSettings } from "../lib/settings.js";

// "You have calls without a status" pop-up. The pending calls themselves are
// always read from D1; only the dismiss state lives in KV (per user, so it
// follows the user across devices):
//   { closes, hideUntil, sig }
// sig = the ids of the pending calls when the pop-up was last closed. Any
// change in that set (a call updated, or a new pending call) means the user
// acted, so the close counter starts again. That reset needs no KV write.
const HIDE_MS = 24 * 3600 * 1000;
const MAX_CLOSES = 5;
const MAX_ROWS = 20;
const KEY = (uid) => `ppop:${uid}`;

async function pendingRows(env, userId, settings) {
  const { results } = await env.DB
    .prepare(
      `SELECT c.id, c.donor_id, c.blood_group, c.created_at, u.name, u.username_display, u.mobile, u.deleted
       FROM calls c JOIN users u ON u.id = c.donor_id
       WHERE c.requester_id = ? AND c.status = 'pending'
       ORDER BY c.created_at DESC LIMIT ${MAX_ROWS}`
    )
    .bind(userId)
    .all();
  return results.map((r) => {
    let label = DELETED_USER_LABEL;
    let mobile = null;
    if (!r.deleted) {
      mobile = maskMobile(r.mobile, settings);
      label = r.name || r.username_display || mobile;
    }
    return { id: r.id, donorId: r.donor_id, bloodGroup: r.blood_group, createdAt: r.created_at, name: label, mobile };
  });
}

const sigOf = (calls) => calls.map((c) => c.id).sort((a, b) => a - b).join(",");

async function readState(env, userId) {
  try {
    const raw = await env.KV.get(KEY(userId));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

// GET /api/calls/pending-popup -> { show, calls }
export async function handlePendingPopup(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  const calls = await pendingRows(env, user.id, await getSettings(env.DB));
  if (!calls.length) return ok({ show: false, calls: [] });
  const state = await readState(env, user.id);
  let show = true;
  if (state && state.sig === sigOf(calls)) {
    if (state.closes >= MAX_CLOSES) show = false;
    else if (state.hideUntil && Date.now() < state.hideUntil) show = false;
  }
  return ok({ show, calls });
}

// POST /api/calls/pending-popup/close  (X button or "পরে করব")
export async function handlePendingPopupClose(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return err("লগইন প্রয়োজন", 401);
  await readJson(request).catch(() => ({}));
  const calls = await pendingRows(env, user.id, await getSettings(env.DB));
  if (!calls.length) return ok({ closed: true });
  const sig = sigOf(calls);
  const state = await readState(env, user.id);
  const closes = (state && state.sig === sig ? state.closes || 0 : 0) + 1;
  await env.KV.put(KEY(user.id), JSON.stringify({ closes, hideUntil: Date.now() + HIDE_MS, sig }), { expirationTtl: 90 * 86400 });
  return ok({ closed: true, closes });
}
