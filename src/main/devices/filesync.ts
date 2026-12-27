import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { isDir, isWinPath, safeJoin, sha } from './syncdata';

/**
 * The files of a project folder, kept the same on two paired computers (Settings → Devices → Sync files).
 *
 * Each computer notes for every file its content hash and when it changed here. When they sync, each one asks
 * the other for its list and takes what is newer there: new and changed files come over in pieces, a file
 * removed there is removed here. Nothing is ever just overwritten or deleted: the version that was here goes
 * to the sync trash first. Build folders and Git's own folder are left out; projects with Git are better
 * kept the same with Git.
 */

export interface FState {
  /** Content hash; '' when deleted. */
  h: string;
  /** When it changed on the computer that changed it last. */
  s: number;
  d?: boolean;
  /** Size and modification time here, to see without reading it that a file did not change. */
  z: number;
  m: number;
}

export interface FolderState {
  peerId: string;
  local: string;
  remote: string;
  files: Record<string, FState>;
  count: number;
  bytes: number;
  /** Folders the user chose to keep the same although a build makes them (dist/packages), as paths in the folder. The same on both computers. */
  also?: string[];
  lastSync?: number;
  lastResult?: string;
  lastError?: string;
}

export const FILE_CHUNK = 8 * 1024 * 1024;
const MAX_FILES = 50_000;
const MAX_BYTES = 20 * 1024 * 1024 * 1024;
const MAX_DEPTH = 40;
/** Deleted files are remembered this long, so a computer that was away for a while still hears of it. */
const KEEP_DELETED = 120 * 24 * 3600_000;

/** Folders that are made again by a build or an install, or belong to Git: never synced. */
export const SKIP_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.parcel-cache',
  '.gradle',
  '__pycache__',
  '.venv',
  'venv',
  '.pytest_cache',
  '.mypy_cache',
  'dist',
  'release',
]);
/**
 * Of those, the ones that in some projects hold finished work and not only what a build makes again (packages, patches).
 * They stay left out until the user chooses them, or a folder in them (Settings → Devices).
 */
const CHOOSABLE = new Set(['dist', 'release']);
const MAX_ALSO = 50;
const SKIP_FILE = /^(\.DS_Store|Thumbs\.db|desktop\.ini)$|^~\$|^\.~lock\.|\.tmp$|\.iagenthub-part$/i;
export const PART = '.iagenthub-part';

/** A folder name as Windows reads it: dots and spaces at the end do not count (".git." is ".git"). */
const bare = (p: string) => p.toLowerCase().replace(/[. ]+$/, '');

/** Whether a folder in the project is left out: one of its names is, and the user did not choose it. */
function leftOut(dirs: string[], also: string[]): boolean {
  const names = dirs.map(bare);
  const skip = names.filter((p) => SKIP_DIRS.has(p));
  if (!skip.length) return false;
  if (skip.some((p) => !CHOOSABLE.has(p))) return true;
  const at = names.join('/');
  return !also.some((a) => within(at, bare(a)));
}
const within = (at: string, folder: string) => at === folder || at.startsWith(`${folder}/`);

export function skipped(rel: string, also: string[] = []): boolean {
  const parts = rel.split('/');
  const name = parts[parts.length - 1];
  return SKIP_FILE.test(name) || VCS.has(bare(name)) || leftOut(parts.slice(0, -1), also);
}

/** The chosen folders as they are kept: only paths in the project with a dist or release folder in them, none twice. */
export function cleanAlso(list: unknown): string[] {
  const out: string[] = [];
  for (const x of Array.isArray(list) ? list.slice(0, 500) : []) {
    if (typeof x !== 'string' || !x || x.length > 500) continue;
    const parts = x.split('/');
    if (parts.some((p) => !p || p === '.' || p === '..' || p.includes('\\') || UNSAFE_SEGMENT.test(p) || (SKIP_DIRS.has(bare(p)) && !CHOOSABLE.has(bare(p))))) continue;
    if (parts.some((p) => CHOOSABLE.has(bare(p)))) out.push(x);
  }
  const low = out.map(bare);
  return out.filter((x, i) => !low.some((o, k) => k !== i && within(low[i], o) && (o !== low[i] || k < i))).slice(0, MAX_ALSO);
}

