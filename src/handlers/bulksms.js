// Admin "Send bulk SMS": pick people with filters, see how many are selected,
// and send one promotional message to them. Sending goes through
// sendNotificationSmsBatch, i.e. ONE gateway call per chunk of recipients.
//
// Promotional SMS is OPT-OUT: anyone who switched off promotional SMS (or all
// SMS) on their SMS preferences page is never sent to, whatever filters the
// admin picked. The "promotional ON" filter (the default) just keeps them out
// of the list so the selected count is the real number.
import { ok, err, readJson, isValidBloodGroup, maskMobile } from "../lib/util.js";
import { getSettings } from "../lib/settings.js";
import { getCurrentUser } from "../lib/authctx.js";
import { hasPermission, isAnyAdmin } from "../lib/permissions.js";
import { fillTemplate, sendNotificationSmsBatch } from "../lib/sms.js";

export const BULK_CHUNK = 90;          // recipients per request (D1 allows 100 bound parameters per query)
export const MAX_MESSAGE_CHARS = 600;
const MAX_IDS = 20000;
const PAGE = 50;

async function requireBulkPerm(request, env) {
  const user = await getCurrentUser(request, env);
  if (!user) return { resp: err("লগইন প্রয়োজন", 401) };
  if (!isAnyAdmin(user)) return { resp: err("অ্যাডমিন অ্যাক্সেস প্রয়োজন", 403) };
  if (!hasPermission(user, "send_bulk_sms")) return { resp: err("এই অংশে আপনার অনুমতি নেই", 403) };
  return { user };
}

// SQL for "this person has not switched off promotional SMS (nor all SMS)".
const PROMO_ON = `COALESCE(json_extract(u.message_prefs, '$.sms_all_off'), 0) = 0 AND COALESCE(json_extract(u.message_prefs, '$.sms.promotional'), 1) != 0`;

// Turns the filter object from the page into a WHERE clause + parameters.
//   promo: "on" (default: only people who can receive promotional SMS) | "any" (also those who switched it off; sending still skips them)
//   role: "all" (default) | "donor" | "nondonor"
//   bloodGroups: ["A+", ...]        eligibility: ["on","snoozed","off"] (donors only)
//   onDays, onMode: with "on" ticked, only those ON for at least ("atleast") or for less than ("within") that many days
//   locationId: a location, including the places under it
export function buildFilter(f = {}) {
  const where = ["u.deleted = 0", "u.disabled = 0"];
  const params = [];
  if (f.promo !== "any") where.push(PROMO_ON);
  if (f.role === "donor") where.push("u.is_donor = 1");
  else if (f.role === "nondonor") where.push("u.is_donor = 0");
  const groups = (Array.isArray(f.bloodGroups) ? f.bloodGroups : []).filter(isValidBloodGroup);
  if (groups.length) { where.push(`u.blood_group IN (${groups.map(() => "?").join(",")})`); params.push(...groups); }
  const elig = (Array.isArray(f.eligibility) ? f.eligibility : []).filter((x) => ["on", "snoozed", "off"].includes(x));
  // onDays + onMode narrow the "on" choice: "atleast" = continuously ON for at
  // least that many days, "within" = turned ON during the last that many days.
  const onDays = Math.min(3650, parseInt(f.onDays, 10) || 0);
  if (elig.length && onDays > 0 && elig.includes("on")) {
    const others = elig.filter((x) => x !== "on");
    const cmp = f.onMode === "within" ? ">" : "<=";
    const onPart = `(u.eligibility_status = 'on' AND u.on_since IS NOT NULL AND u.on_since ${cmp} datetime('now', ?))`;
    params.push(`-${onDays} days`);
    const otherPart = others.length ? ` OR u.eligibility_status IN (${others.map(() => "?").join(",")})` : "";
    params.push(...others);
    where.push(`u.is_donor = 1 AND (${onPart}${otherPart})`);
  } else if (elig.length) { where.push(`u.is_donor = 1 AND u.eligibility_status IN (${elig.map(() => "?").join(",")})`); params.push(...elig); }
  const loc = parseInt(f.locationId, 10);
  if (loc) { where.push("(u.location_id = ? OR u.location_id IN (SELECT id FROM locations WHERE parent_id = ?))"); params.push(loc, loc); }
  return { where: where.join(" AND "), params };
}

