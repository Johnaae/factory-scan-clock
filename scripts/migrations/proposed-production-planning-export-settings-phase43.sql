-- PROPOSED ADDITIVE SCHEMA — NOT APPLIED
-- Phase 4.3 Manager Dashboard Automatic Export Settings extensions
-- Status: AWAITING OWNER APPROVAL
--
-- Purpose:
--   Extend production_planning_export_settings with dual daily/weekly schedule
--   preference columns used by the Manager Dashboard.
--
-- Safety:
--   Additive only (ALTER TABLE ... ADD COLUMN IF NOT EXISTS).
--   Does NOT store Microsoft credentials, tokens, or private keys.
--   Do NOT execute against production until explicitly approved.
--   Do NOT auto-apply at application startup.

BEGIN;

ALTER TABLE production_planning_export_settings
  ADD COLUMN IF NOT EXISTS daily_export_enabled BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE production_planning_export_settings
  ADD COLUMN IF NOT EXISTS daily_export_time TEXT NOT NULL DEFAULT '23:00';

ALTER TABLE production_planning_export_settings
  ADD COLUMN IF NOT EXISTS weekly_export_enabled BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE production_planning_export_settings
  ADD COLUMN IF NOT EXISTS weekly_export_time TEXT NOT NULL DEFAULT '23:00';

COMMENT ON COLUMN production_planning_export_settings.daily_export_enabled IS
  'Requested daily schedule preference. Effective automation still requires deployment scheduler gates.';

COMMENT ON COLUMN production_planning_export_settings.weekly_export_enabled IS
  'Requested weekly schedule preference. Effective automation still requires deployment scheduler gates.';

COMMIT;

-- Requires base proposed tables from:
--   scripts/migrations/proposed-production-planning-export-jobs.sql
-- (also NOT APPLIED until approved)
