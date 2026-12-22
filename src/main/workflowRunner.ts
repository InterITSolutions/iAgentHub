import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DeviceManager } from './devices/devices';
import { agentPrompt, compareText, dataText, depsOf, downstream, fieldOf, groupEnd, JSON_ASK, linked, previousOf, templateTokens } from '../shared/workflowSteps';
import type { RemoteChatStart, HubSession, RoutePreview, SavedWorkflow, WorkflowAction, WorkflowRun } from '../shared/types';
import { agentChoiceLabel, AGENT_LABEL } from '../shared/agents';
import type { SessionManager } from './sessions';
import { isNetworkPath } from './media';
import { expand, headerLines, toolPath, type WorkflowStore } from './workflowStore';
import type { AccessReply } from './access';

type Host = {
  devices(): Pick<DeviceManager, 'getState' | 'startChat' | 'chatAction' | 'remoteChats'>;
  sessions: Pick<SessionManager, 'create' | 'setGroup' | 'list' | 'running' | 'agentEnded' | 'hasDraft' | 'say' | 'interrupt'>;
  checkAgent(agent: HubSession['agent']): void;
  route(prompt: string, cwd: string): Promise<RoutePreview>;
  ask(workflow: SavedWorkflow, step: number, cwd: string, message: string, current: () => boolean, route?: RoutePreview): Promise<boolean>;
  notice(title: string, body: string, telegram: boolean): void;
  /** Reads iMonitoring (read-only) for a Get data step. */
  imon(path: string, tenant: string, label: string): Promise<string>;
  /** Reads a web address (GET) for a Get data step. */
  fetchUrl(url: string): Promise<string>;
  /** Adds a project note for a Save step. */
  note(cwd: string, text: string, label: string): void;
  /** One command on a server of Settings → Server access, with its approvals. 202: still waiting for the user. */
  server(hubId: string, label: string, server: string, command: string, timeout: number, ask: boolean, current: () => boolean): Promise<AccessReply>;
  /** Takes back a server question of a step that a jump set back. */
  withdraw?(hubId: string, command: string): void;
  /** A web request step. */
  http(req: { method: string; url: string; headers: [string, string][]; body?: string }): Promise<{ status: number; body: string }>;
  /** A run ended: its server approvals end too. */
  ended?(hubId: string): void;
  approval(id: string): string | undefined;
  quitting(): boolean;
};

type Watch = { id: string; peerId?: string; completed?: number; previous?: string; since: number; worked: boolean; waiting?: number };

type Active = {
  workflow: SavedWorkflow;
  run: WorkflowRun;
  outputs: Map<number, string>;
  jumps: Map<number, number>;
  watches: Map<number, Watch>;
  /** Finished steps whose next steps may run: not a Check that jumped elsewhere. */
  passed: Set<number>;
  /** For a Check that went on: what its other branch would have done. With free links, a step after it that is that branch's target is skipped. */
  other: Map<number, WorkflowAction>;
  /** The command a Run on server step sent, while it may still wait for approval. */
  commands: Map<number, string>;
};
type Status = WorkflowRun['steps'][number]['status'];
/** Steps still at work or waiting for something. */
const busyStatus = (s: Status) => s === 'running' || s === 'approval' || s === 'waiting' || s === 'paused';
const settled = (s: Status) => s === 'done' || s === 'skipped';

const WAIT_MS = 5 * 60_000;
const LIMIT = 50;
const reason = (e: unknown) => e instanceof Error ? e.message : 'The step failed.';
/** What a step got and gave, kept in the run log. */
const LOG = 4000;
const clip = (s: string) => s.length > LOG ? s.slice(0, LOG) + `\n… (${(s.length - LOG).toLocaleString('en-US')} more characters)` : s;
/** Data read for later steps. */
const DATA_MAX = 200_000;
const FILE_MAX = 1024 * 1024;

