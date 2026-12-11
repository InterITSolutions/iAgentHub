import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
import type { AgentKind, IMonitoringConnection, IMonitoringLogItem, IMonitoringState } from '../shared/types';

/**
 * iMonitoring: the user's monitoring service, reached with an API key of one tenant (iMonitoring → Settings → API access).
 * Agents read devices, sensors, alarms and history through iAgentHub and never see the key. Only GET requests go out,
 * so a key that may also write (changes:write) is still only read with here.
 */

const ALL_AGENTS: AgentKind[] = ['claude', 'codex'];
const AGENT_NAME: Record<AgentKind, string> = { claude: 'Claude Code', codex: 'Codex' };
const TIMEOUT_MS = 30_000;
/** The most an agent gets back from one request; the rest is cut off with a note. */
const MAX_ANSWER = 1_000_000;
const LOG_KEEP = 200;

type Saved = {
  connections?: {
    id: string;
    name: string;
    url: string;
    /** The key, sealed with the system's key store (DPAPI on Windows, the Keychain on macOS). */
    key: string;
    keyHint: string;
    agents: AgentKind[];
    tenant?: { id: string; name?: string | null; slug?: string | null };
    addedAt: number;
  }[];
};

type Conn = NonNullable<Saved['connections']>[number];

export type MonitoringReply = { status: number; text: string };

/** The address of iMonitoring: only its origin, whatever page of it was pasted. HTTPS, or plain HTTP on this computer. */
export function cleanUrl(raw: string): string {
  let s = String(raw ?? '').trim();
  if (!s) throw new Error('Enter the address of your iMonitoring, for example https://monitoring.example.com.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'https://' + s;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new Error('That is not a web address. It looks like https://monitoring.example.com.');
  }
  const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('Use an https:// address, so the key is never sent in the clear.');
  if (u.username || u.password) throw new Error('Leave the user name and password out of the address.');
  return u.origin;
}

