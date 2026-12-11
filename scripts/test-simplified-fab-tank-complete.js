'use strict';

/**
 * Simplified FAB Tank Complete: must work without a current-day team assignment.
 * Local DB only. Creates and cleans ZZTC fixtures.
 */
const fs = require('fs');
const path = require('path');
process.chdir(path.join(__dirname, '..'));
require('./load-env');
const { Pool } = require('pg');
const { parseDatabaseUrl, isLocalHost, isNeonUrl } = require('./db-config');

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const PW = process.env.DEFAULT_MANAGER_PASSWORD || 'manager123';
const stamp = String(Date.now()).slice(-6);
const raw = process.env.DATABASE_URL;
const db = parseDatabaseUrl(raw);
if (!isLocalHost(db.host) || isNeonUrl(raw)) {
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
    } catch {}
    return { status: r.status, data };
  }
  json(p, method, body) {
    return this.req(p, { method, body: body ? JSON.stringify(body) : undefined });
  }
}

const log = [];
const ok = (c, n, d) => {
  log.push({ ok: !!c, n, d });
  console.log((c ? 'PASS ' : 'FAIL ') + n, d ? JSON.stringify(d).slice(0, 280) : '');
};

(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const M = new Client();
  const created = { machines: [], tanks: [], employees: [], teams: [], domes: [] };

  const mkMachine = async (tag, simplified) => {
    const r = await M.json('/api/manager/machine-areas', 'POST', {
      name: `ZZTC ${tag} ${stamp}`,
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
      code: `ZZTC_${tag}_${stamp}`,
      name: `ZZTC ${tag} ${stamp}`,
      hourly_rate: 30,
      shops: ['Fabrication'],
    });
    const e = r.data && r.data.employee;
    if (!e) throw new Error('employee create failed ' + JSON.stringify(r.data));
    e.id = Number(e.id);
    created.employees.push(e.id);
    return e;
  };
  const mkTank = async (tag, pieces) => {
    const r = await M.json('/api/tanks', 'POST', {
      tank_number: `ZZTC-${tag}-${stamp}`,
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
  const confirmStart = async (K, machine, tank, piece, empId) => {
    const slug = encodeURIComponent(machine.slug);
    const conf = await K.json(`/api/kiosk/winding/fab/confirm?machine=${slug}`, 'POST', {
      tank_number: tank.tank_number,
      piece_number: piece,
      employee_ids: [empId],
    });
    if (!conf.data || !conf.data.ok) throw new Error('confirm failed ' + JSON.stringify(conf.data));
    const start = await K.json(`/api/kiosk/winding/fab/start?machine=${slug}`, 'POST', {
      tank_number: tank.tank_number,
      piece_number: piece,
    });
    if (!start.data || !start.data.ok) throw new Error('start failed ' + JSON.stringify(start.data));
    return start.data;
  };
  const scan = (K, machine, body) =>
    K.json(`/api/kiosk/winding/action?machine=${encodeURIComponent(machine.slug)}`, 'POST', body);
  const pieceComplete = (K, machine, tank, piece) =>
    scan(K, machine, {
      action: 'scan',
      barcode: 'PHASE:PIECE_COMPLETE',
      tank_id: tank.id,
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
    pool.query(`UPDATE machines SET assigned_team_day = '2026-12-09' WHERE id = $1`, [machineId]);
  const finishTwo = async (K, machine, tank, empId) => {
    await confirmStart(K, machine, tank, 1, empId);
    const p1 = await pieceComplete(K, machine, tank, 1);
    await confirmStart(K, machine, tank, 2, empId);
    const p2 = await pieceComplete(K, machine, tank, 2);
    return { p1, p2 };
  };
  const tankState = async (id) => {
    const { rows } = await pool.query(
      `SELECT status, fab_completed_at, piece_count FROM tanks WHERE id = $1`,
      [id]
    );
    return rows[0];
  };
  const laborSnap = async (tankId) => {
    const sessions = await pool.query(
      `SELECT id, started_at, finished_at, status, team_id, activity_code
       FROM machine_sessions WHERE tank_id = $1 ORDER BY id`,
      [tankId]
    );
    const workers = await pool.query(
      `SELECT id, employee_id, assigned_at, left_at, status
       FROM fab_tank_workers WHERE tank_id = $1 ORDER BY id`,
      [tankId]
    );
    const pieces = await pool.query(
      `SELECT piece_number, status, completed_at FROM tank_pieces WHERE tank_id = $1 ORDER BY piece_number`,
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
      })),
      workers: workers.rows.map((r) => ({
        id: String(r.id),
        employee_id: String(r.employee_id),
        assigned_at: r.assigned_at && new Date(r.assigned_at).toISOString(),
        left_at: r.left_at && new Date(r.left_at).toISOString(),
        status: r.status,
      })),
      pieces: pieces.rows.map((r) => ({
        piece_number: Number(r.piece_number),
        status: r.status,
        completed_at: r.completed_at && new Date(r.completed_at).toISOString(),
      })),
    };
  };

  try {
    ok((await M.json('/api/auth/login', 'POST', { username: 'manager', password: PW })).data.ok, 'manager login');
    const m1 = await mkMachine('A', true);
    const m2 = await mkMachine('B', true);
    const legacy = await mkMachine('L', false);
    const emp = await mkEmp('E1');
    const empB = await mkEmp('E2');
    const K1 = await openKiosk(m1);
    const K2 = await openKiosk(m2);
    const KL = await openKiosk(legacy);

    const i18n = fs.readFileSync(path.join(process.cwd(), 'public', 'fab-kiosk-i18n.js'), 'utf8');
    ok(i18n.includes("'fk.btn.tankComplete': 'Tank Complete'"), 'English Tank Complete label present');
    ok(i18n.includes("'fk.btn.tankComplete': 'Tanque Completo'"), 'Spanish Tank Complete label present');
    ok(i18n.includes("'fk.tankCompletePrompt.confirm': 'Complete Tank'"), 'English complete prompt present');
    ok(i18n.includes("'fk.tankCompletePrompt.confirm': 'Completar Tanque'"), 'Spanish complete prompt present');

    // 1 + 2 + 3: two completed pieces, no assigned team, no active employees, final-piece popup path
    const t1 = await mkTank('NOTEAM', 2);
    const fin1 = await finishTwo(K1, m1, t1, emp.id);
    ok(fin1.p2.data && fin1.p2.data.all_pieces_complete === true, 'Final piece completion reports all pieces complete', {
      all: fin1.p2.data && fin1.p2.data.all_pieces_complete,
    });
    const before1 = await laborSnap(t1.id);
    const openWorkers = await pool.query(
      `SELECT COUNT(*)::int AS n FROM fab_tank_workers WHERE tank_id = $1 AND left_at IS NULL`,
      [t1.id]
    );
    ok(openWorkers.rows[0].n === 0, 'No active employees remain after both pieces complete');
    await clearAssignment(m1.id);
    const tc1 = await tankComplete(K1, m1, t1, 2);
    const st1 = await tankState(t1.id);
    ok(tc1.status === 200 && tc1.data && tc1.data.ok && tc1.data.action === 'tank_complete', 'Two completed pieces with no assigned team can Tank Complete', {
      status: tc1.status,
      error: tc1.data && tc1.data.error,
      message: tc1.data && tc1.data.message,
    });
    ok(st1 && st1.status === 'ready_for_assembly' && st1.fab_completed_at, 'Tank Complete routes to Assembly', st1);
    const after1 = await laborSnap(t1.id);
    ok(after1.sessions.length === before1.sessions.length, 'No artificial labor sessions created', {
      before: before1.sessions.length,
      after: after1.sessions.length,
    });
    ok(
      JSON.stringify(after1.sessions.map((s) => [s.id, s.started_at, s.finished_at, s.status])) ===
        JSON.stringify(before1.sessions.map((s) => [s.id, s.started_at, s.finished_at, s.status])),
      'Historical labor session timestamps unchanged'
    );
    ok(
      JSON.stringify(after1.pieces) === JSON.stringify(before1.pieces),
      'Piece completion timestamps unchanged'
    );
    ok(
      JSON.stringify(after1.workers) === JSON.stringify(before1.workers),
      'Historical employee membership intervals unchanged'
    );

    // 4: Not Now fallback, stale previous-day assignment, no active employees
    const t2 = await mkTank('NOTNOW', 2);
    await finishTwo(K1, m1, t2, emp.id);
    await staleAssignment(m1.id);
    const cfg = await K1.req(`/api/kiosk/winding/config?machine=${encodeURIComponent(m1.slug)}`);
    const cards = (cfg.data && cfg.data.fab_production_cards) || [];
    const ready = cards.find((c) => Number(c.tank_id) === t2.id);
    ok(ready && ready.ready_for_tank_complete, 'Ready for Tank Complete card remains after Not Now path', {
      status: ready && ready.status,
    });
    const tc2 = await tankComplete(K1, m1, t2, ready ? ready.piece_number : 2);
    ok(tc2.status === 200 && tc2.data && tc2.data.action === 'tank_complete', 'Tank Complete after Not Now works without current-day team', {
      status: tc2.status,
      error: tc2.data && tc2.data.error,
      message: tc2.data && tc2.data.message,
    });

    // 5: refresh = reload config, then complete
    const t3 = await mkTank('REFRESH', 2);
    await finishTwo(K1, m1, t3, emp.id);
    await clearAssignment(m1.id);
    await K1.req(`/api/kiosk/winding/config?machine=${encodeURIComponent(m1.slug)}`);
    const tc3 = await tankComplete(K1, m1, t3, 2);
    ok(tc3.status === 200 && tc3.data && tc3.data.ok, 'Tank Complete after kiosk refresh works without team', {
      status: tc3.status,
      error: tc3.data && tc3.data.error,
    });

    // 6: rescan tank, then complete
    const t4 = await mkTank('RESCAN', 2);
    await finishTwo(K1, m1, t4, emp.id);
    await clearAssignment(m1.id);
    const rescanned = await scan(K1, m1, { action: 'scan', barcode: t4.tank_number, pending: {} });
    ok(rescanned.status === 200 && rescanned.data && rescanned.data.ok, 'Rescan of completed-piece tank succeeds without team', {
      status: rescanned.status,
      action: rescanned.data && rescanned.data.action,
      error: rescanned.data && rescanned.data.error,
    });
    const tc4 = await tankComplete(K1, m1, t4, 2);
    ok(tc4.status === 200 && tc4.data && tc4.data.ok, 'Tank Complete after rescanning works without team', {
      status: tc4.status,
      error: tc4.data && tc4.data.error,
      message: tc4.data && tc4.data.message,
    });

    // 7: mixed Phase-Based history, then Simplified completion
    const t5 = await mkTank('MIXED', 2);
    const teamRes = await pool.query(`SELECT team_id FROM machine_sessions WHERE tank_id = $1 LIMIT 1`, [t1.id]);
    const histTeam = teamRes.rows[0] ? Number(teamRes.rows[0].team_id) : null;
    if (histTeam) {
      await pool.query(
        `INSERT INTO machine_sessions
           (machine_id, team_id, tank_id, activity_code, activity_name, status, started_at, finished_at, piece_number)
         VALUES ($1, $2, $3, 'CHOP', 'Chop', 'finished', NOW() - INTERVAL '2 days', NOW() - INTERVAL '2 days', 1)`,
        [m1.id, histTeam, t5.id]
      );
    }
    await finishTwo(K1, m1, t5, emp.id);
    await clearAssignment(m1.id);
    const tc5 = await tankComplete(K1, m1, t5, 2);
    ok(tc5.status === 200 && tc5.data && tc5.data.ok, 'Mixed Phase-Based/Simplified history can Tank Complete without team', {
      status: tc5.status,
      error: tc5.data && tc5.data.error,
      message: tc5.data && tc5.data.message,
    });

    // 8: pieces completed on different kiosks; complete from the other kiosk with no assignment
    const t6 = await mkTank('CROSS', 2);
    await confirmStart(K1, m1, t6, 1, emp.id);
    await pieceComplete(K1, m1, t6, 1);
    await confirmStart(K2, m2, t6, 2, empB.id);
    const crossLast = await pieceComplete(K2, m2, t6, 2);
    ok(crossLast.data && crossLast.data.all_pieces_complete === true, 'Cross-kiosk final piece reports all complete');
    await clearAssignment(m1.id);
    await clearAssignment(m2.id);
    const tc6 = await tankComplete(K1, m1, t6, 1);
    ok(tc6.status === 200 && tc6.data && tc6.data.ok, 'Tank Complete from the other kiosk works without team', {
      status: tc6.status,
      error: tc6.data && tc6.data.error,
      message: tc6.data && tc6.data.message,
    });

    // 9: historical Dome Install record
    const t7 = await mkTank('DOME', 2);
    await finishTwo(K1, m1, t7, emp.id);
    const domeIns = await pool.query(
      `INSERT INTO domes (dome_number, dome_type, diameter_ft, weight_lbs, production_status, inventory_status, source, completed_at, installed_at, installed_tank_id, installed_tank_number, installed_piece_number)
       VALUES ($1, 'Petro', 10, 100, 'completed', 'installed', 'manual', NOW(), NOW(), $2, $3, 1)
       RETURNING id`,
      [`ZZTC-D-${stamp}`, t7.id, t7.tank_number]
    );
    created.domes.push(Number(domeIns.rows[0].id));
    await pool.query(
      `INSERT INTO dome_installations
         (dome_id, tank_id, tank_number, piece_number, machine_id, status, started_at, finished_at)
       VALUES ($1, $2, $3, 1, $4, 'installed', NOW() - INTERVAL '1 hour', NOW())`,
      [created.domes[created.domes.length - 1], t7.id, t7.tank_number, m1.id]
    );
    await clearAssignment(m1.id);
    const tc7 = await tankComplete(K1, m1, t7, 2);
    const domeAfter = await pool.query(
      `SELECT status, finished_at FROM dome_installations WHERE tank_id = $1`,
      [t7.id]
    );
    ok(tc7.status === 200 && tc7.data && tc7.data.ok, 'Tank with completed Dome Install can Tank Complete without team', {
      status: tc7.status,
      error: tc7.data && tc7.data.error,
      message: tc7.data && tc7.data.message,
    });
    ok(domeAfter.rows[0] && domeAfter.rows[0].status === 'installed', 'Dome Install history remains installed');

    // End Shift resume, then complete without team
    const t8 = await mkTank('SHIFT', 2);
    await confirmStart(K1, m1, t8, 1, emp.id);
    const ended = await scan(K1, m1, {
      action: 'scan',
      barcode: 'REASON:END_SHIFT',
      tank_id: t8.id,
      pending: { tank: t8.tank_number, piece: 1 },
    });
    ok(ended.data && ended.data.ok, 'End Shift on Simplified card succeeds', {
      status: ended.status,
      error: ended.data && ended.data.error,
      message: ended.data && ended.data.message,
    });
    await confirmStart(K1, m1, t8, 1, emp.id);
    await pieceComplete(K1, m1, t8, 1);
    await confirmStart(K1, m1, t8, 2, emp.id);
    await pieceComplete(K1, m1, t8, 2);
    await clearAssignment(m1.id);
    const tc8 = await tankComplete(K1, m1, t8, 2);
    ok(tc8.status === 200 && tc8.data && tc8.data.ok, 'Tank resumed after End Shift can Tank Complete without team', {
      status: tc8.status,
      error: tc8.data && tc8.data.error,
      message: tc8.data && tc8.data.message,
    });

    // 10: incomplete tank rejected
    const t9 = await mkTank('INCOMP', 2);
    await confirmStart(K1, m1, t9, 1, emp.id);
    await pieceComplete(K1, m1, t9, 1);
    await clearAssignment(m1.id);
    const tc9 = await tankComplete(K1, m1, t9, 1);
    const st9 = await tankState(t9.id);
    ok(tc9.status === 409 && tc9.data && tc9.data.error === 'pieces_incomplete', 'Incomplete tank is rejected', {
      status: tc9.status,
      error: tc9.data && tc9.data.error,
      message: tc9.data && tc9.data.message,
    });
    ok(st9 && st9.status !== 'ready_for_assembly' && !st9.fab_completed_at, 'Incomplete tank is not released', st9);

    // 11: duplicate Tank Complete
    const dup = await tankComplete(K1, m1, t1, 2);
    const stDup = await tankState(t1.id);
    ok(dup.status === 200 && dup.data && dup.data.ok, 'Duplicate Tank Complete is idempotent', {
      status: dup.status,
      already: dup.data && dup.data.already_complete,
      error: dup.data && dup.data.error,
      message: dup.data && dup.data.message,
    });
    ok(stDup && stDup.status === 'ready_for_assembly', 'Duplicate Tank Complete keeps Assembly routing', stDup);

    // 12: concurrent Tank Complete
    const t10 = await mkTank('CONCUR', 2);
    await finishTwo(K1, m1, t10, emp.id);
    await clearAssignment(m1.id);
    const beforeC = await laborSnap(t10.id);
    const [c1, c2] = await Promise.all([tankComplete(K1, m1, t10, 2), tankComplete(K1, m1, t10, 2)]);
    const stC = await tankState(t10.id);
    const afterC = await laborSnap(t10.id);
    ok(
      (c1.data && c1.data.ok) || (c2.data && c2.data.ok),
      'Concurrent Tank Complete has a successful release',
      {
        a: { status: c1.status, error: c1.data && c1.data.error, action: c1.data && c1.data.action },
        b: { status: c2.status, error: c2.data && c2.data.error, action: c2.data && c2.data.action },
      }
    );
    ok(stC && stC.status === 'ready_for_assembly', 'Concurrent Tank Complete ends ready for Assembly', stC);
    ok(afterC.sessions.length === beforeC.sessions.length, 'Concurrent Tank Complete creates no artificial sessions');

    // 13: legacy Phase-Based still requires team
    await pool.query(
      `UPDATE machines SET assigned_team_id = NULL, assigned_team_day = NULL, assigned_team_at = NULL WHERE id = $1`,
      [legacy.id]
    );
    const t11 = await mkTank('LEGACY', 1);
    const legacyScan = await scan(KL, legacy, { action: 'scan', barcode: t11.tank_number, pending: {} });
    ok(legacyScan.status === 409 && legacyScan.data && legacyScan.data.error === 'need_team', 'Legacy Phase-Based tank scan still requires team', {
      status: legacyScan.status,
      error: legacyScan.data && legacyScan.data.error,
      message: legacyScan.data && legacyScan.data.message,
    });
    const legacyTc = await tankComplete(KL, legacy, t11, 1);
    ok(legacyTc.status === 409 && legacyTc.data && legacyTc.data.error === 'need_team', 'Legacy Phase-Based Tank Complete still requires team', {
      status: legacyTc.status,
      error: legacyTc.data && legacyTc.data.error,
      message: legacyTc.data && legacyTc.data.message,
    });

    // Simplified FAB rejects Team barcodes, so card actions must not dead-end on need_team.
    // Manufacturing phase barcodes remain blocked; Correction may continue without a day team.
    await clearAssignment(m1.id);
    const phaseBlocked = await scan(K1, m1, {
      action: 'scan',
      barcode: 'PHASE:WIND',
      tank_id: t9.id,
      pending: { tank: t9.tank_number, piece: 2 },
    });
    ok(
      phaseBlocked.status === 409 &&
        phaseBlocked.data &&
        (phaseBlocked.data.error === 'need_team' || phaseBlocked.data.error === 'fab_simplified_no_phase'),
      'Simplified non-complete manufacturing phase still blocked without day team',
      {
        status: phaseBlocked.status,
        error: phaseBlocked.data && phaseBlocked.data.error,
      }
    );
  } catch (err) {
    ok(false, 'harness error', { message: err.message, stack: String(err.stack).slice(0, 500) });
  } finally {
    try {
      if (created.domes.length) {
        await pool.query(`DELETE FROM dome_installations WHERE dome_id = ANY($1::bigint[])`, [created.domes]).catch(() => {});
        await pool.query(`DELETE FROM domes WHERE id = ANY($1::bigint[])`, [created.domes]).catch(() => {});
      }
      if (created.tanks.length) {
        await pool.query(`DELETE FROM fab_tank_workers WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM part_complete_events WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM session_team_members WHERE session_id IN (SELECT id FROM machine_sessions WHERE tank_id = ANY($1::bigint[]))`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM machine_sessions WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM tank_pieces WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM tanks WHERE id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
      }
      if (created.machines.length) {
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
})();
