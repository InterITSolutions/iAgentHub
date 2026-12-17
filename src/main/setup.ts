import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { shell } from 'electron';
import type { CodexState, GithubState, RemoteInfo, SecretFinding, ToolState } from '../shared/types';
import { git, gitState, resetGitCache } from './git';
import { geminiDirs, runGemini } from './gemini';

const isWin = process.platform === 'win32';

/**
 * Folders where the installers put these tools. A tool installed while the app runs is not on the
 * app's PATH yet, so these are added (also for the terminals the app opens).
 */
function knownDirs(): string[] {
  const home = os.homedir();
  if (isWin) {
    const pf = process.env.ProgramFiles ?? 'C:\\Program Files';
    const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    const roaming = process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
    return [
      path.join(home, '.local', 'bin'),
      path.join(pf, 'Git', 'cmd'),
      path.join(pf, 'GitHub CLI'),
      path.join(local, 'Microsoft', 'WindowsApps'),
      // winget puts command-line tools such as Codex here, npm its global tools in the second one.
      path.join(local, 'Microsoft', 'WinGet', 'Links'),
      path.join(roaming, 'npm'),
      // The Antigravity CLI (agy).
      ...geminiDirs(),
    ];
  }
  return [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
}

export function refreshPath() {
  const parts = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const lower = new Set(parts.map((p) => (isWin ? p.toLowerCase() : p)));
  for (const d of knownDirs()) {
    if (fs.existsSync(d) && !lower.has(isWin ? d.toLowerCase() : d)) parts.push(d);
  }
  process.env.PATH = parts.join(path.delimiter);
  if (isWin) process.env.Path = process.env.PATH;
}

function run(file: string, args: string[], opts: { cwd?: string; timeout?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { cwd: opts.cwd, windowsHide: true, timeout: opts.timeout ?? 30_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } },
      (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || err.message).trim().split('\n').slice(-5).join('\n')));
        else resolve(stdout);
      },
    );
  });
}

export async function version(file: string): Promise<string | undefined> {
  try {
    const out = await run(file, ['--version'], { timeout: 15_000 });
    return out.trim().split('\n')[0];
  } catch {
    return undefined;
  }
}

export async function hasWinget(): Promise<boolean> {
  return isWin && !!(await version('winget'));
}

export async function hasBrew(): Promise<boolean> {
  return !isWin && !!(await version('brew'));
}

/** Codex CLI: codex.exe from winget, or codex.cmd from npm (which only runs through the shell). */
export function codexCommand(): { file: string; shell: boolean } | null {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const name of isWin ? ['codex.exe', 'codex.cmd'] : ['codex']) {
      const f = path.join(dir, name);
      try {
        // lstat: winget's links are not followed by existsSync.
        fs.lstatSync(f);
        return { file: f, shell: isWin && name.endsWith('.cmd') };
      } catch {
        /* not here */
      }
    }
  }
  // winget keeps Codex in its package folder and does not always add a "codex" command; its manifest names the program.
  if (isWin) {
    const pkgs = path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Microsoft', 'WinGet', 'Packages');
    try {
      for (const d of fs.readdirSync(pkgs)) {
        if (!/^OpenAI\.Codex_/i.test(d)) continue;
        const dir = path.join(pkgs, d);
        let entry = 'codex.exe';
        try {
          entry = (JSON.parse(fs.readFileSync(path.join(dir, 'codex-package.json'), 'utf8')) as { entrypoint?: string }).entrypoint || entry;
        } catch {
          /* older layout */
        }
        const f = path.join(dir, path.basename(entry));
        if (fs.existsSync(f)) return { file: f, shell: false };
      }
    } catch {
      /* winget never used */
    }
  }
  return null;
}

export function runCodex(args: string[], timeout = 20_000): Promise<{ code: number; out: string }> {
  const c = codexCommand();
  if (!c) return Promise.resolve({ code: -1, out: '' });
  return new Promise((resolve) => {
    execFile(c.file, args, { windowsHide: true, timeout, shell: c.shell, env: { ...process.env, NO_COLOR: '1' } }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, out: `${stdout}\n${stderr}`.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim() });
    });
  });
}

