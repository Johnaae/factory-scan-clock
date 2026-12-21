'use strict';

const path = require('path');
const os = require('os');

const DEFAULTS = Object.freeze({
  automaticExportEnabled: false,
  frequency: 'daily', // daily | weekly
  localTime: '23:00',
  timezone: 'America/Chicago',
  weeklyDay: 'Sunday',
  destination: 'local',
  scope: 'hybrid_snapshot', // proposed nightly default; automatic export remains disabled
  recentCompletedDays: 30,
  writeDated: true,
  writeLatest: true,
  writeHistory: true,
  latestFilename: 'production-planning-latest.csv',
  datedFilenamePattern: 'history/production-planning-YYYY-MM-DD.csv',
  historyDirName: 'history',
  // Phase 4.1 five-file package (single-file path remains available via packageMode=false)
  packageMode: true,
  packageLatestFilenames: Object.freeze({
    tank: 'production-planning-latest.csv',
    piece: 'production-planning-pieces-latest.csv',
    pause: 'production-planning-pauses-latest.csv',
    rework: 'production-planning-rework-latest.csv',
    rework_summary: 'production-planning-rework-summary-latest.csv',
    combined: 'production-planning-combined-latest.csv',
  }),
  // Phase 4.3.1 — runtime default; persisted settings may override. Package callers
  // without an explicit format still generate the five-file package for compatibility.
  exportFormat: 'detailed_csv_package',
  maxAttempts: 3,
  initialBackoffMs: 1000,
  lockTtlMs: 15 * 60 * 1000,
  metadataDir: null, // set at runtime
  localDirectory: null, // set at runtime
  // Phase 4.2 SharePoint live gates (all disabled by default)
  sharepointLiveEnabled: false,
  sharepointAuthLiveEnabled: false,
  sharepointValidateLiveEnabled: false,
  sharepointUploadLiveEnabled: false,
});

