import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { app, ipcMain, powerMonitor, type WebContents } from 'electron';

/**
 * iAgentHub's own log, on this computer only (<user data>/logs/iagenthub.log, the one before it in iagenthub.1.log).
 * Keeps what goes to the console, and notes when iAgentHub stops responding: how long, and what it did then.
 * Holds no conversation text and no keys: only names of actions, times and sizes.
 */
const MAX_BYTES = 4 * 1024 * 1024;
let file = '';
let size = 0;
let stream: fs.WriteStream | undefined;

export function logDir(): string {
  return path.join(app.getPath('userData'), 'logs');
}

function open() {
  stream?.end();
  stream = fs.createWriteStream(file, { flags: 'a' });
  stream.on('error', () => (stream = undefined));
}

/** Writes one line; the file starts over (the old one kept) once it is too big. */
export function writeLog(line: string) {
  if (!file) return;
  const text = `${new Date().toISOString()} ${line.replace(/\r?\n/g, '\n    ')}\n`;
  try {
    if (size + text.length > MAX_BYTES) {
      stream?.end();
      stream = undefined;
      fs.rmSync(file.replace(/\.log$/, '.1.log'), { force: true });
      fs.renameSync(file, file.replace(/\.log$/, '.1.log'));
      size = 0;
      open();
    }
    stream?.write(text);
    size += text.length;
  } catch {
    /* the log must never stop iAgentHub */
  }
}

const fmt = (a: unknown[]) =>
  a
    .map((x) => (x instanceof Error ? `${x.message}\n${x.stack ?? ''}` : typeof x === 'string' ? x : (() => {
      try {
        return JSON.stringify(x);
      } catch {
        return String(x);
      }
    })()))
    .join(' ')
    .slice(0, 4000);

/** What iAgentHub did last: shown with a freeze. */
const recent: { what: string; at: number; ms?: number }[] = [];
let current: { what: string; at: number } | undefined;

function note(what: string, ms?: number) {
  recent.push({ what, at: Date.now(), ms });
  if (recent.length > 12) recent.shift();
}

/** Something that may take long: its time is noted, and it is named if iAgentHub stops responding during it. */
export function track<T>(what: string, fn: () => T): T {
  const prev = current;
  current = { what, at: Date.now() };
  const t0 = performance.now();
  try {
    return fn();
  } finally {
    const ms = Math.round(performance.now() - t0);
    note(what, ms);
    if (ms >= 250) writeLog(`[slow] ${what} took ${ms} ms`);
    current = prev;
  }
}

let extra: () => string = () => '';

/** Starts the log and the freeze watch. `state` says how many instances run and how much they write. */
export function startLog(state: () => string) {
  extra = state;
  try {
    fs.mkdirSync(logDir(), { recursive: true });
    file = path.join(logDir(), 'iagenthub.log');
    try {
      size = fs.statSync(file).size;
    } catch {
      size = 0;
    }
    open();
  } catch {
    file = '';
    return;
  }
  writeLog(`---- iAgentHub ${app.getVersion()} started (${process.platform} ${process.arch}, Electron ${process.versions.electron})`);
  void app.whenReady().then(() => {
    // Right at the start the graphics card always looks switched off; a little later the answer is the real one.
    setTimeout(() => {
      try {
        const g = app.getGPUFeatureStatus();
        writeLog(`Graphics: WebGL ${g.webgl}, WebGL2 ${g.webgl2}, drawing ${g.gpu_compositing}`);
      } catch {
        /* not known */
      }
    }, 5000).unref();
    // Locking and unlocking (also what a Remote Desktop disconnect and reconnect do), so a freeze right after shows why.
    try {
      powerMonitor.on('lock-screen', () => writeLog('[screen] The screen was locked or Remote Desktop disconnected.'));
      powerMonitor.on('unlock-screen', () => writeLog('[screen] The screen was unlocked or Remote Desktop reconnected.'));
      powerMonitor.on('suspend', () => writeLog('[screen] The computer went to sleep.'));
      powerMonitor.on('resume', () => writeLog('[screen] The computer woke up.'));
    } catch {
      /* not available */
    }
  });
  for (const k of ['log', 'warn', 'error'] as const) {
    const orig = console[k].bind(console);
    console[k] = (...a: unknown[]) => {
      orig(...a);
      writeLog(`${k === 'log' ? '' : `[${k}] `}${fmt(a)}`);
    };
  }
  process.on('uncaughtException', (e) => writeLog(`[uncaught] ${fmt([e])}`));
  process.on('unhandledRejection', (e) => writeLog(`[unhandled promise] ${fmt([e])}`));
  app.on('child-process-gone', (_e, d) => writeLog(`[process gone] ${d.type}${d.name ? ` (${d.name})` : ''}: ${d.reason}, code ${d.exitCode}`));

  // Every call from the window is timed, so a slow one is named.
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) =>
    handle(channel, (...args) => {
      const t0 = Date.now();
      const r = track(channel, () => fn(...args));
      if (r instanceof Promise)
        void r.then(
          () => {
            const ms = Date.now() - t0;
            if (ms >= 5000) writeLog(`[slow] ${channel} answered after ${ms} ms`);
          },
          () => undefined,
        );
      return r;
    });
  const on = ipcMain.on.bind(ipcMain);
  ipcMain.on = (channel, fn) => on(channel, (...args) => track(channel, () => fn(...(args as Parameters<typeof fn>))));

  // The main process checks itself four times a second: a late check means it was blocked.
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    const late = Math.round(now - last - 250);
    last = now;
    if (late < 1000) return;
    const before = recent
      .slice(-8)
      .map((r) => `${r.what}${r.ms !== undefined ? ` ${r.ms}ms` : ''} (${Math.round((Date.now() - r.at) / 1000)}s ago)`)
      .join(', ');
    writeLog(`[freeze] iAgentHub (main) did not respond for ${late} ms. Last: ${before || 'nothing'}. ${extra()}`);
  }, 250).unref();
  watchMain();

  // Development aid (IAGENTHUB_TEST_BLOCK_MAIN=ms): blocks the main process once, to see the hang noted.
  const block = Number(process.env.IAGENTHUB_TEST_BLOCK_MAIN);
  if (block > 0)
    setTimeout(function blockMainForTest() {
      const t = Date.now();
      while (Date.now() - t < block) {
        /* busy */
      }
    }, 8000);
}

