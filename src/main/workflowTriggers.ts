import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { safeStorage } from './keystore';
import { defaultTriggers, defaultWebhooks, type TriggerView, type WorkflowTriggers, type WebhookSettings } from '../shared/workflowTriggers';
import type { WorkflowState } from '../shared/types';
import type { IMonitoringManager } from './imonitoring';
import type { WorkflowStore } from './workflowStore';
import type { WorkflowRunner, RunTrigger } from './workflowRunner';
import { cleanListener, WorkflowWebhooks, type StartResult } from './workflowWebhooks';

type Local = { config: WorkflowTriggers; sealed?: string; starts: number[] };
type Snapshot = Awaited<ReturnType<IMonitoringManager['workflowAlarms']>>;
type Look = { due: number; seen?: Set<string>; error?: string };
type Pending = { source: 'webhook' | 'alarm'; input: RunTrigger; remaining?: Iterator<RunTrigger> };

function cleanConfig(t: WorkflowTriggers): WorkflowTriggers {
  const a = t.alarm;
  if (!Number.isInteger(t.limit) || t.limit < 1 || t.limit > 60) throw new Error('Choose 1 to 60 starts per hour.');
  if (!Number.isInteger(a.minutes) || a.minutes < 1 || a.minutes > 60) throw new Error('Look every 1 to 60 minutes.');
  if (a.on && !a.connection) throw new Error('Choose an iMonitoring tenant.');
  return {
    limit: t.limit, webhook: t.webhook === true,
    alarm: {
      on: a.on === true, connection: String(a.connection).slice(0, 100),
      minutes: a.minutes, filter: String(a.filter).trim().slice(0, 200),
      severity: a.severity === 'warning' ? 'warning' : 'critical', separate: a.separate === true,
    },
  };
}

function* inputs(tenant: string, alarms: Snapshot['alarms'], separate: boolean) {
  for (const group of separate ? alarms.map((a) => [a]) : [alarms]) {
    const first = group[0];
    const label = group.length > 1 ? group.length + ' iMonitoring alarms on ' + tenant :
      'iMonitoring alarm: ' + (first.text || first.id) + (first.device ? ' on ' + first.device : '');
    yield { label: label.slice(0, 200), text: JSON.stringify({ source: 'imonitoring', tenant, alarms: group }) };
  }
}

/** Local to the app data directory. No definitions, secrets or start counts travel with device sync. */
export class WorkflowTriggerManager {
  private entries = new Map<string, Local>();
  private looks = new Map<string, Look>();
  private pending = new Map<string, Pending>();
  private settings = defaultWebhooks;
  private timer?: NodeJS.Timeout;
  readonly webhooks = new WorkflowWebhooks((id) => {
    const entry = this.entries.get(id);
    if (!entry?.config.webhook || !entry.sealed || !this.ready(id)) return;
    return { name: this.store.get(id).name, sealed: entry.sealed };
  }, (id, input) => this.offer(id, { source: 'webhook', input }));

  constructor(
    private file: string,
    private store: WorkflowStore,
    private runner: Pick<WorkflowRunner, 'busy' | 'start'>,
    private monitor: Pick<IMonitoringManager, 'workflowAlarms'>,
    private reservedPort: number,
  ) {
    if (fs.existsSync(file)) {
      try {
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        for (const [id, entry] of Object.entries<Local>(saved.entries)) {
          this.entries.set(id, { config: cleanConfig(entry.config), sealed: entry.sealed, starts: entry.starts.filter(Number.isFinite) });
        }
        this.settings = cleanListener(saved.settings, reservedPort);
      } catch { console.warn('[triggers] Could not load all local trigger settings.'); }
    }
    this.changed(store.state());
    store.on('changed', this.changed);
  }

  async start() {
    this.timer = setInterval(() => void this.tick(), 5000).unref();
    void this.tick();
    await this.webhooks.listen(this.settings);
  }

  stop() {
    clearInterval(this.timer);
    this.webhooks.stop();
    this.store.off('changed', this.changed);
    this.looks.clear();
    for (const id of this.pending.keys()) this.clear(id);
  }

