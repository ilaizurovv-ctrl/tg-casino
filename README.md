# KorGram Casino

A mobile-first KorGram/Telegram Mini App prototype with virtual coins only.

## Stack
- Node.js 20 + Express
- PostgreSQL on Render
- Telegram Mini App `initData` validation (server-side)
- Responsive vanilla HTML/CSS/JS frontend

## Local development
1. Install Node.js 20+.
2. Run `npm install`.
3. Set `DEMO_MODE=true` and `NODE_ENV=development` for a local UI/API preview without a bot token.
4. Run `npm run dev` and open http://localhost:3000.

## Render
The `render.yaml` Blueprint defines a web service and PostgreSQL database. Set `BOT_TOKEN` as a secret environment variable after deployment. Never commit bot tokens or Mini App secrets.

## KorGram integration
The app currently expects a Telegram Web Apps-compatible `window.Telegram.WebApp.initData` value and validates it using the Bot API token. Confirm KorGram's exact Web Apps SDK and init-data signing specification before production use.

## Current milestone
- Responsive home screen and navigation
- Profile endpoint and PostgreSQL tables
- Virtual-coin balance display
- Mines round-start API prototype
- Other game screens are UI placeholders

No real-money deposits, withdrawals, transfers, or wagering are implemented. Do not enable payments or prizes without appropriate legal review and platform approval.
