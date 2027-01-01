import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { outgoing } from './outgoing';
import { remoteHop } from './teamRules';
import crypto from 'node:crypto';
import dns from 'node:dns';
import net from 'node:net';
import { shell } from 'electron';
import { safeStorage } from './keystore';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AccessAccount, AccessRule, AccessRulePreview, AccessRuleRow, AccessRuleState, AccessChoice, AccessEntry, AccessMode, AccessSource, AccessGrant, AccessLogItem, AccessMaintSnapshot, AccessPart, AccessPin, AccessRequest, AccessRoAccount, AccessRoPlan, AccessState, AccessTimeGrant, AgentKind } from '../shared/types';
import { DvlsSession, type HelperResult } from './dvlsSession';
import { applyRules, cleanRule, type RuleHit, EVERY } from './accessRules';
import { AGENT_KINDS, AGENT_NAME, asAgent, knownAgents } from '../shared/agents';
import { isMailSend } from './google';
import { isNetworkPath } from './media';
import { findOwnPwsh, installOwnPwsh, pwshTooOld } from './ownPwsh';
import { apiReadOnlyReason, readOnlyReason } from './readonly';
import {
  agentSudo,
  sudoLeak,
  RO_DEFAULT_USER,
  RO_ERROR,
  RO_OK,
  RO_PROBE,
  TEAM_PROBE,
  TEAM_WIN_PROBE,
  teamProbe,
  RO_VERIFY,
  WIN_PROBE,
  WIN_VERIFY,
  cleanRoUser,
  cleanWinUser,
  esxiCreateScript,
  esxiRemoveScript,
  linuxCreateScript,
  linuxRemoveScript,
  makeRoKey,
  makeWinPassword,
  parseProbe,
  parseWinProbe,
  parsePveToken,
  pveTokenRemoveScript,
  pveTokenScript,
  verifyOk,
  winCreateScript,
  winRemoveScript,
  winVerifyOk,
  type RoKey,
} from './rokey';
import HELPER from './rdm-helper.ps1';

const isWin = process.platform === 'win32';
/** Where iAgentHub keeps its own PowerShell on a Mac or Linux; set when the app starts. */
let ownPwshDir = '';
const MODULES = { module: 'Devolutions.PowerShell', poshSsh: 'Posh-SSH', winRm: 'PSWSMan' } as const;
/** Longest command the approval window shows. A longer one is refused, so an approval never covers text the user could not read. */
const MAX_DETAIL = 64_000;
/** How long a request from Claude waits for the user before it answers "still waiting". */
const WAIT_MS = 100_000;
const DURATIONS: Record<Exclude<AccessChoice, 'deny' | 'once'>, number> = { '30m': 30 * 60_000, '2h': 2 * 3600_000, '8h': 8 * 3600_000 };

export type AccessReply = { status: number; text: string };
/** The VM of a server that a workflow Snapshot step works on; kept as the result of the step that made the snapshot. */
export type WorkflowSnapTarget = { server: string; pve: string; pveId: string; node: string; type: 'qemu' | 'lxc'; vmid: number; vm: string; agent: AgentKind };

type Waiter = (r: 'allow' | 'deny' | 'timeout') => void;
type Pending = AccessRequest & { waiters: Waiter[]; match: string };
type Saved = {
  allowed?: string[];
  agents?: Record<string, AgentKind[]>;
  /** What each ticked server runs without asking. Missing: ask (nothing). */
  modes?: Record<string, AccessMode>;
  pins?: Record<string, { fp: string; keyName?: string; at: number }>;
  /** Agents that may ask for a server that is not ticked; the user is asked to allow it. Missing: the agents that have a ticked server. */
  askUnlisted?: AgentKind[];
  /**
   * Optional: the servers come from a Devolutions Server instead of Remote Desktop Manager on this computer. Only its
   * address is kept: the user signs in in the browser. Missing: Remote Desktop Manager, as always.
   */
  source?: { kind: 'dvls'; url: string };
  /** The servers came from a Devolutions Hub, which is no longer supported; said until the user chooses again. */
  hubGone?: boolean;
  /** The names of ticked servers as last read, only to show them when the list can not be read. */
  known?: Record<string, { name: string; group: string }>;
  /**
   * Read-only accounts iAgentHub made, by server. The private key and the Proxmox token secret are sealed with the
   * system key store and this file is never synced. Another computer of the user gets them only when that is turned on
   * for it in Settings → Devices (roGive, over the encrypted connection), and seals them with its own key store (roTake).
   */
  ro?: Record<string, SavedRo>;
  /** The name a new read-only account gets unless another is entered. */
  roUser?: string;
  /** A random name for this computer's key and token on servers (no computer or user name goes there). */
  roTag?: string;
  /** Rules for whole folders: read with the account marked read-only there. Kept on this computer only. */
  rules?: AccessRule[];
  /** Times the user approved ahead for changes (night updates). Kept on this computer only, like every approval. */
  timeGrants?: AccessTimeGrant[];
};

/** The longest time that can be approved ahead, and how far ahead. */
const TIME_GRANT_MAX_MIN = 8 * 60;
const TIME_GRANT_AHEAD_MS = 14 * 24 * 3600_000;

const hhmm = (t: number) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const dayAt = (t: number) => new Date(t).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** key: the sealed private key, or on Windows the sealed password. Windows also keeps the computer name and the user's id. */
type SavedRo = { user: string; system: 'linux' | 'esxi' | 'windows'; key: string; body: string; fp: string; token?: { id: string; secret: string }; domain?: string; sid?: string; at: number; /** Made on another computer, which gave it to this one. */ from?: { id: string; name: string } };
/** A read-only account on its way to another computer of the user; only ever inside the encrypted connection. */
export type RoGift = { id: string; user: string; system: SavedRo['system']; secret: string; body: string; fp: string; at: number; domain?: string; sid?: string; token?: { id: string; secret: string }; locked?: boolean };
export type RoWanted = { id: string; host?: string; port?: number; win?: boolean };
/** What a chat of a team that works on its own may use. */
export type TeamScope = { name: string; servers: string[] };
type RoDraft = Omit<AccessRoPlan, 'plan'> & { /** To remove: the account that was shown. */ fp?: string; key?: RoKey; secret?: string; computer?: string; tokenName: string; at: number };
type RoAs = { roUser: string; roKey: string } | { roUser: string; roPass: string; roDomain: string } | { token: string } | { roCred: string; roCredName: string; roCredGroup: string; roCredTags: string; roName: string; roGroup: string };
type Kind = 'ssh' | 'api' | 'ps';

/** A Windows server: PowerShell over WinRM instead of SSH. Remote Desktop Manager keeps them as remote desktop or PowerShell entries. */
export function isWinEntry(e: { type: string }): boolean {
  return /^RDP|PowerShell|WinRM/i.test(String(e.type ?? ''));
}
/** So many servers of folder rules are named in one list; more are counted by folder. */
const LIST_MAX = 60;
const LIST_AGE_MS = 10 * 60_000;
/** A list that could not be read is tried again with the next request after this long. */
const AGAIN_MS = 20_000;
const ruleName = (r: AccessRule) => `${r.vaultName ? r.vaultName + ': ' : ''}${r.vault === EVERY ? 'All vaults' : r.folder || 'All folders'}`;
/** How long a shown plan can still be run. */
const RO_DRAFT_MS = 15 * 60_000;

