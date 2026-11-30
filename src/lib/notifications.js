// In-app notification history (the More page). Only the newest
// MAX_NOTIFICATIONS per user are kept.
import { maskMobile } from "./util.js";

export const MAX_NOTIFICATIONS = 10;

// "Someone is about to call you": written when a patient reveals a donor's
// number. A is the caller's name, falling back to their username.
export async function addCallAlert(db, settings, requester, donorId) {
  const who = (requester.name || "").trim() || (requester.username_display || "").trim() || "একজন";
  await addNotification(db, donorId, "call_alert", `${who} (${maskMobile(requester.mobile, settings)}) কিছুক্ষণের মধ্যে আপনাকে কল করতে পারেন।`);
}

export async function addNotification(db, userId, kind, text) {
  if (!userId || !text) return;
  await db.prepare("INSERT INTO notifications (user_id, kind, text) VALUES (?, ?, ?)").bind(userId, kind, text).run();
  await db
    .prepare("DELETE FROM notifications WHERE user_id = ? AND id NOT IN (SELECT id FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT ?)")
    .bind(userId, userId, MAX_NOTIFICATIONS)
    .run();
}
