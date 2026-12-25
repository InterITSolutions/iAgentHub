import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { rewriteLine } from './syncdata';

/**
 * Which project a chat works in, and where that project is on this computer. A project is known by the address of its
 * Git server, not by its path or folder name, which are different on each computer.
 */

/** Hosts whose addresses are the same in any case and through any of their ports. */
const KNOWN_HOST = /^(github\.com|gitlab\.com|bitbucket\.org|codeberg\.org)$/;
const SAME_HOST: Record<string, string> = { 'ssh.github.com': 'github.com', 'altssh.gitlab.com': 'gitlab.com', 'altssh.bitbucket.org': 'bitbucket.org' };
const OWN_PORT: Record<string, string> = { https: '443', http: '80', ssh: '22', 'git+ssh': '22', git: '9418' };

/**
 * "github.com/owner/repo" for the https and the ssh address alike; without a user name, password or token. On other
 * servers a port of its own and upper and lower case stay: they can be two projects there. A key gives itself.
 */
export function repoKey(url: string): string {
  let s = String(url ?? '').trim();
  if (!s) return '';
  // A server that is a folder (a network share, a try-out): the path is its name.
  if (/^(file:|[a-z]:[\\/]|[\\/.~])/i.test(s)) return s.replace(/^file:\/\//i, '').replace(/[\\/]+$/, '').replace(/\.git$/i, '');
  const scheme = /^([a-z][a-z+.-]*):\/\//i.exec(s)?.[1].toLowerCase() ?? '';
  if (scheme) s = s.slice(scheme.length + 3);
  const user = /^[^/]*@/.test(s);
  s = s.replace(/^[^/]*@/, '').replace(/[?#].*$/, '');
  // user@host:path has no port; a number after the ":" is a folder there.
  const m = !scheme && user ? /^([^/:]+)()[:/](.*)$/.exec(s) : /^(\[[^\]]+\]|[^/:]+)(?::(\d+)(?=\/|$))?(?:[:/](.*))?$/.exec(s);
  if (!m) return '';
  const name = m[1].toLowerCase();
  const host = SAME_HOST[name] ?? name.replace(/^www\.(?=(github|gitlab)\.com$)/, '');
  const known = KNOWN_HOST.test(host);
  const port = m[2] && !known && m[2] !== OWN_PORT[scheme] ? `:${m[2]}` : '';
  const at = `/${m[3] ?? ''}`.replace(/\/{2,}/g, '/').replace(/\/+$/, '').replace(/\.git$/i, '');
  return `${host}${port}${known ? at.toLowerCase() : at}`;
}

/** Whether two keys can be one project: the same but for a port or upper and lower case. Only the user can say so. */
export function maybeSame(a: string, b: string): boolean {
  const loose = (k: string) => k.toLowerCase().replace(/^([^/:]+|\[[^\]]+\]):\d+(?=\/|$)/, '$1');
  return !!a && loose(a) === loose(b);
}

/** The address to clone from, without a user name or password in an https address. Empty when there is none to give away. */
export function cleanUrl(raw: string): string {
  try {
    if (/^https:\/\//i.test(raw)) {
      const u = new URL(raw);
      return `https://${u.host}${u.pathname}`;
    }
    if (/^ssh:\/\//i.test(raw)) {
      const u = new URL(raw);
      u.password = '';
      u.search = '';
      u.hash = '';
      return u.toString();
    }
  } catch {
    return '';
  }
  return /^[\w.-]+@[\w.-]+:[\w./~-]+$/.test(raw) ? raw : '';
}

export interface Repo {
  /** The project's top folder. */
  top: string;
  key: string;
  url: string;
  branch: string;
  commit: string;
  /** A second working copy of a project (git worktree). */
  worktree: boolean;
}

const read = (f: string) => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return '';
  }
};

