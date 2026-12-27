import { z } from 'zod';
export const FRIENDLY_RULE_TYPE = {
  DOMAIN: '精确域名',
  'DOMAIN-SUFFIX': '域名后缀',
  'DOMAIN-KEYWORD': '关键词',
  'DOMAIN-REGEX': '正则表达式',
  'IP-CIDR': 'IPv4 网段',
  'IP-CIDR6': 'IPv6 网段',
  'PROCESS-NAME': '进程名称',
  'PROCESS-PATH': '进程路径',
  'IP-ASN': '自治系统号',
  'DST-PORT': '目标端口',
  'SRC-IP-CIDR': '来源网段',
  'SRC-PORT': '来源端口',
  GEOSITE: '域名集合',
  GEOIP: 'IP 地区',
};
export type Kind = keyof typeof FRIENDLY_RULE_TYPE;
export const RULE_TYPES = Object.keys(FRIENDLY_RULE_TYPE) as Kind[];
export const SOURCE_SYNC_INTERVALS = [15, 30, 60, 360, 720, 1440];
export const syncIntervalSchema = z.int().min(5).max(43200);
export const GITHUB_MIRROR_PRESETS = ['https://fastly.jsdelivr.net', 'https://cdn.jsdelivr.net', 'https://ghfast.top'];
export function rewriteGithubUrl(raw: string, mirror: string) {
  if (!mirror || !raw.startsWith('https://raw.githubusercontent.com/')) return raw;
  const prefix = mirror.replace(/\/+$/, '');
  const [, owner, repo, ref, ...file] = new URL(raw).pathname.split('/');
  return new URL(prefix).hostname.endsWith('.jsdelivr.net')
    ? `${prefix}/gh/${owner}/${repo}@${ref}/${file.join('/')}`
    : prefix + '/' + raw;
}
export function suggestedSlug(label: string) {
  const words: Record<string, string> = {
    个人: 'personal',
    国内: 'cn',
    中国: 'cn',
    直连: 'direct',
    美国: 'us',
    日本: 'jp',
    香港: 'hk',
    新加坡: 'sg',
    英国: 'uk',
    台湾: 'tw',
    广告: 'ads',
    拦截: 'reject',
    拒绝: 'reject',
    代理: 'proxy',
    国外: 'global',
    游戏: 'games',
    流媒体: 'media',
    局域网: 'lan',
  };
  return label
    .replace(new RegExp(Object.keys(words).join('|'), 'g'), (part) => '-' + words[part] + '-')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}
export function categoryPolicy(c?: Pick<RuleCategory, 'name' | 'slug'>) {
  if (!c) return;
  const label = c.name + ' ' + c.slug;
  if (/广告|拒绝|拦截|reject/i.test(label)) return 'REJECT';
  if (/直连|direct/i.test(label)) return 'DIRECT';
  if (/代理|proxy/i.test(label)) return 'PROXY';
}
export function defaultTarget(c: RuleCategory, exit: string) {
  const match = categoryPolicy(c);
  return match === 'DIRECT' || match === 'REJECT' ? match : exit;
}
export type ApiKeySummary = { id: string; keyPrefix: string; note: string; createdAt: number };
export type RuleSettings = { baseUrl: string; githubMirrorUrl: string; upstreamProxyConfigured: boolean };
export type RuleCategory = {
  id: string;
  name: string;
  slug: string;
  sortOrder: number;
  enabled: boolean;
  publicLinksEnabled: boolean;
  tokenLinksEnabled: boolean;
  manualRuleCount: number;
  ruleCount: number;
  sources: RuleSource[];
  rules: DomainRule[];
};
export type RuleSource = {
  id: string;
  categoryId: string;
  name: string;
  sourceType: 'url' | 'geoip' | 'geosite';
  url: string;
  geositeName: string;
  geoipName: string;
  enabled: boolean;
  syncIntervalMinutes: number;
  lastStatus: string;
  lastCount: number;
  lastError: string;
  lastSyncedAt: number | null;
  userAgent?: string;
};
export type DomainRule = {
  id: string;
  categoryId: string;
  sourceId: string | null;
  sourceName?: string;
  type: Kind;
  value: string;
  enabled: boolean;
  note: string;
};
export type RulesData = { categories: RuleCategory[]; settings: RuleSettings };
export type ClientLink = { id: string; recommendedUrl: string; publicUrl: string; tokenUrl: string; fileName: string };
export type RuleConflict = { id: string; value: string; categoryName: string; reason: string };
export type ImportPreview = {
  rules: DomainRule[];
  duplicateValues: string[];
  invalidValues: string[];
  conflicts: { rule: DomainRule; matches: RuleConflict[] }[];
};
export type PaginatedRulesResult = { rules: DomainRule[]; nextCursor: string | null };
type Match = { type: string; value: string; source: string; categoryName: string };
export type RuleTestResult = { first: Match | null; covered: Match[] };
const policy = z
  .string()
  .regex(/^[^,\p{Cc}\u2028\u2029]{1,150}$/u)
  .trim()
  .min(1);
export const shadow = z.object({ targets: z.record(z.string(), policy), fallback: policy, directIp: z.boolean() });
export const clash = shadow.extend({ fallback: policy.or(z.literal('')), interval: z.int().min(60).max(86400) });
export type ShadowrocketConfig = z.infer<typeof shadow>;
export type ShadowrocketSubscription = { config: ShadowrocketConfig; url: string; importUrl: string; preview: string };
export type ClashSubscription = {
  config: z.infer<typeof clash>;
  scriptUrl: string;
  yamlUrl: string;
  script: string;
  yaml: string;
};

export function parentDomain(host: string) {
  const labels = host.toLowerCase().split('.');
  if (labels.length < 3 || /^\d+$/.test(labels.at(-1)!)) return '';
  const suffix = labels.slice(-2).join('.');
  const compound =
    /^(?:co|com|org|net|edu|gov|ac|or|ne|go|mil|id|gen|nom)\.[a-z]{2}$/.test(suffix) ||
    [
      'github.io',
      'pages.dev',
      'workers.dev',
      'vercel.app',
      'netlify.app',
      'appspot.com',
      'blogspot.com',
      'cloudfront.net',
    ].includes(suffix);
  const size = compound ? 3 : 2;
  return labels.length > size ? labels.slice(-size).join('.') : '';
}