/** A file inside the project, also after links are followed. */
function projectFile(cwd: string, rel: string) {
  const root = fs.realpathSync.native(cwd);
  const file = path.resolve(root, rel);
  const inside = (p: string) => {
    const r = path.relative(root, p);
    return !!r && !r.startsWith('..') && !path.isAbsolute(r);
  };
  if (!inside(file)) throw new Error('The file must be inside the project.');
  return { root, file, inside };
}

export class WorkflowRunner {
  private active = new Map<string, Active>();

  constructor(private store: WorkflowStore, private host: Host) {}

  busy(id: string) {
    return this.active.has(id);
  }

  start(id: string, manual?: { revision: string; folder?: string }) {
    const w = this.store.get(id, manual?.revision);
    if (this.host.quitting()) throw new Error('iAgentHub is closing.');
    if (this.busy(id)) throw new Error('This workflow already has a run. Stop it first.');
    if (!manual && w.from) throw new Error('Run or edit this workflow on this computer first.');
    const cwd = w.cwd || manual?.folder;
    if (!cwd || isNetworkPath(cwd) || !path.isAbsolute(cwd) || !fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory())
      throw new Error('Choose an existing local project folder.');
    const run: WorkflowRun = {
      id: randomUUID(), workflowId: id, name: w.name, started: Date.now(), cwd,
      status: 'running', current: 1, count: 0,
      steps: w.steps.map((s) => ({
        label: s.kind === 'agent' ? agentChoiceLabel(s.agent) + (s.sameAs ? ` · chat from step ${s.sameAs}` : '')
          : s.kind === 'check' ? `Check step ${s.source}${s.field ? ' · ' + s.field : ''}`
          : s.kind === 'data' ? 'Get data · ' + dataText(s)
          : s.kind === 'save' ? (s.to === 'notes' ? 'Save to project notes' : 'Save to ' + s.path)
          : s.kind === 'server' ? 'Run on ' + s.server
          : s.kind === 'http' ? s.method + ' ' + s.url.replace(/^https?:\/\//i, '').slice(0, 60) : 'Notify',
        ...(s.kind === 'agent' ? {
          together: s.together, peerId: s.peerId,
          peerName: s.peerId ? this.host.devices().getState().peers.find((p) => p.id === s.peerId)?.name || 'Unavailable computer' : undefined,
        } : {}),
        status: 'pending', visits: 0,
      })),
    };
    const a: Active = { workflow: w, run, outputs: new Map(), jumps: new Map(), watches: new Map(), passed: new Set(), other: new Map(), commands: new Map() };
    this.store.record(run, manual ? w : undefined);
    this.active.set(id, a);
    // The steps that start with the workflow: the first one, and with free links every step that runs after nothing.
    this.launch(a, w.steps.flatMap((_, i) => depsOf(w.steps, i).length ? [] : [i + 1]));
    return run.id;
  }

  /** Who asks for servers in a run: approvals belong to the run and end with it. */
  private hubId(a: Active) {
    return 'workflow:' + a.run.id;
  }

  /** Runs that may still ask for a server. */
  hubIds(): string[] {
    return [...this.active.values()].map((a) => this.hubId(a));
  }

  private owns(a: Active) {
    return !this.host.quitting() && this.active.get(a.workflow.id) === a;
  }

  private live(a: Active) {
    return this.owns(a) && a.run.status === 'running';
  }

  private record(a: Active) {
    const at = a.run.steps.findIndex((s) => busyStatus(s.status));
    if (at >= 0) a.run.current = at + 1;
    try {
      this.store.record(a.run);
    } catch (e) {
      this.active.delete(a.workflow.id);
      this.host.notice(a.run.name, `Workflow stopped. Could not save its progress: ${reason(e)}`, false);
    }
  }

  private finish(a: Active, why?: string) {
    this.active.delete(a.workflow.id);
    this.host.ended?.(this.hubId(a));
    // A run that stops early stops the chats of its other steps too (a parallel group), not only the one that stopped it.
    if (why) this.halt(a);
    a.run.status = why ? 'stopped' : 'done';
    a.run.reason = why;
    for (const step of a.run.steps) {
      if (step.status === 'pending') step.status = 'skipped';
      else if (step.status !== 'done' && step.status !== 'skipped') step.status = 'stopped';
    }
    this.record(a);
  }

  private pause(a: Active, n: number, why: string) {
    if (!this.owns(a)) return;
    const row = a.run.steps[n - 1];
    if (row.status === 'paused' && row.detail === why) return;
    row.status = 'paused';
    row.detail = why;
    const first = a.run.status !== 'paused';
    a.run.status = 'paused';
    if (first) a.run.reason = 'Step ' + n + ' · ' + why;
    this.record(a);
    if (first) this.host.notice(a.run.name + ' paused at step ' + n, why, false);
  }

  private find(runId: string) {
    const a = [...this.active.values()].find((x) => x.run.id === runId);
    if (!a) throw new Error('This run has already stopped.');
    return a;
  }

  stop(runId: string) {
    this.finish(this.find(runId), 'Stopped by you.');
  }

  private halt(a: Active) {
    for (const watch of a.watches.values()) this.stopChat(a, watch);
  }

  private stopChat(a: Active, { id, peerId }: Watch) {
    if (peerId) {
      if (this.remote(peerId, id)?.status === 'working')
        void this.host.devices().chatAction(peerId, id, 'stop').catch((e) => this.host.notice(a.run.name, reason(e), false));
    } else if (this.host.sessions.list().some((s) => s.id === id && s.status === 'working')) {
      this.host.sessions.interrupt(id);
    }
  }

  resume(runId: string) {
    const a = this.find(runId);
    const { run } = a;
    if (run.status !== 'paused') return;
    const retry: number[] = [];
    for (let n = 1; n <= run.steps.length; n++) {
      const row = run.steps[n - 1];
      if (row.status !== 'paused') continue;
      const watch = a.watches.get(n);
      if (watch) {
        const { peerId, id } = watch;
        if (peerId) this.requirePeer(peerId);
        const s = peerId ? this.remote(peerId, id) : this.host.sessions.list().find((x) => x.id === id && x.alive);
        if (s?.status === 'waiting' || (!peerId && this.host.approval(id))) throw new Error('Answer in the chat first.');
        if (s?.status === 'working' || (peerId && this.remote(peerId, id)?.queued)) continue;
      }
      retry.push(n);
    }
    run.status = 'running';
    run.reason = undefined;
    for (const [n, watch] of a.watches) {
      if (retry.includes(n)) a.watches.delete(n);
      else if (run.steps[n - 1].status === 'paused') {
        watch.waiting = undefined;
        run.steps[n - 1].status = 'running';
        run.steps[n - 1].detail = undefined;
      }
    }
    if (retry.length) this.launch(a, retry);
    else this.settle(a);
  }

  /** A step has its result. `pass`: the steps after it may run (a Check that jumps passes nothing on). */
  private complete(a: Active, n: number, answer: string, pass = true) {
    const row = a.run.steps[n - 1];
    // A result of a step that a jump has set back, or that was stopped, comes too late.
    if (row.status === 'pending' || row.status === 'skipped' || row.status === 'stopped') return;
    a.outputs.set(n, answer);
    row.status = 'done';
    row.output = clip(answer);
    row.endedAt = Date.now();
    a.watches.delete(n);
    if (pass) a.passed.add(n);
    else a.passed.delete(n);
    this.settle(a);
  }

  /**
   * Starts every waiting step whose steps before it are finished and at least one of them went on; skips those whose
   * steps before it all ended without going on (a branch that was not taken). The run is done when nothing is left.
   */
  private settle(a: Active) {
    const { run, workflow } = a;
    if (!this.live(a)) {
      this.record(a);
      return;
    }
    const ready: number[] = [];
    const free = linked(workflow.steps);
    // A step goes on from d unless it is the target of the branch a Check did not take (if / else with free links).
    const goesOn = (d: number, n: number) => a.passed.has(d) && !(free && a.other.get(d) === n);
    for (let changed = true; changed;) {
      changed = false;
      for (let n = 1; n <= run.steps.length; n++) {
        const row = run.steps[n - 1];
        const deps = depsOf(workflow.steps, n - 1);
        if (row.status !== 'pending' || ready.includes(n) || !deps.length) continue;
        if (!deps.every((d) => settled(run.steps[d - 1].status))) continue;
        if (deps.some((d) => goesOn(d, n))) ready.push(n);
        else {
          row.status = 'skipped';
          changed = true;
        }
      }
    }
    if (ready.length) return this.launch(a, ready);
    if (run.steps.some((s) => busyStatus(s.status))) return this.record(a);
    this.finish(a);
  }

  /** A Check jumps to step `to`: it and everything after it runs again, the rest of the run goes on as it is. */
  private jump(a: Active, to: number) {
    const { run, workflow } = a;
    // Without free links a jump starts the whole group that starts together there.
    const targets = linked(workflow.steps) ? [to] : Array.from({ length: groupEnd(workflow.steps, to - 1) + 2 - to }, (_, i) => to + i);
    // A server command still waiting for approval in a step that runs again is taken back first.
    for (const m of downstream(workflow.steps, targets)) {
      const command = a.commands.get(m);
      if (command === undefined) continue;
      a.commands.delete(m);
      this.host.withdraw?.(this.hubId(a), command);
    }
    for (const m of downstream(workflow.steps, targets)) {
      if (targets.includes(m)) continue;
      const row = run.steps[m - 1];
      const watch = a.watches.get(m);
      if (watch) {
        a.watches.delete(m);
        this.stopChat(a, watch);
      }
      row.status = 'pending';
      row.detail = undefined;
      a.passed.delete(m);
    }
    for (const m of targets) {
      const watch = a.watches.get(m);
      if (watch) {
        a.watches.delete(m);
        this.stopChat(a, watch);
      }
    }
    this.launch(a, targets);
    // A branch after the Check that is not run again is skipped now.
    if (this.live(a)) this.settle(a);
  }

  private launch(a: Active, numbers: number[]) {
    if (!this.live(a)) return;
    const { run, workflow } = a;
    if (run.count + numbers.length > LIMIT) {
      const why = 'This would exceed 50 step runs. Check the jumps in this workflow.';
      this.finish(a, why);
      this.host.notice(run.name, why, false);
      return;
    }
    // Reserve all members before any can finish, including on a second visit to this group.
    run.count += numbers.length;
    for (const n of numbers) {
      const row = run.steps[n - 1];
      const step = workflow.steps[n - 1];
      row.visits++;
      row.chatId = undefined;
      row.detail = undefined;
      row.input = row.output = row.endedAt = undefined;
      row.startedAt = Date.now();
      if (step.kind === 'agent' && step.agent === 'auto') {
        row.routedAgent = undefined;
        row.autoReason = undefined;
        row.label = step.sameAs ? `Auto · chat from step ${step.sameAs}` : 'Auto';
      }
      row.status = step.kind === 'agent' && step.ask ? 'approval' : 'running';
      a.outputs.delete(n);
      a.passed.delete(n);
      a.other.delete(n);
    }
    this.record(a);
    for (const n of numbers) {
      if (!this.live(a)) return;
      const row = run.steps[n - 1];
      const visit = row.visits;
      void this.execute(a, n).catch((e) => {
        if (row.visits === visit && (row.status === 'running' || row.status === 'waiting' || row.status === 'approval')) this.pause(a, n, reason(e));
      });
    }
  }

  private async execute(a: Active, n: number) {
    const { run, workflow: w } = a;
    const step = w.steps[n - 1];
    const row = run.steps[n - 1];
    const visit = row.visits;
    /** Still this visit of the step, in a run that was not stopped (a paused run keeps the result for Resume). */
    const fresh = () => row.visits === visit && (row.status === 'running' || row.status === 'waiting' || row.status === 'approval') && this.owns(a);
    const previous = previousOf(w.steps, n - 1);

    if (step.kind === 'check') {
      const answer = a.outputs.get(step.source);
      if (answer === undefined) throw new Error(`Step ${step.source} has no answer. Check the jumps.`);
      const value = step.field ? fieldOf(answer, step.field) : answer;
      if (value === undefined) throw new Error(`The answer of step ${step.source} has no JSON field ${step.field}.`);
      row.input = clip(value);
      const match = compareText(value, step);
      const action = match ? step.yes : step.no;
      row.detail = match ? 'Matched' : 'Did not match';
      if (action === 'stop') {
        row.status = 'done';
        return this.finish(a, `Stopped by the check at step ${n}.`);
      }
      if (typeof action === 'number') {
        const jumps = (a.jumps.get(n) ?? 0) + 1;
        if (jumps > step.maxJumps) {
          const why = `Step ${n} reached its limit of ${step.maxJumps} jumps.`;
          this.finish(a, why);
          this.host.notice(w.name, why, false);
          return;
        }
        a.jumps.set(n, jumps);
        row.detail += ` · Jump to ${action} (${jumps}/${step.maxJumps})`;
        a.outputs.set(n, answer);
        row.status = 'done';
        row.output = clip(answer);
        row.endedAt = Date.now();
        a.passed.delete(n);
        return this.jump(a, action);
      }
      a.other.set(n, match ? step.no : step.yes);
      return this.complete(a, n, answer);
    }

    if (step.kind === 'data') {
      row.input = dataText(step);
      this.record(a);
      const visit = row.visits;
      const data = await this.read(step, run.cwd, `${w.name.slice(0, 60)} · Step ${n}`);
      if (!fresh()) return;
      row.detail = `${data.length.toLocaleString('en-US')} characters read`;
      return this.complete(a, n, data.length > DATA_MAX ? data.slice(0, DATA_MAX) : data);
    }
    if (step.kind === 'server') {
      const command = expand(step.command, run.cwd, a.outputs, n, previous);
      row.input = clip(step.server + '\n' + command);
      this.record(a);
      // A command with results of other steps in it always asks: an answer or a web page must not run unseen.
      const ask = new RegExp(templateTokens.source, 'i').test(step.command.replace(/\{\{project\}\}/gi, ''));
      a.commands.set(n, command);
      for (;;) {
        const r = await this.host.server(this.hubId(a), `${w.name.slice(0, 60)} · Step ${n}`, step.server, command, step.timeout ?? 120, ask, fresh);
        if (!fresh()) return;
        if (r.status === 202) {
          if (row.status !== 'waiting') {
            row.status = 'waiting';
            row.detail = `Approve ${step.server} in iAgentHub (Server access).`;
            this.record(a);
          }
          continue;
        }
        if (r.status !== 200) throw new Error(r.text.trim().slice(0, 600) || `${step.server} did not answer.`);
        row.status = 'running';
        a.commands.delete(n);
        const exit = Number(/\[exit (-?\d+)\]\s*$/.exec(r.text)?.[1] ?? 0);
        row.detail = `exit ${exit}`;
        if (exit !== 0 && !step.continueOnError) {
          row.output = clip(r.text);
          throw new Error(`The command on ${step.server} ended with exit ${exit}. Its output is in the run log.`);
        }
        return this.complete(a, n, r.text.length > DATA_MAX ? r.text.slice(-DATA_MAX) : r.text);
      }
    }
    if (step.kind === 'http') {
      // In a JSON body a result goes in as text between the quotes around it: {"text": "{{previous}}"}.
      const json = /^\s*[[{]/.test(step.body ?? '');
      const body = step.body === undefined ? undefined : expand(step.body, run.cwd, a.outputs, n, previous, json ? (v) => JSON.stringify(v).slice(1, -1) : undefined);
      // The headers may hold a key: the run log shows only their names.
      const headers = headerLines(step.headers ?? '');
      row.input = clip(`${step.method} ${step.url}${headers.length ? '\nHeaders: ' + headers.map(([k]) => k).join(', ') : ''}${body ? '\n\n' + body : ''}`);
      this.record(a);
      const r = await this.host.http({ method: step.method, url: step.url, headers, body });
      if (!fresh()) return;
      row.detail = `HTTP ${r.status}`;
      if (r.status >= 400 && !step.continueOnError) {
        row.output = clip(r.body);
        throw new Error(`${new URL(step.url).host} answered ${r.status}: ${r.body.slice(0, 300)}`);
      }
      return this.complete(a, n, r.body.length > DATA_MAX ? r.body.slice(0, DATA_MAX) : r.body);
    }
    const message = expand(step.message, run.cwd, a.outputs, n, previous);
    row.input = clip(message);
    if (step.kind === 'notify') {
      row.detail = message;
      this.host.notice(w.name, message, true);
      return this.complete(a, n, message);
    }
    if (step.kind === 'save') {
      if (step.to === 'notes') {
        this.host.note(run.cwd, message, `Workflow ${w.name.slice(0, 60)}`);
        row.detail = 'Added to the project notes';
      } else {
        const { root, file, inside } = projectFile(run.cwd, step.path);
        // A folder on the way may be a link out of the project: the nearest one that exists decides.
        let dir = path.dirname(file);
        while (!fs.existsSync(dir) && dir !== root) dir = path.dirname(dir);
        const real = fs.realpathSync.native(dir);
        if (real !== root && !inside(real)) throw new Error('The file must be inside the project.');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        // The folder as it really is on disk (links, short names) must still not be a tool folder.
        const realDir = fs.realpathSync.native(path.dirname(file));
        if (realDir !== root && !inside(realDir)) throw new Error('The file must be inside the project.');
        if (toolPath(path.join(path.relative(root, realDir), path.basename(file)))) throw new Error('Save to a folder of the project itself, not to .git, settings folders or instruction files of tools.');
        if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('The file is a link. Save to a plain file in the project.');
        if (step.append) fs.appendFileSync(file, (fs.existsSync(file) && fs.statSync(file).size ? '\n' : '') + message + '\n', 'utf8');
        else fs.writeFileSync(file, message + '\n', 'utf8');
        row.detail = (step.append ? 'Added to ' : 'Written to ') + step.path;
      }
      return this.complete(a, n, message);
    }
    // A task beginning with an option or slash command must still reach the agent as text.
    const files = step.files?.length ? '\n\nFiles for this task:\n' + step.files.map((f) => '- ' + f).join('\n') : '';
    const prompt = agentPrompt(message) + files + (step.json ? '\n\n' + JSON_ASK : '');
    row.input = clip(prompt);
    if (prompt.length > 20_000) throw new Error('The task exceeds 20,000 characters.');
    let agent = step.agent;
    let route: RoutePreview | undefined;
    if (agent === 'auto') {
      const earlier = step.sameAs ? run.steps[step.sameAs - 1] : undefined;
      route = earlier
        ? { agent: earlier.routedAgent ?? null, reason: earlier.autoReason ?? 'The earlier chat has no Auto choice yet.' }
        : await this.host.route(message, run.cwd);
      if (row.visits !== visit || !this.owns(a)) return;
      if (!this.live(a)) return this.pause(a, n, 'Resume to start this step.');
      if (!route.agent) throw new Error(route.reason);
      agent = route.agent;
      row.routedAgent = agent;
      row.autoReason = route.reason;
      row.label = 'Auto: ' + AGENT_LABEL[agent] + (step.sameAs ? ` · chat from step ${step.sameAs}` : '');
      this.record(a);
      if (!this.owns(a)) return;
    }
    if (step.ask) {
      const yes = await this.host.ask(w, n, run.cwd, prompt, () => this.live(a), route);
      if (row.visits !== visit || row.status === 'pending') return;
      if (!this.live(a)) return this.pause(a, n, 'Confirm this step again when resuming.');
      if (!yes) return this.finish(a, `Step ${n} was declined.`);
      row.status = 'running';
    }

    const input = { cwd: run.cwd, agent, model: step.model, prompt, name: `${w.name.slice(0, 68)} · Step ${n}` };
    if (step.peerId) return this.sendRemote(a, n, step.peerId, step.sameAs, input);
    const sessions = this.host.sessions;
    if (!step.sameAs) {
      this.host.checkAgent(agent);
      const id = sessions.create({ ...input, autoReason: route?.reason, cols: 140, rows: 38 });
      row.chatId = id;
      a.watches.set(n, { id, since: Date.now(), worked: false });
      sessions.setGroup([id], w.name);
      this.record(a);
      return;
    }

    const id = run.steps[step.sameAs - 1].chatId;
    if (!id) throw new Error(`Step ${step.sameAs} has no chat yet.`);
    row.chatId = id;
    this.record(a);
    // Give the terminal time to return to the prompt, as the normal queue does.
    await new Promise((resolve) => setTimeout(resolve, 1800));
    if (row.visits !== visit || row.status === 'pending') return;
    if (!this.live(a)) return this.pause(a, n, 'Resume to send this step.');
    const s = sessions.list().find((x) => x.id === id);
    if (!s?.alive || s.status !== 'idle' || s.limit || Date.now() - s.statusSince < 1800 ||
        !sessions.running(id) || this.host.approval(id) || sessions.hasDraft(id) || s.queue?.length || s.queuePaused)
      throw new Error(`The chat from step ${step.sameAs} is closed or busy. Check it before retrying.`);
    const watch = { id, since: Date.now(), worked: false };
    a.watches.set(n, watch);
    const sent = await sessions.say(id, prompt);
    if (a.watches.get(n) === watch && !sent && !watch.worked) throw new Error('The chat could not take the message. Check its input before retrying.');
  }

  /** The data of a Get data step. */
  private async read(step: { source: 'imon' | 'url' | 'file'; target: string; tenant?: string }, cwd: string, label: string): Promise<string> {
    if (step.source === 'imon') return this.host.imon(step.target, step.tenant ?? '', label);
    if (step.source === 'url') return this.host.fetchUrl(step.target);
    const { file, inside } = projectFile(cwd, step.target);
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st?.isFile()) throw new Error(`There is no file ${step.target} in the project.`);
    if (!inside(fs.realpathSync.native(file))) throw new Error('The file must be inside the project.');
    if (st.size > FILE_MAX) throw new Error(`${step.target} is larger than 1 MB.`);
    return fs.readFileSync(file, 'utf8');
  }

  private remote(peerId: string, id: string) {
    return this.host.devices().remoteChats().find((s) => s.peerId === peerId && s.id === id);
  }

  private requirePeer(peerId: string) {
    const peer = this.host.devices().getState().peers.find((p) => p.id === peerId);
    if (!peer) throw new Error('Computer unavailable. Choose a paired computer in the workflow.');
    if (!peer.online) throw new Error(peer.name + ' is offline.');
    return peer.name;
  }

  private async sendRemote(a: Active, n: number, peerId: string, sameAs: number | undefined, input: RemoteChatStart) {
    const row = a.run.steps[n - 1];
    row.peerName = this.requirePeer(peerId);
    const devices = this.host.devices();
    let id: string;
    let completed = 0;
    if (sameAs) {
      const earlier = a.run.steps[sameAs - 1];
      if (!earlier.chatId || earlier.peerId !== peerId) throw new Error('No matching chat on ' + row.peerName + '.');
      id = earlier.chatId;
      const chat = this.remote(peerId, id);
      if (!chat || chat.status !== 'idle' || chat.paused || chat.queued)
        throw new Error('The chat on ' + row.peerName + ' is closed or busy.');
      completed = chat.completed ?? 0;
      await devices.chatAction(peerId, id, 'say', input.prompt);
    } else {
      id = await devices.startChat(peerId, input);
      // Stopped while the other computer was starting it: close it there too, nothing watches it any more.
      if (!this.owns(a)) {
        void devices.chatAction(peerId, id, 'close').catch(() => undefined);
        return;
      }
    }
    if (!this.owns(a)) return;
    row.chatId = id;
    const watch = { id, peerId, completed, since: Date.now(), worked: false };
    a.watches.set(n, watch);
    this.record(a);
    this.checkRemote(a, n, watch);
  }

  private checkRemote(a: Active, n: number, watch: Watch) {
    const peerId = watch.peerId!;
    const chat = this.remote(peerId, watch.id);
    if (!chat) {
      try {
        const name = this.requirePeer(peerId);
        this.pause(a, n, 'Chat on ' + name + ' closed or is no longer shared.');
      } catch (e) { this.pause(a, n, reason(e)); }
      return;
    }
    if (chat.status === 'error' || chat.status === 'ended' || chat.paused) {
      this.pause(a, n, chat.reason || 'Chat stopped or queue paused on ' + chat.peerName + '.');
      return;
    }
    if (chat.status === 'idle' && !chat.queued && (chat.completed !== undefined
      ? chat.completed > (watch.completed ?? 0) : watch.previous === 'working')) {
      this.answered(a, n, chat.answer ?? '');
      return;
    }
    if (chat.status === 'working') watch.worked = true;
    watch.previous = chat.status;
    this.waiting(a, n, chat.status, chat.status === 'waiting' ? chat.reason || 'Answer on ' + chat.peerName + '.' : undefined);
  }

  onRemoteChats() {
    for (const a of this.active.values()) {
      for (const [n, watch] of [...a.watches]) {
        if (watch.peerId && this.owns(a)) this.checkRemote(a, n, watch);
      }
    }
  }

  private answered(a: Active, n: number, answer: string) {
    const row = a.run.steps[n - 1];
    row.detail = undefined;
    if (a.run.status === 'paused' && row.status === 'paused') a.run.reason = 'Step ' + n + ' has answered. Check the run before resuming.';
    this.complete(a, n, answer);
  }

  onStatus(s: HubSession, prev: string) {
    if (this.host.quitting()) return;
    for (const a of this.active.values()) {
      for (const [n, watch] of [...a.watches]) {
        if (watch.peerId || watch.id !== s.id) continue;
        if (s.status === 'error' || s.status === 'ended' || !s.alive) {
          a.watches.delete(n);
          this.pause(a, n, s.waitingReason || 'The chat stopped.');
        } else if (s.status === 'idle' && prev === 'working' && watch.worked) {
          this.answered(a, n, s.lastAssistant ?? '');
        } else {
          if (s.status === 'working') watch.worked = true;
          this.localWait(a, n, s);
        }
      }
    }
  }

  private localWait(a: Active, n: number, s: HubSession) {
    this.waiting(a, n, s.status, this.host.approval(s.id) || (s.status === 'waiting' ? s.waitingReason || 'Answer in the chat.' : undefined));
  }

  private waiting(a: Active, n: number, status: string, why?: string) {
    const watch = a.watches.get(n);
    const row = a.run.steps[n - 1];
    if (!watch || row.status === 'paused') return;
    if (why) {
      watch.waiting ??= Date.now();
      if (Date.now() - watch.waiting >= WAIT_MS) return this.pause(a, n, why);
    } else {
      watch.waiting = undefined;
      if (!watch.worked && Date.now() - watch.since >= WAIT_MS) return this.pause(a, n, 'The agent did not start working. Check the chat.');
      if (watch.worked && status === 'idle') return this.pause(a, n, 'The chat became idle without a completion signal. Check it before retrying.');
    }
    if (row.detail !== why) {
      row.detail = why;
      row.status = why ? 'waiting' : 'running';
      this.record(a);
    }
  }

  tick() {
    if (!this.active.size || this.host.quitting()) return;
    this.onRemoteChats();
    const sessions = this.host.sessions.list();
    for (const a of this.active.values()) {
      for (const [n, watch] of a.watches) {
        if (watch.peerId) continue;
        const s = sessions.find((x) => x.id === watch.id);
        if (!s?.alive || this.host.sessions.agentEnded(s.id)) this.pause(a, n, 'The chat closed.');
        else this.localWait(a, n, s);
      }
    }
  }
}
