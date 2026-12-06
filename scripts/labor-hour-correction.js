'use strict';

/**
 * Manager-only Correct Labor Hours.
 * Append-only corrections override effective employee labor duration without
 * rewriting session/participant timestamps.
 *
 * Source kinds:
 *   fab_session_employee   → source_id = machine_sessions.id (+ employee_id)
 *   assembly_participant   → source_id = stage_labor_participants.id
 *   dome_participant       → source_id = dome_labor_participants.id
 *   bulkhead_participant   → source_id = bulkhead_labor_participants.id
 */

const SOURCE_KINDS = Object.freeze({
  FAB_SESSION_EMPLOYEE: 'fab_session_employee',
  ASSEMBLY_PARTICIPANT: 'assembly_participant',
  DOME_PARTICIPANT: 'dome_participant',
  BULKHEAD_PARTICIPANT: 'bulkhead_participant',
});

const AREA_LABELS = Object.freeze({
  fab_session_employee: 'FAB',
  assembly_participant: 'Assembly',
  dome_participant: 'Dome Shop',
  bulkhead_participant: 'Bulkhead Shop',
});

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
  const totalMin = Math.round(Math.max(0, Number(ms) || 0) / 60000);
  return `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;
}

/** Whole minutes — UI edits labor at minute resolution; use for optimistic concurrency. */
function durationMinutes(ms) {
  return Math.round(Math.max(0, Number(ms) || 0) / 60000);
}

/**
 * True when two effective durations match at minute granularity.
 * Avoids false stale_record when raw ms (e.g. 261541988) differs from
 * hour/minute reconstruction (261540000) by a few seconds.
 */
function sameEffectiveLabor(aMs, bMs) {
  return durationMinutes(aMs) === durationMinutes(bMs);
}

function workDateFromTs(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const ms = toMs(value);
  return ms != null ? new Date(ms).toISOString().slice(0, 10) : null;
}

function correctionKey(kind, sourceId, employeeId) {
  return `${kind}:${Number(sourceId)}:${Number(employeeId)}`;
}

function parseDurationParts(opts = {}) {
  const hoursRaw = opts.duration_hours != null ? opts.duration_hours : opts.hours;
  const minutesRaw = opts.duration_minutes != null ? opts.duration_minutes : opts.minutes;
  if (hoursRaw == null || hoursRaw === '' || minutesRaw == null || minutesRaw === '') {
    return {
      error: errResult(400, 'validation', 'Enter the corrected labor duration as hours and minutes.'),
    };
  }
  const hours = Number(hoursRaw);
  const minutes = Number(minutesRaw);
  if (!Number.isInteger(hours) || hours < 0) {
    return { error: errResult(400, 'validation', 'Hours must be a non-negative whole number.') };
  }
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 59) {
    return { error: errResult(400, 'validation', 'Minutes must be a whole number from 0 to 59.') };
  }
  const totalMs = hours * 3600000 + minutes * 60000;
  const maxMs = 365 * 24 * 3600000;
  if (totalMs > maxMs) {
    return { error: errResult(400, 'validation', 'Corrected duration cannot exceed 365 days.') };
  }
  return { hours, minutes, totalMs };
}

function createLaborHourCorrection(pool, helpers = {}) {
  const nowIso = helpers.nowIso || (() => new Date().toISOString());

  async function tableReady(client = pool) {
    const { rows } = await client.query(
      `SELECT 1
       FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = 'labor_hour_corrections'
       LIMIT 1`
    );
    return rows.length > 0;
  }

  /**
   * Latest correction per (kind, source_id, employee_id).
   * keys: Array<{ source_kind, source_id, employee_id }>
   */
  async function getLatestCorrectionsMap(keys, client = pool) {
    const map = new Map();
    if (!(await tableReady(client))) return map;
    const list = Array.isArray(keys) ? keys : [];
    const kinds = [];
    const sourceIds = [];
    const employeeIds = [];
    for (const k of list) {
      const kind = String(k.source_kind || '').trim();
      const sid = Number(k.source_id);
      const eid = Number(k.employee_id);
      if (!kind || !Number.isInteger(sid) || sid <= 0 || !Number.isInteger(eid) || eid <= 0) continue;
      kinds.push(kind);
      sourceIds.push(sid);
      employeeIds.push(eid);
    }
    if (!kinds.length) return map;
    const { rows } = await client.query(
      `SELECT DISTINCT ON (c.source_kind, c.source_id, c.employee_id)
          c.id, c.source_kind, c.source_id, c.employee_id,
          c.original_duration_ms, c.previous_effective_duration_ms, c.corrected_duration_ms,
          c.reason, c.corrected_by_name, c.corrected_at
       FROM labor_hour_corrections c
       JOIN UNNEST($1::text[], $2::bigint[], $3::bigint[]) AS q(source_kind, source_id, employee_id)
         ON c.source_kind = q.source_kind
        AND c.source_id = q.source_id
        AND c.employee_id = q.employee_id
       ORDER BY c.source_kind, c.source_id, c.employee_id, c.corrected_at DESC, c.id DESC`,
      [kinds, sourceIds, employeeIds]
    );
    for (const row of rows) {
      map.set(correctionKey(row.source_kind, row.source_id, row.employee_id), row);
    }
    return map;
  }

  function effectiveDurationMs(originalMs, correctionRow) {
    const original = Math.max(0, Number(originalMs) || 0);
    if (!correctionRow) return original;
    const corrected = Number(correctionRow.corrected_duration_ms);
    return Number.isFinite(corrected) && corrected >= 0 ? corrected : original;
  }

  /**
   * Scale a full-session correction into a date-range clipped window.
   * If no correction, returns clippedOriginalMs.
   */
  function effectiveClippedMs(fullOriginalMs, clippedOriginalMs, correctionRow) {
    const full = Math.max(0, Number(fullOriginalMs) || 0);
    const clipped = Math.max(0, Number(clippedOriginalMs) || 0);
    if (!correctionRow) return clipped;
    const corrected = effectiveDurationMs(full, correctionRow);
    if (full <= 0) return corrected;
    if (clipped >= full) return corrected;
    return Math.round(corrected * (clipped / full));
  }

  function mapRecord(row) {
    const originalMs = Math.max(0, Number(row.original_duration_ms) || 0);
    const effectiveMs = Math.max(0, Number(row.effective_duration_ms) || 0);
    const corrected = row.has_correction === true || row.correction_id != null;
    return {
      record_key: correctionKey(row.source_kind, row.source_id, row.employee_id),
      source_kind: row.source_kind,
      source_id: Number(row.source_id),
      employee_id: Number(row.employee_id),
      employee_code: row.employee_code || null,
      employee_name: row.employee_name || null,
      production_area: row.production_area || AREA_LABELS[row.source_kind] || row.source_kind,
      product_type: row.product_type || null,
      product_id: row.product_id != null ? Number(row.product_id) : null,
      product_number: row.product_number || null,
      activity_code: row.activity_code || null,
      activity_name: row.activity_name || null,
      work_date: row.work_date || null,
      work_started_at: row.work_started_at || null,
      work_ended_at: row.work_ended_at || null,
      session_status: row.session_status || null,
      is_running: row.is_running === true,
      eligible: row.is_running !== true,
      original_duration_ms: originalMs,
      original_duration_display: formatDurationXhYm(originalMs),
      effective_duration_ms: effectiveMs,
      effective_duration_display: formatDurationXhYm(effectiveMs),
      has_correction: corrected,
      correction_id: row.correction_id != null ? Number(row.correction_id) : null,
      corrected_at: row.corrected_at || null,
    };
  }

  async function attachLatestFlags(records) {
    if (!records.length) return records;
    const corrMap = await getLatestCorrectionsMap(
      records.map((r) => ({
        source_kind: r.source_kind,
        source_id: r.source_id,
        employee_id: r.employee_id,
      }))
    );
    return records.map((r) => {
      const corr = corrMap.get(correctionKey(r.source_kind, r.source_id, r.employee_id));
      const originalMs = Math.max(0, Number(r.original_duration_ms) || 0);
      const effectiveMs = effectiveDurationMs(originalMs, corr);
      return mapRecord({
        ...r,
        original_duration_ms: originalMs,
        effective_duration_ms: effectiveMs,
        has_correction: Boolean(corr),
        correction_id: corr ? corr.id : null,
        corrected_at: corr ? corr.corrected_at : null,
      });
    });
  }

  function participantDurationMs(joinedAt, leftAt, sessionStatus, sessionEndedAt, closeMs = Date.now()) {
    const start = toMs(joinedAt);
    if (start == null) return 0;
    let end = toMs(leftAt);
    if (end == null) {
      const st = String(sessionStatus || '').toLowerCase();
      end = st === 'active' || st === 'running' ? closeMs : toMs(sessionEndedAt) || closeMs;
    }
    return end > start ? end - start : 0;
  }

  async function listDomeParticipantRecords({ employeeId = null, productNumber = null, fromIso = null, toIso = null } = {}) {
    const closeMs = Date.now();
    const params = [];
    const where = [`d.deleted_at IS NULL`];
    if (employeeId != null) {
      params.push(Number(employeeId));
      where.push(`p.employee_id = $${params.length}`);
    }
    if (productNumber) {
      params.push(String(productNumber).trim());
      where.push(`UPPER(TRIM(d.dome_number)) = UPPER(TRIM($${params.length}))`);
    }
    if (fromIso) {
      params.push(fromIso);
      where.push(`COALESCE(p.left_at, s.ended_at, NOW()) >= $${params.length}::timestamptz`);
    }
    if (toIso) {
      params.push(toIso);
      where.push(`p.joined_at <= $${params.length}::timestamptz`);
    }
    const { rows } = await pool.query(
      `SELECT p.id AS source_id, p.employee_id, e.code AS employee_code, COALESCE(p.employee_name, e.name) AS employee_name,
              p.joined_at AS work_started_at, p.left_at, s.status AS session_status, s.ended_at,
              d.id AS product_id, d.dome_number AS product_number,
              (p.left_at IS NULL AND LOWER(TRIM(COALESCE(s.status,''))) = 'active') AS is_running
       FROM dome_labor_participants p
       JOIN dome_labor_sessions s ON s.id = p.session_id
       JOIN domes d ON d.id = s.dome_id
       LEFT JOIN employees e ON e.id = p.employee_id
       WHERE ${where.join(' AND ')}
       ORDER BY p.joined_at DESC, p.id DESC
       LIMIT 300`,
      params
    );
    return rows.map((r) => {
      const originalMs = participantDurationMs(r.work_started_at, r.left_at, r.session_status, r.ended_at, closeMs);
      return {
        source_kind: SOURCE_KINDS.DOME_PARTICIPANT,
        source_id: Number(r.source_id),
        employee_id: Number(r.employee_id),
        employee_code: r.employee_code,
        employee_name: r.employee_name,
        production_area: 'Dome Shop',
        product_type: 'dome',
        product_id: Number(r.product_id),
        product_number: r.product_number,
        activity_code: 'DOME_CREATE',
        activity_name: 'Create Dome',
        work_date: workDateFromTs(r.work_started_at),
        work_started_at: r.work_started_at,
        work_ended_at: r.left_at || r.ended_at || null,
        session_status: r.session_status,
        is_running: r.is_running === true,
        original_duration_ms: originalMs,
      };
    });
  }

  async function listBulkheadParticipantRecords({ employeeId = null, productNumber = null, fromIso = null, toIso = null } = {}) {
    const closeMs = Date.now();
    const params = [];
    const where = [`b.deleted_at IS NULL`];
    if (employeeId != null) {
      params.push(Number(employeeId));
      where.push(`p.employee_id = $${params.length}`);
    }
    if (productNumber) {
      params.push(String(productNumber).trim());
      where.push(`UPPER(TRIM(b.bulkhead_number)) = UPPER(TRIM($${params.length}))`);
    }
    if (fromIso) {
      params.push(fromIso);
      where.push(`COALESCE(p.left_at, s.ended_at, NOW()) >= $${params.length}::timestamptz`);
    }
    if (toIso) {
      params.push(toIso);
      where.push(`p.joined_at <= $${params.length}::timestamptz`);
    }
    const { rows } = await pool.query(
      `SELECT p.id AS source_id, p.employee_id, e.code AS employee_code, COALESCE(p.employee_name, e.name) AS employee_name,
              p.joined_at AS work_started_at, p.left_at, s.status AS session_status, s.ended_at,
              b.id AS product_id, b.bulkhead_number AS product_number,
              (p.left_at IS NULL AND LOWER(TRIM(COALESCE(s.status,''))) = 'active') AS is_running
       FROM bulkhead_labor_participants p
       JOIN bulkhead_labor_sessions s ON s.id = p.session_id
       JOIN bulkheads b ON b.id = s.bulkhead_id
       LEFT JOIN employees e ON e.id = p.employee_id
       WHERE ${where.join(' AND ')}
       ORDER BY p.joined_at DESC, p.id DESC
       LIMIT 300`,
      params
    );
    return rows.map((r) => {
      const originalMs = participantDurationMs(r.work_started_at, r.left_at, r.session_status, r.ended_at, closeMs);
      return {
        source_kind: SOURCE_KINDS.BULKHEAD_PARTICIPANT,
        source_id: Number(r.source_id),
        employee_id: Number(r.employee_id),
        employee_code: r.employee_code,
        employee_name: r.employee_name,
        production_area: 'Bulkhead Shop',
        product_type: 'bulkhead',
        product_id: Number(r.product_id),
        product_number: r.product_number,
        activity_code: 'BULKHEAD_CREATE',
        activity_name: 'Create Bulkhead',
        work_date: workDateFromTs(r.work_started_at),
        work_started_at: r.work_started_at,
        work_ended_at: r.left_at || r.ended_at || null,
        session_status: r.session_status,
        is_running: r.is_running === true,
        original_duration_ms: originalMs,
      };
    });
  }

  async function listAssemblyParticipantRecords({ employeeId = null, productNumber = null, fromIso = null, toIso = null } = {}) {
    const closeMs = Date.now();
    const params = [];
    const where = [
      `t.deleted_at IS NULL`,
      `UPPER(TRIM(COALESCE(s.stage,''))) IN ('ASSEMBLY','CORRECTION')`,
    ];
    if (employeeId != null) {
      params.push(Number(employeeId));
      where.push(`p.employee_id = $${params.length}`);
    }
    if (productNumber) {
      params.push(String(productNumber).trim());
      where.push(`UPPER(TRIM(t.tank_number)) = UPPER(TRIM($${params.length}))`);
    }
    if (fromIso) {
      params.push(fromIso);
      where.push(`COALESCE(p.left_at, s.ended_at, NOW()) >= $${params.length}::timestamptz`);
    }
    if (toIso) {
      params.push(toIso);
      where.push(`p.joined_at <= $${params.length}::timestamptz`);
    }
    const { rows } = await pool.query(
      `SELECT p.id AS source_id, p.employee_id, e.code AS employee_code, COALESCE(p.employee_name, e.name) AS employee_name,
              p.joined_at AS work_started_at, p.left_at, s.status AS session_status, s.ended_at, s.stage,
              t.id AS product_id, t.tank_number AS product_number,
              (p.left_at IS NULL AND LOWER(TRIM(COALESCE(s.status,''))) = 'active') AS is_running
       FROM stage_labor_participants p
       JOIN stage_labor_sessions s ON s.id = p.session_id
       JOIN tanks t ON t.id = s.tank_id
       LEFT JOIN employees e ON e.id = p.employee_id
       WHERE ${where.join(' AND ')}
       ORDER BY p.joined_at DESC, p.id DESC
       LIMIT 300`,
      params
    );
    return rows.map((r) => {
      const originalMs = participantDurationMs(r.work_started_at, r.left_at, r.session_status, r.ended_at, closeMs);
      const stage = String(r.stage || '').toUpperCase();
      return {
        source_kind: SOURCE_KINDS.ASSEMBLY_PARTICIPANT,
        source_id: Number(r.source_id),
        employee_id: Number(r.employee_id),
        employee_code: r.employee_code,
        employee_name: r.employee_name,
        production_area: 'Assembly',
        product_type: 'tank',
        product_id: Number(r.product_id),
        product_number: r.product_number,
        activity_code: stage,
        activity_name: stage === 'CORRECTION' ? 'Correction' : 'Assembly',
        work_date: workDateFromTs(r.work_started_at),
        work_started_at: r.work_started_at,
        work_ended_at: r.left_at || r.ended_at || null,
        session_status: r.session_status,
        is_running: r.is_running === true,
        original_duration_ms: originalMs,
      };
    });
  }

  function fabSessionEndIso(row, closeIso) {
    if (row.finished_at) return row.finished_at;
    if (row.status === 'stopped' && row.stopped_at) return row.stopped_at;
    if (row.status === 'running') return closeIso;
    return row.stopped_at || row.finished_at || closeIso;
  }

  async function listFabSessionEmployeeRecords({
    employeeId = null,
    productNumber = null,
    pieceNumber = null,
    sessionId = null,
    fromIso = null,
    toIso = null,
  } = {}) {
    const canon = require('./canonical-fab-labor');
    const closeMs = Date.now();
    const params = [];
    const where = [`t.deleted_at IS NULL`, `UPPER(TRIM(COALESCE(ms.activity_code,''))) <> 'PART_COMPLETE'`];
    if (productNumber) {
      params.push(String(productNumber).trim());
      where.push(`UPPER(TRIM(t.tank_number)) = UPPER(TRIM($${params.length}))`);
    }
    if (pieceNumber != null && Number.isFinite(Number(pieceNumber))) {
      params.push(Number(pieceNumber));
      where.push(`COALESCE(ms.piece_number, 1) = $${params.length}`);
    }
    if (sessionId != null && Number.isFinite(Number(sessionId))) {
      params.push(Number(sessionId));
      where.push(`ms.id = $${params.length}`);
    }
    if (fromIso) {
      params.push(fromIso);
      where.push(`COALESCE(ms.finished_at, ms.stopped_at, NOW()) >= $${params.length}::timestamptz`);
    }
    if (toIso) {
      params.push(toIso);
      where.push(`ms.started_at <= $${params.length}::timestamptz`);
    }
    if (employeeId != null) {
      params.push(Number(employeeId));
      const eidParam = `$${params.length}`;
      const fabOk = await require('./fab-workflow-compat').createFabWorkflowCompat(pool).fabWorkersTableExists(pool);
      where.push(
        `(${
          fabOk
            ? `EXISTS (SELECT 1 FROM fab_tank_workers w WHERE w.tank_id = ms.tank_id AND w.machine_id = ms.machine_id AND w.piece_number = COALESCE(ms.piece_number, 1) AND w.employee_id = ${eidParam}) OR `
            : ''
        }EXISTS (SELECT 1 FROM employee_team_memberships m WHERE m.team_id = ms.team_id AND m.employee_id = ${eidParam}) OR EXISTS (SELECT 1 FROM session_team_members stm WHERE stm.session_id = ms.id AND stm.employee_id = ${eidParam}))`
      );
    }

    const { rows: sessions } = await pool.query(
      `SELECT ms.id, ms.id AS source_id, ms.machine_id, ms.team_id, ms.tank_id,
              ms.started_at, ms.finished_at, ms.stopped_at, ms.resumed_at, ms.status,
              ms.status AS session_status, ms.activity_code, ms.activity_name, ms.piece_number,
              t.id AS product_id, t.tank_number AS product_number,
              tm.name AS team_name, tm.barcode AS team_barcode
       FROM machine_sessions ms
       JOIN tanks t ON t.id = ms.tank_id
       JOIN teams tm ON tm.id = ms.team_id
       WHERE ${where.join(' AND ')}
       ORDER BY ms.started_at DESC, ms.id DESC
       LIMIT 350`,
      params
    );
    if (!sessions.length) return [];

    const context = await canon.preloadSessionLaborContext(pool, sessions, {
      employeeId: employeeId != null ? Number(employeeId) : null,
    });
    const out = [];
    for (const r of sessions) {
      const pauses = context.pausesMap.get(Number(r.id)) || [];
      const downtimes = canon.filterDowntimesForSession(r, context.downtimesByTank.get(Number(r.tank_id)));
      const segs = canon.computeSessionActiveSegments(r, { pauses, downtimes, closeMs });
      if (!segs.activeIntervals.length) continue;

      const empEntries = canon.computeWorkerSessionIntervals(r, segs, context, {
        employeeId: employeeId != null ? Number(employeeId) : null,
        closeMs,
      });
      const isRunning = String(r.session_status || '').toLowerCase() === 'running';
      for (const emp of empEntries) {
        const durMs = canon.mergeIntervalsMs(emp.clippedIntervals);
        if (durMs <= 0) continue;
        const sortedIvs = [...emp.clippedIntervals].sort((a, b) => a.start - b.start || a.end - b.end);
        const firstStart = sortedIvs[0].start;
        const lastEnd = sortedIvs[sortedIvs.length - 1].end;
        out.push({
          source_kind: SOURCE_KINDS.FAB_SESSION_EMPLOYEE,
          source_id: Number(r.id),
          employee_id: Number(emp.employee_id),
          employee_code: emp.employee_code,
          employee_name: emp.employee_name,
          production_area: 'FAB',
          product_type: 'tank',
          product_id: Number(r.product_id),
          product_number: r.product_number,
          activity_code: r.activity_code || null,
          activity_name: r.activity_name || r.activity_code || null,
          work_date: workDateFromTs(r.started_at),
          work_started_at: new Date(firstStart).toISOString(),
          work_ended_at: isRunning ? null : new Date(lastEnd).toISOString(),
          session_status: r.session_status,
          is_running: isRunning,
          original_duration_ms: durMs,
          piece_number: r.piece_number != null ? Number(r.piece_number) : null,
        });
      }
    }
    return out.slice(0, 300);
  }

  async function searchEmployees(query, limit = 25) {
    const q = String(query || '').trim();
    if (q.length < 1) return [];
    const { rows } = await pool.query(
      `SELECT id, code, name
       FROM employees
       WHERE is_active = 1
         AND (name ILIKE $1 OR code ILIKE $1)
       ORDER BY name ASC
       LIMIT $2`,
      [`%${q}%`, Math.min(50, Math.max(1, Number(limit) || 25))]
    );
    return rows.map((r) => ({ id: Number(r.id), code: r.code, name: r.name }));
  }

  async function listRecordsByEmployee(employeeId, opts = {}) {
    const eid = Number(employeeId);
    if (!Number.isInteger(eid) || eid <= 0) {
      return errResult(400, 'validation', 'Select an employee.');
    }
    const fromIso = opts.from || opts.from_iso || null;
    const toIso = opts.to || opts.to_iso || null;
    const area = String(opts.area || opts.production_area || '').toLowerCase();
    const chunks = [];
    if (!area || area === 'fab' || area === 'all') {
      chunks.push(...(await listFabSessionEmployeeRecords({ employeeId: eid, fromIso, toIso })));
    }
    if (!area || area === 'dome' || area === 'dome shop' || area === 'all') {
      chunks.push(...(await listDomeParticipantRecords({ employeeId: eid, fromIso, toIso })));
    }
    if (!area || area === 'bulkhead' || area === 'bulkhead shop' || area === 'all') {
      chunks.push(...(await listBulkheadParticipantRecords({ employeeId: eid, fromIso, toIso })));
    }
    if (!area || area === 'assembly' || area === 'all') {
      chunks.push(...(await listAssemblyParticipantRecords({ employeeId: eid, fromIso, toIso })));
    }
    chunks.sort((a, b) => String(b.work_started_at || '').localeCompare(String(a.work_started_at || '')));
    const records = await attachLatestFlags(chunks);
    return okResult({ mode: 'employee', employee_id: eid, records });
  }

  async function listRecordsByProduct(opts = {}) {
    const area = String(opts.area || opts.production_area || '').trim().toLowerCase();
    const productNumber = String(opts.product_number || opts.query || '').trim();
    if (!productNumber) return errResult(400, 'validation', 'Enter a product number.');
    const fromIso = opts.from || opts.from_iso || null;
    const toIso = opts.to || opts.to_iso || null;
    const pieceNumber = opts.piece_number != null ? opts.piece_number : opts.pieceNumber;
    const sessionId = opts.session_id != null ? opts.session_id : opts.sessionId;
    let chunks = [];
    if (area === 'fab' || area === 'tank' || area === 'fab / tank') {
      chunks = await listFabSessionEmployeeRecords({
        productNumber,
        pieceNumber,
        sessionId,
        fromIso,
        toIso,
      });
    } else if (area === 'dome' || area === 'dome shop') {
      chunks = await listDomeParticipantRecords({ productNumber, fromIso, toIso });
    } else if (area === 'bulkhead' || area === 'bulkhead shop') {
      chunks = await listBulkheadParticipantRecords({ productNumber, fromIso, toIso });
    } else if (area === 'assembly') {
      chunks = await listAssemblyParticipantRecords({ productNumber, fromIso, toIso });
    } else {
      return errResult(
        400,
        'validation',
        'Select a production area: FAB / Tank, Dome Shop, Bulkhead Shop, or Assembly.'
      );
    }
    chunks.sort((a, b) => String(b.work_started_at || '').localeCompare(String(a.work_started_at || '')));
    const records = await attachLatestFlags(chunks);
    return okResult({
      mode: 'product',
      area,
      product_number: productNumber,
      records,
    });
  }

  async function loadSourceRecord(sourceKind, sourceId, employeeId) {
    const kind = String(sourceKind || '').trim();
    const sid = Number(sourceId);
    const eid = Number(employeeId);
    if (!Number.isInteger(sid) || sid <= 0 || !Number.isInteger(eid) || eid <= 0) {
      return { error: errResult(400, 'validation', 'Invalid labor record selection.') };
    }
    let list = [];
    if (kind === SOURCE_KINDS.DOME_PARTICIPANT) {
      list = await listDomeParticipantRecords({ employeeId: eid });
      list = list.filter((r) => Number(r.source_id) === sid);
    } else if (kind === SOURCE_KINDS.BULKHEAD_PARTICIPANT) {
      list = await listBulkheadParticipantRecords({ employeeId: eid });
      list = list.filter((r) => Number(r.source_id) === sid);
    } else if (kind === SOURCE_KINDS.ASSEMBLY_PARTICIPANT) {
      list = await listAssemblyParticipantRecords({ employeeId: eid });
      list = list.filter((r) => Number(r.source_id) === sid);
    } else if (kind === SOURCE_KINDS.FAB_SESSION_EMPLOYEE) {
      list = await listFabSessionEmployeeRecords({ employeeId: eid });
      list = list.filter((r) => Number(r.source_id) === sid && Number(r.employee_id) === eid);
    } else {
      return { error: errResult(400, 'validation', 'Unknown labor record type.') };
    }
    if (!list.length) {
      return { error: errResult(404, 'not_found', 'Labor record not found for that employee.') };
    }
    const [record] = await attachLatestFlags(list);
    return { record };
  }

  async function listCorrectionHistory(sourceKind, sourceId, employeeId) {
    if (!(await tableReady())) return okResult({ corrections: [] });
    const { rows } = await pool.query(
      `SELECT id, source_kind, source_id, employee_id, production_area, product_number, activity_name,
              original_duration_ms, previous_effective_duration_ms, corrected_duration_ms,
              reason, corrected_by_name, corrected_at
       FROM labor_hour_corrections
       WHERE source_kind = $1 AND source_id = $2 AND employee_id = $3
       ORDER BY corrected_at DESC, id DESC
       LIMIT 100`,
      [String(sourceKind), Number(sourceId), Number(employeeId)]
    );
    return okResult({
      corrections: rows.map((r) => ({
        id: Number(r.id),
        source_kind: r.source_kind,
        source_id: Number(r.source_id),
        employee_id: Number(r.employee_id),
        production_area: r.production_area,
        product_number: r.product_number,
        activity_name: r.activity_name,
        original_duration_ms: Number(r.original_duration_ms),
        original_duration_display: formatDurationXhYm(r.original_duration_ms),
        previous_effective_duration_ms: Number(r.previous_effective_duration_ms),
        previous_effective_duration_display: formatDurationXhYm(r.previous_effective_duration_ms),
        corrected_duration_ms: Number(r.corrected_duration_ms),
        corrected_duration_display: formatDurationXhYm(r.corrected_duration_ms),
        reason: r.reason,
        corrected_by_name: r.corrected_by_name,
        corrected_at: r.corrected_at,
      })),
    });
  }

  async function correctLaborHours(body = {}, editor = {}) {
    if (!(await tableReady())) {
      return errResult(
        503,
        'schema_missing',
        'Labor hour corrections table is not ready. Restart the local server so schema migrate can create it.'
      );
    }
    const sourceKind = String(body.source_kind || '').trim();
    const sourceId = Number(body.source_id);
    const employeeId = Number(body.employee_id);
    const reason = String(body.reason || '').trim();
    if (!reason || reason.length < 3) {
      return errResult(400, 'reason_required', 'Enter a reason for the correction (at least 3 characters).');
    }
    const parsed = parseDurationParts(body);
    if (parsed.error) return parsed.error;
    const { hours, minutes, totalMs } = parsed;

    const loaded = await loadSourceRecord(sourceKind, sourceId, employeeId);
    if (loaded.error) return loaded.error;
    const record = loaded.record;

    if (record.is_running) {
      return errResult(
        409,
        'session_running',
        'This labor session is still Running. Finish it with the existing workflow first, then correct the hours. Automatic session close is not performed.',
        { record }
      );
    }
    if (!record.eligible) {
      return errResult(409, 'not_eligible', 'This labor record cannot be corrected in its current state.', {
        record,
      });
    }

    const expected =
      body.expected_effective_ms != null ? Number(body.expected_effective_ms) : Number(record.effective_duration_ms);
    // Compare at minute resolution (manager UI is hours+minutes). Raw ms from the
    // work-history list can differ from hour/minute reconstruction by a few seconds
    // (e.g. 72h 39m 1.988s → 261541988 vs 261540000), which previously tripped the
    // 1-second stale check even though nothing changed.
    if (Number.isFinite(expected) && !sameEffectiveLabor(expected, record.effective_duration_ms)) {
      return errResult(
        409,
        'stale_record',
        'This labor record changed since you opened it (possibly another correction). Refresh and try again.',
        { record }
      );
    }
    if (sameEffectiveLabor(record.effective_duration_ms, totalMs)) {
      return errResult(400, 'no_change', 'Corrected duration matches the current effective labor hours.');
    }

    const firstOriginal =
      record.has_correction && record.correction_id
        ? (
            await pool.query(
              `SELECT original_duration_ms FROM labor_hour_corrections WHERE id = $1`,
              [record.correction_id]
            )
          ).rows[0]
        : null;
    const originalMs = firstOriginal
      ? Number(firstOriginal.original_duration_ms)
      : Number(record.original_duration_ms);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Lock employee row to serialize concurrent corrections for the same person.
      await client.query(`SELECT id FROM employees WHERE id = $1 FOR UPDATE`, [employeeId]);
      const latest = await getLatestCorrectionsMap(
        [{ source_kind: sourceKind, source_id: sourceId, employee_id: employeeId }],
        client
      );
      const currentCorr = latest.get(correctionKey(sourceKind, sourceId, employeeId));
      const currentEffective = effectiveDurationMs(originalMs, currentCorr);
      if (!sameEffectiveLabor(currentEffective, record.effective_duration_ms)) {
        await client.query('ROLLBACK');
        return errResult(
          409,
          'stale_record',
          'Another correction was saved while you were editing. Refresh and try again.'
        );
      }

      const { rows } = await client.query(
        `INSERT INTO labor_hour_corrections
           (source_kind, source_id, employee_id, production_area, product_type, product_id, product_number,
            activity_code, activity_name, work_date,
            original_duration_ms, previous_effective_duration_ms, corrected_duration_ms,
            reason, corrected_by_user_id, corrected_by_name, corrected_at, details)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11,$12,$13,$14,$15,$16,$17::timestamptz,$18::jsonb)
         RETURNING id, corrected_at`,
        [
          sourceKind,
          sourceId,
          employeeId,
          record.production_area,
          record.product_type,
          record.product_id,
          record.product_number,
          record.activity_code,
          record.activity_name,
          record.work_date,
          originalMs,
          currentEffective,
          totalMs,
          reason.slice(0, 2000),
          editor && editor.user_id != null ? Number(editor.user_id) : null,
          editor && editor.name ? String(editor.name).slice(0, 200) : null,
          nowIso(),
          JSON.stringify({
            requested_hours: hours,
            requested_minutes: minutes,
            session_status: record.session_status,
            work_started_at: record.work_started_at,
            work_ended_at: record.work_ended_at,
            note: 'Session timestamps were not modified. Effective labor uses this correction.',
          }),
        ]
      );
      await client.query('COMMIT');
      return okResult({
        action: 'labor_hour_correction',
        correction_id: Number(rows[0].id),
        corrected_at: rows[0].corrected_at,
        source_kind: sourceKind,
        source_id: sourceId,
        employee_id: employeeId,
        employee_name: record.employee_name,
        production_area: record.production_area,
        product_number: record.product_number,
        activity_name: record.activity_name,
        original_duration_ms: originalMs,
        original_duration_display: formatDurationXhYm(originalMs),
        previous_effective_duration_ms: currentEffective,
        previous_effective_duration_display: formatDurationXhYm(currentEffective),
        corrected_duration_ms: totalMs,
        corrected_duration_display: formatDurationXhYm(totalMs),
        difference_ms: totalMs - currentEffective,
        difference_display: formatDurationXhYm(Math.abs(totalMs - currentEffective)),
        difference_sign: totalMs - currentEffective >= 0 ? '+' : '-',
        requested_hours: hours,
        requested_minutes: minutes,
        message: 'Labor hours corrected. Reports will use the new effective duration. Session timestamps were preserved.',
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  return {
    SOURCE_KINDS,
    AREA_LABELS,
    tableReady,
    formatDurationXhYm,
    durationMinutes,
    sameEffectiveLabor,
    correctionKey,
    getLatestCorrectionsMap,
    effectiveDurationMs,
    effectiveClippedMs,
    searchEmployees,
    listRecordsByEmployee,
    listRecordsByProduct,
    loadSourceRecord,
    listCorrectionHistory,
    correctLaborHours,
  };
}

module.exports = {
  SOURCE_KINDS,
  AREA_LABELS,
  createLaborHourCorrection,
  formatDurationXhYm,
  durationMinutes,
  sameEffectiveLabor,
  correctionKey,
};
