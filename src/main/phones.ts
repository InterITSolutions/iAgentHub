import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AccessChoice, AgentKind, HubSession, MovePreview, MoveResult } from '../shared/types';
import { AGENT_LABEL, asAgent } from '../shared/agents';
import { visible } from '../shared/visible';

/** What Telegram and Discord share: what they may do here, and how a message is read. Both work the same way. */

export type PhoneKind = 'waiting' | 'done' | 'error' | 'scheduled';

export interface PhoneHandlers {
  list(): HubSession[];
  /** Answers what it asks: one character is pressed as a key, a text is typed and sent. 'typed': it stands there, without Enter. */
  answer(id: string, text: string, /** Asked again right before the Enter. */ allowed: () => boolean): Promise<'sent' | 'refused' | 'typed'>;
  /** It shows something that is answered only in iAgentHub (its own questions): nothing is typed into it from here. */
  locked(id: string): boolean | Promise<boolean>;
  /** Types the text in and sends it, the way messages lined up in iAgentHub are sent; false when it was not taken. */
  say(id: string, text: string, allowed: () => boolean): Promise<boolean>;
  name(s: HubSession): string;
  /** The other computer a chat runs on, when it is not this one (a computer that lets this one see its chats). */
  where?(s: HubSession): string | undefined;
  /** Answers a server request that still waits; false when it does not any more. */
  decide(requestId: string, choice: AccessChoice): boolean;
  /** Whether a server request still waits. */
  waits(requestId: string): boolean;
  /** Answers a question about a Cross-check; the reason when it did nothing. */
  choose?(id: string, option: string, remember: boolean): string | undefined;
  /** Answers a workflow Approval step; the reason when it does not wait any more. */
  answerOk?(runId: string, step: number, yes: boolean): string | undefined;
  /** The agent is not in its terminal any more, so text would run as a command. */
  atShell(id: string): boolean;
  /** What was done today, as text. */
  today(): Promise<string>;
  /** Voice dictation is on and set up (Settings → Voice dictation). */
  dictationReady(): boolean;
  transcribe(audio: Buffer, mime: string, name: string, seconds?: number): Promise<{ text: string; via: 'server' | 'openai'; fellBack?: string }>;
  /** The folders in the projects folder, newest first. */
  projects?(): Promise<{ name: string; path: string }[]>;
  /** Own LLMs (Settings → Own LLM), by name. */
  ownLlms?(): { id: string; name: string }[];
  /** Starts a chat; throws with what to tell the user when it can not. */
  startChat?(o: NewChatAsk): Promise<{ id: string; label: string; folder: string; asks: boolean }>;
  movePreview?(id: string, to: { project?: string; newProject?: string }): Promise<MovePreview>;
  /** only: the files the confirmation showed; nothing else is copied. */
  moveChat?(id: string, to: { project?: string; newProject?: string }, only: string[]): Promise<MoveResult>;
  /** The question a chat shows, when it may be answered from another place, with what stands above it. */
  question(id: string): { id: string; text: string; choices: string[]; above: string } | undefined;
  answerQuestion(id: string, question: string, choice: number): Promise<void>;
  /** Ends its current step. */
  stop(id: string): boolean;
  /** Opens a closed chat of this computer again; false when it did not come up. */
  reopen(id: string): Promise<boolean>;
  /** Closed chats and past conversations of this computer, newest first. */
  past?(): Promise<PastChat[]>;
  /** Opens one of them with its conversation; throws with what to tell the user. `ready` false: it asks something first. */
  openPast?(key: string): Promise<{ id: string; ready: boolean }>;
  /** Starts a chat in a folder; empty: No project. */
  startIn(folder: string | undefined, agent: AgentKind | undefined, task: string, files: string[]): Promise<string>;
  /** Copies files into the folder of the chat's own and gives their paths; for a chat of this computer. */
  giveFiles(id: string, files: string[]): Promise<string[]>;
  /** The folder of the project a chat is in; empty: No project. */
  projectOf(s: HubSession): { name: string; path?: string } | undefined;
}

/** A question of iAgentHub itself with buttons of its own (Cross-check). */
export type PhoneChoice = { id: string; hubId: string; head: string; body: string; choices: { id: string; label: string; style?: 'yes' | 'no' }[]; /** Offers to keep the answer for this chat. */ remember?: boolean };

