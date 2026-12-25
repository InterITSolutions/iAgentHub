import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GitCommit, GitFile, GitState } from '../shared/types';
import { gitOperation } from './gitHistory';

export function git(cwd: string, args: string[], timeout = 20_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd,
        windowsHide: true,
        timeout,
        maxBuffer: 32 * 1024 * 1024,
        // Never wait for a password prompt that nobody can see.
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      },
      (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr || err.message).trim().split('\n').slice(-4).join('\n');
          reject(new Error(msg));
        } else resolve(stdout);
      },
    );
  });
}

let gitAvailable: boolean | undefined;
/** After Git is installed, check again. */
export function resetGitCache() {
  gitAvailable = undefined;
}
async function hasGit(): Promise<boolean> {
  if (gitAvailable !== undefined) return gitAvailable;
  try {
    await git(process.cwd(), ['--version']);
    gitAvailable = true;
  } catch {
    gitAvailable = false;
  }
  return gitAvailable;
}

function label(code: string): string {
  if (code === '??') return 'New';
  if (code.includes('U') || code === 'AA' || code === 'DD') return 'Conflict';
  const c = code.trim()[0];
  switch (c) {
    case 'M':
      return 'Modified';
    case 'A':
      return 'Added';
    case 'D':
      return 'Deleted';
    case 'R':
      return 'Renamed';
    case 'C':
      return 'Copied';
    case 'T':
      return 'Type changed';
    default:
      return 'Modified';
  }
}

function parseStatus(out: string): GitFile[] {
  const parts = out.split('\0');
  const files: GitFile[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.length < 4) continue;
    const code = p.slice(0, 2);
    files.push({ code, path: p.slice(3), label: label(code) });
    if (code[0] === 'R' || code[0] === 'C') i++;
    if (files.length >= 1000) break;
  }
  return files;
}

async function optional(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    return (await git(cwd, args)).trim() || undefined;
  } catch {
    return undefined;
  }
}

