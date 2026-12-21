'use strict';

/**
 * Production Planning Export regression + Phase 2.1 QA/QC notes validation.
 * Local DB only. Creates/deletes ZZPLAN_* synthetic fixtures.
 */
const fs = require('fs');
const path = require('path');
process.chdir(path.join(__dirname, '..'));
require('./load-env');
const { Pool } = require('pg');
const { parseDatabaseUrl, isLocalHost, isNeonUrl } = require('./db-config');
const { createProductionPlanningExport } = require('./production-planning-export');

const BASE = process.env.PLANNING_EXPORT_BASE_URL || 'http://127.0.0.1:3000';
const PW = process.env.DEFAULT_MANAGER_PASSWORD || 'manager123';
const stamp = String(Date.now()).slice(-7);
const OUT_DIR = path.join(process.env.TEMP || process.env.TMP || 'C:/Users/POS/AppData/Local/Temp', 'planning-export');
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
      /* csv or html */
    }
    return { status: r.status, data, text, headers: r.headers };
  }
  json(p, m, b) {
    return this.req(p, { method: m, body: b ? JSON.stringify(b) : undefined });
  }
}

const log = [];
const ok = (c, n, d) => {
  log.push({ ok: !!c, n, d });
  console.log((c ? 'PASS ' : 'FAIL ') + n, d ? JSON.stringify(d).slice(0, 280) : '');
};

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

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const pool = new Pool({ connectionString: raw });
  const M = new Client();
  const created = {
    tanks: [],
    employees: [],
    sessions: [],
    stm: [],
    alerts: [],
    notes: [],
    stageSessions: [],
    attempts: [],
  };

  try {
    const html = fs.readFileSync(path.join(process.cwd(), 'public/manager.html'), 'utf8');
    const js = fs.readFileSync(path.join(process.cwd(), 'public/manager.js'), 'utf8');
    ok(
      html.includes('Production Planning Export') &&
        html.includes('associated QA/QC notes') &&
        html.includes('Export Combined CSV') &&
        html.includes('manager.js?v=51'),
      'Manager page mentions QA/QC notes, Combined CSV, and cache-bust v51'
    );
    ok(
      js.includes('exportProductionPlanningCsv') && js.includes('/api/manager/production-planning-export.csv'),
      'Manager JS wiring for planning export'
    );

    const unauth = await M.req('/api/manager/production-planning-export?start=2026-12-01&end=2026-12-09');
    ok(unauth.status === 401, 'Manager auth required for planning export');

    const login = await M.json('/api/auth/login', 'POST', { username: 'manager', password: PW });
    ok(login.data && login.data.ok, 'Manager login');

    const machine = (await pool.query(`SELECT id,name FROM machines WHERE active=1 ORDER BY id LIMIT 1`)).rows[0];
    const team = (await pool.query(`SELECT id,name,barcode FROM teams ORDER BY id LIMIT 1`)).rows[0];
    if (!machine || !team) throw new Error('Need at least one machine and team in local DB');

    const mkEmp = async (tag) => {
      const r = await M.json('/api/employees', 'POST', {
        code: `ZZPLN_${tag}_${stamp}`,
        name: `ZZPLN ${tag} ${stamp}`,
        hourly_rate: 30,
        shops: ['Fabrication'],
      });
      const id = Number(r.data.employee.id);
      created.employees.push(id);
      return id;
    };
    const e1 = await mkEmp('E1');
    const e2 = await mkEmp('E2');
    const e3 = await mkEmp('E3');
    const e4 = await mkEmp('E4');
    const e5 = await mkEmp('E5');

    const mkTank = async (tag, pieces = 1, requiresTest = true, opts = {}) => {
      const r = await M.json('/api/tanks', 'POST', {
        tank_number: `ZZPLAN-${tag}-${stamp}`,
        piece_count: pieces,
        requires_test: requiresTest,
        customer: opts.customer != null ? opts.customer : '=FTS Import',
        model: opts.model != null ? opts.model : '+ModelX',
      });
      const id = Number(r.data.tank.id);
      created.tanks.push(id);
      return { id, tank_number: r.data.tank.tank_number, demo: !!opts.demo };
    };

    // Customer-demo fixtures use realistic names (no security payloads).
    const demo = { demo: true, customer: 'Midwest Municipal Water', model: 'FTS-48-DW' };
    const tNotStarted = await mkTank('NS', 1, true, demo);
    const tRun = await mkTank('RUN', 2, true, { demo: true, customer: 'River Bend Coop', model: 'FTS-36-DW' });
    const tPause = await mkTank('PAUSE', 1, true, { demo: true, customer: 'Prairie Ag Supply', model: 'FTS-30-AG' });
    const tReadyAsm = await mkTank('READYASM', 2, true, { demo: true, customer: 'Northlake Utilities', model: 'FTS-48-DW' });
    const tAsmNoLabor = await mkTank('ASMCONF', 1, true, { demo: true, customer: 'Cedar Creek Farms', model: 'FTS-24-AG' });
    const tAsmDoneTestActive = await mkTank('ASMTEST', 1, true, {
      demo: true,
      customer: 'Lakeside Public Works',
      model: 'FTS-42-DW',
    });
    const tOptTest = await mkTank('OPTTEST', 1, false, { demo: true, customer: 'Summit Fire Protection', model: 'FTS-20-FP' });
    const tQaPending = await mkTank('QAPEND', 2, true, { demo: true, customer: 'Highland Water District', model: 'FTS-48-DW' });
    const tComplete = await mkTank('COMPLETE', 2, true, {
      demo: true,
      customer: 'City of Clearwater',
      model: 'FTS-60-DW',
    });
    const tLong = await mkTank('LONG', 2, true, { demo: true, customer: 'Valley Dairy Co-op', model: 'FTS-36-AG' });
    const tQaMulti = await mkTank('QAMULTI', 2, true, { demo: true, customer: 'Blue Ridge Resorts', model: 'FTS-48-DW' });
    const tCorrDone = await mkTank('CORRDONE', 2, true, {
      demo: true,
      customer: 'Heartland Ethanol',
      model: 'FTS-54-IND',
    });

    // Regression-only fixtures (may include security payloads / incomplete lifecycle data).
    const tArchived = await mkTank('ARCH', 1, true);
    const tFinishedMissing = await mkTank('FINMISS', 1, true);
    const tLegacyAsm = await mkTank('LEGACYASM', 1, true);
    const tOldActive = await mkTank('OLD', 1, true);
    const tMultiLabor = await mkTank('MULTILAB', 1, true);
    const tMixed = await mkTank('MIX', 2, true);
    const tQaNotes = await mkTank('QANOTES', 2, true); // includes =HYPERLINK security payload

    const now = new Date();
    const iso = (d) => new Date(d).toISOString();
    const hAgo = (h) => new Date(now.getTime() - h * 3600000);

    const insSession = async ({
      tank,
      piece,
      status = 'running',
      stopReason = null,
      activity = 'SPACER_GLASS',
      start,
      stop,
      finish,
    }) => {
      const q = await pool.query(
        `INSERT INTO machine_sessions
           (machine_id, team_id, tank_id, piece_number, activity_code, activity_name, status, stop_reason,
            started_at, stopped_at, finished_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz,$10::timestamptz,$11::timestamptz,NOW(),NOW())
         RETURNING id`,
        [
          machine.id,
          team.id,
          tank.id,
          piece,
          activity,
          activity,
          status,
          stopReason,
          iso(start),
          stop ? iso(stop) : null,
          finish ? iso(finish) : null,
        ]
      );
      const sid = Number(q.rows[0].id);
      created.sessions.push(sid);
      return sid;
    };

    const addSTM = async (sessionId, empId) => {
      const q = await pool.query(
        `INSERT INTO session_team_members (session_id, employee_id, employee_code, employee_name, hourly_rate, created_at)
         SELECT $1,e.id,e.code,e.name,e.hourly_rate,NOW() FROM employees e WHERE e.id=$2 RETURNING id`,
        [sessionId, empId]
      );
      if (q.rows[0]) created.stm.push(Number(q.rows[0].id));
    };

    // running
    const sRun = await insSession({ tank: tRun, piece: 1, status: 'running', start: hAgo(3) });
    await addSTM(sRun, e1);

    // paused
    const sPause = await insSession({
      tank: tPause,
      piece: 1,
      status: 'stopped',
      stopReason: 'lunch',
      start: hAgo(6),
      stop: hAgo(1),
    });
    await addSTM(sPause, e2);

    // ready for assembly
    await pool.query(`UPDATE tanks SET status='ready_for_assembly', fab_completed_at=$2::timestamptz, first_scanned_at=$3::timestamptz WHERE id=$1`, [
      tReadyAsm.id,
      iso(hAgo(48)),
      iso(hAgo(72)),
    ]);
    await pool.query(`UPDATE tank_pieces SET status='completed', completed_at=$2::timestamptz WHERE tank_id=$1`, [
      tReadyAsm.id,
      iso(hAgo(48)),
    ]);

    // assembly confirmed without labor
    await pool.query(`UPDATE tanks SET status='assembly_in_progress', assembly_started_at=$2::timestamptz WHERE id=$1`, [
      tAsmNoLabor.id,
      iso(hAgo(10)),
    ]);

    // assembly finished while testing active
    await pool.query(
      `UPDATE tanks SET status='testing_in_progress', assembly_started_at=$2::timestamptz, assembly_completed_at=$3::timestamptz,
              testing_started_at=$4::timestamptz, first_scanned_at=$5::timestamptz, fab_completed_at=$3::timestamptz WHERE id=$1`,
      [tAsmDoneTestActive.id, iso(hAgo(40)), iso(hAgo(20)), iso(hAgo(5)), iso(hAgo(50))]
    );
    await pool.query(`UPDATE tank_pieces SET status='completed', completed_at=$2::timestamptz WHERE tank_id=$1`, [
      tAsmDoneTestActive.id,
      iso(hAgo(30)),
    ]);
    const ta = await pool.query(
      `INSERT INTO test_attempts (tank_id, machine_id, test_type, attempt_status, attempted_at, started_at, created_at)
       VALUES ($1,$2,'VACUUM','in_progress',$3::timestamptz,$3::timestamptz,NOW()) RETURNING id`,
      [tAsmDoneTestActive.id, machine.id, iso(hAgo(5))]
    );
    created.attempts.push(Number(ta.rows[0].id));

    // optional testing (FAB finished; Testing not required)
    await pool.query(
      `UPDATE tanks SET status='ready_for_qa', requires_test=false, first_scanned_at=$2::timestamptz, fab_completed_at=$3::timestamptz WHERE id=$1`,
      [tOptTest.id, iso(hAgo(24)), iso(hAgo(12))]
    );
    await pool.query(`UPDATE tank_pieces SET status='completed', completed_at=$2::timestamptz WHERE tank_id=$1`, [
      tOptTest.id,
      iso(hAgo(12)),
    ]);

    // QA pending / correction open
    await pool.query(
      `UPDATE tanks SET status='qa_failed', qa_started_at=$2::timestamptz, qa_result='FAIL', qa_failure_note=$3, first_scanned_at=$2::timestamptz WHERE id=$1`,
      [tQaPending.id, iso(hAgo(8)), 'Overall QA fail — leak path']
    );
    const alertOpen = await pool.query(
      `INSERT INTO alert_events
         (machine_id, team_id, tank_id, alert_type, alert_code, status, reported_at, notes, piece_number, created_at)
       VALUES ($1,$2,$3,'qa_qc','ALERT:QA_QC','open',$4::timestamptz,$5,1,NOW()) RETURNING id`,
      [machine.id, team.id, tQaPending.id, iso(hAgo(7)), 'Piece 1 surface defect identified.']
    );
    created.alerts.push(Number(alertOpen.rows[0].id));
    const noteCorr = await pool.query(
      `INSERT INTO production_notes (note_type, body, tank_id, tank_number, piece_number, created_at)
       VALUES ('correction',$2,$1,$3,2,NOW()) RETURNING id`,
      [tQaPending.id, 'Pieza 2: corrección de laminación requerida.', tQaPending.tank_number]
    );
    created.notes.push(Number(noteCorr.rows[0].id));

    // incomplete archived fixture (regression only — missing assembly/testing timestamps)
    await pool.query(
      `UPDATE tanks SET status='archived', completed_at=$2::timestamptz, fab_completed_at=$2::timestamptz, qa_result='PASS', qa_completed_at=$2::timestamptz WHERE id=$1`,
      [tArchived.id, iso(hAgo(5))]
    );
    await pool.query(`UPDATE tank_pieces SET status='completed', completed_at=$2::timestamptz WHERE tank_id=$1`, [
      tArchived.id,
      iso(hAgo(5)),
    ]);

    // Clean fully completed customer-demo tank (no review flags).
    await pool.query(
      `UPDATE tanks SET
         status='archived',
         first_scanned_at=$2::timestamptz,
         fab_completed_at=$3::timestamptz,
         assembly_started_at=$4::timestamptz,
         assembly_completed_at=$5::timestamptz,
         testing_started_at=$6::timestamptz,
         testing_completed_at=$7::timestamptz,
         qa_started_at=$8::timestamptz,
         qa_completed_at=$9::timestamptz,
         qa_result='PASS',
         completed_at=$10::timestamptz,
         requires_test=true
       WHERE id=$1`,
      [
        tComplete.id,
        iso(hAgo(120)),
        iso(hAgo(96)),
        iso(hAgo(90)),
        iso(hAgo(72)),
        iso(hAgo(60)),
        iso(hAgo(48)),
        iso(hAgo(36)),
        iso(hAgo(24)),
        iso(hAgo(24)),
      ]
    );
    await pool.query(`UPDATE tank_pieces SET status='completed', completed_at=$2::timestamptz WHERE tank_id=$1`, [
      tComplete.id,
      iso(hAgo(96)),
    ]);
    const sComplete = await insSession({
      tank: tComplete,
      piece: 1,
      status: 'finished',
      start: hAgo(110),
      finish: hAgo(100),
    });
    await addSTM(sComplete, e1);
    const completeAlert = await pool.query(
      `INSERT INTO alert_events
         (machine_id, team_id, tank_id, alert_type, alert_code, status, reported_at, resolved_at, notes, resolution_note, piece_number, created_at)
       VALUES ($1,$2,$3,'qa_qc','ALERT:QA_QC','resolved',$4::timestamptz,$5::timestamptz,$6,$7,1,NOW()) RETURNING id`,
      [
        machine.id,
        team.id,
        tComplete.id,
        iso(hAgo(40)),
        iso(hAgo(38)),
        'Minor gelcoat void on Piece 1.',
        'Filled, sanded, and accepted during QA.',
      ]
    );
    created.alerts.push(Number(completeAlert.rows[0].id));

    // finished missing completed_at
    await pool.query(
      `UPDATE tanks SET status='archived', completed_at=NULL, fab_completed_at=$2::timestamptz, qa_result='PASS', qa_completed_at=$2::timestamptz WHERE id=$1`,
      [tFinishedMissing.id, iso(hAgo(6))]
    );

    // legacy: assembly finished, no first_scanned_at (previous NOT_STARTED bug)
    await pool.query(
      `UPDATE tanks SET status='ready_for_testing', first_scanned_at=NULL, assembly_started_at=$2::timestamptz, assembly_completed_at=$3::timestamptz WHERE id=$1`,
      [tLegacyAsm.id, iso(hAgo(30)), iso(hAgo(20))]
    );

    // older unfinished active
    await pool.query(`UPDATE tanks SET status='active', first_scanned_at=$2::timestamptz, updated_at=$3::timestamptz WHERE id=$1`, [
      tOldActive.id,
      iso(hAgo(24 * 40)),
      iso(hAgo(24 * 40)),
    ]);

    // long historical session ~116.49h (review flag demo)
    const longStart = hAgo(24 * 6 + 20.49);
    const longEnd = hAgo(24 * 2);
    await pool.query(`UPDATE tanks SET status='active', first_scanned_at=$2::timestamptz WHERE id=$1`, [
      tLong.id,
      iso(longStart),
    ]);
    const sLong = await insSession({
      tank: tLong,
      piece: 2,
      status: 'finished',
      activity: 'SPACER_GLASS',
      start: longStart,
      finish: longEnd,
    });
    await addSTM(sLong, e1);
    await addSTM(sLong, e2);
    await addSTM(sLong, e3);

    // Legitimate multi-employee labor > 48h combined via sequential (non-overlapping) sessions.
    // Each session is 12h; five employees => ~60h labor; no individual session exceeds 48h.
    const multiEmps = [e1, e2, e3, e4, e5];
    for (let i = 0; i < multiEmps.length; i += 1) {
      const endH = 2 + i * 12;
      const startH = endH + 12;
      const s = await insSession({
        tank: tMultiLabor,
        piece: 1,
        status: 'finished',
        start: hAgo(startH),
        finish: hAgo(endH),
      });
      await addSTM(s, multiEmps[i]);
    }

    // mixed workflow
    const sM1 = await insSession({
      tank: tMixed,
      piece: 1,
      status: 'finished',
      activity: 'MAT_CHOP',
      start: hAgo(30),
      finish: hAgo(28),
    });
    const sM2 = await insSession({
      tank: tMixed,
      piece: 1,
      status: 'finished',
      activity: 'FAB_PRODUCTION',
      start: hAgo(27),
      finish: hAgo(25),
    });
    await addSTM(sM1, e1);
    await addSTM(sM2, e1);

    // Customer-demo multi-piece QA notes (clean text only — no security payloads).
    await pool.query(`UPDATE tanks SET status='active', first_scanned_at=$2::timestamptz WHERE id=$1`, [
      tQaMulti.id,
      iso(hAgo(50)),
    ]);
    const alertMulti1 = await pool.query(
      `INSERT INTO alert_events
         (machine_id, team_id, tank_id, alert_type, alert_code, status, reported_at, resolved_at, notes, resolution_note, piece_number, created_at)
       VALUES ($1,$2,$3,'qa_qc','ALERT:QA_QC','resolved',$4::timestamptz,$5::timestamptz,$6,$7,1,NOW()) RETURNING id`,
      [
        machine.id,
        team.id,
        tQaMulti.id,
        iso(hAgo(40)),
        iso(hAgo(30)),
        'Surface defect, "pinholes", and wrinkles on Piece 1.',
        'Sand and re-coat completed.',
      ]
    );
    created.alerts.push(Number(alertMulti1.rows[0].id));
    const alertMulti2 = await pool.query(
      `INSERT INTO alert_events
         (machine_id, team_id, tank_id, alert_type, alert_code, status, reported_at, notes, piece_number, created_at)
       VALUES ($1,$2,$3,'qa_qc','ALERT:QA_QC','open',$4::timestamptz,$5,2,NOW()) RETURNING id`,
      [
        machine.id,
        team.id,
        tQaMulti.id,
        iso(hAgo(4)),
        'Lamination issue on Piece 2 requires correction.',
      ]
    );
    created.alerts.push(Number(alertMulti2.rows[0].id));
    const noteMulti = await pool.query(
      `INSERT INTO production_notes (note_type, body, tank_id, tank_number, piece_number, created_at)
       VALUES ('quality',$2,$1,$3,1,$4::timestamptz) RETURNING id`,
      [tQaMulti.id, 'Piece 1 quality hold noted during visual inspection.', tQaMulti.tank_number, iso(hAgo(35))]
    );
    created.notes.push(Number(noteMulti.rows[0].id));

    // Mid-lifecycle correction completed (alerts closed, final QA pass not yet recorded).
    await pool.query(
      `UPDATE tanks SET status='ready_for_assembly', fab_completed_at=$2::timestamptz, first_scanned_at=$3::timestamptz WHERE id=$1`,
      [tCorrDone.id, iso(hAgo(24)), iso(hAgo(72))]
    );
    await pool.query(`UPDATE tank_pieces SET status='completed', completed_at=$2::timestamptz WHERE tank_id=$1`, [
      tCorrDone.id,
      iso(hAgo(24)),
    ]);
    const sCorr = await insSession({
      tank: tCorrDone,
      piece: 1,
      status: 'finished',
      start: hAgo(70),
      finish: hAgo(60),
    });
    await addSTM(sCorr, e2);
    const corrAlert = await pool.query(
      `INSERT INTO alert_events
         (machine_id, team_id, tank_id, alert_type, alert_code, status, reported_at, resolved_at, notes, resolution_note, piece_number, created_at)
       VALUES ($1,$2,$3,'qa_qc','ALERT:QA_QC','resolved',$4::timestamptz,$5::timestamptz,$6,$7,2,NOW()) RETURNING id`,
      [
        machine.id,
        team.id,
        tCorrDone.id,
        iso(hAgo(50)),
        iso(hAgo(45)),
        'Piece 2 gelcoat thin area.',
        'Touched up and accepted by FAB lead.',
      ]
    );
    created.alerts.push(Number(corrAlert.rows[0].id));

    // Regression-only QA notes tank (keeps spreadsheet formula injection payload).
    const alert1 = await pool.query(
      `INSERT INTO alert_events
         (machine_id, team_id, tank_id, alert_type, alert_code, status, reported_at, resolved_at, notes, resolution_note, piece_number, created_at)
       VALUES ($1,$2,$3,'qa_qc','ALERT:QA_QC','resolved',$4::timestamptz,$5::timestamptz,$6,$7,1,NOW()) RETURNING id`,
      [
        machine.id,
        team.id,
        tQaNotes.id,
        iso(hAgo(40)),
        iso(hAgo(30)),
        'Surface defect, "pinholes", and wrinkles.',
        'Sand and re-coat completed.',
      ]
    );
    created.alerts.push(Number(alert1.rows[0].id));
    const alert2 = await pool.query(
      `INSERT INTO alert_events
         (machine_id, team_id, tank_id, alert_type, alert_code, status, reported_at, notes, piece_number, created_at)
       VALUES ($1,$2,$3,'qa_qc','ALERT:QA_QC','open',$4::timestamptz,$5,2,NOW()) RETURNING id`,
      [machine.id, team.id, tQaNotes.id, iso(hAgo(4)), 'Lamination issue requires correction.\nSecond line detail.']
    );
    created.alerts.push(Number(alert2.rows[0].id));
    const qn = await pool.query(
      `INSERT INTO production_notes (note_type, body, tank_id, tank_number, piece_number, created_at)
       VALUES ('quality',$2,$1,$3,1,$4::timestamptz) RETURNING id`,
      [tQaNotes.id, '=HYPERLINK("http://evil") spoof', tQaNotes.tank_number, iso(hAgo(35))]
    );
    created.notes.push(Number(qn.rows[0].id));
    const attemptFail = await pool.query(
      `INSERT INTO test_attempts
         (tank_id, machine_id, test_type, result, attempt_status, failure_note, attempted_at, completed_at, created_at)
       VALUES ($1,$2,'VACUUM','FAIL','failed',$3,$4::timestamptz,$4::timestamptz,NOW()) RETURNING id`,
      [tQaNotes.id, machine.id, 'Vacuum drop 2.5 inHg', iso(hAgo(15))]
    );
    created.attempts.push(Number(attemptFail.rows[0].id));

    const start = new Date(now.getTime() - 10 * 24 * 3600000).toISOString().slice(0, 10);
    const end = now.toISOString().slice(0, 10);

    const json = await M.req(`/api/manager/production-planning-export?start=${start}&end=${end}&scope=date_range`);
    ok(json.status === 200 && json.data && json.data.ok, 'Planning export JSON endpoint', {
      rowCount: json.data && json.data.rows && json.data.rows.length,
      schema: json.data && json.data.schema_version,
    });
    ok(json.data && json.data.schema_version === 'planning_export_v1.1', 'Schema version planning_export_v1.1');

    const rows = (json.data && json.data.rows) || [];
    const byTank = new Map(rows.map((r) => [r.tank_number, r]));

    ok(byTank.has(tNotStarted.tank_number), 'Not-started tank included (active)');
    ok(byTank.get(tNotStarted.tank_number).production_status === 'NOT_STARTED', 'Not-started production status');
    ok(byTank.get(tRun.tank_number).production_status === 'STARTED', 'Running tank STARTED');
    ok(byTank.get(tPause.tank_number).production_status === 'PAUSED', 'Paused tank PAUSED');
    ok(
      byTank.get(tReadyAsm.tank_number).fab_status === 'FINISHED' &&
        byTank.get(tReadyAsm.tank_number).assembly_status === 'NOT_STARTED',
      'Ready-for-assembly mapping'
    );
    ok(
      byTank.get(tAsmNoLabor.tank_number).assembly_status === 'STARTED' &&
        Number(byTank.get(tAsmNoLabor.tank_number).assembly_duration_hours) > 0,
      'Assembly confirmed without labor has duration'
    );
    ok(
      byTank.get(tAsmDoneTestActive.tank_number).assembly_status === 'FINISHED' &&
        byTank.get(tAsmDoneTestActive.tank_number).testing_status === 'STARTED',
      'Assembly finished while Testing active'
    );
    ok(
      byTank.get(tOptTest.tank_number).testing_required === 'FALSE' &&
        byTank.get(tOptTest.tank_number).testing_status === 'NOT_REQUIRED',
      'Optional testing not required'
    );
    ok(byTank.get(tArchived.tank_number).production_status === 'FINISHED', 'Archived finished');
    ok(byTank.has(tOldActive.tank_number), 'Older unfinished active included');

    const rComplete = byTank.get(tComplete.tank_number) || {};
    ok(
      rComplete.production_status === 'FINISHED' &&
        rComplete.fab_status === 'FINISHED' &&
        rComplete.assembly_status === 'FINISHED' &&
        rComplete.testing_status === 'FINISHED' &&
        rComplete.qa_qc_status === 'FINISHED' &&
        !!rComplete.tank_finished_at &&
        !!rComplete.fab_finished_at &&
        !!rComplete.assembly_finished_at &&
        !!rComplete.testing_finished_at &&
        !!rComplete.qa_qc_finished_at &&
        rComplete.data_review_required === 'FALSE' &&
        !rComplete.data_review_flags,
      'Clean completed demo tank has full timestamps and no review flags',
      {
        production: rComplete.production_status,
        flags: rComplete.data_review_flags,
        finishedAt: rComplete.tank_finished_at,
        correction: rComplete.qa_qc_correction_status,
      }
    );
    ok(rComplete.qa_qc_correction_status === 'RESOLVED', 'Completed tank with closed alerts + QA pass => RESOLVED', {
      status: rComplete.qa_qc_correction_status,
    });

    const rCorrDone = byTank.get(tCorrDone.tank_number) || {};
    ok(
      rCorrDone.qa_qc_correction_status === 'CORRECTION_COMPLETED' &&
        Number(rCorrDone.qa_qc_issue_count) === 1 &&
        Number(rCorrDone.qa_qc_open_issues) === 0,
      'Mid-lifecycle closed alerts without QA pass => CORRECTION_COMPLETED',
      {
        status: rCorrDone.qa_qc_correction_status,
        issues: rCorrDone.qa_qc_issue_count,
        open: rCorrDone.qa_qc_open_issues,
      }
    );

    // Confirmed bug fix: assembly finished without first_scanned_at must NOT be NOT_STARTED
    const legacy = byTank.get(tLegacyAsm.tank_number) || {};
    ok(
      legacy.assembly_status === 'FINISHED' && legacy.production_status === 'STARTED',
      'Legacy assembly-finished without FAB scan maps Production Status STARTED',
      { production: legacy.production_status, assembly: legacy.assembly_status }
    );

    const finMiss = byTank.get(tFinishedMissing.tank_number) || {};
    ok(
      finMiss.production_status === 'FINISHED' && !finMiss.tank_finished_at,
      'Finished missing completed_at keeps FINISHED with blank Tank Finished At',
      { status: finMiss.production_status, finishedAt: finMiss.tank_finished_at }
    );
    ok(
      String(finMiss.data_review_flags || '').includes('MISSING_COMPLETION_TIMESTAMP'),
      'Missing completion timestamp flagged',
      { flags: finMiss.data_review_flags }
    );

    const rLong = byTank.get(tLong.tank_number) || {};
    ok(Number(rLong.longest_session_hours) >= 110, 'Long session hours captured', {
      longest: rLong.longest_session_hours,
    });
    ok(String(rLong.data_review_flags || '').includes('LONG_RUNNING_SESSION'), 'Long session flagged');

    const rMulti = byTank.get(tMultiLabor.tank_number) || {};
    ok(
      Number(rMulti.total_labor_hours) > 40 && !String(rMulti.data_review_flags || '').includes('LONG_RUNNING_SESSION'),
      'Combined multi-employee labor >48h does not auto-flag LONG_RUNNING_SESSION',
      { total: rMulti.total_labor_hours, flags: rMulti.data_review_flags, longest: rMulti.longest_session_hours }
    );

    const rQa = byTank.get(tQaMulti.tank_number) || {};
    ok(String(rQa.qa_qc_notes || '').includes('[Piece 1'), 'QA notes include Piece 1 association');
    ok(String(rQa.qa_qc_notes || '').includes('[Piece 2'), 'QA notes include Piece 2 association');
    ok(String(rQa.qa_qc_affected_parts || '').includes('Piece 1') && String(rQa.qa_qc_affected_parts).includes('Piece 2'), 'Affected parts lists pieces');
    ok(Number(rQa.qa_qc_issue_count) === 2, 'QA issue count = distinct alerts', { count: rQa.qa_qc_issue_count });
    ok(Number(rQa.qa_qc_open_issues) === 1, 'QA open issues count', { open: rQa.qa_qc_open_issues });
    ok(rQa.qa_qc_correction_status === 'OPEN', 'QA correction status OPEN when open alert exists', {
      status: rQa.qa_qc_correction_status,
    });

    const rSec = byTank.get(tQaNotes.tank_number) || {};
    ok(String(rSec.qa_qc_notes || '').includes('=HYPERLINK'), 'Security regression fixture retains formula-like QA note');
    ok(
      Number(rSec.qa_qc_issue_count) === 2 && String(rSec.qa_qc_notes || '').includes('Vacuum drop'),
      'Issue count remains alert-based even when testing failure notes exist',
      { issues: rSec.qa_qc_issue_count }
    );

    const rPend = byTank.get(tQaPending.tank_number) || {};
    ok(String(rPend.qa_qc_notes || '').includes('Overall QA fail'), 'Tank-level QA failure note exported');
    ok(String(rPend.qa_qc_notes || '').includes('Pieza 2'), 'Spanish correction note preserved');
    ok(rPend.qa_qc_status === 'PAUSED', 'QA failed maps to PAUSED (not STARTED)', {
      qa: rPend.qa_qc_status,
      corr: rPend.qa_qc_correction_status,
    });

    // Before/after labor comparison snapshot for fixture tanks (must remain stable with QA join)
    const laborBefore = {
      run: byTank.get(tRun.tank_number).total_labor_hours,
      long: byTank.get(tLong.tank_number).total_labor_hours,
      multi: byTank.get(tMultiLabor.tank_number).total_labor_hours,
    };

    const csv = await M.req(`/api/manager/production-planning-export.csv?start=${start}&end=${end}&scope=date_range`);
    ok(csv.status === 200 && String(csv.headers.get('content-type') || '').includes('text/csv'), 'CSV endpoint returns CSV');

    const parsed = parseCsv(csv.text);
    const header = parsed[0] || [];
    ok(header.length === 40, 'CSV has 40 columns', { cols: header.length });
    ok(header[0] === 'Tank Number' && header[33] === 'Last Updated At', 'Original 34 columns retain order prefix');
    ok(
      header[34] === 'QA/QC Notes' &&
        header[35] === 'QA/QC Affected Parts' &&
        header[36] === 'QA/QC Issue Count' &&
        header[37] === 'QA/QC Open Issues' &&
        header[38] === 'QA/QC Latest Note At' &&
        header[39] === 'QA/QC Correction Status',
      'New QA/QC columns appended at end'
    );

    const tankIdx = 0;
    const laborIdx = header.indexOf('Total Labor Hours');
    const body = parsed.slice(1);
    const tankNums = body.map((r) => r[tankIdx]);
    const unique = new Set(tankNums);
    ok(unique.size === tankNums.length, 'Exactly one row per tank number', {
      rows: tankNums.length,
      unique: unique.size,
    });

    ok(csv.text.includes("'=FTS Import") && csv.text.includes("'+ModelX"), 'CSV formula injection prevention');
    // QA note bodies are embedded after "[Piece …]" so the CSV cell itself does not begin with "=";
    // formula injection protection applies to cells that would otherwise start with =,+,-,@.
    ok(
      csv.text.includes('=HYPERLINK') && !/^"=HYPERLINK/m.test(csv.text),
      'QA note formula-like text preserved inside labeled note cell (cell does not start with =)'
    );

    // Rebuild CSV from the same JSON rows and compare labor fields (avoids multiline CSV parse drift).
    const rebuild = createProductionPlanningExport(pool, {}).buildCsv({ rows });
    const rebuildParsed = parseCsv(rebuild);
    const rebuildHeader = rebuildParsed[0] || [];
    const rebuildLaborIdx = rebuildHeader.indexOf('Total Labor Hours');
    const rebuildByTank = new Map(rebuildParsed.slice(1).map((r) => [r[0], r]));
    ok(
      rebuildByTank.get(tRun.tank_number)[rebuildLaborIdx] === laborBefore.run &&
        rebuildByTank.get(tLong.tank_number)[rebuildLaborIdx] === laborBefore.long &&
        rebuildByTank.get(tMultiLabor.tank_number)[rebuildLaborIdx] === laborBefore.multi,
      'CSV labor totals match JSON (no QA join multiplication)',
      laborBefore
    );
    ok(rebuildParsed.length - 1 === rows.length, 'Rebuilt CSV row count matches JSON rows');

    // unit helpers
    const exportMod = createProductionPlanningExport(pool, {
      phase1: {},
      phase2: {},
      tankDepartments: {},
    });
    ok(
      exportMod.normalizeOverallStatus(
        { status: 'ready_for_testing' },
        'NOT_STARTED',
        'FINISHED',
        'NOT_STARTED',
        'NOT_STARTED'
      ) === 'STARTED',
      'Unit: overall status STARTED when assembly finished'
    );
    ok(exportMod.csvSafeText('=CMD()') === "'=CMD()", 'Unit: csvSafeText prefixes formulas');

    // Full local CSV (current date range export)
    const fullPath = path.join(OUT_DIR, 'production-planning-full-local.csv');
    fs.writeFileSync(fullPath, csv.text, 'utf8');
    ok(fs.existsSync(fullPath), 'Wrote full local CSV', { path: fullPath });

    // Jeff sample: customer-demo fixtures only (no security payloads / incomplete archived fixture).
    const jeffDemoTanks = [
      tNotStarted,
      tRun,
      tPause,
      tComplete,
      tReadyAsm,
      tAsmNoLabor,
      tAsmDoneTestActive,
      tOptTest,
      tQaPending,
      tQaMulti,
      tLong,
      tCorrDone,
    ];
    const jeffTags = jeffDemoTanks.map((t) => t.tank_number);
    const jeffJsonRows = rows.filter((r) => jeffTags.includes(r.tank_number));
    const csvOnlyExport = createProductionPlanningExport(pool, {});
    const jeffBody = csvOnlyExport.buildCsv({ rows: jeffJsonRows });
    const jeffPath = path.join(OUT_DIR, 'production-planning-jeff-sample.csv');
    fs.writeFileSync(jeffPath, jeffBody, 'utf8');
    ok(jeffJsonRows.length === 12, 'Jeff sample has 12 tanks', {
      n: jeffJsonRows.length,
      path: jeffPath,
    });
    const jeffCsvText = jeffBody;
    ok(!jeffCsvText.includes('=HYPERLINK') && !jeffCsvText.includes('http://evil'), 'Jeff sample excludes security-test payloads');
    ok(!jeffCsvText.includes("'=FTS Import") && !jeffCsvText.includes("'+ModelX"), 'Jeff sample excludes formula-injection customer/model fixtures');
    const jeffComplete = jeffJsonRows.find((r) => r.tank_number === tComplete.tank_number);
    ok(
      jeffComplete &&
        jeffComplete.production_status === 'FINISHED' &&
        jeffComplete.data_review_required === 'FALSE' &&
        !!jeffComplete.tank_finished_at,
      'Jeff sample includes clean fully completed tank',
      {
        status: jeffComplete && jeffComplete.production_status,
        review: jeffComplete && jeffComplete.data_review_required,
        finishedAt: jeffComplete && jeffComplete.tank_finished_at,
      }
    );
    console.log('full_csv', fullPath);
    console.log('jeff_csv', jeffPath);

    const notStartedAsmFinished = rows.filter(
      (r) => r.production_status === 'NOT_STARTED' && r.assembly_status === 'FINISHED'
    ).length;
    ok(notStartedAsmFinished === 0, 'No NOT_STARTED + Assembly FINISHED after fix', {
      count: notStartedAsmFinished,
    });
  } catch (e) {
    ok(false, 'harness error', { message: e.message, stack: String(e.stack).slice(0, 500) });
  } finally {
    try {
      if (created.alerts.length) {
        await pool.query(`DELETE FROM alert_events WHERE id = ANY($1::bigint[])`, [created.alerts]).catch(() => {});
      }
      if (created.notes.length) {
        await pool.query(`DELETE FROM production_notes WHERE id = ANY($1::bigint[])`, [created.notes]).catch(() => {});
      }
      if (created.attempts.length) {
        await pool
          .query(`DELETE FROM test_attempt_notes WHERE test_attempt_id = ANY($1::bigint[])`, [created.attempts])
          .catch(() => {});
        await pool.query(`DELETE FROM test_attempts WHERE id = ANY($1::bigint[])`, [created.attempts]).catch(() => {});
      }
      if (created.sessions.length) {
        await pool
          .query(`DELETE FROM session_team_members WHERE session_id = ANY($1::bigint[])`, [created.sessions])
          .catch(() => {});
        await pool.query(`DELETE FROM machine_sessions WHERE id = ANY($1::bigint[])`, [created.sessions]).catch(() => {});
      }
      if (created.tanks.length) {
        await pool.query(`DELETE FROM fab_tank_workers WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM stage_labor_participants WHERE session_id IN (SELECT id FROM stage_labor_sessions WHERE tank_id = ANY($1::bigint[]))`, [
          created.tanks,
        ]).catch(() => {});
        await pool.query(`DELETE FROM stage_labor_sessions WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM tank_pieces WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM dome_installations WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM bulkhead_assignments WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM alert_events WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM production_notes WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM test_attempt_notes WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM test_attempts WHERE tank_id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
        await pool.query(`DELETE FROM tanks WHERE id = ANY($1::bigint[])`, [created.tanks]).catch(() => {});
      }
      if (created.employees.length) {
        await pool
          .query(`DELETE FROM employee_shops WHERE employee_id = ANY($1::bigint[])`, [created.employees])
          .catch(() => {});
        await pool.query(`DELETE FROM employees WHERE id = ANY($1::bigint[])`, [created.employees]).catch(() => {});
      }
    } catch (_e) {
      /* cleanup best-effort */
    }
    await pool.end().catch(() => {});
    const pass = log.filter((x) => x.ok).length;
    console.log(`\nSUMMARY ${pass}/${log.length} passed`);
    process.exit(pass === log.length ? 0 : 1);
  }
})();
