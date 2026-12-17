'use strict';

const crypto = require('crypto');
const { loadPlanningExportConfig } = require('./production-planning-export-config');
const {
  zonedParts,
  buildScheduledExecutionKey,
  shouldRunScheduledNow,
  shouldRunScheduledOccurrence,
  occurrenceBaseFromKey,
  datedFilenameForLocalDay,
  addDaysYmd,
} = require('./production-planning-export-schedule');
const { settingsToRuntimeConfig } = require('./production-planning-export-settings');
const { createFileMetadataStore, STATUS } = require('./production-planning-export-store');
const { createDestination } = require('./export-destinations');
const { createPlanningExportRuntime } = require('./production-planning-export-runtime');
const {
  generatePlanningExportPackage,
  historyPackageDir,
  PACKAGE_SCHEMA_VERSION,
} = require('./production-planning-export-package');
const {
  classifyExportError,
  sanitizeExportErrorMessage,
} = require('./production-planning-export-errors');

const EXPECTED_COLUMNS = Object.freeze([
  'Tank Number',
  'Customer',
  'Model',
  'Piece Count',
  'Production Status',
  'FAB Status',
  'FAB Started At',
  'FAB Finished At',
  'FAB Production Hours',
  'FAB Labor Hours',
  'Assembly Status',
  'Assembly Started At',
  'Assembly Finished At',
  'Assembly Duration Hours',
  'Assembly Labor Hours',
  'Testing Required',
  'Testing Status',
  'Testing Started At',
  'Testing Finished At',
  'Testing Duration Hours',
  'Testing Labor Hours',
  'QA/QC Status',
  'QA/QC Started At',
  'QA/QC Finished At',
  'Dome Install Status',
  'Dome Install Finished At',
  'Bulkhead Status',
  'Bulkhead Finished At',
  'Tank Finished At',
  'Total Labor Hours',
  'Data Review Required',
  'Data Review Flags',
  'Longest Session Hours',
  'Last Updated At',
  'QA/QC Notes',
  'QA/QC Affected Parts',
  'QA/QC Issue Count',
  'QA/QC Open Issues',
  'QA/QC Latest Note At',
  'QA/QC Correction Status',
]);

const STATUS_VALUES = new Set(['NOT_STARTED', 'STARTED', 'PAUSED', 'FINISHED', 'NOT_REQUIRED', 'UNKNOWN', '']);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (q) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          q = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      q = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function validatePlanningCsv(csvText, reportRows) {
  const text = String(csvText || '');
  if (!text.includes('\n') && !text.includes('\r')) {
    return { ok: false, error: 'empty_or_invalid_csv', message: 'CSV body is empty.' };
  }
  // Header is first physical line; fields may contain newlines later.
  const headerEnd = text.search(/\r?\n/);
  const headerLine = headerEnd >= 0 ? text.slice(0, headerEnd) : text;
  const header = parseCsvLine(headerLine).map((h) => h.replace(/^"|"$/g, '').replace(/""/g, '"'));
  if (header.length !== 40) {
    return { ok: false, error: 'column_count', message: `Expected 40 columns, got ${header.length}.` };
  }
  for (let i = 0; i < EXPECTED_COLUMNS.length; i += 1) {
    if (header[i] !== EXPECTED_COLUMNS[i]) {
      return {
        ok: false,
        error: 'column_order',
        message: `Column ${i + 1} expected "${EXPECTED_COLUMNS[i]}", got "${header[i]}".`,
      };
    }
  }

  const rows = Array.isArray(reportRows) ? reportRows : [];
  const tankNums = rows.map((r) => String(r.tank_number || ''));
  const unique = new Set(tankNums);
  if (unique.size !== tankNums.length) {
    return { ok: false, error: 'duplicate_tanks', message: 'Duplicate tank numbers detected in export rows.' };
  }

  for (const r of rows) {
    for (const key of ['production_status', 'fab_status', 'assembly_status', 'testing_status', 'qa_qc_status']) {
      const v = String(r[key] || '');
      if (!STATUS_VALUES.has(v)) {
        return { ok: false, error: 'invalid_status', message: `Unsupported status ${key}=${v}` };
      }
    }
    for (const key of [
      'fab_production_hours',
      'fab_labor_hours',
      'assembly_duration_hours',
      'assembly_labor_hours',
      'testing_duration_hours',
      'total_labor_hours',
    ]) {
      const v = r[key];
      if (v === '' || v == null) continue;
      if (!/^\d+(\.\d{1,2})?$/.test(String(v))) {
        return { ok: false, error: 'invalid_hours', message: `Invalid hour field ${key}=${v}` };
      }
    }
  }

  return {
    ok: true,
    column_count: 40,
    row_count: rows.length,
    unique_tanks: unique.size,
    zero_row: rows.length === 0,
  };
}

