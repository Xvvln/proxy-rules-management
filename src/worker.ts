import { resolve4, resolve6 } from 'node:dns/promises';
import ip from 'ipaddr.js';
import { init, fail, type Db, type Env, type Value } from './db.js';
import { app } from './app.js';
import { schedule } from './sources.js';
import { checkHost } from './network.js';
type Statement = { bind(...values: Value[]): Statement; all<T>(): Promise<{ results: T[] }> };
type Bindings = Pick<Env, 'SESSION_SECRET' | 'ADMIN_PASSWORD' | 'RULE_TOKEN' | 'BASE_URL'> & {
  DB: { prepare(sql: string): Statement; batch(queries: Statement[]): Promise<{ meta: { changes: number } }[]> };
  ASSETS: { fetch(request: Request): Promise<Response> };
};
const transport: Env['transport'] = async (url, proxy, agent, signal) => {
  if (proxy) fail('上游代理仅支持 Node 运行时');
  const host = checkHost(url.hostname);
  if (!ip.isValid(host)) {
    const results = await Promise.allSettled([resolve4(host), resolve6(host)]);
    const addresses = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
    if (!addresses.length) fail('域名解析失败');
    addresses.forEach(checkHost);
  }
  return fetch(url, { redirect: 'manual', headers: { 'User-Agent': agent || 'ProxyRulesManagement/1' }, signal });
};
let ready = false;
async function environment(b: Bindings, request?: Request): Promise<Env> {
  const prepared = (sql: string, args: Value[]) => {
    const statement = b.DB.prepare(sql);
    return args.length ? statement.bind(...args) : statement;
  };
  const db: Db = {
    paged: true,
    async all<T>(sql: string, ...args: Value[]) {
      return (await prepared(sql, args).all<T>()).results;
    },
    async batch(queries) {
      return (await b.DB.batch(queries.map(([sql, ...args]) => prepared(sql, args)))).map((r) => r.meta.changes);
    },
  };
  if (!ready) {
    await init(db);
    ready = true;
  }
  return {
    ...b,
    runtime: 'worker',
    db,
    transport,
    address: request?.headers.get('CF-Connecting-IP') || 'unknown',
    origin: request ? new URL(request.url).origin : '',
  };
}
export default {
  async fetch(request: Request, b: Bindings) {
    const url = new URL(request.url);
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/'))
      return b.ASSETS.fetch(new Request(new URL('/index.html', url)));
    if (url.pathname.startsWith('/assets/') || url.pathname === '/favicon.svg') return b.ASSETS.fetch(request);
    return app.fetch(request, await environment(b, request));
  },
  async scheduled(_event: unknown, b: Bindings) {
    await schedule(await environment(b));
  },
};
