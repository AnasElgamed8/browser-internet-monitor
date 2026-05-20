// NetPulse v2 — Popup Script
'use strict';

// ============================================================
// State
// ============================================================

let currentPeriod = 'today';
let currentSort = 'bytes';
let currentData = null;

// ============================================================
// Helpers
// ============================================================

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + units[i];
}

function formatNumber(n) {
  if (!n) return '0';
  if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
  if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
  return n.toString();
}

// ============================================================
// UI Updates
// ============================================================

function updateStats(summary) {
  document.getElementById('totalBytes').textContent = formatBytes(summary.totalBytes);
  document.getElementById('totalUpload').textContent = formatBytes(summary.totalUpload);
  document.getElementById('domainCount').textContent = summary.domainCount;
  document.getElementById('requestCount').textContent = formatNumber(summary.totalRequests);

  document.getElementById('internetBytes').textContent = formatBytes(summary.internet.dl + summary.internet.ul);
  document.getElementById('localBytes').textContent = formatBytes(summary.local.dl + summary.local.ul);
}

function updateDataPlan(plan) {
  const card = document.getElementById('dataPlanCard');
  if (!plan || !plan.enabled || plan.monthlyCapGB <= 0) {
    card.style.display = 'none';
    return;
  }
  card.style.display = '';

  const capBytes = plan.monthlyCapGB * 1024 * 1024 * 1024;
  const pct = Math.min((plan.currentUsageBytes / capBytes) * 100, 100);
  const remaining = Math.max(0, capBytes - plan.currentUsageBytes);
  const now = new Date();
  const daysLeft = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate() - now.getDate();

  const bar = document.getElementById('progressBar');
  bar.style.width = pct + '%';
  bar.classList.remove('warning', 'danger');
  if (pct >= 95) bar.classList.add('danger');
  else if (pct >= 80) bar.classList.add('warning');

  document.getElementById('usageText').textContent = `${formatBytes(plan.currentUsageBytes)} / ${plan.monthlyCapGB} GB`;
  document.getElementById('remainingText').textContent = `${formatBytes(remaining)} left`;
  document.getElementById('daysLeftText').textContent = `${daysLeft}d remaining`;
}

function sortDomains(domains, sortKey) {
  const entries = Object.entries(domains);
  switch (sortKey) {
    case 'bytes':
      return entries.sort(([, a], [, b]) => (b.bytes + b.uploadBytes) - (a.bytes + a.uploadBytes));
    case 'requests':
      return entries.sort(([, a], [, b]) => b.requests - a.requests);
    case 'recent':
      return entries.sort(([, a], [, b]) => (b.lastSeen || 0) - (a.lastSeen || 0));
    default:
      return entries;
  }
}

function renderDomainList(domains) {
  const container = document.getElementById('domainList');

  if (!domains || Object.keys(domains).length === 0) {
    container.innerHTML = '<div class="empty-state">No traffic data for this period</div>';
    return;
  }

  const sorted = sortDomains(domains, currentSort);

  container.innerHTML = sorted.map(([domain, data]) => {
    const badge = data.classification === 'local'
      ? '<span class="domain-badge local">L</span>'
      : '';
    return `
      <div class="domain-item">
        ${badge}
        <span class="domain-name" title="${domain}">${domain}</span>
        <div class="domain-meta">
          <span class="domain-bytes">${formatBytes(data.bytes)}</span>
          <span class="domain-requests">${formatNumber(data.requests)} req</span>
        </div>
      </div>
    `;
  }).join('');
}

// ============================================================
// Data Fetching
// ============================================================

async function refreshData() {
  try {
    const response = await browser.runtime.sendMessage({
      action: 'getTrafficData',
      period: currentPeriod,
      showLocal: true
    });

    currentData = response;
    updateStats(response.summary);
    updateDataPlan(response.dataPlan);
    renderDomainList(response.trafficData);
  } catch (e) {
    console.error('Failed to fetch data:', e);
  }
}

// ============================================================
// Event Handlers
// ============================================================

// Time filter tabs
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelector('.tab.active')?.classList.remove('active');
    tab.classList.add('active');
    currentPeriod = tab.dataset.period;
    refreshData();
  });
});

// Sort buttons
document.querySelectorAll('.sort-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelector('.sort-btn.active')?.classList.remove('active');
    btn.classList.add('active');
    currentSort = btn.dataset.sort;
    if (currentData) {
      renderDomainList(currentData.trafficData);
    }
  });
});

// Reset button
document.getElementById('resetBtn').addEventListener('click', async () => {
  if (confirm('Reset all traffic statistics?')) {
    await browser.runtime.sendMessage({ action: 'resetStats' });
    refreshData();
  }
});

// Settings modal
const settingsModal = document.getElementById('settingsModal');

document.getElementById('settingsBtn').addEventListener('click', async () => {
  const { settings, dataPlan: plan } = await browser.runtime.sendMessage({ action: 'getSettings' });
  document.getElementById('dataCapInput').value = plan?.monthlyCapGB || '';
  document.getElementById('showLocalToggle').checked = settings?.showLocal !== false;
  settingsModal.style.display = '';
});

document.getElementById('closeSettingsBtn').addEventListener('click', () => {
  settingsModal.style.display = 'none';
});

document.getElementById('cancelSettingsBtn').addEventListener('click', () => {
  settingsModal.style.display = 'none';
});

document.getElementById('saveSettingsBtn').addEventListener('click', async () => {
  const capGB = parseFloat(document.getElementById('dataCapInput').value) || 0;
  const showLocal = document.getElementById('showLocalToggle').checked;

  await browser.runtime.sendMessage({
    action: 'updateSettings',
    settings: { monthlyCapGB: capGB, showLocal }
  });

  settingsModal.style.display = 'none';
  refreshData();
});

// Close modal on overlay click
settingsModal.addEventListener('click', (e) => {
  if (e.target === settingsModal) settingsModal.style.display = 'none';
});

// ============================================================
// Init
// ============================================================

refreshData();

// Auto-refresh every 2 seconds while popup is open
setInterval(refreshData, 2000);
