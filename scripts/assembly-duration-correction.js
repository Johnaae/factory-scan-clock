'use strict';

/**
 * Manager-only Assembly Duration correction.
 * Managers enter desired duration (hours + minutes). The server derives a new
 * tanks.assembly_started_at from the appropriate reference timestamp.
 * Never touches labor sessions, participants, status, or assignments.
 */

function errResult(status, error, message, extra = {}) {
  return { ok: false, status, body: { ok: false, error, message, ...extra } };
}

function okResult(body, status = 200) {
  return { ok: true, status, body: { ok: true, ...body } };
}

function toMs(value) {
  if (value == null || value === '') return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function formatDurationXhYm(ms) {
  const n = Math.max(0, Number(ms) || 0);
  const totalMin = Math.round(n / 60000);
  return `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;
}

/**
 * Same wall-clock rule as phase2.computeAssemblyDurationMs.
 */
function computeAssemblyDurationMs(tankRow, closeMs = Date.now()) {
  if (!tankRow) return 0;
  const startMs = toMs(tankRow.assembly_started_at);
  if (startMs == null) return 0;
  const status = String(tankRow.status || '').toLowerCase().trim();
  if (status === 'removed_from_assembly') {
    const removedMs = toMs(tankRow.assembly_removed_at) || toMs(tankRow.updated_at) || closeMs;
    return Math.max(0, removedMs - startMs);
  }
  const endMs = toMs(tankRow.assembly_completed_at) || closeMs;
  return Math.max(0, endMs - startMs);
}

function parseDurationParts(opts = {}) {
  const hoursRaw = opts.duration_hours != null ? opts.duration_hours : opts.hours;
  const minutesRaw = opts.duration_minutes != null ? opts.duration_minutes : opts.minutes;
  if (hoursRaw == null || hoursRaw === '' || minutesRaw == null || minutesRaw === '') {
    return {
      error: errResult(
        400,
        'validation',
        'Enter the corrected Assembly Duration as hours and minutes.'
      ),
    };
  }
  const hours = Number(hoursRaw);
  const minutes = Number(minutesRaw);
  if (!Number.isInteger(hours) || hours < 0) {
    return {
      error: errResult(400, 'validation', 'Hours must be a non-negative whole number.'),
    };
  }
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 59) {
    return {
      error: errResult(400, 'validation', 'Minutes must be a whole number from 0 to 59.'),
    };
  }
  const totalMs = hours * 3600000 + minutes * 60000;
  if (totalMs <= 0) {
    return {
      error: errResult(400, 'validation', 'Corrected duration must be greater than 0.'),
    };
  }
  // Cap extreme values (prevent absurd dates / overflow).
  const maxMs = 365 * 24 * 3600000; // 1 year
  if (totalMs > maxMs) {
    return {
      error: errResult(400, 'validation', 'Corrected duration cannot exceed 365 days.'),
    };
  }
  return { hours, minutes, totalMs };
}

function resolveReferenceEnd(tank, nowMs) {
  const status = String(tank.status || '').toLowerCase().trim();
  if (status === 'removed_from_assembly') {
    const removedMs = toMs(tank.assembly_removed_at);
    if (removedMs == null) {
      return {
        error: errResult(
          409,
          'inconsistent_timestamps',
          'This tank is removed from Assembly but has no removal timestamp. Correction blocked.'
        ),
      };
    }
    return {
      kind: 'removed',
      endMs: removedMs,
      endIso: tank.assembly_removed_at,
      finishForAudit: tank.assembly_removed_at,
    };
  }
  const completedMs = toMs(tank.assembly_completed_at);
  if (completedMs != null) {
    return {
      kind: 'completed',
      endMs: completedMs,
      endIso: tank.assembly_completed_at,
      finishForAudit: tank.assembly_completed_at,
    };
  }
  return {
    kind: 'active',
    endMs: nowMs,
    endIso: new Date(nowMs).toISOString(),
    finishForAudit: null,
  };
}

function createAssemblyDurationCorrection(pool, helpers = {}) {
  const nowIso = helpers.nowIso || (() => new Date().toISOString());

  async function tableReady(client = pool) {
    try {
      const { rows } = await client.query(
        `SELECT 1
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = 'assembly_duration_corrections'
         LIMIT 1`
      );
      return rows.length > 0;
    } catch (_err) {
      return false;
    }
  }

  async function loadTankForUpdate(client, tankId) {
    const { rows } = await client.query(
      `SELECT id, tank_number, status, deleted_at, fab_completed_at,
              assembly_started_at, assembly_completed_at, assembly_removed_at,
              assembly_restored_at, updated_at
       FROM tanks
       WHERE id = $1
       FOR UPDATE`,
      [tankId]
    );
    return rows[0] || null;
  }

  /**
   * Restored / multi-cycle tanks keep a single assembly_started_at across cycles.
   * Changing that timestamp would rewrite combined duration incorrectly — block.
   */
  async function assertSingleCycleSafe(client, tank) {
    if (tank.assembly_restored_at != null) {
      return errResult(
        409,
        'restored_tank_blocked',
        'This tank was restored to Assembly after a prior finish. Correcting Assembly Duration is blocked because the original start spans more than one Assembly cycle. Contact support if a manual data fix is required.',
        { assembly_restored_at: tank.assembly_restored_at }
      );
    }
    try {
      const { rows } = await client.query(
        `SELECT COUNT(*)::int AS n
         FROM tank_admin_phase2_audit
         WHERE tank_id = $1 AND action = 'restore_to_assembly'`,
        [Number(tank.id)]
      );
      if (Number(rows[0] && rows[0].n) > 0) {
        return errResult(
          409,
          'restored_tank_blocked',
          'This tank has a restore-to-Assembly history. Correcting Assembly Duration is blocked to avoid corrupting multi-cycle duration.',
          { restore_audit_count: Number(rows[0].n) }
        );
      }
    } catch (_err) {
      /* audit table may be missing on very old DBs */
    }
    return null;
  }

  async function listCorrections(tankId) {
    const tid = Number(tankId);
    if (!Number.isInteger(tid) || tid <= 0) {
      return errResult(400, 'validation', 'tankId is required.');
    }
    if (!(await tableReady())) {
      return errResult(
        503,
        'not_ready',
        'Assembly duration corrections are not available yet. Apply scripts/migrate-assembly-duration-corrections.sql (or restart after schema migrate), then retry.'
      );
    }
    const { rows: tankRows } = await pool.query(
      `SELECT id, tank_number FROM tanks WHERE id = $1 AND deleted_at IS NULL`,
      [tid]
    );
    if (!tankRows[0]) return errResult(404, 'tank_not_found', 'Tank not found.');

    const { rows } = await pool.query(
      `SELECT id, tank_id, tank_number, department,
              previous_started_at, corrected_started_at,
              previous_finished_at, previous_duration_ms, corrected_duration_ms,
              method, reason, corrected_by_user_id, corrected_by_name, corrected_at, details
       FROM assembly_duration_corrections
       WHERE tank_id = $1
       ORDER BY corrected_at DESC, id DESC`,
      [tid]
    );
    return okResult({
      tank_id: tid,
      tank_number: tankRows[0].tank_number,
      corrections: rows.map((r) => ({
        id: Number(r.id),
        tank_id: Number(r.tank_id),
        tank_number: r.tank_number,
        department: r.department || 'Assembly',
        previous_started_at: r.previous_started_at,
        corrected_started_at: r.corrected_started_at,
        previous_finished_at: r.previous_finished_at,
        previous_duration_ms: Number(r.previous_duration_ms) || 0,
        previous_duration_display: formatDurationXhYm(r.previous_duration_ms),
        corrected_duration_ms: Number(r.corrected_duration_ms) || 0,
        corrected_duration_display: formatDurationXhYm(r.corrected_duration_ms),
        method: r.method,
        reason: r.reason,
        corrected_by_user_id: r.corrected_by_user_id != null ? Number(r.corrected_by_user_id) : null,
        corrected_by_name: r.corrected_by_name || null,
        corrected_at: r.corrected_at,
        details: r.details || null,
      })),
    });
  }

  /**
   * Correct duration via hours + minutes (preferred manager UX).
   * Derives assembly_started_at = reference_end − requested_duration.
   */
  async function correctDuration(tankId, opts = {}, editor = {}) {
    const tid = Number(tankId);
    if (!Number.isInteger(tid) || tid <= 0) {
      return errResult(400, 'validation', 'tankId is required.');
    }
    const reason = String(opts.reason || opts.edit_reason || '').trim();
    if (!reason) {
      return errResult(400, 'validation', 'Reason for correction is required.');
    }
    if (reason.length > 2000) {
      return errResult(400, 'validation', 'Reason is too long (max 2000 characters).');
    }

    const parsed = parseDurationParts(opts);
    if (parsed.error) return parsed.error;
    const { hours, minutes, totalMs } = parsed;

    if (!(await tableReady())) {
      return errResult(
        503,
        'not_ready',
        'Assembly duration corrections are not available yet. Apply scripts/migrate-assembly-duration-corrections.sql (or restart after schema migrate), then retry.'
      );
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const tank = await loadTankForUpdate(client, tid);
      if (!tank || tank.deleted_at) {
        await client.query('ROLLBACK');
        return errResult(404, 'tank_not_found', 'Tank not found.');
      }
      if (!tank.assembly_started_at) {
        await client.query('ROLLBACK');
        return errResult(
          409,
          'not_started',
          'This tank has no Assembly start time. Confirm the tank on Assembly first.'
        );
      }

      const unsafe = await assertSingleCycleSafe(client, tank);
      if (unsafe) {
        await client.query('ROLLBACK');
        return unsafe;
      }

      const prevStartMs = toMs(tank.assembly_started_at);
      if (prevStartMs == null) {
        await client.query('ROLLBACK');
        return errResult(
          409,
          'inconsistent_timestamps',
          'Existing Assembly start time is invalid. Correction blocked.'
        );
      }

      const nowMs = toMs(nowIso()) || Date.now();
      const ref = resolveReferenceEnd(tank, nowMs);
      if (ref.error) {
        await client.query('ROLLBACK');
        return ref.error;
      }

      const newStartMs = ref.endMs - totalMs;
      if (!Number.isFinite(newStartMs)) {
        await client.query('ROLLBACK');
        return errResult(400, 'validation', 'Could not compute a valid corrected start time.');
      }
      if (newStartMs >= ref.endMs) {
        await client.query('ROLLBACK');
        return errResult(
          400,
          'start_after_finish',
          'Corrected duration must leave the Assembly start before the finish/reference time.'
        );
      }
      if (newStartMs > nowMs + 60000) {
        await client.query('ROLLBACK');
        return errResult(400, 'validation', 'Computed Assembly start time cannot be in the future.');
      }

      const fabMs = toMs(tank.fab_completed_at);
      if (fabMs != null && newStartMs < fabMs) {
        await client.query('ROLLBACK');
        return errResult(
          400,
          'before_fab_complete',
          'That duration would place Assembly start before FAB completion. Shorten the corrected duration or leave FAB history unchanged.',
          {
            fab_completed_at: tank.fab_completed_at,
            requested_duration_ms: totalMs,
          }
        );
      }

      const newStartIso = new Date(newStartMs).toISOString();
      if (prevStartMs === newStartMs) {
        await client.query('ROLLBACK');
        return errResult(
          400,
          'no_change',
          'Corrected duration matches the current Assembly Duration.'
        );
      }

      const previousDurationMs = computeAssemblyDurationMs(tank, nowMs);
      // For audit snapshot at save time: completed/removed stay fixed; active uses now.
      const correctedDurationMs = computeAssemblyDurationMs(
        { ...tank, assembly_started_at: newStartIso },
        nowMs
      );

      const upd = await client.query(
        `UPDATE tanks
         SET assembly_started_at = $1::timestamptz,
             updated_at = $2::timestamptz
         WHERE id = $3
           AND deleted_at IS NULL
           AND assembly_started_at IS NOT NULL
           AND assembly_restored_at IS NULL
         RETURNING id, tank_number, status, assembly_started_at, assembly_completed_at,
                   assembly_removed_at, fab_completed_at`,
        [newStartIso, nowIso(), tid]
      );
      if (!upd.rowCount) {
        await client.query('ROLLBACK');
        return errResult(
          409,
          'tank_changed',
          'Tank changed during correction (possibly restored). Refresh and try again.'
        );
      }
      const updated = upd.rows[0];

      const { rows: auditRows } = await client.query(
        `INSERT INTO assembly_duration_corrections
           (tank_id, tank_number, department,
            previous_started_at, corrected_started_at, previous_finished_at,
            previous_duration_ms, corrected_duration_ms, method, reason,
            corrected_by_user_id, corrected_by_name, corrected_at, details)
         VALUES ($1,$2,'Assembly',$3::timestamptz,$4::timestamptz,$5::timestamptz,
                 $6,$7,'correct_duration',$8,$9,$10,$11::timestamptz,$12::jsonb)
         RETURNING id, corrected_at`,
        [
          tid,
          updated.tank_number,
          tank.assembly_started_at,
          newStartIso,
          ref.finishForAudit,
          previousDurationMs,
          correctedDurationMs,
          reason.slice(0, 2000),
          editor && editor.user_id != null ? Number(editor.user_id) : null,
          editor && editor.name ? String(editor.name).slice(0, 200) : null,
          nowIso(),
          JSON.stringify({
            previous_status: tank.status,
            reference_kind: ref.kind,
            requested_hours: hours,
            requested_minutes: minutes,
            requested_duration_ms: totalMs,
            assembly_active: ref.kind === 'active',
            note: 'Labor hours, status, and assignments were not modified.',
          }),
        ]
      );

      await client.query('COMMIT');
      return okResult({
        action: 'assembly_duration_correction',
        method: 'correct_duration',
        tank_id: tid,
        tank_number: updated.tank_number,
        department: 'Assembly',
        previous_started_at: tank.assembly_started_at,
        corrected_started_at: updated.assembly_started_at,
        previous_finished_at: ref.finishForAudit,
        previous_duration_ms: previousDurationMs,
        previous_duration_display: formatDurationXhYm(previousDurationMs),
        corrected_duration_ms: correctedDurationMs,
        corrected_duration_display: formatDurationXhYm(correctedDurationMs),
        requested_hours: hours,
        requested_minutes: minutes,
        reference_kind: ref.kind,
        correction_id: Number(auditRows[0].id),
        corrected_at: auditRows[0].corrected_at,
        message:
          ref.kind === 'active'
            ? 'Assembly Duration corrected. It will continue increasing from the new value. Employee labor hours were not changed.'
            : 'Assembly Duration corrected. Finish time was preserved. Employee labor hours were not changed.',
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  return {
    tableReady,
    listCorrections,
    correctDuration,
    /** @deprecated Prefer correctDuration — kept for any transitional callers. */
    correctStartTime: correctDuration,
    computeAssemblyDurationMs,
    formatDurationXhYm,
    parseDurationParts,
  };
}

module.exports = {
  createAssemblyDurationCorrection,
  computeAssemblyDurationMs,
  formatDurationXhYm,
  parseDurationParts,
  toMs,
};
