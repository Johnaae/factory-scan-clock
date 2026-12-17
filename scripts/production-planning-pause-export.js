'use strict';

/**
 * Detailed pause reasons CSV (read-only).
 * One row per identifiable pause or downtime event.
 * Pause duration is not employee labor time.
 *
 * schema_version production_pause_export_v1.0
 */

const SCHEMA_VERSION = 'production_pause_export_v1.0';

const CSV_COLUMNS = Object.freeze([
  'Tank Number',
  'Customer',
  'Model',
  'Department',
  'Piece Number',
  'Piece Count',
  'Piece Label',
  'Machine',
  'Pause Category',
  'Pause Reason',
  'Original Reason Code',
  'Pause Status',
  'Pause Started At',
  'Pause Ended At',
  'Pause Duration Hours',
  'Related Production Activity',
  'Pause Notes',
  'Data Source',
  'Data Review Required',
  'Data Review Flags',
  'Last Updated At',
]);

const FUTURE_AUTOMATION = Object.freeze({
  destinationFolder: 'Daily Production Scans',
  latestFilename: 'production-planning-pauses-latest.csv',
  historicalFilenamePattern: 'history/production-planning-pauses-YYYY-MM-DD.csv',
  automaticExportEnabled: false,
});

const PAUSE_LABELS = Object.freeze({
  break: 'Break',
  lunch: 'Lunch',
  end_shift: 'End Shift',
  downtime: 'Downtime',
  qa_qc: 'QA/QC',
  maintenance: 'Maintenance',
});

const DOWNTIME_LABELS = Object.freeze({
  mold_issue: 'Mold issue',
  material_unavailable: 'Material unavailable',
  equipment_issue: 'Equipment issue',
  quality_inspection: 'Quality inspection',
  waiting_for_cure: 'Waiting for cure',
  other: 'Other',
  material_wait: 'Material wait',
  tooling: 'Tooling',
});

const KNOWN_REASON_CODES = new Set([
  ...Object.keys(PAUSE_LABELS),
  ...Object.keys(DOWNTIME_LABELS),
  'LUNCH',
  'END_SHIFT',
  'BREAK',
  'REMOVE_FROM_ASSEMBLY',
]);

/** Review indicators only. These thresholds do not close pauses or change recorded duration. */
const REVIEW_THRESHOLDS_HOURS = Object.freeze({
  lunch: 2,
  break: 1,
  downtime: 48,
  qa_qc: 48,
  maintenance: 48,
});

