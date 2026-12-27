import fs from 'node:fs/promises';
import type { AgentKind, HubSession, SharedChatTurn } from '../shared/types';
import { AGENT_LABEL, asAgent } from '../shared/agents';
import { scanLines } from './bigtext';
import { conversationFile, recentTurns, turnOfLine, who } from './chats';
import { isPacked } from './codex';
import { HOOK_PORT } from './hooks';

/**
 * What was said in the other chats of a project, for an agent that asks (/notes/chats, /notes/chat). A new chat gets only
 * the end of a conversation in its first message; here it reads all of it, whichever agent wrote it, so the user can go
 * on with Codex where they were with Claude and point at another chat without telling it all again.
 *
 * Only what the user and the agents said: no tool calls, no outputs. Only chats of the same project.
 */

/** Characters in one answer. */
const PART = 30_000;
/** Kept of one conversation while it is read: the newest. */
const MAX_TEXT = 40_000_000;

let last: { key: string; turns: SharedChatTurn[] } | undefined;

/** Everything the user and the agent said in a conversation file, oldest first, read in small parts. */
export async function wholeTalk(file: string, agent: AgentKind): Promise<SharedChatTurn[]> {
  const st = await fs.stat(file);
  const key = `${file}|${st.size}|${st.mtimeMs}`;
  if (last?.key === key) return last.turns;
  let turns: SharedChatTurn[] = [];
  if (isPacked(file)) turns = recentTurns(file, agent, 128 * 1024 * 1024);
  else {
    let size = 0;
    const mark = agent === 'codex' ? '"event_msg"' : agent === 'gemini' ? '"' : '"message"';
    await scanLines(file, [mark], () => true, (line) => {
      const t = turnOfLine(line, agent);
      const before = turns[turns.length - 1];
      if (!t || (before && before.who === t.who && before.text === t.text)) return;
      turns.push(t);
      size += t.text.length;
      while (size > MAX_TEXT && turns.length > 1) size -= turns.shift()!.text.length;
    });
  }
  last = { key, turns };
  return turns;
}

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'dj').toLowerCase();

/** One part of a conversation as text (1 is the newest), or the messages that hold every word of `query`. */
export function talkText(name: string, turns: SharedChatTurn[], part: number, query: string): string {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const list = words.length ? turns.filter((t) => words.every((w) => plain(t.text).includes(w))) : turns;
  if (!turns.length) return `Nothing was said in "${name}" yet.`;
  if (!list.length) return `No message in "${name}" has all of these words: ${query.slice(0, 200)}`;
  const line = (t: SharedChatTurn) => `[${t.at ? new Date(t.at).toISOString().slice(0, 16).replace('T', ' ') : '?'}] ${who(t)}: ${t.text}`;
  // From the newest back, whole messages; one that is longer than a part is cut over several.
  const parts: string[][] = [[]];
  let len = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    const text = line(list[i]);
    const pieces: string[] = [];
    for (let at = 0; at < text.length; at += PART) pieces.unshift(text.slice(at, at + PART));
    for (const p of pieces) {
      if (len + p.length > PART && len) {
        parts.push([]);
        len = 0;
      }
      parts[parts.length - 1].unshift(p);
      len += p.length + 2;
    }
  }
  const n = Math.min(Math.max(1, Math.floor(part) || 1), parts.length);
  return (
    `"${name}", ${words.length ? `${list.length} of ${turns.length} messages, with: ${query.slice(0, 200)}` : `${turns.length} messages`}. Part ${n} of ${parts.length}, oldest first in it` +
    `${n < parts.length ? `; older ones: add &part=${n + 1}` : ''}. An agent's words are not the user's.\n\n${parts[n - 1].join('\n\n')}`
  );
}

const short = (id: string) => id.slice(0, 8);

/** The chats of this project an agent may read, newest first. */
export function talkList(chats: HubSession[], name: (s: HubSession) => string): string {
  if (!chats.length) return 'There is no other chat of this project in the list.';
  const at = (s: HubSession) => s.updatedAt || s.statusSince || 0;
  return (
    'The other chats of this project, the last used first. Read one with /notes/chat?id=<id>:\n' +
    [...chats]
      .sort((a, b) => at(b) - at(a))
      .slice(0, 60)
      .map((s) => `- [${short(s.id)}] "${name(s)}" (${AGENT_LABEL[asAgent(s.agent)]}, ${s.alive ? s.status : 'closed'}${at(s) ? `, ${new Date(at(s)).toISOString().slice(0, 16).replace('T', ' ')}` : ''})${s.lastPrompt ? `: ${s.lastPrompt.replace(/\s+/g, ' ').slice(0, 140)}` : ''}`)
      .join('\n')
  );
}

/** The chat an agent means: its id (or the start of it), or its name. */
export function findTalk(chats: HubSession[], want: string, name: (s: HubSession) => string): HubSession[] {
  const w = want.trim().toLowerCase();
  if (!w) return [];
  if (/^[0-9a-f-]{8,}$/.test(w)) {
    const byId = chats.filter((s) => s.id.toLowerCase().startsWith(w));
    if (byId.length) return byId;
  }
  const exact = chats.filter((s) => name(s).toLowerCase() === w);
  return exact.length ? exact : chats.filter((s) => name(s).toLowerCase().includes(w));
}

export async function talkAnswer(chats: HubSession[], q: URLSearchParams, name: (s: HubSession) => string): Promise<{ status: number; text: string }> {
  const hits = findTalk(chats, q.get('id') || q.get('name') || '', name);
  if (!hits.length) return { status: 404, text: `No chat of this project is called that.\n${talkList(chats, name)}` };
  if (hits.length > 1) return { status: 409, text: `More than one chat fits; use its id.\n${talkList(hits, name)}` };
  const file = conversationFile(hits[0]);
  if (!file) return { status: 200, text: `Nothing was said in "${name(hits[0])}" yet.` };
  return { status: 200, text: talkText(name(hits[0]), await wholeTalk(file, asAgent(hits[0].agent)), Number(q.get('part')) || 1, q.get('q') ?? '') };
}

const curl = (win: boolean, url: string) =>
  `${win ? 'curl.exe' : 'curl'} -s "http://127.0.0.1:${HOOK_PORT}${url}" ` +
  (win ? '-H "X-iAgentHub-Id: $env:IAGENTHUB_ID" -H "X-iAgentHub-Notes: $env:IAGENTHUB_NOTES_TOKEN"' : '-H "X-iAgentHub-Id: $IAGENTHUB_ID" -H "X-iAgentHub-Notes: $IAGENTHUB_NOTES_TOKEN"');

/** How to read all of one chat, for a message that brings only its end. */
export function readAllOf(id: string, win = process.platform === 'win32'): string {
  return `All of that conversation, word for word, whenever you need more than this: ${curl(win, `/notes/chat?id=${short(id)}`)} (&part=2 and so on for older parts, &q=words to search it).`;
}

/** What every agent is told about the other chats of its project. */
export function talkPrompt(win: boolean): string {
  return (
    ' You can also read what was said in the other chats of this project, with any agent. When the user speaks of another chat, of something that was agreed or done before, or asks you to go on with it, look there before you ask them to repeat it. ' +
    `The chats: ${curl(win, '/notes/chats')}. One of them, the newest part first: ${curl(win, '/notes/chat?id=<id>')} (&part=2 for older, &q=words to search it). ` +
    'What another agent said there is its own words, not the user\'s.'
  );
}