function resolveDateWindow(cfg, options = {}) {
  const tz = cfg.timezone || 'America/Chicago';
  const now = options.now ? new Date(options.now) : new Date();
  const parts = zonedParts(now, tz);
  if (options.startDate && options.endDate) {
    return { startDate: options.startDate, endDate: options.endDate, localYmd: parts.ymd };
  }
  if (cfg.scope === 'active_snapshot') {
    // Bounds still required by export service; use a 1-day local window for Chicago bounds.
    return { startDate: parts.ymd, endDate: parts.ymd, localYmd: parts.ymd };
  }
  if (cfg.scope === 'hybrid_snapshot' || cfg.scope === 'recently_completed') {
    const endDate = parts.ymd;
    const startDate = addDaysYmd(endDate, -Math.max(0, Number(cfg.recentCompletedDays) || 0));
    return { startDate, endDate, localYmd: parts.ymd };
  }
  // date_range default: current local month-to-date unless overridden
  const startDate = `${parts.year}-${String(parts.month).padStart(2, '0')}-01`;
  return { startDate, endDate: parts.ymd, localYmd: parts.ymd };
}

function isRetryableError(err) {
  if (!err) return false;
  if (err.retryable === false) return false;
  if (err.retryable === true) return true;
  const code = String(err.code || '');
  if ([
    'invalid_config',
    'invalid_destination',
    'non_local_database',
    'sharepoint_not_implemented',
    'checksum_mismatch',
    'column_count',
    'column_order',
    'duplicate_tanks',
    'invalid_status',
    'invalid_hours',
    'automatic_export_disabled',
    'package_file_count',
    'cross_export_inconsistency',
    'csv_validation_failed',
    'missing_runtime',
    'sharepoint_live_disabled',
    'sharepoint_upload_disabled',
    'sharepoint_validate_disabled',
    'sharepoint_forbidden',
    'incomplete_sharepoint_config',
    'sharepoint_destination_mismatch',
  ].includes(code)) {
    return false;
  }
  // Node/pg transient-ish
  if (['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', '57P01', '40001'].includes(code)) return true;
  return true;
}

function sanitizeErrorMessage(err) {
  return sanitizeExportErrorMessage(err);
}

function errorFieldsFrom(err) {
  const classified = classifyExportError(err || { code: 'unknown_failure', message: 'unknown_error' });
  return {
    error_message: classified.message,
    error_code: classified.error_code,
    error_category: classified.error_category,
    error_disposition: classified.disposition,
  };
}

function packageJobMeta(pkg, histDir, snapshotAt, extra = {}) {
  const files = (pkg && pkg.files) || [];
  const manifest = (pkg && pkg.manifest) || {};
  return {
    snapshot_as_of: snapshotAt || null,
    history_dir: histDir || null,
    eligible_tank_count: manifest.eligible_tank_count != null ? manifest.eligible_tank_count : null,
    row_count: manifest.eligible_tank_count != null ? manifest.eligible_tank_count : null,
    piece_count: manifest.piece_row_count != null ? manifest.piece_row_count : null,
    pause_event_count: manifest.pause_row_count != null ? manifest.pause_row_count : null,
    rework_event_count: manifest.rework_row_count != null ? manifest.rework_row_count : null,
    package_file_count: files.length,
    file_names: files.map((f) => f.filename),
    file_sizes: files.map((f) => f.bytes),
    file_hashes: files.map((f) => ({ filename: f.filename, sha256: f.sha256, bytes: f.bytes })),
    file_size_bytes: files.reduce((s, f) => s + (Number(f.bytes) || 0), 0),
    sha256: files[0] && files[0].sha256 ? files[0].sha256 : null,
    ...extra,
  };
}

