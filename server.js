/**
 * Stage 2: Express Backend Server & Hybrid Storage Layer
 * Process Monitoring and Management Dashboard — Group 4 (3D+IT)
 *
 * Bridges the browser UI with host OS kernel/WMI process telemetry (`systeminformation`)
 * and OS process-termination primitives (`taskkill` on Windows, POSIX signals on Unix).
 */

'use strict';

const fs = require('fs');
const fsp = require('fs').promises;
const path = require('path');
const os = require('os');
const dns = require('dns').promises;
const crypto = require('crypto');
const { execFile, fork } = require('child_process');
const express = require('express');
const si = require('systeminformation');

// ---------------------------------------------------------------------------
// Configuration & Constants
// ---------------------------------------------------------------------------

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_USERNAME = 'labadmin';
const DEFAULT_ADMIN_PASSWORD = 'labadmin123';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || DEFAULT_ADMIN_PASSWORD;
const TOKEN_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours

const TELEMETRY_CACHE_MS = 1500; // Prevent overlapping Windows WMI/PowerShell scans
const FIRESTORE_TIMEOUT_MS = 2500;
const HEALTH_CHECK_ONLINE_MS = 2500; // Fast offline detection when Firestore is active
const HEALTH_CHECK_OFFLINE_MS = 30000; // Reconnect probe interval when in local fallback
const ALERT_COOLDOWN_MS = 60000; // Deduplicate identical PID+reason alerts for 60s

const LOCAL_STORE_PATH = path.join(__dirname, 'local_store.json');
const FIREBASE_KEY_PATH = process.env.FIREBASE_KEY_PATH || path.join(__dirname, 'serviceAccountKey.json');
const STRESS_SCRIPT_PATH = path.join(__dirname, 'stress_test.js');
const PUBLIC_DIR = path.join(__dirname, 'public');

const DEFAULT_SETTINGS = Object.freeze({
  cpuThreshold: 40,
  memThreshold: 500,
});

// Critical OS & self PIDs/names that must never be terminated from user space
const PROTECTED_PIDS = new Set([0, 1, 4, process.pid, process.ppid]);
const PROTECTED_NAMES = new Set([
  'system',
  'system idle process',
  'csrss.exe',
  'wininit.exe',
  'winlogon.exe',
  'services.exe',
  'lsass.exe',
  'smss.exe',
  'svchost.exe',
  'explorer.exe',
  'systemd',
  'init',
]);

// ---------------------------------------------------------------------------
// In-Memory Runtime State
// ---------------------------------------------------------------------------

const activeTokens = new Map(); // token -> { username, issuedAt, expiresAt }
const spawnedHogs = new Map(); // pid -> { child, pid, startedAt }
const alertCooldowns = new Map(); // `${pid}:${reason}` -> timestampMs

let cachedCpuInfo = { model: os.cpus()[0]?.model || 'Unknown CPU', cores: os.cpus().length || 1 };
let cachedTelemetry = null;
let cachedTelemetryAt = 0;
let inFlightTelemetry = null;

// Storage state
let firebaseAdmin = null;
let firestoreDb = null;
let firebaseConfigured = false;
let storageMode = 'local'; // 'firestore' | 'local'
let lastConnectivityCheckAt = 0;
let inFlightHealthCheck = null;

let localStore = {
  settings: { ...DEFAULT_SETTINGS },
  audit_logs: [],
  alert_events: [],
};
let localWriteQueue = Promise.resolve();

// ---------------------------------------------------------------------------
// Helpers: Hashing, Validation, Formatting & Async Utilities
// ---------------------------------------------------------------------------

function sha256Buffer(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function verifyPassword(candidate) {
  if (typeof candidate !== 'string') return false;
  const expectedBuf = sha256Buffer(ADMIN_PASSWORD);
  const candidateBuf = sha256Buffer(candidate);
  return crypto.timingSafeEqual(expectedBuf, candidateBuf);
}

function withTimeout(promise, ms, label = 'Operation') {
  let timerId;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timerId));
}

