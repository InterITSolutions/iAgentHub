import type { WebAnswer, WebQuestion, WsDown, WsUp } from '../main/web/types';
import type { HubApi, Snapshot, WindowInfo, WindowKind } from '../shared/types';
import type { FolderListResult } from './dialogs';
import { dataUrlToBlob, extensionForMime, pickBrowserFiles, uploadBytes } from './upload';

/** Encodes binary bytes to base64 in chunks so large recordings never blow the call stack. */
export function bytesToBase64(input: ArrayBuffer | ArrayBufferView): string {
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  const chunk = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/**
 * Serialises call arguments for WsUp: binary buffers go as base64 (indexed in `bytes`),
 * and explicit `undefined` slots are recorded in `omitted` so JSON does not turn them into `null`.
 */
export function encodeArgs(raw: unknown[]): Pick<Extract<WsUp, { name: string }>, 'args' | 'bytes' | 'omitted'> {
  const args: unknown[] = [];
  const bytes: number[] = [];
  const omitted: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const v = raw[i];
    if (v === undefined) {
      args.push(null);
      omitted.push(i);
    } else if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) {
      args.push(bytesToBase64(v));
      bytes.push(i);
    } else {
      args.push(v);
    }
  }
  const out: Pick<Extract<WsUp, { name: string }>, 'args' | 'bytes' | 'omitted'> = { args };
  if (bytes.length) out.bytes = bytes;
  if (omitted.length) out.omitted = omitted;
  return out;
}

/**
 * Platform reported to the renderer:
 * - 'darwin' on Apple browsers so shortcuts use Cmd (isMac in api.ts),
 * - 'linux' everywhere else so shortcuts use Ctrl AND Files.tsx/Media.tsx keep Linux '/' paths.
 */
export function detectWebPlatform(nav: { userAgent?: string; platform?: string; userAgentData?: { platform?: string } } = globalThis.navigator ?? {}): 'darwin' | 'linux' {
  const p = nav.userAgentData?.platform || nav.platform || nav.userAgent || '';
  return /mac|iphone|ipad|ipod/i.test(p) ? 'darwin' : 'linux';
}

/** Read-only refreshes run automatically when the WebSocket reconnects and a channel has active listeners. */
const RECONNECT_READS: [channel: string, rpc: string][] = [
  ['hub:sessions', 'hub:list'],
  ['hub:prefs', 'hub:prefs'],
  ['hub:teams', 'hub:teams'],
  ['hub:chats', 'hub:chats'],
  ['hub:remoteChats', 'hub:remoteChats'],
  ['hub:remoteWraps', 'hub:remoteWraps'],
  ['hub:access', 'hub:accessNow'],
  ['hub:usage', 'hub:usage'],
  ['hub:crossChecks', 'hub:crossChecks'],
  ['hub:workflows', 'hub:workflows'],
  ['hub:schedules', 'hub:schedules'],
  ['hub:dictation', 'hub:dictation'],
  ['hub:llms', 'hub:llms'],
  ['hub:rolesChanged', 'hub:roles'],
  ['hub:groupInfo', 'hub:groups'],
  ['hub:projectNotes', 'hub:projectNotes'],
  ['hub:devices', 'hub:devices'],
  ['hub:telegram', 'hub:telegram'],
  ['hub:discord', 'hub:discord'],
  ['hub:imonitoring', 'hub:imonitoring'],
];

/**
 * What the page asks when it opens. Before the very first connection these wait for it, also over failed tries.
 * Anything that changes something never waits: it would happen later, when nobody expects it any more.
 */
const START_READS = new Set([
  ...RECONNECT_READS.map(([, rpc]) => rpc),
  ...['info', 'hooks', 'history', 'snapshot', 'storage', 'tools', 'github', 'codex', 'gemini', 'google', 'microsoft', 'updates', 'codexUpdates', 'projects', 'prompts', 'restoreList', 'cutOffList', 'statistics', 'daily', 'webhooks', 'workflowTriggers'].map((n) => `hub:${n}`),
]);

/** Minimal WebSocket shape so tests can inject a fake socket cleanly. */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (ev: { data?: unknown; code?: number }) => void): void;
  removeEventListener?(type: string, listener: (ev: { data?: unknown; code?: number }) => void): void;
}

export interface WebHubOptions {
  wsUrl?: string;
  createSocket?: (url: string) => WebSocketLike;
  fetchImpl?: typeof fetch;
  onConnectionChange?: (disconnected: boolean) => void;
  onQuestion?: (id: string, q: WebQuestion, answer: (a: WebAnswer) => void) => void;
  onQuestionDismiss?: (id: string) => void;
  /** A page to sign in to an account; it has to open here, not on the server. */
  onOpenPage?: (url: string) => void;
  onAuthLost?: () => void;
  pickFolderDialog?: (listFolders: (dir?: string) => Promise<FolderListResult>, defaultPath?: string, title?: string) => Promise<string | null>;
  pickFilesDialog?: () => Promise<string[]>;
  /** Backoff pauses in ms; caps at 15 s by default. */
  backoffMs?: number[];
  platform?: 'darwin' | 'linux';
}

export interface WebHubController {
  api: HubApi;
  retryNow(): void;
  close(): void;
}

const DEFAULT_BACKOFF = [1000, 2000, 4000, 8000, 15000];
const WS_OPEN = 1;
const WS_CONNECTING = 0;

interface PendingCall {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  msg?: string;
}

function defaultWsUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws`;
}

function parseWindowInfo(): WindowInfo {
  const params = new URLSearchParams(location.search);
  const w = params.get('w');
  const kind: WindowInfo['kind'] = w === 'chats' || w === 'wall' || w === 'app' ? w : 'main';
  const rawIds = params.get('ids');
  const single = params.get('chat');
  const ids = rawIds
    ? rawIds.split(',').map((s) => s.trim()).filter(Boolean)
    : single
      ? [single]
      : [];
  const wid = kind === 'main' ? 1 : Math.max(2, (Date.now() % 1_000_000) + Math.floor(Math.random() * 1000));
  return { kind, wid, ids };
}

type TabMsg =
  | { type: 'select'; id: string; nonce: string }
  | { type: 'select-ack'; nonce: string }
  | { type: 'refit'; id?: string };

export function createWebHub(opts: WebHubOptions = {}): WebHubController {
  const wsUrl = opts.wsUrl ?? defaultWsUrl();
  const makeSocket = opts.createSocket ?? ((url: string) => new WebSocket(url) as unknown as WebSocketLike);
  const fetchFn = opts.fetchImpl ?? globalThis.fetch?.bind(globalThis);
  const backoff = opts.backoffMs?.length ? opts.backoffMs : DEFAULT_BACKOFF;
  const uploadOpts = { fetchImpl: fetchFn, onAuthLost: opts.onAuthLost };

  let ws: WebSocketLike | null = null;
  let nextId = 1;
  /** Whether the socket has opened at least once (initial startup calls wait briefly; calls after a drop never retry). */
  let everConnected = false;
  let destroyed = false;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let authChecking = false;

  const pending = new Map<number, PendingCall>();
  /** Only used during the very first handshake before the initial 'open' fires. */
  const initialQueue: { id?: number; name: string; payload: string }[] = [];
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  /** Terminals that have requested a snapshot, with the last known byte end for catch-up on reconnect. */
  const terminalEnds = new Map<string, number>();

  // Multi-tab state for ?w=chats / ?w=wall / ?w=app.
  const winInfo = typeof location !== 'undefined' ? parseWindowInfo() : { kind: 'main' as const, wid: 1, ids: [] as string[] };
  const tabChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('iagenthub-web-tabs') : null;
  const selectAcks = new Map<string, () => void>();

  const emit = (channel: string, ...args: unknown[]) => {
    if (channel === 'hub:data' && args[0] && typeof args[0] === 'object') {
      const c = args[0] as { id?: string; start?: number; data?: string };
      if (typeof c.id === 'string' && typeof c.start === 'number' && typeof c.data === 'string') {
        const stop = c.start + c.data.length;
        if (stop > (terminalEnds.get(c.id) ?? -1)) terminalEnds.set(c.id, stop);
      }
    }
    const set = listeners.get(channel);
    if (!set) return;
    for (const cb of [...set]) {
      try {
        cb(...args);
      } catch (e) {
        console.error('[web-hub]', channel, e);
      }
    }
  };

  if (tabChannel) {
    tabChannel.addEventListener('message', (ev: MessageEvent<TabMsg>) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'select' && (winInfo.kind === 'main' || winInfo.kind === 'app' || (winInfo.kind === 'chats' && winInfo.ids.includes(msg.id)))) {
        tabChannel.postMessage({ type: 'select-ack', nonce: msg.nonce } satisfies TabMsg);
        emit('hub:select', msg.id);
      } else if (msg.type === 'select-ack') {
        selectAcks.get(msg.nonce)?.();
      } else if (msg.type === 'refit') {
        emit('hub:refit', msg.id);
      }
    });
  }

  const listen = <T extends unknown[]>(channel: string, cb: (...args: T) => void): (() => void) => {
    let set = listeners.get(channel);
    if (!set) listeners.set(channel, (set = new Set()));
    const fn = cb as (...args: unknown[]) => void;
    set.add(fn);
    return () => {
      set?.delete(fn);
      if (set && !set.size) listeners.delete(channel);
    };
  };

  const failAllPending = (reason: string) => {
    const err = new Error(reason);
    const items = [...pending.values()];
    pending.clear();
    initialQueue.length = 0;
    for (const item of items) item.reject(err);
  };

  /** The first connection failed: what only reads goes on waiting for the next try, everything else did not happen. */
  const dropQueuedChanges = () => {
    const queued = initialQueue.splice(0, initialQueue.length);
    for (const item of queued) {
      if (START_READS.has(item.name)) {
        initialQueue.push(item);
        continue;
      }
      const p = item.id === undefined ? undefined : pending.get(item.id);
      if (item.id !== undefined) pending.delete(item.id);
      p?.reject(new Error('Connection lost. Please try again once it is back.'));
    }
  };

  const checkSession = async (): Promise<boolean> => {
    if (!fetchFn || authChecking || destroyed) return true;
    authChecking = true;
    try {
      const res = await fetchFn('/auth/state', { credentials: 'same-origin', cache: 'no-store' });
      if (res.status === 401 || res.status === 403) {
        opts.onAuthLost?.();
        return false;
      }
      if (res.ok) {
        const data = (await res.json()) as { stage?: string };
        if (data.stage && data.stage !== 'in') {
          opts.onAuthLost?.();
          return false;
        }
      }
    } catch {
      // Network is still down; keep retrying.
    } finally {
      authChecking = false;
    }
    return true;
  };

  const sendRaw = (payload: WsUp) => {
    if (ws && ws.readyState === WS_OPEN) {
      ws.send(JSON.stringify(payload));
    }
  };

  // Only what the person does counts as use; panels ask the server all the time, also in a forgotten tab.
  let active = 0;
  const used = () => {
    const now = Date.now();
    if (now - active < 60_000) return;
    active = now;
    try {
      sendRaw({ active: true });
    } catch {
      /* the next key or click says it */
    }
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function')
    for (const e of ['keydown', 'pointerdown', 'wheel']) window.addEventListener(e, used, { capture: true, passive: true });

  const invoke = <T = unknown>(name: string, ...rawArgs: unknown[]): Promise<T> => {
    if (destroyed) return Promise.reject(new Error('Connection closed.'));
    const encoded = encodeArgs(rawArgs);
    const id = nextId++;
    const msg: WsUp = { id, name, ...encoded };
    const text = JSON.stringify(msg);

    if (ws && ws.readyState === WS_OPEN) {
      return new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
        try {
          ws!.send(text);
        } catch {
          pending.delete(id);
          reject(new Error('Connection lost. Please try again once it is back.'));
        }
      });
    }

    // Before the very first connection nothing went out yet, so what the page asks at its start waits for it, also when
    // the first tries fail. Once a drop occurs, calls fail immediately and never auto-retry.
    if (!everConnected && (START_READS.has(name) || ws?.readyState === WS_CONNECTING)) {
      return new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
        initialQueue.push({ id, name, payload: text });
      });
    }

    return Promise.reject(new Error('Connection lost. Please try again once it is back.'));
  };

  const sendEvent = (name: string, ...rawArgs: unknown[]) => {
    if (destroyed) return;
    const encoded = encodeArgs(rawArgs);
    const msg: WsUp = { name, ...encoded };
    const text = JSON.stringify(msg);
    if (ws && ws.readyState === WS_OPEN) {
      try {
        ws.send(text);
      } catch {
        /* drop one-way event on broken line */
      }
    } else if (!everConnected && ws?.readyState === WS_CONNECTING) {
      initialQueue.push({ name, payload: text });
    }
  };

  /** Re-reads active page state after a reconnect (read-only calls only, never writes). */
  const refreshAfterReconnect = () => {
    for (const [channel, rpc] of RECONNECT_READS) {
      if (!listeners.get(channel)?.size) continue;
      void invoke(rpc)
        .then((value) => {
          if (value !== undefined) emit(channel, value);
        })
        .catch(() => {
          /* ignore if disconnected again or unavailable */
        });
    }
    // Catch up any open terminal panes by fetching fresh snapshots and emitting only unseen bytes.
    if (listeners.get('hub:data')?.size && terminalEnds.size) {
      for (const [termId, lastEnd] of [...terminalEnds.entries()]) {
        void invoke<Snapshot>('hub:snapshot', termId)
          .then((s) => {
            if (!s || typeof s.end !== 'number' || typeof s.data !== 'string') return;
            if (s.end > lastEnd) {
              const start = Math.max(0, s.end - s.data.length);
              emit('hub:data', { id: termId, start, data: s.data });
            }
          })
          .catch(() => {
            /* session may have ended while offline */
          });
      }
    }
  };

  const scheduleReconnect = () => {
    if (destroyed || reconnectTimer) return;
    const delay = backoff[Math.min(reconnectAttempt, backoff.length - 1)];
    reconnectAttempt++;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      void connect();
    }, delay);
  };

  const handleMessage = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    let msg: WsDown;
    try {
      msg = JSON.parse(raw) as WsDown;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if ('reply' in msg && typeof msg.reply === 'number') {
      const p = pending.get(msg.reply);
      if (!p) return;
      pending.delete(msg.reply);
      if (typeof msg.error === 'string' && msg.error) p.reject(new Error(msg.error));
      else p.resolve(msg.value);
      return;
    }
    if ('name' in msg && typeof msg.name === 'string' && Array.isArray(msg.args)) {
      if (msg.name === 'hub:openPage') {
        if (typeof msg.args[0] === 'string' && /^https:\/\//i.test(msg.args[0])) opts.onOpenPage?.(msg.args[0]);
        return;
      }
      emit(msg.name, ...msg.args);
      return;
    }
    if ('ask' in msg && typeof msg.ask === 'string' && msg.question) {
      const askId = msg.ask;
      opts.onQuestion?.(askId, msg.question, (a) => {
        sendRaw({ answer: askId, button: a.button, checked: a.checked });
      });
      return;
    }
    if ('asked' in msg && typeof msg.asked === 'string') {
      opts.onQuestionDismiss?.(msg.asked);
    }
  };

  const connect = async () => {
    if (destroyed) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;

    if (ws && (ws.readyState === WS_OPEN || ws.readyState === WS_CONNECTING)) return;

    const socket = makeSocket(wsUrl);
    ws = socket;
    const wasReconnecting = everConnected;

    socket.addEventListener('open', () => {
      if (ws !== socket || destroyed) return;
      everConnected = true;
      reconnectAttempt = 0;
      opts.onConnectionChange?.(false);

      if (initialQueue.length) {
        const queued = initialQueue.splice(0, initialQueue.length);
        for (const item of queued) {
          try {
            socket.send(item.payload);
          } catch {
            if (item.id !== undefined) {
              const p = pending.get(item.id);
              pending.delete(item.id);
              p?.reject(new Error('Connection lost. Please try again once it is back.'));
            }
          }
        }
      }

      if (wasReconnecting) refreshAfterReconnect();
    });

    socket.addEventListener('message', (ev) => {
      if (ws !== socket || destroyed) return;
      handleMessage(ev.data);
    });

    socket.addEventListener('close', (ev) => {
      if (ws !== socket) return;
      ws = null;
      // Open calls fail immediately and are never resent automatically; those of the start were not sent yet and wait.
      if (!everConnected && !destroyed) dropQueuedChanges();
      else failAllPending('Connection lost. Please try again once it is back.');
      if (destroyed) return;
      opts.onConnectionChange?.(true);

      const code = typeof ev.code === 'number' ? ev.code : 0;
      if (code === 4401 && !fetchFn) {
        opts.onAuthLost?.();
        return;
      }
      void checkSession().then((ok) => {
        if (ok) scheduleReconnect();
      });
    });

    socket.addEventListener('error', () => {
      // 'close' follows error and handles failing pending calls and scheduling reconnect.
    });
  };

  const retryNow = () => {
    if (destroyed) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    reconnectAttempt = 0;
    void connect();
  };

  const onOnline = () => {
    if (!ws || ws.readyState !== WS_OPEN) retryNow();
  };
  const onVisible = () => {
    if (typeof document !== 'undefined' && !document.hidden && (!ws || ws.readyState !== WS_OPEN)) retryNow();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onOnline);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisible);
  }

  void connect();

  const notInBrowser = (what: string) => () => Promise.reject(new Error(what));

  const ownDetached = (): Record<string, number> => {
    if (winInfo.kind !== 'chats') return {};
    const out: Record<string, number> = {};
    for (const id of winInfo.ids) out[id] = winInfo.wid;
    return out;
  };

  const api: HubApi = {
    platform: opts.platform ?? detectWebPlatform(),

    // --- Chats & core ---
    info: () => invoke('hub:info'),
    workerState: notInBrowser('Background service settings can only be changed on the server itself.'),
    workerChange: notInBrowser('Background service settings can only be changed on the server itself.'),
    list: () => invoke('hub:list'),
    create: (o) => invoke('hub:create', o),
    routePreview: (prompt, cwd) => invoke('hub:routePreview', prompt, cwd),
    newChatFrom: (o) => invoke('hub:newChatFrom', o),
    movePreview: (id, to) => invoke('hub:movePreview', id, to),
    moveChat: (id, to, only) => invoke('hub:moveChat', id, to, only),
    resume: (o) => invoke('hub:resume', o),
    restart: (id, cols, rows) => invoke('hub:restart', id, cols, rows),
    kill: (id) => invoke('hub:kill', id),
    remove: (id) => invoke('hub:remove', id),
    rename: (id, name) => invoke('hub:rename', id, name),
    setGroup: (ids, group) => invoke('hub:setGroup', ids, group),
    markChat: (id, mark) => invoke('hub:markChat', id, mark),
    statistics: () => invoke('hub:statistics'),
    onStatisticsProgress: (cb) => listen('hub:statisticsProgress', cb),
    daily: (day) => invoke('hub:daily', day),
    dailyText: (day) => invoke('hub:dailyText', day),
    llms: () => invoke('hub:llms'),
    llmSave: (input) => invoke('hub:llmSave', input),
    llmRemove: (id) => invoke('hub:llmRemove', id),
    llmTest: (input) => invoke('hub:llmTest', input),
    onLlms: (cb) => listen('hub:llms', cb),
    groups: () => invoke('hub:groups'),
    onGroupInfo: (cb) => listen('hub:groupInfo', cb),
    setGroupInfo: (name, patch) => invoke('hub:setGroupInfo', name, patch),
    renameGroupInfo: (from, to) => invoke('hub:renameGroupInfo', from, to),
    queueAdd: (id, q) => invoke('hub:queueAdd', id, q),
    queueRemove: (id, item) => invoke('hub:queueRemove', id, item),
    queuePause: (id, on) => invoke('hub:queuePause', id, on),
    autoContinue: (id, on) => invoke('hub:autoContinue', id, on),
    limitHandover: (id, agent, model) => invoke('hub:limitHandover', id, agent, model),
    handover: (id) => invoke('hub:handover', id),
    undoSteps: (id) => invoke('hub:undoSteps', id),
    undoStep: (id, step) => invoke('hub:undoStep', id, step),
    chatFolder: () => invoke('hub:chatFolder'),
    newProject: (name, parent) => invoke('hub:newProject', name, parent),
    checkFolder: (folder) => invoke('hub:checkFolder', folder),
    makeFolder: (folder) => invoke('hub:makeFolder', folder),
    snapshot: (id) =>
      invoke<Snapshot>('hub:snapshot', id).then((s) => {
        if (s && typeof s.end === 'number') terminalEnds.set(id, s.end);
        return s;
      }),
    write: (id, data) => sendEvent('hub:write', id, data),
    resize: (id, cols, rows) => sendEvent('hub:resize', id, cols, rows),
    setSelected: (id) => sendEvent('hub:selected', id),

    // --- Browser-adapted file, folder, clipboard, external link & window actions ---
    pickFolder: (defaultPath, title) => {
      const listFolders = (dir?: string) => invoke<FolderListResult>('hub:webFolders', dir);
      if (opts.pickFolderDialog) return opts.pickFolderDialog(listFolders, defaultPath, title);
      return Promise.reject(new Error('Folder picker is not available.'));
    },
    pickFiles: () => (opts.pickFilesDialog ? opts.pickFilesDialog() : pickBrowserFiles(uploadOpts)),
    history: () => invoke('hub:history'),
    hooks: () => invoke('hub:hooks'),
    installHooks: () => invoke('hub:hooksInstall'),
    uninstallHooks: () => invoke('hub:hooksUninstall'),
    openFolder: notInBrowser('This opens on the computer itself; in the browser, use the Files panel.'),
    openExternal: async (url) => {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error('Only http and https links can be opened.');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Only http and https links can be opened.');
      }
      window.open(parsed.href, '_blank', 'noopener,noreferrer');
    },
    microsoft: (refresh) => invoke('hub:microsoft', refresh),
    microsoftLogin: notInBrowser('Signing in to Microsoft requires a browser on the server itself.'),
    logReport: (k, t) => sendEvent('hub:logReport', k, t),
    openLogs: notInBrowser('The log folder can only be opened on the server itself.'),
    clipboardRead: async () => {
      try {
        return (await navigator.clipboard?.readText?.()) ?? '';
      } catch {
        return '';
      }
    },
    clipboardWrite: async (text) => {
      if (!navigator.clipboard?.writeText) {
        throw new Error('This browser does not allow writing to the clipboard here.');
      }
      await navigator.clipboard.writeText(text);
    },
    clipboardHasImage: async () => {
      try {
        if (!navigator.clipboard?.read) return false;
        const items = await navigator.clipboard.read();
        return items.some((it) => it.types.some((t) => t.startsWith('image/')));
      } catch {
        return false;
      }
    },
    // Browser Files have no path on the server; returning '' tells renderer drop/paste handlers to upload via saveDropped.
    pathForFile: () => '',
    clipboardFiles: async () => {
      try {
        if (!navigator.clipboard?.read) return [];
        const items = await navigator.clipboard.read();
        const paths: string[] = [];
        let idx = 0;
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith('image/'));
          if (!imgType) continue;
          const blob = await item.getType(imgType);
          const name = `pasted-${Date.now()}-${++idx}.${extensionForMime(imgType)}`;
          paths.push(await uploadBytes(name, blob, uploadOpts));
        }
        return paths;
      } catch {
        return [];
      }
    },
    saveDropped: (name, bytes) => uploadBytes(name, bytes, uploadOpts),
    toggleDevTools: () => {},

    // --- Settings & storage ---
    prefs: () => invoke('hub:prefs'),
    setPrefs: (patch) => invoke('hub:setPrefs', patch),
    storage: (withSizes) => invoke('hub:storage', withSizes),
    setDataDir: notInBrowser('Moving the data folder can only be done on the server itself.'),
    moveItem: (key) => invoke('hub:moveItem', key),
    moveBack: (key) => invoke('hub:moveBack', key),
    deleteOldCopy: (key) => invoke('hub:deleteOldCopy', key),
    backupNow: () => invoke('hub:backupNow'),

    // --- Projects & Git ---
    projects: () => invoke('hub:projects'),
    git: (cwd) => invoke('hub:git', cwd),
    gitInit: (cwd, first) => invoke('hub:gitInit', cwd, first),
    gitCommit: (cwd, message, files, identity) => invoke('hub:gitCommit', cwd, message, files, identity),
    gitPush: (cwd) => invoke('hub:gitPush', cwd),
    gitDiff: (cwd, file, code) => invoke('hub:gitDiff', cwd, file, code),
    gitHistory: (cwd, all, limit) => invoke('hub:gitHistory', cwd, all, limit),
    gitCommitDetails: (cwd, hash) => invoke('hub:gitCommitDetails', cwd, hash),
    gitCommitDiff: (cwd, hash, file, from) => invoke('hub:gitCommitDiff', cwd, hash, file, from),
    search: (q) => invoke('hub:search', q),
    searchInstances: (q) => invoke('hub:searchInstances', q),
    deleteConversation: (id, agent) => invoke('hub:deleteConversation', id, agent),
    historyHide: (id, agent, hidden) => invoke('hub:historyHide', id, agent, hidden),
    restoreList: () => invoke('hub:restoreList'),
    cutOffList: () => invoke('hub:cutOffList'),
    restoreAll: (cols, rows, goOn) => invoke('hub:restoreAll', cols, rows, goOn),
    restoreDismiss: () => invoke('hub:restoreDismiss'),
    readFile: (p) => invoke('hub:readFile', p),
    writeFile: (p, c, m) => invoke('hub:writeFile', p, c, m),
    fileMtime: (p) => invoke('hub:fileMtime', p),
    fileStat: (p) => invoke('hub:fileStat', p),
    locateFile: (dir, names) => invoke('hub:locateFile', dir, names),
    recentMedia: (dir, since) => invoke('hub:recentMedia', dir, since),
    showInFolder: notInBrowser('Showing files in a file manager is not available in the browser.'),
    copyImage: async (dataUrl) => {
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
        throw new Error('This browser does not allow copying images to the clipboard.');
      }
      const blob = dataUrlToBlob(dataUrl);
      await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]);
    },
    fileBase: (id, p) => invoke('hub:fileBase', id, p),

    // --- Tools & agents ---
    tools: () => invoke('hub:tools'),
    installTool: (k) => invoke('hub:installTool', k),
    codex: () => invoke('hub:codex'),
    codexLogin: () => invoke('hub:codexLogin'),
    gemini: () => invoke('hub:gemini'),
    geminiLogin: notInBrowser('In the browser, start a Gemini chat: it asks you to sign in in its terminal.'),
    prompts: () => invoke('hub:prompts'),
    setPrompts: (list) => invoke('hub:setPrompts', list),
    roles: () => invoke('hub:roles'),
    setRoles: (list) => invoke('hub:setRoles', list),
    onRoles: (cb) => listen('hub:rolesChanged', cb),

    // --- Bots & monitoring ---
    discord: () => invoke('hub:discord'),
    discordSetToken: (t) => invoke('hub:discordSetToken', t),
    discordSet: (patch) => invoke('hub:discordSet', patch),
    discordTest: () => invoke('hub:discordTest'),
    discordRetry: () => invoke('hub:discordRetry'),
    discordForget: () => invoke('hub:discordForget'),
    onDiscord: (cb) => listen('hub:discord', cb),
    telegram: () => invoke('hub:telegram'),
    telegramSetToken: (t) => invoke('hub:telegramSetToken', t),
    telegramSet: (patch) => invoke('hub:telegramSet', patch),
    telegramTest: () => invoke('hub:telegramTest'),
    telegramRetry: () => invoke('hub:telegramRetry'),
    telegramForget: () => invoke('hub:telegramForget'),
    onTelegram: (cb) => listen('hub:telegram', cb),
    imonitoring: () => invoke('hub:imonitoring'),
    imonitoringAdd: (input) => invoke('hub:imonitoringAdd', input),
    imonitoringRemove: (id) => invoke('hub:imonitoringRemove', id),
    imonitoringSetAgents: (id, agents) => invoke('hub:imonitoringSetAgents', id, agents),
    imonitoringRename: (id, name) => invoke('hub:imonitoringRename', id, name),
    imonitoringSetChanges: (id, on) => invoke('hub:imonitoringSetChanges', id, on),
    imonitoringTest: (id) => invoke('hub:imonitoringTest', id),
    imonitoringSetWatch: (id, w) => invoke('hub:imonitoringSetWatch', id, w),
    onIMonitoring: (cb) => listen('hub:imonitoring', cb),

    // --- Updates ---
    updates: (check) => invoke('hub:updates', check),
    codexUpdates: (check) => invoke('hub:codexUpdates', check),
    codexUpdateRun: () => invoke('hub:codexUpdateRun'),
    onCodexUpdate: (cb) => listen('hub:codexUpdate', cb),
    updateInstall: notInBrowser('Installing an update can only be done on the server itself.'),
    onUpdate: (cb) => listen('hub:update', cb),

    // --- Workflows & schedules ---
    workflowTriggers: (id) => invoke('hub:workflowTriggers', id),
    saveWorkflowTriggers: (id, revision, config, rotate) => invoke('hub:saveWorkflowTriggers', id, revision, config, rotate),
    webhooks: () => invoke('hub:webhooks'),
    saveWebhooks: (settings) => invoke('hub:saveWebhooks', settings),
    workflows: () => invoke('hub:workflows'),
    saveWorkflow: (w) => invoke('hub:saveWorkflow', w),
    deleteWorkflow: (id) => invoke('hub:deleteWorkflow', id),
    runWorkflow: (id, revision, folder) => invoke('hub:runWorkflow', id, revision, folder),
    stopWorkflow: (id) => invoke('hub:stopWorkflow', id),
    resumeWorkflow: (id) => invoke('hub:resumeWorkflow', id),
    answerWorkflowOk: (runId, step, yes) => invoke('hub:answerWorkflowOk', runId, step, yes),
    onWorkflows: (cb) => listen('hub:workflows', cb),
    onWorkflowNotice: (cb) => listen('hub:workflowNotice', cb),
    onAskMove: (cb) => listen('hub:askMove', cb),
    testNotice: () => invoke('hub:testNotice'),
    schedules: () => invoke('hub:schedules'),
    saveSchedule: (s) => invoke('hub:saveSchedule', s),
    deleteSchedule: (id) => invoke('hub:deleteSchedule', id),
    runSchedule: (id) => invoke('hub:runSchedule', id),
    onSchedules: (cb) => listen('hub:schedules', cb),
    dismissMissed: (id) => invoke('hub:dismissMissed', id),

    // --- Devices & remote ---
    devices: () => invoke('hub:devices'),
    devicesAllowChats: (peerId, allow) => invoke('hub:devicesAllowChats', peerId, allow),
    devicesAllowAnswers: (peerId, allow) => invoke('hub:devicesAllowAnswers', peerId, allow),
    devicesAllowServices: (peerId, allow) => invoke('hub:devicesAllowServices', peerId, allow),
    devicesAllowControl: (peerId, allow, via) => invoke('hub:devicesAllowControl', peerId, allow, via),
    devicesPleaseShareAccounts: (peerId) => invoke('hub:devicesPleaseShareAccounts', peerId),
    devicesShareAccounts: (peerId, share) => invoke('hub:devicesShareAccounts', peerId, share),
    devicesUseServices: (peerId, use) => invoke('hub:devicesUseServices', peerId, use),
    remoteChatAnswer: (peerId, id, question, choice) => invoke('hub:remoteChatAnswer', peerId, id, question, choice),
    remoteChats: () => invoke('hub:remoteChats'),
    remoteWraps: () => invoke('hub:remoteWraps'),
    onRemoteWraps: (cb) => listen('hub:remoteWraps', cb),
    remoteWrap: (where, team, what, check) => invoke('hub:remoteWrap', where, team, what, check),
    remoteTeamMissing: (where, team) => invoke('hub:remoteTeamMissing', where, team),
    onRemoteChats: (cb) => listen('hub:remoteChats', cb),
    remoteChatStart: (peerId, input) => invoke('hub:remoteChatStart', peerId, input),
    remoteChatAction: (peerId, id, action, text) => invoke('hub:remoteChatAction', peerId, id, action, text),
    devicesPair: () => invoke('hub:devicesPair'),
    devicesStopPair: () => invoke('hub:devicesStopPair'),
    devicesScan: () => invoke('hub:devicesScan'),
    devicesJoin: (code, address) => invoke('hub:devicesJoin', code, address),
    devicesRemove: (id) => invoke('hub:devicesRemove', id),
    devicesRename: (name) => invoke('hub:devicesRename', name),
    devicesOptions: (o) => invoke('hub:devicesOptions', o),
    devicesSyncNow: () => invoke('hub:devicesSyncNow'),
    devicesAddresses: (id, list) => invoke('hub:devicesAddresses', id, list),
    devicesMapFolder: (peerId, remote, local) => invoke('hub:devicesMapFolder', peerId, remote, local),
    devicesCreateFolder: (peerId, remote, files) => invoke('hub:devicesCreateFolder', peerId, remote, files),
    devicesCreateAll: (files) => invoke('hub:devicesCreateAll', files),
    devicesSyncFiles: (peerId, remote, local) => invoke('hub:devicesSyncFiles', peerId, remote, local),
    devicesBuildFolders: (peerId, local) => invoke('hub:devicesBuildFolders', peerId, local),
    devicesSetBuildFolders: (peerId, local, list) => invoke('hub:devicesSetBuildFolders', peerId, local, list),
    devicesCloneFolder: (peerId, remote) => invoke('hub:devicesCloneFolder', peerId, remote),
    devicesGetFromGitInto: (dir) => invoke('hub:devicesGetFromGitInto', dir),
    takeOver: (agent, id, seen) => invoke('hub:takeOver', agent, id, seen),
    takeOverPlan: (where) => invoke('hub:takeOverPlan', where),
    takeOverBegin: (where, ids) => invoke('hub:takeOverBegin', where, ids),
    takeOverGroup: (where, ids) => invoke('hub:takeOverGroup', where, ids),
    takeOverStarted: (id, goOnFrom, error) => invoke('hub:takeOverStarted', id, goOnFrom, error),
    chatPlace: (id, sync) => invoke('hub:chatPlace', id, sync),
    settleWaiting: (peerId, remote, folder) => invoke('hub:settleWaiting', peerId, remote, folder),
    setChatPlace: (id, choice) => invoke('hub:setChatPlace', id, choice),
    devicesPull: (dir) => invoke('hub:devicesPull', dir),
    takeOverLeft: () => invoke('hub:takeOverLeft'),
    takeOverAgain: (id, cols, rows) => invoke('hub:takeOverAgain', id, cols, rows),
    takeOverForget: () => invoke('hub:takeOverForget'),
    onTakeOverProgress: (cb) => listen('hub:takeOverProgress', cb),

    // --- Notes, shared chats & teams ---
    projectNotes: () => invoke('hub:projectNotes'),
    addProjectNote: (project, name, text) => invoke('hub:addProjectNote', project, name, text),
    addProjectNoteFor: (cwd, text) => invoke('hub:addProjectNoteFor', cwd, text),
    editProjectNote: (id, text) => invoke('hub:editProjectNote', id, text),
    removeProjectNote: (id) => invoke('hub:removeProjectNote', id),
    pinProjectNote: (id, pinned) => invoke('hub:pinProjectNote', id, pinned),
    tidyProjectNotes: (project, agent) => invoke('hub:tidyProjectNotes', project, agent),
    onProjectNotes: (cb) => listen('hub:projectNotes', cb),
    openOn: (id) => invoke('hub:openOn', id),
    onDevices: (cb) => listen('hub:devices', cb),
    branches: (ids) => invoke('hub:branches', ids),
    chats: () => invoke('hub:chats'),
    onChats: (cb) => listen('hub:chats', cb),
    chatJoin: (id, agent, size) => invoke('hub:chatJoin', id, agent, size),
    chatSay: (chatId, to, text) => invoke('hub:chatSay', chatId, to, text),
    chatLeave: (id) => invoke('hub:chatLeave', id),
    teamModels: () => invoke('hub:teamModels'),
    teams: () => invoke('hub:teams'),
    onTeams: (cb) => listen('hub:teams', cb),
    teamCreate: (o) => invoke('hub:teamCreate', o),
    teamAuto: (id, auto) => invoke('hub:teamAuto', id, auto),
    teamServers: () => invoke('hub:teamServers'),
    teamAccept: (id, workers, size) => invoke('hub:teamAccept', id, workers, size),
    teamReject: (id, comment) => invoke('hub:teamReject', id, comment),
    teamWrapUp: (id) => invoke('hub:teamWrapUp', id),
    teamWrapStop: (id) => invoke('hub:teamWrapStop', id),
    teamDone: (id, note) => invoke('hub:teamDone', id, note),
    teamStartManager: (id, cols, rows) => invoke('hub:teamStartManager', id, cols, rows),
    teamRemove: (id, close) => invoke('hub:teamRemove', id, close),
    mergeBranch: (id) => invoke('hub:mergeBranch', id),
    removeCopy: (id, force) => invoke('hub:removeCopy', id, force),

    // --- GitHub, server access, Google ---
    github: () => invoke('hub:github'),
    githubLogin: () => invoke('hub:githubLogin'),
    githubLogout: () => invoke('hub:githubLogout'),
    githubUseIdentity: () => invoke('hub:githubUseIdentity'),
    secretScan: (cwd) => invoke('hub:secretScan', cwd),
    githubPublish: (cwd, n, v, d) => invoke('hub:githubPublish', cwd, n, v, d),
    remoteInfo: (cwd) => invoke('hub:remoteInfo', cwd),
    setVisibility: (cwd, v) => invoke('hub:setVisibility', cwd, v),
    onSetupLog: (cb) => listen('hub:setupLog', cb),
    onOpenFile: (cb) => listen('hub:openFile', cb),
    access: (refresh) => invoke('hub:access', refresh),
    accessSetAllowed: (ids) => invoke('hub:accessSetAllowed', ids),
    browser: () => invoke('hub:browser'),
    browserSetup: (part) => invoke('hub:browserSetup', part),
    browserRemovePlaywright: () => invoke('hub:browserRemovePlaywright'),
    accessSetAgents: (id, agents) => invoke('hub:accessSetAgents', id, agents),
    accessSetMode: (id, mode) => invoke('hub:accessSetMode', id, mode),
    accessRoPlan: (id, action, user) => invoke('hub:accessRoPlan', id, action, user),
    accessRoApply: (id, defaultName, plan) => invoke('hub:accessRoApply', id, defaultName, plan),
    accessDecide: (id, choice, keep) => invoke('hub:accessDecide', id, choice, keep),
    accessSetAskUnlisted: (agents) => invoke('hub:accessSetAskUnlisted', agents),
    accessSetSource: (src) => invoke('hub:accessSetSource', src),
    accessInspectSource: () => invoke('hub:accessInspectSource'),
    accessRevoke: (id) => invoke('hub:accessRevoke', id),
    accessAddTimeGrant: (g) => invoke('hub:accessAddTimeGrant', g),
    accessTimeGrantSnapshots: (id, on) => invoke('hub:accessTimeGrantSnapshots', id, on),
    accessRemoveTimeGrant: (id) => invoke('hub:accessRemoveTimeGrant', id),
    accessForgetPin: (key) => invoke('hub:accessForgetPin', key),
    accessInstall: (part) => invoke('hub:accessInstall', part),
    accessOpenInRdm: notInBrowser('Opening Remote Desktop Manager is not available in the browser.'),
    onAccess: (cb) => listen('hub:access', cb),
    google: (refresh) => invoke('hub:google', refresh),
    googleConnect: (id, secret, keys, agents) => invoke('hub:googleConnect', id, secret, keys, agents),
    googleLogin: notInBrowser('Signing in to Google requires a browser on the server itself.'),
    googleLogout: (name, agent) => invoke('hub:googleLogout', name, agent),
    googleRemove: (key, agent) => invoke('hub:googleRemove', key, agent),
    googleSetSignature: (sig) => invoke('hub:googleSetSignature', sig),

    // --- Usage, prefs, sound, dictation ---
    usage: () => invoke('hub:usage'),
    onUsage: (cb) => listen('hub:usage', cb),
    onPrefs: (cb) => listen('hub:prefs', cb),
    onSound: (cb) => listen('hub:sound', cb),
    dictation: () => invoke('hub:dictation'),
    micAccess: async () => !!navigator.mediaDevices?.getUserMedia,
    setDictation: (patch) => invoke('hub:setDictation', patch),
    transcribe: (audio, mime, seconds, live) => invoke('hub:transcribe', audio, mime, seconds, live),
    dictationCheck: (provider) => invoke('hub:dictationCheck', provider),
    dictationStats: () => invoke('hub:dictationStats'),
    clearDictationStats: () => invoke('hub:clearDictationStats'),
    onDictationStats: (cb) => listen('hub:dictationStats', cb),
    dictationContact: notInBrowser('Opening a mail program is not available from the server. Write to InterIT Solutions from your mail app.'),
    dictateTo: (id, text, send) => invoke('hub:dictateTo', id, text, send),
    onDictation: (cb) => listen('hub:dictation', cb),

    // --- Core events ---
    onSessions: (cb) => listen('hub:sessions', cb),
    onData: (cb) => listen('hub:data', cb),
    onReset: (cb) => listen('hub:reset', cb),
    onSelect: (cb) => listen('hub:select', cb),
    onMenu: (cb) => listen('hub:menu', cb),
    onSize: (cb) => listen('hub:size', cb),

    // --- Other windows as browser tabs ---
    windowOpen: async (kind: WindowKind, ids?: string[]) => {
      const params = new URLSearchParams({ w: kind });
      if (kind === 'chats' && ids?.length) params.set('ids', ids.join(','));
      else if (kind === 'app' && ids?.[0]) params.set('chat', ids[0]);
      window.open(`/?${params.toString()}`, '_blank', 'noopener');
    },
    windowInfo: async () => ({ ...winInfo, ids: [...winInfo.ids] }),
    windowSetChats: async (ids) => {
      winInfo.ids = [...ids];
      if (winInfo.kind === 'chats') {
        if (!ids.length) {
          emit('hub:detached', {});
          window.close();
          return;
        }
        const params = new URLSearchParams({ w: 'chats', ids: ids.join(',') });
        history.replaceState(null, '', `/?${params.toString()}`);
        emit('hub:detached', ownDetached());
      }
    },
    windowBringBack: async (id) => {
      if (winInfo.kind === 'chats') {
        winInfo.ids = winInfo.ids.filter((x) => x !== id);
        emit('hub:detached', ownDetached());
      }
      if (tabChannel) tabChannel.postMessage({ type: 'select', id, nonce: `${Date.now()}` } satisfies TabMsg);
    },
    windowShowChat: async (id) => {
      if (winInfo.kind === 'main' || winInfo.kind === 'app') {
        emit('hub:select', id);
        return;
      }
      if (!tabChannel) {
        window.open(`/?w=app&chat=${encodeURIComponent(id)}`, '_blank', 'noopener');
        return;
      }
      const nonce = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const acked = await new Promise<boolean>((resolve) => {
        const t = setTimeout(() => {
          selectAcks.delete(nonce);
          resolve(false);
        }, 160);
        selectAcks.set(nonce, () => {
          clearTimeout(t);
          selectAcks.delete(nonce);
          resolve(true);
        });
        tabChannel.postMessage({ type: 'select', id, nonce } satisfies TabMsg);
      });
      if (!acked) window.open(`/?w=app&chat=${encodeURIComponent(id)}`, '_blank', 'noopener');
    },
    detached: async () => ownDetached(),
    onDetached: (cb) => listen('hub:detached', cb),
    refitAll: (id) => {
      tabChannel?.postMessage({ type: 'refit', id } satisfies TabMsg);
    },
    onRefit: (cb) => listen('hub:refit', cb),

    // --- Access now & cross-checks ---
    accessNow: () => invoke('hub:accessNow'),
    crossChecks: () => invoke('hub:crossChecks'),
    onCrossChecks: (cb) => listen('hub:crossChecks', cb),
    crossCheckAnyway: (author, ref) => invoke('hub:crossCheckAnyway', author, ref),
    crossCheckChoose: (author, ref, option, remember) => invoke('hub:crossCheckChoose', author, ref, option, remember),
    crossCheckChats: () => invoke('hub:crossCheckChats'),
    setCrossCheckChat: (id, by) => invoke('hub:setCrossCheckChat', id, by),
  };

  return {
    api,
    retryNow,
    close: () => {
      destroyed = true;
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
      }
      tabChannel?.close();
      ws?.close(1000, 'closed');
      ws = null;
      failAllPending('Connection closed.');
    },
  };
}
