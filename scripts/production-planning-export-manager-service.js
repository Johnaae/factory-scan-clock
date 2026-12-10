'use strict';

/**
 * Future Manager API service layer.
 * No HTTP routes are registered in Phase 3.1.
 * Callers must already be manager-authenticated.
 */

const { validatePlanningExportSettings, settingsToRuntimeConfig } = require('./production-planning-export-settings');
const { nextScheduledLocalHint } = require('./production-planning-export-schedule');

function assertManagerActor(actor) {
  if (!actor || String(actor.role || '').toUpperCase() !== 'MANAGER') {
    const err = new Error('Manager authorization required.');
    err.code = 'unauthorized';
    throw err;
  }
}

function createPlanningExportManagerService(deps = {}) {
  const store = deps.store;
  const jobApi = deps.jobApi;
  const destination = deps.destination;

  async function getSettings(actor) {
    assertManagerActor(actor);
    return store.getSettings();
  }

  async function saveSettings(actor, patch = {}, reason = null) {
    assertManagerActor(actor);
    const validated = validatePlanningExportSettings(patch, { partial: true });
    return store.updateSettings(validated, {
      updated_by: actor.username || actor.name || 'manager',
      update_reason: reason,
    });
  }

  async function runExportNow(actor, options = {}) {
    assertManagerActor(actor);
    return jobApi.runOnce({
      triggerType: 'MANUAL',
      initiatedBy: actor.username || actor.name || 'manager',
      requestId: options.requestId,
      startDate: options.startDate,
      endDate: options.endDate,
      scope: options.scope,
      dryRun: !!options.dryRun,
      requireLocal: options.requireLocal !== false,
    });
  }

  async function getHistory(actor, limit = 50) {
    assertManagerActor(actor);
    return store.listJobs(limit);
  }

  async function getLastSuccessful(actor) {
    assertManagerActor(actor);
    return store.getLastSuccessful();
  }

  async function getNextScheduled(actor) {
    assertManagerActor(actor);
    const settings = await store.getSettings();
    const cfg = settingsToRuntimeConfig(settings);
    return nextScheduledLocalHint(cfg);
  }

  async function getDestinationStatus(actor) {
    assertManagerActor(actor);
    if (!destination || typeof destination.verifyConnection !== 'function') {
      return { ok: false, status: 'unavailable' };
    }
    try {
      const result = await destination.verifyConnection({ directory: deps.localDirectory });
      return { ok: true, status: 'ready', provider: destination.provider, directory: result.directory || null };
    } catch (err) {
      return { ok: false, status: 'error', message: String(err.message || err).slice(0, 200) };
    }
  }

  return {
    getSettings,
    saveSettings,
    runExportNow,
    getHistory,
    getLastSuccessful,
    getNextScheduled,
    getDestinationStatus,
  };
}

module.exports = {
  createPlanningExportManagerService,
  assertManagerActor,
};
