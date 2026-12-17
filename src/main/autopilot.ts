import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { HubSession, QueuedMessage, UsageState } from '../shared/types';
import type { SessionManager } from './sessions';

const CONTINUE = 'Continue where you left off.';
const HANDOVER =
  'Write a handover for a new conversation that continues this work. Include the goal, what is done, the decisions and rules I gave you, the files that matter, what is open and the next step. ' +
  'Change nothing and run nothing; reply only with the handover.';
const NOT_RUNNING = 'Waits: it is not known yet that the agent runs in this terminal. It goes on after its next answer.';
const ENDED = 'Waits: the agent in this terminal has ended. Start it again in iAgentHub (Continue); a start typed by hand in the terminal does not count.';
/** Automatic continues per instance and day, so an instance that keeps hitting a limit does not go on forever. */
const MAX_TRIES = 8;

/** When a usage limit noted at the end of a Claude conversation file starts over (ms). */
export function limitReset(file: string | undefined): number | undefined {
  if (!file) return undefined;
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 256 * 1024);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"rate_limit"')) continue;
      try {
        const o = JSON.parse(lines[i]) as { error?: string; quotaLimits?: { resetsAt?: number }; apiErrorParams?: { rate_limit_info?: { resetsAt?: number } } };
        if (o.error !== 'rate_limit') continue;
        const t = o.quotaLimits?.resetsAt ?? o.apiErrorParams?.rate_limit_info?.resetsAt;
        return typeof t === 'number' && t > 0 ? t * 1000 : undefined;
      } catch {
        /* cut line */
      }
    }
  } catch {
    /* not there */
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  return undefined;
}

/** Sends what the user lined up when an instance is ready, and continues one when its usage limit is over. */
export class Autopilot {
  private busy = new Set<string>();
  private said = new Map<string, number>();
  private failed = new Map<string, { n: number; next: number }>();
  private tries = new Map<string, number[]>();
  private handing = new Map<string, number>();

  constructor(
    private m: SessionManager,
    private usage: () => UsageState,
    private o: { created: (id: string) => void; name: (s: HubSession) => string; notice: (title: string, body: string, id: string) => void },
  ) {
    m.on('status', (s: HubSession, prev: string) => {
      if (s.status === 'error') this.noteLimit(s);
      if (s.status === 'idle' && prev === 'working') this.finishHandover(s);
      if (s.status === 'error' || s.status === 'ended') this.handing.delete(s.id);
      setTimeout(() => void this.tick(), 2200);
    });
    setInterval(() => void this.tick(), 5000).unref();
  }

  private get(id: string): HubSession {
    const s = this.m.list().find((x) => x.id === id && x.managed);
    if (!s) throw new Error('This instance is no longer in the list.');
    return s;
  }

  // ---------- queue ----------

  add(id: string, q: { text: string; to?: string; withAnswer?: boolean; from?: string; first?: boolean }) {
    const s = this.get(id);
    const text = String(q.text ?? '').trim().slice(0, 20_000);
    if (!text) throw new Error('Write the message first.');
    const to = q.to && q.to !== id ? this.get(q.to).id : undefined;
    const item: QueuedMessage = { id: randomUUID(), text, to, withAnswer: !!to && !!q.withAnswer, at: Date.now(), from: q.from?.slice(0, 80) || undefined };
    this.m.patch(id, { queue: (q.first ? [item, ...(s.queue ?? [])] : [...(s.queue ?? []), item]).slice(0, 50) });
    this.failed.delete(id);
    setTimeout(() => void this.tick(), 300);
  }

  remove(id: string, item: string) {
    const s = this.get(id);
    const queue = (s.queue ?? []).filter((x) => x.id !== item);
    this.m.patch(id, { queue: queue.length ? queue : undefined, ...(queue.length ? {} : { queuePaused: undefined, queueNote: undefined }) });
  }

  pause(id: string, on: boolean) {
    this.m.patch(id, { queuePaused: on || undefined, queueNote: undefined });
    this.failed.delete(id);
    if (!on) setTimeout(() => void this.tick(), 300);
  }

  // ---------- limits ----------

  autoContinue(id: string, on: boolean) {
    const s = this.get(id);
    this.m.patch(id, { autoContinue: on || undefined });
    if (on && s.status === 'error') this.noteLimit(s);
  }

  /** An instance stopped: if that was a usage limit, remember when it is over. */
  private noteLimit(s: HubSession) {
    if (!s.managed || !/rate.?limit|usage.?limit|limit reached|hit your .*limit/i.test(s.waitingReason ?? '')) return;
    const u = this.usage();
    const now = Date.now();
    const full = (s.agent === 'codex' ? [u.codex?.fiveHour, u.codex?.week] : s.agent === 'gemini' ? [u.gemini?.fiveHour, u.gemini?.week] : [u.fiveHour, u.week]).filter((w) => w && w.used >= 100 && w.resetsAt > now).map((w) => w!.resetsAt);
    const until = [s.agent === 'codex' || s.agent === 'gemini' ? undefined : limitReset(s.transcriptPath), full.length ? Math.max(...full) : undefined].find((t) => t && t > now);
    this.m.patch(s.id, { limit: { at: now, until } });
  }

  // ---------- handover ----------

