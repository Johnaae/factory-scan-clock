-- Additive: Fabrication kiosk individual employee assignments (simplified workflow).
-- SAFE / IDEMPOTENT. Does NOT delete historical data.
-- Local only until reviewed for production.

ALTER TABLE machines
  ADD COLUMN IF NOT EXISTS fab_simplified INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS fab_tank_workers (
  id BIGSERIAL PRIMARY KEY,
  tank_id BIGINT NOT NULL REFERENCES tanks(id) ON DELETE CASCADE,
  machine_id BIGINT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  piece_number INTEGER NOT NULL CHECK (piece_number BETWEEN 1 AND 8),
  employee_id BIGINT NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'assigned'
    CHECK (status IN ('assigned', 'left')),
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  left_at TIMESTAMPTZ,
  session_id BIGINT REFERENCES machine_sessions(id) ON DELETE SET NULL,
  assigned_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_fab_tank_workers_open_tank_piece_emp
  ON fab_tank_workers (tank_id, piece_number, employee_id)
  WHERE left_at IS NULL;

DROP INDEX IF EXISTS idx_fab_tank_workers_open_emp;

CREATE INDEX IF NOT EXISTS idx_fab_tank_workers_open_emp_machine
  ON fab_tank_workers (employee_id, machine_id)
  WHERE left_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_fab_tank_workers_machine
  ON fab_tank_workers (machine_id, status);

CREATE INDEX IF NOT EXISTS idx_fab_tank_workers_tank
  ON fab_tank_workers (tank_id, piece_number, status);

ALTER TABLE fab_tank_workers
  ADD COLUMN IF NOT EXISTS hourly_rate NUMERIC(10, 2);
