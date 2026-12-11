'use strict';

/**
 * Simplified FAB Piece Complete: must not require a legacy Team barcode.
 * Covers mixed Phase-Based → Simplified continuation and stale day assignment.
 * Local DB only. Creates and cleans ZZPC fixtures.
 */
const fs = require('fs');
const path = require('path');
process.chdir(path.join(__dirname, '..'));
require('./load-env');
const { Pool } = require('pg');
const { parseDatabaseUrl, isLocalHost, isNeonUrl } = require('./db-config');
const { createProductionPlanningExport } = require('./production-planning-export');
const { createProductionPlanningPieceExport, CSV_COLUMNS: PIECE_COLUMNS } = require('./production-planning-piece-export');
const { createProductionPlanningPauseExport, CSV_COLUMNS: PAUSE_COLUMNS } = require('./production-planning-pause-export');
const {
  createProductionPlanningReworkExport,
  CSV_COLUMNS: REWORK_COLUMNS,
  SUMMARY_COLUMNS,
  FUTURE_AUTOMATION,
} = require('./production-planning-rework-export');
const { createPhase1ProductionLogic } = require('./phase1-production-logic');
const { createPhase2AssemblyTesting } = require('./phase2-assembly-testing');
const { createTankDepartments } = require('./tank-departments');

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const PW = process.env.DEFAULT_MANAGER_PASSWORD || 'manager123';
const stamp = String(Date.now()).slice(-6);
const raw = process.env.DATABASE_URL;
const db = parseDatabaseUrl(raw);
if (!isLocalHost(db.host) || isNeonUrl(raw) || db.database !== 'factory_scan_clock') {
  console.error('Refuse non-local DB');
  process.exit(2);
}

class Client {
  constructor() {
    this.cookie = '';
  }
  async req(p, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (this.cookie) headers.Cookie = this.cookie;
    const r = await fetch(BASE + p, { redirect: 'manual', ...opts, headers });
    for (const c of r.headers.getSetCookie ? r.headers.getSetCookie() : []) {
      const kv = c.split(';')[0];
      if (kv.startsWith('factory_scan_sid=')) this.cookie = kv;
    }
    const text = await r.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (_e) {
      /* non-json */
    }
    return { status: r.status, data, text };
  }
  json(p, method, body) {
    return this.req(p, { method, body: body ? JSON.stringify(body) : undefined });
  }
}

const log = [];
const ok = (c, n, d) => {
  log.push({ ok: !!c, n, d });
  console.log((c ? 'PASS ' : 'FAIL ') + n, d ? JSON.stringify(d).slice(0, 320) : '');
};

