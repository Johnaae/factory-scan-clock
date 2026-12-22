const tankNumber = document.getElementById('tankNumber');
const tankDescription = document.getElementById('tankDescription');
const tankCustomer = document.getElementById('tankCustomer');
const tankModel = document.getElementById('tankModel');
const tankPriority = document.getElementById('tankPriority');
const tankDueDate = document.getElementById('tankDueDate');
const tankNotes = document.getElementById('tankNotes');
const tankPieceCount = document.getElementById('tankPieceCount');
const tankRequiresTest = document.getElementById('tankRequiresTest');
const tankSearch = document.getElementById('tankSearch');
const btnClearTankSearch = document.getElementById('btnClearTankSearch');
const tankStatusFilter = document.getElementById('tankStatusFilter');
const tankDeptFilter = document.getElementById('tankDeptFilter');
const btnAddTank = document.getElementById('btnAddTank');
const tankHint = document.getElementById('tankHint');
const tankBody = document.getElementById('tankBody');
const btnPrintSelectedTanks = document.getElementById('btnPrintSelectedTanks');
const btnPrintAllTanks = document.getElementById('btnPrintAllTanks');
const btnSelectAllTanks = document.getElementById('btnSelectAllTanks');
const tankSelectAll = document.getElementById('tankSelectAll');
const dailySummaryDate = document.getElementById('dailySummaryDate');
const dailySummaryFilter = document.getElementById('dailySummaryFilter');
const dailySummaryBody = document.getElementById('dailySummaryBody');
const btnDailySummaryRefresh = document.getElementById('btnDailySummaryRefresh');
const btnDailySummaryCsv = document.getElementById('btnDailySummaryCsv');
const btnDailySummaryPrint = document.getElementById('btnDailySummaryPrint');
const productionNotesBody = document.getElementById('productionNotesBody');
const btnNotesRefresh = document.getElementById('btnNotesRefresh');
const tankEditBackdrop = document.getElementById('tankEditBackdrop');
const editTankId = document.getElementById('editTankId');
const editTankNumber = document.getElementById('editTankNumber');
const editTankStatus = document.getElementById('editTankStatus');
const editTankCustomer = document.getElementById('editTankCustomer');
const editTankModel = document.getElementById('editTankModel');
const editTankPriority = document.getElementById('editTankPriority');
const editTankDueDate = document.getElementById('editTankDueDate');
const editTankPieceCount = document.getElementById('editTankPieceCount');
const editTankRequiresTest = document.getElementById('editTankRequiresTest');
const editTankDescription = document.getElementById('editTankDescription');
const editTankNotes = document.getElementById('editTankNotes');
const editTankHint = document.getElementById('editTankHint');
const editTankDomeSection = document.getElementById('editTankDomeSection');
const editTankDomeList = document.getElementById('editTankDomeList');
const removeDomeBackdrop = document.getElementById('removeDomeBackdrop');
const removeDomeSummary = document.getElementById('removeDomeSummary');
const removeDomeReason = document.getElementById('removeDomeReason');
const removeDomeHint = document.getElementById('removeDomeHint');
const btnConfirmRemoveDome = document.getElementById('btnConfirmRemoveDome');
const btnCancelRemoveDome = document.getElementById('btnCancelRemoveDome');
const btnCloseRemoveDome = document.getElementById('btnCloseRemoveDome');
const addDomeBackdrop = document.getElementById('addDomeBackdrop');
const addDomeSummary = document.getElementById('addDomeSummary');
const addDomePiece = document.getElementById('addDomePiece');
const addDomeSelect = document.getElementById('addDomeSelect');
const addDomeNote = document.getElementById('addDomeNote');
const addDomeHint = document.getElementById('addDomeHint');
const btnConfirmAddDome = document.getElementById('btnConfirmAddDome');
const btnCancelAddDome = document.getElementById('btnCancelAddDome');
const btnCloseAddDome = document.getElementById('btnCloseAddDome');
let addDomeState = { tankId: null, tankNumber: '', busy: false };
const btnSaveTankEdit = document.getElementById('btnSaveTankEdit');
const btnCancelTankEdit = document.getElementById('btnCancelTankEdit');
const btnCloseTankEdit = document.getElementById('btnCloseTankEdit');
let editTankDomeState = { tankId: null, tankNumber: '', installs: [] };
let pendingRemoveDome = null;
const logoutBtn = document.getElementById('logoutBtn');
const btnSaveKioskPins = document.getElementById('btnSaveKioskPins');
const kioskPinHint = document.getElementById('kioskPinHint');
const kioskPinGrid = document.getElementById('kioskPinGrid');
const ownerSecuritySection = document.getElementById('ownerSecuritySection');
const ownerCurrentPassword = document.getElementById('ownerCurrentPassword');
const ownerNewPassword = document.getElementById('ownerNewPassword');
const ownerConfirmPassword = document.getElementById('ownerConfirmPassword');
const showOwnerPasswords = document.getElementById('showOwnerPasswords');
const btnChangeOwnerPassword = document.getElementById('btnChangeOwnerPassword');
const ownerPasswordHint = document.getElementById('ownerPasswordHint');
const managerResetPassword = document.getElementById('managerResetPassword');
const managerResetConfirmPassword = document.getElementById('managerResetConfirmPassword');
const showManagerResetPassword = document.getElementById('showManagerResetPassword');
const btnResetManagerPassword = document.getElementById('btnResetManagerPassword');
const managerResetHint = document.getElementById('managerResetHint');
const tankReportBackdrop = document.getElementById('tankReportBackdrop');
const tankReportTitle = document.getElementById('tankReportTitle');
const tankReportBody = document.getElementById('tankReportBody');
const btnCloseTankReport = document.getElementById('btnCloseTankReport');
const btnPrintTankReport = document.getElementById('btnPrintTankReport');
const btnExportTankReportCsv = document.getElementById('btnExportTankReportCsv');
const btnExportTankReportXlsx = document.getElementById('btnExportTankReportXlsx');
const tankTableHead = document.getElementById('tankTableHead');
const tankTrashConfirmBackdrop = document.getElementById('tankTrashConfirmBackdrop');
const tankTrashConfirmTitle = document.getElementById('tankTrashConfirmTitle');
const tankTrashConfirmMessage = document.getElementById('tankTrashConfirmMessage');
const tankTrashHistoryWarning = document.getElementById('tankTrashHistoryWarning');
const tankTrashConfirmHint = document.getElementById('tankTrashConfirmHint');
const btnConfirmTankTrash = document.getElementById('btnConfirmTankTrash');
const btnCancelTankTrash = document.getElementById('btnCancelTankTrash');
const tankTrashRestoreBackdrop = document.getElementById('tankTrashRestoreBackdrop');
const tankTrashRestoreMessage = document.getElementById('tankTrashRestoreMessage');
const btnConfirmTankTrashRestore = document.getElementById('btnConfirmTankTrashRestore');
const btnCancelTankTrashRestore = document.getElementById('btnCancelTankTrashRestore');
const tankPermanentDeleteBackdrop = document.getElementById('tankPermanentDeleteBackdrop');
const tankPermanentDeleteMessage = document.getElementById('tankPermanentDeleteMessage');
const tankPermanentDeleteConfirmInput = document.getElementById('tankPermanentDeleteConfirmInput');
const tankPermanentDeleteHint = document.getElementById('tankPermanentDeleteHint');
const btnConfirmTankPermanentDelete = document.getElementById('btnConfirmTankPermanentDelete');
const btnCancelTankPermanentDelete = document.getElementById('btnCancelTankPermanentDelete');
let currentAuthUser = null;
let tanksFetchSeq = 0;
let tanksPollInFlight = false;
let tanksPollTimer = null;
const TANK_LIST_POLL_MS = 4000;
let tankActionInFlight = false;
let pendingTrashTank = null;
let pendingTrashRestoreTank = null;
let pendingPermanentDeleteTank = null;
let dailySummaryRows = [];
let dailySortKey = 'tank_number';
let dailySortDir = 1;
let currentTankReportId = null;

function setAlert(el, message, type) {
  if (!el) return;
  el.textContent = message || '';
  el.classList.remove('is-success', 'is-error');
  if (!message) return;
  if (type === 'success') el.classList.add('is-success');
  if (type === 'error') el.classList.add('is-error');
}

async function apiJson(url, opts) {
  const MS = window.ManagerSession;
  if (MS) {
    const r = await MS.request(url, opts);
    let data = r.data || {};
    if (r.kind !== 'ok' && r.kind !== 'client') data = { ...data, ok: false, message: MS.describe(r, data.message) };
    return { res: r.res || { ok: false, status: 0 }, data, kind: r.kind };
  }
  const res = await fetch(url, opts);
  const text = await res.text();
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (_e) {
      data = { ok: false, error: 'non_json_response', message: text.trim().slice(0, 240), raw: text };
    }
  }
  return { res, data };
}

function managerSessionExpired() {
  return Boolean(window.ManagerSession && window.ManagerSession.isExpired());
}

function isTransientKind(kind) {
  return Boolean(window.ManagerSession && window.ManagerSession.isTransient(kind));
}

function apiErrorMessage(data, fallback) {
  if (data && data.message) return String(data.message);
  if (data && data.error === 'non_json_response') {
    return 'Server returned an unexpected response. Restart or redeploy the application server, then try again.';
  }
  return fallback;
}

function tankTableColSpan(filter) {
  return filter === 'trash' ? 8 : 11;
}

function renderTankTableMessage(filter, message) {
  if (!tankBody) return;
  tankBody.innerHTML = `<tr><td colspan="${tankTableColSpan(filter)}" class="muted">${escapeHtml(message)}</td></tr>`;
}

function tankIsActive(t) {
  const st = String((t && t.status) || 'active').toLowerCase();
  return (
    st === 'active' ||
    st === 'paused' ||
    st === 'waiting' ||
    st === '' ||
    st === 'ready_for_assembly' ||
    st === 'assembly_in_progress' ||
    st === 'ready_for_qa' ||
    st === 'qa_in_progress' ||
    st === 'qa_failed' ||
    st === 'testing_failed' ||
    st === 'ready_for_testing' ||
    st === 'testing_in_progress' ||
    st === 'ready_for_dome_install' ||
    st === 'ready_for_final_completion' ||
    st === 'dome_installed' ||
    st === 'rework_required'
  );
}

