'use strict';

const API = '/api/kiosk/winding';
const KIOSK_SLUG_KEY = 'windingKioskSlug';

const els = {
  machineLabel: document.getElementById('machineLabel'),
  workflowTitle: document.getElementById('workflowTitle'),
  workflowSub: document.getElementById('workflowSub'),
  manual: document.getElementById('manualBarcodeInput'),
  scanForm: document.getElementById('scanForm'),
  scanButton: document.getElementById('scanButton'),
  scannerTrap: document.getElementById('scannerTrap'),
  warning: document.getElementById('scanWarning'),
  assignmentBanner: document.getElementById('assignmentBanner'),
  assignmentTeam: document.getElementById('assignmentTeam'),
  finishBanner: document.getElementById('finishBanner'),
  reworkBanner: document.getElementById('reworkBanner'),
  reworkFailNote: document.getElementById('reworkFailNote'),
  valTeam: document.getElementById('valTeam'),
  valTank: document.getElementById('valTank'),
  valPhase: document.getElementById('valPhase'),
  valStatus: document.getElementById('valStatus'),
  valElapsed: document.getElementById('valElapsed'),
  valTankTotal: document.getElementById('valTankTotal'),
  valPiece: document.getElementById('valPiece'),
  pieceChips: document.getElementById('pieceChips'),
  pieceStatusPanel: document.getElementById('pieceStatusPanel'),
  pieceTouchButtons: document.getElementById('pieceTouchButtons'),
  btnSelectPiece: document.getElementById('btnSelectPiece'),
  openTanksPanel: document.getElementById('openTanksPanel'),
  phaseSummaryPanel: document.getElementById('phaseSummaryPanel'),
  phaseSummaryList: document.getElementById('phaseSummaryList'),
  pendingPanel: document.getElementById('pendingPanel'),
  pendingText: document.getElementById('pendingText'),
  phasePanel: document.getElementById('phasePanel'),
  phaseButtons: document.getElementById('phaseButtons'),
  logoutBtn: document.getElementById('logoutBtn'),
  noteModal: document.getElementById('noteModal'),
  noteModalTitle: document.getElementById('noteModalTitle'),
  noteType: document.getElementById('noteType'),
  noteBody: document.getElementById('noteBody'),
  btnSaveNote: document.getElementById('btnSaveNote'),
  btnCancelNote: document.getElementById('btnCancelNote'),
  btnOpenNotes: document.getElementById('btnOpenNotes'),
  btnShowPhases: document.getElementById('btnShowPhases'),
  fabSimplifiedRoot: document.getElementById('fabSimplifiedRoot'),
  legacyWindingRoot: document.getElementById('legacyWindingRoot'),
  fabWorkflowTitle: document.getElementById('fabWorkflowTitle'),
  fabWorkflowSub: document.getElementById('fabWorkflowSub'),
  fabTankInfo: document.getElementById('fabTankInfo'),
  fabTankInfoValue: document.getElementById('fabTankInfoValue'),
  fabPieceStep: document.getElementById('fabPieceStep'),
  fabEmployeeStep: document.getElementById('fabEmployeeStep'),
  fabPieceSelect: document.getElementById('fabPieceSelect'),
  fabEmployeeSelect: document.getElementById('fabEmployeeSelect'),
  btnFabAddEmployee: document.getElementById('btnFabAddEmployee'),
  fabEmployeeChips: document.getElementById('fabEmployeeChips'),
  fabEmployeesEmpty: document.getElementById('fabEmployeesEmpty'),
  btnFabConfirm: document.getElementById('btnFabConfirm'),
  fabProductionCards: document.getElementById('fabProductionCards'),
  fabCardsEmpty: document.getElementById('fabCardsEmpty'),
  fabScannerTrap: document.getElementById('fabScannerTrap'),
  fabScanForm: document.getElementById('fabScanForm'),
  fabManual: document.getElementById('fabManualBarcodeInput'),
  fabScanButton: document.getElementById('fabScanButton'),
  fabScanWarning: document.getElementById('fabScanWarning'),
  fabDomeInstallPanel: document.getElementById('fabDomeInstallPanel'),
  btnFabManageEmployees: document.getElementById('btnFabManageEmployees'),
  btnFabStart: document.getElementById('btnFabStart'),
  assignmentLabel: document.getElementById('assignmentLabel'),
  labelTeam: document.getElementById('labelTeam'),
  labelPhase: document.getElementById('labelPhase'),
  labelElapsed: document.getElementById('labelElapsed'),
  touchControls: document.getElementById('touchControls'),
  qaQcPanel: document.getElementById('qaQcPanel'),
  qaQcStarted: document.getElementById('qaQcStarted'),
  qaQcPhasePaused: document.getElementById('qaQcPhasePaused'),
  qaQcNote: document.getElementById('qaQcNote'),
  btnQaQc: document.getElementById('btnQaQc'),
  btnResolveQaQc: document.getElementById('btnResolveQaQc'),
  btnResolveQaQcPanel: document.getElementById('btnResolveQaQcPanel'),
  resolveQaQcModal: document.getElementById('resolveQaQcModal'),
  resolveQaQcNote: document.getElementById('resolveQaQcNote'),
  btnConfirmResolveQaQc: document.getElementById('btnConfirmResolveQaQc'),
  btnSkipResolveQaQcNote: document.getElementById('btnSkipResolveQaQcNote'),
  btnCancelResolveQaQc: document.getElementById('btnCancelResolveQaQc'),
  downtimeModal: document.getElementById('downtimeModal'),
  downtimeReason: document.getElementById('downtimeReason'),
  downtimeNote: document.getElementById('downtimeNote'),
  btnSaveDowntime: document.getElementById('btnSaveDowntime'),
  btnSkipDowntimeReason: document.getElementById('btnSkipDowntimeReason'),
  btnCancelDowntime: document.getElementById('btnCancelDowntime'),
  btnEmployeeOut: document.getElementById('btnEmployeeOut'),
  employeeOutModal: document.getElementById('employeeOutModal'),
  employeeOutHint: document.getElementById('employeeOutHint'),
  employeeOutList: document.getElementById('employeeOutList'),
  employeeOutEmpty: document.getElementById('employeeOutEmpty'),
  employeeOutConfirm: document.getElementById('employeeOutConfirm'),
  btnCancelEmployeeOut: document.getElementById('btnCancelEmployeeOut'),
  btnConfirmEmployeeOut: document.getElementById('btnConfirmEmployeeOut'),
  changePhaseModal: document.getElementById('changePhaseModal'),
  changePhaseContext: document.getElementById('changePhaseContext'),
  changePhaseTarget: document.getElementById('changePhaseTarget'),
  changePhaseCurrent: document.getElementById('changePhaseCurrent'),
  changePhaseEmpty: document.getElementById('changePhaseEmpty'),
  changePhaseList: document.getElementById('changePhaseList'),
  changePhaseConfirm: document.getElementById('changePhaseConfirm'),
  btnCancelChangePhase: document.getElementById('btnCancelChangePhase'),
  btnConfirmChangePhase: document.getElementById('btnConfirmChangePhase'),
  pieceSelectModal: document.getElementById('pieceSelectModal'),
  pieceSelectHint: document.getElementById('pieceSelectHint'),
  pieceSelectList: document.getElementById('pieceSelectList'),
  pieceSelectEmpty: document.getElementById('pieceSelectEmpty'),
  btnCancelPieceSelect: document.getElementById('btnCancelPieceSelect'),
  restorePieceModal: document.getElementById('restorePieceModal'),
  restorePieceTitle: document.getElementById('restorePieceTitle'),
  restorePieceText: document.getElementById('restorePieceText'),
  btnCancelRestorePiece: document.getElementById('btnCancelRestorePiece'),
  btnConfirmRestorePiece: document.getElementById('btnConfirmRestorePiece'),
  tankCompletePromptModal: document.getElementById('tankCompletePromptModal'),
  tankCompletePromptTitle: document.getElementById('tankCompletePromptTitle'),
  tankCompletePromptText: document.getElementById('tankCompletePromptText'),
  btnTankCompleteNotNow: document.getElementById('btnTankCompleteNotNow'),
  btnTankCompleteConfirm: document.getElementById('btnTankCompleteConfirm'),
};

let config = null;
let assignment = null;
let session = null;
let openSessions = [];
let tankOpenSessions = [];
let pieces = [];
let pieceCount = 0;
let phaseTimeSummary = [];
let pendingTank = null;
let pendingPiece = null;
let resumablePhase = null;
let tankReworkRequired = false;
let latestFailureNote = null;
let pendingConfirmer = null;
let employeeOutPick = null;
let employeeOutSubmitting = false;
/** Simplified FAB: prompt after final Piece Complete (tank_id, tank_number, piece_number, piece_count). */
let tankCompletePrompt = null;
let tankCompletePromptSubmitting = false;
let changePhasePick = null;
let changePhaseContext = null;
let changePhaseSubmitting = false;
let pieceSelectSubmitting = false;
let restorePiecePending = null;
let restorePieceSubmitting = false;
let phases = [];
let elapsedTimer = null;
let scanBuffer = '';
let lastKeyTime = 0;
let noteMode = 'general'; // general | correction
let pendingCorrectionBarcode = null;
let downtimeReasons = [];
let openQaQc = null;
let qaResolveTarget = null;
/** Legacy exclusive: post-QA Ready for Dome Install (tank-level only). */
let domeInstallMode = false;
/** FAB path: dome inventory install is available alongside normal FAB piece/phase UI. */
let domeInstallAvailable = false;
let domeInstallInProgress = null;
let domeInstalls = [];
let domePick = null;
let domeConfirmResolve = null;
let domeActionBusy = false;
/** Feature-flagged simplified Fabrication workflow (Assembly-style cards; no team/phases). */
let fabSimplified = false;
let fabShopEmployees = [];
/** Pending employee ids selected before Confirm (local UI state). */
let fabPendingEmployeeIds = [];
/** Confirmed employees from server (assigned intervals; labor not started until START). */
let fabConfirmedEmployees = [];
/** Assembly-style production cards from config. */
let fabProductionCards = [];
let fabConfirmBusy = false;
let fabStartBusy = false;
let fabFocusedCardKey = null;
/** When true, keep employee step visible after confirm (card "Add Employee"). */
let fabManagingEmployees = false;
const DOME_I18N = window.DomeI18n || null;
const FAB_I18N = window.FabI18n || null;
const DOME_ONLY_ERRORS = new Set([
  'dome_install_only',
  'dome_install_active',
  'dome_unavailable',
  'dome_not_ready',
  'install_not_in_progress',
  'install_on_other_machine',
  'not_ready_for_dome_install',
  'dome_already_installed',
  'dome_install_in_progress',
  'tank_in_use',
  'dome_installed_waiting',
]);
function domeTr(key, vars) {
  return DOME_I18N ? DOME_I18N.tr(key, vars) : key;
}
function ft(key, vars) {
  if (FAB_I18N && typeof FAB_I18N.tr === 'function') return FAB_I18N.tr(key, vars);
  if (window.FactoryI18n && typeof window.FactoryI18n.t === 'function') {
    const v = window.FactoryI18n.t(key);
    if (v && v !== key) return v;
  }
  return (vars && vars.fallback) || key;
}
function ftServer(message) {
  return FAB_I18N && typeof FAB_I18N.trServer === 'function' ? FAB_I18N.trServer(message) : message;
}

const MAX_TANK_PIECES = 8;

function clampPieceCount(n, fallback) {
  const fb = fallback == null ? 1 : fallback;
  return Math.min(MAX_TANK_PIECES, Math.max(0, Number(n) || fb));
}

function isEmployeeOutModalOpen() {
  return Boolean(
    els.employeeOutModal && !els.employeeOutModal.hidden && els.employeeOutModal.classList.contains('show')
  );
}

function isChangePhaseModalOpen() {
  return Boolean(
    els.changePhaseModal && !els.changePhaseModal.hidden && els.changePhaseModal.classList.contains('show')
  );
}

function isPieceSelectModalOpen() {
  return Boolean(
    els.pieceSelectModal && !els.pieceSelectModal.hidden && els.pieceSelectModal.classList.contains('show')
  );
}

function isRestorePieceModalOpen() {
  return Boolean(
    els.restorePieceModal &&
      !els.restorePieceModal.hidden &&
      els.restorePieceModal.classList.contains('show')
  );
}

function isTextEntryModalOpen() {
  const noteOpen = els.noteModal && !els.noteModal.hidden && els.noteModal.classList.contains('show');
  const downtimeOpen =
    els.downtimeModal && !els.downtimeModal.hidden && els.downtimeModal.classList.contains('show');
  const resolveOpen =
    els.resolveQaQcModal && !els.resolveQaQcModal.hidden && els.resolveQaQcModal.classList.contains('show');
  const domeOpen = ['domePickModal', 'domeConfirmModal', 'domeFinishNextModal'].some((id) => {
    const el = document.getElementById(id);
    return el && !el.hidden && el.classList.contains('show');
  });
  return Boolean(
    noteOpen ||
      downtimeOpen ||
      resolveOpen ||
      isEmployeeOutModalOpen() ||
      isChangePhaseModalOpen() ||
      isPieceSelectModalOpen() ||
      isRestorePieceModalOpen() ||
      domeOpen
  );
}

function blurScanInputs() {
  try {
    if (els.manual && typeof els.manual.blur === 'function') els.manual.blur();
  } catch (_err) {
    /* ignore */
  }
  try {
    if (els.scannerTrap && typeof els.scannerTrap.blur === 'function') els.scannerTrap.blur();
  } catch (_err) {
    /* ignore */
  }
  try {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      const tag = String(document.activeElement.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea') document.activeElement.blur();
    }
  } catch (_err) {
    /* ignore */
  }
}

/**
 * Keep the kiosk ready for USB barcode scanners without opening the Android
 * soft keyboard. Focus the hidden scanner trap (inputmode=none), never the
 * Manual Entry box — that opens only when the worker taps it intentionally.
 */
function focusScanInput(opts) {
  const clear = !opts || opts.clear !== false;
  if (isTextEntryModalOpen()) return;
  const manual = fabSimplified ? els.fabManual || els.manual : els.manual;
  const trap = fabSimplified ? els.fabScannerTrap || els.scannerTrap : els.scannerTrap;
  if (clear) {
    if (manual) manual.value = '';
    scanBuffer = '';
  }
  const apply = () => {
    if (isTextEntryModalOpen()) return;
    // Do not steal focus while the worker is typing in Manual Entry / tank field.
    if (manual && document.activeElement === manual) return;
    if (els.fabEmployeeSelect && document.activeElement === els.fabEmployeeSelect) return;
    if (els.fabPieceSelect && document.activeElement === els.fabPieceSelect) return;
    try {
      if (manual && typeof manual.blur === 'function') manual.blur();
    } catch (_err) {
      /* ignore */
    }
    if (!trap) return;
    try {
      trap.focus({ preventScroll: true });
    } catch (_err) {
      try {
        trap.focus();
      } catch (_err2) {
        /* ignore */
      }
    }
  };
  window.requestAnimationFrame(() => {
    apply();
    window.setTimeout(apply, 0);
  });
}

function statusClassForSession(s) {
  if (!s) return 'idle';
  if (s.status === 'running') return 'running';
  const reason = String(s.stop_reason || '').toLowerCase();
  if (reason === 'qa_qc') return 'qa_qc';
  if (reason === 'downtime') return 'downtime';
  if (reason === 'break') return 'break';
  if (reason === 'lunch') return 'lunch';
  if (s.status === 'stopped' || s.status === 'paused') return 'paused';
  return 'idle';
}

async function api(url, opts) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

function warn(msg) {
  const text = msg ? ftServer(msg) : '';
  if (fabSimplified && els.fabScanWarning) {
    els.fabScanWarning.hidden = !text;
    els.fabScanWarning.textContent = text || '';
  }
  if (!els.warning) return;
  els.warning.hidden = !text;
  els.warning.textContent = text || '';
}

function confirmerPayload() {
  return pendingConfirmer ? { confirmer: pendingConfirmer } : {};
}

function closeTankCompletePrompt() {
  tankCompletePrompt = null;
  tankCompletePromptSubmitting = false;
  if (!els.tankCompletePromptModal) return;
  els.tankCompletePromptModal.classList.remove('show');
  els.tankCompletePromptModal.hidden = true;
  if (els.btnTankCompleteConfirm) els.btnTankCompleteConfirm.disabled = false;
}

function openTankCompletePrompt(data) {
  if (!fabSimplified || !els.tankCompletePromptModal) return;
  const tankNumber = (data && data.tank_number) || pendingTank || '';
  const tankId =
    data && data.tank_id != null
      ? Number(data.tank_id)
      : (() => {
          const card = (fabProductionCards || []).find(
            (c) => String(c.tank_number || '').toUpperCase() === String(tankNumber).toUpperCase()
          );
          return card ? Number(card.tank_id) : null;
        })();
  const pieceNumber =
    data && data.piece_number != null
      ? Number(data.piece_number)
      : pendingPiece != null
        ? Number(pendingPiece)
        : 1;
  let total =
    data && data.piece_count != null
      ? Number(data.piece_count)
      : data && Array.isArray(data.pieces)
        ? data.pieces.length
        : Number(pieceCount) || 0;
  if (!total || total < 1) total = 1;
  const done =
    data && data.completed_pieces != null
      ? Number(data.completed_pieces)
      : total;
  tankCompletePrompt = {
    tank_id: tankId,
    tank_number: tankNumber,
    piece_number: pieceNumber,
    piece_count: total,
    completed_pieces: done,
  };
  if (els.tankCompletePromptTitle) {
    els.tankCompletePromptTitle.textContent = ft('fk.tankCompletePrompt.title', {
      fallback: 'Tank Complete',
    });
  }
  if (els.tankCompletePromptText) {
    els.tankCompletePromptText.textContent = ft('fk.tankCompletePrompt.message', {
      done: String(done),
      total: String(total),
      tank: String(tankNumber || '—'),
      fallback: `All ${done} of ${total} pieces for Tank ${tankNumber || '—'} are completed. Would you like to complete this tank and send it to the next department?`,
    });
  }
  if (els.btnTankCompleteNotNow) {
    els.btnTankCompleteNotNow.textContent = ft('fk.tankCompletePrompt.notNow', { fallback: 'Not Now' });
  }
  if (els.btnTankCompleteConfirm) {
    els.btnTankCompleteConfirm.textContent = ft('fk.tankCompletePrompt.confirm', {
      fallback: 'Complete Tank',
    });
    els.btnTankCompleteConfirm.disabled = false;
  }
  els.tankCompletePromptModal.hidden = false;
  els.tankCompletePromptModal.classList.add('show');
}

async function confirmTankCompleteFromPrompt() {
  if (!tankCompletePrompt || tankCompletePromptSubmitting) return;
  tankCompletePromptSubmitting = true;
  if (els.btnTankCompleteConfirm) els.btnTankCompleteConfirm.disabled = true;
  const ctx = tankCompletePrompt;
  const pending = {
    tank: ctx.tank_number || pendingTank,
    piece: ctx.piece_number != null ? ctx.piece_number : pendingPiece,
  };
  try {
    const data = await postAction({
      action: 'scan',
      barcode: 'PHASE:TANK_COMPLETE',
      pending,
      tank_id: ctx.tank_id,
      ...confirmerPayload(),
    });
    closeTankCompletePrompt();
    if (data) await consumeScanResult(data);
    else {
      warn('Could not complete tank.');
      focusScanInput();
    }
  } catch (err) {
    tankCompletePromptSubmitting = false;
    if (els.btnTankCompleteConfirm) els.btnTankCompleteConfirm.disabled = false;
    warn((err && err.message) || 'Could not complete tank.');
  }
}

function closeEmployeeOutModal() {
  employeeOutPick = null;
  employeeOutSubmitting = false;
  if (!els.employeeOutModal) return;
  els.employeeOutModal.classList.remove('show');
  els.employeeOutModal.hidden = true;
  if (els.employeeOutList) els.employeeOutList.innerHTML = '';
  if (els.employeeOutEmpty) els.employeeOutEmpty.hidden = true;
  if (els.employeeOutConfirm) {
    els.employeeOutConfirm.hidden = true;
    els.employeeOutConfirm.textContent = '';
  }
  if (els.btnConfirmEmployeeOut) {
    els.btnConfirmEmployeeOut.hidden = true;
    els.btnConfirmEmployeeOut.disabled = false;
  }
}

