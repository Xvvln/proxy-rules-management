import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { nodeTransport } from '../src/transport.js';
import { runInNewContext } from 'node:vm';
import { app } from '../src/app.js';
import { openDb } from '../src/sqlite.js';
import { get, type Env } from '../src/db.js';
import { checkHost, download, webURL } from '../src/network.js';
import { schedule } from '../src/sources.js';

async function start(t: TestContext) {
  const db = await openDb(':memory:');
  t.after(() => db.close());
  const origin = 'https://panel.example';
  const env: Env = {
    runtime: 'node',
    db,
    origin,
    address: 'test',
    SESSION_SECRET: crypto.randomUUID(),
    ADMIN_PASSWORD: 'first-pass',
    RULE_TOKEN: 'sample',
    transport: async () => new Response("payload:\n  - '+.example.org'\n  - 'DOMAIN,panel.test'\n"),
  };
  let cookie = '';
  const raw = (url: string, body?: unknown, method = body ? 'POST' : 'GET', headers: Record<string, string> = {}) =>
    app.request(
      origin + url,
      {
        method,
        headers: { origin, cookie, 'content-type': 'application/json', ...headers },
        body: body ? JSON.stringify(body) : undefined,
      },
      env,
    );
  const login = async (password = env.ADMIN_PASSWORD) => {
    const r = await raw('/api/auth/login', { password });
    assert.equal(r.status, 200);
    const signed = r.headers.get('set-cookie')!;
    assert.match(signed, /HttpOnly/i);
    cookie = signed.split(';')[0];
    return cookie;
  };
  async function api(url: string, body?: unknown, method?: string) {
    const r = await raw('/api/' + url, body, method);
    assert.ok(r.ok, url + ' ' + r.status + ' ' + (!r.ok ? await r.text() : ''));
    return r.json();
  }
  const group = async (slug: string) => (await api('rulesets', { slug, name: slug })).id as string;
  await login();
  return { api, raw, env, group, login };
}
test('signed sessions, origin enforcement, throttling and password revocation', async (t) => {
  const { api, raw, env, login } = await start(t);
  const first = await login();
  await login();
  assert.equal((await raw('/api/settings', {}, 'PATCH', { origin: 'https://elsewhere.example' })).status, 403);
  assert.equal((await raw('/api/settings', undefined, 'GET', { cookie: first + 'x' })).status, 401);
  const route = 'auth/password';
  assert.equal((await raw('/api/' + route, { currentPassword: 'first-pass', newPassword: 'short' })).status, 400);
  await api(route, { currentPassword: 'first-pass', newPassword: 'new-password' });
  for (const headers of [{ cookie: first }, undefined])
    assert.equal((await raw('/api/settings', undefined, 'GET', headers)).status, 401);
  assert.equal((await raw('/api/auth/login', { password: 'first-pass' })).status, 401);
  await login('new-password');
  const hash = await get(env.db, 'adminPasswordHash');
  assert.match(hash, /^[a-f0-9]{32}:[a-f0-9]{64}$/);
  for (const path of ['rulesets', 'settings', 'backup']) assert.ok(!JSON.stringify(await api(path)).includes(hash));
  for (let i = 0; i < 9; i++)
    assert.equal((await raw('/api/auth/login', { password: 'wrong' })).status, i < 8 ? 401 : 429);
});
test('proxy stays private, API keys cannot write it or recover it from backups', async (t) => {
  const { api, raw, env } = await start(t);
  const proxy = 'http://local:private@proxy.example:9000/?token=secret';
  await api('settings', { upstreamProxyUrl: proxy }, 'PATCH');
  await api('settings', { baseUrl: 'https://rules.example' }, 'PATCH');
  assert.equal(await get(env.db, 'upstreamProxyUrl'), proxy);
  const { apiKey, id } = await api('api-keys', { note: 'phone' });
  const auth = { authorization: 'Bearer ' + apiKey };
  for (const path of ['settings', 'rulesets', 'rulesets?summary=1']) {
    const resp = await raw('/api/' + path, undefined, 'GET', auth);
    assert.equal(resp.status, 200);
    const text = await resp.text();
    assert.match(text, /upstreamProxyConfigured":true/);
    assert.doesNotMatch(text, /proxy\.example|upstreamProxyUrl|secret/);
  }
  for (const path of ['api-keys', 'auth/password', 'backup', 'settings'])
    assert.equal(
      (await raw('/api/' + path, { upstreamProxyUrl: '' }, path === 'settings' ? 'PATCH' : 'POST', auth)).status,
      403,
    );
  assert.doesNotMatch(JSON.stringify(await api('backup')), /upstreamProxy|proxy\.example/);
  await api('api-keys/' + id, { note: 'updated' }, 'PATCH');
  assert.equal((await api('api-keys')).keys[0].note, 'updated');
  await api('api-keys/' + id, undefined, 'DELETE');
  assert.equal((await raw('/api/rules', undefined, 'GET', auth)).status, 401);
  await api('settings', { upstreamProxyUrl: '' }, 'PATCH');
  assert.equal(await get(env.db, 'upstreamProxyUrl'), '');
});
test('reject special address space, redirects and oversized streams', async (t) => {
  for (const h of [
    'localhost',
    '10.1.2.3',
    '169.254.169.254',
    '::1',
    '198.18.0.1',
    'fc00::2',
    '::ffff:127.0.0.1',
    '192.0.2.8',
  ])
    assert.throws(() => checkHost(h));
  assert.throws(() => webURL('http://0x7f000001/'));
  const { env } = await start(t);
  env.transport = async () => Response.redirect('http://localhost');
  await assert.rejects(download(env, 'https://public.example', '', ''), /302/);
  env.transport = async () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          controller.enqueue(new Uint8Array(1024 * 1024));
        },
      }),
    );
  await assert.rejects(download(env, 'https://public.example', '', ''), /20 MB/);
});
test('a live duplicate wins across list, probe and output; source migration is atomic', async (t) => {
  const { api, raw, group, env } = await start(t);
  const a = await group('first'),
    b = await group('second');
  const path = 'rulesets/' + a + '/sources';
  const create = async (name: string) => (await api(path, { name, url: 'https://data.example/' + name })).id;
  const one = await create('one'),
    two = await create('two');
  await schedule(env);
  await api(path + '/' + one + '/toggle', { enabled: false });
  const result = await api('rules?categoryId=' + a + '&q=example');
  assert.equal(result.rules[0].sourceId, two);
  assert.equal((await api('rules?sourceId=' + one)).rules.length, 2);
  assert.equal((await api('rules/test', { target: 'https://www.example.org/foo' })).first.source, 'two');
  assert.match(await (await raw('/sub/sample/first.list')).text(), /DOMAIN-SUFFIX,example.org/);
  await api(path + '/' + two, { targetCategoryId: b }, 'PATCH');
  assert.ok((await api('rules?sourceId=' + two)).rules.every((r: { categoryId: string }) => r.categoryId === b));
  const dup = await create('two');
  assert.equal((await raw('/api/' + path + '/' + dup, { targetCategoryId: b }, 'PATCH')).status, 409);
  assert.equal((await api('rules/test', { target: 'example.org' })).first.categoryName, 'second');
  env.transport = async () => new Response('', { status: 503 });
  assert.equal((await raw('/api/rulesets/' + b + '/sources/' + two + '/sync', {})).status, 502);
  assert.equal((await api('rules?categoryId=' + b)).rules.length, 2);
});
test('geo includes, mirror, interval bounds and leased sources', async (t) => {
  const { env, api, group, raw } = await start(t);
  const key = await group('geo'),
    src = 'rulesets/' + key + '/sources';
  await api('settings', { githubMirrorUrl: 'https://cdn.jsdelivr.net' }, 'PATCH');
  const paths: string[] = [];
  env.transport = async (u) => {
    paths.push(u.href);
    return new Response(
      u.pathname.endsWith('.txt')
        ? '8.8.0.0/16'
        : u.pathname.endsWith('/cn')
          ? 'include:ref\nfull:one.cn'
          : 'include:cn\ndomain:two.cn',
    );
  };
  for (const minutes of [4, 5.1, 43201])
    assert.equal(
      (await raw('/api/' + src, { sourceType: 'geoip', geoipName: 'cn', syncIntervalMinutes: minutes })).status,
      400,
    );
  const { id } = await api(src, { sourceType: 'geoip', geoipName: 'cn', syncIntervalMinutes: 5 });
  await api(src, { sourceType: 'geosite', geositeName: 'cn', syncIntervalMinutes: 43200 });
  await schedule(env);
  assert.equal(paths.length, 3);
  assert.ok(paths.every((v) => v.startsWith('https://cdn.jsdelivr.net/gh/')));
  assert.equal((await api('rules?source=geo')).rules.length, 3);
  await env.db.batch([['UPDATE sources SET lease=? WHERE id=?', Date.now() + 60000, id]]);
  assert.equal((await raw('/api/' + src + '/' + id, { name: 'change' }, 'PATCH')).status, 409);
});
test('conflicts, preview, pagination, category precedence and closed sets', async (t) => {
  const { api, raw, group, env } = await start(t);
  const a = await group('first'),
    b = await group('second'),
    one = 'rulesets/' + a + '/rules',
    two = 'rulesets/' + b + '/rules';
  const text =
    'DOMAIN-SUFFIX,news.test\nDOMAIN-SUFFIX,news.test\nPROCESS-NAME,App.exe\n10.0.0.0/8\nDOMAIN-KEYWORD,sport\nbad value';
  const { preview } = await api(one + '/import', { text });
  assert.equal(preview.rules.length, 4);
  assert.equal(preview.duplicateValues.length, 1);
  assert.equal(preview.invalidValues.length, 1);
  assert.equal((await api('rules')).rules.length, 0);
  await api(one + '/import', { text, confirm: true });
  const page = await api('rules?limit=2');
  assert.equal((await api('rules?limit=2&cursor=' + page.nextCursor)).nextCursor, null);
  const probe = (target: string) => api('rules/test', { target });
  for (const target of ['10.2.1.1', 'app.exe', 'sport.test'])
    assert.equal((await probe(target)).first.categoryName, 'first');
  assert.equal((await raw('/api/' + two, { value: 'news.test' })).status, 409);
  await api(two, { value: 'news.test', replaceConflicts: true });
  const { rule } = await api(one, { type: 'DOMAIN', value: 'a.news.test' });
  assert.equal((await probe('a.news.test')).covered.length, 1);
  await api('rulesets/' + b, { sortOrder: -2 }, 'PATCH');
  assert.equal((await probe('a.news.test')).first.categoryName, 'second');
  await api('rulesets/' + b, { tokenLinksEnabled: false, publicLinksEnabled: false }, 'PATCH');
  assert.equal((await probe('a.news.test')).first.categoryName, 'first');
  env.RULE_TOKEN = '';
  assert.equal((await probe('a.news.test')).first, null);
  await api(one + '/' + rule.id, { targetCategoryId: b }, 'PATCH');
  assert.equal((await api('rules?categoryId=' + b)).rules.length, 2);
});
test('import previous JSON, preserve IDs, names and policy maps without private settings', async (t) => {
  const { api, env } = await start(t);
  const config = { targets: { personal: 'DIRECT' }, fallback: 'PROXY', directIp: false };
  const legacy = {
    version: '1.1.0',
    settings: { baseUrl: 'https://backup.example', adminPasswordHash: 'never', upstreamProxyUrl: 'never' },
    categories: [
      {
        id: 'personal',
        slug: 'me',
        name: '个人直连',
        sortOrder: 35,
        enabled: true,
        publicLinksEnabled: false,
        tokenLinksEnabled: true,
        rules: [{ id: 'r1', type: 'DOMAIN', value: 'demo.test', enabled: true, note: '自用' }],
        sources: [
          {
            id: 's1',
            name: '自选名单',
            sourceType: 'url',
            url: 'https://data.example/a',
            syncIntervalMinutes: 90,
            enabled: true,
          },
        ],
      },
    ],
    clashConfig: { ...config, interval: 7200 },
    shadowrocketConfig: config,
  };
  assert.deepEqual(await api('backup/validate', legacy), { categories: 1, rules: 1, sources: 1 });
  await api('backup', legacy, 'PUT');
  assert.equal((await api('rules/test', { target: 'demo.test' })).first.categoryName, '个人直连');
  const snapshot = await api('backup');
  assert.equal(snapshot.categories[0].rules[0].note, '自用');
  assert.equal(snapshot.categories[0].sources[0].name, '自选名单');
  assert.deepEqual(snapshot.clashConfig, legacy.clashConfig);
  assert.deepEqual(snapshot.shadowrocketConfig, config);
  assert.equal(await get(env.db, 'adminPasswordHash'), '');
  assert.equal(await get(env.db, 'upstreamProxyUrl'), '');
  await api('backup', snapshot, 'PUT');
  assert.deepEqual((await api('backup')).categories, snapshot.categories);
});
test('all clients, private links, validators and execution of AUTO in a fresh JS context', async (t) => {
  const { api, raw, group, env } = await start(t);
  const direct = await group('personal-direct'),
    proxy = await group('my-proxy');
  await api('rulesets/' + direct + '/rules', { value: 'home.test' });
  await api('rulesets/' + proxy, { tokenLinksEnabled: false, publicLinksEnabled: true, sortOrder: -1 }, 'PATCH');
  await api('settings', { baseUrl: 'https://site.example' }, 'PATCH');
  const root = '/sub/sample/client/';
  for (const name of ['shadowrocket.conf', 'mihomo-rules.yaml', 'clash-override.js'])
    assert.equal((await raw('/sub/no/client/' + name)).status, 404);
  for (const suffix of ['_Classical.yaml', '.yaml', '-shadowrocket.list', '.list', '.txt']) {
    const path = '/sub/sample/personal-direct' + suffix;
    const response = await raw(path);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.match(await response.text(), /home.test/);
    assert.equal((await raw(path, undefined, 'GET', { 'If-None-Match': response.headers.get('etag')! })).status, 304);
    assert.equal((await raw('/rules/personal-direct' + suffix)).status, 404);
    assert.equal((await raw('/sub/wrong/personal-direct' + suffix)).status, 404);
  }
  const sr = await api('client-config/shadowrocket');
  assert.equal(sr.importUrl, 'shadowrocket://config/add/https://site.example' + root + 'shadowrocket.conf');
  assert.match(
    sr.preview,
    /rules\/my-proxy-shadowrocket.list,PROXY[\s\S]*sub\/sample\/personal-direct-shadowrocket.list,DIRECT/,
  );
  assert.doesNotMatch(sr.preview, /\[Proxy/);
  const off = await api('client-config/shadowrocket', { ...sr.config, directIp: false, fallback: 'DIRECT' }, 'PUT');
  assert.doesNotMatch(off.preview, /GEOIP/);
  assert.equal(await (await raw(root + 'shadowrocket.conf')).text(), off.preview);
  env.BASE_URL = 'https://override.example';
  const cl = await api('client-config/clash');
  assert.match(cl.scriptUrl, /^https:\/\/override\.example/);
  assert.match(await (await raw(root + 'mihomo-rules.yaml')).text(), /MATCH,PROXY/);
  const script = await (await raw(root + 'clash-override.js')).text();
  const main = runInNewContext(script + ';main');
  const nodes = [{ name: 'alpha' }];
  assert.equal(
    main({ proxies: nodes, 'proxy-groups': [{ name: 'pick', type: 'select', proxies: ['alpha'] }] }).rules.at(-1),
    'MATCH,pick',
  );
  assert.equal(main({ proxies: nodes }).rules.at(-1), 'MATCH,alpha');
  const empty = { rules: ['MATCH,DIRECT'] };
  assert.equal(main(empty), empty);
  assert.deepEqual(empty.rules, ['MATCH,DIRECT']);
  const keep = await api('client-config/clash', { ...cl.config, fallback: '' }, 'PUT');
  assert.equal(
    runInNewContext(keep.script + ';main')({ proxies: nodes, rules: ['MATCH,old'] }).rules.at(-1),
    'MATCH,old',
  );
});

test('native CONNECT sends credentials to the proxy only', async (t) => {
  const proxy = createServer();
  t.after(() => {
    proxy.close();
  });
  let destination = '',
    credentials = '',
    request = '';
  proxy.on('connect', (req, stream) => {
    destination = req.url!;
    credentials = req.headers['proxy-authorization']!;
    stream.write('HTTP/1.1 200 OK\r\n\r\n');
    stream.once('data', (bytes) => {
      request = bytes.toString();
      stream.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok');
    });
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const endpoint = proxy.address();
  assert.ok(endpoint && typeof endpoint === 'object');
  const url = 'http://alice:p%40ss@127.0.0.1:' + endpoint.port;
  const response = await nodeTransport(new URL('http://1.1.1.1/fixture'), url, '', AbortSignal.timeout(2000));
  assert.equal(await response.text(), 'ok');
  assert.equal(destination, '1.1.1.1:80');
  assert.equal(credentials, 'Basic ' + Buffer.from('alice:p@ss').toString('base64'));
  assert.match(request, /GET \/fixture HTTP/);
  assert.doesNotMatch(request, /Authorization|alice/i);
});

test('bootstrap requires a web session and commits the whitelist before syncing', async (t) => {
  const { api, raw, env } = await start(t);
  const { apiKey } = await api('api-keys', { note: '捷径' });
  const input = { mode: 'whitelist', sync: true };
  assert.equal(
    (await raw('/api/bootstrap', input, 'POST', { cookie: '', authorization: 'Bearer ' + apiKey })).status,
    403,
  );
  env.transport = async (url) =>
    url.pathname.endsWith('/private.txt') ? new Response('', { status: 503 }) : new Response('example.org');
  const result = await api('bootstrap', input);
  assert.deepEqual(result.sync, { succeeded: 1, failed: 1 });
  const backup = await api('backup');
  const [direct, proxy, cn] = backup.categories;
  assert.deepEqual(
    backup.categories.map((g: { slug: string }) => g.slug),
    ['personal-direct', 'personal-proxy', 'cn-direct'],
  );
  for (const g of backup.categories) assert.ok(g.tokenLinksEnabled && !g.publicLinksEnabled);
  assert.ok(direct.sortOrder < proxy.sortOrder && proxy.sortOrder < cn.sortOrder);
  assert.equal(direct.sources.length + proxy.sources.length, 0);
  assert.deepEqual(
    cn.sources
      .map((s: { url: string; syncIntervalMinutes: number }) => [s.url.split('/').pop(), s.syncIntervalMinutes])
      .sort(),
    [
      ['direct.txt', 1440],
      ['private.txt', 1440],
    ],
  );
  for (const [config, exit] of [
    [backup.clashConfig, 'AUTO'],
    [backup.shadowrocketConfig, 'PROXY'],
  ]) {
    assert.deepEqual(config.targets, { [direct.id]: 'DIRECT', [proxy.id]: exit, [cn.id]: 'DIRECT' });
    assert.equal(config.directIp, true);
    assert.equal(config.fallback, exit);
  }
  assert.equal((await api('rules/test', { target: 'example.org' })).first.categoryName, '国内直连');
  assert.equal((await raw('/api/bootstrap', { mode: 'blacklist' })).status, 409);
  assert.deepEqual((await api('backup')).categories, backup.categories);
});
test('blacklist starts with a single unsynced feed and both clients default to DIRECT', async (t) => {
  const { api, raw } = await start(t);
  const results = await Promise.all(
    ['blacklist', 'blacklist'].map((mode) => raw('/api/bootstrap', { mode, sync: false })),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  const { categories, clashConfig, shadowrocketConfig } = await api('backup');
  const [direct, proxy, foreign] = categories;
  assert.equal(foreign.slug, 'global-proxy');
  assert.equal(foreign.sources.length, 1);
  assert.equal(foreign.sources[0].url, 'https://raw.githubusercontent.com/Loyalsoldier/clash-rules/release/proxy.txt');
  assert.equal(foreign.sources[0].syncIntervalMinutes, 1440);
  assert.equal((await api('rules')).rules.length, 0);
  for (const [config, exit] of [
    [clashConfig, 'AUTO'],
    [shadowrocketConfig, 'PROXY'],
  ]) {
    assert.deepEqual(config.targets, { [direct.id]: 'DIRECT', [proxy.id]: exit, [foreign.id]: exit });
    assert.equal(config.directIp, false);
    assert.equal(config.fallback, 'DIRECT');
  }
});
test('manual batches skip remote rows, unknown IDs and move conflicts without deleting originals', async (t) => {
  const { api, raw } = await start(t);
  const {
    categories: [a, b],
  } = await api('bootstrap', { mode: 'blacklist', sync: true });
  const [remote] = (await api('rules?source=upstream')).rules;
  const path = 'rulesets/' + a.id + '/rules';
  const first = (await api(path, { value: 'one.test' })).rule;
  const second = (await api(path, { value: 'two.test' })).rule;
  const ids = [first.id, second.id, remote.id, 'missing'];
  const batch = (action: string, targetCategoryId?: string) => api('rules/batch', { ids, action, targetCategoryId });
  for (const action of ['disable', 'enable']) {
    assert.deepEqual(await batch(action), { affected: 2, skipped: 2 });
    assert.equal((await api('rules?source=manual')).rules[0].enabled, action === 'enable');
    assert.equal((await api('rules?source=upstream')).rules[0].enabled, true);
  }
  for (const bad of [[], Array(201).fill('bad')])
    assert.equal((await raw('/api/rules/batch', { ids: bad, action: 'delete' })).status, 400);
  assert.equal((await raw('/api/rules/batch', { ids, action: 'move', targetCategoryId: 'missing' })).status, 404);
  // Imported libraries can legitimately contain the same manual rule in multiple categories.
  const backup = await api('backup');
  backup.categories[1].rules.push({ ...first, id: 'existing', categoryId: b.id });
  await api('backup', backup, 'PUT');
  const feed = backup.categories[2].sources[0];
  await api('rulesets/' + backup.categories[2].id + '/sources/' + feed.id + '/sync', {});
  ids[2] = (await api('rules?source=upstream')).rules[0].id;
  assert.deepEqual(await batch('move', b.id), { affected: 1, skipped: 3 });
  assert.equal((await api('rules?categoryId=' + a.id)).rules[0].id, first.id);
  assert.equal((await api('rules?categoryId=' + b.id)).rules.length, 2);
  assert.deepEqual(await batch('delete'), { affected: 2, skipped: 2 });
  assert.equal((await api('rules?source=manual')).rules[0].id, 'existing');
  assert.equal((await api('rules?source=upstream')).rules[0].id, ids[2]);
});
test('quick-add supports Bearer, names, slugs and IDs, with explicit conflict replacement', async (t) => {
  const { api, raw, env } = await start(t);
  const {
    categories: [direct, proxy],
  } = await api('bootstrap', { mode: 'whitelist', sync: true });
  const { apiKey } = await api('api-keys', {});
  env.BASE_URL = 'https://quick.example/';
  assert.equal((await api('api-keys')).quickAddUrl, 'https://quick.example/api/quick-add');
  const send = (body: object, key = apiKey) =>
    raw('/api/quick-add', body, 'POST', { authorization: 'Bearer ' + key, cookie: '', origin: '' });
  const input = {
    target: 'https://WWW.Bilibili.com:443/video/abc?foo=1',
    category: '个人直连',
    rootDomain: true,
    note: '分享',
  };
  assert.equal((await send(input, 'invalid')).status, 401);
  const r = await send(input);
  assert.equal(r.status, 201);
  const saved = await r.json();
  assert.equal(saved.rule.value, 'bilibili.com');
  assert.equal(saved.rule.note, '分享');
  assert.equal(saved.category.id, direct.id);
  assert.equal(saved.message, '已将 bilibili.com 加入「个人直连」');
  assert.equal((await send({ ...input, category: 'PERSONAL-PROXY' })).status, 409);
  assert.equal((await send({ ...input, replaceConflicts: true, category: 'PERSONAL-PROXY' })).status, 201);
  const same = await api('quick-add', { ...input, category: proxy.id, note: '更新', replaceConflicts: true });
  assert.equal(same.rule.note, '更新');
  assert.equal((await api('rules?source=manual')).rules.length, 1);
  assert.equal((await api('rules/test', { target: 'bilibili.com' })).first.categoryName, '个人代理');
  await api('quick-add', { ...input, target: 'm.example.org', replaceConflicts: true });
  assert.equal((await api('rules?source=upstream&q=example.org')).rules.length, 1);
  assert.equal((await api('quick-add', { ...input, target: 'a.store.com.cn/products' })).rule.value, 'store.com.cn');
  assert.equal((await api('quick-add', { ...input, target: 'WeChat.exe' })).rule.type, 'PROCESS-NAME');
});

test('AUTO unwraps the final fallback group once, ahead of service and direct selectors', async (t) => {
  const { api } = await start(t);
  const { script } = await api('client-config/clash');
  const main = runInNewContext(script + ';main');
  const config = {
    proxies: [{ name: '东京' }],
    'proxy-groups': [
      { type: 'select', name: 'GLOBAL', proxies: ['东京', 'DIRECT'] },
      { type: 'select', name: '🎯 全球直连', proxies: ['DIRECT', '🚀 节点选择'] },
      { type: 'select', name: '🛑 广告拦截', proxies: ['REJECT', 'DIRECT', '🚀 节点选择'] },
      { type: 'select', name: '🍎 苹果服务', proxies: ['东京', 'DIRECT'] },
      { type: 'select', name: '手动切换', proxies: ['东京'] },
      { type: 'select', name: '🚀 节点选择', proxies: ['手动切换', 'DIRECT'] },
      { type: 'select', name: '🐟 漏网之鱼', proxies: ['🚀 节点选择', 'DIRECT'] },
    ],
    rules: ['FINAL,🍎 苹果服务', 'MATCH,🐟 漏网之鱼'],
  };
  assert.equal(main(config).rules.at(-1), 'MATCH,🚀 节点选择');
});
test('AUTO uses Proxy when a blacklist ends in DIRECT', async (t) => {
  const { api, group } = await start(t);
  await group('personal-proxy');
  const defaults = await api('client-config/clash');
  const { script } = await api(
    'client-config/clash',
    { ...defaults.config, fallback: 'DIRECT', directIp: false },
    'PUT',
  );
  const main = runInNewContext(script + ';main');
  const config = {
    proxies: [{ name: '香港' }],
    'proxy-groups': [
      { type: 'select', name: '🎯 全球直连', proxies: ['DIRECT', 'Proxy'] },
      { type: 'select', name: '🎬 流媒体', proxies: ['香港', 'DIRECT'] },
      { type: 'select', name: 'Proxy', proxies: ['香港', 'DIRECT'] },
    ],
    rules: ['MATCH,DIRECT'],
  };
  assert.deepEqual(Array.from(main(config).rules), ['RULE-SET,prm-personal-proxy,Proxy', 'MATCH,DIRECT']);
});

test('category validators skip rule reads, stay format-specific and ignore edits elsewhere', async (t) => {
  const { env, api, group, raw } = await start(t);
  const a = await group('large'),
    b = await group('personal');
  const path = '/sub/sample/large.list';
  const [first, concurrent] = await Promise.all([raw(path), raw(path)]);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('etag'), concurrent.headers.get('etag'));
  const tag = first.headers.get('etag')!;
  assert.ok(tag);
  const refresh = (url = path) => raw(url, undefined, 'GET', { 'If-None-Match': tag });
  const sql: string[] = [];
  const all = env.db.all.bind(env.db);
  env.db.all = (statement, ...args) => {
    sql.push(statement);
    return all(statement, ...args);
  };
  const cached = await refresh();
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.get('etag'), tag);
  assert.equal(cached.headers.get('cache-control'), 'no-cache');
  assert.equal(cached.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(await cached.text(), '');
  assert.ok(!sql.some((q) => /\brules\b/i.test(q)), sql.join('\n'));
  assert.equal((await refresh('/sub/sample/large.txt')).status, 200);
  const other = 'rulesets/' + b + '/rules';
  const { rule } = await api(other, { value: 'personal.example' });
  assert.equal((await refresh()).status, 304);
  await api(other + '/' + rule.id, undefined, 'DELETE');
  assert.equal((await refresh()).status, 304);
  await api('rulesets/' + a, { tokenLinksEnabled: false, publicLinksEnabled: false }, 'PATCH');
  assert.equal((await refresh()).status, 404);
  await api('rulesets/' + a, undefined, 'DELETE');
  assert.equal(await get(env.db, 'rev:' + a), '');
});

test('category validators follow replacements, source changes and backup restores', async (t) => {
  const { api, raw, group } = await start(t);
  const a = await group('alpha'),
    b = await group('beta');
  const path = 'rulesets/' + a;
  let tag = '';
  async function changed(expected: string) {
    const r = await raw('/sub/sample/alpha.list', undefined, 'GET', { 'If-None-Match': tag });
    assert.equal(r.status, 200);
    assert.notEqual(r.headers.get('etag'), tag);
    tag = r.headers.get('etag')!;
    assert.equal((await r.text()).trim(), expected);
  }
  await changed('');
  await api(path + '/rules', { value: 'manual.test' });
  await changed('DOMAIN-SUFFIX,manual.test');
  const saved = await api('backup');
  assert.doesNotMatch(JSON.stringify(saved), /rev:/);
  await api('rulesets/' + b + '/rules', { value: 'manual.test', replaceConflicts: true });
  await changed('');
  const { id } = await api(path + '/sources', { url: 'https://feed.example/rules' });
  const src = path + '/sources/' + id;
  await api(src + '/sync', {});
  const synced = 'DOMAIN-SUFFIX,example.org\nDOMAIN,panel.test';
  await changed(synced);
  await api(src + '/toggle', { enabled: false });
  await changed('');
  await api(src + '/toggle', { enabled: true });
  await changed(synced);
  await api(src, { targetCategoryId: b }, 'PATCH');
  await changed('');
  await api('backup', saved, 'PUT');
  await changed('DOMAIN-SUFFIX,manual.test');
  await api('backup', saved, 'PUT');
  await changed('DOMAIN-SUFFIX,manual.test');
  await api('quick-add', { category: 'beta', target: 'manual.test', replaceConflicts: true });
  await changed('');
});
