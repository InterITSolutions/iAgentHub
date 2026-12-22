import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AgentRole } from '../shared/types';
import { asAgent } from '../shared/agents';
import { ROLE_LIBRARY } from '../shared/roleLibrary';

export const MAX_ROLE_TEXT = 4000;
/** The same rule as SessionManager's. */
const MODEL_RE = /^[A-Za-z0-9._:-]{1,80}$/;

/** The roles every install starts with: see ROLE_LIBRARY. */
export const ROLE_EXAMPLES = ROLE_LIBRARY;

export function cleanRole(r: Partial<AgentRole> | undefined, id?: string): AgentRole | null {
  if (!r || typeof r !== 'object') return null;
  const name = String(r.name ?? '').trim().slice(0, 80);
  const instructions = String(r.instructions ?? '').replace(/\r\n/g, '\n').trim().slice(0, MAX_ROLE_TEXT);
  if (!name || !instructions) return null;
  const model = String(r.model ?? '').trim();
  return {
    id: id ?? (typeof r.id === 'string' && /^[\w-]{1,80}$/.test(r.id) ? r.id : randomUUID()),
    name,
    agent: asAgent(r.agent),
    model: MODEL_RE.test(model) ? model : '',
    instructions,
    readOnly: r.readOnly === true,
  };
}

/** Roles an agent can start with: a name, instructions and whether it only reads. Kept in the data folder. */
export class RoleStore {
  private list: AgentRole[];
  constructor(private file: string) {
    let readable = true;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as AgentRole[];
      this.list = Array.isArray(raw) ? raw.map((r) => cleanRole(r)).filter((r): r is AgentRole => !!r) : [];
    } catch {
      // A file that is there but can not be read is left as it is.
      readable = !fs.existsSync(file);
      this.list = [];
    }
    this.offer(readable);
  }

  /**
   * Adds the roles of the library this computer has not offered yet, once each: on a new install all of them, after an
   * update the new ones (and those lost before 1.6.78, when sync could remove them). One the user removed stays removed.
   * A role with the same name or the same instructions counts as there.
   */
  private offer(write: boolean) {
    const file = path.join(path.dirname(this.file), 'roles-offered.json');
    let offered: string[] = [];
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(raw)) offered = raw.filter((x): x is string => typeof x === 'string');
    } catch { /* none yet */ }
    const has = (r: AgentRole) => this.list.some((x) => x.id === r.id || x.name.toLowerCase() === r.name.toLowerCase() || x.instructions === r.instructions);
    const add = ROLE_LIBRARY.filter((r) => !offered.includes(r.id) && !has(r));
    if (add.length) this.list = [...this.list, ...add.map((r) => ({ ...r }))];
    if (!write) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      if (add.length) fs.writeFileSync(this.file, JSON.stringify(this.list, null, 2), 'utf8');
      const all = [...new Set([...offered, ...ROLE_LIBRARY.map((r) => r.id)])];
      if (all.length !== offered.length) fs.writeFileSync(file, JSON.stringify(all), 'utf8');
    } catch (e) {
      console.error('[roles] could not add the library roles', e);
    }
  }

  all(): AgentRole[] {
    return this.list.map((r) => ({ ...r }));
  }

  get(id: string | undefined): AgentRole | undefined {
    const r = id ? this.list.find((x) => x.id === id) : undefined;
    return r ? { ...r } : undefined;
  }

  set(list: AgentRole[]): AgentRole[] {
    const seen = new Set<string>();
    this.list = (Array.isArray(list) ? list : [])
      .map((r) => cleanRole(r))
      .filter((r): r is AgentRole => !!r && !seen.has(r.id) && !!seen.add(r.id))
      .slice(0, 100);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.list, null, 2), 'utf8');
    } catch (e) {
      console.error('[roles] save failed', e);
    }
    return this.all();
  }
}

/** What the agent is told about its role, after iAgentHub's own instructions. */
export function rolePrompt(role: { name: string; text: string; readOnly?: boolean } | undefined): string {
  if (!role) return '';
  return (
    ` The user started this chat with the role "${role.name}". Follow it: ${role.text}` +
    (role.readOnly ? ' This role only reads: do not edit files, commit, push or deploy; iAgentHub stops edits and asks the user before any command that may change something. Write what should change in your answer instead.' : '')
  );
}
