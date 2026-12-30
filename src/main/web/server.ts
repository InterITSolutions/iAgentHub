import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { cleanUploads, FileError, saveUpload, serveMedia } from './files';
import { mayCall, maySend, refused } from './policy';
import { WebAuthError, type WebAnswer, type WebQuestion, type WebServer, type WebServerDeps, type WsDown, type WsUp } from './types';

const MB = 1024 * 1024;
const MAX_MESSAGE = 16 * MB;
const MAX_WAITING = 32 * MB;
const MAX_CLIENTS = 20;
const MAX_CALLS = 500;
const MAX_JSON = 64 * 1024;
const MAX_UPLOADS = 4;
const PING = 30_000;
/** A page that is loaded again, or a short break of the line, does not answer a question with no. */
const NOBODY = 20_000;

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  webmanifest: 'application/manifest+json; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  ico: 'image/x-icon',
  webp: 'image/webp',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  wasm: 'application/wasm',
};

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

interface Client {
  ws: WebSocket;
  cookie: string;
  hash: string;
  alive: boolean;
  gone: boolean;
  calls: number;
}

interface Open {
  id: string;
  question: WebQuestion;
  resolve(a: WebAnswer): void;
  reject(e: Error): void;
}

const digest = (cookie: string) => createHash('sha256').update(cookie).digest('hex');
const cookieShape = /^[\w-]{20,200}$/;

