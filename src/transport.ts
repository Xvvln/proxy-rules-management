import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { isIP, type Socket } from 'node:net';
import { Readable } from 'node:stream';
import { checkHost, webURL } from './network.js';
import type { Env } from './db.js';

async function tunnel(proxy: URL, address: string, port: number, signal: AbortSignal) {
  const destination = (isIP(address) === 6 ? '[' + address + ']' : address) + ':' + port;
  const headers: http.OutgoingHttpHeaders = { Host: destination };
  if (proxy.username || proxy.password) {
    const auth = decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password);
    headers['Proxy-Authorization'] = 'Basic ' + Buffer.from(auth).toString('base64');
  }
  return new Promise<Socket>((resolve, reject) => {
    const client = proxy.protocol === 'https:' ? https : http;
    const req = client.request({
      hostname: proxy.hostname.replace(/^\[|\]$/g, ''),
      port: proxy.port || undefined,
      method: 'CONNECT',
      path: destination,
      headers,
      signal,
      agent: false,
    });
    req
      .on('error', reject)
      .on('connect', (res, socket, head) => {
        if (res.statusCode !== 200 || head.length) {
          socket.destroy();
          reject(new Error('CONNECT failed'));
        } else resolve(socket);
      })
      .end();
  });
}
export const nodeTransport: Env['transport'] = async (url, proxy, agent, signal) => {
  const host = checkHost(url.hostname);
  const secure = url.protocol === 'https:';
  const port = Number(url.port) || (secure ? 443 : 80);
  let target = host;
  if (!proxy) {
    const records = await lookup(host, { all: true, order: 'ipv4first' });
    for (const record of records) checkHost(record.address);
    target = records[0].address;
  }
  signal.throwIfAborted();
  // Pin the vetted IP for direct connections; delegate DNS to the user's proxy via CONNECT hostname.
  const socket = proxy ? await tunnel(webURL(proxy, true), target, port, signal) : undefined;
  const connection =
    socket && secure
      ? tls.connect({
          socket,
          servername: isIP(host) ? undefined : host,
          host,
          checkServerIdentity: (_, cert) => tls.checkServerIdentity(host, cert),
        })
      : socket;
  return new Promise((resolve, reject) => {
    const client = secure && !connection ? https : http;
    const req = client.request(
      {
        hostname: target,
        port,
        method: 'GET',
        path: url.pathname + url.search,
        signal,
        ...(connection
          ? { createConnection: () => connection }
          : { agent: false, servername: isIP(host) ? undefined : host }),
        headers: {
          Host: url.host,
          'User-Agent': agent || 'ProxyRulesManagement/1',
          Connection: 'close',
          'Accept-Encoding': 'identity',
        },
      },
      (res) => {
        const headers = new Headers();
        if (res.headers['content-length']) headers.set('Content-Length', res.headers['content-length']);
        const status = res.statusCode!;
        if (status !== 200) {
          res.destroy();
          reject(new Error('HTTP ' + status));
          return;
        }
        resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { headers }));
      },
    );
    req.on('error', reject).end();
  });
};
