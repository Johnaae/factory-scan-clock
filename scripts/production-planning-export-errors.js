'use strict';

/**
 * Phase 4.5 — sanitized export error classification.
 * Does not expose stack traces, tokens, DB URLs, or private keys.
 */

function sanitizeExportErrorMessage(err) {
  const msg = String((err && err.message) || err || 'unknown_error');
  return msg
    .replace(/postgresql:\/\/[^@\s]+@/gi, 'postgresql://***@')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/g, 'Bearer ***')
    .replace(/(password|secret|token|api[_-]?key)\s*[:=]\s*\S+/gi, '$1=***')
    .replace(/-----BEGIN[^-]+PRIVATE KEY-----[\s\S]*?-----END[^-]+PRIVATE KEY-----/gi, '[REDACTED_PRIVATE_KEY]')
    .slice(0, 500);
}

/** @typedef {'retryable'|'non_retryable'|'admin_attention'} ErrorDisposition */

const CATEGORY = Object.freeze({
  DATABASE_CONNECTION: 'database_connection_failure',
  EXPORT_GENERATION: 'export_generation_failure',
  CSV_VALIDATION: 'csv_validation_failure',
  MISSING_CONFIGURATION: 'missing_configuration',
  AUTHENTICATION: 'authentication_failure',
  AUTHORIZATION: 'authorization_failure',
  NETWORK_TIMEOUT: 'network_timeout',
  GRAPH_THROTTLING: 'microsoft_graph_throttling',
  TEMPORARY_DESTINATION: 'temporary_destination_failure',
  FILE_UPLOAD: 'file_upload_failure',
  FILE_INTEGRITY: 'file_integrity_mismatch',
  PARTIAL_PUBLICATION: 'partial_publication',
  LOCK_CONTENTION: 'lock_contention',
  INTERRUPTED: 'interrupted_execution',
  METADATA_PERSISTENCE: 'metadata_persistence_failure',
  PRODUCTION_GATE: 'production_activation_rejected',
  UNKNOWN: 'unknown_failure',
});

const NON_RETRYABLE_CODES = new Set([
  'invalid_config',
  'invalid_destination',
  'non_local_database',
  'sharepoint_not_implemented',
  'checksum_mismatch',
  'column_count',
  'column_order',
  'duplicate_tanks',
  'invalid_status',
  'invalid_hours',
  'automatic_export_disabled',
  'package_file_count',
  'cross_export_inconsistency',
  'csv_validation_failed',
  'missing_runtime',
  'sharepoint_live_disabled',
  'sharepoint_upload_disabled',
  'sharepoint_validate_disabled',
  'sharepoint_forbidden',
  'incomplete_sharepoint_config',
  'sharepoint_destination_mismatch',
  'forbidden',
  'unauthorized',
  'production_activation_rejected',
  'live_run_disabled',
  'job_not_found',
  'invalid_recovery_target',
  'success_not_retriable',
  'path_traversal',
  'artifact_unavailable',
  'remote_checksum_mismatch',
  'remote_size_mismatch',
]);

const ADMIN_ATTENTION_CATEGORIES = new Set([
  CATEGORY.AUTHORIZATION,
  CATEGORY.AUTHENTICATION,
  CATEGORY.MISSING_CONFIGURATION,
  CATEGORY.CSV_VALIDATION,
  CATEGORY.PRODUCTION_GATE,
  CATEGORY.FILE_INTEGRITY,
  CATEGORY.METADATA_PERSISTENCE,
]);

