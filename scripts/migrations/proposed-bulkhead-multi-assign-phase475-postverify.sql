-- POST-MIGRATION VERIFICATION — DO NOT EXECUTE AGAINST PRODUCTION FROM THIS SESSION
-- Phase 4.7.5 Multiple Bulkhead Support
-- Run only after the owner-approved proposed migration has been applied.
-- These statements perform SELECT only.

-- 1) Unique one-live-tank index must be gone (expect 0 rows)
SELECT indexname, indexdef
FROM pg_indexes
WHERE indexname = 'idx_bulkhead_assignments_one_live_tank';

-- 2) Physical bulkhead uniqueness must remain (expect 1 row)
SELECT indexname, indexdef
FROM pg_indexes
WHERE indexname = 'idx_bulkhead_assignments_one_live';

-- 3) Non-unique tank lookup index must remain (expect 1 row)
SELECT indexname, indexdef
FROM pg_indexes
WHERE indexname = 'idx_bulkhead_assignments_tank';

-- 4) Full index inventory after migration
SELECT indexname, indexdef
FROM pg_indexes
WHERE tablename = 'bulkhead_assignments'
ORDER BY indexname;

-- 5) Live assignment volume unchanged by migration itself (informational; compare to preflight)
SELECT COUNT(*)::int AS live_assignments
FROM bulkhead_assignments
WHERE status IN ('assigned', 'installed');
