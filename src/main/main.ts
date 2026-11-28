import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, Notification, shell } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CreateOptions, DataChunk, HooksState, HubSession, Prefs, ResumeOptions } from '../shared/types';
import { git, gitCommit, gitDiff, gitInit, gitPush, gitState } from './git';
import type { AccessChoice, FileContent, GoogleKey, MailSignature } from '../shared/types';

function readFileFor(p: string): FileContent {
  const f = path.resolve(p);
  const st = fs.statSync(f);
  if (!st.isFile()) throw new Error(`Not a file: ${f}`);
  const base: FileContent = { path: f, content: '', mtime: st.mtimeMs, size: st.size };
  if (st.size > 5 * 1024 * 1024) return { ...base, unsupported: 'This file is larger than 5 MB, so it opens only outside iAgentHub.' };
  const buf = fs.readFileSync(f);
  if (buf.subarray(0, 8000).includes(0)) return { ...base, unsupported: 'This is not a text file (an image, archive or program), so it can not be edited here.' };
  return { ...base, content: buf.toString('utf8') };
}
import { startHookServer, type AccessCall } from './hookServer';
import { AccessManager, guardToolUse } from './access';
import { GoogleManager, mailWithSignature } from './google';
import { UsageTracker } from './usage';
import { github, githubLogin, githubLogout, githubPublish, githubUseIdentity, installTool, refreshPath, remoteInfo, secretScan, setVisibility, tools } from './setup';
import { getHooksState, installHooks, SETTINGS_PATH, uninstallHooks } from './hooks';
import { defaultDataDir, defaultProjectsRoot } from './paths';
import { PrefsStore } from './prefs';
import { listProjects } from './projects';
import { SessionManager } from './sessions';
import { StorageManager } from './storage';
import { clearHistoryCache, findTranscript, listHistory, searchTranscripts } from './transcripts';
import { CLAUDE_DIR } from './paths';

const isMac = process.platform === 'darwin';
const debug = !!process.env.IAGENTHUB_DEBUG;

let win: BrowserWindow | null = null;
let manager: SessionManager;
let access: AccessManager;
let google: GoogleManager;
let usage: UsageTracker;
let prefs: PrefsStore;
let storage: StorageManager;
let locationFile = '';
let selectedId: string | null = null;
let hookServerError: string | undefined;
let quitting = false;
const liveNotifications = new Set<Notification>();

function focusWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function send(channel: string, ...args: unknown[]) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

function displayName(s: HubSession): string {
  const first = s.firstPrompt?.split('\n')[0];
  return s.name || s.aiTitle || (first && first.length > 50 ? first.slice(0, 49) + '…' : first) || path.basename(s.cwd) || 'Instance';
}

function writeLocation(dataDir: string) {
  try {
    fs.writeFileSync(locationFile, JSON.stringify({ dataDir }, null, 2), 'utf8');
  } catch (e) {
    console.error('[storage] location save failed', e);
  }
}

function fullPrefs(): Prefs {
  return {
    notifications: true,
    fontSize: 13,
    restoreMode: 'ask',
    ...prefs.data,
    projectsRoot: prefs.data.projectsRoot || defaultProjectsRoot(),
  };
}

function hooksState(): HooksState {
  return { ...getHooksState(), serverError: hookServerError, disabled: !!prefs.data.hooksDisabled, settingsPath: SETTINGS_PATH };
}

// Development aid: IAGENTHUB_USER_DATA and IAGENTHUB_DATA_DIR run a separate test copy next to the real one.
if (process.env.IAGENTHUB_USER_DATA) app.setPath('userData', process.env.IAGENTHUB_USER_DATA);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', focusWindow);
  app.whenReady().then(init);
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    quitting = true;
    manager?.killAll();
  });
}