const CODE_TO_CATEGORY = Object.freeze({
  ECONNRESET: CATEGORY.DATABASE_CONNECTION,
  ETIMEDOUT: CATEGORY.NETWORK_TIMEOUT,
  ECONNREFUSED: CATEGORY.DATABASE_CONNECTION,
  '57P01': CATEGORY.DATABASE_CONNECTION,
  '40001': CATEGORY.DATABASE_CONNECTION,
  non_local_database: CATEGORY.DATABASE_CONNECTION,
  missing_runtime: CATEGORY.EXPORT_GENERATION,
  export_package_failed: CATEGORY.EXPORT_GENERATION,
  csv_validation_failed: CATEGORY.CSV_VALIDATION,
  column_count: CATEGORY.CSV_VALIDATION,
  column_order: CATEGORY.CSV_VALIDATION,
  duplicate_tanks: CATEGORY.CSV_VALIDATION,
  invalid_status: CATEGORY.CSV_VALIDATION,
  invalid_hours: CATEGORY.CSV_VALIDATION,
  package_file_count: CATEGORY.CSV_VALIDATION,
  cross_export_inconsistency: CATEGORY.CSV_VALIDATION,
  invalid_config: CATEGORY.MISSING_CONFIGURATION,
  incomplete_sharepoint_config: CATEGORY.MISSING_CONFIGURATION,
  invalid_destination: CATEGORY.MISSING_CONFIGURATION,
  unauthorized: CATEGORY.AUTHENTICATION,
  sharepoint_auth_failed: CATEGORY.AUTHENTICATION,
  forbidden: CATEGORY.AUTHORIZATION,
  sharepoint_forbidden: CATEGORY.AUTHORIZATION,
  sharepoint_live_disabled: CATEGORY.AUTHORIZATION,
  sharepoint_upload_disabled: CATEGORY.AUTHORIZATION,
  sharepoint_validate_disabled: CATEGORY.AUTHORIZATION,
  production_activation_rejected: CATEGORY.PRODUCTION_GATE,
  live_run_disabled: CATEGORY.PRODUCTION_GATE,
  throttled: CATEGORY.GRAPH_THROTTLING,
  graph_throttled: CATEGORY.GRAPH_THROTTLING,
  '429': CATEGORY.GRAPH_THROTTLING,
  publication_interrupted: CATEGORY.TEMPORARY_DESTINATION,
  temporary_destination_failure: CATEGORY.TEMPORARY_DESTINATION,
  partial_delivery: CATEGORY.PARTIAL_PUBLICATION,
  partial_package_publication: CATEGORY.PARTIAL_PUBLICATION,
  checksum_mismatch: CATEGORY.FILE_INTEGRITY,
  remote_checksum_mismatch: CATEGORY.FILE_INTEGRITY,
  remote_size_mismatch: CATEGORY.FILE_INTEGRITY,
  lock_held: CATEGORY.LOCK_CONTENTION,
  interrupted_execution: CATEGORY.INTERRUPTED,
  stale_job_recovered: CATEGORY.INTERRUPTED,
  metadata_persistence_failure: CATEGORY.METADATA_PERSISTENCE,
  upload_failed: CATEGORY.FILE_UPLOAD,
});

function classifyExportError(err) {
  const code = String((err && (err.code || err.error)) || 'unknown_failure');
  const category = CODE_TO_CATEGORY[code] || CATEGORY.UNKNOWN;

  let disposition /** @type {ErrorDisposition} */;
  if (err && err.retryable === true) {
    disposition = 'retryable';
  } else if (err && err.retryable === false) {
    disposition = ADMIN_ATTENTION_CATEGORIES.has(category) ? 'admin_attention' : 'non_retryable';
  } else if (NON_RETRYABLE_CODES.has(code)) {
    disposition = ADMIN_ATTENTION_CATEGORIES.has(category) ? 'admin_attention' : 'non_retryable';
  } else {
    disposition = 'retryable';
  }

  const recommended =
    disposition === 'retryable'
      ? 'Retry after verifying destination availability. Bounded automatic retries apply.'
      : disposition === 'admin_attention'
        ? 'Administrator attention required. Fix configuration or authorization before retrying.'
        : 'Non-retryable failure. Correct the underlying issue before a new attempt.';

  return {
    error_code: code,
    error_category: category,
    disposition,
    retryable: disposition === 'retryable',
    requires_admin_attention: disposition === 'admin_attention',
    message: sanitizeExportErrorMessage(err),
    recommended_next_action: recommended,
  };
}

/** UI alias: RETRY_PENDING → RETRYING. Storage remains RETRY_PENDING for compatibility. */
function displayStatus(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'RETRY_PENDING') return 'RETRYING';
  return s || 'UNKNOWN';
}

module.exports = {
  CATEGORY,
  classifyExportError,
  displayStatus,
  NON_RETRYABLE_CODES,
  sanitizeExportErrorMessage,
};
