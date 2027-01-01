import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain as nativeIpc, Menu, nativeImage, Notification, Tray, screen, shell, systemPreferences } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sessionChats } from './devices/remoteChats';
import { WorkflowStore } from './workflowStore';
import { WorkflowRunner } from './workflowRunner';
import { WorkflowTriggerManager } from './workflowTriggers';
import type { WebhookSettings, WorkflowTriggers } from '../shared/workflowTriggers';
import type { CrossCheckBy, Workflow, RemoteChatAction, RemoteChatStart, AccessState, CreateOptions, DataChunk, HooksState, HubSession, NewChatOptions, Prefs, ResumeOptions, SoundKind } from '../shared/types';
import { git, gitCommit, gitDiff, gitInit, gitPush, gitState } from './git';
import { gitCommitDetails, gitCommitDiff, gitHistory } from './gitHistory';
import { checkFolder, makeFolder } from './newFolder';
import { localDay } from '../shared/activityDate';
import type { AccessRule, AccessChoice, AccessMode, AccessRequest, FileContent, GoogleKey, MailSignature, OwnLlmInput, SavedWindow, TermSize, WindowInfo, WindowKind } from '../shared/types';

function readFileFor(p: string): FileContent {
  if (isNetworkPath(p)) throw new Error('Files on other computers (\\\\server\\share) open only outside iAgentHub.');
  const f = path.resolve(p);
  const st = fs.statSync(f);
  if (!st.isFile()) throw new Error(`Not a file: ${f}`);
  const base: FileContent = { path: f, content: '', mtime: st.mtimeMs, size: st.size };
  if (st.size > 5 * 1024 * 1024) return { ...base, unsupported: 'This file is larger than 5 MB, so it opens only outside iAgentHub.' };
  const buf = fs.readFileSync(f);
  if (buf.subarray(0, 8000).includes(0)) return { ...base, unsupported: 'This is not a text file (an archive or a program), so it can not be shown here.' };
  return { ...base, content: buf.toString('utf8') };
}
import { startHookServer, type AccessCall, type Guarded, type HookPayload, type HookHandlers } from './hookServer';
import { AccessManager, guardToolUse } from './access';
import { fromAfar, openPage } from './openPage';
import { CrossChecks, ASK_AT, cleanBy, type CheckAsk } from './crosscheck';
import { cronCreateGuard, dueMessage, listForChat, parsePlan, schedulesPrompt, withoutContext } from './agentschedules';
import { claude, GoogleManager, mailWithSignature } from './google';
import { MicrosoftManager, codexMailPrompt, microsoftGuard } from './microsoft';
import { Autopilot } from './autopilot';
import { bridge } from './openaiBridge';
import { confirmRoute, limitUsed, routeAgent, RouterAvailability, type RouterResult } from './agentRouter';
import { RouterHistoryStore } from './routerHistory';
import { chatAgent, cleanRouterPrefs } from '../shared/router';
import { UndoStore } from './undo';
import { UsageTracker } from './usage';
import { codexCommand, codexLogin, codexState, github, githubLogin, githubLogout, githubPublish, githubUseIdentity, installTool, refreshPath, remoteInfo, run as runTool, runCodex, secretScan, setVisibility, tools } from './setup';
import { CODEX_HOME, codexRolloutFiles, findCodexRollout, latestCodexLimits } from './codex';
import { geminiBrainDir, geminiCommand, geminiConversationDir, geminiHooksState, geminiLogin, geminiState, geminiTokensToday, geminiUsage, installGeminiHooks, runGemini, uninstallGeminiHooks } from './gemini';
import { HOOK_PORT } from './hooks';
import { workflowFetch, workflowRequest } from './workflowFetch';
import { ConvList } from './convlist';
import { browserState, installChrome, installNode, openExtensionPage, playwrightBrowser, playwrightCommand, removePlaywright, setupPlaywright } from './browser';
import { buildDaily, dailyText } from './daily';
import { GroupStore } from './groups';
import { LlmStore } from './llms';
import { llmIdOf, LLM_PREFIX } from '../shared/llm';
import { registerStats } from './stats';
import { PromptStore } from './prompts';
import { RoleStore, cleanRole } from './roles';
import { TelegramManager } from './telegram';
import type { NewChatAsk, PastChat, PhoneHandlers } from './phones';
import { isPhoneMain, PhoneMain } from './phoneMain';
import { DiscordManager } from './discord';
import { Dictation } from './dictation';
import { SPEECH_SERVICE_EMAIL } from '../shared/speechService';
import { asPaste } from '../shared/paste';
import { IMonitoringManager, type IMonitoringProblems, type MonitoringChangeAsk, type MonitoringChoice } from './imonitoring';
import { UpdateChecker } from './updates';
import { CodexUpdater } from './codexupdate';
import { ScheduleManager } from './schedules';
import { ProjectNotes, projectKey } from './notes';
import { branchInfo, mergeBranch, removeCopy } from './team';
import { managerPrompt, TeamManager } from './teams';
import { teamRefuses } from './teamRules';
import { OpenChats, fromChatPrompt, openChatsPrompt, type Ask } from './openchats';
import { ChatManager, conversationFile, recentTurns, turnsText } from './chats';
import { findProject, projectList, projects, readAllOf, sameKey, talkAnswer, talkList, talkSearch, type Project } from './talk';
import { agentChoiceLabel, AGENT_KINDS, AGENT_LABEL, AGENT_NAME, asAgent, knownAgents } from '../shared/agents';
import type { AccessMaintSnapshot, AgentKind, AgentRole, IMonitoringWatch, MovePreview, MoveResult, SavedPrompt, Schedule, TeamWorker, TelegramState, DiscordState } from '../shared/types';
import { getHooksState, installHooks, SETTINGS_PATH, uninstallHooks } from './hooks';
import { defaultDataDir, defaultProjectsRoot } from './paths';
import { PrefsStore } from './prefs';
import { listProjects } from './projects';
import { computerName } from './computerName';
import { isHome } from './devices/handover';
import { chatRepo, inProject, maybeSame, repoAt, sameFolder } from './devices/place';
import type { ChatPlaceResult } from '../shared/types';
import { chatFiles, copyFiles, folderNameProblem, inFolder, movedPrompt, moveChatPrompt } from './moveChat';
import { SessionManager, type Typed } from './sessions';
import { onHostGone, recentOutput } from './ptyclient';
import { gpuHardware, logDir, startLog, watchWindow, windowReport, windowStack } from './applog';
import { StorageManager } from './storage';
import { bothLists, rowsOf, whichComputer } from './serverRoute';
import { clearHistoryCache, findTranscript, listHistory, searchInstanceFiles, searchTranscripts, warmCodexHistory } from './transcripts';
import { CLAUDE_DIR, PROJECTS_DIR } from './paths';
import { cleanPasted, handleMediaScheme, isNetworkPath, locateFile, mediaType, recentMedia, PASTE_DIR, registerMediaScheme, saveForAgent } from './media';
import { addFiles, attachFiles, dropFiles } from './attachments';
import { DeviceManager, LeftClosed, type Collection, type ControlChat, type ControlVia } from './devices/devices';
import { keepOnce } from './devices/syncdata';
import type { MailSignature as Signature, SyncOptions } from '../shared/types';

import { askDesktop, installQuestions, routeAccess } from './workerApprovals';
import { worker, engine } from './workerRuntime';
import * as runtime from './workerRuntime';
import * as service from './workerService';
import { openVault, runWebCommand, startWeb, webCommand, webFiles } from './web/run';
import { Link, routeIpc, type Handlers } from './workerLink';

let client: Link | undefined;
let windowPrefs: Prefs | undefined;
let windowSessions: HubSession[] = [];
let remoteWaiting = 0;
const uiPrefs = () => windowPrefs ?? prefs.data;
const uiSessions = () => client ? windowSessions : manager.list();

const isMac = process.platform === 'darwin';
const debug = !!process.env.IAGENTHUB_DEBUG;

let win: BrowserWindow | null = null;
let manager: SessionManager;
let access: AccessManager;
let google: GoogleManager;
let microsoft: MicrosoftManager;
let usage: UsageTracker;
let routerHistory: RouterHistoryStore;
const routerAvailability = new RouterAvailability({
  claude: async () => {
    const result = await claude(['auth', 'status'], { timeout: 8_000 });
    return result.code === 0 && JSON.parse(result.out).loggedIn === true;
  },
  codex: async () => (await runCodex(['login', 'status'], 8_000)).code === 0,
  gemini: async () => (await runGemini(['login', '--status'], 8_000)).code === 0,
});
let autopilot: Autopilot;
let groups: GroupStore;
let llms: LlmStore;
let undo: UndoStore;
let prompts: PromptStore;
let roles: RoleStore;
let telegram: TelegramManager;
/** The main conversation of Telegram and Discord. */
let phoneMains: PhoneMain[] = [];
let discord: DiscordManager;
let dictation: Dictation;
let imon: IMonitoringManager | undefined;
/** iMonitoring changes waiting for the user, answered here or on Telegram, whichever comes first. */
const imonAsks = new Map<string, (c: MonitoringChoice) => void>();
let updates: UpdateChecker;
let codexUpdates: CodexUpdater;
let schedules: ScheduleManager;
let workflows: WorkflowStore;
let runner: WorkflowRunner;
let workflowTriggers: WorkflowTriggerManager;
let notes: ProjectNotes;
/** Instances started by a scheduled task: instance id → the task. */
const scheduleRuns = new Map<string, { id: string; name: string }>();
let prefs: PrefsStore;
let storage: StorageManager;
let devices: DeviceManager;
let teams: TeamManager;
/** This Claude Code has the permission mode "auto". */
let claudeAuto = false;
let chats: ChatManager;
let openChats: OpenChats | undefined;
let crossChecks: CrossChecks | undefined;
let convList: ConvList;
/** Last known: Codex is installed, so a team may use it. */
let codexInstalled = false;
/** Last known: the Antigravity CLI (Gemini) is installed. */
let geminiInstalled = false;

/** iAgentHub's entry in agy's hooks.json, when agy is installed and the user did not turn hooks off. */
function keepGeminiHooks() {
  if (prefs.data.hooksDisabled || !geminiCommand() || !ownHookPort()) return;
  const st = geminiHooksState(HOOK_PORT);
  if (st.installed || st.error) return;
  try {
    installGeminiHooks(HOOK_PORT);
  } catch (e) {
    console.error('[gemini] hooks install failed', e);
  }
}
/**
 * The agents' settings are the user's, shared by every iAgentHub: only one on the usual port keeps its hooks there by
 * itself. One started on another port (a test, a second copy) never changes them.
 */
function ownHookPort() {
  return HOOK_PORT === 47821;
}
let locationFile = '';
let selectedId: string | null = null;
let hookServerError: string | undefined;
let quitting = false;
const liveNotifications = new Set<Notification>();

let tray: Tray | undefined;
let trayMenu: Menu | undefined;
let trayWaiting = -1;
let accessWaiting = new Set<string>();
const dialogWaiting = new Map<string, string>();

function approvalReason(id: string) {
  return accessWaiting.has(id) ? 'Server access needs approval.' : dialogWaiting.get(id);
}

/**
 * Chats where iAgentHub's own hook asked the user, with the id of that tool call ('?' when the agent gives none).
 * Cleared only when that call ran or failed, the turn ended, a new prompt came, or the chat ended; never by a mere
 * status change, which the same hook event causes before the question is on screen.
 */
const guardAsks = new Map<string, string>();

function guardAskSeen(p: HookPayload, hubId: string) {
  const pending = hubId ? guardAsks.get(hubId) : undefined;
  if (pending === undefined) return;
  const ev = String(p.hook_event_name ?? '');
  const sameCall = !p.agent_id && (pending === '?' || String(p.tool_use_id ?? '') === pending);
  if (((ev === 'PostToolUse' || ev === 'PostToolUseFailure') && sameCall) || ['Stop', 'StopFailure', 'SessionEnd', 'UserPromptSubmit'].includes(ev)) {
    guardAsks.delete(hubId);
    devices?.chatsChanged();
  }
}

function remoteApproval(id: string) {
  return approvalReason(id) || (guardAsks.has(id) ? 'iAgentHub asks you to confirm this' : undefined) || (!devices?.wrapped(id) && crossChecks?.list().some((c) => (c.author === id || c.reviewer === id) &&
    (c.status === 'checking' || c.status === 'failed')) ? 'Cross-check' : undefined);
}

/** What a chat shows now is answered only in iAgentHub: nothing is typed into it from a phone or another computer. */
function typingLocked(id: string): boolean {
  return typingHeld(id) || (manager.list().find((s) => s.id === id)?.status === 'waiting' && manager.onlyHere(id) !== false);
}

function typingHeld(id: string): boolean {
  return guardAsks.has(id) || (manager.list().find((s) => s.id === id)?.status === 'waiting' && !!remoteApproval(id));
}

/** Answers from phones and other computers, one after the other for each chat. */
const answering = new Map<string, Promise<unknown>>();

/** Presses a key, or types a text and sends it, for a phone or another computer; not when what it shows is answered only here. */
function answerFrom(id: string, text: string, allowed: () => boolean): Promise<Typed> {
  const run = async (): Promise<Typed> => {
    for (let i = 0; i < 20 && !typingHeld(id) && manager.onlyHere(id) === undefined; i++) await new Promise((r) => setTimeout(r, 100));
    if (typingLocked(id) || manager.atShell(id) || !allowed()) return 'refused';
    if (/^[0-9a-zA-Z]$/.test(text)) {
      manager.write(id, text);
      return 'sent';
    }
    // An answer before this one was taken, and it went on.
    if (manager.list().find((s) => s.id === id)?.status !== 'waiting') return (await say(id, text, allowed)) ? 'sent' : 'typed';
    return manager.answerText(id, text, () => !typingHeld(id) && allowed());
  };
  const turn = (answering.get(id) ?? Promise.resolve()).then(run);
  const done = turn.catch(() => {}).finally(() => answering.get(id) === done && answering.delete(id));
  answering.set(id, done);
  return turn;
}

/** A message for a chat that asks nothing, after the answers that are still being typed. */
async function sayFrom(id: string, text: string, allowed: () => boolean): Promise<boolean> {
  await answering.get(id);
  return typingLocked(id) || !allowed() ? false : say(id, text, allowed);
}

function say(id: string, text: string, allowed: () => boolean): Promise<boolean> {
  manager.saidFromAfar(id, text);
  return manager.say(id, text, false, false, allowed);
}

/** When a text of another computer was sent with its Enter: earlier versions send one more after it. */
const enterSent = new Map<string, number>();

/** The main conversation of the phone needs iAgentHub's hooks: they refuse its tools and bring its answers. */
function mainConversationHeld(agent: AgentKind): boolean {
  if (prefs.data.hooksDisabled || hookServerError) return false;
  return agent === 'claude' ? getHooksState().installed : agent === 'gemini' ? geminiHooksState(HOOK_PORT).installed : true;
}

async function withApproval<T>(id: string, reason: string, ask: () => Promise<T>) {
  dialogWaiting.set(id, reason);
  devices.chatsChanged();
  updateTray();
  try {
    return await ask();
  } finally {
    dialogWaiting.delete(id);
    devices.chatsChanged();
    updateTray();
  }
}
let showRequested = false;

function focusWindow() {
  if (worker) return runtime.desktop?.event('focus');
  showRequested = true;
  if (!win || quitting) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function updateTray() {
  if (!tray) return;
  const waiting = new Set(uiSessions().filter((s) => s.status === 'waiting').map((s) => s.id));
  for (const id of accessWaiting) waiting.add(id);
  for (const id of dialogWaiting.keys()) waiting.add(id);
  const count = waiting.size + (client ? remoteWaiting : devices.remoteChats().filter((c) => c.status === 'waiting').length);
  if (count === trayWaiting) return;
  trayWaiting = count;
  const items: Electron.MenuItemConstructorOptions[] = [{ label: 'Open iAgentHub', click: focusWindow }];
  if (count) items.push({ label: count === 1 ? '1 chat needs you' : `${count} chats need you`, enabled: false });
  items.push({ type: 'separator' }, { label: client ? 'Close window and keep worker running' : 'Quit iAgentHub', click: () => app.quit() });
  trayMenu = Menu.buildFromTemplate(items);
  if (!isMac) tray.setContextMenu(trayMenu);
}

function applyBackground() {
  if (worker) return;
  if (!uiPrefs().background) {
    tray?.destroy();
    tray = undefined;
    trayMenu = undefined;
    trayWaiting = -1;
    if (win && !win.isVisible()) focusWindow();
    return;
  }
  if (tray) return;
  try {
    let icon = nativeImage.createFromPath(path.join(__dirname, '../../build/icon.png')).resize({ width: 32 });
    if (icon.isEmpty()) throw new Error('Missing tray icon');
    if (isMac) {
      // Keep the three bright bars and drop the dark tile for the menu bar.
      const pixels = icon.toBitmap();
      for (let i = 0; i < pixels.length; i += 4) {
        pixels[i + 3] = pixels[i + 1] > 90 ? 255 : 0;
        pixels.fill(0, i, i + 3);
      }
      icon = nativeImage.createFromBitmap(pixels, { width: 32, height: 32, scaleFactor: 2 });
      icon.setTemplateImage(true);
    }
    tray = new Tray(icon);
    tray.setToolTip('iAgentHub');
    tray.on('click', focusWindow);
    // A fixed context menu on macOS takes over the left click too.
    if (isMac) tray.on('right-click', () => tray?.popUpContextMenu(trayMenu));
    updateTray();
  } catch (e) {
    tray?.destroy();
    tray = undefined;
    console.error('[background] could not create tray icon', e);
  }
}

function showNotice(title: string, body: string) {
  if (worker) return runtime.desktop?.event('notice', title, body);
  if (worker || !Notification.isSupported()) return;
  const n = new Notification({ title, body });
  liveNotifications.add(n);
  n.on('click', () => {
    focusWindow();
    liveNotifications.delete(n);
  });
  n.on('close', () => liveNotifications.delete(n));
  n.show();
}

/** The chats of the last run are being opened again by themselves, so the window does not ask about them. */
let reopening = false;

/** What the user chose for the open chats when closing: true to open them again at the next start. */
function closeChats(remember: boolean) {
  quitting = true;
  if (remember && manager?.aliveCount()) prefs.set({ reopenOnce: true });
  manager?.killAll(remember);
}

function confirmQuit() {
  const alive = manager?.aliveCount() ?? 0;
  if (!alive || !win) return true;
  focusWindow();
  const answer = dialog.showMessageBoxSync(win, {
    type: 'question',
    buttons: ['Close and reopen next time', 'Close all', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
    title: 'Close iAgentHub',
    message: alive === 1 ? '1 instance is open' : `${alive} instances are open`,
    detail:
      'Closing the app closes every session in it.\n\nClose and reopen next time: iAgentHub remembers which ones are open and opens them again at the next start, each with its conversation.\n\nClose all: none opens by itself. You can continue each one from the list.',
  });
  if (answer !== 0 && answer !== 1) return false;
  closeChats(answer === 0);
  return true;
}

/** Before an update closes the app: what happens with the open chats. Null: not now. */
function askUpdate(): boolean | null {
  const alive = manager?.aliveCount() ?? 0;
  if (!alive || !win) return true;
  focusWindow();
  const answer = dialog.showMessageBoxSync(win, {
    type: 'question',
    buttons: ['Install and reopen them', 'Install and close them', 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
    title: 'Install the new version',
    message: alive === 1 ? '1 instance is open' : `${alive} instances are open`,
    detail: `iAgentHub downloads the new version, closes and opens again. The open instances can be opened again by themselves then, each with its conversation${prefs.data.restoreContinue !== false ? '; one that was in the middle of its work goes on' : ''}.`,
  });
  return answer === 0 ? true : answer === 1 ? false : null;
}

/** Windows besides the main one: chats moved out of it, or the overview on its own (on a second screen, say). */
interface ExtraWindow {
  win: BrowserWindow;
  kind: WindowKind;
  /** The chats in it (a chats window); a chat is in one window at a time. */
  ids: string[];
}
const extras = new Map<number, ExtraWindow>();
/** As many chats as the grid of the main window shows. */
const MAX_WINDOW_CHATS = 8;

function allWindows(): BrowserWindow[] {
  return [win, ...[...extras.values()].map((x) => x.win)].filter((w): w is BrowserWindow => !!w && !w.isDestroyed());
}

/** One of iAgentHub's windows is the one in front. */
/**
 * Whether a system notification of this kind is shown now (Settings → Notifications): the main switch, the kind's own
 * switch, and "only while iAgentHub is in the back". Other kinds (updates, usage limits) follow the main switch only.
 */
function wantsNotice(kind: 'waiting' | 'done' | 'error' | 'scheduled' | 'other'): boolean {
  if (prefs.data.notifications === false) return false;
  if (kind !== 'other' && prefs.data.notifyEvents?.[kind] === false) return false;
  if (prefs.data.notifyWhen === 'away' && anyFocused()) return false;
  return true;
}

function anyFocused() {
  if (worker) return runtime.focused;
  return allWindows().some((w) => w.isFocused());
}

/** The window in front, of those that show the whole app (the main one when none is in front). */
function frontAppWindow(): BrowserWindow | undefined {
  const front = [...extras.values()].find((x) => x.kind === 'app' && !x.win.isDestroyed() && x.win.isFocused());
  return front?.win ?? (win && !win.isDestroyed() ? win : undefined);
}

/** A menu command or file to open goes to one window: the one in front. */
function sendFront(channel: string, ...args: unknown[]) {
  if (worker) return runtime.desktop?.event('front', channel, ...args);
  frontAppWindow()?.webContents.send(channel, ...args);
}

/** A whole-app window that shows this chat now. */
function appWindowShowing(id: string): BrowserWindow | undefined {
  const all = [...extras.values()].filter((x) => x.kind === 'app' && !x.win.isDestroyed() && x.ids[0] === id);
  return (all.find((x) => x.win.isFocused()) ?? all[0])?.win;
}

/** To every window: each shows what it has of it. */
/** On unless turned off; finishing is off unless turned on. */
const SOUND_ON: Record<SoundKind, boolean> = { waiting: true, access: true, error: true, done: false };
let lastSound = 0;

/** Plays the event's sound in the main window, when that sound is on; several at once make one sound. */
function playAlert(kind: SoundKind) {
  const s = prefs.data.sounds ?? {};
  if (!(s[kind] ?? SOUND_ON[kind])) return;
  const now = Date.now();
  if (now - lastSound < 1500) return;
  lastSound = now;
  if (worker) return runtime.desktop?.event('front', 'hub:sound', { kind, volume: s.volume ?? 0.6 });
  if (win && !win.isDestroyed()) win.webContents.send('hub:sound', { kind, volume: s.volume ?? 0.6 });
}

function send(channel: string, ...args: unknown[]) {
  if (worker) return runtime.desktop?.event('send', channel, ...args);
  for (const w of allWindows()) w.webContents.send(channel, ...args);
}

/** Chat id → the window it was moved to. */
function detachedMap(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [wid, x] of extras) if (x.kind === 'chats') for (const id of x.ids) out[id] = wid;
  return out;
}

function openInWindow(id: string, file: string) {
  if (worker) return runtime.desktop?.event('file', id, file);
  const target = id === selectedId ? frontAppWindow() : appWindowShowing(id);
  (target ?? win)?.webContents.send('hub:openFile', { id, path: file });
  if (target && target !== win) {
    if (target.isMinimized()) target.restore();
    target.show();
    target.focus();
  } else if (!tray || win?.isVisible()) focusWindow();
}

/** Shows a chat where it is: in the window it was moved to, or in the main window. */
function selectChat(id: string) {
  if (worker) return runtime.desktop?.event('select', id);
  const wid = detachedMap()[id];
  const x = wid === undefined ? undefined : extras.get(wid);
  if (x && !x.win.isDestroyed()) {
    if (x.win.isMinimized()) x.win.restore();
    x.win.show();
    x.win.focus();
    x.win.webContents.send('hub:select', id);
    return;
  }
  // Shown in another whole-app window: that one comes forward; else the main window shows it.
  const other = selectedId === id ? undefined : appWindowShowing(id);
  if (other) {
    if (other.isMinimized()) other.restore();
    other.show();
    other.focus();
    return;
  }
  if (win && !win.isDestroyed()) win.webContents.send('hub:select', id);
}

let saveWindowsTimer: NodeJS.Timeout | undefined;
/** Remembers the other windows, where they are and what is in them, to open them again at the next start. */
function saveWindows() {
  if (quitting) return;
  clearTimeout(saveWindowsTimer);
  saveWindowsTimer = setTimeout(() => {
    if (quitting) return;
    const list: SavedWindow[] = [...extras.values()]
      .filter((x) => !x.win.isDestroyed())
      .map((x) => ({ kind: x.kind, ids: x.ids, bounds: x.win.getNormalBounds(), maximized: x.win.isMaximized(), fullScreen: x.win.isFullScreen() }));
    if (client) client.event('desktop:windows', list);
    else prefs.set({ extraWindows: list });
  }, 600);
}

/** Where a new window goes: where it was (when that is still on a screen), else on another screen than the main window. */
function placeWindow(saved?: SavedWindow): { bounds: { x: number; y: number; width: number; height: number }; maximize: boolean } {
  const displays = screen.getAllDisplays();
  const b = saved?.bounds;
  if (b) {
    const onScreen = displays.some(({ workArea: a }) => b.x < a.x + a.width - 60 && b.x + b.width > a.x + 60 && b.y < a.y + a.height - 40 && b.y + 40 > a.y);
    if (onScreen) return { bounds: b, maximize: !!saved?.maximized };
  }
  const here = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
  const other = displays
    .filter((d) => d.id !== here.id)
    .sort((p, q) => q.workArea.width * q.workArea.height - p.workArea.width * p.workArea.height)[0];
  if (other) {
    const a = other.workArea;
    return { bounds: { x: a.x + 40, y: a.y + 40, width: Math.min(1400, a.width - 80), height: Math.min(900, a.height - 80) }, maximize: true };
  }
  const a = here.workArea;
  const width = Math.min(1200, a.width - 60);
  const height = Math.min(800, a.height - 60);
  const shift = 30 * (extras.size % 5);
  return { bounds: { x: a.x + Math.round((a.width - width) / 2) + shift, y: a.y + Math.round((a.height - height) / 2) + shift, width, height }, maximize: false };
}

/** Puts these chats in that window; they leave any other one. A chats window left with none closes. */
function setWindowChats(wid: number, ids: string[]) {
  const x = extras.get(wid);
  if (!x || x.kind !== 'chats') return;
  const known = new Set(uiSessions().filter((s) => s.managed).map((s) => s.id));
  const next = [...new Set(ids)].filter((id) => known.has(id)).slice(0, MAX_WINDOW_CHATS);
  for (const [k, o] of extras) {
    if (k === wid || o.kind !== 'chats') continue;
    const left = o.ids.filter((id) => !next.includes(id));
    if (left.length === o.ids.length) continue;
    o.ids = left;
    if (!left.length && !o.win.isDestroyed()) o.win.close();
  }
  x.ids = next;
  send('hub:detached', detachedMap());
  saveWindows();
  if (!next.length && !x.win.isDestroyed()) x.win.close();
}

/** Opens another window: chats moved out of the main one, or the overview on its own. There is one overview window. */
function openExtraWindow(kind: WindowKind, ids: string[], saved?: SavedWindow) {
  if (kind === 'wall') {
    const open = [...extras.values()].find((x) => x.kind === 'wall' && !x.win.isDestroyed());
    if (open) {
      if (open.win.isMinimized()) open.win.restore();
      open.win.show();
      open.win.focus();
      return;
    }
  }
  if (kind === 'chats' && !ids.length) return;
  const place = placeWindow(saved);
  const app = kind === 'app';
  const wall = kind === 'wall';
  const w = new BrowserWindow({
    ...place.bounds,
    minWidth: 560,
    minHeight: 380,
    title: wall ? 'iAgentHub Overview' : 'iAgentHub',
    ...(app ? { minWidth: 760, minHeight: 480 } : {}),
    backgroundColor: wall ? '#03070b' : '#101113',
    show: false,
    titleBarStyle: 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 14, y: 12 } }
      : { titleBarOverlay: { color: wall ? '#03070b' : app ? '#0b0c0e' : '#15161a', symbolColor: '#a5a8ae', height: app ? 40 : 36 } }),
    icon: path.join(__dirname, '../../build/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  const wid = w.id;
  extras.set(wid, { win: w, kind, ids: app ? ids.slice(0, 1) : [] });
  if (kind === 'chats') setWindowChats(wid, ids);
  w.once('ready-to-show', () => {
    if (place.maximize) w.maximize();
    if (saved?.fullScreen) w.setFullScreen(true);
    w.show();
  });
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  let reloads = 0;
  w.webContents.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit' || reloads++ >= 3) return;
    setTimeout(() => {
      if (!w.isDestroyed()) w.webContents.reload();
    }, 400);
  });
  w.on('focus', () => w.flashFrame(false));
  for (const ev of ['move', 'resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'] as const) w.on(ev as 'move', saveWindows);
  w.on('closed', () => {
    extras.delete(wid);
    if (quitting) return;
    send('hub:detached', detachedMap());
    // Its chats are back in the main window, which fits them to itself.
    send('hub:refit');
    saveWindows();
  });
  void w.loadFile(path.join(__dirname, '../renderer/index.html'), { query: app && ids[0] ? { w: kind, chat: ids[0] } : { w: kind } });
  saveWindows();
}

/** The other windows of the last run, where they were. */
function restoreExtraWindows() {
  const known = new Set(uiSessions().filter((s) => s.managed).map((s) => s.id));
  for (const saved of uiPrefs().extraWindows ?? []) {
    if (saved.kind === 'wall') openExtraWindow('wall', [], saved);
    else if (saved.kind === 'app') openExtraWindow('app', (saved.ids ?? []).filter((id) => known.has(id)).slice(0, 1), saved);
    else if (saved.kind === 'chats') {
      const ids = (saved.ids ?? []).filter((id) => known.has(id));
      if (ids.length) openExtraWindow('chats', ids, saved);
    }
  }
}

function displayName(s: HubSession): string {
  const first = s.firstPrompt?.split('\n')[0];
  return s.name || s.aiTitle || (first && first.length > 50 ? first.slice(0, 49) + '…' : first) || path.basename(s.cwd) || 'Instance';
}

function writeLocation(dataDir: string) {
  try {
    fs.writeFileSync(locationFile, JSON.stringify({ dataDir }, null, 2), 'utf8');
  } catch (e) {
    console.error('[storage] location save failed', e);
  }
}

/**
 * Starts iAgentHub when the user signs in (Settings → General), so scheduled tasks run after Windows started again.
 * Only for the installed or portable app; a run from source is never added.
 */
function applyOpenAtLogin() {
  if (worker || !app.isPackaged || prefs.data.openAtLogin === undefined) return;
  setLogin(!!prefs.data.openAtLogin, !!prefs.data.background, false);
}

