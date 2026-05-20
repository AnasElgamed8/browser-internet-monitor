// NetPulse v2 — Background Script
// Traffic monitoring, data plan, alarms, notifications, local/internet classification

'use strict';

// ============================================================
// Constants & Config
// ============================================================

const ALARM_CONFIG = {
  SAVE_TRAFFIC: { name: 'save-traffic', periodInMinutes: 5 },
  CHECK_DATA_PLAN: { name: 'check-data-plan', periodInMinutes: 30 },
  CLEANUP: { name: 'cleanup-old-data', periodInMinutes: 60 },
  MONTHLY_RESET: { name: 'monthly-reset', periodInMinutes: 60 }
};

const LOCAL_DOMAIN_SUFFIXES = [
  '.localhost', '.local', '.lan', '.home',
  '.internal', '.intranet', '.home.arpa'
];

// ============================================================
// Local vs Internet Classifier
// ============================================================

function isPrivateIPv4(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4) return false;
  if (p[0] === 10) return true;
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
  if (p[0] === 192 && p[1] === 168) return true;
  if (p[0] === 127) return true;
  if (p[0] === 169 && p[1] === 254) return true;
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
  return false;
}

function isPrivateIPv6(ip) {
  const h = ip.toLowerCase();
  if (h === '::1') return true;
  if (h.startsWith('fc') || h.startsWith('fd')) return true;
  if (h.startsWith('fe80:')) return true;
  return false;
}

function classifyHost(hostname) {
  if (!hostname) return 'internet';
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();

  if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return 'local';

  for (const suffix of LOCAL_DOMAIN_SUFFIXES) {
    if (h.endsWith(suffix)) return 'local';
  }

  const ipv4Re = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
  if (ipv4Re.test(h)) return isPrivateIPv4(h) ? 'local' : 'internet';

  if (h.includes(':')) return isPrivateIPv6(h) ? 'local' : 'internet';

  return 'internet';
}

// ============================================================
// Time Helpers
// ============================================================

function getTodayKey() {
  return new Date().toISOString().slice(0, 10);
}

function getWeekKey(date = new Date()) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const w1 = new Date(d.getFullYear(), 0, 4);
  const wn = 1 + Math.round(((d - w1) / 86400000 - 3 + ((w1.getDay() + 6) % 7)) / 7);
  return `${d.getFullYear()}-W${String(wn).padStart(2, '0')}`;
}

function getMonthKey(date = new Date()) {
  return date.toISOString().slice(0, 7);
}

function getMonthStart() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1).getTime();
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + units[i];
}

function daysLeftInMonth() {
  const now = new Date();
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  return last.getDate() - now.getDate();
}

// ============================================================
// In-Memory State
// ============================================================

let trafficData = {};   // { domain: { totalBytes, uploadBytes, requests, firstSeen, lastSeen, classification, daily, weekly, monthly } }
let trafficSummary = {
  internet: { bytes: 0, uploadBytes: 0, requests: 0, domains: new Set() },
  local: { bytes: 0, uploadBytes: 0, requests: 0, domains: new Set() }
};
let dataPlan = null;
let settings = { monthlyCapGB: 0, showLocal: true };
let pendingSave = false;

// ============================================================
// Storage
// ============================================================

async function loadState() {
  const stored = await browser.storage.local.get(['trafficData', 'dataPlan', 'settings']);
  if (stored.trafficData) {
    trafficData = stored.trafficData;
    // Rebuild summary from loaded data
    rebuildSummary();
  }
  if (stored.dataPlan) {
    dataPlan = stored.dataPlan;
  } else {
    dataPlan = {
      enabled: false,
      monthlyCapGB: 0,
      currentUsageBytes: 0,
      uploadBytes: 0,
      monthStart: getMonthStart(),
      lastNotified: { at80: false, at100: false }
    };
  }
  if (stored.settings) {
    settings = { ...settings, ...stored.settings };
  }
}