function fmtTankDateTime(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('en-US', {
    month: '2-digit',
    day: '2-digit',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(d);
}

function tankCreatedIso(t) {
  return t.created_at || t.updated_at || null;
}

function computeTankDurationMsClient(t) {
  const st = String((t && t.status) || '').toLowerCase();
  if (st === 'waiting') return 0;
  const startIso = t.first_scanned_at || t.started_at;
  if (!startIso) return 0;
  const start = new Date(startIso).getTime();
  if (Number.isNaN(start)) return 0;
  // Production Total Running Time freezes at Assembly FINISH.
  if (t.assembly_completed_at && st !== 'removed_from_assembly') {
    const asmEnd = new Date(t.assembly_completed_at).getTime();
    if (!Number.isNaN(asmEnd)) return Math.max(0, asmEnd - start);
  }
  if (st === 'removed_from_assembly' && t.assembly_removed_at) {
    const removed = new Date(t.assembly_removed_at).getTime();
    if (!Number.isNaN(removed)) return Math.max(0, removed - start);
  }
  let end = Date.now();
  if (!tankIsActive(t) && t.completed_at) {
    end = new Date(t.completed_at).getTime();
    if (Number.isNaN(end)) end = Date.now();
  }
  return Math.max(0, end - start);
}

function formatTankDurationClient(t) {
  if (t.duration_display) return t.duration_display;
  const totalMins = Math.floor(computeTankDurationMsClient(t) / 60000);
  if (totalMins < 60) return `${totalMins}m`;
  if (totalMins < 24 * 60) {
    const h = Math.floor(totalMins / 60);
    const m = totalMins % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  const totalHours = Math.floor(totalMins / 60);
  const d = Math.floor(totalHours / 24);
  const h = totalHours % 24;
  return h > 0 ? `${d}d ${h}h` : `${d}d`;
}

function renderTankCreatedCell(t) {
  const text = fmtTankDateTime(tankCreatedIso(t)) || fmtTankDateTime(new Date().toISOString());
  return `<span class="tank-lifecycle-muted">${escapeHtml(text)}</span>`;
}

function renderTankCompletedCell(t) {
  const st = String((t && t.status) || '').toLowerCase();
  if (st === 'waiting') {
    return '<span class="tank-lifecycle-in-progress">Waiting</span>';
  }
  if (st === 'removed_from_assembly') {
    return '<span class="tank-lifecycle-muted">Removed from Assembly</span>';
  }
  if (tankIsActive(t)) {
    return '<span class="tank-lifecycle-in-progress">In Progress</span>';
  }
  const text = fmtTankDateTime(t.completed_at || t.updated_at) || fmtTankDateTime(new Date().toISOString());
  return `<span class="tank-lifecycle-muted">${escapeHtml(text)}</span>`;
}

function renderTankDurationBadge(t) {
  const st = String((t && t.status) || '').toLowerCase();
  const isActive = tankIsActive(t);
  const label = st === 'waiting' || !(t.first_scanned_at || t.started_at) ? '0m' : formatTankDurationClient(t);
  const cls =
    st === 'waiting'
      ? 'tank-duration-badge tank-duration-badge--waiting'
      : isActive
        ? 'tank-duration-badge tank-duration-badge--active'
        : 'tank-duration-badge tank-duration-badge--archived';
  const icon = st === 'waiting' ? '⚪' : isActive ? '🟢' : '🔵';
  return `<span class="${cls}">${icon} ${escapeHtml(label)}</span>`;
}

function fmtIso(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return d.toLocaleString();
}

function fmtMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '$0.00';
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(n);
}

/** Tank Report durations: always "Xh Ym" (never show decimal hours). */
function fmtHours(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return '0h 0m';
  const totalMin = Math.round(n * 60);
  return `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;
}

function fmtMsXhYm(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '0h 0m';
  const totalMin = Math.round(n / 60000);
  return `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;
}

/** Prefer ms, then hours, then an existing display string. */
function fmtReportDuration(opts = {}) {
  if (opts.ms != null && Number.isFinite(Number(opts.ms))) return fmtMsXhYm(opts.ms);
  if (opts.hours != null && Number.isFinite(Number(opts.hours))) return fmtHours(opts.hours);
  if (opts.display != null && String(opts.display).trim() !== '' && String(opts.display) !== '—') {
    return String(opts.display);
  }
  return '—';
}

function displayAreaName(area) {
  const map = {
    'Area A': 'Winding Machine 01',
    Fabrication: 'Winding Machine 01',
    'Winding Machine 1': 'Winding Machine 01',
    'Winding Machine 2': 'Winding Machine 02',
    'Winding Machine 3': 'Winding Machine 03',
    'Area B': 'Assembly',
    'Area C': 'QA/QC',
  };
  const s = String(area || '').trim();
  return map[s] || s || '-';
}

function areaRowMatchesFilter(rowArea, filter) {
  if (!filter || filter === 'ALL') return true;
  const normalized = displayAreaName(rowArea);
  return normalized === filter || String(rowArea || '').trim() === filter;
}

function titleCaseFlag(flag) {
  const map = {
    missing_out: 'Missing OUT',
    duplicate_scan: 'Duplicate scan',
    daily_overtime: 'Over 8h today',
    weekly_overtime: 'Over 40h week',
    overtime_warning: 'Overtime warning',
    overtime_session: 'Overtime session',
    auto_ended_at_8h: 'Auto ended at 8h',
    active_shift: 'On shift',
    stop: 'On STOP',
  };
  if (map[flag]) return map[flag];
  return String(flag || '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function minutesToText(mins) {
  const m = Number(mins || 0);
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${h}h ${mm}m`;
}

function elapsedFromIso(iso) {
  if (!iso) return '0h 0m';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '0h 0m';
  const mins = Math.max(0, Math.floor((Date.now() - t) / 60000));
  return minutesToText(mins);
}

function statusBadgeFor(value, labelOverride) {
  if (typeof FactoryStatus !== 'undefined') {
    return FactoryStatus.statusBadgeHtml(value, labelOverride ? { label: labelOverride } : undefined);
  }
  const st = String(value || '').toUpperCase();
  const cls = st === 'IN' ? 'badge-in' : st === 'STOP' ? 'badge-stop' : 'badge-out';
  const label = labelOverride || st;
  return `<span class="badge ${cls}">${label}</span>`;
}

/**
 * Lifecycle key to DISPLAY. Dome Install belongs to Fabrication, so the legacy
 * "ready_for_dome_install" / "dome_installed" statuses are replaced by a key derived on the server
 * from the actual FAB / Assembly / Testing / QA records (display_status). Raw t.status is unchanged
 * and still drives workflow rules (e.g. Complete Tank).
 */
function tankLifecycleKey(t) {
  const shown = t && t.display_status ? String(t.display_status) : '';
  return (shown || String((t && t.status) || 'active')).toLowerCase();
}

function tankStatusLabel(t) {
  const st = tankLifecycleKey(t);
  if (t && t.testing_status_label && (st === 'testing_in_progress' || st === 'testing_failed')) {
    return t.testing_status_label;
  }
  if (st === 'archived') return 'Completed';
  if (st === 'rework_required') return 'Rework Required';
  if (st === 'ready_for_assembly') {
    if (tankRequiresTestFlag(t) && t.testing_completed_at) return 'Testing Passed / Ready for Assembly';
    if (tankRequiresTestFlag(t)) return 'FAB Complete / Ready for Assembly + Testing';
    return 'FAB Complete / Ready for Assembly';
  }
  if (st === 'assembly_in_progress') {
    if (tankRequiresTestFlag(t) && !t.testing_completed_at) return 'Assembly Working (Testing pending)';
    return 'Assembly Working';
  }
  if (st === 'removed_from_assembly') return 'Removed from Assembly';
  if (st === 'ready_for_qa') return 'Ready for QA';
  if (st === 'qa_in_progress') return 'QA In Progress';
  if (st === 'qa_failed') return 'QA Failed / Hold';
  if (st === 'testing_failed') return 'Testing Failed — Hold';
  if (st === 'ready_for_testing') return 'Assembly Complete / Ready for Testing';
  if (st === 'testing_in_progress') {
    if (t && t.is_testing_retest) return 'Testing — Retest';
    return 'Testing';
  }
  if (st === 'ready_to_complete') return 'Ready to Complete';
  if (t && t.production_status === 'Ready to Complete') return 'Ready to Complete';
  if (st === 'waiting') return 'Waiting';
  if (st === 'paused') return 'In Progress — Paused';
  return 'In Progress';
}

/** Dedicated "Dome" column: Pending + Add Dome, Installing, or green ✓ Installed. */
function renderTankDomeCell(t) {
  const DI = window.DomeI18n;
  const dash = '<span class="tank-dome-none">—</span>';
  if (!t) return dash;
  const d = t.dome_summary || {};
  const tr = (key, vars, fallback) => (DI ? DI.tr(key, vars) : fallback);
  const fmt = (x) =>
    x.piece_number != null
      ? tr('mgr.dome.piece', { piece: x.piece_number, dome: x.dome_number }, `P${x.piece_number}:${x.dome_number}`)
      : x.dome_number;
  const installed = Array.isArray(d.installed) ? d.installed : [];
  const installing = Array.isArray(d.in_progress) ? d.in_progress : [];
  const pending = tankPendingDomePieces(t);
  const addBtn = tankAddDomeButton(t);
  const rows = [];

  if (installing.length) {
    rows.push(
      `<span class="tank-dome-state is-installing" title="${escapeHtml(installing.map(fmt).join(', '))}"><span class="tank-dome-txt">${escapeHtml(
        tr('mgr.dome.installing', { list: installing.map(fmt).join(', ') }, `Installing — ${installing.map(fmt).join(', ')}`)
      )}</span></span>`
    );
  }
  if (installed.length) {
    const nums = installed.map(fmt).join(', ');
    if (!pending.length && !installing.length) {
      rows.push(
        `<span class="tank-dome-state is-installed" title="${escapeHtml(nums)}"><span class="tank-dome-check" aria-hidden="true">✓</span>Installed</span>` +
          `<span class="tank-dome-nums">${escapeHtml(nums)}</span>`
      );
    } else {
      rows.push(
        `<span class="tank-dome-state is-installed is-partial" title="${escapeHtml(nums)}"><span class="tank-dome-check" aria-hidden="true">✓</span><span class="tank-dome-txt">${escapeHtml(nums)}</span></span>`
      );
    }
  }
  if (d.override) {
    rows.push(`<span class="tank-dome-state is-override">${escapeHtml(tr('mgr.dome.override', null, 'Completed with override'))}</span>`);
  }
  // Dome Install is part of FAB: a missing dome is shown (and can be added) on any tank, including
  // completed ones, and never depends on the lifecycle status.
  const showPending = pending.length > 0;
  if (showPending && addBtn) {
    rows.push(`<span class="tank-dome-pending-row"><span class="tank-dome-state is-pending">Pending</span>${addBtn}</span>`);
  } else if (!rows.length) {
    return dash;
  }
  return `<div class="tank-dome-cell">${rows.join('')}</div>`;
}

/** Pieces (1..piece_count) without an installed / installing dome. */
function tankPendingDomePieces(t) {
  const total = Math.min(8, Math.max(1, Number(t && t.piece_count) || 1));
  const d = t && t.dome_summary;
  const taken = new Set();
  [...((d && d.installed) || []), ...((d && d.in_progress) || [])].forEach((x) => {
    if (x && x.piece_number != null) taken.add(Number(x.piece_number));
  });
  const out = [];
  for (let n = 1; n <= total; n += 1) if (!taken.has(n)) out.push(n);
  return out;
}

/** Small "+ Add Dome" next to Dome: Pending. Hidden only when every piece has a dome (or the tank is trashed). Works on completed tanks too. */
function tankAddDomeButton(t) {
  if (!t || t.deleted_at) return '';
  if (!tankPendingDomePieces(t).length) return '';
  return `<button type="button" class="btn btn-sm tank-add-dome-btn" data-act="add-dome" data-id="${Number(
    t.id
  )}" data-tank="${escapeHtml(t.tank_number || '')}" title="Manually record a dome installation">+ Add Dome</button>`;
}

function tankBulkheadLine(t) {
  if (!t) return '';
  const b = t.bulkhead_summary;
  if (!b || !Array.isArray(b.installed) || !b.installed.length) return '';
  const nums = b.installed.map((x) => x.bulkhead_number).filter(Boolean).join(', ');
  if (!nums) return '';
  const count = b.installed.length;
  const label = count === 1 ? `Bulkhead: ${nums}` : `Bulkheads: ${count} — ${nums}`;
  return `<div class="tank-bulkhead-line" style="font-size:12px;font-weight:700;color:#0f766e;margin-top:3px">${escapeHtml(label)}</div>`;
}

function tankStatusBadge(t) {
  return tankStatusBadgeBase(t) + tankBulkheadLine(t);
}

const TANK_DEPT_NAMES = { fab: 'FAB', assembly: 'Assembly', testing: 'Testing', qa: 'QA/QC' };

function getTankDeptFilter() {
  const raw = tankDeptFilter ? String(tankDeptFilter.value || '').toLowerCase() : 'all';
  return TANK_DEPT_NAMES[raw] ? raw : 'all';
}

/** A tank belongs to every department it currently has an entry for (Assembly + Testing can overlap). */
function tankInDepartment(t, code) {
  const list = t && Array.isArray(t.departments) ? t.departments : [];
  return list.some((d) => d && d.code === code);
}

function tankDeptEmptyMessage(code) {
  return `No tanks currently in ${TANK_DEPT_NAMES[code] || 'this department'}`;
}

/**
 * Department column. One line per department (Assembly and Testing can both show).
 * FAB is always ONE aggregated status plus a compact "done/total completed" progress bar —
 * per-piece detail lives in View Report, so row height never depends on piece count.
 */
function renderTankDepartmentCell(t) {
  const depts = t && Array.isArray(t.departments) ? t.departments : [];
  if (!depts.length) return '';
  const lines = [];
  depts.forEach((d) => {
    const name = escapeHtml(d.label || TANK_DEPT_NAMES[d.code] || d.code);
    const badge = `<span class="tank-dept-badge is-${escapeHtml(d.status)}">${escapeHtml(d.status_label)}</span>`;
    let title = `${d.label || name} — ${d.status_label}`;
    let extra = '';
    if (d.code === 'fab' && Number(d.piece_count) > 0) {
      const total = Number(d.piece_count) || 1;
      const done = Math.min(total, Math.max(0, Number(d.completed_count) || 0));
      const pct = Math.round((done / total) * 100);
      title += ` · ${done} of ${total} pieces completed`;
      extra =
        `<span class="tank-dept-progress"><span class="tank-dept-bar is-${escapeHtml(d.status)}" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${done}" aria-label="FAB pieces completed">` +
        `<span class="tank-dept-bar-fill" style="width:${pct}%"></span></span>` +
        `<span class="tank-dept-count">${done}/${total} completed</span></span>`;
    }
    lines.push(
      `<div class="tank-dept-item" data-dept="${escapeHtml(d.code)}" title="${escapeHtml(title)}">` +
        `<div class="tank-dept-line"><span class="tank-dept-name">${name}</span>${badge}</div>${extra}</div>`
    );
  });
  return `<div class="tank-dept-cell">${lines.join('')}</div>`;
}

/**
 * "Production Status" column (replaces the former Department + Status columns). UI only — the
 * backend status fields are unchanged and keep driving workflow rules.
 *   Completed / archived   -> one "Completed" badge
 *   Ready to Complete      -> one "Ready to Complete" badge (server-derived can_complete)
 *   otherwise              -> one line per department (Assembly and Testing stay independent),
 *                             FAB with its compact n/m progress bar
 *   no department entry    -> the plain lifecycle label as a neutral badge (never blank)
 */
function renderTankProductionStatusCell(t) {
  const st = String((t && t.status) || '').toLowerCase();
  const badge = (cls, text, title) =>
    `<div class="tank-dept-cell"><div class="tank-dept-line"><span class="tank-dept-badge tank-ps-badge ${cls}" title="${escapeHtml(
      title || text
    )}">${escapeHtml(text)}</span></div></div>`;
  let html;
  if (st === 'archived' || st === 'completed') {
    html = badge('is-ps-completed', 'Completed', 'Completed / archived');
  } else if (t && (t.can_complete === true || tankLifecycleKey(t) === 'ready_to_complete')) {
    html = badge('is-ps-ready', 'Ready to Complete', 'FAB, Assembly, Testing and QA/QC are complete');
  } else {
    html = renderTankDepartmentCell(t);
    if (!html) {
      // Legacy rows can finish Assembly/Testing with no department entry: show the QA/QC step
      // the records point to, instead of a duplicate lifecycle label.
      const qaKey = { ready_for_qa: ['waiting', 'Waiting'], qa_in_progress: ['working', 'Working'], qa_failed: ['failed', 'Failed'] }[
        tankLifecycleKey(t)
      ];
      html = qaKey
        ? renderTankDepartmentCell({ departments: [{ code: 'qa', label: 'QA/QC', status: qaKey[0], status_label: qaKey[1] }] })
        : badge('is-waiting', tankStatusLabel(t));
    }
  }
  return html + tankBulkheadLine(t);
}

function bulkheadInstallStatusLabel(status) {
  const st = String(status || '').toLowerCase();
  if (st === 'installed') return 'Installed';
  if (st === 'assigned') return 'Assigned';
  return status || '—';
}

function renderTankReportBulkheadItem(data) {
  const bs = data && data.bulkhead_state;
  const installs = bs && Array.isArray(bs.installs) ? bs.installs : [];
  const tankId = data && data.tank ? data.tank.id : null;
  if (!installs.length) return '';
  const rows = installs
    .map((i) => {
      const bits = [
        escapeHtml(i.bulkhead_number || '—'),
        escapeHtml(bulkheadInstallStatusLabel(i.status)),
      ];
      if (i.installed_at) bits.push(escapeHtml(fmtIso(i.installed_at)));
      if (i.notes) bits.push(escapeHtml(i.notes));
      const undoBtn =
        tankId != null && i.bulkhead_id != null
          ? `<button type="button" class="btn-secondary btn-sm" data-undo-bulkhead-tank="${Number(
              tankId
            )}" data-undo-bulkhead-id="${Number(i.bulkhead_id)}" style="margin-left:8px">Remove Bulkhead (Manager)</button>`
          : '';
      return `<div class="tank-report-bulkhead-row" style="margin-top:6px">${bits.join(' — ')}${undoBtn}</div>`;
    })
    .join('');
  return `<div class="tank-report-bulkhead" style="margin-top:10px;padding:10px;border:1px solid #99f6e4;border-radius:10px;background:#f0fdfa">
    <strong style="color:#0f766e">Bulkheads: ${installs.length}</strong>
    ${rows}
  </div>`;
}

function renderTankReportDomeItem(data) {
  const ds = data && data.dome_state;
  if (!ds || !ds.ready) return '';
  const DI = window.DomeI18n;
  const lines = [];
  for (const i of ds.installs || []) {
    const desc = DI ? DI.describe(i) : [i.dome_type, i.diameter_label].filter(Boolean).join(' ');
    const state = i.status === 'installed' ? '' : ` — ${DI ? DI.tr('dome.inv.reserved') : 'Installing'}`;
    lines.push(`${i.dome_number} (${desc}) · Piece ${i.piece_number}${state}`);
  }
  for (const o of ds.overrides || []) {
    lines.push(`${DI ? DI.tr('mgr.dome.override') : 'Completed with override'}: ${o.reason || ''} (${o.performed_by || ''})`);
  }
  const body = lines.length
    ? lines.map((l) => `<div>${escapeHtml(l)}</div>`).join('')
    : escapeHtml(DI ? DI.tr('mgr.dome.none') : 'No dome installed');
  return `<div class="tank-lifecycle-item tank-lifecycle-item--wide">
          <div class="tank-lifecycle-label">${escapeHtml(DI ? DI.tr('mgr.dome.domes') : 'Domes')}</div>
          <div class="tank-lifecycle-value">${body}</div>
        </div>`;
}

function renderTankReportDomeShopUnits(domeShop) {
  const ds = domeShop || {};
  const domes = Array.isArray(ds.domes) ? ds.domes : [];
  const bulkheads = Array.isArray(ds.bulkheads) ? ds.bulkheads : [];
  if (!domes.length && !bulkheads.length) {
    return `<p class="muted" style="margin-top:12px">No Dome or Bulkhead manufacturing linked to this tank.</p>`;
  }

  const empRows = (emps) =>
    (emps || [])
      .map(
        (e) => `<tr>
          <td>${escapeHtml(e.employee_name || e.name || '—')}</td>
          <td>${escapeHtml(e.employee_code || e.code || '—')}</td>
          <td>${escapeHtml(e.labor_display || fmtReportDuration({ ms: e.labor_ms }))}</td>
        </tr>`
      )
      .join('');

  const domeBlocks = domes
    .map((d) => {
      const fabs = (d.fabricators || [])
        .map((f) => escapeHtml(f.name || f.employee_name || '—'))
        .join(', ');
      const statusBadge =
        d.installation_status === 'removed'
          ? 'badge-warn'
          : d.installation_status === 'installed'
            ? 'badge-in'
            : 'badge-muted';
      return `<details class="piece-history-item" style="margin-top:10px">
        <summary class="piece-history-summary">
          <span class="piece-history-chevron" aria-hidden="true"></span>
          <span class="piece-history-title">Dome ${escapeHtml(d.dome_number || '—')} · ${escapeHtml(
            d.installation_status_label || d.installation_status || '—'
          )} · ${escapeHtml(d.production_display || '0h 0m')}</span>
        </summary>
        <div class="piece-history-body">
          <div class="tank-lifecycle-grid">
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Dome Number</div><div class="tank-lifecycle-value">${escapeHtml(d.dome_number || '—')}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Dome Type</div><div class="tank-lifecycle-value">${escapeHtml(d.dome_type || '—')}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Diameter</div><div class="tank-lifecycle-value">${escapeHtml(d.diameter_label || (d.diameter_ft != null ? `${d.diameter_ft}'` : '—'))}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Production Status</div><div class="tank-lifecycle-value">${escapeHtml(d.production_status || '—')}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Production Running Time</div><div class="tank-lifecycle-value">${escapeHtml(d.production_display || '0h 0m')}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Total Labor Hours</div><div class="tank-lifecycle-value">${escapeHtml(d.labor_display || '0h 0m')}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Fabricators</div><div class="tank-lifecycle-value">${fabs || '—'}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Production Start</div><div class="tank-lifecycle-value">${d.started_at ? escapeHtml(fmtIso(d.started_at)) : '—'}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Production Completed</div><div class="tank-lifecycle-value">${d.completed_at ? escapeHtml(fmtIso(d.completed_at)) : '—'}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Installation Status</div><div class="tank-lifecycle-value"><span class="badge ${statusBadge}">${escapeHtml(d.installation_status_label || '—')}</span>${d.piece_number != null ? ` · Piece ${Number(d.piece_number)}` : ''}</div></div>
          </div>
          <h5 class="tank-report-subsection-title" style="margin-top:12px">Employee Labor Hours</h5>
          <div class="table-wrap">
            <table class="tank-report-table">
              <thead><tr><th>Employee</th><th>Code</th><th>Labor</th></tr></thead>
              <tbody>${empRows(d.labor_by_employee) || '<tr><td colspan="3" class="muted">No Dome labor recorded.</td></tr>'}</tbody>
            </table>
          </div>
        </div>
      </details>`;
    })
    .join('');

  const bulkheadBlocks = bulkheads
    .map((b) => {
      const workers = (b.workers || [])
        .map((w) => escapeHtml(w.name || w.employee_name || '—'))
        .join(', ');
      const statusBadge =
        b.installation_status === 'removed'
          ? 'badge-warn'
          : b.installation_status === 'installed' || b.installation_status === 'assigned'
            ? 'badge-in'
            : 'badge-muted';
      return `<details class="piece-history-item" style="margin-top:10px">
        <summary class="piece-history-summary">
          <span class="piece-history-chevron" aria-hidden="true"></span>
          <span class="piece-history-title">Bulkhead ${escapeHtml(b.bulkhead_number || '—')} · ${escapeHtml(
            b.installation_status_label || b.installation_status || '—'
          )} · ${escapeHtml(b.production_display || '0h 0m')}</span>
        </summary>
        <div class="piece-history-body">
          <div class="tank-lifecycle-grid">
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Bulkhead Number</div><div class="tank-lifecycle-value">${escapeHtml(b.bulkhead_number || '—')}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Bulkhead Type</div><div class="tank-lifecycle-value">${escapeHtml(b.bulkhead_type || '—')}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Diameter</div><div class="tank-lifecycle-value">${escapeHtml(b.diameter_label || (b.diameter_ft != null ? `${b.diameter_ft}'` : '—'))}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Production Status</div><div class="tank-lifecycle-value">${escapeHtml(b.production_status || '—')}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Production Running Time</div><div class="tank-lifecycle-value">${escapeHtml(b.production_display || '0h 0m')}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Total Labor Hours</div><div class="tank-lifecycle-value">${escapeHtml(b.labor_display || '0h 0m')}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Assigned Employees</div><div class="tank-lifecycle-value">${workers || '—'}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Production Start</div><div class="tank-lifecycle-value">${b.started_at ? escapeHtml(fmtIso(b.started_at)) : '—'}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Production Completed</div><div class="tank-lifecycle-value">${b.completed_at ? escapeHtml(fmtIso(b.completed_at)) : '—'}</div></div>
            <div class="tank-lifecycle-item"><div class="tank-lifecycle-label">Installation Status</div><div class="tank-lifecycle-value"><span class="badge ${statusBadge}">${escapeHtml(b.installation_status_label || '—')}</span></div></div>
          </div>
          <h5 class="tank-report-subsection-title" style="margin-top:12px">Employee Labor Hours</h5>
          <div class="table-wrap">
            <table class="tank-report-table">
              <thead><tr><th>Employee</th><th>Code</th><th>Labor</th></tr></thead>
              <tbody>${empRows(b.labor_by_employee) || '<tr><td colspan="3" class="muted">No Bulkhead labor recorded.</td></tr>'}</tbody>
            </table>
          </div>
        </div>
      </details>`;
    })
    .join('');

  return `
    <h5 class="tank-report-subsection-title" style="margin-top:14px">Domes (${domes.length})</h5>
    ${domeBlocks || '<p class="muted">No linked Domes.</p>'}
    <h5 class="tank-report-subsection-title" style="margin-top:14px">Bulkheads (${bulkheads.length})</h5>
    ${bulkheadBlocks || '<p class="muted">No linked Bulkheads.</p>'}
  `;
}

function tankStatusBadgeBase(t) {
  const st = tankLifecycleKey(t);
  if (st === 'archived') return '<span class="badge badge-muted">Completed</span>';
  if (st === 'rework_required') return '<span class="badge badge-warn">Rework Required</span>';
  if (st === 'ready_for_assembly') {
    if (tankRequiresTestFlag(t) && t.testing_completed_at) {
      return '<span class="badge badge-warn">Testing Passed — Ready for Assembly</span>';
    }
    if (tankRequiresTestFlag(t)) return '<span class="badge badge-warn">Ready for Assembly + Testing</span>';
    return '<span class="badge badge-warn">Ready for Assembly</span>';
  }
  if (st === 'assembly_in_progress') return '<span class="badge badge-in">Assembly Working</span>';
  if (st === 'removed_from_assembly') {
    return '<span class="badge badge-removed">Removed from Assembly</span>';
  }
  if (st === 'ready_for_qa') return '<span class="badge badge-warn">Ready for QA</span>';
  if (st === 'qa_in_progress') return '<span class="badge badge-in">QA In Progress</span>';
  if (st === 'qa_failed') return '<span class="badge badge-warn">QA Failed / Hold</span>';
  if (st === 'testing_failed') return '<span class="badge badge-warn">Testing Failed — Hold</span>';
  if (st === 'ready_for_testing') return '<span class="badge badge-warn">Ready for Testing</span>';
  if (st === 'testing_in_progress') {
    const label = t && t.is_testing_retest ? 'Testing — Retest' : 'Testing';
    return `<span class="badge badge-in">${escapeHtml(label)}</span>`;
  }
  if (st === 'ready_to_complete') return '<span class="badge badge-warn">Ready to Complete</span>';
  if (t && t.production_status === 'Ready to Complete') {
    return '<span class="badge badge-warn">Ready to Complete</span>';
  }
  if (st === 'waiting') return '<span class="badge badge-warn">Waiting</span>';
  if (st === 'paused') return '<span class="badge badge-warn">Paused</span>';
  return '<span class="badge badge-in">Active</span>';
}

function getTankStatusFilter() {
  const raw = tankStatusFilter ? String(tankStatusFilter.value || '').toLowerCase() : 'active';
  if (raw === 'archived' || raw === 'all' || raw === 'waiting' || raw === 'trash') return raw;
  return 'active';
}

function updateTrashFilterLabel(count) {
  if (!tankStatusFilter) return;
  const trashOpt = Array.from(tankStatusFilter.options).find((o) => o.value === 'trash');
  if (trashOpt) trashOpt.textContent = count > 0 ? `Trash (${count})` : 'Trash';
}

function updateTankTableHead(filter) {
  if (!tankTableHead) return;
  if (filter === 'trash') {
    tankTableHead.innerHTML = `<tr>
      <th>Tank #</th><th>Project Name</th><th>Model</th><th>Pieces</th><th>Previous Status</th><th>Deleted At</th><th>Deleted By</th><th>Actions</th>
    </tr>`;
    return;
  }
  tankTableHead.innerHTML = `<tr>
    <th><input type="checkbox" id="tankSelectAll" aria-label="Select all" /></th>
    <th>Tank #</th><th>Project Name</th><th>Model</th><th>Pieces</th><th class="tank-ps-th">Production Status</th><th>Dome</th><th>Created</th><th>Started</th><th>Duration</th><th>Actions</th>
  </tr>`;
  const selectAll = document.getElementById('tankSelectAll');
  if (selectAll) {
    selectAll.addEventListener('change', () => {
      const checked = selectAll.checked;
      document.querySelectorAll('.tank-select-cb').forEach((cb) => {
        cb.checked = checked;
      });
    });
  }
}

function previousStatusLabel(status) {
  const st = String(status || '').toLowerCase();
  if (st === 'archived') return 'Completed';
  if (st === 'rework_required') return 'Rework Required';
  if (st === 'ready_for_assembly') return 'Ready for Assembly';
  if (st === 'assembly_in_progress') return 'Assembly In Progress';
  if (st === 'removed_from_assembly') return 'Removed from Assembly';
  if (st === 'ready_for_testing') return 'Ready for Testing';
  if (st === 'testing_in_progress') return 'Testing In Progress';
  // Dome Install is part of FAB: never a previous lifecycle status.
  if (st === 'ready_for_dome_install' || st === 'ready_for_final_completion' || st === 'dome_installed') return 'In Progress';
  if (st === 'waiting') return 'Waiting';
  if (st === 'paused') return 'Paused';
  if (st === 'active') return 'Active';
  return status || '—';
}

function tankRequiresTestFlag(t) {
  return Boolean(t && (t.requires_test === true || t.requires_test === 1 || t.requires_test === 'true'));
}

function renderTankNumberCell(t) {
  const num = escapeHtml(t.tank_number || '');
  if (!tankRequiresTestFlag(t)) return `<strong>${num}</strong>`;
  return `<strong class="tank-number-with-rt">${num}</strong><span class="tank-rt-badge" title="Requires Testing" aria-label="Requires Testing">RT</span>`;
}

function tankEmptyMessage(filter) {
  if (filter === 'archived') return 'No completed tanks';
  if (filter === 'waiting') return 'No waiting tanks';
  if (filter === 'trash') return 'No tanks in Trash';
  if (filter === 'all') return 'No tanks found';
  return 'No active tanks';
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function closeTankActionsMenu() {
  const openBtn = document.querySelector('.tank-actions-more-btn[aria-expanded="true"]');
  if (openBtn) openBtn.setAttribute('aria-expanded', 'false');
  const menu = document.getElementById('tankActionsMenu');
  if (menu) {
    menu.classList.remove('is-open');
    menu.innerHTML = '';
    menu.hidden = true;
  }
}

function ensureTankActionsMenu() {
  let menu = document.getElementById('tankActionsMenu');
  if (menu) return menu;
  menu = document.createElement('div');
  menu.id = 'tankActionsMenu';
  menu.className = 'tank-actions-menu';
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  document.body.appendChild(menu);
  return menu;
}

function positionTankActionsMenu(anchorBtn) {
  const menu = ensureTankActionsMenu();
  const rect = anchorBtn.getBoundingClientRect();
  const menuWidth = Math.max(188, menu.offsetWidth || 188);
  const pad = 8;
  let left = rect.right - menuWidth;
  left = Math.max(pad, Math.min(left, window.innerWidth - menuWidth - pad));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(rect.bottom + 4)}px`;
  menu.style.visibility = 'hidden';
  menu.hidden = false;
  menu.classList.add('is-open');
  const mh = menu.offsetHeight || 0;
  let top = rect.bottom + 4;
  if (top + mh > window.innerHeight - pad && rect.top - mh - 4 > pad) {
    top = rect.top - mh - 4;
  }
  menu.style.top = `${Math.round(top)}px`;
  menu.style.visibility = '';
}

function buildTankMoreMenuHtml(btn) {
  const kind = btn.getAttribute('data-menu-kind') || 'normal';
  const id = btn.getAttribute('data-id') || '';
  const tank = escapeHtml(btn.getAttribute('data-tank') || '');
  const status = escapeHtml(btn.getAttribute('data-status') || '');
  if (kind === 'trash') {
    return `<button type="button" role="menuitem" class="tank-actions-menu-item is-danger" data-act="permanent-delete" data-id="${id}" data-tank="${tank}">Delete Permanently</button>`;
  }
  const showComplete = btn.getAttribute('data-can-complete') === '1';
  const statusRaw = String(btn.getAttribute('data-status') || '').toLowerCase();
  let statusAction = '';
  if (showComplete) {
    statusAction = `<button type="button" role="menuitem" class="tank-actions-menu-item is-success" data-act="archive" data-id="${id}" data-tank="${tank}">Complete Tank</button>`;
  } else if (statusRaw === 'archived') {
    statusAction = `<button type="button" role="menuitem" class="tank-actions-menu-item" data-act="restore" data-id="${id}">Restore</button>`;
  }
  let phase2Actions = '';
  if (
    statusRaw === 'ready_for_testing' ||
    statusRaw === 'testing_in_progress' ||
    statusRaw === 'testing_failed' ||
    statusRaw === 'ready_for_qa' ||
    statusRaw === 'qa_in_progress' ||
    statusRaw === 'qa_failed'
  ) {
    phase2Actions += `<button type="button" role="menuitem" class="tank-actions-menu-item" data-act="restore-to-assembly" data-id="${id}" data-tank="${tank}">Restore to Assembly</button>`;
  }
  if (statusRaw === 'assembly_in_progress') {
    phase2Actions += `<button type="button" role="menuitem" class="tank-actions-menu-item" data-act="remove-from-assembly" data-id="${id}" data-tank="${tank}">Remove from Assembly</button>`;
  }
  return `
    <button type="button" role="menuitem" class="tank-actions-menu-item" data-act="edit-phase" data-id="${id}">Edit Phase Time</button>
    <button type="button" role="menuitem" class="tank-actions-menu-item" data-act="print" data-tank="${tank}">Print</button>
    ${statusAction}
    ${phase2Actions}
    <button type="button" role="menuitem" class="tank-actions-menu-item is-danger" data-act="delete" data-id="${id}" data-tank="${tank}" data-status="${status}">Delete</button>
  `;
}

function openTankActionsMenu(anchorBtn) {
  const wasOpen = anchorBtn.getAttribute('aria-expanded') === 'true';
  closeTankActionsMenu();
  if (wasOpen) return;
  const menu = ensureTankActionsMenu();
  menu.innerHTML = buildTankMoreMenuHtml(anchorBtn);
  anchorBtn.setAttribute('aria-expanded', 'true');
  positionTankActionsMenu(anchorBtn);
}

function renderNormalTankActionsCell(t) {
  const st = String((t && t.status) || '').toLowerCase();
  // Complete Tank is offered when the actual FAB / Assembly / required Testing / QA records are
  // complete (server-derived `can_complete`) — never because of a dome or a legacy dome status.
  // Dome-independent fallback only if the server could not derive it.
  const canComplete =
    t && typeof t.can_complete === 'boolean'
      ? t.can_complete
        ? '1'
        : '0'
      : st === 'ready_for_dome_install' || st === 'ready_for_final_completion' || st === 'dome_installed'
        ? '1'
        : '0';
  return `<td class="tank-actions-cell">
    <div class="tank-actions">
      <button type="button" class="btn btn-sm btn-primary" data-act="report" data-id="${t.id}">View Report</button>
      <button type="button" class="btn btn-sm" data-act="edit" data-id="${t.id}">Edit</button>
      <button type="button" class="btn btn-sm tank-actions-more-btn" aria-label="More actions" aria-haspopup="menu" aria-expanded="false" data-tank-more="1" data-menu-kind="normal" data-id="${t.id}" data-tank="${escapeHtml(t.tank_number)}" data-status="${escapeHtml(t.status || '')}" data-can-complete="${canComplete}">⋮</button>
    </div>
  </td>`;
}

function renderTrashTankActionsCell(t) {
  return `<td class="tank-actions-cell">
    <div class="tank-actions">
      <button type="button" class="btn btn-sm btn-primary" data-act="report" data-id="${t.id}">View Report</button>
      <button type="button" class="btn btn-sm btn-success" data-act="trash-restore" data-id="${t.id}" data-tank="${escapeHtml(t.tank_number)}">Restore</button>
      <button type="button" class="btn btn-sm tank-actions-more-btn" aria-label="More actions" aria-haspopup="menu" aria-expanded="false" data-tank-more="1" data-menu-kind="trash" data-id="${t.id}" data-tank="${escapeHtml(t.tank_number)}">⋮</button>
    </div>
  </td>`;
}

function handleTankActionButton(btn) {
  if (!btn) return;
  const act = btn.getAttribute('data-act');
  if (!act) return;
  closeTankActionsMenu();
  if (act === 'print') {
    const tank = btn.getAttribute('data-tank');
    if (tank) window.open(`/manager/tank-print?tank=${encodeURIComponent(tank)}`, '_blank', 'noopener,noreferrer');
    return;
  }
  const id = Number(btn.getAttribute('data-id'));
  if (!Number.isFinite(id)) return;
  if (act === 'edit') void editTank(id);
  if (act === 'report') void openTankReport(id);
  if (act === 'edit-phase') {
    if (window.PhaseTimeEditor) {
      window.PhaseTimeEditor.open(id, {
        onSaved: () => {
          if (currentTankReportId === id) void openTankReport(id);
        },
      });
    }
  }
  if (act === 'add-dome') void openAddDomeDialog(id, btn.getAttribute('data-tank'));
  if (act === 'archive') void setTankStatus(id, 'archived', btn.getAttribute('data-tank'));
  if (act === 'restore') void setTankStatus(id, 'active');
  if (act === 'restore-to-assembly') {
    const reason = window.prompt('Restore to Assembly reason (required):', '');
    if (reason == null) return;
    if (!String(reason).trim()) {
      if (tankHint) tankHint.textContent = 'A restore reason is required.';
      return;
    }
    void (async () => {
      const { res, data } = await apiJson(`/api/manager/tanks/${id}/restore-to-assembly`, {
        method: 'POST',
        body: JSON.stringify({ reason: String(reason).trim() }),
      });
      if (!res.ok || !data.ok) {
        if (tankHint) tankHint.textContent = (data && data.message) || 'Could not restore to Assembly.';
        return;
      }
      if (tankHint) tankHint.textContent = data.message || 'Tank restored to Assembly.';
      await loadTanks();
    })();
  }
  if (act === 'remove-from-assembly') {
    const reason = window.prompt('Remove from Assembly reason (required):', '');
    if (reason == null) return;
    if (!String(reason).trim()) {
      if (tankHint) tankHint.textContent = 'A remove reason is required.';
      return;
    }
    void (async () => {
      const { res, data } = await apiJson(`/api/manager/tanks/${id}/remove-from-assembly`, {
        method: 'POST',
        body: JSON.stringify({ reason: String(reason).trim() }),
      });
      if (!res.ok || !data.ok) {
        if (tankHint) tankHint.textContent = (data && data.message) || 'Could not remove from Assembly.';
        return;
      }
      if (tankHint) tankHint.textContent = data.message || 'Tank removed from Assembly.';
      await loadTanks();
    })();
  }
  if (act === 'delete') {
    openTankTrashConfirm({
      id,
      tank_number: btn.getAttribute('data-tank') || '',
      status: btn.getAttribute('data-status') || '',
    });
  }
  if (act === 'trash-restore') {
    openTankTrashRestore({ id, tank_number: btn.getAttribute('data-tank') || '' });
  }
  if (act === 'permanent-delete') {
    openTankPermanentDelete({ id, tank_number: btn.getAttribute('data-tank') || '' });
  }
}

function clearTankSearch() {
  if (tankSearch) tankSearch.value = '';
  void loadTanks();
}

function managerModalOpen() {
  const backs = [
    tankEditBackdrop,
    tankReportBackdrop,
    tankTrashConfirmBackdrop,
    tankTrashRestoreBackdrop,
    tankPermanentDeleteBackdrop,
    addDomeBackdrop,
  ];
  return backs.some((el) => el && (el.classList.contains('show') || el.getAttribute('aria-hidden') === 'false'));
}

function captureTankTableUiState() {
  const wrap = tankBody && tankBody.closest('.table-scroll');
  const checked = [];
  if (tankBody) {
    tankBody.querySelectorAll('.tank-select-cb:checked').forEach((cb) => {
      checked.push(String(cb.value));
    });
  }
  return {
    scrollTop: wrap ? wrap.scrollTop : 0,
    checkedIds: checked,
    selectAll: tankSelectAll ? Boolean(tankSelectAll.checked) : false,
  };
}

function restoreTankTableUiState(state) {
  if (!state || !tankBody) return;
  const checked = new Set(state.checkedIds || []);
  tankBody.querySelectorAll('.tank-select-cb').forEach((cb) => {
    cb.checked = checked.has(String(cb.value));
  });
  if (tankSelectAll) {
    const boxes = tankBody.querySelectorAll('.tank-select-cb');
    const allChecked = boxes.length > 0 && Array.from(boxes).every((cb) => cb.checked);
    tankSelectAll.checked = state.selectAll && allChecked ? true : allChecked;
  }
  const wrap = tankBody.closest('.table-scroll');
  if (wrap && Number.isFinite(state.scrollTop)) {
    wrap.scrollTop = state.scrollTop;
  }
}

async function loadTanks(opts = {}) {
  const silent = opts.silent === true;
  if (!silent) closeTankActionsMenu();
  const seq = ++tanksFetchSeq;
  const q = String(tankSearch && tankSearch.value ? tankSearch.value : '').trim();
  const statusFilter = getTankStatusFilter();
  updateTankTableHead(statusFilter);
  const uiState = silent ? captureTankTableUiState() : null;
  if (!silent) renderTankTableMessage(statusFilter, 'Loading…');
  const query = new URLSearchParams({ status: statusFilter });
  if (q) query.set('search', q);
  const { res, data } = await apiJson(`/api/tanks?${query.toString()}`);
  // Ignore stale responses from a previous filter/search request.
  if (seq !== tanksFetchSeq) return;
  if (getTankStatusFilter() !== statusFilter) return;
  if (!res.ok) {
    const msg = apiErrorMessage(data, 'Could not load tanks.');
    if (!silent) {
      renderTankTableMessage(statusFilter, msg);
      if (tankHint) tankHint.textContent = msg;
    }
    return;
  }
  if (tankHint && String(tankHint.textContent || '').startsWith('Could not load tanks')) {
    tankHint.textContent = '';
  }
  updateTrashFilterLabel(Number(data.trash_count) || 0);
  const allRows = Array.isArray(data.tanks) ? data.tanks : [];
  const deptFilter = statusFilter === 'trash' ? 'all' : getTankDeptFilter();
  const rows = deptFilter === 'all' ? allRows : allRows.filter((t) => tankInDepartment(t, deptFilter));
  if (!rows.length) {
    renderTankTableMessage(
      statusFilter,
      deptFilter !== 'all' && allRows.length ? tankDeptEmptyMessage(deptFilter) : tankEmptyMessage(statusFilter)
    );
    return;
  }
  if (statusFilter === 'trash') {
    tankBody.innerHTML = rows
      .map((t) => {
        const pcs = `${Number(t.current_piece_number) || 1}/${Number(t.piece_count) || 1}`;
        const deletedAt = t.deleted_at
          ? `<span class="tank-lifecycle-muted">${escapeHtml(fmtTankDateTime(t.deleted_at))}</span>`
          : '—';
        return `<tr>
      <td><strong>${escapeHtml(t.tank_number)}</strong>${tankRequiresTestFlag(t) ? ' <span class="tank-rt-badge" title="Requires Testing">RT</span>' : ''}</td>
      <td>${escapeHtml(t.customer || '—')}</td>
      <td>${escapeHtml(t.model || '—')}</td>
      <td>${escapeHtml(pcs)}</td>
      <td>${escapeHtml(previousStatusLabel(t.previous_status || t.status))}</td>
      <td>${deletedAt}</td>
      <td>${escapeHtml(t.deleted_by || '—')}</td>
      ${renderTrashTankActionsCell(t)}
    </tr>`;
      })
      .join('');
    if (silent) restoreTankTableUiState(uiState);
    return;
  }
  tankBody.innerHTML = rows
    .map((t) => {
      const started = t.first_scanned_at || t.started_at
        ? `<span class="tank-lifecycle-muted">${escapeHtml(fmtTankDateTime(t.first_scanned_at || t.started_at))}</span>`
        : '<span class="tank-lifecycle-muted">—</span>';
      const pcs = `${Number(t.current_piece_number) || 1}/${Number(t.piece_count) || 1}`;
      return `<tr data-tank-id="${Number(t.id)}" data-tank-status="${escapeHtml(String(t.status || '').toLowerCase())}">
      <td><input type="checkbox" class="tank-select-cb" value="${t.id}" /></td>
      <td>${renderTankNumberCell(t)}</td>
      <td>${escapeHtml(t.customer || '—')}</td>
      <td>${escapeHtml(t.model || '—')}</td>
      <td>${escapeHtml(pcs)}</td>
      <td class="tank-ps-col">${renderTankProductionStatusCell(t)}</td>
      <td class="tank-dome-col">${renderTankDomeCell(t)}</td>
      <td>${renderTankCreatedCell(t)}</td>
      <td>${started}</td>
      <td>${renderTankDurationBadge(t)}</td>
      ${renderNormalTankActionsCell(t)}
    </tr>`;
    })
    .join('');
  if (silent) restoreTankTableUiState(uiState);
}

async function pollManagerTankList() {
  if (tanksPollInFlight) return;
  if (managerSessionExpired()) return;
  if (typeof document !== 'undefined' && document.hidden) return;
  if (managerModalOpen()) return;
  if (tankActionInFlight) return;
  tanksPollInFlight = true;
  try {
    await loadTanks({ silent: true });
  } finally {
    tanksPollInFlight = false;
  }
}

function startManagerTankListPolling() {
  if (tanksPollTimer != null) return;
  tanksPollTimer = window.setInterval(() => void pollManagerTankList(), TANK_LIST_POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void pollManagerTankList();
  });
}

async function createTank() {
  const number = String(tankNumber.value || '').trim().toUpperCase();
  const description = String(tankDescription.value || '').trim();
  if (!number) {
    tankHint.textContent = 'Tank number required.';
    return;
  }
  const payload = {
    tank_number: number,
    description,
    customer: tankCustomer ? tankCustomer.value.trim() : '',
    model: tankModel ? tankModel.value.trim() : '',
    priority: tankPriority ? tankPriority.value : '',
    due_date: tankDueDate && tankDueDate.value ? tankDueDate.value : null,
    notes: tankNotes ? tankNotes.value.trim() : '',
    piece_count: tankPieceCount ? Number(tankPieceCount.value) || 1 : 1,
    requires_test: tankRequiresTest ? Boolean(tankRequiresTest.checked) : false,
  };
  const { res, data } = await apiJson('/api/tanks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    if (data && data.error === 'tank_in_trash') {
      tankHint.textContent = data.message || 'Tank number exists in Trash.';
    } else {
      tankHint.textContent = (data && data.message) || 'Could not create tank.';
    }
    return;
  }
  tankNumber.value = '';
  if (tankDescription) tankDescription.value = '';
  if (tankCustomer) tankCustomer.value = '';
  if (tankModel) tankModel.value = '';
  if (tankNotes) tankNotes.value = '';
  if (tankDueDate) tankDueDate.value = '';
  if (tankPieceCount) tankPieceCount.value = '1';
  if (tankRequiresTest) tankRequiresTest.checked = false;
  tankHint.textContent = `Tank ${number} created (Waiting — timer starts on first scan).`;
  await loadTanks();
}

function closeTankEdit() {
  if (!tankEditBackdrop) return;
  tankEditBackdrop.classList.remove('show');
  tankEditBackdrop.setAttribute('aria-hidden', 'true');
  closeRemoveDomeDialog();
}

function closeRemoveDomeDialog() {
  pendingRemoveDome = null;
  if (removeDomeReason) removeDomeReason.value = '';
  if (removeDomeHint) removeDomeHint.textContent = '';
  if (removeDomeBackdrop) {
    removeDomeBackdrop.classList.remove('show');
    removeDomeBackdrop.setAttribute('aria-hidden', 'true');
  }
}

function renderEditTankDomes(domeState, tank) {
  const installs = ((domeState && domeState.installs) || []).filter(
    (i) => String(i.status || '').toLowerCase() === 'installed'
  );
  editTankDomeState = {
    tankId: tank ? Number(tank.id) : null,
    tankNumber: tank ? tank.tank_number || '' : '',
    installs,
  };
  if (!editTankDomeSection || !editTankDomeList) return;
  if (!installs.length) {
    editTankDomeSection.hidden = true;
    editTankDomeList.innerHTML = '';
    return;
  }
  editTankDomeSection.hidden = false;
  editTankDomeList.innerHTML = installs
    .map((i) => {
      const id = Number(i.installation_id);
      const meta = [
        i.piece_number != null ? `Piece ${i.piece_number}` : null,
        i.dome_type || null,
        i.diameter_label || (i.diameter_ft != null ? `${i.diameter_ft}'` : null),
        i.weight_lbs != null ? `${i.weight_lbs} lb` : null,
      ]
        .filter(Boolean)
        .join(' · ');
      return `<div class="edit-tank-dome-row" data-installation-id="${id}">
        <div>
          <strong>Dome ${escapeHtml(i.dome_number || '—')}</strong>
          <div class="muted" style="font-size:12px;margin-top:2px">${escapeHtml(meta || 'Installed')}</div>
        </div>
        <button type="button" class="btn btn-sm btn-danger" data-act="remove-dome"
          data-installation-id="${id}"
          data-dome-number="${escapeHtml(i.dome_number || '')}"
          data-piece-number="${Number(i.piece_number) || 1}">Remove Dome</button>
      </div>`;
    })
    .join('');
  editTankDomeList.querySelectorAll('[data-act="remove-dome"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openRemoveDomeDialog({
        installationId: Number(btn.getAttribute('data-installation-id')),
        domeNumber: btn.getAttribute('data-dome-number') || '',
        pieceNumber: Number(btn.getAttribute('data-piece-number')) || 1,
      });
    });
  });
}

