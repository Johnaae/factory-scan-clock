'use strict';

const { createLocalDestination } = require('./local');
const { createSharePointDestinationStub } = require('./sharepoint-stub');
const { createSharePointDestination } = require('./sharepoint');
const { loadSharePointConfig } = require('./sharepoint-config');

function createDestination(provider, options = {}) {
  const name = String(provider || 'local').trim().toLowerCase();
  if (name === 'local') return createLocalDestination(options);
  if (name === 'sharepoint') {
    // Phase 4.2: real adapter (mock by default). Stub remains for explicit legacy tests.
    if (options.useStub === true) return createSharePointDestinationStub(options);
    const spCfg = loadSharePointConfig(options.config || options.sharepoint || {});
    return createSharePointDestination({
      ...options,
      config: spCfg,
      // Never allow callers to force live via forceScheduled alone.
      forceMock: options.forceMock === true || !spCfg.sharepointLiveEnabled,
    });
  }
  const err = new Error(`Unknown export destination provider: ${provider}`);
  err.code = 'invalid_destination';
  err.retryable = false;
  throw err;
}

module.exports = {
  createDestination,
  createLocalDestination,
  createSharePointDestination,
  createSharePointDestinationStub,
};