async function init() {
  app.setAppUserModelId('app.iagenthub');
  const userData = app.getPath('userData');
  fs.mkdirSync(userData, { recursive: true });
  // The app folder only remembers where the data folder is; everything else lives in the data folder.
  locationFile = path.join(userData, 'location.json');
  let dataDir = process.env.IAGENTHUB_DATA_DIR || defaultDataDir();
  try {
    const loc = JSON.parse(fs.readFileSync(locationFile, 'utf8')) as { dataDir?: string };
    if (loc.dataDir && !process.env.IAGENTHUB_DATA_DIR) dataDir = loc.dataDir;
  } catch {
    /* first run */
  }
  try {
    fs.mkdirSync(dataDir, { recursive: true });
  } catch (e) {
    console.error('[storage] data folder unavailable, using app folder', e);
    dataDir = path.join(userData, 'data');
  }
  storage = new StorageManager(dataDir);
  const hubDir = storage.hubDataDir;
  fs.mkdirSync(hubDir, { recursive: true });
  // Earlier versions kept these in the app folder; copy them over once (the originals stay).
  for (const f of ['sessions.json', 'prefs.json']) {
    const from = path.join(userData, f);
    const to = path.join(hubDir, f);
    if (!fs.existsSync(to) && fs.existsSync(from)) fs.copyFileSync(from, to);
  }
  writeLocation(dataDir);
  storage.writeReadme();
  storage.startBackups();
  prefs = new PrefsStore(path.join(hubDir, 'prefs.json'));
  manager = new SessionManager(path.join(hubDir, 'sessions.json'));

  refreshPath();
  access = new AccessManager(hubDir, userData);
  google = new GoogleManager(hubDir);
  usage = new UsageTracker(hubDir, userData);
  usage.on('changed', (u) => send('hub:usage', u));
  usage.on('available', () => {
    if (prefs.data.notifications === false || !Notification.isSupported()) return;
    const n = new Notification({ title: 'Claude is available again', body: 'The usage limit has reset. You can continue.' });
    liveNotifications.add(n);
    n.on('click', () => {
      focusWindow();
      liveNotifications.delete(n);
    });
    n.on('close', () => liveNotifications.delete(n));
    n.show();
  });
  const statusSettings = usage.launchSettings();
  if (statusSettings) process.env.IAGENTHUB_SETTINGS = statusSettings;
  else delete process.env.IAGENTHUB_SETTINGS;
  access.on('changed', (st) => send('hub:access', st));
  access.on('request', (r: { instance: string; entryName: string; hubId: string }) => {
    if (!win?.isFocused()) win?.flashFrame(true);
    if (Notification.isSupported()) {
      const n = new Notification({ title: 'Claude asks to use a server', body: `${r.instance} wants to use ${r.entryName}. Open iAgentHub to answer.` });
      liveNotifications.add(n);
      n.on('click', () => {
        focusWindow();
        liveNotifications.delete(n);
      });
      n.on('close', () => liveNotifications.delete(n));
      n.show();
    }
  });
  const srv = await startHookServer({
    onEvent: (p, hubId) => {
      if (debug) console.log('[hook]', p.hook_event_name, hubId || '-', p.session_id, p.tool_name ?? '', p.notification_type ?? '');
      manager.handleHook(p, hubId);
    },
    onOpen: (file, hubId) => {
      const id = hubId && manager.has(hubId) ? hubId : selectedId;
      if (!id) return;
      const base = manager.folderOf(id) ?? os.homedir();
      win?.webContents.send('hub:openFile', { id, path: path.resolve(base, file) });
      focusWindow();
    },
    guard: (p) => {
      // Every email Claude writes gets the user's signature, and nothing goes out without the user's OK.
      const tool = String(p.tool_name ?? '');
      const mail = mailWithSignature(tool, (p.tool_input ?? {}) as Record<string, unknown>, google.signature());
      if (mail)
        return {
          decision: 'ask',
          reason: /create_draft$/i.test(tool) ? 'iAgentHub: this saves a Gmail draft with your signature.' : 'iAgentHub: this sends an email with your signature. Check the recipients, subject and text first.',
          updatedInput: mail,
        };
      return guardToolUse(p, access.protectedFiles());
    },
    onAccess: (c) => handleAccess(c),
    onStatusLine: (body) => usage.report(body),
  });
  if (!srv.ok) hookServerError = srv.error;

  if (!prefs.data.hooksDisabled) {
    const st = getHooksState();
    if (!st.installed && !st.error) {
      try {
        installHooks();
      } catch (e) {
        console.error('[hooks] install failed', e);
      }
    }
  }

  let changedTimer: NodeJS.Timeout | undefined;
  manager.on('changed', () => {
    access.keepOnly(new Set(manager.list().filter((x) => x.managed && x.alive).map((x) => x.id)));
    if (changedTimer) return;
    changedTimer = setTimeout(() => {
      changedTimer = undefined;
      send('hub:sessions', manager.list());
    }, 60);
  });
  let dataLogged = 0;
  manager.on('data', (c: DataChunk) => {
    if (debug && dataLogged++ < 60) console.log('[pty]', c.id.slice(0, 8), c.start, JSON.stringify(c.data.slice(0, 120)));
    send('hub:data', c);
  });
  manager.on('reset', (id: string) => send('hub:reset', id));
  manager.on('status', (s: HubSession, prev: string) => onStatus(s, prev));

  buildMenu();
  registerIpc();
  createWindow();
  if (prefs.data.restoreMode === 'auto' && manager.restoreList().length) {
    win?.webContents.once('did-finish-load', () => setTimeout(() => manager.restoreAll(140, 38), 400));
  }

  // Development aid: start an instance on launch, e.g. IAGENTHUB_TEST_CREATE='{"cwd":"C:/x","prompt":"..."}'
  const testCreate = process.env.IAGENTHUB_TEST_CREATE;
  if (testCreate) {
    try {
      const id = manager.create({ cols: 140, rows: 38, ...(JSON.parse(testCreate) as { cwd: string; prompt?: string; name?: string }) });
      // IAGENTHUB_TEST_KEYS='[[12000,"\u001b[B"],[12500,"\r"]]' types keys into it at those times.
      const keys = JSON.parse(process.env.IAGENTHUB_TEST_KEYS ?? '[]') as [number, string][];
      for (const [t, k] of keys) setTimeout(() => manager.write(id, k), t);
    } catch (e) {
      console.error('[test] create failed', e);
    }
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 920,
    minHeight: 560,
    title: 'iAgentHub',
    backgroundColor: '#101113',
    show: false,
    titleBarStyle: 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 16, y: 13 } }
      : { titleBarOverlay: { color: '#15161a', symbolColor: '#a5a8ae', height: 40 } }),
    icon: path.join(__dirname, '../../build/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.once('ready-to-show', () => win?.show());
  if (debug) {
    win.webContents.on('console-message', (e) => console.log('[renderer]', e.level, e.message));
    win.webContents.on('render-process-gone', (_e, d) => console.log('[renderer gone]', d.reason));
  }
  win.on('focus', () => win?.flashFrame(false));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    if (quitting || !win) return;
    const alive = manager.aliveCount();
    if (alive > 0) {
      const r = dialog.showMessageBoxSync(win, {
        type: 'question',
        buttons: ['Close all', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        title: 'Close iAgentHub',
        message: alive === 1 ? '1 instance is open' : `${alive} instances are open`,
        detail: 'Closing the app closes every Claude session in it. You can continue each one later from the list.',
      });
      if (r === 1) {
        e.preventDefault();
        return;
      }
    }
    quitting = true;
    manager.killAll();
  });
  win.on('closed', () => {
    win = null;
  });
  void win.loadFile(path.join(__dirname, '../renderer/index.html'));

  // Development aid: IAGENTHUB_TEST_MODAL=settings|git|history|new opens that window after loading.
  const testModal = process.env.IAGENTHUB_TEST_MODAL;
  if (testModal) win.webContents.once('did-finish-load', () => setTimeout(() => send('hub:menu', testModal), 1500));

  // Development aid: IAGENTHUB_TEST_ACCESS=1 shows the approval window for a made-up request.
  if (process.env.IAGENTHUB_TEST_ACCESS)
    win.webContents.once('did-finish-load', () =>
      setTimeout(
        () => access.simulateRequest({ instance: 'Check the backup disk', entryId: 'dev', entryName: 'db-server', host: '192.0.2.10', kind: 'ssh', detail: 'df -h /var/lib/postgresql && systemctl status postgresql --no-pager' }),
        2500,
      ),
    );

  // Development aid: IAGENTHUB_TEST_OPEN=<file> acts as if Claude edited that file in the first instance, then opens it.
  const testOpen = process.env.IAGENTHUB_TEST_OPEN;
  if (testOpen)
    win.webContents.once('did-finish-load', () =>
      setTimeout(() => {
        const s = manager.list().find((x) => x.managed && x.alive);
        if (!s) return;
        const p = { session_id: s.claudeSessionId, cwd: s.cwd, tool_name: 'Edit', tool_input: { file_path: testOpen } };
        manager.handleHook({ ...p, hook_event_name: 'PreToolUse' }, s.id);
        fs.appendFileSync(testOpen, '\n// edited by the test\n');
        manager.handleHook({ ...p, hook_event_name: 'PostToolUse' }, s.id);
        send('hub:openFile', { id: s.id, path: testOpen });
      }, 4000),
    );

  // Development aid: IAGENTHUB_SCREENSHOT=out.png and IAGENTHUB_SCREENSHOT_AT="5000,20000" save shots at those times.
  const shot = process.env.IAGENTHUB_SCREENSHOT;
  if (shot) {
    const times = (process.env.IAGENTHUB_SCREENSHOT_AT ?? process.env.IAGENTHUB_SCREENSHOT_DELAY ?? '5000').split(',').map(Number);
    for (const t of times) {
      setTimeout(async () => {
        if (!win) return;
        const file = times.length > 1 ? shot.replace(/\.png$/i, `-${t}.png`) : shot;
        const img = await win.webContents.capturePage();
        fs.writeFileSync(file, img.toPNG());
        console.log('[screenshot]', file);
      }, t);
    }
  }
}

