// content_github.js — scrapes GitHub Copilot plan/credit/seat data strictly
// from /settings/billing* and /settings/copilot* routes with deduplication
// and clean lifecycle teardown.

(() => {
  'use strict';

  const { canonicalFingerprint, toFinitePct } = globalThis.AIUsageShared;

  const PLAN_PATTERNS = [
    { re: /\bcopilot\s+enterprise\b/i, type: 'Enterprise' },
    { re: /\bcopilot\s+for\s+enterprise\b/i, type: 'Enterprise' },
    { re: /\bcopilot\s+business\b/i, type: 'Business' },
    { re: /\bcopilot\s+for\s+business\b/i, type: 'Business' },
    { re: /\bcopilot\s+pro\+/i, type: 'Pro+' },
    { re: /\bcopilot\s+pro\b/i, type: 'Pro' },
    { re: /\bcopilot\s+individual\b/i, type: 'Individual' },
    { re: /\bcopilot\s+for\s+individuals?\b/i, type: 'Individual' },
    { re: /\bgithub\s+copilot\s+free\b/i, type: 'Free' },
    { re: /\bcopilot\s+free\b/i, type: 'Free' },
  ];

  const UPSELL_RE = /\b(try|upgrade\s+to|start\s+(?:a\s+)?free\s+trial|learn\s+more\s+about)\b/i;
  const BILLING_CONTEXT_RE = /(?:billing|renews?|next\s+payment|current\s+period|resets?\s+on|cycle\s+ends?|paid\s+through)/i;
  const DATE_PATTERN = /\b(\d{4}-\d{2}-\d{2}|[A-Z][a-z]{2,8}\.?\s+\d{1,2},?\s+\d{4}|\d{1,2}\s+[A-Z][a-z]{2,8}\.?\s+\d{4})\b/;

  const SCRAPE_COOLDOWN_MS = 10_000;
  let lastSent = null;
  let lastSentFingerprint = '';
  let lastScrapeTime = 0;

  function isCopilotSettingsRoute() {
    const path = window.location.pathname || '';
    return path.startsWith('/settings/billing') || path.startsWith('/settings/copilot');
  }

  function stripCommas(s) {
    const n = Number(String(s).replace(/,/g, ''));
    return Number.isFinite(n) ? n : NaN;
  }

  function getScopedRoot() {
    return document.querySelector('main, [role="main"], #settings-frame') || document.body;
  }

  function detectPlan(root) {
    const els = root.querySelectorAll(
      'h1,h2,h3,h4,[data-testid*="plan"],[data-testid*="copilot"],[class*="plan"],[class*="tier"],[class*="subscription"]'
    );
    for (const el of els) {
      const text = (el.textContent || '').trim();
      if (!text || text.length > 160 || UPSELL_RE.test(text)) continue;
      for (const { re, type } of PLAN_PATTERNS) {
        if (re.test(text)) return type;
      }
    }
    return null;
  }

  function parseIsoDate(raw) {
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return null;
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  function detectBillingDates(root) {
    let startDate = null;
    let endDate = null;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    const dates = [];
    while ((node = walker.nextNode())) {
      const txt = (node.textContent || '').trim();
      if (!txt || txt.length > 220 || !BILLING_CONTEXT_RE.test(txt)) continue;
      const m = txt.match(DATE_PATTERN);
      if (m) {
        const iso = parseIsoDate(m[1]);
        if (iso) dates.push(iso);
      }
    }

    if (dates.length >= 2) {
      startDate = dates[0];
      endDate = dates[dates.length - 1];
    } else if (dates.length === 1) {
      endDate = dates[0];
    }
    return { startDate, endDate };
  }

  function detectPct(root) {
    for (const bar of root.querySelectorAll('[data-testid*="copilot" i] [role="progressbar"], [aria-label*="copilot" i][role="progressbar"], [aria-label*="credit" i][role="progressbar"]')) {
      const now = parseFloat(bar.getAttribute('aria-valuenow'));
      const max = parseFloat(bar.getAttribute('aria-valuemax') || '100');
      if (Number.isFinite(now) && Number.isFinite(max) && max > 0) {
        return Math.max(0, Math.min(100, Math.round((now / max) * 100)));
      }
    }
    return null;
  }

  function detectSeats(rootText) {
    const t = typeof rootText === 'string' ? rootText : (rootText?.innerText || '');
    let m;
    if ((m = t.match(/(\d[\d,]*)\s*\/\s*(\d[\d,]*)\s*seats?/i))) {
      const used = stripCommas(m[1]);
      const total = stripCommas(m[2]);
      if (Number.isFinite(used) && Number.isFinite(total)) return { used, total };
    }
    if ((m = t.match(/(\d[\d,]*)\s+of\s+(\d[\d,]*)\s*seats?/i))) {
      const used = stripCommas(m[1]);
      const total = stripCommas(m[2]);
      if (Number.isFinite(used) && Number.isFinite(total)) return { used, total };
    }
    if ((m = t.match(/(\d[\d,]*)\s*seats?\s+(?:used|active)/i))) {
      const used = stripCommas(m[1]);
      if (Number.isFinite(used)) return { used, total: null };
    }
    return null;
  }

  function detectAiCredits(rootText) {
    const text = typeof rootText === 'string' ? rootText : (rootText?.innerText || '');
    const m = text.match(/(\d[\d,]*)\s*\/\s*(\d[\d,]*)\s+AI\s+credits/i)
      || text.match(/(\d[\d,]*)\s+of\s+(\d[\d,]*)\s+AI\s+credits/i);
    if (!m) return null;

    const used = stripCommas(m[1]);
    const total = stripCommas(m[2]);
    if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) return null;

    const resetMatch = text.match(/resets?\s+in\s+\d+\s+days?\s+on\s+([A-Za-z]+\.?\s+\d{1,2},?\s+\d{4})/i);
    const resetText = resetMatch ? `Resets on ${resetMatch[1]}` : null;
    return { used, total, resetText };
  }

  function detectSpend(root) {
    if (!window.location.pathname.startsWith('/settings/billing')) return null;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (/current\s+metered\s+usage/i.test(node.textContent || '')) {
        const card = node.parentElement?.closest('div,section,article') || node.parentElement;
        if (card) {
          const m = (card.innerText || card.textContent || '').match(/\$\s*([\d,]+\.?\d*)/);
          if (m) {
            const val = stripCommas(m[1]);
            if (Number.isFinite(val) && val >= 0 && val < 100000) {
              return { amount: parseFloat(val.toFixed(2)), currency: 'USD' };
            }
          }
        }
      }
    }
    return null;
  }

  async function extractUsage(force = false) {
    if (!isCopilotSettingsRoute()) return lastSent;

    const now = Date.now();
    if (!force && now - lastScrapeTime < SCRAPE_COOLDOWN_MS) return lastSent;
    lastScrapeTime = now;

    const root = getScopedRoot();
    if (!root) return null;

    const rootText = root.innerText || '';
    const planFromDOM = detectPlan(root);
    const { startDate, endDate } = detectBillingDates(root);
    const domPct = detectPct(root);
    const seats = detectSeats(rootText);
    const spend = detectSpend(root);
    const aiCredits = detectAiCredits(rootText);

    const hasMeaningfulData = Boolean(planFromDOM || domPct != null || seats || spend || aiCredits);
    if (!hasMeaningfulData) return null;

    const plan = { type: planFromDOM || 'Free', startDate, endDate };
    const PLAN_COSTS = { Pro: 10, 'Pro+': 39, Individual: 10, Business: 19, Enterprise: 39, Free: 0 };
    const subscriptionCost = PLAN_COSTS[plan.type] ?? 0;

    // Only compute percentage from real quota/credit counts or aria progressbars.
    // Never divide metered overage spend by base seat subscription cost.
    const creditPct = (aiCredits && toFinitePct(aiCredits.total) > 0)
      ? Math.min(100, Math.round((aiCredits.used / aiCredits.total) * 100))
      : null;
    const pct = creditPct ?? domPct ?? null;

    const payload = {
      source: 'github-dom',
      pct,
      subscriptionCost,
      plan,
      seats,
      spend,
      aiCredits,
      ts: now,
    };

    const fp = canonicalFingerprint(payload);
    if (fp && fp !== lastSentFingerprint) {
      lastSentFingerprint = fp;
      lastSent = payload;
      chrome.runtime.sendMessage({ type: 'COPILOT_USAGE_UPDATE', payload }).catch(() => {});
    }
    return payload;
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg !== 'object' || sender?.id !== chrome.runtime.id) return undefined;
    if (msg.type === 'REQUEST_COPILOT_REFRESH') {
      extractUsage(true)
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
    if (!isCopilotSettingsRoute()) return;
    clearTimeout(observerTimer);
    observerTimer = setTimeout(() => extractUsage(false).catch(() => {}), 750);
  });
  const observerRoot = document.body || document.documentElement;
  if (observerRoot) {
    observer.observe(observerRoot, { childList: true, subtree: true });
  }

  const intervalId = setInterval(() => {
    if (!isAlive()) { cleanup(); return; }
    if (!isCopilotSettingsRoute()) return;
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
