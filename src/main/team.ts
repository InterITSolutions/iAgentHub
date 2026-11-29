import path from 'node:path';
import type { BranchInfo, HubSession } from '../shared/types';
import { git } from './git';

const same = (a: string, b: string) => {
  const n = (x: string) => path.resolve(x).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
};

const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);

/** Where an instance works, on which branch, and how far it is from the branch it started from. */
export async function branchInfo(s: HubSession): Promise<BranchInfo> {
  const folder = s.worktreePath || s.cwd;
  const info: BranchInfo = { hubId: s.id, name: s.name || s.aiTitle || path.basename(folder), agent: s.agent ?? 'claude', alive: s.alive, folder, ownCopy: false, ahead: 0, behind: 0, changedFiles: 0, uncommitted: 0, merged: false };
  try {
    const top = (await git(folder, ['rev-parse', '--show-toplevel'])).trim();
    const common = (await git(folder, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
    const root = path.basename(common) === '.git' ? path.dirname(common) : top;
    info.repoRoot = root;
    info.ownCopy = !same(top, root);
    info.branch = (await git(folder, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    info.base = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    info.uncommitted = lines(await git(folder, ['status', '--porcelain'])).length;
    if (info.ownCopy && info.branch && info.base && info.branch !== 'HEAD') {
      info.ahead = Number((await git(root, ['rev-list', '--count', `${info.base}..${info.branch}`])).trim()) || 0;
      info.behind = Number((await git(root, ['rev-list', '--count', `${info.branch}..${info.base}`])).trim()) || 0;
      info.changedFiles = lines(await git(root, ['diff', '--name-only', `${info.base}...${info.branch}`])).length;
      // Merged: its last commit is part of a merge on the base branch (a new branch with no commits is not).
      if (info.ahead === 0) {
        const tip = (await git(root, ['rev-parse', info.branch])).trim();
        // Only the second parent of a merge is the branch that came in; the first is the base itself.
        const mergedIn = lines(await git(root, ['log', info.base, '--merges', '--format=%P', '-n', '200'])).flatMap((l) => l.split(' ').slice(1));
        info.merged = mergedIn.includes(tip);
      }
    }
  } catch (e) {
    info.error = /not a git repository/i.test((e as Error).message) ? 'Not a Git project.' : (e as Error).message;
  }
  return info;
}

/** Merges an instance's branch into the branch the project folder is on. Stops without changing anything on a conflict. */
export async function mergeBranch(s: HubSession): Promise<BranchInfo> {
  const b = await branchInfo(s);
  if (b.error) throw new Error(b.error);
  if (!b.ownCopy || !b.branch || !b.base || !b.repoRoot) throw new Error('This instance works in the project folder itself, so there is nothing to merge.');
  if (b.uncommitted) throw new Error(`${b.name} has ${b.uncommitted} change${b.uncommitted === 1 ? ' that is' : 's that are'} not committed yet. Ask it to commit first.`);
  if (!b.ahead) throw new Error('Nothing new on this branch.');
  const dirty = lines(await git(b.repoRoot, ['status', '--porcelain', '--untracked-files=no']));
  if (dirty.length) throw new Error(`The project folder has ${dirty.length} uncommitted change${dirty.length === 1 ? '' : 's'} on ${b.base}. Commit or put them aside first.`);
  try {
    await git(b.repoRoot, ['merge', '--no-ff', '--no-edit', '-m', `Merge ${b.branch} (${b.name})`, b.branch], 120_000);
  } catch (e) {
    let files: string[] = [];
    try {
      files = lines(await git(b.repoRoot, ['diff', '--name-only', '--diff-filter=U']));
      await git(b.repoRoot, ['merge', '--abort']);
    } catch {
      /* nothing to undo */
    }
    throw new Error(
      files.length
        ? `It conflicts with ${b.base} in ${files.slice(0, 5).join(', ')}${files.length > 5 ? '…' : ''}. Nothing was changed. Ask the instance to bring its branch up to date, then merge again.`
        : `The merge did not work: ${(e as Error).message}`,
    );
  }
  return branchInfo(s);
}

/** Removes a closed instance's working copy and its branch. Without force, Git refuses when work would be lost. */
export async function removeCopy(s: HubSession, force: boolean): Promise<void> {
  if (s.alive) throw new Error('Close the instance first.');
  const b = await branchInfo(s);
  if (b.error) throw new Error(b.error);
  if (!b.ownCopy || !b.repoRoot) throw new Error('This instance has no working copy of its own.');
  // Nothing is touched when work would be lost, unless the person said so.
  if (!force && b.uncommitted) throw new Error(`It has ${b.uncommitted} change${b.uncommitted === 1 ? ' that is' : 's that are'} not committed. Remove anyway to throw ${b.uncommitted === 1 ? 'it' : 'them'} away.`);
  if (!force && b.ahead) throw new Error(`Its branch ${b.branch} has ${b.ahead} commit${b.ahead === 1 ? ' that is' : 's that are'} not merged. Merge first, or remove anyway to throw ${b.ahead === 1 ? 'it' : 'them'} away.`);
  await git(b.repoRoot, ['worktree', 'remove', ...(force ? ['--force'] : []), b.folder], 60_000);
  if (b.branch && b.branch !== b.base && b.branch !== 'HEAD') await git(b.repoRoot, ['branch', force ? '-D' : '-d', b.branch]);
}
