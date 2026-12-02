export const STATUS_LABELS_BN = {
  pending: "আপডেট করা হয়নি",
  no_answer: "কল যাচ্ছে না",
  not_picked_up: "কল ধরেননি",
  cannot_donate: "রক্ত দিতে পারবেন না",
  can_donate: "রক্ত দিতে পারবেন",
  not_called: "কল করিনি",
  // Recorded when the requester taps "স্কিপ করুন" straight from the donor
  // card instead of calling at all - deliberately a separate status from
  // not_called (not just a reason under it) so donors/admins can tell "I
  // decided not to call this person" apart from "I called but skipped
  // reporting why". Shares the same reason sub-screen/keys as not_called
  // (see NOT_CALLED_REASON_LABELS_BN below and its use in statusLabel).
  skipped: "স্কিপ করেছেন",
};

export const CANNOT_REASON_LABELS_BN = {
  not_yet_eligible: "রক্ত দেওয়ার সময় হয়নি",
  far_away: "দূরে আছেন",
  busy_today: "আজকে ব্যস্ত",
  no_reason_given: "কারণ জানান নি",
};

// Sub-reasons for "কল করিনি" (not_called) - its own independent reason set,
// deliberately NOT shared with "স্কিপ করুন" (skipped, see
// SKIPPED_REASON_LABELS_BN below) even though a couple of keys overlap
// today - a future change to one set should never accidentally affect the
// other. Each key means exactly what its label says:
//   blood_not_needed - "রক্তের প্রয়োজন নেই" (only for কল করিনি, never a skip)
//   note_reason      - "নোটের কারণে"
//   location_far     - "ডোনারের লোকেশন দূরে"
//   other            - "অন্যান্য"
// (Before location_far existed, blood_not_needed was briefly relabelled
// "ডোনারের লোকেশন দূরে" while keeping its key - see
// arc/migration_location_far_reason.sql, which moved those rows over.)
// "কাষ্টম ব্যখ্যা" is the separate free-text option (up to 100 chars,
// enforced both in the frontend input's maxlength and server-side in
// seek.js) - it has NO fixed key here since its value is whatever the
// requester typed, stored as-is in the same cannot_reason column as the
// fixed keys. Callers should check NOT_CALLED_REASON_LABELS_BN[key] first
// and fall back to displaying the stored value as-is when it's custom text
// (i.e. not one of these keys).
export const NOT_CALLED_REASON_LABELS_BN = {
  blood_not_needed: "রক্তের প্রয়োজন নেই",
  note_reason: "নোটের কারণে",
  location_far: "ডোনারের লোকেশন দূরে",
  other: "অন্যান্য",
};

// Sub-reasons for "স্কিপ করুন" (skipped) - its own independent set, kept
// separate from NOT_CALLED_REASON_LABELS_BN above (see comment there).
// blood_not_needed is NOT offered for a skip any more, but skipped rows
// saved with it (from before location_far existed) always meant "location
// far", so it still reads correctly here.
export const SKIPPED_REASON_LABELS_BN = {
  note_reason: "নোটের কারণে",
  location_far: "ডোনারের লোকেশন দূরে",
  blood_not_needed: "ডোনারের লোকেশন দূরে", // legacy rows only
  other: "অন্যান্য",
};

// Statuses whose reason code should be shown suffixed in parentheses -
// cannot_donate uses CANNOT_REASON_LABELS_BN, not_called uses
// NOT_CALLED_REASON_LABELS_BN, skipped uses SKIPPED_REASON_LABELS_BN
// (falling back to the raw stored value for a custom "other" message,
// since that isn't a key in any of the maps).
export function statusLabel(status, cannotReason) {
  let t = STATUS_LABELS_BN[status] || status;
  if (status === "cannot_donate" && cannotReason) {
    t += ` (${CANNOT_REASON_LABELS_BN[cannotReason] || cannotReason})`;
  } else if (status === "not_called" && cannotReason) {
    t += ` (${NOT_CALLED_REASON_LABELS_BN[cannotReason] || cannotReason})`;
  } else if (status === "skipped" && cannotReason) {
    t += ` (${SKIPPED_REASON_LABELS_BN[cannotReason] || cannotReason})`;
  }
  return t;
}

// The wording used in the admin activity log for a call outcome:
//   skipped    -> "<who> স্কিপ করেছিলেন -> <donor>। কারণ: ..."
//   not_called -> "<who> কল করেননি -> <donor>। কারণ: ..."
//   others     -> "<who> কল করেছিলেন -> <donor>। ষ্ট্যাটাস: ..."
export function callActionWords(status, cannotReason) {
  if (status === "skipped") return { verb: "স্কিপ করেছিলেন", tail: `কারণ: ${SKIPPED_REASON_LABELS_BN[cannotReason] || cannotReason || "দেওয়া হয়নি"}` };
  if (status === "not_called") return { verb: "কল করেননি", tail: `কারণ: ${NOT_CALLED_REASON_LABELS_BN[cannotReason] || cannotReason || "দেওয়া হয়নি"}` };
  return { verb: "কল করেছিলেন", tail: `ষ্ট্যাটাস: ${statusLabel(status, cannotReason)}` };
}
