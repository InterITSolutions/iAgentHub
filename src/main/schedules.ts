import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { SavedWorkflow, Schedule } from '../shared/types';
import { isNetworkPath } from './media';
import { asAgent } from '../shared/agents';

/** A run that was due while the app was closed still starts if it is at most this late (unless the task says otherwise). */
const GRACE_MIN = 60;
/** How late a task may say it still starts: 15 minutes to a day. */
export const clampGrace = (n: unknown): number | undefined => {
  const v = Math.round(Number(n));
  return Number.isFinite(v) && v > 0 ? Math.min(1440, Math.max(15, v)) : undefined;
};

function at(day: Date, time: string): Date {
  const [h, m] = time.split(':').map((x) => parseInt(x, 10));
  const d = new Date(day);
  d.setHours(Number.isFinite(h) ? h : 9, Number.isFinite(m) ? m : 0, 0, 0);
  return d;
}

/** Days of the month 1–31; a day a month does not have (30 in February) runs on its last day. */
export function cleanDates(list: unknown): number[] {
  return [...new Set((Array.isArray(list) ? list : []).map(Number).filter((d) => Number.isInteger(d) && d >= 1 && d <= 31))].sort((a, b) => a - b);
}

/** Whether a repeating task is due on that day (ignoring the time). */
export function dueOn(w: Schedule['when'], day: Date): boolean {
  if (w.kind === 'weekly') return (w.days ?? []).includes(day.getDay());
  if (w.kind === 'monthly') {
    const last = new Date(day.getFullYear(), day.getMonth() + 1, 0).getDate();
    return (w.dates ?? []).some((d) => Math.min(d, last) === day.getDate());
  }
  return true;
}

/** How many days to look back or ahead for the last or next run. */
const span = (w: Schedule['when']) => (w.kind === 'monthly' ? 63 : 8);