function openRemoveDomeDialog({ installationId, domeNumber, pieceNumber }) {
  if (!removeDomeBackdrop) return;
  pendingRemoveDome = {
    tankId: editTankDomeState.tankId,
    tankNumber: editTankDomeState.tankNumber,
    installationId,
    domeNumber,
    pieceNumber,
  };
  if (removeDomeSummary) {
    removeDomeSummary.textContent = `Tank ${pendingRemoveDome.tankNumber} · Dome ${domeNumber}${
      pieceNumber ? ` · Piece ${pieceNumber}` : ''
    }`;
  }
  if (removeDomeReason) removeDomeReason.value = '';
  if (removeDomeHint) removeDomeHint.textContent = '';
  removeDomeBackdrop.classList.add('show');
  removeDomeBackdrop.setAttribute('aria-hidden', 'false');
  setTimeout(() => {
    if (removeDomeReason) removeDomeReason.focus();
  }, 50);
}

async function confirmRemoveDome() {
  if (!pendingRemoveDome || !pendingRemoveDome.tankId || !pendingRemoveDome.installationId) return;
  const reason = removeDomeReason ? String(removeDomeReason.value || '').trim() : '';
  if (reason.length < 3) {
    if (removeDomeHint) removeDomeHint.textContent = 'Enter a reason (at least 3 characters).';
    return;
  }
  if (btnConfirmRemoveDome) btnConfirmRemoveDome.disabled = true;
  try {
    const { res, data } = await apiJson(`/api/manager/tanks/${pendingRemoveDome.tankId}/undo-dome`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        installation_id: pendingRemoveDome.installationId,
        reason,
      }),
    });
    if (!res.ok) {
      if (removeDomeHint) {
        removeDomeHint.textContent = (data && data.message) || 'Could not remove installed dome.';
      }
      return;
    }
    closeRemoveDomeDialog();
    if (editTankHint) {
      editTankHint.textContent = (data && data.message) || 'Dome removed.';
    }
    tankHint.textContent = (data && data.message) || 'Installed dome removed.';
    await loadTanks();
    // Refresh Edit Tank dome list without closing the modal.
    if (editTankDomeState.tankId) {
      const one = await apiJson(`/api/tanks/${editTankDomeState.tankId}/report`);
      const tank = one.res.ok && one.data && one.data.tank ? one.data.tank : null;
      const domeState = one.res.ok && one.data ? one.data.dome_state || null : null;
      if (tank) {
        if (editTankStatus && String(tank.status || '').toLowerCase() === 'ready_for_dome_install') {
          editTankStatus.querySelectorAll('option[data-current-only]').forEach((o) => o.remove());
          editTankStatus.value = tank.status;
        }
        renderEditTankDomes(domeState, tank);
      }
    }
  } finally {
    if (btnConfirmRemoveDome) btnConfirmRemoveDome.disabled = false;
  }
}

/* ---------- Manual Dome Install (manager) ---------- */

function closeAddDomeDialog() {
  addDomeState = { tankId: null, tankNumber: '', busy: false };
  if (addDomeNote) addDomeNote.value = '';
  if (addDomeHint) addDomeHint.textContent = '';
  if (addDomePiece) addDomePiece.innerHTML = '';
  if (addDomeSelect) addDomeSelect.innerHTML = '';
  if (btnConfirmAddDome) btnConfirmAddDome.disabled = true;
  if (addDomeBackdrop) {
    addDomeBackdrop.classList.remove('show');
    addDomeBackdrop.setAttribute('aria-hidden', 'true');
  }
}

function updateAddDomeConfirm() {
  const ok = Boolean(
    !addDomeState.busy && addDomePiece && addDomePiece.value && addDomeSelect && addDomeSelect.value
  );
  if (btnConfirmAddDome) btnConfirmAddDome.disabled = !ok;
}

async function openAddDomeDialog(tankId, tankNumber) {
  if (!addDomeBackdrop || !Number.isFinite(Number(tankId))) return;
  addDomeState = { tankId: Number(tankId), tankNumber: tankNumber || '', busy: false };
  if (addDomeHint) addDomeHint.textContent = 'Loading…';
  if (addDomeSummary) addDomeSummary.textContent = `Tank ${tankNumber || ''}`;
  if (addDomeNote) addDomeNote.value = '';
  if (btnConfirmAddDome) btnConfirmAddDome.disabled = true;
  addDomeBackdrop.classList.add('show');
  addDomeBackdrop.setAttribute('aria-hidden', 'false');
  const { res, data } = await apiJson(`/api/manager/tanks/${Number(tankId)}/dome-install-options`);
  if (addDomeState.tankId !== Number(tankId)) return;
  if (!res.ok || !data.ok) {
    if (addDomeHint) addDomeHint.textContent = (data && data.message) || 'Could not load dome options.';
    return;
  }
  const DI = window.DomeI18n;
  const pieces = Array.isArray(data.pieces) ? data.pieces : [];
  const open = pieces.filter((p) => !p.installed);
  if (addDomeSummary) addDomeSummary.textContent = `Tank ${data.tank_number}`;
  if (addDomePiece) {
    addDomePiece.innerHTML =
      open.length === 1
        ? ''
        : '<option value="">Select piece…</option>';
    addDomePiece.innerHTML += pieces
      .map((p) => {
        const label = p.installed
          ? `Piece ${p.piece_number} — Dome ${p.dome_number || ''} ${p.install_status === 'in_progress' ? 'installing' : 'installed'}`
          : `Piece ${p.piece_number}`;
        return `<option value="${p.piece_number}"${p.installed ? ' disabled' : ''}${
          open.length === 1 && !p.installed ? ' selected' : ''
        }>${escapeHtml(label)}</option>`;
      })
      .join('');
  }
  const domes = Array.isArray(data.domes) ? data.domes : [];
  if (addDomeSelect) {
    addDomeSelect.innerHTML = domes.length
      ? '<option value="">Select dome…</option>' +
        domes
          .map((d) => {
            const desc = DI ? DI.describe(d) : [d.dome_type, d.diameter_label].filter(Boolean).join(' ');
            return `<option value="${Number(d.id)}">${escapeHtml(`${d.dome_number}${desc ? ` — ${desc}` : ''}`)}</option>`;
          })
          .join('')
      : '<option value="">No available domes in inventory</option>';
    addDomeSelect.disabled = !domes.length;
  }
  if (addDomeHint) {
    addDomeHint.textContent = !data.can_add
      ? 'No piece on this tank can accept a dome.'
      : !domes.length
        ? 'No completed dome is available in inventory.'
        : '';
  }
  updateAddDomeConfirm();
}

async function confirmAddDome() {
  if (addDomeState.busy || !addDomeState.tankId) return;
  const pieceNumber = Number(addDomePiece && addDomePiece.value);
  const domeId = Number(addDomeSelect && addDomeSelect.value);
  if (!pieceNumber || !domeId) {
    if (addDomeHint) addDomeHint.textContent = 'Select a piece and a dome.';
    return;
  }
  addDomeState.busy = true;
  updateAddDomeConfirm();
  tankActionInFlight = true;
  try {
    const { res, data } = await apiJson(`/api/manager/tanks/${addDomeState.tankId}/install-dome`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        piece_number: pieceNumber,
        dome_id: domeId,
        note: addDomeNote ? addDomeNote.value.trim() : '',
      }),
    });
    if (!res.ok || !data.ok) {
      addDomeState.busy = false;
      if (addDomeHint) addDomeHint.textContent = (data && data.message) || 'Could not install dome.';
      // Re-read options so stale pieces/domes disappear after a conflict.
      const tid = addDomeState.tankId;
      const tn = addDomeState.tankNumber;
      if (res.status === 409) {
        const msg = (data && data.message) || '';
        await openAddDomeDialog(tid, tn);
        if (addDomeHint) addDomeHint.textContent = msg;
      }
      return;
    }
    const msg = (data && data.message) || 'Dome installed.';
    closeAddDomeDialog();
    if (tankHint) tankHint.textContent = msg;
    await loadTanks();
  } finally {
    tankActionInFlight = false;
    addDomeState.busy = false;
    updateAddDomeConfirm();
  }
}

async function editTank(id) {
  const one = await apiJson(`/api/tanks/${id}/report`);
  let tank = one.res.ok && one.data && one.data.tank ? one.data.tank : null;
  const hasActivity = Boolean(one.res.ok && one.data && one.data.has_production_activity);
  const minPieces = Math.max(1, Number(one.data && one.data.max_piece_with_activity) || 1);
  const domeState = one.res.ok && one.data ? one.data.dome_state || null : null;
  if (!tank) {
    const { res, data } = await apiJson(`/api/tanks?status=all`);
    if (res.ok) tank = (data.tanks || []).find((t) => Number(t.id) === Number(id));
  }
  if (!tank) {
    tankHint.textContent = 'Tank not found.';
    return;
  }
  if (editTankId) editTankId.value = String(tank.id);
  if (editTankNumber) editTankNumber.value = tank.tank_number || '';
  if (editTankStatus) {
    editTankStatus.querySelectorAll('option[data-current-only]').forEach((o) => o.remove());
    if (String(tank.status || '').toLowerCase() === 'dome_installed') {
      const opt = document.createElement('option');
      opt.value = 'dome_installed';
      // Value stays the raw status (so Save never changes it); the label shows the real lifecycle status.
      opt.textContent = tankStatusLabel(tank);
      opt.setAttribute('data-current-only', '1');
      editTankStatus.appendChild(opt);
    }
    editTankStatus.value = tank.status || 'waiting';
  }
  if (editTankCustomer) editTankCustomer.value = tank.customer || '';
  if (editTankModel) editTankModel.value = tank.model || '';
  if (editTankPriority) editTankPriority.value = tank.priority || '';
  if (editTankDueDate) editTankDueDate.value = tank.due_date ? String(tank.due_date).slice(0, 10) : '';
  if (editTankPieceCount) {
    editTankPieceCount.value = String(tank.piece_count || 1);
    Array.from(editTankPieceCount.options).forEach((opt) => {
      const n = Number(opt.value);
      opt.disabled = hasActivity && n < minPieces;
    });
  }
  const pieceHint = document.getElementById('editTankPieceCountHint');
  if (pieceHint) {
    pieceHint.textContent = hasActivity
      ? `Production has started. You can increase pieces, but cannot reduce below ${minPieces}.`
      : 'You can change the piece count until production begins.';
  }
  if (editTankRequiresTest) editTankRequiresTest.checked = tankRequiresTestFlag(tank);
  if (editTankDescription) editTankDescription.value = tank.description || '';
  if (editTankNotes) editTankNotes.value = tank.notes || '';
  if (editTankHint) editTankHint.textContent = '';
  renderEditTankDomes(domeState, tank);
  if (tankEditBackdrop) {
    tankEditBackdrop.classList.add('show');
    tankEditBackdrop.setAttribute('aria-hidden', 'false');
  }
}

