'use strict';

/**
 * FAB piece-level Production Planning CSV (read-only).
 * One row per tank piece. Does not change the 40-column tank export.
 *
 * schema_version fab_piece_export_v1.0
 *
 * Piece Labor Hours are attributed to the individual piece. The same employee
 * minute is counted once within a piece, but labor on overlapping pieces is
 * attributed to each piece. Summed piece labor is not unique tank labor and
 * is not employee payroll hours.
 */

const canon = require('./canonical-fab-labor');
const { TANK_TOTAL_RUNNING_PHASE_CODES } = require('./phase1-production-logic');
const { createLaborHourCorrection, SOURCE_KINDS, correctionKey } = require('./labor-hour-correction');

const SCHEMA_VERSION = 'fab_piece_export_v1.0';

const CSV_COLUMNS = Object.freeze([
  'Tank Number',
  'Customer',
  'Model',
  'Piece Number',
  'Piece Count',
  'Piece Label',
  'Tank Production Status',
  'FAB Piece Status',
  'FAB Workflow Type',
  'Piece Started At',
  'Piece Finished At',
  'Piece Production Hours',
  'Piece Labor Hours',
  'Piece QA/QC Downtime Hours',
  'Current Pause Reason',
  'QA/QC Notes',
  'Data Review Required',
  'Data Review Flags',
  'Last Updated At',
]);

