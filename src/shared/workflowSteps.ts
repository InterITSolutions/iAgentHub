import type { WorkflowAction, WorkflowStep } from './types';

export const together = (s?: WorkflowStep) => s?.kind === 'agent' && s.together === true;

export function groupStart(steps: WorkflowStep[], i: number) {
  while (i > 0 && together(steps[i])) i--;
  return i;
}

export function groupEnd(steps: WorkflowStep[], i: number) {
  while (together(steps[i + 1])) i++;
  return i;
}

/**
 * {{project}}, {{previous}}, {{step 2}}, and a JSON field of an answer: {{previous.status}}, {{step 2.items.0.name}}.
 * {{trigger}}: what started the run (an alarm, a webhook), {{item}}: the item a For each step is at; both also with fields.
 */
export const templateTokens = /\{\{(project|previous|trigger|item|step\s+(\d+))((?:\.[\w-]+)*)\}\}/gi;
/** A token that is not the answer of a step: {{project}}, {{trigger}}, {{item}}. */
export const runToken = (key: string) => /^(project|trigger|item)$/i.test(key);

/**
 * Steps whose result later steps can use: an agent's answer, data that was read, a command's output, a web answer, the
 * snapshot that was made, the results of a For each, a sent email, an answer to an approval.
 */
export const hasResult = (s?: WorkflowStep) => !!s && s.kind !== 'check' && s.kind !== 'notify' && s.kind !== 'save';

/** The texts of a step that results are filled into. */
export function templatesOf(s: WorkflowStep): string[] {
  if (s.kind === 'server') return [s.server, s.command];
  if (s.kind === 'http') return [s.body ?? ''];
  if (s.kind === 'snapshot') return [s.server];
  if (s.kind === 'foreach') return [s.list];
  if (s.kind === 'email') return [s.subject, s.message];
  return 'message' in s ? [s.message] : [];
}
export const templateOf = (s: WorkflowStep) => templatesOf(s).join('\n');

/** The For each step (number) whose loop a step (index) is in; 0: none. */
export function loopOf(steps: WorkflowStep[], i: number): number {
  for (let f = i; f >= 1; f--) {
    const s = steps[f - 1];
    if (s.kind === 'foreach' && i + 1 > f && i + 1 <= s.until) return f;
  }
  return 0;
}

/** The steps (numbers) a For each step repeats. */
export const loopSteps = (steps: WorkflowStep[], f: number): number[] => {
  const s = steps[f - 1];
  return s?.kind === 'foreach' ? Array.from({ length: Math.max(0, Math.min(s.until, steps.length) - f) }, (_, k) => f + k + 1) : [];
};

/**
 * For each: the steps it repeats come right after it and run after it or each other (or steps before it); nothing
 * jumps into or out of them; {{item}} is used only in them; no For each inside another.
 */
export function loopProblem(steps: WorkflowStep[]): string | undefined {
  for (const [i, s] of steps.entries()) {
    const n = i + 1;
    const loop = loopOf(steps, i);
    if (/\{\{item(?:\.[\w-]+)*\}\}/i.test(templateOf(s)) && !loop)
      return 'Step ' + n + ' uses {{item}}, so it must be one of the steps a For each step repeats.';
    if (s.kind === 'check') {
      for (const t of [s.yes, s.no]) if (typeof t === 'number' && loopOf(steps, t - 1) !== loop)
        return 'Step ' + n + ' cannot jump ' + (loop ? 'out of' : 'into') + ' the steps a For each step repeats. Jump to the For each step itself instead.';
    }
    if (s.kind === 'approval' && typeof s.no === 'number' && loopOf(steps, s.no - 1) !== loop)
      return 'Step ' + n + ' cannot go ' + (loop ? 'out of' : 'into') + ' the steps a For each step repeats.';
    if (s.kind === 'foreach') {
      if (!Number.isInteger(s.until) || s.until <= n || s.until > steps.length) return 'Step ' + n + ' (For each) needs at least one step after it to repeat.';
      if (loop) return 'Step ' + n + ': a For each step cannot be inside another one.';
    }
    if (!loop) {
      continue;
    }
    // Inside a loop: it runs after the For each step, steps of the loop, or steps the For each step runs after.
    const outside = ancestorsOf(steps, loop - 1);
    const deps = depsOf(steps, i);
    if (!deps.length || deps.some((d) => d !== loop && loopOf(steps, d - 1) !== loop && !outside.has(d)))
      return 'Step ' + n + ' is repeated by step ' + loop + ' (For each), so it can only run after step ' + loop + ' or other steps it repeats.';
    if (!deps.some((d) => d === loop || loopOf(steps, d - 1) === loop))
      return 'Step ' + n + ' is repeated by step ' + loop + ' (For each), so it must run after step ' + loop + ' or a step it repeats.';
  }
}

