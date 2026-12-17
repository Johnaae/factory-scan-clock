'use strict';

const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const crypto = require('crypto');

/**
 * Local filesystem destination for Production Planning exports.
 * Writes outside public/; atomic replace where supported.
 *
 * Paths:
 *   history/production-planning-YYYY-MM-DD.csv
 *   production-planning-latest.csv
 */
function createLocalDestination(options = {}) {
  const provider = 'local';

  function resolveBaseDir(cfg) {
    const raw = String((cfg && cfg.directory) || options.directory || '').trim();
    if (!raw) {
      const err = new Error('Local destination directory is required.');
      err.code = 'invalid_destination';
      err.retryable = false;
      throw err;
    }
    const resolved = path.resolve(raw);
    const publicDir = path.resolve(process.cwd(), 'public');
    if (resolved === publicDir || resolved.startsWith(publicDir + path.sep)) {
      const err = new Error('Export destination must not be inside the public directory.');
      err.code = 'invalid_destination';
      err.retryable = false;
      throw err;
    }
    return resolved;
  }

  function assertSafeRelativePath(name) {
    const raw = String(name || '').replace(/\\/g, '/').trim();
    if (!raw || raw.includes('..') || path.isAbsolute(raw) || raw.startsWith('/')) {
      const err = new Error('Invalid export filename.');
      err.code = 'invalid_destination';
      err.retryable = false;
      throw err;
    }
    const parts = raw.split('/').filter(Boolean);
    if (!parts.length || parts.some((p) => p === '.' || p === '..' || /[<>:"|?*]/.test(p))) {
      const err = new Error('Invalid export filename.');
      err.code = 'invalid_destination';
      err.retryable = false;
      throw err;
    }
    const base = parts[parts.length - 1];
    if (!/\.csv$/i.test(base)) {
      const err = new Error('Export filename must end with .csv');
      err.code = 'invalid_destination';
      err.retryable = false;
      throw err;
    }
    return parts.join(path.sep);
  }

  async function fileSha256(filePath) {
    const buf = await fsp.readFile(filePath);
    return crypto.createHash('sha256').update(buf).digest('hex');
  }

  async function atomicWrite(finalPath, body) {
    await fsp.mkdir(path.dirname(finalPath), { recursive: true });
    const tmpPath = path.join(path.dirname(finalPath), `.${path.basename(finalPath)}.${process.pid}.${Date.now()}.tmp`);
    try {
      await fsp.writeFile(tmpPath, body, 'utf8');
      await fsp.rename(tmpPath, finalPath);
    } catch (err) {
      await fsp.unlink(tmpPath).catch(() => {});
      throw err;
    }
  }

  async function validateConfig(cfg = {}) {
    const baseDir = resolveBaseDir(cfg);
    await fsp.mkdir(baseDir, { recursive: true });
    const probe = path.join(baseDir, `.planning-export-write-probe-${process.pid}`);
    await fsp.writeFile(probe, 'ok', 'utf8');
    await fsp.unlink(probe).catch(() => {});
    return { ok: true, provider, directory: baseDir };
  }

  async function verifyConnection(cfg = {}) {
    return validateConfig(cfg);
  }

  async function deliver({
    csvText,
    filename,
    checksumSha256,
    cfg = {},
    writeDated = true,
    writeLatest = false,
    latestFilename = 'production-planning-latest.csv',
    failLatest = false,
  }) {
    const baseDir = resolveBaseDir(cfg);
    await fsp.mkdir(baseDir, { recursive: true });

    const body = String(csvText == null ? '' : csvText);
    const hash = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
    if (checksumSha256 && checksumSha256 !== hash) {
      const err = new Error('CSV checksum mismatch before local delivery.');
      err.code = 'checksum_mismatch';
      err.retryable = false;
      throw err;
    }

    const result = {
      ok: false,
      provider,
      path: null,
      latest_path: null,
      filename: null,
      latest_filename: null,
      bytes: Buffer.byteLength(body, 'utf8'),
      sha256: hash,
      latest_sha256: null,
      dated_delivered: false,
      latest_delivered: false,
      delivery_status: 'PENDING',
      retryable: false,
    };

    if (writeDated) {
      const rel = assertSafeRelativePath(filename);
      const finalPath = path.join(baseDir, rel);
      try {
        if (fs.existsSync(finalPath)) {
          const existingHash = await fileSha256(finalPath);
          if (existingHash === hash) {
            result.path = finalPath;
            result.filename = rel.replace(/\\/g, '/');
            result.dated_delivered = true;
          } else {
            await atomicWrite(finalPath, body);
            result.path = finalPath;
            result.filename = rel.replace(/\\/g, '/');
            result.dated_delivered = true;
          }
        } else {
          await atomicWrite(finalPath, body);
          result.path = finalPath;
          result.filename = rel.replace(/\\/g, '/');
          result.dated_delivered = true;
        }
        const datedHash = await fileSha256(finalPath);
        if (datedHash !== hash) {
          const err = new Error('Dated file checksum mismatch after write.');
          err.code = 'checksum_mismatch';
          err.retryable = true;
          throw err;
        }
      } catch (err) {
        err.retryable = err.retryable !== false;
        err.code = err.code || 'local_write_failed';
        err.delivery_status = 'FAILED';
        throw err;
      }
    }

    if (writeLatest) {
      const latestRel = assertSafeRelativePath(latestFilename);
      const latestPath = path.join(baseDir, latestRel);
      try {
        if (failLatest || options.failLatest) {
          const err = new Error('Simulated latest-file delivery failure.');
          err.code = 'latest_write_failed';
          err.retryable = true;
          throw err;
        }
        if (fs.existsSync(latestPath)) {
          const existingHash = await fileSha256(latestPath);
          if (existingHash !== hash) {
            await atomicWrite(latestPath, body);
          }
        } else {
          await atomicWrite(latestPath, body);
        }
        const latestHash = await fileSha256(latestPath);
        if (latestHash !== hash) {
          const err = new Error('Latest file checksum mismatch after write.');
          err.code = 'checksum_mismatch';
          err.retryable = true;
          throw err;
        }
        result.latest_path = latestPath;
        result.latest_filename = latestRel.replace(/\\/g, '/');
        result.latest_sha256 = latestHash;
        result.latest_delivered = true;
      } catch (err) {
        result.ok = false;
        result.delivery_status = result.dated_delivered ? 'PARTIAL' : 'FAILED';
        result.partial = true;
        result.error = err.message;
        const wrap = new Error(
          result.dated_delivered
            ? 'Dated file delivered but latest file failed.'
            : 'Latest file delivery failed.'
        );
        wrap.code = 'partial_delivery';
        wrap.retryable = true;
        wrap.delivery = result;
        throw wrap;
      }
    }

    const datedOk = !writeDated || result.dated_delivered;
    const latestOk = !writeLatest || result.latest_delivered;
    result.ok = datedOk && latestOk;
    result.delivery_status = result.ok ? 'COMPLETE' : 'PARTIAL';
    if (!result.ok) {
      const err = new Error('Export delivery incomplete.');
      err.code = 'partial_delivery';
      err.retryable = true;
      err.delivery = result;
      throw err;
    }
    return result;
  }

  /**
   * Phase 4.1 package delivery contract.
   * Per-file writes use atomic rename. Five independent renames are NOT one filesystem
   * transaction; package integrity is enforced with a completion marker and staging.
   */
  async function deliverPackage({
    files,
    manifest,
    historyDir,
    writeDated = true,
    writeLatest = true,
    replaceLatest = true,
    cfg = {},
    failAfterFile = null,
    failBeforeLatest = false,
    simulateInterrupt = false,
    expectedFileCount = null,
  }) {
    const baseDir = resolveBaseDir(cfg);
    await fsp.mkdir(baseDir, { recursive: true });

    const list = Array.isArray(files) ? files : [];
    const expectedCount =
      expectedFileCount != null
        ? Number(expectedFileCount)
        : list.length === 1
          ? 1
          : 5;
    if (![1, 5].includes(expectedCount) || list.length !== expectedCount) {
      const err = new Error(
        `Package must contain exactly ${expectedCount} customer-facing CSV file(s), got ${list.length}.`
      );
      err.code = 'package_file_count';
      err.retryable = false;
      throw err;
    }

    const runId = (manifest && manifest.export_run_id) || `pkg_${Date.now()}`;
    const stagingRoot = path.join(baseDir, '.staging', runId);
    await fsp.mkdir(stagingRoot, { recursive: true });

    const staged = [];
    try {
      for (const file of list) {
        const name = assertSafeRelativePath(file.filename);
        const body = String(file.csvText == null ? '' : file.csvText);
        const hash = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
        if (file.sha256 && file.sha256 !== hash) {
          const err = new Error(`Checksum mismatch staging ${file.filename}`);
          err.code = 'checksum_mismatch';
          err.retryable = false;
          throw err;
        }
        const stagedPath = path.join(stagingRoot, path.basename(name));
        await fsp.writeFile(stagedPath, body, 'utf8');
        const verify = await fileSha256(stagedPath);
        if (verify !== hash) {
          const err = new Error(`Staged checksum mismatch for ${file.filename}`);
          err.code = 'checksum_mismatch';
          err.retryable = true;
          throw err;
        }
        staged.push({
          ...file,
          filename: path.basename(name),
          latestFilename: file.latestFilename || file.latest_filename,
          stagedPath,
          sha256: hash,
          bytes: Buffer.byteLength(body, 'utf8'),
        });
      }

      const manifestBody = `${JSON.stringify(manifest || {}, null, 2)}\n`;
      const manifestPath = path.join(stagingRoot, 'manifest.json');
      await fsp.writeFile(manifestPath, manifestBody, 'utf8');

      if (simulateInterrupt) {
        const err = new Error('Simulated interrupt after staging, before publication.');
        err.code = 'publication_interrupted';
        err.retryable = true;
        throw err;
      }

      const result = {
        ok: false,
        provider,
        delivery_status: 'PENDING',
        history_dir: null,
        dated_delivered: false,
        latest_delivered: false,
        files: [],
        manifest_path: null,
        completion_marker: null,
        previous_latest_preserved: !replaceLatest,
      };

      if (writeDated) {
        const histRel = String(historyDir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        if (!histRel || histRel.includes('..')) {
          const err = new Error('Invalid package history directory.');
          err.code = 'invalid_destination';
          err.retryable = false;
          throw err;
        }
        const histAbs = path.join(baseDir, ...histRel.split('/'));
        await fsp.mkdir(histAbs, { recursive: true });

        // Idempotent: identical checksum package already complete → treat as success.
        const markerPath = path.join(histAbs, '.package-complete.json');
        if (fs.existsSync(markerPath)) {
          const prior = JSON.parse(await fsp.readFile(markerPath, 'utf8'));
          const priorFiles = (prior.files || []).map((f) => f.sha256).join(',');
          const nextFiles = staged.map((f) => f.sha256).join(',');
          if (priorFiles === nextFiles && prior.export_run_id) {
            result.ok = true;
            result.delivery_status = 'COMPLETE';
            result.dated_delivered = true;
            result.history_dir = histRel;
            result.completion_marker = markerPath;
            result.duplicate_historical_package = true;
            result.files = prior.files || [];
            result.latest_delivered = !replaceLatest;
            await fsp.rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
            return result;
          }
        }

        for (let i = 0; i < staged.length; i += 1) {
          const file = staged[i];
          if (failAfterFile != null && i >= Number(failAfterFile)) {
            const err = new Error(`Simulated publication failure after file index ${failAfterFile}.`);
            err.code = 'partial_package_publication';
            err.retryable = true;
            err.delivery = {
              ...result,
              delivery_status: 'PARTIAL',
              dated_delivered: i > 0,
              files: result.files.slice(),
            };
            throw err;
          }
          const finalPath = path.join(histAbs, file.filename);
          const body = await fsp.readFile(file.stagedPath, 'utf8');
          if (fs.existsSync(finalPath)) {
            const existing = await fileSha256(finalPath);
            if (existing !== file.sha256) {
              await atomicWrite(finalPath, body);
            }
          } else {
            await atomicWrite(finalPath, body);
          }
          const written = await fileSha256(finalPath);
          if (written !== file.sha256) {
            const err = new Error(`Historical checksum mismatch for ${file.filename}`);
            err.code = 'checksum_mismatch';
            err.retryable = true;
            throw err;
          }
          result.files.push({
            key: file.key,
            filename: file.filename,
            path: finalPath,
            sha256: file.sha256,
            bytes: file.bytes,
            row_count: file.row_count,
            column_count: file.column_count,
          });
        }

        const histManifest = path.join(histAbs, 'manifest.json');
        await atomicWrite(histManifest, manifestBody);
        result.manifest_path = histManifest;

        const marker = {
          export_run_id: runId,
          completed_at: new Date().toISOString(),
          history_dir: histRel,
          files: result.files.map((f) => ({
            key: f.key,
            filename: f.filename,
            sha256: f.sha256,
            bytes: f.bytes,
            row_count: f.row_count,
            column_count: f.column_count,
          })),
        };
        await atomicWrite(markerPath, `${JSON.stringify(marker, null, 2)}\n`);
        result.completion_marker = markerPath;
        result.history_dir = histRel;
        result.dated_delivered = true;
      }

      if (writeLatest && replaceLatest) {
        if (failBeforeLatest) {
          const err = new Error('Simulated publication failure after historical package, before latest replacement.');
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
        const latestFiles = [];
        for (const file of staged) {
          const latestName = assertSafeRelativePath(file.latestFilename || `${path.parse(file.filename).name}-latest.csv`);
          const latestPath = path.join(baseDir, latestName);
          const body = await fsp.readFile(file.stagedPath, 'utf8');
          await atomicWrite(latestPath, body);
          const latestHash = await fileSha256(latestPath);
          if (latestHash !== file.sha256) {
            const err = new Error(`Latest checksum mismatch for ${latestName}`);
            err.code = 'checksum_mismatch';
            err.retryable = true;
            throw err;
          }
          latestFiles.push({
            key: file.key,
            latest_filename: latestName.replace(/\\/g, '/'),
            latest_path: latestPath,
            sha256: latestHash,
          });
        }
        const packageLatestMarker = path.join(baseDir, 'production-planning-package-latest.marker.json');
        await atomicWrite(
          packageLatestMarker,
          `${JSON.stringify(
            {
              export_run_id: runId,
              updated_at: new Date().toISOString(),
              files: latestFiles,
              history_dir: result.history_dir,
            },
            null,
            2
          )}\n`
        );
        result.latest_delivered = true;
        result.latest_files = latestFiles;
        result.package_latest_marker = packageLatestMarker;
      } else if (writeLatest && !replaceLatest) {
        result.latest_delivered = false;
        result.previous_latest_preserved = true;
      }

      const datedOk = !writeDated || result.dated_delivered;
      const latestOk = !writeLatest || result.latest_delivered || !replaceLatest;
      result.ok = datedOk && latestOk;
      result.delivery_status = result.ok ? 'COMPLETE' : 'PARTIAL';
      if (!result.ok) {
        const err = new Error('Package delivery incomplete.');
        err.code = 'partial_delivery';
        err.retryable = true;
        err.delivery = result;
        throw err;
      }

      await fsp.rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
      return result;
    } catch (err) {
      // Leave staging for recovery inspection; do not claim complete.
      if (!err.delivery) {
        err.delivery = {
          ok: false,
          provider,
          delivery_status: 'FAILED',
          staging_dir: stagingRoot,
          dated_delivered: false,
          latest_delivered: false,
        };
      } else {
        err.delivery.staging_dir = stagingRoot;
      }
      throw err;
    }
  }

  return {
    provider,
    validateConfig,
    verifyConnection,
    deliver,
    deliverPackage,
  };
}

module.exports = {
  createLocalDestination,
};
