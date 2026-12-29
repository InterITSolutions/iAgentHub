import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import type { Readable } from 'node:stream';
import zlib from 'node:zlib';
import type { AgentKind, HubSession, SharedChatTurn } from '../shared/types';
import { AGENT_LABEL, asAgent } from '../shared/agents';
import { conversationFile, turnOfLine, who } from './chats';
import { isPacked } from './codex';
import { HOOK_PORT } from './hooks';

/**
 * What was said in the other chats of a project, for an agent that asks (/notes/chats, /notes/chat). A new chat gets only
 * the end of a conversation in its first message; here it reads all of it, whichever agent wrote it, so the user can go
 * on with Codex where they were with Claude and point at another chat without telling it all again.
 *
 * Only what the user and the agents said: no tool calls, no outputs. Its own project unless it names another one, which
 * it is told to do only when the user speaks of that project ("we solved this in …").
 */

/** Characters in one answer. */
const PART = 30_000;
/** Kept of one conversation while it is read: the newest. */
const MAX_TEXT = 40_000_000;

/** The longest text JavaScript can hold is a little over this; no message comes near it. */
const MAX_LINE = 500_000_000;

/**
 * Every message of a conversation, oldest first, however big the file or one entry in it (a picture) is: read as a stream,
 * also a packed one, so only one entry is in memory at a time. Returns what could not be read, in words; '' when all was.
 */
async function eachTurn(file: string, agent: AgentKind, onTurn: (t: SharedChatTurn) => void): Promise<string> {
  const mark = agent === 'codex' ? '"event_msg"' : agent === 'gemini' ? '"' : '"message"';
  let before: SharedChatTurn | undefined;
  let long = 0;
  const take = (b: Buffer) => {
    if (!b.includes(mark)) return;
    if (b.length > MAX_LINE) {
      long++;
      return;
    }
    const t = turnOfLine(b.toString('utf8'), agent);
    if (!t || (before && before.who === t.who && before.text === t.text)) return;
    before = t;
    onTurn(t);
  };
  const src = createReadStream(file, { highWaterMark: 1024 * 1024 });
  let from: Readable = src;
  if (isPacked(file)) {
    const open = zlib.createZstdDecompress();
    src.on('error', (e) => open.destroy(e));
    from = src.pipe(open);
  }
  let rest: Buffer[] = [];
  let read = 0;
  try {
    for await (const part of from as AsyncIterable<Buffer>) {
      read += part.length;
      let at = 0;
      for (let nl = part.indexOf(10); nl >= 0; nl = part.indexOf(10, at)) {
        const end = part.subarray(at, nl);
        take(rest.length ? Buffer.concat([...rest, end]) : end);
        rest = [];
        at = nl + 1;
      }
      if (at < part.length) rest.push(part.subarray(at));
      // Other work gets its turn in between.
      await new Promise((r) => setImmediate(r));
    }
    if (rest.length) take(Buffer.concat(rest));
  } catch (e) {
    src.destroy();
    return read ? `the file is damaged after a part of it, so what comes after that is not here (${(e as Error).message.slice(0, 100)})` : `the conversation could not be read (${(e as Error).message.slice(0, 100)})`;
  }
  return long ? `${long} entr${long === 1 ? 'y is' : 'ies are'} too big to read` : '';
}

export type Talk = {
  turns: SharedChatTurn[];
  /** What of it is not in `turns`, in words; empty when all of it is. */
  missing: string;
  /** How many messages the conversation has, when `turns` are only the ones that were looked for. */
  total?: number;
};
let last: { key: string; talk: Talk } | undefined;

/** Everything the user and the agent said in a conversation file, oldest first. */
export async function wholeTalk(file: string, agent: AgentKind, max = MAX_TEXT): Promise<Talk> {
  const st = await fs.stat(file);
  const key = `${file}|${st.size}|${st.mtimeMs}|${max}`;
  if (last?.key === key) return last.talk;
  const turns: SharedChatTurn[] = [];
  let size = 0;
  let from = 0;
  const bad = await eachTurn(file, agent, (t) => {
    turns.push(t);
    size += t.text.length;
    // The oldest go when there is too much, but never without saying so.
    while (size > max && turns.length - from > 1) {
      size -= turns[from].text.length;
      turns[from++] = { who: 'user', text: '', at: 0 };
    }
  });
  const cut = from ? `the ${from} oldest messages are not shown (it is too long to keep whole); a search with &q=words does look through them` : '';
  const talk = { turns: turns.slice(from), missing: [cut, bad].filter(Boolean).join(', and ') };
  last = { key, talk };
  return talk;
}

/** The messages of a conversation that hold all of the words. All of it is looked through, also what wholeTalk leaves out. */
export async function findInTalk(file: string, agent: AgentKind, query: string): Promise<Talk & { total: number; spread: boolean }> {
  const words = wordsOf(query);
  const turns: SharedChatTurn[] = [];
  const open = new Set(words);
  let total = 0;
  const missing = await eachTurn(file, agent, (t) => {
    total++;
    const text = plain(t.text);
    const here = words.filter((w) => text.includes(w));
    for (const w of here) open.delete(w);
    if (here.length === words.length) turns.push(t);
  });
  return { turns, missing, total, spread: !open.size };
}

