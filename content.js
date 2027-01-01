// content.js — extracts Claude usage info from claude.ai API (with DOM fallback
// only when API fails and never clobbering active API data) and forwards it to
// the background service worker.

(() => {
  'use strict';

  const {
    toFinitePct,
    formatResetText,
    canonicalFingerprint,
    selectClaudeOrgAndPlan,
  } = globalThis.AIUsageShared;

  const SELECTORS = [
    '[data-testid="usage-limit"]',
    '[data-testid="token-count"]',
    '.usage-limit',
    '[class*="UsageLimit"]',
    '[class*="usage-limit"]',
    '[class*="tokenCount"]',
  ];

  const USAGE_PATTERN = /(\d+)\s+of\s+(\d+)\s+message/i;
  const RESET_PATTERN = /resets?\s+in\s+([\d]+h?\s*[\d]*m?)/i;

  const API_COOLDOWN_MS = 30_000;
  const BACKOFF_STEPS_MS = [60_000, 5 * 60_000, 15 * 60_000];

  let lastSent = null;
  let lastSentFingerprint = '';
  let lastApiFetchTime = 0;
  let authErrorCount = 0;
  let nextAllowedFetchTime = 0;

  function parseUsageText(text) {
    const match = text.match(USAGE_PATTERN);
    if (!match) return null;
    const used = Number(match[1]);
    const total = Number(match[2]);
    if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) return null;
    return { used, total };
  }

  function findUsageFromSelectors() {
    for (const selector of SELECTORS) {
      const els = document.querySelectorAll(selector);
      for (const el of els) {
        const parsed = parseUsageText(el.textContent || '');
        if (parsed) return parsed;
      }
    }
    return null;
  }

  function findUsageFromTextNodes() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parsed = parseUsageText(node.textContent || '');
      if (parsed) return parsed;
    }
    return null;
  }

  function findResetText() {
    for (const selector of SELECTORS) {
      const els = document.querySelectorAll(selector);
      for (const el of els) {
        const match = (el.textContent || '').match(RESET_PATTERN);
        if (match) return match[1].trim();
      }
    }
    return null;
  }

  function applyAuthBackoff() {
    const delay = BACKOFF_STEPS_MS[Math.min(authErrorCount, BACKOFF_STEPS_MS.length - 1)];
    authErrorCount += 1;
    nextAllowedFetchTime = Date.now() + delay;
  }

  function getPreferredOrgId() {
    return new Promise((resolve) => {
      try {
        chrome.storage?.local?.get(['claudePreferredOrgId'], (data) => {
          resolve(data?.claudePreferredOrgId || null);
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function fetchUsageFromAPI() {
    try {
      const orgsResponse = await fetch('/api/organizations', { credentials: 'include' });
      if (!orgsResponse.ok) {
        if (orgsResponse.status === 401 || orgsResponse.status === 403 || orgsResponse.status === 429) {
          applyAuthBackoff();
        }
        return null;
      }
      const orgs = await orgsResponse.json();
      const preferredOrgId = await getPreferredOrgId();
      const selected = selectClaudeOrgAndPlan(orgs, preferredOrgId);
      if (!selected) return null;

      const { orgId, orgName, plan, allOrgs } = selected;
      try {
        chrome.storage?.local?.set({ claudeOrgs: allOrgs });
      } catch (_) {}

      const usageResponse = await fetch(`/api/organizations/${encodeURIComponent(orgId)}/usage`, {
        credentials: 'include',
      });
      if (!usageResponse.ok) {
        if (usageResponse.status === 401 || usageResponse.status === 403 || usageResponse.status === 429) {
          applyAuthBackoff();
        }
        return null;
      }
      const usageData = await usageResponse.json();
      if (!usageData || typeof usageData !== 'object') return null;

      authErrorCount = 0;
      nextAllowedFetchTime = 0;

      return {
        orgName,
        orgId,
        plan,
        five_hour: usageData.five_hour || null,
        seven_day: usageData.seven_day || null,
        seven_day_sonnet: usageData.seven_day_sonnet || null,
        seven_day_opus: usageData.seven_day_opus || null,
        extra_usage: usageData.extra_usage || null,
      };
    } catch (err) {
      console.debug('[AI Usage Tracker] API fetch failed:', err);
      return null;
    }
  }

  function sendIfChanged(payload) {
    const fp = canonicalFingerprint(payload);
    if (!fp || fp === lastSentFingerprint) return false;
    lastSentFingerprint = fp;
    lastSent = payload;
    chrome.runtime.sendMessage({ type: 'USAGE_UPDATE', payload }).catch(() => {});
    return true;
  }

  async function extractUsage(force = false) {
    const now = Date.now();
    const inBackoff = !force && now < nextAllowedFetchTime;
    const inCooldown = !force && (now - lastApiFetchTime <= API_COOLDOWN_MS);

    // During cooldown or auth backoff, return cached payload without running
    // expensive DOM scans or clobbering API data while Claude streams responses.
    if (inBackoff || inCooldown) {
      return lastSent;
    }

    lastApiFetchTime = now;
    const apiData = await fetchUsageFromAPI();
    if (apiData) {
      const metrics = [
        toFinitePct(apiData.five_hour?.utilization),
        toFinitePct(apiData.seven_day?.utilization),
        toFinitePct(apiData.seven_day_sonnet?.utilization),
        toFinitePct(apiData.seven_day_opus?.utilization),
      ].filter((v) => v != null);

      const maxPct = metrics.length ? Math.max(...metrics.map((v) => Math.round(v))) : null;
      const weeklyPct = toFinitePct(apiData.seven_day?.utilization);

      const payload = {
        source: 'api',
        orgName: apiData.orgName,
        orgId: apiData.orgId,
        five_hour: apiData.five_hour,
        seven_day: apiData.seven_day,
        seven_day_sonnet: apiData.seven_day_sonnet,
        seven_day_opus: apiData.seven_day_opus,
        extra_usage: apiData.extra_usage,
        pct: maxPct,
        used: weeklyPct != null ? Math.round(weeklyPct) : null,
        total: 100,
        resetText: formatResetText(apiData.seven_day?.resets_at),
        ts: now,
        plan: apiData.plan,
      };

      sendIfChanged(payload);
      return payload;
    }

    // Never overwrite active API data with generic DOM chat text matches
    if (lastSent?.source === 'api') return lastSent;

    const usage = findUsageFromSelectors() || findUsageFromTextNodes();
    if (!usage) return null;

    const { used, total } = usage;
    const payload = {
      source: 'dom',
      used,
      total,
      pct: Math.round((used / total) * 100),
      resetText: findResetText(),
      ts: now,
    };

    sendIfChanged(payload);
    return payload;
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg !== 'object' || sender?.id !== chrome.runtime.id) return undefined;
    if (msg.type === 'REQUEST_REFRESH') {
      extractUsage(Boolean(msg.force))
        .then((payload) => sendResponse({ success: Boolean(payload), payload }))
        .catch((err) => sendResponse({ success: false, error: String(err) }));
      return true;
    }
    return undefined;
  });

  function isAlive() {
    try { return Boolean(chrome.runtime?.id); } catch (_) { return false; }
  }

  let observerTimer = null;
  const observer = new MutationObserver(() => {
    if (!isAlive()) { cleanup(); return; }
    clearTimeout(observerTimer);
    observerTimer = setTimeout(() => extractUsage(false).catch(() => {}), 750);
  });
  const observerRoot = document.body || document.documentElement;
  if (observerRoot) {
    observer.observe(observerRoot, { childList: true, subtree: true });
  }

  const intervalId = setInterval(() => {
    if (!isAlive()) { cleanup(); return; }
    extractUsage(false).catch(() => {});
  }, 60_000);

  function cleanup() {
    observer.disconnect();
    clearInterval(intervalId);
    clearTimeout(observerTimer);
  }

  window.addEventListener('pagehide', cleanup, { once: true });
  extractUsage(true).catch(() => {});
})();
