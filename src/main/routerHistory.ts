import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentKind } from '../shared/types';
import { AGENT_KINDS } from '../shared/agents';
import type { RouterHistory, RouterResult } from './agentRouter';

const MAX_PROJECTS = 200;
const MAX_COUNT = 1000;

type Row = { key: string; counts: RouterHistory };

function keyFor(cwd: string): string {
  let folder = path.resolve(cwd);
  if (process.platform === 'win32') folder = folder.toLowerCase();
  return createHash('sha256').update(folder).digest('hex');
}

export class RouterHistoryStore {
  private rows = new Map<string, RouterHistory>();

  constructor(private file: string) {
    try {
      const rows = JSON.parse(fs.readFileSync(file, 'utf8')) as Row[];
      for (const { key, counts } of rows.slice(-MAX_PROJECTS)) {
        if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) || !counts) continue;
        const clean: RouterHistory = {};
        for (const agent of AGENT_KINDS) {
          const c = counts[agent];
          if (c && [c.done, c.stopped].every((n) => Number.isInteger(n) && n >= 0 && n <= MAX_COUNT)) clean[agent] = c;
        }
        this.rows.set(key, clean);
      }
    } catch { /* No history yet. */ }
  }

  get(cwd?: string): RouterHistory {
    return (cwd && this.rows.get(keyFor(cwd))) || {};
  }

  record(cwd: string, agent: AgentKind, result: RouterResult) {
    const key = keyFor(cwd);
    const counts = this.rows.get(key) ?? {};
    const previous = counts[agent] ?? { done: 0, stopped: 0 };
    counts[agent] = { ...previous, [result]: Math.min(MAX_COUNT, previous[result] + 1) };
    this.rows.delete(key);
    this.rows.set(key, counts);
    if (this.rows.size > MAX_PROJECTS) this.rows.delete(this.rows.keys().next().value!);
    try {
      fs.writeFileSync(this.file + '.tmp', JSON.stringify([...this.rows].map(([key, counts]) => ({ key, counts }))));
      fs.renameSync(this.file + '.tmp', this.file);
    } catch (e) {
      console.error('[router] could not save project history', e);
    }
  }
}