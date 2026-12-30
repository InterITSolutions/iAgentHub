import { randomUUID } from 'node:crypto';
import { open, opendir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { localDay, moveDay, eventTime } from '../shared/activityDate';
import type { AgentKind, StatsProgress, StatsRow, TokenCounts } from '../shared/types';
import { objectRecord, readJsonLines, type JsonRecord } from './jsonl';

interface Source {
  agent: AgentKind;
  root: string;
}

interface ScanOptions {
  sources: Source[];
  cache: string;
  now?: number;
}

interface Usage {
  at: number;
  tokens: TokenCounts;
}

interface CodexTotal extends TokenCounts {
  total: number;
}

interface FileUsage {
  size: number;
  mtime: number;
  identity: string;
  offset: number;
  anchor: string;
  unterminated: boolean;
  cwd?: string;
  messages: Record<string, Usage>;
  days: Record<string, TokenCounts>;
  total?: CodexTotal;
}

const VERSION = 1;
const counters = ['input', 'cacheRead', 'cacheWrite', 'output'] as const;
const empty = (): TokenCounts => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });

function add(target: TokenCounts, use: TokenCounts) {
  for (const key of counters) target[key] += use[key];
}

function number(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function claudeUsage(record: JsonRecord): { id?: string; usage: Usage } | undefined {
  const message = objectRecord(record.message);
  const raw = objectRecord(message?.usage);
  const at = eventTime(record.timestamp);
  if (!raw || message?.model === '<synthetic>' || at === undefined) return;
  return {
    id: typeof message?.id === 'string' && message.id ? message.id : undefined,
    usage: {
      at,
      tokens: {
        input: number(raw.input_tokens),
        cacheRead: number(raw.cache_read_input_tokens),
        cacheWrite: number(raw.cache_creation_input_tokens),
        output: number(raw.output_tokens),
      },
    },
  };
}

function codexUsage(record: JsonRecord, file: FileUsage) {
  const payload = objectRecord(record.payload);
  if (payload?.type !== 'token_count') return;
  const raw = objectRecord(objectRecord(payload.info)?.total_token_usage);
  if (!raw) return;
  const input = number(raw.input_tokens);
  const cacheRead = Math.min(input, number(raw.cached_input_tokens ?? raw.cache_read_input_tokens));
  const output = number(raw.output_tokens);
  const current: CodexTotal = {
    input: input - cacheRead,
    cacheRead,
    cacheWrite: number(raw.cache_write_input_tokens ?? raw.cache_creation_input_tokens),
    output,
    total: number(raw.total_tokens ?? input + output),
  };
  const previous = file.total;
  file.total = current;
  const at = eventTime(record.timestamp);
  if (at === undefined) return;
  if (previous && current.total >= previous.total) {
    const rawInputDelta = input - previous.input - previous.cacheRead;
    const cacheDelta = cacheRead - previous.cacheRead;
    const delta = {
      input: Math.max(0, rawInputDelta - cacheDelta),
      cacheRead: Math.max(0, cacheDelta),
      cacheWrite: Math.max(0, current.cacheWrite - previous.cacheWrite),
      output: Math.max(0, current.output - previous.output),
    };
    add(file.days[localDay(new Date(at))] ??= empty(), delta);
  } else {
    add(file.days[localDay(new Date(at))] ??= empty(), current);
  }
}

async function* transcriptFiles(dir: string): AsyncGenerator<string> {
  const entries = await opendir(dir).catch(() => undefined);
  if (!entries) return;
  for await (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* transcriptFiles(file);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) yield file;
  }
}

async function anchor(file: FileHandle, offset: number): Promise<string> {
  const bytes = Buffer.alloc(Math.min(offset, 256));
  if (!bytes.length) return '';
  const { bytesRead } = await file.read(bytes, 0, bytes.length, offset - bytes.length);
  return bytes.subarray(0, bytesRead).toString('base64');
}

