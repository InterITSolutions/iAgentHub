import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import type { AgentKind, HistoryItem, SearchHit, UsageInfo } from '../shared/types';
import { scanLines } from './bigtext';
import { isBigModel, withCompact } from './compact';
import { PROJECTS_DIR } from './paths';
import { listCodexHistory, parseCodexLine, searchCodex } from './codex';
import { listGeminiHistory, parseGeminiLine, searchGemini } from './gemini';

export { PROJECTS_DIR };

export interface TranscriptInfo {
  cwd?: string;
  aiTitle?: string;
  customTitle?: string;
  firstPrompt?: string;
  lastPrompt?: string;
  summary?: string;
  lastAssistant?: string;
  gitBranch?: string;
  mtime: number;
}

const INTERESTING = ['"ai-title"', '"custom-title"', '"last-prompt"', '"away_summary"', '"user"', '"assistant"'];
const MAX_LINE = 4 * 1024 * 1024;

function textOf(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const b = block as { type?: string; text?: string };
    if (b.type === 'tool_result') return null;
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
  }
  return parts.join('\n');
}

function isHumanPrompt(obj: Record<string, unknown>, text: string): boolean {
  const origin = obj.origin as { kind?: string } | undefined;
  if (origin?.kind) return origin.kind === 'human';
  const t = text.trimStart();
  return !t.startsWith('<') && !t.startsWith('Caveat:');
}

function parseLine(line: string, info: TranscriptInfo, phase: 'head' | 'tail') {
  if (line.length < 10 || line.length > MAX_LINE) return;
  if (line.startsWith('{"type":"api-request')) return;
  if (!INTERESTING.some((k) => line.includes(k))) return;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line);
  } catch {
    return;
  }
  const type = obj.type;
  if (typeof obj.cwd === 'string' && !info.cwd) info.cwd = obj.cwd;
  if (typeof obj.gitBranch === 'string' && obj.gitBranch) info.gitBranch = obj.gitBranch;

  if (type === 'ai-title' && typeof obj.aiTitle === 'string') info.aiTitle = obj.aiTitle;
  else if (type === 'custom-title') {
    const t = obj.customTitle ?? obj.title;
    if (typeof t === 'string') info.customTitle = t;
  } else if (type === 'last-prompt' && typeof obj.lastPrompt === 'string') info.lastPrompt = obj.lastPrompt;
  else if (type === 'system' && obj.subtype === 'away_summary' && typeof obj.content === 'string') info.summary = obj.content;
  else if ((type === 'user' || type === 'assistant') && !obj.isSidechain && !obj.isMeta) {
    const msg = obj.message as { role?: string; content?: unknown } | undefined;
    if (!msg) return;
    const text = textOf(msg.content)?.trim();
    if (!text) return;
    if (msg.role === 'user' && isHumanPrompt(obj, text)) {
      if (!info.firstPrompt && phase === 'head') info.firstPrompt = text;
      info.lastPrompt = text;
    } else if (msg.role === 'assistant') {
      info.lastAssistant = text;
    }
  }
}

async function readRange(fh: fs.FileHandle, pos: number, len: number): Promise<string> {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, pos);
  return buf.subarray(0, bytesRead).toString('utf8');
}

