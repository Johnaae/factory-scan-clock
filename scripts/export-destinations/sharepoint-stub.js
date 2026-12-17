'use strict';

/**
 * Future SharePoint / Microsoft Graph destination interface (Phase 4).
 * Intentionally unimplemented — no Graph auth, no uploads, no credentials.
 */
function createSharePointDestinationStub() {
  const provider = 'sharepoint';

  async function validateConfig() {
    const err = new Error(
      'SharePoint stub only. Use createSharePointDestination (Phase 4.2) via createDestination("sharepoint").'
    );
    err.code = 'sharepoint_not_implemented';
    err.retryable = false;
    throw err;
  }

  async function verifyConnection() {
    return validateConfig();
  }

  async function deliver() {
    return validateConfig();
  }

  async function deliverPackage() {
    return validateConfig();
  }

  return {
    provider,
    validateConfig,
    verifyConnection,
    deliver,
    deliverPackage,
    interfaceNotes: {
      required_config: [
        'tenant_id',
        'client_id',
        'client_secret_or_certificate',
        'site_id_or_url',
        'drive_id_or_library',
        'folder_path',
      ],
      auth: 'Microsoft Entra application credentials (machine-to-machine); never manager passwords.',
      upload: 'Microsoft Graph driveItem upload (small file PUT or upload session).',
      least_privilege: 'Sites.Selected or equivalent site-scoped permission preferred.',
      phase_4_1_package_contract: {
        methods: ['deliver', 'deliverPackage'],
        package_files: [
          'production-planning.csv',
          'production-planning-pieces.csv',
          'production-planning-pauses.csv',
          'production-planning-rework.csv',
          'production-planning-rework-summary.csv',
        ],
        latest_files: [
          'production-planning-latest.csv',
          'production-planning-pieces-latest.csv',
          'production-planning-pauses-latest.csv',
          'production-planning-rework-latest.csv',
          'production-planning-rework-summary-latest.csv',
        ],
        integrity: 'Stage all five CSVs, validate checksums, publish with package completion marker; do not report success on partial upload.',
        note: 'Phase 4.2 must implement deliverPackage with the same contract; live Graph auth is out of scope for Phase 4.1.',
      },
    },
  };
}

module.exports = {
  createSharePointDestinationStub,
};
