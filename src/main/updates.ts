import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { app, shell } from 'electron';
import type { UpdateState } from '../shared/types';
import { lastUpdateProblem, replaceableApp, saysReady, stageMacUpdate, swapWhenClosed } from './macUpdate';

/** Where new versions are published. */
const REPO = 'InterITSolutions/iAgentHub';
const EVERY = 6 * 3600_000;

function newer(a: string, b: string): boolean {
  const pa = a.replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
}

interface Release {
  tag_name: string;
  html_url: string;
  body?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets: { name: string; browser_download_url: string; size: number; digest?: string }[];
}

/** Looks for a newer release on GitHub and installs it: on Windows with its installer, on a Mac by replacing the app. */
export class UpdateChecker extends EventEmitter {
  private st: UpdateState;
  private asset?: { name: string; url: string; size: number; sha256?: string };
  private timer?: NodeJS.Timeout;
  /** Why the last update did not work, shown until the next try. */
  private problem?: string;
  private installing?: Promise<UpdateState>;
  /** The installed app, when it can be replaced by itself on this Mac. */
  private readonly macApp = process.platform === 'darwin' && app.isPackaged ? replaceableApp(process.execPath) : null;
  private readonly note = path.join(app.getPath('userData'), 'update-problem.txt');
  private readonly runs = path.join(app.getPath('userData'), 'update-runs.txt');

  constructor(private enabled: () => boolean) {
    super();
    this.st = { current: app.getVersion(), available: false, checkedAt: 0, canInstall: process.platform === 'win32' || process.platform === 'darwin', restarts: process.platform === 'win32' || !!this.macApp };
    const problem = lastUpdateProblem(this.note);
    if (problem) this.st.error = this.problem = `The last update did not work. ${problem}`;
    setTimeout(() => this.enabled() && void this.check().catch(() => {}), 15_000).unref();
    this.timer = setInterval(() => this.enabled() && void this.check().catch(() => {}), EVERY);
    this.timer.unref();
  }

  /** The window is there: this version works, so the one before it is not needed any more. */
  ready() {
    if (this.macApp) saysReady(this.runs, this.st.current, this.macApp);
  }

  state(): UpdateState {
    return { ...this.st };
  }

  private set(patch: Partial<UpdateState>) {
    this.st = { ...this.st, ...patch };
    this.emit('changed', this.state());
  }

  private pickAsset(r: Release) {
    const a = r.assets;
    let hit: Release['assets'][number] | undefined;
    if (process.platform === 'win32') hit = a.find((x) => /Setup-.*\.exe$/i.test(x.name));
    else if (process.platform === 'darwin') hit = a.find((x) => x.name.endsWith(`-${process.arch === 'arm64' ? 'arm64' : 'x64'}.dmg`));
    return hit ? { name: hit.name, url: hit.browser_download_url, size: hit.size, sha256: /^sha256:([0-9a-f]{64})$/i.exec(hit.digest ?? '')?.[1]?.toLowerCase() } : undefined;
  }

  async check(): Promise<UpdateState> {
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'iAgentHub' },
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status === 404) {
        this.set({ checkedAt: Date.now(), available: false, latest: undefined, error: undefined });
        return this.state();
      }
      if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
      const r = (await res.json()) as Release;
      const latest = r.tag_name.replace(/^v/, '');
      this.asset = this.pickAsset(r);
      this.set({ checkedAt: Date.now(), latest, available: newer(latest, this.st.current), notes: r.body?.slice(0, 4000), url: r.html_url, error: this.problem, canInstall: !!this.asset });
    } catch (e) {
      this.set({ checkedAt: Date.now(), error: `Could not check for a new version: ${(e as Error).message}` });
    }
    return this.state();
  }

  /**
   * Downloads the new version and installs it. `beforeQuit` runs right before the app closes for it. On a Mac where the
   * app can not be replaced by itself (it runs from the disk image, or the folder is not the user's), the image opens.
   */
  install(beforeQuit: () => void): Promise<UpdateState> {
    this.installing ??= this.installNow(beforeQuit).finally(() => (this.installing = undefined));
    return this.installing;
  }

  private async installNow(beforeQuit: () => void): Promise<UpdateState> {
    if (!this.st.available) await this.check();
    if (!this.st.available) throw new Error('This is already the newest version.');
    if (!this.asset) {
      if (this.st.url) await shell.openExternal(this.st.url);
      return this.state();
    }
    const dir = path.join(os.tmpdir(), 'iagenthub-update');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, path.basename(this.asset.name));
    this.problem = undefined;
    this.set({ downloading: 0, error: undefined });
    try {
      const res = await fetch(this.asset.url, { headers: { 'User-Agent': 'iAgentHub' }, redirect: 'follow' });
      if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}).`);
      const total = Number(res.headers.get('content-length')) || this.asset.size || 0;
      const out = fs.createWriteStream(file);
      let got = 0;
      let lastPct = -1;
      const hash = createHash('sha256');
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length;
        hash.update(value);
        if (!out.write(value)) await new Promise((r) => out.once('drain', r));
        const pct = total ? Math.floor((got / total) * 100) : 0;
        if (pct !== lastPct) {
          lastPct = pct;
          this.set({ downloading: pct });
        }
      }
      await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
      if (total && got < total) throw new Error('The download stopped before it was complete. Try again.');
      if (this.asset.sha256 && hash.digest('hex') !== this.asset.sha256) throw new Error('The downloaded file is not the one that was published. Try again.');
    } catch (e) {
      this.set({ downloading: undefined, error: (e as Error).message });
      throw e;
    }
    this.set({ downloading: 100 });
    if (process.platform === 'win32') {
      // The installer replaces the app; it starts once this one has closed.
      spawn(file, [], { detached: true, stdio: 'ignore' }).unref();
      beforeQuit();
      setTimeout(() => app.quit(), 500);
    } else if (this.macApp) {
      try {
        const staged = await stageMacUpdate(file, this.macApp, this.st.latest!);
        swapWhenClosed({ pid: process.pid, app: this.macApp, staged, note: this.note, ready: this.runs, attempt: `${this.st.latest} ${randomUUID()}` });
      } catch (e) {
        console.error('[update]', (e as Error).message);
        this.set({ downloading: undefined, error: `It could not be installed by itself: ${(e as Error).message} The disk image was opened instead: drag iAgentHub to Applications.` });
        await shell.openPath(file);
        return this.state();
      }
      beforeQuit();
      setTimeout(() => app.quit(), 300);
      // The new version waits until this one is gone: something that keeps it open must not hold that up.
      setTimeout(() => app.exit(0), 10_000);
    } else {
      await shell.openPath(file);
      this.set({ downloading: undefined });
    }
    return this.state();
  }
}
