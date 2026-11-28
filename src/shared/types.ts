export type SessionStatus = 'starting' | 'working' | 'waiting' | 'idle' | 'ended' | 'error';

export interface HubSession {
  /** Hub's own id for this instance (stable across /clear and resume). */
  id: string;
  /** Current Claude Code session id. */
  claudeSessionId: string;
  cwd: string;
  /** Name the user gave it in the hub. */
  name?: string;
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
  /** Files Claude created or edited in this instance, newest first. */
  changedFiles?: ChangedFile[];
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

export interface ToolState {
  key: 'claude' | 'git' | 'gh';
  label: string;
  why: string;
  installed: boolean;
  version?: string;
  canInstall: boolean;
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
  totalIn: number;
  totalOut: number;
}

export interface Prefs {
  lastCwd?: string;
  hooksDisabled?: boolean;
  /** Folder whose subfolders are listed as projects. */
  projectsRoot?: string;
  notifications?: boolean;
  fontSize?: number;
  /** What to do with instances that were open when the hub closed. */
  restoreMode?: 'ask' | 'auto' | 'off';
  /** The first-start setup window was shown and closed. */
  setupSeen?: boolean;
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

export interface GitState {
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
}

export interface HistoryItem {
  sessionId: string;
  cwd: string;
  title?: string;
  firstPrompt?: string;
  lastPrompt?: string;
  summary?: string;
  mtime: number;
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
  cwd: string;
  name?: string;
  prompt?: string;
  /** Run in its own git worktree so parallel instances don't touch each other's files. */
  worktree?: boolean;
  cols: number;
  rows: number;
}

export interface ResumeOptions {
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
}

export interface AppInfo {
  platform: string;
  home: string;
  version: string;
  lastCwd?: string;
  projectsRoot: string;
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
}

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
}

export interface AccessRequest {
  id: string;
  hubId: string;
  instance: string;
  entryId: string;
  entryName: string;
  host: string;
  kind: 'ssh' | 'api';
  detail: string;
  at: number;
}

export interface AccessLogItem {
  at: number;
  instance: string;
  entryName: string;
  kind: string;
  detail: string;
  result: 'ok' | 'denied' | 'error' | 'blocked' | 'approved' | 'revoked';
  note?: string;
}

export interface AccessPin {
  key: string;
  fp: string;
  at: number;
}

export interface AccessState {
  pwsh: string | null;
  /** Remote Desktop Manager itself; null where it can not be checked (not Windows). */
  rdmApp: boolean | null;
  module: boolean;
  poshSsh: boolean;
  dataSource: string;
  error?: string;
  entries: AccessEntry[] | null;
  allowed: string[];
  grants: AccessGrant[];
  pending: AccessRequest[];
  log: AccessLogItem[];
  pins: AccessPin[];
}

export type AccessChoice = 'deny' | 'once' | '30m' | '2h' | '8h';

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
  /** When Claude Code last reported it (0: never). */
  at: number;
  /** The user has a status line of their own, so the app does not add one. */
  ownStatusLine: boolean;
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
}

export interface HubApi {
  platform: string;
  info(): Promise<AppInfo>;
  list(): Promise<HubSession[]>;
  create(o: CreateOptions): Promise<string>;
  resume(o: ResumeOptions): Promise<string>;
  restart(id: string, cols: number, rows: number): Promise<void>;
  kill(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  rename(id: string, name: string): Promise<void>;
  snapshot(id: string): Promise<Snapshot>;
  write(id: string, data: string): void;
  resize(id: string, cols: number, rows: number): void;
  setSelected(id: string | null): void;
  pickFolder(defaultPath?: string, title?: string): Promise<string | null>;
  history(): Promise<HistoryItem[]>;
  hooks(): Promise<HooksState>;
  installHooks(): Promise<HooksState>;
  uninstallHooks(): Promise<HooksState>;
  openFolder(p: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  clipboardRead(): Promise<string>;
  clipboardWrite(text: string): Promise<void>;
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
  gitInit(cwd: string): Promise<GitState>;
  gitCommit(cwd: string, message: string, files?: string[], identity?: { name: string; email: string }): Promise<GitState>;
  gitPush(cwd: string): Promise<GitState>;
  gitDiff(cwd: string, file: string, code: string): Promise<string>;
  search(query: string): Promise<SearchHit[]>;
  deleteConversation(sessionId: string): Promise<void>;
  restoreList(): Promise<string[]>;
  restoreAll(cols: number, rows: number): Promise<void>;
  restoreDismiss(): Promise<void>;
  readFile(p: string): Promise<FileContent>;
  writeFile(p: string, content: string, expectedMtime?: number): Promise<FileContent>;
  fileMtime(p: string): Promise<number>;
  fileBase(id: string, p: string): Promise<string | null>;
  tools(): Promise<ToolState[]>;
  installTool(key: string): Promise<ToolState[]>;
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
  accessSetAllowed(ids: string[]): Promise<AccessState>;
  accessDecide(requestId: string, choice: AccessChoice): Promise<AccessState>;
  accessRevoke(grantId: string | 'all'): Promise<AccessState>;
  accessForgetPin(key: string): Promise<AccessState>;
  accessInstall(part: 'pwsh' | 'module' | 'poshSsh' | 'rdm'): Promise<AccessState>;
  accessOpenInRdm(entryId: string): Promise<void>;
  onAccess(cb: (s: AccessState) => void): () => void;
  google(refresh?: boolean): Promise<GoogleState>;
  googleConnect(clientId: string, clientSecret: string, keys: GoogleKey[]): Promise<GoogleState>;
  googleLogin(name: string): Promise<GoogleState>;
  googleLogout(name: string): Promise<GoogleState>;
  googleRemove(key: GoogleKey): Promise<GoogleState>;
  googleSetSignature(sig: MailSignature): Promise<GoogleState>;
  usage(): Promise<UsageState>;
  onUsage(cb: (u: UsageState) => void): () => void;
  onPrefs(cb: (p: Prefs) => void): () => void;
  onSessions(cb: (s: HubSession[]) => void): () => void;
  onData(cb: (c: DataChunk) => void): () => void;
  onReset(cb: (id: string) => void): () => void;
  onSelect(cb: (id: string) => void): () => void;
  onMenu(cb: (cmd: string) => void): () => void;
}
