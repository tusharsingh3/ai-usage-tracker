# AI Usage Tracker

A zero-dependency Chrome MV3 extension that tracks your **Claude**, **ChatGPT**, **Codex**, and **GitHub Copilot** usage limits, monthly spend estimates, and reset times locally — with no external backend or telemetry.

## What You Can Do (Customer Features & Options)

- **See All AI Quotas in One Popup:** Check your current session/weekly usage bars, plan tier, and exact reset countdowns for **Claude**, **ChatGPT**, **Codex**, and **GitHub Copilot** without opening multiple settings pages.
- **Glanceable Toolbar Badge:** Pin your highest usage, active tab, or favorite AI service right onto the Chrome toolbar icon (`highest`, `session`, or `weekly`).
- **Get Smart Alerts Before You Hit Limits:** Turn on notifications at `50%`, `80%`, `100%` (or custom percentages), reset alerts, monthly budget warnings, and overnight quiet hours so you aren't disturbed at night.
- **Track Monthly Spend & History:** View 7-day, 30-day, or 90-day usage sparklines and estimated monthly spend (with editable plan cost overrides), and export your history as **CSV** or **JSON**.
- **Customize Your View:** Show or hide individual service tabs, switch between Dark and Light mode, use keyboard shortcuts (`1`–`4`, `R` to refresh, `T` for theme), and back up or restore your settings as JSON.
- **100% Private & Local:** Everything stays on your device in Chrome local storage—no external servers or tracking.

## Features

- **Claude** — session & weekly limits, Sonnet/Opus weekly utilization, plan type, reset times, extra charges, multi-org selector
- **ChatGPT** — plan/workspace details and measurable model or tool quotas exposed by the current account UI
- **Codex** — background-first session and weekly limits, reset times, plan/workspace details, and available credits
- **GitHub Copilot** — AI credits, seats, billing spend, plan type, and cycle dates scraped from `/settings/billing*` and `/settings/copilot*`
- **Toolbar Badge** — shows highest enabled usage, active tab, or a pinned service with configurable metric (`highest` / `session` / `weekly`)
- **Alerts & Quiet Hours** — threshold alerts (50/80/100% or custom per-service thresholds), reset alerts, monthly budget alerts, and overnight quiet hours
- **History & Export** — configurable 7d/30d/90d downsampled retention, sparklines across all tabs, CSV/JSON history export, and validated settings import/export
- **Monthly Spend Estimate** — combines plan tiers (including editable overrides) with Claude extra charges and Copilot metered spend
- **Dark / Light Theme & Accessibility** — WCAG 2.1 AA contrast, keyboard tab navigation, focus rings, ARIA progressbars/live regions, and reduced-motion support
- **All Data Stays Local** — usage data is stored only in `chrome.storage.local` (opt-in `chrome.storage.sync` mirrors settings only)

## Supported Services

| Service | Data Source |
|---------|-------------|
| Claude (`claude.ai`) | `/api/organizations` & `/api/organizations/{id}/usage` via active browser session (`credentials: 'include'`) |
| ChatGPT (`chatgpt.com`) | Background session check + visible quota banners/dialogs when a `chatgpt.com` tab is open |
| Codex (`chatgpt.com`) | Background-first fetch from `/api/auth/session` + `/backend-api/wham/usage` |
| GitHub Copilot (`github.com`) | Scoped DOM scraping on `/settings/billing*` and `/settings/copilot*` pages |

ChatGPT does not expose one combined usage percentage across chat models and tools; the extension shows individual measurable quotas when exposed and never invents a combined number.

### Upcoming Provider Adapters (Scaffolded)

`providers.js` includes declarative adapter metadata using `optional_host_permissions` (never requested at install time) for:
- **Google Gemini** (`https://gemini.google.com/*`)
- **Cursor** (`https://www.cursor.com/*`)
- **Perplexity** (`https://www.perplexity.ai/*`)
- **Anthropic Console (API)** & **OpenAI Platform (API)**

## Installation

1. Clone or download this repo
2. Open `chrome://extensions`
3. Enable **Developer mode**
4. Click **Load unpacked** → select this folder (no build step required)

## Permissions

| Permission | Why |
|-----------|-----|
| `storage` | Saves usage data, settings, history, and theme locally |
| `alarms` | Schedules periodic background refresh (`refresh` alarm) |
| `notifications` | Shows quota, reset, and monthly budget alerts |
| `host_permissions: claude.ai` | Reads Claude orgs & usage from your active session |
| `host_permissions: chatgpt.com` | Reads ChatGPT session/quotas and Codex usage |
| `host_permissions: github.com` | Reads Copilot usage from `/settings/billing*` and `/settings/copilot*` |
| `optional_host_permissions` | Reserved for opt-in roadmap providers (not requested on install) |

> **Least privilege:** The broad `"tabs"` permission has been removed. Refreshing open `chatgpt.com` and `github.com/settings/*` tabs works using `host_permissions` alone.

## Keyboard Shortcuts

- `1`–`4`: Switch between enabled service tabs
- `ArrowLeft` / `ArrowRight` / `Home` / `End`: Navigate service tabs when focused
- `R`: Refresh active service
- `T`: Toggle Dark / Light theme

## Settings

Open the extension **Options** page to configure:
- Auto-refresh interval (`5` / `10` / `15` / `20` / `25` / `30` min)
- Toolbar badge service & metric, default Claude hero card, preferred Claude organization
- Tab visibility (ChatGPT, Codex, Copilot)
- Notification thresholds (`50%`, `80%`, `100%`), custom thresholds, reset alerts, quiet hours, and test notification
- Monthly AI budget alerts & custom plan cost overrides
- History retention (`7d` / `30d` / `90d`), CSV/JSON history export, clear history
- Settings JSON export/import (strict schema validation) and opt-in `chrome.storage.sync` for settings

## Development & Verification

```bash
# Syntax check all JavaScript files
npm run check

# Run unit tests (Node built-in test runner)
npm test

# Build a clean Chrome Web Store zip archive in dist/
npm run package
```

## Privacy

No data is collected, transmitted, or shared with third parties. Usage data is read from your active browser sessions and stored locally on your device only. Session tokens are used only in memory for account usage requests and are never persisted. Raw `/api/organizations` payloads (`debug_org`) are never stored.

## License

[MIT](LICENSE)
