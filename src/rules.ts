import { z } from 'zod';
import { admin, api } from './auth.js';
import { parentDomain, RULE_TYPES, type DomainRule, type RuleConflict, type ImportPreview } from './contract.js';
import { fail, id, put, pageRows, touch, type Db, type Query, type Value } from './db.js';
import {
  categories,
  category,
  categoryForm,
  categoryInsert,
  identifier,
  filters,
  list,
  ordering,
  ranked,
} from './library.js';
import { hostname, matcher, parseList, parseRule, signature, type Entry } from './parse.js';
import { insertRows, newSource, sync } from './sources.js';
const form = z.object({
  type: z.enum(RULE_TYPES).optional(),
  value: z.string(),
  note: z.string().max(500).default(''),
  enabled: z.boolean().default(true),
  replaceConflicts: z.boolean().default(false),
  targetCategoryId: z.string().optional(),
});
export function manual(group: string, input: unknown, key = id()): DomainRule {
  const row = form.parse(input);
  const parsed = parseRule(row.value, row.type) ?? fail('无效的规则值');
  return { ...parsed, id: key, categoryId: group, note: row.note, enabled: row.enabled, sourceId: null };
}
async function plan(db: Db, group: string, items: DomainRule[], edit?: string) {
  const preview: ImportPreview = { rules: [], invalidValues: [], duplicateValues: [], conflicts: [] };
  const old = await pageRows<Entry & RuleConflict & { categoryId: string }>(
    db,
    'SELECT r.id,r.value,r.type,c.name categoryName,r.categoryId FROM rules r JOIN categories c ON c.id=r.categoryId WHERE r.sourceId IS NULL AND r.id<>? ORDER BY r.rowid',
    edit ?? '',
  );
  const byKey = new Map<string, typeof old>();
  for (const item of old) {
    const key = signature(item);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key)!.push(item);
  }
  for (const rule of items) {
    const matches = byKey.get(signature(rule)) ?? [];
    if (matches.some((m) => m.categoryId === group)) {
      preview.duplicateValues.push(rule.value);
      continue;
    }
    if (matches.length)
      preview.conflicts.push({ rule, matches: matches.map((m) => ({ ...m, reason: '相同规则已在其他分类' })) });
    preview.rules.push(rule);
  }
  return preview;
}
// Resolve ownership inside the same transaction, before moving or deleting rows.
function touchMatching(where: string, ...params: Value[]): Query {
  return [
    `INSERT OR REPLACE INTO settings(key,value)
    SELECT 'rev:' || categoryId, lower(hex(randomblob(16))) FROM rules ${where} GROUP BY categoryId`,
    ...params,
  ];
}
function write(group: string, preview: ImportPreview, replace: boolean, edit?: string) {
  const conflicts = preview.conflicts.flatMap((row) => row.matches);
  if (conflicts.length && !replace) return null;
  const queries: Query[] = [];
  const remove = conflicts.map((m) => m.id);
  if (edit) remove.push(edit);
  if (remove.length) {
    const filter = 'WHERE sourceId IS NULL AND id IN (SELECT value FROM json_each(?))';
    const keys = JSON.stringify(remove);
    queries.push(touchMatching(filter, keys), ['DELETE FROM rules ' + filter, keys]);
  }
  if (preview.rules.length) queries.push(...insertRows(group, preview.rules), ...touch(group));
  return queries;
}
api.get('/rules', async (c) => c.json(await list(c.env.db, filters.parse(c.req.query()))));
api.post('/rules/test', async (c) => {
  const { target } = z.object({ target: z.string().trim().min(1).max(2048) }).parse(await c.req.json());
  const raw = hostname(target);
  const matches = matcher(raw);
  const sql =
    ranked(`c.enabled AND CASE WHEN c.tokenLinksEnabled THEN ? ELSE c.publicLinksEnabled END
    AND (r.type IN ('IP-CIDR','IP-CIDR6') OR instr(lower(?),lower(r.value))>0)`) +
    ' AND enabled' +
    ordering;
  const rows = await pageRows<DomainRule & { categoryName: string }>(c.env.db, sql, c.env.RULE_TOKEN ? 1 : 0, raw);
  const hits = [];
  for (const r of rows)
    if (matches(r)) {
      hits.push({ categoryName: r.categoryName, type: r.type, value: r.value, source: r.sourceName || '手动添加' });
      if (hits.length === 4) break;
    }
  return c.json({ first: hits[0] ?? null, covered: hits.slice(1) });
});
api.on('POST', ['/rulesets', '/rulesets/:group'], async (c) => {
  const key = identifier.parse(c.req.param('group') ?? id());
  await c.env.db.batch([categoryInsert(categoryForm.parse(await c.req.json()), key)]);
  return c.json({ id: key, category: await category(c.env.db, key) }, 201);
});
api.patch('/rulesets/:group', async (c) => {
  const before = await category(c.env.db, c.req.param('group'));
  const input = categoryForm.parse({ ...before, ...(await c.req.json()) });
  await c.env.db.batch([
    [
      'UPDATE categories SET name=?,enabled=?,publicLinksEnabled=?,tokenLinksEnabled=?,sortOrder=? WHERE id=?',
      input.name,
      +input.enabled,
      +input.publicLinksEnabled,
      +input.tokenLinksEnabled,
      input.sortOrder!,
      before.id,
    ],
  ]);
  return c.json({ category: await category(c.env.db, before.id) });
});
api.delete('/rulesets/:group', async (c) => {
  const group = c.req.param('group');
  const [ok] = await c.env.db.batch([
    ['DELETE FROM categories WHERE id=?', group],
    ['DELETE FROM settings WHERE key=?', 'rev:' + group],
  ]);
  if (!ok) fail('分类不存在', 404);
  return c.json({ ok: true });
});
const path = '/rulesets/:group/rules';
api.post(path + '/import', async (c) => {
  const { text, confirm, replaceConflicts } = z
    .object({
      text: z.string().max(5000000),
      confirm: z.boolean().default(false),
      replaceConflicts: z.boolean().default(false),
    })
    .parse(await c.req.json());
  const db = c.env.db,
    group = (await category(db, c.req.param('group')!)).id;
  const parsed = parseList(text, true);
  const preview = await plan(
    db,
    group,
    parsed.rules.map((r) => manual(group, r)),
  );
  preview.invalidValues = parsed.invalidValues;
  preview.duplicateValues.push(...parsed.duplicateValues);
  if (confirm) {
    const changes = write(group, preview, replaceConflicts);
    if (!changes) fail('请先确认冲突', 409);
    if (changes.length) await db.batch(changes);
  }
  return c.json({ preview, imported: confirm ? preview.rules.length : 0 });
});
api.on(['POST', 'PATCH'], [path, path + '/:key'], async (c) => {
  const db = c.env.db,
    origin = c.req.param('group')!,
    key = c.req.param('key');
  if ((c.req.method === 'PATCH') !== !!key) fail('路径无效', 404);
  const [old] = key
    ? await db.all<DomainRule>('SELECT * FROM rules WHERE id=? AND categoryId=? AND sourceId IS NULL', key, origin)
    : [];
  if (key && !old) fail('手动规则不存在', 404);
  const body = form.parse({ ...old, enabled: old ? !!old.enabled : true, ...(await c.req.json()) });
  const target = (await category(db, body.targetCategoryId ?? origin)).id;
  const rule = manual(target, body, key);
  if (old && old.categoryId === target && signature(rule) === signature(old)) {
    await db.batch([
      [
        'UPDATE rules SET note=?,enabled=?,value=? WHERE id=? AND categoryId=?',
        rule.note,
        +rule.enabled,
        rule.value,
        key!,
        origin,
      ],
      ...touch(origin),
    ]);
  } else {
    const preview = await plan(db, target, [rule], key);
    if (preview.duplicateValues.length) fail('该分类已有相同规则', 409);
    const changes = write(target, preview, body.replaceConflicts, key);
    if (!changes) return c.json({ error: '存在冲突规则', details: { conflicts: preview.conflicts[0].matches } }, 409);
    await db.batch(changes);
  }
  return c.json({ rule }, key ? 200 : 201);
});
api.delete('/rulesets/:group/rules/:key', async (c) => {
  const [ok] = await c.env.db.batch([
    ['DELETE FROM rules WHERE categoryId=? AND id=? AND sourceId IS NULL', c.req.param('group'), c.req.param('key')],
    ...touch(c.req.param('group')),
  ]);
  if (!ok) fail('手动规则不存在', 404);
  return c.json({ ok: true });
});

