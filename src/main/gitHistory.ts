import fs from 'node:fs';
import path from 'node:path';
import type { GitCommitDetails, GitCommitFile, GitHistory, GitHistoryCommit, GitOperation, GitRef } from '../shared/types';
import { git, notAProject } from './git';

const PAGE_MAX = 1000;
const FILES_MAX = 500;
const DIFF_MAX = 200 * 1024;
/** The user's own settings must not change what is read here. */
const PLAIN = ['-c', 'color.ui=false', '-c', 'log.showSignature=false', '-c', 'core.quotePath=false', '--literal-pathspecs'];

const run = (cwd: string, args: string[], timeout?: number) => git(cwd, [...PLAIN, ...args], timeout);
const tryRun = async (cwd: string, args: string[]): Promise<string> => {
  try {
    return (await run(cwd, args)).trim();
  } catch {
    return '';
  }
};

/** The top of the project's repository. A repository around the user folder or a drive is not the project's. */
async function repoRoot(cwd: string): Promise<string> {
  const root = notAProject(cwd) ? '' : await tryRun(cwd, ['rev-parse', '--show-toplevel']);
  if (!root || notAProject(root)) throw new Error('This folder has no Git of its own.');
  return path.normalize(root);
}

function parseRefs(text: string): { refs: GitRef[]; head: boolean } {
  const refs: GitRef[] = [];
  let head = false;
  for (let r of text.split(', ')) {
    r = r.trim();
    const current = r.startsWith('HEAD -> ');
    if (current) r = r.slice(8);
    if (current || r === 'HEAD') head = true;
    if (r.startsWith('tag: refs/tags/')) refs.push({ kind: 'tag', name: r.slice(15) });
    else if (r.startsWith('refs/heads/')) refs.push({ kind: 'branch', name: r.slice(11), ...(current ? { current } : {}) });
    else if (r.startsWith('refs/remotes/') && !r.endsWith('/HEAD')) refs.push({ kind: 'remote', name: r.slice(13) });
  }
  return { refs, head };
}

/** The last answer for each project, kept while no branch, tag or HEAD moved: the window asks every few seconds. */
const cache = new Map<string, GitHistory>();

/** The commits for the picture in the Git window, newest first and never a commit after its parent. */
export async function gitHistory(cwd: string, all: boolean, limit: number): Promise<GitHistory> {
  const root = await repoRoot(cwd);
  const n = Math.min(PAGE_MAX, Math.max(20, Math.floor(limit) || 0));
  const [head, on, refs] = await Promise.all([
    tryRun(root, ['rev-parse', '--verify', '-q', 'HEAD']),
    tryRun(root, ['symbolic-ref', '-q', 'HEAD']),
    tryRun(root, ['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/remotes', 'refs/tags']),
  ]);
  const key = JSON.stringify([all, head, on, refs, n]);
  const slot = `${all ? 'all' : 'one'}|${root}`;
  const old = cache.get(slot);
  if (old?.key === key) return old;
  const from = [...(all && refs ? ['--branches', '--remotes', '--tags'] : []), ...(head ? ['HEAD'] : [])];
  const res: GitHistory = { key, commits: [], head: head || undefined, more: false };
  if (from.length) {
    const [out, local] = await Promise.all([
      run(root, ['log', ...from, '--date-order', '-n', String(n + 1), '--shortstat', '--decorate=full', '--pretty=format:%x00%H%x00%h%x00%P%x00%D%x00%an%x00%ct%x00%s%x00'], 60_000),
      // Commits no server has yet; without a server there is nothing to say about that.
      / refs\/remotes\//.test(refs) ? tryRun(root, ['rev-list', '-n', '2000', '--branches', ...(head ? ['HEAD'] : []), '--not', '--remotes']) : '',
    ]);
    const unpushed = new Set(local.split('\n'));
    // A zero byte is the one character that can not be in a name or a message. After the seven fields comes the line with the files.
    const parts = out.split('\0');
    for (let i = 1; i + 6 < parts.length; i += 8) {
      const [hash, short, parents, deco, author, at, subject, files = ''] = parts.slice(i, i + 8);
      if (!isHash(hash)) throw new Error('Git gave a list of commits that could not be read.');
      const stat = files.match(/(\d+) files? changed/);
      const r = parseRefs(deco);
      const c: GitHistoryCommit = { hash, short, subject, author, date: Number(at) * 1000, parents: parents.split(' ').filter(Boolean), refs: r.refs };
      if (stat) c.files = Number(stat[1]);
      if (r.head) c.head = true;
      if (unpushed.has(hash)) c.unpushed = true;
      res.commits.push(c);
    }
    res.more = res.commits.length > n;
    res.commits.length = Math.min(res.commits.length, n);
  }
  if (cache.size > 20) cache.clear();
  cache.set(slot, res);
  return res;
}

