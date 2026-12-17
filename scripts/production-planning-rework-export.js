'use strict';

/**
 * Worker rework labor hours CSV (read-only).
 * Reports actual recorded worker correction labor as a subset of existing
 * manufacturing labor. Rework hours are not added again to labor totals.
 *
 * schema_version worker_rework_export_v1.0
 */

const canon = require('./canonical-fab-labor');
const { createLaborHourCorrection, SOURCE_KINDS, correctionKey } = require('./labor-hour-correction');

const SCHEMA_VERSION = 'worker_rework_export_v1.0';

const CSV_COLUMNS = Object.freeze([
  'Tank Number',
  'Customer',
  'Model',
  'Department',
  'Piece Number',
  'Piece Count',
  'Piece Label',
  'Machine',
  'Rework Event ID',
  'Rework Activity',
  'Rework Status',
  'Rework Started At',
  'Rework Finished At',
  'Rework Duration Hours',
  'Rework Attributed Labor Hours',
  'Rework Pause Hours',
  'Rework Reason',
  'Correction Notes',
  'Related QA/QC Reference',
  'Data Source',
  'Data Review Required',
  'Data Review Flags',
  'Last Updated At',
]);

const SUMMARY_COLUMNS = Object.freeze([
  'Aggregation Grain',
  'Tank Number',
  'Piece Number',
  'Unique Rework Labor Hours',
  'Correction Event Count',
  'Data Review Required',
  'Data Review Flags',
]);

const FUTURE_AUTOMATION = Object.freeze({
  destinationFolder: 'Daily Production Scans',
  latestFilename: 'production-planning-rework-latest.csv',
  historicalFilenamePattern: 'history/production-planning-rework-YYYY-MM-DD.csv',
  automaticExportEnabled: false,
});

const LONG_SESSION_HOURS = 48;
const STALE_OPEN_HOURS = 48;

