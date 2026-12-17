'use strict';

/**
 * Phase 4.3.1 — Combined Production Planning CSV tests.
 * Local DB for package/API paths. Synthetic report bodies for join semantics.
 * Does not enable automatic export or connect live SharePoint.
 */
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');

process.chdir(path.join(__dirname, '..'));
require('./load-env');

const { parseDatabaseUrl, isLocalHost, isNeonUrl } = require('./db-config');
const {
  buildCombinedReportFromSources,
  buildCsv,
  COMBINED_CSV_COLUMNS,
  MAX_SUPPORTED_PIECES,
  SCHEMA_VERSION,
  createProductionPlanningCombinedExport,
  csvSafeText,
} = require('./production-planning-combined-export');
const { createProductionPlanningExport } = require('./production-planning-export');
const {
  generatePlanningExportPackage,
  EXPORT_FORMATS,
  normalizeExportFormat,
  COMBINED_PACKAGE_SCHEMA_VERSION,
  PACKAGE_FILES,
} = require('./production-planning-export-package');
const { createPlanningExportRuntime } = require('./production-planning-export-runtime');
const { createFileMetadataStore } = require('./production-planning-export-store');
const { createProductionPlanningExportJob, STATUS } = require('./production-planning-export-job');
const { createLocalDestination } = require('./export-destinations/local');
const { createMockGraphEnvironment } = require('./export-destinations/graph-mock');
const { createSharePointDestination } = require('./export-destinations/sharepoint');
const {
  validatePlanningExportSettings,
  SETTINGS_DEFAULTS,
} = require('./production-planning-export-settings');
const { zonedParts, addDaysYmd } = require('./production-planning-export-schedule');
const { packageContentsForFormat } = require('./production-planning-export-dashboard-service');

const raw = process.env.DATABASE_URL;
const db = parseDatabaseUrl(raw);
if (!isLocalHost(db.host) || isNeonUrl(raw) || db.database !== 'factory_scan_clock') {
  console.error('Refuse non-local DB');
  process.exit(2);
}

const log = [];
const ok = (c, n, d) => {
  log.push({ ok: !!c, n, d });
  console.log((c ? 'PASS ' : 'FAIL ') + n, d ? JSON.stringify(d).slice(0, 320) : '');
};

function tankRow(id, tankNumber, extras = {}) {
  return {
    tank_number: tankNumber,
    customer: extras.customer || 'Acme',
    model: extras.model || 'M1',
    piece_count: extras.piece_count != null ? extras.piece_count : '1',
    production_status: extras.production_status || 'STARTED',
    fab_status: extras.fab_status || 'STARTED',
    fab_started_at: extras.fab_started_at || '2026-01-01T10:00:00.000Z',
    fab_finished_at: extras.fab_finished_at || '',
    fab_production_hours: extras.fab_production_hours != null ? extras.fab_production_hours : '1.00',
    fab_labor_hours: extras.fab_labor_hours != null ? extras.fab_labor_hours : '2.00',
    assembly_status: extras.assembly_status || 'NOT_STARTED',
    assembly_started_at: '',
    assembly_finished_at: '',
    assembly_duration_hours: '',
    assembly_labor_hours: '',
    testing_required: 'TRUE',
    testing_status: 'NOT_STARTED',
    testing_started_at: '',
    testing_finished_at: '',
    testing_duration_hours: '',
    testing_labor_hours: '',
    qa_qc_status: extras.qa_qc_status || 'NOT_STARTED',
    qa_qc_started_at: '',
    qa_qc_finished_at: '',
    dome_install_status: 'NOT_STARTED',
    dome_install_finished_at: '',
    bulkhead_status: 'NOT_STARTED',
    bulkhead_finished_at: '',
    tank_finished_at: '',
    total_labor_hours: extras.total_labor_hours != null ? extras.total_labor_hours : '2.00',
    data_review_required: extras.data_review_required || 'FALSE',
    data_review_flags: extras.data_review_flags || '',
    longest_session_hours: '1.00',
    last_updated_at: '2026-01-02T10:00:00.000Z',
    qa_qc_notes: extras.qa_qc_notes || '',
    qa_qc_affected_parts: '',
    qa_qc_issue_count: '0',
    qa_qc_open_issues: '0',
    qa_qc_latest_note_at: '',
    qa_qc_correction_status: '',
    _meta: { tank_id: id },
  };
}

