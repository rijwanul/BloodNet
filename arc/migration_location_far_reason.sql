-- Migration: separate "blood not needed" from "donor location far"
--
-- Background: the key blood_not_needed originally meant "রক্তের প্রয়োজন নেই".
-- On 2026-09-28 its label text was changed to "ডোনারের লোকেশন দূরে" while the
-- key stayed the same, so from then on that key was saved for a different
-- meaning. From now on blood_not_needed means "blood not needed" again and
-- the new key location_far means "donor location far".
--
-- This moves the rows saved AFTER the relabel over to location_far:
--  - every 'skipped' row (the skip option only existed after the relabel)
--  - 'not_called' rows created at or after the cutoff below
-- Rows from before the cutoff really meant "blood not needed" and stay.
--
-- The cutoff is the commit time of the relabel (UTC). If you deployed it
-- later, replace it with the actual deploy time before running.
--
-- Run ONCE, right after deploying the matching code. Check first with:
--   SELECT status, cannot_reason, COUNT(*) AS n, MIN(created_at) AS first_at, MAX(created_at) AS last_at
--   FROM calls WHERE cannot_reason = 'blood_not_needed' GROUP BY status;

UPDATE calls SET cannot_reason = 'location_far'
WHERE cannot_reason = 'blood_not_needed'
  AND (status = 'skipped' OR (status = 'not_called' AND created_at >= '2026-09-27 23:52:00'));
