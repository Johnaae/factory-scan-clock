'use strict';

/**
 * Phase 4.7.4 — Vercel read-only application filesystem compatibility.
 * Local only. Does not connect to Neon, enable automation, or contact SharePoint.
 */
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const os = require('os');
const http = require('http');
const express = require('express');

process.chdir(path.join(__dirname, '..'));
require('./load-env');

const { parseDatabaseUrl, isLocalHost, isNeonUrl } = require('./db-config');
const {
  loadPlanningExportConfig,
  resolveWritableExportTempRoot,
  isProductionPersistentStoreRequired,
} = require('./production-planning-export-config');
const { createFileMetadataStore, createUnavailableMetadataStore } = require('./production-planning-export-store');
const {
  createDefaultDashboardService,
  registerProductionPlanningExportSettingsRoutes,
} = require('./production-planning-export-http');
const { createPlanningExportRuntime } = require('./production-planning-export-runtime');
const { generatePlanningExportPackage, EXPORT_FORMATS } = require('./production-planning-export-package');
const { COMBINED_CSV_COLUMNS } = require('./production-planning-combined-export');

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

const manager = { id: 1, username: 'manager', role: 'MANAGER' };

function withEnv(patch, fn) {
  const prev = {};
  for (const [k, v] of Object.entries(patch)) {
    prev[k] = process.env[k];
    if (v == null) delete process.env[k];
    else process.env[k] = v;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [k, v] of Object.entries(prev)) {
        if (v == null) delete process.env[k];
        else process.env[k] = v;
      }
    });
}

