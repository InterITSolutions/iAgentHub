import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { BackupFile, StorageItem, StorageItemState, StorageState } from '../shared/types';
import { CLAUDE_DIR, CREDENTIALS_PATH } from './paths';

/**
 * Folders of Claude Code that can live in the data folder. Claude Code keeps using its usual path;
 * that path becomes a link (a junction on Windows) to the data folder, so nothing is copied back and forth.
 */
const ITEMS: { key: string; dest: string; label: string; description: string }[] = [
  {
    key: 'projects',
    dest: 'conversations',
    label: 'Conversations and memory',
    description: 'Every conversation with Claude, by project, and what Claude remembers about you and your projects.',
  },
  {
    key: 'file-history',
    dest: 'file-history',
    label: 'File edit history',
    description: 'How files looked before each change Claude made, so you can step back.',
  },
  {
    key: 'skills',
    dest: 'skills',
    label: 'Your skills',
    description: 'Instructions and tools you added to Claude.',
  },
];

/** Single files that can't be linked, so a copy is kept in the data folder. */
const BACKUPS: { file: string; label: string }[] = [
  { file: 'settings.json', label: 'Claude Code settings' },
  { file: 'CLAUDE.md', label: 'Your general instructions for Claude' },
  { file: 'keybindings.json', label: 'Keyboard shortcuts' },
  { file: 'history.jsonl', label: 'History of typed prompts' },
];

const BACKUP_DIR = 'settings-backup';

const sameDir = (a: string, b: string) => {
  const na = path.resolve(a);
  const nb = path.resolve(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
};

async function lstat(p: string): Promise<fs.Stats | null> {
  try {
    return await fsp.lstat(p);
  } catch {
    return null;
  }
}

async function measure(dir: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  const walk = async (d: string) => {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) {
        files++;
        try {
          bytes += (await fsp.stat(p)).size;
        } catch {
          /* gone */
        }
      }
    }
  };
  await walk(dir);
  return { bytes, files };
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

/** Counts Claude Code processes on this computer. */
// A Claude Code process that is a real session. The Chrome extension bridge (--chrome-native-host)
// also runs claude.exe, but never writes conversations, so it does not count.
function isSession(cmd: string) {
  return !/--chrome-native-host/i.test(cmd);
}

export function countClaudeProcesses(): Promise<number> {
  return new Promise((resolve) => {
    // Development aid for testing moves against a fake CLAUDE_CONFIG_DIR while real Claude sessions run.
    if (process.env.IAGENTHUB_TEST_SKIP_PROCESS_CHECK) return resolve(0);
    if (process.platform === 'win32') {
      const ps = "Get-CimInstance Win32_Process -Filter \"Name='claude.exe'\" | ForEach-Object { 'P:' + $_.CommandLine }";
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true }, (err, out) => {
        if (err) return resolve(0);
        resolve(out.split(/\r?\n/).filter((l) => l.startsWith('P:') && isSession(l)).length);
      });
    } else {
      execFile('ps', ['-axo', 'args='], (err, out) => {
        if (err) return resolve(0);
        resolve(
          out
            .split('\n')
            .filter((l) => /(^|\/)claude(\s|$)/.test(l.trim().split(/\s+/)[0] + ' ') && isSession(l)).length,
        );
      });
    }
  });
}

export class StorageManager {
  private lastBackup?: number;
  private copiedAt = new Map<string, number>();
  private timer?: NodeJS.Timeout;

  constructor(public dataDir: string) {}

  get hubDataDir() {
    return path.join(this.dataDir, 'iagenthub');
  }

  get backupDir() {
    return path.join(this.dataDir, BACKUP_DIR);
  }

  private async item(def: (typeof ITEMS)[number], withSizes: boolean): Promise<StorageItem> {
    const localPath = path.join(CLAUDE_DIR, def.key);
    const target = path.join(this.dataDir, def.dest);
    const st = await lstat(localPath);
    let state: StorageItemState = 'missing';
    let realPath = localPath;
    if (st?.isSymbolicLink()) {
      try {
        realPath = await fsp.realpath(localPath);
      } catch {
        realPath = await fsp.readlink(localPath).catch(() => localPath);
      }
      // Compare real paths on both sides; Windows can spell the same folder with short (8.3) or long names.
      const realTarget = await fsp.realpath(target).catch(() => target);
      state = sameDir(realPath, realTarget) ? 'linked' : 'elsewhere';
    } else if (st?.isDirectory()) state = 'local';
    const size = withSizes && state !== 'missing' ? await measure(realPath) : { bytes: 0, files: 0 };
    const oldCopy = await this.findOldCopy(def.key);
    const oldSize = oldCopy && withSizes ? await measure(oldCopy) : undefined;
    return { key: def.key, label: def.label, description: def.description, localPath, realPath, target, state, ...size, oldCopy, oldCopyBytes: oldSize?.bytes };
  }

