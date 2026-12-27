import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { ZodError } from 'zod';
import { api } from './auth.js';
import './settings.js';
import { subscriptions } from './subscriptions.js';
import type { App } from './db.js';
export const app = new Hono<App>();
app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  if (error instanceof ZodError) return c.json({ error: '请检查输入：' + error.issues[0].path.join('.') }, 400);
  if (error instanceof SyntaxError) return c.json({ error: 'JSON 格式错误' }, 400);
  if (error.message.includes('UNIQUE constraint')) return c.json({ error: '分类标识、来源或规则已存在' }, 409);
  if (error.message.includes('FOREIGN KEY constraint')) return c.json({ error: '关联记录已变更' }, 409);
  console.error(
    'request failed',
    error.name,
    error.stack?.split('\n').find((line) => line.trim().startsWith('at ')),
  );
  return c.json({ error: '请求失败' }, 500);
});
app.use('/api/*', bodyLimit({ maxSize: 20 * 1024 * 1024, onError: (c) => c.json({ error: '请求超过 20 MB' }, 413) }));
app.use('/api/*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  await next();
});
app.get('/health', async (c) => {
  await c.env.db.all('SELECT id FROM categories LIMIT 1');
  return c.json({ ok: true, database: 'ok' });
});
app.route('/api', api);
app.route('/', subscriptions);
app.get('/', (c) => c.redirect('/admin'));
