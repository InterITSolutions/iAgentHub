import path from 'node:path';
import { utilityProcess, type UtilityProcess } from 'electron';

/** Messages to the terminal process (ptyhost.ts). */
export type HostIn =
  | { t: 'spawn'; id: number; file: string; args: string[]; opts: SpawnOptions }
  | { t: 'write'; id: number; d: string }
  | { t: 'resize'; id: number; cols: number; rows: number }
  | { t: 'kill'; id: number };
/** Messages from it. */
export type HostOut = { t: 'data'; id: number; d: string } | { t: 'exit'; id: number; code: number } | { t: 'error'; id: number; message: string };

export interface SpawnOptions {
  name: string;
  cols: number;
  rows: number;
  cwd: string;
  env: Record<string, string | undefined>;
}

/** What iAgentHub needs of a terminal; the terminal itself runs in the terminal process. */
export interface IPty {
  onData(cb: (d: string) => void): void;
  onExit(cb: (e: { exitCode: number }) => void): void;
  write(d: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

class RemotePty implements IPty {
  private dataCbs: ((d: string) => void)[] = [];
  private exitCbs: ((e: { exitCode: number }) => void)[] = [];
  exited = false;
  constructor(
    readonly id: number,
    private host: UtilityProcess,
  ) {}
  onData(cb: (d: string) => void) {
    this.dataCbs.push(cb);
  }
  onExit(cb: (e: { exitCode: number }) => void) {
    this.exitCbs.push(cb);
  }
  data(d: string) {
    for (const cb of this.dataCbs) cb(d);
  }
  exit(code: number) {
    if (this.exited) return;
    this.exited = true;
    live.delete(this.id);
    for (const cb of this.exitCbs) cb({ exitCode: code });
  }
  private post(m: HostIn) {
    if (this.exited) return;
    try {
      this.host.postMessage(m);
    } catch {
      /* the terminal process is gone; its exit ends this terminal */
    }
  }
  write(d: string) {
    this.post({ t: 'write', id: this.id, d });
  }
  resize(cols: number, rows: number) {
    this.post({ t: 'resize', id: this.id, cols, rows });
  }
  kill() {
    this.post({ t: 'kill', id: this.id });
  }
}

/** Bytes the terminals wrote, per second, for the last 10 seconds: told with a freeze. */
const outBuckets = new Array<number>(10).fill(0);
let outSec = 0;
function countOutput(n: number) {
  const s = Math.floor(Date.now() / 1000);
  if (s !== outSec) {
    for (let i = outSec + 1; i <= s && i <= outSec + 10; i++) outBuckets[i % 10] = 0;
    if (s - outSec > 10) outBuckets.fill(0);
    outSec = s;
  }
  outBuckets[s % 10] += n;
}
/** What the terminals wrote in the last 10 seconds, in bytes. */
export function recentOutput(): number {
  countOutput(0);
  return outBuckets.reduce((a, b) => a + b, 0);
}

let host: UtilityProcess | undefined;
let nextId = 1;
const live = new Map<number, RemotePty>();
let gone: ((code: number) => void) | undefined;

/** Told when the terminal process ended by itself; its terminals have ended too. */
export function onHostGone(cb: (code: number) => void) {
  gone = cb;
}

function start(): UtilityProcess {
  if (host) return host;
  const h = utilityProcess.fork(path.join(__dirname, 'ptyhost.js'), [], { serviceName: 'iAgentHub terminals' });
  h.on('message', (m: HostOut) => {
    const p = m && live.get(m.id);
    if (!p) return;
    if (m.t === 'data') {
      countOutput(m.d.length);
      p.data(m.d);
    } else if (m.t === 'exit') p.exit(m.code);
    else if (m.t === 'error') {
      p.data(`\r\n\x1b[31mThe terminal did not start: ${m.message}\x1b[0m\r\n`);
      p.exit(-1);
    }
  });
  h.on('exit', (code) => {
    if (host === h) host = undefined;
    const ended = [...live.values()];
    for (const p of ended) {
      p.data('\r\n\x1b[33mThe terminal stopped unexpectedly. Open the instance again to go on.\x1b[0m\r\n');
      p.exit(-1);
    }
    if (ended.length) gone?.(code);
  });
  host = h;
  return h;
}

/** Starts a program in a new terminal, in the terminal process. */
export function spawn(file: string, args: string[], opts: SpawnOptions): IPty {
  const h = start();
  const p = new RemotePty(nextId++, h);
  live.set(p.id, p);
  h.postMessage({ t: 'spawn', id: p.id, file, args, opts } satisfies HostIn);
  return p;
}