function norm(p: string) {
  const r = path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

/** Why a folder is too broad to be a project (the home folder, a drive root, or a folder above home), or undefined. */
export function notAProject(dir: string): string | undefined {
  const d = norm(dir);
  const home = norm(os.homedir());
  if (d === norm(path.parse(path.resolve(dir)).root)) return 'a drive root';
  if (d === home) return 'your user folder';
  if (home.startsWith(d + path.sep)) return 'a folder above your user folder';
  return undefined;
}

export async function gitState(cwd: string): Promise<GitState> {
  const empty: GitState = { available: false, isRepo: false, files: [], commits: [] };
  if (!cwd || !fs.existsSync(cwd)) return empty;
  if (!(await hasGit())) return { ...empty, error: 'Git is not installed on this computer.' };
  const bad = notAProject(cwd);
  if (bad) return { ...empty, available: true, notProject: bad };
  const root = await optional(cwd, ['rev-parse', '--show-toplevel']);
  const userName = await optional(cwd, ['config', 'user.name']);
  const userEmail = await optional(cwd, ['config', 'user.email']);
  if (!root) return { ...empty, available: true, userName, userEmail };
  // A repository around the whole user folder (or a drive) is not this project's Git.
  if (notAProject(root)) return { ...empty, available: true, userName, userEmail, outerRepo: path.normalize(root) };
  const st: GitState = { available: true, isRepo: true, root: path.normalize(root), files: [], commits: [], userName, userEmail };
  st.branch = (await optional(cwd, ['symbolic-ref', '--short', 'HEAD'])) ?? (await optional(cwd, ['rev-parse', '--short', 'HEAD']));
  try {
    // Only this folder's part when the project sits inside a bigger repository.
    const scope = norm(root) === norm(cwd) ? [] : ['--', '.'];
    st.files = parseStatus(await git(cwd, ['status', '--porcelain=v1', '-z', ...scope]));
  } catch (e) {
    st.error = (e as Error).message;
  }
  const log = await optional(cwd, ['log', '-n', '40', '--shortstat', '--pretty=format:%x00%H%x00%h%x00%s%x00%an%x00%at%x00']);
  if (log) {
    // A zero byte can not be in a name or a message. After the five fields comes the line with the files.
    const parts = log.split('\0');
    for (let i = 1; i + 4 < parts.length; i += 6) {
      const [hash, short, subject, author, at, files = ''] = parts.slice(i, i + 6);
      const stat = files.match(/(\d+) files? changed/);
      const c: GitCommit = { hash, short, subject, author, date: Number(at) * 1000, files: stat ? Number(stat[1]) : undefined };
      st.commits.push(c);
    }
  }
  st.operation = await gitOperation(root);
  st.remote = await optional(cwd, ['remote', 'get-url', 'origin']);
  const counts = await optional(cwd, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']);
  if (counts) {
    const [a, b] = counts.split(/\s+/).map(Number);
    st.ahead = a;
    st.behind = b;
  }
  return st;
}

const DEFAULT_IGNORE = `# Created by iAgentHub when Git was turned on
node_modules/
.env
.env.local
.env.*.local
*.log
.DS_Store
Thumbs.db
.next/
dist/
out/
release/
coverage/
.claude/worktrees/
`;

/**
 * Turns a folder into a git repository. An existing .gitignore is left alone.
 * `first` also makes the first commit, when there is none yet: 'all' with what is in the folder now (what .gitignore
 * leaves out stays out), 'empty' with nothing in it (the files stay as they are, not in Git).
 */
export async function gitInit(cwd: string, first?: 'all' | 'empty'): Promise<GitState> {
  if (!(await hasGit())) throw new Error('Git is not installed on this computer.');
  const bad = notAProject(cwd);
  if (bad) throw new Error(`This is ${bad}, not a project folder. Turn on Git inside a project folder instead.`);
  const st = await gitState(cwd);
  if (!st.isRepo) {
    try {
      await git(cwd, ['init', '-b', 'main']);
    } catch {
      await git(cwd, ['init']);
    }
    const ignore = path.join(cwd, '.gitignore');
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, DEFAULT_IGNORE, 'utf8');
  } else if (!first) return st;
  if (first && !(await optional(cwd, ['rev-parse', '--verify', '-q', 'HEAD']))) {
    // Without a name and email set for Git, the first commit carries iAgentHub's, in this commit only.
    const named = (await optional(cwd, ['config', 'user.name'])) && (await optional(cwd, ['config', 'user.email']));
    const who = named ? [] : ['-c', 'user.name=iAgentHub', '-c', 'user.email=iagenthub@localhost'];
    if (first === 'all') {
      await git(cwd, ['add', '-A'], 300_000);
      await git(cwd, [...who, 'commit', '--allow-empty', '-q', '-m', 'First commit'], 300_000);
    } else {
      await git(cwd, [...who, 'commit', '--allow-empty', '-q', '-m', 'First commit (empty)']);
    }
  }
  return gitState(cwd);
}

export async function gitCommit(cwd: string, message: string, files?: string[], identity?: { name: string; email: string }): Promise<GitState> {
  const msg = message.trim();
  if (!msg) throw new Error('Write what changed; that is the commit message.');
  if (identity?.name && identity.email) {
    await git(cwd, ['config', '--global', 'user.name', identity.name]);
    await git(cwd, ['config', '--global', 'user.email', identity.email]);
  }
  if (files && files.length) await git(cwd, ['add', '-A', '--', ...files]);
  else await git(cwd, ['add', '-A']);
  await git(cwd, ['commit', '-m', msg], 60_000);
  return gitState(cwd);
}

export async function gitPush(cwd: string): Promise<GitState> {
  const st = await gitState(cwd);
  if (!st.remote) throw new Error('This project has no remote (origin), so there is nowhere to push.');
  const upstream = await optional(cwd, ['rev-parse', '--abbrev-ref', '@{upstream}']);
  if (upstream) await git(cwd, ['push'], 120_000);
  else await git(cwd, ['push', '-u', 'origin', st.branch ?? 'HEAD'], 120_000);
  return gitState(cwd);
}

export async function gitDiff(cwd: string, file: string, code: string): Promise<string> {
  const max = 200 * 1024;
  if (code === '??') {
    const full = path.join(cwd, file);
    try {
      const s = fs.statSync(full);
      if (s.isDirectory()) return `New folder: ${file}`;
      const buf = fs.readFileSync(full).subarray(0, max);
      if (buf.includes(0)) return `New binary file (${s.size} B)`;
      return buf
        .toString('utf8')
        .split('\n')
        .map((l) => '+' + l)
        .join('\n');
    } catch (e) {
      return (e as Error).message;
    }
  }
  let out = (await optional(cwd, ['diff', 'HEAD', '--', file])) ?? '';
  if (!out) out = ((await optional(cwd, ['diff', '--cached', '--', file])) ?? '') + ((await optional(cwd, ['diff', '--', file])) ?? '');
  return out.length > max ? out.slice(0, max) + '\n…' : out || 'No differences to show.';
}
