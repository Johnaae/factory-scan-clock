'use strict';

/**
 * Phase 4.7.5 — permanent regression: multiple bulkheads per tank.
 *   node scripts/test-bulkhead-multi-assign.js
 *
 * Local only. Refuses Neon. Requires localhost:3000 and a local DB where
 * idx_bulkhead_assignments_one_live_tank has already been dropped (proposed
 * Phase 4.7.5 migration). Uses isolated ZZBHM* fixtures only.
 *
 * Covers: zero/one/many assignments, duplicate prevention, concurrent
 * assignment, historical preservation, active Assembly labor preservation,
 * export status aggregation, and Combined CSV 115-column / one-row-per-tank.
 */

require('./load-env');
const fs = require('fs');
const path = require('path');
const { isNeonUrl, parseDatabaseUrl, isLocalHost } = require('./db-config');
const { pool, closePool } = require('./db');
const { createProductionPlanningExport } = require('./production-planning-export');
const { COMBINED_CSV_COLUMNS } = require('./production-planning-combined-export');

const BASE = 'http://localhost:3000';
const MANAGER_PASSWORD = process.env.DEFAULT_MANAGER_PASSWORD || 'manager123';
const ROOT = path.join(__dirname, '..');

let failures = 0;
function check(cond, msg, extra) {
  console.log(
    `${cond ? 'PASS' : 'FAIL'}  ${msg}${
      !cond && extra !== undefined ? `  -> ${JSON.stringify(extra).slice(0, 500)}` : ''
    }`
  );
  if (!cond) failures += 1;
}

class Client {
  constructor() {
    this.cookie = '';
  }
  async req(p, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (this.cookie) headers.Cookie = this.cookie;
    const res = await fetch(BASE + p, { redirect: 'manual', ...opts, headers });
    for (const c of res.headers.getSetCookie ? res.headers.getSetCookie() : []) {
      const part = c.split(';')[0];
      if (part.startsWith('factory_scan_sid=')) this.cookie = part;
    }
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch (_e) {}
    return { status: res.status, data, text };
  }
  json(p, method, body) {
    return this.req(p, { method, body: JSON.stringify(body || {}) });
  }
}

function ymd(d) {
  return d.toISOString().slice(0, 10);
}

async function finishBulkhead(dact, number, workerId) {
  let r = await dact({
    action: 'create_bulkhead',
    bulkhead_number: number,
    bulkhead_type: 'Petro',
    diameter_ft: 8,
    worker_ids: [workerId],
  });
  if (!(r.data && r.data.ok)) return { ok: false, r };
  const id = r.data.bulkhead.id;
  r = await dact({ action: 'start_bulkhead', bulkhead_id: id, confirm_transfer: true });
  if (!(r.data && r.data.ok)) return { ok: false, r };
  r = await dact({ action: 'finish_bulkhead', bulkhead_id: id, weight_lbs: 100 });
  return { ok: Boolean(r.data && r.data.ok), id, r };
}

async function liveAssignments(tankId) {
  const { rows } = await pool.query(
    `SELECT id, bulkhead_id, status, assigned_at, installed_at, created_at, updated_at
     FROM bulkhead_assignments
     WHERE tank_id = $1 AND status IN ('assigned','installed')
     ORDER BY id`,
    [tankId]
  );
  return rows;
}