function showEmployeeOutConfirm(emp) {
  if (employeeOutSubmitting) return;
  employeeOutPick = emp;
  if (els.employeeOutConfirm) {
    els.employeeOutConfirm.hidden = false;
    const label = emp.name || emp.code || 'Employee';
    els.employeeOutConfirm.textContent = ft('fk.empOut.confirm', {
      name: label,
      fallback: `Confirm Employee Out — ${label}?`,
    });
  }
  if (els.btnConfirmEmployeeOut) {
    els.btnConfirmEmployeeOut.hidden = false;
    els.btnConfirmEmployeeOut.disabled = false;
  }
  if (els.employeeOutList) {
    Array.from(els.employeeOutList.querySelectorAll('.employee-out-row')).forEach((btn) => {
      btn.classList.toggle('is-selected', Number(btn.getAttribute('data-employee-id')) === Number(emp.id));
    });
  }
}

function renderEmployeeOutList(employees) {
  employeeOutPick = null;
  if (els.employeeOutConfirm) {
    els.employeeOutConfirm.hidden = true;
    els.employeeOutConfirm.textContent = '';
  }
  if (els.btnConfirmEmployeeOut) els.btnConfirmEmployeeOut.hidden = true;
  if (!els.employeeOutList) return;
  els.employeeOutList.innerHTML = '';
  const list = Array.isArray(employees) ? employees : [];
  if (!list.length) {
    if (els.employeeOutEmpty) {
      els.employeeOutEmpty.hidden = false;
      els.employeeOutEmpty.textContent = ft('fk.empOut.emptyActive', {
        fallback: 'No active employees available.',
      });
    }
    return;
  }
  if (els.employeeOutEmpty) els.employeeOutEmpty.hidden = true;
  list.forEach((emp) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'employee-out-row';
    btn.setAttribute('data-employee-id', String(emp.id));
    const name = document.createElement('span');
    name.className = 'employee-out-name';
    name.textContent = emp.name || emp.code || 'Employee';
    const meta = document.createElement('span');
    meta.className = 'employee-out-meta';
    meta.textContent = [emp.code, emp.role].filter(Boolean).join('  ·  ');
    btn.appendChild(name);
    btn.appendChild(meta);
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => showEmployeeOutConfirm(emp));
    els.employeeOutList.appendChild(btn);
  });
}

async function openEmployeeOutModal() {
  if (!assignment && !fabSimplified) {
    warn('Scan a Team barcode first. Employee Out needs a team assigned to this machine.');
    return;
  }
  if (!els.employeeOutModal) return;
  blurScanInputs();
  employeeOutPick = null;
  employeeOutSubmitting = false;
  els.employeeOutModal.hidden = false;
  els.employeeOutModal.classList.add('show');
  if (els.employeeOutHint) {
    els.employeeOutHint.textContent = fabSimplified
      ? ft('fk.empOut.hintFab', {
          fallback: 'Select an active employee. Production continues for the remaining employees.',
        })
      : ft('fk.empOut.hint', {
          fallback: 'Select an active employee. Production continues for the rest of the team.',
        });
  }
  if (els.employeeOutList) els.employeeOutList.innerHTML = '';
  if (els.employeeOutEmpty) {
    els.employeeOutEmpty.hidden = false;
    els.employeeOutEmpty.textContent = ft('fk.empOut.loading', { fallback: 'Loading…' });
  }
  if (els.employeeOutConfirm) els.employeeOutConfirm.hidden = true;
  if (els.btnConfirmEmployeeOut) els.btnConfirmEmployeeOut.hidden = true;
  const qs =
    fabSimplified && pendingTank && pendingPiece != null
      ? (() => {
          const card = (fabProductionCards || []).find(
            (c) =>
              String(c.tank_number || '').toUpperCase() === String(pendingTank).toUpperCase() &&
              Number(c.piece_number) === Number(pendingPiece)
          );
          if (card && card.tank_id) {
            return `?tank_id=${Number(card.tank_id)}&piece_number=${Number(pendingPiece)}`;
          }
          return '';
        })()
      : '';
  const { res, data } = await api(`${API}/shift-employees${qs}`);
  if (!res.ok || !data.ok) {
    closeEmployeeOutModal();
    warn((data && data.message) || 'Could not load active employees.');
    focusScanInput();
    return;
  }
  renderEmployeeOutList(data.employees || []);
}

async function confirmEmployeeOut() {
  if (!employeeOutPick || !employeeOutPick.id || employeeOutSubmitting) return;
  employeeOutSubmitting = true;
  if (els.btnConfirmEmployeeOut) els.btnConfirmEmployeeOut.disabled = true;
  // Freeze the pick so a second click / re-select cannot retarget mid-request.
  const picked = employeeOutPick;
  const card =
    fabSimplified && pendingTank && pendingPiece != null
      ? (fabProductionCards || []).find(
          (c) =>
            String(c.tank_number || '').toUpperCase() === String(pendingTank).toUpperCase() &&
            Number(c.piece_number) === Number(pendingPiece)
        )
      : null;
  let res;
  let data;
  try {
    ({ res, data } = await api(`${API}/employee-out`, {
      method: 'POST',
      body: JSON.stringify({
        employee_id: picked.id,
        ...(card
          ? { tank_id: Number(card.tank_id), piece_number: Number(card.piece_number) }
          : fabSimplified && fabFocusedCardKey
            ? (() => {
                const focused = (fabProductionCards || []).find(
                  (c) => fabCardKey(c.tank_id, c.piece_number) === fabFocusedCardKey
                );
                return focused
                  ? { tank_id: Number(focused.tank_id), piece_number: Number(focused.piece_number) }
                  : {};
              })()
            : {}),
      }),
    }));
  } catch (err) {
    employeeOutSubmitting = false;
    if (els.btnConfirmEmployeeOut) els.btnConfirmEmployeeOut.disabled = false;
    warn((err && err.message) || 'Could not mark employee out.');
    return;
  }
  if (!res.ok || !data || !data.ok) {
    employeeOutSubmitting = false;
    if (els.btnConfirmEmployeeOut) els.btnConfirmEmployeeOut.disabled = false;
    warn((data && data.message) || 'Could not mark employee out.');
    if (data && (data.error === 'not_on_shift' || data.error === 'not_assigned')) {
      // Refresh the list in-place; keep modal open only for genuine recoverable list changes.
      await openEmployeeOutModal();
    }
    return;
  }
  // Success: close immediately so a stale Confirm cannot fire a second remove.
  // Clear before any refresh so polling/re-render cannot resurrect the confirm UI.
  const successName = (data.employee && data.employee.name) || picked.name || picked.code || 'Employee';
  closeEmployeeOutModal();
  pendingConfirmer = null;
  if (data.action === 'employee_out') {
    // consumeScanResult also closes + warns; keep a single user-facing message there.
    await consumeScanResult({
      ...data,
      confirmation_line:
        data.confirmation_line ||
        data.message ||
        ft('fk.empOut.markedOut', {
          name: successName,
          fallback: `${successName} marked out.`,
        }),
    });
  } else {
    warn(
      data.confirmation_line ||
        data.message ||
        ft('fk.empOut.markedOut', {
          name: successName,
          fallback: `${successName} marked out.`,
        })
    );
    await loadConfig();
    if (fabSimplified) renderFabSimplifiedUi();
    else renderUi();
    focusScanInput();
  }
}

function isEmployeeOutBarcode(value) {
  const s = String(value || '').trim().toUpperCase();
  return (
    s === 'EMPLOYEE_OUT' ||
    s === 'EMPLOYEE:OUT' ||
    s === 'SCAN:EMPLOYEE_OUT' ||
    s === 'ACTION:EMPLOYEE_OUT'
  );
}

function selectablePhases() {
  return (phases || []).filter((ph) => ph && !ph.completes && !ph.piece_complete);
}

function closeChangePhaseModal() {
  changePhasePick = null;
  changePhaseContext = null;
  changePhaseSubmitting = false;
  if (!els.changePhaseModal) return;
  els.changePhaseModal.classList.remove('show');
  els.changePhaseModal.hidden = true;
  if (els.changePhaseList) els.changePhaseList.innerHTML = '';
  if (els.changePhaseEmpty) {
    els.changePhaseEmpty.hidden = true;
    els.changePhaseEmpty.textContent = '';
  }
  if (els.changePhaseConfirm) {
    els.changePhaseConfirm.hidden = true;
    els.changePhaseConfirm.textContent = '';
  }
  if (els.changePhaseContext) els.changePhaseContext.hidden = true;
  if (els.btnConfirmChangePhase) {
    els.btnConfirmChangePhase.hidden = true;
    els.btnConfirmChangePhase.disabled = false;
  }
}

function closePieceSelectModal() {
  pieceSelectSubmitting = false;
  if (!els.pieceSelectModal) return;
  els.pieceSelectModal.classList.remove('show');
  els.pieceSelectModal.hidden = true;
  if (els.pieceSelectList) els.pieceSelectList.innerHTML = '';
  if (els.pieceSelectEmpty) {
    els.pieceSelectEmpty.hidden = true;
    els.pieceSelectEmpty.textContent = '';
  }
}

function pieceSelectSource() {
  const list = configuredPieces();
  const count = clampPieceCount(pieceCount || list.length || 1, 1) || 1;
  if (list.length) {
    return list.filter((p) => {
      const n = Number(p.piece_number);
      return Number.isInteger(n) && n >= 1 && n <= count;
    });
  }
  return Array.from({ length: count }, (_, i) => ({ piece_number: i + 1, status: 'pending' }));
}

function isPieceEligibleForSelect(piece) {
  const done = String(piece && piece.status) === 'completed';
  // Rework tanks may re-select previously completed pieces without deleting history.
  // Dome Install happens on pieces that already completed Fabrication.
  return !done || tankReworkRequired || domeInstallMode;
}

function renderPieceSelectList() {
  if (!els.pieceSelectList) return;
  els.pieceSelectList.innerHTML = '';
  const source = pieceSelectSource();
  if (!source.length) {
    if (els.pieceSelectEmpty) {
      els.pieceSelectEmpty.hidden = false;
      els.pieceSelectEmpty.textContent = 'No available pieces for this tank.';
    }
    return;
  }
  if (els.pieceSelectEmpty) els.pieceSelectEmpty.hidden = true;
  source.forEach((p) => {
    const n = Number(p.piece_number);
    const done = String(p.status) === 'completed';
    const eligible = isPieceEligibleForSelect(p);
    const btn = document.createElement('button');
    btn.type = 'button';
    // Never style rework-eligible completed pieces as disabled (is-done).
    btn.className =
      'piece-select-btn' +
      (done && eligible ? (domeInstallMode ? ' is-dome-done' : ' is-rework') : '') +
      (done && !eligible ? ' is-done' : '');
    btn.setAttribute('data-piece', String(n));
    btn.textContent = done
      ? eligible && !domeInstallMode
        ? `Piece ${n} (rework)`
        : `Piece ${n} ✓`
      : `Piece ${n}`;
    btn.disabled = !eligible;
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    if (eligible) {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void selectPieceFromModal(n);
      });
    }
    els.pieceSelectList.appendChild(btn);
  });
}

/**
 * Single entry for Piece Selection modal (auto-open after tank scan AND Piece button).
 * Renders from current tank/rework/piece state — callers must commit that state first.
 */
function openPieceSelectModal() {
  if (!els.pieceSelectModal) return;
  if (domeInstallMode) {
    warn(domeTr('fdi.tapDomeInstall', { tank: pendingTank || activeTankNumber() || '' }));
    return;
  }
  if (!pendingTank && !activeTankNumber()) {
    warn('Scan or select a tank first.');
    return;
  }
  // Ensure piece rows exist before enabling taps (avoid empty → synthetic flicker).
  const count = clampPieceCount(pieceCount || configuredPieces().length || 1, 1) || 1;
  if (!configuredPieces().length && count >= 1) {
    pieceCount = count;
  }
  blurScanInputs();
  pieceSelectSubmitting = false;
  els.pieceSelectModal.hidden = false;
  els.pieceSelectModal.classList.add('show');
  const tank = pendingTank || activeTankNumber() || '—';
  if (els.pieceSelectHint) {
    if (tankReworkRequired) {
      els.pieceSelectHint.textContent =
        count <= 1
          ? `Rework Required — Tank ${tank}: tap Piece 1.`
          : `Rework Required — Tank ${tank}: select Piece 1–${count}.`;
    } else {
      els.pieceSelectHint.textContent =
        count <= 1
          ? `Tank ${tank}: tap Piece 1 to continue.`
          : `Tank ${tank}: select Piece 1–${count}.`;
    }
  }
  renderPieceSelectList();
  blurScanInputs();
  window.requestAnimationFrame(() => {
    if (isPieceSelectModalOpen()) blurScanInputs();
  });
}

/** Immediate piece selection — no confirmation step. */
async function selectPieceFromModal(pieceNum) {
  const n = Number(pieceNum);
  if (!Number.isInteger(n) || n < 1 || pieceSelectSubmitting) return;
  pieceSelectSubmitting = true;
  blurScanInputs();
  const data = await postAction({
    action: 'scan',
    barcode: `PIECE:${n}`,
    pending: { tank: pendingTank || activeTankNumber(), piece: pendingPiece },
    ...confirmerPayload(),
  });
  pieceSelectSubmitting = false;
  if (!data) {
    // Keep modal open so the worker can try another piece.
    renderPieceSelectList();
    return;
  }
  closePieceSelectModal();
  await consumeScanResult(data);
  if (!isTextEntryModalOpen()) focusScanInput();
}

function showChangePhaseConfirm(ph) {
  if (!changePhaseContext || !ph) return;
  changePhasePick = ph;
  const pieceLabel =
    changePhaseContext.piece != null ? `Piece ${changePhaseContext.piece}` : `Tank ${changePhaseContext.tank}`;
  const fromLabel = changePhaseContext.currentPhase || '—';
  const toLabel = ph.label || ph.code || 'phase';
  const isDomePick = String(ph.code || '').toUpperCase() === 'DOME_INSTALL';
  if (els.changePhaseConfirm) {
    els.changePhaseConfirm.hidden = false;
    els.changePhaseConfirm.textContent = isDomePick
      ? `Open Dome Inventory for Tank ${changePhaseContext.tank}? Current phase stays running until you select a dome.`
      : changePhaseContext.hasCurrentPhase
        ? `Change ${pieceLabel} from ${fromLabel} to ${toLabel}?`
        : `Start ${toLabel} on ${pieceLabel}?`;
  }
  if (els.btnConfirmChangePhase) {
    els.btnConfirmChangePhase.hidden = false;
    els.btnConfirmChangePhase.disabled = false;
  }
  if (els.changePhaseList) {
    Array.from(els.changePhaseList.querySelectorAll('.change-phase-btn')).forEach((btn) => {
      const code = String(btn.getAttribute('data-phase-code') || '');
      btn.classList.toggle('is-selected', code === String(ph.code || ''));
    });
  }
}

function renderChangePhaseList(list) {
  changePhasePick = null;
  if (els.changePhaseConfirm) {
    els.changePhaseConfirm.hidden = true;
    els.changePhaseConfirm.textContent = '';
  }
  if (els.btnConfirmChangePhase) els.btnConfirmChangePhase.hidden = true;
  if (!els.changePhaseList) return;
  els.changePhaseList.innerHTML = '';
  const currentCode = changePhaseContext && changePhaseContext.currentCode
    ? String(changePhaseContext.currentCode).toUpperCase()
    : '';
  list.forEach((ph) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'change-phase-btn';
    btn.setAttribute('data-phase-code', String(ph.code || ''));
    btn.textContent = ph.label || ph.code || 'Phase';
    if (currentCode && String(ph.code || '').toUpperCase() === currentCode) {
      btn.classList.add('is-current');
    }
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => showChangePhaseConfirm(ph));
    els.changePhaseList.appendChild(btn);
  });
}

function openChangePhaseModal() {
  blurScanInputs();
  if (els.phasePanel) els.phasePanel.hidden = true;

  if (fabSimplified) {
    fabWarn('Phases are removed on this machine. Use START, Lunch, Downtime, Correction, or Dome Install on the production card.');
    return;
  }
  if (!assignment) {
    warn('Scan a Team barcode first before changing phase.');
    return;
  }
  const tank = activeTankNumber();
  if (!tank) {
    warn('Scan or select a tank first, then Change Phase.');
    return;
  }
  // Ready for Dome Install is tank-level — no piece required (Phase 3 picker).
  const piece = selectedPieceNumber();
  if (piece == null && !domeInstallMode) {
    warn('Select the target piece first, then Change Phase.');
    return;
  }

  const currentSession = focusedSession();
  const currentPhase =
    (currentSession && (currentSession.phase_name || currentSession.activity_name)) || null;
  const currentCode =
    (currentSession && (currentSession.activity_code || currentSession.phase_code)) || null;
  const idleWaiting =
    !currentPhase && pendingTank && piece != null && !domeInstallMode
      ? 'Idle — Waiting for Next Phase'
      : null;

  changePhaseContext = {
    tank: String(tank).toUpperCase(),
    piece: piece != null ? Number(piece) : null,
    currentPhase: currentPhase || idleWaiting || 'Not started',
    currentCode,
    hasCurrentPhase: Boolean(currentPhase),
    domeInstallMode: Boolean(domeInstallMode),
  };
  changePhasePick = null;
  changePhaseSubmitting = false;

  if (!els.changePhaseModal) return;
  els.changePhaseModal.hidden = false;
  els.changePhaseModal.classList.add('show');
  blurScanInputs();

  if (els.changePhaseContext) els.changePhaseContext.hidden = false;
  if (els.changePhaseTarget) {
    els.changePhaseTarget.textContent =
      changePhaseContext.piece != null
        ? `Tank ${changePhaseContext.tank} — Piece ${changePhaseContext.piece}`
        : `Tank ${changePhaseContext.tank} — Dome Install`;
  }
  if (els.changePhaseCurrent) {
    els.changePhaseCurrent.textContent = `Current Phase: ${changePhaseContext.currentPhase}`;
  }

  const list = domeInstallMode
    ? selectablePhases().filter((ph) => String(ph.code || '').toUpperCase() === 'DOME_INSTALL')
    : selectablePhases();
  if (!list.length) {
    if (els.changePhaseEmpty) {
      els.changePhaseEmpty.hidden = false;
      els.changePhaseEmpty.textContent = 'No phases available.';
    }
    if (els.changePhaseList) els.changePhaseList.innerHTML = '';
    if (els.btnConfirmChangePhase) els.btnConfirmChangePhase.hidden = true;
    return;
  }
  if (els.changePhaseEmpty) els.changePhaseEmpty.hidden = true;
  renderChangePhaseList(list);
  // Keep focus off inputs while the modal is open.
  blurScanInputs();
  window.setTimeout(blurScanInputs, 0);
}

async function confirmChangePhase() {
  if (!changePhasePick || !changePhaseContext || changePhaseSubmitting) return;
  changePhaseSubmitting = true;
  if (els.btnConfirmChangePhase) els.btnConfirmChangePhase.disabled = true;

  pendingTank = changePhaseContext.tank;
  pendingPiece = changePhaseContext.piece;
  const ph = changePhasePick;
  closeChangePhaseModal();

  const data = await postAction({
    action: 'scan',
    barcode: ph.barcode || ph.code,
    pending: { tank: pendingTank, piece: pendingPiece },
    ...confirmerPayload(),
  });
  changePhaseSubmitting = false;
  if (!data) {
    focusScanInput();
    return;
  }
  await consumeScanResult(data);
  if (!isTextEntryModalOpen()) focusScanInput();
}

function showFinishBanner(message) {
  if (!els.finishBanner) return;
  const title = els.finishBanner.querySelector('.finish-success-banner__title');
  if (title) title.textContent = message || 'Tank finished';
  els.finishBanner.hidden = false;
  window.setTimeout(() => {
    els.finishBanner.hidden = true;
  }, 6000);
}

function fmtElapsed(ms) {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const p = (n) => String(n).padStart(2, '0');
  return hh > 0 ? `${p(hh)}:${p(mm)}:${p(ss)}` : `${p(mm)}:${p(ss)}`;
}

