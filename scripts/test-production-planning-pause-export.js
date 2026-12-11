'use strict';

/**
 * Detailed pause reasons export regression.
 * Local PostgreSQL only. Creates and removes ZZPAUSE fixtures.
 */
const fs = require('fs');
const path = require('path');
process.chdir(path.join(__dirname, '..'));
require('./load-env');
const { Pool } = require('pg');
const { parseDatabaseUrl, isLocalHost, isNeonUrl } = require('./db-config');
const { createProductionPlanningExport } = require('./production-planning-export');
const { createProductionPlanningPieceExport } = require('./production-planning-piece-export');
const { createProductionPlanningPauseExport, CSV_COLUMNS, FUTURE_AUTOMATION } = require('./production-planning-pause-export');
const { createPhase1ProductionLogic } = require('./phase1-production-logic');
const { createPhase2AssemblyTesting } = require('./phase2-assembly-testing');
const { createTankDepartments } = require('./tank-departments');
const { createTeamMembershipAndLabor } = require('./team-membership-labor');

const BASE = process.env.PLANNING_EXPORT_BASE_URL || 'http://127.0.0.1:3000';
const PW = process.env.DEFAULT_MANAGER_PASSWORD || 'manager123';
const stamp = String(Date.now()).slice(-7);
const OUT_DIR = path.join(process.env.TEMP || process.env.TMP || 'C:/Users/POS/AppData/Local/Temp', 'planning-pause-export');
const raw = process.env.DATABASE_URL;
const db = parseDatabaseUrl(raw);
if (!isLocalHost(db.host) || isNeonUrl(raw) || db.database !== 'factory_scan_clock') {
  console.error('Refuse non-local DB');
  process.exit(2);
}

