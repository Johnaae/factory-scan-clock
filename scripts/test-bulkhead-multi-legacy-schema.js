'use strict';

/**
 * Phase 4.7.5 — permanent regression: new code against legacy one-live-tank schema.
 * Isolated scratch database. Refuses Neon. Does not touch production.
 *   node scripts/test-bulkhead-multi-legacy-schema.js
 *
 * Proves code-only deployment remains safe before the proposed migration:
 * first install works; second install fails clearly; first association stays.
 */

const fs = require('fs');
const path = require('path');
const { Client, Pool } = require('pg');

process.chdir(path.join(__dirname, '..'));
require('./load-env');

const { parseDatabaseUrl, isLocalHost, isNeonUrl } = require('./db-config');
const { runSchemaMigration } = require('./schema-migrate');
const { createPhase3Bulkhead } = require('./phase3-bulkhead');

const raw = process.env.DATABASE_URL;
const dbInfo = parseDatabaseUrl(raw);
if (!isLocalHost(dbInfo.host) || isNeonUrl(raw) || dbInfo.database !== 'factory_scan_clock') {
  console.error('Refuse non-local DB');
  process.exit(2);
}

let failures = 0;
function check(cond, msg, extra) {
  console.log(
    `${cond ? 'PASS' : 'FAIL'}  ${msg}${
      !cond && extra !== undefined ? `  -> ${JSON.stringify(extra).slice(0, 400)}` : ''
    }`
  );
  if (!cond) failures += 1;
}

function withDb(url, name) {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

async function main() {
  const scratch = `fsc_p475_legacy_${Date.now()}`;
  const admin = new Client({
    host: dbInfo.host,
    port: dbInfo.port || 5432,
    user: dbInfo.user,
    password: dbInfo.password,
    database: 'postgres',
  });
  await admin.connect();
  let pool;
  try {
    await admin.query(`CREATE DATABASE ${scratch}`);
    const scratchUrl = withDb(raw, scratch);
    pool = new Pool({ connectionString: scratchUrl, max: 4 });
    const quiet = { log() {}, warn() {}, error() {} };
    const migrateClient = await pool.connect();
    try {
      await runSchemaMigration(migrateClient, { log: quiet });
    } finally {
      migrateClient.release();
    }

    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_bulkhead_assignments_one_live_tank
        ON bulkhead_assignments (tank_id)
        WHERE status IN ('assigned', 'installed') AND tank_id IS NOT NULL
    `);
    const idx = await pool.query(
      `SELECT 1 FROM pg_indexes WHERE indexname = 'idx_bulkhead_assignments_one_live_tank'`
    );
    check(idx.rows.length === 1, 'legacy unique tank index present on scratch DB');

    const tank = await pool.query(
      `INSERT INTO tanks (tank_number, status, piece_count, created_at, updated_at)
       VALUES ('ZZBHL-T1', 'assembly_in_progress', 1, NOW(), NOW()) RETURNING id, tank_number`
    );
    const tankId = Number(tank.rows[0].id);
    const bh1 = await pool.query(
      `INSERT INTO bulkheads (bulkhead_number, production_status, inventory_status, source, created_at, updated_at)
       VALUES ('ZZBHL-1', 'completed', 'available', 'manual', NOW(), NOW()) RETURNING id, bulkhead_number`
    );
    const bh2 = await pool.query(
      `INSERT INTO bulkheads (bulkhead_number, production_status, inventory_status, source, created_at, updated_at)
       VALUES ('ZZBHL-2', 'completed', 'available', 'manual', NOW(), NOW()) RETURNING id, bulkhead_number`
    );
    const bh1Id = Number(bh1.rows[0].id);
    const bh2Id = Number(bh2.rows[0].id);

    const api = createPhase3Bulkhead(pool, {
      nowIso: () => new Date().toISOString(),
    });

    const first = await api.installBulkheadOnTank({ tank_id: tankId, bulkhead_id: bh1Id }, 'legacy_test');
    check(first.ok === true, 'old schema still allows the first bulkhead', first.body || first);

    const second = await api.installBulkheadOnTank({ tank_id: tankId, bulkhead_id: bh2Id }, 'legacy_test');
    check(
      second.ok === false &&
        second.status === 409 &&
        second.body &&
        second.body.error === 'tank_has_bulkhead',
      'old schema rejects a second bulkhead until the proposed migration is applied',
      second.body || second
    );

    const live = await pool.query(
      `SELECT bulkhead_id FROM bulkhead_assignments
       WHERE tank_id=$1 AND status IN ('assigned','installed') ORDER BY id`,
      [tankId]
    );
    check(
      live.rows.length === 1 && Number(live.rows[0].bulkhead_id) === bh1Id,
      'failed second install left the first association intact',
      live.rows
    );

    const sqlPath = path.join(__dirname, 'migrations', 'proposed-bulkhead-multi-assign-phase475.sql');
    check(fs.existsSync(sqlPath), 'proposed migration file is present for operator approval');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    check(
      sql.includes('DROP INDEX IF EXISTS idx_bulkhead_assignments_one_live_tank') &&
        sql.includes('NOT APPLIED AUTOMATICALLY') &&
        !/\bDELETE\s+FROM\b/i.test(sql) &&
        !/\bUPDATE\s+bulkhead/i.test(sql) &&
        !/\bINSERT\s+INTO\b/i.test(sql),
      'proposed migration drops only the tank unique index and does not rewrite rows'
    );

    console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`);
  } finally {
    if (pool) await pool.end().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS ${scratch}`).catch(() => {});
    await admin.end().catch(() => {});
  }
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
