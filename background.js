// background.js — MV3 service worker. Uses serialized storage queue,
// idempotent cold-start hydration, strict sender auth, background-first
// Claude/OpenAI/Codex fetching, notifications, and budget alerts.

importScripts('shared.js', 'providers.js');

const {
  DEFAULT_REFRESH_MINUTES,
  DEFAULT_RETENTION_DAYS,
  SERVICE_IDS,
  SERVICE_LABELS,
  SETTINGS_KEYS,
  toFinitePct,
  clampPct,
  formatResetText,
  formatToolbarTime,
  isWithinQuietHours,
  stripDebugOrg,
  selectClaudeOrgAndPlan,
  shouldAppendHistoryPoint,
  pruneAndDownsampleHistory,
  isAllowedMessageSender,
  isValidUsagePayload,
  validateImportedSettings,
  getThresholdsForService,
  estimateMonthlySpend,
  createStorageQueue,
} = globalThis.AIUsageShared;

const FETCH_TIMEOUT_MS = 10_000;
let applyingSyncUpdate = false;
let syncOutTimer = null;

const ENABLE_AUTO_FETCH = true;
const storageQueue = createStorageQueue();

let usageByService = {
  claude: null,
  chatgpt: null,
  codex: null,
  copilot: null,
};
let hydrationPromise = null;

function storageGet(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, (data) => {
      if (chrome.runtime?.lastError) {
        console.debug('[AI Usage Tracker] storageGet error:', chrome.runtime.lastError.message);
        resolve({});
        return;
      }
      resolve(data || {});
    });
  });
}

async function fetchWithTimeout(url, options = {}) {
  const signal = options.signal || (typeof AbortSignal?.timeout === 'function'
    ? AbortSignal.timeout(FETCH_TIMEOUT_MS)
    : undefined);
  return fetch(url, { ...options, ...(signal ? { signal } : {}) });
}

function isJsonResponse(response) {
  const contentType = response?.headers?.get?.('content-type') || '';
  return contentType.includes('json');
}

function storageSet(items) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(items, () => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve();
    });
  });
}

function getNotificationPermissionLevel() {
  return new Promise((resolve) => {
    if (!chrome.notifications?.getPermissionLevel) {
      resolve('granted');
      return;
    }
    chrome.notifications.getPermissionLevel((level) => resolve(level || 'denied'));
  });
}

function createNotification(id, options) {
  return new Promise((resolve) => {
    if (!chrome.notifications?.create) {
      resolve({ ok: false, error: 'Notifications API unavailable' });
      return;
    }
    chrome.notifications.create(id, options, () => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        resolve({ ok: true });
      }
    });
  });
}

function clearNotification(id) {
  return new Promise((resolve) => {
    if (!chrome.notifications?.clear) {
      resolve();
      return;
    }
    chrome.notifications.clear(id, () => resolve());
  });
}

function getBadgeColor(pct) {
  if (pct < 50) return '#1D9E75'; // green
  if (pct < 80) return '#BA7517'; // amber
  return '#E24B4A';               // red
}

function getLimitEntries(service, payload) {
  if (!payload || typeof payload !== 'object') return [];
  if (service === 'claude') {
    if (payload.source === 'api') {
      return [
        ['Session', payload.five_hour?.utilization, payload.five_hour?.resets_at],
        ['Weekly', payload.seven_day?.utilization, payload.seven_day?.resets_at],
      ];
    }
    return [['Messages', payload.pct, null]];
  }
  if (service === 'codex') {
    return Object.entries(payload.limits || {}).map(([key, value]) => [
      value?.label || key,
      value?.utilization,
      value?.resetsAt,
    ]);
  }
  if (service === 'chatgpt') {
    return (Array.isArray(payload.quotas) ? payload.quotas : []).map((value) => [
      value?.label || 'Quota',
      value?.utilization,
      value?.resetsAt,
    ]);
  }
  if (service === 'copilot') {
    const credits = payload.aiCredits;
    const hasCredits = credits && toFinitePct(credits.total) > 0 && toFinitePct(credits.used) != null;
    const pct = hasCredits
      ? Math.round((Number(credits.used) / Number(credits.total)) * 100)
      : toFinitePct(payload.pct);
    return [['AI credits', pct, null]];
  }
  return [];
}

