import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { UsageState, UsageWindow } from '../shared/types';
import { SETTINGS_PATH } from './paths';
import { HOOK_PORT } from './hooks';

type StatusInput = {
  session_id?: string;
  model?: { display_name?: string };
  context_window?: { used_percentage?: number; context_window_size?: number };
  rate_limits?: {
    five_hour?: { used_percentage?: number; resets_at?: number };
    seven_day?: { used_percentage?: number; resets_at?: number };
  };
};

function win(w?: { used_percentage?: number; resets_at?: number }): UsageWindow | undefined {
  if (!w || typeof w.used_percentage !== 'number' || typeof w.resets_at !== 'number') return undefined;
  return { used: Math.max(0, Math.min(100, w.used_percentage)), resetsAt: w.resets_at * 1000 };
}

function clock(t: number): string {
  const d = new Date(t);
  const sameDay = d.toDateString() === new Date().toDateString();
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return sameDay ? hm : `${d.toLocaleDateString([], { weekday: 'short' })} ${hm}`;
}

/**
 * Plan usage (the 5-hour and weekly limits) as Claude Code reports it to the status line.
 * The app's instances get a status line that sends that report here; the answer is the line Claude Code shows.
 */
export class UsageTracker extends EventEmitter {
  private file: string;
  private data: { fiveHour?: UsageWindow; week?: UsageWindow; at: number } = { at: 0 };
  readonly settingsFile: string;

  constructor(dataDir: string, appDir: string) {
    super();
    this.file = path.join(dataDir, 'usage.json');
    this.settingsFile = path.join(appDir, 'claude-statusline.json');
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')) as typeof this.data;
    } catch {
      this.data = { at: 0 };
    }
    // Shown again when a window resets, and "available again" once a full window starts over.
    let wasFull = this.isFull();
    setInterval(() => {
      const full = this.isFull();
      if (wasFull && !full) this.emit('available');
      wasFull = full;
      this.emit('changed', this.state());
    }, 60_000).unref();
  }

  /** Whether the user already has a status line of their own, which the app leaves alone. */
  private userHasStatusLine(): boolean {
    try {
      const s = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8').replace(/^﻿/, '')) as { statusLine?: unknown };
      return !!s.statusLine;
    } catch {
      return false;
    }
  }

  /** The settings file passed to the app's instances with --settings, or null to pass none. */
  launchSettings(): string | null {
    if (this.userHasStatusLine()) return null;
    const settings = {
      statusLine: { type: 'command', command: `curl -s --max-time 2 -X POST http://127.0.0.1:${HOOK_PORT}/status --data-binary @-`, padding: 0 },
    };
    try {
      fs.writeFileSync(this.settingsFile, JSON.stringify(settings, null, 2), 'utf8');
      return this.settingsFile;
    } catch {
      return null;
    }
  }

  private isFull(): boolean {
    const s = this.state();
    return (s.fiveHour?.used ?? 0) >= 100 || (s.week?.used ?? 0) >= 100;
  }

  state(): UsageState {
    const now = Date.now();
    const keep = (w?: UsageWindow) => (w && w.resetsAt > now ? w : undefined);
    const c = this.codex;
    return {
      fiveHour: keep(this.data.fiveHour),
      week: keep(this.data.week),
      at: this.data.at,
      ownStatusLine: this.userHasStatusLine(),
      codex: c ? { fiveHour: keep(c.fiveHour), week: keep(c.week), plan: c.plan, at: c.at } : undefined,
      gemini: this.gemini
        ? {
            fiveHour: keep(this.gemini.fiveHour),
            week: keep(this.gemini.week),
            plan: this.gemini.plan,
            noLimits: this.gemini.noLimits,
            // Only today's count: after midnight it starts again.
            today: this.gemini.today && this.gemini.today.day === new Date().setHours(0, 0, 0, 0) ? this.gemini.today : undefined,
            at: this.gemini.at,
          }
        : undefined,
    };
  }

  private codex?: { fiveHour?: UsageWindow; week?: UsageWindow; plan?: string; at: number };

  /** Codex writes its plan limits into its conversation files; the newest report wins. */
  reportCodex(limits: { fiveHour?: UsageWindow; week?: UsageWindow; plan?: string }, at = Date.now()) {
    if (this.codex && this.codex.at > at) return;
    const next = { fiveHour: limits.fiveHour ?? this.codex?.fiveHour, week: limits.week ?? this.codex?.week, plan: limits.plan ?? this.codex?.plan, at };
    const changed = JSON.stringify([next.fiveHour, next.week, next.plan]) !== JSON.stringify([this.codex?.fiveHour, this.codex?.week, this.codex?.plan]);
    this.codex = next;
    if (changed) this.emit('changed', this.state());
  }

  private gemini?: UsageState['gemini'];

  /** What agy usage tells about the Google plan. */
  reportGemini(limits: { fiveHour?: UsageWindow; week?: UsageWindow; plan?: string; noLimits?: boolean }, at = Date.now()) {
    const next = { ...this.gemini, fiveHour: limits.fiveHour, week: limits.week, plan: limits.plan ?? this.gemini?.plan, noLimits: limits.noLimits, at };
    const changed = JSON.stringify([next.fiveHour, next.week, next.plan, next.noLimits]) !== JSON.stringify([this.gemini?.fiveHour, this.gemini?.week, this.gemini?.plan, this.gemini?.noLimits]);
    this.gemini = next;
    if (changed) this.emit('changed', this.state());
  }

  /** Tokens Gemini used today; nothing is shown until it has answered once today. */
  reportGeminiTokens(today: { input: number; cached: number; output: number; answers: number; day: number }) {
    if (!today.answers && !this.gemini?.today) return;
    if (JSON.stringify(today) === JSON.stringify(this.gemini?.today)) return;
    this.gemini = { ...this.gemini, today, at: this.gemini?.at ?? 0 };
    this.emit('changed', this.state());
  }

  /** Takes Claude Code's status report and returns the text for its status line. */
  report(body: string): string {
    let j: StatusInput;
    try {
      j = JSON.parse(body) as StatusInput;
    } catch {
      return '';
    }
    const five = win(j.rate_limits?.five_hour);
    const week = win(j.rate_limits?.seven_day);
    if (five || week) {
      // A report may carry only one window; the other one stays as it was.
      const next = { fiveHour: five ?? this.state().fiveHour, week: week ?? this.state().week };
      const changed = JSON.stringify([next.fiveHour, next.week]) !== JSON.stringify([this.data.fiveHour, this.data.week]);
      this.data = { ...next, at: Date.now() };
      if (changed) {
        try {
          fs.writeFileSync(this.file, JSON.stringify(this.data), 'utf8');
        } catch {
          /* shown anyway */
        }
        this.emit('changed', this.state());
      }
    }
    const size = j.context_window?.context_window_size;
    if (typeof j.session_id === 'string' && typeof size === 'number' && size >= 10_000) this.emit('window', j.session_id, size);
    const parts: string[] = [];
    if (j.model?.display_name) parts.push(j.model.display_name);
    if (typeof j.context_window?.used_percentage === 'number') parts.push(`context ${Math.round(j.context_window.used_percentage)}%`);
    const st = this.state();
    if (st.fiveHour) parts.push(`5h limit ${Math.round(st.fiveHour.used)}%, resets ${clock(st.fiveHour.resetsAt)}`);
    if (st.week) parts.push(`week ${Math.round(st.week.used)}%`);
    return parts.join(' · ');
  }
}
