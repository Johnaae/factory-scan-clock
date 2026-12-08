'use strict';

/**
 * Canonical FAB Labor & Interval Engine.
 *
 * Single source of truth for:
 *  - Workflow classification (Phase-Based vs Simplified Fabrication)
 *  - Pause & downtime interval subtraction (without rewriting machine_sessions.started_at
 *    and without double-subtracting legacy resumed_at downtime)
 *  - Per-session worker attribution (card-scoped fab_tank_workers for Simplified;
 *    individual disjoint employee_team_memberships intervals for Phase-Based)
 *  - Cross-tank interval merging (Unique Employee Labor) and historical hourly-rate costing
 */

const fabCompatMod = require('./fab-workflow-compat');
const { isInternalFabTeamBarcode } = fabCompatMod;
const { createLaborHourCorrection, SOURCE_KINDS, correctionKey } = require('./labor-hour-correction');

const FAB_WORKFLOW = {
  PHASE: 'phase',
  SIMPLIFIED: 'simplified',
};

const CARRY_OVER_ASSIGNED_BY = fabCompatMod.CARRY_OVER_SOURCE || 'fab_end_shift';
const compatCache = new WeakMap();

function getCompat(pool) {
  if (!pool || typeof pool !== 'object') {
    return fabCompatMod.createFabWorkflowCompat(pool);
  }
  let c = compatCache.get(pool);
  if (!c) {
    c = fabCompatMod.createFabWorkflowCompat(pool);
    compatCache.set(pool, c);
  }
  return c;
}

function toMs(val) {
  if (val == null || val === '') return null;
  if (val instanceof Date) {
    const t = val.getTime();
    return Number.isNaN(t) ? null : t;
  }
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  const t = new Date(val).getTime();
  return Number.isNaN(t) ? null : t;
}

