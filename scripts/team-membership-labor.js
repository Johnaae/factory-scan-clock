'use strict';

/**
 * Employee team membership history, membership-aware labor hours,
 * and manager phase-session time edits.
 */

const {
  createFabWorkflowCompat,
  isInternalFabTeamBarcode,
  CARRY_OVER_SOURCE,
  sessionWorkflowKind,
  FAB_WORKFLOW,
} = require('./fab-workflow-compat');
const canon = require('./canonical-fab-labor');

function createTeamMembershipAndLabor(pool, helpers = {}) {
  const fabCompat = createFabWorkflowCompat(pool);
  const {
    nowIso = () => new Date().toISOString(),
    sessionElapsedMs,
    isProductionPhaseCode,
    roundHours2 = (n) => Math.round((Number(n) || 0) * 100) / 100,
    formatDurationSummary,
    displayMachineName = (n) => n,
    laborHourCorrection = null,
  } = helpers;
  const { createLaborHourCorrection, SOURCE_KINDS, correctionKey } = require('./labor-hour-correction');
  const lhc = laborHourCorrection || createLaborHourCorrection(pool, { nowIso });

  function toMs(iso) {
    if (!iso) return null;
    const t = new Date(iso).getTime();
    return Number.isNaN(t) ? null : t;
  }

  function overlapMs(aStart, aEnd, bStart, bEnd) {
    const start = Math.max(aStart, bStart);
    const end = Math.min(aEnd, bEnd);
    return Math.max(0, end - start);
  }

  /** Always "Xh Ym" from milliseconds (minutes rounded; never treat decimal hour digits as minutes). */
  function formatXhYmFromMs(ms) {
    const totalMin = Math.round(Math.max(0, Number(ms) || 0) / 60000);
    return `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;
  }

  /**
   * Merge overlapping [start, end) intervals and return total covered ms.
   * Ensures one employee-minute counts once across concurrent piece sessions.
   */
  const mergeIntervalsMs = helpers.mergeIntervalsMs || canon.mergeIntervalsMs;

  function sessionWindowMs(row, closeMs = Date.now()) {
    const startMs = toMs(row.started_at);
    let endMs;
    if (row.status === 'finished' && row.finished_at) endMs = toMs(row.finished_at);
    else if (row.status === 'stopped' && row.stopped_at) endMs = toMs(row.stopped_at);
    else if (row.finished_at) endMs = toMs(row.finished_at);
    else if (row.stopped_at) endMs = toMs(row.stopped_at);
    else endMs = closeMs;
    if (startMs == null || endMs == null || endMs <= startMs) return null;
    return { startMs, endMs };
  }

  /**
   * One-time style backfill only.
   * Never reopen Employee-Out / End Shift closed intervals merely because the
   * employee remains on the permanent team_members roster.
   */
  async function backfillOpenMembershipsIfNeeded() {
    await pool.query(
      `INSERT INTO employee_team_memberships (employee_id, team_id, joined_at, left_at, source, reason)
       SELECT tm.employee_id, tm.team_id, COALESCE(tm.created_at, NOW()), NULL, 'migrate', 'Backfill from team_members'
       FROM team_members tm
       WHERE tm.active = 1 AND tm.employee_id IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM employee_team_memberships m
           WHERE m.employee_id = tm.employee_id AND m.team_id = tm.team_id
         )`
    );
  }

  /**
   * Transfer employee onto destinationTeamId at timestamp ts.
   * Closes prior open memberships and updates team_members soft flags.
   */
  async function transferEmployeeToTeam(employeeId, destinationTeamId, opts = {}) {
    const empId = Number(employeeId);
    const teamId = Number(destinationTeamId);
    const ts = opts.at || nowIso();
    const source = opts.source || 'kiosk_transfer';
    const reason = opts.reason || null;

    const empRes = await pool.query(
      `SELECT id, code, name, is_active FROM employees WHERE id = $1`,
      [empId]
    );
    if (!empRes.rows.length) {
      return { ok: false, status: 404, body: { ok: false, error: 'not_found', message: 'Employee not found.' } };
    }
    const emp = empRes.rows[0];
    if (Number(emp.is_active) === 0) {
      return {
        ok: false,
        status: 400,
        body: { ok: false, error: 'inactive_employee', message: 'That employee is inactive.' },
      };
    }
    const teamRes = await pool.query(`SELECT id, name, barcode, active FROM teams WHERE id = $1`, [teamId]);
    if (!teamRes.rows.length || !Number(teamRes.rows[0].active)) {
      return { ok: false, status: 404, body: { ok: false, error: 'not_found', message: 'Team not found.' } };
    }
    const destTeam = teamRes.rows[0];

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        `fab_emp:${empId}`,
      ]);
      if (!isInternalFabTeamBarcode(destTeam.barcode)) {
        await fabCompat.releaseCarryOverWorkers(client, { employeeIds: [empId] });
        const fabBusy = await fabCompat.optionalQuery(
          client,
          `SELECT w.id, t.tank_number, w.piece_number
           FROM fab_tank_workers w
           JOIN tanks t ON t.id = w.tank_id
           WHERE w.employee_id = $1 AND w.left_at IS NULL
             AND NOT (w.session_id IS NULL AND w.assigned_by = $2)
           LIMIT 1`,
          [empId, CARRY_OVER_SOURCE]
        );
        if (fabBusy.ok && fabBusy.rows[0]) {
          await client.query('ROLLBACK');
          return {
            ok: false,
            status: 409,
            body: {
              ok: false,
              error: 'employee_busy',
              message: `${emp.name} is already assigned in Simplified Fabrication on tank ${fabBusy.rows[0].tank_number} piece ${fabBusy.rows[0].piece_number}. Release that assignment first.`,
              employee_name: emp.name,
            },
          };
        }
      }
      await client.query(
        `UPDATE employee_team_memberships
         SET left_at = $1::timestamptz
         WHERE employee_id = $2 AND left_at IS NULL AND team_id <> $3`,
        [ts, empId, teamId]
      );
      // Already on destination?
      const openDest = await client.query(
        `SELECT id FROM employee_team_memberships
         WHERE employee_id = $1 AND team_id = $2 AND left_at IS NULL LIMIT 1`,
        [empId, teamId]
      );
      if (!openDest.rows.length) {
        // Close any open membership on destination that shouldn't exist, then insert.
        await client.query(
          `UPDATE employee_team_memberships SET left_at = $1::timestamptz
           WHERE employee_id = $2 AND left_at IS NULL`,
          [ts, empId]
        );
        await client.query(
          `INSERT INTO employee_team_memberships (employee_id, team_id, joined_at, left_at, source, reason)
           VALUES ($1, $2, $3::timestamptz, NULL, $4, $5)`,
          [empId, teamId, ts, source, reason]
        );
      }

      await client.query(
        `UPDATE team_members SET active = 0
         WHERE employee_id = $1 AND active = 1 AND team_id <> $2`,
        [empId, teamId]
      );
      const existing = await client.query(
        `SELECT id, active FROM team_members WHERE team_id = $1 AND employee_id = $2 LIMIT 1`,
        [teamId, empId]
      );
      if (existing.rows.length) {
        await client.query(
          `UPDATE team_members SET active = 1, name = $1, role = COALESCE(role, 'Operator')
           WHERE id = $2`,
          [emp.name, Number(existing.rows[0].id)]
        );
      } else {
        await client.query(
          `INSERT INTO team_members (team_id, name, role, active, employee_id, created_at)
           VALUES ($1, $2, 'Operator', 1, $3, $4::timestamptz)`,
          [teamId, emp.name, empId, ts]
        );
      }

      const fromRes = await client.query(
        `SELECT t.id, t.name
         FROM employee_team_memberships m
         JOIN teams t ON t.id = m.team_id
         WHERE m.employee_id = $1 AND m.left_at = $2::timestamptz
         ORDER BY m.id DESC LIMIT 1`,
        [empId, ts]
      );
      await client.query('COMMIT');
      const fromTeam = fromRes.rows[0] || null;
      const alreadyOnTeam = Boolean(openDest.rows.length);
      return {
        ok: true,
        body: {
          ok: true,
          action: 'employee_transferred',
          employee: { id: Number(emp.id), code: emp.code, name: emp.name },
          from_team: fromTeam
            ? { id: Number(fromTeam.id), name: fromTeam.name }
            : null,
          to_team: { id: Number(destTeam.id), name: destTeam.name },
          transferred_at: ts,
          already_on_team: alreadyOnTeam,
          confirmation_line: alreadyOnTeam
            ? `${emp.name} is already on ${destTeam.name}.`
            : fromTeam
              ? `${emp.name} transferred from ${fromTeam.name} to ${destTeam.name}.`
              : `${emp.name} joined ${destTeam.name}.`,
        },
      };
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch (_e) {
        /* ignore */
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Remove employee from active shift labor without stopping production.
   * Closes ALL open membership intervals for the employee (current shift).
   * Also closes open scan_logs IN interval when present.
   */
  async function employeeOutFromTeam(employeeId, teamId, opts = {}) {
    const empId = Number(employeeId);
    const teamIdNum = teamId != null ? Number(teamId) : null;
    const ts = opts.at || nowIso();
    const source = opts.source || 'kiosk_employee_out';
    const reason = opts.reason || 'Employee out';

    const empRes = await pool.query(
      `SELECT id, code, name, is_active FROM employees WHERE id = $1`,
      [empId]
    );
    if (!empRes.rows.length) {
      return { ok: false, status: 404, body: { ok: false, error: 'not_found', message: 'Employee not found.' } };
    }
    const emp = empRes.rows[0];
    if (Number(emp.is_active) === 0) {
      return {
        ok: false,
        status: 400,
        body: { ok: false, error: 'inactive_employee', message: 'That employee is inactive.' },
      };
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const openAll = await client.query(
        `SELECT id, team_id FROM employee_team_memberships
         WHERE employee_id = $1 AND left_at IS NULL
         ORDER BY joined_at DESC, id DESC`,
        [empId]
      );
      if (!openAll.rows.length) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          status: 409,
          body: {
            ok: false,
            error: 'not_on_shift',
            message: `${emp.name} is not currently on shift.`,
          },
        };
      }

      const activeTeamId = Number(openAll.rows[0].team_id);
      let teamName = null;
      if (Number.isInteger(teamIdNum) && teamIdNum > 0) {
        const teamRes = await client.query(`SELECT id, name, active FROM teams WHERE id = $1`, [teamIdNum]);
        if (!teamRes.rows.length || !Number(teamRes.rows[0].active)) {
          await client.query('ROLLBACK');
          return { ok: false, status: 404, body: { ok: false, error: 'not_found', message: 'Team not found.' } };
        }
        teamName = teamRes.rows[0].name;
      } else {
        const teamRes = await client.query(`SELECT name FROM teams WHERE id = $1`, [activeTeamId]);
        teamName = teamRes.rows[0] ? teamRes.rows[0].name : null;
      }

      const { rowCount } = await client.query(
        `UPDATE employee_team_memberships
         SET left_at = $1::timestamptz, reason = COALESCE(reason, $4), source = $3
         WHERE employee_id = $2 AND left_at IS NULL`,
        [ts, empId, source, reason]
      );
      const scanOutWritten = await closeOpenScanClockOut(client, emp, ts, reason);
      await client.query('COMMIT');

      return {
        ok: true,
        body: {
          ok: true,
          action: 'employee_out',
          employee: { id: Number(emp.id), code: emp.code, name: emp.name },
          team: { id: activeTeamId, name: teamName },
          left_at: ts,
          memberships_closed: rowCount || 0,
          scan_clock_out: scanOutWritten,
          confirmation_line: `${emp.name} marked out for today. Production continues. Default team roster unchanged.`,
        },
      };
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch (_e) {
        /* ignore */
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Open shift labor memberships for default roster when Team is scanned at shift start.
   * Does not modify permanent team_members roster rows.
   * Never auto-opens memberships on shared FAB-INTERNAL-* teams (Simplified uses fab_tank_workers).
   */
  async function startTeamShiftMemberships(teamId, opts = {}) {
    const tid = Number(teamId);
    const ts = opts.at || nowIso();
    const source = opts.source || 'team_scan';
    const reason = opts.reason || 'Shift start';
    const teamCheck = await pool.query(`SELECT barcode FROM teams WHERE id = $1 LIMIT 1`, [tid]);
    if (teamCheck.rows[0] && isInternalFabTeamBarcode(teamCheck.rows[0].barcode)) {
      return { opened: 0, roster_count: 0, internal_fab: true };
    }
    const { rows: roster } = await pool.query(
      `SELECT tm.employee_id, e.name
       FROM team_members tm
       JOIN employees e ON e.id = tm.employee_id
       WHERE tm.team_id = $1 AND tm.employee_id IS NOT NULL AND tm.active = 1 AND e.is_active = 1`,
      [tid]
    );
    let opened = 0;
    for (const m of roster) {
      const open = await pool.query(
        `SELECT id FROM employee_team_memberships
         WHERE employee_id = $1 AND team_id = $2 AND left_at IS NULL LIMIT 1`,
        [Number(m.employee_id), tid]
      );
      if (!open.rows.length) {
        await pool.query(
          `INSERT INTO employee_team_memberships (employee_id, team_id, joined_at, left_at, source, reason)
           VALUES ($1, $2, $3::timestamptz, NULL, $4, $5)`,
          [Number(m.employee_id), tid, ts, source, reason]
        );
        opened += 1;
      }
    }
    return { opened, roster_count: roster.length };
  }

  /**
   * Close all open shift memberships for a team (End Shift).
   */
  async function closeTeamShiftMemberships(teamId, opts = {}) {
    const tid = Number(teamId);
    const ts = opts.at || nowIso();
    const reason = opts.reason || 'end_shift';
    const { rowCount } = await pool.query(
      `UPDATE employee_team_memberships
       SET left_at = $1::timestamptz, reason = COALESCE(reason, $3)
       WHERE team_id = $2 AND left_at IS NULL`,
      [ts, tid, reason]
    );
    return { closed: rowCount || 0 };
  }

  /**
   * Employees currently on shift for a team (open membership, not yet Employee Out).
   * Default roster membership is not enough — they must have left_at IS NULL.
   */
  async function listOpenShiftEmployeesForTeam(teamId) {
    const tid = Number(teamId);
    if (!Number.isInteger(tid) || tid <= 0) return [];
    const { rows } = await pool.query(
      `SELECT e.id, e.code, e.name, COALESCE(NULLIF(TRIM(tm.role), ''), 'Operator') AS role, m.joined_at
       FROM employee_team_memberships m
       JOIN employees e ON e.id = m.employee_id
       LEFT JOIN team_members tm
         ON tm.team_id = m.team_id AND tm.employee_id = m.employee_id AND tm.active = 1
       WHERE m.team_id = $1 AND m.left_at IS NULL AND e.is_active = 1
       ORDER BY LOWER(e.name) ASC, e.id ASC`,
      [tid]
    );
    const seen = new Set();
    const out = [];
    for (const r of rows) {
      const id = Number(r.id);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        code: r.code || null,
        name: r.name,
        role: r.role || 'Operator',
        joined_at: r.joined_at,
      });
    }
    return out;
  }

  async function getEmployeeActiveShiftTeam(employeeId) {
    const empId = Number(employeeId);
    if (!Number.isInteger(empId) || empId <= 0) return null;
    const { rows } = await pool.query(
      `SELECT m.id AS membership_id, m.team_id, m.joined_at, t.name AS team_name
       FROM employee_team_memberships m
       JOIN teams t ON t.id = m.team_id
       WHERE m.employee_id = $1 AND m.left_at IS NULL
       ORDER BY m.joined_at DESC, m.id DESC
       LIMIT 1`,
      [empId]
    );
    if (!rows.length) return null;
    const r = rows[0];
    return {
      membership_id: Number(r.membership_id),
      team_id: Number(r.team_id),
      team_name: r.team_name,
      joined_at: r.joined_at,
    };
  }

  /**
   * Phase 1 winding labor intervals for one employee, clipped to bounds.
   * Canonical rules:
   *  - Simplified sessions use card-scoped fab_tank_workers (never shared FAB-INTERNAL memberships).
   *  - Phase-Based sessions preserve separate disjoint employee_team_memberships intervals (no min/max collapse).
   *  - Excludes session pauses and downtime intervals (respecting legacy resumed_at guard).
   *  - Preserves historical hourly_rate snapshots on emitted intervals/items.
   */
  async function collectEmployeeMembershipProductionIntervals(employeeId, bounds, closeMs = Date.now()) {
    const id = Number(employeeId);
    if (!Number.isInteger(id) || id <= 0 || !bounds) return [];
    const ws = toMs(bounds.startIso);
    const we = toMs(bounds.endIso);
    if (ws == null || we == null) return [];

    const fabOk = await fabCompat.fabWorkersTableExists(pool);
    const { rows: sessions } = await pool.query(
      `SELECT DISTINCT ms.id, ms.id AS session_id, ms.machine_id, ms.team_id, ms.tank_id,
              ms.piece_number, ms.activity_code, ms.activity_name, ms.status,
              ms.started_at, ms.stopped_at, ms.resumed_at, ms.finished_at,
              t.name AS team_name, t.barcode AS team_barcode
       FROM machine_sessions ms
       JOIN teams t ON t.id = ms.team_id
       WHERE ms.started_at <= $3::timestamptz
         AND COALESCE(ms.finished_at, ms.stopped_at, NOW()) >= $2::timestamptz
         AND (
           EXISTS (SELECT 1 FROM session_team_members stm WHERE stm.session_id = ms.id AND stm.employee_id = $1)
           OR EXISTS (SELECT 1 FROM employee_team_memberships m WHERE m.team_id = ms.team_id AND m.employee_id = $1)
           ${
             fabOk
               ? `OR EXISTS (SELECT 1 FROM fab_tank_workers w WHERE w.tank_id = ms.tank_id AND w.machine_id = ms.machine_id AND w.piece_number = COALESCE(ms.piece_number, 1) AND w.employee_id = $1)`
               : ''
           }
         )
       ORDER BY ms.started_at ASC, ms.id ASC`,
      [id, bounds.startIso, bounds.endIso]
    );
    if (!sessions.length) return [];

    const context = await canon.preloadSessionLaborContext(pool, sessions, { employeeId: id });
    const intervals = [];
    const corrKeys = [];
    const pending = [];

    for (const row of sessions) {
      const code = String(row.activity_code || '').trim().toUpperCase();
      if (typeof isProductionPhaseCode === 'function' && !isProductionPhaseCode(code)) continue;
      if (code === 'DOME_INSTALL' && sessionWorkflowKind(row) === FAB_WORKFLOW.SIMPLIFIED) continue;

      const pauses = context.pausesMap.get(Number(row.id)) || [];
      const downtimes = canon.filterDowntimesForSession(row, context.downtimesByTank.get(Number(row.tank_id)));
      const segs = canon.computeSessionActiveSegments(row, {
        pauses,
        downtimes,
        closeMs,
        clipStartMs: ws,
        clipEndMs: we,
      });
      if (!segs.activeIntervals.length) continue;

      const empRows = canon.computeWorkerSessionIntervals(row, segs, context, {
        employeeId: id,
        closeMs,
      });
      for (const entry of empRows) {
        if (!entry.clippedIntervals.length) continue;
        const sid = Number(row.id);
        corrKeys.push({
          source_kind: SOURCE_KINDS.FAB_SESSION_EMPLOYEE,
          source_id: sid,
          employee_id: id,
        });
        pending.push({
          session_id: sid,
          hourly_rate: entry.hourly_rate,
          fullMs: canon.mergeIntervalsMs(entry.fullIntervals),
          clippedMs: canon.mergeIntervalsMs(entry.clippedIntervals),
          clippedIntervals: entry.clippedIntervals,
        });
      }
    }

    let corrMap = new Map();
    try {
      corrMap = await lhc.getLatestCorrectionsMap(corrKeys);
    } catch (_err) {
      /* optional */
    }
    for (const p of pending) {
      const corr = corrMap.get(correctionKey(SOURCE_KINDS.FAB_SESSION_EMPLOYEE, p.session_id, id));
      if (corr) {
        const adjMs = lhc.effectiveClippedMs(p.fullMs, p.clippedMs, corr);
        const alloc = canon.allocateCorrectedIntervals(p.clippedIntervals, adjMs, p.hourly_rate, {
          source: 'phase1',
          session_id: p.session_id,
        });
        for (const iv of alloc.intervals) intervals.push(iv);
        if (alloc.extraFlatItem) {
          intervals.push({
            flat_ms: alloc.extraFlatItem.duration_ms,
            spanStart: alloc.extraFlatItem.spanStart,
            spanEnd: alloc.extraFlatItem.spanEnd,
            source: 'phase1',
            session_id: p.session_id,
            hourly_rate: alloc.extraFlatItem.hourly_rate,
          });
        }
      } else {
        for (const iv of p.clippedIntervals) {
          intervals.push({
            start: iv.start,
            end: iv.end,
            source: 'phase1',
            session_id: p.session_id,
            hourly_rate: iv.hourly_rate != null ? iv.hourly_rate : p.hourly_rate,
          });
        }
      }
    }
    return intervals;
  }

  async function computeEmployeeMembershipProductionMs(employeeId, bounds, closeMs = Date.now()) {
    const intervals = await collectEmployeeMembershipProductionIntervals(employeeId, bounds, closeMs);
    return mergeIntervalsMs(intervals);
  }

  async function employeeSessionLaborMs(employeeId, sessionRow, closeMs = Date.now()) {
    const id = Number(employeeId);
    if (!Number.isInteger(id) || id <= 0 || !sessionRow) return 0;
    let enrichedRow = sessionRow;
    if (sessionRow.team_barcode === undefined && sessionRow.team_id != null) {
      try {
        const tr = await pool.query(`SELECT barcode FROM teams WHERE id = $1 LIMIT 1`, [Number(sessionRow.team_id)]);
        if (tr.rows[0]) enrichedRow = { ...sessionRow, team_barcode: tr.rows[0].barcode };
      } catch (_e) {
        /* ignore */
      }
    }
    const context = await canon.preloadSessionLaborContext(pool, [enrichedRow], { employeeId: id });
    const pauses = context.pausesMap.get(Number(enrichedRow.id)) || [];
    const downtimes = canon.filterDowntimesForSession(
      enrichedRow,
      context.downtimesByTank.get(Number(enrichedRow.tank_id))
    );
    const segs = canon.computeSessionActiveSegments(enrichedRow, { pauses, downtimes, closeMs });
    if (!segs.activeIntervals.length) return 0;
    const empRows = canon.computeWorkerSessionIntervals(enrichedRow, segs, context, {
      employeeId: id,
      closeMs,
    });
    return empRows.reduce((s, r) => s + canon.mergeIntervalsMs(r.clippedIntervals), 0);
  }

  async function closeOpenScanClockOut(client, employee, ts, reason = 'Employee Out') {
    const last = await client.query(
      `SELECT status FROM scan_logs WHERE employee_id = $1 ORDER BY scanned_at DESC, id DESC LIMIT 1`,
      [Number(employee.id)]
    );
    if (!last.rows.length || String(last.rows[0].status || '').toUpperCase() !== 'IN') return false;
    await client.query(
      `INSERT INTO scan_logs (employee_code, employee_name, employee_id, status, scanned_at, note, note_category, note_value, tank_number)
       VALUES ($1, $2, $3, 'OUT', $4::timestamptz, $5, 'REASON', $5, NULL)`,
      [employee.code, employee.name, Number(employee.id), ts, reason]
    );
    return true;
  }

  async function findOpenPieceSession(tankId, pieceNumber, excludeMachineId) {
    const params = [Number(tankId), Number(pieceNumber)];
    let exclude = '';
    if (excludeMachineId != null) {
      params.push(Number(excludeMachineId));
      exclude = ` AND ms.machine_id <> $${params.length}`;
    }
    const { rows } = await pool.query(
      `SELECT ms.id, ms.machine_id, ms.team_id, ms.status, ms.stop_reason, ms.piece_number, ms.piece_id,
              t.name AS team_name, m.name AS machine_name, tk.tank_number
       FROM machine_sessions ms
       JOIN teams t ON t.id = ms.team_id
       JOIN machines m ON m.id = ms.machine_id
       JOIN tanks tk ON tk.id = ms.tank_id
       WHERE ms.tank_id = $1
         AND COALESCE(ms.piece_number, 1) = $2
         AND ms.status IN ('running', 'stopped')
         ${exclude}
       ORDER BY ms.started_at DESC, ms.id DESC
       LIMIT 1`,
      params
    );
    return rows[0] || null;
  }

  function sessionEndIso(row) {
    if (row.finished_at) return row.finished_at;
    if (row.status === 'stopped' && row.stopped_at) return row.stopped_at;
    if (row.status === 'running') return nowIso();
    return row.stopped_at || row.finished_at || nowIso();
  }

  /**
   * Membership-aware labor for a tank.
   * Piece/running time stays piece-scoped (sum of session durations).
   * Employee labor uses interval-union so concurrent pieces on the same
   * team/winder do not double-count the same real-world minute.
   * Break/Lunch/End Shift/Downtime sessions are stopped — wall clock ends at stop.
   */
  async function computeMembershipAwareTankLabor(tankId) {
    const tid = Number(tankId);
    const { rows: sessions } = await pool.query(
      `SELECT ms.*, t.name AS team_name, t.barcode AS team_barcode, m.name AS machine_name, tk.tank_number
       FROM machine_sessions ms
       JOIN teams t ON t.id = ms.team_id
       JOIN machines m ON m.id = ms.machine_id
       JOIN tanks tk ON tk.id = ms.tank_id
       WHERE ms.tank_id = $1
       ORDER BY ms.started_at ASC, ms.id ASC`,
      [tid]
    );

    const closeMs = Date.now();
    const context = await canon.preloadSessionLaborContext(pool, sessions);

    let totalRunningMs = 0;
    const byEmployee = new Map();
    const byPiece = new Map();
    const KINDS = [FAB_WORKFLOW.PHASE, FAB_WORKFLOW.SIMPLIFIED];
    const kindStats = {};
    const kindEmployees = {};
    for (const k of KINDS) {
      kindStats[k] = {
        session_count: 0,
        running_ms: 0,
        raw_ms: 0,
        downtime_ms: 0,
        overlap_ms: 0,
        labor_ms: 0,
        pieces: new Map(),
      };
      kindEmployees[k] = new Map();
    }

    const pieceWindows = new Map();

    for (const row of sessions) {
      const code = String(row.activity_code || '').trim().toUpperCase();
      if (typeof isProductionPhaseCode === 'function' && !isProductionPhaseCode(code)) continue;

      const pauses = context.pausesMap.get(Number(row.id)) || [];
      const downtimes = canon.filterDowntimesForSession(row, context.downtimesByTank.get(Number(row.tank_id)));
      const segs = canon.computeSessionActiveSegments(row, { pauses, downtimes, closeMs });
      if (segs.endMs <= segs.startMs) continue;

      const rawSessionMs = segs.rawNonDowntimeMs;
      const downtimeRemovedMs = segs.downtimeRemovedMs;
      let productiveMs = segs.productiveMs;

      const pieceKey = Number(row.piece_number) || 1;
      const kind = sessionWorkflowKind(row);
      // Simplified FAB keeps FAB_PRODUCTION open during Dome Install. The DOME_INSTALL row is a
      // parallel recorder — exclude it from running/labor totals to avoid double-counting.
      if (code === 'DOME_INSTALL' && kind === FAB_WORKFLOW.SIMPLIFIED) {
        continue;
      }
      const otherKind = kind === FAB_WORKFLOW.PHASE ? FAB_WORKFLOW.SIMPLIFIED : FAB_WORKFLOW.PHASE;
      let overlapRemovedMs = 0;

      {
        if (!pieceWindows.has(pieceKey)) {
          pieceWindows.set(pieceKey, { [FAB_WORKFLOW.PHASE]: [], [FAB_WORKFLOW.SIMPLIFIED]: [] });
        }
        const pw = pieceWindows.get(pieceKey);
        const otherIntervals = pw[otherKind] || [];
        if (otherIntervals.length && segs.activeIntervals.length) {
          const deduped = canon.subtractIntervals(segs.activeIntervals, otherIntervals);
          const dedupedMs = canon.mergeIntervalsMs(deduped);
          overlapRemovedMs = Math.max(0, productiveMs - dedupedMs);
          productiveMs = dedupedMs;
        }
        pw[kind].push(...segs.activeIntervals);
      }

      totalRunningMs += productiveMs;
      if (!byPiece.has(pieceKey)) {
        byPiece.set(pieceKey, { piece_number: pieceKey, running_ms: 0, labor_ms: 0 });
      }
      byPiece.get(pieceKey).running_ms += productiveMs;

      const ks = kindStats[kind];
      ks.session_count += 1;
      ks.running_ms += productiveMs;
      ks.raw_ms += rawSessionMs;
      ks.downtime_ms += downtimeRemovedMs;
      ks.overlap_ms += overlapRemovedMs;
      if (!ks.pieces.has(pieceKey)) {
        ks.pieces.set(pieceKey, {
          piece_number: pieceKey,
          running_ms: 0,
          labor_ms: 0,
          session_count: 0,
          activities: new Map(),
        });
      }
      const kp = ks.pieces.get(pieceKey);
      kp.running_ms += productiveMs;
      kp.session_count += 1;
      {
        const ac = String(row.activity_code || '').trim().toUpperCase() || 'UNKNOWN';
        const prev = kp.activities.get(ac) || {
          activity_code: ac,
          activity_name: row.activity_name || ac,
          running_ms: 0,
          session_count: 0,
        };
        prev.running_ms += productiveMs;
        prev.session_count += 1;
        kp.activities.set(ac, prev);
      }

      const workerEntries = canon.computeWorkerSessionIntervals(row, segs, context, { closeMs });
      for (const emp of workerEntries) {
        if (!emp.clippedIntervals.length) continue;
        const empActiveMs = canon.mergeIntervalsMs(emp.clippedIntervals);
        byPiece.get(pieceKey).labor_ms += empActiveMs;
        ks.pieces.get(pieceKey).labor_ms += empActiveMs;

        const key = Number(emp.employee_id);
        {
          const km = kindEmployees[kind];
          if (!km.has(key)) {
            km.set(key, {
              employee_id: key,
              employee_code: emp.employee_code,
              employee_name: emp.employee_name,
              intervals: [],
              correctedItems: [],
              pieces: new Map(),
            });
          }
          const ke = km.get(key);
          for (const iv of emp.clippedIntervals) {
            ke.intervals.push({
              start: iv.start,
              end: iv.end,
              session_id: Number(row.id),
              hourly_rate: iv.hourly_rate != null ? iv.hourly_rate : emp.hourly_rate,
            });
            if (!ke.pieces.has(pieceKey)) ke.pieces.set(pieceKey, []);
            ke.pieces.get(pieceKey).push({ start: iv.start, end: iv.end, session_id: Number(row.id) });
          }
        }
        if (!byEmployee.has(key)) {
          byEmployee.set(key, {
            employee_id: key,
            employee_code: emp.employee_code,
            employee_name: emp.employee_name,
            team_id: Number(emp.team_id || row.team_id),
            team_name: emp.team_name || row.team_name,
            intervals: [],
            correctedFlatMs: 0,
            correctedItems: [],
            teamIntervals: new Map(),
            correctionKeys: [],
          });
        }
        const entry = byEmployee.get(key);
        const tk = String(emp.team_name || row.team_name || '');
        if (!entry.teamIntervals.has(tk)) entry.teamIntervals.set(tk, []);
        for (const iv of emp.clippedIntervals) {
          entry.intervals.push({
            start: iv.start,
            end: iv.end,
            session_id: Number(row.id),
            hourly_rate: iv.hourly_rate != null ? iv.hourly_rate : emp.hourly_rate,
          });
          entry.teamIntervals.get(tk).push({ start: iv.start, end: iv.end, session_id: Number(row.id) });
        }
        entry.correctionKeys.push({
          source_kind: SOURCE_KINDS.FAB_SESSION_EMPLOYEE,
          source_id: Number(row.id),
          employee_id: key,
        });
      }
    }

    // Apply manager labor-hour corrections (duration overrides; timestamps unchanged).
    try {
      const allKeys = [];
      for (const e of byEmployee.values()) {
        for (const k of e.correctionKeys || []) allKeys.push(k);
      }
      const corrMap = await lhc.getLatestCorrectionsMap(allKeys);
      for (const e of byEmployee.values()) {
        const bySession = new Map();
        for (const iv of e.intervals) {
          const sid = Number(iv.session_id) || 0;
          if (!bySession.has(sid)) bySession.set(sid, []);
          bySession.get(sid).push(iv);
        }
        const kept = [];
        let flat = 0;
        const corrItems = [];
        for (const [sid, sIvs] of bySession.entries()) {
          const corr = corrMap.get(
            correctionKey(SOURCE_KINDS.FAB_SESSION_EMPLOYEE, sid, e.employee_id)
          );
          if (corr) {
            const dms = Math.max(0, Number(corr.corrected_duration_ms) || 0);
            const fallbackRate = sIvs[0] ? sIvs[0].hourly_rate : 0;
            const alloc = canon.allocateCorrectedIntervals(sIvs, dms, fallbackRate, {
              session_id: sid,
            });
            for (const aiv of alloc.intervals) kept.push(aiv);
            if (alloc.extraFlatItem) {
              flat += alloc.extraFlatItem.duration_ms;
              corrItems.push(alloc.extraFlatItem);
            }
          } else {
            for (const iv of sIvs) kept.push(iv);
          }
        }
        e.intervals = kept;
        e.correctedFlatMs = flat;
        e.correctedItems = corrItems;
        for (const [tk, ivs] of e.teamIntervals.entries()) {
          const tkBySess = new Map();
          for (const iv of ivs) {
            const sid = Number(iv.session_id) || 0;
            if (!tkBySess.has(sid)) tkBySess.set(sid, []);
            tkBySess.get(sid).push(iv);
          }
          const tkKept = [];
          for (const [sid, sIvs] of tkBySess.entries()) {
            const corr = corrMap.get(
              correctionKey(SOURCE_KINDS.FAB_SESSION_EMPLOYEE, sid, e.employee_id)
            );
            if (corr) {
              const dms = Math.max(0, Number(corr.corrected_duration_ms) || 0);
              const alloc = canon.allocateCorrectedIntervals(sIvs, dms, 0, { session_id: sid });
              for (const aiv of alloc.intervals) tkKept.push(aiv);
            } else {
              for (const iv of sIvs) tkKept.push(iv);
            }
          }
          e.teamIntervals.set(tk, tkKept);
        }
      }
      for (const k of KINDS) {
        for (const ke of kindEmployees[k].values()) {
          const bySession = new Map();
          for (const iv of ke.intervals) {
            const sid = Number(iv.session_id) || 0;
            if (!bySession.has(sid)) bySession.set(sid, []);
            bySession.get(sid).push(iv);
          }
          const kept = [];
          let flat = 0;
          const corrItems = [];
          for (const [sid, sIvs] of bySession.entries()) {
            const corr = corrMap.get(
              correctionKey(SOURCE_KINDS.FAB_SESSION_EMPLOYEE, sid, ke.employee_id)
            );
            if (corr) {
              const dms = Math.max(0, Number(corr.corrected_duration_ms) || 0);
              const fallbackRate = sIvs[0] ? sIvs[0].hourly_rate : 0;
              const alloc = canon.allocateCorrectedIntervals(sIvs, dms, fallbackRate, {
                session_id: sid,
              });
              for (const aiv of alloc.intervals) kept.push(aiv);
              if (alloc.extraFlatItem) {
                flat += alloc.extraFlatItem.duration_ms;
                corrItems.push(alloc.extraFlatItem);
              }
            } else {
              for (const iv of sIvs) kept.push(iv);
            }
          }
          ke.intervals = kept;
          ke.correctedFlatMs = flat;
          ke.correctedItems = corrItems;
          for (const [pn, ivs] of ke.pieces.entries()) {
            const pBySess = new Map();
            for (const iv of ivs) {
              const sid = Number(iv.session_id) || 0;
              if (!pBySess.has(sid)) pBySess.set(sid, []);
              pBySess.get(sid).push(iv);
            }
            const pKept = [];
            for (const [sid, sIvs] of pBySess.entries()) {
              const corr = corrMap.get(
                correctionKey(SOURCE_KINDS.FAB_SESSION_EMPLOYEE, sid, ke.employee_id)
              );
              if (corr) {
                const dms = Math.max(0, Number(corr.corrected_duration_ms) || 0);
                const alloc = canon.allocateCorrectedIntervals(sIvs, dms, 0, { session_id: sid });
                for (const aiv of alloc.intervals) pKept.push(aiv);
              } else {
                for (const iv of sIvs) pKept.push(iv);
              }
            }
            ke.pieces.set(pn, pKept);
          }
        }
      }
    } catch (_err) {
      /* corrections table may not exist yet */
    }

    const member_breakdown = [...byEmployee.values()]
      .map((e) => {
        const summary = canon.summarizeRateAndCost(
          e.intervals,
          e.correctedItems,
          context.liveRateByEmployee.get(Number(e.employee_id)) || 0
        );
        const totalMs = summary.totalMs;
        return {
          hourly_rate: summary.hourly_rate,
          estimated_cost: summary.estimated_cost,
          employee_id: e.employee_id,
          employee_code: e.employee_code,
          employee_name: e.employee_name,
          team_name: [...e.teamIntervals.entries()]
            .map(([name, ivs]) => `${name} (${formatXhYmFromMs(mergeIntervalsMs(ivs))})`)
            .join(', '),
          total_hours: roundHours2(totalMs / 3600000),
          total_hours_display: formatXhYmFromMs(totalMs),
          total_ms: totalMs,
        };
      })
      .sort((a, b) => b.total_hours - a.total_hours);

    const totalLaborMs = member_breakdown.reduce((s, m) => s + (Number(m.total_ms) || 0), 0);

    const kindEmployeeRows = (kind) =>
      [...kindEmployees[kind].values()]
        .map((ke) => {
          const summary = canon.summarizeRateAndCost(
            ke.intervals,
            ke.correctedItems,
            context.liveRateByEmployee.get(Number(ke.employee_id)) || 0
          );
          const totalMs = summary.totalMs;
          return {
            employee_id: ke.employee_id,
            employee_code: ke.employee_code,
            employee_name: ke.employee_name,
            total_ms: totalMs,
            total_display: formatXhYmFromMs(totalMs),
            hourly_rate: summary.hourly_rate,
            estimated_cost: summary.estimated_cost,
            pieces: [...ke.pieces.entries()].map(([pn, ivs]) => ({
              piece_number: pn,
              total_ms: mergeIntervalsMs(ivs),
            })),
          };
        })
        .filter((r) => r.total_ms > 0)
        .sort((a, b) => b.total_ms - a.total_ms);

    const kindBlock = (kind) => {
      const ks = kindStats[kind];
      const employees = kindEmployeeRows(kind);
      const laborMs = employees.reduce((s, e) => s + e.total_ms, 0);
      const pieces = [...ks.pieces.values()]
        .sort((a, b) => a.piece_number - b.piece_number)
        .map((p) => ({
          piece_number: p.piece_number,
          session_count: p.session_count,
          running_ms: p.running_ms,
          running_display: formatXhYmFromMs(p.running_ms),
          labor_ms: p.labor_ms,
          labor_display: formatXhYmFromMs(p.labor_ms),
          activities: [...p.activities.values()].map((a) => ({
            ...a,
            running_display: formatXhYmFromMs(a.running_ms),
          })),
          employees: employees
            .map((e) => {
              const pc = e.pieces.find((x) => x.piece_number === p.piece_number);
              return pc && pc.total_ms > 0
                ? {
                    employee_id: e.employee_id,
                    employee_name: e.employee_name,
                    total_ms: pc.total_ms,
                    total_display: formatXhYmFromMs(pc.total_ms),
                  }
                : null;
            })
            .filter(Boolean),
        }));
      return {
        session_count: ks.session_count,
        running_ms: ks.running_ms,
        running_display: formatXhYmFromMs(ks.running_ms),
        raw_session_ms: ks.raw_ms,
        raw_session_display: formatXhYmFromMs(ks.raw_ms),
        downtime_excluded_ms: ks.downtime_ms,
        overlap_removed_ms: ks.overlap_ms,
        labor_ms: laborMs,
        labor_display: formatXhYmFromMs(laborMs),
        estimated_cost: Math.round(employees.reduce((s, e) => s + (Number(e.estimated_cost) || 0), 0) * 100) / 100,
        pieces,
        employees: employees.map(({ pieces: _p, ...rest }) => rest),
      };
    };

    const phaseBlock = kindBlock(FAB_WORKFLOW.PHASE);
    const simplifiedBlock = kindBlock(FAB_WORKFLOW.SIMPLIFIED);
    const hasPhase = phaseBlock.session_count > 0;
    const hasSimplified = simplifiedBlock.session_count > 0;
    const fab_workflow_breakdown = {
      mode: hasPhase && hasSimplified ? 'mixed' : hasSimplified ? 'simplified' : hasPhase ? 'phase' : 'none',
      phase: phaseBlock,
      simplified: simplifiedBlock,
      reconciliation: {
        raw_session_ms: phaseBlock.raw_session_ms + simplifiedBlock.raw_session_ms,
        downtime_excluded_ms: phaseBlock.downtime_excluded_ms + simplifiedBlock.downtime_excluded_ms,
        overlap_removed_ms: phaseBlock.overlap_removed_ms + simplifiedBlock.overlap_removed_ms,
        production_running_ms: totalRunningMs,
      },
      combined: {
        estimated_cost:
          Math.round(member_breakdown.reduce((s, m) => s + (Number(m.estimated_cost) || 0), 0) * 100) / 100,
        running_ms: totalRunningMs,
        running_display: formatXhYmFromMs(totalRunningMs),
        labor_ms: totalLaborMs,
        labor_display: formatXhYmFromMs(totalLaborMs),
      },
    };
    for (const m of member_breakdown) {
      const wfs = [];
      if (kindEmployees[FAB_WORKFLOW.PHASE].has(Number(m.employee_id))) wfs.push(FAB_WORKFLOW.PHASE);
      if (kindEmployees[FAB_WORKFLOW.SIMPLIFIED].has(Number(m.employee_id))) wfs.push(FAB_WORKFLOW.SIMPLIFIED);
      m.workflows = wfs;
    }

    return {
      fab_workflow_breakdown,
      total_running_ms: totalRunningMs,
      total_running_hours: roundHours2(totalRunningMs / 3600000),
      total_running_display: formatXhYmFromMs(totalRunningMs),
      total_labor_ms: totalLaborMs,
      total_labor_hours: roundHours2(totalLaborMs / 3600000),
      total_labor_display: formatXhYmFromMs(totalLaborMs),
      member_breakdown,
      hours_per_piece: [...byPiece.values()].map((p) => ({
        piece_number: p.piece_number,
        running_ms: p.running_ms,
        running_hours: roundHours2(p.running_ms / 3600000),
        running_display: formatXhYmFromMs(p.running_ms),
        labor_ms: p.labor_ms,
        labor_hours: roundHours2(p.labor_ms / 3600000),
        labor_display: formatXhYmFromMs(p.labor_ms),
      })),
    };
  }

  async function editMachineSessionTimes(sessionId, patch, editor) {
    const id = Number(sessionId);
    const { rows } = await pool.query(`SELECT * FROM machine_sessions WHERE id = $1`, [id]);
    if (!rows.length) {
      return { ok: false, status: 404, body: { ok: false, error: 'not_found', message: 'Session not found.' } };
    }
    const row = rows[0];
    const reason = patch.edit_reason != null ? String(patch.edit_reason).trim() : '';
    if (!reason) {
      return {
        ok: false,
        status: 400,
        body: { ok: false, error: 'validation', message: 'Edit reason is required.' },
      };
    }

    const originalStart = row.started_at;
    const originalEnd = row.finished_at || row.stopped_at || null;
    const pausesMap = await canon.loadSessionPausesMap(pool, [id]);
    const pauses = pausesMap.get(id) || [];
    const pausedRow = {
      ...row,
      _pauses: pauses,
      _pausesAttached: true,
      paused_ms: canon.computeSessionPausedMs(row, pauses, Date.now()),
    };
    const originalDurationMs =
      typeof sessionElapsedMs === 'function'
        ? sessionElapsedMs(pausedRow)
        : Math.max(
            0,
            (toMs(originalEnd || nowIso()) || 0) -
              (toMs(originalStart) || 0) -
              Math.max(0, Number(pausedRow.paused_ms) || 0)
          );

    let newStart = patch.started_at != null ? new Date(patch.started_at) : new Date(originalStart);
    let newEnd =
      patch.ended_at != null
        ? new Date(patch.ended_at)
        : originalEnd
          ? new Date(originalEnd)
          : null;

    if (patch.duration_ms != null && Number.isFinite(Number(patch.duration_ms))) {
      // Duration is authoritative relative to start when provided without end.
      if (patch.ended_at == null) {
        newEnd = new Date(newStart.getTime() + Math.max(0, Number(patch.duration_ms)));
      }
    }
    if (Number.isNaN(newStart.getTime())) {
      return { ok: false, status: 400, body: { ok: false, error: 'validation', message: 'Invalid start time.' } };
    }
    if (newEnd && Number.isNaN(newEnd.getTime())) {
      return { ok: false, status: 400, body: { ok: false, error: 'validation', message: 'Invalid end time.' } };
    }
    if (newEnd && newEnd.getTime() < newStart.getTime()) {
      return {
        ok: false,
        status: 400,
        body: { ok: false, error: 'validation', message: 'End time must be after start time.' },
      };
    }

    const editedDurationMs = newEnd
      ? Math.max(0, newEnd.getTime() - newStart.getTime())
      : originalDurationMs;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO machine_session_edits
           (session_id, tank_id, piece_id, piece_number, phase_code, phase_name,
            original_started_at, original_ended_at, original_duration_ms,
            edited_started_at, edited_ended_at, edited_duration_ms,
            edited_by_user_id, edited_by_name, edited_at, edit_reason)
         VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz,$8::timestamptz,$9,$10::timestamptz,$11::timestamptz,$12,$13,$14,NOW(),$15)`,
        [
          id,
          row.tank_id != null ? Number(row.tank_id) : null,
          row.piece_id != null ? Number(row.piece_id) : null,
          row.piece_number != null ? Number(row.piece_number) : null,
          row.activity_code || null,
          row.activity_name || null,
          originalStart,
          originalEnd,
          originalDurationMs,
          newStart.toISOString(),
          newEnd ? newEnd.toISOString() : null,
          editedDurationMs,
          editor && editor.user_id != null ? Number(editor.user_id) : null,
          editor && editor.name ? String(editor.name) : null,
          reason.slice(0, 500),
        ]
      );

      // Apply to session. Prefer finished_at for finished sessions; stopped_at for stopped.
      if (row.status === 'finished') {
        await client.query(
          `UPDATE machine_sessions
           SET started_at = $1::timestamptz, finished_at = $2::timestamptz, updated_at = NOW()
           WHERE id = $3`,
          [newStart.toISOString(), newEnd ? newEnd.toISOString() : row.finished_at, id]
        );
      } else if (row.status === 'stopped') {
        await client.query(
          `UPDATE machine_sessions
           SET started_at = $1::timestamptz, stopped_at = $2::timestamptz, updated_at = NOW()
           WHERE id = $3`,
          [newStart.toISOString(), newEnd ? newEnd.toISOString() : row.stopped_at, id]
        );
      } else {
        // Running: allow start edit; if end provided, finish/stop consistently as finished wall-clock end.
        if (newEnd) {
          await client.query(
            `UPDATE machine_sessions
             SET started_at = $1::timestamptz, status = 'finished', finished_at = $2::timestamptz, updated_at = NOW()
             WHERE id = $3`,
            [newStart.toISOString(), newEnd.toISOString(), id]
          );
        } else {
          await client.query(
            `UPDATE machine_sessions SET started_at = $1::timestamptz, updated_at = NOW() WHERE id = $2`,
            [newStart.toISOString(), id]
          );
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch (_e) {
        /* ignore */
      }
      throw err;
    } finally {
      client.release();
    }

    const edits = await listSessionEdits(id);
    return {
      ok: true,
      body: {
        ok: true,
        session_id: id,
        tank_id: row.tank_id != null ? Number(row.tank_id) : null,
        piece_id: row.piece_id != null ? Number(row.piece_id) : null,
        piece_number: row.piece_number != null ? Number(row.piece_number) : null,
        phase_code: row.activity_code || null,
        edited: true,
        edits,
        message: 'Phase session times updated.',
      },
    };
  }

  async function listSessionEdits(sessionId) {
    const { rows } = await pool.query(
      `SELECT * FROM machine_session_edits WHERE session_id = $1 ORDER BY edited_at DESC, id DESC`,
      [Number(sessionId)]
    );
    return rows.map((r) => ({
      id: Number(r.id),
      session_id: Number(r.session_id),
      tank_id: r.tank_id != null ? Number(r.tank_id) : null,
      piece_id: r.piece_id != null ? Number(r.piece_id) : null,
      piece_number: r.piece_number != null ? Number(r.piece_number) : null,
      phase_code: r.phase_code || null,
      phase_name: r.phase_name || null,
      original_started_at: r.original_started_at,
      original_ended_at: r.original_ended_at,
      original_duration_ms: r.original_duration_ms != null ? Number(r.original_duration_ms) : null,
      edited_started_at: r.edited_started_at,
      edited_ended_at: r.edited_ended_at,
      edited_duration_ms: r.edited_duration_ms != null ? Number(r.edited_duration_ms) : null,
      edited_by_user_id: r.edited_by_user_id != null ? Number(r.edited_by_user_id) : null,
      edited_by_name: r.edited_by_name || null,
      edited_at: r.edited_at,
      edit_reason: r.edit_reason,
    }));
  }

  return {
    backfillOpenMembershipsIfNeeded,
    transferEmployeeToTeam,
    employeeOutFromTeam,
    listOpenShiftEmployeesForTeam,
    getEmployeeActiveShiftTeam,
    startTeamShiftMemberships,
    closeTeamShiftMemberships,
    findOpenPieceSession,
    computeMembershipAwareTankLabor,
    collectEmployeeMembershipProductionIntervals,
    computeEmployeeMembershipProductionMs,
    employeeSessionLaborMs,
    mergeIntervalsMs,
    editMachineSessionTimes,
    listSessionEdits,
  };
}

module.exports = { createTeamMembershipAndLabor };
