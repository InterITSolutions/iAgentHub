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

/** {{project}}, {{previous}}, {{step 2}}, and a JSON field of an answer: {{previous.status}}, {{step 2.items.0.name}}. */
export const templateTokens = /\{\{(project|previous|step\s+(\d+))((?:\.[\w-]+)*)\}\}/gi;

/** Steps whose result later steps can use: an agent's answer, data that was read. */
export const hasResult = (s?: WorkflowStep) => s?.kind === 'agent' || s?.kind === 'data';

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

export function previewStep(step: WorkflowStep, number: number, cwd: string) {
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
  const msg = step.message.trim().replace(templateTokens, (_, key, n, field) => {
    if (key.toLowerCase() !== 'project') return '(' + (field ? 'the field ' + field.slice(1) + ' of ' : '') + 'the answer of step ' + (n ? Number(n) : number - 1) + ' goes here)';
    paths += cwd.length;
    return paths > 20_000 ? '' : cwd || '(project chosen before running)';
  });
  if (paths > 20_000) return 'The project paths alone exceed 20,000 characters. Shorten this message.';
  if (step.kind === 'save') return (step.to === 'notes' ? 'Adds a project note: ' : (step.append ? 'Adds to ' : 'Writes ') + (step.path.trim() || '…') + ': ') + msg;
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
      if (token.toLowerCase() !== 'project' && (n ? Number(n) : i) > first)
        return 'Step ' + (i + 1) + ' cannot use an answer from its own parallel group.';
    }
  }
}

/** Preserve the target of an explicit reference when moving or removing a card. Zero marks a missing target. */
export function reorderSteps(steps: WorkflowStep[], index: number, to?: number): WorkflowStep[] {
  const order = steps.map((_, i) => i + 1);
  order.splice(index, 1);
  if (to !== undefined) order.splice(to, 0, index + 1);
  const ref = (n: number) => order.indexOf(n) + 1;
  const action = (a: WorkflowAction) => typeof a === 'number' ? ref(a) : a;
  const result = order.map((n, i) => {
    const s = steps[n - 1];
    if (s.kind === 'check') return { ...s, source: ref(s.source), yes: action(s.yes), no: action(s.no) };
    if (s.kind === 'data') return s;
    const message = s.message.replace(/\{\{step\s+(\d+)((?:\.[\w-]+)*)\}\}/gi, (_, k, f) => `{{step ${ref(Number(k))}${f}}}`);
    // A card only stays linked to a neighbour from its original group.
    const linked = i > 0 && !/\{\{previous\}\}/i.test(message) &&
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
