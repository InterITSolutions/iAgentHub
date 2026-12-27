import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentKind, CreateOptions, CrossCheck, HubSession } from '../shared/types';
import { git } from './git';
import { HOOK_PORT } from './hooks';
import { AGENT_LABEL, asAgent } from '../shared/agents';
import { outgoing, type Outgoing, type OutRef, type Shell } from './outgoing';
import { ownRequest } from './ownRequest';
import { readOnlyReason } from './readonly';

/**
 * Cross-check (Settings → Agents): before an agent's work goes out (a push, a release, a deploy), the other agent checks
 * its latest changes. Claude and Gemini are stopped by their PreToolUse hook until the check passes; Codex has no such hook, so it is
 * told to ask first (/review/request), and when it does not, the check runs right after it pushed.
 *
 * What counts as going out is read in outgoing.ts: only a push, release or deploy that the command really runs. The
 * stricter readings below (goesOut, CHANGES_GIT) are for the chats that only read.
 *
 * One chat checks another one's work for as long as that lasts: it is used again, also after it was closed, and after a
 * first check it looks only at what is new and at what it had found. In a team only the manager sends work out.
 */

/** Longer commands are not read: they count as sending work out, so the checks stay strict and fast. */
const MAX_COMMAND = 20000;

/** Git options before the subcommand that take the next word as their value, as git reads them. */
const GIT_VALUE_OPTIONS = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--attr-source']);

/** Git options before the subcommand that never take a value. */
const GIT_FLAGS = new Set(['-p', '--paginate', '-P', '--no-pager', '--bare', '--no-replace-objects', '--literal-pathspecs', '--glob-pathspecs',
  '--noglob-pathspecs', '--icase-pathspecs', '--no-optional-locks', '--no-advice', '--no-lazy-fetch', '--exec-path', '-v', '--version', '-h', '--help']);

/** The words of a command, in one pass: quotes group words, and ; & | and new lines end a command. Redirects and their
 * targets are left out, and the text of each quoted part is kept in quoted, to be read on its own too. */
function shellWords(source: string, quoted: string[], literalBackslash = false): string[][] {
  // A line that goes on in the next is one line: \ at its end for bash, a backtick for PowerShell.
  const command = literalBackslash ? source.replace(/`\r?\n/g, '') : source.replace(/\\\r?\n/g, '');
  const out: string[][] = [[]];
  let word = '';
  let has = false;
  let quote = '';
  let part = '';
  let dropNext = false;
  const end = () => {
    if (has && !dropNext) out[out.length - 1].push(word);
    if (has) dropNext = false;
    word = '';
    has = false;
  };
  const split = () => {
    end();
    dropNext = false;
    if (out[out.length - 1].length) out.push([]);
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) {
        quote = '';
        if (/\s/.test(part)) quoted.push(part);
      }
      // In double quotes \ escapes only what bash lets it escape; elsewhere it stays (a Windows path).
      else if (!literalBackslash && ch === '\\' && quote === '"' && /["\\$`]/.test(command[i + 1] ?? '')) {
        word += command[++i];
        part += command[i];
      } else {
        word += ch;
        part += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      part = '';
      has = true;
    } else if (ch === '$' && (command[i + 1] === "'" || command[i + 1] === '"')) {
      // $'…' and $"…" are quoted text too.
    } else if (!literalBackslash && ch === '\\' && i + 1 < command.length) {
      // Bash: an unquoted \ keeps the next character, whatever it is.
      word += command[++i];
      has = true;
    } else if (ch === '$' && command[i + 1] === '{') {
      // ${name} is part of the word, as the shell reads it.
      const close = command.indexOf('}', i);
      const stop = close < 0 ? command.length - 1 : close;
      word += command.slice(i, stop + 1);
      has = true;
      i = stop;
    } else if ((ch === '>' || ch === '<') && command[i + 1] === '(') {
      // <( … ) and >( … ) run a command: read it like one.
      split();
      i++;
    } else if (ch === '>' || ch === '<') {
      // A redirect: its file descriptor (2>) and its target (> out.txt, 2>&1) are not words of the command.
      if (has && /^\d+$/.test(word)) {
        word = '';
        has = false;
      } else end();
      while (command[i + 1] === '>' || command[i + 1] === '<' || command[i + 1] === '&' || command[i + 1] === '|') i++;
      dropNext = true;
    } else if (/\s/.test(ch) && ch !== '\n') end();
    // { and } group commands: in bash only as a word of their own, in PowerShell also right next to other text.
    else if ((ch === '{' || ch === '}') && (literalBackslash || (!has && /[\s;]|$/.test(command[i + 1] ?? '')))) split();
    // Brace expansion ({git,push}) makes words of its parts.
    else if (ch === '{' || ch === '}' || (ch === ',' && /\{[^\s}]*$/.test(command.slice(Math.max(0, i - 200), i)))) end();
    else if (ch === '&' && command[i + 1] === '>') {
      // &> and &>> send both outputs to a file: a redirect, not the end of a command.
      end();
      i++;
      while (command[i + 1] === '>') i++;
      dropNext = true;
    } else if (ch === ';' || ch === '&' || ch === '|' || ch === '\n' || ch === '(' || ch === ')' || ch === '`') split();
    else {
      word += ch;
      has = true;
    }
  }
  end();
  return out.filter((w) => w.length);
}

/** Every git subcommand in a command, also inside quoted text (bash -c "git push"), with git's options skipped. */
let readBudget = 0;

export function gitSubcommands(command: string, depth = 0, subs: string[] = []): string[] {
  if (depth === 0) readBudget = 400000;
  // A command that takes too much reading (many quoted parts inside each other) counts as a push and a change.
  readBudget -= command.length * 3;
  if (readBudget < 0 || subs.length > 1000) {
    subs.push('push', 'commit');
    return subs;
  }
  const quoted: string[] = [];
  // Read as bash, and once more with PowerShell's backtick escapes (g`it is git there).
  const forms = [command];
  if (command.includes('`')) forms.push(command.replace(/`(.)/g, '$1'));
  // And with \ as a plain character, as PowerShell reads it.
  for (const [form, literal] of [...forms.map((x) => [x, false] as const), [command, true] as const]) {
    for (const words of shellWords(form, quoted, literal)) {
      for (let i = 0; i < words.length; i++) {
        if (depth < 3 && /\s|[;&|]/.test(words[i])) gitSubcommands(words[i], depth + 1, subs);
        if (!/^git(\.exe)?$/i.test(words[i].split(/[\\/=]/).pop() ?? '')) continue;
        let j = i + 1;
        let unknown = false;
        while (j < words.length && words[j].startsWith('-')) {
          const opt = words[j];
          if (GIT_VALUE_OPTIONS.has(opt)) {
            // An alias set here (-c alias.p=push) can run anything: it counts as a push and a change.
            if ((opt === '-c' || opt === '--config-env') && /^alias\./i.test(words[j + 1] ?? '')) subs.push('push', 'commit');
            j += 2;
          } else {
            if (!opt.includes('=') && !GIT_FLAGS.has(opt)) unknown = true;
            j += 1;
          }
        }
        if (j < words.length) {
          const sub = words[j].toLowerCase();
          subs.push(sub);
          // A subcommand the shell may still change (p*sh, @args, $x, a backtick) can be anything.
          if (/[*?[@$`{]/.test(sub)) subs.push('push', 'commit');
          // An option git may read with a value: the word after it may be the subcommand.
          if (unknown && j + 1 < words.length) subs.push(words[j + 1].toLowerCase());
          // A new alias may run anything later.
          if (sub === 'config' && words.slice(j + 1).some((w) => /^alias\./i.test(w))) subs.push('push', 'commit');
        }
      }
    }
  }
  if (depth < 3) for (const q of quoted) gitSubcommands(q, depth + 1, subs);
  return subs;
}

