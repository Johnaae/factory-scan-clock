'use strict';

/**
 * Shared FAB-workflow section for the Tank Report exports (CSV / PDF / Excel).
 * Reads ONLY the payload built for the web Tank Report (team_production.fab_workflow_breakdown etc.),
 * so exports reconcile with the screen. No separate labor math.
 *
 * Terminology (kept distinct everywhere):
 *  - Duration                        : tank lifecycle (first scan -> last event), tank.duration_display
 *  - Raw session total               : sum of every FAB session's wall-clock length (may overlap)
 *  - Production Running Time         : deduplicated: raw - downtime - cross-workflow overlap
 *  - Employee Labor                  : union of each employee's intervals (never double counted)
 */

const WORKFLOW_LABEL = {
  phase: 'Phase-Based Fabrication',
  simplified: 'Simplified Fabrication',
};

function hm(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '0h 0m';
  const totalMin = Math.round(n / 60000);
  return `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;
}
function hoursDec(ms) {
  const n = Number(ms);
  return Number.isFinite(n) ? Math.round((n / 3600000) * 100) / 100 : 0;
}
function money(n) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

function modeLabel(mode) {
  if (mode === 'mixed') return 'Mixed (Phase-Based + Simplified)';
  if (mode === 'simplified') return WORKFLOW_LABEL.simplified;
  if (mode === 'phase') return WORKFLOW_LABEL.phase;
  return 'No Fabrication production';
}

function workflowNames(list) {
  return (list || []).map((w) => WORKFLOW_LABEL[w] || w).join(' + ');
}

function fabWorkflowExport(data) {
  const tp = (data && data.team_production) || {};
  const wf = tp.fab_workflow_breakdown || null;
  const mode = wf && wf.mode ? wf.mode : tp.phases && tp.phases.length ? 'phase' : 'none';
  const out = {
    mode,
    mode_label: modeLabel(mode),
    showPhase: mode === 'phase' || mode === 'mixed' || mode === 'none',
    showSimplified: mode === 'simplified' || mode === 'mixed',
    reconciliation: [],
    simplified_pieces: [],
    employees: [],
    phase_summary: [],
    totals: {
      running_ms: Number(tp.total_running_ms) || 0,
      labor_ms: Number(tp.total_labor_ms) || 0,
      estimated_cost: 0,
      phase_running_ms: 0,
      simplified_running_ms: 0,
    },
  };

  // Phase summary: Phase-Based sessions only in a mixed tank; everything otherwise (unchanged).
  if (mode === 'mixed' && tp.phase_time_summary_by_workflow) {
    out.phase_summary = tp.phase_time_summary_by_workflow.phase || [];
  } else if (mode !== 'simplified') {
    out.phase_summary = tp.phase_time_summary || (data && data.phase_time_summary) || [];
  }

  if (wf) {
    out.totals.phase_running_ms = Number(wf.phase.running_ms) || 0;
    out.totals.simplified_running_ms = Number(wf.simplified.running_ms) || 0;
    const rec = wf.reconciliation || {};
    out.reconciliation = [
      {
        key: 'phase_raw',
        label: `${WORKFLOW_LABEL.phase} — raw session total`,
        ms: wf.phase.raw_session_ms,
        basis: 'Raw (sum of session durations, may overlap)',
      },
      {
        key: 'simplified_raw',
        label: `${WORKFLOW_LABEL.simplified} — raw session total`,
        ms: wf.simplified.raw_session_ms,
        basis: 'Raw (sum of session durations, may overlap)',
      },
      {
        key: 'raw_total',
        label: 'Raw session total (both workflows)',
        ms: rec.raw_session_ms,
        basis: 'Raw',
      },
      {
        key: 'downtime',
        label: 'Less: downtime inside sessions',
        ms: -(Number(rec.downtime_excluded_ms) || 0),
        basis: 'Deduction',
      },
      {
        key: 'overlap',
        label: 'Less: overlap between workflows on the same piece (counted once)',
        ms: -(Number(rec.overlap_removed_ms) || 0),
        basis: 'Deduction',
      },
      {
        key: 'production_running',
        label: 'Production Running Time (deduplicated)',
        ms: rec.production_running_ms,
        basis: 'Deduplicated — matches Tank Report',
      },
      {
        key: 'employee_labor',
        label: 'Employee Labor (combined, each employee counted once)',
        ms: wf.combined.labor_ms,
        basis: 'Individual labor',
      },
    ].map((r) => ({ ...r, ms: Number(r.ms) || 0, display: `${r.ms < 0 ? '-' : ''}${hm(Math.abs(Number(r.ms) || 0))}` }));

    out.simplified_pieces = (wf.simplified.pieces || []).map((p) => ({
      piece_number: p.piece_number,
      running_ms: p.running_ms,
      running_display: hm(p.running_ms),
      running_hours: hoursDec(p.running_ms),
      labor_ms: p.labor_ms,
      labor_display: hm(p.labor_ms),
      session_count: p.session_count,
      activities: (p.activities || []).map((a) => ({
        code: a.activity_code,
        name: a.activity_name || a.activity_code,
        running_ms: a.running_ms,
        running_display: hm(a.running_ms),
      })),
      employees: (p.employees || []).map((e) => ({
        employee_id: e.employee_id,
        employee_name: e.employee_name,
        total_ms: e.total_ms,
        total_display: hm(e.total_ms),
      })),
    }));
  }

  // Individual employee labor (combined) with per-workflow split and cost.
  const phaseEmp = new Map(((wf && wf.phase.employees) || []).map((e) => [Number(e.employee_id), e]));
  const simpEmp = new Map(((wf && wf.simplified.employees) || []).map((e) => [Number(e.employee_id), e]));
  out.employees = (tp.member_breakdown || []).map((m) => {
    const id = Number(m.employee_id);
    const pMs = phaseEmp.has(id) ? Number(phaseEmp.get(id).total_ms) || 0 : 0;
    const sMs = simpEmp.has(id) ? Number(simpEmp.get(id).total_ms) || 0 : 0;
    const totalMs = Number(m.total_ms) || 0;
    return {
      employee_id: id,
      employee_code: m.employee_code || '',
      employee_name: m.employee_name || '',
      team: m.team_name || '',
      workflows: m.workflows || [],
      workflows_label: workflowNames(m.workflows),
      phase_ms: pMs,
      simplified_ms: sMs,
      total_ms: totalMs,
      total_display: hm(totalMs),
      total_hours: hoursDec(totalMs),
      hourly_rate: money(m.hourly_rate),
      estimated_cost: money(m.estimated_cost),
    };
  });
  const empSumCost = money(out.employees.reduce((s, e) => s + e.estimated_cost, 0));
  out.totals.estimated_cost =
    tp.total_estimated_labor_cost != null ? money(tp.total_estimated_labor_cost) : empSumCost;
  out.totals.raw_session_estimated_cost =
    tp.raw_session_estimated_labor_cost != null ? money(tp.raw_session_estimated_labor_cost) : null;
  return out;
}

/** Session history rows (raw, per session) with the workflow each belongs to. */
function workflowOfSession(s) {
  return s && s.workflow === 'simplified' ? WORKFLOW_LABEL.simplified : WORKFLOW_LABEL.phase;
}

module.exports = {
  WORKFLOW_LABEL,
  fabWorkflowExport,
  workflowOfSession,
  workflowNames,
  modeLabel,
  hm,
  hoursDec,
  money,
};
