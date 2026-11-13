-- Additive migration: Manager-only Correct Labor Hours (append-only audit).
-- SAFE / IDEMPOTENT. Does NOT delete data. Does NOT rewrite session timestamps.
--
-- Effective employee labor for a source record uses the latest correction row.
-- Original machine_sessions / stage_labor_* / dome_labor_* / bulkhead_labor_* rows stay intact.
--
-- DO NOT run against production Neon until reviewed and approved.
-- Local apply (example):
--   psql "$DATABASE_URL" -f scripts/migrate-labor-hour-corrections.sql

CREATE TABLE IF NOT EXISTS labor_hour_corrections (
  id BIGSERIAL PRIMARY KEY,
  source_kind TEXT NOT NULL
    CHECK (source_kind IN (
      'fab_session_employee',
      'assembly_participant',
      'dome_participant',
      'bulkhead_participant'
    )),
  -- Participant row id, OR machine_sessions.id for fab_session_employee.
  source_id BIGINT NOT NULL,
  employee_id BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  production_area TEXT NOT NULL,
  product_type TEXT,
  product_id BIGINT,
  product_number TEXT,
  activity_code TEXT,
  activity_name TEXT,
  work_date DATE,
  original_duration_ms BIGINT NOT NULL CHECK (original_duration_ms >= 0),
  previous_effective_duration_ms BIGINT NOT NULL CHECK (previous_effective_duration_ms >= 0),
  corrected_duration_ms BIGINT NOT NULL CHECK (corrected_duration_ms >= 0),
  reason TEXT NOT NULL,
  corrected_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  corrected_by_name TEXT,
  corrected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  details JSONB
);

CREATE INDEX IF NOT EXISTS idx_labor_hour_corrections_source
  ON labor_hour_corrections (source_kind, source_id, employee_id, corrected_at DESC);

CREATE INDEX IF NOT EXISTS idx_labor_hour_corrections_employee
  ON labor_hour_corrections (employee_id, corrected_at DESC);

CREATE INDEX IF NOT EXISTS idx_labor_hour_corrections_product
  ON labor_hour_corrections (product_type, product_id, corrected_at DESC);

CREATE INDEX IF NOT EXISTS idx_labor_hour_corrections_when
  ON labor_hour_corrections (corrected_at DESC);