async function saveTankEdit() {
  const id = Number(editTankId && editTankId.value);
  if (!Number.isInteger(id) || id <= 0) return;
  const payload = {
    tank_number: editTankNumber ? editTankNumber.value : '',
    status: editTankStatus ? editTankStatus.value : undefined,
    customer: editTankCustomer ? editTankCustomer.value : '',
    model: editTankModel ? editTankModel.value : '',
    priority: editTankPriority ? editTankPriority.value : '',
    due_date: editTankDueDate && editTankDueDate.value ? editTankDueDate.value : null,
    piece_count: editTankPieceCount ? Number(editTankPieceCount.value) || 1 : 1,
    description: editTankDescription ? editTankDescription.value : '',
    notes: editTankNotes ? editTankNotes.value : '',
    requires_test: editTankRequiresTest ? Boolean(editTankRequiresTest.checked) : false,
  };
  const { res, data } = await apiJson(`/api/tanks/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    if (editTankHint) editTankHint.textContent = (data && data.message) || 'Update failed.';
    return;
  }
  closeTankEdit();
  tankHint.textContent = 'Tank updated.';
  await loadTanks();
}

function selectedTankIds() {
  return Array.from(document.querySelectorAll('.tank-select-cb:checked')).map((el) => Number(el.value)).filter(Boolean);
}

function printSelectedTanks() {
  const ids = selectedTankIds();
  if (!ids.length) {
    tankHint.textContent = 'Select one or more tanks to print.';
    return;
  }
  window.open(`/api/manager/tanks/print-selected?ids=${ids.join(',')}`, '_blank', 'noopener,noreferrer');
}

function printAllTanks() {
  window.open('/api/manager/tanks/print-selected?all=1', '_blank', 'noopener,noreferrer');
}

function domeCompletionMessage(data, tankNumber) {
  const DI = window.DomeI18n;
  if (DI && data && data.error === 'dome_install_in_progress') {
    return DI.msg(data, { tank: tankNumber });
  }
  return (data && data.message) || 'Tank update failed.';
}

async function setTankStatus(id, nextStatus, tankNumber) {
  if (tankActionInFlight) return;
  const makeActive = nextStatus === 'active';
  const prompt = makeActive
    ? 'Restore this tank to active?'
    : 'Complete this tank (final factory completion / ready to ship)? Tank Duration will stop.';
  if (!window.confirm(prompt)) return;
  tankActionInFlight = true;
  const url = makeActive ? `/api/tanks/${id}/restore` : `/api/tanks/${id}/archive`;
  const send = (extra) =>
    apiJson(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: makeActive ? 'active' : 'archived', ...(extra || {}) }),
    });
  // A missing dome no longer blocks completion, so there is no override prompt any more.
  const { res, data } = await send();
  tankActionInFlight = false;
  if (!res.ok) {
    tankHint.textContent = domeCompletionMessage(data, tankNumber);
    return;
  }
  const filter = getTankStatusFilter();
  tankHint.textContent = makeActive
    ? 'Tank restored to active.'
    : filter === 'active'
      ? 'Tank completed (ready to ship). Switch to Completed or All to see it.'
      : 'Tank completed — ready to ship.';
  await loadTanks();
}

function closeTankTrashConfirm() {
  pendingTrashTank = null;
  if (tankTrashConfirmHint) tankTrashConfirmHint.textContent = '';
  if (!tankTrashConfirmBackdrop) return;
  tankTrashConfirmBackdrop.classList.remove('show');
  tankTrashConfirmBackdrop.setAttribute('aria-hidden', 'true');
}

function openTankTrashConfirm(tank) {
  pendingTrashTank = tank;
  if (tankTrashConfirmHint) tankTrashConfirmHint.textContent = '';
  if (tankTrashConfirmTitle) tankTrashConfirmTitle.textContent = `Move Tank ${tank.tank_number} to Trash?`;
  if (tankTrashConfirmMessage) {
    tankTrashConfirmMessage.textContent =
      'The tank will be removed from normal Tank Management views but can still be restored from Trash.';
  }
  const hasHistory =
    String(tank.status || '').toLowerCase() === 'archived' ||
    Boolean(tank.first_scanned_at || tank.started_at);
  if (tankTrashHistoryWarning) tankTrashHistoryWarning.hidden = !hasHistory;
  if (tankTrashConfirmBackdrop) {
    tankTrashConfirmBackdrop.classList.add('show');
    tankTrashConfirmBackdrop.setAttribute('aria-hidden', 'false');
  }
}

async function confirmMoveTankToTrash() {
  if (!pendingTrashTank || tankActionInFlight) return;
  tankActionInFlight = true;
  if (btnConfirmTankTrash) btnConfirmTankTrash.disabled = true;
  if (tankTrashConfirmHint) tankTrashConfirmHint.textContent = '';
  const id = Number(pendingTrashTank.id);
  const tankNumber = pendingTrashTank.tank_number;
  const { res, data } = await apiJson(`/api/tanks/${id}/trash`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  tankActionInFlight = false;
  if (btnConfirmTankTrash) btnConfirmTankTrash.disabled = false;
  if (!res.ok) {
    const msg = apiErrorMessage(data, 'Could not move tank to Trash.');
    if (tankTrashConfirmHint) tankTrashConfirmHint.textContent = msg;
    if (tankHint) tankHint.textContent = msg;
    return;
  }
  closeTankTrashConfirm();
  if (tankHint) tankHint.textContent = `Tank ${tankNumber} moved to Trash.`;
  pendingTrashTank = null;
  await loadTanks();
}

function closeTankTrashRestore() {
  pendingTrashRestoreTank = null;
  if (!tankTrashRestoreBackdrop) return;
  tankTrashRestoreBackdrop.classList.remove('show');
  tankTrashRestoreBackdrop.setAttribute('aria-hidden', 'true');
}

function openTankTrashRestore(tank) {
  pendingTrashRestoreTank = tank;
  if (tankTrashRestoreMessage) {
    tankTrashRestoreMessage.textContent = `Restore Tank ${tank.tank_number}?`;
  }
  if (tankTrashRestoreBackdrop) {
    tankTrashRestoreBackdrop.classList.add('show');
    tankTrashRestoreBackdrop.setAttribute('aria-hidden', 'false');
  }
}

async function confirmRestoreTankFromTrash() {
  if (!pendingTrashRestoreTank || tankActionInFlight) return;
  tankActionInFlight = true;
  const id = Number(pendingTrashRestoreTank.id);
  const tankNumber = pendingTrashRestoreTank.tank_number;
  const { res, data } = await apiJson(`/api/tanks/${id}/trash-restore`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  tankActionInFlight = false;
  if (!res.ok) {
    if (tankHint) tankHint.textContent = apiErrorMessage(data, 'Could not restore tank.');
    return;
  }
  closeTankTrashRestore();
  if (tankHint) tankHint.textContent = `Tank ${tankNumber} restored.`;
  pendingTrashRestoreTank = null;
  await loadTanks();
}

function closeTankPermanentDelete() {
  pendingPermanentDeleteTank = null;
  if (tankPermanentDeleteConfirmInput) tankPermanentDeleteConfirmInput.value = '';
  if (tankPermanentDeleteHint) tankPermanentDeleteHint.textContent = '';
  if (btnConfirmTankPermanentDelete) btnConfirmTankPermanentDelete.disabled = true;
  if (!tankPermanentDeleteBackdrop) return;
  tankPermanentDeleteBackdrop.classList.remove('show');
  tankPermanentDeleteBackdrop.setAttribute('aria-hidden', 'true');
}

function openTankPermanentDelete(tank) {
  pendingPermanentDeleteTank = tank;
  if (tankPermanentDeleteMessage) {
    tankPermanentDeleteMessage.textContent = `PERMANENTLY DELETE TANK ${tank.tank_number}?\n\nThis will permanently remove this tank and all related production history.\n\nThis action cannot be undone.`;
  }
  if (tankPermanentDeleteConfirmInput) {
    tankPermanentDeleteConfirmInput.value = '';
    tankPermanentDeleteConfirmInput.placeholder = tank.tank_number;
  }
  if (btnConfirmTankPermanentDelete) btnConfirmTankPermanentDelete.disabled = true;
  if (tankPermanentDeleteBackdrop) {
    tankPermanentDeleteBackdrop.classList.add('show');
    tankPermanentDeleteBackdrop.setAttribute('aria-hidden', 'false');
    if (tankPermanentDeleteConfirmInput) tankPermanentDeleteConfirmInput.focus();
  }
}

function syncPermanentDeleteButton() {
  if (!btnConfirmTankPermanentDelete || !pendingPermanentDeleteTank || !tankPermanentDeleteConfirmInput) return;
  const typed = String(tankPermanentDeleteConfirmInput.value || '').trim().toUpperCase();
  const expected = String(pendingPermanentDeleteTank.tank_number || '').trim().toUpperCase();
  btnConfirmTankPermanentDelete.disabled = typed !== expected;
}

async function confirmPermanentDeleteTank() {
  if (!pendingPermanentDeleteTank || tankActionInFlight) return;
  const typed = String(tankPermanentDeleteConfirmInput && tankPermanentDeleteConfirmInput.value
    ? tankPermanentDeleteConfirmInput.value
    : '').trim();
  const id = Number(pendingPermanentDeleteTank.id);
  tankActionInFlight = true;
  const { res, data } = await apiJson(`/api/tanks/${id}/permanent`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm_tank_number: typed }),
  });
  tankActionInFlight = false;
  if (!res.ok) {
    if (tankPermanentDeleteHint) {
      tankPermanentDeleteHint.textContent = (data && data.message) || 'Permanent delete failed.';
    }
    return;
  }
  const tankNumber = pendingPermanentDeleteTank.tank_number;
  closeTankPermanentDelete();
  tankHint.textContent = `Tank ${tankNumber} permanently deleted.`;
  await loadTanks();
}

function closeTankReport() {
  currentTankReportId = null;
  if (!tankReportBackdrop) return;
  tankReportBackdrop.classList.remove('show');
  tankReportBackdrop.setAttribute('aria-hidden', 'true');
  if (tankReportBody) tankReportBody.innerHTML = '';
}

function renderTankReport(data) {
  const tank = data.tank || {};
  const meta = data.report_meta || {};
  const laborHours = data.labor_hours || {};
  const teamCompletion = data.team_completion || {};
  const teamProduction = data.team_production || null;
  const at = data.assembly_testing || null;
  const overviewTotals = data.overview_totals || {};
  const totalLaborHours =
    laborHours.total_labor_hours != null
      ? laborHours.total_labor_hours
      : teamProduction && teamProduction.total_hours != null
        ? teamProduction.total_hours
        : teamCompletion.total_team_hours || 0;
  const totalRunningHours =
    laborHours.total_machine_hours != null
      ? laborHours.total_machine_hours
      : teamProduction && teamProduction.total_machine_hours != null
        ? teamProduction.total_machine_hours
        : totalLaborHours;

  const statusText = meta.production_status || tankStatusLabel(tank);
  const isActive = tankIsActive(tank);
  const pct = meta.percent_complete != null ? Math.max(0, Math.min(100, Number(meta.percent_complete) || 0)) : null;
  const pieces = data.pieces || [];
  const notes = data.production_notes || [];
  const generalNotes = notes.filter((n) => String(n.note_type || '').toLowerCase() !== 'correction');
  const corrections = notes.filter((n) => String(n.note_type || '').toLowerCase() === 'correction');
  const downtimeRows = data.downtime_intervals || [];
  const qaQcRows = data.qa_qc_history || [];
  // Fabrication workflow breakdown: legacy-only tanks keep the existing phase tables unchanged;
  // simplified-only tanks show running time grouped by piece; mixed tanks show both.
  const fabWorkflow = (teamProduction && teamProduction.fab_workflow_breakdown) || null;
  const fabMode = fabWorkflow ? fabWorkflow.mode : 'phase';
  const showPhaseBreakdown = fabMode !== 'simplified';
  const showSimplifiedBreakdown = fabMode === 'simplified' || fabMode === 'mixed';
  const phaseTimeSummary =
    fabMode === 'mixed' && teamProduction.phase_time_summary_by_workflow
      ? teamProduction.phase_time_summary_by_workflow.phase || []
      : (teamProduction && teamProduction.phase_time_summary) || data.phase_time_summary || [];
  const phasesForDisplay =
    teamProduction && teamProduction.phases_by_workflow && (fabMode === 'mixed' || fabMode === 'simplified')
      ? teamProduction.phases_by_workflow[fabMode === 'mixed' ? 'phase' : 'simplified'] || []
      : (teamProduction && teamProduction.phases) || [];

  const fabRunningDisplay = fmtReportDuration({
    ms: overviewTotals.fab_running_ms,
    display: overviewTotals.fab_running_display,
    hours:
      (teamProduction && teamProduction.total_running_hours) != null
        ? teamProduction.total_running_hours
        : totalRunningHours,
  });
  const assemblyDurationDisplay = fmtReportDuration({
    ms: overviewTotals.assembly_duration_ms,
    display: overviewTotals.assembly_duration_display || (at && at.assembly_duration_display),
  });
  const totalRunningDisplay = fmtReportDuration({
    ms: overviewTotals.total_production_running_ms,
    display: overviewTotals.total_production_running_display,
  });
  const fabLaborDisplay = fmtReportDuration({
    ms: overviewTotals.fab_labor_ms,
    display: overviewTotals.fab_labor_display,
    hours: totalLaborHours,
  });
  const assemblyLaborDisplay = fmtReportDuration({
    ms: overviewTotals.assembly_labor_ms,
    display: overviewTotals.assembly_labor_display || (at && at.total_stage_labor_display),
  });
  const totalLaborDisplay = fmtReportDuration({
    ms: overviewTotals.total_labor_ms,
    display: overviewTotals.total_labor_display,
  });
  const testingElapsedDisplay = fmtReportDuration({
    ms: overviewTotals.testing_elapsed_ms,
    display: overviewTotals.testing_elapsed_display || (at && at.testing_elapsed_display),
  });
  const domeShop = data.dome_shop || {};
  const domeShopRunningDisplay = fmtReportDuration({
    ms: overviewTotals.dome_shop_running_ms != null ? overviewTotals.dome_shop_running_ms : domeShop.production_ms,
    display: overviewTotals.dome_shop_running_display || domeShop.production_display,
  });
  const domeShopLaborDisplay = fmtReportDuration({
    ms: overviewTotals.dome_shop_labor_ms != null ? overviewTotals.dome_shop_labor_ms : domeShop.labor_ms,
    display: overviewTotals.dome_shop_labor_display || domeShop.labor_display,
  });

  const configuredPieces = Number(tank.piece_count) || pieces.length || 1;
  const completedPiecesLabel =
    meta.completed_pieces != null
      ? `${meta.completed_pieces}/${meta.piece_count != null ? meta.piece_count : configuredPieces}`
      : '—';

  const notesTable = (rows, emptyText) =>
    rows.length
      ? rows
          .map(
            (n) => `<tr>
            <td>${fmtIso(n.created_at)}</td>
            <td>${escapeHtml(n.note_type || '—')}</td>
            <td>${n.piece_number != null ? Number(n.piece_number) : '—'}</td>
            <td>${escapeHtml(n.team_name || '—')}</td>
            <td>${escapeHtml(n.body || '—')}</td>
          </tr>`
          )
          .join('')
      : `<tr><td colspan="5" class="muted">${escapeHtml(emptyText)}</td></tr>`;

  const fabLaborSource =
    (overviewTotals.fab_labor_members && overviewTotals.fab_labor_members.length
      ? overviewTotals.fab_labor_members
      : null) ||
    (teamProduction && teamProduction.member_breakdown) ||
    [];
  const fabMemberById = new Map(
    ((teamProduction && teamProduction.member_breakdown) || []).map((m) => [Number(m.employee_id), m])
  );
  const WF_SHORT = { phase: 'Phase-Based', simplified: 'Simplified' };
  const fabLaborTableRows = fabLaborSource
    .map(
      (m) => `<tr>
        <td>${escapeHtml(m.employee_name || '—')}</td>
        <td>${escapeHtml(m.team_name || '—')}</td>
        <td>${escapeHtml(
          ((fabMemberById.get(Number(m.employee_id)) || m).workflows || [])
            .map((w) => WF_SHORT[w] || w)
            .join(' + ') || '—'
        )}</td>
        <td>$${Number((fabMemberById.get(Number(m.employee_id)) || {}).estimated_cost || 0).toFixed(2)}</td>
        <td>${escapeHtml(
          m.total_display ||
            fmtReportDuration({
              ms: m.total_ms,
              hours: m.total_hours,
              display: m.total_hours_display,
            })
        )}</td>
      </tr>`
    )
    .join('');

  const fabPieceSummaryRows = (overviewTotals.fab_pieces || [])
    .map(
      (p) => `<tr>
        <td>Piece ${Number(p.piece_number) || 1}</td>
        <td>${escapeHtml(p.running_display || fmtReportDuration({ ms: p.running_ms }))}</td>
        <td>${escapeHtml(p.labor_display || fmtReportDuration({ ms: p.labor_ms, hours: p.labor_hours }))}</td>
      </tr>`
    )
    .join('');

  const phaseSummaryRows = phaseTimeSummary.length
    ? phaseTimeSummary
        .map(
          (row) => `<tr>
            <td>${escapeHtml(row.phase_name || row.phase_code || '—')}</td>
            <td>${escapeHtml(row.status_label || row.status || '—')}</td>
            <td>${escapeHtml(
              fmtReportDuration({
                ms: row.total_duration_ms,
                hours: row.total_duration_hours,
                display: row.total_duration_display,
              })
            )}</td>
            <td>${escapeHtml(row.summary_line || '—')}</td>
          </tr>`
        )
        .join('')
    : '<tr><td colspan="4" class="muted">No phase activity recorded.</td></tr>';

  const phaseBlocks =
    teamProduction && phasesForDisplay.length
      ? phasesForDisplay
          .map((phase) => {
            const sessionRows = (phase.sessions || [])
              .map((s) => {
                const endLabel =
                  s.status === 'running'
                    ? 'In progress'
                    : s.status === 'stopped' && s.ended_at
                      ? fmtIso(s.ended_at)
                      : s.finished_at
                        ? fmtIso(s.finished_at)
                        : '—';
                return `<tr>
            <td>${escapeHtml(s.phase_name || phase.phase_name || '—')}</td>
            <td>${s.piece_number != null ? `Piece ${Number(s.piece_number)}` : '—'}</td>
            <td>${escapeHtml(s.team_name || '—')}</td>
            <td>${escapeHtml(s.machine_name || '—')}</td>
            <td>${fmtIso(s.started_at)}</td>
            <td>${endLabel === 'In progress' ? 'In progress' : escapeHtml(endLabel)}</td>
            <td>${escapeHtml(
              fmtReportDuration({
                display: s.duration_display,
                hours: s.duration_hours,
              })
            )}${
                  s.is_edited
                    ? ` <span class="badge badge-warn" title="${escapeHtml(s.latest_edit_reason || '')}">Edited</span>`
                    : ''
                }</td>
            <td><span class="badge ${s.status === 'running' ? 'badge-in' : s.status === 'stopped' ? 'badge-warn' : 'badge-muted'}">${escapeHtml(s.status_label || (s.status === 'running' ? 'Running' : s.status === 'stopped' ? 'Paused' : 'Completed'))}</span></td>
            <td class="tank-report-actions">${
              s.id
                ? `<button type="button" class="btn btn-sm btn-session-details" data-session-id="${Number(s.id)}">Details</button>`
                : '—'
            }</td>
          </tr>`;
              })
              .join('');
            return `<div class="tank-phase-group">
          <h5 class="tank-report-subsection-title">${escapeHtml(phase.phase_name || phase.phase_code || 'Phase')} · ${escapeHtml(
            fmtReportDuration({
              ms: phase.phase_total_duration_ms,
              hours: phase.phase_total_hours,
              display: phase.phase_total_display,
            })
          )}</h5>
          <div class="table-wrap">
            <table class="tank-report-table">
              <thead><tr><th>Phase</th><th>Piece</th><th>Team</th><th>Machine</th><th>Start</th><th>End</th><th>Duration</th><th>Status</th><th></th></tr></thead>
              <tbody>${sessionRows || '<tr><td colspan="9" class="muted">No sessions.</td></tr>'}</tbody>
            </table>
          </div>
        </div>`;
          })
          .join('')
      : '';

  // Simplified Fabrication: production running time grouped by piece (+ employees who worked it).
  const simplifiedBlock = fabWorkflow && fabWorkflow.simplified ? fabWorkflow.simplified : null;
  const simplifiedPieceRows =
    simplifiedBlock && (simplifiedBlock.pieces || []).length
      ? simplifiedBlock.pieces
          .map(
            (p) => `<tr>
          <td>Piece ${Number(p.piece_number) || 1}</td>
          <td>${escapeHtml(p.running_display || '00:00')}</td>
          <td>${escapeHtml(p.labor_display || '00:00')}</td>
          <td>${escapeHtml(
            (p.activities || [])
              .map((a) => `${a.activity_name || a.activity_code} ${a.running_display || ''}`.trim())
              .join(' · ') || '—'
          )}</td>
          <td>${escapeHtml(
            (p.employees || []).map((e) => `${e.employee_name} (${e.total_display})`).join(', ') || '—'
          )}</td>
        </tr>`
          )
          .join('')
      : '';
  const simplifiedSectionHtml = showSimplifiedBreakdown
    ? `<h5 class="tank-report-subsection-title" style="margin-top:14px">Simplified Fabrication — Running Time by Piece${
        simplifiedBlock ? ` · ${escapeHtml(simplifiedBlock.running_display || '00:00')}` : ''
      }</h5>
       <div class="table-wrap">
         <table class="tank-report-table">
           <thead><tr><th>Piece</th><th>Production Running Time</th><th>Employee Labor</th><th>Activities</th><th>Employees</th></tr></thead>
           <tbody>${
             simplifiedPieceRows ||
             '<tr><td colspan="5" class="muted">No Simplified Fabrication production recorded.</td></tr>'
           }</tbody>
         </table>
       </div>`
    : '';
  const recon = fabWorkflow && fabWorkflow.reconciliation ? fabWorkflow.reconciliation : null;
  const reconHtml = recon
    ? `<h5 class="tank-report-subsection-title" style="margin-top:14px">Raw Session Totals vs Production Running Time</h5>
       <div class="table-wrap"><table class="tank-report-table">
         <thead><tr><th>Line</th><th>Time</th><th>Basis</th></tr></thead>
         <tbody>
           <tr><td>Phase-Based — raw session total</td><td>${escapeHtml(fabWorkflow.phase.raw_session_display || '00:00')}</td><td>Raw (may overlap)</td></tr>
           <tr><td>Simplified — raw session total</td><td>${escapeHtml(fabWorkflow.simplified.raw_session_display || '00:00')}</td><td>Raw (may overlap)</td></tr>
           <tr><td>Less: downtime inside sessions</td><td>-${escapeHtml(fmtReportDuration({ ms: recon.downtime_excluded_ms }))}</td><td>Deduction</td></tr>
           <tr><td>Less: workflow overlap on the same piece</td><td>-${escapeHtml(fmtReportDuration({ ms: recon.overlap_removed_ms }))}</td><td>Deduction</td></tr>
           <tr><td><strong>Production Running Time</strong></td><td><strong>${escapeHtml(fmtReportDuration({ ms: recon.production_running_ms }))}</strong></td><td>Deduplicated</td></tr>
           <tr><td><strong>Employee Labor (combined)</strong></td><td><strong>${escapeHtml(fabWorkflow.combined.labor_display || '00:00')}</strong></td><td>Each employee counted once</td></tr>
         </tbody></table></div>`
    : '';
  const mixedSummaryHtml =
    fabMode === 'mixed' && fabWorkflow
      ? `<div class="muted" style="margin-top:10px">Mixed-workflow tank — Phase-Based running ${escapeHtml(
          fabWorkflow.phase.running_display
        )} + Simplified running ${escapeHtml(
          fabWorkflow.simplified.running_display
        )}; combined Production Running Time ${escapeHtml(
          fabWorkflow.combined.running_display
        )} (overlap counted once). Combined Employee Labor ${escapeHtml(
          fabWorkflow.combined.labor_display
        )} (Phase-Based ${escapeHtml(fabWorkflow.phase.labor_display)}, Simplified ${escapeHtml(
          fabWorkflow.simplified.labor_display
        )}).</div>`
      : '';

  const pieceHistoryHtml = (data.piece_reports || []).length
    ? `<div class="piece-history-accordion" id="pieceHistoryAccordion">
              ${(data.piece_reports || [])
                .map((pr) => {
                  const statusLabel = String(pr.status || 'pending')
                    .replace(/_/g, ' ')
                    .replace(/\b\w/g, (c) => c.toUpperCase());
                  const hasActivity = (pr.phase_time_summary || []).some(
                    (row) =>
                      String(row.status || '') !== 'not_started' ||
                      (Number(row.total_duration_ms) || 0) > 0
                  );
                  const phaseRows = (pr.phase_time_summary || [])
                    .map(
                      (row) => `<tr>
                      <td>${escapeHtml(row.phase_name || row.phase_code || '—')}</td>
                      <td>${escapeHtml(row.status_label || row.status || '—')}</td>
                      <td>${escapeHtml(
                        fmtReportDuration({
                          ms: row.total_duration_ms,
                          hours: row.total_duration_hours,
                          display: row.total_duration_display,
                        })
                      )}</td>
                    </tr>`
                    )
                    .join('');
                  return `<details class="piece-history-item${hasActivity ? ' has-activity' : ''}" data-piece="${Number(
                    pr.piece_number
                  )}">
                    <summary class="piece-history-summary">
                      <span class="piece-history-chevron" aria-hidden="true"></span>
                      <span class="piece-history-title">Piece ${Number(pr.piece_number)} — ${escapeHtml(
                    statusLabel
                  )} — ${escapeHtml(
                    fmtReportDuration({
                      ms: pr.total_duration_ms,
                      hours: pr.total_duration_hours,
                      display: pr.total_duration_display || '0h 0m',
                    })
                  )}</span>
                    </summary>
                    <div class="piece-history-body">
                      <div class="table-wrap">
                        <table class="tank-report-table">
                          <thead><tr><th>Phase</th><th>Status</th><th>Time</th></tr></thead>
                          <tbody>${phaseRows || '<tr><td colspan="3" class="muted">No phase activity.</td></tr>'}</tbody>
                        </table>
                      </div>
                    </div>
                  </details>`;
                })
                .join('')}
            </div>`
    : `<div class="table-wrap">
        <table class="tank-report-table">
          <thead><tr><th>Piece #</th><th>Status</th><th>Started</th><th>Completed</th><th>Operator</th></tr></thead>
          <tbody>${
            pieces.length
              ? pieces
                  .map(
                    (p) => `<tr>
            <td>${Number(p.piece_number)}</td>
            <td>${escapeHtml(p.status || '—')}</td>
            <td>${p.started_at ? fmtIso(p.started_at) : '—'}</td>
            <td>${p.completed_at ? fmtIso(p.completed_at) : '—'}</td>
            <td>${escapeHtml(p.operator_name || '—')}</td>
          </tr>`
                  )
                  .join('')
              : '<tr><td colspan="5" class="muted">No piece tracking records.</td></tr>'
          }</tbody>
        </table>
      </div>`;

  const assemblyStatus = (() => {
    const st = tankLifecycleKey(tank);
    if (st === 'removed_from_assembly') return 'Removed from Assembly';
    if (st === 'assembly_in_progress') return 'Assembly Working';
    if (st === 'ready_for_assembly') {
      if (tankRequiresTestFlag(tank) && tank.testing_completed_at) return 'Testing Passed / Ready for Assembly';
      if (tankRequiresTestFlag(tank)) return 'Ready for Assembly + Testing';
      return 'Ready for Assembly';
    }
    if (st === 'ready_for_qa') return 'Ready for QA';
    if (st === 'qa_in_progress') return 'QA In Progress';
    if (st === 'qa_failed') return 'QA Failed / Hold';
    if (st === 'testing_failed') return 'Testing Failed — Hold';
    if (st === 'ready_for_testing') return 'Assembly Complete / Ready for Testing';
    if (st === 'testing_in_progress') {
      if (tank.is_testing_retest) return 'Testing — Retest';
      return 'Testing';
    }
    if (st === 'rework_required') return 'Rework Required (returned from Testing / QA)';
    if (st === 'ready_to_complete') return 'Ready to Complete';
    if (st === 'archived') return 'Complete';
    if (at && at.assembly_completed_at) return 'Assembly Complete';
    if (at && at.assembly_started_at) return 'Assembly Started';
    return tankStatusLabel(tank);
  })();

  const assemblyEmpRows = ((at && at.stage_labor && at.stage_labor.by_employee) || [])
    .flatMap((e) => {
      const stages = e.by_stage || {};
      const keys = Object.keys(stages).filter((k) => {
        const up = String(k).toUpperCase();
        return up === 'ASSEMBLY' || up === 'CORRECTION';
      });
      if (!keys.length) {
        return [
          `<tr><td>${escapeHtml(e.employee_name || '—')}</td><td>ASSEMBLY</td><td>${escapeHtml(
            e.total_display || '0h 0m'
          )}</td></tr>`,
        ];
      }
      return keys.map(
        (stage) => `<tr>
          <td>${escapeHtml(e.employee_name || '—')}</td>
          <td>${escapeHtml(stage)}</td>
          <td>${escapeHtml((stages[stage] && stages[stage].total_display) || '0h 0m')}</td>
        </tr>`
      );
    })
    .join('');

  const assemblySessionRows = ((at && at.stage_sessions) || [])
    .filter((s) => {
      const stage = String(s.stage || '').toUpperCase();
      return stage === 'ASSEMBLY' || stage === 'CORRECTION';
    })
    .map(
      (s) => `<tr>
        <td>${escapeHtml(s.stage || '—')}</td>
        <td>${escapeHtml(s.team_name || '—')}</td>
        <td>${escapeHtml(s.machine_name || '—')}</td>
        <td>${s.started_at ? fmtIso(s.started_at) : '—'}</td>
        <td>${s.ended_at ? fmtIso(s.ended_at) : s.status === 'active' ? 'In progress' : '—'}</td>
        <td>${escapeHtml(s.duration_display || '—')}</td>
        <td>${escapeHtml(s.status || '—')}</td>
      </tr>`
    )
    .join('');

  const testAttemptRows = ((at && at.test_attempts) || [])
    .map((a) => {
      const type = String(a.test_type || 'LEGACY').toUpperCase();
      const notes = Array.isArray(a.notes)
        ? a.notes
            .map((n) => `${n.author_user_name || '—'} @ ${n.created_at ? fmtIso(n.created_at) : '—'}: ${n.body || ''}`)
            .join(' | ')
        : '';
      let detail = '—';
      if (type === 'VACUUM') {
        detail = `Start ${a.vacuum_start_inhg ?? '—'} → End ${a.vacuum_end_inhg ?? '—'} (Δ ${
          a.vacuum_delta_inhg ?? '—'
        }) · ${a.elapsed_display || '—'}`;
      } else if (type === 'BRINE') {
        detail = `Expected ${a.brine_expected_amount ?? '—'} / Actual ${a.brine_actual_amount ?? '—'} (var ${
          a.brine_variance ?? '—'
        }) · ${a.elapsed_display || '—'}`;
      }
      return `<tr>
        <td>${escapeHtml(type)}</td>
        <td>${escapeHtml(a.result || a.attempt_status || '—')}</td>
        <td>${a.started_at || a.attempted_at ? fmtIso(a.started_at || a.attempted_at) : '—'}</td>
        <td>${a.completed_at ? fmtIso(a.completed_at) : '—'}</td>
        <td>${escapeHtml(a.tester_user_name || a.tester_employee_name || a.team_name || '—')}</td>
        <td>${escapeHtml(detail)}</td>
        <td>${escapeHtml(a.failure_note || '—')}</td>
        <td>${escapeHtml(notes || '—')}</td>
      </tr>`;
    })
    .join('');

  const overviewSection = `
    <section class="tank-report-section tank-report-page" data-report-page="1">
      <div class="tank-report-page-label">Section 1 · Overview</div>
      <div class="toolbar" style="margin-bottom:12px">
        <button type="button" class="btn btn-sm btn-primary" id="btnTankReportEditPhase" data-tank-id="${Number(tank.id)}">Edit Phase Time</button>
      </div>
      <h4 class="tank-report-section-title">Tank Information</h4>
      <div class="tank-lifecycle-grid">
        <div class="tank-lifecycle-item">
          <div class="tank-lifecycle-label">Tank #</div>
          <div class="tank-lifecycle-value">#${escapeHtml(tank.tank_number)}</div>
        </div>
        <div class="tank-lifecycle-item">
          <div class="tank-lifecycle-label">Status</div>
          <div class="tank-lifecycle-value"><span class="badge ${isActive ? 'badge-in' : 'badge-muted'}">${escapeHtml(statusText)}</span></div>
        </div>
        <div class="tank-lifecycle-item">
          <div class="tank-lifecycle-label">Project Name / Model</div>
          <div class="tank-lifecycle-value">${escapeHtml(tank.customer || '—')} / ${escapeHtml(tank.model || '—')}</div>
        </div>
        <div class="tank-lifecycle-item">
          <div class="tank-lifecycle-label">Started</div>
          <div class="tank-lifecycle-value">${
            tank.first_scanned_at || tank.started_at || meta.started_at
              ? escapeHtml(fmtTankDateTime(tank.first_scanned_at || tank.started_at || meta.started_at))
              : '—'
          }</div>
        </div>
        <div class="tank-lifecycle-item">
          <div class="tank-lifecycle-label">Progress</div>
          <div class="tank-lifecycle-value">${
            pct == null
              ? '—'
              : `<div class="progress-bar" style="min-width:88px;background:#e2e8f0;border-radius:6px;overflow:hidden;height:10px;display:inline-block;vertical-align:middle;margin-right:8px">
                   <div style="width:${pct}%;height:100%;background:#2563eb"></div>
                 </div><span>${pct}%</span>`
          }</div>
        </div>
        <div class="tank-lifecycle-item">
          <div class="tank-lifecycle-label">Configured Pieces</div>
          <div class="tank-lifecycle-value">${configuredPieces}</div>
        </div>
        <div class="tank-lifecycle-item">
          <div class="tank-lifecycle-label">Completed Pieces</div>
          <div class="tank-lifecycle-value">${completedPiecesLabel}</div>
        </div>
        <div class="tank-lifecycle-item">
          <div class="tank-lifecycle-label">Require Test</div>
          <div class="tank-lifecycle-value">${tankRequiresTestFlag(tank) ? 'Yes' : 'No'}</div>
        </div>
        <div class="tank-lifecycle-item">
          <div class="tank-lifecycle-label">Current Phase</div>
          <div class="tank-lifecycle-value">${escapeHtml(meta.current_phase || '—')}</div>
        </div>
        <div class="tank-lifecycle-item">
          <div class="tank-lifecycle-label">Piece</div>
          <div class="tank-lifecycle-value">${escapeHtml(meta.piece_label || `Piece ${tank.current_piece_number || 1}`)}</div>
        </div>
        <div class="tank-lifecycle-item">
          <div class="tank-lifecycle-label">Completed</div>
          <div class="tank-lifecycle-value">${renderTankCompletedCell(tank)}</div>
        </div>
        <div class="tank-lifecycle-item">
          <div class="tank-lifecycle-label">Duration</div>
          <div class="tank-lifecycle-value">${escapeHtml(
            fmtReportDuration({
              ms: computeTankDurationMsClient(tank),
              display: tank.duration_display,
            })
          )}</div>
        </div>
        <div class="tank-lifecycle-item">
          <div class="tank-lifecycle-label">Total Running Time</div>
          <div class="tank-lifecycle-value">${escapeHtml(totalRunningDisplay)}</div>
        </div>
        <div class="tank-lifecycle-item">
          <div class="tank-lifecycle-label">Total Labor Time</div>
          <div class="tank-lifecycle-value">${escapeHtml(totalLaborDisplay)}</div>
        </div>
        <div class="tank-lifecycle-item">
          <div class="tank-lifecycle-label">Testing / QA-QC Time</div>
          <div class="tank-lifecycle-value">${escapeHtml(testingElapsedDisplay)}</div>
        </div>
        <div class="tank-lifecycle-item">
          <div class="tank-lifecycle-label">Downtime Total</div>
          <div class="tank-lifecycle-value">${escapeHtml(data.downtime_total_display || meta.downtime_display || '00:00')}</div>
        </div>
        ${renderTankReportDomeItem(data)}
        ${renderTankReportBulkheadItem(data)}
        <div class="tank-lifecycle-item tank-lifecycle-item--wide">
          <div class="tank-lifecycle-label">Description</div>
          <div class="tank-lifecycle-value">${escapeHtml(tank.description || 'No description')}</div>
        </div>
      </div>
      <p class="muted" style="margin:10px 0 0;font-size:12px">
        Total Running Time = FAB Running + Assembly Duration + Dome Production + Bulkhead Production.
        Total Labor Time = FAB Labor + Assembly Labor + Dome Labor + Bulkhead Labor.
        Dome Install (FAB) is already in FAB Running and is not counted again.
        Testing / QA-QC Time is reported separately and is not included in either total.
      </p>

      <h4 class="tank-report-section-title" style="margin-top:18px">Department Breakdown</h4>
      <div class="tank-report-dept-list">
        <details class="tank-report-dept-card">
          <summary class="tank-report-dept-summary">
            <span class="tank-report-dept-title">FAB SHOP</span>
            <span class="tank-report-dept-meta">Running: ${escapeHtml(fabRunningDisplay)} | Labor: ${escapeHtml(fabLaborDisplay)}</span>
          </summary>
          <div class="tank-report-dept-body">
            <div class="tank-lifecycle-grid">
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">Winding Machine</div>
                <div class="tank-lifecycle-value">${escapeHtml(meta.machine_name || '—')}</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">FAB Team</div>
                <div class="tank-lifecycle-value">${escapeHtml(meta.team_name || teamCompletion.team_name || '—')}</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">FAB Running Time</div>
                <div class="tank-lifecycle-value">${escapeHtml(fabRunningDisplay)}</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">FAB Labor Time</div>
                <div class="tank-lifecycle-value">${escapeHtml(fabLaborDisplay)}</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">FAB Downtime</div>
                <div class="tank-lifecycle-value">${escapeHtml(data.downtime_total_display || meta.downtime_display || '00:00')}</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">Configured / Completed Pieces</div>
                <div class="tank-lifecycle-value">${configuredPieces} / ${
                  meta.completed_pieces != null ? meta.completed_pieces : '—'
                }</div>
              </div>
            </div>

            <h5 class="tank-report-subsection-title" style="margin-top:14px">FAB Labor by Employee</h5>
            <div class="table-wrap">
              <table class="tank-report-table">
                <thead><tr><th>Employee</th><th>Team(s)</th><th>Workflow(s)</th><th>Est. labor cost</th><th>Time on tank (combined)</th></tr></thead>
                <tbody>${
                  fabLaborTableRows ||
                  '<tr><td colspan="5" class="muted">No FAB membership labor recorded.</td></tr>'
                }</tbody>
              </table>
            </div>

            ${
              fabPieceSummaryRows
                ? `<h5 class="tank-report-subsection-title" style="margin-top:14px">FAB Piece Running Summary</h5>
                   <div class="table-wrap">
                     <table class="tank-report-table">
                       <thead><tr><th>Piece</th><th>Running</th><th>Labor</th></tr></thead>
                       <tbody>${fabPieceSummaryRows}</tbody>
                     </table>
                   </div>`
                : ''
            }

            ${mixedSummaryHtml}
            ${reconHtml}
            ${simplifiedSectionHtml}
            ${
              showPhaseBreakdown
                ? `<h5 class="tank-report-subsection-title" style="margin-top:14px">${
                    fabMode === 'mixed' ? 'Phase-Based Fabrication — Phase Summary' : 'Phase Summary'
                  }</h5>
            <div class="table-wrap">
              <table class="tank-report-table">
                <thead><tr><th>Phase</th><th>Status</th><th>Time</th><th>Summary</th></tr></thead>
                <tbody>${phaseSummaryRows}</tbody>
              </table>
            </div>`
                : ''
            }
            ${
              fabMode === 'simplified' && phaseBlocks
                ? '<h5 class="tank-report-subsection-title" style="margin-top:14px">Simplified Fabrication Sessions</h5>'
                : ''
            }
            ${phaseBlocks}

            <h5 class="tank-report-subsection-title" style="margin-top:14px">Piece History</h5>
            ${pieceHistoryHtml}

            <h5 class="tank-report-subsection-title" style="margin-top:14px">Notes</h5>
            <div class="table-wrap">
              <table class="tank-report-table">
                <thead><tr><th>When</th><th>Type</th><th>Piece</th><th>Team</th><th>Note</th></tr></thead>
                <tbody>${notesTable(generalNotes, 'No notes recorded.')}</tbody>
              </table>
            </div>

            <h5 class="tank-report-subsection-title" style="margin-top:14px">Corrections / Rework Notes</h5>
            <div class="table-wrap">
              <table class="tank-report-table">
                <thead><tr><th>When</th><th>Type</th><th>Piece</th><th>Team</th><th>Note</th></tr></thead>
                <tbody>${notesTable(corrections, 'No corrections recorded.')}</tbody>
              </table>
            </div>

            <h5 class="tank-report-subsection-title" style="margin-top:14px">Downtime History</h5>
            <p class="muted">Total downtime: <strong>${escapeHtml(
              data.downtime_total_display || '00:00'
            )}</strong> (excluded from productive phase hours)</p>
            <div class="table-wrap">
              <table class="tank-report-table">
                <thead><tr><th>Start</th><th>End</th><th>Duration</th><th>Reason</th><th>Note</th><th>Phase</th></tr></thead>
                <tbody>${
                  downtimeRows.length
                    ? downtimeRows
                        .map(
                          (d) => `<tr>
                  <td>${d.started_at ? fmtIso(d.started_at) : '—'}</td>
                  <td>${d.ended_at ? fmtIso(d.ended_at) : d.open ? 'Open' : '—'}</td>
                  <td>${escapeHtml(d.duration_display || '—')}</td>
                  <td>${escapeHtml(d.reason_label || d.reason_code || '—')}</td>
                  <td>${escapeHtml(d.reason_note || '—')}</td>
                  <td>${escapeHtml(d.phase_name || '—')}</td>
                </tr>`
                        )
                        .join('')
                    : '<tr><td colspan="6" class="muted">No downtime recorded.</td></tr>'
                }</tbody>
              </table>
            </div>

            <h5 class="tank-report-subsection-title" style="margin-top:14px">FAB QA/QC History</h5>
            <p class="muted">QA/QC pause duration is tracked separately and excluded from productive FAB phase time.</p>
            <div class="table-wrap">
              <table class="tank-report-table">
                <thead>
                  <tr>
                    <th>Piece</th><th>Phase</th><th>Opened At</th><th>Resolved At</th><th>Duration</th>
                    <th>Team</th><th>Machine</th><th>Issue Note</th><th>Resolution Note</th><th>Resolved By</th><th>Status</th>
                  </tr>
                </thead>
                <tbody>${
                  qaQcRows.length
                    ? qaQcRows
                        .map(
                          (q) => `<tr>
                  <td>${q.piece_number != null ? `Piece ${Number(q.piece_number)}` : '—'}</td>
                  <td>${escapeHtml(q.phase_name || q.phase_code || '—')}</td>
                  <td>${q.reported_at ? fmtIso(q.reported_at) : '—'}</td>
                  <td>${q.resolved_at ? fmtIso(q.resolved_at) : q.status === 'open' ? 'Open' : '—'}</td>
                  <td>${escapeHtml(q.duration_display || '—')}</td>
                  <td>${escapeHtml(q.team_name || '—')}</td>
                  <td>${escapeHtml(q.machine_name || '—')}</td>
                  <td>${escapeHtml(q.issue_note || q.notes || '—')}</td>
                  <td>${escapeHtml(q.resolution_note || '—')}</td>
                  <td>${escapeHtml(q.resolved_by || '—')}</td>
                  <td><span class="badge ${q.status === 'open' ? 'badge-warn' : 'badge-muted'}">${
                    q.status === 'open' ? 'Open' : 'Resolved'
                  }</span></td>
                </tr>`
                        )
                        .join('')
                    : '<tr><td colspan="11" class="muted">No QA/QC issues recorded.</td></tr>'
                }</tbody>
              </table>
            </div>
          </div>
        </details>

        <details class="tank-report-dept-card">
          <summary class="tank-report-dept-summary">
            <span class="tank-report-dept-title">ASSEMBLY</span>
            <span class="tank-report-dept-meta">Duration: ${escapeHtml(assemblyDurationDisplay)} | Labor: ${escapeHtml(assemblyLaborDisplay)}</span>
          </summary>
          <div class="tank-report-dept-body">
            ${
              at && at.assembly_started_at
                ? `<div class="toolbar" style="margin:0 0 12px;gap:8px;flex-wrap:wrap">
              <button type="button" class="btn btn-sm" id="btnCorrectAsmDuration"
                data-tank-id="${Number(tank.id)}"
                data-tank-number="${escapeHtml(tank.tank_number || '')}"
                data-started-at="${escapeHtml(at.assembly_started_at || '')}"
                data-finished-at="${escapeHtml(at.assembly_completed_at || '')}"
                data-removed-at="${escapeHtml(at.assembly_removed_at || '')}"
                data-status="${escapeHtml(String(tank.status || at.status || ''))}"
                data-duration-display="${escapeHtml(assemblyDurationDisplay)}"
                data-fab-completed-at="${escapeHtml(at.fab_completed_at || '')}">Correct Duration</button>
              <button type="button" class="btn btn-sm" id="btnViewAsmDurationHistory"
                data-tank-id="${Number(tank.id)}"
                data-tank-number="${escapeHtml(tank.tank_number || '')}">View Correction History</button>
            </div>`
                : ''
            }
            <div class="tank-lifecycle-grid">
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">Assembly Status</div>
                <div class="tank-lifecycle-value">${escapeHtml(assemblyStatus)}</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">Assembly Duration</div>
                <div class="tank-lifecycle-value">${escapeHtml(assemblyDurationDisplay)}</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">Assembly Labor Time</div>
                <div class="tank-lifecycle-value">${escapeHtml(assemblyLaborDisplay)}</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">Assembly Started</div>
                <div class="tank-lifecycle-value">${
                  at && at.assembly_started_at ? escapeHtml(fmtIso(at.assembly_started_at)) : '—'
                }</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">Assembly Finished</div>
                <div class="tank-lifecycle-value">${
                  at && at.assembly_completed_at ? escapeHtml(fmtIso(at.assembly_completed_at)) : '—'
                }</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">FAB Completed</div>
                <div class="tank-lifecycle-value">${
                  at && at.fab_completed_at ? escapeHtml(fmtIso(at.fab_completed_at)) : '—'
                }</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">QA Result</div>
                <div class="tank-lifecycle-value">${escapeHtml((at && at.qa_result) || '—')}</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">QA User</div>
                <div class="tank-lifecycle-value">${escapeHtml((at && at.qa_user_name) || '—')}</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">QA Completed</div>
                <div class="tank-lifecycle-value">${
                  at && at.qa_completed_at ? escapeHtml(fmtIso(at.qa_completed_at)) : '—'
                }</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">QA Failure Note</div>
                <div class="tank-lifecycle-value">${escapeHtml((at && at.qa_failure_note) || '—')}</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">Testing Elapsed (non-labor)</div>
                <div class="tank-lifecycle-value">${escapeHtml(testingElapsedDisplay)}</div>
              </div>
            </div>

            <h5 class="tank-report-subsection-title" style="margin-top:14px">Assembly Labor by Employee</h5>
            <div class="table-wrap">
              <table class="tank-report-table">
                <thead><tr><th>Employee</th><th>Stage</th><th>Time</th></tr></thead>
                <tbody>${
                  assemblyEmpRows ||
                  '<tr><td colspan="3" class="muted">No Assembly labor recorded.</td></tr>'
                }</tbody>
              </table>
            </div>

            <h5 class="tank-report-subsection-title" style="margin-top:14px">Assembly Labor Sessions</h5>
            <div class="table-wrap">
              <table class="tank-report-table">
                <thead><tr><th>Stage</th><th>Team</th><th>Kiosk</th><th>Start</th><th>End</th><th>Duration</th><th>Status</th></tr></thead>
                <tbody>${
                  assemblySessionRows ||
                  '<tr><td colspan="7" class="muted">No Assembly labor sessions.</td></tr>'
                }</tbody>
              </table>
            </div>

            <h5 class="tank-report-subsection-title" style="margin-top:14px">QA / Vacuum / Brine Attempts</h5>
            <div class="table-wrap">
              <table class="tank-report-table">
                <thead><tr><th>Type</th><th>Result</th><th>Start</th><th>Complete</th><th>QA/QC User</th><th>Readings</th><th>Failure Reason</th><th>Notes</th></tr></thead>
                <tbody>${
                  testAttemptRows ||
                  '<tr><td colspan="8" class="muted">No QA/test attempts recorded.</td></tr>'
                }</tbody>
              </table>
            </div>
          </div>
        </details>

        <details class="tank-report-dept-card">
          <summary class="tank-report-dept-summary">
            <span class="tank-report-dept-title">DOME SHOP</span>
            <span class="tank-report-dept-meta">Running: ${escapeHtml(domeShopRunningDisplay)} | Labor: ${escapeHtml(domeShopLaborDisplay)}</span>
          </summary>
          <div class="tank-report-dept-body">
            <div class="tank-lifecycle-grid">
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">Dome Production Running</div>
                <div class="tank-lifecycle-value">${escapeHtml(
                  fmtReportDuration({
                    ms: overviewTotals.dome_production_ms != null ? overviewTotals.dome_production_ms : domeShop.dome_production_ms,
                    display: overviewTotals.dome_production_display || domeShop.dome_production_display,
                  })
                )}</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">Dome Labor Hours</div>
                <div class="tank-lifecycle-value">${escapeHtml(
                  fmtReportDuration({
                    ms: overviewTotals.dome_labor_ms != null ? overviewTotals.dome_labor_ms : domeShop.dome_labor_ms,
                    display: overviewTotals.dome_labor_display || domeShop.dome_labor_display,
                  })
                )}</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">Bulkhead Production Running</div>
                <div class="tank-lifecycle-value">${escapeHtml(
                  fmtReportDuration({
                    ms:
                      overviewTotals.bulkhead_production_ms != null
                        ? overviewTotals.bulkhead_production_ms
                        : domeShop.bulkhead_production_ms,
                    display:
                      overviewTotals.bulkhead_production_display || domeShop.bulkhead_production_display,
                  })
                )}</div>
              </div>
              <div class="tank-lifecycle-item">
                <div class="tank-lifecycle-label">Bulkhead Labor Hours</div>
                <div class="tank-lifecycle-value">${escapeHtml(
                  fmtReportDuration({
                    ms:
                      overviewTotals.bulkhead_labor_ms != null
                        ? overviewTotals.bulkhead_labor_ms
                        : domeShop.bulkhead_labor_ms,
                    display: overviewTotals.bulkhead_labor_display || domeShop.bulkhead_labor_display,
                  })
                )}</div>
              </div>
            </div>
            <p class="muted" style="margin:10px 0 0;font-size:12px">
              Manufacturing time only (Dome Shop sessions). FAB Dome Install time stays under FAB SHOP.
              Removed / previously installed units are listed separately; their manufacturing hours are included once per unit in tank totals.
            </p>
            ${renderTankReportDomeShopUnits(domeShop)}
          </div>
        </details>
      </div>
    </section>`;

  return `
    <div id="tankReportPrintArea" class="tank-report-print-area">
      ${overviewSection}
    </div>`;
}

async function openTankReport(id) {
  if (!tankReportBackdrop || !tankReportBody) return;
  currentTankReportId = Number(id) || null;
  tankReportBody.innerHTML = '<p class="muted">Loading report…</p>';
  tankReportBackdrop.classList.add('show');
  tankReportBackdrop.setAttribute('aria-hidden', 'false');
  const { res, data } = await apiJson(`/api/tanks/${id}/report`);
  if (!res.ok) {
    tankReportBody.innerHTML = `<p class="muted">${escapeHtml((data && data.message) || 'Could not load tank report.')}</p>`;
    return;
  }
  if (tankReportTitle) {
    tankReportTitle.textContent = `Tank Report · ${data.tank && data.tank.tank_number ? data.tank.tank_number : id}`;
  }
  tankReportBody.innerHTML = renderTankReport(data);
  tankReportBody.querySelectorAll('.btn-session-details').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sessionId = btn.getAttribute('data-session-id');
      if (sessionId && window.SessionDetails) window.SessionDetails.open(sessionId);
    });
  });
  tankReportBody.querySelectorAll('[data-undo-bulkhead-tank]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const tankId = Number(btn.getAttribute('data-undo-bulkhead-tank'));
      const bulkheadId = Number(btn.getAttribute('data-undo-bulkhead-id'));
      if (!Number.isInteger(tankId) || tankId <= 0) return;
      const reason = window.prompt('Reason for removing this bulkhead from the tank (required):', '');
      if (reason == null) return;
      if (String(reason).trim().length < 3) {
        window.alert('Enter a short reason (at least 3 characters).');
        return;
      }
      try {
        const payload = { reason: String(reason).trim() };
        if (Number.isInteger(bulkheadId) && bulkheadId > 0) payload.bulkhead_id = bulkheadId;
        const res = await fetch(`/api/manager/tanks/${tankId}/undo-bulkhead`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(payload),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || !body.ok) {
          window.alert((body && body.message) || 'Could not remove bulkhead.');
          return;
        }
        if (currentTankReportId) void openTankReport(currentTankReportId);
        if (typeof loadTanks === 'function') void loadTanks();
      } catch (_err) {
        window.alert('Could not reach the server.');
      }
    });
  });
  const openEditor = (opts) => {
    if (!window.PhaseTimeEditor) return;
    window.PhaseTimeEditor.open(opts.tankId, {
      pieceNumber: opts.pieceNumber,
      phaseCode: opts.phaseCode,
      sessionId: opts.sessionId,
      onSaved: () => {
        if (currentTankReportId) void openTankReport(currentTankReportId);
      },
    });
  };
  const editPhaseBtn = tankReportBody.querySelector('#btnTankReportEditPhase');
  if (editPhaseBtn) {
    editPhaseBtn.addEventListener('click', () => {
      openEditor({ tankId: Number(editPhaseBtn.getAttribute('data-tank-id')) });
    });
  }
  const correctAsmBtn = tankReportBody.querySelector('#btnCorrectAsmDuration');
  if (correctAsmBtn) {
    correctAsmBtn.addEventListener('click', () => openAsmDurationCorrectModal(correctAsmBtn));
  }
  const historyAsmBtn = tankReportBody.querySelector('#btnViewAsmDurationHistory');
  if (historyAsmBtn) {
    historyAsmBtn.addEventListener('click', () => void openAsmDurationHistoryModal(historyAsmBtn));
  }
}

function asmParseDurationDisplay(display) {
  const raw = String(display || '').trim().toLowerCase();
  const m = raw.match(/^(\d+)\s*h\s*(\d+)\s*m/);
  if (m) return { hours: Number(m[1]), minutes: Number(m[2]) };
  return { hours: 0, minutes: 0 };
}

function asmReadDurationInputs() {
  const hoursEl = document.getElementById('asmDurationCorrectHours');
  const minutesEl = document.getElementById('asmDurationCorrectMinutes');
  const hours = Number(hoursEl && hoursEl.value);
  const minutes = Number(minutesEl && minutesEl.value);
  if (!Number.isInteger(hours) || hours < 0) return null;
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 59) return null;
  if (hours === 0 && minutes === 0) return null;
  return { hours, minutes, ms: hours * 3600000 + minutes * 60000 };
}

let pendingAsmDurationCorrect = null;

function closeAsmDurationCorrectModal() {
  pendingAsmDurationCorrect = null;
  const backdrop = document.getElementById('asmDurationCorrectBackdrop');
  if (!backdrop) return;
  backdrop.classList.remove('show');
  backdrop.setAttribute('aria-hidden', 'true');
}

function updateAsmDurationPreview() {
  const preview = document.getElementById('asmDurationCorrectPreview');
  if (!preview || !pendingAsmDurationCorrect) return;
  const parts = asmReadDurationInputs();
  if (!parts) {
    preview.textContent = 'Preview: enter hours and minutes (minutes 0–59).';
    return;
  }
  const active =
    !pendingAsmDurationCorrect.finishedAt &&
    String(pendingAsmDurationCorrect.status || '').toLowerCase() !== 'removed_from_assembly';
  preview.textContent = active
    ? `Preview: ${fmtMsXhYm(parts.ms)} after save (active — duration will continue increasing)`
    : `Preview: ${fmtMsXhYm(parts.ms)} after save (finish time preserved; duration stays fixed)`;
}

function openAsmDurationCorrectModal(btn) {
  const backdrop = document.getElementById('asmDurationCorrectBackdrop');
  if (!backdrop || !btn) return;
  pendingAsmDurationCorrect = {
    tankId: Number(btn.getAttribute('data-tank-id')),
    tankNumber: btn.getAttribute('data-tank-number') || '',
    startedAt: btn.getAttribute('data-started-at') || '',
    finishedAt: btn.getAttribute('data-finished-at') || '',
    removedAt: btn.getAttribute('data-removed-at') || '',
    status: btn.getAttribute('data-status') || '',
    durationDisplay: btn.getAttribute('data-duration-display') || '',
    fabCompletedAt: btn.getAttribute('data-fab-completed-at') || '',
  };
  const tankEl = document.getElementById('asmDurationCorrectTank');
  const startEl = document.getElementById('asmDurationCorrectCurrentStart');
  const finishEl = document.getElementById('asmDurationCorrectCurrentFinish');
  const durEl = document.getElementById('asmDurationCorrectCurrentDuration');
  const hoursEl = document.getElementById('asmDurationCorrectHours');
  const minutesEl = document.getElementById('asmDurationCorrectMinutes');
  const reasonEl = document.getElementById('asmDurationCorrectReason');
  const hintEl = document.getElementById('asmDurationCorrectHint');
  if (tankEl) tankEl.textContent = pendingAsmDurationCorrect.tankNumber || '—';
  if (startEl) startEl.textContent = fmtIso(pendingAsmDurationCorrect.startedAt);
  if (finishEl) {
    finishEl.textContent = pendingAsmDurationCorrect.finishedAt
      ? fmtIso(pendingAsmDurationCorrect.finishedAt)
      : String(pendingAsmDurationCorrect.status || '').toLowerCase() === 'removed_from_assembly'
        ? pendingAsmDurationCorrect.removedAt
          ? fmtIso(pendingAsmDurationCorrect.removedAt)
          : 'Removed'
        : 'In progress';
  }
  if (durEl) durEl.textContent = pendingAsmDurationCorrect.durationDisplay || '—';
  const cur = asmParseDurationDisplay(pendingAsmDurationCorrect.durationDisplay);
  if (hoursEl) hoursEl.value = String(cur.hours);
  if (minutesEl) minutesEl.value = String(cur.minutes);
  if (reasonEl) reasonEl.value = '';
  if (hintEl) hintEl.textContent = '';
  updateAsmDurationPreview();
  backdrop.classList.add('show');
  backdrop.setAttribute('aria-hidden', 'false');
}

async function saveAsmDurationCorrection() {
  if (!pendingAsmDurationCorrect || !Number.isInteger(pendingAsmDurationCorrect.tankId)) return;
  const reasonEl = document.getElementById('asmDurationCorrectReason');
  const hintEl = document.getElementById('asmDurationCorrectHint');
  const saveBtn = document.getElementById('btnSaveAsmDurationCorrect');
  const parts = asmReadDurationInputs();
  const reason = String((reasonEl && reasonEl.value) || '').trim();
  if (!parts) {
    if (hintEl) hintEl.textContent = 'Enter valid hours and minutes (minutes 0–59, duration > 0).';
    return;
  }
  if (!reason) {
    if (hintEl) hintEl.textContent = 'Reason for correction is required.';
    return;
  }
  const tankNo = pendingAsmDurationCorrect.tankNumber || pendingAsmDurationCorrect.tankId;
  const ok = window.confirm(
    `You are about to correct the Assembly Duration for Tank ${tankNo}. This will not change employee labor hours or production history.`
  );
  if (!ok) return;
  if (saveBtn) saveBtn.disabled = true;
  if (hintEl) hintEl.textContent = 'Saving…';
  try {
    const { res, data } = await apiJson(
      `/api/manager/tanks/${pendingAsmDurationCorrect.tankId}/assembly-duration-correction`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          duration_hours: parts.hours,
          duration_minutes: parts.minutes,
          reason,
        }),
      }
    );
    if (!res.ok || !data || data.ok === false) {
      if (hintEl) {
        const rawMsg = data && data.message ? String(data.message) : '';
        if (/cannot\s+post/i.test(rawMsg) || (data && data.error === 'non_json_response')) {
          hintEl.textContent =
            'Save API is not available on this server (route missing). Restart the local Node server with the latest server.js, or deploy the updated code. Labor hours were not changed.';
        } else {
          hintEl.textContent = apiErrorMessage(data, `Could not save correction (${res.status || 0}).`);
        }
      }
      return;
    }
    closeAsmDurationCorrectModal();
    if (currentTankReportId) void openTankReport(currentTankReportId);
  } catch (_err) {
    if (hintEl) hintEl.textContent = 'Could not reach the server.';
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

function closeAsmDurationHistoryModal() {
  const backdrop = document.getElementById('asmDurationHistoryBackdrop');
  if (!backdrop) return;
  backdrop.classList.remove('show');
  backdrop.setAttribute('aria-hidden', 'true');
}

async function openAsmDurationHistoryModal(btn) {
  const backdrop = document.getElementById('asmDurationHistoryBackdrop');
  const body = document.getElementById('asmDurationHistoryBody');
  const title = document.getElementById('asmDurationHistoryTitle');
  if (!backdrop || !body) return;
  const tankId = Number(btn.getAttribute('data-tank-id'));
  const tankNumber = btn.getAttribute('data-tank-number') || String(tankId);
  if (title) title.textContent = `Assembly Duration Correction History · ${tankNumber}`;
  body.innerHTML = '<p class="muted">Loading…</p>';
  backdrop.classList.add('show');
  backdrop.setAttribute('aria-hidden', 'false');
  const { res, data } = await apiJson(`/api/manager/tanks/${tankId}/assembly-duration-corrections`);
  if (!res.ok || !data || data.ok === false) {
    body.innerHTML = `<p class="muted">${escapeHtml((data && data.message) || 'Could not load history.')}</p>`;
    return;
  }
  const rows = data.corrections || [];
  if (!rows.length) {
    body.innerHTML = '<p class="muted">No Assembly Duration corrections recorded for this tank.</p>';
    return;
  }
  body.innerHTML = `<div class="table-wrap"><table class="data-table">
    <thead>
      <tr>
        <th>When</th>
        <th>Manager</th>
        <th>Previous Start</th>
        <th>Corrected Start</th>
        <th>Previous Duration</th>
        <th>Corrected Duration</th>
        <th>Reason</th>
      </tr>
    </thead>
    <tbody>
      ${rows
        .map(
          (r) => `<tr>
        <td>${escapeHtml(fmtIso(r.corrected_at))}</td>
        <td>${escapeHtml(r.corrected_by_name || '—')}</td>
        <td>${escapeHtml(fmtIso(r.previous_started_at))}</td>
        <td>${escapeHtml(fmtIso(r.corrected_started_at))}</td>
        <td>${escapeHtml(r.previous_duration_display || fmtMsXhYm(r.previous_duration_ms))}</td>
        <td>${escapeHtml(r.corrected_duration_display || fmtMsXhYm(r.corrected_duration_ms))}</td>
        <td>${escapeHtml(r.reason || '')}</td>
      </tr>`
        )
        .join('')}
    </tbody>
  </table></div>`;
}

(function wireAsmDurationCorrectionUi() {
  const hoursEl = document.getElementById('asmDurationCorrectHours');
  const minutesEl = document.getElementById('asmDurationCorrectMinutes');
  if (hoursEl) hoursEl.addEventListener('input', updateAsmDurationPreview);
  if (minutesEl) minutesEl.addEventListener('input', updateAsmDurationPreview);
  const saveBtn = document.getElementById('btnSaveAsmDurationCorrect');
  if (saveBtn) saveBtn.addEventListener('click', () => void saveAsmDurationCorrection());
  const cancelBtn = document.getElementById('btnCancelAsmDurationCorrect');
  if (cancelBtn) cancelBtn.addEventListener('click', closeAsmDurationCorrectModal);
  const closeBtn = document.getElementById('btnCloseAsmDurationCorrect');
  if (closeBtn) closeBtn.addEventListener('click', closeAsmDurationCorrectModal);
  const closeHist = document.getElementById('btnCloseAsmDurationHistory');
  if (closeHist) closeHist.addEventListener('click', closeAsmDurationHistoryModal);
  const correctBackdrop = document.getElementById('asmDurationCorrectBackdrop');
  if (correctBackdrop) {
    correctBackdrop.addEventListener('click', (ev) => {
      if (ev.target === correctBackdrop) closeAsmDurationCorrectModal();
    });
  }
  const histBackdrop = document.getElementById('asmDurationHistoryBackdrop');
  if (histBackdrop) {
    histBackdrop.addEventListener('click', (ev) => {
      if (ev.target === histBackdrop) closeAsmDurationHistoryModal();
    });
  }
})();

/* ---------- Correct Labor Hours (manager-only; not Assembly Duration) ---------- */
const lhcState = {
  mode: 'employee',
  selectedEmployee: null,
  records: [],
  selectedRecord: null,
  /** Snapshot at edit-open for optimistic concurrency (do not recompute from inputs). */
  expectedEffectiveMs: null,
  pendingHours: 0,
  pendingMinutes: 0,
  pendingReason: '',
  submitting: false,
  searchTimer: null,
};

function lhcFmtMs(ms) {
  const totalMin = Math.round(Math.max(0, Number(ms) || 0) / 60000);
  return `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;
}

function lhcShowPane(name) {
  const search = document.getElementById('lhcSearchPane');
  const edit = document.getElementById('lhcEditPane');
  const review = document.getElementById('lhcReviewPane');
  if (search) search.hidden = name !== 'search';
  if (edit) edit.hidden = name !== 'edit';
  if (review) review.hidden = name !== 'review';
}

function closeLaborHourCorrectModal() {
  lhcState.selectedRecord = null;
  lhcState.submitting = false;
  const backdrop = document.getElementById('laborHourCorrectBackdrop');
  if (backdrop) {
    backdrop.classList.remove('show');
    backdrop.setAttribute('aria-hidden', 'true');
  }
  lhcShowPane('search');
}

function openLaborHourCorrectModal() {
  const backdrop = document.getElementById('laborHourCorrectBackdrop');
  if (!backdrop) return;
  lhcSetMode('employee');
  lhcShowPane('search');
  const hint = document.getElementById('lhcRecordsHint');
  if (hint) hint.textContent = '';
  backdrop.classList.add('show');
  backdrop.setAttribute('aria-hidden', 'false');
}

function lhcSetMode(mode) {
  lhcState.mode = mode === 'product' ? 'product' : 'employee';
  const empBtn = document.getElementById('btnLhcModeEmployee');
  const prodBtn = document.getElementById('btnLhcModeProduct');
  const empPane = document.getElementById('lhcEmployeeSearch');
  const prodPane = document.getElementById('lhcProductSearch');
  if (empBtn) empBtn.classList.toggle('btn-primary', lhcState.mode === 'employee');
  if (prodBtn) prodBtn.classList.toggle('btn-primary', lhcState.mode === 'product');
  if (empPane) empPane.hidden = lhcState.mode !== 'employee';
  if (prodPane) prodPane.hidden = lhcState.mode !== 'product';
}

function lhcDateRangeIso(fromId, toId) {
  const fromEl = document.getElementById(fromId);
  const toEl = document.getElementById(toId);
  const from = fromEl && fromEl.value ? `${fromEl.value}T00:00:00.000` : null;
  const to = toEl && toEl.value ? `${toEl.value}T23:59:59.999` : null;
  return { from, to };
}

async function lhcSearchEmployees() {
  const qEl = document.getElementById('lhcEmployeeQuery');
  const box = document.getElementById('lhcEmployeeResults');
  if (!qEl || !box) return;
  const q = String(qEl.value || '').trim();
  if (q.length < 1) {
    box.innerHTML = '';
    return;
  }
  const { data } = await apiJson(
    `/api/manager/labor-hour-corrections/employees?q=${encodeURIComponent(q)}`
  );
  const rows = (data && data.employees) || [];
  if (!rows.length) {
    box.innerHTML = '<p class="muted">No matching employees.</p>';
    return;
  }
  box.innerHTML = `<table class="manager-table"><tbody>${rows
    .map(
      (e) => `<tr>
      <td>${escapeHtml(e.name || '')}</td>
      <td class="muted">${escapeHtml(e.code || '')}</td>
      <td><button type="button" class="btn btn-sm" data-lhc-emp="${Number(e.id)}" data-lhc-emp-name="${escapeHtml(
        e.name || ''
      )}" data-lhc-emp-code="${escapeHtml(e.code || '')}">Select</button></td>
    </tr>`
    )
    .join('')}</tbody></table>`;
  box.querySelectorAll('[data-lhc-emp]').forEach((btn) => {
    btn.addEventListener('click', () => {
      lhcState.selectedEmployee = {
        id: Number(btn.getAttribute('data-lhc-emp')),
        name: btn.getAttribute('data-lhc-emp-name') || '',
        code: btn.getAttribute('data-lhc-emp-code') || '',
      };
      const label = document.getElementById('lhcSelectedEmployee');
      if (label) {
        label.textContent = `Selected: ${lhcState.selectedEmployee.name} (${lhcState.selectedEmployee.code || lhcState.selectedEmployee.id})`;
      }
      const loadBtn = document.getElementById('btnLhcLoadEmployee');
      if (loadBtn) loadBtn.disabled = false;
    });
  });
}

