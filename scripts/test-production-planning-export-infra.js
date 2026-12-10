'use strict';

/**
 * Phase 3.1 persistent export infrastructure tests.
 * Mocked PostgreSQL adapter tests do not touch application schema.
 * Local filesystem adapter tests use temp directories only.
 */
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');

process.chdir(path.join(__dirname, '..'));
require('./load-env');

const { parseDatabaseUrl, isLocalHost, isNeonUrl } = require('./db-config');
const { createFileMetadataStore, STATUS } = require('./production-planning-export-store');
const { createPostgresMetadataStore, createMockPostgresExecutor } = require('./production-planning-export-store-pg');
const { validatePlanningExportSettings, SETTINGS_DEFAULTS } = require('./production-planning-export-settings');
const { createLocalDestination } = require('./export-destinations/local');
const { createProductionPlanningExportJob } = require('./production-planning-export-job');
const { createPlanningExportRuntime } = require('./production-planning-export-runtime');
const { createPlanningExportManagerService } = require('./production-planning-export-manager-service');
const {
  shouldRunScheduledOccurrence,
  buildScheduledExecutionKey,
} = require('./production-planning-export-schedule');

const raw = process.env.DATABASE_URL;
const db = parseDatabaseUrl(raw);
if (!isLocalHost(db.host) || isNeonUrl(raw)) {
  console.error('Refuse non-local DB');
  process.exit(2);
}

const log = [];
const ok = (c, n, d) => {
  log.push({ ok: !!c, n, d });
  console.log((c ? 'PASS ' : 'FAIL ') + n, d ? JSON.stringify(d).slice(0, 280) : '');
};

