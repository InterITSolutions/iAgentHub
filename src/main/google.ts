import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentKind, GoogleKey, GoogleState, MailSignature } from '../shared/types';
import { addCodexServer, codexGoogleStatus, codexLoginServer, codexLogoutServer, codexRemoveServer } from './googleCodex';

/** Google's own MCP servers. Claude Code connects to them; iAgentHub only adds them and starts the sign-in. */
export const GOOGLE_SERVICES: { key: GoogleKey; label: string; url: string; what: string }[] = [
  { key: 'gmail', label: 'Gmail', url: 'https://gmailmcp.googleapis.com/mcp/v1', what: 'Read, search, draft, reply and send mail' },
  { key: 'calendar', label: 'Calendar', url: 'https://calendarmcp.googleapis.com/mcp/v1', what: 'See, create and change events' },
  { key: 'drive', label: 'Drive', url: 'https://drivemcp.googleapis.com/mcp/v1', what: 'Find and read files' },
  { key: 'docs', label: 'Docs', url: 'https://docsmcp.googleapis.com/mcp/v1', what: 'Read and write documents' },
  { key: 'sheets', label: 'Sheets', url: 'https://sheetsmcp.googleapis.com/mcp/v1', what: 'Read and write spreadsheets' },
];

/** Fixed port for the sign-in answer from Google; it has to be registered in the Google client. */
export const CALLBACK_PORT = 47823;
export const REDIRECT_URIS = [`http://localhost:${CALLBACK_PORT}/callback`, `http://127.0.0.1:${CALLBACK_PORT}/callback`];
export const SETUP_URL = 'https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=web&isAgent=true';

const serverName = (k: GoogleKey) => `google-${k}`;

/** Environment for the claude command, without the variables of a Claude session the app may run inside. */
function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1', ...extra };
  for (const k of Object.keys(e)) if (k === 'CLAUDECODE' || /^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION|PARENT|CHILD)/.test(k)) delete e[k];
  return e;
}

export function claude(args: string[], opts: { timeout?: number; extraEnv?: Record<string, string>; log?: (l: string) => void } = {}): Promise<{ code: number; out: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn('claude', args, { windowsHide: true, env: env(opts.extraEnv) });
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
      reject(new Error(`Claude Code could not be started: ${e.message}`));
    });
    p.on('close', (code) => {
      clearTimeout(t);
      resolve({ code: code ?? 1, out });
    });
  });
}

type Status = GoogleState['services'][number]['status'];

export function parseStatus(s: string): Status {
  if (/connected/i.test(s) && !/not connected|disconnected/i.test(s)) return 'connected';
  if (/auth/i.test(s)) return 'needs-login';
  if (/fail|error|✗/i.test(s)) return 'failed';
  return 'unknown';
}

export class GoogleManager {
  readonly signatureFile: string;
  private stateFile: string;
  /** When each server was signed in from here. Claude Code reports "Connected" even before a sign-in, so this is what tells. */
  private signed: Record<string, number> = {};
  private last: { services: GoogleState['services']; connectors: GoogleState['connectors']; error?: string } | null = null;
  private lastCodex: GoogleState['codex'] | null = null;