function lhcRenderRecords(records) {
  lhcState.records = Array.isArray(records) ? records : [];
  const body = document.getElementById('lhcRecordsBody');
  const hint = document.getElementById('lhcRecordsHint');
  if (!body) return;
  if (!lhcState.records.length) {
    body.innerHTML = '<tr><td colspan="9" class="muted">No labor records found.</td></tr>';
    if (hint) hint.textContent = 'No matching individual labor records.';
    return;
  }
  if (hint) hint.textContent = `${lhcState.records.length} labor record(s). Select one to correct. Running sessions cannot be corrected until finished.`;
  body.innerHTML = lhcState.records
    .map((r, idx) => {
      const status = r.is_running
        ? 'Running'
        : r.has_correction
          ? `Corrected · ${escapeHtml(r.session_status || 'done')}`
          : escapeHtml(r.session_status || 'done');
      const disabled = r.is_running || !r.eligible ? 'disabled' : '';
      const title = r.is_running ? 'Finish the session first' : 'Correct this record';
      return `<tr>
        <td>${escapeHtml(r.work_date || '—')}</td>
        <td>${escapeHtml(r.employee_name || '—')}</td>
        <td>${escapeHtml(r.production_area || '—')}</td>
        <td>${escapeHtml(r.product_number || '—')}</td>
        <td>${escapeHtml(r.activity_name || r.activity_code || '—')}</td>
        <td>${escapeHtml(r.original_duration_display || lhcFmtMs(r.original_duration_ms))}</td>
        <td>${escapeHtml(r.effective_duration_display || lhcFmtMs(r.effective_duration_ms))}${
          r.has_correction ? ' <span class="muted">(corrected)</span>' : ''
        }</td>
        <td>${status}</td>
        <td><button type="button" class="btn btn-sm" data-lhc-rec="${idx}" ${disabled} title="${title}">Correct</button></td>
      </tr>`;
    })
    .join('');
  body.querySelectorAll('[data-lhc-rec]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-lhc-rec'));
      const rec = lhcState.records[idx];
      if (rec) openLhcEditPane(rec);
    });
  });
}

async function lhcLoadEmployeeRecords() {
  if (!lhcState.selectedEmployee || !lhcState.selectedEmployee.id) return;
  const { from, to } = lhcDateRangeIso('lhcEmpFrom', 'lhcEmpTo');
  const qs = new URLSearchParams();
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  const { data } = await apiJson(
    `/api/manager/labor-hour-corrections/by-employee/${lhcState.selectedEmployee.id}?${qs.toString()}`
  );
  if (!data || !data.ok) {
    lhcRenderRecords([]);
    const hint = document.getElementById('lhcRecordsHint');
    if (hint) hint.textContent = apiErrorMessage(data, 'Could not load employee labor records.');
    return;
  }
  lhcRenderRecords(data.records || []);
}

async function lhcLoadProductRecords() {
  const areaEl = document.getElementById('lhcProductArea');
  const qEl = document.getElementById('lhcProductQuery');
  const area = areaEl ? areaEl.value : 'fab';
  const product = qEl ? String(qEl.value || '').trim() : '';
  if (!product) {
    const hint = document.getElementById('lhcRecordsHint');
    if (hint) hint.textContent = 'Enter a product number.';
    return;
  }
  const { from, to } = lhcDateRangeIso('lhcProdFrom', 'lhcProdTo');
  const qs = new URLSearchParams({ area, product_number: product });
  if (from) qs.set('from', from);
  if (to) qs.set('to', to);
  const { data } = await apiJson(`/api/manager/labor-hour-corrections/by-product?${qs.toString()}`);
  if (!data || !data.ok) {
    lhcRenderRecords([]);
    const hint = document.getElementById('lhcRecordsHint');
    if (hint) hint.textContent = apiErrorMessage(data, 'Could not load product labor records.');
    return;
  }
  lhcRenderRecords(data.records || []);
}