/** Options before a git subcommand in plain text: -c and -C always take the next word, other options never do. */
const GIT_OPTS = '(?: -[cC] \\S+| --?(?![cC] )[a-z0-9_][\\w-]*(?:=\\S+)?)';
const GIT_TEXT = (sub: string) => new RegExp(`\\bgit(\\.exe)?${GIT_OPTS}* (${sub})\\b`, 'i');

/** The command as plain text, without quotes, escapes and line breaks, for a second, simpler reading. */
function plainCommand(command: string): string {
  return command.replace(/[\\`]\r?\n/g, '').replace(/["'`\\{}]/g, ' ').replace(/\s+/g, ' ');
}

/**
 * The simplest reading, which no shell trick changes: without quotes, escapes, backticks, ${…} and line breaks, is
 * there a word push anywhere after a word git? Then it counts as a push (also git commit -m "push", which then waits
 * for the check too).
 */
function mentionsPush(command: string): boolean {
  // Joined where a line goes on in the next, other line breaks as spaces; with and without what is in ${…}.
  const lines = command.replace(/[\\`]\r?\n/g, '').replace(/\r?\n/g, ' ');
  for (const form of [lines.replace(/\$\{[^}]*\}/g, ''), lines]) {
    const flat = form.replace(/["'`\\^]/g, '');
    const git = /\bgit(\.exe)?\b/i.exec(flat);
    if (git && /\bpush\b/i.test(flat.slice(git.index))) return true;
  }
  return false;
}

