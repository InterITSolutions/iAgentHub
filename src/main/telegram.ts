import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { safeStorage } from 'electron';
import { asPaste } from '../shared/paste';
import { visible } from '../shared/visible';
import type { AccessChoice, AccessRequest, HubSession, TelegramState } from '../shared/types';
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
        heard = tidyHeard(t.text);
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
      return this.send('Reply to a notification to type into that instance.\n/list (or just "list") shows the instances with numbers.\n/today shows what was done today.\n"chat 2 your text" or "chat <its name> your text" types into that one, also spoken in a voice message; "chat 2" alone sends your next messages there. /send 2 text and /2 text work too.');
    if (this.data.allowReplies === false) return this.send('Answering from Telegram is turned off in iAgentHub → Settings → Telegram.');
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
    }).join('\n') + '\n\n"chat 2 your text" (or "chat <its name> your text", also spoken) types into one of them; "chat 2" alone sends your next messages there. A plain message goes to the one you last wrote to.');
  }
}
