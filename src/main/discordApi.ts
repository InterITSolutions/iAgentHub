import { EventEmitter } from 'node:events';

/** Only for tests: a pretend Discord on this computer. */
const TEST = /^http:\/\/127\.0\.0\.1:\d+$/.exec(process.env.IAGENTHUB_TEST_DISCORD_API ?? '')?.[0];
const API = TEST ?? 'https://discord.com/api/v10';

/** GUILDS, GUILD_MESSAGES, MESSAGE_CONTENT. */
const INTENTS = 1 | 512 | 32768;
/** Discord says not to connect again after these. */
const FINAL: Record<number, string> = {
  4004: 'The bot token no longer works. Set it up again.',
  4010: 'Discord refused the connection (shard).',
  4011: 'This bot is in too many servers for iAgentHub. Use a bot of your own.',
  4012: 'Discord no longer takes this version of its connection. Update iAgentHub.',
  4013: 'Discord refused the connection (intents).',
  4014: 'Turn on Message Content Intent: Discord Developer Portal → your application → Bot → Privileged Gateway Intents. Then press Try again.',
};

export class DiscordError extends Error {
  constructor(message: string, readonly status: number, readonly code?: number) {
    super(message);
  }
}

export interface DiscordFile {
  name: string;
  data: Buffer;
}

/** One request to Discord. Waits when Discord says it is too fast; never for long. */
export async function discordCall<T = unknown>(token: string, method: string, route: string, body?: unknown, files: DiscordFile[] = [], before?: () => Promise<void>): Promise<T> {
  for (let tries = 0; ; tries++) {
    // Also before each further try: much can change while it waits.
    await before?.();
    let payload: string | FormData | undefined;
    const headers: Record<string, string> = { authorization: `Bot ${token}`, 'user-agent': 'DiscordBot (https://github.com/InterITSolutions/iAgentHub, 1)' };
    if (files.length) {
      payload = new FormData();
      payload.append('payload_json', JSON.stringify(body ?? {}));
      files.forEach((f, i) => (payload as FormData).append(`files[${i}]`, new Blob([new Uint8Array(f.data)]), f.name));
    } else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(API + route, { method, headers, body: payload, signal: AbortSignal.timeout(files.length ? 60_000 : 20_000) });
    if (res.status === 204) return undefined as T;
    const j = (await res.json().catch(() => ({}))) as { message?: string; code?: number; retry_after?: number };
    if (res.ok) return j as T;
    if (res.status === 429 && tries < 3 && (j.retry_after ?? 1) <= 30) {
      await new Promise((r) => setTimeout(r, Math.ceil((j.retry_after ?? 1) * 1000) + 100));
      continue;
    }
    throw new DiscordError(res.status === 401 ? 'Discord does not know this token.' : j.message ? `Discord: ${j.message}` : `Discord answered ${res.status}.`, res.status, j.code);
  }
}

/** A file the user sent; only from Discord's own file servers. */
export async function discordFile(url: string, max: number): Promise<Buffer> {
  const u = new URL(url);
  if (!(TEST && u.origin === TEST) && !(u.protocol === 'https:' && ['cdn.discordapp.com', 'media.discordapp.net'].includes(u.hostname))) throw new Error('The file is not on Discord.');
  const r = await fetch(u, { signal: AbortSignal.timeout(60_000), redirect: 'error' });
  if (!r.ok) throw new Error(`Discord answered ${r.status} for the file.`);
  if (Number(r.headers.get('content-length') ?? 0) > max) throw new Error('The file is too large.');
  const data = Buffer.from(await r.arrayBuffer());
  if (data.length > max) throw new Error('The file is too large.');
  return data;
}

/** The address Discord gives for its live connection; nothing else gets the token. */
function gatewayUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw);
    const own = u.protocol === 'wss:' && /(^|\.)discord\.gg$/.test(u.hostname);
    if (!own && !(TEST && u.protocol === 'ws:' && u.hostname === '127.0.0.1')) return undefined;
    return `${u.origin}/?v=10&encoding=json`;
  } catch {
    return undefined;
  }
}

/**
 * The live connection to Discord: this computer connects out, so nothing of it is reachable from the internet.
 * Emits 'event' (name, data), 'up', 'down' and 'refused' (why, it does not try again).
 */
export class DiscordGateway extends EventEmitter {
  private ws?: WebSocket;
  private stopped = false;
  private seq: number | null = null;
  private session?: string;
  private resumeUrl?: string;
  private beat?: NodeJS.Timeout;
  private again?: NodeJS.Timeout;
  private greet?: NodeJS.Timeout;
  private answered = true;
  private fails = 0;

