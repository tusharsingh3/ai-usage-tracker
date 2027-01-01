const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const shared = require('../shared.js');
const providers = require('../providers.js');

describe('numeric coercion & clamping (BUG-03)', () => {
  it('does not coerce null, undefined, empty string, or booleans to 0', () => {
    assert.equal(shared.toFinitePct(null), null);
    assert.equal(shared.toFinitePct(undefined), null);
    assert.equal(shared.toFinitePct(''), null);
    assert.equal(shared.toFinitePct(false), null);
    assert.equal(shared.toFinitePct(true), null);
    assert.equal(shared.toFinitePct(NaN), null);
    assert.equal(shared.toFinitePct(Infinity), null);
    assert.equal(shared.toFinitePct('not-a-number'), null);
  });

  it('preserves real 0 and finite numbers', () => {
    assert.equal(shared.toFinitePct(0), 0);
    assert.equal(shared.toFinitePct('0'), 0);
    assert.equal(shared.toFinitePct(42.6), 42.6);
    assert.equal(shared.clampPct(42.6), 43);
    assert.equal(shared.clampPct(-10), 0);
    assert.equal(shared.clampPct(150), 100);
    assert.equal(shared.clampPct(null), null);
  });
});

describe('HTML, class token, and CSV escaping (SEC-02, SEC-05)', () => {
  it('escapes HTML special chars including single and double quotes', () => {
    assert.equal(
      shared.esc('<img src=x onerror="alert(\'x\')">&'),
      '&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;'
    );
  });

  it('sanitizes dynamic CSS class tokens', () => {
    assert.equal(shared.sanitizeClassToken("Pro'; background:red"), 'pro-background-red');
    assert.equal(shared.sanitizeClassToken('Max 20x'), 'max-20x');
    assert.equal(shared.sanitizeClassToken('!!!', 'fallback'), 'fallback');
  });

  it('quotes CSV cells and neutralizes formula injection prefixes', () => {
    assert.equal(shared.safeCsvCell('=CMD|"/C calc"!A0'), '"\'=CMD|""/C calc""!A0"');
    assert.equal(shared.safeCsvCell('+123'), "'+123");
    assert.equal(shared.safeCsvCell('-123'), "'-123");
    assert.equal(shared.safeCsvCell('@SUM(A1)'), "'@SUM(A1)");
    assert.equal(shared.safeCsvCell('claude'), 'claude');
    assert.equal(shared.safeCsvCell('a,b'), '"a,b"');
  });
});

describe('time formatting & quiet hours (BUG-04, BUG-11)', () => {
  const base = Date.UTC(2026, 5, 1, 12, 0, 0);

  it('returns safe fallbacks on invalid or past dates instead of NaNm', () => {
    assert.equal(shared.formatResetText('not-a-date', base), '0m');
    assert.equal(shared.formatToolbarTime('not-a-date', base), null);
    assert.equal(shared.formatResetText(null, base), null);
    assert.equal(shared.formatToolbarTime(new Date(base - 1000).toISOString(), base), null);
  });

  it('formats future reset windows cleanly', () => {
    const twoHours = new Date(base + 2 * 3600_000 + 15 * 60_000).toISOString();
    assert.equal(shared.formatResetText(twoHours, base), '2h 15m');
    assert.equal(shared.formatToolbarTime(twoHours, base), '2 Hours 15 Mins');
  });

  it('formats days in timeAgo', () => {
    assert.equal(shared.timeAgo(base - 20_000, base), 'just now');
    assert.equal(shared.timeAgo(base - 5 * 60_000, base), '5m ago');
    assert.equal(shared.timeAgo(base - 3 * 3600_000, base), '3h ago');
    assert.equal(shared.timeAgo(base - 3 * 86400_000, base), '3d ago');
  });

  it('handles overnight wrap-around and equal start/end in quiet hours', () => {
    assert.equal(shared.isWithinQuietHours('22:00', '08:00', new Date(2026, 5, 1, 23, 30)), true);
    assert.equal(shared.isWithinQuietHours('22:00', '08:00', new Date(2026, 5, 1, 6, 0)), true);
    assert.equal(shared.isWithinQuietHours('22:00', '08:00', new Date(2026, 5, 1, 14, 0)), false);
    assert.equal(shared.isWithinQuietHours('08:00', '08:00', new Date(2026, 5, 1, 8, 0)), false);
  });
});

