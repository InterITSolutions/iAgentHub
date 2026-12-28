import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { outgoing, programs, type Shell } from './outgoing';

/**
 * What a team that works on its own ("Works on its own") may do without the user: work in its project, and on the servers
 * ticked for it. Another project, another server and sending work out are refused with the reason, never asked: nobody sits
 * there to answer. This is not a wall against an agent that hides what it does on purpose; Codex has its own sandbox,
 * and the servers are kept by iAgentHub itself (access.ts), which is the only one that has their sign-ins.
 */

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const REMOTE = /^(ssh|scp|sftp|mosh|autossh|sshpass|telnet|plink|pscp|psexec|psexec64|winrs|enter-pssession|new-pssession|invoke-command|icm|etsn|nsn|virsh|pvesh)$/;

const real = (p: string): string => {
  // A file that is not there yet: the nearest folder that is.
  let rest = '';
  for (let at = path.resolve(p); ; at = path.dirname(at)) {
    try {
      return path.join(fs.realpathSync.native(at), rest);
    } catch {
      if (path.dirname(at) === at) return path.resolve(p);
      rest = path.join(path.basename(at), rest);
    }
  }
};
const fold = (p: string) => (process.platform === 'linux' ? p : p.toLowerCase());
export function within(root: string, p: string): boolean {
  const rel = path.relative(fold(real(root)), fold(real(p)));
  return !rel || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

/** A command that goes to another computer by itself instead of through iAgentHub's server access. */
export function remoteHop(command: string, start: string, shell: Shell = 'bash'): string | null {
  for (const p of programs(command, start, shell)) {
    if (REMOTE.test(p.prog)) return p.prog;
    // rsync to or from host:path, docker and kubectl on another machine.
    if (p.prog === 'rsync' && p.words.some((w) => !w.startsWith('-') && (/^rsync:\/\//i.test(w) || /^(?:[^/\\:\s]+@)?[^/\\:\s]{2,}:/.test(w)))) return p.prog;
    if (/^(docker|podman)$/.test(p.prog) && p.words.some((w) => /^(-H|--host|-c|--context)(=|$)/.test(w)) && /^(-H|--host|-c|--context)/.test(p.words[0] ?? '')) return p.prog;
  }
  return null;
}

export type TeamPlace = {
  team: string;
  /** The folder this chat works in (its worktree). */
  home: string;
  /** More folders it may write in: files given with the task, the agent's own notes. */
  also: string[];
  /** The project of the team, with the worktrees of the others. */
  project: string;
  /** The user's other projects. */
  others: string[];
  manager: boolean;
  /** The user pressed Wrap up and push, so the manager may push. */
  mayPush: boolean;
};

/** Why this tool use is refused, or null. */
export function teamRefuses(tool: string, input: Record<string, unknown>, at: string | undefined, x: TeamPlace): string | null {
  const who = `iAgentHub: the team "${x.team}" works on its own and`;
  const start = at && path.isAbsolute(at) ? at : x.home;
  // The projects it may not touch: not the ones around or inside its own.
  const others = x.others.filter((o) => !within(o, x.project) && !within(x.project, o));
  if (EDIT_TOOLS.has(tool)) {
    const f = [input.file_path, input.notebook_path, input.path].find((v): v is string => typeof v === 'string' && !!v.trim());
    if (!f) return null;
    const full = path.resolve(start, f.replace(/^~(?=[\\/]|$)/, os.homedir()));
    if (!others.some((o) => within(o, full)) && [x.home, os.tmpdir(), ...(process.platform === 'win32' ? [] : ['/tmp']), ...x.also].some((r) => within(r, full))) return null;
    return `${who} changes files only in its own folder (${x.home}). ${full} is outside it. If the task needs it, leave it and write it in your report.`;
  }
  if (tool !== 'Bash' && tool !== 'PowerShell') return null;
  const command = String(input.command ?? '');
  if (!command) return null;
  const shell: Shell = tool === 'PowerShell' ? 'powershell' : 'bash';
  const hop = remoteHop(command, start, shell);
  if (hop) return `${who} uses only the servers the user gave it, through iAgentHub's server access (/access/list shows them). ${hop} is not used here.`;
  if (others.length)
    for (const p of programs(command, start, shell)) {
      const places = [p.dir, ...p.words.map((w) => w.replace(/^[^=\s]+=(?=[~/\\.]|[a-z]:)/i, '')).filter((w) => w.length < 1000 && (/[\\/]/.test(w) || w === '..' || w === '~') && !/[\n\u0000]|:\/\//.test(w)).map((w) => (w.startsWith('~') ? path.join(os.homedir(), w.slice(1)) : p.dir || path.isAbsolute(w) ? path.resolve(p.dir ?? '/', w) : null))];
      for (const w of places) {
        const o = w && others.find((y) => within(y, w));
        if (o) return `${who} works only in its own project (${x.project}). This command uses another one: ${o}.`;
      }
    }
  // A worker never sends work out (Cross-check refuses that, also when it is off).
  if (x.manager) {
    const out = outgoing(command, start, shell);
    const no = out.find((o) => !(x.mayPush && o.what === 'git push'));
    if (no)
      return `${who} does not send work out by itself (${no.what}). Finish and check the work, commit it, and tell the user with /team/ready that it is ready. ` + 'The user then presses "Wrap up and push" above your chat, or turns "Works on its own" off to let you do a release or a deploy.';
  }
  return null;
}

/** What a permission question in a worker's terminal may not be answered with by its manager: that stays with the user. */
export function managerMayAllow(asked: string): string | null {
  // Codex shows the command after a $; it has no hook that refuses it before.
  const commands = asked.split('\n').map((l) => /^\s*\$\s+(.+)$/.exec(l)?.[1]).filter((l): l is string => !!l);
  const text = commands.join('\n');
  if (text && remoteHop(text, os.homedir())) return 'it goes to another computer without iAgentHub';
  if ((text && outgoing(text, os.homedir()).length) || /\bgit\s+push\b|\bgh\s+release\b/i.test(asked)) return 'it sends work out';
  if (programs(text, os.homedir()).some((p) => p.prog === 'sudo') || /\bsudo\b/.test(text)) return 'it runs as the administrator of this computer';
  return null;
}
/** An answer that also allows it from now on, beyond this chat: only the user gives that. */
export const allowsForever = (label: string) => /don.?t ask (?:me )?again|\balways\b|permanent|from now on|\bremember\b/i.test(label) && !/this (?:session|conversation|chat)/i.test(label);
export const refuses = (label: string) => /^(no\b|cancel|deny|reject|don.?t (?:allow|run)|decline)/i.test(label.trim());