/** The address of a Devolutions Server: https (http only on this computer), without user, query or anchor. */
export function cleanSourceUrl(raw: unknown): string {
  let u: URL;
  try {
    u = new URL(String(raw ?? '').trim());
  } catch {
    throw new Error('Enter the address, for example https://dvls.example.com.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('The address has to start with https://.');
  if (u.username || u.password) throw new Error('Leave the user name out of the address.');
  return (u.origin + u.pathname).replace(/\/+$/, '');
}

const cleanAgents = knownAgents;

/** "host:22"; an IPv6 address in brackets, so its port can be told from it. */
const withPort = (host: string, port: number) => `${/^[^[].*:.*:/.test(host) ? `[${host}]` : host}:${port}`;

/** Names with numbers in natural order (Folder 5 before Folder 49); one collator, as a list can be thousands long. */
const byName = new Intl.Collator(undefined, { numeric: true }).compare;

type Found = { entry: AccessEntry; unlisted: boolean };
/**
 * Tests only (a test list of servers, never in a packaged app): answers in place of the helper, so a test runs nothing
 * on a server. It says which account a command would have run as.
 */
function fakeAnswer(input: Record<string, unknown>): HelperResult {
  const cmd = String(input.command ?? '');
  const arg = (n: string) => cmd.match(new RegExp(`^${n}='([^']*)'`, 'm'))?.[1] ?? '';
  let output = `test output for ${String(input.command ?? input.path ?? '')}${input.roCred ? ` with the account ${String(input.roCredName)}` : input.roUser ? ` as ${String(input.roUser)}` : input.token ? ' with the read-only token' : ''}`;
  if (cmd === TEAM_PROBE || cmd === TEAM_WIN_PROBE) output = (JSON.parse(process.env.IAGENTHUB_TEST_SYSTEMS ?? '{}') as Record<string, string>)[String(input.id ?? '')] ?? (cmd === TEAM_PROBE ? 'Linux\nCHECKED' : 'WINDOWS\nCHECKED');
  else if (cmd === RO_PROBE) output = process.env.IAGENTHUB_TEST_RO_PROBE ?? 'Linux\n0\n/usr/sbin/pveum';
  else if (cmd === RO_VERIFY) output = process.env.IAGENTHUB_TEST_RO_VERIFY ?? `${String(input.roUser)}\n1001`;
  else if (cmd === WIN_PROBE) output = process.env.IAGENTHUB_TEST_WIN_PROBE ?? 'WINDOWS\nTESTSRV\n3\nTrue\nMicrosoft Windows Server 2022 Standard\nTrue';
  else if (cmd === WIN_VERIFY) output = process.env.IAGENTHUB_TEST_WIN_VERIFY ?? `${String(input.roDomain)}\\${String(input.roUser)}\nS-1-5-21-1-2-3-1001\nFalse`;
  else if (cmd.includes('pveum user token add')) output = JSON.stringify({ 'full-tokenid': `${arg('U')}!${arg('T')}`, value: crypto.randomUUID() });
  else if (cmd.includes(RO_OK)) output = process.env.IAGENTHUB_TEST_RO_FAIL && (cmd.includes('useradd') || cmd.includes('New-LocalUser')) ? `${RO_ERROR}: ${process.env.IAGENTHUB_TEST_RO_FAIL}` : RO_OK;
  // A test Proxmox: IAGENTHUB_TEST_PVE='{"/cluster/resources?type=vm":[...]}' answers those reading calls.
  if (input.action === 'api' && process.env.IAGENTHUB_TEST_PVE) {
    const pve = JSON.parse(process.env.IAGENTHUB_TEST_PVE) as Record<string, unknown>;
    const p = String(input.path ?? '');
    if (String(input.method ?? 'GET') === 'GET') {
      // A task iAgentHub started ends at once with OK.
      if (/^\/nodes\/[^/]+\/tasks\/UPID:[^/]+\/status$/.test(p)) return { ok: true, output: '{"data":{"status":"stopped","exitstatus":"OK"}}', status: 200 };
      return pve[p] === undefined ? { ok: true, output: '{"data":null}', status: 500 } : { ok: true, output: JSON.stringify({ data: pve[p] }), status: 200 };
    }
    // A change starts a task.
    return { ok: true, output: '{"data":"UPID:n1:test"}', status: 200 };
  }
  return { ok: true, output, exitStatus: 0, status: 200 };
}

/** Finds PowerShell 7. The Devolutions module needs it. */
export function findPwsh(): string | null {
  // iAgentHub's own copy first: another one on the computer may be too old for the module.
  const own = !isWin && ownPwshDir ? findOwnPwsh(ownPwshDir) : null;
  if (own) return own;
  const names = isWin ? ['pwsh.exe'] : ['pwsh'];
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  if (isWin) {
    dirs.push(path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7'));
    dirs.push(path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Microsoft', 'WindowsApps'));
  } else dirs.push('/usr/local/bin', '/opt/homebrew/bin');
  for (const d of dirs)
    for (const n of names) {
      const f = path.join(d, n);
      try {
        // lstat, because the Microsoft Store copy is an app alias that existsSync does not see.
        fs.lstatSync(f);
        return f;
      } catch {
        /* skip */
      }
    }
  return null;
}

/** Remote Desktop Manager itself, in its usual install folders. */
function rdmInstalled(): boolean | null {
  if (process.platform === 'darwin')
    return ['/Applications', path.join(os.homedir(), 'Applications')].some((d) => {
      try {
        return fs.readdirSync(d).some((n) => /^Remote Desktop Manager.*\.app$/i.test(n));
      } catch {
        return false;
      }
    });
  if (!isWin) return null;
  const dirs = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')].filter(Boolean) as string[];
  return dirs.some((d) => {
    try {
      return fs.existsSync(path.join(d, 'Devolutions', 'Remote Desktop Manager'));
    } catch {
      return false;
    }
  });
}

function short(s: string, n = 300): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function remaining(until: number): string {
  const m = Math.max(1, Math.round((until - Date.now()) / 60_000));
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}

/**
 * Lets Claude use servers stored in Remote Desktop Manager without seeing their passwords.
 * The user picks which entries may be asked for, and approves each instance for a limited time.
 * The helper script takes the credentials from RDM and hands them to the connection; only output comes back.
 */
export class AccessManager extends EventEmitter {
  private file: string;
  private logFile: string;
  private helperFile: string;
  private saved: Saved = {};
  private entries: AccessEntry[] | null = null;
  private grants: AccessGrant[] = [];
  private pending: Pending[] = [];
  private denied = new Map<string, number>();
  private log: AccessLogItem[] = [];
  private probe: { module: boolean; poshSsh: boolean; winRm?: boolean; pwshOld?: string; dataSource: string; error?: string } = { module: false, poshSsh: false, dataSource: '' };
  private probed = false;
  /** A credential entry was changed since the list was read. */
  private stale = false;
  private listAt = 0;

  constructor(dir: string, appDir: string) {
    super();
    this.file = path.join(dir, 'access.json');
    this.logFile = path.join(dir, 'access-log.jsonl');
    this.helperFile = path.join(appDir, 'access-helper.ps1');
    ownPwshDir = path.join(appDir, 'powershell');
    try {
      this.saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Saved;
    } catch {
      this.saved = {};
    }
    // Earlier versions kept a key or a password for a Devolutions Server or Hub: it is removed from this computer.
    const old = this.saved.source as { kind: string; url: string } | undefined;
    if (old && (old.kind !== 'dvls' || Object.keys(old).length > 2)) {
      if (old.kind === 'dvls') this.saved.source = { kind: 'dvls', url: old.url };
      else {
        delete this.saved.source;
        this.saved.hubGone = true;
      }
      this.save();
    }
    try {
      const lines = fs.readFileSync(this.logFile, 'utf8').trim().split('\n').slice(-300);
      this.log = lines.map((l) => JSON.parse(l) as AccessLogItem).reverse();
    } catch {
      this.log = [];
    }
    setInterval(() => this.expire(), 30_000).unref();
  }

  /** What a newly ticked server is for (Settings → Server access, the choice above the list). */
  defaultAgents: () => AgentKind[] = () => ['claude'];
  /** The agent of an instance, to end its approvals when a server is no longer for that agent. */
  agentOf: (hubId: string) => AgentKind | undefined = () => undefined;
  /** The scheduled task that started an instance, if one did. */
  scheduleOf: (hubId: string) => string | undefined = () => undefined;
  /** A scheduled task's name, for the log. */
  scheduleName: (id: string) => string | undefined = () => undefined;

  // ---------- times approved ahead (night updates) ----------

  /**
   * Approves a time ahead for changes: from date and time (local), for minutes, on these ticked servers, for one
   * scheduled task's instances or, without a task, for any instance of the agent.
   */
  addTimeGrant(g: { entryIds: string[]; date: string; time: string; minutes: number; agent: AgentKind; scheduleId?: string; snapshots?: AccessMaintSnapshot[]; keep?: boolean; noSnapshots?: boolean }): AccessState {
    const allowed = new Set(this.saved.allowed ?? []);
    const ids = [...new Set((g.entryIds ?? []).map(String))].filter((id) => allowed.has(id));
    if (!ids.length) throw new Error('Pick at least one ticked server.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(g.date)) || !/^\d{1,2}:\d{2}$/.test(String(g.time))) throw new Error('Pick the day and the time.');
    const [h, m] = String(g.time).split(':').map(Number);
    const start = new Date(`${g.date}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`).getTime();
    const minutes = Math.round(Number(g.minutes));
    if (!Number.isFinite(start)) throw new Error('Pick the day and the time.');
    if (!(minutes >= 15 && minutes <= TIME_GRANT_MAX_MIN)) throw new Error('Choose between 15 minutes and 8 hours.');
    const end = start + minutes * 60_000;
    if (end <= Date.now()) throw new Error('That time is already over.');
    if (start > Date.now() + TIME_GRANT_AHEAD_MS) throw new Error('Approve at most two weeks ahead.');
    const agent: AgentKind = asAgent(g.agent);
    for (const id of ids) if (!this.agentsFor(id).includes(agent)) throw new Error(`${this.entries?.find((e) => e.id === id)?.name ?? id} is not for ${AGENT_NAME[agent]}.`);
    const scheduleId = g.scheduleId ? String(g.scheduleId) : undefined;
    const scheduleName = scheduleId ? this.scheduleName(scheduleId) : undefined;
    if (scheduleId && !scheduleName) throw new Error('That scheduled task no longer exists.');
    // Snapshots come only from VMs iAgentHub found and checked itself (grantSnapshots in main), never from the renderer.
    const snapshots = (g.snapshots ?? []).filter((x) => ids.includes(x.serverId));
    const noSnapshot = ids.filter((id) => !snapshots.some((x) => x.serverId === id)).map((id) => this.entries?.find((e) => e.id === id)?.name ?? id);
    const d = new Date(start);
    const p2 = (n: number) => String(n).padStart(2, '0');
    const t: AccessTimeGrant = {
      id: crypto.randomUUID(),
      entryIds: ids,
      start,
      end,
      agent,
      ...(scheduleId ? { scheduleId, scheduleName } : {}),
      ...(snapshots.length ? { snapshots, snapName: `iagenthub-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}` } : {}),
      ...(noSnapshot.length ? { noSnapshot } : {}),
      ...(g.keep ? { keep: true } : {}),
      ...(g.noSnapshots && snapshots.length ? { snapOff: true } : {}),
      at: Date.now(),
    };
    (this.saved.timeGrants ??= []).push(t);
    this.save();
    const names = ids.map((id) => this.entries?.find((e) => e.id === id)?.name ?? id).join(', ');
    this.addLog({
      instance: 'You',
      entryName: names,
      kind: 'access',
      detail: `Changes approved ${dayAt(start)} to ${hhmm(end)} for ${scheduleName ? `the scheduled task ${scheduleName}` : `any ${AGENT_NAME[agent]} instance`}${snapshots.length ? `, ${t.snapOff ? 'snapshots off' : `snapshots of ${snapshots.map((x) => `VM ${x.vmid} on ${x.pveName}`).join(', ')}`}` : ''}`,
      result: 'approved',
    });
    this.changed();
    return this.state();
  }

  /** Snapshots on or off for one approved time (on by default). Turning them off does not touch snapshots already made. */
  setTimeGrantSnapshots(id: string, on: boolean): AccessState {
    const t = (this.saved.timeGrants ?? []).find((x) => x.id === id);
    if (t && t.snapshots?.length && !!t.snapOff === on) {
      if (on) delete t.snapOff;
      else t.snapOff = true;
      this.save();
      const names = t.entryIds.map((x) => this.entries?.find((e) => e.id === x)?.name ?? x).join(', ');
      this.addLog({ instance: 'You', entryName: names, kind: 'access', detail: `Snapshots ${on ? 'on' : 'off'} for the approved time ${dayAt(t.start)} to ${hhmm(t.end)}`, result: 'approved' });
    }
    this.changed();
    return this.state();
  }

  /**
   * The servers an agent names for a maintenance time: only ticked servers on its own list (a time for changes is never
   * asked for a server the user did not tick for it).
   */
  async maintenanceTargets(names: string[], agent: AgentKind): Promise<{ ids: string[]; names: string[] } | { error: string }> {
    if (!this.entries) await this.load();
    const ids: string[] = [];
    for (const n of names) {
      let f = this.findEntry(String(n), agent, true);
      // Only to say why it is not taken.
      if ('error' in f || f.unlisted) f = this.findEntry(String(n), agent);
      if ('error' in f) return { error: f.error };
      if (!f.unlisted && !(this.saved.allowed ?? []).includes(f.entry.id)) return { error: `"${f.entry.name}" is only in a folder rule, which is for reading. A time for changes is only for servers the user ticked.` };
      if (f.unlisted) return { error: `"${f.entry.name}" is not on your list. A time for changes is only for servers the user ticked for you.` };
      if (!ids.includes(f.entry.id)) ids.push(f.entry.id);
    }
    if (!ids.length) return { error: 'Name at least one server from /access/list in "servers".' };
    return { ids, names: ids.map((id) => this.entries?.find((e) => e.id === id)?.name ?? id) };
  }

  /**
   * The VMs to snapshot before a maintenance: each named server's VM on a Proxmox host on the agent's list, checked by
   * iAgentHub itself with reading calls (by the VM's address, or by its name when the address can not be read).
   */
  async maintenanceSnapshots(reqs: unknown, serverIds: string[], agent: AgentKind): Promise<{ list: AccessMaintSnapshot[] } | { error: string }> {
    if (reqs === undefined || reqs === null) return { list: [] };
    if (!Array.isArray(reqs)) return { error: '"snapshots" is a list: [{"server":"name","pve":"its Proxmox host from the list","vmid":105}].' };
    const list: AccessMaintSnapshot[] = [];
    const vmsOf = new Map<string, { vmid: number; node: string; type: string; name: string }[]>();
    for (const r of reqs.slice(0, 100)) {
      const o = (r ?? {}) as { server?: unknown; pve?: unknown; vmid?: unknown };
      const sf = this.findEntry(String(o.server ?? ''), agent, true);
      if ('error' in sf) return { error: `snapshots: ${sf.error}` };
      const server = sf.entry;
      if (!serverIds.includes(server.id)) return { error: `snapshots: ${server.name} is not one of "servers".` };
      if (list.some((x) => x.serverId === server.id)) return { error: `snapshots: ${server.name} is there twice.` };
      const pf = this.findEntry(String(o.pve ?? ''), agent, true);
      if ('error' in pf) return { error: `snapshots: ${pf.error}` };
      const pve = pf.entry;
      if (pf.unlisted) return { error: `snapshots: "${pve.name}" is not on your list.` };
      if (pve.type !== 'WebBrowser') return { error: `snapshots: ${pve.name} is not the web entry of a Proxmox host; name the one with port 8006.` };
      const vmid = Number(o.vmid);
      if (!Number.isInteger(vmid) || vmid < 100 || vmid > 999_999_999) return { error: `snapshots: "vmid" of ${server.name} is its VM's number on Proxmox, for example 105.` };
      let vms = vmsOf.get(pve.id);
      if (!vms) {
        const j = await this.pveGet(pve, '/cluster/resources?type=vm');
        if (!Array.isArray(j)) return { error: `snapshots: ${pve.name} did not list its VMs${j && typeof j === 'object' && 'error' in j ? `: ${(j as { error: string }).error}` : ''}.` };
        vms = j
          .map((v) => v as { vmid?: unknown; node?: unknown; type?: unknown; name?: unknown; template?: unknown })
          .filter((v) => (v.type === 'qemu' || v.type === 'lxc') && !v.template)
          .map((v) => ({ vmid: Number(v.vmid), node: String(v.node ?? ''), type: String(v.type), name: String(v.name ?? '') }));
        vmsOf.set(pve.id, vms);
      }
      const vm = vms.find((v) => v.vmid === vmid);
      if (!vm || !/^[A-Za-z0-9.-]+$/.test(vm.node)) return { error: `snapshots: ${pve.name} has no VM ${vmid}.` };
      const [want, have] = await Promise.all([addressesOf(server.host), this.vmAddresses(pve, vm)]);
      let match: AccessMaintSnapshot['match'] | null = null;
      if (have.length && want.some((a) => have.includes(a))) match = 'address';
      else if (have.length && want.length)
        return { error: `snapshots: VM ${vmid} (${vm.name}) on ${pve.name} has the address ${have.slice(0, 3).join(', ')}, ${server.name} has ${want.slice(0, 3).join(', ')}. That is not its VM.` };
      else if (namesMatch(server.name, vm.name) || namesMatch(server.host ?? '', vm.name)) match = 'name';
      if (!match) return { error: `snapshots: iAgentHub could not tell that VM ${vmid} (${vm.name}) on ${pve.name} is ${server.name}: neither its address nor its name match.` };
      list.push({ serverId: server.id, serverName: server.name, pveId: pve.id, pveName: pve.name, node: vm.node, type: vm.type as 'qemu' | 'lxc', vmid, vmName: vm.name, match });
    }
    return { list };
  }

  /**
   * The VMs to snapshot in a time for changes: the ones the agent named (checked as above), and for every other server
   * the VM iAgentHub finds itself on the Proxmox hosts on the agent's list: by its address, or, when no address can be
   * read, by exactly the same name. A server that is not found gets no snapshot (the user sees which).
   */
  async grantSnapshots(given: unknown, serverIds: string[], agent: AgentKind): Promise<{ list: AccessMaintSnapshot[] } | { error: string }> {
    if (!this.entries) await this.load();
    const sn = await this.maintenanceSnapshots(given, serverIds, agent);
    if ('error' in sn) return sn;
    const list = [...sn.list];
    const allowed = new Set(this.saved.allowed ?? []);
    const rest = serverIds.filter((id) => allowed.has(id) && !list.some((x) => x.serverId === id));
    if (!rest.length) return { list };
    // Only entries that are Proxmox hosts for sure (port 8006, or a read-only token there): the account of a web entry
    // is never sent to any other site.
    const hosts = (this.entries ?? []).filter(
      (e) => e.type === 'WebBrowser' && allowed.has(e.id) && this.agentsFor(e.id).includes(agent) && (e.port === 8006 || /:8006(\/|$)/.test(e.url ?? '') || !!this.saved.ro?.[e.id]?.token),
    );
    type Vm = { vmid: number; node: string; type: 'qemu' | 'lxc'; name: string; running: boolean };
    const vmsOf = new Map<string, Vm[]>();
    const addrs = new Map<string, string[]>();
    let budget = 120; // address readings in all, so a big cluster does not take minutes
    const addrOf = async (pve: AccessEntry, v: Vm): Promise<string[] | null> => {
      const k = `${pve.id}|${v.vmid}`;
      if (addrs.has(k)) return addrs.get(k)!;
      if (budget <= 0) return null;
      budget--;
      const a = await this.vmAddresses(pve, v);
      addrs.set(k, a);
      return a;
    };
    const seen = new Set<string>(); // a cluster reached through two hosts lists the same VMs twice
    for (const pve of hosts) {
      let vms = vmsOf.get(pve.id);
      if (!vms) {
        const j = await this.pveGet(pve, '/cluster/resources?type=vm');
        if (!Array.isArray(j)) continue;
        vms = j
          .map((v) => v as { vmid?: unknown; node?: unknown; type?: unknown; name?: unknown; template?: unknown; status?: unknown })
          .filter((v) => (v.type === 'qemu' || v.type === 'lxc') && !v.template && /^[A-Za-z0-9.-]+$/.test(String(v.node ?? '')))
          .map((v) => ({ vmid: Number(v.vmid), node: String(v.node), type: v.type as 'qemu' | 'lxc', name: String(v.name ?? ''), running: v.status === 'running' }))
          .filter((v) => !seen.has(`${v.node}|${v.vmid}`));
        for (const v of vms) seen.add(`${v.node}|${v.vmid}`);
        vmsOf.set(pve.id, vms);
      }
      for (const id of rest) {
        if (list.some((x) => x.serverId === id)) continue;
        const server = this.entries?.find((e) => e.id === id);
        if (!server) continue;
        const want = await addressesOf(server.host);
        const named = vms.filter((v) => namesMatch(server.name, v.name) || namesMatch(server.host ?? '', v.name));
        let hit: { v: Vm; match: 'address' | 'name' } | undefined;
        for (const v of named) {
          const have = await addrOf(pve, v);
          if (have?.length && want.some((a) => have.includes(a))) {
            hit = { v, match: 'address' };
            break;
          }
          if ((!have?.length || !want.length) && (sameName(server.name, v.name) || sameName(server.host ?? '', v.name))) hit ??= { v, match: 'name' };
        }
        // No VM by that name: look for its address among the running VMs.
        if (!hit && want.length)
          for (const v of vms.filter((x) => x.running && !named.includes(x))) {
            const have = await addrOf(pve, v);
            if (have === null) break;
            if (want.some((a) => have.includes(a))) {
              hit = { v, match: 'address' };
              break;
            }
          }
        if (hit) list.push({ serverId: id, serverName: server.name, pveId: pve.id, pveName: pve.name, node: hit.v.node, type: hit.v.type, vmid: hit.v.vmid, vmName: hit.v.name, match: hit.match });
      }
    }
    return { list };
  }

  /** One reading call of a Proxmox API by iAgentHub itself (with the read-only token when there is one): its data, or why not. */
  private async pveGet(e: AccessEntry, apiPath: string): Promise<unknown> {
    const ro = this.roFor(e.id, 'api');
    const res = await this.call(e, 'api', { method: 'GET', path: apiPath, timeout: 30 }, ro && ro !== 'locked' ? ro : null);
    const status = Number(res.status ?? 0);
    this.addLog({ instance: 'iAgentHub (checking a maintenance plan)', entryName: e.name, kind: 'api', detail: `GET ${apiPath}`, result: res.ok && status < 400 ? 'ok' : 'error', note: res.ok ? `HTTP ${status}` : res.error });
    this.changed();
    if (!res.ok) return { error: res.error ?? 'no answer' };
    if (status >= 400) return { error: `HTTP ${status}` };
    try {
      return (JSON.parse(String(res.output ?? '')) as { data?: unknown }).data ?? null;
    } catch {
      return { error: 'its answer was not JSON' };
    }
  }

  /** The addresses a VM reports: the guest agent (qemu) or its interfaces (lxc), else the addresses in its config. */
  private async vmAddresses(e: AccessEntry, vm: { vmid: number; node: string; type: string }): Promise<string[]> {
    const out = new Set<string>();
    const add = (a: unknown) => {
      const ip = String(a ?? '').split('/')[0].trim();
      if (net.isIP(ip) && !/^(127\.|::1$|fe80:)/i.test(ip)) out.add(ip.toLowerCase());
    };
    const base = `/nodes/${vm.node}/${vm.type}/${vm.vmid}`;
    if (vm.type === 'lxc') {
      const j = await this.pveGet(e, `${base}/interfaces`);
      if (Array.isArray(j)) for (const i of j as { inet?: unknown; inet6?: unknown }[]) (add(i.inet), add(i.inet6));
    } else {
      const j = (await this.pveGet(e, `${base}/agent/network-get-interfaces`)) as { result?: { 'ip-addresses'?: { 'ip-address'?: unknown }[] }[] } | null;
      for (const i of Array.isArray(j?.result) ? j!.result : []) for (const a of i['ip-addresses'] ?? []) add(a['ip-address']);
    }
    if (!out.size) {
      const c = await this.pveGet(e, `${base}/config`);
      if (c && typeof c === 'object' && !('error' in c))
        for (const [k, v] of Object.entries(c as Record<string, unknown>)) if (/^(net|ipconfig)\d+$/.test(k)) for (const m of String(v).matchAll(/\bip6?=([0-9a-fA-F.:]+)/g)) add(m[1]);
    }
    return [...out];
  }

  /**
   * A Proxmox API call a maintenance task may make in its time without asking: on a host whose VM it maintains, and only
   * for that VM: make a snapshot named iagenthub-…, roll back to or remove such a snapshot, or start the VM.
   */
  private snapshotGrantFor(hubId: string, entryId: string, agent: AgentKind, method?: string, apiPath?: string, body?: string): { grant: AccessTimeGrant; what: string } | undefined {
    let p = String(apiPath ?? '');
    if (!p.startsWith('/')) p = '/' + p;
    p = p.replace(/^\/api2\/json/, '');
    if (/[?#%\\]|\.\.|\/\//.test(p)) return undefined;
    const m = /^\/nodes\/([A-Za-z0-9.-]+)\/(qemu|lxc)\/(\d+)\/(snapshot|snapshot\/([A-Za-z][A-Za-z0-9_-]*)|snapshot\/([A-Za-z][A-Za-z0-9_-]*)\/rollback|status\/start)$/.exec(p);
    if (!m) return undefined;
    const [, node, type, id, action, delName, backName] = m;
    const verb = String(method ?? 'GET').toUpperCase();
    let fields: Record<string, string> = {};
    const raw = String(body ?? '').trim();
    if (raw) {
      try {
        const o = raw.startsWith('{') ? (JSON.parse(raw) as Record<string, unknown>) : Object.fromEntries(new URLSearchParams(raw));
        if (!o || typeof o !== 'object' || Array.isArray(o)) return undefined;
        fields = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'object' ? '\u0000' : String(v)]));
      } catch {
        return undefined;
      }
    }
    const only = (...keys: string[]) => Object.keys(fields).every((k) => keys.includes(k));
    const ours = (n: string | undefined) => !!n && /^iagenthub-[A-Za-z0-9_-]{1,30}$/.test(n);
    let what: string;
    if (action === 'snapshot' && verb === 'POST' && only('snapname', 'description', 'vmstate') && ours(fields.snapname) && /^(|0|false)$/.test(fields.vmstate ?? ''))
      what = `snapshot ${fields.snapname} of VM ${id}`;
    else if (delName && verb === 'DELETE' && !raw && ours(delName)) what = `snapshot ${delName} of VM ${id} removed`;
    else if (backName && verb === 'POST' && only('start') && ours(backName)) what = `VM ${id} rolled back to ${backName}`;
    else if (action === 'status/start' && verb === 'POST' && !raw) what = `VM ${id} started`;
    else return undefined;
    const now = Date.now();
    const sid = this.scheduleOf(hubId);
    const grant = (this.saved.timeGrants ?? []).find(
      (t) =>
        t.start <= now &&
        now < t.end &&
        t.agent === agent &&
        (!t.scheduleId || t.scheduleId === sid) &&
        (t.snapshots ?? []).some((x) => x.pveId === entryId && x.node === node && x.type === type && x.vmid === Number(id)),
    );
    return grant ? { grant, what } : undefined;
  }

  /**
   * The work in an approved time is done: the time ends now, not at its end, and iAgentHub removes the snapshots it made,
   * except those of the servers in `keep` (not running as before, or rolled back) and all of them when the user asked to
   * keep them. A scheduled task ends its own time; another instance the time it changed something in.
   */
  async endMaintenance(hubId: string, keep: unknown = []): Promise<{ ended: number; lines: string[] }> {
    const sid = this.scheduleOf(hubId);
    const now = Date.now();
    const done = (this.saved.timeGrants ?? []).filter(
      (t) => t.start <= now && now < t.end && (sid ? t.scheduleId === sid : !t.scheduleId && (t.usedBy ?? []).includes(hubId)),
    );
    if (!done.length) return { ended: 0, lines: [] };
    this.saved.timeGrants = this.saved.timeGrants!.filter((t) => !done.includes(t));
    this.save();
    const norm = (x: string) => x.trim().toLowerCase();
    const keepNames = new Set((Array.isArray(keep) ? keep : []).map((x) => norm(String(x))));
    const lines: string[] = [];
    for (const t of done) {
      const names = t.entryIds.map((x) => this.entries?.find((e) => e.id === x)?.name ?? x).join(', ');
      this.addLog({ instance: t.scheduleName ?? 'iAgentHub', entryName: names, kind: 'access', detail: `Approved time ended at ${hhmm(now)}: the work is done`, result: 'revoked' });
      for (const x of (t.snapshots ?? []).filter((s) => (t.taken ?? []).includes(s.serverId))) {
        const name = t.snapName ?? 'iagenthub-maint';
        if (t.keep || keepNames.has(norm(x.serverName))) {
          lines.push(`${x.serverName}: snapshot ${name} of VM ${x.vmid} on ${x.pveName} kept${t.keep ? ' (the user asked to keep it)' : ''}.`);
          this.addLog({ instance: 'iAgentHub', entryName: x.pveName, kind: 'api', detail: `Snapshot ${name} of VM ${x.vmid} (${x.serverName}) kept`, result: 'ok' });
          continue;
        }
        const pve = this.entries?.find((e) => e.id === x.pveId);
        const r = pve
          ? await this.pveTask(pve, x.node, 'DELETE', `/nodes/${x.node}/${x.type}/${x.vmid}/snapshot/${name}`, undefined, `snapshot ${name} of VM ${x.vmid} (${x.serverName}) removed`)
          : { ok: false as const, error: `${x.pveName} is no longer on the list` };
        lines.push(r.ok ? `${x.serverName}: snapshot ${name} removed.` : `${x.serverName}: snapshot ${name} could NOT be removed (${r.error}); it is still on ${x.pveName}.`);
      }
    }
    this.changed();
    return { ended: done.length, lines };
  }

  private snapping = new Map<string, Promise<{ ok: true; note: string } | { ok: false; error: string }>>();

  /** The snapshot of a server's VM before its first change in an approved time: made once, by iAgentHub itself. */
  private ensureSnapshot(g: AccessTimeGrant, x: AccessMaintSnapshot): Promise<{ ok: true; note: string } | { ok: false; error: string }> {
    const key = `${g.id}|${x.serverId}`;
    let p = this.snapping.get(key);
    if (!p) {
      p = (async () => {
        if ((g.taken ?? []).includes(x.serverId)) return { ok: true as const, note: '' };
        const pve = this.entries?.find((e) => e.id === x.pveId);
        if (!pve) return { ok: false as const, error: `its Proxmox host ${x.pveName} is no longer on the list` };
        const name = g.snapName ?? 'iagenthub-maint';
        const r = await this.pveTask(
          pve,
          x.node,
          'POST',
          `/nodes/${x.node}/${x.type}/${x.vmid}/snapshot`,
          JSON.stringify({ snapname: name, description: `Made by iAgentHub before the changes of ${dayAt(g.start)}` }),
          `snapshot ${name} of VM ${x.vmid} (${x.serverName}) before its first change`,
        );
        if (!r.ok) return r;
        (g.taken ??= []).push(x.serverId);
        this.save();
        this.changed();
        return {
          ok: true as const,
          note:
            `[iAgentHub made the snapshot ${name} of VM ${x.vmid} on ${x.pveName} before this change. ` +
            'When all your work in this time is done, say so: curl.exe -s -X POST http://127.0.0.1:47821/access/maintenance/done -H "X-iAgentHub-Id: $env:IAGENTHUB_ID" -H "X-iAgentHub-Token: $env:IAGENTHUB_TOKEN" --data-binary \'{"keep":["<server>"]}\'. ' +
            'List in "keep" every server that does not run as before (or that you rolled back); iAgentHub removes the snapshots of the others.]',
        };
      })().finally(() => this.snapping.delete(key));
      this.snapping.set(key, p);
    }
    return p;
  }

  /**
   * One changing Proxmox call by iAgentHub itself (with the host's account from the list), and waiting for its task to
   * end: ok only when Proxmox says the task ended with OK.
   */
  private async pveTask(pve: AccessEntry, node: string, method: string, apiPath: string, body: string | undefined, what: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const instance = 'iAgentHub (snapshot of an approved time)';
    const fail = (error: string) => {
      this.addLog({ instance, entryName: pve.name, kind: 'api', detail: what, result: 'error', note: error });
      this.changed();
      return { ok: false as const, error };
    };
    const res = await this.call(pve, 'api', { method, path: apiPath, ...(body ? { body } : {}), timeout: 60 });
    if (!res.ok) return fail(res.error ?? 'no answer');
    const status = Number(res.status ?? 0);
    let upid = '';
    try {
      upid = String((JSON.parse(String(res.output ?? '')) as { data?: unknown }).data ?? '');
    } catch {
      /* below */
    }
    if (status >= 400) return fail(`HTTP ${status}${res.output ? ': ' + String(res.output).slice(0, 200) : ''}`);
    if (!/^UPID:[^\s/?#%\\]+$/.test(upid)) return fail('Proxmox did not answer with a task');
    return this.pveWait(pve, node, upid, instance, what);
  }

  /** Waits for a Proxmox task to end: ok only when Proxmox says it ended with OK. */
  private async pveWait(pve: AccessEntry, node: string, upid: string, instance: string, what: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const fail = (error: string) => {
      this.addLog({ instance, entryName: pve.name, kind: 'api', detail: what, result: 'error', note: error });
      this.changed();
      return { ok: false as const, error };
    };
    const ro = this.roFor(pve.id, 'api');
    const until = Date.now() + 10 * 60_000;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 2000));
      const s = await this.call(pve, 'api', { method: 'GET', path: `/nodes/${node}/tasks/${upid}/status`, timeout: 30 }, ro && ro !== 'locked' ? ro : null);
      if (!s.ok || Number(s.status ?? 0) >= 400) continue;
      let d: { status?: unknown; exitstatus?: unknown } = {};
      try {
        d = ((JSON.parse(String(s.output ?? '')) as { data?: unknown }).data ?? {}) as typeof d;
      } catch {
        continue;
      }
      if (d.status !== 'stopped') continue;
      if (d.exitstatus !== 'OK') return fail(`the task ended with: ${String(d.exitstatus ?? 'no status')}`);
      this.addLog({ instance, entryName: pve.name, kind: 'api', detail: what, result: 'ok', note: 'task OK' });
      this.changed();
      return { ok: true };
    }
    return fail('the task did not end within 10 minutes');
  }

  removeTimeGrant(id: string): AccessState {
    const t = (this.saved.timeGrants ?? []).find((x) => x.id === id);
    if (t) {
      this.saved.timeGrants = this.saved.timeGrants!.filter((x) => x.id !== id);
      this.save();
      const names = t.entryIds.map((x) => this.entries?.find((e) => e.id === x)?.name ?? x).join(', ');
      this.addLog({ instance: 'You', entryName: names, kind: 'access', detail: `Approved time ${dayAt(t.start)} to ${hhmm(t.end)} taken back`, result: 'revoked' });
    }
    this.changed();
    return this.state();
  }

  /** The approved time this instance is in now for this server, if any. */
  private timeGrantFor(hubId: string, entryId: string, agent: AgentKind): AccessTimeGrant | undefined {
    const now = Date.now();
    return (this.saved.timeGrants ?? []).find(
      (t) => t.start <= now && now < t.end && t.entryIds.includes(entryId) && t.agent === agent && (!t.scheduleId || this.scheduleOf(hubId) === t.scheduleId),
    );
  }

  /** The agents that may ask for this server. */
  agentsFor(id: string): AgentKind[] {
    // In a folder rule and not ticked: the agents of the rule. A ticked server keeps its own choice.
    if (!(this.saved.allowed ?? []).includes(id)) {
      const hit = this.ruled().get(id);
      if (hit) return cleanAgents(hit.rule.agents);
    }
    return cleanAgents(this.saved.agents?.[id] ?? this.defaultAgents());
  }

  /** Whether this agent may ask for at least one server, or for one not on the list; only then does it get the key at all. */
  usable(agent: AgentKind): boolean {
    return this.hasListed(agent) || this.askUnlisted().includes(agent) || (this.saved.rules ?? []).some((r) => r.agents.includes(agent));
  }

  private hasListed(agent: AgentKind): boolean {
    return (this.saved.allowed ?? []).some((id) => this.agentsFor(id).includes(agent));
  }

  // ---------- rules for whole folders ----------

  /** Credential entries by name, folder and tags; read together with the server list. */
  private accounts: AccessAccount[] = [];
  private ruleCache?: { key: unknown[]; map: Map<string, RuleHit> };

  /** What the rules say for every server they cover; worked out again when the list or the rules change. */
  private ruled(): Map<string, RuleHit> {
    const key = [this.saved.rules, this.entries, this.accounts, this.ruleSource()];
    if (!this.ruleCache || this.ruleCache.key.some((x, i) => x !== key[i]))
      this.ruleCache = { key, map: this.saved.rules?.length && this.entries ? applyRules(this.saved.rules, this.entries, this.accounts, this.ruleSource()) : new Map() };
    return this.ruleCache.map;
  }

  /** The data source the list is from: a rule made for one does nothing with another. */
  private ruleSource(): string {
    const s = this.saved.source;
    return s ? `${s.kind} ${s.url}` : `rdm ${this.probe.dataSource}`;
  }

  /** The rule that covers this server for this agent. */
  private ruleFor(id: string, agent: AgentKind): RuleHit | undefined {
    // A ticked server keeps its own settings, whatever folder it is in.
    if ((this.saved.allowed ?? []).includes(id)) return undefined;
    const hit = this.ruled().get(id);
    return hit?.rule.agents.includes(agent) ? hit : undefined;
  }

  private ruleStates(): AccessRuleState[] {
    const n = new Map<string, { total: number; found: number }>();
    for (const h of this.ruled().values()) {
      const c = n.get(h.rule.id) ?? { total: 0, found: 0 };
      c.total++;
      if (h.account) c.found++;
      n.set(h.rule.id, c);
    }
    return (this.saved.rules ?? []).map((r) => ({ ...r, ...(n.get(r.id) ?? { total: 0, found: 0 }), ...(this.entries && r.source !== this.ruleSource() ? { off: true } : {}) }));
  }

  /** What a rule would do, before it is turned on: each server with the account it would be read with. */
  async rulePreview(input: Partial<AccessRule>): Promise<AccessRulePreview> {
    if (!this.entries) await this.load();
    const rule: AccessRule = { ...cleanRule(input, cleanAgents(input.agents ?? [])), id: String(input.id ?? '') || 'new', at: 0, source: this.ruleSource() };
    // With the other rules, as it will be: a rule of a deeper folder decides for its servers. Left-out ones are shown too.
    const others = (this.saved.rules ?? []).filter((r) => r.id !== rule.id);
    const hits = applyRules([...others, { ...rule, skip: [] }], this.entries ?? [], this.accounts, rule.source);
    const skip = new Set(rule.skip);
    const rows = (this.entries ?? []).flatMap((e): AccessRuleRow[] => {
      const h = hits.get(e.id);
      if (!h || h.rule.id !== rule.id) return [];
      return [{ id: e.id, name: e.name, host: e.host, group: e.group, ...(h.account ? { account: h.account.name, accountGroup: h.account.group } : { why: h.why }), ...(skip.has(e.id) ? { skipped: true } : {}) }];
    });
    const on = rows.filter((r) => !r.skipped);
    // Those without an account first: they are what the user has to look at.
    rows.sort((a, b) => Number(!!a.account) - Number(!!b.account));
    return { rows: rows.slice(0, 3000), total: on.length, found: on.filter((r) => r.account).length };
  }

  async setRule(input: Partial<AccessRule>): Promise<AccessState> {
    if (!this.entries) await this.load();
    if (!this.entries) throw new Error('The server list could not be read, so the rule was not saved.');
    const was = (this.saved.rules ?? []).find((r) => r.id === input.id);
    const rule: AccessRule = { ...cleanRule(input, cleanAgents(input.agents ?? [])), id: was?.id ?? crypto.randomUUID(), at: Date.now(), source: this.ruleSource() };
    const same = (this.saved.rules ?? []).find((r) => r.id !== rule.id && r.source === rule.source && r.vault === rule.vault && r.folder.toLowerCase() === rule.folder.toLowerCase());
    if (same) throw new Error('There is already a rule for this folder. Change that one.');
    this.saved.rules = [...(this.saved.rules ?? []).filter((r) => r.id !== rule.id), rule];
    this.save();
    this.addLog({ instance: 'You', entryName: ruleName(rule), kind: 'access', detail: `Rule ${was ? 'changed' : 'added'}: reading commands run without asking with the account marked by the ${rule.mark.kind} "${rule.mark.value}", for ${rule.agents.map((a) => AGENT_NAME[a]).join(', ')}`, result: 'approved' });
    this.endUncovered('the folder rule was changed');
    this.changed();
    return this.state();
  }

  removeRule(id: string): AccessState {
    const gone = (this.saved.rules ?? []).find((r) => r.id === id);
    if (gone) {
      this.saved.rules = this.saved.rules!.filter((r) => r.id !== id);
      this.save();
      this.addLog({ instance: 'You', entryName: ruleName(gone), kind: 'access', detail: 'Rule removed', result: 'revoked' });
      this.endUncovered('the folder rule was removed');
      this.changed();
    }
    return this.state();
  }

  /** Approvals and waiting questions of servers that are neither ticked nor in a rule for that agent any more. */
  private endUncovered(why: string) {
    const off = (x: { entryId: string; agent?: AgentKind }) => !(this.saved.allowed ?? []).includes(x.entryId) && !(x.agent && this.ruleFor(x.entryId, x.agent));
    // One the user gave for a server on no list and in no rule stays as given.
    const ends = this.grants.filter((g) => g.byRule && off(g));
    for (const g of ends) this.addLog({ instance: g.instance, entryName: g.entryName, kind: 'access', detail: `Approval ended because ${why}`, result: 'revoked' });
    this.grants = this.grants.filter((g) => !ends.includes(g));
    for (const p of this.pending.filter((x) => !x.unlisted && !this.mirrors.has(x.id) && off(x))) this.decide(p.id, 'deny');
  }

  /** Agents that may ask for a server that is not ticked. Until the user chooses: those that already have a ticked server. */
  askUnlisted(): AgentKind[] {
    if (Array.isArray(this.saved.askUnlisted)) return cleanAgents(this.saved.askUnlisted);
    return AGENT_KINDS.filter((a) => this.hasListed(a));
  }

  setAskUnlisted(list: AgentKind[]): AccessState {
    this.saved.askUnlisted = cleanAgents(list);
    this.save();
    this.changed();
    return this.state();
  }

  /**
   * Servers ticked before each server had its own choice keep what applied to all of them then, so nothing
   * changes until the user changes it. Turned off for both stays off for both: such a server is for nobody.
   */
  fillAgents(def: AgentKind[]) {
    const agents = (this.saved.agents ??= {});
    let changed = false;
    for (const id of this.saved.allowed ?? []) {
      if (!agents[id]) {
        agents[id] = cleanAgents(def);
        changed = true;
      }
    }
    if (changed) this.save();
  }

  /** Which agents may ask for this server. Approvals of instances of an agent it is no longer for end at once. */
  setAgents(id: string, list: AgentKind[]): AccessState {
    const next = cleanAgents(list);
    if (!next.length) throw new Error('Choose at least one agent: Claude, Codex or Gemini.');
    if (!(this.saved.allowed ?? []).includes(id)) throw new Error('Tick the server first.');
    (this.saved.agents ??= {})[id] = next;
    this.save();
    const off = (hubId: string, agent?: AgentKind) => {
      const a = agent ?? this.agentOf(hubId);
      return !!a && !next.includes(a);
    };
    const ended = this.grants.filter((g) => g.entryId === id && off(g.hubId, g.agent));
    for (const g of ended) this.addLog({ instance: g.instance, entryName: g.entryName, kind: 'access', detail: `Approval ended because the server is no longer for ${AGENT_NAME[(g.agent ?? this.agentOf(g.hubId))!]}`, result: 'revoked' });
    this.grants = this.grants.filter((g) => !ended.includes(g));
    for (const p of this.pending.filter((x) => x.entryId === id && off(x.hubId, x.agent))) this.decide(p.id, 'deny');
    this.changed();
    return this.state();
  }

  /** What this server runs without asking. A server not on the list always asks. */
  modeOf(id: string): AccessMode {
    if (!(this.saved.allowed ?? []).includes(id)) return 'ask';
    const m = this.saved.modes?.[id];
    return m === 'read' || m === 'write' ? m : 'ask';
  }

  setMode(id: string, mode: AccessMode): AccessState {
    if (!['ask', 'read', 'write'].includes(mode)) throw new Error('Choose Ask, Read or Read and write.');
    if (!(this.saved.allowed ?? []).includes(id)) throw new Error('Tick the server first.');
    const modes = (this.saved.modes ??= {});
    if (mode === 'ask') delete modes[id];
    else modes[id] = mode;
    this.save();
    const name = this.entries?.find((e) => e.id === id)?.name ?? id;
    const text = mode === 'write' ? 'Runs everything without asking' : mode === 'read' ? 'Runs reading commands without asking' : 'Asks for every command';
    this.addLog({ instance: 'You', entryName: name, kind: 'access', detail: text, result: 'approved' });
    this.changed();
    return this.state();
  }

  /** Files Claude must not change: the approved list and the helper. */
  protectedFiles(): string[] {
    return [this.file, this.logFile, this.helperFile];
  }

  // ---------- state ----------

  /**
   * The state for the window. The server list itself (it can be thousands of entries) goes along only when it was read
   * or asked for; changes in between leave it out and the window keeps the one it has.
   */
  state(full = false): AccessState {
    this.expire();
    return {
      pwsh: findPwsh(),
      // On a Mac it can be installed anywhere: a list read from it says enough.
      rdmApp: process.platform === 'darwin' && !this.saved.source && !!this.entries?.length ? true : rdmInstalled(),
      system: isWin ? 'Windows' : process.platform === 'darwin' ? `Mac (${process.arch === 'arm64' ? 'Apple silicon' : 'Intel'})` : 'Linux',
      ...this.probe,
      winRm: isWin ? null : !!this.probe.winRm,
      source: this.sourceState(),
      ...(this.signing ? { signIn: { url: this.signing.session.url, link: this.signing.link } } : {}),
      ...(this.saved.hubGone ? { hubGone: true } : {}),
      ...(full ? { entries: this.entries, accounts: this.accounts } : {}),
      askUnlisted: this.askUnlisted(),
      allowed: this.saved.allowed ?? [],
      known: this.saved.known ?? {},
      agents: Object.fromEntries((this.saved.allowed ?? []).map((id) => [id, this.agentsFor(id)])),
      modes: Object.fromEntries((this.saved.allowed ?? []).map((id) => [id, this.modeOf(id)])),
      ro: Object.fromEntries(
        Object.entries(this.saved.ro ?? {}).map(([id, r]): [string, AccessRoAccount] => [id, { user: r.user, system: r.system, fp: r.fp, at: r.at, api: !!r.token, ...(r.from ? { from: r.from.name } : {}) }]),
      ),
      roThere: Object.fromEntries((this.saved.allowed ?? []).flatMap((id) => { const x = this.roElsewhere(id); return x ? [[id, x] as const] : []; })),
      roUser: this.saved.roUser ?? RO_DEFAULT_USER,
      rules: this.ruleStates(),
      timeGrants: (this.saved.timeGrants ?? []).filter((t) => t.end > Date.now()),
      grants: this.grants,
      pending: this.pending.map(({ waiters: _w, match: _m, ...r }) => r),
      log: this.log.slice(0, 200),
      pins: Object.entries(this.saved.pins ?? {}).map(([key, v]): AccessPin => ({ key, fp: v.fp, at: v.at })),
    };
  }

  private changed() {
    this.emit('changed', this.state());
  }

  private save() {
    try {
      fs.writeFileSync(this.file, JSON.stringify(this.saved, null, 2), 'utf8');
    } catch (e) {
      console.error('[access] save failed', e);
    }
  }

  private addLog(item: Omit<AccessLogItem, 'at'>) {
    const full: AccessLogItem = { at: Date.now(), ...item, detail: short(item.detail) };
    // A command too long for the list: its length and fingerprint tell exactly which one it was.
    if (item.detail.length > 300) Object.assign(full, { length: item.detail.length, sha256: crypto.createHash('sha256').update(item.detail).digest('hex') });
    this.log.unshift(full);
    if (this.log.length > 300) this.log.length = 300;
    try {
      fs.appendFileSync(this.logFile, JSON.stringify(full) + '\n', 'utf8');
    } catch {
      /* the log in memory still works */
    }
  }

  private expire() {
    const now = Date.now();
    const before = this.grants.length;
    this.grants = this.grants.filter((g) => g.until === 0 || g.until > now);
    for (const [k, t] of this.denied) if (t < now) this.denied.delete(k);
    const tg = this.saved.timeGrants ?? [];
    if (tg.some((t) => t.end <= now)) {
      // A time that ran out before anyone said the work is done: its snapshots stay, for the user to look at.
      for (const t of tg.filter((x) => x.end <= now && (x.taken ?? []).length)) {
        const left = (t.snapshots ?? []).filter((x) => t.taken!.includes(x.serverId));
        const text = `The approved time ended before the work was reported done. These snapshots stay: ${left.map((x) => `${t.snapName} of VM ${x.vmid} (${x.serverName}) on ${x.pveName}`).join(', ')}`;
        this.addLog({ instance: 'iAgentHub', entryName: left.map((x) => x.pveName).join(', '), kind: 'access', detail: text, result: 'ok' });
        this.emit('snapshotsLeft', text);
      }
      this.saved.timeGrants = tg.filter((t) => t.end > now);
      this.save();
      if (this.grants.length === before) this.emit('changed', { ...this.state() });
    }
    if (this.grants.length !== before) this.emit('changed', { ...this.state() });
  }

  private loading: Promise<void> | null = null;
  /** Counts the changes of where the servers come from: a reading begun before one is not used after it. */
  private sourceNo = 0;

  private newSource() {
    this.sourceNo++;
    this.loading = null;
  }

  /** The list of Remote Desktop Manager could not be read, for example while it was locked or still starting: read again after a while. */
  private again(): boolean {
    return !this.entries && !this.saved.source && !!findPwsh() && Date.now() - this.listAt > AGAIN_MS;
  }

  /** Why there is no list, in words for an agent. */
  private noList(): string {
    return `The server list could not be read${this.probe.error ? `: ${this.probe.error}` : ''}. The servers the user allowed are still allowed. Tell the user to open Remote Desktop Manager, unlock it or sign in there if it asks, and press "Read the list again" in iAgentHub → Settings → Server access.`;
  }

  /** Keeps the names of the ticked servers, so they can be shown when the list can not be read. */
  private remember() {
    if (!this.entries) return;
    const was = this.saved.known ?? {};
    const byId = new Map(this.entries.map((e) => [e.id, e]));
    const now = Object.fromEntries((this.saved.allowed ?? []).flatMap((id) => {
      const e = byId.get(id);
      const k = e ? { name: e.name, group: e.group } : was[id];
      return k ? [[id, k] as const] : [];
    }));
    if (JSON.stringify(now) === JSON.stringify(was)) return;
    this.saved.known = now;
    this.save();
  }

  async load(refresh = false): Promise<AccessState> {
    // A second caller waits for the reading already under way instead of getting an empty state.
    if (this.loading) {
      // The user may choose another source meanwhile: then the reading of that one counts.
      while (this.loading) await this.loading;
    } else if (!this.probed || refresh || this.again()) {
      const mine: Promise<void> = this.readRdm().finally(() => {
        if (this.loading === mine) this.loading = null;
      });
      this.loading = mine;
      await mine;
      while (this.loading) await this.loading;
      this.remember();
      // A server moved out of a folder rule: its approvals end too.
      if (this.entries) this.endUncovered('no folder rule covers the server any more');
    }
    const st = this.state(true);
    this.emit('changed', st);
    return st;
  }

  /**
   * Development aid for tests, set only when the app runs from source (never in an installed app): a JSON file with a
   * server list used instead of Remote Desktop Manager, and commands are answered without connecting anywhere.
   */
  fakeList?: string;

  private async readRdm() {
    this.stale = false;
    this.listAt = Date.now();
    if (this.fakeList) {
      this.probed = true;
      const src = this.saved.source;
      this.probe = { module: true, poshSsh: true, winRm: true, dataSource: src ? `Devolutions Server (${new URL(src.url).host})` : 'Test list' };
      const all = JSON.parse(fs.readFileSync(this.fakeList, 'utf8')) as (AccessEntry & { tags?: string })[];
      this.accounts = all.filter((e) => e.type === 'Credential').map(({ id, name, group, vault, tags }) => ({ id, name, group, vault, tags }));
      this.entries = all.filter((e) => e.type !== 'Credential').sort((a, b) => byName(a.group, b.group) || byName(a.name, b.name));
      return;
    }
    {
      this.probed = true;
      const pwsh = findPwsh();
      if (!pwsh) this.probe = { module: false, poshSsh: false, dataSource: '', error: 'PowerShell 7 is not installed.' };
      else {
        const no = this.sourceNo;
        const p = await this.helper({ action: 'probe' }, this.saved.source ? 180_000 : 60_000);
        if (no !== this.sourceNo) return;
        // A Devolutions Server that does not answer for a moment, or not with its list: the list stays, and it is read again with the next request.
        if (this.saved.source && p.code !== 'source-auth' && (!p.ok || (p.module && p.moduleError))) {
          this.stale = true;
          this.probe = { ...this.probe, module: true, error: String(p.moduleError || p.error) };
          return;
        }
        this.probe = p.ok
          ? {
              module: !!p.module,
              poshSsh: !!p.poshSsh,
              winRm: !!p.winRm,
              // Only when the module does not load: an older module still works with an older PowerShell.
              pwshOld: !p.module && pwshTooOld(String(p.ps ?? '')) ? String(p.ps) : undefined,
              dataSource: String(p.dataSource ?? ''),
              error: p.moduleError ? String(p.moduleError) : undefined,
            }
          : { module: false, poshSsh: false, dataSource: '', error: p.error };
        // The probe also reads the server list, so loading the module (several seconds) happens once.
        this.entries = p.ok && this.probe.module && Array.isArray(p.entries) ? (p.entries as AccessEntry[]).sort((a, b) => byName(a.group, b.group) || byName(a.name, b.name)) : null;
        this.accounts = this.entries && Array.isArray(p.accounts) ? (p.accounts as AccessAccount[]) : [];
      }
      if (!pwsh) this.entries = null;
      // Written down, so it can be found out later why there was no list.
      if (!this.entries && pwsh) console.error('[access] the server list was not read:', this.probe.error || 'no reason given');
    }
  }

  /** `read`: of the newly ticked ones, those whose reading commands run without asking from the start. */
  setAllowed(ids: string[], read: string[] = []): AccessState {
    const known = new Set((this.entries ?? []).map((e) => e.id));
    const next = [...new Set(ids.map(String))].filter((id) => known.has(id) || (this.saved.allowed ?? []).includes(id));
    const fresh = read.map(String).filter((id) => next.includes(id) && !(this.saved.allowed ?? []).includes(id));
    this.saved.allowed = next;
    this.remember();
    for (const id of fresh) (this.saved.modes ??= {})[id] = 'read';
    if (fresh.length) {
      const names = fresh.map((id) => this.entries?.find((e) => e.id === id)?.name ?? id);
      this.addLog({ instance: 'You', entryName: names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', '), kind: 'access', detail: 'Added to the list; reading commands run without asking', result: 'approved' });
    }
    // A newly ticked server starts with the default choice (for nobody when that is off for both); an unticked one forgets its own.
    const agents = (this.saved.agents ??= {});
    for (const id of next) if (!agents[id]) agents[id] = cleanAgents(this.defaultAgents());
    for (const id of Object.keys(agents)) if (!next.includes(id)) delete agents[id];
    // An unticked server forgets what it ran without asking; ticked again, it asks for everything.
    for (const id of Object.keys(this.saved.modes ?? {})) if (!next.includes(id)) delete this.saved.modes![id];
    this.save();
    // Taking an entry off the list ends its approvals too.
    const stays = (g: AccessGrant) => next.includes(g.entryId) || (!!g.byRule && !!g.agent && !!this.ruleFor(g.entryId, g.agent));
    const removed = this.grants.filter((g) => !stays(g));
    for (const g of removed) this.addLog({ instance: g.instance, entryName: g.entryName, kind: 'access', detail: 'Approval ended because the server was taken off the list', result: 'revoked' });
    this.grants = this.grants.filter(stays);
    this.changed();
    return this.state();
  }

  revoke(id: string): AccessState {
    const gone = id === 'all' ? this.grants : this.grants.filter((g) => g.id === id);
    for (const g of gone) this.addLog({ instance: g.instance, entryName: g.entryName, kind: 'access', detail: 'Approval ended by you', result: 'revoked' });
    this.grants = id === 'all' ? [] : this.grants.filter((g) => g.id !== id);
    this.changed();
    return this.state();
  }

  /** Development aid: shows the approval window without a real request. Nothing runs when it is answered. */
  simulateRequest(r: Omit<AccessRequest, 'id' | 'at' | 'hubId'>) {
    this.pending.push({ ...r, hubId: 'dev-test', id: crypto.randomUUID(), at: Date.now(), waiters: [], match: 'dev-test' });
    this.emit('request', r);
    this.changed();
  }

  /** Approvals end when their instance closes. */
  keepOnly(alive: Set<string>) {
    const gone = this.grants.filter((g) => !alive.has(g.hubId));
    const waiting = this.pending.filter((p) => !alive.has(p.hubId) && p.hubId !== 'dev-test' && !this.mirrors.has(p.id));
    if (!gone.length && !waiting.length) return;
    this.grants = this.grants.filter((g) => alive.has(g.hubId));
    for (const p of waiting) this.decide(p.id, 'deny');
    this.changed();
  }

  revokeInstance(hubId: string) {
    const before = this.grants.length;
    this.grants = this.grants.filter((g) => g.hubId !== hubId);
    for (const p of this.pending.filter((x) => x.hubId === hubId)) this.decide(p.id, 'deny');
    if (this.grants.length !== before) this.changed();
  }

  forgetPin(key: string): AccessState {
    if (this.saved.pins?.[key]) {
      delete this.saved.pins[key];
      this.save();
      this.addLog({ instance: '', entryName: key, kind: 'key', detail: 'Remembered server key removed; the next connection remembers the new one', result: 'revoked' });
    }
    this.changed();
    return this.state();
  }

  // ---------- through another computer ----------

  /** Requests shown here that wait on another computer (a main computer with the servers): the answer goes there. */
  private mirrors = new Map<string, (choice: AccessChoice) => void>();

  /**
   * The requests of chats here that wait on another computer, shown here as if they were this computer's own; `source`
   * names that computer. An answer here is sent there; one answered there leaves this list.
   */
  mirror(source: string, list: AccessRequest[], forward: (remoteId: string, choice: AccessChoice) => void) {
    const pre = source + ':';
    const want = new Map(list.map((r) => [pre + r.id, r]));
    let changed = false;
    for (const p of this.pending.filter((x) => x.id.startsWith(pre) && !want.has(x.id))) {
      this.pending = this.pending.filter((x) => x !== p);
      this.mirrors.delete(p.id);
      this.emit('answered', p.id, 'Answered on the other computer.');
      changed = true;
    }
    for (const [id, r] of want) {
      if (this.pending.some((x) => x.id === id)) continue;
      const p: Pending = { ...r, id, waiters: [], match: id };
      this.pending.push(p);
      this.mirrors.set(id, (choice) => forward(r.id, choice));
      this.emit('request', p);
      changed = true;
    }
    if (changed) this.changed();
  }

  /** Requests of another computer's chats (their ids here start with `prefix`) that wait here. */
  pendingFor(prefix: string): AccessRequest[] {
    return this.pending.filter((p) => p.hubId.startsWith(prefix)).map(({ waiters: _w, match: _m, ...r }) => r);
  }

  /** Waiting requests of the chats `hub` picks. */
  pendingWhere(hub: (hubId: string) => boolean): AccessRequest[] {
    return this.pending.filter((p) => !this.mirrors.has(p.id) && hub(p.hubId)).map(({ waiters: _w, match: _m, ...r }) => r);
  }

  /** The chat a waiting request is from. */
  requestHub(id: string): string | undefined {
    return this.pending.find((p) => p.id === id)?.hubId;
  }

  /** keep: for a server that was not on the list, also put it on the list for the agent that asked (the default). */
  decide(requestId: string, choice: AccessChoice, keep = true): AccessState {
    const p = this.pending.find((x) => x.id === requestId);
    if (!p) return this.state();
    const forward = this.mirrors.get(requestId);
    if (forward) {
      // Waits on the computer with the servers: it decides there, with the same rules.
      this.mirrors.delete(requestId);
      this.pending = this.pending.filter((x) => x.id !== requestId);
      this.emit('answered', requestId, choice);
      forward(choice);
      this.changed();
      return this.state();
    }
    this.pending = this.pending.filter((x) => x.id !== requestId);
    if (p.unlisted && !p.inRule && choice !== 'deny' && keep && p.agent) this.addToList(p.entryId, p.agent, p.instance, p.entryName);
    this.emit('answered', requestId, choice);
    if (choice === 'deny') {
      this.denied.set(`${p.hubId}|${p.entryId}`, Date.now() + 120_000);
      this.addLog({ instance: p.instance, entryName: p.entryName, kind: p.kind, detail: p.detail, result: 'denied' });
      for (const w of p.waiters) w('deny');
    } else {
      // A command that can only be allowed by itself gets a one-command approval, whatever was chosen.
      const until = choice === 'once' || p.exact ? 0 : Date.now() + DURATIONS[choice];
      this.grants.push({ id: crypto.randomUUID(), hubId: p.hubId, instance: p.instance, entryId: p.entryId, entryName: p.entryName, until, at: Date.now(), ...(until === 0 ? { match: p.match } : {}), ...(p.agent ? { agent: p.agent } : {}), ...(!p.unlisted && !(this.saved.allowed ?? []).includes(p.entryId) ? { byRule: true } : {}) });
      this.addLog({
        instance: p.instance,
        entryName: p.entryName,
        kind: 'access',
        detail: choice === 'once' || p.exact ? 'Approved for one command' : `Approved for ${choice.replace('m', ' min').replace('h', ' h')}`,
        result: 'approved',
      });
      for (const w of p.waiters) w('allow');
    }
    // Other questions already waiting from the same instance for the same server (Claude often sends several commands at once):
    // an approval for a set time covers them, and a no answers them too, so the window does not ask again for each one.
    if (choice !== 'once') {
      // A command that can only be allowed by itself is not allowed along with another one.
      const same = this.pending.filter((x) => x.hubId === p.hubId && x.entryId === p.entryId && (choice === 'deny' || (!x.exact && !p.exact)));
      this.pending = this.pending.filter((x) => !same.includes(x));
      for (const q of same) {
        this.emit('answered', q.id, choice);
        if (choice === 'deny') this.addLog({ instance: q.instance, entryName: q.entryName, kind: q.kind, detail: q.detail, result: 'denied' });
        for (const w of q.waiters) w(choice === 'deny' ? 'deny' : 'allow');
      }
    }
    this.changed();
    return this.state();
  }

  /** Ticks a server for one more agent, keeping the agents it already had. */
  private addToList(entryId: string, agent: AgentKind, instance: string, entryName: string) {
    const allowed = (this.saved.allowed ??= []);
    if (!allowed.includes(entryId)) allowed.push(entryId);
    const agents = (this.saved.agents ??= {});
    const was = agents[entryId] ?? [];
    agents[entryId] = cleanAgents([...was, agent]);
    this.save();
    this.addLog({ instance, entryName, kind: 'access', detail: `Added to the list for ${AGENT_NAME[agent]} when you allowed it`, result: 'approved' });
  }

  /** A request that still waits for an answer. */
  isPending(id: string): boolean {
    return this.pending.some((p) => p.id === id);
  }

  // ---------- requests from Claude ----------

  /**
   * A server for a workflow step: the first agent whose list has it by its exact name (its approvals apply) and how it
   * is reached: PowerShell on Windows, SSH otherwise.
   */
  async serverFor(ref: string): Promise<{ agent: AgentKind; kind: 'ssh' | 'ps'; id: string } | { error: string }> {
    if (!this.entries) await this.load();
    const r = ref.trim().toLowerCase();
    // The ticked servers of every agent first; then those of folder rules, where one name has to mean one server.
    const ticked = new Set(this.saved.allowed ?? []);
    for (const own of [true, false]) for (const agent of AGENT_KINDS) {
      const same = this.listFor(agent).filter((x) => ticked.has(x.id) === own && x.name.toLowerCase() === r);
      if (same.length > 1) return { error: `More than one server is called "${ref}". Give them different names in Remote Desktop Manager.` };
      const e = same[0];
      if (e) return e.type === 'WebBrowser' ? { error: `${e.name} is a web entry. Use the name of its SSH entry.` } : { agent, kind: isWinEntry(e) ? 'ps' : 'ssh', id: e.id };
    }
    return { error: `No server called "${ref}" is ticked in Settings → Server access. Tick it there, and use its exact name.` };
  }

  /**
   * The VM of a server for a workflow Snapshot step: found on the Proxmox hosts of the list for the same agent, as for an
   * approved time (by its address, or by its name when no address can be read).
   */
  async snapshotTarget(ref: string): Promise<WorkflowSnapTarget | { error: string }> {
    const s = await this.serverFor(ref);
    if ('error' in s) return s;
    const f = this.findEntry(s.id, s.agent, true);
    if ('error' in f) return f;
    const server = f.unlisted ? undefined : f.entry;
    if (!server || !(this.saved.allowed ?? []).includes(server.id)) return { error: `No server called "${ref}" is ticked in Settings → Server access.` };
    const r = await this.grantSnapshots([], [server.id], s.agent);
    if ('error' in r) return r;
    const x = r.list[0];
    if (!x)
      return { error: `iAgentHub found no VM of ${server.name} on the Proxmox hosts in Settings → Server access (by its address or its name). Tick its Proxmox host (the entry with port 8006) for the same agent.` };
    return { server: server.name, pve: x.pveName, pveId: x.pveId, node: x.node, type: x.type, vmid: x.vmid, vm: x.vmName, agent: s.agent };
  }

  /**
   * A workflow Snapshot step: makes, rolls back to or removes the snapshot `name` (iagenthub-…) of that VM, with the
   * approvals of its Proxmox host (a roll back always asks for exactly this), then waits for Proxmox to finish it.
   * 202: still waiting for the user.
   */
  async snapshotCall(hubId: string, label: string, t: WorkflowSnapTarget, action: 'create' | 'rollback' | 'remove', name: string, current: () => boolean, ask = false): Promise<AccessReply> {
    if (!this.entries) await this.load();
    const pve = this.entries?.find((e) => e.id === t.pveId);
    if (!pve) return { status: 404, text: 'Its Proxmox host is not in Server access any more.' };
    if (!/^iagenthub-[A-Za-z0-9_-]{1,30}$/.test(name) || !/^[A-Za-z0-9.-]+$/.test(t.node) || (t.type !== 'qemu' && t.type !== 'lxc') || !Number.isInteger(t.vmid))
      return { status: 400, text: 'That is not a snapshot iAgentHub made.' };
    const base = `/nodes/${t.node}/${t.type}/${t.vmid}/snapshot`;
    const req =
      action === 'create' ? { method: 'POST', path: base, body: JSON.stringify({ snapname: name, description: 'Made by an iAgentHub workflow' }) }
        : action === 'rollback' ? { method: 'POST', path: `${base}/${name}/rollback` }
          : { method: 'DELETE', path: `${base}/${name}` };
    const r = await this.run(hubId, label, 'api', pve.id, { ...req, ask: ask || action === 'rollback', current }, t.agent);
    if (r.status !== 200) return r;
    const http = Number(/\[HTTP (\d+)\]/.exec(r.text)?.[1] ?? 0);
    const out = r.text.replace(/^[\s\S]*?\[HTTP \d+\]\n/, '').trim();
    if (http >= 400 || !http) return { status: 502, text: `${pve.name} answered ${http || 'nothing'}: ${out.slice(0, 300)}` };
    let upid = '';
    try {
      upid = String((JSON.parse(out) as { data?: unknown }).data ?? '');
    } catch {
      /* below */
    }
    if (!/^UPID:[^\s/?#%\\]+$/.test(upid)) return { status: 502, text: 'Proxmox did not answer with a task.' };
    const what = action === 'create' ? `snapshot ${name} of VM ${t.vmid}` : action === 'rollback' ? `VM ${t.vmid} rolled back to ${name}` : `snapshot ${name} of VM ${t.vmid} removed`;
    const done = await this.pveWait(pve, t.node, upid, label, what);
    return done.ok ? { status: 200, text: what } : { status: 502, text: `Proxmox: ${done.error}` };
  }

  /** The servers this agent may ask for. */
  private listFor(agent: AgentKind): AccessEntry[] {
    const ticked = new Set(this.saved.allowed ?? []);
    const allowed = new Set([...ticked].filter((id) => this.agentsFor(id).includes(agent)));
    return (this.entries ?? []).filter((e) => allowed.has(e.id) || (!ticked.has(e.id) && !!this.ruleFor(e.id, agent)));
  }

  /**
   * The server an agent means. On its own list a part of the name is enough. A server not on its list is found only by its
   * exact name, address or id, and the agent learns nothing about servers it did not name exactly.
   * tickedOnly: what takes only ticked servers (times for changes, snapshots), so a server of the same name in a folder rule
   * does not get in the way.
   */
  private findEntry(ref: string, agent: AgentKind, tickedOnly = false): Found | { error: string } {
    const ticked = new Set(this.saved.allowed ?? []);
    const list = this.listFor(agent).filter((e) => !tickedOnly || ticked.has(e.id));
    const r = ref.trim().toLowerCase();
    if (this.signedOut()) return { error: this.signedOutText() };
    if (!r) return { error: 'Say which server: add the header X-Entry with its name from /access/list.' };
    const byId = list.find((e) => e.id.toLowerCase() === r);
    if (byId) return { entry: byId, unlisted: false };
    // The same name at two customers: never the first one that comes.
    const exact = list.filter((e) => e.name.toLowerCase() === r);
    if (exact.length === 1) return { entry: exact[0], unlisted: false };
    if (exact.length > 1) return { error: `More than one server is called "${ref}". Ask with the id of the right one: ${exact.slice(0, 20).map((e) => `${e.id} (${e.group || 'no folder'}, ${e.host})`).join('; ')}.` };
    const part = list.filter((e) => e.name.toLowerCase().includes(r) || e.host.toLowerCase() === r);
    if (part.length === 1) return { entry: part[0], unlisted: false };
    if (part.length > 1) return { error: `"${ref}" matches several servers: ${part.slice(0, 30).map((e) => e.name).join(', ')}${part.length > 30 ? ` and ${part.length - 30} more` : ''}. Use the full name.` };
    const mine = new Set(list.map((e) => e.id));
    const named = (this.entries ?? []).filter((e) => !mine.has(e.id) && (e.name.toLowerCase() === r || e.id.toLowerCase() === r || e.host.toLowerCase() === r));
    const may = this.askUnlisted().includes(agent);
    if (named.length === 1 && may) return { entry: named[0], unlisted: true };
    if (named.length > 1 && may) return { error: `More than one server in Remote Desktop Manager is called or reached as "${ref}". Ask the user which one, then ask with its exact name.` };
    if (named.length && !may)
      return { error: `"${named[0].name}" is not on the list of servers ${AGENT_NAME[agent]} may use. Tell the user; they can add it in iAgentHub → Settings → Server access.` };
    return {
      error: may
        ? `No server called "${ref}" is on your list. If it is in Remote Desktop Manager, ask again with its exact name or address; the user is then asked to allow it.`
        : `No server called "${ref}" is on the list. Run /access/list to see the names.`,
    };
  }

  /** find: only servers with this in their name, address or folder. */
  async list(hubId: string, agent: AgentKind = 'claude', find = ''): Promise<AccessReply> {
    if (this.signedOut()) return { status: 503, text: this.signedOutText() };
    if (!this.entries) await this.load();
    const unread = !this.entries && this.probe.module && !this.signedOut();
    const team = this.teamScope(hubId);
    const list = this.listFor(agent).filter((e) => !team || (team.servers.includes(e.id) && this.forTeam(e)));
    if (this.signedOut()) return { status: 503, text: this.signedOutText() };
    if (!this.probe.module) return { status: 503, text: `Server access is not set up: ${this.probe.error ?? 'the Devolutions module is missing'}. The user can set it up in iAgentHub → Settings → Server access.` };
    if (unread) return { status: 503, text: this.noList() };
    if (team && !list.length) return { status: 200, text: `The team "${team.name}" works on its own and has no server. The user can give it one with "Works on its own" above the manager's chat.` };
    const ask = !team && this.askUnlisted().includes(agent)
      ? '\nA server that is not on this list: ask for it with its exact name or address in Remote Desktop Manager, and the user is asked whether to allow it.\n'
      : '';
    if (!list.length)
      return { status: 200, text: ask ? `No server is on your list yet.${ask}` : `The user has not allowed any server for ${AGENT_NAME[agent]} yet. They can do it in iAgentHub → Settings → Server access.` };
    // Folder rules can cover thousands of servers: past a number only the ticked ones are named, the rest by folder.
    const q = find.trim().toLowerCase();
    const ticked = new Set(this.saved.allowed ?? []);
    const hits = q ? list.filter((e) => e.id.toLowerCase() === q || `${e.name} ${e.host} ${e.group}`.toLowerCase().includes(q)) : list;
    if (!hits.length) return { status: 200, text: `No server on your list has "${find.trim()}" in its name, address or folder.${ask}` };
    const long = hits.filter((e) => !ticked.has(e.id)).length > LIST_MAX;
    const shown = long ? hits.filter((e, i) => ticked.has(e.id) || (q && i < LIST_MAX)) : hits;
    let rest = '';
    if (long) {
      const left = new Set(shown);
      const by = new Map<string, number>();
      for (const e of hits) if (!left.has(e)) by.set(e.group || 'No folder', (by.get(e.group || 'No folder') ?? 0) + 1);
      rest = `\n${hits.length - shown.length} more servers, by folder (find one: /access/list?q=<part of its name, address or folder>):\n${[...by].slice(0, 100).map(([g, n]) => `  ${g}: ${n}`).join('\n')}${by.size > 100 ? `\n  and ${by.size - 100} more folders` : ''}\n`;
    }
    const names = new Map<string, number>();
    for (const e of list) names.set(e.name.toLowerCase(), (names.get(e.name.toLowerCase()) ?? 0) + 1);
    const lines = shown.map((e) => {
      const g = this.activeGrant(hubId, e.id);
      const kind =
        e.type === 'WebBrowser'
          ? `web ${withPort(e.host, e.port || 443)} (API and SSH on port 22)`
          : isWinEntry(e)
            ? `Windows ${e.host} (PowerShell over WinRM: /access/ps)`
            : `SSH ${e.port ? withPort(e.host, e.port) : e.host}`;
      const mode = this.modeOf(e.id);
      const ro = this.saved.ro?.[e.id];
      const roText = ro
        ? `reading commands run without asking as the read-only user ${ro.user} (${ro.system === 'windows' ? 'not an administrator' : 'no root'}${ro.token ? '; the web API with a read-only token' : ''})`
        : '';
      const rule = ro ? undefined : this.ruleFor(e.id, agent);
      const roFull = ro ? `. If a reading command needs ${ro.system === 'windows' ? 'an administrator' : 'root'}, send the header X-Account: full and the user approves it` : '';
      let state =
        mode === 'write'
          ? `runs every command without asking${ro ? `; ${roText}` : ''}`
          : ro
            ? `${roText}; anything else needs approval${roFull}`
            : mode === 'read'
              ? 'reading commands run without asking; anything else needs approval'
              : 'needs approval';
      if (rule && !team)
        state = rule.account
          ? `reading commands run without asking with its read-only account; anything else needs approval. If a reading command needs more rights, send the header X-Account: full and the user approves it`
          : `${state} (in a folder rule, but ${rule.why})`;
      if ((names.get(e.name.toLowerCase()) ?? 0) > 1) state += `; another server has the same name: ask for this one with its id ${e.id} (folder ${e.group || 'none'})`;
      const there = this.roElsewhere(e.id);
      if (there && !team) state += `; ${there.name} has a read-only account for it, so reading need not ask: the user can share it (iAgentHub → Settings → Server access)`;
      if (team) state = `a server of your team: every command runs without asking${ro ? `; ${roText}` : ''}`;
      if (g) state += g.until === 0 ? '; approved for one command' : `; approved, ${remaining(g.until)} left`;
      const now = Date.now();
      for (const t of (this.saved.timeGrants ?? []).filter((x) => x.end > now && x.entryIds.includes(e.id) && x.agent === agent)) {
        const who = t.scheduleId ? (this.scheduleOf(hubId) === t.scheduleId ? 'for this scheduled task' : `for the scheduled task ${t.scheduleName ?? ''} only`) : 'for any instance';
        state += t.start <= now ? `; changes run without asking until ${hhmm(t.end)} (${who})` : `; changes approved ahead for ${dayAt(t.start)} to ${hhmm(t.end)} (${who})`;
      }
      return `- ${e.name} | ${kind} | ${state}`;
    });
    return { status: 200, text: `${team ? 'The servers of your team; use no others:' : 'Servers you may ask for (the user approves each one):'}\n${lines.join('\n')}\n${rest}${ask}` };
  }

  /** A timed approval covers any command; a one-command approval only the command it was given for. exact: only that. */
  private activeGrant(hubId: string, entryId: string, match?: string, exact = false): AccessGrant | undefined {
    const now = Date.now();
    return this.grants.find((g) => g.hubId === hubId && g.entryId === entryId && ((!exact && g.until > now) || (g.until === 0 && !!match && g.match === match)));
  }

  /** Takes back the questions still waiting for this command of this requester (a workflow step that no longer needs it). */
  withdraw(hubId: string, detail: string) {
    const gone = this.pending.filter((p) => p.hubId === hubId && p.detail === detail && !this.mirrors.has(p.id));
    if (!gone.length) return;
    this.pending = this.pending.filter((p) => !gone.includes(p));
    for (const p of gone) {
      this.emit('answered', p.id, 'deny');
      for (const w of p.waiters) w('deny');
    }
    this.changed();
  }

  private waitForUser(req: Omit<AccessRequest, 'id' | 'at'>, match: string): Promise<'allow' | 'deny' | 'timeout'> {
    return new Promise((resolve) => {
      // Each different command gets its own question, so an answer never covers a command the user did not see.
      let p = this.pending.find((x) => x.hubId === req.hubId && x.entryId === req.entryId && x.match === match);
      if (!p) {
        p = { ...req, id: crypto.randomUUID(), at: Date.now(), waiters: [], match };
        this.pending.push(p);
        this.emit('request', p);
        this.changed();
      }
      let done = false;
      const w: Waiter = (r) => {
        if (done) return;
        done = true;
        clearTimeout(t);
        resolve(r);
      };
      p.waiters.push(w);
      const t = setTimeout(() => {
        if (p) p.waiters = p.waiters.filter((x) => x !== w);
        w('timeout');
      }, WAIT_MS);
    });
  }

  /** One SSH command, one Proxmox API call or one PowerShell command on Windows, after the checks and, if needed, the user's approval. */
  async run(
    hubId: string,
    instance: string,
    kind: Kind,
    ref: string,
    opts: { command?: string; method?: string; path?: string; body?: string; timeout?: number; full?: boolean; ask?: boolean; current?: () => boolean },
    agent: AgentKind = 'claude',
  ): Promise<AccessReply> {
    if (this.signedOut()) return { status: 503, text: this.signedOutText() };
    // A Devolutions Server is changed by others: with folder rules its list is never older than ten minutes.
    if (this.saved.source && this.saved.rules?.length && Date.now() - this.listAt > LIST_AGE_MS) this.stale = true;
    if (!this.entries || this.stale) await this.load(this.stale);
    if (this.signedOut()) return { status: 503, text: this.signedOutText() };
    if (!this.probe.module) return { status: 503, text: `Server access is not set up: ${this.probe.error ?? 'the Devolutions module is missing'}.` };
    if (!this.entries) return { status: 503, text: this.noList() };
    const found = this.findEntry(ref, agent);
    if ('error' in found) {
      this.addLog({ instance, entryName: ref, kind, detail: opts.command ?? `${opts.method ?? 'GET'} ${opts.path ?? ''}`, result: 'blocked', note: found.error });
      this.changed();
      return { status: 403, text: found.error };
    }
    const e = found.entry;
    const detail = kind !== 'api' ? String(opts.command ?? '') : `${(opts.method ?? 'GET').toUpperCase()} ${opts.path ?? ''}${opts.body ? ' ' + opts.body : ''}`;
    // A team that works on its own: only its servers, whatever else this agent may use. Nothing else is asked, it is refused.
    const team = this.teamScope(hubId);
    if (team) {
      const shell = kind === 'ps' ? 'powershell' : 'bash';
      const hop = kind === 'api' ? null : remoteHop(detail, '/', shell, { win: kind === 'ps' });
      const out = kind === 'api' ? undefined : outgoing(detail, '/', shell, kind === 'ps')[0];
      const why = found.unlisted || !team.servers.includes(e.id) || !this.forTeam(e) ? `${e.name} is not a server of this team` : kind === 'api' ? 'its team runs commands there, not calls of a web API' : hop ? `${hop} goes on to another computer` : out ? `it sends work out (${out.what}), which only the user does` : await this.notForTeam(e).then((no) => no || (this.teamScope(hubId)?.servers.includes(e.id) ? '' : `${e.name} is not a server of this team`));
      if (why) {
        this.addLog({ instance, entryName: e.name, kind, detail, result: 'blocked', note: `team "${team.name}" works on its own: ${why}` });
        this.changed();
        return { status: 403, text: `The team "${team.name}" works on its own, and only on the servers the user gave it: ${why}. Do not look for another way; when the work needs it, write it in your report. The user can give the team a server with "Works on its own" above the manager's chat.` };
      }
    }
    if (kind !== 'api' && !detail.trim()) return { status: 400, text: 'Send the command as the request body.' };
    if (kind === 'ps' && !isWinEntry(e)) return { status: 400, text: `${e.name} is not a Windows server. Use /access/ssh${e.type === 'WebBrowser' ? ' or /access/api' : ''}.` };
    if (kind === 'api' && !opts.path) return { status: 400, text: 'Add the header X-Path, for example /nodes.' };
    // With sudo, the account's password is in the shell while the command runs: nothing that reads the shell's variables.
    const leak = kind === 'ssh' && /(^|[^\w-])sudo\b/.test(detail) ? sudoLeak(detail) : null;
    if (leak) {
      this.addLog({ instance, entryName: e.name, kind, detail, result: 'blocked', note: 'sudo with ' + leak });
      this.changed();
      return { status: 400, text: `iAgentHub does not run this with sudo: ${leak}. Run sudo in a command that does not do that.` };
    }
    if (detail.length > MAX_DETAIL) {
      this.addLog({ instance, entryName: e.name, kind, detail, result: 'blocked', note: 'too long to show' });
      this.changed();
      return { status: 413, text: `This is ${detail.length} characters long. The user approves what they can read, so at most ${MAX_DETAIL} are allowed. Split it into smaller steps.` };
    }

    // What runs without asking (Settings → Server access):
    // - A server with a read-only account: every command that only reads runs as that account, never asking, whatever the
    //   server is set to, also inside an approval; the server itself refuses a change. X-Account: full asks instead.
    // - Read: what is proven to read runs; with no account, with the account from Remote Desktop Manager.
    // - Read and write: everything.
    // - A time the user approved ahead (night updates): changes in it run, for that task's instances only.
    // Anything else waits for the user.
    // ask: a workflow command with results of other steps in it; only what the read-only account may do runs unasked.
    const mode = found.unlisted || opts.ask ? 'ask' : this.modeOf(e.id);
    // An account iAgentHub made on the server comes first; otherwise the one a folder rule found for it.
    const ruled = found.unlisted || this.saved.ro?.[e.id] ? undefined : this.ruleFor(e.id, agent)?.account;
    const hasRo = !found.unlisted && (!!this.saved.ro?.[e.id] || !!ruled);
    const fullAsked = hasRo && !!opts.full;
    const check = mode === 'read' || hasRo;
    const notRead = check
      ? fullAsked
        ? 'it asks for the full account instead of the read-only one'
        : kind === 'ssh'
          ? readOnlyReason(detail, !!ruled)
          : kind === 'ps'
            ? await this.psReason(detail)
            : apiReadOnlyReason(opts.method)
      : undefined;
    const ro = hasRo && !ruled && notRead === null ? this.roFor(e.id, kind) : null;
    if (ro === 'locked') {
      this.addLog({ instance, entryName: e.name, kind, detail, result: 'error', note: 'the read-only key could not be unlocked' });
      this.changed();
      return { status: 503, text: `The read-only key for ${e.name} could not be unlocked on this computer, so nothing ran. Tell the user: they can remove the read-only account in iAgentHub → Settings → Server access and make it again.` };
    }
    const as: RoAs | null = ruled && notRead === null ? { roCred: ruled.id, roCredName: ruled.name, roCredGroup: ruled.group, roCredTags: ruled.tags ?? '', roName: e.name, roGroup: e.group } : ro;
    // On Ask, reading runs unasked only as the read-only account, never with the full one.
    const readUnasked = notRead === null && (mode === 'read' || mode === 'write' || !!as);
    const tg = !found.unlisted && !opts.ask && !readUnasked && mode !== 'write' ? this.timeGrantFor(hubId, e.id, agent) : undefined;
    // In a maintenance time: on the Proxmox host, only the snapshots of the VMs it maintains (and starting them).
    const sg = !tg && !found.unlisted && !opts.ask && !readUnasked && mode !== 'write' && kind === 'api' ? this.snapshotGrantFor(hubId, e.id, agent, opts.method, opts.path, opts.body) : undefined;
    const unasked = readUnasked
      ? `ran without asking (read-only${as ? ', as ' + ('roUser' in as ? as.roUser : 'roCred' in as ? `the account "${as.roCredName}"` : 'the read-only token') : ''})`
      : mode === 'write'
        ? 'ran without asking (read and write)'
        : team && !opts.ask
          ? `ran without asking (a server of the team "${team.name}", which works on its own)`
        : tg
          ? `ran in the time you approved for changes (until ${hhmm(tg.end)}${tg.scheduleName ? ', ' + tg.scheduleName : ''})`
          : sg
            ? `ran in the time you approved for changes (${sg.what}, until ${hhmm(sg.grant.end)}${sg.grant.scheduleName ? ', ' + sg.grant.scheduleName : ''})`
            : '';

    // A change nobody is asked about: the server is looked at right before it.
    if (team && unasked && !readUnasked) {
      const no = (await this.notForTeam(e, true)) || (this.teamScope(hubId)?.servers.includes(e.id) ? '' : `${e.name} is not a server of this team`);
      if (no) {
        this.addLog({ instance, entryName: e.name, kind, detail, result: 'blocked', note: `team "${team.name}" works on its own: ${no}` });
        this.changed();
        return { status: 403, text: `The team "${team.name}" works on its own, and this did not run: ${no}. Do not look for another way; write it in your report.` };
      }
    }

    // After a no, this instance does not ask again for a while; what runs as the read-only account asks nobody.
    const deniedUntil = this.denied.get(`${hubId}|${e.id}`);
    if (deniedUntil && deniedUntil > Date.now() && !(readUnasked && as)) return { status: 403, text: `The user said no to ${e.name}. Do not ask again unless the user asks you to.` };

    const match = crypto.createHash('sha256').update(`${kind}\n${detail}`).digest('hex');
    if (!unasked) {
      // ask: only an approval of exactly this command, never one for a time.
      const exact = !!opts.ask;
      let grant = this.activeGrant(hubId, e.id, match, exact);
      if (!grant) {
        const r = await this.waitForUser(
          { hubId, instance, entryId: e.id, entryName: e.name, host: e.host, kind, detail, agent, ...(found.unlisted ? { unlisted: true, ...(this.ruled().has(e.id) && !(this.saved.allowed ?? []).includes(e.id) ? { inRule: true } : {}) } : {}), ...(notRead ? { notReadOnly: notRead } : {}), ...(exact ? { exact: true } : {}) },
          match,
        );
        if (r === 'timeout') return { status: 202, text: `Waiting for the user to approve ${e.name} in iAgentHub${notRead ? ` (this is not only reading: ${notRead})` : ''}. Run the same request again to keep waiting.` };
        if (r === 'deny') return { status: 403, text: `The user said no to ${e.name}. Do not ask again unless the user asks you to.` };
        grant = this.activeGrant(hubId, e.id, match, exact);
        if (!grant) return { status: 403, text: 'The approval ended before the command ran.' };
      }
      if (grant.until === 0) this.grants = this.grants.filter((g) => g.id !== grant!.id);
    }
    // A workflow step that a jump or Stop has set back while it waited: nothing runs.
    if (opts.current && !opts.current()) return { status: 409, text: 'The workflow step no longer needs this command, so it did not run.' };

    // In an approved time (also on a server set to Read & write): before the first change on a server that is a VM,
    // iAgentHub makes its snapshot itself, and nothing changes there when the snapshot fails.
    let snapNote = '';
    const inTime = found.unlisted || readUnasked ? undefined : (tg ?? (mode === 'write' ? this.timeGrantFor(hubId, e.id, agent) : undefined));
    if (inTime) {
      if (!(inTime.usedBy ?? []).includes(hubId)) {
        (inTime.usedBy ??= []).push(hubId);
        this.save();
      }
      const snap = inTime.snapshots?.find((x) => x.serverId === e.id);
      if (snap && !inTime.snapOff && !(inTime.taken ?? []).includes(e.id)) {
        const why = notRead !== undefined ? notRead : kind === 'ssh' ? readOnlyReason(detail) : kind === 'ps' ? await this.psReason(detail) : apiReadOnlyReason(opts.method);
        if (why !== null) {
          const r = await this.ensureSnapshot(inTime, snap);
          if (!r.ok) {
            this.addLog({ instance, entryName: e.name, kind, detail, result: 'blocked', note: `no snapshot: ${r.error}` });
            this.changed();
            return {
              status: 409,
              text: `iAgentHub could not make the snapshot of VM ${snap.vmid} on ${snap.pveName} (${r.error}), so nothing was changed on ${e.name}. Do not change ${e.name} in this time; say so in your report. Reading still works.`,
            };
          }
          snapNote = r.note;
        }
      }
    }

    const timeout = Math.min(Math.max(Number(opts.timeout) || 120, 5), 600);
    // A PowerShell command that runs unasked is checked once more by the server's own PowerShell before it runs.
    // sudo in an agent's command, with the account from Remote Desktop Manager: sudo gets that account's password from
    // iAgentHub on its input (never in the command), so it works where sudo asks for one.
    const withSudo = kind === 'ssh' && !as && /(^|[^\w-])sudo\b/.test(detail);
    const res = await this.call(
      e,
      kind,
      { ...opts, ...(withSudo ? { command: agentSudo() + String(opts.command ?? ''), sudo: true } : {}), timeout, mustRead: readUnasked && mode !== 'write' },
      as,
    );
    if (!res.ok) {
      const changedKey = res.code === 'host-key-changed' || res.code === 'cert-changed';
      // The credential entry is not what the list said: the list is read again before it is used once more.
      if (res.code === 'ro-changed') this.stale = true;
      this.addLog({ instance, entryName: e.name, kind, detail, result: changedKey ? 'blocked' : 'error', note: res.error });
      this.changed();
      const extra = changedKey ? ' Tell the user. If the server was reinstalled, they can remove the remembered key in iAgentHub → Settings → Server access.' : res.code === 'ro-changed' ? ' Run it once more: iAgentHub reads the list again first.' : as && 'roCred' in as ? ` It was tried with the read-only account "${as.roCredName}", which the user\'s folder rule chose. With the header X-Account: full the user is asked to run it with the full account.` : '';
      return { status: changedKey ? 409 : 502, text: (res.error ?? 'It did not work.') + extra };
    }
    if (kind !== 'api') {
      const exit = Number(res.exitStatus ?? 0);
      this.addLog({ instance, entryName: e.name, kind, detail, result: 'ok', note: `exit ${exit}${unasked ? ' · ' + unasked : ''}` });
      this.changed();
      let text = String(res.output ?? '');
      if (res.error) text += (text ? '\n' : '') + '[stderr]\n' + String(res.error);
      if (text.length > 200_000) text = text.slice(0, 200_000) + '\n[output cut at 200 KB]';
      return { status: 200, text: `${snapNote ? snapNote + '\n' : ''}${text}${text.endsWith('\n') || !text ? '' : '\n'}[exit ${exit}]\n` };
    }
    const status = Number(res.status ?? 0);
    this.addLog({ instance, entryName: e.name, kind, detail, result: status >= 400 ? 'error' : 'ok', note: `HTTP ${status}${unasked ? ' · ' + unasked : ''}` });
    this.changed();
    let text = String(res.output ?? '');
    if (text.length > 200_000) text = text.slice(0, 200_000) + '\n[output cut at 200 KB]';
    return { status: 200, text: `${snapNote ? snapNote + '\n' : ''}[HTTP ${status}]\n${text}\n` };
  }

  /** Whether a PowerShell command only reads, by PowerShell's own parser (on this computer; the server checks again). */
  private async psReason(text: string): Promise<string | null> {
    const r = await this.helper({ action: 'pscheck', command: text }, 60_000);
    if (!r.ok) return `iAgentHub could not check it (${r.error ?? 'no answer'})`;
    return r.reason === null || r.reason === undefined || r.reason === '' ? null : String(r.reason);
  }

  /** What a reading command runs as on a server with a read-only account: its user and key or password, or its API token. */
  private roFor(id: string, kind: Kind): RoAs | 'locked' | null {
    const r = this.saved.ro?.[id];
    if (!r) return null;
    try {
      if (r.system === 'windows') return kind === 'ps' ? { roUser: r.user, roPass: safeStorage.decryptString(Buffer.from(r.key, 'base64')), roDomain: r.domain ?? '' } : null;
      if (kind === 'ssh') return { roUser: r.user, roKey: safeStorage.decryptString(Buffer.from(r.key, 'base64')) };
      if (kind === 'ps') return null;
      return r.token ? { token: `${r.token.id}=${safeStorage.decryptString(Buffer.from(r.token.secret, 'base64'))}` } : null;
    } catch {
      // Never quietly the full account instead.
      return 'locked';
    }
  }

  // ---------- a team that works on its own ----------

  /** The team of this chat when it works on its own; set by the app. It uses only its own servers, and those without asking. */
  teamScope: (hubId: string) => TeamScope | undefined = () => undefined;

  /** What each server is, as it said last. */
  private systems = new Map<string, { at: number; why: Promise<string> }>();
  /**
   * Why a team may not have this server, or ''. The server itself is asked: neither its name nor a missing read-only account
   * says whether it runs other machines. What can not be checked is not given. `fresh`: before a change, asked anew: it may
   * have become a host since.
   */
  private notForTeam(e: AccessEntry, fresh = false): Promise<string> {
    if (!this.forTeam(e)) return Promise.resolve('it runs other machines');
    const key = JSON.stringify([e.id, e.type, e.host, e.port]);
    const had = this.systems.get(key);
    if (had && !fresh && Date.now() - had.at < 10 * 60_000) return had.why;
    const p = this.roRun(e, isWinEntry(e) ? TEAM_WIN_PROBE : TEAM_PROBE, 'Checked whether it runs other machines, for a team').then(teamProbe);
    const why = p.catch((x: Error) => {
      this.systems.delete(key);
      return `iAgentHub could not check what it is (${x.message.slice(0, 300)})`;
    });
    this.systems.set(key, { at: Date.now(), why });
    return why;
  }
  async checkForTeam(ids: string[]): Promise<void> {
    if (ids.length && !this.entries) await this.load();
    const why = await Promise.all(
      ids.map(async (id) => {
        const e = this.entries?.find((x) => x.id === id);
        const no = e ? await this.notForTeam(e, true) : 'it is not in the list';
        return no && `${e?.name ?? id}: ${no}.`;
      }),
    );
    const bad = why.filter(Boolean);
    if (bad.length) throw new Error(`A team can not be given ${bad.length === 1 ? 'this server' : 'these servers'}. ${bad.join(' ')}`);
  }

  /** Never a host that runs other machines: who may change it can change all of them. */
  private forTeam(e: AccessEntry): boolean {
    const ro = this.saved.ro?.[e.id];
    return e.type !== 'WebBrowser' && ro?.system !== 'esxi' && !ro?.token;
  }

  /** The servers a team can be given: ticked here, and no hosts. */
  async teamServers(): Promise<{ id: string; name: string; host: string; group: string; agents: AgentKind[] }[]> {
    if (!(this.saved.allowed ?? []).length) return [];
    if (!this.entries) await this.load();
    return (this.saved.allowed ?? []).flatMap((id) => {
      const e = this.entries?.find((x) => x.id === id);
      return e && this.forTeam(e) ? [{ id, name: e.name, host: e.host, group: e.group, agents: this.agentsFor(id) }] : [];
    });
  }

  // ---------- the same read-only accounts on the user's other computers ----------

  /** How many accounts made here another computer could use. */
  /** Asks the connected computers anew which accounts they have, before one is made here. Set by the app. */
  roRecheck: () => Promise<void> = async () => {};

  roCount(): number {
    return Object.entries(this.saved.ro ?? {}).filter(([id, r]) => !r.from && (this.saved.allowed ?? []).includes(id)).length;
  }

  /** Which of these servers have an account made here: only that, no name and no key. */
  async roKnown(wanted: RoWanted[]): Promise<string[]> {
    if (!this.entries && wanted.length && this.roCount()) await this.load().catch(() => {});
    return wanted.slice(0, 5000).filter((w) => this.roMatch(w)).map((w) => w.id);
  }

  /** The account made here for a server of another computer: by the entry's id, or by the same address and port. */
  private roMatch(w: RoWanted): [string, SavedRo] | undefined {
    const own = Object.entries(this.saved.ro ?? {}).filter(([id, r]) => !r.from && (this.saved.allowed ?? []).includes(id));
    const at = own.filter(([id]) => {
      const e = this.entries?.find((x) => x.id === id);
      return !!w.host && !!e?.host && e.host.toLowerCase() === String(w.host).toLowerCase() && (e.port || 0) === (w.port || 0) && isWinEntry(e) === !!w.win;
    });
    return own.find(([id]) => id === w.id) ?? (at.length === 1 ? at[0] : undefined);
  }

  /** Servers here whose account is on another computer that does not share it (yet). Only in memory. */
  private roThere = new Map<string, { name: string; ids: string[]; locked: boolean }>();
  /** `locked`: that computer shares them, but can not unlock their keys now. */
  setRoThere(peerId: string, name: string, ids: string[], locked = false) {
    const was = this.roThere.get(peerId);
    if (JSON.stringify([was?.ids ?? [], !!was?.locked]) === JSON.stringify([ids, locked && ids.length > 0])) return;
    if (ids.length) this.roThere.set(peerId, { name, ids, locked });
    else this.roThere.delete(peerId);
    this.changed();
  }
  /** Forgets what computers said that are not paired any more. */
  keepRoThere(paired: Set<string>) {
    for (const id of [...this.roThere.keys()]) if (!paired.has(id)) this.setRoThere(id, '', []);
  }
  private roElsewhere(id: string): { peer: string; name: string; locked?: boolean } | undefined {
    if (this.saved.ro?.[id]) return undefined;
    for (const [peer, x] of this.roThere) if (x.ids.includes(id)) return { peer, name: x.name, ...(x.locked ? { locked: true } : {}) };
  }

  /** Changes when an account made here is added, removed or made again; empty without any. */
  roStamp(): string {
    const own = Object.entries(this.saved.ro ?? {}).filter(([id, r]) => !r.from && (this.saved.allowed ?? []).includes(id));
    if (!own.length) return '';
    return crypto.createHash('sha256').update(JSON.stringify(own.map(([id, r]) => [id, r.user, r.fp, r.at]).sort())).digest('hex').slice(0, 24);
  }

  /** The servers ticked here that have no account made here; `peerId`: also those whose account came from there. */
  roWanted(peerId: string): RoWanted[] {
    return (this.saved.allowed ?? [])
      .filter((id) => !this.saved.ro?.[id] || this.saved.ro[id].from?.id === peerId)
      .map((id) => {
        const e = this.entries?.find((x) => x.id === id);
        return { id, ...(e?.host ? { host: e.host, port: e.port || 0, win: isWinEntry(e) } : {}) };
      });
  }

  /** The accounts made here for these servers: by the entry's id, or, with another list there, by the same address and port. */
  async roGive(wanted: RoWanted[], to: string): Promise<RoGift[]> {
    const own = Object.entries(this.saved.ro ?? {}).filter(([id, r]) => !r.from && (this.saved.allowed ?? []).includes(id));
    if (!own.length) return [];
    if (!this.entries && wanted.some((w) => w.host && !own.some(([id]) => id === w.id))) await this.load().catch(() => {});
    const out: RoGift[] = [];
    for (const w of wanted.slice(0, 5000)) {
      const hit = this.roMatch(w);
      if (!hit) continue;
      const r = hit[1];
      const open = (x: string) => safeStorage.decryptString(Buffer.from(x, 'base64'));
      try {
        out.push({
          id: w.id, user: r.user, system: r.system, secret: open(r.key), body: r.body, fp: r.fp, at: r.at,
          ...(r.domain ? { domain: r.domain } : {}), ...(r.sid ? { sid: r.sid } : {}), ...(r.token ? { token: { id: r.token.id, secret: open(r.token.secret) } } : {}),
        });
      } catch {
        // It can not be unlocked here now: the other computer keeps the copy it may have.
        out.push({ id: w.id, user: r.user, system: r.system, secret: '', body: '', fp: r.fp, at: r.at, locked: true });
      }
    }
    // Asked for again every minute while one is locked: written down once.
    const same = JSON.stringify(out.map((x) => [x.id, x.fp, x.at, !!x.locked]));
    if (out.length && this.gave.get(to) !== same) this.addLog({ instance: 'iAgentHub', entryName: `${out.length} server${out.length === 1 ? '' : 's'}`, kind: 'access', detail: `Gave the read-only accounts made here to ${to}`, result: 'ok' });
    this.gave.set(to, same);
    return out;
  }
  /** What each computer was given last. */
  private gave = new Map<string, string>();

  /** Keeps what the other computer gave, sealed here, and forgets what it no longer gives. An account made here always stays. */
  roTake(from: { id: string; name: string }, gifts: RoGift[]): void {
    this.roStore(from, gifts);
    // An account that is there but could not be taken over is an account all the same: no second one is made. The same when
    // only the one before it is here: it was made again there, and the new one is still to come.
    const left = gifts.flatMap((g) => {
      if (!g || typeof g.id !== 'string' || !(this.saved.allowed ?? []).includes(g.id) || this.roMaking.has(g.id)) return [];
      const cur = this.saved.ro?.[g.id];
      return !cur || (cur.from?.id === from.id && (cur.fp !== g.fp || cur.at !== (Number(g.at) || 0))) ? [g.id] : [];
    });
    this.setRoThere(from.id, from.name, left, true);
  }
  /** Whether some of what that computer shares could not be taken over yet. */
  roLocked(peerId: string): boolean {
    return !!this.roThere.get(peerId)?.locked;
  }
  private roStore(from: { id: string; name: string }, gifts: RoGift[]): void {
    const ro = (this.saved.ro ??= {});
    const text = (x: unknown, max: number) => typeof x === 'string' && x.length > 0 && x.length <= max;
    const keep = new Set<string>();
    let got = 0;
    let gone = 0;
    if (gifts.length && !safeStorage.isEncryptionAvailable()) throw new Error('This computer can not keep the keys safely (no system key store), so the read-only accounts were not taken.');
    const seal = (x: string) => safeStorage.encryptString(x).toString('base64');
    for (const g of gifts) {
      // Only a server ticked here, by its own id; anything else that came is left out before it is looked at.
      if (!g || typeof g !== 'object' || typeof g.id !== 'string' || !/^[\w{}.:-]{1,100}$/.test(g.id) || g.id in Object.prototype || !(this.saved.allowed ?? []).includes(g.id)) continue;
      const cur = Object.hasOwn(ro, g.id) ? ro[g.id] : undefined;
      if (cur && cur.from?.id !== from.id) continue;
      if (this.roMaking.has(g.id)) continue;
      if (g.locked === true) {
        keep.add(g.id);
        continue;
      }
      try {
        if (!['linux', 'esxi', 'windows'].includes(g.system) || !text(g.secret, 20_000) || !text(g.fp, 200)) continue;
        const user = g.system === 'windows' ? cleanWinUser(g.user) : cleanRoUser(g.user);
        if (g.domain && !/^[\w.-]{1,64}$/.test(g.domain)) continue;
        if (g.token && (!/^[\w.-]+@[\w.-]+![\w.-]+$/.test(g.token.id) || !/^[\w-]{8,200}$/.test(g.token.secret))) continue;
        keep.add(g.id);
        const at = Number(g.at) || 0;
        if (cur && cur.fp === g.fp && cur.at === at && cur.user === user) continue;
        ro[g.id] = {
          user, system: g.system, key: seal(g.secret), body: String(g.body ?? '').slice(0, 5000), fp: g.fp, at, from,
          ...(g.domain ? { domain: g.domain } : {}), ...(g.sid && /^S-[\d-]+$/.test(g.sid) ? { sid: g.sid } : {}), ...(g.token ? { token: { id: g.token.id, secret: seal(g.token.secret) } } : {}),
        };
        got++;
      } catch {
        /* not a user name iAgentHub makes */
      }
    }
    for (const [id, r] of Object.entries(ro)) if (r.from?.id === from.id && !keep.has(id)) (delete ro[id], gone++);
    if (!got && !gone) return;
    this.save();
    const n = (x: number) => `${x} server${x === 1 ? '' : 's'}`;
    this.addLog({ instance: 'iAgentHub', entryName: n(got || gone), kind: 'access', detail: [got && `Got the read-only accounts of ${n(got)} from ${from.name}`, gone && `Forgot those of ${n(gone)} that ${from.name} no longer shares`].filter(Boolean).join('. '), result: 'ok' });
    this.changed();
  }

  /** The computers that accounts here came from. */
  roFrom(): { id: string; name: string }[] {
    return [...new Map(Object.values(this.saved.ro ?? {}).flatMap((r) => (r.from ? [[r.from.id, r.from] as const] : []))).values()];
  }

  /** The servers this agent has here, to tell which computer a request is for. None when the servers here can not be used. */
  async listed(agent: AgentKind): Promise<{ id: string; name: string; host: string }[]> {
    if (!this.entries) await this.load();
    return this.probe.module ? this.listFor(agent).map(({ id, name, host }) => ({ id, name, host })) : [];
  }

  /** Runs one SSH command, API call or PowerShell command through the helper, checking and remembering the server's key. */
  private async call(
    e: AccessEntry,
    kind: Kind,
    opts: { command?: string; method?: string; path?: string; body?: string; timeout: number; mustRead?: boolean; secret?: string; sudo?: boolean },
    as: RoAs | null = null,
  ): Promise<HelperResult> {
    const who = as ?? {};
    const timeout = opts.timeout;
    if (kind === 'ps') {
      // WinRM: Kerberos checks the server in a domain; otherwise Windows' own TrustedHosts or https decide, as for any PowerShell remoting.
      return this.helper(
        { action: 'ps', id: e.id, command: opts.command, timeout, mustRead: !!opts.mustRead, ...(opts.secret ? { secret: opts.secret } : {}), ...who },
        (timeout + 60) * 1000,
      );
    }
    const pins = (this.saved.pins ??= {});
    let res: HelperResult;
    let pinKey = '';
    if (this.saved.source) {
      // Devolutions Server: the address and port may be known only once the entry is read, so the helper picks
      // the remembered key by them, and the key is remembered by what it reports.
      const pick = (prefix: string, f: (v: { fp: string; keyName?: string }) => unknown) =>
        Object.fromEntries(Object.entries(pins).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, f(v)]));
      res =
        kind === 'ssh'
          ? await this.helper({ action: 'ssh', id: e.id, command: opts.command, timeout, ...(opts.sudo ? { sudo: true } : {}), ...who, pins: pick('ssh ', (v) => ({ fp: v.fp, keyName: v.keyName })) }, (timeout + 60) * 1000)
          : await this.helper({ action: 'api', id: e.id, method: opts.method, path: opts.path, body: opts.body, timeout, ...who, certPins: pick('tls ', (v) => v.fp) }, (timeout + 60) * 1000);
      pinKey = res.host ? `${kind === 'ssh' ? 'ssh' : 'tls'} ${String(res.host)}:${Number(res.port) || (kind === 'ssh' ? 22 : 8006)}` : '';
    } else if (kind === 'ssh') {
      const port = e.type === 'SSHShell' && e.port ? e.port : 22;
      pinKey = `ssh ${e.host}:${port}`;
      const pin = pins[pinKey];
      res = await this.helper({ action: 'ssh', id: e.id, command: opts.command, timeout, ...(opts.sudo ? { sudo: true } : {}), ...who, port, pin: pin ? { fp: pin.fp, keyName: pin.keyName } : null }, (timeout + 60) * 1000);
    } else {
      pinKey = `tls ${e.host}:${e.port || 8006}`;
      res = await this.helper({ action: 'api', id: e.id, method: opts.method, path: opts.path, body: opts.body, timeout, ...who, certPin: pins[pinKey]?.fp ?? null }, (timeout + 60) * 1000);
    }
    if (res.ok && res.fingerprint && pinKey && !pins[pinKey]) {
      pins[pinKey] = { fp: String(res.fingerprint), keyName: res.keyName ? String(res.keyName) : undefined, at: Date.now() };
      this.save();
    }
    return res;
  }

  // ---------- read-only accounts ----------

  /** Plans that were shown, by their number: a button runs exactly the plan above it, whatever another window shows since. */
  private roDrafts = new Map<string, RoDraft>();
  private keepPlan(draft: RoDraft): AccessRoPlan {
    for (const [k, d] of this.roDrafts) if (Date.now() - d.at > RO_DRAFT_MS || this.roDrafts.size > 20) this.roDrafts.delete(k);
    const id = crypto.randomUUID();
    this.roDrafts.set(id, draft);
    const { key: _k, tokenName: _t, at: _a, secret: _s, computer: _c, fp: _f, ...plan } = draft;
    return { ...plan, plan: id };
  }

  private roTag(): string {
    if (!this.saved.roTag) {
      this.saved.roTag = crypto.randomBytes(4).toString('hex');
      this.save();
    }
    return this.saved.roTag;
  }

  /** Runs one step of a plan with the account from Remote Desktop Manager, as the user asked for it in Settings. */
  private async roRun(e: AccessEntry, command: string, what: string, secret?: string, sudo = false): Promise<string> {
    const kind = isWinEntry(e) ? 'ps' : 'ssh';
    // A step that may need sudo gets the password of the account in Remote Desktop Manager as its first input line.
    const res = await this.call(e, kind, { command, timeout: 120, ...(secret ? { secret } : {}), ...(sudo && kind === 'ssh' ? { sudo: true } : {}) });
    const out = `${String(res.output ?? '')}${res.error ? '\n' + String(res.error) : ''}`;
    const failed = !res.ok || Number(res.exitStatus ?? 0) !== 0 || out.includes(RO_ERROR);
    this.addLog({ instance: 'You', entryName: e.name, kind, detail: what, result: failed ? 'error' : 'ok', note: res.ok ? `exit ${Number(res.exitStatus ?? 0)}` : res.error });
    this.changed();
    if (failed) {
      const said = out.match(new RegExp(`${RO_ERROR}: ([^\n]+)`))?.[1];
      const sudo = /incorrect password|Sorry, try again|no password was provided|a password is required|a terminal is required/.test(out)
        ? ' sudo did not take the password of the account in Remote Desktop Manager. Check the password saved with the entry.'
        : /is not in the sudoers|not allowed to (run|execute)|may not run sudo|sudo: (not found|command not found)|sudo: .*: not found/.test(out)
          ? ' The account in Remote Desktop Manager is not root and may not use sudo; use an entry that signs in as root or may use sudo.'
          : '';
      throw new Error(`${what} did not work: ${said ?? (res.ok ? out.trim().split('\n').slice(-3).join(' ').slice(0, 400) || `exit ${Number(res.exitStatus ?? 0)}` : res.error ?? 'no answer')}.${sudo}`);
    }
    return out;
  }

  private roEntry(id: string): AccessEntry {
    const e = this.entries?.find((x) => x.id === id);
    if (!e) throw new Error('This server is not in the list. Read the list again.');
    if (!(this.saved.allowed ?? []).includes(id)) throw new Error('Tick the server first.');
    if (e.type !== 'SSHShell' && e.type !== 'WebBrowser' && !isWinEntry(e) && !this.saved.source) throw new Error('A read-only account can be made on SSH, Proxmox (web) and Windows entries.');
    return e;
  }

  /**
   * What would run to make or remove the read-only account. Making it first checks the server with a command that only
   * reads (the system, root or not, Proxmox VE or not); nothing changes until roApply.
   */
  async roPlan(id: string, action: 'create' | 'remove', userRaw?: string): Promise<AccessRoPlan> {
    if (!this.entries) await this.load();
    const e = this.roEntry(id);
    const tag = this.roTag();
    const tokenName = `iagenthub-${tag}`;
    let draft: RoDraft;
    if (action === 'remove') {
      const r = this.saved.ro?.[id];
      if (!r) throw new Error('This server has no read-only account from this computer.');
      if (r.from) throw new Error(`This account was made on ${r.from.name}, which shares it with this computer. Remove it there, or turn off sharing there in Settings → Devices.`);
      if (r.system === 'windows') {
        const steps = [{ title: `Remove the Windows user ${r.user} and the profile folder Windows made for it`, script: winRemoveScript(r.user, r.sid ?? '') }];
        draft = { entryId: id, entryName: e.name, action, user: r.user, system: 'windows', pve: false, root: true, steps, tokenName, fp: r.fp, at: Date.now() };
        return this.keepPlan(draft);
      }
      const steps = [{ title: `Take this computer's key away from ${r.user}; when no computer has a key left, remove ${r.user}`, script: r.system === 'esxi' ? esxiRemoveScript(r.user, r.body) : linuxRemoveScript(r.user, r.body) }];
      if (r.token) steps.push({ title: `Remove this computer's Proxmox token; when none is left, remove the Proxmox user ${r.user}@pve`, script: pveTokenRemoveScript(r.user, tokenName) });
      draft = { entryId: id, entryName: e.name, action, user: r.user, system: r.system, pve: !!r.token, root: true, steps, tokenName, fp: r.fp, at: Date.now() };
    } else {
      if (this.saved.ro?.[id]) throw new Error('This server already has a read-only account from this computer. Remove it first to make another one.');
      if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer can not keep the key safely (no system key store), so no account is made.');
      await this.roFree(id);
      if (isWinEntry(e)) {
        const user = cleanWinUser(userRaw ?? this.saved.roUser ?? RO_DEFAULT_USER);
        const p = parseWinProbe(await this.roRun(e, WIN_PROBE, 'Checked Windows for a read-only account'));
        if ('error' in p) throw new Error(p.error);
        draft = {
          entryId: id,
          entryName: e.name,
          action,
          user,
          system: 'windows',
          version: p.version,
          pve: false,
          root: true,
          steps: [
            {
              title: `Make the local user ${user}: not an administrator, may sign in over WinRM, read event logs and performance counters. Its password is made on this computer and kept only here.`,
              script: winCreateScript(user),
            },
          ],
          secret: makeWinPassword(),
          computer: p.computer,
          tokenName,
          at: Date.now(),
          untested: 'Not tried on a real Windows server yet.',
        };
        return this.keepPlan(draft);
      }
      const user = cleanRoUser(userRaw ?? this.saved.roUser ?? RO_DEFAULT_USER);
      const out = await this.roRun(e, RO_PROBE, 'Checked the system for a read-only account');
      const p = parseProbe(out);
      if ('error' in p) throw new Error(p.error);
      const key = makeRoKey(`${user}-${tag}`);
      const steps = [
        {
          title:
            p.kind === 'esxi'
              ? `Make the ESXi user ${user} with the ReadOnly role and add this computer's key`
              : `Make the user ${user} (no password, no sudo, may read logs) and add this computer's key`,
          script: p.kind === 'esxi' ? esxiCreateScript(user, key.publicKey, key.body) : linuxCreateScript(user, key.publicKey, key.body),
        },
      ];
      if (p.pve) steps.push({ title: `Make the Proxmox user ${user}@pve with the PVEAuditor role (reads everything, changes nothing) and an API token for this computer`, script: pveTokenScript(user, tokenName) });
      draft = {
        entryId: id,
        entryName: e.name,
        action,
        user,
        system: p.kind,
        pve: p.pve,
        root: p.root,
        steps,
        key,
        tokenName,
        at: Date.now(),
        ...(p.kind === 'esxi' ? { untested: 'Not tried on a real VMware ESXi yet. Some ESXi versions only let accounts with shell access sign in over SSH.' } : {}),
      };
    }
    return this.keepPlan(draft);
  }

  /** Servers whose account is being made or removed now: one thing at a time, and none is taken over from another computer meanwhile. */
  private roMaking = new Set<string>();
  /** Throws when the server has an account by now, here or on another computer of the user. */
  private async roFree(id: string) {
    await this.roRecheck();
    this.roTaken(id);
  }
  private roTaken(id: string) {
    const there = this.roElsewhere(id);
    if (there?.locked) throw new Error(`${there.name} already made a read-only account on this server and shares it, but can not unlock its key right now. No second one is made. Unlock ${there.name} (its key store), then try again.`);
    if (there) throw new Error(`${there.name} already made a read-only account on this server. Close this and press "Use the account from ${there.name}", so no second one is made.`);
    const has = this.saved.ro?.[id];
    if (has) throw new Error(has.from ? `This server just got the read-only account from ${has.from.name}, so no second one is made. Close this.` : 'This server already has a read-only account from this computer.');
  }

  /** Runs this plan, as it was shown, then checks the new account by signing in with its key. */
  async roApply(id: string, defaultName: boolean, plan: string): Promise<AccessState> {
    const d = this.roDrafts.get(plan);
    // Used once, whatever comes of it.
    this.roDrafts.delete(plan);
    if (!d || d.entryId !== id || Date.now() - d.at > RO_DRAFT_MS) throw new Error('Show the plan again; it is no longer current.');
    const busy = () => {
      if (this.roMaking.has(id)) throw new Error('The account of this server is being made or removed right now. Wait for that, then show the plan again.');
    };
    busy();
    // It may have got one while the plan was open.
    if (d.action === 'create') await this.roFree(id);
    busy();
    // From here on nothing else changes the account of this server until this is done.
    this.roMaking.add(id);
    try {
      if (d.action === 'create') this.roTaken(id);
      return await this.roRunPlan(d, defaultName);
    } finally {
      this.roMaking.delete(id);
      this.emit('roMade');
    }
  }

  private async roRunPlan(d: RoDraft, defaultName: boolean): Promise<AccessState> {
    const id = d.entryId;
    const e = this.roEntry(id);
    if (d.action === 'remove') {
      const r = this.saved.ro?.[id];
      if (!r || r.from || r.fp !== d.fp) throw new Error('This account changed since the plan was shown. Show the plan again.');
      for (const s of d.steps) await this.roRun(e, s.script, s.title, undefined, d.system === 'linux');
      // Only the one that was removed.
      if (this.saved.ro?.[id]?.fp === d.fp) delete this.saved.ro![id];
      this.save();
      this.changed();
      return this.state();
    }
    if (d.system === 'windows') return this.roApplyWin(e, d, defaultName);
    const key = d.key!;
    await this.roRun(e, d.steps[0].script, d.steps[0].title, undefined, d.system === 'linux');
    const undo = async (why: string): Promise<never> => {
      try {
        await this.roRun(e, d.system === 'esxi' ? esxiRemoveScript(d.user, key.body) : linuxRemoveScript(d.user, key.body), `Took the key away again`, undefined, d.system !== 'esxi');
      } catch {
        /* the reason below matters more */
      }
      throw new Error(why);
    };
    const check = await this.call(e, 'ssh', { command: RO_VERIFY, timeout: 60 }, { roUser: d.user, roKey: key.privateKey });
    const out = String(check.output ?? '');
    if (!check.ok || !verifyOk(out, d.user)) await undo(`Signing in as ${d.user} with the new key did not work (${check.ok ? out.trim().slice(0, 200) || 'no answer' : check.error}), so the key was taken away again.`);
    let token: SavedRo['token'];
    if (d.pve) {
      const t = parsePveToken(await this.roRun(e, d.steps[1].script, d.steps[1].title, undefined, true));
      if (!t) await undo('Proxmox did not give a token back.');
      token = { id: t!.id, secret: safeStorage.encryptString(t!.secret).toString('base64') };
    }
    (this.saved.ro ??= {})[id] = {
      user: d.user,
      system: d.system,
      key: safeStorage.encryptString(key.privateKey).toString('base64'),
      body: key.body,
      fp: key.fp,
      ...(token ? { token } : {}),
      at: Date.now(),
    };
    if (defaultName) this.saved.roUser = d.user;
    this.save();
    this.addLog({ instance: 'You', entryName: e.name, kind: 'access', detail: `Reading commands now run as ${d.user}${token ? ', and web API reads with its token' : ''}`, result: 'approved' });
    this.changed();
    return this.state();
  }

  /** Windows: makes the user, signs in as it over WinRM to check it is not an administrator, then keeps its password sealed. */
  private async roApplyWin(e: AccessEntry, d: RoDraft, defaultName: boolean): Promise<AccessState> {
    const secret = d.secret!;
    await this.roRun(e, d.steps[0].script, d.steps[0].title, secret);
    const check = await this.call(e, 'ps', { command: WIN_VERIFY, timeout: 60 }, { roUser: d.user, roPass: secret, roDomain: d.computer! });
    const sid = check.ok ? winVerifyOk(String(check.output ?? ''), d.user) : null;
    if (!sid) {
      try {
        await this.roRun(e, winRemoveScript(d.user, ''), 'Removed the user again');
      } catch {
        /* the reason below matters more */
      }
      const why = check.ok ? String(check.output ?? '').trim().slice(0, 200) || 'no answer' : check.error;
      const policy = check.code === 'auth' ? ' The server may keep local users from signing in over the network (a security policy), or WinRM may not let Remote Management Users in.' : '';
      throw new Error(`Signing in as ${d.user} over WinRM did not work (${why}), so the user was removed again.${policy}`);
    }
    (this.saved.ro ??= {})[e.id] = { user: d.user, system: 'windows', key: safeStorage.encryptString(secret).toString('base64'), body: '', fp: sid, sid, domain: d.computer, at: Date.now() };
    if (defaultName) this.saved.roUser = d.user;
    this.save();
    this.addLog({ instance: 'You', entryName: e.name, kind: 'access', detail: `Reading commands now run as ${d.user}`, result: 'approved' });
    this.changed();
    return this.state();
  }

  async openInRdm(entryId: string) {
    const r = await this.helper({ action: 'open', id: entryId }, 60_000);
    if (!r.ok) throw new Error(r.error ?? 'Could not open the entry.');
  }

  // ---------- installing ----------

  /** Installs one part, or everything this system still needs ('all'), each the way it is done on this system. */
  async install(part: AccessPart | 'all', log: (l: string) => void): Promise<AccessState> {
    const parts = part === 'all' ? this.missing() : [part];
    // On a Mac the program itself is downloaded by hand: last, so the rest is ready.
    const byHand = !isWin && parts.includes('rdm');
    try {
      for (const p of parts) if (p !== 'rdm' || isWin) await this.installPart(p, log);
    } catch (e) {
      // What did get installed shows.
      this.stopWorker();
      await this.load(true).catch(() => {});
      throw e;
    }
    // The open helper may still run with the older PowerShell, or without the new modules.
    this.stopWorker();
    const st = await this.load(true);
    if (byHand && this.state().rdmApp === false) {
      await shell.openExternal('https://devolutions.net/remote-desktop-manager/download/');
      log('The download page of Remote Desktop Manager is open in your browser. Install it, open it once, then press "Read the list again".');
    }
    return st;
  }

  /** What is missing for the place the servers come from, in the order it has to be installed. */
  private missing(): AccessPart[] {
    const st = this.state();
    const out: AccessPart[] = [];
    if (!this.saved.source && st.rdmApp === false) out.push('rdm');
    if (!st.pwsh || st.pwshOld) out.push('pwsh');
    if (!st.module) out.push('module');
    if (!st.poshSsh) out.push('poshSsh');
    if (st.winRm === false) out.push('winRm');
    return out;
  }

  private async installPart(part: AccessPart, log: (l: string) => void) {
    if (part === 'rdm') {
      await this.exec('winget', ['install', '--id', 'Devolutions.RemoteDesktopManager', '-e', '--accept-source-agreements', '--accept-package-agreements', '--disable-interactivity'], log);
      log('Open Remote Desktop Manager once so it creates its data source, then press "Read the list again".');
    } else if (part === 'pwsh') {
      if (isWin) await this.exec('winget', ['install', '--id', 'Microsoft.PowerShell', '-e', '--accept-source-agreements', '--accept-package-agreements', '--disable-interactivity'], log);
      else
        await installOwnPwsh(ownPwshDir, {
          platform: process.platform,
          arch: process.arch,
          fetch: (url) => fetch(url, { headers: { 'User-Agent': 'iAgentHub' }, redirect: 'follow' }),
          run: (file, args) => this.exec(file, args, log),
          log,
        });
    } else {
      const pwsh = findPwsh();
      if (!pwsh) throw new Error('Install PowerShell 7 first.');
      const mod = MODULES[part];
      const script = `$ProgressPreference='SilentlyContinue'; Install-Module ${mod} -Scope CurrentUser -Force -AllowClobber -Repository PSGallery -ErrorAction Stop; 'Installed ' + (Get-Module -ListAvailable ${mod} | Select-Object -First 1).Version`;
      await this.exec(pwsh, ['-NoProfile', '-NonInteractive', '-Command', script], log);
    }
  }

  private exec(file: string, args: string[], log: (l: string) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      log(`> ${path.basename(file)} ${args.join(' ')}`);
      const p = spawn(file, args, { windowsHide: true });
      const on = (b: Buffer) =>
        b
          .toString('utf8')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .forEach(log);
      p.stdout.on('data', on);
      p.stderr.on('data', on);
      p.on('error', (e) => reject(e));
      p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`It stopped with code ${code}. See the log below.`))));
    });
  }

  // ---------- helper ----------

  private ensureHelper() {
    let cur = '';
    try {
      cur = fs.readFileSync(this.helperFile, 'utf8');
    } catch {
      /* not written yet */
    }
    // Written again whenever it differs, so a changed copy is never run.
    if (cur !== HELPER) fs.writeFileSync(this.helperFile, HELPER, 'utf8');
  }

  /**
   * Commands go to a helper that stays open for a few minutes, so Remote Desktop Manager is opened once
   * (about 7 seconds) instead of for every command. Reading the server list always starts a fresh one.
   */
  private sourceState(): AccessSource {
    const s = this.saved.source;
    return s ? { kind: 'dvls', url: s.url, signedIn: !this.signedOut() } : { kind: 'rdm' };
  }

  /** The running sign-in to the chosen Devolutions Server; null: the user has to sign in in the browser first. */
  private session: DvlsSession | null = null;
  /** A sign-in the user has open in the browser now. */
  private signing: { session: DvlsSession; link?: string } | null = null;

  private signedOut(): boolean {
    return !!this.saved.source && !this.session && !this.fakeList;
  }

  private signedOutText(): string {
    const host = this.saved.source ? new URL(this.saved.source.url).host : '';
    return `The user is not signed in to Devolutions Server (${host}). Tell the user to sign in: iAgentHub → Settings → Server access → Sign in in the browser. Do not try again before that.`;
  }

  /** The sign-in ended: said in the window; iAgentHub never opens the browser by itself. */
  private endSession(error?: string) {
    const s = this.session;
    if (!s) return;
    this.session = null;
    // A command that already runs on a server is finished.
    s.retire(error);
    this.probe = { ...this.probe, dataSource: '', error: error || 'The sign-in to Devolutions Server has ended.' };
    this.changed();
  }

  /**
   * Chooses where the servers come from. 'rdm' goes back to Remote Desktop Manager on this computer, exactly as before.
   * A Devolutions Server is signed in to in the browser and read first; it is saved only when that worked.
   */
  async setSource(input: { kind?: string; url?: string }): Promise<AccessState> {
    if (input.kind === 'rdm') {
      this.cancelSignIn();
      this.newSource();
      this.session?.retire();
      this.session = null;
      delete this.saved.source;
      delete this.saved.hubGone;
      this.save();
      this.stopWorker();
      this.entries = null;
      return this.load(true);
    }
    if (input.kind !== 'dvls') throw new Error('Choose Remote Desktop Manager or Devolutions Server.');
    const url = cleanSourceUrl(input.url);
    if (this.signing) throw new Error('A sign-in is already open in your browser. Finish it there, or cancel it here first.');
    let p: HelperResult;
    let session: DvlsSession | null = null;
    const no = this.sourceNo;
    // With the test list (only when run from source), the sign-in is made up too and nothing is started.
    if (this.fakeList) p = { ok: true, module: true, poshSsh: true, dataSource: `Devolutions Server (${new URL(url).host})`, entries: this.entries ?? [], accounts: this.accounts };
    else {
      const pwsh = findPwsh();
      if (!pwsh) throw new Error('PowerShell 7 is not installed. Install it under What this needs first.');
      this.ensureHelper();
      const s: DvlsSession = this.newSession(pwsh, url);
      session = s;
      const signing: NonNullable<AccessManager['signing']> = { session: s };
      this.signing = signing;
      this.changed();
      try {
        p = await s.signIn((link) => {
          signing.link = link;
          this.emit('signInLink', link);
          this.changed();
        });
      } finally {
        this.signing = null;
        this.changed();
      }
      const error = !p.ok ? p.error || 'The sign-in did not work.' : p.moduleError ? String(p.moduleError) : !p.module ? 'The Devolutions PowerShell module is not installed. Install it under What this needs first.' : !s.alive ? 'The sign-in has ended.' : no !== this.sourceNo ? 'The sign-in was cancelled.' : '';
      if (error) {
        s.stop();
        throw new Error(error);
      }
    }
    this.newSource();
    this.session?.retire();
    this.session = session;
    this.saved.source = { kind: 'dvls', url };
    delete this.saved.hubGone;
    this.save();
    this.stopWorker();
    this.probed = true;
    this.probe = { module: true, poshSsh: !!p.poshSsh, winRm: !!p.winRm, dataSource: String(p.dataSource ?? '') };
    this.entries = Array.isArray(p.entries) ? (p.entries as AccessEntry[]).sort((a, b) => byName(a.group, b.group) || byName(a.name, b.name)) : [];
    this.accounts = Array.isArray(p.accounts) ? (p.accounts as AccessAccount[]) : [];
    this.listAt = Date.now();
    this.stale = false;
    this.remember();
    this.endUncovered('the servers come from another source now');
    const st = this.state(true);
    this.emit('changed', st);
    this.emit('signedIn');
    return st;
  }

  /** The user does not want to finish the sign-in in the browser. */
  cancelSignIn(): AccessState {
    this.signing?.session.stop('The sign-in was cancelled.');
    return this.state();
  }

  private newSession(pwsh: string, url: string): DvlsSession {
    const s: DvlsSession = new DvlsSession(pwsh, this.helperFile, url, () => {
      if (this.session === s) this.endSession('The program that kept the sign-in to Devolutions Server stopped.');
    });
    return s;
  }

  /** Troubleshooting a Devolutions Server: the field names it returns for one entry, never their values. */
  async inspectSource(): Promise<HelperResult> {
    if (!this.saved.source) throw new Error('Only for a Devolutions Server.');
    if (this.fakeList) return { ok: true, count: this.entries?.length ?? 0, listFields: ['id: String', 'name: String'], entryFields: ['Host: String'], secretFields: [], found: { host: true, user: true } };
    return this.helper({ action: 'inspect' }, 180_000);
  }

  private async helper(input: Record<string, unknown>, timeoutMs: number): Promise<HelperResult> {
    // The PowerShell check runs for real in tests too: it connects nowhere and reads nothing from Remote Desktop Manager.
    if (this.fakeList && input.action !== 'pscheck') return fakeAnswer(input);
    // The PowerShell check needs no sign-in and runs in a helper of its own.
    if (!this.saved.source || input.action === 'pscheck') return this.helperNow(input, timeoutMs);
    const s = this.session;
    // Signed out: reading the list still tells which parts are installed; it signs in nowhere.
    if (!s) return input.action === 'probe' ? this.helperOnce({ ...input, source: this.saved.source }, timeoutMs) : { ok: false, error: this.signedOutText(), code: 'source-auth' };
    const r = await s.call(input, timeoutMs);
    if (r.code !== 'source-auth') return r;
    const error = String(r.moduleError || r.error || 'The sign-in to Devolutions Server has ended.');
    // Only the sign-in this request used: the user may have signed in again meanwhile.
    if (this.session === s) this.endSession(error);
    return input.action === 'probe' ? r : { ok: false, error: `${error} ${this.signedOutText()}`, code: 'source-auth' };
  }

  private async helperNow(input: Record<string, unknown>, timeoutMs: number): Promise<HelperResult> {
    if (input.action === 'probe' || this.worker?.busy) return this.helperOnce(input, timeoutMs);
    const r = await this.helperWorker(input, timeoutMs);
    // The open helper may not know an entry added since it started.
    if (r.code === 'no-entry' || r.code === 'worker') {
      this.stopWorker();
      return this.helperOnce(input, timeoutMs);
    }
    return r;
  }

  private worker: { p: ChildProcessWithoutNullStreams; busy: boolean; buf: string; done?: (r: HelperResult) => void; idle?: NodeJS.Timeout } | null = null;

  private stopWorker() {
    const w = this.worker;
    this.worker = null;
    if (!w) return;
    if (w.idle) clearTimeout(w.idle);
    try {
      w.p.stdin.end();
      w.p.kill();
    } catch {
      /* already gone */
    }
  }

  private helperWorker(input: Record<string, unknown>, timeoutMs: number): Promise<HelperResult> {
    return new Promise((resolve) => {
      const pwsh = findPwsh();
      if (!pwsh) return resolve({ ok: false, error: 'PowerShell 7 is not installed.', code: 'no-pwsh' });
      if (!this.worker) {
        try {
          this.ensureHelper();
        } catch (e) {
          return resolve({ ok: false, error: `Could not write the helper: ${(e as Error).message}` });
        }
        const p = spawn(pwsh, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.helperFile, 'serve'], { windowsHide: true });
        const w: NonNullable<AccessManager['worker']> = { p, busy: false, buf: '' };
        this.worker = w;
        p.stdout.on('data', (b: Buffer) => {
          w.buf += b.toString('utf8');
          let nl: number;
          while ((nl = w.buf.indexOf('\n')) >= 0) {
            const line = w.buf.slice(0, nl).trim();
            w.buf = w.buf.slice(nl + 1);
            if (!line.startsWith('@@HUB@@')) continue;
            let r: HelperResult;
            try {
              r = JSON.parse(line.slice(7)) as HelperResult;
            } catch {
              r = { ok: false, error: 'The helper gave an answer iAgentHub could not read.' };
            }
            const done = w.done;
            w.done = undefined;
            done?.(r);
          }
        });
        p.stderr.on('data', () => undefined);
        const gone = () => {
          if (this.worker === w) this.worker = null;
          const done = w.done;
          w.done = undefined;
          done?.({ ok: false, error: 'The helper stopped.', code: 'worker' });
        };
        p.on('error', gone);
        p.on('close', gone);
      }
      const w = this.worker;
      if (w.idle) clearTimeout(w.idle);
      w.busy = true;
      const t = setTimeout(() => {
        w.done = undefined;
        this.stopWorker();
        resolve({ ok: false, error: 'It took too long and was stopped.', code: 'timeout' });
      }, timeoutMs);
      w.done = (r) => {
        clearTimeout(t);
        w.busy = false;
        w.idle = setTimeout(() => this.stopWorker(), 3 * 60_000);
        w.idle.unref();
        resolve(r);
      };
      w.p.stdin.write(JSON.stringify(input) + '\n', 'utf8');
    });
  }

  private helperOnce(input: Record<string, unknown>, timeoutMs: number): Promise<HelperResult> {
    return new Promise((resolve) => {
      const pwsh = findPwsh();
      if (!pwsh) return resolve({ ok: false, error: 'PowerShell 7 is not installed.', code: 'no-pwsh' });
      try {
        this.ensureHelper();
      } catch (e) {
        return resolve({ ok: false, error: `Could not write the helper: ${(e as Error).message}` });
      }
      const p = spawn(pwsh, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.helperFile], { windowsHide: true });
      let out = '';
      let err = '';
      const t = setTimeout(() => {
        p.kill();
        resolve({ ok: false, error: 'It took too long and was stopped.', code: 'timeout' });
      }, timeoutMs);
      p.stdout.on('data', (b: Buffer) => {
        out += b.toString('utf8');
        if (out.length > 64 * 1024 * 1024) p.kill();
      });
      p.stderr.on('data', (b: Buffer) => {
        err += b.toString('utf8');
      });
      p.on('error', (e) => {
        clearTimeout(t);
        resolve({ ok: false, error: e.message });
      });
      p.on('close', () => {
        clearTimeout(t);
        const i = out.lastIndexOf('@@HUB@@');
        if (i < 0) return resolve({ ok: false, error: short(err || out || 'The helper gave no answer.', 600) });
        try {
          resolve(JSON.parse(out.slice(i + 7).trim()) as HelperResult);
        } catch {
          resolve({ ok: false, error: 'The helper gave an answer iAgentHub could not read.' });
        }
      });
      p.stdin.end(JSON.stringify(input), 'utf8');
    });
  }
}

