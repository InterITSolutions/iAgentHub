import fs from 'node:fs';
import path from 'node:path';
import type { AgentKind, HubSession, Schedule } from '../shared/types';
import { HOOK_PORT } from './hooks';
import { clampGrace, cleanDates, nextDue } from './schedules';
import { asAgent } from '../shared/agents';

/**
 * Scheduled tasks a chat asks for (/schedules/...), approved by the user: they run at their time also after iAgentHub,
 * Windows or the computer started again, unlike an agent's own scheduling, which ends with its terminal.
 */

/** Longest task a chat may plan: the approval window shows all of it. */
export const MAX_TASK = 4000;
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** What every chat that may plan tasks is told. */
export function schedulesPrompt(): string {
  const win = process.platform === 'win32';
  const c = win ? 'curl.exe -s' : 'curl -s';
  const h = win
    ? '-H "X-iAgentHub-Id: $env:IAGENTHUB_ID" -H "X-iAgentHub-Schedule: $env:IAGENTHUB_SCHEDULE_TOKEN"'
    : '-H "X-iAgentHub-Id: $IAGENTHUB_ID" -H "X-iAgentHub-Schedule: $IAGENTHUB_SCHEDULE_TOKEN"';
  const u = `http://127.0.0.1:${HOOK_PORT}/schedules`;
  return (
    ' iAgentHub can start a task at a set time, also after iAgentHub, Windows or the computer started again. ' +
    'When the user asks for something at a set time (a post at 15:03, a check every morning), plan it with iAgentHub, never with your own scheduling (CronCreate, /loop or a sleep), which ends with this terminal. ' +
    `Write the request as JSON to a file, then ${c} -X POST ${u}/new ${h} --data-binary "@<file>". ` +
    'Format: {"name":"X post","when":{"kind":"once","date":"2026-12-17","time":"15:03"},"task":"what to do","resume":true}. ' +
    '"kind" is once (with "date"), daily, weekly with "days" (0 = Sunday, or "mon", "tue"…), or monthly with "dates" (days of the month 1–31; 31 runs on the last day of shorter months); "time" is HH:MM, local time of this computer. ' +
    '"resume": true continues this same chat at that time, with the task as a message, so everything said here is still known; false starts a new chat in this folder that gets only the task. ' +
    `Write the task so it stands on its own: exactly what to do, which files, and what the user already approved (at most ${MAX_TASK} characters; put longer instructions in a file and name it). ` +
    '"graceMinutes" (15 to 1440, 60 when left out) is how late it may still start when iAgentHub was not running at that time; when it is later, the user is told and can start it. ' +
    'The user approves it in a window that shows all of it; the answer says whether it was planned. ' +
    `See the tasks you planned: ${c} ${u}/list ${h}. Remove one: ${c} -X POST ${u}/delete ${h} -H "X-Id: <id>".`
  );
}

export type PlanAsk = { name: string; when: Schedule['when']; whenText: string; task: string; resume: boolean; cwd: string; agent: AgentKind; graceMinutes: number };

/** A chat's request for a scheduled task, checked. */
export function parsePlan(me: HubSession, body: string, now = new Date()): { ok: true; plan: PlanAsk } | { ok: false; text: string } {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(body || '{}') as Record<string, unknown>;
  } catch {
    return { ok: false, text: 'The request is not valid JSON. Write it to a file and send it with --data-binary "@<file>".' };
  }
  const w = (raw.when && typeof raw.when === 'object' ? raw.when : raw) as Record<string, unknown>;
  const kind = String(w.kind ?? 'once');
  if (!['once', 'daily', 'weekly', 'monthly'].includes(kind)) return { ok: false, text: '"when.kind" is once, daily, weekly or monthly.' };
  const time = String(w.time ?? '').trim();
  if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(time)) return { ok: false, text: '"when.time" is HH:MM (24 hours, local time of this computer).' };
  const when: Schedule['when'] = { kind: kind as Schedule['when']['kind'], time: time.padStart(5, '0') };
  if (kind === 'once') {
    const date = String(w.date ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, text: '"when.date" is YYYY-MM-DD for a task that runs once.' };
    const at = new Date(`${date}T${when.time}:00`);
    if (!(at.getTime() > now.getTime() + 60_000)) return { ok: false, text: 'That time is over (or within a minute). Choose a later one.' };
    if (at.getTime() - now.getTime() > 366 * 86_400_000) return { ok: false, text: 'That is more than a year ahead. Choose a nearer time.' };
    when.date = date;
  }
  if (kind === 'weekly') {
    const list = Array.isArray(w.days) ? w.days : [];
    const days = [
      ...new Set(
        list
          .map((d) => (typeof d === 'number' ? d : DAY_NAMES.indexOf(String(d).trim().toLowerCase().slice(0, 3))))
          .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6),
      ),
    ].sort();
    if (!days.length) return { ok: false, text: '"when.days" lists the days for a weekly task: 0 = Sunday … 6 = Saturday, or "mon", "tue"….' };
    when.days = days;
  }
  if (kind === 'monthly') {
    const dates = cleanDates(w.dates);
    if (!dates.length) return { ok: false, text: '"when.dates" lists the days of the month for a monthly task: 1 … 31 (31 runs on the last day of shorter months).' };
    when.dates = dates;
  }
  const task = String(raw.task ?? '').trim();
  if (!task) return { ok: false, text: '"task" is empty: write what is to be done, so that it stands on its own.' };
  if (task.length > MAX_TASK) return { ok: false, text: `"task" is longer than ${MAX_TASK} characters. Put the long part in a file and name the file in the task.` };
  const name = String(raw.name ?? '').trim().slice(0, 80) || task.split('\n')[0].slice(0, 60);
  const mine: AgentKind = asAgent(me.agent);
  const resume = raw.resume === true;
  const agent: AgentKind = resume ? mine : asAgent(raw.agent, mine);
  let cwd = me.worktreePath || me.cwd;
  if (raw.cwd !== undefined && String(raw.cwd).trim()) {
    if (resume) return { ok: false, text: '"cwd" can not be set with "resume": the task goes on in this chat, in its folder.' };
    cwd = path.resolve(String(raw.cwd).trim());
    let ok = false;
    try {
      ok = fs.statSync(cwd).isDirectory();
    } catch {
      ok = false;
    }
    if (!ok) return { ok: false, text: `The folder ${cwd} does not exist.` };
  }
  const graceMinutes = raw.graceMinutes === undefined ? 60 : clampGrace(raw.graceMinutes);
  if (!graceMinutes) return { ok: false, text: '"graceMinutes" is 15 to 1440.' };
  return { ok: true, plan: { name, when, whenText: whenText(when), task, resume, cwd, agent, graceMinutes } };
}

const DAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function whenText(w: Schedule['when']): string {
  if (w.kind === 'daily') return `every day at ${w.time}`;
  if (w.kind === 'monthly') return `every month on day ${(w.dates ?? []).join(', ')} at ${w.time}`;
  if (w.kind === 'weekly') {
    const d = (w.days ?? []).join(',');
    return `${d === '1,2,3,4,5' ? 'every weekday' : d === '0,6' ? 'every weekend day' : `every ${(w.days ?? []).map((x) => DAY_LABELS[x]).join(', ')}`} at ${w.time}`;
  }
  const at = new Date(`${w.date}T${w.time}:00`);
  return `${at.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} at ${w.time}`;
}

/** What a chat gets about its own tasks (/schedules/list). */
export function listForChat(list: Schedule[]): string {
  return JSON.stringify(
    list.map((s) => ({
      id: s.id,
      name: s.name,
      when: whenText(s.when),
      nextRun: nextDue(s) ? new Date(nextDue(s)!).toISOString() : undefined,
      continuesThisChat: !!s.resume,
      enabled: s.enabled,
      lastRun: s.lastRun ? new Date(s.lastRun).toISOString() : undefined,
      lastResult: s.lastResult,
      missed: !!s.missedAt,
    })),
    null,
    2,
  );
}

/** The message a chat gets when its own task's time has come (resume). */
export function dueMessage(s: Schedule): string {
  if (s.sameChat && !s.createdBy)
    return (
      `Scheduled task "${s.name}", which the user set in iAgentHub to run in this same chat each time: its time (${s.when.time}) has come again. ` +
      `Do it now. What this chat found before is still here: say also what changed since the last time. The task:\n\n${s.task}`
    );
  return (
    `Scheduled task "${s.name}", which you planned with iAgentHub and the user approved: its time (${s.when.time}) has come. ` +
    `Do it now. The task, as it was planned:\n\n${s.task}`
  );
}

/** A scheduled task that was to continue a chat, started in a new one: it says so. */
export function withoutContext(s: Schedule, why: string): string {
  if (s.sameChat && !s.createdBy) return `This scheduled task ("${s.name}") runs in the same chat each time, but ${why}, so this chat starts it again from here on.\n\n${s.task}`;
  return `This scheduled task ("${s.name}") was planned to continue an earlier chat, but ${why}, so it starts here without that conversation. Work from the task alone, and say what you could not know.\n\n${s.task}`;
}

/**
 * Claude's own scheduling (CronCreate) ends with its terminal. A task at a set time of day, or a one-time one, goes to
 * iAgentHub instead; short repeats (every few minutes, while the chat works) stay with Claude.
 */
export function cronCreateGuard(input: Record<string, unknown>): string | null {
  const cron = String(input.cron ?? input.schedule ?? '').trim();
  const once = input.recurring === false;
  const [min = '*', hour = '*'] = cron.split(/\s+/);
  const atTimeOfDay = /^\d+$/.test(min) && hour !== '*' && !hour.startsWith('*/');
  if (!once && !atTimeOfDay) return null;
  return (
    'iAgentHub: a task at a set time is planned with iAgentHub instead, so it still runs after iAgentHub, Windows or the computer started again ' +
    '(this scheduling ends with this terminal). Plan it with POST /schedules/new as your instructions describe, with "resume": true to continue this chat then. ' +
    'Short repeats while you work (every few minutes) can stay with your own scheduling.'
  );
}