/**
 * A helper thread watches the main process. Blocked for 1.5 s or more, the helper pauses it like a debugger does,
 * reads which calls it is in (names and places only), and lets it go on at once. The lines are written when the
 * main process can again. Waiting on a file or the system is not JavaScript: then the calls show where it was after.
 */
function watchMain() {
  const beat = new Float64Array(new SharedArrayBuffer(8));
  beat[0] = Date.now();
  setInterval(() => (beat[0] = Date.now()), 250).unref();
  const code = `
const { workerData, parentPort } = require('node:worker_threads');
const inspector = require('node:inspector');
const beat = new Float64Array(workerData);
const s = new inspector.Session();
s.connectToMainThread();
let asked = false;
let at = 0;
s.on('Debugger.paused', (m) => {
  const frames = (m.params.callFrames || []).slice(0, 14).map((f) => (f.functionName || '(anonymous)') + ' ' + (String(f.url || '').split(/[\\/]/).pop() || '?') + ':' + (f.location.lineNumber + 1) + ':' + (f.location.columnNumber + 1));
  s.post('Debugger.resume', () => s.post('Debugger.disable'));
  parentPort.postMessage({ after: Date.now() - at, frames: frames.join(' <- ') });
});
setInterval(() => {
  const late = Date.now() - beat[0];
  if (late > 1500 && !asked) {
    asked = true;
    at = Date.now();
    s.post('Debugger.enable', () => s.post('Debugger.pause'));
  } else if (late < 600) asked = false;
}, 250);
`;
  try {
    const w = new Worker(code, { eval: true, workerData: beat.buffer });
    w.unref();
    w.on('message', (m: { after: number; frames: string }) =>
      writeLog(`[freeze] iAgentHub (main) was busy in: ${m.frames || '(no calls)'}${m.after > 1500 ? ' (taken after it waited outside JavaScript, on a file or the system)' : ''}`),
    );
    w.on('error', (e) => writeLog(`[warn] main watch: ${String(e)}`));
  } catch (e) {
    writeLog(`[warn] main watch not started: ${String(e)}`);
  }
}

/** The window's debugger session: on from the start, so a pause reaches JavaScript that is stuck in a loop. */
let watched: WebContents | undefined;
let want: ((frames: string) => void) | undefined;
type Frame = { functionName?: string; url?: string; location?: { lineNumber: number; columnNumber: number } };

/**
 * Keeps a quiet debugger session on the window. It never stops the window by itself: any pause it did not ask
 * for (a `debugger` statement) goes on at once.
 */
export function watchWindow(wc: WebContents) {
  const dbg = wc.debugger;
  try {
    if (!dbg.isAttached()) dbg.attach('1.3');
  } catch {
    return;
  }
  watched = wc;
  dbg.on('detach', () => {
    if (watched === wc) watched = undefined;
  });
  dbg.on('message', (_e, method: string, params: { callFrames?: Frame[] }) => {
    if (method !== 'Debugger.paused') return;
    const frames = (params.callFrames ?? []).slice(0, 14).map((f) => {
      const file = String(f.url ?? '').split(/[\/]/).pop() || '?';
      return `${f.functionName || '(anonymous)'} ${file}:${(f.location?.lineNumber ?? 0) + 1}:${(f.location?.columnNumber ?? 0) + 1}`;
    });
    const w = want;
    want = undefined;
    void dbg.sendCommand('Debugger.resume').catch(() => undefined);
    w?.(frames.join(' <- ') || '(no calls)');
  });
  void dbg.sendCommand('Debugger.enable').catch(() => undefined);
}

/**
 * What the window's JavaScript is doing right now, taken like a debugger does: pause, read the calls, go on.
 * When nothing pauses, the window waits outside JavaScript (often on the graphics card). Names and places only.
 */
export async function windowStack(wc: WebContents): Promise<string> {
  if (watched !== wc || !wc.debugger.isAttached()) return 'not taken: no debugger session on the window';
  const got = new Promise<string>((resolve) => {
    want = resolve;
    setTimeout(() => {
      if (want === resolve) want = undefined;
      resolve('');
    }, 6000);
  });
  void wc.debugger.sendCommand('Debugger.pause').catch(() => undefined);
  const stack = await got;
  if (stack) return stack;
  // Not reached: make sure a late pause does not stop the window afterwards.
  void wc.debugger.sendCommand('Debugger.resume').catch(() => undefined);
  return 'no JavaScript ran: the window waits outside JavaScript (often on the graphics card)';
}

/**
 * Whether a real graphics card draws: on a remote desktop or a computer without one, WebGL is done by the processor,
 * which is slow and can hold up the window.
 */
export function gpuHardware(): boolean {
  try {
    const g = app.getGPUFeatureStatus();
    return String(g.webgl).startsWith('enabled') && String(g.gpu_compositing).startsWith('enabled');
  } catch {
    return false;
  }
}

/** A freeze or failure the window noticed itself. */
export function windowReport(kind: string, text: string) {
  writeLog(`[window ${String(kind).slice(0, 30)}] ${String(text).slice(0, 2000)} ${extra()}`);
}
