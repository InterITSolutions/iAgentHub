import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { CodexUpdateState } from '../shared/types';
import { CODEX_SCRIPT, codexCommand, codexState, refreshPath } from './setup';

const EVERY = 6 * 3600_000;

export function newerVersion(a: string, b: string): boolean {
  const pa = a.replace(/^[^\d]*/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.replace(/^[^\d]*/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
}

/** How Codex was installed, so it is updated the same way. */
export function codexInstaller(file: string | undefined, platform = process.platform): CodexUpdateState['how'] {
  if (!file) return undefined;
  const f = file.replace(/\\/g, '/').toLowerCase();
  if (platform === 'win32') {
    if (f.includes('/winget/')) return 'winget';
    if (f.endsWith('.cmd') || f.includes('/npm/')) return 'npm';
    return undefined;
  }
  if (f.includes('/homebrew/') || f.includes('/cellar/') || (platform !== 'linux' && f.startsWith('/usr/local/bin/'))) return 'brew';
  if (f.includes('/node_modules/') || f.includes('/.npm') || f.includes('/nvm/')) return 'npm';
  if (platform === 'linux') {
    if (f.includes('/linuxbrew/')) return 'brew';
    try {
      const real = fs.realpathSync(file);
      if (real.includes('/node_modules/')) return 'npm';
    } catch {
      /* judged by its place */
    }
    return f.includes('/.local/bin/') ? 'openai' : undefined;
  }
  return 'brew';
}

function updateCommand(how: CodexUpdateState['how']): { file: string; args: string[] } | null {
  const win = process.platform === 'win32';
  if (how === 'winget') return { file: 'winget', args: ['upgrade', '--id', 'OpenAI.Codex', '-e', '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements'] };
  if (how === 'openai') return { file: '/bin/bash', args: ['-c', `set -o pipefail; curl -fsSL ${CODEX_SCRIPT} | CODEX_NON_INTERACTIVE=1 bash`] };
  if (how === 'brew') return { file: 'brew', args: ['upgrade', 'codex'] };
  if (how === 'npm') return { file: win ? 'npm.cmd' : 'npm', args: ['install', '-g', '@openai/codex@latest'] };
  return null;
}

/** Codex came with npm into a folder of root (Linux): this user can not replace it there. */
export function npmNeedsRoot(file: string | undefined): boolean {
  if (process.platform !== 'linux' || !file) return false;
  try {
    const parts = fs.realpathSync(file).split('/node_modules/');
    if (parts.length < 2) return false;
    fs.accessSync(parts[0] + '/node_modules', fs.constants.W_OK);
    return false;
  } catch {
    return true;
  }
}

/** The version winget offers for Codex; winget gets new versions days after GitHub. Undefined when it can not tell. */
function wingetOffers(): Promise<string | undefined> {
  return new Promise((resolve) => {
    let out = '';
    let p: ReturnType<typeof spawn>;
    try {
      p = spawn('winget', ['show', '--id', 'OpenAI.Codex', '-e', '--source', 'winget', '--accept-source-agreements', '--disable-interactivity'], { windowsHide: true });
    } catch {
      return resolve(undefined);
    }
    const timer = setTimeout(() => p.kill(), 60_000);
    p.stdout?.on('data', (b: Buffer) => (out += b.toString('utf8')));
    p.on('error', () => resolve(undefined));
    p.on('close', () => {
      clearTimeout(timer);
      // "Version: 0.174.0" (the label is in the system's language).
      resolve(/^\s*[\p{L} ]{2,24}:\s*v?(\d+\.\d+\.\d+)\s*$/mu.exec(out)?.[1]);
    });
  });
}

/** winget's exit codes are HRESULTs; shown the way winget documents them. */
export function exitText(code: number | null): string {
  if (code === null) return 'it was stopped';
  const hex = code < 0 || code > 0x7fffffff ? '0x' + (code >>> 0).toString(16).toUpperCase() : '';
  const known: Record<string, string> = {
    '0x8A15002B': 'winget has no newer Codex yet',
    '0x8A150014': 'winget can not find Codex',
    '0x8A15010D': 'Codex is running, so it can not be replaced',
    '0x8A150056': 'the installer is in use',
  };
  return hex ? (known[hex] ? `${known[hex]} (${hex})` : `code ${hex}`) : `code ${code}`;
}

type Deps = {
  enabled: () => boolean;
  /** Codex instances open in iAgentHub; on Windows their program can not be replaced while they run. */
  openCodex: () => number;
  /** Codex's own note of the newest version (it checks too). */
  versionFile: string;
  /** Where the version last told about is kept, so each one is told once. */
  stateFile: string;
};

/** Looks for a newer Codex CLI and updates it the way it was installed. */
export class CodexUpdater extends EventEmitter {
  private st: CodexUpdateState = { available: false, checkedAt: 0 };
  private timer?: NodeJS.Timeout;

  constructor(private d: Deps) {
    super();
    setTimeout(() => this.d.enabled() && void this.check(), 30_000).unref();
    this.timer = setInterval(() => this.d.enabled() && void this.check(), EVERY);
    this.timer.unref();
  }

  state(): CodexUpdateState {
    return { ...this.st };
  }

  private set(patch: Partial<CodexUpdateState>) {
    this.st = { ...this.st, ...patch };
    this.emit('changed', this.state());
  }

  private async latest(): Promise<string | undefined> {
    try {
      const res = await fetch('https://api.github.com/repos/openai/codex/releases/latest', {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'iAgentHub' },
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) {
        const tag = String(((await res.json()) as { tag_name?: string }).tag_name ?? '');
        const v = /(\d+\.\d+\.\d+)/.exec(tag)?.[1];
        if (v) return v;
      }
    } catch {
      /* offline: Codex's own note below */
    }
    try {
      const j = JSON.parse(fs.readFileSync(this.d.versionFile, 'utf8')) as { latest_version?: string };
      return typeof j.latest_version === 'string' && /^\d+\.\d+\.\d+/.test(j.latest_version) ? j.latest_version : undefined;
    } catch {
      return undefined;
    }
  }

  async check(): Promise<CodexUpdateState> {
    try {
      const cs = await codexState();
      if (!cs.installed) {
        this.set({ installed: undefined, latest: undefined, available: false, checkedAt: Date.now(), how: undefined, error: undefined });
        return this.state();
      }
      const installed = /(\d+\.\d+\.\d+)/.exec(cs.version ?? '')?.[1];
      const how = codexInstaller(codexCommand()?.file);
      let latest = await this.latest();
      // Installed with winget: only what winget offers can be installed that way; GitHub is days ahead of it.
      if (how === 'winget' && latest && installed && newerVersion(latest, installed)) {
        const offered = await wingetOffers();
        if (offered) latest = newerVersion(latest, offered) ? offered : latest;
      }
      const available = !!(installed && latest && newerVersion(latest, installed));
      this.set({ installed, latest, available, checkedAt: Date.now(), how, error: undefined });
      if (available && latest && this.told() !== latest) {
        this.remember(latest);
        this.emit('notify', this.state());
      }
    } catch (e) {
      this.set({ checkedAt: Date.now(), error: `Could not check for a new Codex: ${(e as Error).message}` });
    }
    return this.state();
  }

  private told(): string {
    try {
      return String((JSON.parse(fs.readFileSync(this.d.stateFile, 'utf8')) as { told?: string }).told ?? '');
    } catch {
      return '';
    }
  }

  private remember(v: string) {
    try {
      fs.mkdirSync(path.dirname(this.d.stateFile), { recursive: true });
      fs.writeFileSync(this.d.stateFile, JSON.stringify({ told: v }), 'utf8');
    } catch {
      /* told again next time */
    }
  }

  /** Updates Codex with the tool that installed it, and streams its output. */
  async update(log: (l: string) => void): Promise<CodexUpdateState> {
    if (this.st.updating) throw new Error('Codex is being updated already.');
    if (!this.st.checkedAt) await this.check();
    const how = this.st.how ?? codexInstaller(codexCommand()?.file);
    const cmd = updateCommand(how);
    if (!cmd) throw new Error('iAgentHub can not tell how Codex was installed. Update it the way you installed it.');
    if (how === 'npm' && npmNeedsRoot(codexCommand()?.file)) throw new Error('Codex was installed for the whole computer. Let an administrator run: sudo npm install -g @openai/codex@latest');
    const open = this.d.openCodex();
    if (process.platform === 'win32' && open > 0)
      throw new Error(`Close the ${open === 1 ? 'Codex instance' : `${open} Codex instances`} first: Windows can not replace Codex while it runs. You can continue ${open === 1 ? 'it' : 'them'} after the update.`);
    this.set({ updating: true, error: undefined });
    try {
      await new Promise<void>((resolve, reject) => {
        log(`> ${cmd.file} ${cmd.args.join(' ')}`);
        const p = spawn(cmd.file, cmd.args, { windowsHide: true, shell: cmd.file.endsWith('.cmd'), env: process.env });
        const onData = (b: Buffer) => {
          for (const l of b.toString('utf8').split(/\r?\n|\r/)) {
            const t = l.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim();
            if (t && !/^[\s█▒░\-\\|/]+$/.test(t) && !/^[\d.]+ ?[KMG]?B \/ /.test(t)) log(t);
          }
        };
        p.stdout.on('data', onData);
        p.stderr.on('data', onData);
        p.on('error', reject);
        p.on('close', (code) => (code === 0 ? resolve() : reject(Object.assign(new Error(`The update stopped: ${exitText(code)}.`), { code }))));
      });
      refreshPath();
    } catch (e) {
      // The installer can end with an error although Codex is up to date (winget: "no newer version"). Look first.
      refreshPath();
      this.set({ updating: false });
      const st = await this.check();
      if (st.installed && !st.available) {
        log(`Codex is ${st.installed}, the newest ${how === 'winget' ? 'winget offers' : 'there is'}.`);
        return st;
      }
      this.set({ updating: false, error: (e as Error).message });
      throw e;
    }
    this.set({ updating: false });
    const st = await this.check();
    log(st.available ? `Codex is still ${st.installed}. Try again, or update it the way you installed it.` : `Codex is ${st.installed} now.`);
    return st;
  }
}