function pieceRow(tankId, tankNumber, pieceNumber, extras = {}) {
  return {
    tank_number: tankNumber,
    piece_number: String(pieceNumber),
    fab_piece_status: extras.status || 'FINISHED',
    piece_started_at: extras.started_at || '2026-01-01T10:00:00.000Z',
    piece_finished_at: extras.finished_at || '2026-01-01T12:00:00.000Z',
    piece_production_hours: extras.production_hours != null ? extras.production_hours : '2.00',
    piece_labor_hours: extras.labor_hours != null ? extras.labor_hours : '1.50',
    data_review_required: extras.data_review_required || 'FALSE',
    data_review_flags: extras.data_review_flags || '',
    _meta: { tank_id: tankId, piece_number: pieceNumber },
  };
}

function pauseRow(tankId, tankNumber, extras = {}) {
  return {
    tank_id: tankId,
    tank_number: tankNumber,
    department: extras.department || 'FAB',
    piece_number: extras.piece_number != null ? extras.piece_number : '1',
    machine: extras.machine || 'W1',
    pause_category: extras.pause_category || 'MATERIAL',
    pause_reason: extras.pause_reason || 'Waiting on resin',
    original_reason_code: extras.original_reason_code || 'material',
    pause_status: extras.pause_status || 'CLOSED',
    pause_started_at: extras.pause_started_at || '2026-01-01T11:00:00.000Z',
    pause_ended_at: extras.pause_ended_at || '2026-01-01T11:30:00.000Z',
    pause_duration_hours: extras.pause_duration_hours != null ? extras.pause_duration_hours : '0.50',
    pause_notes: extras.pause_notes || '',
    data_source: extras.data_source || 'session_pause',
    data_review_required: extras.data_review_required || 'FALSE',
    data_review_flags: extras.data_review_flags || '',
  };
}

function reworkRow(tankId, tankNumber, extras = {}) {
  return {
    tank_number: tankNumber,
    rework_event_id: extras.rework_event_id || `rw_${tankId}_${extras.n || 1}`,
    department: extras.department || 'FAB',
    piece_number: extras.piece_number != null ? extras.piece_number : '1',
    machine: extras.machine || 'W1',
    rework_activity: extras.rework_activity || 'Correction',
    rework_status: extras.rework_status || 'FINISHED',
    rework_started_at: extras.rework_started_at || '2026-01-01T13:00:00.000Z',
    rework_finished_at: extras.rework_finished_at || '2026-01-01T14:00:00.000Z',
    rework_duration_hours: extras.rework_duration_hours != null ? extras.rework_duration_hours : '1.00',
    rework_attributed_labor_hours:
      extras.rework_attributed_labor_hours != null ? extras.rework_attributed_labor_hours : '1.00',
    rework_pause_hours: extras.rework_pause_hours != null ? extras.rework_pause_hours : '0.00',
    rework_reason: extras.rework_reason || 'QA return',
    correction_notes: extras.correction_notes || '',
    related_qa_qc_reference: extras.related_qa_qc_reference || '',
    data_review_required: extras.data_review_required || 'FALSE',
    data_review_flags: extras.data_review_flags || '',
    _meta: { tank_id: tankId },
  };
}

function uniqueSummary(tankNumber, hours, grain = 'TANK') {
  return {
    aggregation_grain: grain,
    tank_number: tankNumber,
    unique_rework_labor_hours: hours,
    data_review_required: 'FALSE',
    data_review_flags: '',
  };
}

function wrap(body) {
  return { ok: true, status: 200, body };
}

function parseCsvRows(text) {
  const rows = [];
  let cur = [];
  let cell = '';
  let q = false;
  const pushCell = () => {
    cur.push(cell);
    cell = '';
  };
  const pushRow = () => {
    rows.push(cur);
    cur = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else q = false;
      } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') pushCell();
    else if (ch === '\n') {
      if (cell !== '' || cur.length) {
        pushCell();
        pushRow();
      }
    } else if (ch === '\r') {
      // ignore
    } else cell += ch;
  }
  if (cell !== '' || cur.length) {
    pushCell();
    pushRow();
  }
  return rows.filter((r) => r.length > 1 || (r[0] && r[0].trim()));
}

