import type { AgentKind, RoutePreview, RouterTask, UsageState, UsageWindow } from '../shared/types';
import { AGENT_KINDS, AGENT_LABEL } from '../shared/agents';
import { ROUTER_TASKS } from '../shared/router';

type Availability = Partial<Record<AgentKind, boolean>>;
export type RouterResult = 'done' | 'stopped';
type Counts = Record<RouterResult, number>;
export type RouterHistory = Partial<Record<AgentKind, Counts>>;

// First match wins. Put specific tasks before broad code-change words.
const keywords: [RouterTask, RegExp][] = [
  ['security', /\b(security|vulnerabil\w*|sicherheit\w*|schwachstell\w*|bezbednos\w*|sigurnos\w*|ranjiv\w*)\b/],
  ['review', /\b(review\w*|code ?review|begutacht\w*|pruf\w*|codepruf\w*|pregled\w*|recenzi\w*|revidir\w*)\b/],
  ['tests', /\b(tests?|testing|test(suite|fall|falle|en|et|abdeckung)|testir\w*|testov\w*|pytest|jest|vitest)\b/],
  ['ops', /\b(ops|devops|deploy\w*|server\w*|backup\w*|rollout\w*|bereitstell\w*|sicherung\w*|odrzavan\w*|postav\w* na server)\b/],
  ['writing', /\b(docs|documentation|readme|copywriting|proofread\w*|draft\w*|writing|dokument\w*|verfass\w*|schreib\w*|napis\w*|tekst\w*|uputstv\w*)\b/],
  ['research', /\b(research\w*|web|look up|investigat\w*|recherch\w*|nachschlag\w*|forsch\w*|istraz\w*|pretraz\w*)\b/],
  ['code', /\b(refactor\w*|implement\w*|bug\w*|fix\w*|code|coding|programmier\w*|quellcode\w*|fehler\w*|uberarbeit\w*|kod\w*|isprav\w*|poprav\w*|preprav\w*|izmen\w*)\b/],
];

const cyrillic = 'абвгдђежзијклљмнњопрстћуфхцчџш';
const latin = 'a b v g d dj e z z i j k l lj m n nj o p r s t c u f h c c dz s'.split(' ');

export function detectRouterTask(prompt: string): RouterTask | undefined {
  const text = prompt.toLowerCase().replace(/[а-шђјљњћџ]/g, (c) => latin[cyrillic.indexOf(c)] ?? c)
    .normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss');
  return keywords.find(([, words]) => words.test(text))?.[0];
}

const NEAR_LIMIT = 85;

function limitLoad(usage: UsageState, agent: AgentKind, now: number) {
  const limits = agent === 'claude' ? usage : usage[agent];
  const windows: [string, UsageWindow | undefined][] = [['5-hour', limits?.fiveHour], ['weekly', limits?.week]];
  let highest: { used: number; label: string } | undefined;
  for (const [label, w] of windows) {
    if (!w || w.resetsAt <= now || !Number.isFinite(w.used)) continue;
    if (!highest || w.used > highest.used) highest = { used: w.used, label };
  }
  return highest;
}

/** How much of its fullest plan limit an agent used; undefined when it is not known. */
export const limitUsed = (usage: UsageState, agent: AgentKind, now = Date.now()) => limitLoad(usage, agent, now)?.used;

function previousResults(history: RouterHistory, agent: AgentKind): number {
  const counts = history[agent];
  if (!counts) return 0.5;
  // A small number of observed outcomes should have a small effect.
  return (counts.done + 1) / (counts.done + counts.stopped + 2);
}

export function routeAgent({
  prompt, available, usage, preferences = {}, history = {}, now = Date.now(),
}: {
  prompt: string;
  available: Availability;
  usage: UsageState;
  preferences?: Partial<Record<RouterTask, AgentKind>>;
  history?: RouterHistory;
  now?: number;
}): RoutePreview {
  const task = detectRouterTask(prompt);
  const preferred = task ? preferences[task] ?? ROUTER_TASKS[task].agent : undefined;
  const candidates = AGENT_KINDS.filter((agent) => available[agent]).map((agent) => {
    const limit = limitLoad(usage, agent, now);
    return { agent, limit, used: limit?.used ?? 50, near: (limit?.used ?? 0) >= NEAR_LIMIT, results: previousResults(history, agent) };
  });
  const eligible = candidates.filter((c) => (c.limit?.used ?? 0) < 100);
  if (!eligible.length) {
    return { agent: null, reason: candidates.length
      ? 'Auto: All signed-in agents have reached a usage limit.'
      : 'Auto: No installed, signed-in agent was found.' };
  }

  eligible.sort((a, b) => Number(a.near) - Number(b.near)
    || (!a.near ? Number(b.agent === preferred) - Number(a.agent === preferred) : 0)
    || a.used - b.used || b.results - a.results);
  const [picked, next] = eligible;
  const preference = candidates.find((c) => c.agent === preferred);
  const limitText = (a: typeof picked) => a.limit
    ? `${AGENT_LABEL[a.agent]} has used ${Math.floor(a.limit.used)}% of its ${a.limit.label} limit.` : '';
  const why: string[] = [];
  if (task) why.push(`The task looks like ${ROUTER_TASKS[task].description}.`);
  if (picked.agent === preferred && !picked.near) {
    why.push(`${AGENT_LABEL[picked.agent]} is preferred for this task.`);
  } else if (preferred && !preference) {
    why.push(`${AGENT_LABEL[preferred]} is missing or its sign-in could not be confirmed.`);
  } else if (preference?.near && preference.agent !== picked.agent) {
    why.push(limitText(preference));
  }
  if (picked.near) why.push(limitText(picked));
  if (!next) why.push('It is the only signed-in agent with room left.');
  else if (picked.agent !== preferred || picked.near) {
    const blocked = candidates.find((c) => c.agent !== preference?.agent && (c.limit?.used ?? 0) >= 100);
    if (blocked) why.push(limitText(blocked));
    if (picked.near !== next.near || picked.used < next.used) {
      why.push(picked.limit && next.limit ? 'It has more room in its limits.' : 'Auto ranks an agent at 50% when both of its usage windows are unknown.');
    } else if (picked.results > next.results) {
      why.push('It has a better completion record for this project.');
    } else {
      why.push('The top choices are tied, so Auto uses the default agent order.');
    }
  }
  return { agent: picked.agent, reason: `Auto: ${AGENT_LABEL[picked.agent]}. ${why.join(' ')}` };
}

export function confirmRoute(route: RoutePreview, expected?: AgentKind): AgentKind {
  if (!route.agent) throw new Error(route.reason);
  if (route.agent !== expected) throw new Error(`Auto's choice changed. ${route.reason} Review it and press Start again.`);
  return route.agent;
}

export class RouterAvailability {
  private cached?: { at: number; available: Availability };
  private pending?: Promise<Availability>;

  constructor(private probes: Record<AgentKind, () => Promise<boolean>>) {}

  read(fresh = false): Promise<Availability> {
    if (this.pending) return this.pending;
    if (!fresh && this.cached && Date.now() - this.cached.at < 15_000) return Promise.resolve(this.cached.available);
    this.pending = Promise.all(AGENT_KINDS.map(async (agent) => {
      try { return [agent, await this.probes[agent]()] as const; }
      catch { return [agent, false] as const; }
    })).then((entries) => {
      const available = Object.fromEntries(entries);
      this.cached = { at: Date.now(), available };
      return available;
    }).finally(() => { this.pending = undefined; });
    return this.pending;
  }
}