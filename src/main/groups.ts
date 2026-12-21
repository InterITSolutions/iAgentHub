import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GroupInfo } from '../shared/types';

/** Colour, notes and tasks of the groups, kept by the name of the group. They stay when a group is empty. */
export class GroupStore {
  private data: Record<string, GroupInfo> = Object.create(null) as Record<string, GroupInfo>;

  constructor(private file: string) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
      for (const [name, v] of Object.entries(raw ?? {})) if (name.trim()) this.data[name] = this.clean(v);
    } catch {
      /* nothing kept yet */
    }
  }

  private clean(v: unknown): GroupInfo {
    const o = (v ?? {}) as Partial<GroupInfo>;
    return {
      colour: typeof o.colour === 'number' && Number.isInteger(o.colour) && o.colour >= 1 && o.colour <= 8 ? o.colour : undefined,
      notes: typeof o.notes === 'string' ? o.notes.slice(0, 50_000) : '',
      tasks: (Array.isArray(o.tasks) ? o.tasks : [])
        .filter((t) => t && typeof t.text === 'string' && t.text.trim())
        .slice(0, 500)
        .map((t) => ({ id: typeof t.id === 'string' && t.id ? t.id : randomUUID(), text: t.text.trim().slice(0, 500), done: !!t.done })),
    };
  }

  all(): Record<string, GroupInfo> {
    return { ...this.data };
  }

  set(name: string, info: unknown): Record<string, GroupInfo> {
    const key = String(name ?? '').trim().slice(0, 80);
    if (!key) return this.all();
    this.data[key] = this.clean({ ...this.data[key], ...(info as object) });
    this.save();
    return this.all();
  }

  /** A renamed group takes its data along. Into a group that has its own, both are kept. */
  rename(from: string, to: string): Record<string, GroupInfo> {
    const a = this.data[from];
    const key = String(to ?? '').trim().slice(0, 80);
    if (!a || !key || key === from) return this.all();
    const b = this.data[key];
    this.data[key] = b ? this.clean({ colour: b.colour ?? a.colour, notes: [b.notes, a.notes].filter(Boolean).join('\n\n'), tasks: [...b.tasks, ...a.tasks] }) : a;
    delete this.data[from];
    this.save();
    return this.all();
  }

  /** Colour, notes and tasks of each group, for the user's other computers. `changedAt`: when groups.json was last written. */
  syncItems(changedAt?: number): { items: Record<string, unknown>; times: Record<string, number> } {
    const items: Record<string, unknown> = {};
    const times: Record<string, number> = {};
    for (const [name, info] of Object.entries(this.data)) {
      items[name] = info;
      if (changedAt) times[name] = changedAt;
    }
    return { items, times };
  }

  /** Groups from another computer: their colour, notes and tasks. A group removed there goes here too. */
  applySynced(set: Record<string, unknown>, del: string[]): string[] {
    const done: string[] = [];
    for (const [name, v] of Object.entries(set)) {
      const key = name.trim().slice(0, 80);
      if (!key) continue;
      this.data[key] = this.clean(v);
      done.push(name);
    }
    for (const name of del) {
      delete this.data[name];
      done.push(name);
    }
    if (done.length) this.save();
    return done;
  }

  private save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      const text = JSON.stringify(this.data, null, 2);
      try {
        fs.writeFileSync(tmp, text, 'utf8');
        fs.renameSync(tmp, this.file);
      } catch {
        fs.writeFileSync(this.file, text, 'utf8');
      }
    } catch (e) {
      console.error('[groups] save failed', e);
    }
  }
}
