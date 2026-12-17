'use strict';

/**
 * Combined Production Planning CSV (read-only), Phase 4.3.1.
 *
 * One row per eligible tank (same population and order as the tank report).
 * Foundation = the existing 40 tank columns (names, order and values preserved),
 * followed by FAB piece columns, pause tank-level columns, rework tank-level
 * columns and combined review columns.
 *
 * This module only joins structured report bodies produced by the existing
 * builders (tank, piece, pause, rework). It never recalculates labor.
 *
 * Joins (always by tank_id):
 *   tank   -> tank._meta.tank_id
 *   piece  -> piece._meta.tank_id
 *   pause  -> pause.tank_id
 *   rework -> rework._meta.tank_id, else tank_number mapped through the tank report
 *             (unique_summary rows only carry tank_number)
 *
 * schema_version production_planning_combined_export_v1.0
 */

const { createProductionPlanningExport } = require('./production-planning-export');

const SCHEMA_VERSION = 'production_planning_combined_export_v1.0';
const REPORT_NAME = 'production_planning_combined_export';
const MAX_SUPPORTED_PIECES = 8;

/**
 * Tank foundation: [CSV column, row key]. Column names/order must match the tank
 * export's CSV_COLUMNS exactly (verified at load so drift fails loudly).
 */
const TANK_FIELDS = Object.freeze([
  ['Tank Number', 'tank_number'],
  ['Customer', 'customer'],
  ['Model', 'model'],
  ['Piece Count', 'piece_count'],
  ['Production Status', 'production_status'],
  ['FAB Status', 'fab_status'],
  ['FAB Started At', 'fab_started_at'],
  ['FAB Finished At', 'fab_finished_at'],
  ['FAB Production Hours', 'fab_production_hours'],
  ['FAB Labor Hours', 'fab_labor_hours'],
  ['Assembly Status', 'assembly_status'],
  ['Assembly Started At', 'assembly_started_at'],
  ['Assembly Finished At', 'assembly_finished_at'],
  ['Assembly Duration Hours', 'assembly_duration_hours'],
  ['Assembly Labor Hours', 'assembly_labor_hours'],
  ['Testing Required', 'testing_required'],
  ['Testing Status', 'testing_status'],
  ['Testing Started At', 'testing_started_at'],
  ['Testing Finished At', 'testing_finished_at'],
  ['Testing Duration Hours', 'testing_duration_hours'],
  ['Testing Labor Hours', 'testing_labor_hours'],
  ['QA/QC Status', 'qa_qc_status'],
  ['QA/QC Started At', 'qa_qc_started_at'],
  ['QA/QC Finished At', 'qa_qc_finished_at'],
  ['Dome Install Status', 'dome_install_status'],
  ['Dome Install Finished At', 'dome_install_finished_at'],
  ['Bulkhead Status', 'bulkhead_status'],
  ['Bulkhead Finished At', 'bulkhead_finished_at'],
  ['Tank Finished At', 'tank_finished_at'],
  ['Total Labor Hours', 'total_labor_hours'],
  ['Data Review Required', 'data_review_required'],
  ['Data Review Flags', 'data_review_flags'],
  ['Longest Session Hours', 'longest_session_hours'],
  ['Last Updated At', 'last_updated_at'],
  ['QA/QC Notes', 'qa_qc_notes'],
  ['QA/QC Affected Parts', 'qa_qc_affected_parts'],
  ['QA/QC Issue Count', 'qa_qc_issue_count'],
  ['QA/QC Open Issues', 'qa_qc_open_issues'],
  ['QA/QC Latest Note At', 'qa_qc_latest_note_at'],
  ['QA/QC Correction Status', 'qa_qc_correction_status'],
]);

const PIECE_FIELD_DEFS = Object.freeze([
  ['Status', 'status'],
  ['Started At', 'started_at'],
  ['Finished At', 'finished_at'],
  ['Production Hours', 'production_hours'],
  ['Labor Hours', 'labor_hours'],
]);

