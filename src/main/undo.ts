import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { UndoStep } from '../shared/types';

const MAX_FILE = 20 * 1024 * 1024;
const MAX_STEPS = 40;
const MAX_TOTAL = 500 * 1024 * 1024;
const MAX_AGE = 30 * 24 * 3600_000;

interface FileRec {
  path: string;
  /** Saved content before the step (its SHA-256), or null when the file did not exist. */
  before: string | null;
  /** SHA-256 after the last edit of the step; null when the file was gone; missing when no edit finished. */
  after?: string | null;
  /** Not saved (too large or unreadable), so it can not be put back. */
  skipped?: boolean;
}

interface StepRec {
  id: string;
  at: number;
  prompt: string;
  files: FileRec[];
  undone?: boolean;
  /** This step is itself an undo. */
  undo?: boolean;
}

const same = (a: string, b: string) => (process.platform === 'linux' ? a === b : a.toLowerCase() === b.toLowerCase());
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/**
 * What the files looked like before each request, so one step can be taken back without Git.
 * Kept in the app folder of this computer, never synced: the contents can be private.
 */
export class UndoStore {
  private steps = new Map<string, StepRec[]>();
  private prompt = new Map<string, { at: number; text: string; open?: StepRec }>();
  private blobs: string;

  constructor(
    private dir: string,
    private trash: (file: string) => Promise<void>,
  ) {
    this.blobs = path.join(dir, 'files');
    setTimeout(() => this.prune(), 60_000).unref();
  }

  private indexFile(id: string) {
    return path.join(this.dir, `${id.replace(/[^\w-]/g, '_')}.json`);
  }

