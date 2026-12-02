/**
 * Stage 3 (Redesigned): Obsidian Bento Command Console Controller
 * Process Monitoring and Management Dashboard — Group 4 (3D+IT)
 *
 * Uses fetch() against Express REST endpoints and draws live CPU/RAM history
 * on a native HTML5 <canvas> with zero external dependencies.
 */

'use strict';

(function () {
  const TOKEN_KEY = 'pm_admin_token';
  const USER_KEY = 'pm_admin_user';
  const MAX_HISTORY_POINTS = 60;

  const ICONS = {
    shield:
      '<svg class="icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
    lock:
      '<svg class="icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="10" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    alert:
      '<svg class="icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    checkCircle:
      '<svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
    clock:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>',
    login:
      '<svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/></svg>',
    logout:
      '<svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>',
  };

  const state = {
    authToken: localStorage.getItem(TOKEN_KEY) || '',
    adminUser: localStorage.getItem(USER_KEY) || '',
    pollIntervalMs: 2000,
    pollTimer: null,
    isFetching: false,
    isKillModalOpen: false,
    pendingKill: null,
    settings: { cpuThreshold: 40, memThreshold: 500 },
    slidersDirty: false,
    storageMode: 'local',
    system: null,
    processes: [],
    alerts: [],
    auditLogs: [],
    history: [], // [{ cpu, ram }]
    searchQuery: '',
    activeFilter: 'all',
    sortBy: 'cpu',
    sortDir: 'desc',
  };

  const el = {
    liveDot: document.getElementById('liveDot'),
    osBadge: document.getElementById('osBadge'),
    storageBadge: document.getElementById('storageBadge'),
    storageBadgeText: document.getElementById('storageBadgeText'),
    accessBadge: document.getElementById('accessBadge'),
    pollSegmented: document.getElementById('pollSegmented'),
    spawnHogBtn: document.getElementById('spawnHogBtn'),
    authActionBtn: document.getElementById('authActionBtn'),

    kpiCpuCores: document.getElementById('kpiCpuCores'),
    kpiCpuValue: document.getElementById('kpiCpuValue'),
    kpiCpuBar: document.getElementById('kpiCpuBar'),
    kpiCpuModel: document.getElementById('kpiCpuModel'),

    kpiMemPct: document.getElementById('kpiMemPct'),
    kpiMemValue: document.getElementById('kpiMemValue'),
    kpiMemBar: document.getElementById('kpiMemBar'),

    kpiProcCount: document.getElementById('kpiProcCount'),
    kpiFlaggedBadge: document.getElementById('kpiFlaggedBadge'),
    kpiProcBar: document.getElementById('kpiProcBar'),

    kpiHealthBadge: document.getElementById('kpiHealthBadge'),
    kpiUptime: document.getElementById('kpiUptime'),
    kpiHostInfo: document.getElementById('kpiHostInfo'),
    kpiHealthBar: document.getElementById('kpiHealthBar'),

    telemetryChart: document.getElementById('telemetryChart'),
    legendCpuVal: document.getElementById('legendCpuVal'),
    legendRamVal: document.getElementById('legendRamVal'),
    topConsumersList: document.getElementById('topConsumersList'),
    alertCountBadge: document.getElementById('alertCountBadge'),
    alertFeedList: document.getElementById('alertFeedList'),

    searchInput: document.getElementById('searchInput'),
    exportProcCsvBtn: document.getElementById('exportProcCsvBtn'),
    processTable: document.getElementById('processTable'),
    processTableBody: document.getElementById('processTableBody'),

    thresholdModeTag: document.getElementById('thresholdModeTag'),
    cpuThresholdRange: document.getElementById('cpuThresholdRange'),
    cpuThresholdDisplay: document.getElementById('cpuThresholdDisplay'),
    memThresholdRange: document.getElementById('memThresholdRange'),
    memThresholdDisplay: document.getElementById('memThresholdDisplay'),
    saveThresholdsBtn: document.getElementById('saveThresholdsBtn'),
    thresholdHint: document.getElementById('thresholdHint'),

    exportAuditCsvBtn: document.getElementById('exportAuditCsvBtn'),
    auditGuestPlaceholder: document.getElementById('auditGuestPlaceholder'),
    auditLoginPromptBtn: document.getElementById('auditLoginPromptBtn'),
    auditTableWrap: document.getElementById('auditTableWrap'),
    auditTableBody: document.getElementById('auditTableBody'),

    toastContainer: document.getElementById('toastContainer'),

    loginModal: document.getElementById('loginModal'),
    loginForm: document.getElementById('loginForm'),
    loginUsername: document.getElementById('loginUsername'),
    loginPassword: document.getElementById('loginPassword'),
    loginError: document.getElementById('loginError'),
    loginSubmitBtn: document.getElementById('loginSubmitBtn'),

    killModal: document.getElementById('killModal'),
    killTargetPid: document.getElementById('killTargetPid'),
    killTargetName: document.getElementById('killTargetName'),
    killError: document.getElementById('killError'),
    confirmKillBtn: document.getElementById('confirmKillBtn'),

    pcbModal: document.getElementById('pcbModal'),
    pcbDetailsGrid: document.getElementById('pcbDetailsGrid'),
  };

  // -------------------------------------------------------------------------
  // Utilities: Escaping, Formatting & Toasts
  // -------------------------------------------------------------------------

  function isAdmin() {
    return Boolean(state.authToken);
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function csvEscape(value) {
    const str = String(value ?? '');
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function downloadCsv(filename, headers, rows) {
    const lines = [headers.map(csvEscape).join(',')];
    for (const row of rows) {
      lines.push(row.map(csvEscape).join(','));
    }
    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function formatUptime(totalSeconds) {
    const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const days = Math.floor(sec / 86400);
    const hrs = Math.floor((sec % 86400) / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    const rem = sec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    const hms = `${pad(hrs)}:${pad(mins)}:${pad(rem)}`;
    return days > 0 ? `${days}d ${hms}` : hms;
  }

  function formatShortTime(isoString) {
    if (!isoString) return '--';
    const dt = new Date(isoString);
    if (Number.isNaN(dt.getTime())) return String(isoString);
    return dt.toLocaleTimeString([], { hour12: false });
  }

  function severityClass(pct, warnThreshold = 65, critThreshold = 85) {
    if (pct >= critThreshold) return 'critical';
    if (pct >= warnThreshold) return 'warning';
    return 'healthy';
  }

  function formatProcessState(proc) {
    const raw = String(proc.state || '').trim().toLowerCase();
    if (raw === 'running') {
      return { label: 'Running', cls: 'state-running', title: 'OS reported state: running' };
    }
    if (raw === 'sleeping' || raw === 'idle') {
      return {
        label: 'Sleeping',
        cls: 'state-idle',
        title: `OS reported state: ${proc.state}`,
      };
    }
    if (raw === 'blocked' || raw === 'zombie' || raw === 'stopped') {
      return {
        label: raw.charAt(0).toUpperCase() + raw.slice(1),
        cls: 'state-alert',
        title: `OS reported state: ${proc.state}`,
      };
    }
    if (!raw || raw === 'unknown') {
      if (proc.cpu >= 0.5) {
        return { label: 'Active', cls: 'state-running', title: 'OS reported state: unknown' };
      }
      return { label: 'Idle', cls: 'state-idle', title: 'OS reported state: unknown' };
    }
    return {
      label: raw.charAt(0).toUpperCase() + raw.slice(1),
      cls: 'state-idle',
      title: `OS reported state: ${proc.state}`,
    };
  }

  function syncSliderFill(inputEl) {
    if (!inputEl) return;
    const min = Number(inputEl.min) || 0;
    const max = Number(inputEl.max) || 100;
    const val = Number(inputEl.value) || min;
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    inputEl.style.setProperty('--fill-pct', `${Math.min(100, Math.max(0, pct)).toFixed(1)}%`);
  }

  function showToast(message, type = 'success') {
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    el.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 4200);
  }

  // -------------------------------------------------------------------------
  // Auth State & Safe Fetch Wrapper
  // -------------------------------------------------------------------------

  function setAuthState(token, username) {
    state.authToken = token || '';
    state.adminUser = username || '';
    if (state.authToken) {
      localStorage.setItem(TOKEN_KEY, state.authToken);
      localStorage.setItem(USER_KEY, state.adminUser);
    } else {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
    }
    state.slidersDirty = false;
    renderAuthUI();
  }

  function clearAuthState() {
    setAuthState('', '');
    state.auditLogs = [];
    renderAuditLog();
  }

  async function apiFetch(url, options = {}) {
    const hadToken = Boolean(state.authToken);
    const headers = { ...(options.headers || {}) };

    if (hadToken) {
      headers.Authorization = `Bearer ${state.authToken}`;
    }
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(url, { ...options, headers });
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      data = null;
    }

    // Trigger auto-logout ONLY if a previously stored admin token was rejected
    if (res.status === 401 && url !== '/api/auth/login' && hadToken) {
      clearAuthState();
      showToast('Admin session expired. Please log in again.', 'warning');
      openModal('loginModal');
    }

    if (!res.ok) {
      const err = new Error((data && data.error) || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }

    return data;
  }

  // -------------------------------------------------------------------------
  // Modal Controls
  // -------------------------------------------------------------------------

  function openModal(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    modal.classList.remove('hidden');

    if (modalId === 'killModal') {
      state.isKillModalOpen = true;
      updateLiveDot();
    } else if (modalId === 'loginModal') {
      el.loginError.classList.add('hidden');
      el.loginPassword.value = '';
      setTimeout(() => el.loginPassword.focus(), 40);
    }
  }

  function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    modal.classList.add('hidden');

    if (modalId === 'killModal') {
      state.isKillModalOpen = false;
      state.pendingKill = null;
      el.killError.classList.add('hidden');
      updateLiveDot();
      pollAll();
    }
  }

  // -------------------------------------------------------------------------
  // Rendering: Header, KPI Cards, Chart, Top Consumers, Alerts
  // -------------------------------------------------------------------------

  function updateLiveDot(hasError = false) {
    el.liveDot.classList.remove('paused', 'error');
    if (hasError) {
      el.liveDot.classList.add('error');
      el.liveDot.title = 'Telemetry connection error';
    } else if (state.isKillModalOpen || state.pollIntervalMs === 0) {
      el.liveDot.classList.add('paused');
      el.liveDot.title = state.isKillModalOpen
        ? 'Paused while Kill Confirmation is open'
        : 'Polling paused';
    } else {
      el.liveDot.title = `Live telemetry (${state.pollIntervalMs / 1000}s)`;
    }
  }

  function renderAuthUI() {
    const admin = isAdmin();

    if (admin) {
      el.accessBadge.className = 'badge badge-admin';
      el.accessBadge.innerHTML = `${ICONS.shield}<span class="mono">${escapeHtml(state.adminUser)}</span>`;
      el.authActionBtn.className = 'btn btn-outline';
      el.authActionBtn.innerHTML = `${ICONS.logout}<span>Logout</span>`;
      el.spawnHogBtn.classList.remove('hidden');

      el.thresholdModeTag.textContent = 'Admin Editable';
      el.thresholdModeTag.className = 'badge badge-healthy';
      el.cpuThresholdRange.disabled = false;
      el.memThresholdRange.disabled = false;
      el.saveThresholdsBtn.disabled = false;
      el.thresholdHint.textContent = 'Adjust sliders and click Save to persist thresholds.';

      el.auditGuestPlaceholder.classList.add('hidden');
      el.auditTableWrap.classList.remove('hidden');
      el.exportAuditCsvBtn.classList.remove('hidden');
    } else {
      el.accessBadge.className = 'badge badge-guest';
      el.accessBadge.innerHTML = `${ICONS.lock}<span>Guest</span>`;
      el.authActionBtn.className = 'btn btn-primary';
      el.authActionBtn.innerHTML = `${ICONS.login}<span>Login</span>`;
      el.spawnHogBtn.classList.add('hidden');

      el.thresholdModeTag.textContent = 'Read-Only';
      el.thresholdModeTag.className = 'badge badge-neutral';
      el.cpuThresholdRange.disabled = true;
      el.memThresholdRange.disabled = true;
      el.saveThresholdsBtn.disabled = true;
      el.thresholdHint.textContent = 'Log in as labadmin to edit & persist thresholds.';

      el.auditGuestPlaceholder.classList.remove('hidden');
      el.auditTableWrap.classList.add('hidden');
      el.exportAuditCsvBtn.classList.add('hidden');
    }

    renderProcessTable();
  }

  function renderStorageBadge(mode) {
    state.storageMode = mode === 'firestore' ? 'firestore' : 'local';
    if (state.storageMode === 'firestore') {
      el.storageBadge.className = 'badge badge-storage badge-healthy mono';
      el.storageBadgeText.textContent = 'Cloud: Firestore';
    } else {
      el.storageBadge.className = 'badge badge-storage badge-warning mono';
      el.storageBadgeText.textContent = 'Storage: Local Fallback';
    }
  }

  function renderSystemKPIs(sys) {
    if (!sys) return;

    el.osBadge.textContent = `OS: ${sys.platform}`;
    renderStorageBadge(sys.storageMode);

    // CPU KPI
    const cpuCls = severityClass(sys.cpuPercent, 65, 85);
    el.kpiCpuCores.textContent = `${sys.cpuCores} cores`;
    el.kpiCpuValue.textContent = `${sys.cpuPercent.toFixed(1)}%`;
    el.kpiCpuValue.className = `kpi-value mono ${cpuCls}`;
    el.kpiCpuBar.style.width = `${Math.min(100, Math.max(0, sys.cpuPercent))}%`;
    el.kpiCpuBar.className = `progress-fill ${cpuCls}-grad`;
    el.kpiCpuModel.textContent = sys.cpuModel || 'Host CPU';

    // Memory KPI
    const memCls = severityClass(sys.memPercent, 70, 88);
    el.kpiMemPct.textContent = `${sys.memPercent.toFixed(1)}%`;
    el.kpiMemValue.textContent = `${sys.memUsedGB.toFixed(2)} / ${sys.memTotalGB.toFixed(2)} GB`;
    el.kpiMemValue.className = `kpi-value mono ${memCls === 'healthy' ? 'cyan' : memCls}`;
    el.kpiMemBar.style.width = `${Math.min(100, Math.max(0, sys.memPercent))}%`;
    el.kpiMemBar.className = `progress-fill ${memCls === 'healthy' ? 'cyan' : memCls}-grad`;

    // Processes KPI
    el.kpiProcCount.textContent = String(sys.processCount);
    el.kpiFlaggedBadge.textContent = `${sys.flaggedCount} Flagged`;
    el.kpiFlaggedBadge.className = `badge mono ${
      sys.flaggedCount > 0 ? 'badge-warning' : 'badge-healthy'
    }`;
    const flaggedPct =
      sys.processCount > 0
        ? Math.min(100, Math.max(sys.flaggedCount > 0 ? 12 : 8, (sys.flaggedCount / sys.processCount) * 400))
        : 8;
    el.kpiProcBar.style.width = `${flaggedPct}%`;
    el.kpiProcBar.className = `progress-fill ${sys.flaggedCount > 0 ? 'warning-grad' : 'healthy-grad'}`;

    // Uptime & Health KPI
    el.kpiUptime.textContent = formatUptime(sys.uptimeSeconds);
    el.kpiHostInfo.textContent = `Host: ${sys.hostname} | Server PID: ${sys.serverPid}`;

    let healthText = 'Healthy';
    let healthCls = 'badge-healthy';
    let healthBarCls = 'healthy-grad';
    let healthBarW = 100;
    if (sys.cpuPercent >= 85 || sys.memPercent >= 90) {
      healthText = 'Critical Load';
      healthCls = 'badge-critical';
      healthBarCls = 'critical-grad';
      healthBarW = 35;
    } else if (sys.flaggedCount > 0 || sys.cpuPercent >= 65 || sys.memPercent >= 75) {
      healthText = 'Elevated';
      healthCls = 'badge-warning';
      healthBarCls = 'warning-grad';
      healthBarW = 68;
    }
    el.kpiHealthBadge.textContent = healthText;
    el.kpiHealthBadge.className = `badge ${healthCls}`;
    el.kpiHealthBar.className = `progress-fill ${healthBarCls}`;
    el.kpiHealthBar.style.width = `${healthBarW}%`;

    // Update live chart header pill readouts
    el.legendCpuVal.textContent = `${sys.cpuPercent.toFixed(1)}%`;
    el.legendRamVal.textContent = `${sys.memPercent.toFixed(1)}%`;
  }

  function renderThresholdsUI(settings) {
    if (!settings) return;
    state.settings = {
      cpuThreshold: Number(settings.cpuThreshold) || 40,
      memThreshold: Number(settings.memThreshold) || 500,
    };

    if (!state.slidersDirty) {
      el.cpuThresholdRange.value = String(state.settings.cpuThreshold);
      el.cpuThresholdDisplay.textContent = `${state.settings.cpuThreshold}%`;
      el.memThresholdRange.value = String(state.settings.memThreshold);
      el.memThresholdDisplay.textContent = `${state.settings.memThreshold} MB`;
      syncSliderFill(el.cpuThresholdRange);
      syncSliderFill(el.memThresholdRange);
    }
  }

  function drawChart() {
    const canvas = el.telemetryChart;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const w = rect.width;
    const h = rect.height;
    const padL = 42;
    const padR = 14;
    const padT = 14;
    const padB = 24;
    const plotW = Math.max(10, w - padL - padR);
    const plotH = Math.max(10, h - padT - padB);

    ctx.clearRect(0, 0, w, h);

    // Dashed horizontal gridlines (0% to 100%)
    ctx.font = '11px "Cascadia Code", Consolas, "Courier New", monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (let pct = 0; pct <= 100; pct += 25) {
      const y = padT + plotH - (pct / 100) * plotH;
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = '#64748b';
      ctx.fillText(`${pct}%`, padL - 8, y);
    }

    ctx.textAlign = 'left';
    ctx.fillStyle = '#64748b';
    ctx.fillText('-60 samples', padL, h - 8);
    ctx.textAlign = 'right';
    ctx.fillText('live', w - padR, h - 8);

    const points = state.history;
    if (!points.length) return;

    const stepX = plotW / (MAX_HISTORY_POINTS - 1);
    const startOffset = MAX_HISTORY_POINTS - points.length;

    function buildCoords(key) {
      return points.map((pt, idx) => {
        const val = Math.min(100, Math.max(0, Number(pt[key]) || 0));
        return {
          x: padL + (startOffset + idx) * stepX,
          y: padT + plotH - (val / 100) * plotH,
        };
      });
    }

    function traceSmoothCurve(coords) {
      ctx.moveTo(coords[0].x, coords[0].y);
      for (let i = 0; i < coords.length - 1; i++) {
        const curr = coords[i];
        const next = coords[i + 1];
        const midX = (curr.x + next.x) / 2;
        ctx.bezierCurveTo(midX, curr.y, midX, next.y, next.x, next.y);
      }
    }

    function plotSeries(key, strokeColor, gradTop, gradBottom) {
      const coords = buildCoords(key);
      if (!coords.length) return;

      // Vertical translucent area fill
      if (coords.length > 1) {
        ctx.save();
        ctx.beginPath();
        traceSmoothCurve(coords);
        ctx.lineTo(coords[coords.length - 1].x, padT + plotH);
        ctx.lineTo(coords[0].x, padT + plotH);
        ctx.closePath();

        const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
        grad.addColorStop(0, gradTop);
        grad.addColorStop(1, gradBottom);
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.restore();
      }

      // Smooth stroke line
      ctx.save();
      ctx.beginPath();
      traceSmoothCurve(coords);
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = 2.2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.restore();

      // Glowing endpoint indicator dot
      const last = coords[coords.length - 1];
      ctx.save();
      ctx.shadowColor = strokeColor;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.arc(last.x, last.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = strokeColor;
      ctx.fill();
      ctx.restore();

      ctx.beginPath();
      ctx.arc(last.x, last.y, 1.8, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
    }

    plotSeries('ram', '#38bdf8', 'rgba(56, 189, 248, 0.20)', 'rgba(56, 189, 248, 0.0)');
    plotSeries('cpu', '#00ff88', 'rgba(0, 255, 136, 0.24)', 'rgba(0, 255, 136, 0.0)');
  }

  function renderTopConsumers() {
    const top5 = state.processes
      .slice()
      .sort((a, b) => b.cpu - a.cpu || b.memMB - a.memMB)
      .slice(0, 5);

    if (!top5.length) {
      el.topConsumersList.innerHTML =
        '<div class="empty-state-box">No active OS processes detected yet.</div>';
      return;
    }

    const maxCpu = Math.max(10, ...top5.map((p) => p.cpu));

    el.topConsumersList.innerHTML = top5
      .map((p) => {
        const hogTag = p.isTestHog ? '<span class="badge badge-hog">TEST HOG</span>' : '';
        const barPct = Math.min(100, Math.max(p.cpu > 0 ? 5 : 2, (p.cpu / maxCpu) * 100));
        const meterCls =
          p.isTestHog || p.cpu > state.settings.cpuThreshold * 1.5
            ? 'crit'
            : p.cpu > state.settings.cpuThreshold
            ? 'warn'
            : '';

        return `
          <div class="top-meter-card">
            <div class="top-meter-row">
              <div class="top-name-group">
                <span class="pid-pill mono">PID ${escapeHtml(p.pid)}</span>
                <strong class="truncate" title="${escapeHtml(p.displayName)}">${escapeHtml(p.displayName)}</strong>
                ${hogTag}
              </div>
              <div class="mono" style="flex-shrink:0;font-size:0.75rem">
                <span class="${p.cpu > state.settings.cpuThreshold ? 'warning' : 'healthy'}">${p.cpu.toFixed(1)}%</span>
                <span style="color:var(--text-muted)">&bull;</span>
                <span style="color:var(--accent-cyan)">${p.memMB.toFixed(0)} MB</span>
              </div>
            </div>
            <div class="top-meter-track">
              <div class="top-meter-fill ${meterCls}" style="width:${barPct.toFixed(1)}%"></div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function renderAlertFeed() {
    el.alertCountBadge.textContent = String(state.alerts.length);
    el.alertCountBadge.className = `badge mono ${
      state.alerts.length > 0 ? 'badge-warning' : 'badge-neutral'
    }`;

    if (!state.alerts.length) {
      el.alertFeedList.innerHTML = `
        <div class="empty-state-box">
          <span class="healthy">${ICONS.checkCircle}</span>
          <span>All processes operating within configured thresholds.</span>
        </div>
      `;
      return;
    }

    el.alertFeedList.innerHTML = state.alerts
      .slice(0, 15)
      .map((a) => {
        const isRam = a.reason === 'HIGH_RAM';
        const stripeCls = isRam ? 'alert-ram' : 'alert-cpu';
        return `
          <div class="alert-card ${stripeCls}">
            <div class="alert-card-left">
              <span class="alert-icon">${ICONS.alert}</span>
              <div style="min-width:0">
                <div class="truncate">
                  <strong class="mono">${escapeHtml(a.reason)}</strong>
                  <span style="color:var(--text-secondary)">PID ${escapeHtml(a.pid)} &bull; ${escapeHtml(a.name)}</span>
                </div>
                <div class="mono" style="font-size:0.71rem;color:var(--text-muted);margin-top:2px">${escapeHtml(a.detail)}</div>
              </div>
            </div>
            <span class="alert-time-badge mono">${escapeHtml(formatShortTime(a.timestamp))}</span>
          </div>
        `;
      })
      .join('');
  }

  // -------------------------------------------------------------------------
  // Process Table: Filtering, Sorting & Rendering
  // -------------------------------------------------------------------------

  function isProcessFlagged(proc) {
    return (
      proc.cpu > state.settings.cpuThreshold ||
      proc.memMB > state.settings.memThreshold ||
      String(proc.state || '').toLowerCase() === 'zombie'
    );
  }

  function getFilteredSortedProcesses() {
    const query = state.searchQuery.trim().toLowerCase();
    const { cpuThreshold, memThreshold } = state.settings;

    const filtered = state.processes.filter((p) => {
      if (state.activeFilter === 'high_cpu' && p.cpu <= cpuThreshold) return false;
      if (state.activeFilter === 'high_ram' && p.memMB <= memThreshold) return false;
      if (state.activeFilter === 'flagged' && !isProcessFlagged(p)) return false;

      if (!query) return true;
      return (
        String(p.pid).includes(query) ||
        p.name.toLowerCase().includes(query) ||
        p.displayName.toLowerCase().includes(query) ||
        p.params.toLowerCase().includes(query) ||
        p.command.toLowerCase().includes(query)
      );
    });

    const dir = state.sortDir === 'asc' ? 1 : -1;
    const key = state.sortBy;

    filtered.sort((a, b) => {
      if (key === 'name' || key === 'state') {
        const av = String(key === 'name' ? a.displayName : formatProcessState(a).label).toLowerCase();
        const bv = String(key === 'name' ? b.displayName : formatProcessState(b).label).toLowerCase();
        return av.localeCompare(bv) * dir;
      }
      return ((Number(a[key]) || 0) - (Number(b[key]) || 0)) * dir;
    });

    return filtered;
  }

  function renderProcessTable() {
    const rows = getFilteredSortedProcesses();
    const admin = isAdmin();
    const { cpuThreshold, memThreshold } = state.settings;

    if (!rows.length) {
      el.processTableBody.innerHTML =
        '<tr><td colspan="7" class="empty-state-cell">No matching processes found for current filter/query.</td></tr>';
      return;
    }

    el.processTableBody.innerHTML = rows
      .map((p) => {
        const flagged = isProcessFlagged(p);
        const critical =
          p.cpu > cpuThreshold * 1.5 ||
          p.memMB > memThreshold * 1.5 ||
          p.isTestHog;

        const rowClass = critical
          ? 'process-row row-critical'
          : flagged
          ? 'process-row row-flagged'
          : 'process-row';

        const stateInfo = formatProcessState(p);
        const statePillHtml = `<span class="state-pill ${stateInfo.cls}" title="${escapeHtml(
          stateInfo.title
        )}"><span class="state-dot"></span>${escapeHtml(stateInfo.label)}</span>`;

        const hogBadge = p.isTestHog ? '<span class="badge-hog mono">TEST HOG</span>' : '';

        // Inline micro usage bars
        const cpuWidth = Math.min(100, p.cpu > 0 ? Math.max(4, p.cpu) : 0);
        const cpuTier =
          p.cpu > cpuThreshold * 1.5 ? 'critical' : p.cpu > cpuThreshold ? 'warning' : 'healthy';

        const memScaleMax = Math.max(512, memThreshold * 1.5);
        const memWidth = Math.min(100, p.memMB > 0 ? Math.max(4, (p.memMB / memScaleMax) * 100) : 0);
        const memTier =
          p.memMB > memThreshold * 1.5 ? 'critical' : p.memMB > memThreshold ? 'warning' : 'cyan';

        let actionHtml = '';
        if (p.isProtected) {
          actionHtml = `<span class="pill-protected" title="Protected OS or dashboard process">${ICONS.shield}Protected</span>`;
        } else if (!admin) {
          actionHtml = `<span class="pill-locked" title="Log in as labadmin to terminate">${ICONS.lock}Locked</span>`;
        } else {
          actionHtml = `<button class="btn btn-kill kill-trigger-btn" type="button" data-pid="${escapeHtml(
            p.pid
          )}">Terminate</button>`;
        }

        const cpuTextCls = cpuTier === 'healthy' ? '' : cpuTier;
        const memTextCls = memTier === 'cyan' ? '' : memTier;

        return `
          <tr class="${rowClass}" data-pid="${escapeHtml(p.pid)}">
            <td class="mono">${escapeHtml(p.pid)}</td>
            <td class="mono" style="color:var(--text-secondary)">${escapeHtml(p.ppid)}</td>
            <td>
              <div class="proc-name-cell">
                <span class="truncate" title="${escapeHtml(p.displayName)}">${escapeHtml(p.displayName)}</span>
                ${hogBadge}
              </div>
            </td>
            <td>${statePillHtml}</td>
            <td class="mono">
              <div class="metric-cell">
                <span class="metric-val ${cpuTextCls}">${p.cpu.toFixed(2)}%</span>
                <div class="micro-bar" title="CPU: ${p.cpu.toFixed(2)}%">
                  <div class="micro-fill ${cpuTier}" style="width:${cpuWidth.toFixed(1)}%"></div>
                </div>
              </div>
            </td>
            <td class="mono">
              <div class="metric-cell">
                <span class="metric-mem-val ${memTextCls}">${p.memMB.toFixed(1)} MB <span style="color:var(--text-muted)">(${p.memPercent.toFixed(1)}%)</span></span>
                <div class="micro-bar" title="RAM: ${p.memMB.toFixed(1)} MB (${p.memPercent.toFixed(2)}%)">
                  <div class="micro-fill ${memTier}" style="width:${memWidth.toFixed(1)}%"></div>
                </div>
              </div>
            </td>
            <td>${actionHtml}</td>
          </tr>
        `;
      })
      .join('');
  }

  function renderAuditLog() {
    if (!isAdmin()) return;

    if (!state.auditLogs.length) {
      el.auditTableBody.innerHTML = `
        <tr>
          <td colspan="7" class="empty-state-cell">
            <div style="display:flex;flex-direction:column;align-items:center;gap:8px;padding:10px 0">
              <div class="empty-icon-circle">${ICONS.clock}</div>
              <div class="empty-title">No Termination Events Recorded</div>
              <div class="empty-subtext">Terminate a process or test the guardrail to populate the audit trail.</div>
            </div>
          </td>
        </tr>
      `;
      return;
    }

    el.auditTableBody.innerHTML = state.auditLogs
      .map((entry) => {
        const resCls =
          entry.result === 'success'
            ? 'badge-healthy'
            : entry.result === 'blocked'
            ? 'badge-warning'
            : 'badge-critical';

        return `
          <tr>
            <td class="mono">${escapeHtml(formatShortTime(entry.timestamp))}</td>
            <td class="mono">${escapeHtml(entry.admin)}</td>
            <td class="mono">${escapeHtml(entry.pid)}</td>
            <td class="mono">${escapeHtml(entry.name)}</td>
            <td class="mono">${escapeHtml(entry.mode)}</td>
            <td><span class="badge ${resCls}">${escapeHtml(String(entry.result || '').toUpperCase())}</span></td>
            <td class="detail-cell" title="${escapeHtml(entry.detail)}">${escapeHtml(entry.detail)}</td>
          </tr>
        `;
      })
      .join('');
  }

  function openPcbInspector(pid) {
    const proc = state.processes.find((p) => p.pid === pid);
    if (!proc) return;

    const tags = [];
    if (proc.isTestHog) tags.push('TEST HOG (Forked Child)');
    if (proc.isProtected) tags.push('Protected OS/Dashboard Process');
    if (isProcessFlagged(proc)) tags.push('Flagged Resource Hog');
    const classification = tags.length ? tags.join(' • ') : 'Normal User/System Process';

    const stateInfo = formatProcessState(proc);
    const stateBadgeHtml = `<span class="state-pill ${stateInfo.cls}" title="${escapeHtml(
      stateInfo.title
    )}"><span class="state-dot"></span>${escapeHtml(stateInfo.label)}</span>`;

    const simpleFields = [
      { key: 'Process ID (PID)', val: proc.pid },
      { key: 'Parent PID (PPID)', val: proc.ppid },
      { key: 'Process Name', val: proc.displayName },
      { key: 'Scheduler State', html: stateBadgeHtml },
      { key: 'CPU Accounting', val: `${proc.cpu.toFixed(2)}%` },
      { key: 'Memory Usage', val: `${proc.memMB.toFixed(1)} MB (${proc.memPercent.toFixed(2)}%)` },
      { key: 'Physical RAM (RSS)', val: `${proc.memRssKB.toLocaleString()} KB` },
      { key: 'Virtual Memory (VSZ)', val: `${proc.memVszKB.toLocaleString()} KB` },
      { key: 'Start Time', val: proc.started || 'Not reported by OS' },
      { key: 'Classification', val: classification },
    ];

    const execPath = proc.path || 'Not exposed (elevated or kernel process)';
    const fullCmd = [proc.command, proc.params].filter(Boolean).join(' ') || proc.name;

    el.pcbDetailsGrid.innerHTML =
      simpleFields
        .map(
          (f) => `
          <div class="pcb-cell">
            <div class="pcb-key">${escapeHtml(f.key)}</div>
            <div class="pcb-val mono">${f.html ? f.html : escapeHtml(f.val)}</div>
          </div>
        `
        )
        .join('') +
      `
        <div class="pcb-cell pcb-cell-wide">
          <div class="pcb-key">Executable Path</div>
          <div class="pcb-code-well mono">${escapeHtml(execPath)}</div>
        </div>
        <div class="pcb-cell pcb-cell-wide">
          <div class="pcb-key">Command &amp; Arguments</div>
          <div class="pcb-code-well mono">${escapeHtml(fullCmd)}</div>
        </div>
      `;

    openModal('pcbModal');
  }

  function syncKillConfirmButtonLabel() {
    const selected = document.querySelector('input[name="killMode"]:checked');
    const mode = selected ? selected.value : 'graceful';
    el.confirmKillBtn.textContent =
      mode === 'force' ? 'Execute Force Kill' : 'Execute Graceful Terminate';
  }

  function openKillConfirmation(pid) {
    const proc = state.processes.find((p) => p.pid === pid);
    if (!proc) return;

    state.pendingKill = proc;
    el.killTargetPid.textContent = String(proc.pid);
    el.killTargetName.textContent = proc.displayName;
    el.killError.classList.add('hidden');

    const gracefulRadio = document.querySelector('input[name="killMode"][value="graceful"]');
    if (gracefulRadio) gracefulRadio.checked = true;
    syncKillConfirmButtonLabel();

    openModal('killModal');
  }

  // -------------------------------------------------------------------------
  // Polling & Server Actions
  // -------------------------------------------------------------------------

  async function pollAll() {
    if (state.isFetching || state.isKillModalOpen) return;
    state.isFetching = true;

    try {
      const requests = [
        apiFetch('/api/system'),
        apiFetch('/api/processes'),
        apiFetch('/api/settings'),
        apiFetch('/api/alerts'),
      ];
      if (isAdmin()) {
        requests.push(apiFetch('/api/audit'));
      }

      const [sys, procs, settings, alerts, audit] = await Promise.all(requests);

      state.system = sys;
      state.processes = Array.isArray(procs) ? procs : [];
      state.alerts = Array.isArray(alerts) ? alerts : [];
      if (Array.isArray(audit)) {
        state.auditLogs = audit;
      }

      state.history.push({ cpu: sys.cpuPercent, ram: sys.memPercent });
      if (state.history.length > MAX_HISTORY_POINTS) {
        state.history.shift();
      }

      renderSystemKPIs(sys);
      renderThresholdsUI(settings);
      drawChart();
      renderTopConsumers();
      renderAlertFeed();
      renderProcessTable();
      renderAuditLog();
      updateLiveDot(false);
    } catch (err) {
      updateLiveDot(true);
      console.error('[Telemetry Poll Error]', err);
    } finally {
      state.isFetching = false;
    }
  }

  function resetPollTimer() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
    updateLiveDot();
    if (state.pollIntervalMs > 0) {
      state.pollTimer = setInterval(pollAll, state.pollIntervalMs);
    }
  }

  async function handleLoginSubmit(event) {
    event.preventDefault();
    el.loginError.classList.add('hidden');
    el.loginSubmitBtn.disabled = true;

    try {
      const username = el.loginUsername.value.trim();
      const password = el.loginPassword.value;
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });

      setAuthState(res.token, res.username);
      closeModal('loginModal');
      showToast(`Authenticated as ${res.username}`, 'success');
      await pollAll();
    } catch (err) {
      el.loginError.textContent = err.message || 'Authentication failed';
      el.loginError.classList.remove('hidden');
    } finally {
      el.loginSubmitBtn.disabled = false;
    }
  }

  async function handleLogout() {
    try {
      if (state.authToken) {
        await apiFetch('/api/auth/logout', { method: 'POST' });
      }
    } catch (_) {
      // Ignore logout transport errors
    } finally {
      clearAuthState();
      showToast('Logged out (Guest Read-Only mode)', 'warning');
    }
  }

  async function handleConfirmKill() {
    if (!state.pendingKill) return;
    const pid = state.pendingKill.pid;
    const modeInput = document.querySelector('input[name="killMode"]:checked');
    const mode = modeInput ? modeInput.value : 'graceful';

    el.confirmKillBtn.disabled = true;
    el.killError.classList.add('hidden');

    try {
      const result = await apiFetch(`/api/processes/${pid}/terminate`, {
        method: 'POST',
        body: JSON.stringify({ mode }),
      });
      showToast(result.message || `Terminated PID ${pid}`, 'success');
      closeModal('killModal');
    } catch (err) {
      el.killError.textContent = err.message || 'Termination failed';
      el.killError.classList.remove('hidden');
      showToast(err.message || 'Termination failed', 'error');
      if (isAdmin()) {
        apiFetch('/api/audit')
          .then((logs) => {
            state.auditLogs = Array.isArray(logs) ? logs : [];
            renderAuditLog();
          })
          .catch(() => {});
      }
    } finally {
      el.confirmKillBtn.disabled = false;
    }
  }

  async function handleSpawnHog() {
    el.spawnHogBtn.disabled = true;
    try {
      const res = await apiFetch('/api/demo/spawn-hog', { method: 'POST' });
      showToast(res.message || `Spawned Test Hog PID ${res.pid}`, 'warning');
      await pollAll();
    } catch (err) {
      showToast(err.message || 'Failed to spawn test hog', 'error');
    } finally {
      el.spawnHogBtn.disabled = false;
    }
  }

  async function handleSaveThresholds() {
    const cpuThreshold = Number(el.cpuThresholdRange.value);
    const memThreshold = Number(el.memThresholdRange.value);
    el.saveThresholdsBtn.disabled = true;

    try {
      const saved = await apiFetch('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ cpuThreshold, memThreshold }),
      });
      state.slidersDirty = false;
      renderThresholdsUI(saved);
      showToast(`Thresholds saved (CPU > ${saved.cpuThreshold}%, RAM > ${saved.memThreshold} MB)`, 'success');
      await pollAll();
    } catch (err) {
      showToast(err.message || 'Failed to save thresholds', 'error');
    } finally {
      el.saveThresholdsBtn.disabled = !isAdmin();
    }
  }

  // -------------------------------------------------------------------------
  // Event Binding
  // -------------------------------------------------------------------------

  function bindEvents() {
    el.pollSegmented.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        el.pollSegmented.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.pollIntervalMs = Number(btn.dataset.interval) || 0;
        resetPollTimer();
        if (state.pollIntervalMs > 0) pollAll();
      });
    });

    el.authActionBtn.addEventListener('click', () => {
      if (isAdmin()) handleLogout();
      else openModal('loginModal');
    });

    el.auditLoginPromptBtn.addEventListener('click', () => openModal('loginModal'));
    el.spawnHogBtn.addEventListener('click', handleSpawnHog);
    el.loginForm.addEventListener('submit', handleLoginSubmit);
    el.confirmKillBtn.addEventListener('click', handleConfirmKill);
    el.saveThresholdsBtn.addEventListener('click', handleSaveThresholds);

    document.querySelectorAll('input[name="killMode"]').forEach((radio) => {
      radio.addEventListener('change', syncKillConfirmButtonLabel);
    });

    el.cpuThresholdRange.addEventListener('input', () => {
      state.slidersDirty = true;
      el.cpuThresholdDisplay.textContent = `${el.cpuThresholdRange.value}%`;
      syncSliderFill(el.cpuThresholdRange);
    });

    el.memThresholdRange.addEventListener('input', () => {
      state.slidersDirty = true;
      el.memThresholdDisplay.textContent = `${el.memThresholdRange.value} MB`;
      syncSliderFill(el.memThresholdRange);
    });

    el.searchInput.addEventListener('input', () => {
      state.searchQuery = el.searchInput.value;
      renderProcessTable();
    });

    document.querySelectorAll('.filter-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.filter-tab').forEach((t) => t.classList.remove('active'));
        btn.classList.add('active');
        state.activeFilter = btn.dataset.filter || 'all';
        renderProcessTable();
      });
    });

    el.processTable.querySelectorAll('th.sortable').forEach((th) => {
      th.addEventListener('click', () => {
        const key = th.dataset.sort;
        if (!key) return;
        if (state.sortBy === key) {
          state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          state.sortBy = key;
          state.sortDir = key === 'name' || key === 'state' ? 'asc' : 'desc';
        }
        el.processTable
          .querySelectorAll('th.sortable')
          .forEach((h) => h.classList.remove('sort-asc', 'sort-desc'));
        th.classList.add(state.sortDir === 'asc' ? 'sort-asc' : 'sort-desc');
        renderProcessTable();
      });
    });

    el.processTableBody.addEventListener('click', (event) => {
      const killBtn = event.target.closest('.kill-trigger-btn');
      if (killBtn) {
        event.stopPropagation();
        const pid = Number(killBtn.dataset.pid);
        if (Number.isFinite(pid)) openKillConfirmation(pid);
        return;
      }

      const row = event.target.closest('tr.process-row');
      if (row) {
        const pid = Number(row.dataset.pid);
        if (Number.isFinite(pid)) openPcbInspector(pid);
      }
    });

    el.exportProcCsvBtn.addEventListener('click', () => {
      const rows = getFilteredSortedProcesses();
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      downloadCsv(
        `process_snapshot_${stamp}.csv`,
        ['PID', 'PPID', 'Process Name', 'State', 'CPU %', 'Memory MB', 'Memory %', 'Protected', 'Test Hog', 'Command'],
        rows.map((p) => [
          p.pid,
          p.ppid,
          p.displayName,
          p.state,
          p.cpu.toFixed(2),
          p.memMB.toFixed(1),
          p.memPercent.toFixed(2),
          p.isProtected ? 'Yes' : 'No',
          p.isTestHog ? 'Yes' : 'No',
          p.command,
        ])
      );
      showToast('Process snapshot exported to CSV', 'success');
    });

    el.exportAuditCsvBtn.addEventListener('click', () => {
      if (!isAdmin()) return;
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      downloadCsv(
        `termination_audit_${stamp}.csv`,
        ['Timestamp', 'Hostname', 'Admin', 'PID', 'Process Name', 'Mode', 'Result', 'Detail'],
        state.auditLogs.map((a) => [
          a.timestamp,
          a.hostname,
          a.admin,
          a.pid,
          a.name,
          a.mode,
          a.result,
          a.detail,
        ])
      );
      showToast('Audit log exported to CSV', 'success');
    });

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });

    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (event) => {
        if (event.target === backdrop) closeModal(backdrop.id);
      });
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        ['loginModal', 'killModal', 'pcbModal'].forEach((id) => {
          const modal = document.getElementById(id);
          if (modal && !modal.classList.contains('hidden')) closeModal(id);
        });
      }
    });

    window.addEventListener('resize', drawChart);
  }

  // -------------------------------------------------------------------------
  // Initialize
  // -------------------------------------------------------------------------

  syncSliderFill(el.cpuThresholdRange);
  syncSliderFill(el.memThresholdRange);
  bindEvents();
  renderAuthUI();
  resetPollTimer();
  pollAll();
})();