function getServicePct(service, payload, badgeMetric = 'highest') {
  const entries = getLimitEntries(service, payload);
  if (badgeMetric === 'session' || badgeMetric === 'weekly') {
    const match = entries.find(([label]) => String(label).toLowerCase().includes(badgeMetric));
    const matchedPct = match ? toFinitePct(match[1]) : null;
    if (matchedPct != null) return matchedPct;
  }
  const values = entries
    .map(([, pct]) => toFinitePct(pct))
    .filter((v) => v != null);
  return values.length ? Math.max(...values) : null;
}

function ensureHydrated() {
  if (hydrationPromise) return hydrationPromise;
  hydrationPromise = storageQueue(() => ensureHydratedLocked()).catch((err) => {
    hydrationPromise = null;
    throw err;
  });
  return hydrationPromise;
}

async function updateBadge() {
  await ensureHydrated();
  const settings = await storageGet([
    'badgeService', 'badgeMetric', 'activeService', 'showChatGPT', 'showCodex', 'showCopilot',
  ]);
  const enabled = ['claude'];
  if (settings.showChatGPT !== false) enabled.push('chatgpt');
  if (settings.showCodex !== false) enabled.push('codex');
  if (settings.showCopilot !== false) enabled.push('copilot');

  const badgeMetric = settings.badgeMetric || 'highest';
  const candidates = enabled.map((service) => ({
    service,
    payload: usageByService[service],
    pct: getServicePct(service, usageByService[service], badgeMetric),
  }));

  const tooltip = candidates.map(({ service, payload, pct }) => {
    const firstReset = getLimitEntries(service, payload).find(
      ([, value, reset]) => toFinitePct(value) != null && reset
    )?.[2];
    const resetText = formatToolbarTime(firstReset);
    return `${SERVICE_LABELS[service]} - ${pct == null ? '—' : `${Math.round(pct)}%`}${resetText ? ` / ${resetText}` : ''}`;
  }).join('\n');
  chrome.action.setTitle({ title: tooltip || 'AI Usage Tracker' });

  let selected;
  const badgeMode = settings.badgeService || 'highest';
  if (badgeMode === 'active') {
    selected = candidates.find((item) => item.service === settings.activeService);
  } else if (badgeMode !== 'highest') {
    selected = candidates.find((item) => item.service === badgeMode);
  }
  if (!selected || selected.pct == null) {
    selected = candidates.filter((item) => item.pct != null).sort((a, b) => b.pct - a.pct)[0];
  }

  if (!selected || selected.pct == null) {
    chrome.action.setBadgeText({ text: '' });
    return;
  }
  const pct = Math.max(0, Math.min(100, Math.round(selected.pct)));
  chrome.action.setBadgeText({ text: `${pct}%` });
  chrome.action.setBadgeBackgroundColor({ color: getBadgeColor(pct) });
  if (typeof chrome.action.setBadgeTextColor === 'function') {
    chrome.action.setBadgeTextColor({ color: '#ffffff' });
  }
}

