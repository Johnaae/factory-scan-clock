'use strict';

/**
 * Filesystem metadata adapter for local development.
 * Compatible with the PostgreSQL adapter contract.
 * Does NOT modify the application database schema.
 */

const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { SETTINGS_DEFAULTS, validatePlanningExportSettings } = require('./production-planning-export-settings');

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
  const rootDir = path.resolve(options.directory || path.join(process.cwd(), 'tmp-exports', 'planning-export-jobs'));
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
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(tmp, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
    await fsp.rename(tmp, file);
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
      request_id: partial.request_id || crypto.randomUUID(),
      scheduled_for: partial.scheduled_for || null,
      started_at: null,
      finished_at: null,
      export_scope: partial.export_scope || null,
      start_date: partial.start_date || null,
      end_date: partial.end_date || null,
      destination_provider: partial.destination_provider || 'local',
      output_filename: null,
      output_path: null,
      latest_filename: null,
      latest_path: null,
      row_count: null,
      file_size_bytes: null,
      sha256: null,
      latest_sha256: null,
      duration_ms: null,
      attempt_count: 0,
      max_attempts: partial.max_attempts || 3,
      status: STATUS.PENDING,
      delivery_status: 'PENDING',
      dated_delivered: false,
      latest_delivered: false,
      error_message: null,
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
    await ensureDirs();
    const names = await fsp.readdir(jobsDir);
    const jobs = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const job = await readJson(path.join(jobsDir, name));
      if (job) jobs.push(job);
    }
    jobs.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    return jobs.slice(0, Math.max(1, Number(limit) || 50));
  }

  async function findSuccessfulScheduled(key) {
    if (!key) return null;
    const jobs = await listJobs(500);
    return jobs.find((j) => j.scheduled_execution_key === key && j.status === STATUS.SUCCESS && !j.dry_run) || null;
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
    return { ...SETTINGS_DEFAULTS, ...stored };
  }

  async function updateSettings(patch = {}, audit = {}) {
    await ensureDirs();
    const current = await getSettings();
    const validated = validatePlanningExportSettings({ ...current, ...patch });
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
    findSuccessfulScheduled,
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

module.exports = {
  STATUS,
  createFileMetadataStore,
};
