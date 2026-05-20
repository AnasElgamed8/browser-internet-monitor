/**
 * NetPulse — Background Script
 * 
 * Monitors all network traffic using the webRequest API.
 * Tracks per-domain: request count, bytes received, bytes sent, time spent.
 * Persists data to storage.local every 30 seconds and on important events.
 * 
 * Firefox MV3 note: background scripts run in extension context (not service workers).
 * Firefox retains webRequest blocking in MV3 — unlike Chrome.
 */

'use strict';

// ─── Constants ───────────────────────────────────────────────────────────────

const STORAGE_KEY = 'trafficData';
const SAVE_INTERVAL_MS = 30_000;        // 30s periodic save
const SESSION_TIMEOUT_MS = 30 * 60_000; // 30 min = new session per domain
const MAX_DOMAIN_ENTRIES = 500;         // cap to prevent unbounded growth
const PRUNE_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// ─── In-Memory State ─────────────────────────────────────────────────────────

/**
 * trafficData schema:
 * {
 *   [domain: string]: {
 *     requests: number,
 *     bytesReceived: number,
 *     bytesSent: number,
 *     firstSeen: number (epoch ms),
 *     lastSeen: number (epoch ms),
 *     sessions: Array<{ start: number, end: number }>,
 *     byType: { [requestType: string]: number }
 *   }
 * }
 */
let trafficData = {};

/** Track which tab is active and when it became active (for time-spent). */
let activeTabId = null;
let activeTabDomain = null;
let activeTabSince = null;

// ─── Domain Extraction ───────────────────────────────────────────────────────

/**
 * Extract the registrable domain from a URL.
 * Falls back to hostname for IP addresses and localhost.
 * @param {string} url
 * @returns {string}
 */
function extractDomain(url) {
  try {
    const { hostname } = new URL(url);
    // Strip 'www.' prefix for cleaner grouping
    return hostname.replace(/^www\./, '');
  } catch {
    return 'unknown';
  }
}

// ─── Domain Data Lifecycle ───────────────────────────────────────────────────

/**
 * Get or initialize the record for a domain.
 * @param {string} domain
 * @returns {object}
 */
function getOrCreateDomain(domain) {
  if (!trafficData[domain]) {
    trafficData[domain] = {
      requests: 0,
      bytesReceived: 0,
      bytesSent: 0,
      firstSeen: Date.now(),
      lastSeen: Date.now(),
      sessions: [],
      byType: {},
    };
  }
  return trafficData[domain];
}

/**
 * Record a completed session segment for a domain.
 * @param {string} domain
 * @param {number} startMs
 * @param {number} endMs
 */
function recordSession(domain, startMs, endMs) {
  if (!domain || endMs <= startMs) return;
  const entry = getOrCreateDomain(domain);
  const duration = endMs - startMs;
  // Ignore micro-sessions (< 1 second) from tab switches
  if (duration < 1000) return;
  entry.sessions.push({ start: startMs, end: endMs });
}

// ─── Byte Counting via filterResponseData ────────────────────────────────────

/**
 * Install a response filter to count actual downloaded bytes.
 * This is the most accurate method — handles chunked transfer encoding.
 * Only attached for main documents to avoid overhead on every sub-resource.
 */
function installByteFilter(details) {
  // Only filter main_frame and sub_frame for accurate page-level bytes.
  // Sub-resources (scripts, images) are counted via content-length headers.
  if (details.type !== 'main_frame' && details.type !== 'sub_frame') return;

  try {
    const filter = browser.webRequest.filterResponseData(details.requestId);
    const domain = extractDomain(details.url);
    const entry = getOrCreateDomain(domain);

    filter.ondata = (event) => {
      const bytes = event.data.byteLength || 0;
      entry.bytesReceived += bytes;
      entry.lastSeen = Date.now();
      filter.write(event.data);
    };

    filter.onstop = () => {
      filter.close();
    };

    filter.onerror = () => {
      // Filter errors are non-fatal (e.g., request aborted)
      try { filter.close(); } catch { /* already closed */ }
    };
  } catch {
    // filterResponseData can throw for certain request types
  }
}

// ─── webRequest Listeners ────────────────────────────────────────────────────

/**
 * onBeforeRequest: count request + install byte filter for documents.
 */
