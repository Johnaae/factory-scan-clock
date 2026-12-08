/**
 * Fabrication kiosk — individual employee confirmation (simplified workflow).
 * Mirrors Assembly/Dome patterns with fab_tank_workers intervals.
 * Confirm does NOT start labor. START opens FAB_PRODUCTION session.
 */
'use strict';

const { createFabWorkflowCompat } = require('./fab-workflow-compat');
const canon = require('./canonical-fab-labor');

const FAB_PRODUCTION = Object.freeze({
  code: 'FAB_PRODUCTION',
  label: 'Fabrication Production',
  barcode: 'PHASE:FAB_PRODUCTION',
  completes: false,
  piece_complete: false,
});

function createFabEmployees(pool, deps = {}) {
  const {
    normalizeTankNumber,
    getOpenSessionsForMachine,
    mapSession,
    snapshotSessionTeamMembers,
    startSessionCore,
    ensurePersistentReworkStatus,
    validateTankExists,
    ensureTankPieces,
    resolvePieceForTank,
    normalizeTankStatus,
    setMachineActiveTank,
  } = deps;

  const compat = createFabWorkflowCompat(pool);
  let schemaReadyCache = null;
  let schemaReadyAt = 0;
  const SCHEMA_TTL_MS = 30000;
  let workerRateColCache = false;

  let healInFlight = null;
  let healLastAt = 0;
  const HEAL_MIN_INTERVAL_MS = 60000;

  /** Lock piece first, then employees in ascending id order, so concurrent transactions cannot deadlock. */
  async function lockPieceAndEmployees(client, { tankId, pieceNumber, employeeIds } = {}) {
    if (tankId != null && pieceNumber != null) {
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `fab_piece:${Number(tankId)}:${Number(pieceNumber)}`,
      ]);
    }
    const sortedIds = [
      ...new Set((employeeIds || []).map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0)),
    ].sort((a, b) => a - b);
    for (const empId of sortedIds) {
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `fab_emp:${empId}`,
      ]);
    }
  }

  async function ensureWorkerHourlyRateColumn(db = pool) {
    if (workerRateColCache) return true;
    const chk = await compat.optionalQuery(
      db,
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'fab_tank_workers' AND column_name = 'hourly_rate'
       LIMIT 1`,
      []
    );
    if (chk.ok && chk.rows[0]) {
      workerRateColCache = true;
      return true;
    }
    const alt = await compat.optionalQuery(
      db,
      `ALTER TABLE fab_tank_workers ADD COLUMN IF NOT EXISTS hourly_rate NUMERIC(10, 2)`,
      []
    );
    if (alt.ok) {
      workerRateColCache = true;
      return true;
    }
    return false;
  }

  /**
   * Self-heal: if the additive Fabrication schema is missing (startup migration warned but the
   * app kept running), re-run the idempotent CREATE ... IF NOT EXISTS pass, at most once a minute.
   * Never throws. Phase-Based kiosks do not depend on it.
   */
  async function healFabSchema() {
    const now = Date.now();
    if (healInFlight) return healInFlight;
    if (now - healLastAt < HEAL_MIN_INTERVAL_MS) return null;
    healLastAt = now;
    healInFlight = (async () => {
      let client = null;
      try {
        const { ensureFabEmployeesSchema } = require('./schema-migrate');
        client = await pool.connect();
        const r = await ensureFabEmployeesSchema(client, console);
        invalidateSchemaCache();
        return r;
      } catch (err) {
        console.warn('[fab-schema] self-heal failed:', err && err.message ? err.message : err);
        return { ok: false, error: err && err.message };
      } finally {
        if (client) client.release();
        healInFlight = null;
      }
    })();
    return healInFlight;
  }

  async function isFabSchemaReady(client = pool) {
    const now = Date.now();
    if (schemaReadyCache != null && now - schemaReadyAt < SCHEMA_TTL_MS) {
      if (schemaReadyCache === false) void healFabSchema();
      return schemaReadyCache;
    }
    try {
      const { rows } = await client.query(
        `SELECT to_regclass('public.fab_tank_workers') AS reg`
      );
      schemaReadyCache = Boolean(rows[0] && rows[0].reg);
      schemaReadyAt = now;
      if (!schemaReadyCache) void healFabSchema();
      return schemaReadyCache;
    } catch (_err) {
      schemaReadyCache = false;
      schemaReadyAt = now;
      return false;
    }
  }

  function invalidateSchemaCache() {
    schemaReadyCache = null;
    schemaReadyAt = 0;
  }

  async function machineIsFabSimplified(machineId, client = pool) {
    const id = Number(machineId);
    if (!Number.isInteger(id) || id <= 0) return false;
    try {
      const { rows } = await client.query(
        `SELECT COALESCE(fab_simplified, 0) AS fab_simplified
         FROM machines WHERE id = $1`,
        [id]
      );
      return Boolean(rows[0] && Number(rows[0].fab_simplified) === 1);
    } catch (_err) {
      return false;
    }
  }

  async function getMachineFabWorkflow(machineId, client = pool) {
    return (await machineIsFabSimplified(machineId, client)) ? 'simplified' : 'phase';
  }

  /**
   * Persist a machine's Fabrication workflow. Verifies inside the row-locked transaction that there
   * are no unresolved assignments (preventing TOCTOU races between dry run / pre-check and apply).
   * Idempotent additive column ensure; stale carried-over staging rows on this machine are closed
   * (history kept). Never touches sessions or labor records.
   */
  async function setMachineFabWorkflow(machineId, mode) {
    const id = Number(machineId);
    const simplified = mode === 'simplified';
    const { ensureFabEmployeesSchema } = require('./schema-migrate');
    const { createFabWorkflowAdmin, FAB_WORKFLOW_LABEL } = require('./fab-workflow-admin');
    const schemaClient = await pool.connect();
    let ensured;
    try {
      ensured = await ensureFabEmployeesSchema(schemaClient, console);
    } finally {
      schemaClient.release();
    }
    if (!ensured || ensured.ok === false) {
      const err = new Error('Fabrication schema could not be prepared.');
      err.code = 'fab_schema_unavailable';
      throw err;
    }
    invalidateSchemaCache();
    workerRateColCache = false;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: mRows } = await client.query(
        `SELECT id, name, code, barcode, kiosk_slug, sort_order, active, workflow, assigned_team_id,
                COALESCE(NULLIF(to_jsonb(machines)->>'fab_simplified', '')::int, 0) AS fab_simplified
         FROM machines WHERE id = $1 FOR UPDATE`,
        [id]
      );
      if (!mRows[0]) {
        const err = new Error('Machine not found.');
        err.code = 'not_found';
        throw err;
      }
      const admin = createFabWorkflowAdmin(pool);
      const { blockers } = await admin.blockersFor(mRows[0], client);
      if (blockers.length) {
        const err = new Error(
          `Cannot change ${mRows[0].name} to ${FAB_WORKFLOW_LABEL[simplified ? 'simplified' : 'phase']}: ${blockers[0].message}`
        );
        err.code = 'active_assignments';
        err.blockers = blockers;
        throw err;
      }

      let released = 0;
      if (!simplified) {
        released = await compat.releaseCarryOverWorkers(client, { machineId: id });
      }
      // The hidden per-machine internal team must never linger as the machine's "assigned team"
      // after a workflow change (it would otherwise appear as a team on the Phase-Based kiosk).
      const { rows: asg } = await client.query(
        `SELECT m.assigned_team_id, t.barcode
           FROM machines m LEFT JOIN teams t ON t.id = m.assigned_team_id
          WHERE m.id = $1`,
        [id]
      );
      if (asg[0] && asg[0].assigned_team_id && isInternalFabTeamBarcode(asg[0].barcode)) {
        await client.query(
          `UPDATE machines SET assigned_team_id = NULL, assigned_team_day = NULL, assigned_team_at = NULL WHERE id = $1`,
          [id]
        );
        await compat.optionalQuery(
          client,
          `UPDATE employee_team_memberships
              SET left_at = NOW(), reason = COALESCE(reason, 'workflow_change')
            WHERE team_id = $1 AND left_at IS NULL`,
          [Number(asg[0].assigned_team_id)]
        );
      }
      await client.query(
        `UPDATE machines SET fab_simplified = $2, updated_at = NOW() WHERE id = $1`,
        [id, simplified ? 1 : 0]
      );
      await client.query('COMMIT');
      return { ok: true, released_carry_over: released };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async function isEmployeeShopsReady(client = pool) {
    try {
      const { rows } = await client.query(
        `SELECT to_regclass('public.employee_shops') AS reg`
      );
      return Boolean(rows[0] && rows[0].reg);
    } catch (_err) {
      return false;
    }
  }

  async function listFabricationShopEmployees() {
    const shopsReady = await isEmployeeShopsReady();
    if (shopsReady) {
      const { rows } = await pool.query(
        `SELECT e.id, e.code, e.name,
                ARRAY(
                  SELECT es2.shop FROM employee_shops es2
                  WHERE es2.employee_id = e.id
                  ORDER BY CASE es2.shop
                    WHEN 'Fabrication' THEN 1 WHEN 'Assembly' THEN 2 WHEN 'Dome' THEN 3 ELSE 4
                  END
                ) AS shops,
                EXISTS (
                  SELECT 1 FROM employee_shops es3
                  WHERE es3.employee_id = e.id AND es3.shop = 'Fabrication'
                ) AS has_fab
         FROM employees e
         WHERE COALESCE(e.is_active, 1) = 1
           AND (
             EXISTS (
               SELECT 1 FROM employee_shops es
               WHERE es.employee_id = e.id AND es.shop = 'Fabrication'
             )
             OR NOT EXISTS (
               SELECT 1 FROM employee_shops es
               WHERE es.employee_id = e.id
             )
           )
         ORDER BY LOWER(e.name), e.id
         LIMIT 2000`
      );
      return rows.map((r) => ({
        id: Number(r.id),
        code: r.code || null,
        name: r.name,
        shops: Array.isArray(r.shops) ? r.shops : [],
        fabrication_shop: Boolean(r.has_fab),
        fabrication_eligible: true,
      }));
    }
    const { rows } = await pool.query(
      `SELECT id, code, name FROM employees
       WHERE COALESCE(is_active, 1) = 1
       ORDER BY LOWER(name), id
       LIMIT 2000`
    );
    return rows.map((r) => ({
      id: Number(r.id),
      code: r.code || null,
      name: r.name,
      shops: [],
      fabrication_shop: null,
      fabrication_eligible: true,
    }));
  }

  async function employeeIsFabEligible(employeeId, client = pool) {
    const id = Number(employeeId);
    if (!Number.isInteger(id) || id <= 0) return false;
    const shopsReady = await isEmployeeShopsReady();
    if (!shopsReady) return true;
    const { rows } = await client.query(
      `SELECT
         EXISTS (
           SELECT 1 FROM employee_shops WHERE employee_id = $1 AND shop = 'Fabrication'
         ) AS has_fab,
         EXISTS (
           SELECT 1 FROM employee_shops WHERE employee_id = $1
         ) AS has_any_shop`,
      [id]
    );
    const r = rows[0];
    if (!r) return false;
    return Boolean(r.has_fab) || !Boolean(r.has_any_shop);
  }

  /**
   * Hidden per-machine Fabrication team for NOT NULL team_id on machine_sessions.
   * Barcode: FAB-INTERNAL-{machine.code}. Never shown in team pickers.
   */
  async function ensureInternalFabTeam(machine, client = pool) {
    const code = String(machine.code || machine.id).trim().toUpperCase() || String(machine.id);
    const barcode = `FAB-INTERNAL-${code}`;
    const name = `FAB Internal — ${machine.name || code}`;
    const { rows: existing } = await client.query(
      `SELECT id, name, barcode, active, department FROM teams WHERE barcode = $1 LIMIT 1`,
      [barcode]
    );
    if (existing[0]) {
      await client.query(
        `UPDATE teams SET active = 1, department = COALESCE(department, 'Fabrication'), name = $2
         WHERE id = $1`,
        [existing[0].id, name]
      );
      return { id: Number(existing[0].id), name, barcode, active: 1, department: 'Fabrication', internal: true };
    }
    const { rows: inserted } = await client.query(
      `INSERT INTO teams (name, barcode, active, department)
       VALUES ($1, $2, 1, 'Fabrication')
       RETURNING id, name, barcode, active, department`,
      [name, barcode]
    );
    return { ...inserted[0], id: Number(inserted[0].id), internal: true };
  }

  function isInternalFabTeamBarcode(barcode) {
    return String(barcode || '')
      .trim()
      .toUpperCase()
      .startsWith('FAB-INTERNAL-');
  }

  async function loadOpenWorkers(tankId, pieceNumber, machineId, client = pool) {
    const hasRateCol = await ensureWorkerHourlyRateColumn(client);
    const params = [Number(tankId)];
    let sql = `SELECT w.id, w.tank_id, w.machine_id, w.piece_number, w.employee_id,
                      w.status, w.assigned_at, w.left_at, w.session_id,
                      ${hasRateCol ? 'w.hourly_rate AS recorded_hourly_rate,' : 'NULL::numeric AS recorded_hourly_rate,'}
                      e.code, e.name, e.hourly_rate AS employee_hourly_rate
               FROM fab_tank_workers w
               JOIN employees e ON e.id = w.employee_id
               WHERE w.tank_id = $1 AND w.left_at IS NULL`;
    if (pieceNumber != null) {
      params.push(Number(pieceNumber));
      sql += ` AND w.piece_number = $${params.length}`;
    }
    if (machineId != null) {
      params.push(Number(machineId));
      sql += ` AND w.machine_id = $${params.length}`;
    }
    sql += ` ORDER BY LOWER(e.name), e.id`;
    const { rows } = await client.query(sql, params);
    return rows.map((r) => ({
      id: Number(r.id),
      tank_id: Number(r.tank_id),
      machine_id: Number(r.machine_id),
      piece_number: Number(r.piece_number),
      employee_id: Number(r.employee_id),
      status: r.status,
      assigned_at: r.assigned_at,
      left_at: r.left_at,
      session_id: r.session_id != null ? Number(r.session_id) : null,
      recorded_hourly_rate: r.recorded_hourly_rate != null ? Number(r.recorded_hourly_rate) : null,
      employee_hourly_rate: r.employee_hourly_rate != null ? Number(r.employee_hourly_rate) : null,
      hourly_rate:
        r.recorded_hourly_rate != null
          ? Number(r.recorded_hourly_rate)
          : r.employee_hourly_rate != null
            ? Number(r.employee_hourly_rate)
            : null,
      code: r.code || null,
      name: r.name,
    }));
  }

  async function findOpenAssignmentForEmployee(employeeId, client = pool, opts = {}) {
    const params = [Number(employeeId)];
    let sql = `SELECT w.*, t.tank_number, m.name AS machine_name, e.name AS employee_name, e.code AS employee_code
       FROM fab_tank_workers w
       JOIN tanks t ON t.id = w.tank_id
       JOIN machines m ON m.id = w.machine_id
       JOIN employees e ON e.id = w.employee_id
       WHERE w.employee_id = $1 AND w.left_at IS NULL`;
    if (opts && opts.excludeMachineId != null) {
      params.push(Number(opts.excludeMachineId));
      sql += ` AND w.machine_id <> $${params.length}`;
    }
    if (opts && opts.exceptCard) {
      params.push(Number(opts.exceptCard.tankId), Number(opts.exceptCard.pieceNumber), Number(opts.exceptCard.machineId));
      sql += ` AND NOT (w.tank_id = $${params.length - 2} AND w.piece_number = $${params.length - 1} AND w.machine_id = $${params.length})`;
    }
    sql += ` ORDER BY w.assigned_at ASC, w.id ASC`;
    const { rows } = await client.query(sql, params);
    return rows[0] || null;
  }

  async function findOpenAssignmentsForEmployee(employeeId, client = pool, opts = {}) {
    const params = [Number(employeeId)];
    let sql = `SELECT w.*, t.tank_number, m.name AS machine_name, e.name AS employee_name, e.code AS employee_code
       FROM fab_tank_workers w
       JOIN tanks t ON t.id = w.tank_id
       JOIN machines m ON m.id = w.machine_id
       JOIN employees e ON e.id = w.employee_id
       WHERE w.employee_id = $1 AND w.left_at IS NULL`;
    if (opts && opts.excludeMachineId != null) {
      params.push(Number(opts.excludeMachineId));
      sql += ` AND w.machine_id <> $${params.length}`;
    }
    if (opts && opts.exceptCard) {
      params.push(Number(opts.exceptCard.tankId), Number(opts.exceptCard.pieceNumber), Number(opts.exceptCard.machineId));
      sql += ` AND NOT (w.tank_id = $${params.length - 2} AND w.piece_number = $${params.length - 1} AND w.machine_id = $${params.length})`;
    }
    sql += ` ORDER BY w.assigned_at ASC, w.id ASC`;
    const { rows } = await client.query(sql, params);
    return rows;
  }

  /**
   * Legacy Phase-Based transfer closed the prior membership so the employee could join
   * another team/kiosk. Simplified FAB previously rejected with employee_busy instead.
   * Closing prior open fab_tank_workers rows (and their card membership) restores mobility
   * without deleting history or double-counting labor.
   */
  async function releasePriorOpenAssignmentsForEmployee(client, employeeId, opts = {}) {
    const empId = Number(employeeId);
    const at = opts.at || new Date();
    const prior = await findOpenAssignmentsForEmployee(empId, client, {
      excludeMachineId: opts.excludeMachineId,
      exceptCard: opts.exceptCard,
    });
    const released = [];
    for (const row of prior) {
      await closeWorkerRow(row.id, client, at);
      if (row.session_id) {
        const remaining = await loadOpenWorkers(row.tank_id, row.piece_number, row.machine_id, client);
        await snapshotFabWorkersToSession(row.session_id, remaining, client);
      }
      try {
        const team = await ensureInternalFabTeam({ id: row.machine_id }, client);
        await closeMembershipForInternalTeam(team.id, empId, client, at, { machineId: row.machine_id });
      } catch (_err) {
        /* membership close is best-effort */
      }
      released.push({
        worker_id: Number(row.id),
        machine_id: Number(row.machine_id),
        machine_name: row.machine_name || null,
        tank_id: Number(row.tank_id),
        tank_number: row.tank_number || null,
        piece_number: Number(row.piece_number) || 1,
        session_id: row.session_id != null ? Number(row.session_id) : null,
        assigned_by: row.assigned_by || null,
      });
    }
    return released;
  }

  async function closeWorkerRow(workerId, client = pool, at = new Date()) {
    await client.query(
      `UPDATE fab_tank_workers
       SET left_at = $2, status = 'left', updated_at = NOW()
       WHERE id = $1 AND left_at IS NULL`,
      [Number(workerId), at]
    );
  }

  async function closeOpenWorkersForPiece(tankId, pieceNumber, machineId, client = pool, at = new Date()) {
    const params = [Number(tankId), Number(pieceNumber), at];
    let sql = `UPDATE fab_tank_workers
               SET left_at = $3, status = 'left', updated_at = NOW()
               WHERE tank_id = $1 AND piece_number = $2 AND left_at IS NULL`;
    if (machineId != null) {
      params.push(Number(machineId));
      sql += ` AND machine_id = $${params.length}`;
    }
    await client.query(sql, params);
  }

  async function closeOpenWorkersForSession(sessionId, client = pool, at = new Date()) {
    await client.query(
      `UPDATE fab_tank_workers
       SET left_at = $2, status = 'left', updated_at = NOW()
       WHERE session_id = $1 AND left_at IS NULL`,
      [Number(sessionId), at]
    );
  }

  async function openMembershipForInternalTeam(teamId, employee, client = pool) {
    const empId = Number(employee.employee_id || employee.id);
    const { rows } = await client.query(
      `SELECT id FROM employee_team_memberships
       WHERE employee_id = $1 AND team_id = $2 AND left_at IS NULL
       LIMIT 1`,
      [empId, Number(teamId)]
    );
    if (rows[0]) return;
    await client.query(
      `INSERT INTO employee_team_memberships
         (employee_id, team_id, joined_at, left_at, source, reason)
       VALUES ($1, $2, NOW(), NULL, 'fab_kiosk', 'Fabrication simplified confirm')`,
      [empId, Number(teamId)]
    );
  }

  async function closeMembershipForInternalTeam(teamId, employeeId, client = pool, at = new Date(), opts = {}) {
    const mid = opts && opts.machineId != null ? Number(opts.machineId) : null;
    if (mid) {
      const stillOpen = await compat.optionalQuery(
        client,
        `SELECT 1 FROM fab_tank_workers
         WHERE machine_id = $1 AND employee_id = $2 AND left_at IS NULL AND session_id IS NOT NULL
         LIMIT 1`,
        [mid, Number(employeeId)]
      );
      if (stillOpen.ok && stillOpen.rows.length) return;
    }
    await client.query(
      `UPDATE employee_team_memberships
       SET left_at = $3::timestamptz
       WHERE team_id = $1 AND employee_id = $2 AND left_at IS NULL AND source = 'fab_kiosk'`,
      [Number(teamId), Number(employeeId), at]
    );
  }

  /**
   * Persist session_team_members with each worker's recorded hourly_rate at session/join time.
   * Only replaces initial rows when replaceInitial=true (immediately after startSessionCore, so
   * multi-card FAB-INTERNAL memberships from other cards on the same machine are excluded).
   * On mid-session add/remove, never deletes historical participants who already worked the session.
   */
  async function snapshotFabWorkersToSession(sessionId, workers, client = pool, opts = {}) {
    if (!sessionId || !workers || !workers.length) return;
    const sid = Number(sessionId);
    if (opts && opts.replaceInitial) {
      await client.query(`DELETE FROM session_team_members WHERE session_id = $1`, [sid]);
    }
    for (const w of workers) {
      let rate =
        w.recorded_hourly_rate != null
          ? Number(w.recorded_hourly_rate)
          : w.hourly_rate != null
            ? Number(w.hourly_rate)
            : w.employee_hourly_rate != null
              ? Number(w.employee_hourly_rate)
              : null;
      if (rate == null || !Number.isFinite(rate)) {
        const er = await client
          .query(`SELECT hourly_rate FROM employees WHERE id = $1`, [Number(w.employee_id)])
          .catch(() => ({ rows: [] }));
        rate = er.rows[0] && er.rows[0].hourly_rate != null ? Number(er.rows[0].hourly_rate) : 0;
      }
      rate = Math.round((Number(rate) || 0) * 100) / 100;
      await client.query(
        `INSERT INTO session_team_members
           (session_id, employee_id, employee_code, employee_name, hourly_rate)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (session_id, employee_id) DO UPDATE
           SET employee_code = COALESCE(session_team_members.employee_code, EXCLUDED.employee_code),
               employee_name = COALESCE(session_team_members.employee_name, EXCLUDED.employee_name),
               hourly_rate = COALESCE(session_team_members.hourly_rate, EXCLUDED.hourly_rate)`,
        [sid, Number(w.employee_id), w.code || null, w.name || null, rate]
      ).catch(async () => {
        const upd = await client.query(
          `UPDATE session_team_members
           SET employee_code = COALESCE(employee_code, $3),
               employee_name = COALESCE(employee_name, $4),
               hourly_rate = COALESCE(hourly_rate, $5)
           WHERE session_id = $1 AND employee_id = $2`,
          [sid, Number(w.employee_id), w.code || null, w.name || null, rate]
        );
        if (!upd.rowCount) {
          await client.query(
            `INSERT INTO session_team_members
               (session_id, employee_id, employee_code, employee_name, hourly_rate)
             VALUES ($1, $2, $3, $4, $5)`,
            [sid, Number(w.employee_id), w.code || null, w.name || null, rate]
          );
        }
      });
    }
  }

  /**
   * Confirm employees for tank+piece on this machine. Does NOT start a session / labor.
   */
  async function confirmEmployees(machine, { tankNumber, pieceNumber, employeeIds }) {
    if (!(await isFabSchemaReady())) {
      return {
        ok: false,
        status: 503,
        body: { ok: false, error: 'schema_not_ready', message: 'Fabrication employee schema is not ready.' },
      };
    }
    if (!(await machineIsFabSimplified(machine.id))) {
      return {
        ok: false,
        status: 403,
        body: { ok: false, error: 'not_simplified', message: 'This machine is not on the simplified Fabrication workflow.' },
      };
    }
    const tankNorm = normalizeTankNumber(tankNumber);
    if (!tankNorm) {
      return { ok: false, status: 400, body: { ok: false, error: 'validation', message: 'Tank is required.' } };
    }
    const piece = Number(pieceNumber);
    if (!Number.isInteger(piece) || piece < 1 || piece > 8) {
      return { ok: false, status: 400, body: { ok: false, error: 'validation', message: 'Piece is required.' } };
    }
    const ids = Array.isArray(employeeIds)
      ? [...new Set(employeeIds.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0))]
      : [];
    if (!ids.length) {
      return {
        ok: false,
        status: 400,
        body: { ok: false, error: 'validation', message: 'Select at least one employee before confirming.' },
      };
    }

    const tankRowRaw = await validateTankExists(tankNorm);
    if (!tankRowRaw) {
      return {
        ok: false,
        status: 404,
        body: { ok: false, error: 'tank_not_found', message: 'Tank not found. Create the tank in Admin before starting Fabrication.' },
      };
    }
    const tankRow = await ensurePersistentReworkStatus(tankRowRaw);
    const st = normalizeTankStatus(tankRow.status);
    if (st === 'archived') {
      return {
        ok: false,
        status: 403,
        body: { ok: false, error: 'tank_archived', message: 'Tank is completed. Restore before use.' },
      };
    }
    if (st !== 'rework_required' && (tankRow.fab_completed_at || ['ready_for_assembly','assembly_in_progress','ready_for_testing','testing_in_progress','ready_for_dome_install','dome_installed'].includes(st))) {
      return {
        ok: false,
        status: 403,
        body: {
          ok: false,
          error: 'fab_complete_no_rework',
          message: 'Tank has completed FAB and is not assigned for rework.',
        },
      };
    }

    const pieceCount = Math.min(8, Math.max(1, Number(tankRow.piece_count) || 1));
    await ensureTankPieces(tankRow.id, pieceCount);
    const resolved = await resolvePieceForTank(tankRow.id, piece);
    if (!resolved.ok) return resolved;
    if (st !== 'rework_required' && resolved.piece && String(resolved.piece.status || '').toLowerCase() === 'completed') {
      return {
        ok: false,
        status: 409,
        body: {
          ok: false,
          error: 'piece_completed',
          message: `Piece ${piece} is already completed. Select another piece, or scan Tank Complete if all pieces are done.`,
          pieces: resolved.pieces,
        },
      };
    }

    await ensureWorkerHourlyRateColumn(pool);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await lockPieceAndEmployees(client, {
        tankId: tankRow.id,
        pieceNumber: piece,
        employeeIds: ids,
      });

      // Cross-workflow: a previous End Shift on another machine re-stages its crew (no labor). Once
      // that production is safely ended, this machine may take the piece/employee over (history is kept).
      // Keep any NOT STARTED carry-over cards on THIS same machine intact so multi-card crews keep them.
      await compat.releaseCarryOverWorkers(client, { tankId: tankRow.id, pieceNumber: piece, exceptMachineId: machine.id });
      await compat.releaseCarryOverWorkers(client, {
        employeeIds: ids,
        exceptMachineId: machine.id,
      });

      // Block confirm if another machine has active FAB workers on this tank+piece.
      const otherMachine = await compat.findActiveWorkersOnPiece(client, tankRow.id, piece, machine.id);
      if (otherMachine) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          status: 409,
          body: {
            ok: false,
            error: 'piece_on_other_machine',
            message: `Piece ${piece} is already assigned on ${otherMachine.machine_name}.`,
          },
        };
      }
      // Block confirm if a Phase-Based team has an open session on this piece (any machine).
      const legacyOnPiece = await compat.findOpenSessionOnPiece(client, tankRow.id, piece, machine.id);
      if (legacyOnPiece) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          status: 409,
          body: {
            ok: false,
            error: 'piece_in_use',
            message: `Piece ${piece} is currently being worked on by ${legacyOnPiece.team_name || 'another team'} / ${legacyOnPiece.machine_name}. End Shift there first.`,
          },
        };
      }
      // Block confirm if any selected employee is working in a Phase-Based team right now.
      const legacyBusy = await compat.findPhaseTeamConflicts(client, ids);
      if (legacyBusy.length) {
        const b = legacyBusy[0];
        await client.query('ROLLBACK');
        return {
          ok: false,
          status: 409,
          body: {
            ok: false,
            error: 'employee_busy',
            message: `${b.employee_name} is working with team ${b.team_name} on ${b.machine_name}. End Shift there first.`,
          },
        };
      }

      const now = new Date();
      const existing = await loadOpenWorkers(tankRow.id, piece, machine.id, client);
      const existingByEmp = new Map(existing.map((w) => [w.employee_id, w]));
      const keep = new Set(ids);

      for (const w of existing) {
        if (!keep.has(w.employee_id)) {
          // Only allow remove if no running labor session yet OR worker can leave mid-production via remove API
          // Confirm before START: close unselected; after START use removeEmployee
          if (w.session_id == null) {
            await closeWorkerRow(w.id, client, now);
            const team = await ensureInternalFabTeam(machine, client);
            await closeMembershipForInternalTeam(team.id, w.employee_id, client, now, { machineId: machine.id });
          }
        }
      }

      for (const empId of ids) {
        if (!(await employeeIsFabEligible(empId, client))) {
          await client.query('ROLLBACK');
          return {
            ok: false,
            status: 403,
            body: { ok: false, error: 'not_eligible', message: 'Employee is not assigned to Fabrication shop.' },
          };
        }
        const { rows: empRows } = await client.query(
          `SELECT id, code, name, hourly_rate FROM employees WHERE id = $1 AND COALESCE(is_active, 1) = 1`,
          [empId]
        );
        if (!empRows[0]) {
          await client.query('ROLLBACK');
          return {
            ok: false,
            status: 404,
            body: { ok: false, error: 'unknown_employee', message: 'Employee not found or inactive.' },
          };
        }
        // Restore legacy mobility: auto-close prior Simplified assignments on other kiosks
        // (history preserved via left_at). Same-machine multi-tank stays allowed.
        await releasePriorOpenAssignmentsForEmployee(client, empId, {
          excludeMachineId: machine.id,
          exceptCard: { tankId: tankRow.id, pieceNumber: piece, machineId: machine.id },
          at: now,
        });
        if (!existingByEmp.has(empId)) {
          const empRate = empRows[0].hourly_rate != null ? Number(empRows[0].hourly_rate) : null;
          await client.query(
            `INSERT INTO fab_tank_workers
               (tank_id, machine_id, piece_number, employee_id, status, assigned_at, assigned_by, hourly_rate)
             VALUES ($1, $2, $3, $4, 'assigned', $5, 'fab_confirm', $6)`,
            [tankRow.id, machine.id, piece, empId, now, empRate]
          );
        }
      }

      await setMachineActiveTank(machine.id, tankRow.id, client);
      await client.query(
        `UPDATE tanks SET current_piece_number = $2, updated_at = NOW() WHERE id = $1`,
        [tankRow.id, piece]
      ).catch(() => {});

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    const workers = await loadOpenWorkers(tankRow.id, piece, machine.id);
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        confirmed: true,
        labor_started: false,
        tank_id: Number(tankRow.id),
        tank_number: tankRow.tank_number,
        piece_number: piece,
        employees: workers,
      },
    };
  }

  /**
   * Add one employee during active production (or pre-START confirm set).
   */
  async function addEmployee(machine, { tankId, pieceNumber, employeeId }) {
    if (!(await isFabSchemaReady())) {
      return { ok: false, status: 503, body: { ok: false, error: 'schema_not_ready', message: 'Schema not ready.' } };
    }
    const empId = Number(employeeId);
    const piece = Number(pieceNumber);
    const tid = Number(tankId);
    if (!Number.isInteger(empId) || !Number.isInteger(piece) || !Number.isInteger(tid)) {
      return { ok: false, status: 400, body: { ok: false, error: 'validation', message: 'tank, piece, and employee are required.' } };
    }
    await ensureWorkerHourlyRateColumn(pool);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await lockPieceAndEmployees(client, {
        tankId: tid,
        pieceNumber: piece,
        employeeIds: [empId],
      });
      if (!(await employeeIsFabEligible(empId, client))) {
        await client.query('ROLLBACK');
        return { ok: false, status: 403, body: { ok: false, error: 'not_eligible', message: 'Employee not eligible for Fabrication.' } };
      }
      const { rows: empRows } = await client.query(
        `SELECT id, code, name, hourly_rate FROM employees WHERE id = $1 AND COALESCE(is_active, 1) = 1`,
        [empId]
      );
      if (!empRows[0]) {
        await client.query('ROLLBACK');
        return { ok: false, status: 404, body: { ok: false, error: 'unknown_employee', message: 'Employee not found.' } };
      }
      await compat.releaseCarryOverWorkers(client, {
        employeeIds: [empId],
        exceptMachineId: machine.id,
      });
      const legacyOnPiece = await compat.findOpenSessionOnPiece(client, tid, piece, machine.id);
      if (legacyOnPiece) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          status: 409,
          body: {
            ok: false,
            error: 'piece_in_use',
            message: `Piece ${piece} is currently being worked on by ${legacyOnPiece.team_name || 'another team'} / ${legacyOnPiece.machine_name}. End Shift there first.`,
          },
        };
      }
      const legacyBusyAdd = await compat.findPhaseTeamConflicts(client, [empId]);
      if (legacyBusyAdd.length) {
        const b = legacyBusyAdd[0];
        await client.query('ROLLBACK');
        return {
          ok: false,
          status: 409,
          body: {
            ok: false,
            error: 'employee_busy',
            message: `${b.employee_name} is working with team ${b.team_name} on ${b.machine_name}. End Shift there first.`,
          },
        };
      }
      const existingOnCard = await loadOpenWorkers(tid, piece, machine.id, client);
      if (existingOnCard.some((w) => Number(w.employee_id) === empId)) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          status: 409,
          body: {
            ok: false,
            error: 'already_assigned',
            message: `${empRows[0].name} is already assigned to this piece.`,
          },
        };
      }
      const now = new Date();
      await releasePriorOpenAssignmentsForEmployee(client, empId, {
        excludeMachineId: machine.id,
        exceptCard: { tankId: tid, pieceNumber: piece, machineId: machine.id },
        at: now,
      });

      const { rows: activeSessRows } = await client.query(
        `SELECT id, tank_id, piece_number, status, stopped_at, finished_at
         FROM machine_sessions
         WHERE machine_id = $1 AND tank_id = $2 AND COALESCE(piece_number, 1) = $3
           AND status IN ('running', 'stopped')
         ORDER BY started_at DESC LIMIT 1`,
        [machine.id, tid, piece]
      );
      const activeSession = activeSessRows[0] && !activeSessRows[0].finished_at ? activeSessRows[0] : null;

      const team = await ensureInternalFabTeam(machine, client);
      const empRate = empRows[0].hourly_rate != null ? Number(empRows[0].hourly_rate) : null;
      await client.query(
        `INSERT INTO fab_tank_workers
           (tank_id, machine_id, piece_number, employee_id, status, assigned_at, session_id, assigned_by, hourly_rate)
         VALUES ($1, $2, $3, $4, 'assigned', $5, $6, 'fab_add', $7)`,
        [tid, machine.id, piece, empId, now, activeSession ? activeSession.id : null, empRate]
      );
      if (activeSession) {
        await openMembershipForInternalTeam(team.id, empRows[0], client);
        const workers = await loadOpenWorkers(tid, piece, machine.id, client);
        await snapshotFabWorkersToSession(activeSession.id, workers, client);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        employees: await loadOpenWorkers(tid, piece, machine.id),
      },
    };
  }

  async function removeEmployee(machine, { tankId, pieceNumber, employeeId }) {
    if (!(await isFabSchemaReady())) {
      return { ok: false, status: 503, body: { ok: false, error: 'schema_not_ready', message: 'Schema not ready.' } };
    }
    const empId = Number(employeeId);
    const piece = Number(pieceNumber);
    const tid = Number(tankId);
    const { rows } = await pool.query(
      `SELECT * FROM fab_tank_workers
       WHERE tank_id = $1 AND piece_number = $2 AND machine_id = $3
         AND employee_id = $4 AND left_at IS NULL
       LIMIT 1`,
      [tid, piece, machine.id, empId]
    );
    if (!rows[0]) {
      return { ok: false, status: 404, body: { ok: false, error: 'not_assigned', message: 'Employee is not on this piece.' } };
    }
    const remaining = await loadOpenWorkers(tid, piece, machine.id);
    // Allow clearing the last employee on a confirmed-but-not-started card so operators
    // can free stale assignments without End Shift. Keep the guard once labor has started.
    if (remaining.length <= 1 && rows[0].session_id != null) {
      return {
        ok: false,
        status: 409,
        body: {
          ok: false,
          error: 'last_employee',
          message: 'Cannot remove the last employee. Add another employee first, or End Shift / complete the piece.',
        },
      };
    }
    const now = new Date();
    await closeWorkerRow(rows[0].id, pool, now);
    const team = await ensureInternalFabTeam(machine);
    await closeMembershipForInternalTeam(team.id, empId, pool, now, { machineId: machine.id });
    if (rows[0].session_id) {
      const workers = await loadOpenWorkers(tid, piece, machine.id);
      await snapshotFabWorkersToSession(rows[0].session_id, workers, pool);
    }
    const remainingWorkers = await loadOpenWorkers(tid, piece, machine.id);
    const { rows: empInfo } = await pool.query(
      `SELECT id, code, name FROM employees WHERE id = $1`,
      [empId]
    );
    const employee = empInfo[0]
      ? { id: Number(empInfo[0].id), code: empInfo[0].code, name: empInfo[0].name }
      : { id: empId };
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        action: 'employee_out',
        card_scoped: true,
        employee,
        employees: remainingWorkers,
        confirmation_line: `${employee.name || employee.code || 'Employee'} marked out.`,
        message: `${employee.name || employee.code || 'Employee'} marked out.`,
      },
    };
  }

  /**
   * START — opens FAB_PRODUCTION session for confirmed employees. Labor begins here.
   */
  async function startConfirmedProduction(machine, { tankNumber, pieceNumber, notes }) {
    if (!(await isFabSchemaReady())) {
      return {
        ok: false,
        status: 503,
        body: { ok: false, error: 'schema_not_ready', message: 'Fabrication employee schema is not ready.' },
      };
    }
    if (!(await machineIsFabSimplified(machine.id))) {
      return {
        ok: false,
        status: 403,
        body: { ok: false, error: 'not_simplified', message: 'This machine is not on the simplified Fabrication workflow.' },
      };
    }
    const tankNorm = normalizeTankNumber(tankNumber);
    const piece = Number(pieceNumber);
    if (!tankNorm || !Number.isInteger(piece)) {
      return { ok: false, status: 400, body: { ok: false, error: 'validation', message: 'Tank and piece are required.' } };
    }
    const tankRowRaw = await validateTankExists(tankNorm);
    if (!tankRowRaw) {
      return {
        ok: false,
        status: 404,
        body: { ok: false, error: 'tank_not_found', message: 'Tank not found.' },
      };
    }
    const workers = await loadOpenWorkers(tankRowRaw.id, piece, machine.id);
    if (!workers.length) {
      return {
        ok: false,
        status: 409,
        body: {
          ok: false,
          error: 'need_confirm',
          message: 'Confirm employees before pressing START.',
        },
      };
    }

    const team = await ensureInternalFabTeam(machine);
    // Open memberships for snapshot / legacy session_team_members (labor uses fab_tank_workers intervals)
    for (const w of workers) {
      await openMembershipForInternalTeam(team.id, w, pool);
    }

    if (typeof startSessionCore !== 'function') {
      return {
        ok: false,
        status: 500,
        body: { ok: false, error: 'misconfigured', message: 'startSessionCore not wired.' },
      };
    }

    const result = await startSessionCore(machine, {
      team,
      tankNumber: tankNorm,
      phaseRaw: FAB_PRODUCTION.code,
      pieceNumber: piece,
      notes: notes || null,
    });

    if (!result.ok) {
      // Roll back memberships opened for this attempt if session failed (preserving other open cards).
      for (const w of workers) {
        await closeMembershipForInternalTeam(team.id, w.employee_id, pool, new Date(), { machineId: machine.id });
      }
      if (result.body && result.body.error === 'piece_in_use') {
        await pool.query(
          `UPDATE fab_tank_workers
           SET left_at = NOW(), status = 'left', updated_at = NOW()
           WHERE tank_id = $1 AND piece_number = $2 AND machine_id = $3
             AND left_at IS NULL AND session_id IS NULL`,
          [tankRowRaw.id, piece, machine.id]
        ).catch(() => {});
      }
      return result;
    }

    const session = result.body && result.body.session;
    const sessionId = session && session.id;
    if (sessionId) {
      await ensureWorkerHourlyRateColumn(pool);
      await pool.query(
        `UPDATE fab_tank_workers w
         SET session_id = $1,
             hourly_rate = COALESCE(e.hourly_rate, w.hourly_rate, 0),
             updated_at = NOW()
         FROM employees e
         WHERE e.id = w.employee_id
           AND w.tank_id = $2 AND w.piece_number = $3 AND w.machine_id = $4 AND w.left_at IS NULL`,
        [sessionId, tankRowRaw.id, piece, machine.id]
      );
      const startedWorkers = await loadOpenWorkers(tankRowRaw.id, piece, machine.id);
      await snapshotFabWorkersToSession(sessionId, startedWorkers, pool, { replaceInitial: true });
    }

    return {
      ok: true,
      status: result.status || 200,
      body: {
        ...result.body,
        fab_simplified: true,
        employees: await loadOpenWorkers(tankRowRaw.id, piece, machine.id),
      },
    };
  }

  /**
   * Labor intervals for a tank from fab_tank_workers (used by reporting).
   * Returns null if no fab worker history exists for the tank (caller uses legacy path).
   */
  async function loadFabWorkerIntervalsForTank(tankId, client = pool) {
    if (!(await isFabSchemaReady(client))) return null;
    const { rows } = await client.query(
      `SELECT w.employee_id, w.machine_id, w.piece_number, w.assigned_at, w.left_at,
              w.session_id, e.code, e.name
       FROM fab_tank_workers w
       JOIN employees e ON e.id = w.employee_id
       WHERE w.tank_id = $1
       ORDER BY w.assigned_at ASC, w.id ASC`,
      [Number(tankId)]
    );
    if (!rows.length) return null;
    return rows.map((r) => ({
      employee_id: Number(r.employee_id),
      machine_id: Number(r.machine_id),
      piece_number: Number(r.piece_number),
      started_at: r.assigned_at,
      ended_at: r.left_at,
      session_id: r.session_id != null ? Number(r.session_id) : null,
      code: r.code || null,
      name: r.name,
    }));
  }

  /**
   * Assembly-style production cards for this machine (confirmed and/or running).
   * One card per tank+piece with open fab_tank_workers and/or open machine_sessions.
   */
  async function listProductionCards(machine) {
    if (!(await isFabSchemaReady()) || !(await machineIsFabSimplified(machine.id))) {
      return [];
    }
    const mid = Number(machine.id);
    const { rows: keys } = await pool.query(
      `SELECT DISTINCT tank_id, piece_number
       FROM (
         SELECT tank_id, piece_number FROM fab_tank_workers
         WHERE machine_id = $1 AND left_at IS NULL
         UNION
         SELECT tank_id, COALESCE(piece_number, 1) AS piece_number
         FROM machine_sessions
         WHERE machine_id = $1 AND status IN ('running', 'stopped')
       ) x
       ORDER BY tank_id, piece_number`,
      [mid]
    );
    const cards = [];
    const seenTankIds = new Set();
    for (const key of keys) {
      const tankId = Number(key.tank_id);
      const pieceNumber = Number(key.piece_number) || 1;
      const { rows: tankRows } = await pool.query(
        `SELECT id, tank_number, status, piece_count, current_piece_number, fab_completed_at
         FROM tanks WHERE id = $1`,
        [tankId]
      );
      const tank = tankRows[0];
      if (!tank) continue;
      seenTankIds.add(tankId);
      const workers = await loadOpenWorkers(tankId, pieceNumber, mid);
      let session = null;
      if (typeof getOpenSessionsForMachine === 'function') {
        const open = await getOpenSessionsForMachine(mid);
        const matches = open.filter(
          (s) => Number(s.tank_id) === tankId && Number(s.piece_number || 1) === pieceNumber
        );
        // Prefer the parent FAB_PRODUCTION session over a parallel DOME_INSTALL recorder so
        // live production/labor clocks do not reset during Dome Install.
        const row =
          matches.find((s) => String(s.activity_code || '').toUpperCase() !== 'DOME_INSTALL') ||
          matches[0] ||
          null;
        session = row && typeof mapSession === 'function' ? await mapSession(row) : row || null;
      }
      const labor = await computeOpenCardLaborMs(tankId, pieceNumber, mid, session);
      const runningMs =
        session && session.elapsed_ms != null
          ? Number(session.elapsed_ms) || 0
          : session
            ? Math.max(0, Date.now() - new Date(session.started_at).getTime())
            : 0;
      const stopReason = session ? String(session.stop_reason || '').toLowerCase() : '';
      const pieceCount = Math.min(8, Math.max(1, Number(tank.piece_count) || 1));
      let piecesComplete = false;
      try {
        if (typeof ensureTankPieces === 'function') await ensureTankPieces(tankId, pieceCount);
        const { rows: pieceRows } = await pool.query(
          `SELECT piece_number, status FROM tank_pieces
           WHERE tank_id = $1 AND piece_number BETWEEN 1 AND $2`,
          [tankId, pieceCount]
        );
        piecesComplete =
          pieceRows.length >= pieceCount &&
          pieceRows.every((p) => String(p.status || '').toLowerCase() === 'completed');
      } catch (_err) {
        piecesComplete = false;
      }
      let status = 'confirmed';
      if (session) {
        if (session.status === 'running') status = 'running';
        else if (stopReason === 'lunch' || stopReason === 'break') status = 'lunch';
        else if (stopReason === 'downtime') status = 'downtime';
        else if (stopReason === 'qa_qc') status = 'qa_qc';
        else if (session.status === 'stopped') status = 'paused';
      } else if (piecesComplete && !tank.fab_completed_at && normalizeTankStatus(tank.status) !== 'rework_required') {
        status = 'ready_for_tank_complete';
      } else if (!workers.length) {
        status = 'idle';
      }
      cards.push({
        tank_id: tankId,
        tank_number: tank.tank_number,
        piece_number: pieceNumber,
        tank_status: tank.status,
        fab_completed_at: tank.fab_completed_at || null,
        all_pieces_complete: piecesComplete,
        status,
        status_label:
          status === 'running'
            ? 'Working'
            : status === 'confirmed'
              ? 'NOT STARTED'
              : status === 'ready_for_tank_complete'
                ? 'Ready for Tank Complete'
                : status === 'lunch'
                  ? 'Lunch'
                  : status === 'downtime'
                    ? 'Downtime'
                    : status === 'qa_qc'
                      ? 'QA/QC'
                      : status === 'paused'
                        ? 'Paused'
                        : 'Idle',
        workers: workers.map((w) => ({
          employee_id: w.employee_id,
          id: w.employee_id,
          code: w.code,
          name: w.name,
          assigned_at: w.assigned_at,
          session_id: w.session_id,
        })),
        session,
        production_running_ms: runningMs,
        // Timers stay blank until START opens a session.
        production_running_display: session ? formatMsClock(runningMs) : '—',
        labor_ms: labor,
        labor_display: session ? formatMsClock(labor) : '—',
        confirmed: workers.length > 0,
        labor_started: Boolean(session),
        ready_for_tank_complete: status === 'ready_for_tank_complete' || (piecesComplete && !tank.fab_completed_at),
      });
    }

    // After the last Piece Complete the open card disappears, which previously hid Tank Complete.
    // Surface tanks this machine finished whose pieces are all done but FAB was never released.
    const { rows: readyTanks } = await pool.query(
      `SELECT t.id, t.tank_number, t.status, t.piece_count, t.current_piece_number, t.fab_completed_at
       FROM tanks t
       WHERE t.fab_completed_at IS NULL
         AND LOWER(TRIM(COALESCE(t.status, ''))) IN ('active', 'paused', 'waiting')
         AND EXISTS (
           SELECT 1 FROM machine_sessions ms
           WHERE ms.tank_id = t.id AND ms.machine_id = $1 AND ms.finished_at IS NOT NULL
         )
         AND COALESCE(t.piece_count, 1) > 0
         AND NOT EXISTS (
           SELECT 1 FROM tank_pieces tp
           WHERE tp.tank_id = t.id
             AND tp.piece_number BETWEEN 1 AND COALESCE(t.piece_count, 1)
             AND LOWER(TRIM(COALESCE(tp.status, ''))) <> 'completed'
         )
         AND (
           SELECT COUNT(*)::int FROM tank_pieces tp
           WHERE tp.tank_id = t.id
             AND tp.piece_number BETWEEN 1 AND COALESCE(t.piece_count, 1)
             AND LOWER(TRIM(COALESCE(tp.status, ''))) = 'completed'
         ) >= COALESCE(t.piece_count, 1)
       ORDER BY t.updated_at DESC NULLS LAST
       LIMIT 12`,
      [mid]
    );
    for (const tank of readyTanks) {
      const tankId = Number(tank.id);
      if (seenTankIds.has(tankId)) continue;
      const pieceNumber = Math.min(
        8,
        Math.max(1, Number(tank.current_piece_number) || Number(tank.piece_count) || 1)
      );
      cards.push({
        tank_id: tankId,
        tank_number: tank.tank_number,
        piece_number: pieceNumber,
        tank_status: tank.status,
        fab_completed_at: null,
        all_pieces_complete: true,
        status: 'ready_for_tank_complete',
        status_label: 'Ready for Tank Complete',
        workers: [],
        session: null,
        production_running_ms: 0,
        production_running_display: '—',
        labor_ms: 0,
        labor_display: '—',
        confirmed: false,
        labor_started: false,
        ready_for_tank_complete: true,
      });
    }
    return cards;
  }

  function formatMsClock(ms) {
    const totalSec = Math.floor(Math.max(0, Number(ms) || 0) / 1000);
    const hh = Math.floor(totalSec / 3600);
    const mm = Math.floor((totalSec % 3600) / 60);
    const ss = totalSec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    if (hh > 0) return `${pad(hh)}:${pad(mm)}:${pad(ss)}`;
    return `${pad(mm)}:${pad(ss)}`;
  }

  async function computeOpenCardLaborMs(tankId, pieceNumber, machineId, session) {
    if (!session || !session.started_at) return 0;
    const { rows } = await pool.query(
      `SELECT assigned_at, left_at, session_id, assigned_by FROM fab_tank_workers
       WHERE tank_id = $1 AND piece_number = $2 AND machine_id = $3
         AND NOT (session_id IS NULL AND assigned_by = $4)
         AND (left_at IS NULL OR left_at > assigned_at)`,
      [tankId, pieceNumber, machineId, compat.CARRY_OVER_SOURCE]
    );
    if (!rows.length) return 0;
    const nowMs = Date.now();
    const sid = session.id != null ? Number(session.id) : null;
    const [pausesMap, downtimesByTank] = await Promise.all([
      sid ? canon.loadSessionPausesMap(pool, [sid]) : Promise.resolve(new Map()),
      canon.loadDowntimesByTankMap(pool, [Number(tankId)]),
    ]);
    const pauses = sid ? pausesMap.get(sid) || [] : [];
    const downtimes = canon.filterDowntimesForSession(session, downtimesByTank.get(Number(tankId)) || []);
    const segs = canon.computeSessionActiveSegments(session, { pauses, downtimes, closeMs: nowMs });
    if (!segs.activeIntervals.length) return 0;

    let total = 0;
    for (const r of rows) {
      const a = canon.toMs(r.assigned_at);
      const b = r.left_at ? canon.toMs(r.left_at) : nowMs;
      if (a == null || b == null || b <= a) continue;
      const clipped = canon.intersectIntervalLists([{ start: a, end: b }], segs.activeIntervals);
      total += canon.mergeIntervalsMs(clipped);
    }
    return total;
  }

  /**
   * Card-scoped End Shift: stop production + labor for one tank+piece only.
   * Preserves finished session + closed labor intervals. Re-opens the same
   * employees as confirmed (NOT STARTED) so the piece can START next shift.
   * Other cards on this machine are untouched.
   */
  async function endShiftForCard(machine, { tankId, tankNumber, pieceNumber }) {
    if (!(await isFabSchemaReady())) {
      return {
        ok: false,
        status: 503,
        body: { ok: false, error: 'schema_not_ready', message: 'Fabrication schema is not ready.' },
      };
    }
    if (!(await machineIsFabSimplified(machine.id))) {
      return {
        ok: false,
        status: 403,
        body: { ok: false, error: 'not_simplified', message: 'Card End Shift is only for simplified Fabrication.' },
      };
    }
    const piece = Number(pieceNumber);
    if (!Number.isInteger(piece) || piece < 1) {
      return {
        ok: false,
        status: 400,
        body: { ok: false, error: 'need_piece', message: 'Select the piece card before End Shift.' },
      };
    }
    let tankRow = null;
    if (tankId != null && Number.isInteger(Number(tankId)) && Number(tankId) > 0) {
      const { rows } = await pool.query(`SELECT * FROM tanks WHERE id = $1`, [Number(tankId)]);
      tankRow = rows[0] || null;
    } else if (tankNumber) {
      tankRow = await validateTankExists(normalizeTankNumber(tankNumber));
    }
    if (!tankRow) {
      return {
        ok: false,
        status: 404,
        body: { ok: false, error: 'tank_not_found', message: 'Tank not found for End Shift.' },
      };
    }
    const tid = Number(tankRow.id);
    const mid = Number(machine.id);
    const open = typeof getOpenSessionsForMachine === 'function' ? await getOpenSessionsForMachine(mid) : [];
    const session =
      open.find((s) => Number(s.tank_id) === tid && Number(s.piece_number || 1) === piece) || null;
    const workersBefore = await loadOpenWorkers(tid, piece, mid);
    if (!session && !workersBefore.length) {
      return {
        ok: false,
        status: 409,
        body: {
          ok: false,
          error: 'no_card',
          message: `No active Fabrication work on Tank ${tankRow.tank_number} · Piece ${piece}.`,
        },
      };
    }

    const ts = new Date();
    const endTs =
      session && session.status === 'stopped' && session.stopped_at ? new Date(session.stopped_at) : ts;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (session) {
        await client.query(
          `UPDATE downtime_intervals
           SET ended_at = GREATEST(started_at, $1::timestamptz),
               duration_ms = GREATEST(0, EXTRACT(EPOCH FROM ($1::timestamptz - started_at)) * 1000)
           WHERE session_id = $2 AND ended_at IS NULL`,
          [endTs, Number(session.id)]
        );
        await compat.optionalQuery(
          client,
          `UPDATE machine_session_pauses
           SET ended_at = GREATEST(started_at, $1::timestamptz),
               duration_ms = GREATEST(0, ROUND(EXTRACT(EPOCH FROM ($1::timestamptz - started_at)) * 1000))::bigint
           WHERE session_id = $2 AND ended_at IS NULL`,
          [endTs, Number(session.id)]
        );
        if (session.status === 'stopped' && session.stopped_at) {
          await client.query(
            `UPDATE machine_sessions
             SET status = 'finished', finished_at = stopped_at, stop_reason = COALESCE(stop_reason, 'end_shift'),
                 updated_at = $1::timestamptz
             WHERE id = $2`,
            [ts, Number(session.id)]
          );
        } else {
          await client.query(
            `UPDATE machine_sessions
             SET status = 'finished', finished_at = $1::timestamptz, stop_reason = 'end_shift',
                 stopped_at = COALESCE(stopped_at, $1::timestamptz), updated_at = $1::timestamptz
             WHERE id = $2`,
            [ts, Number(session.id)]
          );
        }
      }

      // Close labor intervals for this card only (history preserved via left_at).
      await client.query(
        `UPDATE fab_tank_workers
         SET left_at = GREATEST(assigned_at, $3::timestamptz), status = 'left', updated_at = NOW()
         WHERE tank_id = $1 AND piece_number = $2 AND machine_id = $4 AND left_at IS NULL`,
        [tid, piece, endTs, mid]
      );

      // Close internal-team memberships for workers on this card who have no other active
      // Simplified session running on this machine (keeps rollback & membership history clean).
      const team = await ensureInternalFabTeam(machine, client);
      for (const w of workersBefore) {
        await closeMembershipForInternalTeam(team.id, w.employee_id, client, ts, { machineId: mid });
      }

      // Keep the same employees confirmed on the card for next-shift START.
      for (const w of workersBefore) {
        await client.query(
          `INSERT INTO fab_tank_workers
             (tank_id, machine_id, piece_number, employee_id, status, assigned_at, assigned_by)
           VALUES ($1, $2, $3, $4, 'assigned', $5, 'fab_end_shift')`,
          [tid, mid, piece, Number(w.employee_id), ts]
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    const remainingOpen =
      typeof getOpenSessionsForMachine === 'function' ? await getOpenSessionsForMachine(mid) : [];
    const otherStillActive = remainingOpen.some(
      (s) => !(Number(s.tank_id) === tid && Number(s.piece_number || 1) === piece)
    );
    // Only clear active tank pointer when nothing else is running on this machine.
    if (!otherStillActive && machine.active_tank_id != null && Number(machine.active_tank_id) === tid) {
      await pool.query(`UPDATE machines SET active_tank_id = NULL WHERE id = $1`, [mid]).catch(() => {});
    }

    const employees = await loadOpenWorkers(tid, piece, mid);
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        action: 'end_shift',
        fab_simplified: true,
        card_scoped: true,
        winder_level: false,
        tank_id: tid,
        tank_number: tankRow.tank_number,
        piece_number: piece,
        tank_numbers: [tankRow.tank_number],
        tank_count: 1,
        employees,
        labor_started: false,
        confirmation_line: `End Shift — Tank ${tankRow.tank_number} · Piece ${piece}. Press START when ready for the next shift.`,
        message: `End Shift applied to Tank ${tankRow.tank_number} · Piece ${piece} only. Other cards keep working.`,
      },
    };
  }

  async function getConfirmedState(machine) {
    if (!(await isFabSchemaReady()) || !(await machineIsFabSimplified(machine.id))) {
      return { fab_simplified: false, employees: [], confirmed: false };
    }
    const activeTankId = machine.active_tank_id != null ? Number(machine.active_tank_id) : null;
    if (!activeTankId) {
      return { fab_simplified: true, employees: [], confirmed: false, tank_id: null, piece_number: null };
    }
    // Prefer piece from open workers or tank current_piece
    const { rows: tankRows } = await pool.query(
      `SELECT id, tank_number, current_piece_number FROM tanks WHERE id = $1`,
      [activeTankId]
    );
    const tank = tankRows[0];
    if (!tank) {
      return { fab_simplified: true, employees: [], confirmed: false };
    }
    const openOnMachine = await pool.query(
      `SELECT DISTINCT piece_number FROM fab_tank_workers
       WHERE tank_id = $1 AND machine_id = $2 AND left_at IS NULL
       ORDER BY piece_number ASC`,
      [activeTankId, machine.id]
    );
    let piece =
      openOnMachine.rows[0] != null
        ? Number(openOnMachine.rows[0].piece_number)
        : tank.current_piece_number != null
          ? Number(tank.current_piece_number)
          : null;
    const employees = piece != null ? await loadOpenWorkers(activeTankId, piece, machine.id) : [];
    return {
      fab_simplified: true,
      tank_id: activeTankId,
      tank_number: tank.tank_number,
      piece_number: piece,
      employees,
      confirmed: employees.length > 0,
    };
  }

  return {
    FAB_PRODUCTION,
    isFabSchemaReady,
    invalidateSchemaCache,
    healFabSchema,
    machineIsFabSimplified,
    getMachineFabWorkflow,
    setMachineFabWorkflow,
    compat,
    listFabricationShopEmployees,
    employeeIsFabEligible,
    ensureInternalFabTeam,
    isInternalFabTeamBarcode,
    loadOpenWorkers,
    confirmEmployees,
    addEmployee,
    removeEmployee,
    startConfirmedProduction,
    endShiftForCard,
    closeOpenWorkersForPiece,
    closeOpenWorkersForSession,
    loadFabWorkerIntervalsForTank,
    listProductionCards,
    getConfirmedState,
    snapshotFabWorkersToSession,
    openMembershipForInternalTeam,
    closeMembershipForInternalTeam,
    findOpenAssignmentForEmployee,
    releasePriorOpenAssignmentsForEmployee,
  };
}

module.exports = {
  FAB_PRODUCTION,
  createFabEmployees,
};
