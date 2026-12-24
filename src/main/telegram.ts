import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { safeStorage } from 'electron';
import { asPaste } from '../shared/paste';
import { visible } from '../shared/visible';
import type { AccessChoice, AccessRequest, AgentKind, HubSession, MovePreview, MoveResult, TelegramState } from '../shared/types';
import { AGENT_LABEL, asAgent } from '../shared/agents';

type Kind = 'waiting' | 'done' | 'error' | 'scheduled';

interface Saved {
  /** The bot token, encrypted by the operating system (base64), or plain when it can not encrypt. */
  token?: string;
  encrypted?: boolean;
  botName?: string;
  chatId?: number;
  chatName?: string;
  linkCode?: string;
  /** When the link code was made; it works for LINK_TTL. */
  linkCodeAt?: number;
  enabled?: boolean;
  events?: TelegramState['events'];
  onlyAway?: boolean;
  allowReplies?: boolean;
  /** Server requests come to the chat and can be answered there. Off unless the user turned it on. */
  approvals?: boolean;
  /** The same, sealed by the operating system together with the chat it counts for. Only this one counts. */
  approvalsKey?: string;
  /** Which instance each sent message was about (message id, instance id), newest last. */
  sent?: [number, string][];
  /** The instance last written to from Telegram; plain messages go there. */
  lastTarget?: string;
}

export interface TelegramHandlers {
  list(): HubSession[];
  write(id: string, data: string): void;
  /** Types the text in and sends it, the way messages lined up in iAgentHub are sent; false when it was not taken. */
  say(id: string, text: string): Promise<boolean>;
  name(s: HubSession): string;
  /** The other computer a chat runs on, when it is not this one (a computer that lets this Telegram see its chats). */
  where?(s: HubSession): string | undefined;
  /** Answers a server request that still waits; false when it does not any more. */
  decide(requestId: string, choice: AccessChoice): boolean;
  /** Whether a server request still waits. */
  waits(requestId: string): boolean;
  /** Answers a workflow Approval step; the reason when it does not wait any more. */
  answerOk?(runId: string, step: number, yes: boolean): string | undefined;
  /** The agent is not in its terminal any more, so text would run as a command. */
  atShell(id: string): boolean;
  /** What was done today, as text. */
  today(): Promise<string>;
  /** Voice dictation is on and set up (Settings → Voice dictation). */
  dictationReady(): boolean;
  /** type: a voice message is shown as text with a Send button; send: it is sent right away. */
  dictationMode(): 'type' | 'send';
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
}

type TgFile = { file_id: string; mime_type?: string; duration?: number; file_size?: number };
type TgMessage = {
  message_id: number;
  text?: string;
  voice?: TgFile;
  audio?: TgFile;
  chat: { id: number; type: string; first_name?: string; username?: string };
  reply_to_message?: { message_id: number };
};
/** A voice message turned into text keeps waiting for its Send button this long. */
const HEARD_TTL = 30 * 60_000;

/** Lower case, without accents (č → c) and punctuation, single spaces: how a spoken or typed name is compared. */
export function plain(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'dj').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** "send" said at the start of what goes to a chat: send it now, without the Heard step. Speech often writes "sent". */
const SEND_WORD = /^(?:send|sent|po[sš]alji|[sš]alji|senden|schick\w*)\b[\s,:.;!-]*/i;

/**
 * A voice message that says "send" right after the chat (or at its start): the same text without that word, so it is
 * sent at once. Null when it does not say so.
 */
export function sendNow(text: string, chats: { id: string; name: string }[], numbered: string[]): string | null {
  const t = text.trim();
  if (SEND_WORD.test(t)) return t.replace(SEND_WORD, '').trim() || null;
  const p = pickChat(t, chats, numbered);
  if (!p || p.missing || !SEND_WORD.test(p.body)) return null;
  const head = t.slice(0, t.length - p.body.length).replace(/[\s,:.;-]+$/, '');
  const rest = p.body.replace(SEND_WORD, '').trim();
  return rest ? `${head} ${rest}` : null;
}

/** Numbers as speech turns them into words: English, Serbian, German. */
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  jedan: 1, jedna: 1, jedno: 1, prvi: 1, dva: 2, dve: 2, drugi: 2, tri: 3, treci: 3, cetiri: 4, cetvrti: 4, pet: 5, peti: 5, sest: 6, sesti: 6, sedam: 7, osam: 8, devet: 9, deset: 10,
  eins: 1, zwei: 2, drei: 3, vier: 4, funf: 5, sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10,
};

/**
 * What speech wrote for "chat 1" in another language ("Čet jedan, …", "čat dva …"): written as "Chat 1, …", so it
 * reads the way it was meant. Other text stays as it is.
 */
export function tidyHeard(text: string): string {
  const flat = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  // "čet dva" that speech wrote as "4 2" or "Četiri dva": it was "Chat 2".
  const four = CHAT_AS_FOUR.exec(flat);
  if (four) {
    const n = toNumber(four[2]);
    if (n) return text.slice(0, four[1].length) + 'Chat ' + n + text.slice(four[0].length);
  }
  const m = /^(\s*)(?:chat|chatu|chet|cet|cetu|cat|catu|chatt)\b[\s,:.-]*(\d{1,2}|[a-z]+)\b/i.exec(flat);
  if (!m) return text;
  const word = m[2].toLowerCase();
  const n = /^\d+$/.test(word) ? Number(word) : NUMBER_WORDS[word];
  if (!n) return text.slice(0, m[1].length) + 'Chat ' + text.slice(m[1].length).replace(/^\S+\s*/, '');
  return text.slice(0, m[1].length) + 'Chat ' + n + text.slice(m[0].length);
}

/**
 * "chat 2 text", "chat two, text", "čet dva text" or "chat <its name> text": the chat a message is for, said the way
 * one speaks it in a voice message. The number is the one from the list; a name is matched from its start, the
 * longest name wins. Null when the message does not start that way; missing when it does but nothing matches.
 */
