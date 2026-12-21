import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';
import type { HistoryItem, SearchHit, UsageWindow } from '../shared/types';

/**
 * Codex CLI keeps each conversation as a "rollout" file in ~/.codex/sessions/YYYY/MM/DD.
 * Older conversations Codex packs into rollout-….jsonl.zst next to it; when one is opened again, Codex unpacks it into a
 * plain .jsonl and goes on writing there. iAgentHub reads the packed ones too, and always prefers the plain file.
 * iAgentHub only reads those files and session_index.jsonl (the titles). It never reads or changes
 * Codex's sign-in (auth.json), and it never changes its settings (config.toml): it only looks there whether
 * Playwright's browser server is set up (codexHasPlaywright).
 */
export const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');

/**
 * Whether Codex's settings have Playwright's MCP server (Settings → Browser adds it as "playwright"). Codex refuses to
 * start when a one-run setting names a server its settings do not have, so the approval setting goes only with one.
 */
export function codexHasPlaywright(): boolean {
  try {
    return /^\s*\[\s*mcp_servers\s*\.\s*(?:playwright|"playwright")\s*\]\s*(?:#.*)?$/m.test(fsSync.readFileSync(path.join(CODEX_HOME, 'config.toml'), 'utf8'));
  } catch {
    return false;
  }
}

/** Codex asks before every step in the browser (open, click, type), as Claude Code does: a one-run setting. */
export const CODEX_BROWSER_ASK = 'mcp_servers.playwright.default_tools_approval_mode=prompt';
const SESSIONS = path.join(CODEX_HOME, 'sessions');
const INDEX = path.join(CODEX_HOME, 'session_index.jsonl');
const ID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl(\.zst)?$/i;
/** A conversation Codex packed (zstd). It never changes; when it is continued Codex writes a plain .jsonl. */
export const isPacked = (file: string) => file.toLowerCase().endsWith('.jsonl.zst');
const MAX_LINE = 4 * 1024 * 1024;

export interface CodexRollout {
  file: string;
  id: string;
  mtime: number;
  size: number;
  /** .jsonl.zst: read only through readCodexInfo, never followed or searched as text. */
  packed?: boolean;
}

/** Every rollout file, newest first. */
export async function listCodexRollouts(): Promise<CodexRollout[]> {
  const out: CodexRollout[] = [];
  const walk = async (dir: string, depth: number) => {
    let names: fsSync.Dirent[];
    try {
      names = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const n of names) {
      const p = path.join(dir, n.name);
      if (n.isDirectory() && depth < 3) await walk(p, depth + 1);
      else if (n.isFile() && depth === 3) {
        const m = ID_RE.exec(n.name);
        if (!m) continue;
        try {
          const st = await fs.stat(p);
          if (st.size > 0) out.push({ file: p, id: m[1].toLowerCase(), mtime: st.mtimeMs, size: st.size, packed: !!m[2] });
        } catch {
          /* gone */
        }
      }
    }
  };
  await walk(SESSIONS, 0);
  // A packed conversation that was opened again also has its plain file: that one is the conversation.
  const plain = new Set(out.filter((r) => !r.packed).map((r) => r.id));
  return out.filter((r) => !r.packed || !plain.has(r.id)).sort((a, b) => b.mtime - a.mtime);
}

/** The rollout file of one conversation: the plain one, else the packed one (unless `plainOnly`). */
export function findCodexRollout(id: string, plainOnly = false): string | undefined {
  const want = `${id.toLowerCase()}.jsonl`;
  let packed: string | undefined;
  const look = (dir: string, depth: number): string | undefined => {
    let names: fsSync.Dirent[];
    try {
      names = fsSync.readdirSync(dir, { withFileTypes: true });
    } catch {
      return undefined;
    }
    // Newest folders first: a conversation that is being continued is usually recent.
    names.sort((a, b) => b.name.localeCompare(a.name));
    for (const n of names) {
      const p = path.join(dir, n.name);
      if (depth < 3 && n.isDirectory()) {
        const f = look(p, depth + 1);
        if (f) return f;
      } else if (depth === 3 && n.isFile()) {
        const low = n.name.toLowerCase();
        if (low.endsWith(want)) return p;
        if (!packed && low.endsWith(`${want}.zst`)) packed = p;
      }
    }
    return undefined;
  };
  return look(SESSIONS, 0) ?? (plainOnly ? undefined : packed);
}

/** Every file of one conversation (plain and packed), for deleting it. */
export function codexRolloutFiles(id: string): string[] {
  const want = `${id.toLowerCase()}.jsonl`;
  const out: string[] = [];
  const look = (dir: string, depth: number) => {
    let names: fsSync.Dirent[];
    try {
      names = fsSync.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const n of names) {
      const p = path.join(dir, n.name);
      if (depth < 3 && n.isDirectory()) look(p, depth + 1);
      else if (depth === 3 && n.isFile() && (n.name.toLowerCase().endsWith(want) || n.name.toLowerCase().endsWith(`${want}.zst`))) out.push(p);
    }
  };
  look(SESSIONS, 0);
  return out;
}

let titleCache: { mtime: number; map: Map<string, string> } | null = null;

/** Titles Codex gave its conversations. */
export function codexTitles(): Map<string, string> {
  let mtime = 0;
  try {
    mtime = fsSync.statSync(INDEX).mtimeMs;
  } catch {
    return new Map();
  }
  if (titleCache && titleCache.mtime === mtime) return titleCache.map;
  const map = new Map<string, string>();
  try {
    for (const line of fsSync.readFileSync(INDEX, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const j = JSON.parse(line) as { id?: string; thread_name?: string };
        if (j.id && j.thread_name) map.set(j.id.toLowerCase(), j.thread_name);
      } catch {
        /* skip */
      }
    }
  } catch {
    /* none yet */
  }
  titleCache = { mtime, map };
  return map;
}

// ---------- reading a rollout ----------

type Item = Record<string, unknown>;

function contentText(content: unknown, kind: 'input_text' | 'output_text'): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b): b is { type: string; text: string } => !!b && typeof b === 'object' && (b as Item).type === kind && typeof (b as Item).text === 'string')
    .map((b) => b.text)
    .join('\n');
}