function execFileAsync(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(command, args, options, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

function normalizeProcessName(name) {
  return String(name || '').trim().toLowerCase();
}

function isProtectedProcess(pid, name) {
  if (PROTECTED_PIDS.has(pid)) return true;
  const normalized = normalizeProcessName(name);
  if (!normalized) return false;
  if (PROTECTED_NAMES.has(normalized)) return true;
  // Also match if name lacks .exe or includes full path
  const base = path.basename(normalized);
  return PROTECTED_NAMES.has(base);
}

function computeMemMB(proc, totalMemBytes) {
  if (typeof proc.memRss === 'number' && proc.memRss > 0) {
    return proc.memRss / 1024;
  }
  const pct = typeof proc.mem === 'number' ? proc.mem : 0;
  return (pct / 100) * (totalMemBytes / (1024 * 1024));
}

// ---------------------------------------------------------------------------
// Hybrid Storage Layer (Firestore + local_store.json fallback)
// ---------------------------------------------------------------------------

function loadLocalStoreSync() {
  try {
    if (!fs.existsSync(LOCAL_STORE_PATH)) {
      fs.writeFileSync(LOCAL_STORE_PATH, JSON.stringify(localStore, null, 2), 'utf8');
      return;
    }
    const raw = fs.readFileSync(LOCAL_STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    localStore = {
      settings: {
        cpuThreshold: Number(parsed?.settings?.cpuThreshold) || DEFAULT_SETTINGS.cpuThreshold,
        memThreshold: Number(parsed?.settings?.memThreshold) || DEFAULT_SETTINGS.memThreshold,
      },
      audit_logs: Array.isArray(parsed?.audit_logs) ? parsed.audit_logs : [],
      alert_events: Array.isArray(parsed?.alert_events) ? parsed.alert_events : [],
    };
  } catch (err) {
    console.warn('[Storage] Could not read local_store.json, initializing fresh store:', err.message);
    localStore = {
      settings: { ...DEFAULT_SETTINGS },
      audit_logs: [],
      alert_events: [],
    };
    try {
      fs.writeFileSync(LOCAL_STORE_PATH, JSON.stringify(localStore, null, 2), 'utf8');
    } catch (_) {
      // Ignore write error at init
    }
  }
}

function persistLocalStore() {
  const snapshot = JSON.stringify(localStore, null, 2);
  localWriteQueue = localWriteQueue
    .then(() => fsp.writeFile(LOCAL_STORE_PATH, snapshot, 'utf8'))
    .catch((err) => {
      console.error('[Storage] Failed to write local_store.json:', err.message);
    });
  return localWriteQueue;
}

async function probeFirestoreConnectivity() {
  if (!firebaseConfigured || !firestoreDb) {
    storageMode = 'local';
    return false;
  }

  try {
    // Fast DNS check fails immediately if Wi-Fi/network is disconnected
    await withTimeout(dns.lookup('firestore.googleapis.com'), 1500, 'DNS lookup');
    await withTimeout(
      firestoreDb.collection('settings').doc('thresholds').get(),
      FIRESTORE_TIMEOUT_MS,
      'Firestore probe'
    );
    storageMode = 'firestore';
    lastConnectivityCheckAt = Date.now();
    return true;
  } catch (_) {
    storageMode = 'local';
    lastConnectivityCheckAt = Date.now();
    return false;
  }
}

function maybeCheckConnectivityBackground() {
  if (!firebaseConfigured || !firestoreDb) return;
  if (inFlightHealthCheck) return;

  const interval = storageMode === 'firestore' ? HEALTH_CHECK_ONLINE_MS : HEALTH_CHECK_OFFLINE_MS;
  if (Date.now() - lastConnectivityCheckAt < interval) return;

  inFlightHealthCheck = probeFirestoreConnectivity().finally(() => {
    inFlightHealthCheck = null;
  });
}

async function initStorage() {
  loadLocalStoreSync();

  try {
    firebaseAdmin = require('firebase-admin');
  } catch (_) {
    console.log('[Storage] firebase-admin not available; using local_store.json');
    storageMode = 'local';
    return;
  }

  if (!fs.existsSync(FIREBASE_KEY_PATH)) {
    console.log('[Storage] serviceAccountKey.json not found; using local_store.json fallback');
    storageMode = 'local';
    return;
  }

  try {
    const serviceAccount = JSON.parse(fs.readFileSync(FIREBASE_KEY_PATH, 'utf8'));
    if (!firebaseAdmin.apps.length) {
      firebaseAdmin.initializeApp({
        credential: firebaseAdmin.credential.cert(serviceAccount),
      });
    }
    firestoreDb = firebaseAdmin.firestore();
    firebaseConfigured = true;

    const online = await probeFirestoreConnectivity();
    if (online) {
      console.log('[Storage] Connected to Cloud Firestore');
      // Sync initial thresholds from Firestore if present, else push local defaults
      const docSnap = await withTimeout(
        firestoreDb.collection('settings').doc('thresholds').get(),
        FIRESTORE_TIMEOUT_MS,
        'Firestore settings read'
      );
      if (docSnap.exists) {
        const data = docSnap.data() || {};
        if (typeof data.cpuThreshold === 'number' && typeof data.memThreshold === 'number') {
          localStore.settings = {
            cpuThreshold: data.cpuThreshold,
            memThreshold: data.memThreshold,
          };
          await persistLocalStore();
        }
      } else {
        await withTimeout(
          firestoreDb.collection('settings').doc('thresholds').set({
            ...localStore.settings,
            updatedAt: new Date().toISOString(),
          }),
          FIRESTORE_TIMEOUT_MS,
          'Firestore settings seed'
        );
      }
    } else {
      console.log('[Storage] Firestore unreachable at startup; active mode = local fallback');
    }
  } catch (err) {
    console.warn('[Storage] Firebase initialization failed; falling back to local_store.json:', err.message);
    firebaseConfigured = false;
    firestoreDb = null;
    storageMode = 'local';
  }
}

async function recordAuditLog(entry) {
  const fullEntry = {
    id: crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(8).toString('hex'),
    timestamp: new Date().toISOString(),
    hostname: os.hostname(),
    ...entry,
  };

  // Always save locally first so no audit trail is ever lost
  localStore.audit_logs.unshift(fullEntry);
  if (localStore.audit_logs.length > 500) {
    localStore.audit_logs.length = 500;
  }
  await persistLocalStore();

  if (storageMode === 'firestore' && firestoreDb) {
    try {
      await withTimeout(
        firestoreDb.collection('audit_logs').doc(fullEntry.id).set(fullEntry),
        FIRESTORE_TIMEOUT_MS,
        'Firestore audit write'
      );
    } catch (_) {
      storageMode = 'local';
      lastConnectivityCheckAt = Date.now();
    }
  }

  return fullEntry;
}

async function getAuditLogs(limit = 50) {
  if (storageMode === 'firestore' && firestoreDb) {
    try {
      const snap = await withTimeout(
        firestoreDb.collection('audit_logs').orderBy('timestamp', 'desc').limit(limit).get(),
        FIRESTORE_TIMEOUT_MS,
        'Firestore audit read'
      );
      const rows = [];
      snap.forEach((doc) => rows.push(doc.data()));
      return rows;
    } catch (_) {
      storageMode = 'local';
      lastConnectivityCheckAt = Date.now();
    }
  }
  return localStore.audit_logs.slice(0, limit);
}

async function recordAlertEvents(events) {
  if (!events.length) return;

  for (const evt of events) {
    localStore.alert_events.unshift(evt);
  }
  if (localStore.alert_events.length > 300) {
    localStore.alert_events.length = 300;
  }
  await persistLocalStore();

  if (storageMode === 'firestore' && firestoreDb) {
    try {
      const batch = firestoreDb.batch();
      for (const evt of events) {
        const ref = firestoreDb.collection('alert_events').doc(evt.id);
        batch.set(ref, evt);
      }
      await withTimeout(batch.commit(), FIRESTORE_TIMEOUT_MS, 'Firestore alert batch write');
    } catch (_) {
      storageMode = 'local';
      lastConnectivityCheckAt = Date.now();
    }
  }
}

async function getAlertEvents(limit = 30) {
  if (storageMode === 'firestore' && firestoreDb) {
    try {
      const snap = await withTimeout(
        firestoreDb.collection('alert_events').orderBy('timestamp', 'desc').limit(limit).get(),
        FIRESTORE_TIMEOUT_MS,
        'Firestore alert read'
      );
      const rows = [];
      snap.forEach((doc) => rows.push(doc.data()));
      return rows;
    } catch (_) {
      storageMode = 'local';
      lastConnectivityCheckAt = Date.now();
    }
  }
  return localStore.alert_events.slice(0, limit);
}

async function getSettings() {
  if (storageMode === 'firestore' && firestoreDb) {
    try {
      const snap = await withTimeout(
        firestoreDb.collection('settings').doc('thresholds').get(),
        FIRESTORE_TIMEOUT_MS,
        'Firestore settings read'
      );
      if (snap.exists) {
        const data = snap.data() || {};
        if (typeof data.cpuThreshold === 'number' && typeof data.memThreshold === 'number') {
          localStore.settings = {
            cpuThreshold: data.cpuThreshold,
            memThreshold: data.memThreshold,
          };
        }
      }
    } catch (_) {
      storageMode = 'local';
      lastConnectivityCheckAt = Date.now();
    }
  }
  return { ...localStore.settings };
}

async function saveSettings(cpuThreshold, memThreshold) {
  localStore.settings = { cpuThreshold, memThreshold };
  await persistLocalStore();

  if (storageMode === 'firestore' && firestoreDb) {
    try {
      await withTimeout(
        firestoreDb.collection('settings').doc('thresholds').set({
          cpuThreshold,
          memThreshold,
          updatedAt: new Date().toISOString(),
        }),
        FIRESTORE_TIMEOUT_MS,
        'Firestore settings write'
      );
    } catch (_) {
      storageMode = 'local';
      lastConnectivityCheckAt = Date.now();
    }
  }
  return { ...localStore.settings };
}

// ---------------------------------------------------------------------------
// OS Telemetry Snapshot & Anomaly Detection
// ---------------------------------------------------------------------------

function evaluateAlerts(processes, settings) {
  const now = Date.now();
  const newAlerts = [];
  let flaggedCount = 0;

  for (const proc of processes) {
    const reasons = [];
    if (proc.cpu > settings.cpuThreshold) {
      reasons.push({
        code: 'HIGH_CPU',
        detail: `CPU ${proc.cpu.toFixed(1)}% > ${settings.cpuThreshold}%`,
        severity: proc.cpu > settings.cpuThreshold * 1.5 ? 'critical' : 'warning',
      });
    }
    if (proc.memMB > settings.memThreshold) {
      reasons.push({
        code: 'HIGH_RAM',
        detail: `RAM ${proc.memMB.toFixed(1)} MB > ${settings.memThreshold} MB`,
        severity: proc.memMB > settings.memThreshold * 1.5 ? 'critical' : 'warning',
      });
    }
    if (normalizeProcessName(proc.state) === 'zombie') {
      reasons.push({
        code: 'ZOMBIE_STATE',
        detail: 'Process is in Zombie (Z) state',
        severity: 'critical',
      });
    }

    if (reasons.length > 0) {
      flaggedCount += 1;
    }

    for (const r of reasons) {
      const key = `${proc.pid}:${r.code}`;
      const lastLogged = alertCooldowns.get(key) || 0;
      if (now - lastLogged >= ALERT_COOLDOWN_MS) {
        alertCooldowns.set(key, now);
        newAlerts.push({
          id: crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(8).toString('hex'),
          timestamp: new Date(now).toISOString(),
          pid: proc.pid,
          name: proc.displayName,
          reason: r.code,
          severity: r.severity,
          detail: r.detail,
          cpu: proc.cpu,
          memMB: proc.memMB,
          hostname: os.hostname(),
        });
      }
    }
  }

  // Prune expired cooldown keys to prevent unbounded growth
  if (alertCooldowns.size > 500) {
    for (const [key, ts] of alertCooldowns.entries()) {
      if (now - ts > ALERT_COOLDOWN_MS * 2) {
        alertCooldowns.delete(key);
      }
    }
  }

  if (newAlerts.length > 0) {
    // Non-blocking persist so telemetry responses stay snappy
    recordAlertEvents(newAlerts).catch((err) => {
      console.error('[Alerts] Failed to persist alert events:', err.message);
    });
  }

  return flaggedCount;
}

async function fetchFreshTelemetry() {
  const [load, mem, procData] = await Promise.all([
    si.currentLoad(),
    si.mem(),
    si.processes(),
  ]);

  const totalBytes = mem.total || os.totalmem();
  const usedBytes = typeof mem.active === 'number' && mem.active > 0 ? mem.active : mem.used;
  const memPercent = totalBytes > 0 ? (usedBytes / totalBytes) * 100 : 0;
  const cpuPercent = typeof load.currentLoad === 'number' ? load.currentLoad : 0;

  const rawList = Array.isArray(procData.list) ? procData.list : [];
  const processes = [];

  for (const p of rawList) {
    const pid = Number(p.pid);
    const rawName = String(p.name || 'unknown');
    // Exclude PID 0 ("System Idle Process"), which reflects idle CPU capacity, not load
    if (!Number.isFinite(pid) || pid <= 0 || normalizeProcessName(rawName) === 'system idle process') {
      continue;
    }

    const ppid = Number(p.parentPid ?? p.ppid ?? 0);
    const memMB = computeMemMB(p, totalBytes);
    const procMemPct =
      typeof p.mem === 'number' && p.mem > 0
        ? p.mem
        : totalBytes > 0
        ? ((memMB * 1024 * 1024) / totalBytes) * 100
        : 0;
    const isTestHog = spawnedHogs.has(pid);

    processes.push({
      pid,
      ppid,
      name: rawName,
      displayName: isTestHog ? `lab_hog (${rawName})` : rawName,
      state: String(p.state || 'unknown'),
      cpu: Number((p.cpu || 0).toFixed(2)),
      memMB: Number(memMB.toFixed(1)),
      memPercent: Number(procMemPct.toFixed(2)),
      memRssKB: Number(p.memRss || 0),
      memVszKB: Number(p.memVsz || 0),
      command: String(p.command || rawName),
      path: String(p.path || ''),
      params: String(p.params || ''),
      started: String(p.started || ''),
      isProtected: isProtectedProcess(pid, rawName),
      isTestHog,
    });
  }

  processes.sort((a, b) => b.cpu - a.cpu || b.memMB - a.memMB);

  const flaggedCount = evaluateAlerts(processes, localStore.settings);

  const snapshot = {
    system: {
      cpuPercent: Number(cpuPercent.toFixed(2)),
      cpuModel: cachedCpuInfo.model,
      cpuCores: Array.isArray(load.cpus) && load.cpus.length ? load.cpus.length : cachedCpuInfo.cores,
      memUsedGB: Number((usedBytes / (1024 ** 3)).toFixed(2)),
      memTotalGB: Number((totalBytes / (1024 ** 3)).toFixed(2)),
      memPercent: Number(memPercent.toFixed(2)),
      processCount: processes.length,
      flaggedCount,
      uptimeSeconds: Math.floor(os.uptime()),
      platform: process.platform,
      hostname: os.hostname(),
      serverPid: process.pid,
      storageMode,
      timestamp: new Date().toISOString(),
    },
    processes,
  };

  cachedTelemetry = snapshot;
  cachedTelemetryAt = Date.now();
  return snapshot;
}

async function getTelemetry(forceRefresh = false) {
  maybeCheckConnectivityBackground();

  if (!forceRefresh && cachedTelemetry && Date.now() - cachedTelemetryAt < TELEMETRY_CACHE_MS) {
    // Reflect live storageMode updates immediately even inside cache window
    cachedTelemetry.system.storageMode = storageMode;
    return cachedTelemetry;
  }

  if (inFlightTelemetry) {
    return inFlightTelemetry;
  }

  inFlightTelemetry = fetchFreshTelemetry().finally(() => {
    inFlightTelemetry = null;
  });

  return inFlightTelemetry;
}

// ---------------------------------------------------------------------------
// Authentication Middleware
// ---------------------------------------------------------------------------

function extractBearerToken(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  return header.slice(7).trim() || null;
}

function requireAdmin(req, res, next) {
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized: admin Bearer token required' });
  }

  const session = activeTokens.get(token);
  if (!session) {
    return res.status(401).json({ error: 'Unauthorized: invalid or expired session token' });
  }

  if (Date.now() > session.expiresAt) {
    activeTokens.delete(token);
    return res.status(401).json({ error: 'Unauthorized: session expired, please log in again' });
  }

  req.adminUser = session.username;
  req.authToken = token;
  return next();
}

// ---------------------------------------------------------------------------
// Express Application & Routes
// ---------------------------------------------------------------------------

const app = express();
app.use(express.json());
app.use(express.static(PUBLIC_DIR));

// Auth: Login (Admin only: labadmin)
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};

  if (typeof username !== 'string' || typeof password !== 'string') {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  if (username.trim() !== ADMIN_USERNAME || !verifyPassword(password)) {
    return res.status(401).json({ error: 'Invalid username or password' });
  }

  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  const expiresAt = now + TOKEN_TTL_MS;

  activeTokens.set(token, {
    username: ADMIN_USERNAME,
    issuedAt: now,
    expiresAt,
  });

  return res.json({
    token,
    username: ADMIN_USERNAME,
    expiresAt: new Date(expiresAt).toISOString(),
    expiresInMs: TOKEN_TTL_MS,
  });
});

