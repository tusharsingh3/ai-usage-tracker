// options.js — Settings page logic with strict JSON import validation,
// formula-safe CSV export, live theme sync, quiet-hours states, and
// roadmap controls (history retention, budgets, multi-org, custom thresholds).

(() => {
  'use strict';

  const {
    DEFAULT_REFRESH_MINUTES,
    VALID_REFRESH_INTERVALS,
    DEFAULT_RETENTION_DAYS,
    VALID_RETENTION_DAYS,
    SETTINGS_KEYS,
    safeCsvCell,
    parseThresholdsList,
    validateImportedSettings,
  } = globalThis.AIUsageShared;

  const select = document.getElementById('interval');
  const saved = document.getElementById('saved');
  const themeToggleBtn = document.getElementById('theme-toggle');
  const notify50 = document.getElementById('notify-50');
  const notify80 = document.getElementById('notify-80');
  const notify100 = document.getElementById('notify-100');
  const notifyReset = document.getElementById('notify-reset');
  const customThresholdsInput = document.getElementById('custom-thresholds');
  const showCopilot = document.getElementById('show-copilot');
  const showChatGPT = document.getElementById('show-chatgpt');
  const showCodex = document.getElementById('show-codex');
  const badgeService = document.getElementById('badge-service');
  const badgeMetric = document.getElementById('badge-metric');
  const defaultHero = document.getElementById('default-hero');
  const claudeOrgField = document.getElementById('claude-org-field');
  const claudeOrgSelect = document.getElementById('claude-org-select');
  const quietHoursEnabled = document.getElementById('quiet-hours-enabled');
  const quietStart = document.getElementById('quiet-start');
  const quietEnd = document.getElementById('quiet-end');
  const quietWarning = document.getElementById('quiet-hours-warning');
  const testNotificationBtn = document.getElementById('test-notification');
  const budgetAlertsEnabled = document.getElementById('budget-alerts-enabled');
  const monthlyBudget = document.getElementById('monthly-budget');
  const costClaude = document.getElementById('cost-claude');
  const costChatGPT = document.getElementById('cost-chatgpt');
  const costCopilot = document.getElementById('cost-copilot');
  const historyRetention = document.getElementById('history-retention');
  const storageSyncEnabled = document.getElementById('storage-sync-enabled');
  const exportHistoryCsvBtn = document.getElementById('export-history-csv');
  const exportHistoryJsonBtn = document.getElementById('export-history-json');
  const clearHistoryBtn = document.getElementById('clear-history');
  const exportBtn = document.getElementById('export-settings');
  const importBtn = document.getElementById('import-settings');
  const importFile = document.getElementById('import-file');
  const roadmapAdaptersEl = document.getElementById('roadmap-adapters');

  let savedTimer = null;
  let currentTheme = 'dark';

  function showSaved(label = 'Saved', isError = false) {
    clearTimeout(savedTimer);
    saved.textContent = label;
    saved.classList.toggle('error', isError);
    saved.classList.add('show');
    savedTimer = setTimeout(() => {
      saved.classList.remove('show');
    }, isError ? 3200 : 1400);
  }

  function applyTheme(theme) {
    currentTheme = theme === 'light' ? 'light' : 'dark';
    document.body.classList.toggle('light-theme', currentTheme === 'light');
    if (themeToggleBtn) {
      themeToggleBtn.textContent = currentTheme === 'light' ? 'Dark Mode' : 'Light Mode';
    }
  }

  function updateQuietHoursUI() {
    const enabled = quietHoursEnabled.checked;
    quietStart.disabled = !enabled;
    quietEnd.disabled = !enabled;
    const same = enabled && quietStart.value && quietStart.value === quietEnd.value;
    quietWarning.classList.toggle('hidden', !same);
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function renderRoadmapAdapters() {
    if (!roadmapAdaptersEl) return;
    const adapters = globalThis.AIUsageProviders?.getRoadmapAdapters?.() || [];
    roadmapAdaptersEl.innerHTML = '';
    for (const adapter of adapters) {
      const row = document.createElement('div');
      row.className = 'adapter-item';
      const info = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = adapter.label;
      const desc = document.createElement('div');
      desc.textContent = adapter.description;
      info.appendChild(title);
      info.appendChild(desc);

      const tag = document.createElement('span');
      tag.className = 'adapter-tag';
      tag.textContent = 'Opt-in scaffold';

      row.appendChild(info);
      row.appendChild(tag);
      roadmapAdaptersEl.appendChild(row);
    }
  }

  function populateClaudeOrgs(orgs, preferredId) {
    if (!Array.isArray(orgs) || orgs.length < 2) {
      claudeOrgField.classList.add('hidden');
      return;
    }
    claudeOrgField.classList.remove('hidden');
    claudeOrgSelect.innerHTML = '';
    const autoOpt = document.createElement('option');
    autoOpt.value = '';
    autoOpt.textContent = 'Auto-select highest tier';
    claudeOrgSelect.appendChild(autoOpt);
    for (const org of orgs) {
      const opt = document.createElement('option');
      opt.value = org.id;
      opt.textContent = `${org.name} (${org.planType || 'Free'})`;
      claudeOrgSelect.appendChild(opt);
    }
    claudeOrgSelect.value = preferredId || '';
  }

  function loadSettings() {
    chrome.storage.local.get([...SETTINGS_KEYS, 'claudeOrgs'], (data) => {
      select.value = String(data.refreshInterval || DEFAULT_REFRESH_MINUTES);
      notify50.checked = data.notify50 !== false;
      notify80.checked = data.notify80 !== false;
      notify100.checked = data.notify100 !== false;
      notifyReset.checked = data.notifyReset === true;
      customThresholdsInput.value = Array.isArray(data.customThresholds)
        ? data.customThresholds.join(', ')
        : '';
      quietHoursEnabled.checked = data.quietHoursEnabled === true;
      quietStart.value = data.quietHoursStart || '22:00';
      quietEnd.value = data.quietHoursEnd || '08:00';
      updateQuietHoursUI();

      showCopilot.checked = data.showCopilot !== false;
      showChatGPT.checked = data.showChatGPT !== false;
      showCodex.checked = data.showCodex !== false;
      badgeService.value = data.badgeService || 'highest';
      badgeMetric.value = data.badgeMetric || 'highest';
      defaultHero.value = data.defaultHero || 'session';

      budgetAlertsEnabled.checked = data.budgetAlertsEnabled === true;
      monthlyBudget.value = data.monthlyBudgetUsd != null ? String(data.monthlyBudgetUsd) : '';
      const costs = data.customPlanCosts || {};
      costClaude.value = costs.claude != null ? String(costs.claude) : '';
      costChatGPT.value = costs.chatgpt != null ? String(costs.chatgpt) : '';
      costCopilot.value = costs.copilot != null ? String(costs.copilot) : '';

      historyRetention.value = String(data.historyRetentionDays || DEFAULT_RETENTION_DAYS);
      storageSyncEnabled.checked = data.storageSyncEnabled === true;

      populateClaudeOrgs(data.claudeOrgs, data.claudePreferredOrgId);
      applyTheme(data.theme || 'dark');
    });
  }

  themeToggleBtn?.addEventListener('click', () => {
    const next = currentTheme === 'light' ? 'dark' : 'light';
    chrome.storage.local.set({ theme: next }, () => {
      applyTheme(next);
      showSaved();
    });
  });

  select.addEventListener('change', () => {
    const minutes = Number(select.value);
    if (!VALID_REFRESH_INTERVALS.includes(minutes)) return;
    chrome.storage.local.set({ refreshInterval: minutes }, () => showSaved());
  });

  [notify50, notify80, notify100, notifyReset, showCopilot, showChatGPT, showCodex, storageSyncEnabled].forEach((cb) => {
    cb.addEventListener('change', () => {
      chrome.storage.local.set({
        notify50: notify50.checked,
        notify80: notify80.checked,
        notify100: notify100.checked,
        notifyReset: notifyReset.checked,
        showCopilot: showCopilot.checked,
        showChatGPT: showChatGPT.checked,
        showCodex: showCodex.checked,
        storageSyncEnabled: storageSyncEnabled.checked,
      }, () => showSaved());
    });
  });

  customThresholdsInput.addEventListener('change', () => {
    const raw = customThresholdsInput.value.trim();
    if (!raw) {
      chrome.storage.local.set({ customThresholds: null }, () => showSaved());
      return;
    }
    const list = parseThresholdsList(raw);
    if (list.length === 0) {
      showSaved('Enter numbers between 1 and 100', true);
      return;
    }
    customThresholdsInput.value = list.join(', ');
    chrome.storage.local.set({ customThresholds: list }, () => showSaved());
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
  claudeOrgSelect.addEventListener('change', () => {
    chrome.storage.local.set({ claudePreferredOrgId: claudeOrgSelect.value || null }, () => showSaved());
  });
  historyRetention.addEventListener('change', () => {
    const days = Number(historyRetention.value);
    if (!VALID_RETENTION_DAYS.includes(days)) return;
    chrome.storage.local.set({ historyRetentionDays: days }, () => showSaved());
  });

  [quietHoursEnabled, quietStart, quietEnd].forEach((el) => {
    el.addEventListener('change', () => {
      updateQuietHoursUI();
      chrome.storage.local.set({
        quietHoursEnabled: quietHoursEnabled.checked,
        quietHoursStart: quietStart.value || '22:00',
        quietHoursEnd: quietEnd.value || '08:00',
      }, () => showSaved());
    });
  });

  function saveBudgetSettings() {
    const rawBudget = monthlyBudget.value.trim();
    const budget = rawBudget === '' ? null : Number(rawBudget);
    if (budget !== null && (!Number.isFinite(budget) || budget < 0 || budget > 100000)) {
      showSaved('Budget must be between 0 and 100000', true);
      return;
    }
    const customPlanCosts = {};
    const parseOverride = (el) => {
      const s = el.value.trim();
      if (s === '') return null;
      const n = Number(s);
      return Number.isFinite(n) && n >= 0 && n <= 100000 ? Math.round(n * 100) / 100 : null;
    };
    const cc = parseOverride(costClaude);
    const cg = parseOverride(costChatGPT);
    const cp = parseOverride(costCopilot);
    if (cc != null) customPlanCosts.claude = cc;
    if (cg != null) customPlanCosts.chatgpt = cg;
    if (cp != null) customPlanCosts.copilot = cp;

    chrome.storage.local.set({
      budgetAlertsEnabled: budgetAlertsEnabled.checked,
      monthlyBudgetUsd: budget != null ? Math.round(budget * 100) / 100 : null,
      customPlanCosts,
    }, () => showSaved());
  }

  [budgetAlertsEnabled, monthlyBudget, costClaude, costChatGPT, costCopilot].forEach((el) => {
    el.addEventListener('change', saveBudgetSettings);
  });

  testNotificationBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'TEST_NOTIFICATION' }, (res) => {
      if (chrome.runtime.lastError) {
        showSaved('Background worker unavailable', true);
        return;
      }
      if (res?.ok) {
        showSaved('Test notification sent');
      } else {
        showSaved(res?.error || 'Notifications unavailable', true);
      }
    });
  });

  exportHistoryCsvBtn.addEventListener('click', () => {
    chrome.storage.local.get(['usageHistory'], ({ usageHistory }) => {
      const history = usageHistory || {};
      const items = [];
      for (const [service, entries] of Object.entries(history)) {
        if (!Array.isArray(entries)) continue;
        for (const item of entries) {
          if (!item || !Number.isFinite(item.ts)) continue;
          const date = new Date(item.ts);
          if (Number.isNaN(date.getTime())) continue;
          items.push({ service, ts: item.ts, iso: date.toISOString(), pct: item.pct ?? '' });
        }
      }
      items.sort((a, b) => a.ts - b.ts);
      const rows = ['service,timestamp_ms,iso_time,pct'];
      for (const row of items) {
        rows.push([
          safeCsvCell(row.service),
          safeCsvCell(row.ts),
          safeCsvCell(row.iso),
          safeCsvCell(row.pct),
        ].join(','));
      }
      const blob = new Blob([`${rows.join('\n')}\n`], { type: 'text/csv;charset=utf-8' });
      downloadBlob(blob, 'ai-usage-tracker-history.csv');
      showSaved(`Exported ${items.length} points`);
    });
  });

  exportHistoryJsonBtn.addEventListener('click', () => {
    chrome.storage.local.get(['usageHistory'], ({ usageHistory }) => {
      const blob = new Blob([JSON.stringify(usageHistory || {}, null, 2)], { type: 'application/json' });
      downloadBlob(blob, 'ai-usage-tracker-history.json');
      showSaved('History JSON exported');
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
      const blob = new Blob([JSON.stringify(data || {}, null, 2)], { type: 'application/json' });
      downloadBlob(blob, 'ai-usage-tracker-settings.json');
      showSaved('Settings exported');
    });
  });

  importBtn.addEventListener('click', () => importFile.click());
  importFile.addEventListener('change', async () => {
    const file = importFile.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const result = validateImportedSettings(parsed);
      if (!result.valid) {
        showSaved(result.errors[0] || 'Invalid settings file', true);
        return;
      }
      chrome.storage.local.set(result.settings, () => {
        showSaved('Settings imported');
        loadSettings();
      });
    } catch (_) {
      showSaved('Invalid JSON file', true);
    } finally {
      importFile.value = '';
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.theme) applyTheme(changes.theme.newValue || 'dark');
    if (changes.claudeOrgs) populateClaudeOrgs(changes.claudeOrgs.newValue, claudeOrgSelect.value);
  });

  renderRoadmapAdapters();
  loadSettings();
})();