/** Whether Codex is installed and signed in. Codex answers this itself; the app does not read its sign-in file. */
export async function codexState(): Promise<CodexState> {
  refreshPath();
  const v = await runCodex(['--version'], 15_000);
  const canInstall = true;
  if (v.code !== 0) return { installed: false, canInstall, loggedIn: null };
  const version = v.out.split('\n')[0].replace(/^codex(-cli)?\s*/i, '').trim();
  const st = await runCodex(['login', 'status']);
  const line = st.out.split('\n').map((l) => l.trim()).filter(Boolean).pop();
  if (st.code === 0) return { installed: true, version, canInstall, loggedIn: true, how: line };
  return { installed: true, version, canInstall, loggedIn: /not logged in|no credentials|log in/i.test(st.out) || st.code > 0 ? false : null, how: line };
}

/** Codex sign-in through the browser (ChatGPT account). Codex keeps the sign-in itself. */
export function codexLogin(log: (l: string) => void): Promise<CodexState> {
  const c = codexCommand();
  if (!c) return Promise.reject(new Error('Install Codex first.'));
  return new Promise((resolve, reject) => {
    log('> codex login');
    const p = spawn(c.file, ['login'], { windowsHide: true, shell: c.shell, env: { ...process.env, NO_COLOR: '1' } });
    let opened = false;
    let all = '';
    const onData = (b: Buffer) => {
      const s = b.toString('utf8').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
      all += s;
      for (const l of s.split(/\r?\n/)) if (l.trim()) log(l.trim());
      // Codex opens the browser itself; if it cannot, open the address it prints.
      const url = /(https:\/\/auth\.openai\.com\/\S+)/.exec(all)?.[1];
      if (url && !opened) {
        opened = true;
        setTimeout(() => {
          if (p.exitCode === null) void shell.openExternal(url);
        }, 2500);
      }
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('error', reject);
    const timer = setTimeout(() => p.kill(), 10 * 60_000);
    p.on('close', async (code) => {
      clearTimeout(timer);
      const st = await codexState();
      if (code !== 0 && !st.loggedIn) return reject(new Error('Codex sign-in did not finish. Try again.'));
      resolve(st);
    });
  });
}

export async function tools(): Promise<ToolState[]> {
  refreshPath();
  const [claude, gitV, gh, winget, brew, codex, gemini] = await Promise.all([version('claude'), version('git'), version('gh'), hasWinget(), hasBrew(), runCodex(['--version'], 15_000), runGemini(['--version'], 15_000)]);
  const pkg = winget || brew;
  const codexV = codex.code === 0 ? codex.out.split('\n')[0].trim() : undefined;
  const geminiV = gemini.code === 0 ? gemini.out.split('\n')[0].trim() || 'installed' : undefined;
  return [
    { key: 'claude', label: 'Claude Code', why: 'Runs every instance. Without it nothing works.', installed: !!claude, version: claude, canInstall: true },
    { key: 'codex', label: 'Codex CLI', why: 'Optional: run OpenAI Codex in an instance instead of Claude. Sign in with your ChatGPT account.', installed: !!codexV, version: codexV, canInstall: true, optional: true },
    { key: 'gemini', label: 'Antigravity CLI (Gemini)', why: 'Optional: run Google Gemini in an instance. Sign in with your Google account (Google AI Pro or Ultra for Gemini 4 Neon).', installed: !!geminiV, version: geminiV, canInstall: true, optional: true },
    { key: 'git', label: 'Git', why: 'Saves versions of your projects (commits) and shows what changed.', installed: !!gitV, version: gitV, canInstall: pkg },
    { key: 'gh', label: 'GitHub CLI', why: 'Connects your GitHub account, so projects can be published privately or publicly and pushed.', installed: !!gh, version: gh, canInstall: pkg },
  ];
}

/** Runs an installer and streams its output line by line. */
export function stream(file: string, args: string[], log: (l: string) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    log(`> ${file} ${args.join(' ')}`);
    const p = spawn(file, args, { windowsHide: true, env: process.env });
    const onData = (b: Buffer) => {
      for (const l of b.toString('utf8').split(/\r?\n|\r/)) {
        const t = l.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim();
        // winget draws progress bars with block characters; skip those.
        if (t && !/^[\s█▒░\-\\|/]+$/.test(t) && !/^[\d.]+ ?[KMG]?B \/ /.test(t)) log(t);
      }
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`The installer stopped with code ${code}.`))));
  });
}

