// shared.js — Pure, zero-dependency utilities shared across background.js,
// content scripts, popup.js, options.js, and Node.js unit tests.

(function initAIUsageShared(root) {
  'use strict';

  const DEFAULT_REFRESH_MINUTES = 15;
  const VALID_REFRESH_INTERVALS = [5, 10, 15, 20, 25, 30];
  const VALID_RETENTION_DAYS = [7, 30, 90];
  const DEFAULT_RETENTION_DAYS = 30;
  const DEFAULT_THRESHOLDS = [50, 80, 100];
  const HISTORY_MIN_INTERVAL_MS = 5 * 60 * 1000;
  const RETENTION_MAX_POINTS = { 7: 168, 30: 360, 90: 360 };
  const SERVICE_IDS = ['claude', 'chatgpt', 'codex', 'copilot'];
  const SERVICE_LABELS = {
    claude: 'Claude',
    chatgpt: 'ChatGPT',
    codex: 'Codex',
    copilot: 'Copilot',
  };

  const VALID_THEMES = ['dark', 'light'];
  const VALID_BADGE_SERVICES = ['highest', 'active', 'claude', 'chatgpt', 'codex', 'copilot'];
  const VALID_BADGE_METRICS = ['highest', 'session', 'weekly'];
  const VALID_DEFAULT_HERO = ['session', 'weekly', 'highest'];

  const DEFAULT_PLAN_COSTS = {
    claude: { Free: 0, Pro: 20, 'Max 5x': 100, 'Max 20x': 200, Max: 100, Team: 30, Enterprise: 0 },
    chatgpt: { Free: 0, Plus: 20, Pro: 200, Team: 25, Enterprise: 0 },
    codex: { Free: 0, Plus: 20, Pro: 200, Team: 25, Enterprise: 0 },
    copilot: { Free: 0, Individual: 10, Pro: 10, 'Pro+': 39, Business: 19, Enterprise: 39 },
  };

  const SETTINGS_KEYS = [
    'refreshInterval',
    'theme',
    'notify50',
    'notify80',
    'notify100',
    'notifyReset',
    'quietHoursEnabled',
    'quietHoursStart',
    'quietHoursEnd',
    'showCopilot',
    'showChatGPT',
    'showCodex',
    'badgeService',
    'badgeMetric',
    'defaultHero',
    'historyRetentionDays',
    'monthlyBudgetUsd',
    'budgetAlertsEnabled',
    'customPlanCosts',
    'claudePreferredOrgId',
    'customThresholds',
    'storageSyncEnabled',
  ];

  const VOLATILE_FINGERPRINT_KEYS = new Set(['ts', 'lastUpdated', 'fetchedAt', 'debug_org']);

  function toFinitePct(value) {
    if (value == null || value === '' || typeof value === 'boolean') return null;
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
  }

  function clampPct(value) {
    const num = toFinitePct(value);
    if (num == null) return null;
    return Math.max(0, Math.min(100, Math.round(num)));
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeClassToken(str, fallback = 'unknown') {
    const cleaned = String(str ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return cleaned || fallback;
  }

  function safeCsvCell(value) {
    let text = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(text)) {
      text = `'${text}`;
    }
    if (/[",\r\n]/.test(text)) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  }

  function formatResetText(resetsAt, now = Date.now()) {
    if (!resetsAt) return null;
    const targetMs = new Date(resetsAt).getTime();
    const rawDiff = targetMs - now;
    if (!Number.isFinite(rawDiff) || rawDiff <= 0) return '0m';

    const diff = Math.round(rawDiff / 60000) * 60000;
    if (!Number.isFinite(diff) || diff <= 0) return '0m';

    const d = Math.floor(diff / (24 * 3600 * 1000));
    const h = Math.floor((diff % (24 * 3600 * 1000)) / (3600 * 1000));
    const m = Math.floor((diff % (3600 * 1000)) / (60 * 1000));

    const parts = [];
    if (d > 0) parts.push(`${d}d`);
    if (h > 0) parts.push(`${h}h`);
    if (m > 0 || parts.length === 0) parts.push(`${m}m`);
    return parts.join(' ');
  }

  function formatToolbarTime(resetsAt, now = Date.now()) {
    if (!resetsAt) return null;
    const targetMs = new Date(resetsAt).getTime();
    const rawDiff = targetMs - now;
    if (!Number.isFinite(rawDiff) || rawDiff <= 0) return null;

    const diff = Math.round(rawDiff / 60000) * 60000;
    if (!Number.isFinite(diff) || diff <= 0) return null;

    const d = Math.floor(diff / (24 * 3600 * 1000));
    const h = Math.floor((diff % (24 * 3600 * 1000)) / (3600 * 1000));
    const m = Math.floor((diff % (3600 * 1000)) / (60 * 1000));

    const parts = [];
    if (d > 0) parts.push(`${d} ${d === 1 ? 'Day' : 'Days'}`);
    if (h > 0) parts.push(`${h} ${h === 1 ? 'Hour' : 'Hours'}`);
    if (m > 0 || parts.length === 0) parts.push(`${m} ${m === 1 ? 'Min' : 'Mins'}`);
    return parts.join(' ');
  }

  function timeAgo(ts, now = Date.now()) {
    const num = toFinitePct(ts);
    if (num == null) return '';
    const diff = Math.max(0, Math.round((now - num) / 1000));
    if (diff < 60) return 'just now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
  }

  function parseMinutesOfDay(hhmm, fallback) {
    if (typeof hhmm !== 'string' || !/^\d{2}:\d{2}$/.test(hhmm)) return fallback;
    const [h, m] = hhmm.split(':').map(Number);
    if (h < 0 || h > 23 || m < 0 || m > 59) return fallback;
    return h * 60 + m;
  }

  function isWithinQuietHours(startStr, endStr, now = new Date()) {
    const start = parseMinutesOfDay(startStr, 22 * 60);
    const end = parseMinutesOfDay(endStr, 8 * 60);
    if (start === end) return false;
    const cur = now.getHours() * 60 + now.getMinutes();
    return start < end ? (cur >= start && cur < end) : (cur >= start || cur < end);
  }

  function canonicalizeValue(value) {
    if (Array.isArray(value)) {
      return value.map(canonicalizeValue);
    }
    if (value && typeof value === 'object') {
      const out = {};
      for (const key of Object.keys(value).sort()) {
        if (VOLATILE_FINGERPRINT_KEYS.has(key)) continue;
        if (value[key] === undefined) continue;
        out[key] = canonicalizeValue(value[key]);
      }
      return out;
    }
    return value;
  }

  function canonicalFingerprint(payload) {
    if (payload == null) return '';
    return JSON.stringify(canonicalizeValue(payload));
  }

  function stripDebugOrg(payload) {
    if (!payload || typeof payload !== 'object') return payload;
    if (!Object.prototype.hasOwnProperty.call(payload, 'debug_org')) return payload;
    const clone = { ...payload };
    delete clone.debug_org;
    return clone;
  }

  function classifyClaudeOrg(org) {
    const sub = org?.active_billing_subscription || org?.subscription || {};
    const capabilities = Array.isArray(org?.capabilities) ? org.capabilities : [];
    const tierRaw = sub.tier || org?.pricing_tier || org?.tier || '';
    const tier = typeof tierRaw === 'string' ? tierRaw.toLowerCase() : '';
    const hasCap = (needle) => capabilities.some(
      (c) => typeof c === 'string' && c.toLowerCase().includes(needle)
    );

    let type = 'Free';
    let rank = 0;
    if (tier.includes('enterprise') || hasCap('enterprise')) {
      type = 'Enterprise';
      rank = 4;
    } else if (tier.includes('team') || hasCap('team')) {
      type = 'Team';
      rank = 3;
    } else if (tier.includes('max_20x') || tier.includes('max 20x') || hasCap('max_20x')) {
      type = 'Max 20x';
      rank = 2.6;
    } else if (tier.includes('max_5x') || tier.includes('max 5x') || hasCap('max_5x')) {
      type = 'Max 5x';
      rank = 2.4;
    } else if (tier.includes('max') || hasCap('max')) {
      type = 'Max';
      rank = 2.2;
    } else if (tier.includes('pro') || hasCap('pro')) {
      type = 'Pro';
      rank = 2;
    } else if (tier) {
      type = tier.charAt(0).toUpperCase() + tier.slice(1);
      rank = 1;
    }

    return {
      org,
      sub,
      type,
      rank,
      id: typeof org?.uuid === 'string' && org.uuid.trim() ? org.uuid.trim() : null,
      name: typeof org?.name === 'string' && org.name.trim() ? org.name.trim() : 'Claude Limits',
    };
  }

  function selectClaudeOrgAndPlan(orgs, preferredOrgId = null) {
    if (!Array.isArray(orgs) || orgs.length === 0) return null;
    const classified = orgs
      .filter((o) => o && typeof o === 'object')
      .map(classifyClaudeOrg)
      .filter((entry) => Boolean(entry.id));

    if (classified.length === 0) return null;

    let selected = null;
    if (preferredOrgId) {
      selected = classified.find((entry) => entry.id === preferredOrgId) || null;
    }
    if (!selected) {
      selected = classified.reduce((best, entry) => (entry.rank > best.rank ? entry : best), classified[0]);
    }

    const plan = {
      type: selected.type,
      startDate: selected.sub.current_period_start || selected.sub.start_date || null,
      endDate: selected.sub.current_period_end || selected.sub.end_date || null,
      provider: selected.sub.provider || selected.sub.payment_processor || null,
    };

    const allOrgs = classified.map(({ id, name, type }) => ({ id, name, planType: type }));

    return {
      chosenOrg: selected.org,
      orgId: selected.id,
      orgName: selected.name,
      plan,
      allOrgs,
    };
  }

  function shouldAppendHistoryPoint(list, nextPct, now = Date.now(), minIntervalMs = HISTORY_MIN_INTERVAL_MS) {
    const pct = clampPct(nextPct);
    if (pct == null) return false;
    if (!Array.isArray(list) || list.length === 0) return true;
    const last = list[list.length - 1];
    if (!last || !Number.isFinite(last.ts)) return true;
    if (Math.round(Number(last.pct)) !== pct) return true;
    return (now - last.ts) >= minIntervalMs;
  }

  function pruneAndDownsampleHistory(list, retentionDays = DEFAULT_RETENTION_DAYS, now = Date.now()) {
    if (!Array.isArray(list) || list.length === 0) return [];
    const safeDays = VALID_RETENTION_DAYS.includes(Number(retentionDays))
      ? Number(retentionDays)
      : DEFAULT_RETENTION_DAYS;
    const cutoff = now - safeDays * 86400 * 1000;
    const maxPoints = RETENTION_MAX_POINTS[safeDays] || 360;

    const filtered = list
      .filter((item) => item && Number.isFinite(item.ts) && item.ts >= cutoff && toFinitePct(item.pct) != null)
      .map((item) => ({ ts: Math.round(item.ts), pct: clampPct(item.pct) }))
      .sort((a, b) => a.ts - b.ts);

    if (filtered.length <= maxPoints) return filtered;

    // Keep the most recent quarter raw; bucket older points by hour/day to stay bounded
    const rawKeepCount = Math.min(90, Math.floor(maxPoints / 2));
    const older = filtered.slice(0, filtered.length - rawKeepCount);
    const recent = filtered.slice(filtered.length - rawKeepCount);
    const bucketMs = safeDays >= 90 ? 6 * 3600 * 1000 : 3600 * 1000;

    const buckets = new Map();
    for (const pt of older) {
      const key = Math.floor(pt.ts / bucketMs) * bucketMs;
      const existing = buckets.get(key);
      if (!existing || pt.pct > existing.pct) {
        buckets.set(key, { ts: key, pct: pt.pct });
      }
    }

    const combined = [...Array.from(buckets.values()).sort((a, b) => a.ts - b.ts), ...recent];
    return combined.slice(-maxPoints);
  }

  function parseUrlHostAndPath(rawUrl) {
    try {
      const u = new URL(rawUrl);
      return { protocol: u.protocol, host: u.hostname, pathname: u.pathname };
    } catch (_) {
      return null;
    }
  }

  function isExtensionPageSender(sender, extensionOrigin) {
    if (!sender || typeof sender.url !== 'string' || !extensionOrigin) return false;
    try {
      const extUrl = new URL(extensionOrigin);
      const senderUrl = new URL(sender.url);
      if (senderUrl.protocol !== extUrl.protocol || senderUrl.origin !== extUrl.origin) {
        return false;
      }
      if (typeof sender.origin === 'string' && sender.origin !== extUrl.origin) {
        return false;
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function isAllowedMessageSender(sender, extensionId, extensionOrigin, service = null) {
    if (!sender || sender.id !== extensionId) return false;
    if (!service) {
      return isExtensionPageSender(sender, extensionOrigin);
    }
    if (isExtensionPageSender(sender, extensionOrigin)) return true;
    const tabUrl = sender.tab?.url || sender.url;
    if (typeof tabUrl !== 'string') return false;
    const parsed = parseUrlHostAndPath(tabUrl);
    if (!parsed || parsed.protocol !== 'https:') return false;
    if (service === 'claude') return parsed.host === 'claude.ai';
    if (service === 'chatgpt' || service === 'codex') return parsed.host === 'chatgpt.com';
    if (service === 'copilot') {
      return parsed.host === 'github.com' && parsed.pathname.startsWith('/settings/');
    }
    return false;
  }

  function isValidUsagePayload(service, payload) {
    if (!SERVICE_IDS.includes(service)) return false;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
    if (payload.pct != null && toFinitePct(payload.pct) == null) return false;
    if (payload.aiCredits != null) {
      if (typeof payload.aiCredits !== 'object') return false;
      if (payload.aiCredits.used != null && toFinitePct(payload.aiCredits.used) == null) return false;
      if (payload.aiCredits.total != null && toFinitePct(payload.aiCredits.total) == null) return false;
    }
    return true;
  }

  function parseThresholdsList(input) {
    const rawList = Array.isArray(input)
      ? input
      : typeof input === 'string'
        ? input.split(',').map((s) => s.trim()).filter(Boolean)
        : [];
    const parsed = rawList
      .map((v) => Number(v))
      .filter((n) => Number.isFinite(n) && n >= 1 && n <= 100)
      .map((n) => Math.round(n));
    return Array.from(new Set(parsed)).sort((a, b) => a - b);
  }

  function getThresholdsForService(service, settings = {}) {
    const custom = settings?.customThresholds;
    if (custom && typeof custom === 'object' && Array.isArray(custom[service]) && custom[service].length > 0) {
      const cleaned = parseThresholdsList(custom[service]);
      if (cleaned.length > 0) return cleaned;
    }
    if (Array.isArray(custom) && custom.length > 0) {
      const cleaned = parseThresholdsList(custom);
      if (cleaned.length > 0) return cleaned;
    }
    return DEFAULT_THRESHOLDS.slice();
  }

  function validateImportedSettings(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { valid: false, settings: {}, errors: ['Settings file must be a JSON object.'] };
    }

    const settings = {};
    const errors = [];
    const boolKeys = [
      'notify50', 'notify80', 'notify100', 'notifyReset',
      'quietHoursEnabled', 'showCopilot', 'showChatGPT', 'showCodex',
      'budgetAlertsEnabled', 'storageSyncEnabled',
    ];
    const enumMap = {
      theme: VALID_THEMES,
      badgeService: VALID_BADGE_SERVICES,
      badgeMetric: VALID_BADGE_METRICS,
      defaultHero: VALID_DEFAULT_HERO,
    };

    for (const key of SETTINGS_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(parsed, key)) continue;
      const val = parsed[key];

      if (key === 'refreshInterval') {
        const num = Number(val);
        if (!Number.isInteger(num) || !VALID_REFRESH_INTERVALS.includes(num)) {
          errors.push(`Invalid refreshInterval: must be one of ${VALID_REFRESH_INTERVALS.join(', ')}.`);
        } else {
          settings[key] = num;
        }
      } else if (key === 'historyRetentionDays') {
        const num = Number(val);
        if (!Number.isInteger(num) || !VALID_RETENTION_DAYS.includes(num)) {
          errors.push(`Invalid historyRetentionDays: must be one of ${VALID_RETENTION_DAYS.join(', ')}.`);
        } else {
          settings[key] = num;
        }
      } else if (key === 'monthlyBudgetUsd') {
        if (val == null || val === '') {
          settings[key] = null;
        } else if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 100000) {
          errors.push('Invalid monthlyBudgetUsd: must be a number between 0 and 100000.');
        } else {
          settings[key] = Math.round(val * 100) / 100;
        }
      } else if (key === 'quietHoursStart' || key === 'quietHoursEnd') {
        if (typeof val !== 'string' || parseMinutesOfDay(val, -1) < 0) {
          errors.push(`Invalid ${key}: expected HH:MM (24-hour format).`);
        } else {
          settings[key] = val;
        }
      } else if (boolKeys.includes(key)) {
        if (typeof val !== 'boolean') {
          errors.push(`Invalid ${key}: must be a boolean.`);
        } else {
          settings[key] = val;
        }
      } else if (Object.prototype.hasOwnProperty.call(enumMap, key)) {
        if (typeof val !== 'string' || !enumMap[key].includes(val)) {
          errors.push(`Invalid ${key}: must be one of ${enumMap[key].join(', ')}.`);
        } else {
          settings[key] = val;
        }
      } else if (key === 'claudePreferredOrgId') {
        if (val == null || val === '') {
          settings[key] = null;
        } else if (typeof val !== 'string' || val.length > 128) {
          errors.push('Invalid claudePreferredOrgId: must be a string.');
        } else {
          settings[key] = val.trim();
        }
      } else if (key === 'customPlanCosts') {
        if (!val || typeof val !== 'object' || Array.isArray(val)) {
          errors.push('Invalid customPlanCosts: must be an object.');
        } else {
          const cleanCosts = {};
          for (const svc of SERVICE_IDS) {
            if (Object.prototype.hasOwnProperty.call(val, svc) && val[svc] != null) {
              const n = Number(val[svc]);
              if (Number.isFinite(n) && n >= 0 && n <= 100000) {
                cleanCosts[svc] = Math.round(n * 100) / 100;
              } else {
                errors.push(`Invalid customPlanCosts.${svc}: must be a non-negative number.`);
              }
            }
          }
          settings[key] = cleanCosts;
        }
      } else if (key === 'customThresholds') {
        if (Array.isArray(val)) {
          const list = parseThresholdsList(val);
          if (list.length === 0) {
            errors.push('Invalid customThresholds: provide numbers between 1 and 100.');
          } else {
            settings[key] = list;
          }
        } else if (val && typeof val === 'object') {
          const map = {};
          for (const svc of SERVICE_IDS) {
            if (Array.isArray(val[svc])) {
              const list = parseThresholdsList(val[svc]);
              if (list.length > 0) map[svc] = list;
            }
          }
          settings[key] = map;
        } else if (val == null) {
          settings[key] = null;
        } else {
          errors.push('Invalid customThresholds: must be an array or object.');
        }
      }
    }

    if (errors.length > 0) {
      return { valid: false, settings: {}, errors };
    }
    if (Object.keys(settings).length === 0) {
      return { valid: false, settings: {}, errors: ['No recognized settings keys found in JSON file.'] };
    }
    return { valid: true, settings, errors: [] };
  }

  function estimateMonthlySpend(usageByService = {}, settings = {}) {
    const customCosts = settings?.customPlanCosts && typeof settings.customPlanCosts === 'object'
      ? settings.customPlanCosts
      : {};
    const breakdown = {};
    let total = 0;

    // Resolve shared ChatGPT/Codex subscription base cost once (including explicit $0 overrides
    // and when only one of the two tabs is visible)
    const hasCustomChatGPT = Object.prototype.hasOwnProperty.call(customCosts, 'chatgpt')
      && customCosts.chatgpt !== '' && customCosts.chatgpt != null
      && Number.isFinite(Number(customCosts.chatgpt));
    const hasCustomCodex = Object.prototype.hasOwnProperty.call(customCosts, 'codex')
      && customCosts.codex !== '' && customCosts.codex != null
      && Number.isFinite(Number(customCosts.codex));
    let openAiBaseCounted = false;

    for (const service of SERVICE_IDS) {
      if (service === 'chatgpt' && settings.showChatGPT === false) continue;
      if (service === 'codex' && settings.showCodex === false) continue;
      if (service === 'copilot' && settings.showCopilot === false) continue;

      const payload = usageByService?.[service];
      const planType = payload?.plan?.type || 'Free';
      const defaultCost = DEFAULT_PLAN_COSTS[service]?.[planType] ?? 0;

      let baseCost = defaultCost;
      if (service === 'chatgpt' || service === 'codex') {
        if (openAiBaseCounted) {
          baseCost = 0;
        } else if (service === 'codex' && hasCustomCodex) {
          baseCost = Number(customCosts.codex);
          openAiBaseCounted = true;
        } else if (hasCustomChatGPT) {
          baseCost = Number(customCosts.chatgpt);
          openAiBaseCounted = true;
        } else if (service === 'chatgpt' && hasCustomCodex) {
          baseCost = Number(customCosts.codex);
          openAiBaseCounted = true;
        } else {
          baseCost = defaultCost;
          if (baseCost > 0) openAiBaseCounted = true;
        }
      } else if (Object.prototype.hasOwnProperty.call(customCosts, service)
        && customCosts[service] !== '' && customCosts[service] != null
        && Number.isFinite(Number(customCosts[service]))) {
        baseCost = Number(customCosts[service]);
      }

      let overage = 0;
      if (service === 'claude') {
        const credits = toFinitePct(payload?.extra_usage?.used_credits);
        if (credits != null && credits > 0) overage = credits;
      } else if (service === 'copilot') {
        const spend = toFinitePct(payload?.spend?.amount);
        if (spend != null && spend > 0) overage = spend;
      }

      const svcTotal = Math.round((baseCost + overage) * 100) / 100;
      breakdown[service] = {
        planType,
        baseCost: Math.round(baseCost * 100) / 100,
        overage: Math.round(overage * 100) / 100,
        total: svcTotal,
      };
      total += svcTotal;
    }

    return {
      total: Math.round(total * 100) / 100,
      currency: 'USD',
      breakdown,
    };
  }

  function createStorageQueue() {
    let chain = Promise.resolve();
    return function enqueue(fn) {
      const next = chain.then(() => fn(), () => fn());
      chain = next.catch(() => {});
      return next;
    };
  }

  const api = {
    DEFAULT_REFRESH_MINUTES,
    VALID_REFRESH_INTERVALS,
    VALID_RETENTION_DAYS,
    DEFAULT_RETENTION_DAYS,
    DEFAULT_THRESHOLDS,
    HISTORY_MIN_INTERVAL_MS,
    RETENTION_MAX_POINTS,
    SERVICE_IDS,
    SERVICE_LABELS,
    DEFAULT_PLAN_COSTS,
    SETTINGS_KEYS,
    toFinitePct,
    clampPct,
    esc,
    sanitizeClassToken,
    safeCsvCell,
    formatResetText,
    formatToolbarTime,
    timeAgo,
    parseMinutesOfDay,
    isWithinQuietHours,
    canonicalFingerprint,
    stripDebugOrg,
    classifyClaudeOrg,
    selectClaudeOrgAndPlan,
    shouldAppendHistoryPoint,
    pruneAndDownsampleHistory,
    isExtensionPageSender,
    isAllowedMessageSender,
    isValidUsagePayload,
    parseThresholdsList,
    getThresholdsForService,
    validateImportedSettings,
    estimateMonthlySpend,
    createStorageQueue,
  };

  root.AIUsageShared = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
