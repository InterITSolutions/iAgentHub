import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The worker and its window talk over a local connection. The key for it is sealed for the user's account, so any
 * program of that account could unseal it; this checks which program is really on the other end and lets only
 * iAgentHub itself in.
 */

const run = (file: string, args: string[], ms = 8000) =>
  new Promise<string>((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: ms, maxBuffer: 1 << 20 }, (e, out) => (e ? reject(e) : resolve(String(out))));
  });

const PS = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/** The process id that owns a TCP socket on 127.0.0.1: the end with this local port (and, for a connection, this remote port). */
async function ownerPid(localPort: number, remotePort?: number): Promise<number | undefined> {
  if (!Number.isInteger(localPort) || localPort <= 0 || localPort > 65535) return undefined;
  if (remotePort !== undefined && !(Number.isInteger(remotePort) && remotePort > 0 && remotePort <= 65535)) return undefined;
  if (process.platform === 'win32') {
    const filter = remotePort === undefined ? `-LocalPort ${localPort} -State Listen` : `-LocalPort ${localPort} -RemotePort ${remotePort} -State Established`;
    const out = await run(PS(), ['-NoProfile', '-NonInteractive', '-Command', `(Get-NetTCPConnection -LocalAddress 127.0.0.1 ${filter} -ErrorAction Stop | Select-Object -First 1).OwningProcess`]);
    const pid = Number(out.trim());
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  }
  if (process.platform === 'linux') {
    const hex = (n: number) => n.toString(16).toUpperCase().padStart(4, '0');
    const want = `0100007F:${hex(localPort)}`;
    const peer = remotePort === undefined ? '00000000:0000' : `0100007F:${hex(remotePort)}`;
    const state = remotePort === undefined ? '0A' : '01';
    let inode = '';
    for (const line of fs.readFileSync('/proc/net/tcp', 'utf8').split('\n').slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f[1] === want && f[2] === peer && f[3] === state) {
        inode = f[9];
        break;
      }
    }
    if (!inode || inode === '0') return undefined;
    const target = `socket:[${inode}]`;
    for (const d of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(d)) continue;
      let fds: string[];
      try {
        fds = fs.readdirSync(`/proc/${d}/fd`);
      } catch {
        continue;
      }
      for (const fd of fds) {
        try {
          if (fs.readlinkSync(`/proc/${d}/fd/${fd}`) === target) return Number(d);
        } catch {
          /* closed meanwhile */
        }
      }
    }
  }
  return undefined;
}

/** The program file of a process, or undefined. */
async function programOf(pid: number): Promise<string | undefined> {
  if (process.platform === 'win32') {
    const out = await run(PS(), ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).Path`]);
    return out.trim() || undefined;
  }
  if (process.platform === 'linux') return `/proc/${pid}/exe`;
  return undefined;
}

const hashes = new Map<string, string>();
function hashOf(file: string): string {
  const st = fs.statSync(file);
  const key = `${file}|${st.size}|${st.mtimeMs}`;
  const known = hashes.get(key);
  if (known) return known;
  const h = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  hashes.set(key, h);
  return h;
}

/** Whether a program file is this same iAgentHub: the same file, or a file with exactly the same content (an AppImage runs from its own mount). */
export function sameProgram(file: string, own = process.execPath): boolean {
  try {
    if (process.platform === 'win32') {
      if (path.resolve(file).toLowerCase() === path.resolve(own).toLowerCase()) return true;
    } else if (process.platform === 'linux' && fs.realpathSync(file) === fs.realpathSync(own)) return true;
    return hashOf(file) === hashOf(own);
  } catch {
    return false;
  }
}

/**
 * Whether the other end of a local connection is iAgentHub. `localPort`/`remotePort` are this end's ports.
 * When it can not be told, the answer is no: the window then can not attach, and says so.
 */
export async function peerIsIAgentHub(localPort: number, remotePort: number): Promise<boolean> {
  try {
    const pid = await ownerPid(remotePort, localPort);
    if (!pid) return false;
    const file = await programOf(pid);
    return !!file && sameProgram(file);
  } catch {
    return false;
  }
}

/** Whether the program that listens on this local port is iAgentHub (the window checks the worker before it trusts it). */
export async function listenerIsIAgentHub(port: number): Promise<boolean> {
  try {
    const pid = await ownerPid(port);
    if (!pid) return false;
    const file = await programOf(pid);
    return !!file && sameProgram(file);
  } catch {
    return false;
  }
}

/** The checks the worker connection uses; tests without real sockets put stand-ins here. */
export const peerCheck = { peer: peerIsIAgentHub, listener: listenerIsIAgentHub };