async function maybeNotifyLocked(service, payload) {
  const entries = getLimitEntries(service, payload);
  if (!entries.length) return;

  const data = await storageGet([
    'notificationState', 'notify50', 'notify80', 'notify100', 'notifyReset',
    'quietHoursEnabled', 'quietHoursStart', 'quietHoursEnd', 'customThresholds',
  ]);
  const state = data.notificationState && typeof data.notificationState === 'object'
    ? data.notificationState
    : {};
  state[service] ||= {};

  const enabledDefaults = {
    50: data.notify50 !== false,
    80: data.notify80 !== false,
    100: data.notify100 !== false,
  };
  const hasCustomThresholds = Array.isArray(data.customThresholds) && data.customThresholds.length > 0;
  const thresholds = getThresholdsForService(service, data);
  const muted = data.quietHoursEnabled === true && isWithinQuietHours(data.quietHoursStart, data.quietHoursEnd);

  let changed = false;
  for (const [label, rawPct, resetsAt] of entries) {
    const pct = clampPct(rawPct);
    if (pct == null) continue;
    const key = String(label).toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const existing = state[service][key];

    if (!existing) {
      // Seed initial state silently so first install at >=80% never bursts notifications
      const seeded = { lastPct: pct };
      for (const threshold of thresholds) {
        seeded[`p${threshold}`] = pct >= threshold;
      }
      state[service][key] = seeded;
      changed = true;
      continue;
    }

    const prevPct = toFinitePct(existing.lastPct) ?? pct;
    if (!muted && data.notifyReset === true && prevPct >= 20 && pct <= 5) {
      await createNotification(`${service}-${key}-reset-${Date.now()}`, {
        type: 'basic',
        iconUrl: 'icons/icon48.png',
        title: `${SERVICE_LABELS[service]} ${label} reset`,
        message: `${label} usage reset from ${prevPct}% to ${pct}%.`,
      });
    }
    if (existing.lastPct !== pct) {
      existing.lastPct = pct;
      changed = true;
    }

    for (const threshold of thresholds) {
      const flag = `p${threshold}`;
      const isEnabled = hasCustomThresholds
        ? true
        : (Object.prototype.hasOwnProperty.call(enabledDefaults, threshold)
          ? enabledDefaults[threshold]
          : true);
      if (pct >= threshold && !existing[flag]) {
        if (!muted && isEnabled) {
          const resetText = formatToolbarTime(resetsAt);
          const notifId = `${service}-${key}-${threshold}`;
          await clearNotification(notifId);
          await createNotification(notifId, {
            type: 'basic',
            iconUrl: 'icons/icon48.png',
            title: `${SERVICE_LABELS[service]} ${label}: ${threshold}% crossed`,
            message: `${label} usage is at ${pct}%.${resetText ? ` Resets in ${resetText}.` : ''}`,
          });
        }
        existing[flag] = true;
        changed = true;
      } else if (pct < threshold && existing[flag]) {
        existing[flag] = false;
        changed = true;
      }
    }
  }

  if (changed) {
    await storageSet({ notificationState: state });
  }
}

async function maybeNotifyBudgetLocked() {
  const settings = await storageGet([
    'budgetAlertsEnabled', 'monthlyBudgetUsd', 'customPlanCosts',
    'showChatGPT', 'showCodex', 'showCopilot',
    'quietHoursEnabled', 'quietHoursStart', 'quietHoursEnd',
    'budgetAlertState',
  ]);
  if (!settings.budgetAlertsEnabled) return;
  const budget = toFinitePct(settings.monthlyBudgetUsd);
  if (budget == null || budget <= 0) return;

  const muted = settings.quietHoursEnabled === true
    && isWithinQuietHours(settings.quietHoursStart, settings.quietHoursEnd);
  const spend = estimateMonthlySpend(usageByService, settings);
  const monthKey = new Date().toISOString().slice(0, 7);
  const alertState = settings.budgetAlertState || {};

  if (spend.total >= budget && alertState.monthKey !== monthKey && !muted) {
    const res = await createNotification(`budget-alert-${monthKey}`, {
      type: 'basic',
      iconUrl: 'icons/icon48.png',
      title: 'AI Usage Tracker — Monthly Budget Reached',
      message: `Estimated monthly AI spend ($${spend.total.toFixed(2)}) reached your $${budget.toFixed(2)} budget.`,
    });
    if (res.ok) {
      await storageSet({ budgetAlertState: { monthKey, lastTotal: spend.total } });
    }
  }
}

