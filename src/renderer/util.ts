import type { HubSession, SessionStatus } from '../shared/types';
import { AGENT_LABEL, asAgent } from '../shared/agents';

export function folderName(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || p;
}

export function firstLine(s: string | undefined, max = 80): string {
  if (!s) return '';
  // Flatten Markdown so a one-line preview reads as plain text.
  const line = s
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return line.length > max ? line.slice(0, max - 1) + '…' : line;
}

export function displayName(s: HubSession): string {
  return s.name || s.aiTitle || firstLine(s.firstPrompt, 60) || folderName(s.cwd) || 'New instance';
}

export function timeAgo(t: number): string {
  const d = (Date.now() - t) / 1000;
  if (d < 45) return 'now';
  if (d < 3600) return `${Math.max(1, Math.round(d / 60))}m`;
  if (d < 86400) return `${Math.round(d / 3600)}h`;
  return `${Math.round(d / 86400)}d`;
}

export function dateLabel(t: number): string {
  const d = new Date(t);
  const today = new Date();
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `today ${time}`;
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `yesterday ${time}`;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ` ${time}`;
}

const LABELS: Record<SessionStatus, string> = {
  starting: 'Starting',
  working: 'Working',
  waiting: 'Needs you',
  idle: 'Ready',
  ended: 'Closed',
  error: 'Error',
};

export function statusLabelOf(s: SessionStatus): string {
  return LABELS[s];
}

export function statusLabel(s: HubSession): string {
  if (!s.alive && s.openOn) return `Open on ${s.openOn}`;
  if (s.status === 'ended' && s.managed && s.alive) return `${AGENT_LABEL[asAgent(s.agent)]} exited`;
  return LABELS[s.status];
}

/** One line telling what the instance is doing right now. */
export function statusLine(s: HubSession): string {
  switch (s.status) {
    case 'starting':
      return 'Starting…';
    case 'working':
      return s.activity || 'Working…';
    case 'waiting':
      return s.waitingReason || 'Waiting for your answer';
    case 'idle':
      return s.lastAssistant ? 'Done, ready for the next task' : 'Ready for a task';
    case 'error':
      return s.waitingReason || 'Stopped because of an error';
    case 'ended':
      if (!s.alive && s.openOn) return `Open on ${s.openOn} right now. Take over to continue it here.`;
      return s.managed && s.alive ? `${AGENT_LABEL[asAgent(s.agent)]} exited, the terminal is still open` : 'Closed';
  }
}

/** The project an instance belongs to: the first folder under the projects folder, else the folder itself. */
export function projectOf(cwd: string, root?: string): { key: string; name: string } {
  if (!cwd) return { key: '', name: 'No folder' };
  const norm = (p: string) => p.replace(/[\\/]+$/, '').replace(/\\/g, '/');
  const c = norm(cwd);
  // A Claude worktree lives in <project>/.claude/worktrees/<name>; it belongs to <project>.
  const wt = c.match(/^(.*)\/\.claude\/worktrees\/[^/]+/);
  const base = wt ? wt[1] : c;
  if (root) {
    const r = norm(root);
    if (base.toLowerCase().startsWith(r.toLowerCase() + '/')) {
      const first = base.slice(r.length + 1).split('/')[0];
      return { key: (r + '/' + first).toLowerCase(), name: first };
    }
  }
  return { key: base.toLowerCase(), name: folderName(base) };
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

export function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(n >= 100 * 1024 ** 2 ? 0 : 1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/** Friendly model name, e.g. "claude-opus-5-5" → "Opus 5.5". */
export function modelName(id?: string): string {
  if (!id) return '';
  const m = id.match(/(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?/i);
  if (!m) return id;
  const fam = m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
  return m[3] ? `${fam} ${m[2]}.${m[3]}` : `${fam} ${m[2]}`;
}
