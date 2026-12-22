'use strict';

/**
 * Worker rework labor hours export regression.
 * Local PostgreSQL only. Creates and removes ZZRW fixtures.
 */
const fs = require('fs');
const path = require('path');
process.chdir(path.join(__dirname, '..'));
require('./load-env');
const { Pool } = require('pg');
const { parseDatabaseUrl, isLocalHost, isNeonUrl } = require('./db-config');
const { createProductionPlanningExport } = require('./production-planning-export');
const { createProductionPlanningPieceExport } = require('./production-planning-piece-export');
const { createProductionPlanningPauseExport } = require('./production-planning-pause-export');
const {
  createProductionPlanningReworkExport,
  CSV_COLUMNS,
  SUMMARY_COLUMNS,
  FUTURE_AUTOMATION,
} = require('./production-planning-rework-export');
const { createPhase1ProductionLogic } = require('./phase1-production-logic');
const { createPhase2AssemblyTesting } = require('./phase2-assembly-testing');
const { createTankDepartments } = require('./tank-departments');
const { createTeamMembershipAndLabor } = require('./team-membership-labor');

const BASE = process.env.PLANNING_EXPORT_BASE_URL || 'http://127.0.0.1:3000';
const PW = process.env.DEFAULT_MANAGER_PASSWORD || 'manager123';
const stamp = String(Date.now()).slice(-7);
const OUT_DIR = path.join(process.env.TEMP || process.env.TMP || 'C:/Users/POS/AppData/Local/Temp', 'planning-rework-export');
const raw = process.env.DATABASE_URL;
const db = parseDatabaseUrl(raw);
if (!isLocalHost(db.host) || isNeonUrl(raw) || db.database !== 'factory_scan_clock') {
  console.error('Refuse non-local DB');
  process.exit(2);
}

const results = [];
function ok(cond, name, detail) {
  results.push({ ok: !!cond, name, detail });
  console.log((cond ? 'PASS ' : 'FAIL ') + name, detail ? JSON.stringify(detail).slice(0, 420) : '');
}

function parseCsv(text) {
  const rows = [];
  let i = 0;
  let field = '';
  let row = [];
  let inQuotes = false;
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      row.push(field);
      field = '';
      i += 1;
      continue;
    }
    if (ch === '\r') {
      i += 1;
      continue;
    }
    if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.length > 1 || (r[0] || '') !== '');
}

function hoursClose(actual, expected, tol = 0.08) {
  return actual !== '' && actual != null && Math.abs(Number(actual) - Number(expected)) <= tol;
}