/**
 * Commands that would read Remote Desktop Manager passwords directly, or change iAgentHub's access files.
 * The hub's PreToolUse hook refuses them, so Claude goes through the approval instead.
 */
const BLOCKED = [
  /Get-RDM\w*(Password|Credential)/i,
  /Get-RDMEntry(Password|Credentials)/i,
  /Get-DSPam(Password|Credential)/i,
  /ClearTextPassword|PasswordResolved|SensitiveResolved/i,
  /access-helper\.ps1/i,
  /Devolutions[\\/]+RemoteDesktopManager[\\/].*\.(db|cfg|cfgx|xml)/i,
];

export type GuardResult = { decision: 'deny' | 'ask'; reason: string } | null;

const slashes = (x: string) => x.replace(/[\\/]+/g, '/');
const fold = (x: string) => (process.platform === 'linux' ? x : x.toLowerCase());

/** One spelling for a path: no \\?\ in front, no stream name (file.json::$DATA) and no dots or spaces at the end (Windows ignores them). */
function plainPath(p: string, cwd: string): string {
  let x = p.trim();
  const fromNetwork = isWin && /^[\\/]{2}/.test(x);
  // A network or device path with one separator between its parts, as Windows reads it (\\\\host//C$ is \\host\C$).
  if (isWin && /^[\\/]{2}/.test(x)) x = '\\\\' + x.replace(/^[\\/]+/, '').replace(/[\\/]+/g, '\\');
  // \\?\ and \\.\ before a drive are that drive, \\?\UNC\host\share is \\host\share; other device paths stay as
  // they are, so the guard asks for them.
  x = x.replace(/^[\\/]{2}[?.][\\/](?=[a-z]:)/i, '').replace(/^[\\/]{2}\?[\\/]UNC[\\/]/i, '\\\\');
  // A share of this computer's own drive (\\localhost\C$) is that drive.
  if (isWin) {
    const own = new RegExp(`^[\\\\/]{2}(?:localhost|127\\.0\\.0\\.1|\\[?::1\\]?|${os.hostname().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})[\\\\/]([a-z])\\$(?=$|[\\\\/])`, 'i');
    x = x.replace(own, (_m, d: string) => d + ':');
  }
  // \\localhost\C$, \\?\C: and \\.\C: are the root of the drive, not its current folder.
  if (fromNetwork && /^[a-z]:$/i.test(x)) x += '\\';
  // ~ is the home folder, as a shell or an agent's tool reads it.
  if (/^~(?=$|[\\/])/.test(x)) x = os.homedir() + x.slice(1);
  if (isNetworkPath(x)) return x;
  // . and .. first, then on Windows a stream name (name:stream) and dots and spaces at the end come off each name
  // (never from . or .., which are gone by then).
  x = path.resolve(cwd ? plainPath(cwd, '') : process.cwd(), x);
  if (isWin) x = x.split(/[\\/]/).map((c, i) => (i === 0 ? c : c.split(':')[0].replace(/[. ]+$/, '') || c)).join('\\');
  return x;
}

