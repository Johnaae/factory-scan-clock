-- PROPOSED ADDITIVE SCHEMA — NOT APPLIED
-- Phase 4.5 Export History, Error Monitoring & Safe Recovery
-- Status: AWAITING OWNER APPROVAL
--
-- Purpose:
--   Extend production_planning_export_jobs with monitoring metadata:
--   format, schedule identity, snapshot time, package file inventory,
--   error classification, recovery linkage, publication verification.
--
-- Safety:
--   Additive only. Does NOT store CSV bodies, credentials, or employee PII.
--   Does NOT delete history or export files.
--   Do NOT execute against production until explicitly approved.
--   Destructive retention cleanup remains DISABLED by default (not created here).

BEGIN;

ALTER TABLE production_planning_export_jobs
  ADD COLUMN IF NOT EXISTS occurrence_base TEXT,
  ADD COLUMN IF NOT EXISTS schedule_type TEXT,
  ADD COLUMN IF NOT EXISTS scheduled_local TEXT,
  ADD COLUMN IF NOT EXISTS snapshot_as_of TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS export_format TEXT,
  ADD COLUMN IF NOT EXISTS destination_identity TEXT,
  ADD COLUMN IF NOT EXISTS history_dir TEXT,
  ADD COLUMN IF NOT EXISTS eligible_tank_count INTEGER,
  ADD COLUMN IF NOT EXISTS piece_count INTEGER,
  ADD COLUMN IF NOT EXISTS pause_event_count INTEGER,
  ADD COLUMN IF NOT EXISTS rework_event_count INTEGER,
  ADD COLUMN IF NOT EXISTS package_file_count INTEGER,
  ADD COLUMN IF NOT EXISTS file_names JSONB,
  ADD COLUMN IF NOT EXISTS file_sizes JSONB,
  ADD COLUMN IF NOT EXISTS file_hashes JSONB,
  ADD COLUMN IF NOT EXISTS publication_verified BOOLEAN,
  ADD COLUMN IF NOT EXISTS error_code TEXT,
  ADD COLUMN IF NOT EXISTS error_category TEXT,
  ADD COLUMN IF NOT EXISTS error_disposition TEXT,
  ADD COLUMN IF NOT EXISTS next_eligible_retry_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS recovered_from_job_id TEXT,
  ADD COLUMN IF NOT EXISTS missed_recovery BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_ppe_jobs_export_format
  ON production_planning_export_jobs (export_format, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ppe_jobs_schedule_type
  ON production_planning_export_jobs (schedule_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ppe_jobs_occurrence_base
  ON production_planning_export_jobs (occurrence_base);

CREATE INDEX IF NOT EXISTS idx_ppe_jobs_error_code
  ON production_planning_export_jobs (error_code)
  WHERE error_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ppe_jobs_recovered_from
  ON production_planning_export_jobs (recovered_from_job_id)
  WHERE recovered_from_job_id IS NOT NULL;

COMMENT ON COLUMN production_planning_export_jobs.snapshot_as_of IS
  'Actual data snapshot instant for the run. Never backdated to the original due minute on recovery.';

COMMENT ON COLUMN production_planning_export_jobs.recovered_from_job_id IS
  'Links a recovery/manual retry execution to the original failed or partial job. Original row is preserved.';

COMMENT ON COLUMN production_planning_export_jobs.file_hashes IS
  'Per-file SHA-256 metadata only. CSV contents are never stored in job metadata.';

-- Retention note (documentation only — no automatic deletion):
--   Execution metadata growth is linear with job count.
--   Export file retention is controlled by local disk / SharePoint policies owned by FTS.
--   Do not enable automatic purge without explicit owner approval.

COMMIT;

-- Requires prior proposed migrations (also NOT APPLIED until approved):
--   scripts/migrations/proposed-production-planning-export-jobs.sql
--   scripts/migrations/proposed-production-planning-export-settings-phase43.sql
--   scripts/migrations/proposed-production-planning-export-scheduler-phase44.sql
