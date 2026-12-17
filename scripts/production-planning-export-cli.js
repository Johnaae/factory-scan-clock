'use strict';

/**
 * Local CLI for Production Planning automated export job runner + Phase 4.4 scheduler tick.
 *
 * Examples (PowerShell):
 *   node scripts/production-planning-export-cli.js --dry-run --scope hybrid_snapshot
 *   node scripts/production-planning-export-cli.js --package --scope hybrid_snapshot --dir %TEMP%\\planning-export
 *   node scripts/production-planning-export-cli.js --scheduler-tick --dir %TEMP%\\planning-export
 *   node scripts/production-planning-export-cli.js --scheduler-tick --now 2026-12-15T05:00:00.000Z --force-scheduled
 *
 * Exit codes:
 *   0 success / intentional skip of already-completed schedule
 *   2 invalid args / config
 *   3 non-local database refused
 *   4 export/job failure
 */

require('./load-env');
const { assertLocalDatabase } = require('./production-planning-export-runtime');
const { createProductionPlanningExportJob, STATUS } = require('./production-planning-export-job');
const { createPlanningExportScheduler } = require('./production-planning-export-scheduler');
const { createFileMetadataStore } = require('./production-planning-export-store');

function printHelp() {
  console.log(`Production Planning Export CLI

Usage:
  node scripts/production-planning-export-cli.js [options]

Options:
  --start YYYY-MM-DD          Start date (America/Chicago business date)
  --end YYYY-MM-DD            End date
  --scope <name>              date_range | active_snapshot | recently_completed | hybrid_snapshot
  --destination local         Destination provider (local only in this CLI)
  --dir <path>                Local output directory (outside public/)
  --meta-dir <path>           Job metadata / lock directory
  --trigger manual|scheduled  Trigger type (default manual)
  --dry-run                   Validate and generate metadata without delivery
  --package                   Deliver package (default)
  --single-file               Legacy tank-only CSV delivery
  --scheduler-tick            Phase 4.4 dual daily/weekly scheduler evaluation + run
  --now <ISO>                 Injected clock for scheduler tick / tests
  --force-scheduled           Allow scheduled simulation when auto-export disabled
  --allow-duplicate-scheduled Allow rerun of an already-successful schedule key
  --request-id <id>           Explicit manual request id
  --help                      Show help

Notes:
  - Scheduler tick does not activate production automation.
  - Live SharePoint is rejected. Mock destination adapters may be injected in tests.
  - External UTC cron should poll frequently; local due logic uses America/Chicago.
`);
}

function parseArgs(argv) {
  const out = {
    start: null,
    end: null,
    scope: null,
    destination: 'local',
    dir: null,
    metaDir: null,
    trigger: 'manual',
    dryRun: false,
    packageMode: true,
    schedulerTick: false,
    now: null,
    forceScheduled: false,
    allowDuplicateScheduled: false,
    requestId: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--start') out.start = next();
    else if (a === '--end') out.end = next();
    else if (a === '--scope') out.scope = next();
    else if (a === '--destination') out.destination = next();
    else if (a === '--dir') out.dir = next();
    else if (a === '--meta-dir') out.metaDir = next();
    else if (a === '--trigger') out.trigger = next();
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--package') out.packageMode = true;
    else if (a === '--single-file') out.packageMode = false;
    else if (a === '--scheduler-tick') out.schedulerTick = true;
    else if (a === '--now') out.now = next();
    else if (a === '--force-scheduled') out.forceScheduled = true;
    else if (a === '--allow-duplicate-scheduled') out.allowDuplicateScheduled = true;
    else if (a === '--request-id') out.requestId = next();
    else {
      const err = new Error(`Unknown argument: ${a}`);
      err.code = 'invalid_args';
      throw err;
    }
  }
  return out;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message || err);
    printHelp();
    process.exit(2);
  }

  if (args.help) {
    printHelp();
    process.exit(0);
  }

  try {
    assertLocalDatabase(process.env.DATABASE_URL);
  } catch (err) {
    console.error(err.message || err);
    process.exit(3);
  }

  if (String(args.destination || 'local').toLowerCase() !== 'local') {
    console.error('CLI supports --destination local only. Live SharePoint remains gated off.');
    process.exit(2);
  }

  if (args.schedulerTick) {
    const store = createFileMetadataStore({ directory: args.metaDir || undefined });
    const scheduler = createPlanningExportScheduler({
      store,
      metadataDir: args.metaDir || undefined,
      localDirectory: args.dir || undefined,
      forceEffectiveLocal: !!args.forceScheduled,
      skipBackoff: true,
    });
    const tick = await scheduler.runSchedulerTick({
      now: args.now || undefined,
      forceScheduled: !!args.forceScheduled,
      dryRun: !!args.dryRun,
      allowDuplicateScheduled: !!args.allowDuplicateScheduled,
      requireLocal: true,
      skipBackoff: true,
      initiatedBy: 'cli_scheduler_tick',
    });
    console.log(JSON.stringify(tick, null, 2));
    if (tick.ok || tick.skipped) process.exit(0);
    process.exit(4);
  }

  const jobApi = createProductionPlanningExportJob({
    config: {
      destination: 'local',
      scope: args.scope || undefined,
      localDirectory: args.dir || undefined,
      metadataDir: args.metaDir || undefined,
      packageMode: args.packageMode,
      automaticExportEnabled: false,
    },
  });

  const runOpts = {
    triggerType: args.trigger,
    dryRun: args.dryRun,
    startDate: args.start || undefined,
    endDate: args.end || undefined,
    scope: args.scope || undefined,
    forceScheduled: args.forceScheduled,
    allowDuplicateScheduled: args.allowDuplicateScheduled,
    requestId: args.requestId || undefined,
    ignoreScheduleWindow: args.forceScheduled,
    requireLocal: true,
    now: args.now || undefined,
  };
  const result = args.packageMode ? await jobApi.runPackageOnce(runOpts) : await jobApi.runOnce(runOpts);

  const safe = {
    ok: result.ok,
    status: result.status,
    message: result.message || null,
    error: result.error || null,
    dry_run: !!result.dry_run,
    package_mode: !!args.packageMode,
    job_id: result.job && result.job.job_id,
    scheduled_execution_key: (result.job && result.job.scheduled_execution_key) || result.scheduled_execution_key || null,
    scope: result.job && result.job.export_scope,
    start_date: result.job && result.job.start_date,
    end_date: result.job && result.job.end_date,
    row_count: result.job && result.job.row_count,
    file_size_bytes: result.job && result.job.file_size_bytes,
    sha256: result.job && result.job.sha256,
    export_run_id: result.meta && result.meta.export_run_id,
    history_dir: result.delivery && result.delivery.history_dir,
    output_path:
      (result.delivery && (result.delivery.history_dir || result.delivery.path)) ||
      (result.job && result.job.output_path),
    attempts: result.job && result.job.attempt_count,
    snapshot_verified: result.meta && result.meta.snapshot_verified,
  };
  console.log(JSON.stringify(safe, null, 2));

  if (result.ok || result.status === STATUS.SKIPPED) process.exit(0);
  process.exit(4);
}

main().catch((err) => {
  console.error(String(err && err.message ? err.message : err));
  process.exit(4);
});
