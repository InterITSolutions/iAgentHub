import fs from 'node:fs';
import type { AgentKind, HubSession } from '../shared/types';
import { AGENT_LABEL } from '../shared/agents';
import { parseCodexLine } from './codex';
import { geminiTurns } from './gemini';
import { readAllOf } from './talk';

/**
 * When a usage limit stops an agent, its work can go on with another agent right away instead of waiting.
 * The stopped agent can not write a handover any more, so iAgentHub makes one from its conversation file:
 * what the user asked, in order, the agent's last answers and the files it changed. The new agent reads
 * the project notes and the files itself to see where things stand.
 */

type Turn = { who: 'user' | 'agent'; text: string };

const MAX_READ = 6 * 1024 * 1024;

function tail(file: string, max = MAX_READ): string {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, max);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const s = buf.toString('utf8');
    return len < size ? s.slice(s.indexOf('\n') + 1) : s;
  } catch {
    return '';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function head(file: string, max = 512 * 1024): string {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(max);
    const n = fs.readSync(fd, buf, 0, max, 0);
    return buf.subarray(0, n).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Text a person wrote or the agent answered; tool calls, tool results and notes of the program itself are left out. */
function claudeText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((p) => p && typeof p === 'object' && (p as { type?: string }).type === 'text')
    .map((p) => String((p as { text?: string }).text ?? ''))
    .join('\n');
}

const notOwnWords = (t: string) => !t.trim() || /^\s*<(system-reminder|command-|local-command|task-notification|user-prompt-submit-hook)/.test(t) || t.startsWith('Caveat:');

function claudeTurns(text: string): Turn[] {
  const out: Turn[] = [];
  for (const line of text.split('\n')) {
    if (!line.includes('"message"')) continue;
    try {
      const o = JSON.parse(line) as { type?: string; isMeta?: boolean; isSidechain?: boolean; message?: { role?: string; content?: unknown } };
      if (o.isMeta || o.isSidechain || (o.type !== 'user' && o.type !== 'assistant')) continue;
      const t = claudeText(o.message?.content).trim();
      if (notOwnWords(t)) continue;
      out.push({ who: o.type === 'user' ? 'user' : 'agent', text: t });
    } catch {
      /* cut line */
    }
  }
  return out;
}

function codexTurns(text: string): Turn[] {
  const out: Turn[] = [];
  for (const line of text.split('\n')) {
    const e = parseCodexLine(line);
    if (!e?.text || e.sub) continue;
    if (e.kind === 'prompt' && !notOwnWords(e.text)) out.push({ who: 'user', text: e.text });
    else if (e.kind === 'answer') out.push({ who: 'agent', text: e.text });
  }
  return out;
}

function turnsOf(s: HubSession): { first?: string; turns: Turn[] } {
  const file = s.transcriptPath;
  if (!file || !fs.existsSync(file)) return { turns: [] };
  const agent = s.agent ?? 'claude';
  if (agent === 'gemini') {
    const t = geminiTurns(file, MAX_READ).map((x): Turn => ({ who: x.who === 'user' ? 'user' : 'agent', text: x.text }));
    return { turns: t };
  }
  const parse = agent === 'codex' ? codexTurns : claudeTurns;
  const turns = parse(tail(file));
  // The first request names the goal; in a long conversation it is far before the end.
  const first = parse(head(file)).find((t) => t.who === 'user')?.text;
  return { first, turns };
}

const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);

/** The first message of the agent that takes the work over. */
export function limitHandoverPrompt(s: HubSession, to: AgentKind): string {
  const from = AGENT_LABEL[s.agent ?? 'claude'];
  const { first, turns } = turnsOf(s);
  const asks = turns.filter((t) => t.who === 'user');
  const answers = turns.filter((t) => t.who === 'agent');
  const parts: string[] = [];
  parts.push(
    `This continues work that ${from} was doing in this project until its usage limit stopped it${s.limit?.until ? ` (over at ${new Date(s.limit.until).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })})` : ''}. ` +
      `${from} could not write a handover any more, so iAgentHub made this one from its conversation.`,
  );
  if (first) parts.push(`The first request of the conversation:\n${cut(first, 3000)}`);
  if (asks.length) {
    const last = asks.slice(-25);
    parts.push(`What the user asked, in order${asks.length > last.length ? ` (the last ${last.length})` : ''}:\n${last.map((t) => `- ${cut(t.text.replace(/\s+/g, ' '), 900)}`).join('\n')}`);
  }
  if (answers.length) {
    const last = answers.slice(-5);
    let budget = 12_000;
    const shown: string[] = [];
    for (const a of [...last].reverse()) {
      const t = cut(a.text, 4000);
      if (budget - t.length < 0) break;
      budget -= t.length;
      shown.unshift(t);
    }
    parts.push(`The last answers of ${from}, oldest first:\n${shown.map((t) => `---\n${t}`).join('\n')}`);
  }
  const files = (s.changedFiles ?? []).slice(0, 40).map((f) => f.path);
  if (turns.length) parts.push(readAllOf(s.id));
  if (files.length) parts.push(`Files ${from} created or changed in this conversation, newest first:\n${files.map((f) => `- ${f}`).join('\n')}`);
  if (!first && !turns.length) parts.push(`The conversation of ${from} could not be read; ask the user what the work is.`);
  parts.push(
    '---\n' +
      `Before you do anything, read the project notes, and look at the files and at git status and git diff (if it is a Git project) to see how far ${from} got: its last step may be half done. ` +
      `Then say in two sentences where things stand and continue with the next step the user asked for. If it is not clear what that is, ask the user. ${AGENT_LABEL[to]} is you.`,
  );
  return parts.join('\n\n').slice(0, 40_000);
}
