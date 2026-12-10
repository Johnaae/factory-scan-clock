'use strict';

/**
 * Lightweight runtime bootstrap for CLI / job runner.
 * Reuses the same canonical export module as the Manager Dashboard.
 */
require('./load-env');
const { Pool } = require('pg');
const { createPoolOptions, parseDatabaseUrl, isLocalHost, isNeonUrl } = require('./db-config');
const { createPhase1ProductionLogic } = require('./phase1-production-logic');
const { createPhase2AssemblyTesting } = require('./phase2-assembly-testing');
const { createTankDepartments } = require('./tank-departments');
const { createProductionPlanningExport } = require('./production-planning-export');

function assertLocalDatabase(url = process.env.DATABASE_URL) {
  const db = parseDatabaseUrl(url);
  if (!isLocalHost(db.host) || isNeonUrl(url)) {
    const err = new Error('Refusing non-local DATABASE_URL for planning export job/CLI.');
    err.code = 'non_local_database';
    err.retryable = false;
    throw err;
  }
  return db;
}

function createPlanningExportRuntime(options = {}) {
  if (options.requireLocal !== false) {
    assertLocalDatabase(process.env.DATABASE_URL);
  }

  const pool = options.pool || new Pool(createPoolOptions());
  const nowIso = options.nowIso || (() => new Date().toISOString());

  const phase1 = createPhase1ProductionLogic({
    pool,
    nowIso,
    normalizeTankNumber: (s) => String(s || '').trim().toUpperCase(),
    normalizeTankStatus: (s) => String(s || '').trim().toLowerCase(),
    startEndOfLocalDay: () => null,
    localDateString: () => new Date().toISOString().slice(0, 10),
    weekBoundsLocal: () => null,
    validateTankExists: async (n) => {
      const { rows } = await pool.query(
        `SELECT * FROM tanks WHERE UPPER(TRIM(tank_number)) = UPPER(TRIM($1)) AND deleted_at IS NULL LIMIT 1`,
        [n]
      );
      return rows[0] || null;
    },
  });

  const phase2 = createPhase2AssemblyTesting(pool, {
    nowIso,
    normalizeTankNumber: (s) => String(s || '').trim().toUpperCase(),
    localDateString: () => new Date().toISOString().slice(0, 10),
    getTeamByBarcode: (barcode) => phase1.getTeamByBarcode(barcode),
    getMachineAssignment: (id) => phase1.getMachineAssignment(id),
    assignTeamToMachine: (mid, team) => phase1.assignTeamToMachine(mid, team),
    listOpenShiftEmployeesForTeam: (tid) =>
      typeof phase1.listOpenShiftEmployeesForTeam === 'function'
        ? phase1.listOpenShiftEmployeesForTeam(tid)
        : [],
  });

  const tankDepartments = createTankDepartments(pool);
  const planningExport = createProductionPlanningExport(pool, {
    phase1,
    phase2,
    tankDepartments,
    nowIso,
    longSessionThresholdHours: 48,
    staleOpenSessionThresholdHours: 48,
  });

  async function close() {
    if (!options.pool) {
      await pool.end().catch(() => {});
    }
  }

  return {
    pool,
    phase1,
    phase2,
    tankDepartments,
    planningExport,
    close,
    assertLocalDatabase,
  };
}

module.exports = {
  assertLocalDatabase,
  createPlanningExportRuntime,
};
