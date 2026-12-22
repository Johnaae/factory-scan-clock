-- READ-ONLY PRODUCTION PREFLIGHT — DO NOT EXECUTE AGAINST PRODUCTION FROM THIS SESSION
-- Phase 4.7.5 Multiple Bulkhead Support
-- Purpose: inspect indexes and live-assignment shape before applying the proposed migration.
-- These statements perform SELECT only. They do not INSERT, UPDATE, DELETE, or DROP.

-- 1) Current bulkhead_assignments indexes
SELECT indexname, indexdef
FROM pg_indexes
WHERE tablename = 'bulkhead_assignments'
ORDER BY indexname;

-- 2) Tanks that already have more than one live bulkhead (expect 0 before multi-assign is used)
SELECT tank_id, COUNT(*)::int AS live_n
FROM bulkhead_assignments
WHERE status IN ('assigned', 'installed') AND tank_id IS NOT NULL
GROUP BY tank_id
HAVING COUNT(*) > 1;

-- 3) Live assignment volume (informational)
SELECT COUNT(*)::int AS live_assignments
FROM bulkhead_assignments
WHERE status IN ('assigned', 'installed');

-- 4) Confirm the unique tank index still exists before migration (expect 1 row on production today)
SELECT indexname, indexdef
FROM pg_indexes
WHERE indexname = 'idx_bulkhead_assignments_one_live_tank';

-- 5) Confirm physical bulkhead uniqueness index is present (expect 1 row)
SELECT indexname, indexdef
FROM pg_indexes
WHERE indexname = 'idx_bulkhead_assignments_one_live';

-- 6) Confirm non-unique tank lookup index is present (expect 1 row)
SELECT indexname, indexdef
FROM pg_indexes
WHERE indexname = 'idx_bulkhead_assignments_tank';
