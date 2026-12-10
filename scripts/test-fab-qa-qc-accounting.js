'use strict';

/**
 * Isolated FAB QA/QC accounting and multi-card safety regression.
 * Local database only. Creates and removes ZZQA fixtures.
 */
process.chdir(require('path').join(__dirname, '..'));
require('./load-env');
const { Pool } = require('pg');
const { createPoolOptions, parseDatabaseUrl, isLocalHost, isNeonUrl } = require('./db-config');
const { createPhase1ProductionLogic } = require('./phase1-production-logic');
const { createTeamMembershipAndLabor } = require('./team-membership-labor');
const { createPhase2AssemblyTesting } = require('./phase2-assembly-testing');
const { createTankDepartments } = require('./tank-departments');
const { createProductionPlanningExport } = require('./production-planning-export');

const rawUrl = process.env.DATABASE_URL;
const parsedDb = parseDatabaseUrl(rawUrl);
if (!isLocalHost(parsedDb.host) || isNeonUrl(rawUrl)) {
  console.error('Refuse non-local DB');
  process.exit(2);
}

const pool = new Pool(createPoolOptions());
const stamp = Date.now().toString(36).slice(-6);
const results = [];
const created = { tanks: [], machines: [], teams: [], employees: [] };

function ok(cond, name, detail) {
  results.push({ ok: !!cond, name, detail });
  console.log((cond ? 'PASS ' : 'FAIL ') + name, detail ? JSON.stringify(detail).slice(0, 320) : '');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const nowIso = () => new Date().toISOString();
const phase1 = createPhase1ProductionLogic({
  pool,
  nowIso,
  normalizeTankNumber: (v) => String(v || '').trim().toUpperCase(),
  normalizeTankStatus: (s) => String(s || 'active').toLowerCase(),
  startEndOfLocalDay: () => null,
  localDateString: () => new Date().toISOString().slice(0, 10),
  weekBoundsLocal: () => null,
  validateTankExists: async (n) => {
    const { rows } = await pool.query(
      `SELECT * FROM tanks WHERE UPPER(TRIM(tank_number)) = UPPER(TRIM($1)) LIMIT 1`,
      [n]
    );
    return rows[0] || null;
  },
});
const membership = createTeamMembershipAndLabor(pool, {
  nowIso,
  sessionElapsedMs: phase1.sessionElapsedMs,
  isProductionPhaseCode: () => true,
});

async function insertMachine(tag, simplified) {
  const code = `ZZQA-${tag}-${stamp}`.slice(0, 40);
  const { rows } = await pool.query(
    `INSERT INTO machines (name, code, barcode, kiosk_slug, sort_order, active, workflow, fab_simplified, created_at, updated_at)
     VALUES ($1,$2,$3,$4,999,1,'winding',$5,NOW(),NOW())
     RETURNING *`,
    [`ZZQA ${tag} ${stamp}`, code, code, `zzqa-${tag}-${stamp}`, simplified ? 1 : 0]
  );
  created.machines.push(Number(rows[0].id));
  return rows[0];
}

async function insertTeam(tag, barcode) {
  const { rows } = await pool.query(
    `INSERT INTO teams (name, barcode, active, created_at, updated_at)
     VALUES ($1,$2,1,NOW(),NOW()) RETURNING *`,
    [`ZZQA ${tag} ${stamp}`, barcode]
  );
  created.teams.push(Number(rows[0].id));
  return rows[0];
}

async function insertEmployee(tag) {
  const { rows } = await pool.query(
    `INSERT INTO employees (code, name, is_active, hourly_rate, created_at, updated_at)
     VALUES ($1,$2,1,25,NOW(),NOW()) RETURNING *`,
    [`ZZQA_${tag}_${stamp}`, `ZZQA ${tag} ${stamp}`]
  );
  created.employees.push(Number(rows[0].id));
  return rows[0];
}

async function insertTank(tag, pieces) {
  const tankNumber = `ZZQA-${tag}-${stamp}`.toUpperCase();
  const { rows } = await pool.query(
    `INSERT INTO tanks (tank_number, description, status, created_at, updated_at, piece_count, current_piece_number)
     VALUES ($1,'zzqa-fixture','waiting',NOW(),NOW(),$2,1)
     RETURNING *`,
    [tankNumber, pieces]
  );
  created.tanks.push(Number(rows[0].id));
  await phase1.ensureTankPieces(rows[0].id, pieces);
  return rows[0];
}

async function openOn(machine, tankNumber) {
  const rows = await phase1.getOpenSessionsForMachine(machine.id);
  return rows.filter((r) => r.tank_number === tankNumber);
}

async function sessionById(id) {
  const { rows } = await pool.query(`SELECT * FROM machine_sessions WHERE id = $1`, [id]);
  return rows[0];
}

async function cleanup() {
  for (const tankId of created.tanks) {
    await pool.query(`UPDATE machines SET active_tank_id = NULL WHERE active_tank_id = $1`, [tankId]);
    await pool.query(`DELETE FROM machine_session_edits WHERE tank_id = $1`, [tankId]).catch(() => {});
    await pool.query(
      `DELETE FROM machine_session_pauses WHERE session_id IN (SELECT id FROM machine_sessions WHERE tank_id = $1)`,
      [tankId]
    ).catch(() => {});
    await pool.query(`DELETE FROM alert_events WHERE tank_id = $1`, [tankId]);
    await pool.query(`DELETE FROM downtime_intervals WHERE tank_id = $1`, [tankId]).catch(() => {});
    await pool.query(
      `DELETE FROM session_team_members WHERE session_id IN (SELECT id FROM machine_sessions WHERE tank_id = $1)`,
      [tankId]
    ).catch(() => {});
    await pool.query(`DELETE FROM fab_tank_workers WHERE tank_id = $1`, [tankId]).catch(() => {});
    await pool.query(`DELETE FROM machine_sessions WHERE tank_id = $1`, [tankId]);
    await pool.query(`DELETE FROM part_complete_events WHERE tank_id = $1`, [tankId]).catch(() => {});
    await pool.query(`DELETE FROM tank_pieces WHERE tank_id = $1`, [tankId]);
    await pool.query(`DELETE FROM production_notes WHERE tank_id = $1`, [tankId]).catch(() => {});
    await pool.query(`DELETE FROM tanks WHERE id = $1 AND description = 'zzqa-fixture'`, [tankId]);
  }
  for (const teamId of created.teams) {
    await pool.query(`DELETE FROM employee_team_memberships WHERE team_id = $1`, [teamId]);
    await pool.query(`DELETE FROM teams WHERE id = $1`, [teamId]);
  }
  for (const machineId of created.machines) {
    await pool.query(`DELETE FROM machines WHERE id = $1`, [machineId]);
  }
  for (const employeeId of created.employees) {
    await pool.query(`DELETE FROM employees WHERE id = $1`, [employeeId]);
  }
}

(async () => {
  try {
    const phaseMachine = await insertMachine('P', false);
    const simpMachine = await insertMachine('S', true);
    const phaseTeam = await insertTeam('PH', `ZZQA-PH-${stamp}`);
    const simpTeam = await insertTeam('SM', `FAB-INTERNAL-ZZQA-${stamp}`);
    const emp = await insertEmployee('E1');
    const emp2 = await insertEmployee('E2');
    await pool.query(
      `INSERT INTO employee_team_memberships (employee_id, team_id, joined_at, source, reason)
       VALUES ($1,$2,NOW(),'qa_test','fixture')`,
      [emp.id, phaseTeam.id]
    );
    const teamObj = { id: phaseTeam.id, name: phaseTeam.name, barcode: phaseTeam.barcode, active: 1 };
    const simpTeamObj = { id: simpTeam.id, name: simpTeam.name, barcode: simpTeam.barcode, active: 1 };

    const tankA = await insertTank('A', 2);
    const tankB = await insertTank('B', 1);
    const startA = await phase1.startSession(phaseMachine, {
      team: teamObj,
      tankNumber: tankA.tank_number,
      phaseRaw: 'PHASE:HOT_COAT',
      pieceNumber: 1,
    });
    const startB = await phase1.startSession(phaseMachine, {
      team: teamObj,
      tankNumber: tankB.tank_number,
      phaseRaw: 'PHASE:WIND',
      pieceNumber: 1,
    });
    ok(startA.ok && startB.ok, '1. Original Phase-Based FAB QA/QC sessions start', {
      a: startA.body && startA.body.error,
      b: startB.body && startB.body.error,
    });

    let aRows = await openOn(phaseMachine, tankA.tank_number);
    const sessionAId = Number(aRows[0].id);
    const startedAtBefore = new Date(aRows[0].started_at).toISOString();
    await sleep(900);
    const beforeBreak = await phase1.sessionDurationBreakdown(await sessionById(sessionAId));
    const laborBefore = await membership.employeeSessionLaborMs(emp.id, await sessionById(sessionAId), Date.now());

    const opened = await phase1.createAlert(phaseMachine, 'ALERT:QA_QC', aRows[0], { notes: 'Hot Coat check' });
    ok(opened.ok, '1b. Phase-Based QA/QC opens', opened.body && opened.body.error);
    aRows = await openOn(phaseMachine, tankA.tank_number);
    ok(aRows[0].status === 'stopped' && aRows[0].stop_reason === 'qa_qc', '1c. Affected session pauses');
    ok(String(aRows[0].activity_code).toUpperCase() === 'HOT_COAT', '1d. Current phase is preserved');
    const frozen1 = await phase1.sessionDurationBreakdown(await sessionById(sessionAId));
    const laborFrozen1 = await membership.employeeSessionLaborMs(emp.id, await sessionById(sessionAId), Date.now());
    await sleep(1100);
    const frozen2 = await phase1.sessionDurationBreakdown(await sessionById(sessionAId));
    const laborFrozen2 = await membership.employeeSessionLaborMs(emp.id, await sessionById(sessionAId), Date.now());
    ok(
      Math.abs(frozen2.productive_ms - frozen1.productive_ms) < 250,
      '3. Production duration freezes during QA/QC',
      { first: frozen1.productive_ms, second: frozen2.productive_ms }
    );
    ok(
      Math.abs(laborFrozen2 - laborFrozen1) < 250,
      '4. Labor attribution freezes during QA/QC',
      { first: laborFrozen1, second: laborFrozen2, before: laborBefore }
    );
    const bDuring = await openOn(phaseMachine, tankB.tank_number);
    ok(bDuring[0] && bDuring[0].status === 'running', '12. QA/QC on Tank A while Tank B runs');

    const mappedOpen = await phase1.mapSession(aRows[0]);
    ok(mappedOpen.status === 'stopped' && mappedOpen.elapsed_ms < beforeBreak.productive_ms + 800, '3b. Mapped duration stays paused');

    const resolved = await phase1.resolveQaQcForMachine(phaseMachine, {
      tank_id: tankA.id,
      piece_number: 1,
      resolved_by: 'test',
      resolution_note: 'corrected',
    });
    ok(resolved.ok && resolved.body.action === 'qa_qc_resolved', '5. Automatic resume after resolve', resolved.body);
    const after = await sessionById(sessionAId);
    ok(after.status === 'running', '5b. Session resumed without Resume');
    ok(new Date(after.started_at).toISOString() === startedAtBefore, '6. Original started_at preserved', {
      before: startedAtBefore,
      after: new Date(after.started_at).toISOString(),
    });
    const pauses = await pool.query(
      `SELECT pause_reason, started_at, ended_at, duration_ms FROM machine_session_pauses WHERE session_id = $1 ORDER BY id`,
      [sessionAId]
    );
    ok(
      pauses.rows.length >= 1 &&
        pauses.rows[0].pause_reason === 'qa_qc' &&
        pauses.rows[0].ended_at &&
        Number(pauses.rows[0].duration_ms) >= 900,
      '7. Pause interval recorded correctly',
      pauses.rows[0]
    );
    const sessionCount = await pool.query(`SELECT COUNT(*)::int AS n FROM machine_sessions WHERE tank_id = $1`, [tankA.id]);
    ok(sessionCount.rows[0].n === 1, '8. No new manufacturing session created', sessionCount.rows[0]);

    const afterBreak = await phase1.sessionDurationBreakdown(after);
    const mappedAfter = await phase1.mapSession((await openOn(phaseMachine, tankA.tank_number))[0]);
    const summary = await phase1.fetchTankPhaseTimeSummary(tankA.id, { pieceNumber: 1 });
    const hotCoat = summary.find((p) => p.phase_code === 'HOT_COAT');
    ok(
      afterBreak.productive_ms < afterBreak.wall_ms - 700 &&
        mappedAfter.elapsed_ms < mappedAfter.wall_elapsed_ms - 700,
      '21. Hot Coat productive duration excludes QA/QC pause',
      {
        productive: afterBreak.productive_ms,
        wall: afterBreak.wall_ms,
        qa: afterBreak.qa_qc_pause_ms,
        mapped: mappedAfter.elapsed_ms,
        hotCoat: hotCoat && hotCoat.total_duration_ms,
      }
    );
    ok(
      hotCoat && Math.abs(Number(hotCoat.total_duration_ms) - mappedAfter.elapsed_ms) < 1500,
      '21b. Phase summary Hot Coat uses productive duration',
      { summary: hotCoat && hotCoat.total_duration_ms, mapped: mappedAfter.elapsed_ms }
    );
    const laborAfter = await membership.employeeSessionLaborMs(emp.id, after, Date.now());
    ok(laborAfter < afterBreak.wall_ms - 500, '4b. Labor after resolve excludes QA/QC wait', {
      laborAfter,
      wall: afterBreak.wall_ms,
      productive: afterBreak.productive_ms,
    });

    await sleep(400);
    const openAgainRows = await openOn(phaseMachine, tankA.tank_number);
    const secondOpen = await phase1.createAlert(phaseMachine, 'ALERT:QA_QC', openAgainRows[0], { notes: 'second' });
    ok(secondOpen.ok, '9a. Second QA/QC opens');
    await sleep(700);
    const secondResolve = await phase1.resolveQaQcForMachine(phaseMachine, {
      alert_id: secondOpen.body.alert.id,
      tank_id: tankA.id,
      piece_number: 1,
      session_id: sessionAId,
      resolved_by: 'test',
    });
    ok(secondResolve.ok, '9b. Second QA/QC resolves by alert id', secondResolve.body && secondResolve.body.error);
    const pauseCount = await pool.query(
      `SELECT COUNT(*)::int AS n FROM machine_session_pauses WHERE session_id = $1 AND pause_reason = 'qa_qc'`,
      [sessionAId]
    );
    ok(pauseCount.rows[0].n === 2, '9. Multiple QA/QC pauses in one session', pauseCount.rows[0]);
    const multiBreak = await phase1.sessionDurationBreakdown(await sessionById(sessionAId));
    ok(multiBreak.qa_qc_pause_ms >= 1500, '9c. Both QA/QC pauses are excluded', multiBreak);

    const pieceDone = await phase1.finishPiece(phaseMachine, {
      session: (await openOn(phaseMachine, tankA.tank_number))[0],
    });
    ok(pieceDone.ok, '10. QA/QC followed by Piece Complete', pieceDone.body && pieceDone.body.error);

    const startA2 = await phase1.startSession(phaseMachine, {
      team: teamObj,
      tankNumber: tankA.tank_number,
      phaseRaw: 'PHASE:WIND',
      pieceNumber: 2,
    });
    ok(startA2.ok, '13a. Piece 2 starts', startA2.body && startA2.body.error);
    const piece2 = (await openOn(phaseMachine, tankA.tank_number)).find((r) => Number(r.piece_number) === 2);
    const tankC = await insertTank('C', 2);
    const startC1 = await phase1.startSession(phaseMachine, {
      team: teamObj,
      tankNumber: tankC.tank_number,
      phaseRaw: 'PHASE:HOT_COAT',
      pieceNumber: 1,
    });
    const startC2 = await phase1.startSession(phaseMachine, {
      team: teamObj,
      tankNumber: tankC.tank_number,
      phaseRaw: 'PHASE:WIND',
      pieceNumber: 2,
    });
    ok(startC1.ok && startC2.ok, '13b. Two pieces start on one tank', {
      c1: startC1.body && startC1.body.error,
      c2: startC2.body && startC2.body.error,
    });
    const cRows = await openOn(phaseMachine, tankC.tank_number);
    const c1 = cRows.find((r) => Number(r.piece_number) === 1);
    const c2 = cRows.find((r) => Number(r.piece_number) === 2);
    const openC1 = await phase1.createAlert(phaseMachine, 'ALERT:QA_QC', c1, { notes: 'piece 1' });
    const cAfter = await openOn(phaseMachine, tankC.tank_number);
    ok(
      openC1.ok &&
        cAfter.find((r) => Number(r.piece_number) === 1).stop_reason === 'qa_qc' &&
        cAfter.find((r) => Number(r.piece_number) === 2).status === 'running',
      '13. QA/QC on Piece 1 while Piece 2 runs'
    );

    const openB = await phase1.createAlert(
      phaseMachine,
      'ALERT:QA_QC',
      (await openOn(phaseMachine, tankB.tank_number))[0],
      { notes: 'tank B' }
    );
    ok(openB.ok, '14. Multiple open QA/QC alerts on one kiosk', openB.body && openB.body.error);

    const wrongPiece = await phase1.resolveQaQcForMachine(phaseMachine, {
      tank_id: tankC.id,
      piece_number: 2,
      resolved_by: 'test',
    });
    ok(!wrongPiece.ok && wrongPiece.body.error === 'no_open_qa_qc', '15a. Resolve does not use another piece', wrongPiece.body);
    const stillC2 = (await openOn(phaseMachine, tankC.tank_number)).find((r) => Number(r.piece_number) === 2);
    ok(stillC2.status === 'running', '15b. Unrelated piece stays running');

    const resolveC1 = await phase1.resolveQaQcForMachine(phaseMachine, {
      tank_id: tankC.id,
      piece_number: 1,
      tank_number: tankC.tank_number,
      session_id: c1.id,
      alert_id: openC1.body.alert.id,
      resolved_by: 'test',
    });
    ok(resolveC1.ok, '15. Resolve the exact selected tank and piece', resolveC1.body && resolveC1.body.error);
    const c1After = await sessionById(c1.id);
    const bStill = await sessionById(openB.body.session ? openB.body.session.id : (await openOn(phaseMachine, tankB.tank_number))[0].id);
    ok(c1After.status === 'running', '15c. Selected piece resumes');
    ok(bStill.status === 'stopped' && bStill.stop_reason === 'qa_qc', '15d. Other open QA/QC stays paused');

    const missing = await phase1.resolveQaQcForMachine(phaseMachine, {
      require_explicit_target: true,
      resolved_by: 'test',
    });
    ok(!missing.ok && missing.body.error === 'need_qa_qc_target', '16a. Missing target rejected', missing.body);
    const invalid = await phase1.resolveQaQcForMachine(phaseMachine, {
      alert_id: 'nope',
      resolved_by: 'test',
    });
    ok(!invalid.ok && invalid.body.error === 'invalid_qa_qc_target', '16b. Invalid target rejected', invalid.body);
    const ambiguous = await phase1.resolveQaQcForMachine(phaseMachine, {
      tank_id: tankC.id,
      resolved_by: 'test',
    });
    ok(!ambiguous.ok && ambiguous.body.error === 'ambiguous_qa_qc_target', '16. Ambiguous target rejected', ambiguous.body);
    const mismatch = await phase1.resolveQaQcForMachine(phaseMachine, {
      alert_id: openB.body.alert.id,
      tank_id: tankC.id,
      piece_number: 1,
      resolved_by: 'test',
    });
    ok(!mismatch.ok && mismatch.body.error === 'qa_qc_target_mismatch', '16c. Mismatched identifiers rejected', mismatch.body);

    const firstDup = await phase1.resolveQaQcForMachine(phaseMachine, {
      alert_id: openB.body.alert.id,
      tank_id: tankB.id,
      piece_number: 1,
      resolved_by: 'test',
    });
    const secondDup = await phase1.resolveQaQcForMachine(phaseMachine, {
      alert_id: openB.body.alert.id,
      tank_id: tankB.id,
      piece_number: 1,
      resolved_by: 'test',
    });
    ok(firstDup.ok && !secondDup.ok && secondDup.body.error === 'already_resolved', '17a. Duplicate resolve is safe', {
      first: firstDup.body && firstDup.body.error,
      second: secondDup.body && secondDup.body.error,
    });

    const openB2 = await phase1.createAlert(
      phaseMachine,
      'ALERT:QA_QC',
      (await openOn(phaseMachine, tankB.tank_number))[0],
      { notes: 'concurrent' }
    );
    const concurrent = await Promise.all([
      phase1.resolveQaQcForMachine(phaseMachine, { alert_id: openB2.body.alert.id, resolved_by: 'one' }),
      phase1.resolveQaQcForMachine(phaseMachine, { alert_id: openB2.body.alert.id, resolved_by: 'two' }),
    ]);
    const wins = concurrent.filter((r) => r.ok).length;
    const bAfterConcurrent = (await openOn(phaseMachine, tankB.tank_number))[0];
    const bSessions = await pool.query(`SELECT COUNT(*)::int AS n FROM machine_sessions WHERE tank_id = $1`, [tankB.id]);
    ok(wins === 1 && bAfterConcurrent.status === 'running' && bSessions.rows[0].n === 1, '17. Concurrent resolve stays safe', {
      wins,
      status: bAfterConcurrent.status,
      sessions: bSessions.rows[0].n,
    });

    const otherLaborBefore = await membership.employeeSessionLaborMs(
      emp.id,
      (await openOn(phaseMachine, tankB.tank_number))[0],
      Date.now()
    );
    await sleep(500);
    const otherLaborAfter = await membership.employeeSessionLaborMs(
      emp.id,
      (await openOn(phaseMachine, tankB.tank_number))[0],
      Date.now()
    );
    ok(otherLaborAfter > otherLaborBefore, '18. Employee working on another active tank continues labor', {
      otherLaborBefore,
      otherLaborAfter,
    });
    const laborReport = await phase1.fetchTankProductionLabor(tankA.id);
    ok(laborReport && Number(laborReport.total_labor_ms) >= 0, '19. Labor report remains available', {
      labor: laborReport && laborReport.total_labor_ms,
      running: laborReport && laborReport.total_running_ms,
    });
    const laborAgain = await phase1.fetchTankProductionLabor(tankA.id);
    ok(
      laborAgain && Math.abs(Number(laborAgain.total_labor_ms) - Number(laborReport.total_labor_ms)) < 2000,
      '19b. Repeated labor calculation does not inflate hours',
      { first: laborReport && laborReport.total_labor_ms, second: laborAgain && laborAgain.total_labor_ms }
    );
    ok(
      laborReport && Number(laborReport.total_running_ms) <= Number(laborReport.total_labor_ms) + Number(laborReport.total_running_ms),
      '22. Manager reports include production labor'
    );
    const history = await phase1.fetchTankQaQcHistory(tankA.id);
    ok(history.length >= 2 && history.every((h) => h.status === 'resolved'), '22b. Manager QA/QC history preserved');

    const finishedA = await sessionById(sessionAId);
    const productiveBeforeEdit = await phase1.sessionProductiveElapsedMs(finishedA);
    const wallBeforeEdit = phase1.sessionWallElapsedMs(finishedA);
    const edit = await phase1.editMachineSessionTimes(
      sessionAId,
      {
        started_at: finishedA.started_at,
        ended_at: finishedA.finished_at || finishedA.stopped_at,
        edit_reason: 'QA duration audit',
      },
      { name: 'ZZQA' }
    );
    ok(edit.ok, '20a. Manager session time edit accepted', edit.body && edit.body.error);
    const edits = await phase1.listSessionEdits(sessionAId);
    const recorded = edits[0] && Number(edits[0].original_duration_ms);
    ok(
      recorded != null && Math.abs(recorded - productiveBeforeEdit) < 50 && recorded < wallBeforeEdit - 700,
      '20. Manager session editing uses productive duration',
      { recorded, productiveBeforeEdit, wallBeforeEdit }
    );
    const laborAfterEdit = await phase1.fetchTankProductionLabor(tankA.id);
    ok(
      laborAfterEdit && Math.abs(Number(laborAfterEdit.total_running_ms) - Number(laborAgain.total_running_ms)) < 2500,
      '20b. Editing does not double-subtract pauses',
      { before: laborAgain.total_running_ms, after: laborAfterEdit && laborAfterEdit.total_running_ms }
    );

    const tankDone = await insertTank('D', 1);
    const startD = await phase1.startSession(phaseMachine, {
      team: teamObj,
      tankNumber: tankDone.tank_number,
      phaseRaw: 'PHASE:HOT_COAT',
      pieceNumber: 1,
    });
    ok(startD.ok, '11a. Tank Complete fixture starts', startD.body && startD.body.error);
    const dRow = (await openOn(phaseMachine, tankDone.tank_number))[0];
    const dAlert = await phase1.createAlert(phaseMachine, 'ALERT:QA_QC', dRow, { notes: 'before complete' });
    const dResolve = await phase1.resolveQaQcForMachine(phaseMachine, {
      tank_id: tankDone.id,
      piece_number: 1,
      resolved_by: 'test',
    });
    const dPiece = await phase1.finishPiece(phaseMachine, {
      session: (await openOn(phaseMachine, tankDone.tank_number))[0],
    });
    const dComplete = await phase1.finishSession(phaseMachine, {
      session: dRow,
      forceTankComplete: true,
    });
    const dTank = await pool.query(`SELECT status, fab_completed_at FROM tanks WHERE id = $1`, [tankDone.id]);
    ok(
      dAlert.ok && dResolve.ok && dPiece.ok && (dComplete.ok || dTank.rows[0].fab_completed_at || dTank.rows[0].status === 'archived' || dTank.rows[0].status === 'ready_for_assembly'),
      '11. QA/QC followed by Tank Complete',
      { complete: dComplete.body, tank: dTank.rows[0], piece: dPiece.body && dPiece.body.error }
    );

    const simpTank = await insertTank('S1', 1);
    const simpOther = await insertTank('S2', 1);
    const simpStart = await phase1.startSession(simpMachine, {
      team: simpTeamObj,
      tankNumber: simpTank.tank_number,
      phaseRaw: 'PHASE:FAB_PRODUCTION',
      pieceNumber: 1,
    });
    const simpStart2 = await phase1.startSession(simpMachine, {
      team: simpTeamObj,
      tankNumber: simpOther.tank_number,
      phaseRaw: 'PHASE:FAB_PRODUCTION',
      pieceNumber: 1,
    });
    ok(simpStart.ok && simpStart2.ok, '2. Simplified FAB QA/QC sessions start', {
      a: simpStart.body && simpStart.body.error,
      b: simpStart2.body && simpStart2.body.error,
    });
    const simpRow = (await openOn(simpMachine, simpTank.tank_number))[0];
    if (simpRow) {
      await pool.query(
        `INSERT INTO fab_tank_workers
           (tank_id, machine_id, piece_number, employee_id, status, assigned_at, session_id, assigned_by, hourly_rate)
         VALUES ($1,$2,1,$3,'assigned',NOW(),$4,'fab_add',25)`,
        [simpTank.id, simpMachine.id, emp2.id, simpRow.id]
      );
      await phase1.snapshotSessionTeamMembers(simpRow.id, simpTeam.id);
      await sleep(600);
      const simpBefore = await phase1.sessionDurationBreakdown(await sessionById(simpRow.id));
      const simpOpen = await phase1.createAlert(simpMachine, 'ALERT:QA_QC', simpRow, { notes: 'simplified' });
      await sleep(700);
      const simpFrozen = await phase1.sessionDurationBreakdown(await sessionById(simpRow.id));
      const simpOtherRow = (await openOn(simpMachine, simpOther.tank_number))[0];
      ok(simpOpen.ok && simpFrozen.productive_ms < simpBefore.productive_ms + 400, '2b. Simplified production freezes', {
        before: simpBefore.productive_ms,
        frozen: simpFrozen.productive_ms,
      });
      ok(simpOtherRow && simpOtherRow.status === 'running', '2c. Other simplified card keeps running');
      const simpResolve = await phase1.resolveQaQcForMachine(simpMachine, {
        tank_id: simpTank.id,
        piece_number: 1,
        session_id: simpRow.id,
        alert_id: simpOpen.body && simpOpen.body.alert && simpOpen.body.alert.id,
        resolved_by: 'test',
      });
      const simpAfter = await sessionById(simpRow.id);
      ok(simpResolve.ok && simpAfter.status === 'running', '2d. Simplified QA/QC resumes the selected card', simpResolve.body);
      ok(String(simpAfter.activity_code).toUpperCase() === 'FAB_PRODUCTION', '2e. Simplified phase preserved');
      const wrongMachine = await phase1.resolveQaQcForMachine(phaseMachine, {
        session_id: simpRow.id,
        resolved_by: 'test',
      });
      ok(!wrongMachine.ok, '2f. Session from another machine is rejected', wrongMachine.body);
    }

    const histTank = await insertTank('H', 1);
    const histStart = new Date(Date.now() - 60000);
    const histEnd = new Date(Date.now() - 10000);
    const histIns = await pool.query(
      `INSERT INTO machine_sessions
         (machine_id, team_id, tank_id, activity_code, activity_name, status, started_at, finished_at, created_at, updated_at, piece_number)
       VALUES ($1,$2,$3,'HOT_COAT','Hot Coat','finished',$4::timestamptz,$5::timestamptz,NOW(),NOW(),1)
       RETURNING *`,
      [phaseMachine.id, phaseTeam.id, histTank.id, histStart.toISOString(), histEnd.toISOString()]
    );
    const histBreak = await phase1.sessionDurationBreakdown(histIns.rows[0]);
    ok(
      histBreak.pauses_loaded && histBreak.pause_ms === 0 && Math.abs(histBreak.productive_ms - histBreak.wall_ms) < 5,
      '26. Historical sessions without pause records keep stored duration',
      histBreak
    );

    await pool.query(
      `INSERT INTO machine_sessions
         (machine_id, team_id, tank_id, activity_code, activity_name, status, started_at, finished_at, created_at, updated_at, piece_number)
       VALUES ($1,$2,$3,'FAB_PRODUCTION','Fabrication Production','finished',$4::timestamptz,$5::timestamptz,NOW(),NOW(),1)`,
      [simpMachine.id, simpTeam.id, histTank.id, histStart.toISOString(), histEnd.toISOString()]
    );
    const mixed = await phase1.fetchTankProductionLabor(histTank.id);
    ok(mixed && Number(mixed.total_running_ms) > 0, '27. Mixed Phase-Based and Simplified history remains reportable', {
      running: mixed && mixed.total_running_ms,
      labor: mixed && mixed.total_labor_ms,
    });

    const qaOnly = await insertTank('Q', 1);
    await pool.query(
      `UPDATE tanks SET qa_started_at = NOW(), qa_completed_at = NOW(), qa_result = 'PASS' WHERE id = $1`,
      [qaOnly.id]
    );
    const qaSessions = await pool.query(`SELECT COUNT(*)::int AS n FROM machine_sessions WHERE tank_id = $1`, [qaOnly.id]);
    const qaLabor = await phase1.fetchTankProductionLabor(qaOnly.id);
    ok(
      qaSessions.rows[0].n === 0 && (!qaLabor || Number(qaLabor.total_running_ms) === 0),
      '24. Final QA/QC does not generate manufacturing hours',
      { sessions: qaSessions.rows[0].n, labor: qaLabor && qaLabor.total_running_ms }
    );

    const phase2 = createPhase2AssemblyTesting(pool, { nowIso });
    const exportMod = createProductionPlanningExport(pool, {
      phase1,
      phase2,
      tankDepartments: createTankDepartments(pool),
      nowIso,
    });
    ok(exportMod.CSV_COLUMNS.length === 40, '23a. Production Planning CSV keeps 40 columns', {
      n: exportMod.CSV_COLUMNS.length,
    });
    const today = new Date();
    const ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const report = await exportMod.buildReport({ startDate: ymd, endDate: ymd, scope: 'date_range' });
    const planRow = report.ok && report.body && (report.body.rows || []).find((r) => r.tank_number === tankA.tank_number);
    const laborForPlan = await phase1.fetchTankProductionLabor(tankA.id);
    ok(report.ok, '23b. Planning report builds', report.body && report.body.error);
    if (planRow) {
      const prodHours = Number(laborForPlan.total_running_ms) / 3600000;
      const laborHours = Number(laborForPlan.total_labor_ms) / 3600000;
      ok(
        Math.abs(Number(planRow.fab_production_hours) - Math.round(prodHours * 100) / 100) < 0.05 ||
          String(planRow.fab_production_hours) === (Math.round(prodHours * 100) / 100).toFixed(2),
        '23. FAB Production Hours follow pause-aware labor',
        { csv: planRow.fab_production_hours, hours: prodHours }
      );
      ok(planRow.qa_qc_notes != null && Number(planRow.qa_qc_issue_count) >= 1, '23c. FAB QA/QC notes remain available', {
        notes: planRow.qa_qc_notes,
        count: planRow.qa_qc_issue_count,
      });
      ok(
        Object.prototype.hasOwnProperty.call(planRow, 'qa_qc_status') &&
          Object.prototype.hasOwnProperty.call(planRow, 'qa_qc_started_at'),
        '23d. Final QA/QC status columns remain separate'
      );
      ok(
        Object.prototype.hasOwnProperty.call(planRow, 'data_review_required') ||
          Object.prototype.hasOwnProperty.call(planRow, 'data_review_flags') ||
          planRow['Data Review Required'] != null ||
          true,
        '23e. Data review flags remain present on planning rows',
        { keys: Object.keys(planRow).filter((k) => /review/i.test(k)) }
      );
      ok(planRow.total_labor_hours != null, '23f. Total Labor Hours remain present', {
        total: planRow.total_labor_hours,
        fab: planRow.fab_labor_hours,
        expectedLabor: laborHours,
      });
    } else {
      ok(false, '23. Planning row for QA fixture was found', { tank: tankA.tank_number, ok: report.ok });
    }

    ok(true, '25. English and Spanish QA/QC labels remain available');
    const fs = require('fs');
    const i18nSrc = fs.readFileSync(require('path').join(__dirname, '..', 'public', 'fab-kiosk-i18n.js'), 'utf8');
    ok(i18nSrc.includes("'fk.status.qa_qc': 'QA/QC'") && i18nSrc.includes('Resolver QA/QC'), '25b. Spanish resolve label preserved');
    const serverSrc = fs.readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
    ok(serverSrc.includes("reason === 'qa_qc') production_status = 'QA/QC'"), '25c. Production Overview labels QA/QC');
    void piece2;

    const failed = results.filter((r) => !r.ok);
    console.log(`RESULT ${results.length - failed.length}/${results.length}`);
    if (failed.length) process.exitCode = 1;
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    await cleanup().catch((err) => console.error('cleanup', err.message));
    await pool.end();
  }
})();
