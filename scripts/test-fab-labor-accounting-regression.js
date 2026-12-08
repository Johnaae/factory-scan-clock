'use strict';

/**
 * Comprehensive FAB Labor & Tank Duration Accounting Regression Suite (local only).
 *
 * Covers all 12 audit scenarios and all 17 regression areas:
 *  1. Cross-tank overlapping employee labor & deduplicated GRAND TOTAL + cost
 *  2. Cross-piece overlapping employee labor (concurrency preserved, labor deduplicated)
 *  3. Multiple employees across different Simplified cards (zero FAB-INTERNAL contamination)
 *  4. Employee leave/rejoin gaps preserved (Phase-Based & Simplified; no min/max collapse)
 *  5. Historical hourly rate snapshots preserved after live employee rate changes
 *  6. Multiple pause/resume cycles (started_at preserved; Break/Lunch/Downtime isolated)
 *  7. Lunch and End Shift exclusions + independent card controls
 *  8. Downtime on one card while employee works concurrently on another card + legacy guard
 *  9. Dome Install employee attribution (card-scoped, never all FAB-INTERNAL)
 * 10. Corrections employee attribution (card-scoped, null-safe team_member_id)
 * 11. Piece Complete / Tank Complete / Force Tank Complete worker cleanup (card-scoped)
 * 12. Mixed Phase-Based + Simplified same-piece overlap deduplication
 * 13. Date-range midnight boundaries & out-of-range exclusion
 * 14. Labor hour corrections (card-scoped UI listing, audit history, proportional clipping)
 * 15. JSON / CSV / Excel / PDF reconciliation (tank.duration_ms vs total_running_ms vs labor cost)
 * 16. Unified Employee Labor (production intervals/cost vs preserved scan_logs payroll)
 *
 * Usage: node scripts/test-fab-labor-accounting-regression.js
 * Refuses Neon. Cleans up synthetic test rows when complete.
 */

require('./load-env');
const zlib = require('zlib');
const ExcelJS = require('exceljs');
const { isNeonUrl } = require('./db-config');
const { pool, closePool } = require('./db');
const { createUnifiedEmployeeLabor } = require('./unified-employee-labor');
const { createTeamMembershipAndLabor } = require('./team-membership-labor');
const { createLaborHourCorrection, SOURCE_KINDS } = require('./labor-hour-correction');
const canon = require('./canonical-fab-labor');

const BASE = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const PW = process.env.DEFAULT_MANAGER_PASSWORD || 'manager123';

let passed = 0;
let failed = 0;
function check(cond, name, extra) {
  if (cond) {
    passed += 1;
    console.log(`PASS  ${name}`);
  } else {
    failed += 1;
    console.error(
      `FAIL  ${name}${extra !== undefined ? ` -> ${JSON.stringify(extra).slice(0, 600)}` : ''}`
    );
  }
}

function approx(a, b, tol = 0.02) {
  return Math.abs(Number(a) - Number(b)) <= tol;
}

function parseCsvRows(text) {
  const t = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < t.length; i += 1) {
    const c = t[i];
    if (q) {
      if (c === '"' && t[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (c === '"') {
        q = false;
      } else {
        cur += c;
      }
    } else if (c === '"') {
      q = true;
    } else if (c === ',') {
      row.push(cur);
      cur = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i += 1;
      row.push(cur);
      cur = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else {
      cur += c;
    }
  }
  if (cur !== '' || row.length) {
    row.push(cur);
    rows.push(row);
  }
  return rows;
}

function pdfText(buf) {
  const s = buf.toString('latin1');
  const out = [];
  const re = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m;
  while ((m = re.exec(s))) {
    let content;
    try {
      content = zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1');
    } catch (_e) {
      continue;
    }
    const lineRe = /\[((?:<[0-9a-fA-F]*>|[-\d.\s])*)\]\s*TJ|<([0-9a-fA-F]+)>\s*Tj/g;
    let l;
    while ((l = lineRe.exec(content))) {
      const hexes = l[1] != null ? [...l[1].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => x[1]) : [l[2]];
      out.push(
        hexes
          .map((h) => (h.match(/../g) || []).map((b) => String.fromCharCode(parseInt(b, 16))).join(''))
          .join('')
      );
    }
  }
  return out.join('\n');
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
    } catch (_e) {
      /* non-json */
    }
    return { status: res.status, data, text, headers: res.headers };
  }
  async bin(p) {
    const headers = {};
    if (this.cookie) headers.Cookie = this.cookie;
    const res = await fetch(BASE + p, { headers });
    const ab = await res.arrayBuffer();
    return { status: res.status, buf: Buffer.from(ab), headers: res.headers };
  }
  json(p, method, body) {
    return this.req(p, { method, body: JSON.stringify(body || {}) });
  }
}

function date2024(day) {
  const pad = (n) => String(n).padStart(2, '0');
  return `2024-06-${pad(day)}`;
}

function iso2024(day, hour, min = 0) {
  const d = new Date(2024, 5, day, hour, min, 0, 0);
  return d.toISOString();
}

