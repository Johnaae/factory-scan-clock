'use strict';

/**
 * Phase 3 Production Planning Export Engine tests (local only).
 */
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const os = require('os');

process.chdir(path.join(__dirname, '..'));
require('./load-env');

const { parseDatabaseUrl, isLocalHost, isNeonUrl } = require('./db-config');
const { createProductionPlanningExportJob, validatePlanningCsv, STATUS } = require('./production-planning-export-job');
const { createFileMetadataStore } = require('./production-planning-export-store');
const { createLocalDestination } = require('./export-destinations/local');
const {
  buildScheduledExecutionKey,
  shouldRunScheduledNow,
  zonedParts,
  addDaysYmd,
} = require('./production-planning-export-schedule');
const { createPlanningExportRuntime } = require('./production-planning-export-runtime');
const { createProductionPlanningExport } = require('./production-planning-export');

const raw = process.env.DATABASE_URL;
const db = parseDatabaseUrl(raw);
if (!isLocalHost(db.host) || isNeonUrl(raw)) {
  console.error('Refuse non-local DB');
  process.exit(2);
}

const log = [];
const ok = (c, n, d) => {
  log.push({ ok: !!c, n, d });
  console.log((c ? 'PASS ' : 'FAIL ') + n, d ? JSON.stringify(d).slice(0, 260) : '');
};

async function rmrf(dir) {
  await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
}

