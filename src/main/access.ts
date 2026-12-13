import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import { safeStorage } from 'electron';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AccessChoice, AccessEntry, AccessMode, AccessSource, AccessGrant, AccessLogItem, AccessPin, AccessRequest, AccessState, AgentKind } from '../shared/types';
import { AGENT_KINDS, AGENT_NAME, knownAgents } from '../shared/agents';
import { isMailSend } from './google';
import { isNetworkPath } from './media';
import { apiReadOnlyReason, readOnlyReason } from './readonly';
import HELPER from './rdm-helper.ps1';

const isWin = process.platform === 'win32';
/** Longest command the approval window shows. A longer one is refused, so an approval never covers text the user could not read. */
const MAX_DETAIL = 64_000;
/** How long a request from Claude waits for the user before it answers "still waiting". */
const WAIT_MS = 100_000;
const DURATIONS: Record<Exclude<AccessChoice, 'deny' | 'once'>, number> = { '30m': 30 * 60_000, '2h': 2 * 3600_000, '8h': 8 * 3600_000 };

export type AccessReply = { status: number; text: string };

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
   * Optional: the servers come from a Devolutions Server or Devolutions Hub instead of Remote Desktop Manager on this
   * computer. The application secret is sealed with the system key store. Missing: Remote Desktop Manager, as always.
   */
  source?: { kind: 'dvls' | 'hub'; url: string; key: string; secret: string };
};