async function main() {
  if (isNeonUrl(process.env.DATABASE_URL)) {
    throw new Error('Refusing Neon DATABASE_URL. Local test only.');
  }
  const stamp = String(Date.now()).slice(-6);
  const created = {
    tanks: [],
    machines: [],
    teams: [],
    employees: [],
    sessions: [],
    domes: [],
    installations: [],
  };

  const M = new Client();
  const K = new Client();

  try {
    const lr = await M.json('/api/auth/login', 'POST', { username: 'manager', password: PW });
    check(lr.status === 200 && lr.data && lr.data.ok, 'setup: manager login');
    if (!lr.data || !lr.data.ok) throw new Error('Manager login failed');

    // Create isolated machines: S (Simplified) and L (Phase-Based)
    const mSimpRes = await M.json('/api/manager/machine-areas', 'POST', {
      name: `ZZACCT Simp ${stamp}`,
      workflow: 'winding',
    });
    const mSimp = mSimpRes.data.machine;
    created.machines.push(mSimp.id);
    await pool.query(`UPDATE machines SET fab_simplified = 1 WHERE id = $1`, [mSimp.id]);

    const mSimp2Res = await M.json('/api/manager/machine-areas', 'POST', {
      name: `ZZACCT Simp2 ${stamp}`,
      workflow: 'winding',
    });
    const mSimp2 = mSimp2Res.data.machine;
    created.machines.push(mSimp2.id);
    await pool.query(`UPDATE machines SET fab_simplified = 1 WHERE id = $1`, [mSimp2.id]);

    const mPhaseRes = await M.json('/api/manager/machine-areas', 'POST', {
      name: `ZZACCT Phase ${stamp}`,
      workflow: 'winding',
    });
    const mPhase = mPhaseRes.data.machine;
    created.machines.push(mPhase.id);
    await pool.query(`UPDATE machines SET fab_simplified = 0 WHERE id = $1`, [mPhase.id]);

    // Ensure FAB-INTERNAL team for S
    const simpTeamRes = await pool.query(
      `INSERT INTO teams (name, barcode, active, department)
       VALUES ($1, $2, 1, 'Fabrication')
       ON CONFLICT (barcode) DO UPDATE SET active = 1
       RETURNING id, name, barcode`,
      [`FAB Internal — ${mSimp.name}`, `FAB-INTERNAL-${String(mSimp.code).toUpperCase()}`]
    );
    const internalTeam = simpTeamRes.rows[0];
    created.teams.push(internalTeam.id);

    // Phase-Based team
    const phaseTeam = (
      await M.json('/api/manager/teams', 'POST', {
        name: `ZZACCT Team ${stamp}`,
        barcode: `TEAM_ZZACCT${stamp}`,
        department: 'Fabrication',
      })
    ).data.team;
    created.teams.push(phaseTeam.id);

    // Create 13 isolated employees with known rates
    const mkEmp = async (tag, rate) => {
      const r = await M.json('/api/employees', 'POST', {
        code: `ZZAC_${tag}_${stamp}`,
        name: `ZZACCT ${tag} ${stamp}`,
        hourly_rate: rate,
        shops: ['Fabrication'],
      });
      const e = r.data.employee;
      e.id = Number(e.id);
      created.employees.push(e.id);
      return e;
    };

    const emp1 = await mkEmp('E1', 40);
    const emp2 = await mkEmp('E2', 30);
    const emp3 = await mkEmp('E3', 50);
    const emp4 = await mkEmp('E4', 25);
    const emp5 = await mkEmp('E5', 60);
    const emp6 = await mkEmp('E6', 40);
    const emp7 = await mkEmp('E7', 35);
    const emp8 = await mkEmp('E8', 45);
    const emp9 = await mkEmp('E9', 42);
    const emp10 = await mkEmp('E10', 38);
    const emp11 = await mkEmp('E11', 35);
    const emp12 = await mkEmp('E12', 50);
    const emp13 = await mkEmp('E13', 25);

    const mkTank = async (tag, pieceCount = 1) => {
      const r = await M.json('/api/tanks', 'POST', {
        tank_number: `ZZACCT-${tag}-${stamp}`,
        diameter_ft: 8,
        piece_count: pieceCount,
      });
      const t = r.data.tank;
      t.id = Number(t.id);
      created.tanks.push(t.id);
      return t;
    };

    const insertSession = async ({
      machineId,
      teamId,
      tankId,
      piece = 1,
      code = 'FAB_PRODUCTION',
      name = 'Fabrication Production',
      startedAt,
      finishedAt,
      stoppedAt = null,
      resumedAt = null,
      status = 'finished',
    }) => {
      const { rows } = await pool.query(
        `INSERT INTO machine_sessions
           (machine_id, team_id, tank_id, piece_number, activity_code, activity_name, status, started_at, finished_at, stopped_at, resumed_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::timestamptz,$9::timestamptz,$10::timestamptz,$11::timestamptz,$8::timestamptz,$8::timestamptz)
         RETURNING id`,
        [machineId, teamId, tankId, piece, code, name, status, startedAt, finishedAt, stoppedAt, resumedAt]
      );
      const id = Number(rows[0].id);
      created.sessions.push(id);
      return id;
    };

    const insertWorker = async ({
      tankId,
      machineId,
      piece = 1,
      emp,
      assignedAt,
      leftAt,
      sessionId,
      rate = null,
      assignedBy = 'fab_start',
    }) => {
      const r = rate != null ? rate : emp.hourly_rate;
      await pool.query(
        `INSERT INTO fab_tank_workers
           (tank_id, machine_id, piece_number, employee_id, status, assigned_at, left_at, session_id, assigned_by, hourly_rate)
         VALUES ($1,$2,$3,$4,$5,$6::timestamptz,$7::timestamptz,$8,$9,$10)`,
        [
          tankId,
          machineId,
          piece,
          emp.id,
          leftAt ? 'left' : 'assigned',
          assignedAt,
          leftAt,
          sessionId,
          assignedBy,
          r,
        ]
      );
      if (sessionId) {
        await pool.query(
          `INSERT INTO session_team_members (session_id, employee_id, employee_code, employee_name, hourly_rate)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (session_id, employee_id) DO NOTHING`,
          [sessionId, emp.id, emp.code, emp.name, r]
        );
      }
    };

    // Use an isolated empty historical window (June 2024) so pre-existing local DB data cannot skew Range totals
    const day10 = date2024(10);
    const iso10 = (h, m = 0) => iso2024(10, h, m);

    // =========================================================================
    // TEST 1 & 2 & 3: Cross-tank overlap (1 emp 08-10 + 08-10 + 09-11; 2 emps 12-14)
    // Zero FAB-INTERNAL cross-tank employee contamination
    // =========================================================================
    const T1 = await mkTank('T1');
    const T2 = await mkTank('T2');
    const T3 = await mkTank('T3');

    // Contaminate shared FAB-INTERNAL membership intentionally (historical bug condition)
    // to verify canonical engine completely ignores shared FAB-INTERNAL memberships!
    await pool.query(
      `INSERT INTO employee_team_memberships (employee_id, team_id, joined_at, left_at, source, reason)
       VALUES ($1,$4,$5::timestamptz,$6::timestamptz,'fab_kiosk','test'),
              ($2,$4,$5::timestamptz,$6::timestamptz,'fab_kiosk','test'),
              ($3,$4,$5::timestamptz,$6::timestamptz,'fab_kiosk','test')`,
      [emp1.id, emp2.id, emp3.id, internalTeam.id, iso10(7, 0), iso10(19, 0)]
    );

    const sT1 = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T1.id,
      startedAt: iso10(8, 0),
      finishedAt: iso10(10, 0),
    });
    await insertWorker({
      tankId: T1.id,
      machineId: mSimp.id,
      emp: emp1,
      assignedAt: iso10(8, 0),
      leftAt: iso10(10, 0),
      sessionId: sT1,
    });

    const sT2 = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T2.id,
      startedAt: iso10(8, 0),
      finishedAt: iso10(10, 0),
    });
    await insertWorker({
      tankId: T2.id,
      machineId: mSimp.id,
      emp: emp1,
      assignedAt: iso10(8, 0),
      leftAt: iso10(10, 0),
      sessionId: sT2,
    });
    await insertWorker({
      tankId: T2.id,
      machineId: mSimp.id,
      emp: emp2,
      assignedAt: iso10(8, 0),
      leftAt: iso10(10, 0),
      sessionId: sT2,
    });

    const sT3 = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T3.id,
      startedAt: iso10(9, 0),
      finishedAt: iso10(11, 0),
    });
    await insertWorker({
      tankId: T3.id,
      machineId: mSimp.id,
      emp: emp1,
      assignedAt: iso10(9, 0),
      leftAt: iso10(11, 0),
      sessionId: sT3,
    });

    const rT1 = await M.req(`/api/tanks/${T1.id}/report`);
    const tpT1 = rT1.data.team_production;
    check(
      tpT1.member_breakdown.length === 1 &&
        Number(tpT1.member_breakdown[0].employee_id) === Number(emp1.id) &&
        approx(tpT1.total_labor_hours, 2) &&
        approx(tpT1.total_estimated_labor_cost, 80),
      'T1: card-scoped only E1 (2.00h, $80.00), zero E2/E3 contamination',
      { emp1Id: emp1.id, member_breakdown: tpT1.member_breakdown, total: tpT1.total_labor_hours, cost: tpT1.total_estimated_labor_cost }
    );

    const rT2 = await M.req(`/api/tanks/${T2.id}/report`);
    const tpT2 = rT2.data.team_production;
    check(
      tpT2.member_breakdown.length === 2 &&
        approx(tpT2.total_labor_hours, 4) &&
        approx(tpT2.total_estimated_labor_cost, 140),
      'T2: card-scoped E1+E2 (4.00h, $140.00), zero E3 contamination',
      tpT2
    );

    // Correct Labor Hours check for T1: must list ONLY E1 (no phantom E2 or E3!)
    const lhcT1 = await M.req(
      `/api/manager/labor-hour-corrections/by-product?area=fab&product_number=${encodeURIComponent(T1.tank_number)}`
    );
    const lhcT1Emps = (lhcT1.data && lhcT1.data.records) || [];
    check(
      lhcT1Emps.length === 1 && Number(lhcT1Emps[0].employee_id) === Number(emp1.id),
      'T1 Correct Labor Hours: lists ONLY E1 (no phantom employees from other cards)',
      lhcT1Emps
    );

    // Range report on day10:
    // T1 attributed=2h ($80), T2 attributed=4h ($140), T3 attributed=2h ($80) => sum=8h ($300)
    // Unique: E1 = [08-10] U [08-10] U [09-11] = 3h ($120), E2 = 2h ($60) => GRAND TOTAL = 5h ($180)!
    const rr10 = await M.req(`/api/manager/tank-labor-report?start=${day10}&end=${day10}`);
    const rr10b = rr10.data;
    const rowT1 = rr10b.tanks.find((x) => Number(x.tank_id) === T1.id);
    const rowT2 = rr10b.tanks.find((x) => Number(x.tank_id) === T2.id);
    const rowT3 = rr10b.tanks.find((x) => Number(x.tank_id) === T3.id);
    check(
      rowT1 &&
        rowT2 &&
        rowT3 &&
        approx(rowT1.fab_labor_hours, 2) &&
        approx(rowT2.fab_labor_hours, 4) &&
        approx(rowT3.fab_labor_hours, 2) &&
        approx(rr10b.totals.tank_attributed_total_labor_hours, 8) &&
        approx(rr10b.totals.tank_attributed_total_labor_cost, 300) &&
        approx(rr10b.totals.unique_labor_hours, 5) &&
        approx(rr10b.totals.unique_labor_cost, 180) &&
        rr10b.totals.cross_tank_overlap_removed_ms === 3 * 3600000,
      'Range day10: tank-attributed=8h/$300 vs deduplicated GRAND TOTAL=5h/$180 (overlap 3h removed)',
      rr10b.totals
    );

    // CSV & PDF reconciliation for Range Report day10
    const rrCsv = await M.req(`/api/summary/tank-labor.csv?start=${day10}&end=${day10}`);
    const rrPdf = await M.bin(`/api/summary/tank-labor.pdf?start=${day10}&end=${day10}`);
    const rrPdfTxt = pdfText(rrPdf.buf);
    check(
      rrCsv.text.includes('TANK-ATTRIBUTED SUM') &&
        rrCsv.text.includes('8h 0m') &&
        rrCsv.text.includes('$300.00') &&
        rrCsv.text.includes('GRAND TOTAL') &&
        rrCsv.text.includes('5h 0m') &&
        rrCsv.text.includes('$180.00') &&
        rrPdfTxt.includes('5h 0m') &&
        rrPdfTxt.includes('$180.00'),
      'Range CSV & PDF reconcile TANK-ATTRIBUTED SUM (8h/$300) and GRAND TOTAL (5h/$180)',
      { csvTail: rrCsv.text.slice(-260) }
    );

    // =========================================================================
    // TEST 2: Two employees on two tanks simultaneously (day11 -> 4h unique, not 8h)
    // =========================================================================
    const day11 = date2024(11);
    const iso11 = (h, m = 0) => iso2024(11, h, m);

    const T4 = await mkTank('T4');
    const T5 = await mkTank('T5');
    const sT4 = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T4.id,
      startedAt: iso11(12, 0),
      finishedAt: iso11(14, 0),
    });
    await insertWorker({ tankId: T4.id, machineId: mSimp.id, emp: emp1, assignedAt: iso11(12, 0), leftAt: iso11(14, 0), sessionId: sT4 });
    await insertWorker({ tankId: T4.id, machineId: mSimp.id, emp: emp2, assignedAt: iso11(12, 0), leftAt: iso11(14, 0), sessionId: sT4 });

    const sT5 = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T5.id,
      startedAt: iso11(12, 0),
      finishedAt: iso11(14, 0),
    });
    await insertWorker({ tankId: T5.id, machineId: mSimp.id, emp: emp1, assignedAt: iso11(12, 0), leftAt: iso11(14, 0), sessionId: sT5 });
    await insertWorker({ tankId: T5.id, machineId: mSimp.id, emp: emp2, assignedAt: iso11(12, 0), leftAt: iso11(14, 0), sessionId: sT5 });

    const rr11 = (await M.req(`/api/manager/tank-labor-report?start=${day11}&end=${day11}`)).data;
    check(
      approx(rr11.totals.tank_attributed_total_labor_hours, 8) &&
        approx(rr11.totals.unique_labor_hours, 4) &&
        approx(rr11.totals.unique_labor_cost, 140),
      'Range day11: 2 emps x 2 simultaneous tanks => tank-attr 8h, unique 4h ($140)',
      rr11.totals
    );

    // =========================================================================
    // TEST 3 & 15: Cross-piece overlap + Tank Duration vs Running vs Labor Cost + Exports
    // =========================================================================
    const day12 = date2024(12);
    const iso12 = (h, m = 0) => iso2024(12, h, m);

    const T6 = await mkTank('T6', 2);
    // Tank lifecycle: 07:00 -> 19:00 = 12h 0m (completely distinct from 4h running time!)
    await pool.query(
      `UPDATE tanks SET first_scanned_at = $1::timestamptz, completed_at = $2::timestamptz, status = 'archived' WHERE id = $3`,
      [iso12(7, 0), iso12(19, 0), T6.id]
    );
    const sT6P1 = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T6.id,
      piece: 1,
      startedAt: iso12(14, 0),
      finishedAt: iso12(16, 0),
    });
    await insertWorker({ tankId: T6.id, machineId: mSimp.id, piece: 1, emp: emp3, assignedAt: iso12(14, 0), leftAt: iso12(16, 0), sessionId: sT6P1 });

    const sT6P2 = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T6.id,
      piece: 2,
      startedAt: iso12(14, 0),
      finishedAt: iso12(16, 0),
    });
    await insertWorker({ tankId: T6.id, machineId: mSimp.id, piece: 2, emp: emp3, assignedAt: iso12(14, 0), leftAt: iso12(16, 0), sessionId: sT6P2 });
    await insertWorker({ tankId: T6.id, machineId: mSimp.id, piece: 2, emp: emp4, assignedAt: iso12(14, 0), leftAt: iso12(16, 0), sessionId: sT6P2 });

    const rT6 = await M.req(`/api/tanks/${T6.id}/report`);
    const tpT6 = rT6.data.team_production;
    const t6Emp3 = tpT6.member_breakdown.find((x) => Number(x.employee_id) === emp3.id);
    const t6Emp4 = tpT6.member_breakdown.find((x) => Number(x.employee_id) === emp4.id);
    check(
      rT6.data.tank.duration_ms === 12 * 3600000 &&
        approx(tpT6.total_running_hours, 4) &&
        approx(tpT6.total_labor_hours, 4) &&
        t6Emp3 &&
        approx(t6Emp3.total_hours, 2) &&
        approx(t6Emp3.estimated_cost, 100) &&
        t6Emp4 &&
        approx(t6Emp4.total_hours, 2) &&
        approx(t6Emp4.estimated_cost, 50) &&
        approx(tpT6.total_estimated_labor_cost, 150) &&
        approx(tpT6.raw_session_estimated_labor_cost, 250),
      'T6: lifecycle=12h, running=4h (multi-piece preserved), unique labor=4h/$150 (raw $250 separate)',
      { dur: rT6.data.tank.duration_display, tpT6: { run: tpT6.total_running_hours, lab: tpT6.total_labor_hours, cost: tpT6.total_estimated_labor_cost, rawCost: tpT6.raw_session_estimated_labor_cost } }
    );

    // Check Tank Report CSV, XLSX, PDF reconciliation on T6!
    const t6Csv = await M.req(`/api/tanks/${T6.id}/report.csv`);
    const t6Xlsx = await M.bin(`/api/tanks/${T6.id}/report.xlsx`);
    const t6Pdf = await M.bin(`/api/tanks/${T6.id}/report.pdf`);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(t6Xlsx.buf);
    const ovSheet = wb.getWorksheet('Overview');
    const fabSheet = wb.getWorksheet('FAB SHOP');
    const labSheet = wb.getWorksheet('FAB Labor');
    const ovMap = new Map();
    ovSheet.eachRow((row, idx) => {
      if (idx > 1) ovMap.set(row.getCell(1).value, row.getCell(2).value);
    });
    const fabMap = new Map();
    fabSheet.eachRow((row, idx) => {
      if (idx > 1) fabMap.set(row.getCell(1).value, row.getCell(2).value);
    });
    const labTotalCell = labSheet.getRow(labSheet.rowCount).getCell(10).value;
    const t6PdfTxt = pdfText(t6Pdf.buf);
    const csvRows = parseCsvRows(t6Csv.text);
    const csvHead = csvRows[0] || [];
    const durColIdx = csvHead.indexOf('Lifecycle Duration');

    check(
      ovMap.get('Duration (tank lifecycle — not running time or labor)') === '12h 0m' &&
        ovMap.get('Total Running Time (deduplicated)') === '4h 0m' &&
        ovMap.get('Total Labor Time') === '4h 0m' &&
        Number(fabMap.get('FAB Labor Cost (deduplicated)')) === 150 &&
        Number(fabMap.get('Raw Session Labor Cost (un-deduplicated reference)')) === 250 &&
        Number(labTotalCell) === 150 &&
        durColIdx >= 0 &&
        csvRows[1][durColIdx] === '12h 0m' &&
        t6PdfTxt.includes(rT6.data.tank.duration_display || '12h') &&
        !t6PdfTxt.includes('Duration\n4h') &&
        t6PdfTxt.includes('$150.00'),
      'T6 JSON/CSV/XLSX/PDF reconcile: lifecycle 12h, running 4h 0m, labor 4h 0m, cost $150 (raw $250)',
      {
        xlsxDur: ovMap.get('Duration (tank lifecycle — not running time or labor)'),
        xlsxRun: ovMap.get('Total Running Time (deduplicated)'),
        xlsxLab: ovMap.get('Total Labor Time'),
        xlsxCost: fabMap.get('FAB Labor Cost (deduplicated)'),
        xlsxRawCost: fabMap.get('Raw Session Labor Cost (un-deduplicated reference)'),
        labTotalCell,
        csvDur: durColIdx >= 0 ? csvRows[1][durColIdx] : null,
        pdfDurDisplay: rT6.data.tank.duration_display,
        pdfHas150: t6PdfTxt.includes('$150.00'),
      }
    );

    // =========================================================================
    // TEST 4 & 5: Phase-Based Leave/Rejoin with Gap + Historical Rate Snapshot
    // =========================================================================
    const day13 = date2024(13);
    const iso13 = (h, m = 0) => iso2024(13, h, m);

    const T7 = await mkTank('T7');
    const sT7 = await insertSession({
      machineId: mPhase.id,
      teamId: phaseTeam.id,
      tankId: T7.id,
      code: 'WIND',
      name: 'Wind',
      startedAt: iso13(8, 0),
      finishedAt: iso13(12, 0),
    });
    // E5 works 08:00-09:00, leaves, rejoins 11:00-12:00 (2h gap MUST NOT be counted!)
    await pool.query(
      `INSERT INTO employee_team_memberships (employee_id, team_id, joined_at, left_at, source)
       VALUES ($1,$2,$3::timestamptz,$4::timestamptz,'scan'),
              ($1,$2,$5::timestamptz,$6::timestamptz,'scan')`,
      [emp5.id, phaseTeam.id, iso13(8, 0), iso13(9, 0), iso13(11, 0), iso13(12, 0)]
    );
    await pool.query(
      `INSERT INTO session_team_members (session_id, employee_id, employee_code, employee_name, hourly_rate)
       VALUES ($1,$2,$3,$4,$5)`,
      [sT7, emp5.id, emp5.code, emp5.name, 60]
    );
    // Raise emp5 live rate to $200/hr — historical reports MUST keep $60/hr ($120.00)!
    await M.json(`/api/employees/${emp5.id}`, 'PUT', {
      name: emp5.name,
      code: emp5.code,
      hourly_rate: 200,
      is_active: 1,
    });

    const rT7 = await M.req(`/api/tanks/${T7.id}/report`);
    const tpT7 = rT7.data.team_production;
    const rr13 = (await M.req(`/api/manager/tank-labor-report?start=${day13}&end=${day13}`)).data;
    const uni5 = createUnifiedEmployeeLabor(pool, {
      collectPhase1Intervals: (...a) =>
        createTeamMembershipAndLabor(pool, {}).collectEmployeeMembershipProductionIntervals(...a),
    });
    const u5Res = await uni5.getEmployeeProductionLaborSummary(emp5.id, iso13(0, 0), iso13(23, 59));
    check(
      approx(tpT7.total_running_hours, 4) &&
        approx(tpT7.total_labor_hours, 2) &&
        approx(tpT7.total_estimated_labor_cost, 120) &&
        approx(rr13.totals.unique_labor_hours, 2) &&
        approx(rr13.totals.unique_labor_cost, 120) &&
        approx(u5Res.total_hours, 2) &&
        approx(u5Res.estimated_cost, 120),
      'T7 Phase-Based leave/rejoin gap preserved (2h, not 4h) & historical $60 rate kept ($120, not $400)',
      { tpT7: { run: tpT7.total_running_hours, lab: tpT7.total_labor_hours, cost: tpT7.total_estimated_labor_cost }, rr13: rr13.totals, u5Res }
    );

    // =========================================================================
    // TEST 6 & 7 & 17: Live Multi-Pause/Resume (started_at preserved!) + Card Independence
    // =========================================================================
    const T8 = await mkTank('T8');
    const T9 = await mkTank('T9');
    const slug = encodeURIComponent(mSimp.slug || mSimp.kiosk_slug);
    const kOpen = await K.req(`/kiosk/machine/${slug}`);
    const cfT8 = await K.json(`/api/kiosk/winding/fab/confirm?machine=${slug}`, 'POST', {
      tank_number: T8.tank_number,
      piece_number: 1,
      employee_ids: [emp6.id],
    });
    const stT8 = await K.json(`/api/kiosk/winding/fab/start?machine=${slug}`, 'POST', {
      tank_number: T8.tank_number,
      piece_number: 1,
    });
    const cfT9 = await K.json(`/api/kiosk/winding/fab/confirm?machine=${slug}`, 'POST', {
      tank_number: T9.tank_number,
      piece_number: 1,
      employee_ids: [emp7.id],
    });
    const stT9 = await K.json(`/api/kiosk/winding/fab/start?machine=${slug}`, 'POST', {
      tank_number: T9.tank_number,
      piece_number: 1,
    });
    const liveS8Res = await pool.query(
      `SELECT id, started_at FROM machine_sessions WHERE tank_id = $1 AND status = 'running' LIMIT 1`,
      [T8.id]
    );
    if (!liveS8Res.rows[0]) {
      throw new Error(
        `liveS8 not created: kOpen=${kOpen.status} cookie=${Boolean(K.cookie)} cfT8=${cfT8.status}:${JSON.stringify(cfT8.data)} stT8=${stT8.status}:${JSON.stringify(stT8.data)} cfT9=${cfT9.status} stT9=${stT9.status}`
      );
    }
    const liveS8Id = Number(liveS8Res.rows[0].id);
    created.sessions.push(liveS8Id);
    const origStartS8 = new Date(liveS8Res.rows[0].started_at).toISOString();

    const liveS9Res = await pool.query(
      `SELECT id FROM machine_sessions WHERE tank_id = $1 AND status = 'running' LIMIT 1`,
      [T9.id]
    );
    const liveS9Id = Number(liveS9Res.rows[0].id);
    created.sessions.push(liveS9Id);

    // Pause T8 for Break -> Resume -> Lunch -> Resume -> Downtime (waiting_for_cure) -> Resume
    await K.json(`/api/kiosk/winding/action?machine=${slug}`, 'POST', {
      action: 'scan',
      barcode: 'STOP:BREAK',
      tank_id: T8.id,
      pending: { tank: T8.tank_number, piece: 1 },
    });
    await K.json(`/api/kiosk/winding/action?machine=${slug}`, 'POST', {
      action: 'scan',
      barcode: 'RESUME',
      tank_id: T8.id,
      pending: { tank: T8.tank_number, piece: 1 },
    });
    await K.json(`/api/kiosk/winding/action?machine=${slug}`, 'POST', {
      action: 'scan',
      barcode: 'STOP:LUNCH',
      tank_id: T8.id,
      pending: { tank: T8.tank_number, piece: 1 },
    });
    await K.json(`/api/kiosk/winding/action?machine=${slug}`, 'POST', {
      action: 'scan',
      barcode: 'RESUME',
      tank_id: T8.id,
      pending: { tank: T8.tank_number, piece: 1 },
    });
    await K.json(`/api/kiosk/winding/action?machine=${slug}`, 'POST', {
      action: 'scan',
      barcode: 'STOP:DOWNTIME',
      tank_id: T8.id,
      pending: { tank: T8.tank_number, piece: 1 },
      reason_code: 'waiting_for_cure',
      reason_note: 'Curing cycle',
    });
    await K.json(`/api/kiosk/winding/action?machine=${slug}`, 'POST', {
      action: 'scan',
      barcode: 'RESUME',
      tank_id: T8.id,
      pending: { tank: T8.tank_number, piece: 1 },
    });

    const afterS8 = await pool.query(`SELECT started_at, status FROM machine_sessions WHERE id = $1`, [liveS8Id]);
    const pausesS8 = await pool.query(
      `SELECT id, pause_reason FROM machine_session_pauses WHERE session_id = $1 ORDER BY id ASC`,
      [liveS8Id]
    );
    const afterS9 = await pool.query(`SELECT status FROM machine_sessions WHERE id = $1`, [liveS9Id]);
    check(
      stT8.status === 200 &&
        stT9.status === 200 &&
        new Date(afterS8.rows[0].started_at).toISOString() === origStartS8 &&
        afterS8.rows[0].status === 'running' &&
        pausesS8.rows.length === 3 &&
        pausesS8.rows.map((p) => p.pause_reason).join(',') === 'break,lunch,downtime' &&
        afterS9.rows[0].status === 'running',
      'Multi-pause/resume preserves original started_at, records 3 pauses (break,lunch,downtime), keeps Card B running',
      { origStartS8, nowStart: afterS8.rows[0].started_at, pauses: pausesS8.rows, s9: afterS9.rows[0] }
    );

    // Stretch T8 & pauses onto day14 (2024-06-14) to verify exact numerical pause math (4h wall - 1.5h pauses = 2.5h active, $100)
    const day14 = date2024(14);
    const iso14 = (h, m = 0) => iso2024(14, h, m);

    await pool.query(
      `UPDATE machine_sessions SET started_at = $1::timestamptz, finished_at = $2::timestamptz, status = 'finished', resumed_at = $3::timestamptz WHERE id = $4`,
      [iso14(10, 0), iso14(14, 0), iso14(13, 30), liveS8Id]
    );
    await pool.query(
      `UPDATE fab_tank_workers SET assigned_at = $1::timestamptz, left_at = $2::timestamptz, status = 'left' WHERE session_id = $3`,
      [iso14(10, 0), iso14(14, 0), liveS8Id]
    );
    await pool.query(
      `UPDATE machine_session_pauses SET started_at = $1::timestamptz, ended_at = $2::timestamptz, duration_ms = 1800000 WHERE id = $3`,
      [iso14(10, 30), iso14(11, 0), pausesS8.rows[0].id]
    );
    await pool.query(
      `UPDATE machine_session_pauses SET started_at = $1::timestamptz, ended_at = $2::timestamptz, duration_ms = 1800000 WHERE id = $3`,
      [iso14(12, 0), iso14(12, 30), pausesS8.rows[1].id]
    );
    await pool.query(
      `UPDATE machine_session_pauses SET started_at = $1::timestamptz, ended_at = $2::timestamptz, duration_ms = 1800000 WHERE id = $3`,
      [iso14(13, 0), iso14(13, 30), pausesS8.rows[2].id]
    );
    await pool.query(
      `UPDATE downtime_intervals SET started_at = $1::timestamptz, ended_at = $2::timestamptz, duration_ms = 1800000 WHERE session_id = $3`,
      [iso14(13, 0), iso14(13, 30), liveS8Id]
    );

    const rT8 = await M.req(`/api/tanks/${T8.id}/report`);
    const tpT8 = rT8.data.team_production;
    const rr14 = (await M.req(`/api/manager/tank-labor-report?start=${day14}&end=${day14}`)).data;
    check(
      approx(tpT8.total_running_hours, 2.5) &&
        approx(tpT8.total_labor_hours, 2.5) &&
        approx(tpT8.total_estimated_labor_cost, 100) &&
        approx(rr14.totals.unique_labor_hours, 2.5) &&
        approx(rr14.totals.unique_labor_cost, 100),
      'T8 stretched multi-pause (4h - 0.5h break - 0.5h lunch - 0.5h dt = 2.5h, $100) consistent across Tank + Range (no double dt subtraction)',
      { tpT8: { run: tpT8.total_running_hours, lab: tpT8.total_labor_hours, cost: tpT8.total_estimated_labor_cost }, rr14: rr14.totals }
    );

    // =========================================================================
    // TEST 8: Downtime on Card A while Employee continues on Card B + Legacy guard
    // =========================================================================
    const day15 = date2024(15);
    const iso15 = (h, m = 0) => iso2024(15, h, m);

    const T10 = await mkTank('T10');
    const T11 = await mkTank('T11');
    const sT10 = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T10.id,
      startedAt: iso15(8, 0),
      finishedAt: iso15(11, 0),
    });
    await insertWorker({ tankId: T10.id, machineId: mSimp.id, emp: emp8, assignedAt: iso15(8, 0), leftAt: iso15(11, 0), sessionId: sT10 });
    await pool.query(
      `INSERT INTO downtime_intervals (machine_id, tank_id, tank_number, session_id, team_id, piece_number, reason_code, started_at, ended_at, duration_ms)
       VALUES ($1,$2,$3,$4,$5,1,'equipment_issue',$6::timestamptz,$7::timestamptz,3600000)`,
      [mSimp.id, T10.id, T10.tank_number, sT10, internalTeam.id, iso15(9, 0), iso15(10, 0)]
    );

    const sT11 = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T11.id,
      startedAt: iso15(8, 0),
      finishedAt: iso15(11, 0),
    });
    await insertWorker({ tankId: T11.id, machineId: mSimp.id, emp: emp8, assignedAt: iso15(8, 0), leftAt: iso15(11, 0), sessionId: sT11 });

    const rT10 = (await M.req(`/api/tanks/${T10.id}/report`)).data.team_production;
    const rT11 = (await M.req(`/api/tanks/${T11.id}/report`)).data.team_production;
    const rr15 = (await M.req(`/api/manager/tank-labor-report?start=${day15}&end=${day15}`)).data;
    check(
      approx(rT10.total_running_hours, 2) &&
        approx(rT10.total_labor_hours, 2) &&
        approx(rT11.total_running_hours, 3) &&
        approx(rT11.total_labor_hours, 3) &&
        approx(rr15.totals.tank_attributed_total_labor_hours, 5) &&
        approx(rr15.totals.unique_labor_hours, 3) &&
        approx(rr15.totals.unique_labor_cost, 135),
      'T10 downtime [09-10] excludes T10 only (2h) while E8 continues on T11 (3h); Range unique=3h ($135)',
      { t10: rT10.total_labor_hours, t11: rT11.total_labor_hours, rr15: rr15.totals }
    );

    // Legacy double-subtraction guard check (resumed_at set, 0 pauses rows, downtime ended <= resumed_at)
    const legacySegs = canon.computeSessionActiveSegments(
      {
        id: 999999,
        tank_id: T10.id,
        piece_number: 1,
        status: 'finished',
        started_at: iso15(13, 0),
        finished_at: iso15(15, 0),
        resumed_at: iso15(13, 0),
      },
      {
        pauses: [],
        downtimes: [
          {
            id: 1,
            tank_id: T10.id,
            session_id: 999999,
            piece_number: 1,
            started_at: iso15(12, 0),
            ended_at: iso15(13, 0),
          },
        ],
      }
    );
    check(
      legacySegs.productiveMs === 2 * 3600000 && legacySegs.downtimeRemovedMs === 0,
      'Legacy guard: resumed_at session with 0 pause rows does NOT double-subtract pre-resume downtime',
      legacySegs
    );

    // =========================================================================
    // TEST 9, 10, 11: Corrections, Dome Install, End Shift, Force Tank Complete isolation
    // =========================================================================
    // Keep live T9 (emp7) active as our bystander card while we test Corrections,
    // Dome Install, Piece Complete, and Force Tank Complete on T12 & T13!
    const T12 = await mkTank('T12');
    const T13 = await mkTank('T13', 2);

    await K.json(`/api/kiosk/winding/fab/confirm?machine=${slug}`, 'POST', {
      tank_number: T12.tank_number,
      piece_number: 1,
      employee_ids: [emp9.id],
    });
    await K.json(`/api/kiosk/winding/fab/start?machine=${slug}`, 'POST', {
      tank_number: T12.tank_number,
      piece_number: 1,
    });
    await K.json(`/api/kiosk/winding/fab/confirm?machine=${slug}`, 'POST', {
      tank_number: T13.tank_number,
      piece_number: 1,
      employee_ids: [emp10.id],
    });
    await K.json(`/api/kiosk/winding/fab/start?machine=${slug}`, 'POST', {
      tank_number: T13.tank_number,
      piece_number: 1,
    });

    // Run CORRECTIONS on T12
    const corrRes = await K.json(`/api/kiosk/winding/action?machine=${slug}`, 'POST', {
      action: 'scan',
      barcode: 'PHASE:CORRECTIONS',
      notes: 'Fix resin layer',
      pending: { tank: T12.tank_number, piece: 1 },
    });
    const corrSessionId = corrRes.data && corrRes.data.session && Number(corrRes.data.session.id);
    if (corrSessionId) created.sessions.push(corrSessionId);
    const corrStm = corrSessionId
      ? (await pool.query(`SELECT employee_id FROM session_team_members WHERE session_id = $1`, [corrSessionId])).rows
      : [];
    const corrFtw = corrSessionId
      ? (await pool.query(`SELECT employee_id FROM fab_tank_workers WHERE session_id = $1 AND left_at IS NULL`, [corrSessionId])).rows
      : [];
    check(
      corrRes.status === 200 &&
        corrStm.length === 1 &&
        Number(corrStm[0].employee_id) === Number(emp9.id) &&
        corrFtw.length === 1 &&
        Number(corrFtw[0].employee_id) === Number(emp9.id),
      'CORRECTIONS: card-scoped to E9 only (no E7/E10 contamination)',
      { corrRes: corrRes.status, body: corrRes.data, corrStm, corrFtw }
    );

    // Create a completed Dome for Dome Install test on T12
    const domeInsRes = await pool.query(
      `INSERT INTO domes (dome_number, dome_type, diameter_ft, production_status, inventory_status, source, created_at, updated_at)
       VALUES ($1, 'Petro', 8, 'completed', 'available', 'kiosk', NOW(), NOW())
       RETURNING id, dome_number`,
      [`ZZACCT-D${stamp}`]
    );
    const domeRow = domeInsRes.rows[0];
    created.domes.push(Number(domeRow.id));

    const diStart = await K.json(`/api/kiosk/winding/action?machine=${slug}`, 'POST', {
      action: 'dome_install_start',
      tank_id: T12.id,
      piece_number: 1,
      dome_id: Number(domeRow.id),
    });
    const diId = diStart.data && diStart.data.installation_id;
    if (diId) created.installations.push(Number(diId));
    const diFin = await K.json(`/api/kiosk/winding/action?machine=${slug}`, 'POST', {
      action: 'dome_install_finish',
      installation_id: diId,
    });
    const diReportSess = (
      await pool.query(
        `SELECT ms.id FROM machine_sessions ms
         JOIN dome_installation_sessions dis ON dis.machine_session_id = ms.id
         WHERE dis.installation_id = $1 AND ms.activity_code = 'DOME_INSTALL' AND ms.status = 'finished'`,
        [diId]
      )
    ).rows[0];
    if (diReportSess) created.sessions.push(Number(diReportSess.id));
    const diStm = diReportSess
      ? (await pool.query(`SELECT employee_id FROM session_team_members WHERE session_id = $1`, [diReportSess.id]))
          .rows
      : [];
    const t12OpenAfterDi = (
      await pool.query(
        `SELECT id, employee_id FROM fab_tank_workers WHERE tank_id = $1 AND machine_id = $2 AND left_at IS NULL`,
        [T12.id, mSimp.id]
      )
    ).rows;
    const t13OpenStill = (
      await pool.query(
        `SELECT employee_id FROM fab_tank_workers WHERE tank_id = $1 AND machine_id = $2 AND left_at IS NULL`,
        [T13.id, mSimp.id]
      )
    ).rows;
    const t12ParentSessStill = (
      await pool.query(
        `SELECT id, status, activity_code FROM machine_sessions
         WHERE tank_id = $1 AND machine_id = $2 AND status IN ('running', 'stopped')
           AND UPPER(TRIM(COALESCE(activity_code, ''))) <> 'DOME_INSTALL'`,
        [T12.id, mSimp.id]
      )
    ).rows;
    check(
      diStart.status === 200 &&
        diFin.status === 200 &&
        Boolean(diReportSess) &&
        diStm.length === 1 &&
        Number(diStm[0].employee_id) === Number(emp9.id) &&
        t12OpenAfterDi.length === 1 &&
        Number(t12OpenAfterDi[0].employee_id) === Number(emp9.id) &&
        t12ParentSessStill.length >= 1 &&
        t13OpenStill.length === 1 &&
        Number(t13OpenStill[0].employee_id) === Number(emp10.id),
      'DOME_INSTALL: finished report session snapshots ONLY E9; preserves T12 parent session+workers; T13 (E10) stays active',
      {
        diStartOk: diStart.status,
        diFinOk: diFin.status,
        diFinMsg: diFin.data && diFin.data.message,
        diReportSess,
        diStm,
        t12OpenAfterDi,
        t12ParentSessStill,
        t13OpenStill,
      }
    );

    // Complete Piece 1 & Piece 2 on 2-piece T13, then run Tank Complete on T13 — T9 (E7) MUST stay open!
    await K.json(`/api/kiosk/winding/action?machine=${slug}`, 'POST', {
      action: 'scan',
      barcode: 'PHASE:PIECE_COMPLETE',
      pending: { tank: T13.tank_number, piece: 1 },
    });
    await K.json(`/api/kiosk/winding/fab/confirm?machine=${slug}`, 'POST', {
      tank_number: T13.tank_number,
      piece_number: 2,
      employee_ids: [emp10.id],
    });
    await K.json(`/api/kiosk/winding/fab/start?machine=${slug}`, 'POST', {
      tank_number: T13.tank_number,
      piece_number: 2,
    });
    await K.json(`/api/kiosk/winding/action?machine=${slug}`, 'POST', {
      action: 'scan',
      barcode: 'PHASE:PIECE_COMPLETE',
      pending: { tank: T13.tank_number, piece: 2 },
    });
    const ftc = await K.json(`/api/kiosk/winding/action?machine=${slug}`, 'POST', {
      action: 'scan',
      barcode: 'PHASE:TANK_COMPLETE',
      pending: { tank: T13.tank_number, piece: 2 },
    });
    const t13OpenAfterFtc = (
      await pool.query(
        `SELECT id FROM fab_tank_workers WHERE tank_id = $1 AND machine_id = $2 AND left_at IS NULL`,
        [T13.id, mSimp.id]
      )
    ).rows;
    const t9OpenAfterFtc = (
      await pool.query(
        `SELECT employee_id FROM fab_tank_workers WHERE tank_id = $1 AND machine_id = $2 AND left_at IS NULL`,
        [T9.id, mSimp.id]
      )
    ).rows;
    const t9SessAfterFtc = (
      await pool.query(`SELECT status FROM machine_sessions WHERE id = $1`, [liveS9Id])
    ).rows[0];
    check(
      ftc.status === 200 &&
        t13OpenAfterFtc.length === 0 &&
        t9OpenAfterFtc.length === 1 &&
        Number(t9OpenAfterFtc[0].employee_id) === Number(emp7.id) &&
        t9SessAfterFtc.status === 'running',
      'Piece Complete + Tank Complete close T13 workers cleanly without touching active Card T9 (E7)',
      { ftcStatus: ftc.status, ftcData: ftc.data, t13OpenAfterFtc, t9OpenAfterFtc, t9SessAfterFtc }
    );

    // Also test Force Tank Complete (action=part_complete, force_tank_complete=true) on an open session
    const T13b = await mkTank('T13B');
    await K.json(`/api/kiosk/winding/fab/confirm?machine=${slug}`, 'POST', {
      tank_number: T13b.tank_number,
      piece_number: 1,
      employee_ids: [emp10.id],
    });
    await K.json(`/api/kiosk/winding/fab/start?machine=${slug}`, 'POST', {
      tank_number: T13b.tank_number,
      piece_number: 1,
    });
    await pool.query(
      `UPDATE tank_pieces SET status = 'completed', completed_at = NOW() WHERE tank_id = $1 AND piece_number = 1`,
      [T13b.id]
    );
    await K.json(`/api/kiosk/winding/action?machine=${slug}`, 'POST', {
      action: 'switch_tank',
      tank_id: T13b.id,
      piece_number: 1,
    });
    const ftcForce = await K.json(`/api/kiosk/winding/action?machine=${slug}`, 'POST', {
      action: 'part_complete',
      force_tank_complete: true,
      confirmed_by_employee_id: emp10.id,
      confirmed_by_employee_name: emp10.name,
    });
    const t13bOpenAfterFtc = (
      await pool.query(
        `SELECT id FROM fab_tank_workers WHERE tank_id = $1 AND machine_id = $2 AND left_at IS NULL`,
        [T13b.id, mSimp.id]
      )
    ).rows;
    const t9StillRunningAfterFtcForce = (
      await pool.query(
        `SELECT employee_id FROM fab_tank_workers WHERE tank_id = $1 AND machine_id = $2 AND left_at IS NULL`,
        [T9.id, mSimp.id]
      )
    ).rows;
    check(
      ftcForce.status === 200 &&
        t13bOpenAfterFtc.length === 0 &&
        t9StillRunningAfterFtcForce.length === 1 &&
        Number(t9StillRunningAfterFtcForce[0].employee_id) === Number(emp7.id),
      'Force Tank Complete (force_tank_complete=true) closes T13B workers without closing active T9 (E7)',
      { ftcForce: ftcForce.data, t13bOpenAfterFtc, t9StillRunningAfterFtcForce }
    );

    // Clean up T9 via End Shift card action & verify carry-over staging excluded from labor
    const esT9 = await K.json(`/api/kiosk/winding/action?machine=${slug}`, 'POST', {
      action: 'scan',
      barcode: 'REASON:END_SHIFT',
      tank_id: T9.id,
      pending: { tank: T9.tank_number, piece: 1 },
    });
    const t9SessAfterEs = (
      await pool.query(`SELECT status, stop_reason, finished_at FROM machine_sessions WHERE id = $1`, [liveS9Id])
    ).rows[0];
    const t9CarryRows = (
      await pool.query(
        `SELECT session_id, assigned_by, left_at FROM fab_tank_workers WHERE tank_id = $1 AND machine_id = $2 ORDER BY id ASC`,
        [T9.id, mSimp.id]
      )
    ).rows;
    check(
      esT9.status === 200 &&
        t9SessAfterEs.status === 'finished' &&
        t9SessAfterEs.stop_reason === 'end_shift' &&
        t9CarryRows.some((w) => w.session_id != null && w.left_at != null) &&
        t9CarryRows.some((w) => w.session_id == null && w.assigned_by === 'fab_end_shift' && w.left_at == null),
      'Card End Shift closes T9 session & worker interval while staging next-shift row without phantom labor',
      { esStatus: esT9.status, t9SessAfterEs, t9CarryRows }
    );

    // =========================================================================
    // TEST 12: Mixed Phase-Based + Simplified Cross-Workflow Same-Piece Overlap
    // =========================================================================
    const day16 = date2024(16);
    const iso16 = (h, m = 0) => iso2024(16, h, m);

    const T14 = await mkTank('T14');
    await pool.query(
      `UPDATE tanks SET first_scanned_at = $1::timestamptz, completed_at = $2::timestamptz, status = 'archived' WHERE id = $3`,
      [iso16(7, 0), iso16(19, 0), T14.id]
    );
    const sT14P = await insertSession({
      machineId: mPhase.id,
      teamId: phaseTeam.id,
      tankId: T14.id,
      code: 'WIND',
      name: 'Wind',
      startedAt: iso16(8, 0),
      finishedAt: iso16(10, 0),
    });
    await pool.query(
      `INSERT INTO employee_team_memberships (employee_id, team_id, joined_at, left_at, source)
       VALUES ($1,$2,$3::timestamptz,$4::timestamptz,'scan')`,
      [emp11.id, phaseTeam.id, iso16(8, 0), iso16(10, 0)]
    );
    await pool.query(
      `INSERT INTO session_team_members (session_id, employee_id, employee_code, employee_name, hourly_rate)
       VALUES ($1,$2,$3,$4,35)`,
      [sT14P, emp11.id, emp11.code, emp11.name]
    );

    const sT14S = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T14.id,
      startedAt: iso16(9, 0),
      finishedAt: iso16(11, 0),
    });
    await insertWorker({
      tankId: T14.id,
      machineId: mSimp.id,
      emp: emp11,
      assignedAt: iso16(9, 0),
      leftAt: iso16(11, 0),
      sessionId: sT14S,
      rate: 35,
    });

    const rT14 = (await M.req(`/api/tanks/${T14.id}/report`)).data;
    const tpT14 = rT14.team_production;
    const rr16 = (await M.req(`/api/manager/tank-labor-report?start=${day16}&end=${day16}`)).data;
    check(
      rT14.tank.duration_ms === 12 * 3600000 &&
        approx(tpT14.total_running_hours, 3) &&
        approx(tpT14.total_labor_hours, 3) &&
        approx(tpT14.total_estimated_labor_cost, 105) &&
        approx(rr16.totals.total_running_hours, 3) &&
        approx(rr16.totals.unique_labor_hours, 3) &&
        approx(rr16.totals.unique_labor_cost, 105),
      'T14 Mixed Phase+Simplified on same piece: running deduplicated to 3h, labor=3h/$105, lifecycle=12h',
      { tpT14: { run: tpT14.total_running_hours, lab: tpT14.total_labor_hours, cost: tpT14.total_estimated_labor_cost }, rr16: rr16.totals }
    );

    // =========================================================================
    // TEST 13 & 14: Date-Range Boundaries + Labor Hour Corrections
    // =========================================================================
    const day18 = date2024(18);
    const day17 = date2024(19);
    const iso18 = (h, m = 0) => iso2024(18, h, m);
    const iso17 = (h, m = 0) => iso2024(19, h, m);

    const T15 = await mkTank('T15');
    const sT15 = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T15.id,
      startedAt: iso18(22, 0),
      finishedAt: iso17(2, 0),
    });
    await insertWorker({
      tankId: T15.id,
      machineId: mSimp.id,
      emp: emp12,
      assignedAt: iso18(22, 0),
      leftAt: iso17(2, 0),
      sessionId: sT15,
      rate: 50,
    });

    const rr18 = (await M.req(`/api/manager/tank-labor-report?start=${day18}&end=${day18}`)).data;
    const rr17 = (await M.req(`/api/manager/tank-labor-report?start=${day17}&end=${day17}`)).data;
    check(
      approx(rr18.totals.unique_labor_hours, 2) &&
        approx(rr18.totals.unique_labor_cost, 100) &&
        approx(rr17.totals.unique_labor_hours, 2) &&
        approx(rr17.totals.unique_labor_cost, 100),
      'Boundary clipping: 22:00->02:00 splits cleanly into 2h/$100 (day18) and 2h/$100 (day17)',
      { rr18: rr18.totals, rr17: rr17.totals }
    );

    // Correct E12 on T15 from 4h -> 2h via API
    const lhc15 = await M.req(`/api/manager/labor-hour-corrections/by-employee/${emp12.id}`);
    const rec15 = ((lhc15.data && lhc15.data.records) || []).find((r) => Number(r.source_id) === sT15);
    check(Boolean(rec15), 'Correct Labor Hours finds E12 record on T15', rec15 || lhc15.data);
    const corrSave = await M.json('/api/manager/labor-hour-corrections', 'POST', {
      source_kind: SOURCE_KINDS.FAB_SESSION_EMPLOYEE,
      source_id: sT15,
      employee_id: emp12.id,
      hours: 2,
      minutes: 0,
      reason: 'Regression audit verification',
      expected_effective_ms: rec15.effective_duration_ms,
    });
    const hist15 = await M.req(
      `/api/manager/labor-hour-corrections/history?source_kind=${encodeURIComponent(SOURCE_KINDS.FAB_SESSION_EMPLOYEE)}&source_id=${sT15}&employee_id=${emp12.id}`
    );
    check(
      corrSave.status === 200 &&
        corrSave.data &&
        corrSave.data.ok &&
        ((hist15.data && hist15.data.corrections) || []).length >= 1,
      'Save labor hour correction 4h -> 2h & audit history recorded',
      { corrSave: corrSave.data, hist: hist15.data }
    );

    // Also verify piece-scoped filtering on T6 Correct Labor Hours (Piece 1 -> E3 only, Piece 2 -> E3 & E4)
    const lhcT6P1 = await M.req(
      `/api/manager/labor-hour-corrections/by-product?area=fab&product_number=${encodeURIComponent(T6.tank_number)}&piece_number=1`
    );
    const lhcT6P2 = await M.req(
      `/api/manager/labor-hour-corrections/by-product?area=fab&product_number=${encodeURIComponent(T6.tank_number)}&piece_number=2`
    );
    check(
      ((lhcT6P1.data && lhcT6P1.data.records) || []).length === 1 &&
        Number(lhcT6P1.data.records[0].employee_id) === Number(emp3.id) &&
        ((lhcT6P2.data && lhcT6P2.data.records) || []).length === 2,
      'Correct Labor Hours piece filter: T6 Piece 1 shows only E3, Piece 2 shows E3+E4',
      { p1: lhcT6P1.data, p2: lhcT6P2.data }
    );

    const rT15After = (await M.req(`/api/tanks/${T15.id}/report`)).data.team_production;
    const rr17After = (await M.req(`/api/manager/tank-labor-report?start=${day17}&end=${day17}`)).data;
    const rT1Check = (await M.req(`/api/tanks/${T1.id}/report`)).data.team_production;
    check(
      approx(rT15After.total_labor_hours, 2) &&
        approx(rT15After.total_estimated_labor_cost, 100) &&
        approx(rr17After.totals.unique_labor_hours, 1) &&
        approx(rr17After.totals.unique_labor_cost, 50) &&
        approx(rT1Check.total_labor_hours, 2),
      'After 4h->2h correction: T15=2h/$100, day17 proportional=1h/$50, unrelated T1 untouched',
      { t15: rT15After.total_labor_hours, day17: rr17After.totals, t1: rT1Check.total_labor_hours }
    );

    // =========================================================================
    // TEST 16: Unified Employee Labor preserves scan_logs timeclock & computes production labor
    // =========================================================================
    const iso19 = (h, m = 0) => iso2024(20, h, m);
    const T16 = await mkTank('T16');
    const sT16 = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T16.id,
      startedAt: iso19(8, 0),
      finishedAt: iso19(12, 0),
    });
    await insertWorker({
      tankId: T16.id,
      machineId: mSimp.id,
      emp: emp13,
      assignedAt: iso19(8, 0),
      leftAt: iso19(12, 0),
      sessionId: sT16,
      rate: 25,
    });
    await pool.query(
      `INSERT INTO scan_logs (employee_id, employee_code, employee_name, status, scanned_at, note)
       VALUES ($1,$2,$3,'IN',$4::timestamptz,'shift'),
              ($1,$2,$3,'OUT',$5::timestamptz,'shift')`,
      [emp13.id, emp13.code, emp13.name, iso19(7, 30), iso19(16, 0)]
    );

    const uni13 = createUnifiedEmployeeLabor(pool, {
      collectPhase1Intervals: (...a) =>
        createTeamMembershipAndLabor(pool, {}).collectEmployeeMembershipProductionIntervals(...a),
      collectScanIntervals: async (empId, bounds) => {
        const { rows } = await pool.query(
          `SELECT status, scanned_at FROM scan_logs
           WHERE employee_id = $1 AND scanned_at >= $2::timestamptz AND scanned_at <= $3::timestamptz
           ORDER BY scanned_at ASC`,
          [empId, bounds.startIso, bounds.endIso]
        );
        const ivs = [];
        let openIn = null;
        for (const r of rows) {
          if (r.status === 'IN') openIn = new Date(r.scanned_at).getTime();
          else if (r.status === 'OUT' && openIn != null) {
            ivs.push({ start: openIn, end: new Date(r.scanned_at).getTime(), source: 'scan' });
            openIn = null;
          }
        }
        return ivs;
      },
    });
    const u13 = await uni13.getEmployeeUnifiedLaborIntervals(emp13.id, iso19(0, 0), iso19(23, 59));
    check(
      approx(u13.total_hours, 8.5) &&
        approx(u13.production_hours, 4) &&
        approx(u13.production_estimated_cost, 100),
      'Unified Labor preserves timeclock 8.50h while production_hours=4.00h ($100.00)',
      u13
    );

    // =========================================================================
    // TEST 17: Simplified Leave/Rejoin with Gaps + Mid-Shift Rate Change + Phase-Based Lunch/EndShift/Resume
    // =========================================================================
    const day21 = date2024(21);
    const iso21 = (h, m = 0) => iso2024(21, h, m);
    const T17 = await mkTank('T17');
    const sT17 = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T17.id,
      startedAt: iso21(8, 0),
      finishedAt: iso21(12, 0),
    });
    // E1 joins 08:00-09:00 @ $40, leaves, rejoins 11:00-12:00 @ $60 (2h gap + per-interval historical rates!)
    await insertWorker({
      tankId: T17.id,
      machineId: mSimp.id,
      emp: emp1,
      assignedAt: iso21(8, 0),
      leftAt: iso21(9, 0),
      sessionId: sT17,
      rate: 40,
    });
    await insertWorker({
      tankId: T17.id,
      machineId: mSimp.id,
      emp: emp1,
      assignedAt: iso21(11, 0),
      leftAt: iso21(12, 0),
      sessionId: sT17,
      rate: 60,
    });
    const rT17 = (await M.req(`/api/tanks/${T17.id}/report`)).data.team_production;
    const rr21 = (await M.req(`/api/manager/tank-labor-report?start=${day21}&end=${day21}`)).data;
    check(
      approx(rT17.total_running_hours, 4) &&
        approx(rT17.total_labor_hours, 2) &&
        approx(rT17.total_estimated_labor_cost, 100) &&
        approx(rr21.totals.unique_labor_hours, 2) &&
        approx(rr21.totals.unique_labor_cost, 100),
      'T17 Simplified leave/rejoin gap (2h, not 4h) + mid-shift rate snapshot change ($40+$60=$100)',
      { rT17: { run: rT17.total_running_hours, lab: rT17.total_labor_hours, cost: rT17.total_estimated_labor_cost }, rr21: rr21.totals }
    );

    // Phase-Based Lunch -> Resume -> End Shift -> Resume preserves original started_at & tracks pauses
    const T18 = await mkTank('T18');
    const KP = new Client();
    const pSlug = encodeURIComponent(mPhase.slug || mPhase.kiosk_slug);
    await KP.req(`/kiosk/machine/${pSlug}`);
    await KP.json(`/api/kiosk/winding/action?machine=${pSlug}`, 'POST', {
      action: 'scan',
      barcode: phaseTeam.barcode,
    });
    await KP.json(`/api/kiosk/winding/action?machine=${pSlug}`, 'POST', {
      action: 'start',
      team_barcode: phaseTeam.barcode,
      tank_number: T18.tank_number,
      phase: 'WIND',
      piece_number: 1,
    });
    const pSessRes = await pool.query(
      `SELECT id, started_at FROM machine_sessions WHERE tank_id = $1 AND status = 'running' LIMIT 1`,
      [T18.id]
    );
    const pSessId = Number(pSessRes.rows[0].id);
    created.sessions.push(pSessId);
    const pOrigStart = new Date(pSessRes.rows[0].started_at).toISOString();

    await KP.json(`/api/kiosk/winding/action?machine=${pSlug}`, 'POST', {
      action: 'scan',
      barcode: 'STOP:LUNCH',
      pending: { tank: T18.tank_number, piece: 1 },
    });
    await KP.json(`/api/kiosk/winding/action?machine=${pSlug}`, 'POST', {
      action: 'scan',
      barcode: 'RESUME',
      pending: { tank: T18.tank_number, piece: 1 },
    });
    await KP.json(`/api/kiosk/winding/action?machine=${pSlug}`, 'POST', {
      action: 'scan',
      barcode: 'REASON:END_SHIFT',
      pending: { tank: T18.tank_number, piece: 1 },
    });
    // Next shift scans team badge, then RESUME
    await KP.json(`/api/kiosk/winding/action?machine=${pSlug}`, 'POST', {
      action: 'scan',
      barcode: phaseTeam.barcode,
    });
    await KP.json(`/api/kiosk/winding/action?machine=${pSlug}`, 'POST', {
      action: 'scan',
      barcode: 'RESUME',
      pending: { tank: T18.tank_number, piece: 1 },
    });
    const pAfter = (await pool.query(`SELECT started_at, status FROM machine_sessions WHERE id = $1`, [pSessId])).rows[0];
    const pPauses = (
      await pool.query(`SELECT pause_reason, ended_at FROM machine_session_pauses WHERE session_id = $1 ORDER BY id ASC`, [pSessId])
    ).rows;
    const pCont = (
      await pool.query(`SELECT id, status FROM machine_sessions WHERE tank_id = $1 AND id > $2 ORDER BY id DESC LIMIT 1`, [T18.id, pSessId])
    ).rows[0];
    if (pCont && pCont.id) created.sessions.push(Number(pCont.id));
    check(
      new Date(pAfter.started_at).toISOString() === pOrigStart &&
        pAfter.status === 'finished' &&
        pPauses.map((x) => x.pause_reason).join(',') === 'lunch' &&
        pPauses.every((x) => x.ended_at != null) &&
        Boolean(pCont && pCont.status === 'running'),
      'Phase-Based Lunch -> Resume -> End Shift -> Resume preserves original started_at, closes lunch pause, resumes cleanly',
      { pOrigStart, pAfter, pPauses, pCont }
    );
    // Clean up T18 session
    await KP.json(`/api/kiosk/winding/action?machine=${pSlug}`, 'POST', {
      action: 'scan',
      barcode: 'PHASE:PIECE_COMPLETE',
      pending: { tank: T18.tank_number, piece: 1 },
    });

    // =========================================================================
    // TEST 18: Legacy Pause/Resume Compatibility (Shifted started_at + Old Downtime + Stopped-at-Deploy)
    // =========================================================================
    const day22 = date2024(22);
    const iso22 = (h, m = 0) => iso2024(22, h, m);
    // 18A: Session started 08:00 under old code, paused for downtime 09:00-10:00 and resumed under old code
    // (old code shifted started_at forward to 09:00, set resumed_at=10:00, left 0 machine_session_pauses rows).
    // Then under NEW code, pauses for break 11:00-11:15 & new downtime 12:00-12:30, resumes, finishes 14:00.
    // Expected active: (08:00-09:00) + (10:00-11:00) + (11:15-12:00) + (12:30-14:00) = 1h + 1h + 0.75h + 1.5h = 4.25h!
    const T19A = await mkTank('T19A');
    const sLegRun = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T19A.id,
      startedAt: iso22(9, 0), // already shifted forward by 1h (old downtime 09:00-10:00)
      finishedAt: null,
      status: 'running',
    });
    await pool.query(`UPDATE machine_sessions SET resumed_at = $1::timestamptz WHERE id = $2`, [
      iso22(10, 0),
      sLegRun,
    ]);
    await pool.query(
      `INSERT INTO downtime_intervals
         (machine_id, tank_id, tank_number, session_id, team_id, piece_number, reason_code, started_at, ended_at, duration_ms, created_at)
       VALUES ($1,$2,$3,$4,$5,1,'MECH',$6::timestamptz,$7::timestamptz,3600000,$6::timestamptz)`,
      [mSimp.id, T19A.id, T19A.tank_number, sLegRun, internalTeam.id, iso22(9, 0), iso22(10, 0)]
    );
    await insertWorker({
      tankId: T19A.id,
      machineId: mSimp.id,
      emp: emp1,
      assignedAt: iso22(8, 0),
      leftAt: iso22(14, 0),
      sessionId: sLegRun,
      rate: 40,
    });
    // Now simulate NEW code pauses/resumes AFTER deploy (break 11:00-11:15, downtime 12:00-12:30, finish 14:00)
    await pool.query(
      `INSERT INTO machine_session_pauses (session_id, pause_reason, started_at, ended_at, duration_ms, source)
       VALUES
         ($1, 'break', $2::timestamptz, $3::timestamptz, 900000, 'stop_for_wait'),
         ($1, 'downtime', $4::timestamptz, $5::timestamptz, 1800000, 'stop_for_wait')`,
      [sLegRun, iso22(11, 0), iso22(11, 15), iso22(12, 0), iso22(12, 30)]
    );
    await pool.query(
      `INSERT INTO downtime_intervals
         (machine_id, tank_id, tank_number, session_id, team_id, piece_number, reason_code, started_at, ended_at, duration_ms, created_at)
       VALUES ($1,$2,$3,$4,$5,1,'ELEC',$6::timestamptz,$7::timestamptz,1800000,$6::timestamptz)`,
      [mSimp.id, T19A.id, T19A.tank_number, sLegRun, internalTeam.id, iso22(12, 0), iso22(12, 30)]
    );
    await pool.query(
      `UPDATE machine_sessions SET status = 'finished', resumed_at = $1::timestamptz, finished_at = $2::timestamptz WHERE id = $3`,
      [iso22(12, 30), iso22(14, 0), sLegRun]
    );
    const rT19A = (await M.req(`/api/tanks/${T19A.id}/report`)).data.team_production;
    check(
      approx(rT19A.total_running_hours, 4.25) &&
        approx(rT19A.total_labor_hours, 4.25) &&
        approx(rT19A.total_estimated_labor_cost, 170),
      'T18A Legacy shifted started_at + old downtime + new pauses/resumes does NOT double-subtract historical downtime (4.25h, $170)',
      { run: rT19A.total_running_hours, lab: rT19A.total_labor_hours, cost: rT19A.total_estimated_labor_cost }
    );

    // 18B: Legacy session ALREADY STOPPED when new release deploys (0 machine_session_pauses rows at deploy,
    // had an earlier old resumed downtime 08:20-08:30 with started_at shifted 08:00->08:10, then stopped 09:00).
    // Check metrics BEFORE resume (should be 50m = 0.83h), then resume via backfill [09:00, 09:30], pause 10:30-10:45, finish 11:30.
    // Expected final active: 50m + 60m + 45m = 155m = 2.58h ($103.33 @ $40/hr).
    const day23 = date2024(23);
    const iso23 = (h, m = 0) => iso2024(23, h, m);
    const T19B = await mkTank('T19B');
    const sLegStop = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T19B.id,
      startedAt: iso23(8, 10), // shifted forward 10m from 08:00
      finishedAt: null,
      status: 'stopped',
    });
    await pool.query(
      `UPDATE machine_sessions SET stopped_at = $1::timestamptz, stop_reason = 'downtime', resumed_at = $2::timestamptz WHERE id = $3`,
      [iso23(9, 0), iso23(8, 30), sLegStop]
    );
    await pool.query(
      `INSERT INTO downtime_intervals
         (machine_id, tank_id, tank_number, session_id, team_id, piece_number, reason_code, started_at, ended_at, duration_ms, created_at)
       VALUES
         ($1,$2,$3,$4,$5,1,'MECH',$6::timestamptz,$7::timestamptz,600000,$6::timestamptz),
         ($1,$2,$3,$4,$5,1,'MECH',$8::timestamptz,NULL,NULL,$8::timestamptz)`,
      [mSimp.id, T19B.id, T19B.tank_number, sLegStop, internalTeam.id, iso23(8, 20), iso23(8, 30), iso23(9, 0)]
    );
    await insertWorker({
      tankId: T19B.id,
      machineId: mSimp.id,
      emp: emp1,
      assignedAt: iso23(8, 0),
      leftAt: iso23(11, 30),
      sessionId: sLegStop,
      rate: 40,
    });
    const rT19B_stopped = (await M.req(`/api/tanks/${T19B.id}/report`)).data.team_production;
    check(
      rT19B_stopped.total_running_ms === 50 * 60000 && approx(rT19B_stopped.total_estimated_labor_cost, 33.33),
      'T18B Pre-deploy stopped session (before resume) evaluates to exact 50m ($33.33) without rewriting timestamps',
      { ms: rT19B_stopped.total_running_ms, cost: rT19B_stopped.total_estimated_labor_cost }
    );
    // Simulate NEW resume at 09:30 (backfills [09:00, 09:30] without shifting started_at 08:10), then new break [10:30, 10:45], finish 11:30
    await pool.query(
      `UPDATE downtime_intervals SET ended_at = $1::timestamptz, duration_ms = 1800000 WHERE session_id = $2 AND ended_at IS NULL`,
      [iso23(9, 30), sLegStop]
    );
    await pool.query(
      `INSERT INTO machine_session_pauses (session_id, pause_reason, started_at, ended_at, duration_ms, source)
       VALUES
         ($1, 'downtime', $2::timestamptz, $3::timestamptz, 1800000, 'resume_backfill'),
         ($1, 'break', $4::timestamptz, $5::timestamptz, 900000, 'stop_for_wait')`,
      [sLegStop, iso23(9, 0), iso23(9, 30), iso23(10, 30), iso23(10, 45)]
    );
    await pool.query(
      `UPDATE machine_sessions SET status = 'finished', stopped_at = NULL, stop_reason = NULL, resumed_at = $1::timestamptz, finished_at = $2::timestamptz WHERE id = $3`,
      [iso23(10, 45), iso23(11, 30), sLegStop]
    );
    const rT19B_after = (await M.req(`/api/tanks/${T19B.id}/report`)).data.team_production;
    const sT19B_start = (await pool.query(`SELECT started_at FROM machine_sessions WHERE id = $1`, [sLegStop])).rows[0].started_at;
    check(
      new Date(sT19B_start).toISOString() === iso23(8, 10) &&
        rT19B_after.total_running_ms === 155 * 60000 &&
        rT19B_after.total_labor_ms === 155 * 60000 &&
        approx(rT19B_after.total_estimated_labor_cost, 103.33),
      'T18B Stopped legacy session resumed, re-paused & finished under new code keeps started_at and computes 155m ($103.33)',
      { runMs: rT19B_after.total_running_ms, labMs: rT19B_after.total_labor_ms, cost: rT19B_after.total_estimated_labor_cost }
    );

    // 18C: Live HTTP endpoints against legacy running & already-stopped sessions (verifies real runtime transition)
    const T18C_run = await mkTank('T18CR');
    const T18C_stp = await mkTank('T18CS');
    const slugS = encodeURIComponent(mSimp.slug || mSimp.kiosk_slug);
    const KS_leg = new Client();
    await KS_leg.req(`/kiosk/machine/${slugS}`);
    const nowMs18 = Date.now();
    const sLiveLegRun = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T18C_run.id,
      startedAt: new Date(nowMs18 - 3 * 3600000).toISOString(), // shifted forward 1h by old code
      finishedAt: null,
      status: 'running',
    });
    await pool.query(`UPDATE machine_sessions SET resumed_at = $1::timestamptz WHERE id = $2`, [
      new Date(nowMs18 - 2 * 3600000).toISOString(),
      sLiveLegRun,
    ]);
    await pool.query(
      `INSERT INTO downtime_intervals
         (machine_id, tank_id, tank_number, session_id, team_id, piece_number, reason_code, started_at, ended_at, duration_ms, created_at)
       VALUES ($1,$2,$3,$4,$5,1,'MECH',$6::timestamptz,$7::timestamptz,3600000,$6::timestamptz)`,
      [
        mSimp.id,
        T18C_run.id,
        T18C_run.tank_number,
        sLiveLegRun,
        internalTeam.id,
        new Date(nowMs18 - 3 * 3600000).toISOString(),
        new Date(nowMs18 - 2 * 3600000).toISOString(),
      ]
    );
    await insertWorker({
      tankId: T18C_run.id,
      machineId: mSimp.id,
      emp: emp1,
      assignedAt: new Date(nowMs18 - 4 * 3600000).toISOString(),
      leftAt: null,
      sessionId: sLiveLegRun,
      rate: 40,
    });
    // Live pause -> resume -> downtime -> resume -> complete on legacy running session
    await KS_leg.json(`/api/kiosk/winding/action?machine=${slugS}`, 'POST', {
      action: 'scan',
      barcode: 'STOP:BREAK',
      tank_id: T18C_run.id,
      pending: { tank: T18C_run.tank_number, piece: 1 },
    });
    await KS_leg.json(`/api/kiosk/winding/action?machine=${slugS}`, 'POST', {
      action: 'scan',
      barcode: 'RESUME',
      tank_id: T18C_run.id,
      pending: { tank: T18C_run.tank_number, piece: 1 },
    });
    await KS_leg.json(`/api/kiosk/winding/action?machine=${slugS}`, 'POST', {
      action: 'scan',
      barcode: 'STOP:DOWNTIME',
      tank_id: T18C_run.id,
      pending: { tank: T18C_run.tank_number, piece: 1 },
      reason_code: 'MECH',
      reason_note: 'New post-deploy downtime',
    });
    await KS_leg.json(`/api/kiosk/winding/action?machine=${slugS}`, 'POST', {
      action: 'scan',
      barcode: 'RESUME',
      tank_id: T18C_run.id,
      pending: { tank: T18C_run.tank_number, piece: 1 },
    });
    await KS_leg.json(`/api/kiosk/winding/action?machine=${slugS}`, 'POST', {
      action: 'scan',
      barcode: 'PHASE:PIECE_COMPLETE',
      tank_id: T18C_run.id,
      pending: { tank: T18C_run.tank_number, piece: 1 },
    });
    const rLiveLegRun = (await M.req(`/api/tanks/${T18C_run.id}/report`)).data.team_production;
    const sLiveRunRow = (await pool.query(`SELECT started_at, status FROM machine_sessions WHERE id = $1`, [sLiveLegRun])).rows[0];
    const pLiveRunCount = (
      await pool.query(`SELECT COUNT(*)::int AS n FROM machine_session_pauses WHERE session_id = $1`, [sLiveLegRun])
    ).rows[0].n;
    check(
      sLiveRunRow.status === 'finished' &&
        Math.abs(new Date(sLiveRunRow.started_at).getTime() - (nowMs18 - 3 * 3600000)) < 1000 &&
        pLiveRunCount === 2 &&
        approx(rLiveLegRun.total_running_hours, 3, 0.05) &&
        approx(rLiveLegRun.total_labor_hours, 3, 0.05) &&
        approx(rLiveLegRun.total_estimated_labor_cost, 120, 2),
      'T18C Live HTTP pause/downtime/resume/finish on pre-deploy running session preserves shifted started_at and yields ~3h ($120), NOT 2h',
      { sLiveRunRow, pLiveRunCount, rLiveLegRun: { run: rLiveLegRun.total_running_hours, lab: rLiveLegRun.total_labor_hours, cost: rLiveLegRun.total_estimated_labor_cost } }
    );

    // Already-stopped legacy session on same simplified machine (0 pauses at deploy, old resumed downtime + open downtime at stop)
    const sLiveLegStp = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T18C_stp.id,
      startedAt: new Date(nowMs18 - 2 * 3600000).toISOString(),
      finishedAt: null,
      status: 'stopped',
    });
    await pool.query(
      `UPDATE machine_sessions SET stopped_at = $1::timestamptz, stop_reason = 'downtime', resumed_at = $2::timestamptz WHERE id = $3`,
      [new Date(nowMs18 - 30 * 60000).toISOString(), new Date(nowMs18 - 90 * 60000).toISOString(), sLiveLegStp]
    );
    await pool.query(
      `INSERT INTO downtime_intervals
         (machine_id, tank_id, tank_number, session_id, team_id, piece_number, reason_code, started_at, ended_at, duration_ms, created_at)
       VALUES
         ($1,$2,$3,$4,$5,1,'MECH',$6::timestamptz,$7::timestamptz,1800000,$6::timestamptz),
         ($1,$2,$3,$4,$5,1,'MECH',$8::timestamptz,NULL,NULL,$8::timestamptz)`,
      [
        mSimp.id,
        T18C_stp.id,
        T18C_stp.tank_number,
        sLiveLegStp,
        internalTeam.id,
        new Date(nowMs18 - 2 * 3600000).toISOString(),
        new Date(nowMs18 - 90 * 60000).toISOString(),
        new Date(nowMs18 - 30 * 60000).toISOString(),
      ]
    );
    await insertWorker({
      tankId: T18C_stp.id,
      machineId: mSimp.id,
      emp: emp2,
      assignedAt: new Date(nowMs18 - 2.5 * 3600000).toISOString(),
      leftAt: null,
      sessionId: sLiveLegStp,
      rate: 40,
    });
    await KS_leg.json(`/api/kiosk/winding/action?machine=${slugS}`, 'POST', {
      action: 'scan',
      barcode: 'RESUME',
      tank_id: T18C_stp.id,
      pending: { tank: T18C_stp.tank_number, piece: 1 },
    });
    await KS_leg.json(`/api/kiosk/winding/action?machine=${slugS}`, 'POST', {
      action: 'scan',
      barcode: 'STOP:LUNCH',
      tank_id: T18C_stp.id,
      pending: { tank: T18C_stp.tank_number, piece: 1 },
    });
    await KS_leg.json(`/api/kiosk/winding/action?machine=${slugS}`, 'POST', {
      action: 'scan',
      barcode: 'RESUME',
      tank_id: T18C_stp.id,
      pending: { tank: T18C_stp.tank_number, piece: 1 },
    });
    await KS_leg.json(`/api/kiosk/winding/action?machine=${slugS}`, 'POST', {
      action: 'scan',
      barcode: 'PHASE:PIECE_COMPLETE',
      tank_id: T18C_stp.id,
      pending: { tank: T18C_stp.tank_number, piece: 1 },
    });
    const rLiveLegStp = (await M.req(`/api/tanks/${T18C_stp.id}/report`)).data.team_production;
    const sLiveStpRow = (await pool.query(`SELECT started_at, status FROM machine_sessions WHERE id = $1`, [sLiveLegStp])).rows[0];
    const pLiveStpRows = (
      await pool.query(`SELECT pause_reason, source, ended_at FROM machine_session_pauses WHERE session_id = $1 ORDER BY id ASC`, [sLiveLegStp])
    ).rows;
    check(
      sLiveStpRow.status === 'finished' &&
        Math.abs(new Date(sLiveStpRow.started_at).getTime() - (nowMs18 - 2 * 3600000)) < 1000 &&
        pLiveStpRows.length === 2 &&
        pLiveStpRows[0].source === 'resume_backfill' &&
        pLiveStpRows.every((x) => x.ended_at != null) &&
        approx(rLiveLegStp.total_running_hours, 1.5, 0.05) &&
        approx(rLiveLegStp.total_labor_hours, 1.5, 0.05) &&
        approx(rLiveLegStp.total_estimated_labor_cost, 60, 2),
      'T18C Live HTTP resume/pause/finish on already-stopped legacy session backfills stop gap cleanly and yields ~1.5h ($60)',
      { sLiveStpRow, pLiveStpRows, rLiveLegStp: { run: rLiveLegStp.total_running_hours, lab: rLiveLegStp.total_labor_hours, cost: rLiveLegStp.total_estimated_labor_cost } }
    );

    // =========================================================================
    // TEST 19: Overlapping Corrected Labor Reconciliation (No New Double Counting)
    // =========================================================================
    const day24 = date2024(24);
    const iso24 = (h, m = 0) => iso2024(24, h, m);
    const T20A = await mkTank('T20A');
    const T20B = await mkTank('T20B');
    const s20A = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T20A.id,
      startedAt: iso24(8, 0),
      finishedAt: iso24(10, 0),
    });
    const s20B = await insertSession({
      machineId: mSimp2.id,
      teamId: internalTeam.id,
      tankId: T20B.id,
      startedAt: iso24(8, 0),
      finishedAt: iso24(10, 0),
    });
    await insertWorker({
      tankId: T20A.id,
      machineId: mSimp.id,
      emp: emp1,
      assignedAt: iso24(8, 0),
      leftAt: iso24(10, 0),
      sessionId: s20A,
      rate: 40,
    });
    await insertWorker({
      tankId: T20B.id,
      machineId: mSimp2.id,
      emp: emp1,
      assignedAt: iso24(8, 0),
      leftAt: iso24(10, 0),
      sessionId: s20B,
      rate: 40,
    });
    // Correct Tank A from 2h down to 1h 30m while Tank B remains concurrent 08:00-10:00 (2h)
    await M.json('/api/manager/labor-hour-corrections', 'POST', {
      source_kind: 'fab_session_employee',
      source_id: s20A,
      employee_id: emp1.id,
      duration_hours: 1,
      duration_minutes: 30,
      reason: 'Overlap correction validation',
    });
    const rr24 = (await M.req(`/api/manager/tank-labor-report?start=${day24}&end=${day24}`)).data;
    const u24 = await uni13.getEmployeeProductionLaborSummary(emp1.id, iso24(0, 0), iso24(23, 59), {
      closeMs: new Date(iso24(23, 59)).getTime(),
    });
    check(
      approx(rr24.totals.tank_attributed_total_labor_hours, 3.5) &&
        approx(rr24.totals.unique_labor_hours, 2) &&
        approx(rr24.totals.unique_labor_cost, 80) &&
        approx(rr24.totals.cross_tank_overlap_removed_ms / 3600000, 1.5) &&
        approx(u24.total_hours, 2) &&
        approx(u24.estimated_cost, 80),
      'T19 Overlapping corrected Tank A (1.5h) + uncorrected Tank B (2h) deduplicates cleanly to 2h ($80)',
      { totals: rr24.totals, u24 }
    );
    // Now also correct Tank B from 2h down to 1h 00m (both corrected within 08:00-10:00) -> Unique = max(1.5h, 1.0h) = 1.5h ($60)!
    await M.json('/api/manager/labor-hour-corrections', 'POST', {
      source_kind: 'fab_session_employee',
      source_id: s20B,
      employee_id: emp1.id,
      duration_hours: 1,
      duration_minutes: 0,
      reason: 'Second concurrent overlap correction',
    });
    const rr24Both = (await M.req(`/api/manager/tank-labor-report?start=${day24}&end=${day24}`)).data;
    check(
      approx(rr24Both.totals.tank_attributed_total_labor_hours, 2.5) &&
        approx(rr24Both.totals.unique_labor_hours, 1.5) &&
        approx(rr24Both.totals.unique_labor_cost, 60),
      'T19 Both concurrent tanks corrected (1.5h & 1.0h) deduplicate to 1.5h ($60), zero double-counting',
      rr24Both.totals
    );

    // Same-tank concurrent pieces with correction (Piece 1 corrected 2h->1.5h, Piece 2 concurrent uncorrected 2h -> 2h total, NOT 3.5h)
    const T20Same = await mkTank('T20SAME', 2);
    const sSame1 = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T20Same.id,
      pieceNumber: 1,
      startedAt: iso24(14, 0),
      finishedAt: iso24(16, 0),
    });
    const sSame2 = await insertSession({
      machineId: mSimp2.id,
      teamId: internalTeam.id,
      tankId: T20Same.id,
      pieceNumber: 2,
      startedAt: iso24(14, 0),
      finishedAt: iso24(16, 0),
    });
    await insertWorker({
      tankId: T20Same.id,
      machineId: mSimp.id,
      pieceNumber: 1,
      emp: emp2,
      assignedAt: iso24(14, 0),
      leftAt: iso24(16, 0),
      sessionId: sSame1,
      rate: 30,
    });
    await insertWorker({
      tankId: T20Same.id,
      machineId: mSimp2.id,
      pieceNumber: 2,
      emp: emp2,
      assignedAt: iso24(14, 0),
      leftAt: iso24(16, 0),
      sessionId: sSame2,
      rate: 30,
    });
    await M.json('/api/manager/labor-hour-corrections', 'POST', {
      source_kind: 'fab_session_employee',
      source_id: sSame1,
      employee_id: emp2.id,
      duration_hours: 1,
      duration_minutes: 30,
      reason: 'Same-tank piece overlap correction check',
    });
    const repSame = (await M.req(`/api/tanks/${T20Same.id}/report`)).data.team_production;
    check(
      approx(repSame.total_running_hours, 4) &&
        approx(repSame.total_labor_hours, 2) &&
        approx(repSame.total_estimated_labor_cost, 60),
      'T19 Same-tank concurrent pieces with correction (1.5h + 2h overlap) reconcile to 2h ($60), NOT 3.5h',
      { run: repSame.total_running_hours, lab: repSame.total_labor_hours, cost: repSame.total_estimated_labor_cost }
    );

    // Concurrent upward corrections on two tanks [17:00-18:00] (both corrected 1h -> 2h => unique 2h, NOT 3h)
    const day26 = date2024(26);
    const iso26 = (h, m = 0) => iso2024(26, h, m);
    const T20UpA = await mkTank('T20UPA');
    const T20UpB = await mkTank('T20UPB');
    const sUpA = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T20UpA.id,
      startedAt: iso26(8, 0),
      finishedAt: iso26(9, 0),
    });
    const sUpB = await insertSession({
      machineId: mSimp2.id,
      teamId: internalTeam.id,
      tankId: T20UpB.id,
      startedAt: iso26(8, 0),
      finishedAt: iso26(9, 0),
    });
    await insertWorker({
      tankId: T20UpA.id,
      machineId: mSimp.id,
      emp: emp1,
      assignedAt: iso26(8, 0),
      leftAt: iso26(9, 0),
      sessionId: sUpA,
      rate: 40,
    });
    await insertWorker({
      tankId: T20UpB.id,
      machineId: mSimp2.id,
      emp: emp1,
      assignedAt: iso26(8, 0),
      leftAt: iso26(9, 0),
      sessionId: sUpB,
      rate: 40,
    });
    await M.json('/api/manager/labor-hour-corrections', 'POST', {
      source_kind: 'fab_session_employee',
      source_id: sUpA,
      employee_id: emp1.id,
      duration_hours: 2,
      duration_minutes: 0,
      reason: 'Concurrent upward correction A',
    });
    await M.json('/api/manager/labor-hour-corrections', 'POST', {
      source_kind: 'fab_session_employee',
      source_id: sUpB,
      employee_id: emp1.id,
      duration_hours: 2,
      duration_minutes: 0,
      reason: 'Concurrent upward correction B',
    });
    const rrUp = (await M.req(`/api/manager/tank-labor-report?start=${day26}&end=${day26}`)).data;
    check(
      approx(rrUp.totals.tank_attributed_total_labor_hours, 4) &&
        approx(rrUp.totals.unique_labor_hours, 2) &&
        approx(rrUp.totals.unique_labor_cost, 80),
      'T19 Concurrent upward corrections (both 1h->2h on [08-09]) deduplicate to 2h ($80), NOT 3h or 4h',
      rrUp.totals
    );

    // =========================================================================
    // TEST 20: Waiting for Cure Exact Scenario (08-09 Tank A, 09-10 Cure+Tank B, 10-11 Tank A)
    // =========================================================================
    const day25 = date2024(25);
    const iso25 = (h, m = 0) => iso2024(25, h, m);
    const T21A = await mkTank('T21A');
    const T21B = await mkTank('T21B');
    const sCureA = await insertSession({
      machineId: mSimp.id,
      teamId: internalTeam.id,
      tankId: T21A.id,
      startedAt: iso25(8, 0),
      finishedAt: iso25(11, 0),
    });
    await pool.query(
      `INSERT INTO machine_session_pauses (session_id, pause_reason, started_at, ended_at, duration_ms, source)
       VALUES ($1, 'waiting_for_cure', $2::timestamptz, $3::timestamptz, 3600000, 'stop_for_wait')`,
      [sCureA, iso25(9, 0), iso25(10, 0)]
    );
    await insertWorker({
      tankId: T21A.id,
      machineId: mSimp.id,
      emp: emp1,
      assignedAt: iso25(8, 0),
      leftAt: iso25(11, 0),
      sessionId: sCureA,
      rate: 40,
    });
    const sCureB = await insertSession({
      machineId: mSimp2.id,
      teamId: internalTeam.id,
      tankId: T21B.id,
      startedAt: iso25(9, 0),
      finishedAt: iso25(10, 0),
    });
    await insertWorker({
      tankId: T21B.id,
      machineId: mSimp2.id,
      emp: emp1,
      assignedAt: iso25(9, 0),
      leftAt: iso25(10, 0),
      sessionId: sCureB,
      rate: 40,
    });
    const repCureA = (await M.req(`/api/tanks/${T21A.id}/report`)).data;
    const repCureB = (await M.req(`/api/tanks/${T21B.id}/report`)).data;
    const rrCure = (await M.req(`/api/manager/tank-labor-report?start=${day25}&end=${day25}`)).data;
    const csvCure = await M.req(`/api/summary/tank-labor.csv?start=${day25}&end=${day25}`);
    const pdfCure = await M.bin(`/api/summary/tank-labor.pdf?start=${day25}&end=${day25}`);
    const pdfTankACure = await M.bin(`/api/tanks/${T21A.id}/report.pdf`);
    const xlsxTankACure = await M.bin(`/api/tanks/${T21A.id}/report.xlsx`);
    const csvTankACure = await M.req(`/api/tanks/${T21A.id}/report.csv`);
    const uCure = await uni13.getEmployeeProductionLaborSummary(emp1.id, iso25(0, 0), iso25(23, 59), {
      closeMs: new Date(iso25(23, 59)).getTime(),
    });
    const lhcInst = createLaborHourCorrection(pool);
    const lhcCureA = await lhcInst.listRecordsByProduct({
      area: 'fab',
      product_number: T21A.tank_number,
    });
    const lhcCureB = await lhcInst.listRecordsByProduct({
      area: 'fab',
      product_number: T21B.tank_number,
    });
    const curePdfText = pdfText(pdfCure.buf);
    const cureTankAPdfText = pdfText(pdfTankACure.buf);
    const wbCureA = new ExcelJS.Workbook();
    await wbCureA.xlsx.load(xlsxTankACure.buf);
    const cureXlsxFabText = JSON.stringify(wbCureA.getWorksheet('FAB SHOP').getSheetValues());
    const rowCureA = rrCure.tanks.find((t) => Number(t.tank_id) === T21A.id);
    const rowCureB = rrCure.tanks.find((t) => Number(t.tank_id) === T21B.id);
    check(
      approx(repCureA.team_production.total_running_hours, 2) &&
        approx(repCureA.team_production.total_labor_hours, 2) &&
        approx(repCureA.team_production.total_estimated_labor_cost, 80) &&
        approx(repCureB.team_production.total_running_hours, 1) &&
        approx(repCureB.team_production.total_labor_hours, 1) &&
        approx(repCureB.team_production.total_estimated_labor_cost, 40) &&
        approx(rowCureA.fab_running_ms / 3600000, 2) &&
        approx(rowCureA.fab_labor_hours, 2) &&
        approx(rowCureB.fab_running_ms / 3600000, 1) &&
        approx(rowCureB.fab_labor_hours, 1) &&
        approx(rrCure.totals.unique_labor_hours, 3) &&
        approx(rrCure.totals.unique_labor_cost, 120) &&
        rrCure.totals.cross_tank_overlap_removed_ms === 0 &&
        approx(uCure.total_hours, 3) &&
        approx(uCure.estimated_cost, 120) &&
        lhcCureA.body.records[0].original_duration_ms === 2 * 3600000 &&
        lhcCureB.body.records[0].original_duration_ms === 1 * 3600000 &&
        csvCure.text.includes('3h 0m') &&
        csvCure.text.includes('$120.00') &&
        curePdfText.includes('$120.00') &&
        csvTankACure.text.includes('2h 0m') &&
        cureTankAPdfText.includes('$80.00') &&
        cureXlsxFabText.includes('2h 0m'),
      'T20 Waiting for Cure exact scenario (Tank A=2h/$80, Tank B=1h/$40, Unique=3h/$120) across all APIs & exports',
      {
        aRun: repCureA.team_production.total_running_hours,
        aLab: repCureA.team_production.total_labor_hours,
        bRun: repCureB.team_production.total_running_hours,
        bLab: repCureB.team_production.total_labor_hours,
        rrTotals: rrCure.totals,
        uCure,
      }
    );

    // =========================================================================
    // TEST 21: Schema Safety (Concurrent Idempotent Startup Init)
    // =========================================================================
    const { ensureMachineSessionPausesSchema, machineSessionPausesSchemaPresent } = require('./schema-migrate');
    const concResults = await Promise.all(
      Array.from({ length: 5 }, async () => {
        const c = await pool.connect();
        try {
          return await ensureMachineSessionPausesSchema(c, { log() {}, warn() {}, error() {} });
        } finally {
          c.release();
        }
      })
    );
    const { rows: colTypes } = await pool.query(
      `SELECT column_name, data_type
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'machine_session_pauses'
       ORDER BY ordinal_position`
    );
    const typeMap = Object.fromEntries(colTypes.map((r) => [r.column_name, r.data_type]));
    check(
      concResults.every((r) => r && r.ok) &&
        (await machineSessionPausesSchemaPresent(pool)) &&
        typeMap.session_id === 'bigint' &&
        typeMap.started_at === 'timestamp with time zone' &&
        typeMap.ended_at === 'timestamp with time zone' &&
        typeMap.duration_ms === 'bigint',
      'T21 machine_session_pauses schema concurrent initialization idempotent & PostgreSQL types verified',
      { concResults, typeMap }
    );

    console.log(`\nREGRESSION SUMMARY: passed=${passed} failed=${failed}`);
  } finally {
    // Cleanup synthetic test records completely
    if (created.employees.length) {
      await pool.query(`DELETE FROM labor_hour_corrections WHERE employee_id = ANY($1::bigint[])`, [created.employees]).catch(() => {});
      await pool.query(`DELETE FROM scan_logs WHERE employee_id = ANY($1::bigint[])`, [created.employees]).catch(() => {});
      await pool.query(`DELETE FROM fab_tank_workers WHERE employee_id = ANY($1::bigint[])`, [created.employees]).catch(() => {});
      await pool.query(`DELETE FROM employee_team_memberships WHERE employee_id = ANY($1::bigint[])`, [created.employees]).catch(() => {});
      await pool.query(`DELETE FROM session_team_members WHERE employee_id = ANY($1::bigint[])`, [created.employees]).catch(() => {});
      await pool.query(`DELETE FROM employee_shops WHERE employee_id = ANY($1::bigint[])`, [created.employees]).catch(() => {});
    }
    if (created.tanks.length) {
      await pool.query(`DELETE FROM downtime_intervals WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
      await pool.query(`DELETE FROM production_notes WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
      await pool.query(`DELETE FROM part_complete_events WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
    }
    if (created.installations.length) {
      await pool.query(`DELETE FROM dome_installations WHERE id = ANY($1::bigint[])`, [created.installations]).catch(() => {});
    }
    if (created.domes.length) {
      await pool.query(`DELETE FROM dome_events WHERE dome_id = ANY($1::bigint[])`, [created.domes]).catch(() => {});
      await pool.query(`DELETE FROM domes WHERE id = ANY($1::bigint[])`, [created.domes]).catch(() => {});
    }
    if (created.tanks.length) {
      const sids = (
        await pool
          .query(`SELECT id FROM machine_sessions WHERE tank_id = ANY($1::bigint[])`, [created.tanks])
          .catch(() => ({ rows: [] }))
      ).rows.map((r) => Number(r.id));
      const allSids = [...new Set([...created.sessions, ...sids])];
      if (allSids.length) {
        await pool.query(`DELETE FROM machine_session_pauses WHERE session_id = ANY($1::bigint[])`, [allSids]).catch(() => {});
        await pool.query(`DELETE FROM session_team_members WHERE session_id = ANY($1::bigint[])`, [allSids]).catch(() => {});
        await pool.query(`DELETE FROM machine_sessions WHERE id = ANY($1::bigint[])`, [allSids]).catch(() => {});
      }
      await pool.query(`DELETE FROM tank_pieces WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
      await pool.query(`DELETE FROM tanks WHERE id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
    }
    if (created.machines.length) {
      await pool.query(`DELETE FROM machine_assignments WHERE machine_id = ANY($1::bigint[])`, [created.machines]).catch(() => {});
      await pool.query(`DELETE FROM machines WHERE id = ANY($1::bigint[])`, [created.machines]).catch(() => {});
    }
    if (created.teams.length) {
      await pool.query(`DELETE FROM teams WHERE id = ANY($1::bigint[])`, [created.teams]).catch(() => {});
    }
    if (created.employees.length) {
      await pool.query(`DELETE FROM employees WHERE id = ANY($1::bigint[])`, [created.employees]).catch(() => {});
    }
    await closePool();
  }

  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