function sessionStatusLabel(st, statusLabelText) {
  if (statusLabelText) return statusLabelText;
  if (st === 'running') return 'Running';
  if (st === 'stopped' || st === 'paused') return 'Paused';
  if (st === 'finished') return 'Completed';
  return 'Idle';
}

function statusCssClass(sessionObj) {
  const cls = statusClassForSession(sessionObj);
  if (cls === 'running') return 'wk-value wk-value--running';
  if (cls === 'qa_qc') return 'wk-value wk-value--qa_qc';
  if (cls === 'downtime') return 'wk-value wk-value--downtime';
  if (cls === 'break') return 'wk-value wk-value--break';
  if (cls === 'lunch') return 'wk-value wk-value--lunch';
  if (cls === 'paused') return 'wk-value wk-value--paused';
  return 'wk-value wk-value--idle';
}

function fmtClockTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function selectedHasOpenQaQc() {
  if (openQaQc) return true;
  if (!session) return false;
  return String(session.stop_reason || '').toLowerCase() === 'qa_qc';
}

function pausedPhaseLabel() {
  if (openQaQc && (openQaQc.phase_name || openQaQc.phase_code)) {
    return openQaQc.phase_name || openQaQc.phase_code;
  }
  if (session) return session.phase_name || session.activity_name || '—';
  return '—';
}

function renderQaQcUi() {
  const hasOpen = selectedHasOpenQaQc();
  if (els.btnResolveQaQc) {
    els.btnResolveQaQc.hidden = !hasOpen;
    els.btnResolveQaQc.disabled = !hasOpen;
  }
  if (els.btnResolveQaQcPanel) {
    els.btnResolveQaQcPanel.hidden = !hasOpen;
    els.btnResolveQaQcPanel.disabled = !hasOpen;
  }
  if (els.btnQaQc) els.btnQaQc.hidden = hasOpen;
  if (!els.qaQcPanel) return;
  if (!hasOpen) {
    els.qaQcPanel.hidden = true;
    return;
  }
  els.qaQcPanel.hidden = false;
  if (els.qaQcPhasePaused) {
    els.qaQcPhasePaused.textContent = `Phase Paused: ${pausedPhaseLabel()}`;
  }
  if (els.qaQcStarted) {
    const started = openQaQc && openQaQc.reported_at ? openQaQc.reported_at : session && session.stopped_at;
    els.qaQcStarted.textContent = `Started: ${fmtClockTime(started)}`;
  }
  if (els.qaQcNote) {
    const note = (openQaQc && (openQaQc.issue_note || openQaQc.notes)) || '';
    if (note) {
      els.qaQcNote.hidden = false;
      els.qaQcNote.textContent = `Note: ${note}`;
    } else {
      els.qaQcNote.hidden = true;
      els.qaQcNote.textContent = '';
    }
  }
}

function openResolveQaQcModal() {
  if (!selectedHasOpenQaQc()) {
    warn('No open QA/QC issue for this piece.');
    return;
  }
  if (els.resolveQaQcNote) els.resolveQaQcNote.value = '';
  if (els.resolveQaQcModal) {
    els.resolveQaQcModal.hidden = false;
    els.resolveQaQcModal.classList.add('show');
  }
  if (els.resolveQaQcNote) els.resolveQaQcNote.focus();
}

function closeResolveQaQcModal() {
  if (els.resolveQaQcModal) {
    els.resolveQaQcModal.hidden = true;
    els.resolveQaQcModal.classList.remove('show');
  }
  focusScanInput();
}

function currentQaResolveTarget() {
  if (qaResolveTarget) return qaResolveTarget;
  const sess = focusedSession() || session;
  return {
    tank_id: sess && sess.tank_id != null ? Number(sess.tank_id) : null,
    tank_number: (sess && sess.tank_number) || pendingTank || null,
    piece_number:
      sess && sess.piece_number != null
        ? Number(sess.piece_number)
        : pendingPiece != null
          ? Number(pendingPiece)
          : null,
    session_id: sess && sess.id != null ? Number(sess.id) : null,
    alert_id: openQaQc && openQaQc.id != null ? Number(openQaQc.id) : null,
  };
}

async function submitResolveQaQc(includeNote) {
  if (!selectedHasOpenQaQc()) {
    warn('No open QA/QC issue for this piece.');
    closeResolveQaQcModal();
    return;
  }
  const note =
    includeNote && els.resolveQaQcNote ? String(els.resolveQaQcNote.value || '').trim() : '';
  const resolvedBy =
    assignment && assignment.team_name ? `kiosk:${assignment.team_name}` : 'kiosk';
  const target = currentQaResolveTarget();
  closeResolveQaQcModal();
  qaResolveTarget = null;
  const data = await postAction({
    action: 'resolve_qa_qc',
    resolution_note: note || null,
    resolved_by: resolvedBy,
    tank_id: target.tank_id,
    tank_number: target.tank_number,
    piece_number: target.piece_number,
    session_id: target.session_id,
    alert_id: target.alert_id,
    pending: { tank: target.tank_number, piece: target.piece_number },
  });
  if (!data) {
    focusScanInput();
    return;
  }
  await consumeScanResult(data);
  focusScanInput();
}

function openNoteModal(mode, title) {
  noteMode = mode || 'general';
  if (els.noteModalTitle) els.noteModalTitle.textContent = title || 'Notes';
  if (els.noteType) {
    els.noteType.value = noteMode === 'correction' ? 'correction' : 'general';
    els.noteType.disabled = noteMode === 'correction';
  }
  if (els.noteBody) els.noteBody.value = '';
  if (els.noteModal) {
    els.noteModal.hidden = false;
    els.noteModal.classList.add('show');
  }
  if (els.noteBody) els.noteBody.focus();
}

function closeNoteModal() {
  if (els.noteModal) {
    els.noteModal.hidden = true;
    els.noteModal.classList.remove('show');
  }
  pendingCorrectionBarcode = null;
  noteMode = 'general';
  if (els.noteType) els.noteType.disabled = false;
  focusScanInput();
}

function openDowntimeModal() {
  if (els.downtimeReason && downtimeReasons.length) {
    els.downtimeReason.innerHTML = downtimeReasons
      .map((r) => `<option value="${String(r.code)}">${String(r.label)}</option>`)
      .join('');
  }
  if (els.downtimeNote) els.downtimeNote.value = '';
  if (els.downtimeModal) {
    els.downtimeModal.hidden = false;
    els.downtimeModal.classList.add('show');
  }
  if (els.downtimeReason) els.downtimeReason.focus();
}

function closeDowntimeModal() {
  if (els.downtimeModal) {
    els.downtimeModal.hidden = true;
    els.downtimeModal.classList.remove('show');
  }
  focusScanInput();
}

async function submitDowntime(includeReason) {
  const reasonCode = includeReason && els.downtimeReason ? String(els.downtimeReason.value || '').trim() : '';
  const reasonNote = includeReason && els.downtimeNote ? String(els.downtimeNote.value || '').trim() : '';
  closeDowntimeModal();
  const data = await postAction({
    action: 'scan',
    barcode: 'STOP:DOWNTIME',
    pending: {
      tank: pendingTank || (focusedSession() && focusedSession().tank_number) || null,
      piece: pendingPiece != null ? pendingPiece : focusedSession() ? focusedSession().piece_number : null,
    },
    tank_id: focusedSession() ? focusedSession().tank_id : session ? session.tank_id : null,
    reason_code: reasonCode || null,
    reason_note: reasonNote || null,
    ...confirmerPayload(),
  });
  if (data) await consumeScanResult(data);
  focusScanInput();
}

async function saveNoteModal() {
  const body = String(els.noteBody && els.noteBody.value ? els.noteBody.value : '').trim();
  if (noteMode === 'correction') {
    const barcode = pendingCorrectionBarcode || 'PHASE:CORRECTIONS';
    closeNoteModal();
    const data = await postAction({
      action: 'scan',
      barcode,
      notes: body || null,
      pending: { tank: pendingTank },
      ...confirmerPayload(),
    });
    if (data) await consumeScanResult(data);
    focusScanInput();
    return;
  }
  if (!body) {
    warn('Enter a note before saving.');
    if (els.noteBody) els.noteBody.focus();
    return;
  }
  const noteType = els.noteType ? els.noteType.value : 'general';
  const { res, data } = await api(`${API}/notes`, {
    method: 'POST',
    body: JSON.stringify({
      body,
      note_type: noteType,
      tank_number: session ? session.tank_number : pendingTank,
      piece_number: session ? session.piece_number : null,
    }),
  });
  closeNoteModal();
  if (!res.ok || !data.ok) {
    warn((data && data.message) || 'Could not save note.');
    focusScanInput();
    return;
  }
  warn('Note saved.');
  focusScanInput();
}