async function main() {
  const raw = process.env.DATABASE_URL;
  const parsed = parseDatabaseUrl(raw);
  if (isNeonUrl(raw) || !isLocalHost(parsed.host) || parsed.database !== 'factory_scan_clock') {
    throw new Error('Refusing non-local database.');
  }
  const { rows: dbInfo } = await pool.query('SELECT current_database() AS db');
  console.log('DB', dbInfo[0].db, parsed.host);

  const idx = await pool.query(
    `SELECT 1 FROM pg_indexes WHERE indexname = 'idx_bulkhead_assignments_one_live_tank'`
  );
  check(idx.rows.length === 0, 'L. local DB no longer has one-live-tank unique index');

  const js = fs.readFileSync(path.join(ROOT, 'public/assembly-kiosk.js'), 'utf8');
  const i18n = fs.readFileSync(path.join(ROOT, 'public/assembly-kiosk-i18n.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'public/assembly-kiosk.html'), 'utf8');
  check(js.includes('ak.btn.addBulkhead') && js.includes('tankBulkheadListHtml'), 'K. kiosk lists all bulkheads and keeps Add Bulkhead');
  check(i18n.includes("'ak.btn.addBulkhead': 'ADD BULKHEAD'") && i18n.includes("'ak.btn.addBulkhead': 'AGREGAR MAMPARO'"), 'K. English and Spanish Add Bulkhead strings');
  check(html.includes('assembly-kiosk.js?v=bulkhead-multi-1'), 'K. assembly kiosk cache-bust updated');
  check(COMBINED_CSV_COLUMNS.length === 115, 'J. Combined CSV still has 115 columns', { n: COMBINED_CSV_COLUMNS.length });

  const historical = await pool.query(
    `SELECT id, bulkhead_id, tank_id, status, assigned_at, installed_at, cancelled_at, created_at, updated_at
     FROM bulkhead_assignments
     WHERE COALESCE(tank_number, '') NOT LIKE 'ZZBHM%'
       AND COALESCE(tank_number, '') NOT LIKE 'ZZP3BI%'
       AND COALESCE(tank_number, '') NOT LIKE 'ZZABD%'
     ORDER BY id`
  );

  const stamp = String(Date.now()).slice(-6);
  const M = new Client();
  let r = await M.json('/api/auth/login', 'POST', { username: 'manager', password: MANAGER_PASSWORD });
  check(r.status === 200 && r.data && r.data.ok, 'manager login', r.data);
  if (!(r.data && r.data.ok)) throw new Error('login failed');

  const domeMach = await M.json('/api/manager/machine-areas', 'POST', {
    name: `ZZBHM Dome ${stamp}`,
    workflow: 'dome',
  });
  check(domeMach.data && domeMach.data.machine, 'create dome machine', domeMach.data);
  const domeSlug = domeMach.data.machine.kiosk_slug || domeMach.data.machine.slug;

  const asmMach = await M.json('/api/manager/machine-areas', 'POST', {
    name: `ZZBHM Asm ${stamp}`,
    workflow: 'assembly_testing',
  });
  check(asmMach.data && asmMach.data.machine, 'create assembly machine', asmMach.data);
  const asmSlug = asmMach.data.machine.kiosk_slug || asmMach.data.machine.slug;
  const asmMachineId = Number(asmMach.data.machine.id);

  const team = await M.json('/api/manager/teams', 'POST', {
    name: `ZZBHM Team ${stamp}`,
    barcode: `TEAM_ZZBHM${stamp}`,
    department: 'Assembly',
  });
  check(team.data && team.data.team, 'create assembly team', team.data);
  const teamId = Number(team.data.team.id);

  const emp = await M.json('/api/employees', 'POST', {
    code: `ZZBHM${stamp}`,
    name: `ZZBHM Emp ${stamp}`,
    hourly_rate: 20,
    badge_role: 'Operator',
    shops: ['Assembly'],
  });
  check(emp.data && emp.data.employee, 'create employee', emp.data);
  const empId = Number(emp.data.employee.id);
  await M.json(`/api/manager/teams/${teamId}/members`, 'POST', { employee_id: empId });

  const domeEmp = await M.json('/api/employees', 'POST', {
    code: `ZZBHMD${stamp}`,
    name: `ZZBHM Dome Emp ${stamp}`,
    hourly_rate: 20,
    badge_role: 'Operator',
    shops: ['Dome'],
  });
  check(domeEmp.data && domeEmp.data.employee, 'create dome employee', domeEmp.data);
  const domeEmpId = Number(domeEmp.data.employee.id);

  const DK = new Client();
  await DK.req(`/kiosk/machine/${domeSlug}`);
  const dact = (body) => DK.json('/api/kiosk/dome/action', 'POST', body);

  const created = [];
  for (let i = 1; i <= 6; i += 1) {
    const made = await finishBulkhead(dact, `ZZBHM-BH${i}-${stamp}`, domeEmpId);
    check(made.ok, `create/finish bulkhead ${i}`, made.r && made.r.data);
    created.push(made.id);
  }

  async function makeTank(suffix, opts = {}) {
    const tank = await M.json('/api/tanks', 'POST', { tank_number: `ZZBHM-${suffix}${stamp}`, diameter_ft: 8 });
    const tankId = tank.data && tank.data.tank && tank.data.tank.id;
    check(tankId, `create tank ${suffix}`, tank.data);
    await pool.query(
      `UPDATE tanks SET status = 'assembly_in_progress', assembly_team_id = $2, assembly_machine_id = $3,
              assembly_started_at = COALESCE(assembly_started_at, NOW())
       WHERE id = $1`,
      [tankId, teamId, asmMachineId]
    );
    if (!opts.skipTeamAssign) {
      await pool.query(
        `INSERT INTO assembly_tank_teams (tank_id, team_id, machine_id, status, confirmed_at, created_at, updated_at)
         SELECT $1, $2, $3, 'active', NOW(), NOW(), NOW()
         WHERE NOT EXISTS (
           SELECT 1 FROM assembly_tank_teams WHERE tank_id = $1 AND team_id = $2 AND status = 'active'
         )`,
        [tankId, teamId, asmMachineId]
      );
    }
    return Number(tankId);
  }

  const tankA = await makeTank('A');
  const tankB = await makeTank('B');
  const tankC = await makeTank('C');
  const tankD = await makeTank('D');
  const tankFCreated = await M.json('/api/tanks', 'POST', { tank_number: `ZZBHM-F${stamp}`, diameter_ft: 8 });
  const tankF = Number(tankFCreated.data && tankFCreated.data.tank && tankFCreated.data.tank.id);
  check(tankF, 'create tank F', tankFCreated.data);
  await pool.query(
    `UPDATE tanks SET status = 'ready_for_assembly', fab_completed_at = COALESCE(fab_completed_at, NOW()) WHERE id = $1`,
    [tankF]
  );
  const tankH = await makeTank('H');
  const tankI = await makeTank('I');

  const AK = new Client();
  await AK.req(`/kiosk/machine/${asmSlug}`);
  const aact = (body) => AK.json('/api/kiosk/assembly/action', 'POST', body);
  r = await aact({ action: 'scan', barcode: team.data.team.barcode });
  check(r.status === 200 && r.data && (r.data.ok || r.data.action), 'assembly team scan', r.data);

  // Scenario A — tank without bulkheads
  const liveA = await liveAssignments(tankA);
  check(liveA.length === 0, 'A. tank starts with zero bulkheads', liveA);
  const cfgA = await AK.req('/api/kiosk/assembly/config');
  check(cfgA.status === 200 && cfgA.data && cfgA.data.ok, 'A. assembly config loads for tank without bulkheads');

  // Scenario F setup — start assembly labor before adding bulkheads
  r = await aact({ action: 'confirm_tank_employees', tank_id: tankF, employee_ids: [empId] });
  check(r.data && r.data.ok, 'F. confirm tank employees', r.data);
  r = await aact({ action: 'start', tank_id: tankF, stage: 'ASSEMBLY', use_tank_workers: true });
  check(r.data && (r.data.ok || r.data.action), 'F. assembly start', r.data);
  const beforeF = await pool.query(
    `SELECT t.assembly_started_at, t.status,
            s.id AS session_id, s.started_at AS session_started_at, s.status AS session_status
     FROM tanks t
     LEFT JOIN stage_labor_sessions s ON s.tank_id = t.id AND s.status = 'active'
     WHERE t.id = $1
     ORDER BY s.id DESC LIMIT 1`,
    [tankF]
  );
  const laborBefore = await pool.query(
    `SELECT id, employee_id, joined_at, left_at, session_id
     FROM stage_labor_participants
     WHERE session_id = $1
     ORDER BY id`,
    [beforeF.rows[0] && beforeF.rows[0].session_id]
  );

  // Scenario B — one bulkhead
  r = await aact({ action: 'install_bulkhead', tank_id: tankB, bulkhead_id: created[0] });
  check(r.data && r.data.ok, 'B. install one bulkhead', r.data);
  check((await liveAssignments(tankB)).length === 1, 'B. one live association remains');

  // Scenario C — two bulkheads
  r = await aact({ action: 'install_bulkhead', tank_id: tankC, bulkhead_id: created[1] });
  check(r.data && r.data.ok, 'C. install first bulkhead', r.data);
  r = await aact({ action: 'install_bulkhead', tank_id: tankC, bulkhead_id: created[2] });
  check(r.data && r.data.ok, 'C. install second bulkhead independently', r.data);
  const liveC = await liveAssignments(tankC);
  check(liveC.length === 2, 'C. both bulkheads remain associated', liveC);

  const cfgC = await AK.req('/api/kiosk/assembly/config');
  let foundC = null;
  for (const t of (cfgC.data && cfgC.data.active_teams) || []) {
    for (const tk of t.tanks || []) if (Number(tk.id) === tankC) foundC = tk;
  }
  if (!foundC && cfgC.data && Array.isArray(cfgC.data.assembly_tank_cards)) {
    foundC = cfgC.data.assembly_tank_cards.find((tk) => Number(tk.id) === tankC) || null;
  }
  check(
    foundC &&
      foundC.bulkhead_summary &&
      Array.isArray(foundC.bulkhead_summary.installed) &&
      foundC.bulkhead_summary.installed.length === 2,
    'C. refreshed tank card lists both bulkheads',
    foundC && foundC.bulkhead_summary
  );

  // Scenario D — three bulkheads
  r = await aact({ action: 'install_bulkhead', tank_id: tankD, bulkhead_id: created[3] });
  check(r.data && r.data.ok, 'D. install bulkhead 1', r.data);
  r = await aact({ action: 'install_bulkhead', tank_id: tankD, bulkhead_id: created[4] });
  check(r.data && r.data.ok, 'D. install bulkhead 2', r.data);
  r = await aact({ action: 'install_bulkhead', tank_id: tankD, bulkhead_id: created[5] });
  check(r.data && r.data.ok, 'D. install bulkhead 3', r.data);
  check((await liveAssignments(tankD)).length === 3, 'D. three associations persist');

  // Scenario E — duplicate
  r = await aact({ action: 'install_bulkhead', tank_id: tankC, bulkhead_id: created[1] });
  check(
    r.status === 409 &&
      r.data &&
      (r.data.error === 'bulkhead_already_on_tank' || r.data.error === 'bulkhead_unavailable'),
    'E. duplicate assignment rejected with a clear error',
    r.data
  );
  check((await liveAssignments(tankC)).length === 2, 'E. failed duplicate did not remove existing associations');

  const tankOther = await makeTank('X');
  r = await aact({ action: 'install_bulkhead', tank_id: tankOther, bulkhead_id: created[1] });
  check(
    r.status === 409 && r.data && (r.data.error === 'bulkhead_unavailable' || r.data.error === 'bulkhead_already_installed'),
    'E. same physical bulkhead cannot be assigned to a second tank',
    r.data
  );

  // Scenario F — labor timestamps unchanged
  const extra1 = await finishBulkhead(dact, `ZZBHM-BHF1-${stamp}`, domeEmpId);
  const extra2 = await finishBulkhead(dact, `ZZBHM-BHF2-${stamp}`, domeEmpId);
  check(extra1.ok && extra2.ok, 'F. extra bulkheads for labor tank');
  r = await aact({ action: 'install_bulkhead', tank_id: tankF, bulkhead_id: extra1.id });
  check(r.data && r.data.ok, 'F. add first bulkhead during active assembly', r.data);
  r = await aact({ action: 'install_bulkhead', tank_id: tankF, bulkhead_id: extra2.id });
  check(r.data && r.data.ok, 'F. add second bulkhead during active assembly', r.data);
  const afterF = await pool.query(
    `SELECT t.assembly_started_at, t.status,
            s.id AS session_id, s.started_at AS session_started_at, s.status AS session_status
     FROM tanks t
     LEFT JOIN stage_labor_sessions s ON s.tank_id = t.id AND s.status = 'active'
     WHERE t.id = $1
     ORDER BY s.id DESC LIMIT 1`,
    [tankF]
  );
  check(
    String(beforeF.rows[0].assembly_started_at) === String(afterF.rows[0].assembly_started_at),
    'F. assembly started_at unchanged',
    { before: beforeF.rows[0], after: afterF.rows[0] }
  );
  check(
    String(beforeF.rows[0].session_id) === String(afterF.rows[0].session_id) &&
      String(beforeF.rows[0].session_started_at) === String(afterF.rows[0].session_started_at) &&
      afterF.rows[0].session_status === 'active',
    'F. active assembly session was not restarted',
    { before: beforeF.rows[0], after: afterF.rows[0] }
  );
  const laborAfter = await pool.query(
    `SELECT id, employee_id, joined_at, left_at, session_id
     FROM stage_labor_participants
     WHERE session_id = $1
     ORDER BY id`,
    [afterF.rows[0] && afterF.rows[0].session_id]
  );
  check(
    JSON.stringify(laborBefore.rows) === JSON.stringify(laborAfter.rows),
    'F. employee labor participant timestamps unchanged',
    { before: laborBefore.rows, after: laborAfter.rows }
  );
  check(afterF.rows[0].status === 'assembly_in_progress', 'F. tank not auto-completed by bulkhead assignment');

  // Scenario H — concurrent different bulkheads
  const h1 = await finishBulkhead(dact, `ZZBHM-BHH1-${stamp}`, domeEmpId);
  const h2 = await finishBulkhead(dact, `ZZBHM-BHH2-${stamp}`, domeEmpId);
  check(h1.ok && h2.ok, 'H. concurrent fixture bulkheads created');
  const AK2 = new Client();
  await AK2.req(`/kiosk/machine/${asmSlug}`);
  await AK2.json('/api/kiosk/assembly/action', 'POST', { action: 'scan', barcode: team.data.team.barcode });
  const [c1, c2] = await Promise.all([
    aact({ action: 'install_bulkhead', tank_id: tankH, bulkhead_id: h1.id }),
    AK2.json('/api/kiosk/assembly/action', 'POST', {
      action: 'install_bulkhead',
      tank_id: tankH,
      bulkhead_id: h2.id,
    }),
  ]);
  check(c1.data && c1.data.ok && c2.data && c2.data.ok, 'H. concurrent installs of different bulkheads both succeed', {
    c1: c1.data,
    c2: c2.data,
  });
  check((await liveAssignments(tankH)).length === 2, 'H. concurrent assignments were not lost');

  const same = await finishBulkhead(dact, `ZZBHM-BHSAME-${stamp}`, domeEmpId);
  const [d1, d2] = await Promise.all([
    aact({ action: 'install_bulkhead', tank_id: tankA, bulkhead_id: same.id }),
    AK2.json('/api/kiosk/assembly/action', 'POST', {
      action: 'install_bulkhead',
      tank_id: tankA,
      bulkhead_id: same.id,
    }),
  ]);
  const successDup = [d1, d2].filter((x) => x.data && x.data.ok).length;
  check(successDup === 1, 'H. concurrent duplicate assignment of the same bulkhead succeeds once', {
    d1: d1.data,
    d2: d2.data,
  });
  check((await liveAssignments(tankA)).length === 1, 'H. duplicate race left one live association');

  // Scenario I — mixed statuses for manager/export
  const i1 = await finishBulkhead(dact, `ZZBHM-BHI1-${stamp}`, domeEmpId);
  const i2 = await finishBulkhead(dact, `ZZBHM-BHI2-${stamp}`, domeEmpId);
  check(i1.ok && i2.ok, 'I. mixed-status fixture bulkheads created');
  r = await aact({ action: 'install_bulkhead', tank_id: tankI, bulkhead_id: i1.id });
  check(r.data && r.data.ok, 'I. install first mixed-status bulkhead', r.data);
  r = await aact({ action: 'install_bulkhead', tank_id: tankI, bulkhead_id: i2.id });
  check(r.data && r.data.ok, 'I. install second mixed-status bulkhead', r.data);
  await pool.query(
    `UPDATE bulkhead_assignments SET status='assigned', updated_at=NOW()
     WHERE tank_id=$1 AND bulkhead_id=$2 AND status='installed'`,
    [tankI, i2.id]
  );
  const reportI = await M.req(`/api/tanks/${tankI}/report`);
  const installsI = reportI.data && reportI.data.bulkhead_state && reportI.data.bulkhead_state.installs;
  check(
    Array.isArray(installsI) &&
      installsI.length === 2 &&
      installsI.some((x) => x.status === 'installed') &&
      installsI.some((x) => x.status === 'assigned'),
    'I. manager tank report lists both bulkheads and statuses',
    installsI
  );

  const listed = await M.req('/api/tanks?limit=500');
  const listedI = ((listed.data && listed.data.tanks) || []).find((t) => Number(t.id) === tankI);
  check(
    listedI && listedI.bulkhead_summary && listedI.bulkhead_summary.installed.length === 2,
    'I. manager tank list shows both bulkheads',
    listedI && listedI.bulkhead_summary
  );

  const start = ymd(new Date(Date.now() - 86400000));
  const end = ymd(new Date(Date.now() + 86400000));
  const plan = await M.req(`/api/manager/production-planning-export?start=${start}&end=${end}`);
  const planRows = (plan.data && plan.data.rows) || [];
  const rowI = planRows.find((row) => row.tank_number === `ZZBHM-I${stamp}`);
  check(rowI && rowI.bulkhead_status === 'STARTED', 'I. export Bulkhead Status is STARTED when one bulkhead is still assigned', rowI);
  check(rowI && !rowI.bulkhead_finished_at, 'I. export does not report a final bulkhead timestamp while one remains assigned', rowI);

  const rowD = planRows.find((row) => row.tank_number === `ZZBHM-D${stamp}`);
  check(rowD && rowD.bulkhead_status === 'FINISHED', 'I. export Bulkhead Status is FINISHED only when all live bulkheads are installed', rowD);
  check(Boolean(rowD && rowD.bulkhead_finished_at), 'I. export finished-at uses recorded install timestamps', rowD);

  const rowB = planRows.find((row) => row.tank_number === `ZZBHM-B${stamp}`);
  check(rowB && rowB.bulkhead_status === 'FINISHED', 'B. single-bulkhead export semantics preserved', rowB);

  const laborCBefore = rowI; // placeholder to keep flow readable
  void laborCBefore;
  const combined = await M.req(`/api/manager/production-planning-export/combined.csv?start=${start}&end=${end}`);
  check(combined.status === 200, 'J. combined CSV download', { status: combined.status });
  const lines = String(combined.text || '')
    .split(/\r?\n/)
    .filter((ln) => ln.length);
  const header = lines[0] ? lines[0].split(',') : [];
  check(header.length === 115, 'J. Combined CSV header has 115 columns', { n: header.length });
  const tankNumbers = lines.slice(1).map((ln) => String(ln.split(',')[0] || '').replace(/^"|"$/g, ''));
  const countD = tankNumbers.filter((n) => n === `ZZBHM-D${stamp}`).length;
  check(countD === 1, 'J. Combined CSV has one row for the three-bulkhead tank', { countD });

  const piece = await M.req(`/api/manager/production-planning-piece-export.csv?start=${start}&end=${end}`);
  check(piece.status === 200, 'J. piece CSV still downloads');
  const pause = await M.req(`/api/manager/production-planning-pause-export.csv?start=${start}&end=${end}`);
  check(pause.status === 200, 'J. pause CSV still downloads');

  // Labor totals unchanged by assignment: compare planning labor before extra bulkhead on tank B
  const laborSnap = await M.req(`/api/manager/production-planning-export?start=${start}&end=${end}`);
  const beforeLaborB = ((laborSnap.data && laborSnap.data.rows) || []).find((row) => row.tank_number === `ZZBHM-B${stamp}`);
  const extraB = await finishBulkhead(dact, `ZZBHM-BHBX-${stamp}`, domeEmpId);
  r = await aact({ action: 'install_bulkhead', tank_id: tankB, bulkhead_id: extraB.id });
  check(r.data && r.data.ok, 'J. add second bulkhead to previously single-bulkhead tank', r.data);
  const laborSnap2 = await M.req(`/api/manager/production-planning-export?start=${start}&end=${end}`);
  const afterLaborB = ((laborSnap2.data && laborSnap2.data.rows) || []).find((row) => row.tank_number === `ZZBHM-B${stamp}`);
  check(
    beforeLaborB &&
      afterLaborB &&
      beforeLaborB.assembly_labor_hours === afterLaborB.assembly_labor_hours &&
      beforeLaborB.total_labor_hours === afterLaborB.total_labor_hours,
    'J. adding another bulkhead does not change assembly or total labor hours',
    { before: beforeLaborB, after: afterLaborB }
  );

  const historicalAfter = await pool.query(
    `SELECT id, bulkhead_id, tank_id, status, assigned_at, installed_at, cancelled_at, created_at, updated_at
     FROM bulkhead_assignments
     WHERE COALESCE(tank_number, '') NOT LIKE 'ZZBHM%'
       AND COALESCE(tank_number, '') NOT LIKE 'ZZP3BI%'
       AND COALESCE(tank_number, '') NOT LIKE 'ZZABD%'
     ORDER BY id`
  );
  check(
    JSON.stringify(historical.rows) === JSON.stringify(historicalAfter.rows),
    'G. historical bulkhead associations, statuses, and timestamps unchanged'
  );

  const exportMod = createProductionPlanningExport(pool, {});
  check(exportMod.CSV_COLUMNS.length === 40, 'J. tank planning CSV still has 40 columns');

  // Soft cleanup of ZZ fixtures only
  const ids = (
    await pool.query(`SELECT id FROM bulkheads WHERE bulkhead_number LIKE $1`, [`ZZBHM-%${stamp}`])
  ).rows.map((x) => Number(x.id));
  if (ids.length) {
    await pool.query(
      `UPDATE bulkhead_assignments SET status='cancelled', cancel_reason='bulkhead multi-assign regression cleanup', cancelled_at=NOW()
       WHERE bulkhead_id = ANY($1::bigint[]) AND status IN ('assigned','installed')`,
      [ids]
    );
    await pool.query(
      `UPDATE bulkheads SET deleted_at=NOW(), deleted_by='test', inventory_status='available',
              installed_tank_id=NULL, installed_tank_number=NULL WHERE id = ANY($1::bigint[])`,
      [ids]
    );
  }

  console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`} (stamp ${stamp})`);
  await closePool();
  process.exit(failures ? 1 : 0);
}

main().catch(async (err) => {
  console.error(err);
  await closePool().catch(() => {});
  process.exit(1);
});
