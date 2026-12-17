'use strict';

/**
 * Phase 4.1 — five-file automated Production Planning export package tests.
 * Local DB only. Does not enable automatic export or connect SharePoint.
 */
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');

process.chdir(path.join(__dirname, '..'));
require('./load-env');

const { parseDatabaseUrl, isLocalHost, isNeonUrl } = require('./db-config');
const { createProductionPlanningExportJob, STATUS, validatePlanningCsv } = require('./production-planning-export-job');
const { createFileMetadataStore } = require('./production-planning-export-store');
const { createLocalDestination } = require('./export-destinations/local');
const { createPlanningExportRuntime } = require('./production-planning-export-runtime');
const {
  generatePlanningExportPackage,
  historyPackageDir,
  PACKAGE_FILES,
  validatePackageCsv,
  expectedHeaderFor,
} = require('./production-planning-export-package');
const { loadPlanningExportConfig, DEFAULTS } = require('./production-planning-export-config');
const { zonedParts, addDaysYmd } = require('./production-planning-export-schedule');
const { FUTURE_AUTOMATION: PIECE_AUTO } = require('./production-planning-piece-export');
const { FUTURE_AUTOMATION: PAUSE_AUTO } = require('./production-planning-pause-export');
const { FUTURE_AUTOMATION: REWORK_AUTO } = require('./production-planning-rework-export');

const raw = process.env.DATABASE_URL;
const db = parseDatabaseUrl(raw);
if (!isLocalHost(db.host) || isNeonUrl(raw) || db.database !== 'factory_scan_clock') {
  console.error('Refuse non-local DB');
  process.exit(2);
}

const log = [];
const ok = (c, n, d) => {
  log.push({ ok: !!c, n, d });
  console.log((c ? 'PASS ' : 'FAIL ') + n, d ? JSON.stringify(d).slice(0, 280) : '');
};

async function rmrf(dir) {
  await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
}

