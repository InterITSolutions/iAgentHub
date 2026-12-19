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
export function workflowFetch(url: string, ownPort: number): Promise<string> {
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
  const get = u.protocol === 'https:' ? https.get : http.get;
  return new Promise<string>((resolve, reject) => {
    const fail = (e: Error) => reject(e.message === refused().message ? e : new Error(`${u.host} could not be read: ${e.message}.`));
    const req = get(u, { lookup, agent: false, timeout: 30_000, headers: { accept: 'application/json, text/plain;q=0.9, */*;q=0.5' } }, (res) => {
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
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if ((res.statusCode ?? 0) >= 400) reject(new Error(`${u.host} answered ${res.statusCode}: ${body.slice(0, 300)}`));
        else resolve(body);
      });
    });
    req.on('timeout', () => req.destroy(new Error('no answer in 30 seconds')));
    req.on('error', fail);
    // 30 seconds for all of it, also when an answer comes in a drop at a time.
    const all = setTimeout(() => req.destroy(new Error('no full answer in 30 seconds')), 30_000);
    req.on('close', () => clearTimeout(all));
  });
}
