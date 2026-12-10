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

  return {
    provider,
    validateConfig,
    verifyConnection,
    deliver,
  };
}

module.exports = {
  createLocalDestination,
};