(async () => {
  const appRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'ppe-vercel-app-'));
  const origCwd = process.cwd();
  let server = null;
  try {
    ok(isProductionPersistentStoreRequired({ VERCEL: '1' }) === true, '1. VERCEL requires persistent production store');
    ok(
      isProductionPersistentStoreRequired({ DATABASE_URL: process.env.DATABASE_URL }) === false,
      '2. Local DATABASE_URL does not force production persistent store'
    );

    await withEnv({ TEMP: null, TMP: null, TMPDIR: null }, async () => {
      const root = resolveWritableExportTempRoot();
      ok(path.resolve(root) === path.resolve(os.tmpdir()), '3. Missing TEMP/TMP falls back to os.tmpdir()', { root });
      const cfg = loadPlanningExportConfig({});
      ok(
        !String(cfg.metadataDir).includes(`${path.sep}tmp-exports`) &&
          path.resolve(cfg.metadataDir).startsWith(path.resolve(os.tmpdir())),
        '4. Default metadata dir is not cwd/tmp-exports',
        { metadataDir: cfg.metadataDir }
      );
    });

    process.chdir(appRoot);
    await withEnv(
      {
        VERCEL: '1',
        TEMP: null,
        TMP: null,
        TMPDIR: null,
        PLANNING_EXPORT_AUTO_ENABLED: 'false',
        PLANNING_EXPORT_SCHEDULER_ENABLED: 'false',
        PLANNING_EXPORT_DESTINATION: 'local',
        SHAREPOINT_LIVE_ENABLED: 'false',
        SHAREPOINT_AUTH_LIVE_ENABLED: 'false',
        SHAREPOINT_VALIDATE_LIVE_ENABLED: 'false',
        SHAREPOINT_UPLOAD_LIVE_ENABLED: 'false',
        SHAREPOINT_CLIENT_SECRET: null,
        SHAREPOINT_PRIVATE_KEY_PATH: null,
      },
      async () => {
        const svc = createDefaultDashboardService({ env: process.env });
        ok(svc.persistence.adapter === 'unavailable', '5. Vercel dashboard uses unavailable persistence', svc.persistence);
        ok(svc.persistence.available === false, '6. Persistence marked not configured');

        const settings = await svc.getSettingsBundle(manager);
        ok(settings.ok === true, '7. Settings request succeeds without filesystem mkdir');
        ok(settings.automation_status && settings.automation_status.label === 'Disabled', '8. Automation Status Disabled');
        ok(settings.scheduler_status && settings.scheduler_status.label === 'Disabled', '9. Scheduler Disabled');
        ok(
          settings.sharepoint_connection && settings.sharepoint_connection.label === 'Not configured',
          '10. SharePoint Not configured'
        );
        ok(
          settings.persistence && /Not configured/i.test(settings.persistence.note || ''),
          '11. Persistent settings Not configured'
        );
        ok(settings.effective && settings.effective.automatic_export_enabled === false, '12. Effective automation remains false');

        const status = await svc.getStatus(manager);
        ok(status.ok === true && status.automation_status.label === 'Disabled', '13. Status request succeeds');
        ok(status.job_metadata_available === false, '14. Job metadata unavailable');

        const health = await svc.getHealth(manager);
        ok(health.ok === true && health.health && health.health.code === 'NOT_CONFIGURED', '15. Monitoring not configured', health.health);

        const history = await svc.listHistory(manager, {});
        ok(history.ok === true && history.history_available === false, '16. History unavailable until configured');
        ok(Array.isArray(history.jobs) && history.jobs.length === 0, '17. History returns empty jobs without mkdir');

        let saveErr = null;
        try {
          await svc.saveSettings(manager, { automatic_export_enabled: false });
        } catch (err) {
          saveErr = err;
        }
        ok(!!saveErr && saveErr.code === 'persistence_not_configured', '18. Save Settings does not persist');
        ok(/not saved/i.test(String(saveErr && saveErr.message)), '19. Save failure says settings were not saved');

        ok(!fs.existsSync(path.join(appRoot, 'tmp-exports')), '20. Did not mkdir application tmp-exports');
        ok(!fs.existsSync(path.join(origCwd, 'tmp-exports', 'planning-export-jobs-vercel-test')), '21. No unexpected repo tmp-exports dir from this test');

        const app = express();
        app.use(express.json());
        registerProductionPlanningExportSettingsRoutes(app, {
          requireManagerOnlyJson() {
            return manager;
          },
          service: svc,
        });
        server = http.createServer(app);
        await new Promise((r) => server.listen(0, '127.0.0.1', r));
        const port = server.address().port;
        const base = `http://127.0.0.1:${port}`;
        const getJson = async (urlPath, method, body) => {
          const res = await fetch(`${base}${urlPath}`, {
            method: method || 'GET',
            headers: body ? { 'Content-Type': 'application/json' } : undefined,
            body: body ? JSON.stringify(body) : undefined,
          });
          const data = await res.json().catch(() => ({}));
          return { res, data };
        };
        const httpSettings = await getJson('/api/manager/production-planning-export/settings');
        ok(httpSettings.res.status === 200 && httpSettings.data.ok === true, '22. HTTP settings 200 on Vercel path');
        const httpSave = await getJson('/api/manager/production-planning-export/settings', 'PUT', {
          automatic_export_enabled: true,
        });
        ok(httpSave.res.status === 503 && httpSave.data.ok === false, '23. HTTP save rejected without persistence');
        ok(!/\/var\/task|tmp-exports|ENOENT/i.test(JSON.stringify(httpSave.data)), '24. Save error does not leak filesystem paths');
        const httpRun = await getJson('/api/manager/production-planning-export/run', 'POST', { confirmed: true });
        ok(httpRun.res.status === 403 || httpRun.data.ok === false, '25. Run Export Now cannot bypass production/local gates', {
          status: httpRun.res.status,
          error: httpRun.data.error,
        });
        await new Promise((r) => server.close(r));
        server = null;
      }
    );

    process.chdir(origCwd);

    const localRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'ppe-local-fs-'));
    const localStore = createFileMetadataStore({ directory: path.join(localRoot, 'meta') });
    const localSettings = await localStore.getSettings();
    ok(localSettings.automatic_export_enabled === false, '26. Local Windows file store still works');
    await localStore.updateSettings({ export_format: 'combined_csv' }, { updated_by: 'test' });
    const localAfter = await localStore.getSettings();
    ok(localAfter.export_format === 'combined_csv', '27. Local file-backed settings persist');

    const unavailable = createUnavailableMetadataStore();
    const u = await unavailable.getSettings();
    ok(u.export_format === 'combined_csv' && unavailable.adapter === 'unavailable', '28. Unavailable store returns defaults without writes');

    const runtime = createPlanningExportRuntime({ requireLocal: true });
    try {
      const today = new Date().toISOString().slice(0, 10);
      const combined = await generatePlanningExportPackage(runtime, {
        startDate: today,
        endDate: today,
        scope: 'hybrid_snapshot',
        exportFormat: EXPORT_FORMATS.COMBINED_CSV,
      });
      ok(combined.ok && combined.files.length === 1, '29. Manual Combined CSV still generates');
      ok(combined.files[0].column_count === COMBINED_CSV_COLUMNS.length, '30. Combined CSV schema unchanged', {
        cols: combined.files[0].column_count,
      });
      const detailed = await generatePlanningExportPackage(runtime, {
        startDate: today,
        endDate: today,
        scope: 'hybrid_snapshot',
        exportFormat: EXPORT_FORMATS.DETAILED_CSV_PACKAGE,
      });
      ok(detailed.ok && detailed.files.length === 5, '31. Five individual CSV reports still generate');
      ok(
        detailed.files.map((f) => f.column_count).join(',') === '40,19,21,23,7',
        '32. Individual CSV schemas unchanged'
      );
    } finally {
      await runtime.close();
    }

    const failed = log.filter((x) => !x.ok);
    console.log(`\nPassed: ${log.length - failed.length}/${log.length}`);
    if (failed.length) {
      console.log('FAILED');
      process.exit(1);
    }
    console.log('ALL PASS');
  } finally {
    process.chdir(origCwd);
    if (server) await new Promise((r) => server.close(r));
    await fsp.rm(appRoot, { recursive: true, force: true }).catch(() => {});
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