function handleBeforeRequest(details) {
  if (details.tabId < 0) return; // ignore non-tab requests (service workers, etc.)

  const domain = extractDomain(details.url);
  const entry = getOrCreateDomain(domain);

  entry.requests++;
  entry.lastSeen = Date.now();
  entry.byType[details.type] = (entry.byType[details.type] || 0) + 1;

  installByteFilter(details);
}

/**
 * onSendHeaders: estimate upload bytes from Content-Length header.
 */
function handleSendHeaders(details) {
  if (details.tabId < 0) return;

  const contentLength = details.requestHeaders?.find(
    h => h.name.toLowerCase() === 'content-length'
  );
  if (contentLength) {
    const bytes = parseInt(contentLength.value, 10);
    if (!isNaN(bytes) && bytes > 0) {
      const domain = extractDomain(details.url);
      const entry = getOrCreateDomain(domain);
      entry.bytesSent += bytes;
    }
  }
}

/**
 * onHeadersReceived: capture Content-Length for download size estimation
 * (supplements filterResponseData for non-document types).
 */
function handleHeadersReceived(details) {
  if (details.tabId < 0) return;
  // Skip main_frame/sub_frame — those use filterResponseData
  if (details.type === 'main_frame' || details.type === 'sub_frame') return;

  const contentLength = details.responseHeaders?.find(
    h => h.name.toLowerCase() === 'content-length'
  );
  if (contentLength) {
    const bytes = parseInt(contentLength.value, 10);
    if (!isNaN(bytes) && bytes > 0) {
      const domain = extractDomain(details.url);
      const entry = getOrCreateDomain(domain);
      entry.bytesReceived += bytes;
      entry.lastSeen = Date.now();
    }
  }
}

// Register webRequest listeners
browser.webRequest.onBeforeRequest.addListener(
  handleBeforeRequest,
  { urls: ['<all_urls>'] }
);

browser.webRequest.onSendHeaders.addListener(
  handleSendHeaders,
  { urls: ['<all_urls>'] },
  ['requestHeaders']
);

browser.webRequest.onHeadersReceived.addListener(
  handleHeadersReceived,
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

// ─── Tab Tracking (Time Spent) ───────────────────────────────────────────────

/**
 * Record the current active tab session and switch to a new one.
 * @param {number|null} tabId
 */
async function switchActiveTab(tabId) {
  const now = Date.now();

  // Close out the previous active session
  if (activeTabDomain && activeTabSince) {
    recordSession(activeTabDomain, activeTabSince, now);
  }

  if (tabId === null) {
    activeTabId = null;
    activeTabDomain = null;
    activeTabSince = null;
    return;
  }

  try {
    const tab = await browser.tabs.get(tabId);
    if (tab.url && !tab.url.startsWith('about:') && !tab.url.startsWith('moz-extension:')) {
      activeTabId = tabId;
      activeTabDomain = extractDomain(tab.url);
      activeTabSince = now;
    } else {
      activeTabId = null;
      activeTabDomain = null;
      activeTabSince = null;
    }
  } catch {
    // Tab may have been closed
    activeTabId = null;
    activeTabDomain = null;
    activeTabSince = null;
  }
}

// Track active tab changes
browser.tabs.onActivated.addListener((activeInfo) => {
  switchActiveTab(activeInfo.tabId);
});

// Track tab URL changes (navigation within the same tab)
browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (tabId === activeTabId && changeInfo.url) {
    // URL changed in active tab — close old session, start new
    switchActiveTab(tabId);
  }
});

// Track tab close
browser.tabs.onRemoved.addListener((tabId) => {
  if (tabId === activeTabId) {
    const now = Date.now();
    if (activeTabDomain && activeTabSince) {
      recordSession(activeTabDomain, activeTabSince, now);
    }
    activeTabId = null;
    activeTabDomain = null;
    activeTabSince = null;
  }
});

// Track window focus changes
browser.windows.onFocusChanged.addListener(async (windowId) => {
  if (browser.windows.WINDOW_ID_NONE === windowId) {
    // All Firefox windows lost focus — pause time tracking
    switchActiveTab(null);
  } else {
    try {
      const tabs = await browser.tabs.query({ active: true, windowId });
      if (tabs.length > 0) switchActiveTab(tabs[0].id);
    } catch { /* window may have closed */ }
  }
});

