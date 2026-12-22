import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const MAX = 1024 * 1024;

/** This computer itself: loopback and unspecified addresses, also IPv4 written as IPv6. */
export function isSelf(address: string): boolean {
  const a = address.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (a === 'localhost' || a.endsWith('.localhost')) return true;
  // IPv4 inside IPv6 (::ffff:127.0.0.1, also written as ::ffff:7f00:1).
  let v4 = a.startsWith('::ffff:') ? a.slice(7) : a;
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v4);
  if (hex && a.startsWith('::ffff:')) {
    const n = (parseInt(hex[1], 16) << 16) | parseInt(hex[2], 16);
    v4 = [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
  }
  if (net.isIPv4(v4)) return v4.startsWith('127.') || v4.startsWith('0.');
  return a === '::1' || a === '::' || /^0*:0*:0*:0*:0*:0*:0*:0*1?$/.test(a);
}

/**
 * A Get data step reading a web address: GET only, no cookies or keys of this app, at most 1 MB and 30 seconds,
 * redirects not followed. iAgentHub's own port on this computer is refused where the connection is made, after the
 * name is resolved, so no other name for this computer reaches it.
 */
export async function workflowFetch(url: string, ownPort: number): Promise<string> {
  const r = await workflowRequest({ method: 'GET', url, headers: [] }, ownPort);
  if (r.status >= 400) throw new Error(`${new URL(url).host} answered ${r.status}: ${r.body.slice(0, 300)}`);
  return r.body;
}

/**
 * A web request step: the method, headers and body it was given, no cookies or keys of this app, at most 1 MB back and
 * 30 seconds, redirects not followed, iAgentHub's own port on this computer refused. Any answer comes back with its status.
 */
export function workflowRequest(req: { method: string; url: string; headers: [string, string][]; body?: string }, ownPort: number): Promise<{ status: number; body: string }> {
  const { url } = req;
  const u = new URL(url);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return Promise.reject(new Error('Use an http:// or https:// address.'));
  if (u.username || u.password) return Promise.reject(new Error('Do not put a user name or password in the address.'));
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  const refused = () => new Error('This address is iAgentHub itself.');
  if (port === ownPort && isSelf(u.hostname)) return Promise.reject(refused());
  const lookup: net.LookupFunction = (host, options, cb) => {
    dns.lookup(host, { ...options, all: true }, (err, list) => {
      if (err) return cb(err, '', 0);
      const all = list as dns.LookupAddress[];
      if (port === ownPort && all.some((x) => isSelf(x.address))) return cb(refused(), '', 0);
      if (options.all) return (cb as unknown as (e: null, l: dns.LookupAddress[]) => void)(null, all);
      cb(null, all[0].address, all[0].family);
    });
  };
  const request = u.protocol === 'https:' ? https.request : http.request;
  const headers: Record<string, string> = { accept: 'application/json, text/plain;q=0.9, */*;q=0.5' };
  for (const [k, v] of req.headers) headers[k.toLowerCase()] = v;
  const body = req.body === undefined ? undefined : Buffer.from(req.body, 'utf8');
  if (body) {
    headers['content-length'] = String(body.length);
    headers['content-type'] ??= /^\s*[[{]/.test(req.body!) ? 'application/json' : 'text/plain; charset=utf-8';
  }
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const fail = (e: Error) => reject(e.message === refused().message ? e : new Error(`${u.host} could not be read: ${e.message}.`));
    const r = request(u, { method: req.method, lookup, agent: false, timeout: 30_000, headers }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400) {
        res.destroy();
        return reject(new Error(`${u.host} sends to another address (${res.statusCode}). Redirects are not followed; use the final address.`));
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX) {
          res.destroy();
          reject(new Error('The answer is larger than 1 MB.'));
        } else chunks.push(c);
      });
      res.on('error', fail);
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    r.on('timeout', () => r.destroy(new Error('no answer in 30 seconds')));
    r.on('error', fail);
    // 30 seconds for all of it, also when an answer comes in a drop at a time.
    const all = setTimeout(() => r.destroy(new Error('no full answer in 30 seconds')), 30_000);
    r.on('close', () => clearTimeout(all));
    r.end(body);
  });
}
