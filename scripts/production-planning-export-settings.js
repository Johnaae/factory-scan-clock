'use strict';

const { DEFAULTS, loadPlanningExportConfig } = require('./production-planning-export-config');

const SETTINGS_DEFAULTS = Object.freeze({
  automatic_export_enabled: false,
  frequency: 'daily',
  local_time: '23:00',
  timezone: 'America/Chicago',
  weekly_day: 'Sunday',
  export_scope: 'hybrid_snapshot',
  recent_completed_days: 30,
  destination_provider: 'local',
  dated_file_enabled: true,
  latest_file_enabled: true,
  max_retry_attempts: 3,
});

function isHhMm(v) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || ''));
}

function normalizeWeeklyDay(v) {
  const s = String(v || 'Sunday').trim().toLowerCase();
  const map = {
    sunday: 'Sunday',
    monday: 'Monday',
    tuesday: 'Tuesday',
    wednesday: 'Wednesday',
    thursday: 'Thursday',
    friday: 'Friday',
    saturday: 'Saturday',
  };
  return map[s] || null;
}

function parseBool(v, fallback) {
  if (typeof v === 'boolean') return v;
  if (v == null || v === '') return fallback;
  const s = String(v).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

function validatePlanningExportSettings(input = {}, { partial = false } = {}) {
  const src = { ...SETTINGS_DEFAULTS, ...input };
  const out = {};

  out.automatic_export_enabled = parseBool(
    src.automatic_export_enabled != null ? src.automatic_export_enabled : src.automaticExportEnabled,
    false
  );
  // Never coerce missing automatic flag to true.
  if (src.automatic_export_enabled == null && src.automaticExportEnabled == null) {
    out.automatic_export_enabled = false;
  }

  out.frequency = String(src.frequency || SETTINGS_DEFAULTS.frequency).trim().toLowerCase();
  if (!['daily', 'weekly'].includes(out.frequency)) {
    const err = new Error('frequency must be daily or weekly');
    err.code = 'invalid_settings';
    throw err;
  }

  out.local_time = String(src.local_time || src.localTime || SETTINGS_DEFAULTS.local_time).trim();
  if (!isHhMm(out.local_time)) {
    const err = new Error('local_time must be HH:MM (24-hour)');
    err.code = 'invalid_settings';
    throw err;
  }

  out.timezone = String(src.timezone || SETTINGS_DEFAULTS.timezone).trim() || 'America/Chicago';
  try {
    Intl.DateTimeFormat('en-US', { timeZone: out.timezone }).format(new Date());
  } catch (_err) {
    const err = new Error('timezone must be a valid IANA time zone');
    err.code = 'invalid_settings';
    throw err;
  }

  out.weekly_day = normalizeWeeklyDay(src.weekly_day || src.weeklyDay || SETTINGS_DEFAULTS.weekly_day);
  if (!out.weekly_day) {
    const err = new Error('weekly_day must be a weekday name');
    err.code = 'invalid_settings';
    throw err;
  }

  out.export_scope = String(src.export_scope || src.scope || SETTINGS_DEFAULTS.export_scope)
    .trim()
    .toLowerCase();
  if (!['date_range', 'active_snapshot', 'recently_completed', 'hybrid_snapshot'].includes(out.export_scope)) {
    const err = new Error('export_scope is invalid');
    err.code = 'invalid_settings';
    throw err;
  }

  out.recent_completed_days = Number(
    src.recent_completed_days != null ? src.recent_completed_days : src.recentCompletedDays
  );
  if (!Number.isFinite(out.recent_completed_days)) out.recent_completed_days = SETTINGS_DEFAULTS.recent_completed_days;
  if (out.recent_completed_days < 0 || out.recent_completed_days > 3660) {
    const err = new Error('recent_completed_days must be between 0 and 3660');
    err.code = 'invalid_settings';
    throw err;
  }

  out.destination_provider = String(
    src.destination_provider || src.destination || SETTINGS_DEFAULTS.destination_provider
  )
    .trim()
    .toLowerCase();
  if (!['local', 'sharepoint'].includes(out.destination_provider)) {
    const err = new Error('destination_provider must be local or sharepoint');
    err.code = 'invalid_settings';
    throw err;
  }

  out.dated_file_enabled = parseBool(
    src.dated_file_enabled != null ? src.dated_file_enabled : src.datedFileEnabled,
    true
  );
  out.latest_file_enabled = parseBool(
    src.latest_file_enabled != null ? src.latest_file_enabled : src.latestFileEnabled,
    true
  );

  out.max_retry_attempts = Number(
    src.max_retry_attempts != null ? src.max_retry_attempts : src.maxAttempts
  );
  if (!Number.isFinite(out.max_retry_attempts)) out.max_retry_attempts = SETTINGS_DEFAULTS.max_retry_attempts;
  if (out.max_retry_attempts < 1 || out.max_retry_attempts > 10) {
    const err = new Error('max_retry_attempts must be 1..10');
    err.code = 'invalid_settings';
    throw err;
  }

  // Reject secret-like fields if a caller tries to persist them.
  for (const key of Object.keys(input || {})) {
    if (/secret|password|token|credential|client_secret/i.test(key)) {
      const err = new Error('Secrets must not be stored in export settings');
      err.code = 'invalid_settings';
      throw err;
    }
  }

  void partial;
  return out;
}

function settingsToRuntimeConfig(settings = {}, overrides = {}) {
  const s = validatePlanningExportSettings(settings);
  return loadPlanningExportConfig({
    automaticExportEnabled: s.automatic_export_enabled,
    frequency: s.frequency,
    localTime: s.local_time,
    timezone: s.timezone,
    weeklyDay: s.weekly_day,
    scope: s.export_scope,
    recentCompletedDays: s.recent_completed_days,
    destination: s.destination_provider,
    writeDated: s.dated_file_enabled,
    writeLatest: s.latest_file_enabled,
    maxAttempts: s.max_retry_attempts,
    ...overrides,
  });
}

function runtimeConfigToSettings(cfg = {}) {
  return validatePlanningExportSettings({
    automatic_export_enabled: cfg.automaticExportEnabled,
    frequency: cfg.frequency,
    local_time: cfg.localTime,
    timezone: cfg.timezone,
    weekly_day: cfg.weeklyDay,
    export_scope: cfg.scope,
    recent_completed_days: cfg.recentCompletedDays,
    destination_provider: cfg.destination,
    dated_file_enabled: cfg.writeDated !== false,
    latest_file_enabled: cfg.writeLatest !== false,
    max_retry_attempts: cfg.maxAttempts,
  });
}

module.exports = {
  SETTINGS_DEFAULTS,
  validatePlanningExportSettings,
  settingsToRuntimeConfig,
  runtimeConfigToSettings,
  DEFAULTS,
};
