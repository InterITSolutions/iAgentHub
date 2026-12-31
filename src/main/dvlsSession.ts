import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

export type HelperResult = { ok: boolean; error?: string; code?: string; [k: string]: unknown };

/** How long the user may take in the browser; Devolutions Server itself often ends it sooner. */
const SIGN_IN_MS = 10 * 60_000;

/**
 * One sign-in to a Devolutions Server: a helper that signed in through the user's browser and stays open. The sign-in
 * is only in its memory, so it ends with it, and no password or key ever reaches iAgentHub. Several requests run in it
 * at the same time. It never opens the browser again by itself.
 */
export class DvlsSession {
  private p: ChildProcessWithoutNullStreams;
  private buf = '';
  private n = 0;
  private waiting = new Map<string, { done: (r: HelperResult) => void; link?: (url: string) => void }>();
  private why = 'The sign-in to Devolutions Server has ended.';
  alive = true;
  private leaving = false;

  /** ended: the helper is gone without stop(). */
  constructor(pwsh: string, helperFile: string, readonly url: string, private ended: () => void) {
    this.p = spawn(pwsh, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helperFile, 'session'], { windowsHide: true });
    this.p.stdout.setEncoding('utf8');
    this.p.stdout.on('data', (s: string) => this.read(s));
    this.p.stderr.on('data', () => undefined);
    this.p.stdin.on('error', () => undefined);
    this.p.on('error', () => this.gone());
    this.p.on('close', () => this.gone());
  }

  private read(s: string) {
    this.buf += s;
    let nl: number;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!line.startsWith('@@HUB@@')) continue;
      let r: HelperResult & { rid?: string; link?: string };
      try {
        r = JSON.parse(line.slice(7)) as typeof r;
      } catch {
        continue;
      }
      const { rid = '', ...rest } = r;
      const w = this.waiting.get(rid);
      if (!w) continue;
      if (typeof r.link === 'string') w.link?.(r.link);
      else w.done(rest);
    }
  }

  private gone() {
    if (!this.alive) return;
    this.alive = false;
    this.fail();
    this.ended();
  }

  private fail() {
    for (const w of [...this.waiting.values()]) w.done({ ok: false, error: this.why, code: 'source-auth' });
  }

  /** Ends the sign-in and everything that still runs in it. */
  stop(why?: string) {
    if (!this.alive) return;
    this.alive = false;
    if (why) this.why = why;
    this.fail();
    try {
      this.p.stdin.end();
      this.p.kill();
    } catch {
      /* already gone */
    }
  }

  /** Takes nothing new; what already runs on a server is finished first, then the sign-in ends. */
  retire(why?: string) {
    if (why) this.why = why;
    this.leaving = true;
    if (!this.waiting.size) this.stop();
  }

  private send(input: Record<string, unknown>, timeoutMs: number, late: (rid: string) => void, link?: (url: string) => void): Promise<HelperResult> {
    if (!this.alive || this.leaving) return Promise.resolve({ ok: false, error: this.why, code: 'source-auth' });
    return new Promise((resolve) => {
      const rid = String(++this.n);
      const t = setTimeout(() => {
        late(rid);
        done({ ok: false, error: 'It took too long and was stopped.', code: 'timeout' });
      }, timeoutMs);
      const done = (r: HelperResult) => {
        clearTimeout(t);
        this.waiting.delete(rid);
        resolve(r);
        if (this.leaving && !this.waiting.size) this.stop();
      };
      this.waiting.set(rid, { done, link });
      this.p.stdin.write(JSON.stringify({ ...input, rid, source: { kind: 'dvls', url: this.url } }) + '\n', 'utf8');
    });
  }

  /** Opens the sign-in page in the browser, waits for the user, and reads the list. link: its address, where the helper can not open it. */
  signIn(link: (url: string) => void): Promise<HelperResult> {
    return this.send({ action: 'signin' }, SIGN_IN_MS, () => this.stop('The sign-in took too long, so it was stopped.'), (u) => {
      let ok = false;
      try {
        ok = /^https?:$/.test(new URL(u).protocol);
      } catch {
        /* not an address */
      }
      if (ok) link(u);
    });
  }

  /** One request; past its time only that one is stopped, the sign-in stays. */
  call(input: Record<string, unknown>, timeoutMs: number): Promise<HelperResult> {
    return this.send(input, timeoutMs, (rid) => this.p.stdin.write(JSON.stringify({ action: 'cancel', rid }) + '\n', 'utf8'));
  }
}