function createProductionPlanningPauseExport(pool, deps = {}) {
  const planningExport = deps.planningExport;
  const nowIso = deps.nowIso || (() => new Date().toISOString());
  const reviewThresholds = { ...REVIEW_THRESHOLDS_HOURS, ...(deps.reviewThresholdHours || {}) };

  function norm(v) {
    return String(v == null ? '' : v)
      .trim()
      .toLowerCase();
  }

  function toMs(v) {
    if (v == null || v === '') return null;
    const ms = new Date(v).getTime();
    return Number.isFinite(ms) ? ms : null;
  }

  function isoOrBlank(v) {
    if (!v) return '';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }

  function formatHours2(ms) {
    if (ms == null || !Number.isFinite(Number(ms))) return '';
    const hours = Math.max(0, Number(ms)) / 3600000;
    return (Math.round(hours * 100) / 100).toFixed(2);
  }

  function csvSafeText(v) {
    const txt = String(v == null ? '' : v);
    return /^[=+\-@]/.test(txt) ? `'${txt}` : txt;
  }

  function csvCell(v) {
    const text = csvSafeText(v);
    return `"${String(text).replace(/"/g, '""')}"`;
  }

  function isYyyyMmDd(v) {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
  }

  function normalizeScope(raw) {
    const scope = String(raw || 'date_range').trim().toLowerCase();
    if (scope === 'active' || scope === 'active_snapshot') return 'active_snapshot';
    if (scope === 'recently_completed') return 'recently_completed';
    if (scope === 'hybrid_snapshot') return 'hybrid_snapshot';
    return 'date_range';
  }

  function chicagoBoundaryMs(ymd, endOfDay) {
    const clock = endOfDay ? '23:59:59.999' : '00:00:00.000';
    let utc = Date.parse(`${ymd}T${clock}Z`);
    for (let i = 0; i < 4; i += 1) {
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en-US', {
          timeZone: 'America/Chicago',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hourCycle: 'h23',
        })
          .formatToParts(new Date(utc))
          .map((p) => [p.type, p.value])
      );
      const asUtc = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`);
      const wanted = Date.parse(`${ymd}T${endOfDay ? '23:59:59' : '00:00:00'}Z`);
      utc += wanted - asUtc;
    }
    return endOfDay ? utc + 999 : utc;
  }

  function categoryFor(reason) {
    const key = norm(reason);
    if (key === 'break' || key === 'lunch' || key === 'end_shift') return 'SCHEDULED';
    if (key === 'downtime') return 'DOWNTIME';
    if (key === 'qa_qc') return 'QUALITY';
    if (key === 'maintenance') return 'MAINTENANCE';
    if (key === 'remove_from_assembly') return 'SCHEDULED';
    return 'UNKNOWN';
  }

  function labelFor(reason, downtimeCode) {
    const code = String(downtimeCode || '').trim();
    if (code) {
      const mapped = DOWNTIME_LABELS[norm(code)];
      return mapped || code;
    }
    const key = norm(reason);
    if (!key) return 'UNKNOWN';
    return PAUSE_LABELS[key] || String(reason);
  }

  function departmentForSession(session, machine) {
    const workflow = norm(machine && machine.workflow);
    const activity = String((session && session.activity_code) || '').toUpperCase();
    if (workflow === 'assembly_testing') return 'Assembly';
    if (workflow === 'qa_testing') return 'Testing';
    if (workflow === 'dome') return 'Dome Shop';
    if (activity === 'DOME_INSTALL') return 'FAB';
    return 'FAB';
  }

  function pieceFields(tank, pieceNumber, reliable) {
    const pieceCount = Math.max(1, Number(tank.piece_count) || 1);
    if (!reliable || pieceNumber == null || pieceNumber === '') {
      return { piece_number: '', piece_count: String(pieceCount), piece_label: '', missing: true };
    }
    const n = Number(pieceNumber);
    if (!Number.isInteger(n) || n < 1) {
      return { piece_number: '', piece_count: String(pieceCount), piece_label: '', missing: true };
    }
    return {
      piece_number: String(n),
      piece_count: String(pieceCount),
      piece_label: `Piece ${n} of ${pieceCount}`,
      missing: false,
    };
  }

  function resolveSessionPiece(session, tank, piecesById) {
    const pieceCount = Math.max(1, Number(tank.piece_count) || 1);
    if (session && session.piece_id != null && piecesById.has(Number(session.piece_id))) {
      return { number: Number(piecesById.get(Number(session.piece_id)).piece_number), reliable: true };
    }
    if (session && session.piece_number != null && String(session.piece_number).trim() !== '') {
      const n = Number(session.piece_number);
      if (Number.isInteger(n) && n >= 1 && n <= 8) return { number: n, reliable: true };
    }
    if (pieceCount === 1) return { number: 1, reliable: true };
    return { number: null, reliable: false };
  }

  function durationFor(event, snapshotMs) {
    const flags = new Set();
    const startMs = toMs(event.started_at);
    const endMs = event.ended_at ? toMs(event.ended_at) : null;
    if (event.started_at && startMs == null) flags.add('INCONSISTENT_TIMESTAMPS');
    if (event.ended_at && endMs == null) flags.add('INCONSISTENT_TIMESTAMPS');
    if (startMs == null) {
      flags.add('MISSING_PAUSE_START');
      return { status: 'UNKNOWN', duration: '', ended: isoOrBlank(event.ended_at), flags };
    }
    if (endMs != null && endMs < startMs) {
      flags.add('INCONSISTENT_TIMESTAMPS');
      return { status: 'UNKNOWN', duration: '', ended: isoOrBlank(event.ended_at), flags };
    }
    if (endMs != null) {
      let ms = endMs - startMs;
      if (event.duration_ms != null && Number.isFinite(Number(event.duration_ms)) && Number(event.duration_ms) >= 0) {
        const recorded = Number(event.duration_ms);
        if (Math.abs(recorded - ms) <= 2000) ms = recorded;
      }
      return { status: 'RESOLVED', duration: formatHours2(ms), ended: isoOrBlank(event.ended_at), flags };
    }
    if (event.confirmedOpen) {
      return { status: 'OPEN', duration: formatHours2(Math.max(0, snapshotMs - startMs)), ended: '', flags };
    }
    flags.add('MISSING_PAUSE_END');
    flags.add('INCOMPLETE_HISTORICAL_DATA');
    return { status: 'UNKNOWN', duration: '', ended: '', flags };
  }

  function reviewKey(base) {
    const code = norm(base.original_reason_code);
    const label = String(base.pause_reason || '');
    if (code === 'lunch' || label === 'Lunch') return 'lunch';
    if (code === 'break' || label === 'Break') return 'break';
    if (base.pause_category === 'DOWNTIME') return 'downtime';
    if (code === 'qa_qc' || label === 'QA/QC') return 'qa_qc';
    if (code === 'maintenance' || label === 'Maintenance') return 'maintenance';
    return '';
  }

  function applyDurationReview(base, timing, flags) {
    if (timing.duration === '' || timing.duration == null) return;
    const hours = Number(timing.duration);
    const key = reviewKey(base);
    const limit = key ? Number(reviewThresholds[key]) : NaN;
    if (!Number.isFinite(hours) || !Number.isFinite(limit) || hours <= limit) return;
    flags.add('LONG_PAUSE_DURATION');
    if (timing.status === 'OPEN') flags.add('STALE_OPEN_PAUSE');
  }

  function endShiftTerminationTiming(reason, endedAt, startedAt, timing) {
    if (norm(reason) !== 'end_shift' && String(reason || '').toUpperCase() !== 'END_SHIFT') return timing;
    if (endedAt) return timing;
    if (!startedAt) return timing;
    const flags = new Set(timing.flags || []);
    flags.delete('MISSING_PAUSE_END');
    return { status: 'UNKNOWN', duration: '', ended: '', flags };
  }

  function finishRow(base, timing) {
    const flags = new Set([...(base.flags || []), ...timing.flags]);
    applyDurationReview(base, timing, flags);
    if (!base.original_reason_code) flags.add('UNKNOWN_PAUSE_REASON');
    else if (!KNOWN_REASON_CODES.has(base.original_reason_code) && !KNOWN_REASON_CODES.has(norm(base.original_reason_code))) {
      flags.add('UNKNOWN_PAUSE_REASON');
    }
    const flagList = [...flags].sort();
    return {
      ...base,
      pause_status: timing.status,
      pause_started_at: isoOrBlank(base.pause_started_at),
      pause_ended_at: timing.ended,
      pause_duration_hours: timing.duration,
      data_review_required: flagList.length ? 'TRUE' : 'FALSE',
      data_review_flags: flagList.join('|'),
      _sort_start: toMs(base.pause_started_at) || 0,
      _sort_id: base._sort_id || 0,
    };
  }

  async function loadByTank(sql, tankIds) {
    if (!tankIds.length) return [];
    const { rows } = await pool.query(sql, [tankIds]);
    return rows;
  }

  async function buildReport(options = {}) {
    if (!planningExport || typeof planningExport.buildReport !== 'function') {
      return {
        ok: false,
        status: 500,
        body: { ok: false, error: 'missing_dependencies', message: 'Planning export dependency is unavailable.' },
      };
    }
    const scope = normalizeScope(options.scope);
    const startDate = String(options.startDate || '').trim();
    const endDate = String(options.endDate || '').trim();
    if (!isYyyyMmDd(startDate) || !isYyyyMmDd(endDate)) {
      return { ok: false, status: 400, body: { ok: false, error: 'invalid_date', message: 'start and end must be YYYY-MM-DD.' } };
    }
    if (endDate < startDate) {
      return {
        ok: false,
        status: 400,
        body: { ok: false, error: 'invalid_range', message: 'end must be greater than or equal to start.' },
      };
    }

    // Phase 4.1: optional shared tank report keeps package files on one eligible population.
    const tankReport =
      options.tankReport && options.tankReport.ok
        ? options.tankReport
        : await planningExport.buildReport({ startDate, endDate, scope });
    if (!tankReport.ok) return tankReport;
    const tankRows = (tankReport.body && tankReport.body.rows) || [];
    const tankIds = tankRows.map((r) => Number(r._meta && r._meta.tank_id)).filter((n) => Number.isInteger(n) && n > 0);
    const snapshotMs = Date.now();
    const emptyBody = {
      ok: true,
      report: 'production_planning_pause_export',
      schema_version: SCHEMA_VERSION,
      scope,
      start_date: startDate,
      end_date: endDate,
      timezone: 'America/Chicago',
      columns: CSV_COLUMNS.slice(),
      rows: [],
      tank_numbers: tankRows.map((r) => r.tank_number),
      generated_at: nowIso(),
      duration_note:
        'Pause duration is the full recorded event duration as of the export snapshot, not the portion inside the selected date range. Pause duration is not employee labor time.',
    };
    if (!tankIds.length) return { ok: true, status: 200, body: emptyBody };

    const tanks = await loadByTank(
      `SELECT id, tank_number, customer, model, piece_count, status, updated_at, deleted_at
       FROM tanks
       WHERE id = ANY($1::bigint[]) AND deleted_at IS NULL`,
      tankIds
    );
    const tankById = new Map(tanks.map((t) => [Number(t.id), t]));
    const pieces = await loadByTank(
      `SELECT id, tank_id, piece_number FROM tank_pieces WHERE tank_id = ANY($1::bigint[])`,
      tankIds
    );
    const piecesById = new Map(pieces.map((p) => [Number(p.id), p]));
    const sessions = await loadByTank(
      `SELECT ms.*, m.name AS machine_name, m.workflow AS machine_workflow
       FROM machine_sessions ms
       LEFT JOIN machines m ON m.id = ms.machine_id
       WHERE ms.tank_id = ANY($1::bigint[])
       ORDER BY ms.id`,
      tankIds
    );
    const sessionById = new Map(sessions.map((s) => [Number(s.id), s]));
    const sessionIds = sessions.map((s) => Number(s.id));
    const pauses = sessionIds.length
      ? (
          await pool.query(
            `SELECT * FROM machine_session_pauses WHERE session_id = ANY($1::bigint[]) ORDER BY started_at, id`,
            [sessionIds]
          )
        ).rows
      : [];
    const downtimes = await loadByTank(
      `SELECT * FROM downtime_intervals WHERE tank_id = ANY($1::bigint[]) ORDER BY started_at, id`,
      tankIds
    );
    const alerts = await loadByTank(
      `SELECT id, tank_id, session_id, alert_type, status, notes, resolution_note, reported_at, resolved_at, piece_number
       FROM alert_events
       WHERE tank_id = ANY($1::bigint[])
       ORDER BY reported_at, id`,
      tankIds
    );
    const stageSessions = await loadByTank(
      `SELECT sls.*, m.name AS machine_name, m.workflow AS machine_workflow
       FROM stage_labor_sessions sls
       LEFT JOIN machines m ON m.id = sls.machine_id
       WHERE sls.tank_id = ANY($1::bigint[])
       ORDER BY sls.id`,
      tankIds
    );
    const machines = await pool.query(`SELECT id, name, workflow FROM machines`);
    const machineById = new Map(machines.rows.map((m) => [Number(m.id), m]));

    const pausesBySession = new Map();
    for (const p of pauses) {
      const sid = Number(p.session_id);
      if (!pausesBySession.has(sid)) pausesBySession.set(sid, []);
      pausesBySession.get(sid).push(p);
    }

    const usedDowntime = new Set();
    const events = [];

    function downtimeIdentityMatches(pause, session, interval) {
      if (Number(interval.session_id) !== Number(pause.session_id)) return false;
      if (session && interval.tank_id != null && Number(interval.tank_id) !== Number(session.tank_id)) return false;
      if (
        session &&
        interval.machine_id != null &&
        session.machine_id != null &&
        Number(interval.machine_id) !== Number(session.machine_id)
      ) {
        return false;
      }
      if (
        session &&
        interval.piece_number != null &&
        session.piece_number != null &&
        Number(interval.piece_number) !== Number(session.piece_number)
      ) {
        return false;
      }
      return true;
    }

    function linkDowntime(pause) {
      if (norm(pause.pause_reason) !== 'downtime') return { linked: null, uncertain: false };
      const session = sessionById.get(Number(pause.session_id));
      const start = toMs(pause.started_at);
      const candidates = [];
      for (const d of downtimes) {
        if (usedDowntime.has(Number(d.id))) continue;
        if (!downtimeIdentityMatches(pause, session, d)) continue;
        const ds = toMs(d.started_at);
        if (ds == null || start == null) continue;
        const delta = Math.abs(ds - start);
        if (delta <= 5000) candidates.push({ d, delta });
      }
      const exact = candidates.filter((c) => c.delta === 0);
      let chosen = null;
      if (exact.length === 1) chosen = exact[0].d;
      else if (exact.length > 1) return { linked: null, uncertain: true };
      else if (candidates.length === 1) chosen = candidates[0].d;
      else if (candidates.length > 1) return { linked: null, uncertain: true };
      if (chosen) usedDowntime.add(Number(chosen.id));
      return { linked: chosen, uncertain: false };
    }

    function notesForQa(session, pieceNumber) {
      const lines = [];
      for (const a of alerts) {
        if (a.alert_type !== 'qa_qc') continue;
        if (Number(a.session_id) !== Number(session.id)) continue;
        if (pieceNumber != null && a.piece_number != null && Number(a.piece_number) !== Number(pieceNumber)) continue;
        if (a.notes) lines.push(String(a.notes).trim());
        if (a.resolution_note) lines.push(String(a.resolution_note).trim());
      }
      return lines.filter(Boolean).join(' | ');
    }

    for (const pause of pauses) {
      const session = sessionById.get(Number(pause.session_id));
      if (!session) continue;
      const tank = tankById.get(Number(session.tank_id));
      if (!tank) continue;
      const machine = machineById.get(Number(session.machine_id));
      const link = linkDowntime(pause);
      const linked = link.linked;
      const piece = resolveSessionPiece(session, tank, piecesById);
      const pieceNumber = linked && linked.piece_number != null ? linked.piece_number : piece.number;
      const pieceReliable = linked && linked.piece_number != null ? true : piece.reliable;
      const fields = pieceFields(tank, pieceNumber, pieceReliable);
      const flags = [];
      if (fields.missing) flags.push('MISSING_PIECE_ASSOCIATION');
      if (link.uncertain) flags.push('UNCERTAIN_EVENT_RELATIONSHIP');
      const reason = pause.pause_reason || (linked && 'downtime') || '';
      const downtimeCode = linked && linked.reason_code ? String(linked.reason_code) : '';
      const original = downtimeCode || reason || '';
      const confirmedOpen = !pause.ended_at && norm(session.status) === 'stopped';
      const endedAt = pause.ended_at || (linked && linked.ended_at) || null;
      let timing = durationFor(
        {
          started_at: pause.started_at,
          ended_at: endedAt,
          duration_ms: pause.duration_ms != null ? pause.duration_ms : linked && linked.duration_ms,
          confirmedOpen,
        },
        snapshotMs
      );
      timing = endShiftTerminationTiming(reason, pause.ended_at, pause.started_at, timing);
      const notes = [
        linked && linked.reason_note ? String(linked.reason_note).trim() : '',
        norm(reason) === 'qa_qc' ? notesForQa(session, pieceNumber) : '',
        session.notes && norm(reason) === 'downtime' ? String(session.notes).trim() : '',
      ]
        .filter(Boolean)
        .join(' | ');
      events.push(
        finishRow(
          {
            tank_id: Number(tank.id),
            tank_number: tank.tank_number || '',
            customer: tank.customer || '',
            model: tank.model || '',
            department: departmentForSession(session, machine),
            ...fields,
            machine: session.machine_name || (machine && machine.name) || '',
            pause_category: categoryFor(reason),
            pause_reason: labelFor(reason, downtimeCode),
            original_reason_code: original,
            pause_started_at: pause.started_at,
            related_production_activity: session.activity_name || session.activity_code || '',
            pause_notes: notes,
            data_source: linked ? 'machine_session_pauses+downtime_intervals' : 'machine_session_pauses',
            last_updated_at: isoOrBlank(pause.created_at || session.updated_at || tank.updated_at),
            flags,
            _sort_id: Number(pause.id),
            _event_key: `pause:${pause.id}`,
          },
          timing
        )
      );
    }

    for (const d of downtimes) {
      if (usedDowntime.has(Number(d.id))) continue;
      const tank = tankById.get(Number(d.tank_id));
      if (!tank) continue;
      const session = d.session_id != null ? sessionById.get(Number(d.session_id)) : null;
      const machine = machineById.get(Number(d.machine_id || (session && session.machine_id)));
      const pieceReliable = d.piece_number != null;
      const fields = pieceFields(tank, d.piece_number, pieceReliable || Math.max(1, Number(tank.piece_count) || 1) === 1);
      if (!pieceReliable && Math.max(1, Number(tank.piece_count) || 1) === 1) {
        Object.assign(fields, pieceFields(tank, 1, true));
      }
      const flags = [];
      if (!fields.piece_number) flags.push('MISSING_PIECE_ASSOCIATION');
      const sessionPauses = session ? pausesBySession.get(Number(session.id)) || [] : [];
      if (sessionPauses.some((p) => norm(p.pause_reason) === 'downtime')) flags.push('UNCERTAIN_EVENT_RELATIONSHIP');
      const confirmedOpen = !d.ended_at && (!session || norm(session.status) === 'stopped');
      const timing = durationFor(
        {
          started_at: d.started_at,
          ended_at: d.ended_at,
          duration_ms: d.duration_ms,
          confirmedOpen,
        },
        snapshotMs
      );
      events.push(
        finishRow(
          {
            tank_id: Number(tank.id),
            tank_number: tank.tank_number || '',
            customer: tank.customer || '',
            model: tank.model || '',
            department: 'FAB',
            ...fields,
            machine: (machine && machine.name) || '',
            pause_category: 'DOWNTIME',
            pause_reason: labelFor('downtime', d.reason_code),
            original_reason_code: d.reason_code ? String(d.reason_code) : 'downtime',
            pause_started_at: d.started_at,
            related_production_activity: d.phase_name || d.phase_code || '',
            pause_notes: d.reason_note ? String(d.reason_note).trim() : '',
            data_source: 'downtime_intervals',
            last_updated_at: isoOrBlank(d.created_at || tank.updated_at),
            flags,
            _sort_id: Number(d.id),
            _event_key: `downtime:${d.id}`,
          },
          timing
        )
      );
    }

    for (const session of sessions) {
      const existing = pausesBySession.get(Number(session.id)) || [];
      if (existing.length) continue;
      if (!session.stop_reason) continue;
      const tank = tankById.get(Number(session.tank_id));
      if (!tank) continue;
      const machine = machineById.get(Number(session.machine_id));
      const piece = resolveSessionPiece(session, tank, piecesById);
      const fields = pieceFields(tank, piece.number, piece.reliable);
      const flags = ['INCOMPLETE_HISTORICAL_DATA'];
      if (fields.missing) flags.push('MISSING_PIECE_ASSOCIATION');
      const confirmedOpen = norm(session.status) === 'stopped' && !!session.stopped_at;
      let timing = durationFor(
        {
          started_at: session.stopped_at,
          ended_at: null,
          duration_ms: null,
          confirmedOpen,
        },
        snapshotMs
      );
      timing = endShiftTerminationTiming(session.stop_reason, null, session.stopped_at, timing);
      events.push(
        finishRow(
          {
            tank_id: Number(tank.id),
            tank_number: tank.tank_number || '',
            customer: tank.customer || '',
            model: tank.model || '',
            department: departmentForSession(session, machine),
            ...fields,
            machine: session.machine_name || (machine && machine.name) || '',
            pause_category: categoryFor(session.stop_reason),
            pause_reason: labelFor(session.stop_reason, ''),
            original_reason_code: String(session.stop_reason),
            pause_started_at: session.stopped_at,
            related_production_activity: session.activity_name || session.activity_code || '',
            pause_notes: session.notes ? String(session.notes).trim() : '',
            data_source: 'machine_sessions',
            last_updated_at: isoOrBlank(session.updated_at || tank.updated_at),
            flags,
            _sort_id: Number(session.id),
            _event_key: `session:${session.id}`,
          },
          timing
        )
      );
    }

    for (const stage of stageSessions) {
      const tank = tankById.get(Number(stage.tank_id));
      if (!tank) continue;
      const notes = String(stage.notes || '').trim();
      const upper = notes.toUpperCase();
      let reason = '';
      let original = '';
      if (upper === 'LUNCH' || upper.startsWith('LUNCH')) {
        reason = 'lunch';
        original = 'LUNCH';
      } else if (upper === 'END_SHIFT' || upper.startsWith('END_SHIFT')) {
        reason = 'end_shift';
        original = 'END_SHIFT';
      } else if (upper.startsWith('REMOVE_FROM_ASSEMBLY')) {
        reason = 'remove_from_assembly';
        original = 'REMOVE_FROM_ASSEMBLY';
      } else {
        continue;
      }
      if (norm(stage.status) !== 'stopped' && norm(stage.status) !== 'finished') continue;
      const stageName = String(stage.stage || '').toUpperCase();
      const department = stageName === 'TESTING' ? 'Testing' : stageName === 'CORRECTION' ? 'FAB' : 'Assembly';
      const stillStopped = norm(stage.status) === 'stopped';
      const durationUnknown = reason === 'remove_from_assembly';
      const endShiftTermination = reason === 'end_shift';
      let timing = durationUnknown
        ? {
            status: 'UNKNOWN',
            duration: '',
            ended: '',
            flags: new Set(['INCOMPLETE_HISTORICAL_DATA', 'MISSING_PAUSE_END']),
          }
        : durationFor(
            {
              started_at: stage.ended_at,
              ended_at: null,
              duration_ms: null,
              confirmedOpen: stillStopped && !!stage.ended_at,
            },
            snapshotMs
          );
      if (endShiftTermination) {
        timing = endShiftTerminationTiming('end_shift', null, stage.ended_at, timing);
        if (!stillStopped) {
          timing = {
            status: 'UNKNOWN',
            duration: '',
            ended: '',
            flags: new Set(['INCOMPLETE_HISTORICAL_DATA', 'MISSING_PAUSE_END']),
          };
        }
      }
      const flags = [];
      if (!durationUnknown && !endShiftTermination && !stillStopped) flags.push('INCOMPLETE_HISTORICAL_DATA');
      events.push(
        finishRow(
          {
            tank_id: Number(tank.id),
            tank_number: tank.tank_number || '',
            customer: tank.customer || '',
            model: tank.model || '',
            department,
            piece_number: '',
            piece_count: String(Math.max(1, Number(tank.piece_count) || 1)),
            piece_label: '',
            machine: stage.machine_name || '',
            pause_category: categoryFor(reason),
            pause_reason: reason === 'remove_from_assembly' ? 'Removed from Assembly' : labelFor(reason, ''),
            original_reason_code: original,
            pause_started_at: stage.ended_at,
            related_production_activity: stageName || 'ASSEMBLY',
            pause_notes: notes,
            data_source: 'stage_labor_sessions',
            last_updated_at: isoOrBlank(stage.updated_at || tank.updated_at),
            flags,
            _sort_id: Number(stage.id),
            _event_key: `stage:${stage.id}`,
          },
          timing
        )
      );
    }

    const rangeStart = chicagoBoundaryMs(startDate, false);
    const rangeEnd = chicagoBoundaryMs(endDate, true);
    const included = events.filter((event) => {
      if (scope !== 'date_range') return true;
      if (event.pause_status === 'OPEN') return true;
      const startMs = event._sort_start || null;
      if (!startMs) return true;
      const endMs = event.pause_ended_at ? toMs(event.pause_ended_at) : snapshotMs;
      return startMs <= rangeEnd && (endMs == null || endMs >= rangeStart);
    });

    const seen = new Set();
    const rows = [];
    for (const event of included) {
      if (seen.has(event._event_key)) continue;
      seen.add(event._event_key);
      rows.push(event);
    }
    rows.sort((a, b) => {
      const tankCmp = String(a.tank_number || '')
        .toUpperCase()
        .localeCompare(String(b.tank_number || '').toUpperCase());
      if (tankCmp) return tankCmp;
      if (a._sort_start !== b._sort_start) return a._sort_start - b._sort_start;
      return Number(a._sort_id) - Number(b._sort_id);
    });

    return {
      ok: true,
      status: 200,
      body: {
        ...emptyBody,
        rows,
        tank_numbers: tankRows.map((r) => r.tank_number),
      },
    };
  }

  function buildCsv(reportBody) {
    const rows = (reportBody && reportBody.rows) || [];
    const lines = [CSV_COLUMNS.map(csvCell).join(',')];
    for (const r of rows) {
      lines.push(
        [
          r.tank_number,
          r.customer,
          r.model,
          r.department,
          r.piece_number,
          r.piece_count,
          r.piece_label,
          r.machine,
          r.pause_category,
          r.pause_reason,
          r.original_reason_code,
          r.pause_status,
          r.pause_started_at,
          r.pause_ended_at,
          r.pause_duration_hours,
          r.related_production_activity,
          r.pause_notes,
          r.data_source,
          r.data_review_required,
          r.data_review_flags,
          r.last_updated_at,
        ]
          .map(csvCell)
          .join(',')
      );
    }
    return `${lines.join('\r\n')}\r\n`;
  }

  function historicalFilename(ymd) {
    return `production-planning-pauses-${String(ymd || '')}.csv`;
  }

  return {
    SCHEMA_VERSION,
    CSV_COLUMNS,
    FUTURE_AUTOMATION,
    REVIEW_THRESHOLDS_HOURS,
    buildReport,
    buildCsv,
    csvSafeText,
    historicalFilename,
    normalizeScope,
  };
}

module.exports = {
  createProductionPlanningPauseExport,
  SCHEMA_VERSION,
  CSV_COLUMNS,
  FUTURE_AUTOMATION,
  REVIEW_THRESHOLDS_HOURS,
};