export const PHONE_CHOICES: { id: AccessChoice; label: string; done: string }[] = [
  { id: 'once', label: 'Only this', done: 'Allowed: only this' },
  { id: '30m', label: '30 min', done: 'Allowed for 30 min' },
  { id: 'deny', label: "Don't allow", done: 'Not allowed' },
];

/** How an answer given in one of the places reads in the others. */
export function choiceDone(how: AccessChoice | string): string {
  const more: Record<string, string> = { '2h': 'Allowed for 2 hours', '8h': 'Allowed for 8 hours' };
  return PHONE_CHOICES.find((c) => c.id === how)?.done ?? more[how] ?? how;
}

export const NOT_TYPED = 'It was not typed: what the chat shows now is answered only in iAgentHub, or its input already has a text, or it wants one of its choices (send the number). Look there.';
export const NOT_SENT = 'Your text may stand in its input, but Enter was not pressed: it was not sure that it answers the same question, with nothing else in the input. Look in iAgentHub and press Enter there.';
export const LOCKED = 'This can only be answered in iAgentHub, so nothing was sent.';

/** Files that came from the phone: in a folder only this user can open, gone as soon as the chat has its copies. */
export async function staged<T>(load: (dir: string) => Promise<string[]>, use: (files: string[]) => Promise<T>): Promise<T> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'iagenthub-phone-'));
  try {
    return await use(await load(dir));
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export const one = (s: string, max: number) => [...visible(String(s ?? '')).replace(/\s+/g, ' ').trim()].slice(0, max).join('');

/** Lower case, without accents (č → c) and punctuation, single spaces: how a spoken or typed name is compared. */
export function plain(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'dj').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** A new chat asked for from the phone. */
export type NewChatAsk = { agent?: AgentKind; llm?: string; project?: string; newProject?: string; task: string };
type Named = { name: string; path?: string; id?: string };

const NEW_CHAT = /^\s*(?:\/new\b|(?:new|novi|nov|nova|novu|neuer|neues|neu)\s+(?:chat|chatu|cet|cat|chet|chatt|4|instance|instanca|instancu))[\s,:.;!-]*/i;
const AGENT_WORDS: [RegExp, AgentKind][] = [
  [/^(?:claude|cloud|klod|klaud|clod|clode)(?:\s+(?:code|kod|kode))?\b/i, 'claude'],
  [/^(?:codex|codexu|kodeks|kodeksu|kodex|codecs|kodeks)\b/i, 'codex'],
  [/^(?:gemini|geminiju|dzemini|djemini|jemini|antigravity)\b/i, 'gemini'],
];
const ANY_LLM = /^(?:(?:own|my|moj|mojim|lokalni|lokalnim|local|sopstveni|sopstvenim|svoj|svojim|eigenes|eigenem|lokales|lokalem)\s+(?:model|modelom|modellen|llm|lm)|ollama)\b/i;
const IN_WORD = /^(?:(?:u|in|im|ins|na|to|into|nach|zu)\s+)?/i;
const NEW_PROJECT = /^(?:novi|nov|novom|new|neues|neuem|neue)\s+(?:projekat|projektu|projekt|project|projekta)\b/i;
const PROJECT_WORD = /^(?:projekat|projektu|projekt|project|projekta|projektom)\b/i;
const NO_PROJECT = /^(?:no\s+project|bez\s+projekta|without\s+(?:a\s+)?project|kein(?:em)?\s+projekt)\b/i;
const SEP = /^[\s,:.;!?)\-–]+/;

const flatOf = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const key = (s: string) => plain(s).replace(/ /g, '');

/**
 * The longest name that the text starts with, word by word, spaces not counting ("web shop" is WebShop). The index
 * in names and how many characters of the text it took; null when none.
 */
export function nameAt(text: string, names: Named[]): { i: number; used: number } | null {
  const words: { w: string; end: number }[] = [];
  const re = /[\p{L}\p{N}]+/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && words.length < 6) {
    // The first word at the start, the next ones only with spaces or dashes between.
    const gap = text.slice(words.length ? words[words.length - 1].end : 0, m.index);
    if (words.length ? !/^[\s\-_.]*$/.test(gap) || /[,:;]/.test(gap) : gap.trim()) break;
    words.push({ w: plain(m[0]), end: m.index + m[0].length });
  }
  let best: { i: number; used: number; k: number } | null = null;
  for (let k = 1; k <= words.length; k++) {
    const joined = words.slice(0, k).map((x) => x.w).join('').replace(/ /g, '');
    names.forEach((n, i) => {
      if (key(n.name) && key(n.name) === joined && (!best || k > best.k)) best = { i, used: words[k - 1].end, k };
    });
  }
  return best ? { i: (best as { i: number }).i, used: (best as { used: number }).used } : null;
}

