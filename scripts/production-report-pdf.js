'use strict';

/**
 * Dedicated production PDF layouts (PDFKit) — not HTML print.
 * Letter-optimized with margins that also fit A4 when printed/scaled.
 */

const PDFDocument = require('pdfkit');
const { fabWorkflowExport } = require('./tank-report-fab-workflow');

const COL = {
  title: '#0f172a',
  body: '#334155',
  muted: '#64748b',
  faint: '#94a3b8',
  border: '#cbd5e1',
  rule: '#e2e8f0',
  accent: '#1e3a5f',
  thead: '#f1f5f9',
  stripe: '#f8fafc',
};

function moneyishHours(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '0.00';
  return v.toFixed(2);
}

/** Tank Report durations: always "Xh Ym". */
function formatXhYmFromHours(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return '0h 0m';
  const totalMin = Math.round(v * 60);
  return `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;
}

function formatXhYmFromMs(ms) {
  const v = Number(ms);
  if (!Number.isFinite(v) || v < 0) return '0h 0m';
  const totalMin = Math.round(v / 60000);
  return `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;
}

function formatReportDuration(opts = {}) {
  if (opts.ms != null && Number.isFinite(Number(opts.ms))) return formatXhYmFromMs(opts.ms);
  if (opts.hours != null && Number.isFinite(Number(opts.hours))) return formatXhYmFromHours(opts.hours);
  if (opts.display != null && String(opts.display).trim() !== '' && String(opts.display) !== '—') {
    return String(opts.display);
  }
  return '—';
}

function fmtWhen(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function createDoc(title, opts = {}) {
  const landscape = opts.layout === 'landscape';
  const M = landscape
    ? { top: 36, left: 36, right: 36, bottom: 42 }
    : { top: 48, left: 42, right: 42, bottom: 48 };
  const doc = new PDFDocument({
    size: 'LETTER',
    layout: landscape ? 'landscape' : 'portrait',
    margins: M,
    bufferPages: true,
    autoFirstPage: true,
    info: { Title: title, Author: 'Factory Scan Clock' },
  });
  return { doc, M, contentW: () => doc.page.width - M.left - M.right };
}

function finalizePdf(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i += 1) {
      doc.switchToPage(range.start + i);
      const bottom = doc.page.height - 28;
      doc.font('Helvetica').fontSize(8).fillColor(COL.faint);
      doc.text(`Page ${i + 1} of ${range.count}`, 42, bottom, {
        width: doc.page.width - 84,
        align: 'center',
        lineBreak: false,
      });
    }
    doc.end();
  });
}

function drawTitleBlock(doc, M, contentW, opts) {
  let y = M.top;
  doc.font('Helvetica-Bold').fontSize(16).fillColor(COL.title).text(opts.title, M.left, y, { width: contentW });
  y = doc.y + 2;
  doc.font('Helvetica').fontSize(10).fillColor(COL.accent).text(opts.subtitle || '', M.left, y, { width: contentW });
  y = doc.y + 6;
  doc.font('Helvetica').fontSize(8).fillColor(COL.muted).text(opts.metaLine || '', M.left, y, { width: contentW });
  y = doc.y + 10;
  doc.moveTo(M.left, y).lineTo(M.left + contentW, y).strokeColor(COL.rule).lineWidth(1).stroke();
  return y + 12;
}

function ensureSpace(doc, M, y, need) {
  if (y + need > doc.page.height - M.bottom - 12) {
    doc.addPage();
    return M.top;
  }
  return y;
}

/**
 * Draw a simple key/value info grid.
 */
function drawInfoGrid(doc, M, contentW, y, items, cols = 2) {
  const gap = 10;
  const colW = (contentW - gap * (cols - 1)) / cols;
  const rowH = 36;
  let i = 0;
  while (i < items.length) {
    y = ensureSpace(doc, M, y, rowH + 4);
    for (let c = 0; c < cols && i < items.length; c += 1, i += 1) {
      const item = items[i];
      const x = M.left + c * (colW + gap);
      doc.roundedRect(x, y, colW, rowH - 4, 4).fill(COL.thead);
      doc.font('Helvetica').fontSize(7).fillColor(COL.muted).text(String(item.label || ''), x + 8, y + 6, {
        width: colW - 16,
        lineBreak: false,
      });
      doc.font('Helvetica-Bold').fontSize(10).fillColor(COL.title).text(String(item.value ?? '—'), x + 8, y + 16, {
        width: colW - 16,
        lineBreak: false,
      });
    }
    y += rowH;
  }
  return y + 4;
}

function drawSectionHeading(doc, M, contentW, y, title) {
  y = ensureSpace(doc, M, y, 28);
  doc.font('Helvetica-Bold').fontSize(12).fillColor(COL.accent).text(title, M.left, y, { width: contentW });
  y = doc.y + 4;
  doc.moveTo(M.left, y).lineTo(M.left + contentW, y).strokeColor(COL.rule).lineWidth(0.8).stroke();
  return y + 8;
}