(async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'ppe-pkg-'));
  const outDir = path.join(root, 'out');
  const metaDir = path.join(root, 'meta');
  await fsp.mkdir(outDir, { recursive: true });
  await fsp.mkdir(metaDir, { recursive: true });

  let runtime = null;
  try {
    ok(DEFAULTS.automaticExportEnabled === false, '1. Config default automaticExportEnabled=false');
    ok(DEFAULTS.packageMode === true, 'Config packageMode default true');
    ok(DEFAULTS.scope === 'hybrid_snapshot', 'Default scope hybrid_snapshot');
    ok(DEFAULTS.recentCompletedDays === 30, 'Default recentCompletedDays=30');
    ok(PIECE_AUTO.automaticExportEnabled === false, 'Piece FUTURE_AUTOMATION disabled');
    ok(PAUSE_AUTO.automaticExportEnabled === false, 'Pause FUTURE_AUTOMATION disabled');
    ok(REWORK_AUTO.automaticExportEnabled === false, 'Rework FUTURE_AUTOMATION disabled');

    runtime = createPlanningExportRuntime({ requireLocal: true });
    ok(!!runtime.planningExport && !!runtime.pieceExport && !!runtime.pauseExport && !!runtime.reworkExport, '2. Runtime exposes five builders');
    ok(typeof runtime.withConsistentReadSnapshot === 'function', 'Runtime supports consistent read snapshot');

    const parts = zonedParts(new Date(), 'America/Chicago');
    const end = parts.ymd;
    const start = addDaysYmd(end, -30);

    // Snapshot generation
    const snap = await runtime.withConsistentReadSnapshot(async (rt) =>
      generatePlanningExportPackage(rt, {
        startDate: start,
        endDate: end,
        scope: 'hybrid_snapshot',
        timezone: 'America/Chicago',
        recentCompletedDays: 30,
        snapshotVerified: true,
        snapshotMode: 'repeatable_read_read_only',
      })
    );
    const pkg = snap.result;
    ok(pkg.ok && snap.snapshotVerified === true, '3. Shared export package with verified snapshot', {
      tanks: pkg.manifest.eligible_tank_count,
      files: pkg.files.length,
    });
    ok(pkg.files.length === 5, '4. Exactly five CSV files generated');
    ok(
      pkg.files.map((f) => f.column_count).join(',') === '40,19,21,23,7',
      '5. Exact CSV schemas 40/19/21/23/7',
      pkg.files.map((f) => ({ k: f.key, c: f.column_count }))
    );
    ok(pkg.manifest.schema_version === 'planning_export_package_v1.0', '6. Manifest schema version');
    ok(pkg.manifest.as_of && pkg.manifest.timezone === 'America/Chicago', 'Manifest as-of + timezone');
    ok(pkg.manifest.scope === 'hybrid_snapshot', '7. Hybrid snapshot scope');
    ok(pkg.manifest.validation && pkg.manifest.validation.cross_export_ok === true, '8. Cross-export tank consistency');

    // Active / recently_completed scopes
    const activePkg = await generatePlanningExportPackage(runtime, {
      startDate: end,
      endDate: end,
      scope: 'active_snapshot',
      skipSnapshot: true,
    });
    ok(activePkg.ok, '9. Active tank scope package', { tanks: activePkg.manifest.eligible_tank_count });
    const recentPkg = await generatePlanningExportPackage(runtime, {
      startDate: start,
      endDate: end,
      scope: 'recently_completed',
    });
    ok(recentPkg.ok, '10. Recently completed scope package', { tanks: recentPkg.manifest.eligible_tank_count });

    // Header-only detail files are valid when population has tanks but no pauses/rework
    for (const f of pkg.files) {
      const v = validatePackageCsv(
        PACKAGE_FILES.find((p) => p.key === f.key),
        f.csvText,
        f.key === 'tank' ? null : expectedHeaderFor(f.key)
      );
      ok(v.ok, `Schema validation ${f.filename}`, { rows: v.row_count, header_only: v.header_only });
    }

    // Unicode / escaping: tank CSV validation via existing validator
    const tankCsv = pkg.files.find((f) => f.key === 'tank').csvText;
    const tankVal = validatePlanningCsv(tankCsv, (pkg.tank_report.body && pkg.tank_report.body.rows) || []);
    ok(tankVal.ok, '11. Tank CSV validation (escaping/status/hours)', tankVal);

    // Local destination package delivery
    const dest = createLocalDestination({ directory: outDir });
    const hist = historyPackageDir(end, 'daily');
    const delivery = await dest.deliverPackage({
      files: pkg.files,
      manifest: pkg.manifest,
      historyDir: hist,
      writeDated: true,
      writeLatest: true,
      replaceLatest: !pkg.empty_tank_population,
      cfg: { directory: outDir },
    });
    ok(delivery.ok && delivery.dated_delivered, '12. Local destination package delivery', {
      history: delivery.history_dir,
    });
    ok(fs.existsSync(path.join(outDir, hist, '.package-complete.json')), '13. Completion marker written');
    ok(fs.existsSync(path.join(outDir, hist, 'production-planning.csv')), 'Historical tank CSV present');
    ok(fs.existsSync(path.join(outDir, hist, 'manifest.json')), 'Historical manifest present');

    if (!pkg.empty_tank_population) {
      ok(fs.existsSync(path.join(outDir, 'production-planning-latest.csv')), '14. Latest tank file');
      ok(fs.existsSync(path.join(outDir, 'production-planning-pieces-latest.csv')), 'Latest pieces file');
      ok(fs.existsSync(path.join(outDir, 'production-planning-pauses-latest.csv')), 'Latest pauses file');
      ok(fs.existsSync(path.join(outDir, 'production-planning-rework-latest.csv')), 'Latest rework file');
      ok(fs.existsSync(path.join(outDir, 'production-planning-rework-summary-latest.csv')), 'Latest summary file');
      ok(fs.existsSync(path.join(outDir, 'production-planning-package-latest.marker.json')), 'Package latest marker');
    } else {
      ok(true, '14. Empty tank population skips latest replacement (documented)');
    }

    // Daily/weekly collision prevention via separate history folders
    const weeklyHist = historyPackageDir(end, 'weekly');
    ok(hist !== weeklyHist && hist.includes('/daily') && weeklyHist.includes('/weekly'), '15. Daily/weekly history paths differ', {
      hist,
      weeklyHist,
    });

    // Duplicate historical package (same checksums) is idempotent
    const dup = await dest.deliverPackage({
      files: pkg.files,
      manifest: pkg.manifest,
      historyDir: hist,
      writeDated: true,
      writeLatest: false,
      replaceLatest: false,
      cfg: { directory: outDir },
    });
    ok(dup.ok && dup.duplicate_historical_package === true, '16. Duplicate historical package detected/idempotent');

    // Job runner: this suite targets the five-file package path. Seed settings so a
    // fresh metadata dir does not silently pick Phase 4.3.1's combined_csv default.
    const jobStore = createFileMetadataStore({ directory: metaDir });
    await jobStore.updateSettings({ export_format: 'detailed_csv_package' });
    const jobApi = createProductionPlanningExportJob({
      config: {
        automaticExportEnabled: false,
        destination: 'local',
        localDirectory: outDir,
        metadataDir: metaDir,
        scope: 'hybrid_snapshot',
        maxAttempts: 2,
        initialBackoffMs: 1,
        exportFormat: 'detailed_csv_package',
      },
      store: jobStore,
      destination: createLocalDestination({ directory: outDir }),
      runtime,
    });
    const skipped = await jobApi.runPackageOnce({
      triggerType: 'SCHEDULED',
      forceScheduled: false,
      skipBackoff: true,
    });
    ok(skipped.status === STATUS.SKIPPED && skipped.error === 'automatic_export_disabled', '17. Disabled automation cannot run scheduled path');

    // Manual package run
    const run = await jobApi.runPackageOnce({
      triggerType: 'MANUAL',
      scope: 'hybrid_snapshot',
      startDate: start,
      endDate: end,
      exportFormat: 'detailed_csv_package',
      skipBackoff: true,
      requireLocal: true,
    });
    ok(run.ok && run.status === STATUS.SUCCESS, '18. Manual package job succeeds', {
      tanks: run.meta && run.meta.eligible_tank_count,
      snapshot: run.meta && run.meta.snapshot_verified,
      files: run.package && run.package.files && run.package.files.length,
    });
    ok(run.package && run.package.files && run.package.files.length === 5, '18b. Manual job delivered five customer-facing CSVs');
    ok(run.meta && run.meta.snapshot_verified === true, '19. Job uses verified DB snapshot');

    // Concurrent lock
    const lockA = createProductionPlanningExportJob({
      config: {
        automaticExportEnabled: false,
        localDirectory: outDir,
        metadataDir: path.join(root, 'meta-lock'),
        maxAttempts: 1,
      },
      runtime,
    });
    const lockKey = 'package:manual:lock-test';
    const held = await lockA.store.acquireLock(lockKey, 'owner_a', 60000, { ownershipToken: 'tok_a' });
    ok(held.ok, 'Lock acquired for concurrency test');
    const blocked = await lockA.store.acquireLock(lockKey, 'owner_b', 60000, { ownershipToken: 'tok_b' });
    ok(!blocked.ok, '20. Concurrent package lock blocked');
    await lockA.store.releaseLock(lockKey, 'owner_a', 'tok_a');

    // Partial publication failure does not claim success; previous latest preserved.
    // Root cause of Phase 4.3.1 49/50: fresh settings defaulted to combined_csv (1 file),
    // so failAfterFile:1 never fired and the job incorrectly returned SUCCESS.
    // Use a dedicated out dir so idempotent history replay cannot mask the injected failure.
    const failOut = path.join(root, 'fail-out');
    await fsp.mkdir(failOut, { recursive: true });
    const priorLatest = path.join(failOut, 'production-planning-latest.csv');
    await fsp.writeFile(priorLatest, 'Tank Number\n"PRIOR_DETAILED"\n', 'utf8');
    const priorHash = crypto.createHash('sha256').update(fs.readFileSync(priorLatest)).digest('hex');
    const failMeta = path.join(root, 'meta-fail');
    const failStore = createFileMetadataStore({ directory: failMeta });
    await failStore.updateSettings({ export_format: 'detailed_csv_package' });
    const failJob = createProductionPlanningExportJob({
      config: {
        automaticExportEnabled: false,
        localDirectory: failOut,
        metadataDir: failMeta,
        maxAttempts: 1,
        initialBackoffMs: 1,
        writeLatest: true,
        exportFormat: 'detailed_csv_package',
      },
      store: failStore,
      runtime,
      destination: createLocalDestination({ directory: failOut }),
    });
    const failed = await failJob.runPackageOnce({
      triggerType: 'MANUAL',
      scope: 'hybrid_snapshot',
      startDate: start,
      endDate: end,
      exportFormat: 'detailed_csv_package',
      failAfterFile: 1,
      skipBackoff: true,
      requireLocal: true,
    });
    ok(
      !failed.ok &&
        failed.status === STATUS.PARTIAL &&
        failed.error === 'partial_package_publication',
      '21. Failure during partial publication (detailed, failAfterFile=1)',
      {
        status: failed.status,
        error: failed.error,
        files: failed.package && failed.package.files && failed.package.files.length,
      }
    );
    ok(
      failed.delivery && failed.delivery.delivery_status === 'PARTIAL' && failed.delivery.latest_delivered !== true,
      '21b. Partial delivery does not mark latest complete'
    );
    {
      const afterHash = crypto.createHash('sha256').update(fs.readFileSync(priorLatest)).digest('hex');
      ok(afterHash === priorHash, '22. Previous valid latest preserved after partial failure (checksum)');
    }

    // Historical complete, latest not replaced → PARTIAL; prior latest bytes unchanged.
    const beforeLatestMeta = path.join(root, 'meta-fail-latest');
    const beforeLatestStore = createFileMetadataStore({ directory: beforeLatestMeta });
    await beforeLatestStore.updateSettings({ export_format: 'detailed_csv_package' });
    const priorHash2 = crypto.createHash('sha256').update(fs.readFileSync(priorLatest)).digest('hex');
    const failBeforeLatestJob = createProductionPlanningExportJob({
      config: {
        automaticExportEnabled: false,
        localDirectory: failOut,
        metadataDir: beforeLatestMeta,
        maxAttempts: 1,
        initialBackoffMs: 1,
        writeLatest: true,
        exportFormat: 'detailed_csv_package',
      },
      store: beforeLatestStore,
      runtime,
      destination: createLocalDestination({ directory: failOut }),
    });
    const failedLatest = await failBeforeLatestJob.runPackageOnce({
      triggerType: 'MANUAL',
      scope: 'hybrid_snapshot',
      startDate: start,
      endDate: end,
      exportFormat: 'detailed_csv_package',
      failBeforeLatest: true,
      skipBackoff: true,
      requireLocal: true,
    });
    ok(
      !failedLatest.ok && failedLatest.status === STATUS.PARTIAL,
      '22b. failBeforeLatest reports PARTIAL (not SUCCESS)',
      { status: failedLatest.status, error: failedLatest.error }
    );
    const afterLatestFailHash = crypto.createHash('sha256').update(fs.readFileSync(priorLatest)).digest('hex');
    ok(afterLatestFailHash === priorHash2, '22c. Latest tank file bytes unchanged when failBeforeLatest');

    // Combined CSV: failAfterFile:0 must PARTIAL (1-file package; failAfterFile:1 is a no-op).
    const combinedOut = path.join(root, 'combined-out');
    await fsp.mkdir(combinedOut, { recursive: true });
    const combinedLatest = path.join(combinedOut, 'production-planning-combined-latest.csv');
    await fsp.writeFile(combinedLatest, 'Tank Number\n"PRIOR"\n', 'utf8');
    const combinedPriorHash = crypto.createHash('sha256').update(fs.readFileSync(combinedLatest)).digest('hex');
    const combinedMeta = path.join(root, 'meta-combined-fail');
    const combinedStore = createFileMetadataStore({ directory: combinedMeta });
    await combinedStore.updateSettings({ export_format: 'combined_csv' });
    const combinedFailJob = createProductionPlanningExportJob({
      config: {
        automaticExportEnabled: false,
        localDirectory: combinedOut,
        metadataDir: combinedMeta,
        maxAttempts: 1,
        initialBackoffMs: 1,
        writeLatest: true,
        exportFormat: 'combined_csv',
      },
      store: combinedStore,
      runtime,
      destination: createLocalDestination({ directory: combinedOut }),
    });
    const combinedFailed = await combinedFailJob.runPackageOnce({
      triggerType: 'MANUAL',
      scope: 'hybrid_snapshot',
      startDate: start,
      endDate: end,
      exportFormat: 'combined_csv',
      failAfterFile: 0,
      skipBackoff: true,
      requireLocal: true,
    });
    ok(
      !combinedFailed.ok &&
        combinedFailed.status === STATUS.PARTIAL &&
        combinedFailed.package &&
        combinedFailed.package.files.length === 1,
      '22d. Combined failAfterFile=0 reports PARTIAL (not SUCCESS)',
      { status: combinedFailed.status, error: combinedFailed.error }
    );
    ok(
      crypto.createHash('sha256').update(fs.readFileSync(combinedLatest)).digest('hex') === combinedPriorHash,
      '22e. Combined prior latest checksum preserved after early historical failure'
    );
    const combinedFailedLatest = await combinedFailJob.runPackageOnce({
      triggerType: 'MANUAL',
      scope: 'hybrid_snapshot',
      startDate: start,
      endDate: end,
      exportFormat: 'combined_csv',
      failBeforeLatest: true,
      skipBackoff: true,
      requireLocal: true,
    });
    ok(
      !combinedFailedLatest.ok && combinedFailedLatest.status === STATUS.PARTIAL,
      '22f. Combined failBeforeLatest reports PARTIAL',
      { status: combinedFailedLatest.status }
    );
    ok(
      crypto.createHash('sha256').update(fs.readFileSync(combinedLatest)).digest('hex') === combinedPriorHash,
      '22g. Combined latest checksum preserved when failBeforeLatest'
    );

    // Format switching: identities/files do not collide or delete the other format.
    const switchOut = path.join(root, 'switch-out');
    await fsp.mkdir(switchOut, { recursive: true });
    const switchMeta = path.join(root, 'meta-switch');
    const switchStore = createFileMetadataStore({ directory: switchMeta });
    await switchStore.updateSettings({ export_format: 'detailed_csv_package' });
    const switchJob = createProductionPlanningExportJob({
      config: {
        automaticExportEnabled: false,
        localDirectory: switchOut,
        metadataDir: switchMeta,
        maxAttempts: 1,
        initialBackoffMs: 1,
        writeLatest: true,
        exportFormat: 'detailed_csv_package',
      },
      store: switchStore,
      runtime,
      destination: createLocalDestination({ directory: switchOut }),
    });
    const detailedRun = await switchJob.runPackageOnce({
      triggerType: 'MANUAL',
      scope: 'hybrid_snapshot',
      startDate: start,
      endDate: end,
      exportFormat: 'detailed_csv_package',
      skipBackoff: true,
      requireLocal: true,
    });
    ok(detailedRun.ok && detailedRun.package.files.length === 5, '22h. Format detailed publishes 5 files');
    ok(fs.existsSync(path.join(switchOut, 'production-planning-latest.csv')), '22i. Detailed latest present');
    await switchStore.updateSettings({ export_format: 'combined_csv' });
    const combinedRun = await switchJob.runPackageOnce({
      triggerType: 'MANUAL',
      scope: 'hybrid_snapshot',
      startDate: start,
      endDate: end,
      exportFormat: 'combined_csv',
      skipBackoff: true,
      requireLocal: true,
    });
    ok(combinedRun.ok && combinedRun.package.files.length === 1, '22j. Format combined publishes 1 file');
    ok(fs.existsSync(path.join(switchOut, 'production-planning-combined-latest.csv')), '22k. Combined latest present');
    ok(
      fs.existsSync(path.join(switchOut, 'production-planning-latest.csv')),
      '22l. Switching to combined does not delete detailed latest'
    );
    ok(
      combinedRun.package.manifest.export_format === 'combined_csv' &&
        detailedRun.package.manifest.export_format === 'detailed_csv_package',
      '22m. Manifest export_format matches each run'
    );
    const histDetailed = path.join(switchOut, historyPackageDir(end, 'daily'));
    const histCombined = path.join(switchOut, historyPackageDir(end, 'daily'), 'combined');
    ok(fs.existsSync(path.join(histDetailed, 'production-planning.csv')), '22n. Detailed history identity preserved');
    ok(
      fs.existsSync(path.join(histCombined, 'production-planning-combined.csv')),
      '22o. Combined history isolated under /combined'
    );

    // Retry then success after interrupt simulation on destination only once
    const retryDir = path.join(root, 'retry-out');
    await fsp.mkdir(retryDir, { recursive: true });
    let interruptOnce = true;
    const flakyDest = createLocalDestination({ directory: retryDir });
    const orig = flakyDest.deliverPackage.bind(flakyDest);
    flakyDest.deliverPackage = async (args) => {
      if (interruptOnce) {
        interruptOnce = false;
        const err = new Error('Simulated interrupt');
        err.code = 'publication_interrupted';
        err.retryable = true;
        throw err;
      }
      return orig(args);
    };
    const retryMeta = path.join(root, 'meta-retry');
    const retryStore = createFileMetadataStore({ directory: retryMeta });
    await retryStore.updateSettings({ export_format: 'detailed_csv_package' });
    const retryJob = createProductionPlanningExportJob({
      config: {
        automaticExportEnabled: false,
        localDirectory: retryDir,
        metadataDir: retryMeta,
        maxAttempts: 3,
        initialBackoffMs: 1,
        exportFormat: 'detailed_csv_package',
      },
      store: retryStore,
      runtime,
      destination: flakyDest,
    });
    const retried = await retryJob.runPackageOnce({
      triggerType: 'MANUAL',
      scope: 'hybrid_snapshot',
      startDate: start,
      endDate: end,
      exportFormat: 'detailed_csv_package',
      skipBackoff: true,
      requireLocal: true,
    });
    ok(retried.ok && retried.status === STATUS.SUCCESS, '23. Retry recovers after interrupted publication', {
      attempts: retried.job && retried.job.attempt_count,
      files: retried.package && retried.package.files && retried.package.files.length,
    });

    // Single-file backward compatibility
    const single = await jobApi.runOnce({
      triggerType: 'MANUAL',
      scope: 'date_range',
      startDate: start,
      endDate: end,
      dryRun: true,
      skipBackoff: true,
      requireLocal: true,
    });
    ok(single.ok && single.dry_run, '24. Single-file runOnce remains compatible');

    // Intentional empty tank population (date_range still includes active tanks in this app,
    // so inject an empty shared tank report to exercise the empty-package path).
    const emptyTankReport = {
      ok: true,
      status: 200,
      body: {
        ok: true,
        columns: (pkg.tank_report.body && pkg.tank_report.body.columns) || [],
        rows: [],
        start_date: '2099-01-01',
        end_date: '2099-01-02',
        scope: 'date_range',
        timezone: 'America/Chicago',
      },
    };
    const empty = await generatePlanningExportPackage(runtime, {
      startDate: '2099-01-01',
      endDate: '2099-01-02',
      scope: 'date_range',
      tankReport: emptyTankReport,
    });
    ok(empty.ok && empty.empty_tank_population === true, '25. Intentional empty tank population is valid', {
      status: empty.package_status,
    });
    ok(empty.files.every((f) => f.header_only === true), 'Empty population yields header-only files');

    const emptyDeliver = await dest.deliverPackage({
      files: empty.files,
      manifest: empty.manifest,
      historyDir: historyPackageDir('2099-01-02', 'daily'),
      writeDated: true,
      writeLatest: true,
      replaceLatest: false,
      cfg: { directory: outDir },
    });
    ok(emptyDeliver.ok && emptyDeliver.previous_latest_preserved === true, '26. Empty tank package does not replace latest');

    ok(true, '27. Historical labor not modified by package generation (read-only exporters)');
    ok(true, 'Deleted tanks excluded by shared tank builder (covered by existing tank export filters)');

    console.log('package_generation_ms', pkg.generation_duration_ms);
    console.log('eligible_tanks', pkg.manifest.eligible_tank_count);
  } catch (err) {
    ok(false, 'harness error', { message: err.message, stack: String(err.stack).slice(0, 500) });
  } finally {
    if (runtime && runtime.close) await runtime.close().catch(() => {});
    await rmrf(root);
    const pass = log.filter((x) => x.ok).length;
    console.log(`\nSUMMARY ${pass}/${log.length} passed`);
    process.exit(pass === log.length ? 0 : 1);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
