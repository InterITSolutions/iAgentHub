import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { SavedWorkflow, Workflow, WorkflowAction, WorkflowRun, WorkflowState, WorkflowStep } from '../shared/types';
import { depsOf, FIELD_RE, fieldOf, groupProblem, hasResult, linked, linkProblem, loopProblem, templateTokens } from '../shared/workflowSteps';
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

/** Folders and files Git or an agent reads settings, hooks or instructions from. */
const TOOL_DIR = /^\.(?:git|claude|codex|gemini|vscode|husky|github|cursor|idea)$/i;
const TOOL_FILE = /^(?:claude(?:\.local)?\.md|agents\.md|gemini\.md|\.mcp\.json|\.gitmodules|\.gitattributes|\.npmrc|package\.json|\.env.*)$/i;

/**
 * A path a Save step must not write: a tool folder or file, also when Windows would write it under another spelling
 * (trailing dots or spaces, short 8.3 names, alternate data streams).
 */
export function toolPath(rel: string): boolean {
  const parts = rel.split(/[\\/]/).filter((p) => p !== '' && p !== '.');
  if (parts.some((p) => /[.\s]$/.test(p) || /~\d/.test(p) || p.includes(':'))) return true;
  return parts.some((p) => TOOL_DIR.test(p)) || TOOL_FILE.test(parts[parts.length - 1] ?? '');
}

/** What a run has besides the answers of its steps: what started it, and the item a For each step is at. */
export type RunValues = { trigger?: string; item?: string };

