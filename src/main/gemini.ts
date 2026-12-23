import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { shell } from 'electron';
import type { CodexState, HistoryItem, SearchHit, UsageWindow } from '../shared/types';
import type { HookPayload } from './hookServer';

/**
 * Gemini runs in Google's Antigravity CLI ("agy"). Its files live in ~/.gemini: the CLI's own folder
 * (antigravity-cli: settings, conversations in brain/<id>), and config (hooks.json, mcp_config.json) that the
 * Antigravity tools share. iAgentHub reads the conversations, and adds its own entry to hooks.json, under its own
 * name, next to whatever is there. It never reads or changes the sign-in, which agy keeps in the system's keyring.
 * IAGENTHUB_GEMINI_HOME moves the folder for a test copy of iAgentHub; agy itself has no such setting.
 */
export const GEMINI_HOME = process.env.IAGENTHUB_GEMINI_HOME || path.join(os.homedir(), '.gemini');
export const GEMINI_CLI_DIR = path.join(GEMINI_HOME, 'antigravity-cli');
const BRAIN = path.join(GEMINI_CLI_DIR, 'brain');
export const GEMINI_HOOKS_FILE = path.join(GEMINI_HOME, 'config', 'hooks.json');
const HISTORY_INDEX = path.join(GEMINI_CLI_DIR, 'history.jsonl');
const LAST_CONVERSATIONS = path.join(GEMINI_CLI_DIR, 'cache', 'last_conversations.json');
const isWin = process.platform === 'win32';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const MAX_LINE = 4 * 1024 * 1024;

// ---------- the program ----------

/** Where agy's installer puts it: %LOCALAPPDATA%\agy\bin on Windows, ~/.local/bin elsewhere. */
export function geminiDirs(): string[] {
  const home = os.homedir();
  if (isWin) return [path.join(process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'agy', 'bin')];
  return [path.join(home, '.local', 'bin')];
}

