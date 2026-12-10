'use strict';

const crypto = require('crypto');
const { loadPlanningExportConfig } = require('./production-planning-export-config');
const {
  zonedParts,
  buildScheduledExecutionKey,
  shouldRunScheduledNow,
  shouldRunScheduledOccurrence,
  datedFilenameForLocalDay,
  addDaysYmd,
} = require('./production-planning-export-schedule');
const { settingsToRuntimeConfig } = require('./production-planning-export-settings');
const { createFileMetadataStore, STATUS } = require('./production-planning-export-store');
const { createDestination } = require('./export-destinations');
const { createPlanningExportRuntime } = require('./production-planning-export-runtime');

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
  if (['invalid_config', 'invalid_destination', 'non_local_database', 'sharepoint_not_implemented', 'checksum_mismatch', 'column_count', 'column_order', 'duplicate_tanks', 'invalid_status', 'invalid_hours', 'automatic_export_disabled'].includes(code)) {
    return false;
  }
  // Node/pg transient-ish
  if (['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', '57P01', '40001'].includes(code)) return true;
  return true;
}

function sanitizeErrorMessage(err) {
  const msg = String((err && err.message) || err || 'unknown_error');
  return msg
    .replace(/postgresql:\/\/[^@\s]+@/gi, 'postgresql://***@')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/g, 'Bearer ***')
    .replace(/(password|secret|token|api[_-]?key)\s*[:=]\s*\S+/gi, '$1=***')
    .slice(0, 500);
}

function createProductionPlanningExportJob(deps = {}) {
  let cfg = loadPlanningExportConfig(deps.config || {});
  const store = deps.store || createFileMetadataStore({ directory: cfg.metadataDir });
  const destination = deps.destination || createDestination(cfg.destination, { directory: cfg.localDirectory });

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
  };
}

module.exports = {
  EXPECTED_COLUMNS,
  STATUS,
  validatePlanningCsv,
  createProductionPlanningExportJob,
  sanitizeErrorMessage,
};
