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

/** out: what Git printed, errors included (for messages); stdout: only its answer (for reading it); cut: the answer was longer than what is kept. */
export function runGit(cwd: string, args: string[], ms: number): Promise<{ code: number; out: string; stdout: string; cut: boolean }> {
  return new Promise((resolve) => {
    let out = '';
    let stdout = '';
    let cut = false;
    let done = false;
    const finish = (code: number) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      resolve({ code, out: out.slice(-4000), stdout, cut });
    };
    // No prompts for a user name or password: they would wait forever with no one to answer.
    const p = spawn('git', args, { cwd, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } });
    const t = setTimeout(() => {
      out += '\ntook too long';
      p.kill();
      // Not waiting for a program Git started (a hook), which keeps its output open.
      finish(-1);
    }, ms);
    // Decoded as one stream: a letter such as č can lie across two chunks.
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (s: string) => {
      out += s;
      if (stdout.length < 2_000_000) stdout += s;
      else cut = true;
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
const STATUS = ['-c', 'core.safecrlf=false', '-c', 'core.quotePath=false', 'status', '--porcelain=v1', '-b'];

/**
 * Files changed only in the working copy (the index is as in the last commit): ` M path`. Read with -z, where Git
 * gives names as they are (without -z it quotes names with spaces or letters such as č).
 */
async function workingOnly(cwd: string): Promise<string[]> {
  const r = await runGit(cwd, ['-c', 'core.safecrlf=false', 'status', '--porcelain=v1', '-z', '--untracked-files=no'], 20_000);
  if (r.code !== 0) return [];
  const parts = r.stdout.split('\0');
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (e.length < 4) continue;
    const xy = e.slice(0, 2);
    if (xy[0] === 'R' || xy[0] === 'C') i++; // the name it had before follows
    else if (xy === ' M') out.push(e.slice(3));
  }
  return out;
}

/**
 * Git objects by name (`HEAD:file` or an id), read through one `git cat-file --batch`. Only complete ones: nothing when
 * Git did not end well (stopped after `ms`, for example), and nothing from the first one on that is cut short.
 */
export function readObjects(cwd: string, names: string[], ms = 60_000): Promise<Map<string, { type: string; data: Buffer }>> {
  return new Promise((resolve) => {
    const out = new Map<string, { type: string; data: Buffer }>();
    const chunks: Buffer[] = [];
    const p = spawn('git', ['cat-file', '--batch'], { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const t = setTimeout(() => p.kill(), ms);
    p.stdout.on('data', (b: Buffer) => chunks.push(b));
    p.on('error', () => {
      clearTimeout(t);
      resolve(out);
    });
    p.on('close', (code) => {
      clearTimeout(t);
      if (code !== 0) return resolve(out);
      const all = Buffer.concat(chunks);
      let at = 0;
      for (const f of names) {
        const nl = all.indexOf(10, at);
        if (nl < 0) break;
        const head = /^[0-9a-f]{40,64} (\w+) (\d+)$/.exec(all.subarray(at, nl).toString('utf8'));
        at = nl + 1;
        if (!head) continue; // "missing"
        const end = at + Number(head[2]);
        if (all[end] !== 10) break;
        out.set(f, { type: head[1], data: all.subarray(at, end) });
        at = end + 1;
      }
      resolve(out);
    });
    p.stdin.on('error', () => {});
    p.stdin.end(names.join('\n') + '\n');
  });
}

/** The content of each file as the last commit has it. */
async function headBlobs(cwd: string, files: string[]): Promise<Map<string, Buffer>> {
  const got = await readObjects(cwd, files.map((f) => `HEAD:${f}`));
  const out = new Map<string, Buffer>();
  for (const f of files) {
    const o = got.get(`HEAD:${f}`);
    if (o?.type === 'blob') out.set(f, o.data);
  }
  return out;
}

const LIMIT = 2 * 1024 * 1024;
/** The text with every CRLF as LF; null for a file that is not text (it has a zero byte). */
const unifyEol = (b: Buffer): string | null => (b.includes(0) ? null : b.toString('latin1').replace(/\r\n/g, '\n'));

/**
 * Tracked files that differ from the last commit only in their line endings: CRLF on Windows, LF on a Mac. Such a
 * file is not a change to commit; it came from the other computer or from a tool, and `git add` on a Mac would
 * commit every line of it as changed.
 */
async function lineEndingOnly(folder: string): Promise<string[]> {
  // Git names the files from the top folder of the project, also when it is asked in one below it.
  const cwd = (await runGit(folder, ['rev-parse', '--show-toplevel'], 10_000)).stdout.replace(/\r?\n$/, '') || folder;
  const files = (await workingOnly(cwd)).filter((f) => {
    try {
      const s = fs.statSync(path.join(cwd, f));
      return s.isFile() && s.size <= LIMIT;
    } catch {
      return false;
    }
  });
  const same: string[] = [];
  for (let i = 0; i < files.length; i += 300) {
    const part = files.slice(i, i + 300);
    const blobs = await headBlobs(cwd, part);
    for (const f of part) {
      const head = blobs.get(f);
      if (!head) continue;
      let work: Buffer;
      try {
        work = fs.readFileSync(path.join(cwd, f));
      } catch {
        continue;
      }
      const a = unifyEol(work);
      if (a !== null && a === unifyEol(head)) same.push(f);
    }
  }
  return same;
}

/** How many tracked files really differ from the last commit: line endings alone do not count. */
async function realChanges(cwd: string, st: GitStatus): Promise<number> {
  if (!st.changed) return 0;
  return Math.max(0, st.changed - (await lineEndingOnly(cwd)).length);
}

/**
 * Puts the files that differ only in line endings back as Git has them, with this computer's line endings, so
 * nothing about them is left to commit. A file is checked once more right before; one with a real change is never touched.
 */
async function restoreLineEndings(cwd: string): Promise<number> {
  const files = await lineEndingOnly(cwd);
  let done = 0;
  for (let i = 0; i < files.length; i += 100) {
    const part = files.slice(i, i + 100);
    const blobs = await headBlobs(cwd, part);
    const still = part.filter((f) => {
      try {
        const a = unifyEol(fs.readFileSync(path.join(cwd, f)));
        const head = blobs.get(f);
        return a !== null && !!head && a === unifyEol(head);
      } catch {
        return false;
      }
    });
    if (!still.length) continue;
    const r = await runGit(cwd, ['-c', 'core.safecrlf=false', 'checkout', '--', ...still], 60_000);
    if (r.code === 0) done += still.length;
  }
  return done;
}

/** Where the project stands, without asking the Git server. Null when it is not a Git project. */
export const realStatus = (cwd: string) => gitState(cwd);
export async function gitState(cwd: string): Promise<GitStatus | null> {
  const s = await runGit(cwd, STATUS, 20_000);
  if (s.code !== 0) return null;
  const st = parseStatus(s.stdout);
  st.changed = await realChanges(cwd, st);
  return st;
}

/** Whether the project has a Git server at all. A folder someone only ran `git init` in has nothing to push to. */
export async function hasRemote(cwd: string): Promise<boolean> {
  const r = await runGit(cwd, ['remote'], 10_000);
  return r.code === 0 && r.stdout.trim() !== '';
}

/** Whether what is checked out here is on the Git server already, also when it was pushed under another branch. */
export async function onServer(cwd: string): Promise<boolean> {
  const r = await runGit(cwd, ['branch', '-r', '--contains', 'HEAD'], 20_000);
  return r.code === 0 && r.stdout.trim() !== '';
}

/** Asks the Git server how many commits the folder is behind. Nothing in the folder changes. */
export async function behindServer(cwd: string): Promise<{ behind: number; error?: string }> {
  const f = await runGit(cwd, ['fetch', '--quiet'], 90_000);
  const s = await runGit(cwd, STATUS, 20_000);
  const behind = s.code === 0 ? parseStatus(s.stdout).behind : 0;
  return { behind, ...(f.code !== 0 ? { error: `Could not ask the Git server: ${lastLine(f.out) || 'Git did not answer'}` } : {}) };
}

/**
 * Gets what was pushed, if that is only a fast-forward and nothing here is uncommitted. `fixEol` (when a chat
 * comes here from the other computer): files that differ only in line endings are put back as Git has them first.
 */
export async function pullRepo(cwd: string, fixEol = false): Promise<PullResult> {
  if (!hasGit(cwd)) return { ok: true, result: 'No Git', got: 0 };
  const f = await runGit(cwd, ['fetch', '--quiet'], 90_000);
  if (f.code !== 0) return { ok: false, result: `Could not ask the Git server: ${lastLine(f.out) || 'Git did not answer'}`, got: 0 };
  let s = await runGit(cwd, STATUS, 20_000);
  if (s.code !== 0) return { ok: false, result: `Git: ${lastLine(s.out)}`, got: 0 };
  const fixed = fixEol ? await restoreLineEndings(cwd) : 0;
  if (fixed) s = await runGit(cwd, STATUS, 20_000);
  const r = await pullChecked(cwd, s.stdout);
  return fixed ? { ...r, result: `${r.result}. ${plural(fixed, 'file')} that only had other line endings put back as Git has them` } : r;
}

async function pullChecked(cwd: string, statusOut: string): Promise<PullResult> {
  const st = parseStatus(statusOut);
  st.changed = await realChanges(cwd, st);
  if (!st.upstream) return { ok: true, result: `Branch ${st.branch} has no branch on the Git server to follow`, got: 0 };
  if (!st.behind) return { ok: true, result: st.ahead ? `Up to date on ${st.branch}; ${plural(st.ahead, 'commit')} here not pushed yet` : `Up to date on ${st.branch}`, got: 0 };
  if (st.ahead) return { ok: false, result: `Not updated: this computer and the Git server both have new commits on ${st.branch}. Merge them yourself`, got: 0 };
  if (st.changed) return { ok: false, result: `Not updated: ${plural(st.changed, 'changed file')} here not committed; ${plural(st.behind, 'new commit')} wait on the Git server`, got: 0 };
  const m = await runGit(cwd, ['merge', '--ff-only', '--quiet', '@{u}'], 120_000);
  if (m.code !== 0) return { ok: false, result: `Not updated: ${lastLine(m.out)}`, got: 0 };
  return { ok: true, result: `Got ${plural(st.behind, 'new commit')} on ${st.branch}`, got: st.behind };
}