export function pickChat(text: string, chats: { id: string; name: string }[], numbered: string[]): { id: string; body: string; missing?: false } | { missing: true } | null {
  const m = /^\s*(?:chat|chatu|chet|cet|cetu|cat|catu|chatt|instance|instanca|instanci|instanz)\b[\s,:.-]*/i.exec(text.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
  if (!m) return null;
  // The same position in the original text (removing accents does not change the length of plain letters).
  const rest = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').slice(m[0].length);
  const original = text.slice(text.length - rest.length);
  const tail = (n: number) => original.slice(n).replace(/^[\s,:.;!?-]+/, '').trim();
  const num = /^(?:(?:number|broj|nummer)\s+)?(\d{1,2}|[a-z]+)\b/i.exec(rest);
  if (num) {
    const n = /^\d+$/.test(num[1]) ? Number(num[1]) : NUMBER_WORDS[plain(num[1])];
    if (n) {
      const id = numbered[n - 1];
      return id ? { id, body: tail(num[0].length) } : { missing: true };
    }
  }
  // A name: the words of the message from here, against each chat's name.
  let best: { id: string; len: number; words: number } | undefined;
  const said = plain(rest).split(' ');
  for (const c of chats) {
    const words = plain(c.name).split(' ').filter(Boolean);
    if (!words.length || words.length > said.length) continue;
    if (words.every((w, i) => said[i] === w) && (!best || words.length > best.words)) best = { id: c.id, len: 0, words: words.length };
  }
  // Words after "chat" that name no chat: an ordinary message that happens to start with the word.
  if (!best) return null;
  // Skip as many words of the original as the name had.
  const re = new RegExp(`^(?:[^\\p{L}\\p{N}]*[\\p{L}\\p{N}]+){${best.words}}`, 'u');
  const cut = re.exec(rest);
  return { id: best.id, body: tail(cut ? cut[0].length : rest.length) };
}

/** "čet" (chat) as Serbian speech often writes it: "4" or "četiri", followed by the real number. */
const CHAT_AS_FOUR = /^(\s*)(?:4|cetiri)[\s,:.;-]+(\d{1,2}|[a-z]+)\b/i;

const toNumber = (w: string): number | undefined => (/^\d+$/.test(w) ? Number(w) : NUMBER_WORDS[plain(w)]);

/**
 * A voice message that starts with the chat's number, without the word chat: "2 your text", "2. your text",
 * "Dva, your text", and "4 2 your text" (speech wrote "čet" as 4). A number in words only with a comma, full stop,
 * colon or dash after it, so "Jedno pitanje …" stays a message; a number alone stays a key press (a menu choice);
 * a number with no such chat in the list stays a plain message.
 */
export function leadingNumber(text: string, numbered: string[]): { id: string; body: string; n: number } | null {
  const flat = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  let used = 0;
  let n: number | undefined;
  const four = CHAT_AS_FOUR.exec(flat);
  if (four && toNumber(four[2])) {
    n = toNumber(four[2]);
    used = four[0].length;
  } else {
    const m = /^\s*(\d{1,2}|[a-z]+)\b(\s*[.,:;)\-–]+)?/i.exec(flat);
    if (!m) return null;
    n = toNumber(m[1]);
    if (!n) return null;
    const digits = /^\d+$/.test(m[1]);
    // A digit may be followed by a space; a number word needs a comma, full stop, colon or dash after it.
    if (!m[2] && !(digits && /^\s+\S/.test(flat.slice(m[0].length)))) return null;
    used = m[0].length;
  }
  const body = text.slice(used).replace(/^[\s,:.;!?)\-–]+/, '').trim();
  const id = n ? numbered[n - 1] : undefined;
  if (!id || !body || !n) return null;
  return { id, body, n };
}

/**
 * What was heard in a voice message, with a number at its start written as "Chat 2 …", so the Heard message shows
 * where it goes and it is sent like a typed "chat 2 …". Typed messages never come here: "3 tests fail" stays a message.
 */
export function numberAsChat(text: string, numbered: string[]): string {
  const p = leadingNumber(text, numbered);
  return p ? `Chat ${p.n} ${p.body}` : text;
}

/** A new chat asked for from Telegram. */
export type NewChatAsk = { agent?: AgentKind; llm?: string; project?: string; newProject?: string; task: string };
/** A chat to move into a project. */
export type MoveAsk = { n: number; project?: string; newProject?: string };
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
const MOVE = /^\s*(?:\/move\b\s*|(?:prebaci|premesti|pomeri|move|verschiebe|verschieb)\s+(?:the\s+)?(?:chat|chatu|cet|cat|chet|4|instance|instancu)\s+)/i;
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
 * "move chat 3 to project Backup", "prebaci chat 3 u novi projekat Backup", "/move 3 Backup": which chat (its number
 * from the list) goes into which project. A name that is not a project yet becomes a new one. Null when the message
 * does not start that way.
 */
export function parseMove(text: string, projects: Named[]): MoveAsk | { error: string } | null {
  const flat = flatOf(text);
  const head = MOVE.exec(flat);
  if (!head) return null;
  let rest = flat.slice(head[0].length);
  const num = /^(\d{1,2}|[a-z]+)\b/i.exec(rest);
  const n = num ? (/^\d+$/.test(num[1]) ? Number(num[1]) : NUMBER_WORDS[plain(num[1])]) : undefined;
  if (!num || !n) return head[0].trimStart().startsWith('/') ? { error: 'Write /move <number> <project>, for example /move 3 Backup.' } : null;
  rest = rest.slice(num[0].length).replace(SEP, '');
  const p = projectPart(rest, projects);
  if (p && !('error' in p)) return { n, project: p.project, newProject: p.newProject };
  // Without the word project: an existing project by its name, or the name of a new one.
  const bare = rest.slice(IN_WORD.exec(rest)![0].length).replace(PROJECT_WORD, '').replace(SEP, '');
  if (!bare.trim()) return { error: 'Into which project? For example: move chat 3 to project Backup.' };
  const hit = nameAt(bare, projects);
  if (hit) return { n, project: projects[hit.i].path };
  const name = newName(bare).name;
  const at = flat.indexOf(name);
  return { n, newProject: at >= 0 ? text.slice(text.length - flat.length + at, text.length - flat.length + at + name.length) : name };
}

/** Tests point it at a stand-in on this computer; nothing else is taken. */
const TEST_API = process.env.IAGENTHUB_TEST_TELEGRAM_API ?? '';
const API = /^http:\/\/127\.0\.0\.1:\d+$/.test(TEST_API) ? TEST_API : 'https://api.telegram.org';
const TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;
/** A linked chat can type into the terminals, so the link code is long, random and short-lived. */
const LINK_TTL = 30 * 60_000;
const newLinkCode = () => randomBytes(16).toString('base64url');
/** A request that is longer can not be shown whole in one message, so it is answered in iAgentHub. */
const MAX_APPROVAL = 3200;
/** What may be answered from the phone; longer approvals only in iAgentHub. */
const PHONE_CHOICES: { id: AccessChoice; label: string; done: string }[] = [
  { id: 'once', label: 'This command only', done: 'Allowed: this command only' },
  { id: '30m', label: '30 min', done: 'Allowed for 30 min' },
  { id: 'deny', label: "Don't allow", done: 'Not allowed' },
];
/** The same answers for an iMonitoring change. */
const CHANGE_CHOICES: { id: AccessChoice; label: string; done: string }[] = [
  { id: 'once', label: 'This change only', done: 'Allowed: this change only' },
  { id: '30m', label: '30 min', done: 'Allowed for 30 min' },
  { id: 'deny', label: "Don't allow", done: 'Not allowed' },
];
const DEFAULT_EVENTS: TelegramState['events'] = { waiting: true, done: true, error: true, scheduled: true };

