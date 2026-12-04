-- Additive migration: Assembly kiosk tank-based employee assignments
-- (no predefined Team barcode required).
--
-- SAFE / IDEMPOTENT. Does NOT delete data.
-- Preserves assembly_kiosk_teams / assembly_tank_teams / historical stage labor.
--
-- DO NOT run against production Neon until reviewed and approved.
-- Local apply (example):
--   psql "$DATABASE_URL" -f scripts/migrate-assembly-tank-employees.sql
--
-- Why required:
--   Assembly no longer uses scanned teams as the unit of work. The kiosk needs
--   (1) which employees are assigned to a tank before START, and
--   (2) tank-level Lunch/Resume state independent of predefined teams.
--   Existing team tables remain for FAB and historical Assembly team sessions.

CREATE TABLE IF NOT EXISTS assembly_tank_workers (
  id BIGSERIAL PRIMARY KEY,
  tank_id BIGINT NOT NULL REFERENCES tanks(id) ON DELETE CASCADE,
  machine_id BIGINT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  employee_id BIGINT NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'assigned'
    CHECK (status IN ('assigned', 'left')),
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  left_at TIMESTAMPTZ,
  assigned_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_assembly_tank_workers_open_tank_emp
  ON assembly_tank_workers (tank_id, employee_id)
  WHERE left_at IS NULL;

-- One open Assembly assignment per employee (prevents overlapping tank work).
CREATE UNIQUE INDEX IF NOT EXISTS idx_assembly_tank_workers_open_emp
  ON assembly_tank_workers (employee_id)
  WHERE left_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_assembly_tank_workers_tank
  ON assembly_tank_workers (tank_id, status);

CREATE INDEX IF NOT EXISTS idx_assembly_tank_workers_machine
  ON assembly_tank_workers (machine_id, status);

CREATE TABLE IF NOT EXISTS assembly_kiosk_tanks (
  id BIGSERIAL PRIMARY KEY,
  machine_id BIGINT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  tank_id BIGINT NOT NULL REFERENCES tanks(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'lunch')),
  lunch_paused_at TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  left_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_assembly_kiosk_tanks_open
  ON assembly_kiosk_tanks (machine_id, tank_id)
  WHERE left_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_assembly_kiosk_tanks_machine
  ON assembly_kiosk_tanks (machine_id, status);