/** Free links: some step chooses what it runs after. Then every step has its own list and none starts "together". */
export const linked = (steps: WorkflowStep[]) => steps.some((s) => Array.isArray(s.after));

/** The steps (numbers) a step waits for. Without its own list: the step above it, or all of the steps above that start together. */
export function depsOf(steps: WorkflowStep[], i: number): number[] {
  const s = steps[i];
  if (Array.isArray(s?.after)) return s.after;
  if (i <= 0) return [];
  if (together(s)) return depsOf(steps, groupStart(steps, i));
  const first = groupStart(steps, i - 1);
  return Array.from({ length: i - first }, (_, k) => first + k + 1);
}

/** Every step (number) a step waits for, also through others. */
export function ancestorsOf(steps: WorkflowStep[], i: number): Set<number> {
  const seen = new Set<number>();
  const todo = [...depsOf(steps, i)];
  while (todo.length) {
    const n = todo.pop()!;
    if (seen.has(n) || !Number.isInteger(n) || n < 1 || n > i) continue;
    seen.add(n);
    todo.push(...depsOf(steps, n - 1));
  }
  return seen;
}

/** The steps that run after these, also through others; the steps themselves included. */
export function downstream(steps: WorkflowStep[], from: number[]): Set<number> {
  const out = new Set(from);
  for (let n = Math.min(...from) + 1; n <= steps.length; n++) {
    if (!out.has(n) && depsOf(steps, n - 1).some((d) => out.has(d))) out.add(n);
  }
  return out;
}

/** The step {{previous}} means: the one above, or with its own list the last step it runs after. 0: none. */
export function previousOf(steps: WorkflowStep[], i: number): number {
  const s = steps[i];
  if (!Array.isArray(s?.after)) return i;
  return s.after.length ? Math.max(...s.after) : 0;
}

/** Every step with its own list of what it runs after, as it runs now; "together" is then said by the lists. */
export function withLinks(steps: WorkflowStep[]): WorkflowStep[] {
  return steps.map((s, i) => {
    const after = [...depsOf(steps, i)];
    if (s.kind !== 'agent') return { ...s, after };
    const { together: _, ...rest } = s;
    return { ...rest, after };
  });
}

/** How deep a step is in the flow: 0 for those that start with the workflow. */
export function levelsOf(steps: WorkflowStep[]): number[] {
  const level: number[] = [];
  steps.forEach((_, i) => {
    const deps = depsOf(steps, i).filter((d) => d >= 1 && d <= i);
    level[i] = deps.length ? Math.max(...deps.map((d) => level[d - 1])) + 1 : 0;
  });
  return level;
}

/** With free links: every step runs after steps above it, and uses only results and chats of steps it waits for. */
export function linkProblem(steps: WorkflowStep[]): string | undefined {
  if (!linked(steps)) return;
  for (const [i, s] of steps.entries()) {
    const n = i + 1;
    const after = depsOf(steps, i);
    if (after.some((d) => !Number.isInteger(d) || d < 1 || d >= n))
      return 'Step ' + n + ' can only run after steps above it. Move it down, or change what it runs after.';
    const before = ancestorsOf(steps, i);
    const need = (k: number, what: string) => before.has(k) ? undefined : 'Step ' + n + ' uses ' + what + ' of step ' + k + ', so it must run after it. Add step ' + k + ' to its Runs after, or to a step it runs after.';
    let p = s.kind === 'check' ? need(s.source, 'the answer') : s.kind === 'agent' && s.sameAs ? need(s.sameAs, 'the chat')
      : s.kind === 'snapshot' && s.action !== 'create' && s.of ? need(s.of, 'the snapshot') : undefined;
    if (p) return p;
    for (const [, key, k] of templateOf(s).matchAll(templateTokens)) {
      if (runToken(key)) continue;
      const from = k ? Number(k) : previousOf(steps, i);
      if (!from) return 'Step ' + n + ' starts with the workflow, so it has no previous result. Choose what it runs after.';
      p = need(from, 'the result');
      if (p) return p;
    }
    // Two steps in one chat must not run at the same time.
    if (s.kind === 'agent') {
      const root = chatRoot(steps, n);
      for (let k = 1; k < n; k++) {
        if (steps[k - 1].kind === 'agent' && chatRoot(steps, k) === root && !before.has(k))
          return 'Step ' + n + ' and step ' + k + ' use the same chat, so step ' + n + ' must run after step ' + k + '.';
      }
    }
  }
}