function statusWord(s: HubSession): string {
  switch (s.status) {
    case 'working':
      return 'working';
    case 'waiting':
      return 'needs you';
    case 'idle':
      return 'ready';
    case 'error':
      return 'error';
    case 'starting':
      return 'starting';
    default:
      return 'closed';
  }
}

/**
 * Notifications on the phone through a Telegram bot the user makes with @BotFather.
 * Replies to a notification are typed into that instance; only the linked chat is listened to.
 */
export class TelegramManager extends EventEmitter {
  private data: Saved = {};
  private offset = 0;
  private polling = false;
  private stopPoll?: AbortController;
  private lastError?: string;
  private lastSent?: number;
  /** Which instance a sent message was about, so a reply to it reaches that instance. */
  private sentFor = new Map<number, string>();
  private recent = new Map<string, number>();
  /** Numbers from the last /list, for /send. */
  private listed: string[] = [];
  /**
   * Instances written to from Telegram that still owe an answer: their next answer, question or
   * error goes back to the chat as a reply to that message, whatever the notification settings say.
   */
  private awaiting = new Map<string, { messageId: number; at: number }>();
  /** Moves of a chat into a project that wait for their Move button. */
  private moves = new Map<string, { id: string; to: { project?: string; newProject?: string }; files: string[]; at: number; messageId?: number; text: string }>();

  constructor(
    private file: string,
    private h: TelegramHandlers,
  ) {
    super();
    try {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8')) as Saved;
    } catch {
      this.data = {};
    }
    // Replies to messages sent before a restart still find their instance.
    for (const [m, id] of this.data.sent ?? []) this.sentFor.set(m, id);
    // Codes from older versions were short; make a new one.
    if (!this.data.chatId && this.data.linkCode && this.data.linkCode.length < 20) this.rotateCode(false);
    if (this.token()) void this.startPolling();
  }

  // ---------- settings ----------

  state(): TelegramState {
    if (this.data.token && !this.data.chatId && (!this.data.linkCode || Date.now() - (this.data.linkCodeAt ?? 0) > LINK_TTL)) this.rotateCode(false);
    return {
      configured: !!this.data.token,
      enabled: this.data.enabled !== false && !!this.data.chatId,
      botName: this.data.botName,
      chatName: this.data.chatName,
      linked: !!this.data.chatId,
      linkCode: this.data.chatId ? undefined : this.data.linkCode,
      events: { ...DEFAULT_EVENTS, ...(this.data.events ?? {}) },
      onlyAway: this.data.onlyAway !== false,
      allowReplies: this.data.allowReplies !== false,
      approvals: this.approvalsOn(),
      secure: safeStorage.isEncryptionAvailable(),
      error: this.lastError,
      lastSent: this.lastSent,
    };
  }

  /** A new link code; the old one stops working. */
  private rotateCode(save = true) {
    this.data.linkCode = newLinkCode();
    this.data.linkCodeAt = Date.now();
    if (save) this.save();
  }

