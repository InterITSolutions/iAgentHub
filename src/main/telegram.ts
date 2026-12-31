import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomInt } from 'node:crypto';
import { visible } from '../shared/visible';
import type { AccessChoice, AccessRequest, AgentKind, HubSession, TelegramState } from '../shared/types';
import { AGENT_LABEL, asAgent } from '../shared/agents';
import {
  PHONE_CHOICES, Lines, choiceDone, cutAt, fullName, inOrder, likely, mainWord, one, parseMoveHere, findPast, parseNewChat, pastLabel, pastPress, pastView, pastWord, type PastList, pickChat, plain, questionOf, safeName, statusMark,
  staged, LOCKED, NOT_SENT, NOT_TYPED, type PhoneChoice, type PhoneHandlers, type PhoneKind,
} from './phones';
import type { MainAnswer } from './phoneMain';
import { safeStorage, secureStore } from './keystore';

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
  /** Server requests may be answered there: sealed by the operating system together with the chat it counts for. */
  approvalsKey?: string;
  /** The topic for everything that is not one chat. */
  mainTopic?: number;
  /** Topics: chat id → its topic. */
  topics?: Record<string, { id: number; name: string; at: number }>;
  /** Without topics: messages of a chat [message, chat], the newest last, so a reply to one goes to that chat. Only for this bot and conversation. */
  said?: [number, string][];
}

type TgFile = { file_id: string; mime_type?: string; duration?: number; file_size?: number; file_name?: string };
type TgMessage = {
  message_id: number;
  message_thread_id?: number;
  is_topic_message?: boolean;
  media_group_id?: string;
  text?: string;
  caption?: string;
  voice?: TgFile;
  audio?: TgFile;
  document?: TgFile;
  video?: TgFile;
  photo?: TgFile[];
  reply_to_message?: { message_id: number };
  chat: { id: number; type: string; first_name?: string; username?: string };
};
/** A message as it is worked with: what it says, its files, and the topic it stands in (none: the main one). */
type Said = { id: number; topic?: number; to?: number; text: string; files: TgFile[] };
type TgButton = { text: string; callback_data?: string; url?: string; style?: 'primary' | 'success' | 'danger' };
type Query = { id: string; data?: string; from?: { id: number }; message?: { message_id: number; message_thread_id?: number; chat?: { id: number } } };
type Update = { update_id: number; message?: TgMessage; callback_query?: Query; stopped_message_generation?: { chat?: { id: number }; draft_id?: number } };
type Me = { username?: string; has_topics_enabled?: boolean; allows_users_to_create_topics?: boolean; has_topic_sidebar?: boolean };
type Entity = { type: string; offset: number; length: number };

/** Tests point it at a stand-in on this computer; nothing else is taken. */
const TEST_API = process.env.IAGENTHUB_TEST_TELEGRAM_API ?? '';
const API = /^http:\/\/127\.0\.0\.1:\d+$/.test(TEST_API) ? TEST_API : 'https://api.telegram.org';
const TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;
/** A linked chat can type into the terminals, so the link code is long, random and short-lived. */
const LINK_TTL = 30 * 60_000;
const newLinkCode = () => randomBytes(16).toString('base64url');
const MAX_TEXT = 3900;
/** A request that is longer can not be shown whole in one message, so it is answered in iAgentHub. */
const MAX_APPROVAL = 3200;
const KEEP_MS = 6 * 3600_000;
/** What a bot may fetch. */
const MAX_FILE = 20 * 1024 * 1024;
const DEFAULT_EVENTS: TelegramState['events'] = { waiting: true, done: true, error: true, scheduled: true };
/** The colours Telegram has for topics; a project always gets the same one. */
const COLOURS = [7322096, 16766590, 13338331, 9367192, 16749490, 16478047];
const NO_TOPICS = 'Topics are off for this bot, so all chats would stand in one conversation. In Telegram open @BotFather, choose your bot, turn on topics in private chats, then press Try again. Until then, reply to a message of a chat to write to that chat.';
const HELP =
  'This is where you talk to iAgentHub.\n\n' +
  'Each chat has a topic of its own. Write or speak in it and it goes to that chat; no numbers, no commands. Tap a notification and you are in the right one.\n\n' +
  'Here, in this topic:\n' +
  '- "list" shows the chats that run, the ones that need you first. Tap one to open it.\n' +
  '- A part of a name finds a chat.\n' +
  '- "closed" shows the closed chats, "closed shop" finds one. Tap it to see what it was about and to continue it.\n' +
  '- "new chat, Codex, project Shop: check the build" starts one. "today" shows what was done, "projects" your projects.\n' +
  '- Ask anything about your chats and projects, or say what to tell one of them. Nothing goes to a chat before you press the button.\n\n' +
  'In the topic of a chat: "stop" ends what it is doing, "move to project Backup" moves it there.\n' +
  'Files and pictures you send go to the chat too. Do not write passwords here.';

class TgError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}
/** The topic is not there any more (deleted by hand). */
const topicGone = (e: unknown) => e instanceof TgError && e.status === 400 && /thread not found|topic[ _](not found|deleted|closed|id[ _]invalid)|TOPIC_/i.test(e.message);

/**
 * iAgentHub on Telegram, through a bot the user makes with @BotFather: a private conversation with a topic for each
 * chat. Only the linked account is listened to.
 */
export class TelegramManager extends EventEmitter {
  private data: Saved = {};
  private offset = 0;
  private polling = false;
  private stopPoll?: AbortController;
  private lastError?: string;
  private noTopics?: string;
  private topicsOn = false;
  private ready?: Promise<void>;
  private lastSent?: number;
  private recent = new Map<string, number>();
  private lines = new Lines();
  private making = new Map<string, Promise<number | undefined>>();
  private renames = new Map<string, NodeJS.Timeout>();
  /** Chats written to from here that owe an answer: it comes whatever the notification settings say. */
  private awaiting = new Map<string, { topic?: number; message?: number; at: number; draft: number; typing?: NodeJS.Timeout }>();
  /** Chats that are being started from here, and what one said before this knew its id. */
  private starting = 0;
  private early = new Map<string, { kind: PhoneKind; title: string; body: string; sent: boolean }>();
  /** Buttons that wait: key → what they do. */
  private asks = new Map<string, { chat: string; question: string; choices: string[]; message: number; text: string; entities: Entity[] }>();
  private longs = new Map<string, { text: string; at: number; message: number; topic?: number }>();
  private picks = new Map<string, { m: Said; text: string; chats: string[]; message: number; at: number }>();
  private starts = new Map<string, { m: Said; task: string; folders: (string | undefined)[]; agent?: AgentKind; message: number; at: number }>();
  private closed = new Map<string, { chat: string; m: Said; message: number; at: number }>();
  /** Lists of closed chats. */
  private pasts = new Map<string, PastList & { m: Said; message: number; at: number }>();
  /** Moves of a chat into a project that wait for their Move button. */
  private moves = new Map<string, { id: string; to: { project?: string; newProject?: string }; files: string[]; at: number; message: number; text: string; topic?: number }>();
  private asked = new Map<string, { message: number; text: string; entities: Entity[] }>();
  private choices = new Map<string, PhoneChoice & { message: number; text: string; keep: boolean }>();
  private oks = new Map<string, { runId: string; step: number; message: number; text: string }>();
  /** Pictures sent together come as single messages. */
  private albums = new Map<string, { m: Said; timer: NodeJS.Timeout }>();

  constructor(
    private file: string,
    private h: PhoneHandlers & { main?(text: string): Promise<MainAnswer | undefined> },
  ) {
    super();
    try {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8')) as Saved;
    } catch {
      this.data = {};
    }
    // From before the topics; not used any more.
    for (const k of ['sent', 'lastTarget', 'approvals']) delete (this.data as Record<string, unknown>)[k];
    // Codes from older versions were short; make a new one.
    if (!this.data.chatId && this.data.linkCode && this.data.linkCode.length < 20) this.rotateCode(false);
    if (this.token()) void this.startPolling();
  }

  // ---------- settings ----------

  state(): TelegramState {
    const d = this.data;
    if (d.token && !d.chatId && (!d.linkCode || Date.now() - (d.linkCodeAt ?? 0) > LINK_TTL)) this.rotateCode(false);
    return {
      configured: !!d.token,
      enabled: d.enabled !== false && !!d.chatId,
      botName: d.botName,
      chatName: d.chatName,
      linked: !!d.chatId,
      linkCode: d.chatId ? undefined : d.linkCode,
      events: { ...DEFAULT_EVENTS, ...(d.events ?? {}) },
      onlyAway: d.onlyAway !== false,
      allowReplies: d.allowReplies !== false,
      approvals: this.approvalsOn(),
      secure: secureStore(),
      noTopics: !!this.noTopics,
      error: this.noTopics ?? this.lastError,
      lastSent: this.lastSent,
    };
  }