async function recordUsageHistoryLocked(service, payload) {
  const sessionPct = getServicePct(service, payload, 'session');
  const highestPct = getServicePct(service, payload, 'highest');
  const pct = clampPct(sessionPct ?? highestPct);
  if (pct == null) return;

  const data = await storageGet(['usageHistory', 'historyRetentionDays']);
  const history = data.usageHistory && typeof data.usageHistory === 'object' ? data.usageHistory : {};
  const list = Array.isArray(history[service]) ? history[service] : [];
  const now = Date.now();
  if (!shouldAppendHistoryPoint(list, pct, now)) return;

  const retentionDays = data.historyRetentionDays || DEFAULT_RETENTION_DAYS;
  const nextList = pruneAndDownsampleHistory([...list, { ts: now, pct }], retentionDays, now);
  history[service] = nextList;
  await storageSet({ usageHistory: history });
}

function handleServiceUsageUpdate(service, payload) {
  if (!SERVICE_IDS.includes(service) || !isValidUsagePayload(service, payload)) {
    return Promise.resolve();
  }
  const cleanPayload = stripDebugOrg(payload);
  return storageQueue(async () => {
    await ensureHydratedLocked();
    usageByService = {
      ...usageByService,
      [service]: cleanPayload,
    };
    const update = { usageByService };
    if (service === 'claude') update.usage = cleanPayload;
    if (service === 'copilot') update.copilotUsage = cleanPayload;
    await storageSet(update);
    await recordUsageHistoryLocked(service, cleanPayload);
    await maybeNotifyLocked(service, cleanPayload);
    await maybeNotifyBudgetLocked();
  }).then(() => updateBadge());
}

async function ensureHydratedLocked() {
  const data = await storageGet(['usageByService', 'usage', 'copilotUsage', 'schemaVersion']);
  const stored = data.usageByService && typeof data.usageByService === 'object' ? data.usageByService : {};
  const cleanedClaude = stripDebugOrg(usageByService.claude || stored.claude || data.usage || null);
  const cleanedCopilot = usageByService.copilot || stored.copilot || data.copilotUsage || null;
  usageByService = {
    claude: cleanedClaude,
    chatgpt: usageByService.chatgpt || stored.chatgpt || null,
    codex: usageByService.codex || stored.codex || null,
    copilot: cleanedCopilot,
  };

  const needsMigration = (data.schemaVersion || 0) < 3
    || Boolean(stored.claude?.debug_org)
    || Boolean(data.usage?.debug_org);
  if (needsMigration) {
    const patch = { usageByService, schemaVersion: 3 };
    if (cleanedClaude) patch.usage = cleanedClaude;
    if (cleanedCopilot) patch.copilotUsage = cleanedCopilot;
    await storageSet(patch);
  }
}

function applyRefreshAlarm(minutes) {
  chrome.alarms.clear('refresh', () => {
    chrome.alarms.create('refresh', { periodInMinutes: minutes });
  });
}

async function ensureRefreshAlarm() {
  if (!ENABLE_AUTO_FETCH) return;
  const { refreshInterval } = await storageGet(['refreshInterval']);
  const minutes = refreshInterval || DEFAULT_REFRESH_MINUTES;
  chrome.alarms.get('refresh', (alarm) => {
    if (!alarm || alarm.periodInMinutes !== minutes) {
      applyRefreshAlarm(minutes);
    }
  });
}

