import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Schedule } from '../shared/types';

/** A run that was due while the app was closed still starts if it is at most this late. */
const GRACE = 60 * 60_000;

function at(day: Date, time: string): Date {
  const [h, m] = time.split(':').map((x) => parseInt(x, 10));
  const d = new Date(day);
  d.setHours(Number.isFinite(h) ? h : 9, Number.isFinite(m) ? m : 0, 0, 0);
  return d;
}

/** The last moment the schedule was due, at or before now. */
function lastDue(s: Schedule, now: Date): number | undefined {
  const w = s.when;
  if (w.kind === 'once') {
    if (!w.date) return undefined;
    const t = at(new Date(`${w.date}T00:00:00`), w.time).getTime();
    return t <= now.getTime() ? t : undefined;
  }
  for (let back = 0; back < 8; back++) {
    const day = new Date(now);
    day.setDate(now.getDate() - back);
    if (w.kind === 'weekly' && !(w.days ?? []).includes(day.getDay())) continue;
    const t = at(day, w.time).getTime();
    if (t <= now.getTime()) return t;
  }
  return undefined;
}

/** The next moment it is due, for the list. */
export function nextDue(s: Schedule, now = new Date()): number | undefined {
  if (!s.enabled) return undefined;
  const w = s.when;
  if (w.kind === 'once') {
    if (!w.date) return undefined;
    const t = at(new Date(`${w.date}T00:00:00`), w.time).getTime();
    return t > now.getTime() ? t : undefined;
  }
  for (let ahead = 0; ahead < 8; ahead++) {
    const day = new Date(now);
    day.setDate(now.getDate() + ahead);
    if (w.kind === 'weekly' && !(w.days ?? []).includes(day.getDay())) continue;
    const t = at(day, w.time).getTime();
    if (t > now.getTime()) return t;
  }
  return undefined;
}

/**
 * Tasks that start an instance at a set time while iAgentHub is running,
 * e.g. "every weekday at 08:00, review yesterday's changes".
 */
export class ScheduleManager extends EventEmitter {
  private list: Schedule[] = [];
  /** Id of this computer (Settings → Devices). A task set to run on another computer is only shown here. */
  device = '';

  constructor(
    private file: string,
    private run: (s: Schedule) => string,
  ) {
    super();
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Schedule[];
      this.list = Array.isArray(raw) ? raw : [];
    } catch {
      this.list = [];
    }
    setInterval(() => this.tick(), 30_000).unref();
    setTimeout(() => this.tick(), 20_000).unref();
  }

  all(): Schedule[] {
    return this.list.map((s) => ({ ...s, nextRun: nextDue(s) }));
  }

  private save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.list, null, 2), 'utf8');
    } catch (e) {
      console.error('[schedules] save failed', e);
    }
    this.emit('changed', this.all());
  }

  saveOne(input: Schedule): Schedule[] {
    const time = /^\d{1,2}:\d{2}$/.test(input.when?.time ?? '') ? input.when.time : '09:00';
    const kind = input.when?.kind === 'weekly' || input.when?.kind === 'once' ? input.when.kind : 'daily';
    if (!String(input.cwd ?? '').trim()) throw new Error('Choose the project folder.');
    if (!String(input.task ?? '').trim()) throw new Error('Write the task.');
    if (kind === 'weekly' && !(input.when.days ?? []).length) throw new Error('Pick at least one day.');
    if (kind === 'once' && !/^\d{4}-\d{2}-\d{2}$/.test(input.when.date ?? '')) throw new Error('Pick the date.');
    const s: Schedule = {
      id: input.id || randomUUID(),
      name: String(input.name ?? '').trim().slice(0, 80) || String(input.task).trim().split('\n')[0].slice(0, 60),
      cwd: String(input.cwd).trim(),
      agent: input.agent === 'codex' ? 'codex' : 'claude',
      task: String(input.task).trim().slice(0, 20_000),
      worktree: !!input.worktree,
      enabled: input.enabled !== false,
      when: { kind, time, days: kind === 'weekly' ? [...new Set(input.when.days)].filter((d) => d >= 0 && d <= 6).sort() : undefined, date: kind === 'once' ? input.when.date : undefined },
      lastRun: this.list.find((x) => x.id === input.id)?.lastRun,
      lastResult: this.list.find((x) => x.id === input.id)?.lastResult,
      device: typeof input.device === 'string' && input.device ? input.device : this.list.find((x) => x.id === input.id)?.device || this.device || undefined,
    };
    // A changed time should not count as missed right away.
    if (!input.id) s.lastRun = Date.now();
    const i = this.list.findIndex((x) => x.id === s.id);
    if (i >= 0) this.list[i] = s;
    else this.list.push(s);
    this.save();
    return this.all();
  }

  remove(id: string): Schedule[] {
    this.list = this.list.filter((s) => s.id !== id);
    this.save();
    return this.all();
  }

  /** Tasks as another computer gets them; one without a computer runs on this one. */
  syncItems(): { items: Record<string, unknown> } {
    const items: Record<string, unknown> = {};
    for (const s of this.list) {
      const { nextRun: _n, ...rest } = s;
      items[s.id] = { ...rest, device: s.device || this.device };
    }
    return { items };
  }

  /** Tasks from another computer. */
  applySynced(set: Record<string, Schedule>, del: string[]): string[] {
    const done: string[] = [];
    for (const [id, s] of Object.entries(set)) {
      if (!s || typeof s.task !== 'string' || !s.when) continue;
      const clean: Schedule = { ...s, id, agent: s.agent === 'codex' ? 'codex' : 'claude', nextRun: undefined };
      const i = this.list.findIndex((x) => x.id === id);
      if (i >= 0) this.list[i] = clean;
      else this.list.push(clean);
      done.push(id);
    }
    for (const id of del) {
      this.list = this.list.filter((x) => x.id !== id);
      done.push(id);
    }
    if (done.length) this.save();
    return done;
  }

  runNow(id: string): Schedule[] {
    const s = this.list.find((x) => x.id === id);
    if (!s) throw new Error('This scheduled task no longer exists.');
    this.start(s);
    return this.all();
  }

  private start(s: Schedule) {
    s.lastRun = Date.now();
    try {
      const id = this.run(s);
      s.lastResult = 'Started';
      this.emit('started', s, id);
    } catch (e) {
      s.lastResult = `Did not start: ${(e as Error).message}`;
      this.emit('failed', s, s.lastResult);
    }
    if (s.when.kind === 'once') s.enabled = false;
    this.save();
  }

  private tick() {
    const now = new Date();
    for (const s of this.list) {
      if (!s.enabled) continue;
      if (s.device && this.device && s.device !== this.device) continue;
      const due = lastDue(s, now);
      if (due === undefined) continue;
      if ((s.lastRun ?? 0) >= due) continue;
      if (now.getTime() - due > GRACE) {
        // Missed by more than an hour (the app was closed): wait for the next time.
        s.lastRun = due;
        s.lastResult = `Missed at ${new Date(due).toLocaleString()} (iAgentHub was not running)`;
        this.save();
        continue;
      }
      this.start(s);
    }
  }
}