export async function installTool(key: string, log: (l: string) => void): Promise<ToolState[]> {
  const winIds: Record<string, string> = { git: 'Git.Git', gh: 'GitHub.cli' };
  if (key === 'claude') {
    if (isWin) await stream('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex'], log);
    else await stream('/bin/bash', ['-c', 'curl -fsSL https://claude.ai/install.sh | bash'], log);
  } else if (key === 'codex') {
    if (isWin && (await hasWinget()))
      await stream('winget', ['install', '--id', 'OpenAI.Codex', '-e', '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements'], log);
    else if (!isWin && (await hasBrew())) await stream('brew', ['install', 'codex'], log);
    else if (await version(isWin ? 'npm.cmd' : 'npm')) await stream(isWin ? 'npm.cmd' : 'npm', ['install', '-g', '@openai/codex'], log);
    else throw new Error(isWin ? 'winget is missing. Install "App Installer" from the Microsoft Store, then try again.' : 'Homebrew is missing. Install it from brew.sh, then try again.');
    refreshPath();
  } else if (key === 'gemini') {
    // Google's own installer: agy goes to %LOCALAPPDATA%\agy\bin (Windows) or ~/.local/bin, and keeps itself up to date.
    if (isWin) await stream('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://antigravity.google/cli/install.ps1 | iex'], log);
    else await stream('/bin/bash', ['-c', 'curl -fsSL https://antigravity.google/cli/install.sh | bash'], log);
    refreshPath();
  } else if (winIds[key]) {
    if (isWin) {
      if (!(await hasWinget())) throw new Error('winget is missing. Install "App Installer" from the Microsoft Store, then try again.');
      await stream('winget', ['install', '--id', winIds[key], '-e', '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements'], log);
    } else {
      if (!(await hasBrew())) throw new Error('Homebrew is missing. Install it from brew.sh, then try again.');
      await stream('brew', ['install', key], log);
    }
  } else throw new Error(`Unknown tool: ${key}`);
  resetGitCache();
  const st = await tools();
  const t = st.find((x) => x.key === key);
  log(t?.installed ? `${t.label} is installed (${t.version}).` : 'Installed, but the app can not find it yet. Restart iAgentHub.');
  return st;
}

// ---------- GitHub ----------

async function gitConfig(key: string): Promise<string | undefined> {
  try {
    return (await git(os.homedir(), ['config', '--global', key])).trim() || undefined;
  } catch {
    return undefined;
  }
}

export async function github(): Promise<GithubState> {
  refreshPath();
  const ghInstalled = !!(await version('gh'));
  const st: GithubState = { ghInstalled, loggedIn: false, gitName: await gitConfig('user.name'), gitEmail: await gitConfig('user.email') };
  if (!ghInstalled) return st;
  try {
    const u = JSON.parse(await run('gh', ['api', 'user'])) as { login?: string; name?: string; id?: number; email?: string };
    st.loggedIn = true;
    st.login = u.login;
    st.name = u.name || u.login;
    st.email = u.email || (u.id && u.login ? `${u.id}+${u.login}@users.noreply.github.com` : undefined);
  } catch {
    st.loggedIn = false;
  }
  return st;
}