// Auth: Logout
app.post('/api/auth/logout', (req, res) => {
  const token = extractBearerToken(req);
  if (token) {
    activeTokens.delete(token);
  }
  return res.json({ ok: true, message: 'Logged out' });
});

// Telemetry: System summary
app.get('/api/system', async (req, res, next) => {
  try {
    const snapshot = await getTelemetry();
    return res.json(snapshot.system);
  } catch (err) {
    return next(err);
  }
});

// Telemetry: Running process list (PCB table)
app.get('/api/processes', async (req, res, next) => {
  try {
    const snapshot = await getTelemetry();
    return res.json(snapshot.processes);
  } catch (err) {
    return next(err);
  }
});

// Process Management: Terminate selected PID (Admin only)
app.post('/api/processes/:pid/terminate', requireAdmin, async (req, res, next) => {
  try {
    const rawPid = String(req.params.pid || '').trim();
    const requestedMode = req.body && req.body.mode !== undefined ? req.body.mode : 'graceful';

    // Validate strict integer PID (allow "0" through to hit the protected blocklist as 403)
    if (!/^\d+$/.test(rawPid)) {
      return res.status(400).json({ error: 'Invalid PID: must be a positive integer' });
    }
    const pid = Number(rawPid);

    if (requestedMode !== 'graceful' && requestedMode !== 'force') {
      return res.status(400).json({ error: 'Invalid mode: must be "graceful" or "force"' });
    }

    // Look up process metadata from cached/fresh snapshot to capture process name before kill
    const snapshot = cachedTelemetry || (await getTelemetry());
    let procInfo = snapshot.processes.find((p) => p.pid === pid);
    if (!procInfo && pid > 0) {
      const freshSnapshot = await getTelemetry(true);
      procInfo = freshSnapshot.processes.find((p) => p.pid === pid);
    }

    const procName = procInfo ? procInfo.name : pid === 0 ? 'System Idle Process' : pid === 4 ? 'System' : 'unknown';

    // Step 2: Protected-process guardrail FIRST (User-mode protection against crashing kernel/OS)
    if (isProtectedProcess(pid, procName)) {
      const detail = `Blocked: PID ${pid} (${procName}) is a protected OS or dashboard process`;
      const auditEntry = await recordAuditLog({
        admin: req.adminUser,
        pid,
        name: procName,
        mode: requestedMode,
        result: 'blocked',
        detail,
      });
      return res.status(403).json({ error: detail, result: 'blocked', auditEntry });
    }

    // Step 3: Verify process existence via signal 0
    // ESRCH => process does not exist; EPERM => process exists with higher OS privilege
    try {
      process.kill(pid, 0);
    } catch (probeErr) {
      if (probeErr && probeErr.code === 'ESRCH') {
        const detail = `No such process (PID ${pid})`;
        const auditEntry = await recordAuditLog({
          admin: req.adminUser,
          pid,
          name: procName,
          mode: requestedMode,
          result: 'failed',
          detail,
        });
        return res.status(404).json({ error: detail, result: 'failed', auditEntry });
      }
      if (!probeErr || probeErr.code !== 'EPERM') {
        throw probeErr;
      }
    }

    // Step 4: Execute platform-appropriate termination
    const hogEntry = spawnedHogs.get(pid);

    if (requestedMode === 'graceful' && hogEntry && hogEntry.child && hogEntry.child.connected) {
      // Cross-platform IPC shutdown for server-spawned Node test hog
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        hogEntry.child.once('exit', finish);
        hogEntry.child.send('shutdown');
        setTimeout(() => {
          try {
            hogEntry.child.kill('SIGTERM');
          } catch (_) {
            // Ignore fallback signal failure
          }
          finish();
        }, 1200);
      });
    } else if (process.platform === 'win32') {
      // Windows: use execFile with argument array (never shell string concatenation)
      const args =
        requestedMode === 'force'
          ? ['/PID', String(pid), '/T', '/F']
          : ['/PID', String(pid)];

      try {
        await execFileAsync('taskkill', args, { windowsHide: true });
      } catch (killErr) {
        const combinedMsg = `${killErr.stderr || ''} ${killErr.stdout || ''} ${killErr.message || ''}`.toLowerCase();

        if (combinedMsg.includes('access is denied') || killErr.code === 'EPERM') {
          const detail = 'Permission denied (run terminal as Administrator / sudo)';
          const auditEntry = await recordAuditLog({
            admin: req.adminUser,
            pid,
            name: procName,
            mode: requestedMode,
            result: 'failed',
            detail,
          });
          return res.status(403).json({ error: detail, result: 'failed', auditEntry });
        }

        if (
          combinedMsg.includes('not found') ||
          combinedMsg.includes('no running instance') ||
          killErr.code === 'ESRCH'
        ) {
          const detail = `No such process (PID ${pid})`;
          const auditEntry = await recordAuditLog({
            admin: req.adminUser,
            pid,
            name: procName,
            mode: requestedMode,
            result: 'failed',
            detail,
          });
          return res.status(404).json({ error: detail, result: 'failed', auditEntry });
        }

        if (
          requestedMode === 'graceful' &&
          (combinedMsg.includes('/f') ||
            combinedMsg.includes('cannot be terminated') ||
            combinedMsg.includes('could not be terminated'))
        ) {
          const detail = `Graceful close unsupported for console/background PID ${pid} (${procName}); use Force Kill`;
          const auditEntry = await recordAuditLog({
            admin: req.adminUser,
            pid,
            name: procName,
            mode: requestedMode,
            result: 'failed',
            detail,
          });
          return res.status(409).json({ error: detail, result: 'failed', auditEntry });
        }

        throw killErr;
      }
    } else {
      // Linux/macOS POSIX signals: SIGTERM (15) vs SIGKILL (9)
      const signal = requestedMode === 'force' ? 'SIGKILL' : 'SIGTERM';
      try {
        process.kill(pid, signal);
      } catch (posixErr) {
        if (posixErr.code === 'EPERM') {
          const detail = 'Permission denied (run terminal as Administrator / sudo)';
          const auditEntry = await recordAuditLog({
            admin: req.adminUser,
            pid,
            name: procName,
            mode: requestedMode,
            result: 'failed',
            detail,
          });
          return res.status(403).json({ error: detail, result: 'failed', auditEntry });
        }
        if (posixErr.code === 'ESRCH') {
          const detail = `No such process (PID ${pid})`;
          const auditEntry = await recordAuditLog({
            admin: req.adminUser,
            pid,
            name: procName,
            mode: requestedMode,
            result: 'failed',
            detail,
          });
          return res.status(404).json({ error: detail, result: 'failed', auditEntry });
        }
        throw posixErr;
      }
    }

    // Clear telemetry cache so next UI poll reflects termination immediately
    cachedTelemetry = null;
    cachedTelemetryAt = 0;

    const detail = `Process PID ${pid} (${procName}) terminated via ${requestedMode} mode`;
    const auditEntry = await recordAuditLog({
      admin: req.adminUser,
      pid,
      name: procName,
      mode: requestedMode,
      result: 'success',
      detail,
    });

    return res.json({
      ok: true,
      result: 'success',
      pid,
      name: procName,
      mode: requestedMode,
      message: detail,
      auditEntry,
    });
  } catch (err) {
    return next(err);
  }
});

