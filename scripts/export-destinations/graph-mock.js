'use strict';

/**
 * Deterministic mocked Microsoft Graph + token endpoint for Phase 4.2 tests.
 * Never performs network I/O.
 */

const crypto = require('crypto');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function createMockGraphEnvironment(options = {}) {
  const tenantId = options.tenantId || 'mock-tenant';
  const siteId = options.siteId || 'mock-site-id';
  const driveId = options.driveId || 'mock-drive-id';
  const folderId = options.folderId || 'mock-folder-id';
  const folderPath = options.folderPath || 'Daily Production Scans';
  const clientId = options.clientId || 'mock-client-id';

  const state = {
    tokensIssued: 0,
    requests: [],
    failAuthOnce: !!options.failAuthOnce,
    failAuthAlways: !!options.failAuthAlways,
    missingPermission: !!options.missingPermission,
    rateLimitOnce: !!options.rateLimitOnce,
    serverErrorOnce: !!options.serverErrorOnce,
    etagConflictOn: options.etagConflictOn || null, // filename
    sizeMismatchOn: options.sizeMismatchOn || null,
    corruptDownloadOn: options.corruptDownloadOn || null,
    interruptUploadAfter: options.interruptUploadAfter != null ? Number(options.interruptUploadAfter) : null,
    uploadsCompleted: 0,
    items: new Map(), // path -> item
    deleted: [],
  };

  // Seed root folder
  const rootFolder = {
    id: folderId,
    name: folderPath.split('/').pop(),
    parentReference: { driveId, siteId },
    folder: {},
    eTag: '"folder-etag-1"',
    size: 0,
  };
  state.items.set(`drive:${driveId}:id:${folderId}`, rootFolder);
  state.items.set(`drive:${driveId}:path:${folderPath}`, rootFolder);

  function record(req) {
    state.requests.push({
      method: req.method,
      url: req.url,
      hasAuth: !!(req.headers && (req.headers.Authorization || req.headers.authorization)),
      at: new Date().toISOString(),
    });
  }

  function json(status, body, headers = {}) {
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: {
        get: (k) => headers[String(k).toLowerCase()] || headers[k] || null,
        ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
      },
      async json() {
        return body;
      },
      async text() {
        return typeof body === 'string' ? body : JSON.stringify(body);
      },
      async arrayBuffer() {
        if (Buffer.isBuffer(body)) return body;
        return Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
      },
    };
  }

  function ensureChildFolder(parentPath, name) {
    const pathKey = `${parentPath}/${name}`.replace(/\/+/g, '/');
    const existing = state.items.get(`drive:${driveId}:path:${pathKey}`);
    if (existing) return existing;
    const id = `folder_${sha256(pathKey).slice(0, 12)}`;
    const item = {
      id,
      name,
      parentReference: { driveId, path: `/drive/root:/${parentPath}` },
      folder: {},
      eTag: `"etag-${id}"`,
      size: 0,
    };
    state.items.set(`drive:${driveId}:id:${id}`, item);
    state.items.set(`drive:${driveId}:path:${pathKey}`, item);
    return item;
  }

  function putFile(parentPath, name, contentBuf, ifMatch) {
    const pathKey = `${parentPath}/${name}`.replace(/\/+/g, '/');
    const key = `drive:${driveId}:path:${pathKey}`;
    const existing = state.items.get(key);
    if (ifMatch && existing && existing.eTag && ifMatch !== existing.eTag && ifMatch !== '*') {
      const errBody = { error: { code: 'preconditionFailed', message: 'ETag mismatch' } };
      return { status: 412, body: errBody };
    }
    if (state.etagConflictOn && name === state.etagConflictOn && existing) {
      return { status: 412, body: { error: { code: 'preconditionFailed', message: 'Simulated ETag conflict' } } };
    }
    const id = existing ? existing.id : `file_${sha256(pathKey).slice(0, 12)}`;
    const digest = sha256(contentBuf);
    let size = contentBuf.length;
    if (state.sizeMismatchOn === name) size = size + 1;
    const item = {
      id,
      name,
      size,
      file: { hashes: { quickXorHash: 'mock' } },
      eTag: `"etag-${id}-${digest.slice(0, 8)}"`,
      parentReference: { driveId, path: `/drive/root:/${parentPath}` },
      _content: Buffer.from(contentBuf),
      _sha256: digest,
    };
    state.items.set(`drive:${driveId}:id:${id}`, item);
    state.items.set(key, item);
    state.uploadsCompleted += 1;
    return { status: 200, body: { ...item, _content: undefined, _sha256: undefined } };
  }

  async function fetchImpl(url, init = {}) {
    const method = String(init.method || 'GET').toUpperCase();
    record({ method, url, headers: init.headers || {} });
    const u = String(url);

    // Token endpoint
    if (u.includes('login.microsoftonline.com') && u.includes('/oauth2/v2.0/token')) {
      if (state.failAuthAlways || state.failAuthOnce) {
        state.failAuthOnce = false;
        return json(401, { error: 'invalid_client', error_description: 'Mock authentication failure' });
      }
      state.tokensIssued += 1;
      return json(200, {
        token_type: 'Bearer',
        expires_in: 3600,
        access_token: `mock-token-${state.tokensIssued}-${crypto.randomBytes(4).toString('hex')}`,
        ext_expires_in: 3600,
      });
    }

    // Graph only
    if (!u.startsWith('https://graph.microsoft.com/')) {
      return json(400, { error: { message: 'Mock only allows Microsoft Graph and token endpoints' } });
    }

    if (state.missingPermission) {
      return json(403, { error: { code: 'accessDenied', message: 'Mock missing Sites.Selected permission' } });
    }
    if (state.rateLimitOnce) {
      state.rateLimitOnce = false;
      return json(429, { error: { code: 'tooManyRequests', message: 'Mock throttle' } }, { 'retry-after': '1' });
    }
    if (state.serverErrorOnce) {
      state.serverErrorOnce = false;
      return json(503, { error: { code: 'serviceNotAvailable', message: 'Mock 503' } });
    }

    // Site
    if (method === 'GET' && /\/sites\/[^/]+$/.test(u) && !u.includes('/drive')) {
      if (!u.includes(encodeURIComponent(siteId)) && !u.includes(siteId)) {
        return json(404, { error: { code: 'itemNotFound', message: 'Site not found' } });
      }
      return json(200, { id: siteId, name: 'Mock Site', webUrl: 'https://contoso.sharepoint.com/sites/mock' });
    }

    // Drive
    if (method === 'GET' && /\/drives\/[^/]+$/.test(u)) {
      if (!u.includes(driveId)) return json(404, { error: { code: 'itemNotFound', message: 'Drive not found' } });
      return json(200, { id: driveId, name: 'Documents', driveType: 'documentLibrary' });
    }

    // Item by id
    const byId = u.match(/\/drives\/([^/]+)\/items\/([^/?]+)$/);
    if (method === 'GET' && byId) {
      const item = state.items.get(`drive:${byId[1]}:id:${decodeURIComponent(byId[2])}`);
      if (!item) return json(404, { error: { code: 'itemNotFound', message: 'Item not found' } });
      const { _content, _sha256, ...pub } = item;
      return json(200, pub);
    }

    // Content download
    const contentMatch = u.match(/\/drives\/([^/]+)\/items\/([^/?]+)\/content$/);
    if (method === 'GET' && contentMatch) {
      const item = state.items.get(`drive:${contentMatch[1]}:id:${decodeURIComponent(contentMatch[2])}`);
      if (!item || !item._content) return json(404, { error: { code: 'itemNotFound', message: 'Content not found' } });
      let buf = item._content;
      if (state.corruptDownloadOn && item.name === state.corruptDownloadOn) {
        buf = Buffer.from(`${buf.toString('utf8')}CORRUPT`);
      }
      return {
        status: 200,
        ok: true,
        headers: { get: () => null },
        async arrayBuffer() {
          return buf;
        },
        async text() {
          return buf.toString('utf8');
        },
        async json() {
          throw new Error('not json');
        },
      };
    }

    // Path resolve: /drives/{id}/root:/path:
    const pathGet = u.match(/\/drives\/([^/]+)\/root:\/(.+)$/);
    if (method === 'GET' && pathGet) {
      let p = decodeURIComponent(pathGet[2]);
      p = p.replace(/:$/, '').replace(/\/content$/, '');
      const item = state.items.get(`drive:${pathGet[1]}:path:${p}`);
      if (!item) return json(404, { error: { code: 'itemNotFound', message: `Path not found: ${p}` } });
      const { _content, _sha256, ...pub } = item;
      return json(200, pub);
    }

    // Create folder via children POST (simplified)
    const childrenPost = u.match(/\/drives\/([^/]+)\/items\/([^/]+)\/children$/);
    if (method === 'POST' && childrenPost) {
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body || {};
      const parent = state.items.get(`drive:${childrenPost[1]}:id:${decodeURIComponent(childrenPost[2])}`);
      if (!parent) return json(404, { error: { code: 'itemNotFound', message: 'Parent not found' } });
      // Find parent path
      let parentPath = folderPath;
      for (const [k, v] of state.items.entries()) {
        if (k.startsWith(`drive:${driveId}:path:`) && v.id === parent.id) {
          parentPath = k.slice(`drive:${driveId}:path:`.length);
          break;
        }
      }
      const created = ensureChildFolder(parentPath, body.name || 'folder');
      return json(201, created);
    }

    // Simple upload PUT .../root:/path/file.csv:/content
    const putContent = u.match(/\/drives\/([^/]+)\/root:\/(.+):\/content$/);
    if (method === 'PUT' && putContent) {
      if (state.interruptUploadAfter != null && state.uploadsCompleted >= state.interruptUploadAfter) {
        return json(500, { error: { code: 'interrupted', message: 'Mock upload interruption' } });
      }
      const full = decodeURIComponent(putContent[2]);
      const parts = full.split('/').filter(Boolean);
      const name = parts.pop();
      let parentPath = parts.join('/') || folderPath;
      // Ensure intermediate folder path keys exist for discovery
      const segs = parentPath.split('/').filter(Boolean);
      let built = '';
      for (const seg of segs) {
        const prev = built;
        built = built ? `${built}/${seg}` : seg;
        if (!state.items.has(`drive:${driveId}:path:${built}`)) {
          ensureChildFolder(prev || folderPath, seg);
        }
      }
      const bodyBuf = Buffer.isBuffer(init.body)
        ? init.body
        : Buffer.from(init.body == null ? '' : String(init.body), 'utf8');
      const ifMatch = (init.headers && (init.headers['If-Match'] || init.headers['if-match'])) || null;
      const result = putFile(parentPath, name, bodyBuf, ifMatch);
      return json(result.status, result.body);
    }

    // Delete — intentionally unsupported for safety in mock unless explicit
    if (method === 'DELETE') {
      return json(403, { error: { code: 'accessDenied', message: 'Mock forbids deletes of unrelated items' } });
    }

    return json(404, { error: { code: 'notSupported', message: `Mock unhandled ${method} ${u}` } });
  }

  return {
    mode: 'mock',
    tenantId,
    siteId,
    driveId,
    folderId,
    folderPath,
    clientId,
    fetch: fetchImpl,
    state,
    configure(patch = {}) {
      Object.assign(state, patch);
    },
    listItems() {
      const out = [];
      for (const [k, v] of state.items.entries()) {
        if (!k.includes(':path:')) continue;
        out.push({ path: k.split(':path:')[1], id: v.id, name: v.name, size: v.size, eTag: v.eTag });
      }
      return out;
    },
  };
}

module.exports = {
  createMockGraphEnvironment,
};
