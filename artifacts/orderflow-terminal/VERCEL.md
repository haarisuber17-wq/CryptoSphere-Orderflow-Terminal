# Vercel deployment settings

This repository is a pnpm workspace, so deploy the repository root and keep the
Vercel **Root Directory** set to `.`. The root `vercel.json` targets only the
Orderflow Terminal artifact.

The checked-in settings are:

- Framework preset: `Vite`
- Install command: `pnpm install --frozen-lockfile`
- Build command: `PORT=24981 BASE_PATH=/ pnpm --filter @workspace/orderflow-terminal run build`
- Output directory: `artifacts/orderflow-terminal/dist/public`
- Node.js: use the Vercel project default/current LTS

The app opens browser WebSocket connections to Binance Futures public streams.
Multi-timeframe bias is calculated in the browser for one searchable perpetual
symbol at a time, using Binance public REST data every 15 seconds. No Render
service or `VITE_API_BASE_URL` setting is required for this mode.

The browser-local bias updates only while the terminal is open. It does not
provide the previous all-market bias screener or depth-persistence analysis;
the persistent API service remains available as an optional paid deployment
through the root `render.yaml`.

Vercel does not proxy Binance data or execute orders. If Binance or a network
policy blocks its public endpoints, the terminal displays the data error.