  private load(id: string): StepRec[] {
    let l = this.steps.get(id);
    if (!l) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.indexFile(id), 'utf8')) as StepRec[];
        l = Array.isArray(raw) ? raw.filter((s) => s && typeof s.id === 'string' && Array.isArray(s.files)) : [];
      } catch {
        l = [];
      }
      this.steps.set(id, l);
    }
    return l;
  }

  private save(id: string) {
    const l = this.load(id);
    while (l.length > MAX_STEPS) l.shift();
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.indexFile(id), JSON.stringify(l), 'utf8');
    } catch (e) {
      console.error('[undo] save failed', e);
    }
  }

  private keep(buf: Buffer): string {
    const h = sha(buf);
    const f = path.join(this.blobs, h);
    if (!fs.existsSync(f)) {
      fs.mkdirSync(this.blobs, { recursive: true });
      fs.writeFileSync(f, buf);
    }
    return h;
  }

  /** Current content: its hash and bytes, null when the file is not there, undefined when it can not be read or is too large. */
  private now(file: string): { hash: string; buf: Buffer } | null | undefined {
    let st: fs.Stats;
    try {
      st = fs.statSync(file);
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined;
    }
    if (!st.isFile() || st.size > MAX_FILE) return undefined;
    try {
      const buf = fs.readFileSync(file);
      return { hash: sha(buf), buf };
    } catch {
      return undefined;
    }
  }

  /** A new request: what changes from now on is one step. */
  begin(id: string, text: string) {
    this.prompt.set(id, { at: Date.now(), text: text.slice(0, 300) });
  }

  /** Right before an edit. */
  before(id: string, file: string) {
    try {
      let p = this.prompt.get(id);
      if (!p) this.prompt.set(id, (p = { at: Date.now(), text: '' }));
      if (p.open?.files.some((f) => same(f.path, file))) return;
      const cur = this.now(file);
      const rec: FileRec = { path: file, before: cur ? this.keep(cur.buf) : null, ...(cur === undefined ? { skipped: true } : {}) };
      const l = this.load(id);
      if (!p.open) {
        p.open = { id: randomUUID(), at: p.at, prompt: p.text, files: [] };
        l.push(p.open);
      }
      p.open.files.push(rec);
      this.save(id);
    } catch (e) {
      console.error('[undo]', e);
    }
  }

  /** Right after an edit. */
  after(id: string, file: string) {
    const rec = this.prompt.get(id)?.open?.files.find((f) => same(f.path, file));
    if (!rec) return;
    const cur = this.now(file);
    if (cur === undefined) rec.skipped = true;
    else rec.after = cur === null ? null : cur.hash;
    this.save(id);
  }

  /** Every file the chat edited, in any step that was not taken back. */
  files(id: string): string[] {
    const out = new Set<string>();
    for (const st of this.load(id)) if (!st.undone && !st.undo) for (const f of st.files) out.add(f.path);
    return [...out];
  }

  /** Steps with real changes, newest first. */
  list(id: string): UndoStep[] {
    return this.load(id)
      .map((s) => ({
        id: s.id,
        at: s.at,
        prompt: s.prompt,
        files: s.files.filter((f) => f.skipped || (f.after !== undefined && f.after !== f.before)).map((f) => ({ path: f.path, kind: f.before === null ? ('new' as const) : ('edited' as const), skipped: f.skipped })),
        undone: s.undone,
        undo: s.undo,
      }))
      .filter((s) => s.files.length)
      .reverse();
  }

  /** Puts the files of one step back. All of them or none: a file changed since then stops it. */
  async undo(id: string, stepId: string): Promise<UndoStep[]> {
    const l = this.load(id);
    const step = l.find((s) => s.id === stepId);
    if (!step) throw new Error('This step is no longer kept.');
    const todo = step.files.filter((f) => f.skipped || (f.after !== undefined && f.after !== f.before));
    const name = (f: FileRec) => path.basename(f.path);
    const big = todo.filter((f) => f.skipped);
    if (big.length) throw new Error(`Not kept, so it can not be put back: ${big.map(name).join(', ')} (larger than 20 MB or not readable).`);
    const cur = todo.map((f) => ({ f, now: this.now(f.path) }));
    const later = cur.filter(({ f, now }) => now === undefined || (now === null ? null : now.hash) !== f.after);
    if (later.length) throw new Error(`Changed after this step: ${later.map(({ f }) => name(f)).join(', ')}. Undo the later steps first, newest first.`);
    const missing = todo.filter((f) => f.before !== null && !fs.existsSync(path.join(this.blobs, f.before)));
    if (missing.length) throw new Error(`The earlier content is no longer kept: ${missing.map(name).join(', ')}.`);
    // What is there now is kept first, so the undo can be taken back too.
    const back: StepRec = { id: randomUUID(), at: Date.now(), prompt: step.prompt, undo: !step.undo, files: cur.map(({ f, now }) => ({ path: f.path, before: now ? this.keep(now.buf) : null, after: f.before })) };
    l.push(back);
    step.undone = true;
    this.save(id);
    const p = this.prompt.get(id);
    if (p) p.open = undefined;
    for (const f of todo) {
      if (f.before === null) {
        if (fs.existsSync(f.path)) await this.trash(f.path);
      } else {
        fs.mkdirSync(path.dirname(f.path), { recursive: true });
        fs.writeFileSync(f.path, fs.readFileSync(path.join(this.blobs, f.before)));
      }
    }
    return this.list(id);
  }

  /** Steps older than a month go, and the oldest ones when it gets too much. Only copies made here, never the files themselves. */
  prune(now = Date.now()) {
    try {
      const ids = fs.readdirSync(this.dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
      const size = new Map<string, number>();
      for (const f of fs.existsSync(this.blobs) ? fs.readdirSync(this.blobs) : []) size.set(f, fs.statSync(path.join(this.blobs, f)).size);
      const all = ids.flatMap((id) => this.load(id).map((s) => ({ id, s }))).sort((a, b) => b.s.at - a.s.at);
      const used = new Set<string>();
      let total = 0;
      const drop = new Set<StepRec>();
      for (const { s } of all) {
        const need = s.files.map((f) => f.before).filter((h): h is string => !!h && !used.has(h));
        const bytes = need.reduce((n, h) => n + (size.get(h) ?? 0), 0);
        if (now - s.at > MAX_AGE || total + bytes > MAX_TOTAL) {
          drop.add(s);
          continue;
        }
        need.forEach((h) => used.add(h));
        total += bytes;
      }
      for (const id of ids) {
        const l = this.load(id);
        const left = l.filter((s) => !drop.has(s));
        if (left.length === l.length) continue;
        this.steps.set(id, left);
        if (left.length) this.save(id);
        else fs.rmSync(this.indexFile(id), { force: true });
      }
      for (const f of size.keys()) if (!used.has(f)) fs.rmSync(path.join(this.blobs, f), { force: true });
    } catch {
      /* nothing kept yet */
    }
  }
}
