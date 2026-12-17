'use strict';

/**
 * SharePoint / Microsoft Graph configuration for Production Planning exports.
 * Live connections remain disabled by default. Secrets never belong in source control.
 */

function parseBool(v, fallback) {
  if (v == null || v === '') return fallback;
  const s = String(v).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

const SHAREPOINT_DEFAULTS = Object.freeze({
  // Master + staged live gates (all false by default)
  sharepointLiveEnabled: false,
  sharepointAuthLiveEnabled: false,
  sharepointValidateLiveEnabled: false,
  sharepointUploadLiveEnabled: false,
  // Force/manual flags cannot enable these; only explicit env/config can.
  tenantId: null,
  clientId: null,
  // Certificate-based auth (preferred)
  certificatePath: null,
  privateKeyPath: null,
  certificateThumbprint: null,
  // Client secret alternative (explicit, not preferred)
  clientSecret: null,
  authMethod: 'certificate', // certificate | client_secret | mock
  // Destination identity (prefer stable IDs)
  siteId: null,
  driveId: null,
  folderId: null,
  folderPath: 'Daily Production Scans',
  hostname: null, // optional discovery only; never hardcode customer hostname in code
  sitePath: null,
  // Operational
  graphBaseUrl: 'https://graph.microsoft.com/v1.0',
  tokenScope: 'https://graph.microsoft.com/.default',
  requestTimeoutMs: 30000,
  maxRetries: 3,
  initialBackoffMs: 500,
  publishOperationalManifest: false, // never publish internal ops manifest to Jeff's import folder by default
  readinessMarkerName: '.package-complete.json',
});

function loadSharePointConfig(overrides = {}) {
  const env = process.env;
  const cfg = {
    ...SHAREPOINT_DEFAULTS,
    sharepointLiveEnabled: parseBool(env.SHAREPOINT_LIVE_ENABLED, SHAREPOINT_DEFAULTS.sharepointLiveEnabled),
    sharepointAuthLiveEnabled: parseBool(
      env.SHAREPOINT_AUTH_LIVE_ENABLED,
      SHAREPOINT_DEFAULTS.sharepointAuthLiveEnabled
    ),
    sharepointValidateLiveEnabled: parseBool(
      env.SHAREPOINT_VALIDATE_LIVE_ENABLED,
      SHAREPOINT_DEFAULTS.sharepointValidateLiveEnabled
    ),
    sharepointUploadLiveEnabled: parseBool(
      env.SHAREPOINT_UPLOAD_LIVE_ENABLED,
      SHAREPOINT_DEFAULTS.sharepointUploadLiveEnabled
    ),
    tenantId: env.SHAREPOINT_TENANT_ID || null,
    clientId: env.SHAREPOINT_CLIENT_ID || null,
    certificatePath: env.SHAREPOINT_CERTIFICATE_PATH || null,
    privateKeyPath: env.SHAREPOINT_PRIVATE_KEY_PATH || null,
    certificateThumbprint: env.SHAREPOINT_CERTIFICATE_THUMBPRINT || null,
    clientSecret: env.SHAREPOINT_CLIENT_SECRET || null,
    authMethod: String(env.SHAREPOINT_AUTH_METHOD || SHAREPOINT_DEFAULTS.authMethod).trim().toLowerCase(),
    siteId: env.SHAREPOINT_SITE_ID || null,
    driveId: env.SHAREPOINT_DRIVE_ID || null,
    folderId: env.SHAREPOINT_FOLDER_ID || null,
    folderPath: env.SHAREPOINT_FOLDER_PATH || SHAREPOINT_DEFAULTS.folderPath,
    hostname: env.SHAREPOINT_HOSTNAME || null,
    sitePath: env.SHAREPOINT_SITE_PATH || null,
    graphBaseUrl: env.SHAREPOINT_GRAPH_BASE_URL || SHAREPOINT_DEFAULTS.graphBaseUrl,
    tokenScope: env.SHAREPOINT_TOKEN_SCOPE || SHAREPOINT_DEFAULTS.tokenScope,
    requestTimeoutMs: Number(env.SHAREPOINT_REQUEST_TIMEOUT_MS || SHAREPOINT_DEFAULTS.requestTimeoutMs),
    maxRetries: Number(env.SHAREPOINT_MAX_RETRIES || SHAREPOINT_DEFAULTS.maxRetries),
    initialBackoffMs: Number(env.SHAREPOINT_INITIAL_BACKOFF_MS || SHAREPOINT_DEFAULTS.initialBackoffMs),
    publishOperationalManifest: parseBool(
      env.SHAREPOINT_PUBLISH_OPS_MANIFEST,
      SHAREPOINT_DEFAULTS.publishOperationalManifest
    ),
    ...overrides,
  };

  if (!['certificate', 'client_secret', 'mock'].includes(cfg.authMethod)) {
    const err = new Error('SHAREPOINT_AUTH_METHOD must be certificate, client_secret, or mock');
    err.code = 'invalid_sharepoint_config';
    err.retryable = false;
    throw err;
  }

  // Live master gate implies staged gates only when explicitly enabled individually.
  // Auth/validate/upload cannot be true unless master live is true.
  if (!cfg.sharepointLiveEnabled) {
    cfg.sharepointAuthLiveEnabled = false;
    cfg.sharepointValidateLiveEnabled = false;
    cfg.sharepointUploadLiveEnabled = false;
  }

  return cfg;
}

function assertLiveSharePointConfig(cfg) {
  const missing = [];
  if (!cfg.tenantId) missing.push('SHAREPOINT_TENANT_ID');
  if (!cfg.clientId) missing.push('SHAREPOINT_CLIENT_ID');
  if (!cfg.siteId) missing.push('SHAREPOINT_SITE_ID');
  if (!cfg.driveId) missing.push('SHAREPOINT_DRIVE_ID');
  if (!cfg.folderId) missing.push('SHAREPOINT_FOLDER_ID');
  if (cfg.authMethod === 'certificate') {
    if (!cfg.certificatePath && !cfg.privateKeyPath) {
      missing.push('SHAREPOINT_CERTIFICATE_PATH or SHAREPOINT_PRIVATE_KEY_PATH');
    }
    if (!cfg.certificateThumbprint) missing.push('SHAREPOINT_CERTIFICATE_THUMBPRINT');
  } else if (cfg.authMethod === 'client_secret') {
    if (!cfg.clientSecret) missing.push('SHAREPOINT_CLIENT_SECRET');
  }
  if (missing.length) {
    const err = new Error(`Incomplete SharePoint live configuration: ${missing.join(', ')}`);
    err.code = 'incomplete_sharepoint_config';
    err.retryable = false;
    throw err;
  }
}

function sanitizeSharePointConfigForLog(cfg = {}) {
  return {
    sharepointLiveEnabled: !!cfg.sharepointLiveEnabled,
    sharepointAuthLiveEnabled: !!cfg.sharepointAuthLiveEnabled,
    sharepointValidateLiveEnabled: !!cfg.sharepointValidateLiveEnabled,
    sharepointUploadLiveEnabled: !!cfg.sharepointUploadLiveEnabled,
    authMethod: cfg.authMethod,
    tenantId: cfg.tenantId ? '[set]' : null,
    clientId: cfg.clientId ? '[set]' : null,
    certificatePath: cfg.certificatePath ? '[set]' : null,
    privateKeyPath: cfg.privateKeyPath ? '[set]' : null,
    certificateThumbprint: cfg.certificateThumbprint ? '[set]' : null,
    clientSecret: cfg.clientSecret ? '[redacted]' : null,
    siteId: cfg.siteId || null,
    driveId: cfg.driveId || null,
    folderId: cfg.folderId || null,
    folderPath: cfg.folderPath || null,
    hostname: cfg.hostname || null,
    graphBaseUrl: cfg.graphBaseUrl,
  };
}

module.exports = {
  SHAREPOINT_DEFAULTS,
  loadSharePointConfig,
  assertLiveSharePointConfig,
  sanitizeSharePointConfigForLog,
};