/** The same file, also through a link, a short name or another spelling. */
function sameFile(a: string, b: string): boolean {
  if (fold(slashes(a)) === fold(slashes(b))) return true;
  if (isNetworkPath(a)) return false;
  try {
    const x = fs.statSync(a, { bigint: true });
    const y = fs.statSync(b, { bigint: true });
    if (x.ino !== 0n && x.ino === y.ino && x.dev === y.dev) return true;
  } catch {
    /* one of them is not there: compare where it would be */
  }
  try {
    const at = (f: string) => fold(slashes(path.join(fs.realpathSync.native(path.dirname(f)), path.basename(f))));
    return at(a) === at(b);
  } catch {
    return false;
  }
}

/** The protected file names a shell command names, for the question to the user. */
function named(input: Record<string, unknown>, files: string[]): string {
  const flat = slashes(String(input.command ?? '')).toLowerCase();
  const names = [...new Set(files.map((f) => path.basename(f).toLowerCase()))].filter((b) => new RegExp(`(^|[^\\w.-])${b.replace(/[.]/g, '\\.')}(?![\\w-])`).test(flat));
  return names.join(' or ') || 'a file iAgentHub protects';
}

/** What a tool call on a file or a shell command does with the protected files. */
function touches(tool: string, input: Record<string, unknown>, cwd: string, files: string[]): 'yes' | 'maybe' | null {
  if (tool === 'Bash' || tool === 'PowerShell') {
    const flat = slashes(String(input.command ?? '')).toLowerCase();
    let maybe = '';
    for (const f of files) {
      const base = path.basename(f).toLowerCase();
      const dir = path.dirname(f);
      if (flat.includes(slashes(f).toLowerCase()) || flat.includes(`${path.basename(dir).toLowerCase()}/${base}`)) return 'yes';
      const named = new RegExp(`(^|[^\\w.-])${base.replace(/[.]/g, '\\.')}(?![\\w-])`).test(flat);
      if (!named) continue;
      // Run in that folder, or a name only iAgentHub uses.
      if ((cwd && sameFile(cwd, dir)) || base.startsWith('access-')) return 'yes';
      // Named alone, it may be a file of the same name in a project: the user decides.
      maybe = base;
    }
    return maybe ? 'maybe' : null;
  }
  for (const v of [input.file_path, input.path, input.notebook_path, ...(Array.isArray(input.paths) ? input.paths : [])]) {
    if (typeof v !== 'string' || !v) continue;
    const full = plainPath(v, cwd);
    if (files.some((f) => sameFile(full, f) || (tool === 'Grep' && sameFile(full, path.dirname(f))))) return 'yes';
  }
  if (tool === 'Grep' && !input.path && cwd && files.some((f) => sameFile(cwd, path.dirname(f)))) return 'yes';
  return null;
}

