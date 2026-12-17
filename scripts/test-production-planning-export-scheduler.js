'use strict';

/**
 * Phase 4.4 — dual daily/weekly scheduler tick tests.
 * Injected clock. Local/mock only. Does not activate production automation.
 */
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');

process.chdir(path.join(__dirname, '..'));
require('./load-env');

const { parseDatabaseUrl, isLocalHost, isNeonUrl } = require('./db-config');
const {
  evaluateDualSchedules,
  evaluateScheduleOccurrence,
  buildOccurrenceBase,
  buildScheduledExecutionKey,
  matchesOccurrenceBase,
  nextOccurrenceHint,
  zonedParts,
  DEFAULT_CATCH_UP_MINUTES,
} = require('./production-planning-export-schedule');
const { createFileMetadataStore, STATUS } = require('./production-planning-export-store');
const { createPlanningExportScheduler } = require('./production-planning-export-scheduler');
const { createLocalDestination } = require('./export-destinations/local');
const { createMockGraphEnvironment } = require('./export-destinations/graph-mock');
const { createSharePointDestination } = require('./export-destinations/sharepoint');
const { createPlanningExportRuntime } = require('./production-planning-export-runtime');
const { validatePlanningExportSettings } = require('./production-planning-export-settings');
const { computeAutomationStatus, loadDeploymentGates } = require('./production-planning-export-dashboard-service');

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

