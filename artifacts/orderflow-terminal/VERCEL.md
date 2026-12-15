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
Vercel serves only the static SPA. The perpetual bias engine is a separate,
long-running Node.js API service; it maintains the market feeds and serves the
`/api/bias` snapshot and `/api/bias/stream` event stream. Deploy
`@workspace/api-server` on a persistent Node.js host, not as a Vercel serverless
function.

Use `pnpm --filter @workspace/api-server run build` as the API host's build
command and `pnpm --filter @workspace/api-server run start` as its start
command. The host must provide its assigned `PORT` and keep the process running.

Set `VITE_API_BASE_URL` in the Vercel project's environment variables to the
API service's HTTPS origin, for example `https://your-api-host.example.com`.
Use only the origin (no trailing slash and no `/api` path), and redeploy the
frontend after changing it. The API's CORS middleware permits the browser
requests from the Vercel site.

For local development, leave `VITE_API_BASE_URL` unset; Vite proxies `/api`
requests to `API_SERVER_URL` or `http://127.0.0.1:8080`. If the production
variable is missing, the bias hook logs a clear configuration error rather than
requesting the SPA's same-origin fallback as if it were the API.

Vercel does not proxy the bias API, store credentials, or execute orders. If
Binance or a network policy blocks the public stream, the terminal shows its
connection and freshness state and can reconnect from the UI.