export function guardToolUse(p: Record<string, unknown>, protectedFiles: string[] = [], writeProtected: string[] = []): GuardResult {
  const tool = String(p.tool_name ?? '');
  if (isMailSend(tool))
    return { decision: 'ask', reason: 'iAgentHub: this sends an email. Check the recipients, subject and text, then allow it only if it is right.' };
  const input = (p.tool_input ?? {}) as Record<string, unknown>;
  // Any network or device path (\\host\share, \\?\…, \\.\…) that is not this computer's own drive: where it ends
  // is not known here (it may be this computer under another name), so a file tool or search on it asks. Each path is
  // read as the tool reads it, a search with no path looks in the chat's folder, and a Glob pattern that starts with
  // its own folder counts up to its first wildcard.
  const fileTool = ['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Grep', 'Glob'].includes(tool);
  const where = [input.file_path, input.path, input.notebook_path, ...(Array.isArray(input.paths) ? input.paths : [])].filter((v): v is string => typeof v === 'string' && !!v.trim());
  if ((tool === 'Grep' || tool === 'Glob') && !(typeof input.path === 'string' && input.path.trim()) && typeof p.cwd === 'string' && p.cwd) where.push(p.cwd);
  if (tool === 'Glob' && typeof input.pattern === 'string') {
    const pat = input.pattern.trim();
    if (/^(?:[\\/]|[a-z]:|~)/i.test(pat)) where.push(pat.split(/[*?[{]/)[0] || pat);
  }
  const viaAdminShare = fileTool && where.some((v) => isNetworkPath(plainPath(v, typeof p.cwd === 'string' ? p.cwd : '')));
  // A Gemini tool whose files iAgentHub can not tell for sure: refused when it names a protected file, else it asks.
  const unclear: GuardResult = p.gemini_nopath === true
    ? { decision: 'ask', reason: 'iAgentHub: it can not see which file this Gemini tool uses. Allow it only if you know it is not a file of iAgentHub or Remote Desktop Manager.' }
    : null;
  let text = '';
  if (tool === 'Bash' || tool === 'PowerShell') text = String(input.command ?? '');
  else if (['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Grep', 'Glob'].includes(tool)) text = [input.file_path, input.path, input.pattern, input.notebook_path, ...(Array.isArray(input.paths) ? input.paths : [])].filter((x) => typeof x === 'string' && x).join(' ');
  else return unclear;
  if (!text) return unclear;
  if ((tool === 'Bash' || tool === 'PowerShell') && /--web-(?:setup|passkey|off)\b/i.test(text) && /iagenthub/i.test(text))
    return { decision: 'ask', reason: 'iAgentHub: this can change who may sign in to iAgentHub in the browser. Allow it only if you asked for that.' };
  const cwd = typeof p.cwd === 'string' ? p.cwd : '';
  const reads = ['Read', 'Grep', 'Glob'].includes(tool);
  const hit = touches(tool, input, cwd, reads ? protectedFiles : [...protectedFiles, ...writeProtected]);
  // Any mention of a protected path, also in a search pattern, stays refused.
  const flat = slashes(text).toLowerCase();
  const hitsFile = hit === 'yes' || protectedFiles.some((f) => flat.includes(slashes(f).toLowerCase()));
  if (!hitsFile && hit === 'maybe')
    return { decision: 'ask', reason: `iAgentHub: this command names a file called ${named(input, reads ? protectedFiles : [...protectedFiles, ...writeProtected])}. Allow it only if it is not iAgentHub's own file of that name, which says who may use servers or approve them.` };
  if (hitsFile || BLOCKED.some((r) => r.test(text)))
    return {
      decision: 'deny',
      reason: 'iAgentHub blocks reading Remote Desktop Manager passwords and changing its access settings. To run something on a server, use the iAgentHub access endpoint (/access/ssh, /access/ps or /access/api); the user approves it there.',
    };
  // After the refusals above, so this computer's own share of a protected file is refused, not asked.
  if (viaAdminShare)
    return { decision: 'ask', reason: 'iAgentHub: this uses a network or device path, which may be this computer under another name. Allow it only if it can not reach files of iAgentHub or Remote Desktop Manager.' };
  // A search in a folder that holds one of those files (with any filter) would read it too: the user decides.
  if (tool === 'Grep') {
    // Every folder the search looks in: its path (or the chat's folder) and any more it names.
    const extra = Array.isArray(input.paths) ? input.paths.filter((x): x is string => typeof x === 'string' && !!x) : [];
    const first = typeof input.path === 'string' && input.path ? input.path : cwd;
    const roots = [...new Set([first, ...extra])].filter(Boolean).map((r) => plainPath(r, cwd));
    // Inside by its name, by the real paths of both (links resolved), or one of the file's folders is the same folder
    // as the root.
    const real = (x: string) => {
      try {
        return fs.realpathSync.native(x);
      } catch {
        return x;
      }
    };
    const within = (root: string, f: string) => {
      const rel = path.relative(fold(slashes(root)), fold(slashes(f)));
      return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
    };
    const inside = (root: string, f: string) => {
      if (within(root, f) || within(real(root), path.join(real(path.dirname(f)), path.basename(f)))) return true;
      for (let a = path.dirname(f); ; a = path.dirname(a)) {
        if (sameFile(root, a)) return true;
        if (path.dirname(a) === a) return false;
      }
    };
    if (roots.some((r) => protectedFiles.some((f) => inside(r, f))))
      return { decision: 'ask', reason: 'iAgentHub: this search looks in a folder that holds files of iAgentHub or Remote Desktop Manager. Allow it only if it can not read them.' };
  }
  return unclear;
}

/** The addresses of a server's host: the address itself, or what its name resolves to. */
async function addressesOf(host: string | undefined): Promise<string[]> {
  const h = String(host ?? '').trim().replace(/^\[|\]$/g, '');
  if (!h) return [];
  if (net.isIP(h)) return [h.toLowerCase()];
  try {
    return (await dns.promises.lookup(h, { all: true })).map((a) => a.address.toLowerCase());
  } catch {
    return [];
  }
}

/** Exactly the same name, for a VM found only by its name: "web-01" and "WEB_01.lab" yes, "web-01" and "web-011" no. */
function sameName(a: string, b: string): boolean {
  const n = (x: string) => x.toLowerCase().split('.')[0].replace(/[^a-z0-9]/g, '');
  const x = n(a.includes(' - ') ? a.split(' - ').pop()! : a);
  return x.length >= 3 && x === n(b);
}

/** Whether a server's name and a VM's name are the same name ("Lab - web-01" and "web-01"). */
function namesMatch(a: string, b: string): boolean {
  const n = (x: string) => x.toLowerCase().split('.')[0].replace(/[^a-z0-9]/g, '');
  const x = n(a);
  const y = n(b);
  if (x.length < 3 || y.length < 3) return false;
  return x === y || (x.length > y.length ? x.endsWith(y) || x.startsWith(y) : y.endsWith(x) || y.startsWith(x));
}