/** Claude asking to use a server. Only instances this app started may ask. */
async function handleAccess(c: AccessCall): Promise<{ status: number; text: string }> {
  const s = manager.list().find((x) => x.id === c.hubId && x.managed && x.alive);
  const token = String(c.headers['x-iagenthub-token'] ?? '').trim();
  if (!s || !manager.tokenMatches(s.id, token)) return { status: 403, text: 'Only Claude instances started in iAgentHub can use servers. Send the headers X-iAgentHub-Id with $env:IAGENTHUB_ID and X-iAgentHub-Token with $env:IAGENTHUB_TOKEN.' };
  const h = (k: string) => {
    const v = c.headers[k];
    return String((Array.isArray(v) ? v[0] : v) ?? '').trim();
  };
  const entry = h('x-entry') || c.query.get('entry') || '';
  const timeout = Number(h('x-timeout') || c.query.get('timeout') || 0) || undefined;
  if (c.route === '/access/list') return access.list(s.id);
  if (c.route === '/access/ssh') return access.run(s.id, displayName(s), 'ssh', entry, { command: c.body, timeout });
  if (c.route === '/access/api')
    return access.run(s.id, displayName(s), 'api', entry, { method: h('x-method') || c.query.get('method') || 'GET', path: h('x-path') || c.query.get('path') || '', body: c.body || undefined, timeout });
  return { status: 404, text: 'Use /access/list, /access/ssh or /access/api.' };
}

