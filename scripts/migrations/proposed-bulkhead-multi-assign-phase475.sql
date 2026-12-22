-- PROPOSED SCHEMA CHANGE — NOT APPLIED AUTOMATICALLY
-- Phase 4.7.5 Multiple Bulkhead Support
-- Status: AWAITING OWNER APPROVAL
--
-- Purpose:
--   Allow more than one live bulkhead assignment on the same tank.
--
-- Exact constraint change:
--   DROP INDEX idx_bulkhead_assignments_one_live_tank
--     Unique partial index on bulkhead_assignments(tank_id)
--     WHERE status IN ('assigned', 'installed') AND tank_id IS NOT NULL
--     Purpose (historical): enforce one live bulkhead per tank.
--
-- Replacement / retained constraints:
--   KEEP UNIQUE idx_bulkhead_assignments_one_live
--     Unique partial index on bulkhead_assignments(bulkhead_id)
--     WHERE status IN ('assigned', 'installed')
--     Purpose: one physical bulkhead can have only one live assignment.
--   KEEP / ENSURE non-unique idx_bulkhead_assignments_tank
--     Lookup index on bulkhead_assignments(tank_id, status)
--
-- Impact on existing data:
--   No rows are inserted, updated, or deleted.
--   Existing tank-to-bulkhead associations, IDs, timestamps, statuses,
--   inventory pointers, labor sessions, and cancelled history stay intact.
--   After this change, a tank may have zero, one, or many live assignments.
--
-- Safety:
--   Idempotent. Safe to re-run.
--   Does NOT drop historical columns or tables.
--   Does NOT reset bulkhead statuses.
--   Do NOT execute against production until explicitly approved.
--   Do NOT add this file to automatic production startup migration.
--
-- Rollback (only if every tank still has at most one live assignment):
--   CREATE UNIQUE INDEX IF NOT EXISTS idx_bulkhead_assignments_one_live_tank
--     ON bulkhead_assignments (tank_id)
--     WHERE status IN ('assigned', 'installed') AND tank_id IS NOT NULL;
--   Recreating the unique index fails if any tank already has two or more
--   live bulkhead assignments.
--   Do NOT cancel valid multi-bulkhead assignments merely to restore the old
--   index. Prefer forward-fix (keep multi-bulkhead schema + current app).
--
-- Locking:
--   DROP INDEX / CREATE INDEX take AccessExclusiveLock on the index and
--   ShareLock on the table briefly. Prefer a low-traffic window.
--
-- READ-ONLY PRODUCTION PREFLIGHT (do not execute against production here):
--   SELECT indexname, indexdef
--   FROM pg_indexes
--   WHERE tablename = 'bulkhead_assignments'
--   ORDER BY indexname;
--
--   SELECT tank_id, COUNT(*)::int AS live_n
--   FROM bulkhead_assignments
--   WHERE status IN ('assigned', 'installed') AND tank_id IS NOT NULL
--   GROUP BY tank_id
--   HAVING COUNT(*) > 1;
--
--   SELECT COUNT(*)::int AS live_assignments
--   FROM bulkhead_assignments
--   WHERE status IN ('assigned', 'installed');
--
-- POST-MIGRATION VERIFICATION (do not execute against production here):
--   SELECT 1 FROM pg_indexes
--   WHERE indexname = 'idx_bulkhead_assignments_one_live_tank';
--   -- expect 0 rows
--
--   SELECT 1 FROM pg_indexes
--   WHERE indexname = 'idx_bulkhead_assignments_one_live';
--   -- expect 1 row
--
--   SELECT 1 FROM pg_indexes
--   WHERE indexname = 'idx_bulkhead_assignments_tank';
--   -- expect 1 row

BEGIN;

DROP INDEX IF EXISTS idx_bulkhead_assignments_one_live_tank;

CREATE INDEX IF NOT EXISTS idx_bulkhead_assignments_tank
  ON bulkhead_assignments (tank_id, status);

COMMIT;