  private write() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const data = { settings: this.settings, entries: Object.fromEntries(this.entries) };
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
  }

  async saveWebhooks(settings: WebhookSettings) {
    const previous = this.settings;
    this.settings = cleanListener(settings, this.reservedPort);
    try { this.write(); } catch (e) { this.settings = previous; throw e; }
    if (!this.settings.on) {
      for (const [id, p] of this.pending) if (p.source === 'webhook') this.clear(id);
    }
    await this.webhooks.listen(this.settings);
    return this.webhooks.state();
  }

  view(id: string): TriggerView {
    const entry = this.entries.get(id);
    return {
      config: entry?.config ?? defaultTriggers, hasSecret: !!entry?.sealed,
      address: this.webhooks.state().address, error: this.looks.get(id)?.error,
    };
  }

  save(id: string, revision: string, input: WorkflowTriggers, rotate = false): TriggerView {
    const w = this.store.get(id, revision);
    if (w.from) throw new Error('Review and save this workflow here first.');
    const config = cleanConfig(input);
    if (!w.cwd && (config.webhook || config.alarm.on)) throw new Error('Save a fixed project folder first.');
    const old = this.entries.get(id);
    let sealed = old?.sealed;
    let secret: string | undefined;
    if (rotate || (config.webhook && !sealed)) {
      if (!safeStorage.isEncryptionAvailable() ||
          (process.platform === 'linux' && ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())))
        throw new Error('Unlock the system key store first.');
      secret = randomBytes(32).toString('base64url');
      sealed = safeStorage.encryptString(secret).toString('base64');
    }
    this.entries.set(id, { config, sealed, starts: old?.starts ?? [] });
    try { this.write(); } catch (e) {
      if (old) this.entries.set(id, old);
      else this.entries.delete(id);
      throw e;
    }
    const alarmChanged = JSON.stringify(old?.config.alarm) !== JSON.stringify(config.alarm);
    if (alarmChanged) this.looks.delete(id);
    const pending = this.pending.get(id);
    if (pending && (pending.source === 'alarm' ? alarmChanged : rotate || !config.webhook)) this.clear(id);
    return { ...this.view(id), secret };
  }

  private ready(id: string) {
    try {
      const w = this.store.get(id);
      return !w.from && !!w.cwd;
    } catch { return false; }
  }

  private clear(id: string) {
    if (this.pending.delete(id)) this.store.setWaiting(id);
  }

  private changed = (state: WorkflowState) => {
    let save = false;
    const workflows = new Map(state.workflows.map((w) => [w.id, w]));
    for (const [id, entry] of this.entries) {
      const w = workflows.get(id);
      if (!w || w.from || !w.cwd) {
        if (!w) {
          this.entries.delete(id);
          save = true;
        } else if (entry.config.webhook || entry.config.alarm.on) {
          entry.config.webhook = entry.config.alarm.on = false;
          save = true;
        }
        this.looks.delete(id);
        this.clear(id);
      }
    }
    if (save) {
      try { this.write(); } catch { console.warn('[triggers] Could not save disabled triggers.'); }
    }
    // A store change can happen inside runner.start, before the runner marks itself busy.
    if (this.pending.size) queueMicrotask(() => this.drain());
  };

  private drain() {
    for (const [id, pending] of this.pending) {
      if (this.runner.busy(id)) continue;
      this.clear(id);
      this.offer(id, pending);
    }
  }

  private offer(id: string, event: Pending): StartResult {
    const entry = this.entries.get(id);
    if (!entry || !this.ready(id)) return 404;
    const now = Date.now();
    entry.starts = entry.starts.filter((t) => t > now - 3600_000);
    if (entry.starts.length >= entry.config.limit) {
      console.warn('[triggers] Hourly limit reached, dropped trigger for', id);
      return 429;
    }
    if (this.runner.busy(id)) {
      this.pending.set(id, event);
      this.store.setWaiting(id, event.input.label);
      return { queued: true };
    }
    let run: string;
    try {
      // Keep the hourly limit across restarts. Never start if it cannot be recorded.
      entry.starts.push(now);
      this.write();
      run = this.runner.start(id, undefined, event.input);
    } catch {
      entry.starts.pop();
      try { this.write(); } catch { /* fail closed on the next start too */ }
      console.warn('[triggers] Could not start workflow', id);
      return 503;
    }
    // Process a separate-run batch lazily. A newer event replaces the remaining batch.
    const next = event.remaining?.next();
    if (next && !next.done) this.offer(id, { ...event, input: next.value });
    return { run };
  }

  async tick(now = Date.now()) {
    this.drain();
    const reads = new Map<string, Promise<Snapshot>>();
    const jobs: Promise<void>[] = [];
    for (const [id, entry] of this.entries) {
      const a = entry.config.alarm;
      if (!a.on || !this.ready(id)) continue;
      const look = this.looks.get(id) ?? { due: 0 };
      if (look.due > now) continue;
      this.looks.set(id, look);
      look.due = Infinity;
      if (!reads.has(a.connection)) reads.set(a.connection, this.monitor.workflowAlarms(a.connection));
      jobs.push(this.check(id, a, look, reads.get(a.connection)!).finally(() => {
        look.due = now + a.minutes * 60_000;
      }));
    }
    await Promise.all(jobs);
  }

  private async check(id: string, a: WorkflowTriggers['alarm'], look: Look, read: Promise<Snapshot>) {
    try {
      const { tenant, alarms } = await read;
      if (look !== this.looks.get(id) || !this.ready(id)) return;
      const active = new Map(alarms.filter((x) => x.id).map((x) => [x.id, x]));
      const seen = look.seen;
      look.seen = new Set(active.keys());
      delete look.error;
      if (!seen) return;
      const filter = a.filter.toLowerCase();
      const fresh = [...active.values()].filter((x) => !seen.has(x.id) &&
        (/crit/i.test(x.severity) || (a.severity === 'warning' && /warn/i.test(x.severity))) &&
        (x.device.toLowerCase().includes(filter) || x.text.toLowerCase().includes(filter)));
      if (!fresh.length) return;
      const remaining = inputs(tenant, fresh, a.separate);
      const first = remaining.next();
      if (!first.done) this.offer(id, { source: 'alarm', input: first.value, remaining });
    } catch {
      look.error = 'Could not read alarms. Check the tenant in Settings → iMonitoring.';
    }
  }
}