// ─── Storage Persistence ─────────────────────────────────────────────────────

/**
 * Save traffic data to storage.local.
 * @returns {Promise<void>}
 */
async function saveData() {
  try {
    // Prune old entries before saving
    pruneOldData();
    await browser.storage.local.set({ [STORAGE_KEY]: trafficData });
  } catch (err) {
    console.error('[NetPulse] Failed to save data:', err);
  }
}

/**
 * Load traffic data from storage.local into memory.
 * @returns {Promise<void>}
 */
async function loadData() {
  try {
    const result = await browser.storage.local.get(STORAGE_KEY);
    trafficData = result[STORAGE_KEY] || {};
  } catch (err) {
    console.error('[NetPulse] Failed to load data:', err);
    trafficData = {};
  }
}

/**
 * Remove domain entries not seen in PRUNE_AGE_MS.
 * Caps total domains to MAX_DOMAIN_ENTRIES by removing least-recently-seen.
 */
function pruneOldData() {
  const now = Date.now();
  const domains = Object.keys(trafficData);

  // Remove stale entries
  for (const domain of domains) {
    if (now - trafficData[domain].lastSeen > PRUNE_AGE_MS) {
      delete trafficData[domain];
    }
  }

  // Cap total entries
  const remaining = Object.keys(trafficData);
  if (remaining.length > MAX_DOMAIN_ENTRIES) {
    remaining
      .sort((a, b) => trafficData[a].lastSeen - trafficData[b].lastSeen)
      .slice(0, remaining.length - MAX_DOMAIN_ENTRIES)
      .forEach(domain => delete trafficData[domain]);
  }
}

// ─── Message Handling (Popup Communication) ──────────────────────────────────

browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  switch (message.action) {
    case 'getTrafficData': {
      // Close out the current active tab session for accurate time
      if (activeTabDomain && activeTabSince) {
        const now = Date.now();
        recordSession(activeTabDomain, activeTabSince, now);
        activeTabSince = now; // reset the start
      }
      sendResponse({ trafficData });
      break;
    }

    case 'getSummary': {
      const summary = computeSummary();
      sendResponse({ summary });
      break;
    }

    case 'resetData': {
      trafficData = {};
      browser.storage.local.remove(STORAGE_KEY).catch(err => {
        console.error('[NetPulse] Failed to clear storage:', err);
      });
      sendResponse({ success: true });
      break;
    }

    case 'resetDomain': {
      if (message.domain && trafficData[message.domain]) {
        delete trafficData[message.domain];
        saveData(); // persist immediately
        sendResponse({ success: true });
      } else {
        sendResponse({ success: false, error: 'Domain not found' });
      }
      break;
    }

    default:
      sendResponse({ error: 'Unknown action' });
  }
  return true; // keep message channel open for async
});

/**
 * Compute aggregate summary stats from traffic data.
 * @returns {object}
 */
function computeSummary() {
  let totalRequests = 0;
  let totalBytesReceived = 0;
  let totalBytesSent = 0;
  let totalTimeMs = 0;
  const domainCount = Object.keys(trafficData).length;

  for (const domain in trafficData) {
    const entry = trafficData[domain];
    totalRequests += entry.requests;
    totalBytesReceived += entry.bytesReceived;
    totalBytesSent += entry.bytesSent;
    totalTimeMs += entry.sessions.reduce((sum, s) => sum + (s.end - s.start), 0);
  }

  return {
    totalRequests,
    totalBytesReceived,
    totalBytesSent,
    totalTimeMs,
    domainCount,
  };
}

// ─── Initialization ──────────────────────────────────────────────────────────

/**
 * Bootstrap: load persisted data, detect active tab, start periodic save.
 */
async function init() {
  await loadData();

  // Detect the currently active tab
  try {
    const tabs = await browser.tabs.query({ active: true, currentWindow: true });
    if (tabs.length > 0) switchActiveTab(tabs[0].id);
  } catch { /* no tabs or no window */ }

  // Periodic save
  setInterval(saveData, SAVE_INTERVAL_MS);

  console.info('[NetPulse] Background script initialized.');
}

init();
