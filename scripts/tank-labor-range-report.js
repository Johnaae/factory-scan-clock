'use strict';

/**
 * Date-range tank labor / running-time report.
 * Uses the Canonical FAB Labor Engine (`scripts/canonical-fab-labor.js`) + Assembly stage labor / duration
 * + Dome/Bulkhead manufacturing sessions (linked via install/assignment history),
 * clipped to a local-timezone [start, end] window.
 *
 * Distinct accounting levels:
 *  - Per-tank rows report Tank-Attributed Labor (no invented per-tank allocation split when an
 *    employee is concurrently assigned to multiple tanks).
 *  - Report GRAND TOTAL and `employees[]` report Cross-Tank Unique Employee Labor (each employee's
 *    overlapping labor intervals merged across all tanks/departments) and historical-rate Labor Cost.
 *  - Tank-Attributed Sums and Cross-Tank Overlap Removed are exposed explicitly alongside Unique Labor.
 *  - Running Time is kept strictly separate from Labor Time and Tank Lifecycle Duration.
 */

const { isTankTotalRunningPhaseCode } = require('./phase1-production-logic');
const canon = require('./canonical-fab-labor');

function createTankLaborRangeReport(pool, helpers = {}) {
  const nowIso = helpers.nowIso || (() => new Date().toISOString());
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

  const toMs = canon.toMs;

  function overlapMs(aStart, aEnd, bStart, bEnd) {
    const start = Math.max(aStart, bStart);
    const end = Math.min(aEnd, bEnd);
    return Math.max(0, end - start);
  }

  function formatXhYmFromMs(ms) {
    const totalMin = Math.round(Math.max(0, Number(ms) || 0) / 60000);
    return `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;
  }

  function roundHours2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function roundMoney(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  function ensureEmpBucket(map, empId, meta = {}) {
    const key = Number.isInteger(Number(empId)) && Number(empId) > 0 ? Number(empId) : String(empId);
    if (!map.has(key)) {
      map.set(key, {
        employee_id: Number.isInteger(Number(empId)) && Number(empId) > 0 ? Number(empId) : null,
        employee_code: meta.employee_code || null,
        employee_name: meta.employee_name || 'Unknown',
        fallbackRate: meta.fallbackRate != null ? Number(meta.fallbackRate) : 0,
        intervals: [],
        correctedItems: [],
      });
    } else {
      const b = map.get(key);
      if (!b.employee_code && meta.employee_code) b.employee_code = meta.employee_code;
      if ((!b.employee_name || b.employee_name === 'Unknown') && meta.employee_name) {
        b.employee_name = meta.employee_name;
      }
      if (!b.fallbackRate && meta.fallbackRate) b.fallbackRate = Number(meta.fallbackRate);
    }
    return map.get(key);
  }

  function summarizeEmployeeBucketMap(byEmployee) {
    let totalMs = 0;
    let totalCost = 0;
    for (const b of byEmployee.values()) {
      const s = canon.summarizeRateAndCost(b.intervals, b.correctedItems, b.fallbackRate);
      totalMs += s.totalMs;
      totalCost += s.estimated_cost;
    }
    return {
      laborMs: totalMs,
      laborCost: roundMoney(totalCost),
    };
  }

  function mergeEmpBucketInto(targetMap, sourceMap, tankLabel) {
    for (const [key, src] of sourceMap.entries()) {
      const dst = ensureEmpBucket(targetMap, key, src);
      for (const iv of src.intervals || []) {
        dst.intervals.push({
          start: iv.start,
          end: iv.end,
          hourly_rate: iv.hourly_rate != null ? Number(iv.hourly_rate) : src.fallbackRate,
        });
      }
      for (const ci of src.correctedItems || []) {
        dst.correctedItems.push(ci);
      }
      if (tankLabel) {
        if (!dst.tanks) dst.tanks = new Set();
        dst.tanks.add(tankLabel);
      }
    }
  }

  /**
   * Inclusive local calendar range -> UTC ISO bounds (same as startEndOfLocalDay).
   */
  function rangeBounds(startDate, endDate) {
    const startDay = parseLocalDate(String(startDate || '').trim());
    const endDay = parseLocalDate(String(endDate || '').trim());
    if (!startDay || !endDay) return null;
    if (endDay.getTime() < startDay.getTime()) return null;
    const start = new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate(), 0, 0, 0, 0);
    const end = new Date(endDay.getFullYear(), endDay.getMonth(), endDay.getDate(), 23, 59, 59, 999);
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
   * Canonical FAB running (deduplicated across Phase-Based & Simplified on the same piece)
   * + FAB labor (Phase-Based membership intervals; Simplified card-scoped fab_tank_workers),
   * both clipped to [rangeStart, rangeEnd] with pauses/downtimes excluded and historical rates preserved.
   */
  async function computeFabRangeForTank(tankId, bounds, closeMs) {
    const tid = Number(tankId);
    const { rows: sessions } = await pool.query(
      `SELECT ms.*, t.name AS team_name, t.barcode AS team_barcode
       FROM machine_sessions ms
       JOIN teams t ON t.id = ms.team_id
       WHERE ms.tank_id = $1
         AND ms.started_at <= $3::timestamptz
         AND COALESCE(ms.finished_at, ms.stopped_at, NOW()) >= $2::timestamptz
       ORDER BY ms.started_at ASC, ms.id ASC`,
      [tid, bounds.startIso, bounds.endIso]
    );

    if (!sessions.length) {
      return { runningMs: 0, laborMs: 0, laborCost: 0, byEmployee: new Map() };
    }

    const ctx = await canon.preloadSessionLaborContext(pool, sessions);
    const runningIntervalsByPiece = new Map();
    const byEmployee = new Map();
    const pendingCorrectionItems = [];

    for (const row of sessions) {
      const code = String(row.activity_code || '').trim().toUpperCase();
      if (!isProductionPhaseCode(code)) continue;
      const sid = Number(row.id);
      const pauses = ctx.pausesMap.get(sid) || [];
      const downtimes = canon.filterDowntimesForSession(row, ctx.downtimesByTank.get(tid) || []);
      const segs = canon.computeSessionActiveSegments(row, {
        pauses,
        downtimes,
        closeMs,
        clipStartMs: bounds.startMs,
        clipEndMs: bounds.endMs,
      });

      if (isTankTotalRunningPhaseCode(code) && segs.activeIntervals.length) {
        const pieceNum = Number(row.piece_number) || 1;
        if (!runningIntervalsByPiece.has(pieceNum)) runningIntervalsByPiece.set(pieceNum, []);
        for (const iv of segs.activeIntervals) {
          runningIntervalsByPiece.get(pieceNum).push(iv);
        }
      }

      const workerIvs = canon.computeWorkerSessionIntervals(row, segs, ctx, { closeMs });
      for (const w of workerIvs) {
        const fullMs = w.fullMs != null ? w.fullMs : canon.mergeIntervalsMs(w.fullIntervals);
        const clippedMs = w.clippedMs != null ? w.clippedMs : canon.mergeIntervalsMs(w.clippedIntervals);
        if (fullMs <= 0 || clippedMs <= 0) continue;
        const entry = ensureEmpBucket(byEmployee, w.employee_id, {
          employee_code: w.employee_code,
          employee_name: w.employee_name,
          fallbackRate: w.hourly_rate,
        });
        pendingCorrectionItems.push({
          entry,
          employee_id: w.employee_id,
          session_id: sid,
          fullMs,
          clippedMs,
          clippedIntervals: w.clippedIntervals,
          hourly_rate: w.hourly_rate,
        });
      }
    }

    // Deduplicate running time across workflows/sessions on the SAME piece (preserving multi-piece concurrency).
    let runningMs = 0;
    for (const ivs of runningIntervalsByPiece.values()) {
      runningMs += canon.mergeIntervalsMs(ivs);
    }

    // Apply labor_hour_corrections cleanly.
    let corrMap = new Map();
    try {
      const keys = pendingCorrectionItems.map((it) => ({
        source_kind: SOURCE_KINDS.FAB_SESSION_EMPLOYEE,
        source_id: it.session_id,
        employee_id: it.employee_id,
      }));
      if (keys.length) corrMap = await laborHourCorrection.getLatestCorrectionsMap(keys);
    } catch (_err) {
      /* optional */
    }

    for (const it of pendingCorrectionItems) {
      const corr = corrMap.get(
        correctionKey(SOURCE_KINDS.FAB_SESSION_EMPLOYEE, it.session_id, it.employee_id)
      );
      if (corr) {
        const adjMs = laborHourCorrection.effectiveClippedMs(it.fullMs, it.clippedMs, corr);
        const alloc = canon.allocateCorrectedIntervals(
          it.clippedIntervals,
          adjMs,
          it.hourly_rate
        );
        for (const iv of alloc.intervals) it.entry.intervals.push(iv);
        if (alloc.extraFlatItem) it.entry.correctedItems.push(alloc.extraFlatItem);
      } else {
        for (const iv of it.clippedIntervals) {
          it.entry.intervals.push({
            start: iv.start,
            end: iv.end,
            hourly_rate: iv.hourly_rate != null ? iv.hourly_rate : it.hourly_rate,
          });
        }
      }
    }

    const { laborMs, laborCost } = summarizeEmployeeBucketMap(byEmployee);
    return { runningMs, laborMs, laborCost, byEmployee };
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
      `SELECT s.stage, s.status, s.ended_at, p.id AS participant_id, p.employee_id, p.joined_at, p.left_at,
              NULL::numeric AS recorded_rate,
              e.code AS employee_code, e.name AS employee_name, e.hourly_rate AS live_rate
       FROM stage_labor_sessions s
       JOIN stage_labor_participants p ON p.session_id = s.id
       LEFT JOIN employees e ON e.id = p.employee_id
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
      const rate = roundMoney(
        row.recorded_rate != null ? row.recorded_rate : row.live_rate != null ? row.live_rate : 0
      );
      const entry = ensureEmpBucket(byEmployee, row.employee_id, {
        employee_code: row.employee_code,
        employee_name: row.employee_name,
        fallbackRate: rate,
      });
      const corr =
        row.participant_id != null
          ? corrMap.get(
              correctionKey(SOURCE_KINDS.ASSEMBLY_PARTICIPANT, row.participant_id, row.employee_id)
            )
          : null;
      if (corr) {
        const adjMs = laborHourCorrection.effectiveClippedMs(
          leaveMs - joinMs,
          laborEnd - laborStart,
          corr
        );
        const alloc = canon.allocateCorrectedIntervals(
          [{ start: laborStart, end: laborEnd, hourly_rate: rate }],
          adjMs,
          rate
        );
        for (const iv of alloc.intervals) entry.intervals.push(iv);
        if (alloc.extraFlatItem) entry.correctedItems.push(alloc.extraFlatItem);
      } else {
        entry.intervals.push({ start: laborStart, end: laborEnd, hourly_rate: rate });
      }
    }
    const { laborMs, laborCost } = summarizeEmployeeBucketMap(byEmployee);
    return { runningMs, laborMs, laborCost, byEmployee };
  }

  /**
   * Dome + Bulkhead manufacturing (session wall-clock + participant labor),
   * linked through install/assignment history (any status), clipped to range.
   */
  async function computeDomeShopRangeForTank(tankId, bounds, closeMs) {
    const tid = Number(tankId);
    let domeRunningMs = 0;
    let domeLaborMs = 0;
    let domeLaborCost = 0;
    let bulkheadRunningMs = 0;
    let bulkheadLaborMs = 0;
    let bulkheadLaborCost = 0;
    const byEmployee = new Map();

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
          const end = s.status === 'active' ? closeMs : toMs(s.ended_at) || closeMs;
          if (start == null || end == null || end <= start) continue;
          domeRunningMs += overlapMs(start, end, bounds.startMs, bounds.endMs);
        }
        const { rows: parts } = await pool.query(
          `SELECT p.id AS participant_id, p.employee_id, p.employee_code, p.employee_name,
                  p.hourly_rate AS recorded_rate, p.joined_at, p.left_at, s.status, s.ended_at,
                  e.hourly_rate AS live_rate
           FROM dome_labor_participants p
           JOIN dome_labor_sessions s ON s.id = p.session_id
           LEFT JOIN employees e ON e.id = p.employee_id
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
          const clippedStart = Math.max(join, bounds.startMs);
          const clippedEnd = Math.min(leave, bounds.endMs, closeMs);
          if (clippedEnd <= clippedStart) continue;
          const key = p.employee_id != null ? Number(p.employee_id) : `anon:${p.joined_at}`;
          const rate = roundMoney(
            p.recorded_rate != null ? p.recorded_rate : p.live_rate != null ? p.live_rate : 0
          );
          const entry = ensureEmpBucket(byEmp, key, {
            employee_code: p.employee_code,
            employee_name: p.employee_name,
            fallbackRate: rate,
          });
          const corr =
            p.participant_id != null && p.employee_id != null
              ? domeCorr.get(
                  correctionKey(SOURCE_KINDS.DOME_PARTICIPANT, p.participant_id, p.employee_id)
                )
              : null;
          if (corr) {
            const adjMs = laborHourCorrection.effectiveClippedMs(
              leave - join,
              clippedEnd - clippedStart,
              corr
            );
            const alloc = canon.allocateCorrectedIntervals(
              [{ start: clippedStart, end: clippedEnd, hourly_rate: rate }],
              adjMs,
              rate
            );
            for (const iv of alloc.intervals) entry.intervals.push(iv);
            if (alloc.extraFlatItem) entry.correctedItems.push(alloc.extraFlatItem);
          } else {
            entry.intervals.push({ start: clippedStart, end: clippedEnd, hourly_rate: rate });
          }
        }
        const ds = summarizeEmployeeBucketMap(byEmp);
        domeLaborMs = ds.laborMs;
        domeLaborCost = ds.laborCost;
        mergeEmpBucketInto(byEmployee, byEmp, null);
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
          const end = s.status === 'active' ? closeMs : toMs(s.ended_at) || closeMs;
          if (start == null || end == null || end <= start) continue;
          bulkheadRunningMs += overlapMs(start, end, bounds.startMs, bounds.endMs);
        }
        const { rows: parts } = await pool.query(
          `SELECT p.id AS participant_id, p.employee_id, p.employee_code, p.employee_name,
                  p.hourly_rate AS recorded_rate, p.joined_at, p.left_at, s.status, s.ended_at,
                  e.hourly_rate AS live_rate
           FROM bulkhead_labor_participants p
           JOIN bulkhead_labor_sessions s ON s.id = p.session_id
           LEFT JOIN employees e ON e.id = p.employee_id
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
          const clippedStart = Math.max(join, bounds.startMs);
          const clippedEnd = Math.min(leave, bounds.endMs, closeMs);
          if (clippedEnd <= clippedStart) continue;
          const key = p.employee_id != null ? Number(p.employee_id) : `anon:${p.joined_at}`;
          const rate = roundMoney(
            p.recorded_rate != null ? p.recorded_rate : p.live_rate != null ? p.live_rate : 0
          );
          const entry = ensureEmpBucket(byEmp, key, {
            employee_code: p.employee_code,
            employee_name: p.employee_name,
            fallbackRate: rate,
          });
          const corr =
            p.participant_id != null && p.employee_id != null
              ? bhCorr.get(
                  correctionKey(SOURCE_KINDS.BULKHEAD_PARTICIPANT, p.participant_id, p.employee_id)
                )
              : null;
          if (corr) {
            const adjMs = laborHourCorrection.effectiveClippedMs(
              leave - join,
              clippedEnd - clippedStart,
              corr
            );
            const alloc = canon.allocateCorrectedIntervals(
              [{ start: clippedStart, end: clippedEnd, hourly_rate: rate }],
              adjMs,
              rate
            );
            for (const iv of alloc.intervals) entry.intervals.push(iv);
            if (alloc.extraFlatItem) entry.correctedItems.push(alloc.extraFlatItem);
          } else {
            entry.intervals.push({ start: clippedStart, end: clippedEnd, hourly_rate: rate });
          }
        }
        const bs = summarizeEmployeeBucketMap(byEmp);
        bulkheadLaborMs = bs.laborMs;
        bulkheadLaborCost = bs.laborCost;
        mergeEmpBucketInto(byEmployee, byEmp, null);
      }
    } catch (_err) {
      /* bulkhead tables may be absent */
    }

    const totalSum = summarizeEmployeeBucketMap(byEmployee);
    return {
      runningMs: domeRunningMs + bulkheadRunningMs,
      laborMs: domeLaborMs + bulkheadLaborMs,
      laborCost: roundMoney(domeLaborCost + bulkheadLaborCost),
      uniqueLaborMs: totalSum.laborMs,
      uniqueLaborCost: totalSum.laborCost,
      domeLaborMs,
      bulkheadLaborMs,
      byEmployee,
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
    let attributedTotalLaborMs = 0;
    let attributedTotalLaborCost = 0;
    let attributedFabLaborMs = 0;
    let attributedFabLaborCost = 0;
    let attributedAssemblyLaborMs = 0;
    let attributedAssemblyLaborCost = 0;
    let attributedDomeShopLaborMs = 0;
    let attributedDomeShopLaborCost = 0;
    let totalDomeCreateLaborMs = 0;
    let totalBulkheadLaborMs = 0;

    // Cross-tank employee interval pools (merged per employee across all tanks so overlapping
    // assignments on multiple tanks are counted ONCE in GRAND TOTAL & unique labor cost).
    const globalFabEmp = new Map();
    const globalAsmEmp = new Map();
    const globalDomeEmp = new Map();
    const globalAllEmp = new Map();
    const attributedByEmp = new Map();

    for (const tankRow of tankRows) {
      const fab = await computeFabRangeForTank(tankRow.id, bounds, closeMs);
      const asm = await computeAssemblyRangeForTank(tankRow, bounds, closeMs);
      const domeShop = await computeDomeShopRangeForTank(tankRow.id, bounds, closeMs);

      const runningMs = fab.runningMs + asm.runningMs + domeShop.runningMs;
      const laborMs = fab.laborMs + asm.laborMs + domeShop.laborMs;
      const laborCost = roundMoney(fab.laborCost + asm.laborCost + domeShop.laborCost);
      const domeCreateMs = Math.max(0, Number(domeShop.domeLaborMs) || 0);
      const bulkheadLaborMs = Math.max(0, Number(domeShop.bulkheadLaborMs) || 0);

      totalRunningMs += runningMs;
      attributedTotalLaborMs += laborMs;
      attributedTotalLaborCost = roundMoney(attributedTotalLaborCost + laborCost);
      attributedFabLaborMs += fab.laborMs;
      attributedFabLaborCost = roundMoney(attributedFabLaborCost + fab.laborCost);
      attributedAssemblyLaborMs += asm.laborMs;
      attributedAssemblyLaborCost = roundMoney(attributedAssemblyLaborCost + asm.laborCost);
      attributedDomeShopLaborMs += domeShop.laborMs;
      attributedDomeShopLaborCost = roundMoney(attributedDomeShopLaborCost + domeShop.laborCost);
      totalDomeCreateLaborMs += domeCreateMs;
      totalBulkheadLaborMs += bulkheadLaborMs;

      mergeEmpBucketInto(globalFabEmp, fab.byEmployee, tankRow.tank_number);
      mergeEmpBucketInto(globalAsmEmp, asm.byEmployee, tankRow.tank_number);
      mergeEmpBucketInto(globalDomeEmp, domeShop.byEmployee, tankRow.tank_number);
      mergeEmpBucketInto(globalAllEmp, fab.byEmployee, tankRow.tank_number);
      mergeEmpBucketInto(globalAllEmp, asm.byEmployee, tankRow.tank_number);
      mergeEmpBucketInto(globalAllEmp, domeShop.byEmployee, tankRow.tank_number);

      // Track tank-attributed sums per employee too for diagnostics.
      for (const map of [fab.byEmployee, asm.byEmployee, domeShop.byEmployee]) {
        const s = map;
        for (const [key, b] of s.entries()) {
          const sum = canon.summarizeRateAndCost(b.intervals, b.correctedItems, b.fallbackRate);
          const cur = attributedByEmp.get(key) || { ms: 0, cost: 0 };
          cur.ms += sum.totalMs;
          cur.cost = roundMoney(cur.cost + sum.estimated_cost);
          attributedByEmp.set(key, cur);
        }
      }

      tanks.push({
        tank_id: Number(tankRow.id),
        tank_number: tankRow.tank_number,
        total_running_ms: runningMs,
        total_running_hours: roundHours2(runningMs / 3600000),
        total_running_display: formatXhYmFromMs(runningMs),
        // Per-tank rows carry Tank-Attributed Labor (exact distribution across overlapping tanks
        // cannot be guessed from assignment timestamps alone).
        labor_basis: 'tank_attributed',
        total_labor_ms: laborMs,
        total_labor_hours: roundHours2(laborMs / 3600000),
        total_labor_display: formatXhYmFromMs(laborMs),
        total_labor_cost: laborCost,
        fab_running_ms: fab.runningMs,
        fab_running_display: formatXhYmFromMs(fab.runningMs),
        fab_labor_ms: fab.laborMs,
        fab_labor_hours: roundHours2(fab.laborMs / 3600000),
        fab_labor_display: formatXhYmFromMs(fab.laborMs),
        fab_labor_cost: fab.laborCost,
        assembly_running_ms: asm.runningMs,
        assembly_running_display: formatXhYmFromMs(asm.runningMs),
        assembly_labor_ms: asm.laborMs,
        assembly_labor_hours: roundHours2(asm.laborMs / 3600000),
        assembly_labor_display: formatXhYmFromMs(asm.laborMs),
        assembly_labor_cost: asm.laborCost,
        dome_shop_running_ms: domeShop.runningMs,
        dome_shop_running_display: formatXhYmFromMs(domeShop.runningMs),
        dome_shop_labor_ms: domeShop.laborMs,
        dome_shop_labor_hours: roundHours2(domeShop.laborMs / 3600000),
        dome_shop_labor_display: formatXhYmFromMs(domeShop.laborMs),
        dome_shop_labor_cost: domeShop.laborCost,
        dome_create_labor_ms: domeCreateMs,
        dome_create_labor_display: formatXhYmFromMs(domeCreateMs),
        bulkhead_labor_ms: bulkheadLaborMs,
        bulkhead_labor_display: formatXhYmFromMs(bulkheadLaborMs),
        department_total_display: formatXhYmFromMs(laborMs),
      });
    }

    const uniqueFab = summarizeEmployeeBucketMap(globalFabEmp);
    const uniqueAsm = summarizeEmployeeBucketMap(globalAsmEmp);
    const uniqueDome = summarizeEmployeeBucketMap(globalDomeEmp);
    const uniqueAll = summarizeEmployeeBucketMap(globalAllEmp);

    const employees = [];
    for (const [key, b] of globalAllEmp.entries()) {
      const s = canon.summarizeRateAndCost(b.intervals, b.correctedItems, b.fallbackRate);
      const attr = attributedByEmp.get(key) || { ms: s.totalMs, cost: s.estimated_cost };
      employees.push({
        employee_id: b.employee_id,
        employee_code: b.employee_code || null,
        employee_name: b.employee_name || 'Unknown',
        unique_labor_ms: s.totalMs,
        unique_labor_hours: roundHours2(s.totalMs / 3600000),
        unique_labor_display: formatXhYmFromMs(s.totalMs),
        estimated_cost: roundMoney(s.estimated_cost),
        effective_hourly_rate: s.hourly_rate,
        tank_attributed_ms: attr.ms,
        tank_attributed_display: formatXhYmFromMs(attr.ms),
        tank_attributed_cost: roundMoney(attr.cost),
        cross_tank_overlap_removed_ms: Math.max(0, attr.ms - s.totalMs),
        tanks: b.tanks ? [...b.tanks].sort() : [],
        tank_count: b.tanks ? b.tanks.size : 0,
      });
    }
    employees.sort((a, b) => String(a.employee_name || '').localeCompare(String(b.employee_name || '')));

    const overlapRemovedMs = Math.max(0, attributedTotalLaborMs - uniqueAll.laborMs);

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
        employees,
        totals: {
          // Cross-Tank Unique Employee Labor (GRAND TOTAL — never double-counts concurrent tank assignments).
          total_running_ms: totalRunningMs,
          total_running_hours: roundHours2(totalRunningMs / 3600000),
          total_running_display: formatXhYmFromMs(totalRunningMs),

          total_labor_ms: uniqueAll.laborMs,
          total_labor_hours: roundHours2(uniqueAll.laborMs / 3600000),
          total_labor_display: formatXhYmFromMs(uniqueAll.laborMs),
          total_labor_cost: uniqueAll.laborCost,

          unique_labor_ms: uniqueAll.laborMs,
          unique_labor_hours: roundHours2(uniqueAll.laborMs / 3600000),
          unique_labor_display: formatXhYmFromMs(uniqueAll.laborMs),
          unique_labor_cost: uniqueAll.laborCost,

          fab_labor_ms: uniqueFab.laborMs,
          fab_labor_hours: roundHours2(uniqueFab.laborMs / 3600000),
          fab_labor_display: formatXhYmFromMs(uniqueFab.laborMs),
          fab_labor_cost: uniqueFab.laborCost,

          assembly_labor_ms: uniqueAsm.laborMs,
          assembly_labor_hours: roundHours2(uniqueAsm.laborMs / 3600000),
          assembly_labor_display: formatXhYmFromMs(uniqueAsm.laborMs),
          assembly_labor_cost: uniqueAsm.laborCost,

          dome_shop_labor_ms: uniqueDome.laborMs,
          dome_shop_labor_hours: roundHours2(uniqueDome.laborMs / 3600000),
          dome_shop_labor_display: formatXhYmFromMs(uniqueDome.laborMs),
          dome_shop_labor_cost: uniqueDome.laborCost,

          department_total_display: formatXhYmFromMs(uniqueAll.laborMs),

          dome_create_labor_ms: totalDomeCreateLaborMs,
          dome_create_labor_display: formatXhYmFromMs(totalDomeCreateLaborMs),
          bulkhead_labor_ms: totalBulkheadLaborMs,
          bulkhead_labor_display: formatXhYmFromMs(totalBulkheadLaborMs),

          // Tank-Attributed Sums (exposed explicitly & kept separate from Unique Employee Labor).
          tank_attributed_fab_labor_ms: attributedFabLaborMs,
          tank_attributed_fab_labor_hours: roundHours2(attributedFabLaborMs / 3600000),
          tank_attributed_fab_labor_display: formatXhYmFromMs(attributedFabLaborMs),
          tank_attributed_fab_labor_cost: attributedFabLaborCost,

          tank_attributed_assembly_labor_ms: attributedAssemblyLaborMs,
          tank_attributed_assembly_labor_hours: roundHours2(attributedAssemblyLaborMs / 3600000),
          tank_attributed_assembly_labor_display: formatXhYmFromMs(attributedAssemblyLaborMs),
          tank_attributed_assembly_labor_cost: attributedAssemblyLaborCost,

          tank_attributed_dome_shop_labor_ms: attributedDomeShopLaborMs,
          tank_attributed_dome_shop_labor_hours: roundHours2(attributedDomeShopLaborMs / 3600000),
          tank_attributed_dome_shop_labor_display: formatXhYmFromMs(attributedDomeShopLaborMs),
          tank_attributed_dome_shop_labor_cost: attributedDomeShopLaborCost,

          tank_attributed_total_labor_ms: attributedTotalLaborMs,
          tank_attributed_total_labor_hours: roundHours2(attributedTotalLaborMs / 3600000),
          tank_attributed_total_labor_display: formatXhYmFromMs(attributedTotalLaborMs),
          tank_attributed_total_labor_cost: attributedTotalLaborCost,

          cross_tank_overlap_removed_ms: overlapRemovedMs,
          cross_tank_overlap_removed_display: formatXhYmFromMs(overlapRemovedMs),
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
      'Labor Cost',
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
          r.total_labor_cost != null ? `$${Number(r.total_labor_cost).toFixed(2)}` : '$0.00',
        ]
          .map(csvCell)
          .join(',')
      );
    }
    if ((Number(totals.cross_tank_overlap_removed_ms) || 0) > 0) {
      lines.push(
        [
          'TANK-ATTRIBUTED SUM (un-deduplicated)',
          totals.total_running_display || '0h 0m',
          totals.tank_attributed_fab_labor_display || '0h 0m',
          totals.tank_attributed_assembly_labor_display || '0h 0m',
          totals.tank_attributed_dome_shop_labor_display || '0h 0m',
          totals.tank_attributed_total_labor_display || '0h 0m',
          totals.tank_attributed_total_labor_cost != null
            ? `$${Number(totals.tank_attributed_total_labor_cost).toFixed(2)}`
            : '$0.00',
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
        totals.unique_labor_cost != null
          ? `$${Number(totals.unique_labor_cost).toFixed(2)}`
          : totals.total_labor_cost != null
            ? `$${Number(totals.total_labor_cost).toFixed(2)}`
            : '$0.00',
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
