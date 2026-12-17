-- PROPOSED ADDITIVE SCHEMA — NOT APPLIED
-- Phase 4.4 Automatic Production Planning Export Scheduler
-- Status: AWAITING OWNER APPROVAL
--
-- Purpose:
--   Persist catch-up window preference for missed-run recovery.
--   Dual daily/weekly schedule columns already proposed in phase43 settings SQL.
--
-- Safety:
--   Additive only.
--   Do NOT execute against production until explicitly approved.
--   Do NOT auto-apply at application startup.

BEGIN;

ALTER TABLE production_planning_export_settings
  ADD COLUMN IF NOT EXISTS catch_up_window_minutes INTEGER NOT NULL DEFAULT 720;

COMMENT ON COLUMN production_planning_export_settings.catch_up_window_minutes IS
  'Bounded minutes after local due time during which a missed occurrence may still run (same local day/week day still required). Snapshot as_of remains the actual execution time.';

ALTER TABLE production_planning_export_settings
  ADD COLUMN IF NOT EXISTS export_format TEXT NOT NULL DEFAULT 'detailed_csv_package';

COMMENT ON COLUMN production_planning_export_settings.export_format IS
  'combined_csv | detailed_csv_package. Existing rows default detailed to avoid silently switching prior integrations.';

COMMIT;

-- Requires:
--   scripts/migrations/proposed-production-planning-export-jobs.sql
--   scripts/migrations/proposed-production-planning-export-settings-phase43.sql
-- (also NOT APPLIED until approved)