function openLhcEditPane(rec) {
  if (rec.is_running) {
    const hint = document.getElementById('lhcRecordsHint');
    if (hint) {
      hint.textContent =
        'Finish this Running session with the existing workflow before correcting labor hours.';
    }
    return;
  }
  lhcState.selectedRecord = rec;
  lhcState.expectedEffectiveMs = Number(rec.effective_duration_ms) || 0;
  lhcShowPane('edit');
  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val == null || val === '' ? '—' : String(val);
  };
  setText('lhcEditEmployee', rec.employee_name);
  setText('lhcEditArea', rec.production_area);
  setText('lhcEditProduct', rec.product_number);
  setText('lhcEditActivity', rec.activity_name || rec.activity_code);
  setText('lhcEditDate', rec.work_date);
  setText('lhcEditStatus', rec.is_running ? 'Running' : rec.session_status || 'done');
  setText('lhcEditOriginal', rec.original_duration_display || lhcFmtMs(rec.original_duration_ms));
  setText('lhcEditEffective', rec.effective_duration_display || lhcFmtMs(rec.effective_duration_ms));
  const effMin = Math.round(Math.max(0, Number(rec.effective_duration_ms) || 0) / 60000);
  const hoursEl = document.getElementById('lhcEditHours');
  const minutesEl = document.getElementById('lhcEditMinutes');
  const reasonEl = document.getElementById('lhcEditReason');
  const hintEl = document.getElementById('lhcEditHint');
  if (hoursEl) hoursEl.value = String(Math.floor(effMin / 60));
  if (minutesEl) minutesEl.value = String(effMin % 60);
  if (reasonEl) reasonEl.value = '';
  if (hintEl) hintEl.textContent = '';
  updateLhcEditPreview();
}

function updateLhcEditPreview() {
  const preview = document.getElementById('lhcEditPreview');
  const rec = lhcState.selectedRecord;
  if (!preview || !rec) return;
  const hours = Number(document.getElementById('lhcEditHours')?.value);
  const minutes = Number(document.getElementById('lhcEditMinutes')?.value);
  if (!Number.isInteger(hours) || hours < 0 || !Number.isInteger(minutes) || minutes < 0 || minutes > 59) {
    preview.textContent = 'Difference: enter whole hours and minutes (0–59).';
    return;
  }
  const newMs = hours * 3600000 + minutes * 60000;
  const cur = Number(rec.effective_duration_ms) || 0;
  const diff = newMs - cur;
  const sign = diff >= 0 ? '+' : '-';
  preview.textContent = `New: ${lhcFmtMs(newMs)} · Difference: ${sign}${lhcFmtMs(Math.abs(diff))}`;
}

function openLhcReviewPane() {
  const rec = lhcState.selectedRecord;
  if (!rec) return;
  const hours = Number(document.getElementById('lhcEditHours')?.value);
  const minutes = Number(document.getElementById('lhcEditMinutes')?.value);
  const reason = String(document.getElementById('lhcEditReason')?.value || '').trim();
  const hintEl = document.getElementById('lhcEditHint');
  if (!Number.isInteger(hours) || hours < 0) {
    if (hintEl) hintEl.textContent = 'Hours must be a non-negative whole number.';
    return;
  }
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 59) {
    if (hintEl) hintEl.textContent = 'Minutes must be a whole number from 0 to 59.';
    return;
  }
  if (reason.length < 3) {
    if (hintEl) hintEl.textContent = 'Enter a reason for the correction (at least 3 characters).';
    return;
  }
  const newMs = hours * 3600000 + minutes * 60000;
  if (newMs === Number(rec.effective_duration_ms)) {
    if (hintEl) hintEl.textContent = 'Corrected duration matches the current effective labor hours.';
    return;
  }
  lhcState.pendingHours = hours;
  lhcState.pendingMinutes = minutes;
  lhcState.pendingReason = reason;
  lhcShowPane('review');
  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val == null || val === '' ? '—' : String(val);
  };
  setText('lhcReviewEmployee', rec.employee_name);
  setText('lhcReviewProduct', rec.product_number);
  setText('lhcReviewArea', rec.production_area);
  setText('lhcReviewOriginal', rec.original_duration_display || lhcFmtMs(rec.original_duration_ms));
  setText('lhcReviewCurrent', rec.effective_duration_display || lhcFmtMs(rec.effective_duration_ms));
  setText('lhcReviewNew', lhcFmtMs(newMs));
  const diff = newMs - (Number(rec.effective_duration_ms) || 0);
  setText('lhcReviewDiff', `${diff >= 0 ? '+' : '-'}${lhcFmtMs(Math.abs(diff))}`);
  const reasonEl = document.getElementById('lhcReviewReason');
  if (reasonEl) reasonEl.textContent = reason;
  const reviewHint = document.getElementById('lhcReviewHint');
  if (reviewHint) reviewHint.textContent = '';
}

async function confirmLhcCorrection() {
  const rec = lhcState.selectedRecord;
  if (!rec || lhcState.submitting) return;
  const btn = document.getElementById('btnLhcConfirm');
  const hint = document.getElementById('lhcReviewHint');
  lhcState.submitting = true;
  if (btn) btn.disabled = true;
  try {
    const { data } = await apiJson('/api/manager/labor-hour-corrections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source_kind: rec.source_kind,
        source_id: rec.source_id,
        employee_id: rec.employee_id,
        duration_hours: lhcState.pendingHours,
        duration_minutes: lhcState.pendingMinutes,
        reason: lhcState.pendingReason,
        expected_effective_ms:
          lhcState.expectedEffectiveMs != null ? lhcState.expectedEffectiveMs : rec.effective_duration_ms,
      }),
    });
    if (!data || !data.ok) {
      if (hint) hint.textContent = apiErrorMessage(data, 'Could not save labor hour correction.');
      return;
    }
    closeLaborHourCorrectModal();
    window.alert(data.message || 'Labor hours corrected. Reports will use the new effective duration.');
  } finally {
    lhcState.submitting = false;
    if (btn) btn.disabled = false;
  }
}

function closeLaborHourHistoryModal() {
  const backdrop = document.getElementById('laborHourHistoryBackdrop');
  if (backdrop) {
    backdrop.classList.remove('show');
    backdrop.setAttribute('aria-hidden', 'true');
  }
}

async function openLaborHourHistoryModal() {
  const rec = lhcState.selectedRecord;
  if (!rec) return;
  const backdrop = document.getElementById('laborHourHistoryBackdrop');
  const body = document.getElementById('laborHourHistoryBody');
  const title = document.getElementById('laborHourHistoryTitle');
  if (!backdrop || !body) return;
  if (title) {
    title.textContent = `Labor Hours Correction History · ${rec.employee_name || ''} · ${rec.product_number || ''}`;
  }
  body.innerHTML = '<p class="muted">Loading…</p>';
  backdrop.classList.add('show');
  backdrop.setAttribute('aria-hidden', 'false');
  const qs = new URLSearchParams({
    source_kind: rec.source_kind,
    source_id: String(rec.source_id),
    employee_id: String(rec.employee_id),
  });
  const { data } = await apiJson(`/api/manager/labor-hour-corrections/history?${qs.toString()}`);
  const rows = (data && data.corrections) || [];
  if (!rows.length) {
    body.innerHTML = '<p class="muted">No labor hour corrections recorded for this session yet.</p>';
    return;
  }
  body.innerHTML = `<div class="table-wrap"><table class="manager-table">
    <thead><tr><th>When</th><th>By</th><th>Previous</th><th>Corrected to</th><th>Original</th><th>Reason</th></tr></thead>
    <tbody>${rows
      .map(
        (c) => `<tr>
      <td>${escapeHtml(fmtIso(c.corrected_at))}</td>
      <td>${escapeHtml(c.corrected_by_name || '—')}</td>
      <td>${escapeHtml(c.previous_effective_duration_display || lhcFmtMs(c.previous_effective_duration_ms))}</td>
      <td>${escapeHtml(c.corrected_duration_display || lhcFmtMs(c.corrected_duration_ms))}</td>
      <td>${escapeHtml(c.original_duration_display || lhcFmtMs(c.original_duration_ms))}</td>
      <td>${escapeHtml(c.reason || '')}</td>
    </tr>`
      )
      .join('')}</tbody></table></div>`;
}

(function wireLaborHourCorrectionUi() {
  const openBtn = document.getElementById('btnOpenLaborHourCorrection');
  if (openBtn) openBtn.addEventListener('click', openLaborHourCorrectModal);
  const closeBtn = document.getElementById('btnCloseLaborHourCorrect');
  if (closeBtn) closeBtn.addEventListener('click', closeLaborHourCorrectModal);
  const backdrop = document.getElementById('laborHourCorrectBackdrop');
  if (backdrop) {
    backdrop.addEventListener('click', (ev) => {
      if (ev.target === backdrop) closeLaborHourCorrectModal();
    });
  }
  const empMode = document.getElementById('btnLhcModeEmployee');
  const prodMode = document.getElementById('btnLhcModeProduct');
  if (empMode) empMode.addEventListener('click', () => lhcSetMode('employee'));
  if (prodMode) prodMode.addEventListener('click', () => lhcSetMode('product'));
  const qEl = document.getElementById('lhcEmployeeQuery');
  if (qEl) {
    qEl.addEventListener('input', () => {
      clearTimeout(lhcState.searchTimer);
      lhcState.searchTimer = setTimeout(() => void lhcSearchEmployees(), 250);
    });
  }
  const loadEmp = document.getElementById('btnLhcLoadEmployee');
  if (loadEmp) loadEmp.addEventListener('click', () => void lhcLoadEmployeeRecords());
  const loadProd = document.getElementById('btnLhcLoadProduct');
  if (loadProd) loadProd.addEventListener('click', () => void lhcLoadProductRecords());
  const hoursEl = document.getElementById('lhcEditHours');
  const minutesEl = document.getElementById('lhcEditMinutes');
  if (hoursEl) hoursEl.addEventListener('input', updateLhcEditPreview);
  if (minutesEl) minutesEl.addEventListener('input', updateLhcEditPreview);
  const backSearch = document.getElementById('btnLhcBackToSearch');
  if (backSearch) {
    backSearch.addEventListener('click', () => {
      lhcState.selectedRecord = null;
      lhcShowPane('search');
    });
  }
  const reviewBtn = document.getElementById('btnLhcReview');
  if (reviewBtn) reviewBtn.addEventListener('click', openLhcReviewPane);
  const backEdit = document.getElementById('btnLhcBackToEdit');
  if (backEdit) backEdit.addEventListener('click', () => lhcShowPane('edit'));
  const confirmBtn = document.getElementById('btnLhcConfirm');
  if (confirmBtn) confirmBtn.addEventListener('click', () => void confirmLhcCorrection());
  const histBtn = document.getElementById('btnLhcViewHistory');
  if (histBtn) histBtn.addEventListener('click', () => void openLaborHourHistoryModal());
  const closeHist = document.getElementById('btnCloseLaborHourHistory');
  if (closeHist) closeHist.addEventListener('click', closeLaborHourHistoryModal);
  const histBackdrop = document.getElementById('laborHourHistoryBackdrop');
  if (histBackdrop) {
    histBackdrop.addEventListener('click', (ev) => {
      if (ev.target === histBackdrop) closeLaborHourHistoryModal();
    });
  }
})();

