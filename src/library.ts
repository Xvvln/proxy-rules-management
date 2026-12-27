import { z } from 'zod';
import { suggestedSlug, type RuleCategory, type DomainRule, type RuleSource, type RuleSettings } from './contract.js';
import { fail, get, id, pageRows, type Db, type Query, type Value } from './db.js';

export const identifier = z.string().regex(/^[\w-]{1,128}$/);
export const categoryForm = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z
    .string()
    .regex(/^[a-zA-Z0-9][\w-]{0,79}$/)
    .optional(),
  enabled: z.boolean().default(true),
  tokenLinksEnabled: z.boolean().default(true),
  publicLinksEnabled: z.boolean().default(false),
  sortOrder: z.int().optional(),
});
export function categoryInsert(c: z.infer<typeof categoryForm>, key = id(), rank?: number): Query {
  const slug = c.slug || suggestedSlug(c.name) || 'group-' + key.slice(0, 8);
  return [
    'INSERT INTO categories VALUES(?,?,?,coalesce(?,(SELECT coalesce(max(sortOrder),0)+1024 FROM categories)),?,?,?)',
    key,
    c.name,
    slug,
    c.sortOrder ?? rank ?? null,
    +c.enabled,
    +c.tokenLinksEnabled,
    +c.publicLinksEnabled,
  ];
}
export async function categories(db: Db) {
  const rows = await db.all<RuleCategory>('SELECT * FROM categories ORDER BY sortOrder,rowid');
  return rows.map((c) => ({
    ...c,
    enabled: !!c.enabled,
    publicLinksEnabled: !!c.publicLinksEnabled,
    tokenLinksEnabled: !!c.tokenLinksEnabled,
  }));
}
export async function category(db: Db, key: string) {
  return (await categories(db)).find((c) => c.id === key) ?? fail('分类不存在', 404);
}
export async function sourceRows(db: Db, categoryId?: string) {
  const rows = await db.all<RuleSource>(
    'SELECT id,categoryId,sourceType,url,geoipName,geositeName,name,enabled,syncIntervalMinutes,userAgent,nullif(lastSyncedAt,0) lastSyncedAt,lastCount,lastStatus,lastError FROM sources' +
      (categoryId ? ' WHERE categoryId=?' : ''),
    ...(categoryId ? [categoryId] : []),
  );
  return rows.map((s) => ({ ...s, enabled: !!s.enabled }));
}
export async function publicSettings(db: Db): Promise<RuleSettings> {
  const [baseUrl, githubMirrorUrl, configured] = await Promise.all([
    get(db, 'baseUrl'),
    get(db, 'githubMirrorUrl'),
    db.all("SELECT 1 FROM settings WHERE key='upstreamProxyUrl' AND length(value)>0"),
  ]);
  return { baseUrl, githubMirrorUrl, upstreamProxyConfigured: configured.length > 0 };
}
// Select a single effective row before pagination, testing or exporting a ruleset.
export function ranked(where: string) {
  return `WITH candidates AS (
 SELECT r.id,r.categoryId,r.sourceId,s.name sourceName,r.type,r.value,r.note,
 (r.enabled AND coalesce(s.enabled,1)) enabled, c.name categoryName,c.sortOrder,c.rowid position,r.rowid sequence,
 row_number() OVER(PARTITION BY r.categoryId,r.type,r.value ORDER BY
 CASE WHEN r.sourceId IS NULL THEN 0 WHEN s.enabled AND r.enabled THEN 1 ELSE 2 END,r.rowid) choice
 FROM rules r JOIN categories c ON c.id=r.categoryId LEFT JOIN sources s ON s.id=r.sourceId
 WHERE ${where || '1'})
 SELECT * FROM candidates WHERE choice=1`;
}
export const ordering = ' ORDER BY sortOrder,position,sequence';
export function asRule(r: DomainRule): DomainRule {
  return {
    id: r.id,
    categoryId: r.categoryId,
    type: r.type,
    value: r.value,
    note: r.note,
    enabled: !!r.enabled,
    sourceId: r.sourceId,
    sourceName: r.sourceName,
  };
}
export async function library(db: Db, summary: boolean) {
  const [groups, sources, settings, counts, rules] = await Promise.all([
    categories(db),
    sourceRows(db),
    publicSettings(db),
    db.all<{ categoryId: string; total: number; manual: number }>(
      'SELECT categoryId,count(*) total,sum(manual) manual FROM (SELECT categoryId,type,value,max(sourceId IS NULL) manual FROM rules GROUP BY categoryId,type,value) GROUP BY categoryId',
    ),
    summary ? [] : pageRows<DomainRule>(db, ranked('') + ordering),
  ]);
  const byGroup = new Map<string, DomainRule[]>();
  for (const row of rules) {
    if (!byGroup.has(row.categoryId)) byGroup.set(row.categoryId, []);
    byGroup.get(row.categoryId)!.push(asRule(row));
  }
  for (const group of groups) {
    const count = counts.find((i) => i.categoryId === group.id);
    group.ruleCount = count?.total ?? 0;
    group.manualRuleCount = count?.manual ?? 0;
    group.rules = byGroup.get(group.id) ?? [];
    group.sources = sources.filter((s) => s.categoryId === group.id);
  }
  return { categories: groups, settings };
}
export const filters = z.object({
  source: z.enum(['manual', 'upstream', 'url', 'geo', '']).optional(),
  categoryId: z.string().optional(),
  sourceId: z.string().optional(),
  q: z.string().trim().optional(),
  cursor: z
    .string()
    .regex(/^(?:-?\d+:\d+:\d+)?$/)
    .default(''),
  limit: z.coerce.number().int().min(1).max(200).default(40),
});
export async function list(db: Db, q: z.infer<typeof filters>) {
  const checks: string[] = [],
    args: Value[] = [];
  if (q.categoryId) {
    checks.push('c.id=?');
    args.push(q.categoryId);
  }
  if (q.sourceId) {
    checks.push('r.sourceId=?');
    args.push(q.sourceId);
  }
  if (q.source)
    checks.push(
      {
        manual: 'r.sourceId IS NULL',
        upstream: 'r.sourceId IS NOT NULL',
        url: "s.sourceType='url'",
        geo: "s.sourceType IN ('geoip','geosite')",
      }[q.source],
    );
  const where = q.q ? " AND instr(lower(value||' '||type||' '||note),lower(?))>0" : '';
  if (q.q) args.push(q.q);
  if (q.cursor) args.push(...q.cursor.split(':').map(Number));
  const seek = q.cursor ? ' AND (sortOrder,position,sequence) > (?,?,?)' : '';
  const rows = await db.all<DomainRule & { sortOrder: number; position: number; sequence: number }>(
    ranked(checks.join(' AND ')) + where + seek + ordering + ' LIMIT ?',
    ...args,
    q.limit + 1,
  );
  const last = rows[q.limit - 1];
  return {
    rules: rows.slice(0, q.limit).map(asRule),
    nextCursor: rows.length > q.limit ? [last.sortOrder, last.position, last.sequence].join(':') : null,
  };
}
