import { z } from 'zod';
import { HTTPException } from 'hono/http-exception';
import { api } from './auth.js';
import { category, sourceRows } from './library.js';
import { fail, get, id, touch, type Db, type Env, type Query } from './db.js';
import { syncIntervalSchema, rewriteGithubUrl, type RuleSource, type DomainRule } from './contract.js';
import { download, webURL } from './network.js';
import { parseList, parseRule, signature, type Entry } from './parse.js';
const label = z.string().trim().max(240);
const sourceInput = z.object({
  name: label.default(''),
  sourceType: z.enum(['geosite', 'geoip', 'url']).default('url'),
  url: z.string().trim().max(4096).default(''),
  geositeName: label.default(''),
  geoipName: label.default(''),
  enabled: z.boolean().default(true),
  syncIntervalMinutes: syncIntervalSchema.default(60),
  userAgent: label.regex(/^[\x20-\x7e]*$/).default(''),
});
const geoName = z.string().regex(/^[a-z0-9!_-]+$/i);
export function sourceFields(input: unknown) {
  const s = sourceInput.parse(input);
  if (s.sourceType === 'url') {
    s.url = webURL(s.url).href;
    s.geositeName = s.geoipName = '';
    s.name ||= s.url;
  } else {
    s.url = '';
    const site = s.sourceType === 'geosite';
    const key = geoName.parse(site ? s.geositeName : s.geoipName).toLowerCase();
    s.geositeName = site ? key : '';
    s.geoipName = site ? '' : key;
    s.name ||= (site ? 'GeoSite' : 'GeoIP') + ' · ' + key;
  }
  return [s.name, s.sourceType, s.url, s.geositeName, s.geoipName, +s.enabled, s.syncIntervalMinutes, s.userAgent];
}
export function newSource(group: string, input: unknown, key = id()): Query {
  return [
    'INSERT INTO sources(id,categoryId,name,sourceType,url,geositeName,geoipName,enabled,syncIntervalMinutes,userAgent) VALUES(?,?,?,?,?,?,?,?,?,?)',
    key,
    group,
    ...sourceFields(input),
  ];
}
export function insertRows(
  categoryId: string,
  entries: (Entry | DomainRule)[],
  source?: { id: string; lease: number },
) {
  const queries: Query[] = [];
  for (let i = 0; i < entries.length; i += 500) {
    const chunk = entries
      .slice(i, i + 500)
      .map((r) => ('id' in r ? [r.id, r.type, r.value, r.note, +r.enabled] : [id(), r.type, r.value, '', 1]));
    const gate = source ? ' WHERE EXISTS(SELECT 1 FROM sources WHERE id=? AND lease=?)' : '';
    queries.push([
      `INSERT INTO rules(id,categoryId,sourceId,type,value,note,enabled)
 SELECT value->>0,?,?,value->>1,value->>2,value->>3,value->>4 FROM json_each(?)` + gate,
      categoryId,
      source?.id ?? null,
      JSON.stringify(chunk),
      ...(source ? [source.id, source.lease] : []),
    ]);
  }
  return queries;
}
const geoKinds = new Map<string, Entry['type']>([
  ['domain', 'DOMAIN-SUFFIX'],
  ['regexp', 'DOMAIN-REGEX'],
  ['full', 'DOMAIN'],
  ['keyword', 'DOMAIN-KEYWORD'],
]);
async function collect(env: Env, s: RuleSource) {
  const mirror = await get(env.db, 'githubMirrorUrl'),
    proxy = await get(env.db, 'upstreamProxyUrl');
  const budget = { remaining: 20 * 1024 * 1024 };
  const read = (url: string) => download(env, rewriteGithubUrl(url, mirror), proxy, s.userAgent || '', budget);
  const raw = 'https://raw.githubusercontent.com/';
  if (s.sourceType !== 'geosite') {
    const url = s.sourceType === 'url' ? s.url : raw + 'Loyalsoldier/geoip/release/text/' + s.geoipName + '.txt';
    return parseList(await read(url)).rules;
  }
  const queue = [s.geositeName],
    seen = new Set(queue),
    out = new Map<string, Entry>();
  while (queue.length) {
    if (seen.size > 1500) fail('GeoSite 引用过多');
    const files = await Promise.all(
      queue.splice(0, 4).map((file) => read(raw + 'v2fly/domain-list-community/master/data/' + geoName.parse(file))),
    );
    for (const data of files)
      for (const line of data.split('\n')) {
        const word = line.replace(/#.*/, '').trim().split(/\s+/)[0];
        if (!word) continue;
        const colon = word.indexOf(':');
        const tag = colon < 0 ? 'domain' : word.slice(0, colon);
        const value = word.slice(colon + 1);
        if (tag === 'include') {
          const next = value.toLowerCase();
          if (!seen.has(next)) {
            seen.add(next);
            queue.push(next);
          }
          continue;
        }
        const kind = geoKinds.get(tag);
        if (!kind) continue;
        const r = parseRule(value, kind);
        if (r) out.set(signature(r), r);
      }
  }
  return [...out.values()];
}
export async function sync(env: Env, group: string, key: string) {
  const db = env.db,
    now = Date.now(),
    lease = now + 300000;
  const [source] = await db.all<RuleSource>(
    'UPDATE sources SET lease=? WHERE categoryId=? AND id=? AND lease<=? AND enabled=1 RETURNING *',
    lease,
    group,
    key,
    now,
  );
  if (!source) fail('来源不存在、已停用或正在同步', 409);
  try {
    const rows = await collect(env, source);
    if (!rows.length) fail('没有识别到有效规则', 502);
    const results = await db.batch([
      ['DELETE FROM rules WHERE sourceId=? AND EXISTS(SELECT 1 FROM sources WHERE id=? AND lease=?)', key, key, lease],
      ...insertRows(group, rows, { id: key, lease }),
      ...touch(group),
      [
        "UPDATE sources SET lease=0,lastStatus='success',lastCount=?,lastSyncedAt=?,lastError='' WHERE id=? AND lease=?",
        rows.length,
        Date.now(),
        key,
        lease,
      ],
    ]);
    if (!results.at(-1)) fail('同步已过期', 409);
    return rows.length;
  } catch (err) {
    const message = err instanceof HTTPException ? err.message : '拉取失败，请检查上游地址、代理或超时设置';
    await db.batch([
      [
        "UPDATE sources SET lease=0,lastStatus='error',lastError=?,lastSyncedAt=? WHERE id=? AND lease=?",
        message,
        Date.now(),
        key,
        lease,
      ],
    ]);
    fail(message, 502);
  }
}
export async function schedule(env: Env) {
  const due = await env.db.all<RuleSource>(
    'SELECT id,categoryId FROM sources WHERE enabled=1 AND lease<=? AND lastSyncedAt+syncIntervalMinutes*60000<=? ORDER BY lastSyncedAt LIMIT 10',
    Date.now(),
    Date.now(),
  );
  for (const s of due) await sync(env, s.categoryId, s.id).catch(() => undefined);
}
const path = '/rulesets/:group/sources';
api.get(path, async (c) => c.json({ sources: await sourceRows(c.env.db, c.req.param('group')) }));
api.get(`${path}/:key`, async (c) => {
  const source = (await sourceRows(c.env.db, c.req.param('group'))).find((s) => s.id === c.req.param('key'));
  if (!source) fail('来源不存在', 404);
  return c.json({ source });
});
api.post(path, async (c) => {
  const db = c.env.db,
    key = id(),
    group = c.req.param('group');
  await category(db, group);
  await db.batch([newSource(group, await c.req.json(), key)]);
  return c.json({ id: key }, 201);
});
async function edit(db: Db, group: string, key: string, input: Record<string, unknown>) {
  const before = (await sourceRows(db, group)).find((s) => s.id === key) ?? fail('找不到来源', 404);
  const target = z.string().parse(input.targetCategoryId ?? group);
  await category(db, target);
  const fields = sourceFields({ ...before, ...input });
  const changed = fields
    .slice(1, 5)
    .some((x, i) => x !== [before.sourceType, before.url, before.geositeName, before.geoipName][i]);
  const [ok] = await db.batch([
    [
      `UPDATE sources SET categoryId=?,name=?,sourceType=?,url=?,geositeName=?,geoipName=?,enabled=?,syncIntervalMinutes=?,userAgent=?,
 lastSyncedAt=CASE WHEN ? THEN 0 ELSE lastSyncedAt END WHERE id=? AND categoryId=? AND lease<=?`,
      target,
      ...fields,
      +changed,
      key,
      group,
      Date.now(),
    ],
    ...(target === group
      ? []
      : [['UPDATE rules SET categoryId=? WHERE sourceId=? AND changes()=1', target, key] as Query]),
    ...touch(group, target),
  ]);
  if (!ok) fail('来源正在同步或已移动', 409);
  return { ok: true };
}
api.patch(`${path}/:key`, async (c) =>
  c.json(await edit(c.env.db, c.req.param('group'), c.req.param('key'), await c.req.json())),
);
api.post(`${path}/:key/toggle`, async (c) =>
  c.json(
    await edit(
      c.env.db,
      c.req.param('group'),
      c.req.param('key'),
      z.object({ enabled: z.boolean() }).parse(await c.req.json()),
    ),
  ),
);
api.post(`${path}/:key/sync`, async (c) =>
  c.json({ count: await sync(c.env, c.req.param('group'), c.req.param('key')) }),
);
api.delete(`${path}/:key`, async (c) => {
  const [ok] = await c.env.db.batch([
    [
      'DELETE FROM sources WHERE categoryId=? AND id=? AND lease<=?',
      c.req.param('group'),
      c.req.param('key'),
      Date.now(),
    ],
    ...touch(c.req.param('group')),
  ]);
  if (!ok) fail('来源不存在或正在同步', 409);
  return c.json({ ok: true });
});
