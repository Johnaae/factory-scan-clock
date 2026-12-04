#!/usr/bin/env node
/**
 * INTERNAL administrator tool: switch Winding (FAB) machines between the two permanent
 * Fabrication workflows (Simplified <-> Phase-Based). Not exposed in the Manager UI.
 *
 *   node scripts/fab-workflow-activate.js --machines WM-01,WM-02            # DRY RUN (default, read-only)
 *   node scripts/fab-workflow-activate.js --machines WM-01 --apply          # switch to Simplified
 *   node scripts/fab-workflow-activate.js --machines WM-01 --rollback --apply   # switch back to Phase-Based
 *
 * Options
 *   --machines a,b,c     machine code / name / kiosk slug / barcode (required)
 *   --to simplified|phase target workflow (default simplified). --rollback is the same as --to phase.
 *   --apply              actually change machines. Without it NOTHING is written (read-only transaction).
 *   --out file.json      write a JSON report (before/after state per machine) — keep it, it is the rollback record.
 *   --allow-production   REQUIRED when DATABASE_URL is not a local database.
 *   --confirm-db NAME    REQUIRED with --apply on a non-local database; must equal the database name.
 *
 * Safety: a machine is only changed when it has no open/stopped session, no open (non carry-over) employee
 * assignment, no Dome Install in progress and no team on shift. Sessions, labor, memberships, pieces and
 * reports are never modified; only machines.fab_simplified (+ release of carry-over staging rows and the
 * hidden internal-team assignment) changes. Machines are processed one at a time; the first failure stops
 * the run so a pilot can be verified before continuing.
 */
'use strict';

const fs = require('fs');
const { Pool } = require('pg');
require('./load-env');
const { createPoolOptions, parseDatabaseUrl, isLocalHost, isNeonUrl } = require('./db-config');
const { createFabEmployees } = require('./phase1-fab-employees');
const { createFabWorkflowAdmin, FAB_WORKFLOW, FAB_WORKFLOW_LABEL } = require('./fab-workflow-admin');

function parseArgs(argv) {
  const a = { machines: [], to: FAB_WORKFLOW.SIMPLIFIED, apply: false, out: null, allowProd: false, confirmDb: null };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    if (k === '--machines') a.machines = String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (k === '--to') a.to = String(argv[++i] || '').toLowerCase();
    else if (k === '--rollback') a.to = FAB_WORKFLOW.PHASE;
    else if (k === '--apply') a.apply = true;
    else if (k === '--out') a.out = argv[++i];
    else if (k === '--allow-production') a.allowProd = true;
    else if (k === '--confirm-db') a.confirmDb = argv[++i];
    else if (k === '--help' || k === '-h') a.help = true;
    else throw new Error(`Unknown argument: ${k}`);
  }
  return a;
}

function usageAndExit(code, msg) {
  if (msg) console.error(msg);
  console.error(
    'Usage: node scripts/fab-workflow-activate.js --machines CODE[,CODE...] [--to simplified|phase | --rollback] ' +
      '[--apply] [--out report.json] [--allow-production] [--confirm-db NAME]'
  );
  process.exit(code);
}

