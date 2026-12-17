'use strict';

const { DEFAULTS, loadPlanningExportConfig } = require('./production-planning-export-config');

const EXPORT_FORMAT_COMBINED = 'combined_csv';
const EXPORT_FORMAT_DETAILED = 'detailed_csv_package';

function normalizeExportFormatSetting(v) {
  const s = String(v || EXPORT_FORMAT_COMBINED).trim().toLowerCase();
  if (s === 'combined_csv' || s === 'combined') return EXPORT_FORMAT_COMBINED;
  if (s === 'detailed_csv_package' || s === 'detailed' || s === 'five_file' || s === 'package') {
    return EXPORT_FORMAT_DETAILED;
  }
  const err = new Error('export_format must be combined_csv or detailed_csv_package');
  err.code = 'invalid_export_format';
  throw err;
}

const SETTINGS_DEFAULTS = Object.freeze({
  automatic_export_enabled: false,
  // Dual schedule preferences (Phase 4.3). Legacy frequency/local_time remain for job runner compat.
  daily_export_enabled: true,
  daily_export_time: '23:00',
  weekly_export_enabled: false,
  weekly_export_time: '23:00',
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
  // Phase 4.3.1 — new unconfigured settings recommend Combined CSV.
  // Existing saved blobs without this key keep detailed_csv_package (see store getSettings).
  export_format: EXPORT_FORMAT_COMBINED,
  // Phase 4.4 — bounded missed-run catch-up after the local due minute (same local day still required).
  catch_up_window_minutes: 720,
});

/** Whitelist of fields managers may set via dashboard/API. */
const USER_MANAGEABLE_KEYS = new Set([
  'automatic_export_enabled',
  'daily_export_enabled',
  'daily_export_time',
  'weekly_export_enabled',
  'weekly_export_time',
  'frequency',
  'local_time',
  'timezone',
  'weekly_day',
  'export_scope',
  'recent_completed_days',
  'destination_provider',
  'dated_file_enabled',
  'latest_file_enabled',
  'max_retry_attempts',
  'export_format',
  'catch_up_window_minutes',
  // camelCase aliases accepted then normalized
  'automaticExportEnabled',
  'dailyExportEnabled',
  'dailyExportTime',
  'weeklyExportEnabled',
  'weeklyExportTime',
  'localTime',
  'weeklyDay',
  'exportScope',
  'recentCompletedDays',
  'destination',
  'destinationProvider',
  'datedFileEnabled',
  'latestFileEnabled',
  'writeHistory',
  'writeLatest',
  'maxAttempts',
  'scope',
  'exportFormat',
  'catchUpWindowMinutes',
]);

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

function camelToSnake(key) {
  return String(key).replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);
}