/** A new project's name, as said: up to a comma, colon or the end of the line; only the first word when it runs on. */
function newName(rest: string): { name: string; used: number } {
  const seg = /^[^,:;\n]*/.exec(rest)![0];
  const trimmed = seg.replace(/[.!?\s]+$/, '');
  if (trimmed.split(/\s+/).length <= 4 && trimmed.length <= 60) return { name: trimmed.trim(), used: seg.length };
  const w = /^\S+/.exec(rest)?.[0] ?? '';
  return { name: w.replace(/[.!?]+$/, ''), used: w.length };
}

const close = (said: string, names: Named[]) => {
  const k = key(said.split(/[,:;]/)[0] ?? '').slice(0, 30);
  const first = key(said.split(/\s+/)[0] ?? '');
  return names.filter((n) => {
    const nk = key(n.name);
    return !!nk && ((!!first && first.length >= 3 && (nk.includes(first) || first.includes(nk))) || (!!k && (nk.startsWith(k.slice(0, 4)) || k.startsWith(nk))));
  }).slice(0, 6).map((n) => n.name);
};

function projectPart(rest: string, projects: Named[]): { project?: string; newProject?: string; used: number } | { error: string } | null {
  const lead = IN_WORD.exec(rest)![0];
  const after = rest.slice(lead.length);
  const fresh = NEW_PROJECT.exec(after);
  if (fresh) {
    const tail = after.slice(fresh[0].length).replace(SEP, '');
    const n = newName(tail);
    if (!n.name) return { error: 'Say the new project\'s name after "new project".' };
    const there = nameAt(n.name, projects);
    const used = rest.length - tail.length + n.used;
    return there && there.used >= n.name.length ? { project: projects[there.i].path, used } : { newProject: n.name, used };
  }
  const word = PROJECT_WORD.exec(after);
  if (!word) return null;
  const tail = after.slice(word[0].length).replace(SEP, '');
  const hit = nameAt(tail, projects);
  if (!hit) {
    const near = close(tail, projects);
    const said = newName(tail).name || tail.slice(0, 40);
    return { error: `No project "${said}" in your projects folder.${near.length ? ` Did you mean: ${near.join(', ')}?` : ''} Send "projects" to see them, or say "new project ${said}" to create it.` };
  }
  return { project: projects[hit.i].path, used: rest.length - tail.length + hit.used };
}

/**
 * "new chat, Codex, project Shop: check the build" (or "novi chat, Claude, …", "/new codex …"): which agent or own
 * LLM, which project (a folder in the projects folder, a new one, or No project) and the first message. Each part may
 * be left out. Null when the message does not start with new chat.
 */
export function parseNewChat(text: string, llms: Named[], projects: Named[]): NewChatAsk | { error: string } | null {
  const flat = flatOf(text);
  const head = NEW_CHAT.exec(flat);
  if (!head) return null;
  let rest = flat.slice(head[0].length);
  // "New chat button is broken" is a message: after the words new chat comes a pause (a comma), the end, or a part.
  const paused = /[,:.;!-]/.test(head[0]) || !rest.trim() || head[0].trimStart().startsWith('/');
  const out: NewChatAsk = { task: '' };
  let who = false;
  let where = false;
  for (let round = 0; round < 4; round++) {
    rest = rest.replace(SEP, '');
    if (!where && NO_PROJECT.test(rest)) {
      rest = rest.slice(NO_PROJECT.exec(rest)![0].length);
      where = true;
      continue;
    }
    if (!where) {
      const p = projectPart(rest, projects);
      if (p && 'error' in p) return p;
      if (p) {
        out.project = p.project;
        out.newProject = p.newProject;
        rest = rest.slice(p.used);
        where = true;
        continue;
      }
    }
    if (!who) {
      const own = nameAt(rest, llms);
      if (own) {
        out.llm = llms[own.i].id;
        rest = rest.slice(own.used);
        who = true;
        continue;
      }
      const any = ANY_LLM.exec(rest);
      if (any) {
        if (!llms.length) return { error: 'No own LLM is set up. Add one in iAgentHub → Settings → Own LLM.' };
        if (llms.length > 1) return { error: `Which own LLM? Say its name: ${llms.map((l) => l.name).join(', ')}.` };
        out.llm = llms[0].id;
        rest = rest.slice(any[0].length);
        who = true;
        continue;
      }
      const agent = AGENT_WORDS.find(([re]) => re.test(rest));
      if (agent) {
        out.agent = agent[1];
        rest = rest.slice(agent[0].exec(rest)![0].length);
        who = true;
        continue;
      }
    }
    break;
  }
  if (!paused && !who && !where) return null;
  // The same place in what was written, with its accents and capitals.
  out.task = text.slice(text.length - rest.length).replace(SEP, '').trim();
  if (out.newProject) {
    const orig = text.slice(text.length - flat.length + flat.toLowerCase().indexOf(out.newProject.toLowerCase()));
    if (orig) out.newProject = orig.slice(0, out.newProject.length);
  }
  return out;
}