/** The Git project a folder is in, read from its files (no Git started). Undefined without Git or without a Git server. */
export function repoAt(dir: string): Repo | undefined {
  if (!dir) return undefined;
  for (let d = path.resolve(dir); ; ) {
    const dot = path.join(d, '.git');
    let st: fs.Stats | undefined;
    try {
      st = fs.statSync(dot);
    } catch {
      /* look one folder up */
    }
    if (st) {
      const link = st.isFile() ? /^gitdir:\s*(.+?)\s*$/m.exec(read(dot))?.[1] : undefined;
      if (st.isFile() && !link) return undefined;
      const own = link ? path.resolve(d, link) : dot;
      const shared = read(path.join(own, 'commondir')).trim();
      const common = shared ? path.resolve(own, shared) : own;
      const origin = /\[remote "origin"\]([^[]*)/.exec(read(path.join(common, 'config')))?.[1] ?? '';
      const raw = /^\s*url\s*=\s*(.+?)\s*$/m.exec(origin)?.[1] ?? '';
      if (!raw) return undefined;
      const head = read(path.join(own, 'HEAD')).trim();
      const ref = /^ref:\s*(\S+)$/.exec(head)?.[1];
      const packed = () =>
        read(path.join(common, 'packed-refs'))
          .split('\n')
          .find((l) => l.endsWith(` ${ref}`))
          ?.split(' ')[0] ?? '';
      const commit = !ref ? head : read(path.join(own, ref)).trim() || read(path.join(common, ref)).trim() || packed();
      return {
        top: d,
        key: repoKey(raw),
        url: cleanUrl(raw),
        branch: ref?.replace(/^refs\/heads\//, '') ?? '',
        commit: /^[0-9a-f]{40,64}$/.test(commit) ? commit : '',
        worktree: !!shared,
      };
    }
    const up = path.dirname(d);
    if (up === d) return undefined;
    d = up;
  }
}

/**
 * The project of a chat: the one its folder is in, or, when it was started outside any project (in the home folder), the
 * one that nearly all files it changed are in.
 */
export function chatRepo(cwd: string, files: string[]): { repo: Repo; guessed: boolean } | undefined {
  const own = repoAt(cwd);
  if (own) return { repo: own, guessed: false };
  // Git without a server: a project of its own, whatever else was changed from there.
  if (fs.existsSync(path.join(cwd, '.git')) && !sameFolder(cwd, os.homedir())) return undefined;
  const count = new Map<string, { repo: Repo; n: number }>();
  const dirs = new Map<string, Repo | undefined>();
  let all = 0;
  for (const f of files) {
    const dir = path.dirname(f);
    if (!dirs.has(dir)) dirs.set(dir, repoAt(dir));
    const repo = dirs.get(dir);
    if (!repo || repo.worktree) continue;
    all++;
    const c = count.get(repo.top) ?? { repo, n: 0 };
    c.n++;
    count.set(repo.top, c);
  }
  const best = [...count.values()].sort((a, b) => b.n - a.n)[0];
  return best && best.n / all >= 0.7 ? { repo: best.repo, guessed: true } : undefined;
}

/** What a computer tells the others about where a chat works. */
export interface ChatPlace {
  cwd: string;
  /** The project's top folder there. */
  top?: string;
  key?: string;
  url?: string;
  /** The folder in the project the chat was in, with "/". */
  sub?: string;
  branch?: string;
  commit?: string;
  /** Started outside the project; known from the files it changed. */
  guessed?: boolean;
}

export function placeOf(cwd: string, files: string[]): ChatPlace {
  const r = chatRepo(cwd, files);
  if (!r || r.repo.worktree) return { cwd };
  const { top, key, url, branch, commit } = r.repo;
  const sub = r.guessed ? '' : path.relative(top, path.resolve(cwd)).split(path.sep).join('/');
  return {
    cwd,
    top,
    key,
    ...(url ? { url } : {}),
    ...(sub ? { sub } : {}),
    ...(branch ? { branch } : {}),
    ...(commit ? { commit } : {}),
    ...(r.guessed ? { guessed: true } : {}),
  };
}

/** A place from another computer: only what it should have, nothing that could be more than a line of text. */
export function cleanPlace(v: unknown): ChatPlace | undefined {
  const o = v as Record<string, unknown> | null;
  // eslint-disable-next-line no-control-regex
  const text = (x: unknown, max = 1000) => (typeof x === 'string' && x.length <= max && !/[\x00-\x1f\x7f]/.test(x) ? x : '');
  if (!o || typeof o !== 'object' || !text(o.cwd)) return undefined;
  const sub = text(o.sub);
  const key = repoKey(text(o.key));
  const url = cleanUrl(text(o.url));
  const commit = text(o.commit);
  return {
    cwd: text(o.cwd),
    ...(key ? { key } : {}),
    ...(text(o.top) ? { top: text(o.top) } : {}),
    ...(url ? { url } : {}),
    ...(sub && !sub.split('/').some((p) => p === '..' || p === '') && !/[\\:]/.test(sub) ? { sub } : {}),
    ...(text(o.branch, 250) ? { branch: text(o.branch, 250) } : {}),
    ...(/^[0-9a-f]{40,64}$/.test(commit) ? { commit } : {}),
    ...(o.guessed === true ? { guessed: true } : {}),
  };
}

/** The folder of the project the chat goes on in: the one it was in, when the project has it here and it is really in it. */
export function inProject(top: string, sub?: string): string {
  const dir = sub ? path.join(top, ...sub.split('/')) : top;
  try {
    // Not through a link to somewhere else, and not in another project inside this one.
    const at = fs.realpathSync.native(dir);
    const root = fs.realpathSync.native(top);
    const rel = path.relative(root, at);
    const out = rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
    if (!out && fs.statSync(at).isDirectory() && sameFolder(repoAt(at)?.top ?? '', root)) return dir;
  } catch {
    /* not here */
  }
  return top;
}

const real = (p: string) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};
export const sameFolder = (a: string, b: string) => {
  const x = real(a);
  const y = real(b);
  return process.platform === 'linux' ? x === y : x.toLowerCase() === y.toLowerCase();
};

/** The projects with a Git server here: `known` folders of chats, and folders up to two levels under `roots`. */
export function listRepos(known: string[], roots: string[]): Repo[] {
  const out: Repo[] = [];
  const looked = new Set<string>();
  const look = (dir: string) => {
    if (looked.has(dir)) return;
    looked.add(dir);
    const r = repoAt(dir);
    if (r && !r.worktree && !out.some((t) => t.key === r.key && sameFolder(t.top, r.top))) out.push(r);
  };
  for (const d of known) look(d);
  const walk = (dir: string, depth: number) => {
    let names: fs.Dirent[] = [];
    try {
      names = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const n of names) {
      if (!n.isDirectory() || n.name.startsWith('.') || n.name === 'node_modules') continue;
      const p = path.join(dir, n.name);
      if (fs.existsSync(path.join(p, '.git'))) look(p);
      else if (depth < 2) walk(p, depth + 1);
    }
  };
  for (const r of new Set(roots)) if (r && !sameFolder(r, os.homedir())) walk(r, 1);
  return out.sort((a, b) => a.top.localeCompare(b.top));
}

/**
 * A conversation file moved to `to` (or changed where it is), with its folder `from` as `folder` in every line. The old
 * file is only taken away when the new one is complete; nothing else in the conversation changes.
 */
export async function moveConversation(file: string, to: string, from: string, folder: string): Promise<void> {
  const same = path.resolve(file) === path.resolve(to);
  if (!same && fs.existsSync(to)) throw new Error(`This conversation is in ${path.dirname(to)} already.`);
  const map = (p: string) => (p === from ? folder : p);
  const st = await fsp.stat(file);
  await fsp.mkdir(path.dirname(to), { recursive: true });
  const tmp = `${to}.move-${process.pid}.tmp`;
  const src = await fsp.open(file, 'r');
  let open = true;
  try {
    const dst = await fsp.open(tmp, 'w');
    try {
      const dec = new StringDecoder('utf8');
      const buf = Buffer.alloc(4 * 1024 * 1024);
      let rest = '';
      for (let at = 0; ; ) {
        const { bytesRead } = await src.read(buf, 0, buf.length, at);
        if (!bytesRead) break;
        at += bytesRead;
        const lines = (rest + dec.write(buf.subarray(0, bytesRead))).split('\n');
        rest = lines.pop() ?? '';
        if (lines.length) await dst.writeFile(lines.map((l) => rewriteLine(l, map)).join('\n') + '\n', 'utf8');
      }
      rest += dec.end();
      if (rest) await dst.writeFile(rewriteLine(rest, map), 'utf8');
      await dst.sync();
    } finally {
      await dst.close();
    }
    // Windows does not replace a file that is still open.
    await src.close();
    open = false;
    const now = await fsp.stat(file);
    if (now.size !== st.size || now.mtimeMs !== st.mtimeMs) throw new Error('The conversation is being written to right now. Try again in a moment.');
    await fsp.utimes(tmp, st.atime, st.mtime);
    await fsp.rename(tmp, to);
    if (!same) await fsp.rm(file);
  } catch (e) {
    if (open) await src.close().catch(() => {});
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}