/** Reads the start and the end of a transcript and pulls out title, prompts and summaries. */
export async function readTranscriptInfo(
  file: string,
  opts: { head?: number; tail?: number } = {},
): Promise<TranscriptInfo | null> {
  const headMax = opts.head ?? 128 * 1024;
  const tailMax = opts.tail ?? 768 * 1024;
  let fh: fs.FileHandle | undefined;
  try {
    fh = await fs.open(file, 'r');
    const st = await fh.stat();
    const size = st.size;
    const info: TranscriptInfo = { mtime: st.mtimeMs };
    const headLen = Math.min(size, headMax);
    const head = await readRange(fh, 0, headLen);
    const headLines = head.split('\n');
    if (headLen < size) headLines.pop();
    for (const l of headLines) parseLine(l, info, 'head');
    const tailStart = Math.max(headLen, size - tailMax);
    if (tailStart < size) {
      const tailLines = (await readRange(fh, tailStart, size - tailStart)).split('\n');
      tailLines.shift();
      for (const l of tailLines) parseLine(l, info, 'tail');
    }
    return info;
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

export function findTranscript(sessionId: string): string | undefined {
  try {
    for (const dir of fsSync.readdirSync(PROJECTS_DIR)) {
      const f = path.join(PROJECTS_DIR, dir, `${sessionId}.jsonl`);
      if (fsSync.existsSync(f)) return f;
    }
  } catch {
    /* no projects folder yet */
  }
  return undefined;
}

let historyCache: { at: number; items: HistoryItem[] } | null = null;
export function clearHistoryCache() {
  historyCache = null;
}

/** All transcript files, newest first. */
async function listTranscriptFiles(): Promise<{ file: string; mtime: number; size: number }[]> {
  const files: { file: string; mtime: number; size: number }[] = [];
  let dirs: string[] = [];
  try {
    dirs = await fs.readdir(PROJECTS_DIR);
  } catch {
    return [];
  }
  for (const d of dirs) {
    const dir = path.join(PROJECTS_DIR, d);
    let names: string[];
    try {
      names = await fs.readdir(dir);
    } catch {
      continue;
    }
    for (const n of names) {
      if (!n.endsWith('.jsonl')) continue;
      try {
        const st = await fs.stat(path.join(dir, n));
        if (st.isFile() && st.size > 0) files.push({ file: path.join(dir, n), mtime: st.mtimeMs, size: st.size });
      } catch {
        /* skip */
      }
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  return files;
}

const CODEX_HISTORY_MAX = 1000;

/** Reads the start of every Codex conversation once, so Past conversations opens quickly later. */
export function warmCodexHistory() {
  void listCodexHistory(CODEX_HISTORY_MAX).catch(() => {});
}

/** Recent Claude Code conversations from ~/.claude/projects, newest first. */
export async function listHistory(limit = 80): Promise<HistoryItem[]> {
  if (historyCache && Date.now() - historyCache.at < 15_000) return historyCache.items;
  const files: { file: string; mtime: number }[] = [];
  let dirs: string[] = [];
  try {
    dirs = await fs.readdir(PROJECTS_DIR);
  } catch {
    // No Claude conversations yet: Codex and Gemini ones are still listed below.
  }
  for (const d of dirs) {
    const dir = path.join(PROJECTS_DIR, d);
    let names: string[];
    try {
      names = await fs.readdir(dir);
    } catch {
      continue;
    }
    for (const n of names) {
      if (!n.endsWith('.jsonl')) continue;
      try {
        const st = await fs.stat(path.join(dir, n));
        if (st.isFile() && st.size > 0) files.push({ file: path.join(dir, n), mtime: st.mtimeMs });
      } catch {
        /* skip */
      }
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  const picked = files.slice(0, limit * 2);
  const out: HistoryItem[] = [];
  const queue = [...picked];
  const results = new Map<string, HistoryItem>();
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        const info = await readTranscriptInfo(f.file, { tail: 384 * 1024 });
        if (!info || !info.cwd || !(info.firstPrompt || info.aiTitle)) continue;
        results.set(f.file, {
          sessionId: path.basename(f.file, '.jsonl'),
          cwd: info.cwd,
          title: info.customTitle || info.aiTitle,
          firstPrompt: info.firstPrompt,
          lastPrompt: info.lastPrompt,
          summary: info.summary,
          mtime: f.mtime,
        });
      }
    }),
  );
  for (const f of picked) {
    const r = results.get(f.file);
    if (r) out.push({ ...r, agent: 'claude' });
    if (out.length >= limit) break;
  }
  // Codex conversations join the same list, newest first: all of them, also the old ones Codex packed.
  const codex = await listCodexHistory(CODEX_HISTORY_MAX).catch(() => [] as HistoryItem[]);
  // Gemini's (Antigravity CLI) too.
  const gemini = await listGeminiHistory(300).catch((e) => {
    console.error('[history] gemini', e);
    return [] as HistoryItem[];
  });
  const all = [...out, ...codex, ...gemini].sort((a, b) => b.mtime - a.mtime);
  historyCache = { at: Date.now(), items: all };
  return all;
}

// ---------- token use ----------

const CHUNK = 4 * 1024 * 1024;

/** Reads a transcript incrementally and adds up the token use of each answer. */
export class UsageTracker {
  private pos = 0;
  private carry: Buffer = Buffer.alloc(0);
  private lastId = '';
  private lastIn = 0;
  private lastOut = 0;
  /** Context window as Claude Code reported it for this conversation. */
  size = 0;
  info: UsageInfo = { context: 0, contextMax: 200_000, totalIn: 0, totalOut: 0 };

  constructor(public readonly file: string) {}

  /** Returns true when the numbers changed. */
  async update(): Promise<boolean> {
    let fh: fs.FileHandle | undefined;
    const before = JSON.stringify(this.info);
    try {
      fh = await fs.open(this.file, 'r');
      const { size } = await fh.stat();
      if (size < this.pos) {
        this.pos = 0;
        this.carry = Buffer.alloc(0);
        this.lastId = '';
        this.info = { context: 0, contextMax: 200_000, totalIn: 0, totalOut: 0 };
      }
      while (this.pos < size) {
        const len = Math.min(CHUNK, size - this.pos);
        const buf = Buffer.alloc(len);
        const { bytesRead } = await fh.read(buf, 0, len, this.pos);
        if (!bytesRead) break;
        this.pos += bytesRead;
        const all = this.carry.length ? Buffer.concat([this.carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
        const nl = all.lastIndexOf(10);
        if (nl === -1) {
          this.carry = Buffer.from(all);
          continue;
        }
        this.carry = Buffer.from(all.subarray(nl + 1));
        for (const line of all.subarray(0, nl).toString('utf8').split('\n')) this.line(line);
      }
    } catch {
      return false;
    } finally {
      await fh?.close().catch(() => {});
    }
    return JSON.stringify(this.info) !== before;
  }

  private line(line: string) {
    if (line.length > MAX_LINE || !line.includes('"usage"') || !line.includes('"assistant"')) return;
    let obj: { type?: string; isSidechain?: boolean; message?: { id?: string; model?: string; usage?: Record<string, number> } };
    try {
      obj = JSON.parse(line);
    } catch {
      return;
    }
    const msg = obj.message;
    const u = msg?.usage;
    if (obj.type !== 'assistant' || !u || msg?.model === '<synthetic>') return;
    const input = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    const output = u.output_tokens || 0;
    // One answer is written as several lines with the same message id; count it once.
    if (msg?.id && msg.id === this.lastId) {
      this.info.totalIn -= this.lastIn;
      this.info.totalOut -= this.lastOut;
    }
    this.info.totalIn += input;
    this.info.totalOut += output;
    this.lastId = msg?.id ?? '';
    this.lastIn = input;
    this.lastOut = output;
    if (!obj.isSidechain) {
      this.info.context = input + output;
      if (msg?.model) this.info.model = msg.model;
      const big = isBigModel(this.info.model) || this.info.context > 200_000;
      this.info = withCompact({ ...this.info, contextMax: this.size || (big ? 1_000_000 : 200_000) });
    }
  }
}

// ---------- full-text search ----------

let searchGen = 0;

function snippetAround(text: string, lower: string, term: string): string {
  const i = lower.indexOf(term);
  const start = Math.max(0, i - 70);
  const end = Math.min(text.length, i + term.length + 110);
  const s = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return (start > 0 ? '…' : '') + s + (end < text.length ? '…' : '');
}

/** What the user or Claude said in this line of a conversation file. */
function saidIn(line: string): string | null {
  if (line.length < 10 || line.length > MAX_LINE) return null;
  if (!line.includes('"user"') && !line.includes('"assistant"')) return null;
  try {
    const obj = JSON.parse(line) as Record<string, unknown>;
    if ((obj.type !== 'user' && obj.type !== 'assistant') || obj.isMeta) return null;
    return textOf((obj.message as { content?: unknown } | undefined)?.content);
  } catch {
    return null;
  }
}

/** The folder noted in this line of a conversation file; inside a message its quotes would be escaped. */
function cwdIn(line: string): string {
  const m = /"cwd":("(?:[^"\\]|\\.)*")/.exec(line.slice(0, 20_000)) ?? /"cwd":("(?:[^"\\]|\\.)*")/.exec(line.slice(-20_000));
  try {
    return m ? (JSON.parse(m[1]) as string) : '';
  } catch {
    return '';
  }
}

let instanceSearchGen = 0;

/** Searches the conversations of the instances in the sidebar: which ones hold every word, with a piece of text around it. A newer search cancels an older one. */
export async function searchInstanceFiles(items: { id: string; file: string; agent: AgentKind }[], query: string): Promise<{ id: string; snippet: string }[]> {
  const gen = ++instanceSearchGen;
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const out: { id: string; snippet: string }[] = [];
  const queue = [...items];
  await Promise.all(
    Array.from({ length: 2 }, async () => {
      for (let it = queue.shift(); it; it = queue.shift()) {
        if (gen !== instanceSearchGen) return;
        // A packed Codex conversation (opened, not continued yet) is not searched as text.
        if (it.file.toLowerCase().endsWith('.zst')) continue;
        const agent = it.agent;
        let snippet = '';
        let snippetHasAll = false;
        const all = await scanLines(it.file, terms, () => gen === instanceSearchGen, (line) => {
          let text: string | null | undefined = null;
          if (agent === 'codex') {
            const e = parseCodexLine(line);
            if (e && (e.kind === 'prompt' || e.kind === 'answer')) text = e.text;
          } else if (agent === 'gemini') {
            const e = parseGeminiLine(line);
            if (e && (e.kind === 'user' || e.kind === 'answer')) text = e.text;
          } else text = saidIn(line);
          text = text?.trim();
          if (!text) return;
          const lt = text.toLowerCase();
          const term = terms.find((t) => lt.includes(t));
          if (!term) return;
          const hasAll = terms.every((t) => lt.includes(t));
          if (!snippet || (hasAll && !snippetHasAll)) {
            snippet = snippetAround(text, lt, term);
            snippetHasAll = hasAll;
          }
          return hasAll;
        }).catch(() => false);
        // Only what was said counts: a word that is just in a tool's output or a file is not a hit.
        if (snippet && (all || snippetHasAll)) out.push({ id: it.id, snippet });
      }
    }),
  );
  return gen === instanceSearchGen ? out : [];
}

/** How often the words are in what was said, with a piece of text around them, best one that holds every word. */
export async function findIn(file: string, terms: string[], wanted: () => boolean, said: (line: string) => string | null | undefined): Promise<{ matches: number; snippet: string } | null> {
  let matches = 0;
  let snippet = '';
  let snippetHasAll = false;
  const all = await scanLines(file, terms, wanted, (line) => {
    const text = said(line)?.trim();
    if (!text) return;
    const lt = text.toLowerCase();
    const term = terms.find((t) => lt.includes(t));
    if (!term) return;
    matches++;
    const hasAll = terms.every((t) => lt.includes(t));
    if (!snippet || (hasAll && !snippetHasAll)) {
      snippet = snippetAround(text, lt, term);
      snippetHasAll = hasAll;
    }
  }).catch(() => false);
  return matches && (all || snippetHasAll) ? { matches, snippet } : null;
}
export type FindIn = typeof findIn;

/** Searches the text of every saved conversation. A newer search cancels an older one. */
export async function searchTranscripts(query: string, limit = 40): Promise<SearchHit[]> {
  const gen = ++searchGen;
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const files = await listTranscriptFiles();
  const hits: SearchHit[] = [];
  const queue = [...files];
  await Promise.all(
    Array.from({ length: 2 }, async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        if (gen !== searchGen || hits.length >= limit) return;
        let cwd = '';
        const found = await findIn(f.file, terms, () => gen === searchGen, (line) => {
          cwd ||= cwdIn(line);
          return saidIn(line);
        });
        if (!found) continue;
        const info = await readTranscriptInfo(f.file, { tail: 256 * 1024 });
        hits.push({
          agent: 'claude',
          sessionId: path.basename(f.file, '.jsonl'),
          cwd: info?.cwd || cwd,
          title: info?.customTitle || info?.aiTitle || (info?.firstPrompt ? info.firstPrompt.split('\n')[0].slice(0, 90) : undefined),
          ...found,
          mtime: f.mtime,
        });
      }
    }),
  );
  if (gen !== searchGen) return [];
  const codex = await searchCodex(terms, limit, () => gen === searchGen, findIn).catch(() => [] as SearchHit[]);
  const gemini = await searchGemini(terms, limit, () => gen === searchGen, findIn).catch(() => [] as SearchHit[]);
  if (gen !== searchGen) return [];
  return [...hits, ...codex, ...gemini].sort((a, b) => b.mtime - a.mtime).slice(0, limit);
}
