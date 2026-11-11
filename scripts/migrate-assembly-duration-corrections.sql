-- Additive migration: Manager-only Assembly Duration corrections (append-only audit).
-- SAFE / IDEMPOTENT. Does NOT delete data. Does NOT alter tanks rows by itself.
--
-- Application updates only tanks.assembly_started_at when a manager corrects duration.
-- Labor sessions / participants / status / assignments are never touched by this feature.
--
-- DO NOT run against production Neon until reviewed and approved.
-- Local apply (example):
--   psql "$DATABASE_URL" -f scripts/migrate-assembly-duration-corrections.sql

CREATE TABLE IF NOT EXISTS assembly_duration_corrections (
  id BIGSERIAL PRIMARY KEY,
  tank_id BIGINT NOT NULL REFERENCES tanks(id) ON DELETE CASCADE,
  tank_number TEXT NOT NULL,
  department TEXT NOT NULL DEFAULT 'Assembly',
  previous_started_at TIMESTAMPTZ NOT NULL,
  corrected_started_at TIMESTAMPTZ NOT NULL,
  previous_finished_at TIMESTAMPTZ,
  previous_duration_ms BIGINT NOT NULL,
  corrected_duration_ms BIGINT NOT NULL,
  method TEXT NOT NULL DEFAULT 'correct_duration'
    CHECK (method IN ('correct_duration', 'correct_start_time')),
  reason TEXT NOT NULL,
  corrected_by_user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  corrected_by_name TEXT,
  corrected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  details JSONB
);

CREATE INDEX IF NOT EXISTS idx_assembly_duration_corrections_tank
  ON assembly_duration_corrections (tank_id, corrected_at DESC);

CREATE INDEX IF NOT EXISTS idx_assembly_duration_corrections_when
  ON assembly_duration_corrections (corrected_at DESC);

-- Widen method CHECK if an earlier Method-A-only constraint exists.
DO $$
BEGIN
  ALTER TABLE assembly_duration_corrections
    DROP CONSTRAINT IF EXISTS assembly_duration_corrections_method_check;
  ALTER TABLE assembly_duration_corrections
    ADD CONSTRAINT assembly_duration_corrections_method_check
    CHECK (method IN ('correct_duration', 'correct_start_time'));
EXCEPTION WHEN undefined_table THEN
  NULL;
END $$;
