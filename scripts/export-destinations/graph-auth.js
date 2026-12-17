'use strict';

/**
 * Microsoft Entra application-only token provider for Graph.
 * Prefer certificate-based client credentials. Live token calls are gated.
 */

const crypto = require('crypto');
const fs = require('fs');
const { assertLiveSharePointConfig } = require('./sharepoint-config');

function base64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function createGraphTokenProvider(options = {}) {
  const cfg = options.config || {};
  const fetchImpl = options.fetchImpl || fetch;
  let cache = null; // { accessToken, expiresAtMs }

  function clearCache() {
    cache = null;
  }

  async function getMockToken() {
    const now = Date.now();
    if (cache && cache.expiresAtMs > now + 60_000) {
      return { accessToken: cache.accessToken, expiresOn: new Date(cache.expiresAtMs), source: 'mock-cache' };
    }
    // Issue via mock token endpoint when fetchImpl is mock; otherwise synthesize.
    if (options.useTokenEndpoint !== false && options.mockTokenUrl) {
      const res = await fetchImpl(options.mockTokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'grant_type=client_credentials&client_id=mock',
      });
      if (!res.ok) {
        const err = new Error('Mock token request failed');
        err.code = 'sharepoint_auth_failed';
        err.retryable = false;
        err.status = res.status;
        throw err;
      }
      const body = await res.json();
      const expiresAtMs = Date.now() + Number(body.expires_in || 3600) * 1000;
      cache = { accessToken: body.access_token, expiresAtMs };
      return { accessToken: body.accessToken || body.access_token, expiresOn: new Date(expiresAtMs), source: 'mock-endpoint' };
    }
    const token = `mock-local-token-${crypto.randomBytes(8).toString('hex')}`;
    const expiresAtMs = Date.now() + 3600 * 1000;
    cache = { accessToken: token, expiresAtMs };
    return { accessToken: token, expiresOn: new Date(expiresAtMs), source: 'mock-local' };
  }

  function buildClientAssertion() {
    if (!cfg.privateKeyPath && !cfg.certificatePath) {
      const err = new Error('Certificate private key path is required for certificate auth');
      err.code = 'incomplete_sharepoint_config';
      err.retryable = false;
      throw err;
    }
    const keyPath = cfg.privateKeyPath || cfg.certificatePath;
    const privateKey = fs.readFileSync(keyPath, 'utf8');
    const thumb = String(cfg.certificateThumbprint || '')
      .replace(/\s+/g, '')
      .toUpperCase();
    if (!/^[0-9A-F]{40}$/.test(thumb) && !/^[0-9A-F]{64}$/.test(thumb)) {
      // Allow non-hex for tests only when explicitly marked; live requires thumbprint.
      if (!options.allowInvalidThumbprint) {
        const err = new Error('SHAREPOINT_CERTIFICATE_THUMBPRINT must be a hex thumbprint');
        err.code = 'incomplete_sharepoint_config';
        err.retryable = false;
        throw err;
      }
    }
    const x5t = base64url(Buffer.from(thumb.slice(0, 40), 'hex'));
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: 'RS256', typ: 'JWT', x5t };
    const payload = {
      aud: `https://login.microsoftonline.com/${cfg.tenantId}/oauth2/v2.0/token`,
      iss: cfg.clientId,
      sub: cfg.clientId,
      jti: crypto.randomUUID(),
      nbf: now,
      exp: now + 600,
    };
    const data = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
    const sign = crypto.createSign('RSA-SHA256');
    sign.update(data);
    sign.end();
    const sig = sign.sign(privateKey).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    return `${data}.${sig}`;
  }

  async function getLiveToken() {
    if (!cfg.sharepointLiveEnabled || !cfg.sharepointAuthLiveEnabled) {
      const err = new Error('Live SharePoint authentication is disabled by safety gates');
      err.code = 'sharepoint_live_disabled';
      err.retryable = false;
      throw err;
    }
    assertLiveSharePointConfig(cfg);
    const now = Date.now();
    if (cache && cache.expiresAtMs > now + 60_000) {
      return { accessToken: cache.accessToken, expiresOn: new Date(cache.expiresAtMs), source: 'live-cache' };
    }

    const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(cfg.tenantId)}/oauth2/v2.0/token`;
    const body = new URLSearchParams();
    body.set('client_id', cfg.clientId);
    body.set('scope', cfg.tokenScope || 'https://graph.microsoft.com/.default');
    body.set('grant_type', 'client_credentials');
    if (cfg.authMethod === 'client_secret') {
      body.set('client_secret', cfg.clientSecret);
    } else {
      body.set('client_assertion_type', 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
      body.set('client_assertion', buildClientAssertion());
    }

    const res = await fetchImpl(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!res.ok) {
      const err = new Error('SharePoint token request failed');
      err.code = 'sharepoint_auth_failed';
      err.retryable = res.status === 429 || res.status >= 500;
      err.status = res.status;
      throw err;
    }
    const json = await res.json();
    if (!json.access_token) {
      const err = new Error('Token response missing access_token');
      err.code = 'sharepoint_auth_failed';
      err.retryable = false;
      throw err;
    }
    const expiresAtMs = Date.now() + Number(json.expires_in || 3600) * 1000;
    cache = { accessToken: json.access_token, expiresAtMs };
    return { accessToken: json.access_token, expiresOn: new Date(expiresAtMs), source: 'live' };
  }

  async function getAccessToken() {
    const live = !!(cfg.sharepointLiveEnabled && cfg.sharepointAuthLiveEnabled);
    if (!live || cfg.authMethod === 'mock' || options.forceMock) {
      return getMockToken();
    }
    return getLiveToken();
  }

  return {
    getAccessToken,
    clearCache,
    get cached() {
      return cache ? { expiresAtMs: cache.expiresAtMs, hasToken: true } : null;
    },
  };
}

module.exports = {
  createGraphTokenProvider,
};
