'use strict';

/**
 * PostgreSQL metadata adapter for Production Planning export jobs.
 *
 * Requires the proposed tables (not applied in Phase 3.1).
 * Tests use a disposable mock query executor — application schema is not modified.
 */

const crypto = require('crypto');
const { SETTINGS_DEFAULTS, validatePlanningExportSettings } = require('./production-planning-export-settings');
const { STATUS } = require('./production-planning-export-store');

function mapJob(row) {
  if (!row) return null;
  return {
    job_id: row.job_id,
    trigger_type: row.trigger_type,
    scheduled_execution_key: row.scheduled_execution_key,
    request_id: row.request_id,
    scheduled_for: row.scheduled_for,
    started_at: row.started_at ? new Date(row.started_at).toISOString() : null,
    finished_at: row.finished_at ? new Date(row.finished_at).toISOString() : null,
    export_scope: row.export_scope,
    start_date: row.start_date,
    end_date: row.end_date,
    destination_provider: row.destination_provider,
    output_filename: row.output_filename,
    output_path: row.output_path,
    latest_filename: row.latest_filename,
    latest_path: row.latest_path,
    row_count: row.row_count,
    file_size_bytes: row.file_size_bytes != null ? Number(row.file_size_bytes) : null,
    sha256: row.sha256,
    latest_sha256: row.latest_sha256,
    duration_ms: row.duration_ms != null ? Number(row.duration_ms) : null,
    attempt_count: Number(row.attempt_count) || 0,
    max_attempts: Number(row.max_attempts) || 3,
    status: row.status,
    delivery_status: row.delivery_status,
    dated_delivered: !!row.dated_delivered,
    latest_delivered: !!row.latest_delivered,
    error_message: row.error_message,
    initiated_by: row.initiated_by,
    dry_run: !!row.dry_run,
    lock_owner: row.lock_owner,
    lock_fence_token: row.lock_fence_token != null ? Number(row.lock_fence_token) : null,
    created_at: row.created_at ? new Date(row.created_at).toISOString() : null,
    updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
}

function mapSettings(row) {
  if (!row) return { ...SETTINGS_DEFAULTS, updated_at: null, updated_by: null, update_reason: null, update_audit: null };
  return {
    automatic_export_enabled: !!row.automatic_export_enabled,
    frequency: row.frequency,
    local_time: row.local_time,
    timezone: row.timezone,
    weekly_day: row.weekly_day,
    export_scope: row.export_scope,
    recent_completed_days: Number(row.recent_completed_days),
    destination_provider: row.destination_provider,
    dated_file_enabled: !!row.dated_file_enabled,
    latest_file_enabled: !!row.latest_file_enabled,
    max_retry_attempts: Number(row.max_retry_attempts),
    updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    updated_by: row.updated_by || null,
    update_reason: row.update_reason || null,
    update_audit: row.update_audit || null,
  };
}

function createPostgresMetadataStore(options = {}) {
  const query = options.query;
  if (typeof query !== 'function') {
    const err = new Error('PostgreSQL metadata adapter requires a query function.');
    err.code = 'invalid_store';
    throw err;
  }

  function newJobId() {
    return `ppe_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  }

  async function createJob(partial = {}) {
    const jobId = partial.job_id || newJobId();
    const requestId = partial.request_id || crypto.randomUUID();
    const { rows } = await query(
      `INSERT INTO production_planning_export_jobs (
         job_id, trigger_type, scheduled_execution_key, request_id, scheduled_for,
         export_scope, start_date, end_date, destination_provider, max_attempts,
         status, delivery_status, initiated_by, dry_run
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'PENDING','PENDING',$11,$12)
       RETURNING *`,
      [
        jobId,
        partial.trigger_type || 'MANUAL',
        partial.scheduled_execution_key || null,
        requestId,
        partial.scheduled_for || null,
        partial.export_scope || null,
        partial.start_date || null,
        partial.end_date || null,
        partial.destination_provider || 'local',
        partial.max_attempts || 3,
        partial.initiated_by || null,
        !!partial.dry_run,
      ]
    );
    return mapJob(rows[0]);
  }

  async function updateJob(jobId, patch = {}) {
    const allowed = [
      'started_at',
      'finished_at',
      'output_filename',
      'output_path',
      'latest_filename',
      'latest_path',
      'row_count',
      'file_size_bytes',
      'sha256',
      'latest_sha256',
      'duration_ms',
      'attempt_count',
      'status',
      'delivery_status',
      'dated_delivered',
      'latest_delivered',
      'error_message',
      'lock_owner',
      'lock_fence_token',
    ];
    const sets = [];
    const vals = [];
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) {
        vals.push(patch[key]);
        sets.push(`${key} = $${vals.length}`);
      }
    }
    vals.push(jobId);
    const { rows } = await query(
      `UPDATE production_planning_export_jobs
       SET ${sets.length ? sets.join(', ') + ', ' : ''}updated_at = NOW()
       WHERE job_id = $${vals.length}
       RETURNING *`,
      vals
    );
    if (!rows[0]) {
      const err = new Error(`Job not found: ${jobId}`);
      err.code = 'job_not_found';
      throw err;
    }
    return mapJob(rows[0]);
  }

  async function getJob(jobId) {
    const { rows } = await query(`SELECT * FROM production_planning_export_jobs WHERE job_id = $1`, [jobId]);
    return mapJob(rows[0]);
  }

  async function listJobs(limit = 50) {
    const { rows } = await query(
      `SELECT * FROM production_planning_export_jobs ORDER BY created_at DESC LIMIT $1`,
      [Math.max(1, Number(limit) || 50)]
    );
    return rows.map(mapJob);
  }

  async function findSuccessfulScheduled(key) {
    if (!key) return null;
    const { rows } = await query(
      `SELECT * FROM production_planning_export_jobs
       WHERE scheduled_execution_key = $1 AND status = 'SUCCESS' AND dry_run = FALSE
       ORDER BY finished_at DESC NULLS LAST
       LIMIT 1`,
      [key]
    );
    return mapJob(rows[0]);
  }

  async function getLastSuccessful() {
    const { rows } = await query(
      `SELECT * FROM production_planning_export_jobs
       WHERE status = 'SUCCESS' AND dry_run = FALSE
       ORDER BY finished_at DESC NULLS LAST, created_at DESC
       LIMIT 1`
    );
    return mapJob(rows[0]);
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
    const seconds = Math.max(1, Math.round(Number(maxAgeMs) / 1000));
    const { rows } = await query(
      `UPDATE production_planning_export_jobs
       SET status = 'FAILED',
           delivery_status = CASE WHEN delivery_status = 'COMPLETE' THEN delivery_status ELSE 'FAILED' END,
           finished_at = NOW(),
           error_message = 'Recovered stale/interrupted export job.',
           updated_at = NOW()
       WHERE status IN ('RUNNING', 'RETRY_PENDING', 'PENDING')
         AND COALESCE(started_at, created_at) < NOW() - ($1::text || ' seconds')::interval
       RETURNING *`,
      [String(seconds)]
    );
    return rows.map(mapJob);
  }

  /**
   * Atomic lock acquire:
   * INSERT ... ON CONFLICT DO UPDATE only when the existing lock is expired.
   * Fence token increments on takeover.
   */
  async function acquireLock(key, owner, ttlMs = 15 * 60 * 1000, extra = {}) {
    const token = extra.ownershipToken || crypto.randomUUID();
    const ttlSec = Math.max(1, Math.round(Number(ttlMs) / 1000));
    const { rows } = await query(
      `INSERT INTO production_planning_export_locks
         (lock_key, owner, ownership_token, fence_token, job_id, acquired_at, expires_at, pid)
       VALUES ($1, $2, $3, 1, $4, NOW(), NOW() + ($5::text || ' seconds')::interval, $6)
       ON CONFLICT (lock_key) DO UPDATE
         SET owner = EXCLUDED.owner,
             ownership_token = EXCLUDED.ownership_token,
             fence_token = production_planning_export_locks.fence_token + 1,
             job_id = EXCLUDED.job_id,
             acquired_at = NOW(),
             renewed_at = NULL,
             expires_at = EXCLUDED.expires_at,
             pid = EXCLUDED.pid
         WHERE production_planning_export_locks.expires_at < NOW()
       RETURNING *`,
      [key, owner, token, extra.jobId || null, String(ttlSec), process.pid]
    );
    if (!rows[0]) {
      const existing = await query(`SELECT * FROM production_planning_export_locks WHERE lock_key = $1`, [key]);
      return { ok: false, reason: 'lock_held', existing: existing.rows[0] || null };
    }
    const recovered = Number(rows[0].fence_token) > 1;
    return { ok: true, lock: rows[0], recovered_stale: recovered };
  }

  async function renewLock(key, owner, ownershipToken, ttlMs = 15 * 60 * 1000) {
    const ttlSec = Math.max(1, Math.round(Number(ttlMs) / 1000));
    const { rows } = await query(
      `UPDATE production_planning_export_locks
       SET renewed_at = NOW(),
           expires_at = NOW() + ($4::text || ' seconds')::interval
       WHERE lock_key = $1 AND owner = $2 AND ownership_token = $3
       RETURNING *`,
      [key, owner, ownershipToken, String(ttlSec)]
    );
    if (!rows[0]) return { ok: false, reason: 'not_owner' };
    return { ok: true, lock: rows[0] };
  }

  async function releaseLock(key, owner, ownershipToken) {
    const { rows } = await query(
      `DELETE FROM production_planning_export_locks
       WHERE lock_key = $1 AND owner = $2 AND ($3::text IS NULL OR ownership_token = $3)
       RETURNING *`,
      [key, owner, ownershipToken || null]
    );
    if (!rows[0]) {
      const existing = await query(`SELECT * FROM production_planning_export_locks WHERE lock_key = $1`, [key]);
      if (!existing.rows[0]) return { ok: true, released: false };
      return { ok: false, reason: 'stale_owner_token', existing: existing.rows[0] };
    }
    return { ok: true, released: true };
  }

  async function getSettings() {
    const { rows } = await query(`SELECT * FROM production_planning_export_settings WHERE id = 1`);
    return mapSettings(rows[0]);
  }

  async function updateSettings(patch = {}, audit = {}) {
    const current = await getSettings();
    const validated = validatePlanningExportSettings({ ...current, ...patch });
    const { rows } = await query(
      `INSERT INTO production_planning_export_settings (
         id, automatic_export_enabled, frequency, local_time, timezone, weekly_day,
         export_scope, recent_completed_days, destination_provider, dated_file_enabled,
         latest_file_enabled, max_retry_attempts, updated_at, updated_by, update_reason, update_audit
       ) VALUES (
         1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW(), $12, $13, $14::jsonb
       )
       ON CONFLICT (id) DO UPDATE SET
         automatic_export_enabled = EXCLUDED.automatic_export_enabled,
         frequency = EXCLUDED.frequency,
         local_time = EXCLUDED.local_time,
         timezone = EXCLUDED.timezone,
         weekly_day = EXCLUDED.weekly_day,
         export_scope = EXCLUDED.export_scope,
         recent_completed_days = EXCLUDED.recent_completed_days,
         destination_provider = EXCLUDED.destination_provider,
         dated_file_enabled = EXCLUDED.dated_file_enabled,
         latest_file_enabled = EXCLUDED.latest_file_enabled,
         max_retry_attempts = EXCLUDED.max_retry_attempts,
         updated_at = NOW(),
         updated_by = EXCLUDED.updated_by,
         update_reason = EXCLUDED.update_reason,
         update_audit = EXCLUDED.update_audit
       RETURNING *`,
      [
        validated.automatic_export_enabled,
        validated.frequency,
        validated.local_time,
        validated.timezone,
        validated.weekly_day,
        validated.export_scope,
        validated.recent_completed_days,
        validated.destination_provider,
        validated.dated_file_enabled,
        validated.latest_file_enabled,
        validated.max_retry_attempts,
        audit.updated_by || null,
        audit.update_reason || null,
        JSON.stringify({ changed_keys: Object.keys(patch || {}), at: new Date().toISOString() }),
      ]
    );
    return mapSettings(rows[0]);
  }

  return {
    adapter: 'postgresql',
    STATUS,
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

/**
 * Disposable in-memory executor that emulates the proposed tables.
 * Does not connect to PostgreSQL and does not modify application schema.
 */
function createMockPostgresExecutor() {
  const jobs = new Map();
  const locks = new Map();
  let settings = {
    id: 1,
    ...SETTINGS_DEFAULTS,
    updated_at: new Date().toISOString(),
    updated_by: null,
    update_reason: null,
    update_audit: null,
  };

  function nowIso() {
    return new Date().toISOString();
  }

  async function query(sql, params = []) {
    const s = String(sql).replace(/\s+/g, ' ').trim();

    if (/INSERT INTO production_planning_export_jobs/i.test(s)) {
      const row = {
        job_id: params[0],
        trigger_type: params[1],
        scheduled_execution_key: params[2],
        request_id: params[3],
        scheduled_for: params[4],
        started_at: null,
        finished_at: null,
        export_scope: params[5],
        start_date: params[6],
        end_date: params[7],
        destination_provider: params[8],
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
        max_attempts: params[9],
        status: 'PENDING',
        delivery_status: 'PENDING',
        dated_delivered: false,
        latest_delivered: false,
        error_message: null,
        initiated_by: params[10],
        dry_run: !!params[11],
        lock_owner: null,
        lock_fence_token: null,
        created_at: nowIso(),
        updated_at: nowIso(),
      };
      jobs.set(row.job_id, row);
      return { rows: [row] };
    }

    if (/UPDATE production_planning_export_jobs/i.test(s) && /job_id = \$/i.test(s)) {
      const jobId = params[params.length - 1];
      const current = jobs.get(jobId);
      if (!current) return { rows: [] };
      const setMatch = s.match(/SET (.+) WHERE/i);
      const assignments = setMatch ? setMatch[1].split(',').map((x) => x.trim()) : [];
      let idx = 0;
      for (const a of assignments) {
        if (/updated_at = NOW\(\)/i.test(a)) continue;
        const col = a.split('=')[0].trim();
        current[col] = params[idx];
        idx += 1;
      }
      current.updated_at = nowIso();
      jobs.set(jobId, current);
      return { rows: [{ ...current }] };
    }

    if (/UPDATE production_planning_export_jobs/i.test(s) && /Recovered stale/i.test(s)) {
      const seconds = Number(params[0]) || 900;
      const cutoff = Date.now() - seconds * 1000;
      const out = [];
      for (const job of jobs.values()) {
        if (!['RUNNING', 'RETRY_PENDING', 'PENDING'].includes(job.status)) continue;
        const started = Date.parse(job.started_at || job.created_at || 0);
        if (!Number.isFinite(started) || started >= cutoff) continue;
        job.status = 'FAILED';
        if (job.delivery_status !== 'COMPLETE') job.delivery_status = 'FAILED';
        job.finished_at = nowIso();
        job.error_message = 'Recovered stale/interrupted export job.';
        job.updated_at = nowIso();
        out.push({ ...job });
      }
      return { rows: out };
    }

    if (/SELECT \* FROM production_planning_export_jobs WHERE job_id/i.test(s)) {
      const row = jobs.get(params[0]);
      return { rows: row ? [{ ...row }] : [] };
    }

    if (/SELECT \* FROM production_planning_export_jobs ORDER BY created_at DESC LIMIT/i.test(s)) {
      const list = [...jobs.values()].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      return { rows: list.slice(0, Number(params[0]) || 50).map((r) => ({ ...r })) };
    }

    if (/scheduled_execution_key = \$1 AND status = 'SUCCESS'/i.test(s)) {
      const found = [...jobs.values()]
        .filter((j) => j.scheduled_execution_key === params[0] && j.status === 'SUCCESS' && !j.dry_run)
        .sort((a, b) => String(b.finished_at || '').localeCompare(String(a.finished_at || '')));
      return { rows: found[0] ? [{ ...found[0] }] : [] };
    }

    if (/WHERE status = 'SUCCESS' AND dry_run = FALSE/i.test(s)) {
      const found = [...jobs.values()]
        .filter((j) => j.status === 'SUCCESS' && !j.dry_run)
        .sort((a, b) => String(b.finished_at || b.created_at).localeCompare(String(a.finished_at || a.created_at)));
      return { rows: found[0] ? [{ ...found[0] }] : [] };
    }

    if (/INSERT INTO production_planning_export_locks/i.test(s)) {
      const key = params[0];
      const existing = locks.get(key);
      const now = Date.now();
      if (existing && Date.parse(existing.expires_at) >= now) {
        return { rows: [] };
      }
      const fence = existing ? Number(existing.fence_token || 0) + 1 : 1;
      const ttlSec = Number(params[4]) || 900;
      const row = {
        lock_key: key,
        owner: params[1],
        ownership_token: params[2],
        fence_token: fence,
        job_id: params[3],
        acquired_at: nowIso(),
        renewed_at: null,
        expires_at: new Date(now + ttlSec * 1000).toISOString(),
        pid: params[5],
        created_at: existing ? existing.created_at : nowIso(),
      };
      locks.set(key, row);
      return { rows: [{ ...row }] };
    }

    if (/SELECT \* FROM production_planning_export_locks WHERE lock_key/i.test(s)) {
      const row = locks.get(params[0]);
      return { rows: row ? [{ ...row }] : [] };
    }

    if (/UPDATE production_planning_export_locks/i.test(s)) {
      const row = locks.get(params[0]);
      if (!row || row.owner !== params[1] || row.ownership_token !== params[2]) return { rows: [] };
      const ttlSec = Number(params[3]) || 900;
      row.renewed_at = nowIso();
      row.expires_at = new Date(Date.now() + ttlSec * 1000).toISOString();
      return { rows: [{ ...row }] };
    }

    if (/DELETE FROM production_planning_export_locks/i.test(s)) {
      const row = locks.get(params[0]);
      if (!row) return { rows: [] };
      if (row.owner !== params[1]) return { rows: [] };
      if (params[2] && row.ownership_token !== params[2]) return { rows: [] };
      locks.delete(params[0]);
      return { rows: [{ ...row }] };
    }

    if (/SELECT \* FROM production_planning_export_settings WHERE id = 1/i.test(s)) {
      return { rows: [{ ...settings }] };
    }

    if (/INSERT INTO production_planning_export_settings/i.test(s)) {
      settings = {
        id: 1,
        automatic_export_enabled: params[0],
        frequency: params[1],
        local_time: params[2],
        timezone: params[3],
        weekly_day: params[4],
        export_scope: params[5],
        recent_completed_days: params[6],
        destination_provider: params[7],
        dated_file_enabled: params[8],
        latest_file_enabled: params[9],
        max_retry_attempts: params[10],
        updated_at: nowIso(),
        updated_by: params[11],
        update_reason: params[12],
        update_audit: typeof params[13] === 'string' ? JSON.parse(params[13]) : params[13],
      };
      return { rows: [{ ...settings }] };
    }

    const err = new Error(`Mock executor does not implement SQL: ${s.slice(0, 120)}`);
    err.code = 'mock_sql_unhandled';
    throw err;
  }

  return {
    query,
    _jobs: jobs,
    _locks: locks,
    expireLock(key) {
      const row = locks.get(key);
      if (row) row.expires_at = new Date(Date.now() - 1000).toISOString();
    },
  };
}

module.exports = {
  createPostgresMetadataStore,
  createMockPostgresExecutor,
};