function expandPieceHistoryForPrint() {
  if (!tankReportBody) return;
  tankReportBody.querySelectorAll('.piece-history-item.has-activity').forEach((el) => {
    el.setAttribute('open', '');
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeprint', expandPieceHistoryForPrint);
}

function formatDurationMinutes(mins) {
  const m = Math.max(0, Number(mins) || 0);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h}h ${r}m` : `${h}h`;
}

async function refreshAll() {
  await loadTanks();
  await loadDailySummary();
  if (tankLaborStart && tankLaborEnd) {
    const month = monthBoundsLocal();
    setTankLaborRange(month.start, month.end);
    await loadTankLaborReport();
  }
  await loadProductionNotes();
  if (typeof loadAutoExportSettings === 'function' && document.getElementById('planningAutoExportSection')) {
    await loadAutoExportSettings();
  }
}

function todayLocalDateInput(d = new Date()) {
  const dt = d instanceof Date ? d : new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
}

function renderDailySummaryTable() {
  if (!dailySummaryBody) return;
  const filter = String(dailySummaryFilter && dailySummaryFilter.value ? dailySummaryFilter.value : '')
    .trim()
    .toLowerCase();
  let rows = dailySummaryRows.slice();
  if (filter) {
    rows = rows.filter((r) =>
      [r.tank_number, r.team_name, r.machine_name, r.current_phase, r.production_status, r.status]
        .join(' ')
        .toLowerCase()
        .includes(filter)
    );
  }
  rows.sort((a, b) => {
    const av = a[dailySortKey];
    const bv = b[dailySortKey];
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dailySortDir;
    if (typeof av === 'boolean' && typeof bv === 'boolean') return ((av ? 1 : 0) - (bv ? 1 : 0)) * dailySortDir;
    return String(av).localeCompare(String(bv)) * dailySortDir;
  });
  if (!rows.length) {
    dailySummaryBody.innerHTML = '<tr><td colspan="10" class="muted">No tanks worked on this day.</td></tr>';
    return;
  }
  dailySummaryBody.innerHTML = rows
    .map((r) => {
      const pct = Math.max(0, Math.min(100, Number(r.percent_complete) || 0));
      const id = Number(r.tank_id);
      return `<tr>
        <td><strong>${escapeHtml(r.tank_number)}</strong></td>
        <td>${escapeHtml(r.team_name || '—')}</td>
        <td>${escapeHtml(r.machine_name || '—')}</td>
        <td>${escapeHtml(r.current_phase || '—')}</td>
        <td>${escapeHtml(r.production_status || r.status || '—')}</td>
        <td>${escapeHtml(r.current_phase_time_display || '00:00')}</td>
        <td>${escapeHtml(r.tank_total_running_time_display || '—')}</td>
        <td>
          <div class="progress-bar" style="min-width:72px;background:#e2e8f0;border-radius:6px;overflow:hidden;height:10px">
            <div style="width:${pct}%;height:100%;background:#2563eb"></div>
          </div>
          <span class="muted">${pct}%</span>
        </td>
        <td>${r.last_activity_at ? escapeHtml(fmtIso(r.last_activity_at)) : '—'}</td>
        <td><button type="button" class="btn btn-sm" data-act="report" data-id="${id}">View Report</button></td>
      </tr>`;
    })
    .join('');
  dailySummaryBody.querySelectorAll('[data-act="report"]').forEach((btn) => {
    btn.addEventListener('click', () => void openTankReport(Number(btn.getAttribute('data-id'))));
  });
}

async function loadDailySummary() {
  if (!dailySummaryBody) return;
  if (dailySummaryDate && !dailySummaryDate.value) dailySummaryDate.value = todayLocalDateInput();
  const date = dailySummaryDate ? dailySummaryDate.value : todayLocalDateInput();
  const { res, data, kind } = await apiJson(`/api/manager/daily-summary?date=${encodeURIComponent(date)}`);
  if (!res.ok) {
    if (isTransientKind(kind) && dailySummaryRows.length) return;
    dailySummaryRows = [];
    dailySummaryBody.innerHTML = `<tr><td colspan="10" class="muted">${escapeHtml((data && data.message) || 'Could not load daily summary.')}</td></tr>`;
    return;
  }
  dailySummaryRows = data.tanks || [];
  renderDailySummaryTable();
}

function exportDailySummaryCsv() {
  const date = dailySummaryDate ? dailySummaryDate.value : todayLocalDateInput();
  window.location.href = `/api/summary/tanks.csv?date=${encodeURIComponent(date)}`;
}

function exportDailySummaryPdf() {
  const date = dailySummaryDate ? dailySummaryDate.value : todayLocalDateInput();
  window.location.href = `/api/summary/tanks.pdf?date=${encodeURIComponent(date)}`;
}

const tankLaborStart = document.getElementById('tankLaborStart');
const tankLaborEnd = document.getElementById('tankLaborEnd');
const tankLaborBody = document.getElementById('tankLaborBody');
const tankLaborFoot = document.getElementById('tankLaborFoot');
const tankLaborMeta = document.getElementById('tankLaborMeta');
const tankLaborDetailCache = new Map();
const btnTankLaborRefresh = document.getElementById('btnTankLaborRefresh');
const btnTankLaborCsv = document.getElementById('btnTankLaborCsv');
const btnTankLaborPdf = document.getElementById('btnTankLaborPdf');
const btnTankLaborThisWeek = document.getElementById('btnTankLaborThisWeek');
const btnTankLaborThisMonth = document.getElementById('btnTankLaborThisMonth');
const btnTankLaborLastMonth = document.getElementById('btnTankLaborLastMonth');
const planningExportStart = document.getElementById('planningExportStart');
const planningExportEnd = document.getElementById('planningExportEnd');
const planningExportHint = document.getElementById('planningExportHint');
const btnPlanningCombinedExportCsv = document.getElementById('btnPlanningCombinedExportCsv');
const btnPlanningExportCsv = document.getElementById('btnPlanningExportCsv');
const btnPlanningPieceExportCsv = document.getElementById('btnPlanningPieceExportCsv');
const planningPieceExportHint = document.getElementById('planningPieceExportHint');
const btnPlanningPauseExportCsv = document.getElementById('btnPlanningPauseExportCsv');
const planningPauseExportHint = document.getElementById('planningPauseExportHint');
const btnPlanningReworkExportCsv = document.getElementById('btnPlanningReworkExportCsv');
const btnPlanningReworkSummaryCsv = document.getElementById('btnPlanningReworkSummaryCsv');
const planningReworkExportHint = document.getElementById('planningReworkExportHint');
const btnPlanningExportThisWeek = document.getElementById('btnPlanningExportThisWeek');
const btnPlanningExportThisMonth = document.getElementById('btnPlanningExportThisMonth');
const btnPlanningExportLastMonth = document.getElementById('btnPlanningExportLastMonth');

function monthBoundsLocal(d = new Date()) {
  const start = new Date(d.getFullYear(), d.getMonth(), 1);
  const end = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  return { start: todayLocalDateInput(start), end: todayLocalDateInput(end) };
}

function weekBoundsLocalSun(d = new Date()) {
  const day = d.getDay();
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate() - day);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
  return { start: todayLocalDateInput(start), end: todayLocalDateInput(end) };
}

function setTankLaborRange(start, end) {
  if (tankLaborStart) tankLaborStart.value = start;
  if (tankLaborEnd) tankLaborEnd.value = end;
}

function tankLaborTime(value) {
  return escapeHtml(value || '0h 0m');
}

function renderTankLaborPhaseDetails(data) {
  const pieces = (data && data.piece_reports) || [];
  const blocks = [];
  for (const pr of pieces) {
    const phases = (pr.phase_time_summary || []).filter((row) => (Number(row.total_duration_ms) || 0) > 0);
    if (!phases.length) continue;
    const items = phases
      .map((row) => {
        const time = fmtReportDuration({
          ms: row.total_duration_ms,
          hours: row.total_duration_hours,
          display: row.total_duration_display,
        });
        return `<li><span>${escapeHtml(row.phase_name || row.phase_code || '—')}</span><span>${escapeHtml(
          time
        )}</span></li>`;
      })
      .join('');
    blocks.push(
      `<div><strong>Piece ${Number(pr.piece_number)}</strong><ul class="tank-labor-phase-list">${items}</ul></div>`
    );
  }
  const overview = (data && data.overview_totals) || {};
  const testing =
    overview.testing_elapsed_ms > 0
      ? `<p class="muted" style="margin:0">Testing / QA-QC time ${escapeHtml(
          overview.testing_elapsed_display || '0h 0m'
        )} is tracked separately and is not included in labor totals.</p>`
      : '';
  if (!blocks.length && !testing) {
    return '<p class="muted" style="margin:0">No phase time recorded on this tank.</p>';
  }
  return `${blocks.join('')}${testing}`;
}

function renderTankLaborDetailPanel(row) {
  const id = Number(row.tank_id);
  return `<div class="tank-labor-detail-panel">
    <div class="tank-labor-dept-grid">
      <div class="tank-labor-dept-card">
        <h4>FAB SHOP</h4>
        <p>Running Time ${tankLaborTime(row.fab_running_display)}</p>
        <p>Labor Hours ${tankLaborTime(row.fab_labor_display)}</p>
      </div>
      <div class="tank-labor-dept-card">
        <h4>ASSEMBLY</h4>
        <p>Duration ${tankLaborTime(row.assembly_running_display)}</p>
        <p>Labor Hours ${tankLaborTime(row.assembly_labor_display)}</p>
      </div>
      <div class="tank-labor-dept-card">
        <h4>DOME SHOP</h4>
        <p>Running Time ${tankLaborTime(row.dome_shop_running_display)}</p>
        <p>Labor Hours ${tankLaborTime(row.dome_shop_labor_display)}</p>
      </div>
    </div>
    <div>
      <h4 class="tank-report-subsection-title" style="margin:0 0 6px">Phase details</h4>
      <div id="tankLaborPhase-${id}" class="muted">Loading details…</div>
    </div>
    <div>
      <button type="button" class="btn btn-sm" data-open-tank-report="${id}">View Full Tank Report</button>
    </div>
  </div>`;
}

function renderTankLaborReport(data) {
  if (!tankLaborBody) return;
  const tanks = (data && data.tanks) || [];
  const totals = (data && data.totals) || {};
  if (tankLaborMeta) {
    const range =
      data && data.start_date
        ? data.start_date === data.end_date
          ? data.start_date
          : `${data.start_date} → ${data.end_date}`
        : '';
    const overlapTxt =
      (Number(totals.cross_tank_overlap_removed_ms) || 0) > 0
        ? ` — Unique Labor: ${totals.unique_labor_display || totals.total_labor_display || '0h 0m'} (overlap removed: ${totals.cross_tank_overlap_removed_display || '0h 0m'})`
        : '';
    tankLaborMeta.textContent = range
      ? `Range: ${range} — ${tanks.length} tank${tanks.length === 1 ? '' : 's'}${overlapTxt}.`
      : '';
  }
  if (!tanks.length) {
    tankLaborBody.innerHTML =
      '<tr><td colspan="7" class="muted">No tanks with production activity in this date range.</td></tr>';
  } else {
    tankLaborBody.innerHTML = tanks
      .map((r) => {
        const id = Number(r.tank_id);
        const costStr = r.total_labor_cost != null ? `$${Number(r.total_labor_cost).toFixed(2)}` : '$0.00';
        return `<tr>
        <td>
          <button type="button" class="tank-labor-toggle" data-labor-toggle="${id}" aria-expanded="false" aria-label="Expand ${escapeHtml(
            r.tank_number
          )}">
            <span class="chevron" aria-hidden="true"></span>
            <span>${escapeHtml(r.tank_number)}</span>
          </button>
        </td>
        <td class="tank-labor-time">${tankLaborTime(r.total_running_display)}</td>
        <td class="tank-labor-time">${tankLaborTime(r.fab_labor_display)}</td>
        <td class="tank-labor-time">${tankLaborTime(r.assembly_labor_display)}</td>
        <td class="tank-labor-time">${tankLaborTime(r.dome_shop_labor_display)}</td>
        <td class="tank-labor-time">${tankLaborTime(r.department_total_display || r.total_labor_display)}</td>
        <td class="tank-labor-time">${escapeHtml(costStr)}</td>
      </tr>
      <tr class="tank-labor-detail" data-labor-detail="${id}" hidden>
        <td colspan="7">${renderTankLaborDetailPanel(r)}</td>
      </tr>`;
      })
      .join('');
  }
  if (!tankLaborFoot) return;
  tankLaborFoot.hidden = false;
  const hasOverlap = (Number(totals.cross_tank_overlap_removed_ms) || 0) > 0;
  const attrRow = hasOverlap
    ? `<tr class="tank-labor-attributed-sum">
    <th scope="row">TANK-ATTRIBUTED SUM</th>
    <th class="tank-labor-time">${tankLaborTime(totals.total_running_display)}</th>
    <th class="tank-labor-time">${tankLaborTime(totals.tank_attributed_fab_labor_display)}</th>
    <th class="tank-labor-time">${tankLaborTime(totals.tank_attributed_assembly_labor_display)}</th>
    <th class="tank-labor-time">${tankLaborTime(totals.tank_attributed_dome_shop_labor_display)}</th>
    <th class="tank-labor-time">${tankLaborTime(totals.tank_attributed_total_labor_display)}</th>
    <th class="tank-labor-time">$${Number(totals.tank_attributed_total_labor_cost || 0).toFixed(2)}</th>
  </tr>`
    : '';
  const uniqueCost =
    totals.unique_labor_cost != null
      ? Number(totals.unique_labor_cost)
      : Number(totals.total_labor_cost || 0);
  tankLaborFoot.innerHTML = `${attrRow}<tr class="tank-labor-grand">
    <th scope="row">${hasOverlap ? 'GRAND TOTAL (Unique Labor)' : 'GRAND TOTAL'}</th>
    <th class="tank-labor-time">${tankLaborTime(totals.total_running_display)}</th>
    <th class="tank-labor-time">${tankLaborTime(totals.fab_labor_display)}</th>
    <th class="tank-labor-time">${tankLaborTime(totals.assembly_labor_display)}</th>
    <th class="tank-labor-time">${tankLaborTime(totals.dome_shop_labor_display)}</th>
    <th class="tank-labor-time">${tankLaborTime(totals.department_total_display || totals.total_labor_display)}</th>
    <th class="tank-labor-time">$${uniqueCost.toFixed(2)}</th>
  </tr>`;
}

async function loadTankLaborPhaseDetails(id) {
  const host = document.getElementById(`tankLaborPhase-${id}`);
  if (!host || host.dataset.loaded === '1') return;
  if (tankLaborDetailCache.has(id)) {
    host.innerHTML = tankLaborDetailCache.get(id);
    host.dataset.loaded = '1';
    host.classList.remove('muted');
    return;
  }
  host.textContent = 'Loading details…';
  host.classList.add('muted');
  const { res, data } = await apiJson(`/api/tanks/${id}/report`);
  if (!document.getElementById(`tankLaborPhase-${id}`)) return;
  const live = document.getElementById(`tankLaborPhase-${id}`);
  if (!res.ok) {
    live.textContent = (data && data.message) || 'Could not load tank details.';
    return;
  }
  const html = renderTankLaborPhaseDetails(data);
  tankLaborDetailCache.set(id, html);
  live.innerHTML = html;
  live.dataset.loaded = '1';
  live.classList.remove('muted');
}

function toggleTankLaborDetail(id) {
  const detail = tankLaborBody && tankLaborBody.querySelector(`tr[data-labor-detail="${id}"]`);
  const toggle = tankLaborBody && tankLaborBody.querySelector(`button[data-labor-toggle="${id}"]`);
  if (!detail || !toggle) return;
  const open = detail.hidden;
  detail.hidden = !open;
  toggle.classList.toggle('is-open', open);
  toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) void loadTankLaborPhaseDetails(id);
}

async function loadTankLaborReport() {
  if (!tankLaborBody) return;
  const start = tankLaborStart && tankLaborStart.value ? tankLaborStart.value : todayLocalDateInput();
  const end = tankLaborEnd && tankLaborEnd.value ? tankLaborEnd.value : start;
  if (tankLaborStart && !tankLaborStart.value) tankLaborStart.value = start;
  if (tankLaborEnd && !tankLaborEnd.value) tankLaborEnd.value = end;
  if (tankLaborMeta) tankLaborMeta.textContent = 'Loading…';
  const { res, data } = await apiJson(
    `/api/manager/tank-labor-report?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`
  );
  if (!res.ok) {
    tankLaborBody.innerHTML = `<tr><td colspan="6" class="muted">${escapeHtml(
      (data && data.message) || 'Could not load tank labor report.'
    )}</td></tr>`;
    if (tankLaborFoot) tankLaborFoot.hidden = true;
    if (tankLaborMeta) tankLaborMeta.textContent = '';
    return;
  }
  renderTankLaborReport(data);
}

function exportTankLaborCsv() {
  const start = tankLaborStart && tankLaborStart.value ? tankLaborStart.value : todayLocalDateInput();
  const end = tankLaborEnd && tankLaborEnd.value ? tankLaborEnd.value : start;
  window.location.href = `/api/summary/tank-labor.csv?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`;
}

function exportTankLaborPdf() {
  const start = tankLaborStart && tankLaborStart.value ? tankLaborStart.value : todayLocalDateInput();
  const end = tankLaborEnd && tankLaborEnd.value ? tankLaborEnd.value : start;
  window.location.href = `/api/summary/tank-labor.pdf?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`;
}

function setPlanningExportRange(start, end) {
  if (planningExportStart) planningExportStart.value = start;
  if (planningExportEnd) planningExportEnd.value = end;
}

function setPlanningExportHint(message, isError) {
  if (!planningExportHint) return;
  planningExportHint.textContent = message || '';
  planningExportHint.classList.remove('is-error');
  if (isError) planningExportHint.classList.add('is-error');
}

async function downloadPlanningCsv(url, filename, busyButton, idleLabel) {
  const start = planningExportStart && planningExportStart.value ? planningExportStart.value : todayLocalDateInput();
  const end = planningExportEnd && planningExportEnd.value ? planningExportEnd.value : start;
  if (planningExportStart && !planningExportStart.value) planningExportStart.value = start;
  if (planningExportEnd && !planningExportEnd.value) planningExportEnd.value = end;
  if (end < start) {
    setPlanningExportHint('End date must be greater than or equal to start date.', true);
    return false;
  }
  if (busyButton) {
    busyButton.disabled = true;
    busyButton.textContent = 'Exporting…';
  }
  setPlanningExportHint('Preparing CSV export…');
  try {
    const resolvedUrl = url
      .replace('__START__', encodeURIComponent(start))
      .replace('__END__', encodeURIComponent(end));
    const res = await fetch(resolvedUrl, { credentials: 'same-origin' });
    if (!res.ok) {
      let message = 'Could not export Production Planning CSV.';
      try {
        const data = await res.json();
        if (data && data.message) message = String(data.message);
      } catch (_err) {
        // keep fallback
      }
      throw new Error(message);
    }
    const blob = await res.blob();
    const resolvedName = filename.replace('__STAMP__', end || start);
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = resolvedName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(href);
    setPlanningExportHint(`Exported ${resolvedName}`);
    return true;
  } catch (err) {
    setPlanningExportHint((err && err.message) || 'Could not export Production Planning CSV.', true);
    return false;
  } finally {
    if (busyButton) {
      busyButton.disabled = false;
      busyButton.textContent = idleLabel;
    }
  }
}

async function exportProductionPlanningCombinedCsv() {
  await downloadPlanningCsv(
    '/api/manager/production-planning-export/combined.csv?start=__START__&end=__END__&scope=date_range',
    'production-planning-combined-__STAMP__.csv',
    btnPlanningCombinedExportCsv,
    'Export Combined CSV'
  );
}

async function exportProductionPlanningCsv() {
  await downloadPlanningCsv(
    '/api/manager/production-planning-export.csv?start=__START__&end=__END__&scope=date_range',
    'production-planning-__STAMP__.csv',
    btnPlanningExportCsv,
    'Tank Production Planning CSV'
  );
}

async function loadProductionNotes() {
  if (!productionNotesBody) return;
  if (managerSessionExpired()) return;
  const { res, data, kind } = await apiJson('/api/manager/production-notes?limit=150');
  if (!res.ok) {
    if (isTransientKind(kind) && productionNotesBody.dataset.loaded === '1') return;
    productionNotesBody.dataset.loaded = '';
    productionNotesBody.innerHTML = `<tr><td colspan="7" class="muted">${escapeHtml((data && data.message) || 'Could not load notes.')}</td></tr>`;
    return;
  }
  const notes = data.notes || [];
  productionNotesBody.dataset.loaded = '1';
  if (!notes.length) {
    productionNotesBody.innerHTML = '<tr><td colspan="7" class="muted">No production notes yet.</td></tr>';
    return;
  }
  productionNotesBody.innerHTML = notes
    .map(
      (n) => `<tr>
      <td>${fmtIso(n.created_at)}</td>
      <td>${escapeHtml(n.note_type || '—')}</td>
      <td>${escapeHtml(n.tank_number || '—')}</td>
      <td>${n.piece_number != null ? Number(n.piece_number) : '—'}</td>
      <td>${escapeHtml(n.team_name || '—')}</td>
      <td>${escapeHtml(n.machine_name || '—')}</td>
      <td>${escapeHtml(n.body || '—')}</td>
    </tr>`
    )
    .join('');
}

if (btnAddTank) btnAddTank.addEventListener('click', () => void createTank());
if (tankSearch) tankSearch.addEventListener('input', () => void loadTanks());
if (btnClearTankSearch) btnClearTankSearch.addEventListener('click', () => clearTankSearch());
if (tankStatusFilter) tankStatusFilter.addEventListener('change', () => void loadTanks());
if (tankDeptFilter) tankDeptFilter.addEventListener('change', () => void loadTanks());
if (btnPrintSelectedTanks) btnPrintSelectedTanks.addEventListener('click', () => printSelectedTanks());
if (btnPrintAllTanks) btnPrintAllTanks.addEventListener('click', () => printAllTanks());
if (btnSelectAllTanks || document.getElementById('tankSelectAll')) {
  const toggleAll = () => {
    const boxes = document.querySelectorAll('.tank-select-cb');
    const master = document.getElementById('tankSelectAll');
    const checked = master ? master.checked : true;
    boxes.forEach((b) => {
      b.checked = checked;
    });
  };
  if (btnSelectAllTanks) {
    btnSelectAllTanks.addEventListener('click', () => {
      const master = document.getElementById('tankSelectAll');
      if (master) master.checked = true;
      toggleAll();
    });
  }
}
if (btnConfirmAddDome) btnConfirmAddDome.addEventListener('click', () => void confirmAddDome());
if (btnCancelAddDome) btnCancelAddDome.addEventListener('click', () => closeAddDomeDialog());
if (btnCloseAddDome) btnCloseAddDome.addEventListener('click', () => closeAddDomeDialog());
if (addDomePiece) addDomePiece.addEventListener('change', updateAddDomeConfirm);
if (addDomeSelect) addDomeSelect.addEventListener('change', updateAddDomeConfirm);
if (addDomeBackdrop) {
  addDomeBackdrop.addEventListener('click', (e) => {
    if (e.target === addDomeBackdrop) closeAddDomeDialog();
  });
}
if (btnConfirmRemoveDome) btnConfirmRemoveDome.addEventListener('click', () => void confirmRemoveDome());
if (btnCancelRemoveDome) btnCancelRemoveDome.addEventListener('click', () => closeRemoveDomeDialog());
if (btnCloseRemoveDome) btnCloseRemoveDome.addEventListener('click', () => closeRemoveDomeDialog());
if (removeDomeBackdrop) {
  removeDomeBackdrop.addEventListener('click', (e) => {
    if (e.target === removeDomeBackdrop) closeRemoveDomeDialog();
  });
}
if (btnSaveTankEdit) btnSaveTankEdit.addEventListener('click', () => void saveTankEdit());
if (btnCancelTankEdit) btnCancelTankEdit.addEventListener('click', closeTankEdit);
if (btnCloseTankEdit) btnCloseTankEdit.addEventListener('click', closeTankEdit);
if (tankEditBackdrop) {
  tankEditBackdrop.addEventListener('click', (e) => {
    if (e.target === tankEditBackdrop) closeTankEdit();
  });
}
if (btnConfirmTankTrash) btnConfirmTankTrash.addEventListener('click', () => void confirmMoveTankToTrash());
if (btnCancelTankTrash) btnCancelTankTrash.addEventListener('click', closeTankTrashConfirm);
if (tankTrashConfirmBackdrop) {
  tankTrashConfirmBackdrop.addEventListener('click', (e) => {
    if (e.target === tankTrashConfirmBackdrop) closeTankTrashConfirm();
  });
}
if (btnConfirmTankTrashRestore) {
  btnConfirmTankTrashRestore.addEventListener('click', () => void confirmRestoreTankFromTrash());
}
if (btnCancelTankTrashRestore) btnCancelTankTrashRestore.addEventListener('click', closeTankTrashRestore);
if (tankTrashRestoreBackdrop) {
  tankTrashRestoreBackdrop.addEventListener('click', (e) => {
    if (e.target === tankTrashRestoreBackdrop) closeTankTrashRestore();
  });
}
if (btnConfirmTankPermanentDelete) {
  btnConfirmTankPermanentDelete.addEventListener('click', () => void confirmPermanentDeleteTank());
}
if (btnCancelTankPermanentDelete) btnCancelTankPermanentDelete.addEventListener('click', closeTankPermanentDelete);
if (tankPermanentDeleteConfirmInput) {
  tankPermanentDeleteConfirmInput.addEventListener('input', syncPermanentDeleteButton);
}
if (tankPermanentDeleteBackdrop) {
  tankPermanentDeleteBackdrop.addEventListener('click', (e) => {
    if (e.target === tankPermanentDeleteBackdrop) closeTankPermanentDelete();
  });
}
if (btnDailySummaryRefresh) btnDailySummaryRefresh.addEventListener('click', () => void loadDailySummary());
if (dailySummaryDate) dailySummaryDate.addEventListener('change', () => void loadDailySummary());
if (dailySummaryFilter) dailySummaryFilter.addEventListener('input', () => renderDailySummaryTable());
if (btnDailySummaryCsv) btnDailySummaryCsv.addEventListener('click', () => exportDailySummaryCsv());
if (btnDailySummaryPrint) {
  btnDailySummaryPrint.addEventListener('click', () => exportDailySummaryPdf());
}
if (btnTankLaborRefresh) btnTankLaborRefresh.addEventListener('click', () => void loadTankLaborReport());
if (btnTankLaborCsv) btnTankLaborCsv.addEventListener('click', () => exportTankLaborCsv());
if (btnTankLaborPdf) btnTankLaborPdf.addEventListener('click', () => exportTankLaborPdf());
if (btnTankLaborThisWeek) {
  btnTankLaborThisWeek.addEventListener('click', () => {
    const b = weekBoundsLocalSun();
    setTankLaborRange(b.start, b.end);
    void loadTankLaborReport();
  });
}
if (btnTankLaborThisMonth) {
  btnTankLaborThisMonth.addEventListener('click', () => {
    const b = monthBoundsLocal();
    setTankLaborRange(b.start, b.end);
    void loadTankLaborReport();
  });
}
if (btnTankLaborLastMonth) {
  btnTankLaborLastMonth.addEventListener('click', () => {
    const d = new Date();
    const b = monthBoundsLocal(new Date(d.getFullYear(), d.getMonth() - 1, 1));
    setTankLaborRange(b.start, b.end);
    void loadTankLaborReport();
  });
}
if (tankLaborStart) tankLaborStart.addEventListener('change', () => void loadTankLaborReport());
if (tankLaborEnd) tankLaborEnd.addEventListener('change', () => void loadTankLaborReport());
async function exportProductionPlanningPieceCsv() {
  const start = planningExportStart && planningExportStart.value ? planningExportStart.value : todayLocalDateInput();
  const end = planningExportEnd && planningExportEnd.value ? planningExportEnd.value : start;
  if (planningExportStart && !planningExportStart.value) planningExportStart.value = start;
  if (planningExportEnd && !planningExportEnd.value) planningExportEnd.value = end;
  const setPieceHint = (message, isError) => {
    if (!planningPieceExportHint) return;
    planningPieceExportHint.textContent = message || '';
    planningPieceExportHint.classList.remove('is-error');
    if (isError) planningPieceExportHint.classList.add('is-error');
  };
  if (end < start) {
    setPieceHint('End date must be greater than or equal to start date.', true);
    return;
  }
  if (btnPlanningPieceExportCsv) {
    btnPlanningPieceExportCsv.disabled = true;
    btnPlanningPieceExportCsv.textContent = 'Exporting…';
  }
  setPieceHint('Preparing FAB piece CSV export…');
  try {
    const url = `/api/manager/production-planning-piece-export.csv?start=${encodeURIComponent(
      start
    )}&end=${encodeURIComponent(end)}&scope=date_range`;
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) {
      let message = 'Could not export FAB Piece Details CSV.';
      try {
        const data = await res.json();
        if (data && data.message) message = String(data.message);
      } catch (_err) {
        // keep fallback
      }
      throw new Error(message);
    }
    const blob = await res.blob();
    const filename = `production-planning-pieces-${end || start}.csv`;
    const csvText = await blob.text();
    const dataLines = csvText.split(/\r?\n/).filter((line) => line.trim() !== '');
    const href = URL.createObjectURL(new Blob([csvText], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(href);
    if (dataLines.length <= 1) {
      setPieceHint(`No piece rows for the selected range. Exported ${filename}`);
    } else {
      setPieceHint(`Exported ${filename}`);
    }
  } catch (err) {
    setPieceHint((err && err.message) || 'Could not export FAB Piece Details CSV.', true);
  } finally {
    if (btnPlanningPieceExportCsv) {
      btnPlanningPieceExportCsv.disabled = false;
      btnPlanningPieceExportCsv.textContent = 'Export FAB Piece Details CSV';
    }
  }
}

async function exportProductionPlanningPauseCsv() {
  const start = planningExportStart && planningExportStart.value ? planningExportStart.value : todayLocalDateInput();
  const end = planningExportEnd && planningExportEnd.value ? planningExportEnd.value : start;
  if (planningExportStart && !planningExportStart.value) planningExportStart.value = start;
  if (planningExportEnd && !planningExportEnd.value) planningExportEnd.value = end;
  const setPauseHint = (message, isError) => {
    if (!planningPauseExportHint) return;
    planningPauseExportHint.textContent = message || '';
    planningPauseExportHint.classList.remove('is-error');
    if (isError) planningPauseExportHint.classList.add('is-error');
  };
  if (end < start) {
    setPauseHint('End date must be greater than or equal to start date.', true);
    return;
  }
  if (btnPlanningPauseExportCsv) {
    btnPlanningPauseExportCsv.disabled = true;
    btnPlanningPauseExportCsv.textContent = 'Exporting…';
  }
  setPauseHint('Preparing pause details CSV export…');
  try {
    const url = `/api/manager/production-planning-pause-export.csv?start=${encodeURIComponent(
      start
    )}&end=${encodeURIComponent(end)}&scope=date_range`;
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) {
      let message = 'Could not export Pause Details CSV.';
      try {
        const data = await res.json();
        if (data && data.message) message = String(data.message);
      } catch (_err) {
        // keep fallback
      }
      throw new Error(message);
    }
    const blob = await res.blob();
    const filename = `production-planning-pauses-${end || start}.csv`;
    const csvText = await blob.text();
    const dataLines = csvText.split(/\r?\n/).filter((line) => line.trim() !== '');
    const href = URL.createObjectURL(new Blob([csvText], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(href);
    if (dataLines.length <= 1) {
      setPauseHint(`No pause rows for the selected range. Exported ${filename}`);
    } else {
      setPauseHint(`Exported ${filename}`);
    }
  } catch (err) {
    setPauseHint((err && err.message) || 'Could not export Pause Details CSV.', true);
  } finally {
    if (btnPlanningPauseExportCsv) {
      btnPlanningPauseExportCsv.disabled = false;
      btnPlanningPauseExportCsv.textContent = 'Export Pause Details CSV';
    }
  }
}

async function exportProductionPlanningReworkCsv(kind) {
  const summary = kind === 'summary';
  const start = planningExportStart && planningExportStart.value ? planningExportStart.value : todayLocalDateInput();
  const end = planningExportEnd && planningExportEnd.value ? planningExportEnd.value : start;
  if (planningExportStart && !planningExportStart.value) planningExportStart.value = start;
  if (planningExportEnd && !planningExportEnd.value) planningExportEnd.value = end;
  const button = summary ? btnPlanningReworkSummaryCsv : btnPlanningReworkExportCsv;
  const idleLabel = summary ? 'Export Unique Rework Labor CSV' : 'Export Worker Rework Labor CSV';
  const setReworkHint = (message, isError) => {
    if (!planningReworkExportHint) return;
    planningReworkExportHint.textContent = message || '';
    planningReworkExportHint.classList.remove('is-error');
    if (isError) planningReworkExportHint.classList.add('is-error');
  };
  if (end < start) {
    setReworkHint('End date must be greater than or equal to start date.', true);
    return;
  }
  if (button) {
    button.disabled = true;
    button.textContent = 'Exporting…';
  }
  setReworkHint(summary ? 'Preparing unique rework labor summary…' : 'Preparing worker rework labor CSV export…');
  try {
    const path = summary
      ? '/api/manager/production-planning-rework-summary.csv'
      : '/api/manager/production-planning-rework-export.csv';
    const url = `${path}?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}&scope=date_range`;
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) {
      let message = summary ? 'Could not export unique rework labor CSV.' : 'Could not export Worker Rework Labor CSV.';
      try {
        const data = await res.json();
        if (data && data.message) message = String(data.message);
      } catch (_err) {
        // keep fallback
      }
      throw new Error(message);
    }
    const blob = await res.blob();
    const filename = summary
      ? `production-planning-rework-summary-${end || start}.csv`
      : `production-planning-rework-${end || start}.csv`;
    const csvText = await blob.text();
    const dataLines = csvText.split(/\r?\n/).filter((line) => line.trim() !== '');
    const href = URL.createObjectURL(new Blob([csvText], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(href);
    if (dataLines.length <= 1) {
      setReworkHint(`No recorded worker correction labor for the selected range. Exported ${filename}`);
    } else {
      setReworkHint(`Exported ${filename}`);
    }
  } catch (err) {
    setReworkHint((err && err.message) || 'Could not export Worker Rework Labor CSV.', true);
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = idleLabel;
    }
  }
}

if (btnPlanningCombinedExportCsv) {
  btnPlanningCombinedExportCsv.addEventListener('click', () => void exportProductionPlanningCombinedCsv());
}
if (btnPlanningExportCsv) btnPlanningExportCsv.addEventListener('click', () => void exportProductionPlanningCsv());
if (btnPlanningPauseExportCsv) btnPlanningPauseExportCsv.addEventListener('click', () => void exportProductionPlanningPauseCsv());
if (btnPlanningPieceExportCsv) btnPlanningPieceExportCsv.addEventListener('click', () => void exportProductionPlanningPieceCsv());
if (btnPlanningReworkExportCsv) btnPlanningReworkExportCsv.addEventListener('click', () => void exportProductionPlanningReworkCsv('events'));
if (btnPlanningReworkSummaryCsv) btnPlanningReworkSummaryCsv.addEventListener('click', () => void exportProductionPlanningReworkCsv('summary'));
if (btnPlanningExportThisWeek) {
  btnPlanningExportThisWeek.addEventListener('click', () => {
    const b = weekBoundsLocalSun();
    setPlanningExportRange(b.start, b.end);
    setPlanningExportHint('');
  });
}
if (btnPlanningExportThisMonth) {
  btnPlanningExportThisMonth.addEventListener('click', () => {
    const b = monthBoundsLocal();
    setPlanningExportRange(b.start, b.end);
    setPlanningExportHint('');
  });
}
if (btnPlanningExportLastMonth) {
  btnPlanningExportLastMonth.addEventListener('click', () => {
    const d = new Date();
    const b = monthBoundsLocal(new Date(d.getFullYear(), d.getMonth() - 1, 1));
    setPlanningExportRange(b.start, b.end);
    setPlanningExportHint('');
  });
}
if (planningExportStart) planningExportStart.addEventListener('change', () => setPlanningExportHint(''));
if (planningExportEnd) planningExportEnd.addEventListener('change', () => setPlanningExportHint(''));

/* ---- Automatic Production Planning Export settings (Phase 4.3) ---- */
const autoExportSection = document.getElementById('planningAutoExportSection');
const autoExportHint = document.getElementById('autoExportHint');
const autoExportPreviewOut = document.getElementById('autoExportPreviewOut');
const autoExportDirty = { value: false };
let autoExportSnapshot = null;

function setAutoExportHint(msg, kind) {
  if (!autoExportHint) return;
  autoExportHint.textContent = msg || '';
  autoExportHint.style.color = kind === 'error' ? '#b91c1c' : kind === 'ok' ? '#166534' : '';
}

function hhmmFromInput(v) {
  const s = String(v || '').trim();
  if (/^\d{2}:\d{2}$/.test(s)) return s;
  if (/^\d{2}:\d{2}:\d{2}$/.test(s)) return s.slice(0, 5);
  return s;
}

function formatJobSpan(job) {
  if (!job || job === 'unavailable') return 'unavailable';
  if (typeof job === 'string') return job;
  const when = job.finished_at || job.started_at || '—';
  return `${job.status || '—'} @ ${when}${job.job_id ? ` (${job.job_id})` : ''}`;
}

function markAutoExportDirty() {
  autoExportDirty.value = true;
}

function renderAutoExportPackageContents(format) {
  const el = (id) => document.getElementById(id);
  const fmt = format === 'detailed_csv_package' ? 'detailed_csv_package' : 'combined_csv';
  if (el('autoExportPackageDescription')) {
    el('autoExportPackageDescription').textContent =
      fmt === 'detailed_csv_package'
        ? 'Five detailed CSV files for event-level analysis. Same eligible tank population.'
        : 'Combined CSV includes all five report areas in one file (one row per tank).';
  }
  const list = el('autoExportPackageList');
  if (!list) return;
  if (fmt === 'detailed_csv_package') {
    list.innerHTML = [
      'Tank Production Planning (40 cols)',
      'FAB Piece Details (19 cols)',
      'Production Pause Details (21 cols)',
      'Worker Rework Details (23 cols)',
      'Unique Rework Labor (7 cols)',
    ]
      .map((t) => `<li>${t}</li>`)
      .join('');
  } else {
    list.innerHTML = '<li>Combined Production Planning (115 cols)</li>';
  }
}

function bindAutoExportDirtyWatchers() {
  [
    'autoExportRequestedEnabled',
    'autoExportDailyEnabled',
    'autoExportWeeklyEnabled',
    'autoExportDailyTime',
    'autoExportWeeklyTime',
    'autoExportWeeklyDay',
    'autoExportTimezone',
    'autoExportScope',
    'autoExportRecentDays',
    'autoExportWriteHistory',
    'autoExportWriteLatest',
    'autoExportFormat',
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', markAutoExportDirty);
    el.addEventListener('input', markAutoExportDirty);
  });
  const formatEl = document.getElementById('autoExportFormat');
  if (formatEl) {
    formatEl.addEventListener('change', () => {
      renderAutoExportPackageContents(formatEl.value);
    });
  }
}

function applyAutoExportSettingsToForm(data) {
  const req = (data && data.requested) || {};
  const el = (id) => document.getElementById(id);
  if (el('autoExportRequestedEnabled')) el('autoExportRequestedEnabled').checked = !!req.automatic_export_enabled;
  if (el('autoExportDailyEnabled')) el('autoExportDailyEnabled').checked = !!req.daily_export_enabled;
  if (el('autoExportWeeklyEnabled')) el('autoExportWeeklyEnabled').checked = !!req.weekly_export_enabled;
  if (el('autoExportDailyTime')) el('autoExportDailyTime').value = hhmmFromInput(req.daily_export_time || '23:00');
  if (el('autoExportWeeklyTime')) el('autoExportWeeklyTime').value = hhmmFromInput(req.weekly_export_time || '23:00');
  if (el('autoExportWeeklyDay')) el('autoExportWeeklyDay').value = req.weekly_day || 'Sunday';
  if (el('autoExportTimezone')) el('autoExportTimezone').value = req.timezone || 'America/Chicago';
  if (el('autoExportScope')) {
    const scope = req.export_scope || 'hybrid_snapshot';
    el('autoExportScope').value = ['active_snapshot', 'recently_completed', 'hybrid_snapshot'].includes(scope)
      ? scope
      : 'hybrid_snapshot';
  }
  if (el('autoExportRecentDays')) el('autoExportRecentDays').value = String(req.recent_completed_days != null ? req.recent_completed_days : 30);
  if (el('autoExportWriteHistory')) el('autoExportWriteHistory').checked = req.dated_file_enabled !== false;
  if (el('autoExportWriteLatest')) el('autoExportWriteLatest').checked = req.latest_file_enabled !== false;
  if (el('autoExportFormat')) {
    const fmt = req.export_format === 'detailed_csv_package' ? 'detailed_csv_package' : 'combined_csv';
    el('autoExportFormat').value = fmt;
  }

  const status = data.automation_status || {};
  if (el('autoExportStatusLabel')) {
    el('autoExportStatusLabel').textContent = status.label || status.code || 'Unknown';
  }
  if (el('autoExportStatusDetail')) {
    const eff = data.effective && data.effective.automatic_export_enabled ? 'effective: enabled' : 'effective: disabled';
    const reasons = status.reasons && status.reasons.length ? ` (${status.reasons.join(', ')})` : '';
    el('autoExportStatusDetail').textContent = `Requested: ${req.automatic_export_enabled ? 'on' : 'off'} · ${eff}${reasons}`;
  }
  const sp = data.sharepoint_connection || {};
  if (el('autoExportSharePointStatus')) {
    el('autoExportSharePointStatus').textContent = `${sp.label || sp.code || 'Unknown'}${sp.mode === 'mock' ? ' (mock — not live)' : ''}`;
  }
  const dest = data.destination_display || {};
  if (el('autoExportDestinationDisplay')) {
    el('autoExportDestinationDisplay').textContent = `${dest.provider || 'local'}${dest.folder_path ? ` · ${dest.folder_path}` : ''}`;
  }
  if (Array.isArray(data.package_contents) && data.package_contents.length) {
    if (el('autoExportPackageDescription')) {
      el('autoExportPackageDescription').textContent =
        data.package_description ||
        (req.export_format === 'detailed_csv_package'
          ? 'Five detailed CSV files for event-level analysis.'
          : 'Combined CSV includes all five report areas in one file (one row per tank).');
    }
    const list = el('autoExportPackageList');
    if (list) {
      list.innerHTML = data.package_contents
        .map((f) => `<li>${escapeHtml(f.label || f.filename)} (${Number(f.columns) || '?'} cols)</li>`)
        .join('');
    }
  } else {
    renderAutoExportPackageContents(req.export_format);
  }
  const persistenceUnavailable = !!(data.persistence && data.persistence.available === false);
  [
    'btnAutoExportSave',
    'btnAutoExportPreview',
    'btnAutoExportValidateConnection',
    'btnAutoExportRun',
    'autoExportRequestedEnabled',
    'autoExportDailyEnabled',
    'autoExportWeeklyEnabled',
    'autoExportDailyTime',
    'autoExportWeeklyTime',
    'autoExportWeeklyDay',
    'autoExportTimezone',
    'autoExportScope',
    'autoExportRecentDays',
    'autoExportWriteHistory',
    'autoExportWriteLatest',
    'autoExportFormat',
  ].forEach((id) => {
    const control = el(id);
    if (control) control.disabled = persistenceUnavailable;
  });
  autoExportDirty.value = false;
  autoExportSnapshot = data;
}

async function loadAutoExportStatus() {
  if (!autoExportSection) return;
  const { res, data } = await apiJson('/api/manager/production-planning-export/status');
  if (!res.ok || !data.ok) {
    const msg = (data && data.message) || 'Could not load export status.';
    setAutoExportHint(msg, 'error');
    markAutoExportDashboardUnavailable(msg);
    return;
  }
  const el = (id) => document.getElementById(id);
  if (el('autoExportActivationMode')) {
    const mode = data.activation_mode || (data.automation_status && data.automation_status.code) || 'unavailable';
    el('autoExportActivationMode').textContent = String(mode);
  }
  if (el('autoExportRequestedStatus') && data.automation_status) {
    el('autoExportRequestedStatus').textContent = data.requested && data.requested.automatic_export_enabled ? 'on' : 'off';
  }
  if (el('autoExportEffectiveStatus') && data.automation_status) {
    el('autoExportEffectiveStatus').textContent = data.automation_status.label || data.automation_status.code;
  }
  if (el('autoExportMonDestination') && data.destination_display) {
    el('autoExportMonDestination').textContent = `${data.destination_display.provider || 'local'}${
      data.destination_display.folder_path ? ` · ${data.destination_display.folder_path}` : ''
    }`;
  }
  if (el('autoExportMonFormat')) {
    el('autoExportMonFormat').textContent = String(
      data.export_format || (data.requested && data.requested.export_format) || 'unavailable'
    );
  }
  if (el('autoExportNextDaily')) el('autoExportNextDaily').textContent = String(data.next_daily || (data.schedule && data.schedule.next_daily) || 'Not scheduled');
  if (el('autoExportNextWeekly')) el('autoExportNextWeekly').textContent = String(data.next_weekly || (data.schedule && data.schedule.next_weekly) || 'Not scheduled');
  if (el('autoExportNextScheduled')) el('autoExportNextScheduled').textContent = String(data.next_scheduled || 'Not scheduled');
  if (el('autoExportLastAttempted')) el('autoExportLastAttempted').textContent = formatJobSpan(data.last_attempted_export);
  if (el('autoExportLastSuccess')) el('autoExportLastSuccess').textContent = formatJobSpan(data.last_successful_export);
  if (el('autoExportLastFailed')) el('autoExportLastFailed').textContent = formatJobSpan(data.last_failed_export);
  if (el('autoExportLastScheduledSuccess')) {
    el('autoExportLastScheduledSuccess').textContent = formatJobSpan(data.last_successful_scheduled_export);
  }
  if (el('autoExportLastScheduledFailed')) {
    el('autoExportLastScheduledFailed').textContent = formatJobSpan(data.last_failed_scheduled_export);
  }
  if (el('autoExportNextRetry')) {
    el('autoExportNextRetry').textContent = data.next_eligible_retry
      ? String(data.next_eligible_retry)
      : 'None';
  }
  if (el('autoExportConsecutiveFailures')) {
    el('autoExportConsecutiveFailures').textContent = String(
      data.consecutive_failure_count != null ? data.consecutive_failure_count : 0
    );
  }
  if (el('autoExportLatestPackage')) el('autoExportLatestPackage').textContent = String(data.latest_package_status || 'unavailable');
  if (el('autoExportCounts')) {
    const fmt = data.export_format || (data.requested && data.requested.export_format) || '';
    el('autoExportCounts').textContent = `format ${fmt || '—'} · files ${data.exported_file_count} · tanks ${data.eligible_tank_count}`;
  }
  if (el('autoExportLastError')) el('autoExportLastError').textContent = String(data.last_sanitized_error || 'unavailable');
  if (el('autoExportScheduleNote') && data.schedule) {
    const d = data.schedule.daily || {};
    const w = data.schedule.weekly || {};
    el('autoExportScheduleNote').textContent = [
      data.schedule.note || '',
      d.hypothetical_next ? `Daily would run: ${d.hypothetical_next}` : '',
      w.hypothetical_next ? `Weekly would run: ${w.hypothetical_next}` : '',
    ]
      .filter(Boolean)
      .join(' ');
  }
  if (el('autoExportStatusLabel') && data.automation_status) {
    el('autoExportStatusLabel').textContent = data.automation_status.label || data.automation_status.code;
  }
  if (el('autoExportSharePointStatus') && data.sharepoint_connection) {
    const sp = data.sharepoint_connection;
    el('autoExportSharePointStatus').textContent = `${sp.label || sp.code}${sp.mode === 'mock' ? ' (mock — not live)' : ''}`;
  }

  // Health endpoint (Phase 4.5)
  try {
    const healthRes = await apiJson('/api/manager/production-planning-export/health');
    if (healthRes.res.ok && healthRes.data && healthRes.data.ok && healthRes.data.health) {
      const h = healthRes.data.health;
      if (el('autoExportHealthBadge')) {
        el('autoExportHealthBadge').textContent = `${h.code}${h.reason ? ` — ${h.reason}` : ''}`;
      }
      if (el('autoExportHealthNote')) {
        el('autoExportHealthNote').textContent = healthRes.data.note || '';
      }
      if (el('autoExportNextRetry') && healthRes.data.next_eligible_retry) {
        el('autoExportNextRetry').textContent = String(healthRes.data.next_eligible_retry);
      }
      if (el('autoExportConsecutiveFailures') && healthRes.data.consecutive_failures != null) {
        el('autoExportConsecutiveFailures').textContent = String(healthRes.data.consecutive_failures);
      }
    }
  } catch (_e) {
    /* health is optional enrichment */
  }
}

const autoExportHistoryState = { offset: 0, limit: 15, total: 0 };

function statusBadgeHtml(statusDisplay) {
  const s = String(statusDisplay || '').toUpperCase();
  let color = '#64748b';
  if (s === 'SUCCESS') color = '#166534';
  else if (s === 'FAILED' || s === 'ERROR') color = '#b91c1c';
  else if (s === 'PARTIAL' || s === 'WARNING' || s === 'RETRYING') color = '#b45309';
  else if (s === 'SKIPPED') color = '#475569';
  return `<span style="color:${color};font-weight:600">${escapeHtml(s || '—')}</span>`;
}

async function loadAutoExportHistory() {
  if (!autoExportSection || !document.getElementById('autoExportHistoryBody')) return;
  const status = (document.getElementById('autoExportHistStatus') || {}).value || '';
  const trigger = (document.getElementById('autoExportHistTrigger') || {}).value || '';
  const format = (document.getElementById('autoExportHistFormat') || {}).value || '';
  const dest = (document.getElementById('autoExportHistDest') || {}).value || '';
  const qs = new URLSearchParams({
    limit: String(autoExportHistoryState.limit),
    offset: String(autoExportHistoryState.offset),
  });
  if (status) qs.set('status', status);
  if (trigger) qs.set('trigger', trigger);
  if (format) qs.set('format', format);
  if (dest) qs.set('destination', dest);
  const { res, data } = await apiJson(`/api/manager/production-planning-export/jobs?${qs.toString()}`);
  const body = document.getElementById('autoExportHistoryBody');
  if (!res.ok || !data.ok) {
    if (body) {
      body.innerHTML = `<tr><td colspan="10" class="muted">${escapeHtml(
        (data && data.message) || 'Export history is unavailable until persistent storage is configured.'
      )}</td></tr>`;
    }
    return;
  }
  autoExportHistoryState.total = data.total || 0;
  const page = Math.floor(autoExportHistoryState.offset / autoExportHistoryState.limit) + 1;
  const pageEl = document.getElementById('autoExportHistPage');
  if (pageEl) {
    pageEl.textContent = `Page ${page} · ${data.total || 0} total`;
  }
  if (data.history_available === false) {
    body.innerHTML =
      '<tr><td colspan="10" class="muted">Export history is unavailable until persistent storage is configured.</td></tr>';
    return;
  }
  if (!data.jobs || !data.jobs.length) {
    body.innerHTML = '<tr><td colspan="10" class="muted">No export executions yet.</td></tr>';
    return;
  }
  body.innerHTML = data.jobs
    .map((j) => {
      const when = j.finished_at || j.started_at || j.created_at || '—';
      const dur = j.duration_ms != null ? `${Math.round(j.duration_ms / 1000)}s` : '—';
      const actions = [
        `<button type="button" class="btn btn-sm" data-ppe-detail="${escapeHtml(j.job_id)}">Details</button>`,
      ];
      if (j.can_retry) {
        actions.push(
          `<button type="button" class="btn btn-sm" data-ppe-retry="${escapeHtml(j.job_id)}">${
            j.can_recover_partial ? 'Recover' : 'Retry'
          }</button>`
        );
      }
      if (j.download_available) {
        actions.push(
          `<a class="btn btn-sm" href="/api/manager/production-planning-export/jobs/${encodeURIComponent(
            j.job_id
          )}/download">Download</a>`
        );
      }
      return `<tr>
        <td>${escapeHtml(String(when).replace('T', ' ').slice(0, 19))}</td>
        <td>${escapeHtml(j.trigger || '—')}</td>
        <td>${escapeHtml(j.export_format || '—')}</td>
        <td>${escapeHtml(j.destination_provider || '—')}</td>
        <td>${statusBadgeHtml(j.status_display || j.status)}</td>
        <td>${j.tank_count != null ? j.tank_count : '—'}</td>
        <td>${j.file_count != null ? j.file_count : '—'}</td>
        <td>${dur}</td>
        <td>${j.attempt_count != null ? j.attempt_count : '—'}</td>
        <td style="white-space:nowrap">${actions.join(' ')}</td>
      </tr>`;
    })
    .join('');
}

