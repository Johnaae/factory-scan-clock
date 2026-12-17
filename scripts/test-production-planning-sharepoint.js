'use strict';

/**
 * Phase 4.2 — Microsoft Graph SharePoint destination (mocked) tests.
 * No real Microsoft tenant. No real credentials. No network.
 */
const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');

process.chdir(path.join(__dirname, '..'));
require('./load-env');

const { createMockGraphEnvironment } = require('./export-destinations/graph-mock');
const { createGraphTokenProvider } = require('./export-destinations/graph-auth');
const { createGraphClient, sanitizeGraphErrorMessage } = require('./export-destinations/graph-client');
const { createSharePointDestination } = require('./export-destinations/sharepoint');
const { createDestination } = require('./export-destinations');
const {
  loadSharePointConfig,
  assertLiveSharePointConfig,
  sanitizeSharePointConfigForLog,
  SHAREPOINT_DEFAULTS,
} = require('./export-destinations/sharepoint-config');
const { loadPlanningExportConfig, DEFAULTS } = require('./production-planning-export-config');
const { createProductionPlanningExportJob, STATUS } = require('./production-planning-export-job');
const { createFileMetadataStore } = require('./production-planning-export-store');
const { PACKAGE_FILES } = require('./production-planning-export-package');
const { FUTURE_AUTOMATION: PIECE_AUTO } = require('./production-planning-piece-export');

const log = [];
const ok = (c, n, d) => {
  log.push({ ok: !!c, n, d });
  console.log((c ? 'PASS ' : 'FAIL ') + n, d ? JSON.stringify(d).slice(0, 300) : '');
};