  constructor(dir: string) {
    this.signatureFile = path.join(dir, 'mail-signature.json');
    this.stateFile = path.join(dir, 'google.json');
    try {
      this.signed = (JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) as { signed?: Record<string, number> }).signed ?? {};
    } catch {
      this.signed = {};
    }
  }

  private markSigned(name: string, on: boolean) {
    if (on) this.signed[name] = Date.now();
    else delete this.signed[name];
    try {
      fs.writeFileSync(this.stateFile, JSON.stringify({ signed: this.signed }, null, 2), 'utf8');
    } catch {
      /* only the label suffers */
    }
  }

  /** The signature setting. Without one saved, Gmail's own signature is used. */
  signature(): MailSignature {
    try {
      const s = JSON.parse(fs.readFileSync(this.signatureFile, 'utf8')) as Partial<MailSignature>;
      const mode = s.mode === 'custom' || s.mode === 'none' ? s.mode : 'gmail';
      return { mode, html: String(s.html ?? ''), text: String(s.text ?? ''), format: s.format === 'text' ? 'text' : 'html' };
    } catch {
      return { mode: 'gmail', html: '', text: '', format: 'html' };
    }
  }

  setSignature(sig: MailSignature): GoogleState {
    const clean: MailSignature = {
      mode: sig.mode === 'custom' || sig.mode === 'none' ? sig.mode : 'gmail',
      html: String(sig.html ?? '').slice(0, 200_000),
      text: String(sig.text ?? '').replace(/\r\n/g, '\n').slice(0, 4000),
      format: sig.format === 'text' ? 'text' : 'html',
    };
    fs.writeFileSync(this.signatureFile, JSON.stringify(clean, null, 2), 'utf8');
    return this.state();
  }

  state(): GoogleState {
    return {
      services: this.last?.services ?? GOOGLE_SERVICES.map((s) => ({ key: s.key, label: s.label, what: s.what, name: serverName(s.key), status: 'unknown' as Status })),
      connectors: this.last?.connectors ?? [],
      checked: !!this.last,
      error: this.last?.error,
      signature: this.signature(),
      signatureFile: this.signatureFile,
      redirectUris: REDIRECT_URIS,
      setupUrl: SETUP_URL,
      codex: this.lastCodex ?? { available: true, checked: false, services: this.blank() },
    };
  }

  private blank(): GoogleState['services'] {
    return GOOGLE_SERVICES.map((s) => ({ key: s.key, label: s.label, what: s.what, name: serverName(s.key), status: 'unknown' as Status }));
  }

  /** Asks Codex which Google servers it has and whether each one is signed in. */
  private async refreshCodex() {
    const r = await codexGoogleStatus(GOOGLE_SERVICES.map((s) => serverName(s.key)));
    this.lastCodex = {
      available: r.available,
      checked: true,
      error: r.error,
      services: this.blank().map((s) => ({ ...s, status: r.status.get(s.name) ?? (r.available ? 'unknown' : 'missing') })),
    };
  }

  /** Asks Claude Code which servers it has and whether each one is signed in. */
  async refresh(): Promise<GoogleState> {
    let lines: string[] = [];
    let error: string | undefined;
    try {
      const r = await claude(['mcp', 'list'], { timeout: 90_000 });
      lines = r.out.split(/\r?\n/).map((l) => l.trim());
    } catch (e) {
      error = (e as Error).message;
    }
    const byName = new Map<string, string>();
    for (const l of lines) {
      const i = l.indexOf(': ');
      const j = l.lastIndexOf(' - ');
      if (i > 0 && j > i) byName.set(l.slice(0, i), l.slice(j + 3));
    }
    const services = GOOGLE_SERVICES.map((s) => {
      const name = serverName(s.key);
      const st = byName.get(name);
      let status: Status = 'missing';
      if (st !== undefined) {
        const p = parseStatus(st);
        status = p === 'failed' ? 'failed' : p === 'needs-login' || !this.signed[name] ? 'needs-login' : 'connected';
      } else if (this.signed[name]) this.markSigned(name, false);
      return { key: s.key, label: s.label, what: s.what, name, status, detail: st };
    });
    // Google connectors that come from the Claude account (claude.ai), e.g. "claude.ai Google Drive".
    const connectors = [...byName.entries()]
      .filter(([n]) => /^claude\.ai /i.test(n) && /google|gmail|calendar|drive/i.test(n))
      .map(([name, st]) => ({ name, status: parseStatus(st), detail: st }));
    this.last = { services, connectors, error };
    await this.refreshCodex();
    return this.state();
  }

  /** Adds the chosen Google servers to Claude Code for every project, with the user's own Google client. */
  async connect(clientId: string, clientSecret: string, keys: GoogleKey[], log: (l: string) => void, agents: AgentKind[] = ['claude']): Promise<GoogleState> {
    const id = String(clientId ?? '').trim();
    const secret = String(clientSecret ?? '').trim();
    if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(id)) throw new Error('The Client ID should end in .apps.googleusercontent.com.');
    if (!secret) throw new Error('Paste the Client secret too.');
    const chosen = GOOGLE_SERVICES.filter((s) => keys.includes(s.key));
    if (!chosen.length) throw new Error('Choose at least one Google service.');
    if (!agents.length) throw new Error('Choose Claude Code, Codex or both.');
    if (agents.includes('codex')) {
      for (const s of chosen) {
        log(`Adding ${s.label} to Codex…`);
        addCodexServer(serverName(s.key), s.url, id, secret, REDIRECT_URIS[1]);
      }
      if (!agents.includes('claude')) {
        log('Added. Now sign in to each one.');
        return this.refresh();
      }
    }
    for (const s of chosen) {
      const name = serverName(s.key);
      await claude(['mcp', 'remove', '-s', 'user', name]).catch(() => undefined);
      this.markSigned(name, false);
      log(`Adding ${s.label}…`);
      // The secret goes to Claude Code through the environment; iAgentHub does not keep it.
      const r = await claude(['mcp', 'add', '--transport', 'http', '-s', 'user', '--client-id', id, '--client-secret', '--callback-port', String(CALLBACK_PORT), name, s.url], {
        extraEnv: { MCP_CLIENT_SECRET: secret },
        log,
      });
      if (r.code !== 0) throw new Error(`Could not add ${s.label}: ${r.out.trim() || 'code ' + r.code}`);
    }
    log('Added. Now sign in to each one.');
    return this.refresh();
  }

  /** Opens Google's sign-in in the browser and waits until it is done. */
  async login(name: string, log: (l: string) => void, agent: AgentKind = 'claude'): Promise<GoogleState> {
    if (agent === 'codex') {
      await codexLoginServer(name, log);
      return this.refresh();
    }
    log(`Signing in to ${name}. Your browser opens; choose your Google account and allow access.`);
    const r = await claude(['mcp', 'login', name], { timeout: 5 * 60_000, log });
    if (r.code !== 0) throw new Error(`The sign-in did not finish: ${r.out.trim().split('\n').slice(-3).join(' ') || 'code ' + r.code}`);
    this.markSigned(name, true);
    log('Signed in.');
    return this.refresh();
  }

  async logout(name: string, agent: AgentKind = 'claude'): Promise<GoogleState> {
    if (agent === 'codex') {
      await codexLogoutServer(name);
      return this.refresh();
    }
    await claude(['mcp', 'logout', name]);
    this.markSigned(name, false);
    return this.refresh();
  }

  async remove(key: GoogleKey, agent: AgentKind = 'claude'): Promise<GoogleState> {
    const name = serverName(key);
    if (agent === 'codex') {
      await codexRemoveServer(name);
      return this.refresh();
    }
    await claude(['mcp', 'logout', name]).catch(() => undefined);
    this.markSigned(name, false);
    const r = await claude(['mcp', 'remove', '-s', 'user', name]);
    if (r.code !== 0 && !/not found|no mcp server/i.test(r.out)) throw new Error(r.out.trim());
    return this.refresh();
  }
}