async function fetchClaudeUsage() {
  try {
    const orgsResponse = await fetchWithTimeout('https://claude.ai/api/organizations', {
      credentials: 'include',
    });
    if (!orgsResponse.ok || !isJsonResponse(orgsResponse)) return null;
    const orgs = await orgsResponse.json();
    const { claudePreferredOrgId } = await storageGet(['claudePreferredOrgId']);
    const selected = selectClaudeOrgAndPlan(orgs, claudePreferredOrgId || null);
    if (!selected) return null;

    const { orgId, orgName, plan, allOrgs } = selected;
    await storageSet({ claudeOrgs: allOrgs });

    const usageResponse = await fetchWithTimeout(
      `https://claude.ai/api/organizations/${encodeURIComponent(orgId)}/usage`,
      { credentials: 'include' }
    );
    if (!usageResponse.ok || !isJsonResponse(usageResponse)) return null;
    const usageData = await usageResponse.json();
    if (!usageData || typeof usageData !== 'object') return null;

    const metrics = [
      toFinitePct(usageData.five_hour?.utilization),
      toFinitePct(usageData.seven_day?.utilization),
      toFinitePct(usageData.seven_day_sonnet?.utilization),
      toFinitePct(usageData.seven_day_opus?.utilization),
    ].filter((v) => v != null);

    const maxPct = metrics.length ? Math.max(...metrics.map((v) => Math.round(v))) : null;
    const weeklyPct = toFinitePct(usageData.seven_day?.utilization);

    return {
      source: 'api',
      orgName,
      orgId,
      five_hour: usageData.five_hour || null,
      seven_day: usageData.seven_day || null,
      seven_day_sonnet: usageData.seven_day_sonnet || null,
      seven_day_opus: usageData.seven_day_opus || null,
      extra_usage: usageData.extra_usage || null,
      pct: maxPct,
      used: weeklyPct != null ? Math.round(weeklyPct) : null,
      total: 100,
      resetText: formatResetText(usageData.seven_day?.resets_at),
      ts: Date.now(),
      plan,
    };
  } catch (err) {
    console.debug('[AI Usage Tracker] Background Claude API fetch failed:', err);
    return null;
  }
}

function normalizeOpenAIWindow(windowData, fallbackLabel) {
  if (!windowData || typeof windowData !== 'object') return null;
  const rawPct = windowData.used_percent ?? windowData.utilization ?? windowData.percentage;
  const utilization = clampPct(rawPct);
  if (utilization == null) return null;

  let resetsAt = null;
  const rawReset = windowData.reset_at ?? windowData.resets_at;
  if (rawReset != null) {
    if (typeof rawReset === 'number') {
      const millis = rawReset < 10_000_000_000 ? rawReset * 1000 : rawReset;
      const d = new Date(millis);
      if (!Number.isNaN(d.getTime())) resetsAt = d.toISOString();
    } else {
      const d = new Date(rawReset);
      if (!Number.isNaN(d.getTime())) resetsAt = d.toISOString();
    }
  } else {
    const resetAfter = toFinitePct(windowData.reset_after_seconds);
    if (resetAfter != null && resetAfter > 0) {
      resetsAt = new Date(Date.now() + resetAfter * 1000).toISOString();
    }
  }

  return {
    label: windowData.label || fallbackLabel,
    utilization,
    resetsAt,
  };
}

function readOpenAIPlanType(session, usageData) {
  const raw = usageData?.plan_type
    || usageData?.plan
    || session?.account?.plan_type
    || session?.user?.plan_type
    || session?.user?.plan
    || 'Unknown';
  const text = String(raw).replace(/[_-]+/g, ' ').trim();
  return text ? text.replace(/\b\w/g, (char) => char.toUpperCase()) : 'Unknown';
}

function readOpenAIWorkspace(session) {
  return session?.account?.name
    || session?.user?.workspace_name
    || session?.user?.name
    || null;
}

