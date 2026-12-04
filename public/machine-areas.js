'use strict';

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const machinesBody = document.getElementById('machinesBody');
const machineHint = document.getElementById('machineHint');
const logoutBtn = document.getElementById('logoutBtn');
const showInactiveMachines = document.getElementById('showInactiveMachines');
const removeMachineModal = document.getElementById('removeMachineModal');
const removeMachineTitle = document.getElementById('removeMachineTitle');
const removeMachineBody = document.getElementById('removeMachineBody');
const btnCancelRemoveMachine = document.getElementById('btnCancelRemoveMachine');
const btnConfirmRemoveMachine = document.getElementById('btnConfirmRemoveMachine');

let pendingRemove = null;

async function api(url, opts) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

function hint(msg, isError) {
  if (!machineHint) return;
  machineHint.textContent = msg || '';
  machineHint.className = `toastline manager-alert${isError ? ' manager-alert--error' : ''}`;
}

function closeRemoveModal() {
  pendingRemove = null;
  if (!removeMachineModal) return;
  removeMachineModal.classList.remove('show');
  removeMachineModal.hidden = true;
}

function openRemoveModal(machine) {
  pendingRemove = machine;
  if (!removeMachineModal) return;
  if (removeMachineTitle) removeMachineTitle.textContent = `Remove ${machine.name}?`;
  if (removeMachineBody) {
    removeMachineBody.textContent =
      'If this machine was never used, it will be permanently deleted. If it has production history, it will be deactivated instead and kept for reports.';
  }
  removeMachineModal.hidden = false;
  removeMachineModal.classList.add('show');
}

function workflowBadgeHtml(m) {
  const wf = String(m.workflow || 'winding').toLowerCase();
  let label = m.workflow_label || 'Winding (FAB)';
  let cls = 'ma-workflow-badge ma-workflow-badge--winding';
  if (wf === 'assembly_testing') {
    label = m.workflow_label || 'Assembly + Testing';
    cls = 'ma-workflow-badge ma-workflow-badge--assembly';
  } else if (wf === 'qa_testing') {
    label = m.workflow_label || 'QA/QC';
    cls = 'ma-workflow-badge ma-workflow-badge--qa';
  } else if (wf === 'dome') {
    label = m.workflow_label || 'Dome Shop';
    cls = 'ma-workflow-badge ma-workflow-badge--dome';
  }
  return `<span class="${cls}">${escapeHtml(label)}</span>`;
}

const FAB_WORKFLOW_OPTIONS = [
  { value: 'phase', label: 'Phase-Based Fabrication' },
  { value: 'simplified', label: 'Simplified Fabrication' },
];

/**
 * Fabrication workflow selector — Winding (FAB) machines only, and ONLY when the server reports the
 * internal selector flag (FAB_WORKFLOW_SELECTOR=1). Normal customer use never sees it.
 */
let fabSelectorEnabled = false;
function fabWorkflowSelectHtml(m) {
  if (!fabSelectorEnabled) return '';
  if (String(m.workflow || 'winding').toLowerCase() !== 'winding') return '';
  const cur = m.fab_workflow === 'simplified' ? 'simplified' : 'phase';
  const opts = FAB_WORKFLOW_OPTIONS.map(
    (o) => `<option value="${o.value}"${o.value === cur ? ' selected' : ''}>${escapeHtml(o.label)}</option>`
  ).join('');
  return `<div class="ma-fab-workflow-wrap" style="margin-top:6px">
    <select class="ma-fab-workflow" data-original="${cur}" aria-label="Fabrication workflow">${opts}</select>
  </div>`;
}

function blockersText(blockers) {
  const list = Array.isArray(blockers) ? blockers : [];
  if (!list.length) return '';
  return ' ' + list.map((b) => b.message).join(' ');
}

function syncNewMachineFabField() {
  const wf = document.getElementById('newMachineWorkflow');
  const field = document.getElementById('newMachineFabWorkflowField');
  if (!field) return;
  field.hidden = !(fabSelectorEnabled && wf && String(wf.value || 'winding') === 'winding');
  // .field has its own display rule that would otherwise win over the hidden attribute.
  field.style.display = field.hidden ? 'none' : '';
}

