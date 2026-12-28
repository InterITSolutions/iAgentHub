import { protocol } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

/** Media files the preview shows, by extension. */
export const MEDIA_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
};

export function mediaType(p: string): string | undefined {
  return MEDIA_TYPES[path.extname(p).slice(1).toLowerCase()];
}

/**
 * A path to another computer (\\server\share, //server) or a Windows device path (\\?\, \\.\).
 * Just looking at one makes Windows connect to that computer and offer the user's sign-in, so a
 * path from terminal text or a project is never opened, read or checked when it is one of these.
 */
export function isNetworkPath(p: string): boolean {
  return /^[\\/]{2}/.test(String(p ?? '').trim());
}

const SCHEME = 'hubmedia';

/** Must run before the app is ready. */
export function registerMediaScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }]);
}

/**
 * hubmedia://file/?p=<path> serves a local image, video or sound to the preview, with byte ranges so
 * videos can seek. Only media files are served, nothing else on the disk.
 */
export function handleMediaScheme() {
  protocol.handle(SCHEME, async (req) => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
    try {
      const raw = new URL(req.url).searchParams.get('p') || '';
      if (isNetworkPath(raw)) return new Response('Not served', { status: 403, headers });
      const f = path.resolve(raw);
      const type = mediaType(f);
      if (!type) return new Response('Not a media file', { status: 403, headers });
      const st = await fs.promises.stat(f);
      if (!st.isFile()) return new Response('Not found', { status: 404, headers });
      const size = st.size;
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
      if (range && size > 0) {
        let start = range[1] ? Number(range[1]) : NaN;
        let end = range[2] ? Number(range[2]) : size - 1;
        if (Number.isNaN(start)) {
          // "bytes=-500": the last 500 bytes.
          start = Math.max(0, size - end);
          end = size - 1;
        }
        end = Math.min(end, size - 1);
        if (start > end || start >= size) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
        const body = Readable.toWeb(fs.createReadStream(f, { start, end })) as unknown as ReadableStream;
        return new Response(body, {
          status: 206,
          headers: { ...headers, 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) },
        });
      }
      const body = Readable.toWeb(fs.createReadStream(f)) as unknown as ReadableStream;
      return new Response(body, { status: 200, headers: { ...headers, 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': String(size) } });
    } catch {
      return new Response('Not found', { status: 404, headers });
    }
  });
}

/**
 * Finds a file an agent named by a path that is not right from `dir` (for example relative to
 * another folder of the project): the file whose path ends the same way, else one with the same
 * name, newest first. Looks a few levels deep and gives up after a while.
 */
export async function locateFile(dir: string, names: string[]): Promise<string | null> {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  const low = process.platform === 'win32' || process.platform === 'darwin';
  const key = (p: string) => (low ? p.toLowerCase() : p);
  const tails = names.map((n) => key(norm(n))).filter(Boolean);
  const bases = new Set(tails.map((t) => t.split('/').pop()!));
  let byTail: { p: string; m: number } | null = null;
  let byName: { p: string; m: number } | null = null;
  let seen = 0;
  const started = Date.now();
  const walk = async (d: string, depth: number): Promise<void> => {
    if (byTail || depth > 7 || seen > 40000 || Date.now() - started > 4000) return;
    let items: fs.Dirent[];
    try {
      items = await fs.promises.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      if (byTail || ++seen > 40000) return;
      const p = path.join(d, it.name);
      if (it.isDirectory()) {
        if (!SKIP.has(it.name) && !it.name.startsWith('.') && !(depth === 0 && /^(AppData|Library)$/.test(it.name))) await walk(p, depth + 1);
      } else if (it.isFile() && bases.has(key(it.name))) {
        const k = key(norm(p));
        const m = (await fs.promises.stat(p).catch(() => null))?.mtimeMs ?? 0;
        if (tails.some((t) => k.endsWith('/' + t))) byTail = { p, m };
        else if (!byName || m > byName.m) byName = { p, m };
      }
    }
  };
  if (dir && tails.length && !isNetworkPath(dir)) await walk(path.resolve(dir), 0);
  return (byTail as { p: string } | null)?.p ?? (byName as { p: string } | null)?.p ?? null;
}

export const PASTE_DIR = path.join(os.tmpdir(), 'iAgentHub', 'pasted');

/**
 * Saves a pasted or dropped image (or other file without a path, e.g. from a browser) to a temporary
 * file, so its path can go to the agent, which attaches it. Files older than a week are removed.
 */
export async function saveForAgent(bytes: Uint8Array, name: string): Promise<string> {
  await fs.promises.mkdir(PASTE_DIR, { recursive: true });
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const safe = path.basename(name || 'image.png').replace(/[^\w.-]+/g, '-').slice(-80) || 'image.png';
  // Several are saved at once and may have the same name: 'wx' takes a name only when it is still free.
  for (let i = 1; ; i++) {
    const f = path.join(PASTE_DIR, i === 1 ? `${stamp}-${safe}` : `${stamp}-${i}-${safe}`);
    try {
      await fs.promises.writeFile(f, bytes, { flag: 'wx' });
      return f;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
}

export async function cleanPasted() {
  try {
    const week = Date.now() - 7 * 24 * 3600 * 1000;
    for (const n of await fs.promises.readdir(PASTE_DIR)) {
      const f = path.join(PASTE_DIR, n);
      const st = await fs.promises.stat(f).catch(() => null);
      if (st?.isFile() && st.mtimeMs < week) await fs.promises.rm(f, { force: true });
    }
  } catch {
    /* nothing pasted yet */
  }
}

export interface MediaFile {
  path: string;
  mtime: number;
  size: number;
}

const SKIP = new Set(['node_modules', '.git', '.hg', '.svn', '.venv', 'venv', '__pycache__', '.next', '.nuxt', '.cache', '.gradle', '.idea', 'target', 'bower_components', '.claude']);

/**
 * Images, videos and sounds in a folder (a few levels deep) changed since a time, newest first.
 * Agents often make them with a script, so they are not in the list of files the agent edited.
 */
export async function recentMedia(dir: string, since: number, limit = 40): Promise<MediaFile[]> {
  const found: MediaFile[] = [];
  let seen = 0;
  const walk = async (d: string, depth: number) => {
    if (depth > 5 || seen > 6000) return;
    let items: fs.Dirent[];
    try {
      items = await fs.promises.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      if (++seen > 6000) return;
      const p = path.join(d, it.name);
      if (it.isDirectory()) {
        if (!SKIP.has(it.name) && !it.name.startsWith('.')) await walk(p, depth + 1);
      } else if (it.isFile() && mediaType(it.name)) {
        try {
          const st = await fs.promises.stat(p);
          if (st.mtimeMs >= since) found.push({ path: p, mtime: st.mtimeMs, size: st.size });
        } catch {
          /* gone meanwhile */
        }
      }
    }
  };
  if (dir && !isNetworkPath(dir)) await walk(path.resolve(dir), 0);
  return found.sort((a, b) => b.mtime - a.mtime).slice(0, limit);
}