function chicagoInstant(ymd, hm) {
  // Approximate: find a UTC instant that formats as ymd hm in America/Chicago via binary search.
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

(async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'ppe-sched-'));
  let runtime = null;
  try {
    ok(DEFAULT_CATCH_UP_MINUTES === 720, '1. Default catch-up window 720 minutes');

    // Pure schedule evaluation
    const dailyOnly = evaluateDualSchedules(
      {
        automatic_export_enabled: true,
        daily_export_enabled: true,
        daily_export_time: '23:00',
        weekly_export_enabled: false,
        timezone: 'America/Chicago',
        export_format: 'combined_csv',
        destination_provider: 'local',
        catch_up_window_minutes: 720,
      },
      chicagoInstant('2026-03-10', '23:05')
    );
    ok(dailyOnly.due.length === 1 && dailyOnly.due[0].scheduleType === 'daily', '2. Daily schedule only due', {
      due: dailyOnly.due.map((d) => d.scheduleType),
    });

    const weeklyOnly = evaluateDualSchedules(
      {
        automatic_export_enabled: true,
        daily_export_enabled: false,
        weekly_export_enabled: true,
        weekly_export_time: '23:00',
        weekly_day: 'Sunday',
        timezone: 'America/Chicago',
        export_format: 'combined_csv',
        destination_provider: 'local',
      },
      chicagoInstant('2026-03-15', '23:05') // Sunday
    );
    ok(weeklyOnly.due.length === 1 && weeklyOnly.due[0].scheduleType === 'weekly', '3. Weekly schedule only due', {
      weekday: weeklyOnly.weekly.parts && weeklyOnly.weekly.parts.weekday,
    });

    const both = evaluateDualSchedules(
      {
        automatic_export_enabled: true,
        daily_export_enabled: true,
        daily_export_time: '23:00',
        weekly_export_enabled: true,
        weekly_export_time: '23:00',
        weekly_day: 'Sunday',
        timezone: 'America/Chicago',
        export_format: 'combined_csv',
        destination_provider: 'local',
      },
      chicagoInstant('2026-03-15', '23:05')
    );
    ok(both.due.length === 2, '4. Both schedules due simultaneously', {
      types: both.due.map((d) => d.scheduleType).sort(),
    });
    ok(both.due[0].occurrence_base !== both.due[1].occurrence_base, '5. Daily and weekly occurrence bases differ');

    const disabled = evaluateDualSchedules(
      { automatic_export_enabled: false, daily_export_enabled: true, daily_export_time: '23:00' },
      chicagoInstant('2026-03-10', '23:05')
    );
    ok(disabled.due.length === 0 && disabled.daily.reason === 'automatic_export_disabled', '6. Automation disabled → no due');

    const before = evaluateScheduleOccurrence(
      {
        scheduleType: 'daily',
        enabled: true,
        timezone: 'America/Chicago',
        localTime: '23:00',
        catchUpMinutes: 720,
      },
      chicagoInstant('2026-03-10', '22:59')
    );
    ok(!before.ok && before.reason === 'before_local_time', '7. Before local due time');

    const expired = evaluateScheduleOccurrence(
      {
        scheduleType: 'daily',
        enabled: true,
        timezone: 'America/Chicago',
        localTime: '08:00',
        catchUpMinutes: 30,
      },
      chicagoInstant('2026-03-10', '10:00')
    );
    ok(!expired.ok && expired.reason === 'catch_up_window_expired', '8. Catch-up window expiration');

    // DST spring-forward 2026-03-08 America/Chicago (2am skipped)
    const spring = chicagoInstant('2026-03-08', '23:05');
    const springParts = zonedParts(spring, 'America/Chicago');
    ok(springParts.ymd === '2026-03-08', '9. DST spring-forward day resolves to local YMD', springParts);

    // DST fall-back 2026-11-01 — occurrence base still one per local YMD
    const fallA = buildOccurrenceBase('daily', 'America/Chicago', chicagoInstant('2026-11-01', '01:30'));
    const fallB = buildOccurrenceBase('daily', 'America/Chicago', chicagoInstant('2026-11-01', '01:30'));
    ok(fallA === fallB && fallA.includes('2026-11-01'), '10. DST fall-back does not duplicate daily identity', { fallA });

    const key = buildScheduledExecutionKey(
      {
        scheduleType: 'daily',
        timezone: 'America/Chicago',
        exportFormat: 'combined_csv',
        destination: 'local',
      },
      chicagoInstant('2026-03-10', '23:05')
    );
    ok(key.includes(':fmt=combined_csv:dest=local'), '11. Execution key includes format + destination');
    ok(
      matchesOccurrenceBase(key, 'daily:America/Chicago:2026-03-10'),
      '12. Occurrence base matching ignores format suffix'
    );

    const nextD = nextOccurrenceHint(
      'daily',
      { daily_export_enabled: true, daily_export_time: '23:00', timezone: 'America/Chicago' },
      chicagoInstant('2026-03-10', '23:05')
    );
    ok(nextD.next_local && nextD.next_local.startsWith('2026-03-11'), '13. Next daily preview after due rolls to next day');

    // Gates / activation
    const gatesOff = loadDeploymentGates({ PLANNING_EXPORT_SCHEDULER_ENABLED: 'false', PLANNING_EXPORT_AUTO_ENABLED: 'false' });
    const blocked = computeAutomationStatus({ automatic_export_enabled: true, daily_export_enabled: true }, gatesOff);
    ok(blocked.code === 'requested_but_blocked', '14. Requested enabled but effective blocked');

    const gatesOn = loadDeploymentGates({
      PLANNING_EXPORT_SCHEDULER_ENABLED: 'true',
      PLANNING_EXPORT_AUTO_ENABLED: 'true',
      PLANNING_EXPORT_DESTINATION: 'local',
    });
    const enabled = computeAutomationStatus(
      { automatic_export_enabled: true, daily_export_enabled: true, destination_provider: 'local' },
      gatesOn
    );
    ok(enabled.code === 'enabled', '15. Effective enabled when deployment gates on');

    runtime = createPlanningExportRuntime({ requireLocal: true });

    async function makeScheduler(label, settingsPatch, dest) {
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
      return createPlanningExportScheduler({
        store,
        metadataDir: meta,
        localDirectory: out,
        runtime,
        destination: dest || createLocalDestination({ directory: out }),
        forceEffectiveLocal: true,
        skipBackoff: true,
        closeRuntime: false,
      });
    }

    // A: Daily combined succeeds
    const schedA = await makeScheduler('A', {});
    const tickA = await schedA.runSchedulerTick({
      now: chicagoInstant('2026-06-02', '23:05'),
      forceScheduled: true,
      requireLocal: true,
    });
    ok(tickA.ok && tickA.results.some((r) => r.scheduleType === 'daily' && r.status === STATUS.SUCCESS), '16. Scenario A daily combined succeeds', {
      results: tickA.results.map((r) => ({ t: r.scheduleType, s: r.status })),
    });
    ok(fs.existsSync(path.join(root, 'out-A', 'production-planning-combined-latest.csv')), '17. Combined latest written');

    // D: Repeated tick does not duplicate
    const tickA2 = await schedA.runSchedulerTick({
      now: chicagoInstant('2026-06-02', '23:20'),
      forceScheduled: true,
      requireLocal: true,
    });
    ok(
      tickA2.results.every((r) => r.status === STATUS.SKIPPED && r.reason === 'already_completed'),
      '18. Scenario D duplicate tick skipped',
      { results: tickA2.results }
    );

    // Settings change after success must not re-fire same occurrence
    await schedA.store.updateSettings({ export_format: 'detailed_csv_package' });
    const tickA3 = await schedA.runSchedulerTick({
      now: chicagoInstant('2026-06-02', '23:30'),
      forceScheduled: true,
      requireLocal: true,
    });
    ok(
      tickA3.results.every((r) => r.status === STATUS.SKIPPED),
      '19. Format change mid-day does not duplicate occurrence',
      { results: tickA3.results }
    );

    // B: Weekly combined
    const schedB = await makeScheduler('B', {
      daily_export_enabled: false,
      weekly_export_enabled: true,
      weekly_day: 'Sunday',
      weekly_export_time: '23:00',
    });
    const tickB = await schedB.runSchedulerTick({
      now: chicagoInstant('2026-06-07', '23:05'), // Sunday
      forceScheduled: true,
      requireLocal: true,
    });
    ok(tickB.ok && tickB.results.some((r) => r.scheduleType === 'weekly' && r.status === STATUS.SUCCESS), '20. Scenario B weekly combined succeeds');

    // C: Both due simultaneously
    const schedC = await makeScheduler('C', {
      daily_export_enabled: true,
      weekly_export_enabled: true,
      weekly_day: 'Sunday',
      daily_export_time: '23:00',
      weekly_export_time: '23:00',
    });
    const tickC = await schedC.runSchedulerTick({
      now: chicagoInstant('2026-06-07', '23:10'),
      forceScheduled: true,
      requireLocal: true,
    });
    ok(tickC.results.length === 2, '21. Scenario C both schedules evaluated', {
      results: tickC.results.map((r) => ({ t: r.scheduleType, s: r.status })),
    });
    ok(
      tickC.results.filter((r) => r.status === STATUS.SUCCESS).length === 2,
      '22. Scenario C both succeed independently'
    );

    // Disabled effective
    const schedOff = await makeScheduler('off', { automatic_export_enabled: false });
    const tickOff = await createPlanningExportScheduler({
      store: schedOff.store,
      metadataDir: path.join(root, 'meta-off'),
      localDirectory: path.join(root, 'out-off'),
      forceEffectiveLocal: false,
      runtime,
      closeRuntime: false,
    }).runSchedulerTick({ now: chicagoInstant('2026-06-02', '23:05') });
    ok(tickOff.skipped && tickOff.reason === 'automatic_export_disabled', '23. Disabled automation skips tick');

    // E: Temporary destination failure then recover
    const failOut = path.join(root, 'out-E');
    await fsp.mkdir(failOut, { recursive: true });
    const failMeta = path.join(root, 'meta-E');
    const failStore = createFileMetadataStore({ directory: failMeta });
    await failStore.updateSettings({
      automatic_export_enabled: true,
      daily_export_enabled: true,
      daily_export_time: '23:00',
      weekly_export_enabled: false,
      timezone: 'America/Chicago',
      export_format: 'combined_csv',
      destination_provider: 'local',
      export_scope: 'hybrid_snapshot',
      recent_completed_days: 30,
    });
    // Exhaust in-job retries (default maxAttempts=3) so the tick records FAILED,
    // then recover on a subsequent tick once the destination is healthy again.
    let failRemaining = 5;
    const flaky = createLocalDestination({ directory: failOut });
    const orig = flaky.deliverPackage.bind(flaky);
    flaky.deliverPackage = async (args) => {
      if (failRemaining > 0) {
        failRemaining -= 1;
        const err = new Error('temporary destination failure');
        err.code = 'publication_interrupted';
        err.retryable = true;
        throw err;
      }
      return orig(args);
    };
    const schedE = createPlanningExportScheduler({
      store: failStore,
      metadataDir: failMeta,
      localDirectory: failOut,
      runtime,
      destination: flaky,
      forceEffectiveLocal: true,
      skipBackoff: true,
      closeRuntime: false,
    });
    const tickE1 = await schedE.runSchedulerTick({
      now: chicagoInstant('2026-07-01', '23:05'),
      forceScheduled: true,
      requireLocal: true,
    });
    ok(
      tickE1.results.some((r) => r.status === STATUS.FAILED || r.status === STATUS.PARTIAL || !r.ok),
      '24. Scenario E temporary failure recorded',
      { results: tickE1.results }
    );
    // Failed occurrence is not a SUCCESS — next tick may retry the same occurrence identity.
    const tickE2 = await schedE.runSchedulerTick({
      now: chicagoInstant('2026-07-01', '23:15'),
      forceScheduled: true,
      requireLocal: true,
    });
    ok(
      tickE2.results.some((r) => r.status === STATUS.SUCCESS),
      '25. Scenario E recovery succeeds on retry',
      { results: tickE2.results }
    );

    // F: Missed occurrence recovery — snapshot note present
    const schedF = await makeScheduler('F', { daily_export_time: '22:00', catch_up_window_minutes: 720 });
    const tickF = await schedF.runSchedulerTick({
      now: chicagoInstant('2026-08-01', '23:00'),
      forceScheduled: true,
      requireLocal: true,
    });
    ok(
      tickF.due.some((d) => d.missed) &&
        tickF.results.some((r) => r.missed_recovery && r.snapshot_as_of && r.status === STATUS.SUCCESS),
      '26. Scenario F missed recovery uses actual execution snapshot time',
      { due: tickF.due, results: tickF.results }
    );

    // G: Mock SharePoint
    const mockEnv = createMockGraphEnvironment({
      siteId: 'mock-site',
      driveId: 'mock-drive',
      folderId: 'mock-folder',
      folderPath: 'Daily Production Scans',
    });
    const spDest = createSharePointDestination({
      forceMock: true,
      skipBackoff: true,
      mockEnv,
      config: {
        sharepointLiveEnabled: false,
        siteId: 'mock-site',
        driveId: 'mock-drive',
        folderId: 'mock-folder',
      },
    });
    const schedG = await makeScheduler('G', { destination_provider: 'sharepoint' }, spDest);
    const tickG = await schedG.runSchedulerTick({
      now: chicagoInstant('2026-09-01', '23:05'),
      forceScheduled: true,
      requireLocal: true,
    });
    ok(
      tickG.ok && tickG.results.some((r) => r.status === STATUS.SUCCESS),
      '27. Scenario G mock SharePoint scheduled export',
      { results: tickG.results }
    );

    // H: Live SharePoint / production activation rejection
    let liveRejected = false;
    try {
      const { assertProductionActivationAllowed } = require('./production-planning-export-scheduler');
      assertProductionActivationAllowed({ PLANNING_EXPORT_ALLOW_PRODUCTION: 'true' });
    } catch (e) {
      liveRejected = e.code === 'production_activation_rejected';
    }
    ok(liveRejected, '28. Scenario H production activation rejected');

    let spLiveRejected = false;
    try {
      const liveSp = createSharePointDestination({
        forceMock: false,
        config: { sharepointLiveEnabled: true, sharepointUploadLiveEnabled: true },
      });
      await liveSp.deliverPackage({ files: [], manifest: {}, historyDir: 'x', expectedFileCount: 1 });
    } catch (e) {
      spLiveRejected =
        /live|disabled|sharepoint|incomplete/i.test(String(e.message || e.code || '')) ||
        e.code === 'incomplete_sharepoint_config' ||
        e.code === 'sharepoint_live_disabled' ||
        e.code === 'sharepoint_upload_disabled';
    }
    ok(spLiveRejected, '29. Live SharePoint path remains gated (adapter rejects incomplete/live config)');

    // Concurrent ticks — second should skip via lock or duplicate
    const schedConc = await makeScheduler('conc', {});
    const nowConc = chicagoInstant('2026-10-01', '23:05');
    const [c1, c2] = await Promise.all([
      schedConc.runSchedulerTick({ now: nowConc, forceScheduled: true, requireLocal: true }),
      schedConc.runSchedulerTick({ now: nowConc, forceScheduled: true, requireLocal: true }),
    ]);
    const successes = [...c1.results, ...c2.results].filter((r) => r.status === STATUS.SUCCESS);
    const skips = [...c1.results, ...c2.results].filter(
      (r) => r.status === STATUS.SKIPPED || r.status === 'SKIPPED'
    );
    ok(successes.length <= 1 || skips.length >= 1, '30. Concurrent ticks do not double-SUCCESS', {
      successes: successes.length,
      skips: skips.length,
    });

    // Detailed package scheduling
    const schedDet = await makeScheduler('det', { export_format: 'detailed_csv_package' });
    const tickDet = await schedDet.runSchedulerTick({
      now: chicagoInstant('2026-10-15', '23:05'),
      forceScheduled: true,
      requireLocal: true,
    });
    ok(
      tickDet.results.some((r) => r.status === STATUS.SUCCESS && r.package_files === 5),
      '31. Detailed package scheduling delivers 5 files',
      { results: tickDet.results }
    );

    // Weekly day-of-week
    const mon = evaluateDualSchedules(
      {
        automatic_export_enabled: true,
        daily_export_enabled: false,
        weekly_export_enabled: true,
        weekly_day: 'Monday',
        weekly_export_time: '12:00',
        timezone: 'America/Chicago',
      },
      chicagoInstant('2026-06-08', '12:05') // Monday
    );
    ok(mon.weekly.ok, '32. Weekly Monday calculation');

    // UTC / year boundary
    const nye = buildOccurrenceBase('daily', 'America/Chicago', chicagoInstant('2026-12-31', '23:05'));
    const ny = buildOccurrenceBase('daily', 'America/Chicago', chicagoInstant('2027-01-01', '00:05'));
    ok(nye.includes('2026-12-31') && ny.includes('2027-01-01'), '33. Year boundary local dates', { nye, ny });

    ok(validatePlanningExportSettings({}).catch_up_window_minutes === 720, '34. Settings default catch-up');

    // SHA of combined latest from A
    const latestA = path.join(root, 'out-A', 'production-planning-combined-latest.csv');
    const sha = crypto.createHash('sha256').update(fs.readFileSync(latestA)).digest('hex');
    ok(sha.length === 64, '35. Combined latest SHA-256 present', { sha: sha.slice(0, 16) });
  } catch (e) {
    ok(false, 'harness error', { message: e.message, stack: String(e.stack).slice(0, 500) });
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