(async () => {
  const pool = new Pool({ connectionString: raw });
  const host = await pool.query(`SELECT current_database() AS db, inet_server_addr()::text AS addr`);
  const addr = host.rows[0] && host.rows[0].addr;
  if (host.rows[0].db !== 'factory_scan_clock' || (addr && !String(addr).startsWith('::1') && !String(addr).startsWith('127.'))) {
    console.error('Refuse non-local database target');
    process.exit(2);
  }
  console.log('DB host: localhost');
  console.log('DB name: factory_scan_clock');

  const M = new Client();
  const created = { machines: [], tanks: [], employees: [], teams: [], domes: [] };
  const now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();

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
  const planningExport = createProductionPlanningExport(pool, {
    phase1,
    phase2,
    tankDepartments: createTankDepartments(pool),
  });
  const pieceExport = createProductionPlanningPieceExport(pool, { planningExport });
  const pauseExport = createProductionPlanningPauseExport(pool, { planningExport });
  const reworkExport = createProductionPlanningReworkExport(pool, { planningExport });

  const mkMachine = async (tag, simplified) => {
    const r = await M.json('/api/manager/machine-areas', 'POST', {
      name: `ZZPC ${tag} ${stamp}`,
      workflow: 'winding',
    });
    const m = r.data && r.data.machine;
    if (!m) throw new Error('machine create failed ' + JSON.stringify(r.data));
    created.machines.push(m.id);
    await pool.query(`UPDATE machines SET fab_simplified = $2 WHERE id = $1`, [m.id, simplified ? 1 : 0]);
    m.slug = m.slug || m.kiosk_slug;
    return m;
  };
  const mkEmp = async (tag) => {
    const r = await M.json('/api/employees', 'POST', {
      code: `ZZPC_${tag}_${stamp}`,
      name: `ZZPC ${tag} ${stamp}`,
      hourly_rate: 30,
      shops: ['Fabrication'],
    });
    const e = r.data && r.data.employee;
    if (!e) throw new Error('employee create failed ' + JSON.stringify(r.data));
    e.id = Number(e.id);
    created.employees.push(e.id);
    return e;
  };
  const mkTeam = async (tag) => {
    const barcode = `ZZPC-${tag}-${stamp}`;
    const { rows } = await pool.query(
      `INSERT INTO teams (name, barcode, department, active, created_at, updated_at)
       VALUES ($1,$2,'Fabrication',1,NOW(),NOW()) RETURNING *`,
      [`ZZPC ${tag} ${stamp}`, barcode]
    );
    const t = rows[0];
    t.id = Number(t.id);
    created.teams.push(t.id);
    return t;
  };
  const mkTank = async (tag, pieces) => {
    const r = await M.json('/api/tanks', 'POST', {
      tank_number: `ZZPC-${tag}-${stamp}`,
      diameter_ft: 10,
      piece_count: pieces,
    });
    const t = r.data && r.data.tank;
    if (!t) throw new Error('tank create failed ' + JSON.stringify(r.data));
    t.id = Number(t.id);
    created.tanks.push(t.id);
    return t;
  };
  const openKiosk = async (machine) => {
    const K = new Client();
    await K.req(`/kiosk/machine/${encodeURIComponent(machine.slug)}`);
    return K;
  };
  const scan = (K, machine, body) =>
    K.json(`/api/kiosk/winding/action?machine=${encodeURIComponent(machine.slug)}`, 'POST', body);
  const confirmStart = async (K, machine, tank, piece, empIds) => {
    const slug = encodeURIComponent(machine.slug);
    const conf = await K.json(`/api/kiosk/winding/fab/confirm?machine=${slug}`, 'POST', {
      tank_number: tank.tank_number,
      piece_number: piece,
      employee_ids: Array.isArray(empIds) ? empIds : [empIds],
    });
    if (!conf.data || !conf.data.ok) throw new Error('confirm failed ' + JSON.stringify(conf.data));
    const start = await K.json(`/api/kiosk/winding/fab/start?machine=${slug}`, 'POST', {
      tank_number: tank.tank_number,
      piece_number: piece,
    });
    if (!start.data || !start.data.ok) throw new Error('start failed ' + JSON.stringify(start.data));
    return start.data;
  };
  const pieceComplete = (K, machine, tank, piece, sessionId) =>
    scan(K, machine, {
      action: 'scan',
      barcode: 'PHASE:PIECE_COMPLETE',
      tank_id: tank.id,
      piece_number: piece,
      session_id: sessionId || null,
      pending: { tank: tank.tank_number, piece },
    });
  const tankComplete = (K, machine, tank, piece) =>
    scan(K, machine, {
      action: 'scan',
      barcode: 'PHASE:TANK_COMPLETE',
      tank_id: tank.id,
      pending: piece != null ? { tank: tank.tank_number, piece } : { tank: tank.tank_number },
    });
  const clearAssignment = (machineId) =>
    pool.query(
      `UPDATE machines SET assigned_team_id = NULL, assigned_team_day = NULL, assigned_team_at = NULL WHERE id = $1`,
      [machineId]
    );
  const staleAssignment = (machineId) =>
    pool.query(`UPDATE machines SET assigned_team_day = '2020-01-01' WHERE id = $1`, [machineId]);
  const laborSnap = async (tankId) => {
    const sessions = await pool.query(
      `SELECT id, started_at, finished_at, status, team_id, activity_code, piece_number
       FROM machine_sessions WHERE tank_id = $1 ORDER BY id`,
      [tankId]
    );
    const workers = await pool.query(
      `SELECT id, employee_id, assigned_at, left_at, status, piece_number
       FROM fab_tank_workers WHERE tank_id = $1 ORDER BY id`,
      [tankId]
    );
    const pieces = await pool.query(
      `SELECT piece_number, status, completed_at FROM tank_pieces WHERE tank_id = $1 ORDER BY piece_number`,
      [tankId]
    );
    const memberships = await pool.query(
      `SELECT id, employee_id, team_id, joined_at, left_at, source
       FROM employee_team_memberships
       WHERE team_id IN (SELECT DISTINCT team_id FROM machine_sessions WHERE tank_id = $1)
       ORDER BY id`,
      [tankId]
    );
    return {
      sessions: sessions.rows.map((r) => ({
        id: String(r.id),
        started_at: r.started_at && new Date(r.started_at).toISOString(),
        finished_at: r.finished_at && new Date(r.finished_at).toISOString(),
        status: r.status,
        team_id: String(r.team_id),
        activity_code: r.activity_code,
        piece_number: Number(r.piece_number) || 1,
      })),
      workers: workers.rows.map((r) => ({
        id: String(r.id),
        employee_id: String(r.employee_id),
        assigned_at: r.assigned_at && new Date(r.assigned_at).toISOString(),
        left_at: r.left_at && new Date(r.left_at).toISOString(),
        status: r.status,
        piece_number: Number(r.piece_number) || 1,
      })),
      pieces: pieces.rows.map((r) => ({
        piece_number: Number(r.piece_number),
        status: r.status,
        completed_at: r.completed_at && new Date(r.completed_at).toISOString(),
      })),
      memberships: memberships.rows.map((r) => ({
        id: String(r.id),
        employee_id: String(r.employee_id),
        team_id: String(r.team_id),
        joined_at: r.joined_at && new Date(r.joined_at).toISOString(),
        left_at: r.left_at && new Date(r.left_at).toISOString(),
        source: r.source,
      })),
    };
  };

  try {
    ok((await M.json('/api/auth/login', 'POST', { username: 'manager', password: PW })).data.ok, 'manager login');
    const mSimp = await mkMachine('S', true);
    const mSimp2 = await mkMachine('S2', true);
    const mLegacy = await mkMachine('L', false);
    const emp = await mkEmp('E1');
    const emp2 = await mkEmp('E2');
    const team = await mkTeam('T');
    const Ks = await openKiosk(mSimp);
    const Ks2 = await openKiosk(mSimp2);
    const Kl = await openKiosk(mLegacy);

    const html = fs.readFileSync(path.join(process.cwd(), 'public/machine-kiosk.js'), 'utf8');
    ok(html.includes("piece_complete: 'PHASE:PIECE_COMPLETE'"), 'Frontend Piece Complete maps to PHASE:PIECE_COMPLETE');
    ok(
      !/if\s*\(\s*!assignment\s*&&\s*fabSimplified[\s\S]{0,80}piece_complete/i.test(html),
      'Frontend does not add a Simplified Piece Complete team guard'
    );

    // 1. Simplified FAB Piece Complete with current assignment
    const t1 = await mkTank('SIMP', 2);
    await confirmStart(Ks, mSimp, t1, 1, emp.id);
    const p1 = await pieceComplete(Ks, mSimp, t1, 1);
    ok(p1.status === 200 && p1.data && p1.data.action === 'piece_complete', '1. Simplified FAB Piece Complete', {
      status: p1.status,
      error: p1.data && p1.data.error,
      message: p1.data && p1.data.message,
      action: p1.data && p1.data.action,
    });
    ok(p1.data && p1.data.piece_number === 1 && p1.data.tank_complete === false, '1b. Only selected piece completed', {
      piece: p1.data && p1.data.piece_number,
      all: p1.data && p1.data.all_pieces_complete,
    });

    // 2. Legacy Phase-Based still requires team
    await clearAssignment(mLegacy.id);
    const tLegacy = await mkTank('LEG', 1);
    const legacyPc = await pieceComplete(Kl, mLegacy, tLegacy, 1);
    ok(legacyPc.status === 409 && legacyPc.data && legacyPc.data.error === 'need_team', '2. Legacy Phase-Based Piece Complete still requires team', {
      status: legacyPc.status,
      error: legacyPc.data && legacyPc.data.error,
      message: legacyPc.data && legacyPc.data.message,
    });
    ok(
      String(legacyPc.data && legacyPc.data.message || '').includes('Team barcode'),
      '2b. Legacy message mentions Team barcode',
      { message: legacyPc.data && legacyPc.data.message }
    );

    // 3. Mixed workflow: Phase-Based historical session, then Simplified continuation + Piece Complete
    const tMix = await mkTank('MIX', 2);
    const legacyAssign = await Kl.json(`/api/kiosk/winding/action?machine=${encodeURIComponent(mLegacy.slug)}`, 'POST', {
      action: 'scan',
      barcode: team.barcode,
      pending: {},
    });
    ok(legacyAssign.status === 200 && legacyAssign.data && legacyAssign.data.ok, '3a. Legacy team assigned for mixed fixture', {
      status: legacyAssign.status,
      error: legacyAssign.data && legacyAssign.data.error,
    });
    const legacyStart = await Kl.json(`/api/kiosk/winding/action?machine=${encodeURIComponent(mLegacy.slug)}`, 'POST', {
      action: 'scan',
      barcode: 'PHASE:WIND',
      pending: { tank: tMix.tank_number, piece: 1 },
      notes: null,
    });
    // Some flows need tank then piece then phase
    if (!(legacyStart.data && legacyStart.data.ok)) {
      await Kl.json(`/api/kiosk/winding/action?machine=${encodeURIComponent(mLegacy.slug)}`, 'POST', {
        action: 'scan',
        barcode: tMix.tank_number,
        pending: {},
      });
      await Kl.json(`/api/kiosk/winding/action?machine=${encodeURIComponent(mLegacy.slug)}`, 'POST', {
        action: 'scan',
        barcode: 'PIECE:1',
        pending: { tank: tMix.tank_number },
      });
      const start2 = await Kl.json(`/api/kiosk/winding/action?machine=${encodeURIComponent(mLegacy.slug)}`, 'POST', {
        action: 'scan',
        barcode: 'PHASE:WIND',
        pending: { tank: tMix.tank_number, piece: 1 },
      });
      ok(start2.status === 200 && start2.data && start2.data.ok, '3b. Legacy Phase-Based session started', {
        status: start2.status,
        error: start2.data && start2.data.error,
        message: start2.data && start2.data.message,
      });
    } else {
      ok(true, '3b. Legacy Phase-Based session started');
    }
    // End the legacy session (finish piece or end shift) so Simplified can continue.
    const endLegacy = await Kl.json(`/api/kiosk/winding/action?machine=${encodeURIComponent(mLegacy.slug)}`, 'POST', {
      action: 'scan',
      barcode: 'REASON:END_SHIFT',
      pending: { tank: tMix.tank_number, piece: 1 },
      confirmed: true,
    });
    ok(endLegacy.status === 200 || (endLegacy.data && endLegacy.data.ok), '3c. Legacy End Shift closes historical work', {
      status: endLegacy.status,
      error: endLegacy.data && endLegacy.data.error,
    });
    const beforeMix = await laborSnap(tMix.id);
    ok(beforeMix.sessions.some((s) => s.activity_code === 'WIND' || s.team_id === String(team.id)), '3d. Historical Phase-Based session preserved before Simplified', {
      sessions: beforeMix.sessions.map((s) => s.activity_code),
    });

    // Continue on Simplified FAB with individual employees, no day team
    await clearAssignment(mSimp.id);
    await confirmStart(Ks, mSimp, tMix, 1, emp.id);
    await clearAssignment(mSimp.id);
    const mixPc = await pieceComplete(Ks, mSimp, tMix, 1);
    ok(
      mixPc.status === 200 &&
        mixPc.data &&
        mixPc.data.action === 'piece_complete' &&
        mixPc.data.error !== 'need_team',
      '3. Mixed workflow Piece Complete without Team barcode',
      {
        status: mixPc.status,
        error: mixPc.data && mixPc.data.error,
        message: mixPc.data && mixPc.data.message,
        action: mixPc.data && mixPc.data.action,
      }
    );
    const afterMix = await laborSnap(tMix.id);
    ok(
      beforeMix.sessions.every((s) => afterMix.sessions.some((a) => a.id === s.id && a.started_at === s.started_at)),
      '3e. Historical Phase-Based sessions preserved after Piece Complete',
      { before: beforeMix.sessions.length, after: afterMix.sessions.length }
    );
    ok(
      afterMix.pieces.find((p) => p.piece_number === 1) && afterMix.pieces.find((p) => p.piece_number === 1).status === 'completed',
      '3f. Piece 1 completed'
    );
    ok(
      afterMix.pieces.find((p) => p.piece_number === 2) && afterMix.pieces.find((p) => p.piece_number === 2).status !== 'completed',
      '3g. Sibling piece remains incomplete'
    );

    // 4. Historical team assignment present on sessions, no current assignment
    const tHist = await mkTank('HIST', 1);
    await confirmStart(Ks, mSimp, tHist, 1, emp.id);
    const histSess = await pool.query(
      `SELECT id, team_id FROM machine_sessions WHERE tank_id = $1 AND status = 'running' ORDER BY id DESC LIMIT 1`,
      [tHist.id]
    );
    ok(histSess.rows[0] && histSess.rows[0].team_id != null, '4a. Session has historical team_id', histSess.rows[0]);
    await clearAssignment(mSimp.id);
    const histPc = await pieceComplete(Ks, mSimp, tHist, 1);
    ok(histPc.status === 200 && histPc.data && histPc.data.action === 'piece_complete', '4. Historical team assignment does not block Piece Complete', {
      status: histPc.status,
      error: histPc.data && histPc.data.error,
      message: histPc.data && histPc.data.message,
    });

    // 5. Missing current team assignment
    const tMiss = await mkTank('MISS', 1);
    await confirmStart(Ks, mSimp, tMiss, 1, emp.id);
    await clearAssignment(mSimp.id);
    const missPc = await pieceComplete(Ks, mSimp, tMiss, 1);
    ok(missPc.status === 200 && missPc.data && missPc.data.action === 'piece_complete', '5. Missing current team assignment Piece Complete', {
      status: missPc.status,
      error: missPc.data && missPc.data.error,
    });

    // 6. Stale previous-day assignment
    const tStale = await mkTank('STALE', 1);
    await confirmStart(Ks, mSimp, tStale, 1, emp.id);
    await staleAssignment(mSimp.id);
    const assignCheck = await phase1.getMachineAssignment(mSimp.id);
    ok(assignCheck == null, '6a. Stale assignment is treated as missing by day scope');
    const stalePc = await pieceComplete(Ks, mSimp, tStale, 1);
    ok(stalePc.status === 200 && stalePc.data && stalePc.data.action === 'piece_complete', '6. Stale team assignment Piece Complete', {
      status: stalePc.status,
      error: stalePc.data && stalePc.data.error,
      message: stalePc.data && stalePc.data.message,
    });

    // 7. Valid completion with no currently assigned open employees
    const tNoEmp = await mkTank('NOEMP', 1);
    await confirmStart(Ks, mSimp, tNoEmp, 1, emp.id);
    await pool.query(
      `UPDATE fab_tank_workers SET left_at = NOW(), status = 'left' WHERE tank_id = $1 AND left_at IS NULL`,
      [tNoEmp.id]
    );
    await clearAssignment(mSimp.id);
    const beforeNoEmp = await laborSnap(tNoEmp.id);
    const noEmpPc = await pieceComplete(Ks, mSimp, tNoEmp, 1);
    ok(noEmpPc.status === 200 && noEmpPc.data && noEmpPc.data.action === 'piece_complete', '7. Piece Complete with no currently assigned employees', {
      status: noEmpPc.status,
      error: noEmpPc.data && noEmpPc.data.error,
    });
    const afterNoEmp = await laborSnap(tNoEmp.id);
    ok(
      JSON.stringify(beforeNoEmp.sessions.map((s) => [s.id, s.started_at])) ===
        JSON.stringify(afterNoEmp.sessions.filter((s) => beforeNoEmp.sessions.some((b) => b.id === s.id)).map((s) => [s.id, s.started_at])),
      '7b. Historical session start timestamps unchanged'
    );

    // 8. Multiple active pieces
    const tMulti = await mkTank('MULTI', 2);
    await confirmStart(Ks, mSimp, tMulti, 1, emp.id);
    await confirmStart(Ks, mSimp, tMulti, 2, emp2.id);
    await clearAssignment(mSimp.id);
    const multi1 = await pieceComplete(Ks, mSimp, tMulti, 1);
    ok(multi1.status === 200 && multi1.data && multi1.data.action === 'piece_complete', '8. Multiple active pieces — Piece 1 completes', {
      status: multi1.status,
      error: multi1.data && multi1.data.error,
    });
    const multiPieces = await laborSnap(tMulti.id);
    ok(
      multiPieces.pieces.find((p) => p.piece_number === 1).status === 'completed' &&
        multiPieces.pieces.find((p) => p.piece_number === 2).status !== 'completed',
      '8b. Sibling piece remains open'
    );
    const multi2 = await pieceComplete(Ks, mSimp, tMulti, 2);
    ok(multi2.status === 200 && multi2.data && multi2.data.all_pieces_complete === true, '11. Final piece completion', {
      all: multi2.data && multi2.data.all_pieces_complete,
    });

    // 9. Multiple active tanks
    const tA = await mkTank('TA', 1);
    const tB = await mkTank('TB', 1);
    await confirmStart(Ks, mSimp, tA, 1, emp.id);
    await confirmStart(Ks, mSimp, tB, 1, emp2.id);
    await clearAssignment(mSimp.id);
    const pcA = await pieceComplete(Ks, mSimp, tA, 1);
    const snapB = await laborSnap(tB.id);
    ok(pcA.status === 200 && pcA.data && pcA.data.action === 'piece_complete', '9. Multiple active tanks — complete one', {
      status: pcA.status,
      error: pcA.data && pcA.data.error,
    });
    ok(snapB.sessions.some((s) => s.status === 'running'), '9b. Other tank session remains running');

    // 10. Two kiosks on one tank
    const tTwo = await mkTank('TWO', 2);
    await confirmStart(Ks, mSimp, tTwo, 1, emp.id);
    await confirmStart(Ks2, mSimp2, tTwo, 2, emp2.id);
    await clearAssignment(mSimp.id);
    await clearAssignment(mSimp2.id);
    const twoPc = await pieceComplete(Ks, mSimp, tTwo, 1);
    ok(twoPc.status === 200 && twoPc.data && twoPc.data.action === 'piece_complete', '10. Two kiosks — Piece Complete on kiosk 1', {
      status: twoPc.status,
      error: twoPc.data && twoPc.data.error,
    });
    const twoSnap = await laborSnap(tTwo.id);
    ok(
      twoSnap.pieces.find((p) => p.piece_number === 1).status === 'completed' &&
        twoSnap.sessions.some((s) => s.piece_number === 2 && s.status === 'running'),
      '10b. Other kiosk piece remains active'
    );

    // 12. Tank Complete confirmation after final piece (yesterday's fix)
    await clearAssignment(mSimp.id);
    const tc = await tankComplete(Ks, mSimp, tMulti, 2);
    ok(tc.status === 200 && tc.data && (tc.data.action === 'tank_complete' || tc.data.ok), '12. Yesterday Tank Complete fix still works without team', {
      status: tc.status,
      action: tc.data && tc.data.action,
      error: tc.data && tc.data.error,
      message: tc.data && tc.data.message,
    });

    // 13. Duplicate Piece Complete
    const tDup = await mkTank('DUP', 1);
    await confirmStart(Ks, mSimp, tDup, 1, emp.id);
    await clearAssignment(mSimp.id);
    const dup1 = await pieceComplete(Ks, mSimp, tDup, 1);
    const dup2 = await pieceComplete(Ks, mSimp, tDup, 1);
    ok(dup1.status === 200 && dup1.data && dup1.data.action === 'piece_complete', '14a. First Piece Complete succeeds');
    ok(
      dup2.status === 409 || (dup2.data && (dup2.data.error === 'no_session' || dup2.data.error === 'piece_completed')),
      '14. Duplicate Piece Complete rejected safely',
      { status: dup2.status, error: dup2.data && dup2.data.error, message: dup2.data && dup2.data.message }
    );

    // 15. Invalid piece completion (no session)
    const tInv = await mkTank('INV', 1);
    await clearAssignment(mSimp.id);
    const inv = await pieceComplete(Ks, mSimp, tInv, 1);
    ok(
      inv.status === 409 && inv.data && inv.data.error === 'no_session',
      '15. Invalid Piece Complete without session rejected',
      { status: inv.status, error: inv.data && inv.data.error, message: inv.data && inv.data.message }
    );
    ok(inv.data && inv.data.error !== 'need_team', '15b. Invalid path is not a Team barcode error', {
      error: inv.data && inv.data.error,
    });

    // 16. FAB QA/QC pause and resolve without day team
    const tQa = await mkTank('QA', 1);
    await confirmStart(Ks, mSimp, tQa, 1, emp.id);
    await clearAssignment(mSimp.id);
    const qa = await scan(Ks, mSimp, {
      action: 'scan',
      barcode: 'ALERT:QA_QC',
      tank_id: tQa.id,
      pending: { tank: tQa.tank_number, piece: 1 },
      notes: 'zzpc qa',
    });
    ok(qa.status === 200 && qa.data && qa.data.ok, '16. FAB QA/QC without day team', {
      status: qa.status,
      error: qa.data && qa.data.error,
    });
    const qaAlertId = qa.data && qa.data.alert && qa.data.alert.id;
    const qaResolve = await scan(Ks, mSimp, {
      action: 'scan',
      barcode: 'QA_QC_RESOLVE',
      tank_id: tQa.id,
      alert_id: qaAlertId,
      pending: { tank: tQa.tank_number, piece: 1 },
      resolution_note: 'fixed',
    });
    ok(qaResolve.status === 200 && qaResolve.data && qaResolve.data.ok, '16b. FAB QA/QC Resolve without day team', {
      status: qaResolve.status,
      error: qaResolve.data && qaResolve.data.error,
    });

    // 17. Correction without day team
    const tCorr = await mkTank('CORR', 1);
    await confirmStart(Ks, mSimp, tCorr, 1, emp.id);
    await clearAssignment(mSimp.id);
    const corr = await scan(Ks, mSimp, {
      action: 'scan',
      barcode: 'PHASE:CORRECTIONS',
      tank_id: tCorr.id,
      pending: { tank: tCorr.tank_number, piece: 1 },
      notes: 'zzpc correction',
    });
    ok(
      corr.status === 200 &&
        corr.data &&
        corr.data.ok &&
        corr.data.error !== 'need_team',
      '18. Correction workflow without Team barcode',
      { status: corr.status, error: corr.data && corr.data.error, action: corr.data && corr.data.action }
    );

    // 19. Lunch and Resume without day team
    const tLunch = await mkTank('LUNCH', 1);
    await confirmStart(Ks, mSimp, tLunch, 1, emp.id);
    await clearAssignment(mSimp.id);
    const lunch = await scan(Ks, mSimp, {
      action: 'scan',
      barcode: 'STOP:LUNCH',
      tank_id: tLunch.id,
      pending: { tank: tLunch.tank_number, piece: 1 },
    });
    ok(lunch.status === 200 && lunch.data && lunch.data.ok, '19. Lunch without day team', {
      status: lunch.status,
      error: lunch.data && lunch.data.error,
    });
    const resume = await scan(Ks, mSimp, {
      action: 'scan',
      barcode: 'RESUME',
      tank_id: tLunch.id,
      pending: { tank: tLunch.tank_number, piece: 1 },
    });
    ok(resume.status === 200 && resume.data && resume.data.ok, '19b. Resume without day team', {
      status: resume.status,
      error: resume.data && resume.data.error,
    });

    // 20. End Shift and Resume
    const tShift = await mkTank('SHIFT', 1);
    await confirmStart(Ks, mSimp, tShift, 1, emp.id);
    await clearAssignment(mSimp.id);
    const endShift = await scan(Ks, mSimp, {
      action: 'scan',
      barcode: 'REASON:END_SHIFT',
      tank_id: tShift.id,
      pending: { tank: tShift.tank_number, piece: 1 },
      confirmed: true,
    });
    ok(endShift.status === 200 && endShift.data && endShift.data.ok, '20. End Shift without day team', {
      status: endShift.status,
      error: endShift.data && endShift.data.error,
      message: endShift.data && endShift.data.message,
    });

    // 21. Employee transfer / add without inventing team barcode requirement
    const tXfer = await mkTank('XFER', 1);
    await confirmStart(Ks, mSimp, tXfer, 1, emp.id);
    await clearAssignment(mSimp.id);
    const addEmp = await Ks.json(`/api/kiosk/winding/fab/employees/add?machine=${encodeURIComponent(mSimp.slug)}`, 'POST', {
      tank_id: tXfer.id,
      piece_number: 1,
      employee_id: emp2.id,
    });
    ok(addEmp.status === 200 && addEmp.data && addEmp.data.ok, '21. Add Employee without Team barcode', {
      status: addEmp.status,
      error: addEmp.data && addEmp.data.error,
    });

    // 22. Historical labor unchanged across Piece Complete
    const tLab = await mkTank('LAB', 1);
    await confirmStart(Ks, mSimp, tLab, 1, emp.id);
    const beforeLab = await laborSnap(tLab.id);
    await clearAssignment(mSimp.id);
    await pieceComplete(Ks, mSimp, tLab, 1);
    const afterLab = await laborSnap(tLab.id);
    ok(
      beforeLab.sessions.every((s) => {
        const match = afterLab.sessions.find((a) => a.id === s.id);
        return match && match.started_at === s.started_at;
      }),
      '22. Historical labor session starts unchanged'
    );
    ok(afterLab.sessions.length === beforeLab.sessions.length, '22b. No artificial labor sessions created', {
      before: beforeLab.sessions.length,
      after: afterLab.sessions.length,
    });

    // 23. Legacy team validation remains valid
    await clearAssignment(mLegacy.id);
    const legacyTeamStill = await scan(Kl, mLegacy, { action: 'scan', barcode: `TANK_${tLegacy.tank_number}`, pending: {} });
    // tank scan without team on legacy
    const legacyTank = await scan(Kl, mLegacy, { action: 'scan', barcode: tLegacy.tank_number, pending: {} });
    ok(legacyTank.status === 409 && legacyTank.data && legacyTank.data.error === 'need_team', '23. Legacy team validation remains valid', {
      status: legacyTank.status,
      error: legacyTank.data && legacyTank.data.error,
    });
    void legacyTeamStill;

    // 24. Simplified FAB does not incorrectly require legacy team barcode for Piece Complete
    const tFinal = await mkTank('FINAL', 1);
    await confirmStart(Ks, mSimp, tFinal, 1, emp.id);
    await clearAssignment(mSimp.id);
    const finalPc = await pieceComplete(Ks, mSimp, tFinal, 1);
    ok(
      finalPc.status === 200 &&
        finalPc.data &&
        finalPc.data.action === 'piece_complete' &&
        String(finalPc.data.message || '').indexOf('Team barcode') < 0,
      '24. Simplified FAB Piece Complete does not require Team barcode',
      { status: finalPc.status, message: finalPc.data && finalPc.data.message, error: finalPc.data && finalPc.data.error }
    );

    // Production notes without team
    const note = await Ks.json(`/api/kiosk/winding/notes?machine=${encodeURIComponent(mSimp.slug)}`, 'POST', {
      body: 'zzpc note',
      note_type: 'general',
      tank_number: tFinal.tank_number,
      piece_number: 1,
    });
    ok(note.status === 201 || (note.data && note.data.ok), 'Production Notes without Team barcode', {
      status: note.status,
      error: note.data && note.data.error,
    });

    // CSV schemas unchanged + automatic export disabled
    ok(PIECE_COLUMNS.length === 19, 'Piece CSV still 19 columns', { n: PIECE_COLUMNS.length });
    ok(PAUSE_COLUMNS.length === 21, 'Pause CSV still 21 columns', { n: PAUSE_COLUMNS.length });
    ok(REWORK_COLUMNS.length === 23, 'Rework CSV still 23 columns', { n: REWORK_COLUMNS.length });
    ok(SUMMARY_COLUMNS.length === 7, 'Unique Rework CSV still 7 columns', { n: SUMMARY_COLUMNS.length });
    ok(FUTURE_AUTOMATION.automaticExportEnabled === false, 'Automatic export remains disabled');

    const today = new Date();
    const ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const tankReport = await planningExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'date_range' });
    ok(tankReport.ok && tankReport.body.columns.length === 40, 'Tank CSV still 40 columns', { n: tankReport.body.columns.length });
    const pieceReport = await pieceExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'date_range' });
    ok(pieceReport.ok && pieceReport.body.columns.length === 19, 'Planning piece export builds with 19 columns');
    const pauseReport = await pauseExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'date_range' });
    ok(pauseReport.ok && pauseReport.body.columns.length === 21, 'Planning pause export builds with 21 columns');
    const reworkReport = await reworkExport.buildReport({ startDate: ymd, endDate: ymd, scope: 'date_range' });
    ok(reworkReport.ok && reworkReport.body.columns.length === 23, 'Planning rework export builds with 23 columns');
    ok(reworkReport.body.summary_columns.length === 7, 'Planning unique rework summary has 7 columns');
  } catch (err) {
    ok(false, 'harness error', { message: err.message, stack: String(err.stack).slice(0, 600) });
  } finally {
    try {
      if (created.domes.length) {
        await pool.query(`DELETE FROM dome_installations WHERE dome_id = ANY($1::bigint[])`, [created.domes]).catch(() => {});
        await pool.query(`DELETE FROM domes WHERE id = ANY($1::bigint[])`, [created.domes]).catch(() => {});
      }
      if (created.tanks.length) {
        await pool.query(`DELETE FROM fab_tank_workers WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM part_complete_events WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(
          `DELETE FROM session_team_members WHERE session_id IN (SELECT id FROM machine_sessions WHERE tank_id = ANY($1::bigint[]))`,
          [created.tanks]
        ).catch(() => {});
        await pool.query(`DELETE FROM machine_session_pauses WHERE session_id IN (SELECT id FROM machine_sessions WHERE tank_id = ANY($1::bigint[]))`, [
          created.tanks,
        ]).catch(() => {});
        await pool.query(`DELETE FROM alert_events WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM production_notes WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM machine_sessions WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM tank_pieces WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM tanks WHERE id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
      }
      if (created.teams.length) {
        await pool.query(`DELETE FROM employee_team_memberships WHERE team_id = ANY($1::bigint[])`, [created.teams]).catch(() => {});
        await pool.query(`DELETE FROM teams WHERE id = ANY($1::bigint[])`, [created.teams]).catch(() => {});
      }
      if (created.machines.length) {
        await pool.query(`UPDATE machines SET active_tank_id = NULL, assigned_team_id = NULL WHERE id = ANY($1::bigint[])`, [
          created.machines,
        ]).catch(() => {});
        await pool.query(`DELETE FROM machine_sessions WHERE machine_id = ANY($1::bigint[])`, [created.machines]).catch(() => {});
        await pool.query(`DELETE FROM machines WHERE id = ANY($1::bigint[])`, [created.machines]).catch(() => {});
      }
      if (created.employees.length) {
        await pool.query(`UPDATE employees SET is_active = 0 WHERE id = ANY($1::bigint[])`, [created.employees]).catch(() => {});
      }
    } catch (cleanupErr) {
      console.error('cleanup', cleanupErr.message);
    }
    await pool.end().catch(() => {});
    const pass = log.filter((x) => x.ok).length;
    console.log(`\nSUMMARY ${pass}/${log.length} passed`);
    process.exit(pass === log.length ? 0 : 1);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
