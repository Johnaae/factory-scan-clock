'use strict';

/**
 * Reusable Microsoft Graph HTTP client with retries, timeouts, and sanitized errors.
 */

const crypto = require('crypto');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function sanitizeGraphErrorMessage(msg) {
  return String(msg || '')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer ***')
    .replace(/(client_secret|client_assertion|access_token|refresh_token)\s*[:=]\s*\S+/gi, '$1=***')
    .slice(0, 500);
}

function isRetryableStatus(status) {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function createGraphClient(options = {}) {
  const cfg = options.config || {};
  const tokenProvider = options.tokenProvider;
  const fetchImpl = options.fetchImpl || fetch;
  const baseUrl = String(cfg.graphBaseUrl || 'https://graph.microsoft.com/v1.0').replace(/\/$/, '');
  const maxRetries = Number(cfg.maxRetries != null ? cfg.maxRetries : 3);
  const initialBackoffMs = Number(cfg.initialBackoffMs != null ? cfg.initialBackoffMs : 500);
  const timeoutMs = Number(cfg.requestTimeoutMs != null ? cfg.requestTimeoutMs : 30000);
  const allowedHosts = new Set(['graph.microsoft.com', 'login.microsoftonline.com']);
  const logs = [];

  function log(event, detail = {}) {
    const entry = {
      at: new Date().toISOString(),
      event,
      ...detail,
      correlationId: detail.correlationId || null,
    };
    // Never log tokens/secrets
    if (entry.authorization) delete entry.authorization;
    if (entry.token) delete entry.token;
    logs.push(entry);
    if (logs.length > 200) logs.shift();
  }

  function assertAllowedUrl(url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch (_e) {
      const err = new Error('Invalid Graph URL');
      err.code = 'invalid_graph_url';
      err.retryable = false;
      throw err;
    }
    if (parsed.protocol !== 'https:') {
      const err = new Error('Graph requests must use HTTPS');
      err.code = 'insecure_graph_url';
      err.retryable = false;
      throw err;
    }
    if (![...allowedHosts].some((h) => parsed.hostname === h || parsed.hostname.endsWith(`.${h}`))) {
      // allow only graph host for API; token host separate
      if (parsed.hostname !== 'login.microsoftonline.com' && parsed.hostname !== 'graph.microsoft.com') {
        const err = new Error(`Refusing request to unexpected host: ${parsed.hostname}`);
        err.code = 'unexpected_graph_host';
        err.retryable = false;
        throw err;
      }
    }
    return parsed;
  }

  async function request(method, pathOrUrl, opts = {}) {
    const correlationId = opts.correlationId || crypto.randomUUID();
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${baseUrl}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
    assertAllowedUrl(url);

    let attempt = 0;
    let lastErr = null;
    while (attempt <= maxRetries) {
      attempt += 1;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      try {
        const token = opts.skipAuth ? null : await tokenProvider.getAccessToken();
        const headers = {
          Accept: 'application/json',
          'client-request-id': correlationId,
          ...(opts.headers || {}),
        };
        if (token && token.accessToken) {
          headers.Authorization = `Bearer ${token.accessToken}`;
        }
        if (opts.body != null && !headers['Content-Type'] && !Buffer.isBuffer(opts.body)) {
          headers['Content-Type'] = 'application/json';
        }
        log('graph_request', { method, url: url.replace(/access_token=[^&]+/gi, 'access_token=***'), attempt, correlationId });

        const res = await fetchImpl(url, {
          method,
          headers,
          body: opts.body != null && typeof opts.body === 'object' && !Buffer.isBuffer(opts.body) && headers['Content-Type'] === 'application/json'
            ? JSON.stringify(opts.body)
            : opts.body,
          signal: controller ? controller.signal : undefined,
          redirect: 'error', // do not follow redirects with Authorization
        });

        if (res.ok) {
          return { res, correlationId, attempt };
        }

        const status = res.status;
        let errBody = null;
        try {
          errBody = await res.json();
        } catch (_e) {
          errBody = null;
        }
        const message = sanitizeGraphErrorMessage(
          (errBody && errBody.error && (errBody.error.message || errBody.error.code)) || `Graph HTTP ${status}`
        );
        const err = new Error(message);
        err.status = status;
        err.correlationId = correlationId;
        err.body = errBody;
        if (status === 401) err.code = 'sharepoint_unauthorized';
        else if (status === 403) err.code = 'sharepoint_forbidden';
        else if (status === 404) err.code = 'sharepoint_not_found';
        else if (status === 409) err.code = 'sharepoint_conflict';
        else if (status === 412) err.code = 'sharepoint_precondition';
        else if (status === 429) err.code = 'sharepoint_throttled';
        else if (status >= 500) err.code = 'sharepoint_server_error';
        else err.code = 'sharepoint_bad_request';
        err.retryable = isRetryableStatus(status);
        lastErr = err;

        if (!err.retryable || attempt > maxRetries) throw err;
        const retryAfter = Number(res.headers.get && res.headers.get('retry-after'));
        const backoff = Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : Math.min(30000, initialBackoffMs * 2 ** (attempt - 1)) + Math.floor(Math.random() * 100);
        log('graph_retry', { status, attempt, backoff, correlationId });
        if (!options.skipBackoff) await sleep(backoff);
      } catch (err) {
        if (err && err.name === 'AbortError') {
          const timeoutErr = new Error('Graph request timed out');
          timeoutErr.code = 'sharepoint_timeout';
          timeoutErr.retryable = true;
          timeoutErr.correlationId = correlationId;
          lastErr = timeoutErr;
          if (attempt > maxRetries) throw timeoutErr;
        } else if (err && err.retryable && attempt <= maxRetries) {
          lastErr = err;
          const backoff = Math.min(30000, initialBackoffMs * 2 ** (attempt - 1)) + Math.floor(Math.random() * 100);
          if (!options.skipBackoff) await sleep(backoff);
        } else {
          throw err;
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    throw lastErr || new Error('Graph request failed');
  }

  async function getJson(path, opts) {
    const { res, correlationId } = await request('GET', path, opts);
    return { data: await res.json(), correlationId, status: res.status };
  }

  async function putBytes(path, bytes, opts = {}) {
    const { res, correlationId } = await request('PUT', path, {
      ...opts,
      body: bytes,
      headers: {
        'Content-Type': 'application/octet-stream',
        ...(opts.headers || {}),
      },
    });
    let data = null;
    try {
      data = await res.json();
    } catch (_e) {
      data = null;
    }
    return { data, correlationId, status: res.status };
  }

  async function postJson(path, body, opts) {
    const { res, correlationId } = await request('POST', path, { ...opts, body });
    return { data: await res.json(), correlationId, status: res.status };
  }

  async function getBytes(path, opts) {
    const { res, correlationId } = await request('GET', path, opts);
    const buf = Buffer.from(await res.arrayBuffer());
    return { data: buf, correlationId, status: res.status };
  }

  return {
    request,
    getJson,
    putBytes,
    postJson,
    getBytes,
    get logs() {
      return logs.slice();
    },
    clearLogs() {
      logs.length = 0;
    },
  };
}

module.exports = {
  createGraphClient,
  sanitizeGraphErrorMessage,
  isRetryableStatus,
};