api.post('/bootstrap', async (c) => {
  admin(c);
  const db = c.env.db;
  if ((await db.all('SELECT 1 FROM categories LIMIT 1')).length) fail('已有分类，无法初始化', 409);
  const input = z
    .object({ mode: z.enum(['whitelist', 'blacklist']), sync: z.boolean().optional() })
    .parse(await c.req.json());
  const white = input.mode === 'whitelist';
  const groups = [
    { name: '个人直连', slug: 'personal-direct' },
    { name: '个人代理', slug: 'personal-proxy' },
    white ? { name: '国内直连', slug: 'cn-direct' } : { name: '国外代理', slug: 'global-proxy' },
  ].map((group) => ({ ...group, id: id() }));
  const [direct, proxy, remote] = groups;
  const feeds = (
    white
      ? [
          ['direct', '国内直连域名'],
          ['private', '局域网与私有地址'],
        ]
      : [['proxy', '国外代理域名']]
  ).map(([file, label]) => ({
    id: id(),
    name: label + '（Loyalsoldier）',
    url: 'https://raw.githubusercontent.com/Loyalsoldier/clash-rules/release/' + file + '.txt',
    syncIntervalMinutes: 1440,
  }));
  function config(exit: 'AUTO' | 'PROXY') {
    return {
      targets: { [direct.id]: 'DIRECT', [proxy.id]: exit, [remote.id]: white ? 'DIRECT' : exit },
      fallback: white ? exit : 'DIRECT',
      directIp: white,
    };
  }
  await db.batch([
    ...groups.map((g, i) => categoryInsert(categoryForm.parse(g), g.id, (i + 1) * 1024)),
    ...feeds.map((feed) => newSource(remote.id, feed, feed.id)),
    put('clashConfig', JSON.stringify({ ...config('AUTO'), interval: 900 })),
    put('shadowrocketConfig', JSON.stringify(config('PROXY'))),
    ...touch(...groups.map((g) => g.id)),
  ]);
  const results = input.sync ? await Promise.allSettled(feeds.map((feed) => sync(c.env, remote.id, feed.id))) : [];
  const succeeded = results.filter((r) => r.status === 'fulfilled').length;
  return c.json({ ok: true, categories: groups, sync: { succeeded, failed: results.length - succeeded } }, 201);
});

