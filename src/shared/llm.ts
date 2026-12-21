/** "llm:<id>" in a model field: the chat runs Claude Code with an own LLM (Settings → Own LLM) instead of Anthropic's models. */
export const LLM_PREFIX = 'llm:';

/** The own LLM's id in a model field, or undefined for any other model. */
export function llmIdOf(model?: string): string | undefined {
  if (!model?.startsWith(LLM_PREFIX)) return undefined;
  const id = model.slice(LLM_PREFIX.length);
  return /^[a-f0-9]{8}$/.test(id) ? id : undefined;
}