function createProductionPlanningReworkExport(pool, deps = {}) {
  const planningExport = deps.planningExport;
  const nowIso = deps.nowIso || (() => new Date().toISOString());
  const lhc = deps.laborHourCorrection || createLaborHourCorrection(pool, { nowIso });
  const longSessionHours = Number(deps.longSessionThresholdHours) > 0 ? Number(deps.longSessionThresholdHours) : LONG_SESSION_HOURS;
  const staleOpenHours = Number(deps.staleOpenSessionThresholdHours) > 0 ? Number(deps.staleOpenSessionThresholdHours) : STALE_OPEN_HOURS;

  function norm(v) {
    return String(v == null ? '' : v).trim().toLowerCase();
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
    return `"${csvSafeText(v).replace(/"/g, '""')}"`;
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

  function simplifiedSession(session) {
    return canon.sessionWorkflowKind(session) === canon.FAB_WORKFLOW.SIMPLIFIED || Number(session.fab_simplified) === 1;
  }

  function statusFor(status, finishedAt) {
    const s = norm(status);
    if (s === 'running' || s === 'active') return 'STARTED';
    if (s === 'stopped') return 'PAUSED';
    if (s === 'finished' || finishedAt) return 'FINISHED';
    return 'UNKNOWN';
  }

  function pieceFields(tank, pieceNumber, reliable, tankLevel) {
    const pieceCount = Math.max(1, Number(tank.piece_count) || 1);
    if (tankLevel) {
      return { piece_number: '', piece_count: String(pieceCount), piece_label: '', missing: false };
    }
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

  function resolvePiece(session, tank, piecesById) {
    const pieceCount = Math.max(1, Number(tank.piece_count) || 1);
    if (session && session.piece_id != null && piecesById.has(Number(session.piece_id))) {
      return { number: Number(piecesById.get(Number(session.piece_id)).piece_number), reliable: true };
    }
    if (session && session.piece_number != null && String(session.piece_number).trim() !== '') {
      const n = Number(session.piece_number);
      if (Number.isInteger(n) && n >= 1) return { number: n, reliable: true };
    }
    if (pieceCount === 1) return { number: 1, reliable: true };
    return { number: null, reliable: false };
  }

  async function loadByTank(sql, tankIds) {
    if (!tankIds.length) return [];
    const { rows } = await pool.query(sql, [tankIds]);
    return rows;
  }

  function finishFlags(flags) {
    const list = [...new Set(flags)].sort();
    return {
      data_review_required: list.length ? 'TRUE' : 'FALSE',
      data_review_flags: list.join('|'),
    };
  }

  function applyReviewDuration(flags, durationMs, status, startMs, snapshotMs) {
    if (durationMs != null && durationMs / 3600000 > longSessionHours) flags.push('LONG_RUNNING_SESSION');
    if ((status === 'STARTED' || status === 'PAUSED') && startMs != null && (snapshotMs - startMs) / 3600000 > staleOpenHours) {
      flags.push('STALE_OPEN_SESSION');
    }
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
      report: 'production_planning_rework_export',
      schema_version: SCHEMA_VERSION,
      scope,
      start_date: startDate,
      end_date: endDate,
      timezone: 'America/Chicago',
      columns: CSV_COLUMNS.slice(),
      summary_columns: SUMMARY_COLUMNS.slice(),
      rows: [],
      unique_summary: [],
      tank_numbers: tankRows.map((r) => r.tank_number),
      generated_at: nowIso(),
      duration_note:
        'Rework duration is the full active correction duration as of the export snapshot, not the portion inside the selected date range. Rework labor is already included in manufacturing labor totals.',
      aggregation_note:
        'Rework Attributed Labor Hours may overlap across events. Unique rework labor is reported only in the summary grains PIECE, TANK, and ALL_TANKS.',
      simplified_fab_note:
        'Simplified FAB records FAB_PRODUCTION labor and does not separately record correction start, finish, or employee participation. Normal Simplified FAB labor is not classified as rework.',
    };
    if (!tankIds.length) return { ok: true, status: 200, body: emptyBody };

    const tanks = await loadByTank(
      `SELECT id, tank_number, customer, model, piece_count, status, updated_at, deleted_at
       FROM tanks
       WHERE id = ANY($1::bigint[]) AND deleted_at IS NULL`,
      tankIds
    );
    const tankById = new Map(tanks.map((t) => [Number(t.id), t]));
    const pieces = await loadByTank(`SELECT id, tank_id, piece_number FROM tank_pieces WHERE tank_id = ANY($1::bigint[])`, tankIds);
    const piecesById = new Map(pieces.map((p) => [Number(p.id), p]));
    const sessions = await loadByTank(
      `SELECT ms.*, t.barcode AS team_barcode, t.name AS team_name, m.name AS machine_name, m.workflow AS machine_workflow, m.fab_simplified
       FROM machine_sessions ms
       LEFT JOIN teams t ON t.id = ms.team_id
       LEFT JOIN machines m ON m.id = ms.machine_id
       WHERE ms.tank_id = ANY($1::bigint[])
       ORDER BY ms.id`,
      tankIds
    );
    const correctionSessions = sessions.filter((s) => String(s.activity_code || '').trim().toUpperCase() === 'CORRECTIONS');
    const context = await canon.preloadSessionLaborContext(pool, correctionSessions);
    const notes = await loadByTank(
      `SELECT id, tank_id, session_id, note_type, body, piece_number, created_at
       FROM production_notes
       WHERE tank_id = ANY($1::bigint[])
       ORDER BY created_at, id`,
      tankIds
    );
    const alerts = await loadByTank(
      `SELECT id, tank_id, session_id, alert_type, status, piece_number
       FROM alert_events
       WHERE tank_id = ANY($1::bigint[])
       ORDER BY id`,
      tankIds
    );
    const stageSessions = await loadByTank(
      `SELECT sls.*, m.name AS machine_name
       FROM stage_labor_sessions sls
       LEFT JOIN machines m ON m.id = sls.machine_id
       WHERE sls.tank_id = ANY($1::bigint[])
       ORDER BY sls.id`,
      tankIds
    );
    const stageIds = stageSessions.map((s) => Number(s.id));
    const participants = stageIds.length
      ? (
          await pool.query(
            `SELECT id, session_id, employee_id, joined_at, left_at
             FROM stage_labor_participants
             WHERE session_id = ANY($1::bigint[])
             ORDER BY joined_at, id`,
            [stageIds]
          )
        ).rows
      : [];
    const participantsBySession = new Map();
    for (const p of participants) {
      const sid = Number(p.session_id);
      if (!participantsBySession.has(sid)) participantsBySession.set(sid, []);
      participantsBySession.get(sid).push(p);
    }

    const laborKeys = [];
    for (const session of correctionSessions) {
      const workers = canon.computeWorkerSessionIntervals(
        session,
        canon.computeSessionActiveSegments(session, {
          pauses: context.pausesMap.get(Number(session.id)) || [],
          downtimes: canon.filterDowntimesForSession(session, context.downtimesByTank.get(Number(session.tank_id))),
          closeMs: snapshotMs,
        }),
        context,
        { closeMs: snapshotMs }
      );
      for (const w of workers) {
        laborKeys.push({
          source_kind: SOURCE_KINDS.FAB_SESSION_EMPLOYEE,
          source_id: Number(session.id),
          employee_id: Number(w.employee_id),
        });
      }
    }
    for (const p of participants) {
      laborKeys.push({
        source_kind: SOURCE_KINDS.ASSEMBLY_PARTICIPANT,
        source_id: Number(p.id),
        employee_id: Number(p.employee_id),
      });
    }
    let correctionMap = new Map();
    try {
      correctionMap = await lhc.getLatestCorrectionsMap(laborKeys);
    } catch (_err) {
      correctionMap = new Map();
    }

    let tankCorrections = [];
    try {
      const corrRows = await pool.query(
        `SELECT id, source_kind, source_id, employee_id, product_id, activity_code
         FROM labor_hour_corrections
         WHERE product_id = ANY($1::bigint[])
            OR (source_kind = 'fab_session_employee' AND source_id IN (
              SELECT id FROM machine_sessions WHERE tank_id = ANY($1::bigint[])
            ))
            OR (source_kind = 'assembly_participant' AND source_id IN (
              SELECT p.id FROM stage_labor_participants p
              JOIN stage_labor_sessions s ON s.id = p.session_id
              WHERE s.tank_id = ANY($1::bigint[])
            ))`,
        [tankIds]
      );
      tankCorrections = corrRows.rows;
    } catch (_err) {
      tankCorrections = [];
    }

    const sessionById = new Map(sessions.map((s) => [Number(s.id), s]));
    const stageById = new Map(stageSessions.map((s) => [Number(s.id), s]));
    const participantById = new Map(participants.map((p) => [Number(p.id), p]));
    const unattributedTanks = new Set();
    for (const c of tankCorrections) {
      if (c.source_kind === SOURCE_KINDS.FAB_SESSION_EMPLOYEE) {
        const session = sessionById.get(Number(c.source_id));
        if (session && String(session.activity_code || '').toUpperCase() !== 'CORRECTIONS') {
          unattributedTanks.add(Number(session.tank_id));
        }
      } else if (c.source_kind === SOURCE_KINDS.ASSEMBLY_PARTICIPANT) {
        const part = participantById.get(Number(c.source_id));
        const stage = part ? stageById.get(Number(part.session_id)) : null;
        if (stage && String(stage.stage || '').toUpperCase() !== 'CORRECTION') {
          unattributedTanks.add(Number(stage.tank_id));
        }
      } else if (c.product_id != null && tankById.has(Number(c.product_id))) {
        unattributedTanks.add(Number(c.product_id));
      }
    }

    const events = [];

    for (const session of correctionSessions) {
      const tank = tankById.get(Number(session.tank_id));
      if (!tank) continue;
      const flags = [];
      const startMs = toMs(session.started_at);
      const status = statusFor(session.status, session.finished_at);
      if (session.started_at && startMs == null) flags.push('INCONSISTENT_TIMESTAMPS');
      const piece = resolvePiece(session, tank, piecesById);
      const fields = pieceFields(tank, piece.number, piece.reliable, false);
      if (fields.missing) flags.push('MISSING_PIECE_ASSOCIATION');
      if (status === 'FINISHED' && !session.finished_at) flags.push('MISSING_COMPLETION_TIMESTAMP');

      let durationMs = null;
      let pauseMs = null;
      let laborMs = null;
      let intervals = [];
      let laborBlank = false;
      const endMs =
        status === 'FINISHED'
          ? toMs(session.finished_at) || toMs(session.stopped_at)
          : status === 'PAUSED'
            ? toMs(session.stopped_at)
            : snapshotMs;
      if (
        startMs == null ||
        (status === 'FINISHED' && !session.finished_at) ||
        (status === 'FINISHED' && endMs == null) ||
        (status === 'PAUSED' && endMs == null)
      ) {
        flags.push('INCOMPLETE_HISTORICAL_DATA');
        if (status === 'FINISHED' && endMs == null) flags.push('MISSING_COMPLETION_TIMESTAMP');
      } else if (endMs < startMs) {
        flags.push('INCONSISTENT_TIMESTAMPS');
      } else {
        const pauses = context.pausesMap.get(Number(session.id)) || [];
        const downtimes = canon.filterDowntimesForSession(session, context.downtimesByTank.get(Number(session.tank_id)));
        const segs = canon.computeSessionActiveSegments(session, { pauses, downtimes, closeMs: snapshotMs });
        durationMs = segs.productiveMs;
        pauseMs = segs.pausedTotalMs;
        applyReviewDuration(flags, durationMs, status, startMs, snapshotMs);

        const windows = canon.resolveSessionWorkerWindows(session, context, { closeMs: snapshotMs });
        const workers = canon.computeWorkerSessionIntervals(session, segs, context, { closeMs: snapshotMs });
        const simplified =
        canon.sessionWorkflowKind(session) === canon.FAB_WORKFLOW.SIMPLIFIED || Number(session.fab_simplified) === 1;
        const memberships = context.membershipsByTeam.get(Number(session.team_id)) || [];
        const snapshots = context.stmBySession.get(Number(session.id)) || [];
        if (!windows.length) {
          if (simplified) {
            const cardKey = `${Number(session.tank_id)}:${Number(session.machine_id)}:${Number(session.piece_number) || 1}`;
            const cardWorkers = context.fabWorkersByCard.get(cardKey) || [];
            if (!cardWorkers.length && !snapshots.length) {
              laborBlank = true;
              flags.push('MISSING_EMPLOYEE_MEMBERSHIP');
            } else {
              laborMs = 0;
            }
          } else if (!memberships.length) {
            laborBlank = true;
            flags.push('MISSING_EMPLOYEE_MEMBERSHIP');
            if (snapshots.length) flags.push('INCOMPLETE_HISTORICAL_DATA');
          } else {
            laborMs = 0;
          }
        } else if (snapshots.length && !simplified && !memberships.length) {
          laborBlank = true;
          flags.push('MISSING_EMPLOYEE_MEMBERSHIP');
          flags.push('INCOMPLETE_HISTORICAL_DATA');
        } else {
          laborMs = 0;
          const seen = new Set();
          for (const w of workers) {
            const eid = Number(w.employee_id);
            if (seen.has(eid)) continue;
            seen.add(eid);
            let empMs = canon.mergeIntervalsMs(w.clippedIntervals || []);
            const corr = correctionMap.get(correctionKey(SOURCE_KINDS.FAB_SESSION_EMPLOYEE, Number(session.id), eid));
            let empIntervals = (w.clippedIntervals || []).map((iv) => ({
              employee_id: eid,
              start: iv.start,
              end: iv.end,
              session_id: Number(session.id),
            }));
            if (corr) {
              const alloc = canon.allocateCorrectedIntervals(w.clippedIntervals || [], corr.corrected_duration_ms, 0, {
                session_id: Number(session.id),
              });
              empIntervals = (alloc.intervals || []).map((iv) => ({
                employee_id: eid,
                start: iv.start,
                end: iv.end,
                session_id: Number(session.id),
              }));
              if (alloc.extraFlatItem) {
                empIntervals.push({
                  employee_id: eid,
                  flat_ms: alloc.extraFlatItem.duration_ms,
                  session_id: Number(session.id),
                });
              }
              empMs = Math.max(0, Number(corr.corrected_duration_ms) || 0);
            }
            laborMs += empMs;
            intervals.push(...empIntervals);
          }
          if (!workers.length) laborMs = 0;
        }
      }

      if (unattributedTanks.has(Number(tank.id))) flags.push('UNATTRIBUTED_LABOR_CORRECTION');

      const linkedNotes = notes
        .filter((n) => Number(n.session_id) === Number(session.id))
        .map((n) => String(n.body || '').trim())
        .filter(Boolean);
      const noteText = [session.notes ? String(session.notes).trim() : '', ...linkedNotes].filter(Boolean).join(' | ');
      const qaRefs = alerts
        .filter((a) => a.alert_type === 'qa_qc' && Number(a.session_id) === Number(session.id))
        .map((a) => `QA-${a.id}`);

      events.push({
        tank_id: Number(tank.id),
        tank_number: tank.tank_number || '',
        customer: tank.customer || '',
        model: tank.model || '',
        department: 'FAB',
        ...fields,
        machine: session.machine_name || '',
        rework_event_id: `FAB-${session.id}`,
        rework_activity: session.activity_name || 'Corrections',
        rework_status: status,
        rework_started_at: isoOrBlank(session.started_at),
        rework_finished_at: status === 'FINISHED' ? isoOrBlank(session.finished_at) : '',
        rework_duration_hours: durationMs == null ? '' : formatHours2(durationMs),
        rework_attributed_labor_hours: laborBlank || laborMs == null ? '' : formatHours2(laborMs),
        rework_pause_hours: pauseMs == null ? '' : formatHours2(pauseMs),
        rework_reason: session.notes ? String(session.notes).trim() : '',
        correction_notes: noteText,
        related_qa_qc_reference: qaRefs.join('|'),
        data_source: simplifiedSession(session) ? 'machine_sessions_simplified_corrections' : 'machine_sessions_corrections',
        ...finishFlags(flags),
        last_updated_at: isoOrBlank(session.updated_at || tank.updated_at),
        _sort_start: startMs || 0,
        _sort_id: Number(session.id),
        _event_key: `fab:${session.id}`,
        _open: status === 'STARTED' || status === 'PAUSED',
        _end_ms: endMs || snapshotMs,
        _labor_intervals: laborBlank ? null : intervals,
        _labor_blank: laborBlank || laborMs == null,
      });
    }

    for (const stage of stageSessions) {
      if (String(stage.stage || '').toUpperCase() !== 'CORRECTION') continue;
      const tank = tankById.get(Number(stage.tank_id));
      if (!tank) continue;
      const flags = [];
      const startMs = toMs(stage.started_at);
      const status = statusFor(stage.status, stage.status === 'finished' ? stage.ended_at : null);
      const fields = pieceFields(tank, null, false, true);
      if (stage.started_at && startMs == null) flags.push('INCONSISTENT_TIMESTAMPS');
      if (status === 'FINISHED' && !stage.ended_at) flags.push('MISSING_COMPLETION_TIMESTAMP');
      const endMs =
        status === 'STARTED' ? snapshotMs : stage.ended_at ? toMs(stage.ended_at) : status === 'PAUSED' ? toMs(stage.ended_at) : null;
      let durationMs = null;
      let laborMs = null;
      let laborBlank = false;
      let intervals = [];
      if (startMs == null || (status === 'FINISHED' && !stage.ended_at) || (status !== 'STARTED' && endMs == null)) {
        flags.push('INCOMPLETE_HISTORICAL_DATA');
      } else if (endMs < startMs) {
        flags.push('INCONSISTENT_TIMESTAMPS');
      } else {
        durationMs = Math.max(0, endMs - startMs);
        applyReviewDuration(flags, durationMs, status, startMs, snapshotMs);
        const parts = participantsBySession.get(Number(stage.id)) || [];
        if (!parts.length) {
          laborBlank = true;
          flags.push('MISSING_EMPLOYEE_MEMBERSHIP');
        } else {
          laborMs = 0;
          const byEmp = new Map();
          let incompleteParticipants = false;
          for (const p of parts) {
            const joinMs = toMs(p.joined_at);
            if (joinMs == null) {
              incompleteParticipants = true;
              continue;
            }
            const leaveMs = toMs(p.left_at) || (status === 'STARTED' && p.left_at == null ? snapshotMs : endMs);
            if (leaveMs == null || leaveMs <= joinMs) {
              incompleteParticipants = true;
              continue;
            }
            const start = Math.max(startMs, joinMs);
            const end = Math.min(endMs, leaveMs);
            if (end <= start) continue;
            const eid = Number(p.employee_id);
            if (!byEmp.has(eid)) byEmp.set(eid, []);
            byEmp.get(eid).push({ employee_id: eid, start, end, participant_id: Number(p.id), session_id: Number(stage.id) });
          }
          if (incompleteParticipants) {
            laborBlank = true;
            laborMs = null;
            flags.push('INCOMPLETE_HISTORICAL_DATA');
          } else {
            for (const [eid, ivs] of byEmp.entries()) {
              const corrected = ivs.filter((iv) =>
                correctionMap.get(correctionKey(SOURCE_KINDS.ASSEMBLY_PARTICIPANT, iv.participant_id, eid))
              );
              if (!corrected.length) {
                laborMs += canon.mergeIntervalsMs(ivs);
                intervals.push(...ivs);
                continue;
              }
              for (const iv of ivs) {
                const corr = correctionMap.get(correctionKey(SOURCE_KINDS.ASSEMBLY_PARTICIPANT, iv.participant_id, eid));
                const original = Math.max(0, iv.end - iv.start);
                const effective = corr ? lhc.effectiveDurationMs(original, corr) : original;
                laborMs += Math.max(0, effective);
                if (corr) {
                  const alloc = canon.allocateCorrectedIntervals([iv], effective, 0, { session_id: Number(stage.id) });
                  for (const part of alloc.intervals || []) {
                    intervals.push({ employee_id: eid, start: part.start, end: part.end, session_id: Number(stage.id) });
                  }
                  if (alloc.extraFlatItem) {
                    intervals.push({
                      employee_id: eid,
                      flat_ms: alloc.extraFlatItem.duration_ms,
                      session_id: Number(stage.id),
                    });
                  }
                } else {
                  intervals.push(iv);
                }
              }
            }
          }
        }
      }
      if (unattributedTanks.has(Number(tank.id))) flags.push('UNATTRIBUTED_LABOR_CORRECTION');
      events.push({
        tank_id: Number(tank.id),
        tank_number: tank.tank_number || '',
        customer: tank.customer || '',
        model: tank.model || '',
        department: 'Assembly',
        ...fields,
        machine: stage.machine_name || '',
        rework_event_id: `ASM-${stage.id}`,
        rework_activity: 'Assembly Correction',
        rework_status: status,
        rework_started_at: isoOrBlank(stage.started_at),
        rework_finished_at: status === 'FINISHED' ? isoOrBlank(stage.ended_at) : '',
        rework_duration_hours: durationMs == null ? '' : formatHours2(durationMs),
        rework_attributed_labor_hours: laborBlank || laborMs == null ? '' : formatHours2(laborMs),
        rework_pause_hours:
          durationMs == null
            ? ''
            : status === 'PAUSED' && endMs != null
              ? formatHours2(Math.max(0, snapshotMs - endMs))
              : '0.00',
        rework_reason: stage.notes ? String(stage.notes).trim() : '',
        correction_notes: stage.notes ? String(stage.notes).trim() : '',
        related_qa_qc_reference: '',
        data_source: 'stage_labor_sessions',
        ...finishFlags(flags),
        last_updated_at: isoOrBlank(stage.updated_at || tank.updated_at),
        _sort_start: startMs || 0,
        _sort_id: Number(stage.id),
        _event_key: `asm:${stage.id}`,
        _open: status === 'STARTED' || status === 'PAUSED',
        _end_ms: endMs || snapshotMs,
        _labor_intervals: laborBlank ? null : intervals,
        _labor_blank: laborBlank || laborMs == null,
      });
    }

    const rangeStart = chicagoBoundaryMs(startDate, false);
    const rangeEnd = chicagoBoundaryMs(endDate, true);
    const included = events.filter((event) => {
      if (scope !== 'date_range') return true;
      if (event._open) return true;
      const startMs = event._sort_start || null;
      if (!startMs) return true;
      return startMs <= rangeEnd && event._end_ms >= rangeStart;
    });

    const seen = new Set();
    const rows = [];
    for (const event of included) {
      if (seen.has(event._event_key)) continue;
      seen.add(event._event_key);
      rows.push(event);
    }
    rows.sort((a, b) => {
      const tankCmp = String(a.tank_number || '').toUpperCase().localeCompare(String(b.tank_number || '').toUpperCase());
      if (tankCmp) return tankCmp;
      if (a._sort_start !== b._sort_start) return a._sort_start - b._sort_start;
      return String(a.rework_event_id).localeCompare(String(b.rework_event_id));
    });

    function uniqueHours(group) {
      if (group.some((r) => r._labor_blank)) return { hours: '', incomplete: true };
      const byEmp = new Map();
      for (const row of group) {
        for (const iv of row._labor_intervals || []) {
          const eid = Number(iv.employee_id);
          if (!byEmp.has(eid)) byEmp.set(eid, []);
          byEmp.get(eid).push(iv);
        }
      }
      let total = 0;
      for (const ivs of byEmp.values()) total += canon.mergeIntervalsMs(ivs);
      return { hours: formatHours2(total), incomplete: false };
    }

    const summary = [];
    const byPiece = new Map();
    const byTank = new Map();
    for (const row of rows) {
      const pieceKey = `${row.tank_number}|${row.piece_number || ''}`;
      if (!byPiece.has(pieceKey)) byPiece.set(pieceKey, []);
      byPiece.get(pieceKey).push(row);
      if (!byTank.has(row.tank_number)) byTank.set(row.tank_number, []);
      byTank.get(row.tank_number).push(row);
    }
    for (const group of byPiece.values()) {
      const uniq = uniqueHours(group);
      const flags = uniq.incomplete ? ['INCOMPLETE_HISTORICAL_DATA'] : [];
      summary.push({
        aggregation_grain: 'PIECE',
        tank_number: group[0].tank_number,
        piece_number: group[0].piece_number || '',
        unique_rework_labor_hours: uniq.hours,
        correction_event_count: String(group.length),
        ...finishFlags(flags),
      });
    }
    for (const group of byTank.values()) {
      const uniq = uniqueHours(group);
      const flags = uniq.incomplete ? ['INCOMPLETE_HISTORICAL_DATA'] : [];
      summary.push({
        aggregation_grain: 'TANK',
        tank_number: group[0].tank_number,
        piece_number: '',
        unique_rework_labor_hours: uniq.hours,
        correction_event_count: String(group.length),
        ...finishFlags(flags),
      });
    }
    if (rows.length) {
      const uniq = uniqueHours(rows);
      summary.push({
        aggregation_grain: 'ALL_TANKS',
        tank_number: '',
        piece_number: '',
        unique_rework_labor_hours: uniq.hours,
        correction_event_count: String(rows.length),
        ...finishFlags(uniq.incomplete ? ['INCOMPLETE_HISTORICAL_DATA'] : []),
      });
    }

    const publicRows = rows.map((row) => {
      const out = { ...row };
      delete out._sort_start;
      delete out._sort_id;
      delete out._event_key;
      delete out._open;
      delete out._end_ms;
      delete out._labor_intervals;
      delete out._labor_blank;
      delete out.missing;
      delete out.tank_id;
      delete out.flags;
      // Join key for combined exports only; never part of the CSV schema.
      out._meta = { tank_id: Number(row.tank_id) };
      return out;
    });

    return {
      ok: true,
      status: 200,
      body: {
        ...emptyBody,
        rows: publicRows,
        unique_summary: summary,
        tank_numbers: tankRows.map((r) => r.tank_number),
      },
    };
  }

  function csvLines(columns, rows, mapper) {
    const lines = [columns.map(csvCell).join(',')];
    for (const r of rows) lines.push(mapper(r).map(csvCell).join(','));
    return `${lines.join('\r\n')}\r\n`;
  }

  function buildCsv(reportBody) {
    return csvLines(CSV_COLUMNS, (reportBody && reportBody.rows) || [], (r) => [
      r.tank_number,
      r.customer,
      r.model,
      r.department,
      r.piece_number,
      r.piece_count,
      r.piece_label,
      r.machine,
      r.rework_event_id,
      r.rework_activity,
      r.rework_status,
      r.rework_started_at,
      r.rework_finished_at,
      r.rework_duration_hours,
      r.rework_attributed_labor_hours,
      r.rework_pause_hours,
      r.rework_reason,
      r.correction_notes,
      r.related_qa_qc_reference,
      r.data_source,
      r.data_review_required,
      r.data_review_flags,
      r.last_updated_at,
    ]);
  }

  function buildSummaryCsv(reportBody) {
    return csvLines(SUMMARY_COLUMNS, (reportBody && reportBody.unique_summary) || [], (r) => [
      r.aggregation_grain,
      r.tank_number,
      r.piece_number,
      r.unique_rework_labor_hours,
      r.correction_event_count,
      r.data_review_required,
      r.data_review_flags,
    ]);
  }

  function historicalFilename(ymd) {
    return `production-planning-rework-${String(ymd || '')}.csv`;
  }

  return {
    SCHEMA_VERSION,
    CSV_COLUMNS,
    SUMMARY_COLUMNS,
    FUTURE_AUTOMATION,
    buildReport,
    buildCsv,
    buildSummaryCsv,
    csvSafeText,
    historicalFilename,
    normalizeScope,
  };
}

module.exports = {
  createProductionPlanningReworkExport,
  SCHEMA_VERSION,
  CSV_COLUMNS,
  SUMMARY_COLUMNS,
  FUTURE_AUTOMATION,
};
