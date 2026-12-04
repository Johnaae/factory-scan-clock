/**
 * Fabrication workflow compatibility helpers.
 *
 * Two PERMANENT Fabrication workflows share the same tanks, pieces, sessions and domes:
 *   - Phase-Based (legacy):   team barcode + phase scans, labor = team membership windows.
 *   - Simplified:             individual employees (fab_tank_workers), labor = worker intervals.
 *
 * This module holds the small, defensive pieces that let both live side by side:
 *   - never let a missing optional table (fab_tank_workers) break a legacy kiosk,
 *   - classify a session as phase-based vs simplified for reporting / accounting,
 *   - cross-workflow conflict checks (same piece / same employee in two places),
 *   - release of stale "carried over" simplified staging rows after End Shift.
 *
 * Nothing here deletes history. Rows are only closed (left_at / status='left').
 */
'use strict';

const INTERNAL_TEAM_PREFIX = 'FAB-INTERNAL-';
/** Rows re-opened by simplified card End Shift so the same crew can START next shift. */
const CARRY_OVER_SOURCE = 'fab_end_shift';

const FAB_WORKFLOW = Object.freeze({ PHASE: 'phase', SIMPLIFIED: 'simplified' });
const FAB_WORKFLOW_LABEL = Object.freeze({
  phase: 'Phase-Based Fabrication',
  simplified: 'Simplified Fabrication',
});

function isInternalFabTeamBarcode(barcode) {
  return String(barcode || '')
    .trim()
    .toUpperCase()
    .startsWith(INTERNAL_TEAM_PREFIX);
}

/** Accepts 'phase', 'phase_based', 'legacy', 'simplified', 1/0, true/false. Returns null if unknown. */
function parseFabWorkflow(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (raw === true || raw === 1 || raw === '1') return FAB_WORKFLOW.SIMPLIFIED;
  if (raw === false || raw === 0 || raw === '0') return FAB_WORKFLOW.PHASE;
  const s = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (['phase', 'phase_based', 'phasebased', 'legacy', 'phase_based_fabrication'].includes(s)) {
    return FAB_WORKFLOW.PHASE;
  }
  if (['simplified', 'simple', 'employee', 'employee_based', 'simplified_fabrication'].includes(s)) {
    return FAB_WORKFLOW.SIMPLIFIED;
  }
  return null;
}

/**
 * Which Fabrication workflow produced this machine_sessions row?
 * Simplified sessions are always opened under the hidden per-machine internal team
 * (FAB_PRODUCTION, and Dome Install / Correction started from a simplified kiosk).
 * Everything else is phase-based (team) production.
 */
function sessionWorkflowKind(row) {
  if (!row) return FAB_WORKFLOW.PHASE;
  if (String(row.activity_code || '').trim().toUpperCase() === 'FAB_PRODUCTION') {
    return FAB_WORKFLOW.SIMPLIFIED;
  }
  if (isInternalFabTeamBarcode(row.team_barcode)) return FAB_WORKFLOW.SIMPLIFIED;
  if (/^FAB Internal/i.test(String(row.team_name || ''))) return FAB_WORKFLOW.SIMPLIFIED;
  return FAB_WORKFLOW.PHASE;
}

/**
 * Run an OPTIONAL statement without ever poisoning the surrounding transaction.
 * Uses a SAVEPOINT when `db` is a checked-out client in a transaction; on a pool it just
 * runs the query. Returns { ok, rows, error }.
 */