const PIECE_FIELDS = Object.freeze(
  (() => {
    const out = [];
    for (let n = 1; n <= MAX_SUPPORTED_PIECES; n += 1) {
      for (const [label, suffix] of PIECE_FIELD_DEFS) {
        out.push([`FAB Piece ${n} ${label}`, `fab_piece_${n}_${suffix}`]);
      }
    }
    return out;
  })()
);

const PIECE_SUMMARY_FIELDS = Object.freeze([
  ['FAB Pieces Total', 'fab_pieces_total'],
  ['FAB Pieces Finished', 'fab_pieces_finished'],
  ['FAB Pieces Started', 'fab_pieces_started'],
  ['FAB Pieces Paused', 'fab_pieces_paused'],
  ['FAB Pieces Not Started', 'fab_pieces_not_started'],
  ['FAB Pieces Unknown', 'fab_pieces_unknown'],
  ['FAB Extra Pieces Detail', 'fab_extra_pieces_detail'],
  ['FAB Extra Pieces Review Flags', 'fab_extra_pieces_review_flags'],
]);

const PAUSE_FIELDS = Object.freeze([
  ['Production Pause Event Count', 'pause_event_count'],
  ['Open Pause Event Count', 'open_pause_count'],
  ['Recorded Pause Duration Hours', 'recorded_pause_duration_hours'],
  ['Pause Duration Complete', 'pause_duration_complete'],
  ['Latest Pause Category', 'latest_pause_category'],
  ['Latest Pause Reason', 'latest_pause_reason'],
  ['Latest Pause Started At', 'latest_pause_started_at'],
  ['Latest Pause Ended At', 'latest_pause_ended_at'],
  ['Pause Reasons Summary', 'pause_reasons_summary'],
  ['Pause Details JSON', 'pause_details_json'],
  ['Pause Data Review Required', 'pause_data_review_required'],
  ['Pause Data Review Flags', 'pause_data_review_flags'],
]);

const REWORK_FIELDS = Object.freeze([
  ['Worker Rework Event Count', 'rework_event_count'],
  ['Open Worker Rework Event Count', 'open_rework_event_count'],
  ['Worker Rework Attributed Labor Hours', 'worker_rework_attributed_labor_hours'],
  ['Unique Worker Rework Labor Hours', 'unique_worker_rework_labor_hours'],
  ['Worker Rework Labor Complete', 'worker_rework_labor_complete'],
  ['Latest Rework Reason', 'latest_rework_reason'],
  ['Latest Rework Started At', 'latest_rework_started_at'],
  ['Latest Rework Finished At', 'latest_rework_finished_at'],
  ['Rework Reasons Summary', 'rework_reasons_summary'],
  ['Worker Rework Details JSON', 'worker_rework_details_json'],
  ['Rework Data Review Required', 'rework_data_review_required'],
  ['Rework Data Review Flags', 'rework_data_review_flags'],
]);

const COMBINED_REVIEW_FIELDS = Object.freeze([
  ['Combined Data Review Required', 'combined_data_review_required'],
  ['Combined Data Review Flags', 'combined_data_review_flags'],
  ['Combined Data Review Sources', 'combined_data_review_sources'],
]);

const COLUMN_DEFS = Object.freeze([
  ...TANK_FIELDS,
  ...PIECE_FIELDS,
  ...PIECE_SUMMARY_FIELDS,
  ...PAUSE_FIELDS,
  ...REWORK_FIELDS,
  ...COMBINED_REVIEW_FIELDS,
]);

const COMBINED_CSV_COLUMNS = Object.freeze(COLUMN_DEFS.map((d) => d[0]));
const COLUMN_KEYS = Object.freeze(COLUMN_DEFS.map((d) => d[1]));

