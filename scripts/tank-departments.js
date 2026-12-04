'use strict';

/**
 * Tank Manager Dashboard — per-tank department summary (read-only).
 *
 * Derived ONLY from persisted workflow data (no writes, no new statuses stored):
 *   FAB       tank_pieces + machine_sessions (per piece: running / stopped+stop_reason /
 *             finished+end_shift), tanks.fab_completed_at, tanks.status/paused_reason
 *   Assembly  tanks.assembly_*, stage_labor_sessions (ASSEMBLY, incl. LUNCH / END_SHIFT notes),
 *             assembly_kiosk_tanks.status='lunch'
 *   Testing   tanks.requires_test / testing_* , test_attempts (in_progress), tanks.status
 *   QA/QC     tanks.status (ready_for_qa / qa_in_progress / qa_failed), qa_* columns
 *
 * Assembly and Testing are evaluated independently (they may run in parallel on one tank).
 * FAB is evaluated per piece so one working piece never hides another paused piece.
 */

const DEPT = Object.freeze({ FAB: 'fab', ASSEMBLY: 'assembly', TESTING: 'testing', QA: 'qa' });

const DEPT_LABEL = Object.freeze({
  fab: 'FAB',
  assembly: 'Assembly',
  testing: 'Testing',
  qa: 'QA/QC',
});

const STATUS_LABEL = Object.freeze({
  working: 'Working',
  waiting: 'Waiting',
  lunch: 'Lunch',
  downtime: 'Downtime',
  end_shift: 'End Shift',
  paused: 'Paused',
  completed: 'Completed',
  failed: 'Failed',
  rework: 'Rework',
  removed: 'Removed',
});

function normStatus(v) {
  return String(v == null ? '' : v)
    .trim()
    .toLowerCase();
}

function truthy(v) {
  return v === true || v === 1 || v === '1' || v === 't' || v === 'true' || v === 'yes';
}

