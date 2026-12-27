import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hasRemote, onServer, realStatus, runGit } from './gitsync';

/**
 * A chat goes on another computer only when its work is on the Git server, where that computer gets it. iAgentHub does
 * not commit or push anything for this: when something is missing, the chat stays where it is and the user is told what
 * to commit and push there. Other chats are not held back by it.
 */

/** Worktrees of other chats lie in the project folder: they are not part of its work. */
const SCOPE = ['--', '.', ':(exclude).claude/worktrees'];
const last = (s: string) =>
  s
    .trim()
    .split(/\r?\n/)
    .filter((l) => l.trim() && !/^hint:/.test(l))
    .slice(-3)
    .join(' ')
    .slice(0, 400);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** How long a step may take, at most `ms`; throws when there is no time left, or the other computer gave up. */
export type Left = (ms: number) => number;

const worktreeOf = (cwd: string) => /^(.*)[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)/.exec(cwd);
export const folderLabel = (cwd: string) => {
  const wt = worktreeOf(cwd);
  return wt ? `${path.basename(wt[1])} (worktree ${wt[2]})` : path.basename(cwd);
};

/** The home folder someone ran git init in is no project. (path.relative compares as this system does: Windows without case.) */
export const isHome = (p: string) => path.relative(os.homedir(), p) === '';

/** The top folder of the project this folder is in, or undefined without Git. */
export async function topOf(cwd: string): Promise<string | undefined> {
  const r = await runGit(cwd, ['rev-parse', '--show-toplevel'], 10_000);
  return r.code === 0 ? path.resolve(r.stdout.replace(/\r?\n$/, '')) : undefined;
}

/** Where the work of a chat's folder is: the commit it stands on, and its branch. */
export interface WorkAt {
  branch: string;
  commit: string;
  /** Git without a Git server, in a folder whose files are synced: the synced files are the work, there is no commit to look for. */
  files?: boolean;
  /** Its own branch is not on the Git server with this commit, but this one there has it: a team's work its manager merged and pushed. */
  via?: string;
}

/** A branch name another computer may name. */
const BRANCH = /^(?!-)(?!.*\.\.)[\p{L}\p{N}._/-]{1,200}$/u;

/** A branch on the Git server that has this commit. */
async function branchWith(cwd: string, commit: string, ms: number): Promise<string | undefined> {
  const r = await runGit(cwd, ['for-each-ref', '--contains', commit, '--format=%(refname)', 'refs/remotes/origin'], ms);
  return r.stdout.split(/\r?\n/).map((x) => x.replace('refs/remotes/origin/', '')).find((x) => x && x !== 'HEAD' && BRANCH.test(x));
}