function rebuildSummary() {
  trafficSummary = {
    internet: { bytes: 0, uploadBytes: 0, requests: 0, domains: new Set() },
    local: { bytes: 0, uploadBytes: 0, requests: 0, domains: new Set() }
  };
  for (const [domain, d] of Object.entries(trafficData)) {
    const cls = d.classification || 'internet';
    trafficSummary[cls].bytes += d.totalBytes;
    trafficSummary[cls].uploadBytes += d.uploadBytes || 0;
    trafficSummary[cls].requests += d.requests;
    trafficSummary[cls].domains.add(domain);
  }
}

async function saveTrafficData() {
  await browser.storage.local.set({
    trafficData,
    dataPlan,
    settings
  });
  pendingSave = false;
}

// ============================================================
// Traffic Recording
// ============================================================

function recordTraffic(domain, bytes, direction) {
  if (!trafficData[domain]) {
    trafficData[domain] = {
      totalBytes: 0,
      uploadBytes: 0,
      requests: 0,
      firstSeen: Date.now(),
      lastSeen: Date.now(),
      classification: classifyHost(domain),
      daily: {},
      weekly: {},
      monthly: {}
    };
  }

  const d = trafficData[domain];
  d.requests++;
  d.lastSeen = Date.now();

  if (direction === 'upload') {
    d.uploadBytes += bytes;
  } else {
    d.totalBytes += bytes;
  }

  const today = getTodayKey();
  const week = getWeekKey();
  const month = getMonthKey();

  if (!d.daily[today]) d.daily[today] = { bytes: 0, uploadBytes: 0, requests: 0 };
  if (!d.weekly[week]) d.weekly[week] = { bytes: 0, uploadBytes: 0, requests: 0 };
  if (!d.monthly[month]) d.monthly[month] = { bytes: 0, uploadBytes: 0, requests: 0 };

  const bucket = direction === 'upload' ? 'uploadBytes' : 'bytes';
  d.daily[today][bucket] += bytes;
  d.daily[today].requests++;
  d.weekly[week][bucket] += bytes;
  d.weekly[week].requests++;
  d.monthly[month][bucket] += bytes;
  d.monthly[month].requests++;

  // Update summary
  const cls = d.classification;
  trafficSummary[cls].requests++;
  trafficSummary[cls].domains.add(domain);
  if (direction === 'upload') {
    trafficSummary[cls].uploadBytes += bytes;
  } else {
    trafficSummary[cls].bytes += bytes;
  }

  // Update data plan
  if (dataPlan && dataPlan.enabled && direction !== 'upload') {
    dataPlan.currentUsageBytes += bytes;
  }

  pendingSave = true;
}

// ============================================================
// webRequest Listeners
// ============================================================

// Track response sizes via filterResponseData
const activeFilters = new Map();

browser.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.tabId < 0) return; // ignore non-tab requests
    try {
      const url = new URL(details.url);
      const domain = url.hostname || url.origin;

      // Track download bytes with filter
      const filter = browser.webRequest.filterResponseData(details.requestId);
      const decoder = new TextDecoder('utf-8');
      let totalBytes = 0;

      filter.ondata = (event) => {
        const chunk = event.data;
        // Calculate byte size
        if (chunk instanceof ArrayBuffer) {
          totalBytes += chunk.byteLength;
        } else if (typeof chunk === 'string') {
          totalBytes += new TextEncoder().encode(chunk).length;
        }
        filter.write(chunk);
      };

      filter.onstop = () => {
        filter.disconnect();
        if (totalBytes > 0) {
          recordTraffic(domain, totalBytes, 'download');
        }
      };

      filter.onerror = () => {
        try { filter.disconnect(); } catch (e) { /* ignore */ }
      };
    } catch (e) {
      // Some URLs can't be parsed — skip
    }
  },
  { urls: ['<all_urls>'] }
);