function renderAssignment() {
  if (!els.assignmentBanner) return;
  // Simplified FAB never shows Assigned Team.
  if (fabSimplified) {
    els.assignmentBanner.hidden = true;
    return;
  }
  if (els.assignmentLabel) els.assignmentLabel.textContent = 'Assigned Team';
  if (assignment && assignment.team_name) {
    els.assignmentBanner.hidden = false;
    if (els.assignmentTeam) els.assignmentTeam.textContent = assignment.team_name;
  } else {
    els.assignmentBanner.hidden = true;
  }
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fabCardKey(tankId, pieceNumber) {
  return `${Number(tankId)}:${Number(pieceNumber) || 1}`;
}

function inferFabMsgTone(msg) {
  const t = String(msg || '').toLowerCase();
  if (
    /could not|failed|error|required|select at least|enter or scan|before confirming|before start|before adding|not found|invalid/.test(
      t
    )
  ) {
    return 'error';
  }
  if (/confirmed\.|started\.|added\.|resumed|applied|complete/.test(t)) return 'success';
  if (/press start|scan a tank|use start|lunch|break|downtime|qa\/qc|phases are removed/.test(t)) return 'info';
  return 'warning';
}

/** UI-only message banner; optional tone: success | info | warning | error */
function fabWarn(msg, tone) {
  if (els.fabScanWarning) {
    els.fabScanWarning.classList.remove(
      'fab-msg--success',
      'fab-msg--info',
      'fab-msg--warning',
      'fab-msg--error'
    );
    if (!msg) {
      els.fabScanWarning.hidden = true;
      els.fabScanWarning.textContent = '';
      return;
    }
    const resolved = tone || inferFabMsgTone(msg);
    msg = ftServer(msg);
    els.fabScanWarning.classList.add(`fab-msg--${resolved}`);
    els.fabScanWarning.hidden = false;
    els.fabScanWarning.textContent = msg;
  }
  if (msg) warn(msg);
}

function setFabModeShell() {
  if (els.fabSimplifiedRoot) els.fabSimplifiedRoot.hidden = !fabSimplified;
  if (els.legacyWindingRoot) els.legacyWindingRoot.hidden = fabSimplified;
  if (els.phasePanel) els.phasePanel.hidden = true;
  if (els.btnShowPhases) els.btnShowPhases.hidden = fabSimplified;
  if (els.btnFabManageEmployees) els.btnFabManageEmployees.hidden = true;
}

function fabHasConfirmedCardForPending() {
  if (!pendingTank || pendingPiece == null) return false;
  return (fabProductionCards || []).some(
    (c) =>
      String(c.tank_number || '').toUpperCase() === String(pendingTank).toUpperCase() &&
      Number(c.piece_number) === Number(pendingPiece) &&
      (c.confirmed || c.labor_started)
  );
}

function renderFabPieceSelect() {
  if (!els.fabPieceSelect) return;
  const list = configuredPieces();
  const count = clampPieceCount(pieceCount || list.length || 0, 0);
  const opts = [`<option value="">${ft('fk.piece.selectPh', { fallback: 'Select piece…' })}</option>`];
  for (let n = 1; n <= Math.max(1, count); n += 1) {
    if (!count) break;
    const p = list.find((x) => Number(x.piece_number) === n);
    const done = p && String(p.status) === 'completed';
    const label = done
      ? ft('fk.piece.optionDone', { n, fallback: `Piece ${n} (completed)` })
      : ft('fk.piece.option', { n, fallback: `Piece ${n}` });
    opts.push(
      `<option value="${n}" ${pendingPiece != null && Number(pendingPiece) === n ? 'selected' : ''}${
        done ? ' disabled' : ''
      }>${escapeHtml(label)}</option>`
    );
  }
  els.fabPieceSelect.innerHTML = opts.join('');
  els.fabPieceSelect.disabled = !pendingTank || !count;
}

function renderFabEmployeeSelect() {
  if (!els.fabEmployeeSelect) return;
  const selected = new Set(fabPendingEmployeeIds.map(Number));
  const opts = [`<option value="">${ft('fk.employee.addPh', { fallback: 'Add employee…' })}</option>`];
  for (const e of fabShopEmployees) {
    if (selected.has(Number(e.id))) continue;
    opts.push(
      `<option value="${Number(e.id)}">${escapeHtml(e.name)}${e.code ? ` (${escapeHtml(e.code)})` : ''}</option>`
    );
  }
  els.fabEmployeeSelect.innerHTML = opts.join('');
  if (els.fabEmployeesEmpty) els.fabEmployeesEmpty.hidden = fabShopEmployees.length > 0;
}

function renderFabEmployeeChips() {
  if (!els.fabEmployeeChips) return;
  els.fabEmployeeChips.innerHTML = fabPendingEmployeeIds
    .map((id) => {
      const e =
        fabShopEmployees.find((x) => Number(x.id) === Number(id)) ||
        fabConfirmedEmployees.find((x) => Number(x.id) === Number(id));
      if (!e) return '';
      return `<button type="button" class="fab-chip ak-badge ak-badge--active" data-remove-emp="${Number(
        e.id || id
      )}">${escapeHtml(e.name)} ×</button>`;
    })
    .filter(Boolean)
    .join('');
  updateFabConfirmButton();
}

/** Confirm is enabled only after at least one eligible employee is added (Assembly pattern). */
function updateFabConfirmButton() {
  if (!els.btnFabConfirm) return;
  const canConfirm =
    Boolean(pendingTank) &&
    pendingPiece != null &&
    fabPendingEmployeeIds.length > 0 &&
    !fabConfirmBusy;
  els.btnFabConfirm.disabled = !canConfirm;
}

/** Clear the progressive selection form after Confirm; existing cards stay. */
function resetFabSelectionForm() {
  pendingTank = null;
  pendingPiece = null;
  fabPendingEmployeeIds = [];
  fabConfirmedEmployees = [];
  fabManagingEmployees = false;
  clearRetainedFabContext();
  if (els.fabPieceSelect) els.fabPieceSelect.value = '';
  if (els.fabEmployeeSelect) els.fabEmployeeSelect.value = '';
  if (els.fabEmployeeChips) els.fabEmployeeChips.innerHTML = '';
  if (els.fabManual) els.fabManual.value = '';
  updateFabConfirmButton();
}

/** Progressive steps: tank scan → piece → employees. Never show all at once. */
function renderFabProgressiveSteps() {
  if (!fabSimplified) return;
  const hasTank = Boolean(pendingTank);
  const hasPiece = hasTank && pendingPiece != null;
  const confirmedForPending = fabHasConfirmedCardForPending();

  if (els.fabTankInfo) {
    els.fabTankInfo.hidden = !hasTank;
    if (els.fabTankInfoValue) els.fabTankInfoValue.textContent = hasTank ? String(pendingTank) : '—';
  }
  if (els.fabPieceStep) {
    // Show piece step after tank; hide once this tank+piece is confirmed (card is primary).
    els.fabPieceStep.hidden = !hasTank || (confirmedForPending && hasPiece && !fabManagingEmployees);
  }
  if (els.fabEmployeeStep) {
    // Employees only after piece; hide after confirmed unless Add Employee on the card.
    els.fabEmployeeStep.hidden = !hasPiece || (confirmedForPending && !fabManagingEmployees);
  }
  if (els.fabScanForm) {
    // Keep scan available for controls / another tank; placeholder changes by step
    if (els.fabManual) {
      els.fabManual.placeholder = !hasTank
        ? 'Scan or enter tank number'
        : !hasPiece
          ? 'Or scan PIECE:n · STOP · RESUME'
          : 'STOP · RESUME · CONTROLS · next tank';
    }
  }
  // Progressive idle: only the tank scan field — no empty-state copy clutter.
  if (els.fabCardsEmpty) els.fabCardsEmpty.hidden = true;

  if (hasTank) renderFabPieceSelect();
  if (hasPiece && (!confirmedForPending || fabManagingEmployees)) {
    renderFabEmployeeSelect();
    renderFabEmployeeChips();
  } else {
    updateFabConfirmButton();
  }
}

function renderFabProductionCard(card) {
  const tankId = Number(card.tank_id);
  const piece = Number(card.piece_number) || 1;
  const key = fabCardKey(tankId, piece);
  const status = String(card.status || 'confirmed');
  const workers = card.workers || [];
  const names = workers
    .map((w) => w.name || '')
    .filter(Boolean)
    .join(', ');
  const readyTankComplete = Boolean(card.ready_for_tank_complete || status === 'ready_for_tank_complete' || card.all_pieces_complete);
  const notStarted = status === 'confirmed' && !card.labor_started && !readyTankComplete;
  const stateClass =
    status === 'running'
      ? 'is-working'
      : readyTankComplete && !card.labor_started
        ? 'is-ready-complete'
        : notStarted
          ? 'is-not-started'
          : status === 'lunch'
            ? 'is-lunch'
            : status === 'downtime' || status === 'qa_qc' || status === 'paused'
              ? `is-${status === 'paused' ? 'paused' : status}`
              : '';
  const badgeLabel = readyTankComplete && !card.labor_started
    ? ft('fk.status.readyTankComplete', { fallback: 'Ready for Tank Complete' })
    : notStarted
      ? ft('fk.status.notStarted', { fallback: 'NOT STARTED' })
      : ft(`fk.status.${status}`, { fallback: card.status_label || status });
  const badgeTone = readyTankComplete && !card.labor_started
    ? 'ready'
    : notStarted
      ? 'ready'
      : status === 'running'
        ? 'working'
        : status === 'lunch'
          ? 'lunch'
          : status === 'paused'
            ? 'paused'
            : status === 'downtime'
              ? 'downtime'
              : status === 'qa_qc'
                ? 'qa'
                : 'ready';
  const actions = [];
  if (notStarted && !readyTankComplete) {
    actions.push(
      `<button type="button" class="btn-primary btn-touch btn-touch--start-work" data-fab-action="start" data-tank-id="${tankId}" data-piece="${piece}" data-tank-number="${escapeHtml(
        card.tank_number || ''
      )}">${ft('fk.btn.start', { fallback: 'START' })}</button>`
    );
  }
  if (status === 'running') {
    actions.push(
      `<button type="button" class="btn-secondary btn-touch" data-fab-action="lunch" data-tank-id="${tankId}" data-piece="${piece}" data-tank-number="${escapeHtml(
        card.tank_number || ''
      )}">${ft('fk.btn.lunch', { fallback: 'Lunch' })}</button>`
    );
    actions.push(
      `<button type="button" class="btn-secondary btn-touch btn-touch--downtime" data-fab-action="downtime" data-tank-id="${tankId}" data-piece="${piece}" data-tank-number="${escapeHtml(
        card.tank_number || ''
      )}">${ft('fk.btn.downtime', { fallback: 'Downtime' })}</button>`
    );
  }
  if (status === 'lunch' || status === 'paused' || status === 'downtime') {
    actions.push(
      `<button type="button" class="btn-primary btn-touch" data-fab-action="resume" data-tank-id="${tankId}" data-piece="${piece}" data-tank-number="${escapeHtml(
        card.tank_number || ''
      )}">${ft('fk.btn.resume', { fallback: 'Resume' })}</button>`
    );
  }
  if (status === 'qa_qc') {
    actions.push(
      `<button type="button" class="btn-primary btn-touch btn-touch--resolve-qa" data-fab-action="resolve_qa" data-tank-id="${tankId}" data-piece="${piece}" data-tank-number="${escapeHtml(
        card.tank_number || ''
      )}">${ft('fk.btn.resolveQa', { fallback: 'Resolve QA/QC' })}</button>`
    );
  }
  if (card.labor_started || status === 'running' || status === 'paused' || status === 'downtime' || status === 'lunch') {
    actions.push(
      `<button type="button" class="btn-secondary btn-touch btn-touch--qa-qc" data-fab-action="qa_qc" data-tank-id="${tankId}" data-piece="${piece}" data-tank-number="${escapeHtml(
        card.tank_number || ''
      )}">${ft('fk.btn.qaqc', { fallback: 'QA/QC' })}</button>`
    );
    actions.push(
      `<button type="button" class="btn-secondary btn-touch" data-fab-action="correction" data-tank-id="${tankId}" data-piece="${piece}" data-tank-number="${escapeHtml(
        card.tank_number || ''
      )}">${ft('fk.btn.correction', { fallback: 'Correction' })}</button>`
    );
    actions.push(
      `<button type="button" class="btn-primary btn-touch btn-touch--piece-complete" data-fab-action="piece_complete" data-tank-id="${tankId}" data-piece="${piece}" data-tank-number="${escapeHtml(
        card.tank_number || ''
      )}">${ft('fk.btn.pieceComplete', { fallback: 'Piece Complete' })}</button>`
    );
    // Simplified FAB: Tank Complete is offered via the final-piece confirmation modal.
    // Do not show a redundant Tank Complete button on active/running production cards.
    actions.push(
      `<button type="button" class="btn-secondary btn-touch" data-fab-action="end_shift" data-tank-id="${tankId}" data-piece="${piece}" data-tank-number="${escapeHtml(
        card.tank_number || ''
      )}">${ft('fk.btn.endShift', { fallback: 'End Shift' })}</button>`
    );
  } else if (readyTankComplete) {
    // Fallback: Not Now / refresh / closed browser before confirming Tank Complete.
    actions.push(
      `<button type="button" class="btn-primary btn-touch btn-touch--tank-complete-fallback" data-fab-action="tank_complete" data-tank-id="${tankId}" data-piece="${piece}" data-tank-number="${escapeHtml(
        card.tank_number || ''
      )}">${ft('fk.btn.tankComplete', { fallback: 'Tank Complete' })}</button>`
    );
  }
  if (!(readyTankComplete && !workers.length && !card.labor_started)) {
    actions.push(
      `<button type="button" class="btn-secondary btn-touch" data-fab-action="manage_employees" data-tank-id="${tankId}" data-piece="${piece}" data-tank-number="${escapeHtml(
        card.tank_number || ''
      )}">${ft('fk.btn.addEmployee', { fallback: 'Add Employee' })}</button>`
    );
  }
  if (workers.length) {
    actions.push(
      `<button type="button" class="btn-secondary btn-touch btn-touch--employee-out" data-fab-action="employee_out" data-tank-id="${tankId}" data-piece="${piece}" data-tank-number="${escapeHtml(
        card.tank_number || ''
      )}">${ft('fk.btn.employeeOut', { fallback: 'Employee Out' })}</button>`
    );
  }
  actions.push(
    `<button type="button" class="btn-secondary btn-touch" data-fab-action="notes" data-tank-id="${tankId}" data-piece="${piece}" data-tank-number="${escapeHtml(
      card.tank_number || ''
    )}">${ft('fk.btn.notes', { fallback: 'Notes' })}</button>`
  );
  // Dome Install belongs on the production card when available for this tank.
  if (domeInstallAvailable || domeInstallMode) {
    actions.push(
      `<button type="button" class="btn-primary btn-touch btn-touch--bulkhead" data-fab-action="dome_install" data-tank-id="${tankId}" data-piece="${piece}" data-tank-number="${escapeHtml(
        card.tank_number || ''
      )}">${ft('fk.btn.domeInstall', { fallback: 'Dome Install' })}</button>`
    );
  }
  const prodDisplay = card.labor_started ? card.production_running_display || '—' : '—';
  const laborDisplay = card.labor_started ? card.labor_display || '—' : '—';
  return `<section class="ak-team-card fab-prod-card ${stateClass}" data-fab-card="${key}" data-tank-id="${tankId}" data-piece="${piece}">
    <div class="ak-team-head fab-prod-head">
      <div class="fab-prod-identity">
        <h2 class="fab-prod-tank">${ft('fk.tank', { fallback: 'Tank' })} ${escapeHtml(card.tank_number || '')}</h2>
        <p class="fab-prod-piece">${ft('fk.card.piece', { n: piece, fallback: `Piece ${piece}` })}</p>
      </div>
      <div class="ak-team-badges"><span class="ak-badge fab-prod-badge fab-badge--${badgeTone}">${escapeHtml(badgeLabel)}</span></div>
    </div>
    <p class="ak-roster fab-roster"><span class="ak-roster-label">${ft('fk.card.employees', { fallback: 'Employees' })}</span>${escapeHtml(names || '—')}</p>
    <div class="ak-metrics fab-metrics">
      <div class="ak-metric fab-metric"><span class="ak-metric-label fab-metric-label">${ft('fk.card.production', { fallback: 'Production' })}</span><span class="ak-metric-value fab-metric-value" data-fab-run="${key}">${escapeHtml(
        prodDisplay
      )}</span></div>
      <div class="ak-metric fab-metric"><span class="ak-metric-label fab-metric-label">${ft('fk.card.labor', { fallback: 'Labor' })}</span><span class="ak-metric-value fab-metric-value" data-fab-labor="${key}">${escapeHtml(
        laborDisplay
      )}</span></div>
    </div>
    <div class="wk-touch ak-team-actions fab-actions">${actions.join('')}</div>
  </section>`;
}

function renderFabProductionCards() {
  if (!els.fabProductionCards) return;
  const cards = fabProductionCards || [];
  if (els.fabCardsEmpty) els.fabCardsEmpty.hidden = true;
  if (!cards.length) {
    els.fabProductionCards.innerHTML = '';
    return;
  }
  els.fabProductionCards.innerHTML = cards.map(renderFabProductionCard).join('');
}

function renderFabSimplifiedUi() {
  setFabModeShell();
  renderFabProgressiveSteps();
  renderFabProductionCards();
  if (els.fabWorkflowTitle) {
    const confirmed = fabHasConfirmedCardForPending();
    if (!pendingTank) {
      els.fabWorkflowTitle.textContent = ft('fk.step.scanTank', { fallback: 'Fabrication — Scan Tank' });
      if (els.fabWorkflowSub)
        els.fabWorkflowSub.textContent = ft('fk.step.subTank', { fallback: 'Scan or enter a tank number. No team barcode required.' });
    } else if (pendingPiece == null) {
      els.fabWorkflowTitle.textContent = ft('fk.step.selectPiece', { fallback: 'Fabrication — Select Piece' });
      if (els.fabWorkflowSub)
        els.fabWorkflowSub.textContent = ft('fk.step.subPiece', {
          tank: pendingTank,
          fallback: `Tank ${pendingTank} selected. Choose a piece to continue.`,
        });
    } else if (!confirmed) {
      els.fabWorkflowTitle.textContent = ft('fk.step.selectEmployees', { fallback: 'Fabrication — Select Employees' });
      if (els.fabWorkflowSub)
        els.fabWorkflowSub.textContent = ft('fk.step.subEmployees', {
          tank: pendingTank,
          piece: pendingPiece,
          fallback: `Tank ${pendingTank} · Piece ${pendingPiece}: add employees, then Confirm. Labor starts only on START.`,
        });
    } else {
      els.fabWorkflowTitle.textContent = ft('fk.step.production', { fallback: 'Fabrication — Production' });
      if (els.fabWorkflowSub)
        els.fabWorkflowSub.textContent = ft('fk.step.subProduction', {
          fallback:
            'Press START on the card to begin production and labor. Use card controls for Lunch, Downtime, QA/QC, and Piece Complete.',
        });
    }
  }
  if (window.FactoryI18n && typeof window.FactoryI18n.applyDom === 'function') {
    window.FactoryI18n.applyDom(document.getElementById('fabSimplifiedRoot') || document);
  }
}

async function confirmFabEmployees() {
  if (fabConfirmBusy) return;
  if (!pendingTank) {
    fabWarn('Enter or scan a tank number first.');
    return;
  }
  if (pendingPiece == null) {
    fabWarn('Select a piece before confirming employees.');
    return;
  }
  if (!fabPendingEmployeeIds.length) {
    fabWarn('Select at least one employee before confirming.');
    return;
  }
  fabConfirmBusy = true;
  try {
    const { res, data } = await api(`${API}/fab/confirm`, {
      method: 'POST',
      body: JSON.stringify({
        tank_number: pendingTank,
        piece_number: pendingPiece,
        employee_ids: fabPendingEmployeeIds,
      }),
    });
    if (!res.ok || !data.ok) {
      fabWarn((data && data.message) || 'Could not confirm employees.');
      return;
    }
    fabFocusedCardKey = fabCardKey(data.tank_id, pendingPiece);
    // Reset selection form (Assembly-style); existing production cards remain.
    resetFabSelectionForm();
    fabWarn('Employees confirmed. Press START on the card to begin labor.', 'success');
    await loadConfig();
    renderFabSimplifiedUi();
  } finally {
    fabConfirmBusy = false;
    updateFabConfirmButton();
  }
}

async function startFabProduction(tankNumber, pieceNumber) {
  if (fabStartBusy) return;
  const tank = tankNumber || pendingTank;
  const piece = pieceNumber != null ? Number(pieceNumber) : pendingPiece;
  if (!tank || piece == null) {
    fabWarn('Tank and piece are required before START.');
    return;
  }
  fabStartBusy = true;
  try {
    const { res, data } = await api(`${API}/fab/start`, {
      method: 'POST',
      body: JSON.stringify({ tank_number: tank, piece_number: piece }),
    });
    if (!res.ok || !data.ok) {
      fabWarn((data && data.message) || 'Could not start Fabrication production.');
      return;
    }
    // Reset progressive form so the operator can immediately scan another tank or piece
    // while active production cards remain visible below.
    resetFabSelectionForm();
    fabWarn(data.confirmation_line || 'Fabrication Production started.', 'success');
    await loadConfig();
    renderFabSimplifiedUi();
  } finally {
    fabStartBusy = false;
  }
}

async function addFabPendingEmployeeFromSelect() {
  if (!els.fabEmployeeSelect) return;
  const id = Number(els.fabEmployeeSelect.value);
  if (!Number.isInteger(id) || id <= 0) return;
  // Mid-production add uses focused card / pending context.
  const runningCard = (fabProductionCards || []).find(
    (c) =>
      String(c.tank_number || '').toUpperCase() === String(pendingTank || '').toUpperCase() &&
      Number(c.piece_number) === Number(pendingPiece) &&
      c.labor_started
  );
  if (runningCard) {
    const { res, data } = await api(`${API}/fab/employees/add`, {
      method: 'POST',
      body: JSON.stringify({
        tank_id: runningCard.tank_id,
        piece_number: runningCard.piece_number,
        employee_id: id,
      }),
    });
    if (!res.ok || !data.ok) {
      fabWarn((data && data.message) || 'Could not add employee.');
      return;
    }
    fabManagingEmployees = false;
    resetFabSelectionForm();
    await loadConfig();
    renderFabSimplifiedUi();
    return;
  }
  if (!fabPendingEmployeeIds.some((x) => Number(x) === id)) fabPendingEmployeeIds.push(id);
  renderFabProgressiveSteps();
  updateFabConfirmButton();
}

async function fabCardAction(action, tankId, piece, tankNumber) {
  pendingTank = tankNumber || pendingTank;
  pendingPiece = piece != null ? Number(piece) : pendingPiece;
  fabFocusedCardKey = fabCardKey(tankId, piece);
  const pending = { tank: pendingTank, piece: pendingPiece };
  if (action === 'start') {
    await startFabProduction(pendingTank, pendingPiece);
    return;
  }
  if (action === 'manage_employees') {
    const targetCard = (fabProductionCards || []).find(
      (c) => Number(c.tank_id) === Number(tankId) && Number(c.piece_number) === Number(piece)
    );
    if (targetCard && !targetCard.labor_started && Array.isArray(targetCard.workers)) {
      fabPendingEmployeeIds = targetCard.workers
        .map((w) => Number(w.employee_id || w.id))
        .filter((n) => Number.isInteger(n) && n > 0);
    }
    fabManagingEmployees = true;
    renderFabProgressiveSteps();
    if (els.fabEmployeeSelect) els.fabEmployeeSelect.focus();
    fabWarn('Add an employee, then tap Add. On a running card, Add applies immediately.');
    return;
  }
  if (action === 'dome_install') {
    if (domeEls.ctaBtn) domeEls.ctaBtn.click();
    else if (typeof openDomePickModal === 'function') openDomePickModal();
    return;
  }
  if (action === 'employee_out') {
    await openEmployeeOutModal();
    return;
  }
  if (action === 'notes') {
    openNoteModal('general', 'Notes');
    return;
  }
  if (action === 'correction') {
    pendingCorrectionBarcode = 'PHASE:CORRECTIONS';
    openNoteModal('correction', 'Correction Notes');
    return;
  }
  if (action === 'downtime') {
    openDowntimeModal();
    return;
  }
  if (action === 'resolve_qa') {
    const card = (fabProductionCards || []).find(
      (c) => Number(c.tank_id) === Number(tankId) && Number(c.piece_number) === Number(piece)
    );
    qaResolveTarget = {
      tank_id: Number(tankId),
      tank_number: tankNumber || (card && card.tank_number) || null,
      piece_number: Number(piece),
      session_id: card && card.session && card.session.id != null ? Number(card.session.id) : null,
      alert_id:
        card && card.open_qa_qc && card.open_qa_qc.id != null
          ? Number(card.open_qa_qc.id)
          : card && card.session && card.session.open_qa_qc_id != null
            ? Number(card.session.open_qa_qc_id)
            : null,
    };
    openResolveQaQcModal();
    return;
  }
  const card = (fabProductionCards || []).find(
    (c) => Number(c.tank_id) === Number(tankId) && Number(c.piece_number) === Number(piece)
  );
  const barcodeMap = {
    lunch: 'STOP:LUNCH',
    resume: 'RESUME',
    qa_qc: 'ALERT:QA_QC',
    piece_complete: 'PHASE:PIECE_COMPLETE',
    tank_complete: 'PHASE:TANK_COMPLETE',
    end_shift: 'REASON:END_SHIFT',
  };
  const barcode = barcodeMap[action];
  if (!barcode) return;
  const data = await postAction({
    action: 'scan',
    barcode,
    pending,
    tank_id: tankId,
    piece_number: piece != null ? Number(piece) : null,
    session_id: card && card.session && card.session.id != null ? Number(card.session.id) : null,
    ...confirmerPayload(),
  });
  if (data) await consumeScanResult(data);
}

function renderPhaseSummary() {
  if (!els.phaseSummaryPanel || !els.phaseSummaryList) return;
  if (!phaseTimeSummary.length || (!session && !pendingTank)) {
    els.phaseSummaryPanel.hidden = true;
    els.phaseSummaryList.innerHTML = '';
    return;
  }
  els.phaseSummaryPanel.hidden = false;
  els.phaseSummaryList.innerHTML = phaseTimeSummary
    .map(
      (row) =>
        `<li class="wk-phase-summary-item wk-phase-summary-item--${row.status || 'not_started'}">${String(row.summary_line || row.phase_name || '')}</li>`
    )
    .join('');
}

function activeProductionCounts() {
  const list = openSessions.length ? openSessions : [];
  const tankKeys = new Set();
  for (const s of list) {
    const tid = Number(s.tank_id);
    if (Number.isInteger(tid) && tid > 0) {
      tankKeys.add(`id:${tid}`);
      continue;
    }
    const tn = String(s.tank_number || '').trim().toUpperCase();
    if (tn) tankKeys.add(`num:${tn}`);
  }
  return { tanks: tankKeys.size, pieces: list.length };
}

function activeTankNumber() {
  if (pendingTank) return pendingTank;
  if (session && session.tank_number) return session.tank_number;
  if (config && config.active_tank_number) return config.active_tank_number;
  return null;
}

function openSessionForPiece(pieceNum) {
  const tankNorm = activeTankNumber() ? String(activeTankNumber()).toUpperCase() : null;
  if (pieceNum == null) return null;
  const source = openSessions.length ? openSessions : tankOpenSessions;
  if (tankNorm) {
    return (
      source.find(
        (s) =>
          String(s.tank_number || '').toUpperCase() === tankNorm &&
          Number(s.piece_number || 1) === Number(pieceNum)
      ) || null
    );
  }
  return source.find((s) => Number(s.piece_number || 1) === Number(pieceNum)) || null;
}

function focusedSession() {
  const pieceNum = selectedPieceNumber();
  if (pieceNum != null) {
    return openSessionForPiece(pieceNum);
  }
  if (pendingIsDifferentTank()) return null;
  const tankNorm = activeTankNumber() ? String(activeTankNumber()).toUpperCase() : null;
  if (tankNorm) {
    const onTank = openSessions.filter(
      (s) => String(s.tank_number || '').toUpperCase() === tankNorm
    );
    if (onTank.length === 1) return onTank[0];
    if (onTank.length > 1) return null;
  }
  return openSessions.length === 1 ? openSessions[0] : null;
}

function pieceStatusLabel(pieceNum) {
  const pieceRow = configuredPieces().find((p) => Number(p.piece_number) === Number(pieceNum));
  if (pieceRow && String(pieceRow.status) === 'completed') return 'Complete';
  const sess = openSessionForPiece(pieceNum);
  if (!sess) return 'Not Started';
  const st = sess.status || 'running';
  const stopReason = String(sess.stop_reason || '').toLowerCase();
  if (st === 'running') return 'Running';
  if (stopReason === 'downtime') return 'Downtime';
  if (stopReason === 'qa_qc') return 'QA/QC';
  if (stopReason === 'break') return 'Break';
  if (stopReason === 'lunch') return 'Lunch';
  return sess.status_label || 'Paused';
}

function pieceElapsedDisplay(pieceNum) {
  const sess = openSessionForPiece(pieceNum);
  if (!sess || !sess.started_at) return '';
  const start = new Date(sess.started_at).getTime();
  if (Number.isNaN(start)) return '';
  let end = Date.now();
  if (sess.status === 'finished' && sess.finished_at) end = new Date(sess.finished_at).getTime();
  if (sess.status === 'stopped' && sess.stopped_at) end = new Date(sess.stopped_at).getTime();
  const paused = Number(sess.paused_ms) || 0;
  return fmtElapsed(Math.max(0, end - start - paused));
}

function closeRestorePieceModal() {
  restorePiecePending = null;
  restorePieceSubmitting = false;
  if (!els.restorePieceModal) return;
  els.restorePieceModal.classList.remove('show');
  els.restorePieceModal.hidden = true;
  if (els.btnConfirmRestorePiece) els.btnConfirmRestorePiece.disabled = false;
}

function openRestorePieceModal(pieceNum) {
  const n = Number(pieceNum);
  if (!Number.isInteger(n) || n < 1 || !els.restorePieceModal) return;
  const tank = pendingTank || activeTankNumber() || '—';
  restorePiecePending = { piece_number: n, tank_number: tank };
  restorePieceSubmitting = false;
  if (els.restorePieceTitle) els.restorePieceTitle.textContent = `Restore Piece ${n}`;
  if (els.restorePieceText) {
    els.restorePieceText.textContent =
      `Restore Piece ${n} to production?\n\n` +
      `Tank ${tank}\n\n` +
      'This will mark the piece as incomplete so work can continue.\n\n' +
      'Previously recorded labor history will be preserved.';
  }
  if (els.btnConfirmRestorePiece) els.btnConfirmRestorePiece.disabled = false;
  blurScanInputs();
  els.restorePieceModal.hidden = false;
  els.restorePieceModal.classList.add('show');
}

async function confirmRestorePiece() {
  if (!restorePiecePending || restorePieceSubmitting) return;
  restorePieceSubmitting = true;
  if (els.btnConfirmRestorePiece) els.btnConfirmRestorePiece.disabled = true;
  const pieceNum = Number(restorePiecePending.piece_number);
  const tankNum = restorePiecePending.tank_number;
  const data = await postAction({
    action: 'restore_piece',
    tank_number: tankNum,
    piece_number: pieceNum,
    ...confirmerPayload(),
  });
  restorePieceSubmitting = false;
  if (!data) {
    if (els.btnConfirmRestorePiece) els.btnConfirmRestorePiece.disabled = false;
    return;
  }
  closeRestorePieceModal();
  if (Array.isArray(data.pieces)) pieces = data.pieces;
  if (data.piece_count != null) pieceCount = Number(data.piece_count) || pieceCount;
  pendingPiece = pieceNum;
  warn(data.confirmation_line || data.message || `Piece ${pieceNum} restored.`);
  renderUi();
  if (isPieceSelectModalOpen()) renderPieceSelectList();
  focusScanInput();
}

function renderPieceStatusPanel() {
  if (!els.pieceStatusPanel) return;
  const list = configuredPieces();
  const tank = activeTankNumber();
  if (!list.length || !tank || domeInstallMode) {
    els.pieceStatusPanel.hidden = true;
    els.pieceStatusPanel.innerHTML = '';
    return;
  }
  const selected = selectedPieceNumber();
  els.pieceStatusPanel.hidden = false;
  els.pieceStatusPanel.innerHTML = list
    .map((p) => {
      const n = Number(p.piece_number);
      const done = String(p.status) === 'completed';
      const status = pieceStatusLabel(n);
      const sess = openSessionForPiece(n);
      const phase = sess ? sess.phase_name || sess.activity_name || '—' : '—';
      const elapsed = pieceElapsedDisplay(n);
      const selectedCls = n === selected ? ' is-selected' : '';
      const runningCls = sess && sess.status === 'running' ? ' is-running' : '';
      const doneCls = done ? ' is-complete' : '';
      const detail = done
        ? 'Complete'
        : status === 'Not Started'
          ? 'Not Started'
          : `${phase}${elapsed ? ` — ${elapsed}` : ''} — ${status}`;
      const restoreBtn = done
        ? `<button type="button" class="wk-piece-restore-btn" data-restore-piece="${n}">Undo Complete</button>`
        : '';
      return `<div class="wk-piece-status${selectedCls}${runningCls}${doneCls}" data-piece="${n}">
        <div class="wk-piece-status-head"><span>Piece ${n}</span>${restoreBtn}</div>
        <div class="wk-piece-status-body">${detail}</div>
      </div>`;
    })
    .join('');
  els.pieceStatusPanel.querySelectorAll('[data-restore-piece]').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const n = Number(btn.getAttribute('data-restore-piece'));
      if (!Number.isInteger(n)) return;
      openRestorePieceModal(n);
    });
  });
  els.pieceStatusPanel.querySelectorAll('[data-piece]').forEach((row) => {
    row.addEventListener('mousedown', (e) => e.preventDefault());
    row.addEventListener('click', () => {
      const n = Number(row.getAttribute('data-piece'));
      if (!Number.isInteger(n)) return;
      blurScanInputs();
      void postAction({
        action: 'scan',
        barcode: `PIECE:${n}`,
        pending: { tank: pendingTank || activeTankNumber(), piece: pendingPiece },
        ...confirmerPayload(),
      }).then((data) => {
        if (data) void consumeScanResult(data);
        focusScanInput();
      });
    });
  });
}