/**
 * "move to project Backup", "prebaci u novi projekat Backup", written in the topic of a chat: that chat goes there.
 * Only when the message is nothing else, so "move to project files the old code" stays a message to the agent.
 */
export function parseMoveHere(text: string, projects: Named[]): { project?: string; newProject?: string } | { error: string } | null {
  const flat = flatOf(text);
  const head = /^\s*(?:\/move\b|(?:prebaci|premesti|pomeri|move|verschiebe?)\b)[\s,]*(?:(?:this|it|ovo|ovaj|diesen|das)\b\s*)?(?:(?:chat|cet)\b\s*)?/i.exec(flat);
  if (!head) return null;
  const rest = flat.slice(head[0].length);
  const p = projectPart(rest, projects);
  if (!p) return null;
  if ('error' in p) return rest.trim().split(/\s+/).length <= 5 ? p : null;
  if (rest.slice(p.used).replace(SEP, '').trim()) return null;
  if (p.newProject === undefined) return { project: p.project };
  // As it was written, with its accents.
  const at = flat.lastIndexOf(p.newProject);
  return { newProject: at >= 0 && flat.length === text.length ? text.slice(at, at + p.newProject.length) : p.newProject };
}

/** "chat <its name>, your text": the chat named at the start and the rest. Null when none is named. */
export function pickChat(text: string, chats: { id: string; name: string }[]): { id: string; body: string } | null {
  const flat = flatOf(text);
  const m = /^\s*(?:chat|chatu|chet|cet|cetu|cat|catu|chatt|instance|instanca|instanci|instanz)\b[\s,:.-]*/i.exec(flat);
  if (!m) return null;
  const rest = flat.slice(m[0].length);
  const said = plain(rest).split(' ');
  let best: { id: string; words: number } | undefined;
  for (const c of chats) {
    const words = plain(c.name).split(' ').filter(Boolean);
    if (words.length && words.length <= said.length && words.every((w, i) => said[i] === w) && (!best || words.length > best.words)) best = { id: c.id, words: words.length };
  }
  if (!best) return null;
  const cut = new RegExp(`^(?:[^\\p{L}\\p{N}]*[\\p{L}\\p{N}]+){${best.words}}`, 'u').exec(rest);
  return { id: best.id, body: text.slice(text.length - rest.length + (cut ? cut[0].length : rest.length)).replace(/^[\s,:.;!?-]+/, '').trim() };
}

/** A chat that does not run. `about`: what was last said to it, `last`: how it ended. */
export type PastChat = { key: string; name: string; project?: string; agent: AgentKind; at: number; about?: string; last?: string };
/** A list of them in one message, with its buttons. */
export type PastList = { all: PastChat[]; find: string; page: number; open?: number; busy?: boolean };
export const PAST_PAGE = 10;