/** Text the person typed, without the context blocks Codex adds to the conversation. */
function isPersonText(t: string): boolean {
  const s = t.trimStart();
  return !!s && !s.startsWith('<') && !s.startsWith('# AGENTS.md') && !s.startsWith('## Memories');
}

export interface CodexEvent {
  kind: 'meta' | 'prompt' | 'answer' | 'started' | 'done' | 'aborted' | 'tool' | 'tokens' | 'approval' | 'error' | 'files';
  text?: string;
  cwd?: string;
  id?: string;
  at?: number;
  /** meta: a subagent's conversation. */
  sub?: boolean;
  files?: { path: string; kind: 'new' | 'edited' }[];
  /** A shell command it runs, in full. */
  command?: string;
  model?: string;
  usage?: { context: number; contextMax: number; totalIn: number; totalOut: number; model?: string };
  limits?: { fiveHour?: UsageWindow; week?: UsageWindow; plan?: string };
}

function windowOf(w: unknown): { minutes: number; win: UsageWindow } | undefined {
  const x = w as { used_percent?: number; window_minutes?: number; resets_at?: number; resets_in_seconds?: number } | null;
  if (!x || typeof x.used_percent !== 'number') return undefined;
  const resetsAt = typeof x.resets_at === 'number' ? x.resets_at * 1000 : typeof x.resets_in_seconds === 'number' ? Date.now() + x.resets_in_seconds * 1000 : 0;
  if (!resetsAt) return undefined;
  return { minutes: x.window_minutes ?? 0, win: { used: Math.max(0, Math.min(100, x.used_percent)), resetsAt } };
}

/** The whole command of a shell call, or undefined for other calls. */
function shellCommand(name: string, args: string): string | undefined {
  const n = name.toLowerCase();
  if (!(n === 'shell' || n === 'exec_command' || n === 'local_shell' || n === 'shell_command')) return undefined;
  try {
    const j = JSON.parse(args) as { command?: string | string[]; cmd?: string };
    const c = j.command ?? j.cmd;
    return Array.isArray(c) ? c.join(' ') : String(c ?? '');
  } catch {
    return args;
  }
}

