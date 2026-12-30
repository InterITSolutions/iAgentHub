import { app } from 'electron';
import { safeStorage } from './keystore';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { WorkerState } from '../shared/types';
import { checkIdentity, keyStoreError, linuxUnit, taskName, unitName, windowsOperation } from './workerPlan';

const run = promisify(execFile);
const windows = process.platform === 'win32';
const system = (file: string) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', file);
const exe = () => windows ? process.execPath : process.env.APPIMAGE || process.execPath;
const userDir = () => app.getPath('userData');
const unitFile = () => path.join(app.getPath('appData'), 'systemd', 'user', unitName);
export const enrollment = () => path.join(userDir(), 'worker.json');
const statusFile = () => path.join(userDir(), 'worker-status.json');

type Registration = {
  identity: string;
  cache: string;
  home: string;
  sealed: string;
  linger: boolean;
  unit?: string;
  registered: boolean;
  login: boolean;
  hidden: boolean;
  /** Set up on a server: the key file takes the place of the key store. */
  vault?: boolean;
};

function read<T>(file: string) {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

function write(file: string, value: unknown) {
  const tmp = file + '.' + process.pid + '.tmp';
  // One left by a crash can have this same name, for example after a restart of a container.
  fs.rmSync(tmp, { force: true });
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, file);
}

async function command(file: string, args: string[], timeout = 20_000) {
  return (await run(file, args, { windowsHide: true, timeout, maxBuffer: 64 * 1024 })).stdout.trim();
}

async function identity() {
  const id = windows
    ? (await command(system('whoami.exe'), ['/user', '/fo', 'csv', '/nh'])).match(/S-1-[\d-]+/)?.[0] ?? ''
    : String(process.getuid?.());
  checkIdentity(process.platform, id);
  return id;
}

function provider() {
  if (!safeStorage.isEncryptionAvailable()) throw new Error(keyStoreError);
  const backend = windows ? 'dpapi' : safeStorage.getSelectedStorageBackend();
  if (backend === 'unknown' || backend === 'basic_text') throw new Error(keyStoreError);
  return backend;
}

async function windowsChange(action: 'install' | 'remove', id: string) {
  // The elevated console belongs to Windows. No redirected input and no credentials in the command.
  const program = windowsOperation(action, exe(), id);
  const encoded = Buffer.from(program, 'utf16le').toString('base64');
  const launch = "$p = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -Wait -PassThru " +
    "-ArgumentList '-NoProfile -EncodedCommand " + encoded + "' -ErrorAction Stop; if (!$p) { exit 1 }; exit $p.ExitCode";
  await command(system('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-Command', launch], 0);
}

const ctl = (...args: string[]) => command('/usr/bin/systemctl', ['--user', ...args]);
const linger = (id: string, enable: boolean) => command('/usr/bin/loginctl', [enable ? 'enable-linger' : 'disable-linger', id], 120_000);

export function installed() {
  return fs.existsSync(enrollment());
}

export function recordStart(error?: string) {
  const old = state(false);
  const lastStart = error ? old.lastStart : Date.now();
  write(statusFile(), { lastStart, error: error ?? old.error });
  try {
    const dir = path.join(userDir(), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'worker.log');
    if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > 256_000) fs.renameSync(file, file + '.1');
    fs.appendFileSync(file, new Date().toISOString() + ' ' + (error || 'Worker ready') + '\n', { mode: 0o600 });
  } catch { /* The status file remains available. */ }
}

export function state(running: boolean): WorkerState {
  let history: Pick<WorkerState, 'lastStart' | 'error'> = {};
  try { history = read(statusFile()); } catch { /* first start */ }
  const supported = !process.env.IAGENTHUB_USER_DATA && !process.env.IAGENTHUB_DATA_DIR && (windows || process.platform === 'linux') && app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE &&
    // An AppImage runs from a new mount each time, so the window could not prove to the worker that it is the same app.
    !process.env.APPIMAGE;
  return { ...history, supported, platform: process.platform, installed: installed(), running };
}

/** Only remove the private Chromium cache allocated during this registration. */
function cachePath(name: string) {
  if (!/^worker-session-[a-f0-9]{32}$/.test(name)) throw new Error('Invalid worker session directory.');
  return path.join(userDir(), name);
}

export function sessionDir() {
  const entry = read<Registration>(enrollment());
  const dir = cachePath(entry.cache);
  if (!entry.registered || !fs.lstatSync(dir).isDirectory()) throw new Error('Worker setup is incomplete.');
  return dir;
}

export async function workerKey() {
  const entry = read<Registration>(enrollment());
  if (!entry.registered || entry.identity !== await identity() || entry.home !== os.homedir())
    throw new Error('The worker must run as the user who installed it, with the same profile.');
  provider();
  try {
    const key = Buffer.from(safeStorage.decryptString(Buffer.from(entry.sealed, 'base64')), 'base64');
    if (key.length === 32) return key;
  } catch { /* no fallback */ }
  throw new Error(keyStoreError);
}