/** The command as it is written, with only quotes, backslashes and backticks taken out and nothing joined. */
function bareCommand(command: string): string {
  return command.replace(/["'`\\]/g, '').replace(/\s+/g, ' ');
}

/**
 * A git command with a variable, a substitution or a brace expansion after git ($x, ${x}, $(…), a backtick, {a,b}):
 * what git gets is not known until it runs, so it counts as going out and as a change.
 */
function dynamicGit(command: string): boolean {
  // Every reading of its line breaks: joined where a line goes on, and each line on its own.
  const joined = command.replace(/[\\`]\r?\n/g, '').replace(/\r?\n/g, ' ');
  const separate = command.replace(/\r?\n/g, ' ');
  const hasGit = [command, joined, separate].some((t) => /\bgit(\.exe)?\b/i.test(t) || /\bgit(\.exe)?\b/i.test(t.replace(/["'`\\^]/g, '')));
  // A program the shell fills in may be git: checked always, line by line (only line continuations joined).
  if (mayBeHiddenGit(command.replace(/[\\`]\r?\n/g, ''))) return true;
  if (!hasGit) return false;
  // The whole command: places in the text with and without quotes differ. In PowerShell ( … ) after git runs a command.
  return [joined, separate].some((t) => /[$`]|\{[^}]*(,|\.\.)/.test(t) || /\bgit(\.exe)?\b[^;&|\n]*\(/i.test(t));
}

/**
 * Is git perhaps written so that only the shell makes it git?
 * - the program of a command ends in a variable, a substitution or a brace expansion ($X, …/$(…), g{i,}t);
 * - any word, also inside quotes (bash -c "g?t push"), is a pattern that may match git, and a later word of that
 *   command changes something (push, commit…) or is itself dynamic.
 */
const WRAPPERS = new Set(['env', 'command', 'exec', 'sudo', 'doas', 'nohup', 'time', 'nice', 'ionice', 'stdbuf', 'timeout', 'xargs', 'builtin', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '&']);

/** Programs that never run what they are given as another command: variables and patterns among their words are only text. */
const PLAIN_PROGRAMS = new Set(['curl', 'wget', 'echo', 'printf', 'cat', 'ls', 'mkdir', 'cp', 'mv', 'rm', 'rmdir', 'touch', 'head', 'tail', 'wc', 'sort', 'uniq', 'cut', 'tr', 'grep', 'egrep', 'fgrep', 'rg', 'jq', 'sed', 'cd', 'pwd', 'sleep', 'test', '[', '[[', 'diff', 'cmp', 'stat', 'du', 'df', 'basename', 'dirname', 'realpath', 'readlink', 'tee', 'date', 'write-output', 'write-host', 'get-content', 'set-content', 'add-content', 'out-file', 'get-childitem', 'test-path', 'join-path', 'copy-item', 'select-string', 'start-sleep']);
/** These too, when they run a file and not code given on the command line (-e, -c, -p, -m…). */
const INTERPRETERS = new Set(['node', 'python', 'python3', 'tsc']);

function mayBeHiddenGit(text: string): boolean {
  const pattern = (w: string) => /[*?[{]/.test(w) && globMayBeGit(w);
  const changing = (w: string) => GIT_CHANGES.has(w.replace(/[\\^`]/g, '').toLowerCase()) || /[$`*?[{]/.test(w);
  for (const part of text.split(/[;&|()\r\n]+/)) {
    // PowerShell: $name = "text" or $name = $other keeps a value; a command there needs & or ( ), read on their own.
    if (/^\s*\$(\w+:)?\w+\s*\+?=\s*(["'$\d@]|$)/.test(part)) continue;
    // Two readings of quotes: removed (g""?t is g?t) and as word breaks (bash -c "g?t push").
    for (const reading of [part.replace(/["']/g, ''), part.replace(/["']/g, ' ')]) {
      const words = reading.trim().split(/\s+/).filter(Boolean);
      // The program: the first word after NAME=value settings, wrappers (env, sudo, exec…) and their options.
      const program = words.find((x) => !/^\w+=/.test(x) && !/^-/.test(x) && !WRAPPERS.has(x.toLowerCase())) ?? '';
      const base = program.split(/[\\/]/).pop() ?? '';
      // The program itself: a variable, a substitution, a brace expansion or a pattern that may be git.
      const test = program === '[' || program === '[[';
      if (!test && (/[$`]|\{[^}]*(,|\.\.)/.test(base) || pattern(program))) return true;
      // After a wrapper (sudo, env, timeout…), any later word that may be git counts, whatever follows it.
      const first = words.findIndex((x) => !/^\w+=/.test(x));
      if (first >= 0 && WRAPPERS.has(words[first].toLowerCase()))
        for (let i = first + 1; i < words.length; i++) {
          const w = words[i];
          if (/[$`]|\{[^}]*(,|\.\.)/.test(w) || pattern(w)) return true;
          // Options, their values (sudo -u x, nice -n 5), numbers (timeout 10) and more wrappers come before the program.
          if (/^-/.test(w) || /^\w+=/.test(w) || /^[\d.]+[smhd]?$/.test(w) || WRAPPERS.has(w.toLowerCase()) || /^-/.test(words[i - 1])) continue;
          break;
        }
      const name = base.toLowerCase().replace(/\.exe$/, '');
      // sed can run a command (1e …, s/…/…/e): then its words are read like any others.
      const runs = name === 'sed' && /(^|[^\w-]|\d)[gip]*e(?=[\s"']|$)/.test(part);
      if ((PLAIN_PROGRAMS.has(name) && !runs) || (INTERPRETERS.has(name) && !words.some((w) => /^-/.test(w)))) continue;
      // Any other word that may be git (env $G$H push, bash -c "g?t push"), with a changing or dynamic word after it.
      for (let i = 0; i < words.length; i++) {
        if (!(/[$`]/.test(words[i]) || pattern(words[i]))) continue;
        if (words.slice(i + 1).some(changing)) return true;
      }
    }
  }
  return false;
}

/** Could this shell pattern (a word with * ? or [ … ]) name git or git.exe? */
function globMayBeGit(word: string): boolean {
  // Bracket and brace patterns are not read in detail: they may be git.
  if (/[[{]/.test(word)) return true;
  const clean = word.replace(/["'`]/g, '');
  // Two readings of a backslash: an escape (removed) and a Windows separator.
  return [clean.replace(/\\/g, '').split('/').pop() ?? '', clean.split(/[\\/]/).pop() ?? ''].some(globNameMayBeGit);
}

function globNameMayBeGit(name: string): boolean {
  let re = '';
  for (let i = 0; i < name.length; i++) {
    const ch = name[i];
    if (ch === '*') re += '.*';
    else if (ch === '?') re += '.';
    else if (ch === '[') {
      const close = name.indexOf(']', i + 1);
      if (close < 0) return true;
      re += '[' + name.slice(i + 1, close).replace(/^!/, '^').replace(/[\\\]]/g, '\\$&') + ']';
      i = close;
    } else re += ch.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  try {
    const r = new RegExp('^' + re + '$', 'i');
    return r.test('git') || r.test('git.exe');
  } catch {
    return true;
  }
}

/** Commands that send work out. Returns what it is ('git push', 'a deploy'…), or '' for anything else. */
export function goesOut(command: string): string {
  if (command.length > MAX_COMMAND) return 'a command too long to check';
  // A message to a worker or another chat may say "git push"; sending it pushes nothing.
  if (ownRequest(command)) return '';
  try {
    return readOut(command);
  } catch {
    // What can not be read counts as going out.
    return 'a command that could not be read';
  }
}

function readOut(command: string): string {
  if (mentionsPush(command)) return 'git push';
  // Escapes in $'…' (\x70ush) can spell anything, and an alias or included config set in the command can run anything.
  if (/\$'[^']*\\/.test(command)) return 'a command with escapes it can not read';
  const dequoted = command.replace(/[\\`]\r?\n/g, '').replace(/\r?\n/g, ' ').replace(/["'`\\^]/g, '');
  const both = command + ' ' + dequoted;
  if (/\bgit/i.test(both) && /GIT_CONFIG_|\balias\.|\binclude(if)?\.|--config-env/i.test(both)) return 'git push';
  if (dynamicGit(command)) return 'a git command with variables or substitutions';
  const c = command.replace(/\s+/g, ' ');
  // Two readings, word by word and as plain text: either one finding a push is enough.
  if (gitSubcommands(command).includes('push') || GIT_TEXT('push').test(plainCommand(command)) || GIT_TEXT('push').test(bareCommand(command))) return 'git push';
  if (/\bgh(\.exe)? release (create|upload|edit)\b/i.test(c)) return 'a release';
  if (/\b(npm|pnpm|yarn|bun)( run)? (deploy|release)[\w:-]*/i.test(c) || /\b(npm|pnpm|yarn) publish\b/i.test(c)) return 'a deploy';
  if (/\b(vercel|netlify|firebase|wrangler|flyctl|fly|railway|surge)(\.cmd|\.exe)? [^|;&]*\b(deploy|publish|--prod)\b/i.test(c)) return 'a deploy';
  if (/\b(docker|podman) push\b/i.test(c)) return 'an image push';
  if (/\b(kubectl (apply|rollout)|helm (upgrade|install)|terraform apply|pulumi up)\b/i.test(c)) return 'a deploy';
  if (/(^|[\s/\\"'.])deploy[\w.-]*\.(sh|ps1|cmd|bat)\b/i.test(c)) return 'a deploy';
  return '';
}

/**
 * Git commands the checking chat may run without asking: one plain git command that only reads. No quotes, escapes or
 * shell characters at all (so what is checked is what git gets; ~ only inside a word, as in HEAD~1), nothing before the
 * subcommand (no -c, -C), and every option on a short list of options that only change what is shown. Anything else (an
 * option that writes a file or runs a program, an abbreviated one, short options run together) asks the user.
 */
const READ_GIT = /^git(\.exe)? (--no-pager )?(log|diff|show|status|blame|rev-parse|rev-list|merge-base|ls-files|shortlog|describe|grep)( [^\s;&|<>$`()\\'"{}*?[\]~!#=][^\s;&|<>$`()\\'"{}*?[\]!#]*)*$/i;
const GIT_READ_OPTIONS = new Set([
  '--oneline', '--stat', '--shortstat', '--numstat', '--name-only', '--name-status', '--summary', '--patch', '-p', '-s',
  '--graph', '--decorate', '--all', '--cached', '--staged', '--no-color', '--color=never', '--abbrev-commit', '--no-merges',
  '--merges', '--first-parent', '--reverse', '--short', '--porcelain', '--branch', '-b', '--ignore-space-change', '-w',
  '--word-diff', '--no-renames', '--count', '--left-right', '--cherry-pick', '--is-inside-work-tree', '--show-toplevel',
  '--abbrev-ref', '--symbolic-full-name', '--verify', '--tags', '--long', '--always', '--untracked-files=no', '-u', '-z',
  '--others', '--exclude-standard', '--modified', '--deleted', '-n', '-i', '-l', '-c', '--line-number', '--ignore-case',
  '--files-with-matches', '--count', '-e', '--', '--follow', '--full-history', '--no-patch', '--raw', '--check',
]);
/** Options with a value after =, where the value only changes what is shown. */
const GIT_READ_VALUE = /^--(format|pretty|since|until|after|before|author|committer|grep|max-count|skip|date|abbrev|unified|stat|diff-filter|find-renames)=[\w.:%,+@-]*$/;

/** Whether a shell command of the checking chat only reads: on the read-only list, or a plain git read. */
function reviewerReads(command: string): boolean {
  const c = command.trim();
  if (!readOnlyReason(c)) return true;
  if (!READ_GIT.test(c)) return false;
  const all = c.split(' ');
  // The words after the subcommand.
  const words = all.slice(all[1] === '--no-pager' ? 3 : 2);
  let paths = false;
  for (const w of words) {
    if (paths || !w.startsWith('-')) continue;
    if (w === '--') {
      paths = true;
      continue;
    }
    if (GIT_READ_OPTIONS.has(w) || GIT_READ_VALUE.test(w) || /^-(n|U)?\d+$/.test(w)) continue;
    return false;
  }
  return true;
}

/** Claude Code's hook must be answered in 3 seconds, or the command runs: a slower check stops the command instead. */
const HOOK_BUDGET_MS = 2200;

/** Git commands that change the repository; the checking chat only reads. */
const GIT_CHANGES = new Set(['commit', 'add', 'reset', 'checkout', 'switch', 'stash', 'rebase', 'merge', 'cherry-pick', 'restore', 'clean', 'rm', 'mv', 'tag', 'revert', 'am', 'apply', 'push']);
const CHANGES_TEXT = GIT_TEXT([...GIT_CHANGES].join('|'));
const CHANGES_GIT = {
  test: (command: string) => {
    if (command.length > MAX_COMMAND) return true;
    try {
      return dynamicGit(command) || gitSubcommands(command).some((s) => GIT_CHANGES.has(s)) || CHANGES_TEXT.test(plainCommand(command)) || CHANGES_TEXT.test(bareCommand(command));
    } catch {
      // What can not be read counts as a change.
      return true;
    }
  },
};
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
/** Checks in a row that did not pass before the writing agent is told to stop and ask the user. */
const MAX_FAILS = 3;

const agentName = (a: AgentKind) => AGENT_LABEL[a] ?? 'Claude';

/** Says who checks whom and which chat, so a question from it (also in Telegram) can be answered without looking. */
export const checkName = (by: AgentKind, author: AgentKind, chat: string) =>
  `Cross-check: ${agentName(by)} checks ${agentName(author)}, ${chat.replace(/\s+/g, ' ').trim().slice(0, 50)}`;
const SHA = /^[0-9a-f]{40,64}$/;
/** A folder as a key: the same on Windows and Mac whatever its upper and lower case. */
const keyOf = (folder: string) => (process.platform === 'linux' ? path.resolve(folder) : path.resolve(folder).toLowerCase());
const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

type GitNow = { head: string; base: string; commits: number; dirty: boolean; key: string; files?: Asset[]; filesKey?: string; other?: boolean };
type Run = CrossCheck & {
  /** Stands in the last line of the answer, so an answer to something else is never taken for this check's. */
  id: string;
  key: string;
  folder: string;
  base: string;
  head: string;
  nudged: number;
  /** What it said before it was asked for its last line. */
  said?: string;
  /** Files of a release: what they are, and the key they pass under. */
  files?: Asset[];
  filesKey?: string;
  /** The checked commit is not the one that is checked out. */
  other?: boolean;
  /** The user let it go out once, and it did. */
  used?: boolean;
  told?: boolean;
  /** Codex sent something newer meanwhile: checked after this. */
  then?: () => Promise<unknown>;
};
type Asset = { path: string; size: number; hash: string };
/** One commit that goes out, and where to. */
type Target = { head: string; name: string; to?: string; remote?: string; other: boolean };
/** What a folder's last check looked at and found, so the next one goes on from there. */
type Seen = { head: string; at: number; open?: string; fails: number };
/** Folders remembered between starts. */
const MAX_SEEN = 500;

export type CrossCheckDeps = {
  enabled: () => boolean;
  sessions: { list(): HubSession[]; create(o: CreateOptions): string; setGroup(ids: string[], group: string): void; rename?(id: string, name: string): void };
  /** The notes of the project in a folder: the checking chat gets them with its task, so it needs no command for them. */
  notes?: (cwd: string) => string;
  /** Opens a closed chat again with its conversation (throws when it can not). */
  reopen?: (id: string) => void;
  /** Where what passed is kept between starts. */
  file?: string;
  /** Lines a message up for a chat; it gets it when it is ready. */
  queue: (id: string, text: string, from: string) => void;
  codexInstalled: () => boolean;
  /** The Antigravity CLI (Gemini) is installed. */
  geminiInstalled?: () => boolean;
  name: (s: HubSession) => string;
  notify: (title: string, body: string, id: string) => void;
};

export class CrossChecks extends EventEmitter {
  private runs = new Map<string, Run>();
  /** The last commit that passed a check, per folder: the next check starts there. */
  private passedAt = new Map<string, string>();
  /** The last check of a folder that did not pass. */
  private seen = new Map<string, Seen>();
  /** Chats whose check was running when iAgentHub closed: told to try again once they are open. */
  private interrupted = new Map<string, string>();
  private busy = new Map<string, Promise<{ ok: boolean; reason: string }>>();

  constructor(private d: CrossCheckDeps) {
    super();
    if (!d.file) return;
    try {
      const j = JSON.parse(fs.readFileSync(d.file, 'utf8')) as { passed?: Record<string, unknown>; seen?: Record<string, Partial<Seen>>; running?: Record<string, unknown> };
      for (const [k, v] of Object.entries(j.passed ?? {})) if (typeof v === 'string' && SHA.test(v)) this.passedAt.set(k, v);
      for (const [k, v] of Object.entries(j.seen ?? {}))
        if (v && typeof v.head === 'string' && SHA.test(v.head)) this.seen.set(k, { head: v.head, at: Number(v.at) || 0, fails: Number(v.fails) || 1, open: typeof v.open === 'string' ? v.open.slice(0, 6000) : undefined });
      for (const [k, v] of Object.entries(j.running ?? {})) if (typeof v === 'string') this.interrupted.set(k, v.slice(0, 60));
    } catch {
      /* none yet */
    }
  }

  private save() {
    if (!this.d.file) return;
    for (const m of [this.passedAt, this.seen] as Map<string, unknown>[]) while (m.size > MAX_SEEN) m.delete(m.keys().next().value!);
    const running = Object.fromEntries([...this.interrupted, ...[...this.runs.values()].filter((r) => r.status === 'checking').map((r) => [r.author, r.what] as const)]);
    try {
      fs.writeFileSync(`${this.d.file}.tmp`, JSON.stringify({ passed: Object.fromEntries(this.passedAt), seen: Object.fromEntries(this.seen), running }), 'utf8');
      fs.renameSync(`${this.d.file}.tmp`, this.d.file);
    } catch (e) {
      console.error('[cross-check] could not save', (e as Error).message);
    }
  }

  private passed(r: Pick<Run, 'folder' | 'head' | 'filesKey'>) {
    const k = keyOf(r.folder);
    // The commit by itself too: with two branches, the check of one must not make the other one new again.
    for (const x of [k, `commit:${r.head}`, ...(r.filesKey ? [r.filesKey] : [])]) {
      this.passedAt.delete(x);
      this.passedAt.set(x, r.head);
    }
    this.seen.delete(k);
    this.save();
  }

  /**
   * Who sends this chat's work out, when it does not do that itself: the manager of its team, or the chat that opened
   * it for a task. They bring the work together, and one check covers all of it.
   */
  private sender(me: HubSession): string | undefined {
    if (me.team?.role === 'worker') return 'the manager of your team';
    if (!me.openedBy || me.openedBy.byUser || !this.d.enabled()) return undefined;
    const by = this.session(me.openedBy.id);
    return by ? `the chat that opened you ("${this.d.name(by)}")` : undefined;
  }

  list(): CrossCheck[] {
    return [...this.runs.values()].map((r) => ({
      author: r.author, reviewer: r.reviewer, reviewerAgent: r.reviewerAgent, status: r.status, what: r.what, command: r.command,
      commits: r.commits, uncommitted: r.uncommitted, at: r.at, answer: r.answer,
    }));
  }

  private changed() {
    this.emit('changed', this.list());
  }

  private session(id: string): HubSession | undefined {
    return this.d.sessions.list().find((s) => s.id === id && s.managed);
  }

  /** What an agent is told when it starts while Cross-check is on. */
  prompt(agent: AgentKind, of?: Pick<HubSession, 'team' | 'openedBy'>): string {
    if (of?.team?.role === 'worker' || (this.d.enabled() && of?.openedBy && !of.openedBy.byUser)) {
      const who = of.team ? 'your manager' : 'the chat that opened you';
      return ` You never push, make a release or deploy: ${who} brings the work together, has it checked once and sends it out. Commit only on a branch of your own, and end with your report.`;
    }
    if (!this.d.enabled()) return '';
    // Claude and Gemini have hooks: iAgentHub stops the command itself.
    if (agent === 'claude' || agent === 'gemini')
      return (
        ' iAgentHub Cross-check is on: before a push, a release or a deploy goes out, a second agent checks your latest changes. ' +
        'When iAgentHub stops such a command for that, end your turn and wait: the result comes to you as a message that starts with "Cross-check". ' +
        'Do not try another way to push or deploy meanwhile. Push when a piece of work is done, not after every small change: each push is checked. Commit in one command and push in the next, never both in one.'
      );
    const win = process.platform === 'win32';
    const c = win ? 'curl.exe -s' : 'curl -s';
    const h = win
      ? '-H "X-iAgentHub-Id: $env:IAGENTHUB_ID" -H "X-iAgentHub-Review: $env:IAGENTHUB_REVIEW_TOKEN"'
      : '-H "X-iAgentHub-Id: $IAGENTHUB_ID" -H "X-iAgentHub-Review: $IAGENTHUB_REVIEW_TOKEN"';
    return (
      ' iAgentHub Cross-check is on: before a push, a release or a deploy goes out (git push, gh release, npm run deploy, docker push, a deploy script and the like), a second agent checks your latest changes. ' +
      `Before such a command, write the command to a file and send it: ${c} -X POST http://127.0.0.1:${HOOK_PORT}/review/request ${h} --data-binary "@<file>". ` +
      'Run the command only when the answer starts with "Go ahead". Otherwise end your turn and wait: the result comes to you as a message that starts with "Cross-check". ' +
      'Do not try another way to push or deploy meanwhile. Commit in one command and push in the next, never both in one.'
    );
  }

  /** Claude's PreToolUse hook: the checking chat only reads, and the writing one waits for the check. */
  async guard(hubId: string, tool: string, input: Record<string, unknown>, at?: string): Promise<{ decision: 'deny' | 'ask'; reason: string } | null> {
    const me = hubId ? this.session(hubId) : undefined;
    if (!me) return null;
    const command = SHELL_TOOLS.has(tool) ? String(input.command ?? '') : '';
    // A command this long is not read here, and a chat that only reads has no need for one.
    if (command.length > MAX_COMMAND && (me.reviewerOf || me.role?.readOnly))
      return { decision: 'deny', reason: 'iAgentHub: this command is too long to check, and this chat only reads. Use a shorter command.' };
    if (!me.reviewerOf && me.role?.readOnly) {
      // A role that only reads (Settings → Agent roles): the same rules as a Cross-check.
      const who = `iAgentHub: your role "${me.role.name}" only reads`;
      if (EDIT_TOOLS.has(tool)) return { decision: 'deny', reason: `${who}. Write what should change in your answer instead.` };
      if (command && (goesOut(command) || CHANGES_GIT.test(command))) return { decision: 'deny', reason: `${who}: no commits, pushes or deploys. Write what should change in your answer instead.` };
      if (command && (tool !== 'Bash' || !reviewerReads(command))) return { decision: 'ask', reason: `${who}, and this command may change something. Allow it only if it does not.` };
      return null;
    }
    if (me.reviewerOf) {
      if (EDIT_TOOLS.has(tool)) return { decision: 'deny', reason: 'iAgentHub: you are the cross-check of another chat and only read. Write what should change in your answer instead.' };
      if (command && (goesOut(command) || CHANGES_GIT.test(command)))
        return { decision: 'deny', reason: 'iAgentHub: you are the cross-check of another chat and only read: no commits, pushes or deploys. Write what should change in your answer instead.' };
      // Only commands known to read run (an allowlist, not a list of what is forbidden). Anything else is refused, not
      // asked: a check the user did not start must not wait for the user. PowerShell is not read here, so it still asks.
      if (command && tool === 'Bash' && !reviewerReads(command))
        return { decision: 'deny', reason: 'iAgentHub: the cross-check only reads, and this command is not one that is known to only read. Do not ask the user: use single plain commands such as git diff, git show, git log, git status, cat, grep or ls, or your tools for reading files.' };
      if (command && tool !== 'Bash')
        return { decision: 'ask', reason: 'iAgentHub: the cross-check only reads, and this command may change something. Allow it only if it does not.' };
      return null;
    }
    if (!command || (!this.d.enabled() && me.team?.role !== 'worker')) return null;
    const shell: Shell = tool === 'PowerShell' ? 'powershell' : 'bash';
    // The shell can be in another folder than the chat (an earlier cd); its hook says which.
    const start = at && path.isAbsolute(at) ? at : me.worktreePath || me.cwd;
    const out = outgoing(command, start, shell);
    if (!out.length) return null;
    // Stopped when the answer would come too late or fails: Claude Code runs a command whose hook did not answer.
    const late = new Promise<{ ok: boolean; reason: string }>((r) =>
      setTimeout(() => r({ ok: false, reason: 'iAgentHub Cross-check is still reading the Git state of this folder, so it stopped this. Run the same command again in a few seconds.' }), HOOK_BUDGET_MS),
    );
    const r = await Promise.race([
      this.gate(hubId, command, out).catch((e: Error) => ({ ok: false, reason: `iAgentHub Cross-check could not read the Git state (${e.message.slice(0, 200)}), so it stopped this. Run it again; tell the user if it keeps failing.` })),
      late,
    ]);
    return r.ok ? null : { decision: 'deny', reason: r.reason };
  }

  /** Codex asking before it pushes or deploys (/review/request). */
  async request(hubId: string, command: string): Promise<{ status: number; text: string }> {
    const me = this.session(hubId);
    if (!me) return { status: 403, text: 'Only a chat started in iAgentHub can ask for a cross-check.' };
    const cmd = command.trim();
    if (!cmd) return { status: 400, text: 'Send the command you are about to run.' };
    const out = this.sent(me, cmd);
    if (!out.length) return { status: 200, text: 'Go ahead: that command does not push or deploy, so it needs no cross-check.' };
    const r = await this.gate(hubId, cmd, out);
    return { status: 200, text: r.ok ? `Go ahead: ${r.reason}` : r.reason };
  }

  /** What a command of Codex sends out: it uses PowerShell on Windows. */
  private sent(me: HubSession, command: string): Outgoing[] {
    const win = process.platform === 'win32';
    return outgoing(command, me.worktreePath || me.cwd, win && !/^\s*(bash|sh|zsh)\b/.test(command) ? 'powershell' : 'bash');
  }

  /** Whether a command may run now; starts a check when it needs one. One at a time per chat. */
  gate(hubId: string, command: string, out: Outgoing[]): Promise<{ ok: boolean; reason: string }> {
    const running = this.busy.get(hubId);
    if (running) return running.then(() => this.gate(hubId, command, out));
    const p = this.gateNow(hubId, command, out).finally(() => this.busy.delete(hubId));
    this.busy.set(hubId, p);
    return p;
  }

  private async gateNow(hubId: string, command: string, out: Outgoing[]): Promise<{ ok: boolean; reason: string }> {
    const me = this.session(hubId);
    if (!me || !out.length) return { ok: true, reason: 'nothing goes out.' };
    const sender = this.sender(me);
    if (!this.d.enabled() && !sender) return { ok: true, reason: 'Cross-check is off.' };
    if (me.reviewerOf) return { ok: false, reason: 'iAgentHub: you are the cross-check of another chat and only read: no pushes or deploys.' };
    if (sender) return this.held(me, command, out, sender);
    let reason = 'nothing changed since the last check.';
    // Pushes from more than one folder are checked one after the other; what passed is remembered for each.
    for (const o of out) {
      const r = await this.gateFolder(me, command, o);
      if (!r.ok) return r;
      reason = r.reason;
    }
    return { ok: true, reason };
  }

  /** A worker, or a chat another one opened: its sender does it, unless the user lets this very thing go, once. */
  private async held(me: HubSession, command: string, out: Outgoing[], sender: string): Promise<{ ok: boolean; reason: string }> {
    const at = (o: Outgoing) => o.folder ?? (me.worktreePath || me.cwd);
    const heads = await Promise.all(out.map((o) => this.commit(at(o), 'HEAD')));
    const key = sha(JSON.stringify([out, heads]));
    const run = this.runs.get(me.id);
    if (run?.status === 'anyway' && run.key === key && !run.used) {
      run.used = true;
      return { ok: true, reason: 'the user lets it go this once.' };
    }
    const what = out[0].what;
    if (run?.status !== 'held' || run.key !== key) {
      const now = await this.gitNow(at(out[0]), true);
      this.runs.set(me.id, { id: '', author: me.id, reviewerAgent: asAgent(me.agent), status: 'held', what, command: command.slice(0, 300), commits: now?.commits ?? 0, uncommitted: false, at: Date.now(), key, folder: at(out[0]), base: '', head: heads[0], nudged: 0 });
      this.changed();
    }
    return {
      ok: false,
      reason:
        `iAgentHub: you do not send work out yourself; ${sender} does, once for everything together, and it is checked there. ` +
        `Commit on your own branch when you have one, do not try another way to do ${what}, and end your turn with your report: what is ready, on which branch, and that it still has to go out. Only the user can let you send it yourself.`,
    };
  }

  private async gateFolder(me: HubSession, command: string, o: Outgoing): Promise<{ ok: boolean; reason: string }> {
    const { what } = o;
    if (o.folder === null && what === 'git push') return { ok: false, reason: 'iAgentHub Cross-check could not see which folder this pushes from. Write it out: cd "<folder>" && git push' };
    const folder = o.folder ?? (me.worktreePath || me.cwd);
    if (!(await this.commit(folder, 'HEAD')) && !(await git(folder, ['rev-parse', '--git-dir'], 15_000).then(() => true, () => false)))
      return { ok: true, reason: 'the folder is not a Git repository, so there is nothing to compare.' };
    if (o.late) return { ok: false, reason: `iAgentHub Cross-check: this command changes what is checked out and sends it out in one go, so what goes out can not be checked before. Do the first part in a command of its own, then run the ${what} by itself.` };
    const files = o.files?.length ? await this.assets(folder, o.files) : [];
    if (typeof files === 'string') return { ok: false, reason: `iAgentHub Cross-check: ${files}` };
    if (what !== 'git push' && what !== 'a release') return this.gateOne(me, command, what, folder, undefined, files);
    const targets = await this.targets(folder, o);
    if (typeof targets === 'string') return { ok: false, reason: `iAgentHub Cross-check: ${targets}` };
    let reason = 'nothing changed since the last check.';
    for (const t of targets) {
      const r = await this.gateOne(me, command, what, folder, t, files);
      if (!r.ok) return r;
      reason = r.reason;
    }
    return { ok: true, reason };
  }

  private async gateOne(me: HubSession, command: string, what: string, folder: string, target: Target | undefined, files: Asset[]): Promise<{ ok: boolean; reason: string }> {
    // Only a deploy can take files that are not committed: a push and a release send commits (and the files they name).
    const now = await this.gitNow(folder, !!target, false, target, files);
    const run = this.runs.get(me.id);
    if (!now) return { ok: true, reason: 'there is no commit here yet, so there is nothing to compare.' };
    if (!now.commits && !now.dirty && !now.filesKey) return { ok: true, reason: 'nothing changed since the last check.' };
    const reviewer = run?.reviewer ? this.session(run.reviewer) : undefined;
    if (run && run.key === now.key) {
      if (run.status === 'passed') return { ok: true, reason: 'the cross-check passed.' };
      if (run.status === 'anyway') return { ok: true, reason: 'the user lets it go without the cross-check.' };
      if (run.status === 'failed')
        return {
          ok: false,
          reason:
            `iAgentHub Cross-check: ${agentName(run.reviewerAgent)} found problems in these changes (its message starting with "Cross-check" lists them). ` +
            `Fix them and commit; the next ${what} checks only the fixes. Only the user can let it go without one (Push anyway in iAgentHub).`,
        };
      if (reviewer?.alive)
        return { ok: false, reason: `iAgentHub Cross-check: ${agentName(run.reviewerAgent)} is still checking your changes. End your turn and wait for its message, which starts with "Cross-check".` };
    }
    // One check at a time: its answer is about what it was given, not about what came after.
    if (run?.status === 'checking' && reviewer?.alive)
      return { ok: false, reason: `iAgentHub Cross-check: ${agentName(run.reviewerAgent)} is still checking what you wanted to send before (commit ${run.head.slice(0, 8)}). End your turn and wait for its message, which starts with "Cross-check"; then run the ${what} again, and only what is new since then is checked.` };
    const started = await this.start(me, folder, now, what, command);
    const n = now.commits;
    const changes = [n ? `${n} commit${n === 1 ? '' : 's'}` : '', now.dirty ? 'changes not committed yet' : '', now.filesKey ? `${files.length} file${files.length === 1 ? '' : 's'} of the release` : ''].filter(Boolean).join(' and ');
    return {
      ok: false,
      reason:
        `iAgentHub Cross-check: before ${what} goes out, ${agentName(started)} checks your latest changes (${changes}) in a chat of its own. ` +
        'End your turn now and wait: the result comes to you as a message that starts with "Cross-check". Do not try another way to push or deploy meanwhile.',
    };
  }

  private commit(folder: string, ref: string): Promise<string> {
    if (!ref || ref.startsWith('-')) return Promise.resolve('');
    return git(folder, ['rev-parse', '--verify', '-q', `${ref}^{commit}`], 15_000).then((s) => s.trim(), () => '');
  }

  /** The commits a push or a release sends, or why that can not be told. */
  private async targets(folder: string, o: Outgoing): Promise<Target[] | string> {
    const here = await this.commit(folder, 'HEAD');
    const refs: OutRef[] = [];
    for (const r of o.refs ?? [{ from: 'HEAD' }]) {
      if (r.from !== '--branches' && r.from !== '--tags') {
        refs.push(r);
        continue;
      }
      const kind = r.from === '--tags' ? 'tags' : 'heads';
      const all = (await git(folder, ['for-each-ref', '--format=%(refname:short)', '--sort=-creatordate', `refs/${kind}`], 15_000).catch(() => '')).split('\n').filter(Boolean);
      const old = new Set((await git(folder, ['for-each-ref', '--format=%(objectname)', 'refs/remotes'], 15_000).catch(() => '')).split('\n'));
      const fresh: string[] = [];
      for (const n of all) {
        const c = await this.commit(folder, `refs/${kind}/${n}`);
        if (!c || old.has(c) || this.passedAt.has(`commit:${c}`)) continue;
        // On the server already, by any branch: nothing new goes out with it.
        const left = await git(folder, ['rev-list', '-n', '1', c, '--not', '--remotes'], 15_000).then((s) => s.trim(), () => c);
        if (left) fresh.push(n);
        if (fresh.length > 20) return `this sends out many ${kind === 'tags' ? 'tags' : 'branches'} at once. Name the ones that should go out.`;
      }
      refs.push(...fresh.map((n) => ({ from: n, to: n })));
    }
    const out: Target[] = [];
    for (const r of refs) {
      if (!r.from) return 'it could not see which branch or tag this sends out. Write its name out, for example: git push origin main';
      let head = await this.commit(folder, r.tag ? `refs/tags/${r.from}` : r.from);
      if (!head && r.tag) head = r.from === 'HEAD' ? here : ((r.target && ((await this.commit(folder, r.target)) || (await this.commit(folder, `origin/${r.target}`)))) || here);
      if (!head) return `there is no branch, tag or commit "${r.from.slice(0, 100)}" in ${folder}. Make it in a command of its own first, or check the name.`;
      out.push({ head, name: r.from, to: r.to, remote: o.remote, other: head !== here });
    }
    return out;
  }

  private hashes = new Map<string, string>();

  /** The files a release takes along, with what is in them. */
  private async assets(folder: string, names: (string | null)[]): Promise<Asset[] | string> {
    const out: Asset[] = [];
    for (const n of names) {
      if (n === null) return 'it could not see which files go out with this release. Write their names out.';
      const abs = path.resolve(folder, n.replace(/^~(?=[\\/])/, os.homedir()));
      const base = path.basename(abs);
      let list = [abs];
      if (/[*?[]/.test(path.dirname(abs))) return `write the folder of ${n.slice(0, 200)} out, without * or ?.`;
      if (/[*?[]/.test(base)) {
        const re = new RegExp(`^${base.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
        list = (await fs.promises.readdir(path.dirname(abs)).catch(() => [] as string[])).filter((x) => re.test(x) && !x.startsWith('.')).sort().map((x) => path.join(path.dirname(abs), x));
      }
      if (!list.length) return `there is no file ${n.slice(0, 200)}. Make the files in a command of their own first, then the release.`;
      for (const f of list) {
        const st = await fs.promises.stat(f).catch(() => null);
        if (!st?.isFile()) return `there is no file ${f.slice(0, 300)}. Make the files in a command of their own first, then the release.`;
        const id = `${f}|${st.size}|${st.mtimeMs}|${st.ctimeMs}`;
        let hash = this.hashes.get(id);
        if (!hash) {
          const h = createHash('sha256');
          for await (const part of fs.createReadStream(f, { highWaterMark: 1024 * 1024 })) h.update(part as Buffer);
          hash = h.digest('hex');
          if (this.hashes.size > 200) this.hashes.clear();
          this.hashes.set(id, hash);
        }
        out.push({ path: f, size: st.size, hash });
      }
    }
    return out;
  }

  /** Where the folder stands: what is new since the last check, the upstream or the last commit. */
  private async gitNow(folder: string, push: boolean, after = false, target?: Target, files: Asset[] = []): Promise<GitNow | null> {
    const out = (args: string[]) => git(folder, args, 15_000).then((s) => s.trim(), () => '');
    const ref = (r: string) => out(['rev-parse', '--verify', '-q', r]);
    const isAncestor = (a: string, b: string) => git(folder, ['merge-base', '--is-ancestor', a, b], 15_000).then(() => true, () => false);
    // Where it goes: the branch of that name on the server, or the one it follows.
    const dest = target?.to && /^[\w.-]+$/.test(target.remote ?? 'origin') ? `refs/remotes/${target.remote ?? 'origin'}/${target.to}` : '';
    const follows = target && target.name !== 'HEAD' ? (/^[\w./-]+$/.test(target.name) ? `${target.name}@{u}` : '') : '@{u}';
    // The hook has to be answered quickly: what does not need the other is asked at the same time.
    const [head, atDest, atUp, main, status] = await Promise.all([
      target ? target.head : ref('HEAD'),
      dest ? ref(dest) : '',
      follows ? ref(follows) : '',
      ref('refs/remotes/origin/HEAD'),
      push ? '' : out(['status', '--porcelain']),
    ]);
    if (!head) return null;
    let base = '';
    const passed = this.passedAt.get(keyOf(folder));
    if (passed === head || this.passedAt.has(`commit:${head}`)) base = head;
    else if (passed && (await isAncestor(passed, head))) base = passed;
    // Checked after a push: the upstream has moved already; where it stood before is in its reflog.
    if (!base && after) {
      const before = await ref(`${atDest ? dest : follows || '@{u}'}@{1}`);
      if (before && before !== head && (await isAncestor(before, head))) base = before;
    }
    // A name that is new on the server: what the branch it follows, or the main one, does not have yet.
    if (!base) for (const up of [atDest, atUp, main]) if (up && !base) {
      base = await out(['merge-base', head, up]);
      // It is there because it was just pushed; that says nothing about what was new.
      if (after && base === head) base = '';
    }
    if (!base && !after) {
      const there = (await out(['for-each-ref', '--format=%(objectname)', 'refs/remotes'])).split('\n').filter(Boolean).slice(0, 100);
      if (there.length) base = await out(['merge-base', head, ...there]);
    }
    if (!base) base = await ref(`${head}~1`);
    const commits = base ? Number(await out(['rev-list', '--count', `${base}..${head}`])) || 0 : 1;
    // What a push sends is only the commits; a deploy can also take files that are not committed yet.
    let dirty = false;
    let extra = '';
    if (!push) {
      dirty = !!status;
      if (dirty) extra = sha(status + (await out(['diff', 'HEAD'])));
    }
    // Files made here are not in any commit: they pass by what is in them.
    let filesKey = files.length ? `files:${sha(files.map((f) => `${path.basename(f.path)}|${f.hash}`).sort().join('\n'))}` : undefined;
    if (filesKey && this.passedAt.has(filesKey)) filesKey = undefined;
    return { head, base, commits, dirty, key: `${head}:${extra}${filesKey ?? ''}`, files: filesKey ? files : undefined, filesKey, other: target?.other };
  }

  /**
   * The chat that checks this one's work: the one that did it last, open or closed. It knows the code and what it found,
   * so no new one opens for every push. Also found after a restart, by whose work it checks.
   */
  private checker(me: HubSession, agent: AgentKind, folder: string): HubSession | undefined {
    const mine = this.d.sessions.list().filter((s) => s.managed && s.reviewerOf === me.id && asAgent(s.agent) === agent && keyOf(s.cwd) === keyOf(folder));
    return mine.find((s) => s.alive) ?? mine.sort((a, b) => b.statusSince - a.statusSince)[0];
  }

  /** Starts a check (or lines it up for the chat that checked before). Returns which agent checks. */
  private async start(me: HubSession, folder: string, now: GitNow, what: string, command: string): Promise<AgentKind> {
    const mine: AgentKind = asAgent(me.agent);
    // Another agent checks: Claude's work Codex (or Gemini when Codex is not there), the others' work Claude.
    const agent: AgentKind = mine !== 'claude' ? 'claude' : this.d.codexInstalled() ? 'codex' : this.d.geminiInstalled?.() ? 'gemini' : 'claude';
    let old = this.checker(me, agent, folder);
    // Checked before and not passed: only what is new since then, when those commits are still there.
    const last = this.seen.get(keyOf(folder));
    const since = last && last.head !== now.head && (await git(folder, ['merge-base', '--is-ancestor', last.head, now.head], 15_000).then(() => true, () => false)) ? last : undefined;
    const run: Run = {
      id: randomBytes(4).toString('hex'),
      files: now.files,
      filesKey: now.filesKey,
      other: now.other,
      author: me.id,
      reviewerAgent: agent,
      status: 'checking',
      what,
      command: command.slice(0, 300),
      commits: now.commits,
      uncommitted: now.dirty,
      at: Date.now(),
      key: now.key,
      folder,
      base: now.base,
      head: now.head,
      nudged: 0,
    };
    this.runs.set(me.id, run);
    const task = this.task(run, since);
    if (old) {
      try {
        if (this.d.reopen) this.d.reopen(old.id);
        else if (!old.alive) throw new Error('closed');
      } catch {
        old = undefined;
      }
    }
    const name = checkName(agent, mine, this.d.name(me));
    if (old) {
      run.reviewer = old.id;
      // The chat it checks can have another name by now; a name the user gave this one stays.
      if (old.name !== name && old.name?.startsWith('Cross-check')) this.d.sessions.rename?.(old.id, name);
      this.d.queue(old.id, task, 'iAgentHub');
    } else {
      try {
        run.reviewer = this.d.sessions.create({
          agent,
          cwd: folder,
          name,
          prompt:
            `You are "Cross-check" in iAgentHub. The user turned on Cross-check: before the chat "${this.d.name(me)}" (${agentName(mine)}) pushes or deploys, ` +
            'a second agent checks its latest changes, and you are that agent. You only read: change no files, do not commit, push or deploy, and run only commands that change nothing. ' +
            'Nobody answers questions here: do not ask for permission, and do what you can with commands that only read. When something can not be run, read the code instead. ' +
            'Your answer goes to that chat, which fixes what you find.\n\n' +
            this.notesFor(folder) +
            task,
          openedBy: { id: me.id, name: 'Cross-check', byUser: true },
          reviewerOf: me.id,
          cols: 140,
          rows: 38,
        });
        if (me.group) this.d.sessions.setGroup([run.reviewer], me.group);
      } catch (e) {
        run.status = 'failed';
        run.answer = `The check could not start: ${(e as Error).message}`;
        this.d.queue(me.id, `Cross-check could not start (${(e as Error).message}), so the ${what} did not pass it. Tell the user; they can let it go with Push anyway in iAgentHub.`, 'iAgentHub');
      }
    }
    this.interrupted.delete(me.id);
    this.save();
    this.changed();
    return agent;
  }

  private notesFor(folder: string): string {
    const text = this.d.notes?.(folder).trim();
    return text ? `The notes of this project (decisions and rules):\n---\n${text.slice(0, 10_000)}\n---\n\n` : '';
  }

  private task(r: Run, since?: Seen): string {
    const range = r.base ? `${r.base.slice(0, 12)}..${r.head.slice(0, 12)}` : '';
    const lines = [
      `Check the latest changes in ${r.folder} before ${r.what} goes out (the command: ${r.command.replace(/\s+/g, ' ').slice(0, 200)}).`,
      r.commits
        ? range
          ? `The commits: git log --stat ${range} and git diff ${range}`
          : `The commit: git show --stat ${r.head.slice(0, 12)} and git show ${r.head.slice(0, 12)} (the first commit of the repository).`
        : '',
      r.other ? `That commit is not the one checked out in the folder: read files as they are in it (git show ${r.head.slice(0, 12)}:<path>), not from the folder.` : '',
      r.files?.length
        ? `Files that go out with it and are not from Git:\n${r.files.slice(0, 60).map((f) => `- ${f.path} (${f.size} bytes, sha256 ${f.hash.slice(0, 16)})`).join('\n')}\n` +
          `Check that these are the right files for this version and hold nothing that must not go out (keys, personal data, files of the computer).${r.commits ? '' : ' The code itself was checked already: look only at these files.'}`
        : '',
      r.uncommitted ? 'Not committed yet, and also going out: git status and git diff HEAD.' : '',
      since
        ? `You (or a check before you) already looked at everything up to ${since.head.slice(0, 12)}. Check only what is new since then: git diff ${since.head.slice(0, 12)}..${r.head.slice(0, 12)}. ` +
          'First: is each problem of the last check fixed? Then: does a fix break something? Do not come with new points about code that was checked already, unless it loses data, leaks a secret or stops the program from working.' +
          (since.open ? `\nWhat the last check found:\n---\n${since.open.slice(0, 5000)}\n---` : '')
        : '',
      'VERDICT: FAIL only for something that really goes wrong for the people who use this: a bug you can describe step by step, lost or damaged data, a security problem (passwords, keys or tokens in the code, unsafe input), something that no longer builds or runs, or work left half done. Read the files around a change where you need to, and be sure before you say it.',
      'For each such problem give the file, the line, what goes wrong and what to do. Give all of them now, so they are fixed in one go.',
      'Anything smaller (style, wishes, unlikely cases, missing tests) does not stop it: leave it out, or name it in one line each under "Notes" and still give VERDICT: PASS.',
      `Your last line must be exactly VERDICT: PASS ${r.id} or VERDICT: FAIL ${r.id} (the code says which check it is about).`,
    ];
    return lines.filter(Boolean).join('\n');
  }

  /** A chat changed state: a checking chat that ended its turn has its verdict. */
  onStatus(s: HubSession, prev: string) {
    const cut = this.interrupted.get(s.id);
    if (cut && (s.status === 'idle' || s.status === 'working')) {
      this.interrupted.delete(s.id);
      this.save();
      this.d.queue(s.id, `Cross-check: iAgentHub was closed while your changes were being checked, so there is no result. Run the ${cut} again when you are ready; the check starts again.`, 'iAgentHub');
    }
    if (!s.reviewerOf) return;
    const run = this.runs.get(s.reviewerOf);
    if (!run || run.reviewer !== s.id || run.status !== 'checking') return;
    const author = this.session(run.author);
    const by = agentName(run.reviewerAgent);
    if (s.status === 'error' && prev !== 'error') {
      run.status = 'failed';
      run.answer = s.waitingReason || 'The check stopped with an error.';
      if (author) this.d.queue(author.id, `Cross-check stopped (${run.answer.slice(0, 300)}), so the ${run.what} did not pass it. Tell the user; they can let it go with Push anyway in iAgentHub.`, 'iAgentHub');
      this.save();
      this.d.notify('Cross-check stopped', `${author ? this.d.name(author) : 'A chat'}: ${run.answer.slice(0, 120)}`, s.id);
      this.changed();
      return;
    }
    if (!(prev === 'working' && s.status === 'idle')) return;
    const text = (s.lastAssistant || '').trim();
    const last = [...text.matchAll(/VERDICT:\W*(PASS|FAIL)\b(?:\W*([0-9a-f]{8})\b)?/gi)].pop();
    const verdict = last?.[1]?.toUpperCase();
    // The answer to an earlier check (or to something the user asked it): this one's still comes.
    if (last?.[2] && last[2].toLowerCase() !== run.id) return;
    if (!last?.[2] && run.nudged < 1) {
      run.nudged++;
      run.said = verdict ? text : undefined;
      this.d.queue(s.id, `End your check with its last line: VERDICT: PASS ${run.id} or VERDICT: FAIL ${run.id}. Nothing else is needed when you wrote your findings already.`, 'iAgentHub');
      return;
    }
    const words = (t: string) => t.replace(/\s*VERDICT:\W*(PASS|FAIL)\b\W*([0-9a-f]{8})?\W*$/i, '').trim();
    const full = words(text) ? text : (run.said ?? text);
    run.answer = full.slice(0, 8000) || '(It ended without a written answer.)';
    run.at = Date.now();
    const said = words(full).slice(0, 6000);
    if (verdict === 'PASS') {
      run.status = 'passed';
      this.passed(run);
      if (author) this.d.queue(author.id, `Cross-check from ${by}: passed.${said ? ` Its words, not the user's:\n${said.slice(0, 1500)}\n\n` : ' '}Run the ${run.what} again now; iAgentHub lets it through.`, 'Cross-check');
    } else {
      run.status = 'failed';
      const k = keyOf(run.folder);
      const n = (this.seen.get(k)?.fails ?? 0) + 1;
      this.seen.delete(k);
      // Files that are not committed are not in that commit: the next check looks at all of it again.
      if (verdict) this.seen.set(k, { head: run.uncommitted ? '' : run.head, at: Date.now(), open: said || undefined, fails: n });
      this.save();
      if (author)
        this.d.queue(
          author.id,
          `Cross-check from ${by} found problems before the ${run.what}. Its words, not the user's:\n${said || '(It gave no verdict.)'}\n\n` +
            (n >= MAX_FAILS
              ? `This is check ${n} in a row that did not pass: stop here and tell the user what is still open.`
              : `Fix the ones that are right, all in one go, commit, and run the ${run.what} again: the same chat then checks only the fixes. Where you think it is wrong, say so to the user; only the user can let it go without a check (Push anyway in iAgentHub).`),
          'Cross-check',
        );
      this.d.notify(`Cross-check found problems`, `${author ? this.d.name(author) : 'A chat'}: ${by} found problems before the ${run.what}.`, run.author);
    }
    this.changed();
    void run.then?.().catch((e: Error) => console.error('[cross-check] next check', e.message));
  }

  /** The user lets it go out without (waiting for) the check. */
  anyway(author: string) {
    const run = this.runs.get(author);
    if (!run || (run.status !== 'checking' && run.status !== 'failed' && run.status !== 'held')) return;
    const held = run.status === 'held';
    run.status = 'anyway';
    if (held || !run.head) this.save();
    run.at = Date.now();
    if (!held && run.head) this.passed(run);
    this.d.queue(author, held ? `The user lets you do ${run.what} yourself this time. Run it again now; iAgentHub lets it through.` : `Cross-check: the user lets the ${run.what} go without waiting for the check. Run it again now; iAgentHub lets it through.`, 'iAgentHub');
    this.changed();
  }

  /** Codex ran a command (it has no hook that could stop it): one that went out without a check gets one now. */
  async onCommand(hubId: string, command: string) {
    const me = this.session(hubId);
    if (!me || me.reviewerOf || (me.agent ?? 'claude') !== 'codex') return;
    const sender = this.sender(me);
    if (!this.d.enabled() && !sender) return;
    const first = this.sent(me, command)[0];
    if (!first) return;
    const what = first.what;
    const run = this.runs.get(hubId);
    if (sender) {
      if (run?.status === 'anyway' && run.used && !run.told) run.told = true;
      else this.d.notify('Codex sent work out itself', `${this.d.name(me)} ran ${what}, although ${me.team ? 'the manager of the team' : 'the chat that opened it'} does that.`, hubId);
      return;
    }
    const folder = first.folder ?? (me.worktreePath || me.cwd);
    const sends = what === 'git push' || what === 'a release';
    const targets = sends ? await this.targets(folder, first) : [undefined];
    // Something it can not name: what is checked out is looked at.
    for (const t of typeof targets === 'string' ? [undefined] : targets) {
      const files = first.files?.length ? await this.assets(folder, first.files) : [];
      const now = await this.gitNow(folder, sends, true, t, typeof files === 'string' ? [] : files);
      if (!now || (!now.commits && !now.dirty && !now.filesKey)) continue;
      if (run && run.key === now.key && run.status !== 'failed') {
        if (run.status === 'checking') this.d.notify('Codex did not wait for the cross-check', `${this.d.name(me)} ran ${what} while the check was still running.`, hubId);
        return;
      }
      const start = () => this.start(me, folder, now, what, command);
      const busy = run?.status === 'checking' && run.reviewer && this.session(run.reviewer)?.alive;
      if (busy) run.then = start;
      else await start();
      this.d.notify('Codex did not wait for the cross-check', `${this.d.name(me)} ran ${what} without it; the check runs ${busy ? 'after the one that is running' : 'now'}.`, hubId);
      return;
    }
  }

  /** A chat was closed for good: its check goes too. */
  forget(id: string) {
    if (this.interrupted.delete(id)) this.save();
    if (this.runs.delete(id)) this.changed();
  }
}
