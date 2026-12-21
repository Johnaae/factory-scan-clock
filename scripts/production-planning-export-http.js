'use strict';

/**
 * Phase 4.3 HTTP route registration for Automatic Production Planning Export settings.
 * Uses requireManagerOnlyJson from the host app.
 */

const path = require('path');
const os = require('os');
const { createFileMetadataStore, createUnavailableMetadataStore } = require('./production-planning-export-store');
const { createPlanningExportDashboardService } = require('./production-planning-export-dashboard-service');
const { createPlanningExportHistoryService } = require('./production-planning-export-history-service');
const { createProductionPlanningExportJob } = require('./production-planning-export-job');
const { createPlanningExportRuntime } = require('./production-planning-export-runtime');
const { generatePlanningExportPackage } = require('./production-planning-export-package');
const {
  loadPlanningExportConfig,
  isProductionPersistentStoreRequired,
} = require('./production-planning-export-config');
const { isLocalHost, isNeonUrl, parseDatabaseUrl } = require('./db-config');

function resolveMetadataDir() {
  const cfg = loadPlanningExportConfig({});
  return process.env.PLANNING_EXPORT_META_DIR || cfg.metadataDir || path.join(os.tmpdir(), 'planning-export-jobs');
}

function resolveDashboardStore(options = {}) {
  if (options.store) return options.store;
  if (isProductionPersistentStoreRequired(options.env || process.env)) {
    // Production persistent storage remains gated until approved PostgreSQL migrations.
    // Do not silently fall back to Vercel /tmp or any ephemeral filesystem store.
    return createUnavailableMetadataStore();
  }
  return createFileMetadataStore({ directory: options.metadataDir || resolveMetadataDir() });
}

function sanitizeDashboardErrorMessage(err) {
  const raw = String((err && err.message) || 'Request failed');
  if (/ENOENT|EACCES|EROFS|EPERM|mkdir|\\var\\task|\/var\/task|no such file or directory/i.test(raw)) {
    return 'Automatic export dashboard storage is unavailable.';
  }
  if (/postgres(ql)?:\/\//i.test(raw) || /BEGIN (RSA |OPENSSH )?PRIVATE KEY/i.test(raw)) {
    return 'Automatic export dashboard request failed.';
  }
  return raw.slice(0, 400);
}

function createDefaultDashboardService(options = {}) {
  const metaDir = options.metadataDir || resolveMetadataDir();
  const store = resolveDashboardStore(options);
  const cfg = loadPlanningExportConfig({
    metadataDir: metaDir,
    localDirectory:
      options.localDirectory ||
      process.env.PLANNING_EXPORT_LOCAL_DIR ||
      path.join(os.tmpdir(), 'planning-export'),
  });

  let jobApi = options.jobApi || null;
  const getJobApi = () => {
    if (jobApi) return jobApi;
    jobApi = createProductionPlanningExportJob({
      config: cfg,
      store,
      requireLocal: true,
    });
    return jobApi;
  };

  const dashboard = createPlanningExportDashboardService({
    store,
    localDirectory: cfg.localDirectory,
    env: options.env || process.env,
    mockEnv: options.mockEnv || null,
    getJobApi,
    createRuntime: () => createPlanningExportRuntime({ requireLocal: true }),
    generatePackage: generatePlanningExportPackage,
    closeRuntime: true,
  });
  const history = createPlanningExportHistoryService({
    store,
    localDirectory: cfg.localDirectory,
    env: options.env || process.env,
    getJobApi,
    forceEffectiveLocal: !!options.forceEffectiveLocal,
    allowMockSharePointHealth: true,
  });
  return Object.assign(dashboard, {
    history,
    listHistory: (...args) => history.listHistory(...args),
    getExecution: (...args) => history.getExecution(...args),
    getHealth: (...args) => history.getHealth(...args),
    retryExecution: (...args) => history.retryExecution(...args),
    downloadHistoricalArtifact: (...args) => history.downloadHistoricalArtifact(...args),
    recoverStale: (...args) => history.recoverStale(...args),
  });
}