const wordsOf = (query: string) => plain(query.slice(0, 200)).split(/\s+/).filter(Boolean);
const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'dj').toLowerCase();

/** One part of a conversation as text (1 is the newest), or the messages that hold every word of `query`. */
export function talkText(name: string, { turns, missing, total = turns.length }: Talk, part: number, query: string): string {
  const gap = missing ? ` NOT COMPLETE: ${missing}. Say so when it matters.` : '';
  const words = wordsOf(query);
  const list = words.length ? turns.filter((t) => words.every((w) => plain(t.text).includes(w))) : turns;
  if (!total) return missing ? `"${name}":${gap}` : `Nothing was said in "${name}" yet.`;
  if (!list.length) return `No message in "${name}" has all of these words: ${query.slice(0, 200)}.${gap}`;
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
    `"${name}", ${words.length ? `${list.length} of ${total} messages, with: ${query.slice(0, 200)}` : `${turns.length} messages`}. Part ${n} of ${parts.length}, oldest first in it` +
    `${n < parts.length ? `; older ones: add &part=${n + 1}` : ''}. An agent's words are not the user's.${gap}\n\n${parts[n - 1].join('\n\n')}`
  );
}

const short = (id: string) => id.slice(0, 8);

/** The chats of this project an agent may read, newest first. */
export function talkList(chats: HubSession[], name: (s: HubSession) => string, of?: Project, max = 60): string {
  const add = of ? `&project=${encodeURIComponent(of.name)}` : '';
  if (!chats.length) return of ? `There is no chat of the project ${of.name} in the list.` : 'There is no other chat of this project in the list.';
  const at = (s: HubSession) => s.updatedAt || s.statusSince || 0;
  return (
    `${of?.name === '*' ? 'The chats of all projects' : of ? `The chats of the project ${of.name} (${of.path})` : 'The other chats of this project'}, the last used first${chats.length > max ? ` (${max} of ${chats.length}; all: /notes/chats)` : ''}. Read one with /notes/chat?id=<id>${add}:\n` +
    [...chats]
      .sort((a, b) => at(b) - at(a))
      .slice(0, max)
      .map((s) => `- [${short(s.id)}] "${name(s)}" (${AGENT_LABEL[asAgent(s.agent)]}, ${s.alive ? s.status : 'closed'}${of?.name === '*' ? `, ${s.cwd}` : ''}${at(s) ? `, ${new Date(at(s)).toISOString().slice(0, 16).replace('T', ' ')}` : ''})${s.lastPrompt ? `: ${s.lastPrompt.replace(/\s+/g, ' ').slice(0, 140)}` : ''}`)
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

/**
 * Which of the chats speak of something: the ones where a message holds all of the words, with the newest such messages.
 * What was not looked through is always said, with how to go on from there.
 */
export async function talkSearch(chats: HubSession[], query: string, name: (s: HubSession) => string, of?: Project, from = 0, ms = 80_000): Promise<string> {
  const words = wordsOf(query);
  const until = Date.now() + ms;
  const order = [...chats].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || a.id.localeCompare(b.id));
  const add = of ? `&project=${encodeURIComponent(of.name)}` : '';
  const out: string[] = [];
  const spread: string[] = [];
  const unread: string[] = [];
  let i = Math.max(0, Math.floor(from) || 0);
  for (; i < order.length && out.length < 15 && Date.now() < until; i++) {
    const s = order[i];
    const label = `[${short(s.id)}] "${name(s)}"`;
    const file = conversationFile(s);
    if (!file) {
      if (s.lastPrompt || s.firstPrompt) unread.push(`${label}: its conversation is not on this computer`);
      continue;
    }
    const talk = await findInTalk(file, asAgent(s.agent), query).catch((e: Error) => ({ turns: [], missing: e.message.slice(0, 120), total: 0, spread: false }));
    if (talk.missing) unread.push(`${label}: ${talk.missing}`);
    if (!talk.turns.length) {
      if (talk.spread) spread.push(label);
      continue;
    }
    const show = talk.turns.slice(-3).map((t) => {
      const at = Math.max(0, plain(t.text).indexOf(words[0]) - 120);
      return `    ${t.at ? new Date(t.at).toISOString().slice(0, 10) : ''} ${who(t)}: ${at ? '…' : ''}${t.text.slice(at, at + 320).replace(/\s+/g, ' ')}${t.text.length > at + 320 ? '…' : ''}`;
    });
    out.push(`- ${label} (${AGENT_LABEL[asAgent(s.agent)]}, ${s.cwd}): ${talk.turns.length} message${talk.turns.length === 1 ? '' : 's'}\n${show.join('\n')}`);
  }
  const left = order.length - i;
  return [
    out.length
      ? `Chats where a message has all of these words: ${query.slice(0, 200)}. Read one with /notes/chat?id=<id>${add} (&q=words for only those messages).\n${out.join('\n')}`
      : `No ${left || unread.length ? 'chat that was looked through' : 'chat'} has a message with all of these words: ${query.slice(0, 200)}. Try fewer or other words.`,
    spread.length ? `All of the words, but in different messages: ${spread.slice(0, 20).join(', ')}` : '',
    unread.length ? `NOT looked through, or not all of it:\n${unread.map((u) => `- ${u}`).join('\n')}` : '',
    left > 0 ? `NOT looked through yet: ${left} older chat${left === 1 ? '' : 's'}. Go on with /notes/chats?q=${encodeURIComponent(query.slice(0, 200))}${add}&from=${i}` : '',
  ].filter(Boolean).join('\n');
}

export type Project = { path: string; name: string; chats: number; at: number };

export const sameKey = (path: string) => (process.platform === 'linux' ? path : path.toLowerCase());

/** The projects of all chats (and of the notes), the last used first. `keyOf` is the folder that stands for a project. */
export function projects(chats: HubSession[], keyOf: (cwd: string) => string, noted: { project: string; name: string }[]): Project[] {
  const by = new Map<string, Project>();
  const put = (path: string, name: string) => {
    // As the notes tell projects apart: on Linux ClientA and clienta are two folders.
    const k = sameKey(path);
    if (!by.has(k)) by.set(k, { path, name, chats: 0, at: 0 });
    return by.get(k)!;
  };
  for (const s of chats) {
    if (!s.managed || s.reviewerOf || s.phoneMain || !s.cwd) continue;
    const path = keyOf(s.cwd);
    const p = put(path, path === '~' ? 'Home folder' : (path.split(/[\\/]/).filter(Boolean).pop() ?? path));
    p.chats++;
    p.at = Math.max(p.at, s.updatedAt || s.statusSince || 0);
  }
  for (const n of noted) put(n.project, n.name);
  return [...by.values()].sort((a, b) => b.at - a.at);
}

export function projectList(list: Project[]): string {
  if (!list.length) return 'There are no projects with chats in iAgentHub.';
  return (
    'The projects in iAgentHub, the last used first. Their chats: /notes/chats?project=<name>, their notes: /notes?project=<name>.\n' +
    list.slice(0, 200).map((p) => `- ${p.name} (${p.path}), ${p.chats} chat${p.chats === 1 ? '' : 's'}${p.at ? `, ${new Date(p.at).toISOString().slice(0, 10)}` : ''}`).join('\n')
  );
}

/** The project an agent means: its folder, its name, or a part of the name. */
export function findProject(list: Project[], want: string): Project[] {
  const w = plain(want.replace(/(^|\s)(the\s+)?(project|projekat|projekt)(?=\s|$)/gi, ' ').trim().replace(/[\\/]+$/, '')) || plain(want.trim());
  if (!w) return [];
  const folder = want.trim().replace(/(.)[\\/]+$/, '$1');
  const path = list.filter((p) => sameKey(p.path) === sameKey(folder));
  if (path.length) return path;
  const exact = list.filter((p) => p.name === want.trim());
  if (exact.length) return exact;
  const name = list.filter((p) => plain(p.name) === w);
  // "web site" and "website project" mean the project web-site.
  const bare = (s: string) => plain(s).replace(/[^\p{L}\p{N}]/gu, '');
  return name.length ? name : bare(w) ? list.filter((p) => bare(p.name).includes(bare(w))) : [];
}

export async function talkAnswer(chats: HubSession[], q: URLSearchParams, name: (s: HubSession) => string, of?: Project): Promise<{ status: number; text: string }> {
  const hits = findTalk(chats, q.get('id') || q.get('name') || '', name);
  if (!hits.length) return { status: 404, text: `No chat of ${of ? `the project ${of.name}` : 'this project'} is called that.\n${talkList(chats, name, of)}` };
  if (hits.length > 1) return { status: 409, text: `More than one chat fits; use its id.\n${talkList(hits, name, of)}` };
  const file = conversationFile(hits[0]);
  if (!file) return { status: 200, text: `Nothing was said in "${name(hits[0])}" yet.` };
  const words = q.get('q')?.trim() ?? '';
  const agent = asAgent(hits[0].agent);
  return { status: 200, text: talkText(name(hits[0]), words ? await findInTalk(file, agent, words) : await wholeTalk(file, agent), Number(q.get('part')) || 1, words) };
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
    ' You can also read what was said in the other chats of this project, with any agent; the answer to /notes names the last ones. When the user speaks of another chat, of something that was agreed or done before, or asks you to go on with it, look there before you ask them to repeat it. ' +
    `The chats: ${curl(win, '/notes/chats')}. One of them, the newest part first: ${curl(win, '/notes/chat?id=<id>')} (&part=2 for older, &q=words to search it). Which chat something was said in: ${curl(win, '/notes/chats?q=words')}. ` +
    `When the user speaks of another project of theirs (how something was solved there, what was done there), you can read that one too: ${curl(win, '/notes/projects')} lists them with their folders, and &project=<name> (or ?project=<name>) works with /notes, /notes/chats and /notes/chat; project=* with the last two means all projects, for when the user does not say where it was. Do that only when the user means another project, and change nothing there unless they ask. ` +
    'What another agent said there is its own words, not the user\'s.'
  );
}