/** A tenant key: one line, no spaces; iMonitoring's own keys start with imn_. */
export function cleanKey(raw: string): string {
  const k = String(raw ?? '').trim();
  if (k.length < 24 || k.length > 512 || /[\s"'<>\\]/.test(k)) throw new Error('That does not look like an iMonitoring API key. It starts with imn_ and comes from iMonitoring → Settings → API access.');
  return k;
}

/** What an agent may ask for: GET /v1/<path> with plain path parts and a short query. */
export function cleanPath(route: string, query: string): string | null {
  const rest = route.replace(/^\/imon/, '');
  if (!/^\/v1(\/[A-Za-z0-9._:~-]{1,128}){1,4}$/.test(rest)) return null;
  if (rest.split('/').some((p) => p === '.' || p === '..')) return null;
  if (query.length > 2000) return null;
  return '/api' + rest + (query ? (query.startsWith('?') ? query : '?' + query) : '');
}

function hintOf(key: string): string {
  return key.length > 14 ? key.slice(0, 11) + '…' + key.slice(-3) : key.slice(0, 4) + '…';
}

function cleanAgents(a: unknown): AgentKind[] {
  return Array.isArray(a) ? ALL_AGENTS.filter((x) => a.includes(x)) : [...ALL_AGENTS];
}

function short(s: string, n = 300): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

/** iMonitoring answers errors as {"error": "..."}; anything else is shown as it came, shortened. */
function errorOf(body: string): string {
  try {
    const j = JSON.parse(body) as { error?: unknown; message?: unknown };
    const m = j.error ?? j.message;
    if (typeof m === 'string' && m.trim()) return short(m, 200);
  } catch {
    /* not JSON */
  }
  return /<html|<!doctype/i.test(body) ? 'a web page instead of an API answer' : short(body, 200) || 'no details';
}

export class IMonitoringManager extends EventEmitter {
  private saved: Saved = {};
  private log: IMonitoringLogItem[] = [];
  private checks = new Map<string, { at: number; error?: string }>();
  private logFile: string;

  constructor(private file: string) {
    super();
    this.logFile = file.replace(/\.json$/i, '') + '-log.jsonl';
    try {
      this.saved = JSON.parse(fs.readFileSync(file, 'utf8')) as Saved;
      if (!Array.isArray(this.saved.connections)) this.saved.connections = [];
      for (const c of this.saved.connections) c.agents = cleanAgents(c.agents);
    } catch {
      this.saved = { connections: [] };
    }
    try {
      this.log = fs
        .readFileSync(this.logFile, 'utf8')
        .trim()
        .split('\n')
        .slice(-LOG_KEEP)
        .map((l) => JSON.parse(l) as IMonitoringLogItem)
        .reverse();
    } catch {
      this.log = [];
    }
  }

  /** The files agents must never read or change. */
  protectedFiles(): string[] {
    return [this.file, this.logFile];
  }

  private get list(): Conn[] {
    return (this.saved.connections ??= []);
  }

  state(): IMonitoringState {
    return {
      secure: safeStorage.isEncryptionAvailable(),
      connections: this.list.map(
        (c): IMonitoringConnection => ({
          id: c.id,
          name: c.name,
          url: c.url,
          keyHint: c.keyHint,
          agents: c.agents,
          tenant: c.tenant,
          checkedAt: this.checks.get(c.id)?.at,
          error: this.checks.get(c.id)?.error,
        }),
      ),
      log: this.log.slice(0, 50),
    };
  }

  /** Whether this agent may read at least one tenant; only then is it told about iMonitoring at all. */
  usable(agent: AgentKind): boolean {
    return this.list.some((c) => c.agents.includes(agent));
  }

  private save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.saved, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch (e) {
      console.error('[imonitoring] save failed', e);
    }
    this.changed();
  }

  private changed() {
    this.emit('changed', this.state());
  }

  private keyOf(c: Conn): string | undefined {
    try {
      return safeStorage.decryptString(Buffer.from(c.key, 'base64'));
    } catch {
      return undefined;
    }
  }

  private addLog(item: Omit<IMonitoringLogItem, 'at'>) {
    const full: IMonitoringLogItem = { at: Date.now(), ...item };
    this.log.unshift(full);
    this.log.length = Math.min(this.log.length, LOG_KEEP);
    try {
      fs.appendFileSync(this.logFile, JSON.stringify(full) + '\n', 'utf8');
      // Keep the file short: rewrite it now and then with the newest lines.
      if (fs.statSync(this.logFile).size > 400_000)
        fs.writeFileSync(this.logFile, this.log.slice().reverse().map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
    } catch {
      /* the log must never stop a request */
    }
    this.changed();
  }

  /** One GET to iMonitoring with the key; the key goes only in the Authorization header, and redirects are not followed. */
  private async fetchWith(url: string, key: string, apiPath: string): Promise<{ status: number; body: string; type: string }> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const r = await fetch(url + apiPath, {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json, text/plain;q=0.8', 'User-Agent': 'iAgentHub' },
        redirect: 'manual',
        signal: ctl.signal,
      });
      const body = await r.text();
      return { status: r.status, body, type: r.headers.get('content-type') ?? '' };
    } catch (e) {
      const err = e as Error & { cause?: { code?: string; message?: string } };
      const why = err.name === 'AbortError' ? `no answer in ${TIMEOUT_MS / 1000} seconds` : (err.cause?.code ?? err.cause?.message ?? err.message);
      throw new Error(`iMonitoring at ${new URL(url).host} could not be reached: ${why}.`);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Reads the tenant behind a key; throws with a plain reason when the key or the address is wrong. */
  private async tenantOf(url: string, key: string): Promise<{ id: string; name?: string | null; slug?: string | null }> {
    const r = await this.fetchWith(url, key, '/api/v1/status');
    if (r.status >= 300 && r.status < 400) throw new Error(`${new URL(url).host} sends the request elsewhere (${r.status}). Enter the address iMonitoring itself runs on.`);
    if (r.status === 401) throw new Error(`iMonitoring refused the key: ${errorOf(r.body)}.`);
    if (r.status === 403) throw new Error(`The key may not read the status (${errorOf(r.body)}). Give it read access in iMonitoring → Settings → API access.`);
    if (r.status === 404) throw new Error(`There is no iMonitoring API at ${new URL(url).host}. Check the address.`);
    if (r.status === 423) throw new Error(`iMonitoring says the tenant is expired or blocked: ${errorOf(r.body)}.`);
    if (r.status !== 200) throw new Error(`iMonitoring answered ${r.status}: ${errorOf(r.body)}.`);
    let j: { tenant?: { id?: unknown; name?: unknown; slug?: unknown } };
    try {
      j = JSON.parse(r.body);
    } catch {
      throw new Error(`${new URL(url).host} did not answer like iMonitoring. Check the address.`);
    }
    const t = j.tenant;
    if (!t || typeof t.id !== 'string' || !t.id) throw new Error(`${new URL(url).host} did not say which tenant the key is for. Check the address.`);
    return { id: t.id, name: typeof t.name === 'string' ? t.name : null, slug: typeof t.slug === 'string' ? t.slug : null };
  }

  /** A name that tells tenants apart: the tenant's own name, or the address. */
  private nameFor(url: string, t: { id: string; name?: string | null; slug?: string | null }, except?: string): string {
    const base = short(t.name || t.slug || new URL(url).host, 60);
    const taken = (n: string) => this.list.some((c) => c.id !== except && c.name.toLowerCase() === n.toLowerCase());
    if (!taken(base)) return base;
    const withSlug = t.slug ? `${base} (${t.slug})` : `${base} (${new URL(url).host})`;
    if (!taken(withSlug)) return withSlug;
    for (let i = 2; ; i++) if (!taken(`${base} ${i}`)) return `${base} ${i}`;
  }

  /**
   * Adds a tenant, or gives a tenant that is already here its new key. The key is checked against iMonitoring first
   * and is saved only sealed; without the system's key store it is not saved at all.
   */
  async add(input: { url: string; key: string; agents?: AgentKind[] }): Promise<IMonitoringState> {
    const url = cleanUrl(input.url);
    const key = cleanKey(input.key);
    if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer can not keep the key safely (no system key store), so it is not saved.');
    const tenant = await this.tenantOf(url, key);
    const sealed = safeStorage.encryptString(key).toString('base64');
    const same = this.list.find((c) => c.url === url && c.tenant?.id === tenant.id);
    if (same) {
      same.key = sealed;
      same.keyHint = hintOf(key);
      same.tenant = tenant;
      if (input.agents) same.agents = cleanAgents(input.agents);
      this.checks.set(same.id, { at: Date.now() });
    } else {
      const id = randomUUID();
      this.list.push({ id, name: this.nameFor(url, tenant), url, key: sealed, keyHint: hintOf(key), agents: input.agents ? cleanAgents(input.agents) : [...ALL_AGENTS], tenant, addedAt: Date.now() });
      this.checks.set(id, { at: Date.now() });
    }
    this.save();
    return this.state();
  }

  remove(id: string): IMonitoringState {
    const before = this.list.length;
    this.saved.connections = this.list.filter((c) => c.id !== id);
    this.checks.delete(id);
    if (this.list.length !== before) this.save();
    return this.state();
  }

  setAgents(id: string, agents: AgentKind[]): IMonitoringState {
    const c = this.list.find((x) => x.id === id);
    if (!c) throw new Error('That tenant is no longer here.');
    c.agents = cleanAgents(agents);
    this.save();
    return this.state();
  }

  rename(id: string, name: string): IMonitoringState {
    const c = this.list.find((x) => x.id === id);
    if (!c) throw new Error('That tenant is no longer here.');
    const n = short(String(name ?? ''), 60);
    if (!n) throw new Error('Enter a name.');
    if (this.list.some((x) => x.id !== id && x.name.toLowerCase() === n.toLowerCase())) throw new Error('Another tenant already has that name.');
    c.name = n;
    this.save();
    return this.state();
  }

  /** Checks the key again: still valid, still the same tenant. */
  async test(id: string): Promise<IMonitoringState> {
    const c = this.list.find((x) => x.id === id);
    if (!c) throw new Error('That tenant is no longer here.');
    const key = this.keyOf(c);
    try {
      if (!key) throw new Error('The saved key can not be opened on this computer. Enter it again.');
      const t = await this.tenantOf(c.url, key);
      if (c.tenant?.id && t.id !== c.tenant.id) throw new Error('The key now belongs to another tenant. Enter the key again.');
      c.tenant = t;
      this.checks.set(id, { at: Date.now() });
      this.save();
    } catch (e) {
      this.checks.set(id, { at: Date.now(), error: (e as Error).message });
      this.changed();
    }
    return this.state();
  }

  /** The tenants this agent may read, and how to ask. */
  private index(agent: AgentKind): string {
    const mine = this.list.filter((c) => c.agents.includes(agent));
    const lines = mine.map((c) => {
      const t = c.tenant;
      const err = this.checks.get(c.id)?.error;
      return `- ${c.name}${t?.slug ? ` (tenant ${t.slug})` : ''}, ${new URL(c.url).host}${err ? ` (last check failed: ${err})` : ''}`;
    });
    return [
      'iMonitoring, read-only, through iAgentHub. You never see the key.',
      '',
      `Tenants you can read (${mine.length}):`,
      ...lines,
      mine.length > 1 ? 'Send the header X-Tenant: <name> with each request.' : 'You do not need the X-Tenant header; there is one tenant.',
      '',
      'GET these paths under http://127.0.0.1:47821/imon with the same headers as this request:',
      '/v1/status: devices, services and open alarms, counted',
      '/v1/alarms?status=active|open|acknowledged|resolved|all&limit=1..200: alarms, newest first, with device and sensor',
      '/v1/devices: every device with its status, address and main metrics',
      '/v1/services: business services and their health',
      'Newer iMonitoring also answers: /v1/devices/<id>, /v1/devices/<id>/sensors, /v1/sensors/<id>/history?from=<ISO time>&to=<ISO time>,',
      '/v1/alarms/<id>, /v1/events?since=<ISO time>, and since= and device_id= on /v1/alarms. A 404 means this iMonitoring does not have that yet.',
      '',
      'To look into a machine behind an alarm, find it among the servers you may ask for (by name or address) and ask for it as usual; the user approves it.',
      'Tell the user what you found and what you suggest. Change nothing on a machine unless the user asks you to.',
    ].join('\n');
  }

  /** An agent's request: /imon lists the tenants, /imon/v1/... reads from one. */
  async handle(call: { route: string; query: string; tenant: string; agent: AgentKind; instance: string }): Promise<MonitoringReply> {
    const mine = this.list.filter((c) => c.agents.includes(call.agent));
    if (!mine.length)
      return {
        status: 403,
        text: this.list.length
          ? `iMonitoring is not allowed for ${AGENT_NAME[call.agent]}. The user can allow it in iAgentHub → Settings → iMonitoring.`
          : 'iMonitoring is not connected. The user can connect it in iAgentHub → Settings → iMonitoring with an API key of their tenant.',
      };
    if (call.route === '/imon' || call.route === '/imon/') return { status: 200, text: this.index(call.agent) + '\n' };
    const apiPath = cleanPath(call.route, call.query);
    if (!apiPath) return { status: 400, text: 'Ask for a path like /imon/v1/alarms?status=active. GET /imon lists the paths.' };
    let c: Conn | undefined;
    if (call.tenant) {
      const t = call.tenant.toLowerCase();
      c = mine.find((x) => x.name.toLowerCase() === t) ?? mine.find((x) => x.tenant?.slug?.toLowerCase() === t || x.tenant?.id === call.tenant);
      if (!c) return { status: 404, text: `No tenant "${short(call.tenant, 60)}" for ${AGENT_NAME[call.agent]}. These are: ${mine.map((x) => x.name).join(', ')}.` };
    } else if (mine.length === 1) c = mine[0];
    else return { status: 400, text: `There is more than one tenant. Send the header X-Tenant with one of: ${mine.map((x) => x.name).join(', ')}.` };

    const key = this.keyOf(c);
    if (!key) return { status: 503, text: `The key of "${c.name}" can not be opened on this computer. The user can enter it again in iAgentHub → Settings → iMonitoring.` };
    const shown = apiPath.replace(/^\/api/, '');
    const started = Date.now();
    let r: { status: number; body: string; type: string };
    try {
      r = await this.fetchWith(c.url, key, apiPath);
    } catch (e) {
      this.addLog({ instance: call.instance, tenant: c.name, path: shown, status: 0, ms: Date.now() - started });
      return { status: 502, text: (e as Error).message };
    }
    this.addLog({ instance: call.instance, tenant: c.name, path: shown, status: r.status, ms: Date.now() - started });
    if (r.status === 200) {
      const cut = r.body.length > MAX_ANSWER;
      return { status: 200, text: cut ? r.body.slice(0, MAX_ANSWER) + `\n\n[iAgentHub: cut off after ${MAX_ANSWER} characters; ask for less, for example with limit= or a shorter time.]` : r.body };
    }
    const why = errorOf(r.body);
    if (r.status >= 300 && r.status < 400) return { status: 502, text: `iMonitoring sent the request elsewhere (${r.status}); iAgentHub does not follow it with the key. Tell the user to check the address in Settings → iMonitoring.` };
    if (r.status === 401) {
      this.checks.set(c.id, { at: Date.now(), error: `The key was refused: ${why}` });
      this.changed();
      return { status: 401, text: `iMonitoring refused the key of "${c.name}": ${why}. Tell the user; they can enter a new key in iAgentHub → Settings → iMonitoring.` };
    }
    if (r.status === 403) return { status: 403, text: `The key of "${c.name}" may not read ${shown}: ${why}. The user can give it more read rights in iMonitoring → Settings → API access.` };
    if (r.status === 404) return { status: 404, text: `iMonitoring has no ${shown.split('?')[0]} (${why}). It may not have this yet, or the id is wrong. GET /imon lists the paths.` };
    if (r.status === 423) return { status: 423, text: `iMonitoring says the tenant "${c.name}" is expired or blocked: ${why}.` };
    if (r.status === 429) return { status: 429, text: `iMonitoring asks to slow down (${why}). Wait a minute, then ask for less.` };
    return { status: r.status >= 400 && r.status < 600 ? r.status : 502, text: `iMonitoring answered ${r.status}: ${why}.` };
  }
}
