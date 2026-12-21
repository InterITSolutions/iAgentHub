import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CODEX_HOME } from '../codex';
import { CLAUDE_DIR, PROJECTS_DIR } from '../paths';

/**
 * What another computer can get from this one, and how it is put in place here.
 *
 * Conversations of Claude Code and Codex are files of JSON lines that only ever grow. They are compared by
 * their number of lines and the id of the last line, and only the lines that are missing are sent. The
 * folder a conversation belongs to is different on each computer, so the "cwd" in each line is rewritten
 * to this computer's folder; the ids of lines do not depend on it.
 */

/** Gemini conversations are not copied between computers (agy keeps part of them in a database of its own); its chats are. */
export type ConvKind = 'claude' | 'codex' | 'gemini';

export interface ConvInfo {
  kind: ConvKind;
  id: string;
  cwd: string;
  lines: number;
  lastId: string;
  /** Codex: path under its sessions folder (year/month/day/rollout-…jsonl). */
  rel?: string;
  mtime: number;
}

interface ScanRec {
  file: string;
  kind: ConvKind;
  id: string;
  size: number;
  mtime: number;
  /** Bytes up to the end of the last complete line. */
  done: number;
  lines: number;
  lastId: string;
  cwd: string;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODEX_FILE_RE = /^rollout-.*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
const CHUNK = 4 * 1024 * 1024;
const MAX_FILE = 512 * 1024 * 1024;
export const CODEX_SESSIONS = path.join(CODEX_HOME, 'sessions');

export const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

/** JSON with sorted keys, so the same value always gives the same text. */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(stableJson).join(',') + ']';
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return (
      '{' +
      Object.keys(o)
        .filter((k) => o[k] !== undefined)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + stableJson(o[k]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(v ?? null);
}

/** The same id on every computer, whatever folder the conversation is in there. */
export function lineId(text: string): string {
  try {
    const o = JSON.parse(text) as Record<string, unknown>;
    if (o && typeof o.uuid === 'string' && o.uuid) return o.uuid;
    const c = { ...o };
    delete c.cwd;
    if (c.payload && typeof c.payload === 'object' && 'cwd' in (c.payload as object)) c.payload = { ...(c.payload as object), cwd: undefined };
    return sha(JSON.stringify(c)).slice(0, 32);
  } catch {
    return sha(text).slice(0, 32);
  }
}

function cwdOf(text: string): string {
  if (!text.includes('cwd')) return '';
  try {
    const o = JSON.parse(text) as { cwd?: unknown; payload?: { cwd?: unknown } };
    if (typeof o.cwd === 'string') return o.cwd;
    if (typeof o.payload?.cwd === 'string') return o.payload.cwd;
  } catch {
    /* not JSON */
  }
  return '';
}

/** Puts this computer's folder into a line from another computer. Lines without a folder stay byte for byte. */
export function rewriteLine(text: string, map: (p: string) => string): string {
  if (!text.includes('"cwd"')) return text;
  try {
    const o = JSON.parse(text) as { cwd?: unknown; payload?: { cwd?: unknown } };
    let changed = false;
    if (typeof o.cwd === 'string') {
      const n = map(o.cwd);
      if (n !== o.cwd) {
        o.cwd = n;
        changed = true;
      }
    }
    if (o.payload && typeof o.payload === 'object' && typeof o.payload.cwd === 'string') {
      const n = map(o.payload.cwd);
      if (n !== o.payload.cwd) {
        o.payload.cwd = n;
        changed = true;
      }
    }
    return changed ? JSON.stringify(o) : text;
  } catch {
    return text;
  }
}

// ---------- folders ----------

export const isWinPath = (p: string) => /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('\\\\');

function splitPath(p: string): string[] {
  return p.split(/[\\/]+/).filter(Boolean);
}

/** True when `p` is `root` or inside it (case-insensitive for Windows paths). */
export function under(p: string, root: string): boolean {
  if (!p || !root) return false;
  const win = isWinPath(root) || isWinPath(p);
  const a = splitPath(p);
  const b = splitPath(root);
  if (b.length > a.length) return false;
  for (let i = 0; i < b.length; i++) if (win ? a[i].toLowerCase() !== b[i].toLowerCase() : a[i] !== b[i]) return false;
  return true;
}

/** `p` moved from `fromRoot` to `toRoot`, with this computer's separators. */
export function rebase(p: string, fromRoot: string, toRoot: string): string {
  const rest = splitPath(p).slice(splitPath(fromRoot).length);
  return rest.length ? path.join(toRoot, ...rest) : toRoot;
}

/** Claude Code keeps a project's conversations in a folder named after the project's path. */
export function claudeProjectDir(cwd: string): string {
  return path.join(PROJECTS_DIR, cwd.replace(/[^a-zA-Z0-9]/g, '-'));
}

/** "github.com/owner/repo" from the project's Git settings, if it has an origin. */
export function gitRemoteOf(cwd: string): string {
  try {
    const cfg = fs.readFileSync(path.join(cwd, '.git', 'config'), 'utf8');
    const m = /\[remote "origin"\][^[]*?url\s*=\s*(\S+)/.exec(cfg);
    if (!m) return '';
    return m[1]
      .replace(/^[a-z+]+:\/\//i, '')
      .replace(/^[^@/]+@/, '')
      .replace(/:(?!\d)/, '/')
      .replace(/\.git$/i, '')
      .replace(/\/+$/, '')
      .toLowerCase();
  } catch {
    return '';
  }
}

/**
 * The address the project was cloned from, to get it on another computer. A user name, password or token
 * written into an https address is removed: it never leaves this computer.
 */
export function gitUrlOf(cwd: string): string {
  try {
    const cfg = fs.readFileSync(path.join(cwd, '.git', 'config'), 'utf8');
    const m = /\[remote "origin"\][^[]*?url\s*=\s*(\S+)/.exec(cfg);
    if (!m) return '';
    const raw = m[1];
    if (/^https?:\/\//i.test(raw)) {
      const u = new URL(raw);
      if (u.protocol !== 'https:') return '';
      u.username = '';
      u.password = '';
      u.search = '';
      u.hash = '';
      return u.toString();
    }
    if (/^ssh:\/\//i.test(raw)) {
      const u = new URL(raw);
      u.password = '';
      return u.toString();
    }
    // user@host:path (scp style): the user is a login name like "git", not a secret.
    return /^[\w.-]+@[\w.-]+:[\w./~-]+$/.test(raw) ? raw : '';
  } catch {
    return '';
  }
}

export const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

// ---------- conversation index ----------

/** Keeps line counts and last line ids, reading only what was added since last time. */
export class ConvIndex {
  private recs = new Map<string, ScanRec>();
  private saveTimer?: NodeJS.Timeout;
  private busy: Promise<ConvInfo[]> | null = null;

  constructor(private cacheFile: string) {
    try {
      const raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as ScanRec[];
      for (const r of Array.isArray(raw) ? raw : []) if (r?.file) this.recs.set(r.file, r);
    } catch {
      /* first run */
    }
  }

  /** Every conversation on this computer. */
  list(): Promise<ConvInfo[]> {
    this.busy ??= this.scanAll().finally(() => {
      this.busy = null;
    });
    return this.busy;
  }

  fileOf(kind: ConvKind, id: string): string | undefined {
    for (const r of this.recs.values()) if (r.kind === kind && r.id === id.toLowerCase() && fs.existsSync(r.file)) return r.file;
    return undefined;
  }

  /** The record for one file, brought up to date. */
  async rec(file: string, kind: ConvKind, id: string): Promise<ScanRec | null> {
    const r = await scanFile(file, kind, id.toLowerCase(), this.recs.get(file));
    if (r) this.recs.set(file, r);
    else this.recs.delete(file);
    this.scheduleSave();
    return r;
  }

  private async scanAll(): Promise<ConvInfo[]> {
    const files: { file: string; kind: ConvKind; id: string; rel?: string }[] = [];
    for (const d of await fsp.readdir(PROJECTS_DIR).catch(() => [] as string[])) {
      const dir = path.join(PROJECTS_DIR, d);
      for (const n of await fsp.readdir(dir).catch(() => [] as string[])) {
        if (!n.endsWith('.jsonl')) continue;
        const id = n.slice(0, -6);
        if (UUID_RE.test(id)) files.push({ file: path.join(dir, n), kind: 'claude', id: id.toLowerCase() });
      }
    }
    const walk = async (dir: string, rel: string[], depth: number) => {
      for (const n of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [] as fs.Dirent[])) {
        if (n.isDirectory() && depth < 3) await walk(path.join(dir, n.name), [...rel, n.name], depth + 1);
        else if (n.isFile() && depth === 3) {
          const m = CODEX_FILE_RE.exec(n.name);
          if (m) files.push({ file: path.join(dir, n.name), kind: 'codex', id: m[1].toLowerCase(), rel: [...rel, n.name].join('/') });
        }
      }
    };
    await walk(CODEX_SESSIONS, [], 0);
    const seen = new Set<string>();
    const out: ConvInfo[] = [];
    for (const f of files) {
      seen.add(f.file);
      const r = await scanFile(f.file, f.kind, f.id, this.recs.get(f.file)).catch(() => null);
      if (!r) continue;
      this.recs.set(f.file, r);
      if (r.lines > 0 && r.cwd) out.push({ kind: r.kind, id: r.id, cwd: r.cwd, lines: r.lines, lastId: r.lastId, rel: f.rel, mtime: r.mtime });
    }
    for (const k of [...this.recs.keys()]) if (!seen.has(k)) this.recs.delete(k);
    this.scheduleSave();
    return out;
  }

  private scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      try {
        fs.writeFileSync(this.cacheFile, JSON.stringify([...this.recs.values()]), 'utf8');
      } catch {
        /* only a cache */
      }
    }, 2000);
  }
}

/** Calls `onLine` for each complete line from byte `start`; returns the end of the last complete line. */
async function eachLine(fh: fsp.FileHandle, start: number, size: number, onLine: (text: string, end: number) => boolean | void): Promise<number> {
  let pos = start;
  let carry: Buffer | null = null;
  let carryStart = start;
  let done = start;
  while (pos < size) {
    const len = Math.min(CHUNK, size - pos);
    const buf = Buffer.alloc(len);
    const { bytesRead } = await fh.read(buf, 0, len, pos);
    if (!bytesRead) break;
    const data: Buffer = carry ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
    const base = carry ? carryStart : pos;
    let from = 0;
    for (let i = data.indexOf(10); i !== -1; i = data.indexOf(10, from)) {
      const text = data.subarray(from, i).toString('utf8').trim();
      done = base + i + 1;
      from = i + 1;
      if (text && onLine(text, done) === false) return done;
    }
    carry = from < data.length ? data.subarray(from) : null;
    carryStart = base + from;
    pos += bytesRead;
  }
  return done;
}

async function scanFile(file: string, kind: ConvKind, id: string, prev?: ScanRec): Promise<ScanRec | null> {
  let st: fs.Stats;
  try {
    st = await fsp.stat(file);
  } catch {
    return null;
  }
  if (!st.isFile() || st.size > MAX_FILE) return null;
  if (prev && prev.size === st.size && prev.mtime === st.mtimeMs) return prev;
  const fh = await fsp.open(file, 'r');
  try {
    let start = 0;
    let lines = 0;
    let lastId = '';
    let cwd = '';
    // Only added lines are read, if what was read before is still the same.
    if (prev && prev.done > 0 && st.size >= prev.done && (await lastLineId(fh, prev.done)) === prev.lastId) {
      start = prev.done;
      lines = prev.lines;
      lastId = prev.lastId;
      cwd = prev.cwd;
    }
    const done = await eachLine(fh, start, st.size, (text) => {
      lines++;
      lastId = lineId(text);
      if (!cwd) cwd = cwdOf(text);
    });
    return { file, kind, id, size: st.size, mtime: st.mtimeMs, done, lines, lastId, cwd };
  } finally {
    await fh.close();
  }
}

/** Id of the line that ends at byte `end`. */
async function lastLineId(fh: fsp.FileHandle, end: number): Promise<string> {
  const len = Math.min(end, 8 * 1024 * 1024);
  const buf = Buffer.alloc(len);
  await fh.read(buf, 0, len, end - len);
  if (buf[len - 1] !== 10) return '';
  const prev = buf.lastIndexOf(10, len - 2);
  if (prev === -1 && len < end) return '';
  return lineId(buf.subarray(prev + 1, len - 1).toString('utf8').trim());
}

/**
 * Lines of a conversation for another computer: from the start, after the line with id `afterId`, or from
 * byte `cursor` (the `next` of the previous page). `found` is false when `afterId` is not in this conversation.
 */
export async function readLines(file: string, afterId: string | null, cursor?: number, maxBytes = 3 * 1024 * 1024): Promise<{ found: boolean; lines: string[]; next: number; more: boolean }> {
  const fh = await fsp.open(file, 'r');
  try {
    const size = (await fh.stat()).size;
    let start = 0;
    if (typeof cursor === 'number' && cursor >= 0) start = Math.min(cursor, size);
    else if (afterId) {
      let at = -1;
      await eachLine(fh, 0, size, (text, end) => {
        if (lineId(text) === afterId) at = end;
      });
      if (at < 0) return { found: false, lines: [], next: 0, more: false };
      start = at;
    }
    const lines: string[] = [];
    let bytes = 0;
    let next = start;
    let more = false;
    await eachLine(fh, start, size, (text, end) => {
      if (bytes && bytes + text.length > maxBytes) {
        more = true;
        return false;
      }
      lines.push(text);
      bytes += text.length;
      next = end;
    });
    return { found: true, lines, next, more };
  } finally {
    await fh.close();
  }
}

/** Adds lines at the end, only if the file is still exactly as it was looked at. */
export function appendLines(file: string, lines: string[], expectSize: number) {
  let size = 0;
  try {
    size = fs.statSync(file).size;
  } catch {
    size = 0;
  }
  if (size !== expectSize) throw new Error('changed while syncing');
  if (size > 0) {
    const fd = fs.openSync(file, 'r');
    const b = Buffer.alloc(1);
    fs.readSync(fd, b, 0, 1, size - 1);
    fs.closeSync(fd);
    if (b[0] !== 10) throw new Error('a line is still being written');
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, lines.join('\n') + '\n', 'utf8');
}

/** A conversation id made from others, the same on every computer. */
export function derivedId(...parts: string[]): string {
  const h = sha(parts.join('|'));
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Keeps this computer's version of a conversation as a copy with a new id, so the other computer's
 * version can take its place. Returns the copy's file.
 */
export async function keepAsCopy(kind: ConvKind, file: string, id: string, newId: string): Promise<string> {
  const base = path.basename(file);
  const target = path.join(path.dirname(file), kind === 'claude' ? `${newId}.jsonl` : base.replace(new RegExp(id, 'i'), newId));
  const src = await fsp.readFile(file, 'utf8');
  const out = src
    .split('\n')
    .map((l) => {
      if (!l.trim() || !l.includes(id)) return l;
      try {
        const o = JSON.parse(l) as { sessionId?: string; type?: string; payload?: { id?: string } };
        if (kind === 'claude' && typeof o.sessionId === 'string' && o.sessionId.toLowerCase() === id) o.sessionId = newId;
        else if (kind === 'codex' && o.type === 'session_meta' && o.payload && String(o.payload.id).toLowerCase() === id) o.payload.id = newId;
        else return l;
        return JSON.stringify(o);
      } catch {
        return l;
      }
    })
    .join('\n');
  await fsp.writeFile(target, out, 'utf8');
  return target;
}

/** Replaces a file in one step (write a copy, then rename over it). */
export async function replaceFile(file: string, content: string) {
  const tmp = `${file}.sync-${process.pid}.tmp`;
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(tmp, content, 'utf8');
  await fsp.rename(tmp, file);
}

// ---------- files of a folder (instructions, memory) ----------

export interface FileTreeSpec {
  root: string;
  files: string[];
  dirs: string[];
}

const MAX_TREE_FILES = 3000;
const MAX_TREE_FILE = 4 * 1024 * 1024;

/** Claude Code's own instructions, commands, agents and skills that apply to every project. */
export const CLAUDE_TREE: FileTreeSpec = { root: CLAUDE_DIR, files: ['CLAUDE.md'], dirs: ['commands', 'agents', 'skills', 'output-styles'] };
/** Codex's instructions for every project, its prompts and skills (not its settings file: it holds secrets and paths of this computer). */
export const CODEX_TREE: FileTreeSpec = { root: CODEX_HOME, files: ['AGENTS.md'], dirs: ['prompts', 'skills'] };

/** Only the files and folders the spec names: another computer can never write settings, sign-ins or anything else there. */
export function inTree(spec: FileTreeSpec, rel: string): boolean {
  if (typeof rel !== 'string' || rel.includes('\\') || rel.startsWith('/')) return false;
  return spec.files.includes(rel) || spec.dirs.some((d) => rel.startsWith(d + '/') && rel.length > d.length + 1);
}

/** rel path ("/" separators) → file content as base64. Null when the folder is not there at all. */
export function readTree(spec: FileTreeSpec): Record<string, string> | null {
  if (!isDir(spec.root)) return null;
  const out: Record<string, string> = {};
  let count = 0;
  const add = (abs: string, rel: string) => {
    if (count >= MAX_TREE_FILES) return;
    try {
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size > MAX_TREE_FILE) return;
      out[rel] = fs.readFileSync(abs).toString('base64');
      count++;
    } catch {
      /* unreadable */
    }
  };
  for (const f of spec.files) add(path.join(spec.root, f), f);
  const walk = (abs: string, rel: string, depth: number) => {
    let names: fs.Dirent[];
    try {
      names = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const n of names) {
      if (n.name === '.git' || n.name === 'node_modules' || n.name.endsWith('.tmp')) continue;
      const a = path.join(abs, n.name);
      const r = `${rel}/${n.name}`;
      if (n.isDirectory() && depth < 6) walk(a, r, depth + 1);
      else if (n.isFile()) add(a, r);
    }
  };
  for (const d of spec.dirs) walk(path.join(spec.root, d), d, 0);
  return out;
}

/** A path from another computer, only if it stays inside `root`. */
export function safeJoin(root: string, rel: string): string | null {
  if (typeof rel !== 'string' || rel.includes('\\')) return null;
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || parts.some((p) => p === '..' || p === '.' || /[<>:"|?*\x00-\x1f]/.test(p))) return null;
  const abs = path.join(root, ...parts);
  return under(abs, root) && abs !== root ? abs : null;
}

/** Files are never deleted by a sync: they are moved here, where the user can get them back. */
export function moveToTrash(trashDir: string, abs: string, label: string) {
  try {
    if (!fs.existsSync(abs)) return;
    const day = new Date().toISOString().slice(0, 10);
    const target = path.join(trashDir, day, label, path.basename(abs) + '-' + Date.now());
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(abs, target);
  } catch {
    /* leave it */
  }
}

/**
 * Joins two versions of a memory list (MEMORY.md: one "- [Title](file.md) — hook" line per memory), so a line written on
 * either computer stays. A line for the same file takes the incoming text; lines for files that are not here are left out.
 */
export function mergeMemoryIndex(local: string, incoming: string, exists: (file: string) => boolean): string {
  const eol = local.includes('\r\n') ? '\r\n' : '\n';
  const linkOf = (line: string) => /\]\(([^)\s:/\\]+\.md)\)/.exec(line)?.[1];
  const inc = incoming.split(/\r?\n/);
  // When the incoming list already holds every line of this one, it is taken as it is, so both computers end up with the very same list.
  const incSet = new Set(inc.map((l) => l.trim()).filter(Boolean));
  if (local.split(/\r?\n/).every((l) => !l.trim() || incSet.has(l.trim()))) return incoming;
  const incByLink = new Map<string, string>();
  for (const l of inc) {
    const k = linkOf(l);
    if (k) incByLink.set(k, l);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const l of local.split(/\r?\n/)) {
    const k = linkOf(l);
    if (!k) {
      out.push(l);
      continue;
    }
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(incByLink.get(k) ?? l);
  }
  while (out.length && !out[out.length - 1].trim()) out.pop();
  for (const l of inc) {
    const k = linkOf(l);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(l);
  }
  return out.filter((l) => {
    const k = linkOf(l);
    return !k || exists(k);
  }).join(eol) + eol;
}

export function writeFileSafe(abs: string, b64: string) {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.sync-${process.pid}.tmp`;
  fs.writeFileSync(tmp, Buffer.from(b64, 'base64'));
  fs.renameSync(tmp, abs);
}

/** The folders that hold Claude Code's memory for each project, with the project's folder. */
export async function memoryDirs(index: ConvIndex): Promise<{ dir: string; cwd: string }[]> {
  const convs = await index.list();
  const cwdByDir = new Map<string, string>();
  for (const c of convs) if (c.kind === 'claude') cwdByDir.set(path.dirname(index.fileOf('claude', c.id) ?? ''), c.cwd);
  const out: { dir: string; cwd: string }[] = [];
  for (const d of await fsp.readdir(PROJECTS_DIR).catch(() => [] as string[])) {
    const dir = path.join(PROJECTS_DIR, d);
    const cwd = cwdByDir.get(dir);
    if (cwd && isDir(path.join(dir, 'memory'))) out.push({ dir: path.join(dir, 'memory'), cwd });
  }
  return out;
}

export const homeDir = () => os.homedir();

/**
 * Where an item from another computer goes in a list: in place of the same id, in place of the same item saved here
 * under another id (the examples every install starts with), or at the end (-1).
 * The same item twice is kept once, under the lower id on both computers. Taking it without keeping it (as before
 * 1.6.78) made each computer note the other one's copy as deleted here and send that deletion back, until both
 * computers had lost the item: 'later' leaves the item to the other computer, which takes this one's copy instead.
 */
export function keepOnce<T extends { id: string }>(list: T[], item: T, same: (x: T) => boolean): number | 'later' {
  const i = list.findIndex((x) => x.id === item.id);
  if (i >= 0) return i;
  const twin = list.findIndex((x) => same(x));
  if (twin < 0) return -1;
  return item.id < list[twin].id ? twin : 'later';
}
