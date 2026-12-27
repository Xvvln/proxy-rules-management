import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { api, digest, same } from './auth.js';
import { categories, library, ordering, ranked } from './library.js';
import { get, id, pageRows, put, type Ctx, type App, type Env } from './db.js';
import { clash, shadow, defaultTarget, type RuleCategory, type ShadowrocketConfig } from './contract.js';
import { type Entry } from './parse.js';

const formats = {
  'yaml-classical': '_Classical.yaml',
  yaml: '.yaml',
  shadowrocket: '-shadowrocket.list',
  list: '.list',
  txt: '.txt',
};
async function addresses(env: Env) {
  const site = (env.BASE_URL || (await get(env.db, 'baseUrl')) || env.origin).replace(/\/+$/, '');
  const root = env.RULE_TOKEN ? site + '/sub/' + encodeURIComponent(env.RULE_TOKEN) : '';
  const publicBase = site + '/rules';
  const prefix = (g: RuleCategory) =>
    !g.enabled ? '' : g.tokenLinksEnabled ? root : g.publicLinksEnabled ? publicBase : '';
  return { root, publicBase, prefix };
}
api.get('/rulesets', async (c) => {
  const data = await library(c.env.db, c.req.query('summary') === '1');
  const { root, publicBase, prefix } = await addresses(c.env);
  const links = Object.fromEntries(
    data.categories.map((group) => [
      group.id,
      Object.entries(formats).map(([id, suffix]) => {
        const fileName = group.slug + suffix;
        const base = prefix(group);
        const recommendedUrl = base ? base + '/' + fileName : '';
        return {
          fileName,
          id,
          recommendedUrl,
          tokenUrl: base === root ? recommendedUrl : '',
          publicUrl: base === publicBase ? recommendedUrl : '',
        };
      }),
    ]),
  );
  return c.json({ data, links });
});
type Route = { slug: string; url: string; target: string };
function rocket(config: ShadowrocketConfig, routes: Route[]) {
  const lines = [
    '[General]',
    'bypass-system = true',
    'skip-proxy = localhost, *.local, 127.0.0.1, captive.apple.com, *.push.apple.com, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16',
    'bypass-tun = 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16',
    'dns-server = https://dns.alidns.com/dns-query, https://doh.pub/dns-query, system',
    'ipv6 = false',
    'icmp-auto-reply = true',
    '',
    '[Rule]',
  ];
  for (const row of routes) lines.push('RULE-SET,' + row.url + formats.shadowrocket + ',' + row.target);
  if (config.directIp) {
    for (const cidr of ['192.168.0.0/16', '10.0.0.0/8', '172.16.0.0/12'])
      lines.push('IP-CIDR,' + cidr + ',DIRECT,no-resolve');
    lines.push('GEOIP,CN,DIRECT');
  }
  return [...lines, 'FINAL,' + config.fallback, ''].join('\n');
}
function override(config: ShadowrocketConfig & { interval: number }, routes: Route[]) {
  const providers = Object.fromEntries(
    routes.map((r) => [
      'prm-' + r.slug,
      {
        type: 'http',
        behavior: 'classical',
        url: r.url + formats['yaml-classical'],
        path: './ruleset/prm-' + r.slug + '.yaml',
        interval: config.interval,
      },
    ]),
  );
  const rules = routes.map((r) => 'RULE-SET,prm-' + r.slug + ',' + r.target);
  if (config.fallback) {
    if (config.directIp) rules.push('GEOIP,LAN,DIRECT', 'GEOIP,CN,DIRECT');
    rules.push('MATCH,' + config.fallback);
  }
  const yaml = [
    routes.length ? 'rule-providers:' : 'rule-providers: {}',
    ...Object.entries(providers).map(([name, value]) => '  ' + name + ': ' + JSON.stringify(value)),
    rules.length ? 'rules:' : 'rules: []',
    ...rules.map((rule) => '  - ' + JSON.stringify(rule.replace(/,AUTO$/, ',PROXY'))),
    '',
  ].join('\n');
  const providersJson = JSON.stringify(providers);
  const script = `function main(config) {
  const builtins = ["DIRECT","REJECT","REJECT-DROP","PASS","COMPATIBLE"];
  const valid = n => typeof n === "string" && n.trim() && !builtins.includes(n) && !n.includes(",");
  const nodes = (config.proxies || []).map(n => n.name).filter(valid);
  const groups = (config["proxy-groups"] || []).filter(g => valid(g.name) && (
    (g.proxies || []).some(valid) || (g.use || []).length || g["include-all"] || g["include-all-proxies"] || g["include-all-providers"]
  ));
  const selectable = groups.filter(g => g.type === "select" && g.name !== "GLOBAL");
  const primary = selectable.filter(g => !builtins.includes((g.proxies || [])[0]));
  const original = config.rules || [];
  let active;
  for (let i = original.length - 1; i >= 0; i--) {
    const parts = original[i].split(",");
    if (parts.length < 2 || !/^(MATCH|FINAL)$/i.test(parts[0].trim())) continue;
    const target = parts[1].trim();
    active = primary.find(g => g.name === target);
    if (active && active.proxies && active.proxies.includes("DIRECT")) {
      active = primary.find(g => g.name === active.proxies[0]) || active;
    }
    break;
  }
  active = active || primary.find(g => /节点选择|手动选择|手动切换|代理选择|全球加速|^proxy$/i.test(g.name))
    || primary[0] || selectable[0] || groups.find(g => g.name !== "GLOBAL") || groups[0];
  const auto = active ? active.name : nodes[0];
  if (!auto) return config;
  const providers = ${providersJson};
  const managed = ${JSON.stringify(rules)}.map(rule => {
    const pos = rule.lastIndexOf(",") + 1;
    const name = rule.slice(pos);
    if (name !== "AUTO" && (name === "REJECT" || name === "DIRECT" || nodes.includes(name) || groups.some(g => g.name === name))) return rule;
    return rule.slice(0, pos) + auto;
  });
  config["rule-providers"] = Object.assign({}, config["rule-providers"], providers);
  config.rules = ${
    config.fallback
      ? 'managed'
      : 'managed.concat(original.filter(r => !r.startsWith("RULE-SET,") || !Object.prototype.hasOwnProperty.call(providers, r.split(",")[1])))'
  };
  return config;
}
`;
  return { yaml, script };
}
async function client(env: Env, sr: boolean, input?: unknown) {
  const key = sr ? 'shadowrocketConfig' : 'clashConfig';
  const stored = await get(env.db, key);
  const fallback = sr ? 'PROXY' : 'AUTO';
  const defaults = { targets: {}, fallback, directIp: true, interval: 900 };
  const schema = sr ? shadow : clash;
  const old = schema.parse(stored ? JSON.parse(stored) : defaults);
  const chosen = input === undefined ? old : schema.parse(input);
  const { root, prefix } = await addresses(env);
  const targets: Record<string, string> = {};
  const routes: Route[] = [];
  const groups = await categories(env.db);
  for (const group of groups) {
    if (!group.enabled || !(group.tokenLinksEnabled || group.publicLinksEnabled)) continue;
    const target = Object.hasOwn(chosen.targets, group.id) ? chosen.targets[group.id] : defaultTarget(group, fallback);
    targets[group.id] = target;
    const base = prefix(group);
    if (base) routes.push({ slug: group.slug, url: base + '/' + group.slug, target });
  }
  if (input !== undefined) {
    const saved = { ...targets };
    for (const g of groups) if (!saved[g.id] && old.targets[g.id]) saved[g.id] = old.targets[g.id];
    await env.db.batch([put(key, JSON.stringify({ ...chosen, targets: saved }))]);
  }
  const config = { ...chosen, targets };
  const remote = (name: string) => (root ? root + '/client/' + name : '');
  if (sr) {
    const url = remote('shadowrocket.conf');
    return { config, url, importUrl: url ? 'shadowrocket://config/add/' + url : '', preview: rocket(config, routes) };
  }
  return {
    config,
    scriptUrl: remote('clash-override.js'),
    yamlUrl: remote('mihomo-rules.yaml'),
    ...override(clash.parse(config), routes),
  };
}
for (const name of ['shadowrocket', 'clash']) {
  api.get('/client-config/' + name, async (c) => c.json(await client(c.env, name === 'shadowrocket')));
  api.put('/client-config/' + name, async (c) =>
    c.json(await client(c.env, name === 'shadowrocket', await c.req.json())),
  );
}
export const subscriptions = new Hono<App>();
const sharing = cors({ origin: '*', allowMethods: ['GET', 'HEAD', 'OPTIONS'], exposeHeaders: ['ETag'] });
subscriptions.use('/rules/*', sharing);
subscriptions.use('/sub/*', sharing);
subscriptions.use('/sub/:token/*', async (c, next) => {
  if (!c.env.RULE_TOKEN || !same(c.req.param('token'), c.env.RULE_TOKEN)) return c.notFound();
  await next();
});
function notModified(c: Ctx, name: string, tag: string) {
  c.header('ETag', tag);
  c.header('X-Robots-Tag', 'noindex, nofollow');
  c.header('Cache-Control', 'no-cache');
  c.header('Content-Disposition', 'inline; filename="' + name + '"');
  return c.req
    .header('If-None-Match')
    ?.split(/\s*,\s*/)
    .includes(tag);
}
subscriptions.get('/sub/:token/client/:name', async (c) => {
  const name = c.req.param('name');
  const result = await client(c.env, name === 'shadowrocket.conf');
  const text = !('script' in result)
    ? result.preview
    : name === 'clash-override.js'
      ? result.script
      : name === 'mihomo-rules.yaml'
        ? result.yaml
        : undefined;
  if (text === undefined) return c.notFound();
  return notModified(c, name, '"' + (await digest(text)) + '"') ? c.body(null, 304) : c.text(text);
});
subscriptions.get('/rules/:name', (c) => single(c, false));
subscriptions.get('/sub/:token/:name', (c) => single(c, true));
async function single(c: Ctx, privateLink: boolean) {
  const name = c.req.param('name')!;
  const suffix = Object.values(formats).find((ext) => name.endsWith(ext));
  if (!suffix) return c.notFound();
  const db = c.env.db;
  const access = privateLink ? 'c.tokenLinksEnabled' : 'c.publicLinksEnabled AND NOT c.tokenLinksEnabled';
  const [group] = await db.all<{ id: string; rev: string | null }>(
    `SELECT c.id, s.value AS rev FROM categories c
     LEFT JOIN settings s ON s.key = 'rev:' || c.id
     WHERE c.slug=? AND c.enabled AND ${access}`,
    name.slice(0, -suffix.length),
  );
  if (!group) return c.notFound();
  let rev = group.rev;
  if (!rev) {
    const key = 'rev:' + group.id;
    await db.batch([['INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)', key, id()]]);
    rev = await get(db, key);
  }
  const tag = '"' + rev + '-' + suffix + '"';
  if (notModified(c, name, tag)) return c.body(null, 304);
  const rows = await pageRows<Entry>(
    db,
    'SELECT type,value FROM (' + ranked('c.id=?') + ' AND enabled' + ordering + ')',
    group.id,
  );
  const values =
    suffix === '.txt'
      ? rows.map((r) => r.value)
      : rows.map((r) => r.type + ',' + r.value + (r.type === 'IP-CIDR' || r.type === 'IP-CIDR6' ? ',no-resolve' : ''));
  const text = suffix.endsWith('.yaml')
    ? values.length
      ? 'payload:\n' + values.map((x) => '  - ' + JSON.stringify(x)).join('\n')
      : 'payload: []'
    : values.join('\n');
  return c.text(text + '\n');
}