/**
 * A name that Windows could read as another one: dots or spaces at the end, a short 8.3 name (GIT~1) or a stream (a:b).
 * Never written, so a file from the other computer can not end up in .git or another folder that is left out.
 */
const UNSAFE_SEGMENT = /[. ]$|~\d|:/;
/** Never a file or folder of these names, at any depth: a file named .git can point Git at another folder (and its hooks). */
const VCS = new Set(['.git', '.hg', '.svn']);

/** A path inside the folder from the other computer, only if it is one this computer would sync too. */
export function fileIn(root: string, rel: unknown, also: string[] = []): string | null {
  if (typeof rel !== 'string' || !rel || skipped(rel, also)) return null;
  if (rel.split('/').some((p) => UNSAFE_SEGMENT.test(p) || VCS.has(bare(p)))) return null;
  const abs = safeJoin(root, rel);
  if (!abs) return null;
  // Checked again on the path as it is resolved: no folder in it may be one that is left out.
  const below = path.relative(path.resolve(root), path.resolve(abs)).split(/[\\/]+/);
  if (leftOut(below.slice(0, -1), also) || below.some((p) => VCS.has(bare(p)))) return null;
  return abs;
}

/**
 * Whether the way to a file stays in the folder: no folder on it (nor the file itself) is a link or a junction to another
 * place. A sync passes links over, so one is only here when somebody asks for a path by hand.
 */
export async function staysIn(root: string, abs: string): Promise<boolean> {
  const top = path.resolve(root);
  let there = '';
  for (let p = path.resolve(abs); p !== top; p = path.dirname(p)) {
    if (p === path.dirname(p)) return false;
    const s = await fsp.lstat(p).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : undefined));
    if (s === undefined || s?.isSymbolicLink()) return false;
    if (s && !there) there = p;
  }
  if (!there) return true;
  const [a, b] = await Promise.all([fsp.realpath(top), fsp.realpath(there)]).catch(() => ['', '']);
  const rel = a && b ? path.relative(a, b) : '..';
  return !!rel && rel.split(path.sep)[0] !== '..' && !path.isAbsolute(rel);
}

/**
 * Why a folder can not have its files synced, or null when it can. A whole drive, the home folder, the
 * system's own folders and hidden folders of the home folder (sign-ins, keys) are never synced, on either side.
 */
export function folderProblem(p: string): string | null {
  if (!p) return 'No folder.';
  const parts = p.split(/[\\/]+/).filter(Boolean);
  const low = parts.map((x) => x.toLowerCase());
  const system = 'This is a folder of the system: its files are not synced.';
  const home = 'This is the home folder or a folder of the system: its files are not synced. Choose the project’s own folder.';
  if (isWinPath(p)) {
    if (p.startsWith('\\\\')) return parts.length < 3 ? 'A whole network share is not synced. Choose the project’s own folder.' : null;
    if (parts.length < 2) return 'A whole drive is not synced. Choose the project’s own folder.';
    if (['windows', 'program files', 'program files (x86)', 'programdata', '$recycle.bin', 'system volume information', 'recovery'].includes(low[1])) return system;
    if (low[1] === 'users') {
      if (parts.length <= 3) return home;
      if (low[3] === 'appdata' || low[3].startsWith('.')) return home;
    }
    return null;
  }
  if (parts.length < 1) return 'The whole disk is not synced.';
  if (['system', 'library', 'applications', 'usr', 'bin', 'sbin', 'etc', 'private', 'var', 'opt', 'dev', 'tmp', 'proc', 'sys', 'boot', 'snap', 'root', 'cores'].includes(low[0])) return system;
  if (low[0] === 'volumes' && parts.length < 3) return 'A whole drive is not synced. Choose the project’s own folder.';
  if (low[0] === 'users' || low[0] === 'home') {
    if (parts.length <= 2) return home;
    if (low[2] === 'library' || low[2].startsWith('.')) return home;
  }
  return null;
}

