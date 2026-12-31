// providers.js — Declarative Provider Adapter Registry (Phase 3 roadmap).
// Active providers run with default host_permissions; upcoming providers
// use optional_host_permissions so install permissions stay minimal.

(function initProviderRegistry(root) {
  'use strict';

  const PROVIDER_ADAPTERS = [
    {
      id: 'claude',
      label: 'Claude',
      status: 'active',
      mode: 'background-api',
      hostPatterns: ['https://claude.ai/*'],
      optionalHostPermission: null,
      usageUrl: 'https://claude.ai',
      description: 'Session & weekly limits, extra charges, and multi-org support.',
    },
    {
      id: 'chatgpt',
      label: 'ChatGPT',
      status: 'active',
      mode: 'background-session+dom',
      hostPatterns: ['https://chatgpt.com/*'],
      optionalHostPermission: null,
      usageUrl: 'https://chatgpt.com/',
      description: 'Account plan details and measurable model/tool quotas.',
    },
    {
      id: 'codex',
      label: 'Codex',
      status: 'active',
      mode: 'background-api',
      hostPatterns: ['https://chatgpt.com/*'],
      optionalHostPermission: null,
      usageUrl: 'https://chatgpt.com/codex/settings/usage',
      description: 'Session/weekly limits and credit balances fetched in the background.',
    },
    {
      id: 'copilot',
      label: 'GitHub Copilot',
      status: 'active',
      mode: 'dom-scoped',
      hostPatterns: ['https://github.com/settings/billing*', 'https://github.com/settings/copilot*'],
      optionalHostPermission: null,
      usageUrl: 'https://github.com/settings/billing',
      description: 'AI credits, seats, and billing cycle scraped from Copilot settings.',
    },
    {
      id: 'gemini',
      label: 'Google Gemini',
      status: 'roadmap',
      mode: 'optional-adapter',
      hostPatterns: ['https://gemini.google.com/*'],
      optionalHostPermission: 'https://gemini.google.com/*',
      usageUrl: 'https://gemini.google.com/',
      description: 'Adapter scaffold ready for opt-in Gemini quota tracking.',
    },
    {
      id: 'cursor',
      label: 'Cursor',
      status: 'roadmap',
      mode: 'optional-adapter',
      hostPatterns: ['https://www.cursor.com/*'],
      optionalHostPermission: 'https://www.cursor.com/*',
      usageUrl: 'https://www.cursor.com/settings',
      description: 'Adapter scaffold ready for fast-request and usage-based spend tracking.',
    },
    {
      id: 'perplexity',
      label: 'Perplexity',
      status: 'roadmap',
      mode: 'optional-adapter',
      hostPatterns: ['https://www.perplexity.ai/*'],
      optionalHostPermission: 'https://www.perplexity.ai/*',
      usageUrl: 'https://www.perplexity.ai/settings/account',
      description: 'Adapter scaffold ready for Pro search quota tracking.',
    },
    {
      id: 'anthropic_console',
      label: 'Anthropic Console (API)',
      status: 'roadmap',
      mode: 'optional-api-key',
      hostPatterns: ['https://console.anthropic.com/*'],
      optionalHostPermission: 'https://api.anthropic.com/*',
      usageUrl: 'https://console.anthropic.com/settings/billing',
      description: 'Adapter scaffold for read-only API billing & spend tracking.',
    },
    {
      id: 'openai_platform',
      label: 'OpenAI Platform (API)',
      status: 'roadmap',
      mode: 'optional-api-key',
      hostPatterns: ['https://platform.openai.com/*'],
      optionalHostPermission: 'https://api.openai.com/*',
      usageUrl: 'https://platform.openai.com/usage',
      description: 'Adapter scaffold for read-only API billing & credit tracking.',
    },
  ];

  const registry = {
    PROVIDER_ADAPTERS,
    getActiveAdapters() {
      return PROVIDER_ADAPTERS.filter((a) => a.status === 'active');
    },
    getRoadmapAdapters() {
      return PROVIDER_ADAPTERS.filter((a) => a.status === 'roadmap');
    },
    getAdapter(id) {
      return PROVIDER_ADAPTERS.find((a) => a.id === id) || null;
    },
  };

  root.AIUsageProviders = registry;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = registry;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