/** Non-local databases need --allow-production; --apply there also needs --confirm-db <name>. */
function guardTarget(url, args) {
  const db = parseDatabaseUrl(url);
  if (isLocalHost(db.host)) return { ok: true };
  if (!args.allowProd) {
    return { ok: false, message: 'Refusing: DATABASE_URL is not local. Re-run with --allow-production if intended.' };
  }
  if (args.apply && args.confirmDb !== db.database) {
    return { ok: false, message: `Refusing --apply on a non-local database without --confirm-db ${db.database}.` };
  }
  return { ok: true };
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    return usageAndExit(2, e.message);
  }
  if (args.help) return usageAndExit(0);
  if (!args.machines.length) return usageAndExit(2, 'Missing --machines.');
  if (![FAB_WORKFLOW.SIMPLIFIED, FAB_WORKFLOW.PHASE].includes(args.to)) return usageAndExit(2, 'Invalid --to.');

  const url = process.env.DATABASE_URL;
  if (!url) return usageAndExit(2, 'DATABASE_URL is not set.');
  const db = parseDatabaseUrl(url);
  const target = isLocalHost(db.host) ? 'LOCAL' : isNeonUrl(url) ? 'NEON/CLOUD' : 'REMOTE';
  console.log(`Target database: ${target} (${db.host}/${db.database})  mode: ${args.apply ? 'APPLY' : 'DRY RUN'}  to: ${args.to}`);
  const guard = guardTarget(url, args);
  if (!guard.ok) return usageAndExit(3, guard.message);

  const pool = new Pool(createPoolOptions());
  const admin = createFabWorkflowAdmin(pool);
  const fabEmployees = createFabEmployees(pool, {});
  const report = { generated_at: new Date().toISOString(), target, database: db.database, to: args.to, apply: args.apply, machines: [] };
  let failed = false;

  try {
    const schema = await pool.query(
      `SELECT to_regclass('public.fab_tank_workers') AS t,
              (SELECT COUNT(*)::int FROM information_schema.columns
                WHERE table_schema='public' AND table_name='machines' AND column_name='fab_simplified') AS c`
    );
    const schemaReady = Boolean(schema.rows[0].t) && schema.rows[0].c === 1;
    report.schema_ready = schemaReady;
    console.log(`Simplified schema (fab_tank_workers + machines.fab_simplified): ${schemaReady ? 'present' : 'MISSING'}`);
    if (!schemaReady && args.apply && args.to === FAB_WORKFLOW.SIMPLIFIED) {
      console.log('  (the additive schema is created by the app at start-up / by setMachineFabWorkflow)');
    }

    // Simplified kiosks pick employees from the Fabrication shop roster — it must not be empty.
    try {
      const roster = await fabEmployees.listFabricationShopEmployees();
      report.fabrication_roster = Array.isArray(roster) ? roster.length : null;
      console.log(`Fabrication shop roster (selectable on Simplified kiosks): ${report.fabrication_roster} employee(s)`);
      if (args.to === FAB_WORKFLOW.SIMPLIFIED && report.fabrication_roster === 0) {
        console.log('  WARNING: roster is empty — assign employees to the Fabrication shop before activating.');
        failed = true;
      }
    } catch (e) {
      console.log(`Fabrication shop roster: could not read (${e.message})`);
    }

    const seenMachineIds = new Set();
    for (const token of args.machines) {
      const entry = { requested: token };
      report.machines.push(entry);
      const found = await admin.resolveMachine(token);
      if (found.length !== 1) {
        entry.status = found.length ? 'ambiguous' : 'not_found';
        console.log(`\n[${token}] ${entry.status.toUpperCase()}`);
        failed = true;
        if (args.apply) break;
        continue;
      }
      const m = found[0];
      const mid = Number(m.id);
      if (seenMachineIds.has(mid)) {
        entry.id = mid;
        entry.code = m.code;
        entry.name = m.name;
        entry.status = 'duplicate_in_args';
        console.log(`\n[${token}] SKIP: duplicate identifier for machine id=${mid} (${m.code || m.name}).`);
        continue;
      }
      seenMachineIds.add(mid);
      const current = Number(m.fab_simplified) === 1 ? FAB_WORKFLOW.SIMPLIFIED : FAB_WORKFLOW.PHASE;
      Object.assign(entry, { id: Number(m.id), code: m.code, name: m.name, kiosk_slug: m.kiosk_slug, kind: m.workflow, active: Number(m.active) !== 0, before: current });
      console.log(`\n[${token}] id=${m.id} name="${m.name}" kiosk=/${m.kiosk_slug}  type=${m.workflow}  current=${FAB_WORKFLOW_LABEL[current]}`);

      if (String(m.workflow) !== 'winding') {
        entry.status = 'not_winding';
        console.log('  SKIP: not a Winding (FAB) machine.');
        failed = true;
        if (args.apply) break;
        continue;
      }
      const { blockers, carry_over: carry } = await admin.blockersFor(m);
      const history = await admin.historyCounts(m);
      const unfinished = await admin.unfinishedWork(m);
      Object.assign(entry, { blockers, carry_over_rows: carry, history, unfinished_tanks: unfinished });
      console.log(`  history: ${history.sessions} session(s), ${history.worker_rows == null ? 'n/a' : history.worker_rows} worker row(s) — preserved untouched`);
      console.log(`  unfinished tanks that will continue: ${unfinished.length ? unfinished.map((u) => `${u.tank_number}(${u.tank_status}; done ${u.pieces_completed}, in-progress ${u.pieces_in_progress}, pending ${u.pieces_pending})`).join(', ') : 'none'}`);
      if (carry) console.log(`  carry-over staging rows (will be released if leaving Simplified): ${carry}`);

      if (current === args.to) {
        entry.status = 'already';
        console.log(`  NOTHING TO DO: already ${FAB_WORKFLOW_LABEL[current]}.`);
        continue;
      }
      if (blockers.length) {
        entry.status = 'blocked';
        failed = true;
        console.log('  BLOCKED — resolve first (End Shift / finish):');
        blockers.forEach((b) => console.log(`    - [${b.code}] ${b.message}`));
        if (args.apply) break;
        continue;
      }
      if (!args.apply) {
        entry.status = 'ready';
        console.log(`  READY: would switch to ${FAB_WORKFLOW_LABEL[args.to]}.`);
        continue;
      }
      try {
        const r = await fabEmployees.setMachineFabWorkflow(m.id, args.to);
        const after = await admin.loadMachine(m.id);
        const afterWf = Number(after.fab_simplified) === 1 ? FAB_WORKFLOW.SIMPLIFIED : FAB_WORKFLOW.PHASE;
        const historyAfter = await admin.historyCounts(m);
        const same = JSON.stringify(history) === JSON.stringify(historyAfter);
        entry.after = afterWf;
        entry.released_carry_over = r.released_carry_over;
        entry.history_after = historyAfter;
        entry.status = afterWf === args.to && same ? 'changed' : 'verify_failed';
        console.log(`  ${entry.status === 'changed' ? 'CHANGED' : 'VERIFY FAILED'}: now ${FAB_WORKFLOW_LABEL[afterWf]}; history unchanged: ${same}`);
        if (entry.status !== 'changed') {
          failed = true;
          break;
        }
      } catch (e) {
        entry.status = 'error';
        entry.error = e.message;
        failed = true;
        console.log(`  ERROR: ${e.message}`);
        break;
      }
    }
  } finally {
    if (args.out) {
      fs.writeFileSync(args.out, JSON.stringify(report, null, 2));
      console.log(`\nReport written: ${args.out}`);
    }
    await pool.end();
  }
  const summary = report.machines.map((x) => `${x.code || x.requested}:${x.status}`).join('  ');
  console.log(`\nSummary: ${summary}`);
  process.exit(failed ? 1 : 0);
}

if (require.main === module) {
  main().catch((e) => {
    console.error('FATAL', e.message);
    process.exit(1);
  });
}

module.exports = { guardTarget, parseArgs };