function onStatus(s: HubSession, prev: string) {
  const waiting = manager.list().filter((x) => x.status === 'waiting').length;
  if (isMac) app.dock?.setBadge(waiting ? String(waiting) : '');

  if (win?.isFocused() && selectedId === s.id) return;
  let title: string;
  let body: string;
  if (s.status === 'waiting' && prev !== 'waiting') {
    title = `${displayName(s)} needs you`;
    body = s.waitingReason || 'It is waiting for your answer.';
  } else if (s.status === 'idle' && prev === 'working') {
    title = `${displayName(s)} is done`;
    body = s.lastAssistant?.replace(/\s+/g, ' ').trim() || 'Ready for the next task.';
  } else if (s.status === 'error' && prev !== 'error') {
    title = `${displayName(s)} stopped`;
    body = s.waitingReason || 'An error occurred.';
  } else return;

  if (!win?.isFocused()) win?.flashFrame(true);
  if (prefs.data.notifications === false || !Notification.isSupported()) return;
  const n = new Notification({ title, body: body.length > 180 ? body.slice(0, 179) + '…' : body });
  liveNotifications.add(n);
  n.on('click', () => {
    focusWindow();
    send('hub:select', s.id);
    liveNotifications.delete(n);
  });
  n.on('close', () => liveNotifications.delete(n));
  n.show();
}