/** The agy program, or null when it is not installed. */
export function geminiCommand(): { file: string; shell: boolean } | null {
  const dirs = [...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean), ...geminiDirs()];
  for (const dir of dirs) {
    for (const name of isWin ? ['agy.exe', 'agy.cmd'] : ['agy']) {
      const f = path.join(dir, name);
      try {
        fs.lstatSync(f);
        return { file: f, shell: isWin && name.endsWith('.cmd') };
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

export function runGemini(args: string[], timeout = 20_000): Promise<{ code: number; out: string }> {
  const c = geminiCommand();
  if (!c) return Promise.resolve({ code: -1, out: '' });
  return new Promise((resolve) => {
    const p = execFile(c.file, args, { windowsHide: true, timeout, shell: c.shell, env: { ...process.env, NO_COLOR: '1' } }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0;
      resolve({ code, out: `${stdout}\n${stderr}`.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim() });
    });
    // agy waits for input on stdin when it has some; it gets none.
    p.stdin?.end();
  });
}

/** Installed, and signed in as agy itself says ("agy login --status" ends with 0 when it is). */
export async function geminiState(): Promise<CodexState> {
  const c = geminiCommand();
  if (!c) return { installed: false, canInstall: true, loggedIn: null };
  let v = await runGemini(['--version'], 15_000);
  if (v.code !== 0) v = await runGemini(['version'], 15_000);
  const version = v.code === 0 ? v.out.split('\n')[0].replace(/^(agy|antigravity(-cli)?)\s*(version\s*)?/i, '').trim() : undefined;
  const st = await runGemini(['login', '--status'], 20_000);
  const line = st.out.split('\n').map((l) => l.trim()).filter(Boolean).pop();
  if (st.code === 0) return { installed: true, version, canInstall: true, loggedIn: true, how: line || 'Signed in with Google.' };
  if (st.code === 1) return { installed: true, version, canInstall: true, loggedIn: false, how: line };
  return { installed: true, version, canInstall: true, loggedIn: null, how: line };
}

/**
 * Sign-in with a Google account through the browser. agy keeps the sign-in in the system's keyring. After the browser it
 * asks which plan of that account to use ("Select a plan … Enter plan number"): one plan is taken, several are asked.
 */
export function geminiLogin(log: (l: string) => void, choosePlan?: (plans: string[]) => Promise<number | null>): Promise<CodexState> {
  const c = geminiCommand();
  if (!c) return Promise.reject(new Error('Install the Antigravity CLI first.'));
  return new Promise((resolve, reject) => {
    log('> agy login');
    const p = spawn(c.file, ['login'], { windowsHide: true, shell: c.shell, env: { ...process.env, NO_COLOR: '1' } });
    let opened = false;
    let asked = false;
    let all = '';
    const onData = (b: Buffer) => {
      const s = b.toString('utf8').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
      all += s;
      for (const l of s.split(/\r?\n/)) if (l.trim()) log(l.trim());
      // agy opens the browser itself; if it can not, the address it prints is opened.
      // agy opens the browser itself and prints the address too; it is opened here only when agy says it could not.
      const url = /(https:\/\/accounts\.google\.com\/\S+|https:\/\/\S*antigravity\.google\/\S+)/.exec(all)?.[1];
      if (url && !opened && /(could not|couldn't|unable to|failed to) open/i.test(all)) {
        opened = true;
        void shell.openExternal(url);
      }
      if (!asked && /Enter plan number|Select a plan/i.test(all) && /Enter plan number[^\n]*:/i.test(all)) {
        asked = true;
        const block = all.slice(Math.max(0, all.search(/Select a plan/i)));
        const plans = [...block.matchAll(/^\s*(\d+)[.)]\s+(.+?)\s*$/gm)].map((m) => m[2]);
        const pick = plans.length <= 1 ? Promise.resolve(1) : choosePlan ? choosePlan(plans) : Promise.resolve(1);
        void pick
          .catch(() => null)
          .then((n) => {
            if (p.exitCode !== null) return;
            if (n && n >= 1) {
              log(`Plan: ${plans[n - 1] ?? n}`);
              p.stdin?.write(`${n}\n`);
            } else {
              log('Sign-in cancelled.');
              p.stdin?.write('q\n');
            }
          });
      }
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('error', reject);
    const timer = setTimeout(() => p.kill(), 10 * 60_000);
    p.on('close', async (code) => {
      clearTimeout(timer);
      const st = await geminiState();
      if (code !== 0 && !st.loggedIn)
        return reject(new Error('Google sign-in did not finish. Try again, or open a terminal and run: agy login'));
      resolve(st);
    });
  });
}

// ---------- hooks ----------

/** iAgentHub's entry in hooks.json; agy runs the command and passes what happened on stdin. */
const HOOK_NAME = 'iagenthub';

/**
 * curl sends what agy passes on stdin to iAgentHub and prints iAgentHub's answer, which agy reads (a decision for
 * PreToolUse). agy runs it with cmd.exe on Windows and sh elsewhere. Outside iAgentHub, or when it is closed, it
 * fails at once and agy goes on as if there were no hook.
 */
function hookCommand(port: number): string {
  return isWin
    ? `curl.exe -s --max-time 8 -X POST http://127.0.0.1:${port}/hook/gemini -H "Content-Type: application/json" -H "X-iAgentHub-Id: %IAGENTHUB_ID%" --data-binary @-`
    : `curl -s --max-time 8 -X POST http://127.0.0.1:${port}/hook/gemini -H "Content-Type: application/json" -H "X-iAgentHub-Id: $IAGENTHUB_ID" --data-binary @-`;
}

function ourHooks(port: number) {
  const h = [{ type: 'command', command: hookCommand(port), timeout: 10 }];
  return {
    SessionStart: h,
    PreInvocation: h,
    PreToolUse: [{ matcher: '*', hooks: h }],
    PostToolUse: [{ matcher: '*', hooks: h }],
    Stop: h,
  };
}

function readHooks(): { all: Record<string, unknown>; existed: boolean } {
  if (!fs.existsSync(GEMINI_HOOKS_FILE)) return { all: {}, existed: false };
  const raw = fs.readFileSync(GEMINI_HOOKS_FILE, 'utf8').replace(/^\uFEFF/, '');
  if (!raw.trim()) return { all: {}, existed: true };
  const j = JSON.parse(raw) as unknown;
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('hooks.json is not an object.');
  return { all: j as Record<string, unknown>, existed: true };
}

export function geminiHooksState(port: number): { installed: boolean; error?: string } {
  try {
    const { all } = readHooks();
    return { installed: JSON.stringify(all[HOOK_NAME]) === JSON.stringify(ourHooks(port)) };
  } catch (e) {
    return { installed: false, error: `Can't read ${GEMINI_HOOKS_FILE}: ${(e as Error).message}` };
  }
}

/** Adds or updates iAgentHub's own entry; the other entries stay as they are. */
export function installGeminiHooks(port: number) {
  const { all, existed } = readHooks();
  const backup = `${GEMINI_HOOKS_FILE}.before-iagenthub`;
  if (existed && !fs.existsSync(backup)) fs.copyFileSync(GEMINI_HOOKS_FILE, backup);
  all[HOOK_NAME] = ourHooks(port);
  fs.mkdirSync(path.dirname(GEMINI_HOOKS_FILE), { recursive: true });
  const tmp = `${GEMINI_HOOKS_FILE}.iagenthub.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, GEMINI_HOOKS_FILE);
}

export function uninstallGeminiHooks() {
  const { all, existed } = readHooks();
  if (!existed || !(HOOK_NAME in all)) return;
  delete all[HOOK_NAME];
  fs.writeFileSync(GEMINI_HOOKS_FILE, JSON.stringify(all, null, 2) + '\n', 'utf8');
}

/** agy's tool names, as the tools iAgentHub's rules know them (Claude Code's names). */
const SHELL_TOOLS = /^(run_command|run_shell_command|shell|execute_command|run_terminal_command)$/i;
const WRITE_TOOLS = /^(write_file|write_to_file|create_file)$/i;
const EDIT_TOOLS = /^(edit_file|replace_file_content|multi_replace_file_content|replace|apply_patch|str_replace)$/i;
const READ_TOOLS = /^(read_file|view_file|view_file_outline|view_code_item|read_many_files)$/i;
const FIND_TOOLS = /^(grep_search|search|find_by_name|list_dir|glob)$/i;

/** Arguments that name the file (or files) a tool uses. */
const PATH_KEYS = /^(TargetFile|AbsolutePath|FilePath|File|file_path|filePath|path|Path|SearchPath|DirectoryPath|paths|Paths|files|Files|file_paths|filePaths|AbsolutePaths|TargetFiles)$/;
/** Arguments that name a folder: where a search looks, or what a relative file is relative to. Never a file by itself. */
const DIR_KEYS = /^(dir_path|dirPath|DirPath|directory|Directory|dir|Dir|folder|Folder|root|Root|cwd|Cwd)$/;
/** Files or patterns a tool takes in addition (a read of several files, the filter of a search). */
const INCLUDE_KEYS = /^(include|Include|includes|Includes)$/;
/** Arguments of a search that are not where it looks. */
const SEARCH_TEXT_KEYS = /^(Query|query|Pattern|pattern|Flags|flags|CaseSensitive|case_sensitive|caseSensitive|MatchPerLine|IsRegex|is_regex|MaxResults|max_results|Type|type|Extensions|extensions|Excludes|excludes|exclude)$/;

/** Every path in a tool's arguments, also in lists and in the objects of a list (one edit per file). */
function allPaths(o: Record<string, unknown>, keys = PATH_KEYS, depth = 0): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(o)) {
    if (keys.test(k)) {
      if (typeof v === 'string' && v) out.push(v);
      else if (Array.isArray(v)) for (const x of v) if (typeof x === 'string' && x) out.push(x);
    }
    if (depth < 2 && v && typeof v === 'object')
      for (const x of Array.isArray(v) ? v : [v]) if (x && typeof x === 'object' && !Array.isArray(x)) out.push(...allPaths(x as Record<string, unknown>, keys, depth + 1));
  }
  return [...new Set(out)];
}

function firstString(o: Record<string, unknown>, keys: RegExp): string | undefined {
  for (const [k, v] of Object.entries(o)) if (keys.test(k) && typeof v === 'string' && v) return v;
  return undefined;
}

/**
 * What agy passes to a hook, in the form Claude Code's hooks have, so status, files, Server access, email and
 * Cross-check work the same way. The original names stay in gemini_*.
 */
export function fromGeminiHook(raw: Record<string, unknown>): HookPayload {
  const conv = typeof raw.conversationId === 'string' ? raw.conversationId : '';
  const root = typeof raw.rootConversationId === 'string' ? raw.rootConversationId : '';
  const event = String(raw.hookEventName ?? raw.hook_event_name ?? '');
  const ws = Array.isArray(raw.workspacePaths) ? raw.workspacePaths.find((x): x is string => typeof x === 'string') : undefined;
  const p: HookPayload = {
    agent: 'gemini',
    session_id: root && root !== conv ? root : conv,
    transcript_path: typeof raw.transcriptPath === 'string' ? raw.transcriptPath : undefined,
    cwd: typeof raw.cwd === 'string' && raw.cwd ? raw.cwd : ws,
    model: typeof raw.modelName === 'string' ? raw.modelName : undefined,
  };
  // A helper conversation agy started itself.
  if (root && conv && root !== conv) p.agent_id = conv;
  const call = (raw.toolCall ?? {}) as { name?: unknown; args?: unknown };
  const name = String(call.name ?? '');
  const args = (call.args && typeof call.args === 'object' ? call.args : {}) as Record<string, unknown>;
  // All of them, so the guard sees each file the tool would use; more is in "paths". A search also counts every other
  // argument that looks like a path, under a name iAgentHub does not know.
  // ~ is the home folder; ~name (another user's) iAgentHub can not resolve, so the guard asks.
  const home = (x: string) => (/^~(?=$|[\\/])/.test(x) ? os.homedir() + x.slice(1) : x);
  const named = allPaths(args).map(home);
  const allDirs = allPaths(args, DIR_KEYS).map(home);
  const dirs = allDirs.filter((d) => !named.includes(d));
  const includes = allPaths(args, INCLUDE_KEYS).map(home).filter((f) => !named.includes(f) && !dirs.includes(f));
  const find = FIND_TOOLS.test(name);
  const relative = (f: string) => !path.isAbsolute(f) && !/^~/.test(f);
  // A relative file or include under a folder argument of the tool is checked where it is in that folder too.
  // A relative folder is relative to the chat's folder.
  const base = p.cwd || '';
  const under = allDirs.flatMap((d) => [...named, ...includes].filter(relative).map((f) => path.resolve(base, d, f)));
  // A search: any other argument that looks like a path, under a name iAgentHub does not know, may be where it looks.
  const unknown = find
    ? Object.entries(args).flatMap(([k, v]) => !PATH_KEYS.test(k) && !DIR_KEYS.test(k) && !INCLUDE_KEYS.test(k) && !SEARCH_TEXT_KEYS.test(k) && typeof v === 'string' && /[\\/]|^~|^[A-Za-z]:/.test(v) ? [home(v)] : [])
    : [];
  const otherHome = [...named, ...allDirs, ...includes, ...unknown].some((x) => /^~[^\\/]/.test(x));
  // A search's include entries are also where they are in every folder it searches (or the chat's folder).
  const roots = find ? [...named, ...dirs, ...unknown].concat(named.length || dirs.length || unknown.length ? [] : [base]).filter(Boolean) : [];
  const inRoot = roots.flatMap((r) => includes.filter(relative).map((f) => path.resolve(base, r, f)));
  // Where it looks is checked as well, and every include entry, after the search folder.
  const files = [...new Set([...named, ...(find ? dirs : []), ...unknown, ...includes, ...under, ...inRoot])];
  // Where a search looks is only a named path or folder, never an include filter: without one it is the chat's folder.
  const file = find ? named[0] ?? dirs[0] ?? unknown[0] : files[0];
  const more = files.length > 1 || (files.length > 0 && files[0] !== file) ? { paths: files } : {};
  // A file tool without a file argument, or with a relative file under a folder of its own: iAgentHub can not tell
  // which file it is, so the guard asks.
  // A read that takes files by include patterns: which files they match is not known before, so it asks too.
  const unclear = !named.length || (includes.length > 0 && !find) || (allDirs.length > 0 && named.some(relative));
  switch (event) {
    case 'SessionStart':
      p.hook_event_name = 'SessionStart';
      break;
    case 'PreInvocation':
      p.hook_event_name = 'GeminiInvocation';
      p.prompt = typeof raw.lastUserInput === 'string' ? raw.lastUserInput : undefined;
      p.invocation = typeof raw.invocationNum === 'number' ? raw.invocationNum : undefined;
      break;
    case 'PreToolUse':
    case 'PostToolUse': {
      p.hook_event_name = event;
      p.gemini_tool = name;
      if (SHELL_TOOLS.test(name)) {
        p.tool_name = isWin ? 'PowerShell' : 'Bash';
        p.tool_input = { command: firstString(args, /^(CommandLine|command|Command|cmd)$/) ?? '', cwd: firstString(args, /^(Cwd|cwd|directory)$/) };
      } else if (WRITE_TOOLS.test(name)) {
        p.tool_name = 'Write';
        p.tool_input = { file_path: file, ...more };
      } else if (EDIT_TOOLS.test(name)) {
        p.tool_name = 'Edit';
        p.tool_input = { file_path: file, ...more };
      } else if (READ_TOOLS.test(name)) {
        p.tool_name = 'Read';
        p.tool_input = { file_path: file, ...more };
      } else if (FIND_TOOLS.test(name)) {
        p.tool_name = 'Grep';
        p.tool_input = { path: file, ...more, pattern: firstString(args, /^(Query|query|Pattern|pattern)$/) };
      } else {
        // MCP tools come as mcp_<server>_<tool>; Claude Code's form is mcp__<server>__<tool>.
        p.tool_name = name;
        p.tool_input = args;
      }
      // A file tool whose file iAgentHub can not see: the guard asks the user.
      if (otherHome || (unclear && (WRITE_TOOLS.test(name) || EDIT_TOOLS.test(name) || READ_TOOLS.test(name)))) p.gemini_nopath = true;
      if (event === 'PostToolUse' && raw.error) p.tool_error = String(raw.error).slice(0, 500);
      break;
    }
    case 'Stop': {
      const why = String(raw.terminationReason ?? '');
      if (why === 'ERROR' || (raw.error && why !== 'USER_CANCELED')) {
        p.hook_event_name = 'StopFailure';
        p.error = String(raw.error ?? 'Gemini stopped because of an error').slice(0, 500);
      } else {
        p.hook_event_name = 'Stop';
        p.gemini_stop = why;
        // Still going on by itself (a follow-up step agy runs without the user).
        if (raw.continuationActive === true || raw.fullyIdle === false) p.gemini_more = true;
      }
      break;
    }
    default:
      p.hook_event_name = event || 'Unknown';
  }
  return p;
}

/** iAgentHub's answer to a PreToolUse hook, in agy's form. */
export function geminiDecision(g: { decision: 'deny' | 'ask'; reason: string } | null): string {
  return g ? JSON.stringify({ decision: g.decision, reason: g.reason }) : '{}';
}

// ---------- instructions ----------

/** Comes first in the first message of a Gemini chat iAgentHub starts; agy has no setting for extra instructions. */
export const GEMINI_INTRO = 'From iAgentHub, before the user\'s first message (instructions for this whole chat):';
const TASK_HEAD = "\n---\nThe user's task:\n";
const NO_TASK = '\n---\nThere is no task yet. Reply only "Ready." and wait for the user.';

/** The first message: iAgentHub's instructions, with their mark, then the task (or none). */
export function geminiFirstMessage(instructions: string, mark: string, task?: string): string {
  return `${GEMINI_INTRO}\n\n${instructions}\n\n${mark}${task ? TASK_HEAD + task : NO_TASK}`;
}

/** The user's own words in a message: iAgentHub's instructions and agy's own wrappers left out. */
export function geminiPersonText(t: string): string {
  let s = t;
  const req = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i.exec(s);
  if (req) s = req[1];
  s = s.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '').trim();
  if (s.startsWith(GEMINI_INTRO)) {
    const i = s.indexOf(TASK_HEAD);
    return i >= 0 ? s.slice(i + TASK_HEAD.length).trim() : '';
  }
  if (s.startsWith('From iAgentHub, not from the user')) return '';
  return s;
}

// ---------- conversations ----------

/** The conversation file of a Gemini conversation: brain/<id>/.system_generated/logs/transcript.jsonl, or one like it. */
export function findGeminiTranscript(id: string): string | undefined {
  if (!UUID.test(id)) return undefined;
  const dir = path.join(BRAIN, id.toLowerCase());
  const known = [path.join(dir, '.system_generated', 'logs', 'transcript.jsonl'), path.join(dir, 'transcript.jsonl')];
  for (const f of known) if (fs.existsSync(f)) return f;
  // Another layout: the first transcript*.jsonl in its folder.
  const look = (d: string, depth: number): string | undefined => {
    let names: fs.Dirent[];
    try {
      names = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return undefined;
    }
    for (const n of names) if (n.isFile() && /^transcript(?!_full).*\.jsonl$/i.test(n.name)) return path.join(d, n.name);
    if (depth < 3) for (const n of names) if (n.isDirectory()) {
      const f = look(path.join(d, n.name), depth + 1);
      if (f) return f;
    }
    return undefined;
  };
  return look(dir, 0);
}

/** Its whole folder, for deleting a conversation. */
export function geminiConversationDir(id: string): string | undefined {
  if (!UUID.test(id)) return undefined;
  const dir = path.join(BRAIN, id.toLowerCase());
  return fs.existsSync(dir) ? dir : undefined;
}

export const geminiBrainDir = () => BRAIN;

export interface GeminiLine {
  kind: 'user' | 'answer' | 'tool' | 'meta';
  text?: string;
  at?: number;
  cwd?: string;
  model?: string;
}

const ROLE_KEYS = ['role', 'type', 'source', 'stepType', 'step_type', 'author', 'speaker', 'kind'];
const TEXT_KEYS = ['text', 'content', 'message', 'response', 'userInput', 'user_input', 'prompt', 'modifiedResponse', 'parts', 'items', 'plannerResponse', 'value'];

function textOf(v: unknown, depth = 0): string {
  if (depth > 5 || v == null) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map((x) => textOf(x, depth + 1)).filter(Boolean).join('\n');
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    for (const k of TEXT_KEYS) {
      const t = textOf(o[k], depth + 1);
      if (t.trim()) return t;
    }
  }
  return '';
}

/**
 * One line of a Gemini conversation file. agy does not describe that file, so it is read by what the lines have:
 * who speaks (role, type or step type naming the user or the model) and the text in it. Tool steps only count.
 */
export function parseGeminiLine(line: string): GeminiLine | null {
  if (line.length < 10 || line.length > MAX_LINE) return null;
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object') return null;
  const ts = o.timestamp ?? o.createdAt ?? o.created_at ?? o.time ?? o.ts;
  const at = typeof ts === 'string' ? Date.parse(ts) || undefined : typeof ts === 'number' ? (ts < 1e12 ? ts * 1000 : ts) : undefined;
  const cwd = typeof o.cwd === 'string' ? o.cwd : typeof o.workspace === 'string' ? o.workspace : Array.isArray(o.workspacePaths) && typeof o.workspacePaths[0] === 'string' ? o.workspacePaths[0] : undefined;
  const role = ROLE_KEYS.map((k) => o[k]).filter((x): x is string => typeof x === 'string').join(' ').toLowerCase();
  const keys = Object.keys(o).join(' ').toLowerCase();
  if (/tool/.test(role) || /tool_?call|toolcall|function_?call|tool_?name/.test(keys)) return { kind: 'tool', at };
  if (/user/.test(role) || 'userInput' in o || 'user_input' in o) {
    const t = geminiPersonText(textOf(o).trim());
    return t ? { kind: 'user', text: t, at, cwd } : cwd ? { kind: 'meta', cwd, at } : null;
  }
  if (/model|assistant|agent|planner|response|gemini/.test(role) || 'plannerResponse' in o) {
    const t = textOf(o).trim();
    return t ? { kind: 'answer', text: t, at, model: typeof o.model === 'string' ? o.model : undefined } : null;
  }
  return cwd ? { kind: 'meta', cwd, at } : null;
}

function readTail(file: string, maxBytes: number): string {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, maxBytes);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      const text = buf.toString('utf8');
      return len < size ? text.slice(text.indexOf('\n') + 1) : text;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

/** What the user and Gemini said at the end of a conversation file, oldest first. */
export function geminiTurns(file: string, maxBytes = 4 * 1024 * 1024): { who: 'user' | 'gemini'; text: string; at: number }[] {
  const out: { who: 'user' | 'gemini'; text: string; at: number }[] = [];
  for (const l of readTail(file, maxBytes).split('\n')) {
    const e = parseGeminiLine(l);
    if (e?.kind === 'user' && e.text) out.push({ who: 'user', text: e.text, at: e.at ?? 0 });
    else if (e?.kind === 'answer' && e.text) out.push({ who: 'gemini', text: e.text, at: e.at ?? 0 });
  }
  return out;
}

export interface GeminiInfo {
  id: string;
  cwd?: string;
  title?: string;
  firstPrompt?: string;
  lastPrompt?: string;
  lastAssistant?: string;
  mtime: number;
}

const idOfFile = (file: string) => UUID.exec(path.relative(BRAIN, file))?.[0]?.toLowerCase() ?? '';

/** The start and the end of a conversation file: folder, first and last request, last answer. */
export async function readGeminiInfo(file: string): Promise<GeminiInfo | null> {
  let fh: fsp.FileHandle | undefined;
  try {
    fh = await fsp.open(file, 'r');
    const st = await fh.stat();
    const info: GeminiInfo = { id: idOfFile(file), mtime: st.mtimeMs };
    const read = async (pos: number, len: number) => {
      const buf = Buffer.alloc(len);
      const { bytesRead } = await fh!.read(buf, 0, len, pos);
      return buf.subarray(0, bytesRead).toString('utf8');
    };
    const headLen = Math.min(st.size, 256 * 1024);
    const head = (await read(0, headLen)).split('\n');
    if (headLen < st.size) head.pop();
    const take = (l: string) => {
      const e = parseGeminiLine(l);
      if (!e) return;
      if (e.cwd && !info.cwd) info.cwd = e.cwd;
      if (e.kind === 'user') {
        info.firstPrompt ??= e.text;
        info.lastPrompt = e.text;
      } else if (e.kind === 'answer') info.lastAssistant = e.text;
    };
    for (const l of head) take(l);
    const tailStart = Math.max(headLen, st.size - 512 * 1024);
    if (tailStart < st.size) {
      const tail = (await read(tailStart, st.size - tailStart)).split('\n');
      tail.shift();
      for (const l of tail) take(l);
    }
    info.title = geminiTitles().get(info.id);
    info.cwd ??= geminiFolders().get(info.id);
    return info;
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

let titleCache: { mtime: number; map: Map<string, string> } | null = null;

/** Titles agy gave its conversations (history.jsonl), read by the fields a line has. */
export function geminiTitles(): Map<string, string> {
  let mtime = 0;
  try {
    mtime = fs.statSync(HISTORY_INDEX).mtimeMs;
  } catch {
    return new Map();
  }
  if (titleCache && titleCache.mtime === mtime) return titleCache.map;
  const map = new Map<string, string>();
  try {
    for (const line of fs.readFileSync(HISTORY_INDEX, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const j = JSON.parse(line) as Record<string, unknown>;
        const id = [j.conversationId, j.conversation_id, j.id, j.sessionId].find((x): x is string => typeof x === 'string' && UUID.test(x));
        const title = [j.title, j.summary, j.displayName, j.name].find((x): x is string => typeof x === 'string' && !!x.trim());
        if (id && title) map.set(id.toLowerCase(), title.trim().slice(0, 200));
      } catch {
        /* skip */
      }
    }
  } catch {
    /* none */
  }
  titleCache = { mtime, map };
  return map;
}

/** Folders whose latest conversation agy remembers (cache/last_conversations.json: folder → conversation). */
let folderCache: { mtime: number; map: Map<string, string> } | null = null;
const known = new Map<string, string>();

/** Folders of conversations iAgentHub ran, so Past conversations can open them where they were. */
export function rememberGeminiFolder(id: string, cwd: string) {
  if (UUID.test(id) && cwd) known.set(id.toLowerCase(), cwd);
}

function geminiFolders(): Map<string, string> {
  let mtime = 0;
  try {
    mtime = fs.statSync(LAST_CONVERSATIONS).mtimeMs;
  } catch {
    return known;
  }
  if (!folderCache || folderCache.mtime !== mtime) {
    const map = new Map<string, string>();
    try {
      const j = JSON.parse(fs.readFileSync(LAST_CONVERSATIONS, 'utf8')) as Record<string, unknown>;
      for (const [dir, v] of Object.entries(j)) {
        const id = typeof v === 'string' ? v : typeof (v as { id?: unknown })?.id === 'string' ? (v as { id: string }).id : '';
        if (UUID.test(id)) map.set(id.toLowerCase(), dir);
      }
    } catch {
      /* none */
    }
    folderCache = { mtime, map };
  }
  return new Map([...folderCache.map, ...known]);
}

interface GeminiFile {
  file: string;
  id: string;
  mtime: number;
}

/** Every conversation file, newest first. */
export async function listGeminiFiles(): Promise<GeminiFile[]> {
  let names: string[];
  try {
    names = await fsp.readdir(BRAIN);
  } catch {
    return [];
  }
  const out: GeminiFile[] = [];
  await Promise.all(
    names
      .filter((n) => UUID.test(n))
      .map(async (n) => {
        const f = findGeminiTranscript(n);
        if (!f) return;
        try {
          const st = await fsp.stat(f);
          if (st.size > 0) out.push({ file: f, id: n.toLowerCase(), mtime: st.mtimeMs });
        } catch {
          /* gone */
        }
      }),
  );
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** Recent Gemini conversations for Past conversations. */
export async function listGeminiHistory(limit = 80): Promise<HistoryItem[]> {
  const files = (await listGeminiFiles()).slice(0, limit * 2);
  const out: HistoryItem[] = [];
  for (const f of files) {
    const info = await readGeminiInfo(f.file);
    if (!info?.cwd || !(info.firstPrompt || info.title)) continue;
    out.push({ sessionId: f.id, cwd: info.cwd, title: info.title, firstPrompt: info.firstPrompt, lastPrompt: info.lastPrompt, mtime: f.mtime, agent: 'gemini' });
    if (out.length >= limit) break;
  }
  return out;
}

/** Full-text search through Gemini conversations. */
export async function searchGemini(terms: string[], limit: number, stillWanted: () => boolean, snippetAround: (text: string, lower: string, term: string) => string): Promise<SearchHit[]> {
  const hits: SearchHit[] = [];
  for (const f of await listGeminiFiles()) {
    if (!stillWanted() || hits.length >= limit) break;
    let content: string;
    try {
      content = await fsp.readFile(f.file, 'utf8');
    } catch {
      continue;
    }
    const low = content.toLowerCase();
    if (!terms.every((t) => low.includes(t))) continue;
    let matches = 0;
    let snippet = '';
    let cwd = '';
    let first = '';
    for (const line of content.split('\n')) {
      const e = parseGeminiLine(line);
      if (!e) continue;
      if (e.cwd && !cwd) cwd = e.cwd;
      if ((e.kind !== 'user' && e.kind !== 'answer') || !e.text) continue;
      if (e.kind === 'user' && !first) first = e.text;
      const lt = e.text.toLowerCase();
      const term = terms.find((t) => lt.includes(t));
      if (!term) continue;
      matches++;
      if (!snippet) snippet = snippetAround(e.text, lt, term);
    }
    if (!matches) continue;
    cwd ||= geminiFolders().get(f.id) ?? '';
    hits.push({ sessionId: f.id, cwd, title: geminiTitles().get(f.id) || (first ? first.split('\n')[0].slice(0, 90) : undefined), snippet, matches, mtime: f.mtime, agent: 'gemini' });
  }
  return hits;
}

/** The conversation a Gemini chat started here began: in its folder, written after it started, not taken by another chat. */
export async function findNewGeminiConversation(cwd: string, since: number, taken: Set<string>): Promise<{ file: string; id: string } | null> {
  const same = (a: string, b: string) => {
    const n = (x: string) => path.resolve(x).replace(/[\\/]+$/, '');
    return isWin ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
  };
  const fromCache = [...geminiFolders()].find(([id, dir]) => !taken.has(id) && same(dir, cwd));
  if (fromCache) {
    const file = findGeminiTranscript(fromCache[0]);
    if (file) {
      try {
        if (fs.statSync(file).mtimeMs >= since - 2000) return { file, id: fromCache[0] };
      } catch {
        /* gone */
      }
    }
  }
  return null;
}

// ---------- approvals ----------

/** Which tool calls Gemini runs without asking (Settings → Claude, Codex and Gemini). */
export type GeminiApprovals = 'ask' | 'read' | 'all';

/**
 * Commands that only read, allowed without asking under "Auto-approve read-only". agy matches a Windows command line
 * whole against the pattern, so a line that does more (; & | > ` $( ) { } or another cmdlet) still asks: one cmdlet
 * that lists or reads files, optionally piped into cmdlets that only pick or format what it found.
 */
const SAFE_ARGS = '( [^;&|<>\\x60$(){}\\r\\n]*)?';
export const GEMINI_READ_RULES = [
  'read_file(*)',
  `command(regex:(Get-ChildItem|gci|dir|ls|Get-Content|gc|cat|type|Get-Item|Test-Path|Resolve-Path|Get-Location|pwd|Select-String)${SAFE_ARGS}( \\| (Select-Object|Sort-Object|Measure-Object|Format-Table|Format-List|Select-String|Out-String)${SAFE_ARGS})*)`,
];

/**
 * Settings for one Gemini chat (agy --settings, never saved by agy): the user's own permission rules, plus the
 * read-only ones. Written as a file next to the chat's instructions; null when nothing is to be added.
 */
export function writeGeminiSessionSettings(file: string, mode: GeminiApprovals): boolean {
  if (mode !== 'read') return false;
  let own: { allow?: unknown; ask?: unknown; deny?: unknown } = {};
  try {
    const j = JSON.parse(fs.readFileSync(path.join(GEMINI_CLI_DIR, 'settings.json'), 'utf8')) as { permissions?: typeof own };
    if (j.permissions && typeof j.permissions === 'object') own = j.permissions;
  } catch {
    /* none yet */
  }
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const permissions = { allow: [...new Set([...list(own.allow), ...GEMINI_READ_RULES])], ask: list(own.ask), deny: list(own.deny) };
  try {
    fs.writeFileSync(file, JSON.stringify({ permissions }, null, 2));
    return true;
  } catch (e) {
    console.error('[gemini] session settings', e);
    return false;
  }
}

// ---------- plan usage ----------

/**
 * agy usage --json: the 5-hour and the weekly limit of each group of models. Its fields are not described, so they
 * are found by what they hold: a share used (or left) and a time it resets.
 */
export async function geminiUsage(): Promise<{ fiveHour?: UsageWindow; week?: UsageWindow; plan?: string; noLimits?: boolean } | null> {
  const r = await runGemini(['usage', '--json'], 25_000);
  if (r.code !== 0) return null;
  // Plans whose limits only an administrator sees (Google Workspace) list groups without any buckets.
  const noLimits = /"buckets"\s*:\s*\[\s*\]/.test(r.out) && !/"buckets"\s*:\s*\[\s*\{/.test(r.out);
  let j: unknown;
  try {
    j = JSON.parse(r.out.slice(r.out.indexOf('{') >= 0 && (r.out.indexOf('[') < 0 || r.out.indexOf('{') < r.out.indexOf('[')) ? r.out.indexOf('{') : r.out.indexOf('[')));
  } catch {
    return null;
  }
  const out: { fiveHour?: UsageWindow; week?: UsageWindow; plan?: string } = {};
  const walk = (v: unknown, trail: string, depth: number) => {
    if (depth > 6 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, trail, depth + 1));
    const o = v as Record<string, unknown>;
    const plan = [o.plan, o.tier, o.subscription].find((x): x is string => typeof x === 'string');
    if (plan && !out.plan) out.plan = plan;
    let used: number | undefined;
    let reset: number | undefined;
    for (const [k, x] of Object.entries(o)) {
      const key = k.toLowerCase();
      if (typeof x === 'number' && /used.*(percent|pct|fraction)|percent.*used|utilization/.test(key)) used = x <= 1 && !/percent|pct/.test(key) ? x * 100 : x;
      else if (typeof x === 'number' && /(remaining|left).*(percent|pct|fraction)|percent.*(remaining|left)/.test(key)) used = 100 - (x <= 1 && !/percent|pct/.test(key) ? x * 100 : x);
      else if (/reset/.test(key)) {
        const t = typeof x === 'string' ? Date.parse(x) : typeof x === 'number' ? (x < 1e12 ? (x < 1e7 ? Date.now() + x * 1000 : x * 1000) : x) : NaN;
        if (Number.isFinite(t)) reset = t;
      }
    }
    if (used !== undefined && reset) {
      const where = `${trail} ${Object.entries(o).filter(([, x]) => typeof x === 'string').map(([k, x]) => `${k} ${x}`).join(' ')}`.toLowerCase();
      const win = { used: Math.max(0, Math.min(100, used)), resetsAt: reset };
      const slot = /week|7d|7 d|168/.test(where) ? 'week' : 'fiveHour';
      if (!out[slot] || out[slot]!.used < win.used) out[slot] = win;
    }
    for (const [k, x] of Object.entries(o)) walk(x, `${trail} ${k}`, depth + 1);
  };
  walk(j, '', 0);
  return out.fiveHour || out.week ? out : noLimits ? { noLimits: true } : null;
}

export interface GeminiTokens {
  /** New input, input read from the cache, and the answers, summed over every answer since midnight. */
  input: number;
  cached: number;
  output: number;
  answers: number;
  /** Midnight of the day these are for. */
  day: number;
}

/** Tokens Gemini used today, from the conversation files: each answer there carries its token counts. */
export async function geminiTokensToday(): Promise<GeminiTokens> {
  const d = new Date();
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const out: GeminiTokens = { input: 0, cached: 0, output: 0, answers: 0, day };
  let dirs: string[] = [];
  try {
    dirs = await fsp.readdir(BRAIN);
  } catch {
    return out;
  }
  for (const id of dirs) {
    const file = path.join(BRAIN, id, '.system_generated', 'logs', 'transcript.jsonl');
    try {
      if ((await fsp.stat(file)).mtimeMs < day) continue;
      for (const line of (await fsp.readFile(file, 'utf8')).split('\n')) {
        if (!line.includes('_tokens"')) continue;
        let j: Record<string, unknown>;
        try {
          j = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        const at = typeof j.created_at === 'string' ? Date.parse(j.created_at) : NaN;
        if (Number.isFinite(at) && at < day) continue;
        const n = (k: string) => (typeof j[k] === 'number' && Number.isFinite(j[k]) ? (j[k] as number) : 0);
        out.input += n('input_tokens');
        out.cached += n('cache_read_tokens');
        out.output += n('output_tokens') + n('thinking_tokens');
        out.answers++;
      }
    } catch {
      /* gone, or being written */
    }
  }
  return out;
}
