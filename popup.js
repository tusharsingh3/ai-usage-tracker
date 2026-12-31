// popup.js — Extension popup UI with safe HTML escaping, WCAG 2.1 AA ARIA
// semantics, centralized state reads, non-destructive error banners,
// sparklines/timestamps on all tabs, and monthly spend summary.

(() => {
  'use strict';

  const {
    SERVICE_LABELS,
    esc,
    sanitizeClassToken,
    clampPct,
    toFinitePct,
    formatResetText,
    timeAgo,
    estimateMonthlySpend,
  } = globalThis.AIUsageShared;

  const POPUP_KEYS = [
    'usage',
    'copilotUsage',
    'usageByService',
    'activeService',
    'theme',
    'showCopilot',
    'showChatGPT',
    'showCodex',
    'defaultHero',
    'usageHistory',
    'customPlanCosts',
    'monthlyBudgetUsd',
  ];

  const refreshIcon = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 4v6h-6"></path><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>`;
  const sunIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>`;
  const moonIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>`;

  let lastErrorMessage = '';
  let lastErrorTimer = null;
  let isRefreshing = false;

  function formatDate(dateString) {
    if (!dateString) return '—';
    const date = new Date(dateString);
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  }

  function getColorForPct(pct) {
    const safe = clampPct(pct) ?? 0;
    if (safe < 50) return { bar: 'linear-gradient(90deg, #1D9E75, #34d399)', circle: '#1D9E75' };
    if (safe < 80) return { bar: 'linear-gradient(90deg, #BA7517, #fbbf24)', circle: '#BA7517' };
    return { bar: 'linear-gradient(90deg, #E24B4A, #f87171)', circle: '#E24B4A' };
  }

  function buildSparklineSvg(points, color) {
    if (!Array.isArray(points) || points.length < 2) return '';
    const w = 120;
    const h = 22;
    const coords = points.map((p, i) => {
      const x = (i / (points.length - 1)) * w;
      const pct = clampPct(p?.pct) ?? 0;
      const y = h - (pct / 100) * (h - 2) - 1;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    return `<svg class="sparkline-svg" width="100%" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
      <polyline fill="none" stroke="${esc(color)}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" points="${coords}"/>
    </svg>`;
  }

  function buildProgressBar(pct, label) {
    const safePct = clampPct(pct) ?? 0;
    const color = getColorForPct(safePct);
    return `<div class="progress-bar-container" role="progressbar" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${safePct}">
      <div class="progress-bar-fill" style="width: ${safePct}%; background: ${color.bar};"></div>
    </div>`;
  }

  function formatPaceHint(pct, resetsAt, windowHours) {
    const safePct = clampPct(pct);
    if (!resetsAt || !windowHours || safePct == null || safePct <= 0) return '';
    const targetMs = new Date(resetsAt).getTime();
    if (!Number.isFinite(targetMs)) return '';
    const remainingMs = targetMs - Date.now();
    const windowMs = windowHours * 3600 * 1000;
    if (remainingMs <= 0 || remainingMs >= windowMs) return '';
    const elapsedFraction = (windowMs - remainingMs) / windowMs;
    if (elapsedFraction < 0.08) return '';
    const projected = Math.round(safePct / elapsedFraction);
    if (projected > 100) return ` · On pace for ${Math.min(projected, 999)}%`;
    return '';
  }

  function showErrorBanner(message) {
    lastErrorMessage = message;
    clearTimeout(lastErrorTimer);
    lastErrorTimer = setTimeout(() => {
      lastErrorMessage = '';
      renderFromStorage();
    }, 3500);
    renderFromStorage();
  }

  function buildSpendSummaryHtml(usageByService, data) {
    const spend = estimateMonthlySpend(usageByService, data);
    if (spend.total <= 0) return '';
    const budget = toFinitePct(data?.monthlyBudgetUsd);
    const budgetText = budget != null && budget > 0 ? ` / $${budget.toFixed(0)} budget` : '';
    return `<div class="spend-summary">
      <span>Est. monthly AI spend</span>
      <strong>$${spend.total.toFixed(2)}${esc(budgetText)}</strong>
    </div>`;
  }

  function buildHeaderHtml(enabled, activeSvc, theme) {
    const tabs = enabled.map((service) => {
      const isActive = service === activeSvc;
      return `<button type="button" role="tab" aria-selected="${isActive}" tabindex="${isActive ? '0' : '-1'}" class="service-btn ${isActive ? 'active' : ''}" id="btn-${esc(service)}" data-service="${esc(service)}">${esc(SERVICE_LABELS[service] || service)}</button>`;
    }).join('');
    const isLight = theme === 'light';
    return `<div class="header">
      <div class="service-toggle" role="tablist" aria-label="AI services">${tabs}</div>
      <div class="header-right">
        <button type="button" class="privacy-badge" aria-label="Privacy information">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
          </svg>
          <span class="privacy-tooltip" role="tooltip">
            <strong>Privacy</strong>
            All data stored locally in Chrome. Nothing sent to any server. No analytics or tracking.
          </span>
        </button>
        <button type="button" id="theme-toggle" class="theme-toggle-btn" title="${isLight ? 'Switch to Dark Theme' : 'Switch to Light Theme'}" aria-label="Toggle Theme">
          ${isLight ? moonIcon : sunIcon}
        </button>
      </div>
    </div>`;
  }

  function buildFooterHtml(url, label, ts) {
    const updatedStr = ts ? `Updated ${timeAgo(ts)}` : '';
    return `<div class="footer-row">
      <button class="footer-link" id="settings-btn" type="button">Settings</button>
      ${updatedStr ? `<span title="Last refreshed">${esc(updatedStr)}</span>` : ''}
      <a class="footer-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)} →</a>
    </div>
    <div class="shortcut-hint">Shortcuts: 1–4 switch tabs · R refresh · T theme</div>`;
  }

  function buildRefreshButtonHtml(label) {
    return `<button class="btn-refresh${isRefreshing ? ' loading' : ''}" id="refresh-btn" type="button" ${isRefreshing ? 'disabled' : ''}>
      ${refreshIcon} <span>${esc(isRefreshing ? 'Refreshing...' : label)}</span>
    </button>`;
  }

  function buildClaudeBody(usage, options) {
    if (!usage) {
      return `<div class="bento-card">
        <div class="empty-view">
          <span>No usage data found yet.</span>
          <a href="https://claude.ai" target="_blank" rel="noopener noreferrer">Open claude.ai →</a>
        </div>
      </div>`;
    }

    const isApi = usage.source === 'api';
    const rawPct = clampPct(usage.pct) ?? 0;
    const rawUsed = toFinitePct(usage.used) ?? 0;
    const rawTotal = toFinitePct(usage.total) ?? 100;

    let topLabel = 'LIMIT USAGE';
    let topPct = rawPct;
    let topResetStr = usage.resetText ? `Resets in ${usage.resetText}` : 'Resets in —';
    let middleGridHtml = '';

    if (isApi) {
      const weeklyPct = clampPct(usage.seven_day?.utilization) ?? 0;
      const weeklyResetText = formatResetText(usage.seven_day?.resets_at);
      const weeklyResetStr = weeklyResetText ? `${weeklyResetText} left` : '—';

      const sessionPct = clampPct(usage.five_hour?.utilization) ?? 0;
      const sessionResetText = formatResetText(usage.five_hour?.resets_at);
      const sessionResetStr = sessionResetText ? `${sessionResetText} left` : '—';

      let modelLabel = usage.orgName || 'Workspace';
      let modelPct = weeklyPct;
      let modelResetAt = usage.seven_day?.resets_at;
      if (usage.seven_day_sonnet) {
        modelLabel = 'Sonnet Weekly';
        modelPct = clampPct(usage.seven_day_sonnet.utilization) ?? 0;
        modelResetAt = usage.seven_day_sonnet.resets_at;
      } else if (usage.seven_day_opus) {
        modelLabel = 'Opus Weekly';
        modelPct = clampPct(usage.seven_day_opus.utilization) ?? 0;
        modelResetAt = usage.seven_day_opus.resets_at;
      }
      const modelResetText = formatResetText(modelResetAt);
      const modelResetStr = modelResetText ? `${modelResetText} left` : '—';

      const defaultHero = options.defaultHero || 'session';
      let topResetAt = usage.five_hour?.resets_at;
      let topWindowHours = 5;

      topLabel = 'SESSION LIMIT';
      topPct = sessionPct;
      topResetStr = sessionResetText ? `Resets in ${sessionResetText}` : 'Resets in —';

      let leftLabel = 'Weekly';
      let leftPct = weeklyPct;
      let leftResetStr = weeklyResetStr;

      let rightLabel = modelLabel;
      let rightPct = modelPct;
      let rightResetStr = modelResetStr;

      const showWeeklyHero = defaultHero === 'weekly' || (defaultHero === 'highest' && weeklyPct > sessionPct && weeklyPct >= modelPct);
      const showModelHero = defaultHero === 'highest' && modelPct > sessionPct && modelPct > weeklyPct;

      if (showWeeklyHero) {
        topLabel = 'WEEKLY USAGE';
        topPct = weeklyPct;
        topResetAt = usage.seven_day?.resets_at;
        topWindowHours = 24 * 7;
        topResetStr = weeklyResetText ? `Resets in ${weeklyResetText}` : 'Resets in —';

        leftLabel = 'Session';
        leftPct = sessionPct;
        leftResetStr = sessionResetStr;
      } else if (showModelHero) {
        topLabel = `${modelLabel.toUpperCase()} LIMIT`;
        topPct = modelPct;
        topResetAt = modelResetAt;
        topWindowHours = 24 * 7;
        topResetStr = modelResetText ? `Resets in ${modelResetText}` : 'Resets in —';

        rightLabel = 'Session';
        rightPct = sessionPct;
        rightResetStr = sessionResetStr;
      }
      topResetStr += formatPaceHint(topPct, topResetAt, topWindowHours);

      const leftColor = getColorForPct(leftPct).circle;
      const rightColor = getColorForPct(rightPct).circle;
      const leftOffset = (113.1 - (113.1 * Math.min(leftPct, 100)) / 100).toFixed(1);
      const rightOffset = (113.1 - (113.1 * Math.min(rightPct, 100)) / 100).toFixed(1);

      middleGridHtml = `<div class="grid-row">
        <div class="bento-card">
          <span class="card-label" title="${esc(leftLabel)}">${esc(leftLabel)}</span>
          <div class="circle-card-content">
            <div class="circle-svg-wrap">
              <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true">
                <circle cx="22" cy="22" r="18" fill="none" stroke="var(--circle-empty)" stroke-width="4"/>
                <circle cx="22" cy="22" r="18" fill="none" stroke="${leftColor}" stroke-width="4" stroke-linecap="round" stroke-dasharray="113.1" stroke-dashoffset="${leftOffset}"/>
              </svg>
              <div class="circle-text-center">${leftPct}%</div>
            </div>
            <div class="circle-details">
              <span class="circle-val-text">${leftPct}%</span>
              <span class="circle-sub-text" title="${esc(leftResetStr)}">${esc(leftResetStr)}</span>
            </div>
          </div>
        </div>
        <div class="bento-card">
          <span class="card-label" title="${esc(rightLabel)}">${esc(rightLabel)}</span>
          <div class="circle-card-content">
            <div class="circle-svg-wrap">
              <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true">
                <circle cx="22" cy="22" r="18" fill="none" stroke="var(--circle-empty)" stroke-width="4"/>
                <circle cx="22" cy="22" r="18" fill="none" stroke="${rightColor}" stroke-width="4" stroke-linecap="round" stroke-dasharray="113.1" stroke-dashoffset="${rightOffset}"/>
              </svg>
              <div class="circle-text-center">${rightPct}%</div>
            </div>
            <div class="circle-details">
              <span class="circle-val-text">${rightPct}%</span>
              <span class="circle-sub-text" title="${esc(rightResetStr)}">${esc(rightResetStr)}</span>
            </div>
          </div>
        </div>
      </div>`;
    } else {
      const usageOffset = (113.1 - (113.1 * Math.min(rawPct, 100)) / 100).toFixed(1);
      const rem = Math.max(0, Math.round(rawTotal - rawUsed));
      const fallbackColor = getColorForPct(rawPct);

      middleGridHtml = `<div class="grid-row">
        <div class="bento-card">
          <span class="card-label">Used</span>
          <div class="circle-card-content">
            <div class="circle-svg-wrap">
              <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true">
                <circle cx="22" cy="22" r="18" fill="none" stroke="var(--circle-empty)" stroke-width="4"/>
                <circle cx="22" cy="22" r="18" fill="none" stroke="${fallbackColor.circle}" stroke-width="4" stroke-linecap="round" stroke-dasharray="113.1" stroke-dashoffset="${usageOffset}"/>
              </svg>
              <div class="circle-text-center">${rawPct}%</div>
            </div>
            <div class="circle-details">
              <span class="circle-val-text">${esc(Math.round(rawUsed))}/${esc(Math.round(rawTotal))}</span>
              <span class="circle-sub-text">messages</span>
            </div>
          </div>
        </div>
        <div class="bento-card">
          <span class="card-label">Remaining</span>
          <div class="circle-card-content">
            <div class="circle-details">
              <span class="circle-val-text" style="font-size: 22px;">${esc(rem)}</span>
              <span class="circle-sub-text">messages left</span>
            </div>
          </div>
        </div>
      </div>`;
    }

    const rawCredits = usage.extra_usage?.used_credits;
    const numericCredits = toFinitePct(rawCredits);
    const formattedCredits = numericCredits != null ? `$${numericCredits.toFixed(2)}` : (rawCredits ? `$${esc(rawCredits)}` : '$0.00');
    const chargesActive = numericCredits != null && numericCredits > 0;

    const plan = usage.plan || { type: 'Free', startDate: null, endDate: null, provider: null };
    const planType = plan.type || 'Free';
    const startDateStr = formatDate(plan.startDate);
    const endDateStr = formatDate(plan.endDate);

    let billingText = 'Active';
    if (planType === 'Free') billingText = '$0/mo';
    else if (planType === 'Pro') billingText = '$20/mo';
    else if (planType === 'Max 5x' || planType === 'Max') billingText = '$100/mo';
    else if (planType === 'Max 20x') billingText = '$200/mo';
    else if (planType === 'Team') billingText = '$30/mo';
    else if (planType === 'Enterprise') billingText = 'Custom';

    let dateSectionHtml = '';
    if (planType !== 'Free' && startDateStr === '—' && plan.provider) {
      const pLower = String(plan.provider).toLowerCase();
      let providerLabel = 'external provider';
      if (pLower.includes('apple') || pLower.includes('ios')) providerLabel = 'iOS app';
      else if (pLower.includes('android') || pLower.includes('google') || pLower.includes('play')) providerLabel = 'Android app';
      else if (pLower.includes('stripe') || pLower.includes('web')) providerLabel = 'web billing';

      dateSectionHtml = `<div class="plan-dates-warning">
        <span>Managed via ${esc(providerLabel)}. Billing dates are unavailable from the web API.</span>
      </div>`;
    } else {
      dateSectionHtml = `<div class="plan-dates">
        <div class="plan-date-col">
          <span class="date-label">Started</span>
          <span class="date-value">${esc(startDateStr)}</span>
        </div>
        <div class="plan-date-col">
          <span class="date-label">Ends</span>
          <span class="date-value">${esc(endDateStr)}</span>
        </div>
      </div>`;
    }

    const planBadgeClass = `plan-${sanitizeClassToken(planType, 'free')}`;
    const topColor = getColorForPct(topPct);
    const sparklineHtml = buildSparklineSvg(options.history, topColor.circle);

    return `<div class="bento-card">
        <span class="card-label">${esc(topLabel)}</span>
        <span class="weekly-value" style="color: ${topColor.circle}">${topPct}%</span>
        ${buildProgressBar(topPct, topLabel)}
        <span class="reset-text">${esc(topResetStr)}</span>
        ${sparklineHtml}
      </div>
      ${middleGridHtml}
      <div class="bento-card extra-charges-card">
        <div class="extra-charges-left">
          <span class="card-label">Extra Charges</span>
          <span class="extra-charges-val">${formattedCredits}</span>
        </div>
        <div class="extra-charges-badge${chargesActive ? ' charges-active' : ''}">
          ${chargesActive ? 'Charges active' : 'No charges'}
        </div>
      </div>
      <div class="bento-card plan-details-card">
        <span class="card-label">Plan Details</span>
        <div class="plan-details-content">
          <div class="plan-info-row">
            <span class="plan-type-badge ${planBadgeClass}">${esc(planType)}</span>
            <span class="plan-billing-cycle">${esc(billingText)}</span>
          </div>
          ${dateSectionHtml}
        </div>
      </div>`;
  }

  function buildCopilotBody(cu, history) {
    if (!cu) {
      return `<div class="bento-card">
        <div class="empty-view">
          <span>No Copilot data found yet.</span>
          <a href="https://github.com/settings/billing" target="_blank" rel="noopener noreferrer">Open GitHub Copilot settings →</a>
        </div>
      </div>`;
    }

    const plan = cu.plan || { type: 'Free', startDate: null, endDate: null };
    const planType = plan.type || 'Free';
    const planBadgeClass = `plan-${sanitizeClassToken(planType, 'free')}`;
    const costMap = { Free: '$0/mo', Pro: '$10/mo', 'Pro+': '$39/mo', Individual: '$10/mo', Business: '$19/seat/mo', Enterprise: '$39/seat/mo' };
    const billingText = costMap[planType] || 'Active';
    const startDateStr = formatDate(plan.startDate);
    const endDateStr = formatDate(plan.endDate);

    let topCardHtml = '';
    const usedCredits = toFinitePct(cu.aiCredits?.used);
    const totalCredits = toFinitePct(cu.aiCredits?.total);

    if (usedCredits != null && totalCredits != null && totalCredits > 0) {
      const creditPct = Math.max(0, Math.min(100, Math.round((usedCredits / totalCredits) * 100)));
      const topColor = getColorForPct(creditPct);
      const resetLine = cu.aiCredits.resetText || (endDateStr !== '—' ? `Resets on ${endDateStr}` : '');
      const sparklineHtml = buildSparklineSvg(history, topColor.circle);
      topCardHtml = `<div class="bento-card">
        <span class="card-label">AI USAGE</span>
        <span class="weekly-value" style="color: ${topColor.circle}">${esc(Math.round(usedCredits).toLocaleString())} / ${esc(Math.round(totalCredits).toLocaleString())}</span>
        ${buildProgressBar(creditPct, 'Copilot AI credits')}
        <span class="reset-text">${esc(`AI credits · ${creditPct}% used${resetLine ? ' · ' + resetLine : ''}`)}</span>
        ${sparklineHtml}
      </div>`;
    } else if (toFinitePct(cu.pct) != null) {
      const pct = clampPct(cu.pct) ?? 0;
      const topColor = getColorForPct(pct);
      const sparklineHtml = buildSparklineSvg(history, topColor.circle);
      topCardHtml = `<div class="bento-card">
        <span class="card-label">AI USAGE</span>
        <span class="weekly-value" style="color: ${topColor.circle}">${pct}%</span>
        ${buildProgressBar(pct, 'Copilot usage')}
        <span class="reset-text">Usage reported from GitHub settings</span>
        ${sparklineHtml}
      </div>`;
    } else if ((cu.subscriptionCost || 0) > 0) {
      topCardHtml = `<div class="bento-card">
        <span class="card-label">AI USAGE</span>
        <span class="weekly-value" style="font-size: 14px; color: var(--label-color);">No credit data yet</span>
        <span class="reset-text">Visit <a href="https://github.com/settings/billing" target="_blank" rel="noopener noreferrer" style="color:inherit;text-decoration:underline">GitHub billing</a> to load AI credits</span>
      </div>`;
    } else {
      topCardHtml = `<div class="bento-card">
        <span class="card-label">COPILOT PLAN</span>
        <span class="weekly-value" style="font-size: 18px; color: var(--text-white);">${esc(planType)}</span>
        <span class="reset-text">Free plan · no usage limits</span>
      </div>`;
    }

    const dateSectionHtml = (startDateStr !== '—' || endDateStr !== '—')
      ? `<div class="plan-dates">
          <div class="plan-date-col"><span class="date-label">Started</span><span class="date-value">${esc(startDateStr)}</span></div>
          <div class="plan-date-col"><span class="date-label">Renews</span><span class="date-value">${esc(endDateStr)}</span></div>
        </div>`
      : '';

    const planCardHtml = `<div class="bento-card plan-details-card">
      <span class="card-label">Plan Details</span>
      <div class="plan-details-content">
        <div class="plan-info-row">
          <span class="plan-type-badge ${planBadgeClass}">${esc(planType)}</span>
          <span class="plan-billing-cycle">${esc(billingText)}</span>
        </div>
        ${dateSectionHtml}
      </div>
    </div>`;

    if (cu.seats && toFinitePct(cu.seats.used) != null) {
      const sUsed = Math.round(Number(cu.seats.used));
      const sTotal = toFinitePct(cu.seats.total);
      const seatTotalText = sTotal != null ? String(Math.round(sTotal)) : '?';
      const seatPct = sTotal != null && sTotal > 0 ? Math.max(0, Math.min(100, Math.round((sUsed / sTotal) * 100))) : null;
      const seatColor = seatPct != null ? getColorForPct(seatPct).circle : 'var(--label-color)';
      const seatOffset = seatPct != null ? (113.1 - (113.1 * seatPct) / 100).toFixed(1) : '113.1';
      const seatsHtml = `<div class="bento-card">
        <span class="card-label">Seats</span>
        <div class="circle-card-content">
          <div class="circle-svg-wrap">
            <svg width="44" height="44" viewBox="0 0 44 44" aria-hidden="true">
              <circle cx="22" cy="22" r="18" fill="none" stroke="var(--circle-empty)" stroke-width="4"/>
              <circle cx="22" cy="22" r="18" fill="none" stroke="${seatColor}" stroke-width="4" stroke-linecap="round" stroke-dasharray="113.1" stroke-dashoffset="${seatOffset}"/>
            </svg>
            <div class="circle-text-center">${esc(`${sUsed}/${seatTotalText}`)}</div>
          </div>
          <div class="circle-details">
            <span class="circle-val-text">${esc(`${sUsed} / ${seatTotalText}`)}</span>
            <span class="circle-sub-text">seats used</span>
          </div>
        </div>
      </div>`;
      return `${topCardHtml}<div class="grid-row">${seatsHtml}${planCardHtml}</div>`;
    }

    return `${topCardHtml}${planCardHtml}`;
  }

  function buildOpenAIBody(service, data, history) {
    const name = service === 'codex' ? 'Codex' : 'ChatGPT';
    const usageUrl = service === 'codex' ? 'https://chatgpt.com/codex/settings/usage' : 'https://chatgpt.com/';

    if (!data || data.error === 'LOGIN_REQUIRED') {
      const message = data?.error === 'LOGIN_REQUIRED'
        ? 'Sign in to ChatGPT to load usage.'
        : `No ${name} data found yet.`;
      return `<div class="bento-card">
        <div class="empty-view">
          <span>${esc(message)}</span>
          <a href="${esc(usageUrl)}" target="_blank" rel="noopener noreferrer">Open ${esc(name)} →</a>
        </div>
      </div>`;
    }

    const limits = service === 'codex'
      ? Object.values(data.limits || {})
      : (Array.isArray(data.quotas) ? data.quotas : []);

    const cards = limits.length
      ? limits.map((limit, index) => {
          const pct = clampPct(limit?.utilization);
          const hasPct = pct != null;
          const color = getColorForPct(pct ?? 0);
          const reset = formatResetText(limit?.resetsAt);
          const used = toFinitePct(limit?.used);
          const total = toFinitePct(limit?.total);
          const count = used != null && total != null
            ? `${Math.round(used).toLocaleString()} / ${Math.round(total).toLocaleString()}`
            : `${pct}%`;
          const label = limit?.label || `Limit ${index + 1}`;
          const spark = index === 0 ? buildSparklineSvg(history, color.circle) : '';
          return `<div class="bento-card">
            <span class="card-label">${esc(label)}</span>
            <span class="weekly-value" style="color: ${color.circle}; font-size: 22px;">${hasPct ? esc(count) : '—'}</span>
            ${hasPct ? buildProgressBar(pct, label) : ''}
            <span class="reset-text">${esc(reset ? `Resets in ${reset}` : limit?.exhausted ? 'Limit reached' : 'Reset time unavailable')}</span>
            ${spark}
          </div>`;
        }).join('')
      : `<div class="bento-card">
          <div class="empty-view">
            <span>${esc(service === 'chatgpt' ? 'No measurable ChatGPT quota is exposed for this account. Plan details are still tracked.' : 'Codex usage is not available for this account.')}</span>
            ${buildSparklineSvg(history, '#5f6af8')}
          </div>
        </div>`;

    let credits = '';
    if (service === 'codex' && data.credits) {
      const bal = toFinitePct(data.credits.balance);
      const value = data.credits.unlimited ? 'Unlimited' : bal != null ? bal.toLocaleString() : 'Available';
      credits = `<div class="bento-card extra-charges-card">
        <div class="extra-charges-left">
          <span class="card-label">Credits</span>
          <span class="extra-charges-val">${esc(value)}</span>
        </div>
        <div class="extra-charges-badge">Local account data</div>
      </div>`;
    }

    const plan = data.plan || {};
    const planType = plan.type || 'Unknown';
    const planClass = sanitizeClassToken(planType, 'unknown');
    const planCard = `<div class="bento-card plan-details-card">
      <span class="card-label">Plan Details</span>
      <div class="plan-details-content">
        <div class="plan-info-row">
          <span class="plan-type-badge plan-${planClass}">${esc(planType)}</span>
          <span class="plan-billing-cycle">${plan.workspace ? esc(plan.workspace) : 'Personal workspace'}</span>
        </div>
      </div>
    </div>`;

    return `${cards}${credits}${planCard}`;
  }

  function triggerServiceRefresh(service) {
    if (isRefreshing) return;
    isRefreshing = true;
    lastErrorMessage = '';
    renderFromStorage();

    chrome.runtime.sendMessage({ type: 'TRIGGER_SERVICE_REFRESH', service })
      .then((response) => {
        isRefreshing = false;
        if (!response || !response.success) {
          if (response?.error === 'PAGE_REQUIRED') {
            const target = service === 'copilot' ? 'GitHub Copilot settings' : 'ChatGPT';
            showErrorBanner(`Open a ${target} tab first to refresh this service.`);
          } else if (response?.error === 'LOGIN_REQUIRED') {
            showErrorBanner('Sign in to the service in your browser and try again.');
          } else {
            showErrorBanner(`Failed to refresh ${SERVICE_LABELS[service] || service} usage.`);
          }
          return;
        }
        renderFromStorage();
      })
      .catch(() => {
        isRefreshing = false;
        showErrorBanner(`Could not contact background worker for ${SERVICE_LABELS[service] || service}.`);
      });
  }

  function bindTablistEvents(enabled) {
    const tablist = document.querySelector('.service-toggle');
    if (!tablist) return;

    tablist.querySelectorAll('.service-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const svc = btn.getAttribute('data-service');
        if (svc) {
          lastErrorMessage = '';
          chrome.storage.local.set({ activeService: svc });
        }
      });
    });

    tablist.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
      const buttons = Array.from(tablist.querySelectorAll('.service-btn'));
      if (!buttons.length) return;
      const currentIdx = buttons.indexOf(document.activeElement);
      let nextIdx = currentIdx;
      if (e.key === 'ArrowRight') nextIdx = (currentIdx + 1) % buttons.length;
      else if (e.key === 'ArrowLeft') nextIdx = (currentIdx - 1 + buttons.length) % buttons.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = buttons.length - 1;
      e.preventDefault();
      buttons[nextIdx].focus();
      const targetSvc = buttons[nextIdx].getAttribute('data-service');
      if (targetSvc && enabled.includes(targetSvc)) {
        chrome.storage.local.set({ activeService: targetSvc });
      }
    });
  }

  function renderUI(data) {
    const root = document.getElementById('root');
    if (!root) return;

    const prevScroll = document.documentElement.scrollTop || document.body.scrollTop || 0;
    const prevFocusId = document.activeElement?.id || null;

    const theme = data.theme === 'light' ? 'light' : 'dark';
    document.body.classList.toggle('light-theme', theme === 'light');

    const enabled = ['claude'];
    if (data.showChatGPT !== false) enabled.push('chatgpt');
    if (data.showCodex !== false) enabled.push('codex');
    if (data.showCopilot !== false) enabled.push('copilot');

    const svc = enabled.includes(data.activeService) ? data.activeService : 'claude';
    const usageByService = {
      claude: data.usageByService?.claude || data.usage || null,
      chatgpt: data.usageByService?.chatgpt || null,
      codex: data.usageByService?.codex || null,
      copilot: data.usageByService?.copilot || data.copilotUsage || null,
    };
    const historyByService = data.usageHistory && typeof data.usageHistory === 'object' ? data.usageHistory : {};

    let bodyHtml = '';
    let footerUrl = 'https://claude.ai';
    let footerLabel = 'Open Claude';
    let refreshLabel = 'Refresh Usage Data';

    if (svc === 'copilot') {
      bodyHtml = buildCopilotBody(usageByService.copilot, historyByService.copilot || []);
      footerUrl = 'https://github.com/settings/billing/ai_usage';
      footerLabel = 'Open Billing';
      refreshLabel = 'Refresh Copilot Data';
    } else if (svc === 'chatgpt' || svc === 'codex') {
      const name = svc === 'codex' ? 'Codex' : 'ChatGPT';
      bodyHtml = buildOpenAIBody(svc, usageByService[svc], historyByService[svc] || []);
      footerUrl = svc === 'codex' ? 'https://chatgpt.com/codex/settings/usage' : 'https://chatgpt.com/';
      footerLabel = `Open ${name}`;
      refreshLabel = `Refresh ${name} Data`;
    } else {
      bodyHtml = buildClaudeBody(usageByService.claude, {
        defaultHero: data.defaultHero || 'session',
        history: historyByService.claude || [],
      });
    }

    const bannerHtml = lastErrorMessage
      ? `<div class="status-banner" role="alert">${esc(lastErrorMessage)}</div>`
      : '';
    const spendHtml = buildSpendSummaryHtml(usageByService, data);
    const ts = usageByService[svc]?.ts || null;

    root.innerHTML = `<div class="app-container">
      ${buildHeaderHtml(enabled, svc, theme)}
      ${bannerHtml}
      ${bodyHtml}
      ${spendHtml}
      ${buildRefreshButtonHtml(refreshLabel)}
      ${buildFooterHtml(footerUrl, footerLabel, ts)}
    </div>`;

    bindTablistEvents(enabled);

    document.getElementById('theme-toggle')?.addEventListener('click', () => {
      const nextTheme = theme === 'light' ? 'dark' : 'light';
      chrome.storage.local.set({ theme: nextTheme }, () => renderFromStorage());
    });
    document.getElementById('settings-btn')?.addEventListener('click', () => {
      chrome.runtime.openOptionsPage();
    });
    document.getElementById('refresh-btn')?.addEventListener('click', () => triggerServiceRefresh(svc));

    if (prevScroll > 0) {
      document.body.scrollTop = prevScroll;
      document.documentElement.scrollTop = prevScroll;
    }
    if (prevFocusId) {
      const el = document.getElementById(prevFocusId);
      if (el && typeof el.focus === 'function') el.focus();
    }
  }

  function renderFromStorage() {
    chrome.storage.local.get(POPUP_KEYS, (data) => renderUI(data || {}));
  }

  let renderTimer = null;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (POPUP_KEYS.some((key) => Boolean(changes[key]))) {
      clearTimeout(renderTimer);
      renderTimer = setTimeout(renderFromStorage, 120);
    }
  });

  // Initial draw
  renderFromStorage();

  // Keyboard shortcuts: 1-4 switch service tabs, r refresh active tab, t toggle theme
  document.addEventListener('keydown', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const key = e.key.toLowerCase();
    if (key === 'r') {
      document.getElementById('refresh-btn')?.click();
    } else if (key === 't') {
      document.getElementById('theme-toggle')?.click();
    } else if (['1', '2', '3', '4'].includes(key)) {
      const btns = document.querySelectorAll('.service-btn');
      const target = btns[Number(key) - 1];
      if (target) target.click();
    }
  });
})();
