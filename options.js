const DEFAULT_REFRESH_MINUTES = 15;
const ENABLE_AUTO_FETCH = true;

const select = document.getElementById('interval');
const saved = document.getElementById('saved');
const notify50 = document.getElementById('notify-50');
const notify80 = document.getElementById('notify-80');
const notify100 = document.getElementById('notify-100');
const showCopilot = document.getElementById('show-copilot');
const showChatGPT = document.getElementById('show-chatgpt');
const showCodex = document.getElementById('show-codex');
const badgeService = document.getElementById('badge-service');
const badgeMetric = document.getElementById('badge-metric');
const defaultHero = document.getElementById('default-hero');
const notifyReset = document.getElementById('notify-reset');
const quietHoursEnabled = document.getElementById('quiet-hours-enabled');
const quietStart = document.getElementById('quiet-start');
const quietEnd = document.getElementById('quiet-end');
const testNotificationBtn = document.getElementById('test-notification');
const exportHistoryCsvBtn = document.getElementById('export-history-csv');
const clearHistoryBtn = document.getElementById('clear-history');
const exportBtn = document.getElementById('export-settings');
const importBtn = document.getElementById('import-settings');
const importFile = document.getElementById('import-file');

const SETTINGS_KEYS = [
  'refreshInterval', 'theme', 'notify50', 'notify80', 'notify100', 'notifyReset',
  'quietHoursEnabled', 'quietHoursStart', 'quietHoursEnd',
  'showCopilot', 'showChatGPT', 'showCodex', 'badgeService', 'badgeMetric', 'defaultHero',
];

// Hide interval UI field dynamically if flag is false
if (!ENABLE_AUTO_FETCH) {
  const intervalField = select?.closest('.field');
  if (intervalField) {
    intervalField.style.display = 'none';
  }
  const subText = document.querySelector('.sub');
  if (subText) {
    subText.textContent = 'Configure notifications and integrations.';
  }
}

function showSaved(label = 'Saved') {
  saved.textContent = label;
  saved.classList.add('show');
  setTimeout(() => saved.classList.remove('show'), 1200);
}

chrome.storage.local.get(SETTINGS_KEYS, (data) => {
  select.value = String(data.refreshInterval || DEFAULT_REFRESH_MINUTES);

  notify50.checked = data.notify50 !== false;
  notify80.checked = data.notify80 !== false;
  notify100.checked = data.notify100 !== false;
  notifyReset.checked = data.notifyReset === true;
  quietHoursEnabled.checked = data.quietHoursEnabled === true;
  quietStart.value = data.quietHoursStart || '22:00';
  quietEnd.value = data.quietHoursEnd || '08:00';
  showCopilot.checked = data.showCopilot !== false;
  showChatGPT.checked = data.showChatGPT !== false;
  showCodex.checked = data.showCodex !== false;
  badgeService.value = data.badgeService || 'highest';
  badgeMetric.value = data.badgeMetric || 'highest';
  defaultHero.value = data.defaultHero || 'session';

  if (data.theme === 'light') {
    document.body.classList.add('light-theme');
  } else {
    document.body.classList.remove('light-theme');
  }
});

select.addEventListener('change', () => {
  const minutes = Number(select.value);
  const VALID_INTERVALS = [5, 10, 15, 20, 25, 30];
  if (!VALID_INTERVALS.includes(minutes)) return;
  chrome.storage.local.set({ refreshInterval: minutes }, () => showSaved());
});

[notify50, notify80, notify100, notifyReset, showCopilot, showChatGPT, showCodex].forEach(cb => {
  cb.addEventListener('change', () => {
    chrome.storage.local.set({
      notify50: notify50.checked,
      notify80: notify80.checked,
      notify100: notify100.checked,
      notifyReset: notifyReset.checked,
      showCopilot: showCopilot.checked,
      showChatGPT: showChatGPT.checked,
      showCodex: showCodex.checked,
    }, () => showSaved());
  });
});

badgeService.addEventListener('change', () => {
  chrome.storage.local.set({ badgeService: badgeService.value }, () => showSaved());
});

badgeMetric.addEventListener('change', () => {
  chrome.storage.local.set({ badgeMetric: badgeMetric.value }, () => showSaved());
});

defaultHero.addEventListener('change', () => {
  chrome.storage.local.set({ defaultHero: defaultHero.value }, () => showSaved());
});

[quietHoursEnabled, quietStart, quietEnd].forEach(el => {
  el.addEventListener('change', () => {
    chrome.storage.local.set({
      quietHoursEnabled: quietHoursEnabled.checked,
      quietHoursStart: quietStart.value || '22:00',
      quietHoursEnd: quietEnd.value || '08:00',
    }, () => showSaved());
  });
});

testNotificationBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'TEST_NOTIFICATION' }, (res) => {
    showSaved(res?.ok ? 'Test notification sent' : 'Notifications unavailable');
  });
});

exportHistoryCsvBtn.addEventListener('click', () => {
  chrome.storage.local.get(['usageHistory'], ({ usageHistory }) => {
    const history = usageHistory || {};
    const rows = ['service,timestamp_ms,iso_time,pct'];
    for (const [service, entries] of Object.entries(history)) {
      if (!Array.isArray(entries)) continue;
      for (const item of entries) {
        if (!item || !Number.isFinite(item.ts)) continue;
        rows.push(`${service},${item.ts},${new Date(item.ts).toISOString()},${item.pct ?? ''}`);
      }
    }
    const blob = new Blob([rows.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ai-usage-tracker-history.csv';
    a.click();
    URL.revokeObjectURL(url);
    showSaved(`Exported ${Math.max(0, rows.length - 1)} points`);
  });
});

let clearConfirmArmed = false;
let clearConfirmTimer = null;
clearHistoryBtn.addEventListener('click', () => {
  if (!clearConfirmArmed) {
    clearConfirmArmed = true;
    clearHistoryBtn.textContent = 'Click again to clear';
    clearConfirmTimer = setTimeout(() => {
      clearConfirmArmed = false;
      clearHistoryBtn.textContent = 'Clear history';
    }, 3000);
    return;
  }
  clearTimeout(clearConfirmTimer);
  clearConfirmArmed = false;
  clearHistoryBtn.textContent = 'Clear history';
  chrome.storage.local.set({ usageHistory: {} }, () => showSaved('History cleared'));
});

exportBtn.addEventListener('click', () => {
  chrome.storage.local.get(SETTINGS_KEYS, (data) => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ai-usage-tracker-settings.json';
    a.click();
    URL.revokeObjectURL(url);
    showSaved('Exported');
  });
});

importBtn.addEventListener('click', () => importFile.click());
importFile.addEventListener('change', async () => {
  const file = importFile.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const clean = {};
    for (const k of SETTINGS_KEYS) {
      if (Object.prototype.hasOwnProperty.call(parsed, k)) clean[k] = parsed[k];
    }
    chrome.storage.local.set(clean, () => {
      showSaved('Imported');
      setTimeout(() => location.reload(), 400);
    });
  } catch {
    showSaved('Invalid JSON');
  } finally {
    importFile.value = '';
  }
});
