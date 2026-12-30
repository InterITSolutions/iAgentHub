import { spawn } from 'node:child_process';
import type { RoGift, RoWanted } from '../access';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { safeStorage } from '../keystore';
import { chatFolder, chatInput, chatView, localPath, message, type ChatHost } from './remoteChats';
import { asPaste } from '../../shared/paste';
import type { AccessRequest, AgentKind, DevicePeer, DevicesState, HubSession, RemoteChat, RemoteChatAction, RemoteChatStart, RemoteChatView, RemoteWrap, TeamWrapView, SyncOptions } from '../../shared/types';
import { CODEX_HOME } from '../codex';
import { computerName } from '../computerName';
import { accept, connect, type Channel, type Hello, type Me } from './channel';
import {
  appendLines,
  CLAUDE_TREE,
  claudeProjectDir,
  CODEX_SESSIONS,
  CODEX_TREE,
  ConvIndex,
  derivedId,
  gitRemoteOf,
  gitUrlOf,
  inTree,
  isDir,
  isWinPath,
  keepAsCopy,
  memoryDirs,
  mergeMemoryIndex,
  moveToTrash,
  readLines,
  readTree,
  rebase,
  rewriteLine,
  safeJoin,
  sha,
  stableJson,
  under,
  UUID_RE,
  writeFileSafe,
  type ConvInfo,
  type ConvKind,
  type FileTreeSpec,
} from './syncdata';
import { checkWorkHere, folderLabel, getWork, isHome, noEditsHere, topOf, workGap, workReady, worktreeWork, type WorkAt } from './handover';
import { behindServer, gitState, hasGit, hasRemote, onServer, pullRepo, runGit } from './gitsync';
import { chatRepo, cleanPlace, cleanUrl, inProject, listRepos, placeOf, maybeSame, repoAt, repoKey, sameFolder, type ChatPlace, type Repo } from './place';
import { cleanAlso, dropEmptyParents, fileIn, folderProblem, hashFile, leftOutFolders, type LeftOut, PART, readPiece, scanFolder, sizeLabel, stash, stateKey, staysIn, type FolderState, type FState } from './filesync';

/**
 * Settings → Devices: iAgentHub on the user's other computers, in the same network or over a VPN.
 *
 * Two computers are paired once with a one-time code; after that each knows the other by its id and a
 * shared secret, and they talk only to each other, encrypted (see channel.ts). There is no server and no
 * account in between. They keep each other up to date with conversations, the list of instances,
 * settings and instructions, and tell each other which conversations are open right now, so the same
 * conversation is not continued on two computers at once.
 */

const PORT = Number(process.env.IAGENTHUB_SYNC_PORT) || 47830;
// Development aid: a test copy listens only on 127.0.0.1 and does not look around the network (0).
const LISTEN_HOST = process.env.IAGENTHUB_SYNC_HOST || '::';
const DISCOVERY_PORT = process.env.IAGENTHUB_DISCOVERY_PORT !== undefined ? Number(process.env.IAGENTHUB_DISCOVERY_PORT) : 47831;
const CODE_TTL = 5 * 60_000;
/** Why the files of a Git project are not synced as files: Git brings them, and both ways at once undo each other. */
const GIT_NOT_FILES = 'This project has Git: its files come through Git (commit and push on one computer, the other pulls). Synced as files as well, they would be written back and forth.';
/** No 0/O, 1/I: easy to read out and type. 12 characters, 60 bits. */
const CODE_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIAL_EVERY = 20_000;
const PING_EVERY = 25_000;
const DEAD_AFTER = 80_000;
const REQ_TIMEOUT = 120_000;
/** How memory is shared: 2 keeps both computers' lines and one name for the home folder (1.3.5). */
const MEM_VERSION = 2;

export type Group = 'conversations' | 'instances' | 'settings' | 'instructions';

export interface ApplyCtx {
  /** This computer's folder for a folder of the other computer, or null when it is not found here. */
  mapCwd(cwd: string): string | null;
  hasConversation(kind: ConvKind, id: string): boolean;
  peerName: string;
}

/** A set of things with ids that both computers keep the same. */
export interface Collection {
  group: Group;
  /** Items now; null when they can not be read right now (nothing counts as deleted then). `times`: when each was last changed, if known. */
  read(): Promise<{ items: Record<string, unknown>; times?: Record<string, number> } | null> | { items: Record<string, unknown>; times?: Record<string, number> } | null;
  /** What is compared: leave out what differs per computer, like folders. */
  hashOf?(item: unknown): unknown;
  /** Puts items from the other computer in place. Returns the ids that were applied (or are the same here already). */
  apply(set: Record<string, unknown>, del: string[], ctx: ApplyCtx): Promise<string[]> | string[];
  /** An id that is not in the list here but was not deleted either (its project has another name now, or it is the other computer's name for it): no deletion is passed on. */
  keep?(id: string): boolean;
}

export interface DevicesHost {
  chats: ChatHost;
  /** Conversations open on this computer right now: "claude:<id>" / "codex:<id>". */
  openConversations(): string[];
  /** Closes the instance that has this conversation open here (another computer takes it over). */
  closeConversation(kind: ConvKind, id: string): Promise<boolean>;
  /** In the middle of its work here. */
  busyConversation(kind: ConvKind, id: string): boolean;
  /** Opens it here again, when the other computer could not take it over. */
  reopenConversation(kind: ConvKind, id: string, goOn: boolean): void;
  /** Folders of projects on this computer (to find the same project). */
  localProjects(): string[];
  projectsRoot(): string;
  /** The files a chat here changed: shows the project of one that was started outside of it. */
  changedFiles?(kind: ConvKind, id: string): string[];
  /** Where chats worked on another computer ("claude:<id>"); `got`: the ones whose conversation just came from there. */
  placesCame?(peerId: string, name: string, places: Record<string, ChatPlace>, got: Set<string>): void;
  /** Puts a chat that came here into the folder of its project. True: the user has to choose it first. */
  settle?(kind: ConvKind, id: string): Promise<boolean>;
  /** Conversations were added or changed by a sync. */
  conversationsChanged(): void;
  /** Deleted here by the user ("claude:<id>" / "codex:<id>"): another computer's copy is not brought back. */
  deletedHere?(key: string): boolean;
  collections: Record<string, Collection>;
}

/** What a computer offers another: the agents that may use its server access and iMonitoring through it. */
export type Serves = { access: AgentKind[]; imon: AgentKind[] };
const NO_SERVES: Serves = { access: [], imon: [] };
const AGENT_RE = /^(claude|codex|gemini)$/;
const servesOf = (v: unknown): Serves => {
  const o = (v ?? {}) as Record<string, unknown>;
  const list = (x: unknown) => (Array.isArray(x) ? [...new Set(x.map(String).filter((a) => AGENT_RE.test(a)))] as AgentKind[] : []);
  return { access: list(o.access), imon: list(o.imon) };
};
/** A chat on a computer that lets another computer's Telegram see and type into it. */
/** A question for the computer that started a chat. */
export interface AskThere {
  title: string;
  message: string;
  detail: string;
  /** The last one is "no": closing the question counts as that. */
  buttons: string[];
  checkboxLabel?: string;
  checkboxChecked?: boolean;
}
export type ControlChat = { id: string; name: string; agent: AgentKind; status: HubSession['status']; cwd: string; atShell: boolean; /** It asks something that is answered only there. */ locked?: boolean };
/** Where the chats of another computer show: each is allowed there on its own. */
export type ControlVia = 'telegram' | 'discord';
const controlChat = (v: unknown): ControlChat | null => {
  const o = (v ?? {}) as Record<string, unknown>;
  if (typeof o.id !== 'string' || !UUID_RE.test(o.id)) return null;
  const st = ['starting', 'working', 'waiting', 'idle', 'error', 'exited'].includes(String(o.status)) ? (o.status as HubSession['status']) : 'idle';
  return { id: o.id, name: String(o.name ?? '').slice(0, 120), agent: AGENT_RE.test(String(o.agent)) ? (o.agent as AgentKind) : 'claude', status: st, cwd: String(o.cwd ?? '').slice(0, 500), atShell: o.atShell === true, locked: o.locked === true };
};
/** How long a server command through another computer may take: waiting for approval plus the command itself. */
const SERVICE_TIMEOUT = 15 * 60_000;

/** The servers another computer asks about, cleaned. */
const roWantedOf = (x: unknown): RoWanted[] =>
  (Array.isArray(x) ? (x as Record<string, unknown>[]) : [])
    .filter((w) => typeof w?.id === 'string' && w.id.length <= 100)
    .slice(0, 5000)
    .map((w) => ({ id: String(w.id), ...(typeof w.host === 'string' && w.host.length <= 300 ? { host: w.host, port: Number(w.port) || 0, win: w.win === true } : {}) }));

interface PeerRec {
  /** This computer's server access and iMonitoring may be used by that one (its agents ask; approvals as always). */
  allowServices?: boolean;
  /** That computer's Telegram may see the chats here and type into them. */
  allowControl?: boolean;
  /** The same for its Discord. */
  allowDiscord?: boolean;
  /** Agents here use that computer's server access and iMonitoring when it offers them (chosen here). */
  useServices?: boolean;
  /** That computer gets the read-only server accounts made here (keys and all), to use them itself. Undefined: not answered yet. */
  shareRo?: boolean;
  allowChats?: boolean;
  allowAnswers?: boolean;
  id: string;
  name: string;
  platform: string;
  secret: string;
  encrypted: boolean;
  addresses: string[];
  /**
   * The addresses the other computer has told it has (its own network, Tailscale or another VPN), tried when the
   * others do not answer: the computers find each other also when they are not on the same network.
   */
  seen?: string[];
  lastAddr?: string;
  lastSync?: number;
  lastResult?: string;
  lastError?: string;
  pairedAt: number;
}

interface Saved {
  id: string;
  name?: string;
  peers: PeerRec[];
  options: SyncOptions;
  /** peer id → their folder → folder here. */
  mappings: Record<string, Record<string, string>>;
  /** Project (its Git address) → its folder here, chosen by the user when there are several. */
  repos: Record<string, string>;
  /** peer id → folder here → its folder there, whose files are kept the same (Sync files). */
  files: Record<string, Record<string, string>>;
}

interface PendingFolder {
  chat?: boolean;
  peerId: string;
  cwd: string;
  count: number;
  claude: number;
  codex: number;
  git?: string;
  /** Its chats ("claude:<id>"). */
  chats?: string[];
}

interface ItemState {
  h: string;
  s: number;
  d?: boolean;
}

interface Live {
  chats: Map<string, RemoteChatView>;
  ch: Channel;
  open: Set<string>;
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>;
  lastSeen: number;
  /** What that computer offers this one. */
  serves: Serves;
  /** Its read-only accounts for this computer: changes when they change, empty when it shares none. Undefined: not said yet. */
  ro?: string;
  /** How many read-only accounts it made and does not share with this one. */
  roHas: number;
  /** Changes with those accounts, also when there are as many as before. */
  roRev: string;
  /** That computer lets this one's Telegram see and type into its chats; and those chats. */
  control: boolean;
  /** The same for this one's Discord. */
  controlDiscord: boolean;
  controlChats: ControlChat[];
  /** Teams there that are wrapped up from here. */
  wraps?: TeamWrapView[];
  /** What was last said of the teams here that are wrapped up from there. */
  sentWraps?: string;
  /** Chats there that still run and used this computer's services (their approvals end with them). */
  served: Set<string>;
  /** What was last told to that computer, so the same is not sent again. */
  sentServices?: string;
  sentPending?: string;
  /** That computer's projects: its folder → the address to get it from with Git (from its last manifest). */
  urls?: Record<string, string>;
  sentControl?: string;
}

interface Manifest {
  platform: string;
  root: string;
  home: string;
  convs?: ConvInfo[];
  /** Codex titles: id → its line in session_index.jsonl. */
  titles?: Record<string, string>;
  /** folder → Git origin. */
  projects: Record<string, string>;
  /** folder → address to clone it from (without any user name or password in it). */
  urls?: Record<string, string>;
  /** "claude:<id>" → the project it works in: Git address, branch, commit and folder in it (1.6.116 and later). */
  places?: Record<string, unknown>;
  colls: Record<string, Record<string, ItemState>>;
  /** 2: memory is shared the way that keeps both computers' lines (1.3.5 and later). Older versions get no memory and send none. */
  mem?: number;
}

/** A Git address that is safe to hand to "git clone": https, ssh or user@host:path, nothing that could be an option or a local path. */
export function isCloneUrl(u: string): boolean {
  return typeof u === 'string' && u.length < 500 && !/\s/.test(u) && (/^https:\/\/[^/@]+\/\S+$/i.test(u) || /^ssh:\/\/[\w.-]+@[\w.-]+(:\d+)?\/\S+$/i.test(u) || /^[\w.-]+@[\w.-]+:[\w./~-]+$/.test(u));
}

const DEFAULT_OPTIONS: SyncOptions = { interval: 5, conversations: true, instances: true, settings: true, instructions: true, git: true };

const groupOn = (o: SyncOptions, g: Group) => o[g] !== false;

const convItems = (v: unknown): { kind: ConvKind; id: string }[] =>
  (Array.isArray(v) ? (v as Record<string, unknown>[]) : [])
    .map((x) => ({ kind: (x?.kind === 'codex' || x?.kind === 'gemini' ? x.kind : 'claude') as ConvKind, id: String(x?.id ?? '').toLowerCase() }))
    .filter((x) => UUID_RE.test(x.id))
    .slice(0, 200);

/** Ends what Take over says when it stopped before anything closed. */
const NOT_CLOSED = 'Nothing was closed yet: it is still open on';

/** A request the other computer did not answer: it may still be doing it. */
export class NoAnswer extends Error {}
/** The window offers to get them when it shows this. */
const behindText = (top: string, n: number) =>
  `${path.basename(top)} here (${top}) is ${n} commit${n === 1 ? '' : 's'} behind its Git server. Taking over a chat never pulls by itself: get them here first, then try again.`;
const olderThere = (name: string) => `${name} has an older version of iAgentHub. Update it there first, then Take over again.`;

/** A take-over that did not work; `closed`: the chats are, or may be, closed on the other computer. */
export class LeftClosed extends Error {
  constructor(message: string, readonly closed: boolean) {
    super(message);
  }
}

type ConvRef = { kind: ConvKind; id: string };
/** off: called off; closed: at its end, the chats that were in the middle of their work when they were left closed, or undefined when they are open. */
type HandOver = { off: boolean; closed: Promise<ConvRef[] | undefined> };

function within<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(msg)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

function newCode(): string {
  let s = '';
  for (let i = 0; i < 12; i++) s += CODE_CHARS[randomInt(CODE_CHARS.length)];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}
const cleanCode = (c: string) => c.toUpperCase().replace(/[^0-9A-Z]/g, '');
const codeSecret = (c: string) => Buffer.from(sha(`iagenthub-pair|${cleanCode(c)}`), 'hex');

/** A private network address (home or office, Tailscale's 100.64.0.0/10, VPNs): only those are taken from the other computer. */
export function privateIPv4(a: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (!m) return false;
  const [x, y] = [Number(m[1]), Number(m[2])];
  if ([m[1], m[2], m[3], m[4]].some((n) => Number(n) > 255)) return false;
  return x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127);
}

/** The addresses a computer tells the other one, as "address:port", private ones only. */
export function cleanSeen(addrs: unknown, port: unknown): string[] {
  const p = Number(port);
  if (!Array.isArray(addrs) || !Number.isInteger(p) || p < 1 || p > 65535) return [];
  return [...new Set(addrs.map(String).filter(privateIPv4))].slice(0, 8).map((a) => `${a}:${p}`);
}

/** Whether something answers at host:port, without a word: the fastest of several addresses is tried first. */
function reachable(host: string, port: number, ms = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port });
    const t = setTimeout(() => {
      s.destroy();
      reject(new Error('timeout'));
    }, ms);
    s.once('connect', () => {
      clearTimeout(t);
      s.destroy();
      resolve();
    });
    s.once('error', (e) => {
      clearTimeout(t);
      reject(e);
    });
  });
}

function splitAddr(a: string): { host: string; port: number } | null {
  const s = a.trim();
  if (!s) return null;
  let m = /^\[([^\]]+)\](?::(\d+))?$/.exec(s);
  if (m) return { host: m[1], port: Number(m[2]) || PORT };
  m = /^([^:]+):(\d+)$/.exec(s);
  if (m) return { host: m[1], port: Number(m[2]) };
  return { host: s, port: PORT };
}

/** Asking Windows for its network adapters can take long, and the window asks often: kept for a few seconds. */
let ipCache: { at: number; list: { address: string; broadcast: string }[] } | undefined;
function localIPv4(): { address: string; broadcast: string }[] {
  if (ipCache && Date.now() - ipCache.at < 15_000) return ipCache.list;
  ipCache = { at: Date.now(), list: readIPv4() };
  return ipCache.list;
}
function readIPv4(): { address: string; broadcast: string }[] {
  const out: { address: string; broadcast: string }[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list ?? []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const a = i.address.split('.').map(Number);
      const m = i.netmask.split('.').map(Number);
      out.push({ address: i.address, broadcast: a.map((x, k) => (x & m[k]) | (~m[k] & 255)).join('.') });
    }
  }
  return out;
}

