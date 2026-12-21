'use strict';

/**
 * Phase 4.5 — Export execution history, health, safe recovery, historical download.
 * Reuses existing job store + export engine. Does not activate live SharePoint or production automation.
 */

const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { STATUS } = require('./production-planning-export-store');
const {
  classifyExportError,
  displayStatus,
  sanitizeExportErrorMessage,
} = require('./production-planning-export-errors');
const {
  assertManagerActor,
  loadDeploymentGates,
  computeAutomationStatus,
  createRateLimiter,
  sanitizeJobSummary,
} = require('./production-planning-export-dashboard-service');
const {
  validatePlanningExportSettings,
  SETTINGS_DEFAULTS,
} = require('./production-planning-export-settings');
const { nextOccurrenceHint: nextHint, evaluateDualSchedules } = require('./production-planning-export-schedule');
const { assertProductionActivationAllowed } = require('./production-planning-export-scheduler');

/** Capability keys — all require existing MANAGER role; no new roles granted. */
const CAPABILITIES = Object.freeze({
  VIEW_HISTORY: 'export_history_view',
  VIEW_DETAILS: 'export_history_details',
  DOWNLOAD: 'export_history_download',
  RETRY: 'export_history_retry',
  RECOVER: 'export_history_recover',
  CHANGE_SETTINGS: 'export_settings_change',
});

function assertCapability(actor, capability) {
  assertManagerActor(actor);
  // Phase 4.5: capabilities are documented separately but all map to MANAGER only.
  // Do not grant to non-MANAGER roles.
  if (!actor || String(actor.role || '').toUpperCase() !== 'MANAGER') {
    const err = new Error(`Missing capability: ${capability}`);
    err.code = 'forbidden';
    err.status = 403;
    throw err;
  }
}

function triggerDisplay(job) {
  const t = String(job.trigger_type || '').toUpperCase();
  if (t === 'MANUAL') return 'MANUAL';
  const st = String(job.schedule_type || '').toLowerCase();
  if (st === 'daily') return 'DAILY';
  if (st === 'weekly') return 'WEEKLY';
  if (job.occurrence_base && String(job.occurrence_base).startsWith('weekly:')) return 'WEEKLY';
  if (job.occurrence_base && String(job.occurrence_base).startsWith('daily:')) return 'DAILY';
  return t === 'SCHEDULED' ? 'SCHEDULED' : t || 'UNKNOWN';
}

function sanitizeHistoryRow(job) {
  if (!job) return null;
  const classified =
    job.error_code || job.error_message
      ? classifyExportError({
          code: job.error_code || 'unknown_failure',
          message: job.error_message,
          retryable: job.error_disposition === 'retryable',
        })
      : null;
  return {
    job_id: job.job_id,
    execution_id: job.job_id,
    scheduled_occurrence_id: job.occurrence_base || job.scheduled_execution_key || null,
    trigger: triggerDisplay(job),
    trigger_type: job.trigger_type || null,
    schedule_type: job.schedule_type || null,
    export_format: job.export_format || null,
    destination_provider: job.destination_provider || null,
    destination_identity: job.destination_identity || null,
    scheduled_local: job.scheduled_local || null,
    scheduled_for: job.scheduled_for || null,
    started_at: job.started_at || null,
    finished_at: job.finished_at || null,
    created_at: job.created_at || null,
    snapshot_as_of: job.snapshot_as_of || null,
    duration_ms: job.duration_ms != null ? job.duration_ms : null,
    status: job.status,
    status_display: displayStatus(job.status),
    delivery_status: job.delivery_status || null,
    publication_verified: job.publication_verified === true,
    dated_delivered: !!job.dated_delivered,
    latest_delivered: !!job.latest_delivered,
    tank_count: job.eligible_tank_count != null ? job.eligible_tank_count : job.row_count,
    piece_count: job.piece_count != null ? job.piece_count : null,
    pause_event_count: job.pause_event_count != null ? job.pause_event_count : null,
    rework_event_count: job.rework_event_count != null ? job.rework_event_count : null,
    file_count: job.package_file_count != null ? job.package_file_count : null,
    attempt_count: job.attempt_count != null ? job.attempt_count : 0,
    max_attempts: job.max_attempts != null ? job.max_attempts : null,
    error_code: job.error_code || (classified && classified.error_code) || null,
    error_category: job.error_category || (classified && classified.error_category) || null,
    error_disposition: job.error_disposition || (classified && classified.disposition) || null,
    error_message: job.error_message ? String(job.error_message).slice(0, 300) : null,
    next_eligible_retry_at: job.next_eligible_retry_at || null,
    recovered_from_job_id: job.recovered_from_job_id || null,
    missed_recovery: !!job.missed_recovery,
    dry_run: !!job.dry_run,
    download_available: !!(
      job.history_dir &&
      (job.status === STATUS.SUCCESS || job.status === STATUS.PARTIAL) &&
      job.dated_delivered
    ),
    can_retry: job.status === STATUS.FAILED || job.status === STATUS.PARTIAL,
    can_recover_partial: job.status === STATUS.PARTIAL,
  };
}

