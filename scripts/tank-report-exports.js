'use strict';

/**
 * Tank Report CSV / Excel exporters.
 * All values come from getTankReportPayload() — no separate labor math.
 */

const { fabWorkflowExport, workflowOfSession, WORKFLOW_LABEL } = require('./tank-report-fab-workflow');

function hoursOfMs(ms) {
  const n = Number(ms);
  return Number.isFinite(n) ? Math.round((n / 3600000) * 100) / 100 : '';
}
const hmFmt = (ms) => hmShort(ms);
function hmShort(ms) {
  const n = Number(ms) || 0;
  const m = Math.round(n / 60000);
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function numericMoney(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : '';
}

function dash(v) {
  if (v == null || v === '') return '—';
  return String(v);
}

/** Hide per-machine internal FAB team names in reports. */
function displayTeamName(name) {
  const s = String(name || '').trim();
  if (!s) return '';
  if (/^FAB Internal/i.test(s) || /^FAB-INTERNAL-/i.test(s)) return 'Fabrication';
  return s;
}

function fmtWhen(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Prefer ms/hours → always "Xh Ym". Do not treat decimal hour digits as minutes. */
function formatDurationHm(opts = {}) {
  let ms = opts.ms != null ? Number(opts.ms) : null;
  if ((!Number.isFinite(ms) || ms < 0) && opts.hours != null) {
    const h = Number(opts.hours);
    if (Number.isFinite(h) && h >= 0) ms = Math.round(h * 3600000);
  }
  if (Number.isFinite(ms) && ms >= 0) {
    const totalMin = Math.round(ms / 60000);
    return `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;
  }
  if (opts.display != null && String(opts.display).trim() !== '' && String(opts.display) !== '—') {
    return String(opts.display);
  }
  return '—';
}

function numericHours(opts = {}) {
  if (opts.hours != null && Number.isFinite(Number(opts.hours))) {
    return Math.round(Number(opts.hours) * 100) / 100;
  }
  if (opts.ms != null && Number.isFinite(Number(opts.ms))) {
    return Math.round((Number(opts.ms) / 3600000) * 100) / 100;
  }
  return null;
}

function csvEscape(value) {
  const s = value == null ? '' : String(value);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function csvRow(cols) {
  return cols.map(csvEscape).join(',');
}

function tankReportBaseName(data, id) {
  const tankNo = (data && data.tank && data.tank.tank_number) || id || 'tank';
  const safe = String(tankNo).replace(/[^\w.-]+/g, '_');
  return `tank_${safe}_report`;
}

function collectPhaseSessions(data) {
  const tank = (data && data.tank) || {};
  const tankNo = tank.tank_number || '';
  const teamProduction = (data && data.team_production) || {};
  const phases = teamProduction.phases || [];
  const rows = [];
  for (const phase of phases) {
    for (const s of phase.sessions || []) {
      const latestEdit = Array.isArray(s.edits) && s.edits.length ? s.edits[0] : null;
      const endRaw =
        s.status === 'running'
          ? ''
          : s.ended_at || s.finished_at || s.stopped_at || '';
      rows.push({
        tank_number: tankNo,
        piece_number: s.piece_number != null ? Number(s.piece_number) : null,
        phase: s.phase_name || phase.phase_name || s.phase_code || phase.phase_code || '',
        phase_code: s.phase_code || phase.phase_code || '',
        team: displayTeamName(s.team_name) || '',
        machine: s.machine_name || '',
        started_at: s.started_at || '',
        ended_at: endRaw,
        end_display: s.status === 'running' ? 'In progress' : fmtWhen(endRaw),
        duration: formatDurationHm({
          display: s.duration_display,
          hours: s.duration_hours,
        }),
        duration_hours: numericHours({ hours: s.duration_hours }),
        status: s.status_label || s.status || '',
        workflow: workflowOfSession(s),
        basis: 'Raw session',
        cost: s.total_estimated_cost != null ? numericMoney(s.total_estimated_cost) : '',
        is_edited: !!s.is_edited,
        edited_by: latestEdit ? latestEdit.edited_by_name || '' : '',
        edit_reason: s.latest_edit_reason || (latestEdit && latestEdit.edit_reason) || '',
      });
    }
  }
  return rows;
}

function overviewFields(data) {
  const tank = (data && data.tank) || {};
  const meta = (data && data.report_meta) || {};
  const laborHours = (data && data.labor_hours) || {};
  const teamProduction = (data && data.team_production) || {};
  const totals = (data && data.overview_totals) || {};
  const at = (data && data.assembly_testing) || {};
  const pieces = data.pieces || [];
  const completedPieces = pieces.filter((p) => String(p.status || '').toLowerCase() === 'completed').length;

  const totalLaborHours =
    laborHours.total_labor_hours != null
      ? laborHours.total_labor_hours
      : teamProduction.total_labor_hours != null
        ? teamProduction.total_labor_hours
        : teamProduction.total_hours != null
          ? teamProduction.total_hours
          : 0;
  const totalRunningHours =
    laborHours.total_machine_hours != null
      ? laborHours.total_machine_hours
      : teamProduction.total_machine_hours != null
        ? teamProduction.total_machine_hours
        : teamProduction.total_running_hours != null
          ? teamProduction.total_running_hours
          : totalLaborHours;

  const msHours = (ms) => {
    const n = Number(ms);
    return Number.isFinite(n) ? Math.round((n / 3600000) * 100) / 100 : 0;
  };

  return {
    tank_number: tank.tank_number || '',
    team: displayTeamName(meta.team_name) || '',
    machine: meta.machine_name || '',
    status: meta.production_status || tank.status || '',
    progress:
      meta.percent_complete != null && meta.percent_complete !== ''
        ? `${meta.percent_complete}%`
        : '',
    // Combined tank-wide production/labor totals (Testing excluded).
    total_production_running: formatDurationHm({
      ms: totals.total_production_running_ms,
      display: totals.total_production_running_display,
    }),
    total_production_running_hours: numericHours({
      ms: totals.total_production_running_ms,
      hours: msHours(totals.total_production_running_ms),
    }),
    fab_running: formatDurationHm({
      ms: totals.fab_running_ms != null ? totals.fab_running_ms : teamProduction.total_running_ms,
      hours: totalRunningHours,
      display: totals.fab_running_display || teamProduction.total_running_display,
    }),
    fab_running_hours: numericHours({
      ms: totals.fab_running_ms != null ? totals.fab_running_ms : teamProduction.total_running_ms,
      hours: totalRunningHours,
    }),
    assembly_duration: formatDurationHm({
      ms: totals.assembly_duration_ms != null ? totals.assembly_duration_ms : at.assembly_duration_ms,
      display: totals.assembly_duration_display || at.assembly_duration_display,
    }),
    assembly_duration_hours: numericHours({
      ms: totals.assembly_duration_ms != null ? totals.assembly_duration_ms : at.assembly_duration_ms,
    }),
    total_labor: formatDurationHm({
      ms: totals.total_labor_ms,
      display: totals.total_labor_display,
      hours: msHours(totals.total_labor_ms),
    }),
    total_labor_hours: numericHours({
      ms: totals.total_labor_ms,
      hours: msHours(totals.total_labor_ms),
    }),
    fab_labor: formatDurationHm({
      ms: totals.fab_labor_ms != null ? totals.fab_labor_ms : teamProduction.total_labor_ms,
      hours: totalLaborHours,
      display: totals.fab_labor_display || teamProduction.total_labor_display,
    }),
    fab_labor_hours: numericHours({
      ms: totals.fab_labor_ms != null ? totals.fab_labor_ms : teamProduction.total_labor_ms,
      hours: totalLaborHours,
    }),
    assembly_labor: formatDurationHm({
      ms: totals.assembly_labor_ms != null ? totals.assembly_labor_ms : at.total_stage_labor_ms,
      display: totals.assembly_labor_display || at.total_stage_labor_display,
    }),
    assembly_labor_hours: numericHours({
      ms: totals.assembly_labor_ms != null ? totals.assembly_labor_ms : at.total_stage_labor_ms,
    }),
    dome_shop_running: formatDurationHm({
      ms: totals.dome_shop_running_ms,
      display: totals.dome_shop_running_display,
    }),
    dome_shop_running_hours: numericHours({ ms: totals.dome_shop_running_ms }),
    dome_production: formatDurationHm({
      ms: totals.dome_production_ms,
      display: totals.dome_production_display,
    }),
    dome_production_hours: numericHours({ ms: totals.dome_production_ms }),
    bulkhead_production: formatDurationHm({
      ms: totals.bulkhead_production_ms,
      display: totals.bulkhead_production_display,
    }),
    bulkhead_production_hours: numericHours({ ms: totals.bulkhead_production_ms }),
    dome_shop_labor: formatDurationHm({
      ms: totals.dome_shop_labor_ms,
      display: totals.dome_shop_labor_display,
    }),
    dome_shop_labor_hours: numericHours({ ms: totals.dome_shop_labor_ms }),
    dome_labor: formatDurationHm({
      ms: totals.dome_labor_ms,
      display: totals.dome_labor_display,
    }),
    dome_labor_hours: numericHours({ ms: totals.dome_labor_ms }),
    bulkhead_labor: formatDurationHm({
      ms: totals.bulkhead_labor_ms,
      display: totals.bulkhead_labor_display,
    }),
    bulkhead_labor_hours: numericHours({ ms: totals.bulkhead_labor_ms }),
    testing_elapsed: formatDurationHm({
      ms: totals.testing_elapsed_ms != null ? totals.testing_elapsed_ms : at.testing_elapsed_ms,
      display: totals.testing_elapsed_display || at.testing_elapsed_display,
    }),
    testing_elapsed_hours: numericHours({
      ms: totals.testing_elapsed_ms != null ? totals.testing_elapsed_ms : at.testing_elapsed_ms,
    }),
    // Legacy aliases (FAB-only) kept for older CSV consumers.
    total_running: formatDurationHm({
      ms: totals.fab_running_ms != null ? totals.fab_running_ms : teamProduction.total_running_ms,
      hours: totalRunningHours,
      display: totals.fab_running_display || teamProduction.total_running_display || '0h 0m',
    }),
    total_running_hours: numericHours({
      ms: totals.fab_running_ms != null ? totals.fab_running_ms : teamProduction.total_running_ms,
      hours: totalRunningHours,
    }),
    duration: formatDurationHm({
      ms: tank.duration_ms != null ? Number(tank.duration_ms) : null,
      display: tank.duration_display,
    }),
    duration_hours: numericHours({ ms: tank.duration_ms }),
    configured_pieces: tank.piece_count != null ? Number(tank.piece_count) : pieces.length || '',
    completed_pieces: completedPieces,
    current_phase: meta.current_phase || '',
    piece_label: meta.piece_label || '',
    customer: tank.customer || '',
    model: tank.model || '',
    description: tank.description || '',
    requires_test:
      tank.requires_test === true || tank.requires_test === 1 || tank.requires_test === 'true'
        ? 'Yes'
        : 'No',
    downtime_total: data.downtime_total_display || meta.downtime_display || '',
    domes_installed: tank.domes_installed_display || '',
    created_at: tank.created_at || '',
    started_at: tank.first_scanned_at || tank.started_at || meta.started_at || '',
    completed_at: tank.completed_at || '',
  };
}

function laborRows(data) {
  const teamProduction = (data && data.team_production) || {};
  return (teamProduction.member_breakdown || []).map((m) => ({
    employee: m.employee_name || '',
    employee_code: m.employee_code || '',
    team: displayTeamName(m.team_name) || '',
    time_on_tank: formatDurationHm({
      ms: m.total_ms,
      hours: m.total_hours,
      display: m.total_hours_display,
    }),
    hours: numericHours({ ms: m.total_ms, hours: m.total_hours }),
  }));
}

function downtimeAlertRows(data) {
  const tank = (data && data.tank) || {};
  const tankNo = tank.tank_number || '';
  const rows = [];
  for (const d of data.downtime_intervals || []) {
    rows.push({
      tank_number: tankNo,
      piece_number: d.piece_number != null ? Number(d.piece_number) : '',
      type: 'Downtime',
      subtype: d.reason_label || d.reason_code || 'Downtime',
      team: d.team_name || '',
      machine: d.machine_name || '',
      started_at: d.started_at || '',
      ended_at: d.ended_at || '',
      end_display: d.ended_at ? fmtWhen(d.ended_at) : d.open ? 'Open' : '—',
      duration: d.duration_display || '—',
      note: d.reason_note || '',
      status: d.open ? 'Open' : 'Closed',
      resolved_by: '',
      phase: d.phase_name || '',
    });
  }
  for (const q of data.qa_qc_history || []) {
    rows.push({
      tank_number: tankNo,
      piece_number: q.piece_number != null ? Number(q.piece_number) : '',
      type: 'QA/QC',
      subtype: q.phase_name || q.phase_code || 'QA/QC',
      team: q.team_name || '',
      machine: q.machine_name || '',
      started_at: q.reported_at || '',
      ended_at: q.resolved_at || '',
      end_display: q.resolved_at ? fmtWhen(q.resolved_at) : q.status === 'open' ? 'Open' : '—',
      duration: q.duration_display || '—',
      note: [q.issue_note || q.notes || '', q.resolution_note || ''].filter(Boolean).join(' | '),
      status: q.status === 'open' ? 'Open' : 'Resolved',
      resolved_by: q.resolved_by || '',
      phase: q.phase_name || '',
    });
  }
  for (const n of data.production_notes || []) {
    if (String(n.note_type || '').toLowerCase() !== 'correction') continue;
    rows.push({
      tank_number: tankNo,
      piece_number: n.piece_number != null ? Number(n.piece_number) : '',
      type: 'Correction',
      subtype: n.phase_name || 'Correction',
      team: n.team_name || '',
      machine: '',
      started_at: n.created_at || '',
      ended_at: '',
      end_display: '—',
      duration: '—',
      note: n.body || '',
      status: 'Recorded',
      resolved_by: n.operator_name || '',
      phase: n.phase_name || '',
    });
  }
  return rows;
}

function collectStageSessions(data) {
  const tank = (data && data.tank) || {};
  const tankNo = tank.tank_number || '';
  const at = (data && data.assembly_testing) || {};
  return (at.stage_sessions || []).map((s) => ({
    tank_number: tankNo,
    piece_number: '',
    department: s.stage || '',
    phase: s.stage || '',
    team: s.team_name || '',
    machine: s.machine_name || '',
    started_at: s.started_at || '',
    ended_at: s.ended_at || '',
    end_display: s.status === 'active' ? 'In progress' : fmtWhen(s.ended_at),
    duration: s.duration_display || formatDurationHm({ ms: s.duration_ms }),
    duration_hours: numericHours({ ms: s.duration_ms }),
    status: s.status || '',
    test_result: '',
    note: s.notes || '',
    edited_by: s.stopped_by || s.started_by || '',
    edit_reason: '',
  }));
}

function collectTestAttempts(data) {
  const tank = (data && data.tank) || {};
  const tankNo = tank.tank_number || '';
  const at = (data && data.assembly_testing) || {};
  return (at.test_attempts || []).map((a) => ({
    tank_number: tankNo,
    piece_number: '',
    department: 'TESTING',
    phase: 'TEST_RESULT',
    team: a.team_name || '',
    machine: '',
    started_at: a.attempted_at || '',
    ended_at: a.attempted_at || '',
    end_display: fmtWhen(a.attempted_at),
    duration: '—',
    duration_hours: '',
    status: a.result || '',
    test_result: a.result || '',
    note: a.failure_note || '',
    edited_by: a.tester_employee_name || '',
    edit_reason: '',
  }));
}

/**
 * Flat CSV primarily from piece/phase session history, with overview context columns.
 */
function buildTankReportCsv(data) {
  const overview = overviewFields(data);
  const sessions = collectPhaseSessions(data);
  const stageSessions = collectStageSessions(data);
  const testAttempts = collectTestAttempts(data);
  const header = [
    'Tank #',
    'Department/Stage',
    'Piece #',
    'Activity',
    'Team',
    'Machine/Kiosk',
    'Start Time',
    'End Time',
    'Duration',
    'Duration Hours',
    'Status',
    'Test Result',
    'Reason/Note',
    'Edited By',
    'Edit Reason',
    'Tank Status',
    'Total Running Time',
    'Total Running Hours',
    'FAB Running Time',
    'FAB Running Hours',
    'Assembly Duration',
    'Assembly Duration Hours',
    'Total Labor Time',
    'Total Labor Hours',
    'FAB Labor',
    'FAB Labor Hours',
    'Assembly Labor',
    'Assembly Labor Hours',
    'Dome Shop Running',
    'Dome Shop Running Hours',
    'Dome Production',
    'Dome Production Hours',
    'Bulkhead Production',
    'Bulkhead Production Hours',
    'Dome Shop Labor',
    'Dome Shop Labor Hours',
    'Testing/QA-QC Time',
    'Testing/QA-QC Hours',
    'Project Name',
    'Model',
    'Require Test',
    'Domes Installed',
    'FAB Workflow Mode',
    'FAB Workflow',
    'Time Basis',
    'Labor Cost',
    'Employee Labor Hours',
    'Lifecycle Duration',
  ];
  const fabWf = fabWorkflowExport(data);
  const lines = [csvRow(header)];
  const pushRow = (row) => {
    lines.push(
      csvRow([
        row.tank_number != null ? row.tank_number : overview.tank_number,
        row.department || 'FAB',
        row.piece_number != null ? row.piece_number : '',
        row.phase || row.activity || '',
        row.team || '',
        row.machine || '',
        row.started_at ? fmtWhen(row.started_at) : '',
        row.end_display || fmtWhen(row.ended_at) || '',
        row.duration || '',
        row.duration_hours != null ? row.duration_hours : '',
        row.status || '',
        row.test_result || '',
        row.note || row.edit_reason || '',
        row.edited_by || '',
        row.edit_reason || '',
        overview.status,
        overview.total_production_running,
        overview.total_production_running_hours != null ? overview.total_production_running_hours : '',
        overview.fab_running,
        overview.fab_running_hours != null ? overview.fab_running_hours : '',
        overview.assembly_duration,
        overview.assembly_duration_hours != null ? overview.assembly_duration_hours : '',
        overview.total_labor,
        overview.total_labor_hours != null ? overview.total_labor_hours : '',
        overview.fab_labor,
        overview.fab_labor_hours != null ? overview.fab_labor_hours : '',
        overview.assembly_labor,
        overview.assembly_labor_hours != null ? overview.assembly_labor_hours : '',
        overview.dome_shop_running,
        overview.dome_shop_running_hours != null ? overview.dome_shop_running_hours : '',
        overview.dome_production,
        overview.dome_production_hours != null ? overview.dome_production_hours : '',
        overview.bulkhead_production,
        overview.bulkhead_production_hours != null ? overview.bulkhead_production_hours : '',
        overview.dome_shop_labor,
        overview.dome_shop_labor_hours != null ? overview.dome_shop_labor_hours : '',
        overview.testing_elapsed,
        overview.testing_elapsed_hours != null ? overview.testing_elapsed_hours : '',
        overview.customer,
        overview.model,
        overview.requires_test,
        overview.domes_installed,
        fabWf.mode_label,
        row.workflow || '',
        row.basis || '',
        row.cost != null ? row.cost : '',
        row.employee_hours != null ? row.employee_hours : '',
        overview.duration,
      ])
    );
  };

  const domeShop = (data && data.dome_shop) || {};
  const domeShopRows = [];
  for (const d of domeShop.domes || []) {
    domeShopRows.push({
      tank_number: overview.tank_number,
      department: 'DOME SHOP',
      phase: `Dome ${d.dome_number || ''}`.trim(),
      team: (d.fabricators || []).map((f) => f.name || f.employee_name).filter(Boolean).join(', '),
      machine: '',
      started_at: d.started_at || '',
      ended_at: d.completed_at || '',
      end_display: d.completed_at ? fmtWhen(d.completed_at) : '—',
      duration: d.production_display || '',
      duration_hours: numericHours({ ms: d.production_ms }),
      status: d.installation_status_label || d.production_status || '',
      note: [d.dome_type, d.diameter_label, `labor ${d.labor_display || '0h 0m'}`].filter(Boolean).join(' · '),
    });
  }
  for (const b of domeShop.bulkheads || []) {
    domeShopRows.push({
      tank_number: overview.tank_number,
      department: 'DOME SHOP',
      phase: `Bulkhead ${b.bulkhead_number || ''}`.trim(),
      team: (b.workers || []).map((w) => w.name || w.employee_name).filter(Boolean).join(', '),
      machine: '',
      started_at: b.started_at || '',
      ended_at: b.completed_at || '',
      end_display: b.completed_at ? fmtWhen(b.completed_at) : '—',
      duration: b.production_display || '',
      duration_hours: numericHours({ ms: b.production_ms }),
      status: b.installation_status_label || b.production_status || '',
      note: [b.bulkhead_type, b.diameter_label, `labor ${b.labor_display || '0h 0m'}`]
        .filter(Boolean)
        .join(' · '),
    });
  }

  // FAB workflow summary rows (reconciliation, Simplified by piece, individual employee labor).
  const fabSummaryRows = [];
  for (const r of fabWf.reconciliation) {
    fabSummaryRows.push({
      tank_number: overview.tank_number,
      department: 'FAB RECONCILIATION',
      phase: r.label,
      duration: r.display,
      duration_hours: hoursOfMs(r.ms),
      status: r.basis,
      basis: r.basis,
      note: 'Raw session totals are NOT the tank Production Running Time; see the deduplicated line.',
    });
  }
  for (const p of fabWf.simplified_pieces) {
    fabSummaryRows.push({
      tank_number: overview.tank_number,
      department: 'FAB SIMPLIFIED',
      piece_number: p.piece_number,
      phase: 'Production Running Time (by piece)',
      workflow: WORKFLOW_LABEL.simplified,
      basis: 'Deduplicated production running time',
      duration: p.running_display,
      duration_hours: p.running_hours,
      employee_hours: hoursOfMs(p.labor_ms),
      status: `${p.session_count} session(s)`,
      note: [
        `activities: ${p.activities.map((a) => `${a.name} ${a.running_display}`).join('; ') || '—'}`,
        `labor ${p.labor_display}`,
        `employees: ${p.employees.map((e) => `${e.employee_name} ${e.total_display}`).join('; ') || '—'}`,
      ].join(' | '),
    });
  }
  for (const e of fabWf.employees) {
    fabSummaryRows.push({
      tank_number: overview.tank_number,
      department: 'FAB EMPLOYEE LABOR',
      phase: e.employee_name,
      team: e.workflows_label,
      workflow: e.workflows_label,
      basis: 'Individual labor (deduplicated)',
      duration: e.total_display,
      duration_hours: e.total_hours,
      employee_hours: e.total_hours,
      cost: e.estimated_cost,
      status: e.employee_code,
      note: `Phase-Based ${hmShort(e.phase_ms)}; Simplified ${hmShort(e.simplified_ms)}; rate ${e.hourly_rate}/h`,
    });
  }

  if (
    !sessions.length &&
    !stageSessions.length &&
    !testAttempts.length &&
    !domeShopRows.length &&
    !fabSummaryRows.length
  ) {
    pushRow({
      tank_number: overview.tank_number,
      department: '',
      phase: '',
      team: overview.team,
      machine: overview.machine,
      started_at: overview.started_at,
      ended_at: overview.completed_at,
      end_display: fmtWhen(overview.completed_at),
      duration: overview.duration || tank.duration_display || '',
      duration_hours: overview.duration_hours != null ? overview.duration_hours : '',
      status: overview.status,
    });
  } else {
    for (const s of sessions) {
      pushRow({
        ...s,
        department: 'FAB',
        phase: s.phase,
        note: s.edit_reason,
      });
    }
    for (const s of stageSessions) pushRow(s);
    for (const a of testAttempts) pushRow(a);
    for (const r of domeShopRows) pushRow(r);
    for (const r of fabSummaryRows) pushRow(r);
  }
  // UTF-8 BOM helps Excel open CSV correctly
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

async function buildTankReportXlsxBuffer(data) {
  let ExcelJS;
  try {
    ExcelJS = require('exceljs');
  } catch (err) {
    const e = new Error('Excel export requires the exceljs package. Run: npm install exceljs');
    e.code = 'EXCELJS_MISSING';
    e.cause = err;
    throw e;
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Factory Scan Clock';
  workbook.created = new Date();

  const overview = overviewFields(data);
  const labor = laborRows(data);
  const sessions = collectPhaseSessions(data);
  const events = downtimeAlertRows(data);
  const fabWf = fabWorkflowExport(data);

  const sheet1 = workbook.addWorksheet('Overview', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  sheet1.columns = [
    { header: 'Field', key: 'field', width: 28 },
    { header: 'Value', key: 'value', width: 48 },
  ];
  const overviewPairs = [
    ['Tank #', overview.tank_number],
    ['Status', overview.status],
    ['Progress', overview.progress],
    ['Project Name', overview.customer],
    ['Model', overview.model],
    ['Started', fmtWhen(overview.started_at)],
    ['Completed', fmtWhen(overview.completed_at)],
    ['Configured Pieces', overview.configured_pieces],
    ['Completed Pieces', overview.completed_pieces],
    ['Require Test', overview.requires_test],
    ['Current/Final Phase', overview.current_phase],
    ['Piece', overview.piece_label],
    ['FAB Workflow Mode', fabWf.mode_label],
    ['Total Running Time (deduplicated)', overview.total_production_running],
    ['Total Running Hours (decimal)', overview.total_production_running_hours],
    ['Total Labor Time', overview.total_labor],
    ['Total Labor Hours (decimal)', overview.total_labor_hours],
    ['Dome Shop Running Time', overview.dome_shop_running],
    ['Dome Shop Labor Time', overview.dome_shop_labor],
    ['Testing / QA-QC Time', overview.testing_elapsed],
    ['Testing / QA-QC Hours (decimal)', overview.testing_elapsed_hours],
    ['Duration (tank lifecycle — not running time or labor)', overview.duration],
    ['Downtime Total', overview.downtime_total],
    ['Domes Installed', overview.domes_installed],
    ['Description', overview.description],
    ['Created', fmtWhen(overview.created_at)],
  ];
  for (const [field, value] of overviewPairs) {
    sheet1.addRow({ field, value: dash(value) });
  }
  styleHeader(sheet1);

  const sheetFabSummary = workbook.addWorksheet('FAB SHOP', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  sheetFabSummary.columns = [
    { header: 'Field', key: 'field', width: 28 },
    { header: 'Value', key: 'value', width: 48 },
  ];
  const tpFab = (data && data.team_production) || {};
  for (const [field, value] of [
    ['Winding Machine', overview.machine],
    ['FAB Team', overview.team],
    ['FAB Workflow Mode', fabWf.mode_label],
    ['FAB Running Time (Production Running Time, deduplicated)', overview.fab_running],
    ['FAB Running Hours (decimal)', overview.fab_running_hours],
    ['FAB Labor Time', overview.fab_labor],
    ['FAB Labor Hours (decimal)', overview.fab_labor_hours],
    [
      'FAB Labor Cost (deduplicated)',
      tpFab.total_estimated_labor_cost != null
        ? numericMoney(tpFab.total_estimated_labor_cost)
        : fabWf.totals.estimated_cost,
    ],
    [
      'Raw Session Labor Cost (un-deduplicated reference)',
      tpFab.raw_session_estimated_labor_cost != null
        ? numericMoney(tpFab.raw_session_estimated_labor_cost)
        : '',
    ],
    ['FAB Downtime Total', overview.downtime_total],
  ]) {
    sheetFabSummary.addRow({ field, value: dash(value) });
  }
  styleHeader(sheetFabSummary);

  const sheet2 = workbook.addWorksheet('FAB Labor', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  sheet2.columns = [
    { header: 'Employee', key: 'employee', width: 28 },
    { header: 'Employee Code', key: 'employee_code', width: 16 },
    { header: 'Team', key: 'team', width: 36 },
    { header: 'Time on Tank (combined)', key: 'time_on_tank', width: 20 },
    { header: 'Hours (decimal)', key: 'hours', width: 16 },
    { header: 'Workflow(s)', key: 'workflows', width: 44 },
    { header: 'Phase-Based Time', key: 'phase_time', width: 18 },
    { header: 'Simplified Time', key: 'simplified_time', width: 18 },
    { header: 'Hourly Rate', key: 'rate', width: 12 },
    { header: 'Labor Cost', key: 'cost', width: 12 },
  ];
  if (!labor.length) {
    sheet2.addRow({
      employee: 'No labor membership history',
      employee_code: '',
      team: '',
      time_on_tank: '',
      hours: '',
    });
  } else {
    const byId = new Map(fabWf.employees.map((e) => [Number(e.employee_id), e]));
    const byName = new Map(fabWf.employees.map((e) => [`${e.employee_name}|${e.employee_code}`, e]));
    for (const row of labor) {
      const e = byName.get(`${row.employee}|${row.employee_code}`) || byId.get(Number(row.employee_id)) || null;
      sheet2.addRow({
        ...row,
        workflows: e ? e.workflows_label : '',
        phase_time: e ? hmFmt(e.phase_ms) : '',
        simplified_time: e ? hmFmt(e.simplified_ms) : '',
        rate: e ? e.hourly_rate : '',
        cost: e ? e.estimated_cost : '',
      });
    }
    const totalRow = sheet2.addRow({
      employee: 'TOTAL (combined individual labor)',
      time_on_tank: formatDurationHm({ ms: fabWf.totals.labor_ms }),
      hours: Math.round((fabWf.totals.labor_ms / 3600000) * 100) / 100,
      cost: fabWf.totals.estimated_cost,
    });
    totalRow.font = { bold: true };
  }
  styleHeader(sheet2);

  // Raw session totals vs deduplicated Production Running Time (all modes).
  if (fabWf.reconciliation.length) {
    const sheetRec = workbook.addWorksheet('FAB Reconciliation', { views: [{ state: 'frozen', ySplit: 1 }] });
    sheetRec.columns = [
      { header: 'Line', key: 'label', width: 62 },
      { header: 'Time', key: 'display', width: 14 },
      { header: 'Hours (decimal)', key: 'hours', width: 16 },
      { header: 'Basis', key: 'basis', width: 46 },
    ];
    for (const r of fabWf.reconciliation) {
      const row = sheetRec.addRow({
        label: r.label,
        display: r.display,
        hours: Math.round((r.ms / 3600000) * 100) / 100,
        basis: r.basis,
      });
      if (r.key === 'production_running' || r.key === 'employee_labor') row.font = { bold: true };
    }
    sheetRec.addRow({});
    sheetRec.addRow({
      label: 'Tank lifecycle Duration (first scan to last event) is a separate figure and is not summed here.',
    });
    styleHeader(sheetRec);
  }

  // Simplified Fabrication: production running time grouped by piece.
  if (fabWf.showSimplified) {
    const sheetSimp = workbook.addWorksheet('FAB Simplified by Piece', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheetSimp.columns = [
      { header: 'Piece', key: 'piece', width: 10 },
      { header: 'Production Running Time', key: 'running', width: 24 },
      { header: 'Running Hours (decimal)', key: 'hours', width: 22 },
      { header: 'Employee Labor', key: 'labor', width: 16 },
      { header: 'Sessions', key: 'sessions', width: 10 },
      { header: 'Activities (Production / Dome Install / Correction)', key: 'activities', width: 56 },
      { header: 'Employees', key: 'employees', width: 56 },
    ];
    if (!fabWf.simplified_pieces.length) {
      sheetSimp.addRow({ piece: '—', activities: 'No Simplified Fabrication production recorded' });
    }
    for (const p of fabWf.simplified_pieces) {
      sheetSimp.addRow({
        piece: p.piece_number,
        running: p.running_display,
        hours: p.running_hours,
        labor: p.labor_display,
        sessions: p.session_count,
        activities: p.activities.map((a) => `${a.name} ${a.running_display}`).join('; '),
        employees: p.employees.map((e) => `${e.employee_name} ${e.total_display}`).join('; '),
      });
    }
    styleHeader(sheetSimp);
  }

  const sheet3 = workbook.addWorksheet('FAB Phase History', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  sheet3.columns = [
    { header: 'Tank #', key: 'tank_number', width: 12 },
    { header: 'Piece #', key: 'piece_number', width: 10 },
    { header: 'Phase', key: 'phase', width: 18 },
    { header: 'Workflow', key: 'workflow', width: 24 },
    { header: 'Team', key: 'team', width: 18 },
    { header: 'Machine', key: 'machine', width: 22 },
    { header: 'Start Time', key: 'start', width: 22 },
    { header: 'End Time', key: 'end', width: 22 },
    { header: 'Duration (raw session)', key: 'duration', width: 20 },
    { header: 'Duration Hours', key: 'duration_hours', width: 14 },
    { header: 'Labor Cost (session)', key: 'cost', width: 16 },
    { header: 'Status', key: 'status', width: 14 },
    { header: 'Edited By', key: 'edited_by', width: 18 },
    { header: 'Edit Reason', key: 'edit_reason', width: 32 },
  ];
  if (!sessions.length) {
    sheet3.addRow({
      tank_number: overview.tank_number,
      piece_number: '',
      phase: '',
      team: overview.team,
      machine: overview.machine,
      start: '',
      end: '',
      duration: '',
      duration_hours: '',
      status: 'No phase sessions',
      edited_by: '',
      edit_reason: '',
    });
  } else {
    for (const s of sessions) {
      sheet3.addRow({
        tank_number: s.tank_number,
        piece_number: s.piece_number != null ? s.piece_number : '',
        phase: s.phase,
        workflow: s.workflow,
        team: s.team,
        machine: s.machine,
        start: fmtWhen(s.started_at),
        end: s.end_display,
        duration: s.duration,
        duration_hours: s.duration_hours != null ? s.duration_hours : '',
        cost: s.cost,
        status: s.status,
        edited_by: s.edited_by,
        edit_reason: s.edit_reason,
      });
    }
  }
  styleHeader(sheet3);

  const sheet4 = workbook.addWorksheet('FAB Downtime QA-QC', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  sheet4.columns = [
    { header: 'Tank #', key: 'tank_number', width: 12 },
    { header: 'Piece #', key: 'piece_number', width: 10 },
    { header: 'Type', key: 'type', width: 12 },
    { header: 'Detail', key: 'subtype', width: 18 },
    { header: 'Team', key: 'team', width: 16 },
    { header: 'Machine', key: 'machine', width: 20 },
    { header: 'Start/Time', key: 'start', width: 22 },
    { header: 'End/Resolved', key: 'end', width: 22 },
    { header: 'Duration', key: 'duration', width: 12 },
    { header: 'Note', key: 'note', width: 40 },
    { header: 'Status', key: 'status', width: 12 },
    { header: 'Resolved By', key: 'resolved_by', width: 18 },
  ];
  if (!events.length) {
    sheet4.addRow({
      tank_number: overview.tank_number,
      type: '',
      note: 'No downtime, QA/QC, or correction events',
    });
  } else {
    for (const e of events) {
      sheet4.addRow({
        tank_number: e.tank_number,
        piece_number: e.piece_number,
        type: e.type,
        subtype: e.subtype,
        team: e.team,
        machine: e.machine,
        start: fmtWhen(e.started_at),
        end: e.end_display,
        duration: e.duration,
        note: e.note,
        status: e.status,
        resolved_by: e.resolved_by,
      });
    }
  }
  styleHeader(sheet4);

  const at = (data && data.assembly_testing) || {};
  const sheet5 = workbook.addWorksheet('ASSEMBLY', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  sheet5.columns = [
    { header: 'Field', key: 'field', width: 28 },
    { header: 'Value', key: 'value', width: 48 },
  ];
  sheet5.addRow({ field: 'FAB Completed', value: dash(fmtWhen(at.fab_completed_at)) });
  sheet5.addRow({ field: 'Assembly Started', value: dash(fmtWhen(at.assembly_started_at)) });
  sheet5.addRow({ field: 'Assembly Finished', value: dash(fmtWhen(at.assembly_completed_at)) });
  sheet5.addRow({ field: 'Assembly Duration', value: dash(overview.assembly_duration) });
  sheet5.addRow({
    field: 'Assembly Duration Hours (decimal)',
    value: dash(overview.assembly_duration_hours),
  });
  sheet5.addRow({ field: 'Assembly Labor Time', value: dash(overview.assembly_labor) });
  sheet5.addRow({
    field: 'Assembly Labor Hours (decimal)',
    value: dash(overview.assembly_labor_hours),
  });
  sheet5.addRow({ field: 'Testing / QA-QC Time', value: dash(overview.testing_elapsed) });
  sheet5.addRow({ field: 'Test Result', value: dash(at.latest_test_result || '') });
  styleHeader(sheet5);
  sheet5.addRow({});
  sheet5.addRow({ field: 'Stage', value: 'Session history below' });
  const asmSessions = (at.stage_sessions || []).filter((s) =>
    ['ASSEMBLY', 'CORRECTION'].includes(String(s.stage || '').toUpperCase())
  );
  if (!asmSessions.length) {
    sheet5.addRow({ field: '(none)', value: 'No assembly/correction sessions' });
  } else {
    for (const s of asmSessions) {
      sheet5.addRow({
        field: `${s.stage} · ${s.status}`,
        value: `${fmtWhen(s.started_at)} → ${s.status === 'active' ? 'In progress' : fmtWhen(s.ended_at)} · ${
          s.duration_display || ''
        } · ${s.team_name || ''}`,
      });
    }
  }

  const domeShopX = (data && data.dome_shop) || {};
  const sheetDome = workbook.addWorksheet('DOME SHOP', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  sheetDome.columns = [
    { header: 'Field', key: 'field', width: 28 },
    { header: 'Value', key: 'value', width: 48 },
  ];
  sheetDome.addRow({ field: 'Dome Shop Running Time', value: dash(overview.dome_shop_running) });
  sheetDome.addRow({ field: 'Dome Shop Labor Time', value: dash(overview.dome_shop_labor) });
  sheetDome.addRow({ field: 'Dome Production Running', value: dash(overview.dome_production) });
  sheetDome.addRow({ field: 'Dome Labor', value: dash(overview.dome_labor) });
  sheetDome.addRow({ field: 'Bulkhead Production Running', value: dash(overview.bulkhead_production) });
  sheetDome.addRow({ field: 'Bulkhead Labor', value: dash(overview.bulkhead_labor) });
  styleHeader(sheetDome);
  sheetDome.addRow({});
  sheetDome.addRow({ field: 'Unit', value: 'Detail rows below' });
  for (const d of domeShopX.domes || []) {
    sheetDome.addRow({
      field: `Dome ${d.dome_number || ''}`,
      value: `${d.dome_type || ''} ${d.diameter_label || ''} · ${d.production_status || ''} · run ${
        d.production_display || '0h 0m'
      } · labor ${d.labor_display || '0h 0m'} · ${d.installation_status_label || ''}`.trim(),
    });
  }
  for (const b of domeShopX.bulkheads || []) {
    sheetDome.addRow({
      field: `Bulkhead ${b.bulkhead_number || ''}`,
      value: `${b.bulkhead_type || ''} ${b.diameter_label || ''} · ${b.production_status || ''} · run ${
        b.production_display || '0h 0m'
      } · labor ${b.labor_display || '0h 0m'} · ${b.installation_status_label || ''}`.trim(),
    });
  }
  if (!(domeShopX.domes || []).length && !(domeShopX.bulkheads || []).length) {
    sheetDome.addRow({ field: '(none)', value: 'No linked Dome Shop units' });
  }

  const sheet6 = workbook.addWorksheet('Testing', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  sheet6.columns = [
    { header: 'Result', key: 'result', width: 10 },
    { header: 'Attempted At', key: 'when', width: 22 },
    { header: 'Tester / Team', key: 'who', width: 24 },
    { header: 'Note', key: 'note', width: 40 },
  ];
  const attempts = at.test_attempts || [];
  if (!attempts.length) {
    sheet6.addRow({ result: '—', when: '', who: '', note: 'No test attempts' });
  } else {
    for (const a of attempts) {
      sheet6.addRow({
        result: a.result || '',
        when: fmtWhen(a.attempted_at),
        who: a.tester_employee_name || a.team_name || '',
        note: a.failure_note || '',
      });
    }
  }
  styleHeader(sheet6);

  const testSessions = (at.stage_sessions || []).filter(
    (s) => String(s.stage || '').toUpperCase() === 'TESTING'
  );
  if (testSessions.length) {
    sheet6.addRow({});
    sheet6.addRow({ result: 'Session', when: 'Start', who: 'End / Duration', note: 'Team' });
    for (const s of testSessions) {
      sheet6.addRow({
        result: s.status || '',
        when: fmtWhen(s.started_at),
        who: `${s.status === 'active' ? 'In progress' : fmtWhen(s.ended_at)} · ${s.duration_display || ''}`,
        note: s.team_name || '',
      });
    }
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

function styleHeader(sheet) {
  const row = sheet.getRow(1);
  row.font = { bold: true };
  row.commit();
}

module.exports = {
  tankReportBaseName,
  buildTankReportCsv,
  buildTankReportXlsxBuffer,
  formatDurationHm,
  collectPhaseSessions,
  overviewFields,
  laborRows,
};
