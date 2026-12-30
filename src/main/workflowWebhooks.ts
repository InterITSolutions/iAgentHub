import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import { safeStorage } from './keystore';
import { defaultWebhooks, type WebhookSettings, type WebhookState } from '../shared/workflowTriggers';
import type { RunTrigger } from './workflowRunner';

export type StartResult = { run: string } | { queued: true } | 404 | 429 | 503;
type Endpoint = { name: string; sealed: string };
const MAX_BODY = 64 * 1024;
const WINDOW = 10 * 60_000;
const digest = (s: string) => createHash('sha256').update(s).digest();

export function tailscaleAddress(interfaces = os.networkInterfaces()) {
  for (const [name, addresses] of Object.entries(interfaces)) {
    if (!/^tailscale(?:$|[\s\d-])/i.test(name)) continue;
    for (const a of addresses ?? []) {
      const [first, second] = a.address.split('.').map(Number);
      if (a.family === 'IPv4' && first === 100 && second >= 64 && second <= 127) return a.address;
    }
  }
}

export function cleanListener(s: WebhookSettings, reservedPort: number): WebhookSettings {
  if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535 || s.port === reservedPort)
    throw new Error('Choose an unused port from 1 to 65535.');
  if (!['local', 'tailscale', 'all'].includes(s.bind)) throw new Error('Choose where to listen.');
  return { on: s.on === true, bind: s.bind, port: s.port };
}

/** Independent of the local hook server. Only a reviewed workflow can supply an endpoint. */
export class WorkflowWebhooks {
  private server?: http.Server;
  private view: WebhookState = { settings: defaultWebhooks, calls: [] };
  private failures = new Map<string, { times: number[]; until: number }>();

  constructor(
    private endpoint: (id: string) => Endpoint | undefined,
    private start: (id: string, trigger: RunTrigger) => StartResult,
  ) {}

  state() { return this.view; }

  stop() {
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = undefined;
    delete this.view.address;
  }

  async listen(settings: WebhookSettings) {
    this.stop();
    this.view = { settings, calls: this.view.calls };
    if (!settings.on) return;
    const host = settings.bind === 'local' ? '127.0.0.1' : settings.bind === 'tailscale' ? tailscaleAddress() : undefined;
    if (settings.bind === 'tailscale' && !host) {
      this.view.error = 'No Tailscale address found. Connect Tailscale and save again.';
      return;
    }

    const server = this.server = http.createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, (req, res) => {
      const address = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
      const id = /^\/workflow\/([\da-f-]{36})(?:\?|$)/i.exec(req.url || '')?.[1];
      const endpoint = id ? this.endpoint(id) : undefined;
      const reply = (status: number, body?: object) => {
        if (res.writableEnded) return;
        this.view.calls.unshift({ at: Date.now(), workflow: endpoint?.name ?? 'Unknown', address, status });
        if (this.view.calls.length > 100) this.view.calls.pop();
        res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end(JSON.stringify(body ?? {}));
      };
      const now = Date.now();
      const entry = this.failures.get(address);
      if (entry && entry.until > now) return reply(429);
      if (req.method !== 'POST') return reply(405);
      if (!id || !endpoint) return reply(404);
      const header = req.headers['x-iagenthub-secret'] ?? req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
      let expected: string;
      try {
        expected = safeStorage.decryptString(Buffer.from(endpoint.sealed, 'base64'));
      } catch { return reply(503); }
      if (!expected || !timingSafeEqual(digest(expected), digest(typeof header === 'string' ? header : ''))) {
        const times = (entry?.times ?? []).filter((t) => t > now - WINDOW);
        times.push(now);
        this.failures.set(address, { times, until: times.length >= 10 ? now + WINDOW : 0 });
        return reply(401);
      }
      if (Number(req.headers['content-length']) > MAX_BODY) return reply(413);
      const chunks: Buffer[] = [];
      let bytes = 0;
      req.on('error', () => reply(400));
      req.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_BODY) return reply(413);
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (res.writableEnded || this.server !== server) return;
        if (this.endpoint(id)?.sealed !== endpoint.sealed) return reply(404);
        try {
          const result = this.start(id, { label: 'Webhook from ' + address, text: Buffer.concat(chunks).toString('utf8') });
          if (typeof result === 'number') reply(result);
          else reply(202, result);
        } catch { reply(503); }
      });
    });
    server.maxConnections = 128;
    const cleanup = setInterval(() => {
      const now = Date.now();
      for (const [ip, f] of this.failures)
        if (f.until <= now && f.times.at(-1)! <= now - WINDOW) this.failures.delete(ip);
    }, WINDOW).unref();
    server.once('close', () => clearInterval(cleanup));
    await new Promise<void>((resolve) => {
      server.on('error', () => {
        if (this.server === server) {
          this.stop();
          this.view.error = 'Could not listen here. Check the address and port.';
        }
        resolve();
      });
      server.once('close', resolve);
      server.listen(settings.port, host, () => {
        if (this.server !== server) {
          server.close();
          return resolve();
        }
        const bound = server.address();
        if (bound && typeof bound !== 'string')
          this.view.address = 'http://' + (host || os.hostname()) + ':' + bound.port;
        resolve();
      });
    });
  }
}
