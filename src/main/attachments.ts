import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/** A bigger file is not taken: the agent would have to work on the user's own file instead of a copy. */
const MAX_COPY = 200 * 1024 * 1024;
export const MAX_FILES = 20;
const KEEP_MS = 30 * 24 * 3600 * 1000;

export interface Attached {
  /** The id of the chat they are for: its folder has that name. */
  id: string;
  /** The first message with the files named in it. */
  prompt: string;
}

const inside = (dir: string, f: string) => {
  const r = path.relative(dir, f);
  return !!r && !r.startsWith('..') && !path.isAbsolute(r);
};

/**
 * Files the user adds to the first message of a new chat. A file of the project is named where it is; any other is
 * copied into a folder of the chat's own, which the agent may read without asking, so it gets nothing else of the
 * folder the file came from (Downloads, the desktop).
 */
export async function attachFiles(root: string, files: string[], project: string | undefined, pasted: string, prompt = ''): Promise<Attached> {
  const list = [...new Set(files.map((f) => path.resolve(f)))];
  if (list.length > MAX_FILES) throw new Error(`At most ${MAX_FILES} files can go with the first message.`);
  const id = randomUUID();
  const dir = path.join(root, id);
  const lines: string[] = [];
  try {
    for (const f of list) {
      const st = await fs.promises.stat(f).catch(() => null);
      if (!st) throw new Error(`This file is not there any more: ${f}`);
      if (project && inside(path.resolve(project), f)) {
        lines.push(`- ${f}`);
        continue;
      }
      if (!st.isFile()) {
        lines.push(`- ${f} (${st.isDirectory() ? 'my own folder' : 'the original'}, not a copy: change nothing in it unless I ask for that)`);
        continue;
      }
      if (st.size > MAX_COPY) throw new Error(`${path.basename(f)} is larger than 200 MB, so it can not be added. Remove it here and write in the task where it is.`);
      await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
      // An agent takes a file with one of these names, in a folder it may read, for its own instructions.
      const base = path.basename(f).replace(/[\x00-\x1f]/g, '');
      const { name, ext } = path.parse(/^(agents|claude|gemini)(\.local|\.override)?\.md$/i.test(base) ? `file-${base}` : base);
      let to = path.join(dir, name + ext);
      for (let i = 2; fs.existsSync(to); i++) to = path.join(dir, `${name}-${i}${ext}`);
      await fs.promises.copyFile(f, to, fs.constants.COPYFILE_FICLONE);
      lines.push(inside(pasted, f) ? `- ${to}` : `- ${to} (a copy of ${f})`);
    }
  } catch (e) {
    await dropFiles(root, id);
    throw e;
  }
  const what = prompt.trim();
  return {
    id,
    prompt: what
      ? `${what}\n\nFiles I added for this:\n${lines.join('\n')}`
      : `Look at the files I added, tell me in a few words what is in each, and wait for what I want to do with them.\n${lines.join('\n')}`,
  };
}

/** Copies more files into the folder of a chat that runs, and gives where they are. */
export async function addFiles(root: string, id: string, files: string[]): Promise<string[]> {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('This chat can not take files.');
  const dir = path.join(root, id);
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  const out: string[] = [];
  for (const f of files) {
    const base = path.basename(f).replace(/[\x00-\x1f]/g, '');
    // An agent takes a file with one of these names for its own instructions.
    const { name, ext } = path.parse(/^(agents|claude|gemini)(\.local|\.override)?\.md$/i.test(base) ? `file-${base}` : base);
    let to = path.join(dir, name + ext);
    for (let i = 2; fs.existsSync(to); i++) to = path.join(dir, `${name}-${i}${ext}`);
    await fs.promises.copyFile(f, to, fs.constants.COPYFILE_EXCL);
    out.push(to);
  }
  return out;
}

/** The folder with the files of a chat, when it has one. */
export function filesOf(root: string, id: string): string | undefined {
  const dir = path.join(root, id);
  return fs.existsSync(dir) ? dir : undefined;
}

const goneFile = (root: string, id: string) => path.join(root, `${id}.gone`);

/** Writes down that a chat left the list now, when it has copies. Done before it returns, so also right before a quit. */
export function markGone(root: string, id: string) {
  try {
    if (fs.existsSync(path.join(root, id))) fs.writeFileSync(goneFile(root, id), String(Date.now()));
  } catch {
    /* the next cleaning writes it */
  }
}

/** Removes the copies of a chat. */
export async function dropFiles(root: string, id: string) {
  await fs.promises.rm(path.join(root, id), { recursive: true, force: true }).catch(() => {});
  await fs.promises.rm(goneFile(root, id), { force: true }).catch(() => {});
}

/**
 * Removes the copies of chats that are gone from the list for a month (see markGone). One without a time, for example
 * after a crash, gets it now: never early.
 */
export async function cleanAttached(root: string, listed: { has(id: string): boolean }) {
  for (const it of await fs.promises.readdir(root, { withFileTypes: true }).catch(() => [] as fs.Dirent[])) {
    if (!it.isDirectory() || !/^[0-9a-f-]{36}$/.test(it.name)) continue;
    const mark = goneFile(root, it.name);
    if (listed.has(it.name)) {
      await fs.promises.rm(mark, { force: true }).catch(() => {});
      continue;
    }
    const since = Number(await fs.promises.readFile(mark, 'utf8').catch(() => ''));
    if (!since) await fs.promises.writeFile(mark, String(Date.now())).catch(() => {});
    else if (since < Date.now() - KEEP_MS) await dropFiles(root, it.name);
  }
}
