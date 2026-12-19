import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { SavedWorkflow, Workflow, WorkflowAction, WorkflowRun, WorkflowState, WorkflowStep } from '../shared/types';
import { groupProblem, templateTokens } from '../shared/workflowSteps';
import { AGENT_KINDS } from '../shared/agents';
import { isNetworkPath } from './media';
import { UUID_RE } from './devices/syncdata';

function numberIn(n: number, max: number, error: string) {
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(error);
  return n;
}

function text(s: string, max: number, label: string) {
  if (typeof s !== 'string' || !s.trim() || s.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s))
    throw new Error(`${label} must be plain text, 1 to ${max.toLocaleString('en-US')} characters.`);
  return s.trim();
}

/** One pass only. Text inside an answer is never interpreted as a template. */
export function expand(message: string, cwd: string, outputs: Map<number, string>, step: number) {
  let length = 0;
  const result = message.replace(templateTokens, (_, key: string, n?: string) => {
    const source = n ? Number(n) : step - 1;
    const value = key.toLowerCase() === 'project' ? cwd : outputs.get(source);
    if (value === undefined) throw new Error(`Step ${step} needs an answer from step ${source}, which has not run.`);
    // Bound replacements before allocating the final text. Check the whole message below.
    length += value.length;
    if (length > 20_000) throw new Error(`Step ${step} exceeds 20,000 characters after filling in the message.`);
    return value;
  });
  return text(result, 20_000, `Step ${step} message`);
}

/** Rebuild every step. Synced data cannot supply session options or local approval. */
export function cleanWorkflow(w: Workflow, id: string): Workflow {
  if (!UUID_RE.test(id) || !Array.isArray(w?.steps) || !w.steps.length || w.steps.length > 20)
    throw new Error('Use 1 to 20 steps.');
  const name = text(w.name, 80, 'Name');
  const cwd = w.cwd === '' ? '' : text(w.cwd, 4096, 'Project folder');
  if (cwd && (isNetworkPath(cwd) || !/^(?:[a-z]:[\\/]|\/)/i.test(cwd) || cwd.split(/[\\/]/).includes('..')))
    throw new Error('Choose an absolute local project folder.');
  const steps: WorkflowStep[] = [];
  for (const step of w.steps) {
    const n = steps.length + 1;
    const fail = (why: string) => new Error(`Step ${n}: ${why}`);
    const earlier = (ref: number) => {
      const prev = steps[ref - 1];
      if (!Number.isInteger(ref) || prev?.kind !== 'agent') throw fail('Choose an earlier agent step.');
      return prev;
    };
    if (step?.kind === 'check') {
      earlier(step.source);
      const action = (a: WorkflowAction) => a === 'next' || a === 'stop' ? a : numberIn(a, w.steps.length, `Step ${n}: Choose a jump target.`);
      steps.push({
        kind: 'check', source: step.source, text: text(step.text, 20_000, `Step ${n} check`), negate: step.negate === true,
        yes: action(step.yes), no: action(step.no), maxJumps: numberIn(step.maxJumps ?? 3, 50, `Step ${n}: Use 1 to 50 jumps.`),
      });
      continue;
    }
    if (step?.kind !== 'agent' && step?.kind !== 'notify') throw fail('Unknown step.');
    const message = text(step.message, 20_000, `Step ${n} message`);
    for (const m of message.matchAll(/\{\{(previous|step\s+(\d+))\}\}/gi)) {
      if (m[2] ? +m[2] < 1 || +m[2] >= n : n === 1) throw fail('Messages can only use earlier results.');
    }
    if (step.kind === 'notify') steps.push({ kind: 'notify', message });
    else {
      const sameAs = step.sameAs;
      const { agent, model } = sameAs === undefined ? step : earlier(sameAs);
      if ((agent !== 'auto' && !AGENT_KINDS.includes(agent)) || typeof model !== 'string' || (model && !/^[a-z0-9][a-z0-9._:-]{0,79}$/i.test(model)))
        throw fail('Choose an agent and model.');
      const { peerId, together } = step;
      if (agent === 'auto' && (peerId || model)) throw fail('Auto uses a local chat and its default model.');
      if (peerId !== undefined && (typeof peerId !== 'string' || !UUID_RE.test(peerId))) throw fail('Choose a paired computer.');
      if (together !== undefined && typeof together !== 'boolean') throw fail('Invalid parallel step.');
      steps.push({ kind: 'agent', agent, model, sameAs, message, ask: step.ask === true, peerId, together: together || undefined });
    }
  }
  const problem = groupProblem(steps);
  if (problem) throw new Error(problem);
  return { id, name, cwd, steps };
}

type LocalInfo = { revision: string; cwd: string; from?: string };
type LocalData = { info: Record<string, LocalInfo>; runs: WorkflowRun[] };
const revision = (w: Workflow) => createHash('sha256').update(JSON.stringify(w)).digest('hex');

