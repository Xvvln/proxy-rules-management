import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { nodeTransport } from './transport.js';
import { openDb } from './sqlite.js';
import { app } from './app.js';
import { schedule } from './sources.js';
const {
  HOST = '127.0.0.1',
  PORT = '5173',
  DATABASE_PATH = './data/rules.db',
  SESSION_SECRET,
  ADMIN_PASSWORD,
  RULE_TOKEN,
  BASE_URL,
  TRUST_PROXY,
  SCHEDULER_ENABLED,
} = process.env;
if (!ADMIN_PASSWORD || !SESSION_SECRET || SESSION_SECRET.length < 32)
  throw new Error('请设置 ADMIN_PASSWORD 和至少 32 位的 SESSION_SECRET');
mkdirSync(dirname(DATABASE_PATH), { recursive: true });
const db = await openDb(DATABASE_PATH);
const base = {
  runtime: 'node' as const,
  db,
  SESSION_SECRET,
  ADMIN_PASSWORD,
  RULE_TOKEN,
  BASE_URL,
  transport: nodeTransport,
};
const ui = serveStatic({ path: './dist/client/index.html' });
app
  .get('/admin', ui)
  .get('/admin/*', ui)
  .get('/assets/*', serveStatic({ root: './dist/client' }))
  .get('/favicon.svg', serveStatic({ root: './dist/client' }));
serve(
  {
    hostname: HOST,
    port: Number(PORT),
    fetch(request, connection) {
      const url = new URL(request.url);
      const peer = connection.incoming.socket.remoteAddress || 'unknown';
      const forwarded = TRUST_PROXY === 'true';
      if (forwarded && request.headers.get('X-Forwarded-Proto') === 'https') url.protocol = 'https:';
      const address = (forwarded && request.headers.get('X-Forwarded-For')?.split(',').at(-1)?.trim()) || peer;
      return app.fetch(request, { ...base, address, origin: url.origin });
    },
  },
  () => console.log('Listening on ' + HOST + ':' + PORT),
);
if (SCHEDULER_ENABLED !== 'false') {
  const run = async () => {
    try {
      await schedule({ ...base, address: 'local', origin: '' });
    } catch {
      console.error('定时同步失败');
    } finally {
      setTimeout(run, 60000).unref();
    }
  };
  void run();
}
