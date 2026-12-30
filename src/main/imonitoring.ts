import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { safeStorage } from './keystore';
import { AGENT_KINDS, AGENT_NAME, asAgent } from '../shared/agents';
import type { AgentKind, IMonitoringConnection, IMonitoringLogItem, IMonitoringState, IMonitoringWatch } from '../shared/types';

/**
 * iMonitoring: the user's monitoring service, reached with an API key of one tenant (iMonitoring → Settings → API access).
 * Agents read devices, sensors, alarms and history through iAgentHub and never see the key. Changes (pause and resume,
 * run a check, acknowledge an alarm, add a device or a sensor) go out only for a tenant where the user turned them on,
 * only the few kinds listed in cleanChange, and each one only after the user allowed it.
 */

const ALL_AGENTS = AGENT_KINDS;
const TIMEOUT_MS = 30_000;
/** The most an agent gets back from one request; the rest is cut off with a note. */
const MAX_ANSWER = 1_000_000;
/** How old the answer to "can security be read" may be before an agent's look at the list checks it again. */
const SECURITY_RECHECK_MS = 15 * 60_000;
/** iMonitoring's answer when Security Posture is off for the tenant (its plan or its setting). */
const NOT_ENABLED = /not enabled/i;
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
    /** Agents may ask for changes in this tenant; each one is shown to the user first. */
    changes?: boolean;
    watch?: IMonitoringWatch;
  }[];
  /** Problems already handed to a chat, per tenant, so each is looked into once. */
  seen?: Record<string, string[]>;
};

/** New problems iMonitoring shows, for a chat to look into. */
export type IMonitoringProblems = { connectionId: string; tenant: string; watch: IMonitoringWatch; lines: string[] };

/** The list in an iMonitoring answer, whatever it is called there. */
function itemsOf(body: string): Record<string, unknown>[] {
  let j: unknown;
  try {
    j = JSON.parse(body);
  } catch {
    return [];
  }
  if (Array.isArray(j)) return j.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  if (j && typeof j === 'object') {
    for (const k of ['data', 'devices', 'alarms', 'items', 'results']) {
      const v = (j as Record<string, unknown>)[k];
      if (Array.isArray(v)) return v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
    }
  }
  return [];
}
const pick = (o: Record<string, unknown>, ...keys: string[]): string => {
  for (const k of keys) {
    const v = k.includes('.') ? k.split('.').reduce<unknown>((a, p) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[p] : undefined), o) : o[k];
    if (v !== undefined && v !== null && v !== '') return String(v);
  }
  return '';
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

/** A change an agent asks for, as the user is shown it before anything goes to iMonitoring. */
export type MonitoringChangeAsk = {
  id: string;
  hubId: string;
  agent: AgentKind;
  instance: string;
  tenant: string;
  /** One line, in plain words: what happens to what. */
  what: string;
  /** The body as it goes out. */
  body: string;
  /** Whether "30 min" may be offered: for pausing, resuming, checks and alarms, never for adding things. */
  timed: boolean;
};
export type MonitoringChoice = 'once' | '30m' | 'deny';
/** A question out to the user; 'missing' when what it is about is not in the tenant, so nothing was asked. */
type Asking = { at: number; askId: string; done: Promise<MonitoringChoice | 'missing'>; choice?: MonitoringChoice | 'missing' };

export type CleanChange = {
  apiPath: string;
  body: string;
  timed: boolean;
  /** What it is done to, looked up for its name before the user is asked. */
  target?: { kind: 'sensor' | 'device' | 'alarm'; id: string };
  what: (name: string) => string;
};

/** The whole body is shown to the user before it goes out, in iAgentHub and on Telegram, so it stays short enough for both. */
const MAX_CHANGE_BODY = 2_500;
const ID = '[A-Za-z0-9_-]{1,64}';
/** A key in a body that looks like a credential: those are set in iMonitoring itself, never by an agent. */
const SECRET_KEY = /pass(word|wd)?|secret|token|credential|private.?key|api.?key|community|^auth/i;
const DEVICE_KEYS = ['name', 'address', 'device_type', 'collection_location', 'probe_id', 'group_id', 'monitor_pack', 'tags', 'notes', 'os_type'];

function secretIn(v: unknown, depth = 0): string | undefined {
  if (depth > 8 || !v || typeof v !== 'object') return undefined;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (SECRET_KEY.test(k)) return k;
    const inner = secretIn(x, depth + 1);
    if (inner) return inner;
  }
  return undefined;
}

function duration(min: number): string {
  if (min % 1440 === 0) return `${min / 1440} day${min === 1440 ? '' : 's'}`;
  if (min % 60 === 0) return `${min / 60} hour${min === 60 ? '' : 's'}`;
  return `${min} minute${min === 1 ? '' : 's'}`;
}