/** Sign-in through the browser with a one-time code. The token is kept by GitHub CLI in the system's credential store. */
export function githubLogin(log: (l: string) => void): Promise<GithubState> {
  return new Promise((resolve, reject) => {
    const p = spawn('gh', ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web', '--skip-ssh-key'], {
      windowsHide: true,
      env: { ...process.env, NO_COLOR: '1' },
    });
    let opened = false;
    let all = '';
    const onData = (b: Buffer) => {
      const s = b.toString('utf8');
      all += s;
      const code = /([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(all)?.[1];
      if (code && !opened) {
        opened = true;
        log(`CODE:${code}`);
        void shell.openExternal('https://github.com/login/device');
      }
      // gh may wait for Enter before it opens the browser itself.
      if (/press enter/i.test(s)) p.stdin.write('\n');
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('error', reject);
    const timer = setTimeout(() => p.kill(), 10 * 60_000);
    p.on('close', async (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error('GitHub sign-in did not finish. Try again.'));
      try {
        await run('gh', ['auth', 'setup-git']);
      } catch {
        /* git can still use gh later */
      }
      resolve(await github());
    });
  });
}

export async function githubLogout(): Promise<GithubState> {
  try {
    await run('gh', ['auth', 'logout', '--hostname', 'github.com']);
  } catch (e) {
    if (!/not logged/i.test((e as Error).message)) throw e;
  }
  return github();
}

/** Sets git's commit name and email from the GitHub account (email is GitHub's private no-reply address when the real one is hidden). */
export async function githubUseIdentity(): Promise<GithubState> {
  const st = await github();
  if (!st.loggedIn || !st.name || !st.email) throw new Error('Connect GitHub first.');
  await git(os.homedir(), ['config', '--global', 'user.name', st.name]);
  await git(os.homedir(), ['config', '--global', 'user.email', st.email]);
  return github();
}

// ---------- secrets check ----------

const SECRET_NAMES: [RegExp, string][] = [
  [/(^|\/)\.env(\.|$)/i, 'Environment file, usually holds passwords and keys'],
  [/\.(pem|key|p12|pfx|keystore|jks)$/i, 'Key or certificate file'],
  [/(^|\/)id_(rsa|ed25519|ecdsa|dsa)$/i, 'SSH private key'],
  [/(^|\/)(credentials|secrets?|service-account)[^/]*\.json$/i, 'Credentials file'],
  [/\.(sqlite3?|db|mdb|accdb|bak|dump)$/i, 'Database or backup file, may hold real data'],
];

const SECRET_TEXT: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'Contains a private key'],
  [/AKIA[0-9A-Z]{16}/, 'Contains an AWS access key'],
  [/\bsk-(ant-|proj-|live_)?[A-Za-z0-9_-]{20,}/, 'Contains an API key (sk-…)'],
  [/\b(ghp|gho|github_pat)_[A-Za-z0-9_]{30,}/, 'Contains a GitHub token'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'Contains a Slack token'],
  [/(postgres|mysql|mongodb(\+srv)?):\/\/[^:\s'"]+:[^@\s'"]+@/i, 'Contains a database address with a password'],
  [/\b(password|passwd|secret|api[_-]?key|access[_-]?token)\b\s*[:=]\s*['"][^'"\s]{6,}['"]/i, 'Looks like a password or key written in the code'],
];

/** Files that would be published and look like they hold secrets or private data. */
export async function secretScan(cwd: string): Promise<SecretFinding[]> {
  const out = await git(cwd, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  const files = out.split('\0').filter(Boolean).slice(0, 5000);
  const found: SecretFinding[] = [];
  for (const f of files) {
    const byName = SECRET_NAMES.find(([re]) => re.test(f));
    if (byName && !/\.(example|sample|template)$/i.test(f)) {
      found.push({ file: f, reason: byName[1] });
      continue;
    }
    try {
      const full = path.join(cwd, f);
      const st = fs.statSync(full);
      if (!st.isFile() || st.size > 1024 * 1024) continue;
      const text = fs.readFileSync(full, 'utf8');
      if (text.includes('\0')) continue;
      const hit = SECRET_TEXT.find(([re]) => re.test(text));
      if (hit) found.push({ file: f, reason: hit[1] });
    } catch {
      /* unreadable file */
    }
    if (found.length >= 50) break;
  }
  return found;
}

export async function githubPublish(cwd: string, name: string, visibility: 'private' | 'public', description?: string) {
  const n = name.trim();
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(n)) throw new Error('Use only letters, numbers, ".", "-" and "_" in the name.');
  const st = await gitState(cwd);
  if (!st.isRepo) throw new Error('Turn on Git for this project first.');
  if (st.remote) throw new Error('This project is already connected to ' + st.remote + '.');
  if (!st.commits.length) throw new Error('Make the first commit before publishing, so there is something to upload.');
  const args = ['repo', 'create', n, visibility === 'public' ? '--public' : '--private', '--source', st.root ?? cwd, '--remote', 'origin', '--push'];
  if (description?.trim()) args.push('--description', description.trim());
  await run('gh', args, { cwd: st.root ?? cwd, timeout: 180_000 });
  return gitState(cwd);
}

export async function remoteInfo(cwd: string): Promise<RemoteInfo | null> {
  let url = '';
  try {
    url = (await git(cwd, ['remote', 'get-url', 'origin'])).trim();
  } catch {
    return null;
  }
  if (!url) return null;
  const info: RemoteInfo = { url };
  if (/github\.com/i.test(url)) {
    try {
      const j = JSON.parse(await run('gh', ['repo', 'view', '--json', 'visibility,url'], { cwd })) as { visibility?: string; url?: string };
      info.visibility = j.visibility?.toLowerCase();
      if (j.url) info.url = j.url;
    } catch {
      /* not signed in, or no access */
    }
  }
  return info;
}

export async function setVisibility(cwd: string, visibility: 'private' | 'public') {
  await run('gh', ['repo', 'edit', '--visibility', visibility, '--accept-visibility-change-consequences'], { cwd, timeout: 60_000 });
  return remoteInfo(cwd);
}
