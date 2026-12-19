import type { AgentChoice, AgentKind } from './types';

/** Every agent iAgentHub can run. A new model or provider is added here, and choices per server or tenant offer it. */
export const AGENT_KINDS: AgentKind[] = ['claude', 'codex', 'gemini'];

/** Short names for buttons. */
export const AGENT_LABEL: Record<AgentKind, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' };

export function agentChoiceLabel(agent: AgentChoice): string {
  return agent === 'auto' ? 'Auto' : AGENT_LABEL[agent];
}

/** Full names for sentences. */
export const AGENT_NAME: Record<AgentKind, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini (Antigravity)' };

/** Two letters for small badges. */
export const AGENT_SHORT: Record<AgentKind, string> = { claude: 'Cl', codex: 'Cx', gemini: 'Gm' };

/** Who makes it, for tooltips. */
export const AGENT_MAKER: Record<AgentKind, string> = { claude: 'Claude Code', codex: 'OpenAI Codex', gemini: 'Google Antigravity CLI (Gemini)' };

/** The agent a saved or sent value names; anything else is the fallback (Claude Code, as before there was a choice). */
export function asAgent(a: unknown, fallback: AgentKind = 'claude'): AgentKind {
  return typeof a === 'string' && (AGENT_KINDS as string[]).includes(a) ? (a as AgentKind) : fallback;
}

/** Only known agents, each once, in the usual order. */
export function knownAgents(a: unknown): AgentKind[] {
  return Array.isArray(a) ? AGENT_KINDS.filter((k) => a.includes(k)) : [];
}