/**
 * Table with automatic page breaks and repeated headers.
 * columns: [{ key, label, width, align? }]
 */
function drawTable(doc, M, y, columns, rows, opts = {}) {
  const contentW = columns.reduce((s, c) => s + c.width, 0);
  const headerH = 20;
  const fontSize = opts.fontSize || 8;
  const rowPad = 4;

  function drawHeader(atY) {
    doc.save();
    doc.rect(M.left, atY, contentW, headerH).fill(COL.thead);
    doc.rect(M.left, atY, contentW, headerH).strokeColor(COL.border).lineWidth(0.6).stroke();
    let x = M.left;
    for (const col of columns) {
      doc
        .font('Helvetica-Bold')
        .fontSize(fontSize)
        .fillColor(COL.title)
        .text(col.label, x + 4, atY + 6, {
          width: col.width - 8,
          align: col.align || 'left',
          lineBreak: false,
        });
      x += col.width;
    }
    doc.restore();
    return atY + headerH;
  }

  function measureRow(row) {
    let maxH = 16;
    for (const col of columns) {
      const text = String(row[col.key] == null || row[col.key] === '' ? '—' : row[col.key]);
      const h = doc.heightOfString(text, {
        width: col.width - 8,
        font: 'Helvetica',
        size: fontSize,
      });
      maxH = Math.max(maxH, Math.ceil(h) + rowPad * 2);
    }
    return Math.min(maxH, opts.maxRowH || 48);
  }

  y = ensureSpace(doc, M, y, headerH + 24);
  y = drawHeader(y);

  rows.forEach((row, idx) => {
    const rh = measureRow(row);
    if (y + rh > doc.page.height - M.bottom - 12) {
      doc.addPage();
      y = M.top;
      y = drawHeader(y);
    }
    const emphasize = opts.emphasizeLast && idx === rows.length - 1;
    if (emphasize) {
      doc.rect(M.left, y, contentW, rh).fill('#e8eef5');
    } else if (idx % 2 === 1) {
      doc.rect(M.left, y, contentW, rh).fill(COL.stripe);
    }
    doc.rect(M.left, y, contentW, rh).strokeColor(COL.rule).lineWidth(0.4).stroke();
    let x = M.left;
    for (const col of columns) {
      const text = String(row[col.key] == null || row[col.key] === '' ? '—' : row[col.key]);
      doc
        .font(emphasize ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(fontSize)
        .fillColor(emphasize ? COL.title : COL.body)
        .text(text, x + 4, y + rowPad, {
          width: col.width - 8,
          align: col.align || 'left',
          height: rh - rowPad,
        });
      x += col.width;
    }
    y += rh;
  });

  if (!rows.length) {
    y = ensureSpace(doc, M, y, 22);
    doc.font('Helvetica').fontSize(8).fillColor(COL.muted).text(opts.emptyText || 'No records.', M.left + 4, y + 4);
    y += 22;
  }
  return y + 8;
}

function buildTankDailySummaryPdfBuffer({ date, tanks }) {
  const { doc, M, contentW } = createDoc(`Tank Daily Summary — ${date}`);
  const w = contentW();
  const generatedAt = new Date().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  let y = drawTitleBlock(doc, M, w, {
    title: 'Tank Daily Summary',
    subtitle: 'Production progress by tank',
    metaLine: `Date: ${date}  ·  Tanks: ${(tanks || []).length}  ·  Generated: ${generatedAt}`,
  });

  // Column widths must sum to content width (~528 on Letter with 42px margins).
  const cols = [
    { key: 'tank', label: 'Tank #', width: 52 },
    { key: 'team', label: 'Team', width: 70 },
    { key: 'machine', label: 'Machine', width: 78 },
    { key: 'phase', label: 'Phase', width: 68 },
    { key: 'status', label: 'Status', width: 58 },
    { key: 'phaseTime', label: 'Phase Time', width: 52, align: 'right' },
    { key: 'totalTime', label: 'Total Run', width: 52, align: 'right' },
    { key: 'progress', label: 'Progress', width: 42, align: 'right' },
    { key: 'last', label: 'Last Activity', width: 56 },
  ];

  const rows = (tanks || []).map((t) => ({
    tank: t.tank_number,
    team: t.team_name || '—',
    machine: t.machine_name || '—',
    phase: t.current_phase || '—',
    status: t.production_status || t.status || '—',
    phaseTime: t.current_phase_time_display || '—',
    totalTime: t.tank_total_running_time_display || '—',
    progress: `${Number(t.percent_complete) || 0}%`,
    last: t.last_activity_at ? fmtWhen(t.last_activity_at) : '—',
  }));

  y = drawTable(doc, M, y, cols, rows, { emptyText: 'No tanks worked on this day.' });

  return finalizePdf(doc);
}

function buildTankReportPdfBuffer(data) {
  const tank = (data && data.tank) || {};
  const laborHours = (data && data.labor_hours) || {};
  const teamProduction = (data && data.team_production) || null;
  const phaseSummary = (teamProduction && teamProduction.phase_time_summary) || data.phase_time_summary || [];
  const pieces = data.pieces || [];
  const notes = data.production_notes || [];
  const downtime = data.downtime_intervals || [];
  const meta = data.report_meta || {};

  const tankNo = tank.tank_number || '—';
  const { doc, M, contentW } = createDoc(`Tank Report — ${tankNo}`);
  const w = contentW();
  const generatedAt = new Date().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  const totals = data.overview_totals || {};
  const totalLabor =
    laborHours.total_labor_hours != null
      ? laborHours.total_labor_hours
      : teamProduction && teamProduction.total_hours != null
        ? teamProduction.total_hours
        : 0;
  const totalRunning =
    laborHours.total_machine_hours != null
      ? laborHours.total_machine_hours
      : teamProduction && teamProduction.total_machine_hours != null
        ? teamProduction.total_machine_hours
        : totalLabor;

  // —— Page 1: Overview ——
  let y = drawTitleBlock(doc, M, w, {
    title: `Tank Report — ${tankNo}`,
    subtitle: 'Production overview',
    metaLine: `Generated: ${generatedAt}`,
  });

  y = drawSectionHeading(doc, M, w, y, 'Overview — Tank Information');
  y = drawInfoGrid(doc, M, w, y, [
    { label: 'Tank Number', value: tankNo },
    { label: 'Status', value: meta.production_status || tank.status || '—' },
    { label: 'Progress', value: `${meta.percent_complete != null ? meta.percent_complete : '—'}%` },
    { label: 'Project Name', value: tank.customer || '—' },
    { label: 'Model', value: tank.model || '—' },
    { label: 'Started', value: fmtWhen(tank.first_scanned_at || tank.started_at || meta.started_at) },
    { label: 'Configured Pieces', value: String(tank.piece_count != null ? tank.piece_count : pieces.length || 1) },
    {
      label: 'Completed Pieces',
      value: `${
        meta.completed_pieces != null
          ? meta.completed_pieces
          : pieces.filter((p) => String(p.status || '').toLowerCase() === 'completed').length
      }/${meta.piece_count != null ? meta.piece_count : tank.piece_count != null ? tank.piece_count : pieces.length || 1}`,
    },
    {
      label: 'Require Test',
      value:
        tank.requires_test === true || tank.requires_test === 1 || tank.requires_test === 'true'
          ? 'Yes'
          : 'No',
    },
    { label: 'Current Phase', value: meta.current_phase || '—' },
    { label: 'Piece', value: meta.piece_label || `Piece ${tank.current_piece_number || 1}` },
    { label: 'Completed', value: fmtWhen(tank.completed_at) },
    { label: 'Duration', value: tank.duration_display || '—' },
    {
      label: 'Total Running Time',
      value: formatReportDuration({
        ms: totals.total_production_running_ms,
        display: totals.total_production_running_display,
      }),
    },
    {
      label: 'Total Labor Time',
      value: formatReportDuration({
        ms: totals.total_labor_ms,
        display: totals.total_labor_display,
      }),
    },
    {
      label: 'Testing / QA-QC Time',
      value: formatReportDuration({
        ms: totals.testing_elapsed_ms,
        display: totals.testing_elapsed_display,
      }),
    },
    { label: 'Downtime Total', value: data.downtime_total_display || '00:00' },
    { label: 'Domes Installed', value: tank.domes_installed_display || '—' },
    { label: 'Description', value: tank.description || '—' },
  ]);

  // —— FAB SHOP ——
  doc.addPage();
  y = drawTitleBlock(doc, M, w, {
    title: `Tank Report — ${tankNo}`,
    subtitle: 'FAB SHOP',
    metaLine: `Generated: ${generatedAt}`,
  });
  y = drawSectionHeading(doc, M, w, y, 'FAB SHOP');
  y = drawInfoGrid(doc, M, w, y, [
    { label: 'Winding Machine', value: meta.machine_name || '—' },
    {
      label: 'FAB Team',
      value:
        meta.team_name && /^FAB Internal/i.test(String(meta.team_name))
          ? 'Fabrication'
          : meta.team_name || '—',
    },
    {
      label: 'FAB Running Time',
      value: formatReportDuration({
        ms:
          totals.fab_running_ms != null
            ? totals.fab_running_ms
            : teamProduction && teamProduction.total_running_ms != null
              ? teamProduction.total_running_ms
              : laborHours.total_running_ms,
        hours: totalRunning,
        display:
          totals.fab_running_display ||
          (teamProduction && teamProduction.total_running_display) ||
          laborHours.total_running_display,
      }),
    },
    {
      label: 'FAB Labor Time',
      value: formatReportDuration({
        ms:
          totals.fab_labor_ms != null
            ? totals.fab_labor_ms
            : teamProduction && teamProduction.total_labor_ms != null
              ? teamProduction.total_labor_ms
              : laborHours.total_labor_ms,
        hours: totalLabor,
        display:
          totals.fab_labor_display ||
          (teamProduction && teamProduction.total_labor_display) ||
          laborHours.total_labor_display,
      }),
    },
    {
      label: 'FAB Labor Cost (deduplicated)',
      value:
        teamProduction && teamProduction.total_estimated_labor_cost != null
          ? `$${Number(teamProduction.total_estimated_labor_cost).toFixed(2)}`
          : '—',
    },
    ...(teamProduction &&
    teamProduction.raw_session_estimated_labor_cost != null &&
    Math.abs(
      Number(teamProduction.raw_session_estimated_labor_cost) -
        Number(teamProduction.total_estimated_labor_cost || 0)
    ) > 0.005
      ? [
          {
            label: 'Raw Session Labor Cost (reference)',
            value: `$${Number(teamProduction.raw_session_estimated_labor_cost).toFixed(2)}`,
          },
        ]
      : []),
    { label: 'FAB Downtime', value: data.downtime_total_display || '00:00' },
  ]);
  // —— FAB workflow: mode, reconciliation (raw vs deduplicated), Simplified by piece ——
  const fabWf = fabWorkflowExport(data);
  y = drawSectionHeading(doc, M, w, y, `FAB Workflow — ${fabWf.mode_label}`);
  if (fabWf.reconciliation.length) {
    y = drawTable(
      doc,
      M,
      y,
      [
        { key: 'label', label: 'Line', width: 300 },
        { key: 'display', label: 'Time', width: 60, align: 'right' },
        { key: 'basis', label: 'Basis', width: 168 },
      ],
      fabWf.reconciliation.map((r) => ({ label: r.label, display: r.display, basis: r.basis })),
      { emptyText: '' }
    );
  }
  if (fabWf.showSimplified) {
    y = drawSectionHeading(doc, M, w, y, 'Simplified Fabrication — Production Running Time by Piece');
    y = drawTable(
      doc,
      M,
      y,
      [
        { key: 'piece', label: 'Piece', width: 40 },
        { key: 'running', label: 'Running', width: 60, align: 'right' },
        { key: 'labor', label: 'Labor', width: 56, align: 'right' },
        { key: 'activities', label: 'Activities', width: 160 },
        { key: 'employees', label: 'Employees', width: 212 },
      ],
      fabWf.simplified_pieces.map((p) => ({
        piece: `P${p.piece_number}`,
        running: p.running_display,
        labor: p.labor_display,
        activities: p.activities.map((a) => `${a.name} ${a.running_display}`).join('; ') || '—',
        employees: p.employees.map((e) => `${e.employee_name} ${e.total_display}`).join('; ') || '—',
      })),
      { emptyText: 'No Simplified Fabrication production recorded.' }
    );
  }
  if (fabWf.showPhase) {
    y = drawSectionHeading(
      doc,
      M,
      w,
      y,
      fabWf.mode === 'mixed' ? 'FAB Phase Summary — Phase-Based Fabrication' : 'FAB Phase Summary'
    );
  }

  const phaseRows = (fabWf.showPhase ? fabWf.phase_summary : []).map((p) => ({
    phase: p.phase_name || p.phase_code || '—',
    status: p.status_label || p.status || '—',
    time: formatReportDuration({
      ms: p.total_duration_ms,
      hours: p.total_duration_hours,
      display: p.total_duration_display,
    }),
    detail: p.summary_line || '',
  }));
  if (fabWf.showPhase) {
    y = drawTable(
      doc,
      M,
      y,
      [
        { key: 'phase', label: 'Phase', width: 110 },
        { key: 'status', label: 'Status', width: 70 },
        { key: 'time', label: 'Time', width: 60, align: 'right' },
        { key: 'detail', label: 'Summary', width: 288 },
      ],
      phaseRows,
      { emptyText: 'No phase activity recorded.' }
    );
  }

  // Individual employee labor (combined across both workflows, each employee counted once)
  const memberBreakdown = (teamProduction && teamProduction.member_breakdown) || [];
  if (memberBreakdown.length) {
    y = drawSectionHeading(doc, M, w, y, 'FAB Employee Labor (combined, deduplicated)');
    const laborRows = fabWf.employees.map((e) => ({
      employee: e.employee_name || '—',
      workflows: e.workflows_label || '—',
      phase: formatXhYmFromMs(e.phase_ms),
      simplified: formatXhYmFromMs(e.simplified_ms),
      time: formatXhYmFromMs(e.total_ms),
      cost: `$${e.estimated_cost.toFixed(2)}`,
    }));
    laborRows.push({
      employee: 'TOTAL',
      workflows: '',
      phase: '',
      simplified: '',
      time: formatXhYmFromMs(fabWf.totals.labor_ms),
      cost: `$${fabWf.totals.estimated_cost.toFixed(2)}`,
    });
    y = drawTable(
      doc,
      M,
      y,
      [
        { key: 'employee', label: 'Employee', width: 120 },
        { key: 'workflows', label: 'Workflow(s)', width: 150 },
        { key: 'phase', label: 'Phase-Based', width: 60, align: 'right' },
        { key: 'simplified', label: 'Simplified', width: 60, align: 'right' },
        { key: 'time', label: 'Combined', width: 70, align: 'right' },
        { key: 'cost', label: 'Cost', width: 68, align: 'right' },
      ],
      laborRows,
      { emptyText: 'No labor membership history.' }
    );
  }

  const phases = (teamProduction && teamProduction.phases) || [];
  for (const phase of phases) {
    y = drawSectionHeading(
      doc,
      M,
      w,
      y,
      `${phase.phase_name || phase.phase_code || 'Phase'} · raw sessions ${formatReportDuration({
        ms: phase.phase_total_duration_ms,
        hours: phase.phase_total_hours,
        display: phase.phase_total_display,
      })}`
    );
    const sessionRows = (phase.sessions || []).map((s) => ({
      team: `${s.team_name || '—'} · ${s.workflow === 'simplified' ? 'Simplified' : 'Phase-Based'}`,
      start: fmtWhen(s.started_at),
      end:
        s.status === 'running'
          ? 'In progress'
          : fmtWhen(s.ended_at || s.finished_at || s.stopped_at),
      duration: formatReportDuration({
        hours: s.duration_hours,
        display: s.duration_display,
      }),
      status: s.status_label || s.status || '—',
    }));
    y = drawTable(
      doc,
      M,
      y,
      [
        { key: 'team', label: 'Team · Workflow', width: 140 },
        { key: 'start', label: 'Start', width: 110 },
        { key: 'end', label: 'End', width: 110 },
        { key: 'duration', label: 'Duration', width: 70, align: 'right' },
        { key: 'status', label: 'Status', width: 98 },
      ],
      sessionRows,
      { emptyText: 'No sessions for this phase.' }
    );
  }

  // —— FAB piece / notes / downtime ——
  doc.addPage();
  y = drawTitleBlock(doc, M, w, {
    title: `Tank Report — ${tankNo}`,
    subtitle: 'FAB SHOP — piece history, notes & downtime',
    metaLine: `Generated: ${generatedAt}`,
  });
  y = drawSectionHeading(doc, M, w, y, 'FAB Piece History');
  const pieceReports = data.piece_reports || [];
  if (pieceReports.length) {
    for (const pr of pieceReports) {
      const phaseRows = (pr.phase_time_summary || []).filter(
        (row) =>
          String(row.status || '') !== 'not_started' || (Number(row.total_duration_ms) || 0) > 0
      );
      // Compact PDF: always show piece header; only include phases with activity when available.
      y = drawSectionHeading(
        doc,
        M,
        w,
        y,
        `Piece ${pr.piece_number} · ${pr.status || '—'} · ${formatReportDuration({
          ms: pr.total_duration_ms,
          hours: pr.total_duration_hours,
          display: pr.total_duration_display || '0h 0m',
        })}${
          pr.completed_at ? ` · Completed ${fmtWhen(pr.completed_at)}` : ''
        }`
      );
      y = drawTable(
        doc,
        M,
        y,
        [
          { key: 'phase', label: 'Phase', width: 160 },
          { key: 'status', label: 'Status', width: 100 },
          { key: 'time', label: 'Time', width: 268, align: 'right' },
        ],
        (phaseRows.length ? phaseRows : pr.phase_time_summary || []).map((row) => ({
          phase: row.phase_name || row.phase_code || '—',
          status: row.status_label || row.status || '—',
          time: formatReportDuration({
            ms: row.total_duration_ms,
            hours: row.total_duration_hours,
            display: row.total_duration_display,
          }),
        })),
        { emptyText: 'No phase activity for this piece.' }
      );
    }
  } else {
    y = drawTable(
      doc,
      M,
      y,
      [
        { key: 'piece', label: 'Piece #', width: 54 },
        { key: 'status', label: 'Status', width: 80 },
        { key: 'started', label: 'Started', width: 130 },
        { key: 'completed', label: 'Completed', width: 130 },
        { key: 'operator', label: 'Operator', width: 134 },
      ],
      (pieces || []).map((p) => ({
        piece: String(p.piece_number),
        status: p.status || '—',
        started: fmtWhen(p.started_at),
        completed: fmtWhen(p.completed_at),
        operator: p.operator_name || '—',
      })),
      { emptyText: 'No piece tracking records.' }
    );
  }

  const generalNotes = (notes || []).filter((n) => String(n.note_type || '').toLowerCase() !== 'correction');
  const corrections = (notes || []).filter((n) => String(n.note_type || '').toLowerCase() === 'correction');

  y = drawSectionHeading(doc, M, w, y, 'Notes');
  y = drawTable(
    doc,
    M,
    y,
    [
      { key: 'when', label: 'When', width: 110 },
      { key: 'type', label: 'Type', width: 70 },
      { key: 'piece', label: 'Piece', width: 40, align: 'right' },
      { key: 'team', label: 'Team', width: 80 },
      { key: 'note', label: 'Note', width: 228 },
    ],
    generalNotes.map((n) => ({
      when: fmtWhen(n.created_at),
      type: n.note_type || '—',
      piece: n.piece_number != null ? String(n.piece_number) : '—',
      team: n.team_name || '—',
      note: n.body || '—',
    })),
    { emptyText: 'No notes recorded.' }
  );

  y = drawSectionHeading(doc, M, w, y, 'Corrections');
  y = drawTable(
    doc,
    M,
    y,
    [
      { key: 'when', label: 'When', width: 110 },
      { key: 'piece', label: 'Piece', width: 40, align: 'right' },
      { key: 'team', label: 'Team', width: 90 },
      { key: 'note', label: 'Correction Note', width: 288 },
    ],
    corrections.map((n) => ({
      when: fmtWhen(n.created_at),
      piece: n.piece_number != null ? String(n.piece_number) : '—',
      team: n.team_name || '—',
      note: n.body || '—',
    })),
    { emptyText: 'No corrections recorded.' }
  );

  y = drawSectionHeading(doc, M, w, y, 'Downtime History');
  y = drawTable(
    doc,
    M,
    y,
    [
      { key: 'start', label: 'Start', width: 110 },
      { key: 'end', label: 'End', width: 110 },
      { key: 'duration', label: 'Duration', width: 55, align: 'right' },
      { key: 'reason', label: 'Reason', width: 90 },
      { key: 'note', label: 'Note', width: 90 },
      { key: 'phase', label: 'Phase', width: 73 },
    ],
    (downtime || []).map((d) => ({
      start: fmtWhen(d.started_at),
      end: d.ended_at ? fmtWhen(d.ended_at) : d.open ? 'Open' : '—',
      duration: d.duration_display || '—',
      reason: d.reason_label || d.reason_code || '—',
      note: d.reason_note || '—',
      phase: d.phase_name || '—',
    })),
    { emptyText: 'No downtime recorded.' }
  );

  // —— ASSEMBLY ——
  const at = data.assembly_testing || null;
  doc.addPage();
  y = drawTitleBlock(doc, M, w, {
    title: `Tank Report — ${tankNo}`,
    subtitle: 'ASSEMBLY',
    metaLine: `Generated: ${generatedAt}`,
  });
  y = drawSectionHeading(doc, M, w, y, 'ASSEMBLY');
  y = drawInfoGrid(doc, M, w, y, [
    { label: 'FAB Completed', value: at ? fmtWhen(at.fab_completed_at) : '—' },
    { label: 'Assembly Started', value: at ? fmtWhen(at.assembly_started_at) : '—' },
    { label: 'Assembly Finished', value: at ? fmtWhen(at.assembly_completed_at) : '—' },
    {
      label: 'Assembly Duration',
      value: formatReportDuration({
        ms: totals.assembly_duration_ms != null ? totals.assembly_duration_ms : at && at.assembly_duration_ms,
        display:
          totals.assembly_duration_display || (at && at.assembly_duration_display) || '0h 0m',
      }),
    },
    {
      label: 'Assembly Labor Time',
      value: formatReportDuration({
        ms: totals.assembly_labor_ms != null ? totals.assembly_labor_ms : at && at.total_stage_labor_ms,
        display:
          totals.assembly_labor_display || (at && at.total_stage_labor_display) || '0h 0m',
      }),
    },
    {
      label: 'Testing / QA-QC Time (excluded from totals)',
      value: formatReportDuration({
        ms: totals.testing_elapsed_ms != null ? totals.testing_elapsed_ms : at && at.testing_elapsed_ms,
        display:
          totals.testing_elapsed_display || (at && at.testing_elapsed_display) || '0h 0m',
      }),
    },
    { label: 'Test Result', value: (at && at.latest_test_result) || '—' },
  ]);
  y = drawSectionHeading(doc, M, w, y, 'Assembly Labor Sessions');
  y = drawTable(
    doc,
    M,
    y,
    [
      { key: 'stage', label: 'Stage', width: 80 },
      { key: 'team', label: 'Team', width: 100 },
      { key: 'start', label: 'Start', width: 110 },
      { key: 'end', label: 'End', width: 110 },
      { key: 'duration', label: 'Duration', width: 70, align: 'right' },
      { key: 'status', label: 'Status', width: 58 },
    ],
    ((at && at.stage_sessions) || [])
      .filter((s) => {
        const stage = String(s.stage || '').toUpperCase();
        return stage === 'ASSEMBLY' || stage === 'CORRECTION';
      })
      .map((s) => ({
        stage: s.stage || '—',
        team: s.team_name || '—',
        start: fmtWhen(s.started_at),
        end: s.status === 'active' ? 'In progress' : fmtWhen(s.ended_at),
        duration: s.duration_display || '—',
        status: s.status || '—',
      })),
    { emptyText: 'No Assembly labor sessions.' }
  );
  y = drawSectionHeading(doc, M, w, y, 'Test Attempts');
  y = drawTable(
    doc,
    M,
    y,
    [
      { key: 'result', label: 'Result', width: 60 },
      { key: 'when', label: 'When', width: 120 },
      { key: 'who', label: 'Tester / Team', width: 140 },
      { key: 'note', label: 'Note', width: 208 },
    ],
    ((at && at.test_attempts) || []).map((a) => ({
      result: a.result || '—',
      when: fmtWhen(a.attempted_at),
      who: a.tester_employee_name || a.team_name || '—',
      note: a.failure_note || '—',
    })),
    { emptyText: 'No test attempts.' }
  );

  // —— DOME SHOP ——
  const domeShop = data.dome_shop || {};
  doc.addPage();
  y = drawTitleBlock(doc, M, w, {
    title: `Tank Report — ${tankNo}`,
    subtitle: 'DOME SHOP',
    metaLine: `Generated: ${generatedAt}`,
  });
  y = drawSectionHeading(doc, M, w, y, 'DOME SHOP');
  y = drawInfoGrid(doc, M, w, y, [
    {
      label: 'Dome Shop Running Time',
      value: formatReportDuration({
        ms: totals.dome_shop_running_ms != null ? totals.dome_shop_running_ms : domeShop.production_ms,
        display: totals.dome_shop_running_display || domeShop.production_display || '0h 0m',
      }),
    },
    {
      label: 'Dome Shop Labor Time',
      value: formatReportDuration({
        ms: totals.dome_shop_labor_ms != null ? totals.dome_shop_labor_ms : domeShop.labor_ms,
        display: totals.dome_shop_labor_display || domeShop.labor_display || '0h 0m',
      }),
    },
    {
      label: 'Dome Production Running',
      value: formatReportDuration({
        ms: totals.dome_production_ms != null ? totals.dome_production_ms : domeShop.dome_production_ms,
        display: totals.dome_production_display || domeShop.dome_production_display || '0h 0m',
      }),
    },
    {
      label: 'Bulkhead Production Running',
      value: formatReportDuration({
        ms:
          totals.bulkhead_production_ms != null
            ? totals.bulkhead_production_ms
            : domeShop.bulkhead_production_ms,
        display:
          totals.bulkhead_production_display || domeShop.bulkhead_production_display || '0h 0m',
      }),
    },
  ]);

  y = drawSectionHeading(doc, M, w, y, 'Domes');
  y = drawTable(
    doc,
    M,
    y,
    [
      { key: 'number', label: 'Dome #', width: 70 },
      { key: 'type', label: 'Type', width: 70 },
      { key: 'diameter', label: 'Dia', width: 40 },
      { key: 'prod', label: 'Prod status', width: 70 },
      { key: 'running', label: 'Running', width: 55, align: 'right' },
      { key: 'labor', label: 'Labor', width: 55, align: 'right' },
      { key: 'install', label: 'Install', width: 90 },
      { key: 'workers', label: 'Fabricators', width: 78 },
    ],
    (domeShop.domes || []).map((d) => ({
      number: d.dome_number || '—',
      type: d.dome_type || '—',
      diameter: d.diameter_label || (d.diameter_ft != null ? `${d.diameter_ft}'` : '—'),
      prod: d.production_status || '—',
      running: d.production_display || '0h 0m',
      labor: d.labor_display || '0h 0m',
      install: d.installation_status_label || d.installation_status || '—',
      workers: (d.fabricators || [])
        .map((f) => f.name || f.employee_name)
        .filter(Boolean)
        .join(', '),
    })),
    { emptyText: 'No linked Domes.' }
  );

  y = drawSectionHeading(doc, M, w, y, 'Bulkheads');
  y = drawTable(
    doc,
    M,
    y,
    [
      { key: 'number', label: 'Bulkhead #', width: 80 },
      { key: 'type', label: 'Type', width: 70 },
      { key: 'diameter', label: 'Dia', width: 40 },
      { key: 'prod', label: 'Prod status', width: 70 },
      { key: 'running', label: 'Running', width: 55, align: 'right' },
      { key: 'labor', label: 'Labor', width: 55, align: 'right' },
      { key: 'install', label: 'Install', width: 90 },
      { key: 'workers', label: 'Workers', width: 68 },
    ],
    (domeShop.bulkheads || []).map((b) => ({
      number: b.bulkhead_number || '—',
      type: b.bulkhead_type || '—',
      diameter: b.diameter_label || (b.diameter_ft != null ? `${b.diameter_ft}'` : '—'),
      prod: b.production_status || '—',
      running: b.production_display || '0h 0m',
      labor: b.labor_display || '0h 0m',
      install: b.installation_status_label || b.installation_status || '—',
      workers: (b.workers || [])
        .map((w) => w.name || w.employee_name)
        .filter(Boolean)
        .join(', '),
    })),
    { emptyText: 'No linked Bulkheads.' }
  );

  return finalizePdf(doc);
}

function buildTankLaborRangePdfBuffer(report) {
  const start = (report && report.start_date) || '—';
  const end = (report && report.end_date) || '—';
  const rangeLabel = start === end ? start : `${start} → ${end}`;
  const generatedAt = new Date().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const tanks = (report && report.tanks) || [];
  const totals = (report && report.totals) || {};
  const { doc, M, contentW } = createDoc(`Tank Labor Report — ${rangeLabel}`, { layout: 'landscape' });
  const w = contentW();
  let y = drawTitleBlock(doc, M, w, {
    title: 'Tank Labor Report',
    subtitle: 'Department Labor Breakdown',
    metaLine: `Date range: ${rangeLabel}  ·  Tanks: ${tanks.length}  ·  Generated: ${generatedAt}`,
  });
  const cols = [
    { key: 'tank', label: 'Tank Number', width: 140 },
    { key: 'running', label: 'Total Running Time', width: 100, align: 'right' },
    { key: 'fab', label: 'FAB Hours', width: 90, align: 'right' },
    { key: 'assembly', label: 'Assembly Hours', width: 100, align: 'right' },
    { key: 'dome', label: 'Dome Shop Hours', width: 105, align: 'right' },
    { key: 'labor', label: 'Total Labor Hours', width: 100, align: 'right' },
    { key: 'cost', label: 'Labor Cost', width: 85, align: 'right' },
  ];
  const rows = tanks.map((t) => ({
    tank: t.tank_number,
    running: t.total_running_display || '0h 0m',
    fab: t.fab_labor_display || '0h 0m',
    assembly: t.assembly_labor_display || '0h 0m',
    dome: t.dome_shop_labor_display || '0h 0m',
    labor: t.department_total_display || t.total_labor_display || '0h 0m',
    cost: t.total_labor_cost != null ? `$${Number(t.total_labor_cost).toFixed(2)}` : '$0.00',
  }));
  if ((Number(totals.cross_tank_overlap_removed_ms) || 0) > 0) {
    rows.push({
      tank: 'TANK-ATTRIBUTED SUM',
      running: totals.total_running_display || '0h 0m',
      fab: totals.tank_attributed_fab_labor_display || '0h 0m',
      assembly: totals.tank_attributed_assembly_labor_display || '0h 0m',
      dome: totals.tank_attributed_dome_shop_labor_display || '0h 0m',
      labor: totals.tank_attributed_total_labor_display || '0h 0m',
      cost:
        totals.tank_attributed_total_labor_cost != null
          ? `$${Number(totals.tank_attributed_total_labor_cost).toFixed(2)}`
          : '$0.00',
    });
  }
  rows.push({
    tank: 'GRAND TOTAL (Unique Labor)',
    running: totals.total_running_display || '0h 0m',
    fab: totals.fab_labor_display || '0h 0m',
    assembly: totals.assembly_labor_display || '0h 0m',
    dome: totals.dome_shop_labor_display || '0h 0m',
    labor: totals.department_total_display || totals.total_labor_display || '0h 0m',
    cost:
      totals.unique_labor_cost != null
        ? `$${Number(totals.unique_labor_cost).toFixed(2)}`
        : totals.total_labor_cost != null
          ? `$${Number(totals.total_labor_cost).toFixed(2)}`
          : '$0.00',
  });
  y = drawTable(doc, M, y, cols, rows, {
    emptyText: 'No tanks with production activity in this date range.',
    emphasizeLast: rows.length > 0,
    fontSize: 8,
    maxRowH: 56,
  });
  y = ensureSpace(doc, M, y, 36);
  doc.font('Helvetica').fontSize(8).fillColor(COL.muted).text(
    'Per-tank rows reflect tank-attributed labor hours and cost. GRAND TOTAL reports unique employee labor (merging overlapping concurrent assignments across tanks) and deduplicated labor cost. Running time is separate from labor hours.',
    M.left,
    y,
    { width: w }
  );
  return finalizePdf(doc);
}

module.exports = {
  buildTankDailySummaryPdfBuffer,
  buildTankReportPdfBuffer,
  buildTankLaborRangePdfBuffer,
};