async function readFileUsage(filename: string, agent: AgentKind, saved?: FileUsage): Promise<FileUsage | undefined> {
  const meta = await stat(filename);
  const identity = `${meta.dev}:${meta.ino}:${meta.birthtimeMs}`;
  if (saved && saved.identity === identity && saved.mtime === meta.mtimeMs && saved.size === meta.size) return saved;
  const handle = await open(filename, 'r');
  try {
    const append = saved && saved.identity === identity && !saved.unterminated
      && saved.size < meta.size && saved.anchor === await anchor(handle, saved.offset);
    const file: FileUsage = append ? saved : {
      size: 0, mtime: 0, identity, offset: 0, anchor: '', unterminated: false,
      messages: Object.create(null) as Record<string, Usage>,
      days: Object.create(null) as Record<string, TokenCounts>,
    };
    const scanned = await readJsonLines(handle, file.offset, meta.size, (record) => {
      const cwd = agent === 'claude'
        ? record.cwd
        : (record.type === 'session_meta' || record.type === 'turn_context') && objectRecord(record.payload)?.cwd;
      if (!file.cwd && typeof cwd === 'string' && cwd) file.cwd = cwd;
      if (agent === 'codex' && record.type === 'event_msg') codexUsage(record, file);
      if (agent !== 'claude' || record.type !== 'assistant') return;
      const event = claudeUsage(record);
      if (!event) return;
      // Prefix the ID so arbitrary transcript values cannot name object properties.
      if (event.id) {
        const key = `id:${event.id}`;
        if (!file.messages[key] || event.usage.at >= file.messages[key].at) file.messages[key] = event.usage;
      } else {
        add(file.days[localDay(new Date(event.usage.at))] ??= empty(), event.usage.tokens);
      }
    });
    file.anchor = await anchor(handle, scanned.offset);
    Object.assign(file, scanned, { size: meta.size, mtime: meta.mtimeMs });
    return file;
  } finally {
    await handle.close();
  }
}

function tokenRecord(value: unknown): value is TokenCounts {
  const tokens = objectRecord(value);
  return !!tokens && counters.every((key) => tokens[key] === number(tokens[key]));
}

function validCache(value: unknown): value is FileUsage {
  const file = objectRecord(value);
  const messages = objectRecord(file?.messages);
  const days = objectRecord(file?.days);
  return !!file && !!messages && !!days
    && typeof file.identity === 'string' && typeof file.anchor === 'string' && typeof file.unterminated === 'boolean'
    && Number.isSafeInteger(file.size) && Number.isSafeInteger(file.offset) && Number.isFinite(file.mtime)
    && Number(file.offset) >= 0 && Number(file.offset) <= Number(file.size)
    && (file.cwd === undefined || typeof file.cwd === 'string')
    && (file.total === undefined || (tokenRecord(file.total) && typeof objectRecord(file.total)?.total === 'number'))
    && Object.values(days).every(tokenRecord)
    && Object.values(messages).every((item) => {
      const usage = objectRecord(item);
      return typeof usage?.at === 'number' && eventTime(usage.at) !== undefined && tokenRecord(usage.tokens);
    });
}

async function loadCache(file: string, zone: string) {
  try {
    const cache = JSON.parse(await readFile(file, 'utf8'));
    if (cache.version === VERSION && cache.zone === zone) return objectRecord(cache.files) ?? {};
  } catch {
    // Missing or unreadable cache. Rebuild it from the transcripts.
  }
  return {};
}

async function saveCache(file: string, data: unknown) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(data), 'utf8');
    await rename(tmp, file);
  } catch {
    // The scan is still usable if the cache cannot be saved.
  } finally {
    await rm(tmp, { force: true }).catch(() => undefined);
  }
}