function write(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export class WorkflowStore extends EventEmitter {
  private definitions = new Map<string, Workflow>();
  private local: LocalData = { info: {}, runs: [] };

  constructor(private file: string, private localFile: string) {
    super();
    try {
      const list = JSON.parse(fs.readFileSync(file, 'utf8')) as Workflow[];
      if (Array.isArray(list)) for (const w of list) {
        try {
          if (typeof w?.id === 'string') this.definitions.set(w.id, cleanWorkflow(w, w.id));
        } catch { /* skip a damaged entry */ }
      }
    } catch { /* first run */ }
    try {
      const saved = JSON.parse(fs.readFileSync(localFile, 'utf8')) as LocalData;
      if (saved?.info && Array.isArray(saved.runs)) this.local = saved;
    } catch { /* missing local review always requires user action */ }
    for (const r of this.local.runs) {
      if (r.status !== 'running' && r.status !== 'paused') continue;
      r.status = 'stopped';
      r.reason = 'Stopped by a restart.';
      for (const step of r.steps) {
        if (step.status === 'pending') step.status = 'skipped';
        else if (step.status !== 'skipped' && step.status !== 'done') step.status = 'stopped';
      }
    }
  }

  moveTo(file: string) {
    write(file, [...this.definitions.values()]);
    this.file = file;
  }

  private view(w: Workflow): SavedWorkflow {
    const meta = this.local.info[w.id];
    const rev = revision(w);
    if (meta?.revision !== rev) return { ...w, revision: rev, cwd: '', from: 'another computer' };
    return { ...w, revision: rev, cwd: meta.cwd, from: meta.from };
  }

  state(): WorkflowState {
    return { workflows: [...this.definitions.values()].map((w) => this.view(w)), runs: this.local.runs };
  }

  get(id: string, expected?: string) {
    const w = this.definitions.get(id);
    if (!w) throw new Error('This workflow no longer exists.');
    const current = this.view(w);
    if (expected !== undefined && expected !== current.revision) throw new Error('This workflow changed. Review it again.');
    return current;
  }

  private commit(definitions: Map<string, Workflow>, local: LocalData) {
    if (definitions !== this.definitions) write(this.file, [...definitions.values()]);
    write(this.localFile, local);
    this.definitions = definitions;
    this.local = local;
    this.emit('changed', this.state());
  }

  save(input: Workflow) {
    const w = cleanWorkflow(input, input.id || randomUUID());
    const info = { ...this.local.info, [w.id]: { revision: revision(w), cwd: w.cwd } };
    this.commit(new Map(this.definitions).set(w.id, w), { ...this.local, info });
    return w.id;
  }

  remove(id: string) {
    const defs = new Map(this.definitions);
    defs.delete(id);
    const info = { ...this.local.info };
    delete info[id];
    this.commit(defs, { info, runs: this.local.runs.filter((r) => r.workflowId !== id) });
  }

  record(run: WorkflowRun, reviewed?: SavedWorkflow) {
    const info = { ...this.local.info };
    if (reviewed) info[reviewed.id] = { revision: reviewed.revision, cwd: reviewed.cwd };
    const others = this.local.runs.filter((r) => r.id !== run.id);
    const last = others.find((r) => r.workflowId === run.workflowId);
    const runs = [structuredClone(run), ...others.filter((r) => r.workflowId !== run.workflowId || r === last)];
    this.commit(this.definitions, { info, runs });
  }

  syncItems() {
    // Older readers must not turn a remote step into a local one or drop a group.
    return { items: Object.fromEntries([...this.definitions].map(([id, definition]) => {
      const extended = definition.steps.some((s) => s.kind === 'agent' && (s.peerId || s.together || s.agent === 'auto'));
      return [id, extended ? { definitionV2: definition } : { definition }];
    })) };
  }

  applySynced(set: Record<string, unknown>, del: string[], ctx: { peerName: string; mapCwd(cwd: string): string | null }) {
    const defs = new Map(this.definitions);
    const info = { ...this.local.info };
    const done: string[] = [];
    for (const [id, item] of Object.entries(set)) {
      try {
        const data = item as { definition: Workflow; definitionV2?: Workflow };
        const w = cleanWorkflow(data.definitionV2 ?? data.definition, id);
        const rev = revision(w);
        if (info[id]?.revision !== rev || !defs.has(id)) {
          const cwd = w.cwd ? ctx.mapCwd(w.cwd) || '' : '';
          info[id] = { revision: rev, cwd: isNetworkPath(cwd) ? '' : cwd, from: ctx.peerName || 'another computer' };
        }
        defs.set(id, w);
        done.push(id);
      } catch { /* invalid peer data */ }
    }
    for (const id of del) {
      defs.delete(id);
      delete info[id];
      done.push(id);
    }
    if (done.length) this.commit(defs, { info, runs: this.local.runs.filter((r) => !del.includes(r.workflowId)) });
    return done;
  }
}