function buildMenu() {
  if (!isMac) {
    Menu.setApplicationMenu(null);
    return;
  }
  const menu = Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    {
      label: 'Instance',
      submenu: [
        { label: 'New Instance', accelerator: 'Cmd+Shift+N', registerAccelerator: false, click: () => send('hub:menu', 'new') },
        { label: 'Past Conversations', accelerator: 'Cmd+Shift+H', registerAccelerator: false, click: () => send('hub:menu', 'history') },
        { label: 'Git', accelerator: 'Cmd+Shift+G', registerAccelerator: false, click: () => send('hub:menu', 'git') },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'Cmd+,', registerAccelerator: false, click: () => send('hub:menu', 'settings') },
      ],
    },
    {
      label: 'View',
      submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }, { role: 'toggleDevTools' }],
    },
    { role: 'windowMenu' },
  ]);
  Menu.setApplicationMenu(menu);
}

function registerIpc() {
  ipcMain.handle('hub:info', () => ({
    platform: process.platform,
    home: os.homedir(),
    version: app.getVersion(),
    lastCwd: prefs.data.lastCwd,
    projectsRoot: fullPrefs().projectsRoot,
  }));
  ipcMain.handle('hub:prefs', () => fullPrefs());
  ipcMain.handle('hub:setPrefs', (_e, patch: Partial<Prefs>) => {
    const allowed: (keyof Prefs)[] = ['projectsRoot', 'notifications', 'fontSize', 'restoreMode', 'setupSeen'];
    const clean: Partial<Prefs> = {};
    for (const k of allowed) if (k in patch) (clean as Record<string, unknown>)[k] = patch[k];
    if (typeof clean.fontSize === 'number') clean.fontSize = Math.min(20, Math.max(10, Math.round(clean.fontSize)));
    prefs.set(clean);
    const p = fullPrefs();
    send('hub:prefs', p);
    return p;
  });
  ipcMain.handle('hub:storage', (_e, withSizes?: boolean) => storage.state(!!withSizes));
  ipcMain.handle('hub:setDataDir', async (_e, dir: string) => {
    const target = path.resolve(String(dir));
    storage.setDataDir(target);
    fs.mkdirSync(storage.hubDataDir, { recursive: true });
    prefs.moveTo(path.join(storage.hubDataDir, 'prefs.json'));
    manager.setStoreFile(path.join(storage.hubDataDir, 'sessions.json'));
    writeLocation(target);
    storage.startBackups();
    return storage.state(true);
  });
  ipcMain.handle('hub:moveItem', (_e, key: string) => storage.moveItem(String(key)));
  ipcMain.handle('hub:moveBack', (_e, key: string) => storage.moveBack(String(key)));
  ipcMain.handle('hub:deleteOldCopy', (_e, key: string) => storage.deleteOldCopy(String(key)));
  ipcMain.handle('hub:backupNow', () => {
    storage.backupNow();
    return storage.state(true);
  });
  ipcMain.handle('hub:projects', () => listProjects(fullPrefs().projectsRoot!));
  ipcMain.handle('hub:git', (_e, cwd: string) => gitState(String(cwd)));
  ipcMain.handle('hub:gitInit', (_e, cwd: string) => gitInit(String(cwd)));
  ipcMain.handle('hub:gitCommit', (_e, cwd: string, message: string, files?: string[], identity?: { name: string; email: string }) =>
    gitCommit(String(cwd), String(message ?? ''), Array.isArray(files) ? files.map(String) : undefined, identity),
  );
  ipcMain.handle('hub:gitPush', (_e, cwd: string) => gitPush(String(cwd)));
  ipcMain.handle('hub:gitDiff', (_e, cwd: string, file: string, code: string) => gitDiff(String(cwd), String(file), String(code)));
  ipcMain.handle('hub:readFile', (_e, p: string) => readFileFor(String(p)));
  ipcMain.handle('hub:fileMtime', (_e, p: string) => {
    try {
      return fs.statSync(String(p)).mtimeMs;
    } catch {
      return 0;
    }
  });
  ipcMain.handle('hub:writeFile', async (_e, p: string, content: string, expectedMtime?: number) => {
    const f = path.resolve(String(p));
    let cur = 0;
    try {
      cur = fs.statSync(f).mtimeMs;
    } catch {
      cur = 0;
    }
    if (expectedMtime && cur && Math.abs(cur - expectedMtime) > 1)
      throw new Error('The file changed on disk since you opened it (maybe Claude edited it). Reload it first, or copy your changes.');
    fs.writeFileSync(f, String(content ?? ''), 'utf8');
    return readFileFor(f);
  });
  ipcMain.handle('hub:fileBase', async (_e, id: string, p: string) => {
    const f = path.resolve(String(p));
    const orig = manager.originalOf(String(id), f);
    if (orig !== undefined) return orig ?? '';
    // Not seen in this run: compare with the last commit, if there is one.
    try {
      const dir = path.dirname(f);
      const root = (await git(dir, ['rev-parse', '--show-toplevel'])).trim();
      const rel = path.relative(root, f).split(path.sep).join('/');
      return await git(root, ['show', `HEAD:${rel}`]);
    } catch {
      return null;
    }
  });
  const log = (l: string) => win?.webContents.send('hub:setupLog', l);
  ipcMain.handle('hub:tools', () => tools());
  ipcMain.handle('hub:installTool', (_e, k: string) => installTool(String(k), log));
  ipcMain.handle('hub:github', () => github());
  ipcMain.handle('hub:githubLogin', () => githubLogin(log));
  ipcMain.handle('hub:githubLogout', () => githubLogout());
  ipcMain.handle('hub:githubUseIdentity', () => githubUseIdentity());
  ipcMain.handle('hub:secretScan', (_e, cwd: string) => secretScan(String(cwd)));
  ipcMain.handle('hub:githubPublish', (_e, cwd: string, n: string, v: string, d?: string) =>
    githubPublish(String(cwd), String(n ?? ''), v === 'public' ? 'public' : 'private', d ? String(d) : undefined),
  );
  ipcMain.handle('hub:remoteInfo', (_e, cwd: string) => remoteInfo(String(cwd)));
  ipcMain.handle('hub:setVisibility', (_e, cwd: string, v: string) => setVisibility(String(cwd), v === 'public' ? 'public' : 'private'));
  ipcMain.handle('hub:search', (_e, q: string) => searchTranscripts(String(q ?? '')));
  // Moves a conversation to the Recycle Bin (Trash on Mac), so a mistake can be undone there.
  ipcMain.handle('hub:deleteConversation', async (_e, sid: string) => {
    const id = String(sid ?? '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error('Invalid conversation id.');
    if (manager.conversationRunning(id)) throw new Error('This conversation is open in an instance. Close the instance first.');
    const file = findTranscript(id);
    const parts: string[] = [];
    if (file) {
      parts.push(file);
      const extra = path.join(path.dirname(file), id);
      if (fs.existsSync(extra)) parts.push(extra);
    }
    const hist = path.join(CLAUDE_DIR, 'file-history', id);
    if (fs.existsSync(hist)) parts.push(hist);
    for (const p of parts) {
      try {
        await shell.trashItem(p);
      } catch (e) {
        throw new Error(`Could not move ${p} to the Recycle Bin: ${(e as Error).message}`);
      }
    }
    clearHistoryCache();
    manager.forgetConversation(id);
  });
  ipcMain.handle('hub:usage', () => usage.state());
  ipcMain.handle('hub:google', (_e, refresh?: boolean) => (refresh ? google.refresh() : google.state()));
  ipcMain.handle('hub:googleConnect', (_e, id: string, secret: string, keys: GoogleKey[]) => google.connect(id, secret, Array.isArray(keys) ? keys : [], (l) => send('hub:setupLog', l)));
  ipcMain.handle('hub:googleLogin', (_e, name: string) => google.login(String(name), (l) => send('hub:setupLog', l)));
  ipcMain.handle('hub:googleLogout', (_e, name: string) => google.logout(String(name)));
  ipcMain.handle('hub:googleRemove', (_e, key: GoogleKey) => google.remove(key));
  ipcMain.handle('hub:googleSetSignature', (_e, sig: MailSignature) => google.setSignature(sig ?? { mode: 'gmail', format: 'html', html: '', text: '' }));
  ipcMain.handle('hub:access', (_e, refresh?: boolean) => access.load(!!refresh));
  ipcMain.handle('hub:accessSetAllowed', (_e, ids: string[]) => access.setAllowed(Array.isArray(ids) ? ids : []));
  ipcMain.handle('hub:accessDecide', (_e, id: string, choice: AccessChoice) => access.decide(String(id), choice));
  ipcMain.handle('hub:accessRevoke', (_e, id: string) => access.revoke(String(id)));
  ipcMain.handle('hub:accessForgetPin', (_e, key: string) => access.forgetPin(String(key)));
  ipcMain.handle('hub:accessInstall', (_e, part: 'pwsh' | 'module' | 'poshSsh' | 'rdm') => {
    if (!['pwsh', 'module', 'poshSsh', 'rdm'].includes(part)) throw new Error('Unknown part.');
    return access.install(part, (l) => send('hub:setupLog', l));
  });
  ipcMain.handle('hub:accessOpenInRdm', (_e, id: string) => access.openInRdm(String(id)));
  ipcMain.handle('hub:restoreList', () => manager.restoreList());
  ipcMain.handle('hub:restoreAll', (_e, cols: number, rows: number) => {
    const failed = manager.restoreAll(cols, rows);
    if (failed.length) throw new Error(`Could not reopen: ${failed.join('; ')}`);
  });
  ipcMain.handle('hub:restoreDismiss', () => manager.restoreDismiss());
  ipcMain.handle('hub:list', () => manager.list());
  ipcMain.handle('hub:create', (_e, o: CreateOptions) => {
    const id = manager.create(o);
    prefs.set({ lastCwd: path.resolve(o.cwd) });
    return id;
  });
  ipcMain.handle('hub:resume', (_e, o: ResumeOptions) => manager.resume(o));
  ipcMain.handle('hub:restart', (_e, id: string, cols: number, rows: number) => manager.restart(id, cols, rows));
  ipcMain.handle('hub:kill', (_e, id: string) => manager.kill(id));
  ipcMain.handle('hub:remove', (_e, id: string) => manager.remove(id));
  ipcMain.handle('hub:rename', (_e, id: string, name: string) => manager.rename(id, String(name ?? '')));
  ipcMain.handle('hub:snapshot', (_e, id: string) => manager.snapshot(id));
  ipcMain.on('hub:write', (_e, id: string, data: string) => {
    if (debug) console.log('[in]', id.slice(0, 8), JSON.stringify(data));
    manager.write(id, data);
  });
  ipcMain.on('hub:resize', (_e, id: string, cols: number, rows: number) => manager.resize(id, cols, rows));
  ipcMain.on('hub:selected', (_e, id: string | null) => {
    selectedId = id;
  });
  ipcMain.handle('hub:pickFolder', async (_e, defaultPath?: string, title?: string) => {
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, { title: title || 'Choose the project folder', defaultPath, properties: ['openDirectory', 'createDirectory'] });
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  });
  ipcMain.handle('hub:history', () => listHistory());
  ipcMain.handle('hub:hooks', () => hooksState());
  ipcMain.handle('hub:hooksInstall', () => {
    installHooks();
    prefs.set({ hooksDisabled: false });
    return hooksState();
  });
  ipcMain.handle('hub:hooksUninstall', () => {
    uninstallHooks();
    prefs.set({ hooksDisabled: true });
    return hooksState();
  });
  ipcMain.handle('hub:openFolder', async (_e, p: string) => {
    const err = await shell.openPath(p);
    if (err) throw new Error(err);
  });
  ipcMain.handle('hub:openExternal', async (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) await shell.openExternal(url);
  });
  ipcMain.handle('hub:clipRead', () => clipboard.readText());
  ipcMain.handle('hub:clipWrite', (_e, t: string) => clipboard.writeText(String(t ?? '')));
  ipcMain.on('hub:devtools', () => win?.webContents.toggleDevTools());
}