const platformName = () => (process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux');

/** What another computer says of a team there, taken apart and checked. */
function wrapView(v: unknown): TeamWrapView | undefined {
  const w = (v ?? {}) as Partial<TeamWrapView>;
  const text = (x: unknown, n: number) => (typeof x === 'string' ? x.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').slice(0, n) : '');
  if (typeof w.id !== 'string' || !UUID_RE.test(w.id) || (w.step !== 'workers' && w.step !== 'manager' && w.step !== 'done')) return undefined;
  const c = w.check;
  const check =
    c && (c.status === 'checking' || c.status === 'failed') && Number.isFinite(c.at)
      ? { status: c.status, at: Number(c.at), what: text(c.what, 60), by: c.by === 'codex' || c.by === 'gemini' ? c.by : ('claude' as const), answer: text(c.answer, 20_000) || undefined }
      : undefined;
  return {
    id: w.id,
    name: text(w.name, 60) || 'Team',
    step: w.step,
    note: text(w.note, 600) || undefined,
    manager: typeof w.manager === 'string' && UUID_RE.test(w.manager) ? w.manager : undefined,
    check,
    may: { chats: w.may?.chats === true, answers: w.may?.answers === true },
  };
}

export class DeviceManager extends EventEmitter {
  private data: Saved;
  private state: Record<string, Record<string, ItemState>> = {};
  private live = new Map<string, Live>();
  // Bound to the peer and this run only. Never restored from sync.
  private chatRuns = new Map<string, { peerId: string; completed: number; last?: string; /** Of this team, wrapped up from there. */ team?: string }>();
  /** Teams here that another computer wraps up: which one. */
  private wrapFor = new Map<string, string>();
  /** The teams here; set by the app. */
  wraps?: {
    list(): (Omit<TeamWrapView, 'may'> & { chats: string[] })[];
    missing(team: string): Promise<string>;
    start(team: string): Promise<void>;
    stop(team: string): void;
    /** Lets the push go that the check of this time stopped. */
    anyway(team: string, check: number): void;
  };
  /** Chats here whose question waits on the computer that started them. */
  private askedThere = new Set<string>();
  private chatTimer?: NodeJS.Timeout;
  private dialing = new Set<string>();
  private syncing = new Map<string, Promise<void>>();
  private again = new Set<string>();
  private server: net.Server | null = null;
  private listenError?: string;
  private udp: dgram.Socket | null = null;
  private scanUntil = 0;
  private found = new Map<string, { name: string; address: string; port: number; pairing: boolean; at: number }>();
  private pairing: { code: string; expires: number; fails: number } | null = null;
  private pendingFolders = new Map<string, PendingFolder>();
  /**
   * The list of a computer's projects not found here, made anew while a sync with it runs. It takes the place of the
   * shown list only when that sync is done: while it runs (and if it fails) the user keeps seeing every project.
   */
  private pendingNext = new Map<string, Map<string, PendingFolder>>();
  private timers: NodeJS.Timeout[] = [];
  private syncTimer?: NodeJS.Timeout;
  private lastOpen = '';
  private rid = 1;
  /** Hand-overs of the last minutes, by the number the other computer gave them: it can call one off when it gave up waiting. */
  private handing?: Map<string, HandOver>;
  private handshakes = 0;
  private folders = new Map<string, FolderState>();
  private folderLocks = new Map<string, Promise<unknown>>();
  private filesRunning = new Map<string, Promise<void>>();
  private fileProgress = new Map<string, string>();
  private lastProgress = 0;
  private gitResults = new Map<string, { cwd: string; result: string; ok: boolean; at: number }>();
  private gitRunning: Promise<void> | null = null;
  readonly index: ConvIndex;

  constructor(
    private dir: string,
    private host: DevicesHost,
  ) {
    super();
    fs.mkdirSync(dir, { recursive: true });
    this.index = new ConvIndex(path.join(dir, 'sync-index.json'));
    let saved: Partial<Saved> = {};
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Saved;
    } catch {
      /* first run */
    }
    this.data = {
      id: typeof saved.id === 'string' && saved.id ? saved.id : randomUUID(),
      name: saved.name,
      peers: Array.isArray(saved.peers) ? saved.peers.filter((p) => p?.id && p.secret) : [],
      options: { ...DEFAULT_OPTIONS, ...(saved.options ?? {}) },
      mappings: saved.mappings ?? {},
      files: saved.files ?? {},
      repos: saved.repos ?? {},
    };
    try {
      this.state = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) as typeof this.state;
    } catch {
      this.state = {};
    }
    this.save();
    this.timers.push(setInterval(() => this.dialAll(), DIAL_EVERY));
    this.timers.push(setInterval(() => this.heartbeat(), PING_EVERY));
    this.timers.push(setInterval(() => this.announce(), 30_000));
    for (const t of this.timers) t.unref();
    this.resetSyncTimer();
    if (this.data.peers.length) this.goOnline();
  }

  get id() {
    return this.data.id;
  }

  get name() {
    return this.data.name?.trim() || computerName();
  }

  private get file() {
    return path.join(this.dir, 'devices.json');
  }

  private get stateFile() {
    return path.join(this.dir, 'sync-state.json');
  }

  private get trashDir() {
    return path.join(this.dir, 'sync-trash');
  }

  private me(): Me {
    return { id: this.data.id, name: this.name, platform: platformName() };
  }

  private save(required = false) {
    try {
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (e) {
      console.error('[devices] save failed', e);
      if (required) throw new Error('Could not save chat permission. Check the app folder before restarting.');
    }
  }

  private saveState() {
    try {
      fs.writeFileSync(this.stateFile, JSON.stringify(this.state), 'utf8');
    } catch (e) {
      console.error('[devices] state save failed', e);
    }
  }

  private changed() {
    this.emit('changed', this.getState());
  }

  /** The projects of that computer whose chats wait here for a folder (Settings → Devices → Projects not found). */
  waitingProjects(peerName: string): string[] {
    const peer = this.data.peers.find((p) => p.name === peerName);
    if (!peer) return [];
    return [...new Set([...this.pendingFolders.values()].filter((p) => p.peerId === peer.id).map((p) => this.localName(p.cwd)))].sort();
  }

  /** The same, only of these chats, with what is needed to give each project a folder right there. */
  waitingFor(peerId: string, chats: Set<string>): { peerId: string; cwd: string; name: string; git: boolean; target: string }[] {
    return [...this.pendingFolders.values()]
      .filter((p) => p.peerId === peerId && p.chats?.some((c) => chats.has(c)))
      .map((p) => ({ peerId, cwd: p.cwd, name: this.localName(p.cwd), git: !!p.git && isCloneUrl(p.git), target: path.join(this.host.projectsRoot(), this.localName(p.cwd)) }));
  }

  /** The user's answer for one of them: cloned, or a folder that is here. Its chats come here then. */
  async settleWaiting(peerId: string, remote: string, folder?: string, log?: (l: string) => void): Promise<string> {
    const p = this.pendingFolders.get(`${peerId}|${remote}`);
    if (!p) throw new Error('This project is not waiting for a folder any more. Take over again.');
    let dir = folder;
    if (!dir) {
      await this.cloneHere(peerId, remote, log);
      dir = this.data.mappings[peerId]?.[remote] ?? '';
    } else {
      if (!path.isAbsolute(dir) || !isDir(dir)) throw new Error('Choose a folder.');
      if (p.git) {
        const key = repoKey(p.git);
        const r = repoAt(dir);
        if (!r || !maybeSame(r.key, key)) throw new Error(`${dir} is ${r ? `another project (${r.key})` : 'not a Git copy of this project'}. Choose a copy of ${key}.`);
        this.rememberRepo(key, r.top);
      }
      this.mapFolder(peerId, remote, dir);
    }
    await within(this.syncWith(peerId, true), 180_000, 'Its chats did not come here in time. Sync now in Settings → Devices.');
    return dir;
  }

  // ---------- what the window shows ----------

  getState(): DevicesState {
    const now = Date.now();
    const pending = [...this.pendingFolders.values()]
      .filter((p) => this.data.peers.some((x) => x.id === p.peerId))
      .map((p) => ({
        ...p,
        chats: undefined,
        git: p.git && isCloneUrl(p.git) ? p.git : undefined,
        peerName: this.peer(p.peerId)?.name ?? 'Other computer',
        name: this.localName(p.cwd),
        target: path.join(this.host.projectsRoot(), this.localName(p.cwd)),
        filesOk: !folderProblem(p.cwd),
      }));
    const files: DevicesState['files'] = [];
    for (const [peerId, m] of Object.entries(this.data.files)) {
      const peerName = this.peer(peerId)?.name;
      if (!peerName) continue;
      for (const [local, remote] of Object.entries(m)) {
        const f = this.folderState(peerId, local, remote);
        const key = stateKey(peerId, local);
        files.push({
          peerId,
          peerName,
          local,
          remote,
          count: f.count,
          bytes: f.bytes,
          also: f.also,
          lastSync: f.lastSync,
          lastResult: f.lastResult,
          lastError: f.lastError,
          progress: this.fileProgress.get(key),
        });
      }
    }
    const mappings: DevicesState['mappings'] = [];
    for (const [peerId, m] of Object.entries(this.data.mappings)) {
      const peerName = this.peer(peerId)?.name;
      if (!peerName) continue;
      for (const [remote, local] of Object.entries(m)) mappings.push({ peerId, peerName, remote, local });
    }
    return {
      me: { id: this.data.id, name: this.name, platform: platformName(), addresses: localIPv4().map((i) => i.address), port: PORT, listening: !!this.server?.listening, error: this.listenError },
      pairing: this.pairing && this.pairing.expires > now ? { code: this.pairing.code, expires: this.pairing.expires } : undefined,
      peers: this.data.peers.map((p): DevicePeer => {
        const l = this.live.get(p.id);
        return {
          id: p.id,
          name: p.name,
          platform: p.platform,
          allowChats: p.allowChats === true,
          allowAnswers: p.allowChats === true && p.allowAnswers === true,
          allowServices: p.allowServices === true,
          allowControl: p.allowControl === true,
          allowDiscord: p.allowDiscord === true,
          useServices: p.useServices === true,
          shareRo: p.shareRo === true,
          givesRo: !!l && !l.ch.isClosed && !!l.ro,
          askShareRo: p.shareRo === undefined && !!l && !l.ch.isClosed ? (this.serve?.roCount?.() ?? 0) : 0,
          hasRo: l && !l.ch.isClosed ? l.roHas : 0,
          servesHere: { access: !!l && !l.ch.isClosed && l.serves.access.length > 0, imon: !!l && !l.ch.isClosed && l.serves.imon.length > 0 },
          controlHere: !!l && !l.ch.isClosed && l.control,
          discordHere: !!l && !l.ch.isClosed && l.controlDiscord,
          online: !!l && !l.ch.isClosed,
          address: l?.ch.address ?? p.lastAddr,
          addresses: p.addresses,
          lastSync: p.lastSync,
          lastResult: p.lastResult,
          lastError: l ? undefined : p.lastError,
          syncing: this.syncing.has(p.id) || this.filesRunning.has(p.id),
          openThere: l?.open.size ?? 0,
          openWaiting: l && !l.ch.isClosed ? new Set([...this.pendingFolders.values()].filter((f) => f.peerId === p.id).flatMap((f) => (f.chats ?? []).filter((c) => l.open.has(c)))).size : 0,
        };
      }),
      found: [...this.found.entries()]
        .filter(([id, f]) => now - f.at < 90_000 && !this.peer(id))
        .map(([id, f]) => ({ id, name: f.name, address: f.address, pairing: f.pairing })),
      options: this.data.options,
      pending,
      mappings,
      files,
      git: [...this.gitResults.values()].sort((a, b) => a.cwd.localeCompare(b.cwd)),
      gitBusy: !!this.gitRunning,
      secure: safeStorage.isEncryptionAvailable(),
    };
  }

  private peer(id: string) {
    return this.data.peers.find((p) => p.id === id);
  }

  // ---------- settings from the window ----------

  rename(name: string) {
    this.data.name = name.trim().slice(0, 60) || undefined;
    this.save();
    this.sendPresence(true);
    this.announce();
    this.changed();
  }

  setOptions(o: Partial<SyncOptions>) {
    const n = { ...this.data.options };
    if (typeof o.interval === 'number' && o.interval >= 0 && o.interval <= 24 * 60) n.interval = Math.round(o.interval);
    for (const k of ['conversations', 'instances', 'settings', 'instructions', 'git'] as const) if (typeof o[k] === 'boolean') n[k] = o[k];
    this.data.options = n;
    this.save();
    this.resetSyncTimer();
    this.changed();
  }

  allowChats(peerId: string, allow: boolean) {
    const p = this.peer(peerId);
    if (!p) throw new Error('This computer is not paired any more.');
    p.allowChats = allow === true;
    if (!p.allowChats) p.allowAnswers = false;
    try {
      this.save(true);
    } catch (e) {
      p.allowChats = false;
      p.allowAnswers = false;
      this.clearRuns(peerId);
      this.changed();
      throw e;
    }
    if (!p.allowChats) this.clearRuns(peerId);
    this.pushWraps();
    this.changed();
    return this.getState();
  }

  /** Lets that computer's agents use the server access and iMonitoring of this one. */
  allowServices(peerId: string, allow: boolean) {
    const p = this.peer(peerId);
    if (!p) throw new Error('This computer is not paired any more.');
    p.allowServices = allow === true;
    this.save(true);
    if (!p.allowServices) this.emit('services-off', peerId);
    this.sendServices();
    this.changed();
    return this.getState();
  }

  /** Agents here use that computer's server access and iMonitoring, when it offers them. */
  useServices(peerId: string, use: boolean) {
    const p = this.peer(peerId);
    if (!p) throw new Error('This computer is not paired any more.');
    p.useServices = use === true;
    this.save(true);
    if (!p.useServices) this.emit('svc-pending', peerId, []);
    this.emit('services', peerId);
    this.changed();
    return this.getState();
  }

  /** Gives that computer the read-only server accounts made here, or takes them back. */
  shareAccounts(peerId: string, share: boolean) {
    const p = this.peer(peerId);
    if (!p) throw new Error('This computer is not paired any more.');
    p.shareRo = share === true;
    this.save(true);
    this.sendServices();
    this.changed();
    return this.getState();
  }

  /** Has that computer ask its user whether the accounts made there may be used here. */
  async pleaseShareAccounts(peerId: string) {
    const l = this.live.get(peerId);
    const name = this.peer(peerId)?.name ?? 'The other computer';
    if (!l || l.ch.isClosed) throw new Error(`${name} is not connected now.`);
    await this.request(l, 'ro-please', {}, 20_000);
    return this.getState();
  }

  /** Which of these servers that computer has an account for. */
  async accountsKnown(peerId: string, wanted: RoWanted[]): Promise<string[]> {
    const l = this.live.get(peerId);
    if (!l || l.ch.isClosed) return [];
    const r = await this.request<{ ids?: unknown }>(l, 'ro-known', { wanted }, 60_000);
    const asked = new Set(wanted.map((w) => w.id));
    return Array.isArray(r?.ids) ? (r.ids as unknown[]).filter((x): x is string => typeof x === 'string' && asked.has(x)) : [];
  }

  /** What each connected computer said about sharing its read-only accounts. */
  accountsThere(): { id: string; name: string; stamp: string; has: number; rev: string }[] {
    return [...this.live].flatMap(([id, l]) => (l.ch.isClosed || l.ro === undefined ? [] : [{ id, name: this.peer(id)?.name ?? 'the other computer', stamp: l.ro, has: l.roHas, rev: l.roRev }]));
  }

  async askAccounts(peerId: string, wanted: RoWanted[]): Promise<RoGift[]> {
    const l = this.live.get(peerId);
    if (!l || l.ch.isClosed) throw new Error('Not connected.');
    const r = await this.request<{ accounts?: unknown }>(l, 'ro-accounts', { wanted }, 120_000);
    return Array.isArray(r?.accounts) ? (r.accounts as RoGift[]).slice(0, 5000) : [];
  }

  /** Lets that computer's Telegram, or its Discord, see the chats here and type into them. */
  allowControl(peerId: string, allow: boolean, via: ControlVia = 'telegram') {
    const p = this.peer(peerId);
    if (!p) throw new Error('This computer is not paired any more.');
    if (via === 'discord') p.allowDiscord = allow === true;
    else p.allowControl = allow === true;
    this.save(true);
    this.sendServices();
    this.pushControl(true);
    this.changed();
    return this.getState();
  }

  allowAnswers(peerId: string, allow: boolean) {
    const p = this.peer(peerId);
    if (!p?.allowChats) throw new Error('Allow this computer to start chats first.');
    p.allowAnswers = allow === true;
    try {
      this.save(true);
    } catch (e) {
      p.allowAnswers = false;
      throw e;
    } finally {
      for (const [id, run] of this.chatRuns) if (run.peerId === peerId) {
        this.host.chats.clearQuestion(id);
        this.pushChat(id);
      }
      this.pushWraps();
      this.changed();
    }
    return this.getState();
  }

  private clearRuns(peerId: string) {
    for (const [id, run] of this.chatRuns) if (run.peerId === peerId) this.endChat(id);
  }

  endChat(id: string) {
    const run = this.chatRuns.get(id);
    if (!run) return;
    this.chatRuns.delete(id);
    this.host.chats.clearQuestion(id);
    this.live.get(run.peerId)?.ch.send({ t: 'chat-update', id, chat: null });
  }

  chatStatus(id: string, finished: boolean) {
    const run = this.chatRuns.get(id);
    if (!run) return;
    if (finished) run.completed++;
    this.pushChat(id);
  }

  chatsChanged() {
    if (this.chatTimer || !this.chatRuns.size) return;
    this.chatTimer = setTimeout(() => {
      this.chatTimer = undefined;
      for (const id of this.chatRuns.keys()) this.pushChat(id);
    }, 1500);
  }

  private pushChat(id: string) {
    const run = this.chatRuns.get(id);
    if (!run || this.peer(run.peerId)?.allowChats !== true) return;
    const view = this.host.chats.view(id, this.peer(run.peerId)?.allowAnswers === true);
    if (!view) return this.endChat(id);
    const l = this.live.get(run.peerId);
    if (!l || l.ch.isClosed) return;
    if (run.team) view.team = true;
    if (view.hostApproval) view.reason = this.askedThere.has(id) ? 'Asks you to approve' : 'Waits for approval on ' + this.name;
    view.completed = run.completed;
    const state = JSON.stringify(view);
    if (state === run.last) return;
    run.last = state;
    l.ch.send({ t: 'chat-update', id, chat: view });
  }

  /** A chat of a team that another computer wraps up. */
  wrapped(chatId: string): boolean {
    return !!this.chatRuns.get(chatId)?.team;
  }

  /**
   * Tells the computers that wrap up a team here how far it is. When they may use chats here, they also see the chats of
   * that team while it lasts, as if they had started them.
   */
  pushWraps() {
    const all = this.wraps?.list() ?? [];
    for (const [team, peerId] of this.wrapFor) if (!all.some((w) => w.id === team) || !this.peer(peerId)) this.wrapFor.delete(team);
    for (const [id, run] of this.chatRuns)
      if (run.team && (this.wrapFor.get(run.team) !== run.peerId || !all.some((w) => w.id === run.team && w.chats.includes(id)))) this.endChat(id);
    for (const [peerId, l] of this.live) {
      if (l.ch.isClosed) continue;
      const p = this.peer(peerId);
      const may = { chats: p?.allowChats === true, answers: p?.allowChats === true && p.allowAnswers === true };
      const mine = all.filter((w) => this.wrapFor.get(w.id) === peerId);
      if (may.chats)
        for (const w of mine)
          for (const id of w.chats)
            if (!this.chatRuns.has(id) && this.host.chats.view(id)) {
              this.chatRuns.set(id, { peerId, completed: 0, team: w.id });
              this.pushChat(id);
            }
      const list: TeamWrapView[] = mine.map(({ chats: _, ...w }) => ({ ...w, may }));
      const key = JSON.stringify(list);
      if (key === (l.sentWraps ?? '[]')) continue;
      l.sentWraps = key;
      l.ch.send({ t: 'team-wraps', list });
    }
  }

  remoteWraps(): RemoteWrap[] {
    const out: RemoteWrap[] = [];
    for (const [peerId, l] of this.live) {
      const p = this.peer(peerId);
      if (p && !l.ch.isClosed) for (const w of l.wraps ?? []) out.push({ ...w, peerId, peerName: p.name });
    }
    return out;
  }

  /** Wraps up a team on another computer, stops that, or lets its push go. */
  async wrapThere(peerId: string, team: string, what: string, check?: number) {
    if (!['start', 'stop', 'anyway'].includes(what)) throw new Error('Unknown request.');
    await this.chatRequest(peerId, 'team-wrap', { team, what, check });
  }

  async teamMissing(peerId: string, team: string): Promise<string> {
    const r = await this.chatRequest<{ missing?: unknown }>(peerId, 'team-missing', { team });
    return typeof r?.missing === 'string' ? r.missing.slice(0, 1000) : '';
  }

  remoteChats(): RemoteChat[] {
    const out: RemoteChat[] = [];
    for (const [peerId, l] of this.live) {
      const p = this.peer(peerId);
      if (p && !l.ch.isClosed) for (const chat of l.chats.values()) out.push({ ...chat, peerId, peerName: p.name });
    }
    return out;
  }

  private async chatRequest<T>(peerId: string, op: string, args: Record<string, unknown>) {
    const p = this.peer(peerId);
    const l = this.live.get(peerId);
    if (!p || !l || l.ch.isClosed) throw new Error(`${p?.name ?? 'The other computer'} is not connected.`);
    try {
      return await this.request<T>(l, op, args, 30_000);
    } catch (e) {
      if ((e as Error).message === 'Unknown request.') throw new Error(`Update iAgentHub on ${p.name} first.`);
      throw e;
    }
  }

  async startChat(peerId: string, input: RemoteChatStart, delegated = false) {
    const start = chatInput({ ...input });
    if (!localPath(start.cwd) || !isDir(start.cwd)) throw new Error('Choose an existing project folder on this computer.');
    const origin = gitRemoteOf(start.cwd);
    // The folder linked here to one on that computer (Settings → Devices): that one is where it runs there.
    const links = this.data.mappings[peerId] ?? {};
    const link = Object.entries(links).filter(([, local]) => under(start.cwd, local)).sort((a, b) => b[1].length - a[1].length)[0];
    const there = link ? rebase(start.cwd, link[1], link[0]) : '';
    const { id } = await this.chatRequest<{ id: string }>(peerId, 'chat-start', { ...start, delegated, origin: /[?#@]/.test(origin) ? '' : origin, ...(there ? { there } : {}) });
    if (typeof id !== 'string' || !UUID_RE.test(id)) throw new Error('Invalid chat id.');
    void this.syncWith(peerId).catch(() => {});
    return id;
  }

  async answerChat(peerId: string, id: string, question: string, choice: number) {
    await this.chatRequest(peerId, 'chat-answer', { id, question, choice });
  }

  async chatAction(peerId: string, id: string, action: RemoteChatAction, text?: string) {
    if (!['say', 'stop', 'close'].includes(action)) throw new Error('Unknown chat action.');
    await this.chatRequest(peerId, `chat-${action}`, { id, text });
  }

  setAddresses(peerId: string, addresses: string[]) {
    const p = this.peer(peerId);
    if (!p) throw new Error('This computer is not paired any more.');
    p.addresses = addresses
      .map((a) => a.trim())
      .filter((a) => !!splitAddr(a))
      .slice(0, 5);
    this.save();
    void this.dial(p);
    this.changed();
  }

  mapFolder(peerId: string, remote: string, local: string | null) {
    const m = (this.data.mappings[peerId] ??= {});
    if (local) {
      if (!isDir(local)) throw new Error(`Folder not found: ${local}`);
      m[remote] = local;
    } else {
      delete m[remote];
      // The files of a folder that is forgotten are not kept the same any more either.
      for (const [local, r] of Object.entries(this.data.files[peerId] ?? {})) if (r === remote) this.filesOff(peerId, local, true);
    }
    this.save();
    this.pendingFolders.delete(`${peerId}|${remote}`);
    this.changed();
    void this.syncWith(peerId).catch(() => {});
  }

  remove(peerId: string) {
    const l = this.live.get(peerId);
    if (l) {
      l.ch.send({ t: 'unpair' });
      setTimeout(() => l.ch.close(), 300);
    }
    this.forget(peerId);
  }

  private forget(peerId: string) {
    this.clearRuns(peerId);
    this.data.peers = this.data.peers.filter((p) => p.id !== peerId);
    delete this.data.mappings[peerId];
    for (const local of Object.keys(this.data.files[peerId] ?? {})) this.filesOff(peerId, local, false);
    delete this.data.files[peerId];
    for (const k of [...this.pendingFolders.keys()]) if (k.startsWith(peerId + '|')) this.pendingFolders.delete(k);
    this.pendingNext.delete(peerId);
    this.save();
    this.live.get(peerId)?.ch.close();
    this.live.delete(peerId);
    this.emit('remote-chats');
    if (!this.data.peers.length && !this.pairing) this.goOffline();
    this.changed();
    this.emit('presence');
  }

  // ---------- pairing ----------

  startPairing(): DevicesState {
    this.pairing = { code: newCode(), expires: Date.now() + CODE_TTL, fails: 0 };
    this.goOnline();
    this.announce();
    const t = setTimeout(() => {
      if (this.pairing && this.pairing.expires <= Date.now()) this.stopPairing();
    }, CODE_TTL + 500);
    t.unref();
    this.changed();
    return this.getState();
  }

  stopPairing(): DevicesState {
    this.pairing = null;
    if (!this.data.peers.length) this.goOffline();
    this.announce();
    this.changed();
    return this.getState();
  }

  /** Listens for iAgentHub on other computers of this network for a while (the "Enter a code" form is open). */
  scan(): DevicesState {
    this.scanUntil = Date.now() + 10 * 60_000;
    this.startDiscovery();
    this.announce();
    return this.getState();
  }

  /** Pairs with the computer that shows `code`, at `address` or found in this network. */
  async join(code: string, address?: string): Promise<DevicesState> {
    if (cleanCode(code).length !== 12) throw new Error('The code has 12 letters and numbers, like ABCD-EFGH-JKLM.');
    const secret = codeSecret(code);
    let targets: { host: string; port: number }[] = [];
    if (address?.trim()) {
      const a = splitAddr(address);
      if (!a) throw new Error('That address is not valid.');
      targets = [a];
    } else {
      this.scan();
      for (let i = 0; i < 8 && ![...this.found.values()].some((f) => f.pairing); i++) await new Promise((r) => setTimeout(r, 500));
      targets = [...this.found.values()].filter((f) => f.pairing && Date.now() - f.at < 60_000).map((f) => ({ host: f.address, port: f.port }));
      if (!targets.length) throw new Error('No computer showing a code was found in this network. Type its address, shown under the code there.');
    }
    let lastErr: Error = new Error('The other computer could not be reached.');
    for (const t of targets) {
      let ch: Channel;
      try {
        ch = await connect({ host: t.host, port: t.port, me: this.me(), mode: 'pair', secret });
      } catch (e) {
        lastErr = e as Error;
        continue;
      }
      const got = await new Promise<{ id: string; name: string; platform: string; secret: string } | null>((resolve) => {
        const timer = setTimeout(() => resolve(null), 10_000);
        ch.once('message', (m: { t?: string; id?: string; name?: string; platform?: string; secret?: string }) => {
          clearTimeout(timer);
          if (m?.t === 'paired' && m.id && m.secret) resolve({ id: m.id, name: String(m.name ?? ''), platform: String(m.platform ?? ''), secret: m.secret });
          else resolve(null);
        });
        ch.once('close', () => resolve(null));
      });
      if (!got || got.id !== ch.peer.id || Buffer.from(got.secret, 'base64').length !== 32) {
        ch.close();
        lastErr = new Error('Pairing did not finish. Show a new code and try again.');
        continue;
      }
      this.addPeer(got.id, got.name || ch.peer.name, got.platform || ch.peer.platform, Buffer.from(got.secret, 'base64'), `${t.host}:${t.port}`);
      ch.send({ t: 'paired-ok', ...this.me() });
      setTimeout(() => ch.close(), 500);
      this.goOnline();
      setTimeout(() => void this.dial(this.peer(got.id)!), 1200);
      this.changed();
      return this.getState();
    }
    throw lastErr;
  }

  private addPeer(id: string, name: string, platform: string, secret: Buffer, addr?: string) {
    this.clearRuns(id);
    const secure = safeStorage.isEncryptionAvailable();
    if (!secure && process.argv.includes('--headless-worker')) throw new Error('The worker needs an unlocked OS key store.');
    const rec: PeerRec = {
      id,
      name: name.slice(0, 80) || 'Other computer',
      platform,
      secret: secure ? safeStorage.encryptString(secret.toString('base64')).toString('base64') : secret.toString('base64'),
      encrypted: secure,
      addresses: [],
      lastAddr: addr,
      pairedAt: Date.now(),
    };
    this.data.peers = [...this.data.peers.filter((p) => p.id !== id), rec];
    this.save();
  }

  private secretOf(p: PeerRec): Buffer | null {
    try {
      const b64 = p.encrypted ? safeStorage.decryptString(Buffer.from(p.secret, 'base64')) : p.secret;
      const b = Buffer.from(b64, 'base64');
      return b.length === 32 ? b : null;
    } catch {
      return null;
    }
  }

  // ---------- network ----------

  private goOnline() {
    this.listen();
    this.startDiscovery();
    this.announce();
    this.dialAll();
  }

  private goOffline() {
    if (this.scanUntil > Date.now()) return;
    this.server?.close();
    this.server = null;
    this.udp?.close();
    this.udp = null;
  }

  private listen(host = LISTEN_HOST) {
    if (this.server) return;
    const srv = net.createServer((s) => this.onIncoming(s));
    srv.on('error', (e: NodeJS.ErrnoException) => {
      this.server = null;
      // A system without IPv6: listen on IPv4 only.
      if (host === '::' && (e.code === 'EAFNOSUPPORT' || e.code === 'EADDRNOTAVAIL' || e.code === 'EINVAL')) return this.listen('0.0.0.0');
      this.listenError = e.code === 'EADDRINUSE' ? `Port ${PORT} is used by another program, so other computers can not reach this one.` : `Other computers can not reach this one: ${e.message}`;
      this.changed();
    });
    srv.listen({ port: PORT, host, ipv6Only: false }, () => {
      this.listenError = undefined;
      this.changed();
    });
    this.server = srv;
  }

  private onIncoming(socket: net.Socket) {
    if (this.handshakes > 16) return socket.destroy();
    this.handshakes++;
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        this.handshakes--;
      }
    };
    accept(
      socket,
      this.me(),
      (h: Hello) => {
        if (h.mode === 'pair') return this.pairing && this.pairing.expires > Date.now() ? codeSecret(this.pairing.code) : null;
        const p = this.peer(h.id);
        return p ? this.secretOf(p) : null;
      },
      (h) => {
        if (h.mode !== 'pair' || !this.pairing) return;
        if (++this.pairing.fails >= 5) {
          this.pairing = null;
          this.emit('notice', 'Pairing stopped: the code was typed wrong too many times. Show a new code to try again.');
          this.changed();
        }
      },
    )
      .then(({ channel, hello }) => {
        finish();
        if (hello.mode === 'pair') this.finishPairing(channel);
        else this.register(channel);
      })
      .catch(() => finish());
  }

  /** This computer showed the code; the other one typed it. */
  private finishPairing(ch: Channel) {
    if (!this.pairing) return ch.close();
    this.pairing = null;
    const secret = randomBytes(32);
    ch.send({ t: 'paired', ...this.me(), secret: secret.toString('base64') });
    const timer = setTimeout(() => ch.close(), 10_000);
    ch.once('message', (m: { t?: string; id?: string; name?: string; platform?: string }) => {
      clearTimeout(timer);
      if (m?.t === 'paired-ok' && m.id === ch.peer.id) {
        this.addPeer(ch.peer.id, String(m.name ?? ch.peer.name), String(m.platform ?? ch.peer.platform), secret, undefined);
        this.emit('notice', `Paired with ${String(m.name ?? ch.peer.name)}.`);
      }
      setTimeout(() => ch.close(), 300);
      this.changed();
    });
  }

  private startDiscovery() {
    if (this.udp || !DISCOVERY_PORT) return;
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    s.on('error', () => {
      s.close();
      if (this.udp === s) this.udp = null;
    });
    s.on('message', (buf, rinfo) => {
      try {
        const m = JSON.parse(buf.toString('utf8')) as { app?: string; v?: number; id?: string; name?: string; port?: number; pairing?: boolean; ask?: boolean };
        if (m.app !== 'iagenthub' || m.v !== 1 || !m.id || m.id === this.data.id) return;
        if (m.ask) {
          // Someone opened "Enter a code": answer if this one shows a code.
          if (this.pairing) this.announce();
          return;
        }
        const port = Number(m.port) || PORT;
        this.found.set(m.id, { name: String(m.name ?? '').slice(0, 80), address: rinfo.address, port, pairing: !!m.pairing, at: Date.now() });
        const p = this.peer(m.id);
        if (p) {
          const addr = `${rinfo.address}:${port}`;
          if (p.lastAddr !== addr) {
            p.lastAddr = addr;
            this.save();
          }
          if (!this.live.has(p.id)) void this.dial(p);
        }
        this.changed();
      } catch {
        /* not ours */
      }
    });
    s.bind(DISCOVERY_PORT, () => {
      try {
        s.setBroadcast(true);
      } catch {
        /* ignore */
      }
      this.announce();
      if (this.scanUntil > Date.now()) this.ask();
    });
    this.udp = s;
  }

  private broadcast(msg: Buffer) {
    if (!this.udp) return;
    const targets = new Set(['255.255.255.255', ...localIPv4().map((i) => i.broadcast)]);
    for (const t of targets) this.udp.send(msg, DISCOVERY_PORT, t, () => {});
  }

  private announce() {
    if (!this.udp || !this.server) return;
    this.broadcast(Buffer.from(JSON.stringify({ app: 'iagenthub', v: 1, id: this.data.id, name: this.name, port: PORT, pairing: !!this.pairing && this.pairing.expires > Date.now() })));
  }

  private ask() {
    this.broadcast(Buffer.from(JSON.stringify({ app: 'iagenthub', v: 1, id: this.data.id, ask: true })));
  }

  private dialAll() {
    if (this.scanUntil > Date.now()) this.ask();
    for (const p of this.data.peers) if (!this.live.has(p.id)) void this.dial(p);
  }

  private async dial(p: PeerRec) {
    if (!p || this.live.has(p.id) || this.dialing.has(p.id)) return;
    const secret = this.secretOf(p);
    if (!secret) {
      p.lastError = 'The pairing key can not be read on this computer. Remove it and pair again.';
      return;
    }
    let addrs = [...new Set([p.lastAddr, ...p.addresses, ...(p.seen ?? [])].filter((a): a is string => !!a))];
    if (!addrs.length) return;
    this.dialing.add(p.id);
    try {
      // Off the shared network the last address does not answer: the one that answers first is tried first.
      if (addrs.length > 1) {
        const first = await Promise.any(
          addrs.map(async (a) => {
            const t = splitAddr(a);
            if (!t) throw new Error('bad');
            await reachable(t.host, t.port);
            return a;
          }),
        ).catch(() => undefined);
        if (first) addrs = [first, ...addrs.filter((a) => a !== first)];
      }
      for (const a of addrs) {
        const t = splitAddr(a);
        if (!t) continue;
        try {
          const ch = await connect({ host: t.host, port: t.port, me: this.me(), mode: 'peer', secret, expectId: p.id });
          if (p.addresses.includes(a) || p.lastAddr !== `${t.host}:${t.port}`) {
            p.lastAddr = `${t.host}:${t.port}`;
            this.save();
          }
          this.register(ch);
          return;
        } catch {
          /* next address */
        }
      }
      if (p.lastError !== 'Not reachable right now.') {
        p.lastError = 'Not reachable right now.';
        this.changed();
      }
    } finally {
      this.dialing.delete(p.id);
    }
  }

  private register(ch: Channel) {
    const p = this.peer(ch.peer.id);
    if (!p) return ch.close();
    const old = this.live.get(p.id);
    if (old && !old.ch.isClosed) {
      // Both opened a connection at the same time: both keep the one the lower id opened.
      const preferred = [this.data.id, p.id].sort()[0];
      const keepOld = old.ch.initiatorId === preferred && ch.initiatorId !== preferred;
      if (keepOld) return ch.close();
      old.ch.removeAllListeners('close');
      old.ch.close();
    }
    const l: Live = { ch, chats: new Map(), open: new Set(), pending: new Map(), lastSeen: Date.now(), serves: NO_SERVES, roHas: 0, roRev: '', control: false, controlDiscord: false, controlChats: [], served: new Set() };
    this.live.set(p.id, l);
    p.name = ch.peer.name || p.name;
    p.platform = ch.peer.platform || p.platform;
    p.lastError = undefined;
    this.save();
    ch.on('message', (m: Record<string, unknown>) => {
      l.lastSeen = Date.now();
      void this.onMessage(p.id, l, m);
    });
    ch.on('close', () => {
      if (this.live.get(p.id) === l) this.live.delete(p.id);
      for (const r of l.pending.values()) {
        clearTimeout(r.timer);
        r.reject(new NoAnswer('The connection to the other computer was lost.'));
      }
      l.pending.clear();
      if (l.chats.size) this.emit('remote-chats');
      if (l.wraps?.length) this.emit('remote-wraps');
      if (l.serves.access.length || l.served.size) this.emit('services', p.id);
      if (l.control || l.controlDiscord) this.emit('control');
      this.changed();
      this.emit('presence');
    });
    // With this computer's addresses (also Tailscale or another VPN), so the other one finds it off the shared network too.
    ch.send({ t: 'presence', name: this.name, open: this.host.openConversations(), addrs: localIPv4().map((i) => i.address), port: PORT });
    this.sendServices();
    this.pushControl(true);
    this.changed();
    if (old?.chats.size) this.emit('remote-chats');
    for (const [id, run] of this.chatRuns) {
      if (run.peerId !== p.id) continue;
      run.last = undefined;
      this.pushChat(id);
    }
    this.pushWraps();
    if (old?.wraps?.length) this.emit('remote-wraps');
    setTimeout(() => void this.syncWith(p.id).catch(() => {}), 1500);
  }

  private heartbeat() {
    const now = Date.now();
    for (const [id, l] of this.live) {
      if (now - l.lastSeen > DEAD_AFTER) {
        l.ch.close();
        this.live.delete(id);
        continue;
      }
      l.ch.send({ t: 'ping' });
    }
  }

  private request<T>(l: Live, op: string, args: Record<string, unknown> = {}, timeout = REQ_TIMEOUT): Promise<T> {
    const rid = this.rid++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        l.pending.delete(rid);
        reject(new NoAnswer('The other computer did not answer in time.'));
      }, timeout);
      l.pending.set(rid, { resolve: resolve as (v: unknown) => void, reject, timer });
      if (!l.ch.send({ t: 'req', rid, op, args })) {
        /* buffered; the answer still comes */
      }
    });
  }

  private async onMessage(peerId: string, l: Live, m: Record<string, unknown>) {
    if (this.live.get(peerId) !== l) return;
    switch (m.t) {
      case 'chat-update': {
        if (typeof m.id !== 'string' || !UUID_RE.test(m.id)) return;
        if (m.chat === null) l.chats.delete(m.id);
        else {
          const chat = chatView((m.chat ?? {}) as RemoteChatView);
          if (!chat || chat.id !== m.id) return;
          const prev = l.chats.get(m.id);
          l.chats.set(m.id, chat);
          if (chat.status === 'waiting' && (prev?.status !== 'waiting' || prev.reason !== chat.reason))
            this.emit('remote-waiting', this.peer(peerId)?.name, chat.reason || 'The agent needs an answer.');
        }
        this.emit('remote-chats');
        return;
      }
      case 'team-wraps': {
        const before = l.wraps ?? [];
        l.wraps = (Array.isArray(m.list) ? (m.list as unknown[]) : []).map(wrapView).filter((x): x is TeamWrapView => !!x).slice(0, 20);
        const name = this.peer(peerId)?.name ?? 'the other computer';
        for (const w of l.wraps) {
          const was = before.find((x) => x.id === w.id);
          if (w.check?.status === 'failed' && (was?.check?.status !== 'failed' || was.check.at !== w.check.at)) this.emit('notice', `${w.name} on ${name}: Cross-check found problems before the push. The manager got them; you can read them here.`);
          if (was && w.step === 'done' && was.step !== 'done') this.emit('notice', `${w.name} on ${name} is on Git. You can take it over now.`);
        }
        this.emit('remote-wraps');
        return;
      }
      case 'ping':
        l.ch.send({ t: 'pong' });
        return;
      case 'presence': {
        l.open = new Set(Array.isArray(m.open) ? (m.open as unknown[]).map(String) : []);
        const p = this.peer(peerId);
        if (p && 'addrs' in m) {
          const seen = cleanSeen(m.addrs, m.port);
          if (seen.join(',') !== (p.seen ?? []).join(',')) {
            p.seen = seen;
            this.save();
          }
        }
        if (p && typeof m.name === 'string' && m.name && m.name !== p.name) {
          p.name = m.name.slice(0, 80);
          this.save();
          if (l.chats.size) this.emit('remote-chats');
        }
        this.changed();
        this.emit('presence');
        return;
      }
      case 'poke':
        this.syncSoon(peerId, 1200);
        return;
      case 'unpair':
        this.forget(peerId);
        this.emit('notice', `${this.peer(peerId)?.name ?? 'The other computer'} removed the pairing.`);
        return;
      case 'services': {
        l.serves = servesOf(m.serves);
        l.ro = typeof m.ro === 'string' ? m.ro.slice(0, 64) : undefined;
        l.roHas = Math.min(5000, Math.max(0, Math.floor(Number(m.roHas) || 0)));
        l.roRev = typeof m.roRev === 'string' ? m.roRev.slice(0, 64) : '';
        l.control = m.control === true;
        l.controlDiscord = m.discord === true;
        if (!l.control && !l.controlDiscord) l.controlChats = [];
        this.emit('services', peerId);
        this.emit('control');
        this.changed();
        this.pushAlive();
        return;
      }
      case 'svc-pending': {
        // Server requests from chats here, waiting on that computer: answered here too.
        const use = this.peer(peerId)?.useServices === true;
        // Also those of chats started from here there, without using its servers here.
        const list = Array.isArray(m.list) ? (m.list as AccessRequest[]).slice(0, 50) : [];
        this.emit('svc-pending', peerId, list.filter((r) => typeof r?.hubId === 'string' && (l.chats.has(r.hubId) || (use && l.serves.access.length > 0 && r.hubId.startsWith('peer:')))));
        return;
      }
      case 'svc-alive': {
        if (this.peer(peerId)?.allowServices !== true) return;
        l.served = new Set((Array.isArray(m.ids) ? (m.ids as unknown[]) : []).map(String).filter((x) => UUID_RE.test(x) || /^[\w-]{1,80}$/.test(x)).slice(0, 500));
        this.emit('services', peerId);
        return;
      }
      case 'control-chats': {
        if (!l.control && !l.controlDiscord) return;
        l.controlChats = (Array.isArray(m.list) ? (m.list as unknown[]) : []).map(controlChat).filter((x): x is ControlChat => !!x).slice(0, 100);
        this.emit('control');
        return;
      }
      case 'control-event': {
        if (!l.control && !l.controlDiscord) return;
        const c = controlChat(m.chat);
        const kind = String(m.kind);
        if (c && ['waiting', 'done', 'error'].includes(kind)) this.emit('control-event', peerId, c, kind, String(m.title ?? '').slice(0, 300), String(m.body ?? '').slice(0, 8000));
        return;
      }
      case 'res': {
        const r = l.pending.get(Number(m.rid));
        if (!r) return;
        l.pending.delete(Number(m.rid));
        clearTimeout(r.timer);
        if (m.ok) r.resolve(m.data);
        else r.reject(new Error(String(m.error ?? 'The other computer could not do it.')));
        return;
      }
      case 'req': {
        try {
          const data = await this.handle(peerId, String(m.op), (m.args ?? {}) as Record<string, unknown>);
          l.ch.send({ t: 'res', rid: m.rid, ok: true, data });
        } catch (e) {
          l.ch.send({ t: 'res', rid: m.rid, ok: false, error: (e as Error).message });
        }
        return;
      }
    }
  }

  // ---------- answering the other computer ----------

  private async handle(peerId: string, op: string, a: Record<string, unknown>): Promise<unknown> {
    const o = this.data.options;
    switch (op) {
      case 'svc':
      case 'svc-decide': {
        const p = this.peer(peerId);
        if (!p || p.allowServices !== true || !this.serve)
          throw new Error(`${this.name} does not let ${p?.name ?? 'this computer'} use its servers and monitoring. Turn it on there in Settings → Devices.`);
        if (op === 'svc-decide') {
          this.serve.decide(peerId, String(a.requestId ?? ''), String(a.choice ?? 'deny'));
          return { ok: true };
        }
        const what = a.what === 'imon' ? 'imon' : 'access';
        const hubId = String(a.hubId ?? '');
        if (!/^[\w-]{1,80}$/.test(hubId)) throw new Error('Bad chat id.');
        this.live.get(peerId)?.served.add(hubId);
        return this.serve.call(peerId, p.name, what, a);
      }
      case 'ro-please': {
        const p = this.peer(peerId);
        if (!p || !(this.serve?.roCount?.() ?? 0)) throw new Error(`${this.name} has no read-only server accounts of its own.`);
        // Asked anew, also after a no; only the user here says yes.
        if (p.shareRo !== true) {
          p.shareRo = undefined;
          this.save(true);
          this.changed();
          this.emit('notice', `${p.name} asks to use the read-only server accounts made here. Answer it in the iAgentHub window.`);
        }
        return { ok: true };
      }
      case 'ro-known': {
        if (!this.peer(peerId) || !this.serve?.known) return { ids: [] };
        return { ids: await this.serve.known(roWantedOf(a.wanted)) };
      }
      case 'ro-accounts': {
        const p = this.peer(peerId);
        if (!p || p.shareRo !== true || !this.serve?.accounts) throw new Error(`${this.name} does not share its read-only server accounts with ${p?.name ?? 'this computer'}.`);
        return { accounts: await this.serve.accounts(p.name, roWantedOf(a.wanted)) };
      }
      case 'chat-ask': {
        // Only for a chat this computer started there and still sees.
        const chat = this.live.get(peerId)?.chats.get(String(a.chat ?? ''));
        if (!chat || !this.askHook) throw new Error('That chat was not started from ' + this.name + '.');
        const clip = (v: unknown, n: number) => String(v ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').slice(0, n);
        const buttons = Array.isArray(a.buttons) ? (a.buttons as unknown[]).slice(0, 3).map((b) => clip(b, 40)).filter(Boolean) : [];
        if (buttons.length < 2) throw new Error('Bad question.');
        const r = await this.askHook(this.peer(peerId)?.name ?? 'the other computer', chat.name, {
          title: clip(a.title, 80), message: clip(a.message, 600), detail: clip(a.detail, 4000), buttons,
          checkboxLabel: a.checkboxLabel ? clip(a.checkboxLabel, 120) : undefined, checkboxChecked: a.checkboxChecked === true,
        });
        // Says that a box ticked from the start was shown so; earlier versions did not know that.
        return { ...r, ticked: true };
      }
      case 'control-write':
      case 'control-say': {
        // An earlier version does not say which: it only had Telegram. Asked again before the Enter: it can be turned off meanwhile.
        const may = () => {
          const p = this.peer(peerId);
          return !!p && (a.via === 'discord' ? p.allowDiscord : p.allowControl) === true;
        };
        if (!may() || !this.control) throw new Error(`${this.name} does not let ${this.peer(peerId)?.name ?? 'this computer'} type into its chats.`);
        const id = String(a.id ?? '');
        const chat = this.control.list().find((c) => c.id === id);
        if (!chat) throw new Error('That chat is not running any more.');
        if (chat.atShell) throw new Error('The agent is not in its terminal any more, so nothing was sent.');
        const text = String(a.text ?? '').slice(0, 100_000);
        if (chat.locked && text !== '\r') throw new Error('That chat asks something that is answered only on its own computer.');
        if (op === 'control-write') {
          // Which way it went: with its Enter, or only typed. Earlier versions do not tell, and get their Enter apart.
          return { ok: true, how: (await this.control.write(id, text, may)) ?? 'sent' };
        }
        return { ok: await this.control.say(id, text, may) };
      }
      case 'team-missing':
        return { missing: UUID_RE.test(String(a.team)) ? ((await this.wraps?.missing(String(a.team))) ?? '') : '' };
      case 'team-wrap': {
        // As for Take over, being paired is enough to have the work here put on Git; its chats and questions need the switches.
        const p = this.peer(peerId);
        const team = String(a.team ?? '');
        if (!p || !this.wraps || !UUID_RE.test(team)) throw new Error('That team is not there.');
        const now = this.wraps.list().find((w) => w.id === team);
        if (a.what === 'start') {
          if (!now || now.step === 'done') await this.wraps.start(team);
          this.wrapFor.set(team, peerId);
          this.emit('notice', `${p.name} wraps up the team ${this.wraps.list().find((w) => w.id === team)?.name ?? ''} here: its work goes to Git.`);
        } else {
          if (!now || this.wrapFor.get(team) !== peerId) throw new Error(`This team is not wrapped up from ${p.name}.`);
          if (a.what === 'stop') this.wraps.stop(team);
          else if (a.what === 'anyway') {
            if (p.allowChats !== true || p.allowAnswers !== true) throw new Error(`${this.name} does not let ${p.name} answer questions. Turn it on there in Settings → Devices.`);
            this.wraps.anyway(team, Number(a.check));
          } else throw new Error('Unknown request.');
        }
        this.pushWraps();
        return { ok: true };
      }
      case 'chat-start':
      case 'chat-answer':
      case 'chat-say':
      case 'chat-stop':
      case 'chat-close': {
        const p = this.peer(peerId);
        if (!p || p.allowChats !== true)
          throw new Error(`${this.name} does not let ${p?.name ?? 'this computer'} start chats. Turn it on there in Settings → Devices.`);
        if (op === 'chat-start') {
          const input = chatInput(a);
          const origin = typeof a.origin === 'string' ? a.origin : '';
          const there = typeof a.there === 'string' && a.there.length < 1000 && !/[\x00-\x1f]/.test(a.there) ? a.there : '';
          const cwd = chatFolder(input.cwd, origin, this.data.mappings[peerId] ?? {}, this.host.localProjects(), this.host.projectsRoot(), there);
          if (!cwd) {
            const key = `${peerId}|${input.cwd}`;
            const pending = this.pendingFolders.get(key) ?? { peerId, cwd: input.cwd, count: 1, claude: 0, codex: 0 };
            this.pendingFolders.set(key, { ...pending, chat: true });
            this.changed();
            // Said here too: the folder is set up on this computer, not on the one that asked.
            if (!pending.chat) this.emit('notice', `${p.name} wants to start a chat in ${path.basename(input.cwd) || input.cwd}, but that project has no folder here yet. Choose one in Settings → Devices → Projects not found on this computer.`);
            throw new Error(`${path.basename(input.cwd) || 'This project'} has no folder on ${this.name} yet. On ${this.name}, open Settings → Devices → Projects not found on this computer: for ${input.cwd} choose Use existing folder…, Create here, Create with files or Get from Git. Then start the chat again.`);
          }
          // Never in a whole drive, a folder of the system, AppData or a hidden folder of the home folder; the home folder itself is fine (chats without a project run there).
          // Checked on the folder as it really is (junctions, short names like PROGRA~1 and trailing dots resolved), and that is where it runs.
          let real: string;
          try {
            real = fs.realpathSync.native(cwd);
          } catch {
            throw new Error(`${cwd} is not a folder on ${this.name}.`);
          }
          const home = fs.realpathSync.native(os.homedir());
          const isHome = process.platform === 'linux' ? real === home : real.toLowerCase() === home.toLowerCase();
          if (!isHome && folderProblem(real)) throw new Error(`${cwd} is not a project folder, so ${this.name} does not start a chat from another computer there.`);
          const id = this.host.chats.start({ ...input, cwd: real }, a.delegated === true, p.name);
          const key = `${peerId}|${input.cwd}`;
          if (this.pendingFolders.get(key)?.chat) {
            this.pendingFolders.delete(key);
            this.changed();
          }
          this.chatRuns.set(id, { peerId, completed: 0 });
          this.pushChat(id);
          this.emit('notice', `${p.name} started a chat here: ${this.host.chats.view(id)?.name || input.name || path.basename(cwd)}`);
          return { id };
        }
        const id = a.id;
        if (typeof id !== 'string' || !UUID_RE.test(id) || this.chatRuns.get(id)?.peerId !== peerId || !this.host.chats.view(id))
          throw new Error('This computer did not start that chat or it has closed.');
        if (op === 'chat-answer') {
          const { question, choice } = a;
          const connection = this.live.get(peerId);
          const allowed = () => this.peer(peerId) === p && p.allowChats === true && p.allowAnswers === true &&
            this.chatRuns.get(id)?.peerId === peerId && !!connection && this.live.get(peerId) === connection && !connection.ch.isClosed;
          if (!allowed()) throw new Error('Answering questions is not allowed on this computer.');
          if (typeof question !== 'string' || !UUID_RE.test(question) || typeof choice !== 'number' || !Number.isInteger(choice) || choice < 1 || choice > 9)
            throw new Error('Invalid question or choice.');
          await this.host.chats.answer(id, question, choice, allowed);
          this.pushChat(id);
          return { ok: true };
        }
        if (op === 'chat-close' && this.chatRuns.get(id)?.team) throw new Error(`It was not started from ${p.name}, so it is closed on ${this.name}, or with Take over.`);
        const action = op === 'chat-say' ? 'say' : op === 'chat-stop' ? 'stop' : 'close';
        this.host.chats.act(id, action, p.name, action === 'say' ? message(a.text) : undefined);
        if (action === 'close') this.endChat(id);
        else this.chatsChanged();
        return { ok: true };
      }
      case 'manifest':
        return this.manifest(a.mem === MEM_VERSION);
      case 'lines': {
        if (!groupOn(o, 'conversations')) throw new Error('Conversations are not shared from this computer.');
        const kind: ConvKind = a.kind === 'codex' ? 'codex' : a.kind === 'gemini' ? 'gemini' : 'claude';
        const id = String(a.id ?? '').toLowerCase();
        if (!UUID_RE.test(id)) throw new Error('Bad id.');
        const file = this.index.fileOf(kind, id);
        if (!file) throw new Error('This conversation is not here.');
        return readLines(file, typeof a.afterId === 'string' ? a.afterId : null, typeof a.cursor === 'number' ? a.cursor : undefined);
      }
      case 'items': {
        const name = String(a.coll ?? '');
        const c = this.host.collections[name] ?? this.ownCollections()[name];
        if (!c || !groupOn(o, c.group)) throw new Error('Not shared from this computer.');
        const r = await c.read();
        const out: Record<string, unknown> = {};
        for (const id of Array.isArray(a.ids) ? (a.ids as string[]) : []) if (r && id in r.items) out[id] = r.items[id];
        return out;
      }
      case 'takeover': {
        const kind: ConvKind = a.kind === 'codex' ? 'codex' : a.kind === 'gemini' ? 'gemini' : 'claude';
        const id = String(a.id ?? '').toLowerCase();
        const ok = await this.host.closeConversation(kind, id);
        this.sendPresence(true);
        return { ok };
      }
      case 'hand-over': {
        // Chats that work in one folder go to the other computer: only when their work is on the Git server.
        const items = convItems(a.items);
        const list = await this.index.list();
        const dirOf = new Map<string, string>();
        for (const x of items) {
          const cwd = list.find((c) => c.kind === x.kind && c.id === x.id)?.cwd;
          if (cwd && isDir(cwd)) dirOf.set(`${x.kind}:${x.id}`, this.workDir(x, cwd));
        }
        const cwds = [...new Set(dirOf.values())];
        const run = `${peerId}:${String(a.run ?? '')}`;
        // Done before the other computer stops waiting for it, or not at all.
        const end = Date.now() + Math.min(Math.max(Number(a.ms) || 390_000, 1000), 390_000);
        const line = this.live.get(peerId);
        let ended: (busy?: ConvRef[]) => void = () => {};
        const h: HandOver = { off: false, closed: new Promise((r) => (ended = r)) };
        const handing = (this.handing ??= new Map());
        handing.set(run, h);
        setTimeout(() => handing.get(run) === h && handing.delete(run), 15 * 60_000).unref();
        const left = (ms: number) => {
          const rest = end - Date.now();
          if (h.off || line?.ch.isClosed) throw new Error('The other computer did not wait for it.');
          if (rest <= 0) throw new Error('It took too long.');
          return Math.min(ms, rest);
        };
        // Work that is not on the Git server is said before anything is closed: these chats then stay as they are.
        try {
          for (const cwd of cwds) await workReady(cwd, this.name, left, this.syncsFiles(peerId, cwd));
          left(1);
        } catch (e) {
          ended();
          throw e;
        }
        const busy = items.filter((x) => this.host.busyConversation(x.kind, x.id));
        const at: Record<string, WorkAt> = {};
        try {
          for (const x of items) if (!(await this.host.closeConversation(x.kind, x.id))) throw new Error('A chat did not close.');
          for (const cwd of cwds) {
            // Once more: they may have changed something until they closed.
            const work = await workReady(cwd, this.name, left, this.syncsFiles(peerId, cwd));
            if (work) for (const [k, dir] of dirOf) if (dir === cwd) at[k] = work;
          }
          left(1);
          ended(busy);
        } catch (e) {
          this.reopen(items, busy);
          ended();
          throw e;
        } finally {
          this.sendPresence(true);
        }
        return { busy: busy.map((x) => `${x.kind}:${x.id}`), at };
      }
      case 'work-at': {
        // A take-over the other computer did not finish: where the work of this chat, closed here meanwhile, is.
        const [x] = convItems([a]);
        const cwd = x && (await this.index.list()).find((c) => c.kind === x.kind && c.id === x.id)?.cwd;
        if (!cwd) throw new Error(`This chat is not found on ${this.name}, so it is not known where its work is.`);
        if (!isDir(cwd)) throw new Error(`Its folder ${cwd} is not there on ${this.name} right now, so it is not known where its work is.`);
        const dir = this.workDir(x, cwd);
        return { work: (await workReady(dir, this.name, (ms) => ms, this.syncsFiles(peerId, dir))) ?? null };
      }
      case 'hand-off': {
        // The other computer gave up waiting: what is going on stops, and what was closed is opened again.
        const run = `${peerId}:${String(a.run ?? '')}`;
        const h = this.handing?.get(run);
        if (!h) return { ok: false };
        h.off = true;
        const busy = await h.closed;
        if (busy && this.handing?.delete(run)) this.reopen(convItems(a.items), busy);
        this.sendPresence(true);
        return { ok: true };
      }
      case 'hand-back': {
        this.handing?.delete(`${peerId}:${String(a.run ?? '')}`);
        this.reopen(convItems(a.items), convItems(a.busy));
        this.sendPresence(true);
        return { ok: true };
      }
      case 'git-state': {
        // Where the project of a conversation stands here: commits not pushed and changes not committed do not reach the other computer.
        const kind: ConvKind = a.kind === 'codex' ? 'codex' : a.kind === 'gemini' ? 'gemini' : 'claude';
        const id = String(a.id ?? '').toLowerCase();
        const own = (await this.index.list()).find((c) => c.kind === kind && c.id === id)?.cwd;
        if (!own || !isDir(own)) return null;
        const cwd = this.workDir({ kind, id }, own);
        const s = await gitState(cwd);
        // No Git server (a home folder someone ran git init in, a local try-out): there is nothing to push, so nothing to say.
        if (!s || !(await hasRemote(cwd))) return null;
        // A branch without its own branch on the server whose commits are there already (pushed under another branch) is not missing.
        const upstream = !!s.upstream || (await onServer(cwd));
        // A team worker's worktree is named with its project, so the user knows where to push.
        const wt = /^(.*)[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)$/.exec(cwd);
        const folder = wt ? `${path.basename(wt[1])} (worktree ${wt[2]})` : path.basename(cwd);
        return { branch: s.branch, ahead: s.ahead && wt && (await onServer(cwd)) ? 0 : s.ahead, changed: s.changed + s.untracked, upstream, folder, work: await worktreeWork(cwd) };
      }
      case 'files-on':
        return this.filesOnRequest(peerId, String(a.folder ?? ''), String(a.theirs ?? ''));
      case 'files-off': {
        const folder = this.servedFolder(peerId, a.folder);
        if (folder) {
          this.filesOff(peerId, folder, false);
          this.emit('notice', `${this.peer(peerId)?.name ?? 'The other computer'} stopped keeping the files of ${path.basename(folder)} the same.`);
        }
        return { ok: true };
      }
      case 'files-list': {
        const folder = this.servedFolder(peerId, a.folder);
        if (!folder) throw new Error('FILES_OFF');
        const st = await this.scanPair(peerId, folder);
        return { files: st.files };
      }
      case 'files-left': {
        const folder = this.servedFolder(peerId, a.folder);
        if (!folder) throw new Error('FILES_OFF');
        return { list: await leftOutFolders(folder) };
      }
      case 'files-also': {
        const folder = this.servedFolder(peerId, a.folder);
        if (!folder) throw new Error('FILES_OFF');
        // Not asked here first, like files-on: the folder is one that is already kept the same with this paired computer, and
        // all this can add is a dist or release folder in it (cleanAlso). The user is told, and can turn it off here too.
        const also = await this.applyAlso(peerId, folder, cleanAlso(a.also));
        this.emit('notice', `${this.peer(peerId)?.name ?? 'The other computer'} chose which build folders of ${path.basename(folder)} are kept the same: ${also.length ? also.join(', ') : 'none'}.`);
        return { also };
      }
      case 'files-read': {
        const folder = this.servedFolder(peerId, a.folder);
        if (!folder) throw new Error('FILES_OFF');
        const abs = fileIn(folder, a.rel, this.folderState(peerId, folder, this.data.files[peerId]?.[folder] ?? '').also);
        if (!abs || !(await staysIn(folder, abs))) throw new Error('Not a file of this folder.');
        const s = await fsp.lstat(abs);
        if (!s.isFile()) throw new Error('Not a file of this folder.');
        return readPiece(abs, Number(a.offset) || 0);
      }
      default:
        throw new Error('Unknown request.');
    }
  }

  private async manifest(memOk: boolean): Promise<Manifest> {
    const o = this.data.options;
    await this.scanCollections();
    const colls: Manifest['colls'] = {};
    for (const [name, c] of Object.entries(this.allCollections())) if (groupOn(o, c.group) && (memOk || name !== 'memory')) colls[name] = this.state[name] ?? {};
    const projects: Record<string, string> = {};
    let convs: ConvInfo[] | undefined;
    let titles: Record<string, string> | undefined;
    if (groupOn(o, 'conversations')) {
      convs = await this.index.list();
      titles = this.codexTitleLines(new Set(convs.filter((c) => c.kind === 'codex').map((c) => c.id)));
    }
    const cwds = new Set<string>((convs ?? []).map((c) => c.cwd));
    const urls: Record<string, string> = {};
    for (const cwd of cwds) {
      projects[cwd] = gitRemoteOf(cwd);
      const u = gitUrlOf(cwd);
      if (u) urls[cwd] = u;
    }
    const places: Record<string, ChatPlace> = {};
    const plain = new Map<string, ChatPlace>();
    for (const c of convs ?? []) {
      if (!plain.has(c.cwd)) plain.set(c.cwd, placeOf(c.cwd, []));
      const at = plain.get(c.cwd)!;
      const files = at.key ? [] : (this.host.changedFiles?.(c.kind, c.id) ?? []);
      places[`${c.kind}:${c.id}`] = files.length ? placeOf(c.cwd, files) : at;
    }
    return { platform: platformName(), root: this.host.projectsRoot(), home: os.homedir(), convs, titles, projects, urls, places, colls, mem: MEM_VERSION };
  }

  private codexTitleLines(ids: Set<string>): Record<string, string> {
    const out: Record<string, string> = {};
    try {
      for (const line of fs.readFileSync(path.join(CODEX_HOME, 'session_index.jsonl'), 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const id = String((JSON.parse(line) as { id?: string }).id ?? '').toLowerCase();
          if (ids.has(id)) out[id] = line.trim();
        } catch {
          /* skip */
        }
      }
    } catch {
      /* no titles */
    }
    return out;
  }

  // ---------- collections ----------

  private treeCollection(spec: FileTreeSpec, label: string): Collection {
    return {
      group: 'instructions',
      read: () => {
        const items = readTree(spec);
        if (!items) return null;
        const times: Record<string, number> = {};
        for (const rel of Object.keys(items)) {
          try {
            times[rel] = fs.statSync(path.join(spec.root, ...rel.split('/'))).mtimeMs;
          } catch {
            /* gone */
          }
        }
        return { items, times };
      },
      apply: (set, del) => {
        const done: string[] = [];
        for (const [rel, b64] of Object.entries(set)) {
          const abs = inTree(spec, rel) ? safeJoin(spec.root, rel) : null;
          if (!abs || typeof b64 !== 'string') continue;
          if (fs.existsSync(abs)) {
            try {
              if (fs.readFileSync(abs).toString('base64') === b64) {
                done.push(rel);
                continue;
              }
              // The version from before is kept, never just overwritten.
              fs.mkdirSync(path.join(this.trashDir, 'replaced'), { recursive: true });
              fs.copyFileSync(abs, path.join(this.trashDir, 'replaced', `${label}-${rel.replace(/[\\/]/g, '_')}-${Date.now()}`));
            } catch {
              /* keep going */
            }
          }
          writeFileSafe(abs, b64);
          done.push(rel);
        }
        for (const rel of del) {
          const abs = inTree(spec, rel) ? safeJoin(spec.root, rel) : null;
          if (abs) moveToTrash(this.trashDir, abs, label);
          done.push(rel);
        }
        return done;
      },
    };
  }

  private memoryCollection(): Collection {
    const home = os.homedir();
    const sameDir = (a: string, b: string) => {
      const x = path.resolve(a);
      const y = path.resolve(b);
      return process.platform === 'linux' ? x === y : x.toLowerCase() === y.toLowerCase();
    };
    // The home folder is named after the user, so differently on each computer: it has one name everywhere, so both computers mean the same memory.
    const projKey = (cwd: string) => (sameDir(cwd, home) ? '~' : gitRemoteOf(cwd) || path.basename(cwd).toLowerCase());
    let current = new Set<string>();
    const read = async () => {
      const items: Record<string, unknown> = {};
      const times: Record<string, number> = {};
      const where = new Map<string, string>();
      const keys = new Set<string>();
      for (const { dir, cwd } of await memoryDirs(this.index)) {
        const pk = projKey(cwd);
        keys.add(pk);
        const tree = readTree({ root: dir, files: [], dirs: [''] }) ?? {};
        for (const [rel0, b64] of Object.entries(tree)) {
          const rel = rel0.replace(/^\/+/, '');
          const key = `${pk}|${rel}`;
          items[key] = { cwd, b64 };
          const abs = path.join(dir, ...rel.split('/'));
          where.set(key, abs);
          try {
            times[key] = fs.statSync(abs).mtimeMs;
          } catch {
            /* gone */
          }
        }
      }
      current = keys;
      return { items, times, where };
    };
    return {
      group: 'conversations',
      read: async () => {
        const r = await read();
        return { items: r.items, times: r.times };
      },
      hashOf: (v) => (v as { b64?: string }).b64,
      // Only a file of a project that is here under this very name can count as deleted.
      keep: (id) => !current.has(id.split('|')[0]),
      apply: async (set, del, ctx) => {
        const done: string[] = [];
        const local = await read();
        const lists: { key: string; abs: string; b64: string; label: string }[] = [];
        for (const [key, v] of Object.entries(set)) {
          const item = v as { cwd?: string; b64?: string };
          const rel = key.split('|').slice(1).join('|');
          const cwd = item.cwd ? ctx.mapCwd(item.cwd) : null;
          if (!cwd || typeof item.b64 !== 'string') continue;
          const abs = safeJoin(path.join(claudeProjectDir(cwd), 'memory'), rel);
          if (!abs) continue;
          const label = `memory-${path.basename(claudeProjectDir(cwd))}`;
          // The list of memories is joined with the one here (after the files it points to), so a line written on either computer stays.
          if (path.basename(abs) === 'MEMORY.md' && fs.existsSync(abs)) {
            lists.push({ key, abs, b64: item.b64, label });
            continue;
          }
          this.replaceKeeping(abs, item.b64, label);
          done.push(key);
        }
        for (const key of del) {
          const abs = local.where.get(key);
          // The list itself is never removed by a sync.
          if (abs && path.basename(abs) !== 'MEMORY.md') moveToTrash(this.trashDir, abs, 'memory');
          done.push(key);
        }
        for (const it of lists) {
          try {
            const merged = mergeMemoryIndex(fs.readFileSync(it.abs, 'utf8'), Buffer.from(it.b64, 'base64').toString('utf8'), (f) => fs.existsSync(path.join(path.dirname(it.abs), f)));
            this.replaceKeeping(it.abs, Buffer.from(merged, 'utf8').toString('base64'), it.label);
            done.push(it.key);
          } catch (e) {
            console.error('[devices] memory list', (e as Error).message);
          }
        }
        return done;
      },
    };
  }

  /** Writes a file from the other computer. The version that was here is kept in sync-trash/replaced first, never just overwritten. */
  private replaceKeeping(abs: string, b64: string, label: string) {
    if (fs.existsSync(abs)) {
      try {
        if (fs.readFileSync(abs).toString('base64') === b64) return;
        const dir = path.join(this.trashDir, 'replaced');
        fs.mkdirSync(dir, { recursive: true });
        fs.copyFileSync(abs, path.join(dir, `${label}-${path.basename(abs)}-${Date.now()}`));
      } catch {
        /* keep going */
      }
    }
    writeFileSafe(abs, b64);
  }

  private own?: Record<string, Collection>;
  private ownCollections(): Record<string, Collection> {
    this.own ??= {
      claudeConfig: this.treeCollection(CLAUDE_TREE, 'claude'),
      codexConfig: this.treeCollection(CODEX_TREE, 'codex'),
      memory: this.memoryCollection(),
    };
    return this.own;
  }

  private allCollections(): Record<string, Collection> {
    return { ...this.ownCollections(), ...this.host.collections };
  }

  private hashItem(c: Collection, v: unknown) {
    return sha(stableJson(c.hashOf ? c.hashOf(v) : v)).slice(0, 32);
  }

  /** Notes what changed here since last time, with the time it changed. */
  private async scanCollections() {
    const now = Date.now();
    let dirty = false;
    for (const [name, c] of Object.entries(this.allCollections())) {
      let r: Awaited<ReturnType<Collection['read']>>;
      try {
        r = await c.read();
      } catch {
        continue;
      }
      if (!r) continue;
      const st = (this.state[name] ??= {});
      const ids = Object.keys(r.items);
      const known = Object.values(st).filter((x) => !x.d).length;
      for (const id of ids) {
        const h = this.hashItem(c, r.items[id]);
        const cur = st[id];
        if (cur && !cur.d && cur.h === h) continue;
        // First time seen: when it was really changed, so an old setting does not beat a newer one elsewhere.
        st[id] = { h, s: !cur ? Math.min(now, r.times?.[id] ?? now) : now };
        dirty = true;
      }
      // Everything gone at once is more likely a folder that is not there right now than a deletion.
      if (!ids.length && known > 3) continue;
      const present = new Set(ids);
      for (const [id, cur] of Object.entries(st)) {
        if (present.has(id)) continue;
        if (c.keep?.(id)) {
          // Not deleted: a deletion noted earlier is taken back, so it never reaches the other computer.
          if (cur.d) {
            delete st[id];
            dirty = true;
          }
          continue;
        }
        if (cur.d) continue;
        st[id] = { h: '', s: now, d: true };
        dirty = true;
      }
    }
    if (dirty) this.saveState();
  }

  // ---------- syncing ----------

  private resetSyncTimer() {
    clearInterval(this.syncTimer);
    const min = this.data.options.interval;
    if (min > 0) {
      this.syncTimer = setInterval(() => void this.syncAll(), min * 60_000);
      this.syncTimer.unref();
    }
  }

  async syncAll(): Promise<DevicesState> {
    await Promise.all([...this.live.keys()].map((id) => this.syncWith(id).catch(() => {})));
    if (!this.live.size && this.data.peers.length) this.dialAll();
    return this.getState();
  }

  private syncSoon(peerId: string, ms: number) {
    setTimeout(() => void this.syncWith(peerId).catch(() => {}), ms);
  }

  /** Something here changed that the others should get now (an instance closed). */
  poke() {
    for (const l of this.live.values()) l.ch.send({ t: 'poke' });
  }

  // ---------- a main computer: servers, monitoring and Telegram for the others ----------

  // ---------- approvals of a chat started from another computer: asked there ----------

  /**
   * The computer that started this chat here, while it is connected and may answer its questions (Answers on), and
   * for questions about servers also use the servers here. Otherwise the question stays on this computer.
   */
  startedBy(chatId: string, servers = false): { id: string; name: string } | undefined {
    const run = this.chatRuns.get(chatId);
    const l = run && this.live.get(run.peerId);
    const p = run && this.peer(run.peerId);
    if (!l || l.ch.isClosed || !p || p.allowChats !== true || p.allowAnswers !== true) return undefined;
    if (servers && p.allowServices !== true) return undefined;
    return { id: p.id, name: p.name };
  }

  /** The chats here that computer started and still runs, whose server requests it may answer. */
  startedChats(peerId: string): string[] {
    const p = this.peer(peerId);
    if (p?.allowChats !== true || p.allowAnswers !== true || p.allowServices !== true) return [];
    return [...this.chatRuns].filter(([, r]) => r.peerId === peerId).map(([id]) => id);
  }

  /** Asks on the computer that started the chat: you are there, not here. Throws when it cannot be asked there. */
  async askStarter(chatId: string, q: AskThere, servers = false, timeout = 30 * 60_000): Promise<{ response: number; checkboxChecked: boolean }> {
    const by = this.startedBy(chatId, servers);
    const l = by && this.live.get(by.id);
    if (!by || !l) throw new Error('Not started from another computer.');
    this.askedThere.add(chatId);
    this.pushChat(chatId);
    try {
      const r = await this.request<{ response?: unknown; checkboxChecked?: unknown; ticked?: unknown }>(l, 'chat-ask', { chat: chatId, ...q }, timeout);
      const response = Number(r?.response);
      return { response: Number.isInteger(response) ? response : -1, checkboxChecked: r?.checkboxChecked === true || (q.checkboxChecked === true && r?.ticked !== true) };
    } finally {
      this.askedThere.delete(chatId);
      this.pushChat(chatId);
    }
  }

  /** Shows a question of a chat this computer started on another one. Set by the app. */
  askHook: ((from: string, chatName: string, q: AskThere) => Promise<{ response: number; checkboxChecked: boolean }>) | null = null;

  /** This computer's server access and iMonitoring, for computers allowed to use them. Set by the app. */
  serve: {
    offers(): Serves;
    call(peerId: string, peerName: string, what: 'access' | 'imon', a: Record<string, unknown>): Promise<{ status: number; text: string }>;
    decide(peerId: string, requestId: string, choice: string): void;
    pending(peerId: string): AccessRequest[];
    /** The read-only server accounts made here, for a computer that shares them. */
    roStamp?(): string;
    roCount?(): number;
    known?(wanted: RoWanted[]): Promise<string[]>;
    accounts?(peerName: string, wanted: RoWanted[]): Promise<RoGift[]>;
  } | null = null;
  /** The chats here, for a computer whose Telegram may see and type into them. Set by the app. */
  control: { list(): ControlChat[]; write(id: string, data: string, allowed: () => boolean): void | 'sent' | 'typed' | Promise<void | 'sent' | 'typed'>; say(id: string, text: string, allowed: () => boolean): Promise<boolean>; alive(): string[] } | null = null;

  /** Tells each computer what it may use here, and whether its Telegram may see the chats here. */
  sendServices() {
    for (const [peerId, l] of this.live) {
      const p = this.peer(peerId);
      if (!p || l.ch.isClosed) continue;
      const serves = p.allowServices === true && this.serve ? this.serve.offers() : NO_SERVES;
      const ro = p.shareRo === true ? (this.serve?.roStamp?.() ?? '') : '';
      const roHas = p.shareRo === true ? 0 : (this.serve?.roCount?.() ?? 0);
      const roRev = roHas ? (this.serve?.roStamp?.() ?? '') : '';
      const key = JSON.stringify([serves, p.allowControl === true, p.allowDiscord === true, ro, roHas, roRev]);
      if (key === l.sentServices) continue;
      l.sentServices = key;
      l.ch.send({ t: 'services', serves, control: p.allowControl === true, discord: p.allowDiscord === true, ro, roHas, roRev });
      this.changed();
    }
  }

  /** Server requests of that computer's chats, waiting here: shown there too, to be answered there. */
  sendPending() {
    if (!this.serve) return;
    for (const [peerId, l] of this.live) {
      if (this.peer(peerId)?.allowServices !== true || l.ch.isClosed) continue;
      const list = this.serve.pending(peerId);
      const key = JSON.stringify(list.map((r) => r.id));
      if (key === l.sentPending) continue;
      l.sentPending = key;
      l.ch.send({ t: 'svc-pending', list });
    }
  }

  /** The computer whose servers or monitoring an agent here uses: one that offers them for that agent. */
  servedBy(what: 'access' | 'imon', agent: AgentKind): { id: string; name: string } | undefined {
    for (const [peerId, l] of this.live) {
      if (l.ch.isClosed || !l.serves[what].includes(agent)) continue;
      // Only a computer the user chose here: another one offering it is not enough.
      const p = this.peer(peerId);
      if (p?.useServices === true) return { id: p.id, name: p.name };
    }
    return undefined;
  }

  /** A server or monitoring request of a chat here, run on the computer that has them. */
  async callService(peerId: string, args: Record<string, unknown>): Promise<{ status: number; text: string }> {
    const l = this.live.get(peerId);
    if (!l || l.ch.isClosed) return { status: 503, text: `${this.peer(peerId)?.name ?? 'The other computer'} is not reachable right now.` };
    if (this.peer(peerId)?.useServices !== true) return { status: 403, text: 'Using the servers of that computer is turned off in Settings → Devices.' };
    try {
      const r = await this.request<{ status?: unknown; text?: unknown }>(l, 'svc', args, SERVICE_TIMEOUT);
      return { status: Number(r?.status) || 500, text: String(r?.text ?? '') };
    } catch (e) {
      return { status: 502, text: (e as Error).message };
    }
  }

  /** An answer given here to a request that waits on that computer. */
  async decideService(peerId: string, requestId: string, choice: string): Promise<void> {
    const l = this.live.get(peerId);
    if (!l || l.ch.isClosed) throw new Error(`${this.peer(peerId)?.name ?? 'The other computer'} is not reachable right now.`);
    await this.request(l, 'svc-decide', { requestId, choice });
  }

  /** The chats here that used another computer's services and still run, so their approvals there end with them. */
  pushAlive() {
    if (!this.control) return;
    const ids = this.control.alive();
    for (const l of this.live.values()) if (!l.ch.isClosed && l.serves.access.length + l.serves.imon.length) l.ch.send({ t: 'svc-alive', ids });
  }

  /** Chats of other computers whose server requests run here, still running (by their id here). */
  servedChats(): string[] {
    const out: string[] = [];
    for (const [peerId, l] of this.live) if (!l.ch.isClosed && this.peer(peerId)?.allowServices === true) for (const id of l.served) out.push(`peer:${peerId}:${id}`);
    return out;
  }

  private controlTimer?: NodeJS.Timeout;
  /** The chats here, to the computers whose Telegram may see them. */
  pushControl(now = false) {
    if (!now) {
      if (this.controlTimer) return;
      this.controlTimer = setTimeout(() => {
        this.controlTimer = undefined;
        this.pushControl(true);
      }, 700);
      return;
    }
    for (const [peerId, l] of this.live) {
      if (l.ch.isClosed) continue;
      const p = this.peer(peerId);
      const list = (p?.allowControl === true || p?.allowDiscord === true) && this.control ? this.control.list() : [];
      const key = JSON.stringify([p?.allowControl === true, p?.allowDiscord === true, list]);
      if (key === l.sentControl) continue;
      l.sentControl = key;
      l.ch.send({ t: 'control-chats', list });
    }
  }

  /** A chat here needs the user, finished or stopped: told to the computers whose Telegram may see it. */
  pushControlEvent(chat: ControlChat, kind: 'waiting' | 'done' | 'error', title: string, body: string) {
    this.pushControl(true);
    for (const [peerId, l] of this.live) if (!l.ch.isClosed && (this.peer(peerId)?.allowControl === true || this.peer(peerId)?.allowDiscord === true)) l.ch.send({ t: 'control-event', chat, kind, title, body: body.slice(0, 8000) });
  }

  /** Whether that computer lets this one's Telegram, or its Discord, see its chats now. */
  controls(peerId: string, via: ControlVia): boolean {
    const l = this.live.get(peerId);
    return !!l && !l.ch.isClosed && (via === 'discord' ? l.controlDiscord : l.control);
  }

  /** Chats of other computers that this computer's Telegram, or its Discord, may see. */
  controlledChats(via: ControlVia = 'telegram'): { peerId: string; peerName: string; chat: ControlChat }[] {
    const out: { peerId: string; peerName: string; chat: ControlChat }[] = [];
    for (const [peerId, l] of this.live) {
      if (!this.controls(peerId, via)) continue;
      const name = this.peer(peerId)?.name ?? 'other computer';
      for (const chat of l.controlChats) out.push({ peerId, peerName: name, chat });
    }
    return out;
  }

  /** Types into a chat on another computer (its Telegram permission is checked there). */
  async controlType(peerId: string, id: string, text: string, say: boolean, via: ControlVia = 'telegram'): Promise<boolean> {
    const l = this.live.get(peerId);
    if (!l || !this.controls(peerId, via)) return false;
    try {
      const r = await this.request<{ ok?: boolean }>(l, say ? 'control-say' : 'control-write', { id, text, via });
      return r?.ok === true;
    } catch {
      return false;
    }
  }

  /** Answers what a chat on another computer asks: a key, or a text with its Enter. */
  async controlAnswer(peerId: string, id: string, text: string, via: ControlVia): Promise<'sent' | 'refused' | 'typed'> {
    const l = this.live.get(peerId);
    if (!l || !this.controls(peerId, via)) return 'refused';
    const key = /^[0-9a-zA-Z]$/.test(text);
    let how: unknown;
    try {
      const r = await this.request<{ ok?: boolean; how?: string }>(l, 'control-write', { id, text: key ? text : asPaste(text), via });
      if (r?.ok !== true) return 'refused';
      how = r.how;
    } catch (e) {
      return e instanceof NoAnswer && !key ? 'typed' : 'refused';
    }
    if (key || how === 'sent') return 'sent';
    // An older iAgentHub there only types it in and can not check the Enter: that is pressed there by hand.
    return 'typed';
  }

  /** Which conversations are open here changed. */
  sendPresence(force = false) {
    const open = this.host.openConversations();
    const key = open.join(',');
    if (!force && key === this.lastOpen) return;
    this.lastOpen = key;
    for (const l of this.live.values()) l.ch.send({ t: 'presence', name: this.name, open });
  }

  /** `fresh`: a sync that starts now, also when one is running already (its start could be before what is wanted). */
  syncWith(peerId: string, fresh = false): Promise<void> {
    const running = this.syncing.get(peerId);
    if (running) {
      if (fresh) return running.catch(() => {}).then(() => this.syncWith(peerId, true));
      this.again.add(peerId);
      return running;
    }
    const p = (async () => {
      try {
        await this.doSync(peerId, fresh);
      } finally {
        this.syncing.delete(peerId);
        this.changed();
        if (this.again.delete(peerId)) this.syncSoon(peerId, 500);
      }
    })();
    this.syncing.set(peerId, p);
    this.changed();
    return p;
  }

  /** `fresh`: a chat is about to go on here. Its project is not pulled then: that is said, and left to the user. */
  private async doSync(peerId: string, fresh = false) {
    const l = this.live.get(peerId);
    const p = this.peer(peerId);
    if (!l || !p) throw new Error('Not connected.');
    const o = this.data.options;
    const stats = { convs: 0, lines: 0, copies: 0, items: 0 };
    try {
      await this.scanCollections();
      const m = await this.request<Manifest>(l, 'manifest', { mem: MEM_VERSION });
      l.urls = Object.fromEntries(Object.entries(m.urls && typeof m.urls === 'object' ? m.urls : {}).map(([k, u]) => [k, cleanUrl(String(u ?? ''))]).filter(([, u]) => u));
      // Made anew in pendingNext; the list shown stays as it is until this sync is done.
      this.pendingNext.set(peerId, new Map());
      const places: Record<string, ChatPlace> = {};
      for (const [k, v] of Object.entries(m.places && typeof m.places === 'object' ? m.places : {})) {
        const at = cleanPlace(v);
        if (at) places[k] = at;
      }
      const ctx = this.mapper(p, m, places);
      const got = new Set<string>();
      if (groupOn(o, 'conversations') && m.convs) await this.pullConversations(l, p, m, ctx, stats, places, got);
      // Memory, the instance list and the rest after the conversations they belong to.
      // Teams and shared chats after the instances: they need their instances.
      const rank = (n: string) => (n === 'teams' || n === 'chats' ? 2 : n === 'instances' ? 1 : 0);
      const order = Object.entries(this.allCollections()).sort(([a], [b]) => rank(a) - rank(b));
      for (const [name, c] of order) {
        if (!groupOn(o, c.group) || !m.colls[name]) continue;
        // An older version on the other computer could overwrite memory lines written here: memory waits until both are up to date.
        if (name === 'memory' && m.mem !== MEM_VERSION) continue;
        stats.items += await this.pullCollection(l, name, c, m.colls[name], ctx);
      }
      this.host.placesCame?.(peerId, p.name, places, got);
      if (stats.convs || stats.items) this.host.conversationsChanged();
      const parts: string[] = [];
      if (stats.convs) parts.push(`${stats.convs} conversation${stats.convs === 1 ? '' : 's'}`);
      if (stats.items) parts.push(`${stats.items} setting${stats.items === 1 ? '' : 's'} and files`);
      if (stats.copies) parts.push(`${stats.copies} kept as a copy`);
      this.takePending(peerId);
      p.lastResult = parts.length ? `Got ${parts.join(', ')}` : 'Up to date';
      p.lastSync = Date.now();
      p.lastError = undefined;
      this.save();
      // Project files and Git after: they can take longer, and conversations should not wait for them.
      if (Object.keys(this.data.files[peerId] ?? {}).length) void this.syncFiles(peerId).catch(() => {});
      if (!fresh && this.data.options.git !== false) void this.pullRepos(m);
    } catch (e) {
      // The list made so far is not all of it: the one shown stays.
      this.pendingNext.delete(peerId);
      p.lastError = (e as Error).message;
      this.save();
      throw e;
    }
  }

  /** The list made during a sync with that computer becomes the one shown; a chat waiting for a folder stays. */
  private takePending(peerId: string) {
    const next = this.pendingNext.get(peerId);
    this.pendingNext.delete(peerId);
    if (!next) return;
    for (const [k, f] of [...this.pendingFolders]) {
      if (f.peerId !== peerId) continue;
      if (f.chat) {
        const n = next.get(k);
        this.pendingFolders.set(k, n ? { ...n, chat: true } : { peerId, cwd: f.cwd, count: 1, claude: 0, codex: 0, chat: true });
        next.delete(k);
      } else this.pendingFolders.delete(k);
    }
    // A folder chosen while the sync ran is not waiting any more.
    const mapped = this.data.mappings[peerId] ?? {};
    for (const [k, f] of next) if (!(f.cwd in mapped)) this.pendingFolders.set(k, f);
  }

  /** Finds this computer's folder for a folder of the other computer. */
  private mapper(p: PeerRec, m: Manifest, places: Record<string, ChatPlace>): ApplyCtx {
    const byCwd = new Map<string, ChatPlace>();
    for (const at of Object.values(places)) if (at.key && !at.guessed) byCwd.set(at.cwd, at);
    let repos: Repo[] | null = null;
    const cache = new Map<string, string | null>();
    const winHere = process.platform === 'win32';
    const localRoot = this.host.projectsRoot();
    let cands: { cwd: string; base: string }[] | null = null;
    const candidates = () => {
      if (cands) return cands;
      const set = new Set<string>(this.host.localProjects());
      try {
        for (const d of fs.readdirSync(localRoot, { withFileTypes: true })) if (d.isDirectory() && !d.name.startsWith('.')) set.add(path.join(localRoot, d.name));
      } catch {
        /* no projects folder */
      }
      cands = [...set].filter(isDir).map((cwd) => ({ cwd, base: path.basename(cwd).toLowerCase() }));
      return cands;
    };
    /** Undefined: a project with Git that is not here, so no other folder is taken for it. */
    const direct = (cwd: string): string | null | undefined => {
      const manual = Object.entries(this.data.mappings[p.id] ?? {})
        .filter(([r]) => under(cwd, r))
        .sort((a, b) => b[0].length - a[0].length)[0];
      if (manual) return rebase(cwd, manual[0], manual[1]);
      // A project with Git is known by its Git address, not by its path or name.
      const at = byCwd.get(cwd);
      const key = at?.key ?? repoKey(m.projects?.[cwd] ?? '');
      if (key) {
        repos ??= listRepos(this.host.localProjects().filter(isDir), [localRoot]);
        // An older version there gives the address in small letters only.
        const mine = repos.filter((r) => r.key === key || (!at && r.key.toLowerCase() === key.toLowerCase())).map((r) => r.top);
        const chosen = this.repoFolder(key);
        // Several: the one at the same place until the user chooses (asked when the chat is opened).
        const there = at?.top ?? cwd;
        const same = [m.root && under(there, m.root) ? rebase(there, m.root, localRoot) : '', m.home && under(there, m.home) ? rebase(there, m.home, os.homedir()) : ''];
        const top = chosen ?? mine.find((t) => same.some((x) => x && sameFolder(x, t))) ?? mine[0];
        return top ? inProject(top, at?.sub) : undefined;
      }
      // The same place under the projects folder or the home folder of this computer.
      for (const [from, to] of [
        [m.root, localRoot],
        [m.home, os.homedir()],
      ]) {
        if (from && to && under(cwd, from)) {
          const c = rebase(cwd, from, to);
          if (isDir(c)) return c;
        }
      }
      if (isWinPath(cwd) === winHere && isDir(cwd)) return cwd;
      const base = cwd.split(/[\\/]+/).filter(Boolean).pop()?.toLowerCase() ?? '';
      const same = base ? candidates().filter((c) => c.base === base) : [];
      if (same.length === 1) return same[0].cwd;
      return null;
    };
    const mapCwd = (cwd: string): string | null => {
      if (!cwd) return null;
      if (cache.has(cwd)) return cache.get(cwd)!;
      const d = direct(cwd);
      let r = d ?? null;
      if (d === null) {
        // A folder inside a project (a working copy, a subfolder): find the project, then the same folder in it.
        const parts = cwd.split(/[\\/]+/);
        for (let up = 1; up <= 4 && !r && parts.length - up > 1; up++) {
          const anc = parts.slice(0, parts.length - up).join(isWinPath(cwd) ? '\\' : '/');
          const a = direct(anc);
          if (a === undefined) break;
          if (a) {
            const c = rebase(cwd, anc, a);
            const rel = cwd.slice(anc.length).split(/[\\/]+/).filter(Boolean);
            // A team worker's worktree is made here from its branch when it continues: its folder may not be here yet.
            if (isDir(c) || (rel.length === 3 && rel[0] === '.claude' && rel[1] === 'worktrees')) r = c;
          }
        }
      }
      cache.set(cwd, r);
      return r;
    };
    return {
      mapCwd,
      hasConversation: (kind, id) => !!this.index.fileOf(kind, id),
      peerName: p.name,
    };
  }

  private notFound(peerId: string, cwd: string, kind?: ConvKind, git?: string, chat?: string) {
    const k = `${peerId}|${cwd}`;
    // During a sync, into the list it makes anew; otherwise (a remote chat start) into the one shown.
    const list = this.pendingNext.get(peerId) ?? this.pendingFolders;
    const cur = list.get(k) ?? { peerId, cwd, count: 0, claude: 0, codex: 0 };
    cur.count++;
    if (kind === 'claude') cur.claude++;
    if (kind === 'codex') cur.codex++;
    if (git) cur.git = git;
    if (chat) (cur.chats ??= []).push(chat);
    list.set(k, cur);
  }

  /** Folder name here for a project folder of another computer: its last part, without characters a folder can not have. */
  private localName(remote: string): string {
    const base = remote.split(/[\\/]+/).filter(Boolean).pop() ?? '';
    return base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/[. ]+$/, '').trim().slice(0, 120) || 'Project';
  }

  /** Makes a folder with the same name under the projects folder here, and puts the conversations of that project in it. */
  createHere(peerId: string, remote: string): string {
    const dir = path.join(this.host.projectsRoot(), this.localName(remote));
    fs.mkdirSync(dir, { recursive: true });
    this.mapFolder(peerId, remote, dir);
    return dir;
  }

  /** Create here, and keep the project's files the same on both computers. */
  async createWithFiles(peerId: string, remote: string): Promise<DevicesState> {
    const problem = folderProblem(remote);
    if (problem) throw new Error(problem);
    const dir = this.createHere(peerId, remote);
    return this.setFileSync(peerId, remote, dir);
  }

  /** Every project folder of `peerId` (or of all paired computers) that is not here yet; `files`: with the files of those without Git. */
  async createAllHere(peerId?: string, files = false, log?: (l: string) => void): Promise<DevicesState> {
    const notSynced: string[] = [];
    const notCloned: string[] = [];
    for (const f of [...this.pendingFolders.values()]) {
      if (peerId && f.peerId !== peerId) continue;
      // A project with Git comes from Git: an empty folder would have none of its files, branches or team worktrees.
      if (f.git && isCloneUrl(f.git)) {
        try {
          await this.cloneHere(f.peerId, f.cwd, log);
        } catch (e) {
          notCloned.push(`${this.localName(f.cwd)} (${(e as Error).message})`);
        }
        continue;
      }
      const dir = this.createHere(f.peerId, f.cwd);
      if (!files || (f.git && isCloneUrl(f.git))) continue;
      try {
        await this.setFileSync(f.peerId, f.cwd, dir);
      } catch (e) {
        notSynced.push(`${path.basename(dir)} (${(e as Error).message})`);
      }
    }
    if (notSynced.length) this.emit('notice', `Files are not synced for ${notSynced.join(', ')}`);
    if (notCloned.length) this.emit('notice', `Not got from Git, still in Projects not found: ${notCloned.join('; ')}`);
    return this.getState();
  }

  /**
   * A project folder here that is linked to the other computer's project but empty (made with Create here before
   * that got projects with Git from Git): the project is got from Git into it, from the address the other computer gave.
   */
  async getFromGitInto(dir: string, log?: (l: string) => void): Promise<DevicesState> {
    const same = (a: string, b: string) => under(a, b) && under(b, a);
    let url: string | undefined;
    for (const [peerId, m] of Object.entries(this.data.mappings)) {
      for (const [remote, local] of Object.entries(m)) {
        if (!same(local, dir)) continue;
        const urls = this.live.get(peerId)?.urls ?? {};
        // The project's own folder, or a folder in it (a team worker's worktree has the same Git server).
        url = urls[remote] ?? Object.entries(urls).find(([c]) => under(c, remote))?.[1];
        if (url) break;
      }
      if (url) break;
    }
    if (!url || !isCloneUrl(url))
      throw new Error('The other computer has not given a Git address for this project. Connect to it and Sync now in Settings → Devices, then try again.');
    if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`${dir} is not empty: Git can only get the project into an empty folder.`);
    await this.gitClone(url, dir, log);
    this.changed();
    return this.getState();
  }

  /** Gets the project with Git (the same origin as on the other computer) into a new folder here, then puts its conversations in it. */
  async cloneHere(peerId: string, remote: string, log?: (l: string) => void): Promise<DevicesState> {
    const url = this.pendingFolders.get(`${peerId}|${remote}`)?.git;
    if (!url || !isCloneUrl(url)) throw new Error('This project has no Git address to get it from.');
    const dir = path.join(this.host.projectsRoot(), this.localName(remote));
    if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`A folder with this name is already here: ${dir}. Choose it with Use existing folder.`);
    await this.gitClone(url, dir, log);
    this.mapFolder(peerId, remote, dir);
    return this.getState();
  }

  private gitClone(url: string, dir: string, log?: (l: string) => void): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      // "--" so an address can never be read as an option; no terminal prompts (they would wait forever).
      const p = spawn('git', ['clone', '--', url, dir], { windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
      let out = '';
      const on = (b: Buffer) => {
        const t = b.toString('utf8');
        out = (out + t).slice(-4000);
        for (const l of t.split(/[\r\n]+/)) if (l.trim()) log?.(l.trim());
      };
      p.stdout.on('data', on);
      p.stderr.on('data', on);
      const timer = setTimeout(() => p.kill(), 30 * 60_000);
      p.on('error', (e) => {
        clearTimeout(timer);
        reject(new Error(`Git could not be started: ${e.message}. Install Git in Settings → Setup and GitHub.`));
      });
      p.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`Getting it from Git did not work: ${out.trim().split('\n').slice(-2).join(' ') || 'code ' + code}`));
      });
    });
  }

  private async pullConversations(l: Live, p: PeerRec, m: Manifest, ctx: ApplyCtx, stats: { convs: number; lines: number; copies: number }, places: Record<string, ChatPlace>, got: Set<string>) {
    const homes = (cwd: string, home: string) => !!cwd && !!home && under(cwd, home) && under(home, cwd);
    const locals = new Map((await this.index.list()).map((c) => [`${c.kind}:${c.id}`, c]));
    const openHere = new Set(this.host.openConversations());
    for (const rc of m.convs ?? []) {
      if (!UUID_RE.test(rc.id) || (rc.kind !== 'claude' && rc.kind !== 'codex')) continue;
      const key = `${rc.kind}:${rc.id}`;
      // Never written to while it is open here, and never brought back after the user deleted it here.
      if (openHere.has(key) || this.host.deletedHere?.(key)) continue;
      const lc = locals.get(key);
      if (lc && lc.lastId === rc.lastId) continue;
      // The other computer has less: it gets ours when it syncs. Same length but different: the lower id decides.
      if (lc && (rc.lines < lc.lines || (rc.lines === lc.lines && !(p.id < this.data.id)))) continue;
      const localCwd = lc ? lc.cwd : ctx.mapCwd(rc.cwd);
      if (!localCwd) {
        // The project, also when the chat was in a folder below it.
        const at = places[key];
        this.notFound(p.id, at?.key && !at.guessed && at.top ? at.top : rc.cwd, rc.kind, l.urls?.[rc.cwd] || (at?.guessed ? undefined : at?.url), key);
        continue;
      }
      // In the home folder on one computer and in the project on the other: only that folder itself stands for the other one.
      const apart = homes(rc.cwd, m.home) !== homes(localCwd, os.homedir());
      const map = (x: string) => (x === rc.cwd ? localCwd : apart ? (ctx.mapCwd(x) ?? x) : under(x, rc.cwd) ? rebase(x, rc.cwd, localCwd) : (ctx.mapCwd(x) ?? x));
      try {
        const r = await this.oneAtATime(key, () => this.pullOne(l, rc, lc, localCwd, map));
        if (r) {
          stats.convs++;
          got.add(key);
          if (r === 'copy') stats.copies++;
        }
      } catch (e) {
        console.error('[devices] conversation', rc.id, (e as Error).message);
      }
    }
    if (m.titles) this.addCodexTitles(m.titles);
  }

  /** A conversation is not moved to another folder while a sync writes to it, and the other way round. */
  private writing = new Map<string, Promise<unknown>>();
  private oneAtATime<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const p = (this.writing.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
    this.writing.set(key, p);
    const done = () => void (this.writing.get(key) === p && this.writing.delete(key));
    p.then(done, done);
    return p;
  }

  /** Runs `move`, which gives the conversation's file after it, while nothing else writes to that conversation. */
  moving(kind: ConvKind, id: string, move: () => Promise<string | undefined>): Promise<void> {
    return this.oneAtATime(`${kind}:${id.toLowerCase()}`, async () => {
      const file = await move();
      if (file) await this.index.renew(kind, id, file);
    });
  }

  /** The latest state of every connected computer, before a chat's folder is looked for. What does not work is said when it opens. */
  async freshen(): Promise<void> {
    await Promise.all([...this.live].filter(([, l]) => !l.ch.isClosed).map(([id]) => within(this.syncWith(id, true), 45_000, '').catch(() => {})));
  }

  /** Brings one conversation up to date. Returns false when nothing was done. */
  private async pullOne(l: Live, rc: ConvInfo, lc: ConvInfo | undefined, localCwd: string, map: (p: string) => string): Promise<false | 'added' | 'grown' | 'copy'> {
    const page = (args: Record<string, unknown>) => this.request<{ found: boolean; lines: string[]; next: number; more: boolean }>(l, 'lines', { kind: rc.kind, id: rc.id, ...args });
    if (lc) {
      const file = this.index.fileOf(rc.kind, rc.id);
      if (!file) return false;
      const rec = await this.index.rec(file, rc.kind, rc.id);
      if (!rec || rec.lastId !== lc.lastId || rec.cwd !== lc.cwd || rec.size !== rec.done) return false;
      let r = await page({ afterId: rec.lastId });
      if (r.found) {
        let size = rec.size;
        for (;;) {
          if (r.lines.length) {
            appendLines(file, r.lines.map((x) => rewriteLine(x, map)), size);
            size = fs.statSync(file).size;
          }
          if (!r.more) break;
          r = await page({ cursor: r.next });
        }
        await this.index.rec(file, rc.kind, rc.id);
        return 'grown';
      }
      // Continued on both computers: this computer's version is kept as a copy, the other one's takes its place.
      const copyId = derivedId(rc.id, this.data.id, rec.lastId);
      await keepAsCopy(rc.kind, file, rc.id, copyId);
      await this.writeWhole(file, page, map);
      await this.index.rec(file, rc.kind, rc.id);
      return 'copy';
    }
    let file: string | null;
    if (rc.kind === 'claude') file = path.join(claudeProjectDir(localCwd), `${rc.id}.jsonl`);
    else {
      file = rc.rel ? safeJoin(CODEX_SESSIONS, rc.rel) : null;
      if (file && !path.basename(file).toLowerCase().endsWith(`${rc.id}.jsonl`)) file = null;
    }
    if (!file || fs.existsSync(file)) return false;
    await this.writeWhole(file, page, map);
    await this.index.rec(file, rc.kind, rc.id);
    return 'added';
  }

  private async writeWhole(file: string, page: (a: Record<string, unknown>) => Promise<{ found: boolean; lines: string[]; next: number; more: boolean }>, map: (p: string) => string) {
    const tmp = `${file}.sync-${process.pid}.tmp`;
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(tmp, '', 'utf8');
    try {
      let r = await page({ afterId: null });
      for (;;) {
        if (r.lines.length) await fsp.appendFile(tmp, r.lines.map((x) => rewriteLine(x, map)).join('\n') + '\n', 'utf8');
        if (!r.more) break;
        r = await page({ cursor: r.next });
      }
      await fsp.rename(tmp, file);
    } catch (e) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
  }

  private addCodexTitles(titles: Record<string, string>) {
    const file = path.join(CODEX_HOME, 'session_index.jsonl');
    const have = new Set<string>();
    try {
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        try {
          if (line.trim()) have.add(String((JSON.parse(line) as { id?: string }).id ?? '').toLowerCase());
        } catch {
          /* skip */
        }
      }
    } catch {
      /* none yet */
    }
    const add = Object.entries(titles)
      .filter(([id, line]) => !have.has(id) && this.index.fileOf('codex', id) && line.startsWith('{'))
      .map(([, line]) => line);
    if (!add.length) return;
    try {
      fs.mkdirSync(CODEX_HOME, { recursive: true });
      fs.appendFileSync(file, add.join('\n') + '\n', 'utf8');
    } catch {
      /* titles are only nice to have */
    }
  }

  private async pullCollection(l: Live, name: string, c: Collection, theirs: Record<string, ItemState>, ctx: ApplyCtx): Promise<number> {
    const st = (this.state[name] ??= {});
    const need: string[] = [];
    const del: string[] = [];
    for (const [id, ts] of Object.entries(theirs)) {
      const mine = st[id];
      if (mine && ts.s <= mine.s) continue;
      if (mine && mine.h === ts.h && !!mine.d === !!ts.d) continue;
      if (ts.d) {
        if (mine && !mine.d) del.push(id);
        else st[id] = { ...ts };
      } else need.push(id);
    }
    if (!need.length && !del.length) return 0;
    const items = need.length ? await this.request<Record<string, unknown>>(l, 'items', { coll: name, ids: need }) : {};
    const set: Record<string, unknown> = {};
    for (const id of need) if (id in items) set[id] = items[id];
    let applied: string[] = [];
    try {
      applied = await c.apply(set, del, ctx);
    } catch (e) {
      console.error('[devices] apply', name, (e as Error).message);
    }
    for (const id of applied) {
      const ts = theirs[id];
      if (ts) st[id] = { ...ts };
    }
    // Items whose folder is not here wait; the folder is listed so the user can choose it.
    for (const id of need) {
      if (applied.includes(id)) continue;
      const cwd = (set[id] as { cwd?: string } | undefined)?.cwd;
      if (cwd && !ctx.mapCwd(cwd)) this.notFound(this.peerIdOf(l), cwd);
    }
    this.saveState();
    return applied.length;
  }

  private peerIdOf(l: Live): string {
    for (const [id, x] of this.live) if (x === l) return id;
    return '';
  }

  // ---------- open on another computer ----------

  /** Name of the other computer where this conversation is open now. */
  openOn(id: string): string | undefined {
    if (!id) return undefined;
    const k = id.toLowerCase();
    for (const [peerId, l] of this.live) if (!l.ch.isClosed && (l.open.has(`claude:${k}`) || l.open.has(`codex:${k}`) || l.open.has(`gemini:${k}`))) return this.peer(peerId)?.name ?? 'another computer';
    return undefined;
  }

  /**
   * Before a conversation continues here: closes it on the other computer if it is open there, then brings the
   * latest state here from every connected computer (also when none said it is open), with the project's files
   * when they are synced. Throws when that did not work, so the user can decide whether to continue anyway.
   */
  async takeOver(kind: ConvKind, id: string, seen = ''): Promise<void> {
    return this.takeOverMany([{ kind, id }], undefined, seen);
  }

  private reopen(items: { kind: ConvKind; id: string }[], busy: { kind: ConvKind; id: string }[]) {
    for (const x of items) {
      try {
        this.host.reopenConversation(x.kind, x.id, busy.some((b) => b.kind === x.kind && b.id === x.id));
      } catch (e) {
        console.error('[devices] open again', x.id, (e as Error).message);
      }
    }
  }

  /** Where the work of a chat is: its folder, or the project it changed files in when it was started outside of it. */
  private workDir(x: ConvRef, cwd: string): string {
    return repoAt(cwd) ? cwd : (chatRepo(cwd, this.host.changedFiles?.(x.kind, x.id) ?? [])?.repo.top ?? cwd);
  }

  // ---------- where a project is on this computer ----------

  /** The folder the user chose for this project, while it is still a copy of it. */
  repoFolder(key: string): string | undefined {
    const top = this.data.repos?.[key];
    return top && maybeSame(repoAt(top)?.key ?? '', key) ? top : undefined;
  }

  /** Every copy of the project on this computer. `maybe`: the ones only the user can tell (another port, upper and lower case). */
  reposHere(key: string, maybe = false): string[] {
    return listRepos(this.host.localProjects().filter(isDir), [this.host.projectsRoot()])
      .filter((r) => (maybe ? r.key !== key && maybeSame(r.key, key) : r.key === key))
      .map((r) => r.top);
  }

  rememberRepo(key: string, top: string) {
    (this.data.repos ??= {})[key] = top;
    this.save();
  }

  /** Whether the user chose a folder here for this folder of that computer. */
  mapped(peerId: string, remote: string): boolean {
    return Object.keys(this.data.mappings[peerId] ?? {}).some((r) => under(remote, r));
  }

  knows(peerId: string): boolean {
    return !!this.peer(peerId);
  }

  /** Where Clone would put this project. */
  cloneTarget(key: string): string {
    return path.join(this.host.projectsRoot(), this.localName(key));
  }

  async cloneRepo(key: string, url: string, log?: (l: string) => void): Promise<string> {
    if (!isCloneUrl(url) || repoKey(url) !== key) throw new Error('This project has no Git address to get it from.');
    const dir = this.cloneTarget(key);
    if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`A folder with this name is already here: ${dir}. Use Choose folder.`);
    await this.gitClone(url, dir, log);
    return dir;
  }

  /** The user asked for it: gets the new commits, when nothing here is in the way. */
  async pullHere(dir: string): Promise<string> {
    const top = repoAt(dir)?.top;
    if (!top) throw new Error(`${dir} is not a project with a Git server.`);
    if (this.gitRunning) await within(this.gitRunning, 60_000, '').catch(() => {});
    // A worker's worktree here that waits for its commits, which may be in its manager's branch.
    const got = await getWork(top);
    if (got) return got;
    const r = await within(pullRepo(top, true), 150_000, 'Git took too long');
    this.noteGit(top, r);
    if (!r.ok) throw new Error(r.result);
    return r.result;
  }

  /** Throws when the project here is behind its Git server: said before anything closes on the other computer. */
  private async notBehind(cwd: string): Promise<void> {
    const r = repoAt(cwd);
    if (!r || r.worktree) return;
    if (this.gitRunning) await within(this.gitRunning, 60_000, '').catch(() => {});
    const { behind } = await behindServer(r.top);
    if (behind) throw new Error(behindText(r.top, behind));
  }

  /** Whether the files of this folder are kept the same with that computer. */
  sharesFiles(peerId: string, cwd: string): boolean {
    return Object.keys(this.data.files[peerId] ?? {}).some((fo) => under(cwd, fo));
  }

  /** The same, and nothing stands in the way of it: a folder with Git is never synced as files. */
  private syncsFiles(peerId: string, cwd: string): boolean {
    return Object.keys(this.data.files[peerId] ?? {}).some((fo) => under(cwd, fo) && !hasGit(fo));
  }

  /** Brings the state of these chats here after they closed there, and makes sure their work is here. */
  private async bring(peerId: string, name: string, items: ConvRef[], at: Record<string, WorkAt>, progress: (text: string) => void): Promise<void> {
    progress('bringing it here');
    await within(this.syncWith(peerId, true), 180_000, 'The latest state did not come here in time.');
    // Its project may be known only now: it goes to its folder before its work is looked at.
    for (const x of items) {
      if (await this.host.settle?.(x.kind, x.id)) throw new Error('Which project it works in is known only now, and its folder here has to be chosen: try again, and you are asked for it.');
    }
    const fresh = await this.index.list();
    const works = new Map<string, WorkAt | undefined>();
    for (const x of items) {
      const cwd = fresh.find((c) => c.kind === x.kind && c.id === x.id)?.cwd;
      const work = at[`${x.kind}:${x.id}`];
      if (cwd) works.set(cwd, works.get(cwd) ?? work);
      else if (work) throw new Error('Its conversation did not come here. Sync now in Settings → Devices, then Take over again.');
    }
    for (const [cwd, work] of works) {
      const synced = this.syncsFiles(peerId, cwd);
      if (this.sharesFiles(peerId, cwd)) {
        progress('bringing its files here');
        await within(this.syncFiles(peerId, true, cwd), 600_000, 'Its files did not come here in time.');
      }
      // Looked at again: syncing turns itself off when it finds Git, or when it is off on the other computer.
      const came = synced && this.syncsFiles(peerId, cwd);
      if (work?.files) {
        if (!came) throw new Error(`The files of ${folderLabel(cwd)} did not come here: Sync files is off for it, and it has no Git server.`);
        continue;
      }
      // A chat can also be in a subfolder of its project.
      const found = isDir(cwd) ? await topOf(cwd) : undefined;
      const server = !!found && (await hasRemote(found));
      const top = found && isHome(found) && !server ? undefined : found;
      // Never pulled here by itself: what is missing is said, and the user gets it.
      if (top && server && work?.commit) {
        progress(`Git: ${path.basename(top)}`);
        if ((await runGit(top, ['merge-base', '--is-ancestor', work.commit, 'HEAD'], 20_000)).code !== 0) await this.notBehind(top);
      }
      // It goes on only with the work it had there. Without Git here, the files that are synced are that work. In the home
      // folder (chosen by the user) there is no project to look at.
      if (work && !(!top && isDir(cwd) && came) && !(!top && isHome(cwd))) await checkWorkHere(cwd, work, name);
      // An ordinary folder: nothing to commit, so the chat comes, but its files are the ones that are here.
      if (!work && !top && !came && isDir(cwd)) this.emit('notice', `${folderLabel(cwd)} has no Git and Sync files is off for it, so its files were not brought from ${name}. The chat goes on with the files that are here.`);
    }
  }

  /**
   * A chat of a take-over that this computer did not finish (iAgentHub ended meanwhile): what is still missing is done
   * before it starts here. Throws when it is open there or its state can not be brought now.
   */
  async finishTakeOver(name: string, x: ConvRef, work: WorkAt | undefined, progress: (text: string) => void): Promise<void> {
    const item = { kind: x.kind, id: x.id.toLowerCase() };
    const peerId = this.data.peers.find((p) => p.name === name && this.live.has(p.id) && !this.live.get(p.id)!.ch.isClosed)?.id;
    if (!peerId) throw new Error(`${name} is not connected, so the latest state of this chat can not be brought here now. Try again when it is connected.`);
    if (this.live.get(peerId)!.open.has(`${item.kind}:${item.id}`)) throw new Error(`It is open on ${name}. Use Take over to bring it here.`);
    // iAgentHub ended before the answer came: what the work is, is asked again. Without that it does not start here.
    if (!work) {
      const l = this.live.get(peerId)!;
      try {
        work = (await this.request<{ work: WorkAt | null }>(l, 'work-at', item, 120_000)).work ?? undefined;
      } catch (e) {
        throw (e as Error).message === 'Unknown request.' ? new Error(olderThere(name)) : e;
      }
    }
    await this.bring(peerId, name, [item], work ? { [`${item.kind}:${item.id}`]: work } : {}, progress);
  }

  /**
   * Switching computers, for the chats of one folder: that computer closes them when all their work is on the Git server, and
   * it comes here. When any of it does not work, they are opened there again and the reason is thrown. Returns the ones that
   * were in the middle of their work ("claude:<id>"). `closed` is called as soon as they are closed there, before anything
   * else, so that it can be written down.
   */
  async takeOverFolder(
    peerId: string,
    list: { kind: ConvKind; id: string }[],
    progress: (text: string) => void,
    closed: (busy: string[], at: Record<string, WorkAt>) => void = () => {},
  ): Promise<string[]> {
    const items = list.map((x) => ({ kind: x.kind, id: x.id.toLowerCase() }));
    const l = this.live.get(peerId);
    const name = this.peer(peerId)?.name ?? 'the other computer';
    if (!l || l.ch.isClosed) throw new Error(`${name} is not connected.`);
    let busy: string[] = [];
    let at: Record<string, WorkAt> = {};
    const run = randomUUID();
    // Changes here that are in the way are said before anything is closed there.
    const known = await this.index.list();
    for (const cwd of new Set(items.map((x) => known.find((c) => c.kind === x.kind && c.id === x.id)?.cwd))) {
      if (!cwd || !isDir(cwd)) continue;
      await noEditsHere(cwd, name);
      await this.notBehind(cwd);
    }
    progress(`closing on ${name}`);
    try {
      const r = await this.request<{ busy: string[]; at?: Record<string, WorkAt> }>(l, 'hand-over', { items, run, ms: 390_000 }, 420_000);
      busy = r.busy ?? [];
      at = r.at ?? {};
    } catch (e) {
      if (e instanceof NoAnswer) {
        // Without a connection it can not be asked to open them again: they may be closed there, so they are offered here.
        const back = !l.ch.isClosed && (await this.request<{ ok: boolean }>(l, 'hand-off', { items, run }, 60_000).then((r) => r.ok, () => false));
        throw new LeftClosed(`${e.message} ${back ? `It is open on ${name}.` : `Look on ${name} whether it is still open there.`}`, !back);
      }
      // An older version can not say where the work is, so nothing is closed there.
      throw (e as Error).message === 'Unknown request.' ? new Error(olderThere(name)) : e;
    }
    closed(busy, at);
    for (const x of items) l.open.delete(`${x.kind}:${x.id}`);
    this.emit('presence');
    try {
      await this.bring(peerId, name, items, at, progress);
    } catch (e) {
      const parts = busy.map((k) => ({ kind: k.slice(0, k.indexOf(':')), id: k.slice(k.indexOf(':') + 1) }));
      const back = !l.ch.isClosed && (await this.request(l, 'hand-back', { items, busy: parts, run }, 60_000).then(() => true, () => false));
      throw new LeftClosed(`${(e as Error).message} ${back ? `It is open on ${name} again.` : `It is closed on ${name}: open it there, or start it again here when this is solved.`}`, !back);
    }
    return busy;
  }

  /**
   * The same for several conversations at once (switching computers): each closes where it is open, then the latest
   * state comes here once from every connected computer, the files and Git of each project once. What Git has to say is
   * said before anything closes; `seen`: what the user was told already and goes on with.
   */
  async takeOverMany(list: { kind: ConvKind; id: string }[], progress?: (text: string) => void, seen = ''): Promise<void> {
    const items = list.map((x) => ({ kind: x.kind, id: x.id.toLowerCase() }));
    const problems: string[] = [];
    let closed = 0;
    const there = [...this.live].filter(([, l]) => !l.ch.isClosed && items.some((x) => l.open.has(`${x.kind}:${x.id}`))).map(([id]) => this.peer(id)?.name ?? 'the other computer');
    if (there.length) {
      const first = (await this.gitProblems(items, progress, there)).filter((x) => !seen.includes(x));
      if (first.length) throw new Error(`${first.join('\n\n')}\n\n${NOT_CLOSED} ${there.join(' and ')}.`);
    }
    for (const { kind, id } of items) {
      const k = `${kind}:${id}`;
      for (const [peerId, l] of this.live) {
        if (!l.open.has(k)) continue;
        const name = this.peer(peerId)?.name ?? 'The other computer';
        progress?.(`Closing on ${name}: ${++closed}`);
        try {
          const r = await this.request<{ ok: boolean }>(l, 'takeover', { kind, id }, 30_000);
          if (!r.ok) throw new Error('it did not close');
          l.open.delete(k);
        } catch (e) {
          // One conversation alone: the old message, so the user decides as before.
          if (items.length === 1) throw new Error(`${name} could not close it.`);
          problems.push(`${name} could not close one of them (${(e as Error).message}).`);
        }
      }
    }
    this.emit('presence');
    progress?.('Bringing the latest state here…');
    const failed: string[] = [];
    await Promise.all(
      [...this.live.entries()]
        .filter(([, l]) => !l.ch.isClosed)
        .map(async ([peerId]) => {
          const name = this.peer(peerId)?.name ?? 'the other computer';
          try {
            // A sync that started before the conversations closed there would miss their last lines: always a new one.
            await within(this.syncWith(peerId, true), 90_000 + 10_000 * Math.min(items.length, 30), 'it took too long');
            const fresh = await this.index.list();
            const cwds = items.map((x) => fresh.find((c) => c.kind === x.kind && c.id === x.id)?.cwd).filter((c): c is string => !!c);
            if (cwds.some((cwd) => Object.keys(this.data.files[peerId] ?? {}).some((fo) => under(cwd, fo)))) await this.syncFiles(peerId, true);
          } catch (e) {
            failed.push(`${name} (${(e as Error).message})`);
          }
        }),
    );
    // Its project may be known only now. When its folder has to be chosen, that is asked before it opens.
    for (const x of items) await this.host.settle?.(x.kind, x.id).catch(() => {});
    if (failed.length) problems.push(`The latest state could not be brought here from ${failed.join(', ')}. What was written there since is not in the conversation here.`);
    problems.push(...(await this.gitProblems(items, progress, there)).filter((x) => !seen.includes(x)));
    if (problems.length) throw new Error(problems.join('\n\n'));
  }

  /** Whether each project is as on the Git server, once per project, here and there. Only said, nothing is pulled; also when keeping Git projects up to date is off. */
  private async gitProblems(items: { kind: ConvKind; id: string }[], progress?: (text: string) => void, open: string[] = []): Promise<string[]> {
    const problems: string[] = [];
    const list = await this.index.list();
    const byCwd = new Map<string, { kind: ConvKind; id: string; cwd: string }>();
    for (const x of items) {
      const cwd = list.find((c) => c.kind === x.kind && c.id === x.id)?.cwd;
      if (cwd && !byCwd.has(cwd.toLowerCase())) byCwd.set(cwd.toLowerCase(), { ...x, cwd });
    }
    for (const { kind, id, cwd } of byCwd.values()) {
      const top = isDir(cwd) ? repoAt(cwd)?.top : undefined;
      if (top) {
        progress?.(`Git: ${path.basename(top)}`);
        // Not two Git runs in the same project at once.
        if (this.gitRunning) await within(this.gitRunning, 60_000, '').catch(() => {});
        const r = await behindServer(top);
        if (r.behind) problems.push(behindText(top, r.behind));
        else if (r.error) problems.push(`Git (${path.basename(top)}): ${r.error}.`);
      }
      const works: { name: string; work: WorkAt }[] = [];
      // Also for a chat in a team worker's worktree, which is not on this computer yet: its branch must be on the
      // Git server, with all its commits, for the worktree to be made here.
      await Promise.all(
        [...this.live.entries()]
          .filter(([, l]) => !l.ch.isClosed)
          .map(async ([peerId, l]) => {
            const st = await this.request<{ branch: string; ahead: number; changed: number; upstream: boolean; folder: string; work?: WorkAt } | null>(l, 'git-state', { kind, id }, 20_000).catch(() => null);
            if (st?.work && !st.changed) works.push({ name: this.peer(peerId)?.name ?? 'the other computer', work: st.work });
            if (!st || (!st.ahead && !st.changed && st.upstream)) return;
            const name = this.peer(peerId)?.name ?? 'the other computer';
            const what: string[] = [];
            if (!st.upstream) what.push(st.branch ? `branch ${st.branch} is not on the Git server` : 'commits that are not on the Git server');
            if (st.ahead) what.push(`${st.ahead} commit${st.ahead === 1 ? '' : 's'} not pushed`);
            if (st.changed) what.push(`${st.changed} changed file${st.changed === 1 ? '' : 's'} not committed`);
            const push = st.branch ? `git push -u origin ${st.branch}` : 'git push';
            problems.push(
              `On ${name}, ${st.folder} has ${what.join(' and ')}: that is not here. To fix it: on ${name}, commit and push it (${st.changed ? 'git add -A, git commit, then ' : ''}${push}, or ask the chat there to do it), then Take over again.`,
            );
          }),
      );
      // A worktree here that is there already may be ahead of one that is only left on another computer: only looked at when the chat is open there.
      for (const { name, work } of works) {
        if (fs.existsSync(cwd) && !open.includes(name)) continue;
        const gap = await workGap(cwd, work, name);
        if (gap) problems.push(gap);
      }
    }
    return problems;
  }

  /** The conversations open on a connected computer now ("claude:<id>"), by that computer. */
  openElsewhere(): { peerId: string; name: string; keys: string[] }[] {
    const out: { peerId: string; name: string; keys: string[] }[] = [];
    for (const [peerId, l] of this.live) if (!l.ch.isClosed && l.open.size) out.push({ peerId, name: this.peer(peerId)?.name ?? 'other computer', keys: [...l.open] });
    return out;
  }

  // ---------- Git projects ----------

  private noteGit(cwd: string, r: { ok: boolean; result: string }) {
    if (r.result === 'No Git') return;
    this.gitResults.set(cwd.toLowerCase(), { cwd, result: r.result, ok: r.ok, at: Date.now() });
    this.changed();
  }

  /** Pulls what was pushed for every project here that the other computer has too (the same Git origin). */
  private pullRepos(m: Manifest): Promise<void> {
    if (this.gitRunning) return this.gitRunning;
    const origins = new Set(Object.values(m.projects ?? {}).filter(Boolean));
    const run = (async () => {
      if (!origins.size) return;
      const seen = new Set<string>();
      const cwds = [...(await this.index.list()).map((c) => c.cwd), ...this.host.localProjects()];
      for (const cwd of cwds) {
        const k = cwd.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        if (!isDir(cwd) || !hasGit(cwd)) continue;
        const origin = gitRemoteOf(cwd);
        if (!origin || !origins.has(origin)) continue;
        try {
          this.noteGit(cwd, await pullRepo(cwd));
        } catch (e) {
          this.noteGit(cwd, { ok: false, result: (e as Error).message });
        }
      }
    })().finally(() => {
      this.gitRunning = null;
      this.changed();
    });
    this.gitRunning = run;
    this.changed();
    return run;
  }

  // ---------- project files (Sync files) ----------

  private folderFile(key: string) {
    return path.join(this.dir, 'sync-files', `${key}.json`);
  }

  private folderState(peerId: string, local: string, remote: string): FolderState {
    const key = stateKey(peerId, local);
    let f = this.folders.get(key);
    if (!f) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.folderFile(key), 'utf8')) as FolderState;
        if (raw?.files && typeof raw.files === 'object') f = { ...raw, peerId, local, remote };
      } catch {
        /* new */
      }
      f ??= { peerId, local, remote, files: {}, count: 0, bytes: 0 };
      this.folders.set(key, f);
    }
    f.remote = remote;
    return f;
  }

  private saveFolder(f: FolderState) {
    try {
      const file = this.folderFile(stateKey(f.peerId, f.local));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(f), 'utf8');
      fs.renameSync(`${file}.tmp`, file);
    } catch (e) {
      console.error('[devices] files list', (e as Error).message);
    }
  }

  /** One thing at a time with a folder's list. Never held while waiting for the other computer, so two computers can not wait for each other. */
  private withFolder<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.folderLocks.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
    const tail = run.catch(() => {});
    this.folderLocks.set(key, tail);
    void tail.then(() => {
      if (this.folderLocks.get(key) === tail) this.folderLocks.delete(key);
    });
    return run;
  }

  private scanPair(peerId: string, local: string): Promise<FolderState> {
    const remote = this.data.files[peerId]?.[local] ?? '';
    return this.withFolder(stateKey(peerId, local), async () => {
      const f = this.folderState(peerId, local, remote);
      const r = await scanFolder(f);
      if (r === null) throw new Error(`The folder is not there: ${local}`);
      if (r) this.saveFolder(f);
      return f;
    });
  }

  /** The folder here that `peerId` may get files of: only one the user chose to sync with that computer. */
  private servedFolder(peerId: string, folder: unknown): string | null {
    if (typeof folder !== 'string' || !folder) return null;
    const anyCase = process.platform !== 'linux';
    return Object.keys(this.data.files[peerId] ?? {}).find((l) => (anyCase ? l.toLowerCase() === folder.toLowerCase() : l === folder)) ?? null;
  }

  private localFolderProblem(peerId: string, local: string): string | null {
    const same = (a: string, b: string) => (process.platform === 'linux' ? path.resolve(a) === path.resolve(b) : path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase());
    if (same(local, this.host.projectsRoot())) return 'This is the folder for all projects: choose one project in it.';
    if (under(this.dir, local)) return 'This folder holds iAgentHub’s own data: its files are not synced.';
    if (hasGit(local)) return GIT_NOT_FILES;
    for (const other of Object.keys(this.data.files[peerId] ?? {})) {
      if (same(other, local)) continue;
      if (under(local, other) || under(other, local)) return `A folder inside it or around it is synced already: ${other}`;
    }
    return null;
  }

  /** From the window: keep the files of `local` here and `remote` on `peerId` the same (null: stop). */
  async setFileSync(peerId: string, remote: string, local: string | null): Promise<DevicesState> {
    const p = this.peer(peerId);
    if (!p) throw new Error('This computer is not paired any more.');
    if (!local) {
      for (const [l, r] of Object.entries(this.data.files[peerId] ?? {})) if (r === remote) this.filesOff(peerId, l, true);
      this.changed();
      return this.getState();
    }
    const problem = folderProblem(remote) ?? folderProblem(local) ?? this.localFolderProblem(peerId, local);
    if (problem) throw new Error(problem);
    if (!isDir(local)) throw new Error(`Folder not found: ${local}`);
    const l = this.live.get(peerId);
    if (!l || l.ch.isClosed) throw new Error(`${p.name} is not connected right now. Files can be synced while both computers are on and connected.`);
    try {
      await this.request(l, 'files-on', { folder: remote, theirs: local }, 60_000);
    } catch (e) {
      const msg = (e as Error).message;
      throw new Error(msg === 'Unknown request.' ? `Update iAgentHub on ${p.name} first: syncing files needs version 1.6.48 or later there too.` : msg);
    }
    (this.data.files[peerId] ??= {})[local] = remote;
    this.save();
    this.changed();
    void this.syncFiles(peerId).catch(() => {});
    return this.getState();
  }

  /** The list of chosen build folders of a synced folder, once this computer can really sync them (not too many, not too big). */
  private async applyAlso(peerId: string, local: string, also: string[]): Promise<string[]> {
    const f = this.folderState(peerId, local, this.data.files[peerId]?.[local] ?? '');
    const before = f.also;
    f.also = also.length ? also : undefined;
    try {
      await this.scanPair(peerId, local);
    } catch (e) {
      f.also = before;
      // What was read of them so far goes from the list again.
      await this.scanPair(peerId, local).catch(() => {});
      this.saveFolder(f);
      throw new Error(`${path.basename(local)} on ${this.name}: ${(e as Error).message}`);
    }
    this.saveFolder(f);
    this.changed();
    return also;
  }

  private filePair(peerId: string, local: string): { l: Live; remote: string; name: string } {
    const remote = this.data.files[peerId]?.[local];
    const name = this.peer(peerId)?.name ?? 'the other computer';
    if (remote === undefined) throw new Error('The files of this folder are not kept the same any more.');
    const l = this.live.get(peerId);
    if (!l || l.ch.isClosed) throw new Error(`${name} is not connected right now. Choose these folders while both computers are on and connected.`);
    return { l, remote, name };
  }

  private tooOld(e: unknown, name: string): Error {
    const m = (e as Error).message;
    return new Error(m === 'Unknown request.' ? `Update iAgentHub on ${name} first: choosing dist and release folders needs version 1.6.117 or later there too.` : m === 'FILES_OFF' ? `${name} does not keep the files of this folder the same any more.` : m);
  }

  /** From the window: the dist and release folders of a synced folder, on both computers. */
  async buildFolders(peerId: string, local: string): Promise<{ path: string; here?: LeftOut; there?: LeftOut }[]> {
    const { l, remote, name } = this.filePair(peerId, local);
    const [here, there] = await Promise.all([
      leftOutFolders(local),
      this.request<{ list: LeftOut[] }>(l, 'files-left', { folder: remote }, 60_000).then((r) => (Array.isArray(r?.list) ? r.list : [])).catch((e) => Promise.reject(this.tooOld(e, name))),
    ]);
    const all = new Map<string, { path: string; here?: LeftOut; there?: LeftOut }>();
    for (const x of here) all.set(x.path.toLowerCase(), { path: x.path, here: x });
    for (const x of there) {
      if (!cleanAlso([x?.path]).length) continue;
      const k = x.path.toLowerCase();
      all.set(k, { ...(all.get(k) ?? { path: x.path }), there: { path: x.path, files: Number(x.files) || 0, bytes: Number(x.bytes) || 0, more: x.more === true || undefined } });
    }
    return [...all.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  /** From the window: which of them are kept the same from now on, on both computers. */
  async setBuildFolders(peerId: string, local: string, list: string[]): Promise<DevicesState> {
    const { l, remote, name } = this.filePair(peerId, local);
    const also = cleanAlso(list);
    const before = this.folderState(peerId, local, remote).also ?? [];
    try {
      await this.request(l, 'files-also', { folder: remote, also }, 10 * 60_000);
    } catch (e) {
      throw this.tooOld(e, name);
    }
    try {
      await this.applyAlso(peerId, local, also);
    } catch (e) {
      await this.request(l, 'files-also', { folder: remote, also: before }, 10 * 60_000).catch(() => {});
      throw e;
    }
    void this.syncFiles(peerId, true, local).catch(() => {});
    return this.getState();
  }

  /** The other computer asks to keep the files of `folder` (here) the same as `theirs` (there). */
  private async filesOnRequest(peerId: string, folder: string, theirs: string) {
    const problem = folderProblem(folder) ?? folderProblem(theirs) ?? this.localFolderProblem(peerId, folder);
    if (problem) throw new Error(problem);
    if (!isDir(folder)) throw new Error(`The folder is not on ${this.name} any more: ${folder}`);
    // Only the very folder of a project this computer has conversations in: a paired computer can not ask for any folder it likes, nor one around a project.
    const same = (a: string, b: string) => (process.platform === 'linux' ? path.resolve(a) === path.resolve(b) : path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase());
    if (!(await this.index.list()).some((c) => same(c.cwd, folder))) throw new Error(`${folder} is not a project with conversations on ${this.name}.`);
    (this.data.files[peerId] ??= {})[folder] = theirs;
    this.save();
    this.emit('notice', `${this.peer(peerId)?.name ?? 'The other computer'} now keeps the files of ${path.basename(folder)} the same as here.`);
    this.changed();
    return { ok: true };
  }

  private filesOff(peerId: string, local: string, tell: boolean) {
    const m = this.data.files[peerId];
    const remote = m?.[local];
    if (!m || remote === undefined) return;
    delete m[local];
    const key = stateKey(peerId, local);
    this.folders.delete(key);
    this.fileProgress.delete(key);
    // The list is only iAgentHub's own note; an old one could later read as files deleted here.
    try {
      fs.rmSync(this.folderFile(key), { force: true });
    } catch {
      /* ignore */
    }
    if (tell) this.live.get(peerId)?.ch.send({ t: 'req', rid: this.rid++, op: 'files-off', args: { folder: remote } });
    this.save();
  }

  /** Brings the files of every synced folder with `peerId` up to date here. `fresh`: also when a run started before. */
  /** `cwd`: only the synced folder this folder is in, so a problem with another one does not hold it up. */
  syncFiles(peerId: string, fresh = false, cwd?: string): Promise<void> {
    const running = this.filesRunning.get(peerId);
    if (running) return fresh ? running.catch(() => {}).then(() => this.syncFiles(peerId, true, cwd)) : running;
    const p = (async () => {
      const failed: string[] = [];
      try {
        for (const [local, remote] of Object.entries(this.data.files[peerId] ?? {})) {
          if (cwd && !under(cwd, local)) continue;
          const l = this.live.get(peerId);
          if (!l || l.ch.isClosed) throw new Error('The connection to the other computer was lost.');
          // A project with Git gets its files through Git. Copied as files too, they went back and forth between
          // Windows (CRLF) and a Mac (LF), and Git on both computers showed every such file as changed.
          if (hasGit(local)) {
            this.filesOff(peerId, local, true);
            this.emit('notice', `${path.basename(local)} has Git, so its files now come only through Git: Sync files is off for it on both computers. No file was changed.`);
            continue;
          }
          try {
            let later = await this.pullFolder(l, peerId, local, remote);
            if (cwd && later) later = await this.pullFolder(l, peerId, local, remote);
            if (cwd && later) this.emit('notice', `${path.basename(local)}: ${later} file${later === 1 ? '' : 's'} could not be brought from ${this.peer(peerId)?.name ?? 'the other computer'} yet. They come with a later sync; look at them before you rely on them.`);
          } catch (e) {
            failed.push(`${path.basename(local)}: ${(e as Error).message}`);
          }
        }
        if (failed.length) throw new Error(`Files: ${failed.join('; ')}`);
      } finally {
        this.filesRunning.delete(peerId);
        this.changed();
      }
    })();
    this.filesRunning.set(peerId, p);
    this.changed();
    return p;
  }

  /** Returns how many files have to wait for a later sync. */
  private async pullFolder(l: Live, peerId: string, local: string, remote: string): Promise<number> {
    const f = this.folderState(peerId, local, remote);
    const key = stateKey(peerId, local);
    const name = this.peer(peerId)?.name ?? 'the other computer';
    const progress = (t?: string) => {
      if (t) this.fileProgress.set(key, t);
      else this.fileProgress.delete(key);
      const now = Date.now();
      if (!t || now - this.lastProgress > 700) {
        this.lastProgress = now;
        this.changed();
      }
    };
    let got = 0;
    let gotBytes = 0;
    let removed = 0;
    let later = 0;
    try {
      progress('Looking for changes…');
      await this.scanPair(peerId, local);
      let theirs: Record<string, FState>;
      try {
        theirs = (await this.request<{ files: Record<string, FState> }>(l, 'files-list', { folder: remote }, 10 * 60_000)).files ?? {};
      } catch (e) {
        const msg = (e as Error).message;
        if (msg === 'FILES_OFF') {
          this.filesOff(peerId, local, false);
          this.emit('notice', `${name} does not keep the files of ${path.basename(local)} the same any more.`);
          return 0;
        }
        if (msg === 'Unknown request.') throw new Error(`Update iAgentHub on ${name}: syncing files needs version 1.6.48 or later there too.`);
        throw e;
      }
      const need: string[] = [];
      const del: string[] = [];
      const marks: string[] = [];
      for (const [rel, ts] of Object.entries(theirs)) {
        if (!ts || typeof ts.s !== 'number' || typeof ts.h !== 'string' || !fileIn(local, rel, f.also)) continue;
        const m = f.files[rel];
        if (m && ts.s <= m.s) continue;
        if (m && m.h === ts.h && !!m.d === !!ts.d) continue;
        if (ts.d) (m && !m.d ? del : marks).push(rel);
        else need.push(rel);
      }
      if (del.length || marks.length) {
        await this.withFolder(key, async () => {
          for (const rel of marks) {
            const m = f.files[rel];
            if (!m || theirs[rel].s > m.s) f.files[rel] = { h: '', s: theirs[rel].s, d: true, z: 0, m: 0 };
          }
          for (const rel of del) {
            const ts = theirs[rel];
            const m = f.files[rel];
            const abs = fileIn(local, rel, f.also);
            if (!abs || !m || m.d || ts.s <= m.s || !(await staysIn(local, abs))) continue;
            try {
              const cur = await fsp.stat(abs).catch(() => null);
              // Changed here after the look for changes: it stays, and goes to the other computer next time.
              if (cur && (!cur.isFile() || cur.size !== m.z || cur.mtimeMs !== m.m)) {
                later++;
                continue;
              }
              if (cur) {
                await stash(this.trashDir, local, rel, abs);
                dropEmptyParents(local, abs);
              }
              f.files[rel] = { h: '', s: ts.s, d: true, z: 0, m: 0 };
              removed++;
            } catch (e) {
              later++;
              console.error('[devices] remove file', rel, (e as Error).message);
            }
          }
          this.saveFolder(f);
        });
      }
      let i = 0;
      for (const rel of need) {
        i++;
        progress(`Getting files from ${name}: ${i} of ${need.length}`);
        const ts = theirs[rel];
        const abs = fileIn(local, rel, f.also);
        if (!abs) continue;
        const tmp = abs + PART;
        // Never through a link in the folder: it would land somewhere else on this computer.
        if (!(await staysIn(local, abs)) || !(await staysIn(local, tmp))) {
          later++;
          continue;
        }
        try {
          await fsp.mkdir(path.dirname(abs), { recursive: true });
          const fh = await fsp.open(tmp, 'w');
          try {
            let off = 0;
            for (;;) {
              const r = await this.request<{ b64: string; size: number }>(l, 'files-read', { folder: remote, rel, offset: off });
              const b = Buffer.from(String(r?.b64 ?? ''), 'base64');
              if (b.length) await fh.write(b, 0, b.length, off);
              off += b.length;
              if (!b.length || off >= Number(r?.size)) break;
            }
          } finally {
            await fh.close();
          }
          // Changed there while it came over: it comes with the next sync.
          if ((await hashFile(tmp)) !== ts.h) {
            later++;
            await fsp.rm(tmp, { force: true });
            continue;
          }
          const ok = await this.withFolder(key, async () => {
            const m = f.files[rel];
            if (m && ts.s <= m.s) return false;
            const cur = await fsp.stat(abs).catch(() => null);
            if (cur) {
              // A file here that changed after the look for changes is not replaced.
              if (!m || m.d || !cur.isFile() || cur.size !== m.z || cur.mtimeMs !== m.m) return false;
              await stash(this.trashDir, local, rel, abs);
            }
            await fsp.rename(tmp, abs);
            if (ts.m > 0) await fsp.utimes(abs, new Date(), new Date(ts.m)).catch(() => {});
            const s2 = await fsp.stat(abs);
            f.files[rel] = { h: ts.h, s: ts.s, z: s2.size, m: s2.mtimeMs };
            if ((got + 1) % 50 === 0) this.saveFolder(f);
            return true;
          });
          if (ok) {
            got++;
            gotBytes += ts.z || 0;
          } else {
            later++;
            await fsp.rm(tmp, { force: true }).catch(() => {});
          }
        } catch (e) {
          later++;
          await fsp.rm(tmp, { force: true }).catch(() => {});
          console.error('[devices] get file', rel, (e as Error).message);
          if (l.ch.isClosed) throw new Error('The connection to the other computer was lost.');
        }
      }
      const parts: string[] = [];
      if (got) parts.push(`Got ${got} file${got === 1 ? '' : 's'} (${sizeLabel(gotBytes)})`);
      if (removed) parts.push(`removed ${removed}`);
      if (later) parts.push(`${later} wait for the next sync`);
      await this.withFolder(key, async () => {
        const text = parts.join(', ');
        f.lastResult = text ? text[0].toUpperCase() + text.slice(1) : 'Up to date';
        f.lastSync = Date.now();
        f.lastError = undefined;
        this.saveFolder(f);
      });
      return later;
    } catch (e) {
      f.lastError = (e as Error).message;
      this.saveFolder(f);
      throw e;
    } finally {
      progress(undefined);
    }
  }

  stop() {
    clearTimeout(this.chatTimer);
    for (const t of this.timers) clearInterval(t);
    clearInterval(this.syncTimer);
    for (const l of this.live.values()) l.ch.close();
    this.server?.close();
    this.udp?.close();
  }
}