function roundHours2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function roundMoney(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function overlapMs(aStart, aEnd, bStart, bEnd) {
  const s = Math.max(aStart, bStart);
  const e = Math.min(aEnd, bEnd);
  return Math.max(0, e - s);
}

function sessionWorkflowKind(row) {
  if (!row) return FAB_WORKFLOW.PHASE;
  if (isInternalFabTeamBarcode(row.team_barcode)) return FAB_WORKFLOW.SIMPLIFIED;
  if (String(row.activity_code || '').trim().toUpperCase() === 'FAB_PRODUCTION') {
    return FAB_WORKFLOW.SIMPLIFIED;
  }
  return FAB_WORKFLOW.PHASE;
}

function sessionEndMs(row, closeMs = Date.now()) {
  if (!row) return null;
  const st = String(row.status || '').toLowerCase();
  if (row.finished_at) return toMs(row.finished_at);
  if (st === 'stopped' && row.stopped_at) return toMs(row.stopped_at);
  if (st === 'running') return closeMs;
  return toMs(row.stopped_at) || toMs(row.finished_at) || closeMs;
}

function sessionEndIso(row, closeMs = Date.now()) {
  const ms = sessionEndMs(row, closeMs);
  return ms != null ? new Date(ms).toISOString() : new Date(closeMs).toISOString();
}

function deduplicateFlatSpans(items) {
  const unanchored = [];
  const anchored = [];
  for (const c of items || []) {
    const rawDur = c.duration_ms != null ? c.duration_ms : c.flat_ms != null ? c.flat_ms : c.ms;
    const dur = Math.max(0, Number(rawDur) || 0);
    if (dur <= 0) continue;
    const ss = Number(c.spanStart);
    const se = Number(c.spanEnd);
    const item = {
      ...c,
      duration_ms: dur,
      spanStart: Number.isFinite(ss) ? ss : null,
      spanEnd: Number.isFinite(se) ? se : null,
    };
    if (item.spanStart != null && item.spanEnd != null && item.spanEnd > item.spanStart) {
      anchored.push(item);
    } else {
      unanchored.push(item);
    }
  }
  if (!anchored.length) return unanchored;
  anchored.sort((a, b) => a.spanStart - b.spanStart || a.spanEnd - b.spanEnd);
  const clusters = [];
  for (const item of anchored) {
    const last = clusters[clusters.length - 1];
    if (last && item.spanStart < last.spanEnd) {
      last.spanEnd = Math.max(last.spanEnd, item.spanEnd);
      if (item.duration_ms > last.best.duration_ms) {
        last.best = item;
      }
    } else {
      clusters.push({ spanStart: item.spanStart, spanEnd: item.spanEnd, best: item });
    }
  }
  return [...unanchored, ...clusters.map((cl) => cl.best)];
}

function mergeIntervalList(intervals) {
  const list = intervals || [];
  const flats = deduplicateFlatSpans(
    list.filter((iv) => iv && Number.isFinite(iv.flat_ms) && iv.flat_ms > 0)
  );
  const sorted = list
    .filter(
      (iv) =>
        iv &&
        !Number.isFinite(iv.flat_ms) &&
        Number.isFinite(iv.start) &&
        Number.isFinite(iv.end) &&
        iv.end > iv.start
    )
    .map((iv) => ({ ...iv, start: Number(iv.start), end: Number(iv.end) }))
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const out = flats.map((iv) => ({
    ...iv,
    start: null,
    end: null,
    flat_ms: Number(iv.duration_ms),
    source: iv.source || 'corrected',
  }));

  if (!sorted.length) return out;
  let cur = { ...sorted[0] };
  for (let i = 1; i < sorted.length; i += 1) {
    const iv = sorted[i];
    if (iv.start <= cur.end) {
      cur.end = Math.max(cur.end, iv.end);
      if (iv.source && cur.source && iv.source !== cur.source) cur.source = 'merged';
      else if (iv.source && !cur.source) cur.source = iv.source;
    } else {
      out.push(cur);
      cur = { ...iv };
    }
  }
  out.push(cur);
  return out;
}

function mergeIntervalsMs(intervals) {
  const list = intervals || [];
  let flat = 0;
  for (const f of deduplicateFlatSpans(
    list.filter((iv) => iv && Number.isFinite(iv.flat_ms) && iv.flat_ms > 0)
  )) {
    flat += Number(f.duration_ms) || 0;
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
    .map((iv) => ({ start: Number(iv.start), end: Number(iv.end) }))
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

function normalizeSpans(spans) {
  const sorted = (spans || [])
    .filter((iv) => iv && Number.isFinite(iv.start) && Number.isFinite(iv.end) && iv.end > iv.start)
    .map((iv) => ({ start: Number(iv.start), end: Number(iv.end) }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  if (!sorted.length) return [];
  const merged = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i += 1) {
    const last = merged[merged.length - 1];
    if (sorted[i].start <= last.end) {
      last.end = Math.max(last.end, sorted[i].end);
    } else {
      merged.push({ ...sorted[i] });
    }
  }
  return merged;
}

/**
 * Subtract excludeIntervals from baseIntervals without modifying base metadata.
 * Merged excludeIntervals guarantee zero double-subtraction.
 */
function subtractIntervals(baseIntervals, excludeIntervals) {
  const base = (baseIntervals || []).filter(
    (iv) => iv && Number.isFinite(iv.start) && Number.isFinite(iv.end) && iv.end > iv.start
  );
  if (!base.length) return [];
  const excludes = normalizeSpans(excludeIntervals);
  if (!excludes.length) return base.map((iv) => ({ ...iv }));

  const result = [];
  for (const b of base) {
    let cursor = Number(b.start);
    const bEnd = Number(b.end);
    for (const ex of excludes) {
      if (ex.end <= cursor) continue;
      if (ex.start >= bEnd) break;
      if (ex.start > cursor) {
        result.push({ ...b, start: cursor, end: Math.min(bEnd, ex.start) });
      }
      cursor = Math.max(cursor, ex.end);
      if (cursor >= bEnd) break;
    }
    if (cursor < bEnd) {
      result.push({ ...b, start: cursor, end: bEnd });
    }
  }
  return result;
}

function clipIntervals(intervals, clipStartMs, clipEndMs) {
  const cs = clipStartMs != null ? Number(clipStartMs) : -Infinity;
  const ce = clipEndMs != null ? Number(clipEndMs) : Infinity;
  const out = [];
  for (const iv of intervals || []) {
    if (!iv || !Number.isFinite(iv.start) || !Number.isFinite(iv.end)) continue;
    const s = Math.max(Number(iv.start), cs);
    const e = Math.min(Number(iv.end), ce);
    if (e > s) out.push({ ...iv, start: s, end: e });
  }
  return out;
}

function intersectIntervalLists(listA, listB) {
  const out = [];
  for (const a of listA || []) {
    if (!a || !Number.isFinite(a.start) || !Number.isFinite(a.end) || a.end <= a.start) continue;
    for (const b of listB || []) {
      if (!b || !Number.isFinite(b.start) || !Number.isFinite(b.end) || b.end <= b.start) continue;
      const s = Math.max(Number(a.start), Number(b.start));
      const e = Math.min(Number(a.end), Number(b.end));
      if (e > s) {
        out.push({ ...a, ...b, start: s, end: e });
      }
    }
  }
  return out;
}

/**
 * Allocate a corrected labor duration against a record's original active intervals so
 * downward / equal corrections remain timestamp-anchored (preventing double-counting
 * across concurrent sessions/tanks), while any upward delta carries its overlap span.
 */
function allocateCorrectedIntervals(origIntervals, targetDurationMs, fallbackRate = 0, meta = {}) {
  const fb = Number.isFinite(Number(fallbackRate)) ? Number(fallbackRate) : 0;
  const target = Math.max(0, Number(targetDurationMs) || 0);
  const valid = (origIntervals || [])
    .filter(
      (iv) =>
        iv &&
        !Number.isFinite(iv.flat_ms) &&
        Number.isFinite(iv.start) &&
        Number.isFinite(iv.end) &&
        iv.end > iv.start
    )
    .map((iv) => ({
      start: Number(iv.start),
      end: Number(iv.end),
      session_id: Number(iv.session_id) || 0,
      hourly_rate:
        iv.hourly_rate != null && Number.isFinite(Number(iv.hourly_rate))
          ? Number(iv.hourly_rate)
          : fb,
    }));
  if (target <= 0) {
    return { intervals: [], extraFlatItem: null };
  }
  if (!valid.length) {
    return {
      intervals: [],
      extraFlatItem: { duration_ms: target, hourly_rate: fb },
    };
  }

  // Collapse any duplicate intervals inside the same record cleanly preserving rate boundaries.
  const boundsSet = new Set();
  for (const iv of valid) {
    boundsSet.add(iv.start);
    boundsSet.add(iv.end);
  }
  const bounds = [...boundsSet].sort((a, b) => a - b);
  const spans = [];
  for (let i = 0; i < bounds.length - 1; i += 1) {
    const t0 = bounds[i];
    const t1 = bounds[i + 1];
    if (t1 <= t0) continue;
    const cov = valid.find((iv) => iv.start <= t0 && iv.end >= t1);
    if (!cov) continue;
    spans.push({
      ...meta,
      start: t0,
      end: t1,
      hourly_rate: cov.hourly_rate,
    });
  }

  const origMs = spans.reduce((s, sp) => s + (sp.end - sp.start), 0);
  if (target <= origMs) {
    const allocated = [];
    let rem = target;
    for (const sp of spans) {
      if (rem <= 0) break;
      const len = sp.end - sp.start;
      const take = Math.min(len, rem);
      if (take > 0) {
        allocated.push({ ...sp, end: sp.start + take });
        rem -= take;
      }
    }
    return { intervals: allocated, extraFlatItem: null };
  }

  const lastRate = spans.length ? spans[spans.length - 1].hourly_rate : fb;
  const spanStart = spans[0].start;
  const spanEnd = spans[spans.length - 1].end;
  return {
    intervals: spans,
    extraFlatItem: {
      duration_ms: target - origMs,
      hourly_rate: lastRate,
      spanStart,
      spanEnd,
    },
  };
}

/**
 * Piecewise timeline sweep across sorted intervals with historical hourly rates.
 * Overlapping intervals never double-bill hours or cost.
 * Corrected items (flat duration_ms + historical rate) are deduplicated across overlapping
 * upward spans and added on top.
 */
function summarizeRateAndCost(intervals, correctedItems, fallbackRate = 0) {
  const fb = Number.isFinite(Number(fallbackRate)) ? Number(fallbackRate) : 0;
  const validIvs = (intervals || [])
    .filter(
      (iv) =>
        iv &&
        !Number.isFinite(iv.flat_ms) &&
        Number.isFinite(iv.start) &&
        Number.isFinite(iv.end) &&
        iv.end > iv.start
    )
    .map((iv) => ({
      start: Number(iv.start),
      end: Number(iv.end),
      session_id: Number(iv.session_id) || 0,
      has_recorded_rate: iv.hourly_rate != null && Number.isFinite(Number(iv.hourly_rate)),
      rate:
        iv.hourly_rate != null && Number.isFinite(Number(iv.hourly_rate))
          ? Number(iv.hourly_rate)
          : fb,
    }))
    .sort(
      (a, b) =>
        a.start - b.start ||
        (b.has_recorded_rate ? 1 : 0) - (a.has_recorded_rate ? 1 : 0) ||
        a.session_id - b.session_id ||
        a.end - b.end
    );

  const validCorr = deduplicateFlatSpans([
    ...(correctedItems || []),
    ...(intervals || [])
      .filter((iv) => iv && Number.isFinite(iv.flat_ms) && iv.flat_ms > 0)
      .map((iv) => ({
        duration_ms: iv.flat_ms,
        hourly_rate: iv.hourly_rate,
        spanStart: iv.spanStart,
        spanEnd: iv.spanEnd,
      })),
  ]).map((c) => {
    const rawDur = c.duration_ms != null ? c.duration_ms : c.ms;
    return {
      duration_ms: Math.max(0, Number(rawDur) || 0),
      rate: c.hourly_rate != null && Number.isFinite(Number(c.hourly_rate)) ? Number(c.hourly_rate) : fb,
    };
  });

  let totalMs = 0;
  let rawCost = 0;
  const ratesUsed = new Set();

  if (validIvs.length) {
    const boundsSet = new Set();
    for (const iv of validIvs) {
      boundsSet.add(iv.start);
      boundsSet.add(iv.end);
    }
    const bounds = [...boundsSet].sort((a, b) => a - b);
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

  const estimated_cost = roundMoney(rawCost);
  let hourly_rate = fb;
  if (ratesUsed.size === 1) {
    hourly_rate = [...ratesUsed][0];
  } else if (ratesUsed.size > 1 && totalMs > 0) {
    hourly_rate = roundMoney(rawCost / (totalMs / 3600000));
  }
  return {
    totalMs,
    hourly_rate,
    estimated_cost,
    effectiveRate: hourly_rate,
    cost: estimated_cost,
  };
}

/**
 * Batch-load machine_session_pauses for sessionIds (safe when table is absent).
 */
async function loadSessionPausesMap(pool, sessionIds) {
  const map = new Map();
  const ids = [
    ...new Set((sessionIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0)),
  ];
  if (!ids.length) return map;
  const res = await getCompat(pool).optionalQuery(
    pool,
    `SELECT id, session_id, pause_reason, started_at, ended_at, duration_ms
     FROM machine_session_pauses
     WHERE session_id = ANY($1::bigint[])
     ORDER BY started_at ASC, id ASC`,
    [ids]
  );
  if (!res.ok) return map;
  for (const r of res.rows) {
    const sid = Number(r.session_id);
    if (!map.has(sid)) map.set(sid, []);
    map.get(sid).push(r);
  }
  return map;
}

/**
 * Batch-load downtime_intervals grouped by tank_id (safe when table is absent).
 */
async function loadDowntimesByTankMap(pool, tankIds) {
  const map = new Map();
  const tids = [
    ...new Set((tankIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0)),
  ];
  if (!tids.length) return map;
  const res = await getCompat(pool).optionalQuery(
    pool,
    `SELECT id, machine_id, tank_id, session_id, piece_number, reason_code, started_at, ended_at, duration_ms
     FROM downtime_intervals
     WHERE tank_id = ANY($1::bigint[])
     ORDER BY started_at ASC, id ASC`,
    [tids]
  );
  if (!res.ok) return map;
  for (const r of res.rows) {
    const tid = Number(r.tank_id);
    if (!map.has(tid)) map.set(tid, []);
    map.get(tid).push(r);
  }
  return map;
}

function filterDowntimesForSession(sessionOrList, maybeTankDowntimes) {
  let sessionRow = sessionOrList;
  let tankDowntimes = maybeTankDowntimes;
  if (Array.isArray(sessionOrList) && maybeTankDowntimes && !Array.isArray(maybeTankDowntimes)) {
    tankDowntimes = sessionOrList;
    sessionRow = maybeTankDowntimes;
  }
  if (!sessionRow) return [];
  const sid = Number(sessionRow.id);
  const pieceNum = Number(sessionRow.piece_number) || 1;
  return (tankDowntimes || []).filter((d) => {
    if (Number(d.tank_id) !== Number(sessionRow.tank_id)) return false;
    // Session-scoped downtime only applies to THAT session (never cross-session/cross-card contamination).
    if (d.session_id != null && Number(d.session_id) !== sid) return false;
    if (d.piece_number != null && Number(d.piece_number) !== pieceNum) return false;
    return true;
  });
}

/**
 * Compute exact active segments for a session after subtracting:
 *   1. Non-downtime pauses (break / lunch / end_shift / qa_qc / maintenance)
 *   2. Downtime pauses + downtime_intervals (without double-subtracting legacy resumed_at shifts)
 *
 * Maintains algebraic consistency:
 *   rawNonDowntimeMs - downtimeRemovedMs === productiveMs
 */
function computeSessionActiveSegments(sessionRow, opts = {}) {
  const closeMs = opts.closeMs != null ? Number(opts.closeMs) : Date.now();
  const startMs = toMs(sessionRow.started_at);
  const endMs = sessionEndMs(sessionRow, closeMs);
  if (startMs == null || endMs == null || endMs <= startMs) {
    return {
      startMs: startMs || 0,
      endMs: endMs || 0,
      rawNonDowntimeMs: 0,
      productiveMs: 0,
      downtimeRemovedMs: 0,
      pauseRemovedMs: 0,
      pausedTotalMs: 0,
      nonDowntimeIntervals: [],
      activeIntervals: [],
      fullActiveIntervals: [],
    };
  }

  const pauses = Array.isArray(opts.pauses) ? opts.pauses : [];
  const downtimes = Array.isArray(opts.downtimes) ? opts.downtimes : [];
  const resumedMs = toMs(sessionRow.resumed_at);

  const pauseExcludes = [];
  const dtExcludes = [];
  const downtimePauseRanges = [];

  for (const p of pauses) {
    const ps = toMs(p.started_at);
    const pe = p.ended_at ? toMs(p.ended_at) : endMs;
    if (ps == null || pe == null) continue;
    const cs = Math.max(startMs, ps);
    const ce = Math.min(endMs, pe);
    if (ce <= cs) continue;
    const reason = String(p.pause_reason || '').trim().toLowerCase();
    if (reason === 'downtime') {
      dtExcludes.push({ start: cs, end: ce });
      downtimePauseRanges.push({ start: cs, end: ce });
    } else {
      pauseExcludes.push({ start: cs, end: ce });
    }
  }

  for (const d of downtimes) {
    const ds = toMs(d.started_at);
    const de = d.ended_at ? toMs(d.ended_at) : endMs;
    if (ds == null || de == null) continue;
    // Legacy backward-compatibility guard:
    // Pre-fix resumeSingleOpenSession rewrote started_at forward by prior active time when resuming
    // from downtime, leaving zero machine_session_pauses row for that downtime and setting resumed_at.
    // Even if the session pauses/resumes again later under the new code (adding machine_session_pauses
    // rows and updating resumed_at), NEVER subtract a historical downtime interval a second time if
    // it already ended at/before resumed_at without a matching 'downtime' row in machine_session_pauses.
    const hasMatchingDowntimePause = downtimePauseRanges.some(
      (p) => Math.min(p.end, de) > Math.max(p.start, ds)
    );
    if (!hasMatchingDowntimePause && resumedMs != null && d.ended_at != null && de <= resumedMs) {
      continue;
    }
    const cs = Math.max(startMs, ds);
    const ce = Math.min(endMs, de);
    if (ce > cs) dtExcludes.push({ start: cs, end: ce });
  }

  const fullBase = [{ start: startMs, end: endMs }];
  const fullNonDt = subtractIntervals(fullBase, pauseExcludes);
  const fullActiveIntervals = subtractIntervals(fullNonDt, dtExcludes);

  let nonDowntimeIntervals = fullNonDt;
  let activeIntervals = fullActiveIntervals;
  if (opts.clipStartMs != null || opts.clipEndMs != null) {
    nonDowntimeIntervals = clipIntervals(fullNonDt, opts.clipStartMs, opts.clipEndMs);
    activeIntervals = clipIntervals(fullActiveIntervals, opts.clipStartMs, opts.clipEndMs);
  }

  const baseClipped =
    opts.clipStartMs != null || opts.clipEndMs != null
      ? clipIntervals(fullBase, opts.clipStartMs, opts.clipEndMs)
      : fullBase;
  const baseMs = mergeIntervalsMs(baseClipped);
  const rawNonDowntimeMs = mergeIntervalsMs(nonDowntimeIntervals);
  const productiveMs = mergeIntervalsMs(activeIntervals);
  const pauseRemovedMs = Math.max(0, baseMs - rawNonDowntimeMs);
  const downtimeRemovedMs = Math.max(0, rawNonDowntimeMs - productiveMs);
  const pausedTotalMs = Math.max(0, baseMs - productiveMs);

  return {
    startMs,
    endMs,
    rawNonDowntimeMs,
    productiveMs,
    downtimeRemovedMs,
    pauseRemovedMs,
    pausedTotalMs,
    nonDowntimeIntervals,
    activeIntervals,
    fullActiveIntervals,
  };
}

/**
 * Compute closed pause ms for a session (used by sessionElapsedMs / live kiosk timer).
 * Does not require downtime_intervals; handles legacy resumed_at sessions cleanly.
 */
function computeSessionPausedMs(sessionRow, pauses, nowMs = Date.now()) {
  const startMs = toMs(sessionRow && sessionRow.started_at);
  const endMs = sessionEndMs(sessionRow, nowMs);
  if (startMs == null || endMs == null || endMs <= startMs) return 0;
  const spans = [];
  for (const p of pauses || []) {
    const ps = toMs(p.started_at);
    const pe = p.ended_at ? toMs(p.ended_at) : endMs;
    if (ps == null || pe == null) continue;
    const cs = Math.max(startMs, ps);
    const ce = Math.min(endMs, pe);
    if (ce > cs) spans.push({ start: cs, end: ce });
  }
  return mergeIntervalsMs(spans);
}

/**
 * Batch-load supporting worker/membership/rate tables for a set of sessions.
 */
async function preloadSessionLaborContext(pool, sessionRows, opts = {}) {
  const rows = sessionRows || [];
  const sessionIds = [
    ...new Set(rows.map((r) => Number(r.id || r.session_id)).filter((n) => Number.isInteger(n) && n > 0)),
  ];
  const tankIds = [
    ...new Set(rows.map((r) => Number(r.tank_id)).filter((n) => Number.isInteger(n) && n > 0)),
  ];
  const phaseTeamIds = [
    ...new Set(
      rows
        .filter((r) => sessionWorkflowKind(r) === FAB_WORKFLOW.PHASE)
        .map((r) => Number(r.team_id))
        .filter((n) => Number.isInteger(n) && n > 0)
    ),
  ];

  const compat = getCompat(pool);
  const fabTableOk = await compat.fabWorkersTableExists(pool);
  let fabRateColOk = false;
  if (fabTableOk) {
    const colRes = await compat.optionalQuery(
      pool,
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'fab_tank_workers' AND column_name = 'hourly_rate'
       LIMIT 1`,
      []
    );
    fabRateColOk = Boolean(colRes.ok && colRes.rows[0]);
  }

  const [pausesMap, downtimesByTank, stmMap, fabWorkersByCard, membershipsByTeam, liveRateByEmployee] =
    await Promise.all([
      loadSessionPausesMap(pool, sessionIds),
      loadDowntimesByTankMap(pool, tankIds),
      (async () => {
        const m = new Map();
        const bySid = new Map();
        if (!sessionIds.length) return { byKey: m, bySession: bySid };
        const res = await compat.optionalQuery(
          pool,
          `SELECT stm.session_id, stm.employee_id, stm.employee_code, stm.employee_name, stm.hourly_rate,
                  e.code AS live_code, e.name AS live_name, e.hourly_rate AS live_rate
           FROM session_team_members stm
           LEFT JOIN employees e ON e.id = stm.employee_id
           WHERE stm.session_id = ANY($1::bigint[]) AND stm.employee_id IS NOT NULL`,
          [sessionIds]
        );
        if (res.ok) {
          for (const sr of res.rows) {
            const sid = Number(sr.session_id);
            const eid = Number(sr.employee_id);
            if (sr.hourly_rate != null) m.set(`${sid}:${eid}`, Number(sr.hourly_rate));
            if (!bySid.has(sid)) bySid.set(sid, []);
            bySid.get(sid).push({
              employee_id: eid,
              employee_code: sr.employee_code || sr.live_code || null,
              employee_name: sr.employee_name || sr.live_name || null,
              hourly_rate: sr.hourly_rate != null ? Number(sr.hourly_rate) : sr.live_rate != null ? Number(sr.live_rate) : null,
            });
          }
        }
        return { byKey: m, bySession: bySid };
      })(),
      (async () => {
        const byCard = new Map();
        if (!fabTableOk || !tankIds.length) return byCard;
        const empFilter =
          opts.employeeId != null ? `AND w.employee_id = ${Number(opts.employeeId)}` : '';
        // Note: if employeeId is passed, we STILL need to know whether ANY fab_tank_workers exist on a card
        // so we never leak phantom session_team_members from historical simplified sessions.
        const res = await compat.optionalQuery(
          pool,
          `SELECT w.id, w.tank_id, w.machine_id, w.piece_number, w.employee_id, w.assigned_at, w.left_at,
                  w.session_id, w.assigned_by,
                  ${fabRateColOk ? 'w.hourly_rate' : 'NULL::numeric'} AS hourly_rate,
                  e.code AS employee_code, e.name AS employee_name, e.hourly_rate AS live_rate
           FROM fab_tank_workers w
           JOIN employees e ON e.id = w.employee_id
           WHERE w.tank_id = ANY($1::bigint[])
           ORDER BY w.assigned_at ASC, w.id ASC`,
          [tankIds]
        );
        void empFilter;
        if (res.ok) {
          for (const w of res.rows) {
            const key = `${Number(w.tank_id)}:${Number(w.machine_id)}:${Number(w.piece_number) || 1}`;
            if (!byCard.has(key)) byCard.set(key, []);
            byCard.get(key).push({
              employee_id: Number(w.employee_id),
              employee_code: w.employee_code,
              employee_name: w.employee_name,
              assigned_at: w.assigned_at,
              left_at: w.left_at,
              session_id: w.session_id != null ? Number(w.session_id) : null,
              assigned_by: w.assigned_by || null,
              hourly_rate: w.hourly_rate != null ? Number(w.hourly_rate) : null,
              live_rate: w.live_rate != null ? Number(w.live_rate) : null,
            });
          }
        }
        return byCard;
      })(),
      (async () => {
        const byTeam = new Map();
        if (!phaseTeamIds.length) return byTeam;
        const params = [phaseTeamIds];
        let empClause = '';
        if (opts.employeeId != null) {
          params.push(Number(opts.employeeId));
          empClause = `AND m.employee_id = $${params.length}`;
        }
        const res = await pool.query(
          `SELECT m.team_id, m.employee_id, m.joined_at, m.left_at,
                  e.code AS employee_code, e.name AS employee_name, e.hourly_rate AS live_rate
           FROM employee_team_memberships m
           JOIN employees e ON e.id = m.employee_id
           WHERE m.team_id = ANY($1::bigint[]) ${empClause}
           ORDER BY m.joined_at ASC, m.id ASC`,
          params
        );
        for (const m of res.rows) {
          const tid = Number(m.team_id);
          if (!byTeam.has(tid)) byTeam.set(tid, []);
          byTeam.get(tid).push({
            employee_id: Number(m.employee_id),
            employee_code: m.employee_code,
            employee_name: m.employee_name,
            joined_at: m.joined_at,
            left_at: m.left_at,
            live_rate: m.live_rate != null ? Number(m.live_rate) : null,
          });
        }
        return byTeam;
      })(),
      (async () => {
        const m = new Map();
        if (opts.employeeId != null) {
          const r = await pool.query(
            `SELECT id, COALESCE(hourly_rate, 0) AS hourly_rate FROM employees WHERE id = $1`,
            [Number(opts.employeeId)]
          );
          if (r.rows[0]) m.set(Number(r.rows[0].id), Number(r.rows[0].hourly_rate) || 0);
        } else {
          const r = await pool.query(`SELECT id, COALESCE(hourly_rate, 0) AS hourly_rate FROM employees`);
          for (const row of r.rows) m.set(Number(row.id), Number(row.hourly_rate) || 0);
        }
        return m;
      })(),
    ]);

  return {
    fabTableOk,
    pausesMap,
    downtimesByTank,
    stmRateMap: stmMap.byKey,
    stmBySession: stmMap.bySession,
    fabWorkersByCard,
    membershipsByTeam,
    liveRateByEmployee,
  };
}

/**
 * Resolve raw worker assignment windows (without collapsing disjoint gaps!)
 * for ONE session using preloaded context.
 *
 * Returns array of:
 *   { employee_id, employee_code, employee_name, team_id, team_name, joinMs, leaveMs, hourly_rate }
 */
function resolveSessionWorkerWindows(sessionRow, context, opts = {}) {
  const sid = Number(sessionRow.id || sessionRow.session_id);
  const closeMs = opts.closeMs != null ? Number(opts.closeMs) : Date.now();
  const sStartMs = toMs(sessionRow.started_at);
  const sEndMs = sessionEndMs(sessionRow, closeMs);
  if (sStartMs == null || sEndMs == null || sEndMs <= sStartMs) return [];

  const kind = sessionWorkflowKind(sessionRow);
  const pieceNum = Number(sessionRow.piece_number) || 1;
  const out = [];

  if (kind === FAB_WORKFLOW.SIMPLIFIED) {
    // Parallel DOME_INSTALL recorder sessions must not pull continuous FAB card workers —
    // parent FAB_PRODUCTION already carries labor. Install STM snapshot is audit-only.
    if (String(sessionRow.activity_code || '').trim().toUpperCase() === 'DOME_INSTALL') {
      return [];
    }
    const cardKey = `${Number(sessionRow.tank_id)}:${Number(sessionRow.machine_id)}:${pieceNum}`;
    const cardWorkers = context.fabWorkersByCard.get(cardKey) || [];
    // Filter out unstarted End-Shift carry-over staging rows (they represent next-shift staging, not active labor).
    const activeCardWorkers = cardWorkers.filter((w) => {
      if (w.session_id == null && w.assigned_by === CARRY_OVER_ASSIGNED_BY) return false;
      const js = toMs(w.assigned_at);
      const ls = w.left_at ? toMs(w.left_at) : closeMs;
      if (js == null || ls == null || ls <= js) return false;
      return js < sEndMs && ls > sStartMs;
    });

    if (activeCardWorkers.length) {
      for (const w of activeCardWorkers) {
        if (opts.employeeId != null && w.employee_id !== Number(opts.employeeId)) continue;
        const js = toMs(w.assigned_at);
        const ls = w.left_at ? toMs(w.left_at) : closeMs;
        let rate = null;
        if (w.session_id === sid && w.hourly_rate != null) {
          rate = w.hourly_rate;
        } else if (context.stmRateMap.has(`${sid}:${w.employee_id}`)) {
          rate = context.stmRateMap.get(`${sid}:${w.employee_id}`);
        } else if (w.hourly_rate != null) {
          rate = w.hourly_rate;
        } else if (w.live_rate != null) {
          rate = w.live_rate;
        }
        out.push({
          employee_id: w.employee_id,
          employee_code: w.employee_code,
          employee_name: w.employee_name,
          team_id: Number(sessionRow.team_id),
          team_name: 'Fabrication',
          joinMs: js,
          leaveMs: ls,
          hourly_rate: rate,
        });
      }
      return out;
    }

    // Card has NO fab_tank_workers overlapping this session (ultra-legacy fallback):
    // Use session_team_members for THIS session_id ONLY — NEVER shared FAB-INTERNAL memberships!
    const snap = context.stmBySession.get(sid) || [];
    for (const s of snap) {
      if (opts.employeeId != null && s.employee_id !== Number(opts.employeeId)) continue;
      out.push({
        employee_id: s.employee_id,
        employee_code: s.employee_code,
        employee_name: s.employee_name,
        team_id: Number(sessionRow.team_id),
        team_name: 'Fabrication',
        joinMs: sStartMs,
        leaveMs: sEndMs,
        hourly_rate: s.hourly_rate,
      });
    }
    return out;
  }

  // Phase-Based session: preserve individual employee_team_memberships rows (no gap collapsing).
  const mems = context.membershipsByTeam.get(Number(sessionRow.team_id)) || [];
  for (const m of mems) {
    if (opts.employeeId != null && m.employee_id !== Number(opts.employeeId)) continue;
    const js = toMs(m.joined_at);
    const ls = m.left_at ? toMs(m.left_at) : closeMs;
    if (js == null || ls == null || ls <= js) continue;
    if (js >= sEndMs || ls <= sStartMs) continue;
    const rate = context.stmRateMap.has(`${sid}:${m.employee_id}`)
      ? context.stmRateMap.get(`${sid}:${m.employee_id}`)
      : m.live_rate;
    out.push({
      employee_id: m.employee_id,
      employee_code: m.employee_code,
      employee_name: m.employee_name,
      team_id: Number(sessionRow.team_id),
      team_name: sessionRow.team_name || '—',
      joinMs: js,
      leaveMs: ls,
      hourly_rate: rate,
    });
  }
  return out;
}

/**
 * Compute per-(session, employee) active calendar sub-intervals
 * (intersection of session active intervals with each individual worker assignment window).
 */
function computeWorkerSessionIntervals(sessionRow, segs, context, opts = {}) {
  const sid = Number(sessionRow.id || sessionRow.session_id);
  const windows = resolveSessionWorkerWindows(sessionRow, context, opts);
  if (!windows.length) return [];

  const byEmp = new Map();
  for (const w of windows) {
    const winSpan = [{ start: w.joinMs, end: w.leaveMs }];
    const fullIvs = intersectIntervalLists(segs.fullActiveIntervals, winSpan).map((iv) => ({
      ...iv,
      session_id: sid,
      hourly_rate: w.hourly_rate,
    }));
    const clippedIvs = intersectIntervalLists(segs.activeIntervals, winSpan).map((iv) => ({
      ...iv,
      session_id: sid,
      hourly_rate: w.hourly_rate,
    }));
    if (!fullIvs.length && !clippedIvs.length) continue;

    if (!byEmp.has(w.employee_id)) {
      byEmp.set(w.employee_id, {
        employee_id: w.employee_id,
        employee_code: w.employee_code,
        employee_name: w.employee_name,
        team_id: w.team_id,
        team_name: w.team_name,
        hourly_rate: w.hourly_rate,
        fullIntervals: [],
        clippedIntervals: [],
      });
    }
    const entry = byEmp.get(w.employee_id);
    if (entry.hourly_rate == null && w.hourly_rate != null) entry.hourly_rate = w.hourly_rate;
    entry.fullIntervals.push(...fullIvs);
    entry.clippedIntervals.push(...clippedIvs);
  }
  return [...byEmp.values()].map((e) => ({
    ...e,
    fullMs: mergeIntervalsMs(e.fullIntervals),
    clippedMs: mergeIntervalsMs(e.clippedIntervals),
  }));
}

module.exports = {
  FAB_WORKFLOW,
  CARRY_OVER_ASSIGNED_BY,
  toMs,
  roundHours2,
  roundMoney,
  overlapMs,
  sessionWorkflowKind,
  sessionEndMs,
  sessionEndIso,
  mergeIntervalList,
  mergeIntervalsMs,
  subtractIntervals,
  clipIntervals,
  intersectIntervalLists,
  allocateCorrectedIntervals,
  summarizeRateAndCost,
  loadSessionPausesMap,
  loadDowntimesByTankMap,
  filterDowntimesForSession,
  computeSessionActiveSegments,
  computeSessionPausedMs,
  preloadSessionLaborContext,
  resolveSessionWorkerWindows,
  computeWorkerSessionIntervals,
  createLaborHourCorrection,
  SOURCE_KINDS,
  correctionKey,
};
