/**
 * NetPulse — Popup Script
 * 
 * Fetches traffic data from the background script and renders it in the popup.
 * Supports sorting by bytes, requests, time spent, or recency.
 */

'use strict';

// ─── Formatting Utilities ────────────────────────────────────────────────────

/**
 * Format bytes into a human-readable string.
 * @param {number} bytes
 * @returns {string}
 */
function formatBytes(bytes) {
  if (bytes === 0 || bytes == null) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const k = 1024;
  const i = Math.floor(Math.log(Math.abs(bytes)) / Math.log(k));
  const idx = Math.min(i, units.length - 1);
  return (bytes / Math.pow(k, idx)).toFixed(idx === 0 ? 0 : 1) + ' ' + units[idx];
}

/**
 * Format milliseconds into a human-readable duration.
 * @param {number} ms
 * @returns {string}
 */
function formatDuration(ms) {
  if (ms < 1000) return '< 1s';
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return totalSec + 's';
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return min + 'm ' + (sec > 0 ? sec + 's' : '');
  const hr = Math.floor(min / 60);
  const remainMin = min % 60;
  return hr + 'h ' + (remainMin > 0 ? remainMin + 'm' : '');
}

/**
 * Format a large number with commas.
 * @param {number} n
 * @returns {string}
 */
function formatNumber(n) {
  return n.toLocaleString();
}

// ─── Data Fetching ───────────────────────────────────────────────────────────

/**
 * Request traffic data from the background script.
 * @returns {Promise<{ trafficData: object }>}
 */
async function fetchTrafficData() {
  try {
    const response = await browser.runtime.sendMessage({ action: 'getTrafficData' });
    return response || { trafficData: {} };
  } catch (err) {
    console.error('[NetPulse Popup] Failed to fetch data:', err);
    return { trafficData: {} };
  }
}

/**
 * Request the background script to reset all data.
 * @returns {Promise<boolean>}
 */
async function resetAllData() {
  try {
    const response = await browser.runtime.sendMessage({ action: 'resetData' });
    return response?.success === true;
  } catch (err) {
    console.error('[NetPulse Popup] Failed to reset data:', err);
    return false;
  }
}

// ─── Domain Sorting ──────────────────────────────────────────────────────────

/**
 * Sort domains by the given criterion.
 * @param {Array<[string, object]>} entries - [domain, data] pairs
 * @param {string} sortBy - 'bytes' | 'requests' | 'time' | 'recent'
 * @returns {Array<[string, object]>}
 */
function sortDomains(entries, sortBy) {
  const comparators = {
    bytes:    (a, b) => (b[1].bytesReceived + b[1].bytesSent) - (a[1].bytesReceived + a[1].bytesSent),
    requests: (a, b) => b[1].requests - a[1].requests,
    time:     (a, b) => totalTime(b[1]) - totalTime(a[1]),
    recent:   (a, b) => b[1].lastSeen - a[1].lastSeen,
  };

  return [...entries].sort(comparators[sortBy] || comparators.bytes);
}

/**
 * Sum all session durations for a domain entry.
 * @param {object} entry
 * @returns {number} milliseconds
 */
function totalTime(entry) {
  return (entry.sessions || []).reduce((sum, s) => sum + (s.end - s.start), 0);
}

// ─── UI Rendering ────────────────────────────────────────────────────────────

/**
 * Render the summary cards.
 * @param {object} data - trafficData object
 */
function renderSummary(data) {
  let totalRx = 0;
  let totalTx = 0;
  let totalReqs = 0;
  const domains = Object.keys(data);

  for (const domain of domains) {
    const entry = data[domain];
    totalRx += entry.bytesReceived;
    totalTx += entry.bytesSent;
    totalReqs += entry.requests;
  }

  setText('totalReceived', formatBytes(totalRx));
  setText('totalSent', formatBytes(totalTx));
  setText('totalRequests', formatNumber(totalReqs));
  setText('domainCount', formatNumber(domains.length));
}

/**
 * Render the per-domain list.
 * @param {object} data - trafficData object
 * @param {string} sortBy - sort criterion
 */
function renderDomainList(data, sortBy) {
  const listEl = document.getElementById('domainList');
  const emptyEl = document.getElementById('emptyState');
  const entries = Object.entries(data);

  if (entries.length === 0) {
    emptyEl.style.display = '';
    listEl.innerHTML = '';
    listEl.appendChild(emptyEl);
    return;
  }

  emptyEl.style.display = 'none';

  const sorted = sortDomains(entries, sortBy);
  const maxBytes = sorted.length > 0
    ? sorted[0][1].bytesReceived + sorted[0][1].bytesSent
    : 1;

  const fragment = document.createDocumentFragment();

  sorted.forEach(([domain, entry], index) => {
    const totalBytes = entry.bytesReceived + entry.bytesSent;
    const pct = maxBytes > 0 ? Math.round((totalBytes / maxBytes) * 100) : 0;
    const time = totalTime(entry);

    const item = document.createElement('div');
    item.className = 'domain-item';
    item.innerHTML = `
      <span class="domain-rank">${index + 1}</span>
      <div class="domain-info">
        <div class="domain-name" title="${escapeHtml(domain)}">${escapeHtml(domain)}</div>
        <div class="domain-meta">${formatNumber(entry.requests)} req${entry.requests !== 1 ? 's' : ''}${time > 0 ? ' · ' + formatDuration(time) : ''}</div>
        <div class="domain-bar-container">
          <div class="domain-bar" style="width: ${pct}%"></div>
        </div>
      </div>
      <span class="domain-bytes">${formatBytes(totalBytes)}</span>
    `;

    fragment.appendChild(item);
  });

  listEl.innerHTML = '';
  listEl.appendChild(fragment);
}

/**
 * Escape HTML to prevent XSS from domain names.
 * @param {string} str
 * @returns {string}
 */
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

/**
 * Set text content of an element by ID.
 * @param {string} id
 * @param {string} text
 */
function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

// ─── Main ────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
  const sortSelect = document.getElementById('sortSelect');
  const resetBtn = document.getElementById('resetAllBtn');

  // Load saved sort preference
  try {
    const stored = await browser.storage.local.get('sortPreference');
    if (stored.sortPreference) {
      sortSelect.value = stored.sortPreference;
    }
  } catch { /* use default */ }

  // Fetch and render
  async function refresh() {
    const { trafficData } = await fetchTrafficData();
    const sortBy = sortSelect.value;
    renderSummary(trafficData);
    renderDomainList(trafficData, sortBy);
  }

  // Initial render
  await refresh();

  // Sort change
  sortSelect.addEventListener('change', async () => {
    try {
      await browser.storage.local.set({ sortPreference: sortSelect.value });
    } catch { /* non-critical */ }
    await refresh();
  });

  // Reset all
  resetBtn.addEventListener('click', async () => {
    if (confirm('Reset all traffic data?')) {
      await resetAllData();
      await refresh();
    }
  });
});