function pickUserManageableSettings(input = {}) {
  const out = {};
  for (const [key, value] of Object.entries(input || {})) {
    if (!USER_MANAGEABLE_KEYS.has(key)) continue;
    const snake =
      {
        automaticExportEnabled: 'automatic_export_enabled',
        dailyExportEnabled: 'daily_export_enabled',
        dailyExportTime: 'daily_export_time',
        weeklyExportEnabled: 'weekly_export_enabled',
        weeklyExportTime: 'weekly_export_time',
        localTime: 'local_time',
        weeklyDay: 'weekly_day',
        exportScope: 'export_scope',
        recentCompletedDays: 'recent_completed_days',
        destination: 'destination_provider',
        destinationProvider: 'destination_provider',
        datedFileEnabled: 'dated_file_enabled',
        latestFileEnabled: 'latest_file_enabled',
        writeHistory: 'dated_file_enabled',
        writeLatest: 'latest_file_enabled',
        maxAttempts: 'max_retry_attempts',
        scope: 'export_scope',
        exportFormat: 'export_format',
        catchUpWindowMinutes: 'catch_up_window_minutes',
      }[key] || (key.includes('_') ? key : camelToSnake(key));
    if (
      [
        'automatic_export_enabled',
        'daily_export_enabled',
        'daily_export_time',
        'weekly_export_enabled',
        'weekly_export_time',
        'frequency',
        'local_time',
        'timezone',
        'weekly_day',
        'export_scope',
        'recent_completed_days',
        'destination_provider',
        'dated_file_enabled',
        'latest_file_enabled',
        'max_retry_attempts',
        'export_format',
        'catch_up_window_minutes',
      ].includes(snake)
    ) {
      out[snake] = value;
    }
  }
  return out;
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

  out.daily_export_enabled = parseBool(
    src.daily_export_enabled != null ? src.daily_export_enabled : src.dailyExportEnabled,
    SETTINGS_DEFAULTS.daily_export_enabled
  );
  out.weekly_export_enabled = parseBool(
    src.weekly_export_enabled != null ? src.weekly_export_enabled : src.weeklyExportEnabled,
    SETTINGS_DEFAULTS.weekly_export_enabled
  );

  out.daily_export_time = String(
    src.daily_export_time || src.dailyExportTime || src.local_time || src.localTime || SETTINGS_DEFAULTS.daily_export_time
  ).trim();
  if (!isHhMm(out.daily_export_time)) {
    const err = new Error('daily_export_time must be HH:MM (24-hour)');
    err.code = 'invalid_settings';
    throw err;
  }

  out.weekly_export_time = String(
    src.weekly_export_time || src.weeklyExportTime || src.local_time || src.localTime || SETTINGS_DEFAULTS.weekly_export_time
  ).trim();
  if (!isHhMm(out.weekly_export_time)) {
    const err = new Error('weekly_export_time must be HH:MM (24-hour)');
    err.code = 'invalid_settings';
    throw err;
  }

  // Legacy single frequency. Reject invalid explicit values before dual-toggle derivation.
  const freqRaw = String(src.frequency != null ? src.frequency : SETTINGS_DEFAULTS.frequency)
    .trim()
    .toLowerCase();
  if (!['daily', 'weekly'].includes(freqRaw)) {
    const err = new Error('frequency must be daily or weekly');
    err.code = 'invalid_settings';
    throw err;
  }
  out.frequency = freqRaw;
  if (out.daily_export_enabled && !out.weekly_export_enabled) out.frequency = 'daily';
  else if (!out.daily_export_enabled && out.weekly_export_enabled) out.frequency = 'weekly';
  else if (out.daily_export_enabled && out.weekly_export_enabled) {
    // Prefer explicit frequency when both schedules requested; dual runner is Phase 4.4.
    out.frequency = freqRaw === 'weekly' ? 'weekly' : 'daily';
  }

  out.local_time = String(
    out.frequency === 'weekly' ? out.weekly_export_time : out.daily_export_time
  ).trim();
  if (src.local_time || src.localTime) {
    const legacy = String(src.local_time || src.localTime).trim();
    if (!isHhMm(legacy)) {
      const err = new Error('local_time must be HH:MM (24-hour)');
      err.code = 'invalid_settings';
      throw err;
    }
    // If dual times not explicitly provided, mirror legacy into both.
    if (src.daily_export_time == null && src.dailyExportTime == null) out.daily_export_time = legacy;
    if (src.weekly_export_time == null && src.weeklyExportTime == null) out.weekly_export_time = legacy;
    out.local_time = out.frequency === 'weekly' ? out.weekly_export_time : out.daily_export_time;
  }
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
    src.dated_file_enabled != null
      ? src.dated_file_enabled
      : src.datedFileEnabled != null
        ? src.datedFileEnabled
        : src.writeHistory,
    true
  );
  out.latest_file_enabled = parseBool(
    src.latest_file_enabled != null
      ? src.latest_file_enabled
      : src.latestFileEnabled != null
        ? src.latestFileEnabled
        : src.writeLatest,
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

  const formatRaw = src.export_format != null ? src.export_format : src.exportFormat;
  try {
    out.export_format = normalizeExportFormatSetting(
      formatRaw != null && formatRaw !== '' ? formatRaw : SETTINGS_DEFAULTS.export_format
    );
  } catch (formatErr) {
    const err = new Error(formatErr.message || 'export_format is invalid');
    err.code = 'invalid_settings';
    throw err;
  }

  out.catch_up_window_minutes = Number(
    src.catch_up_window_minutes != null ? src.catch_up_window_minutes : src.catchUpWindowMinutes
  );
  if (!Number.isFinite(out.catch_up_window_minutes)) {
    out.catch_up_window_minutes = SETTINGS_DEFAULTS.catch_up_window_minutes;
  }
  if (out.catch_up_window_minutes < 0 || out.catch_up_window_minutes > 7 * 24 * 60) {
    const err = new Error('catch_up_window_minutes must be between 0 and 10080');
    err.code = 'invalid_settings';
    throw err;
  }

  // Reject secret-like fields if a caller tries to persist them.
  for (const key of Object.keys(input || {})) {
    if (/secret|password|token|credential|client_secret|private.?key/i.test(key)) {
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
    writeHistory: s.dated_file_enabled,
    maxAttempts: s.max_retry_attempts,
    exportFormat: s.export_format,
    catchUpMinutes: s.catch_up_window_minutes,
    ...overrides,
  });
}

function runtimeConfigToSettings(cfg = {}) {
  return validatePlanningExportSettings({
    automatic_export_enabled: cfg.automaticExportEnabled,
    frequency: cfg.frequency,
    local_time: cfg.localTime,
    daily_export_time: cfg.localTime,
    weekly_export_time: cfg.localTime,
    daily_export_enabled: String(cfg.frequency || 'daily').toLowerCase() === 'daily',
    weekly_export_enabled: String(cfg.frequency || '').toLowerCase() === 'weekly',
    timezone: cfg.timezone,
    weekly_day: cfg.weeklyDay,
    export_scope: cfg.scope,
    recent_completed_days: cfg.recentCompletedDays,
    destination_provider: cfg.destination,
    dated_file_enabled: cfg.writeDated !== false,
    latest_file_enabled: cfg.writeLatest !== false,
    max_retry_attempts: cfg.maxAttempts,
    export_format: cfg.exportFormat,
  });
}

module.exports = {
  SETTINGS_DEFAULTS,
  USER_MANAGEABLE_KEYS,
  validatePlanningExportSettings,
  pickUserManageableSettings,
  settingsToRuntimeConfig,
  runtimeConfigToSettings,
  DEFAULTS,
};