async function optionalQuery(db, sql, params, opts = {}) {
  const useSavepoint = opts.savepoint !== false && typeof db.release === 'function';
  const sp = `opt_${Math.random().toString(36).slice(2, 10)}`;
  try {
    if (useSavepoint) await db.query(`SAVEPOINT ${sp}`);
    const res = await db.query(sql, params);
    if (useSavepoint) await db.query(`RELEASE SAVEPOINT ${sp}`);
    return { ok: true, rows: res.rows || [], rowCount: res.rowCount || 0 };
  } catch (err) {
    if (useSavepoint) {
      try {
        await db.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        await db.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (_e) {
        /* transaction already unusable; caller will see its own error */
      }
    }
    return { ok: false, rows: [], rowCount: 0, error: err };
  }
}

function createFabWorkflowCompat(pool) {
  async function fabWorkersTableExists(db = pool) {
    const r = await optionalQuery(db, `SELECT to_regclass('public.fab_tank_workers') AS reg`, []);
    return Boolean(r.ok && r.rows[0] && r.rows[0].reg);
  }

  /**
   * Close stale carried-over staging rows (simplified End Shift re-opens the crew as
   * "confirmed, not started"). They carry no labor, so another machine / workflow may take
   * the piece (or employee) over. History is kept: left_at + status='left'.
   */
  async function releaseCarryOverWorkers(
    db,
    { tankId, pieceNumber, exceptMachineId, machineId, employeeIds, exceptCard, at } = {}
  ) {
    const params = [at || new Date()];
    let sql = `UPDATE fab_tank_workers
               SET left_at = $1, status = 'left', updated_at = NOW()
               WHERE left_at IS NULL AND session_id IS NULL AND assigned_by = '${CARRY_OVER_SOURCE}'`;
    if (tankId != null) {
      params.push(Number(tankId));
      sql += ` AND tank_id = $${params.length}`;
    }
    if (pieceNumber != null) {
      params.push(Number(pieceNumber));
      sql += ` AND piece_number = $${params.length}`;
    }
    if (exceptMachineId != null) {
      params.push(Number(exceptMachineId));
      sql += ` AND machine_id <> $${params.length}`;
    }
    if (machineId != null) {
      params.push(Number(machineId));
      sql += ` AND machine_id = $${params.length}`;
    }
    if (Array.isArray(employeeIds) && employeeIds.length) {
      params.push(employeeIds.map((x) => Number(x)));
      sql += ` AND employee_id = ANY($${params.length}::bigint[])`;
    }
    if (exceptCard) {
      params.push(Number(exceptCard.tankId), Number(exceptCard.pieceNumber), Number(exceptCard.machineId));
      sql += ` AND NOT (tank_id = $${params.length - 2} AND piece_number = $${params.length - 1} AND machine_id = $${params.length})`;
    }
    const r = await optionalQuery(db, sql, params);
    return r.ok ? r.rowCount : 0;
  }

  /** Open simplified workers staged/working on a piece on ANOTHER machine (carry-over excluded). */
  async function findActiveWorkersOnPiece(db, tankId, pieceNumber, excludeMachineId) {
    const params = [Number(tankId), Number(pieceNumber)];
    let ex = '';
    if (excludeMachineId != null) {
      params.push(Number(excludeMachineId));
      ex = ` AND w.machine_id <> $${params.length}`;
    }
    const r = await optionalQuery(
      db,
      `SELECT w.machine_id, m.name AS machine_name, COUNT(*)::int AS workers
       FROM fab_tank_workers w JOIN machines m ON m.id = w.machine_id
       WHERE w.tank_id = $1 AND w.piece_number = $2 AND w.left_at IS NULL
         AND NOT (w.session_id IS NULL AND w.assigned_by = '${CARRY_OVER_SOURCE}')
         ${ex}
       GROUP BY w.machine_id, m.name
       ORDER BY 3 DESC LIMIT 1`,
      params
    );
    return r.ok ? r.rows[0] || null : null;
  }

  /** Open phase-based (non internal-team) running session on a piece on another machine. */
  async function findOpenSessionOnPiece(db, tankId, pieceNumber, excludeMachineId) {
    const params = [Number(tankId), Number(pieceNumber)];
    let ex = '';
    if (excludeMachineId != null) {
      params.push(Number(excludeMachineId));
      ex = ` AND ms.machine_id <> $${params.length}`;
    }
    const { rows } = await db.query(
      `SELECT ms.id, ms.machine_id, ms.status, ms.activity_code, m.name AS machine_name, t.name AS team_name
       FROM machine_sessions ms
       JOIN machines m ON m.id = ms.machine_id
       JOIN teams t ON t.id = ms.team_id
       WHERE ms.tank_id = $1 AND COALESCE(ms.piece_number, 1) = $2
         AND ms.status IN ('running', 'stopped') ${ex}
       ORDER BY ms.started_at DESC LIMIT 1`,
      params
    );
    return rows[0] || null;
  }

  /**
   * Employees (by id) who are currently working in a PHASE-BASED team that has a running session.
   * Used when staging them in the Simplified workflow.
   */
  async function findPhaseTeamConflicts(db, employeeIds) {
    const ids = (employeeIds || []).map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0);
    if (!ids.length) return [];
    const { rows } = await db.query(
      `SELECT DISTINCT m.employee_id, e.name AS employee_name, t.name AS team_name, mc.name AS machine_name
       FROM employee_team_memberships m
       JOIN teams t ON t.id = m.team_id AND UPPER(COALESCE(t.barcode, '')) NOT LIKE '${INTERNAL_TEAM_PREFIX}%'
       JOIN machine_sessions ms ON ms.team_id = m.team_id AND ms.status = 'running'
       JOIN machines mc ON mc.id = ms.machine_id
       JOIN employees e ON e.id = m.employee_id
       WHERE m.left_at IS NULL AND m.employee_id = ANY($1::bigint[])`,
      [ids]
    );
    return rows;
  }

  /**
   * Members of a phase-based team (open shift membership) who are currently assigned in the
   * Simplified workflow (open worker row, carry-over staging excluded).
   */
  async function findSimplifiedWorkerConflictsForTeam(db, teamId) {
    const r = await optionalQuery(
      db,
      `SELECT DISTINCT w.employee_id, e.name AS employee_name, tk.tank_number, w.piece_number
       FROM employee_team_memberships m
       JOIN fab_tank_workers w ON w.employee_id = m.employee_id AND w.left_at IS NULL
       JOIN employees e ON e.id = w.employee_id
       JOIN tanks tk ON tk.id = w.tank_id
       WHERE m.team_id = $1 AND m.left_at IS NULL
         AND NOT (w.session_id IS NULL AND w.assigned_by = '${CARRY_OVER_SOURCE}')`,
      [Number(teamId)]
    );
    return r.ok ? r.rows : [];
  }

  /** What still holds this machine to its CURRENT Fabrication workflow (fab-specific part). */
  async function listFabAssignmentsForMachine(db, machineId) {
    const mid = Number(machineId);
    const { rows: sessions } = await db.query(
      `SELECT ms.id, tk.tank_number, COALESCE(ms.piece_number, 1) AS piece_number, ms.activity_code, ms.status
       FROM machine_sessions ms JOIN tanks tk ON tk.id = ms.tank_id
       WHERE ms.machine_id = $1 AND ms.status IN ('running', 'stopped')
       ORDER BY ms.started_at`,
      [mid]
    );
    const w = await optionalQuery(
      db,
      `SELECT w.id, tk.tank_number, w.piece_number, e.name AS employee_name, w.session_id, w.assigned_by
       FROM fab_tank_workers w
       JOIN tanks tk ON tk.id = w.tank_id
       JOIN employees e ON e.id = w.employee_id
       WHERE w.machine_id = $1 AND w.left_at IS NULL
       ORDER BY w.assigned_at`,
      [mid]
    );
    const workers = w.ok ? w.rows : [];
    const carryOver = workers.filter((x) => x.session_id == null && x.assigned_by === CARRY_OVER_SOURCE);
    const active = workers.filter((x) => !(x.session_id == null && x.assigned_by === CARRY_OVER_SOURCE));
    return { sessions, active_workers: active, carry_over_workers: carryOver };
  }

  return {
    fabWorkersTableExists,
    releaseCarryOverWorkers,
    findActiveWorkersOnPiece,
    findOpenSessionOnPiece,
    findPhaseTeamConflicts,
    findSimplifiedWorkerConflictsForTeam,
    listFabAssignmentsForMachine,
    optionalQuery,
  };
}

module.exports = {
  INTERNAL_TEAM_PREFIX,
  CARRY_OVER_SOURCE,
  FAB_WORKFLOW,
  FAB_WORKFLOW_LABEL,
  isInternalFabTeamBarcode,
  parseFabWorkflow,
  sessionWorkflowKind,
  optionalQuery,
  createFabWorkflowCompat,
};
