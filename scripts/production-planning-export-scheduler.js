'use strict';

/**
 * Phase 4.4 — Production Planning Export scheduler tick.
 *
 * External (stateless) runner invokes runSchedulerTick({ now }).
 * Does not use setInterval. Live SharePoint and production activation stay gated off.
 */

const crypto = require('crypto');
const {
  evaluateDualSchedules,
  nextOccurrenceHint,
  matchesOccurrenceBase,
  occurrenceBaseFromKey,
  zonedParts,
} = require('./production-planning-export-schedule');
const {
  validatePlanningExportSettings,
  settingsToRuntimeConfig,
  SETTINGS_DEFAULTS,
} = require('./production-planning-export-settings');
const { loadDeploymentGates, computeAutomationStatus } = require('./production-planning-export-dashboard-service');
const { createFileMetadataStore, STATUS } = require('./production-planning-export-store');
const { createProductionPlanningExportJob } = require('./production-planning-export-job');
const { loadPlanningExportConfig } = require('./production-planning-export-config');

function parseBool(v, fallback) {
  if (typeof v === 'boolean') return v;
  if (v == null || v === '') return fallback;
  const s = String(v).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

function assertProductionActivationAllowed(env = process.env) {
  if (parseBool(env.PLANNING_EXPORT_ALLOW_PRODUCTION, false)) {
    const err = new Error(
      'PLANNING_EXPORT_ALLOW_PRODUCTION is set but Phase 4.4 rejects production activation. Live automation is not authorized.'
    );
    err.code = 'production_activation_rejected';
    err.retryable = false;
    throw err;
  }
}

function assertLiveSharePointRejected(cfg, options = {}) {
  if (options.forceLiveSharePoint || options.bypassLiveGates) {
    const err = new Error('Force flags cannot bypass live SharePoint safety gates.');
    err.code = 'sharepoint_live_disabled';
    err.retryable = false;
    throw err;
  }
  if (String(cfg.destination || '').toLowerCase() === 'sharepoint' && cfg.sharepointLiveEnabled) {
    const err = new Error('Live SharePoint scheduling is disabled in Phase 4.4.');
    err.code = 'sharepoint_live_disabled';
    err.retryable = false;
    throw err;
  }
}

function createPlanningExportScheduler(deps = {}) {
  const env = deps.env || process.env;
  const store = deps.store || createFileMetadataStore({ directory: deps.metadataDir });
  const gatesLoader = deps.loadGates || (() => loadDeploymentGates(env));

  function getJobApi(runtimeCfg) {
    if (typeof deps.getJobApi === 'function') return deps.getJobApi(runtimeCfg);
    if (deps.jobApi) return deps.jobApi;
    return createProductionPlanningExportJob({
      store,
      config: runtimeCfg,
      runtime: deps.runtime || null,
      destination: deps.destination || null,
      mockEnv: deps.mockEnv || null,
      skipBackoff: !!deps.skipBackoff,
      closeRuntime: deps.closeRuntime,
    });
  }

  async function readRequestedSettings() {
    const raw = await store.getSettings();
    return validatePlanningExportSettings(raw || SETTINGS_DEFAULTS);
  }

  function effectiveAutomation(requested, gates) {
    const status = computeAutomationStatus(requested, gates);
    // Phase 4.4: effective on only when deployment gates allow (defaults remain off).
    const effectiveOn =
      status.code === 'enabled' ||
      (deps.forceEffectiveLocal === true &&
        !!requested.automatic_export_enabled &&
        (!!requested.daily_export_enabled || !!requested.weekly_export_enabled));
    return { status, effectiveOn };
  }

  async function findPriorSuccess(occurrenceBase, exactKey) {
    if (typeof store.findSuccessfulOccurrence === 'function' && occurrenceBase) {
      const byBase = await store.findSuccessfulOccurrence(occurrenceBase);
      if (byBase) return byBase;
    }
    if (exactKey && typeof store.findSuccessfulScheduled === 'function') {
      return store.findSuccessfulScheduled(exactKey);
    }
    return null;
  }

  /**
   * Main tick entry. Inject `now` for deterministic tests.
   */
  async function runSchedulerTick(options = {}) {
    assertProductionActivationAllowed(env);

    const now = options.now ? new Date(options.now) : new Date();
    const gates = gatesLoader();
    const requested = await readRequestedSettings();
    const { status: automationStatus, effectiveOn } = effectiveAutomation(requested, gates);

    const preview = {
      daily: nextOccurrenceHint('daily', requested, now),
      weekly: nextOccurrenceHint('weekly', requested, now),
    };

    const tickId = options.tickId || crypto.randomUUID();
    const baseResult = {
      ok: true,
      tick_id: tickId,
      at: now.toISOString(),
      timezone: requested.timezone || 'America/Chicago',
      local_parts: zonedParts(now, requested.timezone || 'America/Chicago'),
      requested_automation: !!requested.automatic_export_enabled,
      effective_automation: effectiveOn,
      automation_status: automationStatus,
      export_format: requested.export_format,
      destination: requested.destination_provider,
      next_occurrences: preview,
      due: [],
      results: [],
      mode: effectiveOn
        ? requested.destination_provider === 'sharepoint'
          ? 'mock_or_gated_sharepoint'
          : 'local_scheduled'
        : automationStatus.code === 'disabled'
          ? 'disabled'
          : 'configured_but_not_activated',
    };

    if (!effectiveOn && !options.forceScheduled) {
      return {
        ...baseResult,
        ok: true,
        skipped: true,
        reason:
          automationStatus.code === 'disabled'
            ? 'automatic_export_disabled'
            : 'effective_automation_disabled',
        message:
          automationStatus.code === 'disabled'
            ? 'Automatic export is disabled in settings.'
            : 'Automation is requested but blocked by deployment gates (scheduler not activated).',
      };
    }

    // Simulate local effective path for tests / authorized local demos only.
    const evalSettings = {
      ...requested,
      automatic_export_enabled: true,
      catch_up_window_minutes: requested.catch_up_window_minutes,
    };
    const evaluation = evaluateDualSchedules(evalSettings, now, {
      ignoreAutomaticFlag: true,
      exactMinute: !!options.exactMinute,
    });
    baseResult.due = evaluation.due.map((d) => ({
      scheduleType: d.scheduleType,
      key: d.key,
      occurrence_base: d.occurrence_base,
      reason: d.reason,
      missed: !!d.missed,
      scheduled_local: d.scheduled_local,
    }));
    baseResult.evaluation = {
      daily: { ok: evaluation.daily.ok, reason: evaluation.daily.reason, key: evaluation.daily.key },
      weekly: { ok: evaluation.weekly.ok, reason: evaluation.weekly.reason, key: evaluation.weekly.key },
    };

    if (!evaluation.due.length) {
      return {
        ...baseResult,
        skipped: true,
        reason: 'no_due_occurrences',
        message: 'No daily or weekly occurrences are due at this tick.',
      };
    }

    const runtimeCfg = settingsToRuntimeConfig(requested, {
      automaticExportEnabled: true,
      sharepointLiveEnabled: false,
      sharepointAuthLiveEnabled: false,
      sharepointUploadLiveEnabled: false,
      metadataDir: deps.metadataDir,
      localDirectory: deps.localDirectory,
      ...(deps.configOverrides || {}),
    });

    try {
      assertLiveSharePointRejected(runtimeCfg, options);
    } catch (err) {
      return {
        ...baseResult,
        ok: false,
        skipped: false,
        reason: err.code,
        message: err.message,
        results: [],
      };
    }

    // Force destination to local or mock-only sharepoint adapter injected by deps.
    if (String(runtimeCfg.destination).toLowerCase() === 'sharepoint' && !deps.destination) {
      runtimeCfg.sharepointLiveEnabled = false;
    }

    const jobApi = getJobApi(runtimeCfg);
    const results = [];

    for (const occurrence of evaluation.due) {
      const prior = await findPriorSuccess(occurrence.occurrence_base, occurrence.key);
      if (prior && !options.allowDuplicateScheduled) {
        results.push({
          scheduleType: occurrence.scheduleType,
          scheduled_execution_key: occurrence.key,
          occurrence_base: occurrence.occurrence_base,
          status: STATUS.SKIPPED,
          ok: true,
          skipped_duplicate_of: prior.job_id,
          reason: 'already_completed',
          message: 'Scheduled occurrence already completed successfully.',
          scheduled_local: occurrence.scheduled_local,
          executed_at: null,
          missed_recovery: !!occurrence.missed,
        });
        continue;
      }

      const run = await jobApi.runPackageOnce({
        triggerType: 'SCHEDULED',
        scheduledExecutionKey: occurrence.key,
        occurrenceBase: occurrence.occurrence_base,
        scheduleType: occurrence.scheduleType,
        scheduledLocal: occurrence.scheduled_local || null,
        missedRecovery: !!occurrence.missed,
        forceScheduled: true, // due already evaluated; bypass legacy single-frequency window
        ignoreScheduleWindow: true,
        now,
        exportFormat: requested.export_format,
        scope: requested.export_scope,
        dryRun: !!options.dryRun,
        skipBackoff: options.skipBackoff !== false,
        requireLocal: options.requireLocal !== false,
        initiatedBy: options.initiatedBy || 'scheduler_tick',
        requestId: `${tickId}:${occurrence.scheduleType}`,
        allowDuplicateScheduled: !!options.allowDuplicateScheduled,
        // Snapshot as_of is always the tick's actual `now` inside the job.
      });

      results.push({
        scheduleType: occurrence.scheduleType,
        scheduled_execution_key: occurrence.key,
        occurrence_base: occurrence.occurrence_base,
        status: run.status,
        ok: !!run.ok,
        job_id: run.job && run.job.job_id,
        error: run.error || null,
        message: run.message || null,
        skipped_duplicate_of: run.skipped_duplicate_of || null,
        scheduled_local: occurrence.scheduled_local,
        executed_at: now.toISOString(),
        snapshot_as_of: now.toISOString(),
        missed_recovery: !!occurrence.missed,
        export_format: requested.export_format,
        package_files: run.package && run.package.files ? run.package.files.length : null,
        delivery: run.delivery
          ? {
              dated_delivered: !!run.delivery.dated_delivered,
              latest_delivered: !!run.delivery.latest_delivered,
              delivery_status: run.delivery.delivery_status || null,
            }
          : null,
        note: occurrence.missed
          ? 'Missed-run recovery: data snapshot time is the actual execution instant, not the original due minute.'
          : null,
      });
    }

    const anyFailed = results.some((r) => !r.ok && r.status !== STATUS.SKIPPED);
    return {
      ...baseResult,
      ok: !anyFailed,
      skipped: results.every((r) => r.status === STATUS.SKIPPED),
      results,
    };
  }

  return {
    runSchedulerTick,
    readRequestedSettings,
    evaluateDualSchedules,
    nextOccurrenceHint,
    store,
    STATUS,
  };
}

module.exports = {
  createPlanningExportScheduler,
  assertProductionActivationAllowed,
  assertLiveSharePointRejected,
  matchesOccurrenceBase,
  occurrenceBaseFromKey,
};