describe('payload deduplication & Claude multi-org selection (BUG-05, BUG-06, SEC-04)', () => {
  it('produces identical fingerprints when only ts or debug_org changes', () => {
    const a = { source: 'api', pct: 42, ts: 1000, debug_org: { secret: 1 }, b: 2, a: 1 };
    const b = { a: 1, b: 2, pct: 42, source: 'api', ts: 999999, debug_org: { secret: 2 } };
    assert.equal(shared.canonicalFingerprint(a), shared.canonicalFingerprint(b));
  });

  it('strips debug_org cleanly', () => {
    const cleaned = shared.stripDebugOrg({ source: 'api', pct: 10, debug_org: { email: 'a@b.com' } });
    assert.equal('debug_org' in cleaned, false);
    assert.equal(cleaned.pct, 10);
  });

  it('selects highest-tier org and returns matching orgId/plan', () => {
    const orgs = [
      { uuid: 'free-1', name: 'Personal', capabilities: [null, 'chat'] },
      { uuid: 'team-2', name: 'Acme Team', subscription: { tier: 'team', provider: 'stripe' }, capabilities: ['claude_team'] },
    ];
    const selected = shared.selectClaudeOrgAndPlan(orgs);
    assert.equal(selected.orgId, 'team-2');
    assert.equal(selected.orgName, 'Acme Team');
    assert.equal(selected.plan.type, 'Team');
    assert.equal(selected.allOrgs.length, 2);

    const preferred = shared.selectClaudeOrgAndPlan(orgs, 'free-1');
    assert.equal(preferred.orgId, 'free-1');
  });

  it('guards against non-array org responses', () => {
    assert.equal(shared.selectClaudeOrgAndPlan(null), null);
    assert.equal(shared.selectClaudeOrgAndPlan({}), null);
    assert.equal(shared.selectClaudeOrgAndPlan([]), null);
  });
});

describe('history throttle, retention & downsampling (BUG-05, Phase 4)', () => {
  const now = Date.UTC(2026, 5, 10, 12, 0, 0);

  it('throttles duplicate flat points within 5 minutes', () => {
    const list = [{ ts: now - 30_000, pct: 50 }];
    assert.equal(shared.shouldAppendHistoryPoint(list, 50, now), false);
    assert.equal(shared.shouldAppendHistoryPoint(list, 51, now), true);
    assert.equal(shared.shouldAppendHistoryPoint(list, 50, now + 6 * 60_000), true);
    assert.equal(shared.shouldAppendHistoryPoint(list, null, now), false);
  });

  it('prunes points older than retentionDays and bounds total length', () => {
    const oldPt = { ts: now - 40 * 86400_000, pct: 10 };
    const keepPt = { ts: now - 2 * 86400_000, pct: 55 };
    const pruned = shared.pruneAndDownsampleHistory([oldPt, keepPt], 30, now);
    assert.equal(pruned.length, 1);
    assert.equal(pruned[0].pct, 55);
  });
});

