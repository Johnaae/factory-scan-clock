'use strict';

/**
 * Phase 4.5 — export history, health, recovery, download authorization tests.
 * Local DB + mock destinations only. Does not activate production automation.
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
const { classifyExportError, displayStatus } = require('./production-planning-export-errors');
const { createPlanningExportHistoryService } = require('./production-planning-export-history-service');
const { createPlanningExportScheduler } = require('./production-planning-export-scheduler');
const { createLocalDestination } = require('./export-destinations/local');
const { createSharePointDestination } = require('./export-destinations/sharepoint');
const { createMockGraphEnvironment } = require('./export-destinations/graph-mock');
const { createPlanningExportRuntime } = require('./production-planning-export-runtime');
const { zonedParts } = require('./production-planning-export-schedule');
const { assertProductionActivationAllowed } = require('./production-planning-export-scheduler');

const raw = process.env.DATABASE_URL;
const db = parseDatabaseUrl(raw);
if (!isLocalHost(db.host) || isNeonUrl(raw) || db.database !== 'factory_scan_clock') {
  console.error('Refuse non-local DB');
  process.exit(2);
}

const log = [];
const ok = (c, n, d) => {
  log.push({ ok: !!c, n, d });
  console.log((c ? 'PASS ' : 'FAIL ') + n, d ? JSON.stringify(d).slice(0, 240) : '');
};

function chicagoInstant(ymd, hm) {
  const [hh, mm] = hm.split(':').map(Number);
  let lo = Date.parse(`${ymd}T00:00:00.000Z`) - 12 * 3600 * 1000;
  let hi = Date.parse(`${ymd}T23:59:59.000Z`) + 12 * 3600 * 1000;
  for (let i = 0; i < 48; i += 1) {
    const mid = Math.floor((lo + hi) / 2);
    const p = zonedParts(new Date(mid), 'America/Chicago');
    const cur = p.hour * 60 + p.minute;
    const want = hh * 60 + mm;
    if (p.ymd < ymd || (p.ymd === ymd && cur < want)) lo = mid + 1;
    else hi = mid;
  }
  return new Date(hi);
}

const manager = { id: 'm1', username: 'mgr', role: 'MANAGER' };
const operator = { id: 'o1', username: 'op', role: 'OPERATOR' };

(async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'ppe-hist-'));
  let runtime = null;
  try {
    ok(displayStatus('RETRY_PENDING') === 'RETRYING', '1. RETRY_PENDING displays as RETRYING');
    ok(displayStatus('SUCCESS') === 'SUCCESS', '2. SUCCESS display unchanged');

    const authFail = classifyExportError({ code: 'sharepoint_forbidden', message: 'denied', retryable: false });
    ok(authFail.disposition === 'admin_attention', '3. Authorization failure → admin_attention', authFail);
    ok(!authFail.retryable, '4. Authorization failure not retryable');

    const tempFail = classifyExportError({
      code: 'publication_interrupted',
      message: 'temp',
      retryable: true,
    });
    ok(tempFail.retryable && tempFail.disposition === 'retryable', '5. Temporary destination failure retryable');

    const partial = classifyExportError({ code: 'partial_delivery', message: 'partial', retryable: true });
    ok(partial.error_category === 'partial_publication', '6. Partial publication classified');

    const secret = classifyExportError({
      code: 'invalid_config',
      message: 'bad Bearer abc.def.ghi password=supersecret postgresql://u:p@h/db',
    });
    ok(
      !/supersecret|Bearer abc|postgresql:\/\/u:p/.test(secret.message),
      '7. Secrets redacted from error messages',
      { message: secret.message }
    );

    runtime = createPlanningExportRuntime({ requireLocal: true });

    async function setup(label, settingsPatch, dest) {
      const meta = path.join(root, `meta-${label}`);
      const out = path.join(root, `out-${label}`);
      await fsp.mkdir(out, { recursive: true });
      const store = createFileMetadataStore({ directory: meta });
      await store.updateSettings({
        automatic_export_enabled: true,
        daily_export_enabled: true,
        daily_export_time: '23:00',
        weekly_export_enabled: false,
        weekly_day: 'Sunday',
        weekly_export_time: '23:00',
        timezone: 'America/Chicago',
        export_format: 'combined_csv',
        destination_provider: 'local',
        export_scope: 'hybrid_snapshot',
        recent_completed_days: 30,
        catch_up_window_minutes: 720,
        ...settingsPatch,
      });
      const destination = dest || createLocalDestination({ directory: out });
      const getJobApi = () => {
        const { createProductionPlanningExportJob } = require('./production-planning-export-job');
        return createProductionPlanningExportJob({
          store,
          runtime,
          destination,
          skipBackoff: true,
          closeRuntime: false,
          config: {
            metadataDir: meta,
            localDirectory: out,
            automaticExportEnabled: true,
            exportFormat: settingsPatch.export_format || 'combined_csv',
            destination: settingsPatch.destination_provider || 'local',
            sharepointLiveEnabled: false,
          },
        });
      };
      const scheduler = createPlanningExportScheduler({
        store,
        metadataDir: meta,
        localDirectory: out,
        runtime,
        destination,
        forceEffectiveLocal: true,
        skipBackoff: true,
        closeRuntime: false,
        getJobApi,
      });
      const history = createPlanningExportHistoryService({
        store,
        localDirectory: out,
        getJobApi,
        forceEffectiveLocal: true,
        allowMockSharePointHealth: true,
        env: {
          PLANNING_EXPORT_SCHEDULER_ENABLED: 'true',
          PLANNING_EXPORT_AUTO_ENABLED: 'true',
          PLANNING_EXPORT_DESTINATION: 'local',
          PLANNING_EXPORT_ALLOW_PRODUCTION: 'false',
        },
      });
      return { store, out, scheduler, history, getJobApi, destination };
    }

    // A: Daily combined success in history
    const A = await setup('A', {});
    const tickA = await A.scheduler.runSchedulerTick({
      now: chicagoInstant('2026-06-02', '23:05'),
      forceScheduled: true,
      requireLocal: true,
    });
    ok(tickA.results.some((r) => r.status === STATUS.SUCCESS), '8. Scenario A daily export succeeds');
    const histA = await A.history.listHistory(manager, { limit: 10 });
    ok(histA.jobs.some((j) => j.trigger === 'DAILY' && j.status === 'SUCCESS'), '9. Daily success appears in history', {
      triggers: histA.jobs.map((j) => j.trigger),
    });
    ok(histA.jobs.some((j) => j.export_format === 'combined_csv' && j.file_count === 1), '10. Combined CSV metadata recorded');

    // B: Weekly separate
    const B = await setup('B', {
      daily_export_enabled: false,
      weekly_export_enabled: true,
      weekly_day: 'Sunday',
    });
    await B.scheduler.runSchedulerTick({
      now: chicagoInstant('2026-06-07', '23:05'),
      forceScheduled: true,
      requireLocal: true,
    });
    const histB = await B.history.listHistory(manager, { trigger: 'WEEKLY' });
    ok(histB.jobs.some((j) => j.trigger === 'WEEKLY' && j.status === 'SUCCESS'), '11. Weekly export appears separately');

    // C: Manual distinguishable
    const manual = await A.getJobApi().runPackageOnce({
      triggerType: 'MANUAL',
      now: chicagoInstant('2026-06-03', '12:00'),
      exportFormat: 'combined_csv',
      skipBackoff: true,
      requireLocal: true,
      initiatedBy: 'manager_test',
    });
    ok(manual.status === STATUS.SUCCESS, '12. Manual export succeeds');
    const histC = await A.history.listHistory(manager, { trigger: 'MANUAL' });
    ok(histC.jobs.some((j) => j.trigger === 'MANUAL'), '13. Manual distinguishable from scheduled');

    // Filters / pagination
    const page1 = await A.history.listHistory(manager, { limit: 1, offset: 0 });
    const page2 = await A.history.listHistory(manager, { limit: 1, offset: 1 });
    ok(page1.jobs.length === 1 && page1.has_more, '14. Pagination returns page size');
    ok(
      !page2.jobs[0] || page2.jobs[0].job_id !== page1.jobs[0].job_id,
      '15. Pagination offset advances'
    );
    const filtFail = await A.history.listHistory(manager, { status: 'FAILED' });
    ok(filtFail.jobs.every((j) => j.status === 'FAILED'), '16. Status filter works');

    // D: Temporary failure then recover
    const D = await setup('D', {});
    let failRemaining = 5;
    const origDeliver = D.destination.deliverPackage.bind(D.destination);
    D.destination.deliverPackage = async (args) => {
      if (failRemaining > 0) {
        failRemaining -= 1;
        const err = new Error('temporary destination failure');
        err.code = 'publication_interrupted';
        err.retryable = true;
        throw err;
      }
      return origDeliver(args);
    };
    const tickD1 = await D.scheduler.runSchedulerTick({
      now: chicagoInstant('2026-07-01', '23:05'),
      forceScheduled: true,
      requireLocal: true,
    });
    ok(tickD1.results.some((r) => r.status === STATUS.FAILED), '17. Temporary failure recorded as FAILED');
    const failedJob = (await D.store.listJobs(10)).find((j) => j.status === STATUS.FAILED);
    ok(failedJob && failedJob.error_code === 'publication_interrupted', '18. Failed history has error_code');
    const recoverD = await D.history.retryExecution(manager, failedJob.job_id, {
      skipBackoff: true,
      requireLocal: true,
    });
    ok(recoverD.ok && recoverD.result && recoverD.result.status === 'SUCCESS', '19. Safe recovery succeeds', {
      status: recoverD.result && recoverD.result.status,
    });
    ok(recoverD.original_job_id === failedJob.job_id, '20. Recovery linked to original job');

    // E: Permanent auth failure — no unlimited retries
    const perm = classifyExportError({
      code: 'sharepoint_forbidden',
      message: 'forbidden',
      retryable: false,
    });
    ok(perm.disposition === 'admin_attention' && !perm.retryable, '21. Permanent authorization failure recorded class');

    // F: Partial publication recovery
    const F = await setup('F', {});
    const jobApiF = F.getJobApi();
    const partialRun = await jobApiF.runPackageOnce({
      triggerType: 'MANUAL',
      now: chicagoInstant('2026-08-01', '12:00'),
      exportFormat: 'combined_csv',
      failBeforeLatest: true,
      skipBackoff: true,
      requireLocal: true,
      initiatedBy: 'partial_test',
    });
    ok(partialRun.status === STATUS.PARTIAL, '22. Partial publication detected', { status: partialRun.status });
    const partialJob = partialRun.job;
    const recoverF = await F.history.retryExecution(manager, partialJob.job_id, {
      recoverPartial: true,
      skipBackoff: true,
      requireLocal: true,
    });
    ok(recoverF.ok, '23. Partial recovery succeeds');

    // G: Duplicate recovery prevention (lock) — second concurrent should fail
    const G = await setup('G', {});
    let failG = 5;
    const origG = G.destination.deliverPackage.bind(G.destination);
    G.destination.deliverPackage = async (args) => {
      if (failG > 0) {
        failG -= 1;
        const err = new Error('temp');
        err.code = 'publication_interrupted';
        err.retryable = true;
        throw err;
      }
      return origG(args);
    };
    await G.scheduler.runSchedulerTick({
      now: chicagoInstant('2026-09-01', '23:05'),
      forceScheduled: true,
      requireLocal: true,
    });
    const failedG = (await G.store.listJobs(5)).find((j) => j.status === STATUS.FAILED);
    // Hold recovery lock then attempt retry
    const lockOwner = 'test_owner';
    const lockTok = crypto.randomUUID();
    await G.store.acquireLock(`recover:${failedG.job_id}`, lockOwner, 60_000, {
      ownershipToken: lockTok,
      jobId: failedG.job_id,
    });
    let dupBlocked = false;
    try {
      await G.history.retryExecution(manager, failedG.job_id, { skipBackoff: true, requireLocal: true });
    } catch (e) {
      dupBlocked = e.code === 'lock_held';
    }
    ok(dupBlocked, '24. Duplicate concurrent recovery blocked by lock');
    await G.store.releaseLock(`recover:${failedG.job_id}`, lockOwner, lockTok);

    // Success not retriable
    const successJob = histA.jobs.find((j) => j.status === 'SUCCESS');
    let successBlocked = false;
    try {
      await A.history.retryExecution(manager, successJob.job_id, { skipBackoff: true });
    } catch (e) {
      successBlocked = e.code === 'success_not_retriable';
    }
    ok(successBlocked, '25. Successful execution cannot be retried as failure');

    // I: Historical download returns original file
    const detailA = await A.history.getExecution(manager, successJob.job_id);
    ok(detailA.execution && detailA.actions.download, '26. Download action available for success');
    const dl = await A.history.downloadHistoricalArtifact(manager, successJob.job_id, {});
    ok(dl.ok && dl.sha256 && dl.buffer && dl.buffer.length > 0, '27. Historical download returns verified bytes', {
      sha: dl.sha256.slice(0, 16),
      bytes: dl.bytes,
    });

    // Path traversal rejected
    let trav = false;
    try {
      await A.history.downloadHistoricalArtifact(manager, successJob.job_id, { filename: '../secret.csv' });
    } catch (e) {
      trav = e.code === 'path_traversal';
    }
    ok(trav, '28. Path traversal rejected');

    // J: Unauthorized
    let unauthHist = false;
    try {
      await A.history.listHistory(operator, {});
    } catch (e) {
      unauthHist = e.code === 'forbidden' || e.status === 403;
    }
    ok(unauthHist, '29. Unauthorized history access rejected');
    let unauthRetry = false;
    try {
      await D.history.retryExecution(operator, failedJob.job_id, {});
    } catch (e) {
      unauthRetry = e.code === 'forbidden' || e.status === 403;
    }
    ok(unauthRetry, '30. Unauthorized retry rejected');
    let unauthDl = false;
    try {
      await A.history.downloadHistoricalArtifact(operator, successJob.job_id, {});
    } catch (e) {
      unauthDl = e.code === 'forbidden' || e.status === 403;
    }
    ok(unauthDl, '31. Unauthorized download rejected');

    // K: Health
    const healthA = await A.history.getHealth(manager);
    ok(healthA.health && ['HEALTHY', 'WARNING', 'UNKNOWN', 'DISABLED', 'ERROR'].includes(healthA.health.code), '32. Health status computed', healthA.health);
    ok(healthA.notifications_enabled === false, '33. External notifications not activated');

    const disabledStore = createFileMetadataStore({ directory: path.join(root, 'meta-off') });
    await disabledStore.updateSettings({ automatic_export_enabled: false, destination_provider: 'local' });
    const histOff = createPlanningExportHistoryService({
      store: disabledStore,
      localDirectory: path.join(root, 'out-off'),
      getJobApi: () => {
        throw new Error('unused');
      },
      env: {},
    });
    const healthOff = await histOff.getHealth(manager);
    ok(healthOff.health.code === 'DISABLED', '34. Disabled automation is DISABLED not ERROR');

    // Weekly-only should not be unhealthy for missing daily
    const weeklyOnly = await setup('W', {
      daily_export_enabled: false,
      weekly_export_enabled: true,
      weekly_day: 'Sunday',
    });
    await weeklyOnly.scheduler.runSchedulerTick({
      now: chicagoInstant('2026-06-07', '23:05'),
      forceScheduled: true,
      requireLocal: true,
    });
    const healthW = await weeklyOnly.history.getHealth(manager, {
      now: chicagoInstant('2026-06-08', '12:00'),
    });
    ok(
      healthW.health.code !== 'ERROR' || !/daily/i.test(healthW.health.reason || ''),
      '35. Weekly-only not unhealthy for missing daily',
      healthW.health
    );

    // Detailed package metadata
    const Det = await setup('Det', { export_format: 'detailed_csv_package' });
    await Det.scheduler.runSchedulerTick({
      now: chicagoInstant('2026-10-15', '23:05'),
      forceScheduled: true,
      requireLocal: true,
    });
    const histDet = await Det.history.listHistory(manager, { format: 'detailed_csv_package' });
    ok(
      histDet.jobs.some((j) => j.export_format === 'detailed_csv_package' && j.file_count === 5),
      '36. Detailed package metadata has 5 files'
    );

    // G mock SharePoint recovery path
    const mockEnv = createMockGraphEnvironment({
      siteId: 'mock-site',
      driveId: 'mock-drive',
      folderId: 'mock-folder',
    });
    const spDest = createSharePointDestination({
      forceMock: true,
      skipBackoff: true,
      mockEnv,
      config: { sharepointLiveEnabled: false, siteId: 'mock-site', driveId: 'mock-drive', folderId: 'mock-folder' },
    });
    const Sp = await setup('Sp', { destination_provider: 'sharepoint' }, spDest);
    await Sp.scheduler.runSchedulerTick({
      now: chicagoInstant('2026-11-01', '23:05'),
      forceScheduled: true,
      requireLocal: true,
    });
    const histSp = await Sp.history.listHistory(manager, { destination: 'sharepoint' });
    ok(histSp.jobs.some((j) => j.destination_provider === 'sharepoint' && j.status === 'SUCCESS'), '37. Mock SharePoint history recorded');

    // L: Live / production gates
    let liveRej = false;
    try {
      createSharePointDestination({
        forceMock: false,
        config: { sharepointLiveEnabled: true, sharepointUploadLiveEnabled: true },
      });
    } catch (e) {
      liveRej = /sharepoint|incomplete|live/i.test(String(e.message || e.code || ''));
    }
    ok(liveRej, '38. Live SharePoint rejected');
    let prodRej = false;
    try {
      assertProductionActivationAllowed({ PLANNING_EXPORT_ALLOW_PRODUCTION: 'true' });
    } catch (e) {
      prodRej = e.code === 'production_activation_rejected';
    }
    ok(prodRej, '39. Production activation rejected');

    // Expired lock / interrupted recovery via recoverStale
    const stale = await A.store.createJob({ trigger_type: 'MANUAL', initiated_by: 'stale' });
    await A.store.updateJob(stale.job_id, {
      status: STATUS.RUNNING,
      started_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    });
    const recovered = await A.history.recoverStale(manager);
    ok(recovered.recovered_count >= 1, '40. Interrupted/stale job recovery works', {
      n: recovered.recovered_count,
    });

    // Manager UI mentions history
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'manager.html'), 'utf8');
    ok(html.includes('Export History') && html.includes('autoExportHealthBadge'), '41. Manager HTML has history + health');
    ok(html.includes('manager.js?v=51'), '42. Manager cache-bust v51');

    // H: latest preserved after partial — prior success latest still present in A
    const latestA = path.join(A.out, 'production-planning-combined-latest.csv');
    ok(fs.existsSync(latestA), '43. Existing valid latest CSV preserved after successes');

    const detailMeta = await A.history.getExecution(manager, successJob.job_id);
    ok(
      detailMeta.execution.snapshot_as_of && detailMeta.execution.file_hashes,
      '44. Execution details include snapshot + file hashes'
    );
  } catch (e) {
    ok(false, 'harness error', { message: e.message, stack: String(e.stack).slice(0, 600) });
  } finally {
    if (runtime && typeof runtime.close === 'function') await runtime.close().catch(() => {});
    await fsp.rm(root, { recursive: true, force: true }).catch(() => {});
  }

  const failed = log.filter((x) => !x.ok);
  console.log(`\n${log.length - failed.length}/${log.length} passed`);
  if (failed.length) {
    console.log('FAILURES:');
    for (const f of failed) console.log('-', f.n, f.d || '');
    process.exit(1);
  }
})();