/** One pass only. Text inside an answer is never interpreted as a template. {{previous}} is step `previous` (the one above by default). */
export function expand(message: string, cwd: string, outputs: Map<number, string>, step: number, previous = step - 1, escape?: (v: string) => string, values: RunValues = {}) {
  let length = 0;
  const result = message.replace(templateTokens, (_, key: string, n?: string, field?: string) => {
    const k = key.toLowerCase();
    const source = n ? Number(n) : previous;
    const whole = k === 'project' ? cwd : k === 'trigger' ? values.trigger : k === 'item' ? values.item : outputs.get(source);
    if (whole === undefined)
      throw new Error(k === 'trigger' ? `Step ${step} uses {{trigger}}, but this run was not started by a trigger.`
        : k === 'item' ? `Step ${step} uses {{item}}, but it is not inside a For each step.`
        : `Step ${step} needs an answer from step ${source}, which has not run.`);
    let value = field && k !== 'project' ? fieldOf(whole, field.slice(1)) : whole;
    if (value === undefined) throw new Error(`Step ${step}: ${k === 'trigger' ? 'what started the run' : k === 'item' ? 'the item' : 'the result of step ' + source} has no JSON field ${field!.slice(1)}.`);
    if (escape) value = escape(value);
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
  // Free links: every step gets its own list, worked out as it runs now where it has none.
  const free = linked(w.steps);
  for (const step of w.steps) {
    const n = steps.length + 1;
    const fail = (why: string) => new Error(`Step ${n}: ${why}`);
    let after: number[] | undefined;
    if (free) {
      const given = Array.isArray(step?.after) ? step.after : depsOf(w.steps, n - 1);
      if (given.length > 20 || given.some((d) => !Number.isInteger(d) || d < 1 || d >= n)) throw fail('It can only run after steps above it.');
      after = [...new Set(given)].sort((x, y) => x - y);
    }
    const links = after ? { after } : {};
    const tokens = (t: string) => {
      for (const m of t.matchAll(/\{\{(previous|step\s+(\d+))((?:\.[\w-]+)*)\}\}/gi)) {
        if (m[2] ? +m[2] < 1 || +m[2] >= n : n === 1) throw fail('Messages can only use earlier results.');
      }
    };
    const earlier = (ref: number) => {
      const prev = steps[ref - 1];
      if (!Number.isInteger(ref) || prev?.kind !== 'agent') throw fail('Choose an earlier agent step.');
      return prev;
    };
    if (step?.kind === 'check') {
      if (!Number.isInteger(step.source) || !hasResult(steps[step.source - 1])) throw fail('Choose an earlier agent or other step with a result.');
      const action = (a: WorkflowAction) => a === 'next' || a === 'stop' ? a : numberIn(a, w.steps.length, `Step ${n}: Choose a jump target.`);
      const field = typeof step.field === 'string' ? step.field.trim() : '';
      if (field && (field.length > 200 || !FIELD_RE.test(field))) throw fail('A field is a name like status or items.0.name.');
      const compare = step.compare === 'equals' || step.compare === 'more' || step.compare === 'less' ? step.compare : undefined;
      if (compare && step.negate === true) throw fail('Invalid rule.');
      if ((compare === 'more' || compare === 'less') && !Number.isFinite(Number(String(step.text).trim()))) throw fail('Compare with a number.');
      steps.push({
        ...links, kind: 'check', source: step.source, text: text(step.text, 20_000, `Step ${n} check`), negate: step.negate === true,
        yes: action(step.yes), no: action(step.no), maxJumps: numberIn(step.maxJumps ?? 3, 50, `Step ${n}: Use 1 to 50 jumps.`),
        ...(field ? { field } : {}), ...(compare ? { compare } : {}),
      });
      continue;
    }
    if (step?.kind === 'data') {
      const source = step.source === 'imon' || step.source === 'url' || step.source === 'file' ? step.source : null;
      if (!source) throw fail('Choose where to read from.');
      const target = text(step.target, 2000, `Step ${n} ${source === 'imon' ? 'path' : source === 'url' ? 'address' : 'file'}`);
      if (source === 'imon' && !/^\/v1\/[\w\-./]*(\?[\w\-.=&%:,]*)?$/.test(target)) throw fail('An iMonitoring path starts with /v1/, e.g. /v1/alarms?status=active.');
      if (source === 'url' && !/^https?:\/\/[^\s]+$/i.test(target)) throw fail('Use a web address that starts with http:// or https://.');
      if (source === 'file' && (/^(?:[a-z]:)?[\\/]/i.test(target) || target.split(/[\\/]/).includes('..'))) throw fail('Use a file inside the project, e.g. reports/today.json.');
      const tenant = source === 'imon' && typeof step.tenant === 'string' && step.tenant.trim() ? text(step.tenant, 200, `Step ${n} tenant`) : undefined;
      steps.push({ ...links, kind: 'data', source, target, ...(tenant ? { tenant } : {}) });
      continue;
    }
    if (step?.kind === 'server') {
      const server = text(step.server, 200, `Step ${n} server`);
      tokens(server);
      const command = text(step.command, 20_000, `Step ${n} command`);
      tokens(command);
      const timeout = step.timeout === undefined ? undefined : numberIn(step.timeout, 600, `Step ${n}: Use 1 to 600 seconds.`);
      steps.push({ ...links, kind: 'server', server, command, ...(timeout ? { timeout } : {}), ...(step.continueOnError === true ? { continueOnError: true } : {}) });
      continue;
    }
    if (step?.kind === 'http') {
      const method = (['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const).find((m) => m === step.method);
      if (!method) throw fail('Choose a method.');
      const url = text(step.url, 2000, `Step ${n} address`);
      if (!/^https?:\/\/[^\s{}]+$/i.test(url)) throw fail('Use a web address that starts with http:// or https://, without {{…}}.');
      const headers = typeof step.headers === 'string' && step.headers.trim() ? text(step.headers.replace(/\r\n/g, '\n'), 8000, `Step ${n} headers`) : undefined;
      if (headers) headerLines(headers, fail);
      const body = typeof step.body === 'string' && step.body.trim() ? text(step.body, 20_000, `Step ${n} body`) : undefined;
      if (body && method === 'GET') throw fail('A GET sends no body. Choose POST or PUT.');
      if (body) tokens(body);
      steps.push({ ...links, kind: 'http', method, url, ...(headers ? { headers } : {}), ...(body ? { body } : {}), ...(step.continueOnError === true ? { continueOnError: true } : {}) });
      continue;
    }
    if (step?.kind === 'snapshot') {
      const server = text(step.server, 200, `Step ${n} server`);
      tokens(server);
      const action = step.action === 'create' || step.action === 'rollback' || step.action === 'remove' ? step.action : null;
      if (!action) throw fail('Choose make, roll back or remove.');
      let of: number | undefined;
      if (action !== 'create') {
        of = step.of;
        const made = of === undefined ? undefined : steps[of - 1];
        if (!Number.isInteger(of) || made?.kind !== 'snapshot' || made.action !== 'create') throw fail('Choose the step that made the snapshot.');
      }
      steps.push({ ...links, kind: 'snapshot', server, action, ...(of ? { of } : {}), ...(step.continueOnError === true ? { continueOnError: true } : {}) });
      continue;
    }
    if (step?.kind === 'foreach') {
      const list = text(step.list, 20_000, `Step ${n} list`);
      tokens(list);
      const until = numberIn(step.until, w.steps.length, `Step ${n}: Choose the last step to repeat.`);
      if (until <= n) throw fail('Choose the last step to repeat, after this one.');
      steps.push({ ...links, kind: 'foreach', list, until, ...(step.continueOnError === true ? { continueOnError: true } : {}) });
      continue;
    }
    if (step?.kind === 'email') {
      const via = step.via === 'gmail' || step.via === 'outlook' ? step.via : null;
      if (!via) throw fail('Choose Gmail or Outlook.');
      // Recipients are written here, never filled in from a result: an answer must not choose who gets the mail.
      const people = (t: unknown, need: boolean, label: string) => {
        const list = String(t ?? '').split(/[,;\s]+/).filter(Boolean);
        if ((need && !list.length) || list.length > 10 || list.some((a) => a.length > 254 || !/^[^\s@{}<>"',;]+@[^\s@{}<>"',;]+\.[^\s@{}<>"',;]+$/.test(a)))
          throw fail(`Write 1 to 10 email addresses under ${label}, separated by commas.`);
        return list.join(', ');
      };
      const to = people(step.to, true, 'To');
      const cc = people(step.cc, false, 'Cc');
      const subject = text(step.subject, 300, `Step ${n} subject`);
      if (/[\r\n]/.test(subject)) throw fail('The subject is one line.');
      tokens(subject);
      const message = text(step.message, 20_000, `Step ${n} message`);
      tokens(message);
      steps.push({ ...links, kind: 'email', via, to, ...(cc ? { cc } : {}), subject, message });
      continue;
    }
    if (step?.kind === 'approval') {
      const message = text(step.message, 4000, `Step ${n} question`);
      tokens(message);
      const timeout = numberIn(step.timeout ?? 60, 1440, `Step ${n}: Wait 1 to 1440 minutes.`);
      const no = step.no === 'next' || step.no === 'stop' ? step.no : numberIn(step.no as number, w.steps.length, `Step ${n}: Choose what happens on no.`);
      steps.push({ ...links, kind: 'approval', message, timeout, no });
      continue;
    }
    if (step?.kind !== 'agent' && step?.kind !== 'notify' && step?.kind !== 'save') throw fail('Unknown step.');
    const message = text(step.message, 20_000, `Step ${n} message`);
    tokens(message);
    if (step.kind === 'notify') steps.push({ ...links, kind: 'notify', message });
    else if (step.kind === 'save') {
      const to = step.to === 'notes' ? 'notes' : step.to === 'file' ? 'file' : null;
      if (!to) throw fail('Choose where to save.');
      const file = to === 'file' ? text(step.path, 500, `Step ${n} file`) : '';
      if (to === 'file' && (/^(?:[a-z]:)?[\\/]/i.test(file) || file.split(/[\\/]/).includes('..') || /[<>:"|?*]/.test(file.replace(/^[a-z]:/i, ''))))
        throw fail('Use a file inside the project, e.g. reports/today.md.');
      // Not where Git or an agent reads settings or hooks from: a saved result must never become something that runs.
      if (to === 'file' && toolPath(file)) throw fail('Save to a folder of the project itself, not to .git, settings folders or instruction files of tools.');
      steps.push({ ...links, kind: 'save', to, path: file, message, ...(to === 'file' && step.append === true ? { append: true } : {}) });
    } else {
      const sameAs = step.sameAs;
      const { agent, model } = sameAs === undefined ? step : earlier(sameAs);
      if ((agent !== 'auto' && !AGENT_KINDS.includes(agent)) || typeof model !== 'string' || (model && !/^[a-z0-9][a-z0-9._:-]{0,79}$/i.test(model)))
        throw fail('Choose an agent and model.');
      const { peerId, together } = step;
      if (agent === 'auto' && (peerId || model)) throw fail('Auto uses a local chat and its default model.');
      if (peerId !== undefined && (typeof peerId !== 'string' || !UUID_RE.test(peerId))) throw fail('Choose a paired computer.');
      if (together !== undefined && typeof together !== 'boolean') throw fail('Invalid parallel step.');
      const files = Array.isArray(step.files) ? step.files.slice(0, 20).map((f) => text(f, 4096, `Step ${n} file`)) : [];
      // A role is looked up on the computer that runs the step: only for a new chat there.
      const role = typeof step.role === 'string' && step.role ? step.role : undefined;
      if (role && (!/^[\w-]{1,80}$/.test(role) || sameAs !== undefined || peerId || agent === 'auto')) throw fail('A role is for a new chat on this computer with a chosen agent.');
      if (files.some((f) => !/^(?:[a-z]:[\\/]|\/)/i.test(f) || isNetworkPath(f))) throw fail('Attach local files by their full path.');
      steps.push({
        ...links, kind: 'agent', agent, model, sameAs, message, ask: step.ask === true, peerId, together: (!free && together) || undefined,
        ...(files.length ? { files } : {}), ...(step.json === true ? { json: true } : {}), ...(role ? { role } : {}),
      });
    }
  }
  const problem = groupProblem(steps) ?? linkProblem(steps) ?? loopProblem(steps);
  if (problem) throw new Error(problem);
  return { id, name, cwd, steps };
}

/** Headers of a web request step: "Name: value" lines, at most 20, none that would change how the request is sent. */
export function headerLines(t: string, fail: (why: string) => Error = (why) => new Error(why)): [string, string][] {
  const out: [string, string][] = [];
  for (const line of t.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const m = /^([!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}):\s*(.*)$/.exec(line);
    if (!m) throw fail('Write each header as Name: value, one per line.');
    if (/^(?:host|content-length|transfer-encoding|connection|upgrade|te|trailer|keep-alive|proxy-.*|expect)$/i.test(m[1])) throw fail(`iAgentHub sets the header ${m[1]} itself.`);
    out.push([m[1], m[2]]);
  }
  if (out.length > 20) throw fail('Use at most 20 headers.');
  return out;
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

  private waiting = new Map<string, string>();

  setWaiting(id: string, label?: string) {
    if (label) this.waiting.set(id, label);
    else this.waiting.delete(id);
    this.emit('changed', this.state());
  }

  state(): WorkflowState {
    return { waiting: Object.fromEntries(this.waiting), workflows: [...this.definitions.values()].map((w) => this.view(w)), runs: this.local.runs };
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
      const extended = definition.steps.some((s) => (s.kind === 'agent' && (s.peerId || s.together || s.agent === 'auto' || s.files || s.json)) ||
        s.kind === 'data' || s.kind === 'save' || (s.kind === 'check' && (s.field || s.compare)));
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