api.post('/rules/batch', async (c) => {
  const { ids, action, targetCategoryId } = z
    .object({
      ids: z.array(identifier).min(1).max(200),
      action: z.enum(['enable', 'disable', 'delete', 'move']),
      targetCategoryId: identifier.optional(),
    })
    .parse(await c.req.json());
  const db = c.env.db;
  const filter = ' WHERE sourceId IS NULL AND id IN (SELECT value FROM json_each(?))';
  const keys = JSON.stringify(ids);
  let query: Query;
  if (action === 'move') {
    if (!targetCategoryId) fail('请选择目标分类');
    await category(db, targetCategoryId);
    // A collision with the unique rule index leaves the original row in place.
    query = [
      'UPDATE OR IGNORE rules SET categoryId=?' + filter + ' AND categoryId<>?',
      targetCategoryId,
      keys,
      targetCategoryId,
    ];
  } else if (action === 'delete') {
    query = ['DELETE FROM rules' + filter, keys];
  } else {
    const enabled = Number(action === 'enable');
    query = ['UPDATE rules SET enabled=?' + filter + ' AND enabled<>?', enabled, keys, enabled];
  }
  const [, affected] = await db.batch([
    touchMatching(filter, keys),
    query,
    ...(action === 'move' ? touch(targetCategoryId!) : []),
  ]);
  return c.json({ affected, skipped: ids.length - affected });
});

api.post('/quick-add', async (c) => {
  const input = z
    .object({
      target: z.string().trim().min(1).max(8192),
      category: z.string().trim().min(1),
      rootDomain: z.boolean().optional(),
      replaceConflicts: z.boolean().default(false),
      note: form.shape.note,
    })
    .parse(await c.req.json());
  const db = c.env.db;
  const groups = await categories(db);
  const key = input.category;
  const group =
    groups.find((g) => g.id === key) ??
    groups.find((g) => g.slug.toLowerCase() === key.toLowerCase()) ??
    groups.find((g) => g.name === key) ??
    fail('找不到分类「' + key + '」', 404);
  const rule = manual(group.id, { value: hostname(input.target), note: input.note });
  if (input.rootDomain && (rule.type === 'DOMAIN' || rule.type === 'DOMAIN-SUFFIX'))
    rule.value = parentDomain(rule.value) || rule.value;
  const match = ' WHERE sourceId IS NULL AND type=? AND value=?';
  const changes: Query[] = [];
  if (input.replaceConflicts)
    changes.push(touchMatching(match, rule.type, rule.value), ['DELETE FROM rules' + match, rule.type, rule.value]);
  else if ((await db.all('SELECT 1 FROM rules' + match + ' LIMIT 1', rule.type, rule.value)).length)
    fail('已有相同手动规则，未覆盖', 409);
  await db.batch([...changes, ...insertRows(group.id, [rule]), ...touch(group.id)]);
  const { id, name, slug } = group;
  return c.json(
    { ok: true, rule, category: { id, name, slug }, message: '已将 ' + rule.value + ' 加入「' + name + '」' },
    201,
  );
});