/** The last moment the schedule was due, at or before now. */
function lastDue(s: Schedule, now: Date): number | undefined {
  const w = s.when;
  if (w.kind === 'once') {
    if (!w.date) return undefined;
    const t = at(new Date(`${w.date}T00:00:00`), w.time).getTime();
    return t <= now.getTime() ? t : undefined;
  }
  for (let back = 0; back < span(w); back++) {
    const day = new Date(now);
    day.setDate(now.getDate() - back);
    if (!dueOn(w, day)) continue;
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
  for (let ahead = 0; ahead < span(w); ahead++) {
    const day = new Date(now);
    day.setDate(now.getDate() + ahead);
    if (!dueOn(w, day)) continue;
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
    private workflow?: { file: string; get(id: string): SavedWorkflow },
  ) {
    super();
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Schedule[];
      this.list = Array.isArray(raw) ? raw.filter((s) => !s?.workflowId) : [];
    } catch {
      this.list = [];
    }
    // Older versions treat every entry in schedules.json as a chat prompt.
    if (workflow) {
      try {
        const local = JSON.parse(fs.readFileSync(workflow.file, 'utf8')) as Schedule[];
        if (Array.isArray(local)) this.list.push(...local.filter((s) => typeof s?.workflowId === 'string' && s.workflowId && s.when));
      } catch { /* no local workflow schedules yet */ }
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
      fs.writeFileSync(this.file, JSON.stringify(this.list.filter((s) => !s.workflowId), null, 2), 'utf8');
      if (this.workflow) {
        const triggers = this.list.filter((s) => s.workflowId);
        if (triggers.length || fs.existsSync(this.workflow.file)) {
          fs.mkdirSync(path.dirname(this.workflow.file), { recursive: true });
          fs.writeFileSync(this.workflow.file, JSON.stringify(triggers, null, 2), 'utf8');
        }
      }
    } catch (e) {
      console.error('[schedules] save failed', e);
    }
    this.emit('changed', this.all());
  }

  /** One task with only valid values, whether it was typed here or comes from another computer. */
  private clean(input: Schedule): Schedule {
    const time = /^\d{1,2}:\d{2}$/.test(input.when?.time ?? '') ? input.when.time : '09:00';
    const kind = input.when?.kind === 'weekly' || input.when?.kind === 'once' || input.when?.kind === 'monthly' ? input.when.kind : 'daily';
    if (!String(input.cwd ?? '').trim()) throw new Error('Choose the project folder.');
    if (!String(input.task ?? '').trim()) throw new Error('Write the task.');
    if (kind === 'weekly' && !(input.when.days ?? []).length) throw new Error('Pick at least one day.');
    if (kind === 'monthly' && !cleanDates(input.when.dates).length) throw new Error('Pick at least one day of the month.');
    if (kind === 'once' && !/^\d{4}-\d{2}-\d{2}$/.test(input.when.date ?? '')) throw new Error('Pick the date.');
    const s: Schedule = {
      id: input.id || randomUUID(),
      name: String(input.name ?? '').trim().slice(0, 80) || String(input.task).trim().split('\n')[0].slice(0, 60),
      cwd: String(input.cwd).trim(),
      agent: asAgent(input.agent),
      task: String(input.task).trim().slice(0, 20_000),
      worktree: !!input.worktree,
      enabled: input.enabled !== false,
      when: { kind, time, days: kind === 'weekly' ? [...new Set(input.when.days)].filter((d) => d >= 0 && d <= 6).sort() : undefined, date: kind === 'once' ? input.when.date : undefined, dates: kind === 'monthly' ? cleanDates(input.when.dates) : undefined },
    };
    const by = input.createdBy;
    if (by && typeof by.id === 'string' && by.id) s.createdBy = { id: by.id.slice(0, 80), name: String(by.name ?? '').slice(0, 80) };
    // A task the user set to go on in the same chat keeps that chat; turned off, the next run starts a new one.
    if (input.sameChat && input.when?.kind !== 'once' && !by) s.sameChat = true;
    if (typeof input.resume === 'string' && input.resume && (by || s.sameChat)) s.resume = input.resume.slice(0, 80);
    const grace = clampGrace(input.graceMinutes);
    if (grace) s.graceMinutes = grace;
    return s;
  }

  saveOne(input: Schedule): Schedule[] {
    const old = this.list.find((x) => x.id === input.id);
    if (input.workflowId) {
      if (input.createdBy || old?.createdBy) throw new Error('A chat cannot schedule a workflow.');
      // Turning it off must still work after a deletion or a peer edit.
      if (old?.workflowId === input.workflowId && input.enabled === false) {
        input = { ...input, cwd: old.cwd, task: old.task };
      } else {
        const w = this.workflow?.get(input.workflowId);
        if (!w) throw new Error('Choose an existing workflow.');
        if (w.from) throw new Error('Run or edit this workflow on this computer first.');
        if (!w.cwd) throw new Error('Choose a fixed project in the workflow before scheduling it.');
        input = { ...input, cwd: w.cwd, task: w.name };
      }
      input = {
        ...input,
        device: this.device, worktree: false, sameChat: false, resume: undefined,
      };
    }
    const s = this.clean(input);
    if (input.workflowId) s.workflowId = input.workflowId;
    s.lastRun = old?.lastRun;
    s.lastResult = old?.lastResult;
    // Saved again by the user: it waits for its next time, whether it was missed or not.
    s.missedAt = undefined;
    s.device = typeof input.device === 'string' && input.device ? input.device : old?.device || this.device || undefined;
    if (!s.workflowId && old?.localCwd && old.cwd === s.cwd) s.localCwd = old.localCwd;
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
      // A peer (including older versions) must never turn a trigger into a chat.
      if (s.workflowId) continue;
      const { nextRun: _n, localCwd: _l, ...rest } = s;
      items[s.id] = { ...rest, device: s.device || this.device };
    }
    return { items };
  }

  /** Tasks from another computer, checked the same way as one typed here. */
  applySynced(set: Record<string, Schedule>, del: string[], ctx?: { mapCwd(cwd: string): string | null; peerName: string }): string[] {
    const done: string[] = [];
    for (const [id, s] of Object.entries(set)) {
      if (!s || typeof s.task !== 'string' || !s.when) continue;
      const i = this.list.findIndex((x) => x.id === id);
      const old = i >= 0 ? this.list[i] : undefined;
      if (s.workflowId || old?.workflowId) continue;
      // It runs only on the computer it names; one that names none would run everywhere.
      const device = typeof s.device === 'string' && s.device ? s.device : old?.device;
      if (!device) continue;
      let clean: Schedule;
      try {
        clean = this.clean({ ...s, id });
      } catch {
        continue;
      }
      clean.device = device;
      // A run noted here is never forgotten, so the task does not start a second time.
      const run = Math.max(old?.lastRun ?? 0, typeof s.lastRun === 'number' && s.lastRun <= Date.now() ? s.lastRun : 0);
      clean.lastRun = run || undefined;
      clean.lastResult = run && run === old?.lastRun ? old.lastResult : typeof s.lastResult === 'string' ? s.lastResult.slice(0, 500) : undefined;
      const here = !!this.device && device === this.device;
      if (here) {
        // Never due for a time before it came here.
        if (!old && !clean.lastRun) clean.lastRun = Date.now();
        // Written on another computer: the same project's folder here.
        if (!isNetworkPath(clean.cwd) && !fs.existsSync(clean.cwd)) clean.localCwd = ctx?.mapCwd(clean.cwd) || undefined;
      }
      if (old) this.list[i] = clean;
      else this.list.push(clean);
      done.push(id);
      if (here && clean.enabled && old?.device !== this.device) this.emit('arrived', clean, ctx?.peerName ?? 'another computer');
    }
    for (const id of del) {
      if (this.list.some((x) => x.id === id && x.workflowId)) continue;
      this.list = this.list.filter((x) => x.id !== id);
      done.push(id);
    }
    if (done.length) this.save();
    return done;
  }

  /** The tasks a chat asked for. */
  madeBy(chatId: string): Schedule[] {
    return this.all().filter((s) => s.createdBy?.id === chatId);
  }

  /** The user saw that it was missed: it waits for its next time. */
  dismissMissed(id: string): Schedule[] {
    const s = this.list.find((x) => x.id === id);
    if (s?.missedAt) {
      s.missedAt = undefined;
      this.save();
    }
    return this.all();
  }

  runNow(id: string): Schedule[] {
    const s = this.list.find((x) => x.id === id);
    if (!s) throw new Error('This scheduled task no longer exists.');
    this.start(s);
    return this.all();
  }

  private start(s: Schedule) {
    s.lastRun = Date.now();
    s.missedAt = undefined;
    let started = false;
    try {
      const id = this.run(s);
      s.lastResult = 'Started';
      started = true;
      // The first run's chat (or a new one, when that chat was gone) is where the next run goes on.
      if (s.sameChat && id) s.resume = id;
      this.emit('started', s, id);
    } catch (e) {
      s.lastResult = `Did not start: ${(e as Error).message}`;
      this.emit('failed', s, s.lastResult);
    }
    if (s.when.kind === 'once') {
      // A task for one time is done once it started: its chat shows what it did. One that did not start stays, turned off, so the user sees why.
      if (started) this.list = this.list.filter((x) => x !== s);
      else s.enabled = false;
    }
    this.save();
  }

  /** Tasks for one time that started before this version, still in the list turned off: they are done. */
  private dropDone(): boolean {
    const before = this.list.length;
    this.list = this.list.filter((s) => !(s.when.kind === 'once' && !s.enabled && s.lastResult === 'Started' && (!s.device || !this.device || s.device === this.device)));
    return this.list.length !== before;
  }

  private tick() {
    const now = new Date();
    const missed: Schedule[] = [];
    if (this.device && this.dropDone()) this.save();
    for (const s of this.list) {
      if (!s.enabled) continue;
      if (s.device && this.device && s.device !== this.device) continue;
      const due = lastDue(s, now);
      if (due === undefined) continue;
      if ((s.lastRun ?? 0) >= due) continue;
      if (now.getTime() - due > (s.graceMinutes ?? GRACE_MIN) * 60_000) {
        // Missed by more than it may be late (the app was closed): the user is told and can start it; else it waits for the next time.
        s.lastRun = due;
        s.missedAt = due;
        s.lastResult = `Missed at ${new Date(due).toLocaleString()} (iAgentHub was not running)`;
        missed.push(s);
        this.save();
        continue;
      }
      this.start(s);
    }
    if (missed.length) this.emit('missed', missed.map((x) => ({ ...x })));
  }
}