function sanitizeHistoryDetail(job) {
  const row = sanitizeHistoryRow(job);
  if (!row) return null;
  return {
    ...row,
    file_names: Array.isArray(job.file_names) ? job.file_names.slice(0, 20) : null,
    file_sizes: Array.isArray(job.file_sizes) ? job.file_sizes.slice(0, 20) : null,
    file_hashes: Array.isArray(job.file_hashes)
      ? job.file_hashes.slice(0, 20).map((f) => ({
          filename: f.filename || f.name || null,
          sha256: f.sha256 || null,
          bytes: f.bytes != null ? f.bytes : null,
        }))
      : null,
    history_dir: job.history_dir || null,
    output_filename: job.output_filename || null,
    latest_filename: job.latest_filename || null,
    sha256: job.sha256 || null,
    export_scope: job.export_scope || null,
    start_date: job.start_date || null,
    end_date: job.end_date || null,
    initiated_by: job.initiated_by || null,
    recommended_next_action: job.error_code
      ? classifyExportError({
          code: job.error_code,
          message: job.error_message,
          retryable: job.error_disposition === 'retryable',
        }).recommended_next_action
      : job.status === STATUS.SUCCESS
        ? 'No action required.'
        : job.status === STATUS.PARTIAL
          ? 'Recover partial publication after verifying destination state.'
          : null,
  };
}

