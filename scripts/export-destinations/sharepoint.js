'use strict';

/**
 * Microsoft Graph SharePoint destination for five-file Production Planning packages.
 * Default mode is mock (no network). Live auth/upload require explicit staged gates.
 */

const crypto = require('crypto');
const {
  loadSharePointConfig,
  assertLiveSharePointConfig,
  sanitizeSharePointConfigForLog,
} = require('./sharepoint-config');
const { createMockGraphEnvironment } = require('./graph-mock');
const { createGraphTokenProvider } = require('./graph-auth');
const { createGraphClient } = require('./graph-client');

function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

function encodePath(pathStr) {
  return String(pathStr || '')
    .split('/')
    .filter(Boolean)
    .map((p) => encodeURIComponent(p))
    .join('/');
}

function createSharePointDestination(options = {}) {
  const provider = 'sharepoint';
  const cfg = loadSharePointConfig(options.config || options.sharepoint || {});
  const forceMock = options.forceMock === true || options.mode === 'mock' || !cfg.sharepointLiveEnabled;

  // Live gates: force/manual job flags must never flip these on.
  if (options.forceScheduled || options.forceLive) {
    // Explicitly ignore — safety.
  }

  let mockEnv = options.mockEnv || null;
  if (forceMock && !mockEnv) {
    mockEnv = createMockGraphEnvironment({
      tenantId: cfg.tenantId || 'mock-tenant',
      clientId: cfg.clientId || 'mock-client',
      siteId: cfg.siteId || 'mock-site-id',
      driveId: cfg.driveId || 'mock-drive-id',
      folderId: cfg.folderId || 'mock-folder-id',
      folderPath: cfg.folderPath || 'Daily Production Scans',
    });
    // Align config IDs to mock so validation passes in mock mode without real secrets.
    cfg.tenantId = cfg.tenantId || mockEnv.tenantId;
    cfg.clientId = cfg.clientId || mockEnv.clientId;
    cfg.siteId = cfg.siteId || mockEnv.siteId;
    cfg.driveId = cfg.driveId || mockEnv.driveId;
    cfg.folderId = cfg.folderId || mockEnv.folderId;
    cfg.authMethod = 'mock';
  }

  if (!forceMock) {
    assertLiveSharePointConfig(cfg);
  }

  const fetchImpl = options.fetchImpl || (mockEnv ? mockEnv.fetch.bind(mockEnv) : fetch);
  const tokenProvider =
    options.tokenProvider ||
    createGraphTokenProvider({
      config: {
        ...cfg,
        sharepointLiveEnabled: forceMock ? false : cfg.sharepointLiveEnabled,
        sharepointAuthLiveEnabled: forceMock ? false : cfg.sharepointAuthLiveEnabled,
        authMethod: forceMock ? 'mock' : cfg.authMethod,
      },
      fetchImpl,
      forceMock,
      mockTokenUrl: `https://login.microsoftonline.com/${encodeURIComponent(cfg.tenantId || 'mock-tenant')}/oauth2/v2.0/token`,
      useTokenEndpoint: true,
    });
  const graph =
    options.graphClient ||
    createGraphClient({
      config: cfg,
      tokenProvider,
      fetchImpl,
      skipBackoff: !!options.skipBackoff,
    });

  const folderPath = String(cfg.folderPath || 'Daily Production Scans').replace(/^\/+|\/+$/g, '');
  const driveId = cfg.driveId;
  const folderId = cfg.folderId;
  const siteId = cfg.siteId;

  function assertLiveUploadAllowed() {
    if (forceMock) return;
    if (!cfg.sharepointLiveEnabled || !cfg.sharepointUploadLiveEnabled) {
      const err = new Error('Live SharePoint upload is disabled by safety gates');
      err.code = 'sharepoint_upload_disabled';
      err.retryable = false;
      throw err;
    }
  }

  function assertLiveValidateAllowed() {
    if (forceMock) return;
    if (!cfg.sharepointLiveEnabled || !cfg.sharepointValidateLiveEnabled) {
      const err = new Error('Live SharePoint validation is disabled by safety gates');
      err.code = 'sharepoint_validate_disabled';
      err.retryable = false;
      throw err;
    }
  }

  async function validateConfig() {
    if (!forceMock && (!cfg.sharepointLiveEnabled || !cfg.sharepointValidateLiveEnabled)) {
      const err = new Error('Live SharePoint validation is disabled; use mock mode or enable staged live gates');
      err.code = 'sharepoint_validate_disabled';
      err.retryable = false;
      throw err;
    }
    if (!forceMock) assertLiveSharePointConfig(cfg);
    return {
      ok: true,
      provider,
      mode: forceMock ? 'mock' : 'live',
      config: sanitizeSharePointConfigForLog(cfg),
    };
  }

  /**
   * Read-only connection validation — must not create/upload/delete.
   */
  async function verifyConnection() {
    if (!forceMock) assertLiveValidateAllowed();
    const site = await graph.getJson(`/sites/${encodeURIComponent(siteId)}`);
    const drive = await graph.getJson(`/drives/${encodeURIComponent(driveId)}`);
    const folder = await graph.getJson(`/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(folderId)}`);
    if (!folder.data || !folder.data.id) {
      const err = new Error('Destination folder not found');
      err.code = 'sharepoint_not_found';
      err.retryable = false;
      throw err;
    }
    if (folder.data.parentReference && folder.data.parentReference.driveId && folder.data.parentReference.driveId !== driveId) {
      const err = new Error('Destination folder does not belong to configured drive');
      err.code = 'sharepoint_destination_mismatch';
      err.retryable = false;
      throw err;
    }
    // Resolve path and ensure it matches configured folder path leaf / ID
    const byPath = await graph.getJson(`/drives/${encodeURIComponent(driveId)}/root:/${encodePath(folderPath)}`);
    if (byPath.data.id !== folder.data.id) {
      const err = new Error('Configured folder ID does not match folder path');
      err.code = 'sharepoint_destination_mismatch';
      err.retryable = false;
      throw err;
    }
    return {
      ok: true,
      provider,
      mode: forceMock ? 'mock' : 'live',
      site: { id: site.data.id, name: site.data.name },
      drive: { id: drive.data.id, name: drive.data.name },
      folder: { id: folder.data.id, name: folder.data.name, path: folderPath },
      read_only: true,
      mutated: false,
    };
  }

  async function ensureHistoryFolders(historyDir) {
    // historyDir like History/2026/12/2026-12-13/daily — create under destination folder via uploads path
    // Mock/simple upload creates intermediate folders as needed on PUT.
    return `${folderPath}/${String(historyDir).replace(/^\/+|\/+$/g, '')}`.replace(/\/+/g, '/');
  }

  async function uploadFile(remoteParentPath, filename, csvText, opts = {}) {
    const body = Buffer.from(String(csvText ?? ''), 'utf8');
    const localSha = sha256Text(body.toString('utf8'));
    if (opts.sha256 && opts.sha256 !== localSha) {
      const err = new Error(`Local checksum mismatch before upload: ${filename}`);
      err.code = 'checksum_mismatch';
      err.retryable = false;
      throw err;
    }
    const remotePath = `${remoteParentPath}/${filename}`.replace(/\/+/g, '/');
    const putUrl = `/drives/${encodeURIComponent(driveId)}/root:/${encodePath(remotePath)}:/content`;
    const headers = {};
    if (opts.ifMatch) headers['If-Match'] = opts.ifMatch;
    const uploaded = await graph.putBytes(putUrl, body, { headers });
    const item = uploaded.data || {};
    // Verify via metadata + optional download
    let verificationMethod = 'size';
    let remoteSha = null;
    const meta = await graph.getJson(`/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(item.id)}`);
    const remoteSize = Number(meta.data.size);
    if (remoteSize !== body.length) {
      const err = new Error(`Remote size mismatch for ${filename}: expected ${body.length}, got ${remoteSize}`);
      err.code = 'remote_size_mismatch';
      err.retryable = true;
      throw err;
    }
    // Independent SHA-256 from downloaded bytes (Graph does not reliably return SHA-256)
    const downloaded = await graph.getBytes(`/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(item.id)}/content`);
    remoteSha = sha256Text(downloaded.data.toString('utf8'));
    verificationMethod = 'download_sha256';
    if (remoteSha !== localSha) {
      const err = new Error(`Remote SHA-256 mismatch for ${filename}`);
      err.code = 'remote_checksum_mismatch';
      err.retryable = true;
      throw err;
    }
    return {
      filename,
      id: item.id || meta.data.id,
      eTag: meta.data.eTag || item.eTag || null,
      size: remoteSize,
      local_sha256: localSha,
      remote_sha256: remoteSha,
      verification_method: verificationMethod,
      remote_path: remotePath,
    };
  }

  async function deliver() {
    const err = new Error('SharePoint single-file deliver() is not used for Phase 4.2; use deliverPackage().');
    err.code = 'use_deliver_package';
    err.retryable = false;
    throw err;
  }

  async function deliverPackage({
    files,
    manifest,
    historyDir,
    writeDated = true,
    writeLatest = true,
    replaceLatest = true,
    failAfterFile = null,
    failBeforeLatest = false,
    simulateInterrupt = false,
    expectedFileCount = null,
  }) {
    assertLiveUploadAllowed();

    const list = Array.isArray(files) ? files : [];
    const expectedCount =
      expectedFileCount != null ? Number(expectedFileCount) : list.length === 1 ? 1 : 5;
    if (![1, 5].includes(expectedCount) || list.length !== expectedCount) {
      const err = new Error(
        `Package must contain exactly ${expectedCount} customer-facing CSV file(s), got ${list.length}.`
      );
      err.code = 'package_file_count';
      err.retryable = false;
      throw err;
    }

    // Local validation first — never upload unvalidated bytes
    for (const f of list) {
      const body = String(f.csvText ?? '');
      const digest = sha256Text(body);
      if (f.sha256 && f.sha256 !== digest) {
        const err = new Error(`Package file checksum mismatch: ${f.filename}`);
        err.code = 'checksum_mismatch';
        err.retryable = false;
        throw err;
      }
      f._localSha256 = digest;
      f._bytes = Buffer.byteLength(body, 'utf8');
    }

    if (simulateInterrupt) {
      const err = new Error('Simulated interrupt before SharePoint publication');
      err.code = 'publication_interrupted';
      err.retryable = true;
      throw err;
    }

    const runId = (manifest && manifest.export_run_id) || `pkg_${Date.now()}`;
    const result = {
      ok: false,
      provider,
      mode: forceMock ? 'mock' : 'live',
      delivery_status: 'PENDING',
      history_dir: null,
      dated_delivered: false,
      latest_delivered: false,
      files: [],
      latest_files: [],
      completion_marker: null,
      previous_latest_preserved: !replaceLatest,
      verification: [],
    };

    try {
      if (writeDated) {
        const histParent = await ensureHistoryFolders(historyDir);
        // Idempotent: if completion marker exists with same checksums, success
        try {
          const markerPath = `${histParent}/${cfg.readinessMarkerName || '.package-complete.json'}`;
          const existingMarker = await graph.getJson(`/drives/${encodeURIComponent(driveId)}/root:/${encodePath(markerPath)}`);
          if (existingMarker.data && existingMarker.data.id) {
            const content = await graph.getBytes(
              `/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(existingMarker.data.id)}/content`
            );
            const prior = JSON.parse(content.data.toString('utf8'));
            const priorHashes = (prior.files || []).map((x) => x.sha256).join(',');
            const nextHashes = list.map((f) => f._localSha256).join(',');
            if (priorHashes === nextHashes) {
              result.ok = true;
              result.delivery_status = 'COMPLETE';
              result.dated_delivered = true;
              result.duplicate_historical_package = true;
              result.history_dir = historyDir;
              result.completion_marker = markerPath;
              result.files = prior.files || [];
              result.latest_delivered = !replaceLatest;
              return result;
            }
          }
        } catch (err) {
          if (!(err && (err.status === 404 || err.code === 'sharepoint_not_found'))) throw err;
        }

        for (let i = 0; i < list.length; i += 1) {
          if (failAfterFile != null && i >= Number(failAfterFile)) {
            const err = new Error(`Simulated SharePoint publication failure after file index ${failAfterFile}`);
            err.code = 'partial_package_publication';
            err.retryable = true;
            err.delivery = {
              ...result,
              delivery_status: 'PARTIAL',
              dated_delivered: i > 0,
            };
            throw err;
          }
          const f = list[i];
          const uploaded = await uploadFile(histParent, f.filename, f.csvText, { sha256: f._localSha256 });
          result.files.push({
            key: f.key,
            filename: f.filename,
            id: uploaded.id,
            path: uploaded.remote_path,
            sha256: uploaded.remote_sha256,
            bytes: uploaded.size,
            row_count: f.row_count,
            column_count: f.column_count,
            eTag: uploaded.eTag,
            verification_method: uploaded.verification_method,
          });
          result.verification.push({
            filename: f.filename,
            method: uploaded.verification_method,
            local_sha256: uploaded.local_sha256,
            remote_sha256: uploaded.remote_sha256,
            size: uploaded.size,
          });
        }

        // Completion marker (operational) — not Jeff's CSV import files
        const markerBody = `${JSON.stringify(
          {
            export_run_id: runId,
            completed_at: new Date().toISOString(),
            history_dir: historyDir,
            files: result.files.map((f) => ({
              key: f.key,
              filename: f.filename,
              sha256: f.sha256,
              bytes: f.bytes,
              id: f.id,
              verification_method: f.verification_method,
            })),
          },
          null,
          2
        )}\n`;
        const markerName = cfg.readinessMarkerName || '.package-complete.json';
        const markerUpload = await uploadFile(histParent, markerName, markerBody);
        result.completion_marker = markerUpload.remote_path;
        // Optionally upload ops manifest outside default Jeff import expectations
        if (cfg.publishOperationalManifest && manifest) {
          const safeManifest = { ...manifest };
          delete safeManifest.secrets;
          await uploadFile(histParent, 'manifest.json', `${JSON.stringify(safeManifest, null, 2)}\n`);
        }
        result.history_dir = historyDir;
        result.dated_delivered = true;
      }

      if (writeLatest && replaceLatest) {
        if (failBeforeLatest) {
          const err = new Error('Simulated SharePoint failure after historical package, before latest replacement.');
          err.code = 'partial_package_publication';
          err.retryable = true;
          err.delivery = {
            ...result,
            delivery_status: 'PARTIAL',
            dated_delivered: !!result.dated_delivered,
            latest_delivered: false,
            previous_latest_preserved: true,
          };
          throw err;
        }
        for (const f of list) {
          const latestName = f.latestFilename || f.latest_filename || f.filename.replace(/\.csv$/i, '-latest.csv');
          // Concurrency: if file exists, use If-Match eTag when available
          let ifMatch = null;
          try {
            const existing = await graph.getJson(
              `/drives/${encodeURIComponent(driveId)}/root:/${encodePath(`${folderPath}/${latestName}`)}`
            );
            ifMatch = existing.data && existing.data.eTag ? existing.data.eTag : null;
          } catch (err) {
            if (!(err && (err.status === 404 || err.code === 'sharepoint_not_found'))) throw err;
          }
          const uploaded = await uploadFile(folderPath, latestName, f.csvText, {
            sha256: f._localSha256,
            ifMatch,
          });
          result.latest_files.push({
            key: f.key,
            latest_filename: latestName,
            id: uploaded.id,
            sha256: uploaded.remote_sha256,
            verification_method: uploaded.verification_method,
            eTag: uploaded.eTag,
          });
        }
        const packageMarker = {
          export_run_id: runId,
          updated_at: new Date().toISOString(),
          files: result.latest_files,
          history_dir: result.history_dir,
          warning:
            'If an importer reads five fixed latest filenames without checking this readiness marker, a partial update window can exist because SharePoint cannot replace five files atomically.',
        };
        const markerUpload = await uploadFile(
          folderPath,
          'production-planning-package-latest.marker.json',
          `${JSON.stringify(packageMarker, null, 2)}\n`
        );
        result.package_latest_marker = markerUpload.remote_path;
        result.latest_delivered = true;
      } else if (writeLatest && !replaceLatest) {
        result.latest_delivered = false;
        result.previous_latest_preserved = true;
      }

      const datedOk = !writeDated || result.dated_delivered;
      const latestOk = !writeLatest || result.latest_delivered || !replaceLatest;
      result.ok = datedOk && latestOk;
      result.delivery_status = result.ok ? 'COMPLETE' : 'PARTIAL';
      if (!result.ok) {
        const err = new Error('SharePoint package delivery incomplete');
        err.code = 'partial_delivery';
        err.retryable = true;
        err.delivery = result;
        throw err;
      }
      return result;
    } catch (err) {
      if (!err.delivery) {
        err.delivery = {
          ...result,
          ok: false,
          delivery_status: result.dated_delivered ? 'PARTIAL' : 'FAILED',
        };
      }
      throw err;
    }
  }

  return {
    provider,
    mode: forceMock ? 'mock' : 'live',
    config: sanitizeSharePointConfigForLog(cfg),
    mockEnv,
    graph,
    tokenProvider,
    validateConfig,
    verifyConnection,
    deliver,
    deliverPackage,
    interfaceNotes: {
      auth: 'Application-only Entra client credentials; certificate preferred; client secret optional alternative.',
      permissions: 'Sites.Selected application permission with explicit site grant; folder restriction enforced by app config.',
      package_contract: 'deliverPackage with five CSVs + readiness marker; not a single atomic SharePoint transaction.',
      importer_risk:
        'Fixed latest filenames can be partially updated; prefer readiness marker if importer supports it.',
    },
  };
}

module.exports = {
  createSharePointDestination,
};
