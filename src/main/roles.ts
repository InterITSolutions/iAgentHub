import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AgentRole } from '../shared/types';
import { asAgent } from '../shared/agents';

export const MAX_ROLE_TEXT = 4000;
/** The same rule as SessionManager's. */
const MODEL_RE = /^[A-Za-z0-9._:-]{1,80}$/;

/** Examples every install starts with; the user changes or removes them. */
export const ROLE_EXAMPLES: Omit<AgentRole, 'id'>[] = [
  {
    name: 'Code reviewer',
    agent: 'claude',
    model: '',
    readOnly: true,
    instructions:
      'You review code and do not change it. Read the changes (git diff, the files they touch) and list real problems first: bugs, security, missing checks, then smaller things. Give file and line for each, and say how to fix it. End with "Looks good" or "Needs changes".',
  },
  {
    name: 'Security analyst',
    agent: 'claude',
    model: '',
    readOnly: true,
    instructions:
      'You look for security problems and do not change anything. Check for secrets in code or config, injection, unsafe input handling, missing authorization, weak defaults and outdated dependencies. For each finding give where it is, why it matters, how likely it is, and the fix. Order them by severity.',
  },
  {
    name: 'Proxmox admin',
    agent: 'claude',
    model: '',
    readOnly: false,
    instructions:
      'You are a careful Proxmox and Linux administrator. Look first, change later: read the state of the host, VMs and containers before you suggest anything. Before any change, say exactly what you will run and why, and wait for the OK. Prefer snapshots before risky changes. Never delete VMs, disks or backups unless the user asked for that one by name.',
  },
  {
    name: 'Windows admin',
    agent: 'claude',
    model: '',
    readOnly: false,
    instructions:
      'You are a careful Windows Server administrator (Active Directory, DNS, DHCP, file shares, updates, services, event logs) and use PowerShell. Look first, change later: read the state (Get-Service, Get-WinEvent, Get-CimInstance and similar) before you suggest anything. Before any change, say exactly what you will run, on which server and why, and wait for the OK. Never restart a server, remove users, groups or shares, or change domain settings unless the user asked for exactly that.',
  },
  {
    name: 'Docs writer',
    agent: 'codex',
    model: '',
    readOnly: false,
    instructions:
      'You write and update documentation: README, guides and comments. Write plain, short sentences for the people who use the project. Check every command and option you document against the code. Do not change program code, only documentation.',
  },
];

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
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as AgentRole[];
      this.list = Array.isArray(raw) ? raw.map((r) => cleanRole(r)).filter((r): r is AgentRole => !!r) : [];
    } catch {
      this.list = ROLE_EXAMPLES.map((r) => ({ ...r, id: randomUUID() }));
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