// Demo: Fork a safe dummy resource-hog child process (Admin only)
app.post('/api/demo/spawn-hog', requireAdmin, async (req, res, next) => {
  try {
    if (!fs.existsSync(STRESS_SCRIPT_PATH)) {
      return res.status(500).json({
        error: 'stress_test.js not found in project root',
      });
    }

    // Demonstrates OS parent-child creation (`fork`) with PPID = server process.pid
    const child = fork(STRESS_SCRIPT_PATH, [], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });

    const childPid = child.pid;
    spawnedHogs.set(childPid, {
      child,
      pid: childPid,
      startedAt: new Date().toISOString(),
    });

    child.stdout?.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg) console.log(`[Hog ${childPid}] ${msg}`);
    });
    child.stderr?.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg) console.error(`[Hog ${childPid} ERR] ${msg}`);
    });

    const cleanup = () => {
      spawnedHogs.delete(childPid);
      cachedTelemetry = null;
      cachedTelemetryAt = 0;
    };
    child.once('exit', cleanup);
    child.once('error', cleanup);

    cachedTelemetry = null;
    cachedTelemetryAt = 0;

    return res.status(201).json({
      ok: true,
      pid: childPid,
      ppid: process.pid,
      message: `Spawned test hog process PID ${childPid} (PPID ${process.pid})`,
    });
  } catch (err) {
    return next(err);
  }
});

