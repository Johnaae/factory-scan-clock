'use strict';

/**
 * Phase 4.3 — Manager Dashboard Automatic Export settings service.
 * Separates requested (user) settings from effective (deployment-gated) settings.
 * Does not activate schedulers or live SharePoint.
 */

const crypto = require('crypto');
const {
  SETTINGS_DEFAULTS,
  USER_MANAGEABLE_KEYS,
  validatePlanningExportSettings,
  pickUserManageableSettings,
  settingsToRuntimeConfig,
} = require('./production-planning-export-settings');
const { loadPlanningExportConfig, DEFAULTS } = require('./production-planning-export-config');
const { loadSharePointConfig, sanitizeSharePointConfigForLog } = require('./export-destinations/sharepoint-config');
const {
  nextScheduledLocalHint,
  nextOccurrenceHint,
  zonedParts,
  addDaysYmd,
  buildScheduledExecutionKey,
  evaluateDualSchedules,
} = require('./production-planning-export-schedule');
const { createDestination } = require('./export-destinations');
const { createMockGraphEnvironment } = require('./export-destinations/graph-mock');
const {
  PACKAGE_FILES,
  COMBINED_PACKAGE_FILE,
  EXPORT_FORMATS,
  normalizeExportFormat,
} = require('./production-planning-export-package');
const { COMBINED_CSV_COLUMNS } = require('./production-planning-combined-export');

function packageContentsForFormat(exportFormat) {
  const format = normalizeExportFormat(exportFormat || EXPORT_FORMATS.COMBINED_CSV);
  if (format === EXPORT_FORMATS.COMBINED_CSV) {
    return {
      export_format: format,
      customer_facing_file_count: 1,
      description:
        'One Combined Production Planning CSV containing tank status, FAB pieces, pauses, QA/QC, and worker rework.',
      files: [
        {
          key: COMBINED_PACKAGE_FILE.key,
          filename: COMBINED_PACKAGE_FILE.filename,
          latest_filename: COMBINED_PACKAGE_FILE.latestFilename,
          columns: COMBINED_CSV_COLUMNS.length,
          label: 'Combined Production Planning',
        },
      ],
    };
  }
  return {
    export_format: format,
    customer_facing_file_count: 5,
    description: 'Five detailed CSV files for event-level analysis. Same eligible tank population.',
    files: PACKAGE_FILES.map((f) => ({
      key: f.key,
      filename: f.filename,
      latest_filename: f.latestFilename,
      columns: f.columns,
      label:
        f.key === 'tank'
          ? 'Tank Production Planning'
          : f.key === 'piece'
            ? 'FAB Piece Details'
            : f.key === 'pause'
              ? 'Production Pause Details'
              : f.key === 'rework'
                ? 'Worker Rework Details'
                : 'Unique Rework Labor',
    })),
  };
}

const FORBIDDEN_CLIENT_KEYS = Object.freeze([
  'sharepointLiveEnabled',
  'sharepointAuthLiveEnabled',
  'sharepointValidateLiveEnabled',
  'sharepointUploadLiveEnabled',
  'schedulerActivationEnabled',
  'clientSecret',
  'client_secret',
  'certificatePath',
  'privateKeyPath',
  'certificateThumbprint',
  'accessToken',
  'DATABASE_URL',
  'databaseUrl',
  'siteId',
  'driveId',
  'folderId',
  'SHAREPOINT_CLIENT_SECRET',
  'SHAREPOINT_PRIVATE_KEY_PATH',
  'localDirectory',
  'metadataDir',
  'outputPath',
]);

function assertManagerActor(actor) {
  if (!actor || String(actor.role || '').toUpperCase() !== 'MANAGER') {
    const err = new Error('Manager authorization required for export settings.');
    err.code = 'forbidden';
    err.status = 403;
    throw err;
  }
}

