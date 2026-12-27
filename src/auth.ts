import { Hono } from 'hono';
import { getSignedCookie, setSignedCookie, deleteCookie } from 'hono/cookie';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { fail, get, id, type App, type Ctx } from './db.js';
const bytes = new TextEncoder();
const hex = (raw: ArrayBuffer) => Array.from(new Uint8Array(raw), (x) => x.toString(16).padStart(2, '0')).join('');
export async function digest(text: string) {
  return hex(await crypto.subtle.digest('SHA-256', bytes.encode(text)));
}
export function same(a: string, b: string) {
  const x = bytes.encode(a),
    y = bytes.encode(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
async function derive(password: string, salt = crypto.getRandomValues(new Uint8Array(16))) {
  const key = await crypto.subtle.importKey('raw', bytes.encode(password), 'PBKDF2', false, ['deriveBits']);
  const hash = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, hash: 'SHA-256', iterations: 100000 }, key, 256);
  return hex(salt.buffer) + ':' + hex(hash);
}
async function check(c: Ctx, password: string, stored: string) {
  if (!stored) return !!c.env.ADMIN_PASSWORD && same(await digest(password), await digest(c.env.ADMIN_PASSWORD));
  const salt = Uint8Array.from(stored.slice(0, 32).match(/../g)!, (pair) => parseInt(pair, 16));
  return same(await derive(password, salt), stored);
}
export function admin(c: Ctx) {
  if (!c.get('session')) fail('请使用网页登录', 403);
}
const pass = z.string().min(1).max(1024);
const note = z.object({ note: z.string().trim().max(80).default('') });
const cookie = 'prm_session';
const lifetime = 7 * 86400;
export const api = new Hono<App>();
api.use('*', async (c, next) => {
  const { db, origin, SESSION_SECRET } = c.env;
  const path = c.req.path;
  if (!SESSION_SECRET || SESSION_SECRET.length < 32) fail('请设置至少 32 位的 SESSION_SECRET', 403);
  const bearer = c.req.header('Authorization');
  let signed = '';
  if (bearer) {
    if (
      !bearer.startsWith('Bearer ') ||
      !(await db.all('SELECT id FROM api_keys WHERE secret=?', await digest(bearer.slice(7)))).length
    )
      fail('无效的 API Key', 401);
  } else {
    if (!['GET', 'HEAD'].includes(c.req.method) && c.req.header('Origin') !== origin) fail('请求来源不匹配', 403);
    const value = await getSignedCookie(c, SESSION_SECRET, cookie);
    if (value && (await db.all('SELECT id FROM sessions WHERE id=? AND expires>?', value, Date.now())).length)
      signed = value;
  }
  c.set('session', signed);
  if (path === '/api/auth/me') return c.json({ authenticated: !!signed || !!bearer });
  if (path !== '/api/auth/login' && !signed && !bearer) fail('请先登录', 401);
  if (/^\/api\/(api-keys|client-config|backup|auth)(\/|$)/.test(path) && bearer) fail('请使用网页登录', 403);
  await next();
});
api.post('/auth/login', async (c) => {
  const { db, address, SESSION_SECRET, origin } = c.env;
  const { password } = z.object({ password: pass }).parse(await c.req.json());
  const now = Date.now();
  const [counter] = await db.all<{ attempts: number }>(
    `INSERT INTO rate_limits VALUES(?,1,?)
 ON CONFLICT(ip) DO UPDATE SET attempts=CASE WHEN until<=? THEN 1 ELSE attempts+1 END,
 until=CASE WHEN until<=? THEN excluded.until ELSE until END RETURNING attempts`,
    address,
    now + 600000,
    now,
    now,
  );
  if (counter.attempts > 8) fail('登录尝试过多，请稍后重试', 429);
  const revision = await get(db, 'adminPasswordHash');
  if (!(await check(c, password, revision))) fail('密码错误', 401);
  const session = id();
  const [changed] = await db.batch([
    [
      "INSERT INTO sessions SELECT ?,? WHERE COALESCE((SELECT value FROM settings WHERE key='adminPasswordHash'),'')=?",
      session,
      now + lifetime * 1000,
      revision,
    ],
    ['DELETE FROM sessions WHERE expires<=?', now],
    ['DELETE FROM rate_limits WHERE ip=? OR until<=?', address, now],
  ]);
  if (!changed) fail('请重新登录', 401);
  await setSignedCookie(c, cookie, session, SESSION_SECRET, {
    path: '/',
    sameSite: 'Lax',
    httpOnly: true,
    secure: origin.startsWith('https:'),
    maxAge: lifetime,
  });
  return c.json({ authenticated: true });
});
api.post('/auth/logout', async (c) => {
  await c.env.db.batch([['DELETE FROM sessions WHERE id=?', c.get('session')]]);
  deleteCookie(c, cookie, { path: '/' });
  return c.json({ ok: true });
});
api.post('/auth/password', async (c) => {
  const { currentPassword, newPassword } = z
    .object({ currentPassword: pass, newPassword: pass.min(8) })
    .parse(await c.req.json());
  if (!(await check(c, currentPassword, await get(c.env.db, 'adminPasswordHash')))) fail('当前密码错误');
  const secret = await derive(newPassword);
  const [ok] = await c.env.db.batch([
    [
      "INSERT OR REPLACE INTO settings SELECT 'adminPasswordHash',? WHERE EXISTS(SELECT 1 FROM sessions WHERE id=?)",
      secret,
      c.get('session'),
    ],
    ['DELETE FROM sessions WHERE changes()>0'],
  ]);
  if (!ok) fail('请重新登录', 401);
  deleteCookie(c, cookie, { path: '/' });
  return c.json({ ok: true });
});
api.get('/api-keys', async (c) =>
  c.json({
    keys: await c.env.db.all('SELECT id,note,keyPrefix,createdAt FROM api_keys ORDER BY createdAt DESC'),
    quickAddUrl:
      (c.env.BASE_URL || (await get(c.env.db, 'baseUrl')) || c.env.origin).replace(/\/+$/, '') + '/api/quick-add',
  }),
);
api.get('/api-keys/:key', async (c) => {
  const [key] = await c.env.db.all('SELECT id,note,keyPrefix,createdAt FROM api_keys WHERE id=?', c.req.param('key'));
  if (!key) fail('密钥不存在', 404);
  return c.json({ key });
});
api.post('/api-keys', async (c) => {
  const body = note.parse(await c.req.json());
  const apiKey = 'prm_' + hex(crypto.getRandomValues(new Uint8Array(32)).buffer),
    keyId = id();
  await c.env.db.batch([
    ['INSERT INTO api_keys VALUES(?,?,?,?,?)', keyId, apiKey.slice(0, 11), await digest(apiKey), body.note, Date.now()],
  ]);
  return c.json({ apiKey, id: keyId }, 201);
});
api.patch('/api-keys/:key', async (c) => {
  const [changed] = await c.env.db.batch([
    ['UPDATE api_keys SET note=? WHERE id=?', note.parse(await c.req.json()).note, c.req.param('key')],
  ]);
  if (!changed) fail('密钥不存在', 404);
  return c.json({ ok: true });
});
api.delete('/api-keys/:key', async (c) => {
  await c.env.db.batch([['DELETE FROM api_keys WHERE id=?', c.req.param('key')]]);
  return c.json({ ok: true });
});