// Track upload bytes via Content-Length header
browser.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    if (details.tabId < 0) return;
    try {
      const url = new URL(details.url);
      const domain = url.hostname || url.origin;
      const clHeader = details.requestHeaders?.find(
        h => h.name.toLowerCase() === 'content-length'
      );
      if (clHeader) {
        const bytes = parseInt(clHeader.value, 10);
        if (bytes > 0) {
          recordTraffic(domain, bytes, 'upload');
        }
      }
    } catch (e) { /* ignore */ }
  },
  { urls: ['<all_urls>'] },
  ['requestHeaders']
);

// ============================================================
// Data Plan Notifications
// ============================================================

async function checkDataPlanNotifications() {
  if (!dataPlan || !dataPlan.enabled || dataPlan.monthlyCapGB <= 0) return;

  const capBytes = dataPlan.monthlyCapGB * 1024 * 1024 * 1024;
  const pct = (dataPlan.currentUsageBytes / capBytes) * 100;

  if (pct >= 80 && !dataPlan.lastNotified.at80) {
    try {
      await browser.notifications.create('data-cap-warning', {
        type: 'basic',
        iconUrl: 'icons/icon-96.svg',
        title: '⚠ Data Usage Warning',
        message: `You've used ${pct.toFixed(1)}% of your ${dataPlan.monthlyCapGB} GB monthly cap (${formatBytes(dataPlan.currentUsageBytes)} used).`,
        priority: 2
      });
    } catch (e) { /* notifications may not be available */ }
    dataPlan.lastNotified.at80 = true;
    pendingSave = true;
  }

  if (pct >= 100 && !dataPlan.lastNotified.at100) {
    try {
      await browser.notifications.create('data-cap-exceeded', {
        type: 'basic',
        iconUrl: 'icons/icon-96.svg',
        title: '🚨 Data Cap Exceeded!',
        message: `You've exceeded your ${dataPlan.monthlyCapGB} GB monthly cap! Used ${formatBytes(dataPlan.currentUsageBytes)}.`,
        priority: 2
      });
    } catch (e) { /* ignore */ }
    dataPlan.lastNotified.at100 = true;
    pendingSave = true;
  }
}

browser.notifications.onClicked.addListener((id) => {
  if (id === 'data-cap-warning' || id === 'data-cap-exceeded') {
    browser.notifications.clear(id);
  }
});

// ============================================================
// Monthly Reset
// ============================================================

async function resetMonthlyData() {
  if (!dataPlan) return;
  const currentMonthStart = getMonthStart();

  if (dataPlan.monthStart < currentMonthStart) {
    // Archive
    const history = (await browser.storage.local.get('monthlyHistory')).monthlyHistory || [];
    history.push({
      month: new Date(dataPlan.monthStart).toISOString().slice(0, 7),
      totalBytes: dataPlan.currentUsageBytes,
      uploadBytes: dataPlan.uploadBytes || 0
    });
    if (history.length > 12) history.splice(0, history.length - 12);

    dataPlan.currentUsageBytes = 0;
    dataPlan.uploadBytes = 0;
    dataPlan.monthStart = currentMonthStart;
    dataPlan.lastNotified = { at80: false, at100: false };

    await browser.storage.local.set({ dataPlan, monthlyHistory: history });
  }
}

// ============================================================
// Data Cleanup
// ============================================================

function cleanupOldData() {
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const cutoffStr = sevenDaysAgo.toISOString().slice(0, 10);

  for (const domain of Object.keys(trafficData)) {
    const d = trafficData[domain];
    for (const key of Object.keys(d.daily)) {
      if (key < cutoffStr) delete d.daily[key];
    }
    if (Object.keys(d.weekly).length > 4) {
      Object.keys(d.weekly).sort().slice(0, -4).forEach(k => delete d.weekly[k]);
    }
    if (Object.keys(d.monthly).length > 3) {
      Object.keys(d.monthly).sort().slice(0, -3).forEach(k => delete d.monthly[k]);
    }
  }
}

// ============================================================
// Alarms
// ============================================================