async function showAutoExportExecutionDetail(jobId) {
  const panel = document.getElementById('autoExportHistoryDetail');
  if (!panel) return;
  panel.style.display = 'block';
  panel.textContent = 'Loading details…';
  const { res, data } = await apiJson(
    `/api/manager/production-planning-export/jobs/${encodeURIComponent(jobId)}`
  );
  if (!res.ok || !data.ok) {
    panel.textContent = (data && data.message) || 'Could not load execution details.';
    return;
  }
  const ex = data.execution || {};
  const lines = [
    `Execution: ${ex.job_id}`,
    `Trigger: ${ex.trigger} · Format: ${ex.export_format} · Dest: ${ex.destination_provider}`,
    `Status: ${ex.status_display || ex.status} · Delivery: ${ex.delivery_status} · Verified: ${ex.publication_verified}`,
    `Scheduled local: ${ex.scheduled_local || '—'}`,
    `Started: ${ex.started_at || '—'} · Finished: ${ex.finished_at || '—'}`,
    `Snapshot as_of: ${ex.snapshot_as_of || '—'}`,
    `Tanks: ${ex.tank_count != null ? ex.tank_count : '—'} · Files: ${ex.file_count != null ? ex.file_count : '—'} · Attempts: ${ex.attempt_count}`,
    `Occurrence: ${ex.scheduled_occurrence_id || '—'}`,
    `Recovered from: ${ex.recovered_from_job_id || '—'}`,
    ex.error_code ? `Error: [${ex.error_code} / ${ex.error_category}] ${ex.error_message || ''}` : 'Error: none',
    ex.recommended_next_action ? `Next action: ${ex.recommended_next_action}` : '',
    Array.isArray(ex.file_hashes) && ex.file_hashes.length
      ? `Files:\n${ex.file_hashes.map((f) => `  - ${f.filename} sha256=${(f.sha256 || '').slice(0, 16)}…`).join('\n')}`
      : '',
  ].filter(Boolean);
  panel.textContent = lines.join('\n');
}

async function retryAutoExportExecution(jobId, recoverPartial) {
  const label = recoverPartial ? 'Recover partial export' : 'Retry failed export';
  if (!window.confirm(`${label} for ${jobId}?\n\nCreates a new linked execution. Snapshot time will be the recovery run time.`)) {
    return;
  }
  setAutoExportHint(`${label}…`);
  const { res, data } = await apiJson(
    `/api/manager/production-planning-export/jobs/${encodeURIComponent(jobId)}/retry`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recoverPartial: !!recoverPartial }),
    }
  );
  if (!res.ok || !data.ok) {
    setAutoExportHint((data && data.message) || 'Retry failed.', 'error');
    return;
  }
  setAutoExportHint(data.message || 'Recovery completed.', 'ok');
  await loadAutoExportStatus();
  await loadAutoExportHistory();
}

function markAutoExportDashboardUnavailable(message) {
  const el = (id) => document.getElementById(id);
  if (el('autoExportStatusLabel')) el('autoExportStatusLabel').textContent = 'Disabled';
  if (el('autoExportStatusDetail')) {
    el('autoExportStatusDetail').textContent = message || 'Persistent settings: Not configured';
  }
  if (el('autoExportSharePointStatus')) el('autoExportSharePointStatus').textContent = 'Not configured';
  if (el('autoExportHealthBadge')) el('autoExportHealthBadge').textContent = 'unavailable';
  if (el('autoExportEffectiveStatus')) el('autoExportEffectiveStatus').textContent = 'Disabled';
  if (el('autoExportActivationMode')) el('autoExportActivationMode').textContent = 'disabled';
  const body = document.getElementById('autoExportHistoryBody');
  if (body) {
    body.innerHTML =
      '<tr><td colspan="10" class="muted">Export history is unavailable until persistent storage is configured.</td></tr>';
  }
}

async function loadAutoExportSettings() {
  if (!autoExportSection) return;
  setAutoExportHint('Loading settings…');
  const { res, data } = await apiJson('/api/manager/production-planning-export/settings');
  if (!res.ok || !data.ok) {
    const msg = (data && data.message) || 'Could not load automatic export settings.';
    setAutoExportHint(msg, 'error');
    markAutoExportDashboardUnavailable(msg);
    return;
  }
  applyAutoExportSettingsToForm(data);
  await loadAutoExportStatus();
  await loadAutoExportHistory();
  const persistenceUnavailable = !!(data.persistence && data.persistence.available === false);
  setAutoExportHint(
    persistenceUnavailable
      ? data.persistence.note || 'Persistent settings: Not configured'
      : data.persistence && data.persistence.note
        ? `Loaded. ${data.persistence.note}`
        : 'Settings loaded. Effective automation remains disabled until deployment gates are enabled.',
    persistenceUnavailable ? undefined : 'ok'
  );
}

function collectAutoExportSettingsPayload() {
  const el = (id) => document.getElementById(id);
  return {
    automatic_export_enabled: !!(el('autoExportRequestedEnabled') && el('autoExportRequestedEnabled').checked),
    daily_export_enabled: !!(el('autoExportDailyEnabled') && el('autoExportDailyEnabled').checked),
    weekly_export_enabled: !!(el('autoExportWeeklyEnabled') && el('autoExportWeeklyEnabled').checked),
    daily_export_time: hhmmFromInput(el('autoExportDailyTime') && el('autoExportDailyTime').value),
    weekly_export_time: hhmmFromInput(el('autoExportWeeklyTime') && el('autoExportWeeklyTime').value),
    weekly_day: (el('autoExportWeeklyDay') && el('autoExportWeeklyDay').value) || 'Sunday',
    timezone: (el('autoExportTimezone') && el('autoExportTimezone').value) || 'America/Chicago',
    export_scope: (el('autoExportScope') && el('autoExportScope').value) || 'hybrid_snapshot',
    recent_completed_days: Number(el('autoExportRecentDays') && el('autoExportRecentDays').value),
    dated_file_enabled: !!(el('autoExportWriteHistory') && el('autoExportWriteHistory').checked),
    latest_file_enabled: !!(el('autoExportWriteLatest') && el('autoExportWriteLatest').checked),
    export_format: (el('autoExportFormat') && el('autoExportFormat').value) || 'combined_csv',
  };
}

async function saveAutoExportSettings() {
  const payload = collectAutoExportSettingsPayload();
  setAutoExportHint('Saving…');
  const { res, data } = await apiJson('/api/manager/production-planning-export/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok || !data.ok) {
    setAutoExportHint((data && data.message) || 'Save failed. Settings were not saved.', 'error');
    return;
  }
  applyAutoExportSettingsToForm(data);
  await loadAutoExportStatus();
  setAutoExportHint('Settings saved. Requested automation does not enable the scheduler.', 'ok');
}

async function previewAutoExport() {
  setAutoExportHint('Generating read-only preview…');
  if (autoExportPreviewOut) autoExportPreviewOut.textContent = '';
  const { res, data } = await apiJson('/api/manager/production-planning-export/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      scope: (document.getElementById('autoExportScope') && document.getElementById('autoExportScope').value) || 'hybrid_snapshot',
      export_format:
        (document.getElementById('autoExportFormat') && document.getElementById('autoExportFormat').value) ||
        'combined_csv',
    }),
  });
  if (!res.ok || !data.ok) {
    setAutoExportHint((data && data.message) || 'Preview failed.', 'error');
    return;
  }
  const lines = [
    `Export format: ${data.export_format || '—'}`,
    `Customer-facing files: ${data.customer_facing_file_count != null ? data.customer_facing_file_count : (data.files || []).length}`,
    `Eligible tanks: ${data.eligible_tank_count}`,
    `Snapshot verified: ${data.snapshot_verified}`,
    `Uploaded: ${data.uploaded} · History published: ${data.history_published} · Latest replaced: ${data.latest_replaced}`,
    ...(data.files || []).map((f) => `${f.filename}: ${f.row_count} rows / ${f.column_count} cols / ${f.bytes} bytes`),
  ];
  if (autoExportPreviewOut) autoExportPreviewOut.textContent = lines.join('\n');
  setAutoExportHint('Preview complete (read-only; nothing uploaded).', 'ok');
}

async function validateAutoExportConnection() {
  setAutoExportHint('Validating connection (read-only)…');
  const { res, data } = await apiJson('/api/manager/production-planning-export/validate-connection', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ forceMock: true, asSharePoint: true }),
  });
  if (!res.ok || !data.ok) {
    setAutoExportHint((data && data.message) || 'Connection validation failed.', 'error');
    return;
  }
  setAutoExportHint(data.message || 'Connection validated.', 'ok');
  await loadAutoExportSettings();
}

async function runAutoExportNow() {
  if (autoExportDirty.value) {
    const proceed = window.confirm('You have unsaved settings changes. Run with the last saved settings?');
    if (!proceed) return;
  }
  const fmt =
    (document.getElementById('autoExportFormat') && document.getElementById('autoExportFormat').value) ||
    'combined_csv';
  const confirmed = window.confirm(
    `Run the Production Planning export now (${fmt === 'detailed_csv_package' ? '5-file package' : 'combined CSV'})?\n\nThis uses the local/mock destination only in this phase and will not bypass live SharePoint gates.`
  );
  if (!confirmed) return;
  setAutoExportHint('Running export…');
  const { res, data } = await apiJson('/api/manager/production-planning-export/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirmed: true }),
  });
  if (!res.ok || !data.ok) {
    setAutoExportHint((data && data.message) || 'Run Export Now failed.', 'error');
    return;
  }
  setAutoExportHint(`Export finished: ${(data.result && data.result.status) || 'ok'}`, 'ok');
  await loadAutoExportStatus();
  await loadAutoExportHistory();
}

const btnAutoExportRefresh = document.getElementById('btnAutoExportRefresh');
const btnAutoExportSave = document.getElementById('btnAutoExportSave');
const btnAutoExportPreview = document.getElementById('btnAutoExportPreview');
const btnAutoExportValidateConnection = document.getElementById('btnAutoExportValidateConnection');
const btnAutoExportRun = document.getElementById('btnAutoExportRun');
if (btnAutoExportRefresh) btnAutoExportRefresh.addEventListener('click', () => void loadAutoExportSettings());
if (btnAutoExportSave) btnAutoExportSave.addEventListener('click', () => void saveAutoExportSettings());
if (btnAutoExportPreview) btnAutoExportPreview.addEventListener('click', () => void previewAutoExport());
if (btnAutoExportValidateConnection) {
  btnAutoExportValidateConnection.addEventListener('click', () => void validateAutoExportConnection());
}
if (btnAutoExportRun) btnAutoExportRun.addEventListener('click', () => void runAutoExportNow());
const btnAutoExportHistoryRefresh = document.getElementById('btnAutoExportHistoryRefresh');
if (btnAutoExportHistoryRefresh) {
  btnAutoExportHistoryRefresh.addEventListener('click', () => void loadAutoExportHistory());
}
['autoExportHistStatus', 'autoExportHistTrigger', 'autoExportHistFormat', 'autoExportHistDest'].forEach((id) => {
  const node = document.getElementById(id);
  if (node) {
    node.addEventListener('change', () => {
      autoExportHistoryState.offset = 0;
      void loadAutoExportHistory();
    });
  }
});
const btnAutoExportHistPrev = document.getElementById('btnAutoExportHistPrev');
const btnAutoExportHistNext = document.getElementById('btnAutoExportHistNext');
if (btnAutoExportHistPrev) {
  btnAutoExportHistPrev.addEventListener('click', () => {
    autoExportHistoryState.offset = Math.max(0, autoExportHistoryState.offset - autoExportHistoryState.limit);
    void loadAutoExportHistory();
  });
}
if (btnAutoExportHistNext) {
  btnAutoExportHistNext.addEventListener('click', () => {
    if (autoExportHistoryState.offset + autoExportHistoryState.limit < autoExportHistoryState.total) {
      autoExportHistoryState.offset += autoExportHistoryState.limit;
      void loadAutoExportHistory();
    }
  });
}
const autoExportHistoryBody = document.getElementById('autoExportHistoryBody');
if (autoExportHistoryBody) {
  autoExportHistoryBody.addEventListener('click', (event) => {
    const detail = event.target.closest('[data-ppe-detail]');
    if (detail) {
      void showAutoExportExecutionDetail(detail.getAttribute('data-ppe-detail'));
      return;
    }
    const retry = event.target.closest('[data-ppe-retry]');
    if (retry) {
      const id = retry.getAttribute('data-ppe-retry');
      const recover = /recover/i.test(retry.textContent || '');
      void retryAutoExportExecution(id, recover);
    }
  });
}
bindAutoExportDirtyWatchers();

if (tankLaborBody) {
  tankLaborBody.addEventListener('click', (event) => {
    const toggle = event.target.closest('[data-labor-toggle]');
    if (toggle) {
      toggleTankLaborDetail(toggle.getAttribute('data-labor-toggle'));
      return;
    }
    const openReport = event.target.closest('[data-open-tank-report]');
    if (openReport) void openTankReport(openReport.getAttribute('data-open-tank-report'));
  });
}
const dailySummaryTable = document.getElementById('dailySummaryTable');
if (dailySummaryTable) {
  dailySummaryTable.querySelectorAll('th[data-sort]').forEach((th) => {
    th.style.cursor = 'pointer';
    th.addEventListener('click', () => {
      const key = th.getAttribute('data-sort');
      if (dailySortKey === key) dailySortDir *= -1;
      else {
        dailySortKey = key;
        dailySortDir = 1;
      }
      renderDailySummaryTable();
    });
  });
}
if (btnNotesRefresh) btnNotesRefresh.addEventListener('click', () => void loadProductionNotes());

if (tankBody) tankBody.addEventListener('click', (e) => {
  const moreBtn = e.target.closest('[data-tank-more]');
  if (moreBtn) {
    e.preventDefault();
    e.stopPropagation();
    openTankActionsMenu(moreBtn);
    return;
  }
  const btn = e.target.closest('button[data-act]');
  if (!btn || !tankBody.contains(btn)) return;
  handleTankActionButton(btn);
});

document.addEventListener('click', (e) => {
  const menu = document.getElementById('tankActionsMenu');
  if (!menu || !menu.classList.contains('is-open')) return;
  if (e.target.closest('#tankActionsMenu')) {
    const btn = e.target.closest('button[data-act]');
    if (btn) handleTankActionButton(btn);
    return;
  }
  if (e.target.closest('[data-tank-more]')) return;
  closeTankActionsMenu();
});

window.addEventListener('resize', () => closeTankActionsMenu());
window.addEventListener(
  'scroll',
  () => {
    if (document.getElementById('tankActionsMenu')?.classList.contains('is-open')) closeTankActionsMenu();
  },
  true
);

if (btnCloseTankReport) btnCloseTankReport.addEventListener('click', closeTankReport);
if (btnPrintTankReport) {
  btnPrintTankReport.addEventListener('click', () => {
    if (!currentTankReportId) return;
    window.location.href = `/api/tanks/${currentTankReportId}/report.pdf`;
  });
}
if (btnExportTankReportCsv) {
  btnExportTankReportCsv.addEventListener('click', () => {
    if (!currentTankReportId) return;
    window.location.href = `/api/tanks/${currentTankReportId}/report.csv`;
  });
}
if (btnExportTankReportXlsx) {
  btnExportTankReportXlsx.addEventListener('click', () => {
    if (!currentTankReportId) return;
    window.location.href = `/api/tanks/${currentTankReportId}/report.xlsx`;
  });
}
if (tankReportBackdrop) {
  tankReportBackdrop.addEventListener('click', (e) => {
    if (e.target === tankReportBackdrop) closeTankReport();
  });
}

window.addEventListener('load', () => {
  if (planningExportStart && planningExportEnd) {
    const month = monthBoundsLocal();
    setPlanningExportRange(month.start, month.end);
  }
  void refreshAll();
  void refreshAuthUi();
  setInterval(() => void loadProductionNotes(), 30000);
  startManagerTankListPolling();
  if (window.ManagerSession) {
    window.ManagerSession.on('restored', () => {
      void refreshAll();
      void refreshAuthUi();
    });
    window.ManagerSession.on('retry', () => {
      void loadTanks({ silent: true });
      void loadDailySummary();
      void loadProductionNotes();
    });
  }
  try {
    const params = new URLSearchParams(window.location.search || '');
    const reportId = Number(params.get('tankReport'));
    if (Number.isInteger(reportId) && reportId > 0) {
      window.setTimeout(() => void openTankReport(reportId), 400);
    }
  } catch (_err) {
    /* ignore */
  }
});

if (logoutBtn) {
  logoutBtn.addEventListener('click', async () => {
    await apiJson('/api/auth/logout', { method: 'POST' });
    window.location.href = '/login';
  });
}

function wirePinShow(checkbox, input) {
  if (!checkbox || !input) return;
  checkbox.addEventListener('change', () => {
    input.type = checkbox.checked ? 'text' : 'password';
  });
}
wirePinShow(showOwnerPasswords, ownerCurrentPassword);
wirePinShow(showOwnerPasswords, ownerNewPassword);
wirePinShow(showOwnerPasswords, ownerConfirmPassword);
wirePinShow(showManagerResetPassword, managerResetPassword);
wirePinShow(showManagerResetPassword, managerResetConfirmPassword);

function escapePinHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function loadKioskPinMachines() {
  if (!kioskPinGrid) return;
  kioskPinGrid.innerHTML = '<p class="muted">Loading machines…</p>';
  const { res, data } = await apiJson('/api/manager/kiosk-pins');
  if (!res.ok || !data.ok) {
    kioskPinGrid.innerHTML = `<p class="muted">${escapePinHtml((data && data.message) || 'Could not load machines.')}</p>`;
    return;
  }
  const machines = Array.isArray(data.machines) ? data.machines : [];
  if (!machines.length) {
    kioskPinGrid.innerHTML = '<p class="muted">No active winding machines. Add one in Manage Machines.</p>';
    return;
  }
  kioskPinGrid.innerHTML = machines
    .map((m) => {
      const id = Number(m.id);
      const status = m.has_pin
        ? '<span class="muted" style="font-size:0.85rem;font-weight:700;">PIN configured</span>'
        : '<span class="muted" style="font-size:0.85rem;font-weight:700;color:#b45309;">No PIN set</span>';
      return `<article class="manager-subcard" data-machine-id="${id}">
        <h3 class="manager-subcard-title">${escapePinHtml(m.name)}</h3>
        <div class="field">
          <label for="pinMachine${id}">New PIN</label>
          <input id="pinMachine${id}" class="kiosk-pin-input" data-machine-id="${id}" type="password" inputmode="numeric" maxlength="6" placeholder="4-6 digit PIN" autocomplete="new-password" />
        </div>
        <label class="pw-inline manager-checkbox"><input class="kiosk-pin-show" type="checkbox" data-pin-input="pinMachine${id}" /> Show PIN</label>
        <div style="margin-top:8px">${status}</div>
      </article>`;
    })
    .join('');
  kioskPinGrid.querySelectorAll('.kiosk-pin-show').forEach((cb) => {
    const input = document.getElementById(cb.getAttribute('data-pin-input'));
    wirePinShow(cb, input);
  });
}

async function refreshAuthUi() {
  const { res, data } = await apiJson('/api/auth/manager-session');
  currentAuthUser = res.ok && data && data.user ? data.user : null;
  const isOwner = !!currentAuthUser && String(currentAuthUser.role || '').toUpperCase() === 'MANAGER' && String(currentAuthUser.username || '').toLowerCase() === 'owner';
  if (ownerSecuritySection) ownerSecuritySection.style.display = isOwner ? '' : 'none';
}

async function saveKioskPins() {
  if (!kioskPinHint) return;
  setAlert(kioskPinHint, '', null);
  const pins = [];
  (kioskPinGrid ? kioskPinGrid.querySelectorAll('.kiosk-pin-input') : []).forEach((input) => {
    const digits = String(input.value || '').trim();
    if (!digits) return;
    pins.push({ machine_id: Number(input.getAttribute('data-machine-id')), pin: digits });
  });
  if (!pins.length) {
    setAlert(kioskPinHint, 'Enter at least one new PIN to update.', 'error');
    return;
  }
  for (const item of pins) {
    if (!/^\d{4,6}$/.test(item.pin)) {
      setAlert(kioskPinHint, 'Each PIN must be exactly 4–6 digits.', 'error');
      return;
    }
  }
  if (btnSaveKioskPins) btnSaveKioskPins.disabled = true;
  const { res, data } = await apiJson('/api/manager/kiosk-pins', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pins }),
  });
  if (!res.ok) {
    setAlert(kioskPinHint, (data && data.message) || 'Could not save PINs.', 'error');
    if (btnSaveKioskPins) btnSaveKioskPins.disabled = false;
    return;
  }
  setAlert(kioskPinHint, 'Kiosk PINs updated.', 'success');
  if (btnSaveKioskPins) btnSaveKioskPins.disabled = false;
  await loadKioskPinMachines();
}

if (btnSaveKioskPins) btnSaveKioskPins.addEventListener('click', () => void saveKioskPins());
void loadKioskPinMachines();

async function resetManagerPassword() {
  if (!managerResetHint || !managerResetPassword) return;
  setAlert(managerResetHint, '', null);
  const next = String(managerResetPassword.value || '');
  const confirm = String(managerResetConfirmPassword && managerResetConfirmPassword.value ? managerResetConfirmPassword.value : '');
  if (next.trim().length < 6) {
    setAlert(managerResetHint, 'Password must be at least 6 characters.', 'error');
    return;
  }
  if (next !== confirm) {
    setAlert(managerResetHint, 'Passwords do not match.', 'error');
    return;
  }
  if (btnResetManagerPassword) btnResetManagerPassword.disabled = true;
  const { res, data } = await apiJson('/api/owner/reset-manager-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ new_password: next }),
  });
  if (!res.ok) {
    setAlert(managerResetHint, (data && data.message) || 'Could not reset manager password.', 'error');
    if (btnResetManagerPassword) btnResetManagerPassword.disabled = false;
    return;
  }
  setAlert(managerResetHint, 'Manager password reset.', 'success');
  managerResetPassword.value = '';
  if (managerResetConfirmPassword) managerResetConfirmPassword.value = '';
  if (btnResetManagerPassword) btnResetManagerPassword.disabled = false;
}

if (btnResetManagerPassword) btnResetManagerPassword.addEventListener('click', () => void resetManagerPassword());

async function changeOwnerPassword() {
  if (!ownerPasswordHint || !ownerCurrentPassword || !ownerNewPassword || !ownerConfirmPassword) return;
  setAlert(ownerPasswordHint, '', null);
  const current = String(ownerCurrentPassword.value || '');
  const next = String(ownerNewPassword.value || '');
  const confirm = String(ownerConfirmPassword.value || '');
  if (!current || next.trim().length < 6) {
    setAlert(ownerPasswordHint, 'Current password and a new password (min 6 chars) are required.', 'error');
    return;
  }
  if (next !== confirm) {
    setAlert(ownerPasswordHint, 'New password and confirm password must match.', 'error');
    return;
  }
  if (btnChangeOwnerPassword) btnChangeOwnerPassword.disabled = true;
  const { res, data } = await apiJson('/api/owner/change-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ current_password: current, new_password: next }),
  });
  if (!res.ok) {
    setAlert(ownerPasswordHint, (data && data.message) || 'Could not change owner password.', 'error');
    if (btnChangeOwnerPassword) btnChangeOwnerPassword.disabled = false;
    return;
  }
  setAlert(ownerPasswordHint, 'Owner password changed.', 'success');
  ownerCurrentPassword.value = '';
  ownerNewPassword.value = '';
  ownerConfirmPassword.value = '';
  if (btnChangeOwnerPassword) btnChangeOwnerPassword.disabled = false;
}

if (btnChangeOwnerPassword) btnChangeOwnerPassword.addEventListener('click', () => void changeOwnerPassword());