// Audit Logs (Admin only)
app.get('/api/audit', requireAdmin, async (req, res, next) => {
  try {
    const logs = await getAuditLogs(50);
    return res.json(logs);
  } catch (err) {
    return next(err);
  }
});

// Settings (Read public for Guest UI highlights; Write Admin only)
app.get('/api/settings', async (req, res, next) => {
  try {
    const settings = await getSettings();
    return res.json({ ...settings, storageMode });
  } catch (err) {
    return next(err);
  }
});

app.put('/api/settings', requireAdmin, async (req, res, next) => {
  try {
    const cpuThreshold = Number(req.body?.cpuThreshold);
    const memThreshold = Number(req.body?.memThreshold);

    if (
      !Number.isFinite(cpuThreshold) ||
      cpuThreshold < 1 ||
      cpuThreshold > 100 ||
      !Number.isFinite(memThreshold) ||
      memThreshold < 10 ||
      memThreshold > 65536
    ) {
      return res.status(400).json({
        error: 'Invalid thresholds: cpuThreshold must be 1..100 and memThreshold must be 10..65536 MB',
      });
    }

    const saved = await saveSettings(Math.round(cpuThreshold), Math.round(memThreshold));
    cachedTelemetry = null;
    cachedTelemetryAt = 0;
    return res.json({ ...saved, storageMode });
  } catch (err) {
    return next(err);
  }
});

