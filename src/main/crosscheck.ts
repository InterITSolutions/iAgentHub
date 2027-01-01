import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentKind, CreateOptions, CrossCheck, CrossCheckAsk, CrossCheckBy, CrossCheckOption, HubSession } from '../shared/types';
import { git } from './git';
import { HOOK_PORT } from './hooks';
import { AGENT_KINDS, AGENT_LABEL, asAgent } from '../shared/agents';
import { llmIdOf } from '../shared/llm';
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

/**
 * The same for PowerShell (Gemini and Codex on Windows): one plain command, nothing PowerShell would work out (variables,
 * blocks, pipes, other commands), and no path on another computer, which would be given the user's sign-in.
 */
export function powershellReads(command: string): boolean {
  const c = command.trim();
  if (!c || /[;|&$(){}@<>`\r\n#%\u2018-\u201f]/.test(c) || /(^|[\s'"=,:])(\\\\|\/\/)/.test(c)) return false;
  if (/^git(\.exe)?\s/i.test(c)) return reviewerReads(c);
  return /^(get-content|gc|cat|type|get-childitem|gci|ls|dir|select-string|sls|get-item|gi|test-path|get-location|pwd|measure-object)(\s|$)/i.test(c) && !/\s-(outvariable|ov|pipelinevariable|pv|errorvariable|ev|stream)\b/i.test(c) && !/(^|[\s'"])[a-z][\w-]+::?/i.test(c.replace(/(^|[\s'"])[a-z]:(?=[\\/])/gi, '$1'));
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

type GitNow = { head: string; base: string; commits: number; dirty: boolean; key: string; files?: Asset[]; server?: string; other?: boolean };
/** Checked with: an agent, and a model when one was chosen. */
type By = { agent: AgentKind; model?: string };
/** Kept for a chat. fine: it is not asked about the limit any more. */
type ChatBy = CrossCheckBy & { fine?: boolean };
/** What goes to the phone about a check, with buttons. */
export type CheckAsk = { id: string; hubId: string; head: string; body: string; choices: { id: string; label: string; style?: 'yes' | 'no' }[]; remember?: boolean };
/** At this much of its limit the user is asked before an agent checks. */
export const ASK_AT = 80;
/** Without an answer it goes on by itself after this. */
const ASK_MS = 5 * 60_000;
/** A check that did not start, or asks something nobody answers, for this long is stuck. */
const START_MS = 3 * 60_000;
/** One that works but shows nothing new for this long. */
const QUIET_MS = 25 * 60_000;
/** Without a sign of life for this long, what it wrote is read from its conversation file. */
const SILENT_MS = 15_000;
/** A result its chat did not take for this long. */
const UNTAKEN_MS = 2 * 60_000;
const ASKING = 'iAgentHub Cross-check: the user is asked who checks your changes. End your turn and wait: the check starts after that, and its result comes to you as a message that starts with "Cross-check".';

/** Only a choice iAgentHub understands. */
export function cleanBy(v: unknown): CrossCheckBy | undefined {
  const b = v as CrossCheckBy | undefined;
  if (!b || typeof b !== 'object') return undefined;
  if (b.agent === 'auto') return { agent: 'auto' };
  if (!AGENT_KINDS.includes(b.agent)) return undefined;
  const model = typeof b.model === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(b.model) ? b.model : undefined;
  // An own LLM runs through Claude Code only.
  if (model?.startsWith('llm:') && (!llmIdOf(model) || b.agent !== 'claude')) return undefined;
  return { agent: b.agent, model };
}
const optionId = (b: By) => `${b.agent}:${b.model ?? ''}`;
const VERDICT = /^[\s*_`]*VERDICT:[\s*_`]*(PASS|FAIL)[\s*_`]+([0-9a-f]{8})[\s*_`.]*$/i;
/** An answer without its verdict line. */
const wordsOf = (t: string) => t.trim().replace(/\s*VERDICT:[^\n]*$/i, '').trim();
/** Its number, for the last line of the answer and for the buttons. */
const code = () => randomBytes(4).toString('hex');

type Run = Omit<CrossCheck, 'ask' | 'options'> & {
  ask?: CrossCheckAsk;
  model?: string;
  /** The checked chat's own LLM was chosen for it: its code goes to no other agent without the user. */
  own?: boolean;
  /** Who could not finish it. */
  tried?: string[];
  since?: Seen;
  /** When it got its task (or was asked again), and whether it started on it. */
  sentAt?: number;
  worked?: boolean;
  /** The checking chat was still busy with something else when it got this: the end of that is not the end of this. */
  busy?: boolean;
  /** What it wrote before this check, so that is never taken for its answer. */
  before?: string;
  /** Its conversation file is being read now. */
  reading?: boolean;
  /** The result as it was lined up for the chat that waits, until that chat took it. */
  result?: { text: string; at: number };
  /** The message with buttons that is out for it. */
  phone?: string;
  /** Stands in the last line of the answer, so an answer to something else is never taken for this check's. */
  id: string;
  key: string;
  folder: string;
  base: string;
  head: string;
  nudged: number;
  /** What it said before it was asked for its last line, all of it. */
  said?: string;
  /** Files of a release: what they are, and the key they pass under. */
  files?: Asset[];
  /** The server it goes to: what passed for one is not passed for another, which may not have the older commits. */
  server?: string;
  /** The checked commit is not the one that is checked out. */
  other?: boolean;
  /** The user let it go out once, and it did. */
  used?: boolean;
  told?: boolean;
};
type Asset = { path: string; size: number; hash: string; /** Release notes: what they say. */ text?: string };
/** One commit that goes out, and where to. */
type Target = { head: string; name: string; to?: string; remote: string; server: string; other: boolean;
  /** What that server has, when the remote's branches here do not say it (it is pushed to another address). */
  has?: string[];
  /** It is on the server already, as the server itself says: only files go out. */
  there?: boolean };
/** What git and gh are set to in a folder: its remotes with their addresses, and how it pushes. */
type Remotes = { get: (key: string) => string | undefined; urls: Map<string, string>; branch: string };
/** Where a push goes: `name` of the remote whose branches here show what is there, else '' and it is asked at `url`. */
type Place = { name: string; server: string; url: string };
/** Notes as GitHub keeps them, so the ones checked in a file are known again in the draft. */
function notesOf(text: string): Asset[] {
  const t = text.replace(/\r\n/g, '\n').trim();
  return t ? [{ path: 'the release notes', size: t.length, hash: sha(t), text: t }] : [];
}
const assetKey = (f: Asset) => `file:${path.basename(f.path)}|${f.hash}`;
/** An address of a repository, the same for https and ssh. */
const serverKey = (url: string) => url.trim().toLowerCase().replace(/^[a-z+]+:\/\//, '').replace(/^[^@/]*@/, '').replace(/^([\w.-]+):(?!\d+\/)/, '$1/').replace(/(\.git)?\/*$/, '');
/** What a folder's last check looked at and found, so the next one goes on from there. */
type Seen = { head: string; server?: string; at: number; open?: string; fails: number };
/** Folders remembered between starts. */
const MAX_SEEN = 500;
/** How the reasons begin when a server could not be asked. */
const NO_ANSWER = 'GitHub could not be asked';
/** An answer of a server is used this long: enough for a command that is run again because the first answer came too late. */
const FRESH_MS = 8000;

export type CrossCheckDeps = {
  enabled: () => boolean;
  sessions: { list(): HubSession[]; create(o: CreateOptions): string; setGroup(ids: string[], group: string): void; rename?(id: string, name: string): void };
  /** The notes of the project in a folder: the checking chat gets them with its task, so it needs no command for them. */
  notes?: (cwd: string) => string;
  /** Runs the GitHub CLI in a folder (to read a draft that is about to be published). */
  gh?: (cwd: string, args: string[]) => Promise<string>;
  /** Opens a closed chat again with its conversation (throws when it can not). */
  reopen?: (id: string) => void;
  /** Where what passed is kept between starts. */
  file?: string;
  /** The last answer in a chat's conversation file, read now. */
  answer?: (s: HubSession) => Promise<string | undefined>;
  /** Lines a message up for a chat; it gets it when it is ready. */
  queue: (id: string, text: string, from: string) => void;
  codexInstalled: () => boolean;
  /** The Antigravity CLI (Gemini) is installed. */
  geminiInstalled?: () => boolean;
  /** Who checks, from Settings. */
  by?: () => CrossCheckBy | undefined;
  /** How much of its limit an agent may have used before the user is asked, in percent. */
  askAt?: () => number;
  /** How much of its plan limit an agent used (0 to 100); undefined when it is not known. */
  load?: (agent: AgentKind) => number | undefined;
  /** The agents and models there are, the own LLMs too. */
  models?: () => { agent: AgentKind; model: string; label: string }[];
  /** Ends what a chat does now. */
  interrupt?: (id: string) => boolean;
  now?: () => number;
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
  /** What Codex sent without waiting, still to be checked, per chat: one after the other. */
  private after = new Map<string, (() => Promise<unknown>)[]>();
  private busy = new Map<string, Promise<{ ok: boolean; reason: string }>>();
  /** Who checks a chat, when the user chose it for that chat. */
  private chosen = new Map<string, ChatBy>();

  constructor(private d: CrossCheckDeps) {
    super();
    setInterval(() => this.look(), 15_000).unref();
    if (!d.file) return;
    try {
      const j = JSON.parse(fs.readFileSync(d.file, 'utf8')) as { passed?: Record<string, unknown>; seen?: Record<string, Partial<Seen>>; running?: Record<string, unknown>; chosen?: Record<string, unknown> };
      for (const [k, v] of Object.entries(j.chosen ?? {})) {
        const by = cleanBy(v);
        if (by) this.chosen.set(k, { ...by, fine: (v as ChatBy).fine === true || undefined });
      }
      for (const [k, v] of Object.entries(j.passed ?? {})) if (typeof v === 'string' && SHA.test(v)) this.passedAt.set(k, v);
      for (const [k, v] of Object.entries(j.seen ?? {}))
        if (v && typeof v.head === 'string' && SHA.test(v.head)) this.seen.set(k, { head: v.head, at: Number(v.at) || 0, fails: Number(v.fails) || 1, server: typeof v.server === 'string' ? v.server : undefined, open: typeof v.open === 'string' ? v.open.slice(0, 6000) : undefined });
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
      fs.writeFileSync(`${this.d.file}.tmp`, JSON.stringify({ passed: Object.fromEntries(this.passedAt), seen: Object.fromEntries(this.seen), running, chosen: Object.fromEntries(this.chosen) }), 'utf8');
      fs.renameSync(`${this.d.file}.tmp`, this.d.file);
    } catch (e) {
      console.error('[cross-check] could not save', (e as Error).message);
    }
  }

  private passed(r: Pick<Run, 'folder' | 'head' | 'files' | 'server' | 'commits' | 'uncommitted'>) {
    const k = keyOf(r.folder);
    // The commit by itself too: with two branches, the check of one must not make the other one new again.
    // Only the files were looked at when no commit went out with them.
    const commits = r.commits || r.uncommitted || !r.files?.length;
    for (const x of [...(commits ? [k, `commit:${r.head}`] : []), ...(commits && r.server ? [`${k}|${r.server}`, `commit:${r.head}|${r.server}`] : []), ...(r.files ?? []).map(assetKey)]) {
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
      ref: r.ref, by: r.by, ask: r.ask, options: r.status === 'checking' ? this.options(r) : undefined,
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
    // The main conversation of the phone only talks; iAgentHub looks things up for it.
    if (me.phoneMain) return { decision: 'deny', reason: 'iAgentHub: you have no tools in this conversation. Write LOOK lines as your answer instead, as you were told.' };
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
      // asked: a check the user did not start must not wait for the user.
      if (command && !(tool === 'Bash' ? reviewerReads(command) : powershellReads(command)))
        return { decision: 'deny', reason: `iAgentHub: the cross-check only reads, and this command is not one that is known to only read. Do not ask the user: use single plain commands such as git diff, git show, git log, git status, ${tool === 'Bash' ? 'cat, grep or ls' : 'Get-Content, Select-String or Get-ChildItem'}, or your tools for reading files.` };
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
    // This very command, with what it sends now: another place, branch or file is another thing.
    const sends = await Promise.all(out.map(async (o) => {
      const files = await this.files(at(o), o);
      const targets = this.commits(o) ? await this.targets(at(o), o) : (await this.gitNow(at(o), false))?.key;
      return [o, targets ?? '', typeof files === 'string' ? files : files.map(assetKey)];
    }));
    const key = sha(JSON.stringify([command.replace(/\s+/g, ' ').trim(), sends]));
    const run = this.runs.get(me.id);
    if (run?.status === 'anyway' && run.key === key && !run.used) {
      run.used = true;
      return { ok: true, reason: 'the user lets it go this once.' };
    }
    const what = out[0].what;
    if (run?.status !== 'held' || run.key !== key) {
      const [now, head] = [await this.gitNow(at(out[0]), true), await this.commit(at(out[0]), 'HEAD')];
      this.put({ id: '', ref: code(), by: '', author: me.id, reviewerAgent: asAgent(me.agent), status: 'held', what, command: command.slice(0, 300), commits: now?.commits ?? 0, uncommitted: false, at: Date.now(), key, folder: at(out[0]), base: '', head, nudged: 0 });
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
    // Its title, or that it is a draft again.
    if (this.nothing(o)) return { ok: true, reason: 'it publishes nothing.' };
    const files = await this.files(folder, o);
    if (typeof files === 'string') return this.stop(me, command, o, folder, files);
    if (!this.commits(o)) return this.gateOne(me, command, what, folder, undefined, files);
    const targets = await this.targets(folder, o);
    if (typeof targets === 'string') return this.stop(me, command, o, folder, targets);
    let reason = 'nothing changed since the last check.';
    for (const t of targets) {
      const r = await this.gateOne(me, command, what, folder, t, files);
      if (!r.ok) return r;
      reason = r.reason;
    }
    return { ok: true, reason };
  }

  private nothing = (o: Outgoing) => o.release?.does === 'edit' && !o.release.publish && o.release.notes === undefined && o.release.notesFile === undefined;

  /**
   * What goes out can not be told, so it does not go. Mostly the agent can write the command another way; when it is
   * GitHub that does not answer, the user sees it and can still let this very command go.
   */
  private stop(me: HubSession, command: string, o: Outgoing, folder: string, why: string): { ok: boolean; reason: string } {
    if (!why.startsWith(NO_ANSWER)) return { ok: false, reason: `iAgentHub Cross-check: ${why}` };
    const key = `stop:${sha(JSON.stringify([command.replace(/\s+/g, ' ').trim(), o]))}`;
    const run = this.runs.get(me.id);
    if (run?.key === key && run.status === 'anyway' && !run.used) {
      run.used = true;
      return { ok: true, reason: 'the user lets it go this once.' };
    }
    if (!(run && this.goes(run)) && !(run?.key === key && run.status === 'failed')) {
      const stopped: Run = { id: '', ref: code(), by: 'iAgentHub', author: me.id, reviewerAgent: asAgent(me.agent), status: 'failed', what: o.what, command: command.slice(0, 300), commits: 0, uncommitted: false, at: Date.now(), key, folder, base: '', head: '', nudged: 0, answer: why };
      this.put(stopped);
      this.phoneFailed(stopped);
      this.changed();
    }
    return { ok: false, reason: `iAgentHub Cross-check: ${why} Try again in a moment; when it stays so, tell the user, who can let it go with Push anyway in iAgentHub.` };
  }

  private async gateOne(me: HubSession, command: string, what: string, folder: string, target: Target | undefined, files: Asset[]): Promise<{ ok: boolean; reason: string }> {
    // Only a deploy can take files that are not committed: a push and a release send commits (and the files they name).
    const now = await this.gitNow(folder, !!target, false, target, files);
    const run = this.runs.get(me.id);
    if (!now) return { ok: true, reason: 'there is no commit here yet, so there is nothing to compare.' };
    if (!now.commits && !now.dirty && !now.files) return { ok: true, reason: 'nothing changed since the last check.' };
    if (run && run.key === now.key) {
      if (run.status === 'passed') return { ok: true, reason: 'the cross-check passed.' };
      if (run.status === 'anyway') return { ok: true, reason: 'the user lets it go without the cross-check.' };
      if (run.status === 'failed')
        return {
          ok: false,
          reason:
            `iAgentHub Cross-check: ${run.by} found problems in these changes (its message starting with "Cross-check" lists them). ` +
            `Fix them and commit; the next ${what} checks only the fixes. Only the user can let it go without one (Push anyway in iAgentHub).`,
        };
      if (this.goes(run))
        return { ok: false, reason: run.ask ? ASKING : `iAgentHub Cross-check: ${run.by} is still checking your changes. End your turn and wait for its message, which starts with "Cross-check".` };
    }
    // One check at a time: its answer is about what it was given, not about what came after.
    if (run && this.goes(run))
      return { ok: false, reason: `iAgentHub Cross-check: ${run.by} is still checking what you wanted to send before (commit ${run.head.slice(0, 8)}). End your turn and wait for its message, which starts with "Cross-check"; then run the ${what} again, and only what is new since then is checked.` };
    const started = await this.start(me, folder, now, what, command);
    if (!started) return { ok: false, reason: ASKING };
    const n = now.commits;
    const changes = [n ? `${n} commit${n === 1 ? '' : 's'}` : '', now.dirty ? 'changes not committed yet' : '', now.files ? `${now.files.length} file${now.files.length === 1 ? '' : 's'} of the release` : ''].filter(Boolean).join(' and ');
    return {
      ok: false,
      reason:
        `iAgentHub Cross-check: before ${what} goes out, ${started} checks your latest changes (${changes}) in a chat of its own. ` +
        'End your turn now and wait: the result comes to you as a message that starts with "Cross-check". Do not try another way to push or deploy meanwhile.',
    };
  }

  private commit(folder: string, ref: string): Promise<string> {
    if (!ref || ref.startsWith('-')) return Promise.resolve('');
    return git(folder, ['rev-parse', '--verify', '-q', `${ref}^{commit}`], 15_000).then((s) => s.trim(), () => '');
  }

  /** A push and a release send commits; a deploy takes the folder as it is. */
  private commits = (o: Outgoing) => o.what === 'git push' || o.what === 'a release';

  private async remotes(folder: string): Promise<Remotes> {
    const [text, branch] = await Promise.all([
      git(folder, ['config', '--get-regexp', '^(remote|branch|push)\\.'], 15_000).catch(() => ''),
      git(folder, ['symbolic-ref', '-q', '--short', 'HEAD'], 15_000).then((s) => s.trim(), () => ''),
    ]);
    const all = new Map<string, string>();
    for (const l of text.split('\n')) {
      const m = /^(\S+)(?: (.*))?$/.exec(l);
      if (m) all.set(m[1], m[2] ?? 'true');
    }
    const urls = new Map<string, string>();
    for (const [k, v] of all) {
      const m = /^remote\.(.+)\.url$/.exec(k);
      if (m) urls.set(m[1], v);
    }
    return { get: (k) => all.get(k), urls, branch };
  }

  /** Every place a push goes to. A remote can have other addresses to push to than the one it gets from, and several. */
  private async places(folder: string, r: Remotes, o: Outgoing): Promise<Place[]> {
    let name = o.remote;
    if (name && !r.urls.has(name)) name = [...r.urls].find(([, u]) => serverKey(u) === serverKey(o.remote!))?.[0];
    const b = r.branch;
    if (!o.remote) name = r.get(`branch.${b}.pushremote`) ?? r.get('remote.pushdefault') ?? r.get(`branch.${b}.remote`) ?? (r.urls.size === 1 ? [...r.urls.keys()][0] : 'origin');
    if (!name || !r.urls.has(name)) return [{ name: '', server: serverKey(o.remote ?? name ?? ''), url: o.remote ?? name ?? '' }];
    // As Git works them out, with its own rules for other addresses (insteadOf).
    const ask = (args: string[]) => git(folder, ['remote', 'get-url', ...args, name!], 15_000).then((t) => t.split('\n').map((x) => x.trim()).filter(Boolean), () => [] as string[]);
    const [from, to] = await Promise.all([ask([]), o.remote && !r.urls.has(o.remote) ? [o.remote] : ask(['--push', '--all'])]);
    const own = serverKey(from[0] ?? r.urls.get(name) ?? '');
    const list = (to.length ? to : from).map((url) => ({ url, server: serverKey(url), name: serverKey(url) === own ? name! : '' }));
    return list.filter((x, n) => list.findIndex((y) => y.server === x.server) === n);
  }

  private asked = new Map<string, { done: number; r: Promise<unknown> }>();

  /** An answer from a server: one that is on its way, or came a moment ago, is used; never an older one. */
  private fresh<T>(key: string, get: () => Promise<T>): Promise<T> {
    const had = this.asked.get(key);
    if (had && (!had.done || Date.now() - had.done < FRESH_MS)) return had.r as Promise<T>;
    const e: { done: number; r: Promise<unknown> } = { done: 0, r: get().finally(() => (e.done = Date.now())) };
    this.asked.set(key, e);
    if (this.asked.size > 100) this.asked.delete(this.asked.keys().next().value!);
    return e.r as Promise<T>;
  }

  /** The commits a server has at the ends of its branches and tags, those that are known here. Empty when it can not be asked: then all goes as new. */
  private async has(folder: string, url: string): Promise<string[]> {
    if (!url || url.startsWith('-')) return [];
    const text = await this.fresh(`ls|${keyOf(folder)}|${url}`, () => git(folder, ['ls-remote', '--heads', '--tags', '--', url], 15_000).catch(() => ''));
    const all = [...new Set(text.split('\n').map((l) => l.split('\t')[0]).filter((x) => SHA.test(x)))].slice(0, 300);
    const here = await Promise.all(all.map((x) => this.commit(folder, x)));
    return [...new Set(here.filter(Boolean))];
  }

  /** The commits a push or a release sends, or why that can not be told. */
  private async targets(folder: string, o: Outgoing): Promise<Target[] | string> {
    const [here, r] = await Promise.all([this.commit(folder, 'HEAD'), this.remotes(folder)]);
    if (o.release) return this.releaseTarget(folder, o.release, here, r);
    const out: Target[] = [];
    for (const p of await this.places(folder, r, o)) {
      const t = await this.pushed(folder, o, r, here, p);
      if (typeof t === 'string') return t;
      out.push(...t);
    }
    return out;
  }

  private async pushed(folder: string, o: Outgoing, r: Remotes, here: string, p: Place): Promise<Target[] | string> {
    const { server } = p;
    const has = p.name ? undefined : await this.has(folder, p.url);
    // The remote's settings count also when it is pushed to another address.
    const remote = p.name || (o.remote && r.urls.has(o.remote) ? o.remote : !o.remote ? (r.get(`branch.${r.branch}.pushremote`) ?? r.get('remote.pushdefault') ?? r.get(`branch.${r.branch}.remote`) ?? (r.urls.size === 1 ? [...r.urls.keys()][0] : 'origin')) : '');
    let list = o.refs;
    // What Git is set to send when the command does not say it, or only says a name.
    const set = remote ? r.get(`remote.${remote}.push`) : undefined;
    if (remote && r.get(`remote.${remote}.mirror`) === 'true') list = [{ from: '--branches' }, { from: '--tags' }];
    else if (set && (!list || list.some((x) => !x.full && !x.from.startsWith('--')))) return `Git is set to send ${set} to ${remote} here. Write out what should go, with its name there, for example: git push ${remote} main:main`;
    if (!list && r.get('push.default') === 'matching') return `Git is set to send every branch with the same name here. Name the one that should go out, for example: git push ${remote || 'origin'} main`;
    if (!list) {
      const up = /^(upstream|tracking)$/.test(r.get('push.default') ?? '') ? r.get(`branch.${r.branch}.merge`)?.replace(/^refs\/heads\//, '') : undefined;
      list = [{ from: 'HEAD', to: up ?? (r.branch || undefined) }];
    }
    const refs: OutRef[] = [];
    for (const x of list) {
      if (x.from !== '--branches' && x.from !== '--tags') {
        refs.push(x.from === 'HEAD' && !x.to ? { ...x, to: r.branch || undefined } : x);
        continue;
      }
      const kind = x.from === '--tags' ? 'tags' : 'heads';
      const all = (await git(folder, ['for-each-ref', '--format=%(refname:short)', '--sort=-creatordate', `refs/${kind}`], 15_000).catch(() => '')).split('\n').filter(Boolean);
      const fresh: string[] = [];
      for (const n of all) {
        const c = await this.commit(folder, `refs/${kind}/${n}`);
        if (!c || this.passedAt.has(`commit:${c}|${server}`)) continue;
        // On that server already, by any of its branches: nothing new goes out with it.
        const left = p.name || has?.length ? await git(folder, ['rev-list', '-n', '1', c, '--not', ...(has ?? [`--remotes=${p.name}`])], 15_000).then((s) => s.trim(), () => c) : c;
        if (left) fresh.push(n);
        if (fresh.length > 20) return `this sends out many ${kind === 'tags' ? 'tags' : 'branches'} at once. Name the ones that should go out.`;
      }
      refs.push(...fresh.map((n) => ({ from: `refs/${kind}/${n}`, to: n })));
    }
    const out: Target[] = [];
    for (const x of refs) {
      if (!x.from) return 'it could not see which branch or tag this sends out. Write its name out, for example: git push origin main';
      const head = await this.commit(folder, x.from);
      if (!head && x.from === 'HEAD') continue;
      if (!head) return `there is no branch, tag or commit "${x.from.slice(0, 100)}" in ${folder}. Make it in a command of its own first, or check the name.`;
      out.push({ head, name: x.from, to: x.to, remote: p.name, server, has, other: head !== here });
    }
    return out;
  }

  /** The repository of a release on GitHub, or null when it is not known. */
  private async repo(folder: string, r: Remotes, rel: NonNullable<Outgoing['release']>): Promise<{ host: string; path: string; name: string } | null> {
    const of = (key: string) => /^([\w-]+(?:\.[\w-]+)+)\/([\w.-]+\/[\w.-]+)$/.exec(key);
    const wanted = rel.repo ? serverKey(rel.repo) : '';
    const names = [...r.urls].map(([name, u]) => ({ name, m: of(serverKey(u)) })).filter((x) => x.m);
    if (wanted) {
      const m = of(wanted) ?? of(`github.com/${wanted}`);
      return m ? { host: m[1], path: m[2], name: names.find((x) => x.m![0] === m[0])?.name ?? '' } : null;
    }
    const hit = names.find((x) => r.get(`remote.${x.name}.gh-resolved`) !== undefined) ?? names.find((x) => x.name === 'upstream') ?? names.find((x) => x.name === 'github') ?? names.find((x) => x.name === 'origin') ?? names[0];
    if (hit) return { host: hit.m![1], path: hit.m![2], name: hit.name };
    // An address with a name of its own for the server (from the SSH settings): gh knows which one it is.
    const m = this.d.gh && of(serverKey(await this.fresh(`repo|${keyOf(folder)}`, () => this.d.gh!(folder, ['repo', 'view', '--json', 'url', '--jq', '.url'])).catch(() => '')));
    return m ? { host: m[1], path: m[2], name: '' } : null;
  }

  /** The commit a name stands for on GitHub; '' when there is none of that name. Throws when it does not answer. */
  private onGithub(folder: string, repo: { host: string; path: string }, ref: string): Promise<string> {
    return this.fresh(`gh|${repo.host}/${repo.path}|${ref}`, async () => {
      try {
        const t = (await this.d.gh!(folder, ['api', '--hostname', repo.host, `repos/${repo.path}/commits/${ref.split('/').map(encodeURIComponent).join('/')}`, '--jq', '.sha'])).trim();
        if (!SHA.test(t)) throw new Error('no commit in the answer');
        return t;
      } catch (e) {
        if (/HTTP (404|422)/.test((e as Error).message)) return '';
        throw e;
      }
    });
  }

  /**
   * The commit a release is made from, as GitHub picks it: its tag there, else the target, else the main branch. GitHub
   * makes it from what it has, so no commit goes out with a release; a tag here says nothing about the one there.
   */
  private async releaseTarget(folder: string, rel: NonNullable<Outgoing['release']>, here: string, r: Remotes): Promise<Target[] | string> {
    if (!rel.tag) return 'it could not see which release this is about. Write its tag out.';
    if (rel.target === '') return 'it could not see what the release is made from (--target). Write it out.';
    const repo = await this.repo(folder, r, rel);
    if (!repo || !this.d.gh) return `${NO_ANSWER}: no repository of this folder on GitHub is known for the release ${rel.tag}.`;
    const server = `${repo.host}/${repo.path}`;
    try {
      const target = rel.target === 'HEAD' ? here : rel.target;
      const [tag, branch, commit] = await Promise.all([
        this.onGithub(folder, repo, `tags/${rel.tag}`),
        target && !SHA.test(target) ? this.onGithub(folder, repo, `heads/${target}`) : '',
        this.onGithub(folder, repo, target || 'HEAD'),
      ]);
      const head = tag || branch || commit;
      // Not there yet: the push before it in the same command brings it. It is checked like that push.
      const local = !head && target ? await this.commit(folder, target) : '';
      if (local) return [{ head: local, name: rel.tag, remote: repo.name, server, has: repo.name ? undefined : [], other: local !== here }];
      if (!head) return target ? `there is no branch or commit "${target.slice(0, 100)}" in ${server}, from which the release is made. Push it first, or check the name.` : `${NO_ANSWER}: ${server} has no commit to make the release from, or can not be read with this account.`;
      return [{ head, name: rel.tag, remote: repo.name, server, there: true, other: head !== here }];
    } catch (e) {
      return `${NO_ANSWER} which commit the release ${rel.tag} is made from (${(e as Error).message.replace(/\s+/g, ' ').slice(0, 160)}).`;
    }
  }

  /** A release as it is on GitHub now; null when there is none. Throws when it can not be read. */
  private draft(folder: string, rel: NonNullable<Outgoing['release']>): Promise<{ draft: boolean; files: Asset[] } | null> {
    return this.fresh(`view|${keyOf(folder)}|${rel.repo ?? ''}|${rel.tag}`, async () => {
      if (!this.d.gh || !rel.tag || rel.tag.startsWith('-')) throw new Error('its tag is not known');
      let text: string;
      try {
        text = await this.d.gh(folder, ['release', 'view', rel.tag, ...(rel.repo ? ['--repo', rel.repo] : []), '--json', 'assets,isDraft,body']);
      } catch (e) {
        if (/release not found/i.test((e as Error).message)) return null;
        throw e;
      }
      const j = JSON.parse(text) as { isDraft?: boolean; body?: string; assets?: { name?: string; size?: number; digest?: string; id?: string; updatedAt?: string }[] };
      const files: Asset[] = (j.assets ?? []).map((a) => ({
        path: `on GitHub/${String(a.name).replace(/[\\/]/g, '_')}`,
        size: Number(a.size) || 0,
        hash: /^sha256:([0-9a-f]{64})$/i.exec(a.digest ?? '')?.[1]?.toLowerCase() ?? sha(`${a.id}|${a.size}|${a.updatedAt}`),
      }));
      return { draft: !!j.isDraft, files: [...files, ...notesOf(String(j.body ?? ''))] };
    });
  }

  /** What goes out and is in no commit: the files named, the notes, and what is in a draft that gets published. */
  private async files(folder: string, o: Outgoing): Promise<Asset[] | string> {
    const rel = o.release;
    const named = o.files?.length ? await this.assets(folder, o.files) : [];
    if (typeof named === 'string' || !rel) return named;
    let notes: Asset[] = [];
    if (rel.notes === null || rel.notesFile === null || rel.notesFile === '-') return 'it could not see the notes of this release. Write them to a file in a command of its own and give its name: --notes-file <file>.';
    if (rel.notesFile !== undefined) {
      const f = path.resolve(folder, rel.notesFile.replace(/^~(?=[\\/])/, os.homedir()));
      const text = await fs.promises.readFile(f, 'utf8').catch(() => null);
      if (text === null) return `there is no file ${f.slice(0, 300)} with the notes. Write it in a command of its own first.`;
      notes = notesOf(text);
    } else if (rel.notes !== undefined) notes = notesOf(rel.notes);
    if (rel.does !== 'edit') return [...named, ...notes];
    try {
      const d = await this.draft(folder, rel);
      if (!d) return `there is no release ${rel.tag} on GitHub.`;
      // It stays a draft: nobody sees it yet, and it is looked at when it is published.
      if (d.draft && !rel.publish) return [];
      // New notes replace the ones there; what is out already is not new.
      return [...(d.draft ? d.files.filter((f) => !notes.length || f.text === undefined) : []), ...notes];
    } catch (e) {
      return `${NO_ANSWER} what is in the release ${rel.tag} (${(e as Error).message.replace(/\s+/g, ' ').slice(0, 160)}).`;
    }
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
    const k = keyOf(folder) + (target ? `|${target.server}` : '');
    const head = target ? target.head : await ref('HEAD');
    if (!head) return null;
    let base = '';
    let all = false;
    const passed = this.passedAt.get(k);
    if (passed === head || this.passedAt.has(`commit:${head}${target ? `|${target.server}` : ''}`)) base = head;
    else if (passed && (await isAncestor(passed, head))) base = passed;
    if (target?.there) base = head;
    if (!base && target) {
      // Only what that server is known to have counts: the branch it goes to, else its other branches, else nothing.
      const there = target.remote ? `refs/remotes/${target.remote}` : '';
      const dest = there && target.to ? `${there}/${target.to}` : '';
      let at = dest ? await ref(dest) : '';
      // Checked after the push: that branch has moved already; where it stood before is in its reflog.
      const moved = after && at === head;
      if (moved) at = await ref(`${dest}@{1}`);
      if (at) base = await out(['merge-base', head, at]);
      else if (target.has) {
        const known = moved || after ? target.has.filter((c) => c !== head) : target.has;
        if (known.length) base = await out(['merge-base', head, ...known]);
      } else if (there) {
        const others = (await out(['for-each-ref', '--format=%(refname) %(objectname)', there])).split('\n').map((l) => l.split(' ')).filter(([n, c]) => c && !(moved && n === dest)).slice(0, 200);
        if (others.length) base = await out(['merge-base', head, ...others.map(([, c]) => c)]);
      }
      all = !base;
    } else if (!base) {
      const [up, main] = await Promise.all([ref('@{u}'), ref('refs/remotes/origin/HEAD')]);
      if (up || main) base = await out(['merge-base', head, up || main]);
      base ||= await ref(`${head}~1`);
    }
    const commits = base === head ? 0 : Number(await out(['rev-list', '--count', base ? `${base}..${head}` : head])) || (all ? 1 : 0);
    // What a push sends is only the commits; a deploy can also take files that are not committed yet.
    let dirty = false;
    let extra = '';
    if (!push) {
      const status = await out(['status', '--porcelain']);
      dirty = !!status;
      if (dirty) {
        // A new file is not in the diff: that it changed shows in its size and time.
        const names = (await out(['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean).slice(0, 5000);
        const stats = await Promise.all(names.map((n) => fs.promises.stat(path.join(folder, n)).then((x) => `${n}|${x.size}|${x.mtimeMs}`, () => n)));
        extra = sha(status + (await out(['diff', 'HEAD'])) + stats.join('\n'));
      }
    }
    // Files that are in no commit pass one by one, by what is in them.
    const fresh = files.filter((f) => !this.passedAt.has(assetKey(f)));
    const tail = fresh.length ? sha(fresh.map(assetKey).sort().join('\n')) : '';
    return { head, base, commits, dirty, key: `${head}:${extra}${tail}@${target?.server ?? ''}`, files: fresh.length ? fresh : undefined, server: target?.server, other: target?.other };
  }

  /**
   * The chat that checks this one's work: the one that did it last, open or closed. It knows the code and what it found,
   * so no new one opens for every push. Also found after a restart, by whose work it checks.
   */
  private checker(me: HubSession, by: By, folder: string): HubSession | undefined {
    const mine = this.d.sessions.list().filter((s) => s.managed && s.reviewerOf === me.id && asAgent(s.agent) === by.agent && (s.model ?? '') === (by.model ?? '') && keyOf(s.cwd) === keyOf(folder));
    return mine.find((s) => s.alive) ?? mine.sort((a, b) => b.statusSince - a.statusSince)[0];
  }

  /** Starts a check. Returns who checks, or undefined when the user is asked first. */
  private async start(me: HubSession, folder: string, now: GitNow, what: string, command: string): Promise<string | undefined> {
    // Checked before and not passed: only what is new since then, when those commits are still there.
    const last = this.seen.get(keyOf(folder));
    const since = last && last.head !== now.head && last.server === now.server && (await git(folder, ['merge-base', '--is-ancestor', last.head, now.head], 15_000).then(() => true, () => false)) ? last : undefined;
    const run: Run = {
      id: code(),
      ref: code(),
      by: '',
      since,
      files: now.files,
      server: now.server,
      other: now.other,
      author: me.id,
      reviewerAgent: 'claude',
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
    const by = this.wanted(me);
    run.own = !!llmIdOf(by.model);
    this.set(run, by);
    this.put(run);
    // Its own LLM is not there any more: nobody else gets the code before the user says so.
    if (run.own && this.d.models && !this.d.models().some((m) => m.model === by.model)) {
      this.ask(run, 'stuck', 'The own LLM that checks this chat is not set up on this computer any more.');
      return undefined;
    }
    const used = this.used(by);
    if (used !== undefined && used >= (this.d.askAt?.() ?? ASK_AT) && !this.chosen.get(me.id)?.fine) {
      this.ask(run, 'limit', `${run.by} has used ${Math.round(used)}% of its limit.`);
      return undefined;
    }
    this.begin(run);
    return run.by;
  }

  /** Gives the check to the agent that is set for it: to the chat that did it before, or to a new one. */
  private begin(run: Run) {
    const me = this.session(run.author);
    if (!me) return;
    const mine = asAgent(me.agent);
    const agent = run.reviewerAgent;
    const { folder, what } = run;
    run.id = code();
    run.at = run.sentAt = this.now();
    run.worked = false;
    run.nudged = 0;
    run.said = undefined;
    run.reviewer = undefined;
    let old = this.checker(me, { agent, model: run.model }, folder);
    const task = this.task(run, run.since);
    if (old) {
      try {
        if (this.d.reopen) this.d.reopen(old.id);
        else if (!old.alive) throw new Error('closed');
      } catch {
        old = undefined;
      }
    }
    const name = checkName(agent, mine, this.d.name(me));
    run.busy = old?.status === 'working';
    run.before = old?.lastAssistant?.trim();
    if (old) {
      run.reviewer = old.id;
      // The chat it checks can have another name by now; a name the user gave this one stays.
      if (old.name !== name && old.name?.startsWith('Cross-check')) this.d.sessions.rename?.(old.id, name);
      this.d.queue(old.id, task, 'iAgentHub');
    } else {
      try {
        run.reviewer = this.d.sessions.create({
          agent,
          model: run.model,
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
    if ((run.status as Run['status']) === 'failed') this.phoneFailed(run);
    this.changed();
  }

  // ---------- who checks ----------

  private now = () => this.d.now?.() ?? Date.now();

  /** It is under way: a chat checks, or the user is asked who does. */
  private goes(run: Run): boolean {
    return run.status === 'checking' && (!!run.ask || !!(run.reviewer && this.session(run.reviewer)?.alive));
  }

  private installed(a: AgentKind): boolean {
    return a === 'codex' ? this.d.codexInstalled() : a === 'gemini' ? !!this.d.geminiInstalled?.() : true;
  }

  /** Who checks this chat: its own choice, else the one from Settings, else another agent than its own. */
  private wanted(me: HubSession): By {
    const by = this.chosen.get(me.id) ?? this.d.by?.();
    if (by && by.agent !== 'auto' && this.installed(by.agent)) return { agent: by.agent, model: by.model || undefined };
    // Claude's work Codex (or Gemini when Codex is not there), the others' work Claude.
    return { agent: asAgent(me.agent) !== 'claude' ? 'claude' : this.installed('codex') ? 'codex' : this.installed('gemini') ? 'gemini' : 'claude' };
  }

  private label(by: By): string {
    return (by.model && this.d.models?.().find((m) => m.agent === by.agent && m.model === by.model)?.label) || (llmIdOf(by.model) ? 'Your own LLM' : agentName(by.agent));
  }

  private set(run: Run, by: By) {
    run.reviewerAgent = by.agent;
    run.model = by.model || undefined;
    run.by = this.label(by);
  }

  /** How much of its plan limit is used; an own LLM has none. */
  private used(by: By): number | undefined {
    return llmIdOf(by.model) ? undefined : this.d.load?.(by.agent);
  }

  /** Who could check this instead, the one that is set first. */
  private options(run: Run): CrossCheckOption[] {
    const now: By = { agent: run.reviewerAgent, model: run.model };
    const models = this.d.models?.() ?? [];
    const out: CrossCheckOption[] = [];
    const add = (by: By, name: string) => {
      const id = optionId(by);
      if (out.some((o) => o.id === id) || run.tried?.includes(id)) return;
      const used = this.used(by);
      out.push({ id, label: `${name}${used === undefined ? '' : ` (${Math.round(used)}% used)`}` });
    };
    if (run.ask?.why === 'stuck' && run.reviewer) out.push({ id: 'wait', label: `Keep waiting for ${run.by}` });
    if (run.ask?.why === 'limit') add(now, `Go on with ${run.by}`);
    if (!llmIdOf(now.model)) {
      // The next smaller one of the same agent: Claude's list goes from strong to light, Codex's ends with the light ones.
      const own = models.filter((m) => m.agent === now.agent && m.model && !llmIdOf(m.model));
      const at = own.findIndex((m) => m.model === now.model);
      const small = now.agent === 'claude' ? own[at < 0 ? 1 : at + 1] : own.at(-1);
      if (small && small.model !== now.model) add({ agent: small.agent, model: small.model }, small.label);
    }
    const me = this.session(run.author);
    for (const a of AGENT_KINDS) if (this.installed(a) && (a !== now.agent || now.model)) add({ agent: a }, a === asAgent(me?.agent) ? `${agentName(a)}, a chat of its own` : agentName(a));
    for (const m of models.filter((x) => llmIdOf(x.model)).slice(0, 2)) if (m.model !== now.model) add({ agent: 'claude', model: m.model }, m.label);
    if (run.ask) out.push({ id: 'anyway', label: 'Push anyway' });
    return out;
  }

  /** Asks the user, here and on the phone. */
  private ask(run: Run, why: CrossCheckAsk['why'], text: string) {
    run.ask = { id: code(), why, text, until: run.own ? 0 : this.now() + ASK_MS };
    const author = this.session(run.author);
    const name = author ? this.d.name(author) : 'A chat';
    const later = run.own ? 'It waits for your answer.' : 'Without an answer in 5 minutes the agent with the most of its limit left checks.';
    this.d.notify('Cross-check: who checks?', `${name}: ${text}`, run.author);
    this.phone(run, `🔎 Cross-check for ${name.replace(/\s+/g, ' ').slice(0, 80)}, before ${run.what}`, `${text} Who checks it?\n${later}`,
      this.options(run).map((o) => ({ ...o, style: o.id === 'anyway' ? 'no' as const : undefined })), true);
    this.changed();
  }

  private phone(run: Run, head: string, body: string, choices: CheckAsk['choices'], remember = false) {
    this.phoneOver(run, 'It no longer waits.');
    run.phone = code();
    this.emit('ask', { id: run.phone, hubId: run.author, head, body, choices, remember } satisfies CheckAsk);
  }

  private phoneOver(run: Run, result: string) {
    if (run.phone) this.emit('asked', run.phone, result);
    run.phone = undefined;
  }

  /** It did not pass: the user can let it go from the phone too, this chat and these commits only. */
  private phoneFailed(run: Run) {
    const author = this.session(run.author);
    const answer = run.answer ?? '';
    const what = [run.commits ? `${run.commits} commit${run.commits === 1 ? '' : 's'} up to ${run.head.slice(0, 8)}` : '', run.uncommitted ? 'changes not committed yet' : '', run.files?.length ? `${run.files.length} file${run.files.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
    this.phone(
      run,
      `🔎 Cross-check stopped ${run.what} of ${(author ? this.d.name(author) : 'a chat').replace(/\s+/g, ' ').slice(0, 80)}${what ? ` (${what})` : ''}. ${run.by} says:`,
      answer.length > 2500 ? `${answer.slice(0, 2500)}…\n(The rest is in iAgentHub.)` : answer || 'No written answer.',
      [{ id: 'anyway', label: 'Push anyway', style: 'no' }],
    );
  }

  /** A new check takes the place of the last one of that chat. */
  private put(run: Run) {
    const old = this.runs.get(run.author);
    if (old && old !== run) this.phoneOver(old, 'Something newer is checked now.');
    this.runs.set(run.author, run);
  }

  /** A button on the phone. Returns why it did nothing. */
  press(id: string, option: string, remember = false): string | undefined {
    const run = [...this.runs.values()].find((r) => r.phone === id);
    if (!run) return 'This no longer waits.';
    try {
      this.choose(run.author, run.ref, option, remember);
      return undefined;
    } catch (e) {
      return (e as Error).message;
    }
  }

  /** The user chose who checks (or Push anyway), for the check that was shown. */
  choose(author: string, ref: string, option: string, remember = false) {
    if (option === 'anyway') return this.anyway(author, ref);
    const run = this.runs.get(author);
    if (!run || run.ref !== ref || run.status !== 'checking') throw new Error('That check is over already. Look at what it says now.');
    const o = this.options(run).find((x) => x.id === option);
    if (!o) throw new Error('That can not be chosen any more.');
    if (option === 'wait') {
      run.ask = undefined;
      run.sentAt = this.now();
      this.phoneOver(run, 'You chose: keep waiting.');
      return this.changed();
    }
    const i = option.indexOf(':');
    const by: By = { agent: option.slice(0, i) as AgentKind, model: option.slice(i + 1) || undefined };
    if (remember) this.chosen.set(author, { ...by, fine: true });
    run.own = !!llmIdOf(by.model);
    this.give(run, by, `You chose: ${o.label}.`);
  }

  /** Somebody else checks from here on; what the one before still says does not count. */
  private give(run: Run, by: By, said: string) {
    const old = run.reviewer ? this.session(run.reviewer) : undefined;
    if (old?.alive && old.status === 'working') this.d.interrupt?.(old.id);
    run.ask = undefined;
    this.phoneOver(run, said);
    this.set(run, by);
    this.begin(run);
  }

  /** The agent with the most of its limit left that did not try this one yet; another one than its own when they are equal. */
  private best(run: Run): By | undefined {
    const mine = asAgent(this.session(run.author)?.agent);
    const left = AGENT_KINDS.filter((a) => this.installed(a) && !run.tried?.includes(optionId({ agent: a })) && (this.d.load?.(a) ?? 0) < 100);
    const agent = left.sort((a, b) => (this.d.load?.(a) ?? 0) - (this.d.load?.(b) ?? 0) || Number(a === mine) - Number(b === mine))[0];
    return agent && { agent };
  }

  /** The checker stopped with an error (mostly its limit): another agent takes over. False when there is none. */
  private takeOver(run: Run, why: string): boolean {
    run.tried = [...(run.tried ?? []), optionId({ agent: run.reviewerAgent, model: run.model })];
    if (run.own) {
      this.ask(run, 'stuck', `${run.by} stopped: ${why.slice(0, 200)}`);
      return true;
    }
    // Its limit counts for all its models.
    if (!run.tried.includes(optionId({ agent: run.reviewerAgent }))) run.tried.push(optionId({ agent: run.reviewerAgent }));
    const by = this.best(run);
    if (!by) return false;
    const before = run.by;
    this.give(run, by, `${this.label(by)} checks it now.`);
    this.d.notify('Cross-check goes on', `${before} stopped (${why.slice(0, 100)}); ${run.by} checks it now.`, run.author);
    return true;
  }

  /** Looks for questions without an answer and checks that do not go on. */
  look() {
    const now = this.now();
    for (const run of [...this.runs.values()]) {
      if (run.status !== 'checking') {
        this.undelivered(run);
        continue;
      }
      if (this.overdue(run)) continue;
      if (run.ask) {
        if (!run.ask.until || now < run.ask.until) continue;
        if (run.ask.why === 'stuck') run.tried = [...(run.tried ?? []), optionId({ agent: run.reviewerAgent }), optionId({ agent: run.reviewerAgent, model: run.model })];
        const by = this.best(run) ?? (run.ask.why === 'limit' ? { agent: run.reviewerAgent, model: run.model } : undefined);
        if (by) this.give(run, by, `No answer, so ${this.label(by)} checks it.`);
        else this.fail(run, `The check did not go on and no other agent is free: ${run.ask.text}`);
        continue;
      }
      const s = run.reviewer ? this.session(run.reviewer) : undefined;
      const quiet = now - Math.max(s?.statusSince ?? 0, run.sentAt ?? run.at);
      const why = !s?.alive
        ? now - (run.sentAt ?? run.at) > 20_000 && 'Its chat was closed before it was done.'
        : s.status === 'waiting'
          ? quiet > START_MS && `${run.by} asks something in its chat and waits there.`
          : s.status === 'working'
            ? now - Math.max(s.updatedAt ?? 0, s.statusSince, run.sentAt ?? 0) > QUIET_MS && `${run.by} has shown nothing new for a long time.`
            : !run.worked && quiet > START_MS && `${run.by} did not start on it.${s.queueNote ? ` ${s.queueNote}` : ''}`;
      if (why) this.ask(run, 'stuck', why);
    }
  }

  /** A verdict nobody told iAgentHub about: looked for in what the checking chat wrote. True when the check ended with it. */
  private overdue(run: Run): boolean {
    const s = run.reviewer ? this.session(run.reviewer) : undefined;
    if (!s) return false;
    if (this.settled(run, s.lastAssistant)) return true;
    if (s.alive && this.now() - Math.max(s.statusSince, s.updatedAt ?? 0, run.sentAt ?? 0) < SILENT_MS) return false;
    if (s.alive && s.status === 'idle' && run.worked && !run.ask) void this.unanswered(run);
    else if (this.d.answer && !run.reading) {
      run.reading = true;
      const { id } = run;
      void this.written(run)
        .then((text) => run.id === id && this.settled(run, text))
        .finally(() => (run.reading = false));
    }
    return false;
  }

  /** Lines the result up for the chat that waits for it. */
  private tell(run: Run, text: string, from: string) {
    this.d.queue(run.author, text, from);
    run.result = { text: text.trim(), at: this.now() };
  }

  /** The result is there but the chat does not take it (text in its input, messages paused): the user is told, once. */
  private undelivered(run: Run) {
    if (!run.result) return;
    const me = this.session(run.author);
    if (!me?.queue?.some((q) => q.text === run.result!.text)) return void (run.result = undefined);
    if (me.status === 'working' || this.now() - Math.max(run.result.at, me.statusSince) < UNTAKEN_MS) return;
    run.result = undefined;
    this.d.notify('The Cross-check is done, its result waits', `${this.d.name(me)}: ${me.queueNote || (me.queuePaused ? 'its messages are paused.' : 'the chat did not take it yet. Is a question open there?')}`, me.id);
  }

  /** It ended without a verdict and nobody else can do it. */
  private fail(run: Run, answer: string) {
    const author = this.session(run.author);
    run.status = 'failed';
    run.ask = undefined;
    run.answer = answer;
    if (author) this.tell(run, `Cross-check stopped (${answer.slice(0, 300)}), so the ${run.what} did not pass it. Tell the user; they can let it go with Push anyway in iAgentHub.`, 'iAgentHub');
    this.save();
    this.d.notify('Cross-check stopped', `${author ? this.d.name(author) : 'A chat'}: ${answer.slice(0, 120)}`, run.reviewer ?? run.author);
    this.phoneFailed(run);
    this.changed();
    this.next(run.author);
  }

  /** The chats with a checker of their own. */
  chosenFor(): Record<string, CrossCheckBy> {
    return Object.fromEntries([...this.chosen].map(([k, { agent, model }]) => [k, { agent, model }]));
  }

  chooseFor(id: string, v: CrossCheckBy | null) {
    const by = v ? cleanBy(v) : undefined;
    if (v && !by) throw new Error('Choose who checks from the list.');
    if (by) this.chosen.set(id, by);
    else this.chosen.delete(id);
    while (this.chosen.size > MAX_SEEN) this.chosen.delete(this.chosen.keys().next().value!);
    this.save();
    this.changed();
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
          : `The commit: git show --stat ${r.head.slice(0, 12)} and git show ${r.head.slice(0, 12)} (the first commit of the repository).${r.commits > 1 ? ` All ${r.commits} commits go out: iAgentHub knows of nothing that is on that server already. Look at the files as they are in that commit, and through git log -p for keys and personal data in older ones.` : ''}`
        : '',
      r.other && r.commits ? `That commit is not the one checked out in the folder: read files as they are in it (git show ${r.head.slice(0, 12)}:<path>), not from the folder.` : '',
      r.files?.length
        ? `Files that go out with it and are not from Git:\n${r.files.slice(0, 60).map((f) => `- ${f.path} (${f.size} ${f.text ? 'characters' : 'bytes'}, ${f.hash.slice(0, 16)})${f.text ? `:\n---\n${f.text.length > 40_000 ? `${f.text.slice(0, 40_000)}\n(cut here: tell the user to look at the rest)` : f.text}\n---` : ''}`).join('\n')}\n` +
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
    if (s.status === 'working') {
      run.worked = true;
      // It goes on by itself after all.
      if (run.ask?.why === 'stuck') {
        run.ask = undefined;
        this.phoneOver(run, 'It goes on by itself.');
        this.changed();
      }
    }
    if (s.status === 'error' && prev !== 'error') {
      const why = s.waitingReason || 'The check stopped with an error.';
      if (!this.takeOver(run, why)) this.fail(run, why);
      return;
    }
    if (s.status !== 'idle') return;
    if (this.settled(run, s.lastAssistant)) return;
    // What it did before ended, or the chat only became ready: this check's task comes next.
    const busy = run.busy;
    run.busy = false;
    if (busy || (prev !== 'working' && !run.worked)) return;
    void this.unanswered(run);
  }

  /** The verdict in an answer: only its last line counts, whole and with the code of this check; anything else is not an answer to it. */
  private verdict(run: Run, text?: string): 'PASS' | 'FAIL' | undefined {
    const last = VERDICT.exec((text ?? '').trim().split('\n').pop() ?? '');
    return last && last[2].toLowerCase() === run.id ? (last[1].toUpperCase() as 'PASS' | 'FAIL') : undefined;
  }

  /** Ends the check when this answer has its verdict. */
  private settled(run: Run, text?: string): boolean {
    const verdict = this.verdict(run, text);
    if (!verdict || this.runs.get(run.author) !== run || run.status !== 'checking') return false;
    this.finish(run, text!, verdict);
    return true;
  }

  /** What the checking chat wrote last, from its conversation file: the state of the chat can be behind it. */
  private async written(run: Run): Promise<string | undefined> {
    const s = run.reviewer ? this.session(run.reviewer) : undefined;
    if (!s) return undefined;
    return (await this.d.answer?.(s).catch(() => undefined)) ?? this.session(s.id)?.lastAssistant;
  }

  /** Its turn is over and no verdict was seen: the file is read a few times, and only then it is asked for its last line. */
  private async unanswered(run: Run) {
    if (run.reading) return;
    run.reading = true;
    const { id } = run;
    const here = () => run.id === id && run.status === 'checking' && this.runs.get(run.author) === run;
    try {
      let text: string | undefined;
      if (!this.d.answer) text = this.session(run.reviewer!)?.lastAssistant;
      else
        for (const ms of [0, 1500, 4000]) {
          if (ms) await new Promise((r) => setTimeout(r, ms));
          text = await this.written(run);
          if (!here() || this.settled(run, text)) return;
        }
      const s = run.reviewer ? this.session(run.reviewer) : undefined;
      // It works again, or asks something: its next end counts.
      if (!s?.alive || s.status !== 'idle') return;
      // An answer from before this check is no answer to it.
      const fresh = (text ?? '').trim();
      const old = VERDICT.test(fresh.split('\n').pop() ?? '') || fresh === run.before;
      this.nudge(run, s, old ? '' : fresh);
    } finally {
      run.reading = false;
    }
  }

  private nudge(run: Run, s: HubSession, text: string) {
    if (run.nudged >= 2) return this.finish(run, text);
    run.nudged++;
    run.sentAt = this.now();
    run.worked = false;
    run.before = text || run.before;
    if (wordsOf(text)) run.said = [run.said, wordsOf(text)].filter(Boolean).join('\n\n');
    this.d.queue(s.id, `This check has no result yet. Answer with its last line alone, exactly: VERDICT: PASS ${run.id} or VERDICT: FAIL ${run.id}. What you wrote before is kept.`, 'iAgentHub');
  }

  /** The check is over: the chat that waits gets the result. */
  private finish(run: Run, text: string, verdict?: 'PASS' | 'FAIL') {
    const author = this.session(run.author);
    const by = run.by;
    const full = [run.said, wordsOf(text)].filter(Boolean).join('\n\n');
    run.ask = undefined;
    run.answer = full.slice(0, 8000) || '(It ended without a written answer.)';
    run.at = Date.now();
    const said = full.slice(0, 6000);
    if (verdict === 'PASS') {
      run.status = 'passed';
      this.phoneOver(run, 'The check passed.');
      this.passed(run);
      if (author) this.tell(run, `Cross-check from ${by}: passed.${said ? ` Its words, not the user's:\n${said.slice(0, 1500)}\n\n` : ' '}Run the ${run.what} again now; iAgentHub lets it through.`, 'Cross-check');
    } else {
      run.status = 'failed';
      const k = keyOf(run.folder);
      const n = (this.seen.get(k)?.fails ?? 0) + 1;
      this.seen.delete(k);
      // Files that are not committed are not in that commit: the next check looks at all of it again.
      if (verdict) this.seen.set(k, { head: run.uncommitted ? '' : run.head, server: run.server, at: Date.now(), open: said || undefined, fails: n });
      this.save();
      if (author)
        this.tell(
          run,
          `Cross-check from ${by} found problems before the ${run.what}. Its words, not the user's:\n${said || '(It gave no verdict.)'}\n\n` +
            (n >= MAX_FAILS
              ? `This is check ${n} in a row that did not pass: stop here and tell the user what is still open.`
              : `Fix the ones that are right, all in one go, commit, and run the ${run.what} again: the same chat then checks only the fixes. Where you think it is wrong, say so to the user; only the user can let it go without a check (Push anyway in iAgentHub).`),
          'Cross-check',
        );
      this.d.notify(`Cross-check found problems`, `${author ? this.d.name(author) : 'A chat'}: ${by} found problems before the ${run.what}.`, run.author);
      this.phoneFailed(run);
    }
    this.changed();
    this.next(run.author);
  }

  /** The next thing Codex sent without waiting, when no check of that chat runs. */
  private next(author: string) {
    const run = this.runs.get(author);
    if (run && this.goes(run)) return;
    const job = this.after.get(author)?.shift();
    if (!job) return void this.after.delete(author);
    void job()
      .catch((e: Error) => console.error('[cross-check] next check', e.message))
      .then(() => this.next(author));
  }

  /** The user lets it go out without (waiting for) the check. */
  anyway(author: string, ref?: string) {
    const run = this.runs.get(author);
    if (run && ref !== undefined && run.ref !== ref) throw new Error('Something newer is checked now. Look at it first.');
    if (!run || (run.status !== 'checking' && run.status !== 'failed' && run.status !== 'held')) return;
    const held = run.status === 'held';
    run.status = 'anyway';
    run.ask = undefined;
    this.phoneOver(run, 'You let it go: Push anyway.');
    if (held || !run.head) this.save();
    const once = held || run.key.startsWith('stop:');
    run.at = Date.now();
    if (!held && run.head) this.passed(run);
    this.d.queue(author, once ? `The user lets you do ${run.what} this time. Run exactly the same command again now; iAgentHub lets it through once.` : `Cross-check: the user lets the ${run.what} go without waiting for the check. Run it again now; iAgentHub lets it through.`, 'iAgentHub');
    this.changed();
    this.next(author);
  }

  /** Codex ran a command (it has no hook that could stop it): one that went out without a check gets one now. */
  async onCommand(hubId: string, command: string) {
    const me = this.session(hubId);
    if (!me || me.reviewerOf || (me.agent ?? 'claude') !== 'codex') return;
    const sender = this.sender(me);
    if (!this.d.enabled() && !sender) return;
    const out = this.sent(me, command);
    if (!out.length) return;
    const what = out[0].what;
    const run = this.runs.get(hubId);
    if (sender) {
      if (run?.status === 'anyway' && run.used && !run.told) run.told = true;
      else this.d.notify('Codex sent work out itself', `${this.d.name(me)} ran ${what}, although ${me.team ? 'the manager of the team' : 'the chat that opened it'} does that.`, hubId);
      return;
    }
    // Everything it sent, each by itself: another branch or another push of the same command must not slip by.
    const jobs: (() => Promise<unknown>)[] = [];
    for (const o of out) {
      if (this.nothing(o)) continue;
      const folder = o.folder ?? (me.worktreePath || me.cwd);
      const found = this.commits(o) ? await this.targets(folder, o) : [undefined];
      const files = await this.files(folder, o);
      const now = (t?: Target) => this.gitNow(folder, this.commits(o), true, t, typeof files === 'string' ? [] : files);
      // Something it can not name: what is checked out is looked at.
      for (const t of typeof found === 'string' ? [undefined] : found) {
        const at = await now(t);
        if (!at || (!at.commits && !at.dirty && !at.files)) continue;
        if (run && run.key === at.key && run.status !== 'failed') {
          if (run.status === 'checking') this.d.notify('Codex did not wait for the cross-check', `${this.d.name(me)} ran ${o.what} while the check was still running.`, hubId);
          continue;
        }
        jobs.push(async () => {
          // What it is measured from was taken right after it was sent; only a pass since then changes it.
          if (this.passedAt.has(`commit:${at.head}${at.server ? `|${at.server}` : ''}`) && !at.dirty && !(at.files ?? []).some((f) => !this.passedAt.has(assetKey(f)))) return;
          await this.start(me, folder, at, o.what, command);
        });
      }
    }
    if (!jobs.length) return;
    this.after.set(hubId, [...(this.after.get(hubId) ?? []), ...jobs]);
    this.d.notify('Codex did not wait for the cross-check', `${this.d.name(me)} ran ${what} without it; it is checked now.`, hubId);
    this.next(hubId);
  }

  /** A chat was closed for good: its check goes too. */
  forget(id: string) {
    if (this.interrupted.delete(id)) this.save();
    this.after.delete(id);
    if (this.chosen.delete(id)) this.save();
    const run = this.runs.get(id);
    if (run) this.phoneOver(run, 'That chat was closed.');
    if (this.runs.delete(id)) this.changed();
  }
}