function setLogin(login: boolean, hidden: boolean, strict = true) {
  try {
    if (process.platform === 'linux') {
      // Only manage our own entry in the signed-in user's desktop session.
      const dir = path.join(app.getPath('appData'), 'autostart');
      const file = path.join(dir, 'app.iagenthub-login.desktop');
      const header = '[Desktop Entry]\nType=Application\nName=iAgentHub\nX-iAgentHub-Managed=true\n';
      if (fs.existsSync(file) && !fs.readFileSync(file, 'utf8').startsWith(header)) {
        if (strict) throw new Error('An existing login entry is managed outside iAgentHub.');
        return;
      }
      if (!login) {
        fs.rmSync(file, { force: true });
        return;
      }
      const exe = process.env.APPIMAGE || process.execPath;
      if (!path.isAbsolute(exe) || /[\x00-\x1f=]/.test(exe)) throw new Error('Invalid application path.');
      const quoted = exe.replace(/["$`\\]/g, '\\$&').replaceAll('\\', '\\\\').replaceAll('%', '%%');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, `${header}Exec="${quoted}"${hidden ? ' --hidden' : ''}\n`, 'utf8');
      return;
    }
    // The portable app runs from a copy it unpacks each time; the file the user started is the one to start again.
    const portable = process.env.PORTABLE_EXECUTABLE_FILE;
    app.setLoginItemSettings({
      openAtLogin: login,
      ...(portable ? { path: portable } : {}),
      ...(!isMac && hidden ? { args: ['--hidden'] } : {}),
    });
  } catch (e) {
    if (strict) throw e;
    console.error('[login] could not change the start at sign-in', e);
  }
}

function fullPrefs(): Prefs {
  return {
    notifications: true,
    fontSize: 13,
    restoreMode: 'ask',
    defaultAgent: 'claude',
    ...prefs.data,
    projectsRoot: prefs.data.projectsRoot || defaultProjectsRoot(),
  };
}

/** The instance list for the window, with the other computer where a closed one is open now. */
function sessionsForWindow(): HubSession[] {
  return manager.list().map((s) => (s.alive || !devices ? s : { ...s, openOn: devices.openOn(s.claudeSessionId) }));
}

/**
 * Settings that are the same on every computer of the user. Not: folders, windows, sign-ins, server access, the
 * browser, starting with the computer, and anything else that depends on the computer itself.
 */
const SYNCED_PREFS: (keyof Prefs)[] = [
  'notifications',
  'fontSize',
  'restoreMode',
  'restoreContinue',
  'defaultAgent',
  'checkUpdates',
  // Since 1.6.78.
  'sounds',
  'routerPreferences',
  'geminiApprovals',
  'limitHandover',
  'crossCheck',
  'claudeTrust',
];
/**
 * Approvals and trust: another computer can make them stricter here, never looser. Asking less, trusting folders or
 * turning Cross-check off is decided on each computer itself.
 */
const STRICTER_ONLY = new Set<string>(['geminiApprovals', 'claudeTrust', 'crossCheck']);
const GEMINI_STRICT = { ask: 0, read: 1, all: 2 } as const;
function onlyStricter(patch: Partial<Prefs>, cur: Prefs): Partial<Prefs> {
  const p = { ...patch };
  if (p.geminiApprovals !== undefined && GEMINI_STRICT[p.geminiApprovals] > GEMINI_STRICT[cur.geminiApprovals ?? 'read']) delete p.geminiApprovals;
  if (p.claudeTrust === true && cur.claudeTrust !== true) delete p.claudeTrust;
  if (p.crossCheck === false && cur.crossCheck !== false) delete p.crossCheck;
  return p;
}

/** Was synced before 1.3.7. Each computer decides for itself which agents may use servers. */
const LOCAL_PREFS = new Set(['accessAgents']);

/** Only values the app understands, from the window or from another computer. */
function cleanPrefs(patch: Partial<Prefs>, allowed: (keyof Prefs)[]): Partial<Prefs> {
  const c: Record<string, unknown> = {};
  for (const k of allowed) if (k in patch) c[k] = patch[k];
  for (const k of ['notifications', 'phoneMain', 'restoreContinue', 'checkUpdates', 'setupSeen', 'claudeChrome', 'claudeTrust', 'terminalGpu', 'overviewIntro', 'activeOnly', 'crossCheck', 'openAtLogin', 'background']) if (k in c && typeof c[k] !== 'boolean') delete c[k];
  if ('projectsRoot' in c && c.projectsRoot !== undefined && typeof c.projectsRoot !== 'string') delete c.projectsRoot;
  if ('restoreMode' in c && !['ask', 'auto', 'off'].includes(String(c.restoreMode))) delete c.restoreMode;
  if ('geminiApprovals' in c && !['ask', 'read', 'all'].includes(String(c.geminiApprovals))) delete c.geminiApprovals;
  if ('limitHandover' in c && !['off', 'auto', 'claude', 'codex', 'gemini'].includes(String(c.limitHandover)) && !llmIdOf(String(c.limitHandover))) delete c.limitHandover;
  if ('crossCheckBy' in c) c.crossCheckBy = cleanBy(c.crossCheckBy);
  if ('crossCheckLimit' in c && !(Number.isInteger(c.crossCheckLimit) && Number(c.crossCheckLimit) >= 10 && Number(c.crossCheckLimit) <= 100)) delete c.crossCheckLimit;
  if ('notifyWhen' in c && !['chat', 'away'].includes(String(c.notifyWhen))) delete c.notifyWhen;
  if ('notifyEvents' in c) {
    const s = c.notifyEvents as Record<string, unknown> | undefined;
    if (!s || typeof s !== 'object') delete c.notifyEvents;
    else {
      const out: Record<string, boolean> = {};
      for (const k of ['waiting', 'done', 'error', 'scheduled']) if (typeof s[k] === 'boolean') out[k] = s[k] as boolean;
      c.notifyEvents = out;
    }
  }
  if ('sounds' in c) {
    const s = c.sounds as Record<string, unknown> | undefined;
    if (!s || typeof s !== 'object') delete c.sounds;
    else {
      const out: Record<string, unknown> = {};
      for (const k of ['waiting', 'access', 'done', 'error']) if (typeof s[k] === 'boolean') out[k] = s[k];
      const v = Number(s.volume);
      if (Number.isFinite(v)) out.volume = Math.min(1, Math.max(0, v));
      c.sounds = out;
    }
  }
  if ('defaultAgent' in c) c.defaultAgent = asAgent(c.defaultAgent);
  if ('autoStart' in c && typeof c.autoStart !== 'boolean') delete c.autoStart;
  if ('routerPreferences' in c) {
    c.routerPreferences = { ...cleanRouterPrefs(prefs.data.routerPreferences), ...cleanRouterPrefs(c.routerPreferences) };
  }
  if ('fontSize' in c) {
    const n = Math.round(Number(c.fontSize));
    if (Number.isFinite(n)) c.fontSize = Math.min(20, Math.max(10, n));
    else delete c.fontSize;
  }
  if ('accessAgents' in c) c.accessAgents = Array.isArray(c.accessAgents) ? knownAgents(c.accessAgents) : ['claude'];
  if ('collapsedGroups' in c) c.collapsedGroups = Array.isArray(c.collapsedGroups) ? c.collapsedGroups.map(String).slice(0, 200) : [];
  return c as Partial<Prefs>;
}

const mtimeOf = (f: string) => {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return undefined;
  }
};

/** What Settings → Devices keeps the same on the user's other computers, apart from conversations and instructions. */
function syncCollections(hubDir: string): Record<string, Collection> {
  const prefsFile = path.join(hubDir, 'prefs.json');
  const promptsFile = path.join(hubDir, 'prompts.json');
  return {
    prefs: {
      group: 'settings',
      read: () => {
        const items: Record<string, unknown> = {};
        const times: Record<string, number> = {};
        const t = mtimeOf(prefsFile);
        for (const k of SYNCED_PREFS) {
          if (prefs.data[k] === undefined) continue;
          items[k] = prefs.data[k];
          if (t) times[k] = t;
        }
        return { items, times };
      },
      apply: (set, del) => {
        const patch = onlyStricter(cleanPrefs(set as Partial<Prefs>, SYNCED_PREFS), fullPrefs());
        const done: string[] = [];
        // A setting from an older version that is decided here is noted, not taken over.
        for (const k of Object.keys(set)) if (SYNCED_PREFS.includes(k as keyof Prefs) || LOCAL_PREFS.has(k)) done.push(k);
        for (const k of del) {
          if (!SYNCED_PREFS.includes(k as keyof Prefs)) continue;
          // Back to the default could ask less: noted, not taken over.
          if (STRICTER_ONLY.has(k)) {
            done.push(k);
            continue;
          }
          (patch as Record<string, unknown>)[k] = undefined;
          done.push(k);
        }
        if (Object.keys(patch).length) {
          prefs.set(patch);
          send('hub:prefs', fullPrefs());
        }
        return done;
      },
      // No deletion goes out for it: an older version would take that as "back to the default".
      keep: (id) => LOCAL_PREFS.has(id),
    },
    prompts: {
      group: 'settings',
      read: () => {
        const items: Record<string, unknown> = {};
        const times: Record<string, number> = {};
        const t = mtimeOf(promptsFile);
        for (const p of prompts.all()) {
          items[p.id] = { title: p.title, text: p.text, send: p.send };
          if (t) times[p.id] = t;
        }
        return { items, times };
      },
      apply: (set, del) => {
        const done: string[] = [];
        let list = prompts.all();
        for (const [id, v] of Object.entries(set)) {
          const p = v as { title?: string; text?: string; send?: boolean };
          if (typeof p?.title !== 'string' || typeof p.text !== 'string') continue;
          const item = { id, title: p.title, text: p.text, send: p.send !== false };
          const at = keepOnce(list, item, (x) => x.title === p.title && x.text === p.text);
          if (at === 'later') continue;
          done.push(id);
          if (at >= 0) list[at] = item;
          else list.push(item);
        }
        if (del.length) list = list.filter((x) => !del.includes(x.id));
        done.push(...del);
        if (done.length) send('hub:prompts', prompts.set(list));
        return done;
      },
    },
    roles: {
      group: 'settings',
      read: () => {
        const items: Record<string, unknown> = {};
        const times: Record<string, number> = {};
        const t = mtimeOf(path.join(hubDir, 'roles.json'));
        for (const r of roles.all()) {
          const { id, ...rest } = r;
          items[id] = rest;
          if (t) times[id] = t;
        }
        return { items, times };
      },
      apply: (set, del) => {
        const done: string[] = [];
        let list = roles.all();
        for (const [id, v] of Object.entries(set)) {
          const r = cleanRole(v as Partial<AgentRole>, id);
          if (!r) continue;
          const at = keepOnce(list, r, (x) => x.name === r.name && x.instructions === r.instructions);
          if (at === 'later') continue;
          done.push(id);
          // A role that only reads here stays so when the other computer's version does not know the setting (it
          // sends no readOnly at all). Turned off on purpose on another computer of the user's, it is off here too.
          const before = at >= 0 ? list[at] : list.find((x) => x.id === id);
          if (before?.readOnly && typeof (v as Partial<AgentRole>)?.readOnly !== 'boolean') r.readOnly = true;
          if (at >= 0) list[at] = r;
          else list.push(r);
        }
        if (del.length) list = list.filter((x) => !del.includes(x.id));
        done.push(...del);
        if (done.length) send('hub:rolesChanged', roles.set(list));
        return done;
      },
    },
    projectNotes: {
      group: 'conversations',
      read: () => notes.syncItems(),
      hashOf: (n) => ProjectNotes.syncHash(n),
      apply: (set, del, ctx) => notes.applySynced(set, del, (c) => ctx.mapCwd(c)),
    },
    workflows: {
      group: 'settings',
      read: () => workflows.syncItems(),
      // A deletion waits until the run can still be stopped or inspected here.
      apply: (set, del, ctx) => workflows.applySynced(set, del.filter((id) => !runner.busy(id)), ctx),
    },
    schedules: {
      group: 'settings',
      read: () => schedules.syncItems(),
      apply: (set, del, ctx) => schedules.applySynced(set as Record<string, Schedule>, del, ctx),
    },
    signature: {
      group: 'settings',
      read: () => {
        const t = mtimeOf(google.signatureFile);
        // Not set on this computer: nothing to give, so it does not replace one set elsewhere.
        if (!t) return { items: {} };
        return { items: { signature: google.signature() }, times: { signature: t } };
      },
      apply: (set) => {
        const s = set.signature as Signature | undefined;
        if (!s) return [];
        google.setSignature(s);
        return ['signature'];
      },
    },
    // After the instances (see the order in devices.ts): a team needs its manager's instance.
    teams: {
      group: 'instances',
      read: () => teams?.syncItems() ?? null,
      hashOf: (v) => ({ ...(v as Record<string, unknown>), cwd: undefined }),
      apply: (set, del, ctx) => (teams ? teams.applySynced(set, del, ctx) : []),
    },
    // After the instances too: a shared chat needs the instances it is between.
    chats: {
      group: 'instances',
      read: () => chats?.syncItems() ?? null,
      apply: (set, del) => (chats ? chats.applySynced(set, del) : []),
    },
    // Own LLMs without their keys: a key stays on the computer it was entered on.
    llms: {
      group: 'settings',
      read: () => llms?.syncItems() ?? null,
      apply: (set, del) => (llms ? llms.applySynced(set, del) : []),
    },
    // iMonitoring tenants without their keys (see IMonitoringManager.syncItems).
    imonitoring: {
      group: 'settings',
      read: () => imon?.syncItems() ?? null,
      apply: (set, del) => (imon ? imon.applySynced(set, del) : []),
    },
    groups: {
      group: 'instances',
      read: () => groups.syncItems(mtimeOf(path.join(hubDir, 'groups.json'))),
      apply: (set, del) => {
        const done = groups.applySynced(set, del);
        if (done.length) send('hub:groupInfo', groups.all());
        return done;
      },
    },
    instances: {
      group: 'instances',
      read: () => manager.syncItems(),
      hashOf: (v) => ({ ...(v as Record<string, unknown>), cwd: undefined }),
      apply: (set, del, ctx) => manager.applySynced(set as Parameters<SessionManager['applySynced']>[0], del, ctx),
    },
  };
}

function hooksState(): HooksState {
  return { ...getHooksState(), serverError: hookServerError, disabled: !!prefs.data.hooksDisabled, settingsPath: SETTINGS_PATH };
}

// Development aid: IAGENTHUB_USER_DATA and IAGENTHUB_DATA_DIR run a separate test copy next to the real one.
if (process.env.IAGENTHUB_USER_DATA) app.setPath('userData', process.env.IAGENTHUB_USER_DATA);
if (worker) {
  try {
    app.setPath('sessionData', service.sessionDir());
  } catch {
    app.exit(1);
  }
  app.disableHardwareAcceleration();
}
registerMediaScheme();

/** The Windows installer starts the app with this before an update: the open copy closes the normal way and keeps which instances were open. */
const QUIT_FOR_UPDATE = '--quit-for-update';
const quitForUpdate = process.argv.includes(QUIT_FOR_UPDATE);

if (webCommand) {
  // A command in the terminal of a server, next to the copy that runs: no window, no chats.
  void app.whenReady().then(runWebCommand).then((code) => app.exit(code), () => app.exit(1));
} else if ((!worker && !app.requestSingleInstanceLock({ quitForUpdate })) || quitForUpdate) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv, data) => {
    if ((data as { quitForUpdate?: boolean } | null)?.quitForUpdate || argv.includes(QUIT_FOR_UPDATE)) {
      if (manager) closeChats(true);
      quitting = true;
      app.quit();
      return;
    }
    focusWindow();
  });
  app.whenReady().then(init).catch((e) => {
    if (worker) {
      // Also for the journal of the service (journalctl), where one looks first on a server.
      console.error('iAgentHub could not start:', (e as Error)?.stack ?? e);
      try { if (service.installed()) service.recordStart((e as Error).message); } catch { /* OS restart still applies. */ }
    } else dialog.showErrorBox('Could not start iAgentHub', (e as Error).message);
    app.exit(1);
  });
  if (!isMac) app.on('web-contents-created', (_e, contents) => {
    contents.on('before-input-event', (e, input) => {
      if (input.type === 'keyDown' && input.control && !input.alt && !input.shift && input.key.toLowerCase() === 'q') {
        e.preventDefault();
        if (!input.isAutoRepeat) app.quit();
      }
    });
  });
  if (!worker) app.on('window-all-closed', () => app.quit());
  else process.on('SIGTERM', () => app.quit());
  app.on('before-quit', (e) => {
    if (!quitting && !runtime.restarting && !confirmQuit()) {
      e.preventDefault();
      return;
    }
    tray?.destroy();
    tray = undefined;
    quitting = true;
    manager?.killAll();
    devices?.stop();
  });
}

/**
 * The portable exe unpacks itself into a new Temp folder every run, so a Start menu or taskbar pin
 * made for it points at a folder that is gone next time and shows a blank icon. Keep a Start menu
 * shortcut that points at the portable exe itself, with its icon and the app id, so pins keep working.
 * A shortcut made by the installer (pointing outside Temp at an exe that exists) is left alone.
 */
/** Windows groups windows and picks the taskbar icon by this id; a copy run from source gets its own. */
const APP_ID = app.isPackaged ? 'app.iagenthub' : 'app.iagenthub.dev';

function keepPortableShortcut() {
  const exe = process.env.PORTABLE_EXECUTABLE_FILE;
  if (process.platform !== 'win32' || !exe || process.env.IAGENTHUB_USER_DATA) return;
  const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'iAgentHub.lnk');
  const want = { target: exe, cwd: path.dirname(exe), icon: exe, iconIndex: 0, appUserModelId: APP_ID, description: 'iAgentHub' };
  try {
    if (fs.existsSync(lnk)) {
      let cur: Electron.ShortcutDetails = { target: '' };
      try {
        cur = shell.readShortcutLink(lnk);
      } catch {
        /* unreadable: write it again */
      }
      const target = cur.target || '';
      if (target.toLowerCase() === exe.toLowerCase() && cur.appUserModelId === want.appUserModelId) return;
      const unpacked = /[\\/]temp[\\/]/i.test(target) || target.toLowerCase() === process.execPath.toLowerCase();
      if (fs.existsSync(target) && !unpacked && target.toLowerCase() !== exe.toLowerCase()) return;
    }
    shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'replace' : 'create', want);
  } catch (e) {
    console.error('[shortcut]', e);
  }
}

function dailyOf(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Not a day.');
  return buildDaily(day, manager.list(), fullPrefs().projectsRoot);
}

async function attachWindow() {
  const channel = await runtime.attach(setLogin);
  if (!channel) return;
  app.setAppUserModelId(APP_ID);
  refreshPath();
  handleMediaScheme();
  const handlers: Handlers = new Map();
  installQuestions(handlers, async (options) => {
    if (!win || win.isDestroyed()) throw new Error('Window closed.');
    focusWindow();
    return dialog.showMessageBox(win, options);
  });
  handlers.set('focus', focusWindow);
  handlers.set('select', selectChat);
  handlers.set('front', sendFront);
  handlers.set('notice', showNotice);
  handlers.set('open', (p: string) => shell.openPath(p));
  handlers.set('file', openInWindow);
  handlers.set('send', (name, ...args) => {
    if (name === 'hub:prefs') {
      windowPrefs = args[0];
      if (win) applyBackground();
    }
    if (name === 'hub:sessions') windowSessions = args[0];
    if (name === 'hub:remoteChats') remoteWaiting = args[0].filter((c: { status: string }) => c.status === 'waiting').length;
    if (name === 'hub:access') accessWaiting = new Set((args[0] as AccessState).pending.map((r) => r.hubId));
    if (['hub:sessions', 'hub:remoteChats', 'hub:access'].includes(name)) updateTray();
    send(name, ...args);
  });
  client = new Link(channel, handlers, () => {
    if (!quitting) runtime.connectionLost();
  });
  windowPrefs = await client.call<Prefs>('hub:prefs');
  windowSessions = await client.call<HubSession[]>('hub:list');
  handlers.get('send')!('hub:remoteChats', await client.call('hub:remoteChats'));
  const focus = () => setImmediate(() => client?.event('desktop:focus', anyFocused()));
  app.on('browser-window-focus', focus);
  app.on('browser-window-blur', focus);
  registerIpc();
  buildMenu();
  applyBackground();
  createWindow();
  win!.webContents.once('did-finish-load', () => client?.event('desktop:ready'));
  app.on('activate', focusWindow);
}

