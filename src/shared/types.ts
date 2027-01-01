import type { TriggerApi } from './workflowTriggers';

export type SessionStatus = 'starting' | 'working' | 'waiting' | 'idle' | 'ended' | 'error';

export type AgentKind = 'claude' | 'codex' | 'gemini';
export type AgentChoice = AgentKind | 'auto';
export type RouterTask = 'review' | 'security' | 'tests' | 'code' | 'writing' | 'ops' | 'research';

export interface RoutePreview {
  agent: AgentKind | null;
  reason: string;
}

export interface TokenCounts {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

export interface StatsRow extends TokenCounts {
  cwd: string;
  agent: AgentKind;
  day: string;
}

export interface StatsProgress {
  scanned: number;
  total: number;
}

/** Colour, notes and tasks of a group. */
export interface GroupInfo {
  /** 1 to 8. */
  colour?: number;
  notes: string;
  tasks: { id: string; text: string; done: boolean }[];
}

export interface DailyProject {
  name: string;
  cwd: string;
  instances: { id: string; title: string; agent: AgentKind; status: SessionStatus; answer?: string; waits?: string }[];
  commits: { hash: string; at: number; subject: string }[];
}

/** What was done on a day (YYYY-MM-DD). */
export interface Daily {
  day: string;
  projects: DailyProject[];
}

/** A helper an agent runs inside its own conversation: not a chat of its own, shown under the chat that started it. */
export interface SubAgentInfo {
  /** The agent's own id for it, or the id of the call that started it until it reports. */
  id: string;
  agentId?: string;
  callId?: string;
  /** Its kind, e.g. Explore, Plan, general-purpose. */
  kind?: string;
  /** What it was asked to do, in a few words. */
  task?: string;
  /** The start of what it was told. */
  prompt?: string;
  status: 'running' | 'done' | 'stopped';
  startedAt: number;
  endedAt?: number;
  /** What it does now. */
  activity?: string;
  /** Tool calls it made. */
  steps?: number;
  /** The start of its answer. */
  result?: string;
  /** Runs on while its chat goes on. */
  background?: boolean;
}

export interface HubSession {
  /** Hub's own id for this instance (stable across /clear and resume). */
  id: string;
  /** Which agent runs in it. Missing means Claude Code (instances saved before Codex support). */
  agent?: AgentKind;
  /** Current conversation id (Claude Code session id, or Codex conversation id; empty until Codex starts one). */
  claudeSessionId: string;
  cwd: string;
  /** Name the user gave it in the hub. */
  name?: string;
  /** Group the user put it in (any instances, Claude Code or Codex, open or closed). */
  group?: string;
  /** When the group was last set or taken away, so another computer's older list does not undo it. */
  groupAt?: number;
  /** Title Claude Code generated for the conversation. */
  aiTitle?: string;
  firstPrompt?: string;
  lastPrompt?: string;
  summary?: string;
  lastAssistant?: string;
  /** What it is doing right now, e.g. "Menja auth.ts". */
  activity?: string;
  /** Why it waits for the user, or the error text. */
  waitingReason?: string;
  gitBranch?: string;
  status: SessionStatus;
  statusSince: number;
  createdAt: number;
  updatedAt: number;
  /** Started from the hub, so it has a terminal here. */
  managed: boolean;
  /** Its terminal process is running. */
  alive: boolean;
  /** It produced terminal output since the hub started. */
  ranThisRun: boolean;
  transcriptPath?: string;
  /** Token use read from the transcript. */
  usage?: UsageInfo;
  /** Name of the git worktree Claude made for this instance (claude -w). */
  worktree?: string;
  /** Folder of that worktree, learned from the hooks. */
  worktreePath?: string;
  /** It was running when the hub last closed, so it can be reopened. */
  openAtExit?: boolean;
  /** It was in the middle of its work when its program ended (or iAgentHub closed). */
  cutOff?: boolean;
  /** Files Claude created or edited in this instance, newest first. */
  changedFiles?: ChangedFile[];
  /** Messages sent one after the other whenever it is ready. */
  queue?: QueuedMessage[];
  queuePaused?: boolean;
  /** Why the queue waits. */
  queueNote?: string;
  /** Continue by itself when a usage limit that stopped it is over. */
  autoContinue?: boolean;
  /** A usage limit stopped it; `until` is when that is over, if known. */
  limit?: { at: number; until?: number };
  /** It answered, stopped or asked something while you were looking elsewhere; cleared when you open it. */
  unread?: boolean;
  /** You marked it as unread yourself (Mark as unread): it stays so until you open it again, also while it is in front. */
  markedUnread?: boolean;
  /** You marked it To do: something is still to be done there. Stays until you take the mark off. */
  todo?: boolean;
  /** Its work was handed over to another agent when a usage limit stopped it. */
  handedTo?: { id: string; agent: AgentKind };
  /** Name of the other computer where this conversation is open right now (Settings → Devices). */
  openOn?: string;
  /** Came from another computer: its name. */
  syncedFrom?: string;
  /** Where it worked on the other computer it was last on: the project by its Git address, branch, commit and folder in it. */
  origin?: { computer: string; peerId: string; cwd: string; top?: string; key?: string; url?: string; sub?: string; branch?: string; commit?: string; guessed?: boolean };
  /** The folder here is settled for that origin (found by its Git address, or chosen by the user). */
  placed?: string;
  /** Model it was started with; empty means the agent's own default. */
  model?: string;
  /** Its place in a team led by a manager. */
  team?: TeamRef;
  /** Gemini: the mark of iAgentHub's instructions this conversation was given last. */
  hubMark?: string;
  /** Helpers the agent started inside its own conversation (Claude's sub-agents, Gemini's helper conversations), while iAgentHub runs. */
  subagents?: SubAgentInfo[];
  /** Another instance opened it with a task (asked by the user there); its answers go back to that one. */
  openedBy?: OpenedBy;
  /** Another computer of the user started it here (Settings → Devices): that computer's name. */
  startedFrom?: string;
  /** The main conversation of Telegram and Discord: it only talks, with no tools. */
  phoneMain?: boolean;
  /** Cross-check: the chat whose changes this one checks (it only reads). */
  reviewerOf?: string;
  /** The role the user started it with (Settings → Agent roles): told to the agent at every start. */
  role?: ChatRole;
  /** Local explanation shown after Auto starts the chat. */
  autoReason?: string;
}

/** A role as a chat keeps it, so it still applies when the role is changed or removed later. */
export interface ChatRole {
  name: string;
  text: string;
  /** Only reads: edits are stopped and commands that may change something ask the user (like a Cross-check). */
  readOnly?: boolean;
}

/** A saved role (Settings → Agent roles): the agent, model and instructions a chat starts with. */
export interface AgentRole {
  id: string;
  name: string;
  agent: AgentKind;
  /** Empty: the agent's default. */
  model: string;
  instructions: string;
  readOnly: boolean;
}

export interface OpenedBy {
  /** The instance that opened it. */
  id: string;
  /** Its short name, as that instance calls it. */
  name: string;
  /** Opened by the user from that chat (New chat from here): shown under it, but its answers do not go back to it. */
  byUser?: boolean;
}

export interface TeamRef {
  /** The team's id. */
  id: string;
  role: 'manager' | 'worker';
  /** Its name in the team, e.g. "Dev API". */
  name: string;
  /** What it does, e.g. developer or tester. */
  job?: string;
}

/** One thing said in a conversation that Claude and Codex share. */
export interface SharedChatTurn {
  who: 'user' | AgentKind;
  text: string;
  at: number;
  /** The instance that said it (Claude or Codex). */
  inst?: string;
  /** The user said it to this instance only. */
  to?: string;
}

/** A conversation Claude and Codex share: each keeps its own, and iAgentHub passes on what the other said. */
export interface SharedChat {
  id: string;
  createdAt: number;
  /** Its instances. */
  members: string[];
  turns: SharedChatTurn[];
  /** For each instance: how many turns it has heard. */
  seen: Record<string, number>;
  /** Instances that joined and have not said yet that they are up to date: told everything again when they start. */
  brief?: string[];
  /** Number of turns (the list sent to the window leaves the turns out). */
  count?: number;
}

/** An own LLM: Claude Code runs with this server and model instead of Anthropic's (Settings → Own LLM). */
export interface OwnLlm {
  /** 8 hex characters; chats name it as model "llm:<id>". */
  id: string;
  name: string;
  /** Without /v1: Claude Code adds /v1/messages itself. */
  baseUrl: string;
  /** openai: the server has only OpenAI's Chat Completions API; iAgentHub translates. Missing: Anthropic's Messages API. */
  api?: 'openai';
  model: string;
  /** For Claude Code's small tasks (titles, summaries); the main model when empty. */
  smallModel?: string;
  /** A browser through Playwright's MCP server, which the model can use like Claude in Chrome. */
  browser: boolean;
  /** The model's context window in tokens: Claude Code compacts the conversation before it is full. */
  contextTokens?: number;
  /** A key is kept on this computer (encrypted; never sent to other computers or to the window). */
  hasKey: boolean;
}

export interface OwnLlmInput {
  id?: string;
  api?: 'openai' | 'anthropic';
  name: string;
  baseUrl: string;
  model: string;
  smallModel?: string;
  browser?: boolean;
  contextTokens?: number;
  /** A new key; '' removes it; left out keeps it. */
  key?: string;
}

/** What Test found out about a server. */
export interface OwnLlmTest {
  ok: boolean;
  /** The API it answers through. */
  api?: 'openai' | 'anthropic';
  /** Models the server lists. */
  models: string[];
  /** It answers through Anthropic's Messages API. */
  messages: boolean;
  /** The model called a tool when asked: it can work as an agent. */
  tools: boolean;
  /** The model that was tested. */
  model?: string;
  text: string;
}

/** An agent and model a team may use. */
export interface TeamModel {
  agent: AgentKind;
  /** Empty: the agent's own default model. */
  model: string;
  label: string;
  /** What it is good for, for the manager and the user. */
  note: string;
}

export interface TeamWorker {
  name: string;
  /** developer, tester, reviewer… */
  role: string;
  agent: AgentKind;
  model: string;
  /** The files or folders it owns. */
  area: string;
  task: string;
}

export interface Team {
  id: string;
  name: string;
  /** The project folder (the top of its Git repository). */
  cwd: string;
  managerId: string;
  createdAt: number;
  /** A plan from the manager that waits for the user. */
  plan?: { at: number; summary: string; workers: TeamWorker[] };
  /** The manager says everything is done. */
  ready?: { at: number; summary: string };
  /** The user merged its work: it is left alone until it gets more to do. `note`: what the manager was told. Only on this computer. */
  merged?: { at: number; note: string };
  /**
   * Works on its own: the manager answers the workers' questions and works to the end. It keeps to its project and to
   * these servers (ids of Server access), which it may change without asking. Only on this computer, never synced.
   */
  auto?: { at: number; servers: string[] };
  /** Wrap up and push: the workers hand over, then the manager merges and pushes; done when all of it is on the Git server. */
  wrap?: { at: number; step: 'workers' | 'manager' | 'done'; /** What it waits for. */ note?: string; /** It was done, and work went on after that. */ again?: boolean };
}

export interface QueuedMessage {
  id: string;
  text: string;
  /** Goes to this other instance once the one it is lined up in is ready. */
  to?: string;
  /** With the last answer of the instance it is lined up in. */
  withAnswer?: boolean;
  at: number;
  /** Came from another instance: its name. */
  from?: string;
}

/** The files one request changed, and how to take that back. */
/** What moving a chat into a project would do. */
export interface MovePreview {
  chat: string;
  /** The folder it works in, when that is not No project: its files stay there. */
  from?: string;
  /** The project folder's name and path. */
  folder: string;
  path: string;
  /** The folder is new: it is made when the chat is moved. */
  creates: boolean;
  /** Files the chat made, relative to the No project folder. */
  files: string[];
  /** More files than can be carried over were left out. */
  more: boolean;
  bytes: number;
}

export interface MoveResult {
  /** The chat that goes on in the project. */
  id: string;
  chat: string;
  folder: string;
  copied: number;
  /** Not copied: a file with that name was already there, or it could not be read. */
  skipped: number;
}

export interface UndoStep {
  id: string;
  at: number;
  prompt: string;
  files: { path: string; kind: 'new' | 'edited'; skipped?: boolean }[];
  undone?: boolean;
  /** It is itself an undo. */
  undo?: boolean;
}

export interface SyncOptions {
  /** Minutes between automatic syncs; 0 = only with Sync now (and when an instance closes). */
  interval: number;
  /** Claude Code and Codex conversations, and Claude's memory for each project. */
  conversations: boolean;
  /** The list of instances, with their names. */
  instances: boolean;
  /** iAgentHub settings, saved prompts, scheduled tasks and the mail signature. */
  settings: boolean;
  /** Instructions for every project: CLAUDE.md, AGENTS.md, commands, agents and skills. */
  instructions: boolean;
  /** Projects with Git on both computers: pull what was pushed (fast-forward only, nothing uncommitted here). */
  git?: boolean;
}

export interface RemoteChatStart {
  agent: AgentKind;
  cwd: string;
  model?: string;
  name?: string;
  prompt?: string;
}

export type RemoteChatAction = 'say' | 'stop' | 'close';

export interface RemoteQuestion {
  id: string;
  text: string;
  choices: string[];
}

/** A view of a running chat. Its id belongs to the host, never to a local terminal. */
export interface RemoteChatView {
  question?: RemoteQuestion;
  hostApproval?: boolean;
  /** Working-to-idle transitions observed by this host, even between view updates. */
  completed?: number;
  id: string;
  agent: AgentKind;
  name: string;
  status: SessionStatus;
  reason?: string;
  answer?: string;
  queued: number;
  paused?: boolean;
  conversation?: string;
  /** Of a team that is wrapped up from here: it was not started here, so it is not closed from here either. */
  team?: boolean;
}

/** A team on one computer that is wrapped up from another one, as that one sees it. */
export interface TeamWrapView {
  id: string;
  name: string;
  step: 'workers' | 'manager' | 'done';
  note?: string;
  /** The manager's chat there. */
  manager?: string;
  /** The Cross-check of the manager's push: still going on, or what it found. */
  check?: { status: 'checking' | 'failed'; at: number; what: string; by: AgentKind; answer?: string };
  /** What that computer lets this one do: read and write in its chats, answer its questions and let a push go. */
  may: { chats: boolean; answers: boolean };
}

export interface RemoteWrap extends TeamWrapView {
  peerId: string;
  peerName: string;
}

export interface RemoteChat extends RemoteChatView {
  peerId: string;
  peerName: string;
}

export interface DevicePeer {
  allowChats: boolean;
  allowAnswers: boolean;
  /** Its agents may use the server access and iMonitoring of this computer (set here). */
  allowServices: boolean;
  /** Its Telegram may see the chats here and type into them (set here). */
  allowControl: boolean;
  /** Its Discord may (set here); a permission of its own. */
  allowDiscord: boolean;
  /** Agents here use its server access / iMonitoring when it offers them (set here). */
  useServices: boolean;
  /** It gets the read-only server accounts made here (set here). */
  shareRo: boolean;
  /** It gives this computer the ones made there. */
  givesRo: boolean;
  /** Accounts made here that the user has not said yes or no about for it; 0 when there is nothing to ask. */
  askShareRo: number;
  /** Accounts made there that it does not share with this one. */
  hasRo: number;
  /** It lets agents here use its server access / iMonitoring (set there). */
  servesHere: { access: boolean; imon: boolean };
  /** It lets this computer's Telegram see its chats (set there). */
  controlHere: boolean;
  /** It lets this computer's Discord see its chats (set there). */
  discordHere: boolean;
  id: string;
  name: string;
  platform: string;
  online: boolean;
  /** Where it was reached last. */
  address?: string;
  /** Addresses typed by the user (for VPN). */
  addresses: string[];
  lastSync?: number;
  lastResult?: string;
  lastError?: string;
  syncing: boolean;
  /** Instances open there right now. */
  openThere: number;
  /** Of these: not in the list here, their project has no folder on this computer yet. */
  openWaiting: number;
}

export interface BuildFolder {
  path: string;
  here?: { files: number; bytes: number; more?: boolean };
  there?: { files: number; bytes: number; more?: boolean };
}

export interface DevicesState {
  me: { id: string; name: string; platform: string; addresses: string[]; port: number; listening: boolean; error?: string };
  /** A code shown for pairing, until it expires. */
  pairing?: { code: string; expires: number };
  peers: DevicePeer[];
  /** iAgentHub on other computers of this network. */
  found: { id: string; name: string; address: string; pairing: boolean }[];
  options: SyncOptions;
  /** Folders of conversations from another computer that were not found here. */
  pending: {
    peerId: string;
    peerName: string;
    cwd: string;
    /** Conversations and other items waiting for it. */
    count: number;
    claude: number;
    codex: number;
    gemini?: number;
    /** Its folder name, and where Create here / Get from Git puts it. */
    name: string;
    target: string;
    /** Git address of the project on the other computer, to get it from. */
    git?: string;
    /** Its files can be synced (not a drive, the home folder or a folder of the system). */
    filesOk?: boolean;
  }[];
  /** Folder chosen here for a folder of another computer. */
  mappings: { peerId: string; peerName: string; remote: string; local: string }[];
  /** Project folders whose files are kept the same with another computer (Sync files). */
  files: {
    peerId: string;
    peerName: string;
    local: string;
    remote: string;
    count: number;
    bytes: number;
    lastSync?: number;
    also?: string[];
    lastResult?: string;
    lastError?: string;
    /** What it does right now. */
    progress?: string;
  }[];
  /** Projects with Git kept on the version of the other computer: the last result for each. */
  git: { cwd: string; result: string; ok: boolean; at: number }[];
  gitBusy: boolean;
  /** The pairing keys are encrypted by the operating system. */
  secure: boolean;
}

export interface ChangedFile {
  path: string;
  kind: 'new' | 'edited';
  at: number;
}

export interface FileContent {
  path: string;
  content: string;
  mtime: number;
  size: number;
  /** Too big or not text; content is empty. */
  unsupported?: string;
}

export interface MediaFile {
  path: string;
  mtime: number;
  size: number;
}

export interface ToolState {
  key: 'claude' | 'codex' | 'gemini' | 'git' | 'gh';
  label: string;
  why: string;
  installed: boolean;
  version?: string;
  canInstall: boolean;
  /** What to do where iAgentHub can not install it itself. */
  hint?: string;
  /** Not needed to use the app; missing it does not open the first-start setup. */
  optional?: boolean;
}

export interface GithubState {
  ghInstalled: boolean;
  loggedIn: boolean;
  login?: string;
  name?: string;
  email?: string;
  gitName?: string;
  gitEmail?: string;
}

export interface SecretFinding {
  file: string;
  reason: string;
}

export interface RemoteInfo {
  url: string;
  visibility?: string;
}

export interface UsageInfo {
  model?: string;
  /** Tokens the last answer had in context. */
  context: number;
  contextMax: number;
  /** Where the conversation is compacted by itself; missing when that is off or not known. */
  compactAt?: number;
  /** compactAt is Claude Code's usual size, not one read from its settings. */
  compactGuess?: boolean;
  totalIn: number;
  totalOut: number;
}

/** Events that can play a sound. */
export type SoundKind = 'waiting' | 'access' | 'done' | 'error';

/** Settings → Terminal and alerts → Sounds. Missing: waiting, access and error on, done off, volume 0.6. */
export interface SoundPrefs {
  waiting?: boolean;
  access?: boolean;
  done?: boolean;
  error?: boolean;
  /** 0 to 1. */
  volume?: number;
}

export interface Prefs {
  lastCwd?: string;
  hooksDisabled?: boolean;
  /** Folder whose subfolders are listed as projects. */
  projectsRoot?: string;
  notifications?: boolean;
  /** Which kinds of system notifications are shown; a kind that is missing is on. */
  notifyEvents?: { waiting?: boolean; done?: boolean; error?: boolean; scheduled?: boolean };
  /** chat (default): unless you look at that chat; away: only while iAgentHub is not the window in front. */
  notifyWhen?: 'chat' | 'away';
  sounds?: SoundPrefs;
  fontSize?: number;
  /** What to do with instances that were open when the hub closed. */
  restoreMode?: 'ask' | 'auto' | 'off';
  /** Chats that were in the middle of their work go on by themselves when they are reopened (on unless turned off). */
  restoreContinue?: boolean;
  /** Set when the app closes for an update, or with "Close and reopen next time": the next start opens the chats again without asking, once. */
  reopenOnce?: boolean;
  /** The first-start setup window was shown and closed. */
  setupSeen?: boolean;
  /** Agent picked first for a new instance. */
  defaultAgent?: AgentKind;
  autoStart?: boolean;
  routerPreferences?: Partial<Record<RouterTask, AgentKind>>;
  /** Look for a new version on GitHub (on start and every few hours). */
  checkUpdates?: boolean;
  /** Which agents may use Server access (default: Claude only). */
  accessAgents?: AgentKind[];
  /** Claude instances start with Claude in Chrome turned on (this computer only). */
  claudeChrome?: boolean;
  /** iAgentHub answers Claude's "trust this folder" question with Yes (this computer only). */
  claudeTrust?: boolean;
  /** Which tool calls Gemini runs without asking: ask for everything, read-only ones (default), or all. */
  geminiApprovals?: 'ask' | 'read' | 'all';
  /** When a usage limit stops an agent, another one goes on with the work: off, the one with the most left (auto), or this one. */
  limitHandover?: LimitHandover;
  /** Terminals you see are drawn by the graphics card (WebGL); off: the plain renderer only. Default on. */
  terminalGpu?: boolean;
  overviewIntro?: boolean;
  /** Sidebar groups shown folded on this computer. */
  collapsedGroups?: string[];
  /** The list shows only instances that run (not closed ones) on this computer. */
  activeOnly?: boolean;
  /** Windows besides the main one, opened again where they were when iAgentHub starts (this computer only). */
  extraWindows?: SavedWindow[];
  /** Before an agent pushes or deploys, the other agent checks its latest changes. */
  crossCheck?: boolean;
  /** Who does the Cross-check when the chat has no choice of its own. Missing: Auto. */
  crossCheckBy?: CrossCheckBy;
  /** Ask before a check when this much of the checker's plan limit is used, in percent (100: never). Missing: 80. */
  crossCheckLimit?: number;
  /** Telegram and Discord: an agent answers what is written in the main topic or channel. On when missing. */
  phoneMain?: boolean;
  /** iAgentHub starts when the user signs in to the computer. */
  openAtLogin?: boolean;
  background?: boolean;
  backgroundNoticeSeen?: boolean;
}

/** Cross-check: the other agent checking a chat's changes before they go out. */
/** Who does the Cross-check: Auto (another agent than the one that wrote it), or one agent, with a model of its own if chosen ("llm:<id>": an own LLM). */
export interface CrossCheckBy {
  agent: 'auto' | AgentKind;
  model?: string;
}

/** What iAgentHub asks about a check: the checker is near its limit, or the check does not go on. */
export interface CrossCheckAsk {
  id: string;
  why: 'limit' | 'stuck';
  text: string;
  /** Without an answer until then iAgentHub chooses itself; 0: it waits. */
  until: number;
}

export interface CrossCheckOption {
  id: string;
  label: string;
}

export interface CrossCheck {
  /** Changes with every new check of the chat, so an answer is never taken for another one. */
  ref: string;
  /** Who checks, with the model when one was chosen. */
  by: string;
  ask?: CrossCheckAsk;
  /** While it checks: who else could, and Push anyway. */
  options?: CrossCheckOption[];
  /** The chat whose changes are checked. */
  author: string;
  /** The chat that checks them. */
  reviewer?: string;
  reviewerAgent: AgentKind;
  /** anyway: the user let it go out without (waiting for) the check. held: a team's worker (or a chat another one opened) leaves it to its manager. */
  status: 'checking' | 'passed' | 'failed' | 'anyway' | 'held';
  /** What was about to go out: git push, a deploy… */
  what: string;
  command: string;
  commits: number;
  uncommitted: boolean;
  at: number;
  /** The checking agent's answer. */
  answer?: string;
}

/** A window besides the main one: chats moved out of the main window, or the overview on its own (e.g. on a second screen). */
export type WindowKind = 'chats' | 'wall' | 'app';

export interface SavedWindow {
  kind: WindowKind;
  /** The chats in it (chats windows), or the chat it shows (a whole iAgentHub window). */
  ids: string[];
  bounds?: { x: number; y: number; width: number; height: number };
  maximized?: boolean;
  fullScreen?: boolean;
}

/** Which window a page is: the main one, or another one with its chats. */
export interface WindowInfo {
  kind: 'main' | WindowKind;
  wid: number;
  ids: string[];
}

export type StorageItemState = 'linked' | 'local' | 'elsewhere' | 'missing';

export interface StorageItem {
  key: string;
  label: string;
  description: string;
  /** Where Claude Code looks for it, e.g. ~/.claude/projects. */
  localPath: string;
  /** Where the data really is. */
  realPath: string;
  /** Where it belongs inside the chosen data folder. */
  target: string;
  state: StorageItemState;
  bytes: number;
  files: number;
  /** The original C: folder kept after moving. */
  oldCopy?: string;
  oldCopyBytes?: number;
}

export interface BackupFile {
  label: string;
  source: string;
  copy: string;
  exists: boolean;
  copiedAt?: number;
}

export interface StorageState {
  dataDir: string;
  dataDirExists: boolean;
  claudeDir: string;
  hubDataDir: string;
  backupDir: string;
  credentialsPath: string;
  items: StorageItem[];
  backups: BackupFile[];
  lastBackup?: number;
  /** Claude Code processes running on this computer. */
  claudeRunning: number;
}

export interface ProjectInfo {
  name: string;
  path: string;
  git: boolean;
  mtime: number;
}

export interface TakeOverChat {
  id: string;
  name: string;
  agent: AgentKind;
  project: string;
  /** The user's group in the list. */
  group?: string;
  /** In the middle of its work there, when that computer tells. */
  working?: boolean;
}

/** Which folder here a chat from another computer goes on in. */
export interface ChatPlaceQuestion {
  id: string;
  name: string;
  computer: string;
  /** Its folder there. */
  there: string;
  /** many: several copies of the project here; none: no copy; nogit: a project without Git; home: it was in the home folder. */
  why: 'many' | 'none' | 'nogit' | 'home';
  /** The project's Git address, as "github.com/owner/repo". */
  repo?: string;
  /** The project is known from the files the chat changed, not from its folder. */
  guessed?: boolean;
  /** Folders to choose from. */
  folders: string[];
  /** The folder it is in now, when that can stay. */
  keep?: string;
  /** Where Clone would put it. */
  cloneTo?: string;
}
export type ChatPlaceResult = { ask?: ChatPlaceQuestion; opened?: string };

export interface TakeOverPlan {
  /** The chats of one group share a folder. */
  groups: TakeOverChat[][];
  /** Open there and not in the list here. */
  missing: number;
  /** Their projects have no folder here yet. */
  waiting?: WaitingProject[];
}
export interface WaitingProject {
  peerId: string;
  cwd: string;
  name: string;
  /** It can be got from its Git server. */
  git: boolean;
  target: string;
}

export interface GitFile {
  path: string;
  /** Two-letter git status code, e.g. " M", "??". */
  code: string;
  label: string;
}

export interface GitCommit {
  hash: string;
  short: string;
  subject: string;
  author: string;
  date: number;
  files?: number;
}

/** A name on a commit: a branch here, a branch of the server, or a tag. */
export interface GitRef {
  kind: 'branch' | 'remote' | 'tag';
  name: string;
  /** The branch this folder is on. */
  current?: boolean;
}

export interface GitHistoryCommit extends GitCommit {
  /** Two or more: a merge. The first is the branch it went into. */
  parents: string[];
  refs: GitRef[];
  /** Where this folder stands. */
  head?: boolean;
  /** Not on any server yet. */
  unpushed?: boolean;
}

export interface GitHistory {
  /** Stays the same while nothing changed. */
  key: string;
  commits: GitHistoryCommit[];
  head?: string;
  /** There are older ones. */
  more: boolean;
}

export interface GitCommitFile {
  path: string;
  /** Its name before, when it was renamed. */
  from?: string;
  label: string;
  add?: number;
  del?: number;
  binary?: boolean;
}

export interface GitCommitDetails {
  hash: string;
  short: string;
  author: string;
  date: number;
  subject: string;
  body: string;
  parents: string[];
  files: GitCommitFile[];
  /** All of them, also those left out of the list. */
  fileCount: number;
  add: number;
  del: number;
  /** For a merge: the commits it brought in. */
  brought: { hash: string; short: string; author: string; subject: string }[];
  broughtMore: boolean;
}

/** Something started in Git and not finished yet. */
export interface GitOperation {
  kind: 'merge' | 'rebase' | 'cherry-pick' | 'revert';
  subject?: string;
}

/** The folder written in New instance. */
export interface FolderCheck {
  /** The whole path. */
  path: string;
  exists: boolean;
  /** Why it can not be used or made. */
  problem?: string;
  /** The folder that is there, and the ones that would be made in it. */
  inside?: string;
  missing?: string[];
}

export interface GitState {
  /** A merge or the like in progress. */
  operation?: GitOperation;
  /** The folder is too broad to be a project, e.g. "your user folder". */
  notProject?: string;
  /** A repository was found, but it covers the whole user folder or a drive, so it is ignored. */
  outerRepo?: string;
  available: boolean;
  isRepo: boolean;
  root?: string;
  branch?: string;
  files: GitFile[];
  commits: GitCommit[];
  remote?: string;
  ahead?: number;
  behind?: number;
  userName?: string;
  userEmail?: string;
  error?: string;
}

export interface SearchHit {
  sessionId: string;
  cwd: string;
  title?: string;
  snippet: string;
  matches: number;
  mtime: number;
  agent?: AgentKind;
  /** Removed from Past conversations (still saved). */
  hidden?: boolean;
}

export interface HistoryItem {
  sessionId: string;
  cwd: string;
  title?: string;
  firstPrompt?: string;
  lastPrompt?: string;
  summary?: string;
  mtime: number;
  agent?: AgentKind;
  /** Removed from Past conversations (still saved). */
  hidden?: boolean;
}

export interface HooksState {
  installed: boolean;
  partial: boolean;
  error?: string;
  serverError?: string;
  disabled: boolean;
  settingsPath: string;
}

export interface CreateOptions {
  /** Set by iAgentHub when files were saved for the chat before it starts. */
  id?: string;
  agent?: AgentKind;
  cwd: string;
  name?: string;
  prompt?: string;
  /** Run in its own git worktree so parallel instances don't touch each other's files. */
  worktree?: boolean;
  /** Model to start with; empty means the agent's own default. */
  model?: string;
  /** Set by iAgentHub for team instances only. */
  team?: TeamRef;
  /** Set by iAgentHub for an instance another one opened. */
  openedBy?: OpenedBy;
  /** Set by iAgentHub for a chat another computer started here. */
  startedFrom?: string;
  /** Set by iAgentHub for the main conversation of the phone. */
  phoneMain?: boolean;
  /** Set by iAgentHub for a Cross-check chat: the chat whose changes it checks. */
  reviewerOf?: string;
  /** A saved role (Settings → Agent roles), looked up by the app; the renderer sends only its id. */
  roleId?: string;
  /** Set by iAgentHub from roleId. */
  role?: ChatRole;
  autoReason?: string;
  cols: number;
  rows: number;
}

export interface NewChatOptions extends Omit<CreateOptions, 'agent' | 'autoReason'> {
  agent?: AgentChoice;
  expectedAgent?: AgentKind;
  /** Files that go with the first message. */
  files?: string[];
}

export interface ResumeOptions {
  agent?: AgentKind;
  claudeSessionId: string;
  cwd: string;
  name?: string;
  cols: number;
  rows: number;
}

export interface DataChunk {
  id: string;
  start: number;
  data: string;
}

export interface Snapshot {
  data: string;
  end: number;
  /** The terminal size the program runs at now. */
  cols?: number;
  rows?: number;
}

export interface TermSize {
  id: string;
  cols: number;
  rows: number;
}

export interface AppInfo {
  platform: string;
  home: string;
  version: string;
  lastCwd?: string;
  projectsRoot: string;
  /** A real graphics card draws (not a remote desktop or the processor standing in for one). */
  gpu: boolean;
}

/** A server stored in Remote Desktop Manager. Only names and addresses; never credentials. */
export interface AccessEntry {
  id: string;
  name: string;
  type: string;
  group: string;
  host: string;
  port: number;
  url: string;
  /** The vault it is in (its id and name), where the source says so. */
  vault?: string;
  vaultName?: string;
  /** The id of the credential entry it is linked to. */
  cred?: string;
}

/** A credential entry, by its name, folder and tags only: never a user name or password. */
export type AccessAccount = { id: string; name: string; group: string; vault?: string; vaultName?: string; tags?: string };
/** How the user marks read-only accounts: a tag, a name (with * for any text), or a folder they are in. */
export type AccessRuleMark = { kind: 'tag' | 'name' | 'folder'; value: string };
/** Every server in a folder and below it may be read with the account marked read-only there; anything else asks. */
export interface AccessRule {
  id: string;
  /** The data source it was made for; with another one it does nothing. */
  source: string;
  /** * is every vault. */
  vault: string;
  vaultName?: string;
  folder: string;
  /** The folder holds many customers, one in each folder right below it; accounts never go from one to another. */
  many: boolean;
  mark: AccessRuleMark;
  agents: AgentKind[];
  /** Servers left out. */
  skip: string[];
  at: number;
}
export type AccessRuleState = AccessRule & { /** Servers it covers, and how many of them have an account. */ total: number; found: number; /** Made for another data source. */ off?: boolean };
export type AccessRuleRow = { id: string; name: string; host: string; group: string; account?: string; accountGroup?: string; why?: string; skipped?: boolean };
export type AccessRulePreview = { rows: AccessRuleRow[]; total: number; found: number };

export interface AccessGrant {
  id: string;
  hubId: string;
  instance: string;
  entryId: string;
  entryName: string;
  /** 0 means one command only. */
  until: number;
  /** For one command: which command (a hash of it), so the approval covers exactly what the user saw. */
  match?: string;
  at: number;
  /** The agent it was given to. */
  agent?: AgentKind;
  /** The server was only in a folder rule then: the approval ends when no rule covers it for that agent any more. */
  byRule?: boolean;
}

export interface AccessRequest {
  id: string;
  hubId: string;
  instance: string;
  entryId: string;
  entryName: string;
  host: string;
  /** ps: a PowerShell command on a Windows server, over WinRM. */
  kind: 'ssh' | 'api' | 'ps';
  detail: string;
  at: number;
  /** The agent of the instance that asks (iAgentHub's own record, not what the request says). */
  agent?: AgentKind;
  /** The server is not on the agent's list; allowing it can also add it there. */
  unlisted?: boolean;
  /** It is in a folder rule for another agent: allowing it does not add it to the list. */
  inRule?: boolean;
  /** The server reads without asking, and this is why the command is not read-only. */
  notReadOnly?: string;
  /** Only this command can be allowed (a workflow command with results of other steps in it), never a time. */
  exact?: boolean;
}

export interface AccessLogItem {
  at: number;
  instance: string;
  entryName: string;
  kind: string;
  detail: string;
  result: 'ok' | 'denied' | 'error' | 'blocked' | 'approved' | 'revoked';
  note?: string;
  /** For a command cut short in the list: how long it was, and its SHA-256. */
  length?: number;
  sha256?: string;
}

export interface AccessPin {
  key: string;
  fp: string;
  at: number;
}

/** A browser for the agents: Claude in Chrome for Claude, Playwright for Codex. */
export interface BrowserState {
  chrome: boolean;
  edge: boolean;
  /** Claude in Chrome is added to Chrome. */
  claudeExtension: boolean;
  claudeChrome: boolean;
  /** Node.js version, if installed (Playwright needs it). */
  node?: string;
  codex: boolean;
  /** Playwright's MCP server is in Codex's settings. */
  playwright: boolean;
  playwrightBrowser?: 'chrome' | 'msedge';
  /** winget or Homebrew is there to install what is missing. */
  canInstall: boolean;
}

/** Where Server access takes the servers from. rdm: Remote Desktop Manager on this computer (the default). */
export interface AccessSource {
  kind: 'rdm' | 'dvls';
  url?: string;
  /** Devolutions Server: signed in now. The sign-in is made in the browser and lasts while iAgentHub runs, or until the server ends it. */
  signedIn?: boolean;
}

/** What server access needs installed. */
export type AccessPart = 'rdm' | 'pwsh' | 'module' | 'poshSsh' | 'winRm';

/** What is remembered of a ticked server, only to show it. */
export type AccessKnown = { name: string; group: string };

export interface AccessState {
  /** This computer in words, e.g. Mac (Apple silicon). */
  system: string;
  pwsh: string | null;
  /** Its version, when it is too old for the Devolutions module. */
  pwshOld?: string;
  /** The module that runs commands on Windows servers; null on Windows, which has it built in. */
  winRm: boolean | null;
  source: AccessSource;
  /** A sign-in open in the browser now; link: its page, when iAgentHub knows it. */
  signIn?: { url: string; link?: string };
  /** The servers came from a Devolutions Hub, which is no longer supported. */
  hubGone?: boolean;
  /** Remote Desktop Manager itself; null where it can not be checked (Linux). */
  rdmApp: boolean | null;
  module: boolean;
  poshSsh: boolean;
  dataSource: string;
  error?: string;
  /** Left out when only other things changed: keep the list you have. null: it could not be read. */
  entries?: AccessEntry[] | null;
  /** Goes along with entries: the credential entries, by name, folder and tags only. */
  accounts?: AccessAccount[];
  /** Agents that may ask for a server that is not ticked. */
  askUnlisted: AgentKind[];
  allowed: string[];
  /** The names of allowed servers as last read, for when the list can not be read now. */
  known?: Record<string, AccessKnown>;
  /** For each allowed server: the agents that may ask for it. */
  agents: Record<string, AgentKind[]>;
  /** For each allowed server: what runs without asking. */
  modes: Record<string, AccessMode>;
  /** Read-only accounts iAgentHub made on servers, by server; the key is on this computer only. */
  ro: Record<string, AccessRoAccount>;
  /** Ticked servers without an account here whose account is on another computer that does not share it. */
  roThere: Record<string, { peer: string; name: string; /** It is shared, but its key can not be unlocked there now. */ locked?: boolean }>;
  /** Times the user approved ahead for changes, e.g. tonight 02:00 to 04:00 for updates. */
  timeGrants: AccessTimeGrant[];
  /** The name a new read-only account gets unless another is entered. */
  roUser: string;
  /** Rules for whole folders. */
  rules: AccessRuleState[];
  grants: AccessGrant[];
  pending: AccessRequest[];
  log: AccessLogItem[];
  pins: AccessPin[];
}

export type AccessChoice = 'deny' | 'once' | '30m' | '2h' | '8h';

/**
 * What a server runs without asking. ask: nothing (the default). read: commands that only read (checked by iAgentHub)
 * and GET calls of the web API; anything else is asked as always. write: everything.
 */
export type AccessMode = 'ask' | 'read' | 'write';

/**
 * A read-only account on a server: a user without sudo, signed in with a key kept only on this computer; on Windows a
 * local user that is not an administrator, with a password kept only on this computer.
 */
export type AccessRoAccount = { user: string; system: 'linux' | 'esxi' | 'windows'; fp: string; at: number; api: boolean; /** Made on this other computer, which shares it. */ from?: string };

/**
 * A time the user approved ahead: in it, changes on these servers run without asking, for the instances of one
 * scheduled task (or, without one, any instance of the agent). Reading still runs as the read-only account.
 */
export interface AccessTimeGrant {
  id: string;
  entryIds: string[];
  start: number;
  end: number;
  agent: AgentKind;
  scheduleId?: string;
  scheduleName?: string;
  /**
   * Maintenance: the VMs of these servers on their Proxmox hosts. In the time, on those hosts, only snapshots named
   * iagenthub-… of exactly these VMs may be made, rolled back and removed, and the VMs started; nothing else.
   */
  snapshots?: AccessMaintSnapshot[];
  /** The name of the snapshots iAgentHub makes in this time (iagenthub-<day>-<time>). */
  snapName?: string;
  /** The servers whose VM iAgentHub has made a snapshot of in this time (before their first change). */
  taken?: string[];
  /** Ticked servers that get no snapshot: not a VM iAgentHub found on a Proxmox host on the list. */
  noSnapshot?: string[];
  /** The instances that changed something in this time; one of them ends it with maintenance/done. */
  usedBy?: string[];
  /** Keep the snapshots after the time instead of removing them when all is well (only when the user asked for it). */
  keep?: boolean;
  /** The user turned snapshots off for this time (they are on by default). */
  snapOff?: boolean;
  at: number;
}

/** A server's VM on a Proxmox host on the list, checked by iAgentHub before the user approves a maintenance time. */
export interface AccessMaintSnapshot {
  serverId: string;
  serverName: string;
  pveId: string;
  pveName: string;
  node: string;
  type: 'qemu' | 'lxc';
  vmid: number;
  vmName: string;
  /** How iAgentHub knows it is that server's VM: its address, or only its name. */
  match: 'address' | 'name';
}

/** What iAgentHub will run on a server to make or remove a read-only account, shown before it runs. */
export type AccessRoPlan = {
  /** The number of this plan: only it is run by its button. */
  plan: string;
  entryId: string;
  entryName: string;
  action: 'create' | 'remove';
  user: string;
  system: 'linux' | 'esxi' | 'windows';
  /** Windows: its name and version, as the server says. */
  version?: string;
  pve: boolean;
  /** Signs in as root; otherwise the scripts use sudo -n, which must work without a password. */
  root: boolean;
  steps: { title: string; script: string }[];
  /** Set when this kind of server has not been tried for real. */
  untested?: string;
};

/** Microsoft 365 as Claude Code has it from the Claude account (claude.ai connectors). */
export interface MicrosoftState {
  checked: boolean;
  error?: string;
  connectors: { name: string; status: 'connected' | 'needs-login' | 'failed' | 'missing' | 'unknown'; detail?: string }[];
  connectorsUrl: string;
}

/** gmail: Gmail adds the signature set up in Gmail. custom: the one saved in the app. none: no signature. */
export interface MailSignature {
  mode: 'gmail' | 'custom' | 'none';
  format: 'html' | 'text';
  html: string;
  text: string;
}

/** One plan limit window: how much is used (0 to 100) and when it starts again (ms). */
export interface UsageWindow {
  used: number;
  resetsAt: number;
}

export interface UsageState {
  fiveHour?: UsageWindow;
  week?: UsageWindow;
  /** The same for a Codex (ChatGPT) plan, read from Codex's conversation files. */
  codex?: { fiveHour?: UsageWindow; week?: UsageWindow; plan?: string; at: number };
  /** The same for Gemini in the Antigravity CLI, when it tells it. */
  gemini?: {
    fiveHour?: UsageWindow;
    week?: UsageWindow;
    plan?: string;
    /** The plan shows no limits to its user (Google Workspace: only the administrator sees them). */
    noLimits?: boolean;
    /** Tokens used since midnight, from the conversation files. */
    today?: { input: number; cached: number; output: number; answers: number; day: number };
    at: number;
  };
  /** When Claude Code last reported it (0: never). */
  at: number;
  /** The user has a status line of their own, so the app does not add one. */
  ownStatusLine: boolean;
}

/** A message saved for reuse; one click puts it into the terminal. */
export interface SavedPrompt {
  id: string;
  title: string;
  text: string;
  /** Press Enter after it, so it is sent right away. */
  send: boolean;
}

/** One iMonitoring tenant, reached with its API key (the key itself never leaves the main process). */
/** Looking into problems by itself: when iMonitoring shows a new one, a chat looks into it, reading only. */
export interface IMonitoringWatch {
  on: boolean;
  agent: AgentKind;
  /** A device at or above this risk score (0-100) counts; critical risk always does. */
  minRisk: number;
  /** Critical alarms count too. */
  alarms: boolean;
  /** The folder the chat works in. */
  folder: string;
  /** How often iAgentHub looks, in minutes. */
  every: number;
  /** New problems go into the chat that is still looking into earlier ones (one incident), for up to 12 hours. Missing: on. */
  group?: boolean;
}

export interface IMonitoringConnection {
  id: string;
  name: string;
  url: string;
  /** The start and end of the key, to recognise it. */
  keyHint: string;
  agents: AgentKind[];
  tenant?: { id: string; name?: string | null; slug?: string | null };
  checkedAt?: number;
  error?: string;
  /** Security findings (vulnerabilities) through the API: there and readable with this key, not in this iMonitoring yet, or not for this key. */
  security?: 'available' | 'missing' | 'not-allowed';
  watch?: IMonitoringWatch;
  /** Agents may ask for changes here (pause, resume, run a check, acknowledge, add a device or sensor); each one asks the user. */
  changes?: boolean;
  /** When iAgentHub last looked for new problems, and what it found then. */
  watchedAt?: number;
  watchNote?: string;
}

export interface IMonitoringLogItem {
  at: number;
  instance: string;
  tenant: string;
  path: string;
  /** HTTP status from iMonitoring; 0 when it could not be reached or the user did not allow it. */
  status: number;
  ms?: number;
  /** POST for a change; reads leave it out. */
  method?: 'POST';
  note?: string;
}

export interface IMonitoringState {
  /** Whether the system can seal the key; without it no key is saved. */
  secure: boolean;
  connections: IMonitoringConnection[];
  log: IMonitoringLogItem[];
}

export interface DiscordState {
  /** A bot is set up (its token is stored, encrypted). */
  configured: boolean;
  /** The live connection to Discord stands. */
  connected: boolean;
  /** The bot is in the owner's server and has its channels. */
  linked: boolean;
  enabled: boolean;
  botName?: string;
  /** The Discord account the bot belongs to; only it is listened to. */
  ownerName?: string;
  serverName?: string;
  /** Page at Discord that adds the bot to a server. */
  invite?: string;
  /** The main channel. */
  open?: string;
  events: { waiting: boolean; done: boolean; error: boolean; scheduled: boolean };
  onlyAway: boolean;
  allowReplies: boolean;
  approvals: boolean;
  secure: boolean;
  error?: string;
  lastSent?: number;
}

export interface TelegramState {
  /** A bot is set up (its token is stored, encrypted). */
  configured: boolean;
  enabled: boolean;
  botName?: string;
  /** The chat messages go to; set when you send the link code to the bot. */
  chatName?: string;
  linked: boolean;
  /** Code to send to the bot to link your chat (while not linked). */
  linkCode?: string;
  events: { waiting: boolean; done: boolean; error: boolean; scheduled: boolean };
  /** Only when iAgentHub is not the window in front. */
  onlyAway: boolean;
  /** What is written in the topic of a chat goes to it. */
  allowReplies: boolean;
  /** Server requests come to the chat with buttons to answer them. */
  approvals: boolean;
  /** The token could be stored encrypted by the operating system. */
  secure: boolean;
  /** Topics are off for the bot, so each chat can not have its own. */
  noTopics?: boolean;
  error?: string;
  lastSent?: number;
}

export interface UpdateState {
  current: string;
  latest?: string;
  available: boolean;
  checkedAt: number;
  notes?: string;
  url?: string;
  /** Percent while the installer downloads. */
  downloading?: number;
  error?: string;
  /** This system can download and start the installer itself. */
  canInstall: boolean;
  /** It installs by itself and opens again (else a Mac opens the disk image). */
  restarts?: boolean;
}

/** Also "llm:<id>": an own LLM (Settings → Own LLM). */
export type LimitHandover = 'off' | 'auto' | AgentKind | `llm:${string}`;

/** A note about a project that every agent shares (Settings → Project notes). */
export interface ProjectNote {
  id: string;
  /** The project's Git origin, or its folder name; "~" for the home folder. */
  project: string;
  projectName: string;
  text: string;
  at: number;
  /** Written by this agent; none: by the user. */
  agent?: AgentKind;
  chat?: string;
  /** The computer it was written on. */
  device?: string;
  /** Always given to agents, before the newest notes (rules and decisions). */
  pinned?: boolean;
  /** When it was last pinned or unpinned. */
  changed?: number;
}

export interface ProjectNotesGroup {
  project: string;
  name: string;
  notes: ProjectNote[];
}

/** Step numbers start at 1, just as shown in the editor. */
export type WorkflowAction = 'next' | 'stop' | number;
/** How a Check compares: the answer (or one of its JSON fields) contains, equals, or is more or less than a number. */
export type WorkflowCompare = 'contains' | 'equals' | 'more' | 'less';
export type WorkflowHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
/** What every step has: the steps it waits for. */
export interface WorkflowStepLinks {
  /**
   * Runs after these earlier steps (numbers), like the lines between nodes: it starts when they are finished and at least
   * one of them went on. Empty: starts with the workflow. Missing: the step (or the steps started together) above it.
   */
  after?: number[];
}
export type WorkflowStep = WorkflowStepLinks & (
  | {
      kind: 'agent'; agent: AgentChoice; model: string; sameAs?: number; peerId?: string; together?: boolean; message: string; ask: boolean;
      /** A saved agent role (Settings → Agent roles): its instructions, read-only and model, for a new chat on this computer. */
      role?: string;
      /** Files the agent is given with the task (their paths, it reads them itself). */
      files?: string[];
      /** Asks the agent to end its answer with JSON, whose fields later steps use: {{step 2.status}}. */
      json?: boolean;
    }
  | {
      kind: 'check'; source: number; text: string; negate: boolean; yes: WorkflowAction; no: WorkflowAction; maxJumps: number;
      /** A field of the answer when it is JSON, e.g. "status" or "items.0.name". Empty: the whole answer. */
      field?: string;
      /** Missing: contains (negate: does not contain). */
      compare?: WorkflowCompare;
    }
  | { kind: 'notify'; message: string }
  | {
      /** Reads data for the next steps: iMonitoring (read-only), a web address (GET) or a file of the project. */
      kind: 'data'; source: 'imon' | 'url' | 'file'; target: string; tenant?: string;
    }
  | {
      /** Keeps a result: a file in the project, or a project note. */
      kind: 'save'; to: 'file' | 'notes'; path: string; message: string; append?: boolean;
    }
  | {
      /** A command on a server of Settings → Server access: SSH, or PowerShell on Windows. Approvals as for an agent. */
      kind: 'server'; server: string; command: string; timeout?: number;
      /** Go on when the command fails (exit not 0); the result keeps the output and [exit N]. */
      continueOnError?: boolean;
    }
  | {
      /** Calls a web address: a webhook, an API. The address is fixed; the body can use results. */
      kind: 'http'; method: WorkflowHttpMethod; url: string;
      /** "Name: value" lines. Saved with the workflow, so they go to paired computers too. */
      headers?: string;
      body?: string;
      /** Go on when the answer is an error (400 and up). */
      continueOnError?: boolean;
    }
  | {
      /**
       * A Proxmox snapshot of a server's VM, found by iAgentHub on the Proxmox hosts of Server access. create makes one;
       * rollback and remove act on the one step `of` made.
       */
      kind: 'snapshot'; server: string; action: 'create' | 'rollback' | 'remove'; of?: number;
      continueOnError?: boolean;
    }
  | {
      /**
       * Runs the steps after it, up to step `until`, once for each item of a list, one item after another: {{item}}.
       * The list: lines, or a JSON list, written here or filled in from a result ({{step 2.servers}}).
       */
      kind: 'foreach'; list: string; until: number;
      /** Go on with the next item when a step of the loop fails. */
      continueOnError?: boolean;
    }
  | {
      /** Sends an email through the Gmail or Outlook connector of Claude. Recipients are fixed; the text can use results. */
      kind: 'email'; via: 'gmail' | 'outlook'; to: string; cc?: string; subject: string; message: string;
    }
  | {
      /** Waits for your OK, in iAgentHub and on Telegram. No: stop the run, or go to a step. */
      kind: 'approval'; message: string; timeout: number; no: WorkflowAction;
    }
);

export interface Workflow {
  id: string;
  name: string;
  /** Empty asks for the project when starting. */
  cwd: string;
  steps: WorkflowStep[];
}

export interface SavedWorkflow extends Workflow {
  revision: string;
  /** Pending local review. Never accepted from another computer. */
  from?: string;
}

export interface WorkflowStepRun {
  label: string;
  status: 'pending' | 'approval' | 'running' | 'waiting' | 'done' | 'paused' | 'stopped' | 'skipped';
  visits: number;
  autoReason?: string;
  routedAgent?: AgentKind;
  together?: boolean;
  peerId?: string;
  peerName?: string;
  chatId?: string;
  detail?: string;
  /** The whole question of an Approval step while it waits for an answer. */
  question?: string;
  /** What the step got and gave, shortened, with when it ran: the run log. */
  input?: string;
  output?: string;
  startedAt?: number;
  endedAt?: number;
}

export interface WorkflowRun {
  id: string;
  workflowId: string;
  name: string;
  cwd: string;
  started: number;
  status: 'running' | 'paused' | 'stopped' | 'done';
  current: number;
  count: number;
  reason?: string;
  /** What started the run when it was not started by hand (an alarm, a webhook). */
  trigger?: string;
  triggerInput?: string;
  steps: WorkflowStepRun[];
}

export interface WorkflowState {
  waiting?: Record<string, string>;
  workflows: SavedWorkflow[];
  runs: WorkflowRun[];
}

export interface Schedule {
  id: string;
  /** A local trigger for a reviewed workflow, instead of a chat task. */
  workflowId?: string;
  name: string;
  cwd: string;
  agent: AgentKind;
  task: string;
  worktree: boolean;
  enabled: boolean;
  /** daily: every day; weekly: on the given days (0 = Sunday); monthly: on the given days of the month (1–31, a missing day runs on the last day); once: on one date. Time is HH:MM, local. */
  when: { kind: 'daily' | 'weekly' | 'monthly' | 'once'; time: string; days?: number[]; dates?: number[]; date?: string };
  lastRun?: number;
  lastResult?: string;
  nextRun?: number;
  /** Device id of the computer it runs on (Settings → Devices). Missing: this computer. */
  device?: string;
  /** The project's folder on this computer, when the task was written on another one. Not synced. */
  localCwd?: string;
  /** A chat asked for it (the user approved it): that chat. */
  createdBy?: { id: string; name: string };
  /** Continue this chat at that time, with the task as a message, instead of starting a new one. */
  resume?: string;
  /** Set by the user: each run goes on in the chat of the first run (kept in resume), not in a new chat. */
  sameChat?: boolean;
  /** How late it may still start when iAgentHub was not running (minutes; 60 when missing). */
  graceMinutes?: number;
  /** It was missed by more than that (iAgentHub was not running): when. Cleared when it runs or the user dismisses it. */
  missedAt?: number;
}

/** One instance's work on its own branch, for review and merge. */
export interface BranchInfo {
  hubId: string;
  name: string;
  agent: AgentKind;
  alive: boolean;
  folder: string;
  /** Works in its own working copy (git worktree). */
  ownCopy: boolean;
  branch?: string;
  base?: string;
  repoRoot?: string;
  ahead: number;
  behind: number;
  changedFiles: number;
  uncommitted: number;
  merged: boolean;
  error?: string;
}

/** A newer Codex CLI, and updating it the way it was installed. */
export interface CodexUpdateState {
  installed?: string;
  latest?: string;
  available: boolean;
  checkedAt: number;
  /** The tool that installed it, and updates it. */
  how?: 'winget' | 'brew' | 'npm' | 'openai';
  updating?: boolean;
  error?: string;
}

export interface CodexState {
  installed: boolean;
  version?: string;
  canInstall: boolean;
  /** Signed in to Codex (null: could not tell). */
  loggedIn: boolean | null;
  /** How it is signed in, as Codex says it, e.g. "Logged in using ChatGPT". */
  how?: string;
}

export type GoogleKey = 'gmail' | 'calendar' | 'drive' | 'docs' | 'sheets';

export interface GoogleState {
  services: { key: GoogleKey; label: string; what: string; name: string; status: 'connected' | 'needs-login' | 'failed' | 'missing' | 'unknown'; detail?: string }[];
  /** Google connectors that come from the Claude account (claude.ai). */
  connectors: { name: string; status: 'connected' | 'needs-login' | 'failed' | 'missing' | 'unknown'; detail?: string }[];
  checked: boolean;
  error?: string;
  signature: MailSignature;
  signatureFile: string;
  redirectUris: string[];
  setupUrl: string;
  /** The same Google servers in Codex. */
  codex: { available: boolean; checked: boolean; services: GoogleState['services']; error?: string };
}

/** Voice dictation (Settings → Voice dictation); keys are not part of it. */
export interface DictationSettings {
  enabled: boolean;
  /** Used first: your own speech server (OpenAI-compatible, e.g. Speaches with faster-whisper) or OpenAI. */
  provider: 'server' | 'openai';
  /** When the first does not answer (down, unreachable, server error), the other one is used, if it is set up. */
  fallback: boolean;
  /** Base address of the server's API, e.g. https://speech.example.com/v1. */
  serverUrl: string;
  serverModel: string;
  openaiModel: string;
  /** auto: each recording in the language it is spoken in (Serbian, German, English, mixed). */
  language: 'auto' | 'sr' | 'de' | 'en';
  /** Names and terms it should know, separated by commas or lines. */
  words: string;
  /** type: the text is put where you write, you send it; send: it is sent right away. */
  mode: 'type' | 'send';
  hotkey: string;
  /** Show the words while you speak (each pause is turned into text at once), or send the recording once when you stop. */
  live: boolean;
}

export interface DictationState extends DictationSettings {
  hasServerToken: boolean;
  hasOpenaiKey: boolean;
  /** Cloudflare Access Client ID and Secret are set for your own server. */
  hasCfAccess: boolean;
  /** On and set up enough to turn speech into text. */
  ready: boolean;
}

/** One step of Settings → Voice dictation → Check the connection. */
export interface DictationCheckStep {
  label: string;
  state: 'ok' | 'fail' | 'skip';
  note?: string;
}

/** One recording turned into text (or not): how long it was and how long it took. */
export interface DictationRun {
  at: number;
  via: 'server' | 'openai';
  /** Length of the recording in seconds, when known. */
  seconds?: number;
  /** From sending the recording to having the text, in ms. */
  waitMs: number;
  ok: boolean;
  /** The backup was used. */
  fellBack?: boolean;
  from: 'app' | 'telegram' | 'discord';
  error?: string;
}

export interface DictationStats {
  recent: DictationRun[];
  /** Per service, over the recordings kept (the last 100). */
  summary: { via: 'server' | 'openai'; count: number; failed: number; seconds: number; waitMs: number; timed: number; timedWaitMs: number }[];
}

export interface WorkerState {
  platform: string;
  supported: boolean;
  installed: boolean;
  running: boolean;
  lastStart?: number;
  error?: string;
}

export interface HubApi extends TriggerApi {
  platform: string;
  info(): Promise<AppInfo>;
  workerState(): Promise<WorkerState>;
  workerChange(install: boolean): Promise<WorkerState>;
  list(): Promise<HubSession[]>;
  create(o: NewChatOptions): Promise<string>;
  routePreview(prompt: string, cwd?: string): Promise<RoutePreview>;
  /** New chat from here: same folder and group, shown under that chat; context gives it the end of that conversation. */
  newChatFrom(o: { fromId: string; agent: AgentKind; model?: string; name?: string; message?: string; files?: string[]; context: boolean; cols: number; rows: number }): Promise<string>;
  /** What moving a No project chat into a project (one of the projects folder, or a new one there) would copy. */
  movePreview(id: string, to: { project?: string; newProject?: string }): Promise<MovePreview>;
  /** Moves it: copies the files (only: just these), a chat goes on there with what was said, this one closes. */
  moveChat(id: string, to: { project?: string; newProject?: string }, only?: string[]): Promise<MoveResult>;
  resume(o: ResumeOptions): Promise<string>;
  restart(id: string, cols: number, rows: number): Promise<void>;
  kill(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  rename(id: string, name: string): Promise<void>;
  /** Puts instances in a group; an empty name takes them out. */
  setGroup(ids: string[], group: string): Promise<void>;
  /** Mark as unread or read, and To do on or off (right-click a chat). */
  markChat(id: string, mark: { unread?: boolean; todo?: boolean }): Promise<void>;
  statistics(): Promise<StatsRow[]>;
  onStatisticsProgress(cb: (progress: StatsProgress) => void): () => void;
  daily(day: string): Promise<Daily>;
  dailyText(day: string): Promise<string>;
  /** Own LLMs (Settings → Own LLM). */
  llms(): Promise<OwnLlm[]>;
  llmSave(input: OwnLlmInput): Promise<OwnLlm>;
  llmRemove(id: string): Promise<void>;
  llmTest(input: { id?: string; baseUrl: string; model?: string; key?: string; api?: 'openai' | 'anthropic' }): Promise<OwnLlmTest>;
  onLlms(cb: (l: OwnLlm[]) => void): () => void;
  groups(): Promise<Record<string, GroupInfo>>;
  /** Group colours, notes and tasks changed by a sync from another computer. */
  onGroupInfo(cb: (g: Record<string, GroupInfo>) => void): () => void;
  setGroupInfo(name: string, patch: Partial<GroupInfo>): Promise<Record<string, GroupInfo>>;
  renameGroupInfo(from: string, to: string): Promise<Record<string, GroupInfo>>;
  queueAdd(id: string, q: { text: string; to?: string; withAnswer?: boolean }): Promise<void>;
  queueRemove(id: string, item: string): Promise<void>;
  queuePause(id: string, on: boolean): Promise<void>;
  autoContinue(id: string, on: boolean): Promise<void>;
  /** A usage limit stopped it: another agent goes on with the work in a new chat. Returns the new chat. */
  /** `model`: an own LLM ("llm:<id>"), with agent claude. */
  limitHandover(id: string, agent?: AgentKind, model?: string): Promise<string>;
  /** Asks the instance for a handover and starts a new one with it. */
  handover(id: string): Promise<void>;
  undoSteps(id: string): Promise<UndoStep[]>;
  undoStep(id: string, step: string): Promise<UndoStep[]>;
  /** Folder for conversations without a project. */
  chatFolder(): Promise<string>;
  /** Makes a new project folder, in the projects folder or in the given one, and gives its path. */
  newProject(name: string, parent?: string): Promise<string>;
  /** Is this folder there, and if not, can it be made. */
  checkFolder(folder: string): Promise<FolderCheck>;
  makeFolder(folder: string): Promise<FolderCheck>;
  snapshot(id: string): Promise<Snapshot>;
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  setSelected(id: string | null): void;
  pickFolder(defaultPath?: string, title?: string): Promise<string | null>;
  pickFiles(defaultPath?: string, title?: string): Promise<string[]>;
  history(): Promise<HistoryItem[]>;
  hooks(): Promise<HooksState>;
  installHooks(): Promise<HooksState>;
  uninstallHooks(): Promise<HooksState>;
  openFolder(p: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  microsoft(refresh?: boolean): Promise<MicrosoftState>;
  microsoftLogin(name: string): Promise<MicrosoftState>;
  /** Notes in iAgentHub's log that the window froze or failed. */
  logReport(kind: string, text: string): void;
  /** Opens the folder with iAgentHub's log. */
  openLogs(): Promise<void>;
  clipboardRead(): Promise<string>;
  clipboardWrite(text: string): Promise<void>;
  clipboardHasImage(): Promise<boolean>;
  /** Full path of a file dropped on the window. */
  pathForFile(file: File): string;
  /** When the clipboard has no text: a pasted image saved to a temporary file, or the files copied in Explorer or Finder. */
  clipboardFiles(): Promise<string[]>;
  /** Saves a dropped file that has no path on disk (e.g. from a browser) and gives its new path. */
  saveDropped(name: string, bytes: Uint8Array): Promise<string>;
  toggleDevTools(): void;
  prefs(): Promise<Prefs>;
  setPrefs(patch: Partial<Prefs>): Promise<Prefs>;
  storage(withSizes?: boolean): Promise<StorageState>;
  setDataDir(dir: string): Promise<StorageState>;
  moveItem(key: string): Promise<StorageState>;
  moveBack(key: string): Promise<StorageState>;
  deleteOldCopy(key: string): Promise<StorageState>;
  backupNow(): Promise<StorageState>;
  projects(): Promise<ProjectInfo[]>;
  git(cwd: string): Promise<GitState>;
  /** `first` also makes the first commit: with the folder's files ('all') or with nothing ('empty'). */
  gitInit(cwd: string, first?: 'all' | 'empty'): Promise<GitState>;
  gitCommit(cwd: string, message: string, files?: string[], identity?: { name: string; email: string }): Promise<GitState>;
  gitPush(cwd: string): Promise<GitState>;
  gitDiff(cwd: string, file: string, code: string): Promise<string>;
  gitHistory(cwd: string, all: boolean, limit: number): Promise<GitHistory>;
  gitCommitDetails(cwd: string, hash: string): Promise<GitCommitDetails>;
  gitCommitDiff(cwd: string, hash: string, file: string, from?: string): Promise<string>;
  search(query: string): Promise<SearchHit[]>;
  /** Which instances in the list said these words, with a piece of the text. */
  searchInstances(query: string): Promise<{ id: string; snippet: string }[]>;
  /** Deletes a conversation for good, closing an instance that has it open here first. */
  deleteConversation(sessionId: string, agent?: AgentKind): Promise<void>;
  /** Removes a conversation from Past conversations, or puts it back. Nothing is deleted. */
  historyHide(sessionId: string, agent: AgentKind | undefined, hidden: boolean): Promise<void>;
  restoreList(): Promise<string[]>;
  /** Those of restoreList that were cut off in the middle of their work. */
  cutOffList(): Promise<string[]>;
  /** `goOn`: those are told to continue where they left off. */
  restoreAll(cols: number, rows: number, goOn: boolean): Promise<void>;
  restoreDismiss(): Promise<void>;
  readFile(p: string): Promise<FileContent>;
  writeFile(p: string, content: string, expectedMtime?: number): Promise<FileContent>;
  fileMtime(p: string): Promise<number>;
  /** Images, videos and sounds in a folder changed since a time, newest first. */
  /** Change time and size of a file, or null when it is not there. */
  fileStat(p: string): Promise<{ mtime: number; size: number } | null>;
  /** Finds a file an agent named by a path that does not lead to it from `dir`. */
  locateFile(dir: string, names: string[]): Promise<string | null>;
  recentMedia(dir: string, since: number): Promise<MediaFile[]>;
  showInFolder(p: string): Promise<void>;
  /** Puts an image (a PNG data URL) on the clipboard. */
  copyImage(dataUrl: string): Promise<void>;
  fileBase(id: string, p: string): Promise<string | null>;
  tools(): Promise<ToolState[]>;
  installTool(key: string): Promise<ToolState[]>;
  codex(): Promise<CodexState>;
  /** A newer Codex CLI; check asks GitHub now. */
  codexUpdates(check?: boolean): Promise<CodexUpdateState>;
  /** Updates Codex with winget, Homebrew or npm, as it was installed. */
  codexUpdateRun(): Promise<CodexUpdateState>;
  onCodexUpdate(cb: (u: CodexUpdateState) => void): () => void;
  codexLogin(): Promise<CodexState>;
  /** The Antigravity CLI (agy), which runs Gemini: installed and signed in. */
  gemini(): Promise<CodexState>;
  geminiLogin(): Promise<CodexState>;
  prompts(): Promise<SavedPrompt[]>;
  setPrompts(list: SavedPrompt[]): Promise<SavedPrompt[]>;
  roles(): Promise<AgentRole[]>;
  setRoles(list: AgentRole[]): Promise<AgentRole[]>;
  onRoles(cb: (list: AgentRole[]) => void): () => void;
  discord(): Promise<DiscordState>;
  discordSetToken(token: string): Promise<DiscordState>;
  discordSet(patch: Partial<Pick<DiscordState, 'enabled' | 'events' | 'onlyAway' | 'allowReplies' | 'approvals'>>): Promise<DiscordState>;
  discordTest(): Promise<DiscordState>;
  discordRetry(): Promise<DiscordState>;
  discordForget(): Promise<DiscordState>;
  onDiscord(cb: (t: DiscordState) => void): () => void;
  telegram(): Promise<TelegramState>;
  telegramSetToken(token: string): Promise<TelegramState>;
  telegramSet(patch: Partial<Pick<TelegramState, 'enabled' | 'events' | 'onlyAway' | 'allowReplies' | 'approvals'>>): Promise<TelegramState>;
  telegramTest(): Promise<TelegramState>;
  telegramRetry(): Promise<TelegramState>;
  telegramForget(): Promise<TelegramState>;
  onTelegram(cb: (t: TelegramState) => void): () => void;
  imonitoring(): Promise<IMonitoringState>;
  imonitoringAdd(input: { url: string; key: string; agents?: AgentKind[] }): Promise<IMonitoringState>;
  imonitoringRemove(id: string): Promise<IMonitoringState>;
  imonitoringSetAgents(id: string, agents: AgentKind[]): Promise<IMonitoringState>;
  imonitoringRename(id: string, name: string): Promise<IMonitoringState>;
  imonitoringSetChanges(id: string, on: boolean): Promise<IMonitoringState>;
  imonitoringTest(id: string): Promise<IMonitoringState>;
  /** Looking into problems by itself (Settings → iMonitoring). */
  imonitoringSetWatch(id: string, w: IMonitoringWatch): Promise<IMonitoringState>;
  onIMonitoring(cb: (s: IMonitoringState) => void): () => void;
  updates(check?: boolean): Promise<UpdateState>;
  updateInstall(): Promise<UpdateState>;
  onUpdate(cb: (u: UpdateState) => void): () => void;
  workflows(): Promise<WorkflowState>;
  saveWorkflow(w: Workflow): Promise<WorkflowState>;
  deleteWorkflow(id: string): Promise<WorkflowState>;
  runWorkflow(id: string, revision: string, folder?: string): Promise<WorkflowState>;
  stopWorkflow(runId: string): Promise<WorkflowState>;
  resumeWorkflow(runId: string): Promise<WorkflowState>;
  /** Answers an Approval step of a run. */
  answerWorkflowOk(runId: string, step: number, yes: boolean): Promise<WorkflowState>;
  onWorkflows(cb: (state: WorkflowState) => void): () => void;
  onWorkflowNotice(cb: (text: string) => void): () => void;
  /** A chat's agent asked to move it into a project: Move to a project opens with that one chosen. */
  /** Shows a test notification; false when this system has none. */
  testNotice(): Promise<boolean>;
  onAskMove(cb: (a: { id: string; to: { project?: string; newProject?: string } }) => void): () => void;
  schedules(): Promise<Schedule[]>;
  saveSchedule(s: Schedule): Promise<Schedule[]>;
  deleteSchedule(id: string): Promise<Schedule[]>;
  runSchedule(id: string): Promise<Schedule[]>;
  /** Forgets that a scheduled task was missed (it waits for its next time). */
  dismissMissed(id: string): Promise<Schedule[]>;
  onSchedules(cb: (s: Schedule[]) => void): () => void;
  devices(): Promise<DevicesState>;
  devicesAllowChats(peerId: string, allow: boolean): Promise<DevicesState>;
  devicesAllowAnswers(peerId: string, allow: boolean): Promise<DevicesState>;
  devicesAllowServices(peerId: string, allow: boolean): Promise<DevicesState>;
  devicesAllowControl(peerId: string, allow: boolean, via: 'telegram' | 'discord'): Promise<DevicesState>;
  /** Gives that computer the read-only server accounts made here, or takes them back. */
  devicesShareAccounts(peerId: string, share: boolean): Promise<DevicesState>;
  /** Has the other computer ask there whether its read-only accounts may be used here. */
  devicesPleaseShareAccounts(peerId: string): Promise<DevicesState>;
  devicesUseServices(peerId: string, use: boolean): Promise<DevicesState>;
  remoteChatAnswer(peerId: string, id: string, question: string, choice: number): Promise<void>;
  remoteChats(): Promise<RemoteChat[]>;
  /** Teams on other computers that are wrapped up from here. */
  remoteWraps(): Promise<RemoteWrap[]>;
  onRemoteWraps(cb: (w: RemoteWrap[]) => void): () => void;
  /** anyway: lets the push that Cross-check (of that time) stopped go out. */
  remoteWrap(where: string, team: string, what: 'start' | 'stop' | 'anyway', check?: number): Promise<void>;
  /** What of a team there is not on Git yet, in words; '' when all is, or when it can not be told. */
  remoteTeamMissing(where: string, team: string): Promise<string>;
  onRemoteChats(cb: (chats: RemoteChat[]) => void): () => void;
  remoteChatStart(peerId: string, input: RemoteChatStart): Promise<string>;
  remoteChatAction(peerId: string, id: string, action: RemoteChatAction, text?: string): Promise<void>;
  devicesPair(): Promise<DevicesState>;
  devicesStopPair(): Promise<DevicesState>;
  devicesScan(): Promise<DevicesState>;
  devicesJoin(code: string, address?: string): Promise<DevicesState>;
  devicesRemove(id: string): Promise<DevicesState>;
  devicesRename(name: string): Promise<DevicesState>;
  devicesOptions(o: Partial<SyncOptions>): Promise<DevicesState>;
  devicesSyncNow(): Promise<DevicesState>;
  devicesAddresses(id: string, list: string[]): Promise<DevicesState>;
  devicesMapFolder(peerId: string, remote: string, local: string | null): Promise<DevicesState>;
  /** Makes the project folder here (same name, under the projects folder) for conversations from another computer. */
  devicesCreateFolder(peerId: string, remote: string, files?: boolean): Promise<DevicesState>;
  /** The same, for every project that is not here yet; `files`: with the files of those without Git. */
  devicesCreateAll(files?: boolean): Promise<DevicesState>;
  /** Keeps the files of a project folder the same on both computers; local null stops it. */
  devicesSyncFiles(peerId: string, remote: string, local: string | null): Promise<DevicesState>;
  /** The dist and release folders of a folder whose files are kept the same, on both computers. */
  devicesBuildFolders(peerId: string, local: string): Promise<BuildFolder[]>;
  /** Which of them are kept the same too. */
  devicesSetBuildFolders(peerId: string, local: string, list: string[]): Promise<DevicesState>;
  /** Gets the project with Git into a new folder here. */
  devicesCloneFolder(peerId: string, remote: string): Promise<DevicesState>;
  /** An empty project folder here, linked to the other computer's project: the project is got from Git into it. */
  devicesGetFromGitInto(dir: string): Promise<DevicesState>;
  projectNotes(): Promise<ProjectNotesGroup[]>;
  addProjectNote(project: string, name: string, text: string): Promise<ProjectNotesGroup[]>;
  /** A note for the project of this folder. */
  addProjectNoteFor(cwd: string, text: string): Promise<ProjectNotesGroup[]>;
  pinProjectNote(id: string, pinned: boolean): Promise<ProjectNotesGroup[]>;
  /** Starts a chat in the project's folder that proposes how to tidy its notes up and changes them only after the user's OK. */
  tidyProjectNotes(project: string, agent: AgentKind): Promise<string>;
  editProjectNote(id: string, text: string): Promise<ProjectNotesGroup[]>;
  removeProjectNote(id: string): Promise<ProjectNotesGroup[]>;
  onProjectNotes(cb: (g: ProjectNotesGroup[]) => void): () => void;
  /** Before a chat from another computer opens: its project's folder here. Asks when it is not clear, or says where it was put. */
  chatPlace(id: string, sync?: boolean): Promise<ChatPlaceResult>;
  /** A folder here for a project whose chats wait for one: a folder, or a new clone without it. Gives the folder. */
  settleWaiting(peerId: string, remote: string, folder?: string): Promise<string>;
  /** The user's answer: a folder, a new clone, or its folder as it is. Remembered for this computer. */
  setChatPlace(id: string, choice: { folder?: string; clone?: boolean; keep?: boolean }): Promise<string>;
  /** Gets the new commits of the project in this folder (git pull, only when nothing here is in the way). */
  devicesPull(dir: string): Promise<string>;
  /** Closes the conversation on the other computer where it is open, and brings it here. `seen`: what the user was told and goes on with. */
  takeOver(agent: AgentKind, id: string, seen?: string): Promise<void>;
  /** Switching computers: what is open on that computer, in the order it comes here; one group works in one folder. */
  takeOverPlan(where: string): Promise<TakeOverPlan>;
  /** Writes down which ones come here, before anything closes. */
  takeOverBegin(where: string, ids: string[]): Promise<void>;
  /** Closes them there when their work is on Git, and brings them here. Returns the ones that were working. */
  takeOverGroup(where: string, ids: string[]): Promise<string[]>;
  /** It runs here now (`goOnFrom`: it was working there and goes on), or did not start (`error`). */
  takeOverStarted(id: string, goOnFrom?: string, error?: string): Promise<void>;
  /** Closed there and never started here. */
  takeOverLeft(): Promise<{ where: string; items: { id: string; name: string; error: string }[] } | null>;
  /** Starts one of them here, after what was still missing of the take-over is done. */
  takeOverAgain(id: string, cols: number, rows: number): Promise<void>;
  /** The ones closed there and not started here are not offered again. */
  takeOverForget(): Promise<void>;
  onTakeOverProgress(cb: (p: { where: string; text: string }) => void): () => void;
  /** Name of the other computer where this conversation is open now. */
  openOn(id: string): Promise<string | null>;
  onDevices(cb: (s: DevicesState) => void): () => void;
  branches(ids: string[]): Promise<BranchInfo[]>;
  chats(): Promise<SharedChat[]>;
  onChats(cb: (c: SharedChat[]) => void): () => void;
  /** Brings the other agent into this conversation; gives its instance id. */
  chatJoin(id: string, agent: AgentKind, size: { cols: number; rows: number }): Promise<string>;
  /** Writes to one agent of a shared chat, or to all of them. */
  chatSay(chatId: string, to: AgentKind | AgentKind[] | 'all' | { chats: string[] }, text: string): Promise<void>;
  dictation(): Promise<DictationState>;
  /** Asks for the microphone where the system wants that (macOS); false when not allowed. */
  micAccess(): Promise<boolean>;
  setDictation(
    patch: Partial<DictationSettings> & { serverToken?: string | null; openaiKey?: string | null; cfAccessId?: string | null; cfAccessSecret?: string | null },
  ): Promise<DictationState>;
  /** A recording as text; fellBack says why the backup was used, when it was. */
  /** live: a piece of a recording while you speak; preview is a first guess (only the first choice, not counted). */
  transcribe(audio: ArrayBuffer, mime: string, seconds?: number, live?: { preview: boolean; context: string }): Promise<{ text: string; via: 'server' | 'openai'; fellBack?: string }>;
  /** Checks the way to a service step by step: reach it, Cloudflare Access, token or key, model. */
  dictationCheck(provider: 'server' | 'openai'): Promise<{ steps: DictationCheckStep[]; ms?: number }>;
  dictationStats(): Promise<DictationStats>;
  clearDictationStats(): Promise<DictationStats>;
  onDictationStats(cb: (s: DictationStats) => void): () => void;
  /** Opens an email to InterIT Solutions about their speech server. */
  dictationContact(): Promise<void>;
  /** Puts dictated text into an instance's terminal; send: also sends it. */
  dictateTo(id: string, text: string, send: boolean): Promise<void>;
  onDictation(cb: (d: DictationState) => void): () => void;
  /** Takes an instance out of its shared chat. */
  chatLeave(id: string): Promise<void>;
  /** Agents and models a team may use. */
  teamModels(): Promise<TeamModel[]>;
  teams(): Promise<Team[]>;
  onTeams(cb: (t: Team[]) => void): () => void;
  /** Starts a team's manager; gives its instance id. */
  teamCreate(o: { cwd: string; name: string; agent: AgentKind; model: string; prompt: string; auto?: { servers: string[] }; cols: number; rows: number }): Promise<string>;
  /** Turns Works on its own on with these servers, or off (null). */
  teamAuto(teamId: string, auto: { servers: string[] } | null): Promise<void>;
  /** The servers a team can be given. */
  teamServers(): Promise<{ id: string; name: string; host: string; group: string; agents: AgentKind[] }[]>;
  /** Starts the workers of the plan as the user left it. */
  teamAccept(teamId: string, workers: TeamWorker[], size: { cols: number; rows: number }): Promise<string[]>;
  /** Sends the plan back to the manager with the user's words. */
  teamReject(teamId: string, comment: string): Promise<void>;
  /** The user saw that the team is ready and merged or put it aside. */
  teamDone(teamId: string, note: string): Promise<void>;
  /** Has the workers hand over, and the manager merge and push it all. */
  teamWrapUp(teamId: string): Promise<void>;
  teamWrapStop(teamId: string): Promise<void>;
  /** Starts a team's manager again when its agent has stopped. */
  teamStartManager(teamId: string, cols: number, rows: number): Promise<void>;
  /** Takes a team off the list; `close` also closes its instances. Branches and worktrees stay in Git. */
  teamRemove(teamId: string, close: boolean): Promise<void>;
  mergeBranch(id: string): Promise<BranchInfo>;
  removeCopy(id: string, force: boolean): Promise<void>;
  github(): Promise<GithubState>;
  githubLogin(): Promise<GithubState>;
  githubLogout(): Promise<GithubState>;
  githubUseIdentity(): Promise<GithubState>;
  secretScan(cwd: string): Promise<SecretFinding[]>;
  githubPublish(cwd: string, name: string, visibility: 'private' | 'public', description?: string): Promise<GitState>;
  remoteInfo(cwd: string): Promise<RemoteInfo | null>;
  setVisibility(cwd: string, visibility: 'private' | 'public'): Promise<RemoteInfo | null>;
  onSetupLog(cb: (line: string) => void): () => void;
  onOpenFile(cb: (o: { id: string; path: string }) => void): () => void;
  access(refresh?: boolean): Promise<AccessState>;
  /** read: of the newly ticked ones, those that read without asking from the start. */
  accessSetAllowed(ids: string[], read?: string[]): Promise<AccessState>;
  browser(): Promise<BrowserState>;
  /** Installs or sets up one part: Google Chrome, Node.js, Claude in Chrome (opens its store page) or Playwright for Codex. */
  browserSetup(part: 'chrome' | 'node' | 'extension' | 'playwright'): Promise<BrowserState>;
  browserRemovePlaywright(): Promise<BrowserState>;
  /** Which agents may ask for this server: Claude, Codex or both. */
  accessSetAgents(id: string, agents: AgentKind[]): Promise<AccessState>;
  accessSetMode(id: string, mode: AccessMode): Promise<AccessState>;
  /** Checks the server (reading only) and returns what would run; nothing changes yet. */
  accessRoPlan(id: string, action: 'create' | 'remove', user?: string): Promise<AccessRoPlan>;
  /** Runs the plan last shown for this server. */
  accessRoApply(id: string, defaultName: boolean, plan: string): Promise<AccessState>;
  accessDecide(requestId: string, choice: AccessChoice, keep?: boolean): Promise<AccessState>;
  accessSetAskUnlisted(agents: AgentKind[]): Promise<AccessState>;
  accessRulePreview(rule: Partial<AccessRule>): Promise<AccessRulePreview>;
  accessSetRule(rule: Partial<AccessRule>): Promise<AccessState>;
  accessRemoveRule(id: string): Promise<AccessState>;
  accessSetSource(s: { kind: AccessSource['kind']; url?: string }): Promise<AccessState>;
  accessCancelSignIn(): Promise<AccessState>;
  accessInspectSource(): Promise<{ ok: boolean; error?: string; count?: number; listFields?: string[]; entryFields?: string[]; secretFields?: string[]; found?: { host: boolean; user: boolean } }>;
  accessRevoke(grantId: string | 'all'): Promise<AccessState>;
  /** Approves a time ahead for changes on some servers; date YYYY-MM-DD and time HH:MM are local. */
  /** iAgentHub looks for each server's VM on the Proxmox hosts on the list, for a snapshot before its first change. */
  accessAddTimeGrant(g: { entryIds: string[]; date: string; time: string; minutes: number; agent: AgentKind; scheduleId?: string; noSnapshots?: boolean }): Promise<AccessState>;
  /** Snapshots on or off for one approved time. */
  accessTimeGrantSnapshots(id: string, on: boolean): Promise<AccessState>;
  accessRemoveTimeGrant(id: string): Promise<AccessState>;
  accessForgetPin(key: string): Promise<AccessState>;
  accessInstall(part: AccessPart | 'all'): Promise<AccessState>;
  accessOpenInRdm(entryId: string): Promise<void>;
  onAccess(cb: (s: AccessState) => void): () => void;
  google(refresh?: boolean): Promise<GoogleState>;
  googleConnect(clientId: string, clientSecret: string, keys: GoogleKey[], agents: AgentKind[]): Promise<GoogleState>;
  googleLogin(name: string, agent?: AgentKind): Promise<GoogleState>;
  googleLogout(name: string, agent?: AgentKind): Promise<GoogleState>;
  googleRemove(key: GoogleKey, agent?: AgentKind): Promise<GoogleState>;
  googleSetSignature(sig: MailSignature): Promise<GoogleState>;
  usage(): Promise<UsageState>;
  onUsage(cb: (u: UsageState) => void): () => void;
  onPrefs(cb: (p: Prefs) => void): () => void;
  /** An event that plays a sound in this window (Settings → Terminal and alerts → Sounds). */
  onSound(cb: (s: { kind: SoundKind; volume: number }) => void): () => void;
  onSessions(cb: (s: HubSession[]) => void): () => void;
  onData(cb: (c: DataChunk) => void): () => void;
  onReset(cb: (id: string) => void): () => void;
  onSelect(cb: (id: string) => void): () => void;
  onMenu(cb: (cmd: string) => void): () => void;
  /** The program of an instance now runs at this terminal size. */
  onSize(cb: (s: TermSize) => void): () => void;
  /** Opens another window: chats moved out of the main one, or the overview on its own; on another screen when there is one. */
  windowOpen(kind: WindowKind, ids?: string[]): Promise<void>;
  /** Which window this page is. */
  windowInfo(): Promise<WindowInfo>;
  /** A chats window sets which chats are in it (they leave any other window); none closes it. */
  windowSetChats(ids: string[]): Promise<void>;
  /** The chat goes back to the main window, which shows it. */
  windowBringBack(id: string): Promise<void>;
  /** Shows the chat where it is: in the main window, or in the window it was moved to. */
  windowShowChat(id: string): Promise<void>;
  /** The chats that are in another window: chat id → window id. */
  detached(): Promise<Record<string, number>>;
  onDetached(cb: (d: Record<string, number>) => void): () => void;
  /** Every window fits its terminals again (after one showed an instance at another size). */
  refitAll(id?: string): void;
  onRefit(cb: (id?: string) => void): () => void;
  /** Server access as it is now, without reading the server list again. */
  accessNow(): Promise<AccessState>;
  /** Cross-check: the checks of the chats' changes before they go out. */
  crossChecks(): Promise<CrossCheck[]>;
  onCrossChecks(cb: (c: CrossCheck[]) => void): () => void;
  /** Lets a chat's push or deploy go out without (waiting for) its check. */
  /** ref: the check that was shown; another one is not let go by it. */
  crossCheckAnyway(author: string, ref?: string): Promise<void>;
  /** Answers what a check asks, or lets another agent do it. remember: do so for this chat from now on. */
  crossCheckChoose(author: string, ref: string, option: string, remember?: boolean): Promise<void>;
  /** The chats with a checker of their own. */
  crossCheckChats(): Promise<Record<string, CrossCheckBy>>;
  setCrossCheckChat(id: string, by: CrossCheckBy | null): Promise<Record<string, CrossCheckBy>>;
}