// Fail loudly if the tank foundation ever drifts from the tank export schema.
(function assertTankFoundation() {
  const tankColumns = createProductionPlanningExport(null, {}).CSV_COLUMNS;
  const expected = TANK_FIELDS.map((d) => d[0]);
  const same =
    Array.isArray(tankColumns) &&
    tankColumns.length === expected.length &&
    tankColumns.every((c, i) => c === expected[i]);
  if (!same) {
    throw new Error('production-planning-combined-export: tank foundation columns do not match production-planning-export CSV_COLUMNS');
  }
})();

const PIECE_STATUS_BUCKETS = Object.freeze({
  FINISHED: 'fab_pieces_finished',
  STARTED: 'fab_pieces_started',
  PAUSED: 'fab_pieces_paused',
  NOT_STARTED: 'fab_pieces_not_started',
});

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

function str(v) {
  return v == null ? '' : String(v);
}

function upper(v) {
  return str(v).trim().toUpperCase();
}

function positiveInt(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Strict numeric parse: blank / non-numeric / negative are NOT zero, they are unknown. */
function knownHoursToCents(v) {
  if (v == null) return null;
  const text = String(v).trim();
  if (text === '') return null;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

function centsToHours(cents) {
  return (cents / 100).toFixed(2);
}

function splitFlags(v) {
  return str(v)
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
}

function unwrapBody(report) {
  if (!report || typeof report !== 'object') return null;
  if (report.body && typeof report.body === 'object') {
    return report.ok === false ? null : report.body;
  }
  if (report.ok === false) return null;
  return report;
}

function pushTo(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

/** Collects review flags per originating source for one tank row. */
function createFlagCollector() {
  const bySource = new Map();
  return {
    add(source, flag) {
      if (!flag) return;
      if (!bySource.has(source)) bySource.set(source, new Set());
      bySource.get(source).add(flag);
    },
    addMany(source, flags) {
      for (const f of flags) this.add(source, f);
    },
    flagsFor(source) {
      return [...(bySource.get(source) || [])].sort();
    },
    all() {
      const out = new Set();
      for (const set of bySource.values()) for (const f of set) out.add(f);
      return [...out].sort();
    },
    sources() {
      return [...bySource.entries()]
        .filter(([, set]) => set.size > 0)
        .map(([s]) => s)
        .sort();
    },
  };
}

function rowReviewFlags(row) {
  const flags = splitFlags(row && row.data_review_flags);
  if (!flags.length && upper(row && row.data_review_required) === 'TRUE') return ['DATA_REVIEW_REQUIRED'];
  return flags;
}

function blankFields(defs) {
  const out = {};
  for (const [, key] of defs) out[key] = '';
  return out;
}

function parsePieceNumber(row) {
  const raw = row && row.piece_number != null && row.piece_number !== '' ? row.piece_number : row && row._meta && row._meta.piece_number;
  if (raw == null || String(raw).trim() === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) ? n : null;
}

function buildPieceFields(tankId, pieceRows, available, collector) {
  const fields = { ...blankFields(PIECE_FIELDS), ...blankFields(PIECE_SUMMARY_FIELDS) };
  if (!available) {
    collector.add('PIECE', 'PIECE_REPORT_UNAVAILABLE');
    return fields;
  }

  const inRange = new Map();
  const extras = [];
  const extraFlags = new Set();

  for (const row of pieceRows) {
    const n = parsePieceNumber(row);
    const rowFlags = rowReviewFlags(row);
    collector.addMany('PIECE', rowFlags);
    if (n != null && n >= 1 && n <= MAX_SUPPORTED_PIECES) {
      if (inRange.has(n)) {
        // First row wins (report order); flag the duplicate rather than guessing.
        collector.add('PIECE', 'DUPLICATE_PIECE_ROW');
        continue;
      }
      inRange.set(n, row);
    } else {
      extras.push({
        piece_number: n != null ? n : str(row && row.piece_number),
        fab_piece_status: str(row && row.fab_piece_status),
        piece_started_at: str(row && row.piece_started_at),
        piece_finished_at: str(row && row.piece_finished_at),
        piece_production_hours: str(row && row.piece_production_hours),
        piece_labor_hours: str(row && row.piece_labor_hours),
        data_review_flags: rowFlags.join('|'),
      });
      extraFlags.add('PIECE_NUMBER_OUT_OF_RANGE');
      for (const f of rowFlags) extraFlags.add(f);
    }
  }

  const counts = {
    fab_pieces_total: inRange.size,
    fab_pieces_finished: 0,
    fab_pieces_started: 0,
    fab_pieces_paused: 0,
    fab_pieces_not_started: 0,
    fab_pieces_unknown: 0,
  };

  for (let n = 1; n <= MAX_SUPPORTED_PIECES; n += 1) {
    const row = inRange.get(n);
    if (!row) continue;
    const status = upper(row.fab_piece_status);
    fields[`fab_piece_${n}_status`] = status;
    fields[`fab_piece_${n}_started_at`] = str(row.piece_started_at);
    fields[`fab_piece_${n}_finished_at`] = str(row.piece_finished_at);
    fields[`fab_piece_${n}_production_hours`] = str(row.piece_production_hours);
    fields[`fab_piece_${n}_labor_hours`] = str(row.piece_labor_hours);
    counts[PIECE_STATUS_BUCKETS[status] || 'fab_pieces_unknown'] += 1;
  }

  for (const [key, value] of Object.entries(counts)) fields[key] = String(value);

  if (!inRange.size && !extras.length) collector.add('PIECE', 'MISSING_PIECE_ROWS');

  if (extras.length) {
    extras.sort((a, b) => {
      const an = typeof a.piece_number === 'number' ? a.piece_number : Number.MAX_SAFE_INTEGER;
      const bn = typeof b.piece_number === 'number' ? b.piece_number : Number.MAX_SAFE_INTEGER;
      return an - bn;
    });
    fields.fab_extra_pieces_detail = JSON.stringify(extras);
    fields.fab_extra_pieces_review_flags = [...extraFlags].sort().join('|');
    collector.add('PIECE', 'EXTRA_PIECES_PRESENT');
    collector.add('PIECE', 'PIECE_NUMBER_OUT_OF_RANGE');
  }

  return fields;
}

function buildPauseFields(pauseRows, available, collector) {
  const fields = blankFields(PAUSE_FIELDS);
  if (!available) {
    collector.add('PAUSE', 'PAUSE_REPORT_UNAVAILABLE');
    return fields;
  }

  let sumCents = 0;
  let complete = true;
  let open = 0;
  const reasons = new Map();
  let latest = null;
  let latestStart = -1;

  const detail = [];
  for (const row of pauseRows) {
    collector.addMany('PAUSE', rowReviewFlags(row));
    if (upper(row.pause_status) === 'OPEN') open += 1;
    const label = str(row.pause_reason).trim() || 'UNKNOWN';
    reasons.set(label, (reasons.get(label) || 0) + 1);
    const startMs = Date.parse(row.pause_started_at || '') || 0;
    if (startMs >= latestStart) {
      latestStart = startMs;
      latest = row;
    }
    const cents = knownHoursToCents(row.pause_duration_hours);
    if (cents == null) complete = false;
    else sumCents += cents;
    detail.push({
      department: str(row.department),
      piece_number: row.piece_number == null ? '' : String(row.piece_number),
      machine: str(row.machine),
      pause_category: str(row.pause_category),
      pause_reason: str(row.pause_reason),
      original_reason_code: str(row.original_reason_code),
      pause_status: str(row.pause_status),
      started_at: str(row.pause_started_at),
      ended_at: str(row.pause_ended_at),
      duration_hours: row.pause_duration_hours == null ? '' : String(row.pause_duration_hours),
      notes: str(row.pause_notes),
      data_source: str(row.data_source),
      data_review_flags: str(row.data_review_flags),
    });
  }

  if (!complete) collector.add('PAUSE', 'INCOMPLETE_PAUSE_DURATION');

  fields.pause_event_count = String(pauseRows.length);
  fields.open_pause_count = String(open);
  // Known durations only; a blank duration is never treated as 0.
  // This sum is recorded event durations, not unique tank downtime.
  fields.recorded_pause_duration_hours = pauseRows.length ? centsToHours(sumCents) : '0.00';
  fields.pause_duration_complete = complete ? 'TRUE' : 'FALSE';
  if (latest) {
    fields.latest_pause_category = str(latest.pause_category);
    fields.latest_pause_reason = str(latest.pause_reason);
    fields.latest_pause_started_at = str(latest.pause_started_at);
    fields.latest_pause_ended_at = str(latest.pause_ended_at);
  }
  fields.pause_reasons_summary = [...reasons.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([label, n]) => `${label}: ${n}`)
    .join('; ');
  fields.pause_details_json = JSON.stringify(detail);
  const pauseFlags = collector.flagsFor('PAUSE');
  fields.pause_data_review_required = pauseFlags.length ? 'TRUE' : 'FALSE';
  fields.pause_data_review_flags = pauseFlags.join('|');
  return fields;
}

function buildReworkFields(tankId, tankNumberKey, tankNumberAmbiguous, reworkRows, tankSummaryRows, available, collector) {
  const fields = blankFields(REWORK_FIELDS);
  if (!available) {
    collector.add('REWORK', 'REWORK_REPORT_UNAVAILABLE');
    return fields;
  }

  let sumCents = 0;
  let complete = true;
  let open = 0;
  const reasons = new Map();
  let latest = null;
  let latestStart = -1;
  const detail = [];
  for (const row of reworkRows) {
    collector.addMany('REWORK', rowReviewFlags(row));
    const status = upper(row.rework_status);
    if (status === 'STARTED' || status === 'PAUSED') open += 1;
    const reasonLabel = str(row.rework_reason).trim() || str(row.rework_activity).trim() || 'UNKNOWN';
    reasons.set(reasonLabel, (reasons.get(reasonLabel) || 0) + 1);
    const startMs = Date.parse(row.rework_started_at || '') || 0;
    if (startMs >= latestStart) {
      latestStart = startMs;
      latest = row;
    }
    const cents = knownHoursToCents(row.rework_attributed_labor_hours);
    if (cents == null) complete = false;
    else sumCents += cents;
    detail.push({
      rework_event_id: str(row.rework_event_id),
      department: str(row.department),
      piece_number: row.piece_number == null ? '' : String(row.piece_number),
      machine: str(row.machine),
      rework_activity: str(row.rework_activity),
      rework_status: str(row.rework_status),
      started_at: str(row.rework_started_at),
      finished_at: str(row.rework_finished_at),
      duration_hours: row.rework_duration_hours == null ? '' : String(row.rework_duration_hours),
      attributed_labor_hours:
        row.rework_attributed_labor_hours == null ? '' : String(row.rework_attributed_labor_hours),
      pause_hours: row.rework_pause_hours == null ? '' : String(row.rework_pause_hours),
      rework_reason: str(row.rework_reason),
      correction_notes: str(row.correction_notes),
      related_qa_qc_reference: str(row.related_qa_qc_reference),
      data_review_flags: str(row.data_review_flags),
    });
  }
  if (!complete) collector.add('REWORK', 'INCOMPLETE_REWORK_LABOR');

  // Unique labor comes ONLY from the TANK-grain summary row for this tank.
  // PIECE and ALL_TANKS grains are never used here.
  let unique = '';
  if (tankNumberAmbiguous) {
    if (reworkRows.length || tankSummaryRows.length) collector.add('REWORK', 'AMBIGUOUS_TANK_NUMBER_JOIN');
  } else if (tankSummaryRows.length === 1) {
    const summary = tankSummaryRows[0];
    collector.addMany('REWORK', rowReviewFlags(summary));
    const cents = knownHoursToCents(summary.unique_rework_labor_hours);
    if (cents == null) {
      collector.add('REWORK', 'INCOMPLETE_REWORK_UNIQUE_LABOR');
    } else {
      unique = centsToHours(cents);
    }
  } else if (tankSummaryRows.length > 1) {
    collector.add('REWORK', 'DUPLICATE_REWORK_UNIQUE_SUMMARY');
  } else if (reworkRows.length) {
    collector.add('REWORK', 'MISSING_REWORK_UNIQUE_SUMMARY');
  } else {
    // No rework events for this tank: there is genuinely no unique rework labor.
    unique = '0.00';
  }

  fields.rework_event_count = String(reworkRows.length);
  fields.open_rework_event_count = String(open);
  fields.worker_rework_attributed_labor_hours = reworkRows.length ? centsToHours(sumCents) : '0.00';
  fields.worker_rework_labor_complete = complete ? 'TRUE' : 'FALSE';
  fields.unique_worker_rework_labor_hours = unique;
  if (latest) {
    fields.latest_rework_reason = str(latest.rework_reason) || str(latest.rework_activity);
    fields.latest_rework_started_at = str(latest.rework_started_at);
    fields.latest_rework_finished_at = str(latest.rework_finished_at);
  }
  fields.rework_reasons_summary = [...reasons.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([label, n]) => `${label}: ${n}`)
    .join('; ');
  fields.worker_rework_details_json = JSON.stringify(detail);
  const reworkFlags = collector.flagsFor('REWORK');
  fields.rework_data_review_required = reworkFlags.length ? 'TRUE' : 'FALSE';
  fields.rework_data_review_flags = reworkFlags.join('|');
  return fields;
}

/**
 * Pure join of already-built report results. Never recalculates labor.
 * Each source may be a builder result ({ok,status,body}) or just a body.
 */
function buildCombinedReportFromSources(sources = {}, options = {}) {
  const { tankReport, pieceReport, pauseReport, reworkReport } = sources || {};
  const nowIso = options.nowIso || (() => new Date().toISOString());

  if (tankReport && tankReport.ok === false) return tankReport;
  const tankBody = unwrapBody(tankReport);
  if (!tankBody) {
    return {
      ok: false,
      status: 500,
      body: { ok: false, error: 'missing_tank_report', message: 'Tank report is required for the combined export.' },
    };
  }

  const pieceBody = unwrapBody(pieceReport);
  const pauseBody = unwrapBody(pauseReport);
  const reworkBody = unwrapBody(reworkReport);

  const tankRows = Array.isArray(tankBody.rows) ? tankBody.rows : [];

  // Eligible tanks: report order, one row per tank_id (first occurrence wins).
  const eligible = [];
  const seenTankIds = new Set();
  let duplicateTankRows = 0;
  for (const row of tankRows) {
    const tankId = positiveInt(row && row._meta && row._meta.tank_id);
    if (tankId != null) {
      if (seenTankIds.has(tankId)) {
        duplicateTankRows += 1;
        continue;
      }
      seenTankIds.add(tankId);
    }
    eligible.push({ row, tankId });
  }

  // tank_number -> tank_id map (rework summary rows only carry tank_number).
  const idsByTankNumber = new Map();
  for (const { row, tankId } of eligible) {
    if (tankId == null) continue;
    const key = str(row.tank_number).trim();
    if (!key) continue;
    if (!idsByTankNumber.has(key)) idsByTankNumber.set(key, new Set());
    idsByTankNumber.get(key).add(tankId);
  }
  const ambiguousTankNumbers = new Set();
  const tankIdByNumber = new Map();
  for (const [key, ids] of idsByTankNumber.entries()) {
    if (ids.size === 1) tankIdByNumber.set(key, [...ids][0]);
    else ambiguousTankNumbers.add(key);
  }

  const diagnostics = {
    eligible_tank_count: eligible.length,
    duplicate_tank_rows_ignored: duplicateTankRows,
    piece_rows_unmatched: 0,
    pause_rows_unmatched: 0,
    rework_rows_unmatched: 0,
    rework_summary_rows_unmatched: 0,
  };

  const piecesByTank = new Map();
  if (pieceBody) {
    for (const row of Array.isArray(pieceBody.rows) ? pieceBody.rows : []) {
      const tid = positiveInt(row && row._meta && row._meta.tank_id);
      if (tid == null || !seenTankIds.has(tid)) {
        diagnostics.piece_rows_unmatched += 1;
        continue;
      }
      pushTo(piecesByTank, tid, row);
    }
  }

  const pausesByTank = new Map();
  if (pauseBody) {
    for (const row of Array.isArray(pauseBody.rows) ? pauseBody.rows : []) {
      const tid = positiveInt(row && row.tank_id);
      if (tid == null || !seenTankIds.has(tid)) {
        diagnostics.pause_rows_unmatched += 1;
        continue;
      }
      pushTo(pausesByTank, tid, row);
    }
  }

  const reworkByTank = new Map();
  const reworkTankSummaryByTank = new Map();
  if (reworkBody) {
    for (const row of Array.isArray(reworkBody.rows) ? reworkBody.rows : []) {
      let tid = positiveInt(row && row._meta && row._meta.tank_id);
      if (tid == null) {
        const key = str(row && row.tank_number).trim();
        tid = tankIdByNumber.has(key) ? tankIdByNumber.get(key) : null;
      }
      if (tid == null || !seenTankIds.has(tid)) {
        diagnostics.rework_rows_unmatched += 1;
        continue;
      }
      pushTo(reworkByTank, tid, row);
    }

    for (const row of Array.isArray(reworkBody.unique_summary) ? reworkBody.unique_summary : []) {
      // Only TANK grain is per-tank. PIECE and ALL_TANKS are never copied onto tanks.
      if (upper(row && row.aggregation_grain) !== 'TANK') continue;
      let tid = positiveInt(row && row._meta && row._meta.tank_id);
      if (tid == null) {
        const key = str(row && row.tank_number).trim();
        tid = tankIdByNumber.has(key) ? tankIdByNumber.get(key) : null;
      }
      if (tid == null || !seenTankIds.has(tid)) {
        diagnostics.rework_summary_rows_unmatched += 1;
        continue;
      }
      pushTo(reworkTankSummaryByTank, tid, row);
    }
  }

  const rows = [];
  for (const { row: tankRow, tankId } of eligible) {
    const collector = createFlagCollector();
    const out = {};
    for (const [, key] of TANK_FIELDS) out[key] = tankRow[key] == null ? '' : tankRow[key];

    collector.addMany('TANK', rowReviewFlags(tankRow));
    if (tankId == null) collector.add('COMBINED', 'MISSING_TANK_ID');
    if (Number(tankRow.piece_count) > MAX_SUPPORTED_PIECES) {
      collector.add('COMBINED', 'PIECE_COUNT_EXCEEDS_SUPPORTED_MAX');
    }

    const numberKey = str(tankRow.tank_number).trim();
    Object.assign(
      out,
      buildPieceFields(tankId, tankId == null ? [] : piecesByTank.get(tankId) || [], !!pieceBody, collector),
      buildPauseFields(tankId == null ? [] : pausesByTank.get(tankId) || [], !!pauseBody, collector),
      buildReworkFields(
        tankId,
        numberKey,
        ambiguousTankNumbers.has(numberKey),
        tankId == null ? [] : reworkByTank.get(tankId) || [],
        tankId == null ? [] : reworkTankSummaryByTank.get(tankId) || [],
        !!reworkBody,
        collector
      )
    );

    const combinedFlags = collector.all();
    out.combined_data_review_required = combinedFlags.length ? 'TRUE' : 'FALSE';
    out.combined_data_review_flags = combinedFlags.join('|');
    out.combined_data_review_sources = collector.sources().join('|');
    out._meta = { tank_id: tankId };
    rows.push(out);
  }

  return {
    ok: true,
    status: 200,
    body: {
      ok: true,
      report: REPORT_NAME,
      schema_version: SCHEMA_VERSION,
      scope: tankBody.scope,
      start_date: tankBody.start_date,
      end_date: tankBody.end_date,
      timezone: tankBody.timezone || 'America/Chicago',
      max_supported_pieces: MAX_SUPPORTED_PIECES,
      columns: COMBINED_CSV_COLUMNS.slice(),
      rows,
      tank_numbers: rows.map((r) => r.tank_number),
      source_schema_versions: {
        tank: tankBody.schema_version || '',
        piece: (pieceBody && pieceBody.schema_version) || '',
        pause: (pauseBody && pauseBody.schema_version) || '',
        rework: (reworkBody && reworkBody.schema_version) || '',
      },
      join_diagnostics: diagnostics,
      generated_at: nowIso(),
      aggregation_note:
        'Piece, pause and rework values are copied or summed from the existing reports; labor is not recalculated. Recorded Pause Duration Hours and Worker Rework Attributed Labor Hours sum known values only (see the Complete columns). Unique Worker Rework Labor Hours comes only from the TANK-grain rework summary.',
    },
  };
}

function buildCsv(reportBody) {
  const rows = (reportBody && reportBody.rows) || [];
  const lines = [COMBINED_CSV_COLUMNS.map(csvCell).join(',')];
  for (const r of rows) {
    lines.push(COLUMN_KEYS.map((key) => csvCell(r[key])).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

function createProductionPlanningCombinedExport(pool, deps = {}) {
  const nowIso = deps.nowIso || (() => new Date().toISOString());
  const planningExport = deps.planningExport;

  // Builders may be injected; otherwise they are created on the shared tank builder.
  let pieceExport = deps.pieceExport;
  let pauseExport = deps.pauseExport;
  let reworkExport = deps.reworkExport;

  function resolveBuilders() {
    if (!planningExport) return false;
    if (!pieceExport) {
      const { createProductionPlanningPieceExport } = require('./production-planning-piece-export');
      pieceExport = createProductionPlanningPieceExport(pool, { planningExport, nowIso });
    }
    if (!pauseExport) {
      const { createProductionPlanningPauseExport } = require('./production-planning-pause-export');
      pauseExport = createProductionPlanningPauseExport(pool, { planningExport, nowIso });
    }
    if (!reworkExport) {
      const { createProductionPlanningReworkExport } = require('./production-planning-rework-export');
      reworkExport = createProductionPlanningReworkExport(pool, { planningExport, nowIso });
    }
    return true;
  }

  async function buildReport(options = {}) {
    if (!resolveBuilders() || typeof planningExport.buildReport !== 'function') {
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

    // One shared tank report keeps every source on the same eligible population.
    const sharedOptions = { ...options, scope, startDate, endDate };
    delete sharedOptions.tankReport;
    const tankReport =
      options.tankReport && options.tankReport.ok ? options.tankReport : await planningExport.buildReport(sharedOptions);
    if (!tankReport.ok) return tankReport;

    const withShared = { ...sharedOptions, tankReport };
    const pieceReport = await pieceExport.buildReport(withShared);
    if (!pieceReport.ok) return pieceReport;
    const pauseReport = await pauseExport.buildReport(withShared);
    if (!pauseReport.ok) return pauseReport;
    const reworkReport = await reworkExport.buildReport(withShared);
    if (!reworkReport.ok) return reworkReport;

    return buildCombinedReportFromSources({ tankReport, pieceReport, pauseReport, reworkReport }, { nowIso });
  }

  return {
    SCHEMA_VERSION,
    MAX_SUPPORTED_PIECES,
    COMBINED_CSV_COLUMNS,
    buildReport,
    buildCsv,
    buildCombinedReportFromSources: (sources) => buildCombinedReportFromSources(sources, { nowIso }),
    csvSafeText,
    normalizeScope,
  };
}

module.exports = {
  SCHEMA_VERSION,
  MAX_SUPPORTED_PIECES,
  COMBINED_CSV_COLUMNS,
  buildCombinedReportFromSources,
  buildCsv,
  csvSafeText,
  createProductionPlanningCombinedExport,
};