async function init() {
  openVault();
  if (!worker && service.installed()) return attachWindow();
  const key = worker ? await service.workerKey() : undefined;
  const hooks: HookHandlers = { onEvent: () => {} };
  hookServerError = await runtime.reserve(hooks);
  microsoft = new MicrosoftManager();
  // First, so every call from the window is timed and a freeze is noted with what ran then.
  startLog(() => {
    const all = manager?.list() ?? [];
    return `Instances: ${all.filter((s) => s.alive).length} running, ${all.filter((s) => s.status === 'working').length} working. Terminal output in the last 10 s: ${Math.round(recentOutput() / 1024)} KB.`;
  });
  app.setAppUserModelId(APP_ID);
  if (worker) {
    // A corrupted engine must not keep accepting work after an uncaught exception.
    process.once('uncaughtException', (e) => {
      console.error('iAgentHub stopped unexpectedly:', e?.stack ?? e);
      try { service.recordStart('The worker stopped unexpectedly. Check the app log.'); } finally { app.exit(1); }
    });
  }
  keepPortableShortcut();
  // Electron may write its own shortcut to the unpacked copy (for notifications); put ours back.
  for (const ms of [8000, 60000]) setTimeout(keepPortableShortcut, ms);
  setInterval(keepPortableShortcut, 15 * 60000);
  handleMediaScheme();
  void cleanPasted();
  const userData = app.getPath('userData');
  fs.mkdirSync(userData, { recursive: true });
  // The app folder only remembers where the data folder is; everything else lives in the data folder.
  locationFile = path.join(userData, 'location.json');
  let dataDir = process.env.IAGENTHUB_DATA_DIR || defaultDataDir();
  try {
    const loc = JSON.parse(fs.readFileSync(locationFile, 'utf8')) as { dataDir?: string };
    if (loc.dataDir && !process.env.IAGENTHUB_DATA_DIR) dataDir = loc.dataDir;
    if (worker && (!loc.dataDir || process.env.IAGENTHUB_DATA_DIR || !fs.statSync(path.join(dataDir, 'iagenthub')).isDirectory()))
      throw new Error();
  } catch {
    if (worker) throw new Error('The saved data folder is unavailable. Check that it is mounted at boot.');
    /* first run */
  }
  try {
    fs.mkdirSync(dataDir, { recursive: true });
  } catch (e) {
    if (worker) throw new Error('The configured data folder is unavailable.');
    console.error('[storage] data folder unavailable, using app folder', e);
    dataDir = path.join(userData, 'data');
  }
  storage = new StorageManager(dataDir);
  const hubDir = storage.hubDataDir;
  fs.mkdirSync(hubDir, { recursive: true });
  // Earlier versions kept these in the app folder; copy them over once (the originals stay).
  for (const f of ['sessions.json', 'prefs.json']) {
    const from = path.join(userData, f);
    const to = path.join(hubDir, f);
    if (!fs.existsSync(to) && fs.existsSync(from)) fs.copyFileSync(from, to);
  }
  writeLocation(dataDir);
  storage.writeReadme();
  storage.startBackups();
  prefs = new PrefsStore(path.join(hubDir, 'prefs.json'));
  manager = new SessionManager(path.join(hubDir, 'sessions.json'));
  onHostGone((code) => console.error('[terminals] the terminal process ended by itself, code', code));
  // An agent gets the key for servers only when at least one server is allowed for it.
  manager.mayUseServers = (agent) => access.usable(agent) || !!devices?.servedBy('access', agent);
  // Told about iMonitoring only when the user allowed at least one tenant for this agent.
  manager.mayUseMonitoring = (agent) => (imon?.usable(agent) ?? false) || !!devices?.servedBy('imon', agent);
  manager.codexMail = () => (google ? codexMailPrompt(google.signature()) : '');
  manager.managerPrompt = (id) => managerPrompt(!!id && !!teams?.isAuto(id));
  manager.teamAuto = (id) => !!teams?.isAuto(id);
  manager.claudeAuto = () => claudeAuto;
  void runTool('claude', ['--help'], { timeout: 20_000 }).then((x) => (claudeAuto = /"auto"/.test(x))).catch(() => {});
  manager.openChatsPrompt = openChatsPrompt;
  // A chat in No project is told it can be moved into a project when the user asks.
  manager.noProjectPrompt = (cwd) => (inFolder(cwd, path.join(storage.dataDir, 'No project')) ? moveChatPrompt(process.platform === 'win32') : '');
  manager.crossCheckPrompt = (agent, of) => crossChecks?.prompt(agent, of) ?? '';
  manager.schedulesPrompt = schedulesPrompt;
  manager.lineUp = (id, text, from) => {
    try {
      autopilot.add(id, { text, from });
    } catch (e) {
      console.error('[codex] could not line up the instructions', e);
    }
  };
  manager.claudeChrome = () => !!prefs.data.claudeChrome;
  // Own LLMs: Claude Code with another server and model; the browser through Playwright's MCP server, if turned on.
  manager.ownLlm = (id) => {
    const env = llms.envFor(id);
    // The same Playwright browser as Codex: Chrome, or Edge when there is no Chrome. Without either, no browser.
    const browser = llms.get(id)?.browser ? playwrightBrowser() : undefined;
    return { env, mcp: browser ? llms.browserConfig(app.getPath('userData'), playwrightCommand(browser)) : undefined };
  };
  manager.claudeTrust = () => !!prefs.data.claudeTrust;
  manager.geminiApprovals = () => prefs.data.geminiApprovals ?? 'read';

  refreshPath();
  prompts = new PromptStore(path.join(hubDir, 'prompts.json'));
  roles = new RoleStore(path.join(hubDir, 'roles.json'));
  groups = new GroupStore(path.join(hubDir, 'groups.json'));
  llms = new LlmStore(path.join(hubDir, 'llms.json'));
  llms.onChange((l) => send('hub:llms', l));
  dictation = new Dictation(path.join(hubDir, 'dictation.json'));
  dictation.onRun = () => send('hub:dictationStats', dictation.stats());
  // Each has its own permission for the chats of other computers, and a main conversation of its own.
  const phoneFor = (via: ControlVia): PhoneHandlers => ({
    dictationReady: () => dictation.ready(),
    transcribe: (audio, mime, name, seconds) => dictation.transcribe(audio, mime, name, { seconds, from: via }),
    // Chats of other computers that let this computer's Telegram see them come after the ones here.
    list: () => [...manager.list().filter((s) => !s.phoneMain), ...(devices?.controlledChats(via) ?? []).map((x) => controlSession(x.peerId, x.peerName, x.chat))],
    answer: (id, text, allowed) => {
      const r = controlId(id);
      if (r) return allowed() ? devices.controlAnswer(r.peerId, r.id, text, via) : Promise.resolve('refused');
      return answerFrom(id, text, allowed);
    },
    say: (id, text, allowed) => {
      const r = controlId(id);
      if (r) return allowed() ? devices.controlType(r.peerId, r.id, text, true, via) : Promise.resolve(false);
      return sayFrom(id, text, allowed);
    },
    locked: async (id) => {
      if (controlId(id)) return !!devices.controlledChats(via).find((x) => `rc:${x.peerId}:${x.chat.id}` === id)?.chat.locked;
      // Its screen is read a moment after it starts to ask.
      for (let i = 0; i < 8 && !typingHeld(id) && manager.onlyHere(id) === undefined; i++) await new Promise((r) => setTimeout(r, 250));
      return typingLocked(id);
    },
    name: (s) => (controlId(s.id) ? s.name || 'Chat' : displayName(s)),
    where: (s) => (controlId(s.id) ? s.openOn : undefined),
    decide: (id, choice) => {
      const change = imonAsks.get(id);
      if (change) {
        change(choice === 'once' ? 'once' : choice === '30m' ? '30m' : 'deny');
        return true;
      }
      if (!access.isPending(id)) return false;
      access.decide(id, choice);
      return true;
    },
    waits: (id) => imonAsks.has(id) || access.isPending(id),
    choose: (id, option, remember) => (crossChecks ? crossChecks.press(id, option, remember) : 'This no longer waits.'),
    answerOk: (runId, step, yes) => {
      try {
        runner.answerOk(runId, step, yes);
        return undefined;
      } catch (e) {
        return (e as Error).message;
      }
    },
    atShell: (id) => (controlId(id) ? !!devices.controlledChats(via).find((x) => `rc:${x.peerId}:${x.chat.id}` === id)?.chat.atShell : manager.atShell(id)),
    today: async () => dailyText(await dailyOf(localDay(new Date()))),
    projects: async () => (await listProjects(fullPrefs().projectsRoot!)).sort((a, b) => b.mtime - a.mtime).map((p) => ({ name: p.name, path: p.path })),
    ownLlms: () => llms.all().map((l) => ({ id: l.id, name: l.name })),
    startChat: (o) => telegramStart(o),
    movePreview: (id, to) => movePreview(id, to),
    moveChat: (id, to, only) => moveChat(id, to, only),
    // Only a question that may be shown on another computer too; iAgentHub's own questions never.
    question: (id) => {
      if (controlId(id) || remoteApproval(id) || !manager.remoteQuestion(id)) return undefined;
      return manager.managerQuestion(id);
    },
    answerQuestion: (id, question, choice) => manager.answerQuestion(id, question, choice, () => !remoteApproval(id)),
    stop: (id) => !controlId(id) && manager.interrupt(id),
    reopen: reopenChat,
    past: async () => {
      const all = manager.list();
      const known = new Set(all.map((s) => String(s.claudeSessionId).toLowerCase()));
      const project = (cwd: string) => (inFolder(cwd, noProjectDir()) ? undefined : path.basename(cwd));
      const old = await listHistory();
      const mine: PastChat[] = all.filter((s) => s.managed && !s.alive && !s.phoneMain && !s.reviewerOf)
        .map((s) => ({ key: s.id, name: displayName(s), project: project(s.cwd), agent: asAgent(s.agent), at: s.updatedAt, about: s.lastPrompt, last: s.lastAssistant ?? s.summary }));
      // Removed from the list, or from a terminal: the conversation is still there.
      const others: PastChat[] = old.filter((h) => !known.has(h.sessionId.toLowerCase()) && !isPhoneMain(h.firstPrompt) && !convList.isHidden(h.agent, h.sessionId, h.mtime))
        .map((h) => ({ key: `h:${h.sessionId}`, name: h.title || h.firstPrompt || path.basename(h.cwd), project: project(h.cwd), agent: asAgent(h.agent), at: h.mtime, about: h.lastPrompt, last: h.summary }));
      return [...mine, ...others].sort((a, b) => b.at - a.at);
    },
    openPast: async (key) => {
      let id = key;
      if (key.startsWith('h:')) {
        const h = (await listHistory()).find((x) => x.sessionId === key.slice(2));
        if (!h) throw new Error('it is not there any more.');
        if (manager.list().some((s) => !s.managed && s.alive && s.claudeSessionId === h.sessionId)) throw new Error('it is open in a terminal.');
        id = manager.resume({ agent: h.agent, claudeSessionId: h.sessionId, cwd: h.cwd, cols: 140, rows: 38 });
      } else if (!manager.list().some((s) => s.id === key && s.managed)) throw new Error('it is not there any more.');
      const ready = await reopenChat(id);
      return { id, ready };
    },
    startIn: (folder, agent, task, files) => phoneStart(folder, agent, task, files),
    giveFiles: async (id, files) => {
      if (controlId(id)) throw new Error('files can not go to a chat on another computer from here yet.');
      return addFiles(manager.filesRoot(), id, files);
    },
    projectOf: (s) => {
      const r = controlId(s.id);
      const name = String(s.cwd ?? '').split(/[\\/]/).filter(Boolean).at(-1);
      if (!name || (r ? name === 'No project' : inFolder(s.cwd, noProjectDir()))) return undefined;
      return r ? { name } : { name, path: path.resolve(s.cwd) };
    },
  });
  const mainFile = path.join(hubDir, 'phone-main.json');
  const mainChats: Partial<Record<ControlVia, { id: string; count: number }>> = {};
  try {
    const j = JSON.parse(fs.readFileSync(mainFile, 'utf8')) as Partial<Record<ControlVia, { id?: unknown; count?: unknown }>>;
    for (const via of ['telegram', 'discord'] as const) if (typeof j[via]?.id === 'string') mainChats[via] = { id: j[via]!.id as string, count: Number(j[via]!.count) || 0 };
  } catch {
    /* none yet */
  }
  const withMain = (via: ControlVia) => {
    const phone = phoneFor(via);
    const talk = new PhoneMain({
      enabled: () => prefs.data.phoneMain !== false && mainConversationHeld(asAgent(fullPrefs().defaultAgent)),
      list: phone.list,
      name: phone.name,
      project: (s) => phone.projectOf(s)?.name,
      projects: phone.projects!,
      look: async (chat, p) => {
        const u = new URL(p, 'http://iagenthub');
        if (u.pathname === '/today') return phone.today();
        const me = manager.list().find((x) => x.id === chat);
        if (!me || !['/notes', '/notes/chats', '/notes/chat', '/notes/projects'].includes(u.pathname)) return 'That can not be looked up here.';
        return (await readNotes(me, u.pathname, u.searchParams)).text;
      },
      create: (prompt) => {
        const agent = asAgent(fullPrefs().defaultAgent);
        return manager.create({ cwd: noProjectDir(), agent, model: agent === 'claude' ? 'sonnet' : undefined, name: `Main conversation (${via === 'telegram' ? 'Telegram' : 'Discord'})`, prompt, phoneMain: true, cols: 140, rows: 38 });
      },
      find: (id) => manager.list().find((x) => x.id === id && x.phoneMain),
      say: (id, text) => manager.say(id, text),
      reopen: phone.reopen,
      interrupt: (id) => void manager.interrupt(id),
      close: (id) => manager.kill(id),
      remove: (id) => manager.remove(id),
      saved: () => mainChats[via],
      save: (v) => {
        mainChats[via] = v;
        fs.writeFile(mainFile, JSON.stringify(mainChats), () => {});
      },
    });
    phoneMains.push(talk);
    return { ...phone, main: (text: string) => talk.ask(text) };
  };
  telegram = new TelegramManager(path.join(hubDir, 'telegram.json'), withMain('telegram'));
  discord = new DiscordManager(path.join(hubDir, 'discord.json'), withMain('discord'));
  discord.on('changed', (d: DiscordState) => send('hub:discord', d));
  discord.on('linked', (who: string, server: string) => {
    showNotice('Discord linked', `${who} can now talk to your chats in the server ${server}. If this was not you, press Remove in Settings → Discord.`);
  });
  telegram.on('changed', (t: TelegramState) => send('hub:telegram', t));
  // Linking lets that chat type into the terminals, so say so where the user sees it.
  telegram.on('linked', (who: string) => {
    showNotice('Telegram linked', `${who} can now get messages and answer instances. If this was not you, press Forget in Settings → Telegram.`);
  });
  updates = new UpdateChecker(() => prefs.data.checkUpdates !== false);
  updates.on('changed', (u) => send('hub:update', u));
  codexUpdates = new CodexUpdater({
    enabled: () => prefs.data.checkUpdates !== false,
    openCodex: () => manager.list().filter((s) => s.managed && s.alive && s.agent === 'codex').length,
    versionFile: path.join(CODEX_HOME, 'version.json'),
    stateFile: path.join(hubDir, 'codex-update.json'),
  });
  codexUpdates.on('changed', (u) => send('hub:codexUpdate', u));
  // Each new Codex version is told once, also when the window is in the back.
  codexUpdates.on('notify', (u) => {
    if (worker || prefs.data.notifications === false || !Notification.isSupported()) return;
    const n = new Notification({ title: `Codex ${u.latest} is available`, body: `You have ${u.installed}. Update it in iAgentHub: Settings → Updates.` });
    n.on('click', () => {
      focusWindow();
      sendFront('hub:menu', 'updates');
    });
    n.show();
  });
  // Started again after an update, the start at sign-in points at this copy of the app.
  applyOpenAtLogin();
  const localRuns = path.join(userData, 'workflow-runs.json');
  workflows = new WorkflowStore(path.join(hubDir, 'workflows.json'), localRuns);
  workflows.on('changed', (state) => send('hub:workflows', state));
  // A restart stops a workflow; the chat of one of its steps does not go on alone.
  manager.mayGoOn = (id) => !workflows.state().runs.some((r) => r.reason === 'Stopped by a restart.' && r.steps.some((x) => x.chatId === id));
  runner = new WorkflowRunner(workflows, {
    devices: () => devices,
    sessions: manager,
    quitting: () => quitting,
    approval: approvalReason,
    checkAgent: (agent) => {
      if (agent === 'codex' && !codexCommand()) throw new Error('Install Codex before running this step.');
      if (agent === 'gemini' && !geminiCommand()) throw new Error('Install Gemini before running this step.');
    },
    route: (prompt, cwd) => previewRoute(prompt, cwd, true),
    ask: (w, n, cwd, message, current, route) => {
      const ask = async () => {
        if (!current()) return false;
        const step = w.steps[n - 1];
        if (step.kind !== 'agent') return false;
        focusWindow();
        const target = step.peerId ? devices.getState().peers.find((p) => p.id === step.peerId) : undefined;
        const where = step.peerId ? ' on ' + (target?.name || 'unavailable computer') : '';
        const result = await askHere({
          type: 'question',
          title: 'Run this step?',
          message: `${w.name} · Step ${n} · ${route?.agent ? 'Auto: ' + AGENT_LABEL[route.agent] : agentChoiceLabel(step.agent)}${where}`,
          detail: `${step.sameAs ? 'Chat from step ' + step.sameAs : 'New chat'} · ${step.model || 'Default model'}\n${cwd}\n\n${route ? route.reason + '\n\n' : ''}${message}`,
          buttons: ['Run step', 'Stop workflow'], defaultId: 1, cancelId: 1, noLink: true,
        }, current, Infinity);
        return result.response === 0;
      };
      // A detached workflow can wait for sign-in without holding up hook requests.
      if (worker) return ask();
      const pending = askChain.then(ask, ask);
      askChain = pending.catch(() => undefined);
      return pending;
    },
    notice: workflowNotice,
    imon: async (apiPath, tenant, label) => {
      if (!imon) throw new Error('iAgentHub is still starting.');
      // A workflow reads with the rights of an agent iMonitoring is allowed for here.
      const agent = AGENT_KINDS.find((x) => imon!.usable(x));
      if (!agent) throw new Error('Connect iMonitoring in Settings → iMonitoring and allow it for an agent.');
      const [route, query = ''] = apiPath.split(/\?(.*)/s);
      const r = await imon.handle({ route: '/imon' + route, query, tenant, agent, instance: label });
      if (r.status !== 200) throw new Error(`iMonitoring answered ${r.status}: ${r.text.slice(0, 300)}`);
      return r.text;
    },
    fetchUrl: (url) => workflowFetch(url, HOOK_PORT),
    note: (cwd, text, label) => {
      notes.add(cwd, text.slice(0, 4000), { device: label });
    },
    server: async (hubId, label, server, command, timeout, ask, current) => {
      const target = await access.serverFor(server);
      if ('error' in target) return { status: 403, text: target.error };
      return access.run(hubId, label, target.kind, target.id, { command, timeout, ask, current }, target.agent);
    },
    withdraw: (hubId, command) => access.withdraw(hubId, command),
    http: (req) => workflowRequest(req, HOOK_PORT),
    ended: (hubId) => access.revokeInstance(hubId),
    role: (id) => {
      const r = roles.get(id);
      return r ? { name: r.name, text: r.instructions, readOnly: r.readOnly, agent: r.agent, model: r.model || undefined } : undefined;
    },
    snapshotTarget: (server) => access.snapshotTarget(server),
    snapshot: (hubId, label, target, action, name, current, ask) => access.snapshotCall(hubId, label, target, action, name, current, ask),
    askOk: (r) => {
      workflowNotice(`${r.workflow} · Step ${r.step} waits for your OK`, r.message, false);
      void telegram.askOk(r, anyFocused());
      void discord.askOk(r, anyFocused());
    },
    closeOk: (runId, step, result) => {
      telegram.closeOk(runId, step, result);
      discord.closeOk(runId, step, result);
    },
  });
  setInterval(() => runner.tick(), 5000).unref();
  const localTriggers = path.join(userData, 'workflow-schedules.json');
  schedules = new ScheduleManager(path.join(hubDir, 'schedules.json'), runSchedule, {
    file: localTriggers,
    get: (id) => workflows.get(id),
  });
  schedules.on('failed', (s: Schedule, why: string) => {
    if (s.workflowId) workflowNotice(s.name, why, false);
  });
  notes = new ProjectNotes(path.join(hubDir, 'project-notes.json'));
  notes.on('changed', () => send('hub:projectNotes', notes.groups()));
  schedules.on('changed', (l: Schedule[]) => send('hub:schedules', l));
  // Missed while iAgentHub was not running: the user is told and can start them (the main window shows them too).
  schedules.on('missed', (list: Schedule[]) => {
    if (worker || !Notification.isSupported()) return;
    const n = new Notification({
      title: list.length === 1 ? `Missed: ${list[0].name}` : `${list.length} scheduled tasks were missed`,
      body: 'iAgentHub was not running at their time. Open iAgentHub to start them now or let them wait for their next time.',
    });
    liveNotifications.add(n);
    n.on('click', () => {
      focusWindow();
      liveNotifications.delete(n);
    });
    n.on('close', () => liveNotifications.delete(n));
    n.show();
  });
  schedules.on('arrived', (s: Schedule, from: string) => {
    showNotice('New scheduled task on this computer', `${s.name || s.task.slice(0, 60)}, added on ${from}. See Workflows → Scheduled tasks.`);
  });
  schedules.on('started', (s: Schedule, id: string) => {
    // A workflow run id is never a chat id or a server grant.
    if (s.workflowId) return;
    // Which task started an instance, for a time the user approved ahead for that task (Settings → Server access).
    scheduleRuns.set(id, { id: s.id, name: s.name });
    const inst = manager.list().find((x) => x.id === id);
    if (inst) toPhones(inst, 'scheduled', `Scheduled task started: ${s.name}`, s.task);
    if (worker || !wantsNotice('scheduled') || !Notification.isSupported()) return;
    const n = new Notification({ title: 'Scheduled task started', body: s.name });
    liveNotifications.add(n);
    n.on('click', () => {
      focusWindow();
      selectChat(id);
      liveNotifications.delete(n);
    });
    n.on('close', () => liveNotifications.delete(n));
    n.show();
  });
  convList = new ConvList(path.join(hubDir, 'conversations.json'));
  access = new AccessManager(hubDir, userData);
  access.defaultAgents = serverAgents;
  if (!app.isPackaged && process.env.IAGENTHUB_TEST_RDM_LIST) access.fakeList = process.env.IAGENTHUB_TEST_RDM_LIST;
  access.agentOf = (hubId) => manager.list().find((x) => x.id === hubId)?.agent ?? 'claude';
  access.scheduleOf = (hubId) => scheduleRuns.get(hubId)?.id;
  access.scheduleName = (id) => schedules.all().find((x) => x.id === id)?.name;
  access.fillAgents(serverAgents());
  imon = new IMonitoringManager(path.join(hubDir, 'imonitoring.json'));
  imon.on('changed', (st) => send('hub:imonitoring', st));
  imon.asker = askMonitoringChange;
  const triggerFile = path.join(userData, 'workflow-triggers.json');
  workflowTriggers = new WorkflowTriggerManager(triggerFile, workflows, runner, imon, HOOK_PORT);
  // Looking into problems by itself: iAgentHub reads iMonitoring when it is time, and a new problem opens a chat that only reads.
  setInterval(() => void watchMonitoring(), 60_000).unref();
  setTimeout(() => void watchMonitoring(), 20_000).unref();
  google = new GoogleManager(hubDir);
  // Other computers of the user: kept in the app folder, because the data folder could be shared or moved.
  devices = new DeviceManager(userData, {
    chats: sessionChats(manager, { add: (id, q) => autopilot.add(id, q) }, remoteApproval, displayName, (agent) => {
      if (agent === 'codex' && !codexCommand()) throw new Error('Codex is not installed on the other computer.');
      if (agent === 'gemini' && !geminiCommand()) throw new Error('Gemini is not installed on the other computer.');
    }),
    openConversations: () => manager.openConversations(),
    closeConversation: (kind, id) => manager.closeConversation(kind, id),
    busyConversation: (kind, id) => manager.busyConversation(kind, id),
    reopenConversation: (kind, id, goOn) => manager.reopenConversation(kind, id, goOn),
    localProjects: () => [...new Set([...manager.list().map((s) => s.cwd), prefs.data.lastCwd ?? ''].filter(Boolean))],
    projectsRoot: () => prefs.data.projectsRoot || defaultProjectsRoot(),
    changedFiles: (kind, id) => manager.changedFilesOf(kind, id),
    placesCame: (peerId, name, places, got) => manager.setOrigins(peerId, name, places, got),
    settle: async (kind, id) => {
      const s = manager.list().find((x) => x.managed && asAgent(x.agent) === kind && x.claudeSessionId?.toLowerCase() === id);
      return !!s && !!(await chatPlace(s.id)).ask;
    },
    conversationsChanged: () => {
      clearHistoryCache();
      send('hub:sessions', sessionsForWindow());
    },
    deletedHere: (key) => convList.wasDeleted(key),
    collections: syncCollections(hubDir),
  });
  manager.openElsewhere = (id) => devices.openOn(id);
  manager.computer = () => devices.name;
  schedules.device = devices.id;
  devices.on('changed', (st) => send('hub:devices', st));
  wireMainComputer();
  devices.on('remote-chats', () => {
    runner.onRemoteChats();
    updateTray();
    send('hub:remoteChats', devices.remoteChats());
  });
  devices.on('remote-wraps', () => send('hub:remoteWraps', devices.remoteWraps()));
  devices.on('remote-waiting', (device: string, reason: string) => {
    if (wantsNotice('waiting')) showNotice(`A chat on ${device} needs you`, reason);
  });
  devices.on('presence', () => send('hub:sessions', sessionsForWindow()));
  devices.on('notice', (text: string) => {
    showNotice('iAgentHub devices', text);
  });
  usage = new UsageTracker(hubDir, userData);
  routerHistory = new RouterHistoryStore(path.join(userData, 'router-history.json'));
  manager.on('chatResult', (s: HubSession, result: RouterResult) => {
    if (!quitting && routerProject(s.cwd)) routerHistory.record(s.cwd, asAgent(s.agent), result);
  });
  usage.on('changed', (u) => send('hub:usage', u));
  usage.on('window', (sid: string, size: number) => manager.setWindow(sid, size));
  undo = new UndoStore(path.join(userData, 'undo'), (f) => shell.trashItem(f));
  manager.undo = undo;
  autopilot = new Autopilot(manager, () => usage.state(), {
    created: (id) => selectChat(id),
    name: displayName,
    handover: () => prefs.data.limitHandover ?? 'off',
    agentReady: (a) => (a === 'codex' ? !!codexCommand() : a === 'gemini' ? !!geminiCommand() : true),
    llmName: (model) => {
      const id = llmIdOf(model);
      return id ? llms.get(id)?.name : undefined;
    },
    notice: (title, body, id) => {
      if (worker || prefs.data.notifications === false || !Notification.isSupported()) return;
      const n = new Notification({ title, body });
      liveNotifications.add(n);
      n.on('click', () => {
        focusWindow();
        selectChat(id);
        liveNotifications.delete(n);
      });
      n.on('close', () => liveNotifications.delete(n));
      n.show();
    },
  });
  teams = new TeamManager(path.join(hubDir, 'teams.json'), {
    sessions: manager,
    reopen: (id) => reopenForMessage(id),
    queue: (id, text, from) => {
      try {
        autopilot.add(id, { text, from });
      } catch (e) {
        console.error('[teams] could not line up a message', e);
      }
    },
    codexInstalled: () => codexInstalled,
    geminiInstalled: () => geminiInstalled,
    codexModelsFile: path.join(CODEX_HOME, 'models_cache.json'),
    usage: () => usage.state(),
    ownLlms: () => llms.all(),
    interrupt: (id) => manager.interrupt(id),
    question: (id) => manager.managerQuestion(id),
    answer: (id, question, choice, allowed) => manager.answerQuestion(id, question, choice, () => allowed() && !remoteApproval(id), true),
    ownQuestion: (id) => !!remoteApproval(id),
    servers: () => access.teamServers(),
    checkServers: (ids) => access.checkForTeam(ids),
    notice: (title, body, id) => {
      if (worker || prefs.data.notifications === false || !Notification.isSupported()) return;
      const n = new Notification({ title, body });
      liveNotifications.add(n);
      n.on('click', () => {
        focusWindow();
        selectChat(id);
        liveNotifications.delete(n);
      });
      n.on('close', () => liveNotifications.delete(n));
      n.show();
    },
  });
  access.teamScope = (hubId) => {
    const a = teams.autoOf(hubId);
    return a && { name: a.team.name, servers: a.team.auto?.servers ?? [] };
  };
  teams.on('needsUser', (s: HubSession, title: string, body: string) => tellUser(s, 'waiting', title, body));
  teams.on('changed', (t) => {
    send('hub:teams', t);
    devices?.pushWraps();
  });
  devices.wraps = {
    list: () =>
      teams.all().flatMap((t) => {
        if (!t.wrap) return [];
        const c = crossChecks?.list().find((x) => x.author === t.managerId && x.at >= t.wrap!.at && (x.status === 'checking' || x.status === 'failed'));
        return [
          {
            id: t.id,
            name: t.name,
            step: t.wrap.step,
            note: t.wrap.note,
            manager: t.managerId,
            check: c ? { status: c.status as 'checking' | 'failed', at: c.at, what: c.what, by: c.reviewerAgent, answer: c.status === 'failed' ? c.answer?.slice(0, 20_000) : undefined } : undefined,
            chats: manager.list().filter((s) => s.managed && s.alive && s.team?.id === t.id).map((s) => s.id),
          },
        ];
      }),
    missing: (id) => teams.missing(id),
    start: (id) => teams.wrapUp(id),
    stop: (id) => void teams.wrapStop(id),
    anyway: (id, at) => {
      const author = teams.managerOf(id);
      if (!crossChecks?.list().some((c) => c.author === author && c.at === at && (c.status === 'checking' || c.status === 'failed'))) throw new Error('That check is over already. Look at what it says now.');
      crossChecks.anyway(author);
    },
  };
  openChats = new OpenChats({
    devices,
    sessions: manager,
    queue: (id, text, from) => {
      try {
        autopilot.add(id, { text, from });
      } catch (e) {
        console.error('[chats] could not line up a message', e);
      }
    },
    interrupt: (id) => manager.interrupt(id),
    models: () => teams.models(),
    codexInstalled: () => codexInstalled,
    geminiInstalled: () => geminiInstalled,
    ask: (a, openerId) => askOpenChat(a, openerId),
    reopen: (id) => reopenForMessage(id),
    goesOn: (id) => autopilot.pause(id, false),
  });
  crossChecks = new CrossChecks({
    enabled: () => !!prefs.data.crossCheck,
    by: () => prefs.data.crossCheckBy,
    askAt: () => prefs.data.crossCheckLimit ?? ASK_AT,
    load: (agent) => limitUsed(usage.state(), agent),
    models: () => teams.models(),
    interrupt: (id) => manager.interrupt(id),
    answer: (s) => manager.lastWritten(s.id),
    sessions: manager,
    reopen: (id) => reopenForMessage(id),
    file: path.join(hubDir, 'crosscheck.json'),
    queue: (id, text, from) => {
      try {
        autopilot.add(id, { text, from });
      } catch (e) {
        console.error('[cross-check] could not line up a message', e);
      }
    },
    codexInstalled: () => codexInstalled,
    geminiInstalled: () => geminiInstalled,
    notes: (cwd) => notes.answer(cwd),
    gh: (cwd, args) => runTool('gh', args, { cwd, timeout: 20_000 }),
    name: displayName,
    notify: (title, body, id) => {
      if (worker) {
        waitingOnDesktop('Cross-check');
        return showNotice(title, body);
      }
      if (!Notification.isSupported()) return;
      const n = new Notification({ title, body });
      liveNotifications.add(n);
      n.on('click', () => {
        focusWindow();
        selectChat(id);
        liveNotifications.delete(n);
      });
      n.on('close', () => liveNotifications.delete(n));
      n.show();
    },
  });
  // Letting work out without a check, or choosing who checks, is a decision of the user like a server approval: same setting, same rules.
  crossChecks.on('ask', (a: CheckAsk) => {
    void telegram.askChoice(a, anyFocused());
    void discord.askChoice(a, anyFocused());
  });
  crossChecks.on('asked', (id: string, result: string) => {
    telegram.closeChoice(id, result);
    discord.closeChoice(id, result);
  });
  crossChecks.on('changed', (c) => {
    devices.chatsChanged();
    devices.pushWraps();
    send('hub:crossChecks', c);
  });
  manager.on('agentCommand', (id: string, command: string) => void crossChecks?.onCommand(id, command).catch((e) => console.error('[cross-check]', e)));
  chats = new ChatManager(path.join(hubDir, 'chats.json'), {
    sessions: manager,
    queue: (id, text, from) => {
      try {
        autopilot.add(id, { text, from });
      } catch (e) {
        console.error('[chats] could not line up a message', e);
      }
    },
    name: displayName,
  });
  chats.on('changed', (c) => send('hub:chats', c));
  void codexState()
    .then((c) => (codexInstalled = c.installed))
    .catch(() => {});
  geminiInstalled = !!geminiCommand();
  keepGeminiHooks();
  usage.on('available', () => {
    if (worker || prefs.data.notifications === false || !Notification.isSupported()) return;
    const n = new Notification({ title: 'Claude is available again', body: 'The usage limit has reset. You can continue.' });
    liveNotifications.add(n);
    n.on('click', () => {
      focusWindow();
      liveNotifications.delete(n);
    });
    n.on('close', () => liveNotifications.delete(n));
    n.show();
  });
  const statusSettings = usage.launchSettings();
  if (statusSettings) process.env.IAGENTHUB_SETTINGS = statusSettings;
  else delete process.env.IAGENTHUB_SETTINGS;
  access.on('changed', (st: AccessState) => {
    accessWaiting = new Set(st.pending.map((r) => r.hubId));
    devices?.sendServices();
    syncAccounts();
    devices?.sendPending();
    devices.chatsChanged();
    updateTray();
    send('hub:access', st);
  });
  access.on('answered', (id: string, choice: AccessChoice) => {
    void telegram.closeApproval(id, choice);
    void discord.closeApproval(id, choice);
  });
  // The page to sign in to a Devolutions Server opens where the user is; done there, iAgentHub comes back to the front.
  access.on('signInLink', (url: string) => void openPage(url).catch(() => {}));
  access.on('signedIn', () => {
    if (!key && !fromAfar()) focusWindow();
  });
  access.on('snapshotsLeft', (text: string) => {
    showNotice('Snapshots were kept', text.slice(0, 250));
  });
  access.on('request', (r: AccessRequest) => {
    routeAccess([telegram, discord], r, anyFocused(), worker && !runtime.attached(), () => waitingOnDesktop('Server access'));
    if (worker) showNotice('Server access', 'Open iAgentHub to answer a server access request.');
    if (!win?.isFocused()) win?.flashFrame(true);
    if (!anyFocused()) playAlert('access');
    if (!worker && Notification.isSupported()) {
      const n = new Notification({ title: `${AGENT_LABEL[asAgent(r.agent ?? manager.list().find((x) => x.id === r.hubId)?.agent)]} asks to use a server`, body: `${r.instance} wants to use ${r.entryName}. Open iAgentHub to answer.` });
      liveNotifications.add(n);
      n.on('click', () => {
        focusWindow();
        liveNotifications.delete(n);
      });
      n.on('close', () => liveNotifications.delete(n));
      n.show();
    }
  });
  /** A team that works on its own: what is outside its project is refused, and so is what would ask the user, who is not there. */
  const hubGuard = (p: HookPayload, hubId: string): Guarded | null | Promise<Guarded | null> => {
    const own = hubId ? teams?.autoOf(hubId) : undefined;
    const s = own && manager.list().find((x) => x.id === hubId);
    if (!own || !s) return usualGuard(p, hubId);
    const why = teamRefuses(String(p.tool_name ?? ''), (p.tool_input ?? {}) as Record<string, unknown>, typeof p.cwd === 'string' ? p.cwd : undefined, {
      team: own.team.name,
      home: s.worktreePath || s.cwd,
      project: own.team.cwd,
      siblings: manager.list().filter((x) => x.id !== hubId && x.team?.id === own.team.id && x.worktreePath).map((x) => x.worktreePath!),
      also: [path.join(os.homedir(), '.claude', 'plans'), path.join(os.homedir(), '.claude', 'projects'), geminiBrainDir()],
      others: [...new Set([...manager.list().map((x) => x.cwd), prefs.data.lastCwd ?? ''].filter((x) => x && path.isAbsolute(x) && !isNetworkPath(x)))],
      manager: own.manager,
      mayPush: own.team.wrap?.step === 'manager' && !own.team.wrap.again,
    });
    if (why) return { decision: 'deny', reason: why };
    return Promise.resolve(usualGuard(p, hubId)).then((g) =>
      g?.decision === 'ask' ? { decision: 'deny', reason: `iAgentHub: this needs the user, and the team "${own.team.name}" works on its own. Leave it, go on with the rest, and write it in your report for the user. (${g.reason})` } : g,
    );
  };
  const usualGuard = (p: HookPayload, hubId: string): Guarded | null | Promise<Guarded | null> => {
      // Every email Claude writes gets the user's signature, and nothing goes out without the user's OK.
      const tool = String(p.tool_name ?? '');
      const mail = mailWithSignature(tool, (p.tool_input ?? {}) as Record<string, unknown>, google.signature());
      const ms = microsoftGuard(tool, (p.tool_input ?? {}) as Record<string, unknown>, google.signature());
      if (ms) return ms;
      if (mail)
        return {
          decision: 'ask',
          reason: /create_draft$/i.test(tool) ? 'iAgentHub: this saves a Gmail draft with your signature.' : 'iAgentHub: this sends an email with your signature. Check the recipients, subject and text first.',
          updatedInput: mail,
        };
      const g = guardToolUse(p, [...service.protectedWorkerFiles(), ...webFiles(), ...access.protectedFiles(), ...(imon?.protectedFiles() ?? []), ...['telegram.json', 'discord.json', 'llms.json'].map((f) => path.join(storage.hubDataDir, f)), triggerFile, triggerFile + '.tmp'], [
        ...['prefs.json', 'phone-main.json', 'teams.json', 'chats.json', 'conversations.json', 'workflows.json', 'schedules.json', 'roles.json'].map((f) => path.join(storage.hubDataDir, f)),
        localRuns, localTriggers,
      ]);
      // A refusal ends it here; a question still lets the checks below refuse, so the strictest answer wins.
      if (g?.decision === 'deny' || !crossChecks) return g;
      // A task at a set time goes to iAgentHub, where it outlives this terminal.
      if (tool === 'CronCreate' && hubId && manager.list().some((x) => x.id === hubId && x.managed && !x.reviewerOf && !x.phoneMain)) {
        const why = cronCreateGuard((p.tool_input ?? {}) as Record<string, unknown>);
        if (why) return { decision: 'deny', reason: why };
      }
      // Cross-check: the chat that checks only reads, and the one that wrote waits for it before a push or deploy.
      const c = crossChecks.guard(hubId, tool, (p.tool_input ?? {}) as Record<string, unknown>, typeof p.cwd === 'string' ? p.cwd : undefined);
      if (!g) return c;
      return Promise.resolve(c).then((r) => (r?.decision === 'deny' ? r : g), () => g);
  };
  const handlers: HookHandlers = {
    onEvent: (p, hubId) => {
      if (debug) console.log('[hook]', p.hook_event_name, hubId || '-', p.session_id, p.tool_name ?? '', p.notification_type ?? '');
      guardAskSeen(p, hubId);
      manager.handleHook(p, hubId);
    },
    onOpen: (file, hubId) => {
      const id = hubId && manager.has(hubId) ? hubId : selectedId;
      // A path to another computer is not opened: looking at it would offer the user's sign-in there.
      if (!id || isNetworkPath(file)) return;
      const base = manager.folderOf(id) ?? os.homedir();
      openInWindow(id, path.resolve(base, file));
    },
    // When iAgentHub itself asks the user (an email, a read-only chat, a protected file), the question stays on this
    // computer: a paired computer that may answer the agent's questions must never answer this one.
    // A check that fails (now or later) asks the user, as a question that stays on this computer.
    guard: (p, hubId) => new Promise<Guarded | null>((resolve) => resolve(hubGuard(p, hubId))).catch((e: unknown): Guarded => {
      console.error('[hook] guard failed', e);
      return { decision: 'ask', reason: 'iAgentHub could not check this tool use. Allow it only if you know it is safe.' };
    }).then((g) => {
      if (g?.decision === 'ask' && hubId) {
        waitingOnDesktop('An iAgentHub question');
        guardAsks.set(hubId, String(p.tool_use_id ?? '') || '?');
        devices?.chatsChanged();
      }
      return g;
    }),
    onSchedules: (c) => handleSchedules(c),
    onNotes: (c) => handleNotes(c),
    onLlm: (req, res, route) => bridge(req, res, route, (id) => llms.bridgeTarget(id)),
    onReview: async (c) => {
      const v = c.headers['x-iagenthub-review'];
      const token = String((Array.isArray(v) ? v[0] : v) ?? '').trim();
      if (!crossChecks || !manager.reviewTokenMatches(c.hubId, token)) return { status: 403, text: 'Only a chat started in iAgentHub can ask. Send the headers X-iAgentHub-Id and X-iAgentHub-Review.' };
      return crossChecks.request(c.hubId, c.body);
    },
    onAccess: (c) => handleAccess(c),
    onTeam: (c) => {
      const h = (k: string) => {
        const v = c.headers[k];
        return String((Array.isArray(v) ? v[0] : v) ?? '').trim();
      };
      return teams.handle({ route: c.route, method: c.method, hubId: c.hubId, token: h('x-iagenthub-team'), to: h('x-to'), question: h('x-question'), body: c.body });
    },
    onStatusLine: (body) => usage.report(body),
    onChat: (c) => (chats ? chats.send(c.hubId, c.body, String(c.headers['x-to'] ?? '')) : { status: 503, text: 'iAgentHub is still starting.' }),
    onChats: (c) => {
      if (!openChats) return Promise.resolve({ status: 503, text: 'iAgentHub is still starting.' });
      const v = c.headers['x-iagenthub-chats'];
      if (c.route === '/chats/move') return moveAsked(c.hubId, String((Array.isArray(v) ? v[0] : v) ?? '').trim(), c.method, c.body);
      const to = c.headers['x-to'];
      return openChats.handle({
        route: c.route,
        method: c.method,
        hubId: c.hubId,
        token: String((Array.isArray(v) ? v[0] : v) ?? '').trim(),
        to: String((Array.isArray(to) ? to[0] : to) ?? '').trim(),
        body: c.body,
      });
    },
    onMonitoring: (c) => handleMonitoring(c),
  };
  Object.assign(hooks, handlers);

  if (!prefs.data.hooksDisabled && ownHookPort()) {
    const st = getHooksState();
    if (!st.installed && !st.error) {
      try {
        installHooks();
      } catch (e) {
        console.error('[hooks] install failed', e);
      }
    }
  }

  let changedTimer: NodeJS.Timeout | undefined;
  manager.on('changed', () => {
    keepApprovals();
    if (changedTimer) return;
    changedTimer = setTimeout(() => {
      changedTimer = undefined;
      updateTray();
      send('hub:sessions', sessionsForWindow());
      // Other computers learn right away which conversations are open here.
      devices.sendPresence();
      devices.chatsChanged();
      devices.pushControl();
      devices.pushAlive();
    }, 60);
  });
  // A closed instance goes to the other computers now, not at the next sync.
  let pokeTimer: NodeJS.Timeout | undefined;
  manager.on('status', (s: HubSession) => {
    if (s.status !== 'ended') return;
    devices.endChat(s.id);
    clearTimeout(pokeTimer);
    pokeTimer = setTimeout(() => devices.poke(), 1500);
  });
  let dataLogged = 0;
  manager.on('question', (id: string) => {
    devices.chatStatus(id, false);
    devices.pushControl();
  });
  manager.on('data', (c: DataChunk) => {
    if (debug && dataLogged++ < 60) console.log('[pty]', c.id.slice(0, 8), c.start, JSON.stringify(c.data.slice(0, 120)));
    send('hub:data', c);
  });
  manager.on('reset', (id: string) => {
    devices.endChat(id);
    send('hub:reset', id);
  });
  manager.on('size', (sz: TermSize) => send('hub:size', sz));
  manager.on('status', (s: HubSession, prev: string) => onStatus(s, prev));
  manager.on('codexLimits', (l) => usage.reportCodex(l));
  // Codex plan limits, also from Codex used in the editor or another terminal.
  // Gemini's plan limits, from agy usage, while a Gemini chat runs (and once at start).
  let geminiUsageAt = 0;
  const geminiLimits = () => {
    const running = manager.list().some((s) => s.agent === 'gemini' && s.alive);
    if (!geminiInstalled || (!running && geminiUsageAt)) return;
    geminiUsageAt = Date.now();
    void geminiUsage()
      .then((u) => u && usage.reportGemini(u))
      .catch(() => {});
  };
  setTimeout(geminiLimits, 30_000).unref();
  setInterval(geminiLimits, 5 * 60_000).unref();
  // Tokens used today, from Gemini's conversation files: often while a Gemini chat runs, once in a while otherwise.
  let geminiTokensAt = 0;
  const geminiTokens = () => {
    const running = manager.list().some((s) => s.agent === 'gemini' && s.alive);
    if (!geminiInstalled || (!running && Date.now() - geminiTokensAt < 10 * 60_000)) return;
    geminiTokensAt = Date.now();
    void geminiTokensToday()
      .then((t) => usage.reportGeminiTokens(t))
      .catch(() => {});
  };
  setTimeout(geminiTokens, 15_000).unref();
  setInterval(geminiTokens, 30_000).unref();
  const codexLimits = () => void latestCodexLimits().then((r) => r && usage.reportCodex(r.limits, r.at)).catch(() => {});
  codexLimits();
  setInterval(codexLimits, 90_000).unref();
  // Old Codex conversations are packed; reading their start once now keeps Past conversations quick.
  setTimeout(warmCodexHistory, 20_000).unref();

  registerIpc();
  app.once('will-quit', () => workflowTriggers.stop());
  void workflowTriggers.start();
  if (key) {
    engine!.set('desktop:windows', (extraWindows) => prefs.set({ extraWindows }));
    engine!.set('desktop:notice', () => prefs.set({ backgroundNoticeSeen: true }));
    engine!.set('desktop:read', markRead);
    runtime.listen(hooks, key, () => {
      selectedId = null;
      if (accessWaiting.size || guardAsks.size) waitingOnDesktop('An iAgentHub request');
    });
    hooks.ready = true;
    try {
      const web = await startWeb(engine!, (line) => console.log(line));
      if (web) {
        runtime.listenWeb(web.desktop);
        app.once('will-quit', () => void web.stop());
      }
    } catch (e) {
      // Chats, schedules and the phone go on without the page.
      console.error('[web] not started:', (e as Error).message);
    }
    if (takeReopen()) reopenAll();
    service.recordStart();
    return;
  }
  hooks.ready = true;
  buildMenu();
  applyBackground();
  createWindow();
  app.on('activate', focusWindow);
  if (takeReopen()) {
    reopening = true;
    win?.webContents.once('did-finish-load', () => setTimeout(reopenAll, 400));
  }

  // Development aid: start an instance on launch, e.g. IAGENTHUB_TEST_CREATE='{"cwd":"C:/x","prompt":"..."}'
  const testCreate = process.env.IAGENTHUB_TEST_CREATE;
  if (testCreate) {
    try {
      // One instance, or a list of them: '[{"cwd":"C:/x","agent":"codex"},{"cwd":"C:/x"}]'.
      const parsed = JSON.parse(testCreate) as Omit<CreateOptions, 'cols' | 'rows'> | Omit<CreateOptions, 'cols' | 'rows'>[];
      const ids = (Array.isArray(parsed) ? parsed : [parsed]).map((o) => manager.create({ cols: 140, rows: 38, ...o }));
      const id = ids[0];
      // IAGENTHUB_TEST_KEYS='[[12000,"\u001b[B"],[12500,"\r"]]' types keys into it at those times.
      const keys = JSON.parse(process.env.IAGENTHUB_TEST_KEYS ?? '[]') as [number, string][];
      for (const [t, k] of keys) setTimeout(() => manager.write(id, k), t);
    } catch (e) {
      console.error('[test] create failed', e);
    }
  }
}

