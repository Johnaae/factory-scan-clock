'use strict';

/**
 * FAB piece-level Production Planning export regression.
 * Local PostgreSQL only. Creates and removes ZZPIECE fixtures.
 */
const fs = require('fs');
const path = require('path');
process.chdir(path.join(__dirname, '..'));
require('./load-env');
const { Pool } = require('pg');
const { parseDatabaseUrl, isLocalHost, isNeonUrl } = require('./db-config');
const { createProductionPlanningExport } = require('./production-planning-export');
const { createProductionPlanningPieceExport, CSV_COLUMNS } = require('./production-planning-piece-export');
const { createPhase1ProductionLogic } = require('./phase1-production-logic');
const { createPhase2AssemblyTesting } = require('./phase2-assembly-testing');
const { createTankDepartments } = require('./tank-departments');
const { createTeamMembershipAndLabor } = require('./team-membership-labor');

const BASE = process.env.PLANNING_EXPORT_BASE_URL || 'http://127.0.0.1:3000';
const PW = process.env.DEFAULT_MANAGER_PASSWORD || 'manager123';
const stamp = String(Date.now()).slice(-7);
const OUT_DIR = path.join(process.env.TEMP || process.env.TMP || 'C:/Users/POS/AppData/Local/Temp', 'planning-piece-export');
const raw = process.env.DATABASE_URL;
const db = parseDatabaseUrl(raw);
if (!isLocalHost(db.host) || isNeonUrl(raw) || db.database !== 'factory_scan_clock') {
  console.error('Refuse non-local DB');
  process.exit(2);
}