/** Mail goes out only after the user confirms it in Claude Code. */
export function isMailSend(toolName: string): boolean {
  return /^mcp__.*gmail.*__(send|reply|forward)/i.test(toolName);
}

function escapeHtml(t: string): string {
  return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function textToHtml(t: string): string {
  return escapeHtml(t)
    .split(/\r?\n/)
    .join('<br>');
}

/**
 * Puts the user's signature on every email Claude writes, so it never depends on Claude remembering:
 * Gmail's own signature (includeSignature), the one saved in the app, or none.
 * Returns the changed tool input, or null when the tool is not one that writes an email.
 */
export function mailWithSignature(toolName: string, input: Record<string, unknown>, sig: MailSignature): Record<string, unknown> | null {
  const m = /^mcp__.*gmail.*__(send_message|reply|create_draft)$/i.exec(toolName);
  if (!m || input.draftId) return null;
  if (sig.mode === 'gmail') return { ...input, includeSignature: true };
  if (sig.mode === 'none') return { ...input, includeSignature: false };
  const body = typeof input.body === 'string' ? input.body : '';
  const htmlIn = typeof input.htmlBody === 'string' && input.htmlBody.trim() ? input.htmlBody : body ? textToHtml(body) : '';
  const sigText = sig.text.trim();
  const sigHtml = sig.format === 'html' && sig.html.trim() ? sig.html : textToHtml(sigText);
  const out: Record<string, unknown> = { ...input, includeSignature: false, htmlBody: `${htmlIn}<br><br>${sigHtml}` };
  if (body || sigText) out.body = `${body}${body ? '\n\n' : ''}${sigText}`;
  return out;
}