export function protectedWorkerFiles() {
  return [enrollment(), statusFile(), ...(process.platform === 'linux' ? [unitFile()] : [])];
}

/** Says itself what to do. */
class NotAllowed extends Error {}

export async function install(login: boolean, hidden: boolean) {
  if (!state(false).supported || installed()) throw new Error('Use an installed copy without an existing worker.');
  const id = await identity();
  const backend = provider();
  const secret = randomBytes(32).toString('base64');
  const sealed = safeStorage.encryptString(secret);
  if (safeStorage.decryptString(sealed) !== secret) throw new Error(keyStoreError);
  const cache = 'worker-session-' + randomBytes(16).toString('hex');
  const r: Registration = { ...(backend === 'vault' ? { vault: true } : {}), identity: id, cache, home: os.homedir(), sealed: sealed.toString('base64'), linger: false, registered: false, login, hidden };
  if (!windows) {
    for (const bin of ['xvfb-run', 'Xvfb', 'xauth']) {
      if (!fs.existsSync('/usr/bin/' + bin)) throw new Error('Install Xvfb and xauth first.');
    }
    const value = await command('/usr/bin/loginctl', ['show-user', id, '-p', 'Linger', '--value']);
    if (!['yes', 'no'].includes(value)) throw new Error('Cannot determine the current lingering setting.');
    r.unit = linuxUnit(exe(), id, backend);
    if (fs.existsSync(unitFile()) || await ctl('show', unitName, '-p', 'LoadState', '--value').catch((e) => {
      if (e.code === 4 && e.stdout?.trim() === 'not-found') return 'not-found';
      throw e;
    }) !== 'not-found')
      throw new Error('A worker unit already exists. Check it before installing.');
    r.linger = value === 'no';
  }
  fs.writeFileSync(enrollment(), JSON.stringify(r), { flag: 'wx', mode: 0o600 });
  let createdCache = false;
  let registered = false;
  let didLinger = false;
  try {
    fs.mkdirSync(cachePath(cache), { mode: 0o700 });
    createdCache = true;
    if (windows) {
      await windowsChange('install', id);
      registered = true;
    } else {
      fs.mkdirSync(path.dirname(unitFile()), { recursive: true });
      fs.writeFileSync(unitFile(), r.unit!, { flag: 'wx', mode: 0o600 });
      registered = true;
      if (r.linger) {
        // Without polkit, as on many small servers, only root may do this.
        await linger(id, true).catch(() => {
          throw new NotAllowed(`This user may not turn on running without being signed in. Let an administrator run this once, then do the setup again:\n  sudo loginctl enable-linger ${os.userInfo().username}`);
        });
        didLinger = true;
      }
      await ctl('daemon-reload');
      await ctl('enable', unitName);
    }
    write(enrollment(), { ...r, registered: true });
  } catch (e) {
    try {
      if (registered) await removeJob({ ...r, linger: didLinger });
      if (createdCache) fs.rmSync(cachePath(cache), { recursive: true, force: true });
      fs.rmSync(enrollment());
    } catch { throw new Error('Setup was interrupted. Use Remove worker to finish cleanup.'); }
    if (e instanceof NotAllowed) throw e;
    throw new Error('Worker setup failed or was cancelled. Check OS permissions and the task name.');
  }
}

async function removeJob(r: Registration) {
  if (windows) return windowsChange('remove', r.identity);
  if (fs.existsSync(unitFile())) {
    if (fs.readFileSync(unitFile(), 'utf8') !== r.unit) throw new Error('The unit was modified outside iAgentHub. Check it first.');
    await ctl('disable', '--now', unitName);
    fs.rmSync(unitFile());
  }
  await ctl('daemon-reload');
  if (r.linger) await linger(r.identity, false);
}

export async function uninstall() {
  const entry = read<Registration>(enrollment());
  if (entry.identity !== await identity()) throw new Error('Remove the worker as the user who installed it.');
  const cache = cachePath(entry.cache);
  await removeJob(entry);
  fs.rmSync(cache, { recursive: true, force: true, maxRetries: 5 });
  fs.rmSync(statusFile(), { force: true });
  fs.rmSync(enrollment());
  return { login: entry.login, hidden: entry.hidden };
}

/** Whether the service was set up with the key file; asked before any key is opened. */
export function usesVault(): boolean {
  try {
    return process.platform === 'linux' && read<Registration>(enrollment()).vault === true;
  } catch {
    return false;
  }
}

/** Linux only: with new settings of the web access. */
export const restartJob = () => ctl('restart', unitName);
export const stopJob = () => ctl('stop', unitName);

export async function startJob() {
  const id = await identity();
  if (windows) await command(system('schtasks.exe'), ['/Run', '/TN', taskName(id)]);
  else await ctl('start', unitName);
}
