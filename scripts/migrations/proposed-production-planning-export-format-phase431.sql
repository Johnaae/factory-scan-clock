-- PROPOSED ADDITIVE SCHEMA — NOT APPLIED
-- Phase 4.3.1 Combined Production Planning CSV — export_format setting
-- Status: AWAITING OWNER APPROVAL
--
-- Purpose:
--   Persist Manager Dashboard export format preference:
--     combined_csv | detailed_csv_package
--
-- Safety:
--   Additive only (ALTER TABLE ... ADD COLUMN IF NOT EXISTS).
--   Does NOT store Microsoft credentials, tokens, or private keys.
--   Do NOT execute against production until explicitly approved.
--   Do NOT auto-apply at application startup.
--
-- Existing rows: default detailed_csv_package so prior five-file integrations
-- are not silently switched. New application defaults for empty settings
-- still recommend combined_csv in code.

BEGIN;

ALTER TABLE production_planning_export_settings
  ADD COLUMN IF NOT EXISTS export_format TEXT NOT NULL DEFAULT 'detailed_csv_package';

COMMENT ON COLUMN production_planning_export_settings.export_format IS
  'Requested customer-facing export format: combined_csv (1 file) or detailed_csv_package (5 files). Live automation still requires deployment gates.';

COMMIT;

-- Requires base proposed tables from:
--   scripts/migrations/proposed-production-planning-export-jobs.sql
-- (also NOT APPLIED until approved)