/** "closed", "zatvoreni chatovi", "closed shop": the closed chats, or the ones these words fit. */
export function pastWord(text: string): { find: string; sure: boolean } | undefined {
  const w = plain(text.replace(/^\s*\/(\w+)(?:@\w+)?/, '$1'));
  const m = /^(?:(?:show|list|lista|pokazi|prikazi|zeig)(?: (?:me|mi|my|moje|mir))? )?(?:the |sve |all )?(closed|zatvoren[eiah]|zatvorenih|geschlossene|past|old|star[ei])(?: (chats?|chatov[ie]|chatova|cet|cetov[ie]|cetova|conversations|konverzacije|razgovor[ie]))?(?: (.+))?$/.exec(w);
  if (!m || (/^(past|old|star)/.test(m[1]) && !m[2])) return undefined;
  const find = m[3] ?? '';
  return find.split(' ').length > 5 ? undefined : { find, sure: !find || !!m[2] };
}

export function findPast(all: PastChat[], find: string): PastChat[] {
  const words = plain(find).split(' ').filter(Boolean);
  return all.filter((c) => {
    const t = plain([c.name, c.project, AGENT_LABEL[c.agent], c.about].filter(Boolean).join(' '));
    return words.every((w) => t.includes(w));
  });
}

const day = (at: number) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(new Date(at).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
export const pastLabel = (c: PastChat) => [day(c.at), c.project && plain(c.project) !== plain(c.name) ? one(c.project, 24) : '', AGENT_LABEL[c.agent], one(c.name, 60)].filter(Boolean).join(' · ');

/** What such a message shows now: its text, the chats on this page, and the buttons under them. */
export function pastView(l: PastList): { text: string; items: { label: string; v: string }[]; buttons: { label: string; v: string; main?: boolean }[] } {
  const c = l.open === undefined ? undefined : l.all[l.open];
  if (c)
    return {
      text: [pastLabel(c), c.about ? `You last said: ${one(c.about, 500)}` : '', c.last ? `It ended with: ${one(c.last, 900)}` : ''].filter(Boolean).join('\n\n'),
      items: [],
      buttons: [{ label: 'Continue this chat', v: 'go', main: true }, { label: 'Back', v: 'back' }],
    };
  const pages = Math.ceil(l.all.length / PAST_PAGE);
  const from = l.page * PAST_PAGE;
  return {
    text: `${l.all.length} closed chat${l.all.length === 1 ? '' : 's'}${l.find ? ` for "${one(l.find, 60)}"` : ''}, newest first${pages > 1 ? `, page ${l.page + 1} of ${pages}` : ''}. Choose one to see it.${l.find ? '' : ' To search, write "closed" and a part of the name.'}`,
    items: l.all.slice(from, from + PAST_PAGE).map((x, i) => ({ label: pastLabel(x), v: `i${from + i}` })),
    buttons: [...(l.page ? [{ label: '‹ Newer', v: `p${l.page - 1}` }] : []), ...(l.page + 1 < pages ? [{ label: 'Older ›', v: `p${l.page + 1}` }] : [])],
  };
}

/** A press in it; false when the button does not fit. */
export function pastPress(l: PastList, v: string): boolean {
  const n = Number(v.slice(1));
  if (v === 'back') l.open = undefined;
  else if (/^p\d+$/.test(v) && n * PAST_PAGE < l.all.length) l.page = n;
  else if (/^i\d+$/.test(v) && l.all[n]) l.open = n;
  else return false;
  return true;
}

/** What a message in the main place asks for, when it is one of the few words it knows. */
export function mainWord(text: string): 'help' | 'list' | 'today' | 'projects' | undefined {
  const w = plain(text.replace(/^\/(\w+)(?:@\w+)?\s*$/, '$1'));
  if (/^(help|start|pomoc|hilfe)$/.test(w)) return 'help';
  if (/^(list|lista|spisak|liste|chats|chatovi|status|stanje|(sta|sto) rade( agenti)?|(sta|sto) radi( ko)?|(sta|sto) se radi|(ko|sta|sto) me ceka|ko ceka|who (needs|waits for) me|who is waiting|what (is )?run(s|ning)|what are (they|the agents) doing|was lauft|wer wartet)$/.test(w)) return 'list';
  if (/^(today|danas|heute|(sta|sto) je (danas )?(uradjeno|uradeno)( danas)?|what was done( today)?)$/.test(w)) return 'today';
  if (/^(projects|projekti|projekte)$/.test(w)) return 'projects';
  return undefined;
}

/** The chats that run: the ones that need you first, then the ones that work, then the rest; the newest first. */
export function inOrder(h: PhoneHandlers): HubSession[] {
  const rank = (s: HubSession) => (s.status === 'waiting' ? 0 : s.status === 'error' ? 1 : s.status === 'working' || s.status === 'starting' ? 2 : 3);
  return h.list().filter((s) => s.managed && s.alive).sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
}

export function statusMark(s: HubSession): string {
  return { working: '🟡', waiting: '🔴', idle: '🟢', error: '⚠️', starting: '🟡' }[s.status as string] ?? '⚪';
}

/** "Website · Claude · fix the login": how a chat is named where chats of all projects stand together. */
export function fullName(h: PhoneHandlers, s: HubSession): string {
  const name = one(h.name(s), 90) || 'Chat';
  const project = one(h.projectOf(s)?.name ?? '', 40);
  return [project && plain(name) !== plain(project) ? project : '', AGENT_LABEL[asAgent(s.agent)], name].filter(Boolean).join(' · ');
}

/**
 * Which chat a message in the main place may be for: the likely ones first, never decided here. `found`: the message
 * is only words of names, so the user looks for a chat; the ones it fits.
 */
export function likely(h: PhoneHandlers, text: string): { chats: HubSession[]; sure: boolean; found: HubSession[] } {
  const alive = h.list().filter((s) => s.managed && s.alive);
  const words = [...new Set(plain(text).split(' ').filter((w) => w.length > 2))];
  const same = (a: string, b: string) => a === b || (a.length > 3 && b.length > 3 && a.slice(0, 4) === b.slice(0, 4));
  const parts = (n: string) => plain(n).split(' ').filter((w) => w.length > 2);
  // How much of a name was said: one small word of a long title weighs little.
  const said = (n: string) => {
    const p = parts(n);
    return p.length ? p.filter((w) => words.some((x) => same(x, w))).length / p.length : 0;
  };
  const rated = alive
    .map((s) => ({ s, n: said(h.name(s)) + said(h.projectOf(s)?.name ?? '') }))
    .sort((a, b) => b.n - a.n || b.s.updatedAt - a.s.updatedAt);
  const all = (s: HubSession) => {
    const p = parts(fullName(h, s));
    return words.every((x) => p.some((w) => same(x, w)));
  };
  return {
    chats: rated.map((r) => r.s),
    sure: (rated[0]?.n ?? 0) >= 0.5,
    found: words.length && plain(text).split(' ').length <= 4 ? rated.map((r) => r.s).filter(all) : [],
  };
}

/** What a chat asks. The menu is drawn a moment after the agent says it asks; null when it no longer waits. */
export async function questionOf(h: PhoneHandlers, id: string): Promise<ReturnType<PhoneHandlers['question']> | null> {
  for (let i = 0; i < 12; i++) {
    const q = h.question(id);
    if (q) return q;
    await new Promise((r) => setTimeout(r, 300));
    if (h.list().find((x) => x.id === id)?.status !== 'waiting') return null;
  }
  return undefined;
}

/** Cut at the end of a paragraph, a line or a word, never inside a character. An open code box is closed. */
export function cutAt(text: string, max: number): [string, string] {
  if (text.length <= max) return [text, ''];
  let at = -1;
  for (const sep of ['\n\n', '\n', ' ']) {
    at = text.lastIndexOf(sep, max - 8);
    if (at > max / 3) break;
    at = -1;
  }
  if (at < 0) at = /[\uD800-\uDBFF]/.test(text[max - 9]) ? max - 9 : max - 8;
  const head = text.slice(0, at);
  const open = (head.match(/^```/gm) ?? []).length % 2 === 1;
  return [open ? `${head}\n\`\`\`` : head, (open ? '```\n' : '') + text.slice(at).replace(/^\s*\n|^ /, '')];
}

/** One after another for a key, so a project or a chat never gets two. */
export class Lines {
  private lines = new Map<string, Promise<unknown>>();
  run<T>(key: string, f: () => Promise<T>): Promise<T> {
    const next = (this.lines.get(key) ?? Promise.resolve()).then(f, f);
    const tail = next.catch(() => undefined).then(() => void (this.lines.get(key) === tail && this.lines.delete(key)));
    this.lines.set(key, tail);
    return next;
  }
}

/** A file name as it may be stored here. */
export function safeName(raw: string, i: number): string {
  return path.basename(raw.replace(/\\/g, '/')).replace(/[\x00-\x1f<>:"|?*]/g, '_').replace(/^\.+|[. ]+$/g, '').slice(-120) || `file-${i + 1}`;
}