describe('sender authorization & settings validation (SEC-03, SEC-05)', () => {
  const extId = 'abcdef';
  const extOrigin = 'chrome-extension://abcdef/';

  it('restricts privileged messages strictly to extension pages', () => {
    assert.equal(shared.isAllowedMessageSender({ id: extId, url: `${extOrigin}popup.html` }, extId, extOrigin), true);
    assert.equal(
      shared.isAllowedMessageSender(
        { id: extId, url: `${extOrigin}options.html`, tab: { id: 7, url: `${extOrigin}options.html` } },
        extId,
        extOrigin
      ),
      true
    );
    assert.equal(
      shared.isAllowedMessageSender(
        { id: extId, url: 'https://claude.ai/chat', tab: { id: 3, url: 'https://claude.ai/chat' } },
        extId,
        extOrigin
      ),
      false
    );
    assert.equal(shared.isAllowedMessageSender({ id: extId, tab: { url: 'https://claude.ai/' } }, extId, extOrigin), false);
    assert.equal(shared.isAllowedMessageSender({ id: 'other', url: `${extOrigin}popup.html` }, extId, extOrigin), false);
  });

  it('binds service updates strictly to their matching origin host', () => {
    assert.equal(shared.isAllowedMessageSender({ id: extId, tab: { url: 'https://claude.ai/new' } }, extId, extOrigin, 'claude'), true);
    assert.equal(shared.isAllowedMessageSender({ id: extId, tab: { url: 'https://claude.ai/new' } }, extId, extOrigin, 'codex'), false);
    assert.equal(shared.isAllowedMessageSender({ id: extId, tab: { url: 'https://github.com/settings/billing' } }, extId, extOrigin, 'copilot'), true);
    assert.equal(shared.isAllowedMessageSender({ id: extId, tab: { url: 'https://github.com/user/repo' } }, extId, extOrigin, 'copilot'), false);
  });

  it('validates imported settings JSON strictly', () => {
    assert.equal(shared.validateImportedSettings([]).valid, false);
    assert.equal(shared.validateImportedSettings('str').valid, false);
    assert.equal(shared.validateImportedSettings({ refreshInterval: -5 }).valid, false);
    assert.equal(shared.validateImportedSettings({ notify50: 'false' }).valid, false);
    assert.equal(shared.validateImportedSettings({ theme: 'neon' }).valid, false);

    const ok = shared.validateImportedSettings({
      refreshInterval: 10,
      theme: 'light',
      notify50: false,
      quietHoursStart: '23:00',
      historyRetentionDays: 90,
      monthlyBudgetUsd: 120,
      customThresholds: [60, 85, 95],
    });
    assert.equal(ok.valid, true);
    assert.equal(ok.settings.refreshInterval, 10);
    assert.equal(ok.settings.historyRetentionDays, 90);
  });
});

describe('serialized storage queue (BUG-02)', () => {
  it('serializes concurrent read-modify-write mutations without losing updates', async () => {
    const queue = shared.createStorageQueue();
    const state = {};
    const write = (key, val) => queue(async () => {
      const snap = { ...state };
      await new Promise((r) => setTimeout(r, 5));
      snap[key] = val;
      Object.assign(state, snap);
    });
    await Promise.all([write('chatgpt', 40), write('codex', 75)]);
    assert.deepEqual(state, { chatgpt: 40, codex: 75 });
  });
});

describe('roadmap: spend estimation, custom thresholds, provider registry', () => {
  it('estimates monthly AI spend including overrides and overages', () => {
    const spend = shared.estimateMonthlySpend({
      claude: { plan: { type: 'Pro' }, extra_usage: { used_credits: 5.5 } },
      chatgpt: { plan: { type: 'Plus' } },
      codex: { plan: { type: 'Plus' } },
      copilot: { plan: { type: 'Pro' }, spend: { amount: 2.25 } },
    }, { showChatGPT: true, showCodex: true, showCopilot: true });
    assert.equal(spend.total, 57.75);
  });

  it('applies ChatGPT/Codex override when ChatGPT is hidden or override is $0', () => {
    const hiddenChatGpt = shared.estimateMonthlySpend({
      claude: { plan: { type: 'Free' } },
      codex: { plan: { type: 'Pro' } },
    }, { showChatGPT: false, showCodex: true, showCopilot: false, customPlanCosts: { chatgpt: 15 } });
    assert.equal(hiddenChatGpt.breakdown.codex.baseCost, 15);
    assert.equal(hiddenChatGpt.total, 15);

    const zeroOverride = shared.estimateMonthlySpend({
      claude: { plan: { type: 'Free' } },
      chatgpt: { plan: { type: 'Plus' } },
      codex: { plan: { type: 'Plus' } },
    }, { showChatGPT: true, showCodex: true, showCopilot: false, customPlanCosts: { chatgpt: 0 } });
    assert.equal(zeroOverride.breakdown.chatgpt.baseCost, 0);
    assert.equal(zeroOverride.breakdown.codex.baseCost, 0);
    assert.equal(zeroOverride.total, 0);
  });

  it('supports custom per-service alert thresholds', () => {
    assert.deepEqual(shared.getThresholdsForService('claude', {}), [50, 80, 100]);
    assert.deepEqual(shared.getThresholdsForService('claude', { customThresholds: [70, 90] }), [70, 90]);
  });

  it('exposes active and roadmap provider adapters', () => {
    assert.equal(providers.getActiveAdapters().length, 4);
    assert.ok(providers.getRoadmapAdapters().some((a) => a.id === 'gemini'));
    assert.ok(providers.getRoadmapAdapters().some((a) => a.id === 'cursor'));
    assert.ok(providers.getRoadmapAdapters().some((a) => a.id === 'perplexity'));
  });
});