function parseBool(v, fallback) {
  if (v == null || v === '') return fallback;
  const s = String(v).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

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

/**
 * Writable temporary root for local/dev export files only.
 * Never fall back to process.cwd() — on Vercel that is /var/task (read-only).
 * Vercel /tmp is acceptable only for ephemeral scratch, never production persistence.
 */
function resolveWritableExportTempRoot() {
  const fromEnv = String(process.env.TEMP || process.env.TMP || process.env.TMPDIR || '').trim();
  if (fromEnv) return fromEnv;
  return os.tmpdir();
}

function isPathInsideDir(targetPath, dirPath) {
  const target = path.resolve(String(targetPath || ''));
  const dir = path.resolve(String(dirPath || ''));
  if (!target || !dir) return false;
  const rel = path.relative(dir, target);
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function isApplicationDirectory(targetPath) {
  return isPathInsideDir(targetPath, process.cwd());
}

/**
 * Production dashboard persistence must use approved PostgreSQL tables.
 * Filesystem metadata is local-development only and must never become a silent
 * production fallback (Vercel /tmp is ephemeral and per-instance).
 */
function isProductionPersistentStoreRequired(env = process.env) {
  if (env && env.VERCEL) return true;
  const nodeEnv = String((env && env.NODE_ENV) || '').trim().toLowerCase();
  if (nodeEnv === 'production') return true;
  const raw = env && env.DATABASE_URL;
  if (raw) {
    try {
      const { isLocalHost, isNeonUrl, parseDatabaseUrl } = require('./db-config');
      if (isNeonUrl(raw)) return true;
      const host = parseDatabaseUrl(raw).host;
      if (host && !isLocalHost(host)) return true;
    } catch (_err) {
      return true;
    }
  }
  return false;
}

function loadPlanningExportConfig(overrides = {}) {
  const tempRoot = resolveWritableExportTempRoot();
  const defaultMeta = path.join(tempRoot, 'planning-export-jobs');
  const defaultOut = path.join(tempRoot, 'planning-export');

  const cfg = {
    ...DEFAULTS,
    metadataDir: process.env.PLANNING_EXPORT_META_DIR || defaultMeta,
    localDirectory: process.env.PLANNING_EXPORT_LOCAL_DIR || defaultOut,
    automaticExportEnabled: parseBool(process.env.PLANNING_EXPORT_AUTO_ENABLED, DEFAULTS.automaticExportEnabled),
    frequency: String(process.env.PLANNING_EXPORT_FREQUENCY || DEFAULTS.frequency).trim().toLowerCase(),
    localTime: String(process.env.PLANNING_EXPORT_LOCAL_TIME || DEFAULTS.localTime).trim(),
    timezone: String(process.env.PLANNING_EXPORT_TIMEZONE || DEFAULTS.timezone).trim() || 'America/Chicago',
    weeklyDay: normalizeWeeklyDay(process.env.PLANNING_EXPORT_WEEKLY_DAY || DEFAULTS.weeklyDay),
    destination: String(process.env.PLANNING_EXPORT_DESTINATION || DEFAULTS.destination).trim().toLowerCase(),
    scope: String(process.env.PLANNING_EXPORT_SCOPE || DEFAULTS.scope).trim().toLowerCase(),
    recentCompletedDays: Number(process.env.PLANNING_EXPORT_RECENT_DAYS || DEFAULTS.recentCompletedDays),
    writeDated: parseBool(process.env.PLANNING_EXPORT_WRITE_DATED, DEFAULTS.writeDated),
    writeLatest: parseBool(process.env.PLANNING_EXPORT_WRITE_LATEST, DEFAULTS.writeLatest),
    writeHistory: parseBool(process.env.PLANNING_EXPORT_WRITE_HISTORY, DEFAULTS.writeHistory),
    packageMode: parseBool(process.env.PLANNING_EXPORT_PACKAGE_MODE, DEFAULTS.packageMode),
    latestFilename: String(process.env.PLANNING_EXPORT_LATEST_FILENAME || DEFAULTS.latestFilename).trim(),
    packageLatestFilenames: { ...DEFAULTS.packageLatestFilenames },
    exportFormat: String(
      process.env.PLANNING_EXPORT_FORMAT || overrides.exportFormat || DEFAULTS.exportFormat
    )
      .trim()
      .toLowerCase(),
    maxAttempts: Number(process.env.PLANNING_EXPORT_MAX_ATTEMPTS || DEFAULTS.maxAttempts),
    initialBackoffMs: Number(process.env.PLANNING_EXPORT_BACKOFF_MS || DEFAULTS.initialBackoffMs),
    lockTtlMs: Number(process.env.PLANNING_EXPORT_LOCK_TTL_MS || DEFAULTS.lockTtlMs),
    sharepointLiveEnabled: parseBool(process.env.SHAREPOINT_LIVE_ENABLED, DEFAULTS.sharepointLiveEnabled),
    sharepointAuthLiveEnabled: parseBool(
      process.env.SHAREPOINT_AUTH_LIVE_ENABLED,
      DEFAULTS.sharepointAuthLiveEnabled
    ),
    sharepointValidateLiveEnabled: parseBool(
      process.env.SHAREPOINT_VALIDATE_LIVE_ENABLED,
      DEFAULTS.sharepointValidateLiveEnabled
    ),
    sharepointUploadLiveEnabled: parseBool(
      process.env.SHAREPOINT_UPLOAD_LIVE_ENABLED,
      DEFAULTS.sharepointUploadLiveEnabled
    ),
    ...overrides,
  };

  // Force/manual options never enable SharePoint live gates via env overrides alone in job code;
  // still clamp here if master live is false.
  if (!cfg.sharepointLiveEnabled) {
    cfg.sharepointAuthLiveEnabled = false;
    cfg.sharepointValidateLiveEnabled = false;
    cfg.sharepointUploadLiveEnabled = false;
  }

  if (!['daily', 'weekly'].includes(cfg.frequency)) {
    const err = new Error('frequency must be daily or weekly');
    err.code = 'invalid_config';
    err.retryable = false;
    throw err;
  }
  if (!isHhMm(cfg.localTime)) {
    const err = new Error('localTime must be HH:MM (24-hour)');
    err.code = 'invalid_config';
    err.retryable = false;
    throw err;
  }
  if (!cfg.weeklyDay) {
    const err = new Error('weeklyDay must be a weekday name');
    err.code = 'invalid_config';
    err.retryable = false;
    throw err;
  }
  if (!['local', 'sharepoint'].includes(cfg.destination)) {
    const err = new Error('destination must be local or sharepoint');
    err.code = 'invalid_config';
    err.retryable = false;
    throw err;
  }
  if (!['date_range', 'active_snapshot', 'recently_completed', 'hybrid_snapshot'].includes(cfg.scope)) {
    const err = new Error('scope must be date_range, active_snapshot, recently_completed, or hybrid_snapshot');
    err.code = 'invalid_config';
    err.retryable = false;
    throw err;
  }
  if (!Number.isFinite(cfg.recentCompletedDays) || cfg.recentCompletedDays < 0) {
    const err = new Error('recentCompletedDays must be >= 0');
    err.code = 'invalid_config';
    err.retryable = false;
    throw err;
  }
  if (!Number.isFinite(cfg.maxAttempts) || cfg.maxAttempts < 1 || cfg.maxAttempts > 10) {
    const err = new Error('maxAttempts must be 1..10');
    err.code = 'invalid_config';
    err.retryable = false;
    throw err;
  }
  const format = String(cfg.exportFormat || DEFAULTS.exportFormat).trim().toLowerCase();
  if (!['combined_csv', 'detailed_csv_package'].includes(format)) {
    const err = new Error('exportFormat must be combined_csv or detailed_csv_package');
    err.code = 'invalid_config';
    err.retryable = false;
    throw err;
  }
  cfg.exportFormat = format;

  return cfg;
}

module.exports = {
  DEFAULTS,
  loadPlanningExportConfig,
  resolveWritableExportTempRoot,
  isApplicationDirectory,
  isProductionPersistentStoreRequired,
};
