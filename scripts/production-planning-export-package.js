'use strict';

/**
 * Phase 4.1 — five-file Production Planning export package generation + validation.
 * Reuses Manager Dashboard export builders. Does not alter CSV schemas.
 */

const crypto = require('crypto');
const { CSV_COLUMNS: PIECE_COLUMNS } = require('./production-planning-piece-export');
const { CSV_COLUMNS: PAUSE_COLUMNS } = require('./production-planning-pause-export');
const {
  CSV_COLUMNS: REWORK_COLUMNS,
  SUMMARY_COLUMNS,
} = require('./production-planning-rework-export');

const PACKAGE_FILES = Object.freeze([
  Object.freeze({
    key: 'tank',
    filename: 'production-planning.csv',
    latestFilename: 'production-planning-latest.csv',
    columns: 40,
    header: null, // resolved from builder / EXPECTED
    allowHeaderOnly: true,
    requiredPopulation: true,
  }),
  Object.freeze({
    key: 'piece',
    filename: 'production-planning-pieces.csv',
    latestFilename: 'production-planning-pieces-latest.csv',
    columns: 19,
    allowHeaderOnly: true,
    requiredPopulation: false,
  }),
  Object.freeze({
    key: 'pause',
    filename: 'production-planning-pauses.csv',
    latestFilename: 'production-planning-pauses-latest.csv',
    columns: 21,
    allowHeaderOnly: true,
    requiredPopulation: false,
  }),
  Object.freeze({
    key: 'rework',
    filename: 'production-planning-rework.csv',
    latestFilename: 'production-planning-rework-latest.csv',
    columns: 23,
    allowHeaderOnly: true,
    requiredPopulation: false,
  }),
  Object.freeze({
    key: 'rework_summary',
    filename: 'production-planning-rework-summary.csv',
    latestFilename: 'production-planning-rework-summary-latest.csv',
    columns: 7,
    allowHeaderOnly: true,
    requiredPopulation: false,
  }),
]);

const PACKAGE_SCHEMA_VERSION = 'planning_export_package_v1.0';
const COMBINED_PACKAGE_SCHEMA_VERSION = 'planning_export_combined_package_v1.0';
const EXPORT_FORMATS = Object.freeze({
  COMBINED_CSV: 'combined_csv',
  DETAILED_CSV_PACKAGE: 'detailed_csv_package',
});

const COMBINED_PACKAGE_FILE = Object.freeze({
  key: 'combined',
  filename: 'production-planning-combined.csv',
  latestFilename: 'production-planning-combined-latest.csv',
});

function normalizeExportFormat(v) {
  const s = String(v || EXPORT_FORMATS.COMBINED_CSV).trim().toLowerCase();
  if (s === 'combined_csv' || s === 'combined') return EXPORT_FORMATS.COMBINED_CSV;
  if (s === 'detailed_csv_package' || s === 'detailed' || s === 'five_file' || s === 'package') {
    return EXPORT_FORMATS.DETAILED_CSV_PACKAGE;
  }
  const err = new Error('export_format must be combined_csv or detailed_csv_package');
  err.code = 'invalid_export_format';
  err.retryable = false;
  throw err;
}

function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