function createPlanningExportHistoryService(deps = {}) {
  const store = deps.store;
  if (!store) {
    const err = new Error('History service requires a persistent job store.');
    err.code = 'invalid_store';
    throw err;
  }
  const env = deps.env || process.env;
  const localDirectory = path.resolve(
    deps.localDirectory ||
      process.env.PLANNING_EXPORT_LOCAL_DIR ||
      path.join(require('os').tmpdir(), 'planning-export')
  );
  const retryLimiter = deps.retryLimiter || createRateLimiter({ windowMs: 60 * 1000, max: 8 });

  function getJobApi() {
    if (typeof deps.getJobApi === 'function') return deps.getJobApi();
    if (deps.jobApi) return deps.jobApi;
    const err = new Error('Export job API is not configured.');
    err.code = 'missing_runtime';
    err.status = 503;
    throw err;
  }

  async function readSettings() {
    const raw = await store.getSettings();
    return validatePlanningExportSettings(raw || SETTINGS_DEFAULTS);
  }

  async function listHistory(actor, query = {}) {
    assertCapability(actor, CAPABILITIES.VIEW_HISTORY);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 25));
    const offset = Math.max(0, Number(query.offset) || 0);
    if (offset > 5000) {
      const err = new Error('History offset exceeds allowed maximum.');
      err.code = 'invalid_query';
      err.status = 400;
      throw err;
    }
    const filters = {
      status: query.status || null,
      trigger_type: query.trigger || query.trigger_type || null,
      schedule_type: query.schedule_type || null,
      export_format: query.export_format || query.format || null,
      destination_provider: query.destination || query.destination_provider || null,
      from: query.from || query.start || null,
      to: query.to || query.end || null,
      include_dry_run: query.include_dry_run === true || query.include_dry_run === 'true',
      limit,
      offset,
    };
    if (store.adapter === 'unavailable' || store.available === false) {
      return {
        ok: true,
        history_available: false,
        message: 'Export history is unavailable until persistent storage is configured.',
        total: 0,
        limit,
        offset,
        has_more: false,
        jobs: [],
      };
    }
    const result =
      typeof store.queryJobs === 'function'
        ? await store.queryJobs(filters)
        : { jobs: (await store.listJobs(limit + offset)).slice(offset, offset + limit), total: null, limit, offset };
    return {
      ok: true,
      history_available: true,
      total: result.total != null ? result.total : result.jobs.length,
      limit: result.limit || limit,
      offset: result.offset || offset,
      has_more: !!result.has_more,
      jobs: (result.jobs || []).map(sanitizeHistoryRow),
    };
  }

  async function getExecution(actor, jobId) {
    assertCapability(actor, CAPABILITIES.VIEW_DETAILS);
    const id = String(jobId || '').trim();
    if (!/^[a-zA-Z0-9_-]{8,80}$/.test(id)) {
      const err = new Error('Invalid execution id.');
      err.code = 'invalid_execution_id';
      err.status = 400;
      throw err;
    }
    const job = await store.getJob(id);
    if (!job) {
      const err = new Error('Execution not found.');
      err.code = 'job_not_found';
      err.status = 404;
      throw err;
    }
    let related = [];
    try {
      const q =
        typeof store.queryJobs === 'function'
          ? await store.queryJobs({ limit: 50, include_dry_run: true })
          : { jobs: await store.listJobs(50) };
      related = (q.jobs || [])
        .filter(
          (j) =>
            j.job_id !== job.job_id &&
            (j.recovered_from_job_id === job.job_id ||
              job.recovered_from_job_id === j.job_id ||
              (job.occurrence_base && j.occurrence_base === job.occurrence_base))
        )
        .slice(0, 10)
        .map(sanitizeHistoryRow);
    } catch (_e) {
      related = [];
    }
    return {
      ok: true,
      execution: sanitizeHistoryDetail(job),
      related_executions: related,
      actions: {
        view_details: true,
        retry: job.status === STATUS.FAILED || job.status === STATUS.PARTIAL,
        recover_partial: job.status === STATUS.PARTIAL,
        download: !!(job.history_dir && job.dated_delivered && (job.status === STATUS.SUCCESS || job.status === STATUS.PARTIAL)),
      },
    };
  }

  /**
   * Health summary for dashboard / future notifications (no external senders activated).
   */
  async function getHealth(actor, options = {}) {
    assertCapability(actor, CAPABILITIES.VIEW_HISTORY);
    const now = options.now ? new Date(options.now) : new Date();
    if (store.adapter === 'unavailable' || store.available === false) {
      const requested = validatePlanningExportSettings(SETTINGS_DEFAULTS);
      const gates = loadDeploymentGates(env);
      return {
        ok: true,
        health: {
          code: 'NOT_CONFIGURED',
          label: 'Not configured',
          reason: 'Export monitoring is unavailable until persistent storage is configured.',
        },
        consecutive_failures: 0,
        next_eligible_retry: null,
        next_daily: nextHint('daily', requested, now).next_local || null,
        next_weekly: nextHint('weekly', requested, now).next_local || null,
        automation_status: { code: 'disabled', label: 'Disabled' },
        scheduler_status: gates.schedulerActivationEnabled
          ? { code: 'enabled', label: 'Enabled' }
          : { code: 'disabled', label: 'Disabled' },
        note: 'Persistent export history is not configured.',
      };
    }
    const requested = await readSettings();
    const gates = loadDeploymentGates(env);
    const automation = computeAutomationStatus(requested, gates);
    const effectiveOn =
      automation.code === 'enabled' ||
      (deps.forceEffectiveLocal === true &&
        !!requested.automatic_export_enabled &&
        (!!requested.daily_export_enabled || !!requested.weekly_export_enabled));

    let jobs = [];
    try {
      const q =
        typeof store.queryJobs === 'function'
          ? await store.queryJobs({ limit: 100, include_dry_run: false })
          : { jobs: await store.listJobs(100) };
      jobs = q.jobs || [];
    } catch (_e) {
      return {
        ok: true,
        health: {
          code: 'UNKNOWN',
          label: 'Unknown',
          reason: 'Execution history unavailable.',
        },
        consecutive_failures: 0,
        next_eligible_retry: null,
        next_daily: nextHint('daily', requested, now).next_local || null,
        next_weekly: nextHint('weekly', requested, now).next_local || null,
      };
    }

    if (!requested.automatic_export_enabled) {
      return buildHealthResult('DISABLED', 'Automation intentionally disabled.', {
        requested,
        gates,
        automation,
        effectiveOn,
        jobs,
        now,
      });
    }

    if (
      requested.destination_provider === 'sharepoint' &&
      !gates.sharepointLiveEnabled &&
      String(env.PLANNING_EXPORT_DESTINATION || 'local').toLowerCase() === 'sharepoint' &&
      !deps.allowMockSharePointHealth
    ) {
      // Missing live config when destination is sharepoint and gates off is NOT_CONFIGURED only if required fields absent for future live — for mock-local, continue.
    }

    if (!requested.destination_provider) {
      return buildHealthResult('NOT_CONFIGURED', 'Destination is not configured.', {
        requested,
        gates,
        automation,
        effectiveOn,
        jobs,
        now,
      });
    }

    if (!effectiveOn) {
      return buildHealthResult('DISABLED', 'Requested but blocked by deployment gates (not activated).', {
        requested,
        gates,
        automation,
        effectiveOn,
        jobs,
        now,
        codeOverride: 'DISABLED',
      });
    }

    const real = jobs.filter((j) => !j.dry_run);
    if (!real.length) {
      return buildHealthResult('UNKNOWN', 'Insufficient execution history to determine health.', {
        requested,
        gates,
        automation,
        effectiveOn,
        jobs,
        now,
      });
    }

    let consecutive = 0;
    for (const j of real) {
      if (j.status === STATUS.FAILED || j.status === STATUS.PARTIAL) consecutive += 1;
      else if (j.status === STATUS.SUCCESS) break;
      else if (j.status === STATUS.SKIPPED) continue;
      else break;
    }

    const last = real[0];
    const retryPending = real.find((j) => j.status === STATUS.RETRY_PENDING);
    const unresolvedPartial = real.find((j) => j.status === STATUS.PARTIAL);
    const nextRetry =
      (retryPending && retryPending.next_eligible_retry_at) ||
      (unresolvedPartial && unresolvedPartial.next_eligible_retry_at) ||
      (last && last.next_eligible_retry_at) ||
      null;

    if (consecutive >= 3 || (last && last.error_disposition === 'admin_attention')) {
      return buildHealthResult('ERROR', 'Repeated or permanent failures require attention.', {
        requested,
        gates,
        automation,
        effectiveOn,
        jobs,
        now,
        consecutive,
        nextRetry,
      });
    }
    if (unresolvedPartial || retryPending || consecutive >= 1) {
      return buildHealthResult('WARNING', 'Recoverable failure, retry pending, or partial publication.', {
        requested,
        gates,
        automation,
        effectiveOn,
        jobs,
        now,
        consecutive,
        nextRetry,
      });
    }

    // Overdue check only for enabled schedules when effective
    const overdue = computeOverdue(requested, real, now);
    if (overdue) {
      return buildHealthResult('WARNING', overdue, {
        requested,
        gates,
        automation,
        effectiveOn,
        jobs,
        now,
        consecutive,
        nextRetry,
      });
    }

    return buildHealthResult('HEALTHY', 'Recent expected executions succeeded.', {
      requested,
      gates,
      automation,
      effectiveOn,
      jobs,
      now,
      consecutive: 0,
      nextRetry: null,
    });
  }

  function computeOverdue(requested, jobs, now) {
    const catchUp = Number(requested.catch_up_window_minutes) || 720;
    // Only flag overdue if a schedule is enabled and the last SUCCESS for that type is older than ~36h for daily / ~8d for weekly after due.
    if (requested.daily_export_enabled) {
      const lastDaily = jobs.find(
        (j) =>
          j.status === STATUS.SUCCESS &&
          (j.schedule_type === 'daily' || (j.occurrence_base && String(j.occurrence_base).startsWith('daily:')))
      );
      const hint = nextHint('daily', requested, now);
      // If next daily is far in the past somehow — skip. Overdue: no success in last 36 hours while daily enabled.
      const cutoff = now.getTime() - 36 * 3600 * 1000;
      if (!lastDaily || Date.parse(lastDaily.finished_at || lastDaily.created_at || 0) < cutoff) {
        // Only warn if we're past today's due + catch-up window conceptually — keep conservative:
        // if never ran and catch-up would already have expired for today's due, warn.
        const evalNow = evaluateDualSchedules(
          { ...requested, automatic_export_enabled: true },
          now,
          { ignoreAutomaticFlag: true }
        );
        if (evalNow.daily && evalNow.daily.reason === 'catch_up_window_expired' && !lastDaily) {
          return 'Daily schedule appears overdue (catch-up window expired without success).';
        }
        if (lastDaily && Date.parse(lastDaily.finished_at || 0) < cutoff && catchUp >= 0) {
          // Soft: only if more than 36h since last daily success
          return 'Daily export has not succeeded within the expected recent window.';
        }
      }
      void hint;
    }
    if (requested.weekly_export_enabled && !requested.daily_export_enabled) {
      const lastWeekly = jobs.find(
        (j) =>
          j.status === STATUS.SUCCESS &&
          (j.schedule_type === 'weekly' || (j.occurrence_base && String(j.occurrence_base).startsWith('weekly:')))
      );
      const cutoff = now.getTime() - 8 * 24 * 3600 * 1000;
      if (lastWeekly && Date.parse(lastWeekly.finished_at || 0) < cutoff) {
        return 'Weekly export has not succeeded within the expected recent window.';
      }
      // Weekly-only with no daily must NOT be unhealthy merely because daily is absent.
    }
    return null;
  }

  function buildHealthResult(code, reason, ctx) {
    const nextDaily = nextHint('daily', ctx.requested, ctx.now);
    const nextWeekly = nextHint('weekly', ctx.requested, ctx.now);
    const lastSuccess = ctx.jobs.find((j) => j.status === STATUS.SUCCESS && !j.dry_run);
    const lastFailed = ctx.jobs.find((j) => j.status === STATUS.FAILED || j.status === STATUS.PARTIAL);
    return {
      ok: true,
      health: {
        code: ctx.codeOverride || code,
        label: (ctx.codeOverride || code).replace(/_/g, ' '),
        reason,
      },
      consecutive_failures: ctx.consecutive || 0,
      next_eligible_retry: ctx.nextRetry || null,
      next_daily: nextDaily.next_local || null,
      next_weekly: nextWeekly.next_local || null,
      last_successful_export: sanitizeJobSummary(lastSuccess) || null,
      last_failed_or_partial_export: sanitizeJobSummary(lastFailed) || null,
      automation_status: ctx.automation,
      effective_automation: !!ctx.effectiveOn,
      destination: ctx.requested.destination_provider,
      export_format: ctx.requested.export_format,
      notifications_enabled: false,
      note: 'Health summary is reusable for future notifications; no email/SMS/Teams sending is activated in Phase 4.5.',
    };
  }

  async function retryExecution(actor, jobId, options = {}) {
    assertCapability(actor, options.recoverPartial ? CAPABILITIES.RECOVER : CAPABILITIES.RETRY);
    assertProductionActivationAllowed(env);

    const lim = retryLimiter.check(String(actor.id || actor.username || 'manager'));
    if (!lim.ok) {
      const err = new Error('Retry rate limit exceeded.');
      err.code = 'rate_limited';
      err.status = 429;
      throw err;
    }

    if (options.forceLiveSharePoint || options.bypassLiveGates) {
      const err = new Error('Force flags cannot bypass live SharePoint safety gates.');
      err.code = 'sharepoint_live_disabled';
      err.status = 403;
      throw err;
    }

    const id = String(jobId || '').trim();
    if (!/^[a-zA-Z0-9_-]{8,80}$/.test(id)) {
      const err = new Error('Invalid execution id.');
      err.code = 'invalid_execution_id';
      err.status = 400;
      throw err;
    }

    const original = await store.getJob(id);
    if (!original) {
      const err = new Error('Execution not found.');
      err.code = 'job_not_found';
      err.status = 404;
      throw err;
    }

    if (original.status === STATUS.SUCCESS && !original.dry_run) {
      const err = new Error('Successful executions cannot be retried as failures.');
      err.code = 'success_not_retriable';
      err.status = 409;
      throw err;
    }

    if (original.status !== STATUS.FAILED && original.status !== STATUS.PARTIAL) {
      const err = new Error(`Execution status ${original.status} is not eligible for recovery.`);
      err.code = 'invalid_recovery_target';
      err.status = 409;
      throw err;
    }

    if (options.recoverPartial && original.status !== STATUS.PARTIAL) {
      const err = new Error('Recover Partial requires a PARTIAL execution.');
      err.code = 'invalid_recovery_target';
      err.status = 409;
      throw err;
    }

    // Prevent concurrent duplicate recovery of the same original.
    const recoveryLockKey = `recover:${original.job_id}`;
    const owner = `recover_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
    const ownershipToken = crypto.randomUUID();
    const lock = await store.acquireLock(recoveryLockKey, owner, 10 * 60 * 1000, {
      ownershipToken,
      jobId: original.job_id,
    });
    if (!lock.ok) {
      const err = new Error('A recovery attempt is already in progress for this execution.');
      err.code = 'lock_held';
      err.status = 409;
      throw err;
    }

    try {
      // If SUCCESS already exists for same occurrence, do not create duplicate scheduled recovery.
      if (original.occurrence_base && typeof store.findSuccessfulOccurrence === 'function') {
        const prior = await store.findSuccessfulOccurrence(original.occurrence_base);
        if (prior && prior.job_id !== original.job_id) {
          const err = new Error('Occurrence already completed successfully; recovery skipped.');
          err.code = 'already_completed';
          err.status = 409;
          throw err;
        }
      }

      const jobApi = getJobApi();
      const now = options.now ? new Date(options.now) : new Date();
      const result = await jobApi.runPackageOnce({
        triggerType: 'MANUAL',
        // New manual recovery identity; link to original; do not reuse SUCCESS skip on failed occurrence.
        scheduledExecutionKey: null,
        occurrenceBase: null,
        scheduleType: null,
        forceScheduled: false,
        now,
        exportFormat: original.export_format || undefined,
        scope: original.export_scope || undefined,
        dryRun: !!options.dryRun,
        skipBackoff: options.skipBackoff !== false,
        requireLocal: options.requireLocal !== false,
        initiatedBy: actor.username || actor.id || 'manager_recovery',
        requestId: options.requestId || `recover:${original.job_id}:${crypto.randomUUID()}`,
        recoveredFromJobId: original.job_id,
        // Snapshot is always actual now — never claim older historical data.
      });

      // Mark original with pointer note (preserve original record).
      await store
        .updateJob(original.job_id, {
          next_eligible_retry_at:
            result.ok || result.status === STATUS.SUCCESS
              ? null
              : new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        })
        .catch(() => {});

      return {
        ok: !!result.ok,
        recovery: true,
        original_job_id: original.job_id,
        result: sanitizeHistoryRow(result.job) || sanitizeJobSummary(result) || result,
        status: result.status,
        message:
          result.ok
            ? 'Recovery export completed. Snapshot timestamp is the recovery execution time.'
            : result.message || 'Recovery export did not succeed.',
        snapshot_note: 'Recovered export uses actual execution snapshot time; it does not backdate data.',
      };
    } finally {
      await store.releaseLock(recoveryLockKey, owner, ownershipToken).catch(() => {});
    }
  }

  async function downloadHistoricalArtifact(actor, jobId, options = {}) {
    assertCapability(actor, CAPABILITIES.DOWNLOAD);
    const id = String(jobId || '').trim();
    if (!/^[a-zA-Z0-9_-]{8,80}$/.test(id)) {
      const err = new Error('Invalid execution id.');
      err.code = 'invalid_execution_id';
      err.status = 400;
      throw err;
    }
    const job = await store.getJob(id);
    if (!job) {
      const err = new Error('Execution not found.');
      err.code = 'job_not_found';
      err.status = 404;
      throw err;
    }
    if (!job.history_dir || !job.dated_delivered) {
      const err = new Error('Historical file is unavailable for this execution.');
      err.code = 'artifact_unavailable';
      err.status = 404;
      throw err;
    }
    if (job.status !== STATUS.SUCCESS && job.status !== STATUS.PARTIAL) {
      const err = new Error('Downloads are only available for SUCCESS or PARTIAL dated publications.');
      err.code = 'artifact_unavailable';
      err.status = 404;
      throw err;
    }

    const requestedName = String(options.filename || '').trim();
    const allowedNames = Array.isArray(job.file_names) ? job.file_names.map(String) : [];
    let filename = requestedName;
    if (!filename) {
      filename =
        allowedNames.find((n) => /combined/i.test(n)) ||
        allowedNames[0] ||
        (job.export_format === 'combined_csv'
          ? 'production-planning-combined.csv'
          : 'production-planning.csv');
    }
    if (filename.includes('..') || filename.includes('/') || filename.includes('\\') || filename.includes('\0')) {
      const err = new Error('Invalid filename.');
      err.code = 'path_traversal';
      err.status = 400;
      throw err;
    }
    if (allowedNames.length && !allowedNames.includes(filename)) {
      const err = new Error('Requested file is not part of this execution.');
      err.code = 'artifact_unavailable';
      err.status = 404;
      throw err;
    }

    const histRel = String(job.history_dir).replace(/^[/\\]+/, '');
    if (histRel.includes('..')) {
      const err = new Error('Invalid history path.');
      err.code = 'path_traversal';
      err.status = 400;
      throw err;
    }
    const absDir = path.resolve(localDirectory, histRel);
    const rootResolved = path.resolve(localDirectory);
    if (!absDir.startsWith(rootResolved + path.sep) && absDir !== rootResolved) {
      const err = new Error('Invalid history path.');
      err.code = 'path_traversal';
      err.status = 400;
      throw err;
    }
    const absFile = path.resolve(absDir, filename);
    if (!absFile.startsWith(absDir + path.sep)) {
      const err = new Error('Invalid filename.');
      err.code = 'path_traversal';
      err.status = 400;
      throw err;
    }

    let stat;
    try {
      stat = await fsp.stat(absFile);
    } catch (_e) {
      const err = new Error('Historical file is unavailable on disk.');
      err.code = 'artifact_unavailable';
      err.status = 404;
      throw err;
    }
    if (!stat.isFile()) {
      const err = new Error('Historical file is unavailable.');
      err.code = 'artifact_unavailable';
      err.status = 404;
      throw err;
    }

    const buf = await fsp.readFile(absFile);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    const expected =
      Array.isArray(job.file_hashes) &&
      job.file_hashes.find((f) => f && (f.filename === filename || f.name === filename));
    if (expected && expected.sha256 && expected.sha256 !== sha) {
      const err = new Error('Stored file hash does not match execution metadata.');
      err.code = 'checksum_mismatch';
      err.status = 409;
      throw err;
    }

    return {
      ok: true,
      filename,
      contentType: 'text/csv; charset=utf-8',
      bytes: buf.length,
      sha256: sha,
      job_id: job.job_id,
      snapshot_as_of: job.snapshot_as_of || null,
      buffer: buf,
      // Callers must stream buffer; do not regenerate current data.
    };
  }

  async function recoverStale(actor) {
    assertCapability(actor, CAPABILITIES.RECOVER);
    const recovered =
      typeof store.recoverStaleJobs === 'function' ? await store.recoverStaleJobs() : [];
    return {
      ok: true,
      recovered_count: recovered.length,
      jobs: recovered.map(sanitizeHistoryRow),
    };
  }

  return {
    CAPABILITIES,
    listHistory,
    getExecution,
    getHealth,
    retryExecution,
    downloadHistoricalArtifact,
    recoverStale,
    sanitizeHistoryRow,
    sanitizeHistoryDetail,
    triggerDisplay,
    displayStatus,
    classifyExportError,
    localDirectory,
  };
}

module.exports = {
  createPlanningExportHistoryService,
  CAPABILITIES,
  sanitizeHistoryRow: (job) => sanitizeHistoryRow(job),
  triggerDisplay,
  displayStatus,
};
