import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FolderCheck } from '../shared/types';
import { folderNameProblem } from './moveChat';

/**
 * What the folder written in New instance is: there, a file, or one that can be made. Just a name, without a path, means
 * a folder in the projects folder. Nothing is made here.
 */
export function checkFolder(raw: string, root: string): FolderCheck {
  let text = raw.trim();
  // Copied from Explorer it comes in quotes.
  if (/^".+"$/.test(text)) text = text.slice(1, -1).trim();
  if (!text) return { path: '', exists: false, problem: 'Write a folder.' };
  if (/^~(?=[\\/]|$)/.test(text)) text = path.join(os.homedir(), text.slice(1));
  // "D:name" means a folder relative to wherever that drive stands; nobody means that.
  if (process.platform === 'win32' && /^[a-z]:(?![\\/]|$)/i.test(text)) return { path: text, exists: false, problem: `Write ${text.slice(0, 2)}\\ and then the folder.` };
  if (process.platform === 'win32' && /^[a-z]:$/i.test(text)) text += '\\';
  const full = path.isAbsolute(text) ? path.resolve(text) : path.resolve(root, text);
  const st = stat(full);
  if (st) return st.isDirectory() ? { path: full, exists: true } : { path: full, exists: false, problem: 'This is a file, not a folder.' };
  // Up to the first folder that is there: everything below it would be made.
  const missing: string[] = [];
  let at = full;
  for (;;) {
    const up = path.dirname(at);
    if (up === at) return { path: full, exists: false, problem: `${at} is not there on this computer.` };
    missing.unshift(path.basename(at));
    at = up;
    const s = stat(at);
    if (!s) continue;
    if (!s.isDirectory()) return { path: full, exists: false, problem: `${at} is a file, not a folder.` };
    break;
  }
  const bad = missing.find((n) => folderNameProblem(n));
  if (bad !== undefined) return { path: full, exists: false, problem: `"${bad}" can not be used as a folder name.` };
  return { path: full, exists: false, inside: at, missing };
}

/** Makes that folder, with the ones above it that are missing. One that is there already is fine. */
export function makeFolder(raw: string, root: string): FolderCheck {
  const c = checkFolder(raw, root);
  if (c.exists) return c;
  if (c.problem) throw new Error(c.problem);
  fs.mkdirSync(c.path, { recursive: true });
  return { path: c.path, exists: true };
}

function stat(p: string): fs.Stats | undefined {
  try {
    return fs.statSync(p, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}