async function fetchOpenAIBackground() {
  try {
    const sessionResp = await fetchWithTimeout('https://chatgpt.com/api/auth/session', { credentials: 'include' });
    if (sessionResp.status === 401 || sessionResp.status === 403) {
      return { loginRequired: true, chatgpt: null, codex: null };
    }
    if (!sessionResp.ok) {
      return { transientError: true, status: sessionResp.status };
    }
    if (!isJsonResponse(sessionResp)) {
      return { transientError: true };
    }
    const session = await sessionResp.json();
    if (!session?.user && !session?.accessToken) {
      return { loginRequired: true, chatgpt: null, codex: null };
    }

    const headers = session.accessToken ? { Authorization: `Bearer ${session.accessToken}` } : {};
    const accountId = session?.account?.id || session?.user?.account_id;
    if (accountId) headers['chatgpt-account-id'] = accountId;

    const usageResp = await fetchWithTimeout('https://chatgpt.com/backend-api/wham/usage', {
      credentials: 'include',
      headers,
    });
    let codexPayload = null;
    if (usageResp.ok && isJsonResponse(usageResp)) {
      const usageData = await usageResp.json();
      const rateLimit = usageData?.rate_limit || usageData?.rate_limits || usageData?.limits || {};
      const sessionWindow = normalizeOpenAIWindow(
        rateLimit.primary_window || rateLimit.five_hour || usageData?.five_hour,
        'Session'
      );
      const weeklyWindow = normalizeOpenAIWindow(
        rateLimit.secondary_window || rateLimit.seven_day || usageData?.seven_day,
        'Weekly'
      );
      const limits = {};
      if (sessionWindow) limits.session = sessionWindow;
      if (weeklyWindow) limits.weekly = weeklyWindow;
      const values = Object.values(limits).map((l) => l.utilization);
      const rawCredits = usageData?.credits || usageData?.credit_balance;
      let credits = null;
      if (rawCredits && typeof rawCredits === 'object') {
        const balance = toFinitePct(rawCredits.balance ?? rawCredits.remaining ?? rawCredits.amount);
        const used = toFinitePct(rawCredits.used ?? rawCredits.used_credits);
        const hasCredits = rawCredits.has_credits ?? rawCredits.enabled ?? balance != null;
        if (hasCredits || rawCredits.unlimited === true || balance != null || used != null) {
          credits = {
            hasCredits: Boolean(hasCredits),
            unlimited: rawCredits.unlimited === true,
            balance,
            used,
          };
        }
      }
      codexPayload = {
        source: 'openai-usage-api',
        plan: { type: readOpenAIPlanType(session, usageData), workspace: readOpenAIWorkspace(session) },
        limits,
        credits,
        pct: values.length ? Math.max(...values) : null,
        ts: Date.now(),
      };
    }

    const chatgptPlanPayload = {
      source: 'chatgpt-session',
      plan: { type: readOpenAIPlanType(session, null), workspace: readOpenAIWorkspace(session) },
      quotas: Array.isArray(usageByService.chatgpt?.quotas) ? usageByService.chatgpt.quotas : [],
      pct: toFinitePct(usageByService.chatgpt?.pct),
      ts: Date.now(),
    };

    return { loginRequired: false, chatgpt: chatgptPlanPayload, codex: codexPayload };
  } catch (err) {
    console.debug('[AI Usage Tracker] Background OpenAI fetch failed:', err);
    return { transientError: true, error: String(err) };
  }
}

async function sendRefreshToTab(url, message) {
  const tabs = await chrome.tabs.query({ url });
  const target = tabs.find((tab) => tab.active) || tabs.find((tab) => !tab.discarded) || tabs[0];
  if (!target?.id) return { success: false, error: 'PAGE_REQUIRED' };
  try {
    return await chrome.tabs.sendMessage(target.id, message);
  } catch (error) {
    return { success: false, error: String(error) };
  }
}

