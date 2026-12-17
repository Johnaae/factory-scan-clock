'use strict';

/**
 * Lightweight runtime bootstrap for CLI / job runner.
 * Reuses the same canonical export modules as the Manager Dashboard.
 * Phase 4.1 adds piece/pause/rework exporters and optional READ ONLY snapshot.
 */
require('./load-env');
const { Pool } = require('pg');
const { createPoolOptions, parseDatabaseUrl, isLocalHost, isNeonUrl } = require('./db-config');
const { createPhase1ProductionLogic } = require('./phase1-production-logic');
const { createPhase2AssemblyTesting } = require('./phase2-assembly-testing');
const { createTankDepartments } = require('./tank-departments');
const { createProductionPlanningExport } = require('./production-planning-export');
const { createProductionPlanningPieceExport } = require('./production-planning-piece-export');
const { createProductionPlanningPauseExport } = require('./production-planning-pause-export');
const { createProductionPlanningReworkExport } = require('./production-planning-rework-export');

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

function buildExporters(pool, nowIso) {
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
  const pieceExport = createProductionPlanningPieceExport(pool, { planningExport, nowIso });
  const pauseExport = createProductionPlanningPauseExport(pool, { planningExport, nowIso });
  const reworkExport = createProductionPlanningReworkExport(pool, { planningExport, nowIso });

  return {
    phase1,
    phase2,
    tankDepartments,
    planningExport,
    pieceExport,
    pauseExport,
    reworkExport,
  };
}

function createPlanningExportRuntime(options = {}) {
  if (options.requireLocal !== false) {
    assertLocalDatabase(process.env.DATABASE_URL);
  }

  const pool = options.pool || new Pool(createPoolOptions());
  const nowIso = options.nowIso || (() => new Date().toISOString());
  const exporters = buildExporters(pool, nowIso);

  /**
   * Run work against one PostgreSQL READ ONLY REPEATABLE READ transaction.
   * Verified: all queries in fn go through a single client after BEGIN ... READ ONLY.
   * Returns { result, snapshotVerified: true } on success.
   */
  async function withConsistentReadSnapshot(fn) {
    const client = await pool.connect();
    let begun = false;
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      begun = true;
      // Serialize queries on the single snapshot client (pg forbids concurrent query on one client).
      let chain = Promise.resolve();
      const shim = {
        query: (...args) => {
          const run = chain.then(() => client.query(...args));
          chain = run.then(
            () => undefined,
            () => undefined
          );
          return run;
        },
      };
      const snapExporters = buildExporters(shim, nowIso);
      const result = await fn({
        pool: shim,
        client,
        snapshotVerified: true,
        snapshotMode: 'repeatable_read_read_only',
        ...snapExporters,
      });
      await client.query('COMMIT');
      begun = false;
      return { result, snapshotVerified: true, snapshotMode: 'repeatable_read_read_only' };
    } catch (err) {
      if (begun) {
        await client.query('ROLLBACK').catch(() => {});
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async function close() {
    if (!options.pool) {
      await pool.end().catch(() => {});
    }
  }

  return {
    pool,
    ...exporters,
    withConsistentReadSnapshot,
    close,
    assertLocalDatabase,
  };
}

module.exports = {
  assertLocalDatabase,
  createPlanningExportRuntime,
};
