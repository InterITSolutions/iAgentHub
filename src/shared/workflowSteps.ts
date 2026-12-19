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

export const templateTokens = /\{\{(project|previous|step\s+(\d+))\}\}/gi;
export const agentPrompt = (text: string) => /^[-/!]/.test(text) ? 'Task\n' + text : text;

export function previewStep(step: WorkflowStep, number: number, cwd: string) {
  if (step.kind === 'check') {
    const branch = (a: WorkflowAction) => a === 'next' ? 'continue' : a === 'stop' ? 'stop' :
      (a < number ? 'go back to step ' : 'go to step ') + a;
    const limit = typeof step.yes === 'number' || typeof step.no === 'number' ? ' At most ' + step.maxJumps + ' jumps.' : '';
    return 'If the answer of step ' + step.source + (step.negate ? ' does not contain ' : ' contains ') +
      '“' + step.text.trim() + '” (ignoring case), ' + branch(step.yes) + '. Otherwise, ' + branch(step.no) + '.' + limit;
  }
  // Repeated paths in a received template must not expand without a bound in the renderer.
  let paths = 0;
  const msg = step.message.trim().replace(templateTokens, (_, key, n) => {
    if (key.toLowerCase() !== 'project') return '(the answer of step ' + (n ? Number(n) : number - 1) + ' goes here)';
    paths += cwd.length;
    return paths > 20_000 ? '' : cwd || '(project chosen before running)';
  });
  if (paths > 20_000) return 'The project paths alone exceed 20,000 characters. Shorten this message.';
  return step.kind === 'agent' ? agentPrompt(msg) : msg;
}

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
    const message = s.message.replace(/\{\{step\s+(\d+)\}\}/gi, (_, k) => `{{step ${ref(Number(k))}}}`);
    // A card only stays linked to a neighbour from its original group.
    const linked = i > 0 && !/\{\{previous\}\}/i.test(message) &&
      groupStart(steps, n - 1) === groupStart(steps, order[i - 1] - 1);
    return s.kind === 'notify' ? { ...s, message } : { ...s, message, together: linked || undefined, sameAs: s.sameAs === undefined ? undefined : ref(s.sameAs) };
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