  private async findOldCopy(key: string): Promise<string | undefined> {
    try {
      const names = (await fsp.readdir(CLAUDE_DIR)).filter((n) => n.startsWith(`${key}.pre-move-`)).sort();
      return names.length ? path.join(CLAUDE_DIR, names[names.length - 1]) : undefined;
    } catch {
      return undefined;
    }
  }

  async state(withSizes = false): Promise<StorageState> {
    const items = await Promise.all(ITEMS.map((d) => this.item(d, withSizes)));
    const backups: BackupFile[] = BACKUPS.map((b) => {
      const source = path.join(CLAUDE_DIR, b.file);
      return { label: b.label, source, copy: path.join(this.backupDir, b.file), exists: fs.existsSync(source), copiedAt: this.copiedAt.get(b.file) };
    });
    return {
      dataDir: this.dataDir,
      dataDirExists: fs.existsSync(this.dataDir),
      claudeDir: CLAUDE_DIR,
      hubDataDir: this.hubDataDir,
      backupDir: this.backupDir,
      credentialsPath: CREDENTIALS_PATH,
      items,
      backups,
      lastBackup: this.lastBackup,
      claudeRunning: await countClaudeProcesses(),
    };
  }

  private def(key: string) {
    const d = ITEMS.find((i) => i.key === key);
    if (!d) throw new Error(`Unknown item: ${key}`);
    return d;
  }

  private async requireClaudeClosed() {
    const n = await countClaudeProcesses();
    if (n > 0)
      throw new Error(
        `Claude Code is still running (${n} ${n === 1 ? 'process' : 'processes'}). Close every Claude session, in iAgentHub and in other terminals, then try again. This includes the Claude conversation you may have open in another window. While Claude runs it writes into these folders.`,
      );
  }

  private async verifySame(a: string, b: string) {
    const [x, y] = await Promise.all([measure(a), measure(b)]);
    if (x.files !== y.files || x.bytes !== y.bytes)
      throw new Error(`The copy doesn't match (${x.files} files / ${x.bytes} B vs ${y.files} / ${y.bytes} B). Nothing was redirected.`);
  }

  private async link(target: string, at: string) {
    await fsp.symlink(target, at, process.platform === 'win32' ? 'junction' : 'dir');
  }

  /** Moves one Claude Code folder into the data folder and leaves a link at the old place. */
  async moveItem(key: string): Promise<StorageState> {
    const def = this.def(key);
    await this.requireClaudeClosed();
    const it = await this.item(def, false);
    if (it.state === 'linked') return this.state(true);
    const target = it.target;
    await fsp.mkdir(this.dataDir, { recursive: true });
    if (fs.existsSync(target) && (await fsp.readdir(target)).length > 0)
      throw new Error(`${target} already has files in it. Empty it or choose another data folder; nothing was changed.`);

    if (it.state === 'missing') {
      await fsp.mkdir(target, { recursive: true });
      await this.link(target, it.localPath);
      this.writeReadme();
      return this.state(true);
    }

    if (it.state === 'elsewhere') {
      // Already linked to an older data folder: copy from there, then point the link here.
      const from = it.realPath;
      await fsp.cp(from, target, { recursive: true, preserveTimestamps: true, errorOnExist: false, force: false });
      await this.verifySame(from, target);
      await fsp.unlink(it.localPath);
      try {
        await this.link(target, it.localPath);
      } catch (e) {
        await this.link(from, it.localPath).catch(() => {});
        throw e;
      }
      this.writeReadme();
      return this.state(true);
    }

    // Rename first: it fails right away if a file in there is still open.
    const old = `${it.localPath}.pre-move-${stamp()}`;
    try {
      await fsp.rename(it.localPath, old);
    } catch (e) {
      throw new Error(`Can't move ${it.localPath}: a file in it is still open. Close every Claude session and try again. (${(e as Error).message})`);
    }
    try {
      await fsp.cp(old, target, { recursive: true, preserveTimestamps: true, errorOnExist: false, force: false });
      await this.verifySame(old, target);
      await this.link(target, it.localPath);
    } catch (e) {
      // Put the original back exactly where it was. The partial copy in the data folder stays for inspection.
      await fsp.unlink(it.localPath).catch(() => {});
      await fsp.rename(old, it.localPath).catch(() => {});
      throw e;
    }
    this.writeReadme();
    return this.state(true);
  }

