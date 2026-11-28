import fs from 'node:fs/promises';
import path from 'node:path';
import type { ProjectInfo } from '../shared/types';

/** Subfolders of the projects folder. Hidden folders and worktree folders are left out. */
export async function listProjects(root: string): Promise<ProjectInfo[]> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: ProjectInfo[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name.startsWith('$') || /\.radne-kopije$/i.test(e.name)) continue;
    const p = path.join(root, e.name);
    let mtime = 0;
    let isGit = false;
    try {
      mtime = (await fs.stat(p)).mtimeMs;
    } catch {
      continue;
    }
    try {
      await fs.stat(path.join(p, '.git'));
      isGit = true;
    } catch {
      isGit = false;
    }
    out.push({ name: e.name, path: p, git: isGit, mtime });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'sr'));
}
