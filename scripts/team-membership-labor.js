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
  function mergeIntervalsMs(intervals) {
    const list = intervals || [];
    let flat = 0;
    for (const iv of list) {
      if (iv && Number.isFinite(iv.flat_ms) && iv.flat_ms > 0) flat += Number(iv.flat_ms);
    }
    const sorted = list
      .filter(
        (iv) =>
          iv &&
          !Number.isFinite(iv.flat_ms) &&
          Number.isFinite(iv.start) &&
          Number.isFinite(iv.end) &&
          iv.end > iv.start
      )
      .map((iv) => ({ start: iv.start, end: iv.end }))
      .sort((a, b) => a.start - b.start || a.end - b.end);
    if (!sorted.length) return flat;
    let total = 0;
    let curStart = sorted[0].start;
    let curEnd = sorted[0].end;
    for (let i = 1; i < sorted.length; i += 1) {
      const iv = sorted[i];
      if (iv.start <= curEnd) {
        curEnd = Math.max(curEnd, iv.end);
      } else {
        total += curEnd - curStart;
        curStart = iv.start;
        curEnd = iv.end;
      }
    }
    total += curEnd - curStart;
    return total + flat;
  }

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
   */
  async function startTeamShiftMemberships(teamId, opts = {}) {
    const tid = Number(teamId);
    const ts = opts.at || nowIso();
    const source = opts.source || 'team_scan';
    const reason = opts.reason || 'Shift start';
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
   * Intervals are membership ∩ session windows (production phases only).
   */
  async function collectEmployeeMembershipProductionIntervals(employeeId, bounds, closeMs = Date.now()) {
    const id = Number(employeeId);
    if (!Number.isInteger(id) || id <= 0 || !bounds) return [];
    const ws = new Date(bounds.startIso).getTime();
    const we = new Date(bounds.endIso).getTime();
    if (Number.isNaN(ws) || Number.isNaN(we)) return [];

    const { rows: memberships } = await pool.query(
      `SELECT team_id, joined_at, left_at FROM employee_team_memberships WHERE employee_id = $1`,
      [id]
    );
    const { rows: sessions } = await pool.query(
      `SELECT ms.id AS session_id, ms.team_id, ms.started_at, ms.finished_at, ms.stopped_at, ms.status, ms.activity_code
       FROM session_team_members stm
       INNER JOIN machine_sessions ms ON ms.id = stm.session_id
       WHERE stm.employee_id = $1`,
      [id]
    );

    // Collect calendar intervals first, then union so concurrent piece sessions
    // on the same team/winder do not multiply the same real-world minute.
    // Corrected sessions contribute flat_ms (effective clipped duration) instead of wall intervals.
    const intervals = [];
    const corrKeys = [];
    const pending = [];
    for (const row of sessions) {
      const code = String(row.activity_code || '').trim().toUpperCase();
      if (typeof isProductionPhaseCode === 'function' && !isProductionPhaseCode(code)) continue;

      const win = sessionWindowMs(row, closeMs);
      if (!win) continue;

      const boundStart = Math.max(win.startMs, ws);
      const boundEnd = Math.min(win.endMs, we, closeMs);
      if (boundEnd <= boundStart) continue;

      const teamId = Number(row.team_id);
      let laborStart = null;
      let laborEnd = null;
      for (const mem of memberships) {
        if (Number(mem.team_id) !== teamId) continue;
        const joinMs = toMs(mem.joined_at);
        const leaveMs = mem.left_at ? toMs(mem.left_at) : closeMs;
        if (joinMs == null || leaveMs == null) continue;
        const start = Math.max(boundStart, joinMs);
        const end = Math.min(boundEnd, leaveMs);
        if (end > start) {
          if (laborStart == null || start < laborStart) laborStart = start;
          if (laborEnd == null || end > laborEnd) laborEnd = end;
        }
      }
      if (laborStart == null || laborEnd == null || laborEnd <= laborStart) continue;
      const sid = Number(row.session_id);
      corrKeys.push({
        source_kind: SOURCE_KINDS.FAB_SESSION_EMPLOYEE,
        source_id: sid,
        employee_id: id,
      });
      pending.push({
        session_id: sid,
        start: laborStart,
        end: laborEnd,
        fullStart: win.startMs,
        fullEnd: win.endMs,
      });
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
        const fullMs = Math.max(0, p.fullEnd - p.fullStart);
        const clippedMs = Math.max(0, p.end - p.start);
        intervals.push({
          flat_ms: lhc.effectiveClippedMs(fullMs, clippedMs, corr),
          source: 'phase1',
          session_id: p.session_id,
        });
      } else {
        intervals.push({ start: p.start, end: p.end, source: 'phase1', session_id: p.session_id });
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
    const win = sessionWindowMs(sessionRow, closeMs);
    if (!win) return 0;

    if (sessionWorkflowKind(sessionRow) === FAB_WORKFLOW.SIMPLIFIED && (await fabCompat.fabWorkersTableExists(pool))) {
      const pieceNum = Number(sessionRow.piece_number) || 1;
      const fw = await fabCompat.optionalQuery(
        pool,
        `SELECT assigned_at, left_at FROM fab_tank_workers
         WHERE employee_id = $1 AND tank_id = $2 AND machine_id = $3 AND piece_number = $4`,
        [id, Number(sessionRow.tank_id), Number(sessionRow.machine_id), pieceNum]
      );
      if (fw.ok && fw.rows.length) {
        const intervals = [];
        for (const w of fw.rows) {
          const joinMs = toMs(w.assigned_at);
          const leaveMs = w.left_at ? toMs(w.left_at) : closeMs;
          if (joinMs == null || leaveMs == null) continue;
          const start = Math.max(win.startMs, joinMs);
          const end = Math.min(win.endMs, leaveMs);
          if (end > start) intervals.push({ start, end });
        }
        return mergeIntervalsMs(intervals);
      }
    }

    const { rows: memberships } = await pool.query(
      `SELECT joined_at, left_at FROM employee_team_memberships
       WHERE employee_id = $1 AND team_id = $2`,
      [id, Number(sessionRow.team_id)]
    );
    const intervals = [];
    for (const mem of memberships) {
      const joinMs = toMs(mem.joined_at);
      const leaveMs = mem.left_at ? toMs(mem.left_at) : closeMs;
      if (joinMs == null || leaveMs == null) continue;
      const start = Math.max(win.startMs, joinMs);
      const end = Math.min(win.endMs, leaveMs);
      if (end > start) intervals.push({ start, end });
    }
    return mergeIntervalsMs(intervals);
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

    // Optional table + recorded hourly_rate column checked once per call.
    const fabTableOk = await fabCompat.fabWorkersTableExists(pool);
    let fabRateColOk = false;
    if (fabTableOk) {
      const colRes = await fabCompat.optionalQuery(
        pool,
        `SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'fab_tank_workers' AND column_name = 'hourly_rate'
         LIMIT 1`,
        []
      );
      fabRateColOk = Boolean(colRes.ok && colRes.rows[0]);
    }

    // Preload recorded session-time hourly rates from session_team_members (historical rates).
    const stmRateMap = new Map();
    const sessionIdsAll = [
      ...new Set(sessions.map((s) => Number(s.id)).filter((n) => Number.isInteger(n) && n > 0)),
    ];
    if (sessionIdsAll.length) {
      const stmRes = await fabCompat.optionalQuery(
        pool,
        `SELECT session_id, employee_id, hourly_rate
         FROM session_team_members
         WHERE session_id = ANY($1::bigint[]) AND employee_id IS NOT NULL AND hourly_rate IS NOT NULL`,
        [sessionIdsAll]
      );
      if (stmRes.ok) {
        for (const sr of stmRes.rows) {
          stmRateMap.set(`${Number(sr.session_id)}:${Number(sr.employee_id)}`, Number(sr.hourly_rate));
        }
      }
    }

    let totalRunningMs = 0;
    const byEmployee = new Map();
    const byPiece = new Map();
    const closeMs = Date.now();
    // Per Fabrication workflow (phase vs simplified) accounting, for the Tank Report breakdown.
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
    // Productive windows already claimed per piece, to avoid double counting if the two
    // workflows ever overlap on the same piece (guards prevent it going forward; history may not).
    const pieceWindows = new Map();

    for (const row of sessions) {
      const code = String(row.activity_code || '').trim().toUpperCase();
      if (typeof isProductionPhaseCode === 'function' && !isProductionPhaseCode(code)) continue;

      const startMs = toMs(row.started_at);
      const endMs = toMs(sessionEndIso(row));
      if (startMs == null || endMs == null || endMs <= startMs) continue;

      let productiveMs =
        typeof sessionElapsedMs === 'function' ? sessionElapsedMs(row) : Math.max(0, endMs - startMs);
      const rawSessionMs = productiveMs; // raw session duration (before downtime / overlap removal)

      // Subtract overlapping downtime intervals for this tank/piece during the session window.
      try {
        const { rows: dts } = await pool.query(
          `SELECT started_at, ended_at, duration_ms
           FROM downtime_intervals
           WHERE tank_id = $1
             AND started_at < $3::timestamptz
             AND COALESCE(ended_at, NOW()) > $2::timestamptz
             AND (piece_number IS NULL OR piece_number = $4)`,
          [tid, row.started_at, sessionEndIso(row), Number(row.piece_number) || 1]
        );
        for (const d of dts) {
          const ds = toMs(d.started_at);
          const de = toMs(d.ended_at || nowIso());
          if (ds == null || de == null) continue;
          productiveMs -= overlapMs(startMs, endMs, ds, de);
        }
      } catch (_err) {
        /* downtime table may be missing */
      }
      productiveMs = Math.max(0, productiveMs);
      const downtimeRemovedMs = Math.max(0, rawSessionMs - productiveMs);

      const pieceKey = Number(row.piece_number) || 1;
      const kind = sessionWorkflowKind(row);
      let overlapRemovedMs = 0;

      // No double counting across workflows: remove any part of this session's window that a
      // session of the OTHER workflow already covered on the same piece.
      {
        const wins = pieceWindows.get(pieceKey) || [];
        let crossOverlap = 0;
        for (const w of wins) {
          if (w.kind === kind) continue;
          crossOverlap += overlapMs(startMs, endMs, w.start, w.end);
        }
        if (crossOverlap > 0) {
          overlapRemovedMs = Math.min(productiveMs, crossOverlap);
          productiveMs = Math.max(0, productiveMs - crossOverlap);
        }
        wins.push({ kind, start: startMs, end: endMs });
        pieceWindows.set(pieceKey, wins);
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

      // Accounting method per session:
      //  - Simplified sessions (FAB_PRODUCTION, and Dome Install / Correction opened from a
      //    Simplified kiosk under its internal team): the confirmed individual employees
      //    (fab_tank_workers intervals). Fallback: internal-team membership, then the
      //    session_team_members snapshot taken at START.
      //  - Phase-Based sessions (every phase, Dome Install, Correction on a team kiosk): the
      //    team's shift-membership windows. Never touched by fab_tank_workers.
      let laborPeople = [];
      let usedFabWorkers = false;
      if (kind === FAB_WORKFLOW.SIMPLIFIED && fabTableOk) {
        try {
          const pieceNum = Number(row.piece_number) || 1;
          const { rows: fabWorkers } = await pool.query(
            `SELECT w.employee_id, w.assigned_at AS joined_at, w.left_at,
                    w.session_id AS worker_session_id,
                    ${fabRateColOk ? 'w.hourly_rate' : 'NULL::numeric'} AS hourly_rate,
                    e.code AS employee_code, e.name AS employee_name
             FROM fab_tank_workers w
             JOIN employees e ON e.id = w.employee_id
             WHERE w.tank_id = $1
               AND w.machine_id = $2
               AND w.piece_number = $3
               AND w.assigned_at < $5::timestamptz
               AND COALESCE(w.left_at, NOW()) > $4::timestamptz`,
            [tid, Number(row.machine_id), pieceNum, row.started_at, sessionEndIso(row)]
          );
          if (fabWorkers.length) {
            usedFabWorkers = true;
            laborPeople = fabWorkers.map((w) => ({
              employee_id: Number(w.employee_id),
              joined_at: w.joined_at,
              left_at: w.left_at,
              worker_session_id: w.worker_session_id != null ? Number(w.worker_session_id) : null,
              hourly_rate: w.hourly_rate != null ? Number(w.hourly_rate) : null,
              employee_code: w.employee_code,
              employee_name: w.employee_name,
              team_id: Number(row.team_id),
              team_name: 'Fabrication',
            }));
          }
        } catch (_err) {
          /* fab_tank_workers unreadable: fall back below */
        }
      }
      if (!usedFabWorkers) {
        const { rows: memberships } = await pool.query(
          `SELECT m.employee_id, m.team_id, m.joined_at, m.left_at, e.code AS employee_code, e.name AS employee_name
           FROM employee_team_memberships m
           JOIN employees e ON e.id = m.employee_id
           WHERE m.team_id = $1
             AND m.joined_at < $3::timestamptz
             AND COALESCE(m.left_at, NOW()) > $2::timestamptz`,
          [Number(row.team_id), row.started_at, sessionEndIso(row)]
        );
        laborPeople = memberships.map((m) => ({
          employee_id: Number(m.employee_id),
          joined_at: m.joined_at,
          left_at: m.left_at,
          worker_session_id: null,
          hourly_rate: null,
          employee_code: m.employee_code,
          employee_name: m.employee_name,
          team_id: Number(m.team_id),
          team_name: row.team_name,
        }));
      }
      if (!laborPeople.length && kind === FAB_WORKFLOW.SIMPLIFIED) {
        // Last resort for a Simplified session: the crew snapshot taken at START.
        try {
          const { rows: snap } = await pool.query(
            `SELECT s.employee_id, s.employee_code, s.employee_name, s.hourly_rate
             FROM session_team_members s WHERE s.session_id = $1 AND s.employee_id IS NOT NULL`,
            [Number(row.id)]
          );
          laborPeople = snap.map((s) => ({
            employee_id: Number(s.employee_id),
            joined_at: row.started_at,
            left_at: sessionEndIso(row),
            worker_session_id: Number(row.id),
            hourly_rate: s.hourly_rate != null ? Number(s.hourly_rate) : null,
            employee_code: s.employee_code,
            employee_name: s.employee_name,
            team_id: Number(row.team_id),
            team_name: 'Fabrication',
          }));
        } catch (_err) {
          /* no snapshot available */
        }
      }

      for (const mem of laborPeople) {
        const msJoin = toMs(mem.joined_at);
        const msLeave = toMs(mem.left_at || nowIso());
        if (msJoin == null || msLeave == null) continue;
        const laborStart = Math.max(startMs, msJoin);
        const laborEnd = Math.min(endMs, msLeave, closeMs);
        if (laborEnd <= laborStart) continue;

        // Piece-scoped attribution (informational; not used for employee/tank totals).
        const windowMs = Math.max(1, endMs - startMs);
        const ov = laborEnd - laborStart;
        const pieceLaborMs = Math.round(productiveMs * (ov / windowMs));
        byPiece.get(pieceKey).labor_ms += pieceLaborMs;
        ks.pieces.get(pieceKey).labor_ms += pieceLaborMs;

        const key = Number(mem.employee_id);
        let recordedRate = null;
        if (
          mem.worker_session_id != null &&
          Number(mem.worker_session_id) === Number(row.id) &&
          mem.hourly_rate != null
        ) {
          recordedRate = Number(mem.hourly_rate);
        } else if (stmRateMap.has(`${Number(row.id)}:${key}`)) {
          recordedRate = stmRateMap.get(`${Number(row.id)}:${key}`);
        } else if (mem.hourly_rate != null) {
          recordedRate = Number(mem.hourly_rate);
        }

        {
          // Per-workflow employee intervals (union per employee, per workflow).
          const km = kindEmployees[kind];
          if (!km.has(key)) {
            km.set(key, {
              employee_id: key,
              employee_code: mem.employee_code,
              employee_name: mem.employee_name,
              intervals: [],
              correctedItems: [],
              pieces: new Map(),
            });
          }
          const ke = km.get(key);
          ke.intervals.push({ start: laborStart, end: laborEnd, session_id: Number(row.id), hourly_rate: recordedRate });
          if (!ke.pieces.has(pieceKey)) ke.pieces.set(pieceKey, []);
          ke.pieces.get(pieceKey).push({ start: laborStart, end: laborEnd, session_id: Number(row.id) });
        }
        if (!byEmployee.has(key)) {
          byEmployee.set(key, {
            employee_id: key,
            employee_code: mem.employee_code,
            employee_name: mem.employee_name,
            team_id: Number(mem.team_id || row.team_id),
            team_name: mem.team_name || row.team_name,
            intervals: [],
            correctedFlatMs: 0,
            correctedItems: [],
            teamIntervals: new Map(),
            correctionKeys: [],
          });
        }
        const entry = byEmployee.get(key);
        entry.correctionKeys.push({
          source_kind: SOURCE_KINDS.FAB_SESSION_EMPLOYEE,
          source_id: Number(row.id),
          employee_id: key,
          laborStart,
          laborEnd,
        });
        entry.intervals.push({ start: laborStart, end: laborEnd, session_id: Number(row.id), hourly_rate: recordedRate });
        const tk = String(mem.team_name || row.team_name || '');
        if (!entry.teamIntervals.has(tk)) entry.teamIntervals.set(tk, []);
        entry.teamIntervals.get(tk).push({ start: laborStart, end: laborEnd, session_id: Number(row.id) });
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
        const kept = [];
        let flat = 0;
        const corrItems = [];
        const seenCorr = new Set();
        for (const iv of e.intervals) {
          const corr = corrMap.get(
            correctionKey(SOURCE_KINDS.FAB_SESSION_EMPLOYEE, iv.session_id, e.employee_id)
          );
          if (corr) {
            if (!seenCorr.has(iv.session_id)) {
              seenCorr.add(iv.session_id);
              const dms = Math.max(0, Number(corr.corrected_duration_ms) || 0);
              flat += dms;
              corrItems.push({ duration_ms: dms, hourly_rate: iv.hourly_rate });
            }
          } else {
            kept.push(iv);
          }
        }
        e.intervals = kept;
        e.correctedFlatMs = flat;
        e.correctedItems = corrItems;
        // Team display intervals: drop corrected sessions from union; flat not shown per-team.
        for (const [tk, ivs] of e.teamIntervals.entries()) {
          e.teamIntervals.set(
            tk,
            ivs.filter(
              (iv) =>
                !corrMap.get(
                  correctionKey(SOURCE_KINDS.FAB_SESSION_EMPLOYEE, iv.session_id, e.employee_id)
                )
            )
          );
        }
      }
      // Same manager corrections for the per-workflow breakdown (a correction belongs to one session).
      for (const k of KINDS) {
        for (const ke of kindEmployees[k].values()) {
          const kept = [];
          let flat = 0;
          const corrItems = [];
          const seenCorr = new Set();
          for (const iv of ke.intervals) {
            const corr = corrMap.get(
              correctionKey(SOURCE_KINDS.FAB_SESSION_EMPLOYEE, iv.session_id, ke.employee_id)
            );
            if (corr) {
              if (!seenCorr.has(iv.session_id)) {
                seenCorr.add(iv.session_id);
                const dms = Math.max(0, Number(corr.corrected_duration_ms) || 0);
                flat += dms;
                corrItems.push({ duration_ms: dms, hourly_rate: iv.hourly_rate });
              }
            } else {
              kept.push(iv);
            }
          }
          ke.intervals = kept;
          ke.correctedFlatMs = flat;
          ke.correctedItems = corrItems;
          for (const [pn, ivs] of ke.pieces.entries()) {
            ke.pieces.set(
              pn,
              ivs.filter(
                (iv) =>
                  !corrMap.get(correctionKey(SOURCE_KINDS.FAB_SESSION_EMPLOYEE, iv.session_id, ke.employee_id))
              )
            );
          }
        }
      }
    } catch (_err) {
      /* corrections table may not exist yet */
    }

    // Fallback employee hourly rates ONLY when a legacy historical interval has no recorded rate.
    const liveRateByEmployee = new Map();
    try {
      const ids = [...new Set([...byEmployee.keys()].map(Number).filter((n) => Number.isInteger(n) && n > 0))];
      if (ids.length) {
        const { rows: rateRows } = await pool.query(
          `SELECT id, COALESCE(hourly_rate, 0) AS hourly_rate FROM employees WHERE id = ANY($1::int[])`,
          [ids]
        );
        for (const rr of rateRows) liveRateByEmployee.set(Number(rr.id), Number(rr.hourly_rate) || 0);
      }
    } catch (_err) {
      /* rates optional */
    }

    const summarizeRateAndCost = (intervals, correctedItems, fallbackRate) => {
      const fb = Number(fallbackRate) || 0;
      const validIvs = (intervals || [])
        .filter((iv) => iv && Number.isFinite(iv.start) && Number.isFinite(iv.end) && iv.end > iv.start)
        .map((iv) => ({
          start: iv.start,
          end: iv.end,
          session_id: Number(iv.session_id) || 0,
          rate: iv.hourly_rate != null && Number.isFinite(Number(iv.hourly_rate)) ? Number(iv.hourly_rate) : fb,
        }))
        .sort((a, b) => a.start - b.start || a.session_id - b.session_id);
      const validCorr = (correctedItems || []).map((c) => ({
        duration_ms: Math.max(0, Number(c.duration_ms) || 0),
        rate: c.hourly_rate != null && Number.isFinite(Number(c.hourly_rate)) ? Number(c.hourly_rate) : fb,
      }));

      let totalMs = 0;
      let rawCost = 0;
      const ratesUsed = new Set();

      if (validIvs.length) {
        const bounds = [];
        for (const iv of validIvs) bounds.push(iv.start, iv.end);
        bounds.sort((a, b) => a - b);
        for (let i = 0; i < bounds.length - 1; i += 1) {
          const t0 = bounds[i];
          const t1 = bounds[i + 1];
          if (t1 <= t0) continue;
          let covering = null;
          for (const iv of validIvs) {
            if (iv.start <= t0 && iv.end >= t1) {
              covering = iv;
              break;
            }
          }
          if (!covering) continue;
          const spanMs = t1 - t0;
          totalMs += spanMs;
          rawCost += (spanMs / 3600000) * covering.rate;
          ratesUsed.add(covering.rate);
        }
      }
      for (const c of validCorr) {
        totalMs += c.duration_ms;
        if (c.duration_ms > 0) {
          rawCost += (c.duration_ms / 3600000) * c.rate;
          ratesUsed.add(c.rate);
        }
      }

      const estimated_cost = Math.round(rawCost * 100) / 100;
      let hourly_rate = fb;
      if (ratesUsed.size === 1) {
        hourly_rate = [...ratesUsed][0];
      } else if (ratesUsed.size > 1 && totalMs > 0) {
        hourly_rate = Math.round((rawCost / (totalMs / 3600000)) * 100) / 100;
      }
      return { totalMs, hourly_rate, estimated_cost };
    };

    const member_breakdown = [...byEmployee.values()]
      .map((e) => {
        const summary = summarizeRateAndCost(
          e.intervals,
          e.correctedItems,
          liveRateByEmployee.get(Number(e.employee_id)) || 0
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

    // ---- Fabrication workflow breakdown (Phase-Based / Simplified / Mixed) -------------------
    const kindEmployeeRows = (kind) =>
      [...kindEmployees[kind].values()]
        .map((ke) => {
          const summary = summarizeRateAndCost(
            ke.intervals,
            ke.correctedItems,
            liveRateByEmployee.get(Number(ke.employee_id)) || 0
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
      // Combined = the same numbers the Tank Report overview uses (no double counting).
      // Raw session totals vs deduplicated Production Running Time.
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
    // Tag each combined employee with the workflows they worked in.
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
    const originalDurationMs =
      typeof sessionElapsedMs === 'function'
        ? sessionElapsedMs(row)
        : Math.max(0, (toMs(originalEnd || nowIso()) || 0) - (toMs(originalStart) || 0));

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
