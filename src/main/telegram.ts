import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { safeStorage } from 'electron';
import { asPaste } from '../shared/paste';
import { visible } from '../shared/visible';
import type { AccessChoice, AccessRequest, HubSession, TelegramState } from '../shared/types';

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
  /** Answers a server request that still waits; false when it does not any more. */
  decide(requestId: string, choice: AccessChoice): boolean;
  /** Whether a server request still waits. */
  waits(requestId: string): boolean;
  /** The agent is not in its terminal any more, so text would run as a command. */
  atShell(id: string): boolean;
  /** What was done today, as text. */
  today(): Promise<string>;
}

const API = 'https://api.telegram.org';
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

  /** A status change worth telling the phone about. */
  notify(s: HubSession, kind: Kind, title: string, body: string, appFocused: boolean) {
    const st = this.state();
    // An answer to something sent from Telegram always goes back there, as a reply to it.
    const asked = this.awaiting.get(s.id);
    if (asked && kind !== 'scheduled' && st.linked && Date.now() - asked.at < 6 * 3600_000) {
      this.awaiting.delete(s.id);
      const folder = path.basename(s.worktreePath || s.cwd || '');
      const agent = s.agent === 'codex' ? 'Codex' : 'Claude';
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
    const agent = s.agent === 'codex' ? 'Codex' : 'Claude';
    const folder = path.basename(s.worktreePath || s.cwd || '');
    const hint = kind === 'waiting' && st.allowReplies ? '\n\nReply to this message to answer. A single key such as 1, 2 or y is pressed as it is.' : '';
    void this.send(`${title}\n${body.length > 1500 ? body.slice(0, 1499) + '…' : body}\n\n${agent} · ${folder}${hint}`, s.id);
  }

  // ---------- server requests ----------

  /** Requests shown in the chat: which message, and its text. */
  private asked = new Map<string, { messageId: number; text: string; entities: unknown[] }>();

  /** A server request, with buttons, when the user allowed that. */
  async askApproval(r: AccessRequest, appFocused: boolean) {
    const st = this.state();
    const token = this.token();
    if (!st.enabled || !st.approvals || !token || !this.data.chatId || (st.onlyAway && appFocused)) return;
    const cmd = visible(r.detail);
    // One line each: a title the agent made up can not look like another line of this message.
    const line = (s: string, max: number) => visible(String(s)).replace(/\s+/g, ' ').trim().slice(0, max);
    const head = `Server: ${line(r.entryName, 80)} (${line(r.host, 120)})\n${r.kind === 'ssh' ? 'Runs a command' : r.kind === 'ps' ? 'Runs a PowerShell command' : 'Calls the web API'}. Asked by: ${line(r.instance, 60)} (${r.agent === 'codex' ? 'Codex' : 'Claude'})${r.unlisted ? `\nNot on your list: allowing it also adds it to the list for ${r.agent === 'codex' ? 'Codex' : 'Claude'}.` : ''}${r.notReadOnly ? `\nThis server reads without asking, but this is not only reading: ${line(r.notReadOnly, 160)}.` : ''}`;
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

  /** It was answered, here or in iAgentHub: the buttons go and the message says how. */
  async closeApproval(requestId: string, how: AccessChoice | string) {
    const a = this.asked.get(requestId);
    const token = this.token();
    if (!a) return;
    this.asked.delete(requestId);
    if (!token || !this.data.chatId) return;
    const words: Record<string, string> = { '2h': 'Allowed for 2 hours', '8h': 'Allowed for 8 hours' };
    const done = PHONE_CHOICES.find((c) => c.id === how)?.done ?? words[how] ?? how;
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
    const m = /^a:([0-9a-f-]{36}):(once|30m|deny)$/.exec(q.data ?? '');
    const shown = m ? this.asked.get(m[1]) : undefined;
    if (!m || !shown || shown.messageId !== q.message?.message_id) return answer('This request no longer waits.');
    const st = this.state();
    if (!st.enabled || !st.approvals) return answer('Turned off in iAgentHub → Settings → Telegram.');
    const ok = this.h.decide(m[1], m[2] as AccessChoice);
    if (!ok) void this.closeApproval(m[1], 'It no longer waits.');
    await answer(ok ? PHONE_CHOICES.find((c) => c.id === m[2])!.done : 'This request no longer waits.');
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
          message?: { message_id: number; text?: string; chat: { id: number; type: string; first_name?: string; username?: string }; reply_to_message?: { message_id: number } };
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

  private async onMessage(token: string, m: { message_id: number; text?: string; chat: { id: number; type: string; first_name?: string; username?: string }; reply_to_message?: { message_id: number } }) {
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
    if (/^\/list\b/i.test(text) || /^\/start\b/i.test(text)) return this.sendList();
    if (/^\/today\b/i.test(text)) return this.send(await this.h.today().catch(() => 'Today could not be put together.'));
    if (/^\/help\b/i.test(text))
      return this.send('Reply to a notification to type into that instance.\n/list shows the instances with numbers.\n/today shows what was done today.\n/send 2 your text types into instance 2.');
    if (this.data.allowReplies === false) return this.send('Answering from Telegram is turned off in iAgentHub → Settings → Telegram.');
    let target: string | undefined;
    let body = text;
    // "/send 2 text", or shorter "/2 text".
    const sendCmd = /^\/(?:send\s+)?(\d+)\s+([\s\S]+)$/i.exec(text);
    const alive = () => this.h.list().filter((x) => x.managed && x.alive);
    if (sendCmd) {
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
    if (this.h.atShell(s.id)) return this.send(`${s.agent === 'codex' ? 'Codex' : 'Claude'} is not running in ${this.h.name(s)} any more, so nothing was sent: it would run as a command there. Start it again in iAgentHub with Continue.`);
    if (this.data.lastTarget !== s.id) {
      this.data.lastTarget = s.id;
      this.save();
    }
    if (!body) return;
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
    await this.send(`Sent to ${this.h.name(s)}. The answer comes here.`);
    void token;
  }

  private async sendList() {
    const alive = this.h.list().filter((s) => s.managed && s.alive);
    this.listed = alive.map((s) => s.id);
    if (!alive.length) return this.send('No instance is running.');
    await this.send(alive.map((s, i) => `${i + 1}. ${this.h.name(s)} (${s.agent === 'codex' ? 'Codex' : 'Claude'}) · ${statusWord(s)}`).join('\n') + '\n\n/send <number> <text> (or /<number> <text>) types into one of them. A plain message goes to the one you last wrote to.');
  }
}