function configuredPieces() {
  const count = clampPieceCount(pieceCount || pieces.length || 0, 0);
  if (!count) return pieces.slice();
  return pieces.filter((p) => Number(p.piece_number) >= 1 && Number(p.piece_number) <= count);
}

function pendingIsDifferentTank() {
  if (!pendingTank) return false;
  if (!session) return true;
  return String(session.tank_number || '').toUpperCase() !== String(pendingTank).toUpperCase();
}

function selectedPieceNumber() {
  if (pendingIsDifferentTank()) {
    return pendingPiece != null ? Number(pendingPiece) : null;
  }
  if (pendingPiece != null) return Number(pendingPiece);
  if (session) return Number(session.piece_number) || null;
  return null;
}

function renderReworkBanner() {
  if (!els.reworkBanner) return;
  if (!tankReworkRequired || !pendingTank) {
    els.reworkBanner.hidden = true;
    if (els.reworkFailNote) els.reworkFailNote.textContent = '';
    return;
  }
  els.reworkBanner.hidden = false;
  if (els.reworkFailNote) {
    const note = String(latestFailureNote || '').trim();
    els.reworkFailNote.textContent = note
      ? `QA/QC fail note: ${note}`
      : 'QA/QC failed this tank — select Piece, then Correction/phase.';
  }
}

function renderPieceTouchButtons() {
  // Piece selection after tank scan uses the Piece Selection modal.
  // Keep status panel for multi-piece visibility; hide inline piece buttons.
  if (!els.pieceTouchButtons) return;
  els.pieceTouchButtons.innerHTML = '';
  els.pieceTouchButtons.hidden = true;
}

function renderPieces() {
  if (!els.pieceChips) return;
  const list = configuredPieces();
  if (!list.length || domeInstallMode) {
    els.pieceChips.hidden = true;
    els.pieceChips.innerHTML = '';
    renderPieceTouchButtons();
    return;
  }
  els.pieceChips.hidden = false;
  const current = selectedPieceNumber();
  els.pieceChips.innerHTML = list
    .map((p) => {
      const n = Number(p.piece_number);
      let cls = 'wk-piece-chip';
      if (p.status === 'completed') cls += ' done';
      else if (n === current) cls += ' current';
      return `<span class="${cls}">Piece ${n}${p.status === 'completed' ? ' ✓' : ''}</span>`;
    })
    .join('');
  renderPieceTouchButtons();
}

function selectedContextKey() {
  const focused = focusedSession();
  if (focused && !pendingIsDifferentTank()) {
    return `${Number(focused.tank_id)}:${Number(focused.piece_number) || 1}`;
  }
  if (pendingTank && pendingPiece != null) {
    const match = openSessions.find(
      (s) =>
        String(s.tank_number || '').toUpperCase() === String(pendingTank).toUpperCase() &&
        Number(s.piece_number || 1) === Number(pendingPiece)
    );
    if (match) return `${Number(match.tank_id)}:${Number(match.piece_number) || 1}`;
    // Retained FAB focus after Dome Install finish (no open session yet).
    const retainedId =
      config && config.active_tank_id != null ? Number(config.active_tank_id) : null;
    const activeNorm = config && config.active_tank_number
      ? String(config.active_tank_number).toUpperCase()
      : '';
    if (
      retainedId &&
      activeNorm &&
      String(pendingTank).toUpperCase() === activeNorm
    ) {
      return `${retainedId}:${Number(pendingPiece)}`;
    }
  }
  return null;
}

const RETAINED_FAB_CONTEXT_KEY = 'fsc_fab_retained_context';

function saveRetainedFabContext(tankNumber, pieceNumber) {
  if (!tankNumber || pieceNumber == null) return;
  try {
    const slug =
      (config && config.machine && (config.machine.slug || config.machine.kiosk_slug)) ||
      localStorage.getItem(KIOSK_SLUG_KEY) ||
      '';
    sessionStorage.setItem(
      RETAINED_FAB_CONTEXT_KEY,
      JSON.stringify({
        slug: String(slug),
        tank: String(tankNumber).toUpperCase(),
        piece: Number(pieceNumber),
      })
    );
  } catch (_err) {
    /* ignore */
  }
}

function clearRetainedFabContext() {
  try {
    sessionStorage.removeItem(RETAINED_FAB_CONTEXT_KEY);
  } catch (_err) {
    /* ignore */
  }
}

function readRetainedFabContext() {
  try {
    const raw = sessionStorage.getItem(RETAINED_FAB_CONTEXT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.tank || parsed.piece == null) return null;
    const slug =
      (config && config.machine && (config.machine.slug || config.machine.kiosk_slug)) ||
      localStorage.getItem(KIOSK_SLUG_KEY) ||
      '';
    if (parsed.slug && slug && String(parsed.slug) !== String(slug)) return null;
    return { tank: String(parsed.tank).toUpperCase(), piece: Number(parsed.piece) };
  } catch (_err) {
    return null;
  }
}

/**
 * Display-only card for machines.active_tank_id when that tank/piece has no open session
 * (e.g. after Finish Dome Install). Does not invent a machine_session.
 */
function retainedActiveTankCard(seenKeys) {
  const tankId = config && config.active_tank_id != null ? Number(config.active_tank_id) : null;
  const tankNumber = pendingTank || (config && config.active_tank_number) || null;
  if (!Number.isInteger(tankId) || tankId <= 0 || !tankNumber) return null;
  if (openSessions.some((s) => Number(s.tank_id) === tankId)) {
    // Another piece on this tank is already shown via open sessions — only add
    // a retained card when the focused piece itself has no open session.
    if (pendingPiece == null) return null;
    if (
      openSessions.some(
        (s) =>
          Number(s.tank_id) === tankId && Number(s.piece_number || 1) === Number(pendingPiece)
      )
    ) {
      return null;
    }
  }
  let pieceNum = pendingPiece != null ? Number(pendingPiece) : null;
  if (pieceNum == null && config && config.active_piece_number != null) {
    pieceNum = Number(config.active_piece_number);
  }
  if (pieceNum == null || !Number.isInteger(pieceNum) || pieceNum < 1) return null;
  const key = `${tankId}:${pieceNum}`;
  if (seenKeys && seenKeys.has(key)) return null;
  return {
    kind: 'retained',
    tankId,
    pieceNum,
    tankNumber: String(tankNumber),
    sessionId: null,
    statusClass: 'idle',
    // Same card shape as running sessions: Tank · Piece · status/phase slot.
    label: `Tank ${tankNumber} · Piece ${pieceNum} · Idle`,
  };
}

function renderOpenTanks() {
  if (!els.openTanksPanel) return;
  const seen = new Set();
  const cards = [];
  for (const s of openSessions) {
    const tankId = Number(s.tank_id);
    const pieceNum = Number(s.piece_number) || 1;
    const key = `${tankId}:${pieceNum}`;
    seen.add(key);
    const tankLevel = String(s.activity_code || s.phase_code || '').toUpperCase() === 'DOME_INSTALL';
    cards.push({
      kind: 'session',
      tankId,
      pieceNum,
      tankNumber: s.tank_number,
      sessionId: s.id != null ? Number(s.id) : null,
      statusClass: statusClassForSession(s),
      label: `Tank ${String(s.tank_number || '')}${tankLevel ? '' : ` · Piece ${pieceNum}`} · ${String(s.phase_name || s.activity_name || '')}`,
    });
  }
  const retained = retainedActiveTankCard(seen);
  if (retained) {
    seen.add(`${retained.tankId}:${retained.pieceNum}`);
    cards.push(retained);
  }
  if (!cards.length) {
    els.openTanksPanel.hidden = true;
    els.openTanksPanel.innerHTML = '';
    return;
  }
  els.openTanksPanel.hidden = false;
  const selectedKey = selectedContextKey();
  els.openTanksPanel.innerHTML = cards
    .map((c) => {
      const key = `${c.tankId}:${c.pieceNum}`;
      const active = selectedKey && key === selectedKey ? ' is-active' : '';
      const stCls = ` is-${c.statusClass || 'idle'}`;
      const sessionId = c.sessionId != null ? c.sessionId : '';
      const retainedAttr = c.kind === 'retained' ? ' data-retained="1"' : '';
      return `<button type="button" class="btn-secondary wk-open-tank-btn${active}${stCls}" data-tank-id="${c.tankId}" data-piece-number="${c.pieceNum}" data-session-id="${sessionId}"${retainedAttr} aria-pressed="${active ? 'true' : 'false'}">
        ${c.label}
      </button>`;
    })
    .join('');
  els.openTanksPanel.querySelectorAll('[data-tank-id]').forEach((btn) => {
    // Keep keyboard focus on the scan input (USB scanner ready); avoid mobile keyboard.
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      void selectActiveContext({
        tankId: Number(btn.getAttribute('data-tank-id')),
        pieceNumber: Number(btn.getAttribute('data-piece-number')),
        sessionId: Number(btn.getAttribute('data-session-id')) || null,
        retained: btn.getAttribute('data-retained') === '1',
      });
    });
  });
}

/**
 * Selection-only context switch among already-open sessions on this winder.
 * Does not start/stop sessions, change phase, or alter labor — only focuses UI.
 */
async function selectActiveContext({ tankId, pieceNumber, sessionId, retained }) {
  const tid = Number(tankId);
  const pieceNum = Number(pieceNumber);
  if (!Number.isInteger(tid) || tid <= 0 || !Number.isInteger(pieceNum) || pieceNum < 1) {
    warn('Invalid tank/piece context.');
    focusScanInput();
    return;
  }

  const localMatch =
    openSessions.find((s) => {
      if (Number(s.tank_id) !== tid) return false;
      if (Number(s.piece_number || 1) !== pieceNum) return false;
      if (sessionId != null && Number.isInteger(Number(sessionId)) && Number(sessionId) > 0) {
        return Number(s.id) === Number(sessionId);
      }
      return true;
    }) || null;

  if (!localMatch) {
    // Retained after Dome Install finish: focus only — no open session / no labor change.
    const isRetained =
      retained === true ||
      (config &&
        Number(config.active_tank_id) === tid &&
        (!openSessions.length ||
          !openSessions.some(
            (s) => Number(s.tank_id) === tid && Number(s.piece_number || 1) === pieceNum
          )));
    if (isRetained) {
      if (config && config.active_tank_number) pendingTank = config.active_tank_number;
      pendingPiece = pieceNum;
      if (pendingTank) saveRetainedFabContext(pendingTank, pendingPiece);
      warn(`Tank ${pendingTank || tid} · Piece ${pendingPiece}: ready for next phase.`);
      renderUi();
      focusScanInput();
      return;
    }
    warn('That tank/piece is not an active context on this winder.');
    focusScanInput();
    return;
  }

  const data = await postAction({
    action: 'switch_tank',
    tank_id: tid,
    piece_number: pieceNum,
    session_id: localMatch.id != null ? Number(localMatch.id) : sessionId,
  });
  if (!data) {
    focusScanInput();
    return;
  }
  await consumeScanResult(data);
  focusScanInput();
}

async function switchTank(tankId) {
  const onTank = openSessions.filter((s) => Number(s.tank_id) === Number(tankId));
  const preferred =
    onTank.find((s) => pendingPiece != null && Number(s.piece_number || 1) === Number(pendingPiece)) ||
    onTank[0] ||
    null;
  if (!preferred) {
    warn('That tank is not an active context on this winder.');
    focusScanInput();
    return;
  }
  await selectActiveContext({
    tankId: Number(preferred.tank_id),
    pieceNumber: Number(preferred.piece_number) || 1,
    sessionId: preferred.id != null ? Number(preferred.id) : null,
  });
}

function tankTotalMs() {
  return phaseTimeSummary.reduce((sum, row) => {
    if (row.counts_toward_tank_total === false) return sum;
    return sum + (Number(row.total_duration_ms) || 0);
  }, 0);
}

function sessionCountsTowardTankTotal() {
  if (!session) return false;
  const code = String(session.phase_code || session.activity_code || '').toUpperCase();
  if (code === 'PREP_CLEANUP' || code === 'PART_COMPLETE' || code === 'PIECE_COMPLETE' || code === 'TANK_COMPLETE') {
    return false;
  }
  const row = phaseTimeSummary.find((r) => String(r.phase_code || '').toUpperCase() === code);
  if (row && row.counts_toward_tank_total === false) return false;
  return true;
}

function fmtTankTotal(ms) {
  const totalMin = Math.floor(Math.max(0, Number(ms) || 0) / 60000);
  if (totalMin < 1) return '0m';
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  return `${m}m`;
}

function tickElapsed() {
  if (fabSimplified) {
    for (const card of fabProductionCards || []) {
      if (!card.session || card.session.status !== 'running' || !card.session.started_at) continue;
      const key = fabCardKey(card.tank_id, card.piece_number);
      const start = new Date(card.session.started_at).getTime();
      if (Number.isNaN(start)) continue;
      const paused = Number(card.session.paused_ms) || 0;
      const runEl = document.querySelector(`[data-fab-run="${key}"]`);
      if (runEl) runEl.textContent = fmtElapsed(Math.max(0, Date.now() - start - paused));
    }
    return;
  }
  if (!els.valElapsed) return;
  const display = focusedSession();
  if (!display) {
    els.valElapsed.textContent = '—';
    if (els.valTankTotal && !openSessions.length) els.valTankTotal.textContent = '—';
    return;
  }
  session = display;
  const start = new Date(display.started_at).getTime();
  if (Number.isNaN(start)) return;
  let end = Date.now();
  if (display.status === 'finished' && display.finished_at) end = new Date(display.finished_at).getTime();
  if (display.status === 'stopped' && display.stopped_at) end = new Date(display.stopped_at).getTime();
  const paused = Number(display.paused_ms) || 0;
  const phaseMs = Math.max(0, end - start - paused);
  els.valElapsed.textContent = fmtElapsed(phaseMs);
  if (els.valTankTotal) {
    const summaryMs = tankTotalMs();
    let liveMs = summaryMs;
    if (display.status === 'running' && sessionCountsTowardTankTotal() && Number.isFinite(Number(display.elapsed_ms))) {
      liveMs = summaryMs - Number(display.elapsed_ms) + phaseMs;
    }
    els.valTankTotal.textContent = fmtTankTotal(liveMs > 0 ? liveMs : sessionCountsTowardTankTotal() ? phaseMs : summaryMs);
  }
}

function renderPhases() {
  if (!els.phaseButtons) return;
  els.phaseButtons.innerHTML = '';
  for (const ph of phases) {
    if (ph.completes || ph.piece_complete) continue;
    if (domeInstallMode && String(ph.code || '').toUpperCase() !== 'DOME_INSTALL') continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-secondary selection-btn';
    btn.textContent = ph.label;
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      els.phasePanel.hidden = true;
      void onPhaseSelected(ph);
    });
    els.phaseButtons.appendChild(btn);
  }
}