/** Where a worktree's work is on the Git server; undefined for any other folder, or when it is not all there. */
export async function worktreeWork(cwd: string): Promise<WorkAt | undefined> {
  if (!worktreeOf(cwd)) return undefined;
  const ask = async (...a: string[]) => (await runGit(cwd, a, 10_000)).stdout.trim();
  const [commit, branch] = [await ask('rev-parse', '--verify', '-q', 'HEAD'), await ask('symbolic-ref', '-q', '--short', 'HEAD')];
  if (!commit || !branch) return undefined;
  if ((await ask('rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`)) === commit) return { branch, commit };
  const via = await branchWith(cwd, commit, 20_000);
  return via ? { branch, commit, via } : undefined;
}

/**
 * Looks whether all work of this folder is on the Git server, and gives the commit it is. Undefined without Git: there is
 * nothing to commit. Throws with what to do there when something is missing. `here`: this computer's name; `synced`: the
 * files of this folder are synced with the other computer.
 */
export async function workReady(cwd: string, here: string, left: Left = (ms) => ms, synced = false): Promise<WorkAt | undefined> {
  const top = await topOf(cwd);
  // All of the project, also for a chat in a folder below it: it may have changed files next to its own.
  const dir = top && !isHome(top) ? top : cwd;
  const where = folderLabel(dir);
  if (!top) {
    if (fs.existsSync(path.join(cwd, '.git'))) throw new Error(`Git on ${here} could not read ${where}. Look at it there first.`);
    return undefined;
  }
  if (!(await hasRemote(cwd))) {
    if (isHome(top)) return undefined;
    if (synced) return { branch: '', commit: '', files: true };
    throw new Error(`${where} on ${here} has Git but no Git server, so its files can not come to the other computer. Connect it to a Git server and push everything there first, then Take over again.`);
  }
  const st = await realStatus(dir);
  const s = await runGit(dir, ['-c', 'core.safecrlf=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all', ...SCOPE], left(60_000));
  if (!st || s.code !== 0) throw new Error(`Git on ${here} could not say what is changed in ${where}: ${last(s.out)}`);
  const parts = s.stdout.split('\0');
  let changed = 0;
  let tracked = 0;
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].length < 4) continue;
    const xy = parts[i].slice(0, 2);
    changed++;
    if (xy !== '??') tracked++;
    if (xy[0] === 'R' || xy[0] === 'C') i++;
  }
  // Only other line endings: nothing to commit.
  if (changed === tracked && !st.changed) changed = 0;
  const gitDir = (await runGit(cwd, ['rev-parse', '--absolute-git-dir'], left(10_000))).stdout.trim();
  if (['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD'].some((f) => gitDir && fs.existsSync(path.join(gitDir, f))))
    throw new Error(`${where} on ${here} is in the middle of a merge or rebase. Finish it there, commit and push it to Git, then Take over again.`);
  const head = await runGit(cwd, ['rev-parse', '--verify', '-q', 'HEAD'], left(10_000));
  // 1: there is no commit yet. Anything else is no answer.
  if (head.code !== 0 && head.code !== 1) throw new Error(`Git on ${here} could not say which commit ${where} is on: ${last(head.out) || 'it did not answer'}`);
  const commit = head.stdout.trim();
  const branch = (await runGit(cwd, ['symbolic-ref', '-q', '--short', 'HEAD'], left(10_000))).stdout.trim();
  const missing: string[] = [];
  let via: string | undefined;
  if (changed) missing.push(`${s.cut ? 'more than ' : ''}${plural(changed, 'changed file')} not committed`);
  if (!commit) {
    if (!changed) return undefined;
  } else if (worktreeOf(cwd) && branch) {
    // A worktree is made on the other computer from its own branch, so that branch must be there with everything.
    const there = (await runGit(cwd, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`], left(10_000))).stdout.trim();
    if (there !== commit) {
      // Or from another branch that has its commits: the manager's, when it merged them.
      via = await branchWith(cwd, commit, left(20_000));
      if (!via) missing.push(`the branch ${branch} not pushed`);
    }
  } else if (st.ahead) missing.push(`${plural(st.ahead, 'commit')} not pushed`);
  else if (!st.upstream && !(await onServer(cwd))) missing.push(branch ? `the branch ${branch} not pushed` : 'commits not pushed');
  if (missing.length)
    throw new Error(`${where} on ${here} has ${missing.join(' and ')}. Commit and push everything to Git there first${worktreeOf(cwd) ? ' (for a team: Wrap up and push, in Teams)' : ''}, then Take over again.`);
  return { branch, commit, ...(via ? { via } : {}) };
}

/** Changes made here that are not committed would get mixed with the work from the other computer. Throws with what to do. */
export async function noEditsHere(cwd: string, from: string): Promise<void> {
  const top = fs.existsSync(cwd) ? await topOf(cwd) : undefined;
  if (!top || !(await hasRemote(top))) return;
  const where = folderLabel(cwd);
  const st = await realStatus(top);
  if (!st) throw new Error(`Git on this computer could not say what is changed in ${where}. Look at it here first.`);
  if (st.changed)
    throw new Error(`${where} on this computer has ${plural(st.changed, 'changed file')} not committed, and the work from ${from} would get mixed with ${st.changed === 1 ? 'it' : 'them'}. Commit and push everything to Git here first, then Take over again.`);
}

/** Which folder here waits for which work: for the button that gets it (Get the new commits). */
const waitsFor = new Map<string, WorkAt>();

/** How many commits a folder here is behind that work, when it can simply go forward to it; otherwise 0. Only fetches. */
async function behindWork(cwd: string, at: WorkAt): Promise<number> {
  const from = at.via ?? at.branch;
  if (!BRANCH.test(from) || !worktreeOf(cwd)) return 0;
  if ((await runGit(cwd, ['symbolic-ref', '-q', '--short', 'HEAD'], 10_000)).stdout.trim() !== at.branch) return 0;
  await runGit(cwd, ['fetch', '--quiet', 'origin', `+refs/heads/${from}:refs/remotes/origin/${from}`], 90_000);
  const inside = async (a: string, b: string) => (await runGit(cwd, ['merge-base', '--is-ancestor', a, b], 20_000)).code === 0;
  if (!(await inside(at.commit, `refs/remotes/origin/${from}`)) || !(await inside('HEAD', at.commit))) return 0;
  waitsFor.set(path.resolve(cwd), at);
  return Number((await runGit(cwd, ['rev-list', '--count', `HEAD..${at.commit}`], 20_000)).stdout.trim()) || 0;
}

/** The user wants the commits a worktree here waits for: only forward, and only when nothing here is in the way. Undefined: it waits for none. */
export async function getWork(cwd: string): Promise<string | undefined> {
  const at = waitsFor.get(path.resolve(cwd));
  if (!at) return undefined;
  const where = folderLabel(cwd);
  const n = await behindWork(cwd, at);
  if (n) {
    const st = await realStatus(cwd);
    if (!st) throw new Error(`Git could not say what is changed in ${where}.`);
    if (st.changed) throw new Error(`Not updated: ${plural(st.changed, 'changed file')} in ${where} here not committed.`);
    const r = await runGit(cwd, ['merge', '--ff-only', '--quiet', at.commit], 120_000);
    if (r.code !== 0) throw new Error(`Not updated: ${last(r.out)}`);
  } else if ((await runGit(cwd, ['merge-base', '--is-ancestor', at.commit, 'HEAD'], 20_000)).code !== 0) throw new Error(`Not updated: ${where} here has commits of its own. Merge ${at.commit.slice(0, 12)} into it yourself.`);
  waitsFor.delete(path.resolve(cwd));
  return `Got ${plural(n, 'new commit')} in ${where}`;
}

/** For one chat that goes on here: what of its worktree's work is not here, in words. Makes its branch here when only the manager's has it. */
export async function workGap(cwd: string, at: WorkAt, from: string): Promise<string> {
  if (/^[0-9a-f]{40,64}$/.test(at.commit) && fs.existsSync(cwd) && (await runGit(cwd, ['merge-base', '--is-ancestor', at.commit, 'HEAD'], 20_000)).code === 0) return '';
  return checkWorkHere(cwd, at, from).then(() => '', (e) => (e as Error).message);
}

/** Makes sure the work of the other computer is in this folder before its chat goes on here. Throws with what to do. */
export async function checkWorkHere(cwd: string, at: WorkAt, from: string): Promise<void> {
  if (!/^[0-9a-f]{40,64}$/.test(at.commit)) throw new Error(`${from} did not say which commit its work is.`);
  const where = folderLabel(cwd);
  const has = async (dir: string, ref: string) => (await runGit(dir, ['merge-base', '--is-ancestor', at.commit, ref], 20_000)).code === 0;
  const wt = worktreeOf(cwd);
  if (!fs.existsSync(cwd)) {
    if (!wt || !fs.existsSync(wt[1])) throw new Error(`The project folder ${wt ? wt[1] : cwd} is not on this computer. Get the project from Git here first (Settings → Devices), then Take over again.`);
    // The worktree is made when the chat starts, from this branch here or on the Git server.
    const branch = `worktree-${wt[2]}`;
    const remote = `refs/remotes/origin/${branch}`;
    const local = `refs/heads/${branch}`;
    if (at.via !== undefined) {
      if (!BRANCH.test(at.via)) throw new Error(`${from} named a branch that is not safe to use.`);
      const g = await runGit(wt[1], ['fetch', '--quiet', 'origin', `+refs/heads/${at.via}:refs/remotes/origin/${at.via}`], 90_000);
      if (g.code !== 0 || !(await has(wt[1], `refs/remotes/origin/${at.via}`))) throw new Error(`The work of ${where} on ${from} did not come here from the Git server (branch ${at.via})${g.code ? `: ${last(g.out)}` : ''}.`);
      const mine = (await runGit(wt[1], ['rev-parse', '--verify', '-q', local], 10_000)).code === 0;
      if (mine && (await has(wt[1], local))) return;
      if (mine && (await runGit(wt[1], ['merge-base', '--is-ancestor', local, at.commit], 20_000)).code !== 0) throw new Error(`The branch ${branch} here has commits of its own, so the work from ${from} is not in it. Merge ${at.commit.slice(0, 12)} into it here first.`);
      // Its own branch again, on the very commit it had there; an older one here goes forward and loses nothing.
      const b = await runGit(wt[1], ['branch', '--no-track', ...(mine ? ['-f'] : []), branch, at.commit], 20_000);
      if (b.code !== 0) throw new Error(`The branch ${branch} could not be made here: ${last(b.out)}`);
      return;
    }
    const f = await runGit(wt[1], ['fetch', '--quiet', 'origin', `+refs/heads/${branch}:${remote}`], 90_000);
    if (f.code !== 0 || !(await has(wt[1], remote))) throw new Error(`The work of ${where} on ${from} did not come here from the Git server${f.code ? `: ${last(f.out)}` : ''}.`);
    if ((await runGit(wt[1], ['rev-parse', '--verify', '-q', local], 10_000)).code !== 0 || (await has(wt[1], local))) return;
    // A branch here that is only behind is brought forward when the worktree is made.
    if ((await runGit(wt[1], ['merge-base', '--is-ancestor', local, remote], 20_000)).code === 0) return;
    throw new Error(`The branch ${branch} here has commits of its own, so the work from ${from} is not in it. Merge origin/${branch} into it here first.`);
  }
  if (await has(cwd, 'HEAD')) return noEditsHere(cwd, from);
  // The work is on the server and this folder is only behind: said with how many commits, and got when the user says so.
  const n = await behindWork(cwd, at);
  if (n) throw new Error(`${where} here (${cwd}) is ${plural(n, 'commit')} behind its Git server. Taking over a chat never pulls by itself: get them here first, then try again.`);
  if (!(await topOf(cwd))) throw new Error(`${cwd} on this computer is not the project's Git copy, so the work from ${from} is not in it. Get the project from Git here first (Settings → Devices).`);
  const here = (await runGit(cwd, ['symbolic-ref', '-q', '--short', 'HEAD'], 10_000)).stdout.trim();
  throw new Error(
    here !== at.branch
      ? `${where} is on ${here ? `the branch ${here}` : 'no branch'} here, and the work from ${from} is on ${at.branch || 'no branch'}. Switch to ${at.branch || 'its commit'} here first.`
      : at.via && BRANCH.test(at.via)
        ? `The work from ${from} (commit ${at.commit.slice(0, 7)}) is not in ${where} here yet. It is in the branch ${at.via} on the Git server: get it with git fetch and git merge ${at.commit.slice(0, 12)} in that folder, then Take over again.`
      : `The work from ${from} (commit ${at.commit.slice(0, 7)}) is not in ${where} here. Look on ${from} whether it is pushed, and get it with git pull here.`,
  );
}