function describeCall(name: string, args: string): string {
  const n = name.toLowerCase();
  if (n === 'apply_patch' || /\*\*\* (Add|Update|Delete) File:/.test(args)) {
    const f = /\*\*\* (?:Add|Update|Delete) File: (.+)/.exec(args)?.[1]?.trim();
    return f ? `Editing ${path.basename(f)}` : 'Editing files';
  }
  if (n === 'shell' || n === 'exec_command' || n === 'local_shell' || n === 'shell_command') {
    let cmd = args;
    try {
      const j = JSON.parse(args) as { command?: string | string[]; cmd?: string };
      const c = j.command ?? j.cmd;
      cmd = Array.isArray(c) ? c.join(' ') : String(c ?? '');
    } catch {
      /* plain text */
    }
    cmd = cmd.replace(/^(bash|pwsh|powershell(\.exe)?|cmd(\.exe)?)\s+(-lc|-c|-Command|\/c)\s+/i, '').replace(/\s+/g, ' ').trim();
    return cmd ? `Running ${cmd.length > 70 ? cmd.slice(0, 69) + '…' : cmd}` : 'Running a command';
  }
  if (n.includes('search')) return 'Searching';
  if (n.includes('read') || n.includes('view')) return 'Reading files';
  return `Using ${name}`;
}

