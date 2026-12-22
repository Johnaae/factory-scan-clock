'use strict';

/**
 * Phase 4.7.5 — permanent regression: multi-bulkhead migration safety.
 * Creates a disposable local database. Refuses Neon. Does not touch production.
 *   node scripts/test-bulkhead-multi-migrate.js
 *
 * Covers: fresh-schema omission of one-live-tank unique index, legacy index
 * rejection, proposed migration idempotency, historical row preservation,
 * physical bulkhead uniqueness, startup migrate does not recreate the
 * dropped index, concurrent inserts, and rollback constraint behavior.
 */

const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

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
      !cond && extra !== undefined ? `  -> ${JSON.stringify(extra).slice(0, 500)}` : ''
    }`
  );
  if (!cond) failures += 1;
}

function withDb(url, name) {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

async function adminClient() {
  const c = new Client({
    host: dbInfo.host,
    port: dbInfo.port || 5432,
    user: dbInfo.user,
    password: dbInfo.password,
    database: 'postgres',
  });
  await c.connect();
  return c;
}

async function indexNames(client) {
  const { rows } = await client.query(
    `SELECT indexname FROM pg_indexes WHERE tablename = 'bulkhead_assignments' ORDER BY indexname`
  );
  return rows.map((r) => r.indexname);
}

async function main() {
  const scratch = `fsc_p475_bh_${Date.now()}`;
  const admin = await adminClient();
  const sqlPath = path.join(__dirname, 'migrations', 'proposed-bulkhead-multi-assign-phase475.sql');
  const proposedSql = fs.readFileSync(sqlPath, 'utf8');
  let db;
  try {
    await admin.query(`CREATE DATABASE ${scratch}`);
    db = new Client({ connectionString: withDb(raw, scratch) });
    await db.connect();
    const quiet = { log() {}, warn() {}, error() {} };
    await runSchemaMigration(db, { log: quiet });
    await runSchemaMigration(db, { log: quiet });

    let names = await indexNames(db);
    check(!names.includes('idx_bulkhead_assignments_one_live_tank'), 'fresh schema omits one-live-tank unique index', names);
    check(names.includes('idx_bulkhead_assignments_one_live'), 'fresh schema keeps one live assignment per bulkhead', names);
    check(names.includes('idx_bulkhead_assignments_tank'), 'fresh schema keeps tank lookup index', names);

    await db.query(`
      CREATE UNIQUE INDEX idx_bulkhead_assignments_one_live_tank
        ON bulkhead_assignments (tank_id)
        WHERE status IN ('assigned', 'installed') AND tank_id IS NOT NULL
    `);
    names = await indexNames(db);
    check(names.includes('idx_bulkhead_assignments_one_live_tank'), 'legacy unique tank index restored for pre-migration fixture');

    const tank = await db.query(
      `INSERT INTO tanks (tank_number, status, piece_count, created_at, updated_at)
       VALUES ('ZZP475-MIG', 'assembly_in_progress', 1, NOW(), NOW()) RETURNING id, tank_number`
    );
    const tankId = Number(tank.rows[0].id);
    const bh1 = await db.query(
      `INSERT INTO bulkheads (bulkhead_number, production_status, inventory_status, source, created_at, updated_at)
       VALUES ('ZZP475-MIG-1', 'completed', 'available', 'manual', NOW(), NOW()) RETURNING id`
    );
    const bh2 = await db.query(
      `INSERT INTO bulkheads (bulkhead_number, production_status, inventory_status, source, created_at, updated_at)
       VALUES ('ZZP475-MIG-2', 'completed', 'available', 'manual', NOW(), NOW()) RETURNING id`
    );
    const bh1Id = Number(bh1.rows[0].id);
    const bh2Id = Number(bh2.rows[0].id);
    const ts = '2026-01-15T12:00:00.000Z';
    await db.query(
      `INSERT INTO bulkhead_assignments
         (bulkhead_id, tank_id, tank_number, status, assigned_at, installed_at, performed_by, created_at, updated_at)
       VALUES ($1, $2, 'ZZP475-MIG', 'installed', $3::timestamptz, $3::timestamptz, 'fixture', $3::timestamptz, $3::timestamptz)`,
      [bh1Id, tankId, ts]
    );
    await db.query(
      `UPDATE bulkheads SET inventory_status='installed', installed_at=$2::timestamptz,
              installed_tank_id=$3, installed_tank_number='ZZP475-MIG', updated_at=$2::timestamptz
       WHERE id=$1`,
      [bh1Id, ts, tankId]
    );

    let blocked = false;
    try {
      await db.query(
        `INSERT INTO bulkhead_assignments
           (bulkhead_id, tank_id, tank_number, status, assigned_at, installed_at, performed_by, created_at, updated_at)
         VALUES ($1, $2, 'ZZP475-MIG', 'installed', NOW(), NOW(), 'fixture', NOW(), NOW())`,
        [bh2Id, tankId]
      );
    } catch (err) {
      blocked = err && err.code === '23505';
    }
    check(blocked, 'legacy schema rejects a second live bulkhead on the same tank');

    const before = await db.query(
      `SELECT id, bulkhead_id, tank_id, status, assigned_at, installed_at, created_at, updated_at
       FROM bulkhead_assignments ORDER BY id`
    );
    await db.query(proposedSql);
    await db.query(proposedSql);
    names = await indexNames(db);
    check(!names.includes('idx_bulkhead_assignments_one_live_tank'), 'proposed migration drops one-live-tank unique index');
    check(names.includes('idx_bulkhead_assignments_one_live'), 'proposed migration keeps one live assignment per bulkhead');
    const after = await db.query(
      `SELECT id, bulkhead_id, tank_id, status, assigned_at, installed_at, created_at, updated_at
       FROM bulkhead_assignments ORDER BY id`
    );
    check(JSON.stringify(before.rows) === JSON.stringify(after.rows), 'migration preserves existing assignment rows');

    await db.query(
      `INSERT INTO bulkhead_assignments
         (bulkhead_id, tank_id, tank_number, status, assigned_at, installed_at, performed_by, created_at, updated_at)
       VALUES ($1, $2, 'ZZP475-MIG', 'installed', NOW(), NOW(), 'fixture', NOW(), NOW())`,
      [bh2Id, tankId]
    );
    const live = await db.query(
      `SELECT COUNT(*)::int AS n FROM bulkhead_assignments
       WHERE tank_id=$1 AND status IN ('assigned','installed')`,
      [tankId]
    );
    check(live.rows[0].n === 2, 'post-migration tank can hold two live bulkheads', live.rows[0]);

    let dupBlocked = false;
    try {
      await db.query(
        `INSERT INTO bulkhead_assignments
           (bulkhead_id, tank_id, tank_number, status, assigned_at, installed_at, performed_by, created_at, updated_at)
         VALUES ($1, $2, 'ZZP475-MIG', 'installed', NOW(), NOW(), 'fixture', NOW(), NOW())`,
        [bh1Id, tankId]
      );
    } catch (err) {
      dupBlocked = err && err.code === '23505';
    }
    check(dupBlocked, 'same physical bulkhead still cannot have two live assignments');

    const poolLike = {
      query: (...args) => db.query(...args),
      connect: async () => ({
        query: (...args) => db.query(...args),
        release() {},
      }),
    };
    const api = createPhase3Bulkhead(poolLike, { nowIso: () => new Date().toISOString() });
    check(await api.isReady(), 'bulkhead module ready after unique tank index is dropped');

    await runSchemaMigration(db, { log: quiet });
    names = await indexNames(db);
    check(
      !names.includes('idx_bulkhead_assignments_one_live_tank'),
      'startup schema migrate does not recreate the dropped unique tank index'
    );

    const concurrentTank = await db.query(
      `INSERT INTO tanks (tank_number, status, piece_count, created_at, updated_at)
       VALUES ('ZZP475-CON', 'assembly_in_progress', 1, NOW(), NOW()) RETURNING id`
    );
    const cTank = Number(concurrentTank.rows[0].id);
    const c1 = await db.query(
      `INSERT INTO bulkheads (bulkhead_number, production_status, inventory_status, source, created_at, updated_at)
       VALUES ('ZZP475-CON-1', 'completed', 'available', 'manual', NOW(), NOW()) RETURNING id`
    );
    const c2 = await db.query(
      `INSERT INTO bulkheads (bulkhead_number, production_status, inventory_status, source, created_at, updated_at)
       VALUES ('ZZP475-CON-2', 'completed', 'available', 'manual', NOW(), NOW()) RETURNING id`
    );
    const results = await Promise.allSettled([
      db.query(
        `INSERT INTO bulkhead_assignments
           (bulkhead_id, tank_id, tank_number, status, assigned_at, installed_at, performed_by, created_at, updated_at)
         VALUES ($1, $2, 'ZZP475-CON', 'installed', NOW(), NOW(), 'fixture', NOW(), NOW())`,
        [Number(c1.rows[0].id), cTank]
      ),
      db.query(
        `INSERT INTO bulkhead_assignments
           (bulkhead_id, tank_id, tank_number, status, assigned_at, installed_at, performed_by, created_at, updated_at)
         VALUES ($1, $2, 'ZZP475-CON', 'installed', NOW(), NOW(), 'fixture', NOW(), NOW())`,
        [Number(c2.rows[0].id), cTank]
      ),
    ]);
    const okCount = results.filter((r) => r.status === 'fulfilled').length;
    const concLive = await db.query(
      `SELECT COUNT(*)::int AS n FROM bulkhead_assignments
       WHERE tank_id=$1 AND status IN ('assigned','installed')`,
      [cTank]
    );
    check(okCount === 2 && concLive.rows[0].n === 2, 'concurrent inserts of different bulkheads both persist', {
      okCount,
      live: concLive.rows[0].n,
    });

    let rollbackBlocked = false;
    try {
      await db.query(`
        CREATE UNIQUE INDEX idx_bulkhead_assignments_one_live_tank
          ON bulkhead_assignments (tank_id)
          WHERE status IN ('assigned', 'installed') AND tank_id IS NOT NULL
      `);
    } catch (err) {
      rollbackBlocked = err && err.code === '23505';
    }
    check(rollbackBlocked, 'rollback unique index cannot be recreated while a tank still has two live bulkheads');

    await db.query(
      `UPDATE bulkhead_assignments SET status='cancelled', cancelled_at=NOW(), cancel_reason='rollback fixture'
       WHERE status IN ('assigned','installed')
         AND tank_id IN (
           SELECT tank_id FROM bulkhead_assignments
           WHERE status IN ('assigned','installed') AND tank_id IS NOT NULL
           GROUP BY tank_id HAVING COUNT(*) > 1
         )
         AND id NOT IN (
           SELECT MIN(id) FROM bulkhead_assignments
           WHERE status IN ('assigned','installed') AND tank_id IS NOT NULL
           GROUP BY tank_id
         )`
    );
    await db.query(`
      CREATE UNIQUE INDEX idx_bulkhead_assignments_one_live_tank
        ON bulkhead_assignments (tank_id)
        WHERE status IN ('assigned', 'installed') AND tank_id IS NOT NULL
    `);
    names = await indexNames(db);
    check(
      names.includes('idx_bulkhead_assignments_one_live_tank'),
      'rollback unique index recreates when each tank has at most one live bulkhead'
    );

    console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`);
  } finally {
    if (db) await db.end().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS ${scratch}`).catch(() => {});
    await admin.end().catch(() => {});
  }
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