/** Without scripts, pictures or anything about this iAgentHub: strangers see it too. */
const plain = (title: string, text: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title></head><body><h1>${title}</h1><p>${text}</p></body></html>`;
const NOT_HERE = plain('Not available', 'There is nothing at this address.');
const BY_ADDRESS = plain(
  'Open it by its name',
  'Signing in needs a passkey, and a browser gives a passkey only to a name with https, never to an IP address. Open the name that was set up on the server (https://…), or make an SSH tunnel to the server and open http://localhost with the port of the tunnel.',
);

/** The address without IPv6 details: a whole /64 belongs to one person, who could take a new address for every guess. */
function plainIp(ip: string): string {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (v4) return v4;
  const bare = ip.split('%')[0];
  if (!net.isIPv6(bare)) return ip;
  const [head, tail] = bare.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const all = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return all.slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(':') + '::/64';
}

function isPrivate(ip: string): boolean {
  const v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.\d+\.\d+$/i.exec(ip);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  return ip === '::1' || /^f[cd]/i.test(ip) || /^fe[89ab]/i.test(ip);
}

/** Who is guessing. Only the last entry of X-Forwarded-For was written by the proxy itself; the others can be made up. */
export function clientIp(req: IncomingMessage, proxied = true): string {
  const peer = req.socket.remoteAddress ?? '';
  // Without a proxy in front everybody could write that line themselves.
  if (!proxied || !isPrivate(peer)) return plainIp(peer);
  const last = [req.headers['x-forwarded-for'] ?? ''].flat().join(',').split(',').pop()!.trim();
  return plainIp(net.isIP(last) ? last : peer);
}

/** What the browser shows after a Host that is only an IP address. */
const isAddress = (host: string) => /^\[.*\](:\d+)?$/.test(host) || net.isIPv4(host.replace(/:\d+$/, ''));

function checkConfig(origin: string, host: string) {
  const u = new URL(origin);
  const name = u.hostname.replace(/^\[|\]$/g, '');
  if (u.origin !== origin || net.isIP(name) || !(u.protocol === 'https:' || (u.protocol === 'http:' && name === 'localhost')))
    throw new Error('The web access needs an address with https and a name, or http://localhost.');
  if (!net.isIP(host) || /^[0:.]+$/.test(host)) throw new Error('The web access listens on one address of this computer, not on all.');
}

export function createWebServer(deps: WebServerDeps): WebServer {
  const { auth, config } = deps;
  checkConfig(config.origin, config.host);
  const site = new URL(config.origin);
  const secure = site.protocol === 'https:';
  const seenIp = (req: IncomingMessage) => clientIp(req, !deps.tls);
  const cookieName = secure ? '__Host-iah' : 'iah';
  const clients = new Set<Client>();
  const questions = new Map<string, Open>();
  let uploads = 0;
  let server: http.Server | https.Server | undefined;
  let renew: NodeJS.Timeout | undefined;
  let pinger: NodeJS.Timeout | undefined;
  let nobody: NodeJS.Timeout | undefined;

  // ---- Headers ----

  // 'self' does not mean wss:// in every browser, so the own address is named too.
  const own = `connect-src 'self' ${secure ? 'wss' : 'ws'}://${site.host}`;
  const common = `default-src 'none'; script-src 'self'; ${own}; base-uri 'none'; object-src 'none'; form-action 'self'; frame-ancestors 'none'; manifest-src 'self'`;
  // The app: monaco and xterm write inline styles, monaco starts workers, the signature preview is a sandboxed frame (srcdoc).
  const APP_CSP = `${common}; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; frame-src 'self'`;
  const SIGNIN_CSP = `${common}; style-src 'self'; font-src 'self'; img-src 'self' data:`;
  const NO_CSP = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

  const base: Record<string, string> = {
    'Content-Security-Policy': NO_CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'microphone=(self), publickey-credentials-get=(self), publickey-credentials-create=(self), camera=(), geolocation=(), payment=(), usb=()',
    // Not with https of its own: it would count for every other port on that name in the network too.
    ...(secure && !deps.tls ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
  };

  // ---- Who is it ----

  function cookieOf(req: IncomingMessage): string | undefined {
    const found = (req.headers.cookie ?? '').split(';').map((c) => c.trim()).filter((c) => c.startsWith(cookieName + '='));
    // Two of them: another page on this name has put one there. Neither counts.
    const value = found.length === 1 ? found[0].slice(cookieName.length + 1) : '';
    return cookieShape.test(value) ? value : undefined;
  }

  const isIn = (cookie: string | undefined): cookie is string => !!cookie && auth.stage(cookie) === 'in';

  function setCookie(res: ServerResponse, value: string) {
    if (value && !cookieShape.test(value)) throw new Error('The sign-in gave a cookie that can not be used.');
    res.setHeader('Set-Cookie', `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}${value ? '' : '; Max-Age=0'}`);
  }

  const rightHost = (req: IncomingMessage) => req.headers.host?.toLowerCase() === site.host;
  const rightOrigin = (req: IncomingMessage) => req.headers.origin === config.origin;

  // ---- Answers ----

  function text(req: IncomingMessage, res: ServerResponse, status: number, body: string, type = TYPES.html) {
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Length', Buffer.byteLength(body));
    // What is still coming in is not read any more.
    if (!req.complete && req.method === 'POST') res.setHeader('Connection', 'close');
    res.writeHead(status).end(req.method === 'HEAD' ? undefined : body);
  }
  const json = (req: IncomingMessage, res: ServerResponse, value: unknown, status = 200) => text(req, res, status, JSON.stringify(value ?? { ok: true }), TYPES.json);

  function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) throw new HttpError(400, 'Not a request of this page.');
    return new Promise((resolve, reject) => {
      const parts: Buffer[] = [];
      let size = 0;
      const stop = (e: HttpError) => {
        clearTimeout(timer);
        req.removeAllListeners('data');
        req.pause();
        reject(e);
      };
      const timer = setTimeout(() => stop(new HttpError(408, 'The request took too long.')), 15_000);
      req.on('data', (b: Buffer) => {
        size += b.length;
        if (size > MAX_JSON) stop(new HttpError(413, 'The request is too large.'));
        else parts.push(b);
      });
      req.once('error', () => stop(new HttpError(400, 'The request stopped.')));
      req.once('close', () => { if (!req.complete) stop(new HttpError(400, 'The request stopped.')); });
      req.once('end', () => {
        clearTimeout(timer);
        try {
          const value: unknown = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
          resolve(value as Record<string, unknown>);
        } catch {
          reject(new HttpError(400, 'The request can not be read.'));
        }
      });
    });
  }

  /** A file of a built page. Nothing outside its folder, also not over a link in it. */
  async function page(req: IncomingMessage, res: ServerResponse, dir: string, name: string, csp: string) {
    const type = TYPES[path.extname(name).slice(1).toLowerCase()];
    const parts = name.split('/');
    if (!type || name.includes('\\') || name.includes('\0') || parts.some((p) => !p || p.startsWith('.'))) throw new HttpError(404, '');
    let file: fs.promises.FileHandle;
    try {
      const root = await fs.promises.realpath(dir);
      const real = await fs.promises.realpath(path.join(root, ...parts));
      if (!real.startsWith(root + path.sep)) throw new Error();
      file = await fs.promises.open(real, 'r');
    } catch {
      throw new HttpError(404, '');
    }
    try {
      const st = await file.stat();
      if (!st.isFile()) throw new HttpError(404, '');
      res.setHeader('Content-Type', type);
      res.setHeader('Content-Length', st.size);
      res.setHeader('Content-Security-Policy', csp);
      // A name with a hash never gets another content (vite: index-BWzgltVa.js).
      if (/-[\w-]{8}\.\w+$/.test(name)) res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
      res.writeHead(200);
      if (req.method === 'HEAD' || !st.size) res.end();
      else await pipeline(file.createReadStream({ autoClose: false, start: 0, end: st.size - 1 }), res);
    } finally {
      await file.close().catch(() => {});
    }
  }

  // ---- Sign-in ----

  async function signIn(req: IncomingMessage, res: ServerResponse, what: string) {
    const cookie = cookieOf(req);
    const stage = cookie ? auth.stage(cookie) : 'none';
    const b = await readJson(req);
    const need = (...stages: string[]): string => {
      if (!cookie || !stages.includes(stage)) throw new WebAuthError('Sign in again.');
      return cookie;
    };
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    switch (what) {
      case 'password': {
        const ip = seenIp(req);
        try {
          const r = await auth.password(str(b.user), str(b.password), ip);
          setCookie(res, r.cookie);
          // The session this browser had before ends: its cookie is replaced now.
          if (cookie) auth.signOut(cookie);
          return json(req, res, { next: r.next, options: r.options });
        } catch (e) {
          deps.log(`[web] sign-in refused for ${ip}`);
          throw e;
        }
      }
      case 'register': {
        const r = await auth.register(need('password', 'in'), b.response, str(b.name));
        setCookie(res, r.cookie);
        deps.log('[web] a passkey was added');
        return json(req, res, { ok: true });
      }
      case 'passkey': {
        const r = await auth.passkey(need('password'), b.response);
        setCookie(res, r.cookie);
        deps.log(`[web] signed in from ${seenIp(req)}`);
        return json(req, res, { ok: true });
      }
      case 'confirm-options':
        return json(req, res, await auth.confirmOptions(need('in')));
      case 'confirm':
        await auth.confirm(need('in'), b.response);
        return json(req, res, { ok: true });
      case 'register-options':
        return json(req, res, await auth.registerOptions(need('in')));
      case 'remove-key':
        await auth.removePasskey(need('in'), str(b.id));
        deps.log('[web] a passkey was removed');
        return json(req, res, { ok: true });
      case 'signout':
        if (cookie) auth.signOut(cookie);
        setCookie(res, '');
        return json(req, res, { ok: true });
      default:
        throw new HttpError(404, '');
    }
  }

  // ---- Requests ----

  async function handle(req: IncomingMessage, res: ServerResponse) {
    for (const [k, v] of Object.entries(base)) res.setHeader(k, v);
    // The certificate to trust on a device: needed before the page itself opens without a warning. Not secret.
    if (deps.tls && req.url === '/iagenthub-ca.crt' && req.method === 'GET') {
      const { ca } = deps.tls();
      if (!ca) return text(req, res, 404, NOT_HERE);
      res.setHeader('Content-Disposition', 'attachment; filename="iagenthub-ca.crt"');
      return text(req, res, 200, ca, 'application/x-x509-ca-cert');
    }
    if (!rightHost(req)) {
      const ip = isAddress(req.headers.host ?? '');
      // The certificate names the address anyway, so with https of its own the page says it.
      return text(req, res, ip ? 403 : 404, ip ? (deps.tls ? plain('Open it by its name', `Signing in needs a passkey, and a browser gives a passkey only to a name, never to an IP address. Open <a href="${config.origin}">${config.origin}</a>`) : BY_ADDRESS) : NOT_HERE);
    }
    const url = req.url ?? '';
    const at = url.indexOf('?');
    const where = at < 0 ? url : url.slice(0, at);
    const query = new URLSearchParams(at < 0 ? '' : url.slice(at + 1));
    // SameSite=Strict still lets a page of another name in the same domain use the cookie; the browser says so here.
    const from = req.headers['sec-fetch-site'];
    if (from && from !== 'same-origin' && from !== 'none' && where !== '/') throw new HttpError(403, 'Not from this page.');

    if (req.method === 'POST') {
      if (!rightOrigin(req)) throw new HttpError(403, 'Not from this page.');
      if (where.startsWith('/auth/')) return signIn(req, res, where.slice('/auth/'.length));
      if (where === '/upload') {
        const cookie = cookieOf(req);
        if (!isIn(cookie)) throw new HttpError(401, 'Sign in again.');
        if (uploads >= MAX_UPLOADS) throw new HttpError(429, 'Other files are still on their way. Try again when they are done.');
        uploads++;
        try {
          return json(req, res, { path: await saveUpload(req, deps.uploadDir, query.get('name') ?? '', () => isIn(cookie)) });
        } finally {
          uploads--;
        }
      }
      throw new HttpError(404, '');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(404, '');

    if (where === '/') auth.touch(cookieOf(req));
    if (where === '/') return isIn(cookieOf(req)) ? page(req, res, deps.appDir, 'index.html', APP_CSP) : page(req, res, deps.signinDir, 'index.html', SIGNIN_CSP);
    if (where.startsWith('/s/')) return page(req, res, deps.signinDir, where.slice(3), SIGNIN_CSP);
    if (where === '/auth/state') {
      const cookie = cookieOf(req);
      return json(req, res, { stage: cookie ? auth.stage(cookie) : 'none' });
    }
    const cookie = cookieOf(req);
    // For somebody who is not in, everything else looks the same, whether it is there or not.
    if (!isIn(cookie)) throw new HttpError(where.startsWith('/a/') || where === '/file' || where === '/auth/keys' ? 401 : 404, '');
    if (where.startsWith('/a/')) return page(req, res, deps.appDir, where.slice(3), APP_CSP);
    if (where === '/auth/keys') return json(req, res, auth.passkeys(cookie));
    if (where === '/file') return serveMedia(req, res, query.get('path') ?? '');
    throw new HttpError(404, '');
  }

  function failed(req: IncomingMessage, res: ServerResponse, e: unknown) {
    if (res.headersSent || res.destroyed) {
      // Too late for an answer: cut off, so half a file is not taken for a whole one.
      res.destroy();
      return;
    }
    for (const h of ['Content-Length', 'Content-Disposition', 'Content-Range', 'Accept-Ranges', 'Set-Cookie']) res.removeHeader(h);
    res.setHeader('Content-Security-Policy', NO_CSP);
    res.setHeader('Cache-Control', 'no-store');
    if (e instanceof WebAuthError) {
      if (e.retryAfter) res.setHeader('Retry-After', Math.ceil(e.retryAfter));
      return json(req, res, { error: e.message, ...(e.retryAfter ? { retryAfter: Math.ceil(e.retryAfter) } : {}) }, e.status);
    }
    if (e instanceof HttpError || e instanceof FileError) {
      if (e.status === 404 && req.method !== 'POST') return text(req, res, 404, NOT_HERE);
      return json(req, res, { error: e.message || (e.status === 401 ? 'Sign in again.' : 'Not found.') }, e.status);
    }
    deps.log(`[web] a request failed: ${(e as Error)?.message ?? 'unknown'}`);
    json(req, res, { error: 'This did not work. The log of iAgentHub on the server says more.' }, 500);
  }

  // ---- The connection of the app ----

  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE, perMessageDeflate: false, clientTracking: false });

  function drop(c: Client, code: number, reason: string) {
    if (!c.gone) {
      c.gone = true;
      clients.delete(c);
      if (!clients.size && questions.size) {
        clearTimeout(nobody);
        nobody = setTimeout(() => {
          for (const q of [...questions.values()]) close(q, new Error('No browser is open.'));
        }, NOBODY);
        nobody.unref();
      }
    }
    if (c.ws.readyState === c.ws.CLOSED) return;
    c.ws.close(code, reason);
    // Somebody who does not answer the goodbye does not keep the line.
    setTimeout(() => c.ws.terminate(), 1000).unref();
  }

  function put(c: Client, message: string) {
    if (c.gone || c.ws.readyState !== c.ws.OPEN) return;
    if (c.ws.bufferedAmount > MAX_WAITING) {
      deps.log('[web] a browser was too slow and was disconnected');
      drop(c, 1013, 'Too slow');
      c.ws.terminate();
      return;
    }
    c.ws.send(message);
  }
  const say = (c: Client, m: WsDown) => put(c, JSON.stringify(m));
  const all = (m: WsDown) => {
    const message = JSON.stringify(m);
    for (const c of [...clients]) put(c, message);
  };

  function close(q: Open, e: Error | WebAnswer) {
    if (!questions.delete(q.id)) return;
    all({ asked: q.id });
    if (e instanceof Error) q.reject(e);
    else q.resolve(e);
  }

  function receive(c: Client, raw: RawData, binary: boolean) {
    if (c.gone) return;
    // Asked again every time, not only at the start: a session can end at any moment.
    if (!isIn(c.cookie)) return drop(c, 4401, 'Sign in again');
    let m: WsUp;
    try {
      if (binary) throw new Error();
      m = JSON.parse(raw.toString()) as WsUp;
      if (!m || typeof m !== 'object') throw new Error();
    } catch {
      return drop(c, 1003, 'Not a message of the page');
    }
    if ('answer' in m) {
      const q = typeof m.answer === 'string' ? questions.get(m.answer) : undefined;
      if (q && Number.isInteger(m.button) && m.button >= 0 && m.button < q.question.buttons.length)
        close(q, { button: m.button, checked: !!q.question.checkboxLabel && m.checked === true });
      return;
    }
    if ('active' in m) return auth.touch(c.cookie);
    const { name, args } = m;
    const id = Number.isSafeInteger(m.id) && m.id! > 0 ? m.id! : undefined;
    const no = (error: string) => { if (id) say(c, { reply: id, error }); };
    if (typeof name !== 'string' || !Array.isArray(args) || args.length > 32) return no('This request can not be read.');
    if (!mayCall(name)) {
      deps.log(`[web] refused: ${JSON.stringify(String(name).slice(0, 60))}`);
      return no('Not available in the browser.');
    }
    const places = (list: unknown) => (Array.isArray(list) ? list.filter((i): i is number => Number.isInteger(i) && i >= 0 && i < args.length) : []);
    for (const i of places(m.bytes)) args[i] = Buffer.from(typeof args[i] === 'string' ? (args[i] as string) : '', 'base64');
    for (const i of places(m.omitted)) args[i] = undefined;
    const why = refused(name, args);
    if (why) return no(why);
    if (c.calls >= MAX_CALLS) return no('Too many requests at once. Try again in a moment.');
    c.calls++;
    // Called right here, without waiting first: keys typed one after the other must arrive in that order.
    let result: Promise<unknown>;
    try {
      result = Promise.resolve(deps.call(name, args));
    } catch (e) {
      result = Promise.reject(e);
    }
    result
      .then((value) => { if (id) say(c, { reply: id, value }); })
      .catch((e: unknown) => no((e as Error)?.message || 'This did not work.'))
      .finally(() => c.calls--);
  }

  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const no = (status: number) => {
      socket.on('error', () => {});
      socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      setTimeout(() => socket.destroy(), 1000).unref();
    };
    try {
      if (!rightHost(req) || !rightOrigin(req)) return no(403);
      if (req.url !== '/ws') return no(404);
      const cookie = cookieOf(req);
      if (!isIn(cookie)) return no(401);
      if (clients.size >= MAX_CLIENTS) return no(503);
      sockets.handleUpgrade(req, socket, head, (ws) => {
        const c: Client = { ws, cookie, hash: digest(cookie), alive: true, gone: false, calls: 0 };
        clients.add(c);
        clearTimeout(nobody);
        ws.on('error', () => drop(c, 1002, ''));
        ws.on('close', () => drop(c, 1000, ''));
        ws.on('pong', () => { c.alive = true; });
        ws.on('message', (data, binary) => receive(c, data, binary));
        for (const q of questions.values()) say(c, { ask: q.id, question: q.question });
      });
    } catch (e) {
      deps.log(`[web] a connection failed: ${(e as Error)?.message ?? 'unknown'}`);
      no(500);
    }
  }

  auth.onEnded((hash) => {
    for (const c of [...clients]) if (c.hash === hash) drop(c, 4401, 'Sign in again');
  });

  // ---- For iAgentHub ----

  return {
    async start() {
      if (server) throw new Error('The web access runs already.');
      if (!config.on || !auth.configured()) throw new Error('The web access is not set up on this server.');
      void cleanUploads(deps.uploadDir);
      const answer = (req: IncomingMessage, res: ServerResponse) => {
        req.on('error', () => {});
        res.on('error', () => {});
        handle(req, res).catch((e) => {
          try {
            failed(req, res, e);
          } catch {
            res.destroy();
          }
        });
      };
      const limits = { headersTimeout: 15_000, requestTimeout: 60 * 60_000, maxHeaderSize: 16 * 1024 };
      let pair = deps.tls?.();
      const s = pair ? https.createServer({ ...limits, minVersion: 'TLSv1.2', handshakeTimeout: 15_000, cert: pair.cert, key: pair.key }, answer) : http.createServer(limits, answer);
      s.maxConnections = 500;
      s.keepAliveTimeout = 65_000;
      s.on('upgrade', upgrade);
      s.on('clientError', (_e, socket) => socket.destroy());
      // A certificate that was renewed is taken without a new start.
      renew = setInterval(() => {
        try {
          const now = deps.tls?.();
          if (!now || !pair || (now.cert === pair.cert && now.key === pair.key)) return;
          (s as https.Server).setSecureContext({ minVersion: 'TLSv1.2', cert: now.cert, key: now.key });
          pair = now;
          deps.log('[web] the new certificate is used');
        } catch (e) {
          deps.log(`[web] the certificate: ${(e as Error).message}`);
        }
      }, deps.renewEvery ?? 60 * 60_000);
      renew.unref();
      server = s;
      try {
        await new Promise<void>((resolve, reject) => {
          s.once('error', reject);
          s.listen({ port: config.port, host: config.host, exclusive: true }, () => {
            s.off('error', reject);
            s.on('error', (e) => deps.log(`[web] ${e.message}`));
            resolve();
          });
        });
      } catch (e) {
        server = undefined;
        clearInterval(renew);
        throw e;
      }
      pinger = setInterval(() => {
        // Only the line is looked at. Asking the sign-in here would count as use and keep a forgotten tab in for days.
        for (const c of [...clients]) {
          if (!c.alive) {
            drop(c, 1001, '');
            c.ws.terminate();
            continue;
          }
          c.alive = false;
          c.ws.ping();
        }
      }, PING);
      pinger.unref();
      deps.log(`[web] listening on ${net.isIPv6(config.host) ? `[${config.host}]` : config.host}:${config.port} for ${config.origin}`);
    },

    async stop() {
      const s = server;
      server = undefined;
      clearInterval(pinger);
      clearInterval(renew);
      clearTimeout(nobody);
      for (const q of [...questions.values()]) close(q, new Error('The web access was stopped.'));
      for (const c of [...clients]) drop(c, 1001, 'Stopped');
      if (!s) return;
      await new Promise<void>((resolve) => {
        s.close(() => resolve());
        s.closeIdleConnections();
        setTimeout(() => s.closeAllConnections(), 1000).unref();
      });
      deps.log('[web] stopped');
    },

    send(channel, ...args) {
      if (!clients.size) return;
      if (!maySend(channel)) return;
      all({ name: channel, args });
    },

    ask(question) {
      if (!clients.size) return Promise.reject(new Error('No browser is open.'));
      if (!question.buttons.length) return Promise.reject(new Error('A question needs a button.'));
      return new Promise<WebAnswer>((resolve, reject) => {
        const q: Open = { id: randomUUID(), question, resolve, reject };
        questions.set(q.id, q);
        all({ ask: q.id, question });
      });
    },

    takeBack(question) {
      for (const q of [...questions.values()]) if (q.question === question) close(q, new Error('No longer asked.'));
    },

    clients: () => clients.size,
  };
}