/** Field paths: letters, digits, _ and -, separated by dots. */
export const FIELD_RE = /^[\w-]+(?:\.[\w-]+)*$/;

/**
 * The JSON in an answer: all of it, else the last ```json block, else from the first { or [ to the last } or ].
 * Undefined when there is none.
 */
export function jsonOf(text: string): unknown {
  const t = text.trim();
  const tries = [t];
  const blocks = [...t.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gi)];
  if (blocks.length) tries.push(blocks[blocks.length - 1][1]);
  const a = t.search(/[{[]/);
  const b = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
  if (a >= 0 && b > a) tries.push(t.slice(a, b + 1));
  for (const x of tries) {
    try {
      return JSON.parse(x);
    } catch { /* next */ }
  }
  return undefined;
}

/** A field of the JSON in an answer, as text (objects and lists as JSON). Undefined when it is not there. */
export function fieldOf(text: string, path: string): string | undefined {
  let v = jsonOf(text);
  if (v === undefined) return undefined;
  for (const k of path.split('.')) {
    if (v === null || typeof v !== 'object') return undefined;
    v = Array.isArray(v) ? (/^\d+$/.test(k) ? v[Number(k)] : k === 'length' ? v.length : undefined) : (v as Record<string, unknown>)[k];
    if (v === undefined) return undefined;
  }
  return typeof v === 'string' ? v : JSON.stringify(v);
}

/** What a Check does with a value. */
export function compareText(value: string, s: { text: string; negate: boolean; compare?: string }): boolean {
  const c = s.compare ?? 'contains';
  if (c === 'equals') return value.trim().toLowerCase() === s.text.trim().toLowerCase();
  if (c === 'more' || c === 'less') {
    const a = Number(value.trim());
    const b = Number(s.text.trim());
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    return c === 'more' ? a > b : a < b;
  }
  return value.toLowerCase().includes(s.text.toLowerCase()) !== s.negate;
}

/** The words of a Check rule, for the editor and the preview. */
export function ruleText(s: { negate: boolean; compare?: string }) {
  const c = s.compare ?? 'contains';
  return c === 'equals' ? 'equals' : c === 'more' ? 'is more than' : c === 'less' ? 'is less than' : s.negate ? 'does not contain' : 'contains';
}

/** Where a Get data step reads from, in words. */
export function dataText(s: { source: string; target: string; tenant?: string }) {
  if (s.source === 'imon') return 'iMonitoring ' + (s.target.trim() || '…') + (s.tenant ? ' · ' + s.tenant : '');
  if (s.source === 'url') return 'GET ' + (s.target.trim() || '…');
  return 'File ' + (s.target.trim() || '…');
}
export const agentPrompt = (text: string) => /^[-/!]/.test(text) ? 'Task\n' + text : text;

export function previewStep(step: WorkflowStep, number: number, cwd: string, previous?: number) {
  if (step.kind === 'check') {
    const branch = (a: WorkflowAction) => a === 'next' ? 'continue' : a === 'stop' ? 'stop' :
      (a < number ? 'go back to step ' : 'go to step ') + a;
    const limit = typeof step.yes === 'number' || typeof step.no === 'number' ? ' At most ' + step.maxJumps + ' jumps.' : '';
    return 'If ' + (step.field ? 'the field ' + step.field + ' of ' : '') + 'the answer of step ' + step.source + ' ' + ruleText(step) + ' ' +
      '“' + step.text.trim() + '”' + (step.compare === 'more' || step.compare === 'less' ? '' : ' (ignoring case)') + ', ' + branch(step.yes) + '. Otherwise, ' + branch(step.no) + '.' + limit;
  }
  if (step.kind === 'data') return 'Reads ' + dataText(step) + '. Later steps use it as the result of step ' + number + '.';
  // Repeated paths in a received template must not expand without a bound in the renderer.
  let paths = 0;
  const msg = templateOf(step).trim().replace(templateTokens, (_, key, n, field) => {
    const of = field ? 'the field ' + field.slice(1) + ' of ' : '';
    if (/^trigger$/i.test(key)) return '(' + of + 'what started the run goes here)';
    if (/^item$/i.test(key)) return '(' + of + 'the item For each is at goes here)';
    if (key.toLowerCase() !== 'project') return '(' + of + 'the answer of step ' + (n ? Number(n) : previous ?? number - 1) + ' goes here)';
    paths += cwd.length;
    return paths > 20_000 ? '' : cwd || '(project chosen before running)';
  });
  if (paths > 20_000) return 'The project paths alone exceed 20,000 characters. Shorten this message.';
  const fill = (t: string) => t.trim().replace(templateTokens, (_, key, n, field) => {
    const of = field ? 'the field ' + field.slice(1) + ' of ' : '';
    if (/^trigger$/i.test(key)) return '(' + of + 'what started the run)';
    if (/^item$/i.test(key)) return '(' + of + 'the item)';
    if (key.toLowerCase() === 'project') return cwd || '(project)';
    return '(' + of + 'the answer of step ' + (n ? Number(n) : previous ?? number - 1) + ')';
  });
  if (step.kind === 'snapshot') {
    const vm = 'the VM of ' + (fill(step.server) || '…');
    if (step.action === 'create') return 'Makes a Proxmox snapshot of ' + vm + ' (iAgentHub finds the VM on the Proxmox hosts of Server access).' + (step.continueOnError ? ' Goes on if it fails.' : '');
    const of = step.of ? 'the snapshot step ' + step.of + ' made' : '…';
    return (step.action === 'rollback' ? 'Rolls ' + vm + ' back to ' + of + '. What changed on it since then is lost.' : 'Removes ' + of + ' from ' + vm + '.') + (step.continueOnError ? ' Goes on if it fails.' : '');
  }
  if (step.kind === 'foreach')
    return 'For each item of: ' + (fill(step.list) || '…') + '\nRuns step' + (step.until > number + 1 ? 's ' + (number + 1) + ' to ' + step.until : ' ' + (number + 1)) + ' once for each item, one item after another; they use it as {{item}}.' + (step.continueOnError ? ' Goes on with the next item if a step fails.' : ' Stops at the first item that fails.');
  if (step.kind === 'email')
    return 'Sends an email through ' + (step.via === 'gmail' ? 'Gmail' : 'Outlook') + ' to ' + (step.to.trim() || '…') + (step.cc?.trim() ? ', cc ' + step.cc.trim() : '') + '\nSubject: ' + (fill(step.subject) || '…') + '\n\n' + fill(step.message);
  if (step.kind === 'approval') {
    const no = step.no === 'stop' ? 'the run stops' : step.no === 'next' ? 'it goes on anyway' : 'it goes to step ' + step.no;
    return 'Waits for your OK in iAgentHub and on Telegram, at most ' + step.timeout + ' minutes: ' + (fill(step.message) || '…') + '\nIf you say no, or nobody answers in time, ' + no + '.';
  }
  if (step.kind === 'save') return (step.to === 'notes' ? 'Adds a project note: ' : (step.append ? 'Adds to ' : 'Writes ') + (step.path.trim() || '…') + ': ') + msg;
  if (step.kind === 'server') return 'Runs on ' + (fill(step.server) || '…') + ': ' + (fill(step.command) || '…') + (step.continueOnError ? ' Goes on if it fails.' : '');
  if (step.kind === 'http') {
    // Every header it sends, with how long its value is: a value may be a key, so it is not shown here.
    const headers = (step.headers ?? '').split('\n').map((l) => l.trim()).filter(Boolean)
      .map((l) => { const at = l.indexOf(':'); return at < 0 ? l : l.slice(0, at) + ' (value of ' + l.slice(at + 1).trim().length + ' characters)'; });
    return step.method + ' ' + (step.url.trim() || '…') + (headers.length ? '\nHeaders: ' + headers.join(', ') : '') + (msg ? '\nBody: ' + msg : '') + (step.continueOnError ? '\nGoes on if it answers with an error.' : '');
  }
  if (step.kind !== 'agent') return msg;
  const files = step.files?.length ? '\n\nFiles for this task:\n' + step.files.map((f) => '- ' + f).join('\n') : '';
  return agentPrompt(msg) + files + (step.json ? '\n\n' + JSON_ASK : '');
}

/** Added to the task of an agent step that should answer with JSON. */
export const JSON_ASK = 'End your answer with a JSON object in a ```json block, with the fields the next steps need (for example status, count, items).';

function chatRoot(steps: WorkflowStep[], n: number) {
  for (;;) {
    const s = steps[n - 1];
    if (s?.kind !== 'agent' || !s.sameAs || s.sameAs >= n) return n;
    n = s.sameAs;
  }
}

/** Shared by the editor and the main process. A parallel group needs independent chats and inputs. */
export function groupProblem(steps: WorkflowStep[]) {
  for (const [i, s] of steps.entries()) {
    if (s.kind === 'check') {
      for (const target of [s.yes, s.no]) {
        if (typeof target === 'number' && together(steps[target - 1]))
          return 'Step ' + (i + 1) + ' cannot jump into a parallel group. Choose step ' + (groupStart(steps, target - 1) + 1) + ' instead.';
      }
    }
    if (s.kind !== 'agent') continue;
    const ref = s.sameAs && steps[s.sameAs - 1];
    if (ref && ref.kind === 'agent' && ref.peerId !== s.peerId)
      return 'Step ' + (i + 1) + ' must use the same computer as step ' + s.sameAs + '.';
    if (!s.together) continue;
    const first = groupStart(steps, i);
    if (!i || steps[i - 1]?.kind !== 'agent') return 'Only adjacent agent steps can start together.';
    if ((s.sameAs && s.sameAs > first) || steps.slice(first, i).some((_, k) => chatRoot(steps, first + k + 1) === chatRoot(steps, i + 1)))
      return 'Step ' + (i + 1) + ' needs a separate chat to run in parallel.';
    for (const [, token, n] of s.message.matchAll(templateTokens)) {
      if (!runToken(token) && (n ? Number(n) : i) > first)
        return 'Step ' + (i + 1) + ' cannot use an answer from its own parallel group.';
    }
  }
}

/**
 * Preserve the target of an explicit reference when moving or removing a card. Zero marks a missing target.
 * A removed step's own links go to the steps that ran after it, so the flow stays connected.
 */
export function reorderSteps(steps: WorkflowStep[], index: number, to?: number): WorkflowStep[] {
  const order = steps.map((_, i) => i + 1);
  order.splice(index, 1);
  if (to !== undefined) order.splice(to, 0, index + 1);
  const ref = (n: number) => order.indexOf(n) + 1;
  const action = (a: WorkflowAction) => typeof a === 'number' ? ref(a) : a;
  const removed = to === undefined ? depsOf(steps, index) : [];
  const links = (after: number[]) => [...new Set(after.flatMap((d) => d === index + 1 && to === undefined ? removed.map(ref) : [ref(d)]))].filter((d) => d > 0).sort((x, y) => x - y);
  const retarget = (t: string) => t.replace(/\{\{step\s+(\d+)((?:\.[\w-]+)*)\}\}/gi, (_, k, f) => `{{step ${ref(Number(k))}${f}}}`);
  const result = order.map((n, i): WorkflowStep => {
    const old = steps[n - 1];
    const s = Array.isArray(old.after) ? { ...old, after: links(old.after) } : old;
    if (s.kind === 'check') return { ...s, source: ref(s.source), yes: action(s.yes), no: action(s.no) };
    if (s.kind === 'data') return s;
    if (s.kind === 'server') return { ...s, server: retarget(s.server), command: retarget(s.command) };
    if (s.kind === 'http') return s.body === undefined ? s : { ...s, body: retarget(s.body) };
    if (s.kind === 'snapshot') return { ...s, server: retarget(s.server), ...(s.of ? { of: ref(s.of) } : {}) };
    // A removed last step of a loop: the loop ends at the step before it.
    if (s.kind === 'foreach') return { ...s, list: retarget(s.list), until: ref(s.until) || ref(s.until - 1) };
    if (s.kind === 'email') return { ...s, subject: retarget(s.subject), message: retarget(s.message) };
    if (s.kind === 'approval') return { ...s, message: retarget(s.message), no: action(s.no) };
    const message = retarget(s.message);
    // A card only stays linked to a neighbour from its original group.
    const linked = !Array.isArray(s.after) && i > 0 && !/\{\{previous\}\}/i.test(message) &&
      groupStart(steps, n - 1) === groupStart(steps, order[i - 1] - 1);
    return s.kind !== 'agent' ? { ...s, message } : { ...s, message, together: linked || undefined, sameAs: s.sameAs === undefined ? undefined : ref(s.sameAs) };
  });
  for (const s of result) {
    if (s.kind !== 'check') continue;
    for (const target of [s.yes, s.no]) {
      const t = typeof target === 'number' && result[target - 1];
      if (t && t.kind === 'agent') t.together = undefined;
    }
  }
  return result;
}
