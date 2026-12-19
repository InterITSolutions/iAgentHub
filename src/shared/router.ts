import type { AgentChoice, AgentKind, RouterTask } from './types';
import { AGENT_KINDS } from './agents';

export const ROUTER_TASKS: Record<RouterTask, { label: string; description: string; agent: AgentKind }> = {
  review: { label: 'Review', description: 'reviewing changes', agent: 'claude' },
  security: { label: 'Security', description: 'security work', agent: 'codex' },
  tests: { label: 'Tests', description: 'writing or running tests', agent: 'codex' },
  code: { label: 'Code changes', description: 'changing code', agent: 'codex' },
  writing: { label: 'Writing and docs', description: 'writing or editing documentation', agent: 'gemini' },
  ops: { label: 'Operations', description: 'server or operations work', agent: 'claude' },
  research: { label: 'Research', description: 'researching a topic', agent: 'gemini' },
};

export const ROUTER_TASK_KEYS = Object.keys(ROUTER_TASKS) as RouterTask[];

export function cleanRouterPrefs(raw: unknown): Partial<Record<RouterTask, AgentKind>> {
  const clean: Partial<Record<RouterTask, AgentKind>> = {};
  if (!raw || typeof raw !== 'object') return clean;
  const values = raw as Partial<Record<RouterTask, AgentKind>>;
  for (const task of ROUTER_TASK_KEYS) {
    const agent = values[task];
    if (agent && AGENT_KINDS.includes(agent)) clean[task] = agent;
  }
  return clean;
}

/** An explicitly chosen agent can override the role's agent. */
export function chatAgent(explicit?: AgentChoice, role?: AgentKind, fallback: AgentChoice = 'claude'): AgentChoice {
  return explicit ?? role ?? fallback;
}