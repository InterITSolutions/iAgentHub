import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { GoogleState } from '../shared/types';
import { CODEX_HOME } from './codex';
import { codexCommand } from './setup';

/**
 * Google for Codex: the same Google MCP servers and the same Google client as for Claude Code,
 * added to Codex's own list of servers. Done only when the user presses the button for Codex.
 */

type Status = GoogleState['services'][number]['status'];

function run(args: string[], opts: { timeout?: number; log?: (l: string) => void } = {}): Promise<{ code: number; out: string }> {
  const c = codexCommand();
  if (!c) return Promise.reject(new Error('Codex is not installed. Settings → Claude and Codex installs it.'));
  return new Promise((resolve, reject) => {
    const p = spawn(c.file, args, { windowsHide: true, shell: c.shell, env: { ...process.env, NO_COLOR: '1' } });
    let out = '';
    const on = (b: Buffer) => {
      const t = b.toString('utf8');
      out += t;
      if (opts.log)
        t.split(/\r?\n/)
          .map((l) => l.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').trim())
          .filter(Boolean)
          .forEach(opts.log);
    };
    p.stdout.on('data', on);
    p.stderr.on('data', on);
    p.stdin.end();
    const t = setTimeout(() => {
      p.kill();
      reject(new Error('It took too long and was stopped.'));
    }, opts.timeout ?? 60_000);
    p.on('error', (e) => {
      clearTimeout(t);
      reject(new Error(`Codex could not be started: ${e.message}`));
    });
    p.on('close', (code) => {
      clearTimeout(t);
      resolve({ code: code ?? 1, out });
    });
  });
}

const configFile = () => path.join(CODEX_HOME, 'config.toml');

/** TOML basic string. */
const q = (s: string) => JSON.stringify(s);

/** Removes the tables of one MCP server (`[mcp_servers.name]` and `[mcp_servers.name.*]`) from config text. */
function withoutServer(text: string, name: string): string {
  const head = new RegExp(String.raw`^\s*\[\s*mcp_servers\.(?:"${name}"|${name})(?:\.[^\]]*)?\s*\]\s*$`);
  const anyHead = /^\s*\[/;
  const out: string[] = [];
  let skipping = false;
  for (const line of text.split(/\r?\n/)) {
    if (anyHead.test(line)) skipping = head.test(line);
    if (!skipping) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

/**
 * Adds (or replaces) a Google server in Codex's config, with the user's Google client and the same
 * sign-in return address as for Claude Code. A copy of the config is kept the first time.
 */
export function addCodexServer(name: string, url: string, clientId: string, secret: string, callbackUrl: string) {
  const f = configFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  let text = '';
  try {
    text = fs.readFileSync(f, 'utf8');
  } catch {
    /* no config yet */
  }
  const backup = f + '.before-iagenthub';
  if (text && !fs.existsSync(backup)) fs.writeFileSync(backup, text, 'utf8');
  const block = [`[mcp_servers.${name}]`, `url = ${q(url)}`, '', `[mcp_servers.${name}.oauth]`, `client_id = ${q(clientId)}`, `client_secret = ${q(secret)}`, `callback_url = ${q(callbackUrl)}`, ''].join('\n');
  const rest = withoutServer(text, name).replace(/\s+$/, '');
  fs.writeFileSync(f, (rest ? rest + '\n\n' : '') + block, 'utf8');
}

interface ListedServer {
  name: string;
  enabled?: boolean;
  auth_status?: string;
}

/** Status of each Google server in Codex, from Codex itself. */
export async function codexGoogleStatus(names: string[]): Promise<{ status: Map<string, Status>; error?: string; available: boolean }> {
  const status = new Map<string, Status>();
  if (!codexCommand()) return { status, available: false };
  try {
    const r = await run(['mcp', 'list', '--json'], { timeout: 60_000 });
    const json = r.out.slice(r.out.indexOf('['), r.out.lastIndexOf(']') + 1);
    const list = JSON.parse(json || '[]') as ListedServer[];
    for (const n of names) {
      const s = list.find((x) => x.name === n);
      if (!s) status.set(n, 'missing');
      else if (s.enabled === false) status.set(n, 'failed');
      else if (s.auth_status === 'o_auth' || s.auth_status === 'bearer_token') status.set(n, 'connected');
      else if (s.auth_status === 'not_logged_in') status.set(n, 'needs-login');
      else status.set(n, 'unknown');
    }
    return { status, available: true };
  } catch (e) {
    return { status, available: true, error: (e as Error).message };
  }
}

export async function codexLoginServer(name: string, log: (l: string) => void) {
  log(`Signing in to ${name} for Codex. Your browser opens; choose your Google account and allow access.`);
  const r = await run(['mcp', 'login', name], { timeout: 5 * 60_000, log });
  if (r.code !== 0) throw new Error(`The sign-in did not finish: ${r.out.trim().split('\n').slice(-3).join(' ') || 'code ' + r.code}`);
  log('Signed in.');
}

export async function codexLogoutServer(name: string) {
  await run(['mcp', 'logout', name]);
}

export async function codexRemoveServer(name: string) {
  await run(['mcp', 'logout', name]).catch(() => undefined);
  const r = await run(['mcp', 'remove', name]);
  if (r.code !== 0 && !/not found|no mcp server|does not exist/i.test(r.out)) throw new Error(r.out.trim());
}