function renderUi() {
  setFabModeShell();
  if (fabSimplified) {
    // Assembly-style simplified path — do not render legacy team/phase chrome.
    if (els.domeInstallPanel && els.fabDomeInstallPanel) {
      // Keep dome install markup in the simplified shell when active.
    }
    renderDomeInstallPanel();
    renderFabSimplifiedUi();
    tickElapsed();
    return;
  }

  if (els.labelTeam) els.labelTeam.textContent = 'Team';
  if (els.labelPhase) els.labelPhase.textContent = 'Current Phase';
  if (els.labelElapsed) els.labelElapsed.textContent = 'Current Phase Time';
  if (els.manual) els.manual.placeholder = 'TEAM · TANK · PHASE · STOP · RESUME';

  renderAssignment();
  renderOpenTanks();
  renderPieces();
  renderPieceStatusPanel();
  renderQaQcUi();
  renderReworkBanner();
  renderDomeInstallPanel();
  renderDomeInstallCta();

  const displaySession = focusedSession();

  if (els.valPiece) {
    const n = selectedPieceNumber();
    const tankLevel =
      displaySession && String(displaySession.activity_code || displaySession.phase_code || '').toUpperCase() === 'DOME_INSTALL';
    els.valPiece.textContent = n && !tankLevel ? `Piece ${n}` : '—';
  }

  // Multi-tank: an open session must not block configuring another scanned tank.
  const configuringNewTank = pendingIsDifferentTank();
  const tankNorm = activeTankNumber() ? String(activeTankNumber()).toUpperCase() : null;
  const activeOnTank = tankNorm
    ? openSessions.filter((s) => String(s.tank_number || '').toUpperCase() === tankNorm)
    : [];
  const hasTeamContext = Boolean(assignment);

  if (!displaySession && activeOnTank.length > 1 && !configuringNewTank && hasTeamContext && !pendingPiece) {
    els.valTeam.textContent = assignment.team_name;
    els.valTank.textContent = activeTankNumber() || '—';
    els.valPhase.textContent = `${activeOnTank.length} pieces active`;
    els.valStatus.textContent = 'Running';
    els.valStatus.className = 'wk-value wk-value--running';
    els.pendingPanel.hidden = true;
    els.phasePanel.hidden = true;
    els.workflowTitle.textContent = 'Multiple pieces running';
    els.workflowSub.textContent =
      'Select the target piece above, then scan a phase. All running pieces stay active.';
    if (els.valElapsed) els.valElapsed.textContent = '—';
    renderPhaseSummary();
    return;
  }

  if (displaySession && !configuringNewTank) {
    els.valTeam.textContent = displaySession.team_name || (assignment ? assignment.team_name : '—');
    els.valTank.textContent = displaySession.tank_number || pendingTank || '—';
    els.valPhase.textContent = displaySession.phase_name || displaySession.activity_name || '—';
    const st = displaySession.status || 'running';
    const stopReason = String(displaySession.stop_reason || '').toLowerCase();
    els.valStatus.textContent = tankReworkRequired
      ? 'Rework Required'
      : sessionStatusLabel(st, displaySession.status_label);
    els.valStatus.className = statusCssClass(displaySession);
    els.pendingPanel.hidden = true;
    els.phasePanel.hidden = true;
    els.workflowTitle.textContent = tankReworkRequired
      ? 'Rework Required'
      : stopReason === 'qa_qc'
        ? 'QA/QC in progress'
        : 'Production in progress';
    if (pendingConfirmer) {
      els.workflowSub.textContent = `${pendingConfirmer.name} will confirm completion — scan Piece/Tank Complete or tap a button.`;
    } else if (stopReason === 'qa_qc') {
      els.workflowSub.textContent =
        'QA/QC Issue Open. Scan QA_QC_RESOLVE or tap Resolve QA/QC to resume this piece (other tanks continue).';
    } else if (st === 'stopped' && stopReason === 'downtime') {
      els.workflowSub.textContent = 'Selected piece is on Downtime. Tap Resume to continue only this piece.';
    } else if (st === 'stopped') {
      els.workflowSub.textContent = 'Paused. Scan RESUME or tap Resume to continue all paused tanks on this Winder.';
    } else {
      els.workflowSub.textContent =
        'Scan phase / piece / tank complete, or use touch buttons. Select piece above before changing phase.';
    }
    session = displaySession;
    renderPhaseSummary();
    tickElapsed();
    return;
  }

  els.pendingPanel.hidden = true;
  if (!configuringNewTank) pendingConfirmer = null;
  els.valElapsed.textContent = '—';
  if (els.valTankTotal) els.valTankTotal.textContent = '—';

  els.valTeam.textContent = assignment ? assignment.team_name : '—';
  els.valTank.textContent = pendingTank || '—';
  els.valPhase.textContent = '—';
  const retainedIdle =
    Boolean(pendingTank) &&
    pendingPiece != null &&
    !configuringNewTank &&
    !(displaySession && !configuringNewTank);
  els.valStatus.textContent =
    configuringNewTank && openSessions.length
      ? 'Adding tank'
      : retainedIdle
        ? 'Idle — Waiting for Next Phase'
        : 'Idle';
  els.valStatus.className = 'wk-value wk-value--idle';
  if (retainedIdle) els.valPhase.textContent = 'Idle';

  if (!hasTeamContext) {
    els.workflowTitle.textContent = 'Scan Team barcode';
    els.workflowSub.textContent = 'Please scan a Team barcode first. This assigns the team to this machine for today.';
    els.phasePanel.hidden = true;
    if (els.phaseSummaryPanel) els.phaseSummaryPanel.hidden = true;
    return;
  }

  if (!pendingTank) {
    els.workflowTitle.textContent = 'Scan Tank barcode';
    const { tanks, pieces } = activeProductionCounts();
    els.workflowSub.textContent = tanks
      ? `Team ${assignment.team_name} assigned. ${tanks} tank${tanks === 1 ? '' : 's'} active${pieces !== tanks ? ` (${pieces} piece${pieces === 1 ? '' : 's'})` : ''} — scan another Tank to add, or tap one above to select.`
      : `Team ${assignment.team_name} assigned. Scan a Tank to begin or resume. Touch buttons available anytime.`;
    els.phasePanel.hidden = true;
    if (els.phaseSummaryPanel) els.phaseSummaryPanel.hidden = true;
    return;
  }

  if (domeInstallMode) {
    const tankNormDome = String(pendingTank).toUpperCase();
    const running =
      (domeInstalls || []).find((i) => i && i.status === 'in_progress' && String(i.tank_number || '').toUpperCase() === tankNormDome) ||
      domeInstallInProgress;
    els.valStatus.textContent = domeTr('fdi.readyStatus');
    if (els.valPiece) els.valPiece.textContent = '—';
    els.workflowTitle.textContent = domeTr('fdi.readyMode');
    els.workflowSub.textContent = running
      ? domeTr('fdi.inProgress', { tank: pendingTank, dome: running.dome_number })
      : domeTr('fdi.tapDomeInstall', { tank: pendingTank });
    els.phasePanel.hidden = Boolean(running);
    if (els.phaseSummaryPanel) els.phaseSummaryPanel.hidden = true;
    if (!running) renderPhases();
    return;
  }

  if (pendingPiece == null) {
    const count = clampPieceCount(pieceCount || configuredPieces().length || 1, 1) || 1;
    els.workflowTitle.textContent = tankReworkRequired ? 'Rework Required — Select Piece' : 'Select Piece';
    els.workflowSub.textContent = tankReworkRequired
      ? count <= 1
        ? `Tank ${pendingTank}: Rework Required — select Piece 1, then Correction/phase.`
        : `Tank ${pendingTank}: Rework Required — select Piece 1–${count}, then Correction/phase.`
      : count <= 1
        ? `Tank ${pendingTank}: select Piece 1 to continue.`
        : `Tank ${pendingTank}: select Piece 1–${count}.`;
    els.phasePanel.hidden = true;
    if (els.phaseSummaryPanel) els.phaseSummaryPanel.hidden = true;
    return;
  }

  if (els.valPiece) els.valPiece.textContent = `Piece ${pendingPiece}`;

  if (resumablePhase) {
    els.workflowTitle.textContent = tankReworkRequired
      ? 'Rework Required — Scan Phase or RESUME'
      : 'Scan Phase or RESUME';
    els.workflowSub.textContent = `Tank ${pendingTank} · Piece ${pendingPiece}: scan RESUME to continue ${resumablePhase}, or scan a new Phase.`;
  } else {
    els.workflowTitle.textContent = tankReworkRequired
      ? 'Rework Required — Select Correction / Phase'
      : 'Idle — Waiting for Next Phase';
    els.workflowSub.textContent = configuringNewTank
      ? `Tank ${pendingTank} · Piece ${pendingPiece}: scan a Phase to add this tank (other active tanks stay running).`
      : tankReworkRequired
        ? `Tank ${pendingTank} · Piece ${pendingPiece}: select Correction or phase, then Tank Complete when rework is done.`
        : `Tank ${pendingTank} · Piece ${pendingPiece}: tap Change Phase to continue FAB work (timer starts when the next phase starts).`;
  }
  // Keep the original wk-grid Tank Card visible; phase choices stay on Change Phase / phase panel.
  els.phasePanel.hidden = false;
  renderPhases();
  renderPhaseSummary();
}

async function loadConfig() {
  const { res, data } = await api(`${API}/config`, { cache: 'no-store' });
  if (res.status === 401 || res.status === 403) {
    window.location.href = '/kiosk-login';
    return;
  }
  if (!res.ok || !data.ok) {
    warn((data && data.message) || 'Could not load kiosk.');
    return;
  }
  config = data;
  phases = data.phases || [];
  openSessions = data.open_sessions || [];
  tankOpenSessions = data.tank_open_sessions || [];
  {
    // Do not clobber in-progress tank/piece selection with a stale config poll.
    // After tank_selected (especially rework with no open session yet), config may
    // still point at a previous active_tank_id and return empty/wrong pieces.
    const incomingPieces = Array.isArray(data.pieces) ? data.pieces : [];
    const incomingCount = Number(data.piece_count) || 0;
    const pendingNorm = pendingTank ? String(pendingTank).toUpperCase() : '';
    const activeNorm = data.active_tank_number ? String(data.active_tank_number).toUpperCase() : '';
    const configMatchesPending = !pendingNorm || !activeNorm || pendingNorm === activeNorm;
    const preserveLocalPieces =
      Boolean(pendingTank) &&
      (!configMatchesPending || (incomingPieces.length === 0 && pieces.length > 0));
    if (!preserveLocalPieces) {
      pieces = incomingPieces;
      pieceCount = incomingCount || pieces.length || pieceCount || 0;
    } else if (incomingCount && configMatchesPending) {
      pieceCount = incomingCount;
    }
  }
  assignment = data.assignment || null;
  domeInstalls = Array.isArray(data.dome_installs) ? data.dome_installs : [];
  if (
    data.active_tank_number &&
    (!pendingTank || String(pendingTank).toUpperCase() === String(data.active_tank_number).toUpperCase())
  ) {
    const wasDome = domeInstallMode;
    domeInstallMode = data.active_tank_dome_install === true;
    if (data.active_tank_dome_install_available != null) {
      domeInstallAvailable = data.active_tank_dome_install_available === true;
    }
    if (domeInstallMode) {
      pendingPiece = null;
      tankReworkRequired = false;
    } else if (wasDome) {
      domeInstallInProgress = null;
    }
  }
  phaseTimeSummary = data.phase_time_summary || [];
  downtimeReasons = data.downtime_reasons || downtimeReasons;
  openQaQc = data.open_qa_qc || null;
  if (
    !openQaQc &&
    session &&
    String(session.stop_reason || '').toLowerCase() === 'qa_qc'
  ) {
    openQaQc = {
      status: 'open',
      reported_at: session.stopped_at || null,
      phase_name: session.phase_name || session.activity_name || null,
      phase_code: session.activity_code || null,
      piece_number: session.piece_number != null ? Number(session.piece_number) : null,
      issue_note: null,
      notes: null,
    };
  }
  fabSimplified = data.fab_simplified === true;
  fabShopEmployees = Array.isArray(data.fab_shop_employees) ? data.fab_shop_employees : [];
  fabProductionCards = Array.isArray(data.fab_production_cards) ? data.fab_production_cards : [];
  if (data.fab_confirmed && Array.isArray(data.fab_confirmed.employees)) {
    fabConfirmedEmployees = data.fab_confirmed.employees.map((e) => ({
      id: Number(e.employee_id || e.id),
      code: e.code || null,
      name: e.name,
      session_id: e.session_id != null ? Number(e.session_id) : null,
    }));
    // Progressive form owns fabPendingEmployeeIds — do not refill from confirmed cards.
  } else if (!fabSimplified) {
    fabConfirmedEmployees = [];
    fabPendingEmployeeIds = [];
    fabProductionCards = [];
  }
  setFabModeShell();
  if (!assignment && !fabSimplified) {
    pendingTank = null;
    pendingPiece = null;
    resumablePhase = null;
    tankReworkRequired = false;
    latestFailureNote = null;
    domeInstallMode = false;
    domeInstallAvailable = false;
  }
  if (data.pending && data.pending.tank) pendingTank = data.pending.tank;
  if (data.pending && data.pending.piece != null) pendingPiece = Number(data.pending.piece);
  if (Array.isArray(data.tank_open_sessions)) tankOpenSessions = data.tank_open_sessions;
  else if (pendingTank || data.active_tank_number) {
    const tankNorm = String(pendingTank || data.active_tank_number).toUpperCase();
    tankOpenSessions = openSessions.filter(
      (s) => String(s.tank_number || '').toUpperCase() === tankNorm
    );
  }
  session = focusedSession();
  const hadPendingTank = Boolean(pendingTank);
  // Legacy: restore tank from open/active work. Simplified FAB is progressive — do not
  // auto-fill pending tank/piece (that would skip the Scan Tank → Piece → Employees steps).
  // Existing production cards still render from fab_production_cards.
  if (!fabSimplified && !pendingTank && data.active_tank_number) {
    pendingTank = data.active_tank_number;
  }
  // Restore piece after Dome Install finish / refresh. Never override an explicit tank scan's
  // "select piece" step (hadPendingTank already true with pendingPiece cleared).
  if (!fabSimplified && pendingTank && pendingPiece == null) {
    const retained = readRetainedFabContext();
    if (retained && retained.tank === String(pendingTank).toUpperCase()) {
      pendingPiece = retained.piece;
    } else if (
      !hadPendingTank &&
      data.retained_fab_idle === true &&
      data.active_piece_number != null &&
      data.active_tank_number &&
      String(pendingTank).toUpperCase() === String(data.active_tank_number).toUpperCase()
    ) {
      pendingPiece = Number(data.active_piece_number);
    }
  }
  if (data.machine && data.machine.slug) {
    try {
      localStorage.setItem(KIOSK_SLUG_KEY, data.machine.slug);
    } catch (_err) {
      /* ignore */
    }
  }
  if (els.machineLabel && data.machine) els.machineLabel.textContent = data.machine.name;
  renderUi();
  // Keep auto-open and Piece-button modal in sync with the same render path.
  if (isPieceSelectModalOpen()) renderPieceSelectList();
}

async function postAction(body) {
  const { res, data } = await api(`${API}/action`, { method: 'POST', body: JSON.stringify(body) });
  if (!res.ok || !data.ok) {
    if (data && data.error === 'need_piece') {
      if (data.piece_count != null) pieceCount = Number(data.piece_count) || pieceCount;
      if (Array.isArray(data.pieces)) pieces = data.pieces;
      if (fabSimplified) renderFabSimplifiedUi();
      else openPieceSelectModal();
    }
    if (data && DOME_ONLY_ERRORS.has(data.error) && DOME_I18N) {
      warn(DOME_I18N.msg(data, { tank: pendingTank }));
      return null;
    }
    warn((data && data.message) || 'Action failed.');
    return null;
  }
  return data;
}

function applyAssignment(data) {
  if (Object.prototype.hasOwnProperty.call(data, 'assignment')) {
    assignment = data.assignment || assignment;
  }
}

async function onPhaseSelected(ph) {
  const data = await postAction({
    action: 'scan',
    barcode: ph.barcode || ph.code,
    pending: { tank: pendingTank, piece: pendingPiece },
    ...confirmerPayload(),
  });
  if (data) await consumeScanResult(data);
  focusScanInput();
}