function toMs(v) {
  if (v == null || v === '') return null;
  const ms = new Date(v).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function assemblyDone(row) {
  if (!row || !row.assembly_completed_at) return false;
  const doneMs = toMs(row.assembly_completed_at);
  const restoredMs = toMs(row.assembly_restored_at);
  return restoredMs == null || doneMs == null || restoredMs < doneMs;
}

function entry(code, status, extra = {}) {
  return {
    code,
    label: DEPT_LABEL[code],
    status,
    status_label: STATUS_LABEL[status] || status,
    ...extra,
  };
}

function fabPieceStatus({ piece, session, tank, endShiftTank }) {
  const inRework = normStatus(tank.status) === 'rework_required';
  // Rework reopens FAB: earlier piece completion no longer means FAB is finished.
  if (!inRework && piece && normStatus(piece.status) === 'completed') return 'completed';
  if (session) {
    const st = normStatus(session.status);
    const reason = normStatus(session.stop_reason);
    if (st === 'running') return 'working';
    if (st === 'stopped') {
      if (reason === 'lunch' || reason === 'break') return 'lunch';
      if (reason === 'downtime') return 'downtime';
      return 'paused';
    }
    // finished
    if (reason === 'end_shift') return 'end_shift';
  }
  if (endShiftTank) return 'end_shift';
  if (inRework) return 'rework';
  return 'waiting';
}

function buildFab(tank, pieces, sessionsByPiece) {
  const status = normStatus(tank.status);
  const pieceCount = Math.max(1, Number(tank.piece_count) || 1, ...pieces.map((p) => Number(p.piece_number) || 0));
  const pieceMap = new Map(pieces.map((p) => [Number(p.piece_number), p]));
  const current = Number(tank.current_piece_number) || 1;
  const endShiftTank = status === 'paused' && normStatus(tank.paused_reason) === 'end_shift';
  const list = [];
  for (let n = 1; n <= pieceCount; n += 1) {
    const piece = pieceMap.get(n) || null;
    const session = sessionsByPiece.get(n) || null;
    const open = session && (normStatus(session.status) === 'running' || normStatus(session.status) === 'stopped');
    // Legacy tank-level End Shift only applies to the piece that was in progress.
    const pieceInProgress = piece && normStatus(piece.status) === 'in_progress';
    const legacyEnd = endShiftTank && !open && (pieceInProgress || n === current);
    list.push({
      piece_number: n,
      status: fabPieceStatus({ piece, session, tank, endShiftTank: legacyEnd }),
    });
  }
  // Progress counts persisted piece completion only.
  const completedCount = list.filter((p) => {
    const row = pieceMap.get(p.piece_number);
    return row && normStatus(row.status) === 'completed';
  }).length;
  return entry(DEPT.FAB, aggregateFabStatus(list.map((p) => p.status)), {
    completed_count: completedCount,
    piece_count: pieceCount,
  });
}

/**
 * One FAB status per tank (individual pieces stay in View Report):
 *   Working if any piece is actively producing; otherwise a single shared pause reason
 *   (Lunch / Downtime / End Shift); differing pause reasons → Paused; no pause reasons → Waiting.
 */
function aggregateFabStatus(pieceStatuses) {
  if (pieceStatuses.includes('working')) return 'working';
  const open = pieceStatuses.filter((s) => s !== 'completed');
  if (!open.length) return 'completed';
  const reasons = new Set(open.filter((s) => ['lunch', 'downtime', 'paused', 'end_shift'].includes(s)));
  if (reasons.size > 1) return 'paused';
  if (reasons.size === 1) return Array.from(reasons)[0];
  if (open.includes('rework')) return 'rework';
  return 'waiting';
}

function buildAssembly(tank, ctx) {
  if (assemblyDone(tank)) return entry(DEPT.ASSEMBLY, 'completed');
  const st = normStatus(tank.status);
  if (st === 'removed_from_assembly') return entry(DEPT.ASSEMBLY, 'removed');
  const latest = ctx.assemblySession || null;
  if (latest && normStatus(latest.status) === 'active') return entry(DEPT.ASSEMBLY, 'working');
  const confirmed = tank.assembly_started_at != null;
  if (!confirmed) return entry(DEPT.ASSEMBLY, 'waiting');
  if (ctx.kioskLunch) return entry(DEPT.ASSEMBLY, 'lunch');
  if (latest && normStatus(latest.status) === 'stopped') {
    const notes = String(latest.notes || '')
      .trim()
      .toUpperCase();
    if (notes.startsWith('LUNCH')) return entry(DEPT.ASSEMBLY, 'lunch');
    if (notes.startsWith('END_SHIFT')) return entry(DEPT.ASSEMBLY, 'end_shift');
    return entry(DEPT.ASSEMBLY, 'paused');
  }
  return entry(DEPT.ASSEMBLY, 'waiting');
}

function buildTesting(tank, ctx) {
  if (tank.testing_completed_at) return entry(DEPT.TESTING, 'completed');
  const st = normStatus(tank.status);
  if (st === 'testing_failed') return entry(DEPT.TESTING, 'failed');
  if (ctx.testingOpen || st === 'testing_in_progress' || tank.testing_started_at) {
    return entry(DEPT.TESTING, 'working');
  }
  return entry(DEPT.TESTING, 'waiting');
}

function buildQa(tank) {
  const st = normStatus(tank.status);
  if (st === 'qa_in_progress') return entry(DEPT.QA, 'working');
  if (st === 'qa_failed') return entry(DEPT.QA, 'failed');
  if (st === 'ready_for_qa') return entry(DEPT.QA, 'waiting');
  if (tank.qa_completed_at && normStatus(tank.qa_result) === 'pass') return entry(DEPT.QA, 'completed');
  return null;
}

/**
 * Dome Install belongs to Fabrication — it is not a lifecycle stage. These legacy tanks.status
 * values only existed because the old flow parked tanks "waiting for a dome"; they must never be
 * displayed as the lifecycle status (the raw column is left untouched for workflow rules).
 */
const LEGACY_DOME_STATUSES = new Set([
  'ready_for_dome_install',
  'ready_for_final_completion',
  'dome_installed',
  'ready_to_ship',
  'final_ready',
]);

function allPiecesCompleted(tank, pieceRows) {
  const total = Math.max(1, Number(tank.piece_count) || 1);
  if (!pieceRows || !pieceRows.length) return true;
  return (
    pieceRows.filter((p) => Number(p.piece_number) <= total && normStatus(p.status) === 'completed').length >= total
  );
}

/**
 * Lifecycle status key to DISPLAY for a legacy dome-status tank, derived from the actual
 * FAB / Assembly / Testing / QA records. Returns null for every other tank (raw status is shown).
 * Keys reuse existing lifecycle keys, plus 'ready_to_complete' (QA passed, awaiting Complete Tank).
 */
function deriveLifecycleStatus(tank, ctx = {}) {
  const st = normStatus(tank.status);
  if (!LEGACY_DOME_STATUSES.has(st)) return null;
  // Readiness comes from the actual FAB / Assembly / Testing / QA records, never from the dome.
  if (evaluateCompletionReadiness(tank, ctx.pieces).ready) return 'ready_to_complete';
  if (normStatus(tank.qa_result) === 'fail') return 'qa_failed';
  const fabDone = tank.fab_completed_at != null && allPiecesCompleted(tank, ctx.pieces);
  if (!fabDone) return 'active';
  const requiresTest = truthy(tank.requires_test);
  const testDone = !requiresTest || Boolean(tank.testing_completed_at);
  const testingOpen = Boolean(ctx.testingOpen || tank.testing_started_at);
  if (!assemblyDone(tank)) {
    if (tank.assembly_started_at) return 'assembly_in_progress';
    if (requiresTest && !testDone && testingOpen) return 'testing_in_progress';
    return 'ready_for_assembly';
  }
  if (!testDone) return testingOpen ? 'testing_in_progress' : 'ready_for_testing';
  if (tank.qa_started_at && !tank.qa_completed_at) return 'qa_in_progress';
  return 'ready_for_qa';
}

const COMPLETION_BLOCKER_TEXT = Object.freeze({
  tank_deleted: 'Tank is in Trash.',
  fab_incomplete: 'FAB is not complete (every piece must be completed and Tank Complete recorded).',
  assembly_incomplete: 'Assembly is not complete.',
  testing_incomplete: 'Required Testing is not complete.',
  qa_not_passed: 'QA/QC has not passed.',
});

/** Open pipeline statuses: a stage is still (or again) open even if older timestamps exist. */
const OPEN_STAGE_STATUS = Object.freeze({
  rework_required: 'fab_incomplete',
  ready_for_assembly: 'assembly_incomplete',
  assembly_in_progress: 'assembly_incomplete',
  removed_from_assembly: 'assembly_incomplete',
  ready_for_testing: 'testing_incomplete',
  testing_in_progress: 'testing_incomplete',
  testing_failed: 'testing_incomplete',
  ready_for_qa: 'qa_not_passed',
  qa_in_progress: 'qa_not_passed',
  qa_failed: 'qa_not_passed',
});

/**
 * Manager "Complete Tank" readiness, derived ONLY from the actual FAB / Assembly / Testing / QA
 * records. Dome Install belongs to FAB and is NOT a requirement: a missing (or pending) dome never
 * blocks completion, and the legacy ready_for_dome_install / dome_installed statuses carry no
 * weight of their own — they only identify historical (pre Dome-in-FAB) tanks.
 *
 *   FAB       every piece completed, fab_completed_at recorded, not in FAB rework
 *   Assembly  assembly_completed_at recorded (and not restored to Assembly afterwards)
 *   Testing   testing_completed_at recorded when requires_test; not testing_failed
 *   QA/QC     qa_result = PASS and no QA stage still open
 *
 * Backward compatibility: a legacy-status tank with a recorded QA PASS may lack the older
 * fab_completed_at / assembly_completed_at timestamps (QA PASS can only be recorded after both),
 * so those two timestamps alone are not demanded for it. Testing, QA PASS and piece completion
 * are always checked.
 *
 * @returns {{ready:boolean, already_completed:boolean, blockers:{code:string,message:string}[]}}
 */
function evaluateCompletionReadiness(tank, pieceRows) {
  const status = normStatus(tank && tank.status).replace(/[\s-]+/g, '_');
  const blockers = [];
  const add = (code) => {
    if (!blockers.some((b) => b.code === code)) {
      blockers.push({ code, message: COMPLETION_BLOCKER_TEXT[code] || code });
    }
  };
  if (!tank) return { ready: false, already_completed: false, blockers: [] };
  if (tank.deleted_at) {
    add('tank_deleted');
    return { ready: false, already_completed: false, blockers };
  }
  if (status === 'archived' || status === 'completed') {
    return { ready: false, already_completed: true, blockers: [] };
  }
  const qaPass = normStatus(tank.qa_result) === 'pass';
  const legacyQaPass = LEGACY_DOME_STATUSES.has(status) && qaPass;

  if (
    status === 'rework_required' ||
    !allPiecesCompleted(tank, pieceRows) ||
    (tank.fab_completed_at == null && !legacyQaPass)
  ) {
    add('fab_incomplete');
  }
  if (!assemblyDone(tank) && !legacyQaPass) add('assembly_incomplete');
  if (truthy(tank.requires_test) && (!tank.testing_completed_at || status === 'testing_failed')) {
    add('testing_incomplete');
  }
  if (!qaPass) add('qa_not_passed');
  if (OPEN_STAGE_STATUS[status]) add(OPEN_STAGE_STATUS[status]);

  return { ready: blockers.length === 0, already_completed: false, blockers };
}

/**
 * Pure derivation for one tank (exported for unit testing).
 * ctx: { pieces, sessionsByPiece, assemblySession, kioskLunch, testingOpen }
 */
function deriveTankDepartments(tank, ctx = {}) {
  const status = normStatus(tank.status);
  if (status === 'archived' || status === 'completed' || tank.deleted_at) return [];
  // Legacy dome status with a recorded QA PASS: QA/QC is the last department touched; the
  // dome status itself never creates or hides a department.
  const pieceRows = ctx.pieces || [];
  if (LEGACY_DOME_STATUSES.has(status) && evaluateCompletionReadiness(tank, pieceRows).ready) {
    return [entry(DEPT.QA, 'completed')];
  }
  const requiresTest = truthy(tank.requires_test);
  const piecesDone = allPiecesCompleted(tank, pieceRows);
  // Hand-off to Assembly/Testing/QA only after FAB completion AND every piece is completed.
  const fabDone = tank.fab_completed_at != null && status !== 'rework_required' && piecesDone;
  const out = [];
  const full = {
    pieces: pieceRows,
    sessionsByPiece: ctx.sessionsByPiece || new Map(),
    assemblySession: ctx.assemblySession || null,
    kioskLunch: Boolean(ctx.kioskLunch),
    testingOpen: Boolean(ctx.testingOpen),
  };

  if (!fabDone) {
    out.push(buildFab(tank, full.pieces, full.sessionsByPiece));
    return out;
  }

  const asm = buildAssembly(tank, full);
  const testing = requiresTest ? buildTesting(tank, full) : null;
  const asmDone = asm.status === 'completed';
  const testDone = !testing || testing.status === 'completed';

  if (!asmDone || (testing && !testDone)) {
    // Keep a finished side visible while the other side is still open.
    out.push(asm);
    if (testing) out.push(testing);
    return out;
  }

  // Legacy post-QA dome/final statuses fall through with no active department.
  const qa = buildQa(tank);
  if (qa) out.push(qa);
  return out;
}

function createTankDepartments(pool) {
  async function safeRows(sql, params) {
    try {
      const { rows } = await pool.query(sql, params);
      return rows;
    } catch (_err) {
      return [];
    }
  }

  /** @returns {Promise<Map<number, {departments: object[], codes: string[]}>>} */
  async function tankDepartmentSummaries(tankIds) {
    const ids = Array.from(
      new Set((tankIds || []).map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0))
    );
    const map = new Map();
    if (!ids.length) return map;

    const tanks = await safeRows(
      `SELECT id, status, paused_reason, piece_count, current_piece_number, requires_test,
              fab_completed_at, assembly_started_at, assembly_completed_at, assembly_restored_at,
              testing_started_at, testing_completed_at, qa_started_at, qa_completed_at, qa_result,
              deleted_at
       FROM tanks WHERE id = ANY($1::bigint[])`,
      [ids]
    );
    const pieceRows = await safeRows(
      `SELECT tank_id, piece_number, status FROM tank_pieces WHERE tank_id = ANY($1::bigint[])`,
      [ids]
    );
    const sessionRows = await safeRows(
      `SELECT DISTINCT ON (tank_id, COALESCE(piece_number, 1))
              tank_id, COALESCE(piece_number, 1) AS piece_number, status, stop_reason
       FROM machine_sessions
       WHERE tank_id = ANY($1::bigint[])
         AND UPPER(COALESCE(activity_code, '')) <> 'DOME_INSTALL'
       ORDER BY tank_id, COALESCE(piece_number, 1),
                CASE status WHEN 'running' THEN 0 WHEN 'stopped' THEN 1 ELSE 2 END,
                id DESC`,
      [ids]
    );
    const asmRows = await safeRows(
      `SELECT DISTINCT ON (tank_id) tank_id, status, COALESCE(notes, '') AS notes
       FROM stage_labor_sessions
       WHERE tank_id = ANY($1::bigint[]) AND UPPER(COALESCE(stage, '')) = 'ASSEMBLY'
       ORDER BY tank_id, (status = 'active') DESC, COALESCE(ended_at, started_at) DESC, id DESC`,
      [ids]
    );
    const lunchRows = await safeRows(
      `SELECT DISTINCT tank_id FROM assembly_kiosk_tanks
       WHERE tank_id = ANY($1::bigint[]) AND left_at IS NULL AND status = 'lunch'`,
      [ids]
    );
    const testRows = await safeRows(
      `SELECT DISTINCT tank_id FROM test_attempts
       WHERE tank_id = ANY($1::bigint[])
         AND UPPER(TRIM(COALESCE(test_type, ''))) IN ('TESTING', 'VACUUM', 'BRINE')
         AND LOWER(TRIM(COALESCE(attempt_status, ''))) = 'in_progress'`,
      [ids]
    );

    const piecesBy = new Map();
    for (const r of pieceRows) {
      const k = Number(r.tank_id);
      if (!piecesBy.has(k)) piecesBy.set(k, []);
      piecesBy.get(k).push(r);
    }
    const sessBy = new Map();
    for (const r of sessionRows) {
      const k = Number(r.tank_id);
      if (!sessBy.has(k)) sessBy.set(k, new Map());
      sessBy.get(k).set(Number(r.piece_number), r);
    }
    const asmBy = new Map(asmRows.map((r) => [Number(r.tank_id), r]));
    const lunchSet = new Set(lunchRows.map((r) => Number(r.tank_id)));
    const testSet = new Set(testRows.map((r) => Number(r.tank_id)));

    for (const tank of tanks) {
      const id = Number(tank.id);
      const departments = deriveTankDepartments(tank, {
        pieces: piecesBy.get(id) || [],
        sessionsByPiece: sessBy.get(id) || new Map(),
        assemblySession: asmBy.get(id) || null,
        kioskLunch: lunchSet.has(id),
        testingOpen: testSet.has(id),
      });
      const displayStatus = deriveLifecycleStatus(tank, {
        pieces: piecesBy.get(id) || [],
        testingOpen: testSet.has(id),
      });
      const completion = evaluateCompletionReadiness(tank, piecesBy.get(id) || []);
      map.set(id, {
        departments,
        codes: departments.map((d) => d.code),
        display_status: displayStatus,
        can_complete: completion.ready,
        completion_blockers: completion.blockers,
      });
    }
    return map;
  }

  return { tankDepartmentSummaries };
}

module.exports = {
  createTankDepartments,
  deriveTankDepartments,
  deriveLifecycleStatus,
  evaluateCompletionReadiness,
  LEGACY_DOME_STATUSES,
  DEPT,
  STATUS_LABEL,
};