  /** Copies the data back to the Claude Code folder and removes the link. The data folder copy stays. */
  async moveBack(key: string): Promise<StorageState> {
    const def = this.def(key);
    await this.requireClaudeClosed();
    const it = await this.item(def, false);
    if (it.state !== 'linked' && it.state !== 'elsewhere') return this.state(true);
    const from = it.realPath;
    await fsp.unlink(it.localPath);
    try {
      await fsp.cp(from, it.localPath, { recursive: true, preserveTimestamps: true, errorOnExist: false, force: false });
      await this.verifySame(from, it.localPath);
    } catch (e) {
      await fsp.rm(it.localPath, { recursive: true, force: true }).catch(() => {});
      await this.link(from, it.localPath).catch(() => {});
      throw e;
    }
    return this.state(true);
  }

  /** Deletes the original folder kept on C: after a move. Only on the user's explicit click. */
  async deleteOldCopy(key: string): Promise<StorageState> {
    const old = await this.findOldCopy(this.def(key).key);
    const it = await this.item(this.def(key), false);
    if (!old) return this.state(true);
    if (it.state !== 'linked') throw new Error('The original can only be deleted once the data is in the data folder.');
    await fsp.rm(old, { recursive: true, force: true });
    return this.state(true);
  }

  setDataDir(dir: string) {
    this.dataDir = path.resolve(dir);
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.writeReadme();
  }

  /** Copies the single settings files when they changed. */
  backupNow(): number {
    let copied = 0;
    try {
      fs.mkdirSync(this.backupDir, { recursive: true });
      for (const b of BACKUPS) {
        const src = path.join(CLAUDE_DIR, b.file);
        const dst = path.join(this.backupDir, b.file);
        let s: fs.Stats;
        try {
          s = fs.statSync(src);
        } catch {
          continue;
        }
        let d: fs.Stats | null = null;
        try {
          d = fs.statSync(dst);
        } catch {
          d = null;
        }
        if (!d || d.size !== s.size || Math.abs(d.mtimeMs - s.mtimeMs) > 1000) {
          fs.copyFileSync(src, dst);
          fs.utimesSync(dst, s.atime, s.mtime);
          copied++;
        }
        this.copiedAt.set(b.file, Date.now());
      }
      this.lastBackup = Date.now();
    } catch (e) {
      console.error('[backup] failed', e);
    }
    return copied;
  }

  startBackups() {
    this.backupNow();
    clearInterval(this.timer);
    this.timer = setInterval(() => this.backupNow(), 10 * 60_000);
    this.timer.unref();
  }

  writeReadme() {
    const text = `# Claude data

iAgentHub creates and maintains this folder. Everything in it is part of your backup.

| Folder | What is in it |
|---|---|
| conversations | Every conversation with Claude, and Claude's memory (after "Move to data folder" in iAgentHub) |
| file-history | How files looked before Claude changed them |
| skills | Your skills |
| iagenthub | iAgentHub's instance list and settings |
| ${BACKUP_DIR} | Copies of single settings files (settings.json, CLAUDE.md, prompt history), refreshed every 10 minutes |

How it works: Claude Code still looks in its own folder (${CLAUDE_DIR}), but the folders above are only links
there that lead here. The data is not copied back and forth; it really lives here.

The Claude sign-in (.credentials.json) is deliberately NOT here. It stays on the computer, because anyone who
can see this folder or its cloud backup could use your account with it. On a new computer you just sign in again.

Everything is set up in iAgentHub: Settings > Where data is stored.
`;
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(path.join(this.dataDir, 'README.md'), text, 'utf8');
    } catch {
      /* not fatal */
    }
  }
}
