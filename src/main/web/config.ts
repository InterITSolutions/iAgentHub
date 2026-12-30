import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { WebConfig } from './types';

export const webFile = (userData: string) => path.join(userData, 'web.json');
export const authFile = (userData: string) => path.join(userData, 'web-auth.json');
export const vaultFile = (userData: string) => path.join(userData, 'web-vault.key');

/**
 * The address people type in the browser. A passkey belongs to a name and needs https, so an IP address or plain http
 * is refused; only http://localhost (an SSH tunnel) is as safe for the browser.
 */
export function cleanOrigin(text: string): string {
  let u: URL;
  try {
    u = new URL(/^[a-z]+:\/\//i.test(text.trim()) ? text.trim() : `https://${text.trim()}`);
  } catch {
    throw new Error('That is not an address. Example: https://hub.example.com');
  }
  if (u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash)
    throw new Error('Only the name, without a path. Example: https://hub.example.com');
  const host = u.hostname;
  if (u.protocol === 'http:' && host === 'localhost') return u.origin;
  if (u.protocol !== 'https:') throw new Error('It has to start with https://. Plain http works only for http://localhost through an SSH tunnel.');
  if (net.isIP(host.replace(/^\[|\]$/g, ''))) throw new Error('A passkey can not belong to an IP address. Use a name, for example https://hub.example.com');
  if (!host.includes('.') && host !== 'localhost') throw new Error('Use the full name, for example https://hub.example.com');
  return u.origin;
}

/** One address of this computer; never all of them at once, so nobody opens it to the internet by accident. */
export function cleanHost(text: string, own: string[]): string {
  const host = text.trim() || '127.0.0.1';
  if (host === '127.0.0.1' || own.includes(host)) return host;
  throw new Error(`This computer does not have that address. It has: ${['127.0.0.1', ...own].join(', ')}`);
}

export function cleanPort(text: string): number {
  const port = Number(text.trim() || 47880);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('A port is a number from 1024 to 65535.');
  return port;
}

/** undefined when it was never set up. Something that is there but not right is an error, not "off by default". */
export function readConfig(file: string): WebConfig | undefined {
  if (!fs.existsSync(file)) return undefined;
  const c = JSON.parse(fs.readFileSync(file, 'utf8')) as WebConfig;
  if (typeof c.on !== 'boolean' || !net.isIP(c.host) || c.host === '0.0.0.0' || c.host === '::' || cleanPort(String(c.port)) !== c.port || cleanOrigin(c.origin) !== c.origin)
    throw new Error('The settings of the web access are damaged. Run --web-setup again.');
  const t = c.tls;
  if (t !== undefined && (!c.origin.startsWith('https:') || new URL(c.origin).port !== String(c.port) || (t !== 'own' && !(typeof t?.cert === 'string' && typeof t?.key === 'string' && path.isAbsolute(t.cert) && path.isAbsolute(t.key)))))
    throw new Error('The settings of the web access are damaged. Run --web-setup again.');
  return { on: c.on, host: c.host, port: c.port, origin: c.origin, ...(t === undefined ? {} : { tls: t === 'own' ? t : { cert: t.cert, key: t.key } }) };
}

export function writeConfig(file: string, c: WebConfig) {
  const tmp = `${file}.${process.pid}.tmp`;
  // One left by a crash can have this same name, for example after a restart of a container.
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2), { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, file);
}
