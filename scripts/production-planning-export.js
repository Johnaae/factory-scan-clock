'use strict';

/**
 * Dedicated Production Planning CSV export (read-only).
 * Isolated from existing report contracts.
 *
 * schema_version planning_export_v1.1 — appends QA/QC note fields; preserves columns 1–34.
 */
function createProductionPlanningExport(pool, deps = {}) {
  const phase1 = deps.phase1;
  const phase2 = deps.phase2;
  const tankDepartments = deps.tankDepartments;
  const nowIso = deps.nowIso || (() => new Date().toISOString());

  const LONG_SESSION_THRESHOLD_HOURS =
    Number.isFinite(Number(deps.longSessionThresholdHours)) && Number(deps.longSessionThresholdHours) > 0
      ? Number(deps.longSessionThresholdHours)
      : 48;
  const STALE_OPEN_SESSION_THRESHOLD_HOURS =
    Number.isFinite(Number(deps.staleOpenSessionThresholdHours)) && Number(deps.staleOpenSessionThresholdHours) > 0
      ? Number(deps.staleOpenSessionThresholdHours)
      : 48;

  const STATUS = Object.freeze({
    NOT_STARTED: 'NOT_STARTED',
    STARTED: 'STARTED',
    PAUSED: 'PAUSED',
    FINISHED: 'FINISHED',
    NOT_REQUIRED: 'NOT_REQUIRED',
    UNKNOWN: 'UNKNOWN',
  });

  const CSV_COLUMNS = Object.freeze([
    'Tank Number',
    'Customer',
    'Model',
    'Piece Count',
    'Production Status',
    'FAB Status',
    'FAB Started At',
    'FAB Finished At',
    'FAB Production Hours',
    'FAB Labor Hours',
    'Assembly Status',
    'Assembly Started At',
    'Assembly Finished At',
    'Assembly Duration Hours',
    'Assembly Labor Hours',
    'Testing Required',
    'Testing Status',
    'Testing Started At',
    'Testing Finished At',
    'Testing Duration Hours',
    'Testing Labor Hours',
    'QA/QC Status',
    'QA/QC Started At',
    'QA/QC Finished At',
    'Dome Install Status',
    'Dome Install Finished At',
    'Bulkhead Status',
    'Bulkhead Finished At',
    'Tank Finished At',
    'Total Labor Hours',
    'Data Review Required',
    'Data Review Flags',
    'Longest Session Hours',
    'Last Updated At',
    'QA/QC Notes',
    'QA/QC Affected Parts',
    'QA/QC Issue Count',
    'QA/QC Open Issues',
    'QA/QC Latest Note At',
    'QA/QC Correction Status',
  ]);

  function normStatus(v) {
    return String(v == null ? '' : v)
      .trim()
      .toLowerCase();
  }

  function toMs(v) {
    if (v == null || v === '') return null;
    const ms = new Date(v).getTime();
    return Number.isFinite(ms) ? ms : null;
  }

  function isYyyyMmDd(v) {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
  }

  function roundHours2(ms) {
    const hours = Math.max(0, Number(ms) || 0) / 3600000;
    return Math.round(hours * 100) / 100;
  }

  function formatHours2(ms) {
    if (ms == null) return '';
    return roundHours2(ms).toFixed(2);
  }

  function isoOrBlank(v) {
    if (!v) return '';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
  }

  function csvSafeText(v) {
    const txt = String(v == null ? '' : v);
    return /^[=+\-@]/.test(txt) ? `'${txt}` : txt;
  }

  function csvCell(v) {
    const text = csvSafeText(v);
    return `"${String(text).replace(/"/g, '""')}"`;
  }

  function pieceLabel(pieceNumber) {
    if (pieceNumber == null || pieceNumber === '') return 'Tank';
    const n = Number(pieceNumber);
    if (!Number.isFinite(n) || n <= 0) return 'Tank';
    return `Piece ${n}`;
  }

  async function chicagoBounds(startDate, endDate) {
    const { rows } = await pool.query(
      `SELECT
         ($1::date::timestamp AT TIME ZONE 'America/Chicago') AS start_utc,
         (($2::date + 1)::timestamp AT TIME ZONE 'America/Chicago') AS end_utc`,
      [startDate, endDate]
    );
    const row = rows[0] || {};
    const startIso = row.start_utc ? new Date(row.start_utc).toISOString() : null;
    const endIso = row.end_utc ? new Date(row.end_utc).toISOString() : null;
    const startMs = startIso ? Date.parse(startIso) : NaN;
    const endMs = endIso ? Date.parse(endIso) : NaN;
    if (!startIso || !endIso || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      return null;
    }
    return { startIso, endIso, startMs, endMs };
  }

  async function listCandidateTanks(scope, bounds) {
    if (scope === 'active_snapshot') {
      const { rows } = await pool.query(
        `SELECT *
         FROM tanks
         WHERE deleted_at IS NULL
           AND LOWER(TRIM(COALESCE(status, 'waiting'))) NOT IN ('archived', 'completed')
         ORDER BY UPPER(tank_number), id`
      );
      return rows;
    }

    if (scope === 'recently_completed') {
      const { rows } = await pool.query(
        `SELECT *
         FROM tanks
         WHERE deleted_at IS NULL
           AND completed_at >= $1::timestamptz
           AND completed_at < $2::timestamptz
         ORDER BY completed_at DESC, UPPER(tank_number), id`,
        [bounds.startIso, bounds.endIso]
      );
      return rows;
    }

    // Hybrid: active/incomplete tanks UNION tanks completed inside the recent window.
    // Deduplicate by tank id so overlapping membership never multiplies rows.
    if (scope === 'hybrid_snapshot') {
      const { rows } = await pool.query(
        `SELECT DISTINCT ON (tk.id) tk.*
         FROM tanks tk
         WHERE tk.deleted_at IS NULL
           AND (
             LOWER(TRIM(COALESCE(tk.status, 'waiting'))) NOT IN ('archived', 'completed')
             OR (
               tk.completed_at IS NOT NULL
               AND tk.completed_at >= $1::timestamptz
               AND tk.completed_at < $2::timestamptz
             )
           )
         ORDER BY tk.id, UPPER(tk.tank_number)`,
        [bounds.startIso, bounds.endIso]
      );
      rows.sort((a, b) =>
        String(a.tank_number || '')
          .toUpperCase()
          .localeCompare(String(b.tank_number || '').toUpperCase())
      );
      return rows;
    }

    const { rows } = await pool.query(
      `SELECT tk.*
       FROM tanks tk
       WHERE tk.deleted_at IS NULL
         AND (
           LOWER(TRIM(COALESCE(tk.status, 'waiting'))) NOT IN ('archived', 'completed')
           OR tk.updated_at BETWEEN $1::timestamptz AND $2::timestamptz
           OR tk.completed_at BETWEEN $1::timestamptz AND $2::timestamptz
           OR tk.fab_completed_at BETWEEN $1::timestamptz AND $2::timestamptz
           OR tk.assembly_started_at BETWEEN $1::timestamptz AND $2::timestamptz
           OR tk.assembly_completed_at BETWEEN $1::timestamptz AND $2::timestamptz
           OR tk.testing_started_at BETWEEN $1::timestamptz AND $2::timestamptz
           OR tk.testing_completed_at BETWEEN $1::timestamptz AND $2::timestamptz
           OR tk.qa_started_at BETWEEN $1::timestamptz AND $2::timestamptz
           OR tk.qa_completed_at BETWEEN $1::timestamptz AND $2::timestamptz
           OR EXISTS (
             SELECT 1
             FROM machine_sessions ms
             WHERE ms.tank_id = tk.id
               AND ms.started_at < $2::timestamptz
               AND COALESCE(ms.finished_at, ms.stopped_at, NOW()) >= $1::timestamptz
           )
           OR EXISTS (
             SELECT 1
             FROM stage_labor_sessions sls
             JOIN stage_labor_participants slp ON slp.session_id = sls.id
             WHERE sls.tank_id = tk.id
               AND slp.joined_at < $2::timestamptz
               AND COALESCE(slp.left_at, sls.ended_at, NOW()) >= $1::timestamptz
           )
           OR EXISTS (
             SELECT 1
             FROM dome_installations di
             WHERE di.tank_id = tk.id
               AND COALESCE(di.finished_at, di.cancelled_at, di.started_at, di.created_at) BETWEEN $1::timestamptz AND $2::timestamptz
           )
           OR EXISTS (
             SELECT 1
             FROM bulkhead_assignments ba
             WHERE ba.tank_id = tk.id
               AND COALESCE(ba.installed_at, ba.cancelled_at, ba.assigned_at, ba.created_at) BETWEEN $1::timestamptz AND $2::timestamptz
           )
         )
       ORDER BY UPPER(tk.tank_number), tk.id`,
      [bounds.startIso, bounds.endIso]
    );
    return rows;
  }

  function normalizeFabStatus(tank, piece, sessionAudit, fabLabor) {
    const piecesDone = Number(piece.completed_count) >= Math.max(1, Number(piece.piece_count) || 1);
    if (piecesDone && tank.fab_completed_at) return STATUS.FINISHED;
    if ((sessionAudit.open_running_count || 0) > 0) return STATUS.STARTED;
    if ((sessionAudit.open_stopped_count || 0) > 0) return STATUS.PAUSED;
    if (!tank.first_scanned_at && Number(piece.completed_count) <= 0) return STATUS.NOT_STARTED;
    if (fabLabor && (Number(fabLabor.total_running_ms) > 0 || Number(fabLabor.total_labor_ms) > 0)) {
      return STATUS.STARTED;
    }
    if (Number(piece.completed_count) > 0) return STATUS.STARTED;
    return STATUS.UNKNOWN;
  }

  function normalizeAssemblyStatus(tank, stageCtx) {
    const doneMs = toMs(tank.assembly_completed_at);
    const restoredMs = toMs(tank.assembly_restored_at);
    const assemblyDone = doneMs != null && (restoredMs == null || restoredMs < doneMs);
    if (assemblyDone) return STATUS.FINISHED;
    if (!tank.assembly_started_at) return STATUS.NOT_STARTED;
    if (stageCtx.assembly_open_active) return STATUS.STARTED;
    if (stageCtx.assembly_open_stopped || stageCtx.assembly_lunch) return STATUS.PAUSED;
    const st = normStatus(tank.status);
    if (st === 'removed_from_assembly') return STATUS.PAUSED;
    return STATUS.STARTED;
  }

  function normalizeTestingStatus(tank, testingCtx) {
    if (!tank.requires_test) return STATUS.NOT_REQUIRED;
    if (tank.testing_completed_at) return STATUS.FINISHED;
    const st = normStatus(tank.status);
    if (st === 'testing_in_progress' || testingCtx.testing_open || tank.testing_started_at) return STATUS.STARTED;
    if (st === 'testing_failed') return STATUS.PAUSED;
    if (st === 'ready_for_testing') return STATUS.NOT_STARTED;
    if (normStatus(tank.qa_result) === 'pass' && tank.qa_completed_at) return STATUS.FINISHED;
    // Waiting / not yet routed to Testing is NOT_STARTED, not UNKNOWN.
    if (!tank.testing_started_at) return STATUS.NOT_STARTED;
    return STATUS.UNKNOWN;
  }

  function normalizeQaStatus(tank) {
    if (normStatus(tank.qa_result) === 'pass' && tank.qa_completed_at) return STATUS.FINISHED;
    const st = normStatus(tank.status);
    // Failures must win over the generic "started but not completed" check.
    if (st === 'qa_failed' || normStatus(tank.qa_result) === 'fail') return STATUS.PAUSED;
    if (st === 'qa_in_progress' || (tank.qa_started_at && !tank.qa_completed_at)) return STATUS.STARTED;
    if (st === 'ready_for_qa') return STATUS.NOT_STARTED;
    if (!tank.qa_started_at && !tank.qa_completed_at) return STATUS.NOT_STARTED;
    return STATUS.UNKNOWN;
  }

  /**
   * Overall tank production status for planning.
   * Assembly/Testing/QA progress implies production has started even when FAB
   * first_scanned_at is missing (legacy / fixture / direct-assembly paths).
   * FAB completion alone never means the tank is FINISHED.
   */
  function normalizeOverallStatus(tank, fabStatus, assemblyStatus, testingStatus, qaStatus) {
    const st = normStatus(tank.status);
    if (st === 'archived' || st === 'completed') return STATUS.FINISHED;

    const depts = [fabStatus, assemblyStatus, testingStatus, qaStatus];
    if (depts.includes(STATUS.STARTED)) return STATUS.STARTED;
    if (depts.includes(STATUS.PAUSED)) return STATUS.PAUSED;
    if (depts.includes(STATUS.FINISHED)) return STATUS.STARTED;

    const idle = depts.every((s) => s === STATUS.NOT_STARTED || s === STATUS.NOT_REQUIRED);
    if (idle && !tank.first_scanned_at) return STATUS.NOT_STARTED;
    if (idle) return STATUS.NOT_STARTED;
    if (depts.includes(STATUS.UNKNOWN) && !tank.first_scanned_at) return STATUS.UNKNOWN;
    return STATUS.STARTED;
  }

  function normalizeDomeInstallStatus(info) {
    if (!info) return STATUS.NOT_STARTED;
    const st = normStatus(info.status);
    if (st === 'installed') return STATUS.FINISHED;
    if (st === 'in_progress') return STATUS.STARTED;
    if (st === 'cancelled') return STATUS.PAUSED;
    return STATUS.UNKNOWN;
  }

  function normalizeBulkheadStatus(info) {
    if (!info) return STATUS.NOT_STARTED;
    const st = normStatus(info.status);
    if (st === 'installed') return STATUS.FINISHED;
    if (st === 'assigned') return STATUS.STARTED;
    if (st === 'cancelled') return STATUS.PAUSED;
    return STATUS.UNKNOWN;
  }

  function assignmentTimeMs(row) {
    const raw = row && (row.installed_at || row.cancelled_at || row.assigned_at || row.created_at);
    const ms = raw ? new Date(raw).getTime() : NaN;
    return Number.isFinite(ms) ? ms : 0;
  }

  /**
   * One tank can have many bulkhead assignments. Aggregate live rows for CSV
   * summary fields without multiplying tank rows. A single live assignment
   * keeps the previous DISTINCT ON / latest-row semantics.
   */
  function aggregateBulkheadAssignments(rows) {
    const list = Array.isArray(rows) ? rows.slice() : [];
    if (!list.length) return null;
    const live = list.filter((r) => {
      const st = normStatus(r && r.status);
      return st === 'assigned' || st === 'installed';
    });
    if (live.length === 1) return live[0];
    if (live.length > 1) {
      const allInstalled = live.every((r) => normStatus(r.status) === 'installed');
      let installedAt = null;
      if (allInstalled && live.every((r) => r.installed_at)) {
        installedAt = live.reduce((latest, r) => {
          if (!latest) return r.installed_at;
          return new Date(r.installed_at).getTime() > new Date(latest).getTime() ? r.installed_at : latest;
        }, null);
      }
      return {
        status: allInstalled ? 'installed' : 'assigned',
        assigned_at: live[0].assigned_at || null,
        installed_at: installedAt,
        cancelled_at: null,
      };
    }
    list.sort((a, b) => {
      const dt = assignmentTimeMs(b) - assignmentTimeMs(a);
      if (dt) return dt;
      return Number(b.id || 0) - Number(a.id || 0);
    });
    return list[0];
  }

  function buildFlags(tank, ctx) {
    const flags = new Set();
    const longest = Number(ctx.longest_session_hours || 0);
    if (longest > ctx.longSessionThresholdHours) flags.add('LONG_RUNNING_SESSION');
    if (ctx.stale_open_session) flags.add('STALE_OPEN_SESSION');
    if (ctx.missing_session_end) flags.add('MISSING_SESSION_END');
    if (ctx.missing_employee_membership) flags.add('MISSING_EMPLOYEE_MEMBERSHIP');
    if (ctx.overlapping_labor_interval) flags.add('OVERLAPPING_LABOR_INTERVAL');
    if (ctx.inconsistent_timestamps) flags.add('INCONSISTENT_TIMESTAMPS');
    if (ctx.missing_completion_timestamp) flags.add('MISSING_COMPLETION_TIMESTAMP');
    return [...flags].sort();
  }

  function hasInconsistentTimestamps(tank) {
    const pairs = [
      [tank.first_scanned_at, tank.fab_completed_at],
      [tank.assembly_started_at, tank.assembly_completed_at],
      [tank.testing_started_at, tank.testing_completed_at],
      [tank.qa_started_at, tank.qa_completed_at],
    ];
    for (const [a, b] of pairs) {
      const am = toMs(a);
      const bm = toMs(b);
      if (am != null && bm != null && bm < am) return true;
    }
    return false;
  }

  function hasMissingCompletionTimestamp(tank, statuses) {
    const finished = normStatus(tank.status) === 'archived' || normStatus(tank.status) === 'completed';
    if (finished && !tank.completed_at) return true;
    if (statuses.fabStatus === STATUS.FINISHED && !tank.fab_completed_at) return true;
    if (statuses.assemblyStatus === STATUS.FINISHED && !tank.assembly_completed_at) return true;
    if (statuses.testingStatus === STATUS.FINISHED && !tank.testing_completed_at && tank.requires_test) {
      return true;
    }
    if (statuses.qaStatus === STATUS.FINISHED && !tank.qa_completed_at) return true;
    return false;
  }

  async function collectPieceCounts(tankIds) {
    if (!tankIds.length) return new Map();
    const { rows } = await pool.query(
      `SELECT tank_id,
              COUNT(*)::int AS piece_count,
              COUNT(*) FILTER (WHERE LOWER(TRIM(COALESCE(status, ''))) = 'completed')::int AS completed_count
       FROM tank_pieces
       WHERE tank_id = ANY($1::bigint[])
       GROUP BY tank_id`,
      [tankIds]
    );
    const map = new Map();
    for (const r of rows) {
      map.set(Number(r.tank_id), {
        piece_count: Number(r.piece_count) || 0,
        completed_count: Number(r.completed_count) || 0,
      });
    }
    return map;
  }

  function emptySessionAudit() {
    return {
      open_running_count: 0,
      open_stopped_count: 0,
      stale_open_session: false,
      missing_session_end: false,
      longest_session_hours: 0,
      production_session_count: 0,
      correction_stage_active: false,
    };
  }

  async function collectSessionAudit(tankIds) {
    if (!tankIds.length) return new Map();
    const byTank = new Map();
    const now = Date.now();

    const ensure = (tid) => {
      if (!byTank.has(tid)) byTank.set(tid, emptySessionAudit());
      return byTank.get(tid);
    };

    const { rows } = await pool.query(
      `SELECT id, tank_id, activity_code, status, stop_reason, started_at, stopped_at, finished_at
       FROM machine_sessions
       WHERE tank_id = ANY($1::bigint[])
       ORDER BY tank_id, id`,
      [tankIds]
    );
    for (const row of rows) {
      const bucket = ensure(Number(row.tank_id));
      const code = String(row.activity_code || '').trim().toUpperCase();
      if (code === 'PART_COMPLETE') continue;
      if (code !== 'DOME_INSTALL') bucket.production_session_count += 1;
      const startMs = toMs(row.started_at);
      const endMs = toMs(row.finished_at) || toMs(row.stopped_at) || now;
      if (startMs != null && endMs > startMs) {
        const h = (endMs - startMs) / 3600000;
        if (h > bucket.longest_session_hours) bucket.longest_session_hours = h;
      }
      const st = normStatus(row.status);
      if (st === 'running') {
        bucket.open_running_count += 1;
        if (startMs != null && (now - startMs) / 3600000 > STALE_OPEN_SESSION_THRESHOLD_HOURS) {
          bucket.stale_open_session = true;
        }
      } else if (st === 'stopped') {
        bucket.open_stopped_count += 1;
        if (!row.stopped_at) bucket.missing_session_end = true;
        if (startMs != null && (now - startMs) / 3600000 > STALE_OPEN_SESSION_THRESHOLD_HOURS) {
          bucket.stale_open_session = true;
        }
      } else if (st === 'finished' && !row.finished_at) {
        bucket.missing_session_end = true;
      }
    }

    // Assembly / Testing / Correction stage sessions also contribute to review metrics.
    try {
      const { rows: stageRows } = await pool.query(
        `SELECT id, tank_id, stage, status, started_at, ended_at
         FROM stage_labor_sessions
         WHERE tank_id = ANY($1::bigint[])
         ORDER BY tank_id, id`,
        [tankIds]
      );
      for (const row of stageRows) {
        const bucket = ensure(Number(row.tank_id));
        const startMs = toMs(row.started_at);
        const endMs = toMs(row.ended_at) || now;
        if (startMs != null && endMs > startMs) {
          const h = (endMs - startMs) / 3600000;
          if (h > bucket.longest_session_hours) bucket.longest_session_hours = h;
        }
        const st = normStatus(row.status);
        const stage = String(row.stage || '').toUpperCase();
        if (st === 'active') {
          if (stage === 'CORRECTION') bucket.correction_stage_active = true;
          if (startMs != null && (now - startMs) / 3600000 > STALE_OPEN_SESSION_THRESHOLD_HOURS) {
            bucket.stale_open_session = true;
          }
        } else if (st === 'stopped') {
          if (!row.ended_at) bucket.missing_session_end = true;
          if (startMs != null && (now - startMs) / 3600000 > STALE_OPEN_SESSION_THRESHOLD_HOURS) {
            bucket.stale_open_session = true;
          }
        } else if (st === 'finished' && !row.ended_at) {
          bucket.missing_session_end = true;
        }
      }
    } catch (_err) {
      // stage_labor_sessions may be unavailable on older DBs.
    }

    return byTank;
  }

  async function collectEmployeeMembershipAudit(tankIds) {
    if (!tankIds.length) return new Map();
    const map = new Map();
    const { rows: stmRows } = await pool.query(
      `SELECT ms.tank_id, COUNT(*)::int AS n
       FROM session_team_members stm
       JOIN machine_sessions ms ON ms.id = stm.session_id
       WHERE ms.tank_id = ANY($1::bigint[])
       GROUP BY ms.tank_id`,
      [tankIds]
    );
    for (const r of stmRows) map.set(Number(r.tank_id), Number(r.n) || 0);

    try {
      const { rows: fwRows } = await pool.query(
        `SELECT tank_id, COUNT(*)::int AS n
         FROM fab_tank_workers
         WHERE tank_id = ANY($1::bigint[])
         GROUP BY tank_id`,
        [tankIds]
      );
      for (const r of fwRows) {
        const tid = Number(r.tank_id);
        map.set(tid, (map.get(tid) || 0) + (Number(r.n) || 0));
      }
    } catch (_err) {
      // Older DB may not have fab_tank_workers.
    }
    return map;
  }

  async function collectAssemblyTestingCtx(tankIds) {
    const out = new Map();
    if (!tankIds.length) return out;
    const { rows: asmRows } = await pool.query(
      `SELECT DISTINCT ON (tank_id)
              tank_id, status, notes, started_at, ended_at
       FROM stage_labor_sessions
       WHERE tank_id = ANY($1::bigint[]) AND UPPER(TRIM(COALESCE(stage, ''))) = 'ASSEMBLY'
       ORDER BY tank_id, (status='active') DESC, COALESCE(ended_at, started_at) DESC, id DESC`,
      [tankIds]
    );
    const { rows: lunchRows } = await pool.query(
      `SELECT DISTINCT tank_id
       FROM assembly_kiosk_tanks
       WHERE tank_id = ANY($1::bigint[]) AND left_at IS NULL AND status = 'lunch'`,
      [tankIds]
    );
    const { rows: testingRows } = await pool.query(
      `SELECT DISTINCT tank_id
       FROM test_attempts
       WHERE tank_id = ANY($1::bigint[])
         AND UPPER(TRIM(COALESCE(test_type, ''))) IN ('TESTING','VACUUM','BRINE')
         AND LOWER(TRIM(COALESCE(attempt_status, ''))) = 'in_progress'`,
      [tankIds]
    );
    const asmBy = new Map(asmRows.map((r) => [Number(r.tank_id), r]));
    const lunchSet = new Set(lunchRows.map((r) => Number(r.tank_id)));
    const testingSet = new Set(testingRows.map((r) => Number(r.tank_id)));
    for (const tid of tankIds) {
      const row = asmBy.get(tid);
      const st = normStatus(row && row.status);
      out.set(tid, {
        assembly_open_active: st === 'active',
        assembly_open_stopped: st === 'stopped',
        assembly_lunch: lunchSet.has(tid),
        testing_open: testingSet.has(tid),
      });
    }
    return out;
  }

  async function collectDomeInstallInfo(tankIds) {
    const map = new Map();
    if (!tankIds.length) return map;
    try {
      const { rows } = await pool.query(
        `SELECT DISTINCT ON (tank_id)
                tank_id, status, started_at, finished_at, cancelled_at
         FROM dome_installations
         WHERE tank_id = ANY($1::bigint[])
         ORDER BY tank_id, COALESCE(finished_at, cancelled_at, started_at, created_at) DESC, id DESC`,
        [tankIds]
      );
      for (const r of rows) map.set(Number(r.tank_id), r);
    } catch (_err) {
      // Optional table on older DBs.
    }
    return map;
  }

  async function collectBulkheadInfo(tankIds) {
    const map = new Map();
    if (!tankIds.length) return map;
    try {
      const { rows } = await pool.query(
        `SELECT id, tank_id, status, assigned_at, installed_at, cancelled_at, created_at
         FROM bulkhead_assignments
         WHERE tank_id = ANY($1::bigint[])
         ORDER BY tank_id, id`,
        [tankIds]
      );
      const byTank = new Map();
      for (const r of rows) {
        const tid = Number(r.tank_id);
        if (!byTank.has(tid)) byTank.set(tid, []);
        byTank.get(tid).push(r);
      }
      for (const [tid, list] of byTank) {
        const aggregated = aggregateBulkheadAssignments(list);
        if (aggregated) map.set(tid, aggregated);
      }
    } catch (_err) {
      // Optional table on older DBs.
    }
    return map;
  }

  /**
   * Aggregate QA/QC notes per tank WITHOUT joining into labor queries.
   * Sources (verified):
   * - alert_events (alert_type='qa_qc'): issue records + notes/resolution_note
   * - production_notes (note_type quality|correction): piece/tank quality notes
   * - tanks.qa_failure_note: tank-level QA failure note
   * - test_attempts.failure_note + test_attempt_notes.body: testing quality notes
   */
  async function collectQaQcAggregates(tankIds, tankById) {
    const map = new Map();
    for (const tid of tankIds) {
      map.set(tid, {
        notes: [],
        issue_count: 0,
        open_issues: 0,
        correction_status: '',
        latest_note_at: null,
      });
    }
    if (!tankIds.length) return map;

    const pushNote = (tid, entry) => {
      const bucket = map.get(tid);
      if (!bucket) return;
      const text = String(entry.text || '').trim();
      if (!text) return;
      bucket.notes.push({
        piece_number: entry.piece_number != null ? Number(entry.piece_number) : null,
        source: entry.source || 'NOTE',
        source_id: entry.source_id != null ? Number(entry.source_id) : null,
        state: entry.state || '',
        at: entry.at || null,
        text,
      });
      const atMs = toMs(entry.at);
      const latestMs = toMs(bucket.latest_note_at);
      if (atMs != null && (latestMs == null || atMs > latestMs)) {
        bucket.latest_note_at = entry.at;
      }
    };

    const { rows: alerts } = await pool.query(
      `SELECT id, tank_id, piece_number, status, notes, resolution_note, reported_at, resolved_at
       FROM alert_events
       WHERE tank_id = ANY($1::bigint[])
         AND alert_type = 'qa_qc'
       ORDER BY tank_id, reported_at ASC, id ASC`,
      [tankIds]
    );
    for (const a of alerts) {
      const tid = Number(a.tank_id);
      const bucket = map.get(tid);
      if (!bucket) continue;
      bucket.issue_count += 1;
      if (normStatus(a.status) === 'open') bucket.open_issues += 1;
      if (a.notes && String(a.notes).trim()) {
        pushNote(tid, {
          piece_number: a.piece_number,
          source: `QA Alert #${a.id}`,
          source_id: a.id,
          state: String(a.status || '').toUpperCase() || 'OPEN',
          at: a.reported_at,
          text: a.notes,
        });
      }
      if (a.resolution_note && String(a.resolution_note).trim()) {
        pushNote(tid, {
          piece_number: a.piece_number,
          source: `QA Resolution #${a.id}`,
          source_id: a.id,
          state: 'RESOLVED',
          at: a.resolved_at || a.reported_at,
          text: a.resolution_note,
        });
      }
    }

    const { rows: prodNotes } = await pool.query(
      `SELECT id, tank_id, piece_number, note_type, body, created_at
       FROM production_notes
       WHERE tank_id = ANY($1::bigint[])
         AND LOWER(TRIM(COALESCE(note_type, ''))) IN ('quality', 'correction')
       ORDER BY tank_id, created_at ASC, id ASC`,
      [tankIds]
    );
    for (const n of prodNotes) {
      pushNote(Number(n.tank_id), {
        piece_number: n.piece_number,
        source: `Production Note #${n.id}`,
        source_id: n.id,
        state: String(n.note_type || '').toUpperCase(),
        at: n.created_at,
        text: n.body,
      });
    }

    for (const tid of tankIds) {
      const tank = tankById.get(tid);
      if (tank && tank.qa_failure_note && String(tank.qa_failure_note).trim()) {
        pushNote(tid, {
          piece_number: null,
          source: 'QA Failure Note',
          source_id: null,
          state: 'FAIL',
          at: tank.qa_completed_at || tank.qa_started_at || tank.updated_at,
          text: tank.qa_failure_note,
        });
      }
    }

    try {
      const { rows: attempts } = await pool.query(
        `SELECT id, tank_id, test_type, result, attempt_status, failure_note, attempted_at, completed_at, started_at
         FROM test_attempts
         WHERE tank_id = ANY($1::bigint[])
           AND failure_note IS NOT NULL
           AND TRIM(failure_note) <> ''
         ORDER BY tank_id, COALESCE(completed_at, attempted_at, started_at) ASC, id ASC`,
        [tankIds]
      );
      for (const a of attempts) {
        const typ = String(a.test_type || 'TESTING').toUpperCase();
        const res = String(a.result || a.attempt_status || '').toUpperCase() || 'NOTE';
        pushNote(Number(a.tank_id), {
          piece_number: null,
          source: `Testing ${typ} #${a.id}`,
          source_id: a.id,
          state: res,
          at: a.completed_at || a.attempted_at || a.started_at,
          text: a.failure_note,
        });
      }

      const { rows: tan } = await pool.query(
        `SELECT n.id, n.tank_id, n.body, n.created_at, n.test_attempt_id, ta.test_type
         FROM test_attempt_notes n
         LEFT JOIN test_attempts ta ON ta.id = n.test_attempt_id
         WHERE n.tank_id = ANY($1::bigint[])
         ORDER BY n.tank_id, n.created_at ASC, n.id ASC`,
        [tankIds]
      );
      for (const n of tan) {
        const typ = String(n.test_type || 'TESTING').toUpperCase();
        pushNote(Number(n.tank_id), {
          piece_number: null,
          source: `Testing Note #${n.id} (${typ})`,
          source_id: n.id,
          state: 'NOTE',
          at: n.created_at,
          text: n.body,
        });
      }
    } catch (_err) {
      // Optional Phase 2 tables.
    }

    for (const [, bucket] of map.entries()) {
      bucket.notes.sort((a, b) => {
        const am = toMs(a.at) || 0;
        const bm = toMs(b.at) || 0;
        if (am !== bm) return am - bm;
        const aid = a.source_id == null ? 0 : a.source_id;
        const bid = b.source_id == null ? 0 : b.source_id;
        if (aid !== bid) return aid - bid;
        return String(a.source).localeCompare(String(b.source));
      });
    }

    return map;
  }

  /**
   * Tank-level QA/QC correction status for planning export.
   *
   * OPEN — one or more open qa_qc alert_events remain.
   * CORRECTION_IN_PROGRESS — active CORRECTION stage labor, or rework/correction tank status.
   * PENDING_REINSPECTION — QA failed / qa_result=fail (alerts may already be closed).
   * CORRECTION_COMPLETED — all qa_qc alerts resolved, but final QA pass is not recorded yet.
   * RESOLVED — all alerts resolved and tanks.qa_result=pass with qa_completed_at.
   *
   * Blank when there are no alert_events issue records (notes/testing failures alone
   * do not invent a correction lifecycle status).
   */
  function deriveCorrectionStatus(tank, qaBucket, sessionAudit) {
    const hasIssueRecords = Number(qaBucket.issue_count) > 0;
    const openIssues = Number(qaBucket.open_issues) || 0;
    const st = normStatus(tank.status);
    const qaResult = normStatus(tank.qa_result);
    const hasNotes = (qaBucket.notes || []).length > 0;

    if (openIssues > 0) return 'OPEN';
    if (sessionAudit && sessionAudit.correction_stage_active) return 'CORRECTION_IN_PROGRESS';
    if (st === 'qa_failed' || qaResult === 'fail') return 'PENDING_REINSPECTION';
    if (st === 'rework' || st === 'rework_required' || st === 'correction') return 'CORRECTION_IN_PROGRESS';
    if (hasIssueRecords && qaResult === 'pass' && tank.qa_completed_at) return 'RESOLVED';
    if (hasIssueRecords && openIssues === 0) return 'CORRECTION_COMPLETED';
    if (!hasIssueRecords && !hasNotes) return '';
    if (!hasIssueRecords && hasNotes) return '';
    return '';
  }

  function serializeQaNotes(notes) {
    if (!notes || !notes.length) return '';
    return notes
      .map((n) => {
        const label = pieceLabel(n.piece_number);
        const state = n.state ? ` | ${n.state}` : '';
        const when = isoOrBlank(n.at);
        const whenPart = when ? ` | ${when}` : '';
        return `[${label} | ${n.source}${state}${whenPart}] ${String(n.text).replace(/\r?\n/g, ' ').trim()}`;
      })
      .join('\n');
  }

  function serializeAffectedParts(notes) {
    if (!notes || !notes.length) return '';
    const parts = [];
    const seen = new Set();
    for (const n of notes) {
      const label = pieceLabel(n.piece_number);
      if (seen.has(label)) continue;
      seen.add(label);
      parts.push(label);
    }
    return parts.join('; ');
  }

  function stageTestingLaborMs(stageLabor) {
    const byStage = Array.isArray(stageLabor && stageLabor.by_stage) ? stageLabor.by_stage : [];
    return byStage
      .filter((x) => String(x.stage || '').toUpperCase() === 'TESTING')
      .reduce((s, x) => s + (Number(x.total_ms) || 0), 0);
  }

  function stageAssemblyLaborMs(stageLabor) {
    const byStage = Array.isArray(stageLabor && stageLabor.by_stage) ? stageLabor.by_stage : [];
    return byStage
      .filter((x) => {
        const st = String(x.stage || '').toUpperCase();
        return st === 'ASSEMBLY' || st === 'CORRECTION';
      })
      .reduce((s, x) => s + (Number(x.total_ms) || 0), 0);
  }

  async function buildReport(options = {}) {
    if (!phase1 || !phase2 || !tankDepartments) {
      return {
        ok: false,
        status: 500,
        body: { ok: false, error: 'missing_dependencies', message: 'Planning export dependencies are unavailable.' },
      };
    }

    const scopeRaw = String(options.scope || 'date_range').trim().toLowerCase();
    const scope =
      scopeRaw === 'active_snapshot' ||
      scopeRaw === 'recently_completed' ||
      scopeRaw === 'hybrid_snapshot'
        ? scopeRaw
        : 'date_range';
    const startDate = String(options.startDate || '').trim();
    const endDate = String(options.endDate || '').trim();
    if (!isYyyyMmDd(startDate) || !isYyyyMmDd(endDate)) {
      return {
        ok: false,
        status: 400,
        body: { ok: false, error: 'invalid_date', message: 'start and end must be YYYY-MM-DD.' },
      };
    }
    if (endDate < startDate) {
      return {
        ok: false,
        status: 400,
        body: { ok: false, error: 'invalid_range', message: 'end must be greater than or equal to start.' },
      };
    }

    const bounds = await chicagoBounds(startDate, endDate);
    if (!bounds) {
      return {
        ok: false,
        status: 400,
        body: { ok: false, error: 'invalid_bounds', message: 'Could not compute America/Chicago range bounds.' },
      };
    }

    const tankRows = await listCandidateTanks(scope, bounds);
    const tankIds = tankRows.map((r) => Number(r.id)).filter((n) => Number.isInteger(n) && n > 0);
    if (!tankIds.length) {
      return {
        ok: true,
        status: 200,
        body: {
          ok: true,
          report: 'production_planning_export',
          schema_version: 'planning_export_v1.1',
          scope,
          start_date: startDate,
          end_date: endDate,
          timezone: 'America/Chicago',
          long_session_threshold_hours: Number(options.longSessionThresholdHours) || LONG_SESSION_THRESHOLD_HOURS,
          columns: CSV_COLUMNS.slice(),
          rows: [],
          generated_at: nowIso(),
        },
      };
    }

    const tankById = new Map(tankRows.map((t) => [Number(t.id), t]));

    const [
      pieceCounts,
      sessionAudit,
      membershipAudit,
      stageCtx,
      domeInfo,
      bulkInfo,
      deptMap,
      qaAgg,
    ] = await Promise.all([
      collectPieceCounts(tankIds),
      collectSessionAudit(tankIds),
      collectEmployeeMembershipAudit(tankIds),
      collectAssemblyTestingCtx(tankIds),
      collectDomeInstallInfo(tankIds),
      collectBulkheadInfo(tankIds),
      tankDepartments.tankDepartmentSummaries(tankIds),
      collectQaQcAggregates(tankIds, tankById),
    ]);

    // Attach session context for correction status after aggregates exist.
    for (const tid of tankIds) {
      const bucket = qaAgg.get(tid);
      if (!bucket) continue;
      bucket.correction_status = deriveCorrectionStatus(
        tankById.get(tid) || {},
        bucket,
        sessionAudit.get(tid) || emptySessionAudit()
      );
    }

    const rows = [];
    const longSessionThresholdHours =
      Number.isFinite(Number(options.longSessionThresholdHours)) && Number(options.longSessionThresholdHours) > 0
        ? Number(options.longSessionThresholdHours)
        : LONG_SESSION_THRESHOLD_HOURS;

    for (const tank of tankRows) {
      const tid = Number(tank.id);
      const piece = pieceCounts.get(tid) || { piece_count: Number(tank.piece_count) || 0, completed_count: 0 };
      const sess = sessionAudit.get(tid) || emptySessionAudit();
      const stage = stageCtx.get(tid) || {
        assembly_open_active: false,
        assembly_open_stopped: false,
        assembly_lunch: false,
        testing_open: false,
      };

      const [fabLabor, stageLabor] = await Promise.all([
        phase1.fetchTankProductionLabor(tid).catch(() => null),
        phase2.computeStageLaborForTank(tid).catch(() => null),
      ]);

      const fabProductionMs = Number(fabLabor && fabLabor.total_running_ms) || 0;
      const fabLaborMs = Number(fabLabor && fabLabor.total_labor_ms) || 0;
      const assemblyDurationMs = Number(phase2.computeAssemblyDurationMs(tank)) || 0;
      const assemblyLaborMs = stageAssemblyLaborMs(stageLabor);
      const testingDurationMs = Number(phase2.computeTestingElapsedMs(tank)) || 0;
      const testingLaborMs = stageTestingLaborMs(stageLabor);

      const dome = domeInfo.get(tid) || null;
      const bulk = bulkInfo.get(tid) || null;
      const dept = deptMap.get(tid) || {};
      const qa = qaAgg.get(tid) || {
        notes: [],
        issue_count: 0,
        open_issues: 0,
        correction_status: '',
        latest_note_at: null,
      };

      const fabStatus = normalizeFabStatus(tank, piece, sess, fabLabor);
      const assemblyStatus = normalizeAssemblyStatus(tank, stage);
      const testingStatus = normalizeTestingStatus(tank, stage);
      const qaStatus = normalizeQaStatus(tank);
      const productionStatus = normalizeOverallStatus(tank, fabStatus, assemblyStatus, testingStatus, qaStatus);
      const domeStatus = normalizeDomeInstallStatus(dome);
      const bulkStatus = normalizeBulkheadStatus(bulk);

      const missingMembership = (sess.production_session_count || 0) > 0 && (membershipAudit.get(tid) || 0) <= 0;
      const overlapRemovedMs =
        Number(
          fabLabor &&
            fabLabor.fab_workflow_breakdown &&
            fabLabor.fab_workflow_breakdown.reconciliation &&
            fabLabor.fab_workflow_breakdown.reconciliation.overlap_removed_ms
        ) || 0;
      const flags = buildFlags(tank, {
        longSessionThresholdHours,
        longest_session_hours: sess.longest_session_hours,
        stale_open_session: sess.stale_open_session,
        missing_session_end: sess.missing_session_end,
        missing_employee_membership: missingMembership,
        overlapping_labor_interval: overlapRemovedMs > 0,
        inconsistent_timestamps: hasInconsistentTimestamps(tank),
        missing_completion_timestamp: hasMissingCompletionTimestamp(tank, {
          fabStatus,
          assemblyStatus,
          testingStatus,
          qaStatus,
        }),
      });

      rows.push({
        tank_number: tank.tank_number || '',
        customer: tank.customer || '',
        model: tank.model || '',
        piece_count: Number(piece.piece_count || tank.piece_count || 0) || '',
        production_status: productionStatus,

        fab_status: fabStatus,
        fab_started_at: isoOrBlank(tank.first_scanned_at),
        fab_finished_at: isoOrBlank(tank.fab_completed_at),
        fab_production_hours: formatHours2(fabProductionMs),
        fab_labor_hours: formatHours2(fabLaborMs),

        assembly_status: assemblyStatus,
        assembly_started_at: isoOrBlank(tank.assembly_started_at),
        assembly_finished_at: isoOrBlank(tank.assembly_completed_at),
        assembly_duration_hours: formatHours2(assemblyDurationMs),
        assembly_labor_hours: formatHours2(assemblyLaborMs),

        testing_required: tank.requires_test ? 'TRUE' : 'FALSE',
        testing_status: testingStatus,
        testing_started_at: isoOrBlank(tank.testing_started_at),
        testing_finished_at: isoOrBlank(tank.testing_completed_at),
        testing_duration_hours: formatHours2(testingDurationMs),
        testing_labor_hours: testingLaborMs > 0 ? formatHours2(testingLaborMs) : '',

        qa_qc_status: qaStatus,
        qa_qc_started_at: isoOrBlank(tank.qa_started_at),
        qa_qc_finished_at: isoOrBlank(tank.qa_completed_at),

        dome_install_status: domeStatus,
        dome_install_finished_at: isoOrBlank(dome && dome.finished_at),

        bulkhead_status: bulkStatus,
        bulkhead_finished_at: isoOrBlank(bulk && bulk.installed_at),

        tank_finished_at: isoOrBlank(tank.completed_at),
        total_labor_hours: formatHours2(fabLaborMs + assemblyLaborMs + testingLaborMs),

        data_review_required: flags.length ? 'TRUE' : 'FALSE',
        data_review_flags: flags.join('|'),
        longest_session_hours: sess.longest_session_hours ? Number(sess.longest_session_hours).toFixed(2) : '',
        last_updated_at: isoOrBlank(tank.updated_at),

        qa_qc_notes: serializeQaNotes(qa.notes),
        qa_qc_affected_parts: serializeAffectedParts(qa.notes),
        qa_qc_issue_count: String(Number(qa.issue_count) || 0),
        qa_qc_open_issues: String(Number(qa.open_issues) || 0),
        qa_qc_latest_note_at: isoOrBlank(qa.latest_note_at),
        qa_qc_correction_status: qa.correction_status || '',

        _meta: {
          tank_id: tid,
          completed_piece_count: Number(piece.completed_count || 0),
          department_codes: Array.isArray(dept.codes) ? dept.codes : [],
          completion_blockers: Array.isArray(dept.completion_blockers)
            ? dept.completion_blockers.map((b) => b.code).join('|')
            : '',
          export_semantics: {
            fab_production_hours: 'FAB running/production time from canonical FAB labor engine.',
            fab_labor_hours: 'FAB employee labor hours from canonical FAB labor engine (deduplicated per employee intervals).',
            assembly_duration_hours:
              'Assembly elapsed wall-clock duration (CONFIRM TANK to finish/remove/now); includes waiting/overnight/weekend time.',
            assembly_labor_hours: 'Assembly + Correction participant labor hours.',
            testing_duration_hours: 'Testing elapsed wall-clock duration.',
            testing_labor_hours: 'Testing participant labor hours (blank when no testing participant intervals).',
            total_labor_hours:
              'Sum of FAB + Assembly + Testing labor hours; excludes independent Dome Shop / Bulkhead manufacturing labor. Dome Install labor already covered by FAB sessions is not added again.',
            qa_qc_notes:
              'Human-readable aggregated QA/QC notes from alert_events, quality/correction production_notes, tanks.qa_failure_note, and testing failure/notes. One row per tank.',
            qa_qc_issue_count:
              'Count of distinct alert_events rows with alert_type=qa_qc for the tank. Does NOT count testing failure notes, production_notes, or tanks.qa_failure_note. A tank may therefore show Testing Failure Notes while Issue Count remains 0.',
            qa_qc_open_issues: 'Count of those qa_qc alert_events still in status=open.',
            qa_qc_correction_status:
              'OPEN | CORRECTION_IN_PROGRESS | PENDING_REINSPECTION | CORRECTION_COMPLETED | RESOLVED. CORRECTION_COMPLETED means alerts are closed but final QA pass is not recorded; RESOLVED requires qa_result=pass and qa_completed_at.',
          },
        },
      });
    }

    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        report: 'production_planning_export',
        schema_version: 'planning_export_v1.1',
        scope,
        start_date: startDate,
        end_date: endDate,
        timezone: 'America/Chicago',
        long_session_threshold_hours: longSessionThresholdHours,
        stale_open_session_threshold_hours: STALE_OPEN_SESSION_THRESHOLD_HOURS,
        columns: CSV_COLUMNS.slice(),
        rows,
        generated_at: nowIso(),
      },
    };
  }

  function buildCsv(reportBody) {
    const rows = (reportBody && reportBody.rows) || [];
    const header = CSV_COLUMNS.slice();
    const lines = [header.map(csvCell).join(',')];
    for (const r of rows) {
      lines.push(
        [
          r.tank_number,
          r.customer,
          r.model,
          r.piece_count,
          r.production_status,
          r.fab_status,
          r.fab_started_at,
          r.fab_finished_at,
          r.fab_production_hours,
          r.fab_labor_hours,
          r.assembly_status,
          r.assembly_started_at,
          r.assembly_finished_at,
          r.assembly_duration_hours,
          r.assembly_labor_hours,
          r.testing_required,
          r.testing_status,
          r.testing_started_at,
          r.testing_finished_at,
          r.testing_duration_hours,
          r.testing_labor_hours,
          r.qa_qc_status,
          r.qa_qc_started_at,
          r.qa_qc_finished_at,
          r.dome_install_status,
          r.dome_install_finished_at,
          r.bulkhead_status,
          r.bulkhead_finished_at,
          r.tank_finished_at,
          r.total_labor_hours,
          r.data_review_required,
          r.data_review_flags,
          r.longest_session_hours,
          r.last_updated_at,
          r.qa_qc_notes,
          r.qa_qc_affected_parts,
          r.qa_qc_issue_count,
          r.qa_qc_open_issues,
          r.qa_qc_latest_note_at,
          r.qa_qc_correction_status,
        ]
          .map(csvCell)
          .join(',')
      );
    }
    return `${lines.join('\r\n')}\r\n`;
  }

  return {
    STATUS,
    CSV_COLUMNS,
    buildReport,
    buildCsv,
    // Exported for unit-style fixture tests.
    normalizeOverallStatus,
    serializeQaNotes,
    csvSafeText,
  };
}

module.exports = {
  createProductionPlanningExport,
};
