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
Vercel serves the static SPA. The perpetual bias engine maintains its own
continuous Binance market feeds and in-memory confirmation state, so it must
run as a persistent Node.js service, not as a Vercel serverless function.

## Deploy the bias API on Render

The root `render.yaml` is a Render Blueprint for the API service. In Render,
create a new Blueprint from this repository and deploy the
`cryptosphere-bias-api` service. It builds the workspace and runs
`@workspace/api-server`; Render supplies the `PORT` and the health check uses
`/api/healthz`. The Blueprint uses the paid `starter` plan so the service does
not sleep between requests; the free plan is not suitable for continuous
market-data streams. No database or API keys are required.

Set `VITE_API_BASE_URL` in the Vercel project's environment variables to the
deployed Render service's HTTPS origin, for example
`https://cryptosphere-bias-api.onrender.com`. Use only the origin (no trailing
slash and no `/api` path). Set it for Production (and Preview if needed), then
redeploy the frontend. The API's CORS middleware permits the browser requests
from the Vercel site.

For local development, leave `VITE_API_BASE_URL` unset; Vite proxies `/api`
requests to `API_SERVER_URL` or `http://127.0.0.1:8080`. If the production
variable is missing, the bias panel displays a clear configuration error rather
than requesting the SPA's same-origin fallback as if it were the API.

Vercel does not proxy the bias API or execute orders. If Binance or a network
policy blocks the public stream, the terminal shows its connection and
freshness state and can reconnect from the UI.