export function hashFile(abs: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    fs.createReadStream(abs)
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex').slice(0, 32)));
  });
}

/** Where a folder pair's list is kept. */
export function stateKey(peerId: string, local: string) {
  return sha(`${peerId}|${path.resolve(local).toLowerCase()}`).slice(0, 24);
}

/**
 * Brings the list of a folder up to date: files that are new or changed here get the time now, files that
 * are gone are noted as deleted. Throws when the folder is too big; null when it is not there.
 */
export async function scanFolder(st: FolderState): Promise<boolean | null> {
  const root = st.local;
  if (!isDir(root)) return null;
  const found: { rel: string; abs: string; size: number; mtime: number }[] = [];
  let bytes = 0;
  const also = st.also ?? [];
  // A folder that is not chosen any more is forgotten, not noted as deleted: its files stay on both computers.
  let changed = false;
  for (const rel of Object.keys(st.files)) if (skipped(rel, also)) {
    delete st.files[rel];
    changed = true;
  }
  const enter = (r: string) => !leftOut(r.split('/'), also) || also.some((a) => bare(a).startsWith(`${bare(r)}/`));
  const walk = async (abs: string, rel: string, depth: number) => {
    let names: fs.Dirent[];
    try {
      names = await fsp.readdir(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const n of names) {
      const r = rel ? `${rel}/${n.name}` : n.name;
      const a = path.join(abs, n.name);
      if (n.isSymbolicLink()) continue;
      if (n.isDirectory()) {
        if (depth < MAX_DEPTH && enter(r)) await walk(a, r, depth + 1);
        continue;
      }
      if (!n.isFile() || skipped(r, also)) continue;
      try {
        const s = await fsp.stat(a);
        found.push({ rel: r, abs: a, size: s.size, mtime: s.mtimeMs });
        bytes += s.size;
      } catch {
        continue;
      }
      if (found.length > MAX_FILES) throw new Error(`This folder has more than ${MAX_FILES.toLocaleString('en')} files: too many to sync.`);
      if (bytes > MAX_BYTES) throw new Error('This folder is larger than 20 GB: too large to sync.');
    }
  };
  await walk(root, '', 0);
  const now = Date.now();
  const present = new Set<string>();
  for (const f of found) {
    present.add(f.rel);
    const cur = st.files[f.rel];
    if (cur && !cur.d && cur.z === f.size && cur.m === f.mtime) continue;
    let h: string;
    try {
      h = await hashFile(f.abs);
    } catch {
      continue;
    }
    if (cur && !cur.d && cur.h === h) st.files[f.rel] = { ...cur, z: f.size, m: f.mtime };
    // First time seen: when it was really changed, so an old copy does not beat a newer one on the other computer.
    else st.files[f.rel] = { h, s: cur ? now : Math.min(now, f.mtime), z: f.size, m: f.mtime };
    changed = true;
  }
  const known = Object.values(st.files).filter((x) => !x.d).length;
  // Everything gone at once is more likely a folder that is empty or not there right now than a deletion.
  const allGone = !found.length && known > 3;
  for (const [rel, cur] of Object.entries(st.files)) {
    if (present.has(rel)) continue;
    if (cur.d) {
      if (now - cur.s > KEEP_DELETED) {
        delete st.files[rel];
        changed = true;
      }
      continue;
    }
    if (allGone) continue;
    st.files[rel] = { h: '', s: now, d: true, z: 0, m: 0 };
    changed = true;
  }
  st.count = found.length;
  st.bytes = bytes;
  return changed;
}

export interface LeftOut {
  path: string;
  files: number;
  bytes: number;
  /** Counting stopped: there is more in it. */
  more?: boolean;
}

/** The dist and release folders of a project and the folders in them, with their size, for the user to choose from. */
export async function leftOutFolders(root: string): Promise<LeftOut[]> {
  const out: LeftOut[] = [];
  const until = Date.now() + 20_000;
  const list = (abs: string) => fsp.readdir(abs, { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
  const count = async (abs: string, into: LeftOut): Promise<void> => {
    for (const n of await list(abs)) {
      if (into.files > MAX_FILES || Date.now() > until) {
        into.more = true;
        return;
      }
      if (n.isDirectory()) {
        if (!SKIP_DIRS.has(n.name.toLowerCase()) || CHOOSABLE.has(n.name.toLowerCase())) await count(path.join(abs, n.name), into);
      } else if (n.isFile() && !SKIP_FILE.test(n.name)) {
        into.files++;
        into.bytes += (await fsp.stat(path.join(abs, n.name)).catch(() => null))?.size ?? 0;
      }
    }
  };
  const look = async (abs: string, rel: string, depth: number): Promise<void> => {
    for (const n of await list(abs)) {
      if (!n.isDirectory() || out.length > 200 || Date.now() > until) continue;
      const r = rel ? `${rel}/${n.name}` : n.name;
      const a = path.join(abs, n.name);
      if (!CHOOSABLE.has(n.name.toLowerCase())) {
        if (!SKIP_DIRS.has(n.name.toLowerCase()) && depth < 6) await look(a, r, depth + 1);
        continue;
      }
      const whole: LeftOut = { path: r, files: 0, bytes: 0 };
      out.push(whole);
      for (const c of await list(a)) {
        if (c.isDirectory() && (!SKIP_DIRS.has(c.name.toLowerCase()) || CHOOSABLE.has(c.name.toLowerCase()))) {
          const one: LeftOut = { path: `${r}/${c.name}`, files: 0, bytes: 0 };
          await count(path.join(a, c.name), one);
          out.push(one);
          whole.files += one.files;
          whole.bytes += one.bytes;
          if (one.more) whole.more = true;
        } else if (c.isFile() && !SKIP_FILE.test(c.name)) {
          whole.files++;
          whole.bytes += (await fsp.stat(path.join(a, c.name)).catch(() => null))?.size ?? 0;
        }
      }
    }
  };
  await look(root, '', 0);
  return out.filter((x) => x.files);
}

/** A piece of a file for the other computer. */
export async function readPiece(abs: string, offset: number): Promise<{ b64: string; size: number }> {
  const fh = await fsp.open(abs, 'r');
  try {
    const size = (await fh.stat()).size;
    const start = Math.max(0, Math.min(Number(offset) || 0, size));
    const len = Math.min(FILE_CHUNK, size - start);
    const buf = Buffer.alloc(len);
    const { bytesRead } = len ? await fh.read(buf, 0, len, start) : { bytesRead: 0 };
    return { b64: buf.subarray(0, bytesRead).toString('base64'), size };
  } finally {
    await fh.close();
  }
}

/** Moves a file of a synced folder to the sync trash (also from another drive), keeping where it was in its name. */
export async function stash(trashDir: string, root: string, rel: string, abs: string) {
  const day = new Date().toISOString().slice(0, 10);
  const target = path.join(trashDir, day, `files-${path.basename(root)}`, `${rel.replace(/\//g, '__')}-${Date.now()}`);
  await fsp.mkdir(path.dirname(target), { recursive: true });
  try {
    await fsp.rename(abs, target);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    await fsp.copyFile(abs, target);
    await fsp.unlink(abs);
  }
}

/** Removes folders left empty after a deletion, up to the synced folder itself. */
export function dropEmptyParents(root: string, abs: string) {
  let dir = path.dirname(abs);
  const top = path.resolve(root);
  while (path.resolve(dir) !== top && path.resolve(dir).startsWith(top)) {
    try {
      fs.rmdirSync(dir);
    } catch {
      return;
    }
    dir = path.dirname(dir);
  }
}

export function sizeLabel(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