async function initAlarms() {
  for (const [, config] of Object.entries(ALARM_CONFIG)) {
    const existing = await browser.alarms.get(config.name);
    if (!existing) {
      await browser.alarms.create(config.name, { periodInMinutes: config.periodInMinutes });
    }
  }
}

browser.alarms.onAlarm.addListener(async (alarm) => {
  const handlers = {
    'save-traffic': async () => { if (pendingSave) await saveTrafficData(); },
    'check-data-plan': checkDataPlanNotifications,
    'cleanup-old-data': () => { cleanupOldData(); },
    'monthly-reset': resetMonthlyData
  };
  const handler = handlers[alarm.name];
  if (handler) {
    try { await handler(); } catch (e) { console.error(`Alarm error (${alarm.name}):`, e); }
  }
});

// ============================================================
// Message Handler (popup <-> background)
// ============================================================

browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'getTrafficData') {
    const period = msg.period || 'all';
    const showLocal = msg.showLocal !== false;

    // Filter by period
    const filtered = {};
    for (const [domain, d] of Object.entries(trafficData)) {
      let bytes = 0, uploadBytes = 0, requests = 0;

      switch (period) {
        case 'today': {
          const b = d.daily[getTodayKey()];
          bytes = b?.bytes || 0; uploadBytes = b?.uploadBytes || 0; requests = b?.requests || 0; break;
        }
        case 'week': {
          const b = d.weekly[getWeekKey()];
          bytes = b?.bytes || 0; uploadBytes = b?.uploadBytes || 0; requests = b?.requests || 0; break;
        }
        case 'month': {
          const b = d.monthly[getMonthKey()];
          bytes = b?.bytes || 0; uploadBytes = b?.uploadBytes || 0; requests = b?.requests || 0; break;
        }
        default:
          bytes = d.totalBytes; uploadBytes = d.uploadBytes || 0; requests = d.requests;
      }

      if (bytes === 0 && uploadBytes === 0) continue;
      if (!showLocal && d.classification === 'local') continue;

      filtered[domain] = {
        bytes, uploadBytes, requests,
        classification: d.classification,
        lastSeen: d.lastSeen
      };
    }

    // Summary
    let totalBytes = 0, totalUpload = 0, totalRequests = 0;
    const internetBytes = { dl: 0, ul: 0 };
    const localBytes = { dl: 0, ul: 0 };

    for (const [, d] of Object.entries(filtered)) {
      totalBytes += d.bytes;
      totalUpload += d.uploadBytes;
      totalRequests += d.requests;
      if (d.classification === 'local') {
        localBytes.dl += d.bytes; localBytes.ul += d.uploadBytes;
      } else {
        internetBytes.dl += d.bytes; internetBytes.ul += d.uploadBytes;
      }
    }

    return Promise.resolve({
      trafficData: filtered,
      summary: {
        totalBytes,
        totalUpload,
        totalRequests,
        domainCount: Object.keys(filtered).length,
        internet: internetBytes,
        local: localBytes
      },
      dataPlan: dataPlan,
      settings
    });
  }

  if (msg.action === 'updateSettings') {
    settings = { ...settings, ...msg.settings };
    if (msg.settings.monthlyCapGB !== undefined) {
      dataPlan.enabled = msg.settings.monthlyCapGB > 0;
      dataPlan.monthlyCapGB = msg.settings.monthlyCapGB;
    }
    pendingSave = true;
    saveTrafficData();
    return Promise.resolve({ ok: true });
  }

  if (msg.action === 'resetStats') {
    trafficData = {};
    rebuildSummary();
    dataPlan.currentUsageBytes = 0;
    dataPlan.uploadBytes = 0;
    dataPlan.lastNotified = { at80: false, at100: false };
    pendingSave = true;
    saveTrafficData();
    return Promise.resolve({ ok: true });
  }

  if (msg.action === 'getSettings') {
    return Promise.resolve({ settings, dataPlan });
  }
});

// ============================================================
// Startup
// ============================================================

(async function init() {
  await loadState();
  await initAlarms();
  console.log('NetPulse v2 initialized');
})();