/** The changes an agent may ask for, written the way the agent is told them. */
export const CHANGE_HELP = [
  'POST /v1/sensors/<id>/pause with {"duration_minutes": 1..10080, "reason": "..."}; POST /v1/sensors/<id>/resume with {}',
  'POST /v1/devices/<id>/pause with {"duration_minutes": 1..10080, "reason": "..."} (all its sensors); POST /v1/devices/<id>/resume with {}',
  'POST /v1/sensors/<id>/run-now with {}: runs its check now; GET /v1/sensors/<id>/run-now?job_id=<job id> then shows the result',
  'POST /v1/alarms/<id>/acknowledge with {"note": "..."} (note optional)',
  'POST /v1/devices with {"name": "...", "address": "..."} and optionally device_type, collection_location ("customer_probe" or "cloud"), probe_id, group_id, monitor_pack, tags (list), notes, os_type',
  'POST /v1/devices/<id>/sensors with {"type": "..."} and optionally name, interval_seconds (30..86400), config (object)',
];

/** Whether a change is one iAgentHub makes, and its body as it goes out; anything else is refused with the reason. */
export function cleanChange(route: string, raw: string): CleanChange | { error: string } {
  const rest = route.replace(/^\/imon/, '');
  let b: unknown = {};
  if (raw.trim()) {
    if (raw.length > MAX_CHANGE_BODY) return { error: `The body is too long (${MAX_CHANGE_BODY} characters at most).` };
    try {
      b = JSON.parse(raw);
    } catch {
      return { error: 'Send the body as JSON, for example {"duration_minutes": 60, "reason": "maintenance"}.' };
    }
  }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'The body must be a JSON object.' };
  const o = b as Record<string, unknown>;
  const secret = secretIn(o);
  if (secret) return { error: `"${short(secret, 40)}" looks like a credential. Credentials are set in iMonitoring by the user, never through iAgentHub.` };
  const only = (...keys: string[]) => {
    const extra = Object.keys(o).filter((k) => !keys.includes(k));
    return extra.length ? `Not taken in this body: ${extra.map((k) => short(k, 40)).join(', ')}. It takes: ${keys.join(', ') || 'nothing, send {}'}.` : undefined;
  };
  const text = (k: string, max: number, need = false) => {
    const v = o[k];
    if (v === undefined || v === null || v === '') return need ? `${k} is needed.` : undefined;
    return typeof v === 'string' && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v.replace(/\n/g, ' ')) ? undefined : `${k} must be text of at most ${max} characters.`;
  };
  const whole = (k: string, min: number, max: number, need = false) => {
    const v = o[k];
    if (v === undefined) return need ? `${k} is needed.` : undefined;
    return Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? undefined : `${k} must be a whole number from ${min} to ${max}.`;
  };
  const body = JSON.stringify(o);
  let m: RegExpExecArray | null;
  if ((m = new RegExp(`^/v1/(sensors|devices)/(${ID})/(pause|resume)$`).exec(rest))) {
    const pause = m[3] === 'pause';
    const err = pause ? (only('duration_minutes', 'reason') ?? whole('duration_minutes', 1, 10080, true) ?? text('reason', 200)) : only();
    if (err) return { error: err };
    const kind = m[1] === 'sensors' ? 'sensor' : 'device';
    const reason = typeof o.reason === 'string' && o.reason ? `, reason: ${short(o.reason, 200)}` : '';
    return {
      apiPath: '/api' + rest,
      body,
      timed: true,
      target: { kind, id: m[2] },
      what: (name) =>
        pause ? `Pause ${kind === 'device' ? 'all sensors of device' : 'sensor'} ${name} for ${duration(o.duration_minutes as number)}${reason}` : `Resume ${kind === 'device' ? 'all sensors of device' : 'sensor'} ${name}`,
    };
  }
  if ((m = new RegExp(`^/v1/sensors/(${ID})/run-now$`).exec(rest))) {
    const err = only();
    if (err) return { error: err };
    return { apiPath: '/api' + rest, body, timed: true, target: { kind: 'sensor', id: m[1] }, what: (name) => `Run the check of sensor ${name} now` };
  }
  if ((m = new RegExp(`^/v1/alarms/(${ID})/acknowledge$`).exec(rest))) {
    const err = only('note') ?? text('note', 500);
    if (err) return { error: err };
    const note = typeof o.note === 'string' && o.note ? `, note: ${short(o.note, 200)}` : '';
    return { apiPath: '/api' + rest, body, timed: true, target: { kind: 'alarm', id: m[1] }, what: (name) => `Acknowledge alarm ${name}${note}` };
  }
  if (rest === '/v1/devices') {
    const tags = o.tags;
    const err =
      only(...DEVICE_KEYS) ??
      text('name', 120, true) ??
      text('address', 255, true) ??
      text('device_type', 64) ??
      (o.collection_location === undefined || o.collection_location === 'customer_probe' || o.collection_location === 'cloud' ? undefined : 'collection_location is "customer_probe" or "cloud".') ??
      text('probe_id', 64) ??
      text('group_id', 64) ??
      text('monitor_pack', 80) ??
      text('notes', 1000) ??
      text('os_type', 40) ??
      (tags === undefined || (Array.isArray(tags) && tags.length <= 20 && tags.every((t) => typeof t === 'string' && t.length > 0 && t.length <= 40)) ? undefined : 'tags is a list of at most 20 short texts.');
    if (err) return { error: err };
    return { apiPath: '/api/v1/devices', body, timed: false, what: () => `Add device ${short(String(o.name), 120)} (${short(String(o.address), 255)})${o.collection_location === 'cloud' ? ', checked from the cloud' : ''}` };
  }
  if ((m = new RegExp(`^/v1/devices/(${ID})/sensors$`).exec(rest))) {
    const err =
      only('type', 'name', 'interval_seconds', 'config') ??
      text('type', 64, true) ??
      text('name', 120) ??
      whole('interval_seconds', 30, 86400) ??
      (o.config === undefined || (o.config && typeof o.config === 'object' && !Array.isArray(o.config) && JSON.stringify(o.config).length <= 2000) ? undefined : 'config is a JSON object of at most 2000 characters.');
    if (err) return { error: err };
    const named = typeof o.name === 'string' && o.name ? ` "${short(o.name, 120)}"` : '';
    return { apiPath: '/api' + rest, body, timed: false, target: { kind: 'device', id: m[1] }, what: (name) => `Add a ${short(String(o.type), 64)} sensor${named} to device ${name}` };
  }
  return { error: `iAgentHub does not make this change. These are the changes it makes:\n${CHANGE_HELP.join('\n')}` };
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
  private checks = new Map<string, { at: number; error?: string; security?: IMonitoringConnection['security'] }>();
  private watched = new Map<string, { at: number; note: string }>();
  private watching = false;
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
          error: this.checks.get(c.id)?.error ?? (c.key ? undefined : 'Came from your other computer without its key: keys are never sent between computers. Add it here again with the key (Add a tenant, the same address).'),
          security: this.checks.get(c.id)?.security,
          watch: c.watch,
          changes: !!c.changes,
          watchedAt: this.watched.get(c.id)?.at,
          watchNote: this.watched.get(c.id)?.note,
        }),
      ),
      log: this.log.slice(0, 50),
    };
  }

  /** Turns looking into problems by itself on or off, and how. The agent must be one that may read this tenant. */
  setWatch(id: string, w: IMonitoringWatch): IMonitoringState {
    const c = this.list.find((x) => x.id === id);
    if (!c) throw new Error('That tenant is no longer connected.');
    const agent: AgentKind = asAgent(w.agent);
    const on = !!w.on;
    if (on && !c.agents.includes(agent)) throw new Error(`${AGENT_NAME[agent]} may not read this tenant. Allow it under "Who may read this tenant" first.`);
    const folder = String(w.folder ?? '').trim();
    if (on && (!folder || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory())) throw new Error('Choose a folder that exists for the chat to work in.');
    const minRisk = Math.min(100, Math.max(1, Math.round(Number(w.minRisk) || 70)));
    const every = [15, 30, 60, 120, 240].includes(Number(w.every)) ? Number(w.every) : 15;
    const was = c.watch?.on;
    c.watch = { on, agent, minRisk, alarms: w.alarms !== false, folder, every, group: w.group !== false };
    // Turned on: what is there now counts as new once, so it is looked into right away.
    if (on && !was) this.watched.delete(id);
    this.save();
    return this.state();
  }

  /**
   * Looks for new problems in the tenants that have it on, when it is time for each. Only GET requests, as always.
   * Each problem goes to a chat once; one that is gone and comes back counts as new again.
   */
  async watchTick(now = Date.now()): Promise<IMonitoringProblems[]> {
    if (this.watching) return [];
    this.watching = true;
    const out: IMonitoringProblems[] = [];
    try {
      for (const c of this.list) {
        const w = c.watch;
        if (!w?.on) continue;
        const last = this.watched.get(c.id)?.at ?? 0;
        if (now - last < w.every * 60_000) continue;
        const key = this.keyOf(c);
        if (!key) {
          this.watched.set(c.id, { at: now, note: 'The key could not be unsealed on this computer.' });
          continue;
        }
        const found = new Map<string, string>();
        let note = '';
        try {
          const sec = this.checks.get(c.id)?.security;
          if (sec !== 'missing' && sec !== 'not-allowed') {
            for (const q of [`/api/v1/security/devices?min_risk=${w.minRisk}&limit=100`, '/api/v1/security/devices?level=critical&limit=100']) {
              const r = await this.fetchWith(c.url, key, q);
              this.addLog({ instance: 'iAgentHub (looking for problems)', tenant: c.name, path: q, status: r.status });
              if (r.status !== 200) continue;
              for (const d of itemsOf(r.body)) {
                const id = pick(d, 'id', 'device_id');
                const name = pick(d, 'name', 'hostname', 'device_name', 'device.name') || id;
                const risk = pick(d, 'risk_score', 'risk', 'score');
                const level = pick(d, 'level', 'risk_level');
                if (!id) continue;
                found.set(`dev:${id}:${level || 'risk'}`, `Device ${name} (id ${id}): risk ${risk || '?'}${level ? `, ${level}` : ''}`);
              }
            }
          }
          if (w.alarms) {
            const q = '/api/v1/alarms?status=active&limit=200';
            const r = await this.fetchWith(c.url, key, q);
            this.addLog({ instance: 'iAgentHub (looking for problems)', tenant: c.name, path: q, status: r.status });
            if (r.status === 200)
              for (const a of itemsOf(r.body)) {
                const sev = pick(a, 'severity', 'level', 'priority');
                if (!/crit/i.test(sev)) continue;
                const id = pick(a, 'id', 'alarm_id');
                if (!id) continue;
                const dev = pick(a, 'device_name', 'device.name', 'device', 'host');
                const what = pick(a, 'title', 'message', 'name', 'sensor_name', 'sensor.name');
                found.set(`alarm:${id}`, `Critical alarm ${id}${dev ? ` on ${dev}` : ''}: ${what.slice(0, 200) || 'no text'}`);
              }
          }
          const seen = new Set((this.saved.seen ??= {})[c.id] ?? []);
          const fresh = [...found].filter(([k]) => !seen.has(k)).map(([, line]) => line);
          // What is gone is forgotten, so it counts again if it comes back.
          this.saved.seen[c.id] = [...found.keys()].slice(0, 2000);
          this.save();
          note = fresh.length ? `${fresh.length} new: a chat looks into ${fresh.length === 1 ? 'it' : 'them'}` : found.size ? `${found.size} known, nothing new` : 'nothing found';
          if (fresh.length) out.push({ connectionId: c.id, tenant: c.name, watch: w, lines: fresh.slice(0, 40) });
        } catch (e) {
          note = (e as Error).message;
        }
        this.watched.set(c.id, { at: now, note });
        this.changed();
      }
    } finally {
      this.watching = false;
    }
    return out;
  }

  /** A separate read for workflow triggers. A failed look must never clear the active ids. */
  async workflowAlarms(id: string) {
    const c = this.list.find((x) => x.id === id);
    const key = c?.key && this.keyOf(c);
    if (!c || !key || !c.agents.length) throw new Error('Check the tenant key and agent access in Settings.');
    const q = '/api/v1/alarms?status=active&limit=200';
    const r = await this.fetchWith(c.url, key, q);
    this.addLog({ instance: 'Workflow triggers', tenant: c.name, path: q, status: r.status });
    if (r.status !== 200 || !this.list.includes(c) || !c.agents.length) throw new Error('Cannot read active alarms.');
    const data = JSON.parse(r.body);
    const list = Array.isArray(data) ? data : [data?.alarms, data?.data, data?.items, data?.results].find(Array.isArray);
    if (!Array.isArray(list)) throw new Error('Expected a list of active alarms.');
    const alarms = list.map((a) => ({
      id: pick(a, 'id', 'alarm_id'),
      severity: pick(a, 'severity', 'level', 'priority'),
      device: pick(a, 'device_name', 'device.name', 'device', 'host'),
      text: pick(a, 'title', 'message', 'name', 'sensor_name', 'sensor.name', 'text'),
      since: pick(a, 'since', 'started_at', 'triggered_at', 'created_at', 'opened_at'),
    }));
    return { tenant: c.name, alarms };
  }

  /** Whether this agent may read at least one tenant; only then is it told about iMonitoring at all. */
  usable(agent: AgentKind): boolean {
    // A tenant from the other computer without its key here does not count: chats then use the main computer's
    // iMonitoring when that one lets them (Settings → Devices).
    return this.list.some((c) => c.agents.includes(agent) && !!c.key);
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

  /**
   * One request to iMonitoring with the key: a GET, or a change (POST) the user allowed. The key goes only in the
   * Authorization header, and redirects are not followed.
   */
  private async fetchWith(
    url: string,
    key: string,
    apiPath: string,
    post?: { body: string; headers: Record<string, string> },
  ): Promise<{ status: number; body: string; type: string }> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const r = await fetch(url + apiPath, {
        method: post ? 'POST' : 'GET',
        body: post?.body,
        headers: {
          ...(post ? { ...post.headers, 'Content-Type': 'application/json' } : {}),
          Authorization: `Bearer ${key}`,
          Accept: 'application/json, text/plain;q=0.8',
          'User-Agent': 'iAgentHub',
        },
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

  /**
   * Whether this iMonitoring gives security findings through its API, and whether the key may read them. iMonitoring lists
   * its paths at /api/v1 (all of them, and the ones this key may use). Unknown when that can not be read.
   */
  private async securityOf(url: string, key: string): Promise<IMonitoringConnection['security']> {
    try {
      const r = await this.fetchWith(url, key, '/api/v1');
      if (r.status !== 200) return undefined;
      const j = JSON.parse(r.body) as { endpoints?: unknown; allowed_endpoints?: unknown };
      const sec = (v: unknown) => (Array.isArray(v) ? v : []).some((p) => typeof p === 'string' && p.startsWith('/api/v1/security'));
      if (!sec(j.endpoints)) return 'missing';
      return sec(j.allowed_endpoints) ? 'available' : 'not-allowed';
    } catch {
      return undefined;
    }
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
      this.checks.set(same.id, { at: Date.now(), security: await this.securityOf(url, key) });
    } else {
      const id = randomUUID();
      this.list.push({ id, name: this.nameFor(url, tenant), url, key: sealed, keyHint: hintOf(key), agents: input.agents ? cleanAgents(input.agents) : [...ALL_AGENTS], tenant, addedAt: Date.now() });
      this.checks.set(id, { at: Date.now(), security: await this.securityOf(url, key) });
    }
    this.save();
    return this.state();
  }

  /**
   * The tenants for the user's other computers (Settings → Devices): name, address, tenant and which agents may read it.
   * Never the key: it is sealed with this computer's key store, and keys are not sent between computers. Nor whether
   * agents may ask for changes, nor looking into problems by itself, which would then run on every computer.
   */
  syncItems(): { items: Record<string, unknown>; times: Record<string, number> } {
    const items: Record<string, unknown> = {};
    const times: Record<string, number> = {};
    for (const c of this.list) {
      items[c.id] = { name: c.name, url: c.url, tenant: c.tenant, agents: c.agents };
      times[c.id] = c.addedAt;
    }
    return { items, times };
  }

  /** Tenants from another computer: without a key here until the user enters it on this computer. */
  applySynced(set: Record<string, unknown>, del: string[]): string[] {
    const done: string[] = [];
    let dirty = false;
    for (const [id, v] of Object.entries(set)) {
      const it = v as { name?: unknown; url?: unknown; tenant?: { id?: unknown; name?: unknown; slug?: unknown }; agents?: unknown };
      let url: string;
      try {
        url = cleanUrl(String(it?.url ?? ''));
      } catch {
        continue;
      }
      if (!/^[A-Za-z0-9-]{1,80}$/.test(id) || typeof it.tenant?.id !== 'string') continue;
      const tenant = { id: short(it.tenant.id, 80), name: typeof it.tenant.name === 'string' ? short(it.tenant.name, 120) : null, slug: typeof it.tenant.slug === 'string' ? short(it.tenant.slug, 80) : null };
      const fields = { url, tenant, agents: cleanAgents(it.agents) };
      let c = this.list.find((x) => x.id === id);
      if (!c) {
        // The same tenant added on both computers: kept once, under the lower id on both (see keepOnce in main.ts).
        const twin = this.list.find((x) => x.url === url && x.tenant?.id === tenant.id);
        if (twin && twin.id < id) continue;
        if (twin) {
          this.checks.delete(twin.id);
          twin.id = id;
          c = twin;
        }
      }
      // A key goes only to the address and tenant it was entered for: another one needs it entered here again.
      if (c?.key && (new URL(c.url).origin !== new URL(url).origin || c.tenant?.id !== tenant.id)) {
        c.key = '';
        c.keyHint = '';
        this.checks.delete(c.id);
      }
      // With a key here, the other computer can let fewer agents read the tenant, never more.
      if (c?.key) fields.agents = fields.agents.filter((a) => c!.agents.includes(a));
      const name = short(String(it.name ?? ''), 60) || this.nameFor(url, tenant, id);
      if (c) Object.assign(c, fields, { name });
      else this.list.push({ id, name, ...fields, key: '', keyHint: '', addedAt: Date.now() });
      done.push(id);
      dirty = true;
    }
    for (const id of del) {
      const before = this.list.length;
      this.saved.connections = this.list.filter((c) => c.id !== id);
      this.checks.delete(id);
      if (this.list.length !== before) dirty = true;
      done.push(id);
    }
    if (dirty) this.save();
    return done;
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

  /** Lets agents ask for changes in this tenant, or not. Turned off, permissions given for 30 minutes end too. */
  setChanges(id: string, on: boolean): IMonitoringState {
    const c = this.list.find((x) => x.id === id);
    if (!c) throw new Error('That tenant is no longer here.');
    c.changes = !!on;
    if (!on) for (const k of [...this.grants.keys()]) if (k.endsWith('|' + id)) this.grants.delete(k);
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
      this.checks.set(id, { at: Date.now(), security: await this.securityOf(c.url, key) });
      this.save();
    } catch (e) {
      this.checks.set(id, { at: Date.now(), error: (e as Error).message });
      this.changed();
    }
    return this.state();
  }

  /**
   * Whether security can be read, checked again when it is older than SECURITY_RECHECK_MS: iMonitoring may get the
   * security paths, or the key the right to read them, after the tenant was added. A failed check keeps the old answer.
   */
  private async refreshSecurity(list: Conn[]) {
    const old = list.filter((c) => {
      const k = this.checks.get(c.id);
      return !k?.error && (!k || Date.now() - k.at > SECURITY_RECHECK_MS);
    });
    let changed = false;
    await Promise.all(
      old.map(async (c) => {
        const key = this.keyOf(c);
        if (!key) return;
        const before = this.checks.get(c.id);
        const security = (await this.securityOf(c.url, key)) ?? before?.security;
        this.checks.set(c.id, { at: Date.now(), security });
        if (security !== before?.security) changed = true;
      }),
    );
    if (changed) this.changed();
  }

  /** What an answer to a security path says about security on that tenant, shown in Settings and to the agents. */
  private noteSecurity(c: Conn, apiPath: string, status: number, why: string) {
    if (!apiPath.startsWith('/api/v1/security')) return;
    const k = this.checks.get(c.id);
    const next: IMonitoringConnection['security'] =
      status === 200 ? 'available' : status === 403 && !NOT_ENABLED.test(why) ? 'not-allowed' : status === 404 && /^\/api\/v1\/security\/summary/.test(apiPath) ? 'missing' : k?.security;
    if (next !== k?.security) {
      this.checks.set(c.id, { at: Date.now(), error: k?.error, security: next });
      this.changed();
    }
  }

  /** The tenants this agent may read, and how to ask. */
  private index(agent: AgentKind): string {
    const mine = this.list.filter((c) => c.agents.includes(agent));
    const secText: Record<string, string> = {
      available: 'security: readable',
      'not-allowed': 'security: this key may not read it (it needs security:read)',
      missing: 'security: this iMonitoring does not give it yet',
    };
    const lines = mine.map((c) => {
      const t = c.tenant;
      const k = this.checks.get(c.id);
      const sec = k?.security ? `, ${secText[k.security]}` : '';
      const ch = c.changes ? ', changes allowed (each one asks the user)' : ', read-only';
      return `- ${c.name}${t?.slug ? ` (tenant ${t.slug})` : ''}, ${new URL(c.url).host}${sec}${ch}${k?.error ? ` (last check failed: ${k.error})` : ''}`;
    });
    const changes = mine.some((c) => c.changes)
      ? [
          '',
          'Changes, only in a tenant marked "changes allowed" above. Make one only when the user asked for it in this chat, or a task they gave you names it.',
          'Each change is shown to the user, here or on Telegram, and goes to iMonitoring only after they allow it. The request waits for the answer up to 100 seconds;',
          'an answer 202 means it still waits: send the same request again, unchanged. Nothing is changed before the user allows it.',
          'POST these under http://127.0.0.1:47821/imon with the same headers, plus -H "Content-Type: application/json" and the body as --data-binary "@<file>":',
          ...CHANGE_HELP,
          'Find the ids first with GET (/v1/devices, /v1/devices/<id>/sensors, /v1/alarms). Never put passwords or other credentials in a body: the user sets them in iMonitoring.',
          'If iMonitoring answers 403, the key may not make that change: tell the user which right it needs (iMonitoring → Settings → API access). A 404 on the path means this iMonitoring does not take that change yet.',
        ]
      : [];
    return [
      `iMonitoring through iAgentHub${mine.some((c) => c.changes) ? '' : ', read-only'}. You never see the key.`,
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
      'Security (vulnerabilities), where iMonitoring has it (the same key reads it, only for this tenant):',
      '/v1/security/summary: the tenant at a glance: devices by risk level, highest risk, findings by severity, known exploited (KEV), open remediation',
      '/v1/security/devices?level=critical,high&min_risk=0..100&kev=true&q=<name or address>&limit=1..200: devices with risk score (0-100), level, counts, missing updates, highest risk first',
      '/v1/security/devices/<id>: one device: risk score and its breakdown (which part of the score comes from what), coverage, missing updates, criticality and exposure, totals, top findings, what to patch and how much it would lower the score, last scan',
      '/v1/security/devices/<id>/components?q=&type=&with_findings=true&since=<ISO time>&limit=1..500: what is installed (package, version, type) and its open findings',
      '/v1/security/devices/<id>/findings?view=actionable|vendor_pending|review|excepted|resolved|all&severity=critical,high&kev=true&since=<ISO time>: findings (CVE, CVSS, EPSS, known exploited, package, fixed version)',
      '/v1/security/devices/<id>/changes?since=<ISO time>: what is new: score changes and why, new or fixed findings, newly installed packages, scans that found changes',
      '/v1/security/devices/<id>/history?days=1..365: the risk score over time',
      '/v1/security/findings?view=&severity=&kev=true&device_id=<id>&since=<ISO time>: findings across all devices; /v1/security/findings/<id>: one finding with its history',
      '/v1/security/remediation?status=active&priority=patch_now&device_id=<id>: what to do (update a package to a version, restart needed or not), by priority, with the devices it affects',
      'Lists take limit= and cursor= (next_cursor of the answer). A 404 on these means this iMonitoring does not have them yet; a 403 says why.',
      'Use them for questions about vulnerabilities, patches and security risk. Findings tell you what to look at; check on the machine before you claim it is affected.',
      '',
      ...changes,
      '',
      'To look into a machine behind an alarm, find it among the servers you may ask for (by name or address) and ask for it as usual; the user approves it.',
      'Tell the user what you found and what you suggest. Change nothing on a machine unless the user asks you to.',
    ].join('\n');
  }

  /** Asks the user about a change; set by the app. */
  asker?: (a: MonitoringChangeAsk) => Promise<MonitoringChoice>;
  /** How long one request waits for the user's answer before it says 202; tests make it short. */
  askWaitMs = 100_000;
  /** "30 min": this chat may make timed changes in this tenant without asking, until then. */
  private grants = new Map<string, number>();
  /** Questions out to the user, by chat and exact request, so asking again waits for the same answer. */
  private asking = new Map<string, Asking>();

  /** An agent's request: /imon lists the tenants, /imon/v1/... reads from one, POST makes a change the user allows. */
  async handle(call: { route: string; query: string; tenant: string; agent: AgentKind; instance: string; method?: string; body?: string; hubId?: string }): Promise<MonitoringReply> {
    const mine = this.list.filter((c) => c.agents.includes(call.agent));
    if (!mine.length)
      return {
        status: 403,
        text: this.list.length
          ? `iMonitoring is not allowed for ${AGENT_NAME[call.agent]}. The user can allow it in iAgentHub → Settings → iMonitoring.`
          : 'iMonitoring is not connected. The user can connect it in iAgentHub → Settings → iMonitoring with an API key of their tenant.',
      };
    if (call.route === '/imon' || call.route === '/imon/') {
      await this.refreshSecurity(mine);
      return { status: 200, text: this.index(call.agent) + '\n' };
    }
    const post = (call.method ?? 'GET').toUpperCase() === 'POST';
    const apiPath = post ? '' : cleanPath(call.route, call.query);
    if (!post && !apiPath) return { status: 400, text: 'Ask for a path like /imon/v1/alarms?status=active. GET /imon lists the paths.' };
    let c: Conn | undefined;
    if (call.tenant) {
      const t = call.tenant.toLowerCase();
      c = mine.find((x) => x.name.toLowerCase() === t) ?? mine.find((x) => x.tenant?.slug?.toLowerCase() === t || x.tenant?.id === call.tenant);
      if (!c) return { status: 404, text: `No tenant "${short(call.tenant, 60)}" for ${AGENT_NAME[call.agent]}. These are: ${mine.map((x) => x.name).join(', ')}.` };
    } else if (mine.length === 1) c = mine[0];
    else return { status: 400, text: `There is more than one tenant. Send the header X-Tenant with one of: ${mine.map((x) => x.name).join(', ')}.` };
    if (post) return this.change(c, call);
    if (!apiPath) return { status: 400, text: 'Ask for a path like /imon/v1/alarms?status=active. GET /imon lists the paths.' };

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
    this.noteSecurity(c, apiPath, r.status, r.status === 200 ? '' : errorOf(r.body));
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
    if (r.status === 403 && apiPath.startsWith('/api/v1/security') && NOT_ENABLED.test(why))
      return { status: 403, text: `Security Posture is not turned on for "${c.name}" in iMonitoring (${why}). There are no security findings to read. Tell the user if they asked about them.` };
    if (r.status === 403 && apiPath.startsWith('/api/v1/security'))
      return { status: 403, text: `The key of "${c.name}" may not read security findings: ${why}. The user can give it security:read (or Read only) in iMonitoring → Settings → API access.` };
    if (r.status === 403) return { status: 403, text: `The key of "${c.name}" may not read ${shown}: ${why}. The user can give it more read rights in iMonitoring → Settings → API access.` };
    if (r.status === 404) return { status: 404, text: `iMonitoring has no ${shown.split('?')[0]} (${why}). It may not have this yet, or the id is wrong. GET /imon lists the paths.` };
    if (r.status === 423) return { status: 423, text: `iMonitoring says the tenant "${c.name}" is expired or blocked: ${why}.` };
    if (r.status === 429) return { status: 429, text: `iMonitoring asks to slow down (${why}). Wait a minute, then ask for less.` };
    return { status: r.status >= 400 && r.status < 600 ? r.status : 502, text: `iMonitoring answered ${r.status}: ${why}.` };
  }

  /** The name of what a change is done to, for the user's question; 404 when it is not in this tenant. */
  private async nameOf(c: Conn, key: string, t: NonNullable<CleanChange['target']>): Promise<{ name: string } | { missing: true }> {
    const apiPath = `/api/v1/${t.kind}s/${t.id}`;
    try {
      const r = await this.fetchWith(c.url, key, apiPath);
      if (r.status === 404) return { missing: true };
      if (r.status !== 200) return { name: t.id };
      const j = JSON.parse(r.body) as Record<string, unknown>;
      const o = ([j.item, j[t.kind], j.data, j].find((x) => x && typeof x === 'object' && !Array.isArray(x)) ?? {}) as Record<string, unknown>;
      const name = short(pick(o, 'name', 'title', 'message', 'hostname'), 80);
      const dev = t.kind === 'device' ? '' : short(pick(o, 'device_name', 'device.name'), 80);
      return { name: `${name ? `"${name}"` : t.id}${dev ? ` on ${dev}` : ''}` };
    } catch {
      return { name: t.id };
    }
  }

  /** A change an agent asks for: checked, shown to the user, and sent only once they allow it. */
  private async change(c: Conn, call: { route: string; agent: AgentKind; instance: string; body?: string; hubId?: string }): Promise<MonitoringReply> {
    if (!c.changes)
      return { status: 403, text: `Changes are off for "${c.name}". The user can turn on "Let agents make changes" for it in iAgentHub → Settings → iMonitoring. Nothing was changed.` };
    if (!call.hubId) return { status: 403, text: 'Only chats started in iAgentHub can ask for changes.' };
    const cc = cleanChange(call.route, call.body ?? '');
    if ('error' in cc) return { status: 400, text: cc.error };
    const key = this.keyOf(c);
    if (!key) return { status: 503, text: `The key of "${c.name}" can not be opened on this computer. The user can enter it again in iAgentHub → Settings → iMonitoring.` };
    const now = Date.now();
    for (const [k, v] of this.asking) if (now - v.at > 30 * 60_000) this.asking.delete(k);
    const grantKey = `${call.hubId}|${c.id}`;
    // The question's id: iMonitoring sees the same key if this one answer were ever sent twice.
    let idem: string = randomUUID();
    if (!(cc.timed && (this.grants.get(grantKey) ?? 0) > now)) {
      const sig = createHash('sha256').update([call.hubId, c.id, cc.apiPath, cc.body].join('\n')).digest('hex');
      let q = this.asking.get(sig);
      if (!q) {
        const asker = this.asker;
        if (!asker) return { status: 503, text: 'iAgentHub can not ask the user right now. Nothing was changed.' };
        const hubId = call.hubId;
        const askId = randomUUID();
        // Kept before anything is awaited, so an identical request that comes meanwhile waits for this same question.
        const entry: Asking = {
          at: now,
          askId,
          done: (async (): Promise<MonitoringChoice | 'missing'> => {
            const named = cc.target ? await this.nameOf(c, key, cc.target) : { name: '' };
            if ('missing' in named) return 'missing';
            return asker({ id: askId, hubId, agent: call.agent, instance: call.instance, tenant: c.name, what: cc.what(named.name), body: cc.body, timed: cc.timed });
          })().catch(() => 'deny' as const),
        };
        void entry.done.then((ch) => (entry.choice = ch));
        this.asking.set(sig, entry);
        q = entry;
      }
      let timer: NodeJS.Timeout | undefined;
      const choice = q.choice ?? (await Promise.race([q.done, new Promise<undefined>((r) => (timer = setTimeout(() => r(undefined), this.askWaitMs)))]));
      clearTimeout(timer);
      if (!choice) return { status: 202, text: 'The user has not answered yet (in iAgentHub or on Telegram). Send the same request again, unchanged, to wait more. Nothing was changed yet.' };
      if (choice === 'missing') {
        this.asking.delete(sig);
        return { status: 404, text: `There is no ${cc.target!.kind} ${cc.target!.id} in "${c.name}". Find the id with GET first. Nothing was changed.` };
      }
      // One answer is used once: another identical request that waited for it too does not make the change again.
      if (this.asking.get(sig) !== q)
        return { status: 409, text: 'An identical request that waited for the same answer already used it. Read the result back with GET; ask again only if it is needed once more.' };
      this.asking.delete(sig);
      idem = q.askId;
      if (choice === 'deny') {
        this.addLog({ instance: call.instance, tenant: c.name, path: cc.apiPath.replace(/^\/api/, ''), method: 'POST', status: 0, note: 'not allowed' });
        return { status: 403, text: 'The user did not allow this change. Nothing was changed.' };
      }
      if (choice === '30m' && cc.timed) this.grants.set(grantKey, Date.now() + 30 * 60_000);
    }
    const shown = cc.apiPath.replace(/^\/api/, '');
    const started = Date.now();
    const by = `iAgentHub: ${AGENT_NAME[call.agent]} in "${call.instance}"`.replace(/[^\x20-\x7e]/g, '?').slice(0, 200);
    let r: { status: number; body: string; type: string };
    try {
      r = await this.fetchWith(c.url, key, cc.apiPath, { body: cc.body, headers: { 'Idempotency-Key': idem, 'X-Requested-By': by } });
    } catch (e) {
      this.addLog({ instance: call.instance, tenant: c.name, path: shown, method: 'POST', status: 0, ms: Date.now() - started });
      return { status: 502, text: `${(e as Error).message} It is not known whether the change was made; read it back with GET before asking again.` };
    }
    this.addLog({ instance: call.instance, tenant: c.name, path: shown, method: 'POST', status: r.status, ms: Date.now() - started });
    if (r.status === 200 || r.status === 201) return { status: 200, text: `Done. iMonitoring answered:\n${r.body.slice(0, 20_000)}` };
    const why = errorOf(r.body);
    if (r.status >= 300 && r.status < 400) return { status: 502, text: `iMonitoring sent the request elsewhere (${r.status}); iAgentHub does not follow it with the key. Nothing was changed.` };
    if (r.status === 401) return { status: 401, text: `iMonitoring refused the key of "${c.name}": ${why}. Tell the user; they can enter a new key in iAgentHub → Settings → iMonitoring.` };
    if (r.status === 403) return { status: 403, text: `The key of "${c.name}" may not make this change: ${why}. The user can give the key that right in iMonitoring → Settings → API access.` };
    if (r.status === 404 || r.status === 405) return { status: 404, text: `iMonitoring did not take ${shown} (${why}). This iMonitoring may not take that change through its API yet, or the id is wrong.` };
    if (r.status === 423) return { status: 423, text: `iMonitoring says the tenant "${c.name}" is expired or blocked: ${why}.` };
    if (r.status === 429) return { status: 429, text: `iMonitoring asks to slow down (${why}). Wait a minute.` };
    return { status: r.status >= 400 && r.status < 600 ? r.status : 502, text: `iMonitoring did not make the change (${r.status}): ${why}.` };
  }

}