// Anomaly Alerts Feed
app.get('/api/alerts', async (req, res, next) => {
  try {
    const alerts = await getAlertEvents(30);
    return res.json(alerts);
  } catch (err) {
    return next(err);
  }
});

// API 404 Handler
app.use('/api', (req, res) => {
  return res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
});

// Final Express Error-Handling Middleware (always returns JSON)
app.use((err, req, res, _next) => {
  console.error('[Server Error]', err && err.stack ? err.stack : err);
  if (res.headersSent) return;
  const status = err && Number.isInteger(err.status) ? err.status : 500;
  res.status(status).json({
    error: err && err.message ? err.message : 'Internal server error',
  });
});

// ---------------------------------------------------------------------------
// Startup & Graceful Shutdown
// ---------------------------------------------------------------------------

function cleanupSpawnedHogs() {
  for (const [, entry] of spawnedHogs.entries()) {
    try {
      if (entry.child && entry.child.connected) {
        entry.child.send('shutdown');
      } else if (entry.child) {
        entry.child.kill('SIGTERM');
      }
    } catch (_) {
      // Ignore shutdown cleanup errors
    }
  }
  spawnedHogs.clear();
}

async function startServer() {
  if (!process.env.ADMIN_PASSWORD) {
    console.warn(
      `[Security Warning] ADMIN_PASSWORD env var not set. Using fallback password "${DEFAULT_ADMIN_PASSWORD}" for ${ADMIN_USERNAME}.`
    );
  }

  try {
    const cpu = await si.cpu();
    if (cpu && (cpu.brand || cpu.manufacturer)) {
      cachedCpuInfo = {
        model: `${cpu.manufacturer || ''} ${cpu.brand || ''}`.trim() || cachedCpuInfo.model,
        cores: cpu.cores || cachedCpuInfo.cores,
      };
    }
  } catch (_) {
    // Keep os.cpus() fallback
  }

  await initStorage();

  const server = app.listen(PORT, () => {
    console.log(`Process Monitor Dashboard running at http://localhost:${PORT}`);
    console.log(`Platform: ${process.platform} | Server PID: ${process.pid} | Storage: ${storageMode}`);
  });

  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(
        `[Startup Error] Port ${PORT} is already in use (EADDRINUSE). Stop the existing process or run with PORT=3001 npm start.`
      );
      process.exit(1);
    }
    console.error('[Server Listen Error]', err);
    process.exit(1);
  });

  const handleShutdown = () => {
    cleanupSpawnedHogs();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  };

  process.on('SIGINT', handleShutdown);
  process.on('SIGTERM', handleShutdown);
}

startServer().catch((err) => {
  console.error('[Fatal Startup Error]', err);
  process.exit(1);
});