/** Whether the chats of the last run open by themselves now: always (Settings), or this once (an update, or chosen when closing). */
function takeReopen(): boolean {
  const once = prefs.data.reopenOnce === true;
  if (once) prefs.set({ reopenOnce: undefined });
  return (once || prefs.data.restoreMode === 'auto') && manager.restoreList().length > 0;
}

function reopenAll() {
  const failed = manager.restoreAll(140, 38, prefs.data.restoreContinue !== false);
  reopening = false;
  if (failed.length) showNotice('Some chats could not be opened again', failed.join('; ').slice(0, 300));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 920,
    minHeight: 560,
    title: 'iAgentHub',
    backgroundColor: '#101113',
    show: false,
    titleBarStyle: 'hidden',
    ...(isMac
      ? { trafficLightPosition: { x: 16, y: 13 } }
      : { titleBarOverlay: { color: '#15161a', symbolColor: '#a5a8ae', height: 40 } }),
    icon: path.join(__dirname, '../../build/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      // Alert sounds play without a click first.
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  // Electron reports login launches on macOS without a command-line switch.
  const hidden = !client && tray && uiPrefs().openAtLogin && (process.argv.includes('--hidden') || (isMac && app.getLoginItemSettings().wasOpenedAtLogin));
  win.once('ready-to-show', () => {
    if (!quitting && (!hidden || showRequested)) win?.show();
  });
  if (debug) win.webContents.on('console-message', (e) => console.log('[renderer]', e.level, e.message));
  // The window's page failed: load it again (the instances run on), but not over and over.
  const reloads: number[] = [];
  win.webContents.on('render-process-gone', (_e, d) => {
    console.log('[renderer gone]', d.reason);
    const now = Date.now();
    while (reloads.length && now - reloads[0] > 60_000) reloads.shift();
    if (d.reason === 'clean-exit' || reloads.length >= 3) return;
    reloads.push(now);
    setTimeout(() => {
      if (win && !win.isDestroyed()) win.webContents.reload();
    }, 400);
  });
  win.on('focus', () => {
    win?.flashFrame(false);
    markRead(selectedId);
  });
  // A hang of the window is noted once, with what it is stuck in; Windows' own notice and iAgentHub's check both lead here.
  let hungAt = 0;
  const hung = (why: string) => {
    if (hungAt || !win || win.isDestroyed()) return;
    hungAt = Date.now();
    windowReport('freeze', `The window stopped responding (${why}).`);
    void windowStack(win.webContents).then((s) => windowReport('freeze', `The window is busy in: ${s}`));
  };
  const answers = () => {
    if (!hungAt) return;
    windowReport('freeze', `The window responds again after ${Math.round((Date.now() - hungAt) / 1000)} s.`);
    hungAt = 0;
  };
  watchWindow(win.webContents);
  win.on('unresponsive', () => hung('Windows noticed'));
  win.on('responsive', answers);
  // Every 5 s the window is asked for an answer; none in 10 s is a hang, whether the user clicks or not.
  {
    const w = win;
    let waiting = false;
    const timer = setInterval(() => {
      if (w.isDestroyed()) return clearInterval(timer);
      if (waiting) return;
      waiting = true;
      const late = setTimeout(() => hung('no answer for 10 s'), 10_000);
      w.webContents
        .executeJavaScript('1', false)
        .catch(() => undefined)
        .finally(() => {
          clearTimeout(late);
          waiting = false;
          answers();
        });
    }, 5000);
    timer.unref();
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    if (quitting || !win) return;
    if (tray) {
      e.preventDefault();
      win.hide();
      if (!uiPrefs().backgroundNoticeSeen && Notification.isSupported()) {
        showNotice('iAgentHub is still running', client ? 'Quit from the tray to close the window. Your worker keeps running.' : `Right-click the ${isMac ? 'menu bar' : 'tray'} icon and choose Quit iAgentHub to stop it.`);
        if (client) {
          client.event('desktop:notice');
          uiPrefs().backgroundNoticeSeen = true;
        } else prefs.set({ backgroundNoticeSeen: true });
      }
      return;
    }
    if (!confirmQuit()) {
      e.preventDefault();
      return;
    }
    quitting = true;
    manager?.killAll();
  });
  // Windows shuts down, restarts or signs out: note which instances are open now, before it ends their programs.
  win.on('session-end', () => {
    quitting = true;
    manager?.killAll();
  });
  win.on('closed', () => {
    win = null;
    // The other windows go with the main one; they open again at the next start.
    quitting = true;
    for (const x of extras.values()) if (!x.win.isDestroyed()) x.win.destroy();
  });
  void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  // The other windows of the last run, once the main one is there (and its instances reopened, when that is automatic).
  const main = win;
  main.webContents.once('did-finish-load', () => updates?.ready());
  main.webContents.once('did-finish-load', () => setTimeout(() => {
    if (quitting || main.isDestroyed()) return;
    if (main.isVisible()) restoreExtraWindows();
    else main.once('show', restoreExtraWindows);
  }, 1500));

  // Development aid: IAGENTHUB_TEST_MODAL=settings|git|history|new opens that window after loading.
  const testModal = process.env.IAGENTHUB_TEST_MODAL;
  if (testModal) win.webContents.once('did-finish-load', () => setTimeout(() => sendFront('hub:menu', testModal), 1500));

  // Development aid: IAGENTHUB_TEST_ACCESS=1 shows the approval window for a made-up request.
  if (process.env.IAGENTHUB_TEST_ACCESS)
    win.webContents.once('did-finish-load', () =>
      setTimeout(
        () =>
          access.simulateRequest({
            instance: 'Check the backup disk',
            entryId: 'dev',
            entryName: 'db-server',
            host: '192.0.2.10',
            kind: 'ssh',
            detail: 'df -h /var/lib/postgresql && systemctl status postgresql --no-pager',
            agent: 'claude',
            // IAGENTHUB_TEST_ACCESS=unlisted: as if the server were not on the list.
            ...(process.env.IAGENTHUB_TEST_ACCESS === 'unlisted' ? { unlisted: true } : {}),
          }),
        2500,
      ),
    );

  // Development aid: IAGENTHUB_TEST_OPEN=<file> acts as if Claude edited that file in the first instance, then opens it.
  const testOpen = process.env.IAGENTHUB_TEST_OPEN;
  if (testOpen)
    win.webContents.once('did-finish-load', () =>
      setTimeout(() => {
        const s = manager.list().find((x) => x.managed && x.alive);
        if (!s) return;
        const p = { session_id: s.claudeSessionId, cwd: s.cwd, tool_name: 'Edit', tool_input: { file_path: testOpen } };
        manager.handleHook({ ...p, hook_event_name: 'PreToolUse' }, s.id);
        if (!mediaType(testOpen)) fs.appendFileSync(testOpen, '\n// edited by the test\n');
        manager.handleHook({ ...p, hook_event_name: 'PostToolUse' }, s.id);
        send('hub:openFile', { id: s.id, path: testOpen });
      }, 4000),
    );

  // Development aid: IAGENTHUB_SCREENSHOT=out.png and IAGENTHUB_SCREENSHOT_AT="5000,20000" save shots at those times.
  const shot = process.env.IAGENTHUB_SCREENSHOT;
  if (shot) {
    const times = (process.env.IAGENTHUB_SCREENSHOT_AT ?? process.env.IAGENTHUB_SCREENSHOT_DELAY ?? '5000').split(',').map(Number);
    for (const t of times) {
      setTimeout(async () => {
        if (!win) return;
        const file = times.length > 1 ? shot.replace(/\.png$/i, `-${t}.png`) : shot;
        const img = await win.webContents.capturePage();
        fs.writeFileSync(file, img.toPNG());
        console.log('[screenshot]', file);
      }, t);
    }
  }
}

/** What a newly ticked server is for; Claude only unless the user chose otherwise. Each server then has its own choice. */
function serverAgents(): AgentKind[] {
  const a = prefs.data.accessAgents;
  return Array.isArray(a) ? knownAgents(a) : ['claude'];
}

// ---------- a main computer: servers, monitoring and Telegram for the user's other computers ----------

/** A chat on another computer, as this computer's Telegram lists it. */
function controlSession(peerId: string, peerName: string, c: ControlChat): HubSession {
  const now = Date.now();
  return {
    id: `rc:${peerId}:${c.id}`, claudeSessionId: c.id, agent: c.agent, cwd: c.cwd, name: c.name, status: c.status,
    managed: true, alive: true, statusSince: now, createdAt: now, updatedAt: now, openOn: peerName,
  } as HubSession;
}

function controlId(id: string): { peerId: string; id: string } | undefined {
  const m = /^rc:([^:]+):(.+)$/.exec(id);
  return m ? { peerId: m[1], id: m[2] } : undefined;
}

/** While its screen is being read it does not count as locked: what is typed into it waits for that. */
function controlChatOf(s: HubSession): ControlChat {
  return { id: s.id, name: displayName(s), agent: asAgent(s.agent), status: s.status, cwd: s.worktreePath || s.cwd, atShell: manager.atShell(s.id), locked: typingHeld(s.id) || manager.onlyHere(s.id) === true };
}

/** Approvals end when their chat closes: chats here, and chats of other computers whose server requests run here. */
function keepApprovals() {
  access.keepOnly(new Set([...manager.list().filter((x) => x.managed && x.alive).map((x) => x.id), ...(devices?.servedChats() ?? []), ...(runner?.hubIds() ?? [])]));
}

