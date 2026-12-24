import fs from 'node:fs';
import path from 'node:path';
import { HOOK_PORT } from './hooks';

/** At most this many files are carried over, and together at most this much. */
const MAX_FILES = 500;
const MAX_BYTES = 200 * 1024 * 1024;
/** Files changed this much before the chat started still count (clocks, a file saved while it opened). */
const SLACK_MS = 5_000;

const low = (p: string) => (process.platform === 'linux' ? path.resolve(p) : path.resolve(p).toLowerCase());

/** Whether a folder is the shared No project folder (or inside it). */
export function inFolder(dir: string, folder: string): boolean {
  const rel = path.relative(low(folder), low(dir));
  return !rel || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** A name that can be a new project folder; the reason when it can not. */
export function folderNameProblem(raw: string): string | undefined {
  const name = raw.trim();
  if (!name) return 'Give the project a name.';
  if (name.length > 80 || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /^\.|[. ]$/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) return 'This name can not be used for a folder.';
  return undefined;
}

/**
 * The files a chat in the shared No project folder made or changed: the ones it edited (as Undo saw them) and the ones
 * written there since it started. Hidden files and folders (.claude, .git …) stay, they belong to the folder, not the
 * chat. A file another chat there edited, and this one did not, is left out. Paths relative to the folder, sorted.
 */
export function chatFiles(folder: string, since: number, tracked: string[], others: string[] = []): { files: string[]; bytes: number; more: boolean } {
  const found = new Set<string>();
  const mine = new Set(tracked.map(low));
  const theirs = new Set(others.map(low).filter((f) => !mine.has(f)));
  const add = (abs: string) => {
    if (theirs.has(low(abs))) return;
    const rel = path.relative(folder, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return;
    if (rel.split(/[\\/]/).some((part) => part.startsWith('.'))) return;
    found.add(rel);
  };
  for (const f of tracked) {
    try {
      if (fs.statSync(f).isFile()) add(f);
    } catch {
      /* removed since */
    }
  }
  const walk = (dir: string, depth: number) => {
    if (depth > 12 || found.size > MAX_FILES * 4) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile()) {
        try {
          const st = fs.statSync(p);
          if (Math.max(st.mtimeMs, st.birthtimeMs) >= since - SLACK_MS) add(p);
        } catch {
          /* gone */
        }
      }
    }
  };
  walk(folder, 0);
  const all = [...found].sort((a, b) => a.localeCompare(b));
  const files: string[] = [];
  let bytes = 0;
  let more = false;
  for (const rel of all) {
    let size = 0;
    try {
      size = fs.statSync(path.join(folder, rel)).size;
    } catch {
      continue;
    }
    if (files.length >= MAX_FILES || bytes + size > MAX_BYTES) {
      more = true;
      continue;
    }
    files.push(rel);
    bytes += size;
  }
  return { files, bytes, more };
}

/**
 * Copies the files into the project, keeping their folders. A file that is already there is never overwritten: it is
 * left out and named in skipped. The originals stay where they are.
 */
export function copyFiles(from: string, to: string, files: string[]): { copied: string[]; skipped: string[] } {
  const copied: string[] = [];
  const skipped: string[] = [];
  for (const rel of files) {
    const src = path.join(from, rel);
    const dst = path.join(to, rel);
    if (!inFolder(dst, to)) {
      skipped.push(rel);
      continue;
    }
    try {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
      copied.push(rel);
    } catch {
      skipped.push(rel);
    }
  }
  return { copied, skipped };
}

/** The first message of the chat that goes on in the project. */
export function movedPrompt(o: { from: string; folder: string; oldFolder: string; /** It was not in No project: its files stay there. */ outside?: boolean; copied: string[]; skipped: string[]; said: string; file?: string }): string {
  const list = (l: string[]) => l.slice(0, 60).map((f) => `- ${f}`).join('\n') + (l.length > 60 ? `\n- … and ${l.length - 60} more` : '');
  return (
    `The user moved the chat "${o.from}" from ${o.outside ? `the folder ${o.oldFolder}` : "iAgentHub's No project folder"} into the project folder ${o.folder}, so the work goes on here.` +
    (o.outside ? ` Its files were not copied: they are still in ${o.oldFolder}. Read them there when you need them, and ask the user before you copy, change or move any of them.\n` : o.copied.length ? ` These files were copied here from ${o.oldFolder} (the originals stay there):\n${list(o.copied)}\n` : ' No files were copied.\n') +
    (o.skipped.length ? `These were not copied, because a file with that name is already here or it could not be read:\n${list(o.skipped)}\n` : '') +
    (o.said
      ? `\nWhat was said there at the end (the user and the agent, oldest first, long messages shortened):\n\n---\n${o.said}\n---\n`
      : '\nThat chat had no messages yet.\n') +
    (o.file ? `\nThe whole conversation is in the file ${o.file}; read it only if you need more.\n` : '') +
    `\nWork in this folder from now on, not in the old one. Answer with a short summary of where things stand (three to five sentences, in the language the user wrote in), then wait for the user.`
  );
}

/** What the agent of a chat in No project is told: how to move it into a project when the user asks. */
export function moveChatPrompt(win: boolean): string {
  const c = win ? 'curl.exe -s' : 'curl -s';
  const h = win
    ? '-H "X-iAgentHub-Id: $env:IAGENTHUB_ID" -H "X-iAgentHub-Chats: $env:IAGENTHUB_CHATS_TOKEN"'
    : '-H "X-iAgentHub-Id: $IAGENTHUB_ID" -H "X-iAgentHub-Chats: $IAGENTHUB_CHATS_TOKEN"';
  return (
    ` This chat works in iAgentHub's shared No project folder. When the user asks to move it into a project (for example "move this into the project Backup"), ` +
    `write {"project":"<its name>"} (or {"newProject":"<name>"} for a new one) to a file, then ${c} -X POST http://127.0.0.1:${HOOK_PORT}/chats/move ${h} --data-binary "@<file>". ` +
    'The user confirms it in iAgentHub; then the files this chat made are copied there and a new chat goes on there with this conversation. Do not move files yourself for that.'
  );
}