async function loadMachines() {
  const showInactive = showInactiveMachines && showInactiveMachines.checked;
  const q = showInactive ? '?show_inactive=1' : '?show_inactive=0';
  const { res, data } = await api(`/api/manager/machine-areas${q}`);
  if (!res.ok || !data.ok) {
    machinesBody.innerHTML = `<tr><td colspan="6" class="muted">${escapeHtml((data && data.message) || 'Load failed')}</td></tr>`;
    return;
  }
  fabSelectorEnabled = Boolean(data.fab_workflow_selector);
  syncNewMachineFabField();
  const rows = data.machines || [];
  if (!rows.length) {
    machinesBody.innerHTML = `<tr><td colspan="6" class="muted">${
      showInactive ? 'No machines configured.' : 'No active machines. Enable “Show inactive machines” to view deactivated ones.'
    }</td></tr>`;
    return;
  }
  machinesBody.innerHTML = rows
    .map((m) => {
      const inactive = !m.active;
      return `<tr data-machine-id="${Number(m.id)}" data-machine-name="${escapeHtml(m.name)}" data-workflow="${escapeHtml(
        String(m.workflow || 'winding')
      )}" class="${inactive ? 'ma-inactive-row' : ''}">
      <td>
        <input class="ma-name" type="text" value="${escapeHtml(m.name)}" />
        ${inactive ? '<span class="ma-badge ma-badge--inactive">Inactive</span>' : ''}
      </td>
      <td>${workflowBadgeHtml(m)}${fabWorkflowSelectHtml(m)}</td>
      <td><a class="ma-kiosk-link" href="${escapeHtml(m.kiosk_url)}" target="_blank" rel="noopener">${escapeHtml(
        m.kiosk_url
      )}</a></td>
      <td><label class="manager-inline-check"><input class="ma-active" type="checkbox"${
        m.active ? ' checked' : ''
      } /> Active</label></td>
      <td><input class="ma-sort" type="number" value="${Number(m.sort_order) || 0}" style="width:72px" /></td>
      <td class="ma-actions">
        <button type="button" class="btn btn-sm btn-save-machine">Save</button>
        <button type="button" class="btn btn-sm btn-remove-machine">${inactive ? 'Delete' : 'Remove'}</button>
      </td>
    </tr>`;
    })
    .join('');
}

machinesBody.addEventListener('click', async (e) => {
  const saveBtn = e.target.closest('.btn-save-machine');
  if (saveBtn) {
    const row = saveBtn.closest('tr');
    const id = row.getAttribute('data-machine-id');
    const payload = {
      name: row.querySelector('.ma-name').value.trim(),
      sort_order: Number(row.querySelector('.ma-sort').value) || 0,
      active: row.querySelector('.ma-active').checked,
    };
    const fabSel = row.querySelector('.ma-fab-workflow');
    // Only send the workflow when it actually changed (the server re-checks unresolved assignments).
    if (fabSel && fabSel.value !== fabSel.getAttribute('data-original')) payload.fab_workflow = fabSel.value;
    const { res, data } = await api(`/api/manager/machine-areas/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      hint((data && data.message) || 'Machine saved.', false);
      void loadMachines();
    } else {
      hint(((data && data.message) || 'Save failed.') + blockersText(data && data.blockers), true);
      // Keep the saved workflow visible: revert the dropdown to what is stored.
      if (fabSel) fabSel.value = fabSel.getAttribute('data-original') || 'phase';
    }
    return;
  }

  const removeBtn = e.target.closest('.btn-remove-machine');
  if (removeBtn) {
    const row = removeBtn.closest('tr');
    openRemoveModal({
      id: Number(row.getAttribute('data-machine-id')),
      name: row.getAttribute('data-machine-name') || row.querySelector('.ma-name').value.trim(),
    });
  }
});

if (btnCancelRemoveMachine) {
  btnCancelRemoveMachine.addEventListener('click', () => closeRemoveModal());
}
if (removeMachineModal) {
  removeMachineModal.addEventListener('click', (e) => {
    if (e.target === removeMachineModal) closeRemoveModal();
  });
}
if (btnConfirmRemoveMachine) {
  btnConfirmRemoveMachine.addEventListener('click', async () => {
    if (!pendingRemove || !pendingRemove.id) return;
    const { res, data } = await api(`/api/manager/machine-areas/${pendingRemove.id}/remove`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    closeRemoveModal();
    hint(res.ok ? data.message || 'Machine removed.' : (data && data.message) || 'Remove failed.', !res.ok);
    if (res.ok) void loadMachines();
  });
}

if (showInactiveMachines) {
  showInactiveMachines.addEventListener('change', () => void loadMachines());
}

const btnAddMachine = document.getElementById('btnAddMachine');
if (btnAddMachine) {
  btnAddMachine.addEventListener('click', async () => {
    const name = document.getElementById('newMachineName').value.trim();
    const workflowEl = document.getElementById('newMachineWorkflow');
    const workflow = workflowEl ? String(workflowEl.value || 'winding') : 'winding';
    if (!name) {
      hint('Machine name is required.', true);
      return;
    }
    const fabEl = document.getElementById('newMachineFabWorkflow');
    const body = { name, workflow };
    if (fabSelectorEnabled && workflow === 'winding' && fabEl) body.fab_workflow = fabEl.value || 'phase';
    const { res, data } = await api('/api/manager/machine-areas', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (res.ok && data.machine) {
      hint(`Machine added. Kiosk URL: ${data.machine.kiosk_url}`, false);
      document.getElementById('newMachineName').value = '';
      if (workflowEl) workflowEl.value = 'winding';
      if (fabEl) fabEl.value = 'phase';
      syncNewMachineFabField();
      void loadMachines();
      return;
    }
    hint((data && data.message) || 'Could not add machine.', true);
  });
}

const newMachineWorkflowEl = document.getElementById('newMachineWorkflow');
if (newMachineWorkflowEl) newMachineWorkflowEl.addEventListener('change', syncNewMachineFabField);
syncNewMachineFabField();

if (logoutBtn) {
  logoutBtn.addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    window.location.href = '/manager-login';
  });
}

void loadMachines();