function wireMainComputer() {
  access.roRecheck = recheckAccounts;
  // What was left out while an account was made here is asked for again.
  access.on('roMade', () => {
    accountsAsked.clear();
    syncAccounts();
  });
  devices.serve = {
    offers: () => ({ access: AGENT_KINDS.filter((a) => access.usable(a)), imon: imon ? AGENT_KINDS.filter((a) => imon!.usable(a)) : [] }),
    roStamp: () => access.roStamp(),
    roCount: () => access.roCount(),
    known: (wanted) => access.roKnown(wanted),
    accounts: (peerName, wanted) => access.roGive(wanted, peerName),
    // Also the requests of chats that computer started here: you are there.
    pending: (peerId) => {
      const started = new Set(devices.startedChats(peerId));
      return [...access.pendingFor(`peer:${peerId}:`), ...access.pendingWhere((h) => started.has(h))];
    },
    decide: (peerId, requestId, choice) => {
      const hub = access.requestHub(requestId);
      if (!hub || !(hub.startsWith(`peer:${peerId}:`) || devices.startedChats(peerId).includes(hub))) throw new Error('That request is not waiting any more.');
      if (!['once', '30m', '2h', '8h', 'deny'].includes(choice)) throw new Error('Unknown answer.');
      access.decide(requestId, choice as AccessChoice);
    },
    call: async (peerId, peerName, what, a) => {
      const agent = asAgent(a.agent);
      const hubId = `peer:${peerId}:${String(a.hubId)}`;
      const instance = `${String(a.instance || 'Chat').slice(0, 80)} (${peerName})`;
      const str = (k: string, n = 200_000) => String(a[k] ?? '').slice(0, n);
      if (what === 'imon') {
        if (!imon) return { status: 503, text: 'iAgentHub is still starting.' };
        return imon.handle({ route: str('route', 500), query: str('query', 4000), tenant: str('tenant', 200), agent, instance });
      }
      if (!access.usable(agent)) return { status: 403, text: `No server is allowed for ${AGENT_NAME[agent]} on ${peerName === '' ? 'this computer' : 'the computer with the servers'}.` };
      const route = str('route', 200);
      const entry = str('entry', 300);
      const timeout = Number(a.timeout) || undefined;
      const full = a.full === true;
      if (route === '/access/list') return access.list(hubId, agent, entry);
      if (route === '/access/ssh' || route === '/access/ps') return access.run(hubId, instance, route === '/access/ssh' ? 'ssh' : 'ps', entry, { command: str('command'), timeout, full }, agent);
      if (route === '/access/api') return access.run(hubId, instance, 'api', entry, { method: str('method', 10) || 'GET', path: str('path', 2000), body: str('body') || undefined, timeout, full }, agent);
      return { status: 400, text: 'A maintenance time is asked from a chat on the computer that has the servers.' };
    },
  };
  // A chat started from here on another computer asks here: you are here.
  devices.askHook = async (from, chatName, q) => {
    focusWindow();
    const cancel = q.buttons.length - 1;
    return askHere({
      type: 'question', title: q.title, message: q.message,
      detail: `${q.detail}\n\nThis chat runs on ${from}; you started it from here ("${chatName}").`,
      buttons: q.buttons, defaultId: cancel, cancelId: cancel, noLink: true,
      ...(q.checkboxLabel ? { checkboxLabel: q.checkboxLabel, checkboxChecked: q.checkboxChecked === true } : {}),
    }, () => true, 30 * 60_000);
  };
  devices.control = {
    list: () => manager.list().filter((s) => s.managed && s.alive).map(controlChatOf),
    alive: () => manager.list().filter((s) => s.managed && s.alive).map((s) => s.id),
    write: async (id, data, allowed) => {
      const no = new Error('That chat asks something that is answered only on its own computer.');
      if (data === '\r') {
        const at = enterSent.get(id);
        enterSent.delete(id);
        // Never pressed by itself: the text before it was sent already.
        if (at && Date.now() - at < 15_000) return 'sent';
        throw no;
      }
      // eslint-disable-next-line no-control-regex
      const how = await answerFrom(id, data.replace(/^\x1b\[200~|\x1b\[201~$/g, ''), allowed);
      if (how === 'refused') throw no;
      if (how === 'sent' && data.length > 1) enterSent.set(id, Date.now());
      return how;
    },
    say: sayFrom,
  };
  // Server requests from chats here that wait on the main computer: shown here too.
  devices.on('svc-pending', (peerId: string, list: AccessRequest[]) => {
    const name = devices.getState().peers.find((p) => p.id === peerId)?.name ?? 'the other computer';
    const mine: AccessRequest[] = [];
    const there = devices.remoteChats().filter((c) => c.peerId === peerId);
    for (const r of list) {
      // A chat started from here that runs there.
      const started = there.find((c) => c.id === r.hubId);
      if (started && typeof r.id === 'string') {
        mine.push({ ...r, hubId: `rc:${peerId}:${started.id}`, instance: `${started.name} (on ${name})`, entryName: `${r.entryName} (on ${name})` });
        continue;
      }
      const local = String(r.hubId ?? '').split(':').slice(2).join(':');
      const s = manager.list().find((x) => x.id === local && x.managed && x.alive);
      if (s && typeof r.id === 'string') mine.push({ ...r, hubId: s.id, instance: displayName(s), entryName: `${r.entryName} (through ${name})` });
    }
    access.mirror(`via:${peerId}`, mine, (remoteId, choice) => {
      void devices.decideService(peerId, remoteId, choice).catch((e) => showNotice('Server access', `The answer did not reach ${name}: ${(e as Error).message}`));
    });
  });
  devices.on('services', (peerId: string) => {
    const p = devices.getState().peers.find((x) => x.id === peerId);
    // Its servers no longer used from here: only the requests of chats started from here stay.
    if (!p?.online) access.mirror(`via:${peerId}`, [], () => {});
    keepApprovals();
    syncAccounts();
  });
  devices.on('services-off', () => keepApprovals());
  devices.on('control-event', (peerId: string, c: ControlChat, kind: 'waiting' | 'done' | 'error', title: string, body: string) => {
    const name = devices.getState().peers.find((p) => p.id === peerId)?.name ?? 'other computer';
    const s = controlSession(peerId, name, c);
    if (devices.controls(peerId, 'telegram')) telegram.notify(s, kind, `${title} (on ${name})`, body, anyFocused());
    if (devices.controls(peerId, 'discord')) discord.notify(s, kind, `${title} (on ${name})`, body, anyFocused());
  });
  imon?.on('changed', () => devices.sendServices());
  devices.sendServices();
}

let accountsTimer: NodeJS.Timeout | undefined;
/** What was asked last, per computer, so the same is not asked again. */
const accountsAsked = new Map<string, string>();
/** Gets the read-only server accounts another computer of the user shares with this one, and forgets those it takes back. */
function syncAccounts(wait = 1000) {
  if (!devices || accountsTimer) return;
  accountsTimer = setTimeout(async () => {
    accountsTimer = undefined;
    const paired = new Set(devices.getState().peers.map((p) => p.id));
    for (const f of access.roFrom()) if (!paired.has(f.id)) access.roTake(f, []);
    access.keepRoThere(paired);
    for (const { id, name, stamp, has, rev } of devices.accountsThere()) {
      const wanted = access.roWanted(id);
      const key = JSON.stringify([stamp, has, rev, stamp || has ? wanted : 0]);
      if (accountsAsked.get(id) === key) continue;
      accountsAsked.set(id, key);
      try {
        access.roTake({ id, name }, stamp && wanted.length ? await devices.askAccounts(id, wanted) : []);
        // Not shared: which servers here already have an account there, so none is made twice.
        if (!stamp) access.setRoThere(id, name, has && wanted.length ? await devices.accountsKnown(id, wanted) : []);
        // Shared, but locked there now: asked for again until it comes.
        if (access.roLocked(id)) {
          accountsAsked.delete(id);
          setTimeout(() => syncAccounts(), 60_000).unref();
        }
      } catch (e) {
        console.error('[access] accounts of', name, (e as Error).message);
        accountsAsked.delete(id);
        setTimeout(() => syncAccounts(), 60_000).unref();
      }
    }
  }, wait);
}

/** Before a read-only account is made here: what the connected computers have now, not what they said before. */
async function recheckAccounts() {
  if (!devices) return;
  await Promise.all(
    devices.accountsThere().map(async ({ id, name, stamp, has }) => {
      const wanted = access.roWanted(id);
      if (!wanted.length) return;
      try {
        // What it shares may not have come yet.
        if (stamp) access.roTake({ id, name }, await devices.askAccounts(id, wanted));
        else access.setRoThere(id, name, has ? await devices.accountsKnown(id, wanted) : []);
      } catch (e) {
        throw new Error(`${name} did not say which read-only accounts it has, so none is made now: there could be one already. Try again. (${(e as Error).message})`);
      }
    }),
  );
}

/** A chat here asks for a server or for iMonitoring of the main computer: the request runs there. */
async function viaMain(what: 'access' | 'imon', s: HubSession, args: Record<string, unknown>): Promise<{ status: number; text: string } | undefined> {
  const via = devices?.servedBy(what, asAgent(s.agent));
  if (!via) return undefined;
  const r = await devices.callService(via.id, { ...args, what, agent: asAgent(s.agent), hubId: s.id, instance: displayName(s) });
  if (what === 'access' && args.route === '/access/list' && r.status === 200 && !access.usable(asAgent(s.agent))) return { ...r, text: `These servers are on ${via.name}; requests run there. Approvals show here and on ${via.name}.\n${r.text}` };
  return r;
}

/**
 * Switching computers. The list of what was open there is written down first, so it is never lost; then the chats come
 * one folder after the other. What does not work for one stays open there, and the others go on.
 */
const takeOverFile = () => path.join(app.getPath('userData'), 'takeover.json');
interface TakeOverList {
  where: string;
  at: number;
  /**
   * asked: the other computer was asked to close it and has not answered yet; closed: it is closed there and not started here.
   * With closed: the commit its work is, whether it was in the middle of it, and ready: its state and its work are here.
   */
  items: { id: string; name: string; /** The computer, when it is not that of the list. */ where?: string; state: 'there' | 'asked' | 'closed' | 'started' | 'stayed'; error?: string; work?: import('./devices/handover').WorkAt; busy?: boolean; ready?: boolean }[];
}
/** Being taken over right now, so not left over from an earlier time. */
const takingOver = new Set<string>();
let takeOverList: TakeOverList | undefined;
function saveTakeOver() {
  try {
    if (takeOverList) fs.writeFileSync(takeOverFile(), JSON.stringify(takeOverList, null, 1), 'utf8');
  } catch (e) {
    console.error('[takeover] list not saved', e);
  }
}

/** The top folder of the Git project a folder is in; the home folder is no project. */
function gitTop(dir: string): string | undefined {
  for (let d = path.resolve(dir); path.relative(os.homedir(), d) !== ''; ) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    const up = path.dirname(d);
    if (up === d) return undefined;
    d = up;
  }
  return undefined;
}

/**
 * The folder here of a chat that came from another computer. A project is found by its Git address; the user is asked once
 * when there are several copies or none, when it has no Git, and before a chat goes on in the home folder.
 */
const placeMark = (o: NonNullable<HubSession['origin']>) => `${o.peerId}|${o.cwd}|${o.key ?? ''}`;
const placing = new Map<string, Promise<ChatPlaceResult>>();
/** Its conversation is not written to by a sync meanwhile. */
const chatToFolder = (s: HubSession, dir: string) => devices.moving(asAgent(s.agent), s.claudeSessionId, () => manager.moveTo(s.id, dir));
/** `sync`: the other computers are asked first; where the chat worked last may be known only then. */
async function chatPlace(id: string, sync = false): Promise<ChatPlaceResult> {
  if (sync && manager.list().some((x) => x.managed && !x.alive && (x.id === id || x.claudeSessionId === id) && (x.origin || x.syncedFrom))) await devices.freshen();
  const p = placing.get(id) ?? findPlace(id).finally(() => placing.delete(id));
  placing.set(id, p);
  return p;
}
async function findPlace(id: string): Promise<ChatPlaceResult> {
  const s = manager.list().find((x) => x.managed && (x.id === id || x.claudeSessionId === id));
  // A team worker's worktree and a Cross-check belong to the project of another chat.
  if (!s || s.alive || s.worktreePath || s.reviewerOf || !(s.origin || s.syncedFrom) || inFolder(s.cwd, noProjectDir())) return {};
  const o = s.origin;
  const home = isHome(s.cwd);
  const base = { id: s.id, name: displayName(s), computer: o?.computer ?? s.syncedFrom ?? 'the other computer', there: o?.cwd ?? s.cwd };
  if (o ? s.placed === placeMark(o) : s.placed === 'home') return {};
  if (o?.key) {
    const here = repoAt(s.cwd);
    // Started here and continued there: its own folder is the right one.
    if (here?.key === o.key && !s.syncedFrom) return {};
    const chosen = devices.repoFolder(o.key);
    const copies = chosen ? [chosen] : devices.reposHere(o.key);
    if (copies.length === 1) {
      const dir = here && sameFolder(here.top, copies[0]) ? s.cwd : inProject(copies[0], o.sub);
      const moves = !sameFolder(dir, s.cwd);
      if (moves) await chatToFolder(s, dir);
      manager.setPlaced(s.id, placeMark(o));
      if (moves) clearHistoryCache();
      return moves ? { opened: dir } : {};
    }
    return {
      ask: {
        ...base,
        there: o.guessed && o.top ? o.top : o.cwd,
        repo: o.key,
        guessed: o.guessed,
        why: copies.length ? 'many' : 'none',
        // On a server of its own, another port or upper and lower case can be the same project: the user knows.
        folders: copies.length ? copies : devices.reposHere(o.key, true),
        ...(home && o.guessed ? { keep: s.cwd } : {}),
        ...(!copies.length && o.url ? { cloneTo: devices.cloneTarget(o.key) } : {}),
      },
    };
  }
  if (!s.syncedFrom) return {};
  if (home) {
    // The project it changed files in here is offered.
    const known = chatRepo(s.cwd, (s.changedFiles ?? []).map((f) => f.path));
    return { ask: { ...base, why: 'home', folders: known ? [known.repo.top] : [], keep: s.cwd } };
  }
  // An older version on the other computer does not say where it was.
  if (!o || devices.mapped(o.peerId, o.cwd)) return {};
  return { ask: { ...base, why: 'nogit', folders: [], keep: fs.existsSync(s.cwd) ? s.cwd : undefined } };
}

async function setChatPlace(id: string, choice: { folder?: string; clone?: boolean; keep?: boolean }): Promise<string> {
  const s = manager.list().find((x) => x.managed && x.id === id);
  if (!s) throw new Error('That chat is not there any more.');
  const o = s.origin;
  const mark = o ? placeMark(o) : 'home';
  if (choice.keep && (isHome(s.cwd) || !o)) {
    manager.setPlaced(id, mark);
    return s.cwd;
  }
  let folder = choice.keep ? s.cwd : String(choice.folder ?? '');
  if (choice.clone) {
    if (!o?.key || !o.url) throw new Error('This project has no Git address to get it from.');
    folder = await devices.cloneRepo(o.key, o.url, (l) => send('hub:setupLog', l));
  }
  if (!folder || !path.isAbsolute(folder) || !fs.existsSync(folder)) throw new Error('Choose a folder.');
  if (o?.key) {
    const r = repoAt(folder);
    if (!r || !maybeSame(r.key, o.key)) throw new Error(`${folder} is ${r ? `another project (${r.key})` : 'not a Git copy of this project'}. Choose a copy of ${o.key}.`);
    devices.rememberRepo(o.key, r.top);
    folder = sameFolder(r.top, folder) ? inProject(r.top, o.sub) : folder;
  }
  await chatToFolder(s, folder);
  manager.setPlaced(id, mark);
  clearHistoryCache();
  // All chats of this folder, also the ones that come later.
  if (o && !o.key && !isHome(folder) && devices.knows(o.peerId) && !isHomeThere(o.cwd)) devices.mapFolder(o.peerId, o.cwd, folder);
  return folder;
}
/** A home folder of another computer: it stands for no project, so it is not linked to one. */
const isHomeThere = (p: string) => /^([a-z]:[\\/]users[\\/][^\\/]+|\/(users|home)\/[^/]+|\/root)[\\/]?$/i.test(p);

function takeOverPlan(where: string): import('../shared/types').TakeOverPlan {
  const there = devices.openElsewhere().find((p) => p.name === where);
  if (!there) return { groups: [], missing: 0 };
  const keys = new Set(there.keys.map((k) => k.toLowerCase()));
  const all = manager.list();
  const key = (s: HubSession) => `${asAgent(s.agent)}:${String(s.claudeSessionId ?? '').toLowerCase()}`;
  const mine = all.filter((s) => s.managed && !s.alive && s.claudeSessionId && keys.has(key(s)));
  const depth = (s: HubSession) => {
    let d = 0;
    for (let p: HubSession | undefined = s, seen = new Set<string>(); p?.openedBy && d < 8 && !seen.has(p.id); d++) {
      seen.add(p.id);
      p = all.find((x) => x.id === p!.openedBy!.id);
    }
    return d;
  };
  // Keeps their structure: one that opened others first, a team's manager before its workers.
  mine.sort((a, b) => depth(a) - depth(b) || (a.team?.role === 'manager' ? 0 : 1) - (b.team?.role === 'manager' ? 0 : 1) || a.createdAt - b.createdAt);
  // Chats that share a folder with Git or synced files come together: one still working there would change its files
  // while the other works here.
  const groups = new Map<string, HubSession[]>();
  for (const s of mine) {
    const dir = s.worktreePath || s.cwd;
    // Also a chat in a folder below the project's top folder.
    const top = s.worktreePath ? dir : gitTop(dir);
    const k = top ? top.toLowerCase() : devices.sharesFiles(there.peerId, dir) ? dir.toLowerCase() : s.id;
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  const missing = keys.size - mine.length;
  // Chats not in the list here yet: mostly because their project has no folder on this computer.
  const waiting = missing ? devices.waitingFor(there.peerId, new Set([...keys].filter((k) => !mine.some((s) => key(s) === k)))) : [];
  const working = new Set(devices.remoteChats().filter((c) => c.peerId === there.peerId && c.status === 'working').map((c) => `${c.agent}:${c.name}`));
  const chat = (s: HubSession) => ({
    id: s.id,
    name: displayName(s),
    agent: asAgent(s.agent),
    project: path.basename(s.cwd.replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/, '')) || s.cwd,
    ...(s.group ? { group: s.group } : {}),
    ...(working.has(`${asAgent(s.agent)}:${displayName(s)}`) ? { working: true } : {}),
  });
  return { groups: [...groups.values()].map((g) => g.map(chat)), missing, ...(waiting.length ? { waiting } : {}) };
}

function takeOverBegin(where: string, ids: string[]) {
  const pick = new Set(ids);
  const items = takeOverPlan(where).groups.flat();
  // The ones of an earlier time that are closed there and still wait to start here stay in the list.
  takeOverLeft();
  const before = takeOverList;
  const wait = (before?.items ?? []).filter((x) => leftClosed(x) && !items.some((i) => i.id === x.id)).map((x) => ({ ...x, where: x.where ?? before!.where }));
  takeOverList = { where, at: Date.now(), items: [...items.map((x) => ({ id: x.id, name: x.name, state: pick.has(x.id) ? ('there' as const) : ('stayed' as const) })), ...wait] };
  saveTakeOver();
}

function markTakeOver(ids: string[], state: TakeOverList['items'][number]['state'], error?: string) {
  for (const x of takeOverList?.items ?? []) if (ids.includes(x.id)) Object.assign(x, { state, error });
  saveTakeOver();
}

/** The chats of one folder: closed there when their work is on Git, and brought here. Returns the ones to tell to go on. */
async function takeOverGroup(where: string, ids: string[]): Promise<string[]> {
  const there = devices.openElsewhere().find((p) => p.name === where);
  const list = manager.list().filter((s) => ids.includes(s.id) && s.claudeSessionId);
  const key = (s: HubSession) => `${asAgent(s.agent)}:${s.claudeSessionId.toLowerCase()}`;
  const item = (s: HubSession) => takeOverList?.items.find((x) => x.id === s.id);
  for (const id of ids) takingOver.add(id);
  try {
    if (!there) throw new Error(`${where} is not connected.`);
    markTakeOver(ids, 'asked');
    const busy = new Set(
      await devices.takeOverFolder(
        there.peerId,
        list.map((s) => ({ kind: asAgent(s.agent), id: s.claudeSessionId })),
        (text) => send('hub:takeOverProgress', { where, text }),
        // Written down at once: if iAgentHub ends now, they are offered when it starts again.
        (busyThere, at) => {
          for (const s of list) Object.assign(item(s) ?? {}, { work: at[key(s)], busy: busyThere.includes(key(s)), ready: false });
          markTakeOver(ids, 'closed');
        },
      ),
    );
    for (const s of list) Object.assign(item(s) ?? {}, { ready: true });
    markTakeOver(ids, 'closed');
    return list.filter((s) => busy.has(key(s))).map((s) => s.id);
  } catch (e) {
    markTakeOver(ids, e instanceof LeftClosed && e.closed ? 'closed' : 'stayed', (e as Error).message);
    throw e;
  } finally {
    for (const id of ids) takingOver.delete(id);
  }
}

/** Closed on the other computer, or maybe, and not started here. */
const leftClosed = (x: TakeOverList['items'][number]) => (x.state === 'closed' || x.state === 'asked') && !takingOver.has(x.id);

/** Chats of the last take-overs that closed there and did not start here, for example because iAgentHub was closed meanwhile. */
function takeOverLeft(): { where: string; items: { id: string; name: string; error: string }[] } | null {
  try {
    takeOverList ??= JSON.parse(fs.readFileSync(takeOverFile(), 'utf8')) as TakeOverList;
  } catch {
    return null;
  }
  const whereOf = (x: TakeOverList['items'][number]) => x.where ?? takeOverList!.where;
  const closed = new Map(manager.list().filter((s) => !s.alive).map((s) => [s.id, s]));
  const left = (takeOverList.items ?? []).filter((x) => leftClosed(x) && closed.has(x.id) && !devices?.openOn(closed.get(x.id)!.claudeSessionId));
  if (!left.length) return null;
  // One computer at a time.
  const where = whereOf(left[0]);
  const items = left
    .filter((x) => whereOf(x) === where)
    .map((x) => ({
      id: x.id,
      name: x.name,
      error: x.error || (x.state === 'closed' ? 'It closed on the other computer and was not started here yet.' : `iAgentHub ended here before ${where} answered, so it may be closed there.`),
    }));
  return { where, items };
}

/** Starts such a chat here, after what was still missing of the take-over is done. */
async function takeOverAgain(id: string, cols: number, rows: number) {
  const s = manager.list().find((x) => x.id === id);
  const x = takeOverList?.items.find((i) => i.id === id);
  if (!s || !x) throw new Error('This chat is not in the list any more.');
  if (takingOver.has(id)) throw new Error('It is being brought here already.');
  if (s.alive) return markTakeOver([id], 'started');
  const where = x.where ?? takeOverList!.where;
  takingOver.add(id);
  try {
    if (!x.ready && s.claudeSessionId) await devices.finishTakeOver(where, { kind: asAgent(s.agent), id: s.claudeSessionId }, x.work, (text) => send('hub:takeOverProgress', { where, text }));
    x.ready = true;
    manager.restart(id, cols, rows);
    markTakeOver([id], 'started');
    if (x.busy) manager.goOnFrom(id, where.slice(0, 80));
  } finally {
    takingOver.delete(id);
  }
}

/** The servers named in a request for a maintenance time. */
function maintenanceNames(body: string): string[] {
  try {
    const v = (JSON.parse(body || '{}') as { servers?: unknown }).servers;
    return Array.isArray(v) ? v.map(String).slice(0, 100) : [];
  } catch {
    return [];
  }
}

/** Claude asking to use a server. Only instances this app started may ask. */
async function handleAccess(c: AccessCall): Promise<{ status: number; text: string }> {
  const s = manager.list().find((x) => x.id === c.hubId && x.managed && x.alive);
  const token = String(c.headers['x-iagenthub-token'] ?? '').trim();
  if (!s || !manager.tokenMatches(s.id, token)) return { status: 403, text: 'Only instances started in iAgentHub can use servers. Send the headers X-iAgentHub-Id with $env:IAGENTHUB_ID and X-iAgentHub-Token with $env:IAGENTHUB_TOKEN.' };
  const h = (k: string) => {
    const v = c.headers[k];
    return String((Array.isArray(v) ? v[0] : v) ?? '').trim();
  };
  // The servers of the main computer as well, when it lets chats here use them: each request goes to the computer that has
  // that server.
  const mine = access.usable(s.agent ?? 'claude');
  // A team that works on its own has only the servers given to it here, none of another computer, and needs no approved time.
  const own = teams.autoOf(s.id);
  if (own && c.route.startsWith('/access/maintenance')) return { status: 403, text: `The team "${own.team.name}" works on its own: its servers need no approved time, and others are closed to it.` };
  const via = own ? undefined : devices?.servedBy('access', asAgent(s.agent));
  if (!mine && !via) return { status: 403, text: `No server is allowed for ${AGENT_NAME[asAgent(s.agent)]}. The user can allow one in iAgentHub → Settings → Server access.` };
  if (via) {
    const ask = (route: string, name?: string) =>
      viaMain('access', s, {
        route,
        entry: name ?? (h('x-entry') || c.query.get('entry') || c.query.get('q') || ''),
        timeout: Number(h('x-timeout') || c.query.get('timeout') || 0) || undefined,
        full: /^full$/i.test(h('x-account')),
        command: c.body,
        method: h('x-method') || c.query.get('method') || 'GET',
        path: h('x-path') || c.query.get('path') || '',
        body: c.body || undefined,
      });
    if (!mine) {
      const r = await ask(c.route);
      if (r) return r;
    } else if (c.route === '/access/list') {
      const [here, there] = await Promise.all([access.list(s.id, s.agent ?? 'claude', h('x-entry') || c.query.get('q') || ''), ask('/access/list')]);
      return there ? bothLists(here, there, via.name) : here;
    } else if (['/access/ssh', '/access/ps', '/access/api'].includes(c.route)) {
      const ref = h('x-entry') || c.query.get('entry') || '';
      const here = await access.listed(s.agent ?? 'claude');
      let at = whichComputer(ref, here, []);
      const exact = here.some((x) => [x.name, x.id].some((n) => n.toLowerCase() === ref.trim().toLowerCase()));
      if (ref && !exact) {
        const there = await ask('/access/list');
        if (there?.status === 200) at = whichComputer(ref, here, rowsOf(there.text));
        else if (there && !at) return { status: 503, text: `"${ref}" is not on the list of this computer, and ${via.name}, which may have it, did not answer: ${there.text}` };
      }
      if (at && 'error' in at) return { status: 403, text: at.error };
      if (at?.at === 'there') {
        const r = await ask(c.route, at.name);
        if (r) return r;
      }
    } else if (c.route === '/access/maintenance') {
      const names = maintenanceNames(c.body);
      const there = names.length ? await ask('/access/list') : undefined;
      if (there?.status === 200) {
        const here = await access.listed(s.agent ?? 'claude');
        const away = names.filter((n) => {
          const at = whichComputer(n, here, rowsOf(there.text));
          return !!at && 'at' in at && at.at === 'there';
        });
        if (away.length) return { status: 400, text: `${away.join(', ')}: on ${via.name}. A maintenance time for ${away.length === 1 ? 'it' : 'them'} is asked from a chat there; leave ${away.length === 1 ? 'it' : 'them'} out here.` };
      }
    }
  }
  const entry = h('x-entry') || c.query.get('entry') || '';
  const timeout = Number(h('x-timeout') || c.query.get('timeout') || 0) || undefined;
  const agent = s.agent ?? 'claude';
  if (c.route === '/access/list') return access.list(s.id, agent, h('x-entry') || c.query.get('q') || '');
  if (c.route === '/access/ssh') return access.run(s.id, displayName(s), 'ssh', entry, { command: c.body, timeout, full: /^full$/i.test(h('x-account')) }, agent);
  if (c.route === '/access/ps') return access.run(s.id, displayName(s), 'ps', entry, { command: c.body, timeout, full: /^full$/i.test(h('x-account')) }, agent);
  if (c.route === '/access/api')
    return access.run(s.id, displayName(s), 'api', entry, { method: h('x-method') || c.query.get('method') || 'GET', path: h('x-path') || c.query.get('path') || '', body: c.body || undefined, timeout, full: /^full$/i.test(h('x-account')) }, agent);
  if (c.route === '/access/maintenance') return askMaintenance(s, c.body, token);
  if (c.route === '/access/maintenance/done') {
    let keep: unknown = [];
    try {
      keep = c.body.trim() ? (JSON.parse(c.body) as { keep?: unknown }).keep ?? [] : [];
    } catch {
      return { status: 400, text: 'Send nothing, or JSON: {"keep":["server name"]} for the servers whose snapshot stays.' };
    }
    const r = await access.endMaintenance(s.id, keep);
    return r.ended
      ? { status: 200, text: `The approved time has ended. Changes on these servers ask the user again.${r.lines.length ? '\n' + r.lines.join('\n') : ''}` }
      : { status: 200, text: 'There is no approved time running for this chat.' };
  }
  return { status: 404, text: 'Use /access/list, /access/ssh, /access/ps, /access/api or /access/maintenance.' };
}

/**
 * An agent asks for a time to change servers, for example updates at night. The user is asked; when they approve,
 * iAgentHub makes a one-off scheduled task for that time, and changes on those servers run without asking only for
 * that task and only in that time.
 */
async function askMaintenance(s: HubSession, body: string, token: string): Promise<{ status: number; text: string }> {
  let raw: { servers?: unknown; date?: unknown; time?: unknown; minutes?: unknown; task?: unknown; snapshots?: unknown; keepSnapshots?: unknown; wave?: unknown };
  try {
    raw = JSON.parse(body || '{}');
  } catch {
    return { status: 400, text: 'Send JSON: {"servers":["name"],"date":"YYYY-MM-DD","time":"02:00","minutes":60,"task":"what to do"}.' };
  }
  const agent = s.agent ?? 'claude';
  const names = Array.isArray(raw.servers) ? raw.servers.map(String).slice(0, 100) : [];
  const wave = raw.wave === undefined ? 10 : Math.round(Number(raw.wave));
  if (!(wave >= 1 && wave <= 25)) return { status: 400, text: '"wave" is how many servers are updated at the same time, 1 to 25 (10 when left out).' };
  const keep = raw.keepSnapshots === true;
  const task = String(raw.task ?? '').trim();
  if (!task) return { status: 400, text: '"task" is empty: write what is to be done, as you would to a colleague.' };
  // The user approves the whole task, so it must fit in the question.
  if (task.length > 3000) return { status: 400, text: '"task" is longer than 3000 characters. Put the long part in a file and name the file in the task.' };
  const time = String(raw.time ?? '').trim();
  if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(time)) return { status: 400, text: '"time" is the start, HH:MM (24 hours, local time of this computer).' };
  const minutes = Math.round(Number(raw.minutes ?? 60));
  if (!(minutes >= 15 && minutes <= 480)) return { status: 400, text: '"minutes" is between 15 and 480.' };
  const now = new Date();
  const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let date = String(raw.date ?? '').trim();
  if (!date) {
    // No day: the next time it is that time (tonight, or tomorrow when it is already past).
    const [hh, mm] = time.split(':').map(Number);
    const d = new Date(now);
    d.setHours(hh, mm, 0, 0);
    if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
    date = ymd(d);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { status: 400, text: '"date" is YYYY-MM-DD; leave it out for the next time it is that time.' };
  const t = await access.maintenanceTargets(names, agent);
  if ('error' in t) return { status: 400, text: t.error };
  const start = new Date(`${date}T${time.padStart(5, '0')}:00`);
  if (!(start.getTime() > now.getTime() + 60_000)) return { status: 400, text: 'That time is already over (or starts within a minute). Choose a later time.' };
  // Each VM's snapshot, found and checked by iAgentHub itself before the user sees it.
  const sn = await access.grantSnapshots(raw.snapshots, t.ids, agent);
  if ('error' in sn) return { status: 400, text: sn.error };
  const snaps = sn.list;
  const noSnap = t.names.filter((_n, i) => !snaps.some((x) => x.serverId === t.ids[i]));
  const endAt = new Date(start.getTime() + minutes * 60_000);
  const hm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = start.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  let snapsOn = true;
  const run = async (): Promise<boolean> => {
    focusWindow();
    selectChat(s.id);
    const r = await askForChat(s.id, {
      type: 'question',
      title: 'Approve a time for changes?',
      message: `"${displayName(s)}" asks for a time to change servers`,
      detail:
        `Servers: ${t.names.join(', ')}\nWhen: ${day}, ${hm(start)} to ${hm(endAt)}\n\nWhat it will do:\n${task}\n\n` +
        (t.names.length > 1 ? `In waves: first one server, then up to ${wave} at the same time. It stops at the first problem.\n\n` : '') +
        (snaps.length
          ? `Before the first change on each VM, iAgentHub makes its snapshot itself:\n${snaps
              .slice(0, 25)
              .map((x) => `  ${x.serverName}: VM ${x.vmid}${x.vmName ? ` (${x.vmName})` : ''} on ${x.pveName}, ${x.match === 'address' ? 'its address matches' : 'by its name only'}`)
              .join('\n')}${snaps.length > 25 ? `\n  and ${snaps.length - 25} more` : ''}\n` +
            `If a snapshot fails, nothing is changed on that server. On the Proxmox hosts the chat may only roll back and remove these snapshots and start these VMs; nothing else there. ` +
            `${keep ? 'The snapshots stay after the work.' : 'When the work is done, iAgentHub removes the snapshot of every server that runs as before, and keeps the others.'}\n` +
            (noSnap.length ? `No snapshot (no VM of it found on a Proxmox host on the list): ${noSnap.join(', ')}\n` : '') +
            '\n'
          : `No snapshots: iAgentHub found none of these servers as a VM on a Proxmox host on the list.\n\n`) +
        `At ${hm(start)} iAgentHub starts a scheduled ${AGENT_LABEL[asAgent(agent)]} chat for this, in ${s.worktreePath || s.cwd}. ` +
        `Only that chat, and only until ${hm(endAt)}, may change these servers without asking. Before and after, changes ask as always. ` +
        'You can take it back in Settings → Server access, and the task in Scheduled tasks.',
      ...(snaps.length ? { checkboxLabel: 'Make the snapshots (recommended)', checkboxChecked: true } : {}),
      buttons: ['Approve', 'No'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    }, () => chatAlive(s.id) && manager.tokenMatches(s.id, token) && access.usable(agent) && start.getTime() > Date.now(), true);
    snapsOn = !snaps.length || r.checkboxChecked !== false;
    return r.response === 0;
  };
  const approve = () => withApproval(s.id, 'Maintenance time needs approval.', run);
  const p = askChain.then(approve, approve);
  askChain = p.catch(() => undefined);
  if (!(await p)) return { status: 403, text: 'The user did not approve it. Nothing was planned. Do not ask again unless the user asks you to.' };
  const name = `Maintenance: ${t.names.join(', ')}`.slice(0, 80);
  const before = new Set(schedules.all().map((x) => x.id));
  try {
    schedules.saveOne({
      id: '',
      name,
      cwd: s.worktreePath || s.cwd,
      agent,
      task: maintenancePrompt(t.names, task, hm(endAt), displayName(s), { snaps, keep, wave, stamp: `${date.replace(/-/g, '')}-${time.padStart(5, '0').replace(':', '')}` }),
      worktree: false,
      enabled: true,
      when: { kind: 'once', time: time.padStart(5, '0'), date },
    });
    const made = schedules.all().find((x) => !before.has(x.id));
    if (!made) throw new Error('the scheduled task was not made');
    access.addTimeGrant({ entryIds: t.ids, date, time, minutes, agent, scheduleId: made.id, snapshots: snaps, keep, noSnapshots: !snapsOn });
  } catch (e) {
    return { status: 500, text: `It was approved, but could not be planned: ${(e as Error).message}. Tell the user.` };
  }
  return {
    status: 200,
    text: `Approved. At ${hm(start)} on ${day} iAgentHub starts the scheduled task "${name}"; it may change ${t.names.join(', ')} until ${hm(endAt)}. You do not need to do anything more for it.`,
  };
}

/** What the scheduled maintenance chat is told: the work, and how to leave everything running as it was. */
function maintenancePrompt(
  servers: string[],
  task: string,
  until: string,
  from: string,
  o: { snaps: AccessMaintSnapshot[]; keep: boolean; wave: number; stamp: string } = { snaps: [], keep: false, wave: 10, stamp: '' },
): string {
  const snapName = `iagenthub-${o.stamp || 'maint'}`;
  const api = 'curl.exe -s -X POST http://127.0.0.1:47821/access/api -H "X-iAgentHub-Id: $env:IAGENTHUB_ID" -H "X-iAgentHub-Token: $env:IAGENTHUB_TOKEN" -H "X-Entry: <Proxmox host>" -H "X-Method: <method>" -H "X-Path: <path>"';
  const noSnap = servers.filter((n) => !o.snaps.some((x) => x.serverName === n));
  return (
    `Maintenance the user approved (asked for by the chat "${from}"). Servers: ${servers.join(', ')}. You may change them without asking until ${until}; after that, changes ask again and the user is asleep, so plan to finish 10 minutes before.\n\n` +
    `What to do:\n${task}\n\n` +
    'How:\n' +
    '1. Before changing anything, write down on each server what runs: services (systemctl list-units --type=service --state=running, or Get-Service | Where-Object Status -eq Running on Windows), containers (docker ps, pct list, qm list) and listening ports (ss -tlnp). Keep that list in your answer.\n' +
    (o.snaps.length
      ? `2. Snapshots: iAgentHub makes the snapshot ${snapName} of a VM itself, just before your first change on it, and tells you so in that command's answer (unless the user turned snapshots off for this time: then no answer mentions one, and there is none to roll back to). Do not make snapshots yourself. These VMs get one:\n${o.snaps
          .map((x) => `   - ${x.serverName}: VM ${x.vmid} (${x.type}) on node ${x.node}, host "${x.pveName}"`)
          .join('\n')}\n` +
        '   If iAgentHub answers that it could not make the snapshot, nothing was changed there: leave that server alone and say so in the report.\n' +
        `   For a rollback (step 6) use ${api}. On the Proxmox hosts you may only roll back to and remove these snapshots and start these VMs. Anything else there would ask the user, who is asleep: do not try it.\n` +
        (noSnap.length ? `   No snapshot for: ${noSnap.join(', ')} (no VM of it found on a Proxmox host on your list); be all the more careful there.\n` : '')
      : '2. There are no snapshots for these servers; be careful.\n') +
    `3. Order: first one server, the one that matters least if you can tell, all the way through (snapshot, update, restart if needed, check). Only when it runs again as before, go on in waves of up to ${o.wave} servers at the same time: ` +
    'snapshots of all of the wave, then start the update on all of them at once, then check all of them. Start the next wave only when every server of this one runs again as before. ' +
    'Send the requests of a wave at the same time (for example one curl per server in the background, then wait for all of them), not one after the other.\n' +
    '4. Do only the work above. Updates: refresh the package lists, then install the updates (for example apt-get update and apt-get -y upgrade with DEBIAN_FRONTEND=noninteractive and -o Dpkg::Options::=--force-confold, dnf -y upgrade). ' +
    "Start a long update on the server itself in the background with a log, so one request does not wait for it, for example: sudo nohup sh -c 'apt-get update && DEBIAN_FRONTEND=noninteractive apt-get -y -o Dpkg::Options::=--force-confold upgrade; echo $? > /var/tmp/iagenthub-update.exit' > /var/tmp/iagenthub-update.log 2>&1 & " +
    'then read the log and the .exit file until it is done. sudo gets the password of the account from iAgentHub; do not pipe input into sudo, use sudo sh -c \'…\' instead. ' +
    'Do not remove packages, change settings or start anything new unless the work above says so.\n' +
    '5. Restart only if the updates need it (for example /var/run/reboot-required) and the work above allows it. On a Proxmox host, never restart the host itself unless the work above says so. After a restart, wait until the server answers again. ' +
    'Then check that everything from step 1 runs again and the applications answer (for example their port or health page); start what does not, and check again.\n' +
    `6. If a server does not run again as before and you can not fix it within 10 minutes${o.snaps.length ? ': roll its VM back to the snapshot (POST /nodes/<node>/<qemu|lxc>/<vmid>/snapshot/' + snapName + '/rollback, then POST /nodes/<node>/<qemu|lxc>/<vmid>/status/start if it is stopped), check that it runs as before, and keep that snapshot. Data written on it since the snapshot is lost, so say so in the report. Then' : ':'} finish the checks of this wave, start no new wave, and write what happened.\n` +
    'Then end the approved time, so nothing stays allowed longer than needed: curl.exe -s -X POST http://127.0.0.1:47821/access/maintenance/done -H "X-iAgentHub-Id: $env:IAGENTHUB_ID" -H "X-iAgentHub-Token: $env:IAGENTHUB_TOKEN"' +
    (o.snaps.length
      ? ` --data-binary '{"keep":["<server>"]}', listing in "keep" every server that does not run as before or that you rolled back (an empty list when all is well). ` +
        `iAgentHub then ${o.keep ? 'keeps all snapshots, as the user asked' : 'removes the snapshots of all the other servers'} and answers what it did.\n`
      : '.\n') +
    'End with a short report per server: what was updated, whether it was restarted, whether everything runs as before' +
    (o.snaps.length ? ', and what happened to its snapshot (from the answer of maintenance/done)' : '') +
    '.'
  );
}

/** New problems in iMonitoring: one chat per tenant and look, reading only; it offers a fix as a maintenance time. */
async function watchMonitoring() {
  if (!imon) return;
  let found: IMonitoringProblems[] = [];
  try {
    found = await imon.watchTick();
  } catch (e) {
    console.error('[imonitoring] looking for problems failed', e);
    return;
  }
  for (const p of found) {
    const agent = p.watch.agent;
    const who = AGENT_LABEL[asAgent(agent)];
    try {
      // One incident: new problems go into the chat that is still looking into the earlier ones of this tenant.
      const open = incidentChats.get(p.connectionId);
      const chat = open && p.watch.group !== false && Date.now() - open.at < INCIDENT_MS
        ? manager.list().find((s) => s.id === open.id && s.managed && s.alive && s.status !== 'ended' && (s.agent ?? 'claude') === asAgent(agent))
        : undefined;
      if (chat) {
        autopilot.add(chat.id, { text: moreProblemsPrompt(p), from: 'iMonitoring' });
        showNotice(`iMonitoring: ${p.lines.length} more problem${p.lines.length === 1 ? '' : 's'} in ${p.tenant}`, `They went into the open ${who} chat, which looks for a common cause.`);
        continue;
      }
      const id = manager.create({
        agent,
        cwd: p.watch.folder,
        name: `iMonitoring: ${p.tenant}`.slice(0, 80),
        prompt: problemsPrompt(p),
        cols: 140,
        rows: 38,
      });
      incidentChats.set(p.connectionId, { id, at: Date.now() });
      showNotice(`iMonitoring: ${p.lines.length} new problem${p.lines.length === 1 ? '' : 's'} in ${p.tenant}`, `A ${who} chat is looking into ${p.lines.length === 1 ? 'it' : 'them'}, reading only.`);
      selectChat(id);
    } catch (e) {
      console.error('[imonitoring] could not open the chat', e);
    }
  }
}

/** The chat looking into a tenant's problems, and when it was opened: later problems join it for this long. */
const incidentChats = new Map<string, { id: string; at: number }>();
const INCIDENT_MS = 12 * 3_600_000;

function moreProblemsPrompt(p: IMonitoringProblems): string {
  return (
    `More new problems in iMonitoring (tenant "${p.tenant}"):\n${p.lines.map((l) => `- ${l}`).join('\n')}\n\n` +
    'Look into them the same way, reading only. First check whether they belong to the same incident as the earlier ones ' +
    '(the same site, network, switch, host, storage or time) and say so. Then update your report: one incident with all affected devices, or separate ones.'
  );
}

function problemsPrompt(p: IMonitoringProblems): string {
  return (
    `iMonitoring (tenant "${p.tenant}") shows new problems:\n${p.lines.map((l) => `- ${l}`).join('\n')}\n\n` +
    (p.lines.length > 1 ? 'First look for a common cause: problems at the same time on devices of the same site, network, switch, host or storage are often one incident. Group them that way. ' : '') +
    'Look into them, reading only. Read the details in iMonitoring through iAgentHub (/imon: the device, its findings, what to patch, the alarm and its history). ' +
    'Where the device is a server on your list in iAgentHub (/access/list), look at it with reading commands only (logs, versions, services, disk, memory). ' +
    'Do not change anything, and do not ask the user to approve changes now. ' +
    'End with a short report per device: what is wrong, how bad it is, and what to do (which updates, whether a restart is needed, what could break). ' +
    'If changes are needed, offer to plan them as a maintenance time (for example tonight), and wait for the user to say yes before you ask for it.'
  );
}

/** An agent reading iMonitoring. Only instances this app started, with their key, and only tenants allowed for their agent. */
async function handleMonitoring(c: AccessCall): Promise<{ status: number; text: string }> {
  if (!imon) return { status: 503, text: 'iAgentHub is still starting.' };
  const s = manager.list().find((x) => x.id === c.hubId && x.managed && x.alive);
  const token = String(c.headers['x-iagenthub-token'] ?? '').trim();
  const agent = s?.agent ?? 'claude';
  if (s && !imon.usable(agent) && !devices?.servedBy('imon', agent)) return imon.handle({ route: c.route, query: '', tenant: '', agent, instance: displayName(s) });
  if (!s || !manager.tokenMatches(s.id, token))
    return {
      status: 403,
      text: s
        ? 'This instance was started before iMonitoring was connected, so it has no key for it. Restart it in iAgentHub (or start a new one) and ask again.'
        : 'Only instances started in iAgentHub can read iMonitoring. Send the headers X-iAgentHub-Id with $env:IAGENTHUB_ID and X-iAgentHub-Token with $env:IAGENTHUB_TOKEN.',
    };
  const v = c.headers['x-tenant'];
  const tenant = String((Array.isArray(v) ? v[0] : v) ?? c.query.get('tenant') ?? '').trim();
  const q = new URLSearchParams(c.query);
  q.delete('tenant');
  // No iMonitoring here, but the main computer lets chats here read its own.
  const method = (c as AccessCall & { method?: string }).method ?? 'GET';
  if (!imon.usable(agent)) {
    if (method === 'POST' && devices?.servedBy('imon', agent))
      return { status: 403, text: 'iMonitoring is connected on the main computer, and changes are made only from chats there. Nothing was changed.' };
    const r = await viaMain('imon', s, { route: c.route, query: q.toString(), tenant });
    if (r) return r;
  }
  return imon.handle({ route: c.route, query: q.toString(), tenant, agent, instance: displayName(s), method, body: method === 'POST' ? c.body : undefined, hubId: s.id });
}

/**
 * An agent asks to change iMonitoring: the user is asked in iAgentHub (or on the computer that started the chat) and on
 * Telegram when server approvals from Telegram are on. The first answer counts; no answer in 30 minutes is a no.
 */
function askMonitoringChange(a: MonitoringChangeAsk): Promise<MonitoringChoice> {
  return new Promise((resolve) => {
    let done = false;
    const ctl = new AbortController();
    const finish = (c: MonitoringChoice) => {
      if (done) return;
      done = true;
      imonAsks.delete(a.id);
      clearTimeout(expire);
      ctl.abort();
      void telegram.closeApproval(a.id, c);
      void discord.closeApproval(a.id, c);
      resolve(c);
    };
    const expire = setTimeout(() => finish('deny'), 30 * 60_000);
    imonAsks.set(a.id, finish);
    void telegram.askChange(a, anyFocused());
    void discord.askChange(a, anyFocused());
    if (!win?.isFocused()) win?.flashFrame(true);
    if (!anyFocused()) playAlert('access');
    // "Don't allow" is button 1: a window that can not be shown answers 1, and that must be a no.
    const buttons = a.timed ? ['Allow this change', "Don't allow", 'Allow for 30 min'] : ['Allow this change', "Don't allow"];
    void askForChat(
      a.hubId,
      {
        type: 'question',
        title: 'iMonitoring change',
        message: `${a.instance} (${AGENT_NAME[a.agent]}) asks to change iMonitoring`,
        detail:
          `Tenant: ${a.tenant}\n${a.what}\n\nSent as: ${a.body}` +
          (a.timed ? '\n\n30 min lets this chat pause, resume, run checks and acknowledge alarms in this tenant without asking. Adding devices and sensors always asks.' : ''),
        buttons,
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        signal: ctl.signal,
      },
      () => !done && chatAlive(a.hubId),
      true,
    )
      .then((r) => finish(r.response === 0 ? 'once' : a.timed && r.response === 2 ? '30m' : 'deny'))
      .catch(() => finish('deny'));
  });
}

/** Opens a closed chat of this computer; false when it did not come up, or asks something first. */
async function reopenChat(id: string): Promise<boolean> {
  const s = manager.list().find((x) => x.id === id && x.managed);
  if (!s) return false;
  if (!s.alive) manager.restart(id, 140, 38);
  for (let i = 0; i < 120; i++) {
    const now = manager.list().find((x) => x.id === id);
    if (!now?.alive) return false;
    if (now.status === 'idle' && !manager.atShell(id)) return true;
    // It asks something first (whether the folder is trusted, a sign-in): the user answers that, the text waits.
    if (now.status === 'waiting' || now.status === 'error') return false;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

/** One chat asks to open another: the user decides. Several questions wait their turn. */
let askChain: Promise<unknown> = Promise.resolve();

function chatAlive(id: string) {
  return manager.list().some((s) => s.id === id && s.alive);
}

function waitingOnDesktop(kind: string) {
  if (!worker || runtime.attached()) return;
  const text = kind + ' waits for approval on ' + (devices?.name ?? computerName()) + '. Open iAgentHub there to answer.';
  console.info('[worker]', kind, 'waits for local approval');
  void Promise.all([telegram.workflowMessage(text), discord.workflowMessage(text)]).catch(() => console.warn('[worker] Could not send the approval notice.'));
}

/**
 * A question of a chat: on the computer that started it when it came from another one (you are there), else here.
 * When that computer cannot be asked (gone, or an older version), it is asked here.
 */
async function askForChat(chatId: string, options: Electron.MessageBoxOptions, current: () => boolean, servers = false, timeout?: number) {
  if (devices?.startedBy(chatId, servers)) {
    try {
      // There, closing the question answers its last button, so "no" goes last.
      const labels = options.buttons ?? ['OK', 'No'];
      const no = options.cancelId ?? 1;
      const order = [...labels.keys()].filter((i) => i !== no).concat(no);
      const r = await devices.askStarter(chatId, {
        title: options.title ?? '', message: options.message, detail: options.detail ?? '',
        buttons: order.map((i) => labels[i]), checkboxLabel: options.checkboxLabel, checkboxChecked: options.checkboxChecked,
      });
      return current() && order[r.response] !== undefined ? { ...r, response: order[r.response] } : { response: no, checkboxChecked: false };
    } catch (e) {
      // Not allowed there (any more), gone, or an older version: asked here.
      console.error('[devices] could not ask on the computer that started the chat', e);
      if (!current()) return { response: options.cancelId ?? 1, checkboxChecked: false };
    }
  }
  return askHere(options, current, timeout);
}

async function askHere(options: Electron.MessageBoxOptions, current: () => boolean, timeout?: number) {
  if (worker) return askDesktop({ ...options, signal: undefined }, current, () => runtime.attached() ? runtime.desktop : undefined,
    () => waitingOnDesktop('A request'), timeout);
  if (!win || win.isDestroyed() || !current()) return { response: 1, checkboxChecked: false };
  const answer = await dialog.showMessageBox(win, options);
  return current() ? answer : { response: 1, checkboxChecked: false };
}

/**
 * Opens a closed chat (a team worker, or a chat another one opened) again with its own conversation, so a message
 * lined up for it reaches it. Also starts its agent again when its terminal stands at a shell.
 */
function reopenForMessage(id: string) {
  const chat = manager.list().find((x) => x.id === id && x.managed);
  if (!chat) throw new Error('It is no longer in the list.');
  if (!chat.alive) manager.restart(chat.id, 140, 38);
  else if (manager.atShell(chat.id)) void manager.startAgain(chat.id, 140, 38).catch((e) => console.error('[chats] could not start it again', e));
  // Messages held only because iAgentHub was closed go on; ones the user paused stay paused.
  const now = manager.list().find((x) => x.id === chat.id);
  if (now?.queuePaused && now.queueNote === 'Paused since iAgentHub was closed.') autopilot.pause(chat.id, false);
}

/**
 * A scheduled task's time has come: a new chat with the task, or, for a task a chat planned to continue itself, that
 * chat goes on with the task as a message (started again when it was closed). Returns the chat or workflow run id.
 */
function runSchedule(s: Schedule): string {
  if (s.workflowId) return runner.start(s.workflowId);
  const cwd = s.localCwd || s.cwd;
  if (!s.resume) return manager.create({ cwd, agent: s.agent, prompt: s.task, name: s.name, worktree: s.worktree, cols: 140, rows: 38 });
  const chat = manager.list().find((x) => x.id === s.resume && x.managed);
  let why = 'that chat is no longer in the list';
  if (chat) {
    try {
      if (!chat.alive) manager.restart(chat.id, 140, 38);
      else if (manager.atShell(chat.id)) void manager.startAgain(chat.id, 140, 38).catch((e) => console.error('[schedules] could not start it again', e));
      autopilot.add(chat.id, { text: dueMessage(s), from: 'Scheduled task', first: true });
      // Messages lined up before iAgentHub closed wait for the user; the task does not.
      const now = manager.list().find((x) => x.id === chat.id);
      if (now?.queuePaused && now.queueNote === 'Paused since iAgentHub was closed.') autopilot.pause(chat.id, false);
      return chat.id;
    } catch (e) {
      why = `that chat could not be continued (${(e as Error).message})`;
    }
  }
  return manager.create({ cwd, agent: s.agent, prompt: withoutContext(s, why), name: s.name, cols: 140, rows: 38 });
}

/** What a chat started with Settings → Project notes → Tidy up is asked. Nothing changes before the user's OK. */
const TIDY_NOTES =
  'Tidy up the project notes of this project (iAgentHub project notes, as described in your instructions). First read all of them: GET /notes?all=1 with the same headers. ' +
  'Find notes that say the same thing, notes that are no longer true (check them against the code and the Git history), and notes that can become one shorter note. ' +
  'Do not change anything yet. Show me a numbered list: what you would remove and why, what you would merge and the new text, and which notes you would pin because they are rules or decisions that always apply. ' +
  'Then wait for my OK. After it, make exactly the changes I agreed to with /notes and /notes/delete, and tell me what you changed. Never remove a pinned note unless I say so for that note.';

/** An agent reading or adding the notes of its project (/notes, /notes/delete). */
async function handleNotes(c: AccessCall & { method: string }): Promise<{ status: number; text: string }> {
  const v = c.headers['x-iagenthub-notes'];
  const token = String((Array.isArray(v) ? v[0] : v) ?? '').trim();
  const me = manager.list().find((x) => x.id === c.hubId && x.managed);
  if (!me || !notes || !manager.notesTokenMatches(c.hubId, token))
    return { status: 403, text: 'Only a chat started in iAgentHub can use project notes. Send the headers X-iAgentHub-Id and X-iAgentHub-Notes.' };
  if (c.method === 'GET') return readNotes(me, c.route, c.query);
  if (c.route === '/notes/delete') {
    const h = c.headers['x-id'];
    const id = notes.resolve(me.cwd, String((Array.isArray(h) ? h[0] : h) ?? ''));
    if (!id || !notes.remove(id, me.cwd)) return { status: 404, text: 'This project has no note with that id. Read /notes for the ids.' };
    return { status: 200, text: 'Removed.' };
  }
  const pin = String(c.headers['x-pin'] ?? '').trim() === '1';
  let n;
  try {
    n = notes.add(me.cwd, c.body, { agent: asAgent(me.agent), chat: displayName(me), device: devices?.name ?? computerName(), pinned: pin });
  } catch (e) {
    return { status: 409, text: (e as Error).message };
  }
  return { status: 200, text: `Added as [${n.id.slice(0, 8)}]${n.pinned ? ', pinned' : ''}. Every agent of this project sees it from now on, also on the user's other computers.` };
}

/** What a chat reads of the notes and of the other chats. */
async function readNotes(me: HubSession, route: string, query: URLSearchParams): Promise<{ status: number; text: string }> {
  if (!notes) return { status: 503, text: 'The notes can not be read now.' };
  // Its own project, or the one it names; a Cross-check's own talk is nothing to go on with.
  const others = (key: string) => manager.list().filter((x) => x.managed && x.id !== me.id && !x.reviewerOf && !x.phoneMain && (key === '*' || sameKey(projectKey(x.cwd)) === sameKey(key)));
  const known = () => projects(manager.list(), projectKey, notes.groups());
  if (route === '/notes/projects') return { status: 200, text: projectList(known()) };
  const want = query.get('project')?.trim();
  const everywhere: Project = { path: '*', name: '*', chats: 0, at: 0 };
  const found = !want ? [] : want === '*' && route !== '/notes' ? [everywhere] : findProject(known(), want);
  if (want && found.length !== 1) return { status: found.length ? 409 : 404, text: `${found.length ? 'More than one project fits; use its folder.' : 'No project is called that.'}\n${projectList(found.length ? found : known())}` };
  const of = found[0];
  const project = of?.path ?? projectKey(me.cwd);
  if (route === '/notes/chats' || route === '/notes/chat') {
    const q = query.get('q')?.trim();
    if (route === '/notes/chats' && q) return { status: 200, text: await talkSearch(others(project), q, displayName, of, Number(query.get('from')) || 0) };
    return route === '/notes/chats' ? { status: 200, text: talkList(others(project), displayName, of) } : talkAnswer(others(project), query, displayName, of);
  }
  const q = query.get('q') ?? undefined;
  // Its own folder, or the one that stands for the other project.
  const text = notes.answer(!of ? me.cwd : of.path === '~' ? os.homedir() : of.path, { query: q, all: query.get('all') === '1' });
  // An agent reads this at its start: so it knows at once what else was worked on here.
  const chats = q ? [] : others(project);
  return { status: 200, text: chats.length ? `${text}\n\n${talkList(chats, displayName, of, 10)}` : text };
}

/** A chat planning a task at a set time (/schedules/new, /schedules/list, /schedules/delete). */
async function handleSchedules(c: AccessCall & { method: string }): Promise<{ status: number; text: string }> {
  const v = c.headers['x-iagenthub-schedule'];
  const token = String((Array.isArray(v) ? v[0] : v) ?? '').trim();
  const me = manager.list().find((x) => x.id === c.hubId && x.managed);
  if (!me || !schedules || !manager.scheduleTokenMatches(c.hubId, token))
    return { status: 403, text: 'Only a chat started in iAgentHub can plan tasks. Send the headers X-iAgentHub-Id and X-iAgentHub-Schedule.' };
  if (c.route === '/schedules/list') return { status: 200, text: listForChat(schedules.madeBy(me.id)) };
  if (c.method !== 'POST') return { status: 405, text: 'Use POST.' };
  if (c.route === '/schedules/delete') {
    const h = c.headers['x-id'];
    const id = String((Array.isArray(h) ? h[0] : h) ?? '').trim();
    if (!id || !schedules.madeBy(me.id).some((x) => x.id === id)) return { status: 404, text: 'You have no planned task with that id. See /schedules/list.' };
    schedules.remove(id);
    return { status: 200, text: 'Removed. It will not run.' };
  }
  if (c.route !== '/schedules/new') return { status: 404, text: 'Use /schedules/new, /schedules/list or /schedules/delete.' };
  const r = parsePlan(me, c.body);
  if (!r.ok) return { status: 400, text: r.text };
  const p = r.plan;
  const who = AGENT_LABEL[asAgent(p.agent)];
  const ask = async (): Promise<boolean> => {
    // Tests of the app from source answer the window by a setting; a packed app always asks.
    const test = app.isPackaged ? undefined : process.env.IAGENTHUB_TEST_PLAN_ANSWER;
    if (test) return test === 'yes';
    focusWindow();
    selectChat(me.id);
    const res = await askForChat(me.id, {
      type: 'question',
      title: 'Plan a task?',
      message: `"${displayName(me)}" asks to plan a task: ${p.name}`,
      detail:
        `When: ${p.whenText}\n` +
        (p.resume ? `It runs in this same chat, which goes on then with everything said in it.\n` : `It runs as a new ${who} chat in ${p.cwd}, which gets only the task.\n`) +
        `If iAgentHub is not running then, it still starts up to ${p.graceMinutes} minutes late; later, you are told and can start it.\n\n` +
        `The task, all of it:\n${p.task}\n\n` +
        `It runs with everything ${who} may do in that chat. You can change or remove it in Workflows → Scheduled tasks.`,
      buttons: ['Plan it', 'No'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    }, () => chatAlive(me.id) && manager.scheduleTokenMatches(me.id, token));
    return res.response === 0;
  };
  const approve = () => withApproval(me.id, 'A scheduled task needs approval.', ask);
  const pending = askChain.then(approve, approve);
  askChain = pending.catch(() => undefined);
  if (!(await pending)) return { status: 403, text: 'The user did not approve it, so nothing was planned. Do not ask again unless the user asks you to.' };
  const before = new Set(schedules.all().map((x) => x.id));
  try {
    schedules.saveOne({
      id: '',
      name: p.name,
      cwd: p.cwd,
      agent: p.agent,
      task: p.task,
      worktree: false,
      enabled: true,
      when: p.when,
      createdBy: { id: me.id, name: displayName(me) },
      resume: p.resume ? me.id : undefined,
      graceMinutes: p.graceMinutes,
    });
  } catch (e) {
    return { status: 400, text: `It was approved, but could not be planned: ${(e as Error).message}` };
  }
  const made = schedules.all().find((x) => !before.has(x.id));
  if (!made) return { status: 500, text: 'It was approved, but could not be planned. Tell the user.' };
  return {
    status: 200,
    text:
      `Planned "${made.name}" (id ${made.id}): ${p.whenText}${made.nextRun ? `, next at ${new Date(made.nextRun).toLocaleString('en-GB')}` : ''}. ` +
      (p.resume ? 'This chat goes on then, with the task as a message. ' : `A new ${who} chat starts then with the task. `) +
      'iAgentHub keeps it across restarts, so do not also plan it with your own scheduling.',
  };
}
function askOpenChat(a: Ask, openerId: string): Promise<'yes' | 'always' | 'no'> {
  const run = async (): Promise<'yes' | 'always' | 'no'> => {
    focusWindow();
    selectChat(openerId);
    const task = a.task;
    const r = await askForChat(openerId, {
      type: 'question',
      title: 'Open a new chat?',
      message: `"${a.opener}" wants to open a new chat${a.device ? ` on ${a.device}` : ''}`,
      detail: `Name: ${a.name}\nAgent: ${a.agent}\nFolder: ${a.folder}\n\nTask:\n${task}`,
      buttons: ['Open it', 'No'],
      defaultId: a.device ? 1 : 0,
      cancelId: 1,
      noLink: true,
      ...(a.device ? {} : { checkboxLabel: 'Let this chat open more chats without asking for 30 minutes' }),
    }, () => chatAlive(openerId));
    if (r.response !== 0) return 'no';
    return r.checkboxChecked ? 'always' : 'yes';
  };
  const approve = () => withApproval(openerId, 'Opening another chat needs approval.', run);
  const p = askChain.then(approve, approve);
  askChain = p.catch(() => undefined);
  return p;
}

/**
 * The chat is open in front of you: what it answered is seen. One you marked as unread yourself stays so until you
 * open it again (opened), not when the window only comes to the front.
 */
function markRead(id: string | null | undefined, opened = false) {
  if (client) return client.event('desktop:read', id, opened);
  if (!id) return;
  const s = manager.list().find((x) => x.id === id);
  if (s?.markedUnread && !opened) return;
  if (s?.unread || s?.markedUnread) manager.patch(id, { unread: undefined, markedUnread: undefined });
}

function workflowNotice(title: string, body: string, phone: boolean) {
  send('hub:workflowNotice', `${title} · ${body.slice(0, 240)}`);
  if (wantsNotice('scheduled')) showNotice(title, body.slice(0, 240));
  if (!phone) return;
  void telegram.workflowMessage(`${title}\n${body}`);
  void discord.workflowMessage(`${title}\n${body}`);
}

/** Where a chat is moved, as the window or Telegram sent it. */
const cleanTo = (to: unknown): { project?: string; newProject?: string } => {
  const t = (to ?? {}) as Record<string, unknown>;
  return typeof t.newProject === 'string' ? { newProject: t.newProject.slice(0, 120) } : { project: typeof t.project === 'string' ? t.project : '' };
};

/** The one folder for chats without a project. */
function noProjectDir(): string {
  const dir = path.join(storage.dataDir, 'No project');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** A project for a new or moved chat: one in the projects folder, or a new folder there (made only when create). */
async function projectTarget(to: { project?: string; newProject?: string }, create: boolean): Promise<{ dir: string; creates: boolean }> {
  const root = fullPrefs().projectsRoot!;
  if (to.newProject !== undefined) {
    const name = String(to.newProject).trim();
    const why = folderNameProblem(name);
    if (why) throw new Error(why);
    const dir = path.join(root, name);
    const st = fs.statSync(dir, { throwIfNoEntry: false });
    if (st && !st.isDirectory()) throw new Error(`"${name}" is a file in the projects folder, not a folder.`);
    if (!st && create) fs.mkdirSync(dir, { recursive: true });
    return { dir, creates: !st };
  }
  const want = String(to.project ?? '');
  const hit = want && (await listProjects(root)).find((p) => inFolder(p.path, want) && inFolder(want, p.path));
  if (!hit) throw new Error('That project is not in your projects folder.');
  return { dir: hit.path, creates: false };
}

/** A chat of this computer that may be moved into a project now. */
function movable(id: string): HubSession {
  const s = manager.list().find((x) => x.id === id);
  if (!s || controlId(id) || !s.managed) throw new Error('That chat is not on this computer’s list.');
  // Their limits (a role that only reads, a Cross-check, a team, a chat another one opened) would not go with it.
  if (s.team || s.reviewerOf || s.phoneMain || s.role?.readOnly || (s.openedBy && !s.openedBy.byUser)) throw new Error('This chat can not be moved: it is a team, Cross-check or read-only chat, or another chat opened it.');
  if (s.alive && s.status === 'working') throw new Error('It is working. Wait until it is done, then move it.');
  return s;
}

/** The files a No project chat made, leaving out the ones other chats there edited. Any other folder is not searched: it can be the whole user folder. */
function movableFiles(s: HubSession): { files: string[]; bytes: number; more: boolean } {
  const scratch = noProjectDir();
  if (!inFolder(s.cwd, scratch)) return { files: [], bytes: 0, more: false };
  const others = manager.list().filter((x) => x.id !== s.id && inFolder(x.cwd, scratch)).flatMap((x) => undo.files(x.id));
  return chatFiles(scratch, s.createdAt, undo.files(s.id), others);
}

function notThere(s: HubSession, dir: string) {
  if (inFolder(s.cwd, dir) && inFolder(dir, s.cwd)) throw new Error('It is in this project already.');
}

async function movePreview(id: string, to: { project?: string; newProject?: string }): Promise<MovePreview> {
  const s = movable(id);
  const { dir, creates } = await projectTarget(to, false);
  notThere(s, dir);
  const f = movableFiles(s);
  return { chat: displayName(s), from: inFolder(s.cwd, noProjectDir()) ? undefined : s.cwd, folder: path.basename(dir), path: dir, creates, files: f.files, more: f.more, bytes: f.bytes };
}

/**
 * Moves a chat into a project: the files of a No project chat are copied there (never over a file that is there; those
 * of any other chat stay in its folder), a chat with the same agent and model goes on there with what was said, and this one is closed. only: the files to take, from
 * the preview's list; all of them when left out.
 */
async function moveChat(id: string, to: { project?: string; newProject?: string }, only?: string[]): Promise<MoveResult> {
  const s = movable(id);
  const { dir } = await projectTarget(to, true);
  notThere(s, dir);
  const scratch = noProjectDir();
  const outside = !inFolder(s.cwd, scratch);
  const found = movableFiles(s).files;
  const pick = Array.isArray(only) ? found.filter((f) => only.includes(f)) : found;
  const { copied, skipped } = copyFiles(scratch, dir, pick);
  let said = '';
  let file: string | undefined;
  if (s.claudeSessionId) {
    file = conversationFile(s);
    if (file) said = turnsText(recentTurns(file, s.agent ?? 'claude'), 12_000);
  }
  const label = displayName(s);
  const nid = manager.create({
    agent: asAgent(s.agent),
    cwd: dir,
    name: label.slice(0, 80),
    model: s.model || undefined,
    // Its role and who opened it go with it.
    role: s.role,
    openedBy: s.openedBy,
    prompt: movedPrompt({ from: label, folder: dir, oldFolder: outside ? s.cwd : scratch, outside, copied, skipped, said, file }),
    cols: 140,
    rows: 38,
  });
  if (s.group) manager.setGroup([nid], s.group);
  if (s.alive) manager.kill(s.id);
  return { id: nid, chat: label, folder: path.basename(dir), copied: copied.length, skipped: skipped.length };
}

/**
 * The agent of a chat (one in No project is told how) asks to move it into a project, because the user told it to: Move to a project opens
 * in the window with that project chosen, and the user confirms there.
 */
async function moveAsked(hubId: string, token: string, method: string, body: string): Promise<{ status: number; text: string }> {
  if (method !== 'POST') return { status: 405, text: 'Use POST.' };
  if (!manager.chatsTokenMatches(hubId, token)) return { status: 403, text: 'Only a chat started in iAgentHub can ask this. Send the headers X-iAgentHub-Id and X-iAgentHub-Chats.' };
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(body || '{}') as Record<string, unknown>;
  } catch {
    return { status: 400, text: 'Send JSON: {"project":"<name>"} or {"newProject":"<name>"}.' };
  }
  try {
    movable(hubId);
  } catch (e) {
    return { status: 409, text: (e as Error).message };
  }
  let to: { project?: string; newProject?: string };
  if (typeof raw.newProject === 'string' && raw.newProject.trim()) {
    const why = folderNameProblem(raw.newProject);
    if (why) return { status: 400, text: why };
    to = { newProject: raw.newProject.trim() };
  } else if (typeof raw.project === 'string' && raw.project.trim()) {
    const want = raw.project.trim().toLowerCase();
    const list = await listProjects(fullPrefs().projectsRoot!);
    const hit = list.find((p) => p.name.toLowerCase() === want);
    if (!hit) {
      const near = list.filter((p) => p.name.toLowerCase().includes(want.slice(0, 4))).slice(0, 8).map((p) => p.name);
      return { status: 404, text: `There is no project "${raw.project.trim()}" in the projects folder.${near.length ? ` Close ones: ${near.join(', ')}.` : ''} Ask the user which one, or send {"newProject":"<name>"} to make a new one.` };
    }
    to = { project: hit.path };
  } else return { status: 400, text: 'Send {"project":"<name>"} for a project in the projects folder, or {"newProject":"<name>"} for a new one.' };
  focusWindow();
  send('hub:askMove', { id: hubId, to });
  return { status: 200, text: 'Move to a project is open in iAgentHub with that project chosen and the files to copy. The user confirms it there; then a new chat goes on in the project with this conversation, and this chat is closed. Tell the user to confirm it in the window, and do not change files meanwhile.' };
}

/** A chat started from Telegram: in a project of the projects folder, a new one there, or No project. */
async function telegramStart(o: NewChatAsk): Promise<{ id: string; label: string; folder: string; asks: boolean }> {
  const cwd = o.project || o.newProject !== undefined ? (await projectTarget(o, true)).dir : noProjectDir();
  let agent: AgentKind = o.agent ?? asAgent(fullPrefs().defaultAgent);
  let model: string | undefined;
  let label = AGENT_LABEL[agent];
  if (o.llm) {
    const l = llms.get(o.llm);
    if (!l) throw new Error('That own LLM is not saved any more.');
    if (!(await llms.reachable(l.id))) throw new Error(`${l.name} does not answer. Start its server (for example Ollama), then try again.`);
    agent = 'claude';
    model = `${LLM_PREFIX}${l.id}`;
    label = l.name;
  }
  const id = manager.create({ cwd, agent, model, prompt: o.task.trim() || undefined, cols: 140, rows: 38 });
  return { id, label, folder: inFolder(cwd, noProjectDir()) ? 'No project' : path.basename(cwd), asks: !!o.llm };
}

/** A chat started from the phone in the folder of a project, or No project. */
async function phoneStart(folder: string | undefined, agent: AgentKind | undefined, task: string, files: string[]): Promise<string> {
  const cwd = folder ?? noProjectDir();
  const root = manager.filesRoot();
  const a = files.length ? await attachFiles(root, files, undefined, path.dirname(files[0]), task) : undefined;
  try {
    return manager.create({ id: a?.id, cwd, agent: agent ?? asAgent(fullPrefs().defaultAgent), prompt: (a?.prompt ?? task).trim() || undefined, cols: 140, rows: 38 });
  } catch (e) {
    if (a) await dropFiles(root, a.id);
    throw e;
  }
}

function routerProject(cwd?: string): string | undefined {
  if (!cwd || !path.isAbsolute(cwd) || isNetworkPath(cwd)) return undefined;
  const folder = path.resolve(cwd);
  const scratch = path.join(storage.dataDir, 'No project');
  return path.relative(scratch, folder) ? folder : undefined;
}

async function previewRoute(prompt: string, cwd?: string, fresh = false) {
  const available = await routerAvailability.read(fresh);
  return routeAgent({
    prompt, available, usage: usage.state(),
    preferences: cleanRouterPrefs(prefs.data.routerPreferences), history: routerHistory.get(routerProject(cwd)),
  });
}

function onStatus(s: HubSession, prev: string) {
  if (s.status === 'ended' || !s.alive) guardAsks.delete(s.id);
  // Started here in another way: it is not offered any more.
  if (s.alive && takeOverList?.items.some((x) => x.id === s.id && leftClosed(x))) markTakeOver([s.id], 'started');
  devices?.chatStatus(s.id, s.status === 'idle' && prev === 'working');
  runner?.onStatus(s, prev);
  teams?.onStatus(s, prev);
  openChats?.onStatus(s, prev);
  chats?.onStatus(s, prev);
  crossChecks?.onStatus(s, prev);
  // The main conversation of the phone answers there; it is no chat of its own to be told about.
  if (s.phoneMain) return phoneMains.forEach((m) => m.onStatus(s, prev));
  telegram?.status(s);
  discord?.status(s);
  const waiting = manager.list().filter((x) => x.status === 'waiting').length;
  if (isMac) app.dock?.setBadge(waiting ? String(waiting) : '');
  // A worker of a team that works on its own: its manager answers and gets the report; the user is told when it can not.
  if (teams?.quiet(s)) return;

  let title: string;
  let body: string;
  let kind: 'waiting' | 'done' | 'error';
  if (s.status === 'waiting' && prev !== 'waiting') {
    title = `${displayName(s)} needs you`;
    body = s.waitingReason || 'It is waiting for your answer.';
    kind = 'waiting';
  } else if (s.status === 'idle' && prev === 'working') {
    title = `${displayName(s)} is done`;
    body = s.lastAssistant?.replace(/\s+/g, ' ').trim() || 'Ready for the next task.';
    kind = 'done';
  } else if (s.status === 'error' && prev !== 'error') {
    title = `${displayName(s)} stopped`;
    body = s.waitingReason || 'An error occurred.';
    kind = 'error';
  } else return;
  tellUser(s, kind, title, body);
}

/** To Telegram and Discord; each has its own settings of what it sends. */
function toPhones(s: HubSession, kind: 'waiting' | 'done' | 'error' | 'scheduled', title: string, body: string) {
  telegram.notify(s, kind, title, body, anyFocused());
  discord.notify(s, kind, title, body, anyFocused());
}

function tellUser(s: HubSession, kind: 'waiting' | 'done' | 'error', title: string, body: string) {
  // The phone gets the full answer; its own setting decides whether it is sent while the app is in front.
  if (s.managed) toPhones(s, kind, title, kind === 'done' ? s.lastAssistant?.trim() || body : body);
  // Also to the computers whose Telegram may see the chats here.
  if (s.managed) devices?.pushControlEvent(controlChatOf(s), kind, title, kind === 'done' ? s.lastAssistant?.trim() || body : body);
  // Not when you see it: in front in the main window, or in the window it was moved to while that one is in front.
  const movedTo = extras.get(detachedMap()[s.id] ?? -1)?.win;
  if (movedTo ? movedTo.isFocused() : (worker ? runtime.focused : win?.isFocused()) && selectedId === s.id) return;
  // Marked in the list until you open it, so an answer that came while you were in another chat is not missed.
  if (s.managed && !s.unread) manager.patch(s.id, { unread: true });

  if (!win?.isFocused()) win?.flashFrame(true);
  playAlert(kind);
  if (worker && wantsNotice(kind)) showNotice(title, body.slice(0, 180));
  if (worker || !wantsNotice(kind) || !Notification.isSupported()) return;
  const n = new Notification({ title, body: body.length > 180 ? body.slice(0, 179) + '…' : body });
  liveNotifications.add(n);
  n.on('click', () => {
    focusWindow();
    selectChat(s.id);
    liveNotifications.delete(n);
  });
  n.on('close', () => liveNotifications.delete(n));
  n.show();
}

function buildMenu() {
  if (!isMac) {
    Menu.setApplicationMenu(null);
    return;
  }
  const menu = Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    {
      label: 'Instance',
      submenu: [
        { label: 'New Instance', accelerator: 'Cmd+Shift+N', registerAccelerator: false, click: () => sendFront('hub:menu', 'new') },
        { label: 'Past Conversations', accelerator: 'Cmd+Shift+H', registerAccelerator: false, click: () => sendFront('hub:menu', 'history') },
        { label: 'Git', accelerator: 'Cmd+Shift+G', registerAccelerator: false, click: () => sendFront('hub:menu', 'git') },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'Cmd+,', registerAccelerator: false, click: () => sendFront('hub:menu', 'settings') },
      ],
    },
    {
      label: 'View',
      submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }, { role: 'toggleDevTools' }],
    },
    { role: 'windowMenu' },
  ]);
  Menu.setApplicationMenu(menu);
}