const results = [];
function ok(cond, name, detail) {
  results.push({ ok: !!cond, name, detail });
  console.log((cond ? 'PASS ' : 'FAIL ') + name, detail ? JSON.stringify(detail).slice(0, 320) : '');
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

function hoursClose(actual, expected, tol = 0.06) {
  return Math.abs(Number(actual) - Number(expected)) <= tol;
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

  const created = { tanks: [], machines: [], teams: [], employees: [], sessions: [] };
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
  const membership = createTeamMembershipAndLabor(pool, {
    nowIso: () => new Date().toISOString(),
    sessionElapsedMs: phase1.sessionElapsedMs,
    isProductionPhaseCode: (code) => String(code || '').trim().toUpperCase() !== 'PART_COMPLETE',
  });

  async function insertMachine(tag, simplified) {
    const code = `ZZPC-${tag}-${stamp}`.slice(0, 40);
    const { rows } = await pool.query(
      `INSERT INTO machines (name, code, barcode, kiosk_slug, sort_order, active, workflow, fab_simplified, created_at, updated_at)
       VALUES ($1,$2,$3,$4,999,1,'winding',$5,NOW(),NOW()) RETURNING *`,
      [`ZZPC ${tag} ${stamp}`, code, code, `zzpc-${tag}-${stamp}`, simplified ? 1 : 0]
    );
    created.machines.push(Number(rows[0].id));
    return rows[0];
  }

  async function insertTeam(tag, barcode) {
    const { rows } = await pool.query(
      `INSERT INTO teams (name, barcode, active, created_at, updated_at)
       VALUES ($1,$2,1,NOW(),NOW()) RETURNING *`,
      [`ZZPC ${tag} ${stamp}`, barcode]
    );
    created.teams.push(Number(rows[0].id));
    return rows[0];
  }

  async function insertEmployee(tag) {
    const { rows } = await pool.query(
      `INSERT INTO employees (code, name, is_active, hourly_rate, created_at, updated_at)
       VALUES ($1,$2,1,25,NOW(),NOW()) RETURNING *`,
      [`ZZPC_${tag}_${stamp}`, `ZZPC ${tag} ${stamp}`]
    );
    created.employees.push(Number(rows[0].id));
    return rows[0];
  }

  async function insertTank(tag, pieces, extra = {}) {
    const tankNumber = `ZZPC-${tag}-${stamp}`.toUpperCase();
    const { rows } = await pool.query(
      `INSERT INTO tanks (tank_number, description, status, customer, model, created_at, updated_at, piece_count, current_piece_number)
       VALUES ($1,'zzpiece-fixture',$2,$3,$4,NOW(),NOW(),$5,1) RETURNING *`,
      [tankNumber, extra.status || 'active', extra.customer || 'Piece Customer', extra.model || 'Piece Model', pieces]
    );
    created.tanks.push(Number(rows[0].id));
    for (let n = 1; n <= pieces; n += 1) {
      await pool.query(
        `INSERT INTO tank_pieces (tank_id, piece_number, status, created_at, updated_at)
         VALUES ($1,$2,'pending',NOW(),NOW())`,
        [rows[0].id, n]
      );
    }
    return rows[0];
  }

  async function setPiece(tankId, pieceNumber, fields) {
    await pool.query(
      `UPDATE tank_pieces
       SET status = COALESCE($3, status),
           started_at = COALESCE($4::timestamptz, started_at),
           completed_at = $5::timestamptz,
           updated_at = NOW()
       WHERE tank_id = $1 AND piece_number = $2`,
      [tankId, pieceNumber, fields.status || null, fields.started_at || null, fields.completed_at === undefined ? null : fields.completed_at]
    );
  }

  async function insertSession(opts) {
    const { rows } = await pool.query(
      `INSERT INTO machine_sessions
         (machine_id, team_id, tank_id, piece_number, piece_id, activity_code, activity_name, status, stop_reason,
          started_at, stopped_at, finished_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,(SELECT id FROM tank_pieces WHERE tank_id = $3 AND piece_number = $4),
               $5,$6,$7,$8,$9::timestamptz,$10::timestamptz,$11::timestamptz,NOW(),NOW())
       RETURNING id`,
      [
        opts.machineId,
        opts.teamId,
        opts.tankId,
        opts.piece == null ? null : opts.piece,
        opts.activity || 'WIND',
        opts.activity || 'Wind',
        opts.status || 'finished',
        opts.stopReason || null,
        iso(opts.start),
        opts.stop ? iso(opts.stop) : null,
        opts.finish ? iso(opts.finish) : null,
      ]
    );
    const id = Number(rows[0].id);
    created.sessions.push(id);
    return id;
  }

  async function addMembership(employeeId, teamId, joinedAt, leftAt) {
    await pool.query(
      `INSERT INTO employee_team_memberships (employee_id, team_id, joined_at, left_at, source, reason)
       VALUES ($1,$2,$3::timestamptz,$4::timestamptz,'piece_test','fixture')`,
      [employeeId, teamId, iso(joinedAt), leftAt ? iso(leftAt) : null]
    );
  }

  async function addWorker(opts) {
    await pool.query(
      `INSERT INTO fab_tank_workers
         (tank_id, machine_id, piece_number, employee_id, status, assigned_at, left_at, session_id, assigned_by, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6::timestamptz,$7::timestamptz,$8,'piece_test',NOW(),NOW())`,
      [
        opts.tankId,
        opts.machineId,
        opts.piece,
        opts.employeeId,
        opts.leftAt ? 'left' : 'assigned',
        iso(opts.assignedAt),
        opts.leftAt ? iso(opts.leftAt) : null,
        opts.sessionId || null,
      ]
    );
  }

  async function addPause(sessionId, reason, start, end) {
    await pool.query(
      `INSERT INTO machine_session_pauses (session_id, pause_reason, started_at, ended_at, duration_ms, source, created_at)
       VALUES ($1,$2,$3::timestamptz,$4::timestamptz,$5,'piece_test',NOW())`,
      [sessionId, reason, iso(start), end ? iso(end) : null, end ? Math.max(0, end - start) : null]
    );
  }

  async function cleanup() {
    for (const tankId of created.tanks) {
      await pool.query(`UPDATE machines SET active_tank_id = NULL WHERE active_tank_id = $1`, [tankId]);
      await pool.query(
        `DELETE FROM machine_session_pauses WHERE session_id IN (SELECT id FROM machine_sessions WHERE tank_id = $1)`,
        [tankId]
      ).catch(() => {});
      await pool.query(`DELETE FROM alert_events WHERE tank_id = $1`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM downtime_intervals WHERE tank_id = $1`, [tankId]).catch(() => {});
      await pool.query(
        `DELETE FROM session_team_members WHERE session_id IN (SELECT id FROM machine_sessions WHERE tank_id = $1)`,
        [tankId]
      ).catch(() => {});
      await pool.query(`DELETE FROM fab_tank_workers WHERE tank_id = $1`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM machine_sessions WHERE tank_id = $1`, [tankId]);
      await pool.query(`DELETE FROM tank_pieces WHERE tank_id = $1`, [tankId]);
      await pool.query(`DELETE FROM production_notes WHERE tank_id = $1`, [tankId]).catch(() => {});
      await pool.query(`DELETE FROM tanks WHERE id = $1 AND description = 'zzpiece-fixture'`, [tankId]);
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

  function rowsFor(report, tankNumber) {
    return (report.body.rows || []).filter((r) => r.tank_number === tankNumber);
  }
  function pieceRow(report, tankNumber, pieceNumber) {
    return rowsFor(report, tankNumber).find((r) => Number(r.piece_number) === Number(pieceNumber));
  }

  try {
    const m1 = await insertMachine('A', false);
    const m2 = await insertMachine('B', false);
    const mS = await insertMachine('S', true);
    const teamA = await insertTeam('A', `ZZPC-A-${stamp}`);
    const teamB = await insertTeam('B', `ZZPC-B-${stamp}`);
    const teamS = await insertTeam('S', `FAB-INTERNAL-ZZPC-${stamp}`);
    const e1 = await insertEmployee('E1');
    const e2 = await insertEmployee('E2');
    const e3 = await insertEmployee('E3');
    const today = new Date();
    const ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    const tSingle = await insertTank('ONE', 1);
    await setPiece(tSingle.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(2)) });
    const sSingle = await insertSession({
      machineId: m1.id, teamId: teamA.id, tankId: tSingle.id, piece: 1,
      status: 'finished', start: hoursAgo(2), finish: hoursAgo(1), activity: 'WIND',
    });
    await addMembership(e1.id, teamA.id, hoursAgo(3), hoursAgo(0.5));

    const tTwo = await insertTank('TWO', 2);
    await setPiece(tTwo.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(2)) });
    await insertSession({
      machineId: m1.id, teamId: teamA.id, tankId: tTwo.id, piece: 1,
      status: 'running', start: hoursAgo(1), activity: 'HOT_COAT',
    });

    const tThree = await insertTank('THREE', 3, { status: 'waiting' });
    const tFour = await insertTank('FOUR', 4, { status: 'waiting' });

    const tSimul = await insertTank('SIM', 2);
    await setPiece(tSimul.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(1)) });
    await setPiece(tSimul.id, 2, { status: 'in_progress', started_at: iso(hoursAgo(1)) });
    await insertSession({ machineId: m1.id, teamId: teamA.id, tankId: tSimul.id, piece: 1, status: 'running', start: hoursAgo(1) });
    await insertSession({ machineId: m2.id, teamId: teamB.id, tankId: tSimul.id, piece: 2, status: 'running', start: hoursAgo(1) });
    await addMembership(e2.id, teamB.id, hoursAgo(2), null);

    const tPauseRun = await insertTank('PAUSE', 2);
    await setPiece(tPauseRun.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(3)) });
    await setPiece(tPauseRun.id, 2, { status: 'in_progress', started_at: iso(hoursAgo(2)) });
    const sLunch = await insertSession({
      machineId: m1.id, teamId: teamA.id, tankId: tPauseRun.id, piece: 1,
      status: 'stopped', stopReason: 'lunch', start: hoursAgo(3), stop: hoursAgo(1),
    });
    await addPause(sLunch, 'lunch', hoursAgo(1), null);
    await insertSession({ machineId: m2.id, teamId: teamB.id, tankId: tPauseRun.id, piece: 2, status: 'running', start: hoursAgo(2) });

    const tFinRun = await insertTank('FINRUN', 2);
    await setPiece(tFinRun.id, 1, { status: 'completed', started_at: iso(hoursAgo(4)), completed_at: iso(hoursAgo(2)) });
    await setPiece(tFinRun.id, 2, { status: 'in_progress', started_at: iso(hoursAgo(1)) });
    await insertSession({
      machineId: m1.id, teamId: teamA.id, tankId: tFinRun.id, piece: 1,
      status: 'finished', start: hoursAgo(4), finish: hoursAgo(2),
    });
    await insertSession({ machineId: m1.id, teamId: teamA.id, tankId: tFinRun.id, piece: 2, status: 'running', start: hoursAgo(1) });

    const tAllFin = await insertTank('ALLFIN', 2);
    await setPiece(tAllFin.id, 1, { status: 'completed', started_at: iso(hoursAgo(5)), completed_at: iso(hoursAgo(3)) });
    await setPiece(tAllFin.id, 2, { status: 'completed', started_at: iso(hoursAgo(4)), completed_at: iso(hoursAgo(2)) });
    await insertSession({ machineId: m1.id, teamId: teamA.id, tankId: tAllFin.id, piece: 1, status: 'finished', start: hoursAgo(5), finish: hoursAgo(3) });
    await insertSession({ machineId: m1.id, teamId: teamA.id, tankId: tAllFin.id, piece: 2, status: 'finished', start: hoursAgo(4), finish: hoursAgo(2) });

    const tArch = await insertTank('ARCH', 2, { status: 'archived' });
    await pool.query(`UPDATE tanks SET status='archived', completed_at=NOW(), fab_completed_at=NOW() WHERE id=$1`, [tArch.id]);
    await setPiece(tArch.id, 1, { status: 'completed', started_at: iso(hoursAgo(6)), completed_at: iso(hoursAgo(4)) });
    await setPiece(tArch.id, 2, { status: 'completed', started_at: iso(hoursAgo(6)), completed_at: iso(hoursAgo(3)) });
    await insertSession({ machineId: m1.id, teamId: teamA.id, tankId: tArch.id, piece: 1, status: 'finished', start: hoursAgo(6), finish: hoursAgo(4) });
    await insertSession({ machineId: m1.id, teamId: teamA.id, tankId: tArch.id, piece: 2, status: 'finished', start: hoursAgo(6), finish: hoursAgo(3) });

    const tSimp = await insertTank('SIMP', 2);
    await setPiece(tSimp.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(2)) });
    const sSimp = await insertSession({
      machineId: mS.id, teamId: teamS.id, tankId: tSimp.id, piece: 1,
      status: 'finished', start: hoursAgo(2), finish: hoursAgo(1), activity: 'FAB_PRODUCTION',
    });
    await addWorker({ tankId: tSimp.id, machineId: mS.id, piece: 1, employeeId: e3.id, assignedAt: hoursAgo(2), leftAt: hoursAgo(1), sessionId: sSimp });

    const tMix = await insertTank('MIX', 1);
    await setPiece(tMix.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(4)) });
    await insertSession({ machineId: m1.id, teamId: teamA.id, tankId: tMix.id, piece: 1, status: 'finished', start: hoursAgo(4), finish: hoursAgo(3), activity: 'WIND' });
    const sMixS = await insertSession({
      machineId: mS.id, teamId: teamS.id, tankId: tMix.id, piece: 1,
      status: 'finished', start: hoursAgo(2.5), finish: hoursAgo(1.5), activity: 'FAB_PRODUCTION',
    });
    await addWorker({ tankId: tMix.id, machineId: mS.id, piece: 1, employeeId: e3.id, assignedAt: hoursAgo(2.5), leftAt: hoursAgo(1.5), sessionId: sMixS });

    const teamJoin = await insertTeam('JOIN', `ZZPC-JOIN-${stamp}`);
    const tJoin = await insertTank('JOIN', 1);
    await setPiece(tJoin.id, 1, { status: 'completed', started_at: iso(hoursAgo(4)), completed_at: iso(hoursAgo(2)) });
    await insertSession({ machineId: m1.id, teamId: teamJoin.id, tankId: tJoin.id, piece: 1, status: 'finished', start: hoursAgo(4), finish: hoursAgo(2) });
    await addMembership(e1.id, teamJoin.id, hoursAgo(3), hoursAgo(2));

    const teamLeave = await insertTeam('LEAVE', `ZZPC-LEAVE-${stamp}`);
    const tLeave = await insertTank('LEAVE', 1);
    await setPiece(tLeave.id, 1, { status: 'completed', started_at: iso(hoursAgo(4)), completed_at: iso(hoursAgo(2)) });
    await insertSession({ machineId: m1.id, teamId: teamLeave.id, tankId: tLeave.id, piece: 1, status: 'finished', start: hoursAgo(4), finish: hoursAgo(2) });
    await addMembership(e2.id, teamLeave.id, hoursAgo(4), hoursAgo(3));

    const teamMulti = await insertTeam('MULTI', `ZZPC-MULTI-${stamp}`);
    const tMultiPiece = await insertTank('MPC', 2);
    await setPiece(tMultiPiece.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(2)) });
    await setPiece(tMultiPiece.id, 2, { status: 'in_progress', started_at: iso(hoursAgo(2)) });
    await insertSession({ machineId: m1.id, teamId: teamMulti.id, tankId: tMultiPiece.id, piece: 1, status: 'finished', start: hoursAgo(2), finish: hoursAgo(1) });
    await insertSession({ machineId: m1.id, teamId: teamMulti.id, tankId: tMultiPiece.id, piece: 2, status: 'finished', start: hoursAgo(2), finish: hoursAgo(1) });
    await addMembership(e1.id, teamMulti.id, hoursAgo(3), hoursAgo(0.5));

    const tMultiTankA = await insertTank('MTA', 1);
    const tMultiTankB = await insertTank('MTB', 1);
    const teamTankA = await insertTeam('MTA', `ZZPC-MTA-${stamp}`);
    const teamTankB = await insertTeam('MTB', `ZZPC-MTB-${stamp}`);
    await setPiece(tMultiTankA.id, 1, { status: 'completed', started_at: iso(hoursAgo(2)), completed_at: iso(hoursAgo(1)) });
    await setPiece(tMultiTankB.id, 1, { status: 'completed', started_at: iso(hoursAgo(2)), completed_at: iso(hoursAgo(1)) });
    await insertSession({ machineId: m1.id, teamId: teamTankA.id, tankId: tMultiTankA.id, piece: 1, status: 'finished', start: hoursAgo(2), finish: hoursAgo(1) });
    await insertSession({ machineId: m2.id, teamId: teamTankB.id, tankId: tMultiTankB.id, piece: 1, status: 'finished', start: hoursAgo(2), finish: hoursAgo(1) });
    await addMembership(e2.id, teamTankA.id, hoursAgo(3), hoursAgo(0.5));
    await addMembership(e2.id, teamTankB.id, hoursAgo(3), hoursAgo(0.5));

    const tXfer = await insertTank('XFER', 1);
    await setPiece(tXfer.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(3)) });
    const sX1 = await insertSession({
      machineId: mS.id, teamId: teamS.id, tankId: tXfer.id, piece: 1,
      status: 'finished', start: hoursAgo(3), finish: hoursAgo(2), activity: 'FAB_PRODUCTION',
    });
    const mS2 = await insertMachine('S2', true);
    const sX2 = await insertSession({
      machineId: mS2.id, teamId: teamS.id, tankId: tXfer.id, piece: 1,
      status: 'finished', start: hoursAgo(2), finish: hoursAgo(1), activity: 'FAB_PRODUCTION',
    });
    await addWorker({ tankId: tXfer.id, machineId: mS.id, piece: 1, employeeId: e3.id, assignedAt: hoursAgo(3), leftAt: hoursAgo(2), sessionId: sX1 });
    await addWorker({ tankId: tXfer.id, machineId: mS2.id, piece: 1, employeeId: e3.id, assignedAt: hoursAgo(2), leftAt: hoursAgo(1), sessionId: sX2 });

    const tQa = await insertTank('QA', 2);
    await setPiece(tQa.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(3)) });
    await setPiece(tQa.id, 2, { status: 'in_progress', started_at: iso(hoursAgo(3)) });
    const sQa = await insertSession({
      machineId: m1.id, teamId: teamA.id, tankId: tQa.id, piece: 1,
      status: 'stopped', stopReason: 'qa_qc', start: hoursAgo(3), stop: hoursAgo(1), activity: 'HOT_COAT',
    });
    await addPause(sQa, 'qa_qc', hoursAgo(1), null);
    await insertSession({ machineId: m2.id, teamId: teamB.id, tankId: tQa.id, piece: 2, status: 'running', start: hoursAgo(3), activity: 'HOT_COAT' });
    await pool.query(
      `INSERT INTO alert_events (machine_id, team_id, tank_id, session_id, alert_type, alert_code, status, reported_at, notes, piece_number, created_at)
       VALUES ($1,$2,$3,$4,'qa_qc','ALERT:QA_QC','open',$5::timestamptz,$6,1,NOW())`,
      [m1.id, teamA.id, tQa.id, sQa, iso(hoursAgo(1)), '=piece one note']
    );
    await pool.query(
      `INSERT INTO alert_events (machine_id, team_id, tank_id, session_id, alert_type, alert_code, status, reported_at, notes, resolution_note, resolved_at, piece_number, created_at)
       VALUES ($1,$2,$3,$4,'qa_qc','ALERT:QA_QC','resolved',$5::timestamptz,$6,$7,$8::timestamptz,2,NOW())`,
      [m2.id, teamB.id, tQa.id, sQa, iso(hoursAgo(2)), 'piece two note', 'piece two resolved', iso(hoursAgo(1.5))]
    );
    await pool.query(`UPDATE tanks SET qa_failure_note = 'tank level failure' WHERE id = $1`, [tQa.id]);
    await pool.query(
      `INSERT INTO production_notes (note_type, body, tank_id, tank_number, piece_number, created_at)
       VALUES ('quality', 'unscoped tank note', $1, $2, NULL, NOW())`,
      [tQa.id, tQa.tank_number]
    );
    await pool.query(
      `INSERT INTO production_notes (note_type, body, tank_id, tank_number, piece_number, phase_code, created_at)
       VALUES ('correction', 'piece one correction', $1, $2, 1, 'CORRECTIONS', NOW())`,
      [tQa.id, tQa.tank_number]
    );

    const tQaRes = await insertTank('QARES', 1);
    await setPiece(tQaRes.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(3)) });
    const sQaRes = await insertSession({
      machineId: m1.id, teamId: teamA.id, tankId: tQaRes.id, piece: 1,
      status: 'running', start: hoursAgo(3), activity: 'HOT_COAT',
    });
    await addPause(sQaRes, 'qa_qc', hoursAgo(2), hoursAgo(1));

    const tDome = await insertTank('DOME', 1);
    await setPiece(tDome.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(2)) });
    const sDomeFab = await insertSession({
      machineId: mS.id, teamId: teamS.id, tankId: tDome.id, piece: 1,
      status: 'finished', start: hoursAgo(2), finish: hoursAgo(1), activity: 'FAB_PRODUCTION',
    });
    await insertSession({
      machineId: mS.id, teamId: teamS.id, tankId: tDome.id, piece: 1,
      status: 'finished', start: hoursAgo(1.8), finish: hoursAgo(1.2), activity: 'DOME_INSTALL',
    });
    await addWorker({ tankId: tDome.id, machineId: mS.id, piece: 1, employeeId: e3.id, assignedAt: hoursAgo(2), leftAt: hoursAgo(1), sessionId: sDomeFab });

    const tLunch = await insertTank('LUNCH', 1);
    await setPiece(tLunch.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(3)) });
    const sLunchDone = await insertSession({
      machineId: m1.id, teamId: teamA.id, tankId: tLunch.id, piece: 1,
      status: 'finished', start: hoursAgo(3), finish: hoursAgo(1), activity: 'WIND',
    });
    await addPause(sLunchDone, 'lunch', hoursAgo(2), hoursAgo(1.5));

    const tShift = await insertTank('SHIFT', 1);
    await setPiece(tShift.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(3)) });
    const sShift = await insertSession({
      machineId: m1.id, teamId: teamA.id, tankId: tShift.id, piece: 1,
      status: 'running', start: hoursAgo(3), activity: 'WIND',
    });
    await addPause(sShift, 'end_shift', hoursAgo(2), hoursAgo(1));

    const tMissingPiece = await insertTank('NOPIECE', 2);
    await pool.query(
      `INSERT INTO machine_sessions
         (machine_id, team_id, tank_id, piece_number, activity_code, activity_name, status, started_at, finished_at, created_at, updated_at)
       VALUES ($1,$2,$3,NULL,'WIND','Wind','finished',$4::timestamptz,$5::timestamptz,NOW(),NOW())
       RETURNING id`,
      [m1.id, teamA.id, tMissingPiece.id, iso(hoursAgo(2)), iso(hoursAgo(1))]
    );

    const teamNoMem = await insertTeam('NOMEM', `ZZPC-NOMEM-${stamp}`);
    const tNoMem = await insertTank('NOMEM', 1);
    await setPiece(tNoMem.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(2)) });
    await insertSession({ machineId: m1.id, teamId: teamNoMem.id, tankId: tNoMem.id, piece: 1, status: 'finished', start: hoursAgo(2), finish: hoursAgo(1) });

    const tMissDone = await insertTank('MISSDONE', 1);
    await pool.query(
      `UPDATE tank_pieces SET status='completed', started_at=$2::timestamptz, completed_at=NULL WHERE tank_id=$1 AND piece_number=1`,
      [tMissDone.id, iso(hoursAgo(2))]
    );
    await insertSession({ machineId: m1.id, teamId: teamA.id, tankId: tMissDone.id, piece: 1, status: 'finished', start: hoursAgo(2), finish: hoursAgo(1) });

    const tEscape = await insertTank('ESC', 1, { customer: 'Acme, "North"', model: 'Model, X' });
    const tFormula = await insertTank('FORM', 1, { customer: '=CMD', model: '+Model' });

    const tDeleted = await insertTank('DEL', 1);
    await pool.query(`UPDATE tanks SET deleted_at = NOW() WHERE id = $1`, [tDeleted.id]);

    const tOldArch = await insertTank('OLDARCH', 1, { status: 'archived' });
    await pool.query(
      `UPDATE tanks SET status='archived', completed_at=$2::timestamptz, updated_at=$2::timestamptz, fab_completed_at=$2::timestamptz WHERE id=$1`,
      [tOldArch.id, iso(hoursAgo(24 * 40))]
    );

    const tOverlap = await insertTank('OVLP', 1);
    await setPiece(tOverlap.id, 1, { status: 'completed', started_at: iso(hoursAgo(3)), completed_at: iso(hoursAgo(1)) });
    const teamOv = await insertTeam('OV', `ZZPC-OV-${stamp}`);
    await insertSession({ machineId: m1.id, teamId: teamOv.id, tankId: tOverlap.id, piece: 1, status: 'finished', start: hoursAgo(3), finish: hoursAgo(1) });
    await insertSession({ machineId: m2.id, teamId: teamOv.id, tankId: tOverlap.id, piece: 1, status: 'finished', start: hoursAgo(2.5), finish: hoursAgo(1.5) });
    await addMembership(e1.id, teamOv.id, hoursAgo(4), hoursAgo(0.5));

    const tLegacyOne = await insertTank('LEGONE', 1);
    await setPiece(tLegacyOne.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(2)) });
    await insertSession({
      machineId: m1.id, teamId: teamA.id, tankId: tLegacyOne.id, piece: null,
      status: 'finished', start: hoursAgo(2), finish: hoursAgo(1), activity: 'WIND',
    });

    const tRecoverOne = await insertTank('RECONE', 1);
    await pool.query(`DELETE FROM tank_pieces WHERE tank_id = $1`, [tRecoverOne.id]);
    await pool.query(
      `INSERT INTO machine_sessions
         (machine_id, team_id, tank_id, piece_number, piece_id, activity_code, activity_name, status, started_at, finished_at, created_at, updated_at)
       VALUES ($1,$2,$3,1,NULL,'WIND','Wind','finished',$4::timestamptz,$5::timestamptz,NOW(),NOW())`,
      [m1.id, teamA.id, tRecoverOne.id, iso(hoursAgo(2)), iso(hoursAgo(1))]
    );

    const tPartial = await insertTank('PARTIAL', 2);
    await setPiece(tPartial.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(2)) });
    await insertSession({
      machineId: m1.id, teamId: teamA.id, tankId: tPartial.id, piece: 1,
      status: 'finished', start: hoursAgo(2), finish: hoursAgo(1), activity: 'WIND',
    });
    await pool.query(
      `INSERT INTO machine_sessions
         (machine_id, team_id, tank_id, piece_number, piece_id, activity_code, activity_name, status, started_at, finished_at, created_at, updated_at)
       VALUES ($1,$2,$3,NULL,NULL,'WIND','Wind','finished',$4::timestamptz,$5::timestamptz,NOW(),NOW())`,
      [m1.id, teamA.id, tPartial.id, iso(hoursAgo(2)), iso(hoursAgo(1))]
    );

    const teamZero = await insertTeam('ZERO', `ZZPC-ZERO-${stamp}`);
    const tZeroLabor = await insertTank('ZEROLAB', 1);
    await setPiece(tZeroLabor.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(2)) });
    await insertSession({
      machineId: m1.id, teamId: teamZero.id, tankId: tZeroLabor.id, piece: 1,
      status: 'finished', start: hoursAgo(2), finish: hoursAgo(1), activity: 'WIND',
    });
    await addMembership(e2.id, teamZero.id, hoursAgo(5), hoursAgo(4));

    const tQaMissing = await insertTank('QAMISS', 1);
    await setPiece(tQaMissing.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(3)) });
    await insertSession({
      machineId: m1.id, teamId: teamA.id, tankId: tQaMissing.id, piece: 1,
      status: 'stopped', stopReason: 'qa_qc', start: hoursAgo(3), stop: hoursAgo(1), activity: 'HOT_COAT',
    });

    const tQaPartial = await insertTank('QAPART', 1);
    await setPiece(tQaPartial.id, 1, { status: 'in_progress', started_at: iso(hoursAgo(4)) });
    const sQaKnown = await insertSession({
      machineId: m1.id, teamId: teamA.id, tankId: tQaPartial.id, piece: 1,
      status: 'finished', stopReason: 'qa_qc', start: hoursAgo(4), finish: hoursAgo(3), activity: 'HOT_COAT',
    });
    await addPause(sQaKnown, 'qa_qc', hoursAgo(3.5), hoursAgo(3));
    await insertSession({
      machineId: m2.id, teamId: teamA.id, tankId: tQaPartial.id, piece: 1,
      status: 'stopped', stopReason: 'qa_qc', start: hoursAgo(2), stop: hoursAgo(1), activity: 'HOT_COAT',
    });

    const laborBefore = await membership.computeMembershipAwareTankLabor(tSingle.id);
    const tankLaborBefore = await phase1.fetchTankProductionLabor(tSingle.id);

    const report = await pieceExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'date_range' });
    ok(report.ok, 'Piece report builds', { rows: report.body && report.body.rows && report.body.rows.length });
    ok(report.body.schema_version === 'fab_piece_export_v1.0', 'Schema version fab_piece_export_v1.0');
    ok(report.body.columns.length === 19, 'Exact column count', { n: report.body.columns.length });
    ok(CSV_COLUMNS.join('|') === report.body.columns.join('|'), 'Stable header order');

    const single = pieceRow(report, tSingle.tank_number, 1);
    ok(single && rowsFor(report, tSingle.tank_number).length === 1, '1. Single-piece tank', single);
    ok(single && single.fab_piece_status === 'FINISHED' || (single && single.fab_workflow_type === 'PHASE_BASED'), '1b. Single-piece workflow recorded', single && { status: single.fab_piece_status, wf: single.fab_workflow_type, hours: single.piece_production_hours });
    ok(single && hoursClose(single.piece_production_hours, 1), '1c. Single-piece production hours', single && single.piece_production_hours);
    ok(single && hoursClose(single.piece_labor_hours, 1), '1d. Single-piece labor hours', single && single.piece_labor_hours);

    const two = rowsFor(report, tTwo.tank_number);
    ok(two.length === 2, '2. Two-piece tank exports both pieces', { n: two.length });
    ok(pieceRow(report, tTwo.tank_number, 1).fab_piece_status === 'STARTED', '6. One started piece is STARTED');
    ok(pieceRow(report, tTwo.tank_number, 2).fab_piece_status === 'NOT_STARTED', '6b. Unstarted sibling remains NOT_STARTED');
    ok(pieceRow(report, tTwo.tank_number, 2).piece_label === 'Piece 2 of 2', 'Piece label uses piece count');

    const three = rowsFor(report, tThree.tank_number);
    ok(three.length === 3 && three.every((r) => r.fab_piece_status === 'NOT_STARTED'), '3/5. Three-piece tank, all not started', three.map((r) => r.fab_piece_status));
    ok(rowsFor(report, tFour.tank_number).length === 4, '4. Tank with more than three pieces');

    ok(pieceRow(report, tSimul.tank_number, 1).fab_piece_status === 'STARTED', '7. Multiple pieces running simultaneously');
    ok(pieceRow(report, tSimul.tank_number, 2).fab_piece_status === 'STARTED', '8. Pieces working on different kiosks');

    ok(pieceRow(report, tPauseRun.tank_number, 1).fab_piece_status === 'PAUSED', '9. One paused piece');
    ok(pieceRow(report, tPauseRun.tank_number, 1).current_pause_reason === 'Lunch', '25. Lunch pause reason', pieceRow(report, tPauseRun.tank_number, 1).current_pause_reason);
    ok(pieceRow(report, tPauseRun.tank_number, 2).fab_piece_status === 'STARTED', '9b. Other piece keeps running');

    ok(pieceRow(report, tFinRun.tank_number, 1).fab_piece_status === 'FINISHED', '10. Finished piece stays FINISHED');
    ok(pieceRow(report, tFinRun.tank_number, 2).fab_piece_status === 'STARTED', '10b. Sibling remains running');
    ok(rowsFor(report, tAllFin.tank_number).every((r) => r.fab_piece_status === 'FINISHED'), '11. All pieces finished');

    const archived = rowsFor(report, tArch.tank_number);
    ok(archived.length === 2 && archived.every((r) => r.fab_piece_status === 'FINISHED'), '12. Archived tank keeps finished pieces', archived.map((r) => r.fab_piece_status));

    ok(single.fab_workflow_type === 'PHASE_BASED', '13. Legacy phase-based tank');
    const simp = pieceRow(report, tSimp.tank_number, 1);
    ok(simp && simp.fab_workflow_type === 'SIMPLIFIED', '14. Simplified FAB tank', simp && simp.fab_workflow_type);
    ok(simp && hoursClose(simp.piece_production_hours, 1), '14b. Simplified production hours', simp && simp.piece_production_hours);
    ok(simp && hoursClose(simp.piece_labor_hours, 1), '14c. Simplified labor hours', simp && simp.piece_labor_hours);
    ok(pieceRow(report, tSimp.tank_number, 2).fab_piece_status === 'NOT_STARTED', '14d. Simplified unstarted piece exported');

    const mixed = pieceRow(report, tMix.tank_number, 1);
    ok(mixed && mixed.fab_workflow_type === 'MIXED', '15. Mixed historical workflow tank', mixed && mixed.fab_workflow_type);

    const joined = pieceRow(report, tJoin.tank_number, 1);
    ok(joined && hoursClose(joined.piece_production_hours, 2), '16. Join keeps production hours', joined && joined.piece_production_hours);
    ok(joined && hoursClose(joined.piece_labor_hours, 1), '16b. Employee joining mid-session', joined && joined.piece_labor_hours);

    const left = pieceRow(report, tLeave.tank_number, 1);
    ok(left && hoursClose(left.piece_labor_hours, 1), '17. Employee leaving mid-session', left && left.piece_labor_hours);

    const mp1 = pieceRow(report, tMultiPiece.tank_number, 1);
    const mp2 = pieceRow(report, tMultiPiece.tank_number, 2);
    ok(mp1 && hoursClose(mp1.piece_labor_hours, 1) && mp2 && hoursClose(mp2.piece_labor_hours, 1), '18. Employee working on multiple pieces', {
      p1: mp1 && mp1.piece_labor_hours,
      p2: mp2 && mp2.piece_labor_hours,
    });

    const mta = pieceRow(report, tMultiTankA.tank_number, 1);
    const mtb = pieceRow(report, tMultiTankB.tank_number, 1);
    ok(mta && hoursClose(mta.piece_labor_hours, 1) && mtb && hoursClose(mtb.piece_labor_hours, 1), '19. Employee working on multiple tanks', {
      a: mta && mta.piece_labor_hours,
      b: mtb && mtb.piece_labor_hours,
    });

    const xfer = pieceRow(report, tXfer.tank_number, 1);
    ok(xfer && hoursClose(xfer.piece_labor_hours, 2), '20. Employee transfer between kiosks', xfer && xfer.piece_labor_hours);
    ok(xfer && hoursClose(xfer.piece_production_hours, 2), '20b. Transfer production hours stay sequential', xfer && xfer.piece_production_hours);

    const qa1 = pieceRow(report, tQa.tank_number, 1);
    const qa2 = pieceRow(report, tQa.tank_number, 2);
    ok(qa1 && qa1.fab_piece_status === 'PAUSED' && qa1.current_pause_reason === 'QA/QC', '21. FAB QA/QC pause', qa1 && { status: qa1.fab_piece_status, reason: qa1.current_pause_reason, down: qa1.piece_qa_qc_downtime_hours });
    ok(qa1 && Number(qa1.piece_qa_qc_downtime_hours) > 0.9, '21b. QA/QC downtime hours calculated', qa1 && qa1.piece_qa_qc_downtime_hours);
    ok(qa2 && qa2.fab_piece_status === 'STARTED', '23. QA/QC pause affecting only one piece', qa2 && qa2.fab_piece_status);
    ok(qa2 && Number(qa2.piece_qa_qc_downtime_hours) === 0, '23b. Unaffected piece has no QA/QC downtime', qa2 && qa2.piece_qa_qc_downtime_hours);

    const resolved = pieceRow(report, tQaRes.tank_number, 1);
    ok(resolved && resolved.fab_piece_status === 'STARTED', '22. FAB QA/QC resolve returns STARTED', resolved && resolved.fab_piece_status);
    ok(resolved && hoursClose(resolved.piece_qa_qc_downtime_hours, 1), '22b. Resolved QA/QC downtime remains reported', resolved && resolved.piece_qa_qc_downtime_hours);
    ok(resolved && hoursClose(resolved.piece_production_hours, 2), '22c. QA/QC pause excluded after resolve', resolved && resolved.piece_production_hours);

    const dome = pieceRow(report, tDome.tank_number, 1);
    ok(dome && hoursClose(dome.piece_production_hours, 1), '24. Dome Install overlapping FAB production', dome && dome.piece_production_hours);
    ok(dome && hoursClose(dome.piece_labor_hours, 1), '24b. Dome Install does not duplicate labor', dome && dome.piece_labor_hours);

    const lunch = pieceRow(report, tLunch.tank_number, 1);
    ok(lunch && hoursClose(lunch.piece_production_hours, 1.5), '25b. Lunch pause excluded from production hours', lunch && lunch.piece_production_hours);
    ok(lunch && lunch.fab_piece_status === 'STARTED', '25c. Lunch then resume stays started', lunch && lunch.fab_piece_status);

    const shift = pieceRow(report, tShift.tank_number, 1);
    ok(shift && hoursClose(shift.piece_production_hours, 2), '26. End Shift pause excluded after resume', shift && shift.piece_production_hours);
    ok(shift && shift.fab_piece_status === 'STARTED', '26b. End Shift and Resume', shift && shift.fab_piece_status);

    const missing = rowsFor(report, tMissingPiece.tank_number);
    ok(missing.length === 2 && missing.every((r) => String(r.data_review_flags).includes('MISSING_PIECE_ASSOCIATION')), '27. Missing historical piece association', missing.map((r) => r.data_review_flags));
    ok(missing.every((r) => r.piece_production_hours === '' && r.piece_labor_hours === ''), '27b. Unassociated labor is not distributed', missing.map((r) => ({ production: r.piece_production_hours, labor: r.piece_labor_hours })));

    const noMem = pieceRow(report, tNoMem.tank_number, 1);
    ok(noMem && String(noMem.data_review_flags).includes('MISSING_EMPLOYEE_MEMBERSHIP'), '28. Missing employee membership', noMem && noMem.data_review_flags);
    ok(noMem && noMem.piece_labor_hours === '' && hoursClose(noMem.piece_production_hours, 1), '28b. Missing membership does not estimate labor', noMem && { labor: noMem.piece_labor_hours, production: noMem.piece_production_hours });

    const missDone = pieceRow(report, tMissDone.tank_number, 1);
    ok(missDone && missDone.fab_piece_status === 'FINISHED' && String(missDone.data_review_flags).includes('MISSING_COMPLETION_TIMESTAMP'), '29. Missing completion timestamp', missDone && { status: missDone.fab_piece_status, flags: missDone.data_review_flags, finished: missDone.piece_finished_at });
    ok(missDone && missDone.piece_finished_at === '', '29b. Missing completion timestamp stays blank');

    ok(qa1 && qa1.qa_qc_notes.includes('piece one note') && qa1.qa_qc_notes.includes('piece one correction'), '30. Piece-specific QA/QC notes', qa1 && qa1.qa_qc_notes);
    ok(qa1 && !qa1.qa_qc_notes.includes('piece two note'), '30b. Piece 1 notes exclude Piece 2');
    ok(qa2 && qa2.qa_qc_notes.includes('piece two note') && !qa2.qa_qc_notes.includes('piece one note'), '30c. Piece 2 notes stay on Piece 2', qa2 && qa2.qa_qc_notes);
    ok(qa1 && !qa1.qa_qc_notes.includes('tank level failure') && !qa1.qa_qc_notes.includes('unscoped tank note'), '31. Tank-level notes without piece association are omitted', qa1 && qa1.qa_qc_notes);

    const tankReport = await planningExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'date_range' });
    const tankNums = new Set((tankReport.body.rows || []).map((r) => r.tank_number));
    const pieceTankNums = new Set((report.body.rows || []).map((r) => r.tank_number));
    const fixtureNames = [tSingle, tTwo, tThree, tArch, tDeleted, tOldArch].map((t) => t.tank_number);
    ok(fixtureNames.filter((n) => n !== tDeleted.tank_number && n !== tOldArch.tank_number).every((n) => tankNums.has(n) && pieceTankNums.has(n)), '32. Date range filtering matches tank export');
    ok(!pieceTankNums.has(tDeleted.tank_number) && !tankNums.has(tDeleted.tank_number), '36. Deleted tank exclusion');
    ok(!pieceTankNums.has(tOldArch.tank_number), '32b. Archived tank outside date range is excluded from date_range piece export');

    const active = await pieceExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'active' });
    ok(active.ok && active.body.scope === 'active_snapshot' && rowsFor(active, tSingle.tank_number).length === 1, '33. Active tank filtering');
    ok(rowsFor(active, tArch.tank_number).length === 0, '33b. Active scope excludes archived tank');

    const recent = await pieceExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'recently_completed' });
    ok(recent.ok && rowsFor(recent, tArch.tank_number).length === 2, '34. Recently completed filtering', { n: rowsFor(recent, tArch.tank_number).length });
    ok(rowsFor(recent, tSingle.tank_number).length === 0, '34b. Recently completed excludes open tank');

    const hybrid = await pieceExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'hybrid_snapshot' });
    ok(hybrid.ok && rowsFor(hybrid, tSingle.tank_number).length === 1 && rowsFor(hybrid, tArch.tank_number).length === 2, '35. Hybrid snapshot filtering');

    const csv = pieceExport.buildCsv(report.body);
    const parsed = parseCsv(csv);
    ok(parsed[0].length === 19, 'CSV header has 19 columns', { n: parsed[0].length });
    ok(parsed[0].join('|') === CSV_COLUMNS.join('|'), 'CSV header order is stable');
    const keys = parsed.slice(1).map((r) => `${r[0]}#${r[3]}`);
    ok(new Set(keys).size === keys.length, '42. Duplicate row prevention', { rows: keys.length, unique: new Set(keys).size });

    const esc = parsed.find((r) => r[0] === tEscape.tank_number);
    ok(esc && esc[1] === 'Acme, "North"', '37. CSV escaping', esc && esc[1]);
    const formula = parsed.find((r) => r[0] === tFormula.tank_number);
    ok(formula && formula[1] === "'=CMD" && formula[2] === "'+Model", '38. CSV formula injection protection', formula && { customer: formula[1], model: formula[2] });

    const overlap = pieceRow(report, tOverlap.tank_number, 1);
    ok(overlap && hoursClose(overlap.piece_production_hours, 2), 'Overlapping production intervals counted once', overlap && overlap.piece_production_hours);
    ok(overlap && hoursClose(overlap.piece_labor_hours, 2), '43b. No duplicate labor within the same piece', overlap && overlap.piece_labor_hours);

    const tankCsv = planningExport.buildCsv(tankReport.body);
    const tankParsed = parseCsv(tankCsv);
    ok(tankParsed[0].length === 40, '43. Existing 40-column CSV remains unchanged', { n: tankParsed[0].length });

    const laborAfter = await membership.computeMembershipAwareTankLabor(tSingle.id);
    const tankLaborAfter = await phase1.fetchTankProductionLabor(tSingle.id);
    ok(Number(laborAfter.total_labor_ms) === Number(laborBefore.total_labor_ms), '45. Existing tank-level unique labor remains unchanged', {
      before: laborBefore.total_labor_ms,
      after: laborAfter.total_labor_ms,
    });
    ok(
      Number(tankLaborAfter.total_labor_ms) === Number(tankLaborBefore.total_labor_ms) &&
        Number(tankLaborAfter.total_running_ms) === Number(tankLaborBefore.total_running_ms),
      '44. Existing Tank Labor Report remains unchanged',
      { before: tankLaborBefore.total_labor_ms, after: tankLaborAfter.total_labor_ms }
    );

    const legacyOne = pieceRow(report, tLegacyOne.tank_number, 1);
    ok(legacyOne && hoursClose(legacyOne.piece_production_hours, 1) && hoursClose(legacyOne.piece_labor_hours, 1), 'Recoverable single-piece history reports associated hours', legacyOne && { production: legacyOne.piece_production_hours, labor: legacyOne.piece_labor_hours, status: legacyOne.fab_piece_status });

    const recovered = pieceRow(report, tRecoverOne.tank_number, 1);
    ok(recovered && recovered.piece_production_hours !== '' && hoursClose(recovered.piece_production_hours, 1), 'Recoverable single-piece history without piece row keeps production hours', recovered && { status: recovered.fab_piece_status, production: recovered.piece_production_hours, flags: recovered.data_review_flags });
    ok(recovered && recovered.fab_piece_status !== 'FINISHED' && String(recovered.data_review_flags).includes('MISSING_PIECE_ASSOCIATION'), 'Missing piece row does not invent completion', recovered && recovered.fab_piece_status);

    const partial = rowsFor(report, tPartial.tank_number);
    ok(partial.length === 2 && partial.every((r) => r.piece_production_hours === '' && r.piece_labor_hours === ''), 'Partially recoverable history leaves incomplete totals blank', partial.map((r) => ({ piece: r.piece_number, production: r.piece_production_hours, labor: r.piece_labor_hours, flags: r.data_review_flags })));
    ok(partial.every((r) => String(r.data_review_flags).includes('MISSING_PIECE_ASSOCIATION')), 'Partially recoverable history is flagged');

    const ambiguous = rowsFor(report, tMissingPiece.tank_number);
    ok(ambiguous.every((r) => r.piece_production_hours === '' && r.piece_labor_hours === ''), 'Ambiguous multi-piece history stays unassigned', ambiguous.map((r) => r.piece_production_hours));

    const zeroLabor = pieceRow(report, tZeroLabor.tank_number, 1);
    ok(zeroLabor && zeroLabor.piece_labor_hours === '0.00' && hoursClose(zeroLabor.piece_production_hours, 1) && !String(zeroLabor.data_review_flags).includes('MISSING_EMPLOYEE_MEMBERSHIP'), 'Confirmed zero employee labor reports 0.00', zeroLabor && { labor: zeroLabor.piece_labor_hours, production: zeroLabor.piece_production_hours, flags: zeroLabor.data_review_flags });

    const qaMissing = pieceRow(report, tQaMissing.tank_number, 1);
    ok(qaMissing && qaMissing.piece_qa_qc_downtime_hours === '' && String(qaMissing.data_review_flags).includes('INCOMPLETE_HISTORICAL_DATA'), 'Missing QA/QC pause duration stays blank', qaMissing && { down: qaMissing.piece_qa_qc_downtime_hours, flags: qaMissing.data_review_flags });

    const qaPartial = pieceRow(report, tQaPartial.tank_number, 1);
    ok(qaPartial && qaPartial.piece_qa_qc_downtime_hours === '' && String(qaPartial.data_review_flags).includes('INCOMPLETE_HISTORICAL_DATA'), 'Partially recoverable QA/QC downtime stays blank', qaPartial && { down: qaPartial.piece_qa_qc_downtime_hours, flags: qaPartial.data_review_flags });

    const notStarted = pieceRow(report, tThree.tank_number, 1);
    ok(notStarted && notStarted.fab_piece_status === 'NOT_STARTED' && notStarted.piece_production_hours === '0.00' && notStarted.piece_labor_hours === '0.00', 'Confirmed zero production and labor for NOT_STARTED piece', notStarted && { production: notStarted.piece_production_hours, labor: notStarted.piece_labor_hours });
    ok(missing.every((r) => r.piece_production_hours === ''), 'Unknown production hours stay blank for missing association', missing.map((r) => r.piece_production_hours));
    ok(noMem && noMem.piece_labor_hours === '', 'Unknown labor hours stay blank when membership is missing', noMem && noMem.piece_labor_hours);
    ok(noMem && Number(noMem.piece_production_hours) > 0, 'Missing membership preserves valid production hours', noMem && noMem.piece_production_hours);

    const hoursOk = (report.body.rows || []).every((r) =>
      ['piece_production_hours', 'piece_labor_hours'].every((k) => r[k] === '' || Number(r[k]) >= 0)
    );
    ok(hoursOk, 'Hours are non-negative');
    const stampsOk = (report.body.rows || []).every((r) =>
      [r.piece_started_at, r.piece_finished_at, r.last_updated_at].every((v) => !v || !Number.isNaN(Date.parse(v)))
    );
    ok(stampsOk, 'Timestamps are valid when present');

    const M = new Client();
    const unauth = await M.req(`/api/manager/production-planning-piece-export?start=${ymd}&end=${ymd}`);
    ok(unauth.status === 401, '39. Unauthorized API request', { status: unauth.status });
    const unauthCsv = await M.req(`/api/manager/production-planning-piece-export.csv?start=${ymd}&end=${ymd}`);
    ok(unauthCsv.status === 401, '39b. Unauthorized CSV request', { status: unauthCsv.status });

    const login = await M.json('/api/auth/login', 'POST', { username: 'manager', password: PW });
    ok(login.data && login.data.ok, 'Manager login');
    const json = await M.req(`/api/manager/production-planning-piece-export?start=${ymd}&end=${ymd}&scope=date_range`);
    ok(json.status === 200 && json.data && json.data.schema_version === 'fab_piece_export_v1.0', 'JSON endpoint returns piece schema', { status: json.status });
    const dl = await M.req(`/api/manager/production-planning-piece-export.csv?start=${ymd}&end=${ymd}&scope=date_range`);
    const disp = String(dl.headers.get('content-disposition') || '');
    ok(dl.status === 200 && String(dl.headers.get('content-type') || '').includes('text/csv'), '40. Manager Dashboard CSV download', { status: dl.status });
    ok(disp.includes(`production-planning-pieces-${ymd}.csv`), '40b. Download filename', { disp });
    const downloaded = parseCsv(dl.text);
    ok(downloaded[0].length === 19, '40c. Downloaded CSV has 19 columns');

    const empty = await M.req(`/api/manager/production-planning-piece-export.csv?start=2001-01-01&end=2001-01-02&scope=recently_completed`);
    const emptyRows = parseCsv(empty.text);
    ok(empty.status === 200 && emptyRows.length === 1 && emptyRows[0].length === 19, '41. Empty export returns header only', { status: empty.status, rows: emptyRows.length });

    const fullPath = path.join(OUT_DIR, 'production-planning-pieces-full-local.csv');
    fs.writeFileSync(fullPath, dl.text, 'utf8');

    const demoRows = (report.body.rows || []).filter((r) =>
      [tThree.tank_number, tTwo.tank_number, tAllFin.tank_number, tQa.tank_number].includes(r.tank_number)
    );
    const demoPath = path.join(OUT_DIR, 'production-planning-pieces-demo.csv');
    fs.writeFileSync(demoPath, pieceExport.buildCsv({ rows: demoRows }), 'utf8');
    ok(fs.existsSync(fullPath) && fs.existsSync(demoPath), 'Generated full and demonstration CSV files', { fullPath, demoPath });
    console.log('full_csv', fullPath);
    console.log('demo_csv', demoPath);

    const selectedMatch = [...pieceTankNums].every((n) => tankNums.has(n));
    ok(selectedMatch, 'Piece export tank numbers correspond to tank-level export');
  } catch (err) {
    ok(false, 'Piece export harness error', { message: err.message, stack: err.stack });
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