async function refreshService(service) {
  await ensureHydrated();
  if (service === 'claude') {
    const payload = await fetchClaudeUsage();
    if (payload) await handleServiceUsageUpdate('claude', payload);
    return { success: Boolean(payload), payload };
  }
  if (service === 'chatgpt' || service === 'codex') {
    // Background-first fetch (works without an open chatgpt.com tab)
    const bg = await fetchOpenAIBackground();
    if (bg.loginRequired) {
      const state = { source: 'chatgpt-session', error: 'LOGIN_REQUIRED', ts: Date.now() };
      await handleServiceUsageUpdate('chatgpt', state);
      await handleServiceUsageUpdate('codex', state);
      return { success: false, error: 'LOGIN_REQUIRED' };
    }
    if (!bg.transientError) {
      if (bg.codex) await handleServiceUsageUpdate('codex', bg.codex);
      if (bg.chatgpt) await handleServiceUsageUpdate('chatgpt', bg.chatgpt);
      return { success: Boolean(service === 'codex' ? bg.codex : bg.chatgpt), payload: bg[service] };
    }
    // Fallback to open tab if background hit a transient error
    return sendRefreshToTab('https://chatgpt.com/*', { type: 'REQUEST_OPENAI_REFRESH', force: true });
  }
  if (service === 'copilot') {
    return sendRefreshToTab(
      ['https://github.com/settings/billing*', 'https://github.com/settings/copilot*'],
      { type: 'REQUEST_COPILOT_REFRESH', force: true }
    );
  }
  return { success: false, error: 'UNKNOWN_SERVICE' };
}

async function refreshEnabledServices() {
  const settings = await storageGet(['showChatGPT', 'showCodex', 'showCopilot']);
  const services = ['claude'];
  if (settings.showChatGPT !== false || settings.showCodex !== false) services.push('chatgpt');
  if (settings.showCopilot !== false) services.push('copilot');
  await Promise.allSettled(services.map(refreshService));
}

async function hydrateSettingsFromSync() {
  if (!chrome.storage?.sync?.get) return;
  const { storageSyncEnabled } = await storageGet(['storageSyncEnabled']);
  if (!storageSyncEnabled) return;
  const synced = await new Promise((resolve) => {
    chrome.storage.sync.get(['aiUsageSettings'], (data) => {
      if (chrome.runtime?.lastError) {
        console.debug('[AI Usage Tracker] sync read error:', chrome.runtime.lastError.message);
        resolve(null);
        return;
      }
      resolve(data?.aiUsageSettings || null);
    });
  });
  if (!synced || typeof synced !== 'object') return;
  const result = validateImportedSettings(synced);
  if (!result.valid || Object.keys(result.settings).length === 0) return;
  applyingSyncUpdate = true;
  try {
    await storageSet(result.settings);
  } finally {
    applyingSyncUpdate = false;
  }
}

