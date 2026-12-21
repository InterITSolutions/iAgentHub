import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Projects with Git on both computers stay on the same version: what was pushed from one computer is pulled on
 * the other when they sync, and before a conversation continues. Only a fast-forward, and only when nothing here
 * is uncommitted: work on this computer is never changed, merged or overwritten. When it can not be done, the
 * reason is shown instead.
 */

export interface GitStatus {
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  /** Tracked files changed and not committed. */
  changed: number;
  untracked: number;
}

export interface PullResult {
  ok: boolean;
  result: string;
  got: number;
}

/** out: what Git printed, errors included (for messages); stdout: only its answer (for reading it). */
function git(cwd: string, args: string[], ms: number): Promise<{ code: number; out: string; stdout: string }> {
  return new Promise((resolve) => {
    let out = '';
    let stdout = '';
    let done = false;
    const finish = (code: number) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      resolve({ code, out: out.slice(-4000), stdout });
    };
    // No prompts for a user name or password: they would wait forever with no one to answer.
    const p = spawn('git', args, { cwd, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } });
    const t = setTimeout(() => {
      out += '\ntook too long';
      p.kill();
    }, ms);
    p.stdout.on('data', (b: Buffer) => {
      const s = b.toString('utf8');
      out += s;
      if (stdout.length < 2_000_000) stdout += s;
    });
    p.stderr.on('data', (b: Buffer) => (out += b.toString('utf8')));
    p.on('error', (e) => {
      out += e.message;
      finish(-1);
    });
    p.on('close', (code) => finish(code ?? -1));
  });
}

const lastLine = (s: string) =>
  s
    .trim()
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .slice(-1)[0]
    ?.replace(/^(fatal|error):\s*/i, '')
    .slice(0, 300) ?? '';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** A line of `git status --porcelain` about a file. Git's warnings (such as "LF will be replaced by CRLF") are not files. */
const ENTRY = /^[ MADRCUT?!]{2} /;

export function parseStatus(out: string): GitStatus {
  const lines = out.split(/\r?\n/).filter((l) => l.startsWith('## ') || ENTRY.test(l));
  const head = lines.find((l) => l.startsWith('## ')) ?? '';
  const m = /^## (.+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/.exec(head);
  const info = m?.[3] ?? '';
  return {
    branch: (m?.[1] ?? '').replace(/^No commits yet on /, ''),
    upstream: m?.[2] && !/gone/.test(info) ? m[2] : undefined,
    ahead: Number(/ahead (\d+)/.exec(info)?.[1] ?? 0),
    behind: Number(/behind (\d+)/.exec(info)?.[1] ?? 0),
    changed: lines.filter((l) => !l.startsWith('## ') && !l.startsWith('?? ')).length,
    untracked: lines.filter((l) => l.startsWith('?? ')).length,
  };
}

export const hasGit = (cwd: string) => {
  try {
    return fs.existsSync(path.join(cwd, '.git'));
  } catch {
    return false;
  }
};

/** Status without the line-ending warnings, which a project with many files prints for every one of them. */
const STATUS = ['-c', 'core.safecrlf=false', 'status', '--porcelain=v1', '-b'];

/**
 * How many tracked files really differ from the last commit. A file that only got other line endings (CRLF on
 * Windows, LF on a Mac, for example after a copy from the other computer) is the same file to Git, but
 * `git status` may still list it; `git diff` compares the content and leaves it out.
 */
async function realChanges(cwd: string, st: GitStatus): Promise<number> {
  if (!st.changed) return 0;
  const d = await git(cwd, ['-c', 'core.safecrlf=false', 'diff', 'HEAD', '--name-only'], 30_000);
  return d.code === 0 ? d.stdout.split(/\r?\n/).filter((l) => l.trim()).length : st.changed;
}

/** Where the project stands, without asking the Git server. Null when it is not a Git project. */
export async function gitState(cwd: string): Promise<GitStatus | null> {
  const s = await git(cwd, STATUS, 20_000);
  if (s.code !== 0) return null;
  const st = parseStatus(s.stdout);
  st.changed = await realChanges(cwd, st);
  return st;
}

/** Whether the project has a Git server at all. A folder someone only ran `git init` in has nothing to push to. */
export async function hasRemote(cwd: string): Promise<boolean> {
  const r = await git(cwd, ['remote'], 10_000);
  return r.code === 0 && r.stdout.trim() !== '';
}

/** Whether what is checked out here is on the Git server already, also when it was pushed under another branch. */
export async function onServer(cwd: string): Promise<boolean> {
  const r = await git(cwd, ['branch', '-r', '--contains', 'HEAD'], 20_000);
  return r.code === 0 && r.stdout.trim() !== '';
}

/** Gets what was pushed, if that is only a fast-forward and nothing here is uncommitted. */
export async function pullRepo(cwd: string): Promise<PullResult> {
  if (!hasGit(cwd)) return { ok: true, result: 'No Git', got: 0 };
  const f = await git(cwd, ['fetch', '--quiet'], 90_000);
  if (f.code !== 0) return { ok: false, result: `Could not ask the Git server: ${lastLine(f.out) || 'Git did not answer'}`, got: 0 };
  const s = await git(cwd, STATUS, 20_000);
  if (s.code !== 0) return { ok: false, result: `Git: ${lastLine(s.out)}`, got: 0 };
  const st = parseStatus(s.stdout);
  st.changed = await realChanges(cwd, st);
  if (!st.upstream) return { ok: true, result: `Branch ${st.branch} has no branch on the Git server to follow`, got: 0 };
  if (!st.behind) return { ok: true, result: st.ahead ? `Up to date on ${st.branch}; ${plural(st.ahead, 'commit')} here not pushed yet` : `Up to date on ${st.branch}`, got: 0 };
  if (st.ahead) return { ok: false, result: `Not updated: this computer and the Git server both have new commits on ${st.branch}. Merge them yourself`, got: 0 };
  if (st.changed) return { ok: false, result: `Not updated: ${plural(st.changed, 'changed file')} here not committed; ${plural(st.behind, 'new commit')} wait on the Git server`, got: 0 };
  const m = await git(cwd, ['merge', '--ff-only', '--quiet', '@{u}'], 120_000);
  if (m.code !== 0) return { ok: false, result: `Not updated: ${lastLine(m.out)}`, got: 0 };
  return { ok: true, result: `Got ${plural(st.behind, 'new commit')} on ${st.branch}`, got: st.behind };
}
