import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import declaration from './extension.json' with { type: 'json' };
import { createCanvas, joinSession, CanvasError } from '@github/copilot-sdk/extension';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const instances = new Map();

async function servePage(instanceId) {
  const state = instances.get(instanceId) ?? { side: 'ask' };
  instances.set(instanceId, state);

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');

    if (url.pathname === '/api/state') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(state));
      return;
    }

    if (url.pathname === '/api/side' && request.method === 'POST') {
      let body = '';
      for await (const chunk of request) body += chunk;
      try {
        const input = JSON.parse(body);
        if (input.side !== 'ask' && input.side !== 'bid') throw new Error('Invalid side');
        state.side = input.side;
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(state));
      } catch {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'Invalid side' }));
      }
      return;
    }

    if (url.pathname === '/' || url.pathname === '/index.html') {
      const html = await fs.promises.readFile(path.join(__dirname, 'sample.html'), 'utf8');
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(html);
      return;
    }

    response.writeHead(404);
    response.end('Not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new CanvasError('SERVER_START_FAILED', 'Could not start the sample canvas.');
  return { server, url: `http://127.0.0.1:${address.port}/` };
}

const actionHandlers = {
  set_side: async ({ instanceId, input }) => {
    if (!instances.has(instanceId)) instances.set(instanceId, { side: 'ask' });
    const state = instances.get(instanceId);
    if (input?.side !== 'ask' && input?.side !== 'bid') {
      throw new CanvasError('INVALID_SIDE', 'Side must be ask or bid.');
    }
    state.side = input.side;
    return state;
  },
};

await joinSession({
  canvases: declaration.canvases.map((canvas) => createCanvas({
    ...canvas,
    actions: canvas.actions?.map((action) => ({
      ...action,
      handler: actionHandlers[action.name],
    })),
    open: async ({ instanceId }) => {
      const existing = instances.get(instanceId);
      if (existing?.liveServer) return existing.liveServer.url;
      const liveServer = await servePage(instanceId);
      const state = instances.get(instanceId);
      state.liveServer = liveServer;
      return liveServer.url;
    },
    onClose: async ({ instanceId }) => {
      const state = instances.get(instanceId);
      if (state?.liveServer?.server) await new Promise((resolve) => state.liveServer.server.close(resolve));
      instances.delete(instanceId);
    },
  })),
});
