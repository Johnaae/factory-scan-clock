'use strict';

/**
 * Date-range tank labor / running-time report.
 * Reuses FAB membership-labor semantics + Assembly stage labor / duration
 * + Dome/Bulkhead manufacturing sessions (linked via install/assignment history),
 * clipped to a local-timezone [start, end] window.
 *
 * Lifetime Tank Report totals and date-range totals are separate:
 * date-range always clips production session timestamps to the selected window.
 */

const { isTankTotalRunningPhaseCode } = require('./phase1-production-logic');

function createTankLaborRangeReport(pool, helpers = {}) {
  const nowIso = helpers.nowIso || (() => new Date().toISOString());
  const sessionElapsedMs =
    helpers.sessionElapsedMs ||
    ((row, nowMs = Date.now()) => {
      const start = toMs(row.started_at);
      if (start == null) return 0;
      let end;
      if (row.finished_at) end = toMs(row.finished_at);
      else if (row.status === 'stopped' && row.stopped_at) end = toMs(row.stopped_at);
      else if (row.status === 'running') end = nowMs;
      else end = toMs(row.stopped_at) || toMs(row.finished_at) || nowMs;
      if (end == null || end <= start) return 0;
      return end - start;
    });
  const isProductionPhaseCode =
    helpers.isProductionPhaseCode ||
    ((code) => String(code || '').trim().toUpperCase() !== 'PART_COMPLETE');
  const parseLocalDate =
    helpers.parseLocalDate ||
    ((yyyyMmDd) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(yyyyMmDd)) return null;
      const [y, m, d] = yyyyMmDd.split('-').map(Number);
      const dt = new Date(y, m - 1, d);
      if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
      return dt;
    });
  const { createLaborHourCorrection, SOURCE_KINDS, correctionKey } = require('./labor-hour-correction');
  const laborHourCorrection =
    helpers.laborHourCorrection || createLaborHourCorrection(pool, { nowIso });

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

  function mergeIntervalsMs(intervals) {
    const sorted = (intervals || [])
      .filter((iv) => iv && Number.isFinite(iv.start) && Number.isFinite(iv.end) && iv.end > iv.start)
      .map((iv) => ({ start: iv.start, end: iv.end }))
      .sort((a, b) => a.start - b.start || a.end - b.end);
    if (!sorted.length) return 0;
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
    return total;
  }

  function formatXhYmFromMs(ms) {
    const totalMin = Math.round(Math.max(0, Number(ms) || 0) / 60000);
    return `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;
  }

  function formatMinutes(totalMin) {
    const mins = Math.max(0, Math.round(Number(totalMin) || 0));
    return `${Math.floor(mins / 60)}h ${mins % 60}m`;
  }

  function roundedMinutes(ms) {
    return Math.round(Math.max(0, Number(ms) || 0) / 60000);
  }

  function roundHours2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function sessionEndIso(row) {
    if (row.finished_at) return row.finished_at;
    if (row.status === 'stopped' && row.stopped_at) return row.stopped_at;
    if (row.status === 'running') return nowIso();
    return row.stopped_at || row.finished_at || nowIso();
  }

  /**
   * Inclusive local calendar range → UTC ISO bounds (same as startEndOfLocalDay).
   */
  function rangeBounds(startDate, endDate) {
    const startDay = parseLocalDate(String(startDate || '').trim());
    const endDay = parseLocalDate(String(endDate || '').trim());
    if (!startDay || !endDay) return null;
    if (endDay.getTime() < startDay.getTime()) return null;
    const start = new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate(), 0, 0, 0, 0);
    const end = new Date(endDay.getFullYear(), endDay.getMonth(), endDay.getDate(), 23, 59, 59, 999);
    // Guard against extremely large ranges (performance).
    const maxDays = 366;
    if ((end.getTime() - start.getTime()) / 86400000 > maxDays) {
      return { error: 'range_too_large', message: 'Date range cannot exceed 366 days.' };
    }
    return {
      startDate: String(startDate).trim(),
      endDate: String(endDate).trim(),
      startMs: start.getTime(),
      endMs: end.getTime(),
      startIso: start.toISOString(),
      endIso: end.toISOString(),
    };
  }

  async function findTankIdsInRange(bounds) {
    const { rows } = await pool.query(
      `SELECT tk.id, tk.tank_number,
              tk.assembly_started_at, tk.assembly_completed_at, tk.assembly_removed_at, tk.status
       FROM tanks tk
       WHERE tk.deleted_at IS NULL
         AND (
           EXISTS (
             SELECT 1 FROM machine_sessions ms
             WHERE ms.tank_id = tk.id
               AND ms.started_at <= $2::timestamptz
               AND COALESCE(ms.finished_at, ms.stopped_at, NOW()) >= $1::timestamptz
           )
           OR EXISTS (
             SELECT 1
             FROM stage_labor_sessions s
             JOIN stage_labor_participants p ON p.session_id = s.id
             WHERE s.tank_id = tk.id
               AND p.joined_at <= $2::timestamptz
               AND COALESCE(p.left_at, s.ended_at, NOW()) >= $1::timestamptz
           )
           OR (
             tk.assembly_started_at IS NOT NULL
             AND tk.assembly_started_at <= $2::timestamptz
             AND COALESCE(tk.assembly_completed_at, tk.assembly_removed_at, NOW()) >= $1::timestamptz
           )
           OR EXISTS (
             SELECT 1
             FROM dome_installations di
             JOIN dome_labor_sessions dls ON dls.dome_id = di.dome_id
             WHERE di.tank_id = tk.id
               AND dls.started_at <= $2::timestamptz
               AND COALESCE(dls.ended_at, NOW()) >= $1::timestamptz
           )
           OR EXISTS (
             SELECT 1
             FROM bulkhead_assignments ba
             JOIN bulkhead_labor_sessions bls ON bls.bulkhead_id = ba.bulkhead_id
             WHERE ba.tank_id = tk.id
               AND bls.started_at <= $2::timestamptz
               AND COALESCE(bls.ended_at, NOW()) >= $1::timestamptz
           )
         )
       ORDER BY UPPER(tk.tank_number), tk.id`,
      [bounds.startIso, bounds.endIso]
    );
    return rows;
  }

  /**
   * FAB running (production phases that count toward tank total) + labor (membership),
   * both clipped to [rangeStart, rangeEnd].
   */
  async function computeFabRangeForTank(tankId, bounds, closeMs) {
    const tid = Number(tankId);
    const { rows: sessions } = await pool.query(
      `SELECT ms.*, t.name AS team_name
       FROM machine_sessions ms
       JOIN teams t ON t.id = ms.team_id
       WHERE ms.tank_id = $1
         AND ms.started_at <= $3::timestamptz
         AND COALESCE(ms.finished_at, ms.stopped_at, NOW()) >= $2::timestamptz
       ORDER BY ms.started_at ASC, ms.id ASC`,
      [tid, bounds.startIso, bounds.endIso]
    );

    let runningMs = 0;
    const byEmployee = new Map();

    for (const row of sessions) {
      const code = String(row.activity_code || '').trim().toUpperCase();
      if (!isProductionPhaseCode(code)) continue;

      const startMs = toMs(row.started_at);
      const endMs = Math.min(toMs(sessionEndIso(row)) || closeMs, closeMs);
      if (startMs == null || endMs == null || endMs <= startMs) continue;

      // Clip session window to report range.
      const winStart = Math.max(startMs, bounds.startMs);
      const winEnd = Math.min(endMs, bounds.endMs);
      if (winEnd <= winStart) continue;

      // Running time: only phases that count toward Tank Total Running Time.
      if (isTankTotalRunningPhaseCode(code)) {
        let productiveMs = overlapMs(startMs, endMs, bounds.startMs, bounds.endMs);
        // Scale downtime only inside the clipped window.
        try {
          const { rows: dts } = await pool.query(
            `SELECT started_at, ended_at
             FROM downtime_intervals
             WHERE tank_id = $1
               AND started_at < $3::timestamptz
               AND COALESCE(ended_at, NOW()) > $2::timestamptz
               AND (piece_number IS NULL OR piece_number = $4)`,
            [tid, new Date(winStart).toISOString(), new Date(winEnd).toISOString(), Number(row.piece_number) || 1]
          );
          for (const d of dts) {
            const ds = toMs(d.started_at);
            const de = toMs(d.ended_at || nowIso());
            if (ds == null || de == null) continue;
            productiveMs -= overlapMs(winStart, winEnd, ds, de);
          }
        } catch (_err) {
          /* downtime table may lag */
        }
        runningMs += Math.max(0, productiveMs);
      }

      // Labor: membership ∩ session ∩ range (union later per employee).
      const { rows: memberships } = await pool.query(
        `SELECT m.employee_id, m.joined_at, m.left_at, e.code AS employee_code, e.name AS employee_name
         FROM employee_team_memberships m
         JOIN employees e ON e.id = m.employee_id
         WHERE m.team_id = $1
           AND m.joined_at < $3::timestamptz
           AND COALESCE(m.left_at, NOW()) > $2::timestamptz`,
        [Number(row.team_id), new Date(winStart).toISOString(), new Date(winEnd).toISOString()]
      );

      for (const mem of memberships) {
        const msJoin = toMs(mem.joined_at);
        const msLeave = toMs(mem.left_at || nowIso());
        if (msJoin == null || msLeave == null) continue;
        const laborStart = Math.max(winStart, msJoin);
        const laborEnd = Math.min(winEnd, msLeave, closeMs);
        if (laborEnd <= laborStart) continue;
        const key = Number(mem.employee_id);
        if (!byEmployee.has(key)) {
          byEmployee.set(key, {
            employee_id: key,
            employee_code: mem.employee_code,
            employee_name: mem.employee_name,
            intervals: [],
            correctedFlatMs: 0,
            corrKeys: [],
          });
        }
        const entry = byEmployee.get(key);
        entry.corrKeys.push({
          source_kind: SOURCE_KINDS.FAB_SESSION_EMPLOYEE,
          source_id: Number(row.id),
          employee_id: key,
          fullStart: Math.max(startMs, msJoin),
          fullEnd: Math.min(endMs, msLeave, closeMs),
          clippedStart: laborStart,
          clippedEnd: laborEnd,
        });
        entry.intervals.push({
          start: laborStart,
          end: laborEnd,
          session_id: Number(row.id),
        });
      }
    }

    try {
      const keys = [];
      for (const e of byEmployee.values()) keys.push(...(e.corrKeys || []));
      const corrMap = await laborHourCorrection.getLatestCorrectionsMap(keys);
      for (const e of byEmployee.values()) {
        const kept = [];
        let flat = 0;
        for (const meta of e.corrKeys || []) {
          const corr = corrMap.get(
            correctionKey(SOURCE_KINDS.FAB_SESSION_EMPLOYEE, meta.source_id, meta.employee_id)
          );
          const fullMs = Math.max(0, meta.fullEnd - meta.fullStart);
          const clippedMs = Math.max(0, meta.clippedEnd - meta.clippedStart);
          if (corr) {
            flat += laborHourCorrection.effectiveClippedMs(fullMs, clippedMs, corr);
          } else {
            kept.push({ start: meta.clippedStart, end: meta.clippedEnd });
          }
        }
        e.intervals = kept;
        e.correctedFlatMs = flat;
      }
    } catch (_err) {
      /* optional */
    }

    const laborMs = [...byEmployee.values()].reduce(
      (s, e) => s + mergeIntervalsMs(e.intervals) + (Number(e.correctedFlatMs) || 0),
      0
    );
    return { runningMs, laborMs };
  }

  /**
   * Assembly wall-clock duration clipped to range (same start/end fields as
   * computeAssemblyDurationMs) + ASSEMBLY/CORRECTION stage participant labor.
   */
  async function computeAssemblyRangeForTank(tankRow, bounds, closeMs) {
    let runningMs = 0;
    const startMs = toMs(tankRow.assembly_started_at);
    if (startMs != null) {
      const status = String(tankRow.status || '').toLowerCase();
      let endMs;
      if (status === 'removed_from_assembly') {
        endMs = toMs(tankRow.assembly_removed_at) || closeMs;
      } else {
        endMs = toMs(tankRow.assembly_completed_at) || closeMs;
      }
      if (endMs != null && endMs > startMs) {
        runningMs = overlapMs(startMs, endMs, bounds.startMs, bounds.endMs);
      }
    }

    const { rows } = await pool.query(
      `SELECT s.stage, s.status, s.ended_at, p.id AS participant_id, p.employee_id, p.joined_at, p.left_at
       FROM stage_labor_sessions s
       JOIN stage_labor_participants p ON p.session_id = s.id
       WHERE s.tank_id = $1
         AND p.joined_at <= $3::timestamptz
         AND COALESCE(p.left_at, s.ended_at, NOW()) >= $2::timestamptz
       ORDER BY p.joined_at ASC, p.id ASC`,
      [Number(tankRow.id), bounds.startIso, bounds.endIso]
    );

    let corrMap = new Map();
    try {
      corrMap = await laborHourCorrection.getLatestCorrectionsMap(
        rows
          .filter((r) => r.participant_id != null && r.employee_id != null)
          .map((r) => ({
            source_kind: SOURCE_KINDS.ASSEMBLY_PARTICIPANT,
            source_id: Number(r.participant_id),
            employee_id: Number(r.employee_id),
          }))
      );
    } catch (_err) {
      /* optional */
    }

    const byEmployee = new Map();
    for (const row of rows) {
      const stage = String(row.stage || '').toUpperCase();
      if (stage !== 'ASSEMBLY' && stage !== 'CORRECTION') continue;
      const joinMs = toMs(row.joined_at);
      if (joinMs == null) continue;
      const leaveMs =
        toMs(row.left_at) ||
        (row.status === 'active' && row.left_at == null ? closeMs : toMs(row.ended_at) || closeMs);
      if (leaveMs == null || leaveMs <= joinMs) continue;
      const laborStart = Math.max(joinMs, bounds.startMs);
      const laborEnd = Math.min(leaveMs, bounds.endMs, closeMs);
      if (laborEnd <= laborStart) continue;
      const key = Number(row.employee_id);
      if (!byEmployee.has(key)) byEmployee.set(key, { intervals: [], flat: 0 });
      const corr =
        row.participant_id != null
          ? corrMap.get(
              correctionKey(SOURCE_KINDS.ASSEMBLY_PARTICIPANT, row.participant_id, row.employee_id)
            )
          : null;
      if (corr) {
        byEmployee.get(key).flat += laborHourCorrection.effectiveClippedMs(
          leaveMs - joinMs,
          laborEnd - laborStart,
          corr
        );
      } else {
        byEmployee.get(key).intervals.push({ start: laborStart, end: laborEnd });
      }
    }
    const laborMs = [...byEmployee.values()].reduce(
      (s, e) => s + mergeIntervalsMs(e.intervals) + (Number(e.flat) || 0),
      0
    );
    return { runningMs, laborMs };
  }

  /**
   * Dome + Bulkhead manufacturing (session wall-clock + participant labor),
   * linked through install/assignment history (any status), clipped to range.
   * Unique unit ids prevent double-count when a unit was removed/replaced.
   */
  async function computeDomeShopRangeForTank(tankId, bounds, closeMs) {
    const tid = Number(tankId);
    let domeRunningMs = 0;
    let domeLaborMs = 0;
    let bulkheadRunningMs = 0;
    let bulkheadLaborMs = 0;

    try {
      const { rows: domeIds } = await pool.query(
        `SELECT DISTINCT dome_id AS id FROM dome_installations WHERE tank_id = $1
         UNION
         SELECT id FROM domes WHERE installed_tank_id = $1 AND deleted_at IS NULL`,
        [tid]
      );
      const ids = domeIds.map((r) => Number(r.id)).filter((n) => Number.isInteger(n) && n > 0);
      if (ids.length) {
        const { rows: sessions } = await pool.query(
          `SELECT id, dome_id, status, started_at, ended_at
           FROM dome_labor_sessions
           WHERE dome_id = ANY($1::bigint[])
             AND started_at <= $3::timestamptz
             AND COALESCE(ended_at, NOW()) >= $2::timestamptz`,
          [ids, bounds.startIso, bounds.endIso]
        );
        for (const s of sessions) {
          const start = toMs(s.started_at);
          const end =
            s.status === 'active'
              ? closeMs
              : toMs(s.ended_at) || closeMs;
          if (start == null || end == null || end <= start) continue;
          domeRunningMs += overlapMs(start, end, bounds.startMs, bounds.endMs);
        }
        const { rows: parts } = await pool.query(
          `SELECT p.id AS participant_id, p.employee_id, p.joined_at, p.left_at, s.status, s.ended_at
           FROM dome_labor_participants p
           JOIN dome_labor_sessions s ON s.id = p.session_id
           WHERE s.dome_id = ANY($1::bigint[])
             AND p.joined_at <= $3::timestamptz
             AND COALESCE(p.left_at, s.ended_at, NOW()) >= $2::timestamptz`,
          [ids, bounds.startIso, bounds.endIso]
        );
        let domeCorr = new Map();
        try {
          domeCorr = await laborHourCorrection.getLatestCorrectionsMap(
            parts
              .filter((p) => p.participant_id != null && p.employee_id != null)
              .map((p) => ({
                source_kind: SOURCE_KINDS.DOME_PARTICIPANT,
                source_id: Number(p.participant_id),
                employee_id: Number(p.employee_id),
              }))
          );
        } catch (_err) {
          /* optional */
        }
        const byEmp = new Map();
        for (const p of parts) {
          const join = toMs(p.joined_at);
          if (join == null) continue;
          const leave =
            toMs(p.left_at) ||
            (p.status === 'active' ? closeMs : toMs(p.ended_at) || closeMs);
          if (leave == null || leave <= join) continue;
          const key = p.employee_id != null ? Number(p.employee_id) : `anon:${p.joined_at}`;
          if (!byEmp.has(key)) byEmp.set(key, { intervals: [], flat: 0 });
          const clippedStart = Math.max(join, bounds.startMs);
          const clippedEnd = Math.min(leave, bounds.endMs, closeMs);
          if (clippedEnd <= clippedStart) continue;
          const corr =
            p.participant_id != null && p.employee_id != null
              ? domeCorr.get(
                  correctionKey(SOURCE_KINDS.DOME_PARTICIPANT, p.participant_id, p.employee_id)
                )
              : null;
          if (corr) {
            byEmp.get(key).flat += laborHourCorrection.effectiveClippedMs(
              leave - join,
              clippedEnd - clippedStart,
              corr
            );
          } else {
            byEmp.get(key).intervals.push({ start: clippedStart, end: clippedEnd });
          }
        }
        domeLaborMs += [...byEmp.values()].reduce(
          (s, e) => s + mergeIntervalsMs(e.intervals) + (Number(e.flat) || 0),
          0
        );
      }
    } catch (_err) {
      /* dome tables may be absent on older DBs */
    }

    try {
      const { rows: bhIds } = await pool.query(
        `SELECT DISTINCT bulkhead_id AS id FROM bulkhead_assignments WHERE tank_id = $1
         UNION
         SELECT id FROM bulkheads WHERE installed_tank_id = $1 AND deleted_at IS NULL`,
        [tid]
      );
      const ids = bhIds.map((r) => Number(r.id)).filter((n) => Number.isInteger(n) && n > 0);
      if (ids.length) {
        const { rows: sessions } = await pool.query(
          `SELECT id, bulkhead_id, status, started_at, ended_at
           FROM bulkhead_labor_sessions
           WHERE bulkhead_id = ANY($1::bigint[])
             AND started_at <= $3::timestamptz
             AND COALESCE(ended_at, NOW()) >= $2::timestamptz`,
          [ids, bounds.startIso, bounds.endIso]
        );
        for (const s of sessions) {
          const start = toMs(s.started_at);
          const end =
            s.status === 'active'
              ? closeMs
              : toMs(s.ended_at) || closeMs;
          if (start == null || end == null || end <= start) continue;
          bulkheadRunningMs += overlapMs(start, end, bounds.startMs, bounds.endMs);
        }
        const { rows: parts } = await pool.query(
          `SELECT p.id AS participant_id, p.employee_id, p.joined_at, p.left_at, s.status, s.ended_at
           FROM bulkhead_labor_participants p
           JOIN bulkhead_labor_sessions s ON s.id = p.session_id
           WHERE s.bulkhead_id = ANY($1::bigint[])
             AND p.joined_at <= $3::timestamptz
             AND COALESCE(p.left_at, s.ended_at, NOW()) >= $2::timestamptz`,
          [ids, bounds.startIso, bounds.endIso]
        );
        let bhCorr = new Map();
        try {
          bhCorr = await laborHourCorrection.getLatestCorrectionsMap(
            parts
              .filter((p) => p.participant_id != null && p.employee_id != null)
              .map((p) => ({
                source_kind: SOURCE_KINDS.BULKHEAD_PARTICIPANT,
                source_id: Number(p.participant_id),
                employee_id: Number(p.employee_id),
              }))
          );
        } catch (_err) {
          /* optional */
        }
        const byEmp = new Map();
        for (const p of parts) {
          const join = toMs(p.joined_at);
          if (join == null) continue;
          const leave =
            toMs(p.left_at) ||
            (p.status === 'active' ? closeMs : toMs(p.ended_at) || closeMs);
          if (leave == null || leave <= join) continue;
          const key = p.employee_id != null ? Number(p.employee_id) : `anon:${p.joined_at}`;
          if (!byEmp.has(key)) byEmp.set(key, { intervals: [], flat: 0 });
          const clippedStart = Math.max(join, bounds.startMs);
          const clippedEnd = Math.min(leave, bounds.endMs, closeMs);
          if (clippedEnd <= clippedStart) continue;
          const corr =
            p.participant_id != null && p.employee_id != null
              ? bhCorr.get(
                  correctionKey(SOURCE_KINDS.BULKHEAD_PARTICIPANT, p.participant_id, p.employee_id)
                )
              : null;
          if (corr) {
            byEmp.get(key).flat += laborHourCorrection.effectiveClippedMs(
              leave - join,
              clippedEnd - clippedStart,
              corr
            );
          } else {
            byEmp.get(key).intervals.push({ start: clippedStart, end: clippedEnd });
          }
        }
        bulkheadLaborMs += [...byEmp.values()].reduce(
          (s, e) => s + mergeIntervalsMs(e.intervals) + (Number(e.flat) || 0),
          0
        );
      }
    } catch (_err) {
      /* bulkhead tables may be absent */
    }

    return {
      runningMs: domeRunningMs + bulkheadRunningMs,
      laborMs: domeLaborMs + bulkheadLaborMs,
      domeLaborMs,
      bulkheadLaborMs,
    };
  }

  async function buildTankLaborRangeReport({ startDate, endDate } = {}) {
    const bounds = rangeBounds(startDate, endDate);
    if (!bounds) {
      return {
        ok: false,
        status: 400,
        body: { ok: false, error: 'invalid_date', message: 'start and end must be YYYY-MM-DD with end ≥ start.' },
      };
    }
    if (bounds.error) {
      return { ok: false, status: 400, body: { ok: false, error: bounds.error, message: bounds.message } };
    }

    const tankRows = await findTankIdsInRange(bounds);
    const closeMs = Date.now();
    const tanks = [];
    let totalRunningMs = 0;
    let totalLaborMs = 0;
    let totalFabLaborMs = 0;
    let totalAssemblyLaborMs = 0;
    let totalDomeShopLaborMs = 0;
    let totalDomeCreateLaborMs = 0;
    let totalBulkheadLaborMs = 0;
    let totalFabMin = 0;
    let totalAssemblyMin = 0;
    let totalDomeShopMin = 0;

    for (const tankRow of tankRows) {
      const fab = await computeFabRangeForTank(tankRow.id, bounds, closeMs);
      const asm = await computeAssemblyRangeForTank(tankRow, bounds, closeMs);
      const domeShop = await computeDomeShopRangeForTank(tankRow.id, bounds, closeMs);
      const runningMs = fab.runningMs + asm.runningMs + domeShop.runningMs;
      const laborMs = fab.laborMs + asm.laborMs + domeShop.laborMs;
      const domeCreateMs = Math.max(0, Number(domeShop.domeLaborMs) || 0);
      const bulkheadLaborMs = Math.max(0, Number(domeShop.bulkheadLaborMs) || 0);
      const fabMin = roundedMinutes(fab.laborMs);
      const assemblyMin = roundedMinutes(asm.laborMs);
      const domeShopMin = roundedMinutes(domeShop.laborMs);
      const departmentMin = fabMin + assemblyMin + domeShopMin;
      // Include tanks with any overlapping activity even if clipped ms is 0
      // (e.g. session started in range but fully downtime — still listed if found by query).
      if (runningMs <= 0 && laborMs <= 0) {
        // Still include: activity existed in range window (query already filtered).
      }
      totalRunningMs += runningMs;
      totalLaborMs += laborMs;
      totalFabLaborMs += fab.laborMs;
      totalAssemblyLaborMs += asm.laborMs;
      totalDomeShopLaborMs += domeShop.laborMs;
      totalDomeCreateLaborMs += domeCreateMs;
      totalBulkheadLaborMs += bulkheadLaborMs;
      totalFabMin += fabMin;
      totalAssemblyMin += assemblyMin;
      totalDomeShopMin += domeShopMin;
      tanks.push({
        tank_id: Number(tankRow.id),
        tank_number: tankRow.tank_number,
        total_running_ms: runningMs,
        total_running_hours: roundHours2(runningMs / 3600000),
        total_running_display: formatXhYmFromMs(runningMs),
        total_labor_ms: laborMs,
        total_labor_hours: roundHours2(laborMs / 3600000),
        total_labor_display: formatXhYmFromMs(laborMs),
        fab_running_ms: fab.runningMs,
        fab_running_display: formatXhYmFromMs(fab.runningMs),
        fab_labor_ms: fab.laborMs,
        fab_labor_hours: roundHours2(fab.laborMs / 3600000),
        fab_labor_display: formatXhYmFromMs(fab.laborMs),
        assembly_running_ms: asm.runningMs,
        assembly_running_display: formatXhYmFromMs(asm.runningMs),
        assembly_labor_ms: asm.laborMs,
        assembly_labor_hours: roundHours2(asm.laborMs / 3600000),
        assembly_labor_display: formatXhYmFromMs(asm.laborMs),
        dome_shop_running_ms: domeShop.runningMs,
        dome_shop_running_display: formatXhYmFromMs(domeShop.runningMs),
        dome_shop_labor_ms: domeShop.laborMs,
        dome_shop_labor_hours: roundHours2(domeShop.laborMs / 3600000),
        dome_shop_labor_display: formatXhYmFromMs(domeShop.laborMs),
        dome_create_labor_ms: domeCreateMs,
        dome_create_labor_display: formatXhYmFromMs(domeCreateMs),
        bulkhead_labor_ms: bulkheadLaborMs,
        bulkhead_labor_display: formatXhYmFromMs(bulkheadLaborMs),
        department_total_display: formatMinutes(departmentMin),
      });
    }

    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        report: 'tank_labor_range',
        start_date: bounds.startDate,
        end_date: bounds.endDate,
        tank_count: tanks.length,
        tanks,
        totals: {
          total_running_ms: totalRunningMs,
          total_running_hours: roundHours2(totalRunningMs / 3600000),
          total_running_display: formatXhYmFromMs(totalRunningMs),
          total_labor_ms: totalLaborMs,
          total_labor_hours: roundHours2(totalLaborMs / 3600000),
          total_labor_display: formatXhYmFromMs(totalLaborMs),
          fab_labor_ms: totalFabLaborMs,
          fab_labor_hours: roundHours2(totalFabLaborMs / 3600000),
          fab_labor_display: formatMinutes(totalFabMin),
          assembly_labor_ms: totalAssemblyLaborMs,
          assembly_labor_hours: roundHours2(totalAssemblyLaborMs / 3600000),
          assembly_labor_display: formatMinutes(totalAssemblyMin),
          dome_shop_labor_ms: totalDomeShopLaborMs,
          dome_shop_labor_hours: roundHours2(totalDomeShopLaborMs / 3600000),
          dome_shop_labor_display: formatMinutes(totalDomeShopMin),
          department_total_display: formatMinutes(totalFabMin + totalAssemblyMin + totalDomeShopMin),
          dome_create_labor_ms: totalDomeCreateLaborMs,
          dome_create_labor_display: formatXhYmFromMs(totalDomeCreateLaborMs),
          bulkhead_labor_ms: totalBulkheadLaborMs,
          bulkhead_labor_display: formatXhYmFromMs(totalBulkheadLaborMs),
        },
        generated_at: nowIso(),
      },
    };
  }

  function csvCell(value) {
    return `"${String(value == null ? '' : value).replace(/"/g, '""')}"`;
  }

  function buildTankLaborRangeCsv(report) {
    const totals = (report && report.totals) || {};
    const header = [
      'Tank Number',
      'Total Running Time',
      'FAB Hours',
      'Assembly Hours',
      'Dome Shop Hours',
      'Total Labor Hours',
    ];
    const lines = [header.map(csvCell).join(',')];
    for (const r of (report && report.tanks) || []) {
      lines.push(
        [
          r.tank_number,
          r.total_running_display || '0h 0m',
          r.fab_labor_display || '0h 0m',
          r.assembly_labor_display || '0h 0m',
          r.dome_shop_labor_display || '0h 0m',
          r.department_total_display || r.total_labor_display || '0h 0m',
        ]
          .map(csvCell)
          .join(',')
      );
    }
    lines.push(
      [
        'GRAND TOTAL',
        totals.total_running_display || '0h 0m',
        totals.fab_labor_display || '0h 0m',
        totals.assembly_labor_display || '0h 0m',
        totals.dome_shop_labor_display || '0h 0m',
        totals.department_total_display || totals.total_labor_display || '0h 0m',
      ]
        .map(csvCell)
        .join(',')
    );
    return `${lines.join('\r\n')}\r\n`;
  }

  return {
    rangeBounds,
    buildTankLaborRangeReport,
    buildTankLaborRangeCsv,
    formatXhYmFromMs,
  };
}

module.exports = {
  createTankLaborRangeReport,
};
