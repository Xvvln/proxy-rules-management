import ip from 'ipaddr.js';
import { fail, type Env } from './db.js';
export function checkHost(raw: string) {
  const host = raw.toLowerCase().replace(/^\[|\]$|\.$/g, '');
  if (ip.isValid(host)) {
    const addr = ip.parse(host);
    if (addr.range() !== 'unicast' || (addr.kind() === 'ipv6' && !/^[23]/.test(addr.toNormalizedString())))
      fail('禁止访问非公网地址');
  } else if (!host.includes('.') || /(^|\.)(?:localhost|local|internal|lan|home|invalid|onion)$/.test(host))
    fail('禁止访问本地域名');
  return host;
}
export function webURL(raw: string, proxy = false) {
  if (!URL.canParse(raw) || /[\r\n]/.test(raw)) fail('网址无效');
  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol) || (!proxy && (url.username || url.password)))
    fail('请使用有效的 HTTP 或 HTTPS 地址');
  if (!proxy) checkHost(url.hostname);
  return url;
}
export async function download(
  env: Env,
  raw: string,
  proxy: string,
  agent: string,
  budget = { remaining: 20 * 1024 * 1024 },
) {
  const url = webURL(raw);
  const signal = AbortSignal.timeout(15000);
  const response = await Promise.race([
    env.transport(url, proxy, agent, signal),
    new Promise<never>((_, reject) =>
      signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true }),
    ),
  ]);
  const cap = budget.remaining;
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > cap) {
    await response.body?.cancel();
    fail(response.ok ? '来源超过 20 MB' : '上游返回 HTTP ' + response.status, 502);
  }
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let result = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    budget.remaining -= value.length;
    if (budget.remaining < 0) {
      await reader.cancel();
      fail('来源超过 20 MB', 502);
    }
    result += decoder.decode(value, { stream: true });
  }
  return result + decoder.decode();
}
