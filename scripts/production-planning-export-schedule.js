'use strict';

/**
 * Timezone-aware schedule helpers for America/Chicago (or other IANA zones).
 * Uses Intl only — no fixed UTC offsets / no OS timezone dependency.
 *
 * Phase 4.4: independent daily + weekly occurrence evaluation.
 */

const WEEKDAY_INDEX = {
  Sunday: 0,
  Monday: 1,
  Tuesday: 2,
  Wednesday: 3,
  Thursday: 4,
  Friday: 5,
  Saturday: 6,
};

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Default catch-up: remainder of the local calendar day after the due minute (capped). */
const DEFAULT_CATCH_UP_MINUTES = 12 * 60; // 12 hours after due time, same local day still required

function zonedParts(date, timeZone) {
  const d = date instanceof Date ? date : new Date(date);
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: weekdayMap[parts.weekday],
    ymd: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function isoWeekKey(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((utc - yearStart) / 86400000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${pad2(week)}`;
}

function minutesOfDay(hour, minute) {
  return Number(hour) * 60 + Number(minute);
}

function parseHhMm(v, fallback = '23:00') {
  const s = String(v || fallback).trim();
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s);
  if (!m) return { hh: 23, mm: 0, text: '23:00' };
  return { hh: Number(m[1]), mm: Number(m[2]), text: `${pad2(Number(m[1]))}:${pad2(Number(m[2]))}` };
}

/**
 * Occurrence base identity (schedule slot). Format/destination are NOT included so a
 * mid-day settings change cannot silently create a second scheduled export for the
 * same local day / week slot. Publication paths remain format-aware separately.
 */
function buildOccurrenceBase(scheduleType, timeZone, now = new Date(), weeklyDay = 'Sunday') {
  const tz = timeZone || 'America/Chicago';
  const parts = zonedParts(now, tz);
  const type = String(scheduleType || 'daily').toLowerCase() === 'weekly' ? 'weekly' : 'daily';
  if (type === 'weekly') {
    const day = WEEKDAY_NAMES.includes(weeklyDay) ? weeklyDay : 'Sunday';
    return `weekly:${tz}:${isoWeekKey(parts.ymd)}:${day}`;
  }
  return `daily:${tz}:${parts.ymd}`;
}

/**
 * Full scheduled execution key recorded on jobs (includes format + destination for
 * lock/history diagnostics). Duplicate prevention uses occurrence base matching.
 */
function buildScheduledExecutionKey(cfg, now = new Date()) {
  const tz = cfg.timezone || 'America/Chicago';
  const scheduleType =
    cfg.scheduleType ||
    (String(cfg.frequency || 'daily').toLowerCase() === 'weekly' ? 'weekly' : 'daily');
  const base = buildOccurrenceBase(scheduleType, tz, now, cfg.weeklyDay || 'Sunday');
  const format = String(cfg.exportFormat || cfg.export_format || 'combined_csv').trim().toLowerCase();
  const dest = String(cfg.destination || cfg.destination_provider || 'local').trim().toLowerCase();
  return `${base}:fmt=${format}:dest=${dest}`;
}

/** Legacy helper — exact local minute. Prefer evaluateScheduleOccurrence. */
function shouldRunScheduledNow(cfg, now = new Date()) {
  return shouldRunScheduledOccurrence(cfg, now, { exactMinute: true });
}

/**
 * Single-frequency occurrence check (legacy job path).
 * Prefer evaluateDualSchedules / evaluateScheduleOccurrence for Phase 4.4.
 */
function shouldRunScheduledOccurrence(cfg, now = new Date(), opts = {}) {
  if (!cfg.automaticExportEnabled && !opts.ignoreAutomaticFlag) {
    return { ok: false, reason: 'automatic_export_disabled', key: null };
  }
  const scheduleType =
    cfg.scheduleType ||
    (String(cfg.frequency || 'daily').toLowerCase() === 'weekly' ? 'weekly' : 'daily');
  return evaluateScheduleOccurrence(
    {
      scheduleType,
      enabled: true,
      timezone: cfg.timezone || 'America/Chicago',
      localTime: cfg.localTime || '23:00',
      weeklyDay: cfg.weeklyDay || 'Sunday',
      exportFormat: cfg.exportFormat || 'combined_csv',
      destination: cfg.destination || 'local',
      catchUpMinutes:
        cfg.catchUpMinutes != null ? cfg.catchUpMinutes : cfg.catch_up_window_minutes != null
          ? cfg.catch_up_window_minutes
          : DEFAULT_CATCH_UP_MINUTES,
    },
    now,
    opts
  );
}

/**
 * Evaluate one schedule (daily or weekly) for due / missed / expired.
 *
 * DST notes:
 * - Occurrence identity is local calendar date (daily) or ISO week+weekday (weekly),
 *   so fall-back repeated wall-clock hours cannot create two daily identities.
 * - Spring-forward nonexistent times (e.g. 02:30) never match a real local minute;
 *   evaluate as after the gap once local time exists past dueMin on that YMD.
 * - Snapshot / as_of is always the actual execution instant (caller), never backdated.
 */
function evaluateScheduleOccurrence(schedule, now = new Date(), opts = {}) {
  const type = String(schedule.scheduleType || 'daily').toLowerCase() === 'weekly' ? 'weekly' : 'daily';
  const tz = schedule.timezone || 'America/Chicago';
  const parts = zonedParts(now, tz);
  const { hh, mm, text: localTime } = parseHhMm(schedule.localTime || '23:00');
  const weeklyDay = schedule.weeklyDay || 'Sunday';
  const base = buildOccurrenceBase(type, tz, now, weeklyDay);
  const key = buildScheduledExecutionKey(
    {
      scheduleType: type,
      timezone: tz,
      weeklyDay,
      exportFormat: schedule.exportFormat || 'combined_csv',
      destination: schedule.destination || 'local',
      frequency: type,
      localTime,
    },
    now
  );

  if (schedule.enabled === false) {
    return { ok: false, reason: 'schedule_disabled', key, occurrence_base: base, parts, scheduleType: type };
  }

  if (type === 'weekly') {
    const want = WEEKDAY_INDEX[weeklyDay];
    if (want == null || parts.weekday !== want) {
      return {
        ok: false,
        reason: 'wrong_weekday',
        key,
        occurrence_base: base,
        parts,
        scheduleType: type,
        local_time: localTime,
      };
    }
  }

  const nowMin = minutesOfDay(parts.hour, parts.minute);
  const dueMin = minutesOfDay(hh, mm);
  const catchUp = Number.isFinite(Number(schedule.catchUpMinutes))
    ? Number(schedule.catchUpMinutes)
    : DEFAULT_CATCH_UP_MINUTES;

  if (opts.exactMinute) {
    if (parts.hour !== hh || parts.minute !== mm) {
      return {
        ok: false,
        reason: 'outside_local_time_window',
        key,
        occurrence_base: base,
        parts,
        scheduleType: type,
        local_time: localTime,
      };
    }
    return {
      ok: true,
      reason: 'due',
      key,
      occurrence_base: base,
      parts,
      scheduleType: type,
      local_time: localTime,
      missed: false,
      scheduled_local: `${parts.ymd} ${localTime}`,
    };
  }

  if (nowMin < dueMin) {
    return {
      ok: false,
      reason: 'before_local_time',
      key,
      occurrence_base: base,
      parts,
      scheduleType: type,
      local_time: localTime,
      scheduled_local: `${parts.ymd} ${localTime}`,
    };
  }

  const lag = nowMin - dueMin;
  if (lag > catchUp) {
    return {
      ok: false,
      reason: 'catch_up_window_expired',
      key,
      occurrence_base: base,
      parts,
      scheduleType: type,
      local_time: localTime,
      catch_up_minutes: catchUp,
      lag_minutes: lag,
      scheduled_local: `${parts.ymd} ${localTime}`,
    };
  }

  const missed = lag > 0;
  return {
    ok: true,
    reason: missed ? 'missed_schedule_recovery' : 'due',
    key,
    occurrence_base: base,
    parts,
    scheduleType: type,
    local_time: localTime,
    missed,
    catch_up_minutes: catchUp,
    lag_minutes: lag,
    scheduled_local: `${parts.ymd} ${localTime}`,
    note: missed
      ? 'Occurrence recovered after scheduled local time; snapshot as_of is the actual execution time, not the original due minute.'
      : null,
  };
}

/**
 * Independent daily + weekly evaluation. Both may be due simultaneously.
 */
function evaluateDualSchedules(settingsOrCfg = {}, now = new Date(), opts = {}) {
  const tz = settingsOrCfg.timezone || 'America/Chicago';
  const exportFormat =
    settingsOrCfg.exportFormat || settingsOrCfg.export_format || 'combined_csv';
  const destination =
    settingsOrCfg.destination || settingsOrCfg.destination_provider || 'local';
  const catchUp =
    settingsOrCfg.catchUpMinutes != null
      ? settingsOrCfg.catchUpMinutes
      : settingsOrCfg.catch_up_window_minutes != null
        ? settingsOrCfg.catch_up_window_minutes
        : DEFAULT_CATCH_UP_MINUTES;

  const autoOn = !!(
    settingsOrCfg.automaticExportEnabled != null
      ? settingsOrCfg.automaticExportEnabled
      : settingsOrCfg.automatic_export_enabled
  );

  const dailyEnabled = !!(
    settingsOrCfg.daily_export_enabled != null
      ? settingsOrCfg.daily_export_enabled
      : settingsOrCfg.dailyExportEnabled != null
        ? settingsOrCfg.dailyExportEnabled
        : String(settingsOrCfg.frequency || '').toLowerCase() === 'daily' ||
          settingsOrCfg.frequency == null
  );
  const weeklyEnabled = !!(
    settingsOrCfg.weekly_export_enabled != null
      ? settingsOrCfg.weekly_export_enabled
      : settingsOrCfg.weeklyExportEnabled != null
        ? settingsOrCfg.weeklyExportEnabled
        : String(settingsOrCfg.frequency || '').toLowerCase() === 'weekly'
  );

  const dailyTime =
    settingsOrCfg.daily_export_time ||
    settingsOrCfg.dailyExportTime ||
    settingsOrCfg.localTime ||
    settingsOrCfg.local_time ||
    '23:00';
  const weeklyTime =
    settingsOrCfg.weekly_export_time ||
    settingsOrCfg.weeklyExportTime ||
    settingsOrCfg.localTime ||
    settingsOrCfg.local_time ||
    '23:00';
  const weeklyDay = settingsOrCfg.weekly_day || settingsOrCfg.weeklyDay || 'Sunday';

  if (!autoOn && !opts.ignoreAutomaticFlag) {
    return {
      automatic_export_enabled: false,
      due: [],
      daily: { ok: false, reason: 'automatic_export_disabled', scheduleType: 'daily' },
      weekly: { ok: false, reason: 'automatic_export_disabled', scheduleType: 'weekly' },
    };
  }

  const daily = evaluateScheduleOccurrence(
    {
      scheduleType: 'daily',
      enabled: dailyEnabled,
      timezone: tz,
      localTime: dailyTime,
      weeklyDay,
      exportFormat,
      destination,
      catchUpMinutes: catchUp,
    },
    now,
    opts
  );
  const weekly = evaluateScheduleOccurrence(
    {
      scheduleType: 'weekly',
      enabled: weeklyEnabled,
      timezone: tz,
      localTime: weeklyTime,
      weeklyDay,
      exportFormat,
      destination,
      catchUpMinutes: catchUp,
    },
    now,
    opts
  );

  const due = [];
  if (daily.ok) due.push(daily);
  if (weekly.ok) due.push(weekly);

  return {
    automatic_export_enabled: autoOn,
    timezone: tz,
    export_format: exportFormat,
    destination,
    catch_up_window_minutes: catchUp,
    daily,
    weekly,
    due,
  };
}

function occurrenceBaseFromKey(scheduledExecutionKey) {
  const key = String(scheduledExecutionKey || '');
  const idx = key.indexOf(':fmt=');
  if (idx > 0) return key.slice(0, idx);
  return key || null;
}

function matchesOccurrenceBase(scheduledExecutionKey, occurrenceBase) {
  if (!scheduledExecutionKey || !occurrenceBase) return false;
  const key = String(scheduledExecutionKey);
  const base = String(occurrenceBase);
  return key === base || key.startsWith(`${base}:`);
}

function nextOccurrenceHint(scheduleType, settings, now = new Date()) {
  const type = String(scheduleType || 'daily').toLowerCase() === 'weekly' ? 'weekly' : 'daily';
  const tz = settings.timezone || 'America/Chicago';
  const parts = zonedParts(now, tz);
  const time =
    type === 'weekly'
      ? settings.weekly_export_time || settings.weeklyExportTime || settings.local_time || '23:00'
      : settings.daily_export_time || settings.dailyExportTime || settings.local_time || '23:00';
  const { hh, mm, text } = parseHhMm(time);
  const weeklyDay = settings.weekly_day || settings.weeklyDay || 'Sunday';
  const enabled =
    type === 'weekly'
      ? !!(settings.weekly_export_enabled != null
          ? settings.weekly_export_enabled
          : settings.weeklyExportEnabled)
      : !!(settings.daily_export_enabled != null
          ? settings.daily_export_enabled
          : settings.dailyExportEnabled);

  if (!enabled) {
    return { enabled: false, next_local: null, scheduleType: type, timezone: tz };
  }

  let ymd = parts.ymd;
  const nowMin = minutesOfDay(parts.hour, parts.minute);
  const dueMin = minutesOfDay(hh, mm);

  if (type === 'daily') {
    if (nowMin >= dueMin) ymd = addDaysYmd(ymd, 1);
    return {
      enabled: true,
      scheduleType: 'daily',
      timezone: tz,
      local_time: text,
      next_local: `${ymd} ${text} ${tz}`,
    };
  }

  const want = WEEKDAY_INDEX[weeklyDay] ?? 0;
  let delta = (want - parts.weekday + 7) % 7;
  if (delta === 0 && nowMin >= dueMin) delta = 7;
  ymd = addDaysYmd(parts.ymd, delta);
  return {
    enabled: true,
    scheduleType: 'weekly',
    timezone: tz,
    weekly_day: weeklyDay,
    local_time: text,
    next_local: `${ymd} ${text} ${tz}`,
  };
}

function nextScheduledLocalHint(cfg, now = new Date()) {
  const tz = cfg.timezone || 'America/Chicago';
  const parts = zonedParts(now, tz);
  return {
    timezone: tz,
    frequency: cfg.frequency || 'daily',
    local_time: cfg.localTime || '23:00',
    weekly_day: cfg.weeklyDay || 'Sunday',
    current_local: `${parts.ymd} ${pad2(parts.hour)}:${pad2(parts.minute)}`,
    automatic_export_enabled: !!cfg.automaticExportEnabled,
    note: 'Next run is evaluated in the configured timezone by the scheduler tick; external UTC cron only polls.',
  };
}

function datedFilenameForLocalDay(ymd, pattern = 'history/production-planning-YYYY-MM-DD.csv') {
  return String(pattern).replace('YYYY-MM-DD', ymd);
}

function addDaysYmd(ymd, deltaDays) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

module.exports = {
  WEEKDAY_INDEX,
  WEEKDAY_NAMES,
  DEFAULT_CATCH_UP_MINUTES,
  zonedParts,
  buildOccurrenceBase,
  buildScheduledExecutionKey,
  shouldRunScheduledNow,
  shouldRunScheduledOccurrence,
  evaluateScheduleOccurrence,
  evaluateDualSchedules,
  occurrenceBaseFromKey,
  matchesOccurrenceBase,
  nextOccurrenceHint,
  nextScheduledLocalHint,
  datedFilenameForLocalDay,
  addDaysYmd,
  isoWeekKey,
  parseHhMm,
};
