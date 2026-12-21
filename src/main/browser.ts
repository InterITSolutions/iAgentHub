import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { shell } from 'electron';
import type { BrowserState } from '../shared/types';
import { codexCommand, hasBrew, hasWinget, refreshPath, runCodex, stream, version } from './setup';

/**
 * A browser for the agents, one they use in front of the user:
 * Claude through Claude in Chrome (Claude Code's own extension, in the user's Chrome),
 * Codex through Playwright's MCP server (its own browser window, without the user's sign-ins).
 */

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
/** Claude in Chrome in the Chrome Web Store. */
export const CLAUDE_EXTENSION_ID = 'fcoeoabgfenejglbffodgkkbkcdhcgfn';
const STORE_URL = `https://chromewebstore.google.com/detail/${CLAUDE_EXTENSION_ID}`;
/** The name of the MCP server in Codex's settings. */
export const PLAYWRIGHT = 'playwright';
const PLAYWRIGHT_PKG = '@playwright/mcp@latest';

const first = (files: string[]) => files.find((f) => {
  try {
    return fs.statSync(f).isFile();
  } catch {
    return false;
  }
});

export function chromePath(): string | undefined {
  if (isWin) {
    const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter((x): x is string => !!x);
    return first(roots.map((r) => path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe')));
  }
  if (isMac) return first(['/Applications', path.join(os.homedir(), 'Applications')].map((d) => path.join(d, 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome')));
  return first(['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome']);
}

function edgePath(): string | undefined {
  if (!isWin) return undefined;
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter((x): x is string => !!x);
  return first(roots.map((r) => path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe')));
}

function chromeUserData(): string {
  if (isWin) return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Google', 'Chrome', 'User Data');
  if (isMac) return path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome');
  return path.join(os.homedir(), '.config', 'google-chrome');
}

/** Whether Claude in Chrome is added to any Chrome profile. Only folder names are looked at. */
export function claudeExtension(): boolean {
  const ud = chromeUserData();
  try {
    return fs
      .readdirSync(ud, { withFileTypes: true })
      .filter((d) => d.isDirectory() && (d.name === 'Default' || /^Profile \d+$/.test(d.name)))
      .some((d) => fs.existsSync(path.join(ud, d.name, 'Extensions', CLAUDE_EXTENSION_ID)));
  } catch {
    return false;
  }
}

/** The browser Playwright opens for Codex and for own LLMs: Chrome, or Edge on Windows. */
export function playwrightBrowser(): 'chrome' | 'msedge' | undefined {
  if (chromePath()) return 'chrome';
  if (edgePath()) return 'msedge';
  return undefined;
}

async function playwrightInCodex(): Promise<boolean> {
  if (!codexCommand()) return false;
  return (await runCodex(['mcp', 'get', PLAYWRIGHT, '--json'], 20_000)).code === 0;
}

export async function browserState(claudeChrome: boolean): Promise<BrowserState> {
  const [node, playwright, pkg] = await Promise.all([version('node'), playwrightInCodex(), isWin ? hasWinget() : hasBrew()]);
  return {
    chrome: !!chromePath(),
    edge: !!edgePath(),
    claudeExtension: claudeExtension(),
    claudeChrome,
    node,
    codex: !!codexCommand(),
    playwright,
    playwrightBrowser: playwrightBrowser(),
    canInstall: pkg,
  };
}

const NO_PKG = isWin ? 'winget is missing. Install "App Installer" from the Microsoft Store, then try again.' : 'Homebrew is missing. Install it from brew.sh, then try again.';

export async function installChrome(log: (l: string) => void) {
  if (isWin) {
    if (!(await hasWinget())) throw new Error(NO_PKG);
    await stream('winget', ['install', '--id', 'Google.Chrome', '-e', '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements'], log);
  } else if (isMac) {
    if (!(await hasBrew())) throw new Error(NO_PKG);
    await stream('brew', ['install', '--cask', 'google-chrome'], log);
  } else throw new Error('Install Google Chrome from google.com/chrome, then try again.');
  log(chromePath() ? 'Google Chrome is installed.' : 'Installed, but iAgentHub can not find Chrome yet. Restart iAgentHub.');
}

export async function installNode(log: (l: string) => void) {
  if (isWin) {
    if (!(await hasWinget())) throw new Error(NO_PKG);
    await stream('winget', ['install', '--id', 'OpenJS.NodeJS.LTS', '-e', '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements'], log);
  } else if (isMac) {
    if (!(await hasBrew())) throw new Error(NO_PKG);
    await stream('brew', ['install', 'node'], log);
  } else throw new Error('Install Node.js from nodejs.org, then try again.');
  refreshPath();
  const v = await version('node');
  log(v ? `Node.js ${v} is installed.` : 'Installed, but iAgentHub can not find Node.js yet. Restart iAgentHub.');
}

/** Opens Claude in Chrome's page in the Chrome Web Store, in Chrome itself. The user adds it there. */
export async function openExtensionPage(log: (l: string) => void) {
  const chrome = chromePath();
  if (!chrome) throw new Error('Install Google Chrome first.');
  log('Opening Claude in Chrome in the Chrome Web Store. Click "Add to Chrome" there, then sign in with your Claude account.');
  try {
    if (isMac) spawn('open', ['-a', 'Google Chrome', STORE_URL], { detached: true, stdio: 'ignore' }).unref();
    else spawn(chrome, [STORE_URL], { detached: true, stdio: 'ignore' }).unref();
  } catch {
    await shell.openExternal(STORE_URL);
  }
}

/** Runs Codex with these arguments and streams what it says. */
function codexStream(args: string[], log: (l: string) => void): Promise<void> {
  const c = codexCommand();
  if (!c) return Promise.reject(new Error('Install Codex first, in Settings → Programs.'));
  return new Promise((resolve, reject) => {
    log(`> codex ${args.join(' ')}`);
    const p = spawn(c.file, args, { windowsHide: true, shell: c.shell, env: { ...process.env, NO_COLOR: '1' } });
    const onData = (b: Buffer) => {
      for (const l of b.toString('utf8').split(/\r?\n/)) if (l.trim()) log(l.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim());
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Codex stopped with code ${code}.`))));
  });
}

/** The command Codex starts for Playwright. On Windows npx is a script, so it runs through cmd. */
export function playwrightCommand(browser: 'chrome' | 'msedge', win = isWin): string[] {
  const npx = ['npx', '-y', PLAYWRIGHT_PKG, '--browser', browser];
  return win ? ['cmd', '/c', ...npx] : npx;
}

/** Adds Playwright's MCP server to Codex's settings, so new Codex instances get browser tools. */
export async function setupPlaywright(log: (l: string) => void) {
  if (!codexCommand()) throw new Error('Install Codex first, in Settings → Programs.');
  if (!(await version('node'))) throw new Error('Playwright needs Node.js. Install it above, then try again.');
  const browser = playwrightBrowser();
  if (!browser) throw new Error('Playwright needs Google Chrome. Install it above, then try again.');
  // Set up again from scratch, so the browser it uses is the one found now.
  if (await playwrightInCodex()) await codexStream(['mcp', 'remove', PLAYWRIGHT], log);
  await codexStream(['mcp', 'add', PLAYWRIGHT, '--', ...playwrightCommand(browser)], log);
  // Downloaded now, so the first time Codex uses it does not wait for that.
  log('Downloading Playwright…');
  try {
    const [file, ...args] = isWin ? ['cmd', '/c', 'npx', '-y', PLAYWRIGHT_PKG, '--version'] : ['npx', '-y', PLAYWRIGHT_PKG, '--version'];
    await stream(file, args, log);
  } catch {
    log('Playwright is downloaded the first time Codex uses it.');
  }
  log(`Playwright is set up for Codex, with ${browser === 'chrome' ? 'Google Chrome' : 'Microsoft Edge'}. Codex instances started from now on can use it.`);
}

export async function removePlaywright(log: (l: string) => void) {
  if (await playwrightInCodex()) await codexStream(['mcp', 'remove', PLAYWRIGHT], log);
  log('Playwright is removed from Codex. Codex instances started from now on have no browser tools.');
}