/** The address of a Devolutions Server or Hub: https (http only on this computer), without user, query or anchor. */
export function cleanSourceUrl(raw: unknown): string {
  let u: URL;
  try {
    u = new URL(String(raw ?? '').trim());
  } catch {
    throw new Error('Enter the address, for example https://dvls.example.com or https://yourname.devolutions.app.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('The address has to start with https://.');
  if (u.username || u.password) throw new Error('Leave the user name out of the address.');
  return (u.origin + u.pathname).replace(/\/+$/, '');
}

const cleanAgents = knownAgents;

/** Names with numbers in natural order (Folder 5 before Folder 49); one collator, as a list can be thousands long. */
const byName = new Intl.Collator(undefined, { numeric: true }).compare;

type Found = { entry: AccessEntry; unlisted: boolean };
type HelperResult = { ok: boolean; error?: string; code?: string; [k: string]: unknown };

/** Finds PowerShell 7. The Devolutions module needs it. */
export function findPwsh(): string | null {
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
  private probe: { module: boolean; poshSsh: boolean; dataSource: string; error?: string } = { module: false, poshSsh: false, dataSource: '' };
  private probed = false;

  constructor(dir: string, appDir: string) {
    super();
    this.file = path.join(dir, 'access.json');
    this.logFile = path.join(dir, 'access-log.jsonl');
    this.helperFile = path.join(appDir, 'access-helper.ps1');
    try {
      this.saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Saved;
    } catch {
      this.saved = {};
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

  /** The agents that may ask for this server. */
  agentsFor(id: string): AgentKind[] {
    return cleanAgents(this.saved.agents?.[id] ?? this.defaultAgents());
  }

  /** Whether this agent may ask for at least one server, or for one not on the list; only then does it get the key at all. */
  usable(agent: AgentKind): boolean {
    return this.hasListed(agent) || this.askUnlisted().includes(agent);
  }

  private hasListed(agent: AgentKind): boolean {
    return (this.saved.allowed ?? []).some((id) => this.agentsFor(id).includes(agent));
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
    if (!next.length) throw new Error('Choose Claude, Codex or both.');
    if (!(this.saved.allowed ?? []).includes(id)) throw new Error('Tick the server first.');
    (this.saved.agents ??= {})[id] = next;
    this.save();
    const off = (hubId: string) => {
      const a = this.agentOf(hubId);
      return !!a && !next.includes(a);
    };
    const ended = this.grants.filter((g) => g.entryId === id && off(g.hubId));
    for (const g of ended) this.addLog({ instance: g.instance, entryName: g.entryName, kind: 'access', detail: `Approval ended because the server is no longer for ${AGENT_NAME[this.agentOf(g.hubId)!]}`, result: 'revoked' });
    this.grants = this.grants.filter((g) => !ended.includes(g));
    for (const p of this.pending.filter((x) => x.entryId === id && off(x.hubId))) this.decide(p.id, 'deny');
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
      rdmApp: rdmInstalled(),
      ...this.probe,
      source: this.sourceState(),
      ...(full ? { entries: this.entries } : {}),
      askUnlisted: this.askUnlisted(),
      allowed: this.saved.allowed ?? [],
      agents: Object.fromEntries((this.saved.allowed ?? []).map((id) => [id, this.agentsFor(id)])),
      modes: Object.fromEntries((this.saved.allowed ?? []).map((id) => [id, this.modeOf(id)])),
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
    if (this.grants.length !== before) this.emit('changed', { ...this.state() });
  }

  private loading: Promise<void> | null = null;

  async load(refresh = false): Promise<AccessState> {
    // A second caller waits for the reading already under way instead of getting an empty state.
    if (this.loading) await this.loading;
    else if (!this.probed || refresh) {
      this.loading = this.readRdm().finally(() => (this.loading = null));
      await this.loading;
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
    if (this.fakeList) {
      this.probed = true;
      const src = this.saved.source;
      this.probe = { module: true, poshSsh: true, dataSource: src ? `${src.kind === 'hub' ? 'Devolutions Hub' : 'Devolutions Server'} (${new URL(src.url).host})` : 'Test list' };
      this.entries = (JSON.parse(fs.readFileSync(this.fakeList, 'utf8')) as AccessEntry[]).sort((a, b) => byName(a.group, b.group) || byName(a.name, b.name));
      return;
    }
    {
      this.probed = true;
      const pwsh = findPwsh();
      if (!pwsh) this.probe = { module: false, poshSsh: false, dataSource: '', error: 'PowerShell 7 is not installed.' };
      else {
        const p = await this.helper({ action: 'probe' }, 60_000);
        this.probe = p.ok
          ? { module: !!p.module, poshSsh: !!p.poshSsh, dataSource: String(p.dataSource ?? ''), error: p.moduleError ? String(p.moduleError) : undefined }
          : { module: false, poshSsh: false, dataSource: '', error: p.error };
        // The probe also reads the server list, so loading the module (several seconds) happens once.
        this.entries = p.ok && this.probe.module && Array.isArray(p.entries) ? (p.entries as AccessEntry[]).sort((a, b) => byName(a.group, b.group) || byName(a.name, b.name)) : null;
      }
      if (!pwsh) this.entries = null;
    }
  }

  setAllowed(ids: string[]): AccessState {
    const known = new Set((this.entries ?? []).map((e) => e.id));
    const next = [...new Set(ids.map(String))].filter((id) => known.has(id) || (this.saved.allowed ?? []).includes(id));
    this.saved.allowed = next;
    // A newly ticked server starts with the default choice (for nobody when that is off for both); an unticked one forgets its own.
    const agents = (this.saved.agents ??= {});
    for (const id of next) if (!agents[id]) agents[id] = cleanAgents(this.defaultAgents());
    for (const id of Object.keys(agents)) if (!next.includes(id)) delete agents[id];
    // An unticked server forgets what it ran without asking; ticked again, it asks for everything.
    for (const id of Object.keys(this.saved.modes ?? {})) if (!next.includes(id)) delete this.saved.modes![id];
    this.save();
    // Taking an entry off the list ends its approvals too.
    const removed = this.grants.filter((g) => !next.includes(g.entryId));
    for (const g of removed) this.addLog({ instance: g.instance, entryName: g.entryName, kind: 'access', detail: 'Approval ended because the server was taken off the list', result: 'revoked' });
    this.grants = this.grants.filter((g) => next.includes(g.entryId));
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
    const waiting = this.pending.filter((p) => !alive.has(p.hubId) && p.hubId !== 'dev-test');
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

  /** keep: for a server that was not on the list, also put it on the list for the agent that asked (the default). */
  decide(requestId: string, choice: AccessChoice, keep = true): AccessState {
    const p = this.pending.find((x) => x.id === requestId);
    if (!p) return this.state();
    this.pending = this.pending.filter((x) => x.id !== requestId);
    if (p.unlisted && choice !== 'deny' && keep && p.agent) this.addToList(p.entryId, p.agent, p.instance, p.entryName);
    this.emit('answered', requestId, choice);
    if (choice === 'deny') {
      this.denied.set(`${p.hubId}|${p.entryId}`, Date.now() + 120_000);
      this.addLog({ instance: p.instance, entryName: p.entryName, kind: p.kind, detail: p.detail, result: 'denied' });
      for (const w of p.waiters) w('deny');
    } else {
      const until = choice === 'once' ? 0 : Date.now() + DURATIONS[choice];
      this.grants.push({ id: crypto.randomUUID(), hubId: p.hubId, instance: p.instance, entryId: p.entryId, entryName: p.entryName, until, at: Date.now(), ...(until === 0 ? { match: p.match } : {}) });
      this.addLog({
        instance: p.instance,
        entryName: p.entryName,
        kind: 'access',
        detail: choice === 'once' ? 'Approved for one command' : `Approved for ${choice.replace('m', ' min').replace('h', ' h')}`,
        result: 'approved',
      });
      for (const w of p.waiters) w('allow');
    }
    // Other questions already waiting from the same instance for the same server (Claude often sends several commands at once):
    // an approval for a set time covers them, and a no answers them too, so the window does not ask again for each one.
    if (choice !== 'once') {
      const same = this.pending.filter((x) => x.hubId === p.hubId && x.entryId === p.entryId);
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
    const was = allowed.includes(entryId) && agents[entryId] ? agents[entryId] : [];
    agents[entryId] = cleanAgents([...was, agent]);
    this.save();
    this.addLog({ instance, entryName, kind: 'access', detail: `Added to the list for ${AGENT_NAME[agent]} when you allowed it`, result: 'approved' });
  }

  /** A request that still waits for an answer. */
  isPending(id: string): boolean {
    return this.pending.some((p) => p.id === id);
  }

  // ---------- requests from Claude ----------

  /** The servers this agent may ask for. */
  private listFor(agent: AgentKind): AccessEntry[] {
    const allowed = new Set((this.saved.allowed ?? []).filter((id) => this.agentsFor(id).includes(agent)));
    return (this.entries ?? []).filter((e) => allowed.has(e.id));
  }

  /**
   * The server an agent means. On its own list a part of the name is enough. A server not on its list is found only by its
   * exact name, address or id, and the agent learns nothing about servers it did not name exactly.
   */
  private findEntry(ref: string, agent: AgentKind): Found | { error: string } {
    const list = this.listFor(agent);
    const r = ref.trim().toLowerCase();
    if (!r) return { error: 'Say which server: add the header X-Entry with its name from /access/list.' };
    const exact = list.find((e) => e.id.toLowerCase() === r || e.name.toLowerCase() === r);
    if (exact) return { entry: exact, unlisted: false };
    const part = list.filter((e) => e.name.toLowerCase().includes(r) || e.host.toLowerCase() === r);
    if (part.length === 1) return { entry: part[0], unlisted: false };
    if (part.length > 1) return { error: `"${ref}" matches several servers: ${part.map((e) => e.name).join(', ')}. Use the full name.` };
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

  async list(hubId: string, agent: AgentKind = 'claude'): Promise<AccessReply> {
    if (!this.entries) await this.load();
    const list = this.listFor(agent);
    if (!this.probe.module) return { status: 503, text: `Server access is not set up: ${this.probe.error ?? 'the Devolutions module is missing'}. The user can set it up in iAgentHub → Settings → Server access.` };
    const ask = this.askUnlisted().includes(agent)
      ? '\nA server that is not on this list: ask for it with its exact name or address in Remote Desktop Manager, and the user is asked whether to allow it.\n'
      : '';
    if (!list.length)
      return { status: 200, text: ask ? `No server is on your list yet.${ask}` : `The user has not allowed any server for ${AGENT_NAME[agent]} yet. They can do it in iAgentHub → Settings → Server access.` };
    const lines = list.map((e) => {
      const g = this.activeGrant(hubId, e.id);
      const kind = e.type === 'WebBrowser' ? `web ${e.host}:${e.port || 443} (API and SSH on port 22)` : `SSH ${e.host}${e.port ? ':' + e.port : ''}`;
      const mode = this.modeOf(e.id);
      const state = g
        ? g.until === 0
          ? 'approved for one command'
          : `approved, ${remaining(g.until)} left`
        : mode === 'write'
          ? 'runs every command without asking'
          : mode === 'read'
            ? 'reading commands run without asking; anything else needs approval'
            : 'needs approval';
      return `- ${e.name} | ${kind} | ${state}`;
    });
    return { status: 200, text: `Servers you may ask for (the user approves each one):\n${lines.join('\n')}\n${ask}` };
  }

  /** A timed approval covers any command; a one-command approval only the command it was given for. */
  private activeGrant(hubId: string, entryId: string, match?: string): AccessGrant | undefined {
    const now = Date.now();
    return this.grants.find((g) => g.hubId === hubId && g.entryId === entryId && (g.until > now || (g.until === 0 && !!match && g.match === match)));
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

  /** One SSH command or one Proxmox API call, after the checks and, if needed, the user's approval. */
  async run(
    hubId: string,
    instance: string,
    kind: 'ssh' | 'api',
    ref: string,
    opts: { command?: string; method?: string; path?: string; body?: string; timeout?: number },
    agent: AgentKind = 'claude',
  ): Promise<AccessReply> {
    if (!this.entries) await this.load();
    if (!this.probe.module) return { status: 503, text: `Server access is not set up: ${this.probe.error ?? 'the Devolutions module is missing'}.` };
    const found = this.findEntry(ref, agent);
    if ('error' in found) {
      this.addLog({ instance, entryName: ref, kind, detail: opts.command ?? `${opts.method ?? 'GET'} ${opts.path ?? ''}`, result: 'blocked', note: found.error });
      this.changed();
      return { status: 403, text: found.error };
    }
    const e = found.entry;
    const detail = kind === 'ssh' ? String(opts.command ?? '') : `${(opts.method ?? 'GET').toUpperCase()} ${opts.path ?? ''}${opts.body ? ' ' + opts.body : ''}`;
    if (kind === 'ssh' && !detail.trim()) return { status: 400, text: 'Send the command as the request body.' };
    if (kind === 'api' && !opts.path) return { status: 400, text: 'Add the header X-Path, for example /nodes.' };
    if (detail.length > MAX_DETAIL) {
      this.addLog({ instance, entryName: e.name, kind, detail, result: 'blocked', note: 'too long to show' });
      this.changed();
      return { status: 413, text: `This is ${detail.length} characters long. The user approves what they can read, so at most ${MAX_DETAIL} are allowed. Split it into smaller steps.` };
    }

    const deniedUntil = this.denied.get(`${hubId}|${e.id}`);
    if (deniedUntil && deniedUntil > Date.now()) return { status: 403, text: `The user said no to ${e.name}. Do not ask again unless the user asks you to.` };

    // What the server runs without asking (Settings → Server access): everything, or only what is proven to read.
    const mode = found.unlisted ? 'ask' : this.modeOf(e.id);
    const notRead = mode === 'read' ? (kind === 'ssh' ? readOnlyReason(detail) : apiReadOnlyReason(opts.method)) : undefined;
    const unasked = mode === 'write' ? 'ran without asking (read and write)' : mode === 'read' && notRead === null ? 'ran without asking (read-only)' : '';

    const match = crypto.createHash('sha256').update(`${kind}\n${detail}`).digest('hex');
    if (!unasked) {
      let grant = this.activeGrant(hubId, e.id, match);
      if (!grant) {
        const r = await this.waitForUser(
          { hubId, instance, entryId: e.id, entryName: e.name, host: e.host, kind, detail, agent, ...(found.unlisted ? { unlisted: true } : {}), ...(notRead ? { notReadOnly: notRead } : {}) },
          match,
        );
        if (r === 'timeout') return { status: 202, text: `Waiting for the user to approve ${e.name} in iAgentHub${notRead ? ` (this is not only reading: ${notRead})` : ''}. Run the same request again to keep waiting.` };
        if (r === 'deny') return { status: 403, text: `The user said no to ${e.name}. Do not ask again unless the user asks you to.` };
        grant = this.activeGrant(hubId, e.id, match);
        if (!grant) return { status: 403, text: 'The approval ended before the command ran.' };
      }
      if (grant.until === 0) this.grants = this.grants.filter((g) => g.id !== grant!.id);
    }

    const pins = (this.saved.pins ??= {});
    const timeout = Math.min(Math.max(Number(opts.timeout) || 120, 5), 600);
    let res: HelperResult;
    let pinKey = '';
    if (this.saved.source) {
      // Devolutions Server or Hub: the address and port may be known only once the entry is read, so the helper picks
      // the remembered key by them, and the key is remembered by what it reports.
      const pick = (prefix: string, f: (v: { fp: string; keyName?: string }) => unknown) =>
        Object.fromEntries(Object.entries(pins).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, f(v)]));
      res =
        kind === 'ssh'
          ? await this.helper({ action: 'ssh', id: e.id, command: opts.command, timeout, pins: pick('ssh ', (v) => ({ fp: v.fp, keyName: v.keyName })) }, (timeout + 60) * 1000)
          : await this.helper({ action: 'api', id: e.id, method: opts.method, path: opts.path, body: opts.body, timeout, certPins: pick('tls ', (v) => v.fp) }, (timeout + 60) * 1000);
      pinKey = res.host ? `${kind === 'ssh' ? 'ssh' : 'tls'} ${String(res.host)}:${Number(res.port) || (kind === 'ssh' ? 22 : 8006)}` : '';
    } else if (kind === 'ssh') {
      const port = e.type === 'SSHShell' && e.port ? e.port : 22;
      pinKey = `ssh ${e.host}:${port}`;
      const pin = pins[pinKey];
      res = await this.helper({ action: 'ssh', id: e.id, command: opts.command, timeout, port, pin: pin ? { fp: pin.fp, keyName: pin.keyName } : null }, (timeout + 60) * 1000);
    } else {
      pinKey = `tls ${e.host}:${e.port || 8006}`;
      res = await this.helper({ action: 'api', id: e.id, method: opts.method, path: opts.path, body: opts.body, timeout, certPin: pins[pinKey]?.fp ?? null }, (timeout + 60) * 1000);
    }
    if (res.ok && res.fingerprint && pinKey && !pins[pinKey]) {
      pins[pinKey] = { fp: String(res.fingerprint), keyName: res.keyName ? String(res.keyName) : undefined, at: Date.now() };
      this.save();
    }

    if (!res.ok) {
      const changedKey = res.code === 'host-key-changed' || res.code === 'cert-changed';
      this.addLog({ instance, entryName: e.name, kind, detail, result: changedKey ? 'blocked' : 'error', note: res.error });
      this.changed();
      const extra = changedKey ? ' Tell the user. If the server was reinstalled, they can remove the remembered key in iAgentHub → Settings → Server access.' : '';
      return { status: changedKey ? 409 : 502, text: (res.error ?? 'It did not work.') + extra };
    }
    if (kind === 'ssh') {
      const exit = Number(res.exitStatus ?? 0);
      this.addLog({ instance, entryName: e.name, kind, detail, result: 'ok', note: `exit ${exit}${unasked ? ' · ' + unasked : ''}` });
      this.changed();
      let text = String(res.output ?? '');
      if (res.error) text += (text ? '\n' : '') + '[stderr]\n' + String(res.error);
      if (text.length > 200_000) text = text.slice(0, 200_000) + '\n[output cut at 200 KB]';
      return { status: 200, text: `${text}${text.endsWith('\n') || !text ? '' : '\n'}[exit ${exit}]\n` };
    }
    const status = Number(res.status ?? 0);
    this.addLog({ instance, entryName: e.name, kind, detail, result: status >= 400 ? 'error' : 'ok', note: `HTTP ${status}${unasked ? ' · ' + unasked : ''}` });
    this.changed();
    let text = String(res.output ?? '');
    if (text.length > 200_000) text = text.slice(0, 200_000) + '\n[output cut at 200 KB]';
    return { status: 200, text: `[HTTP ${status}]\n${text}\n` };
  }

  async openInRdm(entryId: string) {
    const r = await this.helper({ action: 'open', id: entryId }, 60_000);
    if (!r.ok) throw new Error(r.error ?? 'Could not open the entry.');
  }

  // ---------- installing ----------

  async install(part: 'pwsh' | 'module' | 'poshSsh' | 'rdm', log: (l: string) => void): Promise<AccessState> {
    if (part === 'rdm') {
      if (!isWin) throw new Error('Install Remote Desktop Manager from devolutions.net.');
      await this.exec('winget', ['install', '--id', 'Devolutions.RemoteDesktopManager', '-e', '--accept-source-agreements', '--accept-package-agreements', '--disable-interactivity'], log);
      log('Open Remote Desktop Manager once so it creates its data source, then press "Read the list again".');
    } else if (part === 'pwsh') {
      await this.exec(isWin ? 'winget' : 'brew', isWin ? ['install', '--id', 'Microsoft.PowerShell', '-e', '--accept-source-agreements', '--accept-package-agreements', '--disable-interactivity'] : ['install', '--cask', 'powershell'], log);
    } else {
      const pwsh = findPwsh();
      if (!pwsh) throw new Error('Install PowerShell 7 first.');
      const mod = part === 'module' ? 'Devolutions.PowerShell' : 'Posh-SSH';
      const script = `$ProgressPreference='SilentlyContinue'; Install-Module ${mod} -Scope CurrentUser -Force -AllowClobber -Repository PSGallery -ErrorAction Stop; 'Installed ' + (Get-Module -ListAvailable ${mod} | Select-Object -First 1).Version`;
      await this.exec(pwsh, ['-NoProfile', '-NonInteractive', '-Command', script], log);
    }
    return this.load(true);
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
    return s ? { kind: s.kind, url: s.url, key: s.key.length > 8 ? '…' + s.key.slice(-4) : '' } : { kind: 'rdm' };
  }

  /** What the helper needs to sign in to a Devolutions Server or Hub; nothing for Remote Desktop Manager. */
  private sourceInput(): { kind: string; url: string; key: string; secret: string } | null | undefined {
    const s = this.saved.source;
    if (!s) return undefined;
    try {
      return { kind: s.kind, url: s.url, key: s.key, secret: safeStorage.decryptString(Buffer.from(s.secret, 'base64')) };
    } catch {
      return null;
    }
  }

  /**
   * Chooses where the servers come from. 'rdm' goes back to Remote Desktop Manager on this computer, exactly as before.
   * A Devolutions Server or Hub is signed in to and read first; it is saved only when that worked.
   */
  async setSource(input: { kind?: string; url?: string; key?: string; secret?: string }): Promise<AccessState> {
    if (input.kind === 'rdm') {
      delete this.saved.source;
      this.save();
      this.stopWorker();
      this.entries = null;
      return this.load(true);
    }
    if (input.kind !== 'dvls' && input.kind !== 'hub') throw new Error('Choose Devolutions Server or Devolutions Hub.');
    const url = cleanSourceUrl(input.url);
    const key = String(input.key ?? '').trim();
    const secret = String(input.secret ?? '').trim();
    if (!key || /\s/.test(key)) throw new Error('Paste the application key.');
    if (!secret) throw new Error('Paste the application secret.');
    if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer can not keep the secret safely (no system key store), so it is not saved.');
    if (!this.fakeList && !findPwsh()) throw new Error('PowerShell 7 is not installed. Install it under What this needs first.');
    // With the test list (only when run from source), the sign-in is made up too and nothing is started.
    const p = this.fakeList
      ? secret === 'test-secret'
        ? { ok: true, module: true, poshSsh: true, dataSource: `${input.kind === 'hub' ? 'Devolutions Hub' : 'Devolutions Server'} (${new URL(url).host})`, entries: this.entries ?? [] }
        : { ok: true, module: true, moduleError: `Could not sign in to ${new URL(url).host}: Unauthorized (test list)` }
      : await this.helperOnce({ action: 'probe', source: { kind: input.kind, url, key, secret } }, 180_000);
    if (!p.ok) throw new Error(p.error || 'The connection did not work.');
    if (p.moduleError) throw new Error(String(p.moduleError));
    if (!p.module) throw new Error('The Devolutions PowerShell module is not installed. Install it under What this needs first.');
    this.saved.source = { kind: input.kind, url, key, secret: safeStorage.encryptString(secret).toString('base64') };
    this.save();
    this.stopWorker();
    this.probed = true;
    this.probe = { module: true, poshSsh: !!p.poshSsh, dataSource: String(p.dataSource ?? '') };
    this.entries = Array.isArray(p.entries) ? (p.entries as AccessEntry[]).sort((a, b) => byName(a.group, b.group) || byName(a.name, b.name)) : [];
    const st = this.state(true);
    this.emit('changed', st);
    return st;
  }

  /** Troubleshooting a Devolutions Server or Hub: the field names it returns for one entry, never their values. */
  async inspectSource(): Promise<HelperResult> {
    if (!this.saved.source) throw new Error('Only for a Devolutions Server or Hub.');
    if (this.fakeList) return { ok: true, count: this.entries?.length ?? 0, listFields: ['id: String', 'name: String'], entryFields: ['Host: String'], secretFields: [], found: { host: true, user: true } };
    return this.helperOnce({ action: 'inspect' }, 180_000);
  }

  private async helper(input: Record<string, unknown>, timeoutMs: number): Promise<HelperResult> {
    if (this.fakeList) return { ok: true, output: `test output for ${String(input.command ?? input.path ?? '')}`, exitStatus: 0, status: 200 };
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
    const full = this.withSource(input);
    if (!full) return Promise.resolve({ ok: false, error: 'The Devolutions application secret could not be unlocked on this computer. Connect it again under Settings → Server access.', code: 'source-auth' });
    input = full;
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

  /** Adds the chosen Devolutions Server or Hub to a request; a request for Remote Desktop Manager stays as it is. */
  private withSource(input: Record<string, unknown>): Record<string, unknown> | null {
    if (input.source) return input;
    const src = this.sourceInput();
    if (src === null) return null;
    return src ? { ...input, source: src } : input;
  }

  private helperOnce(input: Record<string, unknown>, timeoutMs: number): Promise<HelperResult> {
    const full = this.withSource(input);
    if (!full) return Promise.resolve({ ok: false, error: 'The Devolutions application secret could not be unlocked on this computer. Connect it again under Settings → Server access.', code: 'source-auth' });
    input = full;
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
  let x = p.trim().replace(/^(\\\\|\/\/)\?[\\/]/, '');
  if (isWin) {
    const drive = /^[a-z]:/i.test(x) ? x.slice(0, 2) : '';
    x = drive + x.slice(drive.length).split(':')[0].replace(/[. ]+$/, '') || x;
  }
  return isNetworkPath(x) ? x : path.resolve(cwd || process.cwd(), x);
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
  for (const v of [input.file_path, input.path, input.notebook_path]) {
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
  let text = '';
  if (tool === 'Bash' || tool === 'PowerShell') text = String(input.command ?? '');
  else if (['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Grep', 'Glob'].includes(tool)) text = [input.file_path, input.path, input.pattern, input.notebook_path].filter(Boolean).join(' ');
  else return null;
  if (!text) return null;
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
      reason: 'iAgentHub blocks reading Remote Desktop Manager passwords and changing its access settings. To run something on a server, use the iAgentHub access endpoint (/access/ssh or /access/api); the user approves it there.',
    };
  return null;
}
