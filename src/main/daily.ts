import { open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { dayStart, localDay, moveDay } from '../shared/activityDate';
import type { AgentKind, Daily, DailyProject, HubSession } from '../shared/types';
import { displayName, projectOf } from '../renderer/util';
import { parseCodexLine } from './codex';
import { parseGeminiLine } from './gemini';
import { AGENT_LABEL, asAgent } from '../shared/agents';
import { git } from './git';
import { objectRecord } from './jsonl';

const GIT_WAIT = 10_000;
const PROBE = 64 * 1024;
const TAIL = 512 * 1024;
const STAMP = /"timestamp":"(\d{4}-\d{2}-\d{2}T[^"]{5,30})"/g;

async function text(fh: FileHandle, pos: number, len: number): Promise<string> {
  const buf = Buffer.alloc(Math.max(0, len));
  const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
  return buf.subarray(0, bytesRead).toString('utf8');
}

/** The first time written at or after a place in the file. */
async function stampAfter(fh: FileHandle, pos: number, size: number): Promise<number | undefined> {
  // One line can hold a large tool answer, so a few pieces are looked through.
  for (let p = pos, i = 0; p < size && i < 64; p += PROBE - 64, i++) {
    STAMP.lastIndex = 0;
    const m = STAMP.exec(await text(fh, p, Math.min(PROBE, size - p)));
    const t = m ? Date.parse(m[1]) : NaN;
    if (Number.isFinite(t)) return t;
  }
  return undefined;
}

/** Where the conversation reaches a time. Conversations are written in order, so only a few pieces are read. */
async function placeOf(fh: FileHandle, size: number, time: number): Promise<number> {
  let lo = 0;
  let hi = size;
  while (hi - lo > PROBE) {
    const mid = Math.floor((lo + hi) / 2);
    const t = await stampAfter(fh, mid, size);
    if (t === undefined || t >= time) hi = mid;
    else lo = mid;
  }
  return lo;
}

/** What was asked and answered last on a day; undefined when nothing was said that day. */
export async function workOfDay(file: string, agent: AgentKind, from: number, to: number): Promise<{ prompt?: string; answer?: string } | undefined> {
  let fh: FileHandle | undefined;
  try {
    fh = await open(file, 'r');
    const { size } = await fh.stat();
    const start = await placeOf(fh, size, from);
    const end = Math.min(size, (await placeOf(fh, size, to)) + 2 * PROBE);
    const pos = Math.max(start, end - TAIL);
    let worked = false;
    const out: { prompt?: string; answer?: string } = {};
    for (const l of (await text(fh, pos, end - pos)).split('\n')) {
      STAMP.lastIndex = 0;
      const m = STAMP.exec(l);
      const t = m ? Date.parse(m[1]) : NaN;
      if (!(t >= from && t < to)) continue;
      worked = true;
      if (agent === 'gemini') {
        const ev = parseGeminiLine(l);
        if (ev?.kind === 'user') out.prompt = ev.text;
        else if (ev?.kind === 'answer' && ev.text) out.answer = ev.text;
        continue;
      }
      if (agent === 'codex') {
        const ev = parseCodexLine(l);
        if (ev?.kind === 'prompt') out.prompt = ev.text;
        else if ((ev?.kind === 'answer' || ev?.kind === 'done') && ev.text) out.answer = ev.text;
        continue;
      }
      let o: Record<string, unknown> | undefined;
      try {
        o = objectRecord(JSON.parse(l));
      } catch {
        continue;
      }
      if (o?.type !== 'assistant' || o.isSidechain) continue;
      const parts = objectRecord(o.message)?.content;
      if (!Array.isArray(parts)) continue;
      const said = parts
        .map((x) => objectRecord(x))
        .filter((x) => x?.type === 'text' && typeof x.text === 'string')
        .map((x) => String(x!.text))
        .join('\n')
        .trim();
      if (said) out.answer = said;
    }
    return worked ? out : undefined;
  } catch {
    return undefined;
  } finally {
    await fh?.close().catch(() => {});
  }
}

const short = (s: string | undefined, max: number) => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
};

async function commitsOf(cwd: string, from: Date, to: Date): Promise<DailyProject['commits']> {
  try {
    const raw = await git(cwd, ['log', '--all', `--since=${from.toISOString()}`, `--until=${new Date(to.getTime() - 1000).toISOString()}`, '--max-count=100', '--format=%h%x09%cI%x09%s', '--', '.'], GIT_WAIT);
    return raw
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [hash, at, ...rest] = l.split('\t');
        return { hash, at: Date.parse(at), subject: rest.join(' ') };
      });
  } catch {
    // No Git here, no commits yet, or it did not answer in time.
    return [];
  }
}

/** What happened on a day, by project: instances that worked, commits, and what waits. */
export async function buildDaily(day: string, sessions: HubSession[], root?: string): Promise<Daily> {
  const from = dayStart(day);
  const to = moveDay(from, 1);
  const today = day === localDay(new Date());
  const projects = new Map<string, DailyProject>();
  const queue = sessions.filter((s) => s.managed && s.cwd && s.createdAt < to.getTime());
  const found: { s: HubSession; prompt?: string; answer?: string; waits: boolean }[] = [];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let s = queue.shift(); s; s = queue.shift()) {
        const waits = today && (s.status === 'waiting' || s.status === 'error');
        const work = s.transcriptPath ? await workOfDay(s.transcriptPath, s.agent ?? 'claude', from.getTime(), to.getTime()) : undefined;
        if (work || waits || (today && s.status === 'working')) found.push({ s, ...work, waits });
      }
    }),
  );
  found.sort((a, b) => a.s.createdAt - b.s.createdAt);
  for (const f of found) {
    const p = projectOf(f.s.cwd, root);
    let pr = projects.get(p.key);
    if (!pr) projects.set(p.key, (pr = { name: p.name, cwd: f.s.cwd, instances: [], commits: [] }));
    pr.instances.push({
      id: f.s.id,
      title: displayName(f.s),
      agent: f.s.agent ?? 'claude',
      status: f.s.status,
      answer: short(f.answer, 300) || undefined,
      waits: f.waits ? f.s.waitingReason || (f.s.status === 'error' ? 'Stopped because of an error' : 'Waiting for your answer') : undefined,
    });
  }
  await Promise.all([...projects.values()].map(async (p) => (p.commits = await commitsOf(p.cwd, from, to))));
  return { day, projects: [...projects.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}

/** The same as short plain text. */
export function dailyText(d: Daily, max = 3500): string {
  const head = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(dayStart(d.day));
  if (!d.projects.length) return `${head}\n\nNothing was worked on.`;
  const blocks = d.projects.map((p) =>
    [
      p.name,
      ...p.instances.map((i) => `- ${short(i.title, 70)} (${AGENT_LABEL[asAgent(i.agent)]})${i.waits ? `, needs you: ${short(i.waits, 90)}` : i.answer ? `: ${short(i.answer, 140)}` : ''}`),
      ...(p.commits.length ? [`Commits: ${p.commits.length}`, ...p.commits.slice(0, 6).map((c) => `  ${short(c.subject, 90)}`)] : []),
    ].join('\n'),
  );
  let out = head;
  for (const [i, b] of blocks.entries()) {
    const more = `\n\nAnd ${blocks.length - i} more ${blocks.length - i === 1 ? 'project' : 'projects'}.`;
    if (out.length + b.length + 2 + more.length > max) return out + more;
    out += `\n\n${b}`;
  }
  return out;
}