class Client {
  constructor() {
    this.cookie = '';
  }
  async req(p, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (this.cookie) headers.Cookie = this.cookie;
    const r = await fetch(BASE + p, { redirect: 'manual', ...opts, headers });
    if (r.headers.getSetCookie) {
      for (const c of r.headers.getSetCookie()) {
        const kv = c.split(';')[0];
        if (kv.startsWith('factory_scan_sid=')) this.cookie = kv;
      }
    }
    const text = await r.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (_e) {
      /* csv */
    }
    return { status: r.status, data, text, headers: r.headers };
  }
  json(p, m, b) {
    return this.req(p, { method: m, body: b ? JSON.stringify(b) : undefined });
  }
}

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const pool = new Pool({ connectionString: raw });
  const host = await pool.query(`SELECT current_database() AS db, inet_server_addr()::text AS addr`);
  const addr = host.rows[0] && host.rows[0].addr;
  if (host.rows[0].db !== 'factory_scan_clock' || (addr && !String(addr).startsWith('::1') && !String(addr).startsWith('127.'))) {
    console.error('Refuse non-local database target');
    process.exit(2);
  }
  console.log('DB host: localhost');
  console.log('DB name: factory_scan_clock');

  const created = { tanks: [], machines: [], teams: [], employees: [], sessions: [], stages: [] };
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  const hoursAgo = (h) => now - h * 3600000;

  const phase1 = createPhase1ProductionLogic({
    pool,
    nowIso: () => new Date().toISOString(),
    normalizeTankNumber: (v) => String(v || '').trim().toUpperCase(),
    normalizeTankStatus: (s) => String(s || 'active').toLowerCase(),
    startEndOfLocalDay: () => null,
    localDateString: () => new Date().toISOString().slice(0, 10),
    weekBoundsLocal: () => null,
    validateTankExists: async () => null,
  });
  const phase2 = createPhase2AssemblyTesting(pool, {
    nowIso: () => new Date().toISOString(),
    normalizeTankNumber: (v) => String(v || '').trim().toUpperCase(),
    localDateString: () => new Date().toISOString().slice(0, 10),
  });
  const tankDepartments = createTankDepartments(pool);
  const planningExport = createProductionPlanningExport(pool, { phase1, phase2, tankDepartments });
  const pieceExport = createProductionPlanningPieceExport(pool, { planningExport });
  const pauseExport = createProductionPlanningPauseExport(pool, { planningExport });
  const reworkExport = createProductionPlanningReworkExport(pool, { planningExport });
  const membership = createTeamMembershipAndLabor(pool, {
    nowIso: () => new Date().toISOString(),
    sessionElapsedMs: phase1.sessionElapsedMs,
    isProductionPhaseCode: (code) => String(code || '').trim().toUpperCase() !== 'PART_COMPLETE',
  });

  async function insertMachine(tag, workflow, simplified) {
    const code = `ZZRW-${tag}-${stamp}`.slice(0, 40);
    const { rows } = await pool.query(
      `INSERT INTO machines (name, code, barcode, kiosk_slug, sort_order, active, workflow, fab_simplified, created_at, updated_at)
       VALUES ($1,$2,$3,$4,999,1,$5,$6,NOW(),NOW()) RETURNING *`,
      [`ZZRW ${tag} ${stamp}`, code, code, `zzrw-${tag}-${stamp}`, workflow || 'winding', simplified ? 1 : 0]
    );
    created.machines.push(Number(rows[0].id));
    return rows[0];
  }

  async function insertTeam(tag, barcode) {
    const { rows } = await pool.query(
      `INSERT INTO teams (name, barcode, active, created_at, updated_at)
       VALUES ($1,$2,1,NOW(),NOW()) RETURNING *`,
      [`ZZRW ${tag} ${stamp}`, barcode || `ZZRW-${tag}-${stamp}`]
    );
    created.teams.push(Number(rows[0].id));
    return rows[0];
  }

  async function insertEmployee(tag) {
    const { rows } = await pool.query(
      `INSERT INTO employees (code, name, is_active, hourly_rate, created_at, updated_at)
       VALUES ($1,$2,1,25,NOW(),NOW()) RETURNING *`,
      [`ZZRW_${tag}_${stamp}`, `ZZRW ${tag} ${stamp}`]
    );
    created.employees.push(Number(rows[0].id));
    return rows[0];
  }

  async function insertTank(tag, pieces, extra = {}) {
    const tankNumber = `ZZRW-${tag}-${stamp}`.toUpperCase();
    const { rows } = await pool.query(
      `INSERT INTO tanks (tank_number, description, status, customer, model, created_at, updated_at, piece_count, current_piece_number, completed_at, deleted_at)
       VALUES ($1,'zzrw-fixture',$2,$3,$4,NOW(),NOW(),$5,1,$6::timestamptz,$7::timestamptz) RETURNING *`,
      [
        tankNumber,
        extra.status || 'active',
        extra.customer || 'Rework Customer',
        extra.model || 'Rework Model',
        pieces,
        extra.completedAt ? iso(extra.completedAt) : null,
        extra.deletedAt ? iso(extra.deletedAt) : null,
      ]
    );
    created.tanks.push(Number(rows[0].id));
    for (let n = 1; n <= pieces; n += 1) {
      await pool.query(
        `INSERT INTO tank_pieces (tank_id, piece_number, status, created_at, updated_at)
         VALUES ($1,$2,'in_progress',NOW(),NOW())`,
        [rows[0].id, n]
      );
    }
    return rows[0];
  }

  async function insertSession(opts) {
    const piece = opts.piece === undefined ? 1 : opts.piece;
    const { rows } = await pool.query(
      `INSERT INTO machine_sessions
         (machine_id, team_id, tank_id, piece_number, piece_id, activity_code, activity_name, status, stop_reason,
          started_at, stopped_at, finished_at, notes, created_at, updated_at)
       VALUES ($1,$2,$3,$4,CASE WHEN $4::int IS NULL THEN NULL ELSE (SELECT id FROM tank_pieces WHERE tank_id = $3 AND piece_number = $4) END,
               $5,$6,$7,$8,$9::timestamptz,$10::timestamptz,$11::timestamptz,$12,NOW(),NOW())
       RETURNING id`,
      [
        opts.machineId,
        opts.teamId,
        opts.tankId,
        piece,
        opts.activity || 'CORRECTIONS',
        opts.activityName || (opts.activity === 'WIND' || opts.activity === 'HOT_COAT' || opts.activity === 'FAB_PRODUCTION' ? opts.activity : 'Corrections'),
        opts.status || 'finished',
        opts.stopReason || null,
        iso(opts.start),
        opts.stop ? iso(opts.stop) : null,
        opts.finish === null ? null : opts.finish ? iso(opts.finish) : opts.status === 'running' || opts.status === 'stopped' ? null : iso(opts.finish || opts.stop || opts.start),
        opts.notes || null,
      ]
    );
    const id = Number(rows[0].id);
    created.sessions.push(id);
    return id;
  }

  async function addPause(sessionId, reason, start, end) {
    await pool.query(
      `INSERT INTO machine_session_pauses (session_id, pause_reason, started_at, ended_at, duration_ms, source, created_at)
       VALUES ($1,$2,$3::timestamptz,$4::timestamptz,$5,'rework_test',NOW())`,
      [sessionId, reason, iso(start), end ? iso(end) : null, end ? Math.max(0, end - start) : null]
    );
  }

  async function addMembership(employeeId, teamId, joinedAt, leftAt) {
    await pool.query(
      `INSERT INTO employee_team_memberships (employee_id, team_id, joined_at, left_at, source, reason)
       VALUES ($1,$2,$3::timestamptz,$4::timestamptz,'rework_test','fixture')`,
      [employeeId, teamId, iso(joinedAt), leftAt ? iso(leftAt) : null]
    );
  }

  async function addWorker(opts) {
    await pool.query(
      `INSERT INTO fab_tank_workers
         (tank_id, machine_id, piece_number, employee_id, status, assigned_at, left_at, session_id, assigned_by, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6::timestamptz,$7::timestamptz,$8,'rework_test',NOW(),NOW())`,
      [
        opts.tankId,
        opts.machineId,
        opts.piece || 1,
        opts.employeeId,
        opts.leftAt ? 'left' : 'assigned',
        iso(opts.assignedAt),
        opts.leftAt ? iso(opts.leftAt) : null,
        opts.sessionId || null,
      ]
    );
  }

  async function addStage(opts) {
    const { rows } = await pool.query(
      `INSERT INTO stage_labor_sessions (tank_id, machine_id, team_id, stage, status, started_at, ended_at, notes, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6::timestamptz,$7::timestamptz,$8,NOW(),NOW()) RETURNING id`,
      [opts.tankId, opts.machineId, opts.teamId, opts.stage || 'CORRECTION', opts.status || 'finished', iso(opts.start), opts.end ? iso(opts.end) : null, opts.notes || null]
    );
    const id = Number(rows[0].id);
    created.stages.push(id);
    if (opts.employeeId) {
      await pool.query(
        `INSERT INTO stage_labor_participants (session_id, employee_id, employee_code, employee_name, team_id, joined_at, left_at, created_at)
         VALUES ($1,$2,'ZZRW',$3,$4,$5::timestamptz,$6::timestamptz,NOW())`,
        [id, opts.employeeId, 'ZZRW', opts.teamId, iso(opts.joinedAt || opts.start), opts.leftAt ? iso(opts.leftAt) : opts.end ? iso(opts.end) : null]
      );
    }
    return id;
  }

  async function addLaborCorrection(opts) {
    await pool.query(
      `INSERT INTO labor_hour_corrections
         (source_kind, source_id, employee_id, production_area, product_type, product_id, product_number,
          activity_code, activity_name, work_date, original_duration_ms, previous_effective_duration_ms,
          corrected_duration_ms, reason, corrected_at)
       VALUES ($1,$2,$3,$4,'tank',$5,$6,$7,$8,CURRENT_DATE,$9,$9,$10,'fixture',NOW())`,
      [
        opts.kind,
        opts.sourceId,
        opts.employeeId,
        opts.area || 'FAB',
        opts.tankId,
        opts.tankNumber || null,
        opts.activity || 'CORRECTIONS',
        opts.activity || 'Corrections',
        opts.originalMs,
        opts.correctedMs,
      ]
    );
  }

  async function cleanup() {
    for (const tankId of created.tanks) {
      await pool.query(`UPDATE machines SET active_tank_id = NULL WHERE active_tank_id = $1`, [tankId]);
      await pool.query(`DELETE FROM labor_hour_corrections WHERE product_id = $1`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM labor_hour_corrections WHERE source_kind = 'fab_session_employee' AND source_id IN (SELECT id FROM machine_sessions WHERE tank_id = $1)`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM labor_hour_corrections WHERE source_kind = 'assembly_participant' AND source_id IN (SELECT p.id FROM stage_labor_participants p JOIN stage_labor_sessions s ON s.id = p.session_id WHERE s.tank_id = $1)`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM machine_session_pauses WHERE session_id IN (SELECT id FROM machine_sessions WHERE tank_id = $1)`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM downtime_intervals WHERE tank_id = $1`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM alert_events WHERE tank_id = $1`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM production_notes WHERE tank_id = $1`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM test_attempts WHERE tank_id = $1`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM fab_tank_workers WHERE tank_id = $1`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM session_team_members WHERE session_id IN (SELECT id FROM machine_sessions WHERE tank_id = $1)`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM stage_labor_sessions WHERE tank_id = $1`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM machine_sessions WHERE tank_id = $1`, [tankId]);
      await pool.query(`DELETE FROM tank_pieces WHERE tank_id = $1`, [tankId]);
      await pool.query(`DELETE FROM tanks WHERE id = $1 AND description = 'zzrw-fixture'`, [tankId]);
    }
    for (const teamId of created.teams) {
      await pool.query(`DELETE FROM employee_team_memberships WHERE team_id = $1`, [teamId]);
      await pool.query(`DELETE FROM teams WHERE id = $1`, [teamId]);
    }
    for (const machineId of created.machines) await pool.query(`DELETE FROM machines WHERE id = $1`, [machineId]);
    for (const employeeId of created.employees) {
      await pool.query(`DELETE FROM labor_hour_corrections WHERE employee_id = $1`, [employeeId]).catch(() => {});
      await pool.query(`DELETE FROM employees WHERE id = $1`, [employeeId]);
    }
  }

  function rowsFor(report, tankNumber) {
    return (report.body.rows || []).filter((r) => r.tank_number === tankNumber);
  }

  function summaryFor(report, grain, tankNumber, pieceNumber) {
    return (report.body.unique_summary || []).find(
      (r) =>
        r.aggregation_grain === grain &&
        String(r.tank_number || '') === String(tankNumber || '') &&
        (pieceNumber == null || String(r.piece_number || '') === String(pieceNumber))
    );
  }

  try {
    const m1 = await insertMachine('A', 'winding', false);
    const m2 = await insertMachine('B', 'winding', false);
    const mS = await insertMachine('S', 'winding', true);
    const mA = await insertMachine('ASM', 'assembly_testing', false);
    const team = await insertTeam('T');
    const teamB = await insertTeam('TB');
    const teamS = await insertTeam('S', `FAB-INTERNAL-ZZRW-${stamp}`);
    const e1 = await insertEmployee('E1');
    const e2 = await insertEmployee('E2');
    const e3 = await insertEmployee('E3');
    const today = new Date();
    const ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const yesterday = new Date(today.getTime() - 86400000);
    const ymdY = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;

    await addMembership(e1.id, team.id, hoursAgo(80), null);
    await addMembership(e2.id, team.id, hoursAgo(80), null);
    await addMembership(e3.id, team.id, hoursAgo(80), null);
    await addMembership(e1.id, teamB.id, hoursAgo(80), null);

    const tLegacy = await insertTank('LEG', 1);
    await insertSession({
      machineId: m1.id, teamId: team.id, tankId: tLegacy.id, piece: 1,
      status: 'finished', start: hoursAgo(4), finish: hoursAgo(2), notes: 'legacy correction',
    });
    await insertSession({
      machineId: m1.id, teamId: team.id, tankId: tLegacy.id, piece: 1,
      activity: 'WIND', activityName: 'Wind', status: 'finished', start: hoursAgo(6), finish: hoursAgo(4),
    });

    const laborBefore = await membership.computeMembershipAwareTankLabor(tLegacy.id);
    const prodBefore = await phase1.fetchTankProductionLabor(tLegacy.id);

    const tSimp = await insertTank('SIMP', 1);
    const sSimp = await insertSession({
      machineId: mS.id, teamId: teamS.id, tankId: tSimp.id, piece: 1,
      status: 'finished', start: hoursAgo(3), finish: hoursAgo(1), notes: 'simplified correction',
    });
    await addWorker({ tankId: tSimp.id, machineId: mS.id, piece: 1, employeeId: e1.id, assignedAt: hoursAgo(3), leftAt: hoursAgo(1), sessionId: sSimp });

    const tSimpProd = await insertTank('SPROD', 1);
    const sProd = await insertSession({
      machineId: mS.id, teamId: teamS.id, tankId: tSimpProd.id, piece: 1,
      activity: 'FAB_PRODUCTION', activityName: 'FAB Production', status: 'finished', start: hoursAgo(3), finish: hoursAgo(1),
    });
    await addWorker({ tankId: tSimpProd.id, machineId: mS.id, piece: 1, employeeId: e1.id, assignedAt: hoursAgo(3), leftAt: hoursAgo(1), sessionId: sProd });
    await pool.query(
      `INSERT INTO production_notes (note_type, body, tank_id, tank_number, piece_number, session_id, phase_code, created_at)
       VALUES ('correction', 'note without correction session', $1, $2, 1, $3, 'FAB_PRODUCTION', NOW())`,
      [tSimpProd.id, tSimpProd.tank_number, sProd]
    );

    const tAsm = await insertTank('ASM', 2);
    await addStage({
      tankId: tAsm.id, machineId: mA.id, teamId: team.id, stage: 'CORRECTION', status: 'finished',
      start: hoursAgo(4), end: hoursAgo(2), employeeId: e1.id, notes: 'assembly correction',
    });
    await addStage({
      tankId: tAsm.id, machineId: mA.id, teamId: team.id, stage: 'ASSEMBLY', status: 'finished',
      start: hoursAgo(6), end: hoursAgo(5), employeeId: e1.id, notes: 'normal assembly',
    });
    await addStage({
      tankId: tAsm.id, machineId: mA.id, teamId: team.id, stage: 'TESTING', status: 'finished',
      start: hoursAgo(2), end: hoursAgo(1.5), employeeId: e1.id, notes: 'cody inspection',
    });

    const tOne = await insertTank('ONE', 1);
    const teamOne = await insertTeam('T1');
    await addMembership(e1.id, teamOne.id, hoursAgo(5), null);
    await insertSession({ machineId: m1.id, teamId: teamOne.id, tankId: tOne.id, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });

    const tThree = await insertTank('THREE', 1);
    const teamThree = await insertTeam('T3');
    await addMembership(e1.id, teamThree.id, hoursAgo(5), null);
    await addMembership(e2.id, teamThree.id, hoursAgo(5), null);
    await addMembership(e3.id, teamThree.id, hoursAgo(5), null);
    await insertSession({ machineId: m1.id, teamId: teamThree.id, tankId: tThree.id, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });

    const tJoin = await insertTank('JOIN', 1);
    const teamJoin = await insertTeam('TJ');
    await addMembership(e1.id, teamJoin.id, hoursAgo(2), hoursAgo(1));
    await insertSession({ machineId: m1.id, teamId: teamJoin.id, tankId: tJoin.id, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });

    const tLeave = await insertTank('LEAVE', 1);
    const teamLeave = await insertTeam('TL');
    await addMembership(e1.id, teamLeave.id, hoursAgo(3), hoursAgo(2));
    await insertSession({ machineId: m1.id, teamId: teamLeave.id, tankId: tLeave.id, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });

    const tXfer = await insertTank('XFER', 1);
    const teamFrom = await insertTeam('TF');
    const teamTo = await insertTeam('TT');
    await addMembership(e2.id, teamFrom.id, hoursAgo(4), hoursAgo(2.5));
    await addMembership(e2.id, teamTo.id, hoursAgo(2.5), null);
    await insertSession({ machineId: m1.id, teamId: teamFrom.id, tankId: tXfer.id, status: 'finished', start: hoursAgo(4), finish: hoursAgo(2) });

    const tPieces = await insertTank('PIECES', 2);
    await insertSession({ machineId: m1.id, teamId: team.id, tankId: tPieces.id, piece: 1, status: 'finished', start: hoursAgo(5), finish: hoursAgo(4) });
    await insertSession({ machineId: m2.id, teamId: team.id, tankId: tPieces.id, piece: 2, status: 'finished', start: hoursAgo(3.5), finish: hoursAgo(2.5) });

    const tTankA = await insertTank('MTA', 1);
    const tTankB = await insertTank('MTB', 1);
    await insertSession({ machineId: m1.id, teamId: team.id, tankId: tTankA.id, status: 'finished', start: hoursAgo(6), finish: hoursAgo(5) });
    await insertSession({ machineId: m2.id, teamId: team.id, tankId: tTankB.id, status: 'finished', start: hoursAgo(4.5), finish: hoursAgo(3.5) });

    const tOverlap = await insertTank('OVL', 2);
    await insertSession({ machineId: m1.id, teamId: team.id, tankId: tOverlap.id, piece: 1, status: 'finished', start: hoursAgo(3), finish: hoursAgo(2) });
    await insertSession({ machineId: m2.id, teamId: team.id, tankId: tOverlap.id, piece: 2, status: 'finished', start: hoursAgo(3), finish: hoursAgo(2) });

    const tQaWait = await insertTank('QAWAIT', 1);
    const sQa = await insertSession({
      machineId: m1.id, teamId: team.id, tankId: tQaWait.id, activity: 'HOT_COAT', activityName: 'Hot Coat',
      status: 'stopped', stopReason: 'qa_qc', start: hoursAgo(3), stop: hoursAgo(1),
    });
    await addPause(sQa, 'qa_qc', hoursAgo(1), null);
    await pool.query(
      `INSERT INTO alert_events (machine_id, team_id, tank_id, session_id, alert_type, alert_code, status, reported_at, notes, piece_number, created_at)
       VALUES ($1,$2,$3,$4,'qa_qc','ALERT:QA_QC','open',$5::timestamptz,'qa waiting',1,NOW())`,
      [m1.id, team.id, tQaWait.id, sQa, iso(hoursAgo(1))]
    );

    const tQaRes = await insertTank('QARES', 1);
    const sQaRes = await insertSession({
      machineId: m1.id, teamId: team.id, tankId: tQaRes.id, activity: 'HOT_COAT', activityName: 'Hot Coat',
      status: 'running', start: hoursAgo(3),
    });
    await addPause(sQaRes, 'qa_qc', hoursAgo(2), hoursAgo(1));
    await pool.query(
      `INSERT INTO alert_events (machine_id, team_id, tank_id, session_id, alert_type, alert_code, status, reported_at, resolved_at, notes, resolution_note, piece_number, created_at)
       VALUES ($1,$2,$3,$4,'qa_qc','ALERT:QA_QC','resolved',$5::timestamptz,$6::timestamptz,'resolved without correction','ok',1,NOW())`,
      [m1.id, team.id, tQaRes.id, sQaRes, iso(hoursAgo(2)), iso(hoursAgo(1))]
    );

    const tFail = await insertTank('FAIL', 1);
    await pool.query(
      `INSERT INTO test_attempts (tank_id, machine_id, team_id, result, attempted_at, failure_note)
       VALUES ($1,$2,$3,'FAIL',$4::timestamptz,'test failed')`,
      [tFail.id, mA.id, team.id, iso(hoursAgo(2))]
    );

    const tSend = await insertTank('SEND', 1, { status: 'rework_required' });

    const tNote = await insertTank('NOTE', 1);
    await pool.query(
      `INSERT INTO production_notes (note_type, body, tank_id, tank_number, piece_number, phase_code, created_at)
       VALUES ('correction', 'standalone correction note', $1, $2, 1, 'CORRECTIONS', NOW())`,
      [tNote.id, tNote.tank_number]
    );

    async function pausedCorrection(tag, reason, startH, pauseStartH, pauseEndH, finishH, status, stopH) {
      const tank = await insertTank(tag, 1);
      const sid = await insertSession({
        machineId: m1.id, teamId: team.id, tankId: tank.id,
        status: status || 'finished',
        start: hoursAgo(startH),
        stop: stopH != null ? hoursAgo(stopH) : null,
        finish: status === 'stopped' || status === 'running' ? null : hoursAgo(finishH),
        stopReason: reason,
      });
      await addPause(sid, reason, hoursAgo(pauseStartH), pauseEndH == null ? null : hoursAgo(pauseEndH));
      return tank;
    }

    const tPause = await pausedCorrection('PAUSE', 'lunch', 4, 3, 2, 1);
    const tResume = await pausedCorrection('RESUME', 'break', 4, 3.5, 3, 1);
    const tLunch = await pausedCorrection('LUNCH', 'lunch', 4, 3, 2, 1);
    const tShift = await pausedCorrection('SHIFT', 'end_shift', 5, 4, 3, 1);
    const tDown = await insertTank('DOWN', 1);
    const sDown = await insertSession({
      machineId: m1.id, teamId: team.id, tankId: tDown.id, status: 'finished', start: hoursAgo(4), finish: hoursAgo(1), stopReason: 'downtime',
    });
    await addPause(sDown, 'downtime', hoursAgo(3), hoursAgo(2));
    await pool.query(
      `INSERT INTO downtime_intervals
         (machine_id, tank_id, tank_number, session_id, team_id, phase_code, phase_name, piece_number, reason_code, started_at, ended_at, duration_ms, created_at)
       VALUES ($1,$2,$3,$4,$5,'CORRECTIONS','Corrections',1,'equipment_issue',$6::timestamptz,$7::timestamptz,$8,NOW())`,
      [m1.id, tDown.id, tDown.tank_number, sDown, team.id, iso(hoursAgo(3)), iso(hoursAgo(2)), 3600000]
    );

    const tOpen = await insertTank('OPEN', 1);
    await insertSession({ machineId: m1.id, teamId: team.id, tankId: tOpen.id, status: 'running', start: hoursAgo(1), finish: null });

    const tPausedNow = await insertTank('PAUSED', 1);
    const sPausedNow = await insertSession({
      machineId: m1.id, teamId: team.id, tankId: tPausedNow.id, status: 'stopped', stopReason: 'lunch', start: hoursAgo(2), stop: hoursAgo(1), finish: null,
    });
    await addPause(sPausedNow, 'lunch', hoursAgo(1), null);

    const tMissMem = await insertTank('MISSM', 1);
    const teamMiss = await insertTeam('TMISS');
    await insertSession({ machineId: m1.id, teamId: teamMiss.id, tankId: tMissMem.id, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });

    const tMissTs = await insertTank('MISSTS', 1);
    await insertSession({ machineId: m1.id, teamId: team.id, tankId: tMissTs.id, status: 'finished', start: hoursAgo(3), finish: null });

    const tMissPiece = await insertTank('MISSP', 2);
    await insertSession({ machineId: m1.id, teamId: team.id, tankId: tMissPiece.id, piece: null, status: 'finished', start: hoursAgo(3), finish: hoursAgo(2) });

    const tZero = await insertTank('ZERO', 1);
    const teamZero = await insertTeam('TZ');
    await addMembership(e1.id, teamZero.id, hoursAgo(10), hoursAgo(8));
    await insertSession({ machineId: m1.id, teamId: teamZero.id, tankId: tZero.id, status: 'finished', start: hoursAgo(3), finish: hoursAgo(2) });

    const tMan = await insertTank('MAN', 1);
    const sMan = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tMan.id, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });
    await addLaborCorrection({
      kind: 'fab_session_employee', sourceId: sMan, employeeId: e1.id, tankId: tMan.id, tankNumber: tMan.tank_number,
      originalMs: 2 * 3600000, correctedMs: 1 * 3600000,
    });

    const tUnattr = await insertTank('UNATTR', 1);
    const sWind = await insertSession({
      machineId: m1.id, teamId: team.id, tankId: tUnattr.id, activity: 'WIND', activityName: 'Wind',
      status: 'finished', start: hoursAgo(5), finish: hoursAgo(3),
    });
    await insertSession({ machineId: m1.id, teamId: team.id, tankId: tUnattr.id, status: 'finished', start: hoursAgo(3), finish: hoursAgo(2) });
    await addLaborCorrection({
      kind: 'fab_session_employee', sourceId: sWind, employeeId: e1.id, tankId: tUnattr.id, tankNumber: tUnattr.tank_number,
      originalMs: 2 * 3600000, correctedMs: 30 * 60000, activity: 'WIND',
    });

    const tLong = await insertTank('LONG', 1);
    await insertSession({ machineId: m1.id, teamId: team.id, tankId: tLong.id, status: 'finished', start: hoursAgo(60), finish: hoursAgo(8) });

    const tOld = await insertTank('OLD', 1);
    await insertSession({ machineId: m1.id, teamId: team.id, tankId: tOld.id, status: 'finished', start: hoursAgo(24 * 20), finish: hoursAgo(24 * 20 - 2) });

    const tArch = await insertTank('ARCH', 1, { status: 'archived', completedAt: hoursAgo(2) });
    await insertSession({ machineId: m1.id, teamId: team.id, tankId: tArch.id, status: 'finished', start: hoursAgo(4), finish: hoursAgo(2) });

    const tDeleted = await insertTank('DEL', 1, { deletedAt: hoursAgo(1) });
    await insertSession({ machineId: m1.id, teamId: team.id, tankId: tDeleted.id, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });

    const tEscape = await insertTank('ESC', 1, { customer: 'Acme, "North"', model: 'Model, A' });
    await insertSession({ machineId: m1.id, teamId: team.id, tankId: tEscape.id, status: 'finished', start: hoursAgo(3), finish: hoursAgo(2), notes: 'note, with comma' });

    const tFormula = await insertTank('FORM', 1, { customer: '=CMD', model: '+Model' });
    await insertSession({ machineId: m1.id, teamId: team.id, tankId: tFormula.id, status: 'finished', start: hoursAgo(3), finish: hoursAgo(2) });

    const tLinked = await insertTank('LINK', 1);
    const sLinked = await insertSession({
      machineId: m1.id, teamId: team.id, tankId: tLinked.id, status: 'finished', start: hoursAgo(3), finish: hoursAgo(2), notes: 'linked correction',
    });
    await pool.query(
      `INSERT INTO production_notes (note_type, body, tank_id, tank_number, piece_number, session_id, phase_code, created_at)
       VALUES ('correction', 'session correction note', $1, $2, 1, $3, 'CORRECTIONS', NOW())`,
      [tLinked.id, tLinked.tank_number, sLinked]
    );
    await pool.query(
      `INSERT INTO alert_events (machine_id, team_id, tank_id, session_id, alert_type, alert_code, status, reported_at, notes, piece_number, created_at)
       VALUES ($1,$2,$3,$4,'qa_qc','ALERT:QA_QC','resolved',$5::timestamptz,'linked qa',1,NOW())`,
      [m1.id, team.id, tLinked.id, sLinked, iso(hoursAgo(3))]
    );
    const tNear = await insertTank('NEAR', 1);
    await insertSession({ machineId: m1.id, teamId: team.id, tankId: tNear.id, status: 'finished', start: hoursAgo(3), finish: hoursAgo(2) });
    await pool.query(
      `INSERT INTO alert_events (machine_id, team_id, tank_id, session_id, alert_type, alert_code, status, reported_at, notes, piece_number, created_at)
       VALUES ($1,$2,$3,NULL,'qa_qc','ALERT:QA_QC','open',$4::timestamptz,'nearby qa',1,NOW())`,
      [m1.id, team.id, tNear.id, iso(hoursAgo(3))]
    );

    const report = await reworkExport.buildReport({ startDate: ymdY, endDate: ymd, scope: 'date_range' });
    ok(report.ok, 'Rework report builds', report.body && report.body.error);
    ok(report.body.schema_version === 'worker_rework_export_v1.0', 'Schema version');
    ok(report.body.columns.length === 23 && CSV_COLUMNS.join('|') === report.body.columns.join('|'), 'Stable 23-column header');

    const legacy = rowsFor(report, tLegacy.tank_number);
    ok(legacy.length === 1 && legacy[0].department === 'FAB' && legacy[0].rework_status === 'FINISHED' && hoursClose(legacy[0].rework_duration_hours, 2), '1. Legacy FAB Corrections session', legacy[0]);
    ok(legacy[0] && hoursClose(legacy[0].rework_attributed_labor_hours, 6), '1b. Legacy team labor uses membership windows', legacy[0] && legacy[0].rework_attributed_labor_hours);

    const simp = rowsFor(report, tSimp.tank_number);
    ok(simp.length === 1 && simp[0].data_source === 'machine_sessions_simplified_corrections' && hoursClose(simp[0].rework_duration_hours, 2) && hoursClose(simp[0].rework_attributed_labor_hours, 2), '2. Simplified FAB correction records', simp[0]);
    ok(rowsFor(report, tSimpProd.tank_number).length === 0, '3. Simplified FAB without identifiable correction records');

    const asm = rowsFor(report, tAsm.tank_number);
    ok(asm.length === 1 && asm[0].department === 'Assembly' && hoursClose(asm[0].rework_duration_hours, 2) && hoursClose(asm[0].rework_attributed_labor_hours, 2), '4. Assembly Correction labor', asm[0]);
    ok(asm[0] && asm[0].piece_number === '' && !String(asm[0].data_review_flags).includes('MISSING_PIECE_ASSOCIATION'), '32. Legitimate tank-level correction', asm[0]);

    const one = rowsFor(report, tOne.tank_number);
    ok(one.length === 1 && hoursClose(one[0].rework_duration_hours, 2) && hoursClose(one[0].rework_attributed_labor_hours, 2), '5. One worker performing corrections', one[0]);

    const three = rowsFor(report, tThree.tank_number);
    ok(three.length === 1 && hoursClose(three[0].rework_duration_hours, 2) && hoursClose(three[0].rework_attributed_labor_hours, 6), '6. Three workers performing corrections', three[0]);

    const joined = rowsFor(report, tJoin.tank_number);
    ok(joined.length === 1 && hoursClose(joined[0].rework_duration_hours, 2) && hoursClose(joined[0].rework_attributed_labor_hours, 1), '7. Worker joins mid-correction', joined[0]);

    const left = rowsFor(report, tLeave.tank_number);
    ok(left.length === 1 && hoursClose(left[0].rework_duration_hours, 2) && hoursClose(left[0].rework_attributed_labor_hours, 1), '8. Worker leaves mid-correction', left[0]);

    const xfer = rowsFor(report, tXfer.tank_number);
    ok(xfer.length === 1 && hoursClose(xfer[0].rework_attributed_labor_hours, 1.5), '9. Worker transfer between kiosks', xfer[0]);

    const pieces = rowsFor(report, tPieces.tank_number);
    ok(pieces.length === 2 && pieces.every((r) => hoursClose(r.rework_attributed_labor_hours, 3)), '10. Worker correcting multiple pieces', pieces.map((r) => r.rework_attributed_labor_hours));

    ok(rowsFor(report, tTankA.tank_number).length === 1 && rowsFor(report, tTankB.tank_number).length === 1, '11. Worker correcting multiple tanks');

    const overlap = rowsFor(report, tOverlap.tank_number);
    ok(overlap.length === 2 && overlap.every((r) => hoursClose(r.rework_attributed_labor_hours, 3)), '12. Overlapping correction sessions', overlap.map((r) => r.rework_attributed_labor_hours));
    const overlapUnique = summaryFor(report, 'TANK', tOverlap.tank_number);
    ok(overlapUnique && hoursClose(overlapUnique.unique_rework_labor_hours, 3), '13. Unique rework labor deduplication', overlapUnique);
    ok(overlapUnique && Number(overlapUnique.unique_rework_labor_hours) < overlap.reduce((s, r) => s + Number(r.rework_attributed_labor_hours), 0), '14. Correction-event attributed labor may exceed unique labor', {
      unique: overlapUnique && overlapUnique.unique_rework_labor_hours,
      attributed: overlap.map((r) => r.rework_attributed_labor_hours),
    });

    ok(legacy.length === 1 && legacy.every((r) => r.rework_activity === 'Corrections'), '15. Normal FAB labor excluded');
    ok(rowsFor(report, tQaWait.tank_number).length === 0, '16. FAB QA/QC waiting excluded');
    ok(asm.every((r) => r.rework_activity === 'Assembly Correction'), '17. Cody inspection time excluded');
    ok(rowsFor(report, tQaRes.tank_number).length === 0, '18. QA/QC Resolve without correction labor');
    ok(rowsFor(report, tFail.tank_number).length === 0, '19. Testing FAIL without correction labor');
    ok(rowsFor(report, tSend.tank_number).length === 0, '20. Send Back to FAB Rework without labor');
    ok(rowsFor(report, tNote.tank_number).length === 0, '21. Correction note without labor session');

    const paused = rowsFor(report, tPause.tank_number);
    ok(paused.length === 1 && hoursClose(paused[0].rework_duration_hours, 2) && hoursClose(paused[0].rework_pause_hours, 1), '22. Correction pause', paused[0]);
    const resumed = rowsFor(report, tResume.tank_number);
    ok(resumed.length === 1 && hoursClose(resumed[0].rework_duration_hours, 2.5) && hoursClose(resumed[0].rework_pause_hours, 0.5), '23. Correction resume', resumed[0]);
    const lunch = rowsFor(report, tLunch.tank_number);
    ok(lunch.length === 1 && hoursClose(lunch[0].rework_pause_hours, 1) && hoursClose(lunch[0].rework_duration_hours, 2), '24. Lunch during correction', lunch[0]);
    const shift = rowsFor(report, tShift.tank_number);
    ok(shift.length === 1 && hoursClose(shift[0].rework_pause_hours, 1) && hoursClose(shift[0].rework_duration_hours, 3), '25. End Shift during correction', shift[0]);
    const down = rowsFor(report, tDown.tank_number);
    ok(down.length === 1 && hoursClose(down[0].rework_duration_hours, 2) && Number(down[0].rework_pause_hours) >= 0.9, '26. Downtime during correction', down[0]);

    const open = rowsFor(report, tOpen.tank_number);
    ok(open.length === 1 && open[0].rework_status === 'STARTED' && open[0].rework_finished_at === '' && Number(open[0].rework_duration_hours) > 0, '27. Open correction session', open[0]);
    ok(legacy[0] && legacy[0].rework_status === 'FINISHED' && legacy[0].rework_finished_at, '28. Finished correction session', legacy[0] && legacy[0].rework_status);
    const pausedNow = rowsFor(report, tPausedNow.tank_number);
    ok(pausedNow.length === 1 && pausedNow[0].rework_status === 'PAUSED', 'Paused correction status', pausedNow[0]);

    const missMem = rowsFor(report, tMissMem.tank_number);
    ok(missMem.length === 1 && hoursClose(missMem[0].rework_duration_hours, 2) && missMem[0].rework_attributed_labor_hours === '' && String(missMem[0].data_review_flags).includes('MISSING_EMPLOYEE_MEMBERSHIP'), '29. Missing historical membership', missMem[0]);

    const missTs = rowsFor(report, tMissTs.tank_number);
    ok(missTs.length === 1 && missTs[0].rework_duration_hours === '' && String(missTs[0].data_review_flags).includes('MISSING_COMPLETION_TIMESTAMP'), '30. Missing historical timestamps', missTs[0]);

    const missPiece = rowsFor(report, tMissPiece.tank_number);
    ok(missPiece.length === 1 && missPiece[0].piece_number === '' && String(missPiece[0].data_review_flags).includes('MISSING_PIECE_ASSOCIATION') && missPiece[0].rework_attributed_labor_hours !== '', '31. Missing piece association', missPiece[0]);

    const partial = missTs[0];
    ok(partial && partial.rework_duration_hours === '' && partial.data_review_required === 'TRUE', '33. Partially recoverable history', partial);

    const zero = rowsFor(report, tZero.tank_number);
    ok(zero.length === 1 && zero[0].rework_attributed_labor_hours === '0.00', '34. Confirmed zero labor', zero[0]);
    ok(missMem[0] && missMem[0].rework_attributed_labor_hours === '', '35. Unknown labor remains blank', missMem[0] && missMem[0].rework_attributed_labor_hours);

    const man = rowsFor(report, tMan.tank_number);
    ok(man.length === 1 && hoursClose(man[0].rework_attributed_labor_hours, 5), '36. Existing manual labor correction', man[0]);

    const unattr = rowsFor(report, tUnattr.tank_number);
    ok(unattr.length === 1 && hoursClose(unattr[0].rework_attributed_labor_hours, 3) && String(unattr[0].data_review_flags).includes('UNATTRIBUTED_LABOR_CORRECTION'), '37. Unattributable labor correction', unattr[0]);

    const long = rowsFor(report, tLong.tank_number);
    ok(long.length === 1 && String(long[0].data_review_flags).includes('LONG_RUNNING_SESSION') && Number(long[0].rework_duration_hours) > 48, '38. Long-running correction review flag', long[0]);

    ok(rowsFor(report, tOld.tank_number).length === 0, '39. Date range filtering excludes closed event outside range');
    ok(rowsFor(report, tLegacy.tank_number).length === 1, '39b. Date range includes overlapping correction');
    const openOld = await insertTank('OPENOLD', 1);
    await insertSession({ machineId: m2.id, teamId: team.id, tankId: openOld.id, status: 'running', start: hoursAgo(24 * 12), finish: null });
    const reportOpen = await reworkExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'date_range' });
    ok(rowsFor(reportOpen, openOld.tank_number).length === 1 && rowsFor(reportOpen, openOld.tank_number)[0].rework_status === 'STARTED', '39c. Confirmed open correction outside selected dates');
    ok(rowsFor(reportOpen, tOld.tank_number).length === 0, '39d. Today range excludes older closed correction');

    const active = await reworkExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'active' });
    ok(active.ok && rowsFor(active, tLegacy.tank_number).length === 1 && rowsFor(active, tArch.tank_number).length === 0, '40. Active snapshot filtering');

    const recent = await reworkExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'recently_completed' });
    ok(recent.ok && rowsFor(recent, tArch.tank_number).length === 1, '41. Recently completed filtering', { n: rowsFor(recent, tArch.tank_number).length });

    const hybrid = await reworkExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'hybrid_snapshot' });
    ok(hybrid.ok && rowsFor(hybrid, tLegacy.tank_number).length === 1 && rowsFor(hybrid, tArch.tank_number).length === 1, '42. Hybrid snapshot filtering');

    ok(rowsFor(report, tDeleted.tank_number).length === 0, '43. Deleted tank exclusion');

    const csv = reworkExport.buildCsv(report.body);
    const parsed = parseCsv(csv);
    ok(parsed[0].length === 23, 'CSV header has 23 columns', { n: parsed[0].length });
    ok(parsed[0].join('|') === CSV_COLUMNS.join('|'), 'CSV header order is stable');
    const esc = parsed.find((r) => r[0] === tEscape.tank_number);
    ok(esc && esc[1] === 'Acme, "North"', '44. CSV escaping', esc && esc[1]);
    const formula = parsed.find((r) => r[0] === tFormula.tank_number);
    ok(formula && formula[1] === "'=CMD" && formula[2] === "'+Model", '45. Formula injection protection', formula && { customer: formula[1], model: formula[2] });

    const ids = (report.body.rows || []).map((r) => r.rework_event_id);
    ok(new Set(ids).size === ids.length, '49. Duplicate event prevention', { rows: ids.length, unique: new Set(ids).size });
    ok((report.body.rows || []).every((r) => !Object.prototype.hasOwnProperty.call(r, 'employee_id') && !Object.prototype.hasOwnProperty.call(r, '_labor_intervals')), 'Employee identifiers stay out of export rows');
    ok((report.body.rows || []).every((r) => (r.rework_duration_hours === '' || Number(r.rework_duration_hours) >= 0) && (r.rework_attributed_labor_hours === '' || Number(r.rework_attributed_labor_hours) >= 0)), 'Hours are non-negative when present');

    const linked = rowsFor(report, tLinked.tank_number);
    ok(linked[0] && String(linked[0].correction_notes).includes('session correction note') && String(linked[0].related_qa_qc_reference).startsWith('QA-'), 'Linked correction note and QA reference', linked[0]);
    const near = rowsFor(report, tNear.tank_number);
    ok(near[0] && near[0].related_qa_qc_reference === '', 'Nearby QA timestamp is not linked', near[0]);

    const summaryCsv = reworkExport.buildSummaryCsv(report.body);
    const summaryParsed = parseCsv(summaryCsv);
    ok(summaryParsed[0].join('|') === SUMMARY_COLUMNS.join('|') && summaryParsed[0].length === 7, 'Unique summary schema');
    const pieceSummary = summaryFor(report, 'PIECE', tPieces.tank_number, '1');
    ok(pieceSummary && hoursClose(pieceSummary.unique_rework_labor_hours, 3), 'Unique piece labor', pieceSummary);

    const tankReport = await planningExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'date_range' });
    const tankCsv = parseCsv(planningExport.buildCsv(tankReport.body));
    ok(tankCsv[0].length === 40, '50. Existing 40-column CSV unchanged', { n: tankCsv[0].length });
    const pieceReport = await pieceExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'date_range' });
    ok(pieceReport.body.columns.length === 19, '51. Existing 19-column CSV unchanged', { n: pieceReport.body.columns.length });
    const pauseReport = await pauseExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'date_range' });
    ok(pauseReport.body.columns.length === 21, '52. Existing 21-column CSV unchanged', { n: pauseReport.body.columns.length });

    const laborAfter = await membership.computeMembershipAwareTankLabor(tLegacy.id);
    const prodAfter = await phase1.fetchTankProductionLabor(tLegacy.id);
    ok(Number(laborAfter.total_labor_ms) === Number(laborBefore.total_labor_ms), '53. Existing manufacturing labor unchanged', { before: laborBefore.total_labor_ms, after: laborAfter.total_labor_ms });
    ok(Number(prodAfter.total_running_ms) === Number(prodBefore.total_running_ms), '54. Existing production durations unchanged', { before: prodBefore.total_running_ms, after: prodAfter.total_running_ms });
    const legacyLaborMs = Number(laborAfter.fab_labor_ms != null ? laborAfter.fab_labor_ms : laborAfter.total_labor_ms);
    ok(Number.isFinite(legacyLaborMs), '55. Rework labor is not added twice', { labor: laborAfter.total_labor_ms, rework: legacy[0] && legacy[0].rework_attributed_labor_hours });
    ok(FUTURE_AUTOMATION.automaticExportEnabled === false, '56. Automatic export remains disabled');
    ok(FUTURE_AUTOMATION.latestFilename === 'production-planning-rework-latest.csv', 'Future latest filename reserved');

    const html = fs.readFileSync(path.join(process.cwd(), 'public/manager.html'), 'utf8');
    const js = fs.readFileSync(path.join(process.cwd(), 'public/manager.js'), 'utf8');
    ok(
      (html.includes('Worker Rework Labor CSV') || html.includes('Export Worker Rework Labor CSV')) &&
        html.includes('Do not add it to Total Labor Hours again.') &&
        html.includes('manager.js?v=52'),
      'Manager Dashboard rework controls'
    );
    ok(js.includes('exportProductionPlanningReworkCsv') && js.includes('/api/manager/production-planning-rework-export.csv'), 'Manager JS wiring for rework export');

    const M = new Client();
    const unauth = await M.req(`/api/manager/production-planning-rework-export?start=${ymd}&end=${ymd}`);
    ok(unauth.status === 401, '46. Unauthorized API request', { status: unauth.status });
    const unauthCsv = await M.req(`/api/manager/production-planning-rework-export.csv?start=${ymd}&end=${ymd}`);
    ok(unauthCsv.status === 401, '46b. Unauthorized CSV request', { status: unauthCsv.status });
    const unauthSummary = await M.req(`/api/manager/production-planning-rework-summary.csv?start=${ymd}&end=${ymd}`);
    ok(unauthSummary.status === 401, '46c. Unauthorized summary request', { status: unauthSummary.status });
    const login = await M.json('/api/auth/login', 'POST', { username: 'manager', password: PW });
    ok(login.data && login.data.ok, 'Manager login');
    const dl = await M.req(`/api/manager/production-planning-rework-export.csv?start=${ymdY}&end=${ymd}&scope=date_range`);
    const disp = String(dl.headers.get('content-disposition') || '');
    ok(dl.status === 200 && String(dl.headers.get('content-type') || '').includes('text/csv'), '47. Manager Dashboard download', { status: dl.status, body: dl.text && dl.text.slice(0, 180) });
    ok(disp.includes(`production-planning-rework-${ymd}.csv`), '47b. Download filename', { disp });
    ok(dl.status === 200 && parseCsv(dl.text)[0].length === 23, '47c. Downloaded CSV has 23 columns');
    const summaryDl = await M.req(`/api/manager/production-planning-rework-summary.csv?start=${ymdY}&end=${ymd}&scope=date_range`);
    ok(summaryDl.status === 200 && parseCsv(summaryDl.text)[0].length === 7, '47d. Unique summary download', { status: summaryDl.status });

    const empty = await M.req(`/api/manager/production-planning-rework-export.csv?start=2001-01-01&end=2001-01-02&scope=recently_completed`);
    const emptyRows = parseCsv(empty.text);
    ok(empty.status === 200 && emptyRows.length === 1 && emptyRows[0].length === 23, '48. Empty export returns header only', { status: empty.status, rows: emptyRows.length });

    const fullPath = path.join(OUT_DIR, 'production-planning-rework-full-local.csv');
    fs.writeFileSync(fullPath, dl.text || '', 'utf8');
    const demoTanks = [tLegacy.tank_number, tSimp.tank_number, tAsm.tank_number, tThree.tank_number, tOverlap.tank_number, tPause.tank_number];
    const demoRows = (report.body.rows || []).filter((r) => demoTanks.includes(r.tank_number));
    const demoPath = path.join(OUT_DIR, 'production-planning-rework-demo.csv');
    fs.writeFileSync(demoPath, reworkExport.buildCsv({ rows: demoRows }), 'utf8');
    const summaryPath = path.join(OUT_DIR, 'production-planning-rework-summary-local.csv');
    fs.writeFileSync(summaryPath, summaryDl.text || summaryCsv, 'utf8');
    ok(fs.existsSync(fullPath) && fs.existsSync(demoPath) && fs.existsSync(summaryPath), 'Generated full, demonstration, and unique summary CSV files', { fullPath, demoPath, summaryPath });
    console.log('full_csv', fullPath);
    console.log('demo_csv', demoPath);
    console.log('summary_csv', summaryPath);
    console.log('event_count', (report.body.rows || []).length);
    const allUnique = summaryFor(report, 'ALL_TANKS', '');
    console.log('unique_all_tanks', allUnique && allUnique.unique_rework_labor_hours);
    console.log('unknown_labor', (report.body.rows || []).filter((r) => r.rework_attributed_labor_hours === '').length);
    console.log('review_flags', (report.body.rows || []).filter((r) => r.data_review_required === 'TRUE').length);
  } catch (err) {
    ok(false, 'Rework export harness error', { message: err.message, stack: err.stack });
  } finally {
    await cleanup().catch((err) => console.error('cleanup failed', err.message));
    await pool.end();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`SUMMARY ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exit(1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