function parseBool(v, fallback) {
  if (typeof v === 'boolean') return v;
  if (v == null || v === '') return fallback;
  const s = String(v).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

function loadDeploymentGates(env = process.env) {
  const sharepoint = loadSharePointConfig({});
  return {
    schedulerActivationEnabled: parseBool(env.PLANNING_EXPORT_SCHEDULER_ENABLED, false),
    sharepointLiveEnabled: !!sharepoint.sharepointLiveEnabled,
    sharepointAuthLiveEnabled: !!sharepoint.sharepointAuthLiveEnabled,
    sharepointValidateLiveEnabled: !!sharepoint.sharepointValidateLiveEnabled,
    sharepointUploadLiveEnabled: !!sharepoint.sharepointUploadLiveEnabled,
    approvedDestination: String(env.PLANNING_EXPORT_DESTINATION || DEFAULTS.destination || 'local')
      .trim()
      .toLowerCase(),
    approvedSiteId: sharepoint.siteId || null,
    approvedDriveId: sharepoint.driveId || null,
    approvedFolderId: sharepoint.folderId || null,
    approvedFolderPath: sharepoint.folderPath || 'Daily Production Scans',
    automaticExportEnvEnabled: parseBool(env.PLANNING_EXPORT_AUTO_ENABLED, false),
  };
}

function sanitizeJobSummary(job) {
  if (!job) return null;
  return {
    job_id: job.job_id || null,
    status: job.status || null,
    delivery_status: job.delivery_status || null,
    trigger_type: job.trigger_type || null,
    schedule_type: job.schedule_type || null,
    export_format: job.export_format || null,
    started_at: job.started_at || null,
    finished_at: job.finished_at || null,
    snapshot_as_of: job.snapshot_as_of || null,
    export_scope: job.export_scope || null,
    eligible_tank_count: job.eligible_tank_count != null ? job.eligible_tank_count : job.row_count,
    file_count: job.package_file_count != null ? job.package_file_count : job.file_count != null ? job.file_count : null,
    destination_provider: job.destination_provider || null,
    error_code: job.error_code || null,
    error_category: job.error_category || null,
    error_disposition: job.error_disposition || null,
    error_message: job.error_message ? String(job.error_message).slice(0, 300) : null,
    next_eligible_retry_at: job.next_eligible_retry_at || null,
    recovered_from_job_id: job.recovered_from_job_id || null,
    dry_run: !!job.dry_run,
  };
}

function computeAutomationStatus(requested, gates) {
  const requestedOn = !!requested.automatic_export_enabled;
  const scheduleConfigured =
    !!requested.daily_export_enabled || !!requested.weekly_export_enabled;
  if (!requestedOn) return { code: 'disabled', label: 'Disabled' };
  if (!gates.schedulerActivationEnabled || !gates.automaticExportEnvEnabled) {
    return {
      code: 'requested_but_blocked',
      label: 'Requested but blocked',
      reasons: [
        !gates.schedulerActivationEnabled ? 'scheduler_activation_disabled' : null,
        !gates.automaticExportEnvEnabled ? 'deployment_auto_export_disabled' : null,
      ].filter(Boolean),
    };
  }
  if (!scheduleConfigured) {
    return { code: 'configuration_required', label: 'Configuration required', reasons: ['no_schedule_enabled'] };
  }
  if (requested.destination_provider === 'sharepoint') {
    if (
      !gates.sharepointLiveEnabled ||
      !gates.sharepointAuthLiveEnabled ||
      !gates.sharepointUploadLiveEnabled
    ) {
      return {
        code: 'requested_but_blocked',
        label: 'Requested but blocked',
        reasons: ['sharepoint_live_gates_disabled'],
        note: 'Mock SharePoint validation is not a live production connection.',
      };
    }
  }
  // Phase 4.4: Enabled only when deployment scheduler + auto-export env gates are on.
  // Defaults remain off — production automation is not activated by dashboard settings alone.
  return {
    code: 'enabled',
    label: 'Enabled',
    reasons: [],
    note: 'Effective automation requires deployment gates; live SharePoint remains separately gated.',
  };
}

function computeSharePointConnectionStatus(opts = {}) {
  const { gates, lastValidation } = opts;
  if (gates.approvedDestination !== 'sharepoint') {
    return { code: 'not_configured', label: 'Not configured', mode: null };
  }
  if (!gates.approvedSiteId || !gates.approvedDriveId || !gates.approvedFolderId) {
    return { code: 'not_configured', label: 'Not configured', mode: null };
  }
  if (!gates.sharepointLiveEnabled) {
    if (lastValidation && lastValidation.mode === 'mock' && lastValidation.ok) {
      return { code: 'mock_verified', label: 'Mock verified', mode: 'mock' };
    }
    return { code: 'not_connected', label: 'Not connected', mode: 'mock_available' };
  }
  if (lastValidation && lastValidation.mode === 'live' && lastValidation.ok) {
    return { code: 'live_verified', label: 'Live verified', mode: 'live' };
  }
  if (lastValidation && lastValidation.ok === false) {
    return {
      code: 'connection_failed',
      label: 'Connection failed',
      mode: lastValidation.mode || null,
      message: lastValidation.message || null,
    };
  }
  return { code: 'not_connected', label: 'Not connected', mode: 'live' };
}

function computeNextSchedulePreview(requested, effectiveAutomationEnabled, now = new Date()) {
  const tz = requested.timezone || 'America/Chicago';
  const parts = zonedParts(now, tz);
  const dailyHint = nextOccurrenceHint('daily', requested, now);
  const weeklyHint = nextOccurrenceHint('weekly', requested, now);
  const daily = {
    enabled: !!requested.daily_export_enabled,
    local_time: requested.daily_export_time || requested.local_time || '23:00',
    hypothetical_next: dailyHint.next_local,
    active_next: null,
  };
  const weekly = {
    enabled: !!requested.weekly_export_enabled,
    weekly_day: requested.weekly_day || 'Sunday',
    local_time: requested.weekly_export_time || requested.local_time || '23:00',
    hypothetical_next: weeklyHint.next_local,
    active_next: null,
  };

  if (effectiveAutomationEnabled) {
    daily.active_next = daily.enabled ? daily.hypothetical_next : null;
    weekly.active_next = weekly.enabled ? weekly.hypothetical_next : null;
  }

  const anyActive = !!(daily.active_next || weekly.active_next);
  const evalNow = evaluateDualSchedules(
    { ...requested, automatic_export_enabled: true },
    now,
    { ignoreAutomaticFlag: true }
  );
  return {
    timezone: tz,
    current_local: `${parts.ymd} ${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`,
    daily,
    weekly,
    next_daily: daily.hypothetical_next || 'Not scheduled',
    next_weekly: weekly.hypothetical_next || 'Not scheduled',
    next_scheduled: anyActive
      ? daily.active_next && weekly.active_next
        ? [daily.active_next, weekly.active_next].sort()[0]
        : daily.active_next || weekly.active_next
      : 'Not scheduled',
    due_now: {
      daily: !!(evalNow.daily && evalNow.daily.ok),
      weekly: !!(evalNow.weekly && evalNow.weekly.ok),
    },
    catch_up_window_minutes: requested.catch_up_window_minutes,
    note: effectiveAutomationEnabled
      ? 'Active schedule preview (scheduler deployment gate enabled).'
      : 'Configured but not activated. Hypothetical next times shown; effective automation remains gated.',
  };
}

function createRateLimiter({ windowMs = 60_000, max = 6 } = {}) {
  const hits = new Map();
  return {
    check(key) {
      const now = Date.now();
      const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
      if (arr.length >= max) {
        hits.set(key, arr);
        return { ok: false, retryAfterMs: windowMs - (now - arr[0]) };
      }
      arr.push(now);
      hits.set(key, arr);
      return { ok: true };
    },
    reset() {
      hits.clear();
    },
  };
}

function createPlanningExportDashboardService(deps = {}) {
  const store = deps.store;
  if (!store) {
    const err = new Error('Export settings store is required');
    err.code = 'settings_store_unavailable';
    throw err;
  }
  const persistenceUnavailable = store.adapter === 'unavailable' || store.available === false;
  const persistence = {
    adapter: store.adapter || 'unknown',
    available: !persistenceUnavailable,
    note: persistenceUnavailable
      ? 'Persistent settings: Not configured. Production requires approved PostgreSQL metadata tables. Temporary filesystem storage is not used for production settings, scheduler locks, or export job history.'
      : store.adapter === 'filesystem'
        ? 'Local file-backed settings (development). Production should use PostgreSQL settings table after approved migration.'
        : store.adapter === 'postgres'
          ? 'PostgreSQL settings singleton'
          : 'Settings adapter active',
  };

  const previewLimiter = deps.previewLimiter || createRateLimiter({ windowMs: 60_000, max: 8 });
  const runLimiter = deps.runLimiter || createRateLimiter({ windowMs: 60_000, max: 3 });
  let lastConnectionValidation = deps.lastConnectionValidation || null;
  const auditLog = Array.isArray(deps.auditLog) ? deps.auditLog : [];

  function deploymentGates() {
    return loadDeploymentGates(deps.env || process.env);
  }

  async function readRequestedSettings() {
    const raw = await store.getSettings();
    return validatePlanningExportSettings(raw);
  }

  function buildEffective(requested, gates) {
    const automationStatus = computeAutomationStatus(requested, gates);
    const effectiveAuto = false; // Phase 4.3 hard clamp
    const destination =
      gates.approvedDestination === 'sharepoint' || gates.approvedDestination === 'local'
        ? gates.approvedDestination
        : 'local';
    // User cannot override approved destination via settings for SharePoint IDs;
    // destination_provider in requested is preference only when gates allow local.
    const effectiveDestination =
      destination === 'sharepoint' ? 'sharepoint' : requested.destination_provider === 'sharepoint' ? 'local' : requested.destination_provider;

    const blocked = [];
    if (requested.automatic_export_enabled && !effectiveAuto) {
      blocked.push({
        field: 'automatic_export_enabled',
        requested: true,
        effective: false,
        reason: automationStatus.reasons ? automationStatus.reasons.join(',') : 'scheduler_inactive',
      });
    }
    if (requested.destination_provider === 'sharepoint' && effectiveDestination !== 'sharepoint') {
      blocked.push({
        field: 'destination_provider',
        requested: 'sharepoint',
        effective: effectiveDestination,
        reason: 'sharepoint_not_approved_or_live_disabled',
      });
    }

    const effective = {
      ...requested,
      automatic_export_enabled: effectiveAuto,
      destination_provider: effectiveDestination,
      dated_file_enabled: !!requested.dated_file_enabled,
      latest_file_enabled: !!requested.latest_file_enabled,
    };

    return {
      requested,
      effective,
      blocked,
      automation_status: automationStatus,
      sources: {
        user_settings: persistence.adapter,
        deployment_gates: 'environment',
        sharepoint_credentials: 'environment_or_secret_store_not_exposed',
      },
      gates: {
        schedulerActivationEnabled: gates.schedulerActivationEnabled,
        automaticExportEnvEnabled: gates.automaticExportEnvEnabled,
        sharepointLiveEnabled: gates.sharepointLiveEnabled,
        sharepointAuthLiveEnabled: gates.sharepointAuthLiveEnabled,
        sharepointValidateLiveEnabled: gates.sharepointValidateLiveEnabled,
        sharepointUploadLiveEnabled: gates.sharepointUploadLiveEnabled,
        approvedDestination: gates.approvedDestination,
        approvedFolderPath: gates.approvedFolderPath,
        // IDs present/absent only — never invent; values OK (not secrets)
        approvedSiteIdSet: !!gates.approvedSiteId,
        approvedDriveIdSet: !!gates.approvedDriveId,
        approvedFolderIdSet: !!gates.approvedFolderId,
      },
    };
  }

  async function getSettingsBundle(actor) {
    assertManagerActor(actor);
    const gates = deploymentGates();
    const requested = await readRequestedSettings();
    const built = buildEffective(requested, gates);
    if (!persistence.available) {
      built.automation_status = { code: 'disabled', label: 'Disabled' };
      built.effective = { ...built.effective, automatic_export_enabled: false };
    }
    const schedule = computeNextSchedulePreview(requested, built.effective.automatic_export_enabled);
    const packageInfo = packageContentsForFormat(requested.export_format);
    return {
      ok: true,
      persistence,
      export_format: packageInfo.export_format,
      package_contents: packageInfo.files,
      package_description: packageInfo.description,
      customer_facing_file_count: packageInfo.customer_facing_file_count,
      destination_display: {
        provider: built.effective.destination_provider,
        folder_path:
          built.effective.destination_provider === 'sharepoint'
            ? gates.approvedFolderPath || 'Daily Production Scans'
            : 'Local export directory',
        credentials_exposed: false,
      },
      sharepoint_connection: computeSharePointConnectionStatus({
        gates,
        lastValidation: lastConnectionValidation,
      }),
      schedule,
      scheduler_status: gates.schedulerActivationEnabled
        ? { code: 'enabled', label: 'Enabled' }
        : { code: 'disabled', label: 'Disabled' },
      ...built,
    };
  }

  async function saveSettings(actor, patch = {}, reason = null) {
    assertManagerActor(actor);
    if (!persistence.available) {
      const err = new Error('Persistent settings are not configured. Settings were not saved.');
      err.code = 'persistence_not_configured';
      err.status = 503;
      throw err;
    }

    for (const key of Object.keys(patch || {})) {
      if (key === 'update_reason') continue;
      if (FORBIDDEN_CLIENT_KEYS.includes(key) || /secret|password|token|credential|private.?key/i.test(key)) {
        const err = new Error(`Prohibited configuration field: ${key}`);
        err.code = 'forbidden_field';
        err.status = 400;
        throw err;
      }
      if (!USER_MANAGEABLE_KEYS.has(key)) {
        const err = new Error(`Unknown or prohibited settings field: ${key}`);
        err.code = 'unknown_field';
        err.status = 400;
        throw err;
      }
    }

    const before = await readRequestedSettings();
    const picked = pickUserManageableSettings(patch);
    const merged = validatePlanningExportSettings({ ...before, ...picked });

    // Conflicting delivery modes
    if (!merged.dated_file_enabled && !merged.latest_file_enabled) {
      const err = new Error('At least one of write history or write latest must be enabled.');
      err.code = 'invalid_settings';
      err.status = 400;
      throw err;
    }
    if (merged.automatic_export_enabled && !merged.daily_export_enabled && !merged.weekly_export_enabled) {
      const err = new Error('Enable daily and/or weekly schedule before requesting automation.');
      err.code = 'invalid_settings';
      err.status = 400;
      throw err;
    }

    const saved = await store.updateSettings(merged, {
      updated_by: actor.username || actor.name || 'manager',
      update_reason: reason || 'manager_dashboard_save',
    });

    const gates = deploymentGates();
    const built = buildEffective(validatePlanningExportSettings(saved), gates);
    const audit = {
      at: new Date().toISOString(),
      actor: actor.username || actor.name || 'manager',
      actor_id: actor.id || null,
      action: 'save_settings',
      previous: pickUserManageableSettings(before),
      next: pickUserManageableSettings(built.requested),
      result: 'ok',
    };
    auditLog.push(audit);
    if (auditLog.length > 200) auditLog.shift();
    if (typeof store.appendSettingsAudit === 'function') {
      await store.appendSettingsAudit(audit).catch(() => {});
    }

    const packageInfo = packageContentsForFormat(built.requested.export_format);
    return {
      ok: true,
      persistence,
      ...built,
      export_format: packageInfo.export_format,
      package_contents: packageInfo.files,
      package_description: packageInfo.description,
      customer_facing_file_count: packageInfo.customer_facing_file_count,
      schedule: computeNextSchedulePreview(built.requested, built.effective.automatic_export_enabled),
      audit: { at: audit.at, actor: audit.actor, action: audit.action },
    };
  }

  async function getStatus(actor) {
    assertManagerActor(actor);
    const bundle = await getSettingsBundle(actor);
    let lastSuccess = null;
    let lastFailed = null;
    let lastAttempted = null;
    let jobsAvailable = persistence.available;
    let lastScheduledSuccess = null;
    let lastScheduledFailed = null;
    let consecutiveFailures = 0;
    let nextEligibleRetry = null;
    try {
      if (!persistence.available) {
        jobsAvailable = false;
      } else {
      const jobs = await store.listJobs(100);
      const real = jobs.filter((j) => !j.dry_run);
      lastAttempted = jobs[0] ? sanitizeJobSummary(jobs[0]) : null;
      lastSuccess = real.find((j) => j.status === 'SUCCESS') || null;
      lastFailed = real.find((j) => j.status === 'FAILED' || j.status === 'PARTIAL') || null;
      lastScheduledSuccess =
        real.find(
          (j) =>
            j.status === 'SUCCESS' && String(j.trigger_type || '').toUpperCase() === 'SCHEDULED'
        ) || null;
      lastScheduledFailed =
        real.find(
          (j) =>
            (j.status === 'FAILED' || j.status === 'PARTIAL') &&
            String(j.trigger_type || '').toUpperCase() === 'SCHEDULED'
        ) || null;
      for (const j of real) {
        if (j.status === 'FAILED' || j.status === 'PARTIAL') consecutiveFailures += 1;
        else if (j.status === 'SUCCESS') break;
        else if (j.status === 'SKIPPED') continue;
        else break;
      }
      nextEligibleRetry =
        (real.find((j) => j.status === 'RETRY_PENDING' && j.next_eligible_retry_at) ||
          lastFailed ||
          {}).next_eligible_retry_at || null;
      lastSuccess = sanitizeJobSummary(lastSuccess);
      lastFailed = sanitizeJobSummary(lastFailed);
      lastScheduledSuccess = sanitizeJobSummary(lastScheduledSuccess);
      lastScheduledFailed = sanitizeJobSummary(lastScheduledFailed);
      }
    } catch (_e) {
      jobsAvailable = false;
    }
    return {
      ok: true,
      automation_status: bundle.automation_status,
      sharepoint_connection: bundle.sharepoint_connection,
      destination_display: bundle.destination_display,
      schedule: bundle.schedule,
      next_scheduled: bundle.schedule.next_scheduled,
      next_daily: bundle.schedule.next_daily,
      next_weekly: bundle.schedule.next_weekly,
      last_attempted_export: lastAttempted || 'unavailable',
      last_successful_export: lastSuccess || 'unavailable',
      last_failed_export: lastFailed || 'unavailable',
      last_successful_scheduled_export: lastScheduledSuccess || 'unavailable',
      last_failed_scheduled_export: lastScheduledFailed || 'unavailable',
      latest_package_status: lastSuccess ? lastSuccess.delivery_status : 'unavailable',
      exported_file_count: lastSuccess && lastSuccess.file_count != null ? lastSuccess.file_count : 'unavailable',
      eligible_tank_count:
        lastSuccess && lastSuccess.eligible_tank_count != null ? lastSuccess.eligible_tank_count : 'unavailable',
      last_sanitized_error: lastFailed && lastFailed.error_message ? lastFailed.error_message : 'unavailable',
      next_eligible_retry: jobsAvailable ? nextEligibleRetry : 'unavailable',
      consecutive_failure_count: jobsAvailable ? consecutiveFailures : null,
      job_metadata_available: jobsAvailable,
      persistence: bundle.persistence,
      gates: bundle.gates,
      effective: bundle.effective,
      export_format: bundle.requested.export_format,
      customer_facing_file_count: bundle.customer_facing_file_count,
      activation_mode:
        bundle.automation_status && bundle.automation_status.code === 'enabled'
          ? 'deployment_gated_enabled'
          : bundle.automation_status && bundle.automation_status.code === 'disabled'
            ? 'disabled'
            : 'configured_but_not_activated',
      requested: {
        automatic_export_enabled: bundle.requested.automatic_export_enabled,
        export_format: bundle.requested.export_format,
        daily_export_enabled: bundle.requested.daily_export_enabled,
        weekly_export_enabled: bundle.requested.weekly_export_enabled,
        catch_up_window_minutes: bundle.requested.catch_up_window_minutes,
      },
      scheduler_status: bundle.scheduler_status || { code: 'disabled', label: 'Disabled' },
    };
  }

  async function previewExport(actor, options = {}) {
    assertManagerActor(actor);
    const lim = previewLimiter.check(String(actor.id || actor.username || 'manager'));
    if (!lim.ok) {
      const err = new Error('Preview rate limit exceeded. Try again shortly.');
      err.code = 'rate_limited';
      err.status = 429;
      err.retryAfterMs = lim.retryAfterMs;
      throw err;
    }
    const runtimeFactory = deps.createRuntime || deps.runtimeFactory;
    const generatePackage = deps.generatePackage;
    if (!runtimeFactory || !generatePackage) {
      const err = new Error('Preview engine is not configured.');
      err.code = 'preview_unavailable';
      err.status = 503;
      throw err;
    }

    const requested = await readRequestedSettings();
    const gates = deploymentGates();
    const built = buildEffective(requested, gates);
    const cfg = settingsToRuntimeConfig(built.requested, {
      automaticExportEnabled: false,
      sharepointLiveEnabled: false,
    });

    const runtime = typeof runtimeFactory === 'function' ? runtimeFactory() : runtimeFactory;
    try {
      const tz = cfg.timezone || 'America/Chicago';
      const parts = zonedParts(new Date(), tz);
      const endDate = options.endDate || parts.ymd;
      const startDate =
        options.startDate || addDaysYmd(endDate, -(Number(cfg.recentCompletedDays) || 30));
      const exportFormat = normalizeExportFormat(
        options.exportFormat || options.export_format || requested.export_format || cfg.exportFormat
      );
      const snap = await runtime.withConsistentReadSnapshot(async (rt) =>
        generatePackage(rt, {
          startDate,
          endDate,
          scope: options.scope || cfg.scope || requested.export_scope,
          timezone: tz,
          recentCompletedDays: cfg.recentCompletedDays,
          snapshotVerified: true,
          snapshotMode: 'repeatable_read_read_only',
          exportFormat,
        })
      );
      const pkg = snap.result;
      return {
        ok: !!pkg.ok,
        preview: true,
        uploaded: false,
        history_published: false,
        latest_replaced: false,
        snapshot_verified: !!snap.snapshotVerified,
        export_format: exportFormat,
        customer_facing_file_count: (pkg.files || []).length,
        eligible_tank_count: pkg.manifest ? pkg.manifest.eligible_tank_count : null,
        files: (pkg.files || []).map((f) => ({
          key: f.key,
          filename: f.filename,
          row_count: f.row_count,
          column_count: f.column_count,
          bytes: f.bytes,
          sha256: f.sha256,
        })),
        error: pkg.ok ? null : pkg.error || 'preview_failed',
        message: pkg.ok ? 'Read-only package preview generated.' : pkg.message || 'Preview failed.',
      };
    } finally {
      if (runtime && typeof runtime.close === 'function' && deps.closeRuntime !== false) {
        await runtime.close().catch(() => {});
      }
    }
  }

  async function validateConnection(actor, options = {}) {
    assertManagerActor(actor);
    const gates = deploymentGates();
    const forceMock = options.forceMock === true || !gates.sharepointLiveEnabled || !gates.sharepointValidateLiveEnabled;

    if (!forceMock && (!gates.sharepointLiveEnabled || !gates.sharepointValidateLiveEnabled)) {
      const err = new Error('Live SharePoint validation is disabled by deployment gates.');
      err.code = 'sharepoint_validate_disabled';
      err.status = 403;
      throw err;
    }

    let dest;
    if (deps.destination && typeof deps.destination.verifyConnection === 'function' && options.useInjectedDestination) {
      dest = deps.destination;
    } else if (gates.approvedDestination === 'local' && !options.asSharePoint) {
      dest = createDestination('local', { directory: deps.localDirectory });
      const result = await dest.verifyConnection({ directory: deps.localDirectory });
      lastConnectionValidation = {
        ok: true,
        mode: 'local',
        at: new Date().toISOString(),
        provider: 'local',
        directory: result.directory || null,
        mutated: false,
      };
      return {
        ok: true,
        read_only: true,
        mutated: false,
        mode: 'local',
        provider: 'local',
        message: 'Local destination verified (read-only).',
        connection: lastConnectionValidation,
      };
    } else {
      const mockEnv = deps.mockEnv || createMockGraphEnvironment({
        siteId: gates.approvedSiteId || 'mock-site-id',
        driveId: gates.approvedDriveId || 'mock-drive-id',
        folderId: gates.approvedFolderId || 'mock-folder-id',
        folderPath: gates.approvedFolderPath || 'Daily Production Scans',
      });
      dest = createDestination('sharepoint', {
        forceMock: true,
        skipBackoff: true,
        config: {
          sharepointLiveEnabled: false,
          siteId: gates.approvedSiteId || mockEnv.siteId,
          driveId: gates.approvedDriveId || mockEnv.driveId,
          folderId: gates.approvedFolderId || mockEnv.folderId,
          folderPath: gates.approvedFolderPath || mockEnv.folderPath,
        },
        mockEnv,
      });
    }

    const result = await dest.verifyConnection();
    lastConnectionValidation = {
      ok: !!result.ok,
      mode: result.mode || (forceMock ? 'mock' : 'live'),
      at: new Date().toISOString(),
      provider: 'sharepoint',
      site: result.site || null,
      drive: result.drive || null,
      folder: result.folder || null,
      mutated: !!result.mutated,
      message: result.ok ? null : result.message || null,
    };
    // Never claim live verified from mock
    if (lastConnectionValidation.mode === 'mock' && lastConnectionValidation.ok) {
      lastConnectionValidation.label = 'Mock verified';
    }
    return {
      ok: !!result.ok,
      read_only: true,
      mutated: false,
      mode: lastConnectionValidation.mode,
      provider: 'sharepoint',
      message:
        lastConnectionValidation.mode === 'mock'
          ? 'Mock SharePoint connection validated (read-only). Not a live tenant connection.'
          : 'Live SharePoint connection validated (read-only).',
      connection: lastConnectionValidation,
      site: result.site || null,
      drive: result.drive || null,
      folder: result.folder || null,
    };
  }

  async function runExportNow(actor, options = {}) {
    assertManagerActor(actor);
    const lim = runLimiter.check(String(actor.id || actor.username || 'manager'));
    if (!lim.ok) {
      const err = new Error('Run Export Now rate limit exceeded.');
      err.code = 'rate_limited';
      err.status = 429;
      throw err;
    }

    if (!persistence.available) {
      const err = new Error('Persistent export storage is not configured. Run Export Now is unavailable.');
      err.code = 'persistence_not_configured';
      err.status = 503;
      throw err;
    }

    const gates = deploymentGates();
    const requested = await readRequestedSettings();
    const built = buildEffective(requested, gates);

    // Phase 4.3: disable live destination runs
    if (built.effective.destination_provider === 'sharepoint' && gates.sharepointLiveEnabled) {
      const err = new Error('Live SharePoint Run Export Now is disabled in this phase.');
      err.code = 'live_run_disabled';
      err.status = 403;
      throw err;
    }
    if (options.forceLiveSharePoint || options.bypassLiveGates) {
      const err = new Error('Force flags cannot bypass live SharePoint safety gates.');
      err.code = 'sharepoint_live_disabled';
      err.status = 403;
      throw err;
    }
    if (!options.confirmed) {
      const err = new Error('Explicit confirmation is required to run export now.');
      err.code = 'confirmation_required';
      err.status = 400;
      throw err;
    }

    const jobApi = typeof deps.getJobApi === 'function' ? deps.getJobApi() : deps.jobApi;
    if (!jobApi || typeof jobApi.runPackageOnce !== 'function') {
      const err = new Error('Export job runner is not configured.');
      err.code = 'job_unavailable';
      err.status = 503;
      throw err;
    }

    const requestId = options.requestId || crypto.randomUUID();
    // Duplicate submission protection via request id + lock inside job
    const result = await jobApi.runPackageOnce({
      triggerType: 'MANUAL',
      initiatedBy: actor.username || actor.name || 'manager',
      requestId,
      dryRun: !!options.dryRun,
      scope: options.scope || built.requested.export_scope,
      exportFormat: built.requested.export_format || EXPORT_FORMATS.COMBINED_CSV,
      // Never enable live sharepoint via run
      forceLiveSharePoint: false,
    });

    auditLog.push({
      at: new Date().toISOString(),
      actor: actor.username || actor.name || 'manager',
      action: 'run_export_now',
      request_id: requestId,
      result: result && result.status ? result.status : 'unknown',
      dry_run: !!options.dryRun,
    });

    return {
      ok: !!(result && (result.ok || result.status === 'SUCCESS' || result.status === 'SKIPPED')),
      request_id: requestId,
      result: sanitizeJobSummary(result) || result,
      live_bypassed: false,
      destination: built.effective.destination_provider,
    };
  }

  return {
    assertManagerActor,
    getSettingsBundle,
    saveSettings,
    getStatus,
    previewExport,
    validateConnection,
    runExportNow,
    deploymentGates,
    get auditLog() {
      return auditLog.slice();
    },
    get lastConnectionValidation() {
      return lastConnectionValidation;
    },
    FORBIDDEN_CLIENT_KEYS,
    persistence,
  };
}

module.exports = {
  createPlanningExportDashboardService,
  loadDeploymentGates,
  computeAutomationStatus,
  computeSharePointConnectionStatus,
  computeNextSchedulePreview,
  createRateLimiter,
  assertManagerActor,
  FORBIDDEN_CLIENT_KEYS,
  sanitizeJobSummary,
  packageContentsForFormat,
};