export async function scanStats(options: ScanOptions, progress: (value: StatsProgress) => void = () => {}): Promise<StatsRow[]> {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const previous = await loadCache(options.cache, zone);
  const files: Record<string, FileUsage> = Object.create(null);
  const found: { filename: string; agent: AgentKind }[] = [];
  for (const { agent, root } of options.sources) {
    for await (const filename of transcriptFiles(root)) found.push({ filename, agent });
  }
  found.sort((a, b) => a.filename.localeCompare(b.filename));
  progress({ scanned: 0, total: found.length });
  const now = new Date(options.now ?? Date.now());
  const lastDay = localDay(now);
  const firstDay = localDay(moveDay(now, -29));
  const rows = new Map<string, StatsRow>();
  const latest = new Map<string, { usage: Usage; cwd: string; mtime: number }>();
  function count(cwd: string, agent: AgentKind, day: string, tokens: TokenCounts) {
    if (day < firstDay || day > lastDay || !counters.some((key) => tokens[key])) return;
    const key = JSON.stringify([cwd, agent, day]);
    let row = rows.get(key);
    if (!row) {
      row = { cwd, agent, day, ...empty() };
      rows.set(key, row);
    }
    add(row, tokens);
  }
  for (const [index, { filename, agent }] of found.entries()) {
    const key = `${agent}:${filename}`;
    const cached = previous[key];
    const file = await readFileUsage(filename, agent, validCache(cached) ? cached : undefined).catch(() => undefined);
    if (file) {
      files[key] = file;
      if (file.cwd) {
        for (const [day, tokens] of Object.entries(file.days)) count(file.cwd, agent, day, tokens);
        for (const [id, usage] of Object.entries(file.messages)) {
          const known = latest.get(id);
          if (!known || usage.at > known.usage.at || (usage.at === known.usage.at && file.mtime >= known.mtime)) {
            latest.set(id, { usage, cwd: file.cwd, mtime: file.mtime });
          }
        }
      }
    }
    if ((index + 1) % 10 === 0 || index + 1 === found.length) progress({ scanned: index + 1, total: found.length });
  }
  for (const { usage, cwd } of latest.values()) count(cwd, 'claude', localDay(new Date(usage.at)), usage.tokens);
  await saveCache(options.cache, { version: VERSION, zone, files });
  return [...rows.values()];
}

type WorkerMessage = { progress: StatsProgress } | { rows: StatsRow[] } | { error: string };

export function registerStats(
  register: (channel: string, handler: (event: Electron.IpcMainInvokeEvent) => Promise<StatsRow[]>) => void,
  options: () => ScanOptions,
  /** In the background part no window called: every window and browser hears how far it is. */
  broadcast: (channel: string, progress: StatsProgress) => void,
) {
  type Sender = Pick<Electron.WebContents, 'send' | 'isDestroyed'>;
  const everybody: Sender = { isDestroyed: () => false, send: (channel, progress) => broadcast(channel, progress as StatsProgress) };
  const pending = new Map<string, { promise: Promise<StatsRow[]>; senders: Set<Sender>; progress?: StatsProgress }>();
  register('hub:statistics', (event) => {
    const settings = options();
    const sender: Sender = event?.sender ?? everybody;
    const existing = pending.get(settings.cache);
    if (existing) {
      existing.senders.add(sender);
      if (existing.progress) sender.send('hub:statisticsProgress', existing.progress);
      return existing.promise;
    }
    const senders = new Set<Sender>([sender]);
    const promise = new Promise<StatsRow[]>((resolve, reject) => {
      const worker = new Worker(path.join(__dirname, 'stats.js'), { workerData: settings });
      worker.on('message', (message: WorkerMessage) => {
        if ('rows' in message) resolve(message.rows);
        else if ('error' in message) reject(new Error(message.error));
        else {
          const scan = pending.get(settings.cache);
          if (scan) scan.progress = message.progress;
          for (const sender of senders) {
            if (!sender.isDestroyed()) sender.send('hub:statisticsProgress', message.progress);
          }
        }
      });
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('Statistics stopped before the scan finished.')));
    }).finally(() => pending.delete(settings.cache));
    pending.set(settings.cache, { promise, senders });
    return promise;
  });
}

if (!isMainThread && parentPort) {
  const port = parentPort;
  void scanStats(workerData as ScanOptions, (progress) => port.postMessage({ progress } satisfies WorkerMessage))
    .then((rows) => port.postMessage({ rows } satisfies WorkerMessage))
    .catch(() => port.postMessage({ error: 'Could not read conversation statistics.' } satisfies WorkerMessage));
}