async function consumeScanResult(data) {
  applyAssignment(data);

  if (data.action === 'need_correction_note' || data.require_correction_note) {
    pendingCorrectionBarcode = 'PHASE:CORRECTIONS';
    openNoteModal('correction', 'Correction Notes');
    warn('Enter an optional correction note, then Save.');
    return;
  }
  if (data.action === 'confirmer' && data.employee) {
    pendingConfirmer = data.employee;
    warn(`Confirmer set: ${data.employee.name}.`);
    renderUi();
    focusScanInput();
    return;
  }
  if (data.action === 'employee_out_prompt') {
    await openEmployeeOutModal();
    return;
  }
  if (data.action === 'employee_out') {
    closeEmployeeOutModal();
    pendingConfirmer = null;
    warn(data.confirmation_line || `${(data.employee && data.employee.name) || 'Employee'} marked out.`);
    await loadConfig();
    focusScanInput();
    return;
  }
  if (data.action === 'employee_selected') {
    if (data.confirmer) pendingConfirmer = data.confirmer;
    else if (data.employee) pendingConfirmer = data.employee;
    warn(data.confirmation_line || `Selected Employee: ${(data.employee && data.employee.name) || 'Employee'}.`);
    renderUi();
    focusScanInput();
    return;
  }
  if (data.action === 'employee_transferred') {
    if (data.confirmer) pendingConfirmer = data.confirmer;
    else if (data.employee) pendingConfirmer = data.employee;
    warn(data.confirmation_line || `${(data.employee && data.employee.name) || 'Employee'} transferred.`);
    renderUi();
    focusScanInput();
    return;
  }
  if (data.action === 'dome_install_select') {
    closePieceSelectModal();
    // Exclusive mode only for legacy Ready-for-Dome tanks; FAB keeps normal piece UI.
    if (data.dome_install_exclusive === true || data.dome_install_mode === true) {
      domeInstallMode = true;
    }
    domeInstallAvailable = true;
    if (data.tank_number) pendingTank = data.tank_number;
    if (data.piece_number != null) pendingPiece = Number(data.piece_number);
    renderUi();
    openDomePickModal(data);
    return;
  }
  if (data.action === 'team_assigned') {
    closePieceSelectModal();
    domeInstallMode = false;
    domeInstallAvailable = false;
    clearRetainedFabContext();
    pendingTank = null;
    pendingPiece = null;
    resumablePhase = null;
    tankReworkRequired = false;
    latestFailureNote = null;
    warn(`Team ${data.assignment ? data.assignment.team_name : ''} assigned for today. Scan a Tank to begin.`);
    await loadConfig();
    return;
  }
  if (data.alert) {
    openQaQc = data.open_qa_qc || (data.alert.alert_type === 'qa_qc' ? data.alert : openQaQc);
    warn(data.confirmation_line || `${data.alert.alert_label} reported — manager notified.`);
    await loadConfig();
    return;
  }
  if (data.action === 'qa_qc_resolved') {
    openQaQc = null;
    if (data.session) session = data.session;
    warn(data.confirmation_line || 'QA/QC resolved — production resumed.');
    await loadConfig();
    return;
  }
  if (data.action === 'alert_resolved') {
    openQaQc = null;
    warn(data.confirmation_line || 'Alert resolved.');
    await loadConfig();
    return;
  }
  if (data.action === 'pause') {
    if (data.session) session = data.session;
    if (data.sessions) openSessions = data.sessions;
    if (fabSimplified && data.card_scoped) {
      fabWarn(data.confirmation_line || data.message || `${data.pause_label || 'Break'} applied to this card.`);
    } else {
      warn(data.confirmation_line || data.message || `${data.pause_label || 'Break'} applied to all active tanks.`);
    }
    await loadConfig();
    return;
  }
  if (data.action === 'downtime') {
    if (data.session) session = data.session;
    if (data.sessions) openSessions = data.sessions;
    if (fabSimplified) {
      fabWarn(data.confirmation_line || data.message || 'Downtime started for this card.');
    } else {
      warn(data.confirmation_line || data.message || 'Downtime started for selected tank.');
    }
    await loadConfig();
    return;
  }
  if (data.action === 'resume') {
    if (data.session) session = data.session;
    if (data.sessions) openSessions = data.sessions;
    if (!(fabSimplified && data.card_scoped)) {
      pendingTank = null;
      pendingPiece = null;
      resumablePhase = null;
      tankReworkRequired = false;
      latestFailureNote = null;
      domeInstallMode = false;
    }
    if (fabSimplified && data.card_scoped) {
      fabWarn(data.confirmation_line || data.message || 'Card resumed.');
    } else {
      warn(
        data.confirmation_line ||
          data.message ||
          (data.tank_specific
            ? 'Selected tank resumed.'
            : data.resumed_phase
              ? `Resumed ${data.resumed_phase}.`
              : 'Production resumed on all active tanks.')
      );
    }
    await loadConfig();
    return;
  }
  if (data.action === 'end_shift') {
    // Card-scoped FAB End Shift: refresh cards only — do not wipe the kiosk.
    if (fabSimplified && data.card_scoped) {
      fabWarn(
        data.confirmation_line ||
          data.message ||
          `End Shift — Tank ${data.tank_number || ''} · Piece ${data.piece_number || ''}. Press START for the next shift.`
      );
      await loadConfig();
      focusScanInput();
      return;
    }
    session = null;
    assignment = null;
    phaseTimeSummary = [];
    openSessions = [];
    clearRetainedFabContext();
    pendingTank = null;
    pendingPiece = null;
    resumablePhase = null;
    pendingConfirmer = null;
    tankReworkRequired = false;
    latestFailureNote = null;
    domeInstallMode = false;
    warn(
      data.confirmation_line ||
        data.message ||
        (data.tank_numbers && data.tank_numbers.length
          ? `End Shift applied. Stopped ${data.tank_numbers.length} tank(s) — phases preserved. Scan Team tomorrow to resume.`
          : 'End shift recorded. Scan Team tomorrow to begin.')
    );
    await loadConfig();
    return;
  }
  if (data.action === 'switch_tank') {
    domeInstallMode = false;
    // Selection only — keep other open sessions running; just focus this tank+piece.
    if (Array.isArray(data.open_sessions)) openSessions = data.open_sessions;
    if (Array.isArray(data.tank_open_sessions)) tankOpenSessions = data.tank_open_sessions;
    if (data.pieces) pieces = data.pieces;
    if (data.piece_count != null) pieceCount = Number(data.piece_count) || pieces.length;
    if (data.phase_time_summary) phaseTimeSummary = data.phase_time_summary;
    if (Object.prototype.hasOwnProperty.call(data, 'open_qa_qc')) openQaQc = data.open_qa_qc || null;
    pendingTank =
      (data.pending && data.pending.tank) ||
      (data.session && data.session.tank_number) ||
      pendingTank;
    pendingPiece =
      data.pending && data.pending.piece != null
        ? Number(data.pending.piece)
        : data.session
          ? Number(data.session.piece_number) || null
          : pendingPiece;
    resumablePhase = null;
    session = focusedSession() || data.session || null;
    warn(
      data.message ||
        (pendingTank && pendingPiece != null
          ? `Selected Tank ${pendingTank} · Piece ${pendingPiece}.`
          : 'Context selected.')
    );
    renderUi();
    // Refresh from server so timers/phase summary stay authoritative without mutating production.
    await loadConfig();
    if (data.pending && data.pending.tank) pendingTank = data.pending.tank;
    if (data.pending && data.pending.piece != null) pendingPiece = Number(data.pending.piece);
    if (Object.prototype.hasOwnProperty.call(data, 'open_qa_qc')) openQaQc = data.open_qa_qc || null;
    if (data.phase_time_summary) phaseTimeSummary = data.phase_time_summary;
    session = focusedSession() || data.session || session;
    renderUi();
    focusScanInput();
    return;
  }
  if (data.action === 'piece_selected') {
    closePieceSelectModal();
    if (data.session) session = data.session;
    if (data.pieces) pieces = data.pieces;
    if (data.piece_count != null) pieceCount = Number(data.piece_count) || pieces.length;
    if (data.pending && data.pending.tank) pendingTank = data.pending.tank;
    pendingPiece = data.piece_number != null ? Number(data.piece_number) : pendingPiece;
    domeInstallMode = data.dome_install_mode === true;
    if (Array.isArray(data.open_sessions)) openSessions = data.open_sessions;
    if (Array.isArray(data.tank_open_sessions)) tankOpenSessions = data.tank_open_sessions;
    else if (pendingTank) {
      const tankNorm = String(pendingTank).toUpperCase();
      tankOpenSessions = openSessions.filter(
        (s) => String(s.tank_number || '').toUpperCase() === tankNorm
      );
    }
    if (fabSimplified) {
      const msg =
        data.message && !/scan a phase/i.test(String(data.message))
          ? data.message
          : `Piece ${data.piece_number || pendingPiece || ''} selected. Add employees, then Confirm.`;
      fabWarn(msg);
    } else {
      warn(data.message || `Piece ${data.piece_number || ''} selected.`);
    }
    renderUi();
    focusScanInput();
    return;
  }
  if (data.action === 'tank_selected') {
    pendingTank = data.pending ? data.pending.tank : pendingTank;
    pendingPiece = data.pending && data.pending.piece != null ? Number(data.pending.piece) : null;
    fabManagingEmployees = false;
    fabPendingEmployeeIds = [];
    // Fresh tank scan requires explicit piece selection — drop prior Dome Install retain hint.
    if (pendingPiece == null) clearRetainedFabContext();
    else saveRetainedFabContext(pendingTank, pendingPiece);
    resumablePhase = data.resumable_phase || null;
    domeInstallMode = data.dome_install_mode === true;
    domeInstallAvailable =
      data.dome_install_available === true ||
      data.dome_install_mode === true ||
      data.active_tank_dome_install_available === true;
    tankReworkRequired =
      !domeInstallMode &&
      (data.rework_required === true || String(data.tank_status || '').toLowerCase() === 'rework_required');
    latestFailureNote =
      data.latest_failure_note ||
      (data.latest_test_failure && data.latest_test_failure.failure_note) ||
      null;
    if (Array.isArray(data.pieces)) pieces = data.pieces;
    if (data.piece_count != null) pieceCount = Number(data.piece_count) || pieces.length;
    if (Array.isArray(data.open_sessions)) openSessions = data.open_sessions;
    if (Array.isArray(data.tank_open_sessions)) tankOpenSessions = data.tank_open_sessions;
    else if (pendingTank) {
      const tankNorm = String(pendingTank).toUpperCase();
      tankOpenSessions = openSessions.filter(
        (s) => String(s.tank_number || '').toUpperCase() === tankNorm
      );
    }
    if (domeInstallMode) {
      // Legacy Ready-for-Dome: tank-level only — no Select Piece popup.
      closePieceSelectModal();
      pendingPiece = null;
      domeInstallInProgress = data.dome_install_in_progress || null;
      warn(
        domeInstallInProgress
          ? domeTr('fdi.inProgress', { tank: pendingTank, dome: domeInstallInProgress.dome_number })
          : domeTr('fdi.tapDomeInstall', { tank: pendingTank })
      );
      renderUi();
      return;
    }
    warn(data.message || `Tank ${pendingTank} selected.`);
    renderUi();
    if (pendingPiece == null && !fabSimplified) {
      // Legacy: same function as the Piece button — state above is fully committed first.
      openPieceSelectModal();
    }
    // Simplified FAB: progressive Piece step is shown by renderFabSimplifiedUi (no modal).
    return;
  }
  if (data.action === 'fab_employee_scanned' && data.employee) {
    if (!pendingTank || pendingPiece == null) {
      fabWarn('Select tank and piece before adding employees.');
      renderFabSimplifiedUi();
      focusScanInput();
      return;
    }
    const id = Number(data.employee.id);
    if (Number.isInteger(id) && id > 0 && !fabPendingEmployeeIds.some((x) => Number(x) === id)) {
      fabPendingEmployeeIds.push(id);
    }
    fabWarn(data.message || `${data.employee.name} added.`);
    renderFabSimplifiedUi();
    focusScanInput();
    return;
  }
  if (data.action === 'piece_complete') {
    pendingConfirmer = null;
    if (Array.isArray(data.open_sessions)) openSessions = data.open_sessions;
    if (data.pieces) pieces = data.pieces;
    if (data.tank_number) pendingTank = data.tank_number;
    session = focusedSession();
    const completedPieceNum =
      data.piece_number != null ? Number(data.piece_number) : pendingPiece != null ? Number(pendingPiece) : '';
    const offerTankComplete = Boolean(fabSimplified && data.all_pieces_complete);
    if (fabSimplified) {
      // Simplified: no next-piece auto-select (another kiosk may own that piece).
      // Return to scan + active cards; Tank Complete prompt handles the final-piece path.
      const successMsg = ft('fk.msg.pieceCompleted', {
        n: String(completedPieceNum || ''),
        fallback: `Piece ${completedPieceNum || ''} completed successfully.`,
      });
      showFinishBanner(successMsg);
      fabWarn(successMsg, 'success');
      resetFabSelectionForm();
    } else {
      showFinishBanner(data.confirmation_line || `Piece ${data.piece_number || ''} complete`);
      if (data.all_pieces_complete) {
        pendingPiece = null;
        warn(
          data.message ||
            'All pieces complete. Status is Ready to Complete — scan Tank Complete to release to Assembly.'
        );
      } else if (data.next_piece) {
        pendingPiece = Number(data.next_piece);
        warn(`Piece complete. Continue with Piece ${data.next_piece}, then scan a phase.`);
      } else {
        pendingPiece = null;
      }
    }
    await loadConfig();
    if (fabSimplified) {
      // loadConfig may restore machine pending — keep Simplified on scan + cards after Piece Complete.
      resetFabSelectionForm();
      renderFabSimplifiedUi();
      focusScanInput();
    }
    if (offerTankComplete) {
      openTankCompletePrompt(data);
    }
    return;
  }
  if (data.action === 'part_complete' || data.action === 'tank_complete') {
    closeTankCompletePrompt();
    session = null;
    pendingConfirmer = null;
    phaseTimeSummary = [];
    clearRetainedFabContext();
    pendingTank = null;
    pendingPiece = null;
    resumablePhase = null;
    tankReworkRequired = false;
    latestFailureNote = null;
    domeInstallMode = false;
    showFinishBanner(data.confirmation_line || 'Tank released to Assembly');
    await loadConfig();
    return;
  }
  if (data.session || Array.isArray(data.open_sessions)) {
    if (Array.isArray(data.open_sessions)) openSessions = data.open_sessions;
    if (Array.isArray(data.tank_open_sessions)) tankOpenSessions = data.tank_open_sessions;
    if (data.pending) {
      if (data.pending.tank) pendingTank = data.pending.tank;
      if (data.pending.piece != null) pendingPiece = Number(data.pending.piece);
    }
    session = focusedSession() || data.session || null;
    await loadConfig();
    return;
  }
  await loadConfig();
}

/* ---------- Phase 3: Dome Install ---------- */

const domeEls = {
  panel: document.getElementById('domeInstallPanel'),
  cta: document.getElementById('domeInstallCta'),
  ctaBtn: document.getElementById('btnDomeInstallCta'),
  ctaTitle: document.getElementById('domeInstallCtaTitle'),
  ctaSub: document.getElementById('domeInstallCtaSub'),
  pickModal: document.getElementById('domePickModal'),
  pickSub: document.getElementById('domePickSub'),
  pickSearch: document.getElementById('domePickSearch'),
  pickDiameters: document.getElementById('domePickDiameters'),
  pickList: document.getElementById('domePickList'),
  pickEmpty: document.getElementById('domePickEmpty'),
  pickConfirm: document.getElementById('domePickConfirm'),
  pickCancel: document.getElementById('btnDomePickCancel'),
  pickStart: document.getElementById('btnDomePickStart'),
  confirmModal: document.getElementById('domeConfirmModal'),
  confirmTitle: document.getElementById('domeConfirmTitle'),
  confirmText: document.getElementById('domeConfirmText'),
  confirmCancel: document.getElementById('btnDomeConfirmCancel'),
  confirmOk: document.getElementById('btnDomeConfirmOk'),
  finishNextModal: document.getElementById('domeFinishNextModal'),
  finishNextTitle: document.getElementById('domeFinishNextTitle'),
  finishNextText: document.getElementById('domeFinishNextText'),
  finishNextContext: document.getElementById('domeFinishNextContext'),
  finishNextChangePhase: document.getElementById('btnDomeFinishChangePhase'),
  finishNextIdle: document.getElementById('btnDomeFinishIdle'),
};

function domeDescribe(d) {
  return DOME_I18N ? DOME_I18N.describe(d) : '';
}

function showDomeModal(el) {
  if (!el) return;
  blurScanInputs();
  el.hidden = false;
  el.classList.add('show');
}

function hideDomeModal(el) {
  if (!el) return;
  el.classList.remove('show');
  el.hidden = true;
}

function renderDomeInstallPanel() {
  const panel = fabSimplified && els.fabDomeInstallPanel ? els.fabDomeInstallPanel : domeEls.panel;
  if (!panel) return;
  if (fabSimplified && domeEls.panel) {
    domeEls.panel.hidden = true;
    domeEls.panel.innerHTML = '';
  }
  panel.innerHTML = '';
  const rows = (domeInstalls || []).filter((i) => i && i.status === 'in_progress');
  panel.hidden = rows.length === 0;
  for (const inst of rows) {
    const vars = { dome: inst.dome_number, tank: inst.tank_number, piece: inst.piece_number };
    const ended = !['running', 'stopped'].includes(String(inst.session_status || ''));
    const row = document.createElement('div');
    row.className = 'dome-install-row' + (ended ? ' is-ended' : '');
    const p = document.createElement('p');
    p.textContent = domeTr(ended ? 'fdi.bannerEnded' : 'fdi.banner', vars);
    row.appendChild(p);
    const finish = document.createElement('button');
    finish.type = 'button';
    finish.className = 'btn-primary btn-touch';
    finish.textContent = domeTr('fdi.finish');
    finish.addEventListener('mousedown', (e) => e.preventDefault());
    finish.addEventListener('click', () => void domeInstallAction('finish', inst));
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn-secondary btn-touch';
    cancel.textContent = domeTr('fdi.cancelInstall');
    cancel.addEventListener('mousedown', (e) => e.preventDefault());
    cancel.addEventListener('click', () => void domeInstallAction('cancel', inst));
    row.appendChild(finish);
    row.appendChild(cancel);
    panel.appendChild(row);
  }
}

function pendingPieceDomeInstallRunning() {
  if (!pendingTank) return null;
  const tankNorm = String(pendingTank).toUpperCase();
  const piece = selectedPieceNumber();
  const match = (i) => {
    if (!i || i.status !== 'in_progress') return false;
    if (String(i.tank_number || '').toUpperCase() !== tankNorm) return false;
    if (piece == null) return true;
    return Number(i.piece_number || 1) === Number(piece);
  };
  return (domeInstalls || []).find(match) || (match(domeInstallInProgress) ? domeInstallInProgress : null);
}

/** Large green CTA — same workflow as Change Phase → Dome Install (requires selected piece on FAB). */
function renderDomeInstallCta() {
  if (fabSimplified) {
    // Dome Install is offered on the production card, not as a standalone CTA.
    if (domeEls.cta) domeEls.cta.hidden = true;
    return;
  }
  const wrap = domeEls.cta;
  if (!wrap) return;
  const eligible = Boolean(domeInstallMode || domeInstallAvailable);
  const show = Boolean(eligible && pendingTank && !pendingPieceDomeInstallRunning());
  wrap.hidden = !show;
  if (!show) return;
  if (domeEls.ctaTitle) domeEls.ctaTitle.textContent = domeTr('fdi.ctaTitle');
  if (domeEls.ctaSub) {
    const piece = selectedPieceNumber();
    domeEls.ctaSub.textContent =
      piece != null ? domeTr('fdi.ctaSubPiece', { piece }) : domeTr('fdi.ctaSub');
  }
  if (domeEls.ctaBtn) {
    domeEls.ctaBtn.disabled = Boolean(domeActionBusy);
    domeEls.ctaBtn.setAttribute('aria-label', domeTr('fdi.ctaTitle'));
  }
}

function findDomeInstallPhase() {
  const fromPhases = (phases || []).find((ph) => String(ph.code || '').toUpperCase() === 'DOME_INSTALL');
  if (fromPhases) return fromPhases;
  return { code: 'DOME_INSTALL', barcode: 'PHASE:DOME_INSTALL', label: 'Dome Install' };
}

/** Same path as Change Phase → Dome Install: requires selected piece, then PHASE:DOME_INSTALL. */
async function openDomeInstallFromCta() {
  if (!(domeInstallMode || domeInstallAvailable) || !pendingTank || domeActionBusy || domePick) return;
  if (!domeInstallMode && selectedPieceNumber() == null) {
    warn(domeTr('fdi.needPiece'));
    focusScanInput();
    return;
  }
  if (pendingPieceDomeInstallRunning()) return;
  if (domeEls.pickModal && !domeEls.pickModal.hidden && domeEls.pickModal.classList.contains('show')) {
    return;
  }
  domeActionBusy = true;
  renderDomeInstallCta();
  try {
    await onPhaseSelected(findDomeInstallPhase());
  } finally {
    domeActionBusy = false;
    renderDomeInstallCta();
  }
}

function openDomePickModal(data) {
  domePick = {
    tank_id: data.tank_id,
    tank_number: data.tank_number,
    piece_number: data.piece_number,
    domes: Array.isArray(data.domes) ? data.domes : [],
    diameters: Array.isArray(data.diameters) && data.diameters.length ? data.diameters : [4, 6, 8, 10, 12],
    diameter: null,
    selectedId: null,
  };
  if (domeEls.pickSearch) domeEls.pickSearch.value = '';
  renderDomePick();
  showDomeModal(domeEls.pickModal);
}

function closeDomePickModal() {
  domePick = null;
  hideDomeModal(domeEls.pickModal);
}

function renderDomePick() {
  if (!domePick) return;
  const vars = { tank: domePick.tank_number, piece: domePick.piece_number };
  if (domeEls.pickSub) domeEls.pickSub.textContent = domeTr('fdi.sub', vars);
  if (domeEls.pickDiameters) {
    domeEls.pickDiameters.innerHTML = '';
    const choices = [null, ...domePick.diameters];
    for (const dia of choices) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'dome-chip' + (domePick.diameter === dia ? ' is-on' : '');
      chip.textContent = dia == null ? domeTr('dome.all') : `${dia}'`;
      chip.addEventListener('click', () => {
        domePick.diameter = dia;
        renderDomePick();
      });
      domeEls.pickDiameters.appendChild(chip);
    }
  }
  const q = String((domeEls.pickSearch && domeEls.pickSearch.value) || '').trim().toUpperCase();
  const list = domePick.domes.filter(
    (d) =>
      (domePick.diameter == null || Number(d.diameter_ft) === Number(domePick.diameter)) &&
      (!q || String(d.dome_number || '').toUpperCase().includes(q))
  );
  if (domePick.selectedId != null && !list.some((d) => Number(d.id) === Number(domePick.selectedId))) {
    domePick.selectedId = null;
  }
  if (domeEls.pickList) {
    domeEls.pickList.innerHTML = '';
    for (const d of list) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dome-pick-item' + (Number(d.id) === Number(domePick.selectedId) ? ' is-on' : '');
      const strong = document.createElement('strong');
      strong.textContent = d.dome_number;
      const span = document.createElement('span');
      span.textContent = domeDescribe(d);
      btn.appendChild(strong);
      btn.appendChild(span);
      btn.addEventListener('click', () => {
        domePick.selectedId = d.id;
        renderDomePick();
      });
      domeEls.pickList.appendChild(btn);
    }
  }
  if (domeEls.pickEmpty) domeEls.pickEmpty.hidden = list.length > 0;
  const selected = domePick.domes.find((d) => Number(d.id) === Number(domePick.selectedId)) || null;
  if (domeEls.pickConfirm) {
    domeEls.pickConfirm.hidden = !selected;
    domeEls.pickConfirm.textContent = selected
      ? domeTr('fdi.confirmText', { ...vars, dome: selected.dome_number, desc: domeDescribe(selected) })
      : '';
  }
  if (domeEls.pickStart) domeEls.pickStart.hidden = !selected;
}

async function startDomeInstall() {
  if (!domePick || domePick.selectedId == null || domeActionBusy) return;
  domeActionBusy = true;
  const pick = domePick;
  try {
    const data = await postAction({
      action: 'dome_install_start',
      tank_id: pick.tank_id,
      tank_number: pick.tank_number,
      piece_number: pick.piece_number,
      dome_id: pick.selectedId,
    });
    if (!data) {
      if (domePick === pick) {
        const { res, data: avail } = await api(`${API}/domes/available`, { cache: 'no-store' });
        if (res.ok && avail && Array.isArray(avail.domes) && domePick === pick) {
          pick.domes = avail.domes;
          renderDomePick();
        }
      }
      return;
    }
    closeDomePickModal();
    domeInstallMode = false;
    pendingTank = data.tank_number || pick.tank_number;
    pendingPiece = data.piece_number != null ? Number(data.piece_number) : pick.piece_number;
    applyAssignment(data);
    if (Array.isArray(data.open_sessions)) openSessions = data.open_sessions;
    if (Array.isArray(data.tank_open_sessions)) tankOpenSessions = data.tank_open_sessions;
    warn(DOME_I18N ? DOME_I18N.msg(data) : data.message);
    await loadConfig();
    focusScanInput();
  } finally {
    domeActionBusy = false;
  }
}

function confirmDome(title, text) {
  return new Promise((resolve) => {
    if (!domeEls.confirmModal) {
      resolve(window.confirm(text));
      return;
    }
    domeConfirmResolve = resolve;
    domeEls.confirmTitle.textContent = title;
    domeEls.confirmText.textContent = text;
    showDomeModal(domeEls.confirmModal);
  });
}

function settleDomeConfirm(value) {
  hideDomeModal(domeEls.confirmModal);
  const resolve = domeConfirmResolve;
  domeConfirmResolve = null;
  if (resolve) resolve(value);
}

function closeDomeFinishNextModal() {
  hideDomeModal(domeEls.finishNextModal);
}