  private save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (e) {
      console.error('[telegram] save failed', e);
    }
    this.emit('changed', this.state());
  }

  /** Allowed by the user here, for the chat linked now: text written into the file by something else does not count. */
  private approvalsOn(): boolean {
    if (!this.data.approvalsKey || !this.data.chatId || !safeStorage.isEncryptionAvailable()) return false;
    try {
      const k = JSON.parse(safeStorage.decryptString(Buffer.from(this.data.approvalsKey, 'base64'))) as { approvals?: boolean; chat?: number };
      return k.approvals === true && k.chat === this.data.chatId;
    } catch {
      return false;
    }
  }

  private token(): string | undefined {
    const t = this.data.token;
    if (!t) return undefined;
    if (!this.data.encrypted) return t;
    try {
      return safeStorage.decryptString(Buffer.from(t, 'base64'));
    } catch {
      return undefined;
    }
  }

  async setToken(raw: string): Promise<TelegramState> {
    const token = String(raw ?? '').trim();
    if (!TOKEN_RE.test(token)) throw new Error('That does not look like a bot token. It looks like 123456789:AAH… and comes from @BotFather.');
    const me = (await this.call(token, 'getMe', {})) as { username?: string };
    this.stopPolling();
    const secure = safeStorage.isEncryptionAvailable();
    if (!secure && process.argv.includes('--headless-worker')) throw new Error('The worker needs an unlocked OS key store.');
    this.data = {
      ...this.data,
      token: secure ? safeStorage.encryptString(token).toString('base64') : token,
      encrypted: secure,
      botName: me.username,
      chatId: undefined,
      chatName: undefined,
      // A new bot or chat never inherits the right to approve.
      approvals: undefined,
      approvalsKey: undefined,
      linkCode: newLinkCode(),
      linkCodeAt: Date.now(),
      enabled: true,
    };
    this.lastError = undefined;
    this.moves.clear();
    this.save();
    void this.startPolling();
    return this.state();
  }

  set(patch: Partial<Pick<TelegramState, 'enabled' | 'events' | 'onlyAway' | 'allowReplies' | 'approvals'>>): TelegramState {
    if (typeof patch.approvals === 'boolean') {
      if (patch.approvals && !safeStorage.isEncryptionAvailable()) throw new Error('This system can not seal the setting, so server access can not be approved from Telegram here.');
      this.data.approvals = undefined;
      this.data.approvalsKey =
        patch.approvals && this.data.chatId ? safeStorage.encryptString(JSON.stringify({ approvals: true, chat: this.data.chatId })).toString('base64') : undefined;
      // Buttons sent before stop working.
      if (!patch.approvals) for (const id of [...this.asked.keys()]) void this.closeApproval(id, 'Answer it in iAgentHub.');
    }
    if (typeof patch.enabled === 'boolean') this.data.enabled = patch.enabled;
    if (typeof patch.onlyAway === 'boolean') this.data.onlyAway = patch.onlyAway;
    if (typeof patch.allowReplies === 'boolean') this.data.allowReplies = patch.allowReplies;
    // A Move button sent before does nothing once answering from Telegram is off.
    if (patch.allowReplies === false) this.moves.clear();
    if (patch.events) this.data.events = { ...DEFAULT_EVENTS, ...(this.data.events ?? {}), ...patch.events };
    this.save();
    return this.state();
  }

  async test(): Promise<TelegramState> {
    if (!this.data.chatId) throw new Error('Link your chat first: send the code to the bot.');
    await this.send('iAgentHub: this is a test. Notifications arrive here. Reply to one of them to type into that instance.');
    return this.state();
  }

  forget(): TelegramState {
    this.stopPolling();
    this.data = {};
    this.lastError = undefined;
    this.sentFor.clear();
    this.moves.clear();
    try {
      fs.rmSync(this.file, { force: true });
    } catch {
      /* nothing saved */
    }
    this.emit('changed', this.state());
    return this.state();
  }

  // ---------- sending ----------

  private async call(token: string, method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const res = await fetch(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal ?? AbortSignal.timeout(20_000),
    });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: unknown; description?: string };
    if (!j.ok) throw new Error(j.description ? `Telegram: ${j.description}` : `Telegram answered ${res.status}.`);
    return j.result;
  }

  private async send(text: string, aboutId?: string, replyTo?: number): Promise<void> {
    const token = this.token();
    if (!token || !this.data.chatId) return;
    try {
      const body: Record<string, unknown> = { chat_id: this.data.chatId, text: text.slice(0, 4000), disable_web_page_preview: true };
      if (replyTo) body.reply_parameters = { message_id: replyTo, allow_sending_without_reply: true };
      const r = (await this.call(token, 'sendMessage', body)) as { message_id?: number };
      if (aboutId && r.message_id) {
        this.sentFor.set(r.message_id, aboutId);
        if (this.sentFor.size > 500) this.sentFor.delete(this.sentFor.keys().next().value as number);
        this.data.sent = [...this.sentFor.entries()].slice(-300);
        this.save();
      }
      this.lastSent = Date.now();
      if (this.lastError) {
        this.lastError = undefined;
        this.emit('changed', this.state());
      }
    } catch (e) {
      this.lastError = (e as Error).message;
      this.emit('changed', this.state());
    }
  }

  /** A Notify step is explicit and has no terminal to reply to. */
  async workflowMessage(text: string) {
    const chat = this.data.chatId;
    while (text && chat && this.data.chatId === chat && this.data.enabled !== false) {
      // Keep the full message without splitting a pair of UTF-16 code units.
      const end = /[\uD800-\uDBFF]/.test(text.charAt(3999)) ? 3999 : 4000;
      await this.send(text.slice(0, end));
      text = text.slice(end);
    }
  }

  /** A status change worth telling the phone about. */
  notify(s: HubSession, kind: Kind, title: string, body: string, appFocused: boolean) {
    const st = this.state();
    // An answer to something sent from Telegram always goes back there, as a reply to it.
    const asked = this.awaiting.get(s.id);
    if (asked && kind !== 'scheduled' && st.linked && Date.now() - asked.at < 6 * 3600_000) {
      this.awaiting.delete(s.id);
      const folder = path.basename(s.worktreePath || s.cwd || '');
      const agent = AGENT_LABEL[asAgent(s.agent)];
      const hint = kind === 'waiting' ? '\n\nReply to this message to answer.' : '';
      const text = body.length > 3500 ? body.slice(0, 3499) + '…' : body;
      void this.send(`${title}\n${text}\n\n${agent} · ${folder}${hint}`, s.id, asked.messageId);
      this.recent.set(`${s.id}:${kind}`, Date.now());
      return;
    }
    if (!st.enabled || !st.events[kind]) return;
    if (st.onlyAway && appFocused) return;
    const key = `${s.id}:${kind}`;
    const now = Date.now();
    if (now - (this.recent.get(key) ?? 0) < 15_000) return;
    this.recent.set(key, now);
    const agent = AGENT_LABEL[asAgent(s.agent)];
    const folder = path.basename(s.worktreePath || s.cwd || '');
    const hint = kind === 'waiting' && st.allowReplies ? '\n\nReply to this message to answer. A single key such as 1, 2 or y is pressed as it is.' : '';
    void this.send(`${title}\n${body.length > 1500 ? body.slice(0, 1499) + '…' : body}\n\n${agent} · ${folder}${hint}`, s.id);
  }

  // ---------- server requests ----------

  /** Requests shown in the chat: which message, and its text. */
  private asked = new Map<string, { messageId: number; text: string; entities: unknown[]; change?: boolean }>();
  /** Voice messages turned into text that wait for Send: key → the message as if it had been typed. */
  private heard = new Map<string, { m: TgMessage; at: number; messageId?: number }>();
  /** Workflow Approval steps shown in the chat: key → which run and step, and the message. */
  private oks = new Map<string, { runId: string; step: number; messageId?: number; text: string }>();

  /** A workflow Approval step, with Approve and Not approved, under the same setting as server requests. */
  async askOk(r: { runId: string; step: number; workflow: string; message: string; until: number }, appFocused: boolean) {
    const st = this.state();
    const token = this.token();
    if (!st.enabled || !st.approvals || !token || !this.data.chatId || (st.onlyAway && appFocused)) return;
    const line = (s: string, max: number) => visible(String(s)).replace(/\s+/g, ' ').trim().slice(0, max);
    const t = new Date(r.until);
    const head = `Workflow ${line(r.workflow, 80)} · Step ${r.step} waits for your OK (until ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}).`;
    const body = visible(r.message);
    if (head.length + body.length > MAX_APPROVAL) return this.send(`${head}\n\nThe question is too long to show here whole (${body.length} characters). Answer it in iAgentHub.`);
    const text = `${head}\n\n${body}`;
    const key = randomBytes(6).toString('hex');
    const entry: { runId: string; step: number; messageId?: number; text: string } = { runId: r.runId, step: r.step, text };
    this.oks.set(key, entry);
    try {
      const m = (await this.call(token, 'sendMessage', {
        chat_id: this.data.chatId,
        text,
        disable_web_page_preview: true,
        reply_markup: { inline_keyboard: [[{ text: 'Approve', callback_data: `w:${key}:yes` }, { text: 'Not approved', callback_data: `w:${key}:no` }]] },
      })) as { message_id?: number };
      entry.messageId = m.message_id;
      // Answered or ended while the message was on its way.
      if (!this.oks.has(key) && m.message_id)
        void this.call(token, 'editMessageText', { chat_id: this.data.chatId, message_id: m.message_id, text: `${text}\n\nIt no longer waits.` }).catch(() => {});
      this.lastSent = Date.now();
    } catch (e) {
      this.oks.delete(key);
      this.lastError = (e as Error).message;
      this.emit('changed', this.state());
    }
  }

  /** An Approval step was answered (here or in iAgentHub) or does not wait any more: the buttons go. */
  closeOk(runId: string, step: number, result: string) {
    const token = this.token();
    for (const [key, o] of this.oks) {
      if (o.runId !== runId || o.step !== step) continue;
      this.oks.delete(key);
      if (token && this.data.chatId && o.messageId)
        void this.call(token, 'editMessageText', { chat_id: this.data.chatId, message_id: o.messageId, text: `${o.text}\n\n${result}` }).catch(() => {});
    }
  }

  /** A server request, with buttons, when the user allowed that. */
  async askApproval(r: AccessRequest, appFocused: boolean) {
    const st = this.state();
    const token = this.token();
    if (!st.enabled || !st.approvals || !token || !this.data.chatId || (st.onlyAway && appFocused)) return;
    const cmd = visible(r.detail);
    // One line each: a title the agent made up can not look like another line of this message.
    const line = (s: string, max: number) => visible(String(s)).replace(/\s+/g, ' ').trim().slice(0, max);
    const head = `Server: ${line(r.entryName, 80)} (${line(r.host, 120)})\n${r.kind === 'ssh' ? 'Runs a command' : r.kind === 'ps' ? 'Runs a PowerShell command' : 'Calls the web API'}. Asked by: ${line(r.instance, 60)} (${AGENT_LABEL[asAgent(r.agent)]})${r.unlisted ? `\nNot on your list: allowing it also adds it to the list for ${AGENT_LABEL[asAgent(r.agent)]}.` : ''}${r.notReadOnly ? `\nThis server reads without asking, but this is not only reading: ${line(r.notReadOnly, 160)}.` : ''}`;
    if (head.length + cmd.length > MAX_APPROVAL) return this.send(`${head}\n\nThe command is too long to show here whole (${cmd.length} characters). Answer it in iAgentHub.`);
    const start = `${head}\n\n`;
    const entities = [{ type: 'pre', offset: start.length, length: cmd.length }];
    const text = `${start}${cmd}\n\n30 min allows any command of this instance on this server.`;
    try {
      const m = (await this.call(token, 'sendMessage', {
        chat_id: this.data.chatId,
        text,
        entities,
        disable_web_page_preview: true,
        reply_markup: { inline_keyboard: [PHONE_CHOICES.slice(0, 2), PHONE_CHOICES.slice(2)].map((row) => row.map((c) => ({ text: c.label, callback_data: `a:${r.id}:${c.id}` }))) },
      })) as { message_id?: number };
      if (!m.message_id) return;
      this.asked.set(r.id, { messageId: m.message_id, text, entities });
      // Answered while the message was on its way.
      if (!this.h.waits(r.id)) void this.closeApproval(r.id, 'It no longer waits.');
      this.lastSent = Date.now();
    } catch (e) {
      this.lastError = (e as Error).message;
      this.emit('changed', this.state());
    }
  }

  /** An iMonitoring change an agent asks for, with buttons, under the same setting as server requests. */
  async askChange(a: { id: string; agent: string; instance: string; tenant: string; what: string; body: string; timed: boolean }, appFocused: boolean) {
    const st = this.state();
    const token = this.token();
    if (!st.enabled || !st.approvals || !token || !this.data.chatId || (st.onlyAway && appFocused)) return;
    const line = (s: string, max: number) => visible(String(s)).replace(/\s+/g, ' ').trim().slice(0, max);
    const head = `iMonitoring change in ${line(a.tenant, 80)}\n${line(a.what, 400)}\nAsked by: ${line(a.instance, 60)} (${AGENT_LABEL[asAgent(a.agent)]})`;
    const body = visible(a.body);
    if (head.length + body.length > MAX_APPROVAL) return this.send(`${head}\n\nThe change is too long to show here whole (${body.length} characters). Answer it in iAgentHub.`);
    const start = `${head}\n\n`;
    const entities = [{ type: 'pre', offset: start.length, length: body.length }];
    const text = `${start}${body}${a.timed ? '\n\n30 min lets this chat pause, resume, run checks and acknowledge alarms in this tenant without asking.' : ''}`;
    const choices = a.timed ? [CHANGE_CHOICES.slice(0, 2), CHANGE_CHOICES.slice(2)] : [[CHANGE_CHOICES[0], CHANGE_CHOICES[2]]];
    try {
      const m = (await this.call(token, 'sendMessage', {
        chat_id: this.data.chatId,
        text,
        entities,
        disable_web_page_preview: true,
        reply_markup: { inline_keyboard: choices.map((row) => row.map((c) => ({ text: c.label, callback_data: `a:${a.id}:${c.id}` }))) },
      })) as { message_id?: number };
      if (!m.message_id) return;
      this.asked.set(a.id, { messageId: m.message_id, text, entities, change: true });
      if (!this.h.waits(a.id)) void this.closeApproval(a.id, 'It no longer waits.');
      this.lastSent = Date.now();
    } catch (e) {
      this.lastError = (e as Error).message;
      this.emit('changed', this.state());
    }
  }

  /** It was answered, here or in iAgentHub: the buttons go and the message says how. */
  async closeApproval(requestId: string, how: AccessChoice | string) {
    const a = this.asked.get(requestId);
    const token = this.token();
    if (!a) return;
    this.asked.delete(requestId);
    if (!token || !this.data.chatId) return;
    const words: Record<string, string> = { '2h': 'Allowed for 2 hours', '8h': 'Allowed for 8 hours' };
    const done = (a.change ? CHANGE_CHOICES : PHONE_CHOICES).find((c) => c.id === how)?.done ?? words[how] ?? how;
    try {
      await this.call(token, 'editMessageText', { chat_id: this.data.chatId, message_id: a.messageId, text: `${a.text}\n\n${done}`, entities: a.entities, disable_web_page_preview: true });
    } catch {
      /* the message stays as it was; its buttons do nothing any more */
    }
  }

  private async onButton(token: string, q: { id: string; data?: string; from?: { id: number }; message?: { message_id: number; chat?: { id: number } } }) {
    const answer = (text: string) => this.call(token, 'answerCallbackQuery', { callback_query_id: q.id, text }).catch(() => {});
    // Only the linked private chat, only the person it belongs to, only on the message this request was sent as.
    if (!this.data.chatId || q.from?.id !== this.data.chatId || q.message?.chat?.id !== this.data.chatId) return answer('Not allowed.');
    const v = /^v:([0-9a-f]{12}):(send|cancel)$/.exec(q.data ?? '');
    if (v) {
      const h = this.heard.get(v[1]);
      if (!h || h.messageId !== q.message?.message_id || Date.now() - h.at > HEARD_TTL) return answer('This no longer waits.');
      this.heard.delete(v[1]);
      const text = h.m.text ?? '';
      const done = v[2] === 'send' ? 'Sent.' : 'Not sent.';
      void this.call(token, 'editMessageText', { chat_id: this.data.chatId, message_id: h.messageId, text: `${text}\n\n${done}`.slice(0, 4000) }).catch(() => {});
      await answer(done);
      if (v[2] === 'send') await this.onMessage(token, h.m);
      return;
    }
    const mv = /^mv:([0-9a-f]{12}):(move|cancel)$/.exec(q.data ?? '');
    if (mv) {
      const o = this.moves.get(mv[1]);
      if (!o || o.messageId !== q.message?.message_id || Date.now() - o.at > HEARD_TTL) return answer('This no longer waits.');
      this.moves.delete(mv[1]);
      if (this.data.allowReplies === false) return answer('Answering from Telegram is turned off in iAgentHub → Settings → Telegram.');
      const edit = (end: string) => this.call(token, 'editMessageText', { chat_id: this.data.chatId, message_id: o.messageId, text: `${o.text}\n\n${end}`.slice(0, 4000) }).catch(() => {});
      if (mv[2] === 'cancel') {
        void edit('Not moved.');
        return answer('Not moved.');
      }
      await answer('Moving…');
      try {
        // Only the files the message showed, not ones made since.
        const r = await this.h.moveChat!(o.id, o.to, o.files);
        void edit('Moved.');
        const at = this.listed.indexOf(o.id);
        if (at >= 0) this.listed[at] = r.id;
        else this.listed.push(r.id);
        this.data.lastTarget = r.id;
        this.save();
        await this.send(`${r.chat} goes on in ${r.folder} as chat ${this.listed.indexOf(r.id) + 1}, with what was said. ${r.copied === 1 ? '1 file was' : `${r.copied} files were`} copied${r.skipped ? `, ${r.skipped} not (a file with that name is already there)` : ''}. Your next messages go there.`);
      } catch (e) {
        void edit('Not moved.');
        await this.send(`It was not moved: ${(e as Error).message}`);
      }
      return;
    }
    const w = /^w:([0-9a-f]{12}):(yes|no)$/.exec(q.data ?? '');
    if (w) {
      const o = this.oks.get(w[1]);
      if (!o || o.messageId !== q.message?.message_id) return answer('This no longer waits.');
      const st = this.state();
      if (!st.enabled || !st.approvals) return answer('Turned off in iAgentHub → Settings → Telegram.');
      const why = this.h.answerOk ? this.h.answerOk(o.runId, o.step, w[2] === 'yes') : 'This no longer waits.';
      if (why) {
        this.closeOk(o.runId, o.step, why);
        return answer(why);
      }
      return answer(w[2] === 'yes' ? 'Approved.' : 'Not approved.');
    }
    const m = /^a:([0-9a-f-]{36}):(once|30m|deny)$/.exec(q.data ?? '');
    const shown = m ? this.asked.get(m[1]) : undefined;
    if (!m || !shown || shown.messageId !== q.message?.message_id) return answer('This request no longer waits.');
    const st = this.state();
    if (!st.enabled || !st.approvals) return answer('Turned off in iAgentHub → Settings → Telegram.');
    const ok = this.h.decide(m[1], m[2] as AccessChoice);
    if (!ok) void this.closeApproval(m[1], 'It no longer waits.');
    await answer(ok ? (shown.change ? CHANGE_CHOICES : PHONE_CHOICES).find((c) => c.id === m[2])!.done : 'This request no longer waits.');
  }

  // ---------- receiving ----------

  private stopPolling() {
    this.polling = false;
    this.stopPoll?.abort();
    this.stopPoll = undefined;
  }

  private async startPolling() {
    if (this.polling) return;
    const token = this.token();
    if (!token) return;
    this.polling = true;
    // Skip what was sent while the app was closed.
    try {
      const old = (await this.call(token, 'getUpdates', { offset: -1, timeout: 0 })) as { update_id: number }[];
      if (old.length) this.offset = old[old.length - 1].update_id + 1;
    } catch (e) {
      this.lastError = (e as Error).message;
    }
    while (this.polling) {
      this.stopPoll = new AbortController();
      try {
        const ups = (await this.call(token, 'getUpdates', { offset: this.offset, timeout: 25, allowed_updates: ['message', 'callback_query'] }, AbortSignal.any([this.stopPoll.signal, AbortSignal.timeout(40_000)]))) as {
          update_id: number;
          message?: TgMessage;
          callback_query?: { id: string; data?: string; from?: { id: number }; message?: { message_id: number; chat?: { id: number } } };
        }[];
        for (const u of ups) {
          this.offset = u.update_id + 1;
          if (u.message) await this.onMessage(token, u.message);
          else if (u.callback_query) await this.onButton(token, u.callback_query);
        }
      } catch (e) {
        if (!this.polling) break;
        const msg = (e as Error).message;
        if (/Unauthorized|Not Found/i.test(msg)) {
          this.lastError = 'The bot token no longer works. Set it up again.';
          this.emit('changed', this.state());
          this.polling = false;
          break;
        }
        // Offline or Telegram busy: try again in a while.
        await new Promise((r) => setTimeout(r, 15_000));
      }
    }
  }

  /** `viaVoice`: a voice message (its note), sent as it was heard; the answer then shows what was sent. */
  private async onMessage(token: string, m: TgMessage, viaVoice?: string): Promise<void> {
    const text = (m.text ?? '').trim();
    // Linking: the first private chat that sends the code becomes the one we talk to.
    if (!this.data.chatId) {
      const code = this.data.linkCode;
      const fresh = !!code && Date.now() - (this.data.linkCodeAt ?? 0) <= LINK_TTL;
      if (m.chat.type === 'private' && fresh && (text === code || text === `/start ${code}`)) {
        this.data.chatId = m.chat.id;
        this.data.chatName = m.chat.username ? `@${m.chat.username}` : m.chat.first_name || 'your chat';
        this.data.linkCode = undefined;
        this.data.linkCodeAt = undefined;
        this.save();
        this.emit('linked', this.data.chatName);
        await this.send('Linked to iAgentHub. You get a message here when an instance needs you, finishes or stops. Send /list to see them.');
      }
      // Anything else is ignored: with 128 random bits guessing gets nowhere, and nobody else's
      // messages can change the code while the owner is linking.
      return;
    }
    // Nobody else may talk to the instances.
    if (m.chat.id !== this.data.chatId) return;
    // A voice message: turned into text (Settings → Voice dictation), then sent or shown with a Send button.
    const voice = m.voice ?? m.audio;
    if (!text && voice) {
      if (this.data.allowReplies === false) return this.send('Answering from Telegram is turned off in iAgentHub → Settings → Telegram.');
      if (!this.h.dictationReady()) return this.send('To send voice messages, set up Voice dictation in iAgentHub → Settings → Voice dictation.');
      let heard = '';
      let note = '';
      try {
        const t = await this.hear(token, voice);
        const listed = this.listed.length ? this.listed : this.h.list().filter((x) => x.managed && x.alive).map((x) => x.id);
        heard = numberAsChat(tidyHeard(t.text), listed);
        if (t.fellBack) note = `\n\n(Through ${t.via === 'openai' ? 'OpenAI' : 'your speech server'}: ${t.fellBack})`;
      } catch (e) {
        return this.send(`The voice message could not be turned into text: ${(e as Error).message}`);
      }
      if (!heard) return this.send('Nothing could be heard in that voice message.');
      const typed: TgMessage = { ...m, voice: undefined, audio: undefined, text: heard };
      // "chat 4, send, …" (or "send, …"): straight to the chat, without the Heard step.
      const alive = this.h.list().filter((x) => x.managed && x.alive);
      const now = sendNow(heard, alive.map((x) => ({ id: x.id, name: this.h.name(x) })), this.listed.length ? this.listed : alive.map((x) => x.id));
      if (now !== null) return this.onMessage(token, { ...typed, text: now }, note);
      if (this.h.dictationMode() === 'send') return this.onMessage(token, typed, note);
      for (const [k, h] of this.heard) if (Date.now() - h.at > HEARD_TTL) this.heard.delete(k);
      const key = randomBytes(6).toString('hex');
      const entry: { m: TgMessage; at: number; messageId?: number } = { m: typed, at: Date.now() };
      this.heard.set(key, entry);
      try {
        const r = (await this.call(token, 'sendMessage', {
          chat_id: this.data.chatId,
          // Only what was heard, so it reads (and copies) as the text itself.
          text: `${heard}${note}`.slice(0, 4000),
          reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
          reply_markup: { inline_keyboard: [[{ text: 'Send', callback_data: `v:${key}:send` }, { text: 'Cancel', callback_data: `v:${key}:cancel` }]] },
        })) as { message_id?: number };
        entry.messageId = r.message_id;
      } catch (e) {
        this.heard.delete(key);
        this.lastError = (e as Error).message;
      }
      return;
    }
    // Spoken commands, for voice messages: the whole message is just the word.
    const word = plain(text);
    if (/^(list|lista|spisak|liste|chats|chatovi)$/.test(word) || /^\/list\b/i.test(text) || /^\/start\b/i.test(text)) return this.sendList();
    if (/^(today|danas|heute)$/.test(word)) return this.send(await this.h.today().catch(() => 'Today could not be put together.'));
    if (/^\/today\b/i.test(text)) return this.send(await this.h.today().catch(() => 'Today could not be put together.'));
    if (/^\/help\b/i.test(text))
      return this.send('Reply to a notification to type into that instance.\n/list (or just "list") shows the instances with numbers.\n/today shows what was done today.\n"chat 2 your text" or "chat <its name> your text" types into that one; in a voice message the number alone works too ("Two, your text"). "chat 2" alone sends your next messages there. /send 2 text and /2 text work too.\n"new chat, Codex, project <name>: your text" (or /new) starts a chat: Claude, Codex, Gemini or an own LLM by its name, in a project, a "new project <name>" or No project. "projects" lists them. "move chat 3 to project <name>" (or /move 3 <name>) moves a chat into a project.');
    if (this.data.allowReplies === false) return this.send('Answering from Telegram is turned off in iAgentHub → Settings → Telegram.');
    if (await this.chatsAndProjects(m, text)) return;
    let target: string | undefined;
    let body = text;
    // "/send 2 text", or shorter "/2 text".
    const sendCmd = /^\/(?:send\s+)?(\d+)\s+([\s\S]+)$/i.exec(text);
    const alive = () => this.h.list().filter((x) => x.managed && x.alive);
    const spoken = sendCmd ? null : pickChat(text, alive().map((x) => ({ id: x.id, name: this.h.name(x) })), this.listed.length ? this.listed : alive().map((x) => x.id));
    if (spoken) {
      if (spoken.missing) return this.send('No chat with that number or name. Send "list" to see them.');
      target = spoken.id;
      body = spoken.body;
    } else if (sendCmd) {
      if (!this.listed.length) this.listed = alive().map((x) => x.id);
      target = this.listed[Number(sendCmd[1]) - 1];
      body = sendCmd[2].trim();
      if (!target) return this.send('No such number. Send /list to see the numbers.');
    } else if (m.reply_to_message) target = this.sentFor.get(m.reply_to_message.message_id);
    else if (text.startsWith('/')) return this.send('Unknown command. /list shows the instances, /send 2 text (or /2 text) types into one, and a plain message goes to the instance you last wrote to.');
    else {
      // A plain message: to the instance last written to from here, or the only one running.
      const last = this.data.lastTarget && alive().find((x) => x.id === this.data.lastTarget);
      const only = alive().length === 1 ? alive()[0] : undefined;
      target = (last || only)?.id;
    }
    if (!target) return this.send('Which instance? Reply to a notification, or use /send <number> <text> (numbers from /list).');
    const s = this.h.list().find((x) => x.id === target);
    if (!s || !s.alive) return this.send('That instance is not running any more.');
    if (this.h.atShell(s.id)) return this.send(`${AGENT_LABEL[asAgent(s.agent)]} is not running in ${this.h.name(s)} any more, so nothing was sent: it would run as a command there. Start it again in iAgentHub with Continue.`);
    if (this.data.lastTarget !== s.id) {
      this.data.lastTarget = s.id;
      this.save();
    }
    if (!body) return this.send(`Your next messages go to ${this.h.name(s)}.`);
    // A single key (a menu choice) is pressed as it is. An answer to a question it shows is typed in and confirmed.
    // Other text is sent like a message lined up in iAgentHub: Enter only once the agent has all of it (an Enter
    // that came sooner became a new line, and the message stayed in its input).
    if (/^[0-9a-zA-Z]$/.test(body)) this.h.write(s.id, body);
    else if (s.status === 'waiting') {
      this.h.write(s.id, asPaste(body));
      setTimeout(() => !this.h.atShell(s.id) && this.h.write(s.id, '\r'), 400 + Math.min(4000, body.length * 2));
    } else if (!(await this.h.say(s.id, body))) {
      return this.send(`${this.h.name(s)} did not take it: the text may be in its input, not sent. Look in iAgentHub and press Enter there.`);
    }
    // Its answer comes back here as a reply to this message.
    this.awaiting.set(s.id, { messageId: m.message_id, at: Date.now() });
    await this.send(viaVoice !== undefined ? `Sent to ${this.h.name(s)}: ${body}${viaVoice}\n\nThe answer comes here.` : `Sent to ${this.h.name(s)}. The answer comes here.`);
    void token;
  }

  /** New chat, move a chat into a project, and the list of projects. True when the message was one of them. */
  private async chatsAndProjects(m: TgMessage, text: string): Promise<boolean> {
    if (!this.h.projects || !this.h.startChat || !this.h.moveChat || !this.h.movePreview) return false;
    if (/^(projects|projekti|projekte|\/projects)$/.test(plain(text)) || /^\/projects\b/i.test(text)) {
      const list = await this.h.projects().catch(() => []);
      await this.send(
        list.length
          ? `Projects in your projects folder, newest first:\n${list.slice(0, 40).map((p) => `- ${p.name}`).join('\n')}${list.length > 40 ? `\n… and ${list.length - 40} more` : ''}\n\nStart a chat in one: "new chat, Codex, project <name>: your text".`
          : 'Your projects folder has no projects yet. "new chat, new project <name>: your text" makes one.',
      );
      return true;
    }
    const looksNew = /^\s*(?:\/new\b|(?:new|novi|nov|nova|novu|neuer|neues|neu)\s+(?:chat|chatu|cet|cat|chet|chatt|4|instance|instanca|instancu)\b)/i.test(text.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
    const looksMove = /^\s*(?:\/move\b|prebaci|premesti|pomeri|move|verschieb)/i.test(text);
    if (!looksNew && !looksMove) return false;
    const projects = await this.h.projects().catch(() => []);
    if (looksNew) {
      const ask = parseNewChat(text, this.h.ownLlms?.() ?? [], projects);
      if (!ask) return false;
      if ('error' in ask) {
        await this.send(ask.error);
        return true;
      }
      try {
        const r = await this.h.startChat(ask);
        if (!this.listed.length) this.listed = this.h.list().filter((x) => x.managed && x.alive && x.id !== r.id).map((x) => x.id);
        if (!this.listed.includes(r.id)) this.listed.push(r.id);
        this.data.lastTarget = r.id;
        this.save();
        if (ask.task) this.awaiting.set(r.id, { messageId: m.message_id, at: Date.now() });
        await this.send(
          `Started ${r.label} in ${r.folder} as chat ${this.listed.indexOf(r.id) + 1}.` +
            (ask.task ? ' The answer comes here.' : ' Your next messages go there.') +
            (r.asks ? ' It asks before every change; answer here with 1 or y.' : ''),
        );
      } catch (e) {
        await this.send(`The chat was not started: ${(e as Error).message}`);
      }
      return true;
    }
    const mv = parseMove(text, projects);
    if (!mv) return false;
    if ('error' in mv) {
      await this.send(mv.error);
      return true;
    }
    const ids = this.listed.length ? this.listed : this.h.list().filter((x) => x.managed && x.alive).map((x) => x.id);
    const id = ids[mv.n - 1];
    if (!id) {
      await this.send('No chat with that number. Send "list" to see them.');
      return true;
    }
    const to = mv.newProject !== undefined ? { newProject: mv.newProject } : { project: mv.project };
    let p: MovePreview;
    try {
      p = await this.h.movePreview(id, to);
    } catch (e) {
      await this.send(`It can not be moved: ${(e as Error).message}`);
      return true;
    }
    const files = p.from
      ? `Its files are not copied: they stay in ${p.from}.`
      : p.files.length
        ? `It copies ${p.files.length === 1 ? '1 file' : `${p.files.length} files`} there: ${p.files.slice(0, 15).join(', ')}${p.files.length > 15 ? ` and ${p.files.length - 15} more (see them with Move to a project in iAgentHub)` : ''}.${p.more ? ' More were left out: too many or too large.' : ''}`
        : 'It made no files there to copy.';
    const body = `Move ${p.chat} into ${p.creates ? `a new project "${p.folder}" (the folder is made in your projects folder)` : `the project ${p.folder}`}?\n\n${files}${p.from ? '' : ' The originals stay in No project.'} A new chat goes on there with what was said, and this one is closed.`;
    for (const [k, o] of this.moves) if (Date.now() - o.at > HEARD_TTL) this.moves.delete(k);
    const key = randomBytes(6).toString('hex');
    const entry: { id: string; to: { project?: string; newProject?: string }; files: string[]; at: number; messageId?: number; text: string } = { id, to, files: p.files, at: Date.now(), text: body };
    this.moves.set(key, entry);
    try {
      const r = (await this.call(this.token()!, 'sendMessage', {
        chat_id: this.data.chatId,
        text: body.slice(0, 4000),
        reply_markup: { inline_keyboard: [[{ text: 'Move', callback_data: `mv:${key}:move` }, { text: 'Cancel', callback_data: `mv:${key}:cancel` }]] },
      })) as { message_id?: number };
      entry.messageId = r.message_id;
    } catch (e) {
      this.moves.delete(key);
      this.lastError = (e as Error).message;
    }
    return true;
  }

  /** A voice message from Telegram as text. */
  private async hear(token: string, f: TgFile): Promise<{ text: string; via: 'server' | 'openai'; fellBack?: string }> {
    if ((f.file_size ?? 0) > 20 * 1024 * 1024) throw new Error('it is too long.');
    const info = (await this.call(token, 'getFile', { file_id: f.file_id })) as { file_path?: string };
    if (!info.file_path) throw new Error('Telegram did not give the file.');
    const r = await fetch(`${API}/file/bot${token}/${info.file_path}`, { signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`Telegram answered ${r.status}.`);
    const audio = Buffer.from(await r.arrayBuffer());
    const mime = f.mime_type || 'audio/ogg';
    const ext = /ogg|opus/.test(mime) ? 'ogg' : /mpeg|mp3/.test(mime) ? 'mp3' : /mp4|m4a|aac/.test(mime) ? 'm4a' : /wav/.test(mime) ? 'wav' : 'ogg';
    return this.h.transcribe(audio, mime, `voice.${ext}`, f.duration);
  }

  private async sendList() {
    const alive = this.h.list().filter((s) => s.managed && s.alive);
    this.listed = alive.map((s) => s.id);
    if (!alive.length) return this.send('No instance is running.');
    await this.send(alive.map((s, i) => {
      const on = this.h.where?.(s);
      return `${i + 1}. ${this.h.name(s)} (${AGENT_LABEL[asAgent(s.agent)]}) · ${statusWord(s)}${on ? ` · on ${on}` : ''}`;
    }).join('\n') + '\n\n"chat 2 your text" (or "/2 your text", "chat <its name> your text"; spoken also just "Two, your text") types into one of them; "chat 2" alone sends your next messages there. A plain message goes to the one you last wrote to.');
  }
}