const FUTURE_AUTOMATION = Object.freeze({
  destinationFolder: 'Daily Production Scans',
  latestFilename: 'production-planning-pieces-latest.csv',
  historicalFilenamePattern: 'production-planning-pieces-YYYY-MM-DD.csv',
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

function createProductionPlanningPieceExport(pool, deps = {}) {
  const planningExport = deps.planningExport;
  const nowIso = deps.nowIso || (() => new Date().toISOString());
  const lhc = deps.laborHourCorrection || createLaborHourCorrection(pool, { nowIso });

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

  function roundHours2(ms) {
    const hours = Math.max(0, Number(ms) || 0) / 3600000;
    return Math.round(hours * 100) / 100;
  }

  function formatHours2(ms) {
    if (ms == null || !Number.isFinite(Number(ms))) return '';
    return roundHours2(ms).toFixed(2);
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

  function pieceLabel(pieceNumber, pieceCount) {
    return `Piece ${pieceNumber} of ${pieceCount}`;
  }

  function workflowType(sessions) {
    let phase = false;
    let simplified = false;
    for (const row of sessions) {
      if (canon.sessionWorkflowKind(row) === canon.FAB_WORKFLOW.SIMPLIFIED) simplified = true;
      else phase = true;
    }
    if (phase && simplified) return 'MIXED';
    if (simplified) return 'SIMPLIFIED';
    if (phase) return 'PHASE_BASED';
    return '';
  }

  function countsTowardPieceProduction(row) {
    const code = String(row.activity_code || '').trim().toUpperCase();
    if (code === 'PART_COMPLETE') return false;
    if (code === 'DOME_INSTALL' && canon.sessionWorkflowKind(row) === canon.FAB_WORKFLOW.SIMPLIFIED) {
      return false;
    }
    return TANK_TOTAL_RUNNING_PHASE_CODES.has(code);
  }

  function resolvePieceNumber(session, tank, piecesByNumber) {
    const pieceCount = Math.max(1, Number(tank.piece_count) || 1);
    if (session.piece_id != null) {
      for (const piece of piecesByNumber.values()) {
        if (Number(piece.id) === Number(session.piece_id)) return Number(piece.piece_number);
      }
    }
    if (session.piece_number != null && String(session.piece_number).trim() !== '') {
      const n = Number(session.piece_number);
      if (Number.isInteger(n) && n >= 1 && n <= 8) return n;
      return null;
    }
    // Single-piece historical sessions without a stored piece number belong to piece 1.
    if (pieceCount === 1 && (session.piece_number == null || session.piece_id == null)) return 1;
    return null;
  }

  function pauseLabel(reason, downtimeCode) {
    const key = norm(reason);
    if (!key) return 'UNKNOWN';
    const base = PAUSE_LABELS[key] || key;
    if (key === 'downtime' && downtimeCode) return `${base}: ${downtimeCode}`;
    return base;
  }

  async function loadPieces(tankIds) {
    const map = new Map();
    if (!tankIds.length) return map;
    const { rows } = await pool.query(
      `SELECT id, tank_id, piece_number, status, started_at, completed_at, updated_at
       FROM tank_pieces
       WHERE tank_id = ANY($1::bigint[])
       ORDER BY tank_id, piece_number, id`,
      [tankIds]
    );
    for (const row of rows) {
      const tid = Number(row.tank_id);
      if (!map.has(tid)) map.set(tid, []);
      map.get(tid).push(row);
    }
    return map;
  }

  async function loadSessions(tankIds) {
    const map = new Map();
    if (!tankIds.length) return map;
    const { rows } = await pool.query(
      `SELECT ms.*, t.name AS team_name, t.barcode AS team_barcode
       FROM machine_sessions ms
       LEFT JOIN teams t ON t.id = ms.team_id
       WHERE ms.tank_id = ANY($1::bigint[])
       ORDER BY ms.started_at ASC, ms.id ASC`,
      [tankIds]
    );
    for (const row of rows) {
      const tid = Number(row.tank_id);
      if (!map.has(tid)) map.set(tid, []);
      map.get(tid).push(row);
    }
    return map;
  }

  async function loadNotes(tankIds) {
    const notes = [];
    if (!tankIds.length) return notes;
    const { rows: alerts } = await pool.query(
      `SELECT id, tank_id, piece_number, status, notes, resolution_note, reported_at, resolved_at
       FROM alert_events
       WHERE tank_id = ANY($1::bigint[])
         AND alert_type = 'qa_qc'
       ORDER BY tank_id, reported_at ASC, id ASC`,
      [tankIds]
    );
    for (const a of alerts) {
      if (a.piece_number == null || a.piece_number === '') continue;
      if (a.notes && String(a.notes).trim()) {
        notes.push({
          tank_id: Number(a.tank_id),
          piece_number: Number(a.piece_number),
          source: `QA Alert #${a.id}`,
          source_id: Number(a.id),
          state: String(a.status || '').toUpperCase() || 'OPEN',
          at: a.reported_at,
          text: String(a.notes).trim(),
        });
      }
      if (a.resolution_note && String(a.resolution_note).trim()) {
        notes.push({
          tank_id: Number(a.tank_id),
          piece_number: Number(a.piece_number),
          source: `QA Resolution #${a.id}`,
          source_id: Number(a.id),
          state: 'RESOLVED',
          at: a.resolved_at || a.reported_at,
          text: String(a.resolution_note).trim(),
        });
      }
    }
    const { rows: prodNotes } = await pool.query(
      `SELECT id, tank_id, piece_number, note_type, body, created_at
       FROM production_notes
       WHERE tank_id = ANY($1::bigint[])
         AND LOWER(TRIM(COALESCE(note_type, ''))) IN ('quality', 'correction')
       ORDER BY tank_id, created_at ASC, id ASC`,
      [tankIds]
    );
    for (const n of prodNotes) {
      if (n.piece_number == null || n.piece_number === '') continue;
      if (!n.body || !String(n.body).trim()) continue;
      notes.push({
        tank_id: Number(n.tank_id),
        piece_number: Number(n.piece_number),
        source: `Production Note #${n.id}`,
        source_id: Number(n.id),
        state: String(n.note_type || '').toUpperCase(),
        at: n.created_at,
        text: String(n.body).trim(),
      });
    }
    return notes;
  }

  function serializeNotes(notes) {
    const seen = new Set();
    const ordered = [...notes].sort((a, b) => {
      const am = toMs(a.at) || 0;
      const bm = toMs(b.at) || 0;
      if (am !== bm) return am - bm;
      if (a.source_id !== b.source_id) return a.source_id - b.source_id;
      return String(a.source).localeCompare(String(b.source));
    });
    const lines = [];
    for (const n of ordered) {
      const key = `${n.source}|${n.source_id}|${n.state}|${n.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const when = isoOrBlank(n.at);
      const state = n.state ? ` | ${n.state}` : '';
      const whenPart = when ? ` | ${when}` : '';
      lines.push(`[Piece ${n.piece_number} | ${n.source}${state}${whenPart}] ${n.text.replace(/\r?\n/g, ' ')}`);
    }
    return lines.join('\n');
  }

  function qaDowntimeMs(sessions, pausesBySession, closeMs) {
    const intervals = [];
    let reliable = true;
    let sawQa = false;
    for (const session of sessions) {
      const pauses = pausesBySession.get(Number(session.id)) || [];
      const qaPauses = pauses.filter((p) => norm(p.pause_reason) === 'qa_qc');
      if (qaPauses.length) sawQa = true;
      const startMs = toMs(session.started_at);
      const sessionEnd = canon.sessionEndMs(session, closeMs);
      for (const p of qaPauses) {
        const ps = toMs(p.started_at);
        const pe = p.ended_at ? toMs(p.ended_at) : closeMs;
        if (ps == null || pe == null || startMs == null) {
          reliable = false;
          continue;
        }
        const cs = Math.max(startMs, ps);
        // An open QA/QC pause continues until resolve. Closed pauses stay within the session end.
        const ce = p.ended_at && sessionEnd != null ? Math.min(sessionEnd, pe) : pe;
        if (ce > cs) intervals.push({ start: cs, end: ce });
      }
      const stoppedForQa = norm(session.status) === 'stopped' && norm(session.stop_reason) === 'qa_qc';
      const finishedHadQa = norm(session.stop_reason) === 'qa_qc';
      if ((stoppedForQa || finishedHadQa) && !qaPauses.length) {
        reliable = false;
        sawQa = true;
      }
    }
    if (!sawQa) return { ms: 0, reliable: true, missing: false };
    // Incomplete pause history must not be reported as a confirmed downtime total.
    if (!reliable) return { ms: null, reliable: false, missing: true };
    return {
      ms: canon.mergeIntervalsMs(intervals),
      reliable: true,
      missing: false,
    };
  }

  function sessionHasMembershipRecords(session, context) {
    const kind = canon.sessionWorkflowKind(session);
    if (kind === canon.FAB_WORKFLOW.SIMPLIFIED) {
      const pieceNum = Number(session.piece_number) || 1;
      const cardKey = `${Number(session.tank_id)}:${Number(session.machine_id)}:${pieceNum}`;
      const cardWorkers = (context.fabWorkersByCard && context.fabWorkersByCard.get(cardKey)) || [];
      if (cardWorkers.length) return true;
      const snap = (context.stmBySession && context.stmBySession.get(Number(session.id))) || [];
      return snap.length > 0;
    }
    const mems = (context.membershipsByTeam && context.membershipsByTeam.get(Number(session.team_id))) || [];
    return mems.length > 0;
  }

  function currentPauseReason(sessions, downtimes) {
    const stopped = sessions
      .filter((s) => norm(s.status) === 'stopped')
      .sort((a, b) => {
        const am = toMs(a.stopped_at) || 0;
        const bm = toMs(b.stopped_at) || 0;
        if (am !== bm) return bm - am;
        return Number(b.id) - Number(a.id);
      });
    if (!stopped.length) return '';
    const chosen = stopped[0];
    let downtimeCode = '';
    if (norm(chosen.stop_reason) === 'downtime') {
      const open = (downtimes || []).find(
        (d) => Number(d.session_id) === Number(chosen.id) && !d.ended_at
      );
      downtimeCode = open && open.reason_code ? String(open.reason_code) : '';
    }
    return pauseLabel(chosen.stop_reason, downtimeCode);
  }

  function pieceStatus(piece, sessions, pieceRowMissing) {
    if (pieceRowMissing) {
      if (!sessions.length) return 'UNKNOWN';
      if (sessions.some((s) => norm(s.status) === 'stopped')) return 'PAUSED';
      if (sessions.some((s) => norm(s.status) === 'running' || s.started_at)) return 'STARTED';
      return 'UNKNOWN';
    }
    const status = norm(piece && piece.status);
    if (status === 'completed') return 'FINISHED';
    const openStopped = sessions.some((s) => norm(s.status) === 'stopped');
    const openRunning = sessions.some((s) => norm(s.status) === 'running');
    if (openStopped) return 'PAUSED';
    if (openRunning) return 'STARTED';
    if (sessions.length > 0 || status === 'in_progress' || (piece && piece.started_at)) return 'STARTED';
    if (!status || status === 'pending') return 'NOT_STARTED';
    return 'UNKNOWN';
  }

  async function applyCorrections(intervalsByEmployee) {
    const keys = [];
    for (const emp of intervalsByEmployee.values()) {
      for (const iv of emp.intervals) {
        keys.push({
          source_kind: SOURCE_KINDS.FAB_SESSION_EMPLOYEE,
          source_id: Number(iv.session_id),
          employee_id: Number(emp.employee_id),
        });
      }
    }
    let corrMap = new Map();
    try {
      corrMap = await lhc.getLatestCorrectionsMap(keys);
    } catch (_err) {
      corrMap = new Map();
    }
    let total = 0;
    for (const emp of intervalsByEmployee.values()) {
      const bySession = new Map();
      for (const iv of emp.intervals) {
        const sid = Number(iv.session_id) || 0;
        if (!bySession.has(sid)) bySession.set(sid, []);
        bySession.get(sid).push(iv);
      }
      const kept = [];
      let flat = 0;
      for (const [sid, sIvs] of bySession.entries()) {
        const corr = corrMap.get(correctionKey(SOURCE_KINDS.FAB_SESSION_EMPLOYEE, sid, emp.employee_id));
        if (corr) {
          const dms = Math.max(0, Number(corr.corrected_duration_ms) || 0);
          const alloc = canon.allocateCorrectedIntervals(sIvs, dms, 0, { session_id: sid });
          for (const aiv of alloc.intervals) kept.push(aiv);
          if (alloc.extraFlatItem) flat += Math.max(0, Number(alloc.extraFlatItem.duration_ms) || 0);
        } else {
          for (const iv of sIvs) kept.push(iv);
        }
      }
      total += canon.mergeIntervalsMs(kept) + flat;
    }
    return total;
  }

  async function buildPieceAccounting(tank, sessions, context, closeMs) {
    const included = sessions.filter((row) => countsTowardPieceProduction(row));
    const pieceWindows = {
      [canon.FAB_WORKFLOW.PHASE]: [],
      [canon.FAB_WORKFLOW.SIMPLIFIED]: [],
    };
    const productionIntervals = [];
    const laborByEmployee = new Map();
    let missingMembership = false;
    let laborSessions = 0;

    for (const row of included) {
      const pauses = context.pausesMap.get(Number(row.id)) || [];
      const downtimes = canon.filterDowntimesForSession(
        row,
        context.downtimesByTank.get(Number(row.tank_id)) || []
      );
      const segs = canon.computeSessionActiveSegments(row, { pauses, downtimes, closeMs });
      if (segs.endMs <= segs.startMs) continue;

      let active = segs.activeIntervals || [];
      const kind = canon.sessionWorkflowKind(row);
      const otherKind = kind === canon.FAB_WORKFLOW.PHASE ? canon.FAB_WORKFLOW.SIMPLIFIED : canon.FAB_WORKFLOW.PHASE;
      if (pieceWindows[otherKind].length && active.length) {
        active = canon.subtractIntervals(active, pieceWindows[otherKind]);
      }
      pieceWindows[kind].push(...(segs.activeIntervals || []));
      productionIntervals.push(...active);

      const workers = canon.computeWorkerSessionIntervals(row, segs, context, { closeMs });
      laborSessions += 1;
      if (!workers.length && !sessionHasMembershipRecords(row, context)) missingMembership = true;
      for (const emp of workers) {
        const eid = Number(emp.employee_id);
        if (!laborByEmployee.has(eid)) {
          laborByEmployee.set(eid, { employee_id: eid, intervals: [] });
        }
        const bucket = laborByEmployee.get(eid);
        for (const iv of emp.clippedIntervals || []) {
          bucket.intervals.push({
            start: iv.start,
            end: iv.end,
            session_id: Number(row.id),
            hourly_rate: iv.hourly_rate,
          });
        }
      }
    }

    const productionMs = canon.mergeIntervalsMs(productionIntervals);
    const laborMs = laborByEmployee.size ? await applyCorrections(laborByEmployee) : 0;
    const missingStart = included.some((row) => !row.started_at);
    return {
      productionMs,
      laborMs,
      missingMembership: missingMembership && laborSessions > 0,
      missingStart,
      laborSessions,
    };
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
      return {
        ok: false,
        status: 400,
        body: { ok: false, error: 'invalid_date', message: 'start and end must be YYYY-MM-DD.' },
      };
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
    const tankIds = tankRows
      .map((r) => Number(r._meta && r._meta.tank_id))
      .filter((n) => Number.isInteger(n) && n > 0);

    const emptyBody = {
      ok: true,
      report: 'production_planning_piece_export',
      schema_version: SCHEMA_VERSION,
      scope,
      start_date: startDate,
      end_date: endDate,
      timezone: 'America/Chicago',
      columns: CSV_COLUMNS.slice(),
      rows: [],
      tank_numbers: tankRows.map((r) => r.tank_number),
      generated_at: nowIso(),
      labor_note:
        'Piece labor is attributed to individual pieces and may overlap. Use the tank-level report for unique labor totals.',
    };

    if (!tankIds.length) {
      return { ok: true, status: 200, body: emptyBody };
    }

    const { rows: tanks } = await pool.query(
      `SELECT id, tank_number, customer, model, piece_count, status, updated_at, deleted_at
       FROM tanks
       WHERE id = ANY($1::bigint[])
         AND deleted_at IS NULL`,
      [tankIds]
    );
    const tankById = new Map(tanks.map((t) => [Number(t.id), t]));
    const statusById = new Map(
      tankRows.map((r) => [Number(r._meta && r._meta.tank_id), r.production_status || ''])
    );

    const [piecesByTank, sessionsByTank, notes] = await Promise.all([
      loadPieces(tankIds),
      loadSessions(tankIds),
      loadNotes(tankIds),
    ]);

    const allSessions = [];
    for (const list of sessionsByTank.values()) allSessions.push(...list);
    const context = await canon.preloadSessionLaborContext(pool, allSessions);
    const closeMs = Date.now();
    const downtimesByTank = context.downtimesByTank || new Map();

    const notesByPiece = new Map();
    for (const note of notes) {
      const key = `${note.tank_id}:${note.piece_number}`;
      if (!notesByPiece.has(key)) notesByPiece.set(key, []);
      notesByPiece.get(key).push(note);
    }

    const out = [];
    const seen = new Set();

    const orderedTanks = [...tankRows].sort((a, b) =>
      String(a.tank_number || '')
        .toUpperCase()
        .localeCompare(String(b.tank_number || '').toUpperCase())
    );

    for (const reportRow of orderedTanks) {
      const tid = Number(reportRow._meta && reportRow._meta.tank_id);
      const tank = tankById.get(tid);
      if (!tank) continue;
      const pieceCount = Math.min(8, Math.max(1, Number(tank.piece_count) || 1));
      const pieceRows = piecesByTank.get(tid) || [];
      const piecesByNumber = new Map();
      for (const piece of pieceRows) piecesByNumber.set(Number(piece.piece_number), piece);

      const sessions = sessionsByTank.get(tid) || [];
      const sessionsByPiece = new Map();
      let missingAssociation = false;
      for (const session of sessions) {
        const code = String(session.activity_code || '').trim().toUpperCase();
        const pieceNumber = resolvePieceNumber(session, tank, piecesByNumber);
        if (pieceNumber == null) {
          if (code !== 'PART_COMPLETE') missingAssociation = true;
          continue;
        }
        if (!sessionsByPiece.has(pieceNumber)) sessionsByPiece.set(pieceNumber, []);
        sessionsByPiece.get(pieceNumber).push(session);
        if (!piecesByNumber.has(pieceNumber) && pieceNumber >= 1 && pieceNumber <= 8) {
          piecesByNumber.set(pieceNumber, {
            id: null,
            tank_id: tid,
            piece_number: pieceNumber,
            status: null,
            started_at: null,
            completed_at: null,
            updated_at: null,
            missing_row: true,
          });
        }
      }

      const numbers = new Set();
      for (let n = 1; n <= pieceCount; n += 1) numbers.add(n);
      for (const n of piecesByNumber.keys()) {
        if (Number.isInteger(n) && n >= 1 && n <= 8) numbers.add(n);
      }
      const orderedNumbers = [...numbers].sort((a, b) => a - b);

      for (const pieceNumber of orderedNumbers) {
        const dedupeKey = `${tid}:${pieceNumber}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        const piece = piecesByNumber.get(pieceNumber) || null;
        const pieceRowMissing = !piece || piece.missing_row === true || piece.id == null;
        const pieceSessions = sessionsByPiece.get(pieceNumber) || [];
        const flags = new Set();

        if (missingAssociation) flags.add('MISSING_PIECE_ASSOCIATION');
        if (pieceRowMissing) flags.add('MISSING_PIECE_ASSOCIATION');

        const accounting = await buildPieceAccounting(tank, pieceSessions, context, closeMs);
        if (accounting.missingMembership) flags.add('MISSING_EMPLOYEE_MEMBERSHIP');

        const status = pieceStatus(piece, pieceSessions, pieceRowMissing);
        const associationUnknown = missingAssociation || (pieceRowMissing && pieceSessions.length === 0);
        const productionUnknown = associationUnknown || accounting.missingStart;
        const laborUnknown = productionUnknown || accounting.missingMembership;
        if (accounting.missingStart) flags.add('INCOMPLETE_HISTORICAL_DATA');
        if (associationUnknown) flags.add('INCOMPLETE_HISTORICAL_DATA');
        if (status === 'FINISHED' && piece && !piece.completed_at) flags.add('MISSING_COMPLETION_TIMESTAMP');
        if (piece && piece.started_at && piece.completed_at) {
          const startMs = toMs(piece.started_at);
          const endMs = toMs(piece.completed_at);
          if (startMs != null && endMs != null && endMs < startMs) flags.add('INCONSISTENT_TIMESTAMPS');
        }
        if (status === 'FINISHED' && piece && !piece.started_at) flags.add('INCOMPLETE_HISTORICAL_DATA');
        if (pieceSessions.some((s) => !s.started_at)) flags.add('INCOMPLETE_HISTORICAL_DATA');

        const qa = qaDowntimeMs(pieceSessions, context.pausesMap, closeMs);
        if (qa.missing) flags.add('INCOMPLETE_HISTORICAL_DATA');
        const qaUnknown = associationUnknown || qa.ms == null;

        const flagList = [...flags].sort();
        const workflow = workflowType(pieceSessions);
        out.push({
          tank_number: tank.tank_number || '',
          customer: tank.customer || '',
          model: tank.model || '',
          piece_number: String(pieceNumber),
          piece_count: String(pieceCount),
          piece_label: pieceLabel(pieceNumber, pieceCount),
          tank_production_status: statusById.get(tid) || '',
          fab_piece_status: status,
          fab_workflow_type: workflow,
          piece_started_at: isoOrBlank(piece && piece.started_at),
          piece_finished_at: isoOrBlank(piece && piece.completed_at),
          piece_production_hours: productionUnknown ? '' : formatHours2(accounting.productionMs),
          piece_labor_hours: laborUnknown ? '' : formatHours2(accounting.laborMs),
          piece_qa_qc_downtime_hours: qaUnknown ? '' : formatHours2(qa.ms),
          current_pause_reason: status === 'PAUSED' ? currentPauseReason(pieceSessions, downtimesByTank.get(tid) || []) : '',
          qa_qc_notes: serializeNotes(notesByPiece.get(`${tid}:${pieceNumber}`) || []),
          data_review_required: flagList.length ? 'TRUE' : 'FALSE',
          data_review_flags: flagList.join('|'),
          last_updated_at: isoOrBlank((piece && piece.updated_at) || tank.updated_at),
          _meta: {
            tank_id: tid,
            piece_number: pieceNumber,
            production_ms: accounting.productionMs,
            labor_ms: accounting.laborMs,
          },
        });
      }
    }

    out.sort((a, b) => {
      const tankCmp = String(a.tank_number || '')
        .toUpperCase()
        .localeCompare(String(b.tank_number || '').toUpperCase());
      if (tankCmp) return tankCmp;
      return Number(a.piece_number) - Number(b.piece_number);
    });

    return {
      ok: true,
      status: 200,
      body: {
        ...emptyBody,
        rows: out,
        tank_numbers: orderedTanks.map((r) => r.tank_number),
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
          r.piece_number,
          r.piece_count,
          r.piece_label,
          r.tank_production_status,
          r.fab_piece_status,
          r.fab_workflow_type,
          r.piece_started_at,
          r.piece_finished_at,
          r.piece_production_hours,
          r.piece_labor_hours,
          r.piece_qa_qc_downtime_hours,
          r.current_pause_reason,
          r.qa_qc_notes,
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
    return FUTURE_AUTOMATION.historicalFilenamePattern.replace('YYYY-MM-DD', String(ymd || ''));
  }

  return {
    SCHEMA_VERSION,
    CSV_COLUMNS,
    FUTURE_AUTOMATION,
    buildReport,
    buildCsv,
    csvSafeText,
    historicalFilename,
    normalizeScope,
  };
}

module.exports = {
  createProductionPlanningPieceExport,
  SCHEMA_VERSION,
  CSV_COLUMNS,
  FUTURE_AUTOMATION,
};
