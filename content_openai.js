// content_openai.js — collects ChatGPT plan/quota data and Codex usage from
// chatgpt.com. Authentication tokens are used only in memory and are never
// included in messages or persisted by the extension.

(() => {
  'use strict';

  const {
    toFinitePct,
    clampPct,
    canonicalFingerprint,
  } = globalThis.AIUsageShared;

  const OPENAI_USAGE_COOLDOWN_MS = 30_000;
  let lastOpenAIFetchTime = 0;
  const lastOpenAISent = { chatgpt: null, codex: null };
  const lastFingerprints = { chatgpt: '', codex: '' };

  function toIsoReset(value) {
    if (value == null) return null;
    if (typeof value === 'number') {
      const millis = value < 10_000_000_000 ? value * 1000 : value;
      const d = new Date(millis);
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  function normalizeWindow(windowData, fallbackLabel) {
    if (!windowData || typeof windowData !== 'object') return null;
    const rawPct = windowData.used_percent ?? windowData.utilization ?? windowData.percentage;
    const utilization = clampPct(rawPct);
    if (utilization == null) return null;

    let resetsAt = toIsoReset(windowData.reset_at ?? windowData.resets_at);
    const resetAfter = toFinitePct(windowData.reset_after_seconds);
    if (!resetsAt && resetAfter != null && resetAfter > 0) {
      resetsAt = new Date(Date.now() + resetAfter * 1000).toISOString();
    }

    return {
      label: windowData.label || fallbackLabel,
      utilization,
      resetsAt,
    };
  }

  function readPlanType(session, usageData) {
    const raw = usageData?.plan_type
      || usageData?.plan
      || session?.account?.plan_type
      || session?.user?.plan_type
      || session?.user?.plan
      || 'Unknown';
    const text = String(raw).replace(/[_-]+/g, ' ').trim();
    return text ? text.replace(/\b\w/g, (char) => char.toUpperCase()) : 'Unknown';
  }

  function readWorkspace(session) {
    return session?.account?.name
      || session?.user?.workspace_name
      || session?.user?.name
      || null;
  }

  function normalizeCredits(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const balance = toFinitePct(raw.balance ?? raw.remaining ?? raw.amount);
    const used = toFinitePct(raw.used ?? raw.used_credits);
    const normalized = {
      hasCredits: Boolean(raw.has_credits ?? raw.enabled ?? balance != null),
      unlimited: raw.unlimited === true,
      balance,
      used,
    };
    return normalized.hasCredits || normalized.unlimited || normalized.balance != null || normalized.used != null
      ? normalized
      : null;
  }

  function normalizeCodexUsage(usageData, session) {
    const rateLimit = usageData?.rate_limit || usageData?.rate_limits || usageData?.limits || {};
    const sessionWindow = normalizeWindow(
      rateLimit.primary_window || rateLimit.five_hour || usageData?.five_hour,
      'Session'
    );
    const weeklyWindow = normalizeWindow(
      rateLimit.secondary_window || rateLimit.seven_day || usageData?.seven_day,
      'Weekly'
    );
    if (!sessionWindow && !weeklyWindow && !usageData) return null;

    const limits = {};
    if (sessionWindow) limits.session = sessionWindow;
    if (weeklyWindow) limits.weekly = weeklyWindow;

    const values = Object.values(limits).map((limit) => limit.utilization);
    return {
      source: 'openai-usage-api',
      plan: { type: readPlanType(session, usageData), workspace: readWorkspace(session) },
      limits,
      credits: normalizeCredits(usageData?.credits || usageData?.credit_balance),
      pct: values.length ? Math.max(...values) : null,
      ts: Date.now(),
    };
  }

  function extractResetFromText(text) {
    const relative = text.match(/resets?\s+in\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m)\s*)+)/i);
    if (!relative) return null;
    const value = relative[1];
    const days = Number(value.match(/(\d+)\s*(?:days?|d)\b/i)?.[1] || 0);
    const hours = Number(value.match(/(\d+)\s*(?:hours?|hrs?|h)\b/i)?.[1] || 0);
    const minutes = Number(value.match(/(\d+)\s*(?:minutes?|mins?|m)\b/i)?.[1] || 0);
    const totalMinutes = (days * 24 + hours) * 60 + minutes;
    if (totalMinutes <= 0) return null;
    return new Date(Date.now() + totalMinutes * 60_000).toISOString();
  }

  const NON_QUOTA_LIMIT_RE = /\b(file\s+size|upload\s+size|character|attachment|context\s+length|image\s+size)\s+limit\b/i;

  function detectChatGPTQuotas() {
    const candidates = document.querySelectorAll([
      '[data-testid*="limit" i]',
      '[aria-label*="usage limit" i]',
      '[aria-label*="rate limit" i]',
      '[class*="usage-limit" i]',
      '[role="alert"]',
      '[role="dialog"]',
    ].join(','));

    const texts = [];
    for (const element of candidates) {
      const text = (element.innerText || element.textContent || '').trim();
      if (!text || text.length > 600) continue;
      if (NON_QUOTA_LIMIT_RE.test(text)) continue;
      // For generic dialogs/alerts, require quota-related context
      if (
        (element.getAttribute('role') === 'dialog' || element.getAttribute('role') === 'alert')
        && !/\b(messages?|requests?|generations?|gpt-|o\d|plus|pro|resets?\s+in|usage\s+limit|rate\s+limit)\b/i.test(text)
      ) {
        continue;
      }
      texts.push(text);
    }

    const text = texts.join('\n');
    const quotas = [];
    const exhausted = text.match(/(?:you(?:'ve|\s+have)\s+)?(?:reached|hit)\s+(?:the\s+|your\s+)?([^\n.]{0,50}?)(?:usage\s+|rate\s+)?limit\b/i);
    if (exhausted && !NON_QUOTA_LIMIT_RE.test(exhausted[0])) {
      quotas.push({
        id: 'active-limit',
        label: exhausted[1].trim() || 'Current model',
        utilization: 100,
        exhausted: true,
        resetsAt: extractResetFromText(text),
      });
    }

    const countPattern = /(\d[\d,]*)\s+(?:of|\/)\s+(\d[\d,]*)\s+(messages?|requests?|generations?|uses?)(?:[^\n]{0,80}?resets?\s+in\s+[^\n.]+)?/gi;
    let match;
    while ((match = countPattern.exec(text)) && quotas.length < 8) {
      const used = Number(match[1].replace(/,/g, ''));
      const total = Number(match[2].replace(/,/g, ''));
      if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) continue;
      quotas.push({
        id: `${match[3].toLowerCase()}-${quotas.length}`,
        label: match[3][0].toUpperCase() + match[3].slice(1),
        used,
        total,
        utilization: Math.min(100, Math.round((used / total) * 100)),
        resetsAt: extractResetFromText(match[0]),
      });
    }
    return quotas;
  }

  function normalizeChatGPTUsage(session) {
    const quotas = detectChatGPTQuotas();
    const percentages = quotas.map((quota) => toFinitePct(quota.utilization)).filter((v) => v != null);
    return {
      source: quotas.length ? 'chatgpt-dom' : 'chatgpt-session',
      plan: { type: readPlanType(session, null), workspace: readWorkspace(session) },
      quotas,
      pct: percentages.length ? Math.max(...percentages) : null,
      ts: Date.now(),
    };
  }

  async function fetchJsonWithStatus(url, options = {}) {
    try {
      const response = await fetch(url, { credentials: 'include', ...options });
      const contentType = response.headers.get('content-type') || '';
      const data = response.ok && contentType.includes('json') ? await response.json() : null;
      return { ok: response.ok, status: response.status, data };
    } catch (error) {
      return { ok: false, status: 0, data: null, error: String(error) };
    }
  }

  async function fetchOpenAIData() {
    const sessionRes = await fetchJsonWithStatus('https://chatgpt.com/api/auth/session');
    if (sessionRes.status === 401 || sessionRes.status === 403) {
      return { loginRequired: true, transientError: false, session: null, usageData: null };
    }
    if (!sessionRes.ok || !sessionRes.data) {
      return { loginRequired: false, transientError: true, status: sessionRes.status, session: null, usageData: null };
    }
    const session = sessionRes.data;
    if (!session?.user && !session?.accessToken) {
      return { loginRequired: true, transientError: false, session: null, usageData: null };
    }

    const headers = session.accessToken ? { Authorization: `Bearer ${session.accessToken}` } : {};
    const accountId = session?.account?.id || session?.user?.account_id;
    if (accountId) headers['chatgpt-account-id'] = accountId;
    const usageRes = await fetchJsonWithStatus('https://chatgpt.com/backend-api/wham/usage', { headers });
    return {
      loginRequired: false,
      transientError: false,
      usageStatus: usageRes.status,
      session,
      usageData: usageRes.ok ? usageRes.data : null,
    };
  }

  function sendUsage(service, payload) {
    if (!payload) return;
    const fp = canonicalFingerprint(payload);
    if (!fp || fp === lastFingerprints[service]) return;
    lastFingerprints[service] = fp;
    lastOpenAISent[service] = payload;
    chrome.runtime.sendMessage({ type: 'SERVICE_USAGE_UPDATE', service, payload }).catch(() => {});
  }

  async function extractOpenAIUsage(force = false) {
    const now = Date.now();
    if (!force && now - lastOpenAIFetchTime < OPENAI_USAGE_COOLDOWN_MS) return lastOpenAISent;
    lastOpenAIFetchTime = now;

    try {
      const result = await fetchOpenAIData();
      if (result.loginRequired) {
        const state = { source: 'chatgpt-session', error: 'LOGIN_REQUIRED', ts: Date.now() };
        sendUsage('chatgpt', state);
        sendUsage('codex', state);
        return { chatgpt: state, codex: state };
      }
      if (result.transientError) {
        // Preserve last known good data on 429/5xx/network errors
        return lastOpenAISent;
      }

      const chatgpt = normalizeChatGPTUsage(result.session);
      sendUsage('chatgpt', chatgpt);

      const codexNormalized = normalizeCodexUsage(result.usageData, result.session);
      if (codexNormalized) {
        sendUsage('codex', codexNormalized);
      } else if (!lastOpenAISent.codex) {
        const fallbackCodex = {
          source: 'openai-usage-api',
          plan: chatgpt.plan,
          limits: {},
          credits: null,
          pct: null,
          error: 'USAGE_UNAVAILABLE',
          ts: Date.now(),
        };
        sendUsage('codex', fallbackCodex);
      }
      return lastOpenAISent;
    } catch (error) {
      console.debug('[AI Usage Tracker] OpenAI usage fetch failed:', error);
      return lastOpenAISent;
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message !== 'object' || sender?.id !== chrome.runtime.id) return undefined;
    if (message.type !== 'REQUEST_OPENAI_REFRESH') return undefined;
    extractOpenAIUsage(true)
      .then((payload) => sendResponse({ success: Boolean(payload), payload }))
      .catch((error) => sendResponse({ success: false, error: String(error) }));
    return true;
  });

  function extensionIsAlive() {
    try { return Boolean(chrome.runtime?.id); } catch (_) { return false; }
  }

  let observerTimer = null;
  const observerRoot = document.body || document.documentElement;
  const observer = new MutationObserver(() => {
    if (!extensionIsAlive()) { cleanup(); return; }
    clearTimeout(observerTimer);
    observerTimer = setTimeout(() => extractOpenAIUsage(false).catch(() => {}), 1000);
  });
  observer.observe(observerRoot, { childList: true, subtree: true });

  const intervalId = setInterval(() => {
    if (!extensionIsAlive()) { cleanup(); return; }
    extractOpenAIUsage(false).catch(() => {});
  }, 60_000);

  function cleanup() {
    observer.disconnect();
    clearInterval(intervalId);
    clearTimeout(observerTimer);
  }

  window.addEventListener('pagehide', cleanup, { once: true });
  extractOpenAIUsage(true).catch(() => {});
})();