function parseCsvHeader(csvText) {
  const text = String(csvText || '');
  const headerEnd = text.search(/\r?\n/);
  const headerLine = headerEnd >= 0 ? text.slice(0, headerEnd) : text;
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < headerLine.length; i += 1) {
    const ch = headerLine[i];
    if (q) {
      if (ch === '"') {
        if (headerLine[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else q = false;
      } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((h) => h.replace(/^"|"$/g, '').replace(/""/g, '"'));
}

function countDataRows(csvText) {
  const text = String(csvText || '');
  if (!text.trim()) return 0;
  // Count logical CSV records (quoted newlines do not start a new row).
  let rows = 0;
  let q = false;
  let sawHeader = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"') {
      if (q && text[i + 1] === '"') {
        i += 1;
      } else {
        q = !q;
      }
      continue;
    }
    if (!q && (ch === '\n' || (ch === '\r' && text[i + 1] !== '\n'))) {
      if (!sawHeader) sawHeader = true;
      else rows += 1;
    }
  }
  // Trailing record without final newline
  if (sawHeader) {
    const trimmed = text.replace(/\s+$/, '');
    if (trimmed && !/[\r\n]$/.test(text) && text.includes(',')) {
      /* already counted via loop when newline-terminated; builders always end with \r\n */
    }
  }
  return Math.max(0, rows);
}

function expectedHeaderFor(key) {
  // Tank headers come from the tank report body / job EXPECTED_COLUMNS at call sites.
  if (key === 'tank') return null;
  if (key === 'piece') return PIECE_COLUMNS.slice();
  if (key === 'pause') return PAUSE_COLUMNS.slice();
  if (key === 'rework') return REWORK_COLUMNS.slice();
  if (key === 'rework_summary') return SUMMARY_COLUMNS.slice();
  return null;
}

function validatePackageCsv(fileDef, csvText, expectedHeader) {
  const text = String(csvText || '');
  if (!text.includes('\n') && !text.includes('\r')) {
    return { ok: false, error: 'empty_or_invalid_csv', message: `${fileDef.filename} CSV body is empty.` };
  }
  const header = parseCsvHeader(text);
  if (header.length !== fileDef.columns) {
    return {
      ok: false,
      error: 'column_count',
      message: `${fileDef.filename}: expected ${fileDef.columns} columns, got ${header.length}.`,
    };
  }
  if (expectedHeader && expectedHeader.length === fileDef.columns) {
    for (let i = 0; i < expectedHeader.length; i += 1) {
      if (header[i] !== expectedHeader[i]) {
        return {
          ok: false,
          error: 'column_order',
          message: `${fileDef.filename}: column ${i + 1} expected "${expectedHeader[i]}", got "${header[i]}".`,
        };
      }
    }
  }
  const rowCount = countDataRows(text);
  const bytes = Buffer.byteLength(text, 'utf8');
  const digest = sha256Text(text);
  return {
    ok: true,
    filename: fileDef.filename,
    key: fileDef.key,
    column_count: header.length,
    row_count: rowCount,
    header_only: rowCount === 0,
    bytes,
    sha256: digest,
  };
}

function extractTankNumbersFromRows(rows) {
  return new Set(
    (rows || [])
      .map((r) => String(r.tank_number || r.tankNumber || '').trim().toUpperCase())
      .filter(Boolean)
  );
}

function validateCrossExportConsistency(packageParts) {
  const tankPart = packageParts.find((p) => p.key === 'tank');
  if (!tankPart) return { ok: false, error: 'missing_tank', message: 'Tank export missing from package.' };
  const tankSet = extractTankNumbersFromRows(tankPart.rows || []);
  const issues = [];
  for (const part of packageParts) {
    if (part.key === 'tank' || part.key === 'rework_summary') continue;
    const orphan = [...extractTankNumbersFromRows(part.rows || [])].filter((t) => !tankSet.has(t));
    if (orphan.length) {
      issues.push({ file: part.filename, orphan: orphan.slice(0, 20), count: orphan.length });
    }
  }
  // Rework summary tank grains (skip ALL_TANKS / blank)
  const summary = packageParts.find((p) => p.key === 'rework_summary');
  if (summary && Array.isArray(summary.rows)) {
    const orphanSummary = summary.rows
      .filter((r) => String(r.aggregation_grain || '') !== 'ALL_TANKS' && r.tank_number)
      .map((r) => String(r.tank_number).toUpperCase())
      .filter((t) => t && !tankSet.has(t));
    if (orphanSummary.length) {
      issues.push({ file: summary.filename, orphan: orphanSummary.slice(0, 20), count: orphanSummary.length });
    }
  }
  if (issues.length) {
    return {
      ok: false,
      error: 'cross_export_inconsistency',
      message: 'Detail export contains tanks outside the selected tank population.',
      issues,
    };
  }
  return { ok: true, tank_count: tankSet.size };
}

/**
 * Generate five CSVs + manifest using shared tank report and optional DB snapshot runtime.
 */
async function generatePlanningExportPackage(runtime, options = {}) {
  const started = Date.now();
  const exportRunId = options.exportRunId || `pkg_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const asOf = options.asOf || new Date().toISOString();
  const scope = String(options.scope || 'hybrid_snapshot').toLowerCase();
  const startDate = String(options.startDate || '').trim();
  const endDate = String(options.endDate || '').trim();
  const timezone = options.timezone || 'America/Chicago';
  const recentCompletedDays = Number(options.recentCompletedDays != null ? options.recentCompletedDays : 30);
  const jobKey = options.jobKey || null;
  const frequency = options.frequency || 'daily';

  if (!runtime || !runtime.planningExport || !runtime.pieceExport || !runtime.pauseExport || !runtime.reworkExport) {
    const err = new Error('Planning export package runtime is incomplete.');
    err.code = 'missing_runtime';
    err.retryable = false;
    throw err;
  }

  const tankReport =
    options.tankReport && options.tankReport.ok
      ? options.tankReport
      : await runtime.planningExport.buildReport({ startDate, endDate, scope });
  if (!tankReport.ok) {
    const err = new Error((tankReport.body && tankReport.body.message) || 'Tank export generation failed');
    err.code = (tankReport.body && tankReport.body.error) || 'export_failed';
    err.retryable = false;
    throw err;
  }

  const sharedOpts = { startDate, endDate, scope, tankReport };
  const pieceReport = await runtime.pieceExport.buildReport(sharedOpts);
  if (!pieceReport.ok) {
    const err = new Error((pieceReport.body && pieceReport.body.message) || 'Piece export generation failed');
    err.code = (pieceReport.body && pieceReport.body.error) || 'export_failed';
    err.retryable = false;
    throw err;
  }
  const pauseReport = await runtime.pauseExport.buildReport(sharedOpts);
  if (!pauseReport.ok) {
    const err = new Error((pauseReport.body && pauseReport.body.message) || 'Pause export generation failed');
    err.code = (pauseReport.body && pauseReport.body.error) || 'export_failed';
    err.retryable = false;
    throw err;
  }
  const reworkReport = await runtime.reworkExport.buildReport(sharedOpts);
  if (!reworkReport.ok) {
    const err = new Error((reworkReport.body && reworkReport.body.message) || 'Rework export generation failed');
    err.code = (reworkReport.body && reworkReport.body.error) || 'export_failed';
    err.retryable = false;
    throw err;
  }

  const exportFormat = normalizeExportFormat(options.exportFormat || options.export_format || EXPORT_FORMATS.DETAILED_CSV_PACKAGE);
  const tankRows = (tankReport.body && tankReport.body.rows) || [];
  const emptyTankPopulation = tankRows.length === 0;
  const packageStatus = emptyTankPopulation ? 'EMPTY_TANK_POPULATION' : 'READY';

  if (exportFormat === EXPORT_FORMATS.COMBINED_CSV) {
    const {
      buildCombinedReportFromSources,
      buildCsv: buildCombinedCsv,
      COMBINED_CSV_COLUMNS,
      SCHEMA_VERSION: COMBINED_SCHEMA,
    } = require('./production-planning-combined-export');
    const combinedResult = buildCombinedReportFromSources(
      { tankReport, pieceReport, pauseReport, reworkReport },
      { asOf, timezone, scope, startDate, endDate }
    );
    if (!combinedResult.ok) {
      const err = new Error((combinedResult.body && combinedResult.body.message) || 'Combined export failed');
      err.code = (combinedResult.body && combinedResult.body.error) || 'combined_export_failed';
      err.retryable = false;
      throw err;
    }
    const combinedCsv = buildCombinedCsv(combinedResult.body);
    const expectedHeader = COMBINED_CSV_COLUMNS.slice();
    const part = {
      ...COMBINED_PACKAGE_FILE,
      columns: expectedHeader.length,
      allowHeaderOnly: true,
      requiredPopulation: true,
      csvText: combinedCsv,
      rows: (combinedResult.body && combinedResult.body.rows) || [],
      expectedHeader,
    };
    const v = validatePackageCsv(part, part.csvText, expectedHeader);
    if (!v.ok) {
      const err = new Error(v.message || 'Combined CSV validation failed');
      err.code = v.error || 'csv_validation_failed';
      err.retryable = false;
      throw err;
    }
    if (!emptyTankPopulation && v.row_count !== tankRows.length) {
      const err = new Error(
        `Combined CSV row count ${v.row_count} does not match eligible tanks ${tankRows.length}`
      );
      err.code = 'combined_row_mismatch';
      err.retryable = false;
      throw err;
    }
    const generationMs = Date.now() - started;
    const filesMeta = [
      {
        key: part.key,
        filename: part.filename,
        latest_filename: part.latestFilename,
        column_count: v.column_count,
        row_count: v.row_count,
        header_only: v.header_only,
        bytes: v.bytes,
        sha256: v.sha256,
      },
    ];
    const manifest = {
      export_run_id: exportRunId,
      job_key: jobKey,
      export_type: 'production_planning_combined',
      export_format: exportFormat,
      schema_version: COMBINED_PACKAGE_SCHEMA_VERSION,
      combined_schema_version: COMBINED_SCHEMA,
      as_of: asOf,
      timezone,
      scope,
      start_date: startDate,
      end_date: endDate,
      recent_completion_window_days: recentCompletedDays,
      frequency,
      eligible_tank_count: tankRows.length,
      empty_tank_population: emptyTankPopulation,
      snapshot_mode: options.snapshotMode || 'repeatable_read_read_only',
      snapshot_verified: !!options.snapshotVerified,
      files: filesMeta,
      generation_duration_ms: generationMs,
      validation: {
        file_count: 1,
        expected_file_count: 1,
        cross_export_ok: true,
        tank_count: tankRows.length,
        combined_row_count: v.row_count,
        combined_column_count: v.column_count,
      },
      package_status: packageStatus,
    };
    return {
      ok: true,
      export_run_id: exportRunId,
      export_format: exportFormat,
      as_of: asOf,
      scope,
      start_date: startDate,
      end_date: endDate,
      empty_tank_population: emptyTankPopulation,
      package_status: packageStatus,
      generation_duration_ms: generationMs,
      manifest,
      files: [
        {
          key: part.key,
          filename: part.filename,
          latestFilename: part.latestFilename,
          csvText: part.csvText,
          row_count: v.row_count,
          column_count: v.column_count,
          bytes: v.bytes,
          sha256: v.sha256,
          header_only: v.header_only,
        },
      ],
      expected_file_count: 1,
      tank_report: tankReport,
      piece_report: pieceReport,
      pause_report: pauseReport,
      rework_report: reworkReport,
      combined_report: combinedResult,
    };
  }

  const tankCsv = runtime.planningExport.buildCsv(tankReport.body);
  const pieceCsv = runtime.pieceExport.buildCsv(pieceReport.body);
  const pauseCsv = runtime.pauseExport.buildCsv(pauseReport.body);
  const reworkCsv = runtime.reworkExport.buildCsv(reworkReport.body);
  const summaryCsv = runtime.reworkExport.buildSummaryCsv(reworkReport.body);

  const parts = [
    {
      ...PACKAGE_FILES[0],
      csvText: tankCsv,
      rows: (tankReport.body && tankReport.body.rows) || [],
      expectedHeader: expectedHeaderFor('tank') || (tankReport.body && tankReport.body.columns),
    },
    {
      ...PACKAGE_FILES[1],
      csvText: pieceCsv,
      rows: (pieceReport.body && pieceReport.body.rows) || [],
      expectedHeader: expectedHeaderFor('piece'),
    },
    {
      ...PACKAGE_FILES[2],
      csvText: pauseCsv,
      rows: (pauseReport.body && pauseReport.body.rows) || [],
      expectedHeader: expectedHeaderFor('pause'),
    },
    {
      ...PACKAGE_FILES[3],
      csvText: reworkCsv,
      rows: (reworkReport.body && reworkReport.body.rows) || [],
      expectedHeader: expectedHeaderFor('rework'),
    },
    {
      ...PACKAGE_FILES[4],
      csvText: summaryCsv,
      rows: (reworkReport.body && reworkReport.body.unique_summary) || [],
      expectedHeader: expectedHeaderFor('rework_summary'),
    },
  ];

  const validations = [];
  for (const part of parts) {
    const v = validatePackageCsv(part, part.csvText, part.expectedHeader);
    if (!v.ok) {
      const err = new Error(v.message || 'Package CSV validation failed');
      err.code = v.error || 'csv_validation_failed';
      err.retryable = false;
      throw err;
    }
    validations.push(v);
  }

  const cross = validateCrossExportConsistency(parts);
  if (!cross.ok) {
    const err = new Error(cross.message);
    err.code = cross.error;
    err.retryable = false;
    err.issues = cross.issues;
    throw err;
  }

  const files = parts.map((part, idx) => ({
    key: part.key,
    filename: part.filename,
    latest_filename: part.latestFilename,
    column_count: validations[idx].column_count,
    row_count: validations[idx].row_count,
    header_only: validations[idx].header_only,
    bytes: validations[idx].bytes,
    sha256: validations[idx].sha256,
  }));

  const generationMs = Date.now() - started;
  const manifest = {
    export_run_id: exportRunId,
    job_key: jobKey,
    export_type: 'production_planning_package',
    export_format: exportFormat,
    schema_version: PACKAGE_SCHEMA_VERSION,
    as_of: asOf,
    timezone,
    scope,
    start_date: startDate,
    end_date: endDate,
    recent_completion_window_days: recentCompletedDays,
    frequency,
    eligible_tank_count: tankRows.length,
    empty_tank_population: emptyTankPopulation,
    snapshot_mode: options.snapshotMode || 'repeatable_read_read_only',
    snapshot_verified: !!options.snapshotVerified,
    files,
    generation_duration_ms: generationMs,
    validation: {
      file_count: files.length,
      expected_file_count: 5,
      cross_export_ok: true,
      tank_count: cross.tank_count,
    },
    package_status: packageStatus,
  };

  return {
    ok: true,
    export_run_id: exportRunId,
    export_format: exportFormat,
    as_of: asOf,
    scope,
    start_date: startDate,
    end_date: endDate,
    empty_tank_population: emptyTankPopulation,
    package_status: packageStatus,
    generation_duration_ms: generationMs,
    manifest,
    files: parts.map((part, idx) => ({
      key: part.key,
      filename: part.filename,
      latestFilename: part.latestFilename,
      csvText: part.csvText,
      row_count: validations[idx].row_count,
      column_count: validations[idx].column_count,
      bytes: validations[idx].bytes,
      sha256: validations[idx].sha256,
      header_only: validations[idx].header_only,
    })),
    expected_file_count: 5,
    tank_report: tankReport,
    piece_report: pieceReport,
    pause_report: pauseReport,
    rework_report: reworkReport,
  };
}

function historyPackageDir(localYmd, frequency = 'daily') {
  const [y, m] = String(localYmd).split('-');
  const freq = String(frequency || 'daily').toLowerCase() === 'weekly' ? 'weekly' : 'daily';
  return `History/${y}/${m}/${localYmd}/${freq}`;
}

module.exports = {
  PACKAGE_FILES,
  PACKAGE_SCHEMA_VERSION,
  COMBINED_PACKAGE_SCHEMA_VERSION,
  COMBINED_PACKAGE_FILE,
  EXPORT_FORMATS,
  normalizeExportFormat,
  sha256Text,
  parseCsvHeader,
  countDataRows,
  validatePackageCsv,
  validateCrossExportConsistency,
  generatePlanningExportPackage,
  historyPackageDir,
  expectedHeaderFor,
};