  async handover(id: string) {
    const s = this.get(id);
    if (!s.alive || s.status !== 'idle') throw new Error('Wait until it is ready.');
    if (!this.m.running(id)) throw new Error(this.m.agentEnded(id) ? ENDED : NOT_RUNNING);
    if (this.m.hasDraft(id)) throw new Error('There is text in its terminal that was not sent yet.');
    this.handing.set(id, Date.now());
    if (!(await this.m.say(id, HANDOVER))) {
      this.handing.delete(id);
      throw new Error('Could not type into its terminal. Is a question open there?');
    }
  }

  private finishHandover(s: HubSession) {
    const at = this.handing.get(s.id);
    if (!at) return;
    this.handing.delete(s.id);
    const text = s.lastAssistant?.trim();
    if (!text) return;
    try {
      const base = this.o.name(s).replace(/ \(\d+\)$/, '');
      const n = Number(/ \((\d+)\)$/.exec(s.name ?? '')?.[1] ?? 1) + 1;
      const id = this.m.create({
        agent: s.agent,
        cwd: s.worktreePath && fs.existsSync(s.worktreePath) ? s.worktreePath : s.cwd,
        name: `${base.slice(0, 60)} (${n})`,
        // Shown under the one it continues, which stays open as it is.
        openedBy: { id: s.id, name: base.slice(0, 60), byUser: true },
        prompt: `This continues an earlier conversation. Its handover:\n\n${text.slice(0, 20_000)}\n\n---\nRead it, say in two sentences where things stand, then wait for me.`,
        cols: 140,
        rows: 38,
      });
      if (s.group) this.m.setGroup([id], s.group);
      this.o.created(id);
    } catch (e) {
      this.o.notice('The new instance did not start', (e as Error).message, s.id);
    }
  }

  // ---------- the loop ----------

  async tick() {
    for (const s of this.m.list()) {
      if (!s.managed || !s.alive || this.busy.has(s.id)) continue;
      const cont = !!s.autoContinue && !!s.limit;
      if (!cont && !s.queue?.length) continue;
      this.busy.add(s.id);
      try {
        if (cont) await this.tryContinue(s);
        else await this.next(s);
      } catch (e) {
        console.error('[autopilot]', e);
      } finally {
        this.busy.delete(s.id);
      }
    }
  }

  private async tryContinue(s: HubSession) {
    const now = Date.now();
    if (!s.limit?.until || now < s.limit.until + 60_000) return;
    if (s.status !== 'error' && s.status !== 'idle') return;
    if (!this.m.running(s.id) || this.m.hasDraft(s.id)) return;
    const recent = (this.tries.get(s.id) ?? []).filter((t) => now - t < 24 * 3600_000);
    if (recent.length >= MAX_TRIES || now - (recent[recent.length - 1] ?? 0) < 5 * 60_000) return;
    this.tries.set(s.id, [...recent, now]);
    // Esc closes the limit message if it is still open. Enter follows only when the text is really in the input.
    if (await this.m.say(s.id, CONTINUE, true)) {
      this.m.patch(s.id, { limit: undefined });
      this.o.notice(`${this.o.name(s)} continues`, 'The usage limit is over.', s.id);
    } else if (recent.length + 1 >= 3) {
      this.m.patch(s.id, { autoContinue: undefined });
      this.o.notice(`${this.o.name(s)} could not continue by itself`, 'Its terminal did not take the text. Continue it by hand.', s.id);
    }
  }

  private async next(s: HubSession) {
    const now = Date.now();
    if (s.queuePaused || s.limit || s.status !== 'idle' || now - s.statusSince < 1800) return;
    const said = this.said.get(s.id) ?? 0;
    // The last message has not started yet (a command like /compact never reports a start).
    if (s.statusSince < said && now - said < 30_000) return;
    const f = this.failed.get(s.id);
    if (f && now < f.next) return;
    if (this.handing.has(s.id)) return;
    const item = s.queue![0];
    if (item.to) {
      const t = this.m.list().find((x) => x.id === item.to && x.managed);
      if (!t || !t.alive) return this.note(s, `${t ? this.o.name(t) : 'The other instance'} is closed. Open it, or remove this message.`);
      const text = item.withAnswer && s.lastAssistant ? `${item.text}\n\nAnswer from ${this.o.name(s)}:\n${s.lastAssistant.trim().slice(0, 12_000)}` : item.text;
      this.remove(s.id, item.id);
      this.m.patch(t.id, { queue: [...(t.queue ?? []), { id: randomUUID(), text, at: now, from: this.o.name(s) }] });
      setTimeout(() => void this.tick(), 300);
      return;
    }
    if (!this.m.running(s.id)) return this.note(s, this.m.agentEnded(s.id) ? ENDED : NOT_RUNNING);
    if (this.m.hasDraft(s.id)) return this.note(s, 'Waits: there is text in the terminal that was not sent yet.');
    if (await this.m.say(s.id, item.text)) {
      this.said.set(s.id, Date.now());
      this.failed.delete(s.id);
      if (this.get(s.id).queueNote) this.m.patch(s.id, { queueNote: undefined });
      this.remove(s.id, item.id);
      return;
    }
    const n = (f?.n ?? 0) + 1;
    this.failed.set(s.id, { n, next: Date.now() + 30_000 });
    if (n >= 3) {
      this.failed.delete(s.id);
      this.m.patch(s.id, { queuePaused: true, queueNote: 'Paused: the terminal did not take the message. Is a question open there?' });
    } else this.note(s, 'Could not type it yet; trying again shortly.');
  }

  private note(s: HubSession, queueNote: string) {
    if (s.queueNote !== queueNote) this.m.patch(s.id, { queueNote });
  }
}
