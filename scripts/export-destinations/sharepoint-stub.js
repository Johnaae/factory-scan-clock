'use strict';

/**
 * Future SharePoint / Microsoft Graph destination interface (Phase 4).
 * Intentionally unimplemented — no Graph auth, no uploads, no credentials.
 */
function createSharePointDestinationStub() {
  const provider = 'sharepoint';

  async function validateConfig() {
    const err = new Error('SharePoint destination is not implemented in Phase 3.');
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

  return {
    provider,
    validateConfig,
    verifyConnection,
    deliver,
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
    },
  };
}

module.exports = {
  createSharePointDestinationStub,
};
