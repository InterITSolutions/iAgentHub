import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { outgoing, programs, redirects, WRAPPERS, type Program, type Shell } from './outgoing';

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

/** Programs that work on a cluster or in a cloud account, with whatever sign-in this computer has for it. */
const CLUSTER = /^(kubectl|oc|helm|helmfile|k9s|istioctl|argocd|flux|skaffold|tilt|kubectx|kubens)$/;
const CLOUD = /^(aws|gcloud|gsutil|bq|az|doctl|hcloud|oci|ansible|ansible-playbook|terraform|tofu|pulumi)$/;
/** What of them only works on files here. */
const LOCAL_ONLY: Record<string, RegExp> = { kubectl: /^kustomize$/, helm: /^(lint|template|package|create|version)$/, terraform: /^(fmt|validate|init|version)$/, tofu: /^(fmt|validate|init|version)$/ };
/** Docker here may be set to work on another computer. */
function dockerElsewhere(command: string): boolean {
  const here = (h: string) => /^(unix|npipe|fd):/.test(h) || /^tcp:\/\/(localhost|127\.|\[::1\])/.test(h);
  if (/\bDOCKER_(HOST|CONTEXT)\b['"]?\s*=/i.test(command)) return true;
  if (process.env.DOCKER_HOST) return !here(process.env.DOCKER_HOST);
  const dir = process.env.DOCKER_CONFIG || path.join(os.homedir(), '.docker');
  let name = process.env.DOCKER_CONTEXT;
  try {
    name ||= (JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')) as { currentContext?: string }).currentContext;
  } catch {
    /* never set up: the one on this computer */
  }
  if (!name || name === 'default') return false;
  try {
    const id = createHash('sha256').update(name).digest('hex');
    const c = JSON.parse(fs.readFileSync(path.join(dir, 'contexts', 'meta', id, 'meta.json'), 'utf8')) as { Endpoints?: { docker?: { Host?: string } } };
    return !here(String(c.Endpoints?.docker?.Host ?? ''));
  } catch {
    return true;
  }
}

/**
 * A command that goes to another computer by itself instead of through iAgentHub's server access. `server`: it runs on a
 * server of the team. A cluster is refused there too: which one that server is set up for is not in the command.
 */
export function remoteHop(command: string, start: string, shell: Shell = 'bash', server?: { win: boolean }): string | null {
  for (const p of programs(command, start, shell, server ? server.win : undefined)) {
    if (REMOTE.test(p.prog)) return p.prog;
    const sub = p.words.find((w) => !w.startsWith('-')) ?? '';
    if (CLUSTER.test(p.prog) && !LOCAL_ONLY[p.prog]?.test(sub)) return p.prog;
    if (/^(k3s|k0s|rke2|microk8s|minikube)$/.test(p.prog) && /^(kubectl|helm\d?|kc)$/.test(sub)) return `${p.prog} ${sub}`;
    if (CLOUD.test(p.prog) && !LOCAL_ONLY[p.prog]?.test(sub)) return p.prog;
    if (/^(docker|podman|docker-compose)$/.test(p.prog) && ((sub === 'context' && p.words.includes('use')) || (server ? /\bDOCKER_(HOST|CONTEXT)\s*=/.test(command) : dockerElsewhere(command)))) return `${p.prog} on another computer`;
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
  /** The folders of the team's other chats: their own copies of the project. */
  siblings: string[];
  /** The user's other projects. */
  others: string[];
  manager: boolean;
  /** The user pressed Wrap up and push, so the manager may push. */
  mayPush: boolean;
};

/** Whether this chat may write there: its own folder, the temp folder and what was given with it; never the user's own copy of the project, nor another worker's. */
function mine(x: TeamPlace, full: string): boolean {
  if (x.siblings.some((s) => !within(s, x.home) && within(s, full))) return false;
  if (within(x.home, full)) return true;
  if (within(x.project, full)) return false;
  return [os.tmpdir(), ...(process.platform === 'win32' ? [] : ['/tmp']), ...x.also].some((r) => within(r, full));
}
/** The project outside the folder of this chat. */
const theirs = (x: TeamPlace, full: string) => !mine(x, full) && [x.project, ...x.siblings].some((r) => within(r, full));

/** The places a program is told about, also right after an option (-o/x, --prefix=/x). */
const placesOf = (p: Program): string[] =>
  p.words
    .map((w) => w.replace(/^[^=\s]+=(?=[~/\\.]|[a-z]:)/i, '').replace(/^-[a-zA-Z]+(?=[~/]|\.\.[\\/]|[a-z]:[\\/])/i, ''))
    .filter((w) => w.length < 1000 && (/[\\/]/.test(w) || w === '..' || w === '~') && !/[\n\u0000]|:\/\//.test(w))
    .flatMap((w) => at(p, w) ?? []);
const at = (p: Program, w: string): string | null => (w.includes('\u0000') ? null : /^~(?=[\\/]|$)/.test(w) ? path.join(os.homedir(), w.slice(1)) : p.dir || path.isAbsolute(w) ? path.resolve(p.dir ?? '/', w) : null);

/** Programs that only read what they are told about. */
const READS =
  /^(ls|ll|cat|bat|head|tail|more|e?grep|fgrep|ag|wc|stat|diff|cmp|comm|cut|tr|du|df|pwd|cd|chdir|sl|pushd|popd|echo|printf|test|\[|\[\[|true|false|:|which|type|where|whereis|basename|dirname|realpath|readlink|jq|md5|md5sum|shasum|sha\d+sum|cksum|od|hexdump|strings|nl|column|sleep|date|whoami|id|uname|hostname|ps|export|set|unset|dir|gci|gc|gi|sls|select|measure|sort-object|foreach|set-location|push-location|pop-location|write-(host|output)|(get|test|select|measure|compare|resolve|format|where|group|convertfrom|convertto|split|join)-\w+)$/;
/** Programs that change or make every place they are told about; the copying ones only the last. */
const CHANGES = /^(rm|rmdir|unlink|mv|mkdir|touch|tee|chmod|chown|chgrp|truncate|shred|ri|rd|del|erase|mi|move|ren|rni|md|ni|sc|ac|remove-item|move-item|rename-item|new-item|set-content|add-content|clear-content|out-file|tee-object)$/;
const COPIES = /^(cp|copy|cpi|copy-item|xcopy|robocopy|ln|install|rsync|ditto)$/;
/** Programs that read, unless one of these options is there; `last`: with a second place it writes that one. */
const READS_UNLESS: Record<string, RegExp> = {
  yq: /^(-[a-zA-Z]*[is]|--in-?place|--split-exp.*)/, file: /^(-[a-zA-Z]*C|--compile)/, tree: /^(-o|--output)/, fd: /^(-[a-zA-Z]*[xX]|--exec.*)/, rg: /^--pre(=|$)/, less: /^(-[a-zA-Z]*[oO]|--log-file)/i,
  sort: /^(-[a-zA-Z]*o|--output)/, sed: /^(-[a-zA-Z]*i|--in-place)|\bw\s+\S|\/[gipIm\d]*w\s+\S/, awk: /^(-i|--include)|[>|]|system|inplace/, gawk: /^(-i|--include)|[>|]|system|inplace/, uniq: /^$/, xxd: /^$/,
};
const onlyReads = (p: Program): boolean =>
  READS.test(p.prog) || (Object.hasOwn(READS_UNLESS, p.prog) && !p.words.some((w) => READS_UNLESS[p.prog].test(w)) && !(/^(uniq|xxd)$/.test(p.prog) && p.words.filter((w) => !w.startsWith('-')).length > 1));
const INLINE = /^(python[\d.]*|py|node|ruby|perl|php|deno|bun|osascript)$/;
const GIT_READS = /^(status|log|diff|show|blame|ls-files|ls-tree|ls-remote|rev-parse|rev-list|cat-file|describe|merge-base|shortlog|grep|reflog|whatchanged|name-rev|for-each-ref|show-ref|diff-tree|diff-index|count-objects|fetch|version|help|check-ignore)$/;

/** Where a command would write outside the folder of its chat, as far as its text says; null when nowhere. */
export function writesOutside(command: string, start: string, shell: Shell, x: TeamPlace): string | null {
  const dev = (f: string) => /^(\/dev\/|nul$)/i.test(f) || /[\\/]nul$/i.test(f);
  const bad = (f: string | null | undefined) => (f && !dev(f) && !mine(x, f) ? f : undefined);
  for (const to of redirects(command, start, shell)) if (bad(to)) return to;
  for (const p of programs(command, start, shell)) {
    const plain = p.words.filter((w) => !w.startsWith('-'));
    const low = p.words.map((w) => w.toLowerCase());
    // What these run is read as a program of its own.
    if (p.prog in WRAPPERS || /^(eval|iex|invoke-expression|cmd)$/.test(p.prog)) continue;
    if (/^(bash|sh|zsh|dash|ksh|fish|pwsh|powershell)$/.test(p.prog) && low.some((w) => /^-([a-z]*c|command)$/.test(w))) continue;
    if (onlyReads(p)) continue;
    if (p.prog === 'find' && !low.some((w) => /^-(delete|exec|execdir|ok|okdir|fprint\w*|fls)$/.test(w))) continue;
    if (p.prog === 'find') {
      const runs = low.flatMap((w, k) => (/^-(exec|execdir|ok|okdir)$/.test(w) ? [k] : []));
      if (!low.some((w) => /^-(delete|fprint\w*|fls)$/.test(w)) && runs.length === 1 && onlyReads({ prog: path.basename(low[runs[0] + 1] ?? ''), words: p.words.slice(runs[0] + 2).filter((w) => !/^(\{\}|;|\+)$/.test(w)), dir: p.dir })) continue;
    }
    // What stands after an option that names a file to write: in the next word, after = or right behind it.
    // `other`: letters whose value would be read as these otherwise (-oPage).
    const after = (long: RegExp, short: string, other = ''): string[] =>
      p.words.flatMap((w, k) => {
        const l = /^(--[\w-]+)(?:=(.*))?$/.exec(w);
        if (l) return long.test(l[1]) ? [l[2] ?? p.words[k + 1] ?? ''] : [];
        const s = short && !w.startsWith('--') ? new RegExp(`^-(?:(?![${short}${other}])[a-zA-Z])*[${short}](.*)$`).exec(w) : null;
        return s ? [s[1] || (p.words[k + 1] ?? '')] : [];
      });
    if (/^(curl|wget)$/.test(p.prog)) {
      const page = p.prog === 'wget' ? after(/^--(output-document|directory-prefix)$/, 'OP', 'oaeiBtTwQUlARDIX') : [];
      const to = p.prog === 'curl' ? after(/^--(output|output-dir|cookie-jar|dump-header|trace|trace-ascii|stderr|libcurl|etag-save|hsts|alt-svc)$/, 'ocD') : [...page, ...after(/^--(output-file|append-output|save-cookies|warc-file|rejected-log|hsts-file)$/, 'oa', 'OPeiBtTwQUlARDIX')];
      const f = to.map((w) => (w === '-' || !w ? null : at(p, w))).find((w) => bad(w));
      if (f) return f;
      if ((p.prog === 'wget' ? !page.length : p.words.some((w) => /^(-[a-zA-Z]*O|--remote-name.*)$/.test(w))) && bad(p.dir)) return p.dir;
      continue;
    }
    if (/^(sort|tree)$/.test(p.prog)) {
      const f = after(/^--output$/, 'o').map((w) => at(p, w)).find((w) => bad(w));
      if (f) return f;
      continue;
    }
    if (p.prog === 'git') {
      let i = 0;
      const where = [p.dir];
      for (; i < p.words.length && p.words[i].startsWith('-'); i++) {
        const v = /^(-C|--git-dir|--work-tree)(?:=(.+))?$/.exec(p.words[i]);
        if (v) where.push(at(p, v[2] ?? p.words[i + 1] ?? ''));
        if (/^(-C|-c|--git-dir|--work-tree|--namespace|--config-env)$/.test(p.words[i])) i++;
      }
      const sub = low[i] ?? '';
      const rest = low.slice(i + 1);
      // git diff --output=<file>, in whatever git command: from where it stands or from -C.
      for (const w of after(/^--(output|output-directory)$/, ''))
        for (const d of where.length > 1 ? where : [p.dir]) {
          const f = w ? at({ ...p, dir: d }, w) : null;
          if (bad(f)) return f;
        }
      const reads =
        (GIT_READS.test(sub) && !(sub === 'grep' && p.words.some((w) => /^(-[a-zA-Z]*O|--open-files)/.test(w))) && !(sub === 'reflog' && /^(expire|delete)$/.test(rest[0] ?? '')) && !(sub === 'fetch' && rest.some((w) => !w.startsWith('-') && /^\+?[^:/]+:[^:/]/.test(w)))) || !sub ||
        (sub === 'branch' && !rest.some((w) => !w.startsWith('-') || /^-[a-z]*[dmcfu]/.test(w) || /^--(delete|move|copy|force|set-up|unset|edit)/.test(w))) ||
        (/^(worktree|stash)$/.test(sub) && /^(list|show)$/.test(rest[0] ?? '')) ||
        (sub === 'config' && rest.some((w) => /^(--get.*|--list|-l|get|list)$/.test(w))) ||
        (sub === 'remote' && (!rest.length || /^(-v|show|get-url)$/.test(rest[0])));
      // -C goes on from the one before it; the last place is the one that counts.
      const last = where.length > 1 && where[where.length - 1] ? where[where.length - 1]! : where[0];
      if (!reads && [last, ...where.slice(1)].some((d) => d && theirs(x, d))) return last;
      if (!reads && /^(worktree|clone|init|archive|bundle|format-patch|checkout-index)$/.test(sub)) {
        const f = placesOf({ ...p, words: p.words.slice(i + 1) }).find((w) => bad(w));
        if (f) return f;
      }
      continue;
    }
    if (COPIES.test(p.prog)) {
      const t = low.findIndex((w) => /^-dest(ination)?$/.test(w));
      const to = t >= 0 ? p.words[t + 1] : ((p.prog === 'rsync' ? undefined : after(/^--target-directory$/, p.prog === 'ln' || p.prog === 'cp' || p.prog === 'install' ? 't' : '')[0]) ?? (p.prog === 'robocopy' ? plain[1] : plain[plain.length - 1]));
      if (to && bad(at(p, to))) return at(p, to);
      // Takes the files away where they were.
      const f = low.some((w) => /^(--remove-source-files|--log-file|\/mov|\/move)/.test(w)) && placesOf(p).find((w) => bad(w));
      if (f) return f;
      continue;
    }
    if (CHANGES.test(p.prog)) {
      const f = [p.dir, ...placesOf(p)].find((w) => bad(w));
      // Standing elsewhere matters only for names without a folder.
      if (f && (f !== p.dir || plain.some((w) => !/^([\\/~]|[a-z]:)/i.test(w)))) return f;
      continue;
    }
    // Anything else (npm, make, a script) may write where it stands and in what it is told about.
    const f = [p.dir, ...placesOf(p)].find((w): w is string => !!w && theirs(x, w));
    if (f) return f;
    const code = INLINE.test(p.prog) && (low.some((w) => /^-(c|e|-eval|p|pe|ne|i.*)$/.test(w)) || !plain.length);
    const script = code || /^(sed|g?awk|yq)$/.test(p.prog);
    // A place inside a longer word: code, a script for sed, an option with several values.
    const texts = code ? [command] : p.words.filter((w) => /[\\/]/.test(w) && !w.includes('://'));
    for (const one of texts) {
      const text = one.replace(/\\\\/g, '\\');
      for (const root of [x.project, ...x.siblings].flatMap((r) => [r, real(r)]))
        for (let i = fold(text).indexOf(fold(root)); i >= 0; i = fold(text).indexOf(fold(root), i + 1)) {
          const full = root + (/^[^'"`\s),;]*/.exec(text.slice(i + root.length))?.[0] ?? '');
          if (theirs(x, full)) return full;
        }
      if (script) for (const m of text.matchAll(/(?:\.\.[\\/])+[^'"`\s),;]*|\.\.(?=['"])/g)) {
        const full = p.dir && path.resolve(p.dir, m[0]);
        if (full && theirs(x, full)) return full;
      }
    }
  }
  return null;
}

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
    if (!others.some((o) => within(o, full)) && mine(x, full)) return null;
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
      for (const w of [p.dir, ...placesOf(p)]) {
        const o = w && others.find((y) => within(y, w));
        if (o) return `${who} works only in its own project (${x.project}). This command uses another one: ${o}.`;
      }
    }
  const out = writesOutside(command, start, shell, x);
  if (out) return `${who} changes files only in its own folder (${x.home}). This command could write in ${out}, which is outside it. Run it in your own folder; reading there is fine (cat, grep, git log). If the task needs it, leave it and write it in your report.`;
  // A worker never sends work out (Cross-check refuses that, also when it is off).
  if (x.manager) {
    const no = outgoing(command, start, shell).find((o) => !(x.mayPush && o.what === 'git push'));
    if (no)
      return `${who} does not send work out by itself (${no.what}). Finish and check the work, commit it, and tell the user with /team/ready that it is ready. ` + 'The user then presses "Wrap up and push" above your chat, or turns "Works on its own" off to let you do a release or a deploy.';
  }
  return null;
}

/** What a permission question in a worker's terminal may not be answered with by its manager: that stays with the user. */
export function managerMayAllow(asked: string, agent?: string): string | null {
  // Codex asks when it wants out of its sandbox. Its question does not say in which folder the command would run, so nobody
  // but the user can tell what it would write. Claude and Gemini were checked before they asked (teamRefuses).
  if (agent === 'codex') return 'Codex asks to work outside its own folder or on the network, and iAgentHub can not check where that would write';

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
