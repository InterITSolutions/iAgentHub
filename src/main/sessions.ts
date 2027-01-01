import * as pty from './ptyclient';
import { AgentQuestionScreen, notFromAfar } from './agentQuestion';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanAttached, filesOf, markGone } from './attachments';
import type { AgentKind, CreateOptions, HubSession, ResumeOptions, SessionStatus, Snapshot, SubAgentInfo } from '../shared/types';
import { CODEX_BROWSER_ASK, CodexFollower, codexHasPlaywright, codexTitles, findCodexRollout, findNewRollout, isPacked, parseCodexLine, readCodexInfo, type CodexEvent } from './codex';
import { describeTool } from './describe';
import type { HookPayload } from './hookServer';
import { isNetworkPath } from './media';
import { PROJECTS_DIR } from './paths';
import { asPaste } from '../shared/paste';
import { codexCommand } from './setup';
import { findGeminiTranscript, geminiBrainDir, geminiCommand, geminiFirstMessage, geminiPersonText, geminiTurns, readGeminiInfo, rememberGeminiFolder, writeGeminiSessionSettings, type GeminiApprovals } from './gemini';
import { AGENT_LABEL, asAgent } from '../shared/agents';
import { withCompact } from './compact';
import { healCodexRoots } from './codexRoots';
import { GO_ON, hasOpenTasks, movedOn } from './cutoff';
import { notesPrompt } from './notes';
import { talkPrompt } from './talk';
import { rolePrompt } from './roles';
import { moveConversation, type ChatPlace } from './devices/place';
import { claudeProjectDir } from './devices/syncdata';
import { findTranscript, readTranscriptInfo, UsageTracker } from './transcripts';
import { llmIdOf } from '../shared/llm';
import type { UndoStore } from './undo';

/** Claude's question whether it may work in a folder (its answer, what it shows in a short window), or that of older versions. */
/** The question as a choice that Enter answers with Yes. */
const TRUST_CHOICE = /Yes,?\s*I\s*trust\s*this\s*(folder|repository)|Yes,?\s*proceed/i;
/** How the question starts: the answer is given only when the whole question shows, the choice below it. */
// Claude Code 2.1.35x asks "Trust this folder?" (or "Trust this repository and your home folder?" in a Git repository
// at the home folder), with "No, exit" first.
const TRUST_HEAD = /Quick\s*safety\s*check|Do\s*you\s*trust\s*the\s*(files\s*in\s*this\s*folder|contents\s*of\s*this\s*project)|Trust\s*this\s*(folder|repository(\s*and\s*your\s*home\s*folder)?)\s*\?/i;
/** Claude asks right when it starts; later output that only quotes the question is never answered. */
// Long enough for a start among many (restoring all instances can keep the computer busy for a while).
const TRUST_AUTO_MS = 120_000;
const TRUST_QUESTION = /Yes,?\s*I\s*trust\s*this\s*(folder|repository)|Trust\s*this\s*(folder|repository(\s*and\s*your\s*home\s*folder)?)\s*\?|To\s*trust\s*this\s*folder,?\s*first\s*make|Do\s*you\s*trust\s*the\s*(files\s*in\s*this\s*folder|contents\s*of\s*this\s*project)|Quick\s*safety\s*check/i;

const MAX_BUFFER = 768 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Entry {
  meta: HubSession;
  firstResultPending?: boolean;
  proc?: pty.IPty;
  /** When its program ended by itself, and whether the user ended it; for reopening after Windows stops the app. */
  endedAt?: number;
  userEnded?: boolean;
  buffer: string;
  /** Total characters ever emitted for this entry; terminal chunks are positioned by it. */
  offset: number;
  pending: string;
  pendingStart: number;
  /** The terminal size its program runs at now. */
  size?: { cols: number; rows: number };
  flushTimer?: NodeJS.Timeout;
  lastRefresh: number;
  refreshTimer?: NodeJS.Timeout;
  startTimer?: NodeJS.Timeout;
  /** A hook arrived since the process started. */
  sawHook?: boolean;
  trustWaiting?: boolean;
  /** Its question began to show and the choice below it is not there yet. */
  trustPart?: NodeJS.Timeout;
  remoteScreen?: AgentQuestionScreen;
  /** Answers and messages from a phone with words that stand in iAgentHub's own questions: seen again on the screen they are not one. */
  said?: string[];
  /** Counts what was typed into it, by anyone. */
  typed?: number;
  /** The trust question of this run was answered, by iAgentHub or by the user. */
  trustAnswered?: boolean;
  /** When this run of the terminal started. */
  spawnedAt?: number;
  usage?: UsageTracker;
  /** File content before Claude first changed it in this run (null: the file did not exist). */
  originals?: Map<string, string | null>;
  /** Secret given only to this run's terminal; server access requests must carry it. Never saved. */
  token?: string;
  /** The same for a team's manager: requests to /team must carry it. Never saved. */
  teamToken?: string;
  /** Key for opening other chats (/chats/...). */
  chatsToken?: string;
  /** Key for asking for a cross-check (/review/...). */
  reviewToken?: string;
  /** Key for planning tasks at a set time (/schedules/...). Not for a Cross-check chat. */
  scheduleToken?: string;
  /** Key for the project's notes (/notes). */
  notesToken?: string;
  // Codex: no hooks, so its conversation file is followed instead.
  codexSince?: number;
  codexFollower?: CodexFollower;
  codexTimer?: NodeJS.Timeout;
  codexBusy?: boolean;
  /** Continuing a packed conversation: Codex unpacks it into a plain file first; that file is followed once it stops growing. */
  codexUnpack?: { id: string; size: number };
  /** Waiting on a question Codex shows in the terminal (approval, folder trust). */
  codexAsk?: boolean;
  /** It asks whether to use a smaller model: no work follows its answer. */
  codexModelAsk?: boolean;
  /** Messages Codex got in this run, as its conversation file shows them. */
  codexPrompts?: number;
  /** Messages Claude got in this run, as its UserPromptSubmit hook tells them. */
  claudePrompts?: number;
  /** Screen questions are not looked for until then: the screen still shows one that was just answered. */
  codexMute?: number;
  /** Gemini: messages it got in this run (its hooks tell), and the last one, as agy passes it. */
  geminiPrompts?: number;
  geminiInput?: string;
  /** Gemini: a tool call it is about to make; when its result does not come soon, it may ask the user on screen. */
  geminiTool?: { text: string; at: number };
  geminiAskTimer?: NodeJS.Timeout;
  /** When its turn began, and the end of a turn whose answer is still being read. */
  geminiTurnAt?: number;
  geminiStop?: object;
  /** Gemini shows a question in its terminal (allow a tool call); answering it goes on. */
  geminiAsk?: boolean;
  /** The user typed something that was not sent yet. */
  draft?: boolean;
  /** The unsent text in a Codex input is a message iAgentHub typed there: trying again only presses Enter. */
  hubDraft?: boolean;
  /** The text of that draft: only the same message may be sent with it. */
  hubText?: string;
  /** `typed` when it was left there: a key since then can have changed it. */
  hubTyped?: number;
  /** The first task this run was started with, until Claude reports it got it. */
  startPrompt?: string;
  /** Context window Claude Code reported. */
  window?: number;
  /** The agent has ended and left a shell in its terminal. */
  agentEnded?: boolean;
  /** Claude Code's status line reported this conversation since it was started, so it is running. */
  reported?: boolean;
}

const agentOf = (m: HubSession): AgentKind => asAgent(m.agent);

/** A team place from another computer, only with what it may have. */
function cleanTeamRef(v: unknown): HubSession['team'] {
  const t = (v ?? {}) as Record<string, unknown>;
  if (typeof t.id !== 'string' || !/^[\w-]{1,80}$/.test(t.id) || (t.role !== 'manager' && t.role !== 'worker') || typeof t.name !== 'string') return undefined;
  return { id: t.id, role: t.role, name: t.name.slice(0, 40), job: typeof t.job === 'string' ? t.job.slice(0, 60) : undefined };
}

/** A role from another computer. */
function cleanChatRole(v: unknown): HubSession['role'] {
  const r = (v ?? {}) as Record<string, unknown>;
  if (typeof r.name !== 'string' || typeof r.text !== 'string') return undefined;
  return { name: r.name.slice(0, 80), text: r.text.slice(0, 20_000), readOnly: typeof r.readOnly === 'boolean' ? r.readOnly : undefined };
}

/** The conversation file of a conversation, for each agent. */
function transcriptOf(agent: AgentKind, id: string): string | undefined {
  if (!id) return undefined;
  return agent === 'codex' ? findCodexRollout(id) : agent === 'gemini' ? findGeminiTranscript(id) : findTranscript(id);
}

function findOnPath(exe: string): string | undefined {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const f = path.join(dir, exe);
    if (fs.existsSync(f)) return f;
  }
  return undefined;
}

