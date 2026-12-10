'use strict';

const { createLocalDestination } = require('./local');
const { createSharePointDestinationStub } = require('./sharepoint-stub');

function createDestination(provider, options = {}) {
  const name = String(provider || 'local').trim().toLowerCase();
  if (name === 'local') return createLocalDestination(options);
  if (name === 'sharepoint') return createSharePointDestinationStub(options);
  const err = new Error(`Unknown export destination provider: ${provider}`);
  err.code = 'invalid_destination';
  err.retryable = false;
  throw err;
}

module.exports = {
  createDestination,
  createLocalDestination,
  createSharePointDestinationStub,
};