  /** A new link code; the old one stops working. */
  private rotateCode(save = true) {
    this.data.linkCode = newLinkCode();
    this.data.linkCodeAt = Date.now();
    if (save) this.save();
  }

  private changed() {
    this.emit('changed', this.state());
  }

  private save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch (e) {
      console.error('[telegram] save failed', (e as Error).message);
    }
    this.changed();
  }

  /** Allowed by the user here, for the chat linked now: text written into the file by something else does not count. */
  private approvalsOn(): boolean {
    if (!this.data.approvalsKey || !this.data.chatId || !secureStore()) return false;
    try {
      const k = JSON.parse(safeStorage.decryptString(Buffer.from(this.data.approvalsKey, 'base64'))) as { approvals?: boolean; chat?: number };
      return k.approvals === true && k.chat === this.data.chatId;
    } catch {
      return false;
    }
  }

  private token(): string | undefined {
    const t = this.data.token;
    if (!t || !this.data.encrypted) return t;
    try {
      return safeStorage.decryptString(Buffer.from(t, 'base64'));
    } catch {
      return undefined;
    }
  }

  async setToken(raw: string): Promise<TelegramState> {
    const token = String(raw ?? '').trim();
    if (!TOKEN_RE.test(token)) throw new Error('That does not look like a bot token. It looks like 123456789:AAH… and comes from @BotFather.');
    const me = await this.call<Me>(token, 'getMe', {});
    const secure = safeStorage.isEncryptionAvailable();
    if (!secure && process.argv.includes('--headless-worker')) throw new Error('The worker needs an unlocked OS key store.');
    this.stopPolling();
    this.forgetButtons();
    this.data = {
      events: this.data.events,
      onlyAway: this.data.onlyAway,
      allowReplies: this.data.allowReplies,
      token: secure ? safeStorage.encryptString(token).toString('base64') : token,
      encrypted: secure,
      botName: me.username,
      // A new bot or chat never inherits the right to approve, nor the topics of another.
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
      if (patch.approvals && !secureStore()) throw new Error('This system can not seal the setting, so server access can not be approved from Telegram here.');
      this.data.approvalsKey =
        patch.approvals && this.data.chatId ? safeStorage.encryptString(JSON.stringify({ approvals: true, chat: this.data.chatId })).toString('base64') : undefined;
      // Buttons sent before stop working.
      if (!patch.approvals) {
        const how = 'Answer it in iAgentHub.';
        for (const id of [...this.asked.keys()]) void this.closeApproval(id, how);
        for (const r of [...this.choices.values()]) this.closeChoice(r.id, how);
        for (const o of [...this.oks.values()]) this.closeOk(o.runId, o.step, how);
      }
    }
    if (typeof patch.enabled === 'boolean') this.data.enabled = patch.enabled;
    if (typeof patch.onlyAway === 'boolean') this.data.onlyAway = patch.onlyAway;
    if (typeof patch.allowReplies === 'boolean') this.data.allowReplies = patch.allowReplies;
    // Buttons sent before do nothing once answering from Telegram is off.
    if (patch.allowReplies === false) for (const m of [this.moves, this.picks, this.starts, this.closed, this.pasts, this.asks]) m.clear();
    if (patch.events) this.data.events = { ...DEFAULT_EVENTS, ...(this.data.events ?? {}), ...patch.events };
    this.save();
    return this.state();
  }

  async test(): Promise<TelegramState> {
    if (!this.data.chatId) throw new Error('Link your chat first: send the code to the bot.');
    this.lastError = undefined;
    if (!(await this.toMain('This is a test from iAgentHub.'))) throw new Error(this.lastError ?? 'It was not sent.');
    return this.state();
  }

  /** After the user changed something at Telegram. */
  async retry(): Promise<TelegramState> {
    this.lastError = undefined;
    this.ready = undefined;
    if (!this.polling) void this.startPolling();
    await this.setUp();
    this.changed();
    return this.state();
  }

  forget(): TelegramState {
    this.stopPolling();
    this.forgetButtons();
    this.data = {};
    this.lastError = this.noTopics = undefined;
    try {
      fs.rmSync(this.file, { force: true });
    } catch {
      /* nothing saved */
    }
    this.changed();
    return this.state();
  }

  private forgetButtons() {
    for (const a of this.awaiting.values()) clearInterval(a.typing);
    for (const t of this.renames.values()) clearTimeout(t);
    for (const a of this.albums.values()) clearTimeout(a.timer);
    for (const m of [this.awaiting, this.renames, this.albums, this.asks, this.longs, this.picks, this.starts, this.closed, this.pasts, this.moves, this.asked, this.oks, this.choices]) m.clear();
    this.ready = undefined;
    this.topicsOn = false;
  }

  // ---------- Telegram itself ----------

  /** One request. Waits when Telegram says it is too fast; never for long. */
  private async call<T = unknown>(token: string, method: string, body: Record<string, unknown> | FormData, signal?: AbortSignal, still?: () => boolean): Promise<T> {
    for (let tries = 0; ; tries++) {
      // Another bot or chat was linked while it waited.
      if (still && !still()) throw new Error('No bot is linked.');
      const form = body instanceof FormData;
      const res = await fetch(`${API}/bot${token}/${method}`, {
        method: 'POST',
        headers: form ? undefined : { 'content-type': 'application/json' },
        body: form ? body : JSON.stringify(body),
        signal: signal ?? AbortSignal.timeout(form ? 60_000 : 20_000),
      });
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string; parameters?: { retry_after?: number } };
      if (j.ok) return j.result as T;
      const wait = j.parameters?.retry_after ?? 1;
      if (res.status === 429 && tries < 3 && wait <= 30) {
        await new Promise((r) => setTimeout(r, wait * 1000 + 100));
        continue;
      }
      throw new TgError(j.description ? `Telegram: ${j.description}` : `Telegram answered ${res.status}.`, res.status);
    }
  }

  /** Whether it is still the bot and the chat of now: what was made for them never goes to others. */
  private linked(): () => boolean {
    const data = this.data;
    const chat = data.chatId;
    return () => this.data === data && data.chatId === chat;
  }

  private api<T = unknown>(method: string, body: Record<string, unknown> = {}, still: () => boolean = () => true): Promise<T> {
    const token = this.token();
    if (!token || !this.data.chatId) return Promise.reject(new Error('No bot is linked.'));
    const same = this.linked();
    return this.call<T>(token, method, { chat_id: this.data.chatId, ...body }, undefined, () => same() && still());
  }

  private fail(e: unknown) {
    this.lastError = (e as Error).message;
    this.changed();
  }

  /** Topics turned on for the bot, once for each start; tried again when Telegram could not be reached. */
  private setUp(): Promise<void> {
    return (this.ready ??= (async () => {
      const token = this.token();
      if (!token || !this.data.chatId) {
        this.ready = undefined;
        return;
      }
      try {
        let me = await this.call<Me>(token, 'getMe', {});
        // Only the bot makes topics: one the user made would belong to no chat.
        if (!me.has_topics_enabled || me.allows_users_to_create_topics || !me.has_topic_sidebar) {
          await this.call(token, 'setMySettings', { has_topics_enabled: true, allows_users_to_create_topics: false, has_topic_sidebar: true }).catch(() => {});
          me = await this.call<Me>(token, 'getMe', {});
        }
        this.topicsOn = !!me.has_topics_enabled;
        this.noTopics = this.topicsOn ? undefined : NO_TOPICS;
        if (me.username) this.data.botName = me.username;
        void this.call(token, 'setMyCommands', {
          commands: [
            { command: 'list', description: 'The chats that run; tap one to open it' },
            { command: 'closed', description: 'Closed chats; continue one' },
            { command: 'today', description: 'What was done today' },
            { command: 'projects', description: 'Your projects' },
            { command: 'help', description: 'How it works' },
          ],
        }).catch(() => {});
        if (this.topicsOn && !this.data.mainTopic) {
          this.data.mainTopic = (await this.api<{ message_thread_id: number }>('createForumTopic', { name: 'iAgentHub', icon_color: COLOURS[0] })).message_thread_id;
          this.save();
          await this.post(HELP, { topic: this.data.mainTopic });
        }
        this.changed();
      } catch (e) {
        this.ready = undefined;
        this.fail(e);
      }
    })());
  }

  // ---------- topics ----------

  private topicName(s: HubSession): string {
    const mark = !s.alive ? '⚪ ' : s.status === 'waiting' ? '🔴 ' : s.status === 'error' ? '⚠️ ' : '';
    return [...(mark + fullName(this.h, s))].slice(0, 120).join('');
  }

  private dropTopic(id: number) {
    if (this.data.mainTopic === id) this.data.mainTopic = undefined;
    for (const [chat, t] of Object.entries(this.data.topics ?? {})) if (t.id === id) delete this.data.topics![chat];
    this.save();
  }

  /** The topic of a chat; made when it has none. None at all when topics can not be used. */
  private async topicOf(s: HubSession): Promise<number | undefined> {
    await this.setUp();
    if (!this.topicsOn) return undefined;
    const had = this.data.topics?.[s.id];
    if (had) return had.id;
    const running = this.making.get(s.id);
    if (running) return running;
    const p = (async () => {
      const name = this.topicName(s);
      const project = this.h.projectOf(s)?.name ?? '';
      const colour = COLOURS[[...plain(project)].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % COLOURS.length];
      const data = this.data;
      const t = await this.api<{ message_thread_id: number }>('createForumTopic', { name, icon_color: colour });
      if (this.data !== data) return undefined;
      const all = (data.topics ??= {});
      all[s.id] = { id: t.message_thread_id, name, at: Date.now() };
      const live = new Set(this.h.list().filter((x) => x.alive).map((x) => x.id));
      const old = Object.entries(all).sort((a, b) => a[1].at - b[1].at);
      for (const [id] of old.filter(([id]) => !live.has(id) && id !== s.id).slice(0, Math.max(0, old.length - 1000))) delete all[id];
      this.save();
      return t.message_thread_id;
    })().finally(() => this.making.delete(s.id));
    this.making.set(s.id, p);
    return p;
  }

  /** The name of a topic says when its chat needs the user, and when it is closed. A state that lasts a moment is not shown. */
  private rename(chat: string) {
    if (!this.data.topics?.[chat]) return;
    clearTimeout(this.renames.get(chat));
    const timer = setTimeout(() => {
      this.renames.delete(chat);
      void this.lines.run(`name:${chat}`, async () => {
        const s = this.h.list().find((x) => x.id === chat);
        const t = this.data.topics?.[chat];
        if (!s || !t) return;
        const name = this.topicName(s);
        if (name === t.name) return;
        await this.api('editForumTopic', { message_thread_id: t.id, name });
        t.name = name;
        this.save();
      }).catch((e) => topicGone(e) && this.data.topics?.[chat] && this.dropTopic(this.data.topics[chat].id));
    }, 2500);
    timer.unref?.();
    this.renames.set(chat, timer);
  }

  private link(topic: number | undefined): string | undefined {
    return topic && this.data.botName ? `https://t.me/${this.data.botName}/${topic}` : undefined;
  }

  // ---------- sending ----------

  private async post(text: string, o: { topic?: number; reply?: number; rows?: TgButton[][]; entities?: Entity[]; still?: () => boolean } = {}): Promise<number | undefined | 'gone'> {
    const same = this.linked();
    const still = () => same() && (o.still?.() ?? true);
    if (!still()) return undefined;
    try {
      const r = await this.api<{ message_id: number }>('sendMessage', {
        text: text.slice(0, 4096),
        link_preview_options: { is_disabled: true },
        ...(o.topic ? { message_thread_id: o.topic } : {}),
        ...(o.reply ? { reply_parameters: { message_id: o.reply, allow_sending_without_reply: true } } : {}),
        ...(o.entities?.length ? { entities: o.entities } : {}),
        ...(o.rows?.length ? { reply_markup: { inline_keyboard: o.rows } } : {}),
      }, still);
      this.lastSent = Date.now();
      if (this.lastError) {
        this.lastError = undefined;
        this.changed();
      }
      return r.message_id;
    } catch (e) {
      if (!still()) return undefined;
      if (o.topic && topicGone(e)) {
        this.dropTopic(o.topic);
        return 'gone';
      }
      this.fail(e);
      return undefined;
    }
  }

  /** To the topic of a chat; a topic deleted by hand is made again. Without topics the message says which chat it is. */
  private async toChat(s: HubSession, text: string, o: { reply?: number; rows?: TgButton[][]; entities?: Entity[]; still?: () => boolean } = {}): Promise<{ message: number; topic?: number } | undefined> {
    const data = this.data;
    const still = o.still ?? this.linked();
    for (let i = 0; i < 2 && still(); i++) {
      const topic = await this.topicOf(s).catch((e) => void this.fail(e));
      const head = topic ? '' : `${fullName(this.h, s)}\n`;
      const id = await this.post(head + text, { ...o, still, topic, entities: o.entities?.map((e) => ({ ...e, offset: e.offset + head.length })) });
      if (id === 'gone') continue;
      // Not when the bot was set up anew meanwhile: its messages have numbers of their own.
      if (id && !topic && data === this.data) this.ofChat(id, s.id);
      return id ? { message: id, topic } : undefined;
    }
    return undefined;
  }

  private ofChat(message: number, chat: string) {
    this.data.said = [...(this.data.said ?? []), [message, chat] as [number, string]].slice(-500);
    this.save();
  }

  private async toMain(text: string, o: { reply?: number; rows?: TgButton[][]; entities?: Entity[]; still?: () => boolean } = {}): Promise<number | undefined> {
    const still = o.still ?? this.linked();
    for (let i = 0; i < 2 && still(); i++) {
      await this.setUp();
      const id = await this.post(text, { ...o, still, topic: this.data.mainTopic });
      if (id !== 'gone') return id;
      this.ready = undefined;
    }
    return undefined;
  }

  /** Where a message was written. */
  private async back(m: Said, text: string, o: { rows?: TgButton[][]; reply?: boolean } = {}): Promise<number | undefined> {
    const id = await this.post(text, { topic: m.topic, reply: o.reply === false ? undefined : m.id, rows: o.rows });
    return id === 'gone' ? undefined : id;
  }

  private edit(message: number, text: string, o: { rows?: TgButton[][]; entities?: Entity[] } = {}) {
    return this.api('editMessageText', {
      message_id: message,
      text: text.slice(0, 4096),
      link_preview_options: { is_disabled: true },
      ...(o.entities?.length ? { entities: o.entities } : {}),
      ...(o.rows?.length ? { reply_markup: { inline_keyboard: o.rows } } : {}),
    }).catch(() => {});
  }

  private key() {
    for (const m of [this.longs, this.picks, this.starts, this.closed, this.pasts, this.moves] as Map<string, { at: number }>[]) for (const [k, x] of m) if (Date.now() - x.at > KEEP_MS) m.delete(k);
    return randomBytes(6).toString('hex');
  }

  private async long(m: Said, text: string) {
    for (let rest = visible(text), i = 0; rest && i < 6; i++) {
      const [head, more] = cutAt(rest, MAX_TEXT);
      if (!(await this.back(m, head, { reply: false }))) return;
      rest = more;
    }
  }

  /** A Notify step of a workflow, whole. */
  async workflowMessage(text: string) {
    if (this.data.enabled === false || !this.data.chatId) return;
    const still = this.linked();
    for (let rest = visible(text), i = 0; rest && i < 10 && still(); i++) {
      const [head, more] = cutAt(rest, MAX_TEXT);
      await this.toMain(head, { still });
      rest = more;
    }
  }

  /** What a chat does changed: its buttons go when it no longer asks, and "works" ends when it no longer works. */
  status(s: HubSession) {
    if (!this.data.chatId) return;
    if (s.status !== 'waiting') this.closeAsks(s.id);
    if (s.status !== 'working' && s.status !== 'starting') this.quiet(s.id);
    this.rename(s.id);
  }

  private closeAsks(chat: string, how = 'Answered.') {
    for (const [k, a] of this.asks) {
      if (a.chat !== chat) continue;
      this.asks.delete(k);
      void this.edit(a.message, `${a.text}\n\n${how}`, { entities: a.entities });
    }
  }

  private quiet(chat: string) {
    const a = this.awaiting.get(chat);
    clearInterval(a?.typing);
    if (a) a.typing = undefined;
  }

  notify(s: HubSession, kind: PhoneKind, title: string, body: string, appFocused: boolean) {
    if (!this.data.chatId || !this.token()) return;
    const st = this.state();
    const owes = this.awaiting.get(s.id);
    const asked = owes && kind !== 'scheduled' && Date.now() - owes.at < KEEP_MS ? owes : undefined;
    if (asked) {
      this.quiet(s.id);
      if (kind !== 'waiting') this.awaiting.delete(s.id);
    } else {
      if (!st.enabled || !st.events[kind] || (st.onlyAway && appFocused)) {
        if (this.starting) this.early.set(s.id, { kind, title, body, sent: false });
        return;
      }
      const key = `${s.id}:${kind}`;
      if (Date.now() - (this.recent.get(key) ?? 0) < 15_000) return;
      this.recent.set(key, Date.now());
      if (this.starting) this.early.set(s.id, { kind, title, body, sent: true });
    }
    const still = this.linked();
    void this.lines.run(s.id, async () => {
      if (!still()) return;
      const topic = await this.topicOf(s).catch(() => undefined);
      const reply = asked && asked.topic === topic ? asked.message : undefined;
      // The first line is what the notification on the phone shows.
      const head = `${kind === 'waiting' ? '🔴' : kind === 'error' ? '⚠️' : kind === 'scheduled' ? '⏰' : '✅'} ${one(title, 150)}\n\n`;
      if (kind === 'waiting') return this.askHere(s, head, body, still, reply);
      const text = head + visible(body);
      const [first, more] = cutAt(text, text.length > MAX_TEXT ? 1800 : MAX_TEXT);
      if (!more) return void (await this.toChat(s, first, { reply, still }));
      const k = this.key();
      const sent = await this.toChat(s, `${first}\n…`, { reply, still, rows: [[{ text: 'Show all', callback_data: `l:${k}` }]] });
      if (sent) this.longs.set(k, { text: more, at: Date.now(), message: sent.message, topic: sent.topic });
    }).catch((e) => this.fail(e));
  }

  /** What a chat asks, with a button for each answer when all of the question can be shown. */
  private async askHere(s: HubSession, head: string, body: string, still: () => boolean, reply?: number) {
    const q = await questionOf(this.h, s.id);
    if (q === null) return;
    const replies = this.data.allowReplies !== false;
    if (!q || !replies) {
      await this.toChat(s, `${head}${cutAt(visible(body), 3000)[0]}${!replies ? '' : (await this.h.locked(s.id)) ? '\n\nAnswer this one in iAgentHub.' : `\n\nAnswer ${this.topicsOn ? 'here' : 'with a reply to this message'}; a single key such as 1 or y is pressed as it is.`}`, { reply, still });
      return;
    }
    const above = visible(q.above).trim();
    const start = `${head}${one(q.text, 700)}\n\n`;
    const text = `${start}${above ? `${above}\n\n` : ''}${q.choices.map((c, i) => `${i + 1}. ${one(c, 300)}`).join('\n')}`;
    // Never a button under a question that is not there whole.
    if (text.length > MAX_TEXT || q.above.length >= 3000) {
      await this.toChat(s, `${start}What it asks about is too long to show here whole. Look at it in iAgentHub.`, { reply, still });
      return;
    }
    const entities = above ? [{ type: 'pre', offset: start.length, length: above.length }] : [];
    const k = this.key();
    const sent = await this.toChat(s, text, { reply, still, entities, rows: q.choices.map((c, i) => [{ text: `${i + 1}. ${one(c, 60)}`, callback_data: `q:${k}:${i + 1}`, ...(i === 0 ? { style: 'primary' as const } : {}) }]) });
    if (!sent) return;
    this.asks.set(k, { chat: s.id, question: q.id, choices: q.choices, message: sent.message, text, entities });
    if (this.h.list().find((x) => x.id === s.id)?.status !== 'waiting') this.closeAsks(s.id);
  }

  // ---------- requests to approve ----------

  private mayAsk(appFocused: boolean) {
    const st = this.state();
    return st.enabled && st.approvals && !(st.onlyAway && appFocused);
  }

  /** The bot of now, while the user lets it ask: looked at again right before each sending. */
  private consent(): () => boolean {
    const same = this.linked();
    return () => same() && this.data.enabled !== false && this.approvalsOn();
  }

  private async request(id: string, hubId: string | undefined, head: string, raw: string, tail: string, choices: AccessChoice[]) {
    const s = hubId ? this.h.list().find((x) => x.id === hubId) : undefined;
    const still = this.consent();
    const put = async (text: string, o: { rows?: TgButton[][]; entities?: Entity[] } = {}) => (s ? (await this.toChat(s, text, { ...o, still }))?.message : await this.toMain(text, { ...o, still }));
    const body = visible(raw);
    if (head.length + body.length > MAX_APPROVAL) return void (await put(`${head}\n\nIt is too long to show here whole (${body.length} characters). Answer it in iAgentHub.`));
    if (!this.h.waits(id)) return;
    const start = `${head}\n\n`;
    const text = `${start}${body}${tail ? `\n\n${tail}` : ''}`;
    const entities = [{ type: 'pre', offset: start.length, length: body.length }];
    const row = PHONE_CHOICES.filter((c) => choices.includes(c.id)).map((c): TgButton => ({ text: c.label, callback_data: `a:${id}:${c.id}`, ...(c.id === 'once' ? { style: 'success' } : c.id === 'deny' ? { style: 'danger' } : {}) }));
    const message = await put(text, { entities, rows: [row] });
    if (!message || !still()) return;
    this.asked.set(id, { message, text, entities });
    // Answered while the message was on its way.
    if (!this.h.waits(id)) void this.closeApproval(id, 'It no longer waits.');
  }

  /** A server request, with buttons, when the user allowed that. */
  async askApproval(r: AccessRequest, appFocused: boolean) {
    if (!this.mayAsk(appFocused)) return;
    const what = r.kind === 'ssh' ? 'Runs a command' : r.kind === 'ps' ? 'Runs a PowerShell command' : 'Calls the web API';
    // One line each: a title the agent made up can not look like another line of this message.
    await this.request(
      r.id,
      r.hubId,
      `🔑 Server: ${one(r.entryName, 80)} (${one(r.host, 120)})\n${what}. Asked by ${one(r.instance, 60)} (${AGENT_LABEL[asAgent(r.agent)]}).` +
        (r.unlisted && !r.inRule ? `\nNot on your list: allowing it also adds it to the list for ${AGENT_LABEL[asAgent(r.agent)]}.` : '') +
        (r.notReadOnly ? `\nThis server reads without asking, but this is not only reading: ${one(r.notReadOnly, 160)}.` : ''),
      r.detail,
      r.exact ? '' : '30 min allows any command of this chat on this server.',
      r.exact ? ['once', 'deny'] : ['once', '30m', 'deny'],
    );
  }

  /** An iMonitoring change an agent asks for, with buttons, under the same setting as server requests. */
  async askChange(a: { id: string; hubId?: string; agent: string; instance: string; tenant: string; what: string; body: string; timed: boolean }, appFocused: boolean) {
    if (!this.mayAsk(appFocused)) return;
    await this.request(
      a.id,
      a.hubId,
      `📈 iMonitoring change in ${one(a.tenant, 80)}\n${one(a.what, 400)}\nAsked by ${one(a.instance, 60)} (${AGENT_LABEL[asAgent(a.agent)]}).`,
      a.body,
      a.timed ? '30 min lets this chat pause, resume, run checks and acknowledge alarms in this tenant without asking.' : '',
      a.timed ? ['once', '30m', 'deny'] : ['once', 'deny'],
    );
  }

  /** It was answered, here or in iAgentHub: the buttons go and the message says how. */
  async closeApproval(id: string, how: AccessChoice | string) {
    const a = this.asked.get(id);
    if (!a) return;
    this.asked.delete(id);
    await this.edit(a.message, `${a.text}\n\n${choiceDone(how)}`, { entities: a.entities });
  }

  /** A question of iAgentHub itself with its own buttons (Cross-check), under the same setting as server requests. */
  async askChoice(r: PhoneChoice, appFocused: boolean) {
    if (!this.mayAsk(appFocused)) return;
    const s = this.h.list().find((x) => x.id === r.hubId);
    const still = this.consent();
    const text = `${visible(r.head)}\n\n${visible(r.body)}`;
    const entry = { ...r, message: 0, text, keep: false };
    const k = this.key();
    this.choices.set(k, entry);
    const rows = this.choiceRows(k, entry);
    const id = s ? (await this.toChat(s, text, { rows, still }))?.message : await this.toMain(text, { rows, still });
    if (!id || !still()) return void this.choices.delete(k);
    entry.message = id;
    // Answered while the message was on its way.
    if (!this.choices.has(k)) void this.edit(id, `${text}\n\nIt no longer waits.`);
  }

  private choiceRows(k: string, r: PhoneChoice & { keep: boolean }): TgButton[][] {
    const rows = r.choices.map((c, i): TgButton[] => [{ text: one(c.label, 60), callback_data: `x:${k}:${i}`, ...(c.style ? { style: c.style === 'yes' ? 'success' : 'danger' } : {}) }]);
    return r.remember ? [...rows, [{ text: `${r.keep ? '☑' : '☐'} Remember for this chat`, callback_data: `x:${k}:keep` }]] : rows;
  }

  closeChoice(id: string, result: string) {
    for (const [k, r] of this.choices) {
      if (r.id !== id) continue;
      this.choices.delete(k);
      if (r.message) void this.edit(r.message, `${r.text}\n\n${result}`);
    }
  }

  /** A workflow Approval step, with Approve and Not approved, under the same setting as server requests. */
  async askOk(r: { runId: string; step: number; workflow: string; message: string; until: number }, appFocused: boolean) {
    if (!this.mayAsk(appFocused)) return;
    const still = this.consent();
    const t = new Date(r.until);
    const head = `Workflow ${one(r.workflow, 80)}, step ${r.step}, waits for your OK until ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}.`;
    const body = visible(r.message);
    if (head.length + body.length > MAX_APPROVAL) return void (await this.toMain(`${head}\n\nThe question is too long to show here whole (${body.length} characters). Answer it in iAgentHub.`, { still }));
    const text = `${head}\n\n${body}`;
    const k = this.key();
    const entry = { runId: r.runId, step: r.step, message: 0, text };
    this.oks.set(k, entry);
    const id = await this.toMain(text, { still, rows: [[{ text: 'Approve', callback_data: `w:${k}:yes`, style: 'success' }, { text: 'Not approved', callback_data: `w:${k}:no`, style: 'danger' }]] });
    if (!id || !still()) return void this.oks.delete(k);
    entry.message = id;
    // Answered or ended while the message was on its way.
    if (!this.oks.has(k)) void this.edit(id, `${text}\n\nIt no longer waits.`);
  }

  /** An Approval step was answered (here or in iAgentHub) or does not wait any more: the buttons go. */
  closeOk(runId: string, step: number, result: string) {
    for (const [k, o] of this.oks) {
      if (o.runId !== runId || o.step !== step) continue;
      this.oks.delete(k);
      if (o.message) void this.edit(o.message, `${o.text}\n\n${result}`);
    }
  }

  // ---------- buttons ----------

  private async onButton(q: Query) {
    const answer = (text = '') => this.apiPlain('answerCallbackQuery', { callback_query_id: q.id, ...(text ? { text } : {}) });
    // Only the linked private chat, only the person it belongs to, only on the message the button was sent with.
    if (!this.data.chatId || q.from?.id !== this.data.chatId || q.message?.chat?.id !== this.data.chatId) return answer('Not allowed.');
    const [what, k, v] = String(q.data ?? '').split(':');
    const at = q.message.message_id;
    const gone = () => answer('This no longer waits.');
    const off = 'Turned off in iAgentHub → Settings → Telegram.';

    if (what === 'l') {
      const l = this.longs.get(k);
      if (!l || l.message !== at) return answer('It is not kept any more. Read it in iAgentHub.');
      this.longs.delete(k);
      await answer();
      void this.api('editMessageReplyMarkup', { message_id: at }).catch(() => {});
      if (l.text.length > MAX_TEXT * 4) return this.sendFile('answer.md', Buffer.from(l.text, 'utf8'), 'The rest is long, so it is in this file.', l.topic);
      for (let rest = l.text; rest; ) {
        const [head, more] = cutAt(rest, MAX_TEXT);
        if (typeof (await this.post(head, { topic: l.topic })) !== 'number') return;
        rest = more;
      }
      return;
    }
    if (what === 'a') {
      const a = this.asked.get(k);
      const c = PHONE_CHOICES.find((x) => x.id === v);
      if (!a || !c || a.message !== at) return gone();
      const st = this.state();
      if (!st.enabled || !st.approvals) return answer(off);
      const ok = this.h.decide(k, c.id);
      if (!ok) void this.closeApproval(k, 'It no longer waits.');
      return answer(ok ? c.done : 'This no longer waits.');
    }
    if (what === 'x') {
      const r = this.choices.get(k);
      if (!r || r.message !== at) return gone();
      const st = this.state();
      if (!st.enabled || !st.approvals) return answer(off);
      if (v === 'keep' && r.remember) {
        r.keep = !r.keep;
        await this.api('editMessageReplyMarkup', { message_id: at, reply_markup: { inline_keyboard: this.choiceRows(k, r) } }).catch(() => {});
        return answer();
      }
      const c = /^\d$/.test(v) ? r.choices[Number(v)] : undefined;
      if (!c) return gone();
      const why = this.h.choose ? this.h.choose(r.id, c.id, r.keep) : 'This no longer waits.';
      if (why) this.closeChoice(r.id, why);
      return answer(why ? one(why, 190) : c.label.slice(0, 190));
    }
    if (what === 'w') {
      const o = this.oks.get(k);
      if (!o || o.message !== at || (v !== 'yes' && v !== 'no')) return gone();
      const st = this.state();
      if (!st.enabled || !st.approvals) return answer(off);
      const why = this.h.answerOk ? this.h.answerOk(o.runId, o.step, v === 'yes') : 'This no longer waits.';
      if (why) this.closeOk(o.runId, o.step, why);
      return answer(why ?? (v === 'yes' ? 'Approved.' : 'Not approved.'));
    }
    if (this.data.allowReplies === false) return answer(off);
    if (what === 'q') {
      const a = this.asks.get(k);
      const n = Number(v);
      if (!a || a.message !== at || !a.choices[n - 1]) return gone();
      this.asks.delete(k);
      await answer();
      try {
        await this.h.answerQuestion(a.chat, a.question, n);
        await this.edit(at, `${a.text}\n\nYou chose: ${one(a.choices[n - 1], 200)}`, { entities: a.entities });
        this.waitFor(a.chat, q.message.message_thread_id ?? this.data.topics?.[a.chat]?.id, at);
      } catch (e) {
        await this.edit(at, `${a.text}\n\nNot answered: ${(e as Error).message}`, { entities: a.entities });
      }
      return;
    }
    if (what === 'p') {
      const p = this.picks.get(k);
      if (!p || p.message !== at) return gone();
      const id = v === 'new' || v === 'other' ? '' : p.chats[Number(v)];
      if (id === undefined) return gone();
      this.picks.delete(k);
      await answer();
      if (v === 'other') {
        await this.edit(at, 'Another chat.');
        return this.askWho(p.m, p.text);
      }
      if (v === 'new') {
        await this.edit(at, 'A new chat.');
        return this.askWhere(p.m, p.text);
      }
      const s = this.h.list().find((x) => x.id === id && x.alive);
      if (!s) return void (await this.edit(at, 'That chat is not running any more.'));
      return this.passOn(s, p.m, p.text, at);
    }
    if (what === 'n') {
      const p = this.starts.get(k);
      if (!p || p.message !== at || Number(v) >= p.folders.length) return gone();
      this.starts.delete(k);
      await answer();
      const folder = p.folders[Number(v)];
      await this.edit(at, `A new chat in ${folder ? path.basename(folder) : 'No project'}.`);
      return this.start(p.m, p.task, p.agent, folder);
    }
    if (what === 'c') {
      const c = this.closed.get(k);
      if (!c || c.message !== at) return gone();
      this.closed.delete(k);
      await answer();
      await this.edit(at, 'Opening it again…');
      const up = await this.h.reopen(c.chat).catch(() => false);
      const s = this.h.list().find((x) => x.id === c.chat && x.alive);
      if (!up || !s) return void (await this.edit(at, 'It could not be opened again from here. Continue it in iAgentHub.'));
      await this.edit(at, 'It goes on.');
      return this.give(s, c.m, c.m.text, c.m.topic);
    }
    if (what === 'h') {
      const l = this.pasts.get(k);
      if (!l || l.message !== at) return gone();
      if (l.busy) return answer('It is being opened.');
      if (v !== 'go') {
        if (!pastPress(l, v)) return gone();
        await answer();
        return void (await this.edit(at, pastView(l).text, { rows: this.pastRows(k, l) }));
      }
      const c = l.open === undefined ? undefined : l.all[l.open];
      if (!c || !this.h.openPast) return gone();
      l.busy = true;
      await answer();
      await this.edit(at, `${pastLabel(c)}\n\nOpening it again…`);
      try {
        const r = await this.h.openPast(c.key);
        const s = this.h.list().find((x) => x.id === r.id && x.alive);
        if (!s) throw new Error('it did not start. Continue it in iAgentHub.');
        this.pasts.delete(k);
        const said = await this.toChat(s, r.ready ? 'This chat goes on, with all that was said in it. Write here.' : 'This chat is open again, but it asks something first. Look in iAgentHub.');
        const to = this.link(said?.topic);
        return void (await this.edit(at, `${pastLabel(c)}\n\nIt is open again.`, { rows: to ? [[{ text: 'Open it', url: to }]] : undefined }));
      } catch (e) {
        l.busy = false;
        return void (await this.edit(at, `${pastLabel(c)}\n\nIt could not be opened: ${(e as Error).message}`, { rows: this.pastRows(k, l) }));
      }
    }
    if (what === 'm') {
      const o = this.moves.get(k);
      if (!o || o.message !== at) return gone();
      this.moves.delete(k);
      await answer();
      if (v !== 'yes') return void (await this.edit(at, `${o.text}\n\nNot moved.`));
      try {
        // Only the files the message showed, not ones made since.
        const r = await this.h.moveChat!(o.id, o.to, o.files);
        await this.edit(at, `${o.text}\n\nMoved.`);
        // It goes on in the same topic.
        const t = this.data.topics?.[o.id];
        if (t) {
          delete this.data.topics![o.id];
          this.data.topics![r.id] = t;
          this.save();
          this.rename(r.id);
        }
        await this.post(`It goes on in ${r.folder}, with what was said. ${r.copied === 1 ? '1 file was' : `${r.copied} files were`} copied${r.skipped ? `, ${r.skipped} not (a file with that name is already there)` : ''}. Write here as before.`, { topic: o.topic });
      } catch (e) {
        await this.edit(at, `${o.text}\n\nNot moved: ${(e as Error).message}`);
      }
      return;
    }
    await gone();
  }

  private async apiPlain(method: string, body: Record<string, unknown>): Promise<void> {
    const token = this.token();
    if (token) await this.call(token, method, body).catch(() => {});
  }

  private async sendFile(name: string, data: Buffer, caption: string, topic?: number) {
    const token = this.token();
    if (!token || !this.data.chatId) return;
    const f = new FormData();
    f.append('chat_id', String(this.data.chatId));
    if (topic) f.append('message_thread_id', String(topic));
    f.append('caption', caption);
    f.append('document', new Blob([new Uint8Array(data)]), name);
    await this.call(token, 'sendDocument', f, undefined, this.linked()).catch((e) => this.fail(e));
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
    const mine = (this.stopPoll = new AbortController());
    const on = () => this.polling && this.stopPoll === mine;
    // Skip what was sent while the app was closed.
    try {
      const old = await this.call<Update[]>(token, 'getUpdates', { offset: -1, timeout: 0 });
      if (old.length) this.offset = old[old.length - 1].update_id + 1;
    } catch (e) {
      this.lastError = (e as Error).message;
    }
    while (on()) {
      if (this.data.chatId) void this.setUp();
      try {
        const ups = await this.call<Update[]>(
          token,
          'getUpdates',
          { offset: this.offset, timeout: 25, allowed_updates: ['message', 'callback_query', 'stopped_message_generation'] },
          AbortSignal.any([mine.signal, AbortSignal.timeout(40_000)]),
        );
        if (!on()) return;
        for (const u of ups) {
          this.offset = u.update_id + 1;
          const bad = (e: Error) => console.warn('[telegram]', e.message);
          // One slow chat never holds up the others; within a topic one message after the other.
          if (u.message && !this.data.chatId) await this.onLink(u.message);
          else if (u.message) this.onMessage(u.message);
          else if (u.callback_query) void this.onButton(u.callback_query).catch(bad);
          else if (u.stopped_message_generation) this.onStop(u.stopped_message_generation);
        }
      } catch (e) {
        if (!on()) return;
        if (/Unauthorized|Not Found/i.test((e as Error).message)) {
          this.polling = false;
          return this.fail(new Error('The bot token no longer works. Set it up again.'));
        }
        // Offline or Telegram busy: try again in a while.
        await new Promise((r) => setTimeout(r, 15_000));
      }
    }
  }

  /** The first private chat that sends the code becomes the one we talk to. */
  private async onLink(m: TgMessage) {
    const code = this.data.linkCode;
    const text = (m.text ?? '').trim();
    const fresh = !!code && Date.now() - (this.data.linkCodeAt ?? 0) <= LINK_TTL;
    // Anything else is ignored: with 128 random bits guessing gets nowhere, and nobody else's messages can change the
    // code while the owner is linking.
    if (m.chat.type !== 'private' || !fresh || (text !== code && text !== `/start ${code}`)) return;
    this.data.chatId = m.chat.id;
    this.data.said = undefined;
    this.data.chatName = m.chat.username ? `@${m.chat.username}` : m.chat.first_name || 'your chat';
    this.data.linkCode = undefined;
    this.data.linkCodeAt = undefined;
    this.save();
    this.emit('linked', this.data.chatName);
    await this.setUp();
    if (this.noTopics) await this.post(`Linked to iAgentHub. ${NO_TOPICS}`);
    else await this.post('Linked to iAgentHub. Open the topic iAgentHub; each of your chats gets a topic of its own.');
  }

  /** The Stop button under "works". */
  private onStop(x: { chat?: { id: number }; draft_id?: number }) {
    if (!this.data.chatId || x.chat?.id !== this.data.chatId || this.data.allowReplies === false) return;
    const hit = [...this.awaiting].find(([, a]) => a.draft === x.draft_id);
    if (!hit) return;
    this.quiet(hit[0]);
    void this.post(this.h.stop(hit[0]) ? 'Stopped. It waits for you.' : 'It could not be stopped from here.', { topic: hit[1].topic });
  }

  private onMessage(raw: TgMessage) {
    // Nobody else may talk to the instances.
    if (raw.chat.id !== this.data.chatId) return;
    const files = [raw.photo?.at(-1), raw.document, raw.video].filter((f): f is TgFile => !!f);
    const voice = raw.voice ?? (raw.caption ? undefined : raw.audio);
    if (raw.audio && !voice) files.push(raw.audio);
    const m: Said = { id: raw.message_id, topic: raw.message_thread_id, to: raw.reply_to_message?.message_id, text: (raw.text ?? raw.caption ?? '').trim(), files };
    const go = (x: Said) => void this.lines.run(`in:${x.topic ?? 0}`, () => this.onSaid(x, voice)).catch((e: Error) => console.warn('[telegram]', e.message));
    if (!raw.media_group_id) return go(m);
    const had = this.albums.get(raw.media_group_id);
    clearTimeout(had?.timer);
    const all: Said = had ? { ...had.m, text: had.m.text || m.text, files: [...had.m.files, ...m.files] } : m;
    const id = raw.media_group_id;
    this.albums.set(id, { m: all, timer: setTimeout(() => (this.albums.delete(id), go(all)), 1200) });
  }

  private async onSaid(m: Said, voice?: TgFile): Promise<void> {
    const chat = (m.topic ? Object.entries(this.data.topics ?? {}).find(([, t]) => t.id === m.topic)?.[0] : undefined) ?? (m.to ? this.data.said?.findLast(([id]) => id === m.to)?.[1] : undefined);
    const word = chat && !/^\//.test(m.text) ? undefined : mainWord(m.text);
    if (word === 'help') return void (await this.back(m, HELP, { reply: false }));
    if (word === 'list') return this.sendList(m);
    if (word === 'today') return this.long(m, await this.h.today().catch(() => 'Today could not be put together.'));
    if (word === 'projects') return this.sendProjects(m);
    if (this.data.allowReplies === false) return void (await this.back(m, 'Answering from Telegram is turned off in iAgentHub → Settings → Telegram.'));
    if (voice && !m.text) {
      if (!this.h.dictationReady()) return void (await this.back(m, 'To speak here, set up Voice dictation in iAgentHub → Settings → Voice dictation.'));
      void this.api('sendChatAction', { action: 'typing', ...(m.topic ? { message_thread_id: m.topic } : {}) }).catch(() => {});
      try {
        const type = (voice.mime_type || 'audio/ogg').split(';')[0];
        const ext = /mpeg|mp3/.test(type) ? 'mp3' : /mp4|m4a|aac/.test(type) ? 'm4a' : /wav/.test(type) ? 'wav' : 'ogg';
        m = { ...m, text: (await this.h.transcribe(await this.fetchFile(voice), type, `voice.${ext}`, voice.duration)).text.trim() };
      } catch (e) {
        return void (await this.back(m, `The voice message could not be turned into text: ${(e as Error).message}`));
      }
      if (!m.text) return void (await this.back(m, 'Nothing could be heard in that voice message.'));
      // What was heard is always shown, also when it goes at once.
      await this.back(m, `🎤 ${cutAt(visible(m.text), MAX_TEXT - 10)[0]}`);
    }
    if (!m.text && !m.files.length) return;
    const old = this.h.past && !m.files.length && (!chat || /^\//.test(m.text)) ? pastWord(m.text) : undefined;
    if (old && (await this.sendPast(m, old))) return;
    if (!chat) return this.fromMain(m);
    if (await this.move(chat, m)) return;
    const s = this.h.list().find((x) => x.id === chat);
    if (s?.alive) return this.give(s, m, m.text, m.topic);
    return this.offerOpen(chat, s, m);
  }

  /** The main topic: a new chat said in words, a chat looked for by name, or something for the main conversation. */
  private async fromMain(m: Said) {
    const projects = (await this.h.projects?.().catch(() => [])) ?? [];
    const ask = this.h.startChat ? parseNewChat(m.text, this.h.ownLlms?.() ?? [], projects) : null;
    if (ask && 'error' in ask) return void (await this.back(m, ask.error));
    if (ask) {
      try {
        if (m.files.length) throw new Error('start it first, then send the files in its topic.');
        await this.begin(m, !!ask.task, async () => (await this.h.startChat!(ask)).id);
      } catch (e) {
        await this.back(m, `The chat was not started: ${(e as Error).message}`);
      }
      return;
    }
    if (!m.files.length) {
      const found = likely(this.h, m.text).found.slice(0, 10);
      if (found.length) return this.showFound(m, found);
      if (this.h.main) {
        const stop = this.working(m.topic);
        const r = await this.h.main(m.text).catch(() => undefined).finally(stop);
        if (r) return this.fromAnswer(m, r);
      }
    }
    return this.askWho(m, m.text);
  }

  /** What the main conversation says; what it wants to send or start waits for a press. */
  private async fromAnswer(m: Said, r: MainAnswer) {
    if (r.text) await this.long(m, r.text);
    for (const x of r.send) {
      const s = this.h.list().find((y) => y.id === x.chat && y.alive);
      if (s) await this.askWho({ ...m, files: [] }, x.text, s);
    }
    for (const x of r.start) await this.askWhere({ ...m, files: [] }, x.task, x);
  }

  private async showFound(m: Said, found: HubSession[]) {
    const rows = await this.openRows(found);
    const k = this.key();
    const id = await this.back(m, found.length === 1 ? 'Tap to open it.' : 'Which one? Tap to open it.', { rows: [...rows, [{ text: 'No, it is a message', callback_data: `p:${k}:other` }]] });
    if (id) this.picks.set(k, { m, text: m.text, chats: [], message: id, at: Date.now() });
  }

  /** Never guessed: the ones it seems to speak of come first, and the user presses the right one. */
  private async askWho(m: Said, text: string, to?: HubSession) {
    const named = to ? null : pickChat(text, this.h.list().filter((x) => x.managed && x.alive).map((x) => ({ id: x.id, name: this.h.name(x) })));
    const body = named?.body || text;
    const l = likely(this.h, text);
    const chats = to ? [to] : [...l.chats.filter((s) => s.id === named?.id), ...l.chats.filter((s) => s.id !== named?.id)].slice(0, 9);
    const first = !!to || !!named || l.sure;
    const k = this.key();
    const rows: TgButton[][] = chats.map((s, i) => [{ text: `${to ? 'Send to ' : `${statusMark(s)} `}${one(fullName(this.h, s), 56)}`, callback_data: `p:${k}:${i}`, ...(first && i === 0 ? { style: 'primary' as const } : {}) }]);
    rows.push([to ? { text: 'Another chat', callback_data: `p:${k}:other` } : { text: 'New chat', callback_data: `p:${k}:new` }]);
    const shown = to ? `For ${fullName(this.h, to)}:\n\n${body}` : 'Who is this for?';
    // Never a button under a text that is not there whole.
    if (shown.length > MAX_TEXT) return void (await this.back(m, 'The text for that chat is too long to show here whole. Write it in its topic.'));
    const id = await this.back(m, shown, { rows });
    if (id) this.picks.set(k, { m, text: body, chats: chats.map((s) => s.id), message: id, at: Date.now() });
  }

  /** A new chat: in which project. */
  private async askWhere(m: Said, task: string, to?: { folder?: string; agent?: AgentKind }) {
    const list = to ? [] : ((await this.h.projects?.().catch(() => [])) ?? []).slice(0, 12);
    const folders = to ? [to.folder] : [...list.map((p) => p.path as string | undefined), undefined];
    const k = this.key();
    const button = (i: number): TgButton => ({ text: one(folders[i] ? path.basename(folders[i]!) : 'No project', 40), callback_data: `n:${k}:${i}` });
    const rows: TgButton[][] = [];
    if (to) rows.push([{ ...button(0), text: 'Start it', style: 'success' }]);
    else for (let i = 0; i < folders.length; i += 2) rows.push(folders[i + 1] !== undefined || i + 1 < folders.length ? [button(i), button(i + 1)] : [button(i)]);
    const shown = to ? `A new ${to.agent ? `${AGENT_LABEL[to.agent]} ` : ''}chat in ${to.folder ? path.basename(to.folder) : 'No project'}:\n\n${task}` : 'In which project?';
    if (shown.length > MAX_TEXT) return void (await this.back(m, 'The task is too long to show here whole. Start the chat in iAgentHub.'));
    const id = await this.back(m, shown, { rows });
    if (id) this.starts.set(k, { m, task, folders, agent: to?.agent, message: id, at: Date.now() });
  }

  /** From the main topic to a chat: its topic shows what was sent, and the main one leads there. */
  private async passOn(s: HubSession, m: Said, text: string, at: number) {
    const said = await this.toChat(s, `➡️ ${cutAt(visible(text) || 'Files', MAX_TEXT)[0]}`);
    const to = this.link(said?.topic);
    await this.edit(at, `Sent to ${fullName(this.h, s)}. The answer comes there.`, { rows: to ? [[{ text: 'Open it', url: to }]] : undefined });
    return this.give(s, m, text, said?.topic);
  }

  private async start(m: Said, task: string, agent: AgentKind | undefined, folder: string | undefined) {
    try {
      await this.begin(m, true, () => this.withFiles(m, (files) => this.h.startIn(folder, agent, task, files)));
    } catch (e) {
      await this.back(m, `The chat was not started: ${(e as Error).message}`);
    }
  }

  /** Starts a chat and says so. What it answers before its place here is ready is kept, not lost. */
  private async begin(m: Said, task: boolean, go: () => Promise<string>) {
    this.starting++;
    let shown: Promise<void> | undefined;
    try {
      shown = this.started(await go(), m, task);
    } finally {
      if (!--this.starting) this.early.clear();
    }
    await shown;
  }

  private async started(id: string, m: Said, task: boolean) {
    const s = this.h.list().find((x) => x.id === id);
    if (!s) return;
    const early = this.early.get(id);
    this.early.delete(id);
    // It owes an answer from now on, also while its topic is still being made.
    const owes = { at: Date.now(), draft: 0 } as { topic?: number; message?: number; at: number; draft: number };
    if (task && !(early?.sent && early.kind !== 'waiting')) this.awaiting.set(id, owes);
    await this.lines.run(id, () => this.introduce(s, m, task));
    if (early && !early.sent) return this.notify(s, early.kind, early.title, early.body, false);
    const now = this.h.list().find((x) => x.id === id);
    if (this.awaiting.get(id) === owes && now?.alive && now.status !== 'waiting' && now.status !== 'error') this.waitFor(id, this.data.topics?.[id]?.id);
  }

  private async introduce(s: HubSession, m: Said, task: boolean) {
    const said = await this.toChat(s, `${AGENT_LABEL[asAgent(s.agent)]} ${task ? 'is on it. The answer comes here.' : 'is ready. Write here what it should do.'}`);
    const to = this.link(said?.topic);
    await this.back(m, `Started: ${fullName(this.h, s)}`, { rows: to ? [[{ text: 'Open it', url: to }]] : undefined });
  }

  private async offerOpen(chat: string, s: HubSession | undefined, m: Said) {
    if (!s || this.h.where?.(s) || chat.startsWith('rc:')) return void (await this.back(m, 'This chat is not there any more. Start a new one from the topic iAgentHub.'));
    const k = this.key();
    const id = await this.back(m, 'This chat is closed. Open it again and send this?', { rows: [[{ text: 'Open and send', callback_data: `c:${k}`, style: 'primary' }]] });
    if (id) this.closed.set(k, { chat, m, message: id, at: Date.now() });
  }

  /** "move to project Backup", in the topic of a chat. True when the message was that. */
  private async move(chat: string, m: Said): Promise<boolean> {
    if (!this.h.moveChat || !this.h.movePreview || m.files.length || !/^\s*(?:\/move|prebaci|premesti|pomeri|move|verschieb)/i.test(m.text)) return false;
    const to = parseMoveHere(m.text, (await this.h.projects?.().catch(() => [])) ?? []);
    if (!to) return false;
    if ('error' in to) return !!(await this.back(m, to.error)) || true;
    try {
      const p = await this.h.movePreview(chat, to);
      const files = p.from
        ? `Its files are not copied: they stay in ${p.from}.`
        : p.files.length
          ? `It copies ${p.files.length === 1 ? '1 file' : `${p.files.length} files`} there: ${p.files.slice(0, 15).join(', ')}${p.files.length > 15 ? ` and ${p.files.length - 15} more (see them with Move to a project in iAgentHub)` : ''}.${p.more ? ' More were left out: too many or too large.' : ''}`
          : 'It made no files there to copy.';
      const text = `Move ${p.chat} into ${p.creates ? `a new project "${p.folder}" (the folder is made in your projects folder)` : `the project ${p.folder}`}?\n\n${files}${p.from ? '' : ' The originals stay in No project.'} A new chat goes on there with what was said, and this one is closed.`.slice(0, MAX_TEXT);
      const k = this.key();
      const id = await this.back(m, text, { rows: [[{ text: 'Move', callback_data: `m:${k}:yes`, style: 'primary' }, { text: 'Cancel', callback_data: `m:${k}:no` }]] });
      if (id) this.moves.set(k, { id: chat, to, files: p.files, at: Date.now(), message: id, text, topic: m.topic });
    } catch (e) {
      await this.back(m, `It can not be moved: ${(e as Error).message}`);
    }
    return true;
  }

  /** "…" where the user wrote, while something is worked out. Gives what ends it. */
  private working(topic: number | undefined): () => void {
    const type = () => void this.api('sendChatAction', { action: 'typing', ...(topic ? { message_thread_id: topic } : {}) }).catch(() => {});
    type();
    const timer = setInterval(type, 4500);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  /** What the chat does now, with Telegram's own Stop button, while it works on what was sent from here. */
  private waitFor(chat: string, topic: number | undefined, message?: number) {
    this.quiet(chat);
    const draft = randomInt(1, 2 ** 31 - 1);
    const since = Date.now();
    const show = () => {
      const s = this.h.list().find((x) => x.id === chat);
      if (!s?.alive) return;
      const text = `${AGENT_LABEL[asAgent(s.agent)]} works${s.activity ? `: ${one(s.activity, 200)}` : ''} …`;
      const where = topic ? { message_thread_id: topic } : {};
      void this.api('sendMessageDraft', { ...where, draft_id: draft, text, can_stop: true }).catch(() => this.api('sendChatAction', { ...where, action: 'typing' }).catch(() => {}));
    };
    // Telegram takes it away after 30 seconds.
    const typing = setInterval(() => {
      if (Date.now() - since > 60 * 60_000 || this.awaiting.get(chat)?.typing !== typing) return clearInterval(typing);
      show();
    }, 15_000);
    typing.unref?.();
    this.awaiting.set(chat, { topic, message, at: Date.now(), draft, typing });
    show();
  }

  private async fetchFile(f: TgFile): Promise<Buffer> {
    if ((f.file_size ?? 0) > MAX_FILE) throw new Error('Telegram gives a bot only files up to 20 MB.');
    const token = this.token();
    if (!token) throw new Error('No bot token.');
    const info = await this.call<{ file_path?: string }>(token, 'getFile', { file_id: f.file_id });
    if (!info.file_path) throw new Error('Telegram did not give the file.');
    const r = await fetch(`${API}/file/bot${token}/${info.file_path}`, { signal: AbortSignal.timeout(60_000), redirect: 'error' });
    if (!r.ok) throw new Error(`Telegram answered ${r.status}.`);
    const data = Buffer.from(await r.arrayBuffer());
    if (data.length > MAX_FILE) throw new Error('The file is too large.');
    return data;
  }

  /** Files of a message, for as long as the chat takes its copies. */
  private withFiles<T>(m: Said, use: (files: string[]) => Promise<T>): Promise<T> {
    return m.files.length ? staged((dir) => this.fetchFiles(m, dir), use) : use([]);
  }

  private async fetchFiles(m: Said, dir: string): Promise<string[]> {
    const out: string[] = [];
    for (const [i, f] of m.files.slice(0, 10).entries()) {
      // Pictures come without a name.
      const name = safeName(f.file_name ?? `picture-${i + 1}.${f.mime_type?.startsWith('video') ? 'mp4' : 'jpg'}`, i);
      const to = path.join(dir, out.some((x) => path.basename(x).toLowerCase() === name.toLowerCase()) ? `${i + 1}-${name}` : name);
      await fs.promises.writeFile(to, await this.fetchFile(f), { mode: 0o600 });
      out.push(to);
    }
    return out;
  }

  /** What the user wrote goes to exactly this chat. */
  private give(s: HubSession, m: Said, text: string, topic: number | undefined): Promise<void> {
    const same = this.linked();
    const may = () => same() && this.data.allowReplies !== false;
    return this.lines.run(`to:${s.id}`, async () => {
      const here = topic === m.topic;
      const no = (why: string) => this.post(why, { topic, reply: here ? m.id : undefined });
      const x = this.h.list().find((y) => y.id === s.id);
      if (!x?.alive) return void (await no('That chat is not running any more, so nothing was sent.'));
      if (this.h.atShell(x.id)) return void (await no(`${AGENT_LABEL[asAgent(x.agent)]} is not running in this chat any more, so nothing was sent: it would run as a command there. Start it again in iAgentHub with Continue.`));
      if (/^(stop|stani|stopp|halt)$/.test(plain(text)) && !m.files.length && x.status === 'working') {
        await no(this.h.stop(x.id) ? 'Stopped. It waits for you.' : 'It could not be stopped from here.');
        return;
      }
      if (await this.h.locked(x.id)) return void (await no(LOCKED));
      let body = text;
      try {
        if (m.files.length) {
          const paths = await this.withFiles(m, (files) => this.h.giveFiles(x.id, files));
          body = `${text || 'Look at the files I added.'}\n\nFiles I added for this:\n${paths.map((p) => `- ${p}`).join('\n')}`;
        }
      } catch (e) {
        return void (await no(`Nothing was sent: ${(e as Error).message}`));
      }
      const reply = here ? m.id : undefined;
      // A single key (a menu choice) is pressed as it is. An answer to a question it shows is typed in and confirmed.
      if (await this.h.locked(x.id)) return void (await no(LOCKED));
      if (x.status === 'waiting') {
        this.waitFor(x.id, topic, reply);
        const how = await this.h.answer(x.id, body, may);
        if (how !== 'sent') {
          this.quiet(x.id);
          this.awaiting.delete(x.id);
          return void (await no(how === 'typed' ? NOT_SENT : NOT_TYPED));
        }
        this.closeAsks(x.id);
        return;
      } else {
        this.waitFor(x.id, topic, reply);
        if (await this.h.say(x.id, body, may)) return;
        this.quiet(x.id);
        this.awaiting.delete(x.id);
        return void (await no('It did not take the message: the text may be in its input, not sent. Look in iAgentHub and press Enter there.'));
      }
    });
  }

  /** A button for each chat that opens its topic. */
  private async openRows(chats: HubSession[]): Promise<TgButton[][]> {
    const rows: TgButton[][] = [];
    for (const s of chats) {
      const to = this.link(await this.topicOf(s).catch(() => undefined));
      const on = this.h.where?.(s);
      if (to) rows.push([{ text: `${statusMark(s)} ${one(fullName(this.h, s), 60)}${on ? ` (${one(on, 20)})` : ''}`, url: to }]);
    }
    return rows;
  }

  private async sendList(m: Said) {
    const all = inOrder(this.h);
    if (!all.length) return void (await this.back(m, 'No chat is running. Say "new chat, project <name>: your text" to start one, or "closed" to continue an earlier one.'));
    const stop = this.working(m.topic);
    const rows = await this.openRows(all.slice(0, 50)).finally(stop);
    const need = all.filter((s) => s.status === 'waiting').length;
    const work = all.filter((s) => s.status === 'working' || s.status === 'starting').length;
    const head = `${all.length === 1 ? '1 chat runs' : `${all.length} chats run`}: ${need} need${need === 1 ? 's' : ''} you, ${work} work${work === 1 ? 's' : ''}, ${all.length - need - work} ready.`;
    await this.back(m, rows.length ? `${head}\n🔴 needs you  🟡 works  🟢 ready. Tap one to open it.${all.length > 50 ? `\nThe other ${all.length - 50} are in iAgentHub.` : ''}` : `${head}\n\n${all.slice(0, 50).map((s) => `${statusMark(s)} ${fullName(this.h, s)}`).join('\n')}`, { rows, reply: false });
  }

  private pastRows(k: string, l: PastList): TgButton[][] {
    const view = pastView(l);
    const b = (x: { label: string; v: string; main?: boolean }): TgButton => ({ text: one(x.label, 90), callback_data: `h:${k}:${x.v}`, ...(x.main ? { style: 'primary' as const } : {}) });
    return [...view.items.map((x) => [b(x)]), ...(view.buttons.length ? [view.buttons.map(b)] : [])];
  }

  /** False: nothing fits and it may have been meant for the main conversation. */
  private async sendPast(m: Said, w: { find: string; sure: boolean }): Promise<boolean> {
    const stop = this.working(m.topic);
    const all = findPast(await this.h.past!().catch(() => []), w.find);
    stop();
    if (!all.length) {
      if (w.sure) await this.back(m, w.find ? `No closed chat fits "${one(w.find, 60)}". Send "closed" to see all.` : 'There is no closed chat.');
      return w.sure;
    }
    const k = this.key();
    const l: PastList = { all, find: w.find, page: 0 };
    const id = await this.back(m, pastView(l).text, { rows: this.pastRows(k, l), reply: false });
    if (id) this.pasts.set(k, { ...l, m, message: id, at: Date.now() });
    return true;
  }

  private async sendProjects(m: Said) {
    const list = (await this.h.projects?.().catch(() => [])) ?? [];
    await this.back(
      m,
      list.length
        ? `Projects in your projects folder, newest first:\n${list.slice(0, 40).map((p) => `- ${one(p.name, 80)}`).join('\n')}${list.length > 40 ? `\n… and ${list.length - 40} more` : ''}\n\nStart a chat in one: "new chat, Codex, project <name>: your text".`
        : 'Your projects folder has no projects yet. "new chat, new project <name>: your text" makes one.',
      { reply: false },
    );
  }
}
