/**
 * Fabrication workflow administration (INTERNAL).
 *
 * The product keeps TWO permanent FAB workflows (Phase-Based and Simplified). For normal customer use
 * only Simplified is visible; this module holds everything that decides which one is the default,
 * whether the selector is exposed, and the safety checks needed to switch a machine.
 *
 *   FAB_DEFAULT_WORKFLOW  = simplified (default) | phase    -> workflow given to NEW winding machines
 *   FAB_WORKFLOW_SELECTOR = 0 (default) | 1                 -> 1 re-exposes the selector in Manager > Machines
 *                                                              and allows API workflow changes
 *
 * The same checks back the CLI (scripts/fab-workflow-activate.js) and the Manager API, so a machine can
 * never be switched from either place while production is unresolved. Nothing here deletes history.
 */
'use strict';

const {
  FAB_WORKFLOW,
  FAB_WORKFLOW_LABEL,
  CARRY_OVER_SOURCE,
  isInternalFabTeamBarcode,
  parseFabWorkflow,
  optionalQuery,
  createFabWorkflowCompat,
} = require('./fab-workflow-compat');

function isTruthy(raw) {
  const v = String(raw == null ? '' : raw).trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

/** Is the Phase-Based / Simplified selector exposed (Manager UI + API changes)? Default: NO. */
function isWorkflowSelectorEnabled(env = process.env) {
  return isTruthy(env.FAB_WORKFLOW_SELECTOR);
}

/** Workflow given to NEW winding machines when none is requested. Default: simplified. */
function getDefaultFabWorkflow(env = process.env) {
  return parseFabWorkflow(env.FAB_DEFAULT_WORKFLOW) || FAB_WORKFLOW.SIMPLIFIED;
}

function localDateString(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function createFabWorkflowAdmin(pool) {
  const compat = createFabWorkflowCompat(pool);

  async function loadMachine(id, db = pool) {
    const { rows } = await db.query(
      `SELECT id, name, code, barcode, kiosk_slug, sort_order, active, workflow, assigned_team_id,
              COALESCE(NULLIF(to_jsonb(machines)->>'fab_simplified', '')::int, 0) AS fab_simplified
       FROM machines WHERE id = $1`,
      [Number(id)]
    );
    return rows[0] || null;
  }

  /** Match by code, name, kiosk slug or barcode (case-insensitive, exact). */
  async function resolveMachine(token, db = pool) {
    const t = String(token || '').trim().toLowerCase();
    if (!t) return [];
    const { rows } = await db.query(
      `SELECT id, name, code, barcode, kiosk_slug, sort_order, active, workflow, assigned_team_id,
              COALESCE(NULLIF(to_jsonb(machines)->>'fab_simplified', '')::int, 0) AS fab_simplified
       FROM machines
       WHERE LOWER(TRIM(code)) = $1 OR LOWER(TRIM(name)) = $1
          OR LOWER(TRIM(kiosk_slug)) = $1 OR LOWER(TRIM(COALESCE(barcode, ''))) = $1
       ORDER BY id`,
      [t]
    );
    return rows;
  }

  /**
   * Everything that still ties a machine to its CURRENT Fabrication workflow. A workflow may only change
   * when this list is empty. Carried-over staging rows (simplified End Shift re-stages its crew with no
   * labor) are NOT blockers: they are released on change.
   */
  async function blockersFor(machineRow, db = pool) {
    const mid = Number(machineRow.id);
    const blockers = [];
    const fab = await compat.listFabAssignmentsForMachine(db, mid);
    for (const s of fab.sessions) {
      blockers.push({
        code: 'open_session',
        message: `Open production session: Tank ${s.tank_number} · Piece ${s.piece_number} (${s.activity_code}, ${s.status}).`,
      });
    }
    for (const w of fab.active_workers) {
      blockers.push({
        code: 'employee_assignment',
        message: `${w.employee_name} is assigned to Tank ${w.tank_number} · Piece ${w.piece_number}.`,
      });
    }
    const dome = await optionalQuery(
      db,
      `SELECT
         (SELECT COUNT(*)::int FROM domes WHERE machine_id = $1 AND deleted_at IS NULL
            AND production_status IN ('in_progress', 'paused')) AS open_domes,
         (SELECT COUNT(*)::int FROM dome_installations WHERE machine_id = $1 AND status = 'in_progress') AS open_installs`,
      [mid]
    );
    if (dome.ok && dome.rows[0] && (dome.rows[0].open_domes > 0 || dome.rows[0].open_installs > 0)) {
      blockers.push({ code: 'dome_install', message: 'A Dome Install is still in progress on this machine.' });
    }
    // A team assigned to this machine TODAY with people still on shift (the hidden internal team is ignored).
    const asg = await optionalQuery(
      db,
      `SELECT m.assigned_team_id, m.assigned_team_day, t.name AS team_name, t.barcode AS team_barcode, t.active AS team_active,
              (SELECT COUNT(*)::int FROM employee_team_memberships x WHERE x.team_id = t.id AND x.left_at IS NULL) AS on_shift
       FROM machines m JOIN teams t ON t.id = m.assigned_team_id
       WHERE m.id = $1`,
      [mid]
    );
    const a = asg.ok ? asg.rows[0] : null;
    if (
      a &&
      String(a.assigned_team_day || '') === localDateString() &&
      Number(a.team_active) &&
      !isInternalFabTeamBarcode(a.team_barcode) &&
      a.on_shift > 0
    ) {
      blockers.push({
        code: 'team_assignment',
        message: `Team ${a.team_name} is still assigned to this machine (${a.on_shift} on shift). Use End Shift first.`,
      });
    }
    return { blockers, carry_over: fab.carry_over_workers.length };
  }

  /** Read-only summary of unfinished work that will continue after a workflow change. */
  async function unfinishedWork(machineRow, db = pool) {
    const mid = Number(machineRow.id);
    const { rows } = await db.query(
      `SELECT tk.tank_number, tk.status AS tank_status,
              COUNT(*) FILTER (WHERE tp.status = 'completed')::int AS pieces_completed,
              COUNT(*) FILTER (WHERE tp.status = 'in_progress')::int AS pieces_in_progress,
              COUNT(*) FILTER (WHERE tp.status = 'pending')::int AS pieces_pending
       FROM tanks tk
       JOIN tank_pieces tp ON tp.tank_id = tk.id
       WHERE tk.id IN (SELECT DISTINCT tank_id FROM machine_sessions WHERE machine_id = $1)
       GROUP BY tk.id, tk.tank_number, tk.status
       HAVING COUNT(*) FILTER (WHERE tp.status <> 'completed') > 0
       ORDER BY tk.tank_number`,
      [mid]
    );
    return rows;
  }

  async function historyCounts(machineRow, db = pool) {
    const mid = Number(machineRow.id);
    const { rows } = await db.query(
      `SELECT (SELECT COUNT(*)::int FROM machine_sessions WHERE machine_id = $1) AS sessions,
              (SELECT COUNT(*)::int FROM machine_sessions WHERE machine_id = $1 AND status IN ('running','stopped')) AS open_sessions`,
      [mid]
    );
    const w = await optionalQuery(db, `SELECT COUNT(*)::int AS n FROM fab_tank_workers WHERE machine_id = $1`, [mid]);
    return { sessions: rows[0].sessions, open_sessions: rows[0].open_sessions, worker_rows: w.ok ? w.rows[0].n : null };
  }

  return { loadMachine, resolveMachine, blockersFor, unfinishedWork, historyCounts, compat };
}

module.exports = {
  FAB_WORKFLOW,
  FAB_WORKFLOW_LABEL,
  CARRY_OVER_SOURCE,
  isWorkflowSelectorEnabled,
  getDefaultFabWorkflow,
  createFabWorkflowAdmin,
};