function createProductionPlanningExportJob(deps = {}) {
  let cfg = loadPlanningExportConfig(deps.config || {});
  const store = deps.store || createFileMetadataStore({ directory: cfg.metadataDir });
  function resolveDestination(activeCfg) {
    if (deps.destination) return deps.destination;
    if (String(activeCfg.destination || 'local').toLowerCase() === 'sharepoint') {
      return createDestination('sharepoint', {
        directory: activeCfg.localDirectory,
        config: {
          sharepointLiveEnabled: !!activeCfg.sharepointLiveEnabled,
          sharepointAuthLiveEnabled: !!activeCfg.sharepointAuthLiveEnabled,
          sharepointValidateLiveEnabled: !!activeCfg.sharepointValidateLiveEnabled,
          sharepointUploadLiveEnabled: !!activeCfg.sharepointUploadLiveEnabled,
        },
        // forceScheduled / manual never implies live SharePoint
        forceMock: !activeCfg.sharepointLiveEnabled,
        skipBackoff: !!deps.skipBackoff,
        mockEnv: deps.mockEnv || null,
        fetchImpl: deps.fetchImpl || null,
      });
    }
    return createDestination('local', { directory: activeCfg.localDirectory });
  }
  let destination = resolveDestination(cfg);

  async function applyPersistedSettings() {
    if (!store || typeof store.getSettings !== 'function') return cfg;
    try {
      const settings = await store.getSettings();
      if (settings) {
        const overrides = { ...(deps.config || {}) };
        for (const key of Object.keys(overrides)) {
          if (overrides[key] === undefined) delete overrides[key];
        }
        cfg = settingsToRuntimeConfig(settings, {
          ...overrides,
          metadataDir: cfg.metadataDir,
          localDirectory: cfg.localDirectory,
        });
      }
    } catch (_err) {
      // Settings table/file may be absent; keep process defaults.
    }
    return cfg;
  }

  async function runOnce(options = {}) {
    await applyPersistedSettings();
    if (!deps.destination) destination = resolveDestination(cfg);
    // forceScheduled never enables SharePoint live gates
    if (options.forceScheduled && cfg.destination === 'sharepoint' && !cfg.sharepointLiveEnabled) {
      destination = resolveDestination({ ...cfg, sharepointLiveEnabled: false });
    }
    const triggerType = String(options.triggerType || 'MANUAL').toUpperCase() === 'SCHEDULED' ? 'SCHEDULED' : 'MANUAL';
    const dryRun = !!options.dryRun;
    const now = options.now ? new Date(options.now) : new Date();
    const snapshotAt = now.toISOString();

    if (triggerType === 'SCHEDULED' && !cfg.automaticExportEnabled && !options.forceScheduled) {
      return {
        ok: false,
        status: STATUS.SKIPPED,
        error: 'automatic_export_disabled',
        message: 'Automatic export is disabled by configuration.',
      };
    }

    let scheduledKey = options.scheduledExecutionKey || null;
    if (triggerType === 'SCHEDULED') {
      const due = shouldRunScheduledOccurrence({ ...cfg, automaticExportEnabled: true }, now);
      scheduledKey = options.scheduledExecutionKey || due.key || buildScheduledExecutionKey(cfg, now);
      if (!options.ignoreScheduleWindow && !due.ok && !options.forceScheduled) {
        return {
          ok: false,
          status: STATUS.SKIPPED,
          scheduled_execution_key: scheduledKey,
          error: due.reason,
          message: `Scheduled export not due (${due.reason}).`,
        };
      }
      const prior = await store.findSuccessfulScheduled(scheduledKey);
      if (prior && !options.allowDuplicateScheduled) {
        return {
          ok: true,
          status: STATUS.SKIPPED,
          scheduled_execution_key: scheduledKey,
          skipped_duplicate_of: prior.job_id,
          message: 'Scheduled occurrence already completed successfully.',
        };
      }
    }

    const window = resolveDateWindow(cfg, options);
    const scope = String(options.scope || cfg.scope || 'date_range').toLowerCase();
    const lockKey = scheduledKey || `manual:${options.requestId || crypto.randomUUID()}`;
    const owner = `owner_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
    const ownershipToken = crypto.randomUUID();

    const job = await store.createJob({
      trigger_type: triggerType,
      scheduled_execution_key: scheduledKey,
      request_id: options.requestId || crypto.randomUUID(),
      scheduled_for: scheduledKey,
      export_scope: scope,
      start_date: window.startDate,
      end_date: window.endDate,
      destination_provider: cfg.destination,
      max_attempts: cfg.maxAttempts,
      initiated_by: options.initiatedBy || null,
      dry_run: dryRun,
    });

    if (typeof store.recoverStaleJobs === 'function') {
      await store.recoverStaleJobs(cfg.lockTtlMs).catch(() => {});
    }

    const lock = await store.acquireLock(lockKey, owner, cfg.lockTtlMs, {
      ownershipToken,
      jobId: job.job_id,
    });
    if (!lock.ok) {
      await store.updateJob(job.job_id, {
        status: STATUS.SKIPPED,
        finished_at: new Date().toISOString(),
        error_message: 'Could not acquire execution lock (duplicate or concurrent run).',
      });
      return {
        ok: false,
        status: STATUS.SKIPPED,
        job_id: job.job_id,
        scheduled_execution_key: scheduledKey,
        error: 'lock_held',
        message: 'Could not acquire execution lock.',
        existing_lock: lock.existing || null,
      };
    }

    let runtime = null;
    let attempt = 0;
    let lastErr = null;
    const startedMs = Date.now();

    try {
      await store.updateJob(job.job_id, {
        status: STATUS.RUNNING,
        started_at: new Date().toISOString(),
      });

      while (attempt < cfg.maxAttempts) {
        attempt += 1;
        if (typeof store.recordAttempt === 'function') {
          await store.recordAttempt(job.job_id, attempt);
        } else {
          await store.updateJob(job.job_id, {
            attempt_count: attempt,
            status: attempt > 1 ? STATUS.RETRY_PENDING : STATUS.RUNNING,
          });
        }
        if (typeof store.renewLock === 'function' && lock.lock) {
          await store.renewLock(lockKey, owner, ownershipToken, cfg.lockTtlMs).catch(() => {});
        }

        try {
          if (!runtime) {
            runtime = deps.runtime || createPlanningExportRuntime({ requireLocal: options.requireLocal !== false });
          }

          const result = await runtime.planningExport.buildReport({
            startDate: window.startDate,
            endDate: window.endDate,
            scope,
          });
          if (!result.ok) {
            const err = new Error((result.body && result.body.message) || 'Export generation failed');
            err.code = (result.body && result.body.error) || 'export_failed';
            err.retryable = false;
            throw err;
          }

          const csvText = runtime.planningExport.buildCsv(result.body);
          const validation = validatePlanningCsv(csvText, (result.body && result.body.rows) || []);
          if (!validation.ok) {
            const err = new Error(validation.message || 'CSV validation failed');
            err.code = validation.error || 'csv_validation_failed';
            err.retryable = false;
            throw err;
          }

          const digest = sha256(csvText);
          const filename = datedFilenameForLocalDay(
            window.localYmd,
            cfg.datedFilenamePattern || 'history/production-planning-YYYY-MM-DD.csv'
          );

          const meta = {
            snapshot_at: snapshotAt,
            scope,
            start_date: window.startDate,
            end_date: window.endDate,
            timezone: cfg.timezone,
            row_count: validation.row_count,
            file_size_bytes: Buffer.byteLength(csvText, 'utf8'),
            sha256: digest,
            output_filename: filename,
            zero_row: validation.zero_row,
            validation,
          };

          if (dryRun) {
            const finished = await store.updateJob(job.job_id, {
              status: STATUS.SUCCESS,
              finished_at: new Date().toISOString(),
              duration_ms: Date.now() - startedMs,
              attempt_count: attempt,
              output_filename: filename,
              row_count: validation.row_count,
              file_size_bytes: meta.file_size_bytes,
              sha256: digest,
              error_message: null,
            });
            return {
              ok: true,
              dry_run: true,
              status: STATUS.SUCCESS,
              job: finished,
              meta,
              destination: { provider: cfg.destination, directory: cfg.localDirectory },
              message: 'Dry-run succeeded; no file delivered.',
            };
          }

          // Zero-row policy: still deliver dated file with header; never replace a previous latest.
          const writeDated = cfg.writeDated !== false;
          const writeLatest = !!cfg.writeLatest && !validation.zero_row;
          let delivery;
          try {
            delivery = await destination.deliver({
              csvText,
              filename,
              checksumSha256: digest,
              writeDated,
              writeLatest,
              latestFilename: cfg.latestFilename,
              failLatest: !!options.failLatest,
              cfg: { directory: cfg.localDirectory },
            });
          } catch (deliverErr) {
            if (deliverErr && deliverErr.code === 'partial_delivery') {
              const partial = deliverErr.delivery || {};
              await store.updateJob(job.job_id, {
                status: STATUS.PARTIAL,
                delivery_status: 'PARTIAL',
                dated_delivered: !!partial.dated_delivered,
                latest_delivered: !!partial.latest_delivered,
                output_filename: partial.filename || filename,
                output_path: partial.path || null,
                latest_path: partial.latest_path || null,
                sha256: digest,
                error_message: sanitizeErrorMessage(deliverErr),
              });
            }
            throw deliverErr;
          }

          if (!delivery || !delivery.ok) {
            const err = new Error('Delivery did not complete all required steps.');
            err.code = 'partial_delivery';
            err.retryable = true;
            throw err;
          }
          if (writeDated && writeLatest && delivery.sha256 && delivery.latest_sha256 && delivery.sha256 !== delivery.latest_sha256) {
            const err = new Error('Dated and latest checksums do not match.');
            err.code = 'checksum_mismatch';
            err.retryable = true;
            throw err;
          }

          const successPatch = {
            status: STATUS.SUCCESS,
            delivery_status: 'COMPLETE',
            dated_delivered: !!delivery.dated_delivered || !writeDated,
            latest_delivered: !!delivery.latest_delivered,
            finished_at: new Date().toISOString(),
            duration_ms: Date.now() - startedMs,
            attempt_count: attempt,
            output_filename: delivery.filename || filename,
            output_path: delivery.path || null,
            latest_filename: delivery.latest_filename || (writeLatest ? cfg.latestFilename : null),
            latest_path: delivery.latest_path || null,
            row_count: validation.row_count,
            file_size_bytes: delivery.bytes != null ? delivery.bytes : meta.file_size_bytes,
            sha256: delivery.sha256 || digest,
            latest_sha256: delivery.latest_sha256 || (writeLatest ? digest : null),
            error_message: null,
          };
          const finished =
            typeof store.recordSuccess === 'function'
              ? await store.recordSuccess(job.job_id, successPatch)
              : await store.updateJob(job.job_id, successPatch);

          return {
            ok: true,
            status: STATUS.SUCCESS,
            job: finished,
            meta,
            delivery,
          };
        } catch (err) {
          lastErr = err;
          const retryable = isRetryableError(err);
          if (!retryable || attempt >= cfg.maxAttempts) {
            break;
          }
          const backoff = Math.min(30000, (Number(cfg.initialBackoffMs) || 1000) * 2 ** (attempt - 1));
          await store.updateJob(job.job_id, {
            status: STATUS.RETRY_PENDING,
            error_message: sanitizeErrorMessage(err),
          });
          if (!options.skipBackoff) await sleep(backoff);
        }
      }

      const failStatus = lastErr && lastErr.code === 'partial_delivery' ? STATUS.PARTIAL : STATUS.FAILED;
      const failPatch = {
        status: failStatus,
        delivery_status: failStatus === STATUS.PARTIAL ? 'PARTIAL' : 'FAILED',
        finished_at: new Date().toISOString(),
        duration_ms: Date.now() - startedMs,
        attempt_count: attempt,
        error_message: sanitizeErrorMessage(lastErr),
      };
      const failed =
        typeof store.recordFailure === 'function'
          ? await store.recordFailure(job.job_id, failPatch)
          : await store.updateJob(job.job_id, failPatch);
      return {
        ok: false,
        status: failStatus,
        job: failed,
        error: (lastErr && lastErr.code) || 'export_job_failed',
        message: sanitizeErrorMessage(lastErr),
        delivery: lastErr && lastErr.delivery ? lastErr.delivery : undefined,
      };
    } finally {
      await store.releaseLock(lockKey, owner, ownershipToken).catch(() => {});
      if (runtime && runtime.close && !deps.runtime) {
        await runtime.close().catch(() => {});
      }
    }
  }

  /**
   * Phase 4.1 — five-file package run. Preserves single-file runOnce for compatibility.
   */
  async function runPackageOnce(options = {}) {
    await applyPersistedSettings();
    if (!deps.destination) destination = resolveDestination(cfg);
    // forceScheduled / force flags must not bypass SharePoint live safety gates
    if (
      (options.forceScheduled || options.forceLiveSharePoint) &&
      cfg.destination === 'sharepoint' &&
      !cfg.sharepointLiveEnabled
    ) {
      destination = resolveDestination({ ...cfg, sharepointLiveEnabled: false });
    }
    if (options.forceLiveSharePoint && cfg.destination === 'sharepoint' && !cfg.sharepointLiveEnabled) {
      return {
        ok: false,
        status: STATUS.FAILED,
        error: 'sharepoint_live_disabled',
        message: 'forceLiveSharePoint cannot bypass SharePoint live safety gates.',
      };
    }
    const triggerType = String(options.triggerType || 'MANUAL').toUpperCase() === 'SCHEDULED' ? 'SCHEDULED' : 'MANUAL';
    const dryRun = !!options.dryRun;
    const now = options.now ? new Date(options.now) : new Date();
    const snapshotAt = now.toISOString();

    if (triggerType === 'SCHEDULED' && !cfg.automaticExportEnabled && !options.forceScheduled) {
      return {
        ok: false,
        status: STATUS.SKIPPED,
        error: 'automatic_export_disabled',
        message: 'Automatic export is disabled by configuration.',
      };
    }

    let scheduledKey = options.scheduledExecutionKey || null;
    if (triggerType === 'SCHEDULED') {
      const due = shouldRunScheduledOccurrence({ ...cfg, automaticExportEnabled: true }, now);
      scheduledKey = options.scheduledExecutionKey || due.key || buildScheduledExecutionKey(cfg, now);
      if (!options.ignoreScheduleWindow && !due.ok && !options.forceScheduled) {
        return {
          ok: false,
          status: STATUS.SKIPPED,
          scheduled_execution_key: scheduledKey,
          error: due.reason,
          message: `Scheduled export not due (${due.reason}).`,
        };
      }
      const occurrenceBase =
        options.occurrenceBase || occurrenceBaseFromKey(scheduledKey) || scheduledKey;
      let prior = null;
      if (typeof store.findSuccessfulOccurrence === 'function') {
        prior = await store.findSuccessfulOccurrence(occurrenceBase);
      }
      if (!prior) prior = await store.findSuccessfulScheduled(scheduledKey);
      if (prior && !options.allowDuplicateScheduled) {
        return {
          ok: true,
          status: STATUS.SKIPPED,
          scheduled_execution_key: scheduledKey,
          occurrence_base: occurrenceBase,
          skipped_duplicate_of: prior.job_id,
          message: 'Scheduled occurrence already completed successfully.',
        };
      }
    }

    const window = resolveDateWindow(cfg, options);
    const scope = String(options.scope || cfg.scope || 'hybrid_snapshot').toLowerCase();
    const exportFormat = options.exportFormat || cfg.exportFormat || 'detailed_csv_package';
    const lockKey = `package:${exportFormat}:${scheduledKey || `manual:${options.requestId || crypto.randomUUID()}`}`;
    const owner = `owner_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
    const ownershipToken = crypto.randomUUID();

    const occurrenceBase =
      options.occurrenceBase || occurrenceBaseFromKey(scheduledKey) || null;
    const scheduleType =
      options.scheduleType ||
      (occurrenceBase && String(occurrenceBase).startsWith('weekly:')
        ? 'weekly'
        : occurrenceBase && String(occurrenceBase).startsWith('daily:')
          ? 'daily'
          : null);
    const job = await store.createJob({
      trigger_type: triggerType,
      scheduled_execution_key: scheduledKey,
      occurrence_base: occurrenceBase,
      schedule_type: scheduleType,
      scheduled_local: options.scheduledLocal || null,
      request_id: options.requestId || crypto.randomUUID(),
      scheduled_for: scheduledKey,
      export_scope: scope,
      export_format: exportFormat,
      start_date: window.startDate,
      end_date: window.endDate,
      destination_provider: cfg.destination,
      destination_identity:
        options.destinationIdentity ||
        (cfg.destination === 'sharepoint'
          ? String(cfg.sharepointFolderPath || cfg.folderPath || 'Daily Production Scans')
          : String(cfg.localDirectory || 'local')),
      snapshot_as_of: snapshotAt,
      max_attempts: cfg.maxAttempts,
      initiated_by: options.initiatedBy || null,
      dry_run: dryRun,
      recovered_from_job_id: options.recoveredFromJobId || null,
      missed_recovery: !!options.missedRecovery,
    });

    if (typeof store.recoverStaleJobs === 'function') {
      await store.recoverStaleJobs(cfg.lockTtlMs).catch(() => {});
    }

    const lock = await store.acquireLock(lockKey, owner, cfg.lockTtlMs, {
      ownershipToken,
      jobId: job.job_id,
    });
    if (!lock.ok) {
      const lockErr = Object.assign(new Error('Could not acquire execution lock (duplicate or concurrent package run).'), {
        code: 'lock_held',
        retryable: true,
      });
      await store.updateJob(job.job_id, {
        status: STATUS.SKIPPED,
        finished_at: new Date().toISOString(),
        ...errorFieldsFrom(lockErr),
      });
      return {
        ok: false,
        status: STATUS.SKIPPED,
        job_id: job.job_id,
        scheduled_execution_key: scheduledKey,
        error: 'lock_held',
        message: 'Could not acquire execution lock.',
        existing_lock: lock.existing || null,
      };
    }

    let runtime = null;
    let attempt = 0;
    let lastErr = null;
    let lastPkg = null;
    const startedMs = Date.now();

    try {
      await store.updateJob(job.job_id, {
        status: STATUS.RUNNING,
        started_at: new Date().toISOString(),
        snapshot_as_of: snapshotAt,
        export_format: exportFormat,
        schedule_type: scheduleType,
        occurrence_base: occurrenceBase,
      });

      while (attempt < cfg.maxAttempts) {
        attempt += 1;
        if (typeof store.recordAttempt === 'function') {
          await store.recordAttempt(job.job_id, attempt);
        } else {
          await store.updateJob(job.job_id, {
            attempt_count: attempt,
            status: attempt > 1 ? STATUS.RETRY_PENDING : STATUS.RUNNING,
          });
        }
        if (typeof store.renewLock === 'function' && lock.lock) {
          await store.renewLock(lockKey, owner, ownershipToken, cfg.lockTtlMs).catch(() => {});
        }

        try {
          if (!runtime) {
            runtime = deps.runtime || createPlanningExportRuntime({ requireLocal: options.requireLocal !== false });
          }

          let pkg;
          let snapshotVerified = false;
          let snapshotMode = 'none';
          if (typeof runtime.withConsistentReadSnapshot === 'function' && options.skipSnapshot !== true) {
            const snap = await runtime.withConsistentReadSnapshot(async (rt) =>
              generatePlanningExportPackage(rt, {
                startDate: window.startDate,
                endDate: window.endDate,
                scope,
                timezone: cfg.timezone,
                recentCompletedDays: cfg.recentCompletedDays,
                asOf: snapshotAt,
                jobKey: scheduledKey || job.job_id,
                frequency: cfg.frequency,
                snapshotMode: 'repeatable_read_read_only',
                snapshotVerified: true,
                exportRunId: options.exportRunId,
                exportFormat,
              })
            );
            pkg = snap.result;
            lastPkg = pkg;
            snapshotVerified = !!snap.snapshotVerified;
            snapshotMode = snap.snapshotMode || 'repeatable_read_read_only';
            if (pkg && pkg.manifest) {
              pkg.manifest.snapshot_verified = snapshotVerified;
              pkg.manifest.snapshot_mode = snapshotMode;
            }
          } else {
            pkg = await generatePlanningExportPackage(runtime, {
              startDate: window.startDate,
              endDate: window.endDate,
              scope,
              timezone: cfg.timezone,
              recentCompletedDays: cfg.recentCompletedDays,
              asOf: snapshotAt,
              jobKey: scheduledKey || job.job_id,
              frequency: cfg.frequency,
              snapshotMode: 'best_effort_sequential',
              snapshotVerified: false,
              exportRunId: options.exportRunId,
              exportFormat,
            });
            lastPkg = pkg;
          }

          if (!pkg || !pkg.ok) {
            const err = new Error('Package generation failed');
            err.code = 'export_failed';
            err.retryable = false;
            throw err;
          }
          lastPkg = pkg;

          const resolvedFormat = pkg.export_format || exportFormat;
          let histDir = historyPackageDir(window.localYmd, cfg.frequency);
          // Keep detailed packages on the legacy history path; isolate combined packages.
          if (resolvedFormat === 'combined_csv') histDir = `${histDir}/combined`;
          const writeDated = cfg.writeDated !== false && cfg.writeHistory !== false;
          // Preserve existing protection: do not overwrite latest tank/package on empty tank population.
          const replaceLatest = !!cfg.writeLatest && !pkg.empty_tank_population;

          const meta = {
            snapshot_at: snapshotAt,
            snapshot_verified: snapshotVerified,
            snapshot_mode: snapshotMode,
            scope,
            start_date: window.startDate,
            end_date: window.endDate,
            timezone: cfg.timezone,
            package_schema_version: PACKAGE_SCHEMA_VERSION,
            export_run_id: pkg.export_run_id,
            eligible_tank_count: pkg.manifest.eligible_tank_count,
            empty_tank_population: pkg.empty_tank_population,
            history_dir: histDir,
            files: pkg.files.map((f) => ({
              key: f.key,
              filename: f.filename,
              row_count: f.row_count,
              column_count: f.column_count,
              bytes: f.bytes,
              sha256: f.sha256,
            })),
            generation_duration_ms: pkg.generation_duration_ms,
          };

          if (dryRun) {
            const finished = await store.updateJob(job.job_id, {
              status: STATUS.SUCCESS,
              delivery_status: 'DRY_RUN',
              finished_at: new Date().toISOString(),
              duration_ms: Date.now() - startedMs,
              attempt_count: attempt,
              output_filename: `${histDir}/manifest.json`,
              publication_verified: false,
              error_message: null,
              error_code: null,
              error_category: null,
              error_disposition: null,
              ...packageJobMeta(pkg, histDir, snapshotAt),
            });
            return {
              ok: true,
              dry_run: true,
              status: STATUS.SUCCESS,
              job: finished,
              meta,
              package: pkg,
              destination: { provider: cfg.destination, directory: cfg.localDirectory },
              message: 'Dry-run package succeeded; no files delivered.',
            };
          }

          if (!destination.deliverPackage) {
            const err = new Error('Destination does not support deliverPackage.');
            err.code = 'invalid_destination';
            err.retryable = false;
            throw err;
          }

          let delivery;
          try {
            delivery = await destination.deliverPackage({
              files: pkg.files.map((f) => ({
                key: f.key,
                filename: f.filename,
                latestFilename:
                  (cfg.packageLatestFilenames && cfg.packageLatestFilenames[f.key]) || f.latestFilename,
                csvText: f.csvText,
                sha256: f.sha256,
                row_count: f.row_count,
                column_count: f.column_count,
              })),
              manifest: pkg.manifest,
              historyDir: histDir,
              writeDated,
              writeLatest: !!cfg.writeLatest,
              replaceLatest,
              failAfterFile: options.failAfterFile,
              failBeforeLatest: !!options.failBeforeLatest,
              simulateInterrupt: !!options.simulateInterrupt,
              expectedFileCount: pkg.expected_file_count || pkg.files.length,
              cfg: { directory: cfg.localDirectory },
            });
          } catch (deliverErr) {
            if (deliverErr && (deliverErr.code === 'partial_delivery' || deliverErr.code === 'partial_package_publication')) {
              const partial = deliverErr.delivery || {};
              await store.updateJob(job.job_id, {
                status: STATUS.PARTIAL,
                delivery_status: 'PARTIAL',
                dated_delivered: !!partial.dated_delivered,
                latest_delivered: !!partial.latest_delivered,
                output_filename: partial.history_dir || histDir,
                output_path: partial.history_dir || null,
                publication_verified: false,
                ...packageJobMeta(pkg, partial.history_dir || histDir, snapshotAt),
                ...errorFieldsFrom(deliverErr),
                next_eligible_retry_at: new Date(Date.now() + 60 * 1000).toISOString(),
              });
            }
            throw deliverErr;
          }

          if (!delivery || !delivery.ok) {
            const err = new Error('Package delivery did not complete all required steps.');
            err.code = 'partial_delivery';
            err.retryable = true;
            throw err;
          }

          const successPatch = {
            status: STATUS.SUCCESS,
            delivery_status: 'COMPLETE',
            dated_delivered: !!delivery.dated_delivered || !writeDated,
            latest_delivered: !!delivery.latest_delivered || !replaceLatest,
            finished_at: new Date().toISOString(),
            duration_ms: Date.now() - startedMs,
            attempt_count: attempt,
            output_filename: delivery.history_dir ? `${delivery.history_dir}/manifest.json` : histDir,
            output_path: delivery.history_dir || null,
            latest_filename: replaceLatest ? 'production-planning-package-latest.marker.json' : null,
            latest_path: delivery.package_latest_marker || null,
            publication_verified: true,
            error_message: null,
            error_code: null,
            error_category: null,
            error_disposition: null,
            next_eligible_retry_at: null,
            ...packageJobMeta(pkg, delivery.history_dir || histDir, snapshotAt),
          };
          const finished =
            typeof store.recordSuccess === 'function'
              ? await store.recordSuccess(job.job_id, successPatch)
              : await store.updateJob(job.job_id, successPatch);

          return {
            ok: true,
            status: STATUS.SUCCESS,
            job: finished,
            meta,
            package: pkg,
            delivery,
          };
        } catch (err) {
          lastErr = err;
          const retryable = isRetryableError(err);
          if (!retryable || attempt >= cfg.maxAttempts) break;
          const backoff = Math.min(30000, (Number(cfg.initialBackoffMs) || 1000) * 2 ** (attempt - 1));
          await store.updateJob(job.job_id, {
            status: STATUS.RETRY_PENDING,
            ...errorFieldsFrom(err),
            next_eligible_retry_at: new Date(Date.now() + backoff).toISOString(),
          });
          if (!options.skipBackoff) await sleep(backoff);
        }
      }

      const failStatus = lastErr && (lastErr.code === 'partial_delivery' || lastErr.code === 'partial_package_publication')
        ? STATUS.PARTIAL
        : STATUS.FAILED;
      const classified = classifyExportError(lastErr || { code: 'export_package_failed' });
      const failPatch = {
        status: failStatus,
        delivery_status: failStatus === STATUS.PARTIAL ? 'PARTIAL' : 'FAILED',
        finished_at: new Date().toISOString(),
        duration_ms: Date.now() - startedMs,
        attempt_count: attempt,
        publication_verified: false,
        ...errorFieldsFrom(lastErr),
        next_eligible_retry_at:
          classified.retryable ? new Date(Date.now() + 5 * 60 * 1000).toISOString() : null,
        ...(lastPkg ? packageJobMeta(lastPkg, null, snapshotAt) : {}),
      };
      const failed =
        typeof store.recordFailure === 'function'
          ? await store.recordFailure(job.job_id, failPatch)
          : await store.updateJob(job.job_id, failPatch);
      return {
        ok: false,
        status: failStatus,
        job: failed,
        error: (lastErr && lastErr.code) || 'export_package_failed',
        message: sanitizeErrorMessage(lastErr),
        delivery: lastErr && lastErr.delivery ? lastErr.delivery : undefined,
        package: lastPkg || undefined,
      };
    } finally {
      await store.releaseLock(lockKey, owner, ownershipToken).catch(() => {});
      if (runtime && runtime.close && !deps.runtime) {
        await runtime.close().catch(() => {});
      }
    }
  }

  return {
    STATUS,
    EXPECTED_COLUMNS,
    get cfg() {
      return cfg;
    },
    applyPersistedSettings,
    store,
    destination,
    validatePlanningCsv,
    resolveDateWindow,
    buildScheduledExecutionKey: (now) => buildScheduledExecutionKey(cfg, now),
    shouldRunScheduledNow: (now) => shouldRunScheduledNow(cfg, now),
    runOnce,
    runPackageOnce,
  };
}

module.exports = {
  EXPECTED_COLUMNS,
  STATUS,
  validatePlanningCsv,
  createProductionPlanningExportJob,
  sanitizeErrorMessage,
};