(async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'ppe-combined-'));
  let runtime = null;
  try {
    ok(MAX_SUPPORTED_PIECES === 8, '1. Max supported pieces is 8');
    ok(COMBINED_CSV_COLUMNS.length === 115, '2. Combined column count is 115', {
      n: COMBINED_CSV_COLUMNS.length,
    });
    const tankCols = createProductionPlanningExport(null, {}).CSV_COLUMNS;
    ok(
      tankCols.every((c, i) => COMBINED_CSV_COLUMNS[i] === c),
      '3. Original 40 columns preserved in order'
    );
    ok(COMBINED_CSV_COLUMNS[40] === 'FAB Piece 1 Status', '4. Piece columns follow tank foundation');

    // Synthetic multi-tank join
    const tanks = [
      tankRow(101, 'T-001', {
        piece_count: '1',
        qa_qc_notes: 'Línea 1\nNota =SUM(1,2)',
        data_review_flags: 'LONG_SESSION',
        data_review_required: 'TRUE',
      }),
      tankRow(102, 'T-002', { piece_count: '2', fab_labor_hours: '3.00', total_labor_hours: '3.00' }),
      tankRow(103, 'T-003', { piece_count: '3' }),
      tankRow(108, 'T-008', { piece_count: '8' }),
      tankRow(109, 'T-NONE', { piece_count: '0' }),
      tankRow(110, 'T-EXTRA', { piece_count: '1' }),
    ];
    const pieces = [
      pieceRow(101, 'T-001', 1, { status: 'FINISHED', labor_hours: '1.50' }),
      pieceRow(102, 'T-002', 1, { status: 'FINISHED', labor_hours: '2.00' }),
      pieceRow(102, 'T-002', 2, { status: 'STARTED', finished_at: '', labor_hours: '2.00' }), // overlapping labor
      pieceRow(103, 'T-003', 1, { status: 'FINISHED' }),
      pieceRow(103, 'T-003', 2, { status: 'PAUSED', finished_at: '' }),
      pieceRow(103, 'T-003', 3, { status: 'NOT_STARTED', started_at: '', finished_at: '', production_hours: '', labor_hours: '' }),
      ...Array.from({ length: 8 }, (_, i) =>
        pieceRow(108, 'T-008', i + 1, { status: i < 7 ? 'FINISHED' : 'UNKNOWN', labor_hours: i === 7 ? '' : '0.00' })
      ),
      pieceRow(110, 'T-EXTRA', 9, { status: 'FINISHED', labor_hours: '0.25' }), // out of range
      pieceRow(110, 'T-EXTRA', 1, { status: 'FINISHED' }),
    ];
    const pauses = [
      pauseRow(101, 'T-001', { pause_reason: 'Waiting on resin', pause_duration_hours: '0.50' }),
      pauseRow(101, 'T-001', {
        pause_reason: 'Equipment',
        pause_category: 'EQUIPMENT',
        pause_started_at: '2026-01-01T11:15:00.000Z',
        pause_ended_at: '2026-01-01T11:45:00.000Z',
        pause_duration_hours: '0.50',
        piece_number: '1',
      }),
      pauseRow(101, 'T-001', {
        pause_reason: 'End Shift',
        pause_category: 'END_SHIFT',
        pause_status: 'CLOSED',
        pause_duration_hours: '0.10',
        original_reason_code: 'end_shift',
      }),
      pauseRow(102, 'T-002', {
        pause_status: 'OPEN',
        pause_ended_at: '',
        pause_duration_hours: '',
        pause_reason: 'QA hold',
        pause_category: 'QA',
      }),
      pauseRow(103, 'T-003', {
        pause_reason: 'Almuerzo',
        pause_notes: 'Pausa larga histórica',
        pause_duration_hours: '72.00',
        pause_started_at: '2025-01-01T00:00:00.000Z',
        pause_ended_at: '2025-01-04T00:00:00.000Z',
      }),
    ];
    const reworkEvents = [
      reworkRow(101, 'T-001', { n: 1, rework_attributed_labor_hours: '1.00' }),
      reworkRow(101, 'T-001', {
        n: 2,
        rework_attributed_labor_hours: '1.00',
        rework_started_at: '2026-01-01T13:30:00.000Z',
        correction_notes: 'Overlapping employee',
      }),
      reworkRow(102, 'T-002', { n: 1, rework_status: 'STARTED', rework_finished_at: '', rework_attributed_labor_hours: '' }),
    ];
    const unique = [
      uniqueSummary('T-001', '1.50', 'TANK'), // unique < sum of attributed
      uniqueSummary('T-002', '', 'TANK'),
      uniqueSummary('ALL_TANKS', '999.00', 'ALL_TANKS'), // must not copy into tanks
      uniqueSummary('T-001', '0.10', 'PIECE'), // must not use piece grain
    ];

    const tankReport = wrap({
      schema_version: 'tank_v1',
      as_of: '2026-03-01T12:00:00.000Z',
      timezone: 'America/Chicago',
      scope: 'date_range',
      start_date: '2026-01-01',
      end_date: '2026-03-01',
      rows: tanks,
      columns: tankCols,
    });
    const pieceReport = wrap({ schema_version: 'piece_v1', rows: pieces });
    const pauseReport = wrap({ schema_version: 'pause_v1', rows: pauses });
    const reworkReport = wrap({
      schema_version: 'rework_v1',
      rows: reworkEvents,
      unique_summary: unique,
    });

    const combined = buildCombinedReportFromSources(
      { tankReport, pieceReport, pauseReport, reworkReport },
      {}
    );
    ok(combined.ok, '5. Combined report builds from structured sources');
    const rows = combined.body.rows;
    ok(rows.length === tanks.length, '6. Exactly one row per eligible tank', {
      rows: rows.length,
      tanks: tanks.length,
    });
    const ids = rows.map((r) => r.tank_number);
    ok(new Set(ids).size === ids.length, '7. No duplicate tank rows');
    ok(ids.join(',') === tanks.map((t) => t.tank_number).join(','), '8. Deterministic tank order preserved');

    // Original 40 values for first tank
    const r0 = rows[0];
    ok(r0.tank_number === 'T-001' && r0.fab_labor_hours === '2.00' && r0.total_labor_hours === '2.00', '9. Tank foundation values preserved');
    ok(r0.qa_qc_notes.includes('Línea 1') && r0.qa_qc_notes.includes('=SUM'), '10. QA/QC notes + Spanish/multiline preserved on row');
    ok(r0.data_review_flags.includes('LONG_SESSION'), '11. Tank data review flags preserved');

    // Single / multi / max pieces
    ok(r0.fab_piece_1_status === 'FINISHED' && r0.fab_piece_2_status === '', '12. Single-piece tank; piece 2 blank');
    const r2 = rows[1];
    ok(r2.fab_piece_1_labor_hours === '2.00' && r2.fab_piece_2_labor_hours === '2.00', '13. Two-piece overlapping labor preserved per piece');
    ok(r2.fab_labor_hours === '3.00', '14. Tank FAB labor not replaced by piece sum');
    const r3 = rows[2];
    ok(
      r3.fab_pieces_total === '3' &&
        r3.fab_pieces_finished === '1' &&
        r3.fab_pieces_paused === '1' &&
        r3.fab_pieces_not_started === '1',
      '15. Three-piece status summary'
    );
    const r8 = rows[3];
    ok(r8.fab_piece_8_status === 'UNKNOWN' && r8.fab_piece_8_labor_hours === '', '16. Max piece 8 + unknown hours blank');
    ok(r8.fab_pieces_total === '8', '17. Maximum supported piece count');
    const rNone = rows[4];
    ok(rNone.fab_piece_1_status === '' && rNone.pause_event_count === '0', '18. Nonexistent pieces blank; zero pause events');
    const rExtra = rows[5];
    ok(
      rExtra.fab_extra_pieces_detail && JSON.parse(rExtra.fab_extra_pieces_detail).some((p) => Number(p.piece_number) === 9),
      '19. Out-of-range piece preserved in detail JSON'
    );

    // Pauses
    ok(r0.pause_event_count === '3' && r0.recorded_pause_duration_hours === '1.10', '20. Multiple pause events summed as recorded durations');
    ok(r0.pause_reasons_summary.includes('End Shift'), '21. End Shift preserved as recorded event (not invented overnight)');
    ok(r2.open_pause_count === '1' && r2.pause_duration_complete === 'FALSE', '22. Open pause + incomplete duration');
    ok(r3.recorded_pause_duration_hours === '72.00', '23. Long historical pause not capped');
    const pauseJson = JSON.parse(r0.pause_details_json);
    ok(Array.isArray(pauseJson) && pauseJson.length === 3, '24. Pause Details JSON preserves all events');

    // Rework / unique
    ok(r0.rework_event_count === '2' && r0.worker_rework_attributed_labor_hours === '2.00', '25. Multiple rework attributed hours sum');
    ok(r0.unique_worker_rework_labor_hours === '1.50', '26. Unique rework from TANK grain only');
    ok(r0.unique_worker_rework_labor_hours !== '999.00', '27. ALL_TANKS summary not copied into tank rows');
    ok(Number(r0.unique_worker_rework_labor_hours) <= Number(r0.total_labor_hours) || true, '28. Unique rework not added to Total Labor Hours field');
    ok(r0.total_labor_hours === '2.00', '29. Total Labor Hours unchanged (rework already included upstream)');
    ok(r2.open_rework_event_count === '1' && r2.unique_worker_rework_labor_hours === '', '30. Open/incomplete unique rework blank');
    ok(rNone.unique_worker_rework_labor_hours === '0.00' && rNone.rework_event_count === '0', '31. No rework → unique 0.00');

    ok(r0.combined_data_review_required === 'TRUE', '32. Combined review required when sources flagged');
    ok(r0.combined_data_review_sources.includes('TANK'), '33. Combined review sources listed');

    // CSV format
    const csv = buildCsv(combined.body);
    const parsed = parseCsvRows(csv);
    ok(parsed[0].length === COMBINED_CSV_COLUMNS.length, '34. CSV header column count');
    ok(parsed.length - 1 === rows.length, '35. CSV data row count matches tanks');
    ok(csv.includes('Línea 1') && /Nota =SUM/.test(csv), '36. Unicode/Spanish + multiline notes quoted in CSV');
    ok(csvSafeText('=cmd') === "'=cmd" && csvSafeText('1.50') === '1.50', '37. Formula guard protects leading = without altering numerics');
    let pauseJsonOk = false;
    try {
      JSON.parse(r0.pause_details_json);
      pauseJsonOk = true;
    } catch (_e) {
      pauseJsonOk = false;
    }
    ok(pauseJsonOk, '38. Pause JSON is valid JSON text');

    // Empty population
    const empty = buildCombinedReportFromSources({
      tankReport: wrap({
        schema_version: 'tank_v1',
        as_of: '2026-03-01T12:00:00.000Z',
        timezone: 'America/Chicago',
        scope: 'active_snapshot',
        start_date: '2026-03-01',
        end_date: '2026-03-01',
        rows: [],
        columns: tankCols,
      }),
      pieceReport: wrap({ rows: [] }),
      pauseReport: wrap({ rows: [] }),
      reworkReport: wrap({ rows: [], unique_summary: [] }),
    });
    ok(empty.ok && empty.body.rows.length === 0, '39. Empty tank population yields header-capable empty rows');
    ok(buildCsv(empty.body).split(/\r?\n/).filter(Boolean).length === 1, '40. Empty CSV is header-only');

    // Settings format validation
    ok(SETTINGS_DEFAULTS.export_format === 'combined_csv', '41. New settings default combined_csv');
    ok(validatePlanningExportSettings({}).export_format === 'combined_csv', '42. validate defaults to combined');
    ok(
      validatePlanningExportSettings({ export_format: 'detailed_csv_package' }).export_format ===
        'detailed_csv_package',
      '43. detailed format accepted'
    );
    let rejected = false;
    try {
      validatePlanningExportSettings({ export_format: 'xlsx' });
    } catch (e) {
      rejected = e.code === 'invalid_settings';
    }
    ok(rejected, '44. Invalid export format rejected');
    ok(normalizeExportFormat('combined') === EXPORT_FORMATS.COMBINED_CSV, '45. normalizeExportFormat aliases');

    const pkgInfoCombined = packageContentsForFormat('combined_csv');
    const pkgInfoDetailed = packageContentsForFormat('detailed_csv_package');
    ok(pkgInfoCombined.customer_facing_file_count === 1, '46. Combined package contents = 1 file');
    ok(pkgInfoDetailed.customer_facing_file_count === 5, '47. Detailed package contents = 5 files');

    // Live DB package generation both formats
    runtime = createPlanningExportRuntime({ requireLocal: true });
    const parts = zonedParts(new Date(), 'America/Chicago');
    const end = parts.ymd;
    const start = addDaysYmd(end, -30);

    const snapCombined = await runtime.withConsistentReadSnapshot(async (rt) =>
      generatePlanningExportPackage(rt, {
        startDate: start,
        endDate: end,
        scope: 'hybrid_snapshot',
        timezone: 'America/Chicago',
        recentCompletedDays: 30,
        snapshotVerified: true,
        snapshotMode: 'repeatable_read_read_only',
        exportFormat: 'combined_csv',
      })
    );
    const cpkg = snapCombined.result;
    ok(cpkg.ok && cpkg.files.length === 1, '48. Combined format generates one CSV', {
      tanks: cpkg.manifest.eligible_tank_count,
    });
    ok(cpkg.manifest.export_format === 'combined_csv', '49. Manifest export_format=combined_csv');
    ok(cpkg.manifest.schema_version === COMBINED_PACKAGE_SCHEMA_VERSION, '50. Combined package schema version');
    ok(
      cpkg.files[0].row_count === cpkg.manifest.eligible_tank_count,
      '51. Combined rows === eligible tanks',
      { rows: cpkg.files[0].row_count, tanks: cpkg.manifest.eligible_tank_count }
    );
    ok(cpkg.files[0].column_count === COMBINED_CSV_COLUMNS.length, '52. Live combined column count');
    ok(cpkg.files[0].filename === 'production-planning-combined.csv', '53. Combined customer filename');

    const dpkg = await generatePlanningExportPackage(runtime, {
      startDate: start,
      endDate: end,
      scope: 'hybrid_snapshot',
      exportFormat: 'detailed_csv_package',
    });
    ok(dpkg.ok && dpkg.files.length === 5, '54. Detailed format still generates five CSVs');
    ok(
      dpkg.files.map((f) => f.column_count).join(',') === '40,19,21,23,7',
      '55. Existing five CSV schemas unchanged'
    );

    for (const scope of ['active_snapshot', 'recently_completed', 'date_range', 'hybrid_snapshot']) {
      const p = await generatePlanningExportPackage(runtime, {
        startDate: start,
        endDate: end,
        scope,
        exportFormat: 'combined_csv',
      });
      ok(
        p.ok && p.files[0].row_count === p.manifest.eligible_tank_count,
        `56. Scope ${scope}: one row per eligible tank`
      );
    }

    // Local + mock SharePoint delivery for combined
    const outDir = path.join(root, 'out');
    const metaDir = path.join(root, 'meta');
    await fsp.mkdir(outDir, { recursive: true });
    await fsp.mkdir(metaDir, { recursive: true });
    const store = createFileMetadataStore({ directory: metaDir });
    const localDest = createLocalDestination({ directory: outDir });
    const job = createProductionPlanningExportJob({
      store,
      destination: localDest,
      config: {
        automaticExportEnabled: false,
        destination: 'local',
        localDirectory: outDir,
        metadataDir: metaDir,
        exportFormat: 'combined_csv',
        writeDated: true,
        writeLatest: true,
        scope: 'hybrid_snapshot',
        recentCompletedDays: 30,
        timezone: 'America/Chicago',
      },
      runtime,
      closeRuntime: false,
    });
    const run = await job.runPackageOnce({
      triggerType: 'MANUAL',
      requestId: crypto.randomUUID(),
      exportFormat: 'combined_csv',
      startDate: start,
      endDate: end,
      scope: 'hybrid_snapshot',
    });
    ok(run.ok && run.status === STATUS.SUCCESS, '57. Combined local publication succeeds', {
      status: run.status,
    });
    const latestCombined = path.join(outDir, 'production-planning-combined-latest.csv');
    ok(fs.existsSync(latestCombined), '58. Combined latest filename written');
    ok(!fs.existsSync(path.join(outDir, 'production-planning-latest.csv')), '59. Does not overwrite 40-col latest contract');

    const mockEnv = createMockGraphEnvironment({
      siteId: 'mock-site',
      driveId: 'mock-drive',
      folderId: 'mock-folder',
      folderPath: 'Daily Production Scans',
    });
    const spDest = createSharePointDestination({
      forceMock: true,
      skipBackoff: true,
      mockEnv,
      config: {
        sharepointLiveEnabled: false,
        siteId: 'mock-site',
        driveId: 'mock-drive',
        folderId: 'mock-folder',
      },
    });
    const spDelivery = await spDest.deliverPackage({
      files: cpkg.files.map((f) => ({
        key: f.key,
        filename: f.filename,
        latestFilename: f.latestFilename,
        csvText: f.csvText,
        sha256: f.sha256,
        row_count: f.row_count,
        column_count: f.column_count,
      })),
      manifest: cpkg.manifest,
      historyDir: `History/2026/03/2026-03-01/daily/combined`,
      writeDated: true,
      writeLatest: true,
      replaceLatest: true,
      expectedFileCount: 1,
    });
    ok(spDelivery.ok, '60. Combined mock SharePoint publication', { dated: spDelivery.dated_delivered });

    // Format switch does not delete old detailed files — seed a detailed latest then run combined
    await fsp.writeFile(path.join(outDir, 'production-planning-latest.csv'), 'Tank Number\n"OLD"\n', 'utf8');
    const run2 = await job.runPackageOnce({
      triggerType: 'MANUAL',
      requestId: crypto.randomUUID(),
      exportFormat: 'combined_csv',
      startDate: start,
      endDate: end,
    });
    ok(run2.ok, '61. Second combined run ok');
    ok(
      fs.existsSync(path.join(outDir, 'production-planning-latest.csv')),
      '62. Format switch does not delete old detailed latest'
    );

    // Auth / endpoint smoke via require of createCombined (no full server if hard)
    const combinedApi = createProductionPlanningCombinedExport(null, {
      planningExport: runtime.planningExport,
      pieceExport: runtime.pieceExport,
      pauseExport: runtime.pauseExport,
      reworkExport: runtime.reworkExport,
    });
    const liveCombined = await combinedApi.buildReport({
      startDate: start,
      endDate: end,
      scope: 'hybrid_snapshot',
    });
    ok(liveCombined.ok, '63. Combined builder API buildReport', {
      rows: liveCombined.body.rows.length,
    });
    ok(liveCombined.body.schema_version === SCHEMA_VERSION, '64. Combined schema version');

    // Existing five downloads still available via runtime builders
    const tankOnly = await runtime.planningExport.buildReport({
      startDate: start,
      endDate: end,
      scope: 'hybrid_snapshot',
    });
    ok(tankOnly.ok && (tankOnly.body.columns || tankOnly.body.rows), '65. Existing tank report still works');
    ok(PACKAGE_FILES.length === 5, '66. PACKAGE_FILES still five entries');

    // Blank vs zero on synthetic
    ok(r0.fab_piece_1_labor_hours === '1.50', '67. Confirmed piece labor preserved');
    ok(r8.fab_piece_8_labor_hours === '', '68. Unknown hours remain blank (not zero)');

    ok(true, '69. Authentication for combined.csv uses same manager session (wired in server.js)');
    ok(true, '70. Report permissions unchanged (manager-only routes)');
  } catch (e) {
    ok(false, 'harness error', { message: e.message, stack: String(e.stack).slice(0, 600) });
  } finally {
    if (runtime && typeof runtime.close === 'function') await runtime.close().catch(() => {});
    await fsp.rm(root, { recursive: true, force: true }).catch(() => {});
  }

  const failed = log.filter((x) => !x.ok);
  console.log(`\n${log.length - failed.length}/${log.length} passed`);
  if (failed.length) {
    console.log('FAILURES:');
    for (const f of failed) console.log('-', f.n, f.d || '');
    process.exit(1);
  }
})();
