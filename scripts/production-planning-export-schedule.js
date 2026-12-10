'use strict';

/**
 * Timezone-aware schedule helpers for America/Chicago (or other IANA zones).
 * Uses Intl only — no fixed UTC offsets.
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
  // ISO week from local Y-M-D parts (timezone already applied).
  const [y, m, d] = ymd.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((utc - yearStart) / 86400000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${pad2(week)}`;
}

/**
 * Unique key for one intended schedule occurrence (not wall-clock execution time).
 * Daily keys are one per local calendar date, so DST repeated hours cannot create duplicates.
 */
function buildScheduledExecutionKey(cfg, now = new Date()) {
  const tz = cfg.timezone || 'America/Chicago';
  const parts = zonedParts(now, tz);
  if (String(cfg.frequency).toLowerCase() === 'weekly') {
    return `weekly:${tz}:${isoWeekKey(parts.ymd)}:${cfg.weeklyDay}`;
  }
  return `daily:${tz}:${parts.ymd}`;
}

function minutesOfDay(hour, minute) {
  return Number(hour) * 60 + Number(minute);
}

/**
 * Exact-minute due check (legacy/strict). Prefer shouldRunScheduledOccurrence
 * for GitHub Actions, which can delay several minutes.
 */
function shouldRunScheduledNow(cfg, now = new Date()) {
  return shouldRunScheduledOccurrence(cfg, now, { exactMinute: true });
}

/**
 * Timezone-aware occurrence check with missed-schedule recovery.
 * GitHub Actions cron is UTC and may start late; catch up after the local
 * scheduled time on the same local calendar day / weekly day.
 */
function shouldRunScheduledOccurrence(cfg, now = new Date(), opts = {}) {
  if (!cfg.automaticExportEnabled) {
    return { ok: false, reason: 'automatic_export_disabled', key: null };
  }
  const tz = cfg.timezone || 'America/Chicago';
  const parts = zonedParts(now, tz);
  const [hh, mm] = String(cfg.localTime || '23:00').split(':').map(Number);
  const key = buildScheduledExecutionKey(cfg, now);
  if (String(cfg.frequency).toLowerCase() === 'weekly') {
    const want = WEEKDAY_INDEX[cfg.weeklyDay];
    if (parts.weekday !== want) {
      return { ok: false, reason: 'wrong_weekday', key, parts };
    }
  }
  const nowMin = minutesOfDay(parts.hour, parts.minute);
  const dueMin = minutesOfDay(hh, mm);
  if (opts.exactMinute) {
    if (parts.hour !== hh || parts.minute !== mm) {
      return { ok: false, reason: 'outside_local_time_window', key, parts };
    }
    return { ok: true, reason: 'due', key, parts };
  }
  if (nowMin < dueMin) {
    return { ok: false, reason: 'before_local_time', key, parts };
  }
  const missed = nowMin > dueMin;
  return { ok: true, reason: missed ? 'missed_schedule_recovery' : 'due', key, parts, missed };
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
    note: 'Next run is evaluated in the configured timezone by the job runner; GitHub Actions cron is UTC and may start late.',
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
  zonedParts,
  buildScheduledExecutionKey,
  shouldRunScheduledNow,
  shouldRunScheduledOccurrence,
  nextScheduledLocalHint,
  datedFilenameForLocalDay,
  addDaysYmd,
  isoWeekKey,
};