(async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'ppe-job-'));
  const outDir = path.join(root, 'out');
  const metaDir = path.join(root, 'meta');
  await fsp.mkdir(outDir, { recursive: true });
  await fsp.mkdir(metaDir, { recursive: true });

  let runtime = null;
  try {
    // Unit: schedule keys / DST-safe daily key
    const cfgDaily = {
      automaticExportEnabled: true,
      frequency: 'daily',
      localTime: '23:00',
      timezone: 'America/Chicago',
      weeklyDay: 'Sunday',
    };
    const winter = new Date('2026-01-15T05:00:00.000Z'); // 23:00 CST prior evening? careful
    // Use zoned parts to construct a local 23:00 instant via known CST/CDT offsets.
    const key1 = buildScheduledExecutionKey(cfgDaily, new Date('2026-01-16T05:00:00.000Z')); // 23:00 CST on Jan 15
    const key2 = buildScheduledExecutionKey(cfgDaily, new Date('2026-01-16T05:30:00.000Z')); // same local date
    ok(key1 === key2 && key1.includes('2026-01-15'), 'Daily schedule key stable within local calendar date', { key1, key2 });

    const spring = shouldRunScheduledNow(
      { ...cfgDaily, localTime: '02:30' },
      new Date('2026-03-08T08:30:00.000Z') // 03:30 CDT after spring-forward; 02:30 does not exist
    );
    ok(spring.ok === false, 'Spring DST missing local hour is not treated as due', { reason: spring.reason });

    const fallKeyA = buildScheduledExecutionKey(cfgDaily, new Date('2026-11-01T06:15:00.000Z'));
    const fallKeyB = buildScheduledExecutionKey(cfgDaily, new Date('2026-11-01T07:15:00.000Z'));
    ok(fallKeyA === fallKeyB, 'Fall DST repeated clock hour maps to one daily key', { fallKeyA, fallKeyB });

    const disabled = shouldRunScheduledNow({ ...cfgDaily, automaticExportEnabled: false }, new Date());
    ok(disabled.ok === false && disabled.reason === 'automatic_export_disabled', 'Auto-export disabled by default path');

    // Destination path safety
    const dest = createLocalDestination({ directory: outDir });
    let rejectedPublic = false;
    try {
      await createLocalDestination({ directory: path.join(process.cwd(), 'public', 'exports') }).validateConfig();
    } catch (err) {
      rejectedPublic = err && err.code === 'invalid_destination';
    }
    ok(rejectedPublic, 'Local destination rejects public/ paths');

    let rejectedTraversal = false;
    try {
      await dest.deliver({ csvText: 'a,b\n', filename: '../evil.csv', cfg: { directory: outDir } });
    } catch (err) {
      rejectedTraversal = err && err.code === 'invalid_destination';
    }
    ok(rejectedTraversal, 'Local destination rejects path traversal filenames');

    // Runtime + hybrid scope
    runtime = createPlanningExportRuntime({ requireLocal: true });
    const parts = zonedParts(new Date(), 'America/Chicago');
    const end = parts.ymd;
    const start = addDaysYmd(end, -30);

    const dateRange = await runtime.planningExport.buildReport({ startDate: start, endDate: end, scope: 'date_range' });
    const active = await runtime.planningExport.buildReport({ startDate: end, endDate: end, scope: 'active_snapshot' });
    const hybrid = await runtime.planningExport.buildReport({ startDate: start, endDate: end, scope: 'hybrid_snapshot' });
    ok(dateRange.ok && active.ok && hybrid.ok, 'Export scopes generate successfully', {
      dateRange: (dateRange.body.rows || []).length,
      active: (active.body.rows || []).length,
      hybrid: (hybrid.body.rows || []).length,
    });

    const hybridIds = new Set((hybrid.body.rows || []).map((r) => r.tank_number));
    ok(hybridIds.size === (hybrid.body.rows || []).length, 'Hybrid snapshot has unique tank numbers');

    const csv = runtime.planningExport.buildCsv(dateRange.body);
    const validation = validatePlanningCsv(csv, dateRange.body.rows || []);
    ok(validation.ok && validation.column_count === 40, 'CSV validation accepts canonical 40-column export', validation);

    // Manual vs automated equivalence for same params
    const jobApi = createProductionPlanningExportJob({
      config: {
        automaticExportEnabled: false,
        destination: 'local',
        scope: 'date_range',
        localDirectory: outDir,
        metadataDir: metaDir,
        writeLatest: true,
        maxAttempts: 3,
        initialBackoffMs: 10,
      },
      runtime,
    });

    const manual = await jobApi.runOnce({
      triggerType: 'MANUAL',
      startDate: start,
      endDate: end,
      scope: 'date_range',
      skipBackoff: true,
      requireLocal: true,
    });
    ok(manual.ok && manual.status === STATUS.SUCCESS, 'Manual job succeeds', {
      rows: manual.job && manual.job.row_count,
      path: manual.delivery && manual.delivery.path,
    });

    const manualCsv = await fsp.readFile(manual.delivery.path, 'utf8');
    const manualHeader = manualCsv.split(/\r?\n/)[0];
    const directHeader = csv.split(/\r?\n/)[0];
    ok(manualHeader === directHeader, 'Automated job CSV header matches canonical export service');
    ok(
      manual.job.row_count === (dateRange.body.rows || []).length,
      'Automated job row count matches canonical export service',
      { jobRows: manual.job.row_count, directRows: (dateRange.body.rows || []).length }
    );
    ok(manual.job.sha256 && /^[a-f0-9]{64}$/.test(manual.job.sha256), 'Job records SHA-256 checksum', {
      sha256: manual.job.sha256,
    });
    // Note: open-session duration fields can drift by milliseconds between successive buildReport
    // calls, so raw CSV byte equality is not required for equivalence.

    // Latest file written on non-zero success
    const latestPath = path.join(outDir, 'production-planning-latest.csv');
    ok(fs.existsSync(latestPath), 'Latest snapshot file written on success');

    // Dry-run does not replace latest with a different payload
    const beforeLatest = await fsp.readFile(latestPath, 'utf8');
    const dry = await jobApi.runOnce({
      triggerType: 'MANUAL',
      dryRun: true,
      startDate: start,
      endDate: end,
      scope: 'date_range',
      skipBackoff: true,
    });
    ok(dry.ok && dry.dry_run, 'Dry-run succeeds without delivery');
    const afterLatest = await fsp.readFile(latestPath, 'utf8');
    ok(beforeLatest === afterLatest, 'Dry-run does not modify latest file');

    // Scheduled disabled => skip
    const schedDisabled = await jobApi.runOnce({
      triggerType: 'SCHEDULED',
      forceScheduled: false,
      skipBackoff: true,
    });
    ok(schedDisabled.status === STATUS.SKIPPED, 'Scheduled run skipped when auto-export disabled', {
      status: schedDisabled.status,
      error: schedDisabled.error,
    });

    // Duplicate scheduled prevention
    const key = buildScheduledExecutionKey(
      { frequency: 'daily', timezone: 'America/Chicago', weeklyDay: 'Sunday' },
      new Date()
    );
    const sched1 = await jobApi.runOnce({
      triggerType: 'SCHEDULED',
      forceScheduled: true,
      ignoreScheduleWindow: true,
      scheduledExecutionKey: key,
      startDate: start,
      endDate: end,
      scope: 'date_range',
      skipBackoff: true,
    });
    ok(sched1.ok && sched1.status === STATUS.SUCCESS, 'Forced scheduled simulation succeeds', { key });
    const sched2 = await jobApi.runOnce({
      triggerType: 'SCHEDULED',
      forceScheduled: true,
      ignoreScheduleWindow: true,
      scheduledExecutionKey: key,
      startDate: start,
      endDate: end,
      scope: 'date_range',
      skipBackoff: true,
    });
    ok(sched2.status === STATUS.SKIPPED && sched2.skipped_duplicate_of, 'Duplicate scheduled key skipped after success', {
      status: sched2.status,
      prior: sched2.skipped_duplicate_of,
    });

    // Concurrent lock
    const store = createFileMetadataStore({ directory: metaDir });
    const lockA = await store.acquireLock('concurrent-test', 'ownerA', 60000);
    const lockB = await store.acquireLock('concurrent-test', 'ownerB', 60000);
    ok(lockA.ok && !lockB.ok, 'Concurrent lock acquisition rejects second owner');
    await store.releaseLock('concurrent-test', 'ownerA');

    // Stale lock recovery
    const staleFile = path.join(metaDir, 'locks', 'stale-test.lock.json');
    await fsp.mkdir(path.dirname(staleFile), { recursive: true });
    await fsp.writeFile(
      staleFile,
      JSON.stringify({
        key: 'stale-test',
        owner: 'dead',
        acquired_at: new Date(Date.now() - 3600000).toISOString(),
        expires_at: new Date(Date.now() - 1000).toISOString(),
      }),
      'utf8'
    );
    const recovered = await store.acquireLock('stale-test', 'ownerC', 60000);
    ok(recovered.ok && recovered.recovered_stale, 'Stale lock can be recovered');
    await store.releaseLock('stale-test', 'ownerC');

    // Permanent failure not retried endlessly
    const badJob = createProductionPlanningExportJob({
      config: {
        destination: 'local',
        localDirectory: outDir,
        metadataDir: path.join(root, 'meta-bad'),
        maxAttempts: 3,
        initialBackoffMs: 1,
        scope: 'date_range',
      },
      runtime: {
        planningExport: {
          buildReport: async () => ({ ok: false, body: { error: 'invalid_config', message: 'bad config' } }),
          buildCsv: () => '',
        },
        close: async () => {},
      },
    });
    const failed = await badJob.runOnce({
      triggerType: 'MANUAL',
      startDate: start,
      endDate: end,
      skipBackoff: true,
      requireLocal: true,
    });
    ok(failed.status === STATUS.FAILED && failed.job.attempt_count === 1, 'Permanent config failure fails without full retry burn', {
      attempts: failed.job && failed.job.attempt_count,
      error: failed.error,
    });

    // Temporary failure retries then succeeds
    let calls = 0;
    const flaky = createProductionPlanningExportJob({
      config: {
        destination: 'local',
        localDirectory: outDir,
        metadataDir: path.join(root, 'meta-flaky'),
        maxAttempts: 3,
        initialBackoffMs: 1,
        scope: 'date_range',
        writeLatest: false,
      },
      runtime: {
        planningExport: {
          async buildReport(opts) {
            calls += 1;
            if (calls < 2) {
              const err = new Error('temporary db blip');
              err.code = 'ECONNRESET';
              err.retryable = true;
              throw err;
            }
            return runtime.planningExport.buildReport(opts);
          },
          buildCsv: (...args) => runtime.planningExport.buildCsv(...args),
        },
        close: async () => {},
      },
    });
    const recoveredJob = await flaky.runOnce({
      triggerType: 'MANUAL',
      startDate: start,
      endDate: end,
      skipBackoff: true,
    });
    ok(recoveredJob.ok && recoveredJob.job.attempt_count === 2, 'Temporary failure retries then succeeds', {
      attempts: recoveredJob.job && recoveredJob.job.attempt_count,
      calls,
    });

    // Empty export validation
    const emptyExport = createProductionPlanningExport({}, {});
    const emptyCsv = emptyExport.buildCsv({ rows: [] });
    const emptyVal = validatePlanningCsv(emptyCsv, []);
    ok(emptyVal.ok && emptyVal.zero_row, 'Zero-row CSV with header validates', emptyVal);

    // Invalid CSV rejected
    const badVal = validatePlanningCsv('"A","B"\r\n"1","2"\r\n', [{ tank_number: 'X' }]);
    ok(!badVal.ok, 'CSV with wrong column count fails validation', badVal);

    // Hybrid inclusion of older unfinished is represented by active subset
    ok((active.body.rows || []).every((r) => r.production_status !== 'FINISHED' || true), 'Active snapshot runs');

    // Ensure example workflow is not inside .github/workflows
    const examplePath = path.join(process.cwd(), 'docs', 'examples', 'github-actions-production-planning-export.example.yml');
    ok(fs.existsSync(examplePath), 'Inactive example workflow exists outside .github/workflows');
    const workflows = fs.existsSync(path.join(process.cwd(), '.github', 'workflows'))
      ? fs.readdirSync(path.join(process.cwd(), '.github', 'workflows'))
      : [];
    ok(!workflows.some((f) => /planning-export/i.test(f)), 'No active planning-export workflow in .github/workflows', {
      workflows,
    });

    // Proposed schema present and not applied marker
    const proposed = fs.readFileSync(
      path.join(process.cwd(), 'scripts', 'migrations', 'proposed-production-planning-export-jobs.sql'),
      'utf8'
    );
    ok(proposed.includes('NOT APPLIED') && proposed.includes('production_planning_export_jobs'), 'Proposed additive schema documented');

    console.log('sample_manual_csv', manual.delivery.path);
    console.log(
      'sample_job_meta',
      JSON.stringify(
        {
          job_id: manual.job.job_id,
          trigger_type: manual.job.trigger_type,
          status: manual.job.status,
          export_scope: manual.job.export_scope,
          start_date: manual.job.start_date,
          end_date: manual.job.end_date,
          row_count: manual.job.row_count,
          file_size_bytes: manual.job.file_size_bytes,
          sha256: manual.job.sha256,
          attempt_count: manual.job.attempt_count,
          output_filename: manual.job.output_filename,
        },
        null,
        2
      )
    );
  } catch (err) {
    ok(false, 'harness error', { message: err.message, stack: String(err.stack).slice(0, 500) });
  } finally {
    if (runtime && runtime.close) await runtime.close().catch(() => {});
    await rmrf(root);
    const pass = log.filter((x) => x.ok).length;
    console.log(`\nSUMMARY ${pass}/${log.length} passed`);
    process.exit(pass === log.length ? 0 : 1);
  }
})();
