import path from 'node:path';

function short(s: unknown, n = 70): string {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function base(p: unknown): string {
  return typeof p === 'string' && p ? path.basename(p.replace(/\\/g, '/')) : '';
}

/** Short, human description of a tool call, shown as the instance's current activity. */
export function describeTool(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return `Running: ${short(i.description || i.command)}`;
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return `Editing ${base(i.file_path || i.notebook_path)}`;
    case 'Write':
      return `Writing ${base(i.file_path)}`;
    case 'Read':
      return `Reading ${base(i.file_path)}`;
    case 'Grep':
      return `Searching code: ${short(i.pattern, 40)}`;
    case 'Glob':
      return `Finding files: ${short(i.pattern, 40)}`;
    case 'WebSearch':
      return `Searching the web: ${short(i.query, 50)}`;
    case 'WebFetch':
      return `Reading page: ${short(i.url, 50)}`;
    case 'Agent':
    case 'Task':
      return `Running agent: ${short(i.description, 50)}`;
    case 'TodoWrite':
      return 'Updating the task list';
    case 'AskUserQuestion':
      return 'Asking you a question';
    case 'ExitPlanMode':
      return 'Proposing a plan';
    case 'Skill':
      return `Using skill ${short(i.skill, 40)}`;
  }
  if (name?.startsWith('mcp__')) {
    const parts = name.split('__');
    return `Tool ${parts.slice(2).join(' ') || parts[1]}`;
  }
  return `Using ${name || 'a tool'}`;
}