  constructor(private token: string) {
    super();
  }

  start() {
    void this.connect();
  }

  stop() {
    this.stopped = true;
    this.clear();
    clearTimeout(this.again);
    try {
      this.ws?.close(1000);
    } catch {
      /* it was not open */
    }
    this.ws = undefined;
  }

  private clear() {
    clearTimeout(this.beat);
    clearTimeout(this.greet);
  }

  private later() {
    if (this.stopped) return;
    clearTimeout(this.again);
    const wait = Math.min(60_000, 1000 * 2 ** Math.min(this.fails++, 6)) + Math.random() * 1000;
    this.again = setTimeout(() => void this.connect(), wait);
  }

  /** Ends this connection and opens the next one, going on where it was when Discord still knows it. */
  private drop(ws: WebSocket) {
    if (this.ws !== ws) return;
    this.ws = undefined;
    this.clear();
    try {
      // 1000 and 1001 would end the session at Discord.
      ws.close(4900);
    } catch {
      /* closed already */
    }
    this.emit('down');
    this.later();
  }

  private async connect() {
    if (this.stopped) return;
    let url = this.session && this.resumeUrl ? gatewayUrl(this.resumeUrl) : undefined;
    if (!url) {
      this.session = undefined;
      try {
        const g = await discordCall<{ url: string; session_start_limit?: { remaining: number; reset_after: number } }>(this.token, 'GET', '/gateway/bot');
        const left = g.session_start_limit;
        // Using all starts of a day up makes Discord reset the token.
        if (left && left.remaining < 20) {
          this.again = setTimeout(() => void this.connect(), Math.max(60_000, Math.min(left.reset_after, 24 * 3600_000)));
          return;
        }
        url = gatewayUrl(g.url);
        if (!url) throw new Error('Discord gave an address that is not its own.');
      } catch (e) {
        if (this.stopped) return;
        if (e instanceof DiscordError && e.status === 401) return this.refuse(FINAL[4004]);
        this.emit('down');
        return this.later();
      }
      if (this.stopped) return;
    }
    const ws = new WebSocket(url);
    this.ws = ws;
    this.greet = setTimeout(() => this.drop(ws), 30_000);
    ws.onmessage = (e) => this.ws === ws && this.onPacket(ws, String(e.data));
    ws.onerror = () => {};
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      if (FINAL[e.code]) return this.refuse(FINAL[e.code]);
      if ([4003, 4007, 4009].includes(e.code)) this.session = undefined;
      this.drop(ws);
    };
  }

  private refuse(why: string) {
    this.stop();
    this.emit('refused', why);
  }

  private send(ws: WebSocket, op: number, d: unknown) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op, d }));
  }

  private heartbeat(ws: WebSocket, every: number, first: number) {
    clearTimeout(this.beat);
    this.beat = setTimeout(() => {
      // No answer to the last one: the line is dead, although it looks open.
      if (!this.answered) return this.drop(ws);
      this.answered = false;
      this.send(ws, 1, this.seq);
      this.heartbeat(ws, every, every);
    }, first);
  }

  private onPacket(ws: WebSocket, raw: string) {
    let p: { op: number; d?: unknown; s?: number | null; t?: string };
    try {
      p = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof p.s === 'number') this.seq = p.s;
    switch (p.op) {
      case 10: {
        const every = Number((p.d as { heartbeat_interval?: number })?.heartbeat_interval) || 41_250;
        this.answered = true;
        this.heartbeat(ws, every, every * Math.random());
        if (this.session) this.send(ws, 6, { token: this.token, session_id: this.session, seq: this.seq });
        else {
          this.seq = null;
          this.send(ws, 2, { token: this.token, intents: INTENTS, properties: { os: process.platform, browser: 'iAgentHub', device: 'iAgentHub' } });
        }
        return;
      }
      case 11:
        this.answered = true;
        return;
      case 1:
        return this.send(ws, 1, this.seq);
      case 7:
        return this.drop(ws);
      case 9:
        if (p.d !== true) this.session = undefined;
        return this.drop(ws);
      case 0: {
        if (p.t === 'READY') {
          const d = p.d as { session_id: string; resume_gateway_url: string };
          this.session = d.session_id;
          this.resumeUrl = d.resume_gateway_url;
        }
        if (p.t === 'READY' || p.t === 'RESUMED') {
          clearTimeout(this.greet);
          this.fails = 0;
          this.emit('up');
        }
        this.emit('event', p.t, p.d);
      }
    }
  }
}
