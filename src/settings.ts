import { z } from 'zod';
import { admin, api } from './auth.js';
import { clash, shadow, type DomainRule } from './contract.js';
import { fail, get, pageRows, put, touch, type Db, type Query } from './db.js';
import { categoryForm, categoryInsert, categories, identifier, publicSettings, sourceRows } from './library.js';
import { manual } from './rules.js';
import { insertRows, newSource } from './sources.js';
import { webURL } from './network.js';
const address = z
  .string()
  .trim()
  .max(2048)
  .transform((raw) => {
    if (!raw) return '';
    if (!URL.canParse(raw)) fail('网址无效');
    const url = new URL(raw);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      raw.includes(',')
    )
      fail('地址不能含凭据、参数或片段');
    return url.href.replace(/\/+$/, '');
  });
const preferences = z.object({ baseUrl: address.optional(), githubMirrorUrl: address.optional() });
const clientKeys = { clashConfig: clash, shadowrocketConfig: shadow };
function settingsQueries(input: z.infer<typeof preferences>) {
  return Object.entries(input).map(([key, value]) => put(key, value));
}
api.get('/settings', async (c) => c.json({ settings: await publicSettings(c.env.db) }));
api.patch('/settings', async (c) => {
  const input = preferences
    .extend({ upstreamProxyUrl: z.string().trim().max(4096).optional() })
    .parse(await c.req.json());
  const queries = settingsQueries(preferences.parse(input));
  if (input.upstreamProxyUrl !== undefined) {
    admin(c);
    if (input.upstreamProxyUrl) {
      if (c.env.runtime === 'worker') fail('仅 Node / Docker 支持上游代理');
      webURL(input.upstreamProxyUrl, true);
    }
    queries.push(put('upstreamProxyUrl', input.upstreamProxyUrl));
  }
  if (queries.length) await c.env.db.batch(queries);
  return c.json({ settings: await publicSettings(c.env.db) });
});
const saved = z.object({
  categories: z.array(
    categoryForm.extend({
      id: identifier,
      rules: z.array(z.object({ id: identifier.optional(), sourceId: z.string().nullish() }).passthrough()).default([]),
      sources: z.array(z.object({ id: identifier.optional() }).passthrough()).default([]),
    }),
  ),
  settings: preferences.default({}),
  clashConfig: clash.optional(),
  shadowrocketConfig: shadow.optional(),
});
async function backup(db: Db) {
  const [settings, groups, sources, rules] = await Promise.all([
    publicSettings(db),
    categories(db),
    sourceRows(db),
    pageRows<DomainRule>(db, 'SELECT * FROM rules WHERE sourceId IS NULL ORDER BY rowid'),
  ]);
  const configs: Record<string, unknown> = {};
  for (const [key, format] of Object.entries(clientKeys)) {
    const text = await get(db, key);
    if (text) configs[key] = format.parse(JSON.parse(text));
  }
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: preferences.parse(settings),
    ...configs,
    categories: groups.map((group) => ({
      ...group,
      rules: rules.filter((r) => r.categoryId === group.id).map((r) => ({ ...r, enabled: !!r.enabled })),
      sources: sources
        .filter((s) => s.categoryId === group.id)
        .map((s) => ({
          id: s.id,
          name: s.name,
          sourceType: s.sourceType,
          enabled: s.enabled,
          syncIntervalMinutes: s.syncIntervalMinutes,
          userAgent: s.userAgent,
          ...(s.sourceType === 'url'
            ? { url: s.url }
            : s.sourceType === 'geoip'
              ? { geoipName: s.geoipName }
              : { geositeName: s.geositeName }),
        })),
    })),
  };
}
function restore(payload: unknown) {
  const data = saved.parse(payload);
  const queries: Query[] = [
    ['DELETE FROM categories'],
    ["DELETE FROM settings WHERE key LIKE 'rev:%'"],
    ...settingsQueries(data.settings),
  ];
  for (const key of ['clashConfig', 'shadowrocketConfig'] as const)
    if (data[key]) queries.push(put(key, JSON.stringify(data[key])));
  const summary = { categories: data.categories.length, rules: 0, sources: 0 };
  const seen = new Set<string>();
  function distinct(key: string) {
    if (seen.has(key)) fail('备份包含重复记录');
    seen.add(key);
  }
  for (const [index, group] of data.categories.entries()) {
    const category = categoryInsert(group, group.id, index * 1024);
    distinct('category:' + group.id);
    distinct('slug:' + String(category[3]).toLowerCase());
    queries.push(category, ...touch(group.id));
    const rules = group.rules.filter((r) => !r.sourceId).map((row) => manual(group.id, row, row.id));
    for (const r of rules) {
      distinct('rule:' + r.id);
      distinct(group.id + ':' + r.type + ',' + r.value.toLowerCase());
    }
    queries.push(...insertRows(group.id, rules));
    for (const s of group.sources) {
      const source = newSource(group.id, s, s.id);
      distinct('source:' + source[1]);
      distinct('remote:' + JSON.stringify([group.id, ...source.slice(4, 8)]));
      queries.push(source);
    }
    summary.rules += rules.length;
    summary.sources += group.sources.length;
  }
  return { summary, queries };
}
api.get('/backup', async (c) => c.json(await backup(c.env.db)));
api.post('/backup/validate', async (c) => c.json(restore(await c.req.json()).summary));
api.put('/backup', async (c) => {
  const { queries, summary } = restore(await c.req.json());
  await c.env.db.batch(queries);
  return c.json(summary);
});