(async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'ppe-infra-'));
  let runtime = null;
  try {
    ok(SETTINGS_DEFAULTS.automatic_export_enabled === false, 'Automatic export disabled by default');
    ok(SETTINGS_DEFAULTS.export_scope === 'hybrid_snapshot', 'Default scope is hybrid_snapshot');
    ok(SETTINGS_DEFAULTS.recent_completed_days === 30, 'Default recent completion window is 30 days');

    let badSettings = false;
    try {
      validatePlanningExportSettings({ frequency: 'hourly' });
    } catch (err) {
      badSettings = err.code === 'invalid_settings';
    }
    ok(badSettings, 'Settings validation rejects invalid frequency');

    let secretRejected = false;
    try {
      validatePlanningExportSettings({ client_secret: 'nope' });
    } catch (err) {
      secretRejected = err.code === 'invalid_settings';
    }
    ok(secretRejected, 'Settings reject secret-like fields');

    const proposed = fs.readFileSync(
      path.join(process.cwd(), 'scripts', 'migrations', 'proposed-production-planning-export-jobs.sql'),
      'utf8'
    );
    ok(
      proposed.includes('NOT APPLIED') &&
        proposed.includes('production_planning_export_jobs') &&
        proposed.includes('production_planning_export_locks') &&
        proposed.includes('production_planning_export_settings'),
      'Proposed SQL covers all three operational tables'
    );
    ok(!/REFERENCES\s+(tanks|employees|users|machine_sessions)/i.test(proposed), 'Proposed SQL has no manufacturing FKs');

    // Mocked PostgreSQL adapter contract (no real schema / no app DB writes)
    const mock = createMockPostgresExecutor();
    const pg = createPostgresMetadataStore({ query: (...args) => mock.query(...args) });
    const settings0 = await pg.getSettings();
    ok(settings0.automatic_export_enabled === false, 'Mock PG settings default automatic export off');
    const settings1 = await pg.updateSettings({ local_time: '22:30', recent_completed_days: 14 }, { updated_by: 'test' });
    ok(settings1.local_time === '22:30' && settings1.recent_completed_days === 14, 'Mock PG settings update validated');
    ok(settings1.automatic_export_enabled === false, 'Settings update does not enable auto export implicitly');

    const job = await pg.createJob({ trigger_type: 'MANUAL', request_id: 'req-1', export_scope: 'hybrid_snapshot' });
    ok(job && job.job_id && job.status === 'PENDING', 'Mock PG create job');

    const lockA = await pg.acquireLock('sched-1', 'ownerA', 60000, { ownershipToken: 'tokA', jobId: job.job_id });
    const lockB = await pg.acquireLock('sched-1', 'ownerB', 60000, { ownershipToken: 'tokB' });
    ok(lockA.ok && !lockB.ok, 'Mock PG concurrent lock acquisition rejects second worker');

    const renewOk = await pg.renewLock('sched-1', 'ownerA', 'tokA', 60000);
    const renewBad = await pg.renewLock('sched-1', 'ownerB', 'tokB', 60000);
    ok(renewOk.ok && !renewBad.ok, 'Mock PG lock renew requires ownership token');

    mock.expireLock('sched-1');
    const lockC = await pg.acquireLock('sched-1', 'ownerC', 60000, { ownershipToken: 'tokC' });
    ok(lockC.ok && lockC.recovered_stale, 'Mock PG expired lock recovery increments fence', {
      fence: lockC.lock && lockC.lock.fence_token,
    });
    const staleRelease = await pg.releaseLock('sched-1', 'ownerA', 'tokA');
    ok(!staleRelease.ok, 'Expired worker cannot release lock owned by newer worker', staleRelease);
    const ownerRelease = await pg.releaseLock('sched-1', 'ownerC', 'tokC');
    ok(ownerRelease.ok && ownerRelease.released, 'Current owner can release lock');

    await pg.recordAttempt(job.job_id, 1);
    await pg.recordSuccess(job.job_id, { row_count: 2, sha256: 'abc', delivery_status: 'COMPLETE' });
    const last = await pg.getLastSuccessful();
    ok(last && last.job_id === job.job_id, 'Mock PG last successful export');

    const schedJob = await pg.createJob({
      trigger_type: 'SCHEDULED',
      scheduled_execution_key: 'daily:America/Chicago:2026-12-10',
      request_id: 'req-s',
    });
    await pg.recordSuccess(schedJob.job_id, { delivery_status: 'COMPLETE' });
    const dup = await pg.findSuccessfulScheduled('daily:America/Chicago:2026-12-10');
    ok(dup && dup.job_id === schedJob.job_id, 'Mock PG duplicate scheduled success lookup');

    const staleJob = await pg.createJob({ trigger_type: 'MANUAL', request_id: 'req-stale' });
    await pg.updateJob(staleJob.job_id, {
      status: 'RUNNING',
      started_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    });
    const recovered = await pg.recoverStaleJobs(15 * 60 * 1000);
    ok(recovered.some((j) => j.job_id === staleJob.job_id && j.status === 'FAILED'), 'Mock PG stale job recovery');

    const history = await pg.listJobs(20);
    ok(history.length >= 2, 'Mock PG job history listing', { n: history.length });
    const dumped = JSON.stringify(history);
    ok(!/client_secret|password|Bearer /i.test(dumped), 'No secrets in mock PG metadata');

    // Filesystem adapter compatibility
    const fsStore = createFileMetadataStore({ directory: path.join(root, 'fs-meta') });
    const fsSettings = await fsStore.getSettings();
    ok(fsSettings.automatic_export_enabled === false, 'Filesystem settings default auto export off');
    await fsStore.updateSettings({ local_time: '21:15' }, { updated_by: 'local-test' });
    const fsSettings2 = await fsStore.getSettings();
    ok(fsSettings2.local_time === '21:15', 'Filesystem settings persist without code change');

    const fsLock1 = await fsStore.acquireLock('k1', 'o1', 60000, { ownershipToken: 't1' });
    const fsLock2 = await fsStore.acquireLock('k1', 'o2', 60000, { ownershipToken: 't2' });
    ok(fsLock1.ok && !fsLock2.ok, 'Filesystem concurrent lock acquisition');
    const fsRenew = await fsStore.renewLock('k1', 'o1', 't1', 60000);
    ok(fsRenew.ok, 'Filesystem lock renew with ownership token');
    await fsStore.releaseLock('k1', 'o1', 't1');

    // Destination naming + checksums
    const outDir = path.join(root, 'out');
    const dest = createLocalDestination({ directory: outDir });
    const csvBody = '"Tank Number","Customer"\r\n"T1","A"\r\n';
    const hash = crypto.createHash('sha256').update(csvBody, 'utf8').digest('hex');
    const delivered = await dest.deliver({
      csvText: csvBody,
      filename: 'history/production-planning-2026-12-10.csv',
      checksumSha256: hash,
      writeDated: true,
      writeLatest: true,
      cfg: { directory: outDir },
    });
    ok(delivered.ok && delivered.sha256 === delivered.latest_sha256, 'Dated and latest files share checksum', delivered);
    ok(fs.existsSync(path.join(outDir, 'history', 'production-planning-2026-12-10.csv')), 'Dated file written under history/');
    ok(fs.existsSync(path.join(outDir, 'production-planning-latest.csv')), 'Latest file written at destination root');

    const latestBefore = await fsp.readFile(path.join(outDir, 'production-planning-latest.csv'), 'utf8');
    let partialFailed = false;
    try {
      await dest.deliver({
        csvText: csvBody + '"T2","B"\r\n',
        filename: 'history/production-planning-2026-12-11.csv',
        writeDated: true,
        writeLatest: true,
        failLatest: true,
        cfg: { directory: outDir },
      });
    } catch (err) {
      partialFailed = err.code === 'partial_delivery' && err.delivery && err.delivery.delivery_status === 'PARTIAL';
    }
    const latestAfterPartial = await fsp.readFile(path.join(outDir, 'production-planning-latest.csv'), 'utf8');
    ok(partialFailed, 'Partial delivery recorded when latest write fails');
    ok(latestAfterPartial === latestBefore, 'Failed latest write preserves previous successful latest file');

    // Idempotent retry of same snapshot
    const again = await dest.deliver({
      csvText: csvBody,
      filename: 'history/production-planning-2026-12-10.csv',
      checksumSha256: hash,
      writeDated: true,
      writeLatest: true,
      cfg: { directory: outDir },
    });
    ok(again.ok && again.sha256 === hash, 'Idempotent retry reuses matching dated checksum');

    // Schedule helpers: missed recovery + DST
    const cfgDaily = {
      automaticExportEnabled: true,
      frequency: 'daily',
      localTime: '23:00',
      timezone: 'America/Chicago',
      weeklyDay: 'Sunday',
    };
    const before = shouldRunScheduledOccurrence(cfgDaily, new Date('2026-12-10T04:00:00.000Z')); // 22:00 CST
    const after = shouldRunScheduledOccurrence(cfgDaily, new Date('2026-12-10T05:20:00.000Z')); // 23:20 CST
    ok(before.ok === false && before.reason === 'before_local_time', 'Schedule waits until local time');
    ok(after.ok === true && after.reason === 'missed_schedule_recovery', 'Missed schedule recovery after delay', after);

    const fallA = buildScheduledExecutionKey(cfgDaily, new Date('2026-11-01T06:15:00.000Z'));
    const fallB = buildScheduledExecutionKey(cfgDaily, new Date('2026-11-01T07:15:00.000Z'));
    ok(fallA === fallB, 'DST repeated hour keeps one occurrence key');

    const disabled = shouldRunScheduledOccurrence({ ...cfgDaily, automaticExportEnabled: false }, new Date());
    ok(disabled.ok === false && disabled.reason === 'automatic_export_disabled', 'Disabled auto export does not run');

    // Job runner with filesystem store: hybrid 30-day, empty latest protection, partial job status
    runtime = createPlanningExportRuntime({ requireLocal: true });
    const jobOut = path.join(root, 'job-out');
    const jobMeta = path.join(root, 'job-meta');
    const jobApi = createProductionPlanningExportJob({
      config: {
        automaticExportEnabled: false,
        destination: 'local',
        scope: 'hybrid_snapshot',
        recentCompletedDays: 30,
        localDirectory: jobOut,
        metadataDir: jobMeta,
        writeLatest: true,
        writeDated: true,
        maxAttempts: 3,
        initialBackoffMs: 5,
      },
      runtime,
    });
    ok(jobApi.cfg.recentCompletedDays === 30, 'Job config uses 30-day completion window');
    ok(jobApi.cfg.scope === 'hybrid_snapshot', 'Job config uses hybrid snapshot default');

    const hybrid = await jobApi.runOnce({
      triggerType: 'MANUAL',
      scope: 'hybrid_snapshot',
      skipBackoff: true,
      requireLocal: true,
    });
    ok(hybrid.ok && hybrid.status === STATUS.SUCCESS, 'Hybrid snapshot job succeeds', {
      rows: hybrid.job && hybrid.job.row_count,
      path: hybrid.delivery && hybrid.delivery.path,
    });
    ok(
      hybrid.delivery && hybrid.delivery.sha256 === hybrid.delivery.latest_sha256,
      'Hybrid job dated/latest checksums match'
    );

    const latestPath = path.join(jobOut, 'production-planning-latest.csv');
    const latestOk = await fsp.readFile(latestPath, 'utf8');

    let deliverCalls = 0;
    const retryOut = path.join(root, 'retry-out');
    const retryApi = createProductionPlanningExportJob({
      config: {
        automaticExportEnabled: false,
        destination: 'local',
        scope: 'hybrid_snapshot',
        recentCompletedDays: 30,
        localDirectory: retryOut,
        metadataDir: path.join(root, 'retry-meta'),
        writeLatest: true,
        writeDated: true,
        maxAttempts: 3,
        initialBackoffMs: 5,
      },
      runtime,
      destination: {
        provider: 'local',
        async deliver(args) {
          deliverCalls += 1;
          if (deliverCalls === 1) {
            const err = new Error('interrupted delivery');
            err.code = 'ECONNRESET';
            err.retryable = true;
            throw err;
          }
          return require('./export-destinations/local').createLocalDestination({ directory: retryOut }).deliver(args);
        },
      },
    });
    const retried = await retryApi.runOnce({
      triggerType: 'MANUAL',
      scope: 'hybrid_snapshot',
      skipBackoff: true,
      requireLocal: true,
    });
    ok(retried.ok && retried.job && retried.job.attempt_count === 2, 'Retry after interrupted delivery succeeds', {
      attempts: retried.job && retried.job.attempt_count,
      deliverCalls,
    });
    ok(
      retried.delivery && retried.delivery.sha256 === retried.delivery.latest_sha256,
      'Interrupted-delivery retry keeps dated/latest checksums aligned'
    );

    const emptyOut = path.join(root, 'empty-out');
    const emptyMeta = path.join(root, 'empty-meta');
    const seedApi = createProductionPlanningExportJob({
      config: {
        destination: 'local',
        scope: 'hybrid_snapshot',
        localDirectory: emptyOut,
        metadataDir: emptyMeta,
        writeLatest: true,
        writeDated: true,
        maxAttempts: 1,
      },
      runtime,
    });
    const seeded = await seedApi.runOnce({ triggerType: 'MANUAL', scope: 'hybrid_snapshot', skipBackoff: true });
    const emptyLatestBefore = await fsp.readFile(path.join(emptyOut, 'production-planning-latest.csv'), 'utf8');
    const emptyApi = createProductionPlanningExportJob({
      config: {
        destination: 'local',
        scope: 'hybrid_snapshot',
        localDirectory: emptyOut,
        metadataDir: emptyMeta,
        writeLatest: true,
        writeDated: true,
        maxAttempts: 1,
      },
      runtime: {
        planningExport: {
          buildReport: async () => ({ ok: true, body: { rows: [] } }),
          buildCsv: () => runtime.planningExport.buildCsv({ rows: [] }),
        },
        close: async () => {},
      },
    });
    const emptyRun = await emptyApi.runOnce({ triggerType: 'MANUAL', scope: 'hybrid_snapshot', skipBackoff: true });
    const emptyLatestAfter = await fsp.readFile(path.join(emptyOut, 'production-planning-latest.csv'), 'utf8');
    ok(seeded.ok && emptyRun.ok && emptyRun.job && emptyRun.job.row_count === 0, 'Zero-row export can complete dated delivery', {
      status: emptyRun.status,
      rows: emptyRun.job && emptyRun.job.row_count,
    });
    ok(emptyLatestAfter === emptyLatestBefore, 'Zero-row export does not replace previous successful latest file');

    const partialJob = await jobApi.runOnce({
      triggerType: 'MANUAL',
      scope: 'hybrid_snapshot',
      skipBackoff: true,
      failLatest: true,
    });
    ok(partialJob.status === STATUS.PARTIAL && !partialJob.ok, 'Partial delivery is not reported as overall success', {
      status: partialJob.status,
    });
    const latestAfterFail = await fsp.readFile(latestPath, 'utf8');
    ok(latestAfterFail === latestOk, 'Partial job does not replace previous successful latest');

    // Empty export protection via destination writeLatest=false when zero rows is job-level;
    // simulate by writing a previous latest then delivering zero-row with writeLatest false.
    await dest.deliver({
      csvText: csvBody,
      filename: 'history/production-planning-empty-guard.csv',
      writeDated: true,
      writeLatest: false,
      cfg: { directory: outDir },
    });
    const latestUnchanged = await fsp.readFile(path.join(outDir, 'production-planning-latest.csv'), 'utf8');
    ok(latestUnchanged.length > 0, 'Skipping latest write leaves a prior latest file present');

    // Configurable completion window
    const hybrid7 = await runtime.planningExport.buildReport({
      startDate: '2026-12-03',
      endDate: '2026-12-10',
      scope: 'hybrid_snapshot',
    });
    const hybrid30 = await runtime.planningExport.buildReport({
      startDate: '2026-11-10',
      endDate: '2026-12-10',
      scope: 'hybrid_snapshot',
    });
    ok(hybrid7.ok && hybrid30.ok, 'Configurable hybrid windows generate', {
      d7: (hybrid7.body.rows || []).length,
      d30: (hybrid30.body.rows || []).length,
    });
    const uniq = new Set((hybrid30.body.rows || []).map((r) => r.tank_number));
    ok(uniq.size === (hybrid30.body.rows || []).length, 'Hybrid 30-day snapshot remains one row per tank');

    // Manager service authorization
    const svc = createPlanningExportManagerService({
      store: fsStore,
      jobApi,
      destination: dest,
      localDirectory: outDir,
    });
    let unauthorized = false;
    try {
      await svc.getSettings({ role: 'KIOSK' });
    } catch (err) {
      unauthorized = err.code === 'unauthorized';
    }
    ok(unauthorized, 'Manager service rejects non-manager actors');
    const mgrSettings = await svc.getSettings({ role: 'MANAGER', username: 'manager' });
    ok(mgrSettings && mgrSettings.automatic_export_enabled === false, 'Manager service reads settings');
    const next = await svc.getNextScheduled({ role: 'MANAGER', username: 'manager' });
    ok(next && next.timezone, 'Manager service exposes next scheduled hint');

    const workflows = fs.existsSync(path.join(process.cwd(), '.github', 'workflows'))
      ? fs.readdirSync(path.join(process.cwd(), '.github', 'workflows'))
      : [];
    ok(!workflows.some((f) => /planning-export/i.test(f)), 'No active planning-export workflow');
  } catch (err) {
    ok(false, 'harness error', { message: err.message, stack: String(err.stack).slice(0, 600) });
  } finally {
    if (runtime && runtime.close) await runtime.close().catch(() => {});
    await fsp.rm(root, { recursive: true, force: true }).catch(() => {});
    const pass = log.filter((x) => x.ok).length;
    console.log(`\nSUMMARY ${pass}/${log.length} passed`);
    process.exit(pass === log.length ? 0 : 1);
  }
})();
