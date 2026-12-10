'use strict';

/**
 * Local CLI for Production Planning automated export job runner.
 *
 * Examples (PowerShell):
 *   node scripts/production-planning-export-cli.js --dry-run --scope hybrid_snapshot
 *   node scripts/production-planning-export-cli.js --start 2026-12-01 --end 2026-12-09 --scope date_range --destination local
 *   node scripts/production-planning-export-cli.js --trigger scheduled --force-scheduled --scope hybrid_snapshot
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

function printHelp() {
  console.log(`Production Planning Export CLI

Usage:
  node scripts/production-planning-export-cli.js [options]

Options:
  --start YYYY-MM-DD          Start date (America/Chicago business date)
  --end YYYY-MM-DD            End date
  --scope <name>              date_range | active_snapshot | recently_completed | hybrid_snapshot
  --destination local         Destination provider (Phase 3: local only)
  --dir <path>                Local output directory (outside public/)
  --meta-dir <path>           Job metadata / lock directory
  --trigger manual|scheduled  Trigger type (default manual)
  --dry-run                   Validate and generate metadata without delivery
  --force-scheduled           Allow scheduled simulation even when auto-export disabled
  --allow-duplicate-scheduled Allow rerun of an already-successful schedule key
  --request-id <id>           Explicit manual request id
  --help                      Show help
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
    console.error('Phase 3 CLI supports --destination local only. SharePoint is Phase 4.');
    process.exit(2);
  }

  const jobApi = createProductionPlanningExportJob({
    config: {
      destination: 'local',
      scope: args.scope || undefined,
      localDirectory: args.dir || undefined,
      metadataDir: args.metaDir || undefined,
    },
  });

  const result = await jobApi.runOnce({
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
  });

  const safe = {
    ok: result.ok,
    status: result.status,
    message: result.message || null,
    error: result.error || null,
    dry_run: !!result.dry_run,
    job_id: result.job && result.job.job_id,
    scheduled_execution_key: (result.job && result.job.scheduled_execution_key) || result.scheduled_execution_key || null,
    scope: result.job && result.job.export_scope,
    start_date: result.job && result.job.start_date,
    end_date: result.job && result.job.end_date,
    row_count: result.job && result.job.row_count,
    file_size_bytes: result.job && result.job.file_size_bytes,
    sha256: result.job && result.job.sha256,
    output_path: result.delivery && result.delivery.path ? result.delivery.path : result.job && result.job.output_path,
    attempts: result.job && result.job.attempt_count,
  };
  console.log(JSON.stringify(safe, null, 2));

  if (result.ok || result.status === STATUS.SKIPPED) process.exit(0);
  process.exit(4);
}

main().catch((err) => {
  console.error(String(err && err.message ? err.message : err));
  process.exit(4);
});
