'use strict';

/**
 * Filesystem metadata adapter for local development.
 * Compatible with the PostgreSQL adapter contract.
 * Does NOT modify the application database schema.
 */

const fsp = require('fs').promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { SETTINGS_DEFAULTS, validatePlanningExportSettings } = require('./production-planning-export-settings');
const { isApplicationDirectory } = require('./production-planning-export-config');

const STATUS = Object.freeze({
  PENDING: 'PENDING',
  RUNNING: 'RUNNING',
  SUCCESS: 'SUCCESS',
  FAILED: 'FAILED',
  RETRY_PENDING: 'RETRY_PENDING',
  SKIPPED: 'SKIPPED',
  PARTIAL: 'PARTIAL',
});

function createFileMetadataStore(options = {}) {
  const rootDir = path.resolve(
    options.directory || path.join(os.tmpdir(), 'planning-export-jobs')
  );
  if (process.env.VERCEL && isApplicationDirectory(rootDir) && !rootDir.startsWith(path.resolve(os.tmpdir()))) {
    const err = new Error('Export metadata cannot be stored in the application directory.');
    err.code = 'readonly_filesystem';
    err.retryable = false;
    throw err;
  }
  const jobsDir = path.join(rootDir, 'jobs');
  const locksDir = path.join(rootDir, 'locks');
  const settingsFile = path.join(rootDir, 'settings.json');

  async function ensureDirs() {
    await fsp.mkdir(jobsDir, { recursive: true });
    await fsp.mkdir(locksDir, { recursive: true });
  }

  function jobPath(jobId) {
    return path.join(jobsDir, `${jobId}.json`);
  }

  function lockPath(key) {
    const safe = String(key || '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .slice(0, 180);
    return path.join(locksDir, `${safe}.lock.json`);
  }

  async function readJson(file, fallback = null) {
    try {
      const raw = await fsp.readFile(file, 'utf8');
      return JSON.parse(raw);
    } catch (_err) {
      return fallback;
    }
  }

  async function writeJsonAtomic(file, obj) {
    const tmp = `${file}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    await fsp.writeFile(tmp, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
    await fsp.rename(tmp, file);
  }

  /** Serialize settings writes so concurrent updateSettings calls cannot race atomic renames. */
  let settingsWriteChain = Promise.resolve();
  function enqueueSettingsWrite(fn) {
    const run = settingsWriteChain.then(fn, fn);
    settingsWriteChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  function newJobId() {
    return `ppe_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  }

  async function createJob(partial = {}) {
    await ensureDirs();
    const job = {
      job_id: partial.job_id || newJobId(),
      trigger_type: partial.trigger_type || 'MANUAL',
      scheduled_execution_key: partial.scheduled_execution_key || null,
      occurrence_base: partial.occurrence_base || null,
      schedule_type: partial.schedule_type || null,
      scheduled_local: partial.scheduled_local || null,
      request_id: partial.request_id || crypto.randomUUID(),
      scheduled_for: partial.scheduled_for || null,
      started_at: null,
      finished_at: null,
      snapshot_as_of: partial.snapshot_as_of || null,
      export_scope: partial.export_scope || null,
      export_format: partial.export_format || null,
      start_date: partial.start_date || null,
      end_date: partial.end_date || null,
      destination_provider: partial.destination_provider || 'local',
      destination_identity: partial.destination_identity || null,
      output_filename: null,
      output_path: null,
      latest_filename: null,
      latest_path: null,
      history_dir: null,
      row_count: null,
      eligible_tank_count: null,
      piece_count: null,
      pause_event_count: null,
      rework_event_count: null,
      package_file_count: null,
      file_names: null,
      file_sizes: null,
      file_hashes: null,
      file_size_bytes: null,
      sha256: null,
      latest_sha256: null,
      publication_verified: null,
      duration_ms: null,
      attempt_count: 0,
      max_attempts: partial.max_attempts || 3,
      status: STATUS.PENDING,
      delivery_status: 'PENDING',
      dated_delivered: false,
      latest_delivered: false,
      error_message: null,
      error_code: null,
      error_category: null,
      error_disposition: null,
      next_eligible_retry_at: null,
      recovered_from_job_id: partial.recovered_from_job_id || null,
      missed_recovery: !!partial.missed_recovery,
      initiated_by: partial.initiated_by || null,
      dry_run: !!partial.dry_run,
      lock_owner: null,
      lock_fence_token: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    await writeJsonAtomic(jobPath(job.job_id), job);
    return job;
  }

  async function updateJob(jobId, patch = {}) {
    await ensureDirs();
    const current = await readJson(jobPath(jobId));
    if (!current) {
      const err = new Error(`Job not found: ${jobId}`);
      err.code = 'job_not_found';
      throw err;
    }
    const next = {
      ...current,
      ...patch,
      updated_at: new Date().toISOString(),
    };
    await writeJsonAtomic(jobPath(jobId), next);
    return next;
  }

  async function getJob(jobId) {
    await ensureDirs();
    return readJson(jobPath(jobId));
  }

  async function listJobs(limit = 50) {
    const result = await queryJobs({ limit, offset: 0 });
    return result.jobs;
  }

  /**
   * Phase 4.5 — filtered, paginated job history query.
   * Hard caps prevent unbounded reads.
   */
  async function queryJobs(filters = {}) {
    await ensureDirs();
    const names = await fsp.readdir(jobsDir);
    let jobs = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const job = await readJson(path.join(jobsDir, name));
      if (job) jobs.push(job);
    }

    const status = filters.status ? String(filters.status).toUpperCase() : null;
    const trigger = filters.trigger_type ? String(filters.trigger_type).toUpperCase() : null;
    const scheduleType = filters.schedule_type ? String(filters.schedule_type).toLowerCase() : null;
    const format = filters.export_format ? String(filters.export_format).toLowerCase() : null;
    const dest = filters.destination_provider
      ? String(filters.destination_provider).toLowerCase()
      : null;
    const fromMs = filters.from ? Date.parse(filters.from) : null;
    const toMs = filters.to ? Date.parse(filters.to) : null;
    const includeDryRun = filters.include_dry_run === true;

    jobs = jobs.filter((j) => {
      if (!includeDryRun && j.dry_run) return false;
      if (status) {
        if (status === 'RETRYING' && j.status !== STATUS.RETRY_PENDING) return false;
        if (status !== 'RETRYING' && String(j.status || '').toUpperCase() !== status) return false;
      }
      if (trigger === 'DAILY' || trigger === 'WEEKLY') {
        if (String(j.trigger_type || '').toUpperCase() !== 'SCHEDULED') return false;
        if (String(j.schedule_type || '').toLowerCase() !== trigger.toLowerCase()) return false;
      } else if (trigger && String(j.trigger_type || '').toUpperCase() !== trigger) {
        return false;
      }
      if (scheduleType && String(j.schedule_type || '').toLowerCase() !== scheduleType) return false;
      if (format && String(j.export_format || '').toLowerCase() !== format) return false;
      if (dest && String(j.destination_provider || '').toLowerCase() !== dest) return false;
      const created = Date.parse(j.created_at || j.started_at || 0);
      if (Number.isFinite(fromMs) && Number.isFinite(created) && created < fromMs) return false;
      if (Number.isFinite(toMs) && Number.isFinite(created) && created > toMs) return false;
      return true;
    });

    jobs.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    const total = jobs.length;
    const limit = Math.min(200, Math.max(1, Number(filters.limit) || 25));
    const offset = Math.max(0, Number(filters.offset) || 0);
    return {
      jobs: jobs.slice(offset, offset + limit),
      total,
      limit,
      offset,
      has_more: offset + limit < total,
    };
  }

  async function findSuccessfulScheduled(key) {
    if (!key) return null;
    const jobs = await listJobs(500);
    return jobs.find((j) => j.scheduled_execution_key === key && j.status === STATUS.SUCCESS && !j.dry_run) || null;
  }

  /**
   * Phase 4.4 — match any SUCCESS for the same schedule occurrence base
   * (daily:tz:ymd or weekly:tz:week:day), including legacy keys without :fmt=.
   * Prevents a mid-day format/destination settings change from re-firing the slot.
   */
  async function findSuccessfulOccurrence(occurrenceBase) {
    if (!occurrenceBase) return null;
    const { matchesOccurrenceBase } = require('./production-planning-export-schedule');
    const jobs = await listJobs(500);
    return (
      jobs.find(
        (j) =>
          j.status === STATUS.SUCCESS &&
          !j.dry_run &&
          String(j.trigger_type || '').toUpperCase() === 'SCHEDULED' &&
          matchesOccurrenceBase(j.scheduled_execution_key, occurrenceBase)
      ) || null
    );
  }

  async function getLastSuccessful() {
    const jobs = await listJobs(500);
    return jobs.find((j) => j.status === STATUS.SUCCESS && !j.dry_run) || null;
  }

  async function recordAttempt(jobId, attemptCount, extra = {}) {
    return updateJob(jobId, {
      attempt_count: attemptCount,
      status: attemptCount > 1 ? STATUS.RETRY_PENDING : STATUS.RUNNING,
      ...extra,
    });
  }

  async function recordSuccess(jobId, patch = {}) {
    return updateJob(jobId, {
      status: STATUS.SUCCESS,
      delivery_status: patch.delivery_status || 'COMPLETE',
      finished_at: new Date().toISOString(),
      ...patch,
    });
  }

  async function recordFailure(jobId, patch = {}) {
    return updateJob(jobId, {
      status: patch.status || STATUS.FAILED,
      finished_at: new Date().toISOString(),
      ...patch,
    });
  }

  async function recoverStaleJobs(maxAgeMs = 15 * 60 * 1000) {
    const jobs = await listJobs(500);
    const now = Date.now();
    const recovered = [];
    for (const job of jobs) {
      if (![STATUS.RUNNING, STATUS.RETRY_PENDING, STATUS.PENDING].includes(job.status)) continue;
      const started = Date.parse(job.started_at || job.created_at || 0);
      if (!Number.isFinite(started) || now - started < maxAgeMs) continue;
      const next = await updateJob(job.job_id, {
        status: STATUS.FAILED,
        delivery_status: job.delivery_status === 'COMPLETE' ? job.delivery_status : 'FAILED',
        finished_at: new Date().toISOString(),
        error_message: 'Recovered stale/interrupted export job.',
      });
      recovered.push(next);
    }
    return recovered;
  }

  async function acquireLock(key, owner, ttlMs = 15 * 60 * 1000, extra = {}) {
    await ensureDirs();
    const file = lockPath(key);
    const now = Date.now();
    const token = extra.ownershipToken || crypto.randomUUID();
    const existing = await readJson(file);
    let fence = 1;
    if (existing) {
      const exp = existing.expires_at ? Date.parse(existing.expires_at) : 0;
      if (Number.isFinite(exp) && exp >= now) {
        return { ok: false, reason: 'lock_held', existing };
      }
      fence = Number(existing.fence_token || 0) + 1;
    }
    const payload = {
      key,
      owner,
      ownership_token: token,
      fence_token: fence,
      job_id: extra.jobId || null,
      acquired_at: new Date(now).toISOString(),
      renewed_at: null,
      expires_at: new Date(now + ttlMs).toISOString(),
      pid: process.pid,
    };
    if (!existing) {
      try {
        await fsp.writeFile(file, `${JSON.stringify(payload, null, 2)}\n`, { flag: 'wx' });
        return { ok: true, lock: payload };
      } catch (err) {
        if (err && err.code === 'EEXIST') {
          return { ok: false, reason: 'lock_held', existing: await readJson(file) };
        }
        throw err;
      }
    }
    await writeJsonAtomic(file, payload);
    return { ok: true, lock: payload, recovered_stale: true };
  }

  async function renewLock(key, owner, ownershipToken, ttlMs = 15 * 60 * 1000) {
    await ensureDirs();
    const file = lockPath(key);
    const existing = await readJson(file);
    if (!existing) return { ok: false, reason: 'missing' };
    if (existing.owner !== owner || existing.ownership_token !== ownershipToken) {
      return { ok: false, reason: 'not_owner', existing };
    }
    const now = Date.now();
    const next = {
      ...existing,
      renewed_at: new Date(now).toISOString(),
      expires_at: new Date(now + ttlMs).toISOString(),
    };
    await writeJsonAtomic(file, next);
    return { ok: true, lock: next };
  }

  async function releaseLock(key, owner, ownershipToken) {
    await ensureDirs();
    const file = lockPath(key);
    const existing = await readJson(file);
    if (!existing) return { ok: true, released: false };
    if (existing.owner && owner && existing.owner !== owner) {
      return { ok: false, reason: 'not_owner', existing };
    }
    if (ownershipToken && existing.ownership_token && existing.ownership_token !== ownershipToken) {
      return { ok: false, reason: 'stale_owner_token', existing };
    }
    await fsp.unlink(file).catch(() => {});
    return { ok: true, released: true };
  }

  async function getSettings() {
    await ensureDirs();
    const stored = await readJson(settingsFile, null);
    if (!stored) {
      return {
        ...SETTINGS_DEFAULTS,
        updated_at: null,
        updated_by: null,
        update_reason: null,
        update_audit: null,
      };
    }
    const merged = { ...SETTINGS_DEFAULTS, ...stored };
    // Preserve prior five-file package behavior for settings blobs saved before export_format existed.
    if (stored.export_format == null && stored.exportFormat == null) {
      merged.export_format = 'detailed_csv_package';
    }
    return merged;
  }

  async function updateSettings(patch = {}, audit = {}) {
    return enqueueSettingsWrite(async () => {
      await ensureDirs();
      const current = await getSettings();
      const normalizedPatch = { ...(patch || {}) };
      // Legacy local_time updates should move dual schedule times unless those are explicit.
      if (normalizedPatch.local_time != null || normalizedPatch.localTime != null) {
        const legacy = normalizedPatch.local_time || normalizedPatch.localTime;
        if (normalizedPatch.daily_export_time == null && normalizedPatch.dailyExportTime == null) {
          normalizedPatch.daily_export_time = legacy;
        }
        if (normalizedPatch.weekly_export_time == null && normalizedPatch.weeklyExportTime == null) {
          normalizedPatch.weekly_export_time = legacy;
        }
      }
      const validated = validatePlanningExportSettings({ ...current, ...normalizedPatch });
      const next = {
        ...validated,
        updated_at: new Date().toISOString(),
        updated_by: audit.updated_by || null,
        update_reason: audit.update_reason || null,
        update_audit: {
          changed_keys: Object.keys(patch || {}),
          at: new Date().toISOString(),
        },
      };
      await writeJsonAtomic(settingsFile, next);
      return next;
    });
  }

  return {
    adapter: 'filesystem',
    STATUS,
    rootDir,
    ensureDirs,
    createJob,
    updateJob,
    getJob,
    listJobs,
    queryJobs,
    findSuccessfulScheduled,
    findSuccessfulOccurrence,
    getLastSuccessful,
    recordAttempt,
    recordSuccess,
    recordFailure,
    recoverStaleJobs,
    acquireLock,
    renewLock,
    releaseLock,
    getSettings,
    updateSettings,
  };
}

function unavailableError(message) {
  const err = new Error(message || 'Persistent export storage is not configured.');
  err.code = 'persistence_not_configured';
  err.status = 503;
  err.retryable = false;
  return err;
}

/**
 * Read-only placeholder used when production PostgreSQL metadata tables are not yet
 * approved/applied. Never writes files and never pretends ephemeral storage is durable.
 */
function createUnavailableMetadataStore() {
  const defaults = () => ({
    ...SETTINGS_DEFAULTS,
    updated_at: null,
    updated_by: null,
    update_reason: null,
    update_audit: null,
  });
  const rejectWrite = async () => {
    throw unavailableError('Persistent export storage is not configured.');
  };
  return {
    adapter: 'unavailable',
    available: false,
    STATUS,
    async getSettings() {
      return defaults();
    },
    updateSettings: rejectWrite,
    async listJobs() {
      return [];
    },
    async queryJobs(filters = {}) {
      const limit = Math.min(100, Math.max(1, Number(filters.limit) || 25));
      const offset = Math.max(0, Number(filters.offset) || 0);
      return { jobs: [], total: 0, limit, offset, has_more: false };
    },
    async getJob() {
      return null;
    },
    createJob: rejectWrite,
    updateJob: rejectWrite,
    acquireLock: rejectWrite,
    renewLock: rejectWrite,
    releaseLock: rejectWrite,
    recoverStaleJobs: async () => ({ recovered: 0 }),
    findSuccessfulScheduled: async () => null,
    findSuccessfulOccurrence: async () => null,
    getLastSuccessful: async () => null,
    recordAttempt: rejectWrite,
    recordSuccess: rejectWrite,
    recordFailure: rejectWrite,
  };
}

module.exports = {
  STATUS,
  createFileMetadataStore,
  createUnavailableMetadataStore,
};
