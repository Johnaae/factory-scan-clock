-- PROPOSED ADDITIVE SCHEMA — NOT APPLIED
-- Phase 3.1 Persistent Export Infrastructure
-- Status: AWAITING OWNER APPROVAL
--
-- Purpose:
--   Durable operational metadata for Production Planning CSV exports:
--     1) job history
--     2) execution locks with ownership/fencing
--     3) singleton settings
--
-- Safety:
--   Additive only. Isolated from manufacturing tables.
--   No foreign keys to tanks, sessions, labor, employees, users, or QA/QC.
--   Does NOT store Microsoft credentials, tokens, or CSV bodies.
--   Do NOT execute this migration until explicitly approved.
--   Do NOT apply to local or production databases in Phase 3.1.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Job history
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS production_planning_export_jobs (
  id                         BIGSERIAL PRIMARY KEY,
  job_id                     TEXT NOT NULL UNIQUE,
  trigger_type               TEXT NOT NULL
                               CHECK (trigger_type IN ('MANUAL', 'SCHEDULED')),
  scheduled_execution_key    TEXT,
  request_id                 TEXT NOT NULL,
  scheduled_for              TEXT,
  started_at                 TIMESTAMPTZ,
  finished_at                TIMESTAMPTZ,
  export_scope               TEXT,
  start_date                 DATE,
  end_date                   DATE,
  destination_provider       TEXT NOT NULL DEFAULT 'local',
  output_filename            TEXT,
  output_path                TEXT,
  latest_filename            TEXT,
  latest_path                TEXT,
  row_count                  INTEGER,
  file_size_bytes            BIGINT,
  sha256                     TEXT,
  latest_sha256              TEXT,
  duration_ms                BIGINT,
  attempt_count              INTEGER NOT NULL DEFAULT 0,
  max_attempts               INTEGER NOT NULL DEFAULT 3,
  status                     TEXT NOT NULL
                               CHECK (status IN (
                                 'PENDING', 'RUNNING', 'SUCCESS', 'FAILED',
                                 'RETRY_PENDING', 'SKIPPED', 'PARTIAL'
                               )),
  delivery_status            TEXT NOT NULL DEFAULT 'PENDING'
                               CHECK (delivery_status IN (
                                 'PENDING', 'DATED_OK', 'LATEST_OK', 'COMPLETE',
                                 'PARTIAL', 'FAILED', 'SKIPPED', 'DRY_RUN'
                               )),
  dated_delivered            BOOLEAN NOT NULL DEFAULT FALSE,
  latest_delivered           BOOLEAN NOT NULL DEFAULT FALSE,
  error_message              TEXT,
  initiated_by               TEXT,
  dry_run                    BOOLEAN NOT NULL DEFAULT FALSE,
  lock_owner                 TEXT,
  lock_fence_token           BIGINT,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ppe_jobs_created_at
  ON production_planning_export_jobs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ppe_jobs_status_created
  ON production_planning_export_jobs (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ppe_jobs_request_id
  ON production_planning_export_jobs (request_id);

CREATE INDEX IF NOT EXISTS idx_ppe_jobs_finished_success
  ON production_planning_export_jobs (finished_at DESC)
  WHERE status = 'SUCCESS' AND dry_run = FALSE;

-- One successful non-dry-run completion per scheduled occurrence.
CREATE UNIQUE INDEX IF NOT EXISTS uq_ppe_jobs_scheduled_success
  ON production_planning_export_jobs (scheduled_execution_key)
  WHERE scheduled_execution_key IS NOT NULL
    AND status = 'SUCCESS'
    AND dry_run = FALSE;

COMMENT ON TABLE production_planning_export_jobs IS
  'Operational metadata for Production Planning CSV export jobs. Does not store CSV bodies, employee PII beyond optional initiator label, or credentials.';

-- ---------------------------------------------------------------------------
-- 2. Execution locks (ownership token + fencing)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS production_planning_export_locks (
  lock_key           TEXT PRIMARY KEY,
  owner              TEXT NOT NULL,
  ownership_token    TEXT NOT NULL,
  fence_token        BIGINT NOT NULL DEFAULT 1,
  job_id             TEXT,
  acquired_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  renewed_at         TIMESTAMPTZ,
  expires_at         TIMESTAMPTZ NOT NULL,
  pid                INTEGER,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ppe_locks_expires_at
  ON production_planning_export_locks (expires_at);

CREATE INDEX IF NOT EXISTS idx_ppe_locks_owner_token
  ON production_planning_export_locks (owner, ownership_token);

COMMENT ON TABLE production_planning_export_locks IS
  'Durable execution locks for planning export jobs. Release/renew require matching owner + ownership_token so an expired worker cannot unlock a newer owner.';

-- ---------------------------------------------------------------------------
-- 3. Singleton settings
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS production_planning_export_settings (
  id                           SMALLINT PRIMARY KEY DEFAULT 1
                                 CHECK (id = 1),
  automatic_export_enabled     BOOLEAN NOT NULL DEFAULT FALSE,
  frequency                    TEXT NOT NULL DEFAULT 'daily'
                                 CHECK (frequency IN ('daily', 'weekly')),
  local_time                   TEXT NOT NULL DEFAULT '23:00',
  timezone                     TEXT NOT NULL DEFAULT 'America/Chicago',
  weekly_day                   TEXT NOT NULL DEFAULT 'Sunday',
  export_scope                 TEXT NOT NULL DEFAULT 'hybrid_snapshot'
                                 CHECK (export_scope IN (
                                   'date_range', 'active_snapshot',
                                   'recently_completed', 'hybrid_snapshot'
                                 )),
  recent_completed_days        INTEGER NOT NULL DEFAULT 30
                                 CHECK (recent_completed_days >= 0 AND recent_completed_days <= 3660),
  destination_provider         TEXT NOT NULL DEFAULT 'local'
                                 CHECK (destination_provider IN ('local', 'sharepoint')),
  dated_file_enabled           BOOLEAN NOT NULL DEFAULT TRUE,
  latest_file_enabled          BOOLEAN NOT NULL DEFAULT TRUE,
  max_retry_attempts           INTEGER NOT NULL DEFAULT 3
                                 CHECK (max_retry_attempts >= 1 AND max_retry_attempts <= 10),
  updated_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by                   TEXT,
  update_reason                TEXT,
  update_audit                 JSONB
);

INSERT INTO production_planning_export_settings (id, automatic_export_enabled)
VALUES (1, FALSE)
ON CONFLICT (id) DO NOTHING;

COMMENT ON TABLE production_planning_export_settings IS
  'Singleton configuration for automated Production Planning exports. Automatic export is disabled by default. Secrets belong in environment variables, not this table.';

COMMIT;

-- Rollback sketch (manual, only if approved):
-- Preserve history by exporting jobs first if needed, then:
-- DROP TABLE IF EXISTS production_planning_export_locks;
-- DROP TABLE IF EXISTS production_planning_export_settings;
-- DROP TABLE IF EXISTS production_planning_export_jobs;
-- Do not CASCADE into manufacturing tables (no FKs exist).