const isHash = (h: string) => /^[0-9a-f]{40,64}$/.test(h);

/** What a commit is compared with: its first parent, or nothing for the very first commit. */
async function base(root: string, hash: string): Promise<string[]> {
  if (!isHash(hash)) throw new Error('This is not a commit.');
  const parents = (await run(root, ['rev-list', '--parents', '-n', '1', hash])).trim().split(' ').slice(1);
  return parents;
}

const LETTER: Record<string, string> = { A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed' };

/** `git diff-tree -z --raw --numstat`: first a line for each file with its letter, then its lines added and taken out. */
export function parseFiles(out: string): GitCommitFile[] {
  const parts = out.split('\0');
  const files = new Map<string, GitCommitFile>();
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.startsWith(':')) {
      const letter = p.slice(p.lastIndexOf(' ') + 1)[0];
      const from = letter === 'R' || letter === 'C' ? parts[++i] : undefined;
      const name = parts[++i];
      if (name) files.set(name, { path: name, label: LETTER[letter] ?? 'Modified', ...(from ? { from } : {}) });
      continue;
    }
    const m = p.match(/^(\d+|-)\t(\d+|-)\t([\s\S]*)$/);
    if (!m) continue;
    let name = m[3];
    if (!name) {
      i += 2;
      name = parts[i];
    }
    const f = files.get(name);
    if (!f) continue;
    if (m[1] === '-') f.binary = true;
    else {
      f.add = Number(m[1]);
      f.del = Number(m[2]);
    }
  }
  return [...files.values()];
}

export async function gitCommitDetails(cwd: string, hash: string): Promise<GitCommitDetails> {
  const root = await repoRoot(cwd);
  const parents = await base(root, hash);
  const [head, tree, brought] = await Promise.all([
    run(root, ['show', '-s', '--format=%h%x1f%an%x1f%ct%x1f%s%x1f%b', hash]),
    run(root, ['diff-tree', '-r', '-z', '-M', '--raw', '--numstat', '--no-commit-id', ...(parents[0] ? [parents[0], hash] : ['--root', hash])], 60_000),
    // What a merge brought in: the commits its other side had and this one did not.
    parents.length > 1 ? tryRun(root, ['log', '-n', '101', '--pretty=format:%H%x1f%h%x1f%an%x1f%s', ...parents.slice(1), `^${parents[0]}`]) : '',
  ]);
  const [short, author, at, subject, ...body] = head.split('\x1f');
  const files = parseFiles(tree);
  const list = brought
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [h, s, a, ...t] = l.split('\x1f');
      return { hash: h, short: s, author: a, subject: t.join(' ') };
    });
  return {
    hash,
    short,
    author,
    date: Number(at) * 1000,
    subject,
    body: body.join('\x1f').trim().slice(0, 20_000),
    parents,
    files: files.slice(0, FILES_MAX),
    fileCount: files.length,
    add: files.reduce((n, f) => n + (f.add ?? 0), 0),
    del: files.reduce((n, f) => n + (f.del ?? 0), 0),
    brought: list.slice(0, 100),
    broughtMore: list.length > 100,
  };
}

/** One file of a commit, compared with the commit before it (for a merge: with the branch it went into). */
export async function gitCommitDiff(cwd: string, hash: string, file: string, from?: string): Promise<string> {
  const root = await repoRoot(cwd);
  const parents = await base(root, hash);
  const out = await run(root, ['diff-tree', '-r', '-p', '-M', '--no-commit-id', '--no-ext-diff', ...(parents[0] ? [parents[0], hash] : ['--root', hash]), '--', ...(from ? [from] : []), file], 60_000);
  return out.length > DIFF_MAX ? out.slice(0, DIFF_MAX) + '\n…' : out || 'No differences to show.';
}

/** A merge (or rebase and the like) that was started and is not finished, with what it brings when Git wrote it down. */
export async function gitOperation(root: string): Promise<GitOperation | undefined> {
  const dir = await tryRun(root, ['rev-parse', '--absolute-git-dir']);
  if (!dir) return undefined;
  const has = (f: string) => fs.existsSync(path.join(dir, f));
  const read = (f: string) => {
    try {
      return fs.readFileSync(path.join(dir, f), 'utf8').trim();
    } catch {
      return '';
    }
  };
  if (has('rebase-merge') || has('rebase-apply')) return { kind: 'rebase', subject: read('rebase-merge/head-name').replace(/^refs\/heads\//, '') || undefined };
  if (has('MERGE_HEAD')) return { kind: 'merge', subject: read('MERGE_MSG').split('\n')[0] || undefined };
  if (has('CHERRY_PICK_HEAD')) return { kind: 'cherry-pick' };
  if (has('REVERT_HEAD')) return { kind: 'revert' };
  return undefined;
}