async function syncSettingsIfEnabled(changes) {
  if (!chrome.storage?.sync?.set || applyingSyncUpdate) return;
  const hasSettingsChange = SETTINGS_KEYS.some((key) =>
    Object.prototype.hasOwnProperty.call(changes, key)
  );
  if (!hasSettingsChange && !Object.prototype.hasOwnProperty.call(changes, 'storageSyncEnabled')) {
    return;
  }
  const { storageSyncEnabled } = await storageGet(['storageSyncEnabled']);
  if (!storageSyncEnabled) return;

  if (syncOutTimer) clearTimeout(syncOutTimer);
  syncOutTimer = setTimeout(async () => {
    syncOutTimer = null;
    try {
      const snapshot = await storageGet(SETTINGS_KEYS);
      const toSync = {};
      for (const key of SETTINGS_KEYS) {
        if (Object.prototype.hasOwnProperty.call(snapshot, key) && snapshot[key] !== undefined) {
          toSync[key] = snapshot[key];
        }
      }
      if (Object.keys(toSync).length === 0) return;
      chrome.storage.sync.set({ aiUsageSettings: toSync }, () => {
        if (chrome.runtime?.lastError) {
          console.debug('[AI Usage Tracker] sync write error:', chrome.runtime.lastError.message);
        }
      });
    } catch (err) {
      console.debug('[AI Usage Tracker] sync snapshot error:', err);
    }
  }, 1500);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return undefined;
  const extensionId = chrome.runtime.id;
  const extensionOrigin = chrome.runtime.getURL('');

  if (sender?.id !== extensionId) return undefined;

  if (msg.type === 'USAGE_UPDATE') {
    if (!isAllowedMessageSender(sender, extensionId, extensionOrigin, 'claude')) return undefined;
    handleServiceUsageUpdate('claude', msg.payload).catch(() => {});
    return false;
  }
  if (msg.type === 'COPILOT_USAGE_UPDATE') {
    if (!isAllowedMessageSender(sender, extensionId, extensionOrigin, 'copilot')) return undefined;
    handleServiceUsageUpdate('copilot', msg.payload).catch(() => {});
    return false;
  }
  if (msg.type === 'SERVICE_USAGE_UPDATE') {
    if (!isAllowedMessageSender(sender, extensionId, extensionOrigin, msg.service)) return undefined;
    handleServiceUsageUpdate(msg.service, msg.payload).catch(() => {});
    return false;
  }

  // Privileged actions restricted strictly to extension pages (popup / options)
  if (!isAllowedMessageSender(sender, extensionId, extensionOrigin, null)) return undefined;

  if (msg.type === 'TRIGGER_REFRESH') {
    refreshService('claude')
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: String(error) }));
    return true;
  }
  if (msg.type === 'TRIGGER_SERVICE_REFRESH') {
    refreshService(msg.service)
      .then(sendResponse)
      .catch((error) => sendResponse({ success: false, error: String(error) }));
    return true;
  }
  if (msg.type === 'GET_PROVIDER_REGISTRY') {
    sendResponse({ adapters: globalThis.AIUsageProviders?.PROVIDER_ADAPTERS || [] });
    return false;
  }
  if (msg.type === 'TEST_NOTIFICATION') {
    (async () => {
      const level = await getNotificationPermissionLevel();
      if (level !== 'granted') {
        sendResponse({ ok: false, error: 'Notifications permission denied in browser settings.' });
        return;
      }
      const res = await createNotification(`ai-usage-tracker-test-${Date.now()}`, {
        type: 'basic',
        iconUrl: 'icons/icon48.png',
        title: 'AI Usage Tracker — Test Notification',
        message: 'Quota alerts are working and ready.',
      });
      sendResponse(res);
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
  return undefined;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'refresh' && ENABLE_AUTO_FETCH) {
    refreshEnabledServices().catch(() => {});
  }
});

chrome.runtime.onInstalled.addListener(() => {
  if (ENABLE_AUTO_FETCH) ensureRefreshAlarm().catch(() => {});
  ensureHydrated().then(() => hydrateSettingsFromSync()).then(() => updateBadge()).catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  if (ENABLE_AUTO_FETCH) ensureRefreshAlarm().catch(() => {});
  ensureHydrated().then(() => hydrateSettingsFromSync()).then(() => updateBadge()).catch(() => {});
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync') {
    if (changes.aiUsageSettings?.newValue && !applyingSyncUpdate) {
      hydrateSettingsFromSync().catch(() => {});
    }
    return;
  }
  if (area !== 'local') return;
  if (changes.storageSyncEnabled?.newValue === true && !applyingSyncUpdate) {
    hydrateSettingsFromSync().catch(() => {});
  }
  if (changes.refreshInterval && ENABLE_AUTO_FETCH) {
    applyRefreshAlarm(changes.refreshInterval.newValue || DEFAULT_REFRESH_MINUTES);
  }
  if (changes.claudePreferredOrgId && ENABLE_AUTO_FETCH) {
    refreshService('claude').catch(() => {});
  }
  if (
    changes.badgeService
    || changes.badgeMetric
    || changes.activeService
    || changes.showChatGPT
    || changes.showCodex
    || changes.showCopilot
  ) {
    updateBadge().catch(() => {});
  }
  syncSettingsIfEnabled(changes).catch(() => {});
});

ensureHydrated().then(() => updateBadge()).catch(() => {});
