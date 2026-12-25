import fs from 'node:fs';

/**
 * What a chat is told when iAgentHub was closed in the middle of its work and opened it again. It says nothing the user
 * did not: a question or a permission that was open is asked again, and nothing is done twice unseen.
 */
export const GO_ON =
  'From iAgentHub, not typed by the user: iAgentHub was closed and has opened this chat again, so your work here was cut off, and commands and agents running in the background have stopped. ' +
  'Continue where you left off. First check what is already done, so that nothing is done twice (for example a push, a message or a change on a server). ' +
  'This is no approval: if you were waiting for an answer or a permission, ask for it again. If nothing is left to do, say so in one line.';

/** The same for a chat that was taken over from another computer in the middle of its work. */
export const movedOn = (from: string) =>
  `From iAgentHub, not typed by the user: this chat was open on ${from} and now goes on on this computer, so your work there was cut off, and commands and agents running in the background have stopped. ` +
  'The project may be in another folder here than the paths above say: use the folder you are in now. iAgentHub committed and pushed nothing for this. In a folder without Git, files changed there may not be here yet: look before you rely on them. ' +
  'Continue where you left off. First check what is already done, so that nothing is done twice (for example a push, a message or a change on a server). ' +
  'This is no approval: if you were waiting for an answer or a permission, ask for it again. If nothing is left to do, say so in one line.';

/** Only the end of a long conversation is read. */
const TAIL = 16 * 1024 * 1024;
const OVER = /<status>\s*(completed|failed|killed|stopped)\s*<\/status>/;

/**
 * Work in the background (commands, monitors, agents) that Claude started in this conversation and never heard the end
 * of. Claude Code writes the start as the result of the call and the end as a message to Claude. What is only in its
 * waiting line ("queue-operation") did not reach Claude yet, such as the end of everything when the app closes.
 */
export function openTasks(jsonl: string): string[] {
  const open = new Set<string>();
  for (const line of jsonl.split('\n')) {
    if (!line.includes('task-notification') && !line.includes('toolUseResult')) continue;
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!o || o.isSidechain === true) continue;
    const r = o.toolUseResult as Record<string, unknown> | undefined;
    if (r && typeof r === 'object') {
      const async = r.isAsync === true || r.status === 'async_launched';
      // A plain taskId is also an entry of Claude's to-do list; a monitor has a time limit with it.
      const id = r.backgroundTaskId ?? (async ? (r.agentId ?? r.taskId) : 'timeoutMs' in r ? r.taskId : undefined);
      if (typeof id === 'string' && id) open.add(id);
      // Claude stopped it itself.
      const ended = r.task_id ?? r.shell_id;
      if (typeof ended === 'string' && /stopped|killed/i.test(String(r.message ?? ''))) open.delete(ended);
      continue;
    }
    const att = o.attachment as { type?: string; prompt?: unknown } | undefined;
    const content = o.type === 'user' ? (o.message as { content?: unknown } | undefined)?.content : att?.type === 'queued_command' ? att.prompt : undefined;
    const texts = typeof content === 'string' ? [content] : Array.isArray(content) ? content.map((x: { type?: string; text?: unknown }) => (x?.type === 'text' ? String(x.text ?? '') : '')) : [];
    for (const t of texts) {
      for (const m of t.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
        const id = /<task-id>\s*([^<\s]+)\s*<\/task-id>/.exec(m[1])?.[1];
        if (id && OVER.test(m[1])) open.delete(id);
      }
    }
  }
  return [...open];
}

/** Whether work in the background was still open in this Claude conversation. */
export async function hasOpenTasks(file: string): Promise<boolean> {
  let h: fs.promises.FileHandle | undefined;
  try {
    h = await fs.promises.open(file, 'r');
    const { size } = await h.stat();
    const n = Math.min(size, TAIL);
    const buf = Buffer.alloc(n);
    await h.read(buf, 0, n, size - n);
    return openTasks(buf.toString('utf8')).length > 0;
  } catch {
    return false;
  } finally {
    await h?.close().catch(() => {});
  }
}