const results = [];
function ok(cond, name, detail) {
  results.push({ ok: !!cond, name, detail });
  console.log((cond ? 'PASS ' : 'FAIL ') + name, detail ? JSON.stringify(detail).slice(0, 360) : '');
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
  return actual !== '' && Math.abs(Number(actual) - Number(expected)) <= tol;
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

  const created = { tanks: [], machines: [], teams: [], employees: [] };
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
  const membership = createTeamMembershipAndLabor(pool, {
    nowIso: () => new Date().toISOString(),
    sessionElapsedMs: phase1.sessionElapsedMs,
    isProductionPhaseCode: (code) => String(code || '').trim().toUpperCase() !== 'PART_COMPLETE',
  });

  async function insertMachine(tag, workflow, simplified) {
    const code = `ZZPS-${tag}-${stamp}`.slice(0, 40);
    const { rows } = await pool.query(
      `INSERT INTO machines (name, code, barcode, kiosk_slug, sort_order, active, workflow, fab_simplified, created_at, updated_at)
       VALUES ($1,$2,$3,$4,999,1,$5,$6,NOW(),NOW()) RETURNING *`,
      [`ZZPS ${tag} ${stamp}`, code, code, `zzps-${tag}-${stamp}`, workflow || 'winding', simplified ? 1 : 0]
    );
    created.machines.push(Number(rows[0].id));
    return rows[0];
  }

  async function insertTeam(tag) {
    const { rows } = await pool.query(
      `INSERT INTO teams (name, barcode, active, created_at, updated_at)
       VALUES ($1,$2,1,NOW(),NOW()) RETURNING *`,
      [`ZZPS ${tag} ${stamp}`, `ZZPS-${tag}-${stamp}`]
    );
    created.teams.push(Number(rows[0].id));
    return rows[0];
  }

  async function insertEmployee(tag) {
    const { rows } = await pool.query(
      `INSERT INTO employees (code, name, is_active, hourly_rate, created_at, updated_at)
       VALUES ($1,$2,1,25,NOW(),NOW()) RETURNING *`,
      [`ZZPS_${tag}_${stamp}`, `ZZPS ${tag} ${stamp}`]
    );
    created.employees.push(Number(rows[0].id));
    return rows[0];
  }

  async function insertTank(tag, pieces, extra = {}) {
    const tankNumber = `ZZPS-${tag}-${stamp}`.toUpperCase();
    const { rows } = await pool.query(
      `INSERT INTO tanks (tank_number, description, status, customer, model, created_at, updated_at, piece_count, current_piece_number)
       VALUES ($1,'zzpause-fixture',$2,$3,$4,NOW(),NOW(),$5,1) RETURNING *`,
      [tankNumber, extra.status || 'active', extra.customer || 'Pause Customer', extra.model || 'Pause Model', pieces]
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
    const { rows } = await pool.query(
      `INSERT INTO machine_sessions
         (machine_id, team_id, tank_id, piece_number, piece_id, activity_code, activity_name, status, stop_reason,
          started_at, stopped_at, finished_at, notes, created_at, updated_at)
       VALUES ($1,$2,$3,$4,(SELECT id FROM tank_pieces WHERE tank_id = $3 AND piece_number = $4),
               $5,$6,$7,$8,$9::timestamptz,$10::timestamptz,$11::timestamptz,$12,NOW(),NOW())
       RETURNING id`,
      [
        opts.machineId,
        opts.teamId,
        opts.tankId,
        opts.piece == null ? 1 : opts.piece,
        opts.activity || 'WIND',
        opts.activityName || opts.activity || 'Wind',
        opts.status || 'finished',
        opts.stopReason || null,
        iso(opts.start),
        opts.stop ? iso(opts.stop) : null,
        opts.finish ? iso(opts.finish) : null,
        opts.notes || null,
      ]
    );
    return Number(rows[0].id);
  }

  async function addPause(sessionId, reason, start, end, durationMs) {
    const { rows } = await pool.query(
      `INSERT INTO machine_session_pauses (session_id, pause_reason, started_at, ended_at, duration_ms, source, created_at)
       VALUES ($1,$2,$3::timestamptz,$4::timestamptz,$5,'pause_test',NOW()) RETURNING id`,
      [sessionId, reason, iso(start), end ? iso(end) : null, durationMs == null ? (end ? Math.max(0, end - start) : null) : durationMs]
    );
    return Number(rows[0].id);
  }

  async function addDowntime(opts) {
    const { rows } = await pool.query(
      `INSERT INTO downtime_intervals
         (machine_id, tank_id, tank_number, session_id, team_id, phase_code, phase_name, piece_number, reason_code, reason_note, started_at, ended_at, duration_ms, created_at)
       VALUES ($1,$2,$3,$4,$5,'WIND','Wind',$6,$7,$8,$9::timestamptz,$10::timestamptz,$11,NOW())
       RETURNING id`,
      [
        opts.machineId,
        opts.tankId,
        opts.tankNumber,
        opts.sessionId,
        opts.teamId,
        opts.piece == null ? 1 : opts.piece,
        opts.reason,
        opts.note || null,
        iso(opts.start),
        opts.end ? iso(opts.end) : null,
        opts.end ? Math.max(0, opts.end - opts.start) : null,
      ]
    );
    return Number(rows[0].id);
  }

  async function addStage(opts) {
    await pool.query(
      `INSERT INTO stage_labor_sessions (tank_id, machine_id, team_id, stage, status, started_at, ended_at, notes, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6::timestamptz,$7::timestamptz,$8,NOW(),NOW())`,
      [opts.tankId, opts.machineId, opts.teamId, opts.stage || 'ASSEMBLY', opts.status || 'stopped', iso(opts.start), opts.end ? iso(opts.end) : null, opts.notes]
    );
  }

  async function cleanup() {
    for (const tankId of created.tanks) {
      await pool.query(`UPDATE machines SET active_tank_id = NULL WHERE active_tank_id = $1`, [tankId]);
      await pool.query(`DELETE FROM machine_session_pauses WHERE session_id IN (SELECT id FROM machine_sessions WHERE tank_id = $1)`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM downtime_intervals WHERE tank_id = $1`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM alert_events WHERE tank_id = $1`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM stage_labor_sessions WHERE tank_id = $1`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM machine_sessions WHERE tank_id = $1`, [tankId]);
      await pool.query(`DELETE FROM tank_pieces WHERE tank_id = $1`, [tankId]);
      await pool.query(`DELETE FROM tanks WHERE id = $1 AND description = 'zzpause-fixture'`, [tankId]);
    }
    for (const teamId of created.teams) {
      await pool.query(`DELETE FROM employee_team_memberships WHERE team_id = $1`, [teamId]);
      await pool.query(`DELETE FROM teams WHERE id = $1`, [teamId]);
    }
    for (const machineId of created.machines) await pool.query(`DELETE FROM machines WHERE id = $1`, [machineId]);
    for (const employeeId of created.employees) await pool.query(`DELETE FROM employees WHERE id = $1`, [employeeId]);
  }

  function rowsFor(report, tankNumber) {
    return (report.body.rows || []).filter((r) => r.tank_number === tankNumber);
  }

  try {
    const m1 = await insertMachine('A', 'winding', false);
    const m2 = await insertMachine('B', 'winding', false);
    const mS = await insertMachine('S', 'winding', true);
    const mA = await insertMachine('ASM', 'assembly_testing', false);
    const team = await insertTeam('T');
    const employee = await insertEmployee('E1');
    const today = new Date();
    const ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    const tLunch = await insertTank('LUNCH', 1);
    const sLunch = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tLunch.id, piece: 1, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });
    await addPause(sLunch, 'lunch', hoursAgo(2), hoursAgo(1.5));

    const tOpenLunch = await insertTank('OPENL', 1);
    const sOpenLunch = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tOpenLunch.id, piece: 1, status: 'stopped', stopReason: 'lunch', start: hoursAgo(2), stop: hoursAgo(1) });
    await addPause(sOpenLunch, 'lunch', hoursAgo(1), null);

    const tBreak = await insertTank('BREAK', 1);
    const sBreak = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tBreak.id, piece: 1, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });
    await addPause(sBreak, 'break', hoursAgo(2), hoursAgo(1.75));

    const tShift = await insertTank('SHIFT', 1);
    const sShift = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tShift.id, piece: 1, status: 'finished', stopReason: 'end_shift', start: hoursAgo(30), finish: hoursAgo(28) });
    await addPause(sShift, 'end_shift', hoursAgo(28), hoursAgo(27));
    await insertSession({ machineId: m1.id, teamId: team.id, tankId: tShift.id, piece: 1, status: 'finished', start: hoursAgo(4), finish: hoursAgo(3) });

    async function downtimeTank(tag, reason, note) {
      const tank = await insertTank(tag, 1);
      const sid = await insertSession({
        machineId: m1.id, teamId: team.id, tankId: tank.id, piece: 1,
        status: 'finished', stopReason: 'downtime', start: hoursAgo(3), finish: hoursAgo(1), notes: note || null,
      });
      const start = hoursAgo(2);
      const end = hoursAgo(1.5);
      await addPause(sid, 'downtime', start, end);
      await addDowntime({
        machineId: m1.id, tankId: tank.id, tankNumber: tank.tank_number, sessionId: sid, teamId: team.id,
        piece: 1, reason, note, start, end,
      });
      return tank;
    }

    const tMaterial = await downtimeTank('MAT', 'material_unavailable', 'need resin');
    const tEquip = await downtimeTank('EQP', 'equipment_issue', null);
    const tMold = await downtimeTank('MOLD', 'mold_issue', null);
    const tHistWait = await downtimeTank('WAIT', 'material_wait', null);
    const tTool = await downtimeTank('TOOL', 'tooling', null);
    const tUnknown = await downtimeTank('UNK', 'custom_legacy_code', null);

    const tMaint = await insertTank('MAINT', 1);
    const sMaint = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tMaint.id, piece: 1, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });
    await addPause(sMaint, 'maintenance', hoursAgo(2), hoursAgo(1.5));

    const tQa = await insertTank('QA', 2);
    const sQa = await insertSession({
      machineId: m1.id, teamId: team.id, tankId: tQa.id, piece: 1,
      status: 'stopped', stopReason: 'qa_qc', start: hoursAgo(3), stop: hoursAgo(1), activity: 'HOT_COAT', activityName: 'Hot Coat',
    });
    await addPause(sQa, 'qa_qc', hoursAgo(1), null);
    await pool.query(
      `INSERT INTO alert_events (machine_id, team_id, tank_id, session_id, alert_type, alert_code, status, reported_at, notes, piece_number, created_at)
       VALUES ($1,$2,$3,$4,'qa_qc','ALERT:QA_QC','open',$5::timestamptz,$6,1,NOW())`,
      [m1.id, team.id, tQa.id, sQa, iso(hoursAgo(1)), 'qa pause note']
    );
    const sQaRun = await insertSession({ machineId: m2.id, teamId: team.id, tankId: tQa.id, piece: 2, status: 'running', start: hoursAgo(3), activity: 'HOT_COAT', activityName: 'Hot Coat' });
    void sQaRun;

    const tQaRes = await insertTank('QARES', 1);
    const sQaRes = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tQaRes.id, piece: 1, status: 'running', start: hoursAgo(3), activity: 'HOT_COAT', activityName: 'Hot Coat' });
    await addPause(sQaRes, 'qa_qc', hoursAgo(2), hoursAgo(1));
    await pool.query(
      `INSERT INTO alert_events (machine_id, team_id, tank_id, session_id, alert_type, alert_code, status, reported_at, notes, resolution_note, resolved_at, piece_number, created_at)
       VALUES ($1,$2,$3,$4,'qa_qc','ALERT:QA_QC','resolved',$5::timestamptz,'qa resolved note','fixed', $6::timestamptz,1,NOW())`,
      [m1.id, team.id, tQaRes.id, sQaRes, iso(hoursAgo(2)), iso(hoursAgo(1))]
    );

    const tMulti = await insertTank('MULTI', 2);
    const sMulti = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tMulti.id, piece: 1, status: 'finished', start: hoursAgo(4), finish: hoursAgo(1) });
    await addPause(sMulti, 'break', hoursAgo(3.5), hoursAgo(3.25));
    await addPause(sMulti, 'lunch', hoursAgo(2.5), hoursAgo(2));
    const sMulti2 = await insertSession({ machineId: m2.id, teamId: team.id, tankId: tMulti.id, piece: 2, status: 'stopped', stopReason: 'lunch', start: hoursAgo(2), stop: hoursAgo(1) });
    await addPause(sMulti2, 'lunch', hoursAgo(1), null);
    const sMulti1Open = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tMulti.id, piece: 1, status: 'stopped', stopReason: 'break', start: hoursAgo(1.2), stop: hoursAgo(0.8) });
    await addPause(sMulti1Open, 'break', hoursAgo(0.8), null);

    const tSimp = await insertTank('SIMP', 1);
    const sSimp = await insertSession({
      machineId: mS.id, teamId: team.id, tankId: tSimp.id, piece: 1,
      status: 'finished', start: hoursAgo(3), finish: hoursAgo(1), activity: 'FAB_PRODUCTION', activityName: 'Fabrication Production',
    });
    await addPause(sSimp, 'lunch', hoursAgo(2), hoursAgo(1.5));

    const tMix = await insertTank('MIX', 1);
    const sMixA = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tMix.id, piece: 1, status: 'finished', start: hoursAgo(5), finish: hoursAgo(4) });
    await addPause(sMixA, 'break', hoursAgo(4.5), hoursAgo(4.25));
    const sMixB = await insertSession({
      machineId: mS.id, teamId: team.id, tankId: tMix.id, piece: 1,
      status: 'finished', start: hoursAgo(3), finish: hoursAgo(2), activity: 'FAB_PRODUCTION', activityName: 'Fabrication Production',
    });
    await addPause(sMixB, 'lunch', hoursAgo(2.5), hoursAgo(2.25));

    const tOverlap = await insertTank('OVLP', 2);
    const sOv1 = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tOverlap.id, piece: 1, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });
    const sOv2 = await insertSession({ machineId: m2.id, teamId: team.id, tankId: tOverlap.id, piece: 2, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });
    await addPause(sOv1, 'lunch', hoursAgo(2), hoursAgo(1.5));
    await addPause(sOv2, 'break', hoursAgo(2), hoursAgo(1.5));

    const tMissStart = await insertTank('NOSTART', 1);
    await insertSession({
      machineId: m1.id, teamId: team.id, tankId: tMissStart.id, piece: 1,
      status: 'stopped', stopReason: 'lunch', start: hoursAgo(2), stop: null,
    });

    const tMissEnd = await insertTank('NOEND', 1);
    const sMissEnd = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tMissEnd.id, piece: 1, status: 'finished', stopReason: 'lunch', start: hoursAgo(3), finish: hoursAgo(1) });
    await addPause(sMissEnd, 'lunch', hoursAgo(2), null);

    const tInvalid = await insertTank('BADTS', 1);
    const sInvalid = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tInvalid.id, piece: 1, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });
    await addPause(sInvalid, 'lunch', hoursAgo(1), hoursAgo(2), 0);

    const tZero = await insertTank('ZERO', 1);
    const sZero = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tZero.id, piece: 1, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });
    const zeroAt = hoursAgo(2);
    await addPause(sZero, 'break', zeroAt, zeroAt, 0);

    const tAsmLunch = await insertTank('ASML', 2, { status: 'assembly_in_progress' });
    await addStage({ tankId: tAsmLunch.id, machineId: mA.id, teamId: team.id, stage: 'ASSEMBLY', status: 'stopped', start: hoursAgo(3), end: hoursAgo(1), notes: 'LUNCH' });

    const tAsmHist = await insertTank('ASMH', 1, { status: 'assembly_in_progress' });
    await addStage({ tankId: tAsmHist.id, machineId: mA.id, teamId: team.id, stage: 'ASSEMBLY', status: 'stopped', start: hoursAgo(4), end: hoursAgo(2), notes: 'END_SHIFT' });

    const tTest = await insertTank('TEST', 1, { status: 'testing_in_progress' });
    await addStage({ tankId: tTest.id, machineId: mA.id, teamId: team.id, stage: 'TESTING', status: 'stopped', start: hoursAgo(3), end: hoursAgo(1), notes: 'Closed: Testing is QA-only (no production labor).' });

    const tMove = await insertTank('MOVE', 1);
    const sMove = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tMove.id, piece: 1, status: 'running', start: hoursAgo(2) });
    await pool.query(
      `INSERT INTO employee_team_memberships (employee_id, team_id, joined_at, left_at, source, reason)
       VALUES ($1,$2,$3::timestamptz,$4::timestamptz,'pause_test','transfer')`,
      [employee.id, team.id, iso(hoursAgo(3)), iso(hoursAgo(1))]
    );
    void sMove;

    const tNoPiece = await insertTank('NOPIECE', 2);
    const sNoPiece = await pool.query(
      `INSERT INTO machine_sessions
         (machine_id, team_id, tank_id, piece_number, piece_id, activity_code, activity_name, status, started_at, finished_at, created_at, updated_at)
       VALUES ($1,$2,$3,NULL,NULL,'WIND','Wind','finished',$4::timestamptz,$5::timestamptz,NOW(),NOW())
       RETURNING id`,
      [m1.id, team.id, tNoPiece.id, iso(hoursAgo(3)), iso(hoursAgo(1))]
    );
    await addPause(Number(sNoPiece.rows[0].id), 'lunch', hoursAgo(2), hoursAgo(1.5));

    const tOld = await insertTank('OLD', 1);
    const sOld = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tOld.id, piece: 1, status: 'finished', start: hoursAgo(24 * 10), finish: hoursAgo(24 * 10 - 2) });
    await addPause(sOld, 'lunch', hoursAgo(24 * 10 - 1), hoursAgo(24 * 10 - 0.5));

    const tOpenOld = await insertTank('OPENOLD', 1);
    const sOpenOld = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tOpenOld.id, piece: 1, status: 'stopped', stopReason: 'lunch', start: hoursAgo(24 * 8), stop: hoursAgo(24 * 8 - 1) });
    await addPause(sOpenOld, 'lunch', hoursAgo(24 * 8 - 1), null);

    const tArch = await insertTank('ARCH', 1, { status: 'archived' });
    await pool.query(`UPDATE tanks SET status='archived', completed_at=NOW(), fab_completed_at=NOW() WHERE id=$1`, [tArch.id]);
    const sArch = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tArch.id, piece: 1, status: 'finished', start: hoursAgo(4), finish: hoursAgo(2) });
    await addPause(sArch, 'lunch', hoursAgo(3), hoursAgo(2.5));

    const tDeleted = await insertTank('DEL', 1);
    const sDeleted = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tDeleted.id, piece: 1, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });
    await addPause(sDeleted, 'lunch', hoursAgo(2), hoursAgo(1.5));
    await pool.query(`UPDATE tanks SET deleted_at = NOW() WHERE id = $1`, [tDeleted.id]);

    const tEscape = await insertTank('ESC', 1, { customer: 'Acme, "North"', model: 'Model, X' });
    const sEscape = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tEscape.id, piece: 1, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });
    await addPause(sEscape, 'lunch', hoursAgo(2), hoursAgo(1.5));

    const tFormula = await insertTank('FORM', 1, { customer: '=CMD', model: '+Model' });
    const sFormula = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tFormula.id, piece: 1, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });
    await addPause(sFormula, 'lunch', hoursAgo(2), hoursAgo(1.5));

    const tLongLunch = await insertTank('LLUNCH', 1);
    const sLongLunch = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tLongLunch.id, piece: 1, status: 'stopped', stopReason: 'lunch', start: hoursAgo(4), stop: hoursAgo(3) });
    await addPause(sLongLunch, 'lunch', hoursAgo(3), null);

    const tLongBreak = await insertTank('LBREAK', 1);
    const sLongBreak = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tLongBreak.id, piece: 1, status: 'stopped', stopReason: 'break', start: hoursAgo(3), stop: hoursAgo(2) });
    await addPause(sLongBreak, 'break', hoursAgo(2), null);

    const tLongMat = await insertTank('LMAT', 1);
    const sLongMat = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tLongMat.id, piece: 1, status: 'finished', stopReason: 'downtime', start: hoursAgo(52), finish: hoursAgo(0.2) });
    await addPause(sLongMat, 'downtime', hoursAgo(50), hoursAgo(0.5));
    await addDowntime({
      machineId: m1.id, tankId: tLongMat.id, tankNumber: tLongMat.tank_number, sessionId: sLongMat, teamId: team.id,
      piece: 1, reason: 'material_unavailable', note: 'long material wait', start: hoursAgo(50), end: hoursAgo(0.5),
    });

    const tLongQa = await insertTank('LQA', 1);
    const sLongQa = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tLongQa.id, piece: 1, status: 'stopped', stopReason: 'qa_qc', start: hoursAgo(52), stop: hoursAgo(50) });
    await addPause(sLongQa, 'qa_qc', hoursAgo(50), null);

    const tLongMaint = await insertTank('LMAINT', 1);
    const sLongMaint = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tLongMaint.id, piece: 1, status: 'stopped', stopReason: 'maintenance', start: hoursAgo(52), stop: hoursAgo(50) });
    await addPause(sLongMaint, 'maintenance', hoursAgo(50), null);

    const tShiftOpen = await insertTank('SHIFTOPEN', 1);
    const sShiftOpen = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tShiftOpen.id, piece: 1, status: 'stopped', stopReason: 'end_shift', start: hoursAgo(5), stop: hoursAgo(3) });
    await addPause(sShiftOpen, 'end_shift', hoursAgo(3), null);

    const friday = new Date('2026-12-04T22:00:00.000Z').getTime();
    const monday = new Date('2026-12-07T14:00:00.000Z').getTime();
    const tWeekend = await insertTank('WEEKEND', 1);
    const sWeekend = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tWeekend.id, piece: 1, status: 'stopped', stopReason: 'end_shift', start: friday - 4 * 3600000, stop: friday });
    await addPause(sWeekend, 'end_shift', friday, null);
    await insertSession({ machineId: m1.id, teamId: team.id, tankId: tWeekend.id, piece: 1, status: 'finished', start: monday, finish: monday + 2 * 3600000 });

    const tShiftBlank = await insertTank('SHIFTBLANK', 1);
    await insertSession({ machineId: m1.id, teamId: team.id, tankId: tShiftBlank.id, piece: 1, status: 'finished', stopReason: 'end_shift', start: hoursAgo(6), stop: hoursAgo(4), finish: hoursAgo(4) });

    const tNear = await insertTank('NEAR', 2);
    const sNear1 = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tNear.id, piece: 1, status: 'finished', stopReason: 'downtime', start: hoursAgo(3), finish: hoursAgo(1) });
    const sNear2 = await insertSession({ machineId: m2.id, teamId: team.id, tankId: tNear.id, piece: 2, status: 'finished', stopReason: 'downtime', start: hoursAgo(3), finish: hoursAgo(1) });
    const nearStart = hoursAgo(2);
    await addPause(sNear1, 'downtime', nearStart, nearStart + 30 * 60000);
    await addPause(sNear2, 'downtime', nearStart + 2000, nearStart + 2000 + 20 * 60000);
    await addDowntime({
      machineId: m1.id, tankId: tNear.id, tankNumber: tNear.tank_number, sessionId: sNear1, teamId: team.id,
      piece: 1, reason: 'material_unavailable', note: 'near one', start: nearStart, end: nearStart + 30 * 60000,
    });
    await addDowntime({
      machineId: m2.id, tankId: tNear.id, tankNumber: tNear.tank_number, sessionId: sNear2, teamId: team.id,
      piece: 2, reason: 'equipment_issue', note: 'near two', start: nearStart + 2000, end: nearStart + 2000 + 20 * 60000,
    });

    const tNearSame = await insertTank('NEARSAME', 1);
    const sNearSame = await insertSession({ machineId: m1.id, teamId: team.id, tankId: tNearSame.id, piece: 1, status: 'finished', stopReason: 'downtime', start: hoursAgo(3), finish: hoursAgo(1) });
    const sameStart = hoursAgo(2);
    await addPause(sNearSame, 'downtime', sameStart, sameStart + 10 * 60000);
    await addDowntime({
      machineId: m1.id, tankId: tNearSame.id, tankNumber: tNearSame.tank_number, sessionId: sNearSame, teamId: team.id,
      piece: 1, reason: 'mold_issue', note: 'same a', start: sameStart, end: sameStart + 10 * 60000,
    });
    await addDowntime({
      machineId: m1.id, tankId: tNearSame.id, tankNumber: tNearSame.tank_number, sessionId: sNearSame, teamId: team.id,
      piece: 1, reason: 'other', note: 'same b', start: sameStart + 1500, end: sameStart + 1500 + 8 * 60000,
    });

    const laborBefore = await membership.computeMembershipAwareTankLabor(tLunch.id);
    const prodBefore = await phase1.fetchTankProductionLabor(tLunch.id);

    const report = await pauseExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'date_range' });
    ok(report.ok, 'Pause report builds', { rows: report.body && report.body.rows && report.body.rows.length });
    ok(report.body.schema_version === 'production_pause_export_v1.0', 'Schema version production_pause_export_v1.0');
    ok(report.body.columns.length === 21 && CSV_COLUMNS.join('|') === report.body.columns.join('|'), 'Stable 21-column header');

    const lunch = rowsFor(report, tLunch.tank_number);
    ok(lunch.length === 1 && lunch[0].pause_reason === 'Lunch' && lunch[0].pause_status === 'RESOLVED' && hoursClose(lunch[0].pause_duration_hours, 0.5), '1. Closed lunch pause', lunch[0]);

    const openLunch = rowsFor(report, tOpenLunch.tank_number);
    ok(openLunch.length === 1 && openLunch[0].pause_status === 'OPEN' && openLunch[0].pause_ended_at === '' && Number(openLunch[0].pause_duration_hours) >= 0.9, '2. Open lunch pause', openLunch[0]);
    ok(openLunch[0] && !String(openLunch[0].data_review_flags).includes('MISSING_PAUSE_END'), '23. Confirmed open pause is not flagged missing end', openLunch[0] && openLunch[0].data_review_flags);

    const brk = rowsFor(report, tBreak.tank_number);
    ok(brk.length === 1 && brk[0].pause_reason === 'Break' && brk[0].pause_category === 'SCHEDULED', '3. Break pause', brk[0]);

    const yesterday = new Date(today.getTime() - 24 * 3600000);
    const ymdYesterday = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
    const shiftReport = await pauseExport.buildReport({ startDate: ymdYesterday, endDate: ymd, scope: 'date_range' });
    const shift = rowsFor(shiftReport, tShift.tank_number);
    ok(shift.length === 1 && shift[0].pause_reason === 'End Shift' && hoursClose(shift[0].pause_duration_hours, 1), '4. End Shift event', shift[0]);
    ok(shift.length === 1 && hoursClose(shift[0].pause_duration_hours, 1), '33. End Shift without inferred overnight downtime', shift.map((r) => r.pause_duration_hours));

    const material = rowsFor(report, tMaterial.tank_number);
    ok(material.length === 1 && material[0].pause_reason === 'Material unavailable' && material[0].original_reason_code === 'material_unavailable', '5. Material unavailable downtime', material);
    ok(material.length === 1 && material[0].data_source.includes('downtime_intervals'), '18. Duplicate downtime representations', material.map((r) => r.data_source));

    const equip = rowsFor(report, tEquip.tank_number);
    ok(equip.length === 1 && equip[0].pause_reason === 'Equipment issue', '6. Equipment issue downtime', equip[0]);
    const mold = rowsFor(report, tMold.tank_number);
    ok(mold.length === 1 && mold[0].pause_reason === 'Mold issue', '7. Mold issue downtime', mold[0]);
    const maint = rowsFor(report, tMaint.tank_number);
    ok(maint.length === 1 && maint[0].pause_reason === 'Maintenance' && maint[0].pause_category === 'MAINTENANCE', '8. Maintenance pause', maint[0]);

    const qa = rowsFor(report, tQa.tank_number);
    ok(qa.length === 1 && qa[0].pause_reason === 'QA/QC' && qa[0].pause_status === 'OPEN' && String(qa[0].piece_number) === '1', '9. FAB QA/QC pause', qa);
    ok(qa[0] && qa[0].pause_notes.includes('qa pause note'), '19. Duplicate QA/QC representations', qa[0] && qa[0].pause_notes);
    ok(qa.length === 1 && String(qa[0].piece_number) === '1', '13. One paused piece and one running piece', qa);

    const qaRes = rowsFor(report, tQaRes.tank_number);
    ok(qaRes.length === 1 && qaRes[0].pause_status === 'RESOLVED' && hoursClose(qaRes[0].pause_duration_hours, 1), '10. FAB QA/QC resolve', qaRes[0]);

    const multi = rowsFor(report, tMulti.tank_number);
    ok(multi.filter((r) => String(r.piece_number) === '1').length >= 2, '11. Multiple pauses on one piece', multi.map((r) => ({ piece: r.piece_number, reason: r.pause_reason })));
    ok(multi.some((r) => String(r.piece_number) === '1' && r.pause_status === 'OPEN') && multi.some((r) => String(r.piece_number) === '2' && r.pause_status === 'OPEN'), '12. Different pieces paused simultaneously', multi.map((r) => ({ piece: r.piece_number, status: r.pause_status })));

    const overlap = rowsFor(report, tOverlap.tank_number);
    ok(overlap.length === 2 && new Set(overlap.map((r) => r.machine)).size === 2, '14. Multiple machines', overlap.map((r) => r.machine));
    ok(overlap.length === 2, '20. Unrelated overlapping pause events', overlap.length);

    ok(lunch[0] && lunch[0].department === 'FAB', '15. Legacy Phase-Based FAB', lunch[0] && lunch[0].department);
    const simp = rowsFor(report, tSimp.tank_number);
    ok(simp.length === 1 && simp[0].related_production_activity === 'Fabrication Production', '16. Simplified FAB', simp[0]);
    const mixed = rowsFor(report, tMix.tank_number);
    ok(mixed.length === 2, '17. Mixed historical workflow', mixed.map((r) => r.pause_reason));

    const missStart = rowsFor(report, tMissStart.tank_number);
    ok(missStart.length === 1 && missStart[0].pause_started_at === '' && String(missStart[0].data_review_flags).includes('MISSING_PAUSE_START') && missStart[0].pause_duration_hours === '', '21. Missing pause start', missStart[0]);

    const missEnd = rowsFor(report, tMissEnd.tank_number);
    ok(missEnd.length === 1 && missEnd[0].pause_status === 'UNKNOWN' && missEnd[0].pause_duration_hours === '' && String(missEnd[0].data_review_flags).includes('MISSING_PAUSE_END'), '22. Missing historical pause end', missEnd[0]);
    ok(missEnd[0] && missEnd[0].pause_duration_hours === '', '28. Unknown duration remains blank', missEnd[0] && missEnd[0].pause_duration_hours);

    const invalid = rowsFor(report, tInvalid.tank_number);
    ok(invalid.length === 1 && invalid[0].pause_duration_hours === '' && String(invalid[0].data_review_flags).includes('INCONSISTENT_TIMESTAMPS'), '24. Invalid timestamps', invalid[0]);

    const hist = rowsFor(report, tHistWait.tank_number);
    const tool = rowsFor(report, tTool.tank_number);
    ok(hist.length === 1 && hist[0].original_reason_code === 'material_wait' && hist[0].pause_reason === 'Material wait', '25. Historical reason codes', hist[0]);
    ok(tool.length === 1 && tool[0].original_reason_code === 'tooling' && tool[0].pause_reason === 'Tooling', '25b. Historical tooling code', tool[0]);
    const unknown = rowsFor(report, tUnknown.tank_number);
    ok(unknown.length === 1 && unknown[0].original_reason_code === 'custom_legacy_code' && String(unknown[0].data_review_flags).includes('UNKNOWN_PAUSE_REASON'), '26. Unknown reason code', unknown[0]);

    const zero = rowsFor(report, tZero.tank_number);
    ok(zero.length === 1 && zero[0].pause_duration_hours === '0.00', '27. Confirmed zero duration', zero[0]);

    ok(lunch.length === 1 && lunch[0].pause_status === 'RESOLVED' && !String(lunch[0].data_review_flags).includes('STALE_OPEN_PAUSE') && !String(lunch[0].data_review_flags).includes('LONG_PAUSE_DURATION'), '3.4.1 Normal lunch', lunch[0]);
    const longLunch = rowsFor(report, tLongLunch.tank_number);
    ok(longLunch.length === 1 && longLunch[0].pause_status === 'OPEN' && Number(longLunch[0].pause_duration_hours) > 2 && longLunch[0].data_review_required === 'TRUE' && String(longLunch[0].data_review_flags).includes('STALE_OPEN_PAUSE') && String(longLunch[0].data_review_flags).includes('LONG_PAUSE_DURATION'), '3.4.1 Abnormally long open lunch', longLunch[0]);
    ok(brk.length === 1 && brk[0].pause_status === 'RESOLVED' && !String(brk[0].data_review_flags).includes('LONG_PAUSE_DURATION'), '3.4.1 Normal break', brk[0]);
    const longBreak = rowsFor(report, tLongBreak.tank_number);
    ok(longBreak.length === 1 && longBreak[0].pause_status === 'OPEN' && Number(longBreak[0].pause_duration_hours) > 1 && String(longBreak[0].data_review_flags).includes('STALE_OPEN_PAUSE') && longBreak[0].data_review_required === 'TRUE', '3.4.1 Abnormally long open break', longBreak[0]);
    const longMat = rowsFor(report, tLongMat.tank_number);
    ok(longMat.length === 1 && longMat[0].original_reason_code === 'material_unavailable' && Number(longMat[0].pause_duration_hours) > 48 && String(longMat[0].data_review_flags).includes('LONG_PAUSE_DURATION') && longMat[0].data_review_required === 'TRUE', '3.4.1 Long material downtime', longMat[0]);
    const longQa = rowsFor(report, tLongQa.tank_number);
    ok(longQa.length === 1 && longQa[0].pause_status === 'OPEN' && Number(longQa[0].pause_duration_hours) > 48 && String(longQa[0].data_review_flags).includes('STALE_OPEN_PAUSE') && String(longQa[0].data_review_flags).includes('LONG_PAUSE_DURATION'), '3.4.1 Long QA/QC pause', longQa[0]);
    const longMaint = rowsFor(report, tLongMaint.tank_number);
    ok(longMaint.length === 1 && longMaint[0].pause_status === 'OPEN' && Number(longMaint[0].pause_duration_hours) > 48 && String(longMaint[0].data_review_flags).includes('STALE_OPEN_PAUSE') && longMaint[0].pause_category === 'MAINTENANCE', '3.4.1 Long maintenance pause', longMaint[0]);
    const shiftOpen = rowsFor(report, tShiftOpen.tank_number);
    ok(shiftOpen.length === 1 && shiftOpen[0].pause_reason === 'End Shift' && shiftOpen[0].pause_category === 'SCHEDULED' && shiftOpen[0].pause_duration_hours === '' && shiftOpen[0].pause_started_at !== '', '3.4.1 End Shift session termination', shiftOpen[0]);
    const weekendReport = await pauseExport.buildReport({ startDate: '2026-12-04', endDate: '2026-12-11', scope: 'date_range' });
    const weekend = rowsFor(weekendReport, tWeekend.tank_number);
    ok(weekend.length === 1 && weekend[0].pause_reason === 'End Shift' && weekend[0].pause_duration_hours === '' && weekend[0].pause_category === 'SCHEDULED', '3.4.1 Friday End Shift followed by Monday work', weekend[0]);
    const shiftBlank = rowsFor(report, tShiftBlank.tank_number);
    ok(shiftBlank.length === 1 && shiftBlank[0].pause_reason === 'End Shift' && shiftBlank[0].pause_duration_hours === '', '3.4.1 End Shift without a recorded duration', shiftBlank[0]);
    const near = rowsFor(report, tNear.tank_number);
    ok(near.length === 2 && near.every((r) => r.data_source.includes('downtime_intervals')) && new Set(near.map((r) => r.original_reason_code)).size === 2 && new Set(near.map((r) => String(r.piece_number))).size === 2, '3.4.1 Two independent downtime events within matching tolerance', near.map((r) => ({ piece: r.piece_number, code: r.original_reason_code, source: r.data_source })));
    const nearSame = rowsFor(report, tNearSame.tank_number);
    ok(
      nearSame.length === 2 &&
        nearSame.some((r) => r.original_reason_code === 'mold_issue' && r.data_source === 'machine_session_pauses+downtime_intervals') &&
        nearSame.some((r) => r.original_reason_code === 'other' && r.data_source === 'downtime_intervals' && String(r.data_review_flags).includes('UNCERTAIN_EVENT_RELATIONSHIP')),
      '3.4.1 Ambiguous nearby downtime events stay unmerged',
      nearSame.map((r) => ({ code: r.original_reason_code, source: r.data_source, flags: r.data_review_flags }))
    );
    ok(zero.length === 1 && zero[0].pause_duration_hours === '0.00', '3.4.1 Confirmed zero duration', zero[0]);
    ok(missEnd[0] && missEnd[0].pause_duration_hours === '', '3.4.1 Unknown duration', missEnd[0] && missEnd[0].pause_duration_hours);

    const asmLunch = rowsFor(report, tAsmLunch.tank_number);
    ok(asmLunch.length === 1 && asmLunch[0].pause_reason === 'Lunch' && asmLunch[0].department === 'Assembly' && asmLunch[0].piece_number === '', '29. Assembly lunch event', asmLunch[0]);
    ok(asmLunch[0] && asmLunch[0].piece_number === '' && !String(asmLunch[0].data_review_flags).includes('MISSING_PIECE_ASSOCIATION'), '34. Tank-level event without piece association', asmLunch[0]);

    const asmHist = rowsFor(report, tAsmHist.tank_number);
    ok(asmHist.length === 1 && asmHist[0].pause_reason === 'End Shift' && asmHist[0].department === 'Assembly', '30. Assembly historical event', asmHist[0]);

    ok(rowsFor(report, tTest.tank_number).length === 0, '31. Testing pause data limitations');
    ok(rowsFor(report, tMove.tank_number).length === 0, '32. Employee reassignment without pause');

    const noPiece = rowsFor(report, tNoPiece.tank_number);
    ok(noPiece.length === 1 && noPiece[0].piece_number === '' && String(noPiece[0].data_review_flags).includes('MISSING_PIECE_ASSOCIATION'), 'Tank-level multi-piece pause without association', noPiece[0]);

    ok(rowsFor(report, tOld.tank_number).length === 0, '35. Date range overlap excludes closed pause outside range');
    ok(rowsFor(report, tOpenOld.tank_number).length === 1 && rowsFor(report, tOpenOld.tank_number)[0].pause_status === 'OPEN', '36. Open pause outside selected dates');
    ok(rowsFor(report, tLunch.tank_number).length === 1, '35b. Date range includes overlapping pause');

    const active = await pauseExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'active' });
    ok(active.ok && rowsFor(active, tLunch.tank_number).length === 1 && rowsFor(active, tArch.tank_number).length === 0, '37. Active snapshot filtering');

    const recent = await pauseExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'recently_completed' });
    ok(recent.ok && rowsFor(recent, tArch.tank_number).length === 1, '38. Recently completed filtering', { n: rowsFor(recent, tArch.tank_number).length });

    const hybrid = await pauseExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'hybrid_snapshot' });
    ok(hybrid.ok && rowsFor(hybrid, tLunch.tank_number).length === 1 && rowsFor(hybrid, tArch.tank_number).length === 1, '39. Hybrid snapshot filtering');

    ok(rowsFor(report, tDeleted.tank_number).length === 0, '40. Deleted tank exclusion');

    const csv = pauseExport.buildCsv(report.body);
    const parsed = parseCsv(csv);
    ok(parsed[0].length === 21, 'CSV header has 21 columns', { n: parsed[0].length });
    ok(parsed[0].join('|') === CSV_COLUMNS.join('|'), 'CSV header order is stable');
    const esc = parsed.find((r) => r[0] === tEscape.tank_number);
    ok(esc && esc[1] === 'Acme, "North"', '41. CSV escaping', esc && esc[1]);
    const formula = parsed.find((r) => r[0] === tFormula.tank_number);
    ok(formula && formula[1] === "'=CMD" && formula[2] === "'+Model", '42. CSV formula injection protection', formula && { customer: formula[1], model: formula[2] });

    const durationsOk = (report.body.rows || []).every((r) => r.pause_duration_hours === '' || Number(r.pause_duration_hours) >= 0);
    ok(durationsOk, 'Durations are non-negative when present');
    const keys = (report.body.rows || []).map((r) => r._event_key);
    ok(new Set(keys).size === keys.length, 'No duplicate physical pause events', { rows: keys.length, unique: new Set(keys).size });

    const tankReport = await planningExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'date_range' });
    const tankCsv = parseCsv(planningExport.buildCsv(tankReport.body));
    ok(tankCsv[0].length === 40, '46. Existing 40-column CSV unchanged', { n: tankCsv[0].length });
    const pieceReport = await pieceExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'date_range' });
    ok(pieceReport.body.columns.length === 19, '47. Existing 19-column CSV unchanged', { n: pieceReport.body.columns.length });

    const laborAfter = await membership.computeMembershipAwareTankLabor(tLunch.id);
    const prodAfter = await phase1.fetchTankProductionLabor(tLunch.id);
    ok(Number(laborAfter.total_labor_ms) === Number(laborBefore.total_labor_ms), '48. Existing labor totals unchanged', { before: laborBefore.total_labor_ms, after: laborAfter.total_labor_ms });
    ok(Number(prodAfter.total_running_ms) === Number(prodBefore.total_running_ms), '49. Existing production durations unchanged', { before: prodBefore.total_running_ms, after: prodAfter.total_running_ms });
    ok(FUTURE_AUTOMATION.automaticExportEnabled === false, '50. Automatic export remains disabled');

    const M = new Client();
    const unauth = await M.req(`/api/manager/production-planning-pause-export?start=${ymd}&end=${ymd}`);
    ok(unauth.status === 401, '43. Unauthorized API request', { status: unauth.status });
    const unauthCsv = await M.req(`/api/manager/production-planning-pause-export.csv?start=${ymd}&end=${ymd}`);
    ok(unauthCsv.status === 401, '43b. Unauthorized CSV request', { status: unauthCsv.status });
    const login = await M.json('/api/auth/login', 'POST', { username: 'manager', password: PW });
    ok(login.data && login.data.ok, 'Manager login');
    const dl = await M.req(`/api/manager/production-planning-pause-export.csv?start=${ymd}&end=${ymd}&scope=date_range`);
    const disp = String(dl.headers.get('content-disposition') || '');
    ok(dl.status === 200 && String(dl.headers.get('content-type') || '').includes('text/csv'), '44. Manager Dashboard download', { status: dl.status });
    ok(disp.includes(`production-planning-pauses-${ymd}.csv`), '44b. Download filename', { disp });
    ok(parseCsv(dl.text)[0].length === 21, '44c. Downloaded CSV has 21 columns');

    const empty = await M.req(`/api/manager/production-planning-pause-export.csv?start=2001-01-01&end=2001-01-02&scope=recently_completed`);
    const emptyRows = parseCsv(empty.text);
    ok(empty.status === 200 && emptyRows.length === 1 && emptyRows[0].length === 21, '45. Empty export returns header only', { status: empty.status, rows: emptyRows.length });

    const fullPath = path.join(OUT_DIR, 'production-planning-pauses-full-local.csv');
    fs.writeFileSync(fullPath, dl.text, 'utf8');
    const demoRows = (report.body.rows || []).filter((r) =>
      [tLunch.tank_number, tMaterial.tank_number, tQa.tank_number, tAsmLunch.tank_number, tShift.tank_number].includes(r.tank_number)
    );
    const demoPath = path.join(OUT_DIR, 'production-planning-pauses-demo.csv');
    fs.writeFileSync(demoPath, pauseExport.buildCsv({ rows: demoRows }), 'utf8');
    ok(fs.existsSync(fullPath) && fs.existsSync(demoPath), 'Generated full and demonstration CSV files', { fullPath, demoPath });
    console.log('full_csv', fullPath);
    console.log('demo_csv', demoPath);
  } catch (err) {
    ok(false, 'Pause export harness error', { message: err.message, stack: err.stack });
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
