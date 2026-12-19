import http from 'node:http';
import type { Socket } from 'node:net';
import { accept, connect, type Channel } from './devices/channel';
import { HOOK_PORT } from './hooks';
import { peerCheck } from './workerPeer';

type Handler = (...args: any[]) => unknown;
export type Handlers = Map<string, Handler>;
const disconnected = () => new Error('The desktop connection closed. Check the current state before trying again.');

/** An authenticated connection has its own request numbers. Never queue across a disconnect. */
export class Link {
  private next = 0;
  private pending = new Map<number, { resolve: Handler; reject: Handler }>();

  constructor(private channel: Channel, private handlers: Handlers, onClose: () => void) {
    channel.on('message', (m) => void this.receive(m));
    channel.once('close', () => {
      for (const p of this.pending.values()) p.reject(disconnected());
      this.pending.clear();
      onClose();
    });
  }

  get closed() { return this.channel.isClosed; }

  event(name: string, ...args: unknown[]) {
    if (!this.closed) this.channel.send({ name, args });
  }

  call<T = unknown>(name: string, ...args: unknown[]): Promise<T> {
    if (this.closed) return Promise.reject(disconnected());
    return new Promise<T>((resolve, reject) => {
      const id = ++this.next;
      this.pending.set(id, { resolve, reject });
      try {
        const bytes: number[] = [];
        const omitted: number[] = [];
        const values = args.map((a, i) => {
          if (a === undefined) omitted.push(i);
          if (!(a instanceof Uint8Array || a instanceof ArrayBuffer)) return a;
          bytes.push(i);
          return Buffer.from(new Uint8Array(a)).toString('base64');
        });
        this.channel.send({ name, args: values, id, bytes, omitted });
      } catch (e) {
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  private async receive(m: { name: string; args: unknown[]; id?: number; reply?: number; error?: string; value?: unknown; bytes?: number[]; omitted?: number[] }) {
    if (m.reply) {
      const p = this.pending.get(m.reply);
      this.pending.delete(m.reply);
      if (m.error) p?.reject(new Error(m.error));
      else p?.resolve(m.value);
      return;
    }
    try {
      const handler = this.handlers.get(m.name);
      if (!handler) throw new Error('Unavailable in this session.');
      for (const i of m.bytes ?? []) m.args[i] = Buffer.from(String(m.args[i]), 'base64');
      for (const i of m.omitted ?? []) m.args[i] = undefined;
      const value = await handler(...m.args);
      if (m.id && !this.closed) this.channel.send({ reply: m.id, value });
    } catch (e) {
      if (m.id && !this.closed) this.channel.send({ reply: m.id, error: (e as Error)?.message || 'Request failed.' });
    }
  }
}

const identity = (role: 'desktop' | 'worker', version: string) => ({ id: role + ':' + version, name: role, platform: process.platform });

export function desktopAcceptor(version: string, secret: Buffer, attach: (channel: Channel) => void) {
  let pending = 0;
  return (socket: Socket) => {
    if (pending >= 4) return socket.destroy();
    pending++;
    // Only iAgentHub itself may attach: any program of this account could unseal the key.
    void peerCheck.peer(socket.localPort ?? 0, socket.remotePort ?? 0).then((ok) => {
      if (!ok) throw new Error('Not iAgentHub.');
      return accept(socket, identity('worker', version),
      (h) => h.mode === 'peer' && h.id === identity('desktop', version).id ? secret : null,
      () => {});
    }).then(({ channel }) => attach(channel), () => socket.destroy()).finally(() => pending--);
  };
}

export async function connectDesktop(version: string, secret: Buffer): Promise<Channel> {
  const host = '127.0.0.1';
  // The worker's port must belong to iAgentHub, or another program could pose as the worker.
  if (!(await peerCheck.listener(HOOK_PORT))) throw new Error('The program on the worker port is not iAgentHub.');
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port: HOOK_PORT, path: '/worker-window', agent: false,
      headers: { Connection: 'Upgrade', Upgrade: 'iagenthub-desktop' } });
    req.setTimeout(3000, () => req.destroy(disconnected()));
    req.on('error', reject);
    req.on('response', (res) => { res.destroy(); reject(disconnected()); });
    req.on('upgrade', (res, socket, head) => {
      if (res.statusCode !== 101 || res.headers.upgrade !== 'iagenthub-desktop' || head.length) {
        socket.destroy();
        reject(disconnected());
        return;
      }
      (socket as Socket).setTimeout(0);
      resolve(connect({ host, port: HOOK_PORT, socket: socket as Socket, mode: 'peer', secret,
        me: identity('desktop', version), expectId: identity('worker', version).id }));
    });
    req.end();
  });
}

const local = /^hub:(info|window\w+|detached|refitAll|pickFolder|openExternal|clip\w+|copyImage|showInFolder|saveDropped|openLogs|devtools|dictationContact|micAccess|codexLogin|githubLogin|geminiLogin)$/;

/** Register the same explicit hub API in either process. Never dispatch arbitrary Electron IPC. */
export function routeIpc(ipc: Electron.IpcMain, owner?: Handlers, client?: Link) {
  if (!owner && !client) return ipc;
  return {
    handle(name, handler) {
      if (local.test(name)) {
        if (client) ipc.handle(name, handler);
      } else if (owner) owner.set(name, (...args) => handler(undefined!, ...args));
      else ipc.handle(name, (_e, ...args) => client!.call(name, ...args));
    },
    on(name, handler) {
      if (owner) {
        if (!local.test(name)) owner.set(name, (...args) => { handler(undefined!, ...args); });
      } else {
        if (!local.test(name)) ipc.on(name, (_e, ...args) => client!.event(name, ...args));
        if (local.test(name) || name === 'hub:selected') ipc.on(name, handler);
      }
      return ipc;
    },
  } satisfies Pick<Electron.IpcMain, 'handle' | 'on'>;
}