function openDomeFinishNextModal(tankNumber, pieceNumber) {
  if (!domeEls.finishNextModal) return;
  if (domeEls.finishNextTitle) {
    domeEls.finishNextTitle.textContent = domeTr('fdi.nextTitle') || 'Dome Install Completed';
  }
  if (domeEls.finishNextText) {
    domeEls.finishNextText.textContent = domeTr('fdi.nextText') || 'What would you like to do next?';
  }
  if (domeEls.finishNextContext) {
    const pieceLabel = pieceNumber != null ? `Piece ${pieceNumber}` : '—';
    domeEls.finishNextContext.textContent = `Tank ${tankNumber || '—'} · ${pieceLabel}`;
  }
  if (domeEls.finishNextChangePhase) {
    domeEls.finishNextChangePhase.textContent = domeTr('fdi.nextChangePhase') || 'Change Phase';
    domeEls.finishNextChangePhase.disabled = false;
  }
  if (domeEls.finishNextIdle) {
    domeEls.finishNextIdle.textContent = domeTr('fdi.nextFinish') || 'Finish';
    domeEls.finishNextIdle.disabled = false;
  }
  showDomeModal(domeEls.finishNextModal);
}

function applyFabKeepAfterDomeInstall(data, inst) {
  pendingTank = data.tank_number || inst.tank_number || pendingTank;
  if (data.piece_number != null) pendingPiece = Number(data.piece_number);
  else if (inst.piece_number != null) pendingPiece = Number(inst.piece_number);
  resumablePhase = null;
  domeInstallAvailable = false;
  if (data.pending && data.pending.tank) pendingTank = data.pending.tank;
  if (data.pending && data.pending.piece != null) pendingPiece = Number(data.pending.piece);
  if (Array.isArray(data.open_sessions)) openSessions = data.open_sessions;
  if (Array.isArray(data.tank_open_sessions)) tankOpenSessions = data.tank_open_sessions;
  if (pendingTank && pendingPiece != null) saveRetainedFabContext(pendingTank, pendingPiece);
}

function restoreFabKeepAfterLoadConfig(data, inst) {
  if (!data || !(data.keep_kiosk_tank === true || data.fab_dome_install === true)) return;
  if (!pendingTank && (data.tank_number || inst.tank_number)) {
    pendingTank = data.tank_number || inst.tank_number;
  }
  if (pendingPiece == null && (data.piece_number != null || inst.piece_number != null)) {
    pendingPiece = Number(data.piece_number != null ? data.piece_number : inst.piece_number);
  }
  if (pendingTank && pendingPiece != null) saveRetainedFabContext(pendingTank, pendingPiece);
  renderUi();
}

function onDomeFinishNextChangePhase() {
  if (domeActionBusy) return;
  closeDomeFinishNextModal();
  // Existing Change Phase modal + start logic; tank/piece already retained.
  openChangePhaseModal();
}

function onDomeFinishNextIdle() {
  if (domeActionBusy) return;
  closeDomeFinishNextModal();
  renderUi();
  focusScanInput();
}

async function domeInstallAction(kind, inst) {
  if (domeActionBusy) return;
  const vars = { dome: inst.dome_number, tank: inst.tank_number, piece: inst.piece_number };
  const ok = await confirmDome(
    domeTr(kind === 'finish' ? 'fdi.finishTitle' : 'fdi.cancelTitle'),
    domeTr(kind === 'finish' ? 'fdi.finishText' : 'fdi.cancelText', vars)
  );
  if (!ok) {
    focusScanInput();
    return;
  }
  domeActionBusy = true;
  try {
    const data = await postAction({
      action: kind === 'finish' ? 'dome_install_finish' : 'dome_install_cancel',
      installation_id: inst.installation_id,
    });
    if (data) {
      // Dome Install never changes tank status any more, so the server flags (FAB path vs legacy
      // post-QA Ready-for-Dome tank) alone decide whether the kiosk stays on this tank.
      const keepKiosk = data.keep_kiosk_tank === true || data.fab_dome_install === true;
      domeInstallMode = false;
      domeInstallInProgress = null;
      if (keepKiosk) {
        applyFabKeepAfterDomeInstall(data, inst);
        // Success toast only for cancel; finish uses the next-step modal instead.
        if (kind !== 'finish') {
          warn(DOME_I18N ? DOME_I18N.msg(data, vars) : data.message);
        }
      } else {
        // Legacy post-QA Ready-for-Dome: clear focus after install completes.
        clearRetainedFabContext();
        const tankNorm = String(inst.tank_number || '').toUpperCase();
        if (String(pendingTank || '').toUpperCase() === tankNorm) {
          pendingTank = null;
          pendingPiece = null;
          resumablePhase = null;
        }
        if (kind === 'finish') showFinishBanner(DOME_I18N ? DOME_I18N.msg(data, vars) : data.message);
        else warn(DOME_I18N ? DOME_I18N.msg(data, vars) : data.message);
      }
    }
    await loadConfig();
    restoreFabKeepAfterLoadConfig(data, inst);
    // Phase-Based FAB Finish: ask Change Phase vs Idle. Simplified FAB keeps the production card
    // running — no Change Phase prompt (workflow has no phases).
    if (
      kind === 'finish' &&
      data &&
      (data.keep_kiosk_tank === true || data.fab_dome_install === true) &&
      !fabSimplified &&
      data.fab_simplified !== true
    ) {
      openDomeFinishNextModal(pendingTank || data.tank_number || inst.tank_number, pendingPiece);
      return;
    }
    if (kind === 'finish' && data && (fabSimplified || data.fab_simplified === true)) {
      warn(DOME_I18N ? DOME_I18N.msg(data, vars) : data.message);
    }
    if (fabSimplified) renderFabSimplifiedUi();
    focusScanInput();
  } finally {
    domeActionBusy = false;
  }
}

if (domeEls.pickSearch) domeEls.pickSearch.addEventListener('input', () => renderDomePick());
if (domeEls.pickCancel) {
  domeEls.pickCancel.addEventListener('click', () => {
    closeDomePickModal();
    focusScanInput();
  });
}
if (domeEls.pickStart) domeEls.pickStart.addEventListener('click', () => void startDomeInstall());
if (domeEls.confirmCancel) domeEls.confirmCancel.addEventListener('click', () => settleDomeConfirm(false));
if (domeEls.confirmOk) domeEls.confirmOk.addEventListener('click', () => settleDomeConfirm(true));
if (domeEls.finishNextChangePhase) {
  domeEls.finishNextChangePhase.addEventListener('mousedown', (e) => e.preventDefault());
  domeEls.finishNextChangePhase.addEventListener('click', (e) => {
    e.preventDefault();
    onDomeFinishNextChangePhase();
  });
}
if (domeEls.finishNextIdle) {
  domeEls.finishNextIdle.addEventListener('mousedown', (e) => e.preventDefault());
  domeEls.finishNextIdle.addEventListener('click', (e) => {
    e.preventDefault();
    onDomeFinishNextIdle();
  });
}
if (domeEls.ctaBtn) {
  domeEls.ctaBtn.addEventListener('mousedown', (e) => e.preventDefault());
  domeEls.ctaBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    void openDomeInstallFromCta();
  });
}
window.addEventListener('factory-lang-change', () => {
  if (window.FactoryI18n && typeof window.FactoryI18n.applyDom === 'function') {
    window.FactoryI18n.applyDom();
  }
  renderDomeInstallPanel();
  renderDomeInstallCta();
  renderDomePick();
  if (fabSimplified) renderFabSimplifiedUi();
  else if (domeInstallMode) renderUi();
  else renderUi();
  if (tankCompletePrompt) openTankCompletePrompt(tankCompletePrompt);
  const a = document.activeElement;
  if (a && a.id === 'factoryLangSelect') a.blur();
  focusScanInput();
});

async function handleScan(raw) {
  warn('');
  const value = String(raw || '').trim();
  if (!value) {
    focusScanInput();
    return;
  }
  const upper = value.toUpperCase();
  if (upper === 'STOP:DOWNTIME' || upper === 'STOP_DOWNTIME' || upper === 'DOWNTIME') {
    openDowntimeModal();
    return;
  }
  if (
    upper === 'QA_QC_RESOLVE' ||
    upper === 'RESOLVE_QA_QC' ||
    upper === 'RESOLVE:QA_QC' ||
    upper === 'ALERT:QA_QC_RESOLVE'
  ) {
    openResolveQaQcModal();
    return;
  }
  if (isEmployeeOutBarcode(value)) {
    await openEmployeeOutModal();
    return;
  }
  const data = await postAction({
    action: 'scan',
    barcode: value,
    pending: { tank: pendingTank, piece: pendingPiece },
    ...confirmerPayload(),
  });
  if (!data) {
    // Invalid / unrecognized barcode — clear and stay ready for the next scan.
    focusScanInput();
    return;
  }
  await consumeScanResult(data);
  // Auto-opened Piece modal owns focus; do not steal it back to the scanner trap.
  if (!isTextEntryModalOpen()) focusScanInput();
}

function processScan(v) {
  // While Restore Piece is confirming, ignore USB/wedge/manual barcodes so they
  // cannot start phases, select pieces, or otherwise act behind the modal.
  if (isRestorePieceModalOpen()) {
    if (els.manual) els.manual.value = '';
    scanBuffer = '';
    return;
  }
  if (els.manual) els.manual.value = '';
  scanBuffer = '';
  void handleScan(v);
}

if (els.scanForm) {
  els.scanForm.addEventListener('submit', (e) => {
    e.preventDefault();
    processScan(els.manual ? els.manual.value : '');
  });
}
if (els.scanButton) els.scanButton.addEventListener('click', () => processScan(els.manual ? els.manual.value : ''));
if (els.logoutBtn) {
  els.logoutBtn.addEventListener('click', async () => {
    await api('/api/auth/kiosk-logout', { method: 'POST' });
    window.location.href = '/kiosk-login';
  });
}
if (els.btnOpenNotes) {
  els.btnOpenNotes.addEventListener('mousedown', (e) => e.preventDefault());
  els.btnOpenNotes.addEventListener('click', () => openNoteModal('general', 'Production Notes'));
}
if (els.btnFabAddEmployee) {
  els.btnFabAddEmployee.addEventListener('mousedown', (e) => e.preventDefault());
  els.btnFabAddEmployee.addEventListener('click', () => {
    void addFabPendingEmployeeFromSelect().then(() => focusScanInput());
  });
}
if (els.btnFabConfirm) {
  els.btnFabConfirm.addEventListener('mousedown', (e) => e.preventDefault());
  els.btnFabConfirm.addEventListener('click', () => void confirmFabEmployees());
}
if (els.fabPieceSelect) {
  els.fabPieceSelect.addEventListener('change', () => {
    const n = Number(els.fabPieceSelect.value);
    if (!Number.isInteger(n) || n < 1) {
      pendingPiece = null;
      fabPendingEmployeeIds = [];
      fabManagingEmployees = false;
      renderFabSimplifiedUi();
      return;
    }
    pendingPiece = n;
    fabPendingEmployeeIds = [];
    fabManagingEmployees = false;
    void postAction({
      action: 'scan',
      barcode: `PIECE:${n}`,
      pending: { tank: pendingTank, piece: null },
    }).then((data) => {
      if (data) void consumeScanResult(data);
      // Piece selected → show employee step (progressive).
      renderFabSimplifiedUi();
      focusScanInput();
    });
  });
}
if (els.fabEmployeeChips) {
  els.fabEmployeeChips.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-remove-emp]');
    if (!btn) return;
    const id = Number(btn.getAttribute('data-remove-emp'));
    fabPendingEmployeeIds = fabPendingEmployeeIds.filter((x) => Number(x) !== id);
    renderFabProgressiveSteps();
    updateFabConfirmButton();
  });
}
if (els.fabProductionCards) {
  els.fabProductionCards.addEventListener('mousedown', (e) => {
    if (e.target.closest('[data-fab-action]')) e.preventDefault();
  });
  els.fabProductionCards.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-fab-action]');
    if (!btn) return;
    const action = btn.getAttribute('data-fab-action');
    const tankId = Number(btn.getAttribute('data-tank-id'));
    const piece = Number(btn.getAttribute('data-piece'));
    const tankNumber = btn.getAttribute('data-tank-number');
    void fabCardAction(action, tankId, piece, tankNumber);
  });
}
if (els.fabScanForm) {
  els.fabScanForm.addEventListener('submit', (e) => {
    e.preventDefault();
    processScan(els.fabManual ? els.fabManual.value : '');
  });
}
if (els.fabScanButton) {
  els.fabScanButton.addEventListener('click', () => processScan(els.fabManual ? els.fabManual.value : ''));
}
if (els.btnShowPhases) {
  els.btnShowPhases.addEventListener('mousedown', (e) => e.preventDefault());
  els.btnShowPhases.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    blurScanInputs();
    openChangePhaseModal();
  });
}
if (els.btnSelectPiece) {
  els.btnSelectPiece.addEventListener('mousedown', (e) => e.preventDefault());
  els.btnSelectPiece.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    blurScanInputs();
    openPieceSelectModal();
  });
}
if (els.btnSaveNote) els.btnSaveNote.addEventListener('click', () => void saveNoteModal());
if (els.btnCancelNote) els.btnCancelNote.addEventListener('click', () => closeNoteModal());
if (els.btnSaveDowntime) els.btnSaveDowntime.addEventListener('click', () => void submitDowntime(true));
if (els.btnSkipDowntimeReason) els.btnSkipDowntimeReason.addEventListener('click', () => void submitDowntime(false));
if (els.btnCancelDowntime) els.btnCancelDowntime.addEventListener('click', () => closeDowntimeModal());
if (els.btnResolveQaQcPanel) {
  els.btnResolveQaQcPanel.addEventListener('mousedown', (e) => e.preventDefault());
  els.btnResolveQaQcPanel.addEventListener('click', () => openResolveQaQcModal());
}
if (els.btnConfirmResolveQaQc) {
  els.btnConfirmResolveQaQc.addEventListener('click', () => void submitResolveQaQc(true));
}
if (els.btnSkipResolveQaQcNote) {
  els.btnSkipResolveQaQcNote.addEventListener('click', () => void submitResolveQaQc(false));
}
if (els.btnCancelResolveQaQc) {
  els.btnCancelResolveQaQc.addEventListener('click', () => closeResolveQaQcModal());
}
if (els.btnEmployeeOut) {
  els.btnEmployeeOut.addEventListener('mousedown', (e) => e.preventDefault());
  els.btnEmployeeOut.addEventListener('click', () => {
    void openEmployeeOutModal();
  });
}
if (els.btnCancelEmployeeOut) {
  els.btnCancelEmployeeOut.addEventListener('mousedown', (e) => e.preventDefault());
  els.btnCancelEmployeeOut.addEventListener('click', () => {
    closeEmployeeOutModal();
    focusScanInput();
  });
}
if (els.btnConfirmEmployeeOut) {
  els.btnConfirmEmployeeOut.addEventListener('mousedown', (e) => e.preventDefault());
  els.btnConfirmEmployeeOut.addEventListener('click', () => void confirmEmployeeOut());
}
if (els.employeeOutModal) {
  els.employeeOutModal.addEventListener('click', (e) => {
    if (e.target === els.employeeOutModal) {
      closeEmployeeOutModal();
      focusScanInput();
    }
  });
}
if (els.btnTankCompleteNotNow) {
  els.btnTankCompleteNotNow.addEventListener('mousedown', (e) => e.preventDefault());
  els.btnTankCompleteNotNow.addEventListener('click', () => {
    closeTankCompletePrompt();
    // Ready-for-Tank-Complete card remains; operator can complete later without rescan.
    if (fabSimplified) renderFabSimplifiedUi();
    focusScanInput();
  });
}
if (els.btnTankCompleteConfirm) {
  els.btnTankCompleteConfirm.addEventListener('mousedown', (e) => e.preventDefault());
  els.btnTankCompleteConfirm.addEventListener('click', () => void confirmTankCompleteFromPrompt());
}
if (els.tankCompletePromptModal) {
  els.tankCompletePromptModal.addEventListener('click', (e) => {
    if (e.target === els.tankCompletePromptModal) {
      closeTankCompletePrompt();
      if (fabSimplified) renderFabSimplifiedUi();
      focusScanInput();
    }
  });
}
if (els.btnCancelChangePhase) {
  els.btnCancelChangePhase.addEventListener('mousedown', (e) => e.preventDefault());
  els.btnCancelChangePhase.addEventListener('click', () => {
    closeChangePhaseModal();
    focusScanInput();
  });
}
if (els.btnConfirmChangePhase) {
  els.btnConfirmChangePhase.addEventListener('mousedown', (e) => e.preventDefault());
  els.btnConfirmChangePhase.addEventListener('click', () => void confirmChangePhase());
}
if (els.changePhaseModal) {
  els.changePhaseModal.addEventListener('click', (e) => {
    if (e.target === els.changePhaseModal) {
      closeChangePhaseModal();
      focusScanInput();
    }
  });
}
if (els.btnCancelPieceSelect) {
  els.btnCancelPieceSelect.addEventListener('mousedown', (e) => e.preventDefault());
  els.btnCancelPieceSelect.addEventListener('click', () => {
    closePieceSelectModal();
    focusScanInput();
  });
}
if (els.pieceSelectModal) {
  els.pieceSelectModal.addEventListener('click', (e) => {
    if (e.target === els.pieceSelectModal) {
      closePieceSelectModal();
      focusScanInput();
    }
  });
}
if (els.btnCancelRestorePiece) {
  els.btnCancelRestorePiece.addEventListener('mousedown', (e) => e.preventDefault());
  els.btnCancelRestorePiece.addEventListener('click', () => {
    closeRestorePieceModal();
    focusScanInput();
  });
}
if (els.btnConfirmRestorePiece) {
  els.btnConfirmRestorePiece.addEventListener('mousedown', (e) => e.preventDefault());
  els.btnConfirmRestorePiece.addEventListener('click', () => void confirmRestorePiece());
}
if (els.restorePieceModal) {
  els.restorePieceModal.addEventListener('click', (e) => {
    if (e.target === els.restorePieceModal) {
      closeRestorePieceModal();
      focusScanInput();
    }
  });
}
if (els.touchControls) {
  els.touchControls.addEventListener('mousedown', (e) => {
    const btn = e.target.closest('[data-barcode], button');
    if (btn) e.preventDefault();
  });
  els.touchControls.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-barcode]');
    if (!btn) return;
    blurScanInputs();
    const barcode = btn.getAttribute('data-barcode');
    if (!barcode) return;
    if (barcode === 'PHASE:CORRECTIONS') {
      pendingCorrectionBarcode = barcode;
      openNoteModal('correction', 'Correction Notes');
      return;
    }
    if (String(barcode).toUpperCase() === 'STOP:DOWNTIME') {
      openDowntimeModal();
      return;
    }
    if (String(barcode).toUpperCase() === 'QA_QC_RESOLVE') {
      openResolveQaQcModal();
      return;
    }
    processScan(barcode);
  });
}

document.addEventListener('keydown', (e) => {
  if (
    e.target === els.manual ||
    e.target === els.fabManual ||
    e.target === els.fabPieceSelect ||
    e.target === els.fabEmployeeSelect ||
    e.target === els.noteBody ||
    e.target === els.downtimeNote ||
    e.target === els.downtimeReason ||
    e.target === els.resolveQaQcNote ||
    e.target === domeEls.pickSearch
  ) {
    return;
  }
  if (e.target === els.noteType) return;
  const now = Date.now();
  if (now - lastKeyTime > 80) scanBuffer = '';
  lastKeyTime = now;
  if (e.key === 'Enter' && scanBuffer.length >= 2) {
    e.preventDefault();
    processScan(scanBuffer);
    scanBuffer = '';
    return;
  }
  if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) scanBuffer += e.key;
});

if (window.FactoryI18n) {
  window.FactoryI18n.mountSelector('kioskLangMount');
  window.FactoryI18n.applyDom();
}

void loadConfig().then(() => {
  if (elapsedTimer) clearInterval(elapsedTimer);
  elapsedTimer = setInterval(tickElapsed, 1000);
  setInterval(() => void loadConfig(), 12000);
  focusScanInput();
});

// If the operator clicks empty page chrome, snap focus back for the scanner.
document.addEventListener('click', (e) => {
  if (isTextEntryModalOpen()) return;
  const t = e.target;
  if (!t || !t.closest) return;
  if (t.closest('input, textarea, select, a, button, label, .modal-note')) return;
  focusScanInput({ clear: false });
});