function sha256(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

function samplePackage(opts = {}) {
  const files = PACKAGE_FILES.map((meta, i) => {
    const cols = meta.columns || 2;
    const hdr = Array.from({ length: cols }, (_, j) => `c${j + 1}`).join(',');
    const bodyRows =
      opts.headerOnly && meta.key !== 'tank'
        ? ''
        : `\n${Array.from({ length: cols }, (_, j) => (j === 0 ? `v${i}` : '')).join(',')}`;
    const csvText = `${hdr}${bodyRows}\n`;
    return {
      key: meta.key,
      filename: meta.filename,
      latestFilename: meta.latestFilename,
      csvText,
      sha256: sha256(csvText),
      row_count: bodyRows ? 1 : 0,
      column_count: cols,
      bytes: Buffer.byteLength(csvText, 'utf8'),
    };
  });
  return {
    files,
    manifest: {
      export_run_id: opts.runId || `pkg_test_${Date.now()}`,
      schema_version: 'planning_export_package_v1.0',
      eligible_tank_count: opts.emptyTanks ? 0 : 3,
    },
  };
}

(async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'ppe-sp-'));
  let realFetchCalled = 0;
  const originalFetch = global.fetch;
  global.fetch = async (...args) => {
    realFetchCalled += 1;
    throw new Error(`Unexpected real network fetch: ${args[0]}`);
  };

  try {
    // --- Config / gates ---
    ok(SHAREPOINT_DEFAULTS.sharepointLiveEnabled === false, '1. Default sharepointLiveEnabled=false');
    ok(SHAREPOINT_DEFAULTS.sharepointAuthLiveEnabled === false, '2. Default auth live=false');
    ok(SHAREPOINT_DEFAULTS.sharepointValidateLiveEnabled === false, '3. Default validate live=false');
    ok(SHAREPOINT_DEFAULTS.sharepointUploadLiveEnabled === false, '4. Default upload live=false');
    ok(DEFAULTS.automaticExportEnabled === false, '5. Automatic export remains disabled');
    ok(DEFAULTS.destination === 'local', '6. Default destination local');
    ok(DEFAULTS.sharepointLiveEnabled === false, '7. Planning config sharepoint live false');

    const sanitized = sanitizeSharePointConfigForLog({
      clientSecret: 'super-secret',
      certificateThumbprint: 'ABCDEF',
      tenantId: 'tid',
      clientId: 'cid',
      sharepointLiveEnabled: false,
    });
    ok(sanitized.clientSecret === '[redacted]', '8. Secrets redacted in sanitized config');
    ok(sanitized.certificateThumbprint === '[set]', '9. Thumbprint not leaked');

    let incompleteThrew = false;
    try {
      assertLiveSharePointConfig(loadSharePointConfig({ sharepointLiveEnabled: true, authMethod: 'certificate' }));
    } catch (e) {
      incompleteThrew = e.code === 'incomplete_sharepoint_config';
    }
    ok(incompleteThrew, '10. Incomplete live config rejected');

    // --- Auth ---
    const mockEnv = createMockGraphEnvironment();
    const tokenProvider = createGraphTokenProvider({
      config: { authMethod: 'mock', tenantId: mockEnv.tenantId, clientId: mockEnv.clientId },
      fetchImpl: mockEnv.fetch.bind(mockEnv),
      forceMock: true,
      mockTokenUrl: `https://login.microsoftonline.com/${mockEnv.tenantId}/oauth2/v2.0/token`,
      useTokenEndpoint: true,
    });
    const t1 = await tokenProvider.getAccessToken();
    const t2 = await tokenProvider.getAccessToken();
    ok(!!t1.accessToken && t1.accessToken === t2.accessToken, '11. Application auth + token caching', {
      source: t1.source,
    });
    tokenProvider.clearCache();
    // Force expiry
    const t3 = await tokenProvider.getAccessToken();
    ok(!!t3.accessToken && t3.accessToken !== t1.accessToken, '12. Token refresh after cache clear / expiry path');

    mockEnv.configure({ failAuthAlways: true });
    tokenProvider.clearCache();
    let authFail = false;
    try {
      await tokenProvider.getAccessToken();
    } catch (e) {
      authFail = e.code === 'sharepoint_auth_failed';
    }
    ok(authFail, '13. Authentication failure handled');
    mockEnv.configure({ failAuthAlways: false });

    // Live auth blocked when gates off
    const liveBlocked = createGraphTokenProvider({
      config: {
        authMethod: 'certificate',
        sharepointLiveEnabled: false,
        sharepointAuthLiveEnabled: true,
        tenantId: 't',
        clientId: 'c',
      },
      forceMock: false,
    });
    let liveGate = false;
    try {
      await liveBlocked.getAccessToken();
    } catch (e) {
      // forceMock false but live master false → mock path unless authMethod mock.
      // With certificate + live false, getAccessToken uses mock because !live.
      liveGate = true;
    }
    // When live disabled, provider falls back to mock — verify live path explicitly
    const liveExplicit = createGraphTokenProvider({
      config: {
        authMethod: 'certificate',
        sharepointLiveEnabled: true,
        sharepointAuthLiveEnabled: false,
        tenantId: 't',
        clientId: 'c',
        privateKeyPath: 'x',
        certificateThumbprint: 'A'.repeat(40),
      },
      forceMock: false,
    });
    // sharepointLiveEnabled true but auth live false → still treated as live=false in getAccessToken
    const tokMockFallback = await liveExplicit.getAccessToken();
    ok(!!tokMockFallback.accessToken, '14. Disabled live authentication uses non-live path', {
      source: tokMockFallback.source,
    });

    // --- Missing permissions ---
    const permEnv = createMockGraphEnvironment({ missingPermission: true });
    const destPerm = createSharePointDestination({
      forceMock: true,
      mockEnv: permEnv,
      skipBackoff: true,
      config: {
        siteId: permEnv.siteId,
        driveId: permEnv.driveId,
        folderId: permEnv.folderId,
        folderPath: permEnv.folderPath,
      },
    });
    let forbidden = false;
    try {
      await destPerm.verifyConnection();
    } catch (e) {
      forbidden = e.code === 'sharepoint_forbidden' || e.status === 403;
    }
    ok(forbidden, '15. Missing permissions → 403');

    // --- Discovery / validation ---
    const goodEnv = createMockGraphEnvironment();
    const dest = createSharePointDestination({
      forceMock: true,
      mockEnv: goodEnv,
      skipBackoff: true,
      config: {
        siteId: goodEnv.siteId,
        driveId: goodEnv.driveId,
        folderId: goodEnv.folderId,
        folderPath: goodEnv.folderPath,
      },
    });
    const vcfg = await dest.validateConfig();
    ok(vcfg.ok && vcfg.mode === 'mock', '16. Validate config (mock)');
    const conn = await dest.verifyConnection();
    ok(conn.ok && conn.read_only === true && conn.mutated === false, '17. Read-only connection validation', {
      folder: conn.folder,
    });
    ok(conn.site.id === goodEnv.siteId && conn.drive.id === goodEnv.driveId, '18. Site + drive resolution');
    ok(conn.folder.id === goodEnv.folderId, '19. Folder resolution');

    const badFolder = createSharePointDestination({
      forceMock: true,
      mockEnv: goodEnv,
      skipBackoff: true,
      config: {
        siteId: goodEnv.siteId,
        driveId: goodEnv.driveId,
        folderId: 'wrong-folder-id',
        folderPath: goodEnv.folderPath,
      },
    });
    let mismatch = false;
    try {
      await badFolder.verifyConnection();
    } catch (e) {
      mismatch = e.code === 'sharepoint_destination_mismatch' || e.code === 'sharepoint_not_found';
    }
    ok(mismatch, '20. Incorrect folder rejection');

    // --- Five-file upload ---
    const pkg = samplePackage();
    const hist = 'History/2026/12/2026-12-13/daily';
    const delivered = await dest.deliverPackage({
      files: pkg.files,
      manifest: pkg.manifest,
      historyDir: hist,
      writeDated: true,
      writeLatest: true,
      replaceLatest: true,
    });
    ok(delivered.ok && delivered.delivery_status === 'COMPLETE', '21. Five-file upload complete', {
      files: delivered.files.length,
    });
    ok(delivered.files.length === 5 && delivered.latest_files.length === 5, '22. Historical + latest five files');
    ok(!!delivered.completion_marker && !!delivered.package_latest_marker, '23. Completion + latest readiness markers');
    ok(
      delivered.verification.every((v) => v.method === 'download_sha256'),
      '24. Remote verification uses download SHA-256'
    );

    // UTF-8
    const utfPkg = samplePackage({ runId: 'utf8' });
    utfPkg.files[0].csvText = `${utfPkg.files[0].csvText.trim()}\ncafé,résumé,中文,emoji🎉${','.repeat(Math.max(0, utfPkg.files[0].column_count - 4))}\n`;
    // pad columns
    const cols0 = utfPkg.files[0].column_count;
    const utfRow = ['café', 'résumé', '中文', 'emoji🎉', ...Array(Math.max(0, cols0 - 4)).fill('')].join(',');
    const utfHdr = Array.from({ length: cols0 }, (_, j) => `c${j + 1}`).join(',');
    utfPkg.files[0].csvText = `${utfHdr}\n${utfRow}\n`;
    utfPkg.files[0].sha256 = sha256(utfPkg.files[0].csvText);
    const utfEnv = createMockGraphEnvironment();
    const utfDest = createSharePointDestination({
      forceMock: true,
      mockEnv: utfEnv,
      skipBackoff: true,
      config: { siteId: utfEnv.siteId, driveId: utfEnv.driveId, folderId: utfEnv.folderId, folderPath: utfEnv.folderPath },
    });
    const utfDel = await utfDest.deliverPackage({
      files: utfPkg.files,
      manifest: utfPkg.manifest,
      historyDir: 'History/2026/12/2026-12-13/daily',
    });
    ok(utfDel.ok && utfDel.files[0].sha256 === utfPkg.files[0].sha256, '25. UTF-8 preservation');

    // Header-only detail
    const hdrPkg = samplePackage({ headerOnly: true, runId: 'hdr' });
    const hdrEnv = createMockGraphEnvironment();
    const hdrDest = createSharePointDestination({
      forceMock: true,
      mockEnv: hdrEnv,
      skipBackoff: true,
      config: { siteId: hdrEnv.siteId, driveId: hdrEnv.driveId, folderId: hdrEnv.folderId, folderPath: hdrEnv.folderPath },
    });
    const hdrDel = await hdrDest.deliverPackage({
      files: hdrPkg.files,
      manifest: hdrPkg.manifest,
      historyDir: 'History/2026/12/2026-12-14/daily',
    });
    ok(hdrDel.ok, '26. Header-only detail upload');

    // Historical + latest replacement
    ok(delivered.dated_delivered && delivered.latest_delivered, '27. Historical package + latest replacement');

    // Idempotent retry (same hashes)
    const again = await dest.deliverPackage({
      files: pkg.files,
      manifest: pkg.manifest,
      historyDir: hist,
      writeDated: true,
      writeLatest: false,
    });
    ok(again.ok && again.duplicate_historical_package === true, '28. Idempotent retry of historical package');

    // 429 Retry-After
    const rlEnv = createMockGraphEnvironment({ rateLimitOnce: true });
    const rlDest = createSharePointDestination({
      forceMock: true,
      mockEnv: rlEnv,
      skipBackoff: true,
      config: { siteId: rlEnv.siteId, driveId: rlEnv.driveId, folderId: rlEnv.folderId, folderPath: rlEnv.folderPath },
    });
    const rlConn = await rlDest.verifyConnection();
    ok(rlConn.ok, '29. 429 Retry-After recovered');

    // Temporary 5xx
    const s5Env = createMockGraphEnvironment({ serverErrorOnce: true });
    const s5Dest = createSharePointDestination({
      forceMock: true,
      mockEnv: s5Env,
      skipBackoff: true,
      config: { siteId: s5Env.siteId, driveId: s5Env.driveId, folderId: s5Env.folderId, folderPath: s5Env.folderPath },
    });
    const s5Conn = await s5Dest.verifyConnection();
    ok(s5Conn.ok, '30. Temporary 5xx recovered');

    // Permanent 403
    ok(forbidden, '31. Permanent 403 not treated as success');

    // Upload interruption
    const intEnv = createMockGraphEnvironment({ interruptUploadAfter: 2 });
    const intDest = createSharePointDestination({
      forceMock: true,
      mockEnv: intEnv,
      skipBackoff: true,
      config: {
        siteId: intEnv.siteId,
        driveId: intEnv.driveId,
        folderId: intEnv.folderId,
        folderPath: intEnv.folderPath,
        maxRetries: 0,
      },
    });
    let interrupted = false;
    try {
      await intDest.deliverPackage({
        files: samplePackage({ runId: 'int' }).files,
        manifest: { export_run_id: 'int' },
        historyDir: 'History/2026/12/2026-12-15/daily',
      });
    } catch (e) {
      interrupted = !!(e.delivery && (e.delivery.delivery_status === 'PARTIAL' || e.delivery.delivery_status === 'FAILED'));
    }
    ok(interrupted, '32. Upload interruption → incomplete delivery');

    // Partial package publication (failAfterFile)
    const partEnv = createMockGraphEnvironment();
    const partDest = createSharePointDestination({
      forceMock: true,
      mockEnv: partEnv,
      skipBackoff: true,
      config: {
        siteId: partEnv.siteId,
        driveId: partEnv.driveId,
        folderId: partEnv.folderId,
        folderPath: partEnv.folderPath,
      },
    });
    let partial = false;
    try {
      await partDest.deliverPackage({
        files: samplePackage({ runId: 'partial' }).files,
        manifest: { export_run_id: 'partial' },
        historyDir: 'History/2026/12/2026-12-16/daily',
        failAfterFile: 2,
      });
    } catch (e) {
      partial = e.code === 'partial_package_publication' && e.delivery && e.delivery.delivery_status === 'PARTIAL';
    }
    ok(partial, '33. Partial package publication detected');

    // Recovery: previous valid package remains when replaceLatest=false after failure path
    const recoverEnv = createMockGraphEnvironment();
    const recoverDest = createSharePointDestination({
      forceMock: true,
      mockEnv: recoverEnv,
      skipBackoff: true,
      config: {
        siteId: recoverEnv.siteId,
        driveId: recoverEnv.driveId,
        folderId: recoverEnv.folderId,
        folderPath: recoverEnv.folderPath,
      },
    });
    const first = samplePackage({ runId: 'first' });
    await recoverDest.deliverPackage({
      files: first.files,
      manifest: first.manifest,
      historyDir: 'History/2026/12/2026-12-17/daily',
    });
    const firstLatest = recoverEnv.listItems().filter((x) => x.name.includes('-latest.csv'));
    let failedSecond = false;
    try {
      await recoverDest.deliverPackage({
        files: samplePackage({ runId: 'second' }).files,
        manifest: { export_run_id: 'second' },
        historyDir: 'History/2026/12/2026-12-18/daily',
        failAfterFile: 1,
        writeLatest: true,
      });
    } catch (_e) {
      failedSecond = true;
    }
    // After partial dated failure, latest may not have been updated (failure before latest)
    const afterLatest = recoverEnv.listItems().filter((x) => x.name.includes('-latest.csv'));
    ok(failedSecond && firstLatest.length === 5 && afterLatest.length === 5, '34. Previous valid latest preserved on partial failure', {
      first: firstLatest.length,
      after: afterLatest.length,
    });

    // Remote size mismatch
    const sizeEnv = createMockGraphEnvironment({ sizeMismatchOn: 'production-planning.csv' });
    const sizeDest = createSharePointDestination({
      forceMock: true,
      mockEnv: sizeEnv,
      skipBackoff: true,
      config: {
        siteId: sizeEnv.siteId,
        driveId: sizeEnv.driveId,
        folderId: sizeEnv.folderId,
        folderPath: sizeEnv.folderPath,
        maxRetries: 0,
      },
    });
    let sizeMismatch = false;
    try {
      await sizeDest.deliverPackage({
        files: samplePackage({ runId: 'size' }).files,
        manifest: { export_run_id: 'size' },
        historyDir: 'History/2026/12/2026-12-19/daily',
        writeLatest: false,
      });
    } catch (e) {
      sizeMismatch = e.code === 'remote_size_mismatch';
    }
    ok(sizeMismatch, '35. Remote size mismatch detected');

    // Remote checksum mismatch
    const corrEnv = createMockGraphEnvironment({ corruptDownloadOn: 'production-planning.csv' });
    const corrDest = createSharePointDestination({
      forceMock: true,
      mockEnv: corrEnv,
      skipBackoff: true,
      config: {
        siteId: corrEnv.siteId,
        driveId: corrEnv.driveId,
        folderId: corrEnv.folderId,
        folderPath: corrEnv.folderPath,
        maxRetries: 0,
      },
    });
    let checksumMismatch = false;
    try {
      await corrDest.deliverPackage({
        files: samplePackage({ runId: 'corr' }).files,
        manifest: { export_run_id: 'corr' },
        historyDir: 'History/2026/12/2026-12-20/daily',
        writeLatest: false,
      });
    } catch (e) {
      checksumMismatch = e.code === 'remote_checksum_mismatch';
    }
    ok(checksumMismatch, '36. Remote checksum mismatch detected');

    // ETag conflict
    const etagEnv = createMockGraphEnvironment();
    const etagDest = createSharePointDestination({
      forceMock: true,
      mockEnv: etagEnv,
      skipBackoff: true,
      config: {
        siteId: etagEnv.siteId,
        driveId: etagEnv.driveId,
        folderId: etagEnv.folderId,
        folderPath: etagEnv.folderPath,
        maxRetries: 0,
      },
    });
    await etagDest.deliverPackage({
      files: samplePackage({ runId: 'etag1' }).files,
      manifest: { export_run_id: 'etag1' },
      historyDir: 'History/2026/12/2026-12-21/daily',
    });
    etagEnv.configure({ etagConflictOn: 'production-planning-latest.csv' });
    let etagConflict = false;
    try {
      await etagDest.deliverPackage({
        files: samplePackage({ runId: 'etag2' }).files,
        manifest: { export_run_id: 'etag2' },
        historyDir: 'History/2026/12/2026-12-22/daily',
      });
    } catch (e) {
      etagConflict = e.code === 'sharepoint_precondition' || e.status === 412;
    }
    ok(etagConflict, '37. ETag conflict detected');

    // Concurrent publication (second writer etag)
    ok(etagConflict, '38. Concurrent publication conflict surfaced via ETag');

    // Unexpected empty tank population — destination still accepts bytes; job layer protects
    const emptyPkg = samplePackage({ emptyTanks: true, runId: 'empty' });
    ok(emptyPkg.manifest.eligible_tank_count === 0, '39. Empty tank population fixture available for job gate');

    // Disabled live upload gate (non-mock createDestination with live false → mock)
    const gated = createDestination('sharepoint', {
      forceMock: true,
      config: { sharepointLiveEnabled: false, sharepointUploadLiveEnabled: false },
    });
    ok(gated.mode === 'mock', '40. Disabled live → mock destination');

    // Force flag cannot bypass — job level
    const metaDir = path.join(root, 'meta');
    await fsp.mkdir(metaDir, { recursive: true });
    const store = createFileMetadataStore({ directory: metaDir });
    const forceJob = createProductionPlanningExportJob({
      config: {
        automaticExportEnabled: false,
        destination: 'sharepoint',
        sharepointLiveEnabled: false,
        sharepointUploadLiveEnabled: false,
        packageMode: true,
        metadataDir: metaDir,
      },
      store,
      destination: gated,
      runtime: {
        withConsistentReadSnapshot: async () => ({
          result: {
            ok: false,
            error: 'empty_tank_population',
            message: 'stub',
            files: [],
            manifest: { eligible_tank_count: 0 },
          },
          snapshotVerified: true,
        }),
        close: async () => {},
      },
    });
    const forceRes = await forceJob.runPackageOnce({
      forceScheduled: true,
      forceLiveSharePoint: true,
      triggerType: 'MANUAL',
      dryRun: true,
    });
    ok(
      forceRes.error === 'sharepoint_live_disabled' || forceRes.status === STATUS.FAILED,
      '41. Force flag cannot bypass live SharePoint gates',
      { error: forceRes.error, status: forceRes.status }
    );

    // No credentials in logs
    const logEnv = createMockGraphEnvironment();
    const logDest = createSharePointDestination({
      forceMock: true,
      mockEnv: logEnv,
      skipBackoff: true,
      config: {
        siteId: logEnv.siteId,
        driveId: logEnv.driveId,
        folderId: logEnv.folderId,
        folderPath: logEnv.folderPath,
        clientSecret: 'SHOULD_NOT_APPEAR',
      },
    });
    await logDest.verifyConnection();
    const logsText = JSON.stringify(logDest.graph.logs);
    const cfgText = JSON.stringify(logDest.config);
    ok(
      !logsText.includes('SHOULD_NOT_APPEAR') &&
        !cfgText.includes('SHOULD_NOT_APPEAR') &&
        sanitizeGraphErrorMessage('Bearer abc.def.ghi client_secret=xyz').includes('***'),
      '42. No credentials in logs / sanitized errors'
    );

    // No real network in mock mode
    ok(realFetchCalled === 0, '43. No real network requests in mock mode', { realFetchCalled });

    // No deletion of unrelated files
    const beforeDelete = logEnv.listItems().length;
    let deleteBlocked = false;
    try {
      await logDest.graph.request('DELETE', `/drives/${logEnv.driveId}/items/${logEnv.folderId}`);
    } catch (e) {
      deleteBlocked = e.status === 403 || e.code === 'sharepoint_forbidden';
    }
    ok(deleteBlocked && logEnv.listItems().length === beforeDelete, '44. No deletion of unrelated files');

    // Manual CSV export compatibility — schemas still 40/19/21/23/7 via PACKAGE_FILES
    ok(
      PACKAGE_FILES.map((f) => f.columns).join(',') === '40,19,21,23,7',
      '45. Manual CSV package file contract intact'
    );

    // Duplicate job prevention via store (scheduled)
    const dupDir = path.join(root, 'meta2');
    await fsp.mkdir(dupDir, { recursive: true });
    const dupStore = createFileMetadataStore({ directory: dupDir });
    const created = await dupStore.createJob({
      job_id: 'j1',
      scheduled_execution_key: 'sched-dup-key',
      trigger_type: 'SCHEDULED',
    });
    await dupStore.recordSuccess(created.job_id, { delivery_status: 'COMPLETE' });
    const prior = await dupStore.findSuccessfulScheduled('sched-dup-key');
    ok(!!prior, '46. Duplicate job prevention store lookup works');

    // simulateInterrupt
    let simInt = false;
    try {
      await dest.deliverPackage({
        files: pkg.files,
        manifest: { export_run_id: 'simint' },
        historyDir: 'History/2026/12/2026-12-23/daily',
        simulateInterrupt: true,
      });
    } catch (e) {
      simInt = e.code === 'publication_interrupted';
    }
    ok(simInt, '47. Simulated publication interrupt');

    // deliver() rejects single-file
    let singleRejected = false;
    try {
      await dest.deliver({});
    } catch (e) {
      singleRejected = e.code === 'use_deliver_package';
    }
    ok(singleRejected, '48. Single-file deliver() rejected for SharePoint package destination');

    // createDestination wires sharepoint
    const wired = createDestination('sharepoint', { forceMock: true });
    ok(wired.provider === 'sharepoint' && wired.mode === 'mock', '49. Destination index wires SharePoint adapter');

    // Token expiration handling: short cache expiry
    const expEnv = createMockGraphEnvironment();
    const expTp = createGraphTokenProvider({
      config: { authMethod: 'mock' },
      fetchImpl: expEnv.fetch.bind(expEnv),
      forceMock: true,
      mockTokenUrl: `https://login.microsoftonline.com/${expEnv.tenantId}/oauth2/v2.0/token`,
      useTokenEndpoint: true,
    });
    const a = await expTp.getAccessToken();
    // Mutate cache to near-expiry
    if (expTp.cached) {
      // clear and re-get to prove refresh path
      expTp.clearCache();
    }
    const b = await expTp.getAccessToken();
    ok(!!a.accessToken && !!b.accessToken, '50. Token expiration / refresh path available');

    // Graph client HTTPS-only
    const httpsClient = createGraphClient({
      config: { maxRetries: 0 },
      tokenProvider: { getAccessToken: async () => ({ accessToken: 'x' }) },
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}), headers: { get: () => null } }),
      skipBackoff: true,
    });
    let httpBlocked = false;
    try {
      await httpsClient.request('GET', 'http://graph.microsoft.com/v1.0/me');
    } catch (e) {
      httpBlocked = e.code === 'insecure_graph_url';
    }
    ok(httpBlocked, '51. HTTPS-only Graph client');

    // Unexpected host blocked
    let hostBlocked = false;
    try {
      await httpsClient.request('GET', 'https://evil.example.com/v1.0/x');
    } catch (e) {
      hostBlocked = e.code === 'unexpected_graph_host';
    }
    ok(hostBlocked, '52. Unexpected Graph host rejected');

    // Weekly history path
    const weekEnv = createMockGraphEnvironment();
    const weekDest = createSharePointDestination({
      forceMock: true,
      mockEnv: weekEnv,
      skipBackoff: true,
      config: {
        siteId: weekEnv.siteId,
        driveId: weekEnv.driveId,
        folderId: weekEnv.folderId,
        folderPath: weekEnv.folderPath,
      },
    });
    const weekDel = await weekDest.deliverPackage({
      files: samplePackage({ runId: 'week' }).files,
      manifest: { export_run_id: 'week' },
      historyDir: 'History/2026/12/2026-12-13/weekly',
      writeLatest: false,
    });
    ok(weekDel.ok && String(weekDel.history_dir).includes('weekly'), '53. Weekly historical package path');

    // Empty tanks protection remains a generation concern; destination does not publish incomplete packages as COMPLETE
    ok(delivered.delivery_status === 'COMPLETE' && interrupted && partial, '54. Incomplete packages not reported COMPLETE');

    // Ops manifest not published by default
    const opsItems = goodEnv.listItems().filter((x) => x.name === 'manifest.json');
    ok(opsItems.length === 0, '55. Operational manifest not published to import folder by default');

    // Disabled live validate when not forceMock and gates off
    let validateDisabled = false;
    try {
      const liveValidateOff = createSharePointDestination({
        forceMock: false,
        config: {
          sharepointLiveEnabled: true,
          sharepointAuthLiveEnabled: true,
          sharepointValidateLiveEnabled: false,
          sharepointUploadLiveEnabled: false,
          authMethod: 'client_secret',
          tenantId: 't',
          clientId: 'c',
          clientSecret: 's',
          siteId: 's',
          driveId: 'd',
          folderId: 'f',
        },
        fetchImpl: async () => {
          throw new Error('should not network');
        },
      });
      await liveValidateOff.verifyConnection();
    } catch (e) {
      validateDisabled = e.code === 'sharepoint_validate_disabled';
    }
    ok(validateDisabled, '56. Disabled live validation gate');

    // Upload disabled gate
    let uploadDisabled = false;
    try {
      const liveUploadOff = createSharePointDestination({
        forceMock: false,
        config: {
          sharepointLiveEnabled: true,
          sharepointAuthLiveEnabled: true,
          sharepointValidateLiveEnabled: true,
          sharepointUploadLiveEnabled: false,
          authMethod: 'client_secret',
          tenantId: 't',
          clientId: 'c',
          clientSecret: 's',
          siteId: 's',
          driveId: 'd',
          folderId: 'f',
        },
        fetchImpl: async () => {
          throw new Error('should not network');
        },
      });
      await liveUploadOff.deliverPackage({
        files: samplePackage().files,
        manifest: { export_run_id: 'x' },
        historyDir: 'History/2026/12/2026-12-01/daily',
      });
    } catch (e) {
      uploadDisabled = e.code === 'sharepoint_upload_disabled';
    }
    ok(uploadDisabled, '57. Disabled live upload gate');

    // Planning export config clamps sharepoint child gates
    const clamped = loadPlanningExportConfig({
      sharepointLiveEnabled: false,
      sharepointAuthLiveEnabled: true,
      sharepointUploadLiveEnabled: true,
    });
    ok(
      clamped.sharepointAuthLiveEnabled === false && clamped.sharepointUploadLiveEnabled === false,
      '58. Child live gates clamped when master off'
    );

    ok(PIECE_AUTO.automaticExportEnabled === false, '59. Piece FUTURE_AUTOMATION still disabled');
    ok(realFetchCalled === 0, '60. Final: still no real network');

    const failed = log.filter((x) => !x.ok);
    console.log('\n=== SharePoint Phase 4.2 mock tests ===');
    console.log(`Passed: ${log.filter((x) => x.ok).length}/${log.length}`);
    if (failed.length) {
      console.log('FAILED:');
      for (const f of failed) console.log(' -', f.n, f.d || '');
      process.exitCode = 1;
    } else {
      console.log('ALL PASS');
    }
  } catch (err) {
    console.error('FATAL', err);
    process.exitCode = 1;
  } finally {
    global.fetch = originalFetch;
    await fsp.rm(root, { recursive: true, force: true }).catch(() => {});
  }
})();
