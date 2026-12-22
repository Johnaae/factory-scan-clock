'use strict';

require('./scripts/load-env');

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const pg = require('pg');
const PgSession = require('connect-pg-simple')(session);
const PDFDocument = require('pdfkit');
const {
  buildTankDailySummaryPdfBuffer,
  buildTankReportPdfBuffer,
  buildTankLaborRangePdfBuffer,
} = require('./scripts/production-report-pdf');
const { createTankLaborRangeReport } = require('./scripts/tank-labor-range-report');
const { createProductionPlanningExport } = require('./scripts/production-planning-export');
const { createProductionPlanningPieceExport } = require('./scripts/production-planning-piece-export');
const { createProductionPlanningPauseExport } = require('./scripts/production-planning-pause-export');
const { createProductionPlanningReworkExport } = require('./scripts/production-planning-rework-export');
const { createProductionPlanningCombinedExport } = require('./scripts/production-planning-combined-export');
const {
  registerProductionPlanningExportSettingsRoutes,
} = require('./scripts/production-planning-export-http');
const canonFabLabor = require('./scripts/canonical-fab-labor');
const {
  tankReportBaseName,
  buildTankReportCsv,
  buildTankReportXlsxBuffer,
} = require('./scripts/tank-report-exports');
const { buildTankOverviewProductionTotals } = require('./scripts/tank-overview-totals');
const {
  createPoolOptions,
  logDatabaseBootInfo,
  withDbRetry,
  formatDbError,
} = require('./scripts/db-config');
const { buildEmployeeBadgesPdfBuffer } = require('./scripts/employee-badge-pdf');
const {
  getBackupStatus,
  createPgBackup,
  getLatestBackup,
  resolveBackupDownload,
} = require('./scripts/pg-backup');
const { readAppVersion } = require('./scripts/app-version');
const { createAlertEmailService } = require('./scripts/alert-email');
const {
  runSchemaMigrationWithPool,
  ensureTankTrashSchema,
  ensureMachineSessionPausesReady,
} = require('./scripts/schema-migrate');
const { getSystemHealthSummary, getServerStatus, checkDatabase, checkPm2Status, getDatabaseSize, toIsoTime } = require('./scripts/system-health');
const {
  createPhase1ProductionLogic,
  WINDING_PHASES,
  ALERT_TYPES,
  PAUSE_REASONS,
  DOWNTIME_REASON_OPTIONS,
  RESUME_BARCODES,
  WINDING_MACHINES,
  WINDING_MACHINE_AREA_NAMES,
  WINDING_MACHINE_LEGACY_AREA_ALIASES,
  normalizeWindingMachineAreaName,
  isWindingMachineAreaName,
  CANONICAL_WINDING_MACHINE_CODES,
  isCanonicalWindingMachineCode,
  displayMachineName,
  slugFromMachineName,
  kioskUrlForSlug,
  mapMachineForClient,
  normalizeMachineWorkflow,
  parseMachineWorkflow,
  machineWorkflowLabel,
  MACHINE_WORKFLOWS,
} = require('./scripts/phase1-production-logic');

const PUBLIC_DIR = path.join(__dirname, 'public');
const app = express();

app.set('trust proxy', 1);

logDatabaseBootInfo();
console.log('App version:', readAppVersion());

if (!process.env.SESSION_SECRET) {
  console.error('❌ SESSION_SECRET missing');
  process.exit(1);
}

const pool = new pg.Pool(createPoolOptions());
pool.on('error', (err) => {
  console.error('[db] pool error:', formatDbError(err));
});

const pgSessionStore = new PgSession({
  pool,
  tableName: 'session',
  createTableIfMissing: true,
});

console.log('Session store: Postgres');
console.log('[boot] session-store:', pgSessionStore && pgSessionStore.constructor ? pgSessionStore.constructor.name : 'missing');
console.log('NODE_ENV:', process.env.NODE_ENV || 'development');

app.use(express.json({ limit: '32kb' }));
app.use(
  session({
    name: 'factory_scan_sid',
    store: pgSessionStore,
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL),
      sameSite: 'lax',
      maxAge: 1000 * 60 * 60 * 24 * 30,
    },
  })
);

/** Full schema (teams/machines/alerts/sessions/…) — see scripts/schema-migrate.js */
async function runPostgresSchema() {
  await withDbRetry(
    async () => {
      await runSchemaMigrationWithPool(pool);
      const client = await pool.connect();
      try {
        await ensureTankTrashSchema(client);
        await ensureMachineSessionPausesReady(client);
      } finally {
        client.release();
      }
    },
    { label: 'schema', maxAttempts: 3, delayMs: 1000 }
  );
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const ROLE = {
  MANAGER: 'MANAGER',
  KIOSK: 'KIOSK',
  QA_QC: 'QA_QC',
};

const DEFAULT_USER_PASSWORDS = {
  manager: process.env.DEFAULT_MANAGER_PASSWORD || 'manager123',
  owner: process.env.OWNER_PASSWORD || 'owner123',
  qa_qc: process.env.DEFAULT_QA_QC_PASSWORD || 'qaqc123',
  kiosk_area_a: process.env.DEFAULT_KIOSK_PASSWORD_A || 'kioskA123',
  kiosk_area_b: process.env.DEFAULT_KIOSK_PASSWORD_B || 'kioskB123',
  kiosk_area_c: process.env.DEFAULT_KIOSK_PASSWORD_C || 'kioskC123',
  kiosk_area_d: process.env.DEFAULT_KIOSK_PASSWORD_D || 'kioskD123',
};

/** Default kiosk PINs (hashed in DB). */
const DEFAULT_KIOSK_PINS = {
  kiosk_area_a: '1111',
  kiosk_area_b: '2222',
  kiosk_area_c: '3333',
  kiosk_area_d: '4444',
};

/** Phase 1 kiosk login areas — one physical kiosk per winding machine. */
const PHASE1_KIOSK_LOGIN_AREAS = [...WINDING_MACHINE_AREA_NAMES];

/** Production kiosk areas (includes legacy areas for logs / print). */
const KIOSK_PRODUCTION_AREAS = [
  ...WINDING_MACHINE_AREA_NAMES,
  'Assembly',
  'QA/QC',
  'Shipping & Handling',
];

/** Legacy area labels → current production area (logs / filters). */
const LEGACY_KIOSK_AREA_NAMES = {
  'Area A': 'Winding Machine 01',
  Fabrication: 'Winding Machine 01',
  'Winding Machine 1': 'Winding Machine 01',
  'Winding Machine 2': 'Winding Machine 02',
  'Winding Machine 3': 'Winding Machine 03',
  'Winding Station 1': 'Winding Machine 01',
  'Winding Station 2': 'Winding Machine 02',
  'Winding Station 3': 'Winding Machine 03',
  'Winding Station 01': 'Winding Machine 01',
  'Winding Station 02': 'Winding Machine 02',
  'Winding Station 03': 'Winding Machine 03',
  'WS-01': 'Winding Machine 01',
  'WS-02': 'Winding Machine 02',
  'WS-03': 'Winding Machine 03',
  'Area B': 'Assembly',
  'Area C': 'QA/QC',
};

/** Kiosk user profiles (username stable for existing DBs; area_name is display label). */
const KIOSK_AREA_PROFILES = [
  {
    username: 'kiosk_wm_1',
    passwordKey: 'kiosk_area_a',
    pinKey: 'kiosk_area_a',
    area_name: 'Winding Machine 01',
    station_name: 'Winding Machine 01 Kiosk',
    pinField: 'wm_1_pin',
  },
  {
    username: 'kiosk_wm_2',
    passwordKey: 'kiosk_area_b',
    pinKey: 'kiosk_wm_2',
    area_name: 'Winding Machine 02',
    station_name: 'Winding Machine 02 Kiosk',
    pinField: 'wm_2_pin',
  },
  {
    username: 'kiosk_wm_3',
    passwordKey: 'kiosk_area_c',
    pinKey: 'kiosk_wm_3',
    area_name: 'Winding Machine 03',
    station_name: 'Winding Machine 03 Kiosk',
    pinField: 'wm_3_pin',
  },
  {
    username: 'kiosk_area_b',
    passwordKey: 'kiosk_area_b',
    pinKey: 'kiosk_area_b',
    area_name: 'Assembly',
    station_name: 'Assembly Kiosk',
    pinField: 'area_b_pin',
  },
  {
    username: 'kiosk_area_c',
    passwordKey: 'kiosk_area_c',
    pinKey: 'kiosk_area_c',
    area_name: 'QA/QC',
    station_name: 'QA/QC Kiosk',
    pinField: 'area_c_pin',
  },
  {
    username: 'kiosk_area_d',
    passwordKey: 'kiosk_area_d',
    pinKey: 'kiosk_area_d',
    area_name: 'Shipping & Handling',
    station_name: 'Shipping & Handling Kiosk',
    pinField: 'area_d_pin',
  },
];

/** Maps UI area label → users.username for KIOSK PIN login. */
const KIOSK_AREA_TO_USERNAME = Object.fromEntries(
  KIOSK_AREA_PROFILES.map((p) => [p.area_name, p.username])
);
for (const [legacy, current] of Object.entries(LEGACY_KIOSK_AREA_NAMES)) {
  const username = KIOSK_AREA_TO_USERNAME[current];
  if (username) KIOSK_AREA_TO_USERNAME[legacy] = username;
}
for (const [legacy, current] of Object.entries(WINDING_MACHINE_LEGACY_AREA_ALIASES)) {
  const username = KIOSK_AREA_TO_USERNAME[current];
  if (username) KIOSK_AREA_TO_USERNAME[legacy] = username;
}
KIOSK_AREA_TO_USERNAME.Fabrication = KIOSK_AREA_TO_USERNAME['Winding Machine 01'] || 'kiosk_wm_1';

function normalizeKioskAreaName(area) {
  const s = String(area || '').trim();
  return LEGACY_KIOSK_AREA_NAMES[s] || s;
}

function displayKioskAreaName(area) {
  const normalized = normalizeKioskAreaName(area);
  if (isWindingMachineAreaName(normalized) || isWindingMachineAreaName(area)) {
    return displayMachineName(normalized || area);
  }
  return normalized || area || '-';
}

function isQaQcKioskArea(area) {
  return normalizeKioskAreaName(area) === 'QA/QC';
}

function isWindingMachineKioskArea(area) {
  return isWindingMachineAreaName(area);
}

function windingMachineSlugForArea(areaName) {
  const canonical = normalizeWindingMachineAreaName(String(areaName || '').trim()) || String(areaName || '').trim();
  const spec = WINDING_MACHINES.find((m) => m.areaName === canonical);
  if (spec && spec.kioskSlug) return spec.kioskSlug;
  return slugFromMachineName(canonical);
}

const WINDING_KIOSK_USERNAMES = KIOSK_AREA_PROFILES.filter((p) =>
  isWindingMachineAreaName(p.area_name)
).map((p) => p.username);

async function lookupActiveManagedMachine(opts = {}) {
  const machineId = opts.machine_id != null ? Number(opts.machine_id) : null;
  const slug = opts.slug ? String(opts.slug).trim().toLowerCase() : '';
  const area = opts.area ? String(opts.area).trim() : '';
  const selectCols = `id, name, code, barcode, kiosk_slug, sort_order, active, pin_hash`;
  if (Number.isInteger(machineId) && machineId > 0) {
    const { rows } = await pool.query(
      `SELECT ${selectCols}
       FROM machines
       WHERE id = $1 AND active = 1
         AND NOT (
           UPPER(TRIM(COALESCE(code, ''))) LIKE 'WS-%'
           OR name ILIKE 'Winding Station%'
         )
       LIMIT 1`,
      [machineId]
    );
    return rows[0] || null;
  }
  if (slug) {
    const { rows } = await pool.query(
      `SELECT ${selectCols}
       FROM machines
       WHERE LOWER(TRIM(kiosk_slug)) = $1 AND active = 1
         AND NOT (
           UPPER(TRIM(COALESCE(code, ''))) LIKE 'WS-%'
           OR name ILIKE 'Winding Station%'
         )
       LIMIT 1`,
      [slug]
    );
    return rows[0] || null;
  }
  if (area && isWindingMachineAreaName(area)) {
    const canonical = normalizeWindingMachineAreaName(area) || area;
    const areaSlug = slugFromMachineName(canonical);
    const { rows } = await pool.query(
      `SELECT ${selectCols}
       FROM machines
       WHERE active = 1
         AND (
           name = $1 OR LOWER(TRIM(name)) = LOWER($1) OR LOWER(TRIM(kiosk_slug)) = $2
         )
         AND NOT (
           UPPER(TRIM(COALESCE(code, ''))) LIKE 'WS-%'
           OR name ILIKE 'Winding Station%'
         )
       ORDER BY sort_order ASC, id ASC
       LIMIT 1`,
      [canonical, areaSlug]
    );
    return rows[0] || null;
  }
  return null;
}

function machineHasPinConfigured(machine) {
  return !!(machine && machine.pin_hash && String(machine.pin_hash).trim());
}

function verifyMachineKioskPin(machine, pinRaw) {
  if (!machineHasPinConfigured(machine)) {
    return { ok: false, error: 'pin_not_configured', message: 'PIN not configured for this machine. Ask a manager to set a PIN in Kiosk PIN Codes.' };
  }
  if (!verifyPassword(String(pinRaw || ''), machine.pin_hash)) {
    return { ok: false, error: 'invalid_credentials', message: 'Incorrect PIN.' };
  }
  return { ok: true };
}

async function getSharedWindingKioskUser() {
  for (const uname of WINDING_KIOSK_USERNAMES) {
    const user = await getUserByUsername(uname);
    if (user && user.is_active && String(user.role).toUpperCase() === ROLE.KIOSK) return user;
  }
  return null;
}

/** Ensure machines.pin_hash exists and copy legacy user PINs onto matching machines once. */
async function ensureMachineKioskPins() {
  await pool.query(`ALTER TABLE machines ADD COLUMN IF NOT EXISTS pin_hash TEXT`);
  const ts = nowIso();
  for (const profile of KIOSK_AREA_PROFILES) {
    if (!isWindingMachineAreaName(profile.area_name)) continue;
    const user = await getUserByUsername(profile.username);
    if (!user || !user.pin_hash || !String(user.pin_hash).trim()) continue;
    await pool.query(
      `UPDATE machines
       SET pin_hash = $1, updated_at = $2::timestamptz
       WHERE name = $3
         AND (pin_hash IS NULL OR TRIM(COALESCE(pin_hash, '')) = '')`,
      [user.pin_hash, ts, profile.area_name]
    );
  }
}

function kioskMachinePathForArea(areaName) {
  const slug = windingMachineSlugForArea(areaName);
  return `/kiosk/machine/${encodeURIComponent(slug)}`;
}

function kioskLandingPathForUser(kioskUser) {
  if (kioskUser && isQaQcKioskArea(kioskUser.area_name)) return '/qa-qc';
  if (kioskUser && isWindingMachineKioskArea(kioskUser.area_name)) {
    return kioskMachinePathForArea(kioskUser.area_name);
  }
  return '/kiosk';
}

function areaMatchesFilter(rowArea, filter) {
  if (!filter || filter === 'ALL') return true;
  const normalized = normalizeKioskAreaName(rowArea);
  return normalized === filter || String(rowArea || '').trim() === filter;
}

const PIN_FAIL_WINDOW_MS = 60 * 1000;
const PIN_FAIL_MAX = 5;
/** @type {Map<string, number[]>} */
const pinFailTimestampsByIp = new Map();

function clientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  if (xf) return String(xf).split(',')[0].trim() || 'unknown';
  return req.socket && req.socket.remoteAddress ? String(req.socket.remoteAddress) : 'unknown';
}

function pinRateLimitAllow(ip) {
  const now = Date.now();
  const arr = pinFailTimestampsByIp.get(ip) || [];
  const recent = arr.filter((t) => now - t < PIN_FAIL_WINDOW_MS);
  pinFailTimestampsByIp.set(ip, recent);
  return recent.length < PIN_FAIL_MAX;
}

function recordPinFailure(ip) {
  const now = Date.now();
  const arr = pinFailTimestampsByIp.get(ip) || [];
  arr.push(now);
  pinFailTimestampsByIp.set(ip, arr.filter((t) => now - t < PIN_FAIL_WINDOW_MS));
}

function pinRateLimitReset(ip) {
  pinFailTimestampsByIp.delete(ip);
}

function nowIso() {
  return new Date().toISOString();
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(String(password), salt, 120000, 64, 'sha512').toString('hex');
  return `pbkdf2_sha512$120000$${salt}$${hash}`;
}

function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha512') return false;
  const iterations = Number(parts[1]);
  const salt = parts[2];
  const expectedHex = parts[3];
  if (!Number.isFinite(iterations) || !salt || !expectedHex) return false;
  const actualHex = crypto.pbkdf2Sync(String(password), salt, iterations, 64, 'sha512').toString('hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = Buffer.from(actualHex, 'hex');
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function localDateString(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseLocalDate(yyyyMmDd) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(yyyyMmDd)) return null;
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return dt;
}

function startEndOfLocalDay(yyyyMmDd) {
  const day = parseLocalDate(yyyyMmDd);
  if (!day) return null;
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, 0, 0, 0);
  const end = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 23, 59, 59, 999);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

function normalizeCode(raw) {
  if (raw === undefined || raw === null) return '';
  return String(raw).trim().replace(/\s+/g, '').toUpperCase();
}

/** Custom note text (quick pick or Other). Max 20 characters. */
function normalizeNoteValue(raw) {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  return s.slice(0, 20);
}

/** WORK (production), REASON (clock-out), STOP (downtime), SWITCH (segment change), AVAILABLE (clocked in, no job). */
function normalizeNoteCategory(raw) {
  if (raw === undefined || raw === null) return null;
  const u = String(raw).trim().toUpperCase();
  if (u === 'WORK' || u === 'REASON' || u === 'SWITCH' || u === 'STOP' || u === 'AVAILABLE') return u;
  return null;
}

const KIOSK_ACTIVITIES_BY_AREA = {
  Fabrication: [
    { code: 'WINDING', label: 'Winding', barcode: 'ACTIVITY:WINDING' },
    { code: 'SHELL_CREATION', label: 'Shell Creation', barcode: 'ACTIVITY:SHELL_CREATION' },
  ],
  Assembly: [
    { code: 'INSTALLING_FITTINGS', label: 'Installing Fittings', barcode: 'ACTIVITY:INSTALLING_FITTINGS' },
    { code: 'BAFFLES', label: 'Baffles', barcode: 'ACTIVITY:BAFFLES' },
    { code: 'BOTTOMS', label: 'Bottoms', barcode: 'ACTIVITY:BOTTOMS' },
    { code: 'ATTACHING_SHELL_SECTION', label: 'Attaching Shell Section', barcode: 'ACTIVITY:ATTACHING_SHELL_SECTION' },
    { code: 'SECONDARY_COMPONENTS', label: 'Secondary Components', barcode: 'ACTIVITY:SECONDARY_COMPONENTS' },
  ],
  'QA/QC': [{ code: 'QAQC', label: 'QA/QC', barcode: 'ACTIVITY:QAQC' }],
  'Shipping & Handling': [
    { code: 'SHIPPING', label: 'Shipping', barcode: 'ACTIVITY:SHIPPING' },
    { code: 'HANDLING', label: 'Handling', barcode: 'ACTIVITY:HANDLING' },
  ],
};

const KIOSK_ACTIVITY_LABELS = {
  WINDING: 'Winding',
  SHELL_CREATION: 'Shell Creation',
  INSTALLING_FITTINGS: 'Installing Fittings',
  BAFFLES: 'Baffles',
  BOTTOMS: 'Bottoms',
  ATTACHING_SHELL_SECTION: 'Attaching Shell Section',
  SECONDARY_COMPONENTS: 'Secondary Components',
  QAQC: 'QA/QC',
  SHIPPING: 'Shipping',
  HANDLING: 'Handling',
  /** Legacy activity codes (old scan logs). */
  FABRICATING: 'Fabrication',
  ASSEMBLY: 'Assembly',
  ASSEMBLE: 'Assembly',
  QA_QC: 'QA/QC',
  QUALITY: 'QA/QC',
  QUALITY_CHECK: 'QA/QC',
  SHIPPING_HANDLING: 'Shipping & Handling',
  KIT_UP: 'Kit Up',
  /** Legacy activity code (now a STOP reason). */
  CLEAN_UP: 'Clean Up',
};

const KIOSK_ACTIVITY_CODE_ALIASES = {
  QA_QC: 'QAQC',
  QUALITY: 'QAQC',
  QUALITY_CHECK: 'QAQC',
};

/** Build label → code map from area activity definitions (single source of truth). */
const KIOSK_ACTIVITY_LABEL_TO_CODE = Object.create(null);
for (const areaActs of Object.values(KIOSK_ACTIVITIES_BY_AREA)) {
  for (const a of areaActs) {
    KIOSK_ACTIVITY_LABEL_TO_CODE[a.code] = a.code;
    KIOSK_ACTIVITY_LABEL_TO_CODE[a.label.toUpperCase()] = a.code;
    KIOSK_ACTIVITY_LABEL_TO_CODE[a.label.toUpperCase().replace(/\//g, '')] = a.code;
  }
}

function normalizeActivityCode(raw) {
  const code = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/^ACTIVITY[:_]/, '')
    .replace(/\//g, '')
    .replace(/\s+/g, '_');
  if (!code) return '';
  return KIOSK_ACTIVITY_CODE_ALIASES[code] || code;
}

/** Resolve scanned value (code, label, or barcode payload) to canonical activity code for an area. */
function resolveActivityCodeForArea(areaName, activityRaw) {
  const area = normalizeKioskAreaName(areaName);
  const allowed = getKioskActivitiesForArea(area);
  if (!allowed.length) return normalizeActivityCode(activityRaw);

  const fromCode = normalizeActivityCode(activityRaw);
  if (allowed.some((a) => a.code === fromCode)) return fromCode;

  const labelKey = String(activityRaw || '')
    .trim()
    .toUpperCase();
  const fromLabel = KIOSK_ACTIVITY_LABEL_TO_CODE[labelKey];
  if (fromLabel && allowed.some((a) => a.code === fromLabel)) return fromLabel;

  const labelNoSlash = labelKey.replace(/\//g, '');
  const fromLabelNoSlash = KIOSK_ACTIVITY_LABEL_TO_CODE[labelNoSlash];
  if (fromLabelNoSlash && allowed.some((a) => a.code === fromLabelNoSlash)) return fromLabelNoSlash;

  return fromCode;
}

function getKioskActivitiesForArea(areaName) {
  const area = normalizeKioskAreaName(areaName);
  if (!area || area === 'Office') {
    return KIOSK_PRODUCTION_AREAS.flatMap((a) => KIOSK_ACTIVITIES_BY_AREA[a] || []);
  }
  return KIOSK_ACTIVITIES_BY_AREA[area] ? [...KIOSK_ACTIVITIES_BY_AREA[area]] : [];
}

function activityAllowedInArea(areaName, activityRaw) {
  const area = normalizeKioskAreaName(areaName);
  if (!area || area === 'Office') return true;
  const allowed = KIOSK_ACTIVITIES_BY_AREA[area];
  if (!allowed) return true;
  const code = resolveActivityCodeForArea(area, activityRaw);
  return allowed.some((a) => a.code === code);
}

function validateKioskActivityForAuth(auth, activityRaw) {
  if (!auth || String(auth.role || '').toUpperCase() !== ROLE.KIOSK) return { ok: true };
  const area = auth.area_name;
  const allowedCodes = getKioskActivitiesForArea(area).map((a) => a.code);
  const resolvedCode = resolveActivityCodeForArea(area, activityRaw);
  if (!activityRaw) {
    console.log('[kiosk-activity] Area:', displayKioskAreaName(area));
    console.log('[kiosk-activity] Scanned activity:', activityRaw);
    console.log('[kiosk-activity] Allowed activities:', allowedCodes.join(', '));
    console.log('[kiosk-activity] Validation result: FAIL (missing activity)');
    return { ok: false, message: 'Activity is required.' };
  }
  const ok = activityAllowedInArea(area, activityRaw);
  console.log('[kiosk-activity] Area:', displayKioskAreaName(area));
  console.log('[kiosk-activity] Scanned activity:', activityRaw);
  console.log('[kiosk-activity] Allowed activities:', allowedCodes.join(', '));
  console.log(
    '[kiosk-activity] Validation result:',
    ok ? 'PASS' : 'FAIL',
    `(resolved: ${resolvedCode || 'none'})`
  );
  if (!ok) {
    return {
      ok: false,
      message: `Activity not allowed at ${displayKioskAreaName(area)} kiosk.`,
    };
  }
  return { ok: true };
}

const KIOSK_STOP_LABELS = {
  CLEAN_UP: 'Clean Up',
  LUNCH: 'Lunch',
  BREAK: 'Break',
  MAINTENANCE_DOWNTIME: 'Maintenance/Downtime',
  MAINTENANCE: 'Maintenance/Downtime',
  MATERIAL: 'Material',
};

const KIOSK_STOP_CODE_ALIASES = {
  CLEANUP: 'CLEAN_UP',
};

/** UI / PDF colors: IN green, OUT gray, STOP orange, ERROR red. */
const SCAN_STATUS_COLORS = {
  IN: '#15803d',
  OUT: '#64748b',
  STOP: '#d97706',
  ERROR: '#b91c1c',
};

function pdfStatusColor(status) {
  const s = String(status || '').toUpperCase();
  return SCAN_STATUS_COLORS[s] || SCAN_STATUS_COLORS.OUT;
}

/**
 * Production IN start time for the session ending at `stopRow` (exclusive of STOP duration).
 * @param {Array<{status:string, scanned_at:string, id?: number}>} logsAsc
 * @param {{ status: string, scanned_at: string, id?: number }} stopRow
 * @returns {number | null}
 */
function activeSessionStartMsBeforeStop(logsAsc, stopRow) {
  const stopMs = new Date(stopRow.scanned_at).getTime();
  if (Number.isNaN(stopMs)) return null;
  const stopId = stopRow.id != null ? Number(stopRow.id) : null;
  let sessionStart = null;
  for (const row of logsAsc) {
    const t = new Date(row.scanned_at).getTime();
    if (Number.isNaN(t)) continue;
    const sameStop =
      t === stopMs &&
      (stopId == null || row.id == null || Number(row.id) === stopId || row === stopRow);
    if (sameStop) return sessionStart;
    const st = String(row.status || '').toUpperCase();
    if (st === 'IN' && isProductionInRow(row)) sessionStart = t;
    else if (st === 'OUT' || st === 'STOP') sessionStart = null;
  }
  return sessionStart;
}

const KIOSK_REASON_LABELS = {
  END_SHIFT: 'End Shift',
};

/** Lunch/Break/Clean Up legacy REASON barcodes → STOP when on an active job. */
const KIOSK_LEGACY_PAUSE_REASON_CODES = new Set(['LUNCH', 'BREAK', 'CLEAN_UP']);

function kioskActivityLabel(raw) {
  const code = normalizeActivityCode(raw);
  if (!code) {
    const labelKey = String(raw || '')
      .trim()
      .toUpperCase();
    const mapped = KIOSK_ACTIVITY_LABEL_TO_CODE[labelKey] || KIOSK_ACTIVITY_LABEL_TO_CODE[labelKey.replace(/\//g, '')];
    if (mapped) return KIOSK_ACTIVITY_LABELS[mapped] || mapped.replace(/_/g, ' ').slice(0, 20);
    return null;
  }
  return KIOSK_ACTIVITY_LABELS[code] || code.replace(/_/g, ' ').slice(0, 20);
}

function kioskReasonLabel(raw) {
  const code = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/^REASON[:_]/, '');
  if (!code) return null;
  return KIOSK_REASON_LABELS[code] || code.replace(/_/g, ' ').slice(0, 20);
}

function normalizeStopReasonCode(raw) {
  const code = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/^STOP[:_]/, '')
    .replace(/^REASON[:_]/, '')
    .replace(/^ACTIVITY[:_]/, '')
    .replace(/\s+/g, '_');
  return KIOSK_STOP_CODE_ALIASES[code] || code;
}

function kioskStopLabel(raw) {
  const code = normalizeStopReasonCode(raw);
  if (!code) return null;
  return KIOSK_STOP_LABELS[code] || code.replace(/_/g, ' ').slice(0, 20);
}

function isLegacyPauseReasonCode(raw) {
  const code = normalizeStopReasonCode(raw);
  return KIOSK_LEGACY_PAUSE_REASON_CODES.has(code);
}

function isProductionInRow(row) {
  if (!row || String(row.status || '').toUpperCase() !== 'IN') return false;
  const cat = String(row.note_category || '').toUpperCase();
  if (cat === 'AVAILABLE' || cat === 'WAITING') return false;
  return !cat || cat === 'WORK';
}

function hasActiveProductionJob(activeIn) {
  if (!activeIn || !isProductionInRow(activeIn)) return false;
  const tank = normalizeTankNumber(activeIn.tank_number || '');
  if (!tank) return false;
  const act = workActivityLabelFromInRow(activeIn);
  return !!(act && act !== '-');
}

/**
 * Production activity + tank to restore after STOP (from STOP row and prior IN scans).
 * @param {string} code
 * @returns {Promise<{ activity: string|null, tank: string|null, stop_reason: string|null }|null>}
 */
async function getLastActiveWorkContext(code) {
  const employee = await getEmployeeByCode(code);
  if (!employee) return null;
  const eid = Number(employee.id);
  if (!Number.isInteger(eid) || eid <= 0) return null;

  const { rows } = await pool.query(
    `SELECT status, scanned_at, id, tank_number, note_value, note, note_category
     FROM scan_logs
     WHERE employee_id = $1
     ORDER BY scanned_at DESC, id DESC
     LIMIT 100`,
    [eid]
  );
  if (!rows.length) return null;

  const latest = rows[0];
  if (String(latest.status || '').toUpperCase() !== 'STOP') return null;

  const stopReason =
    latest.note_value != null && String(latest.note_value).trim() !== ''
      ? String(latest.note_value).trim()
      : null;

  let activity = null;
  let tank = normalizeTankNumber(latest.tank_number || '') || null;

  const noteText = latest.note != null ? String(latest.note).trim() : '';
  const noteVal = latest.note_value != null ? String(latest.note_value).trim() : '';
  const noteCat = String(latest.note_category || '').toUpperCase();

  if (noteCat === 'STOP' && noteText && noteText !== '-' && noteText !== noteVal) {
    activity = noteText;
  } else if (noteText && noteText !== noteVal && noteText !== '-') {
    activity = noteText;
  }

  if (!activity || !tank) {
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      const st = String(row.status || '').toUpperCase();
      if (st === 'STOP') continue;
      if (st === 'IN' && isProductionInRow(row)) {
        if (!activity) {
          const label = workActivityLabelFromInRow(row);
          if (label && label !== '-') activity = label;
        }
        if (!tank) tank = normalizeTankNumber(row.tank_number || '') || null;
        if (activity && tank) break;
      }
      if (st === 'OUT') break;
    }
  }

  if (!activity && !tank) return null;
  return { activity: activity || null, tank: tank || null, stop_reason: stopReason };
}

/**
 * Resume IN from STOP using saved work context; inserts a new IN scan log.
 * @param {{ employee: object, code: string, auth: object|null, activity?: string|null, tank?: string|null }}
 */
async function resumeFromStop({ employee, code, auth, activity: activityOverride, tank: tankOverride }) {
  const ctx = await getLastActiveWorkContext(code);
  const activity = (activityOverride && String(activityOverride).trim()) || (ctx && ctx.activity) || null;
  const tank = normalizeTankNumber(tankOverride || (ctx && ctx.tank) || '') || null;
  if (!activity || !tank) {
    return {
      ok: false,
      status: 400,
      body: {
        ok: false,
        error: 'validation',
        message: 'Missing resume activity or tank context.',
      },
    };
  }
  const tankRow = await validateTankExists(tank);
  if (!tankRow) {
    return { ok: false, status: 404, body: tankNotFoundBody() };
  }
  const tankBlock = tankProductionBlockBody(tankRow);
  if (tankBlock) {
    return { ok: false, status: tankBlock.error === 'tank_in_trash' ? 403 : 403, body: tankBlock };
  }
  const row = await insertScanLogForEmployee({
    employee,
    code,
    status: 'IN',
    noteCategory: 'WORK',
    noteValue: activity,
    tankNumber: tank,
    auth,
  });
  return {
    ok: true,
    body: {
      ok: true,
      action: 'resume_work',
      log_id: row.id,
      employee: { id: employee.id, code: employee.code, name: employee.name },
      status: 'IN',
      phase: 'IN',
      activity,
      tank_number: tank,
      kiosk_message: 'Resumed previous job',
      scanned_at: row.scanned_at,
    },
  };
}

async function migrateStopStatusConstraint() {
  try {
    await pool.query(`ALTER TABLE scan_logs DROP CONSTRAINT IF EXISTS scan_logs_status_check`);
    await pool.query(
      `ALTER TABLE scan_logs ADD CONSTRAINT scan_logs_status_check CHECK (status IN ('IN', 'OUT', 'STOP'))`
    );
  } catch (err) {
    console.warn('[migration] scan_logs STOP status constraint:', err.message);
  }
}

async function migrateEmployeeBadgeRoleColumn() {
  try {
    await pool.query(`ALTER TABLE employees ADD COLUMN IF NOT EXISTS badge_role TEXT`);
  } catch (err) {
    console.warn('[migration] employees.badge_role:', err.message);
  }
}

async function migratePartCompleteEventsTable() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS part_complete_events (
        id BIGSERIAL PRIMARY KEY,
        session_id BIGINT REFERENCES machine_sessions(id) ON DELETE SET NULL,
        tank_id BIGINT NOT NULL REFERENCES tanks(id) ON DELETE RESTRICT,
        team_id BIGINT REFERENCES teams(id) ON DELETE SET NULL,
        team_name TEXT,
        confirmed_by_employee_id BIGINT REFERENCES employees(id) ON DELETE SET NULL,
        confirmed_by_employee_name TEXT,
        completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_part_complete_events_tank ON part_complete_events(tank_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_part_complete_events_completed ON part_complete_events(completed_at DESC)`);
  } catch (err) {
    console.warn('[migration] part_complete_events:', err.message);
  }
}

async function backfillPartCompleteEventsFromSessions() {
  try {
    const { rowCount } = await pool.query(`
      INSERT INTO part_complete_events
        (session_id, tank_id, team_id, team_name, confirmed_by_employee_id, confirmed_by_employee_name, completed_at, created_at)
      SELECT sub.id, sub.tank_id, sub.team_id, sub.team_name, NULL, NULL, sub.completed_at, sub.completed_at
      FROM (
        SELECT DISTINCT ON (ms.tank_id)
          ms.id, ms.tank_id, ms.team_id, t.name AS team_name,
          COALESCE(ms.finished_at, ms.updated_at, NOW()) AS completed_at
        FROM machine_sessions ms
        JOIN teams t ON t.id = ms.team_id
        WHERE ms.activity_code = 'PART_COMPLETE'
          AND ms.status = 'finished'
        ORDER BY ms.tank_id, ms.finished_at DESC NULLS LAST, ms.id DESC
      ) sub
      WHERE NOT EXISTS (SELECT 1 FROM part_complete_events pce WHERE pce.tank_id = sub.tank_id)
    `);
    if (rowCount > 0) console.log(`[backfill] part_complete_events: inserted ${rowCount} row(s) from machine_sessions`);
  } catch (err) {
    console.warn('[backfill] part_complete_events:', err.message);
  }
}

async function migrateSessionTeamMembersTable() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS session_team_members (
        id BIGSERIAL PRIMARY KEY,
        session_id BIGINT NOT NULL REFERENCES machine_sessions(id) ON DELETE CASCADE,
        employee_id BIGINT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        team_member_id BIGINT REFERENCES team_members(id) ON DELETE SET NULL,
        employee_code TEXT,
        employee_name TEXT,
        hourly_rate NUMERIC(10, 2),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE(session_id, employee_id)
      )`);
    await pool.query(`ALTER TABLE session_team_members ADD COLUMN IF NOT EXISTS employee_code TEXT`);
    await pool.query(`ALTER TABLE session_team_members ADD COLUMN IF NOT EXISTS employee_name TEXT`);
    await pool.query(`ALTER TABLE session_team_members ADD COLUMN IF NOT EXISTS hourly_rate NUMERIC(10, 2)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_session_team_members_employee ON session_team_members(employee_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_session_team_members_session ON session_team_members(session_id)`);
    await pool.query(`
      UPDATE session_team_members stm
      SET employee_code = COALESCE(stm.employee_code, e.code),
          employee_name = COALESCE(stm.employee_name, e.name),
          hourly_rate = COALESCE(stm.hourly_rate, e.hourly_rate, 0)
      FROM employees e
      WHERE e.id = stm.employee_id
        AND (stm.employee_code IS NULL OR stm.employee_name IS NULL OR stm.hourly_rate IS NULL)`);
  } catch (err) {
    console.warn('[migration] session_team_members:', err.message);
  }
}

async function migrateTeamMembersEmployeeIdColumn() {
  try {
    await pool.query(`ALTER TABLE team_members ADD COLUMN IF NOT EXISTS employee_id BIGINT REFERENCES employees(id) ON DELETE SET NULL`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_team_members_employee_id ON team_members(employee_id)`);
  } catch (err) {
    console.warn('[migration] team_members.employee_id:', err.message);
  }
}

async function migrateTankLifecycleColumns() {
  try {
    await pool.query(`ALTER TABLE tanks ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ`);
    await pool.query(`UPDATE tanks SET created_at = NOW() WHERE created_at IS NULL`);
    await pool.query(`
      UPDATE tanks
      SET completed_at = COALESCE(completed_at, updated_at, NOW())
      WHERE LOWER(TRIM(status)) IN ('archived', 'completed')
        AND completed_at IS NULL
    `);
    await pool.query(`
      UPDATE tanks
      SET completed_at = NULL
      WHERE LOWER(TRIM(COALESCE(status, ''))) IN ('active', '')
    `);
  } catch (err) {
    console.warn('[migration] tanks lifecycle:', err.message);
  }
}

async function migrateTankWipColumns() {
  try {
    await pool.query(`ALTER TABLE tanks ADD COLUMN IF NOT EXISTS paused_reason TEXT`);
    await pool.query(`ALTER TABLE tanks ADD COLUMN IF NOT EXISTS wip_team_id BIGINT REFERENCES teams(id) ON DELETE SET NULL`);
    await pool.query(`ALTER TABLE tanks ADD COLUMN IF NOT EXISTS wip_phase_code TEXT`);
    await pool.query(`ALTER TABLE tanks ADD COLUMN IF NOT EXISTS wip_phase_name TEXT`);
    await pool.query(`ALTER TABLE tanks ADD COLUMN IF NOT EXISTS wip_machine_id BIGINT REFERENCES machines(id) ON DELETE SET NULL`);
  } catch (err) {
    console.warn('[migration] tanks wip:', err.message);
  }
}

/** Daily team-to-machine assignment (valid for one workday). */
async function migrateMachineTeamAssignmentColumns() {
  try {
    await pool.query(`ALTER TABLE machines ADD COLUMN IF NOT EXISTS assigned_team_id BIGINT REFERENCES teams(id) ON DELETE SET NULL`);
    await pool.query(`ALTER TABLE machines ADD COLUMN IF NOT EXISTS assigned_team_day TEXT`);
    await pool.query(`ALTER TABLE machines ADD COLUMN IF NOT EXISTS assigned_team_at TIMESTAMPTZ`);
  } catch (err) {
    console.warn('[migration] machine team assignment:', err.message);
  }
}

async function migrateAlertEmailColumns() {
  try {
    await pool.query(`ALTER TABLE alert_events ADD COLUMN IF NOT EXISTS email_status TEXT`);
    await pool.query(`ALTER TABLE alert_events ADD COLUMN IF NOT EXISTS email_error TEXT`);
    await pool.query(`ALTER TABLE alert_events ADD COLUMN IF NOT EXISTS email_sent_at TIMESTAMPTZ`);
    await pool.query(`ALTER TABLE alert_events ADD COLUMN IF NOT EXISTS resolve_email_status TEXT`);
    await pool.query(`ALTER TABLE alert_events ADD COLUMN IF NOT EXISTS resolve_email_error TEXT`);
    await pool.query(`ALTER TABLE alert_events ADD COLUMN IF NOT EXISTS resolve_email_sent_at TIMESTAMPTZ`);
  } catch (err) {
    console.warn('[migration] alert email columns:', err.message);
  }
}

async function migrateAlertEmailRecipientsTable() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS alert_email_recipients (
        id BIGSERIAL PRIMARY KEY,
        alert_type TEXT NOT NULL CHECK (alert_type IN ('qa_qc', 'maintenance')),
        email TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (alert_type, email)
      )
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_alert_email_recipients_type ON alert_email_recipients(alert_type)`);
  } catch (err) {
    console.warn('[migration] alert email recipients:', err.message);
  }
}

function parseBadgeRoleInput(body) {
  if (!body || body.badge_role === undefined) return null;
  const s = String(body.badge_role).trim();
  return s || null;
}

function isCommandInBarcode(normalized) {
  const n = String(normalized || '').toUpperCase();
  return n === 'CMD:IN' || n === 'CMD_IN' || n === 'COMMAND_IN' || n === 'IN_CMD';
}

function isCommandOutBarcode(normalized) {
  const n = String(normalized || '').toUpperCase();
  return n === 'CMD:OUT' || n === 'CMD_OUT' || n === 'COMMAND_OUT' || n === 'OUT_CMD';
}

async function insertScanLogForEmployee({
  employee,
  code,
  status,
  noteCategory,
  noteValue,
  noteText,
  tankNumber,
  auth,
  scannedAtIso,
}) {
  const stationName = auth && auth.role === ROLE.KIOSK ? auth.station_name || null : null;
  const areaName = auth && auth.role === ROLE.KIOSK ? auth.area_name || null : null;
  const kioskUser = auth && auth.role === ROLE.KIOSK ? auth.username || null : null;
  const scannedAt = scannedAtIso || nowIso();
  const noteCol = noteText != null && String(noteText).trim() !== '' ? String(noteText).trim() : noteValue;
  const ins = await pool.query(
    `INSERT INTO scan_logs (employee_code, employee_name, employee_id, status, scanned_at, note, note_category, note_value, tank_number, station_name, area_name, kiosk_user)
     VALUES ($1, $2, $3, $4, $5::timestamptz, $6, $7, $8, $9, $10, $11, $12)
     RETURNING id, scanned_at`,
    [
      code,
      employee.name,
      employee.id,
      status,
      scannedAt,
      noteCol,
      noteCategory,
      noteValue,
      tankNumber,
      stationName,
      areaName,
      kioskUser,
    ]
  );
  return ins.rows[0];
}

/**
 * Kiosk employee phase: OUT | IN | STOP (production context).
 * @returns {Promise<{ phase: string, on_clock: boolean, currently_working: boolean, current_activity: string|null, current_tank: string|null, stop_reason: string|null, resume_activity: string|null, resume_tank: string|null }>}
 */
async function getEmployeeKioskWorkState(code) {
  const paired = await getTodayPairingStateForEmployeeCode(code);
  const latest = paired.latestRow;
  const activeIn =
    paired.currentlyWorking && paired.pendingInSourceRow && isProductionInRow(paired.pendingInSourceRow)
      ? paired.pendingInSourceRow
      : null;
  let phase = 'OUT';
  let stopReason = null;
  let currentActivity = null;
  let currentTank = null;
  let resumeActivity = null;
  let resumeTank = null;

  if (latest) {
    const st = String(latest.status || '').toUpperCase();
    if (st === 'STOP') {
      phase = 'STOP';
      const ctx = await getLastActiveWorkContext(code);
      stopReason = (ctx && ctx.stop_reason) || latest.note_value || null;
      resumeActivity = ctx && ctx.activity ? ctx.activity : null;
      resumeTank = ctx && ctx.tank ? ctx.tank : normalizeTankNumber(latest.tank_number || '') || null;
      currentActivity = resumeActivity;
      currentTank = resumeTank;
    } else if (paired.currentlyWorking && String(latest.status || '').toUpperCase() === 'IN') {
      phase = 'IN';
      if (activeIn && hasActiveProductionJob(activeIn)) {
        currentActivity = workActivityLabelFromInRow(activeIn);
        currentTank = normalizeTankNumber(activeIn.tank_number || '') || null;
      }
    } else if (paired.currentlyWorking && activeIn && hasActiveProductionJob(activeIn)) {
      phase = 'IN';
      currentActivity = workActivityLabelFromInRow(activeIn);
      currentTank = normalizeTankNumber(activeIn.tank_number || '') || null;
    }
  }

  const onClock = phase === 'IN' || phase === 'STOP';
  const hasJob = !!(activeIn && hasActiveProductionJob(activeIn));
  return {
    phase,
    on_clock: onClock,
    currently_working: phase === 'IN' && hasJob,
    has_active_job: hasJob,
    waiting_for_job: phase === 'IN' && onClock && !hasJob,
    current_activity: currentActivity,
    current_tank: currentTank,
    stop_reason: stopReason,
    resume_activity: resumeActivity,
    resume_tank: resumeTank,
  };
}

/**
 * Start a production job while employee remains clocked IN (after FINISH / waiting).
 */
async function performAssignWorkWhileClockedIn({ employee, code, auth, activity, tank }) {
  const tankRow = await validateTankExists(tank);
  if (!tankRow) {
    return { ok: false, status: 404, body: tankNotFoundBody() };
  }
  const tankBlock = tankProductionBlockBody(tankRow);
  if (tankBlock) {
    if (tankBlock.error === 'tank_archived') {
      tankBlock.message = 'This tank is completed. Restore it in Tank Management before assigning work.';
    }
    return { ok: false, status: 403, body: tankBlock };
  }
  const baseMs = Date.now();
  const outIso = new Date(baseMs).toISOString();
  const inIso = new Date(baseMs + 15).toISOString();
  await insertScanLogForEmployee({
    employee,
    code,
    status: 'OUT',
    noteCategory: 'SWITCH',
    noteValue: 'ASSIGN_WORK',
    tankNumber: null,
    auth,
    scannedAtIso: outIso,
  });
  const inRow = await insertScanLogForEmployee({
    employee,
    code,
    status: 'IN',
    noteCategory: 'WORK',
    noteValue: activity,
    tankNumber: tank,
    auth,
    scannedAtIso: inIso,
  });
  return {
    ok: true,
    action: 'assign_work',
    log_id: inRow.id,
    employee: { id: employee.id, code: employee.code, name: employee.name },
    status: 'IN',
    phase: 'IN',
    activity,
    tank_number: tank,
    scanned_at: inRow.scanned_at,
    has_active_job: true,
    waiting_for_job: false,
  };
}

/**
 * Complete current tank/activity job; employee stays clocked IN (available for next job).
 */
async function recordFinishJobEvent({ employee, activeIn, outRow, inRow, auth, scanSource }) {
  if (!outRow || !activeIn) return null;
  const dup = await pool.query(`SELECT * FROM job_finish_events WHERE finish_out_log_id = $1 LIMIT 1`, [
    Number(outRow.id),
  ]);
  if (dup.rows.length) return dup.rows[0];

  const startedAt = activeIn.scanned_at;
  const finishedAt = outRow.scanned_at;
  const startMs = new Date(startedAt).getTime();
  const finishMs = new Date(finishedAt).getTime();
  const durationMinutes =
    Number.isFinite(startMs) && Number.isFinite(finishMs) ? Math.max(0, Math.round((finishMs - startMs) / 60000)) : 0;

  const activityName = workActivityLabelFromInRow(activeIn);
  const tankNumber = normalizeTankNumber(outRow.tank_number || activeIn.tank_number || '') || '';
  const areaName =
    (auth && auth.area_name ? String(auth.area_name) : null) ||
    (activeIn.area_name ? String(activeIn.area_name) : null) ||
    (outRow.area_name ? String(outRow.area_name) : null);
  const activityCode = areaName ? resolveActivityCodeForArea(areaName, activityName) : normalizeActivityCode(activityName);
  let tankId = null;
  if (tankNumber) {
    const tankRow = await validateTankExists(tankNumber);
    if (tankRow && tankRow.id != null) tankId = Number(tankRow.id);
  }
  const kioskUser = auth && auth.role === ROLE.KIOSK ? auth.username || null : null;
  const scanSrc = scanSource ? String(scanSource).trim().slice(0, 40) : 'kiosk';

  const ins = await pool.query(
    `INSERT INTO job_finish_events (
       event_type, employee_id, employee_code, employee_name,
       tank_id, tank_number, activity_code, activity_name,
       area_name, started_at, finished_at, duration_minutes,
       kiosk_user, scan_source, finish_out_log_id, finish_in_log_id, job_in_log_id
     ) VALUES (
       'FINISH_JOB', $1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10::timestamptz, $11,
       $12, $13, $14, $15, $16
     )
     ON CONFLICT (finish_out_log_id) DO NOTHING
     RETURNING *`,
    [
      employee.id,
      employee.code,
      employee.name,
      tankId,
      tankNumber,
      activityCode || null,
      activityName,
      areaName,
      startedAt,
      finishedAt,
      durationMinutes,
      kioskUser,
      scanSrc,
      Number(outRow.id),
      inRow && inRow.id != null ? Number(inRow.id) : null,
      activeIn.id != null ? Number(activeIn.id) : null,
    ]
  );
  if (ins.rows.length) return ins.rows[0];
  const again = await pool.query(`SELECT * FROM job_finish_events WHERE finish_out_log_id = $1 LIMIT 1`, [
    Number(outRow.id),
  ]);
  return again.rows[0] || null;
}

function mapFinishJobEventRow(row) {
  if (!row) return null;
  const tankNumber = row.tank_number ? String(row.tank_number) : '';
  const activityName = row.activity_name ? String(row.activity_name) : '-';
  const employeeName = row.employee_name ? String(row.employee_name) : row.employee_code || '-';
  const durationMinutes = Number(row.duration_minutes) || 0;
  return {
    id: Number(row.id),
    event_type: String(row.event_type || 'FINISH_JOB'),
    employee_id: row.employee_id != null ? Number(row.employee_id) : null,
    employee_code: String(row.employee_code || ''),
    employee_name: employeeName,
    tank_id: row.tank_id != null ? Number(row.tank_id) : null,
    tank_number: tankNumber,
    activity_code: row.activity_code ? String(row.activity_code) : null,
    activity_name: activityName,
    area_name: row.area_name ? String(row.area_name) : null,
    started_at: row.started_at,
    finished_at: row.finished_at,
    duration_minutes: durationMinutes,
    kiosk_id: row.kiosk_user ? String(row.kiosk_user) : null,
    scan_source: row.scan_source ? String(row.scan_source) : null,
    employee_history_line: tankNumber
      ? `Finished ${activityName} on Tank ${tankNumber}`
      : `Finished ${activityName}`,
    tank_history_line: `${employeeName} finished ${activityName}`,
  };
}

async function backfillFinishJobEventsFromScanLogs() {
  try {
    const { rows: outs } = await pool.query(
      `SELECT id, employee_id, employee_code, employee_name, scanned_at, tank_number, note, note_value,
              area_name, kiosk_user
       FROM scan_logs
       WHERE UPPER(COALESCE(status, '')) = 'OUT'
         AND UPPER(COALESCE(note_category, '')) = 'SWITCH'
         AND UPPER(COALESCE(note_value, '')) = 'FINISH'
         AND NOT EXISTS (SELECT 1 FROM job_finish_events e WHERE e.finish_out_log_id = scan_logs.id)
       ORDER BY scanned_at ASC, id ASC`
    );
    for (const outRow of outs) {
      const eid = outRow.employee_id != null ? Number(outRow.employee_id) : null;
      if (!eid) continue;
      const { rows: prior } = await pool.query(
        `SELECT id, status, scanned_at, tank_number, note_value, note, note_category, area_name
         FROM scan_logs
         WHERE employee_id = $1 AND scanned_at < $2::timestamptz
         ORDER BY scanned_at DESC, id DESC
         LIMIT 30`,
        [eid, outRow.scanned_at]
      );
      const activeIn = prior.find((r) => isProductionInRow(r));
      if (!activeIn) continue;
      const { rows: afterIn } = await pool.query(
        `SELECT id FROM scan_logs
         WHERE employee_id = $1 AND scanned_at > $2::timestamptz
         ORDER BY scanned_at ASC, id ASC LIMIT 1`,
        [eid, outRow.scanned_at]
      );
      const inRow = afterIn[0] || null;
      const employee = {
        id: eid,
        code: outRow.employee_code,
        name: outRow.employee_name,
      };
      await recordFinishJobEvent({
        employee,
        activeIn,
        outRow,
        inRow,
        auth: outRow.kiosk_user ? { role: ROLE.KIOSK, username: outRow.kiosk_user, area_name: outRow.area_name } : null,
        scanSource: 'backfill',
      });
    }
  } catch (err) {
    console.warn('[migration] finish job events backfill:', err.message);
  }
}

async function fetchFinishJobEvents({
  employeeCode,
  tankNumber,
  areaName,
  limit = 20,
  finishedAfter,
  finishedBefore,
}) {
  const lim = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const params = [];
  const where = [`event_type = 'FINISH_JOB'`];
  if (employeeCode) {
    params.push(normalizeCode(employeeCode));
    where.push(`REPLACE(UPPER(TRIM(COALESCE(employee_code, ''))), ' ', '') = $${params.length}`);
  }
  if (tankNumber) {
    params.push(normalizeTankNumber(tankNumber));
    where.push(`UPPER(TRIM(COALESCE(tank_number, ''))) = $${params.length}`);
  }
  if (areaName) {
    params.push(String(areaName).trim());
    where.push(`TRIM(COALESCE(area_name, '')) = $${params.length}`);
  }
  if (finishedAfter) {
    params.push(finishedAfter);
    where.push(`finished_at >= $${params.length}::timestamptz`);
  }
  if (finishedBefore) {
    params.push(finishedBefore);
    where.push(`finished_at <= $${params.length}::timestamptz`);
  }
  params.push(lim);
  const { rows } = await pool.query(
    `SELECT * FROM job_finish_events
     WHERE ${where.join(' AND ')}
     ORDER BY finished_at DESC, id DESC
     LIMIT $${params.length}`,
    params
  );
  return rows.map(mapFinishJobEventRow).filter(Boolean);
}

function resolveFinishJobsAreaFilter(raw) {
  const f = String(raw || '').trim();
  if (!f || f.toUpperCase() === 'ALL') return null;
  if (f === 'Shipping' || f === 'Shipping & Handling') return 'Shipping & Handling';
  return normalizeKioskAreaName(f) || f;
}

async function fetchManagerFinishedJobs({ area, todayOnly, limit = 30 }) {
  let finishedAfter;
  let finishedBefore;
  if (todayOnly !== false) {
    const day = startEndOfLocalDay(localDateString());
    if (day) {
      finishedAfter = day.startIso;
      finishedBefore = day.endIso;
    }
  }
  const areaName = resolveFinishJobsAreaFilter(area);
  return fetchFinishJobEvents({
    areaName: areaName || undefined,
    limit,
    finishedAfter,
    finishedBefore,
  });
}

function mapDashboardFinishedJob(row) {
  if (!row) return null;
  const activityName = row.activity_name || row.activityName || '-';
  const tankNumber = row.tank_number || row.tankNumber || '';
  const employeeName = row.employee_name || row.employeeName || row.employee_code || row.employeeCode || '-';
  const durationMinutes = Number(row.duration_minutes != null ? row.duration_minutes : row.durationMinutes) || 0;
  const areaRaw = row.area_name || row.area || null;
  return {
    employeeCode: String(row.employee_code || row.employeeCode || ''),
    employeeName: String(employeeName),
    tankNumber: String(tankNumber),
    activityName: String(activityName),
    area: displayKioskAreaName(areaRaw),
    finishedAt: row.finished_at || row.finishedAt || null,
    durationMinutes,
  };
}

async function fetchFinishedJobsFromScanLogs({ areaName, finishedAfter, finishedBefore, limit = 30 }) {
  const lim = Math.min(Math.max(Number(limit) || 30, 1), 100);
  const params = [];
  const where = [
    `UPPER(COALESCE(status, '')) = 'OUT'`,
    `(
      UPPER(COALESCE(note_value, '')) = 'FINISH'
      OR UPPER(COALESCE(note, '')) = 'FINISH'
      OR (UPPER(COALESCE(note_category, '')) = 'SWITCH' AND UPPER(COALESCE(note_value, '')) = 'FINISH')
    )`,
  ];
  if (areaName) {
    params.push(String(areaName).trim());
    where.push(`TRIM(COALESCE(area_name, '')) = $${params.length}`);
  }
  if (finishedAfter) {
    params.push(finishedAfter);
    where.push(`scanned_at >= $${params.length}::timestamptz`);
  }
  if (finishedBefore) {
    params.push(finishedBefore);
    where.push(`scanned_at <= $${params.length}::timestamptz`);
  }
  params.push(lim);
  const { rows: outs } = await pool.query(
    `SELECT id, employee_id, employee_code, employee_name, scanned_at, tank_number, note, note_value,
            area_name, kiosk_user
     FROM scan_logs
     WHERE ${where.join(' AND ')}
     ORDER BY scanned_at DESC, id DESC
     LIMIT $${params.length}`,
    params
  );
  const jobs = [];
  for (const outRow of outs) {
    const eid = outRow.employee_id != null ? Number(outRow.employee_id) : null;
    if (!eid) continue;
    const { rows: prior } = await pool.query(
      `SELECT id, status, scanned_at, tank_number, note_value, note, note_category, area_name
       FROM scan_logs
       WHERE employee_id = $1 AND scanned_at < $2::timestamptz
       ORDER BY scanned_at DESC, id DESC
       LIMIT 30`,
      [eid, outRow.scanned_at]
    );
    const activeIn = prior.find((r) => isProductionInRow(r));
    let activityName = activeIn ? workActivityLabelFromInRow(activeIn) : '';
    if (!activityName || activityName === '-') {
      const noteText = outRow.note ? String(outRow.note).trim() : '';
      activityName = noteText && noteText.toUpperCase() !== 'FINISH' ? noteText : 'Job';
    }
    const tankNumber = normalizeTankNumber(outRow.tank_number || (activeIn && activeIn.tank_number) || '') || '';
    const startedAt = activeIn ? activeIn.scanned_at : null;
    const finishedAt = outRow.scanned_at;
    const startMs = new Date(startedAt).getTime();
    const finishMs = new Date(finishedAt).getTime();
    const durationMinutes =
      Number.isFinite(startMs) && Number.isFinite(finishMs) ? Math.max(0, Math.round((finishMs - startMs) / 60000)) : 0;
    const areaRaw =
      (outRow.area_name ? String(outRow.area_name) : null) ||
      (activeIn.area_name ? String(activeIn.area_name) : null);
    jobs.push(
      mapDashboardFinishedJob({
        employee_code: outRow.employee_code,
        employee_name: outRow.employee_name,
        tank_number: tankNumber,
        activity_name: activityName,
        area_name: areaRaw,
        finished_at: finishedAt,
        duration_minutes: durationMinutes,
      })
    );
  }
  return jobs.filter(Boolean);
}

async function fetchDashboardFinishedJobs({ area, todayOnly, limit = 30 }) {
  let finishedAfter;
  let finishedBefore;
  if (todayOnly !== false) {
    const day = startEndOfLocalDay(localDateString());
    if (day) {
      finishedAfter = day.startIso;
      finishedBefore = day.endIso;
    }
  }
  const areaName = resolveFinishJobsAreaFilter(area);
  const scanJobs = await fetchFinishedJobsFromScanLogs({
    areaName: areaName || undefined,
    finishedAfter,
    finishedBefore,
    limit,
  });
  if (scanJobs.length) return scanJobs;
  const eventRows = await fetchFinishJobEvents({
    areaName: areaName || undefined,
    limit,
    finishedAfter,
    finishedBefore,
  });
  return eventRows.map(mapDashboardFinishedJob).filter(Boolean);
}

async function fetchLastFinishByTankForWindow(startIso, endIso) {
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (UPPER(TRIM(tank_number)))
       tank_number, employee_name, activity_name, finished_at, duration_minutes
     FROM job_finish_events
     WHERE finished_at >= $1::timestamptz AND finished_at <= $2::timestamptz
     ORDER BY UPPER(TRIM(tank_number)), finished_at DESC, id DESC`,
    [startIso, endIso]
  );
  const map = new Map();
  for (const r of rows) {
    const key = normalizeTankNumber(r.tank_number);
    if (key) map.set(key, r);
  }
  return map;
}

async function performFinishJob({ employee, code, activeIn, auth, scanSource }) {
  if (!hasActiveProductionJob(activeIn)) {
    return {
      ok: false,
      status: 409,
      body: { ok: false, error: 'no_active_job', message: 'No active job to finish.' },
    };
  }
  const prevActivity = workActivityLabelFromInRow(activeIn);
  const prevTank = normalizeTankNumber(activeIn.tank_number || '') || null;
  const baseMs = Date.now();
  const outIso = new Date(baseMs).toISOString();
  const inIso = new Date(baseMs + 15).toISOString();
  const outRow = await insertScanLogForEmployee({
    employee,
    code,
    status: 'OUT',
    noteCategory: 'SWITCH',
    noteValue: 'FINISH',
    noteText: prevActivity,
    tankNumber: prevTank,
    auth,
    scannedAtIso: outIso,
  });
  const inRow = await insertScanLogForEmployee({
    employee,
    code,
    status: 'IN',
    noteCategory: 'AVAILABLE',
    noteValue: 'Waiting',
    tankNumber: null,
    auth,
    scannedAtIso: inIso,
  });
  let finishEvent = null;
  try {
    finishEvent = await recordFinishJobEvent({
      employee,
      activeIn,
      outRow,
      inRow,
      auth,
      scanSource,
    });
  } catch (err) {
    console.error('[finish_job event]', err);
  }
  return {
    ok: true,
    body: {
      ok: true,
      action: 'finish_job',
      log_id: inRow.id,
      out_log_id: outRow.id,
      in_log_id: inRow.id,
      finish_event_id: finishEvent && finishEvent.id != null ? Number(finishEvent.id) : null,
      finish_event: mapFinishJobEventRow(finishEvent),
      employee: { id: employee.id, code: employee.code, name: employee.name },
      status: 'IN',
      phase: 'IN',
      activity: null,
      tank_number: null,
      previous_activity: prevActivity,
      previous_tank: prevTank,
      started_at: activeIn.scanned_at,
      finished_at: outRow.scanned_at,
      duration_minutes: finishEvent ? Number(finishEvent.duration_minutes) : null,
      has_active_job: false,
      waiting_for_job: true,
      kiosk_message: 'IN — Waiting for next job',
      scanned_at: inRow.scanned_at,
    },
  };
}

async function performProductionSwitch({ employee, code, activeIn, auth, nextActivity, nextTank, endedBy, action }) {
  const prevActivity = workActivityLabelFromInRow(activeIn);
  const prevTank = normalizeTankNumber(activeIn.tank_number || '') || null;
  const baseMs = Date.now();
  const outIso = new Date(baseMs).toISOString();
  const inIso = new Date(baseMs + 15).toISOString();
  const outRow = await insertScanLogForEmployee({
    employee,
    code,
    status: 'OUT',
    noteCategory: 'SWITCH',
    noteValue: endedBy,
    tankNumber: prevTank,
    auth,
    scannedAtIso: outIso,
  });
  const inRow = await insertScanLogForEmployee({
    employee,
    code,
    status: 'IN',
    noteCategory: 'WORK',
    noteValue: nextActivity,
    tankNumber: nextTank,
    auth,
    scannedAtIso: inIso,
  });
  return {
    ok: true,
    action,
    ended_by: endedBy,
    employee: { id: employee.id, code: employee.code, name: employee.name },
    status: 'IN',
    phase: 'IN',
    previous_activity: prevActivity,
    previous_tank: prevTank,
    activity: nextActivity,
    tank_number: nextTank,
    out_log_id: outRow.id,
    in_log_id: inRow.id,
    scanned_at: inRow.scanned_at,
  };
}

async function performKioskWorkAction(req, res) {
  const auth = req.auth || currentKioskFromSession(req) || currentAuthFromSession(req) || null;
  const code = normalizeCode(req.body && req.body.employee_code);
  const action = String(req.body && req.body.action ? req.body.action : '')
    .trim()
    .toLowerCase();
  if (!code) return res.status(400).json({ ok: false, error: 'validation', message: 'employee_code is required.' });
  const employee = await getEmployeeByCode(code);
  if (!employee) return res.status(404).json({ ok: false, error: 'unknown_employee', message: 'Unknown employee.' });
  if (!employee.is_active) return res.status(403).json({ ok: false, error: 'inactive_employee', message: 'Employee is inactive.' });

  const latestAny = await getLatestLogForEmployeeCode(code);
  const latestSt = latestAny ? String(latestAny.status || '').toUpperCase() : '';
  const skipDebounce = action === 'resume_work' && latestSt === 'STOP';
  if (!skipDebounce && recentDuplicateScan(latestAny)) {
    return res.status(429).json({
      ok: false,
      error: 'duplicate_scan',
      message: 'Duplicate scan ignored. Please wait a moment before scanning again.',
    });
  }

  const pairedBefore = await getTodayPairingStateForEmployeeCode(code);
  const workState = await getEmployeeKioskWorkState(code);
  const activeIn = await getCurrentActiveInSessionByCode(code);

  const activityRaw = req.body && (req.body.activity != null ? req.body.activity : req.body.note_value);
  const reasonRaw = req.body && (req.body.reason != null ? req.body.reason : req.body.note_value);
  const stopRaw = req.body && (req.body.stop != null ? req.body.stop : req.body.stop_reason);
  const tankRaw = normalizeTankNumber(req.body && req.body.tank_number);

  if (action === 'clock_in' || action === 'clock_in_activity') {
    if (workState.on_clock && workState.phase === 'IN' && !activeIn) {
      const activity = kioskActivityLabel(activityRaw);
      if (!activity) {
        return res.status(400).json({ ok: false, error: 'validation', message: 'Activity is required.' });
      }
      const activityCheck = validateKioskActivityForAuth(auth, activityRaw);
      if (!activityCheck.ok) {
        return res.status(400).json({ ok: false, error: 'validation', message: activityCheck.message });
      }
      if (!tankRaw) {
        return res.status(400).json({ ok: false, error: 'validation', message: 'Tank is required.' });
      }
      const assign = await performAssignWorkWhileClockedIn({
        employee,
        code,
        auth,
        activity,
        tank: tankRaw,
      });
      if (!assign.ok) return res.status(assign.status).json(assign.body);
      return res.json(assign);
    }
    if (workState.on_clock) {
      const msg =
        workState.phase === 'STOP'
          ? 'Employee is on STOP. Scan employee to resume or scan reason to clock out.'
          : 'Employee is already clocked in.';
      return res.status(409).json({ ok: false, error: 'already_in', message: msg });
    }
    const activity = kioskActivityLabel(activityRaw);
    if (!activity) {
      return res.status(400).json({ ok: false, error: 'validation', message: 'Activity is required to clock in.' });
    }
    const activityCheck = validateKioskActivityForAuth(auth, activityRaw);
    if (!activityCheck.ok) {
      return res.status(400).json({ ok: false, error: 'validation', message: activityCheck.message });
    }
    if (!tankRaw) {
      return res.status(400).json({ ok: false, error: 'validation', message: 'Tank is required to clock in.' });
    }
    const tankRow = await validateTankExists(tankRaw);
    if (!tankRow) {
      return res.status(404).json(tankNotFoundBody());
    }
    const tankBlock = tankProductionBlockBody(tankRow);
    if (tankBlock) {
      if (tankBlock.error === 'tank_archived') {
        tankBlock.message = 'This tank is completed. Restore it in Tank Management before assigning work.';
      }
      return res.status(403).json(tankBlock);
    }
    const row = await insertScanLogForEmployee({
      employee,
      code,
      status: 'IN',
      noteCategory: 'WORK',
      noteValue: activity,
      tankNumber: tankRaw,
      auth,
    });
    let kiosk_message = null;
    if (pairedBefore.regularAutoEnded && !pairedBefore.pendingOvertimeSession) {
      kiosk_message = 'Overtime session started.';
    }
    return res.json({
      ok: true,
      action: 'clock_in',
      log_id: row.id,
      employee: { id: employee.id, code: employee.code, name: employee.name },
      status: 'IN',
      phase: 'IN',
      activity,
      tank_number: tankRaw,
      session_type: pairedBefore.regularAutoEnded ? 'OVERTIME' : 'REGULAR',
      scanned_at: row.scanned_at,
      kiosk_message,
    });
  }

  if (action === 'clock_out') {
    if (!workState.on_clock) {
      return res.status(409).json({ ok: false, error: 'not_working', message: 'Employee is not clocked in.' });
    }
    if (isLegacyPauseReasonCode(reasonRaw)) {
      if (workState.phase === 'IN' && activeIn && hasActiveProductionJob(activeIn)) {
        const stopLabel = kioskStopLabel(reasonRaw);
        const prevActivity = workActivityLabelFromInRow(activeIn);
        const prevTank = normalizeTankNumber(activeIn.tank_number || '') || null;
        const row = await insertScanLogForEmployee({
          employee,
          code,
          status: 'STOP',
          noteCategory: 'STOP',
          noteValue: stopLabel,
          noteText: prevActivity,
          tankNumber: prevTank,
          auth,
        });
        return res.json({
          ok: true,
          action: 'enter_stop',
          log_id: row.id,
          employee: { id: employee.id, code: employee.code, name: employee.name },
          status: 'STOP',
          phase: 'STOP',
          stop_reason: stopLabel,
          resume_activity: prevActivity,
          resume_tank: prevTank,
          scanned_at: row.scanned_at,
          kiosk_message: `STOP: ${stopLabel} (legacy REASON barcode)`,
        });
      }
      return res.status(409).json({
        ok: false,
        error: 'use_stop_barcode',
        message: 'Lunch, Break, and Clean Up are STOP reasons. Scan STOP while on a job.',
      });
    }
    const reason = kioskReasonLabel(reasonRaw);
    if (!reason) {
      return res.status(400).json({ ok: false, error: 'validation', message: 'OUT reason is required.' });
    }
    const resolvedTank =
      tankRaw ||
      workState.current_tank ||
      (activeIn && activeIn.tank_number ? normalizeTankNumber(activeIn.tank_number) : null);
    const row = await insertScanLogForEmployee({
      employee,
      code,
      status: 'OUT',
      noteCategory: 'REASON',
      noteValue: reason,
      tankNumber: resolvedTank,
      auth,
    });
    let kiosk_message = null;
    if (pairedBefore.pendingOvertimeSession) kiosk_message = 'Overtime ended.';
    return res.json({
      ok: true,
      action: 'clock_out',
      log_id: row.id,
      employee: { id: employee.id, code: employee.code, name: employee.name },
      status: 'OUT',
      phase: 'OUT',
      reason,
      tank_number: resolvedTank,
      scanned_at: row.scanned_at,
      kiosk_message,
    });
  }

  if (action === 'enter_stop') {
    if (workState.phase !== 'IN' || !workState.on_clock) {
      return res.status(409).json({
        ok: false,
        error: 'not_in',
        message: 'Employee must be IN before using Stop.',
      });
    }
    if (!activeIn || !hasActiveProductionJob(activeIn)) {
      return res.status(409).json({
        ok: false,
        error: 'no_active_job',
        message: 'No active job to stop. Scan activity and tank to start work.',
      });
    }
    const stopLabel = kioskStopLabel(stopRaw);
    if (!stopLabel) {
      return res.status(400).json({ ok: false, error: 'validation', message: 'Stop reason is required.' });
    }
    const prevActivity = workActivityLabelFromInRow(activeIn);
    const prevTank = normalizeTankNumber(activeIn.tank_number || '') || null;
    const row = await insertScanLogForEmployee({
      employee,
      code,
      status: 'STOP',
      noteCategory: 'STOP',
      noteValue: stopLabel,
      noteText: prevActivity,
      tankNumber: prevTank,
      auth,
    });
    return res.json({
      ok: true,
      action: 'enter_stop',
      log_id: row.id,
      employee: { id: employee.id, code: employee.code, name: employee.name },
      status: 'STOP',
      phase: 'STOP',
      stop_reason: stopLabel,
      resume_activity: prevActivity,
      resume_tank: prevTank,
      scanned_at: row.scanned_at,
    });
  }

  if (action === 'resume_work') {
    if (workState.phase !== 'STOP') {
      return res.status(409).json({
        ok: false,
        error: 'not_stopped',
        message: 'Employee is not on STOP.',
      });
    }
    const activityHint = workState.resume_activity || kioskActivityLabel(activityRaw);
    const tankHint = workState.resume_tank || tankRaw;
    const result = await resumeFromStop({
      employee,
      code,
      auth,
      activity: activityHint,
      tank: tankHint,
    });
    if (!result.ok) return res.status(result.status).json(result.body);
    return res.json(result.body);
  }

  if (action === 'finish_job' || action === 'finish') {
    if (workState.phase === 'STOP') {
      return res.status(409).json({
        ok: false,
        error: 'stopped',
        message: 'Resume current job before finishing.',
      });
    }
    if (workState.phase !== 'IN' || !workState.on_clock) {
      return res.status(409).json({
        ok: false,
        error: 'not_in',
        message: 'Employee must be IN to finish a job.',
      });
    }
    const scanSource = String(
      (req.body && req.body.scan_source) || (req.body && req.body.source) || 'kiosk'
    )
      .trim()
      .slice(0, 40);
    const finishResult = await performFinishJob({ employee, code, activeIn, auth, scanSource });
    if (!finishResult.ok) return res.status(finishResult.status).json(finishResult.body);
    return res.json(finishResult.body);
  }

  if (action === 'switch_activity' || action === 'switch_tank' || action === 'switch_work' || action === 'assign_tank') {
    if (workState.phase !== 'IN' || !workState.on_clock) {
      return res.status(409).json({
        ok: false,
        error: 'not_working',
        message: 'Employee must be IN to assign or switch work.',
      });
    }
    if (!activeIn) {
      const act = kioskActivityLabel(activityRaw);
      if (!act) return res.status(400).json({ ok: false, error: 'validation', message: 'Activity is required.' });
      const actCheck = validateKioskActivityForAuth(auth, activityRaw);
      if (!actCheck.ok) return res.status(400).json({ ok: false, error: 'validation', message: actCheck.message });
      if (!tankRaw) return res.status(400).json({ ok: false, error: 'validation', message: 'Tank is required.' });
      const assign = await performAssignWorkWhileClockedIn({
        employee,
        code,
        auth,
        activity: act,
        tank: tankRaw,
      });
      if (!assign.ok) return res.status(assign.status).json(assign.body);
      return res.json(assign);
    }
    const prevActivity = workActivityLabelFromInRow(activeIn);
    const prevTank = normalizeTankNumber(activeIn.tank_number || '') || null;
    let nextActivity = prevActivity;
    let nextTank = prevTank;
    let endedBy = 'SWITCH_WORK';
    const effectiveAction = action === 'assign_tank' ? 'switch_tank' : action;
    if (effectiveAction === 'switch_activity') {
      const act = kioskActivityLabel(activityRaw);
      if (!act) return res.status(400).json({ ok: false, error: 'validation', message: 'Activity is required.' });
      const actCheck = validateKioskActivityForAuth(auth, activityRaw);
      if (!actCheck.ok) return res.status(400).json({ ok: false, error: 'validation', message: actCheck.message });
      if (act === prevActivity) {
        return res.json({
          ok: true,
          noop: true,
          message: 'Already on this activity.',
          activity: act,
          tank_number: prevTank,
          phase: 'IN',
        });
      }
      nextActivity = act;
      endedBy = 'SWITCH_ACTIVITY';
    } else if (effectiveAction === 'switch_tank') {
      if (!tankRaw) return res.status(400).json({ ok: false, error: 'validation', message: 'Tank is required.' });
      const tankRow = await validateTankExists(tankRaw);
      if (!tankRow) {
        return res.status(404).json(tankNotFoundBody());
      }
      const tankBlock = tankProductionBlockBody(tankRow);
      if (tankBlock) {
        if (tankBlock.error === 'tank_archived') {
          tankBlock.message = 'This tank is completed. Restore it in Tank Management before assigning work.';
        }
        return res.status(403).json(tankBlock);
      }
      if (prevTank && prevTank === tankRaw) {
        return res.json({
          ok: true,
          noop: true,
          message: 'Already on this tank.',
          activity: prevActivity,
          tank_number: prevTank,
          phase: 'IN',
        });
      }
      nextTank = tankRaw;
      endedBy = 'SWITCH_TANK';
    } else {
      const act = kioskActivityLabel(activityRaw);
      if (!act) return res.status(400).json({ ok: false, error: 'validation', message: 'Activity is required.' });
      const actCheck = validateKioskActivityForAuth(auth, activityRaw);
      if (!actCheck.ok) return res.status(400).json({ ok: false, error: 'validation', message: actCheck.message });
      if (!tankRaw) return res.status(400).json({ ok: false, error: 'validation', message: 'Tank is required.' });
      const tankRow = await validateTankExists(tankRaw);
      if (!tankRow) {
        return res.status(404).json(tankNotFoundBody());
      }
      const tankBlock = tankProductionBlockBody(tankRow);
      if (tankBlock) {
        if (tankBlock.error === 'tank_archived') {
          tankBlock.message = 'This tank is completed. Restore it in Tank Management before assigning work.';
        }
        return res.status(403).json(tankBlock);
      }
      nextActivity = act;
      nextTank = tankRaw;
      endedBy = 'SWITCH_WORK';
    }
    const payload = await performProductionSwitch({
      employee,
      code,
      activeIn,
      auth,
      nextActivity,
      nextTank,
      endedBy,
      action,
    });
    return res.json(payload);
  }

  return res.status(400).json({ ok: false, error: 'validation', message: 'Unknown kiosk action.' });
}

function normalizeTankNumber(raw) {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim().toUpperCase();
  if (!s) return null;
  return s.slice(0, 24);
}

const PHASE2_TANK_STATUSES = [
  'ready_for_assembly',
  'assembly_in_progress',
  'ready_for_qa',
  'qa_in_progress',
  'qa_failed',
  'ready_for_testing',
  'testing_in_progress',
  'testing_failed',
  'removed_from_assembly',
  'ready_for_dome_install',
  'ready_for_final_completion',
  'dome_installed',
  'rework_required',
];

/** Registry status: waiting | active | paused | archived | Phase 2 stage statuses. */
function normalizeTankStatus(raw) {
  const s = String(raw == null || raw === '' ? 'waiting' : raw)
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (s === 'waiting' || s === 'pending') return 'waiting';
  if (s === 'paused') return 'paused';
  if (s === 'archived' || s === 'completed') return 'archived';
  if (s === 'rework_required' || s === 'returned_to_fab' || s === 'fab_rework') {
    return 'rework_required';
  }
  if (
    s === 'ready_for_dome_install' ||
    s === 'ready_for_final_completion' ||
    s === 'ready_to_ship' ||
    s === 'final_ready'
  ) {
    return 'ready_for_dome_install';
  }
  if (s === 'dome_installed') return 'dome_installed';
  if (PHASE2_TANK_STATUSES.includes(s)) return s;
  if (s === 'active') return 'active';
  return 'active';
}

/** True when tank may re-enter FAB after Testing FAIL. */
function tankIsReworkRequired(tankRow) {
  return normalizeTankStatus(tankRow && tankRow.status) === 'rework_required';
}

/**
 * FAB production is closed for tanks that finished FAB / moved into Assembly+Testing,
 * unless explicitly returned via Testing FAIL (rework_required).
 */
function tankFabRestartBlocked(tankRow) {
  if (!tankRow || tankIsReworkRequired(tankRow)) return false;
  if (tankRow.fab_completed_at) return true;
  const st = normalizeTankStatus(tankRow.status);
  return (
    st === 'ready_for_assembly' ||
    st === 'assembly_in_progress' ||
    st === 'ready_for_testing' ||
    st === 'testing_in_progress' ||
    st === 'ready_for_dome_install' ||
    st === 'dome_installed'
  );
}

function tankFabRestartBlockBody(tankRow) {
  if (!tankFabRestartBlocked(tankRow)) return null;
  return {
    ok: false,
    error: 'fab_complete_no_rework',
    message: 'Tank has completed FAB and is not assigned for rework.',
  };
}

/** Latest Testing FAIL note for FAB rework display (additive history). */
async function latestTestFailureForTank(tankId) {
  const tid = Number(tankId);
  if (!Number.isInteger(tid) || tid <= 0) return null;
  try {
    const { rows } = await pool.query(
      `SELECT id, result, failure_note, attempted_at, previous_status
       FROM test_attempts
       WHERE tank_id = $1 AND UPPER(TRIM(result)) = 'FAIL'
       ORDER BY attempted_at DESC NULLS LAST, id DESC
       LIMIT 1`,
      [tid]
    );
    const row = rows[0];
    if (!row) return null;
    return {
      id: Number(row.id),
      result: 'FAIL',
      failure_note: row.failure_note || null,
      attempted_at: row.attempted_at || null,
      previous_status: row.previous_status || null,
    };
  } catch (_err) {
    return null;
  }
}

const TANK_SELECT_COLUMNS =
  'id, tank_number, description, status, created_at, completed_at, updated_at, first_scanned_at, customer, model, priority, due_date, notes, piece_count, current_piece_number, deleted_at, deleted_by, deleted_reason, previous_status, restored_at, restored_by, fab_completed_at, assembly_started_at, assembly_completed_at, assembly_team_id, testing_started_at, testing_completed_at, requires_test, qa_started_at, qa_completed_at, qa_machine_id, qa_result, qa_failure_note, qa_user_id, qa_user_name, assembly_removed_at, assembly_restored_at';

function parseRequiresTestFlag(value, fallback = false) {
  if (value === undefined || value === null) return Boolean(fallback);
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const s = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on', 't'].includes(s)) return true;
  if (['0', 'false', 'no', 'off', 'f', ''].includes(s)) return false;
  return Boolean(fallback);
}

function tankTimestampToIso(value) {
  if (value == null || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function computeTankDurationMs(row) {
  const status = normalizeTankStatus(row && row.status);
  if (status === 'waiting') return 0;
  // Duration starts only after first production scan (Tank Created ≠ Tank Started).
  const startIso = tankTimestampToIso(row && row.first_scanned_at);
  if (!startIso) return 0;
  const start = new Date(startIso);
  // Production Total Running Time freezes permanently at Assembly FINISH.
  const assemblyDoneIso = tankTimestampToIso(row && row.assembly_completed_at);
  if (assemblyDoneIso && status !== 'removed_from_assembly') {
    const end = new Date(assemblyDoneIso);
    if (!Number.isNaN(end.getTime())) {
      return Math.max(0, end.getTime() - start.getTime());
    }
  }
  if (status === 'removed_from_assembly') {
    const removedIso = tankTimestampToIso(row && row.assembly_removed_at) || tankTimestampToIso(row && row.updated_at);
    if (removedIso) {
      const end = new Date(removedIso);
      if (!Number.isNaN(end.getTime())) return Math.max(0, end.getTime() - start.getTime());
    }
  }
  let end = new Date();
  if (status === 'archived') {
    const completedIso = tankTimestampToIso(row.completed_at);
    end = completedIso ? new Date(completedIso) : new Date();
    if (Number.isNaN(end.getTime())) end = new Date();
  }
  return Math.max(0, end.getTime() - start.getTime());
}

function formatTankDurationDisplay(durationMs) {
  const totalMins = Math.floor(Math.max(0, Number(durationMs) || 0) / 60000);
  if (totalMins < 60) return `${totalMins}m`;
  if (totalMins < 24 * 60) {
    const h = Math.floor(totalMins / 60);
    const m = totalMins % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  const totalHours = Math.floor(totalMins / 60);
  const d = Math.floor(totalHours / 24);
  const h = totalHours % 24;
  return h > 0 ? `${d}d ${h}h` : `${d}d`;
}

function mapTankRowForApi(row) {
  if (!row) return row;
  const status = normalizeTankStatus(row.status);
  const created_at = tankTimestampToIso(row.created_at) || nowIso();
  const first_scanned_at = tankTimestampToIso(row.first_scanned_at);
  const completed_at = status === 'archived' ? tankTimestampToIso(row.completed_at) : null;
  const duration_ms = computeTankDurationMs({ ...row, created_at, completed_at, status, first_scanned_at });
  return {
    id: Number(row.id),
    tank_number: row.tank_number,
    description: row.description || '',
    customer: row.customer || '',
    model: row.model || '',
    priority: row.priority || '',
    due_date: row.due_date || null,
    notes: row.notes || '',
    piece_count: Math.min(8, Math.max(1, Number(row.piece_count) || 1)),
    current_piece_number: Math.min(8, Math.max(1, Number(row.current_piece_number) || 1)),
    status,
    created_at,
    first_scanned_at,
    started_at: first_scanned_at,
    completed_at,
    updated_at: tankTimestampToIso(row.updated_at),
    duration_ms,
    duration_display: formatTankDurationDisplay(duration_ms),
    deleted_at: tankTimestampToIso(row.deleted_at),
    deleted_by: row.deleted_by || null,
    deleted_reason: row.deleted_reason || null,
    previous_status: row.previous_status ? normalizeTankStatus(row.previous_status) : null,
    restored_at: tankTimestampToIso(row.restored_at),
    restored_by: row.restored_by || null,
    is_deleted: row.deleted_at != null,
    fab_completed_at: tankTimestampToIso(row.fab_completed_at),
    assembly_started_at: tankTimestampToIso(row.assembly_started_at),
    assembly_completed_at: tankTimestampToIso(row.assembly_completed_at),
    assembly_removed_at: tankTimestampToIso(row.assembly_removed_at),
    assembly_restored_at: tankTimestampToIso(row.assembly_restored_at),
    testing_started_at: tankTimestampToIso(row.testing_started_at),
    testing_completed_at: tankTimestampToIso(row.testing_completed_at),
    requires_test: parseRequiresTestFlag(row.requires_test, false),
  };
}

/** One-time safe repair for legacy ACTIVE/ARCHIVED/null values in Neon. */
async function normalizeTankStatusesInDb() {
  await pool.query(`
    UPDATE tanks SET status = 'active'
    WHERE status IS NULL
       OR TRIM(status) = ''
       OR LOWER(TRIM(status)) IN ('active', 'ACTIVE');
  `);
  await pool.query(`
    UPDATE tanks SET status = 'archived'
    WHERE LOWER(TRIM(status)) IN ('archived', 'ARCHIVED', 'completed', 'COMPLETED');
  `);
}

function formatLogNoteDisplay(row) {
  const v = row.note_value != null && String(row.note_value).trim() !== '' ? String(row.note_value).trim() : row.note;
  if (!v || String(v).trim() === '') return '—';
  const c = row.note_category;
  if (c === 'WORK' || c === 'REASON') return `${c} · ${v}`;
  return String(v);
}

/** PDF / export: single-line activity or reason text (not the full WORK · prefix). */
function truncatePdfCell(text, maxLen) {
  if (!text) return '';
  const s = String(text).trim();
  if (!s) return '';
  return s.length > maxLen ? `${s.slice(0, maxLen)}...` : s;
}

/** Scan log row → Activity / Reason column (value only; missing → "-"). */
function pdfScanActivityCell(row) {
  const raw =
    row.note_value != null && String(row.note_value).trim() !== ''
      ? String(row.note_value).trim()
      : row.note && String(row.note).trim() !== ''
        ? String(row.note).trim()
        : '';
  if (!raw) return '-';
  return truncatePdfCell(raw, 20);
}

/** Activity / reason for PDF with custom max length (timeline, wide columns). */
function pdfScanActivityTrunc(row, maxLen) {
  const raw =
    row.note_value != null && String(row.note_value).trim() !== ''
      ? String(row.note_value).trim()
      : row.note && String(row.note).trim() !== ''
        ? String(row.note).trim()
        : '';
  if (!raw) return '-';
  return truncatePdfCell(raw, maxLen);
}

function pdfScanActivityRaw(row) {
  const raw =
    row.note_value != null && String(row.note_value).trim() !== ''
      ? String(row.note_value).trim()
      : row.note && String(row.note).trim() !== ''
        ? String(row.note).trim()
        : '';
  return raw || '-';
}

/**
 * Last IN activity / last OUT reason per employee within ordered logs (export scope).
 * @param {Array<{employee_code: string, status: string, note_value?: string, note?: string}>} logsAsc
 */
function buildLastInOutHintsByCode(logsAsc) {
  const map = new Map();
  for (const log of logsAsc) {
    const code = log.employee_code;
    if (!map.has(code)) map.set(code, { lastIn: null, lastOut: null });
    const ent = map.get(code);
    const val =
      log.note_value != null && String(log.note_value).trim() !== ''
        ? String(log.note_value).trim()
        : log.note && String(log.note).trim() !== ''
          ? String(log.note).trim()
          : null;
    if (!val) continue;
    if (log.status === 'IN') ent.lastIn = val;
    if (log.status === 'OUT') ent.lastOut = val;
  }
  return map;
}

function enrichPayrollRowsWithScanHints(rows, logsAsc) {
  const hints = buildLastInOutHintsByCode(logsAsc);
  for (const r of rows) {
    const h = hints.get(r.employee_code);
    r.pdf_hint_last_in = h && h.lastIn ? h.lastIn : null;
    r.pdf_hint_last_out = h && h.lastOut ? h.lastOut : null;
  }
}

/** IN row: work label for duration / display; uses note on that event. */
function workActivityLabelFromInRow(inRow) {
  const raw =
    inRow.note_value != null && String(inRow.note_value).trim() !== ''
      ? inRow.note_value
      : inRow.note && String(inRow.note).trim() !== ''
        ? inRow.note
        : '';
  const t = raw ? String(raw).trim() : '';
  return t || '-';
}

/**
 * Same cumulative regular / OT rules as pairSessionsMsForWindow, without window clipping (full wall times).
 * @param {boolean} includeTrailing If false, an open trailing IN is ignored (matches legacy analytics).
 */
function walkCumulativePairSegmentsNoWindow(logsAsc, closeMs, onClose, includeTrailing) {
  /** @type {Map<string, number>} */
  const regularByDay = new Map();
  let pendingMs = null;
  /** @type {object | null} */
  let pendingRow = null;
  let pendingOt = false;

  function clearP() {
    pendingMs = null;
    pendingRow = null;
    pendingOt = false;
  }

  function closeAt(outMs) {
    if (pendingMs === null) return;
    const tin = pendingMs;
    if (outMs <= tin) {
      clearP();
      return;
    }
    const eff = pendingOt ? outMs : closeRegularSegmentEnd(tin, outMs, regularByDay);
    if (eff > tin) onClose(tin, eff, pendingRow, pendingOt);
    clearP();
  }

  for (const row of logsAsc) {
    const st = String(row.status || '').toUpperCase();
    const t = new Date(row.scanned_at).getTime();
    if (Number.isNaN(t)) continue;
    if (st === 'IN') {
      if (!isProductionInRow(row)) continue;
      if (pendingMs !== null) {
        if (!pendingOt) {
          const virtEnd = peekRegularSegmentEnd(pendingMs, t, regularByDay);
          if (virtEnd > pendingMs && virtEnd < t) closeAt(virtEnd);
        }
        if (pendingMs !== null) continue;
      }
      pendingMs = t;
      pendingRow = row;
      const dk = localDateString(new Date(t));
      pendingOt = (regularByDay.get(dk) || 0) >= REGULAR_SHIFT_CAP_MS;
    } else if (st === 'STOP') {
      if (pendingMs !== null) {
        if (t < pendingMs) {
          clearP();
          continue;
        }
        closeAt(t);
      }
    } else if (st === 'OUT') {
      if (pendingMs === null) continue;
      if (t < pendingMs) {
        clearP();
        continue;
      }
      closeAt(t);
    }
  }
  if (includeTrailing && pendingMs !== null) {
    const tin = pendingMs;
    const eff = pendingOt ? closeMs : closeRegularSegmentEnd(tin, closeMs, regularByDay);
    if (eff > tin) onClose(tin, eff, pendingRow, pendingOt);
  }
}

/**
 * IN→OUT pairs; duration attributed to the IN row’s work (note_value). Incomplete pairs ignored.
 * @param {Array<Object>} logsAsc
 * @returns {Array<{ employee_id: number|null, employee_code: string, employee_name: string, activities: Array<{ label: string, hours: number }> }>}
 */
function computeWorkAnalyticsFromLogs(logsAsc) {
  const byCode = new Map();
  for (const log of logsAsc) {
    const code = log.employee_code;
    if (!byCode.has(code)) {
      byCode.set(code, {
        employee_id: log.employee_id != null ? log.employee_id : null,
        employee_code: code,
        employee_name: log.employee_name,
        logs: [],
      });
    }
    byCode.get(code).logs.push(log);
  }
  const out = [];
  const closeAt = Date.now();
  for (const bundle of byCode.values()) {
    const activityMs = new Map();
    bundle.logs.sort((a, b) => {
      const ta = new Date(a.scanned_at).getTime();
      const tb = new Date(b.scanned_at).getTime();
      if (ta !== tb) return ta - tb;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });
    walkCumulativePairSegmentsNoWindow(bundle.logs, closeAt, (tin, tout, inRow) => {
      const label = workActivityLabelFromInRow(inRow);
      const dur = tout - tin;
      if (dur > 0) activityMs.set(label, (activityMs.get(label) || 0) + dur);
    }, false);
    const activities = [...activityMs.entries()]
      .map(([label, ms]) => ({
        label,
        hours: Math.round((ms / 3600000) * 100) / 100,
      }))
      .filter((a) => a.hours > 0)
      .sort((a, b) => b.hours - a.hours || a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
    out.push({
      employee_id: bundle.employee_id,
      employee_code: bundle.employee_code,
      employee_name: bundle.employee_name,
      activities,
    });
  }
  out.sort((a, b) => a.employee_name.localeCompare(b.employee_name, undefined, { sensitivity: 'base' }));
  return out;
}

/** Duration attributed to the tank stamped on each IN row (IN→OUT segments; trailing IN to closeMs). */
function laborMsAttributedByTank(logsAsc, closeMs = Date.now()) {
  const groups = new Map();
  for (const log of logsAsc) {
    const code = log.employee_code;
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push(log);
  }
  const tankMs = new Map();
  for (const [, logs] of groups) {
    logs.sort((a, b) => {
      const ta = new Date(a.scanned_at).getTime();
      const tb = new Date(b.scanned_at).getTime();
      if (ta !== tb) return ta - tb;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });
    walkCumulativePairSegmentsNoWindow(
      logs,
      closeMs,
      (tin, tout, inRow) => {
        if (!isProductionInRow(inRow)) return;
        const tank = normalizeTankNumber(inRow.tank_number || '');
        if (!tank) return;
        const dur = tout - tin;
        if (dur > 0) tankMs.set(tank, (tankMs.get(tank) || 0) + dur);
      },
      true
    );
  }
  return tankMs;
}

function computeTankSummaryFromLogs(logsAsc, closeMs) {
  const closeAt = closeMs != null ? closeMs : Date.now();
  const tankMs = laborMsAttributedByTank(logsAsc, closeAt);
  const map = new Map();
  const byEmp = new Map();
  for (const log of logsAsc) {
    const code = log.employee_code;
    const tank = normalizeTankNumber(log.tank_number || '');
    if (log.status === 'IN') {
      if (tank) byEmp.set(code, tank);
    } else if (log.status === 'OUT' || log.status === 'STOP') {
      byEmp.delete(code);
    }
    if (log.status !== 'IN') continue;
    const resolved = tank || byEmp.get(code);
    if (!resolved) continue;
    if (!map.has(resolved)) map.set(resolved, { workers: new Set(), activities: new Set() });
    const ent = map.get(resolved);
    ent.workers.add(code);
    const label = workActivityLabelFromInRow(log);
    if (label && label !== '-') ent.activities.add(label);
  }
  const out = [];
  for (const [tankNumber, ent] of map.entries()) {
    const ms = tankMs.get(tankNumber) || 0;
    out.push({
      tank_number: tankNumber,
      workers: ent.workers.size,
      total_labor_hours: Math.round((ms / 3600000) * 100) / 100,
      activities: [...ent.activities].slice(0, 4),
    });
  }
  return out.sort((a, b) => a.tank_number.localeCompare(b.tank_number, undefined, { sensitivity: 'base' }));
}

function msToHours2(ms) {
  return Math.round((ms / 3600000) * 100) / 100;
}

/** Tank-scoped labor from scan logs (IN-row tank attribution; same pairing engine as payroll). */
function computeTankLaborReport(tankNumber, logsAsc, employeesByCode, closeMs = Date.now()) {
  const tankNorm = normalizeTankNumber(tankNumber);
  if (!tankNorm) {
    return {
      summary: {
        total_hours: 0,
        regular_hours: 0,
        overtime_hours: 0,
        estimated_pay: 0,
        workers_count: 0,
        last_activity_at: null,
      },
      employeeBreakdown: [],
      activityBreakdown: [],
      sessions: [],
    };
  }

  const groups = new Map();
  for (const log of logsAsc) {
    const code = log.employee_code;
    if (!groups.has(code)) groups.set(code, []);
    groups.get(code).push(log);
  }

  const employeeBreakdown = [];
  const activityAgg = new Map();
  const sessions = [];
  let totalMs = 0;
  let totalRegularMs = 0;
  let totalOtMs = 0;
  let totalPay = 0;
  const workerCodes = new Set();
  let lastActivityMs = null;

  function logHasOutNear(logs, tMs, toleranceMs = 2500) {
    return logs.some((r) => {
      if (String(r.status || '').toUpperCase() !== 'OUT') return false;
      const ot = new Date(r.scanned_at).getTime();
      return !Number.isNaN(ot) && Math.abs(ot - tMs) <= toleranceMs;
    });
  }

  for (const [code, logs] of groups) {
    logs.sort((a, b) => {
      const ta = new Date(a.scanned_at).getTime();
      const tb = new Date(b.scanned_at).getTime();
      if (ta !== tb) return ta - tb;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });
    const normCode = normalizeCode(code);
    const emp = employeesByCode.get(normCode);
    const rateRaw = emp ? Number(emp.hourly_rate) : 20;
    const safeRate = Number.isFinite(rateRaw) && rateRaw >= 0 ? rateRaw : 20;
    let empTotalMs = 0;
    let empRegMs = 0;
    let empOtMs = 0;
    const activityMs = new Map();
    const activitySessionCounts = new Map();

    walkCumulativePairSegmentsNoWindow(
      logs,
      closeMs,
      (tin, tout, inRow, isOt) => {
        if (!isProductionInRow(inRow)) return;
        const segTank = normalizeTankNumber(inRow.tank_number || '');
        if (segTank !== tankNorm) return;
        const dur = tout - tin;
        if (dur <= 0) return;
        empTotalMs += dur;
        if (isOt) empOtMs += dur;
        else empRegMs += dur;
        const label = workActivityLabelFromInRow(inRow);
        activityMs.set(label, (activityMs.get(label) || 0) + dur);
        activitySessionCounts.set(label, (activitySessionCounts.get(label) || 0) + 1);
        const hadOut = logHasOutNear(logs, tout);
        const autoEnded = !hadOut && !isOt;
        sessions.push({
          employee_code: code,
          employee_name: inRow.employee_name || code,
          activity: label,
          area_name: inRow.area_name != null ? String(inRow.area_name) : null,
          in_time: new Date(tin).toISOString(),
          out_time: new Date(tout).toISOString(),
          duration_hours: msToHours2(dur),
          session_type: isOt ? 'OVERTIME' : 'REGULAR',
          auto_ended: autoEnded,
        });
        workerCodes.add(code);
        if (lastActivityMs === null || tout > lastActivityMs) lastActivityMs = tout;
      },
      true
    );

    if (empTotalMs <= 0) continue;
    totalMs += empTotalMs;
    totalRegularMs += empRegMs;
    totalOtMs += empOtMs;
    const regH = msToHours2(empRegMs);
    const otH = msToHours2(empOtMs);
    const totalH = msToHours2(empTotalMs);
    const pay = roundMoney2(regH * safeRate + otH * safeRate * 1.5);
    totalPay += pay;
    const activities = [...activityMs.entries()]
      .map(([name, ms]) => ({ name, hours: msToHours2(ms) }))
      .sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    employeeBreakdown.push({
      employee_code: code,
      employee_name: emp ? emp.name : logs[0].employee_name || code,
      total_hours: totalH,
      regular_hours: regH,
      overtime_hours: otH,
      estimated_pay: pay,
      activities_performed: activities.map((a) => a.name),
    });
    for (const [name, ms] of activityMs) {
      const prev = activityAgg.get(name) || { total_ms: 0, session_count: 0 };
      prev.total_ms += ms;
      prev.session_count += activitySessionCounts.get(name) || 0;
      activityAgg.set(name, prev);
    }
  }

  const activityBreakdown = [...activityAgg.entries()]
    .map(([activity_name, v]) => ({
      activity_name,
      total_hours: msToHours2(v.total_ms),
      session_count: v.session_count,
    }))
    .sort(
      (a, b) =>
        b.total_hours - a.total_hours ||
        a.activity_name.localeCompare(b.activity_name, undefined, { sensitivity: 'base' })
    );

  employeeBreakdown.sort((a, b) =>
    a.employee_name.localeCompare(b.employee_name, undefined, { sensitivity: 'base' })
  );
  sessions.sort((a, b) => {
    const ta = new Date(a.in_time).getTime();
    const tb = new Date(b.in_time).getTime();
    return tb - ta;
  });

  return {
    summary: {
      total_hours: msToHours2(totalMs),
      regular_hours: msToHours2(totalRegularMs),
      overtime_hours: msToHours2(totalOtMs),
      estimated_pay: roundMoney2(totalPay),
      workers_count: workerCodes.size,
      last_activity_at: lastActivityMs != null ? new Date(lastActivityMs).toISOString() : null,
    },
    employeeBreakdown,
    activityBreakdown,
    sessions,
  };
}

async function fetchTankLaborLogs(tankNumber) {
  const tankNorm = normalizeTankNumber(tankNumber);
  if (!tankNorm) return [];
  const codesRes = await pool.query(
    `SELECT DISTINCT employee_code FROM scan_logs
     WHERE UPPER(TRIM(COALESCE(tank_number, ''))) = $1`,
    [tankNorm]
  );
  const codes = codesRes.rows.map((r) => r.employee_code).filter(Boolean);
  if (!codes.length) return [];
  const logRes = await pool.query(
    `SELECT id, employee_id, employee_code, employee_name, status, scanned_at, note, note_category, note_value,
            tank_number, station_name, area_name, kiosk_user
     FROM scan_logs
     WHERE employee_code = ANY($1::text[])
     ORDER BY scanned_at ASC, id ASC`,
    [codes]
  );
  return logRes.rows;
}

/**
 * @param {Array<Object>} logsAsc
 */
function groupLogsByEmployeeTimeline(logsAsc) {
  const map = new Map();
  for (const log of logsAsc) {
    const code = log.employee_code;
    if (!map.has(code)) {
      map.set(code, {
        employee_id: log.employee_id != null ? log.employee_id : null,
        employee_code: code,
        employee_name: log.employee_name,
        logs: [],
      });
    }
    map.get(code).logs.push(log);
  }
  return [...map.values()].sort((a, b) =>
    a.employee_name.localeCompare(b.employee_name, undefined, { sensitivity: 'base' })
  );
}

function exportPdfTimeColumnShowsDate(payroll) {
  const meta = payroll.meta || {};
  if (meta.scope === 'today') return false;
  if (meta.scope === 'range' && payroll.range_start && payroll.range_end && payroll.range_start === payroll.range_end) {
    return false;
  }
  return true;
}

function formatPdfScanLineTime(iso, withDate) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const hm = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  if (!withDate) return hm;
  const md = d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  return md;
}

function parseHourlyRate(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 20;
  return Math.round(n * 100) / 100;
}

async function seedIfEmpty() {
  const { rows } = await pool.query('SELECT COUNT(*)::int AS c FROM employees');
  if (rows[0].c > 0) return;

  const ts = nowIso();
  const seeds = [
    ['EMP001', 'John Carter'],
    ['EMP002', 'Mike Davis'],
    ['EMP003', 'Alex Turner'],
    ['EMP004', 'David Brooks'],
    ['EMP005', 'Chris Miller'],
    ['EMP006', 'Ethan Scott'],
  ];
  for (const [code, name] of seeds) {
    await pool.query(
      `INSERT INTO employees (code, name, is_active, hourly_rate, created_at, updated_at)
       VALUES ($1, $2, 1, 20, $3::timestamptz, $4::timestamptz)`,
      [code, name, ts, ts]
    );
  }
}

async function seedDefaultUsers() {
  const ts = nowIso();
  const seeds = [
    {
      username: 'manager',
      password_hash: hashPassword(DEFAULT_USER_PASSWORDS.manager),
      pin_hash: null,
      role: ROLE.MANAGER,
      station_name: 'Office Manager',
      area_name: 'Office',
      created_at: ts,
      updated_at: ts,
    },
    {
      username: 'owner',
      password_hash: hashPassword(DEFAULT_USER_PASSWORDS.owner),
      pin_hash: null,
      role: ROLE.MANAGER,
      station_name: 'Backup Owner Account',
      area_name: 'Office',
      created_at: ts,
      updated_at: ts,
    },
    {
      username: 'qa_qc',
      password_hash: hashPassword(DEFAULT_USER_PASSWORDS.qa_qc),
      pin_hash: null,
      role: ROLE.QA_QC,
      station_name: 'QA/QC Station',
      area_name: 'QA/QC',
      created_at: ts,
      updated_at: ts,
    },
    ...KIOSK_AREA_PROFILES.map((p) => ({
      username: p.username,
      password_hash: hashPassword(DEFAULT_USER_PASSWORDS[p.passwordKey]),
      pin_hash: hashPassword(DEFAULT_KIOSK_PINS[p.pinKey]),
      role: ROLE.KIOSK,
      station_name: p.station_name,
      area_name: p.area_name,
      created_at: ts,
      updated_at: ts,
    })),
  ];
  for (const u of seeds) {
    await pool.query(
      `INSERT INTO users (username, password_hash, pin_hash, role, station_name, area_name, is_active, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 1, $7::timestamptz, $8::timestamptz)
       ON CONFLICT (username) DO NOTHING`,
      [
        u.username,
        u.password_hash,
        u.pin_hash,
        u.role,
        u.station_name,
        u.area_name,
        u.created_at,
        u.updated_at,
      ]
    );
  }
}

/** Existing DBs: refresh kiosk area labels and ensure Shipping kiosk account exists. */
async function ensureKioskAreaProfiles() {
  const ts = nowIso();
  for (const p of KIOSK_AREA_PROFILES) {
    await pool.query(
      `INSERT INTO users (username, password_hash, pin_hash, role, station_name, area_name, is_active, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 1, $7::timestamptz, $8::timestamptz)
       ON CONFLICT (username) DO NOTHING`,
      [
        p.username,
        hashPassword(DEFAULT_USER_PASSWORDS[p.passwordKey]),
        hashPassword(DEFAULT_KIOSK_PINS[p.pinKey]),
        ROLE.KIOSK,
        p.station_name,
        p.area_name,
        ts,
        ts,
      ]
    );
    await pool.query(
      `UPDATE users SET area_name = $1, station_name = $2, updated_at = $3::timestamptz
       WHERE username = $4 AND role = $5`,
      [p.area_name, p.station_name, ts, p.username, ROLE.KIOSK]
    );
  }
}

/** Existing databases: fill pin_hash only when missing (does not overwrite manager-set PINs). */
async function ensureKioskDefaultPins() {
  const ts = nowIso();
  for (const [uname, pin] of Object.entries(DEFAULT_KIOSK_PINS)) {
    await pool.query(
      `UPDATE users SET pin_hash = $1, updated_at = $2::timestamptz
       WHERE username = $3 AND (pin_hash IS NULL OR TRIM(COALESCE(pin_hash, '')) = '')`,
      [hashPassword(pin), ts, uname]
    );
  }
}

/** Idempotent seed of canonical winding machines + starter team (empty Neon). */
async function seedWindingDefaults() {
  const ts = nowIso();
  for (const m of WINDING_MACHINES) {
    await pool.query(
      `INSERT INTO machines (name, code, barcode, kiosk_slug, sort_order, active, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 1, $6::timestamptz, $7::timestamptz)
       ON CONFLICT (code) DO NOTHING`,
      [m.areaName, m.code, m.barcode, m.kioskSlug, m.sortOrder, ts, ts]
    );
  }
  await pool.query(
    `INSERT INTO teams (name, barcode, active, created_at, updated_at)
     VALUES ($1, $2, 1, $3::timestamptz, $4::timestamptz)
     ON CONFLICT (barcode) DO NOTHING`,
    ['Winder 1', 'TEAM-WINDER-1', ts, ts]
  );
}

async function isCoreSeedPresent() {
  try {
    const users = await pool.query(`SELECT 1 FROM users WHERE username = 'manager' LIMIT 1`);
    const machines = await pool.query(`SELECT 1 FROM machines WHERE code = 'WM-01' LIMIT 1`);
    return users.rows.length > 0 && machines.rows.length > 0;
  } catch {
    return false;
  }
}

async function runSeedIfNeeded() {
  const already = await isCoreSeedPresent();
  if (already) {
    // Fill missing PIN hashes only — never rewrite profiles every request.
    await ensureKioskDefaultPins();
    await ensureMachineKioskPins();
    return { skipped: true };
  }
  await seedIfEmpty();
  await seedDefaultUsers();
  await ensureKioskAreaProfiles();
  await ensureKioskDefaultPins();
  await seedWindingDefaults();
  await ensureMachineKioskPins();
  return { skipped: false };
}

const DB_INIT_TIMEOUT_MS = Number(process.env.DB_INIT_TIMEOUT_MS) > 0 ? Number(process.env.DB_INIT_TIMEOUT_MS) : 25000;

async function initializeDatabase() {
  console.log('[db-init] starting');
  await withTimeout(runPostgresSchema(), DB_INIT_TIMEOUT_MS, 'schema init');
  console.log('[db-init] schema complete');
  await withTimeout(
    withDbRetry(runSeedIfNeeded, { label: 'seed', maxAttempts: 2, delayMs: 800 }),
    DB_INIT_TIMEOUT_MS,
    'seed'
  );
  console.log('[db-init] seed complete');
  console.log('[db-init] ready');
}

/** Process-level singleton so concurrent Vercel requests share one init promise. */
function ensureDatabaseReady() {
  const g = globalThis;
  if (g.__factoryScanDbInitPromise) return g.__factoryScanDbInitPromise;
  g.__factoryScanDbInitPromise = initializeDatabase().catch((err) => {
    g.__factoryScanDbInitPromise = null;
    console.error('[db-init] failed:', err && err.message ? err.message : err);
    if (!process.env.VERCEL) {
      console.error('\n' + formatDbError(err) + '\n');
      process.exit(1);
    }
    throw err;
  });
  return g.__factoryScanDbInitPromise;
}

const dbReady = ensureDatabaseReady();

async function getEmployeeByCode(code) {
  const n = normalizeCode(code);
  if (!n) return null;
  const { rows } = await pool.query(
    `SELECT id, code, name, is_active, hourly_rate, created_at, updated_at
     FROM employees
     WHERE REPLACE(UPPER(TRIM(COALESCE(code, ''))), ' ', '') = $1`,
    [n]
  );
  return rows[0] || null;
}

async function getUserByUsername(username) {
  const u = String(username || '').trim().toLowerCase();
  if (!u) return null;
  const { rows } = await pool.query(
    `SELECT id, username, password_hash, pin_hash, role, station_name, area_name, is_active
     FROM users WHERE LOWER(TRIM(username)) = $1 LIMIT 1`,
    [u]
  );
  return rows[0] || null;
}

async function getTankByNumber(tankNumber) {
  const { rows } = await pool.query(
    `SELECT ${TANK_SELECT_COLUMNS} FROM tanks WHERE tank_number = $1`,
    [tankNumber]
  );
  return rows[0] || null;
}

/** Production must never auto-create tanks. Manager Add Tank is the only create path. */
const TANK_NOT_FOUND_MESSAGE = 'Tank not found. Please contact your supervisor.';

async function validateTankExists(rawTankNumber) {
  const tankNumber = normalizeTankNumber(rawTankNumber);
  if (!tankNumber) return null;
  return getTankByNumber(tankNumber);
}

function isTankDeleted(row) {
  return !!(row && row.deleted_at != null && row.deleted_at !== '');
}

function tankNotDeletedClause(alias) {
  const p = alias ? `${alias}.` : '';
  return `${p}deleted_at IS NULL`;
}

function tankInTrashClause(alias) {
  const p = alias ? `${alias}.` : '';
  return `${p}deleted_at IS NOT NULL`;
}

function tankProductionBlockBody(tankRow) {
  if (!tankRow) return tankNotFoundBody();
  if (isTankDeleted(tankRow)) {
    return {
      ok: false,
      error: 'tank_in_trash',
      message: `Tank ${tankRow.tank_number} is in Trash and cannot be used. Contact a manager.`,
    };
  }
  if (normalizeTankStatus(tankRow.status) === 'archived') {
    return {
      ok: false,
      error: 'tank_archived',
      message: 'This tank is completed. Restore it in Tank Management before resuming work.',
    };
  }
  if (normalizeTankStatus(tankRow.status) === 'dome_installed') {
    return {
      ok: false,
      error: 'dome_installed_waiting',
      tank_number: tankRow.tank_number,
      message: `Tank ${tankRow.tank_number} — Dome Installed. Waiting for the next Fabrication phase.`,
    };
  }
  const fabBlock = tankFabRestartBlockBody(tankRow);
  if (fabBlock) return fabBlock;
  return null;
}

function managerAuditName(req) {
  const auth = currentManagerFromSession(req);
  return auth && auth.username ? String(auth.username) : 'manager';
}

async function writeTankAdminAudit(client, { action, tankId, tankNumber, performedBy, reason, previousStatus, details }) {
  await client.query(
    `INSERT INTO tank_admin_audit (action, tank_id, tank_number, performed_by, performed_at, reason, previous_status, details)
     VALUES ($1, $2, $3, $4, NOW(), $5, $6, $7::jsonb)`,
    [
      action,
      tankId != null ? Number(tankId) : null,
      String(tankNumber),
      String(performedBy),
      reason != null && String(reason).trim() !== '' ? String(reason).trim().slice(0, 500) : null,
      previousStatus != null ? String(previousStatus) : null,
      details != null ? JSON.stringify(details) : null,
    ]
  );
}

async function getTankTrashBlockers(tankId) {
  const tid = Number(tankId);
  if (!Number.isInteger(tid) || tid <= 0) return { blocked: true, reasons: ['invalid tank'] };
  const reasons = [];
  const { rows: running } = await pool.query(
    `SELECT 1 FROM machine_sessions WHERE tank_id = $1 AND status = 'running' LIMIT 1`,
    [tid]
  );
  if (running.length) reasons.push('running phase');
  const { rows: openSessions } = await pool.query(
    `SELECT 1 FROM machine_sessions WHERE tank_id = $1 AND status IN ('running', 'stopped') LIMIT 1`,
    [tid]
  );
  if (openSessions.length) reasons.push('active piece session');
  const { rows: openAlerts } = await pool.query(
    `SELECT 1 FROM alert_events WHERE tank_id = $1 AND status = 'open' LIMIT 1`,
    [tid]
  );
  if (openAlerts.length) reasons.push('open QA/QC');
  const { rows: openDowntime } = await pool.query(
    `SELECT 1 FROM downtime_intervals WHERE tank_id = $1 AND ended_at IS NULL LIMIT 1`,
    [tid]
  );
  if (openDowntime.length) reasons.push('active downtime');
  // Only treat WIP as active when the tank is paused (End Shift). Stale wip_* on
  // active/waiting/archived tanks must not block Trash — those fields are cleared on trash.
  const { rows: wipRows } = await pool.query(
    `SELECT 1 FROM tanks
     WHERE id = $1
       AND LOWER(TRIM(COALESCE(status, ''))) = 'paused'
       AND (wip_team_id IS NOT NULL OR wip_machine_id IS NOT NULL)
     LIMIT 1`,
    [tid]
  );
  if (wipRows.length) reasons.push('active team/winder assignment (paused End Shift WIP)');
  const { rows: machineRows } = await pool.query(
    `SELECT 1 FROM machines WHERE active_tank_id = $1 LIMIT 1`,
    [tid]
  );
  if (machineRows.length) reasons.push('active winder assignment');
  return { blocked: reasons.length > 0, reasons };
}

async function tankHasProductionHistory(tankId) {
  return phase1.tankHasProductionActivity(tankId);
}

async function permanentlyDeleteTank(client, tankId, auditMeta) {
  const tid = Number(tankId);
  const tankRes = await client.query(
    `SELECT id, tank_number, status, deleted_at FROM tanks WHERE id = $1`,
    [tid]
  );
  if (!tankRes.rows.length) return { ok: false, error: 'not_found' };
  const tank = tankRes.rows[0];
  if (!isTankDeleted(tank)) {
    return { ok: false, error: 'not_in_trash', message: 'Tank must be in Trash before permanent deletion.' };
  }

  await writeTankAdminAudit(client, {
    action: 'permanent_delete',
    tankId: tid,
    tankNumber: tank.tank_number,
    performedBy: auditMeta.performedBy,
    reason: auditMeta.reason || null,
    previousStatus: tank.status,
    details: { tank_id: tid, tank_number: tank.tank_number },
  });

  const { permanentlyDeleteTankOwnedRows } = require('./scripts/permanent-delete-tank');
  await permanentlyDeleteTankOwnedRows(client, tid);
  return { ok: true, tank_number: tank.tank_number };
}

async function getTrashTankCount() {
  const { rows } = await pool.query(`SELECT COUNT(*)::int AS n FROM tanks WHERE deleted_at IS NOT NULL`);
  return Number(rows[0] && rows[0].n) || 0;
}

async function assertTankTrashSchemaReady() {
  const client = await pool.connect();
  try {
    await ensureTankTrashSchema(client);
  } finally {
    client.release();
  }
}

function formatTankTrashServerError(err) {
  const msg = err && err.message ? String(err.message) : 'Unknown error';
  if (/column .* does not exist|tank_admin_audit|trash columns missing/i.test(msg)) {
    return 'Trash is not available because the database schema is not fully migrated. Restart the server to run migrations, then try again.';
  }
  return `Could not move tank to Trash. ${msg}`;
}

async function findTankNumberConflict(tankNumber) {
  const { rows } = await pool.query(
    `SELECT id, tank_number, deleted_at FROM tanks WHERE tank_number = $1 LIMIT 1`,
    [tankNumber]
  );
  return rows[0] || null;
}

function tankNotFoundBody() {
  return { ok: false, error: 'tank_not_found', message: TANK_NOT_FOUND_MESSAGE };
}

function hoursRoundMode() {
  const m = String(process.env.PAYROLL_ROUND_HOURS || 'nearest').toLowerCase();
  return m === 'floor' ? 'floor' : 'nearest';
}

function roundWorkedHours(decimalHours) {
  const mode = hoursRoundMode();
  if (!Number.isFinite(decimalHours) || decimalHours < 0) return 0;
  if (mode === 'floor') return Math.floor(decimalHours + 1e-9);
  return Math.round(decimalHours);
}

function roundMoney2(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 100) / 100;
}

function roundHours2(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 100) / 100;
}

/** Ms overlap of intervals [a0,a1] and [b0,b1] (inclusive bounds). */
function intervalOverlapMs(a0, a1, b0, b1) {
  const s = Math.max(a0, b0);
  const e = Math.min(a1, b1);
  return Math.max(0, e - s);
}

/** Max regular (non-explicit-OT) hours per local calendar day. */
const REGULAR_SHIFT_CAP_MS = 8 * 60 * 60 * 1000;

/** Upper bound when peeking virtual regular-shift end for open sessions. */
const REGULAR_PAIRING_PEEK_MS = 48 * 60 * 60 * 1000;

function localDayAfterStartMs(tMs) {
  const d = new Date(tMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime();
}

function cloneRegularByDayMap(regularByDay) {
  return new Map(regularByDay);
}

/**
 * Advance from tin toward tout, crediting regular time against each local calendar day (max 8h/day).
 * Mutates regularByDay (keys yyyy-mm-dd local). Returns effective segment end (<= tout).
 */
function closeRegularSegmentEnd(tin, tout, regularByDay) {
  if (!(Number.isFinite(tin) && Number.isFinite(tout)) || tout <= tin) return tin;
  let cur = tin;
  while (cur < tout) {
    const dayKey = localDateString(new Date(cur));
    const used = regularByDay.get(dayKey) || 0;
    const remDay = Math.max(0, REGULAR_SHIFT_CAP_MS - used);
    if (remDay === 0) break;
    const dayEndNext = localDayAfterStartMs(cur);
    const chunkEnd = Math.min(tout, dayEndNext);
    const chunkLen = chunkEnd - cur;
    const take = Math.min(chunkLen, remDay);
    cur += take;
    regularByDay.set(dayKey, used + take);
    if (take < chunkLen) break;
    if (cur >= tout) break;
  }
  return cur;
}

function peekRegularSegmentEnd(tin, tout, regularByDay) {
  return closeRegularSegmentEnd(tin, tout, cloneRegularByDayMap(regularByDay));
}

/**
 * Pair IN→OUT chronologically; ignore duplicate IN while pending (unless cumulative 8h regular forces a virtual OUT before the next IN).
 * Unmatched trailing IN closes to closeMs (open session). Optionally clip all segments to a local-day window.
 *
 * Regular hours: cumulative max 8h per local calendar day across all completed segments; an open regular session
 * ends virtually when the day’s remaining regular budget is exhausted. Overtime only after an IN when that day’s
 * regular bucket is already full (explicit OT IN).
 */
function pairSessionsMsForWindow(logsAsc, opts) {
  const closeMs = opts.closeMs;
  const windowStartMs = opts.windowStartMs;
  const windowEndMs = opts.windowEndMs;
  const isToday = !!opts.isToday;
  const carry = opts.carryPendingIn;

  /** @type {Map<string, number>} */
  const regularByDay = new Map();

  let pendingInMs = null;
  /** @type {object | null} */
  let pendingInRow = null;
  let pendingSessionNum = 0;
  let sessionSeq = 0;
  let pendingIsOvertime = false;

  if (carry && String(carry.status || '').toUpperCase() === 'IN') {
    const t0 = new Date(carry.scanned_at).getTime();
    if (!Number.isNaN(t0)) {
      pendingInMs = t0;
      pendingInRow = carry;
      sessionSeq = 1;
      pendingSessionNum = 1;
      const dk = localDateString(new Date(t0));
      pendingIsOvertime = (regularByDay.get(dk) || 0) >= REGULAR_SHIFT_CAP_MS;
    }
  }

  let totalMs = 0;
  /** @type {Array<{ in: string, out: string, duration_ms: number }>} */
  const sessions = [];

  function addSegment(inMs, outMs) {
    const ms = intervalOverlapMs(inMs, outMs, windowStartMs, windowEndMs);
    if (ms <= 0) return;
    totalMs += ms;
    sessions.push({
      in: new Date(inMs).toISOString(),
      out: new Date(outMs).toISOString(),
      duration_ms: ms,
    });
  }

  function clearPending() {
    pendingInMs = null;
    pendingInRow = null;
    pendingSessionNum = 0;
    pendingIsOvertime = false;
  }

  function closePendingAtOutMs(outMs) {
    if (pendingInMs === null) return;
    const tin = pendingInMs;
    if (outMs <= tin) {
      clearPending();
      return;
    }
    const effOutMs = pendingIsOvertime ? outMs : closeRegularSegmentEnd(tin, outMs, regularByDay);
    addSegment(tin, effOutMs);
    clearPending();
  }

  for (const row of logsAsc) {
    const st = String(row.status || '').toUpperCase();
    const t = new Date(row.scanned_at).getTime();
    if (Number.isNaN(t)) continue;
    if (st === 'IN') {
      if (pendingInMs !== null) {
        if (!pendingIsOvertime) {
          const virtEnd = peekRegularSegmentEnd(pendingInMs, t, regularByDay);
          if (virtEnd > pendingInMs && virtEnd < t) {
            closePendingAtOutMs(virtEnd);
          }
        }
        if (pendingInMs !== null) continue;
      }
      pendingInMs = t;
      pendingInRow = row;
      sessionSeq += 1;
      pendingSessionNum = sessionSeq;
      const dk = localDateString(new Date(t));
      pendingIsOvertime = (regularByDay.get(dk) || 0) >= REGULAR_SHIFT_CAP_MS;
    } else if (st === 'STOP') {
      if (pendingInMs !== null) {
        if (t < pendingInMs) {
          clearPending();
          continue;
        }
        closePendingAtOutMs(t);
      }
    } else if (st === 'OUT') {
      if (pendingInMs === null) continue;
      if (t < pendingInMs) {
        clearPending();
        continue;
      }
      closePendingAtOutMs(t);
    }
  }

  let currentlyWorking = false;
  let currentSessionStart = null;
  let regularAutoEnded = false;
  /** @type {number | null} */
  let pendingRegularCapEndMs = null;

  if (pendingInMs !== null) {
    currentSessionStart = new Date(pendingInMs).toISOString();
    if (!pendingIsOvertime) {
      pendingRegularCapEndMs = peekRegularSegmentEnd(
        pendingInMs,
        pendingInMs + REGULAR_PAIRING_PEEK_MS,
        regularByDay
      );
    }
    const effCloseMs = pendingIsOvertime ? closeMs : closeRegularSegmentEnd(pendingInMs, closeMs, regularByDay);
    addSegment(pendingInMs, effCloseMs);
    if (!pendingIsOvertime && pendingRegularCapEndMs != null) {
      currentlyWorking = isToday && closeMs < pendingRegularCapEndMs;
      regularAutoEnded = isToday && closeMs >= pendingRegularCapEndMs && pendingRegularCapEndMs > pendingInMs;
    } else {
      currentlyWorking = isToday;
      regularAutoEnded = false;
    }
  }

  return {
    totalMs,
    sessions,
    currentlyWorking,
    currentSessionStart,
    pendingInSourceRow: pendingInRow,
    pendingSessionNum: pendingInMs !== null ? pendingSessionNum : 0,
    pendingOvertimeSession: pendingInMs !== null && pendingIsOvertime,
    pendingRegularCapEndMs,
    regularAutoEnded,
  };
}

/**
 * @param {Array<{status:string, scanned_at:string}>} logsAsc
 * @param {{ closeMs: number, windowStartMs: number, windowEndMs: number, isToday?: boolean, carryPendingIn?: object|null }} opts
 */
function workedMsFromPairedLogs(logsAsc, opts) {
  return pairSessionsMsForWindow(logsAsc, opts).totalMs;
}

/** Pair one employee's logs for the local calendar day `dayBounds` (same rules as payroll / kiosk). */
function pairEmployeeLogsForLocalDay(logsAsc, employeeId, carryMap, dayBounds, closeMs) {
  const ws = new Date(dayBounds.startIso).getTime();
  const we = new Date(dayBounds.endIso).getTime();
  const eid = Number(employeeId);
  const carry = Number.isInteger(eid) && eid > 0 ? carryMap.get(eid) || null : null;
  return pairSessionsMsForWindow(logsAsc, {
    closeMs,
    windowStartMs: ws,
    windowEndMs: we,
    isToday: true,
    carryPendingIn: carry && String(carry.status || '').toUpperCase() === 'IN' ? carry : null,
  });
}

/** Backward-compatible: same calendar day as logs, close at now or end-of-window; no carry. */
function workedMsFromLogsAsc(logsAsc, nowMs = Date.now()) {
  if (!logsAsc || !logsAsc.length) return 0;
  let winStart = Infinity;
  let winEnd = -Infinity;
  for (const row of logsAsc) {
    const t = new Date(row.scanned_at).getTime();
    if (!Number.isNaN(t)) {
      winStart = Math.min(winStart, t);
      winEnd = Math.max(winEnd, t);
    }
  }
  if (!Number.isFinite(winStart)) return 0;
  const dayKey = localDateString(new Date(winStart));
  const b = startEndOfLocalDay(dayKey);
  if (!b) return 0;
  const windowStartMs = new Date(b.startIso).getTime();
  const windowEndMs = new Date(b.endIso).getTime();
  const todayKey = localDateString();
  const isToday = dayKey === todayKey;
  const closeMs = isToday ? nowMs : windowEndMs;
  return workedMsFromPairedLogs(logsAsc, {
    closeMs,
    windowStartMs,
    windowEndMs,
    isToday,
    carryPendingIn: null,
  });
}

const SCAN_DEBOUNCE_MS = Math.min(Math.max(Number(process.env.SCAN_DEBOUNCE_MS) || 2500, 500), 10000);

async function fetchCarryInBeforeDay(startIso) {
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (employee_id) employee_id, status, scanned_at, id, tank_number
     FROM scan_logs
     WHERE employee_id IS NOT NULL AND scanned_at < $1::timestamptz
     ORDER BY employee_id, scanned_at DESC, id DESC`,
    [startIso]
  );
  /** @type {Map<number, { status: string, scanned_at: string }>} */
  const map = new Map();
  for (const r of rows) {
    const id = Number(r.employee_id);
    if (Number.isInteger(id) && id > 0) map.set(id, r);
  }
  return map;
}

/**
 * Reusable daily hours for one employee (local calendar date).
 * @param {number} employeeId
 * @param {string} yyyyMmDd
 */
async function computeDailyHours(employeeId, yyyyMmDd) {
  const id = Number(employeeId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const bounds = startEndOfLocalDay(yyyyMmDd);
  if (!bounds) return null;
  const todayKey = localDateString();
  const isToday = yyyyMmDd === todayKey;
  const windowStartMs = new Date(bounds.startIso).getTime();
  const windowEndMs = new Date(bounds.endIso).getTime();
  const closeMs = isToday ? Date.now() : windowEndMs;

  const carryRes = await pool.query(
    `SELECT status, scanned_at FROM scan_logs WHERE employee_id = $1 AND scanned_at < $2::timestamptz ORDER BY scanned_at DESC, id DESC LIMIT 1`,
    [id, bounds.startIso]
  );
  const carryRow = carryRes.rows[0] || null;

  const logsRes = await pool.query(
    `SELECT status, scanned_at FROM scan_logs
     WHERE employee_id = $1 AND scanned_at >= $2::timestamptz AND scanned_at <= $3::timestamptz
     ORDER BY scanned_at ASC, id ASC`,
    [id, bounds.startIso, bounds.endIso]
  );

  const paired = pairSessionsMsForWindow(logsRes.rows, {
    closeMs,
    windowStartMs,
    windowEndMs,
    isToday,
    carryPendingIn: carryRow && String(carryRow.status || '').toUpperCase() === 'IN' ? carryRow : null,
  });

  const totalHours = roundHours2(paired.totalMs / 3600000);
  return {
    date: yyyyMmDd,
    employee_id: id,
    totalHours,
    total_ms: paired.totalMs,
    sessions: paired.sessions.map((s) => ({
      in: s.in,
      out: s.out,
      duration: roundHours2(s.duration_ms / 3600000),
      duration_ms: s.duration_ms,
    })),
    currentlyWorking: isToday && paired.currentlyWorking,
    currentSessionStart: isToday && paired.currentlyWorking ? paired.currentSessionStart : null,
    pendingRegularCapEndMs: isToday ? paired.pendingRegularCapEndMs : null,
    pendingOvertimeSession: isToday ? paired.pendingOvertimeSession : false,
  };
}

/**
 * Worked hours per employee for a local-time window (carry before window start; close open IN at closeMs).
 * @param {{ startIso: string, endIso: string }} bounds
 * @param {number} closeMs
 * @returns {Promise<Map<number, number>>}
 */
async function buildWorkedHoursMapForWindow(bounds, closeMs) {
  const carryMap = await fetchCarryInBeforeDay(bounds.startIso);
  const logRes = await pool.query(
    `SELECT employee_id, employee_code, status, scanned_at, id, tank_number, note_value, note FROM scan_logs
     WHERE scanned_at >= $1::timestamptz AND scanned_at <= $2::timestamptz
     ORDER BY scanned_at ASC, id ASC`,
    [bounds.startIso, bounds.endIso]
  );
  const emRes = await pool.query(`SELECT id, code FROM employees`);
  const byId = new Map();
  for (const e of emRes.rows) {
    const eid = Number(e.id);
    if (Number.isInteger(eid) && eid > 0) byId.set(eid, []);
  }
  for (const row of logRes.rows) {
    const eid = row.employee_id != null ? Number(row.employee_id) : null;
    if (eid && byId.has(eid)) byId.get(eid).push(row);
    else {
      const emp = emRes.rows.find((x) => normalizeCode(x.code) === normalizeCode(row.employee_code));
      if (emp) {
        const mappedId = Number(emp.id);
        if (byId.has(mappedId)) byId.get(mappedId).push(row);
      }
    }
  }
  const ws = new Date(bounds.startIso).getTime();
  const we = new Date(bounds.endIso).getTime();
  const spanIncludesNow = Date.now() >= ws && Date.now() <= we;
  /** @type {Map<number, number>} */
  const out = new Map();
  for (const e of emRes.rows) {
    const eid = Number(e.id);
    const list = byId.get(eid) || [];
    const carry = carryMap.get(eid);
    const paired = pairSessionsMsForWindow(list, {
      closeMs,
      windowStartMs: ws,
      windowEndMs: we,
      isToday: spanIncludesNow,
      carryPendingIn: carry && String(carry.status || '').toUpperCase() === 'IN' ? carry : null,
    });
    out.set(eid, roundHours2(paired.totalMs / 3600000));
  }
  return out;
}

async function getLatestLogForEmployeeCode(code) {
  const n = normalizeCode(code);
  if (!n) return null;
  const { rows } = await pool.query(
    `SELECT id, status, scanned_at, employee_code, employee_name
     FROM scan_logs
     WHERE REPLACE(UPPER(TRIM(COALESCE(employee_code, ''))), ' ', '') = $1
     ORDER BY scanned_at DESC, id DESC
     LIMIT 1`,
    [n]
  );
  return rows[0] || null;
}

function recentDuplicateScan(latestRow, nowMs = Date.now()) {
  if (!latestRow || !latestRow.scanned_at) return false;
  const t = new Date(latestRow.scanned_at).getTime();
  if (Number.isNaN(t)) return false;
  return nowMs - t >= 0 && nowMs - t <= SCAN_DEBOUNCE_MS;
}

function isAllEmployeesParam(raw) {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase();
  return !s || s === 'all';
}

/** @param {{ scope: string, start?: string, end?: string, employee?: string }} q */
async function queryScanLogsForExport(q) {
  const scope = String(q.scope || '').toLowerCase();
  let sql = `SELECT id, employee_id, employee_code, employee_name, status, scanned_at, note, note_category, note_value, tank_number, station_name, area_name, kiosk_user FROM scan_logs WHERE 1=1`;
  const params = [];
  let p = 1;

  if (scope === 'today') {
    const day = localDateString();
    const b = startEndOfLocalDay(day);
    if (!b) return [];
    sql += ` AND scanned_at >= $${p} AND scanned_at <= $${p + 1}`;
    params.push(b.startIso, b.endIso);
    p += 2;
  } else if (scope === 'range') {
    const sb = startEndOfLocalDay(q.start || '');
    const eb = startEndOfLocalDay(q.end || '');
    if (!sb || !eb) return [];
    sql += ` AND scanned_at >= $${p} AND scanned_at <= $${p + 1}`;
    params.push(sb.startIso, eb.endIso);
    p += 2;
  }

  if (!isAllEmployeesParam(q.employee)) {
    sql += ` AND employee_code = $${p}`;
    params.push(normalizeCode(q.employee));
    p += 1;
  }

  sql += ` ORDER BY scanned_at ASC, id ASC`;
  const { rows } = await pool.query(sql, params);
  return rows;
}

function exportSpanBounds(scope, startStr, endStr, logsAll) {
  if (scope === 'today') {
    const day = localDateString();
    const b = startEndOfLocalDay(day);
    if (!b) return null;
    return { startIso: b.startIso, endIso: b.endIso };
  }
  if (scope === 'range') {
    const sb = startEndOfLocalDay(startStr || '');
    const eb = startEndOfLocalDay(endStr || '');
    if (!sb || !eb) return null;
    return { startIso: sb.startIso, endIso: eb.endIso };
  }
  if (!logsAll || !logsAll.length) {
    const b = startEndOfLocalDay(localDateString());
    return b ? { startIso: b.startIso, endIso: b.endIso } : null;
  }
  let minT = Infinity;
  let maxT = -Infinity;
  for (const l of logsAll) {
    const t = new Date(l.scanned_at).getTime();
    if (!Number.isNaN(t)) {
      minT = Math.min(minT, t);
      maxT = Math.max(maxT, t);
    }
  }
  if (!Number.isFinite(minT)) {
    const b = startEndOfLocalDay(localDateString());
    return b ? { startIso: b.startIso, endIso: b.endIso } : null;
  }
  return { startIso: new Date(minT).toISOString(), endIso: new Date(maxT).toISOString() };
}

/**
 * Payroll rows: IN→OUT pairing with optional carry before span, open session closed at min(now, span end).
 * Wage uses decimal hours × rate (8h regular, OT 1.5×). Amounts rounded to 2 decimals.
 */
async function computePayrollRowsFromScopedLogs(employeesList, logsAsc, spanStartIso, spanEndIso) {
  const spanStartMs = new Date(spanStartIso).getTime();
  const spanEndMs = new Date(spanEndIso).getTime();
  const nowMs = Date.now();
  const closeMs = Math.min(nowMs, spanEndMs);
  const spanIncludesNow = nowMs >= spanStartMs && nowMs <= spanEndMs;

  const carryRes = await pool.query(
    `SELECT DISTINCT ON (employee_id) employee_id, status, scanned_at
     FROM scan_logs
     WHERE employee_id IS NOT NULL AND scanned_at < $1::timestamptz
     ORDER BY employee_id, scanned_at DESC, id DESC`,
    [spanStartIso]
  );
  const carryById = new Map();
  for (const r of carryRes.rows) {
    const eid = Number(r.employee_id);
    if (Number.isInteger(eid) && eid > 0) carryById.set(eid, r);
  }

  const byEmpId = new Map();
  for (const e of employeesList) {
    byEmpId.set(e.id, []);
  }
  for (const log of logsAsc) {
    const eid = log.employee_id != null ? Number(log.employee_id) : null;
    if (eid && byEmpId.has(eid)) {
      byEmpId.get(eid).push(log);
    } else {
      const c = normalizeCode(log.employee_code);
      const emp = employeesList.find((x) => normalizeCode(x.code) === c);
      if (emp) byEmpId.get(emp.id).push(log);
    }
  }

  const rows = [];
  let totalHoursDecimalSum = 0;
  let totalPayroll = 0;

  for (const e of employeesList) {
    const list = byEmpId.get(e.id) || [];
    list.sort((a, b) => {
      const ta = new Date(a.scanned_at).getTime();
      const tb = new Date(b.scanned_at).getTime();
      if (ta !== tb) return ta - tb;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });
    const carry = carryById.get(e.id);
    const paired = pairSessionsMsForWindow(list, {
      closeMs,
      windowStartMs: spanStartMs,
      windowEndMs: spanEndMs,
      isToday: spanIncludesNow,
      carryPendingIn: carry && String(carry.status || '').toUpperCase() === 'IN' ? carry : null,
    });

    const ms = paired.totalMs;
    const minutesWorked = Math.round(ms / 60000);
    const hoursDecimal = roundHours2(ms / 3600000);
    const rate = Number(e.hourly_rate);
    const safeRate = Number.isFinite(rate) && rate >= 0 ? rate : 20;
    const regularHoursDec = Math.min(hoursDecimal, 8);
    const overtimeHoursDec = Math.max(0, hoursDecimal - 8);
    const wage = roundMoney2(regularHoursDec * safeRate + overtimeHoursDec * safeRate * 1.5);
    const hoursRounded = roundWorkedHours(hoursDecimal);

    totalHoursDecimalSum += hoursDecimal;
    totalPayroll += wage;
    rows.push({
      employee_code: e.code,
      employee_name: e.name,
      is_active: !!e.is_active,
      hourly_rate: safeRate,
      minutes_worked: minutesWorked,
      rounded_minutes: hoursRounded * 60,
      hours_decimal: hoursDecimal,
      hours_rounded: hoursRounded,
      regular_hours: roundHours2(regularHoursDec),
      overtime_hours: roundHours2(overtimeHoursDec),
      wage,
    });
  }

  rows.sort((a, b) => a.employee_name.localeCompare(b.employee_name, undefined, { sensitivity: 'base' }));

  const employeeCount = employeesList.length;
  const averageHoursPerEmployee =
    employeeCount > 0 ? roundHours2(totalHoursDecimalSum / employeeCount) : 0;

  return {
    rows,
    total_hours: roundHours2(totalHoursDecimalSum),
    total_hours_decimal: roundHours2(totalHoursDecimalSum),
    total_hours_rounded: Math.round(totalHoursDecimalSum),
    total_payroll: roundMoney2(totalPayroll),
    employee_count: employeeCount,
    average_hours_per_employee: averageHoursPerEmployee,
  };
}

function scopeDescription(scope, start, end) {
  if (scope === 'today') return `Today (${localDateString()}, local)`;
  if (scope === 'range' && start && end) return `Date range: ${start} → ${end}`;
  if (scope === 'all') return 'All dates (complete log archive)';
  return scope;
}

/**
 * Unified payroll object for export + dashboard daily API compatibility.
 */
async function computePayrollForExport(scope, startStr, endStr, employeeRaw) {
  const allEmp = isAllEmployeesParam(employeeRaw);
  let employeesList;
  if (allEmp) {
    const { rows } = await pool.query(
      `SELECT id, code, name, is_active, hourly_rate FROM employees ORDER BY LOWER(name) ASC`
    );
    employeesList = rows;
  } else {
    const code = normalizeCode(employeeRaw);
    const { rows } = await pool.query(
      `SELECT id, code, name, is_active, hourly_rate FROM employees WHERE code = $1`,
      [code]
    );
    if (!rows.length) return null;
    employeesList = rows;
  }

  const logsAll = await queryScanLogsForExport({
    scope,
    start: startStr,
    end: endStr,
    employee: employeeRaw,
  });

  const span = exportSpanBounds(scope, startStr, endStr, logsAll);
  if (!span) return null;
  const base = await computePayrollRowsFromScopedLogs(employeesList, logsAll, span.startIso, span.endIso);
  enrichPayrollRowsWithScanHints(base.rows, logsAll);
  const workAnalytics = computeWorkAnalyticsFromLogs(logsAll);
  const tankCloseMs = Math.min(Date.now(), new Date(span.endIso).getTime());
  const tankSummary = computeTankSummaryFromLogs(logsAll, tankCloseMs);
  const pdfSubtitle =
    scope === 'today'
      ? 'Daily Payroll Summary'
      : scope === 'range'
        ? 'Date Range Payroll Summary'
        : 'Complete Log Summary';
  const meta = {
    scope,
    scope_label: scopeDescription(scope, startStr, endStr),
    pdf_subtitle: pdfSubtitle,
    worker_scope_line: allEmp ? 'All workers' : `Single employee · ${employeesList[0].name} (${employeesList[0].code})`,
    employee_filter: allEmp ? 'all' : normalizeCode(employeeRaw),
    employee_display: allEmp ? 'All workers' : `${employeesList[0].name} (${employeesList[0].code})`,
    is_single_employee: employeesList.length === 1 && !allEmp,
    primary_name: !allEmp ? employeesList[0].name : null,
    primary_code: !allEmp ? employeesList[0].code : null,
  };

  return {
    rounding: hoursRoundMode(),
    date: scope === 'today' ? localDateString() : null,
    range_start: scope === 'range' ? startStr : null,
    range_end: scope === 'range' ? endStr : null,
    meta,
    logs_for_appendix: logsAll,
    work_analytics: workAnalytics,
    tank_summary: tankSummary,
    ...base,
  };
}

async function computePayrollForDate(yyyyMmDd) {
  const bounds = startEndOfLocalDay(yyyyMmDd);
  if (!bounds) return null;

  const emRes = await pool.query(
    `SELECT id, code, name, is_active, hourly_rate FROM employees ORDER BY LOWER(name) ASC`
  );
  const employees = emRes.rows;

  const logRes = await pool.query(
    `SELECT employee_id, employee_code, employee_name, status, scanned_at, note, note_category, note_value
     FROM scan_logs
     WHERE scanned_at >= $1::timestamptz AND scanned_at <= $2::timestamptz
     ORDER BY scanned_at ASC, id ASC`,
    [bounds.startIso, bounds.endIso]
  );

  const agg = await computePayrollRowsFromScopedLogs(employees, logRes.rows, bounds.startIso, bounds.endIso);
  return {
    date: yyyyMmDd,
    rounding: hoursRoundMode(),
    ...agg,
  };
}

function money(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '$0.00';
  return `$${v.toFixed(2)}`;
}

function formatIsoForPdf(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatIsoForPdfCompact(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

/**
 * Professional internal report layout (PDFKit).
 * Helpers keep spacing tight and hierarchy clear.
 */
function buildUnifiedExportPdfBuffer(payroll) {
  return new Promise((resolve, reject) => {
    const M = { top: 46, left: 48, right: 48, bottom: 50 };
    const SECTION_GAP = 22;
    const doc = new PDFDocument({
      size: 'A4',
      margins: M,
      bufferPages: true,
      info: { Title: 'Factory Scan Report', Author: 'Factory Scan Clock' },
    });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));

    const meta = payroll.meta || {};
    const logs = Array.isArray(payroll.logs_for_appendix) ? payroll.logs_for_appendix : [];
    const workAnalytics = Array.isArray(payroll.work_analytics) ? payroll.work_analytics : [];
    const tankSummary = Array.isArray(payroll.tank_summary) ? payroll.tank_summary : [];
    const timelineGroups = groupLogsByEmployeeTimeline(logs);
    const timeColShowsDate = exportPdfTimeColumnShowsDate(payroll);
    const contentW = doc.page.width - M.left - M.right;
    const pageBottom = () => doc.page.height - M.bottom;
    const COL = {
      title: '#0f172a',
      body: '#334155',
      muted: '#64748b',
      faint: '#94a3b8',
      border: '#e2e8f0',
      rule: '#cbd5e1',
      accent: '#2563eb',
      stripe: '#f8fafc',
      thead: '#f1f5f9',
    };

    const generatedAt = new Date().toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });

    function ensureY(y, need) {
      if (y + need > pageBottom() - 8) {
        doc.addPage();
        return M.top;
      }
      return y;
    }

    function pdfReportPrimaryDateLabel() {
      if (meta.scope === 'today') return payroll.date || localDateString();
      if (meta.scope === 'range' && payroll.range_start && payroll.range_end) {
        return payroll.range_start === payroll.range_end ? payroll.range_start : `${payroll.range_start} → ${payroll.range_end}`;
      }
      return 'All dates';
    }

    function drawReportHeader(y) {
      doc.font('Helvetica-Bold').fontSize(18).fillColor(COL.title).text('Factory Scan Report', M.left, y, {
        width: contentW,
        align: 'left',
      });
      y = doc.y + 4;
      doc.font('Helvetica').fontSize(10).fillColor(COL.accent).text(meta.pdf_subtitle || 'Payroll summary', M.left, y, {
        width: contentW,
      });
      y = doc.y + 14;

      const bandH = 38;
      y = ensureY(y, bandH + 28);
      doc.save();
      doc.rect(M.left, y, contentW, bandH).fill(COL.thead);
      doc.rect(M.left, y, contentW, bandH).strokeColor(COL.border).lineWidth(0.65).stroke();
      doc.restore();

      const colW = contentW / 4;
      const metrics = [
        { label: 'Date', val: pdfReportPrimaryDateLabel() },
        {
          label: 'Total workers',
          val: String(payroll.employee_count ?? (payroll.rows || []).length ?? 0),
        },
        { label: 'Total hours', val: String(payroll.total_hours_rounded ?? 0) },
        { label: 'Total payroll', val: money(payroll.total_payroll ?? 0) },
      ];
      for (let i = 0; i < 4; i++) {
        const x = M.left + i * colW + 10;
        doc.font('Helvetica').fontSize(7).fillColor(COL.muted).text(metrics[i].label, x, y + 7, {
          width: colW - 16,
          lineBreak: false,
        });
        doc.font('Helvetica-Bold').fontSize(10).fillColor(COL.title).text(metrics[i].val, x, y + 20, {
          width: colW - 16,
          lineBreak: false,
        });
      }
      y += bandH + 12;

      doc.moveTo(M.left, y).lineTo(M.left + contentW, y).strokeColor(COL.rule).lineWidth(0.85).stroke();
      y += 10;

      doc.font('Helvetica').fontSize(7.5).fillColor(COL.muted);
      doc.text(`Generated  ${generatedAt}`, M.left, y, { width: contentW });
      y = doc.y + 3;
      doc.text(`Filters  ${meta.scope_label || '—'} · ${meta.worker_scope_line || meta.employee_display || '—'}`, M.left, y, {
        width: contentW,
        lineGap: 1,
      });
      y = doc.y + 10;
      doc.font('Helvetica').fontSize(7.5).fillColor(COL.muted);
      doc.text(
        `Payroll uses IN→OUT pairs; incomplete pairs excluded from hours. Hours rounded (${payroll.rounding}). Work analytics use completed IN→OUT intervals only.`,
        M.left,
        y,
        { width: contentW, lineGap: 1 }
      );
      y = doc.y + 14;
      return y;
    }

    function payrollRowHeight(r) {
      let n = 0;
      if (r.pdf_hint_last_in) n += 1;
      if (r.pdf_hint_last_out) n += 1;
      if (n === 0) return 15;
      return 11 + n * 9;
    }

    function payrollNumBaseline(y, rh) {
      return y + Math.floor((rh - 8) / 2) + 1;
    }

    function drawPayrollTableAll(y) {
      const wName = Math.round(contentW * 0.32);
      const wReg = Math.round(contentW * 0.12);
      const wOt = Math.round(contentW * 0.12);
      const wRate = Math.round(contentW * 0.18);
      const wWage = contentW - wName - wReg - wOt - wRate;
      const totH = 15;
      const rows = payroll.rows || [];

      doc.font('Helvetica-Bold').fontSize(10).fillColor(COL.title).text('Payroll summary', M.left, y);
      y = doc.y + 8;

      y = ensureY(y, 28);
      doc.save();
      doc.rect(M.left, y, contentW, 18).fill(COL.thead);
      doc.rect(M.left, y, contentW, 18).strokeColor(COL.border).lineWidth(0.5).stroke();
      doc.restore();
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#475569');
      const hy = y + 5;
      doc.text('Employee', M.left + 6, hy, { width: wName - 10, lineBreak: false });
      doc.text('Regular', M.left + wName, hy, { width: wReg - 6, align: 'right', lineBreak: false });
      doc.text('OT', M.left + wName + wReg, hy, { width: wOt - 6, align: 'right', lineBreak: false });
      doc.text('Hourly rate', M.left + wName + wReg + wOt, hy, { width: wRate - 6, align: 'right', lineBreak: false });
      doc.text('Total pay', M.left + wName + wReg + wOt + wRate, hy, { width: wWage - 8, align: 'right', lineBreak: false });
      y += 18;

      let i = 0;
      for (const r of rows) {
        const rh = payrollRowHeight(r);
        y = ensureY(y, rh + 2);
        if (i % 2 === 1) {
          doc.save();
          doc.rect(M.left, y, contentW, rh).fill(COL.stripe);
          doc.restore();
        }
        doc.font('Helvetica-Bold').fontSize(8).fillColor(COL.body);
        doc.text(r.employee_name, M.left + 6, y + 3, { width: wName - 10, lineBreak: false });
        let ty = y + 11;
        if (r.pdf_hint_last_in) {
          doc.font('Helvetica').fontSize(6).fillColor('#475569').text(
            `Last IN: ${truncatePdfCell(r.pdf_hint_last_in, 38)}`,
            M.left + 6,
            ty,
            { width: wName - 10, lineGap: 0 }
          );
          ty = doc.y + 1;
        }
        if (r.pdf_hint_last_out) {
          doc.font('Helvetica').fontSize(6).fillColor('#475569').text(
            `Last OUT: ${truncatePdfCell(r.pdf_hint_last_out, 38)}`,
            M.left + 6,
            ty,
            { width: wName - 10, lineGap: 0 }
          );
        }
        const nb = payrollNumBaseline(y, rh);
        doc.font('Helvetica').fontSize(8).fillColor(COL.body);
        doc.text(String(r.regular_hours), M.left + wName, nb, { width: wReg - 6, align: 'right', lineBreak: false });
        doc.text(String(r.overtime_hours), M.left + wName + wReg, nb, { width: wOt - 6, align: 'right', lineBreak: false });
        doc.text(money(r.hourly_rate), M.left + wName + wReg + wOt, nb, { width: wRate - 6, align: 'right', lineBreak: false });
        doc.font('Helvetica-Bold').text(money(r.wage), M.left + wName + wReg + wOt + wRate, nb, {
          width: wWage - 8,
          align: 'right',
          lineBreak: false,
        });
        doc.moveTo(M.left, y + rh).lineTo(M.left + contentW, y + rh).strokeColor(COL.border).lineWidth(0.35).stroke();
        y += rh;
        i += 1;
      }

      y = ensureY(y, totH + 10);
      doc.save();
      doc.rect(M.left, y, contentW, totH + 2).fill('#eff6ff');
      doc.rect(M.left, y, contentW, totH + 2).strokeColor(COL.rule).lineWidth(0.75).stroke();
      doc.restore();
      doc.font('Helvetica-Bold').fontSize(8).fillColor(COL.title);
      doc.text('Totals', M.left + 6, y + 4, { width: wName - 12, lineBreak: false });
      doc.text(String(payroll.total_hours_rounded), M.left + wName, y + 4, { width: wReg - 6, align: 'right', lineBreak: false });
      doc.fillColor(COL.muted).font('Helvetica', 8).text('—', M.left + wName + wReg, y + 4, {
        width: wOt - 6,
        align: 'right',
        lineBreak: false,
      });
      doc.fillColor(COL.muted).font('Helvetica', 8).text('—', M.left + wName + wReg + wOt, y + 4, {
        width: wRate - 6,
        align: 'right',
        lineBreak: false,
      });
      doc.fillColor(COL.title).font('Helvetica-Bold', 8);
      doc.text(money(payroll.total_payroll), M.left + wName + wReg + wOt + wRate, y + 4, {
        width: wWage - 8,
        align: 'right',
        lineBreak: false,
      });
      y += totH + 10;
      return y;
    }

    function drawSingleEmployeeSummary(y) {
      if (!meta.is_single_employee || !payroll.rows || !payroll.rows[0]) return y;
      const r = payroll.rows[0];
      y = ensureY(y, 62);
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor(COL.title).text('Employee summary', M.left, y);
      y = doc.y + 6;
      doc.save();
      doc.rect(M.left, y, contentW, 50).fill('#ffffff');
      doc.rect(M.left, y, contentW, 50).strokeColor(COL.border).lineWidth(0.6).stroke();
      doc.restore();
      const x = M.left + 10;
      let yy = y + 8;
      doc.font('Helvetica-Bold').fontSize(8.2).fillColor(COL.body).text(`Employee: ${r.employee_name}`, x, yy, { width: contentW - 20 });
      yy = doc.y + 2;
      doc.font('Helvetica').fontSize(7.8).fillColor(COL.muted).text(`Code: ${r.employee_code}`, x, yy, { width: contentW - 20 });
      yy = doc.y + 6;
      doc.font('Helvetica-Bold').fontSize(7.7).fillColor(COL.body).text('Work summary:', x, yy, { width: contentW - 20 });
      yy = doc.y + 2;
      doc.font('Helvetica').fontSize(7.4).fillColor('#475569').text(
        `Last IN activity: ${r.pdf_hint_last_in ? truncatePdfCell(r.pdf_hint_last_in, 58) : '-'}`,
        x,
        yy,
        { width: contentW - 20 }
      );
      yy = doc.y + 1;
      doc.text(`Last OUT reason: ${r.pdf_hint_last_out ? truncatePdfCell(r.pdf_hint_last_out, 58) : '-'}`, x, yy, {
        width: contentW - 20,
      });
      return y + 58;
    }

    function drawScanLogSection(y) {
      const pad = 6;
      const inner = contentW - pad * 2;
      const wS = Math.round(inner * 0.13);
      const wT = Math.round(inner * 0.22);
      const wTank = Math.round(inner * 0.17);
      const wA = inner - wS - wT - wTank;

      y = ensureY(y, 40);
      doc.font('Helvetica-Bold').fontSize(10).fillColor(COL.title).text('Scan events', M.left, y);
      y = doc.y + 4;
      doc.save();
      doc.rect(M.left, y, 3, 12).fill(COL.accent);
      doc.restore();
      doc.font('Helvetica').fontSize(7.5).fillColor(COL.muted).text(
        `${logs.length} event(s), chronological · includes IN/OUT reason or activity notes`,
        M.left + 10,
        y,
        { width: contentW - 10 }
      );
      y = doc.y + 14;

      y = ensureY(y, 22);
      doc.save();
      doc.rect(M.left, y, contentW, 16).fill(COL.thead);
      doc.rect(M.left, y, contentW, 16).strokeColor(COL.border).lineWidth(0.5).stroke();
      doc.restore();
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#475569');
      const hh = y + 4;
      doc.text('Status', M.left + pad, hh, { width: wS - pad, align: 'center', lineBreak: false });
      doc.text('Timestamp', M.left + pad + wS, hh, { width: wT - 8, lineBreak: false });
      doc.text('Tank #', M.left + pad + wS + wT, hh, { width: wTank - 8, lineBreak: false });
      doc.text('Reason / Activity', M.left + pad + wS + wT + wTank, hh, { width: wA - pad, lineBreak: false });
      y += 16;

      if (logs.length === 0) {
        y = ensureY(y, 20);
        doc.font('Helvetica').fontSize(8).fillColor(COL.faint).text('No scan events in this scope.', M.left + 6, y + 4, {
          width: contentW - 12,
        });
        return y + 18;
      }

      let ix = 0;
      for (const row of logs) {
        const tStr = formatPdfScanLineTime(row.scanned_at, timeColShowsDate);
        const baseReason = pdfScanActivityRaw(row);
        const tankText = row.tank_number && String(row.tank_number).trim() !== '' ? String(row.tank_number).trim() : '-';
        const reasonLine = meta.is_single_employee
          ? baseReason
          : `${row.employee_name} (${row.employee_code}) — ${baseReason}`;
        const reasonText = truncatePdfCell(reasonLine, 50);
        const rowH = 14;
        y = ensureY(y, rowH + 2);
        if (ix % 2 === 1) {
          doc.save();
          doc.rect(M.left, y, contentW, rowH).fill(COL.stripe);
          doc.restore();
        }
        doc.font('Helvetica-Bold')
          .fontSize(7.5)
          .fillColor(pdfStatusColor(row.status))
          .text(String(row.status), M.left + pad, y + 3, { width: wS - pad, align: 'center', lineBreak: false });
        doc.font('Helvetica').fontSize(7.5).fillColor(COL.body).text(tStr, M.left + pad + wS, y + 3, {
          width: wT - 8,
          lineBreak: false,
        });
        doc.font('Helvetica').fillColor(COL.body).text(tankText, M.left + pad + wS + wT, y + 3, {
          width: wTank - 8,
          lineBreak: false,
        });
        doc.font('Helvetica').fillColor('#475569').text(reasonText, M.left + pad + wS + wT + wTank, y + 3, {
          width: wA - pad,
          lineBreak: false,
        });
        doc.moveTo(M.left, y + rowH).lineTo(M.left + contentW, y + rowH).strokeColor(COL.border).lineWidth(0.25).stroke();
        y += rowH;
        ix += 1;
      }
      return y + 6;
    }

    function drawTankSummarySection(y) {
      y = ensureY(y, 36);
      doc.font('Helvetica-Bold').fontSize(10).fillColor(COL.title).text('Tank summary', M.left, y);
      y = doc.y + 8;
      if (!tankSummary.length) {
        doc.font('Helvetica').fontSize(8).fillColor(COL.faint).text('No tank data in this scope.', M.left, y, { width: contentW });
        return y + 10;
      }
      for (const t of tankSummary) {
        y = ensureY(y, 18);
        const acts = t.activities && t.activities.length ? t.activities.join(', ') : '-';
        doc.font('Helvetica').fontSize(8).fillColor(COL.body).text(
          `${t.tank_number}  |  Workers: ${t.workers}  |  Labor: ${t.total_labor_hours} hrs  |  Activities: ${truncatePdfCell(acts, 56)}`,
          M.left + 2,
          y,
          { width: contentW - 4, lineBreak: false }
        );
        y += 12;
      }
      return y + 4;
    }

    function drawEmployeeTimelineSection(y) {
      y = ensureY(y, 36);
      doc.font('Helvetica-Bold').fontSize(10).fillColor(COL.title).text('Employee timelines', M.left, y);
      y = doc.y + 5;
      doc.font('Helvetica').fontSize(7.5).fillColor(COL.muted).text('Per worker, same order as payroll filters · oldest first within each block', M.left, y, {
        width: contentW,
      });
      y = doc.y + 12;

      if (timelineGroups.length === 0) {
        y = ensureY(y, 18);
        doc.font('Helvetica').fontSize(8).fillColor(COL.faint).text('No timeline data.', M.left, y, { width: contentW });
        return y + 14;
      }

      const lineH = 13;
      const gapAfterBlock = 14;

      for (const bundle of timelineGroups) {
        const blockNeed = 28 + bundle.logs.length * lineH + gapAfterBlock;
        y = ensureY(y, blockNeed);

        doc.font('Helvetica-Bold').fontSize(9).fillColor(COL.title).text(`${bundle.employee_name} (${bundle.employee_code})`, M.left, y, {
          width: contentW,
        });
        y = doc.y + 6;
        doc.moveTo(M.left, y).lineTo(M.left + contentW, y).strokeColor(COL.border).lineWidth(0.5).stroke();
        y += 8;

        for (const row of bundle.logs) {
          const tStr = formatPdfScanLineTime(row.scanned_at, timeColShowsDate);
          doc.font('Helvetica').fontSize(8).fillColor(COL.body).text(tStr, M.left, y, { width: 52, lineBreak: false });
          doc.font('Helvetica-Bold')
            .fillColor(pdfStatusColor(row.status))
            .text(row.status, M.left + 54, y, { width: 34, lineBreak: false });
          doc.font('Helvetica').fillColor(COL.body).text('→', M.left + 92, y, { width: 14, lineBreak: false });
          doc.font('Helvetica').fillColor('#475569').text(pdfScanActivityTrunc(row, 52), M.left + 106, y, {
            width: contentW - 106,
            lineBreak: false,
          });
          y += lineH;
        }

        y += gapAfterBlock;
      }
      return y;
    }

    function drawWorkAnalyticsSection(y) {
      y = ensureY(y, 36);
      doc.font('Helvetica-Bold').fontSize(10).fillColor(COL.title).text('Work analytics', M.left, y);
      y = doc.y + 5;
      doc.font('Helvetica').fontSize(7.5).fillColor(COL.muted).text('Hours by clock-in activity (IN→OUT segments only)', M.left, y, {
        width: contentW,
      });
      y = doc.y + 14;

      if (workAnalytics.length === 0) {
        y = ensureY(y, 18);
        doc.font('Helvetica').fontSize(8).fillColor(COL.faint).text('No analytics in this scope.', M.left, y, { width: contentW });
        return y + 12;
      }

      for (const emp of workAnalytics) {
        const lines = Math.max(1, emp.activities.length) + 3;
        y = ensureY(y, lines * 12 + 10);

        doc.font('Helvetica-Bold').fontSize(9).fillColor(COL.body).text(`${emp.employee_name} — work summary`, M.left, y, {
          width: contentW,
        });
        y = doc.y + 6;

        if (!emp.activities.length) {
          doc.font('Helvetica').fontSize(8).fillColor(COL.faint).text('No completed IN→OUT work intervals.', M.left + 8, y, {
            width: contentW - 16,
          });
          y = doc.y + 14;
          continue;
        }

        for (const a of emp.activities) {
          doc.font('Helvetica').fontSize(8).fillColor('#475569').text(`• ${truncatePdfCell(a.label, 42)}: ${a.hours} hrs`, M.left + 10, y, {
            width: contentW - 18,
          });
          y = doc.y + 2;
        }
        y += 10;
        doc.moveTo(M.left + 8, y).lineTo(M.left + contentW - 8, y).strokeColor(COL.border).lineWidth(0.35).stroke();
        y += 12;
      }
      return y;
    }

    function drawPageNumbers() {
      const rng = doc.bufferedPageRange();
      for (let i = 0; i < rng.count; i++) {
        doc.switchToPage(rng.start + i);
        doc.font('Helvetica').fontSize(7).fillColor(COL.faint);
        doc.text(`Page ${i + 1} of ${rng.count}`, M.left, doc.page.height - 28, {
          width: contentW,
          align: 'center',
        });
        doc.text('Factory Scan Clock · internal use', M.left, doc.page.height - 18, {
          width: contentW,
          align: 'center',
        });
      }
    }

    let y = M.top;
    y = drawReportHeader(y);
    y = drawPayrollTableAll(y);
    y = drawSingleEmployeeSummary(y);
    y += SECTION_GAP;
    y = drawScanLogSection(y);
    y += SECTION_GAP;
    y = drawEmployeeTimelineSection(y);
    y += SECTION_GAP;
    y = drawTankSummarySection(y);
    y += SECTION_GAP;
    y = drawWorkAnalyticsSection(y);

    try {
      drawPageNumbers();
    } catch (e) {
      /* ignore footer if switchToPage unsupported */
    }

    doc.end();
  });
}

async function getLatestLogForCode(code) {
  const n = normalizeCode(code);
  if (!n) return null;
  const { rows } = await pool.query(
    `SELECT id, employee_code, employee_name, status, scanned_at, tank_number, note_value, note, note_category
     FROM scan_logs
     WHERE REPLACE(UPPER(TRIM(COALESCE(employee_code, ''))), ' ', '') = $1
     ORDER BY scanned_at DESC, id DESC
     LIMIT 1`,
    [n]
  );
  return rows[0] || null;
}

/**
 * Pair today's logs for one employee (local calendar day) using the same rules as payroll hours.
 * @returns {Promise<ReturnType<typeof pairSessionsMsForWindow> & { latestRow: object | null }>}
 */
async function getTodayPairingStateForEmployeeCode(code) {
  const employee = await getEmployeeByCode(code);
  if (!employee) {
    return {
      totalMs: 0,
      sessions: [],
      currentlyWorking: false,
      currentSessionStart: null,
      pendingInSourceRow: null,
      pendingSessionNum: 0,
      pendingOvertimeSession: false,
      pendingRegularCapEndMs: null,
      regularAutoEnded: false,
      latestRow: null,
    };
  }
  const eid = Number(employee.id);
  const day = startEndOfLocalDay(localDateString());
  if (!day) {
    return {
      totalMs: 0,
      sessions: [],
      currentlyWorking: false,
      currentSessionStart: null,
      pendingInSourceRow: null,
      pendingSessionNum: 0,
      pendingOvertimeSession: false,
      pendingRegularCapEndMs: null,
      regularAutoEnded: false,
      latestRow: null,
    };
  }
  const dayClose = Math.min(Date.now(), new Date(day.endIso).getTime());
  const ws = new Date(day.startIso).getTime();
  const we = new Date(day.endIso).getTime();
  const carryMap = await fetchCarryInBeforeDay(day.startIso);
  const carry = carryMap.get(eid) || null;
  const { rows } = await pool.query(
    `SELECT employee_id, employee_code, status, scanned_at, id, tank_number, note_value, note
     FROM scan_logs
     WHERE employee_id = $1 AND scanned_at >= $2::timestamptz AND scanned_at <= $3::timestamptz
     ORDER BY scanned_at ASC, id ASC`,
    [eid, day.startIso, day.endIso]
  );
  const latestRes = await pool.query(
    `SELECT id, employee_code, employee_name, status, scanned_at, tank_number, note_value, note, note_category
     FROM scan_logs
     WHERE REPLACE(UPPER(TRIM(COALESCE(employee_code, ''))), ' ', '') = $1
     ORDER BY scanned_at DESC, id DESC
     LIMIT 1`,
    [normalizeCode(code)]
  );
  const latestRow = latestRes.rows[0] || null;
  const paired = pairSessionsMsForWindow(rows, {
    closeMs: dayClose,
    windowStartMs: ws,
    windowEndMs: we,
    isToday: true,
    carryPendingIn: carry && String(carry.status || '').toUpperCase() === 'IN' ? carry : null,
  });
  return { ...paired, latestRow };
}

async function getCurrentActiveInSessionByCode(code) {
  const paired = await getTodayPairingStateForEmployeeCode(code);
  if (!paired.currentlyWorking || !paired.pendingInSourceRow) return null;
  const latest = paired.latestRow;
  if (latest && String(latest.status || '').toUpperCase() === 'STOP') return null;
  const row = paired.pendingInSourceRow;
  return isProductionInRow(row) ? row : null;
}

async function resolveExpectedNextStatus(code) {
  const paired = await getTodayPairingStateForEmployeeCode(code);
  const latest = paired.latestRow;
  if (!latest) return 'IN';
  const st = String(latest.status || '').toUpperCase();
  if (st === 'OUT' || st === 'STOP') return 'IN';
  if (paired.currentlyWorking) return 'OUT';
  return 'IN';
}

function isApiPath(p) {
  return String(p || '').startsWith('/api/');
}

function isRoleAllowed(role, allowed) {
  return allowed.includes(String(role || '').toUpperCase());
}

function authJson(res, status, message, error = 'auth') {
  return res.status(status).json({ ok: false, error, message });
}

function sessionUserToAuth(u) {
  if (!u) return null;
  return {
    id: Number(u.id),
    username: String(u.username),
    role: String(u.role || '').toUpperCase(),
    station_name: u.station_name ? String(u.station_name) : null,
    area_name: u.area_name ? String(u.area_name) : null,
  };
}

function currentManagerFromSession(req) {
  const u = req.session && req.session.manager_user;
  return sessionUserToAuth(u);
}

function currentKioskFromSession(req) {
  const u = req.session && req.session.kiosk_user;
  return sessionUserToAuth(u);
}

function currentAuthFromSession(req) {
  return currentManagerFromSession(req) || currentKioskFromSession(req);
}

function requireRoles(allowedRoles, authResolver = currentAuthFromSession, redirectTo = '/login') {
  return (req, res, next) => {
    const auth = authResolver(req);
    req.auth = auth;
    if (!auth) {
      if (isApiPath(req.path)) return authJson(res, 401, 'Login required.', 'not_authenticated');
      return res.redirect(redirectTo);
    }
    if (!isRoleAllowed(auth.role, allowedRoles)) {
      if (isApiPath(req.path)) return authJson(res, 403, 'Forbidden.', 'forbidden');
      return res.status(403).type('text').send('Forbidden');
    }
    return next();
  };
}

const requireManager = requireRoles([ROLE.MANAGER], currentManagerFromSession, '/manager-login');
const requireKiosk = requireRoles([ROLE.KIOSK], currentKioskFromSession, '/kiosk-login');
const requireScanRole = requireRoles([ROLE.MANAGER, ROLE.KIOSK], currentAuthFromSession, '/manager-login');
const requireQaQcOrManager = requireRoles(
  [ROLE.QA_QC, ROLE.MANAGER],
  currentManagerFromSession,
  '/manager-login'
);

function qaUserFromSession(req) {
  const auth = currentManagerFromSession(req);
  if (!auth) return null;
  if (auth.role === ROLE.QA_QC || auth.role === ROLE.MANAGER) return auth;
  return null;
}

/** QA/QC personnel login OR dedicated QA/QC machine kiosk session. */
function qaAuthFromRequest(req) {
  const user = qaUserFromSession(req);
  if (user) {
    return {
      id: user.id,
      username: user.username,
      role: user.role,
      machine_id: null,
      source: 'user',
    };
  }
  const mk = currentMachineKioskFromSession(req);
  if (mk && mk.machine_id) {
    const wf = normalizeMachineWorkflow(mk.workflow);
    if (wf === 'qa_testing' || !mk.workflow) {
      return {
        id: null,
        username: mk.machine_name || 'QA/QC Kiosk',
        role: 'QA_KIOSK',
        machine_id: Number(mk.machine_id),
        source: 'machine_kiosk',
        machine_name: mk.machine_name || null,
      };
    }
  }
  return null;
}

async function resolveQaAuthContext(req) {
  const auth = qaAuthFromRequest(req);
  if (!auth) return null;
  if (auth.source === 'user') return auth;
  const machine = await phase1.getMachineById(auth.machine_id);
  if (!machine || !Number(machine.active) || normalizeMachineWorkflow(machine.workflow) !== 'qa_testing') {
    return null;
  }
  return {
    ...auth,
    username: displayMachineName(machine.name) || auth.username,
    machine_id: Number(machine.id),
    machine,
  };
}

app.use(async (req, res, next) => {
  try {
    await withTimeout(ensureDatabaseReady(), DB_INIT_TIMEOUT_MS + 5000, 'database ready');
    next();
  } catch (err) {
    console.error('[boot] database unavailable:', formatDbError(err));
    res.status(503).json({
      ok: false,
      error: 'database_unavailable',
      message: 'Database is still starting or unavailable. Please retry in a moment.',
    });
  }
});

app.get('/api/auth/me', (req, res) => {
  const auth = currentAuthFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Login required.' });
  return res.json({ ok: true, user: auth });
});

app.get('/api/debug/finished-jobs-test', (_req, res) => {
  console.log('[finished-jobs] debug test endpoint called');
  return res.json({
    success: true,
    count: 1,
    jobs: [
      {
        employeeName: 'TEST EMPLOYEE',
        employeeCode: 'EMP999',
        tankNumber: 'TEST-TANK',
        activityName: 'TEST ACTIVITY',
        area: 'Fabrication',
        finishedAt: '2026-06-02T19:00:00',
        durationMinutes: 5,
      },
    ],
  });
});

/** Manager-only session probe used by dashboards to confirm a 401 before showing "session ended". */
app.get('/api/auth/manager-session', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const auth = currentManagerFromSession(req);
  if (!auth || auth.role !== ROLE.MANAGER) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  return res.json({ ok: true, user: auth });
});

app.get('/api/auth/me-kiosk', (req, res) => {
  const auth = currentKioskFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Kiosk login required.' });
  return res.json({ ok: true, user: auth });
});

app.get('/api/kiosk/work-config', (req, res) => {
  const auth = currentKioskFromSession(req) || currentAuthFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Kiosk login required.' });
  }
  const area = auth.area_name ? String(auth.area_name) : '';
  const activities = getKioskActivitiesForArea(area);
  const stop_reasons = [
    { code: 'CLEAN_UP', label: 'Clean Up', barcode: 'STOP:CLEAN_UP' },
    { code: 'LUNCH', label: 'Lunch', barcode: 'STOP:LUNCH' },
    { code: 'BREAK', label: 'Break', barcode: 'STOP:BREAK' },
    { code: 'MATERIAL', label: 'Material', barcode: 'STOP:MATERIAL' },
    { code: 'MAINTENANCE_DOWNTIME', label: 'Maintenance/Downtime', barcode: 'STOP:MAINTENANCE_DOWNTIME' },
  ];
  const out_reasons = [{ code: 'END_SHIFT', label: 'End Shift', barcode: 'REASON:END_SHIFT' }];
  return res.json({
    ok: true,
    area_name: displayKioskAreaName(area),
    production_areas: KIOSK_PRODUCTION_AREAS,
    phase1_kiosk_login_areas: PHASE1_KIOSK_LOGIN_AREAS,
    activities,
    stop_reasons,
    out_reasons,
  });
});

app.get('/api/kiosk/finished-jobs', async (req, res) => {
  const auth = currentKioskFromSession(req) || currentAuthFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Login required.' });
  }
  const limit = Math.min(Math.max(Number(req.query.limit) || 15, 1), 100);
  const employeeCode = req.query.employee_code ? String(req.query.employee_code).trim() : '';
  const tankNumber = req.query.tank_number ? String(req.query.tank_number).trim() : '';
  const todayOnly = req.query.today_only === '1' || req.query.today_only === 'true';
  let finishedAfter;
  let finishedBefore;
  if (todayOnly) {
    const day = startEndOfLocalDay(localDateString());
    if (day) {
      finishedAfter = day.startIso;
      finishedBefore = day.endIso;
    }
  }
  let areaName = '';
  const areaQuery = req.query.area ? String(req.query.area).trim() : '';
  if (areaQuery && areaQuery.toUpperCase() !== 'ALL') {
    areaName = resolveFinishJobsAreaFilter(areaQuery) || areaQuery;
  } else if (String(auth.role || '').toUpperCase() === ROLE.KIOSK && auth.area_name) {
    areaName = String(auth.area_name);
  }
  try {
    const rows = await fetchFinishJobEvents({
      employeeCode: employeeCode || undefined,
      tankNumber: tankNumber || undefined,
      areaName: !employeeCode && !tankNumber && areaName ? areaName : undefined,
      finishedAfter,
      finishedBefore,
      limit,
    });
    return res.json({ ok: true, rows });
  } catch (err) {
    console.error('[kiosk finished-jobs]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load finished jobs.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const username = String(req.body && req.body.username ? req.body.username : '').trim().toLowerCase();
  const password = String(req.body && req.body.password ? req.body.password : '');
  if (!username || !password) {
    return res.status(400).json({ ok: false, error: 'validation', message: 'username and password are required.' });
  }
  const user = await getUserByUsername(username);
  if (!user || !user.is_active) {
    return res.status(401).json({ ok: false, error: 'invalid_credentials', message: 'Invalid username or password.' });
  }
  if (!verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ ok: false, error: 'invalid_credentials', message: 'Invalid username or password.' });
  }
  req.session.manager_user = {
    id: user.id,
    username: user.username,
    role: user.role,
    station_name: user.station_name || null,
    area_name: user.area_name || null,
  };
  const role = String(user.role || '').toUpperCase();
  let redirect = '/scan';
  if (role === ROLE.MANAGER) redirect = '/manager-dashboard';
  else if (role === ROLE.QA_QC) redirect = '/phase2-qa-kiosk.html';
  return res.json({
    ok: true,
    role,
    redirect,
  });
});

/**
 * Active winding machines for kiosk PIN login dropdown (no auth required).
 */
app.get('/api/auth/kiosk-login-machines', async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, name, code, barcode, kiosk_slug, sort_order, active, workflow
       FROM machines
       WHERE active = 1
         AND NOT (
           UPPER(TRIM(COALESCE(code, ''))) LIKE 'WS-%'
           OR name ILIKE 'Winding Station%'
         )
       ORDER BY sort_order ASC, name ASC`
    );
    return res.json({
      ok: true,
      machines: rows.map(mapMachineForClient),
    });
  } catch (err) {
    console.error('[kiosk-login-machines]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load machines.' });
  }
});

/**
 * Kiosk quick login: machine + 4–6 digit PIN (stored hashed). Rate-limited on failures per IP.
 */
app.post('/api/auth/login-kiosk-pin', async (req, res) => {
  const ip = clientIp(req);
  if (!pinRateLimitAllow(ip)) {
    return res
      .status(429)
      .json({ ok: false, error: 'rate_limited', message: 'Too many PIN attempts. Try again in about a minute.' });
  }
  const body = req.body || {};
  const pinRaw = String(body.pin != null ? body.pin : '').trim();
  const area = String(body.area != null ? body.area : '').trim();
  const machineId = body.machine_id != null ? Number(body.machine_id) : null;
  const machineSlug = String(body.machine_slug || body.slug || '')
    .trim()
    .toLowerCase();

  if (!/^\d{4,6}$/.test(pinRaw)) {
    recordPinFailure(ip);
    return res.status(400).json({ ok: false, error: 'validation', message: 'Select a machine and enter a 4–6 digit PIN.' });
  }

  const machine = await lookupActiveManagedMachine({
    machine_id: machineId,
    slug: machineSlug,
    area,
  });

  if (machine) {
    const pinCheck = verifyMachineKioskPin(machine, pinRaw);
    if (!pinCheck.ok) {
      recordPinFailure(ip);
      return res.status(401).json({
        ok: false,
        error: pinCheck.error || 'invalid_credentials',
        message: pinCheck.message || 'Incorrect PIN.',
      });
    }
    const user = await getSharedWindingKioskUser();
    if (!user) {
      recordPinFailure(ip);
      return res.status(500).json({
        ok: false,
        error: 'server_error',
        message: 'Kiosk login is not configured. Contact a manager.',
      });
    }
    pinRateLimitReset(ip);
    const slug = String(machine.kiosk_slug || slugFromMachineName(machine.name))
      .trim()
      .toLowerCase();
    req.session.kiosk_user = {
      id: user.id,
      username: user.username,
      role: user.role,
      station_name: `${machine.name} Kiosk`,
      area_name: machine.name,
    };
    req.session.machine_kiosk = {
      machine_id: Number(machine.id),
      slug,
      machine_name: machine.name,
      workflow: normalizeMachineWorkflow(machine.workflow),
    };
    return res.json({
      ok: true,
      role: ROLE.KIOSK,
      redirect: kioskUrlForSlug(slug),
      machine_slug: slug,
      machine: mapMachineForClient(machine),
    });
  }

  // Legacy non-winding areas (Assembly / QA/QC / Shipping)
  const username =
    KIOSK_AREA_TO_USERNAME[area] ||
    KIOSK_AREA_TO_USERNAME[normalizeWindingMachineAreaName(area)] ||
    KIOSK_AREA_TO_USERNAME[normalizeKioskAreaName(area)];
  if (!username) {
    recordPinFailure(ip);
    return res.status(400).json({ ok: false, error: 'validation', message: 'Select a machine and enter a 4–6 digit PIN.' });
  }
  const user = await getUserByUsername(username);
  if (!user || !user.is_active || String(user.role).toUpperCase() !== ROLE.KIOSK) {
    recordPinFailure(ip);
    return res.status(401).json({ ok: false, error: 'invalid_credentials', message: 'Incorrect PIN.' });
  }
  if (!user.pin_hash || !verifyPassword(pinRaw, user.pin_hash)) {
    recordPinFailure(ip);
    return res.status(401).json({ ok: false, error: 'invalid_credentials', message: 'Incorrect PIN.' });
  }
  pinRateLimitReset(ip);
  req.session.kiosk_user = {
    id: user.id,
    username: user.username,
    role: user.role,
    station_name: user.station_name || null,
    area_name: user.area_name || null,
  };
  const redirectSlug = isWindingMachineKioskArea(req.session.kiosk_user.area_name)
    ? windingMachineSlugForArea(req.session.kiosk_user.area_name)
    : null;
  return res.json({
    ok: true,
    role: ROLE.KIOSK,
    redirect: kioskLandingPathForUser(req.session.kiosk_user),
    machine_slug: redirectSlug,
  });
});

app.post('/api/auth/logout', (req, res) => {
  if (req.session) delete req.session.manager_user;
  if (req.session && !req.session.kiosk_user) {
    req.session.save(() => res.json({ ok: true }));
    return;
  }
  if (req.session) {
    req.session.save(() => res.json({ ok: true }));
    return;
  }
  res.json({ ok: true });
});

app.post('/api/auth/kiosk-logout', (req, res) => {
  if (req.session) {
    delete req.session.kiosk_user;
    delete req.session.machine_kiosk;
  }
  if (req.session && !req.session.manager_user) {
    req.session.save(() => res.json({ ok: true }));
    return;
  }
  if (req.session) {
    req.session.save(() => res.json({ ok: true }));
    return;
  }
  res.json({ ok: true });
});

/** Phase 1 winding production logic */
const phase1 = createPhase1ProductionLogic({
  pool,
  nowIso,
  normalizeTankNumber,
  validateTankExists,
  tankNotFoundMessage: TANK_NOT_FOUND_MESSAGE,
  normalizeTankStatus,
  startEndOfLocalDay,
  localDateString,
  weekBoundsLocal,
});

/** Date-range tank labor / running-time report (extends Daily Summary; does not replace it). */
const tankLaborRange = createTankLaborRangeReport(pool, {
  nowIso,
  sessionElapsedMs: (...args) => phase1.sessionElapsedMs(...args),
  parseLocalDate,
});
let planningExport = null;
let planningPieceExport = null;
let planningPauseExport = null;
let planningReworkExport = null;
let planningCombinedExport = null;

// Heal any tanks whose persistent rework_required was wiped to paused by End Shift.
void dbReady
  .then(() => phase1.repairEndShiftClearedRework(pool))
  .then((rows) => {
    if (rows && rows.length) {
      console.log(
        `[rework] restored rework_required on ${rows.length} tank(s): ${rows
          .map((r) => r.tank_number)
          .join(', ')}`
      );
    }
  })
  .catch((err) => {
    console.error('[rework] End Shift rework repair failed:', err && err.message ? err.message : err);
  });

/** Phase 2 assembly + testing production logic */
const { createPhase2AssemblyTesting } = require('./scripts/phase2-assembly-testing');
const phase2 = createPhase2AssemblyTesting(pool, {
  nowIso,
  normalizeTankNumber,
  localDateString,
  getTeamByBarcode: (barcode) => phase1.getTeamByBarcode(barcode),
  getMachineAssignment: (id) => phase1.getMachineAssignment(id),
  assignTeamToMachine: (mid, team) => phase1.assignTeamToMachine(mid, team),
  listOpenShiftEmployeesForTeam: (tid) =>
    typeof phase1.listOpenShiftEmployeesForTeam === 'function'
      ? phase1.listOpenShiftEmployeesForTeam(tid)
      : null,
  startTeamShiftMemberships: (...args) => {
    try {
      if (typeof phase1.startTeamShiftMemberships === 'function') {
        return phase1.startTeamShiftMemberships(...args);
      }
    } catch (_err) {
      /* optional helper */
    }
    return null;
  },
});

/** Assembly kiosk tank-based employees (no Team barcode). */
const { createAssemblyEmployeeWorkflow } = require('./scripts/phase2-assembly-employees');
const assemblyEmployees = createAssemblyEmployeeWorkflow(pool, {
  nowIso,
  phase2,
  isEmployeeShopsReady: () => isEmployeeShopsReady(),
});

/** Fabrication simplified workflow — individual employees (no Team barcode / no phase picker). */
const { createFabEmployees } = require('./scripts/phase1-fab-employees');
const {
  createFabWorkflowCompat,
  parseFabWorkflow,
  FAB_WORKFLOW,
  FAB_WORKFLOW_LABEL,
  isInternalFabTeamBarcode: isInternalFabTeamBarcodeCompat,
} = require('./scripts/fab-workflow-compat');
const fabCompat = createFabWorkflowCompat(pool);
const {
  createFabWorkflowAdmin,
  isWorkflowSelectorEnabled: isFabWorkflowSelectorEnabled,
  getDefaultFabWorkflow,
} = require('./scripts/fab-workflow-admin');
const fabWorkflowAdmin = createFabWorkflowAdmin(pool);
const fabEmployees = createFabEmployees(pool, {
  normalizeTankNumber,
  getOpenSessionsForMachine: (...args) => phase1.getOpenSessionsForMachine(...args),
  mapSession: (...args) => phase1.mapSession(...args),
  snapshotSessionTeamMembers: (...args) => phase1.snapshotSessionTeamMembers(...args),
  startSessionCore: (...args) => phase1.startSession(...args),
  ensurePersistentReworkStatus: (...args) => phase1.ensurePersistentReworkStatus(...args),
  validateTankExists,
  ensureTankPieces: (...args) => phase1.ensureTankPieces(...args),
  resolvePieceForTank: (...args) => phase1.resolvePieceForTank(...args),
  normalizeTankStatus,
  setMachineActiveTank: (...args) => phase1.setMachineActiveTank(...args),
});

/** Manager-only Assembly Duration correction (start time). Never touches labor hours. */
const { createAssemblyDurationCorrection } = require('./scripts/assembly-duration-correction');
const assemblyDurationCorrection = createAssemblyDurationCorrection(pool, { nowIso });

/** Manager-only Correct Labor Hours (employee labor duration overrides; timestamps preserved). */
const { createLaborHourCorrection } = require('./scripts/labor-hour-correction');
const laborHourCorrection = createLaborHourCorrection(pool, { nowIso });

/** Temporary Dome Shop Start handoff (close prior labor/memberships; never touches home team_members). */
const { createPhase3EmployeeClaim } = require('./scripts/phase3-employee-claim');
const phase3Claim = createPhase3EmployeeClaim(pool, { nowIso, phase2 });

/** Phase 3 Bulkhead Shop (Dome kiosk) + Bulkhead Inventory — create before Dome so Lunch/Resume/End Shift can hook in. */
const { createTankDepartments } = require('./scripts/tank-departments');
const tankDepartments = createTankDepartments(pool);
planningExport = createProductionPlanningExport(pool, {
  phase1,
  phase2,
  tankDepartments,
  nowIso,
  longSessionThresholdHours: 48,
  staleOpenSessionThresholdHours: 48,
});
planningPieceExport = createProductionPlanningPieceExport(pool, {
  planningExport,
  nowIso,
});
planningPauseExport = createProductionPlanningPauseExport(pool, {
  planningExport,
  nowIso,
});
planningReworkExport = createProductionPlanningReworkExport(pool, {
  planningExport,
  nowIso,
});
planningCombinedExport = createProductionPlanningCombinedExport(pool, {
  planningExport,
  pieceExport: planningPieceExport,
  pauseExport: planningPauseExport,
  reworkExport: planningReworkExport,
  nowIso,
});
const { createPhase3Bulkhead } = require('./scripts/phase3-bulkhead');
const phase3Bulkhead = createPhase3Bulkhead(pool, {
  nowIso,
  isEmployeeShopsReady: () => isEmployeeShopsReady(),
  claimEmployeesForDomeWork: (...args) => phase3Claim.claimEmployeesForDomeWork(...args),
  listActiveEmployeesForPicker: () => phase3Claim.listActiveEmployeesForPicker(),
});

/** Phase 3 Dome Shop + Dome Inventory + Fabrication Dome Install */
const { createPhase3Dome } = require('./scripts/phase3-dome');
const phase3 = createPhase3Dome(pool, {
  nowIso,
  phase1,
  phase2,
  isEmployeeShopsReady: () => isEmployeeShopsReady(),
  claimEmployeesForDomeWork: (...args) => phase3Claim.claimEmployeesForDomeWork(...args),
  listActiveEmployeesForPicker: () => phase3Claim.listActiveEmployeesForPicker(),
  onBulkheadLunch: (client, machine, ts) => phase3Bulkhead.lunchBoard(client, machine, ts),
  onBulkheadResume: (client, machine, ts) => phase3Bulkhead.resumeBoard(client, machine, ts),
  onBulkheadEndShift: (client, machine, ts) => phase3Bulkhead.endShiftBoard(client, machine, ts),
});

/** Unified Phase1 + Phase2 (+ scan) employee labor for Team/Employee details */
const { createUnifiedEmployeeLabor } = require('./scripts/unified-employee-labor');

async function collectScanLaborIntervalsForUnified(employeeId, bounds, closeMs = Date.now()) {
  const id = Number(employeeId);
  if (!Number.isInteger(id) || id <= 0 || !bounds) return [];
  const windowStartMs = new Date(bounds.startIso).getTime();
  const windowEndMs = new Date(bounds.endIso).getTime();
  if (Number.isNaN(windowStartMs) || Number.isNaN(windowEndMs)) return [];
  const todayKey = localDateString();
  const boundsDayStart = localDateString(new Date(bounds.startIso));
  const boundsDayEnd = localDateString(new Date(Math.min(windowEndMs, closeMs)));
  const isTodayWindow = boundsDayEnd === todayKey && boundsDayStart === todayKey;

  const carryRes = await pool.query(
    `SELECT status, scanned_at FROM scan_logs
     WHERE employee_id = $1 AND scanned_at < $2::timestamptz
     ORDER BY scanned_at DESC, id DESC LIMIT 1`,
    [id, bounds.startIso]
  );
  const carryRow = carryRes.rows[0] || null;
  const logsRes = await pool.query(
    `SELECT status, scanned_at FROM scan_logs
     WHERE employee_id = $1 AND scanned_at >= $2::timestamptz AND scanned_at <= $3::timestamptz
     ORDER BY scanned_at ASC, id ASC`,
    [id, bounds.startIso, bounds.endIso]
  );
  const paired = pairSessionsMsForWindow(logsRes.rows, {
    closeMs,
    windowStartMs,
    windowEndMs,
    isToday: isTodayWindow || boundsDayEnd === todayKey,
    carryPendingIn:
      carryRow && String(carryRow.status || '').toUpperCase() === 'IN' ? carryRow : null,
  });
  return (paired.sessions || [])
    .map((s) => {
      const start = new Date(s.in).getTime();
      const end = new Date(s.out).getTime();
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
      return { start, end, source: 'scan' };
    })
    .filter(Boolean);
}

const unifiedLabor = createUnifiedEmployeeLabor(pool, {
  nowIso,
  localDateString,
  roundHours2,
  displayMachineName,
  mergeIntervalsMs:
    typeof phase1.mergeIntervalsMs === 'function' ? (...args) => phase1.mergeIntervalsMs(...args) : undefined,
  collectPhase1Intervals: (employeeId, bounds, closeMs) =>
    typeof phase1.collectEmployeeMembershipProductionIntervals === 'function'
      ? phase1.collectEmployeeMembershipProductionIntervals(employeeId, bounds, closeMs)
      : Promise.resolve([]),
  collectScanIntervals: collectScanLaborIntervalsForUnified,
  collectDomeIntervals: async (employeeId, bounds, closeMs) => {
    const dome = await phase3.collectDomeLaborIntervals(employeeId, bounds, closeMs);
    const bh = await phase3Bulkhead.collectBulkheadLaborIntervals(employeeId, bounds, closeMs);
    return [...(dome || []), ...(bh || [])];
  },
  formatXhYmFromMs: (ms) => {
    const totalMin = Math.round(Math.max(0, Number(ms) || 0) / 60000);
    return `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;
  },
});

const alertEmail = createAlertEmailService({ pool });

void ensureDatabaseReady().then(async () => {
  try {
    await phase1.backfillOpenSessionTeamMembers();
  } catch (err) {
    console.warn('[boot] open session team member backfill:', err.message);
  }
});

async function windingMachineFromKioskAuth(auth) {
  if (!auth || !isWindingMachineKioskArea(auth.area_name)) return null;
  return phase1.getMachineByAreaName(auth.area_name);
}

function currentMachineKioskFromSession(req) {
  return req.session && req.session.machine_kiosk ? req.session.machine_kiosk : null;
}

async function windingMachineFromRequest(req) {
  const mk = currentMachineKioskFromSession(req);
  if (mk && mk.machine_id) {
    return phase1.getMachineById(mk.machine_id);
  }
  const auth = currentKioskFromSession(req);
  return windingMachineFromKioskAuth(auth);
}

function machineWorkflow(machine) {
  return normalizeMachineWorkflow(machine && machine.workflow);
}

function isAssemblyTestingMachine(machine) {
  return machineWorkflow(machine) === 'assembly_testing';
}

function isQaTestingMachine(machine) {
  return machineWorkflow(machine) === 'qa_testing';
}

function isDomeMachine(machine) {
  return machineWorkflow(machine) === 'dome';
}

async function assemblyMachineFromRequest(req) {
  const machine = await windingMachineFromRequest(req);
  if (!machine) return null;
  if (!isAssemblyTestingMachine(machine)) return null;
  return machine;
}

async function qaMachineFromRequest(req) {
  const machine = await windingMachineFromRequest(req);
  if (!machine) return null;
  if (!isQaTestingMachine(machine)) return null;
  return machine;
}

function rejectWrongKioskWorkflow(res, machine, expected) {
  const wf = machineWorkflow(machine);
  if (expected === 'winding' && (wf === 'assembly_testing' || wf === 'qa_testing')) {
    res.status(409).json({
      ok: false,
      error: 'wrong_workflow',
      message:
        wf === 'qa_testing'
          ? 'This machine is QA/QC. Open the QA/QC kiosk.'
          : 'This machine is Assembly/Testing. Open the assembly kiosk.',
      workflow: wf,
    });
    return true;
  }
  if (expected === 'assembly_testing' && wf !== 'assembly_testing') {
    res.status(409).json({
      ok: false,
      error: 'wrong_workflow',
      message:
        wf === 'qa_testing'
          ? 'This machine is QA/QC. Open the QA/QC kiosk.'
          : 'This machine is Winding. Open the winding kiosk.',
      workflow: wf || 'winding',
    });
    return true;
  }
  if (expected === 'qa_testing' && wf !== 'qa_testing') {
    res.status(409).json({
      ok: false,
      error: 'wrong_workflow',
      message:
        wf === 'assembly_testing'
          ? 'This machine is Assembly/Testing. Open the assembly kiosk.'
          : 'This machine is Winding. Open the winding kiosk.',
      workflow: wf || 'winding',
    });
    return true;
  }
  if (expected === 'winding' && wf === 'dome') {
    res.status(409).json({
      ok: false,
      error: 'wrong_workflow',
      message: 'This machine is the Dome Shop. Open the Dome Shop kiosk.',
      workflow: wf,
    });
    return true;
  }
  if (expected === 'dome' && wf !== 'dome') {
    res.status(409).json({
      ok: false,
      error: 'wrong_workflow',
      message: 'This machine is not a Dome Shop machine.',
      workflow: wf || 'winding',
    });
    return true;
  }
  return false;
}

function mapWindingMachineResponse(machine) {
  if (!machine) return null;
  return mapMachineForClient(machine);
}

async function lookupActiveEmployeeByScan(raw) {
  const code = normalizeCode(raw);
  if (!code) return null;
  const { rows } = await pool.query(
    `SELECT id, code, name FROM employees
     WHERE is_active = 1 AND REPLACE(UPPER(TRIM(code)), ' ', '') = $1
     LIMIT 1`,
    [code]
  );
  return rows[0] || null;
}

function confirmerFromBody(body) {
  const b = body || {};
  const c = b.confirmer || b.pending_confirmer || null;
  if (!c) return null;
  const id = c.id != null ? Number(c.id) : c.employee_id != null ? Number(c.employee_id) : null;
  const name = c.name != null ? String(c.name).trim() : c.employee_name != null ? String(c.employee_name).trim() : '';
  if (!Number.isInteger(id) || id <= 0 || !name) return null;
  return { id, name, code: c.code ? String(c.code) : null };
}

const NEED_TEAM_MESSAGE = 'Please scan a Team barcode first.';

async function resolveWindingFocusedSession(machine, pending, openRowsOptional) {
  const openRows = openRowsOptional || (await phase1.getOpenSessionsForMachine(machine.id));
  if (pending.piece != null) {
    const pieceNum = Number(pending.piece);
    if (pending.tank) {
      const tankNorm = String(pending.tank).toUpperCase();
      const match = openRows.find(
        (r) =>
          String(r.tank_number || '').toUpperCase() === tankNorm &&
          Number(r.piece_number || 1) === pieceNum
      );
      return match || null;
    }
    const activeTankId = machine.active_tank_id != null ? Number(machine.active_tank_id) : null;
    if (activeTankId) {
      const match = await phase1.getOpenSessionForPiece(machine.id, activeTankId, pieceNum);
      return match || null;
    }
    return null;
  }
  if (pending.tank) {
    const tankNorm = String(pending.tank).toUpperCase();
    const sameTank = openRows.filter((r) => String(r.tank_number || '').toUpperCase() === tankNorm);
    if (sameTank.length === 1) return sameTank[0];
    return null;
  }
  return (await phase1.getOpenSession(machine.id)) || openRows[0] || null;
}

async function resolvePhaseTargetSession(machine, pending, openRows) {
  const pieceNum = pending.piece != null ? Number(pending.piece) : null;
  let tankRow = null;
  if (pending.tank) {
    tankRow = await validateTankExists(pending.tank);
  } else if (machine.active_tank_id) {
    const r = await pool.query(`SELECT * FROM tanks WHERE id = $1`, [Number(machine.active_tank_id)]);
    tankRow = r.rows[0] || null;
  }
  if (pieceNum != null) {
    if (!tankRow) return null;
    return (await phase1.getOpenSessionForPiece(machine.id, tankRow.id, pieceNum)) || null;
  }
  if (tankRow) {
    const sameTank = openRows.filter((r) => Number(r.tank_id) === Number(tankRow.id));
    if (sameTank.length === 1) return sameTank[0];
    return null;
  }
  return (await phase1.getOpenSession(machine.id)) || openRows[0] || null;
}

/**
 * Fabrication scan of a legacy post-QA Ready-for-Dome-Install tank: Dome Install only, at tank
 * level (no piece selection). New workflow installs the dome during FAB before Assembly; those
 * tanks use the normal FAB tank_selected path plus dome_install_available.
 */
async function domeInstallTankSelected(machine, tankRow, assignment) {
  const live = await phase3.tankLiveInstallStatus(tankRow.id);
  if (live && live.status === 'installed') {
    return {
      ok: false,
      status: 409,
      body: {
        ok: false,
        error: 'dome_already_installed',
        tank_number: tankRow.tank_number,
        dome_number: live.dome_number,
        message: `Dome ${live.dome_number} is already installed on Tank ${tankRow.tank_number}.`,
      },
    };
  }
  const pieceCount = Math.min(8, Math.max(1, Number(tankRow.piece_count) || 1));
  await phase1.ensureTankPieces(tankRow.id, pieceCount);
  const pieces = (await phase1.getTankPieces(tankRow.id)).filter((p) => Number(p.piece_number) <= pieceCount);
  await phase1.setMachineActiveTank(machine.id, tankRow.id);
  const openRows = await phase1.getOpenSessionsForMachine(machine.id);
  const tankSessions = openRows.filter((r) => Number(r.tank_id) === Number(tankRow.id));
  const inProgress = live && live.status === 'in_progress' ? { dome_number: live.dome_number } : null;
  return {
    ok: true,
    status: 200,
    body: {
      ok: true,
      action: 'tank_selected',
      dome_install_mode: true,
      dome_install_exclusive: true,
      dome_install_available: true,
      dome_install_tank_level: true,
      dome_install_in_progress: inProgress,
      assignment,
      pending: { tank: tankRow.tank_number, piece: null },
      pieces,
      piece_count: pieceCount,
      tank_id: Number(tankRow.id),
      tank_number: tankRow.tank_number,
      tank_status: normalizeTankStatus(tankRow.status),
      rework_required: false,
      dome_state: await phase3.getTankDomeState(tankRow.id),
      open_sessions: await Promise.all(openRows.map((r) => phase1.mapSession(r))),
      tank_open_sessions: await Promise.all(tankSessions.map((r) => phase1.mapSession(r))),
      message: inProgress
        ? `Dome Install in progress on Tank ${tankRow.tank_number} (Dome ${inProgress.dome_number}). Tap Finish Install or Cancel Install.`
        : `Tank ${tankRow.tank_number} is Ready for Dome Install — tap Dome Install to choose a completed dome.`,
    },
  };
}

/**
 * Phase scan guard for Dome Install. Returns null to continue the normal Fabrication flow.
 * - Running Dome Install session → Finish/Cancel only.
 * - Legacy Ready-for-Dome (post-QA) → exclusive: only DOME_INSTALL opens the inventory picker.
 * - FAB tanks (before Assembly) → DOME_INSTALL opens the same inventory picker; other phases continue.
 * - Legacy Dome Installed (post-QA finish) → no phases.
 * Never fall through to changePhase for Ready-for-Dome or FAB DOME_INSTALL picker opens.
 */
async function domeInstallPhaseIntercept(machine, ph, pending, focusedSession, body) {
  if (focusedSession && String(focusedSession.activity_code || '').toUpperCase() === 'DOME_INSTALL') {
    const inst = await phase3.installForSession(focusedSession.id);
    if (inst) {
      return {
        ok: false,
        status: 409,
        body: {
          ok: false,
          error: 'dome_install_active',
          message: `Dome Install in progress (Dome ${inst.dome_number}). Tap Finish Install or Cancel Install.`,
          installation: inst,
        },
      };
    }
  }
  let tankRow = null;
  if (pending.tank) {
    tankRow = await validateTankExists(pending.tank);
  } else if (machine.active_tank_id) {
    const r = await pool.query(`SELECT * FROM tanks WHERE id = $1`, [Number(machine.active_tank_id)]);
    tankRow = r.rows[0] || null;
  }
  if (!tankRow || isTankDeleted(tankRow)) return null;
  // Legacy post-QA Dome Installed: refuse every phase (incl. Tank Complete).
  if (normalizeTankStatus(tankRow.status) === 'dome_installed') {
    return { ok: false, status: 409, body: tankProductionBlockBody(tankRow) };
  }
  const legacyExclusive = phase3.isDomeTankStatus(tankRow.status);
  const fabEligible = phase3.canStartDomeInstallOnTank(tankRow);
  if (!legacyExclusive && !fabEligible) return null;
  if (legacyExclusive && ph.code !== 'DOME_INSTALL') {
    return {
      ok: false,
      status: 409,
      body: {
        ok: false,
        error: 'dome_install_only',
        tank_number: tankRow.tank_number,
        message: `Tank ${tankRow.tank_number} is Ready for Dome Install. Tap Dome Install.`,
      },
    };
  }
  // FAB tanks: only intercept DOME_INSTALL (open picker); other phases use normal FAB flow.
  if (!legacyExclusive && ph.code !== 'DOME_INSTALL') return null;
  if (focusedSession && String(focusedSession.activity_code || '').toUpperCase() === 'DOME_INSTALL') {
    return {
      ok: false,
      status: 409,
      body: {
        ok: false,
        error: 'dome_install_active',
        tank_number: tankRow.tank_number,
        message: `Dome Install session is already open on Tank ${tankRow.tank_number}. Tap Finish Install or Cancel Install. The phase was not changed.`,
      },
    };
  }
  // FAB path requires an explicit piece so the dome attaches to the correct piece.
  let pieceForInstall =
    pending.piece != null && Number.isFinite(Number(pending.piece)) ? Number(pending.piece) : null;
  if (!legacyExclusive && pieceForInstall == null) {
    return {
      ok: false,
      status: 409,
      body: {
        ok: false,
        error: 'need_piece',
        tank_number: tankRow.tank_number,
        message: `Select a Piece on Tank ${tankRow.tank_number} before Dome Install.`,
      },
    };
  }
  if (legacyExclusive && pieceForInstall == null) pieceForInstall = 1;
  // Open picker without finishing Chop/Wind/etc. Confirm (dome_install_start) transitions later.
  const blocked = await phase3.tankInstallBlock(tankRow, {
    allowOpenFabWork: true,
    pieceNumber: pieceForInstall,
  });
  if (blocked) return blocked;
  const available = await phase3.listAvailableDomes({});
  if (!available.ok) return available;
  return {
    ok: true,
    status: 200,
    body: {
      ok: true,
      action: 'dome_install_select',
      tank_id: Number(tankRow.id),
      tank_number: tankRow.tank_number,
      piece_number: pieceForInstall,
      dome_install_exclusive: legacyExclusive,
      fab_phase_unchanged: true,
      domes: available.body.domes,
      diameters: available.body.diameters,
      pending: {
        tank: tankRow.tank_number,
        piece: pieceForInstall,
      },
      message: available.body.domes.length
        ? `Select the dome to install on Piece ${pieceForInstall}. Current FAB phase stays running until you confirm.`
        : 'No completed domes are available in Dome Inventory. Current FAB phase was not changed.',
    },
  };
}

/** Attach dome_install_available on normal FAB tank_selected responses. */
async function withDomeInstallAvailability(body, tankRow) {
  if (!body || !tankRow) return body;
  try {
    const eligible = phase3.canStartDomeInstallOnTank(tankRow);
    const domeState = body.dome_state || (await phase3.getTankDomeState(tankRow.id));
    const pieceCount = Math.min(8, Math.max(1, Number(tankRow.piece_count) || body.piece_count || 1));
    const installedPieces = new Set(
      ((domeState && domeState.installs) || [])
        .filter((i) => i && i.status === 'installed')
        .map((i) => Number(i.piece_number))
    );
    // Available while at least one piece can still receive a dome (piece-level).
    const available = Boolean(eligible && installedPieces.size < pieceCount);
    return {
      ...body,
      dome_install_available: available,
      dome_install_exclusive: false,
      dome_state: domeState,
    };
  } catch (_err) {
    return { ...body, dome_install_available: false };
  }
}

async function focusedDomeInstallForMachine(machine) {
  const s = await phase1.getOpenSession(machine.id);
  if (!s || String(s.activity_code || '').toUpperCase() !== 'DOME_INSTALL') return null;
  return phase3.installForSession(s.id);
}

async function mapOpenSessionsPayload(machineId, activeTankIdOptional) {
  const openRows = await phase1.getOpenSessionsForMachine(machineId);
  const open_sessions = [];
  for (const row of openRows) {
    open_sessions.push(await phase1.mapSession(row));
  }
  const activeTankId =
    activeTankIdOptional != null
      ? Number(activeTankIdOptional)
      : null;
  const tank_open_sessions = activeTankId
    ? open_sessions.filter((s) => Number(s.tank_id) === activeTankId)
    : open_sessions;
  const active_work = open_sessions.map((s) => ({
    tank_id: s.tank_id,
    tank_number: s.tank_number,
    piece_number: Number(s.piece_number) || 1,
    phase_code: s.phase_code || s.activity_code,
    phase_name: s.phase_name || s.activity_name,
    status: s.status,
    status_label: s.status_label,
    session_id: s.id,
  }));
  return { open_sessions, tank_open_sessions, active_work };
}

async function handleWindingScanAction(machine, body) {
  const barcode = body.barcode;
  const pendingIn = body.pending || {};
  let pending = {
    tank: pendingIn.tank || null,
    piece: pendingIn.piece != null ? Number(pendingIn.piece) : null,
  };
  if (pending.piece != null && (!Number.isInteger(pending.piece) || pending.piece < 1 || pending.piece > 8)) {
    pending.piece = null;
  }
  let parsed = phase1.parseScan(barcode);
  // Custom team barcodes (e.g. 10-WATER) do not use the TEAM- prefix. After reserved
  // scan types, look up the live teams.barcode so Manager edits are recognized immediately.
  // Bare tank numbers (typed in Manual entry) are also accepted when they match a tank.
  if (parsed.type === 'unknown') {
    const teamByBarcode = await phase1.getTeamByBarcode(barcode);
    if (teamByBarcode && Number(teamByBarcode.active)) {
      parsed = { type: 'team', value: phase1.normalizeTeamBarcode(barcode) };
    } else {
      const tankHit = await validateTankExists(barcode);
      if (tankHit && !isTankDeleted(tankHit)) {
        parsed = { type: 'tank', value: normalizeTankNumber(barcode) };
      }
    }
  }
  const openRows = await phase1.getOpenSessionsForMachine(machine.id);
  const session = await resolveWindingFocusedSession(machine, pending, openRows);
  let assignment = await phase1.getMachineAssignment(machine.id);
  const fabSimplified = await fabEmployees.machineIsFabSimplified(machine.id);
  // Simplified FAB: do NOT force team assignment on every scan. Tank entry works
  // without a team barcode. Internal team is assigned only at Confirm/START / Dome helpers.

  // Break / Lunch: legacy = all open tanks on this Winder.
  // Simplified FAB cards: scope to the selected tank + piece only.
  if (parsed.type === 'pause') {
    if (fabSimplified && (pending.tank || body.tank_id != null) && pending.piece != null) {
      const result = await phase1.pauseSelectedSession(machine, parsed.value, {
        tank_number: pending.tank || body.tank_number || null,
        tank_id: body.tank_id != null ? Number(body.tank_id) : null,
        piece_number: Number(pending.piece),
      });
      if (!result.ok) return result;
      return {
        ok: true,
        status: 200,
        body: { ok: true, fab_simplified: true, ...result.body, assignment },
      };
    }
    const result = await phase1.pauseSession(machine, parsed.value, {});
    if (!result.ok) return result;
    return { ok: true, status: 200, body: { ok: true, ...result.body, assignment } };
  }

  // Tank-specific Downtime (selected tank only).
  if (parsed.type === 'downtime') {
    const result = await phase1.pauseDowntimeSession(machine, {
      tank_number: pending.tank || (session && session.tank_number) || null,
      tank_id: body.tank_id != null ? Number(body.tank_id) : session ? Number(session.tank_id) : null,
      piece_number:
        pending.piece != null ? pending.piece : session && session.piece_number != null ? session.piece_number : null,
      reason_code: body.reason_code || body.downtime_reason || null,
      reason_note: body.reason_note || body.downtime_note || null,
    });
    if (!result.ok) return result;
    return { ok: true, status: 200, body: { ok: true, ...result.body, assignment } };
  }

  if (parsed.type === 'end_shift') {
    // Simplified FAB: End Shift is per production card (tank + piece), never machine-wide.
    if (fabSimplified) {
      const pieceNum =
        pending.piece != null
          ? Number(pending.piece)
          : body.piece_number != null
            ? Number(body.piece_number)
            : null;
      const tankId = body.tank_id != null ? Number(body.tank_id) : null;
      const tankNumber = pending.tank || body.tank_number || null;
      if ((!tankId && !tankNumber) || pieceNum == null) {
        return {
          ok: false,
          status: 409,
          body: {
            ok: false,
            error: 'need_card',
            message: 'End Shift from the production card (tank + piece).',
          },
        };
      }
      const result = await fabEmployees.endShiftForCard(machine, {
        tankId,
        tankNumber,
        pieceNumber: pieceNum,
      });
      if (!result.ok) return result;
      Object.assign(
        result.body,
        await mapOpenSessionsPayload(machine.id, result.body.tank_id || machine.active_tank_id)
      );
      return { ok: true, status: 200, body: result.body };
    }
    const result = await phase1.endShiftSession(machine, {});
    if (!result.ok) return result;
    return { ok: true, status: 200, body: { ok: true, ...result.body } };
  }

  if (parsed.type === 'alert') {
    const explicitTarget = Boolean(
      pending.tank || pending.piece != null || body.tank_id != null || body.session_id != null
    );
    let alertSession = session;
    if (body.session_id != null) {
      const requestedSessionId = Number(body.session_id);
      alertSession =
        openRows.find((r) => Number(r.id) === requestedSessionId && Number(r.machine_id) === Number(machine.id)) ||
        null;
      if (!alertSession) {
        return {
          ok: false,
          status: 409,
          body: {
            ok: false,
            error: 'invalid_qa_qc_target',
            message: 'QA/QC target session was not found on this machine.',
          },
        };
      }
    }
    if (explicitTarget) {
      if (!alertSession) {
        return {
          ok: false,
          status: 409,
          body: {
            ok: false,
            error: pending.piece == null && body.session_id == null ? 'need_piece' : 'invalid_qa_qc_target',
            message: 'Select the tank and piece before scanning QA/QC.',
          },
        };
      }
      if (body.tank_id != null && Number(alertSession.tank_id) !== Number(body.tank_id)) {
        return {
          ok: false,
          status: 409,
          body: { ok: false, error: 'qa_qc_target_mismatch', message: 'QA/QC target does not match the selected tank.' },
        };
      }
      if (pending.piece != null && Number(alertSession.piece_number || 1) !== Number(pending.piece)) {
        return {
          ok: false,
          status: 409,
          body: { ok: false, error: 'qa_qc_target_mismatch', message: 'QA/QC target does not match the selected piece.' },
        };
      }
      if (
        pending.tank &&
        String(alertSession.tank_number || '').toUpperCase() !== String(pending.tank).toUpperCase()
      ) {
        return {
          ok: false,
          status: 409,
          body: { ok: false, error: 'qa_qc_target_mismatch', message: 'QA/QC target does not match the selected tank.' },
        };
      }
    }
    const result = await phase1.createAlert(machine, barcode, alertSession, {
      notes: body.notes || body.issue_note || null,
      allowSessionFallback: !explicitTarget && !alertSession,
    });
    if (!result.ok) return result;
    if (result.body && result.body.alert && result.body.alert.id) {
      alertEmail.queueNewAlertEmail(result.body.alert.id);
    }
    return { ok: true, status: 200, body: { ok: true, ...result.body, assignment } };
  }

  if (parsed.type === 'qa_qc_resolve') {
    const explicitTarget = Boolean(
      pending.tank ||
        pending.piece != null ||
        body.tank_id != null ||
        body.session_id != null ||
        body.alert_id != null
    );
    if (explicitTarget && !session && body.alert_id == null && body.session_id == null && body.tank_id == null) {
      return {
        ok: false,
        status: 409,
        body: {
          ok: false,
          error: 'invalid_qa_qc_target',
          message: 'Select the tank and piece before resolving QA/QC.',
        },
      };
    }
    const result = await phase1.resolveQaQcForMachine(machine, {
      session: explicitTarget ? session || undefined : session || undefined,
      tank_id: body.tank_id != null ? Number(body.tank_id) : undefined,
      tank_number: pending.tank || undefined,
      piece_number: pending.piece != null ? Number(pending.piece) : undefined,
      session_id: body.session_id != null ? Number(body.session_id) : undefined,
      alert_id: body.alert_id != null ? Number(body.alert_id) : undefined,
      explicit_target: explicitTarget,
      allow_legacy_selection: !explicitTarget,
      resolution_note: body.resolution_note || body.notes || null,
      resolved_by: body.resolved_by || 'kiosk',
    });
    if (!result.ok) return result;
    if (result.body && result.body.alert && result.body.alert.id) {
      alertEmail.queueResolveAlertEmail(result.body.alert.id);
    }
    return { ok: true, status: 200, body: { ok: true, ...result.body, assignment } };
  }

  // Team scan: assign the team to this machine for the day.
  if (parsed.type === 'team') {
    if (fabSimplified) {
      return {
        ok: false,
        status: 409,
        body: {
          ok: false,
          error: 'fab_simplified_no_team',
          message: 'This machine uses individual employees. Confirm employees, then press START.',
        },
      };
    }
    const team = await phase1.getTeamByBarcode(parsed.value);
    if (!team || !Number(team.active)) {
      return { ok: false, status: 404, body: { ok: false, error: 'unknown_team', message: 'Unknown team barcode.' } };
    }
    if (fabEmployees.isInternalFabTeamBarcode(team.barcode)) {
      return {
        ok: false,
        status: 403,
        body: { ok: false, error: 'internal_team', message: 'That team cannot be selected manually.' },
      };
    }
    const newAssignment = await phase1.assignTeamToMachine(machine.id, team);
    return {
      ok: true,
      status: 200,
      body: { ok: true, action: 'team_assigned', assignment: newAssignment, pending: { tank: null } },
    };
  }

  // Resume: selected Downtime tank only, OR all Break/Lunch on Winder, OR all End Shift WIP.
  // Simplified FAB: always resume the selected card only (never the whole kiosk).
  // QA/QC uses Resolve QA/QC (not normal Resume).
  if (parsed.type === 'resume') {
    const selected =
      (pending.tank
        ? openRows.find((r) => {
            const tankMatch =
              String(r.tank_number || '').toUpperCase() === String(pending.tank).toUpperCase();
            if (!tankMatch) return false;
            if (pending.piece != null) return Number(r.piece_number || 1) === Number(pending.piece);
            return true;
          })
        : body.tank_id != null && pending.piece != null
          ? openRows.find(
              (r) =>
                Number(r.tank_id) === Number(body.tank_id) &&
                Number(r.piece_number || 1) === Number(pending.piece)
            )
          : null) || session;

    if (
      selected &&
      selected.status === 'stopped' &&
      phase1.isQaQcStopReason(selected.stop_reason)
    ) {
      return {
        ok: false,
        status: 409,
        body: {
          ok: false,
          error: 'use_resolve_qa_qc',
          message: 'This piece is on QA/QC. Scan QA_QC_RESOLVE or tap Resolve QA/QC.',
        },
      };
    }

    if (
      fabSimplified &&
      selected &&
      selected.status === 'stopped' &&
      (phase1.isDowntimeStopReason(selected.stop_reason) ||
        phase1.isWinderResumableStopReason(selected.stop_reason))
    ) {
      const result = await phase1.resumeSelectedSession(machine, {
        tank_id: Number(selected.tank_id),
        piece_number:
          pending.piece != null ? Number(pending.piece) : Number(selected.piece_number) || 1,
      });
      if (!result.ok) return result;
      return {
        ok: true,
        status: 200,
        body: { ok: true, fab_simplified: true, card_scoped: true, ...result.body, assignment },
      };
    }

    if (
      selected &&
      selected.status === 'stopped' &&
      phase1.isDowntimeStopReason(selected.stop_reason)
    ) {
      const result = await phase1.resumeSelectedSession(machine, {
        tank_id: Number(selected.tank_id),
        piece_number:
          pending.piece != null ? pending.piece : selected.piece_number != null ? selected.piece_number : null,
      });
      if (!result.ok) return result;
      return { ok: true, status: 200, body: { ok: true, ...result.body, assignment } };
    }

    const pausedOpen = openRows.filter(
      (s) => s.status === 'stopped' && phase1.isWinderResumableStopReason(s.stop_reason)
    );
    if (pausedOpen.length) {
      const result = await phase1.resumeSession(machine, {});
      if (!result.ok) return result;
      return { ok: true, status: 200, body: { ok: true, ...result.body, assignment } };
    }
    if (!assignment && fabSimplified) {
      const internal = await fabEmployees.ensureInternalFabTeam(machine);
      assignment = await phase1.assignTeamToMachine(machine.id, internal);
    }
    if (!assignment) {
      return { ok: false, status: 409, body: { ok: false, error: 'need_team', message: NEED_TEAM_MESSAGE } };
    }
    const domeResumed = await phase3.resumeEndShiftInstalls(machine, assignment);
    const domeResumeMsg = domeResumed.resumed.length
      ? `Dome Install resumed on Tank ${domeResumed.resumed.join(', ')}.`
      : null;
    const domeResumeOnly = () => ({
      ok: true,
      status: 200,
      body: {
        ok: true,
        action: 'resume',
        dome_install_resumed: domeResumed.resumed,
        message: domeResumeMsg,
        assignment,
        pending: { tank: null },
      },
    });
    // After End Shift: resume all WIP tanks on this Winder together.
    if (body.resume_all_wip === true || !pending.tank) {
      const allWip = await phase1.resumeAllEndShiftWipTanks(
        machine,
        {
          id: assignment.team_id,
          name: assignment.team_name,
          barcode: assignment.team_barcode,
          active: 1,
        },
        {}
      );
      if (allWip.ok) {
        const merged = { ok: true, ...allWip.body, assignment, pending: { tank: null } };
        if (domeResumeMsg) {
          merged.dome_install_resumed = domeResumed.resumed;
          merged.message = [allWip.body.message, domeResumeMsg].filter(Boolean).join(' ');
        }
        return { ok: true, status: 200, body: merged };
      }
      if (domeResumeMsg) return domeResumeOnly();
      if (!pending.tank) return allWip;
    }
    if (domeResumeMsg) {
      const pausedTankRow = await phase1.getPausedTankByNumber(pending.tank);
      if (!pausedTankRow) return domeResumeOnly();
    }
    if (!pending.tank) {
      return {
        ok: false,
        status: 409,
        body: { ok: false, error: 'need_tank', message: 'Scan the tank to resume its End Shift paused phase.' },
      };
    }
    const result = await phase1.resumePausedTank(machine, pending.tank, {
      id: assignment.team_id,
      name: assignment.team_name,
      barcode: assignment.team_barcode,
      active: 1,
    });
    if (!result.ok) return result;
    return { ok: true, status: 200, body: { ok: true, ...result.body, assignment, pending: { tank: null } } };
  }

  // Legacy: tank/phase require a day team assignment.
  // Simplified FAB: tank entry does NOT require a team barcode / assignment.
  // Simplified FAB Piece Complete and Tank Complete also do not require a current-day
  // team assignment. Internal FAB assignment is day-scoped, so a tank that started under
  // Phase-Based FAB (or whose assignment day rolled over) must still complete pieces and
  // release without a team scan. Simplified FAB rejects Team barcodes, so need_team here
  // would be a dead-end for operators.
  // Correction / Dome Install may continue an open card without a day assignment; if a
  // brand-new session must be started, ensure the internal FAB team (never a scanned Team).
  if ((parsed.type === 'tank' || parsed.type === 'phase') && !assignment) {
    const ph = parsed.type === 'phase' ? phase1.resolvePhase(parsed.value) : null;
    const simplifiedTankEntry = fabSimplified && parsed.type === 'tank';
    const simplifiedCompleteWithoutTeam =
      fabSimplified && parsed.type === 'phase' && ph && (ph.piece_complete || ph.completes);
    const simplifiedCardPhaseWithoutDayTeam =
      fabSimplified &&
      parsed.type === 'phase' &&
      ph &&
      (ph.code === 'CORRECTIONS' || ph.code === 'DOME_INSTALL');
    if (simplifiedCardPhaseWithoutDayTeam) {
      const internal = await fabEmployees.ensureInternalFabTeam(machine);
      assignment = await phase1.assignTeamToMachine(machine.id, internal);
    } else if (!simplifiedTankEntry && !simplifiedCompleteWithoutTeam) {
      return { ok: false, status: 409, body: { ok: false, error: 'need_team', message: NEED_TEAM_MESSAGE } };
    }
  }

  if (parsed.type === 'tank') {
    pending.tank = parsed.value;
    pending.piece = null;
    const tankRowRaw = await validateTankExists(pending.tank);
    if (!tankRowRaw) {
      return { ok: false, status: 404, body: tankNotFoundBody() };
    }
    // Persistent rework_required must survive End Shift; heal if a prior shift wiped it.
    const tankRow = (await phase1.ensurePersistentReworkStatus(tankRowRaw)) || tankRowRaw;
    if (!isTankDeleted(tankRow) && phase3.isDomeTankStatus(tankRow.status)) {
      return domeInstallTankSelected(machine, tankRow, assignment);
    }
    const tankBlock = tankProductionBlockBody(tankRow);
    if (tankBlock) {
      if (tankBlock.error === 'tank_archived') {
        tankBlock.message = 'This tank is completed. Restore it in Tank Management before use.';
      }
      return { ok: false, status: 403, body: tankBlock };
    }
    const pieceCount = Math.min(8, Math.max(1, Number(tankRow.piece_count) || 1));
    await phase1.ensureTankPieces(tankRow.id, pieceCount);
    const pieces = await phase1.getTankPieces(tankRow.id);
    const configuredPieces = pieces.filter((p) => Number(p.piece_number) <= pieceCount);
    // Always require explicit piece selection via the Piece Selection popup.
    pending.piece = null;
    // Multi-tank: if this tank already has an open session on this machine, switch focus to it.
    const openRows = await phase1.getOpenSessionsForMachine(machine.id);
    const match = openRows.find(
      (r) => String(r.tank_number || '').toUpperCase() === String(pending.tank).toUpperCase()
    );
    if (match) {
      await phase1.setMachineActiveTank(machine.id, match.tank_id);
      const tankSessions = openRows.filter((r) => Number(r.tank_id) === Number(match.tank_id));
      const reworkRequired = tankIsReworkRequired(tankRow);
      const latestFail = reworkRequired ? await latestTestFailureForTank(tankRow.id) : null;
      return {
        ok: true,
        status: 200,
        body: await withDomeInstallAvailability(
          {
            ok: true,
            action: 'tank_selected',
            assignment,
            pending,
            pieces: configuredPieces,
            piece_count: pieceCount,
            tank_status: normalizeTankStatus(tankRow.status),
            rework_required: reworkRequired,
            latest_failure_note: latestFail ? latestFail.failure_note : null,
            latest_test_failure: latestFail,
            open_sessions: await Promise.all(openRows.map((r) => phase1.mapSession(r))),
            tank_open_sessions: await Promise.all(tankSessions.map((r) => phase1.mapSession(r))),
            message: reworkRequired
              ? pieceCount === 1
                ? 'REWORK REQUIRED — select Piece, then Correction/phase.'
                : `REWORK REQUIRED — select Piece 1–${pieceCount}, then Correction/phase.`
              : pieceCount === 1
                ? 'Select Piece 1 for this tank.'
                : `Select Piece 1–${pieceCount} for this tank.`,
          },
          tankRow
        ),
      };
    }
    // Focus this tank on the kiosk even before a session starts so config polls
    // return the selected tank's pieces (needed for rework Piece modal).
    await phase1.setMachineActiveTank(machine.id, tankRow.id);
    const pausedTank = await phase1.getPausedTankByNumber(pending.tank);
    const resumablePhase =
      pausedTank && pausedTank.wip_phase_name ? pausedTank.wip_phase_name : null;
    const reworkRequired = tankIsReworkRequired(tankRow);
    const latestFail = reworkRequired ? await latestTestFailureForTank(tankRow.id) : null;
    return {
      ok: true,
      status: 200,
      body: await withDomeInstallAvailability(
        {
          ok: true,
          action: 'tank_selected',
          assignment,
          pending,
          pieces: configuredPieces,
          piece_count: pieceCount,
          tank_status: normalizeTankStatus(tankRow.status),
          rework_required: reworkRequired,
          latest_failure_note: latestFail ? latestFail.failure_note : null,
          latest_test_failure: latestFail,
          open_sessions: await Promise.all(openRows.map((r) => phase1.mapSession(r))),
          resumable_phase: resumablePhase,
          message: reworkRequired
            ? pieceCount === 1
              ? 'REWORK REQUIRED — select Piece, then Correction/phase.'
              : `REWORK REQUIRED — select Piece 1–${pieceCount}, then Correction/phase.`
            : pieceCount === 1
              ? 'Select Piece 1 for this tank.'
              : `Select Piece 1–${pieceCount} for this tank.`,
        },
        tankRow
      ),
    };
  }

  if (parsed.type === 'piece') {
    const pieceNum = Number(parsed.value);
    // Simplified FAB: piece selection after tank does not require a team barcode.
    if (!assignment && !fabSimplified) {
      return { ok: false, status: 409, body: { ok: false, error: 'need_team', message: NEED_TEAM_MESSAGE } };
    }
    let tankRow = null;
    if (pending.tank) {
      tankRow = await validateTankExists(pending.tank);
    } else if (machine.active_tank_id) {
      const r = await pool.query(`SELECT * FROM tanks WHERE id = $1`, [Number(machine.active_tank_id)]);
      tankRow = r.rows[0] || null;
    } else if (session) {
      const r = await pool.query(`SELECT * FROM tanks WHERE id = $1`, [Number(session.tank_id)]);
      tankRow = r.rows[0] || null;
    }
    if (!tankRow) {
      return {
        ok: false,
        status: 409,
        body: { ok: false, error: 'need_tank', message: 'Scan a tank before selecting a piece.' },
      };
    }
    tankRow = (await phase1.ensurePersistentReworkStatus(tankRow)) || tankRow;
    const resolved = await phase1.resolvePieceForTank(tankRow.id, pieceNum);
    if (!resolved.ok) return resolved;
    const domeInstallMode = !isTankDeleted(tankRow) && phase3.isDomeTankStatus(tankRow.status);
    const reworkAllowed = normalizeTankStatus(tankRow.status) === 'rework_required' || domeInstallMode;
    if (String(resolved.piece.status) === 'completed' && !reworkAllowed) {
      return {
        ok: false,
        status: 409,
        body: {
          ok: false,
          error: 'piece_completed',
          message: `Piece ${pieceNum} is already completed. Select another piece.`,
          pieces: resolved.pieces,
        },
      };
    }
    const conflict = await phase1.findOpenPieceSession(tankRow.id, pieceNum, machine.id);
    if (conflict) {
      return {
        ok: false,
        status: 409,
        body: {
          ok: false,
          error: 'piece_in_use',
          message: `Piece ${pieceNum} is currently being worked on by ${conflict.team_name || 'another team'} / ${conflict.machine_name || 'another winder'}.`,
          conflicting_team: conflict.team_name,
          conflicting_machine: conflict.machine_name,
        },
      };
    }
    // Cross-workflow: employees already assigned (not just running) on another Fabrication machine.
    {
      const staged = await fabCompat.findActiveWorkersOnPiece(pool, tankRow.id, pieceNum, machine.id);
      if (staged) {
        return {
          ok: false,
          status: 409,
          body: {
            ok: false,
            error: 'piece_in_use',
            message: `Piece ${pieceNum} is currently assigned to employees on ${staged.machine_name || 'another Fabrication machine'}.`,
            conflicting_machine: staged.machine_name,
          },
        };
      }
    }
    pending.tank = tankRow.tank_number;
    pending.piece = pieceNum;
    await pool.query(`UPDATE tanks SET current_piece_number = $1, updated_at = NOW() WHERE id = $2`, [
      pieceNum,
      tankRow.id,
    ]);
    await phase1.setMachineActiveTank(machine.id, tankRow.id);
    const existingOnMachine = await phase1.getOpenSessionForPiece(machine.id, tankRow.id, pieceNum);
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        action: 'piece_selected',
        piece_number: pieceNum,
        piece_id: resolved.piece.id,
        session: existingOnMachine ? await phase1.mapSession(existingOnMachine) : null,
        pieces: resolved.pieces.filter((p) => Number(p.piece_number) <= resolved.piece_count),
        piece_count: resolved.piece_count,
        assignment,
        pending,
        open_sessions: await Promise.all(openRows.map((r) => phase1.mapSession(r))),
        ...(domeInstallMode ? { dome_install_mode: true, tank_id: Number(tankRow.id) } : {}),
        message: existingOnMachine
          ? fabSimplified
            ? `Piece ${pieceNum} selected — Fabrication already in progress on this piece.`
            : `Piece ${pieceNum} selected — ${existingOnMachine.activity_name || existingOnMachine.activity_code} in progress. Scan a phase to change.`
          : domeInstallMode
            ? `Piece ${pieceNum} selected. Tap Dome Install.`
            : fabSimplified
              ? `Piece ${pieceNum} selected. Add employees, then Confirm.`
              : `Piece ${pieceNum} selected. Scan a phase to begin.`,
      },
    };
  }

  if (parsed.type === 'employee_out') {
    if (fabSimplified) {
      return {
        ok: true,
        status: 200,
        body: {
          ok: true,
          action: 'employee_out_prompt',
          fab_simplified: true,
          message: 'Select an active employee to mark out.',
        },
      };
    }
    if (!assignment) {
      return { ok: false, status: 409, body: { ok: false, error: 'need_team', message: NEED_TEAM_MESSAGE } };
    }
    const confirmer = confirmerFromBody(body);
    const employeeId =
      body.employee_id != null ? Number(body.employee_id) : confirmer ? confirmer.id : null;
    if (!Number.isInteger(employeeId) || employeeId <= 0) {
      return {
        ok: true,
        status: 200,
        body: {
          ok: true,
          action: 'employee_out_prompt',
          assignment,
          team: { id: Number(assignment.team_id), name: assignment.team_name },
          message: 'Select an active employee to mark out.',
        },
      };
    }
    const onShift = await phase1.listOpenShiftEmployeesForTeam(assignment.team_id);
    if (!onShift.some((e) => Number(e.id) === employeeId)) {
      return {
        ok: false,
        status: 409,
        body: {
          ok: false,
          error: 'not_on_shift',
          message: 'That employee is not currently on shift for this team.',
        },
      };
    }
    const out = await phase1.employeeOutFromTeam(employeeId, assignment.team_id, {
      source: 'kiosk_employee_out',
      reason: 'Kiosk employee out',
    });
    if (!out.ok) return out;
    return { ok: true, status: 200, body: { ok: true, ...out.body, assignment } };
  }

  if (parsed.type === 'phase') {
    const ph = phase1.resolvePhase(parsed.value);
    if (!ph) {
      return { ok: false, status: 400, body: { ok: false, error: 'validation', message: 'Unknown phase barcode.' } };
    }
    if (fabSimplified) {
      const allowed =
        ph.code === 'FAB_PRODUCTION' ||
        ph.code === 'CORRECTIONS' ||
        ph.code === 'DOME_INSTALL' ||
        ph.completes ||
        ph.piece_complete;
      if (!allowed) {
        return {
          ok: false,
          status: 409,
          body: {
            ok: false,
            error: 'fab_simplified_no_phase',
            message: 'Phases are removed on this machine. Use START for Fabrication Production, or Correction / Dome Install / Complete.',
          },
        };
      }
      if (ph.code === 'FAB_PRODUCTION') {
        return {
          ok: false,
          status: 409,
          body: {
            ok: false,
            error: 'use_fab_start',
            message: 'Confirm employees, then press START to begin Fabrication Production.',
          },
        };
      }
    }
    // Piece Complete / Tank Complete / Part Complete
    const focusedSession = await resolvePhaseTargetSession(machine, pending, openRows);
    const domeIntercept = await domeInstallPhaseIntercept(machine, ph, pending, focusedSession, body);
    if (domeIntercept) return domeIntercept;
    if (ph.piece_complete || ph.completes) {
      if (!focusedSession) {
        // Tank Complete after all pieces are done (no open session).
        if (ph.code === 'TANK_COMPLETE' || ph.code === 'PART_COMPLETE') {
          // Prefer the operator-selected tank (pending / body) over machine.active_tank_id.
          // Otherwise a leftover active_tank_id from another card can block Ready-for-Tank-Complete.
          let tankRow = null;
          if (pending.tank) {
            tankRow = await validateTankExists(pending.tank);
          } else if (body.tank_id != null && Number.isFinite(Number(body.tank_id))) {
            const r = await pool.query(`SELECT * FROM tanks WHERE id = $1`, [Number(body.tank_id)]);
            tankRow = r.rows[0] || null;
          } else if (machine.active_tank_id != null) {
            const r = await pool.query(`SELECT * FROM tanks WHERE id = $1`, [
              Number(machine.active_tank_id),
            ]);
            tankRow = r.rows[0] || null;
          }
          if (!tankRow) {
            return {
              ok: false,
              status: 409,
              body: {
                ok: false,
                error: 'no_session',
                message: 'No active session. Scan the tank first, then Tank Complete.',
              },
            };
          }
          const pieces = await phase1.getTankPieces(tankRow.id);
          const pieceCount = Math.min(8, Math.max(1, Number(tankRow.piece_count) || 1));
          const progress = phase1.computePieceProgress(pieces, pieceCount);
          if (!progress.all_pieces_complete) {
            return {
              ok: false,
              status: 409,
              body: {
                ok: false,
                error: 'pieces_incomplete',
                message:
                  'Complete all pieces before Tank Complete. Still needed: Piece ' +
                  progress.incomplete_pieces.join(', Piece ') +
                  '.',
                incomplete_pieces: progress.incomplete_pieces,
                pieces,
              },
            };
          }
          const confirmer = confirmerFromBody(body);
          const ts = nowIso();
          const fakeSession = {
            id: null,
            tank_id: tankRow.id,
            tank_number: tankRow.tank_number,
            team_id: assignment ? assignment.team_id : null,
            team_name: assignment ? assignment.team_name : null,
            piece_number: tankRow.current_piece_number || pieceCount,
          };
          const archived = await phase1.finishTankArchive(machine, fakeSession, {
            confirmedByEmployeeId: confirmer ? confirmer.id : null,
            confirmedByEmployeeName: confirmer ? confirmer.name : null,
          }, ts);
          return { ok: true, status: 200, body: { ok: true, ...archived.body, assignment } };
        }
        return {
          ok: false,
          status: 409,
          body: { ok: false, error: 'no_session', message: 'Start a phase before completing piece/tank.' },
        };
      }
      const confirmer = confirmerFromBody(body);
      const fin = await phase1.changePhase(machine, ph.barcode, {
        notes: body.notes || body.correction_note || null,
        confirmedByEmployeeId: confirmer ? confirmer.id : null,
        confirmedByEmployeeName: confirmer ? confirmer.name : null,
        forceTankComplete: ph.code === 'TANK_COMPLETE' || ph.code === 'PART_COMPLETE',
        pieceNumber:
          pending.piece != null
            ? pending.piece
            : focusedSession
              ? focusedSession.piece_number
              : null,
        tankId: focusedSession ? Number(focusedSession.tank_id) : null,
        session: focusedSession,
      });
      if (!fin.ok) return fin;
      const sessionsPayload = await mapOpenSessionsPayload(machine.id, machine.active_tank_id);
      return {
        ok: true,
        status: 200,
        body: {
          ok: true,
          ...fin.body,
          assignment,
          pending: { tank: pending.tank, piece: pending.piece },
          ...sessionsPayload,
        },
      };
    }
    // Existing session on SELECTED piece -> change phase. No session on selected piece -> start new.
    if (focusedSession) {
      const pendingTankNorm = pending.tank ? String(pending.tank).toUpperCase() : null;
      const sessionTankNorm = focusedSession.tank_number
        ? String(focusedSession.tank_number).toUpperCase()
        : null;
      if (pendingTankNorm && pendingTankNorm !== sessionTankNorm) {
        const pieceForStart =
          body.piece_number != null ? Number(body.piece_number) : pending.piece != null ? Number(pending.piece) : null;
        if (pieceForStart == null) {
          return {
            ok: false,
            status: 409,
            body: {
              ok: false,
              error: 'need_piece',
              message: 'Select a piece for the new tank before scanning a phase.',
              pending,
            },
          };
        }
        const startOther = await phase1.startSession(machine, {
          team: { id: assignment.team_id, name: assignment.team_name, barcode: assignment.team_barcode, active: 1 },
          tankNumber: pending.tank,
          phaseRaw: ph.barcode,
          pieceNumber: pieceForStart,
          notes: body.notes || null,
        });
        if (!startOther.ok) return startOther;
        const sessionsPayload = await mapOpenSessionsPayload(machine.id, machine.active_tank_id);
        return {
          ok: true,
          status: 200,
          body: {
            ok: true,
            ...startOther.body,
            assignment,
            pending: { tank: pending.tank, piece: pending.piece },
            ...sessionsPayload,
          },
        };
      }
      const ch = await phase1.changePhase(machine, ph.barcode, {
        notes: body.notes || body.correction_note || null,
        pieceNumber:
          pending.piece != null
            ? pending.piece
            : body.piece_number != null
              ? Number(body.piece_number)
              : focusedSession.piece_number,
        tankId: Number(focusedSession.tank_id),
        session: focusedSession,
        confirmedByEmployeeId: confirmerFromBody(body) ? confirmerFromBody(body).id : null,
        confirmedByEmployeeName: confirmerFromBody(body) ? confirmerFromBody(body).name : null,
      });
      if (!ch.ok) return ch;
      const sessionsPayload = await mapOpenSessionsPayload(machine.id, machine.active_tank_id);
      return {
        ok: true,
        status: 200,
        body: {
          ok: true,
          ...ch.body,
          assignment,
          pending: { tank: pending.tank, piece: pending.piece },
          ...sessionsPayload,
        },
      };
    }
    // No open session on selected piece — start new phase for pending tank+piece.
    let tankForStart = pending.tank;
    if (!tankForStart && machine.active_tank_id) {
      const r = await pool.query(`SELECT tank_number FROM tanks WHERE id = $1`, [Number(machine.active_tank_id)]);
      tankForStart = r.rows[0] ? r.rows[0].tank_number : null;
    }
    if (!tankForStart) {
      return {
        ok: false,
        status: 409,
        body: { ok: false, error: 'need_tank', message: 'Scan a tank before the phase.' },
      };
    }
    const pieceForStart =
      body.piece_number != null ? Number(body.piece_number) : pending.piece != null ? Number(pending.piece) : null;
    if (pieceForStart == null) {
      return {
        ok: false,
        status: 409,
        body: {
          ok: false,
          error: 'need_piece',
          message: 'Select a piece before scanning a phase.',
          pending,
        },
      };
    }
    const start = await phase1.startSession(machine, {
      team: { id: assignment.team_id, name: assignment.team_name, barcode: assignment.team_barcode, active: 1 },
      tankNumber: tankForStart,
      phaseRaw: ph.barcode,
      pieceNumber: pieceForStart,
      notes: body.notes || null,
    });
    if (!start.ok) return start;
    const sessionsPayload = await mapOpenSessionsPayload(machine.id, machine.active_tank_id);
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        ...start.body,
        assignment,
        pending: { tank: tankForStart, piece: pieceForStart },
        ...sessionsPayload,
      },
    };
  }

  const employee = await lookupActiveEmployeeByScan(barcode);
  if (employee) {
    if (fabSimplified) {
      if (!pending.tank || pending.piece == null) {
        return {
          ok: false,
          status: 409,
          body: {
            ok: false,
            error: 'need_tank_piece',
            message: 'Select tank and piece before adding employees.',
          },
        };
      }
      // Badge scan adds to pending employee selection (Confirm still required).
      return {
        ok: true,
        status: 200,
        body: {
          ok: true,
          action: 'fab_employee_scanned',
          fab_simplified: true,
          employee: {
            id: Number(employee.id),
            code: employee.code,
            name: employee.name,
          },
          message: `${employee.name} added. Confirm employees when ready.`,
        },
      };
    }
    if (!assignment) {
      return {
        ok: false,
        status: 409,
        body: { ok: false, error: 'need_team', message: 'Scan Team first.' },
      };
    }
    if (body.employee_out === true) {
      const out = await phase1.employeeOutFromTeam(employee.id, assignment.team_id, {
        source: 'kiosk_employee_out',
        reason: 'Kiosk employee out button',
      });
      if (!out.ok) return out;
      return {
        ok: true,
        status: 200,
        body: { ok: true, ...out.body, assignment },
      };
    }

    const activeShift = await phase1.getEmployeeActiveShiftTeam(employee.id);
    const currentTeamId = Number(assignment.team_id);
    if (activeShift && Number(activeShift.team_id) === currentTeamId) {
      return {
        ok: true,
        status: 200,
        body: {
          ok: true,
          action: 'employee_selected',
          employee: {
            id: Number(employee.id),
            code: employee.code,
            name: employee.name,
          },
          team: { id: currentTeamId, name: assignment.team_name },
          active_shift_team_id: currentTeamId,
          confirmation_line: `Selected Employee: ${employee.name}.`,
          confirmer: {
            id: Number(employee.id),
            code: employee.code,
            name: employee.name,
          },
          assignment,
        },
      };
    }

    const transfer = await phase1.transferEmployeeToTeam(employee.id, assignment.team_id, {
      source: 'kiosk_transfer',
      reason: 'Kiosk employee barcode scan',
    });
    if (!transfer.ok) return transfer;
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        ...transfer.body,
        // Also set confirmer for subsequent Piece/Tank Complete.
        confirmer: {
          id: Number(employee.id),
          code: employee.code,
          name: employee.name,
        },
        assignment,
      },
    };
  }

  return { ok: false, status: 400, body: { ok: false, error: 'unknown_barcode', message: 'Unrecognized barcode.' } };
}

app.get('/api/kiosk/winding/config', async (req, res) => {
  try {
    const machine = await windingMachineFromRequest(req);
    if (!machine || !Number(machine.active)) {
      return res.status(403).json({ ok: false, error: 'forbidden', message: 'Open a machine kiosk URL to use this screen.' });
    }
    if (rejectWrongKioskWorkflow(res, machine, 'winding')) return;
    const openRows = await phase1.getOpenSessionsForMachine(machine.id);
    const activeTankId = machine.active_tank_id != null ? Number(machine.active_tank_id) : null;
    let session =
      activeTankId != null
        ? openRows.find((r) => Number(r.tank_id) === activeTankId) || openRows[0] || null
        : openRows[0] || null;
    const mappedSession = session ? await phase1.mapSession(session) : null;
    const open_sessions = [];
    for (const row of openRows) {
      open_sessions.push(await phase1.mapSession(row));
    }
    let piecesTankId = session && session.tank_id ? Number(session.tank_id) : activeTankId;
    const phaseTimeSummary = piecesTankId
      ? await phase1.fetchTankPhaseTimeSummary(Number(piecesTankId))
      : [];
    let pieces = piecesTankId ? await phase1.getTankPieces(piecesTankId) : [];
    let piece_count = 0;
    let active_tank_number = null;
    let active_piece_number = null;
    let retained_fab_idle = false;
    let active_tank_dome_install = false;
    let active_tank_dome_install_available = false;
    if (piecesTankId) {
      const tankMeta = await pool.query(
        `SELECT tank_number, piece_count, status, deleted_at, fab_completed_at, current_piece_number
         FROM tanks WHERE id = $1`,
        [piecesTankId]
      );
      if (tankMeta.rows[0]) {
        const meta = tankMeta.rows[0];
        piece_count = Math.min(8, Math.max(1, Number(tankMeta.rows[0].piece_count) || 1));
        if (!meta.deleted_at) {
          const live = await phase3.tankLiveInstallStatus(piecesTankId);
          if (
            phase3.isDomeTankStatus(meta.status) &&
            !openRows.some((r) => Number(r.tank_id) === Number(piecesTankId))
          ) {
            // Legacy exclusive Ready-for-Dome mode
            active_tank_dome_install = !live || live.status !== 'installed';
          }
          if (phase3.canStartDomeInstallOnTank(meta)) {
            const domeState = await phase3.getTankDomeState(piecesTankId);
            const installedPieces = new Set(
              (domeState.installs || [])
                .filter((i) => i && i.status === 'installed')
                .map((i) => Number(i.piece_number))
            );
            active_tank_dome_install_available = installedPieces.size < piece_count;
          }
          // FAB retained focus: machine still points at this tank but no open session (post Dome Install).
          const statusKey = String(meta.status || '')
            .trim()
            .toLowerCase()
            .replace(/[\s-]+/g, '_');
          const fabStillOpen =
            !meta.fab_completed_at &&
            statusKey !== 'archived' &&
            statusKey !== 'completed' &&
            statusKey !== 'ready_for_assembly' &&
            !phase3.isDomeTankStatus(meta.status);
          const noOpenOnActiveTank = !openRows.some((r) => Number(r.tank_id) === Number(piecesTankId));
          if (
            activeTankId != null &&
            Number(piecesTankId) === Number(activeTankId) &&
            fabStillOpen &&
            noOpenOnActiveTank
          ) {
            retained_fab_idle = true;
            const curPiece = Number(meta.current_piece_number);
            if (Number.isInteger(curPiece) && curPiece >= 1 && curPiece <= 8) {
              active_piece_number = curPiece;
            }
          }
        }
        active_tank_number = tankMeta.rows[0].tank_number;
        await phase1.ensureTankPieces(piecesTankId, piece_count);
        pieces = (await phase1.getTankPieces(piecesTankId)).filter((p) => Number(p.piece_number) <= piece_count);
      }
    }
    const assignment = await phase1.getMachineAssignment(machine.id);
    const fabSimplified = await fabEmployees.machineIsFabSimplified(machine.id);
    const { rows: teamsRaw } = await pool.query(
      `SELECT id, name, barcode FROM teams WHERE active = 1 ORDER BY name ASC`
    );
    const teams = teamsRaw.filter((t) => !fabEmployees.isInternalFabTeamBarcode(t.barcode));
    let fab_shop_employees = [];
    let fab_confirmed = null;
    let fab_production_cards = [];
    if (fabSimplified) {
      fab_shop_employees = await fabEmployees.listFabricationShopEmployees();
      fab_confirmed = await fabEmployees.getConfirmedState(machine);
      fab_production_cards = await fabEmployees.listProductionCards(machine);
    }
    let open_qa_qc = null;
    if (mappedSession && mappedSession.tank_id) {
      try {
        open_qa_qc = await phase1.findOpenQaQcAlert(
          mappedSession.tank_id,
          mappedSession.piece_number != null ? mappedSession.piece_number : 1
        );
      } catch (_err) {
        open_qa_qc = null;
      }
    }
    const tank_open_sessions = activeTankId
      ? open_sessions.filter((s) => Number(s.tank_id) === activeTankId)
      : [];
    const active_work = open_sessions.map((s) => ({
      tank_id: s.tank_id,
      tank_number: s.tank_number,
      piece_number: Number(s.piece_number) || 1,
      phase_code: s.phase_code || s.activity_code,
      phase_name: s.phase_name || s.activity_name,
      status: s.status,
      status_label: s.status_label,
      session_id: s.id,
    }));
    const productionCounts = phase1.countActiveProduction(open_sessions);
    const phasesForKiosk = fabSimplified
      ? WINDING_PHASES.filter(
          (p) =>
            p.code === 'FAB_PRODUCTION' ||
            p.code === 'CORRECTIONS' ||
            p.code === 'DOME_INSTALL' ||
            p.completes ||
            p.piece_complete
        )
      : WINDING_PHASES.filter((p) => p.code !== 'FAB_PRODUCTION');
    return res.json({
      ok: true,
      workflow: 'winding_production',
      machine: mapWindingMachineResponse(machine),
      fab_simplified: fabSimplified,
      fab_shop_employees,
      fab_confirmed,
      fab_production_cards,
      teams,
      phases: phasesForKiosk,
      alerts: ALERT_TYPES,
      pause_actions: [PAUSE_REASONS.BREAK, PAUSE_REASONS.LUNCH],
      downtime_action: PAUSE_REASONS.DOWNTIME,
      downtime_reasons: DOWNTIME_REASON_OPTIONS,
      end_shift: PAUSE_REASONS.END_SHIFT,
      resume_barcode: 'RESUME',
      qa_qc_resolve_barcode: 'QA_QC_RESOLVE',
      employee_out_barcode: 'EMPLOYEE_OUT',
      // Simplified FAB never surfaces team assignment in the kiosk UI.
      assignment: fabSimplified ? null : assignment,
      session: mappedSession,
      open_sessions,
      tank_open_sessions,
      active_work,
      active_tank_count: productionCounts.active_tank_count,
      active_piece_count: productionCounts.active_piece_count,
      open_qa_qc,
      pieces,
      piece_count,
      active_tank_id: activeTankId,
      active_tank_number,
      active_piece_number,
      retained_fab_idle,
      active_tank_dome_install,
      active_tank_dome_install_available,
      phase_time_summary: phaseTimeSummary,
      dome_installs: await phase3.listMachineInstalls(machine.id),
    });
  } catch (err) {
    console.error('[winding config]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load winding kiosk.' });
  }
});

app.get('/api/kiosk/winding/domes/available', async (req, res) => {
  try {
    const machine = await windingMachineFromRequest(req);
    if (!machine || !Number(machine.active)) {
      return res.status(403).json({ ok: false, error: 'forbidden', message: 'Open a machine kiosk URL to use this screen.' });
    }
    if (rejectWrongKioskWorkflow(res, machine, 'winding')) return;
    const result = await phase3.listAvailableDomes({ search: req.query.search, diameter: req.query.diameter });
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('[winding domes available]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load available domes.' });
  }
});

/** Simplified FAB: confirm employees (does NOT start labor). */
app.post('/api/kiosk/winding/fab/confirm', async (req, res) => {
  try {
    const machine = await windingMachineFromRequest(req);
    if (!machine || !Number(machine.active)) {
      return res.status(403).json({ ok: false, error: 'forbidden', message: 'Open a machine kiosk URL to use this screen.' });
    }
    if (rejectWrongKioskWorkflow(res, machine, 'winding')) return;
    const body = req.body || {};
    const result = await fabEmployees.confirmEmployees(machine, {
      tankNumber: body.tank_number,
      pieceNumber: body.piece_number,
      employeeIds: body.employee_ids || body.employees,
    });
    if (!result.ok) return res.status(result.status || 400).json(result.body);
    // Assign internal team for the day so Dome Install / legacy helpers that need assignment work.
    const team = await fabEmployees.ensureInternalFabTeam(machine);
    await phase1.assignTeamToMachine(machine.id, team);
    return res.json(result.body);
  } catch (err) {
    console.error('[winding fab confirm]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not confirm employees.' });
  }
});

app.post('/api/kiosk/winding/fab/start', async (req, res) => {
  try {
    const machine = await windingMachineFromRequest(req);
    if (!machine || !Number(machine.active)) {
      return res.status(403).json({ ok: false, error: 'forbidden', message: 'Open a machine kiosk URL to use this screen.' });
    }
    if (rejectWrongKioskWorkflow(res, machine, 'winding')) return;
    const body = req.body || {};
    const result = await fabEmployees.startConfirmedProduction(machine, {
      tankNumber: body.tank_number,
      pieceNumber: body.piece_number,
      notes: body.notes || null,
    });
    if (!result.ok) return res.status(result.status || 400).json(result.body);
    const team = await fabEmployees.ensureInternalFabTeam(machine);
    await phase1.assignTeamToMachine(machine.id, team);
    Object.assign(result.body, await mapOpenSessionsPayload(machine.id, result.body.session && result.body.session.tank_id));
    return res.status(result.status || 200).json(result.body);
  } catch (err) {
    console.error('[winding fab start]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not start Fabrication production.' });
  }
});

app.post('/api/kiosk/winding/fab/employees/add', async (req, res) => {
  try {
    const machine = await windingMachineFromRequest(req);
    if (!machine || !Number(machine.active)) {
      return res.status(403).json({ ok: false, error: 'forbidden', message: 'Open a machine kiosk URL to use this screen.' });
    }
    if (rejectWrongKioskWorkflow(res, machine, 'winding')) return;
    const body = req.body || {};
    const result = await fabEmployees.addEmployee(machine, {
      tankId: body.tank_id,
      pieceNumber: body.piece_number,
      employeeId: body.employee_id,
    });
    if (!result.ok) return res.status(result.status || 400).json(result.body);
    return res.json(result.body);
  } catch (err) {
    console.error('[winding fab add employee]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not add employee.' });
  }
});

app.post('/api/kiosk/winding/fab/employees/remove', async (req, res) => {
  try {
    const machine = await windingMachineFromRequest(req);
    if (!machine || !Number(machine.active)) {
      return res.status(403).json({ ok: false, error: 'forbidden', message: 'Open a machine kiosk URL to use this screen.' });
    }
    if (rejectWrongKioskWorkflow(res, machine, 'winding')) return;
    const body = req.body || {};
    const result = await fabEmployees.removeEmployee(machine, {
      tankId: body.tank_id,
      pieceNumber: body.piece_number,
      employeeId: body.employee_id,
    });
    if (!result.ok) return res.status(result.status || 400).json(result.body);
    return res.json(result.body);
  } catch (err) {
    console.error('[winding fab remove employee]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not remove employee.' });
  }
});

app.get('/api/kiosk/winding/shift-employees', async (req, res) => {
  try {
    const machine = await windingMachineFromRequest(req);
    if (!machine || !Number(machine.active)) {
      return res.status(403).json({ ok: false, error: 'forbidden', message: 'Open a machine kiosk URL to use this screen.' });
    }
    if (rejectWrongKioskWorkflow(res, machine, 'winding')) return;
    if (await fabEmployees.machineIsFabSimplified(machine.id)) {
      const qTankId = req.query.tank_id != null ? Number(req.query.tank_id) : null;
      const qPiece = req.query.piece_number != null ? Number(req.query.piece_number) : null;
      let employees = [];
      if (Number.isInteger(qTankId) && qTankId > 0 && Number.isInteger(qPiece) && qPiece > 0) {
        const workers = await fabEmployees.loadOpenWorkers(qTankId, qPiece, machine.id);
        employees = (workers || []).map((e) => ({
          id: e.employee_id,
          code: e.code,
          name: e.name,
        }));
      } else {
        const state = await fabEmployees.getConfirmedState(machine);
        employees = (state.employees || []).map((e) => ({
          id: e.employee_id,
          code: e.code,
          name: e.name,
        }));
      }
      return res.json({
        ok: true,
        fab_simplified: true,
        assignment: null,
        team: { id: null, name: 'Fabrication' },
        tank_id: Number.isInteger(qTankId) ? qTankId : null,
        piece_number: Number.isInteger(qPiece) ? qPiece : null,
        employees,
      });
    }
    const assignment = await phase1.getMachineAssignment(machine.id);
    if (!assignment) {
      return res.status(409).json({ ok: false, error: 'need_team', message: NEED_TEAM_MESSAGE });
    }
    const employees = await phase1.listOpenShiftEmployeesForTeam(assignment.team_id);
    return res.json({
      ok: true,
      assignment,
      team: { id: Number(assignment.team_id), name: assignment.team_name },
      employees,
    });
  } catch (err) {
    console.error('[winding shift-employees]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load shift employees.' });
  }
});

app.post('/api/kiosk/winding/employee-out', async (req, res) => {
  try {
    const machine = await windingMachineFromRequest(req);
    if (!machine || !Number(machine.active)) {
      return res.status(403).json({ ok: false, error: 'forbidden', message: 'Open a machine kiosk URL to use this screen.' });
    }
    if (rejectWrongKioskWorkflow(res, machine, 'winding')) return;
    const employeeId = Number(req.body && req.body.employee_id);
    if (!Number.isInteger(employeeId) || employeeId <= 0) {
      return res.status(400).json({ ok: false, error: 'validation', message: 'employee_id required.' });
    }
    if (await fabEmployees.machineIsFabSimplified(machine.id)) {
      const bodyTankId = req.body && req.body.tank_id != null ? Number(req.body.tank_id) : null;
      const bodyPiece = req.body && req.body.piece_number != null ? Number(req.body.piece_number) : null;
      const state = await fabEmployees.getConfirmedState(machine);
      const tankId =
        Number.isInteger(bodyTankId) && bodyTankId > 0 ? bodyTankId : state.tank_id;
      const pieceNumber =
        Number.isInteger(bodyPiece) && bodyPiece > 0 ? bodyPiece : state.piece_number;
      if (!tankId || pieceNumber == null) {
        return res.status(409).json({
          ok: false,
          error: 'no_assignment',
          message: 'No confirmed Fabrication employees on this card.',
        });
      }
      const result = await fabEmployees.removeEmployee(machine, {
        tankId,
        pieceNumber,
        employeeId,
      });
      if (!result.ok) return res.status(result.status || 400).json(result.body);
      return res.json({ ok: true, fab_simplified: true, card_scoped: true, ...result.body });
    }
    const assignment = await phase1.getMachineAssignment(machine.id);
    if (!assignment) {
      return res.status(409).json({ ok: false, error: 'need_team', message: NEED_TEAM_MESSAGE });
    }
    const onShift = await phase1.listOpenShiftEmployeesForTeam(assignment.team_id);
    if (!onShift.some((e) => Number(e.id) === employeeId)) {
      return res.status(409).json({
        ok: false,
        error: 'not_on_shift',
        message: 'That employee is not currently on shift for this team.',
      });
    }
    const out = await phase1.employeeOutFromTeam(employeeId, assignment.team_id, {
      source: 'kiosk_employee_out',
      reason: 'Kiosk employee out',
    });
    if (!out.ok) {
      return res.status(out.status || 400).json(out.body);
    }
    return res.json({ ok: true, ...out.body, assignment });
  } catch (err) {
    console.error('[winding employee-out]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not mark employee out.' });
  }
});

app.post('/api/kiosk/winding/action', async (req, res) => {
  try {
    const machine = await windingMachineFromRequest(req);
    if (!machine || !Number(machine.active)) {
      return res.status(403).json({ ok: false, error: 'forbidden', message: 'Open a machine kiosk URL to use this screen.' });
    }
    if (rejectWrongKioskWorkflow(res, machine, 'winding')) return;
    const body = req.body || {};
    const action = String(body.action || '').trim().toLowerCase();
    let result;
    if (action === 'scan') {
      result = await handleWindingScanAction(machine, body);
    } else if (action === 'start') {
      if (await fabEmployees.machineIsFabSimplified(machine.id)) {
        result = await fabEmployees.startConfirmedProduction(machine, {
          tankNumber: body.tank_number,
          pieceNumber: body.piece_number != null ? Number(body.piece_number) : null,
          notes: body.notes || null,
        });
        if (result.ok) {
          const team = await fabEmployees.ensureInternalFabTeam(machine);
          await phase1.assignTeamToMachine(machine.id, team);
        }
      } else {
        result = await phase1.startSession(machine, {
          teamBarcode: body.team_barcode,
          tankNumber: body.tank_number,
          phaseRaw: body.phase,
          pieceNumber: body.piece_number != null ? Number(body.piece_number) : null,
        });
      }
    } else if (action === 'dome_install_start') {
      let assignment = await phase1.getMachineAssignment(machine.id);
      if (!assignment && (await fabEmployees.machineIsFabSimplified(machine.id))) {
        const team = await fabEmployees.ensureInternalFabTeam(machine);
        assignment = await phase1.assignTeamToMachine(machine.id, team);
      }
      result = await phase3.startInstall(machine, assignment, body);
      if (result.ok) {
        Object.assign(result.body, await mapOpenSessionsPayload(machine.id, result.body.tank_id), { assignment });
      }
    } else if (action === 'dome_install_finish' || action === 'dome_install_cancel') {
      result =
        action === 'dome_install_finish'
          ? await phase3.finishInstall(machine, body)
          : await phase3.cancelInstall(machine, body);
      if (result.ok) {
        const keepTank = result.body.keep_kiosk_tank === true;
        const keepTankId =
          result.body.tank_id != null
            ? Number(result.body.tank_id)
            : null;
        if (keepTank && keepTankId) {
          // FAB path: stay on this tank so Change Phase can continue without rescanning.
          await phase1.setMachineActiveTank(machine.id, keepTankId);
          const assignment = await phase1.getMachineAssignment(machine.id);
          Object.assign(
            result.body,
            await mapOpenSessionsPayload(machine.id, keepTankId),
            {
              assignment,
              pending: {
                tank: result.body.tank_number || null,
                piece: result.body.piece_number != null ? Number(result.body.piece_number) : null,
              },
            }
          );
        } else {
          // Legacy post-QA Ready-for-Dome path: clear focus when no open FAB session remains.
          await pool.query(
            `UPDATE machines SET active_tank_id = NULL
             WHERE id = $1 AND active_tank_id = (SELECT tank_id FROM dome_installations WHERE id = $2)
               AND NOT EXISTS (SELECT 1 FROM machine_sessions ms
                               WHERE ms.machine_id = $1 AND ms.tank_id = machines.active_tank_id AND ms.status IN ('running', 'stopped'))`,
            [machine.id, Number(body.installation_id)]
          );
          Object.assign(result.body, await mapOpenSessionsPayload(machine.id, null));
        }
      }
    } else if (
      (action === 'change_phase' || action === 'part_complete') &&
      (await focusedDomeInstallForMachine(machine))
    ) {
      return res.status(409).json({
        ok: false,
        error: 'dome_install_active',
        message: 'Dome Install in progress. Tap Finish Install or Cancel Install.',
      });
    } else if (action === 'change_phase') {
      if (await fabEmployees.machineIsFabSimplified(machine.id)) {
        const ph = phase1.resolvePhase(body.phase);
        const allowed =
          ph &&
          (ph.code === 'CORRECTIONS' ||
            ph.code === 'DOME_INSTALL' ||
            ph.code === 'FAB_PRODUCTION' ||
            ph.completes ||
            ph.piece_complete);
        if (!allowed) {
          return res.status(409).json({
            ok: false,
            error: 'fab_simplified_no_phase',
            message: 'Change Phase is not available on this machine. Use Correction, Dome Install, or Complete.',
          });
        }
      }
      const confirmer = confirmerFromBody(body);
      result = await phase1.changePhase(machine, body.phase, {
        notes: body.notes || body.correction_note || null,
        pieceNumber: body.piece_number,
        confirmedByEmployeeId: confirmer ? confirmer.id : null,
        confirmedByEmployeeName: confirmer ? confirmer.name : null,
        forceTankComplete: body.force_tank_complete === true,
      });
    } else if (action === 'switch_tank') {
      // Selection only: update machines.active_tank_id and return the existing open
      // tank+piece context. Does not start/stop/pause sessions or change labor.
      const tankId = Number(body.tank_id);
      if (!Number.isInteger(tankId) || tankId <= 0) {
        return res.status(400).json({ ok: false, error: 'validation', message: 'tank_id required.' });
      }
      const pieceNum =
        body.piece_number != null && body.piece_number !== ''
          ? Number(body.piece_number)
          : null;
      const sessionIdHint =
        body.session_id != null && body.session_id !== '' ? Number(body.session_id) : null;

      const openRows = await phase1.getOpenSessionsForMachine(machine.id);
      let targetRow = null;
      if (sessionIdHint != null && Number.isInteger(sessionIdHint) && sessionIdHint > 0) {
        targetRow =
          openRows.find(
            (r) =>
              Number(r.id) === sessionIdHint &&
              Number(r.tank_id) === tankId &&
              Number(r.machine_id) === Number(machine.id)
          ) || null;
      }
      if (!targetRow && pieceNum != null && Number.isInteger(pieceNum) && pieceNum >= 1) {
        targetRow =
          openRows.find(
            (r) =>
              Number(r.tank_id) === tankId && Number(r.piece_number || 1) === pieceNum
          ) || null;
      }
      if (!targetRow) {
        targetRow = openRows.find((r) => Number(r.tank_id) === tankId) || null;
      }
      if (!targetRow) {
        return res.status(404).json({
          ok: false,
          error: 'not_found',
          message: 'That tank/piece is not an active context on this winder.',
        });
      }

      const selectedPiece = Number(targetRow.piece_number) || 1;
      await phase1.setMachineActiveTank(machine.id, tankId);
      const mapped = await phase1.mapSession(targetRow);
      const mappedOpen = await mapOpenSessionsPayload(machine.id, tankId);
      let pieces = await phase1.getTankPieces(tankId);
      let piece_count = 1;
      const tankMeta = await pool.query(`SELECT tank_number, piece_count FROM tanks WHERE id = $1`, [
        tankId,
      ]);
      if (tankMeta.rows[0]) {
        piece_count = Math.min(8, Math.max(1, Number(tankMeta.rows[0].piece_count) || 1));
        pieces = pieces.filter((p) => Number(p.piece_number) <= piece_count);
      }
      let open_qa_qc = null;
      try {
        open_qa_qc = await phase1.findOpenQaQcAlert(tankId, selectedPiece);
      } catch (_err) {
        open_qa_qc = null;
      }
      const phaseTimeSummary = await phase1.fetchTankPhaseTimeSummary(tankId);
      result = {
        ok: true,
        body: {
          ok: true,
          action: 'switch_tank',
          message: `Selected Tank ${mapped.tank_number} · Piece ${selectedPiece}.`,
          session: mapped,
          pending: {
            tank: mapped.tank_number || null,
            piece: selectedPiece,
          },
          pieces,
          piece_count,
          open_qa_qc,
          phase_time_summary: phaseTimeSummary,
          ...mappedOpen,
        },
      };
    } else if (action === 'part_complete') {
      const confirmer = confirmerFromBody(body);
      result = await phase1.finishSession(machine, {
        confirmedByEmployeeId: confirmer ? confirmer.id : null,
        confirmedByEmployeeName: confirmer ? confirmer.name : null,
        forceTankComplete: true,
      });
    } else if (action === 'pause') {
      result = await phase1.pauseSession(machine, body.barcode || body.pause, {
        confirmed: body.confirmed === true,
      });
    } else if (action === 'resume') {
      result = await phase1.resumeSession(machine, { confirmed: body.confirmed === true });
    } else if (action === 'end_shift') {
      result = await phase1.endShiftSession(machine, { confirmed: body.confirmed === true });
    } else if (action === 'alert') {
      const pendingAlert = body.pending || {};
      const hasTarget =
        body.session_id != null ||
        body.alert_id != null ||
        body.tank_id != null ||
        pendingAlert.tank ||
        pendingAlert.piece != null ||
        body.piece_number != null;
      let session = null;
      if (body.session_id != null) {
        const openRows = await phase1.getOpenSessionsForMachine(machine.id);
        session =
          openRows.find(
            (r) => Number(r.id) === Number(body.session_id) && Number(r.machine_id) === Number(machine.id)
          ) || null;
        if (!session) {
          result = {
            ok: false,
            status: 409,
            body: {
              ok: false,
              error: 'invalid_qa_qc_target',
              message: 'QA/QC target session was not found on this machine.',
            },
          };
        }
      } else if (body.tank_id != null || pendingAlert.tank || body.piece_number != null || pendingAlert.piece != null) {
        const pieceNumber =
          body.piece_number != null
            ? Number(body.piece_number)
            : pendingAlert.piece != null
              ? Number(pendingAlert.piece)
              : null;
        if (pieceNumber == null) {
          result = {
            ok: false,
            status: 409,
            body: { ok: false, error: 'need_piece', message: 'Select the piece before scanning QA/QC.' },
          };
        } else if (body.tank_id != null) {
          session = await phase1.getOpenSessionForPiece(machine.id, Number(body.tank_id), pieceNumber);
        } else if (pendingAlert.tank) {
          const openRows = await phase1.getOpenSessionsForMachine(machine.id);
          const tankNorm = String(pendingAlert.tank).toUpperCase();
          session =
            openRows.find(
              (r) =>
                String(r.tank_number || '').toUpperCase() === tankNorm &&
                Number(r.piece_number || 1) === pieceNumber
            ) || null;
        }
        if (!result && !session) {
          result = {
            ok: false,
            status: 409,
            body: {
              ok: false,
              error: 'invalid_qa_qc_target',
              message: 'Select the tank and piece before scanning QA/QC.',
            },
          };
        }
      } else if (!hasTarget) {
        session = await phase1.getOpenSession(machine.id);
      }
      if (!result) {
        result = await phase1.createAlert(machine, body.barcode || body.alert || 'ALERT:QA_QC', session, {
          notes: body.notes || body.issue_note || null,
          allowSessionFallback: !hasTarget && !session,
        });
      }
      if (result.ok && result.body && result.body.alert && result.body.alert.id) {
        alertEmail.queueNewAlertEmail(result.body.alert.id);
      }
    } else if (action === 'resolve_qa_qc') {
      const pendingResolve = body.pending || {};
      const hasTarget =
        body.alert_id != null ||
        body.session_id != null ||
        body.tank_id != null ||
        body.tank_number ||
        pendingResolve.tank ||
        body.piece_number != null ||
        pendingResolve.piece != null;
      result = await phase1.resolveQaQcForMachine(machine, {
        alert_id: body.alert_id != null ? Number(body.alert_id) : undefined,
        session_id: body.session_id != null ? Number(body.session_id) : undefined,
        tank_id: body.tank_id != null ? Number(body.tank_id) : undefined,
        tank_number: body.tank_number || pendingResolve.tank || undefined,
        piece_number:
          body.piece_number != null
            ? Number(body.piece_number)
            : pendingResolve.piece != null
              ? Number(pendingResolve.piece)
              : undefined,
        require_explicit_target: true,
        explicit_target: Boolean(hasTarget),
        resolution_note: body.resolution_note || body.notes || null,
        resolved_by: body.resolved_by || 'kiosk',
      });
      if (result.ok && result.body && result.body.alert && result.body.alert.id) {
        alertEmail.queueResolveAlertEmail(result.body.alert.id);
      }
    } else if (action === 'restore_piece' || action === 'undo_piece_complete') {
      const confirmer = confirmerFromBody(body);
      result = await phase1.restorePiece(machine, {
        tankId: body.tank_id != null ? Number(body.tank_id) : null,
        tankNumber: body.tank_number || null,
        pieceNumber: body.piece_number != null ? Number(body.piece_number) : null,
        reason: body.reason || body.notes || null,
        confirmedByEmployeeId: confirmer ? confirmer.id : null,
        confirmedByEmployeeName: confirmer ? confirmer.name : null,
      });
    } else {
      return res.status(400).json({ ok: false, error: 'validation', message: 'Unknown action.' });
    }
    if (!result.ok) return res.status(result.status).json(result.body);
    return res.json(result.body);
  } catch (err) {
    console.error('[winding action]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not process action.' });
  }
});

async function domeKioskMachine(req, res) {
  const machine = await windingMachineFromRequest(req);
  if (!machine || !Number(machine.active)) {
    res.status(403).json({ ok: false, error: 'forbidden', message: 'Open a machine kiosk URL to use this screen.' });
    return null;
  }
  if (rejectWrongKioskWorkflow(res, machine, 'dome')) return null;
  return machine;
}

/**
 * Dome Shop scan input — same rules as the Assembly kiosk: TEAM adds / focuses a team card,
 * an EMPLOYEE badge joins or moves to the selected team card (temporary, this shift).
 * Lunch / Resume / End Shift are team-card buttons, not scans.
 */
async function handleDomeScanAction(machine, body) {
  const barcode = String(body.barcode || '').trim();
  if (!barcode) {
    return { ok: false, status: 400, body: { ok: false, error: 'validation', message: 'Barcode required.' } };
  }
  const keyword = barcode.toLowerCase().replace(/[\s-]+/g, '_');
  const parsed = phase1.parseScan(barcode);
  const forbidden = new Set(['start', 'stop', 'finish', 'complete', 'lunch', 'resume', 'end_shift', 'pause', 'break']);
  if (forbidden.has(keyword) || parsed.type === 'pause' || parsed.type === 'resume' || parsed.type === 'end_shift') {
    return {
      ok: false,
      status: 400,
      body: {
        ok: false,
        error: 'use_buttons',
        message: 'Use the buttons on the Team card for Lunch, Resume and End Shift. Scan only a TEAM or EMPLOYEE barcode.',
      },
    };
  }
  if (parsed.type === 'unknown' || parsed.type === 'team') {
    let team = await phase1.getTeamByBarcode(parsed.type === 'team' ? parsed.value : barcode);
    if (!team && typeof phase1.normalizeTeamBarcode === 'function') {
      const normalized = phase1.normalizeTeamBarcode(barcode);
      if (normalized && normalized !== barcode) team = await phase1.getTeamByBarcode(normalized);
    }
    if (team && Number(team.active)) {
      const { rows } = await pool.query(`SELECT department FROM teams WHERE id = $1`, [team.id]);
      return phase3.assignTeam(machine, { ...team, department: rows[0] ? rows[0].department : null });
    }
    if (parsed.type === 'team') {
      return { ok: false, status: 404, body: { ok: false, error: 'unknown_team', message: 'Unknown team barcode.' } };
    }
  }

  const employee = await lookupActiveEmployeeByScan(barcode);
  if (employee) {
    const assignment = await phase1.getMachineAssignment(machine.id);
    const selectedTeamId = Number(body.team_id != null ? body.team_id : body.teamId);
    const teamId = Number.isInteger(selectedTeamId) && selectedTeamId > 0 ? selectedTeamId : assignment ? assignment.team_id : null;
    if (!teamId) {
      return { ok: false, status: 409, body: { ok: false, error: 'need_team', message: 'Scan your Team barcode first.' } };
    }
    if (body.employee_out === true) {
      return phase3.employeeOut(machine, { employee_id: employee.id, team_id: teamId });
    }
    const moved = await phase2.moveEmployeeToAssemblyTeam(machine, {
      employee_id: employee.id,
      team_id: teamId,
      dome_kiosk: true,
      onMoved: (client, ctx) => phase3.handleEmployeeTeamMove(client, ctx),
    });
    if (!moved.ok) return moved;
    return { ok: true, status: 200, body: { ...moved.body, assignment } };
  }
  return {
    ok: false,
    status: 400,
    body: {
      ok: false,
      error: 'unknown_barcode',
      message: 'Unrecognized barcode. Scan a Team or employee badge.',
    },
  };
}

app.get('/api/kiosk/dome/config', async (req, res) => {
  try {
    const machine = await domeKioskMachine(req, res);
    if (!machine) return;
    const result = await phase3.getKioskConfig(machine);
    if (!result.ok) return res.status(result.status).json(result.body);
    const bulkheads = await phase3Bulkhead.listMachineBulkheads(machine);
    return res.status(result.status).json({
      ...result.body,
      bulkheads,
      max_bulkhead_workers: phase3Bulkhead.MAX_WORKERS,
    });
  } catch (err) {
    console.error('[dome config]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load the Dome Shop kiosk.' });
  }
});

app.post('/api/kiosk/dome/action', async (req, res) => {
  try {
    const machine = await domeKioskMachine(req, res);
    if (!machine) return;
    const body = req.body || {};
    const action = String(body.action || '').trim().toLowerCase();
    const handlers = {
      scan: () => handleDomeScanAction(machine, body),
      create_dome: () => phase3.createDome(machine, body),
      start_dome: () => phase3.startDome(machine, body),
      stop_dome: () => phase3.stopDome(machine, body),
      lunch: () => phase3.lunch(machine, body),
      resume: () => phase3.resume(machine, body),
      end_shift: () => phase3.endShift(machine, body),
      complete_dome: () => phase3.completeDome(machine, body),
      set_fabricators: () => phase3.setFabricators(machine, body),
      employee_out: () => phase3.employeeOut(machine, body),
      create_bulkhead: () => phase3Bulkhead.createBulkhead(machine, body),
      start_bulkhead: () => phase3Bulkhead.startBulkhead(machine, body),
      stop_bulkhead: () => phase3Bulkhead.stopBulkhead(machine, body),
      finish_bulkhead: () => phase3Bulkhead.finishBulkhead(machine, body),
      set_bulkhead_workers: () => phase3Bulkhead.setWorkers(machine, body),
    };
    if (!handlers[action]) {
      return res.status(400).json({ ok: false, error: 'validation', message: 'Unknown action.' });
    }
    const result = await handlers[action]();
    return res.status(result.status || (result.ok ? 200 : 400)).json(result.body);
  } catch (err) {
    console.error('[dome action]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not process action.' });
  }
});

async function handleAssemblyScanAction(machine, body) {
  const barcode = String(body.barcode || '').trim();
  if (!barcode) {
    return { ok: false, status: 400, body: { ok: false, error: 'validation', message: 'Barcode required.' } };
  }

  // Assembly scan input is TEAM / EMPLOYEE only — never tank action keywords.
  const keyword = barcode
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const forbidden = new Set([
    'confirm_tank',
    'confirm',
    'start',
    'stop',
    'finish',
    'start_work',
    'stop_work',
    'assembly_complete',
    'start_testing',
    'start_correction',
    'test_pass',
    'test_fail',
    'pass',
    'fail',
    'break',
    'lunch',
    'end_shift',
    'pause',
  ]);
  if (forbidden.has(keyword)) {
    return {
      ok: false,
      status: 400,
      body: {
        ok: false,
        error: 'use_buttons',
        message: 'Use the on-screen buttons for tank actions. Scan only a TEAM or EMPLOYEE barcode.',
      },
    };
  }

  let team = await phase1.getTeamByBarcode(barcode);
  if (!team) {
    const normalized = typeof phase1.normalizeTeamBarcode === 'function' ? phase1.normalizeTeamBarcode(barcode) : null;
    if (normalized && normalized !== barcode) {
      team = await phase1.getTeamByBarcode(normalized);
    }
  }
  if (team && Number(team.active)) {
    const result = await phase2.assignTeamToMachine(machine.id, team);
    return result;
  }

  const employee = await lookupActiveEmployeeByScan(barcode);
  if (employee) {
    const assignment = await phase1.getMachineAssignment(machine.id);
    const selectedTeamId = Number(body.team_id != null ? body.team_id : body.teamId);
    if (!assignment && !(Number.isInteger(selectedTeamId) && selectedTeamId > 0)) {
      return {
        ok: false,
        status: 409,
        body: { ok: false, error: 'need_team', message: NEED_TEAM_MESSAGE },
      };
    }
    if (body.employee_out === true && assignment) {
      const stageOut = await phase2.employeeOutFromStage(machine, { employee_id: employee.id });
      if (stageOut.ok) return stageOut;
      const out = await phase1.employeeOutFromTeam(employee.id, assignment.team_id, {
        source: 'assembly_kiosk_employee_out',
        reason: 'Assembly kiosk employee out',
      });
      if (!out.ok) return out;
      return { ok: true, status: 200, body: { ok: true, ...out.body, assignment } };
    }
    // Employee scan joins / moves to the SELECTED Assembly team card (temporary, this shift).
    const moved = await phase2.moveEmployeeToAssemblyTeam(machine, {
      employee_id: employee.id,
      team_id: Number.isInteger(selectedTeamId) && selectedTeamId > 0 ? selectedTeamId : assignment.team_id,
    });
    if (!moved.ok) return moved;
    return { ok: true, status: 200, body: { ...moved.body, assignment } };
  }

  return {
    ok: false,
    status: 400,
    body: {
      ok: false,
      error: 'unknown_barcode',
      message: 'Unrecognized barcode. Scan a Team or employee badge only.',
    },
  };
}

app.get('/api/kiosk/assembly/config', async (req, res) => {
  try {
    const machine = await assemblyMachineFromRequest(req);
    if (!machine || !Number(machine.active)) {
      const any = await windingMachineFromRequest(req);
      if (any && !isAssemblyTestingMachine(any)) {
        return res.status(409).json({
          ok: false,
          error: 'wrong_workflow',
          message: 'This machine is Winding. Open the winding kiosk.',
          workflow: machineWorkflow(any),
        });
      }
      return res.status(403).json({
        ok: false,
        error: 'forbidden',
        message: 'Open an assembly machine kiosk URL to use this screen.',
      });
    }
    const result = await phase2.getMachineConfig(machine.id);
    if (!result.ok) return res.status(result.status).json(result.body);
    const body = { ...result.body };
    // Attach installed bulkhead summary onto each team tank card (Task 5).
    try {
      const tankIds = [];
      for (const team of body.active_teams || []) {
        for (const t of team.tanks || []) {
          if (t && t.id != null) tankIds.push(Number(t.id));
        }
      }
      if (tankIds.length) {
        const bhMap = await phase3Bulkhead.tankBulkheadSummaries(tankIds);
        for (const team of body.active_teams || []) {
          for (const t of team.tanks || []) {
            const s = bhMap.get(Number(t.id));
            if (s) t.bulkhead_summary = s;
          }
        }
      }
    } catch (err) {
      console.warn('[assembly config] bulkhead summaries (noncritical):', err.message);
    }

    // Tank-based employee workflow (one card per tank; no Team barcode required).
    let assembly_tank_cards = [];
    let assembly_shop_employees = [];
    let assembly_employee_mode = false;
    let shop_assignment_ready = false;
    try {
      shop_assignment_ready = await isEmployeeShopsReady();
    } catch (_err) {
      shop_assignment_ready = false;
    }
    // Always load the employee picker list (Dome-style). Do not gate on tank-worker tables —
    // an empty dropdown with a redesigned UI usually means this list never loaded.
    try {
      assembly_shop_employees = await assemblyEmployees.listAssemblyShopEmployees();
    } catch (err) {
      console.warn('[assembly config] shop employees (noncritical):', err.message);
      assembly_shop_employees = [];
    }
    try {
      assembly_employee_mode = await assemblyEmployees.isReady();
      if (assembly_employee_mode) {
        assembly_tank_cards = await assemblyEmployees.listAssemblyTankCards(machine.id);
        const cardIds = assembly_tank_cards.map((t) => Number(t.id)).filter((n) => n > 0);
        if (cardIds.length) {
          const bhMap = await phase3Bulkhead.tankBulkheadSummaries(cardIds);
          for (const t of assembly_tank_cards) {
            const s = bhMap.get(Number(t.id));
            if (s) t.bulkhead_summary = s;
          }
        }
      }
    } catch (err) {
      console.warn('[assembly config] tank employees (noncritical):', err.message);
    }

    // Keep eligible_tanks / confirmed_tanks from getMachineConfig (dropdown = FAB-ready only).
    return res.json({
      ...body,
      assembly_employee_mode,
      assembly_shop_employees,
      assembly_tank_cards,
      shop_assignment_ready,
      workflow: 'assembly_testing',
      pause_actions: ['BREAK', 'LUNCH'],
      end_shift: 'END_SHIFT',
    });
  } catch (err) {
    console.error('[assembly config]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load assembly kiosk.' });
  }
});

/**
 * Dedicated CONFIRM TANK — Assembly Duration only (no labor).
 * Called only by the CONFIRM TANK button. Not part of scan or /action dispatcher.
 */
app.post('/api/kiosk/assembly/confirm-tank', async (req, res) => {
  try {
    const machine = await assemblyMachineFromRequest(req);
    if (!machine || !Number(machine.active)) {
      const any = await windingMachineFromRequest(req);
      if (any && !isAssemblyTestingMachine(any)) {
        return res.status(409).json({
          ok: false,
          error: 'wrong_workflow',
          message: 'This machine is Winding. Open the winding kiosk.',
          workflow: machineWorkflow(any),
        });
      }
      return res.status(403).json({
        ok: false,
        error: 'forbidden',
        message: 'Open an assembly machine kiosk URL to use this screen.',
      });
    }
    if (typeof phase2.confirmTank !== 'function') {
      return res.status(500).json({
        ok: false,
        error: 'not_implemented',
        message: 'Confirm Tank is unavailable. Restart the server to load Phase 2 confirmTank.',
      });
    }
    const body = req.body || {};
    const tankId = body.tank_id != null ? body.tank_id : body.tankId;
    const teamId = body.team_id != null ? body.team_id : body.teamId;
    console.log('[assembly confirm-tank]', { machine_id: machine.id, tank_id: tankId, team_id: teamId });
    const result = await phase2.confirmTank(machine, { tank_id: tankId, tankId, team_id: teamId });
    if (!result.ok) return res.status(result.status || 400).json(result.body);
    return res.json(result.body);
  } catch (err) {
    console.error('[assembly confirm-tank]', err);
    return res.status(500).json({
      ok: false,
      error: 'server_error',
      message: err && err.message ? `Confirm tank failed: ${err.message}` : 'Could not confirm tank.',
    });
  }
});

/**
 * Dedicated CONFIRM TEST — QA selects tank into Testing section (no labor, no start yet).
 */
app.post('/api/kiosk/assembly/confirm-test', async (req, res) => {
  try {
    const machine = await assemblyMachineFromRequest(req);
    if (!machine || !Number(machine.active)) {
      const any = await windingMachineFromRequest(req);
      if (any && !isAssemblyTestingMachine(any)) {
        return res.status(409).json({
          ok: false,
          error: 'wrong_workflow',
          message: 'This machine is Winding. Open the winding kiosk.',
          workflow: machineWorkflow(any),
        });
      }
      return res.status(403).json({
        ok: false,
        error: 'forbidden',
        message: 'Open an assembly machine kiosk URL to use this screen.',
      });
    }
    if (typeof phase2.confirmTest !== 'function') {
      return res.status(500).json({
        ok: false,
        error: 'not_implemented',
        message: 'Confirm Test is unavailable. Restart the server to load Phase 2 confirmTest.',
      });
    }
    const body = req.body || {};
    const tankId = body.tank_id != null ? body.tank_id : body.tankId;
    console.log('[assembly confirm-test]', { machine_id: machine.id, tank_id: tankId });
    const result = await phase2.confirmTest(machine, { tank_id: tankId, tankId });
    if (!result.ok) return res.status(result.status || 400).json(result.body);
    return res.json(result.body);
  } catch (err) {
    console.error('[assembly confirm-test]', err);
    return res.status(500).json({
      ok: false,
      error: 'server_error',
      message: err && err.message ? `Confirm test failed: ${err.message}` : 'Could not confirm test.',
    });
  }
});

app.get('/api/kiosk/assembly/shift-employees', async (req, res) => {
  try {
    const machine = await assemblyMachineFromRequest(req);
    if (!machine || !Number(machine.active)) {
      return res.status(403).json({
        ok: false,
        error: 'forbidden',
        message: 'Open an assembly machine kiosk URL to use this screen.',
      });
    }
    const assignment = await phase1.getMachineAssignment(machine.id);
    const teamIdRaw = req.query.team_id != null ? Number(req.query.team_id) : null;
    const teamId =
      Number.isInteger(teamIdRaw) && teamIdRaw > 0
        ? teamIdRaw
        : assignment
          ? Number(assignment.team_id)
          : null;
    if (!teamId) {
      return res.status(409).json({ ok: false, error: 'need_team', message: NEED_TEAM_MESSAGE });
    }
    const employees = await phase1.listOpenShiftEmployeesForTeam(teamId);
    return res.json({
      ok: true,
      assignment: assignment || { team_id: teamId },
      team: { id: teamId },
      team_id: teamId,
      employees,
    });
  } catch (err) {
    console.error('[assembly shift-employees]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load shift employees.' });
  }
});

app.post('/api/kiosk/assembly/employee-out', async (req, res) => {
  try {
    const machine = await assemblyMachineFromRequest(req);
    if (!machine || !Number(machine.active)) {
      return res.status(403).json({
        ok: false,
        error: 'forbidden',
        message: 'Open an assembly machine kiosk URL to use this screen.',
      });
    }
    const assignment = await phase1.getMachineAssignment(machine.id);
    // Employee Out on a Team Card applies to that card's team, not the last-scanned team.
    const cardTeamId = Number(req.body && req.body.team_id);
    const outTeamId =
      Number.isInteger(cardTeamId) && cardTeamId > 0 ? cardTeamId : assignment ? Number(assignment.team_id) : null;
    if (!outTeamId) {
      return res.status(409).json({ ok: false, error: 'need_team', message: NEED_TEAM_MESSAGE });
    }
    const employeeId = Number(req.body && req.body.employee_id);
    if (!Number.isInteger(employeeId) || employeeId <= 0) {
      return res.status(400).json({ ok: false, error: 'validation', message: 'employee_id required.' });
    }
    const stageOut = await phase2.employeeOutFromStage(machine, { employee_id: employeeId });
    if (stageOut.ok) {
      return res.json({ ...stageOut.body, assignment });
    }
    const onShift = await phase1.listOpenShiftEmployeesForTeam(outTeamId);
    if (!onShift.some((e) => Number(e.id) === employeeId)) {
      return res.status(409).json({
        ok: false,
        error: 'not_on_shift',
        message: 'That employee is not currently on shift for this team.',
      });
    }
    const out = await phase1.employeeOutFromTeam(employeeId, outTeamId, {
      source: 'assembly_kiosk_employee_out',
      reason: 'Assembly kiosk employee out',
    });
    if (!out.ok) return res.status(out.status || 400).json(out.body);
    return res.json({ ok: true, ...out.body, assignment });
  } catch (err) {
    console.error('[assembly employee-out]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not mark employee out.' });
  }
});

app.post('/api/kiosk/assembly/action', async (req, res) => {
  try {
    const machine = await assemblyMachineFromRequest(req);
    if (!machine || !Number(machine.active)) {
      const any = await windingMachineFromRequest(req);
      if (any && !isAssemblyTestingMachine(any)) {
        return res.status(409).json({
          ok: false,
          error: 'wrong_workflow',
          message: 'This machine is Winding. Open the winding kiosk.',
          workflow: machineWorkflow(any),
        });
      }
      return res.status(403).json({
        ok: false,
        error: 'forbidden',
        message: 'Open an assembly machine kiosk URL to use this screen.',
      });
    }
    const body = req.body || {};
    const action = String(body.action || '')
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
    let result;

    if (action === 'scan') {
      result = await handleAssemblyScanAction(machine, body);
    } else if (action === 'confirm_tank' || action === 'confirm') {
      // CONFIRM TANK must use POST /api/kiosk/assembly/confirm-tank — not this dispatcher.
      return res.status(400).json({
        ok: false,
        error: 'use_confirm_endpoint',
        message: 'Use the CONFIRM TANK button (dedicated confirm API). Do not send confirm_tank through /action.',
      });
    } else if (action === 'confirm_tank_employees') {
      result = await assemblyEmployees.confirmTankWithEmployees(machine, {
        tank_id: body.tank_id,
        employee_ids: body.employee_ids || body.employees,
        performed_by: 'assembly_kiosk',
      });
    } else if (action === 'manage_tank_employees' || action === 'set_tank_employees') {
      result = await assemblyEmployees.manageTankEmployees(machine, {
        tank_id: body.tank_id,
        add_employee_ids: body.add_employee_ids || body.add,
        remove_employee_ids: body.remove_employee_ids || body.remove,
        performed_by: 'assembly_kiosk',
      });
    } else if (action === 'move_employee_tank') {
      result = await assemblyEmployees.moveEmployeeBetweenTanks(machine, {
        employee_id: body.employee_id,
        from_tank_id: body.from_tank_id,
        to_tank_id: body.to_tank_id,
        performed_by: 'assembly_kiosk',
      });
    } else if (action === 'start_work' || action === 'start') {
      const useTankWorkers =
        body.use_tank_workers === true ||
        body.tank_workers === true ||
        body.card_mode === 'tank_employees' ||
        (body.team_id == null && body.teamId == null && body.tank_id != null);
      result = await phase2.startWork(machine, {
        tank_id: body.tank_id,
        stage: body.stage || 'ASSEMBLY',
        team_id: body.team_id != null ? body.team_id : body.teamId,
        employee_ids: body.employee_ids,
        use_tank_workers: useTankWorkers,
        card_mode: body.card_mode || null,
        employee: confirmerFromBody(body),
      });
    } else if (action === 'stop_work' || action === 'stop') {
      result = await phase2.stopWork(machine, {
        tank_id: body.tank_id,
        team_id: body.team_id != null ? body.team_id : body.teamId,
      });
    } else if (action === 'assembly_complete' || action === 'finish') {
      result = await phase2.assemblyComplete(machine, {
        tank_id: body.tank_id,
        team_id: body.team_id != null ? body.team_id : body.teamId,
        employee: confirmerFromBody(body),
      });
    } else if (action === 'remove_from_assembly') {
      result = await phase2.removeTankFromAssembly(body.tank_id, {
        reason: body.reason || 'Schedule change — removed from the Assembly shop.',
        performed_by: 'assembly_kiosk',
        machine_id: machine.id,
        team_id: body.team_id != null ? body.team_id : body.teamId,
      });
    } else if (action === 'restore_to_assembly') {
      result = await phase2.restoreTankToAssembly(body.tank_id, {
        reason: body.reason || 'Accidental Assembly Finish reversed before QA started.',
        performed_by: 'assembly_kiosk',
        machine_id: machine.id,
      });
    } else if (action === 'return_removed_to_assembly') {
      result = await phase2.returnRemovedTankToAssembly(body.tank_id, {
        performed_by: 'assembly_kiosk',
        machine_id: machine.id,
      });
    } else if (action === 'list_available_bulkheads') {
      result = await phase3Bulkhead.listAvailableBulkheads({ search: body.search });
    } else if (action === 'install_bulkhead') {
      result = await phase3Bulkhead.installBulkheadOnTank(
        { tank_id: body.tank_id, bulkhead_id: body.bulkhead_id },
        'assembly_kiosk'
      );
    } else if (action === 'start_testing' || action === 'test_pass' || action === 'test_fail' || action === 'start_correction') {
      return res.status(403).json({
        ok: false,
        error: 'use_qa_kiosk',
        message: 'QA/Testing actions are only available on the QA/QC kiosk.',
      });
    } else if (action === 'pause' || action === 'break' || action === 'lunch') {
      const reason =
        action === 'break' ? 'BREAK' : action === 'lunch' ? 'LUNCH' : String(body.reason || 'PAUSE').trim() || 'PAUSE';
      const tankId = body.tank_id != null ? Number(body.tank_id) : null;
      if (Number.isInteger(tankId) && tankId > 0 && action === 'lunch') {
        // Tank-scoped lunch: stop THIS tank's Assembly labor only, keep employee assignments.
        // Tag notes=LUNCH so labor reports exclude the pause and refresh can recover RESUME.
        const stopped = await phase2.stopWork(machine, { tank_id: tankId, notes: 'LUNCH' });
        const lunchFlag = await assemblyEmployees.setKioskTankLunch(machine.id, tankId, true);
        if (
          (stopped.ok ||
            (stopped.body && ['no_session', 'not_found'].includes(String(stopped.body.error)))) &&
          lunchFlag.ok
        ) {
          result = {
            ok: true,
            status: 200,
            body: {
              ok: true,
              action: 'pause_station',
              reason: 'LUNCH',
              tank_id: tankId,
              stopped_sessions: (stopped.body && stopped.body.session) || null,
              message: 'Tank on Lunch — this tank card only. Press Resume when ready.',
            },
          };
        } else if (!lunchFlag.ok) {
          result = lunchFlag;
        } else {
          result = stopped;
        }
      } else {
        result = await phase2.pauseStationLabor(machine, reason, {
          team_id: body.team_id != null ? body.team_id : body.teamId,
        });
      }
    } else if (action === 'resume') {
      const tankId = body.tank_id != null ? Number(body.tank_id) : null;
      if (Number.isInteger(tankId) && tankId > 0) {
        // Resume labor FIRST; only clear lunch status after success so RESUME stays visible
        // if start fails (busy employees / no roster). Does not touch other tanks.
        result = await phase2.startWork(machine, {
          tank_id: tankId,
          stage: 'ASSEMBLY',
          use_tank_workers: true,
          card_mode: 'tank_employees',
          employee: confirmerFromBody(body),
        });
        if (!result.ok && result.body && result.body.error === 'session_active') {
          await assemblyEmployees.setKioskTankLunch(machine.id, tankId, false);
          result = {
            ok: true,
            status: 200,
            body: {
              ok: true,
              action: 'resume_station',
              tank_id: tankId,
              message: 'Tank resumed from Lunch.',
            },
          };
        } else if (result.ok) {
          await assemblyEmployees.setKioskTankLunch(machine.id, tankId, false);
          result = {
            ok: true,
            status: 200,
            body: {
              ...result.body,
              action: 'resume_station',
              tank_id: tankId,
              message: 'Tank resumed — Assembly labor continues for this card.',
            },
          };
        }
        // On failure (no_roster / employee_busy / etc.): keep lunch status so RESUME remains.
      } else {
        result = await phase2.resumeStationLabor(machine, {
          team_id: body.team_id != null ? body.team_id : body.teamId,
        });
      }
    } else if (action === 'employee_out') {
      const tankId = body.tank_id != null ? Number(body.tank_id) : null;
      // Tank-card Employee Out = stop working on THIS tank only (not overall shift).
      if (Number.isInteger(tankId) && tankId > 0) {
        result = await assemblyEmployees.employeeOutFromTank(machine, {
          tank_id: tankId,
          employee_id: body.employee_id,
          performed_by: 'assembly_kiosk',
        });
      } else {
        // Legacy team-card path: leave active stage labor on this machine.
        result = await phase2.employeeOutFromStage(machine, {
          employee_id: body.employee_id,
        });
      }
    } else if (action === 'end_shift') {
      const tankId = body.tank_id != null ? Number(body.tank_id) : null;
      if (Number.isInteger(tankId) && tankId > 0) {
        result = await assemblyEmployees.endShiftForTank(machine, { tank_id: tankId });
      } else {
        const teamId = body.team_id != null ? body.team_id : body.teamId;
        const paused = await phase2.pauseStationLabor(machine, 'END_SHIFT', { team_id: teamId });
        if (!paused.ok) return res.status(paused.status).json(paused.body);
        // Close only this team's kiosk presence when team_id provided.
        if (Number.isInteger(Number(teamId)) && Number(teamId) > 0) {
          await phase2.endAssemblyTeamMoves(Number(teamId));
          await pool.query(
            `UPDATE assembly_kiosk_teams
             SET left_at = NOW(), status = 'left', updated_at = NOW()
             WHERE machine_id = $1 AND team_id = $2 AND left_at IS NULL`,
            [machine.id, Number(teamId)]
          );
        } else if (typeof phase1.clearMachineAssignment === 'function') {
          await phase1.clearMachineAssignment(machine.id);
        }
        result = {
          ok: true,
          status: 200,
          body: {
            ok: true,
            action: 'end_shift',
            ...paused.body,
            message: Number.isInteger(Number(teamId)) && Number(teamId) > 0
              ? 'Team labor stopped and team removed from this Assembly kiosk.'
              : 'Station labor stopped and team assignment cleared.',
          },
        };
      }
    } else {
      return res.status(400).json({ ok: false, error: 'unknown_action', message: `Unknown action: ${action}` });
    }

    if (!result.ok) return res.status(result.status).json(result.body);
    return res.json(result.body);
  } catch (err) {
    console.error('[assembly action]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not process assembly action.' });
  }
});

/** Phase 2 QA/QC + Testing board (QA_QC / Manager login OR dedicated QA/QC machine kiosk). */
app.get('/api/qa/board', async (req, res) => {
  const auth = await resolveQaAuthContext(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'QA/QC login required.' });
  }
  try {
    const result = await phase2.getQaBoardConfig();
    if (!result.ok) return res.status(result.status).json(result.body);
    const machine = auth.machine ? mapMachineForClient(auth.machine) : null;
    return res.json({
      ...result.body,
      user: { id: auth.id, username: auth.username, role: auth.role },
      machine,
    });
  } catch (err) {
    console.error('[qa board]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load QA board.' });
  }
});

app.post('/api/qa/action', async (req, res) => {
  const auth = await resolveQaAuthContext(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'QA/QC login required.' });
  }
  try {
    const body = req.body || {};
    const action = String(body.action || '')
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
    const user = { id: auth.id, username: auth.username, name: auth.username };
    const machineId =
      body.machine_id != null
        ? Number(body.machine_id)
        : auth.machine_id != null
          ? Number(auth.machine_id)
          : null;
    const machine = { id: Number.isInteger(machineId) && machineId > 0 ? machineId : null };
    let result;
    if (action === 'start_qa') {
      result = await phase2.startQa(machine, { tank_id: body.tank_id, user });
    } else if (action === 'qa_pass') {
      result = await phase2.recordQaResult(machine, { tank_id: body.tank_id, result: 'PASS', user });
    } else if (action === 'qa_fail') {
      result = await phase2.recordQaResult(machine, {
        tank_id: body.tank_id,
        result: 'FAIL',
        note: body.note || body.failure_note,
        user,
      });
    } else if (action === 'begin_testing' || action === 'start_testing') {
      result = await phase2.beginTestingSession(machine, { tank_id: body.tank_id, user });
    } else if (action === 'vacuum_start') {
      result = await phase2.startVacuumTest(machine, {
        tank_id: body.tank_id,
        vacuum_start_inhg: body.vacuum_start_inhg != null ? body.vacuum_start_inhg : body.start_inhg,
        user,
      });
    } else if (action === 'vacuum_complete') {
      result = await phase2.completeVacuumTest(machine, {
        attempt_id: body.attempt_id,
        vacuum_end_inhg: body.vacuum_end_inhg != null ? body.vacuum_end_inhg : body.end_inhg,
        user,
      });
    } else if (action === 'vacuum_result' || action === 'vacuum_pass_fail') {
      result = await phase2.recordVacuumResult(machine, {
        attempt_id: body.attempt_id,
        result: body.result,
        note: body.note || body.failure_note,
        user,
      });
    } else if (action === 'brine_start') {
      result = await phase2.startBrineFill(machine, {
        tank_id: body.tank_id,
        brine_expected_amount:
          body.brine_expected_amount != null ? body.brine_expected_amount : body.expected_amount,
        user,
      });
    } else if (action === 'brine_stop') {
      result = await phase2.stopBrineFill(machine, {
        attempt_id: body.attempt_id,
        brine_actual_amount:
          body.brine_actual_amount != null ? body.brine_actual_amount : body.actual_amount,
        user,
      });
    } else if (action === 'brine_result' || action === 'brine_pass_fail') {
      result = await phase2.recordBrineResult(machine, {
        attempt_id: body.attempt_id,
        result: body.result,
        note: body.note || body.failure_note,
        user,
      });
    } else if (
      action === 'ready_for_qa' ||
      action === 'ready_for_qaqc' ||
      action === 'testing_ready_for_qa'
    ) {
      result = await phase2.markTestingReadyForQa(machine, { tank_id: body.tank_id, user });
    } else if (action === 'testing_complete' || action === 'test_complete') {
      result = await phase2.completeTesting(machine, {
        tank_id: body.tank_id,
        attempt_id: body.attempt_id,
        result: body.result,
        note: body.note || body.failure_note,
        user,
      });
    } else if (action === 'testing_retest' || action === 'retest') {
      result = await phase2.retestTesting(machine, { tank_id: body.tank_id, user });
    } else if (
      action === 'send_to_fab_rework' ||
      action === 'send_back_to_fab_rework' ||
      action === 'fab_rework'
    ) {
      result = await phase2.sendTestingFailToFabRework(machine, {
        tank_id: body.tank_id,
        reason: body.reason || body.note || body.failure_note,
        user,
      });
    } else if (action === 'add_note') {
      result = await phase2.appendTestAttemptNote({
        attempt_id: body.attempt_id,
        body: body.note || body.body,
        user,
      });
    } else if (action === 'restore_to_assembly') {
      result = await phase2.restoreTankToAssemblyFromDownstream(body.tank_id, {
        reason: body.reason || body.note,
        performed_by: user.name || user.username || 'qa_kiosk',
        machine_id: machine.id,
        source: 'qa_kiosk',
      });
    } else {
      return res.status(400).json({ ok: false, error: 'unknown_action', message: `Unknown QA action: ${action}` });
    }
    if (!result.ok) return res.status(result.status).json(result.body);
    return res.json(result.body);
  } catch (err) {
    console.error('[qa action]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not process QA action.' });
  }
});

app.post('/api/manager/tanks/:id/restore-to-assembly', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth || auth.role !== ROLE.MANAGER) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  try {
    const id = Number(req.params.id);
    const reason = String((req.body && req.body.reason) || '').trim();
    const result = await phase2.restoreTankToAssemblyFromDownstream(id, {
      reason,
      performed_by: auth.username,
      source: 'manager',
    });
    if (!result.ok) return res.status(result.status).json(result.body);
    return res.json(result.body);
  } catch (err) {
    console.error('[manager restore-to-assembly]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not restore tank to Assembly.' });
  }
});

app.post('/api/manager/tanks/:id/remove-from-assembly', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth || auth.role !== ROLE.MANAGER) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  try {
    const id = Number(req.params.id);
    const reason = String((req.body && req.body.reason) || '').trim();
    const result = await phase2.removeTankFromAssembly(id, {
      reason,
      performed_by: auth.username,
    });
    if (!result.ok) return res.status(result.status).json(result.body);
    return res.json(result.body);
  } catch (err) {
    console.error('[manager remove-from-assembly]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not remove tank from Assembly.' });
  }
});

/** Phase 3 Dome Inventory (manager). */
function domeManagerRoute(label, handler) {
  return async (req, res) => {
    const auth = currentManagerFromSession(req);
    if (!auth) {
      return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
    }
    try {
      const result = await handler(req, auth);
      return res.status(result.status || (result.ok ? 200 : 400)).json(result.body);
    } catch (err) {
      console.error(`[manager domes ${label}]`, err);
      return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not process Dome Inventory request.' });
    }
  };
}

app.get(
  '/api/manager/domes',
  domeManagerRoute('list', (req) =>
    phase3.listDomes({
      search: req.query.search,
      diameter: req.query.diameter,
      type: req.query.type,
      status: req.query.status,
    })
  )
);
app.post('/api/manager/domes', domeManagerRoute('add', (req, auth) => phase3.addManualDome(req.body || {}, auth.username)));
app.get('/api/manager/domes/:id', domeManagerRoute('details', (req) => phase3.getDomeDetails(req.params.id)));
app.patch(
  '/api/manager/domes/:id',
  domeManagerRoute('edit', (req, auth) => phase3.updateDome(req.params.id, req.body || {}, auth.username))
);
app.delete(
  '/api/manager/domes/:id',
  domeManagerRoute('delete', (req, auth) => phase3.deleteDome(req.params.id, req.body || {}, auth.username))
);
app.post(
  '/api/manager/domes/:id/undo-install',
  domeManagerRoute('undo-install', (req, auth) =>
    phase3.undoDomeInstall(
      {
        dome_id: req.params.id,
        installation_id: (req.body || {}).installation_id,
        piece_number: (req.body || {}).piece_number,
        reason: (req.body || {}).reason,
      },
      auth.username || 'manager'
    )
  )
);
app.post(
  '/api/manager/tanks/:id/undo-dome',
  domeManagerRoute('undo-install', (req, auth) =>
    phase3.undoDomeInstall(
      {
        tank_id: req.params.id,
        installation_id: (req.body || {}).installation_id,
        piece_number: (req.body || {}).piece_number,
        dome_id: (req.body || {}).dome_id,
        reason: (req.body || {}).reason,
      },
      auth.username || 'manager'
    )
  )
);

/** Manager-only manual Dome Install (Tank Manager Dashboard "+ Add Dome"). QA/QC logins are excluded. */
function domeManagerOnlyRoute(label, handler) {
  return async (req, res) => {
    const auth = currentManagerFromSession(req);
    if (!auth) {
      return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
    }
    if (!isRoleAllowed(auth.role, [ROLE.MANAGER])) {
      return res.status(403).json({ ok: false, error: 'forbidden', message: 'Managers only.' });
    }
    try {
      const result = await handler(req, auth);
      return res.status(result.status || (result.ok ? 200 : 400)).json(result.body);
    } catch (err) {
      console.error(`[manager tank dome ${label}]`, err);
      return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not process dome request.' });
    }
  };
}
app.get(
  '/api/manager/tanks/:id/dome-install-options',
  domeManagerOnlyRoute('options', (req) => phase3.managerDomeInstallOptions(req.params.id))
);
app.post(
  '/api/manager/tanks/:id/install-dome',
  domeManagerOnlyRoute('install', (req, auth) =>
    phase3.managerInstallDome(
      {
        tank_id: req.params.id,
        dome_id: (req.body || {}).dome_id,
        piece_number: (req.body || {}).piece_number,
        note: (req.body || {}).note,
      },
      auth.username || 'manager'
    )
  )
);

function bulkheadManagerRoute(label, handler) {
  return async (req, res) => {
    const auth = currentManagerFromSession(req);
    if (!auth) {
      return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
    }
    try {
      const result = await handler(req, auth);
      return res.status(result.status || (result.ok ? 200 : 400)).json(result.body);
    } catch (err) {
      console.error(`[manager bulkheads ${label}]`, err);
      return res.status(500).json({
        ok: false,
        error: 'server_error',
        message: 'Could not process Bulkhead Inventory request.',
      });
    }
  };
}

app.get(
  '/api/manager/bulkheads',
  bulkheadManagerRoute('list', (req) =>
    phase3Bulkhead.listBulkheads({
      search: req.query.search,
      status: req.query.status,
    })
  )
);
app.post(
  '/api/manager/bulkheads',
  bulkheadManagerRoute('add', (req, auth) => phase3Bulkhead.addManualBulkhead(req.body || {}, auth.username))
);
app.get(
  '/api/manager/bulkheads/:id',
  bulkheadManagerRoute('details', (req) => phase3Bulkhead.getBulkheadDetails(req.params.id))
);
app.patch(
  '/api/manager/bulkheads/:id',
  bulkheadManagerRoute('edit', (req, auth) => phase3Bulkhead.updateBulkhead(req.params.id, req.body || {}, auth.username))
);
app.delete(
  '/api/manager/bulkheads/:id',
  bulkheadManagerRoute('delete', (req, auth) =>
    phase3Bulkhead.deleteBulkhead(req.params.id, req.body || {}, auth.username)
  )
);
app.post(
  '/api/manager/bulkheads/:id/undo-install',
  bulkheadManagerRoute('undo-install', (req, auth) =>
    phase3Bulkhead.undoBulkheadInstall(
      { bulkhead_id: req.params.id, reason: (req.body || {}).reason },
      auth.username || 'manager'
    )
  )
);
app.post(
  '/api/manager/tanks/:id/undo-bulkhead',
  bulkheadManagerRoute('undo-install', (req, auth) =>
    phase3Bulkhead.undoBulkheadInstall(
      {
        tank_id: req.params.id,
        bulkhead_id: (req.body || {}).bulkhead_id,
        reason: (req.body || {}).reason,
      },
      auth.username || 'manager'
    )
  )
);

app.get('/api/manager/machines', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  try {
    const machines = await phase1.buildDashboardCards();
    return res.json({ ok: true, machines });
  } catch (err) {
    console.error('[manager machines]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load machines.' });
  }
});

app.get('/api/manager/assembly-machines', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  try {
    const machines = await phase2.buildAssemblyDashboardCards();
    return res.json({ ok: true, machines });
  } catch (err) {
    console.error('[manager assembly-machines]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load assembly machines.' });
  }
});

app.get('/api/manager/alerts', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  try {
    const status = req.query.status ? String(req.query.status) : undefined;
    const rows =
      status === 'open' ? await phase1.fetchAllOpenAlerts() : await phase1.fetchAlertHistory({ status, limit: req.query.limit });
    return res.json({ ok: true, alerts: rows });
  } catch (err) {
    console.error('[manager alerts]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load alerts.' });
  }
});

app.patch('/api/manager/alerts/:id/resolve', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  try {
    const result = await phase1.resolveAlertById(req.params.id, auth.username || auth.name || 'manager', {
      resolution_note: req.body && (req.body.resolution_note || req.body.notes) ? req.body.resolution_note || req.body.notes : null,
    });
    if (!result.ok) return res.status(result.status).json(result.body);
    alertEmail.queueResolveAlertEmail(req.params.id);
    return res.json(result.body);
  } catch (err) {
    console.error('[manager alert resolve]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not resolve alert.' });
  }
});

app.get('/api/manager/alert-email-recipients', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  try {
    const recipients = await alertEmail.listRecipients();
    return res.json({ ok: true, recipients, smtp_configured: Boolean(alertEmail.smtpConfig()) });
  } catch (err) {
    console.error('[alert email recipients list]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load alert email settings.' });
  }
});

app.post('/api/manager/alert-email-recipients', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  try {
    const result = await alertEmail.addRecipient(req.body && req.body.alert_type, req.body && req.body.email);
    if (!result.ok) return res.status(result.status).json({ ok: false, message: result.message });
    return res.json({ ok: true, recipient: result.recipient });
  } catch (err) {
    console.error('[alert email recipient add]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not add recipient.' });
  }
});

app.delete('/api/manager/alert-email-recipients/:id', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  try {
    const result = await alertEmail.removeRecipient(req.params.id);
    if (!result.ok) return res.status(result.status).json({ ok: false, message: result.message });
    return res.json({ ok: true });
  } catch (err) {
    console.error('[alert email recipient remove]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not remove recipient.' });
  }
});

app.post('/api/manager/alert-email-recipients/test', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  try {
    const result = await alertEmail.sendTestEmail(req.body && req.body.alert_type, req.body && req.body.email);
    if (!result.ok) return res.status(result.status || 500).json({ ok: false, message: result.message });
    return res.json({ ok: true, message: result.message });
  } catch (err) {
    console.error('[alert email test]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not send test email.' });
  }
});

app.get('/api/manager/production-history', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  try {
    const rows = await phase1.fetchProductionHistory({
      date: req.query.date ? String(req.query.date) : undefined,
      machine_id: req.query.machine_id ? Number(req.query.machine_id) : undefined,
      team_id: req.query.team_id ? Number(req.query.team_id) : undefined,
      tank_number: req.query.tank ? String(req.query.tank) : undefined,
      limit: req.query.limit,
    });
    return res.json({ ok: true, rows });
  } catch (err) {
    console.error('[manager production-history]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load production history.' });
  }
});

app.get('/api/manager/tank-activity', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  const tank = req.query.tank ? String(req.query.tank) : '';
  if (!tank) {
    return res.status(400).json({ ok: false, error: 'validation', message: 'Tank number is required.' });
  }
  try {
    const activity = await phase1.fetchTankActivity(tank);
    return res.json({ ok: true, ...activity });
  } catch (err) {
    console.error('[manager tank-activity]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load tank activity.' });
  }
});

app.get('/api/manager/sessions/:id/details', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ ok: false, error: 'invalid_id', message: 'Invalid session id.' });
  }
  try {
    const details = await phase1.fetchSessionDetails(id);
    if (!details) {
      return res.status(404).json({ ok: false, error: 'not_found', message: 'Session not found.' });
    }
    let edits = [];
    try {
      edits = await phase1.listSessionEdits(id);
    } catch (_err) {
      edits = [];
    }
    return res.json({
      ok: true,
      session: {
        ...details,
        edits,
        is_edited: edits.length > 0,
      },
    });
  } catch (err) {
    console.error('[manager session details]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load session details.' });
  }
});

/** Manager-only: tank → piece → phase → session editor payload. */
app.get('/api/manager/tanks/:id/phase-editor', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ ok: false, error: 'invalid_id', message: 'Invalid tank id.' });
  }
  try {
    const result = await phase1.fetchPhaseEditorPayload(id, {
      pieceNumber: req.query.piece != null ? Number(req.query.piece) : null,
      pieceId: req.query.piece_id != null ? Number(req.query.piece_id) : null,
      phaseCode: req.query.phase || null,
    });
    if (!result.ok) return res.status(result.status || 400).json(result.body || result);
    return res.json(result.body);
  } catch (err) {
    console.error('[manager phase-editor]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load phase editor.' });
  }
});

/** Manager-only: edit phase session start/end times (not available on kiosk). */
app.patch('/api/manager/sessions/:id/times', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ ok: false, error: 'invalid_id', message: 'Invalid session id.' });
  }
  const body = req.body || {};
  try {
    const result = await phase1.editMachineSessionTimes(
      id,
      {
        started_at: body.started_at,
        ended_at: body.ended_at,
        duration_ms: body.duration_ms,
        edit_reason: body.edit_reason,
      },
      {
        user_id: auth.id || auth.user_id || null,
        name: auth.name || auth.username || 'Manager',
      }
    );
    if (!result.ok) return res.status(result.status || 400).json(result.body || result);
    const details = await phase1.fetchSessionDetails(id);
    return res.json({ ok: true, ...result.body, session: details });
  } catch (err) {
    console.error('[manager session times]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not edit session times.' });
  }
});

/** Manager-only: correct Assembly Duration (hours+minutes). Does not change labor hours. */
app.post('/api/manager/tanks/:id/assembly-duration-correction', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  if (!isRoleAllowed(auth.role, [ROLE.MANAGER])) {
    return res.status(403).json({ ok: false, error: 'forbidden', message: 'Managers only.' });
  }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ ok: false, error: 'invalid_id', message: 'Invalid tank id.' });
  }
  const body = req.body || {};
  try {
    const result = await assemblyDurationCorrection.correctDuration(
      id,
      {
        duration_hours: body.duration_hours != null ? body.duration_hours : body.hours,
        duration_minutes: body.duration_minutes != null ? body.duration_minutes : body.minutes,
        reason: body.reason || body.edit_reason,
      },
      {
        user_id: auth.id || auth.user_id || null,
        name: auth.name || auth.username || 'Manager',
      }
    );
    if (!result.ok) return res.status(result.status || 400).json(result.body || result);
    return res.json(result.body);
  } catch (err) {
    console.error('[manager assembly duration correction]', err);
    return res.status(500).json({
      ok: false,
      error: 'server_error',
      message: 'Could not correct Assembly Duration.',
    });
  }
});

/** Manager-only: Assembly Duration correction history (append-only). */
app.get('/api/manager/tanks/:id/assembly-duration-corrections', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  if (!isRoleAllowed(auth.role, [ROLE.MANAGER])) {
    return res.status(403).json({ ok: false, error: 'forbidden', message: 'Managers only.' });
  }
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ ok: false, error: 'invalid_id', message: 'Invalid tank id.' });
  }
  try {
    const result = await assemblyDurationCorrection.listCorrections(id);
    if (!result.ok) return res.status(result.status || 400).json(result.body || result);
    return res.json(result.body);
  } catch (err) {
    console.error('[manager assembly duration corrections]', err);
    return res.status(500).json({
      ok: false,
      error: 'server_error',
      message: 'Could not load Assembly Duration correction history.',
    });
  }
});

function requireManagerOnlyJson(req, res) {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
    return null;
  }
  if (!isRoleAllowed(auth.role, [ROLE.MANAGER])) {
    res.status(403).json({ ok: false, error: 'forbidden', message: 'Managers only.' });
    return null;
  }
  return auth;
}

/** Manager-only: search employees for Correct Labor Hours. */
app.get('/api/manager/labor-hour-corrections/employees', async (req, res) => {
  const auth = requireManagerOnlyJson(req, res);
  if (!auth) return;
  try {
    const rows = await laborHourCorrection.searchEmployees(req.query.q || req.query.query || '', 30);
    return res.json({ ok: true, employees: rows });
  } catch (err) {
    console.error('[manager labor hour employee search]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not search employees.' });
  }
});

/** Manager-only: list labor records by employee. */
app.get('/api/manager/labor-hour-corrections/by-employee/:employeeId', async (req, res) => {
  const auth = requireManagerOnlyJson(req, res);
  if (!auth) return;
  try {
    const result = await laborHourCorrection.listRecordsByEmployee(req.params.employeeId, {
      from: req.query.from || null,
      to: req.query.to || null,
      area: req.query.area || null,
    });
    if (!result.ok) return res.status(result.status || 400).json(result.body || result);
    return res.json(result.body);
  } catch (err) {
    console.error('[manager labor hour by employee]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load employee labor records.' });
  }
});

/** Manager-only: list labor records by product. */
app.get('/api/manager/labor-hour-corrections/by-product', async (req, res) => {
  const auth = requireManagerOnlyJson(req, res);
  if (!auth) return;
  try {
    const result = await laborHourCorrection.listRecordsByProduct({
      area: req.query.area || null,
      product_number: req.query.product_number || req.query.q || null,
      piece_number: req.query.piece_number || null,
      session_id: req.query.session_id || null,
      from: req.query.from || null,
      to: req.query.to || null,
    });
    if (!result.ok) return res.status(result.status || 400).json(result.body || result);
    return res.json(result.body);
  } catch (err) {
    console.error('[manager labor hour by product]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load product labor records.' });
  }
});

/** Manager-only: correction history for one labor record. */
app.get('/api/manager/labor-hour-corrections/history', async (req, res) => {
  const auth = requireManagerOnlyJson(req, res);
  if (!auth) return;
  try {
    const result = await laborHourCorrection.listCorrectionHistory(
      req.query.source_kind,
      req.query.source_id,
      req.query.employee_id
    );
    if (!result.ok) return res.status(result.status || 400).json(result.body || result);
    return res.json(result.body);
  } catch (err) {
    console.error('[manager labor hour history]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load correction history.' });
  }
});

/** Manager-only: save Correct Labor Hours (append-only; does not rewrite timestamps). */
app.post('/api/manager/labor-hour-corrections', async (req, res) => {
  const auth = requireManagerOnlyJson(req, res);
  if (!auth) return;
  try {
    const body = req.body || {};
    const result = await laborHourCorrection.correctLaborHours(body, {
      user_id: auth.id || auth.user_id || null,
      name: auth.name || auth.username || 'Manager',
    });
    if (!result.ok) return res.status(result.status || 400).json(result.body || result);
    return res.json(result.body);
  } catch (err) {
    console.error('[manager labor hour correction]', err);
    return res.status(500).json({
      ok: false,
      error: 'server_error',
      message: 'Could not correct labor hours.',
    });
  }
});

app.get('/api/manager/teams/dashboard', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  try {
    const teams = await phase1.buildTeamDashboardCards();
    const stageByTeam = await unifiedLabor.listActiveStageLaborByTeam();
    const merged = unifiedLabor.mergeTeamDashboardWithStageLabor(teams, stageByTeam);
    const { rows: deptRows } = await pool.query(`SELECT id, department FROM teams`);
    const deptById = new Map(deptRows.map((r) => [Number(r.id), r.department || null]));
    for (const team of merged) {
      team.department = deptById.get(Number(team.id)) || null;
    }
    return res.json({ ok: true, teams: merged });
  } catch (err) {
    console.error('[manager teams dashboard]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load team dashboard.' });
  }
});

app.delete('/api/manager/teams/:id', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ ok: false, error: 'validation', message: 'Invalid team id.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const activeSession = await client.query(
      `SELECT id FROM machine_sessions WHERE team_id = $1 AND status IN ('running', 'stopped') LIMIT 1`,
      [id]
    );
    if (activeSession.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        ok: false,
        error: 'team_active',
        message: 'Finish the active production session before deactivating this team.',
      });
    }
    const updated = await client.query(
      `UPDATE teams SET active = 0, updated_at = $1::timestamptz WHERE id = $2 RETURNING id`,
      [nowIso(), id]
    );
    if (!updated.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ ok: false, error: 'not_found', message: 'Team not found.' });
    }
    await client.query(`UPDATE team_members SET active = 0 WHERE team_id = $1`, [id]);
    await client.query('COMMIT');
    return res.json({ ok: true });
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_rollbackErr) {
      /* ignore rollback errors */
    }
    console.error('[manager team deactivate]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not deactivate team.' });
  } finally {
    client.release();
  }
});

app.patch('/api/manager/teams/:id/restore', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ ok: false, error: 'validation', message: 'Invalid team id.' });
  }
  try {
    const updated = await pool.query(
      `UPDATE teams SET active = 1, updated_at = $1::timestamptz WHERE id = $2 RETURNING id`,
      [nowIso(), id]
    );
    if (!updated.rows.length) {
      return res.status(404).json({ ok: false, error: 'not_found', message: 'Team not found.' });
    }
    return res.json({ ok: true });
  } catch (err) {
    console.error('[manager team restore]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not restore team.' });
  }
});

app.get('/api/manager/employees/search', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  const q = String(req.query.q || req.query.search || '').trim();
  const teamId = Number(req.query.team_id);
  try {
    let teamDepartment = '';
    if (Number.isInteger(teamId) && teamId > 0) {
      const t = await pool.query(`SELECT department FROM teams WHERE id = $1`, [teamId]);
      teamDepartment = t.rows.length ? normalizeTeamDepartment(t.rows[0].department) || '' : '';
    }
    let rows;
    if (q) {
      const safe = q.replace(/%/g, '').replace(/_/g, '');
      const pattern = `%${safe}%`;
      const r = await pool.query(
        `SELECT id, code, name FROM employees
         WHERE is_active = 1 AND (lower(code) LIKE lower($1) OR lower(name) LIKE lower($2))
         ORDER BY LOWER(name) ASC LIMIT 30`,
        [pattern, pattern]
      );
      rows = r.rows;
    } else {
      const r = await pool.query(
        `SELECT id, code, name FROM employees WHERE is_active = 1 ORDER BY LOWER(name) ASC LIMIT 50`
      );
      rows = r.rows;
    }
    const shopsReady = await isEmployeeShopsReady();
    const shopsMap = await loadEmployeeShopsMap(rows.map((e) => Number(e.id)));
    return res.json({
      ok: true,
      shop_assignment_ready: shopsReady,
      team_department: teamDepartment || null,
      employees: rows.map((e) => {
        const shops = shopsMap.get(Number(e.id)) || [];
        return {
          id: Number(e.id),
          code: e.code,
          name: e.name,
          shops,
          shop_eligibility: shopsReady ? shopEligibility(shops, teamDepartment) : 'not_applicable',
        };
      }),
    });
  } catch (err) {
    console.error('[manager employees search]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not search employees.' });
  }
});

const TEAM_DEPARTMENTS = ['Fabrication', 'Assembly', 'Dome', 'QA/QC'];

/** Canonical department label, '' when blank, or null when not a known department. */
function normalizeTeamDepartment(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  return TEAM_DEPARTMENTS.find((d) => d.toLowerCase() === s.toLowerCase()) || null;
}

/**
 * Employee Shop Assignment = permanent department eligibility (separate from badge role and
 * from the current team / shift). Stored in employee_shops, created by the startup schema pass
 * (scripts/schema-migrate.js). If that step has not succeeded yet, shops read as empty and
 * saves are refused.
 */
const EMPLOYEE_SHOPS = ['Fabrication', 'Assembly', 'Dome'];
const EMPLOYEE_SHOPS_RECHECK_MS = 60000;
let employeeShopsReady = false;
let employeeShopsCheckedAt = 0;

async function isEmployeeShopsReady() {
  if (employeeShopsReady) return true;
  if (Date.now() - employeeShopsCheckedAt < EMPLOYEE_SHOPS_RECHECK_MS) return false;
  employeeShopsCheckedAt = Date.now();
  try {
    const r = await pool.query(`SELECT to_regclass('public.employee_shops') IS NOT NULL AS ok`);
    employeeShopsReady = Boolean(r.rows[0] && r.rows[0].ok);
  } catch (err) {
    console.error('[employee shops] readiness check failed:', err.message);
  }
  return employeeShopsReady;
}

/** { provided: false } when the body has no shops field; otherwise canonical, de-duplicated shops. */
function parseEmployeeShopsInput(body) {
  if (!body || body.shops === undefined) return { provided: false, shops: [] };
  const raw = Array.isArray(body.shops) ? body.shops : [];
  const shops = [];
  for (const v of raw) {
    const s = String(v == null ? '' : v).trim();
    const match = EMPLOYEE_SHOPS.find((x) => x.toLowerCase() === s.toLowerCase());
    if (!match) {
      return { provided: true, shops: [], error: `Shop must be one of: ${EMPLOYEE_SHOPS.join(', ')}.` };
    }
    if (!shops.includes(match)) shops.push(match);
  }
  return { provided: true, shops: EMPLOYEE_SHOPS.filter((s) => shops.includes(s)) };
}

/** Map employee id → shops (canonical order). Pass null for all employees. */
async function loadEmployeeShopsMap(employeeIds) {
  const map = new Map();
  if (!(await isEmployeeShopsReady())) return map;
  if (Array.isArray(employeeIds) && !employeeIds.length) return map;
  const { rows } = Array.isArray(employeeIds)
    ? await pool.query(`SELECT employee_id, shop FROM employee_shops WHERE employee_id = ANY($1::bigint[])`, [
        employeeIds,
      ])
    : await pool.query(`SELECT employee_id, shop FROM employee_shops`);
  for (const r of rows) {
    const id = Number(r.employee_id);
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(r.shop);
  }
  for (const [id, shops] of map) map.set(id, EMPLOYEE_SHOPS.filter((s) => shops.includes(s)));
  return map;
}

/**
 * 'not_applicable' for teams whose department is not a shop (QA/QC, blank);
 * 'unassigned' when the employee has no shop yet (allowed — nothing is guessed).
 */
function shopEligibility(shops, teamDepartment) {
  const dept = normalizeTeamDepartment(teamDepartment);
  if (!dept || !EMPLOYEE_SHOPS.includes(dept)) return 'not_applicable';
  if (!Array.isArray(shops) || !shops.length) return 'unassigned';
  return shops.includes(dept) ? 'eligible' : 'ineligible';
}

/**
 * Current active team memberships that no longer match the employee's Shop Assignment.
 * Report-only: memberships are never changed automatically.
 */
async function loadEmployeeShopConflicts(shopsMap, employeeIds) {
  const byEmployee = new Map();
  if (!shopsMap.size) return byEmployee;
  const ids = Array.isArray(employeeIds) ? employeeIds : [...shopsMap.keys()];
  if (!ids.length) return byEmployee;
  const { rows } = await pool.query(
    `SELECT tm.employee_id, t.id AS team_id, t.name AS team_name, t.department
     FROM team_members tm
     JOIN teams t ON t.id = tm.team_id
     WHERE tm.active = 1 AND t.active = 1 AND tm.employee_id = ANY($1::bigint[])`,
    [ids]
  );
  for (const r of rows) {
    const id = Number(r.employee_id);
    if (shopEligibility(shopsMap.get(id), r.department) !== 'ineligible') continue;
    if (!byEmployee.has(id)) byEmployee.set(id, []);
    byEmployee.get(id).push({ team_id: Number(r.team_id), team_name: r.team_name, department: r.department });
  }
  return byEmployee;
}

async function replaceEmployeeShops(client, employeeId, shops) {
  await client.query(`DELETE FROM employee_shops WHERE employee_id = $1 AND NOT (shop = ANY($2::text[]))`, [
    employeeId,
    shops,
  ]);
  if (shops.length) {
    await client.query(
      `INSERT INTO employee_shops (employee_id, shop)
       SELECT $1, s FROM unnest($2::text[]) AS s
       ON CONFLICT (employee_id, shop) DO NOTHING`,
      [employeeId, shops]
    );
  }
}

app.get('/api/manager/teams/full', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  try {
    const { rows: teams } = await pool.query(
      `SELECT id, name, barcode, active, department FROM teams
       WHERE barcode IS NULL OR barcode NOT ILIKE 'FAB-INTERNAL-%'
       ORDER BY name ASC`
    );
    const { rows: members } = await pool.query(
      `SELECT tm.id, tm.team_id, tm.name, tm.role, tm.active, tm.created_at, tm.employee_id,
              e.code AS employee_code, e.name AS employee_name
       FROM team_members tm
       LEFT JOIN employees e ON e.id = tm.employee_id
       ORDER BY tm.team_id, COALESCE(e.name, tm.name) ASC`
    );
    const shopsReady = await isEmployeeShopsReady();
    const memberEmployeeIds = [...new Set(members.filter((m) => m.employee_id != null).map((m) => Number(m.employee_id)))];
    const shopsMap = await loadEmployeeShopsMap(memberEmployeeIds);
    const byTeam = new Map();
    for (const t of teams) byTeam.set(Number(t.id), { ...t, members: [] });
    for (const m of members) {
      const tid = Number(m.team_id);
      if (!byTeam.has(tid)) continue;
      const team = byTeam.get(tid);
      const shops = m.employee_id != null ? shopsMap.get(Number(m.employee_id)) || [] : [];
      byTeam.get(tid).members.push({
        ...m,
        employee_shops: shops,
        shop_conflict:
          shopsReady && m.employee_id != null && Number(m.active) === 1
            ? shopEligibility(shops, team.department) === 'ineligible'
            : false,
      });
    }
    return res.json({
      ok: true,
      teams: [...byTeam.values()],
      departments: TEAM_DEPARTMENTS,
      employee_shops: EMPLOYEE_SHOPS,
      shop_assignment_ready: shopsReady,
    });
  } catch (err) {
    console.error('[manager teams full]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load teams.' });
  }
});

app.get('/api/manager/teams', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) {
    return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT id, name, barcode, active FROM teams
       WHERE active = 1 AND (barcode IS NULL OR barcode NOT ILIKE 'FAB-INTERNAL-%')
       ORDER BY name ASC`
    );
    return res.json({ ok: true, teams: rows });
  } catch (err) {
    console.error('[manager teams]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load teams.' });
  }
});

app.post('/api/manager/teams', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  const name = String((req.body && req.body.name) || '').trim();
  const barcode = phase1.normalizeTeamBarcode((req.body && req.body.barcode) || '');
  const department = normalizeTeamDepartment(req.body && req.body.department);
  if (!name || !barcode || !department) {
    return res.status(400).json({
      ok: false,
      error: 'validation',
      message: `Team name, barcode and department (${TEAM_DEPARTMENTS.join(', ')}) are required.`,
    });
  }
  try {
    const ts = nowIso();
    const { rows } = await pool.query(
      `INSERT INTO teams (name, barcode, department, active, created_at, updated_at)
       VALUES ($1,$2,$3,1,$4,$4) RETURNING *`,
      [name, barcode, department, ts]
    );
    return res.json({ ok: true, team: rows[0] });
  } catch (err) {
    if (String(err.message || '').includes('unique')) {
      return res.status(409).json({ ok: false, error: 'duplicate', message: 'Barcode already exists.' });
    }
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not create team.' });
  }
});

app.put('/api/manager/teams/:id', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  const id = Number(req.params.id);
  const name = String((req.body && req.body.name) || '').trim();
  const barcode = phase1.normalizeTeamBarcode((req.body && req.body.barcode) || '');
  if (!Number.isInteger(id) || id <= 0 || !name || !barcode) {
    return res.status(400).json({ ok: false, error: 'validation', message: 'Invalid team data.' });
  }
  const department = normalizeTeamDepartment(req.body && req.body.department);
  if (department === null) {
    return res.status(400).json({
      ok: false,
      error: 'validation',
      message: `Department must be one of: ${TEAM_DEPARTMENTS.join(', ')}.`,
    });
  }
  try {
    // Blank department keeps the stored value (older teams may not have one yet).
    await pool.query(
      `UPDATE teams
       SET name = $1, barcode = $2, department = COALESCE(NULLIF($3, ''), department), updated_at = $4::timestamptz
       WHERE id = $5`,
      [name, barcode, department, nowIso(), id]
    );
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not update team.' });
  }
});

app.post('/api/manager/teams/:id/members', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  const teamId = Number(req.params.id);
  const body = req.body || {};
  const employeeId = body.employee_id != null ? Number(body.employee_id) : null;
  const role = body.role != null ? String(body.role).trim() : null;
  const move = !!body.move;
  if (!Number.isInteger(teamId) || teamId <= 0) {
    return res.status(400).json({ ok: false, error: 'validation', message: 'Invalid team id.' });
  }
  if (!Number.isInteger(employeeId) || employeeId <= 0) {
    return res.status(400).json({ ok: false, error: 'validation', message: 'Select an employee from the directory.' });
  }
  try {
    const teamCheck = await pool.query(`SELECT id, name, department FROM teams WHERE id = $1`, [teamId]);
    if (!teamCheck.rows.length) {
      return res.status(404).json({ ok: false, error: 'not_found', message: 'Team not found.' });
    }
    const empRes = await pool.query(`SELECT id, code, name, is_active FROM employees WHERE id = $1`, [employeeId]);
    if (!empRes.rows.length) {
      return res.status(404).json({ ok: false, error: 'not_found', message: 'Employee not found.' });
    }
    const emp = empRes.rows[0];
    if (Number(emp.is_active) === 0) {
      return res.status(400).json({ ok: false, error: 'inactive_employee', message: 'That employee is inactive in the directory.' });
    }
    const empShops = (await loadEmployeeShopsMap([employeeId])).get(employeeId) || [];
    const teamDepartment = normalizeTeamDepartment(teamCheck.rows[0].department);
    if (shopEligibility(empShops, teamDepartment) === 'ineligible') {
      return res.status(409).json({
        ok: false,
        error: 'shop_ineligible',
        employee_shops: empShops,
        team_department: teamDepartment,
        message: `${emp.name} is assigned to ${empShops.join(', ')} — not eligible for ${teamDepartment} teams. Update their Shop Assignment in the Employee Directory first.`,
      });
    }
    const dupSame = await pool.query(
      `SELECT id FROM team_members WHERE team_id = $1 AND employee_id = $2 AND active = 1`,
      [teamId, employeeId]
    );
    if (dupSame.rows.length) {
      return res.status(409).json({
        ok: false,
        error: 'duplicate',
        message: 'Employee already in this team.',
      });
    }
    const otherRes = await pool.query(
      `SELECT tm.id, tm.team_id, t.name AS team_name
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       WHERE tm.employee_id = $1 AND tm.active = 1 AND tm.team_id != $2
       LIMIT 1`,
      [employeeId, teamId]
    );
    if (otherRes.rows.length && !move) {
      const other = otherRes.rows[0];
      return res.status(409).json({
        ok: false,
        error: 'assigned_elsewhere',
        other_team_id: Number(other.team_id),
        other_team_name: other.team_name,
        message: `This employee is already assigned to ${other.team_name}. Move them to this team?`,
      });
    }

    const transfer = await phase1.transferEmployeeToTeam(employeeId, teamId, {
      source: 'manager',
      reason: move ? 'Manager moved employee between teams' : 'Manager added employee to team',
    });
    if (!transfer.ok) return res.status(transfer.status || 500).json(transfer.body || transfer);
    if (role) {
      await pool.query(
        `UPDATE team_members SET role = $1 WHERE team_id = $2 AND employee_id = $3 AND active = 1`,
        [role, teamId, employeeId]
      );
    }
    const memberRes = await pool.query(
      `SELECT * FROM team_members WHERE team_id = $1 AND employee_id = $2 AND active = 1 LIMIT 1`,
      [teamId, employeeId]
    );
    const memberRow = memberRes.rows[0];
    return res.json({
      ok: true,
      transferred: transfer.body,
      member: memberRow
        ? {
            ...memberRow,
            employee_id: Number(memberRow.employee_id),
            employee_code: emp.code,
            employee_name: emp.name,
          }
        : null,
    });
  } catch (err) {
    console.error('[manager team member add]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not add team member.' });
  }
});

app.delete('/api/manager/teams/:teamId/members/:memberId', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  const memberId = Number(req.params.memberId);
  if (!Number.isInteger(memberId) || memberId <= 0) {
    return res.status(400).json({ ok: false, error: 'validation', message: 'Invalid member id.' });
  }
  await pool.query(`UPDATE team_members SET active = 0 WHERE id = $1`, [memberId]);
  try {
    const row = await pool.query(`SELECT employee_id FROM team_members WHERE id = $1`, [memberId]);
    if (row.rows[0] && row.rows[0].employee_id) {
      await pool.query(
        `UPDATE employee_team_memberships SET left_at = NOW()
         WHERE employee_id = $1 AND left_at IS NULL`,
        [Number(row.rows[0].employee_id)]
      );
    }
  } catch (_err) {
    /* membership table may be new */
  }
  return res.json({ ok: true });
});

app.get('/api/manager/teams/:teamId/members/:memberId/details', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated', message: 'Manager login required.' });
  const teamId = Number(req.params.teamId);
  const memberId = Number(req.params.memberId);
  if (!Number.isInteger(teamId) || teamId <= 0 || !Number.isInteger(memberId) || memberId <= 0) {
    return res.status(400).json({ ok: false, error: 'validation', message: 'Invalid team or member id.' });
  }
  try {
    const memberRes = await pool.query(
      `SELECT tm.id, tm.team_id, tm.name, tm.role, tm.active, tm.employee_id,
              e.code AS employee_code, e.name AS employee_name, e.is_active AS employee_active, e.hourly_rate
       FROM team_members tm
       LEFT JOIN employees e ON e.id = tm.employee_id
       WHERE tm.id = $1 AND tm.team_id = $2`,
      [memberId, teamId]
    );
    if (!memberRes.rows.length) {
      return res.status(404).json({ ok: false, error: 'not_found', message: 'Team member not found.' });
    }
    const m = memberRes.rows[0];
    const employeeId = m.employee_id != null ? Number(m.employee_id) : null;
    const rate = Number.isFinite(Number(m.hourly_rate)) ? Number(m.hourly_rate) : 0;
    const activeShift = employeeId ? await phase1.getEmployeeActiveShiftTeam(employeeId) : null;
    const isActive =
      Boolean(activeShift) && (m.employee_active == null || Number(m.employee_active) !== 0);
    const onShift = Boolean(activeShift);

    let todayHours = 0;
    let weekHours = 0;
    let hasTimeData = false;

    if (employeeId) {
      const todayKey = localDateString();
      const todayBounds = startEndOfLocalDay(todayKey);
      const week = weekBoundsLocal();

      todayHours = todayBounds
        ? await unifiedLabor.getEmployeeUnifiedLaborHoursForDay(
            employeeId,
            todayKey,
            () => todayBounds
          )
        : 0;
      weekHours =
        week && todayBounds
          ? await unifiedLabor.getEmployeeUnifiedLaborWeekHours(employeeId, week, todayBounds)
          : 0;
      hasTimeData = todayHours > 0 || weekHours > 0;
    }

    return res.json({
      ok: true,
      member: {
        id: Number(m.id),
        team_id: Number(m.team_id),
        employee_id: employeeId,
        name: m.employee_name || m.name || '—',
        code: m.employee_code || null,
        role: m.role || null,
        active: isActive,
        on_shift: onShift,
        has_time_data: hasTimeData,
        hourly_rate: roundMoney2(rate),
        today_hours: roundHours2(todayHours),
        week_hours: roundHours2(weekHours),
        estimated_pay_today: roundMoney2(todayHours * rate),
        estimated_pay_week: roundMoney2(weekHours * rate),
      },
    });
  } catch (err) {
    console.error('[manager team member details]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load member details.' });
  }
});

app.get('/api/manager/machine-areas', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  try {
    const showInactive =
      req.query.show_inactive === '1' || req.query.show_inactive === 'true';
    const rows = await phase1.fetchManagedMachines({ includeInactive: true });
    const filtered = showInactive ? rows : rows.filter((r) => Number(r.active) !== 0);
    return res.json({
      ok: true,
      machines: filtered.map(mapMachineForClient),
      // Normal production: selector hidden, new FAB machines default to Simplified.
      fab_workflow_selector: isFabWorkflowSelectorEnabled(),
      fab_default_workflow: getDefaultFabWorkflow(),
    });
  } catch (err) {
    console.error('[manager machine-areas]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load machines.' });
  }
});

/** Machine row incl. the optional fab_simplified flag (safe before the additive column exists). */
async function loadMachineRowForClient(id) {
  const { rows } = await pool.query(
    `SELECT id, name, code, barcode, kiosk_slug, sort_order, active, workflow, assigned_team_id,
            COALESCE(NULLIF(to_jsonb(machines)->>'fab_simplified', '')::int, 0) AS fab_simplified
     FROM machines WHERE id = $1`,
    [Number(id)]
  );
  return rows[0] || null;
}

/**
 * Everything that still ties a machine to its CURRENT Fabrication workflow.
 * A workflow may only change when this list is empty. Stale carried-over staging rows
 * (simplified End Shift re-stages its crew with no labor) are NOT blockers: they are released.
 */
async function fabWorkflowChangeBlockers(machineRow) {
  return fabWorkflowAdmin.blockersFor(machineRow);
}

app.get('/api/manager/system/fab-schema', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  try {
    const { rows } = await pool.query(
      `SELECT to_regclass('public.fab_tank_workers') AS t,
              (SELECT COUNT(*)::int FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'machines' AND column_name = 'fab_simplified') AS c`
    );
    const { getFabSchemaStatus } = require('./scripts/schema-migrate');
    return res.json({
      ok: true,
      fab_tank_workers: Boolean(rows[0] && rows[0].t),
      machines_fab_simplified: Number(rows[0] && rows[0].c) === 1,
      last_migration: getFabSchemaStatus(),
    });
  } catch (err) {
    console.error('[fab-schema status]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not read schema status.' });
  }
});

app.post('/api/manager/machine-areas', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  const body = req.body || {};
  const name = String(body.name || '').trim();
  if (!name) return res.status(400).json({ ok: false, error: 'validation', message: 'Machine name is required.' });
  const fabWorkflowProvided =
    body.fab_workflow !== undefined && body.fab_workflow !== null && body.fab_workflow !== '';
  const requestedFabWorkflowRaw = fabWorkflowProvided ? parseFabWorkflow(body.fab_workflow) : null;
  if (fabWorkflowProvided && !requestedFabWorkflowRaw) {
    return res.status(400).json({
      ok: false,
      error: 'validation',
      message: 'Invalid Fabrication workflow. Use phase (Phase-Based) or simplified (Simplified).',
    });
  }
  // Explicit workflow must be canonical. Do not silently coerce unknown values to winding.
  const workflowProvided = Object.prototype.hasOwnProperty.call(body, 'workflow');
  const workflow = parseMachineWorkflow(body.workflow, { allowDefault: !workflowProvided });
  if (!workflow) {
    return res.status(400).json({
      ok: false,
      error: 'validation',
      message: `Invalid workflow. Use one of: ${Object.values(MACHINE_WORKFLOWS).join(', ')}.`,
    });
  }
  if (requestedFabWorkflowRaw === FAB_WORKFLOW.SIMPLIFIED && workflow !== MACHINE_WORKFLOWS.WINDING) {
    return res.status(400).json({
      ok: false,
      error: 'validation',
      message: 'Fabrication workflow only applies to Winding (FAB) machines.',
    });
  }
  // Normal production use: Simplified is the only visible/selectable FAB workflow. Choosing anything
  // other than the configured default requires the internal selector flag (FAB_WORKFLOW_SELECTOR=1).
  const defaultFabWorkflow = getDefaultFabWorkflow();
  if (requestedFabWorkflowRaw && requestedFabWorkflowRaw !== defaultFabWorkflow && !isFabWorkflowSelectorEnabled()) {
    return res.status(403).json({
      ok: false,
      error: 'workflow_selector_disabled',
      message: 'The Fabrication workflow cannot be chosen. New Winding (FAB) machines use Simplified Fabrication.',
    });
  }
  const fabWorkflow =
    requestedFabWorkflowRaw || (workflow === MACHINE_WORKFLOWS.WINDING ? defaultFabWorkflow : FAB_WORKFLOW.PHASE);
  let slug = slugFromMachineName(name);
  const ts = nowIso();
  try {
    const dup = await pool.query(`SELECT id FROM machines WHERE LOWER(TRIM(kiosk_slug)) = $1 LIMIT 1`, [slug]);
    if (dup.rows.length) slug = `${slug}-${Date.now()}`;
    const sortRes = await pool.query(`SELECT COALESCE(MAX(sort_order), 0) + 1 AS next_sort FROM machines`);
    const sortOrder = sortRes.rows[0] ? Number(sortRes.rows[0].next_sort) : 1;
    const internalCode = slug;
    const { rows } = await pool.query(
      `INSERT INTO machines (name, code, barcode, kiosk_slug, sort_order, active, workflow, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,1,$6,$7,$7) RETURNING *`,
      [name, internalCode, null, slug, sortOrder, workflow, ts]
    );
    if (fabWorkflow === FAB_WORKFLOW.SIMPLIFIED) {
      try {
        await fabEmployees.setMachineFabWorkflow(rows[0].id, FAB_WORKFLOW.SIMPLIFIED);
      } catch (fabErr) {
        // Brand-new machine with no history: remove it so a half-configured kiosk is never left behind.
        await pool.query(`DELETE FROM machines WHERE id = $1`, [rows[0].id]).catch(() => {});
        console.error('[machine-areas create simplified]', fabErr);
        return res.status(500).json({
          ok: false,
          error: 'fab_schema_unavailable',
          message: 'Could not prepare the Simplified Fabrication schema. The machine was not created.',
        });
      }
    }
    return res.json({ ok: true, machine: mapMachineForClient(await loadMachineRowForClient(rows[0].id)) });
  } catch (err) {
    console.error('[manager machine-areas create]', err);
    if (String(err.message || '').includes('unique')) {
      return res.status(409).json({ ok: false, error: 'duplicate', message: 'A machine with that name already exists.' });
    }
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not create machine.' });
  }
});

app.put('/api/manager/machine-areas/:id', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  const id = Number(req.params.id);
  const body = req.body || {};
  const name = String(body.name || '').trim();
  if (!Number.isInteger(id) || id <= 0 || !name) {
    return res.status(400).json({ ok: false, error: 'validation', message: 'Invalid machine data.' });
  }
  const sortOrder = body.sort_order != null ? Number(body.sort_order) : null;
  const active = body.active != null ? (body.active ? 1 : 0) : null;
  const fabWorkflowProvided =
    body.fab_workflow !== undefined && body.fab_workflow !== null && body.fab_workflow !== '';
  const requestedFabWorkflow = fabWorkflowProvided ? parseFabWorkflow(body.fab_workflow) : null;
  if (fabWorkflowProvided && !requestedFabWorkflow) {
    return res.status(400).json({
      ok: false,
      error: 'validation',
      message: 'Invalid Fabrication workflow. Use phase (Phase-Based) or simplified (Simplified).',
    });
  }
  try {
    const existingRow = await loadMachineRowForClient(id);
    const existing = existingRow ? [existingRow] : [];
    if (!existing.length) {
      return res.status(404).json({ ok: false, error: 'not_found', message: 'Machine not found.' });
    }
    let fabWorkflowChange = null;
    if (requestedFabWorkflow) {
      if (normalizeMachineWorkflow(existing[0].workflow) !== MACHINE_WORKFLOWS.WINDING) {
        return res.status(400).json({
          ok: false,
          error: 'validation',
          message: 'Fabrication workflow only applies to Winding (FAB) machines.',
        });
      }
      const current = Number(existing[0].fab_simplified) === 1 ? FAB_WORKFLOW.SIMPLIFIED : FAB_WORKFLOW.PHASE;
      if (requestedFabWorkflow !== current) {
        if (!isFabWorkflowSelectorEnabled()) {
          return res.status(403).json({
            ok: false,
            error: 'workflow_selector_disabled',
            message: 'The Fabrication workflow cannot be changed from the Manager. Contact your administrator.',
          });
        }
        const { blockers } = await fabWorkflowChangeBlockers(existing[0]);
        if (blockers.length) {
          return res.status(409).json({
            ok: false,
            error: 'active_assignments',
            message: `Cannot change ${existing[0].name} to ${FAB_WORKFLOW_LABEL[requestedFabWorkflow]} while it has unresolved production assignments. End Shift or finish them first.`,
            blockers,
          });
        }
        fabWorkflowChange = requestedFabWorkflow;
      }
    }
    if (active === 0 && Number(existing[0].active) !== 0) {
      const usage = await phase1.getMachineUsageSummary(id);
      const domeUsage = await phase3.machineDomeUsage(id);
      if (usage.has_open_production || domeUsage.has_open_production) {
        return res.status(409).json({
          ok: false,
          error: 'active_production',
          message: `Cannot deactivate ${existing[0].name} while production is active. End Shift or finish open sessions first.`,
        });
      }
    }
    let workflowNote = null;
    if (fabWorkflowChange) {
      const r = await fabEmployees.setMachineFabWorkflow(id, fabWorkflowChange);
      workflowNote =
        `${existing[0].name} is now ${FAB_WORKFLOW_LABEL[fabWorkflowChange]}.` +
        (r.released_carry_over ? ` Released ${r.released_carry_over} carried-over employee assignment(s).` : '');
    }
    await pool.query(
      `UPDATE machines SET
         name = $1,
         sort_order = COALESCE($2, sort_order),
         active = COALESCE($3, active),
         updated_at = $4::timestamptz
       WHERE id = $5`,
      [name, sortOrder, active, nowIso(), id]
    );
    return res.json({
      ok: true,
      machine: mapMachineForClient(await loadMachineRowForClient(id)),
      workflow_changed: Boolean(fabWorkflowChange),
      message: workflowNote,
    });
  } catch (err) {
    console.error('[manager machine-areas update]', err);
    if (err && err.code === 'active_assignments') {
      return res.status(409).json({
        ok: false,
        error: 'active_assignments',
        message: err.message,
        blockers: err.blockers || [],
      });
    }
    if (err && err.code === 'fab_schema_unavailable') {
      return res.status(500).json({
        ok: false,
        error: 'fab_schema_unavailable',
        message: 'Could not prepare the Simplified Fabrication schema. The workflow was not changed.',
      });
    }
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not update machine.' });
  }
});

/**
 * Safe remove: hard-delete unused machines; deactivate machines with history.
 */
app.post('/api/manager/machine-areas/:id/remove', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ ok: false, error: 'validation', message: 'Invalid machine id.' });
  }
  try {
    const { rows: existing } = await pool.query(
      `SELECT id, name, code, barcode, kiosk_slug, sort_order, active FROM machines WHERE id = $1`,
      [id]
    );
    if (!existing.length) {
      return res.status(404).json({ ok: false, error: 'not_found', message: 'Machine not found.' });
    }
    const machine = existing[0];
    const usage = await phase1.getMachineUsageSummary(id);
    const domeUsage = await phase3.machineDomeUsage(id);
    if (domeUsage.has_open_production) usage.has_open_production = true;
    if (domeUsage.has_history) usage.has_history = true;
    if (usage.has_open_production) {
      return res.status(409).json({
        ok: false,
        error: 'active_production',
        message: `Cannot remove ${machine.name} while production is active. End Shift or finish open sessions first.`,
      });
    }
    if (usage.has_history) {
      await pool.query(
        `UPDATE machines SET active = 0, updated_at = $1::timestamptz WHERE id = $2`,
        [nowIso(), id]
      );
      const { rows } = await pool.query(
        `SELECT id, name, code, barcode, kiosk_slug, sort_order, active FROM machines WHERE id = $1`,
        [id]
      );
      return res.json({
        ok: true,
        action: 'deactivated',
        machine: mapMachineForClient(rows[0]),
        message: `${machine.name} has production history, so it was deactivated instead of deleted.`,
      });
    }
    await pool.query(`UPDATE tanks SET wip_machine_id = NULL WHERE wip_machine_id = $1`, [id]);
    await pool.query(`DELETE FROM machines WHERE id = $1`, [id]);
    return res.json({
      ok: true,
      action: 'deleted',
      machine: mapMachineForClient(machine),
      message: `${machine.name} was permanently deleted.`,
    });
  } catch (err) {
    console.error('[manager machine-areas remove]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not remove machine.' });
  }
});

app.use((req, res, next) => {
  const p = String(req.path || '');
  if (
    p === '/login' ||
    p === '/manager-login' ||
    p === '/kiosk-login' ||
    p === '/install' ||
    p === '/install.html' ||
    p.startsWith('/api/auth/') ||
    p.startsWith('/api/debug/')
  ) {
    return next();
  }
  if (p === '/kiosk' || p === '/ipad-scan' || p === '/qa-qc') {
    return requireKiosk(req, res, next);
  }
  if (
    p === '/winding-kiosk' ||
    p === '/winding-kiosk.html' ||
    p === '/machine-kiosk.js' ||
    /^\/kiosk\/machine\/[^/]+$/.test(p)
  ) {
    return next();
  }
  if (p === '/teams' || p === '/teams.html' || p === '/teams.js' || p === '/machine-areas' || p === '/machine-areas.html' || p === '/machine-areas.js' || p === '/alert-email-settings' || p === '/alert-email-settings.html' || p === '/alert-email-settings.js') {
    return requireManager(req, res, next);
  }
  if (p === '/dome-inventory' || p === '/dome-inventory.html' || p === '/dome-inventory.js') {
    return requireManager(req, res, next);
  }
  if (p === '/bulkhead-inventory' || p === '/bulkhead-inventory.html' || p === '/bulkhead-inventory.js') {
    return requireManager(req, res, next);
  }
  if (
    p === '/scan' ||
    p === '/scan/' ||
    p === '/scan.html' ||
    p === '/scan.js' ||
    p === '/scan.css' ||
    p === '/ipad-scan'
  ) {
    return requireScanRole(req, res, next);
  }
  if (p === '/admin.html' || p === '/summary.html' || p === '/index.html' || p === '/system.html') {
    return requireManager(req, res, next);
  }
  if (p === '/system') {
    return requireManager(req, res, next);
  }
  if (
    p === '/manager-dashboard' ||
    p === '/manager' ||
    p === '/manager/tank-print' ||
    p === '/manager/command-print' ||
    p === '/dashboard' ||
    p === '/'
  ) {
    return requireManager(req, res, next);
  }
  if (p.startsWith('/api/kiosk/winding/')) {
    return next();
  }
  if (p.startsWith('/api/kiosk/assembly/')) {
    return next();
  }
  if (p.startsWith('/api/kiosk/dome/')) {
    return next();
  }
  if (p.startsWith('/api/kiosk/')) {
    return requireKiosk(req, res, next);
  }
  if (p.startsWith('/api/scan')) {
    return requireScanRole(req, res, next);
  }
  if (
    p.startsWith('/api/manager/') ||
    p.startsWith('/api/owner/') ||
    p.startsWith('/api/employees') ||
    p.startsWith('/api/tanks') ||
    p.startsWith('/api/export') ||
    p.startsWith('/api/payroll') ||
    p.startsWith('/api/summary') ||
    p.startsWith('/api/status') ||
    p.startsWith('/api/logs') ||
    p.startsWith('/api/scan_logs') ||
    p.startsWith('/api/dashboard') ||
    p.startsWith('/api/admin/') ||
    p.startsWith('/api/system/')
  ) {
    return requireManager(req, res, next);
  }
  return next();
});

/** Kiosk GET employee — JSON only; registered with other /api routes (not only before static). */
async function handleKioskEmployeeLookup(req, res) {
  try {
    const rawParam = req.params && req.params.code != null ? String(req.params.code) : '';
    const code = normalizeCode(rawParam);
    console.log('[kiosk lookup] code:', code || rawParam);
    if (!code) {
      return res.status(400).json({
        ok: false,
        error: 'missing_code',
        message: 'Missing employee code',
      });
    }

    const employee = await getEmployeeByCode(code);
    if (!employee) {
      console.log('[kiosk lookup] employee not found for:', code);
      return res.status(404).json({
        ok: false,
        error: 'unknown_employee',
        message: 'Employee not found',
      });
    }

    console.log('[kiosk lookup] employee found:', employee.name);
    if (!employee.is_active) {
      return res.status(403).json({
        ok: false,
        error: 'inactive_employee',
        message: 'Employee is inactive.',
      });
    }

    const paired = await getTodayPairingStateForEmployeeCode(code);
    const latest = paired.latestRow || (await getLatestLogForCode(code));
    const workState = await getEmployeeKioskWorkState(code);
    const next_status = await resolveExpectedNextStatus(code);

    let current_status = workState.phase;
    if (latest && String(latest.status || '').toUpperCase() === 'IN' && !paired.currentlyWorking) {
      current_status = 'OUT';
    }

    const staleRegularAuto =
      latest &&
      String(latest.status || '').toUpperCase() === 'IN' &&
      !paired.currentlyWorking &&
      paired.regularAutoEnded &&
      !paired.pendingOvertimeSession;
    let kiosk_notice = null;
    if (next_status === 'IN' && staleRegularAuto) {
      kiosk_notice = 'Regular shift auto-ended at 8 hours. Overtime started.';
    }

    let current_session_type = null;
    if (workState.on_clock && workState.phase === 'IN') {
      current_session_type = paired.pendingOvertimeSession ? 'OVERTIME' : 'REGULAR';
    }

    console.log('[kiosk lookup] current_status:', current_status);

    return res.json({
      ok: true,
      employee: {
        id: employee.id,
        code: String(employee.code),
        name: String(employee.name),
      },
      current_status,
      phase: workState.phase,
      next_status,
      currently_working: workState.on_clock,
      active_tank_number: workState.current_tank || workState.resume_tank,
      current_activity: workState.current_activity || workState.resume_activity,
      has_active_job: workState.has_active_job,
      waiting_for_job: workState.waiting_for_job,
      stop_reason: workState.stop_reason,
      resume_activity: workState.resume_activity,
      resume_tank: workState.resume_tank,
      current_session_type,
      kiosk_notice,
    });
  } catch (err) {
    console.error('[kiosk employee lookup error]', err);
    return res.status(500).json({
      ok: false,
      error: 'server_error',
      message: err && err.message ? String(err.message) : 'Server error',
    });
  }
}

app.get('/api/kiosk/employee/:code', handleKioskEmployeeLookup);
console.log('[kiosk] registered GET /api/kiosk/employee/:code');

app.post('/api/scan', async (req, res) => {
  const code = normalizeCode(req.body && req.body.code);
  if (!code) {
    return res.status(400).json({ ok: false, error: 'invalid_code', message: 'Missing or empty barcode.' });
  }

  const employee = await getEmployeeByCode(code);
  if (!employee) {
    return res.status(404).json({ ok: false, error: 'unknown_employee', message: 'Unknown barcode.' });
  }
  if (!employee.is_active) {
    return res.status(403).json({ ok: false, error: 'inactive_employee', message: 'Employee is inactive.' });
  }

  const latestAny = await getLatestLogForEmployeeCode(code);
  if (recentDuplicateScan(latestAny)) {
    return res.status(429).json({
      ok: false,
      error: 'duplicate_scan',
      message: 'Duplicate scan ignored. Please wait a moment before scanning again.',
    });
  }

  const workState = await getEmployeeKioskWorkState(code);
  if (workState.phase === 'STOP') {
    return res.status(409).json({
      ok: false,
      error: 'employee_stopped',
      message: 'Employee is on STOP. Use the kiosk to resume or clock out.',
    });
  }

  const status = await resolveExpectedNextStatus(code);
  const scannedAt = nowIso();

  /** Notes are set via PATCH after the modal (WORK on IN, REASON on OUT). */
  const ins = await pool.query(
    `INSERT INTO scan_logs (employee_code, employee_name, employee_id, status, scanned_at, note, note_category, note_value, tank_number)
     VALUES ($1, $2, $3, $4, $5::timestamptz, NULL, NULL, NULL, NULL)
     RETURNING id`,
    [code, employee.name, employee.id, status, scannedAt]
  );

  return res.json({
    ok: true,
    employee: { id: employee.id, code: employee.code, name: employee.name },
    status,
    scanned_at: scannedAt,
    log_id: ins.rows[0].id,
  });
});

app.post('/api/scan/resolve', async (req, res) => {
  const code = normalizeCode(req.body && req.body.code);
  if (!code) return res.status(400).json({ ok: false, error: 'invalid_code', message: 'Missing or empty barcode.' });
  const employee = await getEmployeeByCode(code);
  if (!employee) return res.status(404).json({ ok: false, error: 'unknown_employee', message: 'Unknown barcode.' });
  if (!employee.is_active) return res.status(403).json({ ok: false, error: 'inactive_employee', message: 'Employee is inactive.' });
  const status = await resolveExpectedNextStatus(code);
  const activeIn = await getCurrentActiveInSessionByCode(code);
  res.json({
    ok: true,
    employee: { id: employee.id, code: employee.code, name: employee.name },
    status,
    active_tank_number: activeIn && activeIn.tank_number ? String(activeIn.tank_number) : null,
  });
});

async function postScanRecord(req, res) {
  const auth = req.auth || currentAuthFromSession(req) || null;
  const code = normalizeCode(req.body && req.body.employee_code);
  const status = String((req.body && req.body.status) || '').toUpperCase();
  const noteCategory = normalizeNoteCategory(req.body && req.body.note_category);
  const noteValue = normalizeNoteValue(req.body && req.body.note_value);
  const tankRaw = normalizeTankNumber(req.body && req.body.tank_number);
  if (!code) return res.status(400).json({ ok: false, error: 'validation', message: 'employee_code is required.' });
  if (status !== 'IN' && status !== 'OUT') {
    return res.status(400).json({ ok: false, error: 'validation', message: 'status must be IN or OUT.' });
  }
  const employee = await getEmployeeByCode(code);
  if (!employee) return res.status(404).json({ ok: false, error: 'unknown_employee', message: 'Unknown employee.' });
  if (!employee.is_active) return res.status(403).json({ ok: false, error: 'inactive_employee', message: 'Employee is inactive.' });

  const latestAny = await getLatestLogForEmployeeCode(code);
  if (recentDuplicateScan(latestAny)) {
    return res.status(429).json({
      ok: false,
      error: 'duplicate_scan',
      message: 'Duplicate scan ignored. Please wait a moment before scanning again.',
    });
  }

  const pairedBefore = await getTodayPairingStateForEmployeeCode(code);
  const expected = await resolveExpectedNextStatus(code);
  if (expected !== status) {
    return res.status(409).json({ ok: false, error: 'status_mismatch', message: `Expected ${expected} for this employee.` });
  }

  if (status === 'IN') {
    if (noteCategory !== 'WORK' || !noteValue) {
      return res.status(400).json({ ok: false, error: 'validation', message: 'IN requires WORK activity.' });
    }
    if (!tankRaw) {
      return res.status(400).json({ ok: false, error: 'validation', message: 'IN requires tank_number.' });
    }
  }
  if (status === 'OUT') {
    if (noteCategory !== 'REASON' || !noteValue) {
      return res.status(400).json({ ok: false, error: 'validation', message: 'OUT requires REASON.' });
    }
  }

  const activeIn = await getCurrentActiveInSessionByCode(code);
  const resolvedTank = status === 'IN' ? tankRaw : tankRaw || (activeIn && activeIn.tank_number ? normalizeTankNumber(activeIn.tank_number) : null);
  const stationName = auth && auth.role === ROLE.KIOSK ? auth.station_name || null : null;
  const areaName = auth && auth.role === ROLE.KIOSK ? auth.area_name || null : null;
  const kioskUser = auth && auth.role === ROLE.KIOSK ? auth.username || null : null;
  if (resolvedTank) {
    const tankRow = await validateTankExists(resolvedTank);
    if (status === 'IN') {
      if (!tankRow) {
        return res.status(404).json(tankNotFoundBody());
      }
      const tankBlock = tankProductionBlockBody(tankRow);
      if (tankBlock) {
        if (tankBlock.error === 'tank_archived') {
          tankBlock.message = 'This tank is completed. Restore it in Tank Management before assigning work.';
        }
        return res.status(403).json(tankBlock);
      }
    }
  }
  const scannedAt = nowIso();

  let kiosk_message = null;
  if (status === 'OUT' && pairedBefore.currentlyWorking && pairedBefore.pendingOvertimeSession) {
    kiosk_message = 'Overtime ended.';
  }

  const ins = await pool.query(
    `INSERT INTO scan_logs (employee_code, employee_name, employee_id, status, scanned_at, note, note_category, note_value, tank_number, station_name, area_name, kiosk_user)
     VALUES ($1, $2, $3, $4, $5::timestamptz, $6, $7, $8, $9, $10, $11, $12)
     RETURNING id`,
    [
      code,
      employee.name,
      employee.id,
      status,
      scannedAt,
      noteValue,
      noteCategory,
      noteValue,
      resolvedTank,
      stationName,
      areaName,
      kioskUser,
    ]
  );
  res.json({
    ok: true,
    log_id: ins.rows[0].id,
    employee: { id: employee.id, code: employee.code, name: employee.name },
    status,
    note_category: noteCategory,
    note_value: noteValue,
    tank_number: resolvedTank,
    station_name: stationName,
    area_name: areaName,
    kiosk_user: kioskUser,
    scanned_at: scannedAt,
    kiosk_message,
  });
}

app.post('/api/scan/record', postScanRecord);
/** Kiosk multi-step flow: same body as /api/scan/record (single INSERT when all fields collected). */
app.post('/api/kiosk/complete-scan', postScanRecord);

app.post('/api/kiosk/work-action', async (req, res) => {
  try {
    await performKioskWorkAction(req, res);
  } catch (err) {
    console.error('[kiosk work-action]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not process scan action.' });
  }
});

/**
 * Adjust kiosk status rows so DB "IN" that is auto-ended after 8h shows as OUT (no extra DB writes).
 * @param {Array<object>} rowsFromDb
 */
async function applyEffectiveStatusToKioskRows(rowsFromDb) {
  const day = startEndOfLocalDay(localDateString());
  if (!day || !rowsFromDb.length) return rowsFromDb;
  const dayClose = Math.min(Date.now(), new Date(day.endIso).getTime());
  const carryMap = await fetchCarryInBeforeDay(day.startIso);
  const codes = [...new Set(rowsFromDb.map((r) => normalizeCode(r.employee_code)).filter(Boolean))];
  if (!codes.length) return rowsFromDb;
  const { rows: emRows } = await pool.query(
    `SELECT id, code FROM employees WHERE REPLACE(UPPER(TRIM(COALESCE(code, ''))), ' ', '') = ANY($1::text[])`,
    [codes]
  );
  const idByCode = new Map();
  for (const er of emRows) {
    idByCode.set(normalizeCode(er.code), Number(er.id));
  }
  const eids = [...new Set([...idByCode.values()].filter((n) => Number.isInteger(n) && n > 0))];
  if (!eids.length) return rowsFromDb;
  const logRes = await pool.query(
    `SELECT employee_id, employee_code, status, scanned_at, id, tank_number, note_value, note
     FROM scan_logs
     WHERE employee_id = ANY($1::int[])
       AND scanned_at >= $2::timestamptz AND scanned_at <= $3::timestamptz
     ORDER BY scanned_at ASC, id ASC`,
    [eids, day.startIso, day.endIso]
  );
  const byEmpId = new Map();
  for (const id of eids) byEmpId.set(id, []);
  for (const lg of logRes.rows) {
    const eid = Number(lg.employee_id);
    if (byEmpId.has(eid)) byEmpId.get(eid).push(lg);
  }
  const pairCache = new Map();
  for (const id of eids) {
    pairCache.set(id, pairEmployeeLogsForLocalDay(byEmpId.get(id) || [], id, carryMap, day, dayClose));
  }
  return rowsFromDb.map((r) => {
    const c = normalizeCode(r.employee_code);
    const eid = idByCode.get(c);
    if (!eid) return r;
    const paired = pairCache.get(eid);
    if (!paired) return r;
    let status = r.status;
    const st = String(status || '').toUpperCase();
    if (st === 'IN' && !paired.currentlyWorking) {
      status = 'OUT';
    } else if (st === 'STOP') {
      status = 'STOP';
    }
    return { ...r, status };
  });
}

app.get('/api/kiosk/status', async (req, res) => {
  try {
    const kioskAuth = currentKioskFromSession(req);
    const kioskArea = kioskAuth && kioskAuth.area_name ? String(kioskAuth.area_name).trim() : '';
    if (!kioskArea) {
      return res.status(400).json({
        ok: false,
        error: 'kiosk_area_missing',
        message: 'Kiosk area is missing from session.',
      });
    }

    const { rows } = await pool.query(
      `WITH latest_logs AS (
         SELECT DISTINCT ON (l.employee_id)
           l.employee_id,
           l.employee_code,
           l.employee_name,
           l.status,
           l.note_value,
           l.note,
           l.tank_number,
           l.area_name,
           l.station_name,
           l.scanned_at
         FROM scan_logs l
         WHERE l.employee_id IS NOT NULL
         ORDER BY l.employee_id, l.scanned_at DESC, l.id DESC
       )
       SELECT
         e.code AS employee_code,
         e.name AS employee_name,
         e.is_active AS is_active,
         latest_logs.status AS status,
         NULLIF(TRIM(latest_logs.note_value), '') AS note_value,
         NULLIF(TRIM(latest_logs.note), '') AS note,
         latest_logs.tank_number AS tank_number,
         latest_logs.area_name AS area_name,
         latest_logs.station_name AS station_name,
         latest_logs.scanned_at AS scanned_at
       FROM latest_logs
       JOIN employees e ON e.id = latest_logs.employee_id
       WHERE TRIM(COALESCE(latest_logs.area_name, '')) = $1
       ORDER BY LOWER(e.name) ASC`,
      [kioskArea]
    );

    const adjusted = await applyEffectiveStatusToKioskRows(rows);

    return res.json({
      ok: true,
      kiosk_area: kioskArea,
      rows: adjusted.map((r) => {
        const st = ['IN', 'OUT', 'STOP'].includes(String(r.status || '').toUpperCase())
          ? String(r.status).toUpperCase()
          : 'OUT';
        const noteVal = r.note_value ? String(r.note_value) : null;
        const noteText = r.note ? String(r.note).trim() : '';
        const stopReason = st === 'STOP' ? noteVal : null;
        const jobActivity =
          st === 'STOP' && noteText && noteText !== '-' && noteText !== noteVal ? noteText : null;
        return {
        employee_code: String(r.employee_code || ''),
        employee_name: String(r.employee_name || ''),
        status: st,
        note_value: noteVal,
        stop_reason: stopReason,
        job_activity: jobActivity,
        display_activity: st === 'STOP' ? jobActivity || '—' : noteVal,
        tank_number: r.tank_number ? String(r.tank_number) : null,
        area_name: r.area_name ? String(r.area_name) : null,
        station_name: r.station_name ? String(r.station_name) : null,
        scanned_at: r.scanned_at || null,
        is_active: Number(r.is_active) ? 1 : 0,
      };
      }),
    });
  } catch (err) {
    console.error('[kiosk status error]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Failed to load kiosk status.' });
  }
});

app.patch('/api/scan_logs/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ ok: false, error: 'invalid_id', message: 'Invalid log id.' });
  }
  const sel = await pool.query(`SELECT id, status FROM scan_logs WHERE id = $1`, [id]);
  const row = sel.rows[0];
  if (!row) {
    return res.status(404).json({ ok: false, error: 'not_found', message: 'Log row not found.' });
  }

  const body = req.body || {};
  const hasNoteCategory = Object.prototype.hasOwnProperty.call(body, 'note_category');
  const hasNoteValue = Object.prototype.hasOwnProperty.call(body, 'note_value');
  const hasNotePayload = hasNoteCategory || hasNoteValue;
  const hasTankPayload = Object.prototype.hasOwnProperty.call(body, 'tank_number');
  if (!hasNotePayload && !hasTankPayload) {
    return res.status(400).json({ ok: false, error: 'validation', message: 'Provide note and/or tank_number.' });
  }

  const catIn = body.note_category;
  const valIn = body.note_value;
  const cat = normalizeNoteCategory(catIn);
  const val = normalizeNoteValue(valIn);
  const tank = hasTankPayload ? normalizeTankNumber(body.tank_number) : null;

  if (hasNotePayload) {
    if (cat == null && val == null) {
      await pool.query(`UPDATE scan_logs SET note = NULL, note_category = NULL, note_value = NULL WHERE id = $1`, [id]);
    } else {
      if (!val) {
        return res.status(400).json({ ok: false, error: 'validation', message: 'note_value required when saving a note.' });
      }
      if (!cat) {
        return res.status(400).json({ ok: false, error: 'validation', message: 'note_category must be WORK or REASON.' });
      }
      if (row.status === 'IN' && cat !== 'WORK') {
        return res.status(400).json({ ok: false, error: 'validation', message: 'Clock-in notes must use category WORK.' });
      }
      if (row.status === 'OUT' && cat !== 'REASON') {
        return res.status(400).json({ ok: false, error: 'validation', message: 'Clock-out notes must use category REASON.' });
      }
      await pool.query(`UPDATE scan_logs SET note_category = $1, note_value = $2, note = $3 WHERE id = $4`, [cat, val, val, id]);
    }
  }

  let tankNumber = null;
  if (hasTankPayload) {
    if (tank) {
      const tankRow = await validateTankExists(tank);
      if (!tankRow) {
        return res.status(404).json(tankNotFoundBody());
      }
    }
    tankNumber = tank;
    await pool.query(`UPDATE scan_logs SET tank_number = $1 WHERE id = $2`, [tankNumber, id]);
  }

  const latestRes = await pool.query(`SELECT id, note_category, note_value, tank_number FROM scan_logs WHERE id = $1`, [id]);
  const latest = latestRes.rows[0];
  return res.json({
    ok: true,
    id,
    note_category: latest.note_category,
    note_value: latest.note_value,
    tank_number: latest.tank_number,
  });
});

app.get('/api/status', async (_req, res) => {
  const day = localDateString();
  const bounds = startEndOfLocalDay(day);
  let scansToday = 0;
  if (bounds) {
    const cRes = await pool.query(
      `SELECT COUNT(*)::int AS c FROM scan_logs WHERE scanned_at >= $1 AND scanned_at <= $2`,
      [bounds.startIso, bounds.endIso]
    );
    scansToday = cRes.rows[0].c;
  }

  const emRes = await pool.query(
    `SELECT id, code, name, is_active, hourly_rate, created_at, updated_at FROM employees ORDER BY LOWER(name) ASC`
  );
  const employees = emRes.rows;
  const workedMap = bounds ? await buildWorkedHoursMapForWindow(bounds, Math.min(Date.now(), new Date(bounds.endIso).getTime())) : new Map();
  const dayLogsByEmpId = new Map();
  if (bounds) {
    const dayLogsRes = await pool.query(
      `SELECT employee_id, employee_code, status, scanned_at, id, note_value, note, tank_number
       FROM scan_logs
       WHERE scanned_at >= $1::timestamptz AND scanned_at <= $2::timestamptz
       ORDER BY scanned_at ASC, id ASC`,
      [bounds.startIso, bounds.endIso]
    );
    for (const row of dayLogsRes.rows) {
      const eid = row.employee_id != null ? Number(row.employee_id) : null;
      if (!eid) continue;
      if (!dayLogsByEmpId.has(eid)) dayLogsByEmpId.set(eid, []);
      dayLogsByEmpId.get(eid).push(row);
    }
  }

  const payload = [];
  for (const e of employees) {
    const latestRes = await pool.query(
      `SELECT status, scanned_at, id FROM scan_logs WHERE employee_code = $1 ORDER BY scanned_at DESC, id DESC LIMIT 1`,
      [e.code]
    );
    const latest = latestRes.rows[0];
    let current_status = 'OUT';
    let last_scan_at = null;
    if (latest) {
      last_scan_at = latest.scanned_at;
    }
    const daily = await computeDailyHours(Number(e.id), day);
    if (latest) {
      const s = String(latest.status || '').toUpperCase();
      if (s === 'IN' && daily && !daily.currentlyWorking) current_status = 'OUT';
      else current_status = s;
    }
    const startMs =
      daily && daily.currentlyWorking && daily.currentSessionStart
        ? new Date(daily.currentSessionStart).getTime()
        : NaN;
    let effNow = Date.now();
    if (daily && daily.currentlyWorking && !daily.pendingOvertimeSession && daily.pendingRegularCapEndMs != null) {
      const cap = Number(daily.pendingRegularCapEndMs);
      if (Number.isFinite(cap)) effNow = Math.min(Date.now(), cap);
    }
    let elapsed_seconds = 0;
    let elapsed_paused = false;
    if (current_status === 'STOP' && latest) {
      const logs = dayLogsByEmpId.get(Number(e.id)) || [];
      const inStartMs = activeSessionStartMsBeforeStop(logs, latest);
      const stopMs = new Date(latest.scanned_at).getTime();
      if (inStartMs != null && Number.isFinite(stopMs)) {
        elapsed_seconds = Math.max(0, Math.floor((stopMs - inStartMs) / 1000));
      }
      elapsed_paused = true;
    } else if (daily && daily.currentlyWorking && Number.isFinite(startMs)) {
      elapsed_seconds = Math.max(0, Math.floor((effNow - startMs) / 1000));
    }
    payload.push({
      id: e.id,
      code: e.code,
      name: e.name,
      is_active: !!e.is_active,
      hourly_rate: Number.isFinite(Number(e.hourly_rate)) ? Number(e.hourly_rate) : 20,
      current_status,
      last_scan_at,
      daily_hours: Number.isFinite(Number(workedMap.get(Number(e.id)))) ? Number(workedMap.get(Number(e.id))) : 0,
      currently_working: !!(daily && daily.currentlyWorking),
      current_session_start: daily && daily.currentlyWorking ? daily.currentSessionStart : null,
      elapsed_seconds,
      elapsed_paused,
    });
  }

  res.json({ ok: true, scans_today: scansToday, employees: payload });
});

app.get('/api/dashboard/finished-jobs', async (req, res) => {
  console.log('[finished-jobs] endpoint called');
  const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);
  const todayOnly = req.query.today_only !== '0' && req.query.today_only !== 'false';
  const area = req.query.area ? String(req.query.area).trim() : 'ALL';
  try {
    const jobs = await fetchDashboardFinishedJobs({ area, todayOnly, limit });
    console.log('[finished-jobs] rows found:', jobs.length);
    return res.json({ success: true, count: jobs.length, jobs });
  } catch (err) {
    console.error('[finished-jobs] error:', err);
    return res.status(500).json({
      success: false,
      count: 0,
      jobs: [],
      error: 'server_error',
      message: err && err.message ? err.message : 'Could not load finished jobs.',
    });
  }
});

app.get('/api/dashboard/team-activity', async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  try {
    const { rows } = await pool.query(
      `WITH activity AS (
         SELECT ms.started_at AS event_time,
                t.name AS team_name,
                m.name AS machine_name,
                tk.tank_number,
                ms.activity_name AS phase_name,
                ms.status,
                'Started production' AS note,
                ms.id AS sort_id
         FROM machine_sessions ms
         JOIN teams t ON t.id = ms.team_id
         JOIN machines m ON m.id = ms.machine_id
         JOIN tanks tk ON tk.id = ms.tank_id
         UNION ALL
         SELECT ms.finished_at AS event_time,
                t.name AS team_name,
                m.name AS machine_name,
                tk.tank_number,
                ms.activity_name AS phase_name,
                'finished' AS status,
                'Part complete' AS note,
                ms.id AS sort_id
         FROM machine_sessions ms
         JOIN teams t ON t.id = ms.team_id
         JOIN machines m ON m.id = ms.machine_id
         JOIN tanks tk ON tk.id = ms.tank_id
         WHERE ms.finished_at IS NOT NULL
         UNION ALL
         SELECT ae.reported_at AS event_time,
                t.name AS team_name,
                m.name AS machine_name,
                tk.tank_number,
                COALESCE(ms.activity_name, '') AS phase_name,
                ae.status,
                CASE ae.alert_type WHEN 'qa_qc' THEN 'QA/QC Alert' ELSE 'Maintenance/Tooling Alert' END AS note,
                ae.id AS sort_id
         FROM alert_events ae
         LEFT JOIN machine_sessions ms ON ms.id = ae.session_id
         LEFT JOIN teams t ON t.id = ae.team_id
         LEFT JOIN machines m ON m.id = ae.machine_id
         LEFT JOIN tanks tk ON tk.id = ae.tank_id
         UNION ALL
         SELECT sl.scanned_at AS event_time,
                NULL AS team_name,
                COALESCE(sl.station_name, sl.area_name) AS machine_name,
                sl.tank_number,
                CASE WHEN sl.note_category = 'WORK' THEN sl.note_value ELSE NULL END AS phase_name,
                sl.status,
                COALESCE(sl.note, sl.note_value, sl.note_category, 'Manual scan') AS note,
                sl.id AS sort_id
         FROM scan_logs sl
       )
       SELECT event_time, team_name, machine_name, tank_number, phase_name, status, note
       FROM activity
       WHERE event_time IS NOT NULL
       ORDER BY event_time DESC, sort_id DESC
       LIMIT $1`,
      [limit]
    );
    return res.json({
      ok: true,
      logs: rows.map((r) => ({
        time: r.event_time,
        team: r.team_name || '—',
        machine: r.machine_name ? displayMachineName(r.machine_name) : '—',
        tank: r.tank_number || '—',
        phase: r.phase_name || '—',
        status: r.status || '—',
        note: r.note || '',
      })),
    });
  } catch (err) {
    console.error('[dashboard team activity]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load team scan activity.' });
  }
});

app.post('/api/dashboard/manual-scan', async (req, res) => {
  const raw = String(req.body && req.body.barcode != null ? req.body.barcode : '').trim();
  if (!raw) return res.status(400).json({ ok: false, error: 'validation', message: 'Enter a barcode.' });
  try {
    let parsed = phase1.parseScan(raw);
    if (parsed.type === 'unknown') {
      const teamByBarcode = await phase1.getTeamByBarcode(raw);
      if (teamByBarcode && Number(teamByBarcode.active)) {
        parsed = { type: 'team', value: phase1.normalizeTeamBarcode(raw) };
      }
    }
    let label = 'Unknown barcode';
    let detail = parsed.value || raw;
    if (parsed.type === 'team') {
      const team = await phase1.getTeamByBarcode(parsed.value);
      label = team ? 'Team barcode' : 'Team barcode not found';
      detail = team ? team.name : parsed.value;
    } else if (parsed.type === 'tank') {
      label = 'Tank barcode';
      detail = parsed.value;
    } else if (parsed.type === 'phase') {
      const phase = phase1.resolvePhase(parsed.value);
      label = 'Phase barcode';
      detail = phase ? phase.label : parsed.value;
    } else if (parsed.type === 'alert') {
      const alert = phase1.resolveAlert(parsed.value);
      label = 'Alert barcode';
      detail = alert ? alert.label : parsed.value;
    }
    return res.json({ ok: true, type: parsed.type, label, detail });
  } catch (err) {
    console.error('[dashboard manual scan]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not read barcode.' });
  }
});

app.get('/api/dashboard', async (_req, res) => {
  const [status, payroll] = await Promise.all([
    (async () => {
      const r = await pool.query(`SELECT 1`);
      void r;
      return null;
    })(),
    computePayrollForDate(localDateString()),
  ]);
  void status;
  const statusRes = await (async () => {
    const day = localDateString();
    const bounds = startEndOfLocalDay(day);
    let scansToday = 0;
    if (bounds) {
      const cRes = await pool.query(
        `SELECT COUNT(*)::int AS c FROM scan_logs WHERE scanned_at >= $1::timestamptz AND scanned_at <= $2::timestamptz`,
        [bounds.startIso, bounds.endIso]
      );
      scansToday = cRes.rows[0].c;
    }
    const emRes = await pool.query(
      `SELECT id, code, name, is_active, hourly_rate, created_at, updated_at FROM employees ORDER BY LOWER(name) ASC`
    );
    const workedMap = bounds ? await buildWorkedHoursMapForWindow(bounds, Math.min(Date.now(), new Date(bounds.endIso).getTime())) : new Map();
    const out = [];
    for (const e of emRes.rows) {
      const latestRes = await pool.query(
        `SELECT status, scanned_at FROM scan_logs WHERE employee_code = $1 ORDER BY scanned_at DESC, id DESC LIMIT 1`,
        [e.code]
      );
      const latest = latestRes.rows[0];
      const daily = await computeDailyHours(Number(e.id), day);
      let current_status = 'OUT';
      if (latest) {
        const s = String(latest.status || '').toUpperCase();
        if (s === 'IN' && daily && !daily.currentlyWorking) current_status = 'OUT';
        else current_status = s;
      }
      out.push({
        id: e.id,
        code: e.code,
        name: e.name,
        is_active: !!e.is_active,
        hourly_rate: Number.isFinite(Number(e.hourly_rate)) ? Number(e.hourly_rate) : 20,
        current_status,
        last_scan_at: latest ? latest.scanned_at : null,
        daily_hours: Number.isFinite(Number(workedMap.get(Number(e.id)))) ? Number(workedMap.get(Number(e.id))) : 0,
        currently_working: !!(daily && daily.currentlyWorking),
        current_session_start: daily && daily.currentlyWorking ? daily.currentSessionStart : null,
      });
    }
    return { scans_today: scansToday, employees: out };
  })();
  res.json({
    ok: true,
    date: localDateString(),
    scans_today: statusRes.scans_today,
    employees: statusRes.employees,
    payroll: payroll || null,
  });
});

app.get('/api/logs', async (req, res) => {
  let limit = Number(req.query.limit);
  if (!Number.isFinite(limit) || limit <= 0) limit = 50;
  limit = Math.min(Math.floor(limit), 500);

  const { rows } = await pool.query(
    `SELECT id, employee_id, employee_code, employee_name, status, scanned_at, note, note_category, note_value, tank_number, station_name, area_name, kiosk_user
     FROM scan_logs ORDER BY scanned_at DESC, id DESC LIMIT $1`,
    [limit]
  );

  res.json({ ok: true, logs: rows });
});

function csvEscape(value) {
  const s = value === undefined || value === null ? '' : String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function buildLogsCsvRows(rows) {
  const header = [
    'id',
    'employee_id',
    'employee_code',
    'employee_name',
    'status',
    'scanned_at',
    'note_category',
    'note_value',
    'tank_number',
    'station_name',
    'area_name',
    'kiosk_user',
    'note_display',
  ];
  const lines = [header.join(',')];
  for (const r of rows) {
    lines.push(
      [
        csvEscape(r.id),
        csvEscape(r.employee_id),
        csvEscape(r.employee_code),
        csvEscape(r.employee_name),
        csvEscape(r.status),
        csvEscape(r.scanned_at),
        csvEscape(r.note_category),
        csvEscape(r.note_value),
        csvEscape(r.tank_number),
        csvEscape(r.station_name),
        csvEscape(displayKioskAreaName(r.area_name)),
        csvEscape(r.kiosk_user),
        csvEscape(formatLogNoteDisplay(r)),
      ].join(',')
    );
  }
  return lines.join('\r\n');
}

function csvExportFilename(scope, start, end, employeeKey) {
  const emp = isAllEmployeesParam(employeeKey) ? '' : `_${normalizeCode(employeeKey)}`;
  if (scope === 'today') return `scan_logs${emp}_today_${localDateString()}.csv`;
  if (scope === 'range') return `scan_logs${emp}_${start}_to_${end}.csv`;
  return `scan_logs${emp}_all.csv`;
}

function pdfExportFilename(scope, start, end, employeeKey) {
  const emp = isAllEmployeesParam(employeeKey) ? 'all' : normalizeCode(employeeKey);
  if (scope === 'today') return `factory_scan_report_${emp}_today_${localDateString()}.pdf`;
  if (scope === 'range') return `factory_scan_report_${emp}_${start}_to_${end}.pdf`;
  return `factory_scan_report_${emp}_all.pdf`;
}

/** Unified CSV + PDF export: format, scope, date range, employee filter. */
app.get('/api/export', async (req, res) => {
  const format = String(req.query.format || '').toLowerCase();
  const scope = String(req.query.scope || '').toLowerCase();
  const employeeRaw = req.query.employee !== undefined ? String(req.query.employee) : 'all';
  const start = req.query.start ? String(req.query.start) : '';
  const end = req.query.end ? String(req.query.end) : '';

  if (format !== 'csv' && format !== 'pdf') {
    return res.status(400).json({ ok: false, error: 'invalid_format', message: 'format must be csv or pdf.' });
  }
  if (!['today', 'range', 'all'].includes(scope)) {
    return res.status(400).json({ ok: false, error: 'invalid_scope', message: 'scope must be today, range, or all.' });
  }

  if (scope === 'range') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !parseLocalDate(start)) {
      return res.status(400).json({ ok: false, error: 'validation', message: 'scope=range requires valid start (YYYY-MM-DD).' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(end) || !parseLocalDate(end)) {
      return res.status(400).json({ ok: false, error: 'validation', message: 'scope=range requires valid end (YYYY-MM-DD).' });
    }
    const sb = startEndOfLocalDay(start);
    const eb = startEndOfLocalDay(end);
    if (new Date(sb.startIso) > new Date(eb.endIso)) {
      return res.status(400).json({ ok: false, error: 'validation', message: 'start must be before or equal to end.' });
    }
  }

  let employeeKey = employeeRaw;
  if (!isAllEmployeesParam(employeeRaw)) {
    const emp = await getEmployeeByCode(normalizeCode(employeeRaw));
    if (!emp) {
      return res.status(404).json({ ok: false, error: 'employee_not_found', message: 'No employee with that code.' });
    }
    employeeKey = normalizeCode(employeeRaw);
  } else {
    employeeKey = 'all';
  }

  const logs = await queryScanLogsForExport({
    scope,
    start,
    end,
    employee: employeeKey,
  });

  if (format === 'csv') {
    const fname = csvExportFilename(scope, start, end, employeeKey);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
    return res.send('\ufeff' + buildLogsCsvRows(logs));
  }

  try {
    const payroll = await computePayrollForExport(scope, start, end, employeeKey);
    if (!payroll) {
      return res.status(404).json({ ok: false, error: 'employee_not_found', message: 'No employee with that code.' });
    }
    const buffer = await buildUnifiedExportPdfBuffer(payroll);
    const fname = pdfExportFilename(scope, start, end, employeeKey);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
    return res.send(buffer);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ ok: false, error: 'pdf_failed', message: 'PDF generation failed.' });
  }
});

async function summaryForLocalDate(yyyyMmDd) {
  const bounds = startEndOfLocalDay(yyyyMmDd);
  if (!bounds) return null;

  const emRes = await pool.query(`SELECT code, name, is_active FROM employees ORDER BY LOWER(name) ASC`);
  const employees = emRes.rows;

  const logRes = await pool.query(
    `SELECT employee_code, employee_name, status, scanned_at, note, note_category, note_value
     FROM scan_logs
     WHERE scanned_at >= $1 AND scanned_at <= $2
     ORDER BY scanned_at ASC, id ASC`,
    [bounds.startIso, bounds.endIso]
  );
  const logs = logRes.rows;

  const byCode = new Map();
  for (const e of employees) {
    byCode.set(e.code, {
      employee_code: e.code,
      employee_name: e.name,
      is_active: !!e.is_active,
      first_in: null,
      last_out: null,
      total_scans: 0,
      current_status: 'OUT',
      last_event_at: null,
    });
  }

  for (const log of logs) {
    let row = byCode.get(log.employee_code);
    if (!row) {
      row = {
        employee_code: log.employee_code,
        employee_name: log.employee_name,
        is_active: true,
        first_in: null,
        last_out: null,
        total_scans: 0,
        current_status: 'OUT',
        last_event_at: null,
      };
      byCode.set(log.employee_code, row);
    }
    row.total_scans += 1;
    if (log.status === 'IN') {
      if (!row.first_in) row.first_in = log.scanned_at;
    }
    if (log.status === 'OUT') {
      row.last_out = log.scanned_at;
    }
    row.current_status = log.status;
    row.last_event_at = log.scanned_at;
  }

  const rows = Array.from(byCode.values()).sort((a, b) =>
    a.employee_name.localeCompare(b.employee_name, undefined, { sensitivity: 'base' })
  );

  return { date: yyyyMmDd, rows };
}

app.get('/api/summary/today', async (_req, res) => {
  try {
    const day = localDateString();
    const summary = await buildTankDailySummary(day);
    if (!summary) return res.status(400).json({ ok: false, error: 'invalid_date' });
    res.json({ ok: true, ...summary });
  } catch (err) {
    console.error('[summary/today]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load daily summary.' });
  }
});

app.get('/api/summary', async (req, res) => {
  try {
    const q = req.query.date ? String(req.query.date) : localDateString();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(q) || !parseLocalDate(q)) {
      return res.status(400).json({ ok: false, error: 'invalid_date', message: 'date must be YYYY-MM-DD' });
    }
    const summary = await buildTankDailySummary(q);
    if (!summary) return res.status(400).json({ ok: false, error: 'invalid_date' });
    res.json({ ok: true, ...summary });
  } catch (err) {
    console.error('[summary]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load daily summary.' });
  }
});

app.get('/api/payroll/today', async (_req, res) => {
  const day = localDateString();
  const p = await computePayrollForDate(day);
  if (!p) return res.status(400).json({ ok: false, error: 'invalid_date' });
  res.json({ ok: true, ...p });
});

app.get('/api/payroll', async (req, res) => {
  const q = req.query.date ? String(req.query.date) : localDateString();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q) || !parseLocalDate(q)) {
    return res.status(400).json({ ok: false, error: 'invalid_date', message: 'date must be YYYY-MM-DD' });
  }
  const p = await computePayrollForDate(q);
  if (!p) return res.status(400).json({ ok: false, error: 'invalid_date' });
  res.json({ ok: true, ...p });
});

async function loadEmployeesForBadges({ ids, activeOnly, roleOverride }) {
  let rows;
  if (ids && ids.length) {
    const r = await pool.query(
      `SELECT id, code, name, badge_role FROM employees WHERE id = ANY($1::bigint[]) ORDER BY LOWER(name) ASC`,
      [ids]
    );
    rows = r.rows;
  } else if (activeOnly) {
    const r = await pool.query(
      `SELECT id, code, name, badge_role FROM employees WHERE is_active = 1 ORDER BY LOWER(name) ASC`
    );
    rows = r.rows;
  } else {
    const r = await pool.query(`SELECT id, code, name, badge_role FROM employees ORDER BY LOWER(name) ASC`);
    rows = r.rows;
  }
  return rows.map((e) => {
    const fromDb =
      e.badge_role != null && e.badge_role !== undefined ? String(e.badge_role).trim() : '';
    return {
      name: e.name,
      code: e.code,
      badge_role: roleOverride || fromDb,
    };
  });
}

app.get('/api/employees/badges.pdf', async (req, res) => {
  try {
    const activeOnly = req.query.active_only !== '0' && req.query.active_only !== 'false';
    const roleOverride = req.query.role ? String(req.query.role).trim() : null;
    let ids = null;
    if (req.query.ids) {
      ids = String(req.query.ids)
        .split(',')
        .map((x) => Number(String(x).trim()))
        .filter((n) => Number.isInteger(n) && n > 0);
    }
    const employees = await loadEmployeesForBadges({
      ids: ids && ids.length ? ids : null,
      activeOnly: ids && ids.length ? false : activeOnly,
      roleOverride,
    });
    if (!employees.length) {
      return res.status(404).json({ ok: false, message: 'No employees found for badge print.' });
    }
    const buf = await buildEmployeeBadgesPdfBuffer(employees);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="fgt-employee-badges.pdf"');
    return res.send(buf);
  } catch (err) {
    console.error('[badge pdf] batch', err);
    return res.status(500).json({ ok: false, message: err.message || 'Could not generate badges.' });
  }
});

app.get('/api/employees/:id/badge.pdf', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ ok: false, message: 'Invalid employee id.' });
  }
  try {
    const roleOverride = req.query.role ? String(req.query.role).trim() : null;
    const employees = await loadEmployeesForBadges({ ids: [id], activeOnly: false, roleOverride });
    if (!employees.length) {
      return res.status(404).json({ ok: false, message: 'Employee not found.' });
    }
    const buf = await buildEmployeeBadgesPdfBuffer(employees);
    const code = String(employees[0].code || 'employee').replace(/[^\w-]+/g, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="fgt-badge-${code}.pdf"`);
    return res.send(buf);
  } catch (err) {
    console.error('[badge pdf] single', err);
    return res.status(500).json({ ok: false, message: err.message || 'Could not generate badge.' });
  }
});

app.get('/api/employees', async (req, res) => {
  const search = req.query.search ? String(req.query.search).trim() : '';
  const day = localDateString();
  const bounds = startEndOfLocalDay(day);
  const workedMap = bounds ? await buildWorkedHoursMapForWindow(bounds, Math.min(Date.now(), new Date(bounds.endIso).getTime())) : new Map();
  let rows;
  if (search) {
    const safe = search.replace(/%/g, '').replace(/_/g, '');
    const pattern = `%${safe}%`;
    const r = await pool.query(
      `SELECT id, code, name, is_active, hourly_rate, badge_role, created_at, updated_at FROM employees
       WHERE lower(code) LIKE lower($1) OR lower(name) LIKE lower($2)
       ORDER BY LOWER(name) ASC`,
      [pattern, pattern]
    );
    rows = r.rows;
  } else {
    const r = await pool.query(
      `SELECT id, code, name, is_active, hourly_rate, badge_role, created_at, updated_at FROM employees ORDER BY LOWER(name) ASC`
    );
    rows = r.rows;
  }
  const shopsReady = await isEmployeeShopsReady();
  const shopsMap = await loadEmployeeShopsMap(search ? rows.map((e) => Number(e.id)) : null);
  const conflictsMap = await loadEmployeeShopConflicts(shopsMap, null);
  res.json({
    ok: true,
    shop_assignment_ready: shopsReady,
    shop_options: EMPLOYEE_SHOPS,
    employees: rows.map((e) => ({
      ...e,
      is_active: !!e.is_active,
      hourly_rate: Number.isFinite(Number(e.hourly_rate)) ? Number(e.hourly_rate) : 20,
      badge_role: e.badge_role ? String(e.badge_role) : '',
      daily_hours: Number.isFinite(Number(workedMap.get(Number(e.id)))) ? Number(workedMap.get(Number(e.id))) : 0,
      shops: shopsMap.get(Number(e.id)) || [],
      shop_conflicts: conflictsMap.get(Number(e.id)) || [],
    })),
  });
});

async function employeeShopFields(employeeId) {
  const shopsMap = await loadEmployeeShopsMap([employeeId]);
  const conflictsMap = await loadEmployeeShopConflicts(shopsMap, [employeeId]);
  return {
    shops: shopsMap.get(employeeId) || [],
    shop_conflicts: conflictsMap.get(employeeId) || [],
  };
}

/** Clear 503 when shops are sent before the manual migration has created employee_shops. */
async function rejectShopsWithoutTable(res, parsedShops) {
  if (!parsedShops.provided || !parsedShops.shops.length) return false;
  if (await isEmployeeShopsReady()) return false;
  res.status(503).json({
    ok: false,
    error: 'shop_assignment_not_ready',
    message:
      'Shop Assignment is not available yet — the employee_shops database migration has not been run. Clear the Shop Assignment to save other changes.',
  });
  return true;
}

app.get('/api/employees/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ ok: false, error: 'invalid_id', message: 'Invalid employee id.' });
  }
  const r = await pool.query(
    'SELECT id, code, name, is_active, hourly_rate, badge_role, created_at, updated_at FROM employees WHERE id = $1',
    [id]
  );
  if (!r.rows.length) {
    return res.status(404).json({ ok: false, error: 'not_found', message: 'Employee not found.' });
  }
  const e = r.rows[0];
  return res.json({
    ok: true,
    shop_assignment_ready: await isEmployeeShopsReady(),
    shop_options: EMPLOYEE_SHOPS,
    employee: {
      ...e,
      is_active: !!e.is_active,
      hourly_rate: Number.isFinite(Number(e.hourly_rate)) ? Number(e.hourly_rate) : 20,
      badge_role: e.badge_role ? String(e.badge_role) : '',
      ...(await employeeShopFields(id)),
    },
  });
});

app.post('/api/employees', async (req, res) => {
  const code = normalizeCode(req.body && req.body.code);
  const name = req.body && req.body.name !== undefined ? String(req.body.name).trim() : '';
  if (!code || !name) {
    return res.status(400).json({ ok: false, error: 'validation', message: 'code and name are required.' });
  }
  const hourly_rate = parseHourlyRate(req.body && req.body.hourly_rate);
  const badge_role = parseBadgeRoleInput(req.body);
  const parsedShops = parseEmployeeShopsInput(req.body);
  if (parsedShops.error) {
    return res.status(400).json({ ok: false, error: 'validation', message: parsedShops.error });
  }
  if (await rejectShopsWithoutTable(res, parsedShops)) return;

  const ts = nowIso();
  let client = null;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const ins = await client.query(
      `INSERT INTO employees (code, name, is_active, hourly_rate, badge_role, created_at, updated_at)
       VALUES ($1, $2, 1, $3, $4, $5::timestamptz, $6::timestamptz)
       RETURNING id, code, name, is_active, hourly_rate, badge_role, created_at, updated_at`,
      [code, name, hourly_rate, badge_role, ts, ts]
    );
    const created = ins.rows[0];
    if (parsedShops.shops.length) {
      await replaceEmployeeShops(client, Number(created.id), parsedShops.shops);
    }
    await client.query('COMMIT');
    return res.status(201).json({
      ok: true,
      employee: {
        ...created,
        is_active: !!created.is_active,
        hourly_rate: Number(created.hourly_rate),
        shops: parsedShops.shops,
        shop_conflicts: [],
      },
    });
  } catch (e) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    if (e && e.code === '23505') {
      return res.status(409).json({ ok: false, error: 'duplicate_code', message: 'Employee code already exists.' });
    }
    return res.status(500).json({ ok: false, error: 'server', message: 'Could not create employee.' });
  } finally {
    if (client) client.release();
  }
});

app.put('/api/employees/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ ok: false, error: 'invalid_id' });

  const ex = await pool.query('SELECT id FROM employees WHERE id = $1', [id]);
  if (!ex.rows.length) return res.status(404).json({ ok: false, error: 'not_found' });

  const code = normalizeCode(req.body && req.body.code);
  const name = req.body && req.body.name !== undefined ? String(req.body.name).trim() : '';
  if (!code || !name) {
    return res.status(400).json({ ok: false, error: 'validation', message: 'code and name are required.' });
  }
  const hourly_rate = parseHourlyRate(req.body && req.body.hourly_rate);
  const statusRaw = String((req.body && req.body.status) || '').trim().toUpperCase();
  const is_active = statusRaw === 'INACTIVE' ? 0 : 1;
  const badge_role = parseBadgeRoleInput(req.body);
  const parsedShops = parseEmployeeShopsInput(req.body);
  if (parsedShops.error) {
    return res.status(400).json({ ok: false, error: 'validation', message: parsedShops.error });
  }
  if (await rejectShopsWithoutTable(res, parsedShops)) return;
  // Shops are replaced only when sent; team memberships and shifts are never changed here.
  const writeShops = parsedShops.provided && (await isEmployeeShopsReady());

  const ts = nowIso();
  let client = null;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query(
      `UPDATE employees SET code = $1, name = $2, hourly_rate = $3, is_active = $4, badge_role = $5, updated_at = $6::timestamptz WHERE id = $7`,
      [code, name, hourly_rate, is_active, badge_role, ts, id]
    );
    if (writeShops) await replaceEmployeeShops(client, id, parsedShops.shops);
    await client.query('COMMIT');
  } catch (e) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    if (e && e.code === '23505') {
      return res.status(409).json({ ok: false, error: 'duplicate_code', message: 'Employee code already exists.' });
    }
    return res.status(500).json({ ok: false, error: 'server', message: 'Could not update employee.' });
  } finally {
    if (client) client.release();
  }

  const updatedRes = await pool.query(
    'SELECT id, code, name, is_active, hourly_rate, badge_role, created_at, updated_at FROM employees WHERE id = $1',
    [id]
  );
  const updated = updatedRes.rows[0];
  res.json({
    success: true,
    ok: true,
    employee: {
      ...updated,
      is_active: !!updated.is_active,
      hourly_rate: Number(updated.hourly_rate),
      badge_role: updated.badge_role ? String(updated.badge_role) : '',
      ...(await employeeShopFields(id)),
    },
  });
});

app.delete('/api/employees/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ ok: false, error: 'invalid_id' });

  const del = await pool.query('DELETE FROM employees WHERE id = $1', [id]);
  if (del.rowCount === 0) return res.status(404).json({ ok: false, error: 'not_found' });
  res.json({ ok: true });
});

app.patch('/api/employees/:id/toggle-active', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ ok: false, error: 'invalid_id' });

  const rowRes = await pool.query('SELECT id, is_active FROM employees WHERE id = $1', [id]);
  const row = rowRes.rows[0];
  if (!row) return res.status(404).json({ ok: false, error: 'not_found' });

  const next = row.is_active ? 0 : 1;
  const ts = nowIso();
  await pool.query('UPDATE employees SET is_active = $1, updated_at = $2::timestamptz WHERE id = $3', [next, ts, id]);
  const updatedRes = await pool.query(
    'SELECT id, code, name, is_active, hourly_rate, created_at, updated_at FROM employees WHERE id = $1',
    [id]
  );
  const updated = updatedRes.rows[0];
  res.json({
    ok: true,
    employee: { ...updated, is_active: !!updated.is_active, hourly_rate: Number(updated.hourly_rate) },
  });
});

app.get('/api/tanks', async (req, res) => {
  const search = String(req.query.search || '').trim();
  const statusFilter = String(req.query.status || 'active').trim().toLowerCase();
  const activeOnly = String(req.query.active_only || '').toLowerCase() === '1';
  if (statusFilter === 'trash') {
    try {
      await assertTankTrashSchemaReady();
    } catch (err) {
      console.error('[tanks trash list] schema:', err);
      return res.status(503).json({
        ok: false,
        error: 'schema_not_ready',
        message: 'Trash is not available because the database schema is not fully migrated. Restart the server to run migrations.',
      });
    }
  }
  let sql = `SELECT ${TANK_SELECT_COLUMNS} FROM tanks WHERE 1=1`;
  const params = [];
  let n = 1;
  if (statusFilter === 'trash') {
    sql += ` AND ${tankInTrashClause()}`;
  } else {
    sql += ` AND ${tankNotDeletedClause()}`;
    if (statusFilter === 'active') {
      sql += ` AND LOWER(TRIM(COALESCE(status, ''))) IN ('active', 'paused', 'waiting', '', 'ready_for_assembly', 'assembly_in_progress', 'ready_for_qa', 'qa_in_progress', 'qa_failed', 'ready_for_testing', 'testing_in_progress', 'testing_failed', 'removed_from_assembly', 'ready_for_dome_install', 'ready_for_final_completion', 'dome_installed', 'rework_required')`;
    } else if (statusFilter === 'waiting') {
      sql += ` AND LOWER(TRIM(COALESCE(status, ''))) = 'waiting'`;
    } else if (statusFilter === 'archived') {
      sql += ` AND LOWER(TRIM(status)) = 'archived'`;
    } else if (statusFilter === 'all') {
      if (activeOnly) {
        sql += ` AND (LOWER(TRIM(COALESCE(status, ''))) IN ('active', 'waiting', 'paused', 'ready_for_assembly', 'assembly_in_progress', 'ready_for_qa', 'qa_in_progress', 'qa_failed', 'ready_for_testing', 'testing_in_progress', 'testing_failed', 'removed_from_assembly', 'ready_for_dome_install', 'ready_for_final_completion', 'dome_installed', 'rework_required') OR TRIM(COALESCE(status, '')) = '')`;
      }
    } else {
      return res.status(400).json({
        ok: false,
        error: 'validation',
        message: 'status filter must be active, waiting, completed, trash, or all.',
      });
    }
  }
  if (search) {
    sql += ` AND (tank_number ILIKE $${n} OR COALESCE(description, '') ILIKE $${n})`;
    params.push(`%${search}%`);
    n += 1;
  }
  if (statusFilter === 'trash') {
    sql += ` ORDER BY deleted_at DESC NULLS LAST, tank_number ASC`;
  } else {
    sql += ` ORDER BY CASE WHEN LOWER(TRIM(COALESCE(status, ''))) IN ('active', '', 'ready_for_assembly', 'assembly_in_progress', 'ready_for_qa', 'qa_in_progress', 'qa_failed', 'ready_for_testing', 'testing_in_progress', 'testing_failed', 'removed_from_assembly', 'ready_for_dome_install', 'ready_for_final_completion', 'dome_installed', 'rework_required', 'paused', 'waiting') THEN 0 ELSE 1 END, updated_at DESC, tank_number ASC`;
  }
  const { rows } = await pool.query(sql, params);
  const trashCount = await getTrashTankCount();
  const tanks = [];
  for (const row of rows) {
    const mapped = mapTankRowForApi(row);
    const st = String((mapped && mapped.status) || '')
      .trim()
      .toLowerCase();
    if (
      st === 'ready_for_testing' ||
      st === 'testing_in_progress' ||
      st === 'testing_failed'
    ) {
      try {
        const ctx = await phase2.getTestingFailureContext(mapped.id);
        tanks.push({
          ...mapped,
          vacuum_retest_required: ctx.vacuum_retest_required,
          brine_retest_required: ctx.brine_retest_required,
          vacuum_retest_in_progress: ctx.vacuum_retest_in_progress,
          brine_retest_in_progress: ctx.brine_retest_in_progress,
          latest_failed_vacuum: ctx.latest_failed_vacuum,
          latest_failed_brine: ctx.latest_failed_brine,
          testing_status_detail: ctx.testing_status_detail,
          testing_status_label: ctx.testing_status_label,
        });
        continue;
      } catch (_err) {
        /* non-fatal */
      }
    }
    tanks.push(mapped);
  }
  try {
    const domeMap = await phase3.tankDomeSummaries(tanks.map((t) => t.id));
    for (const t of tanks) {
      const d = domeMap.get(Number(t.id));
      if (d) t.dome_summary = d;
    }
  } catch (err) {
    console.warn('[tanks list] dome summaries (noncritical):', err.message);
  }
  try {
    const bhMap = await phase3Bulkhead.tankBulkheadSummaries(tanks.map((t) => t.id));
    for (const t of tanks) {
      const b = bhMap.get(Number(t.id));
      if (b) t.bulkhead_summary = b;
    }
  } catch (err) {
    console.warn('[tanks list] bulkhead summaries (noncritical):', err.message);
  }
  if (statusFilter !== 'trash') {
    try {
      const deptMap = await tankDepartments.tankDepartmentSummaries(tanks.map((t) => t.id));
      for (const t of tanks) {
        const d = deptMap.get(Number(t.id));
        t.departments = d ? d.departments : [];
        // Legacy dome statuses are never shown as lifecycle status (Dome Install is part of FAB).
        if (d && d.display_status) t.display_status = d.display_status;
        // Complete Tank eligibility from actual FAB/Assembly/Testing/QA records (never the dome).
        t.can_complete = d ? Boolean(d.can_complete) : false;
        t.completion_blockers = d ? d.completion_blockers : [];
      }
    } catch (err) {
      console.warn('[tanks list] department summaries (noncritical):', err.message);
    }
  }
  res.json({ ok: true, tanks, trash_count: trashCount });
});

app.post('/api/tanks', async (req, res) => {
  const body = req.body || {};
  const tank_number = normalizeTankNumber(body.tank_number);
  const description = body.description != null ? String(body.description).trim().slice(0, 200) : '';
  const customer = body.customer != null ? String(body.customer).trim().slice(0, 120) : '';
  const model = body.model != null ? String(body.model).trim().slice(0, 120) : '';
  const priority = body.priority != null ? String(body.priority).trim().slice(0, 40) : '';
  const due_date = body.due_date ? String(body.due_date).slice(0, 10) : null;
  const notes = body.notes != null ? String(body.notes).trim().slice(0, 2000) : '';
  // Phase 1 (main): up to 8 pieces. Phase 2: requires_test flag.
  const piece_count = Math.min(8, Math.max(1, Number(body.piece_count) || 1));
  const requires_test = parseRequiresTestFlag(body.requires_test, false);
  if (!tank_number) {
    return res.status(400).json({ ok: false, error: 'validation', message: 'tank_number is required.' });
  }
  const ts = nowIso();
  try {
    const ins = await pool.query(
      `INSERT INTO tanks
         (tank_number, description, status, created_at, updated_at, customer, model, priority, due_date, notes, piece_count, current_piece_number, requires_test)
       VALUES ($1, $2, 'waiting', $3::timestamptz, $4::timestamptz, $5, $6, $7, $8, $9, $10, 1, $11)
       RETURNING id`,
      [tank_number, description, ts, ts, customer, model, priority, due_date, notes, piece_count, requires_test]
    );
    const tid = ins.rows[0].id;
    for (let n = 1; n <= piece_count; n += 1) {
      await pool.query(
        `INSERT INTO tank_pieces (tank_id, piece_number, status, created_at, updated_at)
         VALUES ($1, $2, 'pending', NOW(), NOW()) ON CONFLICT DO NOTHING`,
        [tid, n]
      );
    }
    const tankRes = await pool.query(`SELECT ${TANK_SELECT_COLUMNS} FROM tanks WHERE id = $1`, [tid]);
    return res.status(201).json({ ok: true, tank: mapTankRowForApi(tankRes.rows[0]) });
  } catch (e) {
    if (e && e.code === '23505') {
      const existing = await findTankNumberConflict(tank_number);
      if (existing && isTankDeleted(existing)) {
        return res.status(409).json({
          ok: false,
          error: 'tank_in_trash',
          message: `Tank ${tank_number} exists in Trash. Restore it or permanently delete it before reusing this tank number.`,
        });
      }
      return res.status(409).json({ ok: false, error: 'duplicate_tank', message: 'Tank number already exists.' });
    }
    return res.status(500).json({ ok: false, error: 'server', message: 'Could not create tank.' });
  }
});

app.put('/api/tanks/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ ok: false, error: 'invalid_id' });
  const current = await pool.query(`SELECT * FROM tanks WHERE id = $1`, [id]);
  if (!current.rows.length) return res.status(404).json({ ok: false, error: 'not_found' });
  if (isTankDeleted(current.rows[0])) {
    return res.status(409).json({ ok: false, error: 'tank_in_trash', message: 'This tank is in Trash. Restore it from Trash to edit.' });
  }
  const body = req.body || {};
  const tank_number = normalizeTankNumber(body.tank_number != null ? body.tank_number : current.rows[0].tank_number);
  const description =
    body.description != null ? String(body.description).trim().slice(0, 200) : current.rows[0].description || '';
  const customer = body.customer != null ? String(body.customer).trim().slice(0, 120) : current.rows[0].customer || '';
  const model = body.model != null ? String(body.model).trim().slice(0, 120) : current.rows[0].model || '';
  const priority = body.priority != null ? String(body.priority).trim().slice(0, 40) : current.rows[0].priority || '';
  const due_date =
    body.due_date !== undefined
      ? body.due_date
        ? String(body.due_date).slice(0, 10)
        : null
      : current.rows[0].due_date || null;
  const notes = body.notes != null ? String(body.notes).trim().slice(0, 2000) : current.rows[0].notes || '';
  const requires_test =
    body.requires_test !== undefined
      ? parseRequiresTestFlag(body.requires_test, false)
      : parseRequiresTestFlag(current.rows[0].requires_test, false);
  let piece_count = Math.min(
    8,
    Math.max(1, Number(body.piece_count != null ? body.piece_count : current.rows[0].piece_count) || 1)
  );
  const prevPieceCount = Math.min(8, Math.max(1, Number(current.rows[0].piece_count) || 1));
  if (body.piece_count != null && piece_count !== prevPieceCount) {
    const hasActivity = await phase1.tankHasProductionActivity(id);
    if (hasActivity && piece_count < prevPieceCount) {
      const maxActive = await phase1.maxPieceNumberWithActivity(id);
      if (piece_count < maxActive) {
        return res.status(409).json({
          ok: false,
          error: 'piece_count_locked',
          message: `Cannot reduce pieces below ${maxActive} because production activity already exists on those pieces.`,
          min_piece_count: maxActive,
          has_production_activity: true,
        });
      }
    }
  }
  const status =
    body.status != null && String(body.status).trim() !== ''
      ? normalizeTankStatus(body.status)
      : normalizeTankStatus(current.rows[0].status);
  if (!tank_number) return res.status(400).json({ ok: false, error: 'validation', message: 'tank_number is required.' });
  const ts = nowIso();
  try {
    const becomingArchived = status === 'archived' && normalizeTankStatus(current.rows[0].status) !== 'archived';
    const becomingActive =
      (status === 'active' || status === 'waiting') && normalizeTankStatus(current.rows[0].status) === 'archived';
    if (becomingArchived) {
      const fin = await phase2.finalizeTankCompletion(id, {
        at: ts,
        beforeComplete: phase3.makeCompletionGate(req.body && req.body.dome_override_reason, managerAuditName(req)),
      });
      if (!fin.ok) {
        return res.status(fin.status || 409).json(fin.body || { ok: false, error: 'not_ready_for_final' });
      }
      // Still apply other field updates on archived tank (without resetting status/completed_at).
      await pool.query(
        `UPDATE tanks SET
           tank_number = $1, description = $2, updated_at = $3::timestamptz,
           customer = $4, model = $5, priority = $6, due_date = $7, notes = $8, piece_count = $9,
           requires_test = $10
         WHERE id = $11`,
        [tank_number, description, ts, customer, model, priority, due_date, notes, piece_count, requires_test, id]
      );
      for (let n = 1; n <= piece_count; n += 1) {
        await pool.query(
          `INSERT INTO tank_pieces (tank_id, piece_number, status, created_at, updated_at)
           VALUES ($1, $2, 'pending', NOW(), NOW()) ON CONFLICT DO NOTHING`,
          [id, n]
        );
      }
      await phase1.ensureTankPieces(id, piece_count, { pruneExtras: piece_count < prevPieceCount });
      const tankRes2 = await pool.query(`SELECT ${TANK_SELECT_COLUMNS} FROM tanks WHERE id = $1`, [id]);
      return res.json({ ok: true, tank: mapTankRowForApi(tankRes2.rows[0]) });
    }
    const completedAt = becomingActive ? null : current.rows[0].completed_at;
    await pool.query(
      `UPDATE tanks SET
         tank_number = $1, description = $2, status = $3, completed_at = $4, updated_at = $5::timestamptz,
         customer = $6, model = $7, priority = $8, due_date = $9, notes = $10, piece_count = $11,
         requires_test = $12
       WHERE id = $13`,
      [
        tank_number,
        description,
        status,
        completedAt,
        ts,
        customer,
        model,
        priority,
        due_date,
        notes,
        piece_count,
        requires_test,
        id,
      ]
    );
    for (let n = 1; n <= piece_count; n += 1) {
      await pool.query(
        `INSERT INTO tank_pieces (tank_id, piece_number, status, created_at, updated_at)
         VALUES ($1, $2, 'pending', NOW(), NOW()) ON CONFLICT DO NOTHING`,
        [id, n]
      );
    }
    await phase1.ensureTankPieces(id, piece_count, { pruneExtras: piece_count < prevPieceCount });
  } catch (e) {
    if (e && e.code === '23505') {
      const existing = await findTankNumberConflict(tank_number);
      if (existing && isTankDeleted(existing) && Number(existing.id) !== id) {
        return res.status(409).json({
          ok: false,
          error: 'tank_in_trash',
          message: `Tank ${tank_number} exists in Trash. Restore it or permanently delete it before reusing this tank number.`,
        });
      }
      return res.status(409).json({ ok: false, error: 'duplicate_tank', message: 'Tank number already exists.' });
    }
    return res.status(500).json({ ok: false, error: 'server', message: 'Could not update tank.' });
  }
  const tankRes = await pool.query(`SELECT ${TANK_SELECT_COLUMNS} FROM tanks WHERE id = $1`, [id]);
  res.json({ ok: true, tank: mapTankRowForApi(tankRes.rows[0]) });
});

app.patch('/api/tanks/:id/archive', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ ok: false, error: 'invalid_id' });
  const rowRes = await pool.query(`SELECT id, deleted_at, status FROM tanks WHERE id = $1`, [id]);
  if (!rowRes.rows.length) return res.status(404).json({ ok: false, error: 'not_found' });
  if (isTankDeleted(rowRes.rows[0])) {
    return res.status(409).json({ ok: false, error: 'tank_in_trash', message: 'This tank is in Trash.' });
  }
  // Manager "Complete Tank" = final factory completion (distinct from Winding FAB Tank Complete).
  const result = await phase2.finalizeTankCompletion(id, {
    at: nowIso(),
    beforeComplete: phase3.makeCompletionGate(req.body && req.body.dome_override_reason, managerAuditName(req)),
  });
  if (!result.ok) {
    return res.status(result.status || 400).json(result.body || { ok: false, error: 'complete_failed' });
  }
  const tankRes = await pool.query(`SELECT ${TANK_SELECT_COLUMNS} FROM tanks WHERE id = $1`, [id]);
  res.json({
    ok: true,
    action: 'manager_complete_tank',
    tank: mapTankRowForApi(tankRes.rows[0]),
    message: (result.body && result.body.message) || 'Tank completed — ready to ship.',
  });
});

app.patch('/api/tanks/:id/restore', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ ok: false, error: 'invalid_id' });
  const rowRes = await pool.query(`SELECT id, deleted_at FROM tanks WHERE id = $1`, [id]);
  if (!rowRes.rows.length) return res.status(404).json({ ok: false, error: 'not_found' });
  if (isTankDeleted(rowRes.rows[0])) {
    return res.status(409).json({ ok: false, error: 'tank_in_trash', message: 'This tank is in Trash. Use Restore from the Trash view.' });
  }
  const ts = nowIso();
  await pool.query(
    `UPDATE tanks SET status = 'waiting', completed_at = NULL, updated_at = $1::timestamptz WHERE id = $2`,
    [ts, id]
  );
  const tankRes = await pool.query(`SELECT ${TANK_SELECT_COLUMNS} FROM tanks WHERE id = $1`, [id]);
  res.json({ ok: true, tank: mapTankRowForApi(tankRes.rows[0]) });
});

app.patch('/api/tanks/:id/trash', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ ok: false, error: 'invalid_id' });
  try {
    await assertTankTrashSchemaReady();
  } catch (err) {
    console.error('[tank trash] schema:', err);
    return res.status(503).json({
      ok: false,
      error: 'schema_not_ready',
      message: 'Trash is not available because the database schema is not fully migrated. Restart the server to run migrations.',
    });
  }
  const rowRes = await pool.query(`SELECT * FROM tanks WHERE id = $1`, [id]);
  if (!rowRes.rows.length) return res.status(404).json({ ok: false, error: 'not_found' });
  const tank = rowRes.rows[0];
  if (isTankDeleted(tank)) {
    return res.status(409).json({ ok: false, error: 'already_in_trash', message: 'Tank is already in Trash.' });
  }
  const blockers = await getTankTrashBlockers(id);
  if (blockers.blocked) {
    return res.status(409).json({
      ok: false,
      error: 'tank_active_production',
      message: `Tank ${tank.tank_number} currently has active production activity.\n\nStop or resolve all active sessions before deleting this tank.`,
      reasons: blockers.reasons,
    });
  }
  const performedBy = managerAuditName(req);
  const reason = req.body && req.body.reason != null ? String(req.body.reason).trim().slice(0, 500) : null;
  const previousStatus = normalizeTankStatus(tank.status);
  const hasHistory = await tankHasProductionHistory(id);
  const ts = nowIso();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE tanks SET
         deleted_at = $1::timestamptz,
         deleted_by = $2,
         deleted_reason = $3,
         previous_status = $4,
         restored_at = NULL,
         restored_by = NULL,
         paused_reason = NULL,
         wip_team_id = NULL,
         wip_phase_code = NULL,
         wip_phase_name = NULL,
         wip_machine_id = NULL,
         updated_at = $1::timestamptz
       WHERE id = $5`,
      [ts, performedBy, reason, previousStatus, id]
    );
    await client.query(
      `UPDATE machines SET active_tank_id = NULL, updated_at = NOW() WHERE active_tank_id = $1`,
      [id]
    );
    await writeTankAdminAudit(client, {
      action: 'move_to_trash',
      tankId: id,
      tankNumber: tank.tank_number,
      performedBy,
      reason,
      previousStatus,
      details: { tank_id: id, tank_number: tank.tank_number },
    });
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[tank trash]', err);
    return res.status(500).json({ ok: false, error: 'server', message: formatTankTrashServerError(err) });
  } finally {
    client.release();
  }
  const tankRes = await pool.query(`SELECT ${TANK_SELECT_COLUMNS} FROM tanks WHERE id = $1`, [id]);
  return res.json({
    ok: true,
    tank: mapTankRowForApi(tankRes.rows[0]),
    has_production_history: hasHistory,
  });
});

app.patch('/api/tanks/:id/trash-restore', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ ok: false, error: 'invalid_id' });
  const rowRes = await pool.query(`SELECT * FROM tanks WHERE id = $1`, [id]);
  if (!rowRes.rows.length) return res.status(404).json({ ok: false, error: 'not_found' });
  const tank = rowRes.rows[0];
  if (!isTankDeleted(tank)) {
    return res.status(409).json({ ok: false, error: 'not_in_trash', message: 'Tank is not in Trash.' });
  }
  const performedBy = managerAuditName(req);
  const restoreStatus = normalizeTankStatus(tank.previous_status || 'waiting');
  const ts = nowIso();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE tanks SET
         status = $1,
         deleted_at = NULL,
         deleted_by = NULL,
         deleted_reason = NULL,
         previous_status = NULL,
         restored_at = $2::timestamptz,
         restored_by = $3,
         updated_at = $2::timestamptz
       WHERE id = $4`,
      [restoreStatus, ts, performedBy, id]
    );
    await writeTankAdminAudit(client, {
      action: 'restore_from_trash',
      tankId: id,
      tankNumber: tank.tank_number,
      performedBy,
      reason: null,
      previousStatus: restoreStatus,
      details: { tank_id: id, tank_number: tank.tank_number, restored_status: restoreStatus },
    });
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[tank trash-restore]', err);
    return res.status(500).json({ ok: false, error: 'server', message: 'Could not restore tank from Trash.' });
  } finally {
    client.release();
  }
  const tankRes = await pool.query(`SELECT ${TANK_SELECT_COLUMNS} FROM tanks WHERE id = $1`, [id]);
  return res.json({ ok: true, tank: mapTankRowForApi(tankRes.rows[0]) });
});

app.delete('/api/tanks/:id/permanent', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ ok: false, error: 'invalid_id' });
  const rowRes = await pool.query(`SELECT id, tank_number, deleted_at FROM tanks WHERE id = $1`, [id]);
  if (!rowRes.rows.length) return res.status(404).json({ ok: false, error: 'not_found' });
  const tank = rowRes.rows[0];
  const confirmNumber = normalizeTankNumber(req.body && req.body.confirm_tank_number);
  if (!confirmNumber || confirmNumber !== normalizeTankNumber(tank.tank_number)) {
    return res.status(400).json({
      ok: false,
      error: 'confirmation_required',
      message: `Type "${tank.tank_number}" to confirm permanent deletion.`,
    });
  }
  const performedBy = managerAuditName(req);
  const reason = req.body && req.body.reason != null ? String(req.body.reason).trim().slice(0, 500) : null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await permanentlyDeleteTank(client, id, { performedBy, reason });
    if (!result.ok) {
      await client.query('ROLLBACK');
      return res.status(result.error === 'not_in_trash' ? 409 : 404).json({
        ok: false,
        error: result.error,
        message: result.message || 'Permanent delete failed.',
      });
    }
    await client.query('COMMIT');
    return res.json({ ok: true, tank_number: result.tank_number, permanently_deleted: true });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[tank permanent delete]', {
      tank_id: id,
      tank_number: tank && tank.tank_number,
      code: err && err.code,
      constraint: err && err.constraint,
      table: err && err.table,
      detail: err && err.detail,
      message: err && err.message,
    });
    return res.status(500).json({ ok: false, error: 'server', message: 'Permanent delete failed and was rolled back.' });
  } finally {
    client.release();
  }
});

/**
 * Tank-focused daily production summary (not payroll).
 * One row per tank worked on the local calendar date.
 */
async function buildTankDailySummary(date) {
  const day = startEndOfLocalDay(date);
  if (!day) return null;
  const { rows } = await pool.query(
    `SELECT tk.id AS tank_id, tk.tank_number, tk.status, tk.first_scanned_at, tk.completed_at,
            tk.piece_count, tk.current_piece_number, tk.customer, tk.model, tk.paused_reason,
            open_ms.id AS open_session_id,
            open_ms.status AS open_session_status,
            open_ms.stop_reason AS open_stop_reason,
            open_ms.started_at AS open_started_at,
            open_ms.stopped_at AS open_stopped_at,
            open_ms.activity_name AS open_phase_name,
            open_ms.activity_code AS open_phase_code,
            open_ms.piece_number AS open_piece_number,
            open_ms.team_name AS open_team_name,
            open_ms.machine_name AS open_machine_name,
            last_ms.activity_name AS last_phase_name,
            last_ms.team_name AS last_team_name,
            last_ms.machine_name AS last_machine_name,
            last_ms.last_at AS last_activity_at,
            (SELECT COUNT(*)::int FROM tank_pieces tp WHERE tp.tank_id = tk.id AND tp.status = 'completed') AS completed_pieces,
            (SELECT COUNT(*)::int FROM tank_pieces tp WHERE tp.tank_id = tk.id) AS total_pieces
     FROM tanks tk
     LEFT JOIN LATERAL (
       SELECT ms.id, ms.status, ms.stop_reason, ms.started_at, ms.stopped_at,
              ms.activity_name, ms.activity_code, ms.piece_number,
              t.name AS team_name, m.name AS machine_name
       FROM machine_sessions ms
       JOIN teams t ON t.id = ms.team_id
       JOIN machines m ON m.id = ms.machine_id
       WHERE ms.tank_id = tk.id AND ms.status IN ('running', 'stopped')
       ORDER BY ms.started_at DESC, ms.id DESC
       LIMIT 1
     ) open_ms ON TRUE
     LEFT JOIN LATERAL (
       SELECT ms.activity_name, t.name AS team_name, m.name AS machine_name,
              COALESCE(ms.finished_at, ms.stopped_at, ms.updated_at, ms.started_at) AS last_at
       FROM machine_sessions ms
       JOIN teams t ON t.id = ms.team_id
       JOIN machines m ON m.id = ms.machine_id
       WHERE ms.tank_id = tk.id
       ORDER BY COALESCE(ms.finished_at, ms.stopped_at, ms.updated_at, ms.started_at) DESC NULLS LAST, ms.id DESC
       LIMIT 1
     ) last_ms ON TRUE
     WHERE tk.deleted_at IS NULL
       AND (
       EXISTS (
       SELECT 1 FROM machine_sessions ms
       WHERE ms.tank_id = tk.id
         AND ms.started_at >= $1::timestamptz AND ms.started_at <= $2::timestamptz
     )
     OR (tk.completed_at IS NOT NULL AND tk.completed_at >= $1::timestamptz AND tk.completed_at <= $2::timestamptz)
     )
     ORDER BY tk.tank_number ASC`,
    [day.startIso, day.endIso]
  );

  const openSessionIds = rows.map((r) => Number(r.open_session_id)).filter((n) => Number.isInteger(n) && n > 0);
  const openPausesMap = openSessionIds.length
    ? await canonFabLabor.loadSessionPausesMap(pool, openSessionIds)
    : new Map();

  const tanks = [];
  for (const r of rows) {
    const tankId = Number(r.tank_id);
    const pieceCount = Math.min(8, Math.max(1, Number(r.piece_count) || Number(r.total_pieces) || 1));
    const completedPieces = Number(r.completed_pieces) || 0;
    const currentPiece =
      r.open_piece_number != null
        ? Number(r.open_piece_number)
        : Math.min(pieceCount, Math.max(1, Number(r.current_piece_number) || 1));
    const tankStatus = normalizeTankStatus(r.status);

    let production_status = 'Waiting';
    if (tankStatus === 'archived') {
      production_status = 'Completed';
    } else if (completedPieces >= pieceCount && pieceCount > 0) {
      // (Legacy dome_installed no longer gets its own label: Dome Install is part of FAB.)
      production_status = 'Ready to Complete';
    } else if (r.open_session_id) {
      const openSt = String(r.open_session_status || '').toLowerCase();
      if (openSt === 'running') production_status = 'Running';
      else {
        const reason = String(r.open_stop_reason || '')
          .trim()
          .toLowerCase()
          .replace(/-/g, '_');
        if (reason === 'break') production_status = 'Break';
        else if (reason === 'lunch') production_status = 'Lunch';
        else if (reason === 'downtime') production_status = 'Downtime';
        else if (reason === 'end_shift') production_status = 'End Shift';
        else if (reason === 'qa_qc') production_status = 'QA/QC';
        else production_status = 'Paused';
      }
    } else if (tankStatus === 'paused') {
      const pr = String(r.paused_reason || '')
        .trim()
        .toLowerCase()
        .replace(/-/g, '_');
      production_status = pr === 'end_shift' ? 'End Shift' : 'Paused';
    } else if (tankStatus === 'waiting') {
      production_status = 'Waiting';
    } else {
      production_status = 'Active';
    }

    const duration_ms = computeTankDurationMs({
      status: tankStatus,
      first_scanned_at: r.first_scanned_at,
      completed_at: r.completed_at,
    });

    let current_phase_time_ms = 0;
    if (r.open_session_id) {
      current_phase_time_ms = phase1.sessionElapsedMs({
        id: Number(r.open_session_id),
        status: r.open_session_status,
        started_at: r.open_started_at,
        stopped_at: r.open_stopped_at,
        finished_at: null,
        _pauses: openPausesMap.get(Number(r.open_session_id)) || [],
      });
    }

    let tank_total_running_time_ms = 0;
    let tank_total_running_time_display = '—';
    try {
      const phaseSummary = await phase1.fetchTankPhaseTimeSummary(tankId);
      tank_total_running_time_ms = phaseSummary.reduce((sum, row) => {
        if (row.counts_toward_tank_total === false) return sum;
        return sum + (Number(row.total_duration_ms) || 0);
      }, 0);
      tank_total_running_time_display =
        tank_total_running_time_ms > 0
          ? formatTankDurationDisplay(tank_total_running_time_ms)
          : '—';
    } catch (_err) {
      /* ignore */
    }

    let downtime_ms = 0;
    try {
      const { rows: dtRows } = await pool.query(
        `SELECT started_at, ended_at, duration_ms
         FROM downtime_intervals
         WHERE tank_id = $1
           AND started_at >= $2::timestamptz
           AND started_at <= $3::timestamptz`,
        [tankId, day.startIso, day.endIso]
      );
      for (const d of dtRows) {
        if (d.duration_ms != null) {
          downtime_ms += Number(d.duration_ms) || 0;
        } else {
          const startMs = new Date(d.started_at).getTime();
          const endMs = d.ended_at ? new Date(d.ended_at).getTime() : Date.now();
          if (!Number.isNaN(startMs) && !Number.isNaN(endMs)) downtime_ms += Math.max(0, endMs - startMs);
        }
      }
    } catch (_err) {
      /* table may not exist yet */
    }

    const current_phase = r.open_phase_name || r.last_phase_name || '—';
    const team_name = r.open_team_name || r.last_team_name || '—';
    const machine_name = r.open_machine_name || r.last_machine_name || '—';

    tanks.push({
      tank_id: tankId,
      tank_number: r.tank_number,
      piece: currentPiece,
      piece_label: `Piece ${currentPiece}`,
      piece_count: pieceCount,
      current_piece_number: currentPiece,
      team_name,
      machine_name,
      current_phase,
      production_status,
      status: tankStatus,
      started_at: tankTimestampToIso(r.first_scanned_at),
      current_phase_time_ms,
      current_phase_time_display: phase1.formatElapsedDisplay(current_phase_time_ms),
      duration_ms,
      duration_display: formatTankDurationDisplay(duration_ms),
      tank_total_running_time_ms,
      tank_total_running_time_display,
      downtime_ms,
      downtime_display: phase1.formatElapsedDisplay(downtime_ms),
      percent_complete: Math.round((completedPieces / pieceCount) * 100),
      completed_pieces: completedPieces,
      remaining_pieces: Math.max(0, pieceCount - completedPieces),
      completed: tankStatus === 'archived',
      last_activity_at: tankTimestampToIso(r.last_activity_at),
      customer: r.customer || '',
      model: r.model || '',
    });
  }

  return { date, tanks };
}

app.get('/api/manager/daily-summary', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  try {
    const date = req.query.date ? String(req.query.date) : localDateString();
    const summary = await buildTankDailySummary(date);
    if (!summary) return res.status(400).json({ ok: false, error: 'validation', message: 'Invalid date.' });
    return res.json({ ok: true, ...summary });
  } catch (err) {
    console.error('[daily-summary]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load daily summary.' });
  }
});

/** CSV export of tank daily summary (production, not payroll). */
app.get('/api/summary/tanks.csv', async (req, res) => {
  try {
    const date = req.query.date ? String(req.query.date) : localDateString();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !parseLocalDate(date)) {
      return res.status(400).json({ ok: false, error: 'invalid_date', message: 'date must be YYYY-MM-DD' });
    }
    const summary = await buildTankDailySummary(date);
    if (!summary) return res.status(400).json({ ok: false, error: 'invalid_date' });
    const header = [
      'Tank #',
      'Team',
      'Machine',
      'Current Phase',
      'Status',
      'Current Phase Time',
      'Total Running Time',
      'Progress %',
      'Last Activity',
    ];
    const lines = [header.join(',')];
    for (const r of summary.tanks) {
      const cells = [
        r.tank_number,
        r.team_name,
        r.machine_name,
        r.current_phase,
        r.production_status,
        r.current_phase_time_display || '',
        r.tank_total_running_time_display || '',
        r.percent_complete,
        r.last_activity_at || '',
      ].map((v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`);
      lines.push(cells.join(','));
    }
    const body = `${lines.join('\r\n')}\r\n`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="tank-daily-summary-${date}.csv"`);
    return res.send(body);
  } catch (err) {
    console.error('[summary tanks csv]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not export daily summary.' });
  }
});

/** Dedicated PDF layout for tank daily summary (not HTML print). */
app.get('/api/summary/tanks.pdf', async (req, res) => {
  try {
    const date = req.query.date ? String(req.query.date) : localDateString();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !parseLocalDate(date)) {
      return res.status(400).json({ ok: false, error: 'invalid_date', message: 'date must be YYYY-MM-DD' });
    }
    const summary = await buildTankDailySummary(date);
    if (!summary) return res.status(400).json({ ok: false, error: 'invalid_date' });
    const buffer = await buildTankDailySummaryPdfBuffer(summary);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="tank-daily-summary-${date}.pdf"`);
    return res.send(buffer);
  } catch (err) {
    console.error('[summary tanks pdf]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not export daily summary PDF.' });
  }
});

/**
 * Tank labor / running-time report for a local date range (inclusive).
 * Manager auth via /api/summary and /api/manager middleware.
 */
app.get('/api/manager/tank-labor-report', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  try {
    const start = req.query.start ? String(req.query.start) : localDateString();
    const end = req.query.end ? String(req.query.end) : start;
    const result = await tankLaborRange.buildTankLaborRangeReport({ startDate: start, endDate: end });
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('[tank-labor-report]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load tank labor report.' });
  }
});

app.get('/api/summary/tank-labor-report', async (req, res) => {
  try {
    const start = req.query.start ? String(req.query.start) : localDateString();
    const end = req.query.end ? String(req.query.end) : start;
    const result = await tankLaborRange.buildTankLaborRangeReport({ startDate: start, endDate: end });
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('[summary tank-labor-report]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load tank labor report.' });
  }
});

app.get('/api/summary/tank-labor.csv', async (req, res) => {
  try {
    const start = req.query.start ? String(req.query.start) : localDateString();
    const end = req.query.end ? String(req.query.end) : start;
    const result = await tankLaborRange.buildTankLaborRangeReport({ startDate: start, endDate: end });
    if (!result.ok) return res.status(result.status).json(result.body);
    const body = tankLaborRange.buildTankLaborRangeCsv(result.body);
    const name =
      start === end ? `tank-labor-${start}.csv` : `tank-labor-${start}_to_${end}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    return res.send(body);
  } catch (err) {
    console.error('[summary tank-labor csv]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not export tank labor CSV.' });
  }
});

app.get('/api/summary/tank-labor.pdf', async (req, res) => {
  try {
    const start = req.query.start ? String(req.query.start) : localDateString();
    const end = req.query.end ? String(req.query.end) : start;
    const result = await tankLaborRange.buildTankLaborRangeReport({ startDate: start, endDate: end });
    if (!result.ok) return res.status(result.status).json(result.body);
    const buffer = await buildTankLaborRangePdfBuffer(result.body);
    const name =
      start === end ? `tank-labor-${start}.pdf` : `tank-labor-${start}_to_${end}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    return res.send(buffer);
  } catch (err) {
    console.error('[summary tank-labor pdf]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not export tank labor PDF.' });
  }
});

/**
 * Dedicated Production Planning export payload (JSON) for manager-only review.
 * Separate contract from existing Daily Summary / Tank Labor / Tank Report exports.
 */
app.get('/api/manager/production-planning-export', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  try {
    const start = req.query.start ? String(req.query.start) : localDateString();
    const end = req.query.end ? String(req.query.end) : start;
    const scope = req.query.scope ? String(req.query.scope) : 'date_range';
    const result = await planningExport.buildReport({ startDate: start, endDate: end, scope });
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('[production-planning-export]', err);
    return res.status(500).json({
      ok: false,
      error: 'server_error',
      message: 'Could not build Production Planning export.',
    });
  }
});

app.get('/api/manager/production-planning-export.csv', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  try {
    const start = req.query.start ? String(req.query.start) : localDateString();
    const end = req.query.end ? String(req.query.end) : start;
    const scope = req.query.scope ? String(req.query.scope) : 'date_range';
    const result = await planningExport.buildReport({ startDate: start, endDate: end, scope });
    if (!result.ok) return res.status(result.status).json(result.body);
    const body = planningExport.buildCsv(result.body);
    const stamp = end || start || localDateString();
    const name = `production-planning-${stamp}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    return res.send(body);
  } catch (err) {
    console.error('[production-planning-export csv]', err);
    return res.status(500).json({
      ok: false,
      error: 'server_error',
      message: 'Could not export Production Planning CSV.',
    });
  }
});

app.get('/api/manager/production-planning-export/combined.csv', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  try {
    const start = req.query.start ? String(req.query.start) : localDateString();
    const end = req.query.end ? String(req.query.end) : start;
    const scope = req.query.scope ? String(req.query.scope) : 'date_range';
    const result = await planningCombinedExport.buildReport({ startDate: start, endDate: end, scope });
    if (!result.ok) return res.status(result.status).json(result.body);
    const body = planningCombinedExport.buildCsv(result.body);
    const stamp = end || start || localDateString();
    const name = `production-planning-combined-${stamp}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    return res.send(body);
  } catch (err) {
    console.error('[production-planning-export combined csv]', err);
    return res.status(500).json({
      ok: false,
      error: 'server_error',
      message: 'Could not export Combined Production Planning CSV.',
    });
  }
});

app.get('/api/manager/production-planning-piece-export', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  try {
    const start = req.query.start ? String(req.query.start) : localDateString();
    const end = req.query.end ? String(req.query.end) : start;
    const scope = req.query.scope ? String(req.query.scope) : 'date_range';
    const result = await planningPieceExport.buildReport({ startDate: start, endDate: end, scope });
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('[production-planning-piece-export]', err);
    return res.status(500).json({
      ok: false,
      error: 'server_error',
      message: 'Could not build FAB piece-level Production Planning export.',
    });
  }
});

app.get('/api/manager/production-planning-piece-export.csv', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  try {
    const start = req.query.start ? String(req.query.start) : localDateString();
    const end = req.query.end ? String(req.query.end) : start;
    const scope = req.query.scope ? String(req.query.scope) : 'date_range';
    const result = await planningPieceExport.buildReport({ startDate: start, endDate: end, scope });
    if (!result.ok) return res.status(result.status).json(result.body);
    const body = planningPieceExport.buildCsv(result.body);
    const stamp = end || start || localDateString();
    const name = `production-planning-pieces-${stamp}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    return res.send(body);
  } catch (err) {
    console.error('[production-planning-piece-export csv]', err);
    return res.status(500).json({
      ok: false,
      error: 'server_error',
      message: 'Could not export FAB piece-level Production Planning CSV.',
    });
  }
});

app.get('/api/manager/production-planning-pause-export', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  try {
    const start = req.query.start ? String(req.query.start) : localDateString();
    const end = req.query.end ? String(req.query.end) : start;
    const scope = req.query.scope ? String(req.query.scope) : 'date_range';
    const result = await planningPauseExport.buildReport({ startDate: start, endDate: end, scope });
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('[production-planning-pause-export]', err);
    return res.status(500).json({
      ok: false,
      error: 'server_error',
      message: 'Could not build pause details export.',
    });
  }
});

app.get('/api/manager/production-planning-pause-export.csv', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  try {
    const start = req.query.start ? String(req.query.start) : localDateString();
    const end = req.query.end ? String(req.query.end) : start;
    const scope = req.query.scope ? String(req.query.scope) : 'date_range';
    const result = await planningPauseExport.buildReport({ startDate: start, endDate: end, scope });
    if (!result.ok) return res.status(result.status).json(result.body);
    const body = planningPauseExport.buildCsv(result.body);
    const stamp = end || start || localDateString();
    const name = `production-planning-pauses-${stamp}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    return res.send(body);
  } catch (err) {
    console.error('[production-planning-pause-export csv]', err);
    return res.status(500).json({
      ok: false,
      error: 'server_error',
      message: 'Could not export pause details CSV.',
    });
  }
});

app.get('/api/manager/production-planning-rework-export', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  try {
    const start = req.query.start ? String(req.query.start) : localDateString();
    const end = req.query.end ? String(req.query.end) : start;
    const scope = req.query.scope ? String(req.query.scope) : 'date_range';
    const result = await planningReworkExport.buildReport({ startDate: start, endDate: end, scope });
    return res.status(result.status).json(result.body);
  } catch (err) {
    console.error('[production-planning-rework-export]', err);
    return res.status(500).json({
      ok: false,
      error: 'server_error',
      message: 'Could not build worker rework labor export.',
    });
  }
});

app.get('/api/manager/production-planning-rework-export.csv', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  try {
    const start = req.query.start ? String(req.query.start) : localDateString();
    const end = req.query.end ? String(req.query.end) : start;
    const scope = req.query.scope ? String(req.query.scope) : 'date_range';
    const result = await planningReworkExport.buildReport({ startDate: start, endDate: end, scope });
    if (!result.ok) return res.status(result.status).json(result.body);
    const body = planningReworkExport.buildCsv(result.body);
    const stamp = end || start || localDateString();
    const name = `production-planning-rework-${stamp}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    return res.send(body);
  } catch (err) {
    console.error('[production-planning-rework-export csv]', err);
    return res.status(500).json({
      ok: false,
      error: 'server_error',
      message: 'Could not export worker rework labor CSV.',
    });
  }
});

app.get('/api/manager/production-planning-rework-summary.csv', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  try {
    const start = req.query.start ? String(req.query.start) : localDateString();
    const end = req.query.end ? String(req.query.end) : start;
    const scope = req.query.scope ? String(req.query.scope) : 'date_range';
    const result = await planningReworkExport.buildReport({ startDate: start, endDate: end, scope });
    if (!result.ok) return res.status(result.status).json(result.body);
    const body = planningReworkExport.buildSummaryCsv(result.body);
    const stamp = end || start || localDateString();
    const name = `production-planning-rework-summary-${stamp}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    return res.send(body);
  } catch (err) {
    console.error('[production-planning-rework-summary csv]', err);
    return res.status(500).json({
      ok: false,
      error: 'server_error',
      message: 'Could not export unique rework labor summary CSV.',
    });
  }
});

/** Phase 4.3 — Automatic Production Planning Export settings (non-secret; live gates remain deployment-controlled). */
registerProductionPlanningExportSettingsRoutes(app, {
  requireManagerOnlyJson,
});

app.get('/api/manager/production-notes', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    const { rows } = await pool.query(
      `SELECT pn.*, m.name AS machine_name
       FROM production_notes pn
       LEFT JOIN machines m ON m.id = pn.machine_id
       ORDER BY pn.created_at DESC
       LIMIT $1`,
      [limit]
    );
    return res.json({
      ok: true,
      notes: rows.map((r) => ({
        id: Number(r.id),
        note_type: r.note_type,
        body: r.body,
        tank_number: r.tank_number,
        piece_number: r.piece_number,
        machine_name: r.machine_name,
        team_name: r.team_name,
        operator_name: r.operator_name,
        phase_name: r.phase_name,
        created_at: r.created_at,
      })),
    });
  } catch (err) {
    console.error('[production-notes]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load notes.' });
  }
});

app.post('/api/manager/production-notes', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).json({ ok: false, error: 'not_authenticated' });
  const body = req.body || {};
  const noteBody = String(body.body || '').trim().slice(0, 2000);
  if (!noteBody) return res.status(400).json({ ok: false, error: 'validation', message: 'Note body is required.' });
  const noteType = ['general', 'problem', 'maintenance', 'quality', 'safety', 'correction'].includes(
    String(body.note_type || '').toLowerCase()
  )
    ? String(body.note_type).toLowerCase()
    : 'general';
  try {
    const { rows } = await pool.query(
      `INSERT INTO production_notes (note_type, body, tank_number, piece_number, operator_name, created_at)
       VALUES ($1,$2,$3,$4,$5,NOW()) RETURNING id, created_at`,
      [noteType, noteBody, body.tank_number || null, body.piece_number || null, auth.username || null]
    );
    return res.status(201).json({ ok: true, note: rows[0] });
  } catch (err) {
    console.error('[production-notes create]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not save note.' });
  }
});

app.post('/api/kiosk/winding/notes', async (req, res) => {
  try {
    const machine = await windingMachineFromRequest(req);
    if (!machine) return res.status(401).json({ ok: false, error: 'not_authenticated' });
    if (rejectWrongKioskWorkflow(res, machine, 'winding')) return;
    const body = req.body || {};
    const noteBody = String(body.body || '').trim().slice(0, 2000);
    if (!noteBody) return res.status(400).json({ ok: false, error: 'validation', message: 'Note is required.' });
    const noteType = ['general', 'problem', 'maintenance', 'quality', 'safety', 'correction'].includes(
      String(body.note_type || '').toLowerCase()
    )
      ? String(body.note_type).toLowerCase()
      : 'general';
    const session = await phase1.getOpenSession(machine.id);
    const { rows } = await pool.query(
      `INSERT INTO production_notes
         (note_type, body, tank_id, tank_number, piece_number, machine_id, team_id, team_name, session_id, phase_code, phase_name, operator_name, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW()) RETURNING id`,
      [
        noteType,
        noteBody,
        session ? session.tank_id : null,
        session ? session.tank_number : body.tank_number || null,
        session ? session.piece_number || 1 : body.piece_number || null,
        machine.id,
        session ? session.team_id : null,
        session ? session.team_name : null,
        session ? session.id : null,
        session ? session.activity_code : null,
        session ? session.activity_name : null,
        body.operator_name || null,
      ]
    );
    return res.status(201).json({ ok: true, id: Number(rows[0].id) });
  } catch (err) {
    console.error('[kiosk notes]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not save note.' });
  }
});

app.get('/api/manager/tanks/print-selected', async (req, res) => {
  const auth = currentManagerFromSession(req);
  if (!auth) return res.status(401).type('html').send('Login required');
  const ids = String(req.query.ids || '')
    .split(',')
    .map((x) => Number(x.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  const printAll = String(req.query.all || '') === '1';
  try {
    let rows;
    if (printAll) {
      const r = await pool.query(
        `SELECT tank_number FROM tanks WHERE deleted_at IS NULL AND LOWER(TRIM(COALESCE(status,''))) <> 'archived' ORDER BY tank_number ASC LIMIT 200`
      );
      rows = r.rows;
    } else if (ids.length) {
      const r = await pool.query(`SELECT tank_number FROM tanks WHERE id = ANY($1::bigint[]) ORDER BY tank_number ASC`, [
        ids,
      ]);
      rows = r.rows;
    } else {
      return res.status(400).type('html').send('No tanks selected.');
    }
    if (!rows.length) return res.status(404).type('html').send('No tanks found.');
    let bcIndex = 0;
    const scripts = [];
    const cards = rows
      .map((t) => {
        const tank = String(t.tank_number).replace(/</g, '&lt;');
        const barcode = `TANK_${t.tank_number}`;
        const esc = barcode.replace(/'/g, "\\'");
        const id = `bc${bcIndex++}`;
        scripts.push(`JsBarcode('#${id}','${esc}',{format:'CODE128',displayValue:false,height:90,margin:6,width:2});`);
        return `<div class="card"><p class="title">Tank ${tank}</p><svg id="${id}"></svg><p class="value">${barcode.replace(/</g, '&lt;')}</p></div>`;
      })
      .join('');
    res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"/><title>Tank Barcodes</title>
<style>body{font-family:Arial,sans-serif;margin:16px}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}.card{border:1.5px solid #cbd5e1;border-radius:10px;padding:12px;text-align:center;break-inside:avoid}.title{font-size:18px;font-weight:800;margin:0 0 8px}.value{font-family:monospace;font-size:12px;margin-top:6px}@media print{body{margin:8px}}</style>
<script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js"></script></head><body>
<h1>Selected Tank Barcodes</h1><div class="grid">${cards}</div>
<script>${scripts.join('')}setTimeout(()=>window.print(),400);</script></body></html>`);
  } catch (err) {
    console.error('[print-selected]', err);
    res.status(500).type('html').send('Could not print barcodes.');
  }
});

function formatTankOverviewDuration(ms) {
  return phase2 && typeof phase2.formatDurationXhYm === 'function'
    ? phase2.formatDurationXhYm(ms)
    : (() => {
        const totalMin = Math.floor(Math.max(0, Number(ms) || 0) / 60000);
        if (totalMin < 1) return '0h 0m';
        const h = Math.floor(totalMin / 60);
        const m = totalMin % 60;
        return `${h}h ${m}m`;
      })();
}

async function getTankReportPayload(id) {
  if (!Number.isInteger(id) || id <= 0) return { ok: false, status: 400, error: 'invalid_id' };
  const tankRes = await pool.query(`SELECT ${TANK_SELECT_COLUMNS} FROM tanks WHERE id = $1`, [id]);
  if (!tankRes.rows.length) return { ok: false, status: 404, error: 'not_found', message: 'Tank not found.' };
  const tank = mapTankRowForApi(tankRes.rows[0]);
  try {
    const deptInfo = (await tankDepartments.tankDepartmentSummaries([id])).get(id);
    if (deptInfo) {
      tank.departments = deptInfo.departments;
      if (deptInfo.display_status) tank.display_status = deptInfo.display_status;
      tank.can_complete = Boolean(deptInfo.can_complete);
    }
  } catch (err) {
    console.warn('[tank report] department summary (noncritical):', err.message);
  }
  const logsAsc = await fetchTankLaborLogs(tank.tank_number);
  const emRes = await pool.query(`SELECT id, code, name, hourly_rate FROM employees`);
  const employeesByCode = new Map();
  for (const e of emRes.rows) employeesByCode.set(normalizeCode(e.code), e);
  const report = computeTankLaborReport(tank.tank_number, logsAsc, employeesByCode, Date.now());
  const finishedJobs = await fetchFinishJobEvents({ tankNumber: tank.tank_number, limit: 50 });
  let teamCompletion = phase1.emptyTankTeamCompletion();
  let teamProduction = null;
  try {
    teamCompletion = await phase1.fetchTankTeamCompletion(id);
  } catch (err) {
    console.error('[tank report] team_completion:', err);
    teamCompletion = phase1.emptyTankTeamCompletion();
  }
  try {
    teamProduction = await phase1.fetchTankProductionLabor(id);
  } catch (err) {
    console.error('[tank report] team_production:', err);
    teamProduction = null;
  }
  let phaseTimeSummary = [];
  try {
    phaseTimeSummary = await phase1.fetchTankPhaseTimeSummary(id);
  } catch (err) {
    console.error('[tank report] phase_time_summary:', err);
  }
  if (teamProduction && (!teamProduction.phase_time_summary || !teamProduction.phase_time_summary.length)) {
    teamProduction.phase_time_summary = phaseTimeSummary;
  }
  let pieces = [];
  let correctionNotes = [];
  let downtimeIntervals = [];
  let downtimeTotalMs = 0;
  let pieceReports = [];
  let qaQcHistory = [];
  try {
    pieces = await phase1.getTankPieces(id);
  } catch (err) {
    console.error('[tank report] pieces:', err);
  }
  try {
    pieceReports = await phase1.fetchPieceReports(id);
  } catch (err) {
    console.error('[tank report] piece_reports:', err);
  }
  try {
    qaQcHistory = await phase1.fetchTankQaQcHistory(id);
  } catch (err) {
    console.error('[tank report] qa_qc_history:', err);
  }
  try {
    const noteRes = await pool.query(
      `SELECT id, note_type, body, tank_number, piece_number, team_name, operator_name, phase_name, machine_id, created_at
       FROM production_notes
       WHERE tank_id = $1 OR (tank_number IS NOT NULL AND UPPER(TRIM(tank_number)) = UPPER(TRIM($2)))
       ORDER BY created_at DESC LIMIT 200`,
      [id, tank.tank_number]
    );
    correctionNotes = noteRes.rows;
  } catch (err) {
    console.error('[tank report] notes:', err);
  }
  try {
    const activity = await phase1.fetchTankActivity(tank.tank_number);
    downtimeIntervals = activity.downtime_intervals || [];
    downtimeTotalMs = Number(activity.downtime_total_ms) || 0;
  } catch (err) {
    console.error('[tank report] downtime:', err);
  }
  const totalLaborHours =
    teamProduction && teamProduction.total_hours != null
      ? teamProduction.total_hours
      : teamCompletion.total_team_hours || 0;
  const totalMachineHours =
    teamProduction && teamProduction.total_machine_hours != null
      ? teamProduction.total_machine_hours
      : totalLaborHours;

  let reportMeta = {
    team_name: teamCompletion.team_name || null,
    machine_name: null,
    current_phase: null,
    production_status: normalizeTankStatus(tank.status) === 'archived' ? 'Completed' : tank.status,
    percent_complete: null,
    piece_label: `Piece ${tank.current_piece_number || 1}`,
    started_at: tank.first_scanned_at || tank.started_at || null,
    downtime_display: phase1.formatElapsedDisplay(downtimeTotalMs),
  };
  try {
    const { rows: openRows } = await pool.query(
      `SELECT ms.status, ms.stop_reason, ms.activity_name, ms.piece_number,
              t.name AS team_name, m.name AS machine_name
       FROM machine_sessions ms
       JOIN teams t ON t.id = ms.team_id
       JOIN machines m ON m.id = ms.machine_id
       WHERE ms.tank_id = $1 AND ms.status IN ('running', 'stopped')
       ORDER BY ms.started_at DESC LIMIT 1`,
      [id]
    );
    if (openRows[0]) {
      const o = openRows[0];
      reportMeta.team_name = o.team_name;
      reportMeta.machine_name = o.machine_name;
      reportMeta.current_phase = o.activity_name;
      reportMeta.piece_label = `Piece ${o.piece_number || tank.current_piece_number || 1}`;
      const st = String(o.status || '').toLowerCase();
      if (st === 'running') reportMeta.production_status = 'Running';
      else {
        const reason = String(o.stop_reason || '').toLowerCase();
        if (reason === 'break') reportMeta.production_status = 'Break';
        else if (reason === 'lunch') reportMeta.production_status = 'Lunch';
        else if (reason === 'downtime') reportMeta.production_status = 'Downtime';
        else if (reason === 'qa_qc') reportMeta.production_status = 'QA/QC';
        else reportMeta.production_status = 'Paused';
      }
    } else if (teamProduction && (teamProduction.phases || []).length) {
      const lastPhase = teamProduction.phases[teamProduction.phases.length - 1];
      reportMeta.current_phase = lastPhase.phase_name || reportMeta.current_phase;
      if ((lastPhase.sessions || []).length) {
        const s0 = lastPhase.sessions[lastPhase.sessions.length - 1];
        reportMeta.team_name = s0.team_name || reportMeta.team_name;
        reportMeta.machine_name = s0.machine_name || reportMeta.machine_name;
      }
    }
    const pieceCount = Math.min(8, Math.max(1, Number(tank.piece_count) || pieces.length || 1));
    const completedPieces = pieces.filter((p) => String(p.status) === 'completed' && Number(p.piece_number) <= pieceCount).length;
    reportMeta.percent_complete = Math.round((completedPieces / pieceCount) * 100);
    reportMeta.piece_count = pieceCount;
    reportMeta.completed_pieces = completedPieces;
    if (normalizeTankStatus(tank.status) !== 'archived' && completedPieces >= pieceCount && pieceCount > 0) {
      // Legacy dome statuses are displayed from the actual FAB/Assembly/Testing/QA records.
      const st = tank.display_status ? String(tank.display_status) : normalizeTankStatus(tank.status);
      const postFab = new Set([
        'ready_for_assembly',
        'assembly_in_progress',
        'ready_for_qa',
        'qa_in_progress',
        'qa_failed',
        'ready_for_testing',
        'testing_in_progress',
        'testing_failed',
        'removed_from_assembly',
        'ready_to_complete',
        'rework_required',
      ]);
      if (!postFab.has(st) && !tank.fab_completed_at) {
        reportMeta.production_status = 'Ready to Complete';
      } else if (postFab.has(st)) {
        const labels = {
          ready_for_assembly: 'FAB Complete / Ready for Assembly',
          assembly_in_progress: 'Assembly Working',
          ready_for_qa: 'Ready for QA',
          qa_in_progress: 'QA In Progress',
          qa_failed: 'QA Failed / Rework',
          ready_for_testing: 'Ready for Testing',
          testing_in_progress: 'Testing',
          removed_from_assembly: 'Removed from Assembly',
          ready_to_complete: 'Ready to Complete',
          rework_required: 'Rework Required',
        };
        reportMeta.production_status = labels[st] || reportMeta.production_status;
      }
    }
  } catch (err) {
    console.error('[tank report] report_meta:', err.message);
  }

  let assembly_testing = null;
  try {
    const stageLabor = await phase2.computeStageLaborForTank(id);
    const testAttempts = await phase2.listTestAttemptsForTank(id);
    const { rows: stageSessions } = await pool.query(
      `SELECT sls.id, sls.stage, sls.status, sls.started_at, sls.ended_at,
              sls.started_by_employee_name, sls.stopped_by_employee_name, sls.notes,
              t.name AS team_name, m.name AS machine_name
       FROM stage_labor_sessions sls
       LEFT JOIN teams t ON t.id = sls.team_id
       LEFT JOIN machines m ON m.id = sls.machine_id
       WHERE sls.tank_id = $1
       ORDER BY sls.started_at ASC, sls.id ASC`,
      [id]
    );
    const sessionsMapped = stageSessions.map((s) => {
      const startMs = s.started_at ? new Date(s.started_at).getTime() : null;
      const endMs = s.ended_at
        ? new Date(s.ended_at).getTime()
        : s.status === 'active'
          ? Date.now()
          : startMs;
      const ms =
        startMs != null && endMs != null && !Number.isNaN(startMs) && !Number.isNaN(endMs)
          ? Math.max(0, endMs - startMs)
          : 0;
      return {
        id: Number(s.id),
        stage: s.stage,
        status: s.status,
        started_at: s.started_at,
        ended_at: s.ended_at,
        team_name: s.team_name || null,
        machine_name: s.machine_name || null,
        started_by: s.started_by_employee_name || null,
        stopped_by: s.stopped_by_employee_name || null,
        notes: s.notes || null,
        duration_ms: ms,
        duration_display: phase2.formatDurationXhYm(ms),
      };
    });
    assembly_testing = {
      fab_completed_at: tank.fab_completed_at || null,
      assembly_started_at: tank.assembly_started_at || null,
      assembly_completed_at: tank.assembly_completed_at || null,
      assembly_removed_at: tank.assembly_removed_at || null,
      assembly_restored_at: tank.assembly_restored_at || null,
      status: tank.status || null,
      assembly_team_id: tank.assembly_team_id != null ? Number(tank.assembly_team_id) : null,
      qa_started_at: tank.qa_started_at || null,
      qa_completed_at: tank.qa_completed_at || null,
      qa_result: tank.qa_result || null,
      qa_failure_note: tank.qa_failure_note || null,
      qa_user_name: tank.qa_user_name || null,
      testing_started_at: tank.testing_started_at || null,
      testing_completed_at: tank.testing_completed_at || null,
      requires_test: parseRequiresTestFlag(tank.requires_test, false),
      assembly_duration_ms: phase2.computeAssemblyDurationMs
        ? phase2.computeAssemblyDurationMs(tank)
        : 0,
      assembly_duration_display: phase2.formatDurationXhYm(
        phase2.computeAssemblyDurationMs ? phase2.computeAssemblyDurationMs(tank) : 0
      ),
      testing_elapsed_ms: (() => {
        const start = tank.testing_started_at ? new Date(tank.testing_started_at).getTime() : null;
        if (start == null || Number.isNaN(start)) return 0;
        const done = tank.testing_completed_at ? new Date(tank.testing_completed_at).getTime() : null;
        if (done != null && !Number.isNaN(done)) return Math.max(0, done - start);
        const st = String(tank.status || '').toLowerCase().replace(/[\s-]+/g, '_');
        if (st === 'testing_in_progress') return Math.max(0, Date.now() - start);
        return 0;
      })(),
      testing_elapsed_display: null,
      stage_labor: stageLabor,
      stage_sessions: sessionsMapped.filter(
        (s) => String(s.stage || '').toUpperCase() !== 'TESTING'
      ),
      test_attempts: testAttempts,
      total_stage_labor_ms: stageLabor.total_ms || 0,
      total_stage_labor_display: stageLabor.total_display || '0h 0m',
      latest_test_result: testAttempts.length
        ? testAttempts[testAttempts.length - 1].result
        : null,
    };
    assembly_testing.testing_elapsed_display = phase2.formatDurationXhYm(
      assembly_testing.testing_elapsed_ms
    );
  } catch (err) {
    console.error('[tank report] assembly_testing:', err.message);
    assembly_testing = null;
  }

  let domeState = null;
  try {
    domeState = await phase3.getTankDomeState(id);
  } catch (err) {
    console.error('[tank report] dome_state:', err.message);
    domeState = null;
  }
  const installedDomes = domeState ? domeState.installs.filter((i) => i.status === 'installed') : [];

  let bulkheadState = null;
  try {
    bulkheadState = await phase3Bulkhead.getTankBulkheadState(id);
  } catch (err) {
    console.error('[tank report] bulkhead_state:', err.message);
    bulkheadState = null;
  }
  const installedBulkheads = bulkheadState ? bulkheadState.installs || [] : [];

  let domeShopDomes = {
    ready: false,
    domes: [],
    production_ms: 0,
    production_display: '0h 0m',
    labor_ms: 0,
    labor_display: '0h 0m',
  };
  let domeShopBulkheads = {
    ready: false,
    bulkheads: [],
    production_ms: 0,
    production_display: '0h 0m',
    labor_ms: 0,
    labor_display: '0h 0m',
  };
  try {
    if (phase3 && typeof phase3.fetchTankDomeShopReport === 'function') {
      domeShopDomes = await phase3.fetchTankDomeShopReport(id);
    }
  } catch (err) {
    console.error('[tank report] dome_shop_domes:', err.message);
  }
  try {
    if (phase3Bulkhead && typeof phase3Bulkhead.fetchTankBulkheadShopReport === 'function') {
      domeShopBulkheads = await phase3Bulkhead.fetchTankBulkheadShopReport(id);
    }
  } catch (err) {
    console.error('[tank report] dome_shop_bulkheads:', err.message);
  }
  const domeProductionMs = Math.max(0, Number(domeShopDomes.production_ms) || 0);
  const domeLaborMs = Math.max(0, Number(domeShopDomes.labor_ms) || 0);
  const bulkheadProductionMs = Math.max(0, Number(domeShopBulkheads.production_ms) || 0);
  const bulkheadLaborMs = Math.max(0, Number(domeShopBulkheads.labor_ms) || 0);
  const domeShopRunningMs = domeProductionMs + bulkheadProductionMs;
  const domeShopLaborMs = domeLaborMs + bulkheadLaborMs;
  const dome_shop = {
    ready: Boolean(domeShopDomes.ready || domeShopBulkheads.ready),
    domes: domeShopDomes.domes || [],
    bulkheads: domeShopBulkheads.bulkheads || [],
    dome_production_ms: domeProductionMs,
    dome_production_display: formatTankOverviewDuration(domeProductionMs),
    dome_labor_ms: domeLaborMs,
    dome_labor_display: formatTankOverviewDuration(domeLaborMs),
    bulkhead_production_ms: bulkheadProductionMs,
    bulkhead_production_display: formatTankOverviewDuration(bulkheadProductionMs),
    bulkhead_labor_ms: bulkheadLaborMs,
    bulkhead_labor_display: formatTankOverviewDuration(bulkheadLaborMs),
    production_ms: domeShopRunningMs,
    production_display: formatTankOverviewDuration(domeShopRunningMs),
    labor_ms: domeShopLaborMs,
    labor_display: formatTankOverviewDuration(domeShopLaborMs),
    // Business default: include historically linked (removed) manufacturing once per unit.
    counts_removed_in_totals: true,
  };

  return {
    ok: true,
    dome_state: domeState,
    bulkhead_state: bulkheadState,
    dome_shop,
    tank: {
      domes_installed_display: installedDomes.length
        ? installedDomes
            .map((i) => `${i.dome_number} (${[i.dome_type, i.diameter_label].filter(Boolean).join(' ')}) · Piece ${i.piece_number}`)
            .join('; ')
        : '',
      bulkheads_installed_display: installedBulkheads.length
        ? installedBulkheads.map((i) => i.bulkhead_number).join(', ')
        : '',
      id: tank.id,
      tank_number: tank.tank_number,
      description: tank.description,
      customer: tank.customer,
      model: tank.model,
      priority: tank.priority,
      due_date: tank.due_date,
      notes: tank.notes,
      piece_count: tank.piece_count,
      current_piece_number: tank.current_piece_number,
      status: tank.status,
      display_status: tank.display_status || null,
      can_complete: Boolean(tank.can_complete),
      departments: tank.departments || [],
      registry_status: tankRes.rows[0].status,
      created_at: tank.created_at,
      first_scanned_at: tank.first_scanned_at,
      started_at: tank.started_at,
      completed_at: tank.completed_at,
      fab_completed_at: tank.fab_completed_at,
      assembly_started_at: tank.assembly_started_at,
      assembly_completed_at: tank.assembly_completed_at,
      testing_started_at: tank.testing_started_at,
      testing_completed_at: tank.testing_completed_at,
      requires_test: parseRequiresTestFlag(tank.requires_test, false),
      duration_ms: tank.duration_ms,
      duration_display: tank.duration_display,
    },
    report_meta: reportMeta,
    summary: report.summary,
    employeeBreakdown: report.employeeBreakdown,
    activityBreakdown: report.activityBreakdown,
    sessions: report.sessions,
    finished_jobs: finishedJobs,
    team_completion: teamCompletion,
    team_production: teamProduction,
    phase_time_summary: phaseTimeSummary,
    pieces,
    piece_reports: pieceReports,
    has_production_activity: await phase1.tankHasProductionActivity(id),
    max_piece_with_activity: await phase1.maxPieceNumberWithActivity(id),
    production_notes: correctionNotes,
    downtime_intervals: downtimeIntervals,
    downtime_total_ms: downtimeTotalMs,
    downtime_total_display: phase1.formatElapsedDisplay(downtimeTotalMs),
    qa_qc_history: qaQcHistory,
    assembly_testing,
    overview_totals: buildTankOverviewProductionTotals(
      teamProduction,
      assembly_testing,
      dome_shop,
      formatTankOverviewDuration
    ),
    labor_hours: {
      total_labor_hours: totalLaborHours,
      total_machine_hours: totalMachineHours,
      hours_per_phase: (teamProduction && teamProduction.hours_per_phase) || [],
      hours_per_team: (teamProduction && teamProduction.hours_per_team) || [],
      hours_per_piece: (teamProduction && teamProduction.hours_per_piece) || [],
      stage_labor_ms: assembly_testing ? assembly_testing.total_stage_labor_ms : 0,
      stage_labor_display: assembly_testing ? assembly_testing.total_stage_labor_display : '0h 0m',
    },
  };
}

app.get('/api/tanks/:id/report', async (req, res) => {
  const id = Number(req.params.id);
  try {
    const payload = await getTankReportPayload(id);
    if (!payload.ok) return res.status(payload.status || 500).json(payload);
    return res.json(payload);
  } catch (err) {
    console.error('[tank report]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load tank report.' });
  }
});

app.get('/api/tanks/:id/report.pdf', async (req, res) => {
  const id = Number(req.params.id);
  try {
    const assembled = await getTankReportPayload(id);
    if (!assembled.ok) return res.status(assembled.status || 500).json(assembled);
    const buffer = await buildTankReportPdfBuffer(assembled);
    const base = tankReportBaseName(assembled, id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.pdf"`);
    return res.send(buffer);
  } catch (err) {
    console.error('[tank report pdf]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not export tank report PDF.' });
  }
});

app.get('/api/tanks/:id/report.csv', async (req, res) => {
  const id = Number(req.params.id);
  try {
    const assembled = await getTankReportPayload(id);
    if (!assembled.ok) return res.status(assembled.status || 500).json(assembled);
    const csv = buildTankReportCsv(assembled);
    const base = tankReportBaseName(assembled, id);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.csv"`);
    return res.send(csv);
  } catch (err) {
    console.error('[tank report csv]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not export tank report CSV.' });
  }
});

app.get('/api/tanks/:id/report.xlsx', async (req, res) => {
  const id = Number(req.params.id);
  try {
    const assembled = await getTankReportPayload(id);
    if (!assembled.ok) return res.status(assembled.status || 500).json(assembled);
    const buffer = await buildTankReportXlsxBuffer(assembled);
    const base = tankReportBaseName(assembled, id);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${base}.xlsx"`);
    return res.send(buffer);
  } catch (err) {
    console.error('[tank report xlsx]', err);
    const msg =
      err && err.code === 'EXCELJS_MISSING'
        ? err.message
        : 'Could not export tank report Excel file.';
    return res.status(500).json({ ok: false, error: 'server_error', message: msg });
  }
});

async function managerCurrentWorkRows() {
  const emRes = await pool.query(`SELECT id, code, name, hourly_rate FROM employees WHERE is_active = 1`);
  const employees = emRes.rows;
  const day = startEndOfLocalDay(localDateString());
  const week = weekBoundsLocal();
  if (!day) return [];
  const dayClose = Math.min(Date.now(), new Date(day.endIso).getTime());
  const weekClose = Math.min(Date.now(), new Date(week.endIso).getTime());
  const dailyMap = await buildWorkedHoursMapForWindow(day, dayClose);
  const weeklyMap = await buildWorkedHoursMapForWindow(week, weekClose);
  const carryMap = await fetchCarryInBeforeDay(day.startIso);
  const logRes = await pool.query(
    `SELECT employee_id, employee_code, status, scanned_at, id, tank_number, note_value, note, area_name, station_name, kiosk_user
     FROM scan_logs
     WHERE scanned_at >= $1::timestamptz AND scanned_at <= $2::timestamptz
     ORDER BY scanned_at ASC, id ASC`,
    [day.startIso, day.endIso]
  );
  const byEmpId = new Map();
  for (const e of employees) byEmpId.set(Number(e.id), []);
  for (const row of logRes.rows) {
    const eid = row.employee_id != null ? Number(row.employee_id) : null;
    if (eid && byEmpId.has(eid)) {
      byEmpId.get(eid).push(row);
    } else {
      const emp = employees.find((x) => normalizeCode(x.code) === normalizeCode(row.employee_code));
      if (emp) {
        const mappedId = Number(emp.id);
        if (byEmpId.has(mappedId)) byEmpId.get(mappedId).push(row);
      }
    }
  }

  const rows = [];
  for (const e of employees) {
    const eid = Number(e.id);
    const list = byEmpId.get(eid) || [];
    const paired = pairEmployeeLogsForLocalDay(list, eid, carryMap, day, dayClose);
    const lastRow = list.length ? list[list.length - 1] : null;
    const lastSt = lastRow ? String(lastRow.status || '').toUpperCase() : '';
    if (!paired.currentlyWorking && lastSt !== 'STOP') continue;

    if (lastSt === 'STOP' && lastRow) {
      const stopMs = new Date(lastRow.scanned_at).getTime();
      const inStartMs = activeSessionStartMsBeforeStop(list, lastRow);
      const elapsedMs =
        inStartMs != null && Number.isFinite(stopMs)
          ? Math.max(0, stopMs - inStartMs)
          : 0;
      const dailyHours = dailyMap.get(eid) || 0;
      const weeklyHours = weeklyMap.get(eid) || 0;
      rows.push({
        employee_code: e.code,
        employee_name: e.name,
        status: 'STOP',
        activity: lastRow.note_value || '-',
        tank_number: lastRow.tank_number || '-',
        stop_reason: lastRow.note_value || '-',
        resume_activity: lastRow.note || null,
        area_name: lastRow.area_name || null,
        station_name: lastRow.station_name || null,
        kiosk_user: lastRow.kiosk_user || null,
        started_at: inStartMs != null ? new Date(inStartMs).toISOString() : lastRow.scanned_at,
        elapsed_minutes: Math.round(elapsedMs / 60000),
        elapsed_paused: true,
        last_scan_time: lastRow.scanned_at,
        hourly_rate: Number.isFinite(Number(e.hourly_rate)) ? Number(e.hourly_rate) : 20,
        daily_hours: dailyHours,
        weekly_hours: weeklyHours,
        overtime_warning: false,
        flags: ['stop'],
      });
      continue;
    }

    if (!paired.pendingInSourceRow) continue;
    const inRow = paired.pendingInSourceRow;
    const startMs = new Date(inRow.scanned_at).getTime();
    const effNow = paired.pendingOvertimeSession
      ? Date.now()
      : Math.min(
          Date.now(),
          paired.pendingRegularCapEndMs != null && Number.isFinite(paired.pendingRegularCapEndMs)
            ? paired.pendingRegularCapEndMs
            : startMs + REGULAR_SHIFT_CAP_MS
        );
    const elapsedMs = Number.isFinite(startMs) ? Math.max(0, effNow - startMs) : 0;
    const activity = inRow.note_value || inRow.note || '-';
    const tank_number = inRow.tank_number || '-';
    const dailyHours = dailyMap.get(eid) || 0;
    const weeklyHours = weeklyMap.get(eid) || 0;
    const flags = [];
    if (paired.pendingOvertimeSession) flags.push('overtime_session');
    if (weeklyHours > 40) flags.push('weekly_overtime');
    const overtime_warning = paired.pendingOvertimeSession && (dailyHours > 8 || weeklyHours > 40);
    rows.push({
      employee_code: e.code,
      employee_name: e.name,
      status: 'IN',
      activity,
      tank_number,
      area_name: inRow.area_name || null,
      station_name: inRow.station_name || null,
      kiosk_user: inRow.kiosk_user || null,
      started_at: inRow.scanned_at,
      elapsed_minutes: Math.round(elapsedMs / 60000),
      last_scan_time: (lastRow && lastRow.scanned_at) || inRow.scanned_at,
      hourly_rate: Number.isFinite(Number(e.hourly_rate)) ? Number(e.hourly_rate) : 20,
      daily_hours: dailyHours,
      weekly_hours: weeklyHours,
      overtime_warning,
      flags: flags.length ? flags : ['active_shift'],
    });
  }
  rows.sort((a, b) => a.employee_name.localeCompare(b.employee_name, undefined, { sensitivity: 'base' }));
  return rows;
}

async function managerTankSummaryRows() {
  const day = localDateString();
  const bounds = startEndOfLocalDay(day);
  if (!bounds) return [];
  const logRes = await pool.query(
    `SELECT employee_id, employee_code, employee_name, status, scanned_at, note_value, note, tank_number
     FROM scan_logs
     WHERE scanned_at >= $1::timestamptz AND scanned_at <= $2::timestamptz
     ORDER BY scanned_at ASC, id ASC`,
    [bounds.startIso, bounds.endIso]
  );
  const rows = logRes.rows;
  const closeAt = Math.min(Date.now(), new Date(bounds.endIso).getTime());
  const tankMs = laborMsAttributedByTank(rows, closeAt);
  const byTank = new Map();
  const workerTank = new Map();
  for (const r of rows) {
    const code = r.employee_code;
    const tank = normalizeTankNumber(r.tank_number);
    if (r.status === 'IN') {
      if (tank) workerTank.set(code, tank);
    } else if (r.status === 'OUT' || r.status === 'STOP') {
      workerTank.delete(code);
    }
    if (r.status !== 'IN') continue;
    const resolvedTank = tank || workerTank.get(code);
    if (!resolvedTank) continue;
    if (!byTank.has(resolvedTank)) byTank.set(resolvedTank, { workersNow: new Set(), last_activity: '-' });
    byTank.get(resolvedTank).last_activity = r.note_value || r.note || '-';
  }
  const emRes = await pool.query(`SELECT id, code FROM employees WHERE is_active = 1`);
  const carryMap = await fetchCarryInBeforeDay(bounds.startIso);
  const byEmpId = new Map();
  for (const e of emRes.rows) byEmpId.set(Number(e.id), []);
  for (const row of rows) {
    const eid = row.employee_id != null ? Number(row.employee_id) : null;
    if (eid && byEmpId.has(eid)) {
      byEmpId.get(eid).push(row);
    } else {
      const emp = emRes.rows.find((x) => normalizeCode(x.code) === normalizeCode(row.employee_code));
      if (emp) byEmpId.get(Number(emp.id)).push(row);
    }
  }
  for (const [code, tank] of [...workerTank.entries()]) {
    const emp = emRes.rows.find((x) => normalizeCode(x.code) === normalizeCode(code));
    if (!emp) continue;
    const eid = Number(emp.id);
    const list = byEmpId.get(eid) || [];
    const paired = pairEmployeeLogsForLocalDay(list, eid, carryMap, bounds, closeAt);
    if (!paired.currentlyWorking) workerTank.delete(code);
  }
  for (const [code, tank] of workerTank.entries()) {
    if (!byTank.has(tank)) byTank.set(tank, { workersNow: new Set(), last_activity: '-' });
    byTank.get(tank).workersNow.add(code);
  }
  for (const [tank, ms] of tankMs.entries()) {
    if (!byTank.has(tank)) byTank.set(tank, { workersNow: new Set(), last_activity: '-' });
  }
  const lastFinishByTank = await fetchLastFinishByTankForWindow(bounds.startIso, bounds.endIso);
  const out = [];
  for (const [tank, item] of byTank.entries()) {
    const ms = tankMs.get(tank) || 0;
    const lastFinish = lastFinishByTank.get(tank);
    const lastCompleted = lastFinish
      ? {
          employee_name: String(lastFinish.employee_name || ''),
          activity_name: String(lastFinish.activity_name || ''),
          finished_at: lastFinish.finished_at,
          duration_minutes: Number(lastFinish.duration_minutes) || 0,
          label: `${String(lastFinish.employee_name || '')} - ${String(lastFinish.activity_name || '')} - ${new Date(
            lastFinish.finished_at
          ).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`,
        }
      : null;
    out.push({
      tank_number: tank,
      workers_currently_on_tank: item.workersNow.size,
      total_labor_hours_today: Math.round((ms / 3600000) * 100) / 100,
      last_activity: item.last_activity,
      last_completed: lastCompleted,
      status: item.workersNow.size > 0 ? 'ACTIVE' : 'IDLE',
    });
  }
  out.sort((a, b) => a.tank_number.localeCompare(b.tank_number, undefined, { sensitivity: 'base' }));
  return out;
}

function weekBoundsLocal(now = new Date()) {
  const day = now.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diff, 0, 0, 0, 0);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6, 23, 59, 59, 999);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

async function managerOvertimeWatch() {
  const today = startEndOfLocalDay(localDateString());
  if (!today) return [];
  const week = weekBoundsLocal();
  const dayClose = Math.min(Date.now(), new Date(today.endIso).getTime());
  const weekClose = Math.min(Date.now(), new Date(week.endIso).getTime());
  const dailyMap = await buildWorkedHoursMapForWindow(today, dayClose);
  const weeklyMap = await buildWorkedHoursMapForWindow(week, weekClose);
  const emRes = await pool.query(`SELECT id, code, name, hourly_rate FROM employees WHERE is_active = 1`);
  const employees = emRes.rows;
  const carryMap = await fetchCarryInBeforeDay(today.startIso);
  const tlogRes = await pool.query(
    `SELECT employee_id, employee_code, status, scanned_at, id
     FROM scan_logs
     WHERE scanned_at >= $1::timestamptz AND scanned_at <= $2::timestamptz
     ORDER BY scanned_at ASC, id ASC`,
    [today.startIso, today.endIso]
  );
  /** @type {Map<string, Array<{status:string, scanned_at:string, id:number}>>} */
  const todayLogsByCode = new Map();
  /** @type {Map<number, Array<{status:string, scanned_at:string, id:number, employee_code:string}>>} */
  const todayLogsById = new Map();
  for (const e of employees) todayLogsById.set(Number(e.id), []);
  for (const row of tlogRes.rows) {
    const code = normalizeCode(row.employee_code);
    if (!todayLogsByCode.has(code)) todayLogsByCode.set(code, []);
    todayLogsByCode.get(code).push(row);
    const eid = row.employee_id != null ? Number(row.employee_id) : null;
    if (eid && todayLogsById.has(eid)) todayLogsById.get(eid).push(row);
    else {
      const emp = employees.find((x) => normalizeCode(x.code) === code);
      if (emp) todayLogsById.get(Number(emp.id)).push(row);
    }
  }
  const rows = [];
  for (const e of employees) {
    const eid = Number(e.id);
    const dailyHours = dailyMap.get(eid) || 0;
    const weeklyHours = weeklyMap.get(eid) || 0;
    const dailyOt = Math.max(0, dailyHours - 8);
    const weeklyOt = Math.max(0, weeklyHours - 40);
    const otHours = Math.max(dailyOt, weeklyOt);
    const regularHours = Math.max(0, dailyHours - otHours);
    const rate = Number.isFinite(Number(e.hourly_rate)) ? Number(e.hourly_rate) : 20;
    const estimatedPay = dailyHours * rate;
    const logsToday = todayLogsByCode.get(normalizeCode(e.code)) || [];
    const latest = logsToday.length ? logsToday[logsToday.length - 1] : null;
    const listForPair = todayLogsById.get(eid) || [];
    const paired = pairEmployeeLogsForLocalDay(listForPair, eid, carryMap, today, dayClose);
    let duplicateFastScan = false;
    for (let i = 1; i < logsToday.length; i += 1) {
      const a = logsToday[i - 1];
      const b = logsToday[i];
      if (String(a.status || '').toUpperCase() !== String(b.status || '').toUpperCase()) continue;
      const ta = new Date(a.scanned_at).getTime();
      const tb = new Date(b.scanned_at).getTime();
      if (!Number.isNaN(ta) && !Number.isNaN(tb) && tb - ta >= 0 && tb - ta <= SCAN_DEBOUNCE_MS) {
        duplicateFastScan = true;
        break;
      }
    }
    const flags = [];
    const latestIn = latest && String(latest.status || '').toUpperCase() === 'IN';
    const staleAuto = latestIn && !paired.currentlyWorking && paired.regularAutoEnded && !paired.pendingOvertimeSession;
    if (staleAuto) flags.push('auto_ended_at_8h');
    else if (latestIn && paired.currentlyWorking && !paired.pendingOvertimeSession) flags.push('missing_out');
    if (duplicateFastScan) flags.push('duplicate_scan');
    if (dailyHours > 8) flags.push('daily_overtime');
    if (weeklyHours > 40) flags.push('weekly_overtime');
    rows.push({
      employee_code: e.code,
      employee_name: e.name,
      daily_hours: Math.round(dailyHours * 100) / 100,
      weekly_hours: Math.round(weeklyHours * 100) / 100,
      regular_hours: Math.round(regularHours * 100) / 100,
      overtime_hours: Math.round(otHours * 100) / 100,
      estimated_pay: Math.round(estimatedPay * 100) / 100,
      flag_daily_over_8h: dailyHours > 8,
      flag_daily_close_8h: dailyHours >= 7 && dailyHours <= 8,
      flag_weekly_over_40h: weeklyHours > 40,
      flags,
    });
  }
  return rows;
}

app.get('/api/manager/finished-jobs', async (req, res) => {
  const todayOnly = req.query.today_only !== '0' && req.query.today_only !== 'false';
  const limit = Math.min(Math.max(Number(req.query.limit) || 30, 1), 100);
  const area = req.query.area ? String(req.query.area).trim() : 'ALL';
  try {
    const rows = await fetchManagerFinishedJobs({ area, todayOnly, limit });
    return res.json({
      ok: true,
      rows,
      today_only: todayOnly,
      area: area || 'ALL',
    });
  } catch (err) {
    console.error('[manager finished-jobs]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load finished jobs.' });
  }
});

app.get('/api/manager/current-work', async (_req, res) => {
  const rows = await managerCurrentWorkRows();
  res.json({ ok: true, rows });
});

app.get('/api/manager/tank-summary', async (_req, res) => {
  const rows = await managerTankSummaryRows();
  res.json({ ok: true, rows });
});

app.get('/api/manager/overtime-watch', async (_req, res) => {
  const rows = await managerOvertimeWatch();
  res.json({ ok: true, rows });
});

/**
 * Active winding machines for Manager Kiosk PIN Codes UI.
 * Never returns pin_hash — only whether a PIN is configured.
 */
app.get('/api/manager/kiosk-pins', async (req, res) => {
  const auth = currentAuthFromSession(req);
  if (!auth || auth.role !== ROLE.MANAGER) {
    return authJson(res, 403, 'Forbidden.', 'forbidden');
  }
  try {
    await ensureMachineKioskPins();
    const { rows } = await pool.query(
      `SELECT id, name, code, barcode, kiosk_slug, sort_order, active, pin_hash
       FROM machines
       WHERE active = 1
         AND NOT (
           UPPER(TRIM(COALESCE(code, ''))) LIKE 'WS-%'
           OR name ILIKE 'Winding Station%'
         )
       ORDER BY sort_order ASC, name ASC`
    );
    return res.json({
      ok: true,
      machines: rows.map((row) => ({
        ...mapMachineForClient(row),
        has_pin: machineHasPinConfigured(row),
      })),
    });
  } catch (err) {
    console.error('[kiosk-pins get]', err);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not load machine PINs.' });
  }
});

/**
 * Update kiosk PINs for winding machines (manager only).
 * Body: { pins: [{ machine_id, pin }] } — blank/omitted pin means keep current.
 */
app.patch('/api/manager/kiosk-pins', async (req, res) => {
  const auth = currentAuthFromSession(req);
  if (!auth || auth.role !== ROLE.MANAGER) {
    return authJson(res, 403, 'Forbidden.', 'forbidden');
  }
  const body = req.body || {};
  /** @type {Array<{ machine_id: number, pin: string }>} */
  const updates = [];

  if (Array.isArray(body.pins)) {
    for (const item of body.pins) {
      if (!item) continue;
      const machineId = Number(item.machine_id);
      const digits = String(item.pin != null ? item.pin : '').trim();
      if (!Number.isInteger(machineId) || machineId <= 0) continue;
      if (!digits) continue;
      if (!/^\d{4,6}$/.test(digits)) {
        return res.status(400).json({
          ok: false,
          error: 'validation',
          message: `PIN for machine ${machineId} must be exactly 4–6 digits.`,
        });
      }
      updates.push({ machine_id: machineId, pin: digits });
    }
  }

  // Legacy hard-coded field names (wm_1_pin…) — map onto machines by profile area name.
  for (const profile of KIOSK_AREA_PROFILES) {
    if (!profile.pinField || !Object.prototype.hasOwnProperty.call(body, profile.pinField)) continue;
    const raw = body[profile.pinField];
    if (raw === undefined || raw === null || String(raw).trim() === '') continue;
    const digits = String(raw).trim();
    if (!/^\d{4,6}$/.test(digits)) {
      return res.status(400).json({
        ok: false,
        error: 'validation',
        message: `${profile.pinField} must be exactly 4–6 digits.`,
      });
    }
    const { rows } = await pool.query(
      `SELECT id FROM machines
       WHERE name = $1
         AND NOT (
           UPPER(TRIM(COALESCE(code, ''))) LIKE 'WS-%'
           OR name ILIKE 'Winding Station%'
         )
       LIMIT 1`,
      [profile.area_name]
    );
    if (rows[0]) updates.push({ machine_id: Number(rows[0].id), pin: digits });
  }

  if (!updates.length) {
    return res.status(400).json({
      ok: false,
      error: 'validation',
      message: 'Enter at least one new PIN to update.',
    });
  }

  const ts = nowIso();
  try {
    await ensureMachineKioskPins();
    let updated = 0;
    for (const item of updates) {
      const { rows } = await pool.query(
        `UPDATE machines
         SET pin_hash = $1, updated_at = $2::timestamptz
         WHERE id = $3
           AND NOT (
             UPPER(TRIM(COALESCE(code, ''))) LIKE 'WS-%'
             OR name ILIKE 'Winding Station%'
           )
         RETURNING id`,
        [hashPassword(item.pin), ts, item.machine_id]
      );
      if (rows.length) updated += 1;
    }
    if (!updated) {
      return res.status(404).json({ ok: false, error: 'not_found', message: 'No matching machines found for PIN update.' });
    }
  } catch (e) {
    console.error('[kiosk-pins]', e);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not update PINs.' });
  }
  return res.json({ ok: true, updated: updates.length });
});

function isOwnerManager(auth) {
  return !!auth && auth.role === ROLE.MANAGER && String(auth.username || '').toLowerCase() === 'owner';
}

app.get('/api/system/server-status', (_req, res) => {
  try {
    return res.json(getServerStatus());
  } catch (e) {
    console.error('[system/server-status]', e);
    return res.json({ ok: false, status: 'offline', message: 'Server status unavailable' });
  }
});

app.get('/api/system/database-status', async (_req, res) => {
  try {
    const db = await checkDatabase(pool);
    return res.json({
      ok: db.status === 'connected',
      status: db.status,
      message: db.message,
      server_time: db.server_time ? toIsoTime(db.server_time) : null,
    });
  } catch (e) {
    console.error('[system/database-status]', e);
    return res.json({ ok: false, status: 'disconnected', message: 'Database check failed' });
  }
});

app.get('/api/system/database-size', async (_req, res) => {
  try {
    const size = await getDatabaseSize(pool);
    return res.json({ ok: true, size: size || 'unknown' });
  } catch (e) {
    console.error('[system/database-size]', e);
    return res.json({ ok: false, size: null, message: 'Could not read database size' });
  }
});

app.get('/api/system/server-time', async (_req, res) => {
  try {
    const db = await checkDatabase(pool);
    if (db.status === 'connected' && db.server_time) {
      return res.json({ ok: true, server_time: toIsoTime(db.server_time) });
    }
    return res.json({
      ok: false,
      server_time: new Date().toISOString(),
      message: 'Database unavailable — using app server time',
    });
  } catch (e) {
    console.error('[system/server-time]', e);
    return res.json({
      ok: false,
      server_time: new Date().toISOString(),
      message: 'Could not read server time from database',
    });
  }
});

app.get('/api/system/pm2-status', async (_req, res) => {
  try {
    const pm2 = await checkPm2Status();
    return res.json({
      ok: pm2.status === 'online',
      status: pm2.status,
      message: pm2.message,
    });
  } catch (e) {
    console.error('[system/pm2-status]', e);
    return res.json({ ok: false, status: 'offline', message: 'PM2 check failed' });
  }
});

app.get('/api/admin/system/info', async (_req, res) => {
  try {
    const health = await getSystemHealthSummary(pool, readAppVersion());
    return res.json(health);
  } catch (e) {
    console.error('[admin/system/info]', e);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not read system information.' });
  }
});

app.get('/api/admin/backup/status', (_req, res) => {
  try {
    const status = getBackupStatus(readAppVersion());
    return res.json({ ok: true, ...status });
  } catch (e) {
    console.error('[admin/backup/status]', e);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not read backup status.' });
  }
});

app.post('/api/admin/backup/create', async (req, res) => {
  try {
    const result = await createPgBackup();
    console.log(`[admin/backup/create] wrote ${result.filename} (${result.size_bytes} bytes)`);
    return res.json({
      ok: true,
      message: `Backup created: ${result.filename}`,
      filename: result.filename,
      created_at: result.created_at,
      size_bytes: result.size_bytes,
    });
  } catch (e) {
    console.error('[admin/backup/create]', e);
    const details = e && e.details ? e.details : null;
    const message =
      e && e.code === 'backup_config'
        ? (details && details.length ? details.join(' ') : e.message)
        : e && e.message
          ? e.message
          : 'Backup failed.';
    return res.status(e && e.code === 'backup_config' ? 400 : 500).json({
      ok: false,
      error: e && e.code === 'backup_config' ? 'backup_config' : 'server_error',
      message,
      details,
    });
  }
});

app.get('/api/admin/backup/latest/download', (req, res) => {
  try {
    const latest = getLatestBackup();
    if (!latest) {
      return res.status(404).json({ ok: false, error: 'not_found', message: 'No PostgreSQL backup file found.' });
    }
    const resolved = resolveBackupDownload(latest.filename);
    if (resolved.error) {
      return res.status(404).json({ ok: false, error: 'not_found', message: resolved.error });
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${resolved.filename}"`);
    return res.sendFile(resolved.path);
  } catch (e) {
    console.error('[admin/backup/latest/download]', e);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not download backup.' });
  }
});

app.post('/api/owner/change-password', async (req, res) => {
  const auth = currentAuthFromSession(req);
  if (!isOwnerManager(auth)) {
    return res.status(403).json({ ok: false, error: 'forbidden', message: 'Owner access required.' });
  }
  const currentPassword = String((req.body && req.body.current_password) || '');
  const newPassword = String((req.body && req.body.new_password) || '');
  if (!currentPassword || !newPassword || newPassword.trim().length < 6) {
    return res
      .status(400)
      .json({ ok: false, error: 'validation', message: 'current_password and new_password (min 6 chars) are required.' });
  }
  try {
    const cur = await pool.query(`SELECT password_hash FROM users WHERE username = 'owner' AND role = 'MANAGER' LIMIT 1`);
    const row = cur.rows[0];
    if (!row) {
      return res.status(404).json({ ok: false, error: 'not_found', message: 'Owner account not found.' });
    }
    if (!verifyPassword(currentPassword, row.password_hash)) {
      return res.status(400).json({ ok: false, error: 'invalid_current_password', message: 'Current password is incorrect.' });
    }
    const ts = nowIso();
    const nextHash = hashPassword(newPassword);
    await pool.query(
      `UPDATE users SET password_hash = $1, updated_at = $2::timestamptz WHERE username = 'owner' AND role = 'MANAGER'`,
      [nextHash, ts]
    );
    return res.json({ ok: true, success: true });
  } catch (e) {
    console.error('[owner/change-password]', e);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not change owner password.' });
  }
});

app.post('/api/owner/reset-manager-password', async (req, res) => {
  const auth = currentAuthFromSession(req);
  if (!isOwnerManager(auth)) {
    return res.status(403).json({ ok: false, error: 'forbidden', message: 'Owner access required.' });
  }
  const newPassword = String((req.body && req.body.new_password) || '');
  if (!newPassword || newPassword.trim().length < 6) {
    return res.status(400).json({ ok: false, error: 'validation', message: 'new_password must be at least 6 characters.' });
  }
  try {
    const ts = nowIso();
    const nextHash = hashPassword(newPassword);
    const upd = await pool.query(
      `UPDATE users SET password_hash = $1, updated_at = $2::timestamptz WHERE username = 'manager' AND role = 'MANAGER'`,
      [nextHash, ts]
    );
    if (!upd.rowCount) {
      return res.status(404).json({ ok: false, error: 'not_found', message: 'Manager account not found.' });
    }
    return res.json({ ok: true, success: true });
  } catch (e) {
    console.error('[owner/reset-manager-password]', e);
    return res.status(500).json({ ok: false, error: 'server_error', message: 'Could not reset manager password.' });
  }
});

/** Kiosk + main HTML — MUST be registered before express.static so /scan never serves index.html. */
function scanKioskCacheHeaders(res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
}

app.get('/scan', (req, res) => {
  const auth = currentKioskFromSession(req) || currentAuthFromSession(req);
  if (auth && auth.role === ROLE.KIOSK && isQaQcKioskArea(auth.area_name)) {
    return res.redirect(302, '/qa-qc');
  }
  scanKioskCacheHeaders(res);
  res.type('html');
  res.sendFile(path.join(PUBLIC_DIR, 'scan.html'));
});

app.get('/scan/', (_req, res) => {
  res.redirect(301, '/scan');
});

app.get('/kiosk', (req, res) => {
  const auth = currentKioskFromSession(req);
  if (auth && isQaQcKioskArea(auth.area_name)) {
    return res.redirect(302, '/qa-qc');
  }
  if (auth && isWindingMachineKioskArea(auth.area_name)) {
    return res.redirect(302, kioskMachinePathForArea(auth.area_name));
  }
  scanKioskCacheHeaders(res);
  res.type('html');
  res.sendFile(path.join(PUBLIC_DIR, 'scan.html'));
});

app.get('/winding-kiosk', (_req, res) => {
  scanKioskCacheHeaders(res);
  res.type('html');
  res.sendFile(path.join(PUBLIC_DIR, 'winding-kiosk-redirect.html'));
});

app.get('/winding-kiosk.js', (_req, res) => {
  scanKioskCacheHeaders(res);
  res.type('application/javascript');
  res.sendFile(path.join(PUBLIC_DIR, 'machine-kiosk.js'));
});

app.get('/assembly-kiosk.html', (_req, res) => {
  scanKioskCacheHeaders(res);
  res.type('html');
  res.sendFile(path.join(PUBLIC_DIR, 'assembly-kiosk.html'));
});

app.get('/assembly-kiosk.js', (_req, res) => {
  scanKioskCacheHeaders(res);
  res.type('application/javascript');
  res.sendFile(path.join(PUBLIC_DIR, 'assembly-kiosk.js'));
});

app.get('/dome-kiosk.html', (_req, res) => {
  scanKioskCacheHeaders(res);
  res.type('html');
  res.sendFile(path.join(PUBLIC_DIR, 'dome-kiosk.html'));
});

app.get('/dome-kiosk.js', (_req, res) => {
  scanKioskCacheHeaders(res);
  res.type('application/javascript');
  res.sendFile(path.join(PUBLIC_DIR, 'dome-kiosk.js'));
});

app.get('/dome-inventory', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'dome-inventory.html'));
});

app.get('/dome-inventory.js', (_req, res) => {
  res.type('application/javascript');
  res.sendFile(path.join(PUBLIC_DIR, 'dome-inventory.js'));
});

app.get('/bulkhead-inventory', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'bulkhead-inventory.html'));
});

app.get('/bulkhead-inventory.js', (_req, res) => {
  res.type('application/javascript');
  res.sendFile(path.join(PUBLIC_DIR, 'bulkhead-inventory.js'));
});

app.get('/phase2-qa-kiosk.html', (req, res) => {
  const auth = qaUserFromSession(req) || currentMachineKioskFromSession(req);
  if (!auth) return res.redirect('/manager-login');
  if (currentMachineKioskFromSession(req)) {
    const mk = currentMachineKioskFromSession(req);
    if (mk.workflow && normalizeMachineWorkflow(mk.workflow) !== 'qa_testing') {
      return res.redirect(kioskUrlForSlug(mk.slug));
    }
  }
  scanKioskCacheHeaders(res);
  res.type('html');
  res.sendFile(path.join(PUBLIC_DIR, 'phase2-qa-kiosk.html'));
});

app.get('/phase2-qa-kiosk.js', (_req, res) => {
  scanKioskCacheHeaders(res);
  res.type('application/javascript');
  res.sendFile(path.join(PUBLIC_DIR, 'phase2-qa-kiosk.js'));
});

app.get('/kiosk/machine/:slug', async (req, res) => {
  try {
    const slug = String(req.params.slug || '')
      .trim()
      .toLowerCase();
    const machine = await phase1.getMachineBySlug(slug);
    if (!machine || !Number(machine.active)) {
      return res.status(404).type('html').send('<p>Machine kiosk not found.</p>');
    }
    const workflow = machineWorkflow(machine);
    req.session.machine_kiosk = {
      machine_id: Number(machine.id),
      slug: String(machine.kiosk_slug || slug).toLowerCase(),
      machine_name: machine.name,
      workflow,
    };
    let htmlFile = 'machine-kiosk.html';
    if (isAssemblyTestingMachine(machine)) htmlFile = 'assembly-kiosk.html';
    else if (isQaTestingMachine(machine)) htmlFile = 'phase2-qa-kiosk.html';
    else if (isDomeMachine(machine)) htmlFile = 'dome-kiosk.html';
    req.session.save((err) => {
      if (err) console.error('[machine kiosk session]', err);
      scanKioskCacheHeaders(res);
      res.type('html');
      res.sendFile(path.join(PUBLIC_DIR, htmlFile));
    });
  } catch (err) {
    console.error('[kiosk/machine]', err);
    res.status(500).type('html').send('<p>Could not open machine kiosk.</p>');
  }
});

app.get('/teams', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'teams.html'));
});

app.get('/teams.js', (_req, res) => {
  res.type('application/javascript');
  res.sendFile(path.join(PUBLIC_DIR, 'teams.js'));
});

app.get('/machine-areas', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'machine-areas.html'));
});

app.get('/machine-areas.js', (_req, res) => {
  res.type('application/javascript');
  res.sendFile(path.join(PUBLIC_DIR, 'machine-areas.js'));
});

app.get('/alert-email-settings', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'alert-email-settings.html'));
});

app.get('/alert-email-settings.js', (_req, res) => {
  res.type('application/javascript');
  res.sendFile(path.join(PUBLIC_DIR, 'alert-email-settings.js'));
});

app.get('/qa-qc', (req, res) => {
  const auth = currentKioskFromSession(req);
  if (!auth) return res.redirect(302, '/kiosk-login');
  if (!isQaQcKioskArea(auth.area_name)) return res.redirect(302, '/kiosk');
  scanKioskCacheHeaders(res);
  res.type('html');
  res.sendFile(path.join(PUBLIC_DIR, 'qa-qc.html'));
});

app.get('/qa-qc.css', (_req, res) => {
  scanKioskCacheHeaders(res);
  res.type('text/css');
  res.sendFile(path.join(PUBLIC_DIR, 'qa-qc.css'));
});

app.get('/qa-qc.js', (_req, res) => {
  scanKioskCacheHeaders(res);
  res.type('application/javascript');
  res.sendFile(path.join(PUBLIC_DIR, 'qa-qc.js'));
});

app.get('/ipad-scan', (_req, res) => {
  res.redirect(302, '/kiosk-login');
});

app.get('/scan.css', (_req, res) => {
  scanKioskCacheHeaders(res);
  res.type('text/css');
  res.sendFile(path.join(PUBLIC_DIR, 'scan.css'));
});

app.get('/scan.js', (_req, res) => {
  scanKioskCacheHeaders(res);
  res.type('application/javascript');
  res.sendFile(path.join(PUBLIC_DIR, 'scan.js'));
});

app.get('/machine-kiosk.js', (_req, res) => {
  scanKioskCacheHeaders(res);
  res.type('application/javascript');
  res.sendFile(path.join(PUBLIC_DIR, 'machine-kiosk.js'));
});

app.get('/scan.html', (_req, res) => {
  res.redirect(301, '/scan');
});

app.get('/login', (_req, res) => {
  res.redirect(302, '/manager-login');
});

app.get('/manager-login', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'manager-login.html'));
});

app.get('/kiosk-login', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'kiosk-login.html'));
});

app.get('/install', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'install.html'));
});

app.get('/manager-dashboard', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'manager.html'));
});

app.get('/manager', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'manager.html'));
});

app.get('/system', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'system.html'));
});

app.get('/dashboard', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.get('/', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

function renderActivitiesByAreaPrintPage() {
  let bcIndex = 0;
  const scripts = [];
  const sections = KIOSK_PRODUCTION_AREAS.map((area) => {
    const items = getKioskActivitiesForArea(area);
    const areaHeader = String(area).replace(/</g, '&lt;').toUpperCase();
    const cards = items
      .map((a) => {
        const label = String(a.label || '').replace(/</g, '&lt;');
        const sub = String(area).replace(/</g, '&lt;');
        const val = String(a.barcode || '').replace(/</g, '&lt;');
        const esc = String(a.barcode || '').replace(/'/g, "\\'");
        const id = `bc${bcIndex++}`;
        scripts.push(
          `JsBarcode('#${id}','${esc}',{format:'CODE128',displayValue:false,height:110,margin:10,width:2.4});`
        );
        return `<div class="card">
  <p class="label">${label}</p>
  <p class="sub">${sub}</p>
  <svg id="${id}"></svg>
  <p class="value">${val}</p>
</div>`;
      })
      .join('');
    return `<section class="area-section">
  <h2 class="area-header">${areaHeader}</h2>
  <hr class="area-rule" />
  <div class="area-grid">${cards}</div>
</section>`;
  }).join('');

  return `<!doctype html>
<html><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Production Activities by Area</title>
<style>
@page { size: letter; margin: 0.55in; }
* { box-sizing: border-box; }
body { font-family: Arial, Helvetica, sans-serif; margin: 0; padding: 20px 24px 28px; color: #0f172a; background: #fff; }
.page-head { margin-bottom: 24px; }
h1 { font-size: 26px; font-weight: 800; margin: 0 0 6px; letter-spacing: 0.02em; }
.instr { font-size: 14px; color: #475569; margin: 0; line-height: 1.45; max-width: 720px; }
.area-section { margin-bottom: 32px; page-break-inside: avoid; }
.area-section + .area-section { page-break-before: auto; }
.area-header { font-size: 20px; font-weight: 800; margin: 0 0 6px; letter-spacing: 0.08em; color: #1a3a5c; }
.area-rule { border: none; border-top: 2px solid #1a3a5c; margin: 0 0 16px; }
.area-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px 22px; }
.card { border: 2px solid #cbd5e1; border-radius: 12px; padding: 16px 14px 14px; text-align: center; break-inside: avoid; background: #fff; }
.label { font-size: 20px; font-weight: 800; margin: 0; line-height: 1.2; color: #0f172a; }
.sub { font-size: 11px; color: #64748b; margin: 6px 0 12px; text-transform: uppercase; letter-spacing: 0.07em; font-weight: 600; }
.card svg { display: block; width: 100%; max-width: 340px; height: 110px; margin: 0 auto; }
.value { font-size: 13px; font-family: Consolas, Monaco, monospace; margin: 10px 0 0; font-weight: 700; color: #1e293b; letter-spacing: 0.04em; word-break: break-all; }
@media print {
  body { padding: 0; }
  .area-section { margin-bottom: 28px; }
  .card { border: 1.5px solid #94a3b8; }
}
@media (max-width: 640px) {
  .area-grid { grid-template-columns: 1fr; }
}
</style>
<script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js"></script>
</head><body>
<div class="page-head">
  <h1>Production Activities by Area</h1>
  <p class="instr">Scan employee badge, tank, then activity. Each section lists activities for one production area. Laminate and keep at the machine kiosk.</p>
</div>
${sections}
<script>${scripts.join('')}window.setTimeout(()=>window.print(),450);</script>
</body></html>`;
}

function renderStopEndShiftPrintPage() {
  let bcIndex = 0;
  const scripts = [];

  function renderCard(title, description, barcode) {
    const safeTitle = String(title || '').replace(/</g, '&lt;');
    const safeDesc = String(description || '').replace(/</g, '&lt;');
    const safeVal = String(barcode || '').replace(/</g, '&lt;');
    const esc = String(barcode || '').replace(/'/g, "\\'");
    const id = `bc${bcIndex++}`;
    scripts.push(
      `JsBarcode('#${id}','${esc}',{format:'CODE128',displayValue:false,height:112,margin:12,width:3});`
    );
    return `<div class="scan-card">
  <p class="card-title">${safeTitle}</p>
  <p class="card-desc">${safeDesc}</p>
  <svg id="${id}"></svg>
  <p class="card-code">${safeVal}</p>
</div>`;
  }

  const jobActions = [
    {
      title: 'Finished Job',
      description: 'Complete current activity and send it to Recent Finished Jobs.',
      barcode: 'FINISHED_JOB',
    },
    {
      title: 'End Shift',
      description: 'Employee clocks OUT for the day.',
      barcode: 'REASON:END_SHIFT',
    },
  ];

  const stopReasons = [
    { title: 'Clean Up', description: 'Pause current job. Activity and tank are preserved.', barcode: 'STOP:CLEAN_UP' },
    { title: 'Lunch', description: 'Pause current job. Activity and tank are preserved.', barcode: 'STOP:LUNCH' },
    { title: 'Break', description: 'Pause current job. Activity and tank are preserved.', barcode: 'STOP:BREAK' },
    { title: 'Material', description: 'Pause current job. Activity and tank are preserved.', barcode: 'STOP:MATERIAL' },
    {
      title: 'Maintenance / Downtime',
      description: 'Pause current job. Activity and tank are preserved.',
      barcode: 'STOP:MAINTENANCE_DOWNTIME',
    },
  ];

  const jobCards = jobActions.map((a) => renderCard(a.title, a.description, a.barcode)).join('');
  const stopCards = stopReasons.map((a) => renderCard(a.title, a.description, a.barcode)).join('');

  return `<!doctype html>
<html><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>STOP / END SHIFT SCAN SHEET</title>
<style>
@page { size: letter; margin: 0.55in; }
* { box-sizing: border-box; }
body { font-family: Arial, Helvetica, sans-serif; margin: 0; padding: 0; color: #0f172a; background: #fff; }
.print-page { padding: 20px 24px 28px; }
.print-page + .print-page { page-break-before: always; padding-top: 24px; }
.page-head { margin-bottom: 22px; }
h1 { font-size: 28px; font-weight: 800; margin: 0 0 8px; letter-spacing: 0.04em; color: #1a3a5c; }
.subtitle { font-size: 15px; color: #475569; margin: 0; line-height: 1.45; max-width: 720px; }
.section { margin-bottom: 8px; }
.section-title { font-size: 16px; font-weight: 800; margin: 0 0 14px; letter-spacing: 0.1em; text-transform: uppercase; color: #1a3a5c; }
.grid { display: grid; gap: 20px 22px; }
.grid--2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.scan-card { border: 2px solid #cbd5e1; border-radius: 14px; padding: 18px 16px 16px; text-align: center; background: #fff; min-height: 180px; display: flex; flex-direction: column; align-items: center; justify-content: flex-start; break-inside: avoid; }
.card-title { font-size: 22px; font-weight: 800; margin: 0; line-height: 1.2; color: #0f172a; }
.card-desc { font-size: 12px; color: #64748b; margin: 8px 0 14px; line-height: 1.4; max-width: 280px; min-height: 34px; }
.scan-card svg { display: block; width: 100%; max-width: 360px; height: 112px; margin: 0 auto; flex-shrink: 0; }
.card-code { font-size: 14px; font-family: Consolas, Monaco, monospace; margin: 12px 0 0; font-weight: 700; color: #1e293b; letter-spacing: 0.05em; word-break: break-all; }
@media print {
  .print-page { padding: 0; }
  .scan-card { border: 1.5px solid #94a3b8; min-height: 180px; }
}
@media (max-width: 640px) {
  .grid--2 { grid-template-columns: 1fr; }
}
</style>
<script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js"></script>
</head><body>
<div class="print-page">
  <div class="page-head">
    <h1>STOP / END SHIFT SCAN SHEET</h1>
    <p class="subtitle">Scan these codes when pausing work, completing work, or clocking out.</p>
  </div>
  <section class="section">
    <h2 class="section-title">Job Status Actions</h2>
    <div class="grid grid--2">${jobCards}</div>
  </section>
</div>
<div class="print-page">
  <section class="section">
    <h2 class="section-title">Stop Reasons</h2>
    <div class="grid grid--2">${stopCards}</div>
  </section>
</div>
<script>${scripts.join('')}window.setTimeout(()=>window.print(),450);</script>
</body></html>`;
}

function renderMultiBarcodePrintPage(pageTitle, instruction, items) {
  const safeTitle = String(pageTitle || 'Barcodes').replace(/</g, '&lt;');
  const safeInstr = String(instruction || '').replace(/</g, '&lt;');
  const scripts = [];
  const cards = items
    .map((item, i) => {
      const label = String(item.title || '').replace(/</g, '&lt;');
      const sub = String(item.sub || '').replace(/</g, '&lt;');
      const val = String(item.barcode || '').replace(/</g, '&lt;');
      const esc = String(item.barcode || '').replace(/'/g, "\\'");
      scripts.push(`JsBarcode('#bc${i}','${esc}',{format:'CODE128',displayValue:false,height:90,margin:6,width:2});`);
      return `<div class="card"><p class="label">${label}</p><p class="sub">${sub}</p><svg id="bc${i}"></svg><p class="value">${val}</p></div>`;
    })
    .join('');
  return `<!doctype html>
<html><head><meta charset="utf-8" />
<title>${safeTitle}</title>
<style>
body{font-family:Arial,sans-serif;margin:20px;color:#0f172a}
h1{font-size:28px;margin:0 0 8px}
.instr{font-size:16px;color:#334155;margin:0 0 20px;font-weight:600}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:16px}
.card{border:2px solid #cbd5e1;border-radius:12px;padding:16px;text-align:center;break-inside:avoid}
.label{font-size:18px;font-weight:800;margin:0}
.sub{font-size:13px;color:#64748b;margin:4px 0 10px}
.value{font-size:14px;font-family:monospace;margin-top:6px}
@media print{body{margin:8px}.card{border:1px solid #94a3b8}}
</style>
<script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js"></script>
</head><body>
<h1>${safeTitle}</h1>
<p class="instr">${safeInstr}</p>
<div class="grid">${cards}</div>
<script>${scripts.join('')}window.setTimeout(()=>window.print(),400);</script>
</body></html>`;
}

function renderCommandBarcodePrintPage(title, barcodeValue, subtitle) {
  const safeTitle = String(title || 'Barcode').replace(/</g, '&lt;');
  const safeSub = String(subtitle || '').replace(/</g, '&lt;');
  const safeVal = String(barcodeValue || '').replace(/'/g, "\\'");
  return `<!doctype html>
<html><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Print ${safeTitle}</title>
<style>
body{font-family:Arial,sans-serif;margin:24px;color:#0f172a}
.card{border:2px solid #cbd5e1;border-radius:14px;padding:24px;max-width:760px;margin:0 auto;text-align:center}
.title{font-size:36px;font-weight:800;margin:0 0 8px}
.sub{font-size:20px;margin:0 0 16px;color:#334155}
svg{max-width:100%;height:120px}
.value{font-size:20px;letter-spacing:0.06em;margin-top:8px;font-family:monospace}
.hint{font-size:14px;color:#64748b;margin-top:12px}
@media print{body{margin:8px}.card{border:1px solid #94a3b8}}
</style>
</head><body>
<div class="card">
  <p class="title">${safeTitle}</p>
  <p class="sub">${safeSub}</p>
  <svg id="barcode"></svg>
  <p class="value">${String(barcodeValue || '').replace(/</g, '&lt;')}</p>
</div>
<script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js"></script>
<script>JsBarcode('#barcode','${safeVal}',{format:'CODE128',displayValue:false,height:110,margin:8,width:2});window.setTimeout(()=>window.print(),300);</script>
</body></html>`;
}

/**
 * Team barcode print page filtered by saved teams.department.
 * Without a department only the picker is rendered — no barcodes, no auto-print.
 */
async function renderTeamBarcodesPrintPage(departmentRaw) {
  const department = normalizeTeamDepartment(departmentRaw) || '';
  const esc = (s) =>
    String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const options = TEAM_DEPARTMENTS.map(
    (d) => `<option value="${esc(d)}"${d === department ? ' selected' : ''}>${esc(d)}</option>`
  ).join('');
  const picker = `<form class="picker no-print" method="get" action="/manager/command-print">
<input type="hidden" name="type" value="teams" />
<label for="department">Select Department:</label>
<select id="department" name="department" required>
<option value=""${department ? '' : ' selected'} disabled>Select department…</option>${options}
</select>
<button type="submit">Show / Print Barcodes</button>
${department ? '<button type="button" onclick="window.print()">Print Again</button>' : ''}
</form>`;

  let body = '<p class="hint no-print">Choose a department to show its team barcodes.</p>';
  const scripts = [];
  if (department) {
    const { rows } = await pool.query(
      `SELECT name, barcode FROM teams WHERE active = 1 AND department = $1 ORDER BY name ASC`,
      [department]
    );
    let bcIndex = 0;
    const cards = rows
      .map((t) => {
        const jsVal = String(t.barcode).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const id = `bc${bcIndex++}`;
        scripts.push(`JsBarcode('#${id}','${jsVal}',{format:'CODE128',displayValue:false,height:110,margin:10,width:2.5});`);
        return `<div class="card"><p class="title">${esc(t.name)}</p><p class="sub">Team Badge · ${esc(department)}</p><svg id="${id}"></svg><p class="value">${esc(t.barcode)}</p></div>`;
      })
      .join('');
    body = `<h2 class="dept">Department: ${esc(department)}</h2>
<div class="grid">${cards || `<p>No active teams in ${esc(department)}.</p>`}</div>`;
    if (rows.length) scripts.push('window.setTimeout(()=>window.print(),400);');
  }

  return `<!doctype html><html><head><meta charset="utf-8" /><title>Team Barcodes${department ? ` — ${esc(department)}` : ''}</title>
<style>body{font-family:Arial,sans-serif;margin:20px;color:#0f172a}.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:20px}.card{border:2px solid #cbd5e1;border-radius:12px;padding:20px;text-align:center;break-inside:avoid}.title{font-size:28px;font-weight:800;margin:0 0 6px}.sub{font-size:13px;color:#64748b;margin:0 0 12px;text-transform:uppercase}.value{font-family:monospace;font-size:18px;margin-top:10px;font-weight:700}svg{height:110px;width:100%}
.picker{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:0 0 18px;padding:12px;border:2px solid #cbd5e1;border-radius:12px;background:#f8fafc}
.picker label{font-weight:800}.picker select,.picker button{font-size:16px;padding:8px 12px;min-height:42px;border-radius:8px}
.picker button{font-weight:800;cursor:pointer}.dept{font-size:20px;margin:0 0 14px}.hint{color:#475569;font-weight:700}
@media print{.no-print{display:none!important}body{margin:8px}}</style>
<script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js"></script></head><body>
<h1>Team Barcodes</h1>${picker}${body}
<script>${scripts.join('')}</script></body></html>`;
}

function renderPhaseBarcodesPrintPage() {
  let bcIndex = 0;
  const scripts = [];
  const cards = WINDING_PHASES.map((a) => {
    const safeTitle = String(a.label).replace(/</g, '&lt;');
    const safeVal = String(a.barcode).replace(/</g, '&lt;');
    const esc = String(a.barcode).replace(/'/g, "\\'");
    const id = `bc${bcIndex++}`;
    scripts.push(`JsBarcode('#${id}','${esc}',{format:'CODE128',displayValue:false,height:110,margin:10,width:2.5});`);
    return `<div class="card"><p class="title">${safeTitle}</p><p class="sub">Production Phase</p><svg id="${id}"></svg><p class="value">${safeVal}</p></div>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8" /><title>Phase Barcodes</title>
<style>body{font-family:Arial,sans-serif;margin:20px}.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:20px}.card{border:2px solid #cbd5e1;border-radius:12px;padding:20px;text-align:center}.title{font-size:22px;font-weight:800;margin:0 0 6px}.sub{font-size:12px;color:#64748b;text-transform:uppercase}.value{font-family:monospace;font-size:14px;margin-top:10px;font-weight:700;word-break:break-all}svg{height:110px;width:100%}</style>
<script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js"></script></head><body>
<h1>Winding Machine Phase Barcodes</h1><div class="grid">${cards}</div>
<script>${scripts.join('')}window.setTimeout(()=>window.print(),400);</script></body></html>`;
}

function renderAlertBarcodesPrintPage() {
  let bcIndex = 0;
  const scripts = [];
  const cards = ALERT_TYPES.map((a) => {
    const safeTitle = String(a.label).replace(/</g, '&lt;');
    const safeVal = String(a.barcode).replace(/</g, '&lt;');
    const esc = String(a.barcode).replace(/'/g, "\\'");
    const id = `bc${bcIndex++}`;
    scripts.push(`JsBarcode('#${id}','${esc}',{format:'CODE128',displayValue:false,height:110,margin:10,width:2.5});`);
    return `<div class="card"><p class="title">${safeTitle}</p><p class="sub">Alert Barcode</p><svg id="${id}"></svg><p class="value">${safeVal}</p></div>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8" /><title>Alert Barcodes</title>
<style>body{font-family:Arial,sans-serif;margin:20px}.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:20px}.card{border:3px solid #cbd5e1;border-radius:12px;padding:20px;text-align:center}.title{font-size:24px;font-weight:800}.sub{font-size:12px;color:#64748b;text-transform:uppercase}.value{font-family:monospace;font-size:16px;margin-top:10px;font-weight:700}svg{height:110px;width:100%}</style>
<script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js"></script></head><body>
<h1>Alert Barcodes</h1><div class="grid">${cards}</div>
<script>${scripts.join('')}window.setTimeout(()=>window.print(),400);</script></body></html>`;
}

async function renderMachineBarcodesPrintPage() {
  const codes = CANONICAL_WINDING_MACHINE_CODES.map((c) => c.toUpperCase());
  const { rows } = await pool.query(
    `SELECT name, code, barcode FROM machines
     WHERE active = 1 AND UPPER(TRIM(code)) = ANY($1::text[])
     ORDER BY sort_order ASC, code ASC`,
    [codes]
  );
  let bcIndex = 0;
  const scripts = [];
  const cards = rows
    .map((m) => {
      const bc = m.barcode || m.code;
      const safeTitle = String(m.name).replace(/</g, '&lt;');
      const safeVal = String(bc).replace(/</g, '&lt;');
      const esc = String(bc).replace(/'/g, "\\'");
      const id = `bc${bcIndex++}`;
      scripts.push(`JsBarcode('#${id}','${esc}',{format:'CODE128',displayValue:false,height:110,margin:10,width:2.5});`);
      return `<div class="card"><p class="title">${safeTitle}</p><p class="sub">${String(m.code).replace(/</g, '&lt;')}</p><svg id="${id}"></svg><p class="value">${safeVal}</p></div>`;
    })
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8" /><title>Machine Barcodes</title>
<style>body{font-family:Arial,sans-serif;margin:20px}.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:20px}.card{border:2px solid #cbd5e1;border-radius:12px;padding:20px;text-align:center}.title{font-size:24px;font-weight:800}.sub{font-size:14px;color:#475569;font-weight:700}.value{font-family:monospace;font-size:18px;margin-top:10px;font-weight:700}svg{height:110px;width:100%}</style>
<script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js"></script></head><body>
<h1>Winding Machine Barcodes</h1><div class="grid">${cards || '<p>No machines.</p>'}</div>
<script>${scripts.join('')}window.setTimeout(()=>window.print(),400);</script></body></html>`;
}

async function renderTankBarcodesIndexPrintPage() {
  const { rows } = await pool.query(
    `SELECT tank_number FROM tanks WHERE deleted_at IS NULL AND LOWER(TRIM(COALESCE(status,''))) IN ('active','') ORDER BY tank_number ASC LIMIT 48`
  );
  if (!rows.length) {
    return `<!doctype html><html><body><p>No active tanks to print.</p></body></html>`;
  }
  let bcIndex = 0;
  const scripts = [];
  const cards = rows
    .map((t) => {
      const tank = String(t.tank_number).replace(/</g, '&lt;');
      const barcode = `TANK_${t.tank_number}`;
      const esc = barcode.replace(/'/g, "\\'");
      const id = `bc${bcIndex++}`;
      scripts.push(`JsBarcode('#${id}','${esc}',{format:'CODE128',displayValue:false,height:100,margin:8,width:2});`);
      return `<div class="card"><p class="title">Tank ${tank}</p><svg id="${id}"></svg><p class="value">${barcode.replace(/</g, '&lt;')}</p></div>`;
    })
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8" /><title>Tank Barcodes</title>
<style>body{font-family:Arial,sans-serif;margin:16px}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}.card{border:1.5px solid #cbd5e1;border-radius:10px;padding:12px;text-align:center;break-inside:avoid}.title{font-size:18px;font-weight:800;margin:0 0 8px}.value{font-family:monospace;font-size:13px;margin-top:6px}svg{height:90px;width:100%}</style>
<script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js"></script></head><body>
<h1 style="font-size:22px">Active Tank Barcodes</h1>
<div class="grid">${cards}</div>
<script>${scripts.join('')}window.setTimeout(()=>window.print(),500);</script></body></html>`;
}

app.get('/manager/command-print', (req, res) => {
  const type = String(req.query.type || '').toLowerCase();
  if (type === 'activities') {
    return res.type('html').send(renderActivitiesByAreaPrintPage());
  }
  if (type === 'teams') {
    return renderTeamBarcodesPrintPage(req.query.department)
      .then((html) => res.type('html').send(html))
      .catch((err) => {
        console.error('[print teams]', err);
        res.status(500).send('Could not generate team barcodes.');
      });
  }
  if (type === 'team') {
    const teamId = Number(req.query.team_id);
    if (!Number.isInteger(teamId) || teamId <= 0) return res.status(400).send('team_id is required.');
    return pool
      .query(`SELECT name, barcode, department FROM teams WHERE id = $1`, [teamId])
      .then(({ rows }) => {
        const team = rows[0];
        if (!team) return res.status(404).send('Team not found.');
        const sub = `Department: ${team.department || 'Not set'} · Team Badge`;
        return res.type('html').send(renderCommandBarcodePrintPage(team.name, team.barcode, sub));
      })
      .catch((err) => {
        console.error('[print team]', err);
        res.status(500).send('Could not generate team barcode.');
      });
  }
  if (type === 'phases' || type === 'winding-activities' || type === 'machine-activities') {
    return res.type('html').send(renderPhaseBarcodesPrintPage());
  }
  if (type === 'alerts' || type === 'alert') {
    return res.type('html').send(renderAlertBarcodesPrintPage());
  }
  if (type === 'machines' || type === 'machine-barcodes') {
    return res.status(410).send('Machine barcode printing has been removed. Each kiosk uses its permanent machine URL instead.');
  }
  if (type === 'tanks') {
    return renderTankBarcodesIndexPrintPage()
      .then((html) => res.type('html').send(html))
      .catch((err) => {
        console.error('[print tanks]', err);
        res.status(500).send('Could not generate tank barcode print page.');
      });
  }
  if (type === 'areas') {
    return res.status(410).send('Area barcode printing has been removed. Use Print Activities by Area instead.');
  }
  if (type === 'reasons' || type === 'stops') {
    return res.type('html').send(renderStopEndShiftPrintPage());
  }
  const map = {
    lunch: { title: 'Lunch Stop', barcode: 'STOP:LUNCH', sub: 'STOP — pause job' },
    break: { title: 'Break Stop', barcode: 'STOP:BREAK', sub: 'STOP — pause job' },
    clean_up: { title: 'Clean Up Stop', barcode: 'STOP:CLEAN_UP', sub: 'STOP — pause job' },
    end_shift: { title: 'End Shift', barcode: 'REASON:END_SHIFT', sub: 'Clock-out reason' },
    sanding: { title: 'Activity — Sanding', barcode: 'ACTIVITY:SANDING', sub: 'Work activity' },
    painting: { title: 'Activity — Painting', barcode: 'ACTIVITY:PAINTING', sub: 'Work activity' },
    assembly: { title: 'Activity — Assembly', barcode: 'ACTIVITY:ASSEMBLY', sub: 'Work activity' },
  };
  const item = map[type];
  if (!item) return res.status(400).send('Unknown command type');
  res.type('html').send(renderCommandBarcodePrintPage(item.title, item.barcode, item.sub));
});

app.get('/manager/tank-print', (req, res) => {
  const tank = normalizeTankNumber(req.query.tank);
  if (!tank) return res.status(400).send('Missing tank');
  const barcodeValue = `TANK_${tank}`;
  const html = `<!doctype html>
<html><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Print Tank ${tank}</title>
<style>
body{font-family:Arial,sans-serif;margin:24px;color:#0f172a}
.card{border:2px solid #cbd5e1;border-radius:14px;padding:24px;max-width:760px;margin:0 auto;text-align:center}
.title{font-size:40px;font-weight:800;margin:0 0 8px}
.sub{font-size:22px;margin:0 0 16px;color:#334155}
svg{max-width:100%;height:130px}
.value{font-size:22px;letter-spacing:0.08em;margin-top:8px}
@media print{body{margin:8px}.card{border:1px solid #94a3b8}}
</style>
</head><body>
<div class="card">
  <p class="title">Tank ${tank}</p>
  <p class="sub">Traveler Barcode</p>
  <svg id="barcode"></svg>
  <p class="value">${barcodeValue}</p>
</div>
<script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js"></script>
<script>JsBarcode('#barcode','${barcodeValue}',{format:'CODE128',displayValue:false,height:120,margin:8,width:2});window.setTimeout(()=>window.print(),300);</script>
</body></html>`;
  res.type('html').send(html);
});

app.use(express.static(PUBLIC_DIR));

app.use((err, _req, res, _next) => {
  console.error(err);
  const status = Number(err.statusCode || err.status);
  if (Number.isFinite(status) && status >= 400 && status < 500) {
    return res.status(status).json({ ok: false, error: 'bad_request', message: err.message || 'Bad request.' });
  }
  return res.status(500).json({ ok: false, error: 'server', message: 'Unexpected server error.' });
});

if (!process.env.VERCEL) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => {
    console.log(`Listening on port ${port}`);
  });
}

module.exports = app;