/** A folder the user picked: a project of an instance, the projects folder, or the data folder and what is in it. */
function isKnownFolder(p: string): boolean {
  const low = (x: string) => path.resolve(x).toLowerCase();
  const full = low(String(p));
  const data = low(storage.dataDir);
  if (full === data || full.startsWith(data + path.sep)) return true;
  const picked = manager.list().filter((s) => s.managed).map((s) => s.cwd);
  return [...picked, fullPrefs().projectsRoot ?? ''].some((f) => !!f && low(f) === full);
}

function registerIpc() {
  if (!worker) {
    nativeIpc.handle('hub:workerState', () => service.state(!!client && !client.closed));
    nativeIpc.handle('hub:workerChange', (event, install: boolean) => {
      if (typeof install !== 'boolean' || !allWindows().some((w) => w.webContents === event.sender && event.senderFrame === w.webContents.mainFrame))
        throw new Error('Use Settings in the local window.');
      return runtime.change(install, !!uiPrefs().openAtLogin, !!uiPrefs().background, setLogin, client);
    });
  }
  const ipcMain = routeIpc(nativeIpc, engine, client);
  const info = () => ({
    platform: process.platform,
    home: os.homedir(),
    version: app.getVersion(),
    lastCwd: uiPrefs().lastCwd,
    projectsRoot: (windowPrefs ?? fullPrefs()).projectsRoot,
    gpu: gpuHardware(),
  });
  ipcMain.handle('hub:info', info);
  // A window asks its own process; a browser has only this one.
  engine?.set('hub:info', info);
  ipcMain.handle('hub:prefs', () => fullPrefs());
  ipcMain.handle('hub:setPrefs', (_e, patch: Partial<Prefs>) => {
    const allowed: (keyof Prefs)[] = ['projectsRoot', 'notifications', 'notifyEvents', 'notifyWhen', 'sounds', 'fontSize', 'restoreMode', 'restoreContinue', 'setupSeen', 'defaultAgent', 'checkUpdates', 'phoneMain', 'accessAgents', 'collapsedGroups', 'claudeChrome', 'claudeTrust', 'geminiApprovals', 'limitHandover', 'terminalGpu', 'overviewIntro', 'activeOnly', 'crossCheck', 'crossCheckBy', 'crossCheckLimit', 'openAtLogin', 'background', 'autoStart', 'routerPreferences'];
    const clean = cleanPrefs(patch ?? {}, allowed);
    if (worker) delete clean.openAtLogin;
    prefs.set(clean);
    if ('background' in clean) applyBackground();
    if ('openAtLogin' in clean || 'background' in clean) applyOpenAtLogin();
    const p = fullPrefs();
    send('hub:prefs', p);
    return p;
  });
  ipcMain.handle('hub:storage', (_e, withSizes?: boolean) => storage.state(!!withSizes));
  ipcMain.handle('hub:setDataDir', async (_e, dir: string) => {
    const target = path.resolve(String(dir));
    storage.setDataDir(target);
    fs.mkdirSync(storage.hubDataDir, { recursive: true });
    workflows.moveTo(path.join(storage.hubDataDir, 'workflows.json'));
    prefs.moveTo(path.join(storage.hubDataDir, 'prefs.json'));
    manager.setStoreFile(path.join(storage.hubDataDir, 'sessions.json'));
    writeLocation(target);
    storage.startBackups();
    return storage.state(true);
  });
  ipcMain.handle('hub:moveItem', (_e, key: string) => storage.moveItem(String(key)));
  ipcMain.handle('hub:moveBack', (_e, key: string) => storage.moveBack(String(key)));
  ipcMain.handle('hub:deleteOldCopy', (_e, key: string) => storage.deleteOldCopy(String(key)));
  ipcMain.handle('hub:backupNow', () => {
    storage.backupNow();
    return storage.state(true);
  });
  ipcMain.handle('hub:projects', () => listProjects(fullPrefs().projectsRoot!));
  ipcMain.handle('hub:git', (_e, cwd: string) => gitState(String(cwd)));
  ipcMain.handle('hub:gitInit', (_e, cwd: string, first?: string) => gitInit(String(cwd), first === 'all' || first === 'empty' ? first : undefined));
  ipcMain.handle('hub:gitCommit', (_e, cwd: string, message: string, files?: string[], identity?: { name: string; email: string }) =>
    gitCommit(String(cwd), String(message ?? ''), Array.isArray(files) ? files.map(String) : undefined, identity),
  );
  ipcMain.handle('hub:gitPush', (_e, cwd: string) => gitPush(String(cwd)));
  ipcMain.handle('hub:gitDiff', (_e, cwd: string, file: string, code: string) => gitDiff(String(cwd), String(file), String(code)));
  ipcMain.handle('hub:gitHistory', (_e, cwd: string, all: boolean, limit: number) => gitHistory(String(cwd), !!all, Number(limit)));
  ipcMain.handle('hub:gitCommitDetails', (_e, cwd: string, hash: string) => gitCommitDetails(String(cwd), String(hash)));
  ipcMain.handle('hub:gitCommitDiff', (_e, cwd: string, hash: string, file: string, from?: string) => gitCommitDiff(String(cwd), String(hash), String(file), from ? String(from) : undefined));
  ipcMain.handle('hub:readFile', (_e, p: string) => readFileFor(String(p)));
  ipcMain.handle('hub:fileMtime', (_e, p: string) => {
    if (isNetworkPath(p)) return 0;
    try {
      return fs.statSync(String(p)).mtimeMs;
    } catch {
      return 0;
    }
  });
  ipcMain.handle('hub:writeFile', async (_e, p: string, content: string, expectedMtime?: number) => {
    if (isNetworkPath(p)) throw new Error('Files on other computers (\\\\server\\share) can be changed only outside iAgentHub.');
    const f = path.resolve(String(p));
    let cur = 0;
    try {
      cur = fs.statSync(f).mtimeMs;
    } catch {
      cur = 0;
    }
    if (expectedMtime && cur && Math.abs(cur - expectedMtime) > 1)
      throw new Error('The file changed on disk since you opened it (maybe Claude edited it). Reload it first, or copy your changes.');
    fs.writeFileSync(f, String(content ?? ''), 'utf8');
    return readFileFor(f);
  });
  ipcMain.handle('hub:fileBase', async (_e, id: string, p: string) => {
    if (isNetworkPath(p)) return null;
    const f = path.resolve(String(p));
    const orig = manager.originalOf(String(id), f);
    if (orig !== undefined) return orig ?? '';
    // Not seen in this run: compare with the last commit, if there is one.
    try {
      const dir = path.dirname(f);
      const root = (await git(dir, ['rev-parse', '--show-toplevel'])).trim();
      const rel = path.relative(root, f).split(path.sep).join('/');
      return await git(root, ['show', `HEAD:${rel}`]);
    } catch {
      return null;
    }
  });
  const log = (l: string) => worker ? sendFront('hub:setupLog', l) : win?.webContents.send('hub:setupLog', l);
  ipcMain.handle('hub:tools', () => tools());
  ipcMain.handle('hub:installTool', async (_e, k: string) => {
    const r = await installTool(String(k), log);
    if (k === 'gemini') {
      geminiInstalled = !!geminiCommand();
      keepGeminiHooks();
    }
    return r;
  });
  ipcMain.handle('hub:gemini', async () => {
    const st = await geminiState();
    geminiInstalled = st.installed;
    if (st.installed) keepGeminiHooks();
    return st;
  });
  ipcMain.handle('hub:geminiLogin', async () => {
    // The Google account has several plans (for example a free starter quota and Google AI Pro): the user picks one.
    const choosePlan = async (plans: string[]) => {
      const o = {
        type: 'question' as const,
        title: 'Gemini plan',
        message: 'Which plan of your Google account should Gemini use?',
        detail: 'The Antigravity CLI asks this after the Google sign-in. You can sign in again later to change it.',
        buttons: [...plans, 'Cancel'],
        cancelId: plans.length,
        defaultId: 0,
        noLink: true,
      };
      const r = win ? await dialog.showMessageBox(win, o) : await dialog.showMessageBox(o);
      return r.response < plans.length ? r.response + 1 : null;
    };
    const st = await geminiLogin(log, choosePlan);
    if (!client) keepGeminiHooks();
    return st;
  });
  const browserNow = () => browserState(!!prefs.data.claudeChrome);
  ipcMain.handle('hub:browser', () => browserNow());
  ipcMain.handle('hub:browserSetup', async (_e, part: string) => {
    if (part === 'chrome') await installChrome(log);
    else if (part === 'node') await installNode(log);
    else if (part === 'extension') await openExtensionPage(log);
    else if (part === 'playwright') await setupPlaywright(log);
    else throw new Error('Unknown part.');
    return browserNow();
  });
  ipcMain.handle('hub:browserRemovePlaywright', async () => {
    await removePlaywright(log);
    return browserNow();
  });
  ipcMain.handle('hub:codex', () => codexState());
  ipcMain.handle('hub:codexUpdates', (_e, check?: boolean) => (check ? codexUpdates.check() : codexUpdates.state()));
  ipcMain.handle('hub:codexUpdateRun', () => codexUpdates.update(log));
  ipcMain.handle('hub:prompts', () => prompts.all());
  ipcMain.handle('hub:setPrompts', (_e, list: SavedPrompt[]) => prompts.set(Array.isArray(list) ? list : []));
  ipcMain.handle('hub:roles', () => roles.all());
  ipcMain.handle('hub:setRoles', (_e, list: AgentRole[]) => {
    const next = roles.set(Array.isArray(list) ? list : []);
    send('hub:rolesChanged', next);
    return next;
  });
  ipcMain.handle('hub:discord', () => discord.state());
  ipcMain.handle('hub:discordSetToken', (_e, t: string) => discord.setToken(String(t ?? '')));
  ipcMain.handle('hub:discordSet', (_e, patch: Partial<DiscordState>) => discord.set(patch ?? {}));
  ipcMain.handle('hub:discordTest', () => discord.test());
  ipcMain.handle('hub:discordRetry', () => discord.retry());
  ipcMain.handle('hub:discordForget', () => discord.forget());
  ipcMain.handle('hub:telegram', () => telegram.state());
  ipcMain.handle('hub:telegramSetToken', (_e, t: string) => telegram.setToken(String(t ?? '')));
  ipcMain.handle('hub:telegramSet', (_e, patch: Partial<TelegramState>) => telegram.set(patch ?? {}));
  ipcMain.handle('hub:telegramTest', () => telegram.test());
  ipcMain.handle('hub:telegramRetry', () => telegram.retry());
  ipcMain.handle('hub:telegramForget', () => telegram.forget());
  ipcMain.handle('hub:imonitoring', () => imon!.state());
  ipcMain.handle('hub:imonitoringAdd', (_e, input: { url: string; key: string; agents?: AgentKind[] }) => imon!.add({ url: String(input?.url ?? ''), key: String(input?.key ?? ''), agents: Array.isArray(input?.agents) ? input.agents : undefined }));
  ipcMain.handle('hub:imonitoringRemove', (_e, id: string) => imon!.remove(String(id)));
  ipcMain.handle('hub:imonitoringSetAgents', (_e, id: string, agents: AgentKind[]) => imon!.setAgents(String(id), Array.isArray(agents) ? agents : []));
  ipcMain.handle('hub:imonitoringRename', (_e, id: string, name: string) => imon!.rename(String(id), String(name ?? '')));
  ipcMain.handle('hub:imonitoringSetChanges', (_e, id: string, on: boolean) => imon!.setChanges(String(id), on === true));
  ipcMain.handle('hub:imonitoringTest', (_e, id: string) => imon!.test(String(id)));
  ipcMain.handle('hub:imonitoringSetWatch', (_e, id: string, w: IMonitoringWatch) => {
    const st = imon!.setWatch(String(id), w);
    // Turned on: it looks right away, not only at the next round.
    setTimeout(() => void watchMonitoring(), 500);
    return st;
  });
  ipcMain.handle('hub:updates', (_e, check?: boolean) => (check ? updates.check() : updates.state()));
  ipcMain.handle('hub:updateInstall', () => {
    if (worker) throw new Error('Remove the worker in General before installing an update.');
    const remember = updates.state().restarts ? askUpdate() : true;
    if (remember === null) return updates.state();
    return updates.install(() => closeChats(remember));
  });
  ipcMain.handle('hub:projectNotes', () => notes.groups());
  ipcMain.handle('hub:addProjectNote', (_e, project: string, name: string, text: string) => {
    notes.addTo(String(project ?? ''), String(name ?? ''), String(text ?? ''), { device: devices?.name ?? computerName() });
    return notes.groups();
  });
  ipcMain.handle('hub:addProjectNoteFor', (_e, cwd: string, text: string) => {
    notes.add(path.resolve(String(cwd ?? '')), String(text ?? ''), { device: devices?.name ?? computerName() });
    return notes.groups();
  });
  ipcMain.handle('hub:editProjectNote', (_e, id: string, text: string) => {
    notes.edit(String(id ?? ''), String(text ?? ''));
    return notes.groups();
  });
  ipcMain.handle('hub:removeProjectNote', (_e, id: string) => {
    notes.remove(String(id ?? ''));
    return notes.groups();
  });
  ipcMain.handle('hub:pinProjectNote', (_e, id: string, pinned: boolean) => {
    notes.setPinned(String(id ?? ''), pinned === true);
    return notes.groups();
  });
  ipcMain.handle('hub:tidyProjectNotes', (_e, project: string, agent: AgentKind) => {
    const key = String(project ?? '');
    const group = notes.groups().find((g) => g.project === key);
    if (!group) throw new Error('This project has no notes.');
    const cwd = key === '~' ? os.homedir() : key;
    if (!fs.existsSync(cwd)) throw new Error(`The folder ${cwd} is not on this computer any more.`);
    return manager.create({ cwd, agent: asAgent(agent), name: `Tidy up notes: ${group.name}`, prompt: TIDY_NOTES, cols: 140, rows: 38 });
  });
  ipcMain.handle('hub:workflowTriggers', (_e, id: string) => workflowTriggers.view(id));
  ipcMain.handle('hub:saveWorkflowTriggers', (_e, id: string, revision: string, config: WorkflowTriggers, rotate?: boolean) =>
    workflowTriggers.save(id, revision, config, rotate));
  ipcMain.handle('hub:webhooks', () => workflowTriggers.webhooks.state());
  ipcMain.handle('hub:saveWebhooks', (_e, settings: WebhookSettings) => workflowTriggers.saveWebhooks(settings));

  ipcMain.handle('hub:workflows', () => workflows.state());
  ipcMain.handle('hub:saveWorkflow', (_e, w: Workflow) => {
    workflows.save(w);
    return workflows.state();
  });
  ipcMain.handle('hub:deleteWorkflow', (_e, id: string) => {
    if (runner.busy(id)) throw new Error('Stop this workflow before removing it.');
    workflows.remove(id);
    return workflows.state();
  });
  ipcMain.handle('hub:runWorkflow', (_e, id: string, revision: string, folder?: string) => {
    runner.start(id, { revision: String(revision), folder });
    return workflows.state();
  });
  ipcMain.handle('hub:stopWorkflow', (_e, runId: string) => {
    runner.stop(runId);
    return workflows.state();
  });
  ipcMain.handle('hub:resumeWorkflow', (_e, runId: string) => {
    runner.resume(runId);
    return workflows.state();
  });
  ipcMain.handle('hub:answerWorkflowOk', (_e, runId: string, step: number, yes: boolean) => {
    runner.answerOk(String(runId), Number(step), yes === true);
    return workflows.state();
  });
  ipcMain.handle('hub:schedules', () => schedules.all());
  ipcMain.handle('hub:saveSchedule', (_e, s: Schedule) => schedules.saveOne(s));
  ipcMain.handle('hub:deleteSchedule', (_e, id: string) => schedules.remove(String(id)));
  ipcMain.handle('hub:runSchedule', (_e, id: string) => schedules.runNow(String(id)));
  ipcMain.handle('hub:dismissMissed', (_e, id: string) => schedules.dismissMissed(String(id)));
  const inst = (id: string) => {
    const s = manager.list().find((x) => x.id === String(id) && x.managed);
    if (!s) throw new Error('This instance is not in the list any more.');
    return s;
  };
  ipcMain.handle('hub:chats', () => chats.all());
  ipcMain.handle('hub:chatJoin', async (_e, id: string, agent: AgentKind, size: { cols: number; rows: number }) => {
    const a = asAgent(agent);
    // Starting an agent that is not there only gives a terminal that says it is not found.
    if (a === 'codex' && !(await codexState().catch(() => ({ installed: codexInstalled }))).installed) throw new Error('Codex is not installed yet. Install it in Settings → Claude, Codex and Gemini.');
    if (a === 'gemini' && !geminiCommand()) throw new Error('Gemini (the Antigravity CLI) is not installed yet. Install it in Settings → Claude, Codex and Gemini.');
    return chats.join(String(id), a, size ?? { cols: 140, rows: 38 });
  });
  ipcMain.handle('hub:dictation', () => dictation.state());
  // macOS asks the user once whether iAgentHub may use the microphone; elsewhere the system settings decide.
  ipcMain.handle('hub:micAccess', async () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('microphone') : true));
  ipcMain.handle('hub:setDictation', (_e, patch: Parameters<Dictation['set']>[0]) => {
    const st = dictation.set(patch && typeof patch === 'object' ? patch : {});
    send('hub:dictation', st);
    return st;
  });
  ipcMain.handle('hub:transcribe', async (_e, audio: ArrayBuffer | Uint8Array, mime: string, seconds?: number, live?: { preview?: unknown; context?: unknown }) => {
    const buf = Buffer.from(audio instanceof ArrayBuffer ? new Uint8Array(audio) : audio);
    const name = /ogg/.test(String(mime)) ? 'speech.ogg' : /mp4|m4a/.test(String(mime)) ? 'speech.m4a' : /wav/.test(String(mime)) ? 'speech.wav' : 'speech.webm';
    return dictation.transcribe(buf, String(mime || 'audio/webm'), name, {
      seconds: typeof seconds === 'number' ? seconds : undefined,
      from: 'app',
      preview: live?.preview === true,
      context: typeof live?.context === 'string' ? live.context : undefined,
    });
  });
  ipcMain.handle('hub:dictationCheck', (_e, provider: string) => dictation.check(provider === 'openai' ? 'openai' : 'server'));
  ipcMain.handle('hub:dictationStats', () => dictation.stats());
  ipcMain.handle('hub:clearDictationStats', () => {
    const st = dictation.clearStats();
    send('hub:dictationStats', st);
    return st;
  });
  // Only this one address and text: nothing from the window goes into it.
  ipcMain.handle('hub:dictationContact', async () => {
    const subject = 'iAgentHub speech server';
    const body = [
      'Hello,',
      '',
      'I would like to use your speech server for voice dictation in iAgentHub (10 EUR a month).',
      '',
      'Name and company:',
      'How many people would use it:',
      '',
      `iAgentHub ${app.getVersion()} on ${process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux'}`,
    ].join('\r\n');
    await shell.openExternal(`mailto:${SPEECH_SERVICE_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`);
  });
  ipcMain.handle('hub:dictateTo', async (_e, id: string, text: string, sendIt: boolean) => {
    const s = manager.list().find((x) => x.id === String(id) && x.managed && x.alive);
    const t = String(text ?? '').trim();
    if (!s) throw new Error('That chat is not running.');
    if (!t) return;
    if (manager.atShell(s.id)) throw new Error('The agent is not running in this chat any more, so the text was not put in: it would run as a command. Start it again with Continue.');
    if (!sendIt) return manager.write(s.id, asPaste(t));
    if (!(await manager.say(s.id, t))) throw new Error('The chat did not take it: the text may be in its input. Press Enter there.');
  });
  ipcMain.handle('hub:chatSay', (_e, chatId: string, to: unknown, text: string) =>
    chats.say(
      String(chatId),
      to && typeof to === 'object' && !Array.isArray(to) ? { chats: Array.isArray((to as { chats?: unknown }).chats) ? (to as { chats: unknown[] }).chats.slice(0, 8).map(String) : [] }
        : Array.isArray(to) ? to.slice(0, 8).map((a) => asAgent(String(a))) : to === 'all' || to === 'both' ? 'all' : asAgent(String(to)),
      String(text ?? ''),
    ),
  );
  ipcMain.handle('hub:chatLeave', (_e, id: string) => chats.leave(String(id)));
  ipcMain.handle('hub:teamModels', async () => {
    codexInstalled = (await codexState().catch(() => ({ installed: codexInstalled }))).installed;
    geminiInstalled = !!geminiCommand();
    return teams.models();
  });
  ipcMain.handle('hub:teams', () => teams.all());
  ipcMain.handle('hub:teamCreate', (_e, o: { cwd: string; name: string; agent?: AgentKind; model: string; prompt: string; auto?: { servers?: unknown }; cols: number; rows: number }) => teams.create(o));
  ipcMain.handle('hub:teamAuto', (_e, id: string, auto: { servers?: unknown } | null) => teams.setAuto(String(id), auto && typeof auto === 'object' ? auto : null));
  ipcMain.handle('hub:teamServers', () => access.teamServers());
  ipcMain.handle('hub:teamAccept', (_e, id: string, workers: TeamWorker[], size: { cols: number; rows: number }) => teams.accept(String(id), Array.isArray(workers) ? workers : [], size));
  ipcMain.handle('hub:teamReject', (_e, id: string, comment: string) => teams.reject(String(id), String(comment ?? '')));
  ipcMain.handle('hub:teamWrapUp', (_e, id: string) => teams.wrapUp(String(id)));
  ipcMain.handle('hub:teamWrapStop', (_e, id: string) => teams.wrapStop(String(id)));
  ipcMain.handle('hub:teamDone', (_e, id: string, note: string) => teams.done(String(id), String(note ?? '')));
  ipcMain.handle('hub:teamStartManager', (_e, id: string, cols: number, rows: number) => manager.startAgain(teams.managerOf(String(id)), Number(cols) || 120, Number(rows) || 34));
  ipcMain.handle('hub:teamRemove', (_e, id: string, close: boolean) => {
    for (const x of teams.remove(String(id))) {
      if (!close) continue;
      manager.remove(x);
      chats.leave(x);
    }
  });
  ipcMain.handle('hub:branches', (_e, ids: string[]) => Promise.all((Array.isArray(ids) ? ids : []).map((id) => branchInfo(inst(id)))));
  ipcMain.handle('hub:mergeBranch', (_e, id: string) => mergeBranch(inst(id)));
  ipcMain.handle('hub:removeCopy', (_e, id: string, force: boolean) => removeCopy(inst(id), !!force));
  ipcMain.handle('hub:codexLogin', () => codexLogin(log));
  // A window signs in on its own; for a browser this process does it, with a code (openPage.ts).
  engine?.set('hub:codexLogin', () => codexLogin(log));
  engine?.set('hub:githubLogin', () => githubLogin(log));
  ipcMain.handle('hub:github', () => github());
  ipcMain.handle('hub:githubLogin', () => githubLogin(log));
  ipcMain.handle('hub:githubLogout', () => githubLogout());
  ipcMain.handle('hub:githubUseIdentity', () => githubUseIdentity());
  ipcMain.handle('hub:secretScan', (_e, cwd: string) => secretScan(String(cwd)));
  ipcMain.handle('hub:githubPublish', (_e, cwd: string, n: string, v: string, d?: string) =>
    githubPublish(String(cwd), String(n ?? ''), v === 'public' ? 'public' : 'private', d ? String(d) : undefined),
  );
  ipcMain.handle('hub:remoteInfo', (_e, cwd: string) => remoteInfo(String(cwd)));
  ipcMain.handle('hub:setVisibility', (_e, cwd: string, v: string) => setVisibility(String(cwd), v === 'public' ? 'public' : 'private'));
  ipcMain.handle('hub:search', async (_e, q: string) => (await searchTranscripts(String(q ?? ''))).map((h) => ({ ...h, hidden: convList.isHidden(h.agent, h.sessionId, h.mtime) || undefined })));
  ipcMain.handle('hub:searchInstances', (_e, q: string) =>
    searchInstanceFiles(
      manager
        .list()
        .filter((s) => !!s.transcriptPath)
        .map((s) => ({ id: s.id, file: s.transcriptPath!, agent: asAgent(s.agent) })),
      String(q ?? '').slice(0, 200),
    ),
  );
  // Deletes a conversation for good, after the user confirmed it. An instance here that has it open is closed first.
  ipcMain.handle('hub:deleteConversation', async (_e, sid: string, who?: AgentKind) => {
    const id = String(sid ?? '');
    const agent: AgentKind = asAgent(who);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error('Invalid conversation id.');
    const mine = manager.list().filter((s) => s.managed && (s.agent ?? 'claude') === agent && s.claudeSessionId?.toLowerCase() === id.toLowerCase());
    for (const s of mine) {
      manager.remove(s.id);
      chats.leave(s.id);
    }
    if (manager.conversationRunning(id)) throw new Error('This conversation is open in a terminal outside iAgentHub. Close it there first.');
    // A closed agent may still write its last lines.
    if (mine.some((s) => s.alive)) await new Promise((r) => setTimeout(r, 1200));
    const inside = (p: string, root: string) => {
      const rel = path.relative(root, p);
      return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
    };
    const parts = (): string[] => {
      const out: string[] = [];
      if (agent === 'gemini') {
        // Its whole folder in agy's brain folder.
        const dir = geminiConversationDir(id);
        if (dir && inside(dir, geminiBrainDir())) out.push(dir);
        return out;
      }
      if (agent === 'codex') {
        // The plain file and the packed one Codex made of it earlier: both are this conversation.
        for (const f of codexRolloutFiles(id)) if (inside(f, path.join(CODEX_HOME, 'sessions'))) out.push(f);
        return out;
      }
      const file = findTranscript(id);
      if (file) out.push(file, path.join(path.dirname(file), id));
      out.push(path.join(CLAUDE_DIR, 'file-history', id), path.join(CLAUDE_DIR, 'session-env', id));
      try {
        for (const n of fs.readdirSync(path.join(CLAUDE_DIR, 'todos'))) if (n.toLowerCase().startsWith(id.toLowerCase())) out.push(path.join(CLAUDE_DIR, 'todos', n));
      } catch {
        /* no todos */
      }
      return out.filter((p) => inside(p, CLAUDE_DIR) && fs.existsSync(p));
    };
    const remove = async () => {
      for (const p of parts()) {
        try {
          await fs.promises.rm(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
        } catch (e) {
          throw new Error(`Could not delete ${path.basename(p)}: ${(e as Error).message}`);
        }
      }
    };
    await remove();
    convList.markDeleted(agent, id);
    clearHistoryCache();
    manager.forgetConversation(id);
    // In case the agent wrote once more while it was closing.
    setTimeout(() => void remove().catch(() => {}), 3000);
  });
  ipcMain.handle('hub:historyHide', (_e, sid: string, who: AgentKind | undefined, hidden: boolean) => {
    const id = String(sid ?? '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Error('Invalid conversation id.');
    convList.setHidden(asAgent(who), id, !!hidden);
  });
  ipcMain.handle('hub:usage', () => usage.state());
  ipcMain.handle('hub:google', (_e, refresh?: boolean) => (refresh ? google.refresh() : google.state()));
  ipcMain.handle('hub:microsoft', (_e, refresh?: boolean) => (refresh ? microsoft.refresh() : microsoft.state()));
  ipcMain.handle('hub:microsoftLogin', (_e, name: string) => microsoft.login(String(name), (l) => send('hub:setupLog', l)));
  const agentArg = (a: unknown): AgentKind => asAgent(a);
  ipcMain.handle('hub:googleConnect', (_e, id: string, secret: string, keys: GoogleKey[], agents: AgentKind[]) =>
    google.connect(id, secret, Array.isArray(keys) ? keys : [], (l) => send('hub:setupLog', l), Array.isArray(agents) ? agents.map(agentArg) : ['claude']),
  );
  ipcMain.handle('hub:googleLogin', (_e, name: string, agent?: AgentKind) => google.login(String(name), (l) => send('hub:setupLog', l), agentArg(agent)));
  ipcMain.handle('hub:googleLogout', (_e, name: string, agent?: AgentKind) => google.logout(String(name), agentArg(agent)));
  ipcMain.handle('hub:googleRemove', (_e, key: GoogleKey, agent?: AgentKind) => google.remove(key, agentArg(agent)));
  ipcMain.handle('hub:googleSetSignature', (_e, sig: MailSignature) => google.setSignature(sig ?? { mode: 'gmail', format: 'html', html: '', text: '' }));
  ipcMain.handle('hub:access', (_e, refresh?: boolean) => {
    return access.load(!!refresh);
  });
  ipcMain.handle('hub:accessSetAllowed', (_e, ids: string[], read?: string[]) => access.setAllowed(Array.isArray(ids) ? ids : [], Array.isArray(read) ? read : []));
  ipcMain.handle('hub:accessSetAgents', (_e, id: string, agents: AgentKind[]) => access.setAgents(String(id), Array.isArray(agents) ? agents : []));
  ipcMain.handle('hub:accessSetMode', (_e, id: string, mode: AccessMode) => access.setMode(String(id), mode));
  ipcMain.handle('hub:accessRoPlan', (_e, id: string, action: 'create' | 'remove', user?: string) => access.roPlan(String(id), action === 'remove' ? 'remove' : 'create', user));
  ipcMain.handle('hub:accessRoApply', (_e, id: string, defaultName: boolean, plan: string) => access.roApply(String(id), !!defaultName, String(plan)));
  ipcMain.handle('hub:accessDecide', (_e, id: string, choice: AccessChoice, keep?: boolean) => access.decide(String(id), choice, keep !== false));
  ipcMain.handle('hub:accessSetAskUnlisted', (_e, agents: AgentKind[]) => access.setAskUnlisted(Array.isArray(agents) ? agents : []));
  ipcMain.handle('hub:accessRulePreview', (_e, rule: Partial<AccessRule>) => access.rulePreview(rule ?? {}));
  ipcMain.handle('hub:accessSetRule', (_e, rule: Partial<AccessRule>) => access.setRule(rule ?? {}));
  ipcMain.handle('hub:accessRemoveRule', (_e, id: string) => access.removeRule(String(id)));
  ipcMain.handle('hub:accessSetSource', (_e, src: { kind?: string; url?: string }) => access.setSource({ kind: src?.kind, url: src?.url }));
  ipcMain.handle('hub:accessCancelSignIn', () => access.cancelSignIn());
  ipcMain.handle('hub:accessInspectSource', () => access.inspectSource());
  ipcMain.handle('hub:accessRevoke', (_e, id: string) => access.revoke(String(id)));
  ipcMain.handle('hub:accessAddTimeGrant', async (_e, g: Parameters<AccessManager['addTimeGrant']>[0]) => {
    // The VMs to snapshot are found by iAgentHub here; nothing about them is taken from the window.
    const ids = Array.isArray(g?.entryIds) ? g.entryIds.map(String) : [];
    const agent = asAgent(g?.agent);
    const sn = await access.grantSnapshots(undefined, ids, agent);
    return access.addTimeGrant({
      entryIds: ids,
      date: g.date,
      time: g.time,
      minutes: g.minutes,
      agent,
      ...(g.scheduleId ? { scheduleId: g.scheduleId } : {}),
      snapshots: 'list' in sn ? sn.list : [],
      noSnapshots: g.noSnapshots === true,
    });
  });
  ipcMain.handle('hub:accessTimeGrantSnapshots', (_e, id: string, on: boolean) => access.setTimeGrantSnapshots(String(id), on === true));
  ipcMain.handle('hub:accessRemoveTimeGrant', (_e, id: string) => access.removeTimeGrant(String(id)));
  ipcMain.handle('hub:accessForgetPin', (_e, key: string) => access.forgetPin(String(key)));
  ipcMain.handle('hub:accessInstall', (_e, part: import('../shared/types').AccessPart | 'all') => {
    if (!['pwsh', 'module', 'poshSsh', 'winRm', 'rdm', 'all'].includes(part)) throw new Error('Unknown part.');
    return access.install(part, (l) => send('hub:setupLog', l));
  });
  ipcMain.handle('hub:accessOpenInRdm', (_e, id: string) => access.openInRdm(String(id)));
  ipcMain.handle('hub:restoreList', () => (reopening ? [] : manager.restoreList()));
  ipcMain.handle('hub:cutOffList', () => (reopening ? [] : manager.cutOffList()));
  ipcMain.handle('hub:restoreAll', (_e, cols: number, rows: number, goOn: boolean) => {
    const failed = manager.restoreAll(cols, rows, goOn === true);
    if (failed.length) throw new Error(`Could not reopen: ${failed.join('; ')}`);
  });
  ipcMain.handle('hub:restoreDismiss', () => manager.restoreDismiss());
  ipcMain.handle('hub:list', () => sessionsForWindow());
  ipcMain.handle('hub:devices', () => devices.getState());
  ipcMain.handle('hub:devicesAllowChats', (_e, peerId: string, allow: boolean) => devices.allowChats(peerId, allow));
  ipcMain.handle('hub:devicesAllowAnswers', (_e, peerId: string, allow: boolean) => devices.allowAnswers(peerId, allow));
  ipcMain.handle('hub:devicesAllowServices', (_e, peerId: string, allow: boolean) => devices.allowServices(String(peerId), allow === true));
  ipcMain.handle('hub:devicesAllowControl', (_e, peerId: string, allow: boolean, via: unknown) => devices.allowControl(String(peerId), allow === true, via === 'discord' ? 'discord' : 'telegram'));
  ipcMain.handle('hub:devicesPleaseShareAccounts', (_e, peerId: string) => devices.pleaseShareAccounts(String(peerId)));
  ipcMain.handle('hub:devicesShareAccounts', (_e, peerId: string, share: boolean) => devices.shareAccounts(String(peerId), share === true));
  ipcMain.handle('hub:devicesUseServices', (_e, peerId: string, use: boolean) => devices.useServices(String(peerId), use === true));
  ipcMain.handle('hub:remoteChatAnswer', (_e, peerId: string, id: string, question: string, choice: number) =>
    devices.answerChat(peerId, id, question, choice),
  );
  const peerCalled = (where: string) => {
    const p = devices.getState().peers.find((x) => x.name === where && x.online) ?? devices.getState().peers.find((x) => x.name === where);
    if (!p) throw new Error(`${where} is not paired any more.`);
    return p.id;
  };
  ipcMain.handle('hub:remoteWraps', () => devices.remoteWraps());
  ipcMain.handle('hub:remoteWrap', (_e, where: string, team: string, what: string, check?: number) => devices.wrapThere(peerCalled(String(where)), String(team), String(what), Number(check) || undefined));
  // An older iAgentHub there does not know it: each chat is then looked at by itself, as before.
  ipcMain.handle('hub:remoteTeamMissing', (_e, where: string, team: string) => devices.teamMissing(peerCalled(String(where)), String(team)).catch(() => ''));
  ipcMain.handle('hub:remoteChats', () => devices.remoteChats());
  ipcMain.handle('hub:remoteChatStart', (_e, peerId: string, input: RemoteChatStart) => devices.startChat(peerId, input));
  ipcMain.handle('hub:remoteChatAction', (_e, peerId: string, id: string, action: RemoteChatAction, text?: string) =>
    devices.chatAction(peerId, id, action, text),
  );
  ipcMain.handle('hub:devicesPair', () => devices.startPairing());
  ipcMain.handle('hub:devicesStopPair', () => devices.stopPairing());
  ipcMain.handle('hub:devicesScan', () => devices.scan());
  ipcMain.handle('hub:devicesJoin', (_e, code: string, address?: string) => devices.join(String(code ?? ''), typeof address === 'string' ? address : undefined));
  ipcMain.handle('hub:devicesRemove', (_e, id: string) => {
    devices.remove(String(id));
    return devices.getState();
  });
  ipcMain.handle('hub:devicesRename', (_e, name: string) => {
    devices.rename(String(name ?? ''));
    return devices.getState();
  });
  ipcMain.handle('hub:devicesOptions', (_e, o: Partial<SyncOptions>) => {
    devices.setOptions(o ?? {});
    return devices.getState();
  });
  ipcMain.handle('hub:devicesSyncNow', () => devices.syncAll());
  ipcMain.handle('hub:devicesAddresses', (_e, id: string, list: string[]) => {
    devices.setAddresses(String(id), Array.isArray(list) ? list.map(String) : []);
    return devices.getState();
  });
  ipcMain.handle('hub:devicesMapFolder', (_e, peerId: string, remote: string, local: string | null) => {
    devices.mapFolder(String(peerId), String(remote), local ? path.resolve(String(local)) : null);
    return devices.getState();
  });
  ipcMain.handle('hub:devicesCreateFolder', (_e, peerId: string, remote: string, files?: boolean) => {
    if (files === true) return devices.createWithFiles(String(peerId), String(remote));
    devices.createHere(String(peerId), String(remote));
    return devices.getState();
  });
  ipcMain.handle('hub:devicesCreateAll', (_e, files?: boolean) => devices.createAllHere(undefined, files === true, (l) => send('hub:setupLog', l)));
  ipcMain.handle('hub:devicesGetFromGitInto', (_e, dir: string) => devices.getFromGitInto(String(dir ?? ''), (l) => send('hub:setupLog', l)));
  ipcMain.handle('hub:devicesSyncFiles', (_e, peerId: string, remote: string, local: string | null) =>
    devices.setFileSync(String(peerId), String(remote), typeof local === 'string' && local ? path.resolve(local) : null),
  );
  ipcMain.handle('hub:devicesCloneFolder', (_e, peerId: string, remote: string) => devices.cloneHere(String(peerId), String(remote), (l) => send('hub:setupLog', l)));
  ipcMain.handle('hub:takeOver', (_e, agent: AgentKind, id: string, seen?: string) => devices.takeOver(asAgent(agent), String(id ?? ''), String(seen ?? '')));
  ipcMain.handle('hub:openOn', (_e, id: string) => devices.openOn(String(id ?? '')) ?? null);
  ipcMain.handle('hub:routePreview', (_e, prompt: string, cwd?: string) =>
    previewRoute(String(prompt ?? '').slice(0, 20_000), typeof cwd === 'string' ? cwd : undefined));
  // Files added to the first message go into a folder of the new chat before it starts.
  const withFiles = async (files: unknown, project: string | undefined, prompt: string | undefined, start: (id: string | undefined, prompt: string | undefined) => string) => {
    const list = Array.isArray(files) ? files.filter((f): f is string => typeof f === 'string' && !!f) : [];
    if (!list.length) return start(undefined, prompt);
    const root = manager.filesRoot();
    const a = await attachFiles(root, list, project, PASTE_DIR, prompt);
    try {
      return start(a.id, a.prompt);
    } catch (e) {
      await dropFiles(root, a.id);
      throw e;
    }
  };
  ipcMain.handle('hub:create', async (_e, o: NewChatOptions) => {
    // Team instances start only from a team's plan.
    const role = o.roleId ? roles.get(String(o.roleId)) : undefined;
    if (o.roleId && !role) throw new Error('That role is not saved any more. Choose another one.');
    const choice = chatAgent(o.agent, role?.agent);
    const route = choice === 'auto' ? await previewRoute(o.prompt?.slice(0, 20_000) ?? '', o.cwd, true) : undefined;
    const agent = route ? confirmRoute(route, o.expectedAgent) : asAgent(choice);
    const id = await withFiles(o.files, o.worktree ? undefined : o.cwd, o.prompt, (id, prompt) => manager.create({
      ...o, id, prompt, team: undefined, roleId: undefined, agent, autoReason: route?.reason,
      role: role ? { name: role.name, text: role.instructions, readOnly: role.readOnly } : undefined,
      // The role's model only fits the role's agent.
      model: (route ? '' : o.model) || (role && agent === role.agent ? role.model : '') || undefined,
    }));
    prefs.set({ lastCwd: path.resolve(o.cwd) });
    return id;
  });
  // New chat from here: a chat in the same folder and group, shown under that one, that knows what was said there.
  ipcMain.handle('hub:newChatFrom', async (_e, o: { fromId: string; agent: AgentKind; model?: string; name?: string; message?: string; files?: string[]; context: boolean; cols: number; rows: number }) => {
    const from = manager.list().find((s) => s.id === String(o.fromId));
    if (!from) throw new Error('That chat is not on the list any more.');
    const agent: AgentKind = asAgent(o.agent);
    let said = '';
    let file: string | undefined;
    if (o.context !== false && from.claudeSessionId) {
      file = conversationFile(from);
      if (file) said = turnsText(recentTurns(file, from.agent ?? 'claude'), 12_000);
    }
    const label = displayName(from);
    const cwd = from.worktreePath || from.cwd;
    const id = await withFiles(o.files, cwd, String(o.message ?? '').trim() || undefined, (id, message) => manager.create({
      id,
      agent,
      cwd,
      // Without a name, its title would be the start of the context; the user's message or the chat it came from says more.
      name: String(o.name ?? '').trim().slice(0, 80) || String(o.message ?? '').trim().split('\n')[0].slice(0, 50).trim() || `From ${label}`.slice(0, 80),
      prompt: o.context === false ? message : fromChatPrompt(label, said, file ? readAllOf(from.id) : undefined, message ?? ''),
      model: String(o.model ?? '').trim() || undefined,
      openedBy: { id: from.id, name: label.slice(0, 60), byUser: true },
      cols: Math.floor(o.cols) || 140,
      rows: Math.floor(o.rows) || 38,
    }));
    if (from.group) manager.setGroup([id], from.group);
    return id;
  });
  ipcMain.handle('hub:movePreview', (_e, id: string, to: { project?: string; newProject?: string }) => movePreview(String(id), cleanTo(to)));
  ipcMain.handle('hub:moveChat', (_e, id: string, to: { project?: string; newProject?: string }, only?: string[]) =>
    moveChat(String(id), cleanTo(to), Array.isArray(only) ? only.map(String) : undefined),
  );
  ipcMain.handle('hub:resume', (_e, o: ResumeOptions) => manager.resume(o));
  ipcMain.handle('hub:restart', (_e, id: string, cols: number, rows: number) => manager.restart(id, cols, rows));
  ipcMain.handle('hub:chatPlace', (_e, id: string, sync?: boolean) => chatPlace(String(id ?? ''), sync === true));
  ipcMain.handle('hub:settleWaiting', (_e, peerId: string, remote: string, folder?: string) =>
    devices.settleWaiting(String(peerId), String(remote), typeof folder === 'string' && folder ? folder : undefined, (l) => send('hub:setupLog', l)),
  );
  ipcMain.handle('hub:setChatPlace', (_e, id: string, c: { folder?: string; clone?: boolean; keep?: boolean }) =>
    setChatPlace(String(id ?? ''), { folder: typeof c?.folder === 'string' ? c.folder : undefined, clone: c?.clone === true, keep: c?.keep === true }),
  );
  ipcMain.handle('hub:devicesBuildFolders', (_e, peerId: string, local: string) => devices.buildFolders(String(peerId), String(local)));
  ipcMain.handle('hub:devicesSetBuildFolders', (_e, peerId: string, local: string, list: string[]) =>
    devices.setBuildFolders(String(peerId), String(local), Array.isArray(list) ? list.map(String) : []),
  );
  ipcMain.handle('hub:devicesPull', (_e, dir: string) => devices.pullHere(String(dir ?? '')));
  ipcMain.handle('hub:takeOverPlan', (_e, where: string) => takeOverPlan(String(where ?? '')));
  ipcMain.handle('hub:takeOverBegin', (_e, where: string, ids: string[]) => takeOverBegin(String(where ?? ''), Array.isArray(ids) ? ids.map(String) : []));
  ipcMain.handle('hub:takeOverGroup', (_e, where: string, ids: string[]) => takeOverGroup(String(where ?? ''), Array.isArray(ids) ? ids.map(String) : []));
  ipcMain.handle('hub:takeOverStarted', (_e, id: string, goOnFrom?: string, error?: string) => {
    markTakeOver([String(id)], error ? 'closed' : 'started', error ? String(error).slice(0, 2000) : undefined);
    if (!error && goOnFrom) manager.goOnFrom(String(id), String(goOnFrom).slice(0, 80));
  });
  ipcMain.handle('hub:takeOverLeft', () => takeOverLeft());
  ipcMain.handle('hub:takeOverAgain', (_e, id: string, cols: number, rows: number) => takeOverAgain(String(id), Number(cols), Number(rows)));
  ipcMain.handle('hub:takeOverForget', () => {
    takeOverLeft();
    for (const x of takeOverList?.items ?? []) if (leftClosed(x)) x.state = 'stayed';
    saveTakeOver();
  });
  ipcMain.handle('hub:kill', (_e, id: string) => manager.kill(id));
  ipcMain.handle('hub:remove', (_e, id: string) => {
    const r = manager.remove(id);
    chats.leave(String(id));
    return r;
  });
  ipcMain.handle('hub:rename', (_e, id: string, name: string) => manager.rename(id, String(name ?? '')));
  ipcMain.handle('hub:markChat', (_e, id: string, mark: { unread?: unknown; todo?: unknown }) => {
    const s = manager.list().find((x) => x.id === String(id));
    if (!s) return;
    if (typeof mark?.unread === 'boolean') manager.patch(s.id, mark.unread ? { unread: true, markedUnread: true } : { unread: undefined, markedUnread: undefined });
    if (typeof mark?.todo === 'boolean') manager.patch(s.id, { todo: mark.todo || undefined });
  });
  ipcMain.handle('hub:setGroup', (_e, ids: string[], group: string) => manager.setGroup(Array.isArray(ids) ? ids.map(String) : [], String(group ?? '')));
  registerStats((channel, handler) => ipcMain.handle(channel, handler), () => ({
    // Can be made again at any time, so it is not in the data folder that is backed up.
    cache: path.join(app.getPath('userData'), 'stats-cache.json'),
    sources: [
      { agent: 'claude', root: PROJECTS_DIR },
      { agent: 'codex', root: path.join(CODEX_HOME, 'sessions') },
    ],
  }), send);
  ipcMain.handle('hub:daily', (_e, day: string) => dailyOf(String(day)));
  ipcMain.handle('hub:dailyText', async (_e, day: string) => dailyText(await dailyOf(String(day))));
  ipcMain.handle('hub:llms', () => llms.all());
  ipcMain.handle('hub:llmSave', (_e, input: OwnLlmInput) => llms.save((input ?? {}) as OwnLlmInput));
  ipcMain.handle('hub:llmRemove', (_e, id: string) => llms.remove(String(id ?? '')));
  ipcMain.handle('hub:llmTest', (_e, input: { id?: string; baseUrl: string; model?: string; key?: string; api?: string }) =>
    llms.test({ id: typeof input?.id === 'string' ? input.id : undefined, baseUrl: String(input?.baseUrl ?? ''), model: typeof input?.model === 'string' ? input.model : undefined, key: typeof input?.key === 'string' ? input.key : undefined, api: input?.api === 'openai' || input?.api === 'anthropic' ? input.api : undefined }),
  );
  ipcMain.handle('hub:groups', () => groups.all());
  ipcMain.handle('hub:setGroupInfo', (_e, name: string, patch: unknown) => groups.set(String(name ?? ''), patch));
  ipcMain.handle('hub:renameGroupInfo', (_e, from: string, to: string) => groups.rename(String(from ?? ''), String(to ?? '')));
  ipcMain.handle('hub:queueAdd', (_e, id: string, q: { text: string; to?: string; withAnswer?: boolean }) =>
    autopilot.add(String(id), { text: String(q?.text ?? ''), to: typeof q?.to === 'string' ? q.to : undefined, withAnswer: !!q?.withAnswer }),
  );
  ipcMain.handle('hub:queueRemove', (_e, id: string, item: string) => autopilot.remove(String(id), String(item)));
  ipcMain.handle('hub:queuePause', (_e, id: string, on: boolean) => autopilot.pause(String(id), !!on));
  ipcMain.handle('hub:autoContinue', (_e, id: string, on: boolean) => autopilot.autoContinue(String(id), !!on));
  ipcMain.handle('hub:limitHandover', (_e, id: string, agent?: string, model?: string) =>
    autopilot.limitHandover(String(id), agent ? asAgent(agent) : undefined, llmIdOf(model) ? String(model) : undefined),
  );
  ipcMain.handle('hub:handover', (_e, id: string) => autopilot.handover(String(id)));
  // A test notification, so the user sees whether the system shows them.
  ipcMain.handle('hub:testNotice', () => {
    if (!worker && !Notification.isSupported()) return false;
    showNotice('iAgentHub', 'Notifications work. You get one like this when a chat needs you, finishes or stops.');
    return true;
  });
  ipcMain.handle('hub:undoSteps', (_e, id: string) => undo.list(String(id)));
  ipcMain.handle('hub:undoStep', (_e, id: string, step: string) => {
    if (manager.list().find((s) => s.id === id)?.status === 'working') throw new Error('Wait until it is done, so it does not change the same files now.');
    return undo.undo(String(id), String(step));
  });
  ipcMain.handle('hub:chatFolder', () => {
    const dir = path.join(storage.dataDir, 'No project');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  });
  ipcMain.handle('hub:checkFolder', (_e, folder: string) => checkFolder(String(folder ?? ''), fullPrefs().projectsRoot!));
  ipcMain.handle('hub:makeFolder', (_e, folder: string) => makeFolder(String(folder ?? ''), fullPrefs().projectsRoot!));
  ipcMain.handle('hub:newProject', (_e, raw: string, where?: string) => {
    const name = String(raw ?? '').trim();
    if (!name) throw new Error('Give the project a name.');
    if (name.length > 80 || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /^\.|[. ]$/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) throw new Error('This name can not be used for a folder.');
    const parent = String(where ?? '').trim();
    if (parent && (!path.isAbsolute(parent) || !fs.statSync(parent, { throwIfNoEntry: false })?.isDirectory())) throw new Error('The folder to create it in was not found.');
    const dir = path.join(parent || fullPrefs().projectsRoot!, name);
    if (fs.existsSync(dir)) throw new Error(`"${name}" is already there. Choose it under Project.`);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  });
  ipcMain.handle('hub:snapshot', (_e, id: string) => manager.snapshot(id));
  ipcMain.on('hub:write', (_e, id: string, data: string) => {
    if (debug) console.log('[in]', id.slice(0, 8), JSON.stringify(data));
    manager.write(id, data);
  });
  ipcMain.on('hub:resize', (_e, id: string, cols: number, rows: number) => manager.resize(id, cols, rows));
  // ---- Other windows: chats moved out of the main one, the overview on its own ----
  ipcMain.handle('hub:windowOpen', (_e, kind: WindowKind, ids?: string[]) => {
    if (kind !== 'chats' && kind !== 'wall' && kind !== 'app') throw new Error('Unknown window.');
    openExtraWindow(kind, Array.isArray(ids) ? ids.map(String) : []);
  });
  ipcMain.handle('hub:windowInfo', (e): WindowInfo => {
    const w = BrowserWindow.fromWebContents(e.sender);
    const x = w ? extras.get(w.id) : undefined;
    return x && w ? { kind: x.kind, wid: w.id, ids: x.ids } : { kind: 'main', wid: win?.id ?? 0, ids: [] };
  });
  ipcMain.handle('hub:windowSetChats', (e, ids: string[]) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w && extras.get(w.id)?.kind === 'chats') setWindowChats(w.id, Array.isArray(ids) ? ids.map(String) : []);
  });
  ipcMain.handle('hub:windowBringBack', (_e, id: string) => {
    const wid = detachedMap()[id];
    const x = wid === undefined ? undefined : extras.get(wid);
    if (x) setWindowChats(wid, x.ids.filter((v) => v !== id));
    focusWindow();
    if (win && !win.isDestroyed()) win.webContents.send('hub:select', id);
  });
  ipcMain.handle('hub:windowShowChat', (_e, id: string) => {
    if (detachedMap()[id] === undefined) focusWindow();
    selectChat(String(id));
  });
  ipcMain.handle('hub:detached', () => detachedMap());
  ipcMain.on('hub:refitAll', (_e, id?: string) => send('hub:refit', typeof id === 'string' ? id : undefined));
  // The list of servers as last read (for their names); nothing is read again.
  ipcMain.handle('hub:accessNow', () => access.state(true));
  ipcMain.handle('hub:crossChecks', () => crossChecks?.list() ?? []);
  ipcMain.handle('hub:crossCheckAnyway', (_e, author: string, ref?: string) => crossChecks?.anyway(String(author), ref === undefined ? undefined : String(ref)));
  ipcMain.handle('hub:crossCheckChoose', (_e, author: string, ref: string, option: string, remember?: boolean) => crossChecks?.choose(String(author), String(ref), String(option), remember === true));
  ipcMain.handle('hub:crossCheckChats', () => crossChecks?.chosenFor() ?? {});
  ipcMain.handle('hub:setCrossCheckChat', (_e, id: string, by: CrossCheckBy | null) => {
    if (!manager.list().some((s) => s.id === id && s.managed)) throw new Error('That chat is not there any more.');
    crossChecks?.chooseFor(id, by);
    return crossChecks?.chosenFor() ?? {};
  });

  ipcMain.on('hub:selected', (e, id: string | null) => {
    selectedId = id;
    if (!client) markRead(id, true);
    if (worker) {
      if (id) chats?.catchUp(String(id));
      return;
    }
    // A whole-app window remembers the chat it shows, to show it again at the next start.
    const w = BrowserWindow.fromWebContents(e.sender);
    const x = w ? extras.get(w.id) : undefined;
    if (x?.kind === 'app' && id && x.ids[0] !== id) {
      x.ids = [String(id)];
      saveWindows();
    }
    // Switching to an agent of a shared chat: it hears what the other said meanwhile.
    if (id) chats?.catchUp(String(id));
  });
  ipcMain.handle('hub:pickFolder', async (_e, defaultPath?: string, title?: string) => {
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, { title: title || 'Choose the project folder', defaultPath, properties: ['openDirectory', 'createDirectory'] });
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  });
  ipcMain.handle('hub:pickFiles', async (_e, defaultPath?: string, title?: string) => {
    if (!win) return [];
    const r = await dialog.showOpenDialog(win, { title: title || 'Choose files', defaultPath, properties: ['openFile', 'multiSelections'] });
    return r.canceled ? [] : r.filePaths.slice(0, 20);
  });
  ipcMain.handle('hub:history', async () => (await listHistory()).map((i) => ({ ...i, hidden: convList.isHidden(i.agent, i.sessionId, i.mtime) || undefined })));
  ipcMain.handle('hub:hooks', () => hooksState());
  ipcMain.handle('hub:hooksInstall', () => {
    installHooks();
    if (geminiCommand()) installGeminiHooks(HOOK_PORT);
    prefs.set({ hooksDisabled: false });
    return hooksState();
  });
  ipcMain.handle('hub:hooksUninstall', () => {
    uninstallHooks();
    try {
      uninstallGeminiHooks();
    } catch (e) {
      console.error('[gemini] hooks removal failed', e);
    }
    prefs.set({ hooksDisabled: true });
    return hooksState();
  });
  ipcMain.handle('hub:openFolder', async (_e, p: string) => {
    // A folder the user chose may be on another computer; any other such path is not opened.
    if (isNetworkPath(p) && !isKnownFolder(p))
      throw new Error('Files on other computers (\\\\server\\share) open only outside iAgentHub.');
    const err = worker ? await runtime.desktop?.call<string>('open', p) : await shell.openPath(p);
    if (err) throw new Error(err);
  });
  ipcMain.on('hub:logReport', (_e, kind: string, text: string) => windowReport(String(kind), String(text)));
  ipcMain.handle('hub:openLogs', async () => {
    const err = await shell.openPath(logDir());
    if (err) throw new Error(err);
  });
  ipcMain.handle('hub:openExternal', async (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) await shell.openExternal(url);
  });
  ipcMain.handle('hub:clipRead', () => clipboard.readText());
  ipcMain.handle('hub:fileStat', async (_e, p: string) => {
    if (isNetworkPath(p)) return null;
    try {
      const st = await fs.promises.stat(path.resolve(String(p)));
      return st.isFile() ? { mtime: st.mtimeMs, size: st.size } : null;
    } catch {
      return null;
    }
  });
  ipcMain.handle('hub:locateFile', (_e, dir: string, names: string[]) => locateFile(String(dir ?? ''), Array.isArray(names) ? names.map(String).slice(0, 4) : []));
  ipcMain.handle('hub:recentMedia', (_e, dir: string, since: number) => recentMedia(String(dir ?? ''), Number(since) || 0));
  ipcMain.handle('hub:showInFolder', (_e, p: string) => {
    if (!isNetworkPath(p)) shell.showItemInFolder(path.resolve(String(p)));
  });
  ipcMain.handle('hub:copyImage', async (_e, dataUrl: string) => {
    const m = /^data:image\/png;base64,(.+)$/.exec(String(dataUrl ?? ''));
    if (!m) throw new Error('This image could not be copied.');
    const png = Buffer.from(m[1], 'base64');
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
  });
  ipcMain.handle('hub:clipWrite', (_e, t: string) => clipboard.writeText(String(t ?? '')));
  ipcMain.handle('hub:clipHasImage', async () => {
    try {
      return (await clipboard.read()).some((i) => i.types.some((t) => t.startsWith('image/')));
    } catch {
      return false;
    }
  });
  // What a paste gives the agent when the clipboard holds no text: an image (saved to a file) or copied files.
  ipcMain.handle('hub:clipFiles', async () => {
    try {
      const items = await clipboard.read();
      for (const it of items) {
        const t = it.types.find((x) => x === 'image/png') ?? it.types.find((x) => x.startsWith('image/'));
        if (!t) continue;
        const blob = (await it.getType(t)) as Blob;
        const ext = t === 'image/jpeg' ? 'jpg' : t.split('/')[1].replace(/[^a-z0-9]/g, '') || 'png';
        return [await saveForAgent(new Uint8Array(await blob.arrayBuffer()), `pasted-image.${ext}`)];
      }
      for (const it of items) {
        if (!it.types.includes('text/uri-list')) continue;
        const list = String(await ((await it.getType('text/uri-list')) as Blob).text());
        const paths = list
          .split(/\r?\n/)
          .filter((u) => u.startsWith('file:'))
          .map((u) => fileURLToPath(u.trim()));
        if (paths.length) return paths;
      }
    } catch (e) {
      console.error('[clipboard]', e);
    }
    return [];
  });
  // A file dropped without a path on disk (for example an image dragged from a browser).
  ipcMain.handle('hub:saveDropped', (_e, name: string, bytes: Uint8Array) => {
    if (!(bytes instanceof Uint8Array) || bytes.length > 200 * 1024 * 1024) throw new Error('This file can not be passed on.');
    return saveForAgent(bytes, String(name ?? 'file'));
  });
  ipcMain.on('hub:devtools', () => win?.webContents.toggleDevTools());
}