// POST /api/admin/bulk-sms/preview { filters, offset }
// -> { total, optedOut, sendable, users: [...one page...] }
export async function handleBulkPreview(request, env) {
  const { resp } = await requireBulkPerm(request, env);
  if (resp) return resp;
  const body = await readJson(request);
  // Counts always cover everyone who matches the filters, opted out or not, so
  // the page can say how many were left out. The list itself (and what gets
  // sent) only contains people who can receive promotional SMS.
  const all = buildFilter({ ...body.filters, promo: "any" });
  const { where, params } = buildFilter(body.filters);
  const offset = Math.max(0, parseInt(body.offset, 10) || 0);
  const counts = await env.DB
    .prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN ${PROMO_ON} THEN 0 ELSE 1 END) AS opted_out FROM users u WHERE ${all.where}`)
    .bind(...all.params)
    .first();
  const { results } = await env.DB
    .prepare(
      `SELECT u.id, u.name, u.mobile, u.blood_group, u.is_donor, u.eligibility_status, CASE WHEN ${PROMO_ON} THEN 0 ELSE 1 END AS opted_out
       FROM users u WHERE ${where} ORDER BY u.id LIMIT ${PAGE} OFFSET ?`
    )
    .bind(...params, offset)
    .all();
  const settings = await getSettings(env.DB);
  const total = counts.total || 0;
  const optedOut = counts.opted_out || 0;
  return ok({
    total,
    optedOut,
    sendable: total - optedOut,
    promotionalEnabled: settings.sms_enabled_promotional !== "0",
    users: results.map((u) => ({
      id: u.id,
      name: u.name,
      mobileMasked: maskMobile(u.mobile, settings),
      bloodGroup: u.blood_group,
      isDonor: !!u.is_donor,
      eligibility: u.is_donor ? u.eligibility_status : null,
      optedOut: !!u.opted_out,
    })),
    hasMore: offset + PAGE < (body.filters && body.filters.promo === "any" ? total : total - optedOut),
  });
}

// POST /api/admin/bulk-sms/ids { filters } -> { ids } (only people who can be sent to)
export async function handleBulkIds(request, env) {
  const { resp } = await requireBulkPerm(request, env);
  if (resp) return resp;
  const body = await readJson(request);
  const { where, params } = buildFilter({ ...body.filters, promo: "on" });
  const { results } = await env.DB.prepare(`SELECT u.id FROM users u WHERE ${where} ORDER BY u.id LIMIT ${MAX_IDS}`).bind(...params).all();
  return ok({ ids: results.map((r) => r.id) });
}

// POST /api/admin/bulk-sms/send { ids: [...up to 90], message }
// The page calls this once per chunk. People who turned promotional SMS off are
// re-checked here and skipped, so a stale selection can never reach them.
export async function handleBulkSend(request, env) {
  const { user: admin, resp } = await requireBulkPerm(request, env);
  if (resp) return resp;
  const body = await readJson(request);
  const message = String(body.message || "").trim();
  if (!message) return err("মেসেজ লিখুন");
  if (message.length > MAX_MESSAGE_CHARS) return err(`মেসেজ সর্বোচ্চ ${MAX_MESSAGE_CHARS} অক্ষরের হতে পারবে`);
  const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map((n) => parseInt(n, 10)).filter(Boolean))];
  if (!ids.length) return err("কাউকে নির্বাচন করা হয়নি");
  if (ids.length > BULK_CHUNK) return err(`একবারে সর্বোচ্চ ${BULK_CHUNK} জন`);

  const settings = await getSettings(env.DB);
  if (settings.sms_enabled_promotional === "0") return err("প্রোমোশনাল এসএমএস এসএমএস সেটিংসে বন্ধ করা আছে");

  const { results: rows } = await env.DB
    .prepare(`SELECT id, mobile, message_prefs FROM users WHERE deleted = 0 AND disabled = 0 AND id IN (${ids.map(() => "?").join(",")})`)
    .bind(...ids)
    .all();
  const text = fillTemplate(message, {}, settings);
  const entries = rows.map((r) => ({ mobile: r.mobile, message: text }));
  const { results } = await sendNotificationSmsBatch(env.DB, settings, entries, "promotional", {
    enforceDailyLimit: false, // a deliberate admin campaign, not an automatic message
    rows: new Map(rows.map((r) => [r.mobile, r])),
    actor: admin,
  });
  return ok({
    requested: ids.length,
    sent: results.filter((r) => r.sent).length,
    optedOut: results.filter((r) => r.reason === "user_opted_out").length,
    failed: results.filter((r) => !r.sent && r.reason !== "user_opted_out").length,
    errors: results.filter((r) => !r.sent && r.reason !== "user_opted_out").slice(0, 5).map((r) => `${r.mobile}: ${r.reason}`),
  });
}
