import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isNetworkPath, mediaType } from '../media';

export const MAX_UPLOAD = 200 * 1024 * 1024;
const WEEK = 7 * 24 * 3600 * 1000;
const MAX_FOLDERS = 2000;

export class FileError extends Error {
  constructor(message: string, readonly status: 400 | 401 | 403 | 404 | 408 | 413) {
    super(message);
  }
}

/** A picture can be an SVG, which is a document with scripts when it is opened by itself: it gets no rights at all. */
const FILE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox; frame-ancestors 'none'";

/** The part of a file a Range header asks for; null: it can not be given; undefined: the whole file. */
export function rangeOf(header: string | undefined, size: number): { start: number; end: number } | null | undefined {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!m || (!m[1] && !m[2]) || !size) return undefined;
  let start = m[1] ? Number(m[1]) : NaN;
  let end = m[2] ? Number(m[2]) : size - 1;
  if (Number.isNaN(start)) {
    // "bytes=-500": the last 500 bytes.
    if (!end) return null;
    start = Math.max(0, size - end);
    end = size - 1;
  }
  end = Math.min(end, size - 1);
  return start > end || start >= size ? null : { start, end };
}

/** Shows a picture, a video or a sound, with the same checks as media.ts. Nothing else on the disk is given out. */
export async function serveMedia(req: IncomingMessage, res: ServerResponse, raw: string): Promise<void> {
  if (!raw || raw.includes('\0') || isNetworkPath(raw) || !path.isAbsolute(raw)) throw new FileError('Not served', 403);
  const f = path.resolve(raw);
  const type = mediaType(f);
  if (!type) throw new FileError('Not a media file', 403);
  let file: fs.promises.FileHandle;
  try {
    // Without waiting: opening a pipe with the name of a picture would hang for ever.
    file = await fs.promises.open(f, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  } catch {
    throw new FileError('Not found', 404);
  }
  try {
    const st = await file.stat();
    if (!st.isFile()) throw new FileError('Not found', 404);
    res.setHeader('Content-Type', type);
    res.setHeader('Content-Security-Policy', FILE_CSP);
    // Pictures and players in the page do not mind; opened by itself it is saved, not shown as a page.
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(Buffer.from(path.basename(f)).toString()).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}`);
    res.setHeader('Accept-Ranges', 'bytes');
    const part = rangeOf(req.headers.range, st.size);
    if (part === null) {
      res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }).end();
      return;
    }
    const { start, end } = part ?? { start: 0, end: st.size - 1 };
    res.setHeader('Content-Length', end - start + 1);
    if (part) res.setHeader('Content-Range', `bytes ${start}-${end}/${st.size}`);
    res.writeHead(part ? 206 : 200);
    if (req.method === 'HEAD' || !st.size) {
      res.end();
      return;
    }
    await pipeline(file.createReadStream({ start, end, autoClose: false }), res);
  } finally {
    await file.close().catch(() => {});
  }
}

/** Only the end of the name, without what an agent, a shell or a folder could take for something else. */
const safeName = (name: string) => path.basename(name.replace(/\\/g, '/')).replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '').slice(-80) || 'file';

/** Streams a file from the browser to `dir` under a name nobody can guess, and gives its path. `still`: may this browser still do that? */
export async function saveUpload(req: IncomingMessage, dir: string, name: string, still: () => boolean): Promise<string> {
  if (Number(req.headers['content-length']) > MAX_UPLOAD) throw new FileError('This file is larger than 200 MB.', 413);
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  const f = path.join(dir, `${randomBytes(16).toString('hex')}-${safeName(name)}`);
  let size = 0;
  const count = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      done(size > MAX_UPLOAD ? new FileError('This file is larger than 200 MB.', 413) : null, chunk);
    },
  });
  // The connection must stay open for the answer, so the request is cut off by the server, not by the pipeline.
  const quiet = setTimeout(() => count.destroy(new FileError('The upload stopped.', 408)), 60_000);
  const alive = () => quiet.refresh();
  req.on('data', alive);
  const gone = () => { if (!req.complete) count.destroy(new FileError('The upload stopped.', 400)); };
  req.once('close', gone);
  try {
    req.pipe(count);
    await pipeline(count, fs.createWriteStream(f, { flags: 'wx', mode: 0o600 }));
    if (!still()) throw new FileError('Sign in again.', 401);
    return f;
  } catch (e) {
    req.unpipe(count);
    await fs.promises.rm(f, { force: true }).catch(() => {});
    throw e;
  } finally {
    clearTimeout(quiet);
    req.off('data', alive);
    req.off('close', gone);
  }
}

/** Uploads older than a week are removed, like pasted files on the desktop. Only files with a name made here. */
export async function cleanUploads(dir: string, now = Date.now()): Promise<void> {
  for (const n of await fs.promises.readdir(dir).catch(() => [] as string[])) {
    if (!/^[0-9a-f]{32}-/.test(n)) continue;
    const f = path.join(dir, n);
    const st = await fs.promises.lstat(f).catch(() => null);
    if (st?.isFile() && st.mtimeMs < now - WEEK) await fs.promises.rm(f, { force: true }).catch(() => {});
  }
}

export interface FolderList {
  path: string;
  /** Missing at the top. */
  parent?: string;
  folders: string[];
}

/** For choosing a folder in the browser: the names of the folders in it, never of files. Without a path: the home folder. */
export async function listFolders(from?: unknown): Promise<FolderList> {
  const raw = typeof from === 'string' && from.trim() ? from.trim() : os.homedir();
  if (raw.includes('\0') || isNetworkPath(raw) || !path.isAbsolute(raw)) throw new Error('Give the whole path of a folder on the server.');
  const dir = path.resolve(raw);
  let items: fs.Dirent[];
  try {
    items = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    throw new Error('This folder can not be opened.');
  }
  const folders: string[] = [];
  for (const it of items) {
    if (it.name.startsWith('.')) continue;
    const link = it.isSymbolicLink() && (await fs.promises.stat(path.join(dir, it.name)).catch(() => null))?.isDirectory();
    if (it.isDirectory() || link) folders.push(it.name);
    if (folders.length >= MAX_FOLDERS) break;
  }
  const parent = path.dirname(dir);
  return { path: dir, ...(parent !== dir ? { parent } : {}), folders: folders.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) };
}