function registerProductionPlanningExportSettingsRoutes(app, deps = {}) {
  const requireManagerOnlyJson = deps.requireManagerOnlyJson;
  if (typeof requireManagerOnlyJson !== 'function') {
    throw new Error('requireManagerOnlyJson is required');
  }

  let service = deps.service || null;
  const getService = () => {
    if (service) return service;
    service = createDefaultDashboardService(deps);
    return service;
  };

  function actorFromAuth(auth) {
    return {
      id: auth.id || auth.user_id || null,
      username: auth.username || auth.name || 'manager',
      role: auth.role || 'MANAGER',
      name: auth.name || auth.username || null,
    };
  }

  function sendErr(res, err) {
    const status = err.status || (err.code === 'forbidden' ? 403 : err.code === 'unauthorized' ? 401 : 400);
    return res.status(status).json({
      ok: false,
      error: err.code || 'request_failed',
      message: sanitizeDashboardErrorMessage(err),
    });
  }

  app.get('/api/manager/production-planning-export/settings', async (req, res) => {
    const auth = requireManagerOnlyJson(req, res);
    if (!auth) return;
    try {
      const out = await getService().getSettingsBundle(actorFromAuth(auth));
      return res.json(out);
    } catch (err) {
      console.error('[ppe-settings get]', err && err.message);
      return sendErr(res, err);
    }
  });

  app.put('/api/manager/production-planning-export/settings', async (req, res) => {
    const auth = requireManagerOnlyJson(req, res);
    if (!auth) return;
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const out = await getService().saveSettings(actorFromAuth(auth), body, body.update_reason || null);
      return res.json(out);
    } catch (err) {
      console.error('[ppe-settings put]', err && err.message);
      return sendErr(res, err);
    }
  });

  app.get('/api/manager/production-planning-export/status', async (req, res) => {
    const auth = requireManagerOnlyJson(req, res);
    if (!auth) return;
    try {
      const out = await getService().getStatus(actorFromAuth(auth));
      return res.json(out);
    } catch (err) {
      console.error('[ppe-settings status]', err && err.message);
      return sendErr(res, err);
    }
  });

  app.post('/api/manager/production-planning-export/preview', async (req, res) => {
    const auth = requireManagerOnlyJson(req, res);
    if (!auth) return;
    try {
      // Refuse if DATABASE_URL points at Neon/production
      const raw = process.env.DATABASE_URL;
      if (raw) {
        const db = parseDatabaseUrl(raw);
        if (!isLocalHost(db.host) || isNeonUrl(raw)) {
          return res.status(403).json({
            ok: false,
            error: 'non_local_database',
            message: 'Export preview is restricted to the local development database.',
          });
        }
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const out = await getService().previewExport(actorFromAuth(auth), {
        startDate: body.startDate || body.start_date,
        endDate: body.endDate || body.end_date,
        scope: body.scope || body.export_scope,
      });
      return res.json(out);
    } catch (err) {
      console.error('[ppe-settings preview]', err && err.message);
      return sendErr(res, err.status ? err : Object.assign(err, { status: 500 }));
    }
  });

  app.post('/api/manager/production-planning-export/validate-connection', async (req, res) => {
    const auth = requireManagerOnlyJson(req, res);
    if (!auth) return;
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const out = await getService().validateConnection(actorFromAuth(auth), {
        forceMock: body.forceMock !== false,
        asSharePoint: body.asSharePoint === true || body.provider === 'sharepoint',
      });
      return res.json(out);
    } catch (err) {
      console.error('[ppe-settings validate]', err && err.message);
      return sendErr(res, err);
    }
  });

  app.post('/api/manager/production-planning-export/run', async (req, res) => {
    const auth = requireManagerOnlyJson(req, res);
    if (!auth) return;
    try {
      const raw = process.env.DATABASE_URL;
      if (raw) {
        const db = parseDatabaseUrl(raw);
        if (!isLocalHost(db.host) || isNeonUrl(raw)) {
          return res.status(403).json({
            ok: false,
            error: 'non_local_database',
            message: 'Run Export Now is restricted to the local development database in this phase.',
          });
        }
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const out = await getService().runExportNow(actorFromAuth(auth), {
        confirmed: body.confirmed === true,
        dryRun: body.dryRun === true,
        requestId: body.requestId || body.request_id,
        scope: body.scope,
        forceLiveSharePoint: body.forceLiveSharePoint === true,
        bypassLiveGates: body.bypassLiveGates === true,
      });
      return res.json(out);
    } catch (err) {
      console.error('[ppe-settings run]', err && err.message);
      return sendErr(res, err);
    }
  });

  // ----- Phase 4.5 history / health / recovery -----

  app.get('/api/manager/production-planning-export/health', async (req, res) => {
    const auth = requireManagerOnlyJson(req, res);
    if (!auth) return;
    try {
      const out = await getService().getHealth(actorFromAuth(auth));
      return res.json(out);
    } catch (err) {
      console.error('[ppe-health]', err && err.message);
      return sendErr(res, err);
    }
  });

  app.get('/api/manager/production-planning-export/jobs', async (req, res) => {
    const auth = requireManagerOnlyJson(req, res);
    if (!auth) return;
    try {
      const q = req.query || {};
      const out = await getService().listHistory(actorFromAuth(auth), {
        status: q.status,
        trigger: q.trigger || q.trigger_type,
        export_format: q.format || q.export_format,
        destination: q.destination || q.destination_provider,
        from: q.from,
        to: q.to,
        limit: q.limit,
        offset: q.offset,
        include_dry_run: q.include_dry_run,
      });
      return res.json(out);
    } catch (err) {
      console.error('[ppe-jobs list]', err && err.message);
      return sendErr(res, err);
    }
  });

  app.get('/api/manager/production-planning-export/jobs/:jobId', async (req, res) => {
    const auth = requireManagerOnlyJson(req, res);
    if (!auth) return;
    try {
      const out = await getService().getExecution(actorFromAuth(auth), req.params.jobId);
      return res.json(out);
    } catch (err) {
      console.error('[ppe-jobs detail]', err && err.message);
      return sendErr(res, err);
    }
  });

  app.post('/api/manager/production-planning-export/jobs/:jobId/retry', async (req, res) => {
    const auth = requireManagerOnlyJson(req, res);
    if (!auth) return;
    try {
      const raw = process.env.DATABASE_URL;
      if (raw) {
        const db = parseDatabaseUrl(raw);
        if (!isLocalHost(db.host) || isNeonUrl(raw)) {
          return res.status(403).json({
            ok: false,
            error: 'non_local_database',
            message: 'Retry is restricted to the local development database in this phase.',
          });
        }
      }
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const out = await getService().retryExecution(actorFromAuth(auth), req.params.jobId, {
        recoverPartial: body.recoverPartial === true || body.mode === 'partial',
        dryRun: body.dryRun === true,
        forceLiveSharePoint: body.forceLiveSharePoint === true,
        bypassLiveGates: body.bypassLiveGates === true,
        skipBackoff: true,
        requireLocal: true,
      });
      return res.json(out);
    } catch (err) {
      console.error('[ppe-jobs retry]', err && err.message);
      return sendErr(res, err);
    }
  });

  app.get('/api/manager/production-planning-export/jobs/:jobId/download', async (req, res) => {
    const auth = requireManagerOnlyJson(req, res);
    if (!auth) return;
    try {
      const out = await getService().downloadHistoricalArtifact(actorFromAuth(auth), req.params.jobId, {
        filename: req.query && req.query.filename,
      });
      res.setHeader('Content-Type', out.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${out.filename.replace(/"/g, '')}"`);
      res.setHeader('X-Export-Job-Id', out.job_id);
      res.setHeader('X-Export-SHA256', out.sha256);
      if (out.snapshot_as_of) res.setHeader('X-Export-Snapshot-As-Of', out.snapshot_as_of);
      return res.status(200).send(out.buffer);
    } catch (err) {
      console.error('[ppe-jobs download]', err && err.message);
      return sendErr(res, err);
    }
  });

  app.post('/api/manager/production-planning-export/jobs/recover-stale', async (req, res) => {
    const auth = requireManagerOnlyJson(req, res);
    if (!auth) return;
    try {
      const out = await getService().recoverStale(actorFromAuth(auth));
      return res.json(out);
    } catch (err) {
      console.error('[ppe-jobs recover-stale]', err && err.message);
      return sendErr(res, err);
    }
  });

  return { getService };
}

module.exports = {
  registerProductionPlanningExportSettingsRoutes,
  createDefaultDashboardService,
  resolveDashboardStore,
  sanitizeDashboardErrorMessage,
};
