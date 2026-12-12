import type { AgentKind } from './types';

/** Every agent iAgentHub can run. A new model or provider is added here, and choices per server or tenant offer it. */
export const AGENT_KINDS: AgentKind[] = ['claude', 'codex'];

/** Short names for buttons. */
export const AGENT_LABEL: Record<AgentKind, string> = { claude: 'Claude', codex: 'Codex' };

/** Full names for sentences. */
export const AGENT_NAME: Record<AgentKind, string> = { claude: 'Claude Code', codex: 'Codex' };

/** Only known agents, each once, in the usual order. */
export function knownAgents(a: unknown): AgentKind[] {
  return Array.isArray(a) ? AGENT_KINDS.filter((k) => a.includes(k)) : [];
}