/** Files named in an apply_patch call. */
export function patchFiles(args: string, cwd: string): { path: string; kind: 'new' | 'edited' }[] {
  const out: { path: string; kind: 'new' | 'edited' }[] = [];
  // The patch can stand inside a string of a script or of JSON: its line ends are then written as \n.
  let text = args;
  for (let i = 0; i < 3 && /\*\*\* Begin Patch\\+[nr]/.test(text); i++)
    text = text.replace(/\\([\\nrt"'`/])/g, (_m, c: string) => (c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : c));
  for (const m of text.matchAll(/\*\*\* (Add|Update) File: ([^\r\n]+)/g)) {
    const f = m[2].trim();
    // Anything longer is not a path.
    if (f && f.length <= 400) out.push({ path: path.resolve(cwd || process.cwd(), f), kind: m[1] === 'Add' ? 'new' : 'edited' });
  }
  return out;
}

/** Turns one rollout line into what iAgentHub shows. */
export function parseCodexLine(line: string, cwd = ''): CodexEvent | null {
  if (line.length < 10 || line.length > MAX_LINE) return null;
  let obj: { type?: string; timestamp?: string; payload?: Item };
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  const p = obj.payload ?? {};
  const at = obj.timestamp ? Date.parse(obj.timestamp) : undefined;
  if (obj.type === 'session_meta') {
    // A helper conversation Codex started itself (a subagent), not one the user had.
    const src = p.source as { subagent?: unknown } | string | undefined;
    const sub = p.thread_source === 'subagent' || (!!src && typeof src === 'object' && 'subagent' in src) || undefined;
    return { kind: 'meta', id: String(p.id ?? p.session_id ?? ''), cwd: typeof p.cwd === 'string' ? p.cwd : undefined, at, sub };
  }
  if (obj.type === 'response_item') {
    if (p.type === 'message') {
      if (p.role === 'user') {
        const t = contentText(p.content, 'input_text').trim();
        return isPersonText(t) ? { kind: 'prompt', text: t, at } : null;
      }
      if (p.role === 'assistant') {
        const t = contentText(p.content, 'output_text').trim();
        return t ? { kind: 'answer', text: t, at } : null;
      }
      return null;
    }
    if (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call') {
      const name = String(p.name ?? (p.type === 'local_shell_call' ? 'local_shell' : 'tool'));
      const args = typeof p.arguments === 'string' ? p.arguments : typeof p.input === 'string' ? p.input : JSON.stringify(p.action ?? p.arguments ?? '');
      const files = name === 'apply_patch' || /\*\*\* (Add|Update) File:/.test(args) ? patchFiles(args, cwd) : [];
      return { kind: 'tool', text: describeCall(name, args), at, files: files.length ? files : undefined, command: shellCommand(name, args) };
    }
    return null;
  }
  if (obj.type === 'event_msg') {
    switch (p.type) {
      case 'user_message':
        return typeof p.message === 'string' && isPersonText(p.message) ? { kind: 'prompt', text: p.message.trim(), at } : null;
      case 'agent_message':
        return typeof p.message === 'string' && p.message.trim() ? { kind: 'answer', text: p.message.trim(), at } : null;
      case 'task_started':
        return { kind: 'started', at };
      case 'task_complete':
        return { kind: 'done', text: typeof p.last_agent_message === 'string' ? p.last_agent_message.trim() : undefined, at };
      case 'turn_aborted':
        return { kind: 'aborted', at };
      case 'exec_approval_request':
      case 'apply_patch_approval_request':
      case 'request_user_input':
        return { kind: 'approval', text: p.type === 'apply_patch_approval_request' ? 'Asks to change files' : p.type === 'request_user_input' ? 'Asking you a question' : 'Asks to run a command', at };
      case 'error':
        return { kind: 'error', text: String(p.message ?? 'Codex stopped because of an error'), at };
      case 'stream_error':
        return { kind: 'tool', text: 'Reconnecting…', at };
      case 'token_count': {
        const info = p.info as { total_token_usage?: Record<string, number>; last_token_usage?: Record<string, number>; model_context_window?: number } | null;
        const ev: CodexEvent = { kind: 'tokens', at };
        if (info?.last_token_usage) {
          const last = info.last_token_usage;
          const tot = info.total_token_usage ?? last;
          ev.usage = {
            context: (last.input_tokens || 0) + (last.output_tokens || 0),
            contextMax: info.model_context_window || 272_000,
            totalIn: tot.input_tokens || 0,
            totalOut: tot.output_tokens || 0,
          };
        }
        const rl = p.rate_limits as { primary?: unknown; secondary?: unknown; plan_type?: string } | null;
        if (rl) {
          const limits: NonNullable<CodexEvent['limits']> = { plan: rl.plan_type ?? undefined };
          for (const w of [windowOf(rl.primary), windowOf(rl.secondary)]) {
            if (!w) continue;
            if (w.minutes && w.minutes <= 600) limits.fiveHour = w.win;
            else limits.week = w.win;
          }
          if (limits.fiveHour || limits.week) ev.limits = limits;
        }
        return ev.usage || ev.limits ? ev : null;
      }
      default:
        return null;
    }
  }
  if (obj.type === 'turn_context' && typeof p.model === 'string') return { kind: 'tokens', at, model: p.model };
  return null;
}

export interface CodexInfo {
  id: string;
  cwd?: string;
  title?: string;
  firstPrompt?: string;
  lastPrompt?: string;
  lastAssistant?: string;
  /** A helper conversation Codex started itself: not listed in Past conversations. */
  subagent?: boolean;
  mtime: number;
}

async function readRange(fh: fs.FileHandle, pos: number, len: number): Promise<string> {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, pos);
  return buf.subarray(0, bytesRead).toString('utf8');
}

const packedInfo = new Map<string, CodexInfo>();

/**
 * The start of a packed conversation: folder, first and last request near the start, an answer.
 * Packed files can unpack to over a GB, so only the start is read (up to the first answer, at most 4 MB).
 * The result is kept: a packed file does not change.
 */
async function readPackedInfo(file: string): Promise<CodexInfo | null> {
  let st: fsSync.Stats;
  try {
    st = await fs.stat(file);
  } catch {
    return null;
  }
  const key = `${file}|${st.size}|${st.mtimeMs}`;
  const known = packedInfo.get(key);
  if (known) return { ...known, title: codexTitles().get(known.id) };
  const id = ID_RE.exec(path.basename(file))?.[1]?.toLowerCase() ?? '';
  const info: CodexInfo = { id, mtime: st.mtimeMs };
  const input = fsSync.createReadStream(file);
  const unzip = zlib.createZstdDecompress();
  const rl = readline.createInterface({ input: input.pipe(unzip), crlfDelay: Infinity });
  let read = 0;
  try {
    for await (const l of rl) {
      read += l.length + 1;
      const e = parseCodexLine(l);
      if (e?.kind === 'meta' && e.cwd && !info.cwd) {
        info.cwd = e.cwd;
        if (e.sub) info.subagent = true;
      } else if (e?.kind === 'prompt') {
        info.firstPrompt ??= e.text;
        info.lastPrompt = e.text;
      } else if (e && (e.kind === 'answer' || (e.kind === 'done' && e.text))) info.lastAssistant = e.text;
      if ((info.firstPrompt && info.lastAssistant) || read > 4 * 1024 * 1024) break;
    }
  } catch {
    if (!info.cwd) return null;
  } finally {
    rl.close();
    unzip.destroy();
    input.destroy();
  }
  if (packedInfo.size > 2000) packedInfo.clear();
  packedInfo.set(key, info);
  return { ...info, title: codexTitles().get(id) };
}

/** The start and the end of a rollout: folder, first and last request, last answer. */
export async function readCodexInfo(file: string): Promise<CodexInfo | null> {
  if (isPacked(file)) return readPackedInfo(file);
  let fh: fs.FileHandle | undefined;
  try {
    fh = await fs.open(file, 'r');
    const st = await fh.stat();
    const id = ID_RE.exec(path.basename(file))?.[1]?.toLowerCase() ?? '';
    const info: CodexInfo = { id, mtime: st.mtimeMs };
    const headLen = Math.min(st.size, 256 * 1024);
    const head = (await readRange(fh, 0, headLen)).split('\n');
    if (headLen < st.size) head.pop();
    const take = (l: string) => {
      const e = parseCodexLine(l);
      if (!e) return;
      if (e.kind === 'meta' && e.cwd && !info.cwd) {
        info.cwd = e.cwd;
        if (e.sub) info.subagent = true;
      } else if (e.kind === 'prompt') {
        info.firstPrompt ??= e.text;
        info.lastPrompt = e.text;
      } else if (e.kind === 'answer' || (e.kind === 'done' && e.text)) info.lastAssistant = e.text;
    };
    // The first line holds Codex's whole instructions and can be large; it is read on its own.
    for (const l of head) take(l);
    const tailStart = Math.max(headLen, st.size - 512 * 1024);
    if (tailStart < st.size) {
      const tail = (await readRange(fh, tailStart, st.size - tailStart)).split('\n');
      tail.shift();
      for (const l of tail) take(l);
    }
    info.title = codexTitles().get(id);
    return info;
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** The first line (session_meta) of a rollout: its id and folder. */
export async function readCodexMeta(file: string): Promise<{ id: string; cwd?: string; at?: number } | null> {
  if (isPacked(file)) return null;
  let fh: fs.FileHandle | undefined;
  try {
    fh = await fs.open(file, 'r');
    let text = '';
    for (let pos = 0; pos < 8 * 1024 * 1024; pos += 256 * 1024) {
      const chunk = await readRange(fh, pos, 256 * 1024);
      if (!chunk) break;
      text += chunk;
      const nl = text.indexOf('\n');
      if (nl !== -1) {
        text = text.slice(0, nl);
        break;
      }
    }
    const e = parseCodexLine(text);
    return e?.kind === 'meta' ? { id: e.id ?? '', cwd: e.cwd, at: e.at } : null;
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** Reads a rollout as it grows and hands over each new line. */
export class CodexFollower {
  private pos = 0;
  private carry = '';
  /** `fromEnd`: only what is written from now on. Conversations grow to hundreds of MB and were shown already. */
  constructor(
    public readonly file: string,
    private fromEnd = false,
  ) {}

  async read(): Promise<string[]> {
    let fh: fs.FileHandle | undefined;
    try {
      fh = await fs.open(this.file, 'r');
      const { size } = await fh.stat();
      if (this.fromEnd) {
        this.fromEnd = false;
        this.pos = size;
        return [];
      }
      if (size < this.pos) {
        this.pos = 0;
        this.carry = '';
      }
      if (size === this.pos) return [];
      const lines: string[] = [];
      while (this.pos < size) {
        const len = Math.min(4 * 1024 * 1024, size - this.pos);
        const chunk = await readRange(fh, this.pos, len);
        this.pos += Buffer.byteLength(chunk, 'utf8') || len;
        const all = this.carry + chunk;
        const nl = all.lastIndexOf('\n');
        if (nl === -1) {
          this.carry = all;
          continue;
        }
        this.carry = all.slice(nl + 1);
        lines.push(...all.slice(0, nl).split('\n'));
      }
      return lines;
    } catch {
      return [];
    } finally {
      await fh?.close().catch(() => {});
    }
  }
}

const sameDir = (a: string, b: string) => {
  const n = (x: string) => path.resolve(x).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
};

/** The rollout a Codex instance started here began: in its folder, written after it started, not taken by another instance. */
export async function findNewRollout(cwd: string, since: number, taken: Set<string>): Promise<{ file: string; id: string } | null> {
  const days = [0, 1].map((d) => {
    const t = new Date(since - d * 86_400_000);
    return path.join(SESSIONS, String(t.getFullYear()), String(t.getMonth() + 1).padStart(2, '0'), String(t.getDate()).padStart(2, '0'));
  });
  const today = new Date();
  days.unshift(path.join(SESSIONS, String(today.getFullYear()), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')));
  const seen = new Set<string>();
  const found: { file: string; id: string; birth: number }[] = [];
  for (const dir of days) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    let names: string[];
    try {
      names = await fs.readdir(dir);
    } catch {
      continue;
    }
    for (const n of names) {
      const m = ID_RE.exec(n);
      if (!m || m[2] || taken.has(m[1].toLowerCase())) continue;
      const file = path.join(dir, n);
      try {
        const st = await fs.stat(file);
        if (st.mtimeMs < since - 2000) continue;
        const meta = await readCodexMeta(file);
        if (!meta?.cwd || !sameDir(meta.cwd, cwd)) continue;
        const birth = meta.at ?? st.birthtimeMs;
        if (birth < since - 5000) continue;
        found.push({ file, id: m[1].toLowerCase(), birth });
      } catch {
        /* skip */
      }
    }
  }
  found.sort((a, b) => a.birth - b.birth);
  return found[0] ? { file: found[0].file, id: found[0].id } : null;
}

/** The newest plan limits Codex wrote into any conversation (also ones from the editor or another terminal). */
export async function latestCodexLimits(): Promise<{ limits: NonNullable<CodexEvent['limits']>; at: number } | null> {
  const files = (await listCodexRollouts()).filter((f) => !f.packed).slice(0, 3);
  for (const f of files) {
    let fh: fs.FileHandle | undefined;
    try {
      fh = await fs.open(f.file, 'r');
      const start = Math.max(0, f.size - 384 * 1024);
      const lines = (await readRange(fh, start, f.size - start)).split('\n');
      if (start > 0) lines.shift();
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].includes('"rate_limits"')) continue;
        const e = parseCodexLine(lines[i]);
        if (e?.limits) return { limits: e.limits, at: e.at ?? f.mtime };
      }
    } catch {
      /* next file */
    } finally {
      await fh?.close().catch(() => {});
    }
  }
  return null;
}

// ---------- history and search ----------

/** Recent Codex conversations for Past conversations. */
export async function listCodexHistory(limit = 80): Promise<HistoryItem[]> {
  const files = (await listCodexRollouts()).slice(0, limit * 2);
  const out: HistoryItem[] = [];
  const queue = [...files];
  const results = new Map<string, HistoryItem>();
  await Promise.all(
    Array.from({ length: 6 }, async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        const info = await readCodexInfo(f.file);
        if (!info?.cwd || info.subagent || !(info.firstPrompt || info.title)) continue;
        results.set(f.file, { sessionId: f.id, cwd: info.cwd, title: info.title, firstPrompt: info.firstPrompt, lastPrompt: info.lastPrompt, mtime: f.mtime, agent: 'codex' });
      }
    }),
  );
  for (const f of files) {
    const r = results.get(f.file);
    if (r) out.push(r);
    if (out.length >= limit) break;
  }
  return out;
}

/** Full-text search through Codex conversations. */
export async function searchCodex(terms: string[], limit: number, stillWanted: () => boolean, snippetAround: (text: string, lower: string, term: string) => string): Promise<SearchHit[]> {
  const hits: SearchHit[] = [];
  // Packed conversations unpack to GBs: Past conversations finds them by title and first message instead.
  const queue = (await listCodexRollouts()).filter((f) => !f.packed);
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        if (!stillWanted() || hits.length >= limit) return;
        let content: string;
        try {
          content = await fs.readFile(f.file, 'utf8');
        } catch {
          continue;
        }
        const low = content.toLowerCase();
        if (!terms.every((t) => low.includes(t))) continue;
        let matches = 0;
        let snippet = '';
        let snippetHasAll = false;
        let cwd = '';
        let first = '';
        for (const line of content.split('\n')) {
          const e = parseCodexLine(line);
          if (!e) continue;
          if (e.kind === 'meta' && e.cwd) cwd = e.cwd;
          if ((e.kind !== 'prompt' && e.kind !== 'answer') || !e.text) continue;
          if (e.kind === 'prompt' && !first) first = e.text;
          const lt = e.text.toLowerCase();
          const term = terms.find((t) => lt.includes(t));
          if (!term) continue;
          matches++;
          const all = terms.every((t) => lt.includes(t));
          if (!snippet || (all && !snippetHasAll)) {
            snippet = snippetAround(e.text, lt, term);
            snippetHasAll = all;
          }
        }
        if (!matches) continue;
        hits.push({ sessionId: f.id, cwd, title: codexTitles().get(f.id) || (first ? first.split('\n')[0].slice(0, 90) : undefined), snippet, matches, mtime: f.mtime, agent: 'codex' });
      }
    }),
  );
  return hits;
}