/** Windows PowerShell 5.1 does not escape embedded quotes when it passes an argument to a native program. */
function escapeForLegacyPowerShell(s: string): string {
  let r = s.replace(/(\\*)"/g, (_m, bs: string) => bs + bs + '\\"');
  if (/\s/.test(r)) r = r.replace(/(\\+)$/, '$1$1');
  return r;
}

/** Written to the terminal, unseen, when the agent has ended and a shell follows, whatever its prompt looks like. */
const ENDED = ']7791;iagenthub-agent-ended';
const ENDED_SEQ = '\x1b' + ENDED + '\x07';
const PS_ENDED = ` } finally { [Console]::Write([char]27 + '${ENDED}' + [char]7) }`;
const SH_ENDED = `; printf '\\033${ENDED}\\007'`;
/** Claude started again by "claude" in the chat's own terminal (psClaudeAgain): it says when it ends, like a start from the app. */
const STARTED = ']7791;iagenthub-agent-started';
const STARTED_SEQ = '\x1b' + STARTED + '\x07';

/** A text for an agent that can not be put on a command line. */
function promptFile(text: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iagenthub-'));
  const file = path.join(dir, 'task.txt');
  fs.writeFileSync(file, text, { encoding: 'utf8', mode: 0o600 });
  setTimeout(() => fs.rm(dir, { recursive: true, force: true }, () => {}), 15 * 60_000).unref();
  return file;
}

/**
 * Codex gets iAgentHub's instructions as a one-run setting (-c developer_instructions=...); its own settings file is not touched.
 * The value is TOML, and a JSON string is a valid TOML string.
 */
/**
 * Claude Code with an own LLM starts asking before every change, command and browser step, whatever mode Claude
 * Code was set to start in: the user approves what a model of their own does, also when it is not Anthropic's.
 */
function ownLlmArgs(claudeArgs: string[]): string[] {
  const at = claudeArgs.indexOf('--permission-mode');
  const rest = at >= 0 ? claudeArgs.filter((_a, i) => i !== at && i !== at + 1) : claudeArgs;
  return [...rest.filter((a) => a !== '--dangerously-skip-permissions'), '--permission-mode', 'default'];
}

function buildCodexLaunch(
  codexArgs: string[],
  prompt: string | undefined,
  servers: boolean,
  extraSystem = '',
  trustDirs: string[] = [],
  addDir?: string,
  more = '',
  browserAsk = false,
): { file: string; args: string[]; promptEnv?: string; sysEnv: string; exe?: string; trustEnv?: string; addDirEnv?: string } {
  const body = CODEX_SYSTEM_PROMPT + (servers ? CODEX_SERVER_PROMPT : '') + more + (extraSystem ? ` ${extraSystem}` : '');
  // The mark tells a continued chat whether it already has these instructions (Codex keeps a chat's first ones).
  const sys = 'developer_instructions=' + JSON.stringify(`${body} [iAgentHub instructions ${createHash('sha256').update(body).digest('hex').slice(0, 10)}]`);
  // Folders the user lets iAgentHub trust: trusted for this run only, Codex's own settings file is not touched.
  // Written with TOML's single-quoted strings and no double quotes: Windows PowerShell 5.1 splits an argument that has
  // double quotes and spaces (a folder like "My Projects"). A folder name with a single quote is left to Codex to ask.
  const safe = trustDirs.filter((d) => !/['\x00-\x1f]/.test(d));
  const trust = safe.length ? 'projects={' + safe.map((d) => `'${d}'={trust_level='trusted'}`).join(',') + '}' : undefined;
  const found = codexCommand();
  // codex.cmd (npm) runs through cmd.exe, which can not pass that text safely; it then starts without the instructions.
  const viaCmd = found?.shell ?? false;
  // Without them, a manager's instructions go at the top of its first message.
  if (viaCmd && extraSystem && prompt !== undefined) prompt = `${extraSystem}\n\n${prompt}`;
  if (process.platform === 'win32') {
    const pwsh = findOnPath('pwsh.exe');
    // The program's full path: winget does not always put a "codex" command on the PATH.
    let cmd = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; try { ' + (found && !viaCmd ? '& $env:IAGENTHUB_CODEX_EXE' : 'codex');
    if (!viaCmd) cmd += ' -c $env:IAGENTHUB_SYSTEM';
    if (!viaCmd && trust) cmd += ' -c $env:IAGENTHUB_TRUST';
    if (!viaCmd && addDir) cmd += ' --add-dir $env:IAGENTHUB_ADD_DIR';
    // Plain letters, dots and one "=": safe also through cmd.exe.
    if (browserAsk) cmd += ' -c ' + CODEX_BROWSER_ASK;
    if (codexArgs.length) cmd += ' ' + codexArgs.join(' ');
    let promptEnv: string | undefined;
    if (prompt) {
      // cmd.exe would take signs in the text as commands, so such a text goes in a file.
      if (viaCmd && /[&|<>^%"!()\r\n]/.test(prompt)) prompt = `Read the file ${promptFile(prompt)} and do what it says.`;
      cmd += ' $env:IAGENTHUB_PROMPT';
      promptEnv = pwsh ? prompt : escapeForLegacyPowerShell(prompt);
    }
    cmd += PS_ENDED;
    const trustEnv = !viaCmd && trust ? (pwsh ? trust : escapeForLegacyPowerShell(trust)) : undefined;
    const addDirEnv = !viaCmd && addDir ? (pwsh ? addDir : escapeForLegacyPowerShell(addDir)) : undefined;
    return { file: pwsh ?? 'powershell.exe', args: ['-NoLogo', '-NoExit', '-Command', cmd], promptEnv, sysEnv: pwsh ? sys : escapeForLegacyPowerShell(sys), exe: found?.file, trustEnv, addDirEnv };
  }
  const sh = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  let cmd = (found ? '"$IAGENTHUB_CODEX_EXE"' : 'codex') + ' -c "$IAGENTHUB_SYSTEM"';
  if (trust) cmd += ' -c "$IAGENTHUB_TRUST"';
  if (addDir) cmd += ' --add-dir "$IAGENTHUB_ADD_DIR"';
  if (browserAsk) cmd += ' -c ' + CODEX_BROWSER_ASK;
  if (codexArgs.length) cmd += ' ' + codexArgs.join(' ');
  if (prompt) cmd += ' "$IAGENTHUB_PROMPT"';
  cmd += `${SH_ENDED}; exec '${sh}' -l -i`;
  return { file: sh, args: ['-l', '-i', '-c', cmd], promptEnv: prompt, sysEnv: sys, exe: found?.file, trustEnv: trust, addDirEnv: addDir };
}

/** Whether a screen names this folder (agy's "Accessing workspace: <folder>"), also when the line was wrapped. */
function sameFolderShown(screen: string, dir: string): boolean {
  const norm = (s: string) => s.replace(/\s+/g, '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const m = /Accessing\s*workspace:?([\s\S]{0,600}?)Do\s*you\s*trust/i.exec(screen);
  return !!m && norm(m[1]) === norm(dir);
}

/** The mark iAgentHub's instructions carry, so a continued chat can tell whether it has the current ones. */
function instructionsMark(body: string): string {
  return `[iAgentHub instructions ${createHash('sha256').update(body).digest('hex').slice(0, 10)}]`;
}

/**
 * Gemini runs in the Antigravity CLI (agy). It reads the AGENTS.md of every folder in its workspace, so iAgentHub's
 * instructions are in a folder of their own for each chat, added with --add-dir (rulesDir). Only when that folder
 * can not be written do they come first in its first message. -i starts it with a message. agy is called by its
 * full path: its installer does not always put it on the PATH of programs that are already running.
 */
function buildGeminiLaunch(
  geminiArgs: string[],
  first: string | undefined,
  addDir?: string,
  rulesDir?: string,
  approvals?: { settings?: string; skip?: boolean },
  files = false,
): { file: string; args: string[]; promptEnv?: string; sysEnv: string; exe?: string; addDirEnv?: string; rulesEnv?: string; settingsEnv?: string } {
  const found = geminiCommand();
  const direct = !!found && !found.shell;
  if (process.platform === 'win32') {
    const pwsh = findOnPath('pwsh.exe');
    let cmd = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; try { ' + (direct ? '& $env:IAGENTHUB_GEMINI_EXE' : 'agy');
    if (addDir) cmd += ' --add-dir $env:IAGENTHUB_ADD_DIR';
    if (rulesDir) cmd += ' --add-dir $env:IAGENTHUB_RULES_DIR';
    if (files) cmd += ' --add-dir $env:IAGENTHUB_FILES_DIR';
    if (approvals?.settings) cmd += ' --settings $env:IAGENTHUB_GEMINI_SETTINGS';
    if (approvals?.skip) cmd += ' --dangerously-skip-permissions';
    if (geminiArgs.length) cmd += ' ' + geminiArgs.join(' ');
    let promptEnv: string | undefined;
    if (first) {
      // agy as a .cmd shim goes through cmd.exe, which would take signs in the text as commands: such a text goes in a file.
      if (!direct && /[&|<>^%"!()\r\n]/.test(first)) first = `Read the file ${promptFile(first)} and do what it says.`;
      cmd += ' -i $env:IAGENTHUB_PROMPT';
      promptEnv = pwsh ? first : escapeForLegacyPowerShell(first);
    }
    cmd += PS_ENDED;
    const addDirEnv = addDir ? (pwsh ? addDir : escapeForLegacyPowerShell(addDir)) : undefined;
    const rulesEnv = rulesDir ? (pwsh ? rulesDir : escapeForLegacyPowerShell(rulesDir)) : undefined;
    const settingsEnv = approvals?.settings ? (pwsh ? approvals.settings : escapeForLegacyPowerShell(approvals.settings)) : undefined;
    return { file: pwsh ?? 'powershell.exe', args: ['-NoLogo', '-NoExit', '-Command', cmd], promptEnv, sysEnv: '', exe: direct ? found!.file : undefined, addDirEnv, rulesEnv, settingsEnv };
  }
  const sh = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  let cmd = direct ? '"$IAGENTHUB_GEMINI_EXE"' : 'agy';
  if (addDir) cmd += ' --add-dir "$IAGENTHUB_ADD_DIR"';
  if (rulesDir) cmd += ' --add-dir "$IAGENTHUB_RULES_DIR"';
  if (files) cmd += ' --add-dir "$IAGENTHUB_FILES_DIR"';
  if (approvals?.settings) cmd += ' --settings "$IAGENTHUB_GEMINI_SETTINGS"';
  if (approvals?.skip) cmd += ' --dangerously-skip-permissions';
  if (geminiArgs.length) cmd += ' ' + geminiArgs.join(' ');
  if (first) cmd += ' -i "$IAGENTHUB_PROMPT"';
  cmd += `${SH_ENDED}; exec '${sh}' -l -i`;
  return { file: sh, args: ['-l', '-i', '-c', cmd], promptEnv: first, sysEnv: '', exe: direct ? found!.file : undefined, addDirEnv: addDir, rulesEnv: rulesDir, settingsEnv: approvals?.settings };
}

/**
 * "claude" typed in a chat's own terminal after Claude ended there continues that chat's conversation, with the same
 * instructions, instead of starting another one that the chat would then lose track of. With options (claude --version,
 * claude update) it is Claude Code as usual. The conversation id and options are checked here, so they are safe to put in.
 */
function psClaudeAgain(claudeArgs: string[]): string {
  const at = claudeArgs.findIndex((a) => a === '--resume' || a === '--session-id');
  const id = at >= 0 ? claudeArgs[at + 1] : '';
  if (!UUID_RE.test(id ?? '')) return '';
  const rest = claudeArgs.filter((_a, i) => i !== at && i !== at + 1);
  if (!rest.every((a) => /^[A-Za-z0-9._:=-]{1,80}$/.test(a))) return '';
  const extra = rest.map((a) => ` '${a}'`).join('') + (process.env.IAGENTHUB_SETTINGS ? ' --settings $env:IAGENTHUB_SETTINGS' : '');
  return (
    '; function global:claude { ' +
    '$c = Get-Command claude -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1; ' +
    "if (-not $c) { Write-Host 'Claude Code was not found.'; return }; " +
    'if ($args.Count) { & $c.Source @args; return }; ' +
    "$d = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' }; " +
    `$how = if (Get-ChildItem -LiteralPath (Join-Path $d 'projects') -Filter '${id}.jsonl' -Recurse -Depth 1 -ErrorAction SilentlyContinue | Select-Object -First 1) { '--resume' } else { '--session-id' }; ` +
    "Write-Host 'iAgentHub: continuing the conversation of this chat.'; " +
    `[Console]::Write([char]27 + '${STARTED}' + [char]7); ` +
    `try { & $c.Source $how '${id}'${extra} --append-system-prompt $env:IAGENTHUB_SYSTEM` +
    PS_ENDED +
    ' }'
  );
}

function buildLaunch(claudeArgs: string[], prompt?: string, extraSystem = '', more = '', mcp = false, files = false): { file: string; args: string[]; promptEnv?: string; sysEnv: string } {
  const system = HUB_SYSTEM_PROMPT + more + (extraSystem ? ` ${extraSystem}` : '');
  if (process.platform === 'win32') {
    const pwsh = findOnPath('pwsh.exe');
    let cmd = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; try { claude ' + claudeArgs.join(' ') + (files ? ' --add-dir $env:IAGENTHUB_FILES_DIR' : '') + ' --append-system-prompt $env:IAGENTHUB_SYSTEM';
    // The status line that reports plan usage to the app (see usage.ts).
    if (process.env.IAGENTHUB_SETTINGS) cmd += ' --settings $env:IAGENTHUB_SETTINGS';
    // An own LLM's browser (Playwright's MCP server): the file's path comes in a variable, so spaces in it are safe.
    if (mcp) cmd += ' --mcp-config $env:IAGENTHUB_MCP';
    const sysEnv = pwsh ? system : escapeForLegacyPowerShell(system);
    let promptEnv: string | undefined;
    if (prompt) {
      cmd += ' $env:IAGENTHUB_PROMPT';
      promptEnv = pwsh ? prompt : escapeForLegacyPowerShell(prompt);
    }
    cmd += PS_ENDED;
    cmd += psClaudeAgain(claudeArgs);
    return { file: pwsh ?? 'powershell.exe', args: ['-NoLogo', '-NoExit', '-Command', cmd], promptEnv, sysEnv };
  }
  const sh = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  let cmd = 'claude ' + claudeArgs.join(' ') + (files ? ' --add-dir "$IAGENTHUB_FILES_DIR"' : '') + ' --append-system-prompt "$IAGENTHUB_SYSTEM"';
  if (process.env.IAGENTHUB_SETTINGS) cmd += ' --settings "$IAGENTHUB_SETTINGS"';
  if (mcp) cmd += ' --mcp-config "$IAGENTHUB_MCP"';
  if (prompt) cmd += ' "$IAGENTHUB_PROMPT"';
  cmd += `${SH_ENDED}; exec '${sh}' -l -i`;
  return { file: sh, args: ['-l', '-i', '-c', cmd], promptEnv: prompt, sysEnv: system };
}

/** A short, safe worktree name from the instance's name or first task. */
/** A model name that is safe on a command line. */
export const MODEL_RE = /^[A-Za-z0-9._:-]{1,80}$/;

function worktreeName(from: string): string {
  const slug = from
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'dj')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
    .replace(/-+$/, '');
  return `hub-${slug || 'rad'}-${randomUUID().slice(0, 4)}`;
}

/** Makes a worktree of the project on a new branch, where Claude Code puts its own: .claude/worktrees/<name>, branch worktree-<name>. */
function addWorktree(cwd: string, from: string): { name: string; dir: string } {
  const name = worktreeName(from);
  const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, windowsHide: true, encoding: 'utf8' }).trim();
  const dir = path.join(root, '.claude', 'worktrees', name);
  execFileSync('git', ['worktree', 'add', '-b', `worktree-${name}`, dir], { cwd: root, windowsHide: true, encoding: 'utf8' });
  return { name, dir };
}

const WORKTREE_NAME = /^[A-Za-z0-9._-]{1,80}$/;

/**
 * Puts back the worktree of an instance that came from another computer: its branch worktree-<name> is checked out
 * in .claude/worktrees/<name>, from this computer's branch or from the Git server. Without that branch the work
 * done on the other computer is not here, and the instance would go on without it: that is refused, with what to
 * do on the computer it came from (`from`).
 */
export function restoreWorktree(cwd: string, name: string, dir: string, from?: string) {
  if (!WORKTREE_NAME.test(name)) throw new Error('Its worktree has a name that is not safe to use.');
  const run = (args: string[], timeout?: number) => execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8', stdio: 'pipe', timeout });
  const has = (ref: string) => {
    try {
      run(['rev-parse', '--verify', '--quiet', ref]);
      return true;
    } catch {
      return false;
    }
  };
  const branch = `worktree-${name}`;
  // The project folder here must be the project's Git copy: an empty folder (made with Create here) or one without
  // Git can not have the branch, whatever the Git server has.
  let empty = false;
  try {
    empty = fs.readdirSync(cwd).length === 0;
  } catch {
    /* no folder: Git says so below */
  }
  if (empty)
    throw new Error(
      `The project folder here (${cwd}) is empty: it was made as a new folder, not got from Git, so the branch ${branch} can not be checked out in it. To fix it: Get from Git into that folder, then continue it again.`,
    );
  let top = '';
  try {
    top = run(['rev-parse', '--show-toplevel']).trim();
  } catch {
    /* not Git */
  }
  // A folder inside some other Git folder (a home folder someone ran git init in) is not the project's copy either:
  // without the branch here and without a Git server there is nothing to get it from.
  let origin = false;
  try {
    origin = !!run(['remote', 'get-url', 'origin']).trim();
  } catch {
    /* no Git server */
  }
  if (!top || (!origin && !has(`refs/heads/${branch}`)))
    throw new Error(
      `The project folder here (${cwd}) is not a Git project, so the branch ${branch} can not be checked out in it. To fix it: in Settings → Devices, link the folder that has the project's Git copy instead, then continue it again.`,
    );
  // The newest state of the branch from the Git server first: what this computer knew of it may be old. Without a
  // network (or a Git server) it goes on with what is here.
  try {
    run(['fetch', '--quiet', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], 30_000);
  } catch {
    /* not on the server, or no network: decided below */
  }
  const local = has(`refs/heads/${branch}`);
  const remote = has(`refs/remotes/origin/${branch}`);
  // A branch here from earlier that is behind the server's: brought forward (only when that loses nothing here).
  if (local && remote) {
    try {
      run(['merge-base', '--is-ancestor', branch, `origin/${branch}`]);
      run(['branch', '-f', branch, `origin/${branch}`]);
    } catch {
      /* commits here that the server does not have: kept as they are */
    }
  }
  if (local) run(['worktree', 'add', dir, branch]);
  else if (remote) run(['worktree', 'add', '--track', '-b', branch, dir, `origin/${branch}`]);
  else {
    const there = from ? `on ${from}` : 'on the computer it was made on';
    throw new Error(
      `Its work is on the Git branch ${branch}, which is neither on this computer nor on the Git server. To fix it: ${there}, in the folder ${path.basename(cwd)}, run "git push origin ${branch}" (or ask the chat there to push its branch), then continue it here again.`,
    );
  }
}

/**
 * The project's Git folder, for an instance in a worktree: a worktree keeps its Git data (index, HEAD, logs) there,
 * outside the worktree, and Codex's sandbox only lets it write in its own folder; without it Codex can not commit.
 */
function gitDirOf(m: HubSession): string | undefined {
  // Read from the worktree's own files, not by running Git: starting many instances at once must not wait on it.
  // Its ".git" file names its folder in the project's Git folder ("gitdir: …/.git/worktrees/<name>"), and "commondir"
  // there leads back to the project's Git folder.
  if (!m.worktreePath) return undefined;
  try {
    const link = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(path.join(m.worktreePath, '.git'), 'utf8'))?.[1];
    if (!link) return undefined;
    const own = path.resolve(m.worktreePath, link);
    const common = fs.readFileSync(path.join(own, 'commondir'), 'utf8').trim();
    const dir = path.resolve(own, common);
    return fs.existsSync(dir) ? dir : undefined;
  } catch {
    return undefined;
  }
}

/** Project folders whose files the user was already given the right to change, this run. */
const accessGiven = new Set<string>();

/**
 * Codex's Windows sandbox runs commands as accounts of its own, and what they make belongs to them: the user (and the
 * Claude agents and the app, which run as the user) could only read it. Before Codex starts, the user gets the right
 * to change everything in the project folder (its worktrees and .git included), passed on to all that is made in it
 * later. Files Codex made before that can only be opened up by an administrator.
 */
function keepUserAccess(cwd: string) {
  if (process.platform !== 'win32' || isNetworkPath(cwd)) return;
  const start = path.resolve(cwd).toLowerCase();
  if (accessGiven.has(start)) return;
  accessGiven.add(start);
  // All of it in the background and one project at a time: the app and the other instances do not wait on it.
  accessChain = accessChain.then(() => giveUserAccess(cwd)).catch(() => {});
}

let accessChain: Promise<void> = Promise.resolve();

function run(file: string, args: string[], opts: { cwd?: string; timeout: number }): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile(file, args, { ...opts, windowsHide: true, encoding: 'utf8' }, (err, out) => (err ? reject(err) : resolve(String(out ?? '')))),
  );
}

async function giveUserAccess(cwd: string) {
  // Windows' own programs: another "whoami" (Git's, for one) can come first on the PATH.
  const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const root = path.resolve((await run('git', ['rev-parse', '--show-toplevel'], { cwd, timeout: 10_000 }).catch(() => '')).trim() || cwd);
  const key = 'root:' + root.toLowerCase();
  if (accessGiven.has(key)) return;
  accessGiven.add(key);
  const sid = /"(S-1-[\d-]+)"/.exec(await run(path.join(sys32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { timeout: 10_000 }))?.[1];
  if (!sid) return;
  const me = `${process.env.USERDOMAIN ?? ''}\\${process.env.USERNAME ?? ''}`.toLowerCase();
  // Given before (explicit, not inherited, passed on to folders and files): nothing to do.
  const lines = (await run(path.join(sys32, 'icacls.exe'), [root], { timeout: 20_000 })).toLowerCase().split(/\r?\n/);
  if (lines.some((l) => (l.includes(me + ':') || l.includes(sid.toLowerCase() + ':')) && /:\(oi\)\(ci\)\((m|f)\)/.test(l))) return;
  await run(path.join(sys32, 'icacls.exe'), [root, '/grant', `*${sid}:(OI)(CI)M`, '/C', '/Q'], { timeout: 10 * 60_000 }).catch(() => '');
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

function toolFile(p: HookPayload): string | undefined {
  const i = (p.tool_input ?? {}) as Record<string, unknown>;
  const f = typeof i.file_path === 'string' ? i.file_path : typeof i.notebook_path === 'string' ? i.notebook_path : '';
  if (!f) return undefined;
  const base = typeof p.cwd === 'string' && p.cwd ? p.cwd : process.cwd();
  return path.resolve(base, f);
}

/**
 * A file a tool call names, if it may be looked at: not one on another computer, unless the instance itself was
 * started in a folder there. (Looking at such a path offers the user's sign-in to that computer.)
 */
function localToolFile(p: HookPayload, e: Entry): string | undefined {
  const f = toolFile(p);
  if (!f || !isNetworkPath(f)) return f;
  const home = e.meta.managed && isNetworkPath(e.meta.cwd) ? path.resolve(e.meta.cwd).toLowerCase() + path.sep : '';
  return home && f.toLowerCase().startsWith(home) ? f : undefined;
}

/** A conversation file named by a hook: only one inside the agent's own conversations folder. */
function isTranscript(f: string, agent: AgentKind = 'claude'): boolean {
  if (isNetworkPath(f) || !/\.jsonl$/i.test(f)) return false;
  const full = path.resolve(f);
  const base = agent === 'gemini' ? geminiBrainDir() : PROJECTS_DIR;
  const roots = [base];
  try {
    roots.push(fs.realpathSync(base));
  } catch {
    /* not there yet */
  }
  return roots.some((r) => {
    const rel = path.relative(r, full);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  });
}

function samePath(a: string, b: string) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** Earlier versions saved the text of a Codex patch behind the path. The path stays, the text goes. */
function realPaths(list: NonNullable<HubSession['changedFiles']>): NonNullable<HubSession['changedFiles']> {
  const out: NonNullable<HubSession['changedFiles']> = [];
  for (const f of list) {
    if (typeof f?.path !== 'string') continue;
    const p = f.path.split(/\\n(?:\+|@@|\*\*\*)/)[0];
    if (p.length <= 600 && !out.some((x) => samePath(x.path, p))) out.push({ ...f, path: p });
  }
  return out;
}

/** Tells Claude how to show a file in the hub's editor. */
const HUB_SYSTEM_PROMPT =
  'You are running inside iAgentHub, a desktop app that shows this terminal next to a code editor. ' +
  'When the user asks you to open or show a file, open it in the iAgentHub editor by running this command (absolute path): ' +
  'curl -s -X POST http://127.0.0.1:47821/open -H "X-iAgentHub-Id: $IAGENTHUB_ID" --data-binary "<absolute file path>" ' +
  '(in PowerShell use $env:IAGENTHUB_ID and curl.exe). Images, videos and sounds open in a preview there, so after you make one, open it the same way to show it. Do not print the file content unless asked; the user sees it in the editor. ' +
  'iAgentHub can also run commands on servers saved in Remote Desktop Manager, without you ever seeing a password. ' +
  'Use it only when the user asks you to do something on a server, and never connect anywhere on your own. ' +
  'See which servers you may ask for: curl.exe -s http://127.0.0.1:47821/access/list -H "X-iAgentHub-Id: $env:IAGENTHUB_ID" -H "X-iAgentHub-Token: $env:IAGENTHUB_TOKEN". ' +
  'Run a shell command over SSH: curl.exe -s -X POST http://127.0.0.1:47821/access/ssh -H "X-iAgentHub-Id: $env:IAGENTHUB_ID" -H "X-iAgentHub-Token: $env:IAGENTHUB_TOKEN" -H "X-Entry: <server name>" --data-binary "<command>" ' +
  '(for a long script, save it to a file and send --data-binary "@<file>"). ' +
  'On a Windows server (the list says Windows), send PowerShell to /access/ps the same way; it runs over WinRM. ' +
  'Call the Proxmox API of a web entry: curl.exe -s -X POST http://127.0.0.1:47821/access/api -H "X-iAgentHub-Id: $env:IAGENTHUB_ID" -H "X-iAgentHub-Token: $env:IAGENTHUB_TOKEN" -H "X-Entry: <server name>" -H "X-Method: GET" -H "X-Path: /nodes" ' +
  '(paths are under /api2/json; a body is sent as JSON when it starts with {). Web entries also take SSH on port 22. ' +
  'The user approves each server in iAgentHub for a limited time. If the answer says it is waiting for approval, run the same request again. ' +
  'Some servers run reading commands without asking (the list says which): plain reading commands such as cat, grep, journalctl, systemctl status, apt list or docker ps, on Windows Get-Service, Get-WinEvent or Get-CimInstance, and GET calls of the API, run at once; anything that could change something, or that iAgentHub can not tell is only reading, waits for the user’s approval. ' +
  'If the user says no, do not ask again. Never try to read passwords from Remote Desktop Manager yourself. ' +
  'When the user wants changes done at a set time, such as updates tonight, ask for a maintenance time: write JSON to a file, then curl.exe -s -X POST http://127.0.0.1:47821/access/maintenance -H "X-iAgentHub-Id: $env:IAGENTHUB_ID" -H "X-iAgentHub-Token: $env:IAGENTHUB_TOKEN" --data-binary "@<file>". ' +
  'Format: {"servers":["name from the list"],"date":"YYYY-MM-DD","time":"02:00","minutes":60,"task":"the whole job, as you would write it to a colleague","wave":10}; leave out "date" for the next time it is that time. ' +
  'iAgentHub itself finds each server\'s VM on the Proxmox hosts on your list, makes a snapshot before the first change and removes it when all runs again; "snapshots" is only needed for a VM it would not find, and "keepSnapshots":true only when the user asks to keep them. ' +
  'It updates one server first, then "wave" servers at the same time (1 to 25, 10 when left out). Give about 15 minutes per wave and 15 more, for example 60 minutes for 20 servers in waves of 10. ' +
  'The user is asked; if they approve, iAgentHub starts a scheduled chat at that time that may change those servers until the time ends. Never ask for such a time on your own. ' +
  'When you write an email for the user (Gmail, or Outlook through Microsoft 365), do not add a signature or a name block at the end: iAgentHub adds the user’s own signature when the email is saved or sent. ' +
  'In Gmail, put formatted text in htmlBody and the same text without formatting in body. ' +
  'Before you send, reply to or forward an email, show the user the recipients, subject and full text and wait for their OK; iAgentHub asks them to confirm as well.';

/**
 * For Codex: opening files, and server access only when the user turned it on for Codex
 * (Settings → Server access). Codex has no hooks, so iAgentHub can not keep it away from
 * Remote Desktop Manager's and iAgentHub's own files the way it does for Claude.
 */
const CODEX_SYSTEM_PROMPT =
  'You are running inside iAgentHub, a desktop app that shows this terminal next to a code editor. ' +
  'When the user asks you to open or show a file, open it in the iAgentHub editor by running this command (absolute path): ' +
  (process.platform === 'win32'
    ? 'curl.exe -s -X POST http://127.0.0.1:47821/open -H "X-iAgentHub-Id: $env:IAGENTHUB_ID" --data-binary "<absolute file path>". '
    : 'curl -s -X POST http://127.0.0.1:47821/open -H "X-iAgentHub-Id: $IAGENTHUB_ID" --data-binary "<absolute file path>". ') +
  'Images, videos and sounds open in a preview there, so after you make one, open it the same way to show it. Do not print the file content unless asked; the user sees it in the editor.';

/** Added for Codex when the user allows it Server access. */
const CODEX_SERVER_PROMPT =
  ' iAgentHub can also run commands on servers saved in Remote Desktop Manager, without you ever seeing a password. ' +
  'Use it only when the user asks you to do something on a server, and never connect anywhere on your own. ' +
  'See which servers you may ask for: curl.exe -s http://127.0.0.1:47821/access/list -H "X-iAgentHub-Id: $env:IAGENTHUB_ID" -H "X-iAgentHub-Token: $env:IAGENTHUB_TOKEN". ' +
  'Run a shell command over SSH: curl.exe -s -X POST http://127.0.0.1:47821/access/ssh -H "X-iAgentHub-Id: $env:IAGENTHUB_ID" -H "X-iAgentHub-Token: $env:IAGENTHUB_TOKEN" -H "X-Entry: <server name>" --data-binary "<command>". ' +
  'On a Windows server (the list says Windows), send PowerShell to /access/ps the same way; it runs over WinRM. ' +
  'The user approves each server in iAgentHub for a limited time. If the answer says it is waiting for approval, run the same request again. ' +
  'Some servers run reading commands without asking (the list says which): plain reading commands such as cat, grep, journalctl, systemctl status, apt list or docker ps, on Windows Get-Service, Get-WinEvent or Get-CimInstance, and GET calls of the API, run at once; anything that could change something, or that iAgentHub can not tell is only reading, waits for the user’s approval. ' +
  'If the user says no, do not ask again. Never read files of Remote Desktop Manager or of iAgentHub yourself, and never try to read passwords. ' +
  'When the user wants changes done at a set time, such as updates tonight, ask for a maintenance time: write JSON to a file, then curl.exe -s -X POST http://127.0.0.1:47821/access/maintenance -H "X-iAgentHub-Id: $env:IAGENTHUB_ID" -H "X-iAgentHub-Token: $env:IAGENTHUB_TOKEN" --data-binary "@<file>". ' +
  'Format: {"servers":["name from the list"],"date":"YYYY-MM-DD","time":"02:00","minutes":60,"task":"the whole job, as you would write it to a colleague","wave":10}; leave out "date" for the next time it is that time. ' +
  'iAgentHub itself finds each server\'s VM on the Proxmox hosts on your list, makes a snapshot before the first change and removes it when all runs again; "snapshots" is only needed for a VM it would not find, and "keepSnapshots":true only when the user asks to keep them. ' +
  'It updates one server first, then "wave" servers at the same time (1 to 25, 10 when left out). Give about 15 minutes per wave and 15 more, for example 60 minutes for 20 servers in waves of 10. ' +
  'The user is asked; if they approve, iAgentHub starts a scheduled chat at that time that may change those servers until the time ends. Never ask for such a time on your own.';

/** Added when the user allowed iMonitoring for this agent (Settings → iMonitoring). The details come from GET /imon. */
const IMON_PROMPT = (() => {
  const win = process.platform === 'win32';
  const curl = win ? 'curl.exe' : 'curl';
  const hdr = win
    ? '-H "X-iAgentHub-Id: $env:IAGENTHUB_ID" -H "X-iAgentHub-Token: $env:IAGENTHUB_TOKEN"'
    : '-H "X-iAgentHub-Id: $IAGENTHUB_ID" -H "X-iAgentHub-Token: $IAGENTHUB_TOKEN"';
  return (
    ' iAgentHub is also connected to iMonitoring, the user\'s monitoring: devices, sensors, alarms and their history, read-only, without you ever seeing its key. ' +
    'Use it when the user asks about monitoring, alarms, errors or the state of their machines, or when a task tells you to check it. ' +
    `First see the tenants and paths: ${curl} -s http://127.0.0.1:47821/imon ${hdr}. ` +
    `Then read a path, for example: ${curl} -s "http://127.0.0.1:47821/imon/v1/alarms?status=active" ${hdr} (add -H "X-Tenant: <name>" when there is more than one tenant). ` +
    'To look into a machine behind an alarm, ask for it through server access as usual if it is among your servers; the user approves it. ' +
    'Say what you found and what you suggest; change nothing on a machine unless the user asks you to.'
  );
})();

/** An instance whose program ended this recently, not by the user, still counts as open when the app ends. */
const JUST_ENDED_MS = 15_000;

const INHERITED_SESSION_VARS = new Set(['CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_EFFORT', 'AI_AGENT', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION']);

/** The terminal shows the prompt of a shell: PowerShell, or the usual prompt on macOS and Linux. */
function atShellPrompt(buffer: string): boolean {
  const last = stripAnsi(buffer.slice(-3000)).replace(/\s+$/, '').split(/[\r\n]/).pop() ?? '';
  return /PS ([A-Za-z]:|\\\\)[^>]*>$|\S+@\S+ .*[%$#]$/.test(last);
}

function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;?<>=]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g, ' ');
}

function childEnv(hubId: string, token: string, promptEnv: string | undefined, sysEnv: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') env[k] = v;
  // Variables that would make Claude Code think it runs inside another Claude Code session.
  for (const k of Object.keys(env)) {
    if (INHERITED_SESSION_VARS.has(k) || /^CLAUDE_CODE_(ENTRYPOINT|EXECPATH|SSE_PORT|SESSION|PARENT|CHILD|MESSAGING)/.test(k)) delete env[k];
  }
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  if (process.platform !== 'win32' && !env.LANG) env.LANG = 'en_US.UTF-8';
  env.IAGENTHUB_ID = hubId;
  if (token) env.IAGENTHUB_TOKEN = token;
  else delete env.IAGENTHUB_TOKEN;
  env.IAGENTHUB_SYSTEM = sysEnv;
  if (promptEnv) env.IAGENTHUB_PROMPT = promptEnv;
  else delete env.IAGENTHUB_PROMPT;
  return env;
}

/** The text of a finished Agent tool call (Claude): a string, or content parts with text. */
function responseText(r: unknown): string | undefined {
  const parts = (v: unknown): string =>
    typeof v === 'string' ? v : Array.isArray(v) ? v.map(parts).filter(Boolean).join('\n') : v && typeof v === 'object' ? parts((v as { text?: unknown; content?: unknown }).text ?? (v as { content?: unknown }).content) : '';
  const t = parts(r).trim();
  return t ? t.slice(0, 1500) : undefined;
}

/**
 * Codex's own sandbox keeps a chat that only reads to that. A Cross-check never asks either: the sandbox stops what is
 * not reading, and on a Mac it also stops local addresses, which made Codex ask the user in every check.
 */
/** What a terminal tells by itself (focus, mouse over it, its size and colours): not a key of the user. */
// eslint-disable-next-line no-control-regex
const REPORT = /^(?:\x1b\[[IO]|\x1b\[<(?:3[2-9]|[4-9]\d|\d{3});\d+;\d+[mM]|\x1b\[[?>][\d;]*\$?[cnuy]|\x1b\[\d+;\d+R|\x1b[\]P][^\x07\x1b]*(?:\x07|\x1b\\))+$/;

/** What became of an answer from a phone: sent, not typed, or typed without Enter. */
export type Typed = 'sent' | 'refused' | 'typed';

export function readOnlyArgs(m: Pick<HubSession, 'reviewerOf' | 'phoneMain' | 'role'>): string[] {
  return m.reviewerOf || m.phoneMain ? ['-s', 'read-only', '-a', 'never'] : m.role?.readOnly ? ['-s', 'read-only'] : [];
}

export class SessionManager extends EventEmitter {
  private entries = new Map<string, Entry>();
  private saveTimer?: NodeJS.Timeout;
  private closing = false;

  /** Keeps what files looked like before each request; set by the app. */
  undo?: UndoStore;

  /** Whether an agent may use Server access; set by the app from the user's choice. */
  mayUseServers: (agent: AgentKind) => boolean = (a) => a === 'claude';
  /** Whether an agent may read iMonitoring; set by the app (Settings → iMonitoring). */
  mayUseMonitoring: (agent: AgentKind) => boolean = () => false;
  /** Set by the app: what Codex is told about the email signature and about confirming what goes out. */
  codexMail: () => string = () => '';
  /** Set by the app: Claude starts with Claude in Chrome turned on (Settings → Browser). */
  claudeChrome: () => boolean = () => false;
  /**
   * Set by the app: Claude Code's variables for an own LLM (its server, key and model in place of Anthropic's) and
   * the MCP config of its browser, if it has one turned on. Throws when that LLM is not set up here.
   */
  ownLlm: (id: string) => { env: Record<string, string>; mcp?: string } = () => {
    throw new Error('Own LLMs are not available.');
  };
  /** Whether iAgentHub answers Claude's "trust this folder" question with Yes. */
  claudeTrust: () => boolean = () => false;
  /** Which tool calls Gemini runs without asking. */
  geminiApprovals: () => GeminiApprovals = () => 'read';
  /** Extra instructions for a team's manager. */
  managerPrompt: (teamId?: string) => string = () => '';
  /** Whether this chat's team works on its own; and whether this Claude Code has the mode that asks only for what is risky. */
  teamAuto: (teamId: string) => boolean = () => false;
  claudeAuto: () => boolean = () => false;
  /** How to open another chat with a task; set by the app. */
  openChatsPrompt: () => string = () => '';
  /** For a chat in No project: how its agent asks to move it into a project. */
  noProjectPrompt: (cwd: string) => string = () => '';
  /** Whether agents share project notes (Settings → Project notes); set by the app. */
  projectNotes: () => boolean = () => true;
  /** How to plan a task at a set time; set by the app. */
  schedulesPrompt: () => string = () => '';
  /** What an agent is told about Cross-check; set by the app. */
  crossCheckPrompt: (agent: AgentKind, of?: Pick<HubSession, 'team' | 'openedBy'>) => string = () => '';
  /** Lines a message up for an instance (set by main); used to bring a continued Codex chat's instructions up to date. */
  lineUp: (id: string, text: string, from: string) => void = () => {};
  /** Whether a chat may go on by itself after a restart; set by the app. */
  mayGoOn: (id: string) => boolean = () => true;
  /** Done once the conversations of the last run were looked at for work left open in the background. */
  private cutOffKnown: Promise<void> = Promise.resolve();

  constructor(private storeFile: string) {
    super();
    this.load();
    this.cutOffKnown = this.findCutOff();
    setInterval(() => this.pruneExternal(), 60_000).unref();
    setTimeout(() => this.pruneGeminiRules(), 60_000).unref();
    // iAgentHub may stay open for months, so not only after the start.
    const cleanFiles = () => void cleanAttached(this.filesRoot(), this.entries);
    setTimeout(cleanFiles, 60_000).unref();
    setInterval(cleanFiles, 6 * 3600_000).unref();
  }

  // ---------- state ----------

  list(): HubSession[] {
    return [...this.entries.values()].map((e) => ({ ...e.meta }));
  }

  private newEntry(meta: HubSession): Entry {
    return { meta, buffer: '', offset: 0, pending: '', pendingStart: 0, lastRefresh: 0 };
  }

  private load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.storeFile, 'utf8')) as { sessions?: HubSession[] };
      for (const m of raw.sessions ?? []) {
        if (!m?.id || !m.cwd) continue;
        const meta: HubSession = { ...m, managed: true, alive: false, ranThisRun: false, status: 'ended', activity: undefined, waitingReason: undefined };
        // A group set before its time was kept still wins over "no group" from another computer.
        if (meta.group && !meta.groupAt) meta.groupAt = 1;
        // Nothing lined up before the app closed is sent by itself now; a team worker's messages are its manager's
        // work, so they go on when it runs again (also those held by earlier versions).
        if (meta.team) {
          if (meta.queuePaused && meta.queueNote === 'Paused since iAgentHub was closed.') Object.assign(meta, { queuePaused: false, queueNote: undefined });
        } else if (meta.queue?.length) Object.assign(meta, { queuePaused: true, queueNote: 'Paused since iAgentHub was closed.' });
        if (meta.agent === 'codex' && meta.changedFiles) meta.changedFiles = realPaths(meta.changedFiles);
        // A saved id that is not a real conversation id is never used to resume.
        if (!UUID_RE.test(String(meta.claudeSessionId ?? ''))) continue;
        this.entries.set(meta.id, this.newEntry(meta));
      }
    } catch {
      /* first run */
    }
  }

  /** Saves to a new file from now on (the data folder changed). */
  setStoreFile(file: string) {
    this.storeFile = file;
    this.saveNow();
  }

  private scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 600);
  }

  saveNow() {
    const sessions = [...this.entries.values()]
      .filter((e) => e.meta.managed)
      .map((e) => {
        const { activity: _a, waitingReason: _w, alive: _l, ranThisRun: _r, subagents: _s, ...rest } = e.meta;
        // Kept up to date while the app runs, so the list survives when Windows ends the app without closing it
        // (shutdown, restart, too little memory). Closing the app normally sets it in killAll.
        return this.closing ? rest : { ...rest, openAtExit: this.wasRunning(e) };
      });
    try {
      fs.mkdirSync(path.dirname(this.storeFile), { recursive: true });
      const text = JSON.stringify({ sessions }, null, 2);
      const tmp = `${this.storeFile}.tmp`;
      try {
        // Never half a list, also when the computer stops in the middle.
        fs.writeFileSync(tmp, text, 'utf8');
        fs.renameSync(tmp, this.storeFile);
      } catch {
        // The file is held by a sync or backup program: write it in place.
        fs.writeFileSync(this.storeFile, text, 'utf8');
      }
    } catch (e) {
      console.error('[store] save failed', e);
    }
  }

  private changed() {
    this.emit('changed');
    this.scheduleSave();
  }

  private setStatus(e: Entry, status: SessionStatus, extra: Partial<HubSession> = {}) {
    const prev = e.meta.status;
    if (prev !== status || (status === 'waiting' && extra.waitingReason !== e.meta.waitingReason)) this.clearQuestion(e.meta.id);
    if (prev !== status) e.meta.statusSince = Date.now();
    // In the middle of something: kept when its program ends, so it can go on after a restart. Opened again, it stays
    // so until it really works again.
    if (status === 'working' || status === 'waiting') e.meta.cutOff = true;
    else if (status !== 'ended' && status !== 'starting' && prev !== 'starting') e.meta.cutOff = undefined;
    Object.assign(e.meta, extra, { status, updatedAt: Date.now() });
    if (status === 'working') e.meta.limit = undefined;
    if (status === 'error') this.chatResult(e, 'stopped');
    if (prev !== status) this.emit('status', { ...e.meta }, prev);
    this.changed();
  }

  private chatResult(e: Entry, result: 'done' | 'stopped') {
    if (!e.firstResultPending || e.userEnded || this.closing) return;
    e.firstResultPending = false;
    this.emit('chatResult', { ...e.meta }, result);
  }

  // ---------- launching ----------

  create(o: CreateOptions): string {
    const cwd = this.checkFolder(o.cwd);
    const id = o.id && UUID_RE.test(o.id) && !this.entries.has(o.id) ? o.id : randomUUID();
    const now = Date.now();
    const prompt = o.prompt?.trim() || undefined;
    const agent: AgentKind = asAgent(o.agent);
    const model = String(o.model ?? '').trim();
    if (model && !MODEL_RE.test(model)) throw new Error(`This model can not be used here: ${model.slice(0, 80)}`);
    if (agent !== 'claude') return this.createOther(agent, o, cwd, id, prompt);
    const meta: HubSession = {
      id,
      agent,
      claudeSessionId: id,
      cwd,
      name: o.name?.trim() || undefined,
      firstPrompt: prompt,
      lastPrompt: prompt,
      status: 'starting',
      statusSince: now,
      createdAt: now,
      updatedAt: now,
      managed: true,
      alive: false,
      ranThisRun: true,
      model: model || undefined,
      team: o.team,
      openedBy: o.openedBy,
      startedFrom: o.startedFrom,
      reviewerOf: o.reviewerOf,
      phoneMain: o.phoneMain,
      role: o.role,
      autoReason: o.autoReason,
    };
    const args = ['--session-id', id];
    if (o.worktree) {
      // Made by the app, not with Claude Code's --worktree: that one ends with an error in a folder Claude was not
      // trusted in yet, without asking. In the worktree Claude asks as usual, and the answer and the task follow.
      const w = addWorktree(cwd, o.name || prompt || path.basename(cwd));
      meta.worktree = w.name;
      meta.worktreePath = w.dir;
    }
    if (meta.model) args.push('--model', meta.model);
    const e = this.newEntry(meta);
    e.firstResultPending = true;
    this.entries.set(id, e);
    this.spawn(e, args, prompt, o.cols, o.rows);
    return id;
  }

  /** Codex or Gemini: each picks its own conversation id when it starts; it is filled in when the agent tells it. */
  private createOther(agent: AgentKind, o: CreateOptions, cwd: string, id: string, prompt: string | undefined): string {
    const now = Date.now();
    const meta: HubSession = {
      id,
      agent,
      // Filled in from Codex's conversation file, or from Gemini's hooks.
      claudeSessionId: '',
      cwd,
      name: o.name?.trim() || undefined,
      firstPrompt: prompt,
      lastPrompt: prompt,
      status: 'starting',
      statusSince: now,
      createdAt: now,
      updatedAt: now,
      managed: true,
      alive: false,
      ranThisRun: true,
      model: String(o.model ?? '').trim() || undefined,
      team: o.team,
      openedBy: o.openedBy,
      startedFrom: o.startedFrom,
      reviewerOf: o.reviewerOf,
      phoneMain: o.phoneMain,
      role: o.role,
      autoReason: o.autoReason,
    };
    if (o.worktree) {
      // Neither has a worktree option of its own, so the app makes one the same way Claude Code does.
      const w = addWorktree(cwd, o.name || prompt || path.basename(cwd));
      meta.worktree = w.name;
      meta.worktreePath = w.dir;
    }
    const e = this.newEntry(meta);
    e.firstResultPending = true;
    this.entries.set(id, e);
    if (agent === 'gemini') {
      // A Cross-check chat only reads: iAgentHub's hooks keep Gemini to that.
      this.spawn(e, meta.model ? ['--model', meta.model] : [], prompt, o.cols, o.rows);
      return id;
    }
    // A Cross-check chat only reads: Codex's own sandbox keeps it to that.
    const ro = readOnlyArgs(meta);
    this.spawn(e, [...(meta.model ? ['-m', meta.model] : []), ...ro], prompt ?? (meta.team?.role === 'manager' ? '' : undefined), o.cols, o.rows);
    return id;
  }

  resume(o: ResumeOptions): string {
    if (!UUID_RE.test(o.claudeSessionId)) throw new Error('Invalid session id.');
    const agent: AgentKind = asAgent(o.agent);
    this.checkNotElsewhere(o.claudeSessionId);
    const existing = [...this.entries.values()].find((e) => e.meta.managed && e.meta.claudeSessionId.toLowerCase() === o.claudeSessionId.toLowerCase());
    if (existing) {
      if (!existing.proc) this.restart(existing.meta.id, o.cols, o.rows);
      return existing.meta.id;
    }
    const cwd = this.checkFolder(o.cwd);
    const id = randomUUID();
    const now = Date.now();
    const meta: HubSession = {
      id,
      agent,
      claudeSessionId: o.claudeSessionId,
      cwd,
      name: o.name?.trim() || undefined,
      status: 'starting',
      statusSince: now,
      createdAt: now,
      updatedAt: now,
      managed: true,
      alive: false,
      ranThisRun: true,
      transcriptPath: transcriptOf(agent, o.claudeSessionId),
    };
    const e = this.newEntry(meta);
    this.entries.set(id, e);
    this.spawn(e, this.resumeArgs(meta), undefined, o.cols, o.rows);
    void this.refresh(e, true);
    return id;
  }

  restart(id: string, cols: number, rows: number) {
    const e = this.entries.get(id);
    if (!e || e.proc) return;
    this.checkNotElsewhere(e.meta.claudeSessionId);
    // A chat that works in a team worker's worktree (a Codex chat a worker opened there): from another computer,
    // that worktree is made here from its branch, as for the worker itself.
    if (e.meta.syncedFrom && !fs.existsSync(e.meta.cwd)) {
      const m = /^(.*)[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)$/.exec(e.meta.cwd);
      if (m && WORKTREE_NAME.test(m[2]) && fs.existsSync(m[1])) restoreWorktree(m[1], m[2], e.meta.cwd, e.meta.syncedFrom);
    }
    this.checkFolder(e.meta.cwd);
    e.buffer = '';
    this.emit('reset', id);
    e.meta.ranThisRun = true;
    // A Claude conversation that never started (no transcript) gets the task it was made with again.
    const never = agentOf(e.meta) === 'claude' && !findTranscript(e.meta.claudeSessionId);
    const missing = !!e.meta.worktree && !(e.meta.worktreePath && fs.existsSync(e.meta.worktreePath));
    // Came from another computer: its worktree is made here from its branch.
    if (missing && e.meta.syncedFrom && e.meta.worktreePath && !never) restoreWorktree(e.meta.cwd, e.meta.worktree!, e.meta.worktreePath, e.meta.syncedFrom);
    // Made before iAgentHub made worktrees itself: Claude Code's --worktree may have ended before making it.
    else if (never && missing) {
      const w = addWorktree(e.meta.cwd, e.meta.name || e.meta.worktree!);
      e.meta.worktree = w.name;
      e.meta.worktreePath = w.dir;
    }
    this.spawn(e, this.resumeArgs(e.meta), never ? e.meta.firstPrompt : undefined, cols, rows);
  }

  /**
   * Starts the agent of an instance again: also when its terminal stands at a shell after the agent ended there.
   * Does nothing while the agent still runs.
   */
  async startAgain(id: string, cols: number, rows: number) {
    const e = this.entries.get(id);
    if (!e) throw new Error('That instance is not there any more.');
    const proc = e.proc;
    if (proc) {
      if (!this.atShell(id)) throw new Error('It is still running.');
      this.kill(id);
      for (let i = 0; i < 50 && e.proc === proc; i++) await new Promise((r) => setTimeout(r, 100));
      if (e.proc === proc) throw new Error('Its terminal did not close; close the instance and try again.');
    }
    this.restart(id, cols, rows);
  }

  /** A conversation with no messages has no transcript yet; it cannot be resumed, so it starts fresh with the same id. */
  private resumeArgs(m: HubSession): string[] {
    const sessionId = m.claudeSessionId;
    if (agentOf(m) === 'gemini') {
      // A Gemini chat that never got a conversation starts a new one; agy finds a conversation by its id.
      const model = m.model && MODEL_RE.test(m.model) ? ['--model', m.model] : [];
      if (!sessionId) return model;
      if (!UUID_RE.test(sessionId)) throw new Error('Invalid conversation id.');
      return ['--conversation', sessionId, ...model];
    }
    if (agentOf(m) === 'codex') {
      // A Codex instance that never got a conversation starts a new one.
      if (!sessionId) return [];
      if (!UUID_RE.test(sessionId)) throw new Error('Invalid conversation id.');
      const model = m.model && MODEL_RE.test(m.model) ? ['-m', m.model] : [];
      model.push(...readOnlyArgs(m));
      const rollout = findCodexRollout(sessionId);
      if (!rollout) return model;
      try {
        healCodexRoots(rollout, this.runDir(m));
      } catch (err) {
        console.error('[codex] folder of the conversation', sessionId, (err as Error).message);
      }
      return ['resume', sessionId, ...model];
    }
    if (!UUID_RE.test(sessionId)) throw new Error('Invalid conversation id.');
    const model = m.model && MODEL_RE.test(m.model) ? ['--model', m.model] : [];
    return [...(findTranscript(sessionId) ? ['--resume', sessionId] : ['--session-id', sessionId]), ...model];
  }

  /** A worktree instance continues inside its worktree folder; its conversation is saved there. */
  private runDir(m: HubSession): string {
    if (m.worktreePath && fs.existsSync(m.worktreePath)) return m.worktreePath;
    return m.cwd;
  }

  private checkFolder(p: string): string {
    const cwd = path.resolve(p);
    let ok = false;
    try {
      ok = fs.statSync(cwd).isDirectory();
    } catch {
      ok = false;
    }
    if (!ok) throw new Error(`Folder not found: ${cwd}`);
    return cwd;
  }

  private spawn(e: Entry, claudeArgs: string[], prompt: string | undefined, cols: number, rows: number) {
    const agent = agentOf(e.meta);
    const codex = agent === 'codex';
    const gemini = agent === 'gemini';
    // Server access as the user set it for this agent, for team instances too; each server is still approved by the user.
    // A Cross-check needs none of it: it reads the code, and gets the notes with its task.
    const checks = !!e.meta.reviewerOf || !!e.meta.phoneMain;
    const servers = !checks && this.mayUseServers(agent);
    const monitoring = !checks && this.mayUseMonitoring(agent);
    const mail = checks ? '' : this.codexMail();
    if (codex) keepUserAccess(e.meta.cwd);
    const manager = e.meta.team?.role === 'manager';
    const lead = manager ? this.managerPrompt(e.meta.team!.id) : '';
    // A team that works on its own asks less: Claude and Codex keep to their folder and ask for the rest, which the manager answers.
    if (e.meta.team && !readOnlyArgs(e.meta).length && this.teamAuto(e.meta.team.id)) {
      if (agent === 'claude') claudeArgs = [...claudeArgs, '--permission-mode', this.claudeAuto() ? 'auto' : 'acceptEdits'];
      else if (codex) claudeArgs = [...claudeArgs, '-s', 'workspace-write', '-a', 'on-request'];
    }
    // Any instance may open other chats when the user asks it, except one that was opened that way or works in a team.
    // A chat the user opened from another one (New chat from here) may open chats like any other.
    // A Cross-check and a role that only reads may not start other chats or tasks, which would not be held to reading.
    const readOnly = checks || !!e.meta.role?.readOnly;
    // The main conversation of the phone gets no tools at all, also if iAgentHub's hook did not answer.
    const bare = !!e.meta.phoneMain && agent === 'claude';
    if (bare) claudeArgs = [...claudeArgs, '--strict-mcp-config', '--tools='];
    const opener = (!e.meta.openedBy || !!e.meta.openedBy.byUser) && !e.meta.team && !readOnly;
    const opens = (opener ? this.openChatsPrompt() + this.noProjectPrompt(e.meta.cwd) : '') + (readOnly ? '' : this.crossCheckPrompt(agent, e.meta) + this.schedulesPrompt()) + (this.projectNotes() && !checks ? notesPrompt(process.platform === 'win32') + talkPrompt(process.platform === 'win32') : '') + rolePrompt(e.meta.role) + this.originPrompt(e.meta);
    // "Trust folders without asking": Codex starts with its folder trusted instead of asking (the worktree and the project).
    const trustDirs = codex && this.claudeTrust() ? [...new Set([this.runDir(e.meta), path.resolve(e.meta.cwd)])] : [];
    // Gemini: iAgentHub's instructions are in a folder of the chat's own that agy reads at every start, also when a
    // conversation is continued. Without that folder they go into the first message of a new conversation, and a
    // continued one is told the current ones when it does not have them yet (geminiInstructionsUpToDate).
    const geminiBody = gemini ? CODEX_SYSTEM_PROMPT + (servers ? CODEX_SERVER_PROMPT : '') + (monitoring ? IMON_PROMPT : '') + mail + opens + (lead ? ` ${lead}` : '') : '';
    const geminiFresh = gemini && !claudeArgs.includes('--conversation');
    const rulesDir = gemini ? this.geminiRules(e, geminiBody) : undefined;
    // Approvals as the user set them: the read-only rules come in a settings file of this chat only.
    // The main conversation of the phone never skips Gemini's own questions.
    const approvalMode = gemini && !e.meta.phoneMain ? this.geminiApprovals() : 'ask';
    const settingsFile = rulesDir ? path.join(rulesDir, 'iagenthub-settings.json') : undefined;
    const approvals = gemini ? { settings: settingsFile && writeGeminiSessionSettings(settingsFile, approvalMode) ? settingsFile : undefined, skip: approvalMode === 'all' } : undefined;
    const geminiFirst = !geminiFresh ? undefined : rulesDir ? prompt || undefined : geminiFirstMessage(geminiBody, instructionsMark(geminiBody), prompt);
    // The files the user added to the first message: Claude and Gemini may read that folder without asking. Codex reads everywhere.
    const filesDir = filesOf(this.filesRoot(), e.meta.id);
    // Claude Code with an own LLM: "--model llm:<id>" is not a model Claude knows; the server and model come as variables.
    let own: { env: Record<string, string>; mcp?: string } | undefined;
    if (!codex && !gemini) {
      const at = claudeArgs.indexOf('--model');
      const llm = llmIdOf(at >= 0 ? claudeArgs[at + 1] : e.meta.model);
      if (llm) {
        if (at >= 0) claudeArgs = claudeArgs.filter((_a, i) => i !== at && i !== at + 1);
        try {
          own = this.ownLlm(llm);
        } catch (err) {
          this.setStatus(e, 'error', { alive: false, waitingReason: (err as Error).message });
          throw err;
        }
      }
    }
    const spec: { file: string; args: string[]; promptEnv?: string; sysEnv: string; exe?: string; trustEnv?: string; addDirEnv?: string; rulesEnv?: string; settingsEnv?: string } = gemini
      ? buildGeminiLaunch(claudeArgs, geminiFirst, gitDirOf(e.meta), rulesDir, approvals, !!filesDir)
      : codex
      ? buildCodexLaunch(claudeArgs, prompt, servers, lead, trustDirs, codex ? gitDirOf(e.meta) : undefined, (monitoring ? IMON_PROMPT : '') + mail + opens, codexHasPlaywright())
      : buildLaunch(this.claudeChrome() && !own && !bare ? [...claudeArgs, '--chrome'] : own ? ownLlmArgs(claudeArgs) : claudeArgs, prompt, lead, (monitoring ? IMON_PROMPT : '') + opens, !!own?.mcp, !!filesDir);
    // The key for server access and iMonitoring goes only to agents the user allowed one of them; each checks its own allowance.
    e.token = servers || monitoring ? randomBytes(32).toString('hex') : undefined;
    e.teamToken = manager ? randomBytes(32).toString('hex') : undefined;
    e.chatsToken = opener ? randomBytes(32).toString('hex') : undefined;
    e.reviewToken = randomBytes(32).toString('hex');
    e.scheduleToken = readOnly ? undefined : randomBytes(32).toString('hex');
    e.notesToken = randomBytes(32).toString('hex');
    const env = childEnv(e.meta.id, e.token ?? '', spec.promptEnv, spec.sysEnv);
    if (e.teamToken) env.IAGENTHUB_TEAM_TOKEN = e.teamToken;
    else delete env.IAGENTHUB_TEAM_TOKEN;
    if (e.chatsToken) env.IAGENTHUB_CHATS_TOKEN = e.chatsToken;
    else delete env.IAGENTHUB_CHATS_TOKEN;
    env.IAGENTHUB_REVIEW_TOKEN = e.reviewToken;
    if (e.scheduleToken) env.IAGENTHUB_SCHEDULE_TOKEN = e.scheduleToken;
    else delete env.IAGENTHUB_SCHEDULE_TOKEN;
    env.IAGENTHUB_NOTES_TOKEN = e.notesToken;
    delete env.IAGENTHUB_CODEX_EXE;
    delete env.IAGENTHUB_GEMINI_EXE;
    if (spec.exe) env[gemini ? 'IAGENTHUB_GEMINI_EXE' : 'IAGENTHUB_CODEX_EXE'] = spec.exe;
    if (spec.trustEnv) env.IAGENTHUB_TRUST = spec.trustEnv;
    else delete env.IAGENTHUB_TRUST;
    if (spec.addDirEnv) env.IAGENTHUB_ADD_DIR = spec.addDirEnv;
    else delete env.IAGENTHUB_ADD_DIR;
    if (spec.rulesEnv) env.IAGENTHUB_RULES_DIR = spec.rulesEnv;
    else delete env.IAGENTHUB_RULES_DIR;
    if (filesDir) env.IAGENTHUB_FILES_DIR = process.platform === 'win32' && !findOnPath('pwsh.exe') ? escapeForLegacyPowerShell(filesDir) : filesDir;
    else delete env.IAGENTHUB_FILES_DIR;
    if (spec.settingsEnv) env.IAGENTHUB_GEMINI_SETTINGS = spec.settingsEnv;
    else delete env.IAGENTHUB_GEMINI_SETTINGS;
    if (own) {
      Object.assign(env, own.env);
      // An API key of Anthropic's would win over the own server's key.
      delete env.ANTHROPIC_API_KEY;
    }
    if (own?.mcp) env.IAGENTHUB_MCP = own.mcp;
    else delete env.IAGENTHUB_MCP;
    let proc: pty.IPty;
    try {
      proc = pty.spawn(spec.file, spec.args, {
        name: 'xterm-256color',
        cols: Math.max(20, Math.floor(cols) || 120),
        rows: Math.max(5, Math.floor(rows) || 34),
        cwd: this.runDir(e.meta),
        env,
      });
    } catch (err) {
      this.setStatus(e, 'error', { alive: false, waitingReason: `Terminal did not start: ${(err as Error).message}` });
      throw err;
    }
    e.proc = proc;
    e.size = { cols: Math.max(20, Math.floor(cols) || 120), rows: Math.max(5, Math.floor(rows) || 34) };
    this.emit('size', { id: e.meta.id, ...e.size });
    e.sawHook = false;
    e.trustWaiting = false;
    e.trustAnswered = false;
    clearTimeout(e.trustPart);
    e.trustPart = undefined;
    e.spawnedAt = Date.now();
    this.sent(e);
    // Gemini's first message holds iAgentHub's instructions: typed again if agy drops it at its trust question.
    e.startPrompt = codex ? undefined : gemini ? geminiFirst : prompt || undefined;
    e.geminiPrompts = 0;
    e.geminiInput = undefined;
    e.geminiAsk = false;
    e.geminiTool = undefined;
    clearTimeout(e.geminiAskTimer);
    if (geminiFresh || rulesDir) e.meta.hubMark = instructionsMark(geminiBody);
    e.reported = false;
    e.agentEnded = false;
    e.endedAt = undefined;
    e.userEnded = false;
    // Running now: whether it is reopened later follows its program from here on.
    e.meta.openAtExit = false;
    e.meta.alive = true;
    this.setStatus(e, 'starting', { activity: undefined, waitingReason: undefined });

    proc.onData((d) => this.pushData(e, d));
    proc.onExit(({ exitCode }) => {
      if (e.proc !== proc) return;
      if (exitCode) this.chatResult(e, 'stopped');
      this.flush(e);
      e.proc = undefined;
      e.endedAt = Date.now();
      clearTimeout(e.startTimer);
      clearInterval(e.codexTimer);
      e.codexTimer = undefined;
      clearTimeout(e.geminiAskTimer);
      this.endSubagents(e);
      this.setStatus(e, 'ended', { alive: false, activity: undefined, waitingReason: undefined });
      // Saved again once it no longer counts as just stopped (see wasRunning).
      setTimeout(() => this.scheduleSave(), JUST_ENDED_MS + 1000).unref();
    });

    clearTimeout(e.startTimer);
    e.startTimer = setTimeout(() => {
      if (e.proc === proc && e.meta.status === 'starting') this.setStatus(e, 'idle');
    }, 6000);
    if (codex) this.followCodex(e, claudeArgs[0] === 'resume');
    if (gemini && !geminiFresh && !rulesDir) this.geminiInstructionsUpToDate(e, geminiBody);
    // Also when Codex runs through cmd.exe (installed with npm), which can not be given the instructions on its command line.
    if (codex && (claudeArgs[0] === 'resume' || !spec.args.join(' ').includes('IAGENTHUB_SYSTEM'))) this.codexInstructionsUpToDate(e, spec.sysEnv);
  }

  /**
   * Codex keeps the instructions a chat had when it started, also when it is continued with others. A chat that started
   * before iAgentHub's instructions changed (for example before chats could open chats) gets the current ones once, as a
   * message from iAgentHub. Each version carries a mark, so a chat that has them is not told again.
   */
  private codexInstructionsUpToDate(e: Entry, sysEnv: string) {
    const text = sysEnv.replace(/^developer_instructions=/, '');
    let current = text;
    try {
      current = JSON.parse(text) as string;
    } catch {
      /* Windows PowerShell 5.1 form: the mark is still in it */
    }
    const mark = current.match(/\[iAgentHub instructions [0-9a-f]{10}\]/)?.[0];
    if (!mark || !e.meta.claudeSessionId) return;
    const file = findCodexRollout(e.meta.claudeSessionId);
    if (file && !isPacked(file)) {
      try {
        if (fs.statSync(file).size < 64 * 1024 * 1024 && fs.readFileSync(file, 'utf8').includes(mark)) return;
      } catch {
        /* not readable: tell it */
      }
    }
    this.lineUp(
      e.meta.id,
      `From iAgentHub, not from the user: this chat started before iAgentHub's current instructions, and Codex keeps the first ones when a chat is continued. ` +
        `These are the current ones. They replace what iAgentHub told you before; nothing else changes:\n\n${current}\n\nAnswer only "OK".`,
      'iAgentHub',
    );
  }

  /**
   * Gemini keeps the instructions of a chat's first message. A chat continued after iAgentHub's instructions changed
   * gets the current ones once, as a message from iAgentHub; the mark of what it has is kept with the chat.
   */
  /** Where the Gemini chats' instruction folders are kept, one per chat. */
  /** Where the files added to the first message of a chat are, in a folder for each chat. */
  filesRoot() {
    return path.join(path.dirname(this.storeFile), 'attachments');
  }

  private geminiRulesRoot() {
    return path.join(path.dirname(this.storeFile), 'gemini-rules');
  }

  /** Writes iAgentHub's current instructions into the chat's own folder for agy; undefined when that is not possible. */
  private geminiRules(e: Entry, body: string): string | undefined {
    const dir = path.join(this.geminiRulesRoot(), e.meta.id);
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'AGENTS.md'),
        `# iAgentHub\n\nThese are iAgentHub's instructions for this chat. This folder only holds them: do not change, add or delete anything in it.\n\n${body}\n`,
      );
      return dir;
    } catch (err) {
      console.error('[gemini] instructions folder', err);
      return undefined;
    }
  }

  /** Instruction folders of chats that are no longer in the list. */
  private pruneGeminiRules() {
    let ids: string[] = [];
    try {
      ids = fs.readdirSync(this.geminiRulesRoot());
    } catch {
      return;
    }
    for (const id of ids) if (!this.entries.has(id)) fs.rm(path.join(this.geminiRulesRoot(), id), { recursive: true, force: true }, () => {});
  }

  private geminiInstructionsUpToDate(e: Entry, body: string) {
    const mark = instructionsMark(body);
    if (e.meta.hubMark === mark || !e.meta.claudeSessionId) return;
    const file = transcriptOf('gemini', e.meta.claudeSessionId);
    if (file) {
      try {
        if (fs.statSync(file).size < 64 * 1024 * 1024 && fs.readFileSync(file, 'utf8').includes(mark)) {
          e.meta.hubMark = mark;
          return;
        }
      } catch {
        /* not readable: tell it */
      }
    }
    e.meta.hubMark = mark;
    this.lineUp(
      e.meta.id,
      `From iAgentHub, not from the user: these are iAgentHub's current instructions for this chat. They replace what iAgentHub told you before; nothing else changes:\n\n${body}\n\n${mark}\n\nAnswer only "OK".`,
      'iAgentHub',
    );
  }

  // ---------- Codex ----------

  /** Follows the Codex conversation file of this instance: status, title, task, answer, files and token use. */
  private followCodex(e: Entry, resumed: boolean) {
    clearInterval(e.codexTimer);
    e.codexSince = Date.now();
    e.codexFollower = undefined;
    e.codexUnpack = undefined;
    e.codexAsk = false;
    // Continuing a conversation: only what is written from now on counts for the status.
    if (resumed && e.meta.claudeSessionId) {
      const file = findCodexRollout(e.meta.claudeSessionId);
      // An old packed conversation: Codex writes it out as a plain file when it opens it, and goes on there.
      if (file && isPacked(file)) e.codexUnpack = { id: e.meta.claudeSessionId, size: -1 };
      else if (file) {
        e.meta.transcriptPath = file;
        e.codexFollower = new CodexFollower(file, true);
        void e.codexFollower.read();
      }
    }
    e.codexTimer = setInterval(() => void this.pollCodex(e), 1000);
  }

  private async pollCodex(e: Entry) {
    if (e.codexBusy || !e.proc) return;
    e.codexBusy = true;
    try {
      const plain = !e.codexFollower && e.codexUnpack ? findCodexRollout(e.codexUnpack.id, true) : undefined;
      if (plain && e.codexUnpack) {
        const { size } = await fs.promises.stat(plain);
        // Still being written out: what is there is the old conversation, not something new.
        if (size !== e.codexUnpack.size) {
          e.codexUnpack.size = size;
          return;
        }
        e.codexUnpack = undefined;
        e.meta.transcriptPath = plain;
        e.codexFollower = new CodexFollower(plain, true);
        await e.codexFollower.read();
        this.changed();
        return;
      }
      if (!e.codexFollower) {
        const taken = new Set([...this.entries.values()].filter((x) => x !== e && agentOf(x.meta) === 'codex' && x.meta.claudeSessionId).map((x) => x.meta.claudeSessionId.toLowerCase()));
        const found = await findNewRollout(this.runDir(e.meta), e.codexSince ?? Date.now(), taken);
        if (!found) return;
        e.codexUnpack = undefined;
        e.meta.claudeSessionId = found.id;
        e.meta.transcriptPath = found.file;
        e.codexFollower = new CodexFollower(found.file);
        this.changed();
      }
      const lines = await e.codexFollower.read();
      for (const l of lines) {
        const ev = parseCodexLine(l, this.runDir(e.meta));
        if (ev) this.onCodexEvent(e, ev);
      }
      const title = codexTitles().get(e.meta.claudeSessionId.toLowerCase());
      if (title && title !== e.meta.aiTitle) {
        e.meta.aiTitle = title;
        this.changed();
      }
    } finally {
      e.codexBusy = false;
    }
  }

  private onCodexEvent(e: Entry, ev: CodexEvent) {
    const m = e.meta;
    clearTimeout(e.startTimer);
    switch (ev.kind) {
      case 'prompt':
        e.codexPrompts = (e.codexPrompts ?? 0) + 1;
        e.codexAsk = false;
        e.codexMute = Date.now() + 3000;
        this.setStatus(e, 'working', { lastPrompt: ev.text, firstPrompt: m.firstPrompt ?? ev.text, activity: 'Thinking…', waitingReason: undefined });
        break;
      case 'started':
        e.codexAsk = false;
        e.codexMute = Date.now() + 3000;
        this.setStatus(e, 'working', { activity: 'Thinking…', waitingReason: undefined });
        break;
      case 'tool':
        // The call is written before Codex asks about it on screen; that question stays until it is answered.
        if (!e.codexAsk) this.setStatus(e, 'working', { activity: ev.text, waitingReason: undefined });
        else m.activity = ev.text;
        if (ev.command && (ev.at ?? Date.now()) >= (e.spawnedAt ?? 0) - 5000) this.emit('agentCommand', m.id, ev.command);
        for (const f of ev.files ?? []) {
          const list = m.changedFiles ?? [];
          const old = list.find((x) => samePath(x.path, f.path));
          m.changedFiles = [{ path: f.path, kind: old?.kind ?? f.kind, at: Date.now() }, ...list.filter((x) => !samePath(x.path, f.path))].slice(0, 300);
          this.emit('fileChanged', m.id, f.path);
        }
        break;
      case 'answer':
        m.lastAssistant = ev.text;
        this.changed();
        break;
      case 'done':
      case 'aborted':
        e.codexAsk = false;
        e.codexMute = Date.now() + 3000;
        if (ev.kind === 'done') this.chatResult(e, 'done');
        this.setStatus(e, 'idle', { activity: undefined, waitingReason: undefined, lastAssistant: ev.text || m.lastAssistant });
        break;
      case 'approval':
        this.setStatus(e, 'waiting', { waitingReason: ev.text });
        break;
      case 'error':
        this.setStatus(e, 'error', { activity: undefined, waitingReason: `Error: ${ev.text}` });
        break;
      case 'tokens':
        if (ev.model) m.usage = { ...(m.usage ?? { context: 0, contextMax: 272_000, totalIn: 0, totalOut: 0 }), model: ev.model };
        if (ev.usage) m.usage = { ...ev.usage, model: m.usage?.model };
        if (ev.limits) this.emit('codexLimits', ev.limits);
        this.changed();
        break;
    }
  }

  /**
   * Gemini asks in its terminal before some tool calls, and agy has no hook for that question. A tool call whose
   * result has not come a moment later, with a choice to allow or deny on screen, is taken as that question.
   */
  private geminiMaybeAsks(e: Entry) {
    const t = e.geminiTool;
    if (!t || e.geminiAsk || !e.proc || e.meta.status === 'waiting') return;
    const screen = stripAnsi(e.buffer.slice(-3000)).replace(/\s+/g, ' ');
    if (!/\b(allow|approve|deny|reject|accept|always|run this|proceed)\b/i.test(screen)) return;
    e.geminiAsk = true;
    this.setStatus(e, 'waiting', { waitingReason: `Needs permission: ${t.text}` });
  }

  /**
   * agy says that a turn is over without its answer, and may write the answer to its file a moment later. Whoever waits
   * for this chat (Cross-check, a team, the phone) reads the answer when it becomes ready, so it is read before that.
   */
  private async geminiDone(e: Entry) {
    const stop = (e.geminiStop = {});
    const { proc } = e;
    for (let i = 0; i < 10 && e.geminiStop === stop; i++) {
      if (i) await new Promise((r) => setTimeout(r, 300));
      const file = e.meta.transcriptPath ?? (e.meta.claudeSessionId ? findGeminiTranscript(e.meta.claudeSessionId) : undefined);
      const info = file ? await readGeminiInfo(file) : null;
      // The file has whole seconds. An older answer is the one of the turn before.
      if (info?.lastAssistant && info.answeredAt && info.answeredAt >= (e.geminiTurnAt ?? 0) - 2000) {
        if (e.geminiStop === stop) e.meta.lastAssistant = info.lastAssistant;
        break;
      }
    }
    if (e.geminiStop !== stop || e.proc !== proc || !this.entries.has(e.meta.id)) return;
    e.geminiStop = undefined;
    if (e.meta.status === 'ended' || e.meta.status === 'error') return;
    this.chatResult(e, 'done');
    this.setStatus(e, 'idle', { activity: undefined, waitingReason: undefined });
    void this.refresh(e, true);
  }

  /** Questions Gemini shows in its terminal: signing in, and allowing a tool call. */
  private geminiScreen(e: Entry, d: string) {
    const text = stripAnsi(d).replace(/\s+/g, ' ');
    if (/sign in with google|log ?in with google|authentication required|agy login/i.test(text) && e.meta.status !== 'waiting' && !e.sawHook) {
      clearTimeout(e.startTimer);
      e.geminiAsk = true;
      this.setStatus(e, 'waiting', { waitingReason: 'Asks you to sign in to Gemini' });
      return;
    }
    if (e.geminiTool && Date.now() - e.geminiTool.at > 800) this.geminiMaybeAsks(e);
  }

  /** Questions Codex asks right in the terminal; its conversation file only shows them once answered. */
  private codexScreen(e: Entry, d: string) {
    if (e.codexMute && Date.now() < e.codexMute) return;
    const text = stripAnsi(d).replace(/\s+/g, ' ');
    let reason = '';
    if (/do you trust the (files|contents)|trust this (folder|directory)|allow codex to work in this folder/i.test(text)) reason = 'Asks whether you trust this folder';
    else if (/would you like to (run|make|apply)|allow command\?|yes, proceed|don.t ask again for/i.test(text)) reason = /make|apply|edit/i.test(text) ? 'Asks to change files' : 'Asks to run a command';
    else if (/sign in with chatgpt|log ?in with chatgpt|provide your own api key/i.test(text)) reason = 'Asks you to sign in to Codex';
    if (!reason || (e.meta.status === 'waiting' && e.meta.waitingReason === reason)) return;
    clearTimeout(e.startTimer);
    e.codexAsk = true;
    this.setStatus(e, 'waiting', { waitingReason: reason });
  }

  // ---------- terminal I/O ----------

  private pushData(e: Entry, d: string) {
    // With its escape and end characters: the bare words shown in a file or an answer do not count.
    const tail = e.buffer.slice(-Math.max(ENDED_SEQ.length, STARTED_SEQ.length)) + d;
    // Started again in its own terminal, in the chat's conversation: as a fresh start (the trust question may come again).
    if (tail.includes(STARTED_SEQ) && e.agentEnded && tail.lastIndexOf(STARTED_SEQ) > tail.lastIndexOf(ENDED_SEQ)) {
      e.agentEnded = false;
      e.sawHook = false;
      e.trustWaiting = false;
      e.trustAnswered = false;
      e.spawnedAt = Date.now();
      e.startPrompt = undefined;
      this.setStatus(e, 'starting', { activity: undefined, waitingReason: undefined });
    }
    if (tail.includes(ENDED_SEQ) && tail.lastIndexOf(ENDED_SEQ) > tail.lastIndexOf(STARTED_SEQ)) e.agentEnded = true;
    const ag = agentOf(e.meta);
    if (ag === 'codex') this.codexScreen(e, d);
    else {
      // agy asks the same trust question Claude does, with the same choices.
      this.claudeScreen(e, d);
      if (ag === 'gemini') this.geminiScreen(e, d);
    }
    e.remoteScreen?.write(d);
    e.buffer += d;
    if (e.buffer.length > MAX_BUFFER) {
      let cut = e.buffer.length - MAX_BUFFER;
      const nl = e.buffer.indexOf('\n', cut);
      if (nl !== -1 && nl - cut < 4096) cut = nl + 1;
      e.buffer = e.buffer.slice(cut);
    }
    if (!e.pending) e.pendingStart = e.offset;
    e.pending += d;
    e.offset += d.length;
    if (!e.flushTimer) e.flushTimer = setTimeout(() => this.flush(e), 8);
  }

  private claudeScreen(e: Entry, d: string) {
    // Before the first hook, the folder-trust question is the one thing Claude can wait on; hooks don't report it.
    // Only the question itself: Claude also writes "if you trust this folder" in notes that ask nothing.
    // agy may report its start through a hook before it asks, so for Gemini the hook does not end the watch.
    const gemini = agentOf(e.meta) === 'gemini';
    if ((!e.sawHook || gemini) && !e.trustWaiting && !e.trustAnswered && (e.meta.status === 'starting' || e.meta.status === 'idle') && TRUST_QUESTION.test(stripAnsi(e.buffer.slice(-6000) + d))) {
      clearTimeout(e.startTimer);
      // Answered with Yes (the choice it shows first), as the user set: only the question Claude shows when it starts,
      // whole (its first line, the choice below it) and in this run's output; not when the window is too short to show it.
      const screen = stripAnsi(e.buffer.slice(-3000) + d);
      const head = screen.search(TRUST_HEAD);
      const choice = screen.search(TRUST_CHOICE);
      // agy names the folder it asks about: answered only for this chat's own folder.
      const forThisFolder = !gemini || sameFolderShown(screen, this.runDir(e.meta));
      if (this.claudeTrust() && Date.now() - (e.spawnedAt ?? 0) < TRUST_AUTO_MS && head >= 0 && choice > head && forThisFolder) {
        e.trustAnswered = true;
        clearTimeout(e.trustPart);
        e.trustPart = undefined;
        this.answerTrust(e);
        return;
      }
      // A Mac or Linux terminal gives the question in pieces of about 1 KB: "Yes" can come after the first one.
      if (this.claudeTrust() && !e.trustPart && head >= 0 && choice < head) {
        const proc = e.proc;
        e.trustPart = setTimeout(() => {
          e.trustPart = undefined;
          if (e.proc !== proc || e.trustWaiting || e.trustAnswered || (e.sawHook && !gemini)) return;
          e.trustWaiting = true;
          this.setStatus(e, 'waiting', { waitingReason: 'Asks whether you trust this folder' });
        }, 3000);
      }
      if (e.trustPart) return;
      e.trustWaiting = true;
      this.setStatus(e, 'waiting', { waitingReason: 'Asks whether you trust this folder' });
    }
  }

  /**
   * Chooses "Yes, I trust this folder" and confirms it. Which choice comes first differs between Claude Code versions
   * (newer ones put "No, exit" first), so it moves down until the pointer is on Yes, looking at the screen each time.
   * Enter is pressed only with Yes chosen; when that can not be seen, the question is left to the user.
   */
  private answerTrust(e: Entry) {
    const proc = e.proc;
    let moves = 0;
    const chosen = () => {
      const scr = stripAnsi(e.buffer.slice(-2500));
      // The pointer of the chosen line: Claude's, or one of those other terminal programs use.
      const i = Math.max(...['\u276f', '\u203a', '\u25b6', '\u25b8', '\u279c'].map((c) => scr.lastIndexOf(c)));
      // agy marks it with a plain ">" at the start of the line ("> Yes, I trust this folder").
      const plain = [...scr.matchAll(/(?:^|[\r\n])[ \t]*>[ \t]+([^\r\n]{1,40})/g)].pop();
      if (plain && (plain.index ?? -1) > i) return plain[1];
      return i >= 0 ? scr.slice(i + 1, i + 40) : '';
    };
    // The screen is read only when Claude has drawn it again after the last key and then stayed quiet for a moment.
    // When many chats start at once Claude draws slowly: a second arrow sent before the first one was drawn went
    // round the list back to "No, exit", while the screen still showed Yes, and Enter then said No.
    let keyAt = e.offset;
    let seen = e.offset;
    let quietSince = Date.now();
    const until = Date.now() + 30_000;
    const leave = () => {
      e.trustWaiting = true;
      this.setStatus(e, 'waiting', { waitingReason: 'Asks whether you trust this folder' });
    };
    const step = () => {
      if (!proc || e.proc !== proc) return;
      if (Date.now() > until) return leave();
      if (e.offset !== seen) {
        seen = e.offset;
        quietSince = Date.now();
        return void setTimeout(step, 100);
      }
      if (Date.now() - quietSince < 500 || (moves > 0 && e.offset === keyAt)) return void setTimeout(step, 100);
      if (/^\s*(\d\.\s*)?Yes,?\s*(I\s*trust|proceed)/i.test(chosen())) {
        proc.write('\r');
        this.sendStartPrompt(e, proc);
        e.startTimer = setTimeout(() => {
          if (e.proc === proc && e.meta.status === 'starting') this.setStatus(e, 'idle');
        }, 6000);
        return;
      }
      // No pointer to be seen at all: nothing is moved, the user answers it.
      if (moves >= 3 || !chosen().trim()) return leave();
      moves++;
      keyAt = e.offset;
      proc.write('\x1b[B');
      setTimeout(step, 100);
    };
    setTimeout(step, 300);
  }

  /**
   * Claude Code can drop the task it was started with when it first asks whether to trust the folder. After that
   * question is answered, the task is typed in once, if Claude is ready for input and has not reported it got it.
   */
  private sendStartPrompt(e: Entry, proc: pty.IPty) {
    const text = e.startPrompt;
    if (!text) return;
    let readySince = 0;
    const until = Date.now() + 40_000;
    const from = e.offset;
    const check = () => {
      if (e.proc !== proc || e.startPrompt !== text || Date.now() > until) return;
      // Before its first task Claude may not have reported in yet: then it must have drawn its screen again since the
      // answer, without the question.
      const since = Math.min(e.offset - from, e.buffer.length);
      const after = since > 0 ? stripAnsi(e.buffer.slice(-since)) : '';
      const up = this.running(e.meta.id) || (e.meta.status === 'idle' && !this.atShell(e.meta.id) && after.trim() !== '' && !TRUST_QUESTION.test(after));
      const ready = up && e.meta.status !== 'waiting' && e.meta.status !== 'working' && !e.draft;
      readySince = ready ? readySince || Date.now() : 0;
      // A few quiet seconds first: Claude may still send the task itself.
      if (!ready || Date.now() - readySince < 3000) {
        setTimeout(check, 500);
        return;
      }
      e.startPrompt = undefined;
      void this.say(e.meta.id, text, false, true);
    };
    setTimeout(check, 1500);
  }

  private flush(e: Entry) {
    clearTimeout(e.flushTimer);
    e.flushTimer = undefined;
    if (!e.pending) return;
    this.emit('data', { id: e.meta.id, start: e.pendingStart, data: e.pending });
    e.pending = '';
  }

  snapshot(id: string): Snapshot {
    const e = this.entries.get(id);
    if (!e) return { data: '', end: 0 };
    this.flush(e);
    return { data: e.buffer, end: e.offset, cols: e.size?.cols, rows: e.size?.rows };
  }

  /** Changes fields the app keeps for an instance. */
  patch(id: string, p: Partial<Pick<HubSession, 'queue' | 'queuePaused' | 'queueNote' | 'autoContinue' | 'limit' | 'handedTo' | 'unread' | 'markedUnread' | 'todo'>>) {
    const e = this.entries.get(id);
    if (!e) return;
    Object.assign(e.meta, p);
    this.changed();
  }

  /** Text was typed into its terminal and not sent yet. */
  hasDraft(id: string): boolean {
    const e = this.entries.get(id);
    return !!e?.draft && !e.hubDraft;
  }

  /** Context window of a conversation, as Claude Code reports it. */
  setWindow(sessionId: string, size: number) {
    for (const e of this.entries.values()) {
      if (agentOf(e.meta) !== 'claude' || e.meta.claudeSessionId !== sessionId) continue;
      e.reported = true;
      if (e.window === size) continue;
      e.window = size;
      if (e.usage) e.usage.size = size;
      if (e.meta.usage) e.meta.usage = withCompact({ ...e.meta.usage, contextMax: size });
      this.changed();
    }
  }

  /**
   * Whether the agent itself is known to run in its terminal. When it did not start or has ended, a shell is
   * there, and a message typed into it would run as a command.
   */
  running(id: string): boolean {
    const e = this.entries.get(id);
    if (!e?.proc || e.meta.status === 'ended' || e.meta.status === 'starting') return false;
    const ag = agentOf(e.meta);
    // Gemini: its hooks tell it runs, or it has been up for a few seconds (agy's first hook comes with the first message).
    if (ag === 'codex' ? !e.codexFollower : ag === 'gemini' ? !e.sawHook && Date.now() - (e.spawnedAt ?? 0) < 8000 : !e.sawHook && !e.reported) return false;
    return !this.atShell(id);
  }

  /** The agent in this terminal ended; it counts as ended until it is started again from iAgentHub. */
  agentEnded(id: string): boolean {
    return !!this.entries.get(id)?.agentEnded;
  }

  /** A shell stands in its terminal instead of the agent: what is typed there runs as a command. */
  atShell(id: string): boolean {
    const e = this.entries.get(id);
    return !e?.proc || !!e.agentEnded || e.meta.status === 'ended' || atShellPrompt(e.buffer);
  }

  /**
   * Types a message and presses Enter, but only when the text shows up in the input: with a menu or a question
   * open, Enter would choose something there. `esc` closes such a message first.
   */
  async say(id: string, text: string, esc = false, starting = false, allowed: () => boolean = () => true): Promise<boolean> {
    const e = this.entries.get(id);
    const proc = e?.proc;
    if (!e || !proc || !(this.running(id) || (starting && !this.atShell(id))) || !allowed()) return false;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // Another text of iAgentHub that was held back stands in its input: both would go together.
    let again = false;
    if (e.draft && e.hubText !== undefined) {
      const left = await this.leftNow(e, text);
      if (left === 'other' || e.proc !== proc || !allowed()) return false;
      if (left === 'gone') this.sent(e);
      else again = true;
    }
    const typed = (e.typed = (e.typed ?? 0) + 1);
    if (esc) {
      proc.write('\x1b');
      await wait(700);
    }
    if (agentOf(e.meta) === 'codex') return this.sayCodex(e, proc, text, allowed, again);
    if (agentOf(e.meta) === 'gemini') return this.sayGemini(e, proc, text, allowed, again);
    const from = e.offset;
    const want = text.replace(/\s+/g, '').slice(0, 14);
    // While Claude works, Enter lines the message up and no hook says so at once; when it waits, its hook says it took it.
    const busy = e.meta.status === 'working';
    const before = e.claudePrompts ?? 0;
    if (!again) proc.write(asPaste(text));
    let shown = again;
    for (let i = 0; i < 80 && !shown; i++) {
      await wait(100);
      if (e.proc !== proc) return false;
      const n = e.offset - from;
      const seen = n > 0 ? stripAnsi(e.buffer.slice(-n)).replace(/\s+/g, '') : '';
      shown = seen.includes(want) || /\[Pasted(text|content)/i.test(seen);
    }
    if (!shown) return false;
    // Enter once the screen has been quiet a moment: one that comes while a long paste is still taken in became part of
    // it, and the message stayed in the input.
    let last = e.offset;
    let quietSince = Date.now();
    for (const t0 = Date.now(); Date.now() - t0 < 3000 && Date.now() - quietSince < 300; ) {
      await wait(50);
      if (e.offset !== last) {
        last = e.offset;
        quietSince = Date.now();
      }
    }
    for (let k = 0; k < 3; k++) {
      // Something asked in the meantime: Enter would answer it.
      if (e.proc !== proc || e.meta.status === 'waiting' || this.atShell(id)) return false;
      // The user typed there meanwhile, or sent it: it is theirs now.
      if (e.typed !== typed || (k === 0 && (e.claudePrompts ?? 0) !== before && !busy)) return false;
      if (!allowed()) {
        if (k === 0) this.leftIn(e, text);
        return false;
      }
      proc.write('\r');
      if (busy || !e.sawHook) {
        this.sent(e);
        return true;
      }
      for (let i = 0; i < 30; i++) {
        await wait(100);
        if (e.proc !== proc) return false;
        if ((e.claudePrompts ?? 0) > before) {
          this.sent(e);
          return true;
        }
      }
    }
    return false;
  }

  /** The text stands in the input, typed by iAgentHub and not sent. */
  private leftIn(e: Entry, text: string) {
    e.draft = true;
    e.hubDraft = true;
    e.hubText = text;
    e.hubTyped = e.typed;
  }

  /** What stood in the input went out, or was taken away. */
  private sent(e: Entry) {
    e.draft = false;
    e.hubDraft = false;
    e.hubText = undefined;
  }

  /**
   * What became of a text of iAgentHub that was held back in the input: 'same' when all of it still stands there and it
   * is this one, 'gone' when the input is empty, and 'other' when it is not sure or something else.
   */
  private async leftNow(e: Entry, text: string): Promise<'same' | 'gone' | 'other'> {
    // Untouched since then. Claude does not tell for sure whether it went out, so its screen is always read.
    const known = e.hubText === text && e.hubTyped === e.typed;
    if (known && agentOf(e.meta) !== 'claude') return 'same';
    if (!e.size || e.size.cols > 500 || e.size.rows > 200) return 'other';
    const typed = e.typed;
    const screen = new AgentQuestionScreen(e.size.cols, e.size.rows, undefined, () => {});
    try {
      screen.write(e.buffer);
      for (let i = 0; i < 30 && !screen.settled; i++) await new Promise((r) => setTimeout(r, 100));
      if (!screen.settled || typed !== e.typed) return 'other';
      return screen.empty() ? 'gone' : screen.holds(text, known) ? 'same' : 'other';
    } finally {
      screen.dispose();
    }
  }

  /**
   * Near its limit Codex asks whether to go on with a smaller model, and tells nobody: a message typed then would choose
   * an answer. In a Cross-check its model stays; in any other chat the user is asked. False while it still asks.
   */
  private async codexFree(e: Entry, proc: pty.IPty): Promise<boolean> {
    if (e.meta.status !== 'idle' || !e.size || e.size.cols > 500 || e.size.rows > 200) return true;
    // Nothing of it in what came last: no need to read the screen.
    if (!/keep\s*current\s*model/i.test(stripAnsi(e.buffer.slice(-20_000)))) return true;
    const typed = e.typed;
    const screen = new AgentQuestionScreen(e.size.cols, e.size.rows, undefined, () => {});
    try {
      screen.write(e.buffer);
      for (let i = 0; i < 30 && !screen.settled; i++) await new Promise((r) => setTimeout(r, 100));
      if (!screen.settled || e.typed !== typed || e.proc !== proc) return false;
      const q = screen.question();
      const keep = q ? q.choices.findIndex((c) => /^keep current model$/i.test(c.trim())) + 1 : 0;
      if (!q || !keep) return true;
      if (!e.meta.reviewerOf) {
        e.codexAsk = true;
        e.codexModelAsk = true;
        this.setStatus(e, 'waiting', { waitingReason: 'Asking you a question' });
        return false;
      }
      e.typed = (e.typed ?? 0) + 1;
      proc.write(String(keep));
      return false;
    } finally {
      screen.dispose();
    }
  }

  /**
   * Codex on Windows takes a paste in key by key, and an Enter that comes while it still does becomes a new line, so a
   * long message stayed in its input. Enter waits until its screen has been quiet for a moment, and is pressed again
   * when Codex did not start on it. If it still does not start, the text counts as typed and not sent: it is not typed
   * a second time.
   */
  private async sayCodex(e: Entry, proc: pty.IPty, text: string, allowed: () => boolean, again: boolean): Promise<boolean> {
    const typed = e.typed;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    if (!(await this.codexFree(e, proc)) || e.typed !== typed || !allowed()) return false;
    const id = e.meta.id;
    const from = e.offset;
    const before = e.codexPrompts ?? 0;
    // Typed by iAgentHub before and still in the input: it is not typed again.
    if (!again) proc.write(asPaste(text));
    this.leftIn(e, text);
    let last = e.offset;
    let quietSince = Date.now();
    const t0 = Date.now();
    while (!again && Date.now() - t0 < 90_000) {
      await wait(100);
      if (e.proc !== proc) return false;
      if (e.offset !== last) {
        last = e.offset;
        quietSince = Date.now();
      } else if (e.offset > from && Date.now() - quietSince >= 800) break;
    }
    for (let k = 0; k < 3; k++) {
      // Something asked in the meantime: Enter would answer it.
      if (e.proc !== proc || e.meta.status === 'waiting' || this.atShell(id) || e.typed !== typed || !allowed()) return false;
      proc.write('\r');
      for (let i = 0; i < 30; i++) {
        await wait(100);
        if (e.proc !== proc) return false;
        if ((e.codexPrompts ?? 0) > before) {
          this.sent(e);
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Gemini: the text is pasted, and Enter is pressed once agy's screen has been quiet for a moment. Its hook tells
   * that the message went out; without hooks the first Enter counts. Not typed a second time when it is still there.
   */
  private async sayGemini(e: Entry, proc: pty.IPty, text: string, allowed: () => boolean, again: boolean): Promise<boolean> {
    const typed = e.typed;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const id = e.meta.id;
    const from = e.offset;
    const before = e.geminiPrompts ?? 0;
    if (!again) proc.write(asPaste(text));
    this.leftIn(e, text);
    let last = e.offset;
    let quietSince = Date.now();
    const t0 = Date.now();
    while (!again && Date.now() - t0 < 30_000) {
      await wait(100);
      if (e.proc !== proc) return false;
      if (e.offset !== last) {
        last = e.offset;
        quietSince = Date.now();
      } else if (e.offset > from && Date.now() - quietSince >= 600) break;
    }
    for (let k = 0; k < 3; k++) {
      if (e.proc !== proc || e.meta.status === 'waiting' || this.atShell(id) || e.typed !== typed || !allowed()) return false;
      proc.write('\r');
      for (let i = 0; i < 30; i++) {
        await wait(100);
        if (e.proc !== proc) return false;
        if ((e.geminiPrompts ?? 0) > before || (!e.sawHook && i >= 10)) {
          this.sent(e);
          return true;
        }
      }
    }
    return false;
  }

  clearQuestion(id: string) {
    const e = this.entries.get(id);
    if (e?.remoteScreen) {
      e.remoteScreen.dispose();
      e.remoteScreen = undefined;
    }
  }

  private agentWaiting(id: string) {
    const e = this.entries.get(id);
    if (!e?.proc || !e.meta.managed || !e.meta.alive || e.meta.status !== 'waiting' || this.atShell(id)) return;
    if (/sign in|authentication|password|api key/i.test(e.meta.waitingReason ?? '')) return;
    if (e.trustWaiting) return e;
    if (!this.running(id)) return;
    const agent = agentOf(e.meta);
    if (agent === 'codex' && (e.codexAsk || e.meta.waitingReason === 'Asking you a question')) return e;
    if (agent === 'gemini' && e.geminiAsk && e.geminiTool) return e;
    if (agent === 'claude' && e.sawHook) return e;
  }

  /** The question a worker shows, for the manager of its team (only in a team that works on its own). */
  managerQuestion(id: string) {
    this.remoteQuestion(id);
    return this.agentWaiting(id)?.remoteScreen?.forManager();
  }

  remoteQuestion(id: string) {
    const e = this.agentWaiting(id);
    if (!e?.size || e.size.cols > 500 || e.size.rows > 200) return;
    if (!e.remoteScreen) {
      e.remoteScreen = new AgentQuestionScreen(e.size.cols, e.size.rows, e.trustWaiting ? TRUST_HEAD : undefined, () => this.emit('question', id), (e.said ??= []));
      e.remoteScreen.write(e.buffer);
    }
    return e.remoteScreen.question();
  }

  /**
   * The screen of a waiting chat, whatever it waits for: also a question of Codex or Gemini that is not offered with
   * buttons. Undefined when it can not be read.
   */
  private waitingScreen(id: string): AgentQuestionScreen | undefined {
    const e = this.entries.get(id);
    if (!e?.proc || !e.size || e.size.cols > 500 || e.size.rows > 200) return undefined;
    if (!e.remoteScreen) {
      e.remoteScreen = new AgentQuestionScreen(e.size.cols, e.size.rows, e.trustWaiting ? TRUST_HEAD : undefined, () => this.emit('question', id), (e.said ??= []));
      e.remoteScreen.write(e.buffer);
    }
    return e.remoteScreen;
  }

  /** Whether what a waiting chat shows may be answered only in iAgentHub (its own questions, a sign-in); undefined while its screen is being read. */
  onlyHere(id: string): boolean | undefined {
    const e = this.entries.get(id);
    if (e?.meta.status !== 'waiting') return false;
    if (/sign in|authentication|password|api key/i.test(e.meta.waitingReason ?? '')) return true;
    const screen = this.waitingScreen(id);
    if (!screen) return true;
    if (screen.settled) return screen.onlyHere !== false;
    screen.readAgain();
    return undefined;
  }

  /** Kept to know it again on the screen, only when it has such words. */
  saidFromAfar(id: string, text: string) {
    const e = this.entries.get(id);
    if (!e || !notFromAfar([text])) return;
    const said = (e.said ??= []);
    said.push(text);
    if (said.length > 10) said.shift();
  }

  /**
   * Types an answer to what a waiting chat asks and presses Enter, only when the same question then shows exactly this
   * text in its input. A key of the user, another question or another answer in between: no Enter.
   */
  async answerText(id: string, raw: string, allowed: () => boolean): Promise<Typed> {
    const text = raw.trim();
    const e = this.entries.get(id);
    const proc = e?.proc;
    const screen = e?.remoteScreen;
    if (!text || !e || !proc || !screen?.settled || e.meta.status !== 'waiting' || !allowed()) return 'refused';
    const { statusSince, waitingReason } = e.meta;
    const was = screen.asked();
    if (!was) return 'refused';
    this.write(id, asPaste(text));
    const typed = e.typed;
    const same = () => e.proc === proc && e.typed === typed && e.remoteScreen === screen && e.meta.status === 'waiting' &&
      e.meta.statusSince === statusSince && e.meta.waitingReason === waitingReason && !this.atShell(id) && allowed();
    await new Promise((r) => setTimeout(r, 400 + Math.min(4000, text.length * 2)));
    for (let i = 0; i < 40 && same(); i++) {
      if (screen.took(text, was)) {
        this.saidFromAfar(id, text);
        this.write(id, '\r');
        return 'sent';
      }
      screen.readAgain();
      await new Promise((r) => setTimeout(r, 100));
    }
    // It stays there after the question too: the next message must not go together with it.
    if (e.proc === proc && e.typed === typed && screen.shows(text)) this.leftIn(e, text);
    return 'typed';
  }

  async answerQuestion(id: string, question: string, choice: number, allowed: () => boolean, byManager = false) {
    const e = this.agentWaiting(id);
    const screen = e?.remoteScreen;
    const proc = e?.proc;
    if (!e || !screen || !proc) throw new Error('The chat is no longer asking this question.');
    await screen.answer(question, choice,
      () => allowed() && this.agentWaiting(id) === e && e.proc === proc && e.remoteScreen === screen,
      (key) => {
        e.typed = (e.typed ?? 0) + 1;
        if (key.startsWith('\x1b[')) proc.write(key);
        else this.write(id, key);
      }, byManager);
  }

  write(id: string, data: string) {
    const e = this.entries.get(id);
    if (!e?.proc) return;
    if (!REPORT.test(data)) e.typed = (e.typed ?? 0) + 1;
    e.remoteScreen?.invalidate();
    e.proc.write(data);
    // What is typed but not sent yet; keys and reports of the terminal (Esc, arrows, mouse, focus) are not text.
    const pasted = data.startsWith('\x1b[200~');
    // Keys of the user's own: what is in the input is theirs now.
    if (!data.startsWith('\x1b[') || pasted) e.hubDraft = false;
    if (data === '\x03' || (!pasted && /^[^\x1b]*[\r\n]/.test(data))) this.sent(e);
    else if (e.meta.status !== 'waiting' && (pasted ? data.length > 12 : !data.startsWith('\x1b') && data.replace(/[\x00-\x1f\x7f]/g, '') !== '')) e.draft = true;
    // Answering a question Codex showed on screen: it carries on, the next file entry tells what it does.
    if (e.codexAsk && (data.includes('\r') || /^[yYnNaA12]$/.test(data) || data === '\x1b')) {
      e.codexAsk = false;
      e.codexMute = Date.now() + 3000;
      const backToIdle = data === '\x1b' || !!e.codexModelAsk || /^[nN]$/.test(data) || /trust|sign in/i.test(e.meta.waitingReason ?? '');
      e.codexModelAsk = false;
      if (e.meta.status === 'waiting') this.setStatus(e, backToIdle ? 'idle' : 'working', { waitingReason: undefined, activity: backToIdle ? undefined : e.meta.activity });
    }
    // Answering a question Gemini showed on screen.
    if (e.geminiAsk && (data.includes('\r') || /^[yYnNaA1-4]$/.test(data) || data === '\x1b')) {
      e.geminiAsk = false;
      const back = data === '\x1b' || /^[nN]$/.test(data) || /sign in/i.test(e.meta.waitingReason ?? '');
      if (e.meta.status === 'waiting') this.setStatus(e, back ? 'idle' : 'working', { waitingReason: undefined, activity: back ? undefined : e.meta.activity });
    }
    if (e.trustWaiting && data.includes('\r')) {
      e.trustWaiting = false;
      // Answered: the question still in the output is not asked again.
      e.trustAnswered = true;
      if (e.proc) this.sendStartPrompt(e, e.proc);
      if (e.meta.status === 'waiting') this.setStatus(e, 'idle', { waitingReason: undefined });
    }
  }

  resize(id: string, cols: number, rows: number) {
    const e = this.entries.get(id);
    const p = e?.proc;
    if (!e || !p || !(cols > 0) || !(rows > 0)) return;
    const c = Math.floor(cols);
    const r = Math.floor(rows);
    const same = e.size?.cols === c && e.size?.rows === r;
    try {
      p.resize(c, r);
      if (!same && e.remoteScreen) {
        if (c > 500 || r > 200) this.clearQuestion(id);
        else e.remoteScreen.resize(c, r);
      }
      e.size = { cols: c, rows: r };
      // Views that show it at its own size (the overview's chats) follow it.
      if (!same) this.emit('size', { id, cols: c, rows: r });
    } catch {
      /* process already gone */
    }
  }

  kill(id: string) {
    const e = this.entries.get(id);
    if (e) e.userEnded = true;
    try {
      e?.proc?.kill();
    } catch {
      /* already gone */
    }
  }

  /** Takes a chat off the list; the month its copied files are kept starts now. */
  private takeOff(id: string) {
    this.entries.delete(id);
    markGone(this.filesRoot(), id);
  }

  remove(id: string) {
    const e = this.entries.get(id);
    if (!e) return;
    this.kill(id);
    e.proc = undefined;
    clearInterval(e.codexTimer);
    this.takeOff(id);
    fs.rm(path.join(this.geminiRulesRoot(), id), { recursive: true, force: true }, () => {});
    this.changed();
  }

  /** True while an instance with this conversation is running here. */
  conversationRunning(claudeSessionId: string) {
    return [...this.entries.values()].some((e) => e.meta.claudeSessionId === claudeSessionId && (e.proc || (!e.meta.managed && e.meta.status === 'working')));
  }

  /** Drops every list entry for a conversation that was deleted. */
  forgetConversation(claudeSessionId: string) {
    for (const [id, e] of this.entries) if (e.meta.claudeSessionId === claudeSessionId && !e.proc) this.takeOff(id);
    this.changed();
  }

  // ---------- other computers (Settings → Devices) ----------

  /** Set by the app: the other computer where a conversation is open now. */
  openElsewhere: (conversationId: string) => string | undefined = () => undefined;

  private checkNotElsewhere(conversationId: string) {
    const where = conversationId ? this.openElsewhere(conversationId) : undefined;
    if (where) throw new Error(`This conversation is open on ${where}. Take it over to continue it here.`);
  }

  /** Conversations open here right now, as "claude:<id>" / "codex:<id>". */
  openConversations(): string[] {
    const out = new Set<string>();
    for (const e of this.entries.values()) {
      const sid = e.meta.claudeSessionId?.toLowerCase();
      if (!sid || !UUID_RE.test(sid)) continue;
      if (e.proc || (!e.meta.managed && e.meta.status !== 'ended')) out.add(`${agentOf(e.meta)}:${sid}`);
    }
    return [...out].sort();
  }

  /** Closes the instance that has this conversation open, and waits until it has stopped. */
  async closeConversation(agent: AgentKind, conversationId: string): Promise<boolean> {
    const list = [...this.entries.values()].filter((e) => e.proc && agentOf(e.meta) === agent && e.meta.claudeSessionId.toLowerCase() === conversationId.toLowerCase());
    if (!list.length) return true;
    for (const e of list) this.kill(e.meta.id);
    for (let i = 0; i < 40 && list.some((e) => e.proc); i++) await new Promise((r) => setTimeout(r, 200));
    return !list.some((e) => e.proc);
  }

  /** The instance list as another computer gets it: one item per conversation. */
  syncItems(): { items: Record<string, unknown>; times: Record<string, number> } {
    const items: Record<string, unknown> = {};
    const times: Record<string, number> = {};
    for (const e of this.entries.values()) {
      const m = e.meta;
      const sid = m.claudeSessionId?.toLowerCase();
      if (!m.managed || !sid || !UUID_RE.test(sid)) continue;
      const key = `${agentOf(m)}:${sid}`;
      items[key] = {
        agent: agentOf(m),
        conv: sid,
        cwd: m.cwd,
        name: m.name,
        group: m.group ?? '',
        groupAt: m.groupAt ?? 0,
        aiTitle: m.aiTitle,
        firstPrompt: m.firstPrompt,
        createdAt: m.createdAt,
        model: m.model,
        team: m.team,
        worktree: m.worktree,
        role: m.role,
      };
      times[key] = m.createdAt;
    }
    return { items, times };
  }

  /** Instances from another computer: added here as closed, or their names brought up to date; removed ones leave the list. */
  applySynced(
    set: Record<
      string,
      { agent?: AgentKind; conv?: string; cwd?: string; name?: string; group?: string; groupAt?: number; aiTitle?: string; firstPrompt?: string; createdAt?: number; model?: string; team?: unknown; worktree?: string; role?: unknown }
    >,
    del: string[],
    ctx: { mapCwd(cwd: string): string | null; hasConversation(kind: AgentKind, id: string): boolean; peerName: string },
  ): string[] {
    const done: string[] = [];
    const byKey = new Map<string, Entry>();
    for (const e of this.entries.values()) if (e.meta.managed && e.meta.claudeSessionId) byKey.set(`${agentOf(e.meta)}:${e.meta.claudeSessionId.toLowerCase()}`, e);
    for (const [key, it] of Object.entries(set)) {
      const agent: AgentKind = asAgent(it.agent);
      const conv = String(it.conv ?? '').toLowerCase();
      if (!UUID_RE.test(conv)) continue;
      const have = byKey.get(key);
      if (have) {
        if (!have.proc) {
          have.meta.name = it.name || undefined;
          if (it.aiTitle) have.meta.aiTitle = it.aiTitle;
          // A team, model or role set there (also on an instance that came here before they were passed on).
          const team = cleanTeamRef(it.team);
          if (team) have.meta.team = team;
          if (typeof it.model === 'string' && MODEL_RE.test(it.model)) have.meta.model = it.model;
          const role = cleanChatRole(it.role);
          if (role) have.meta.role = role;
          if (!have.meta.worktree && typeof it.worktree === 'string' && WORKTREE_NAME.test(it.worktree)) {
            have.meta.worktree = it.worktree;
            have.meta.worktreePath = path.join(have.meta.cwd, '.claude', 'worktrees', it.worktree);
          }
        }
        // The group is taken only when it was changed there after it was changed here: a newer title or an
        // older version of iAgentHub on the other computer never takes an instance out of its group.
        const theirAt = typeof it.groupAt === 'number' ? it.groupAt : 0;
        if (theirAt > (have.meta.groupAt ?? 0)) {
          have.meta.group = typeof it.group === 'string' && it.group.trim() ? it.group.trim().slice(0, 80) : undefined;
          have.meta.groupAt = theirAt;
        }
        done.push(key);
        continue;
      }
      // Only with its conversation here: otherwise Continue would start an empty one.
      if (!ctx.hasConversation(agent, conv)) continue;
      const cwd = it.cwd ? ctx.mapCwd(it.cwd) : null;
      if (!cwd) continue;
      const now = Date.now();
      const meta: HubSession = {
        id: randomUUID(),
        agent,
        claudeSessionId: conv,
        cwd,
        name: it.name || undefined,
        group: typeof it.group === 'string' && it.group.trim() ? it.group.trim().slice(0, 80) : undefined,
        groupAt: typeof it.groupAt === 'number' ? it.groupAt : undefined,
        aiTitle: it.aiTitle,
        firstPrompt: it.firstPrompt,
        status: 'ended',
        statusSince: now,
        createdAt: Number(it.createdAt) || now,
        updatedAt: now,
        managed: true,
        alive: false,
        ranThisRun: false,
        syncedFrom: ctx.peerName,
        transcriptPath: transcriptOf(agent, conv),
        model: typeof it.model === 'string' && MODEL_RE.test(it.model) ? it.model : undefined,
        team: cleanTeamRef(it.team),
        role: cleanChatRole(it.role),
      };
      // Its worktree is made from its branch when it is continued here (see restoreWorktree).
      if (typeof it.worktree === 'string' && WORKTREE_NAME.test(it.worktree)) {
        meta.worktree = it.worktree;
        meta.worktreePath = path.join(cwd, '.claude', 'worktrees', it.worktree);
      }
      this.entries.set(meta.id, this.newEntry(meta));
      done.push(key);
    }
    for (const key of del) {
      const e = byKey.get(key);
      if (e && !e.proc) this.takeOff(e.meta.id);
      done.push(key);
    }
    if (done.length) this.changed();
    return done;
  }

  /** The files the chat with this conversation changed. */
  changedFilesOf(kind: AgentKind, conv: string): string[] {
    const e = [...this.entries.values()].find((x) => x.meta.managed && agentOf(x.meta) === kind && x.meta.claudeSessionId?.toLowerCase() === conv);
    return (e?.meta.changedFiles ?? []).map((f) => f.path);
  }

  /** Where chats worked on another computer: kept with the ones that came from there, or were last continued there. */
  setOrigins(peerId: string, computer: string, places: Record<string, ChatPlace>, got: Set<string>) {
    let any = false;
    for (const e of this.entries.values()) {
      const m = e.meta;
      if (!m.managed || !m.claudeSessionId || e.proc) continue;
      const key = `${agentOf(m)}:${m.claudeSessionId.toLowerCase()}`;
      const at = places[key];
      if (!at || !(got.has(key) || (!m.origin && m.syncedFrom === computer))) continue;
      m.origin = { computer, peerId, ...at };
      any = true;
    }
    if (any) this.changed();
  }

  setPlaced(id: string, mark: string) {
    const e = this.entries.get(id);
    if (!e) return;
    e.meta.placed = mark;
    this.changed();
  }

  /**
   * A closed chat goes on in another folder with its whole conversation: Claude Code looks for it by folder, so its file
   * moves along; Codex keeps it where it is. Terminal, files, Git and notes follow the chat's folder.
   */
  async moveTo(id: string, folder: string): Promise<string | undefined> {
    const e = this.entries.get(id);
    if (!e) throw new Error('That chat is not there any more.');
    const cwd = this.checkFolder(folder);
    const m = e.meta;
    if (samePath(m.cwd, cwd)) return undefined;
    if (e.proc) throw new Error('Close the chat first.');
    const agent = agentOf(m);
    const from = m.cwd;
    let moved: string | undefined;
    const file = agent === 'gemini' ? undefined : transcriptOf(agent, m.claudeSessionId);
    if (file && file.endsWith('.jsonl')) {
      const to = agent === 'claude' ? path.join(claudeProjectDir(cwd), path.basename(file)) : file;
      await moveConversation(file, to, from, cwd);
      // What Claude Code keeps next to it (long outputs, helpers).
      const extra = file.slice(0, -6);
      if (to !== file && fs.existsSync(extra) && !fs.existsSync(to.slice(0, -6))) fs.renameSync(extra, to.slice(0, -6));
      m.transcriptPath = to;
      moved = to;
    }
    m.cwd = cwd;
    m.gitBranch = undefined;
    this.changed();
    return moved;
  }

  /** Tells the agent of a chat that came from another computer where it is now. */
  private originPrompt(m: HubSession): string {
    const o = m.origin;
    if (!o) return '';
    const was = o.top && o.guessed ? o.top : o.cwd;
    const here = this.runDir(m);
    if (was === here) return '';
    const q = (p: string) => p.replace(/["`$\r\n]/g, '');
    const memory = agentOf(m) === 'claude' && o.guessed && m.transcriptPath ? ` Notes you kept before may be in ${q(path.join(claudeProjectDir(os.homedir()), 'memory'))}.` : '';
    return ` This conversation was continued on another computer: it runs on ${q(this.computer())} now. Its project folder here is ${q(here)}; on ${q(o.computer)} it was ${q(was)}. Use the folder here. Paths from ${q(o.computer)} that appear earlier in the conversation do not exist here: find the same file under the folder here.${memory}`;
  }
  computer: () => string = () => 'this computer';

  rename(id: string, name: string) {
    const e = this.entries.get(id);
    if (!e) return;
    e.meta.name = name.trim() || undefined;
    this.changed();
  }

  setGroup(ids: string[], group: string) {
    const g = group.trim().slice(0, 80) || undefined;
    let any = false;
    for (const id of ids) {
      const e = this.entries.get(id);
      if (!e || !e.meta.managed || e.meta.group === g) continue;
      e.meta.group = g;
      e.meta.groupAt = Date.now();
      any = true;
    }
    if (any) this.changed();
  }

  /**
   * Whether to offer it again after the app ends: running, still waiting to be reopened, or stopped only moments ago
   * without the user ending it (Windows ends the programs in the terminals first when it shuts down).
   */
  private wasRunning(e: Entry): boolean {
    if (e.proc || e.meta.openAtExit) return true;
    return !!e.endedAt && !e.userEnded && Date.now() - e.endedAt < JUST_ENDED_MS;
  }

  aliveCount(): number {
    return [...this.entries.values()].filter((e) => e.proc).length;
  }

  /** `remember`: the chats that were open are offered (or opened) again at the next start. */
  killAll(remember = true) {
    // Closing calls this twice (window close, then quit); only the first call knows what was open.
    const first = !this.closing;
    this.closing = true;
    for (const e of this.entries.values()) {
      if (first && e.meta.managed) e.meta.openAtExit = remember && this.wasRunning(e);
      try {
        e.proc?.kill();
      } catch {
        /* ignore */
      }
    }
    this.saveNow();
  }

  // ---------- reopening after a restart ----------

  restoreList(): string[] {
    return [...this.entries.values()].filter((e) => e.meta.managed && e.meta.openAtExit && !e.proc).map((e) => e.meta.id);
  }

  /**
   * Claude can have ended its turn while a command or an agent still ran in the background, to go on when that ends.
   * That work stopped with the app, so such a chat was cut off too.
   */
  private async findCutOff() {
    for (const id of this.restoreList()) {
      const e = this.entries.get(id);
      if (!e || e.meta.cutOff || agentOf(e.meta) !== 'claude') continue;
      const file = findTranscript(e.meta.claudeSessionId);
      if (file && (await hasOpenTasks(file))) {
        e.meta.cutOff = true;
        this.changed();
      }
    }
  }

  /** The chats of restoreList that were cut off in the middle of their work and go on by themselves. */
  async cutOffList(): Promise<string[]> {
    await this.cutOffKnown;
    return this.restoreList().filter((id) => this.goesOn(this.entries.get(id)!));
  }

  private goesOn(e: Entry): boolean {
    // A usage limit has its own way to go on, and a Cross-check is asked for again by the chat it checks.
    return !!e.meta.cutOff && !e.meta.limit && !e.meta.handedTo && !e.meta.reviewerOf && !e.meta.phoneMain && this.mayGoOn(e.meta.id);
  }

  /**
   * Tells a chat that was opened again to go on, once its agent is ready: after the question whether to trust the
   * folder, however long that stays open. Not when the user was first; messages lined up for it are sent before.
   */
  private async goOn(id: string, text = GO_ON) {
    const e = this.entries.get(id);
    const proc = e?.proc;
    if (!e || !proc) return;
    await this.cutOffKnown;
    // It starts with its first task again: nothing to go on with.
    if (!this.goesOn(e) || e.startPrompt) return;
    const said = () => (e.claudePrompts ?? 0) + (e.codexPrompts ?? 0) + (e.geminiPrompts ?? 0);
    let before = said();
    let lined = false;
    let seen = e.offset;
    let quietSince = Date.now();
    for (let tries = 0; tries < 3; ) {
      await new Promise((r) => setTimeout(r, 500));
      if (e.proc !== proc || e.agentEnded) return;
      if (said() !== before) {
        if (!lined) return;
        before = said();
      }
      lined = !!e.meta.queue?.length && !e.meta.queuePaused;
      if (e.offset !== seen) {
        seen = e.offset;
        quietSince = Date.now();
      }
      if (lined || e.trustWaiting || e.meta.status !== 'idle' || Date.now() - e.meta.statusSince < 2500 || Date.now() - quietSince < 1500) continue;
      if (!this.running(id) || this.hasDraft(id)) continue;
      if (await this.say(id, text)) return;
      tries++;
      await new Promise((r) => setTimeout(r, 20_000));
    }
  }

  /** A chat taken over from another computer runs here now; one that was in the middle of its work there goes on. */
  goOnFrom(id: string, from: string) {
    const e = this.entries.get(id);
    if (!e?.proc) return;
    e.meta.cutOff = true;
    void this.goOn(id, movedOn(from));
  }

  /** In the middle of something right now. */
  busyConversation(agent: AgentKind, conversationId: string): boolean {
    return [...this.entries.values()].some((e) => e.proc && agentOf(e.meta) === agent && e.meta.claudeSessionId.toLowerCase() === conversationId.toLowerCase() && !!e.meta.cutOff && !e.meta.limit);
  }

  /** Opens it again after another computer could not take it over. */
  reopenConversation(agent: AgentKind, conversationId: string, goOn: boolean) {
    const e = [...this.entries.values()].find((x) => x.meta.managed && agentOf(x.meta) === agent && x.meta.claudeSessionId.toLowerCase() === conversationId.toLowerCase());
    if (!e || e.proc) return;
    this.restart(e.meta.id, e.size?.cols ?? 120, e.size?.rows ?? 34);
    if (goOn) {
      e.meta.cutOff = true;
      void this.goOn(e.meta.id);
    }
  }

  /** `goOn`: chats that were cut off in the middle of their work are told to continue. */
  restoreAll(cols: number, rows: number, goOn = false): string[] {
    const failed: string[] = [];
    for (const id of this.restoreList()) {
      const e = this.entries.get(id);
      if (!e) continue;
      e.meta.openAtExit = false;
      try {
        this.restart(id, cols, rows);
        if (goOn) void this.goOn(id);
        else e.meta.cutOff = undefined;
      } catch (err) {
        failed.push(`${e.meta.name || e.meta.aiTitle || path.basename(e.meta.cwd)}: ${(err as Error).message}`);
      }
    }
    this.changed();
    return failed;
  }

  restoreDismiss() {
    for (const e of this.entries.values()) e.meta.openAtExit = false;
    this.changed();
  }

  // ---------- hooks ----------

  private rememberOriginal(e: Entry, file?: string) {
    if (!file) return;
    e.originals ??= new Map();
    if (e.originals.has(file)) return;
    try {
      const st = fs.statSync(file);
      e.originals.set(file, st.size <= 4 * 1024 * 1024 ? fs.readFileSync(file, 'utf8') : '');
    } catch {
      e.originals.set(file, null);
    }
  }

  private noteChanged(e: Entry, file?: string) {
    if (!file) return;
    const list = e.meta.changedFiles ?? [];
    const old = list.find((f) => samePath(f.path, file));
    const kind = old?.kind ?? (e.originals?.get(file) === null ? 'new' : 'edited');
    e.meta.changedFiles = [{ path: file, kind, at: Date.now() }, ...list.filter((f) => !samePath(f.path, file))].slice(0, 300);
    this.changed();
    this.emit('fileChanged', e.meta.id, file);
  }

  /** The file as it was before Claude changed it, if this run saw that. */
  originalOf(id: string, file: string): string | null | undefined {
    const m = this.entries.get(id)?.originals;
    if (!m) return undefined;
    for (const [k, v] of m) if (samePath(k, file)) return v;
    return undefined;
  }

  /** Whether a request really comes from this instance's terminal: it must carry the secret of its current run. */
  /** Stops what the agent is doing right now (Esc), only while it runs, so nothing reaches a shell. */
  interrupt(id: string): boolean {
    const e = this.entries.get(id);
    if (!e?.proc || !this.running(id)) return false;
    e.remoteScreen?.invalidate();
    e.proc.write('\x1b');
    return true;
  }

  /** A request to /team comes from the manager's own terminal. */
  teamTokenMatches(id: string, token: string): boolean {
    const t = this.entries.get(id)?.teamToken;
    if (!t || !token || token.length !== t.length) return false;
    return timingSafeEqual(Buffer.from(token), Buffer.from(t));
  }

  /** A request to /schedules comes from that instance's own terminal. */
  scheduleTokenMatches(id: string, token: string): boolean {
    const t = this.entries.get(id)?.scheduleToken;
    if (!t || !token || token.length !== t.length) return false;
    return timingSafeEqual(Buffer.from(token), Buffer.from(t));
  }

  /** A request to /review comes from that instance's own terminal. */
  reviewTokenMatches(id: string, token: string): boolean {
    const t = this.entries.get(id)?.reviewToken;
    if (!t || !token || token.length !== t.length) return false;
    return timingSafeEqual(Buffer.from(token), Buffer.from(t));
  }

  /** A request to /notes comes from that instance's own terminal. */
  notesTokenMatches(id: string, token: string): boolean {
    const t = this.entries.get(id)?.notesToken;
    if (!t || !token || token.length !== t.length) return false;
    return timingSafeEqual(Buffer.from(token), Buffer.from(t));
  }

  /** A request to /chats comes from that instance's own terminal. */
  chatsTokenMatches(id: string, token: string): boolean {
    const t = this.entries.get(id)?.chatsToken;
    if (!t || !token || token.length !== t.length) return false;
    return timingSafeEqual(Buffer.from(token), Buffer.from(t));
  }

  tokenMatches(id: string, token: string): boolean {
    const t = this.entries.get(id)?.token;
    if (!t || !token || token.length !== t.length) return false;
    return timingSafeEqual(Buffer.from(token), Buffer.from(t));
  }

  /** Hub id for an open-file request from a terminal; falls back to the selected instance. */
  has(id: string) {
    return this.entries.has(id);
  }

  /** The last answer in its conversation file, read now: the state kept here can be behind it. */
  async lastWritten(id: string): Promise<string | undefined> {
    const m = this.entries.get(id)?.meta;
    const file = m?.transcriptPath ?? (m?.claudeSessionId ? transcriptOf(agentOf(m), m.claudeSessionId) : undefined);
    if (!m || !file) return undefined;
    const info = await (agentOf(m) === 'gemini' ? readGeminiInfo(file) : agentOf(m) === 'codex' ? readCodexInfo(file) : readTranscriptInfo(file));
    return info?.lastAssistant;
  }

  folderOf(id: string): string | undefined {
    const m = this.entries.get(id)?.meta;
    return m ? this.runDir(m) : undefined;
  }

  handleHook(p: HookPayload, hubId: string) {
    // Only a real conversation id is kept; it ends up on a command line when the instance is resumed.
    const sid = typeof p.session_id === 'string' && UUID_RE.test(p.session_id) ? p.session_id : '';
    const hookAgent: AgentKind = p.agent === 'gemini' ? 'gemini' : 'claude';
    let e = hubId ? this.entries.get(hubId) : undefined;
    // An agent started by hand inside another agent's terminal (Claude Code in a Codex one, agy in a Claude one)
    // is a session of its own.
    if (e && agentOf(e.meta) !== hookAgent) e = undefined;
    let isNew = false;
    if (!e && sid) e = [...this.entries.values()].find((x) => agentOf(x.meta) === hookAgent && (x.meta.claudeSessionId === sid || x.meta.id === `ext-${sid}`));
    // agy may not pass iAgentHub's id on to its hooks: a Gemini chat started here moments ago in that folder, with no
    // conversation yet, is the one.
    if (!e && sid && hookAgent === 'gemini' && typeof p.cwd === 'string') {
      const here = [...this.entries.values()].filter((x) => x.proc && agentOf(x.meta) === 'gemini' && !x.meta.claudeSessionId && samePath(path.resolve(this.runDir(x.meta)), path.resolve(String(p.cwd))));
      if (here.length === 1) e = here[0];
    }
    if (!e) {
      if (!sid || p.hook_event_name === 'SessionEnd') return;
      const now = Date.now();
      const meta: HubSession = {
        id: `ext-${sid}`,
        agent: hookAgent,
        claudeSessionId: sid,
        cwd: typeof p.cwd === 'string' ? p.cwd : '',
        status: 'idle',
        statusSince: now,
        createdAt: now,
        updatedAt: now,
        managed: false,
        alive: true,
        ranThisRun: false,
      };
      e = this.newEntry(meta);
      this.entries.set(meta.id, e);
      isNew = true;
    }
    if (sid && e.meta.claudeSessionId !== sid) e.meta.claudeSessionId = sid;
    if (typeof p.transcript_path === 'string' && isTranscript(p.transcript_path, hookAgent)) e.meta.transcriptPath = p.transcript_path;
    if (hookAgent === 'gemini' && sid && e.meta.managed) rememberGeminiFolder(sid, this.runDir(e.meta));
    if (!e.meta.managed && typeof p.cwd === 'string' && p.cwd) e.meta.cwd = p.cwd;
    if (e.meta.managed && e.meta.worktree && typeof p.cwd === 'string' && p.cwd && p.cwd !== e.meta.worktreePath && p.cwd.includes(e.meta.worktree))
      e.meta.worktreePath = p.cwd;
    clearTimeout(e.startTimer);
    e.sawHook = true;
    e.trustWaiting = false;

    // Helpers the agent runs inside its own conversation: some events are only theirs.
    if (this.trackSubagent(e, p, hookAgent)) {
      this.changed();
      return;
    }
    const status = e.meta.status;
    const sub = p.agent_id ? 'Subagent: ' : '';
    switch (p.hook_event_name) {
      case 'SessionStart':
        if (status === 'starting') this.setStatus(e, 'idle');
        else this.changed();
        break;
      case 'GeminiInvocation': {
        // Before each call to the model; a new message from the user starts a turn.
        const input = typeof p.prompt === 'string' ? p.prompt : '';
        const fresh = !!input && (input !== e.geminiInput || (status !== 'working' && Number(p.invocation ?? 0) <= 1));
        e.geminiTool = undefined;
        e.geminiAsk = false;
        e.geminiStop = undefined;
        if (fresh) {
          e.geminiTurnAt = Date.now();
          e.geminiInput = input;
          e.geminiPrompts = (e.geminiPrompts ?? 0) + 1;
          this.sent(e);
          e.startPrompt = undefined;
          const prompt = geminiPersonText(input).trim();
          if (e.meta.managed) this.undo?.begin(e.meta.id, prompt);
          const extra: Partial<HubSession> = { activity: 'Thinking…', waitingReason: undefined };
          if (prompt) {
            extra.lastPrompt = prompt;
            if (!e.meta.firstPrompt) extra.firstPrompt = prompt;
          }
          this.setStatus(e, 'working', extra);
          void this.refresh(e, false);
        } else if (status !== 'working') this.setStatus(e, 'working', { activity: e.meta.activity ?? 'Thinking…', waitingReason: undefined });
        break;
      }
      case 'UserPromptSubmit': {
        const prompt = typeof p.prompt === 'string' ? p.prompt.trim() : '';
        e.claudePrompts = (e.claudePrompts ?? 0) + 1;
        this.sent(e);
        e.startPrompt = undefined;
        // An agent started again by hand in that terminal does not clear agentEnded: it would not say when it ends.
        // Only a start from iAgentHub does.
        if (e.meta.managed) this.undo?.begin(e.meta.id, prompt);
        const extra: Partial<HubSession> = { activity: 'Thinking…', waitingReason: undefined };
        if (prompt) {
          extra.lastPrompt = prompt;
          if (!e.meta.firstPrompt) extra.firstPrompt = prompt;
        }
        if (typeof p.session_title === 'string' && p.session_title) extra.aiTitle = p.session_title;
        this.setStatus(e, 'working', extra);
        void this.refresh(e, false);
        break;
      }
      case 'PreToolUse': {
        const tool = String(p.tool_name ?? '');
        if (!p.agent_id && tool === 'AskUserQuestion') this.setStatus(e, 'waiting', { waitingReason: 'Asking you a question' });
        else if (!p.agent_id && tool === 'ExitPlanMode') this.setStatus(e, 'waiting', { waitingReason: 'The plan is ready for your approval' });
        else this.setStatus(e, 'working', { activity: sub + describeTool(tool, p.tool_input), waitingReason: undefined });
        if (hookAgent === 'gemini' && !p.agent_id) {
          // agy may ask about it on screen; no hook says so (see geminiMaybeAsks).
          const call = { text: describeTool(tool, p.tool_input), at: Date.now() };
          e.geminiTool = call;
          e.geminiStop = undefined;
          const entry = e;
          clearTimeout(e.geminiAskTimer);
          e.geminiAskTimer = setTimeout(() => entry.geminiTool === call && this.geminiMaybeAsks(entry), 2500);
        }
        if (EDIT_TOOLS.has(tool)) {
          const f = localToolFile(p, e);
          this.rememberOriginal(e, f);
          if (f && e.meta.managed) this.undo?.before(e.meta.id, f);
        }
        break;
      }
      case 'PostToolUse':
        if (hookAgent === 'gemini') {
          e.geminiTool = undefined;
          e.geminiAsk = false;
          clearTimeout(e.geminiAskTimer);
          if (status === 'waiting') this.setStatus(e, 'working', { waitingReason: undefined });
        }
        if (EDIT_TOOLS.has(String(p.tool_name ?? ''))) {
          const f = localToolFile(p, e);
          this.noteChanged(e, f);
          if (f && e.meta.managed) this.undo?.after(e.meta.id, f);
        }
        if (status !== 'working' && status !== 'ended') this.setStatus(e, 'working', { waitingReason: undefined, activity: e.meta.activity ?? 'Thinking…' });
        break;
      case 'PermissionRequest':
        this.setStatus(e, 'waiting', { waitingReason: `Needs permission: ${describeTool(String(p.tool_name ?? ''), p.tool_input)}` });
        break;
      case 'Notification': {
        const type = String(p.notification_type ?? '');
        const msg = String(p.message ?? '');
        if (type === 'permission_prompt' || (!type && /permission/i.test(msg))) {
          if (status !== 'waiting') this.setStatus(e, 'waiting', { waitingReason: msg || 'Needs permission' });
        } else if (type === 'elicitation_dialog') {
          this.setStatus(e, 'waiting', { waitingReason: msg || 'Waiting for your input' });
        } else if (type === 'idle_prompt' || /waiting for your input/i.test(msg)) {
          if (status === 'working' || status === 'starting') this.setStatus(e, 'idle', { activity: undefined });
        }
        break;
      }
      case 'Stop': {
        e.geminiTool = undefined;
        e.geminiAsk = false;
        clearTimeout(e.geminiAskTimer);
        // agy goes on by itself (a step it runs without the user): still working.
        if (p.gemini_more) {
          this.changed();
          break;
        }
        // Its turn is over, so the helpers it waited for are too (ones in the background go on).
        for (const x of e.meta.subagents ?? []) if (x.status === 'running' && !x.background) this.finishSubagent(x, 'done');
        if (hookAgent === 'gemini' && !p.last_assistant_message) {
          void this.geminiDone(e);
          break;
        }
        const last = typeof p.last_assistant_message === 'string' && p.last_assistant_message.trim() ? p.last_assistant_message.trim() : e.meta.lastAssistant;
        this.chatResult(e, 'done');
        this.setStatus(e, 'idle', { activity: undefined, waitingReason: undefined, lastAssistant: last });
        void this.refresh(e, true);
        break;
      }
      case 'StopFailure': {
        this.endSubagents(e);
        e.geminiStop = undefined;
        const why = String(p.error ?? p.message ?? p.reason ?? '').trim();
        this.setStatus(e, 'error', { activity: undefined, waitingReason: why ? `Error: ${why}` : 'Stopped because of an error' });
        break;
      }
      case 'SessionEnd':
        e.geminiStop = undefined;
        if (p.reason === 'clear') {
          this.setStatus(e, 'idle', { activity: undefined, waitingReason: undefined, aiTitle: undefined, firstPrompt: undefined, lastPrompt: undefined, summary: undefined, lastAssistant: undefined });
        } else {
          this.setStatus(e, 'ended', { activity: undefined, waitingReason: undefined, ...(e.meta.managed ? {} : { alive: false }) });
        }
        break;
      default:
        this.changed();
    }
    if (isNew) void this.refresh(e, true);
    else if (Date.now() - e.lastRefresh > 15_000) void this.refresh(e, false);
  }

  /**
   * Sub-agents: Claude's (the Agent tool, SubagentStart and SubagentStop, and events with an agent_id) and Gemini's helper
   * conversations (events of another conversation under the same root). They are no chats of their own: the list shows
   * them under the chat that started them. Returns true when the event is only about a helper.
   */
  private trackSubagent(e: Entry, p: HookPayload, agent: AgentKind): boolean {
    const ev = String(p.hook_event_name ?? '');
    const aid = typeof p.agent_id === 'string' ? p.agent_id : '';
    const tool = String(p.tool_name ?? '');
    const callId = typeof p.tool_use_id === 'string' ? p.tool_use_id : '';
    const input = (p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {}) as Record<string, unknown>;
    const text = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : undefined);
    const byAgent = (id: string) => e.meta.subagents?.find((x) => x.agentId === id);
    const add = (x: SubAgentInfo) => {
      const l = (e.meta.subagents ??= []);
      // A new round once all earlier ones are done: those make room.
      if (!l.some((y) => y.status === 'running')) l.length = 0;
      l.push(x);
      if (l.length > 24) l.splice(0, l.length - 24);
      return x;
    };
    const ensure = (kind?: string) => byAgent(aid) ?? add({ id: aid, agentId: aid, kind, status: 'running', startedAt: Date.now() });
    const isAgentTool = tool === 'Agent' || tool === 'Task';

    if (agent === 'gemini') {
      if (!aid) return false;
      switch (ev) {
        case 'GeminiInvocation': {
          const ask = geminiPersonText(typeof p.prompt === 'string' ? p.prompt : '').trim();
          const x = byAgent(aid) ?? add({ id: aid, agentId: aid, kind: 'Helper', task: ask.split('\n')[0].slice(0, 200) || undefined, prompt: ask.slice(0, 1500) || undefined, status: 'running', startedAt: Date.now() });
          if (x.status !== 'running') Object.assign(x, { status: 'running', endedAt: undefined });
          return true;
        }
        case 'PreToolUse': {
          const x = ensure('Helper');
          x.activity = describeTool(tool, p.tool_input);
          x.steps = (x.steps ?? 0) + 1;
          return false;
        }
        case 'Stop':
        case 'StopFailure': {
          const x = byAgent(aid);
          if (x) {
            this.finishSubagent(x, ev === 'Stop' ? 'done' : 'stopped');
            const f = findGeminiTranscript(aid);
            const said = f ? geminiTurns(f, 256 * 1024).filter((t) => t.who === 'gemini').pop()?.text : undefined;
            if (said) x.result = said.slice(0, 1500);
          }
          return true;
        }
        case 'PostToolUse':
          return false;
        default:
          return true;
      }
    }

    if (agent !== 'claude') return false;
    switch (ev) {
      case 'PreToolUse':
        if (!aid && isAgentTool) {
          add({
            id: callId || randomUUID(),
            callId: callId || undefined,
            kind: text(input.subagent_type, 60) ?? 'general-purpose',
            task: text(input.description, 200),
            prompt: text(input.prompt, 1500),
            status: 'running',
            startedAt: Date.now(),
            background: input.run_in_background === true || undefined,
          });
        } else if (aid) {
          const x = ensure(text(p.agent_type, 60));
          x.activity = describeTool(tool, p.tool_input);
          x.steps = (x.steps ?? 0) + 1;
        }
        return false;
      case 'PostToolUse':
        if (!aid && isAgentTool && callId) {
          const x = e.meta.subagents?.find((y) => y.callId === callId);
          if (x && !x.background) this.finishSubagent(x, 'done', responseText(p.tool_response));
        }
        return false;
      case 'SubagentStart': {
        if (!aid) return true;
        const type = text(p.agent_type, 60);
        const waiting = (e.meta.subagents ?? []).filter((y) => !y.agentId && y.status === 'running');
        const x = byAgent(aid) ?? waiting.find((y) => !type || y.kind === type) ?? waiting[0];
        if (x) x.agentId = aid;
        else add({ id: aid, agentId: aid, kind: type, status: 'running', startedAt: Date.now() });
        return true;
      }
      case 'SubagentStop': {
        const x = aid ? byAgent(aid) : undefined;
        if (!x) return true;
        this.finishSubagent(x, 'done', text(p.last_assistant_message, 1500));
        const file = text(p.agent_transcript_path, 2000);
        if (!x.result && file)
          void readTranscriptInfo(file, { tail: 256 * 1024 })
            .then((i) => {
              if (i?.lastAssistant && !x.result) {
                x.result = i.lastAssistant.slice(0, 1500);
                this.changed();
              }
            })
            .catch(() => {});
        return true;
      }
      default:
        // Anything else a helper says (its own permission questions still count for the chat).
        return !!aid && ev !== 'PermissionRequest' && ev !== 'Notification' && ev !== 'PostToolUse';
    }
  }

  private finishSubagent(x: SubAgentInfo, status: 'done' | 'stopped', result?: string) {
    if (x.status !== 'running') return;
    x.status = status;
    x.endedAt = Date.now();
    x.activity = undefined;
    if (result) x.result = result.slice(0, 1500);
  }

  /** The chat ended or failed: its helpers did too. */
  private endSubagents(e: Entry) {
    for (const x of e.meta.subagents ?? []) this.finishSubagent(x, 'stopped');
  }

  /** Pulls title and summary from the transcript file. */
  private async refresh(e: Entry, force: boolean) {
    const now = Date.now();
    if (!force && now - e.lastRefresh < 3000) {
      if (!e.refreshTimer) e.refreshTimer = setTimeout(() => {
        e.refreshTimer = undefined;
        void this.refresh(e, true);
      }, 3000);
      return;
    }
    e.lastRefresh = now;
    if (agentOf(e.meta) === 'gemini') {
      const gf = e.meta.transcriptPath ?? (e.meta.claudeSessionId ? findGeminiTranscript(e.meta.claudeSessionId) : undefined);
      if (!gf) return;
      e.meta.transcriptPath = gf;
      const gi = await readGeminiInfo(gf);
      if (!gi || !this.entries.has(e.meta.id)) return;
      const m = e.meta;
      if (gi.title) m.aiTitle = gi.title;
      if (!m.firstPrompt && gi.firstPrompt) m.firstPrompt = gi.firstPrompt;
      if (gi.lastPrompt) m.lastPrompt = gi.lastPrompt;
      if (gi.lastAssistant && (m.status !== 'working' || !m.lastAssistant)) m.lastAssistant = gi.lastAssistant;
      this.changed();
      return;
    }
    if (agentOf(e.meta) === 'codex') {
      const cf = e.meta.transcriptPath ?? (e.meta.claudeSessionId ? findCodexRollout(e.meta.claudeSessionId) : undefined);
      if (!cf) return;
      e.meta.transcriptPath = cf;
      const ci = await readCodexInfo(cf);
      if (!ci || !this.entries.has(e.meta.id)) return;
      const m = e.meta;
      if (ci.title) m.aiTitle = ci.title;
      if (!m.firstPrompt && ci.firstPrompt) m.firstPrompt = ci.firstPrompt;
      if (ci.lastPrompt) m.lastPrompt = ci.lastPrompt;
      if (ci.lastAssistant && (m.status !== 'working' || !m.lastAssistant)) m.lastAssistant = ci.lastAssistant;
      this.changed();
      return;
    }
    const file = e.meta.transcriptPath ?? findTranscript(e.meta.claudeSessionId);
    if (!file) return;
    e.meta.transcriptPath = file;
    const info = await readTranscriptInfo(file);
    if (!info || !this.entries.has(e.meta.id)) return;
    const m = e.meta;
    if (info.customTitle) m.aiTitle = info.customTitle;
    else if (info.aiTitle) m.aiTitle = info.aiTitle;
    if (info.summary) m.summary = info.summary;
    if (info.gitBranch) m.gitBranch = info.gitBranch;
    if (!m.firstPrompt && info.firstPrompt) m.firstPrompt = info.firstPrompt;
    if (!m.lastPrompt && info.lastPrompt) m.lastPrompt = info.lastPrompt;
    if (info.lastAssistant && (m.status !== 'working' || !m.lastAssistant)) m.lastAssistant = info.lastAssistant;
    if (!m.cwd && info.cwd) m.cwd = info.cwd;
    if (!e.usage || e.usage.file !== file) {
      e.usage = new UsageTracker(file);
      e.usage.size = e.window ?? 0;
    }
    if (await e.usage.update()) m.usage = { ...e.usage.info };
    this.changed();
  }

  private pruneExternal() {
    const now = Date.now();
    let removed = false;
    for (const [id, e] of this.entries) {
      if (e.meta.managed) continue;
      const age = now - e.meta.updatedAt;
      if ((e.meta.status === 'ended' && age > 30 * 60_000) || age > 12 * 3600_000) {
        this.takeOff(id);
        removed = true;
      }
    }
    if (removed) this.changed();
  }
}
