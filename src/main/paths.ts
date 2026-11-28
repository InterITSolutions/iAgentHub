import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Claude Code's own folder. CLAUDE_CONFIG_DIR moves it, otherwise ~/.claude. */
export const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
export const PROJECTS_DIR = path.join(CLAUDE_DIR, 'projects');
export const SETTINGS_PATH = path.join(CLAUDE_DIR, 'settings.json');
export const CREDENTIALS_PATH = path.join(CLAUDE_DIR, '.credentials.json');

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Where the data folder starts out. It can be moved in Settings. */
export function defaultDataDir(): string {
  return path.join(os.homedir(), 'Documents', 'iAgentHub');
}

/** Where the new-instance window looks for projects. It can be changed in Settings. */
export function defaultProjectsRoot(): string {
  const docs = path.join(os.homedir(), 'Documents');
  return isDir(docs) ? docs : os.homedir();
}
