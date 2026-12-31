import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { visible } from '../shared/visible';
import type { AccessChoice, AccessRequest, AgentKind, DiscordState, HubSession } from '../shared/types';
import { AGENT_LABEL, asAgent } from '../shared/agents';
import {
  PHONE_CHOICES, Lines, choiceDone, cutAt, inOrder, likely, mainWord, one, findPast, parseNewChat, pastLabel, pastPress, pastView, pastWord, type PastList, pickChat, plain, questionOf, safeName, statusMark,
  staged, LOCKED, NOT_SENT, NOT_TYPED, type PhoneChoice, type PhoneHandlers, type PhoneKind,
} from './phones';
import type { MainAnswer } from './phoneMain';
import { safeStorage, secureStore } from './keystore';
import { DiscordError, DiscordGateway, discordCall, discordFile, type DiscordFile } from './discordApi';

interface Saved {
  /** The bot token, encrypted by the operating system (base64). */
  token?: string;
  encrypted?: boolean;
  appId?: string;
  botName?: string;
  /** The Discord account the bot belongs to: the only one that is listened to. */
  ownerId?: string;
  ownerName?: string;
  guildId?: string;
  guildName?: string;
  categoryId?: string;
  mainId?: string;
  /** Project channels: channel id → its project. No path: the project is on another computer. */
  projects?: Record<string, { name: string; path?: string }>;
  /** Threads: chat id → its thread and the channel it is in. */
  threads?: Record<string, { id: string; channel: string; name: string; at: number }>;
  enabled?: boolean;
  events?: DiscordState['events'];
  onlyAway?: boolean;
  allowReplies?: boolean;
  /** Sealed by the operating system together with the account and server it counts for. */
  approvalsKey?: string;
}

type User = { id: string; username?: string; global_name?: string; bot?: boolean };
type Attachment = { id: string; filename: string; size: number; url: string; content_type?: string; duration_secs?: number };
type Message = { id: string; channel_id: string; guild_id?: string; content?: string; author?: User; webhook_id?: string; type?: number; attachments?: Attachment[] };
type Interaction = { id: string; token: string; type: number; guild_id?: string; channel_id?: string; member?: { user?: User }; message?: { id: string }; data?: { custom_id?: string } };
type Channel = { id: string; type?: number; guild_id?: string; name?: string; permission_overwrites?: { id: string; type: number; allow?: string; deny?: string }[] };
type Guild = { id: string; name?: string; owner_id?: string; channels?: Channel[]; threads?: Channel[]; roles?: Role[]; unavailable?: boolean };
type Role = { id: string; name?: string; permissions?: string; tags?: { bot_id?: string } };
type Button = { type: 2; style: number; label: string; custom_id?: string; url?: string };
type Row = { type: 1; components: Button[] };

const TOKEN_RE = /^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{20,}$/;
/** View and make channels, write, embed, attach, read back, and threads: nothing about members, roles or bans. */
const PERMISSIONS = '395137109008';
/** What the owner and the bot may do in the channels, which nobody else sees. */
const SEEN = String(1024 | 2048 | 65536);
const MAX_TEXT = 1900;
/** A request that is longer can not be shown whole in one message, so it is answered in iAgentHub. */
const MAX_APPROVAL = 1700;
const KEEP_MS = 6 * 3600_000;
const MAX_FILE = 25 * 1024 * 1024;
const DEFAULT_EVENTS: DiscordState['events'] = { waiting: true, done: true, error: true, scheduled: true };
const HELP =
  '**This is where you talk to iAgentHub.**\n' +
  'Each project has a channel and each chat a thread in it. Write or speak in a thread and it goes to that chat; no numbers, no commands.\n' +
  '- Write in the channel of a project: a new chat starts there with that task. Begin with *Codex,* or *Gemini,* to choose the agent.\n' +
  '- Here: **status** shows what runs, **today** what was done, **projects** your projects, **closed** the closed chats to continue one (*closed shop* finds one), *new chat, Codex, project Shop: …* starts one anywhere. A part of a name finds a chat. Ask anything about your chats and projects, or say what to tell one of them: nothing goes to a chat before you press the button.\n' +
  '- In a thread: **stop** ends what the chat is doing.\n' +
  'Files and pictures you send go to the chat too. Do not write passwords here.';

/** Text in a grey box: it can not end the box itself. */
const box = (s: string) => '```\n' + visible(s).replace(/```/g, "'''") + '\n```';
/** Shown as it is: a name can not become bold, a link or a mention. */
const flat = (s: string, max = 100) => one(s, max).replace(/([\\*_~`|>#[\]()<@])/g, '\\$1');

/** The name of a channel as Discord takes it. */
export function channelName(name: string): string {
  return plain(name).replace(/ /g, '-').slice(0, 90) || 'project';
}

/**
 * iAgentHub on Discord: the user's own bot in the user's own server. Each project is a private channel, each chat a
 * thread. Only the account the bot belongs to is listened to, and only in a server that account owns.
 */
export class DiscordManager extends EventEmitter {
  private data: Saved = {};
  private gw?: DiscordGateway;
  private up = false;
  private lastError?: string;
  private lastSent?: number;
  private recent = new Map<string, number>();
  /** Chats written to from here that owe an answer: it comes whatever the notification settings say. */
  private awaiting = new Map<string, { channel: string; message: string; at: number; typing?: NodeJS.Timeout; note?: string }>();
  private making = new Map<string, Promise<string | undefined>>();
  private lines = new Lines();
  /** When a thread got a new name: Discord takes two in ten minutes. */
  private renamed = new Map<string, number[]>();
  private marks = new Map<string, NodeJS.Timeout>();
  /** Buttons that wait: key → what they do. */
  private asks = new Map<string, { chat: string; question: string; choices: string[]; channel: string; message: string; text: string }>();
  private longs = new Map<string, { text: string; at: number; message: string }>();
  private picks = new Map<string, { m: Message; text: string; chats: string[]; message: string; at: number }>();
  private starts = new Map<string, { m: Message; task: string; folder?: string; agent?: AgentKind; message: string; at: number }>();
  private closed = new Map<string, { chat: string; m: Message; text: string; files: string[]; message: string; at: number }>();
  /** Lists of closed chats. */
  private pasts = new Map<string, PastList & { m: Message; message: string; at: number }>();
  private asked = new Map<string, { channel: string; message: string; text: string }>();
  private choices = new Map<string, PhoneChoice & { channel: string; message: string; text: string; keep: boolean }>();
  private oks = new Map<string, { runId: string; step: number; channel: string; message: string; text: string }>();
  private setting?: Promise<void>;

  /** Chats that are being started from here, and what one said before this knew its id. */
  private starting = 0;
  private early = new Map<string, { kind: PhoneKind; title: string; body: string; sent: boolean }>();
  /** The servers the bot is in, as this connection told. */
  private guilds = new Map<string, Guild>();
  /** On this connection the server was seen to be the user's, with nobody else who sees everything in it. */
  private sure = false;
  /** Why nothing goes to the server now. */
  private wrong?: string;
  private waiters: ((ok: boolean) => void)[] = [];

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
    this.connect();
  }

  // ---------- settings ----------

  state(): DiscordState {
    const d = this.data;
    return {
      configured: !!d.token,
      connected: this.up,
      linked: !!d.guildId && !!d.mainId,
      enabled: d.enabled !== false,
      botName: d.botName,
      ownerName: d.ownerName,
      serverName: d.guildName,
      invite: d.appId ? `https://discord.com/oauth2/authorize?client_id=${d.appId}&scope=bot&permissions=${PERMISSIONS}` : undefined,
      open: d.guildId && d.mainId ? `https://discord.com/channels/${d.guildId}/${d.mainId}` : undefined,
      events: { ...DEFAULT_EVENTS, ...(d.events ?? {}) },
      onlyAway: d.onlyAway !== false,
      allowReplies: d.allowReplies !== false,
      approvals: this.approvalsOn(),
      secure: secureStore(),
      error: this.wrong ?? this.lastError,
      lastSent: this.lastSent,
    };
  }

  private changed() {
    this.emit('changed', this.state());
  }

  private save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch (e) {
      console.error('[discord] save failed', (e as Error).message);
    }
    this.changed();
  }

  private approvalsOn(): boolean {
    if (!this.data.approvalsKey || !this.data.ownerId || !this.data.guildId || !secureStore()) return false;
    try {
      const k = JSON.parse(safeStorage.decryptString(Buffer.from(this.data.approvalsKey, 'base64'))) as { approvals?: boolean; owner?: string; guild?: string };
      return k.approvals === true && k.owner === this.data.ownerId && k.guild === this.data.guildId;
    } catch {
      return false;
    }
  }

  private token(): string | undefined {
    const t = this.data.token;
    if (!t || !this.data.encrypted || !secureStore()) return undefined;
    try {
      return safeStorage.decryptString(Buffer.from(t, 'base64'));
    } catch {
      return undefined;
    }
  }

  async setToken(raw: string): Promise<DiscordState> {
    if (!secureStore()) throw new Error('This computer can not keep the token safely (no system key store), so Discord can not be set up here.');
    const token = String(raw ?? '').trim().replace(/^Bot\s+/i, '');
    if (!TOKEN_RE.test(token)) throw new Error('That does not look like a bot token. In the Developer Portal open your application → Bot → Reset Token, and copy what it shows.');
    const app = await discordCall<{ id: string; name?: string; flags?: number; owner?: User; team?: unknown }>(token, 'GET', '/applications/@me');
    if (app.team || !app.owner?.id) throw new Error('This application belongs to a team, so iAgentHub can not tell which account is yours. Make one under your own account.');
    // Without it Discord sends messages without their text. Turned on for this bot when it is off (18: on, 19: on for a small bot).
    if (!((app.flags ?? 0) & ((1 << 18) | (1 << 19))))
      await discordCall(token, 'PATCH', '/applications/@me', { flags: (app.flags ?? 0) | (1 << 19) }).catch(() => {
        throw new Error('Turn on Message Content Intent first: Developer Portal → your application → Bot → Privileged Gateway Intents, and save. Then connect again.');
      });
    const me = await discordCall<User>(token, 'GET', '/users/@me');
    this.disconnect();
    const same = this.data.appId === app.id && this.data.ownerId === app.owner.id;
    this.data = {
      // A new token of the same bot keeps its channels; another bot starts anew and never gets the right to approve.
      ...(same ? this.data : { events: this.data.events, onlyAway: this.data.onlyAway, allowReplies: this.data.allowReplies }),
      token: safeStorage.encryptString(token).toString('base64'),
      encrypted: true,
      appId: app.id,
      botName: me.username,
      ownerId: app.owner.id,
      ownerName: app.owner.global_name || app.owner.username,
      enabled: true,
    };
    this.lastError = undefined;
    this.save();
    this.connect();
    return this.state();
  }

  set(patch: Partial<Pick<DiscordState, 'enabled' | 'events' | 'onlyAway' | 'allowReplies' | 'approvals'>>): DiscordState {
    if (typeof patch.approvals === 'boolean') {
      if (patch.approvals && !secureStore()) throw new Error('This system can not seal the setting, so server access can not be approved from Discord here.');
      this.data.approvalsKey =
        patch.approvals && this.data.ownerId && this.data.guildId
          ? safeStorage.encryptString(JSON.stringify({ approvals: true, owner: this.data.ownerId, guild: this.data.guildId })).toString('base64')
          : undefined;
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
    if (patch.allowReplies === false) {
      this.picks.clear();
      this.starts.clear();
      this.closed.clear();
      this.pasts.clear();
      this.asks.clear();
    }
    if (patch.events) this.data.events = { ...DEFAULT_EVENTS, ...(this.data.events ?? {}), ...patch.events };
    this.save();
    return this.state();
  }

  async test(): Promise<DiscordState> {
    if (!this.data.mainId) throw new Error('Add the bot to your server first.');
    if (!this.sure) throw new Error(this.wrong ?? 'Discord is not connected now. Try again in a moment.');
    this.lastError = undefined;
    const id = await this.post(this.data.mainId, `<@${this.data.ownerId}> This is a test from iAgentHub.`, { ping: true });
    if (!id) throw new Error(this.lastError ?? 'It was not sent.');
    return this.state();
  }

  /** After the user changed something at Discord. */
  retry(): DiscordState {
    this.lastError = undefined;
    this.disconnect();
    this.connect();
    this.changed();
    return this.state();
  }

  forget(): DiscordState {
    this.disconnect();
    this.data = {};
    this.lastError = undefined;
    try {
      fs.rmSync(this.file, { force: true });
    } catch {
      /* nothing saved */
    }
    this.changed();
    return this.state();
  }

  // ---------- the connection ----------

  private disconnect() {
    this.wrong = undefined;
    this.guilds.clear();
    this.seen(false);
    this.early.clear();
    this.gw?.removeAllListeners();
    this.gw?.stop();
    this.gw = undefined;
    this.up = false;
    for (const a of this.awaiting.values()) clearInterval(a.typing);
    for (const x of this.marks.values()) clearTimeout(x);
    for (const m of [this.awaiting, this.marks, this.starts, this.asks, this.longs, this.picks, this.closed, this.pasts, this.asked, this.oks, this.choices]) m.clear();
  }

  private connect() {
    const token = this.token();
    if (!token) {
      if (this.data.token) this.lastError = 'The system can not unlock the bot token now. Restart iAgentHub, or set the bot up again.';
      return;
    }
    const gw = new DiscordGateway(token);
    this.gw = gw;
    gw.on('up', () => {
      this.up = true;
      this.lastError = undefined;
      this.changed();
    });
    gw.on('down', () => {
      this.sure = false;
      if (this.up) {
        this.up = false;
        this.changed();
      }
    });
    gw.on('refused', (why: string) => {
      this.up = false;
      this.lastError = why;
      this.changed();
    });
    gw.on('event', (name: string, d: unknown) => {
      if (this.gw !== gw) return;
      void this.onEvent(name, d).catch((e: Error) => console.warn('[discord]', name, e.message));
    });
    gw.start();
  }

  private async onEvent(name: string, d: unknown): Promise<void> {
    // A new connection tells about each server again; one that went on has told what changed before this.
    if (name === 'READY') return this.guilds.clear();
    if (name === 'RESUMED') {
      for (const g of [...this.guilds.values()]) await this.onGuild(g, false);
      return;
    }
    if (name === 'GUILD_CREATE') {
      // Discord has trouble with it now and says no more than its number: kept as it is, and nothing goes there meanwhile.
      if ((d as Guild).unavailable || !(d as Guild).owner_id) return this.away((d as Guild).id);
      this.guilds.set((d as Guild).id, d as Guild);
      return this.onGuild(d as Guild, true);
    }
    // Who owns it, or who may see everything in it, can change while this runs.
    if (name === 'GUILD_UPDATE' || name.startsWith('GUILD_ROLE_')) {
      const x = d as Guild & { guild_id?: string; role?: Role; role_id?: string };
      const g = this.guilds.get(x.guild_id ?? x.id);
      if (!g) return;
      if (name === 'GUILD_UPDATE') Object.assign(g, { name: x.name ?? g.name, owner_id: x.owner_id ?? g.owner_id, roles: x.roles ?? g.roles });
      else g.roles = [...(g.roles ?? []).filter((r) => r.id !== (x.role?.id ?? x.role_id)), ...(x.role ? [x.role] : [])];
      return this.onGuild(g, false);
    }
    if (name === 'GUILD_DELETE') {
      const g = d as Guild;
      if (g.unavailable) return this.away(g.id);
      this.guilds.delete(g.id);
      if (g.id !== this.data.guildId) return;
      this.wrong = undefined;
      this.seen(false);
      this.data = { ...this.data, guildId: undefined, guildName: undefined, categoryId: undefined, mainId: undefined, projects: undefined, threads: undefined, approvalsKey: undefined };
      return this.save();
    }
    if (name === 'CHANNEL_CREATE' || name === 'CHANNEL_UPDATE') {
      const c = d as Channel;
      const g = this.guilds.get(c.guild_id ?? '');
      if (!g) return;
      g.channels = [...(g.channels ?? []).filter((x) => x.id !== c.id), c];
      // Who may see it can have changed.
      if (g.id === this.data.guildId && this.mine(c.id)) await this.onGuild(g, false);
      return;
    }
    if (name === 'CHANNEL_DELETE' || name === 'THREAD_DELETE') {
      const c = d as Channel;
      this.gone(c.id);
      const g = name === 'CHANNEL_DELETE' ? this.guilds.get(c.guild_id ?? '') : undefined;
      if (!g) return;
      g.channels = (g.channels ?? []).filter((x) => x.id !== c.id);
      if (this.wrong && g.id === this.data.guildId) await this.onGuild(g, false);
      return;
    }
    if (name === 'MESSAGE_CREATE') return this.onMessage(d as Message);
    if (name === 'INTERACTION_CREATE') return this.onButton(d as Interaction);
  }

  private away(guild: string) {
    this.guilds.delete(guild);
    if (guild === this.data.guildId) this.sure = false;
  }

  /** A channel iAgentHub writes in. */
  private mine(channel: string): boolean {
    return channel === this.data.mainId || !!this.data.projects?.[channel];
  }

  /** A channel of iAgentHub that someone else may see: its permissions were changed in Discord. */
  private opened(g: Guild): Channel | undefined {
    const bot = (g.roles ?? []).find((r) => r.tags?.bot_id && r.tags.bot_id === this.data.appId)?.id;
    return (g.channels ?? []).find((c) => {
      const o = c.permission_overwrites ?? [];
      if (!this.mine(c.id)) return false;
      const sees = (x?: string) => !!(BigInt(x || 0) & 1024n);
      return !o.some((x) => x.id === g.id && sees(x.deny)) || o.some((x) => sees(x.allow) && ![this.data.ownerId, this.data.appId, bot].includes(x.id));
    });
  }

  /** A channel or thread that is not there any more: made again when it is needed. */
  private gone(id: string) {
    const d = this.data;
    let hit = false;
    if (d.mainId === id) (d.mainId = undefined), (hit = true);
    if (d.categoryId === id) (d.categoryId = undefined), (hit = true);
    if (d.projects?.[id]) delete d.projects[id], (hit = true);
    for (const [chat, t] of Object.entries(d.threads ?? {})) if (t.id === id || t.channel === id) delete d.threads![chat], (hit = true);
    if (hit) this.save();
  }

  /** Whether the server is still only the user's: what waits to be written goes on, or ends. */
  private seen(ok: boolean) {
    this.sure = ok;
    for (const w of this.waiters.splice(0)) w(ok);
  }

  /** Nothing is written before the server was seen to be only the user's on this connection. */
  private maySend(): Promise<boolean> {
    if (this.sure || this.wrong || !this.gw) return Promise.resolve(this.sure && !this.wrong);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== done);
        resolve(false);
      }, 120_000);
      const done = (ok: boolean) => {
        clearTimeout(timer);
        resolve(ok);
      };
      this.waiters.push(done);
    });
  }

  private async onGuild(g: Guild, fresh: boolean) {
    const linked = this.data.guildId === g.id;
    // Another person's server: the bot does and says nothing there.
    if (!this.data.ownerId || g.owner_id !== this.data.ownerId) {
      if (linked) {
        this.wrong = undefined;
        this.seen(false);
        this.data = { ...this.data, guildId: undefined, guildName: undefined, categoryId: undefined, mainId: undefined, projects: undefined, threads: undefined, approvalsKey: undefined };
        this.lastError = `The server "${one(g.name ?? '', 60)}" belongs to someone else now, so iAgentHub stopped there. What was written there before stays in it: remove it in Discord if you still can.`;
        this.asks.clear();
        this.asked.clear();
        this.oks.clear();
        this.choices.clear();
        return this.save();
      }
      if (!this.data.guildId) {
        this.lastError = `The bot is in "${one(g.name ?? '', 60)}", which is not a server of ${this.data.ownerName ?? 'the bot’s owner'}. Add it to a server you own.`;
        this.changed();
      }
      return;
    }
    if (this.data.guildId && !linked) return;
    // An administrator sees every channel, also a private one, and Discord does not tell a bot who has that role.
    const admin = (g.roles ?? []).find((r) => BigInt(r.permissions || 0) & 8n && r.tags?.bot_id !== this.data.appId);
    if (admin) {
      this.wrong = `The role "${one(admin.name ?? '', 60)}" in "${one(g.name ?? '', 60)}" has the Administrator permission, so whoever has it could read your chats. iAgentHub sends nothing there until you take that permission from the role, or use a server of your own without such a role.`;
      this.seen(false);
      return this.changed();
    }
    // Removed while iAgentHub was closed.
    if (fresh && linked) this.missing(g);
    const open = linked ? this.opened(g) : undefined;
    if (open) {
      this.wrong = `Others can see the channel "${one(open.name ?? '', 60)}" now, because its permissions were changed in Discord. iAgentHub sends nothing to this server until only you and the bot can see it again, or you delete the channel.`;
      this.seen(false);
      return this.changed();
    }
    // Missed events are still coming: only after the last one is it known who may see the server now.
    if (!this.up) return;
    this.wrong = undefined;
    const first = !this.data.guildId;
    this.data.guildId = g.id;
    this.data.guildName = one(g.name ?? '', 80);
    this.lastError = undefined;
    this.save();
    this.seen(true);
    await this.setUp();
    if (first && this.data.mainId) this.emit('linked', this.data.ownerName ?? 'Your account', this.data.guildName);
  }

  private missing(g: Guild) {
    const there = new Set([...(g.channels ?? []), ...(g.threads ?? [])].map((c) => c.id));
    const chans = new Set((g.channels ?? []).map((c) => c.id));
    for (const id of [this.data.categoryId, this.data.mainId, ...Object.keys(this.data.projects ?? {})]) if (id && !there.has(id)) this.gone(id);
    for (const t of Object.values(this.data.threads ?? {})) if (!chans.has(t.channel)) this.gone(t.channel);
  }

  /** Only the owner and the bot see it, also when other people are in the server. */
  private onlyMine() {
    return [
      { id: this.data.guildId, type: 0, allow: '0', deny: '1024' },
      { id: this.data.ownerId, type: 1, allow: SEEN, deny: '0' },
      { id: this.data.appId, type: 1, allow: SEEN, deny: '0' },
    ];
  }

  /** Whether it is still the bot and the server of now: what was made for them never goes to others. */
  private link(): () => boolean {
    const data = this.data;
    const at = data.guildId;
    return () => this.data === data && data.guildId === at;
  }

  private async api<T = unknown>(method: string, route: string, body?: unknown, files?: DiscordFile[], still: () => boolean = this.link()): Promise<T> {
    // Only for the bot and the server it was meant for: another one can be linked while it waits.
    const same = this.link();
    const before = async () => {
      if (!same() || !still() || !(await this.maySend()) || !same() || !still()) throw new Error(this.wrong ?? 'Discord is not connected now.');
    };
    const token = this.token();
    if (!token) throw new Error('No bot token.');
    return discordCall<T>(token, method, route, body, files, before);
  }

  private setUp(): Promise<void> {
    return (this.setting ??= (async () => {
      try {
        const d = this.data;
        if (!d.guildId || (d.categoryId && d.mainId)) return;
        if (!d.categoryId) d.categoryId = (await this.api<Channel>('POST', `/guilds/${d.guildId}/channels`, { name: 'iAgentHub', type: 4, permission_overwrites: this.onlyMine() })).id;
        if (!d.mainId) {
          d.mainId = (await this.api<Channel>('POST', `/guilds/${d.guildId}/channels`, { name: 'iagenthub', type: 0, parent_id: d.categoryId, topic: 'What runs, new chats, and questions', permission_overwrites: this.onlyMine() })).id;
          if (this.data !== d) return;
          this.save();
          await this.post(d.mainId, HELP);
        }
        this.save();
      } catch (e) {
        this.fail(e);
      }
    })().finally(() => (this.setting = undefined)));
  }

  private fail(e: unknown) {
    this.lastError = e instanceof DiscordError && e.code === 50013 ? 'The bot may not do that in your server. Add it again with the button here, with all the rights it asks for.' : (e as Error).message;
    this.changed();
  }

  // ---------- channels and threads ----------

  private async channelFor(p: { name: string; path?: string } | undefined): Promise<string | undefined> {
    const d = this.data;
    if (!d.mainId || !d.categoryId) await this.setUp();
    if (!p) return d.mainId;
    const all = Object.entries((d.projects ??= {}));
    const hit = all.find(([, x]) => p.path && x.path === p.path) ?? all.find(([, x]) => (!p.path || !x.path) && plain(x.name) === plain(p.name));
    if (hit) {
      // First seen on another computer, now here too.
      if (p.path && !hit[1].path) (hit[1].path = p.path), this.save();
      return hit[0];
    }
    if (!d.guildId || !d.categoryId) return undefined;
    const c = await this.api<Channel>('POST', `/guilds/${d.guildId}/channels`, { name: channelName(p.name), type: 0, parent_id: d.categoryId, topic: 'Write here: a new chat starts with that task', permission_overwrites: this.onlyMine() });
    d.projects[c.id] = p;
    this.save();
    return c.id;
  }

  private inLine<T>(key: string, f: () => Promise<T>): Promise<T> {
    return this.lines.run(key, f);
  }

  /**
   * A chat that needs the user has a mark on its thread, a closed one is put away. Discord takes two new names in ten
   * minutes, so the mark is set only when it can also be taken off again. A state that lasts a moment is not shown.
   */
  private mark(chat: string, ms = 2500) {
    if (!this.data.threads?.[chat]) return;
    clearTimeout(this.marks.get(chat));
    const timer = setTimeout(() => {
      this.marks.delete(chat);
      void this.inLine(`name:${chat}`, async () => {
        const s = this.h.list().find((x) => x.id === chat);
        const t = this.data.threads?.[chat];
        if (!s || !t) return;
        if (!s.alive) return void (await this.api('PATCH', `/channels/${t.id}`, { archived: true }));
        const lately = (this.renamed.get(t.id) ?? []).filter((x) => Date.now() - x < 10 * 60_000);
        const later = () => this.mark(chat, lately[0] + 10 * 60_000 + 5000 - Date.now());
        const plainName = one(this.h.name(s), 90) || 'Chat';
        const name = `${s.status === 'waiting' && !lately.length ? '🔴 ' : ''}${plainName}`;
        if (name === t.name) return;
        const marked = t.name.startsWith('🔴 ');
        // Taking the mark off may use the last one; a new title waits until there is one to spare.
        if (lately.length >= (marked && s.status !== 'waiting' ? 2 : 1)) return later();
        await this.api('PATCH', `/channels/${t.id}`, { name, archived: false });
        t.name = name;
        this.renamed.set(t.id, [...lately, Date.now()]);
        this.save();
      }).catch((e: Error) => console.warn('[discord] name', e.message));
    }, ms);
    timer.unref?.();
    this.marks.set(chat, timer);
  }

  /** The thread of a chat; made when it has none. */
  private threadOf(s: HubSession, from?: { channel: string; message: string }): Promise<string | undefined> {
    const running = this.making.get(s.id);
    if (running) return running;
    const p = (async () => {
      const name = one(this.h.name(s), 95) || 'Chat';
      const t = this.data.threads?.[s.id];
      if (t) {
        this.mark(s.id);
        return t.id;
      }
      const channel = from?.channel ?? (await this.inLine('channels', () => this.channelFor(this.h.projectOf(s))));
      if (!channel) return undefined;
      const data = this.data;
      const th = from
        ? await this.api<Channel>('POST', `/channels/${channel}/messages/${from.message}/threads`, { name, auto_archive_duration: 10080 })
        : await this.api<Channel>('POST', `/channels/${channel}/threads`, { name, type: 11, auto_archive_duration: 10080 });
      if (this.data !== data) return undefined;
      const all = (data.threads ??= {});
      all[s.id] = { id: th.id, channel, name, at: from ? 0 : Date.now() };
      const old = Object.entries(all).sort((a, b) => a[1].at - b[1].at);
      const live = new Set(this.h.list().filter((x) => x.alive).map((x) => x.id));
      for (const [id] of old.filter(([id]) => !live.has(id) && id !== s.id).slice(0, Math.max(0, old.length - 1000))) delete all[id];
      this.save();
      // So it stands in the user's list.
      await this.api('PUT', `/channels/${th.id}/thread-members/${this.data.ownerId}`).catch(() => {});
      return th.id;
    })().finally(() => this.making.delete(s.id));
    this.making.set(s.id, p);
    return p;
  }

  // ---------- sending ----------

  private async post(channel: string, text: string, o: { reply?: string; ping?: boolean; rows?: Row[]; files?: DiscordFile[]; still?: () => boolean } = {}): Promise<string | undefined> {
    const same = this.link();
    const still = () => same() && (o.still?.() ?? true);
    if (!still()) return undefined;
    // A place of the bot before this one: who sees it now is not known.
    if (!this.mine(channel) && !Object.values(this.data.threads ?? {}).some((t) => t.id === channel)) return undefined;
    try {
      const r = await this.api<{ id: string }>(
        'POST',
        `/channels/${channel}/messages`,
        {
          content: text.slice(0, 2000),
          // No previews of links in an answer.
          flags: 4,
          // Only the user can be called, never everyone or a role an agent wrote.
          allowed_mentions: { parse: [], users: o.ping && !o.reply ? [this.data.ownerId] : [], replied_user: !!o.ping && !!o.reply },
          ...(o.reply ? { message_reference: { message_id: o.reply, fail_if_not_exists: false } } : {}),
          ...(o.rows?.length ? { components: o.rows } : {}),
        },
        o.files,
        still,
      );
      this.lastSent = Date.now();
      if (this.lastError) {
        this.lastError = undefined;
        this.changed();
      }
      return r.id;
    } catch (e) {
      if (!still()) return undefined;
      if (e instanceof DiscordError && e.code === 10003) this.gone(channel);
      this.fail(e);
      return undefined;
    }
  }

  private edit(channel: string, message: string, text: string, rows: Row[] = []) {
    return this.api('PATCH', `/channels/${channel}/messages/${message}`, { content: text.slice(0, 2000), components: rows, allowed_mentions: { parse: [] } }).catch(() => {});
  }

  private rows(list: { label: string; id?: string; url?: string; style?: number }[]): Row[] {
    const out: Row[] = [];
    list.slice(0, 25).forEach((b, i) => {
      if (i % 5 === 0) out.push({ type: 1, components: [] });
      out.at(-1)!.components.push({ type: 2, style: b.url ? 5 : (b.style ?? 2), label: one(b.label, 78) || '…', ...(b.url ? { url: b.url } : { custom_id: b.id }) });
    });
    return out;
  }

  private key() {
    for (const m of [this.longs, this.picks, this.starts, this.closed, this.pasts] as Map<string, { at: number }>[]) for (const [k, x] of m) if (Date.now() - x.at > KEEP_MS) m.delete(k);
    return randomBytes(8).toString('hex');
  }

  /** A Notify step of a workflow, whole. */
  async workflowMessage(text: string) {
    if (this.data.enabled === false || !this.data.mainId) return;
    const still = this.link();
    let rest = visible(text);
    for (let i = 0; rest && i < 10 && still(); i++) {
      const [head, more] = cutAt(rest, MAX_TEXT);
      await this.post(this.data.mainId, head, { ping: i === 0 });
      rest = more;
    }
  }

  /** What a chat does changed: its buttons go when it no longer asks, and "typing" ends when it no longer works. */
  status(s: HubSession) {
    if (!this.data.guildId) return;
    this.mark(s.id);
    if (s.status !== 'waiting') this.closeAsks(s.id);
    if (s.status !== 'working' && s.status !== 'starting') this.quiet(s.id);
  }

  private closeAsks(chat: string, how = 'Answered.') {
    for (const [k, a] of this.asks) {
      if (a.chat !== chat) continue;
      this.asks.delete(k);
      void this.edit(a.channel, a.message, `${a.text}\n\n${how}`);
    }
  }

  private quiet(chat: string) {
    const a = this.awaiting.get(chat);
    clearInterval(a?.typing);
    if (!a) return;
    a.typing = undefined;
    if (a.note) void this.api('DELETE', `/channels/${a.channel}/messages/${a.note}`).catch(() => {});
    a.note = undefined;
  }

  notify(s: HubSession, kind: PhoneKind, title: string, body: string, appFocused: boolean) {
    if (!this.data.guildId || !this.gw || this.wrong) return;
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
    const still = this.link();
    void this.inLine(s.id, async () => {
      const thread = still() ? await this.threadOf(s) : undefined;
      if (!thread || !still()) return;
      const o = asked && asked.channel === thread ? { reply: asked.message, ping: true, still } : { ping: true, still };
      const call = o.reply ? '' : `\n<@${this.data.ownerId}>`;
      if (kind === 'waiting') return this.askHere(s, thread, body, o, call);
      const lead = kind === 'error' ? '⚠️ It stopped: ' : kind === 'scheduled' ? `**${flat(title)}**\n` : '';
      const text = lead + visible(body);
      const [head, more] = cutAt(text, text.length > MAX_TEXT - 60 ? 1200 : MAX_TEXT);
      if (!more) return void (await this.post(thread, head + call, o));
      const k = this.key();
      const id = await this.post(thread, `${head}\n…${call}`, { ...o, rows: this.rows([{ label: 'Show all', id: `l:${k}` }]) });
      if (id) this.longs.set(k, { text: more, at: Date.now(), message: id });
    }).catch((e) => this.fail(e));
  }

  /** What a chat asks, with a button for each answer when all of the question can be shown. */
  private async askHere(s: HubSession, thread: string, body: string, o: { reply?: string; ping: boolean; still: () => boolean }, call: string) {
    const now = () => this.h.list().find((x) => x.id === s.id);
    const q = await questionOf(this.h, s.id);
    if (q === null) return;
    const replies = this.data.allowReplies !== false;
    if (!q || !replies) {
      await this.post(thread, `🔴 ${cutAt(visible(body), 1500)[0]}${!replies ? '' : (await this.h.locked(s.id)) ? '\n\nAnswer this one in iAgentHub.' : '\n\nAnswer here; a single key such as 1 or y is pressed as it is.'}${call}`, o);
      return;
    }
    const list = q.choices.map((c, i) => `${i + 1}. ${flat(c, 300)}`).join('\n');
    const text = `🔴 **${flat(q.text, 700)}**\n${q.above ? box(q.above) : ''}\n${list}`;
    // Never a button under a question that is not there whole.
    if (text.length > MAX_TEXT || q.above.length >= 3000) {
      await this.post(thread, `🔴 **${flat(q.text, 700)}**\n\nWhat it asks about is too long to show here whole. Look at it in iAgentHub.${call}`, o);
      return;
    }
    const k = this.key();
    const id = await this.post(thread, text + call, { ...o, rows: this.rows(q.choices.map((c, i) => ({ label: `${i + 1}. ${c}`, id: `q:${k}:${i + 1}`, style: i === 0 ? 1 : 2 }))) });
    if (!id) return;
    this.asks.set(k, { chat: s.id, question: q.id, choices: q.choices, channel: thread, message: id, text });
    if (now()?.status !== 'waiting') this.closeAsks(s.id);
  }

  // ---------- requests to approve ----------

  private async placeFor(hubId?: string): Promise<string | undefined> {
    const s = hubId ? this.h.list().find((x) => x.id === hubId) : undefined;
    return (s && (await this.inLine(s.id, () => this.threadOf(s)).catch(() => undefined))) || this.data.mainId;
  }

  private mayAsk(appFocused: boolean) {
    const st = this.state();
    return st.linked && st.enabled && st.approvals && !(st.onlyAway && appFocused);
  }

  /** The bot of now, while the user lets it ask: looked at again right before each sending. */
  private consent(): () => boolean {
    const same = this.link();
    return () => same() && this.data.enabled !== false && this.approvalsOn();
  }

  private async request(id: string, hubId: string | undefined, head: string, body: string, choices: AccessChoice[]) {
    const still = this.consent();
    const channel = await this.placeFor(hubId);
    if (!channel || !still()) return;
    const text = `${head}\n${box(body)}`;
    if (text.length > MAX_APPROVAL) {
      await this.post(channel, `${head}\n\nIt is too long to show here whole (${body.length} characters). Answer it in iAgentHub.\n<@${this.data.ownerId}>`, { ping: true, still });
      return;
    }
    if (!this.h.waits(id)) return;
    const message = await this.post(channel, `${text}\n<@${this.data.ownerId}>`, {
      ping: true,
      still,
      rows: this.rows(PHONE_CHOICES.filter((c) => choices.includes(c.id)).map((c) => ({ label: c.label, id: `a:${id}:${c.id}`, style: c.id === 'once' ? 3 : c.id === 'deny' ? 4 : 2 }))),
    });
    if (!message || !still()) return;
    this.asked.set(id, { channel, message, text });
    // Answered while the message was on its way.
    if (!this.h.waits(id)) void this.closeApproval(id, 'It no longer waits.');
  }

  async askApproval(r: AccessRequest, appFocused: boolean) {
    if (!this.mayAsk(appFocused)) return;
    const what = r.kind === 'ssh' ? 'Runs a command' : r.kind === 'ps' ? 'Runs a PowerShell command' : 'Calls the web API';
    await this.request(
      r.id,
      r.hubId,
      `🔑 **Server: ${flat(r.entryName, 80)}** (${flat(r.host, 120)})\n${what}. Asked by ${flat(r.instance, 60)} (${AGENT_LABEL[asAgent(r.agent)]}).${r.unlisted && !r.inRule ? '\nNot on your list: allowing it also adds it to the list of this agent.' : ''}${r.exact ? '' : '\n30 min allows any command of this chat on this server.'}`,
      r.detail,
      r.exact ? ['once', 'deny'] : ['once', '30m', 'deny'],
    );
  }

  async askChange(a: { id: string; hubId?: string; agent: string; instance: string; tenant: string; what: string; body: string; timed: boolean }, appFocused: boolean) {
    if (!this.mayAsk(appFocused)) return;
    await this.request(
      a.id,
      a.hubId,
      `📈 **iMonitoring change in ${flat(a.tenant, 80)}**\n${flat(a.what, 400)}\nAsked by ${flat(a.instance, 60)} (${AGENT_LABEL[asAgent(a.agent)]}).${a.timed ? '\n30 min lets this chat pause, resume, run checks and acknowledge alarms in this tenant without asking.' : ''}`,
      a.body,
      a.timed ? ['once', '30m', 'deny'] : ['once', 'deny'],
    );
  }

  async closeApproval(id: string, how: AccessChoice | string) {
    const a = this.asked.get(id);
    if (!a) return;
    this.asked.delete(id);
    await this.edit(a.channel, a.message, `${a.text}\n**${choiceDone(how)}**`);
  }

  /** A question of iAgentHub itself with its own buttons (Cross-check), under the same setting as server requests. */
  async askChoice(r: PhoneChoice, appFocused: boolean) {
    if (!this.mayAsk(appFocused)) return;
    const still = this.consent();
    const channel = await this.placeFor(r.hubId);
    if (!channel || !still()) return;
    const head = `**${flat(r.head, 400)}**\n`;
    const text = `${head}${box(cutAt(r.body, MAX_APPROVAL - head.length - 60)[0])}`;
    const entry = { ...r, channel, message: '', text, keep: false };
    const k = this.key();
    this.choices.set(k, entry);
    const id = await this.post(channel, `${text}\n<@${this.data.ownerId}>`, { ping: true, still, rows: this.choiceRows(k, entry) });
    if (!id || !still()) return void this.choices.delete(k);
    entry.message = id;
    if (!this.choices.has(k)) void this.edit(channel, id, `${text}\nIt no longer waits.`);
  }

  private choiceRows(k: string, r: PhoneChoice & { keep: boolean }): Row[] {
    const list = r.choices.map((c, i) => ({ label: c.label, id: `x:${k}:${i}`, style: c.style === 'yes' ? 3 : c.style === 'no' ? 4 : 2 }));
    return this.rows(r.remember ? [...list, { label: `${r.keep ? '☑' : '☐'} Remember for this chat`, id: `x:${k}:keep`, style: 2 }] : list);
  }

  closeChoice(id: string, result: string) {
    for (const [k, r] of this.choices) {
      if (r.id !== id) continue;
      this.choices.delete(k);
      if (r.message) void this.edit(r.channel, r.message, `${r.text}\n**${flat(result, 200)}**`);
    }
  }

  async askOk(r: { runId: string; step: number; workflow: string; message: string; until: number }, appFocused: boolean) {
    if (!this.mayAsk(appFocused) || !this.data.mainId) return;
    const still = this.consent();
    const t = new Date(r.until);
    const head = `**Workflow ${flat(r.workflow, 80)}**, step ${r.step}, waits for your OK until ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}.`;
    const text = `${head}\n${box(r.message)}`;
    const channel = this.data.mainId;
    if (text.length > MAX_APPROVAL) return void (await this.post(channel, `${head}\n\nThe question is too long to show here whole. Answer it in iAgentHub.\n<@${this.data.ownerId}>`, { ping: true, still }));
    const k = this.key();
    const entry = { runId: r.runId, step: r.step, channel, message: '', text };
    this.oks.set(k, entry);
    const id = await this.post(channel, `${text}\n<@${this.data.ownerId}>`, { ping: true, still, rows: this.rows([{ label: 'Approve', id: `w:${k}:yes`, style: 3 }, { label: 'Not approved', id: `w:${k}:no`, style: 4 }]) });
    if (!id || !still()) return void this.oks.delete(k);
    entry.message = id;
    if (!this.oks.has(k)) void this.edit(channel, id, `${text}\nIt no longer waits.`);
  }

  closeOk(runId: string, step: number, result: string) {
    for (const [k, o] of this.oks) {
      if (o.runId !== runId || o.step !== step) continue;
      this.oks.delete(k);
      if (o.message) void this.edit(o.channel, o.message, `${o.text}\n**${flat(result, 200)}**`);
    }
  }

  // ---------- buttons ----------

  private async onButton(i: Interaction) {
    const answer = (type: number, data?: unknown) => this.api('POST', `/interactions/${i.id}/${i.token}/callback`, { type, ...(data ? { data } : {}) }).catch(() => {});
    /** Only the one who pressed sees it. */
    const say = (content: string) => answer(4, { content, flags: 64, allowed_mentions: { parse: [] } });
    if (i.type !== 3) return;
    if (this.wrong || !this.data.guildId || i.guild_id !== this.data.guildId || i.member?.user?.id !== this.data.ownerId) return void (await say('Not allowed.'));
    const [what, k, v] = String(i.data?.custom_id ?? '').split(':');
    const at = i.message?.id;
    const gone = () => say('This no longer waits.');
    const off = () => say('Answering from Discord is turned off in iAgentHub → Settings → Discord.');

    if (what === 'l') {
      const l = this.longs.get(k);
      if (!l || l.message !== at || !i.channel_id) return void (await say('It is not kept any more. Read it in iAgentHub.'));
      this.longs.delete(k);
      await answer(6);
      await this.api('PATCH', `/channels/${i.channel_id}/messages/${at}`, { components: [] }).catch(() => {});
      if (l.text.length > MAX_TEXT * 4) return void (await this.post(i.channel_id, 'The rest is long, so it is in this file.', { files: [{ name: 'answer.md', data: Buffer.from(l.text, 'utf8') }] }));
      for (let rest = l.text; rest; ) {
        const [head, more] = cutAt(rest, MAX_TEXT);
        if (!(await this.post(i.channel_id, head))) return;
        rest = more;
      }
      return;
    }
    if (what === 'a') {
      const a = this.asked.get(k);
      const c = PHONE_CHOICES.find((x) => x.id === v);
      if (!a || !c || a.message !== at) return void (await gone());
      const st = this.state();
      if (!st.enabled || !st.approvals) return void (await say('Turned off in iAgentHub → Settings → Discord.'));
      const ok = this.h.decide(k, c.id);
      await answer(6);
      if (!ok) await this.closeApproval(k, 'It no longer waits.');
      return;
    }
    if (what === 'x') {
      const r = this.choices.get(k);
      if (!r || r.message !== at) return void (await gone());
      const st = this.state();
      if (!st.enabled || !st.approvals) return void (await say('Turned off in iAgentHub → Settings → Discord.'));
      if (v === 'keep' && r.remember) {
        r.keep = !r.keep;
        return void (await answer(7, { components: this.choiceRows(k, r) }));
      }
      const c = /^\d$/.test(v) ? r.choices[Number(v)] : undefined;
      if (!c) return void (await gone());
      const why = this.h.choose ? this.h.choose(r.id, c.id, r.keep) : 'This no longer waits.';
      await answer(6);
      if (why) this.closeChoice(r.id, why);
      return;
    }
    if (what === 'w') {
      const o = this.oks.get(k);
      if (!o || o.message !== at || (v !== 'yes' && v !== 'no')) return void (await gone());
      const st = this.state();
      if (!st.enabled || !st.approvals) return void (await say('Turned off in iAgentHub → Settings → Discord.'));
      const why = this.h.answerOk ? this.h.answerOk(o.runId, o.step, v === 'yes') : 'This no longer waits.';
      await answer(6);
      if (why) this.closeOk(o.runId, o.step, why);
      return;
    }
    if (this.data.allowReplies === false) return void (await off());
    if (what === 'q') {
      const a = this.asks.get(k);
      const n = Number(v);
      if (!a || a.message !== at || !a.choices[n - 1]) return void (await gone());
      await answer(6);
      this.asks.delete(k);
      try {
        await this.h.answerQuestion(a.chat, a.question, n);
        await this.edit(a.channel, a.message, `${a.text}\n\n**You chose: ${flat(a.choices[n - 1], 200)}**`);
        this.waitFor(a.chat, a.channel, a.message);
      } catch (e) {
        await this.edit(a.channel, a.message, `${a.text}\n\nNot answered: ${(e as Error).message}`);
      }
      return;
    }
    if (what === 'p') {
      const p = this.picks.get(k);
      if (!p || p.message !== at || !i.channel_id) return void (await gone());
      const id = v === 'new' || v === 'other' ? '' : p.chats[Number(v)];
      if (id === undefined) return void (await gone());
      this.picks.delete(k);
      await answer(6);
      if (v === 'other') {
        await this.edit(i.channel_id, p.message, 'Another chat.');
        return this.askWho(p.m, p.text);
      }
      if (v === 'new') {
        await this.edit(i.channel_id, p.message, 'A new chat.');
        return this.start(p.m, p.text, undefined, undefined);
      }
      const s = this.h.list().find((x) => x.id === id && x.alive);
      if (!s) return void (await this.edit(i.channel_id, p.message, 'That chat is not running any more.'));
      const thread = await this.inLine(id, () => this.threadOf(s));
      // Its thread shows what was sent from here.
      if (thread) await this.post(thread, `➡️ ${cutAt(visible(p.text) || 'Files', MAX_TEXT)[0]}`);
      await this.edit(i.channel_id, p.message, `Sent to ${thread ? `<#${thread}>` : flat(this.h.name(s))}. The answer comes there.`);
      return this.give(s, p.m, p.text, thread ?? i.channel_id);
    }
    if (what === 'n') {
      const p = this.starts.get(k);
      if (!p || p.message !== at || !i.channel_id) return void (await gone());
      this.starts.delete(k);
      await answer(6);
      await this.edit(i.channel_id, p.message, `A new chat in ${flat(p.folder ? path.basename(p.folder) : 'No project')}.`);
      return this.start(p.m, p.task, p.agent, p.folder);
    }
    if (what === 's') {
      const hit = [...this.awaiting].find(([, a]) => a.note === at);
      if (!hit) return void (await gone());
      await answer(6);
      const channel = hit[1].channel;
      this.quiet(hit[0]);
      return void (await this.post(channel, this.h.stop(hit[0]) ? 'Stopped. It waits for you.' : 'It could not be stopped from here.'));
    }
    if (what === 'h') {
      const l = this.pasts.get(k);
      const channel = i.channel_id;
      if (!l || l.message !== at || !channel) return void (await gone());
      if (l.busy) return void (await say('It is being opened.'));
      if (v !== 'go') {
        if (!pastPress(l, v)) return void (await gone());
        await answer(6);
        return void (await this.edit(channel, at, this.pastText(l), this.pastRows(k, l)));
      }
      const c = l.open === undefined ? undefined : l.all[l.open];
      if (!c || !this.h.openPast) return void (await gone());
      l.busy = true;
      await answer(6);
      const name = flat(pastLabel(c), 200);
      await this.edit(channel, at, `${name}\n\nOpening it again…`);
      try {
        const r = await this.h.openPast(c.key);
        const s = this.h.list().find((x) => x.id === r.id && x.alive);
        if (!s) throw new Error('it did not start. Continue it in iAgentHub.');
        this.pasts.delete(k);
        const thread = await this.inLine(s.id, () => this.threadOf(s)).catch(() => undefined);
        if (thread) await this.post(thread, r.ready ? 'This chat goes on, with all that was said in it. Write here.' : 'This chat is open again, but it asks something first. Look in iAgentHub.');
        return void (await this.edit(channel, at, `${name}\n\nIt is open again${thread ? `: <#${thread}>` : '.'}`));
      } catch (e) {
        l.busy = false;
        return void (await this.edit(channel, at, `${name}\n\nIt could not be opened: ${flat((e as Error).message, 400)}`, this.pastRows(k, l)));
      }
    }
    if (what === 'c') {
      const c = this.closed.get(k);
      if (!c || c.message !== at || !i.channel_id) return void (await gone());
      this.closed.delete(k);
      await answer(6);
      await this.edit(i.channel_id, c.message, 'Opening it again…');
      const up = await this.h.reopen(c.chat).catch(() => false);
      const s = this.h.list().find((x) => x.id === c.chat && x.alive);
      if (!up || !s) return void (await this.edit(i.channel_id, c.message, 'It could not be opened again from here. Continue it in iAgentHub.'));
      await this.edit(i.channel_id, c.message, 'It goes on.');
      return this.give(s, c.m, c.text, i.channel_id);
    }
    await gone();
  }

  // ---------- messages ----------

  /** "Typing" in the thread while the chat works on what was sent from here; its answer comes as a reply. */
  private waitFor(chat: string, channel: string, message: string) {
    this.quiet(chat);
    const type = () => void this.api('POST', `/channels/${channel}/typing`).catch(() => {});
    const since = Date.now();
    const typing = setInterval(() => {
      if (Date.now() - since > 15 * 60_000 || this.awaiting.get(chat)?.typing !== typing) return clearInterval(typing);
      type();
    }, 9000);
    typing.unref?.();
    const entry: { channel: string; message: string; at: number; typing?: NodeJS.Timeout; note?: string } = { channel, message, at: Date.now(), typing };
    this.awaiting.set(chat, entry);
    type();
    // A Stop button while it works; it goes when the chat is done.
    setTimeout(() => {
      const s = this.h.list().find((x) => x.id === chat);
      if (this.awaiting.get(chat) !== entry || !entry.typing || s?.status !== 'working') return;
      void this.post(channel, `🟡 ${AGENT_LABEL[asAgent(s.agent)]} works.`, { rows: this.rows([{ label: 'Stop', id: 's:stop' }]) }).then((id) => {
        if (!id) return;
        if (entry.typing) entry.note = id;
        else void this.api('DELETE', `/channels/${channel}/messages/${id}`).catch(() => {});
      });
    }, 4000).unref?.();
  }

  private async onMessage(m: Message) {
    const d = this.data;
    if (this.wrong || !d.guildId || m.guild_id !== d.guildId || m.author?.id !== d.ownerId || m.author?.bot || m.webhook_id || (m.type !== undefined && m.type !== 0 && m.type !== 19)) return;
    const main = m.channel_id === d.mainId;
    const project = d.projects?.[m.channel_id];
    const chat = Object.entries(d.threads ?? {}).find(([, t]) => t.id === m.channel_id)?.[0];
    // Any other channel of the server is not iAgentHub's.
    if (!main && !project && !chat) return;
    let text = (m.content ?? '').trim();
    if (main) {
      const word = mainWord(text);
      if (word === 'help') return void (await this.post(m.channel_id, HELP));
      if (word === 'list') return this.sendList(m);
      if (word === 'today') return this.long(m.channel_id, await this.h.today().catch(() => 'Today could not be put together.'));
      if (word === 'projects') return this.sendProjects(m);
    }
    if (d.allowReplies === false) return void (await this.post(m.channel_id, 'Answering from Discord is turned off in iAgentHub → Settings → Discord.', { reply: m.id }));
    const voice = text ? undefined : m.attachments?.find((a) => a.duration_secs !== undefined && /^audio\//.test(a.content_type ?? ''));
    if (voice) {
      if (!this.h.dictationReady()) return void (await this.post(m.channel_id, 'To speak here, set up Voice dictation in iAgentHub → Settings → Voice dictation.', { reply: m.id }));
      void this.api('POST', `/channels/${m.channel_id}/typing`).catch(() => {});
      try {
        const type = (voice.content_type ?? 'audio/ogg').split(';')[0];
        const t = await this.h.transcribe(await discordFile(voice.url, 20 * 1024 * 1024), type, `voice.${/mp4|m4a|aac/.test(type) ? 'm4a' : /mpeg/.test(type) ? 'mp3' : /wav/.test(type) ? 'wav' : 'ogg'}`, voice.duration_secs);
        text = t.text.trim();
      } catch (e) {
        return void (await this.post(m.channel_id, `The voice message could not be turned into text: ${(e as Error).message}`, { reply: m.id }));
      }
      if (!text) return void (await this.post(m.channel_id, 'Nothing could be heard in that voice message.', { reply: m.id }));
      // What was heard is always shown, also when it goes at once.
      await this.post(m.channel_id, `🎤 ${cutAt(visible(text), MAX_TEXT)[0]}`, { reply: m.id });
      m = { ...m, content: text, attachments: m.attachments?.filter((a) => a !== voice) };
    }
    if (!text && !m.attachments?.length) return;
    if (main) {
      const old = this.h.past && !m.attachments?.length ? pastWord(text) : undefined;
      if (old && (await this.sendPast(m, old))) return;
    }
    if (chat) {
      const s = this.h.list().find((x) => x.id === chat);
      if (s?.alive) return this.give(s, m, text, m.channel_id);
      return this.offerOpen(chat, s, m, text);
    }
    if (project) {
      if (!project.path) return void (await this.post(m.channel_id, 'This project is on another of your computers, so a new chat can not start from here. Write in the thread of a chat that runs there.', { reply: m.id }));
      if (!fs.existsSync(project.path)) return void (await this.post(m.channel_id, 'The folder of this project is not there any more.', { reply: m.id }));
      const a = /^\s*(claude|codex|gemini)\s*[,:]\s*([\s\S]*)$/i.exec(text);
      return this.start(m, a ? a[2].trim() : text, a ? (a[1].toLowerCase() as AgentKind) : undefined, project.path);
    }
    return this.fromMain(m, text);
  }

  /** The main channel: a new chat said in words, a chat looked for by name, or something for the main conversation. */
  private async fromMain(m: Message, text: string) {
    const ask = this.h.startChat ? parseNewChat(text, this.h.ownLlms?.() ?? [], (await this.h.projects?.().catch(() => [])) ?? []) : null;
    if (ask && 'error' in ask) return void (await this.post(m.channel_id, ask.error, { reply: m.id }));
    if (ask) {
      try {
        if (m.attachments?.length) throw new Error('send files in the channel of the project, or in the thread of a chat.');
        await this.begin(m, !!ask.task, async () => (await this.h.startChat!(ask)).id);
      } catch (e) {
        await this.post(m.channel_id, `The chat was not started: ${(e as Error).message}`, { reply: m.id });
      }
      return;
    }
    if (!m.attachments?.length) {
      const found = likely(this.h, text).found.slice(0, 10);
      if (found.length) return this.showFound(m, text, found);
      if (this.h.main) {
        const type = () => void this.api('POST', `/channels/${m.channel_id}/typing`).catch(() => {});
        type();
        const typing = setInterval(type, 9000);
        const r = await this.h.main(text).catch(() => undefined).finally(() => clearInterval(typing));
        if (r) return this.fromAnswer(m, r);
      }
    }
    return this.askWho(m, text);
  }

  /** What the main conversation says; what it wants to send or start waits for a press. */
  private async fromAnswer(m: Message, r: MainAnswer) {
    m = { ...m, attachments: [] };
    if (r.text) await this.long(m.channel_id, r.text);
    for (const x of r.send) {
      const s = this.h.list().find((y) => y.id === x.chat && y.alive);
      if (s) await this.askWho(m, x.text, s);
    }
    for (const x of r.start) {
      const shown = `A new ${x.agent ? `${AGENT_LABEL[x.agent]} ` : ''}chat in **${flat(x.folder ? path.basename(x.folder) : 'No project')}**:\n${box(x.task)}`;
      if (shown.length > MAX_TEXT) {
        await this.post(m.channel_id, 'The task is too long to show here whole. Start the chat in iAgentHub.', { reply: m.id });
        continue;
      }
      const k = this.key();
      const id = await this.post(m.channel_id, shown, { reply: m.id, rows: this.rows([{ label: 'Start it', id: `n:${k}`, style: 3 }]) });
      if (id) this.starts.set(k, { m, task: x.task, folder: x.folder, agent: x.agent, message: id, at: Date.now() });
    }
  }

  private url(channel: string) {
    return `https://discord.com/channels/${this.data.guildId}/${channel}`;
  }

  private async showFound(m: Message, text: string, found: HubSession[]) {
    const open: { label: string; url: string }[] = [];
    for (const s of found) {
      const t = await this.inLine(s.id, () => this.threadOf(s)).catch(() => undefined);
      if (t) open.push({ label: `${statusMark(s)} ${this.h.name(s)}`, url: this.url(t) });
    }
    const k = this.key();
    const id = await this.post(m.channel_id, open.length === 1 ? 'Tap to open it.' : 'Which one? Tap to open it.', { reply: m.id, rows: this.rows([...open, { label: 'No, it is a message', id: `p:${k}:other` }]) });
    if (id) this.picks.set(k, { m, text, chats: [], message: id, at: Date.now() });
  }

  /** Never guessed: the ones it seems to speak of come first, and the user presses the right one. */
  private async askWho(m: Message, text: string, to?: HubSession) {
    const named = to ? null : pickChat(text, this.h.list().filter((x) => x.managed && x.alive).map((x) => ({ id: x.id, name: this.h.name(x) })));
    const body = named?.body || text;
    const l = likely(this.h, text);
    const chats = to ? [to] : [...l.chats.filter((s) => s.id === named?.id), ...l.chats.filter((s) => s.id !== named?.id)].slice(0, 9);
    const first = !!to || !!named || l.sure;
    const shown = to ? `For **${flat(this.h.name(to))}**:\n${box(body)}` : 'Who is this for?';
    // Never a button under a text that is not there whole.
    if (shown.length > MAX_TEXT) return void (await this.post(m.channel_id, 'The text for that chat is too long to show here whole. Write it in its thread.', { reply: m.id }));
    const k = this.key();
    const rows = this.rows([
      ...chats.map((s, i) => ({ label: `${to ? 'Send to ' : ''}${this.h.name(s)}`, id: `p:${k}:${i}`, style: first && i === 0 ? 1 : 2 })),
      to ? { label: 'Another chat', id: `p:${k}:other` } : { label: 'New chat', id: `p:${k}:new`, style: 3 },
    ]);
    const id = await this.post(m.channel_id, shown, { reply: m.id, rows });
    if (id) this.picks.set(k, { m, text: body, chats: chats.map((s) => s.id), message: id, at: Date.now() });
  }

  /** Files of a message, for as long as the chat takes its copies. */
  private withFiles<T>(m: Message, use: (files: string[]) => Promise<T>): Promise<T> {
    return m.attachments?.length ? staged((dir) => this.fetchFiles(m, dir), use) : use([]);
  }

  private async fetchFiles(m: Message, dir: string): Promise<string[]> {
    const list = (m.attachments ?? []).slice(0, 10);
    const out: string[] = [];
    for (const [i, a] of list.entries()) {
      if (a.size > MAX_FILE) throw new Error(`${one(a.filename, 80)} is larger than 25 MB.`);
      const name = safeName(a.filename, i);
      const to = path.join(dir, out.some((f) => path.basename(f).toLowerCase() === name.toLowerCase()) ? `${i + 1}-${name}` : name);
      await fs.promises.writeFile(to, await discordFile(a.url, MAX_FILE), { mode: 0o600 });
      out.push(to);
    }
    return out;
  }

  private async start(m: Message, task: string, agent: AgentKind | undefined, folder: string | undefined) {
    try {
      await this.begin(m, true, () => this.withFiles(m, (files) => this.h.startIn(folder, agent, task, files)));
    } catch (e) {
      await this.post(m.channel_id, `The chat was not started: ${(e as Error).message}`, { reply: m.id });
    }
  }

  /** Starts a chat and says so. What it answers before its place here is ready is kept, not lost. */
  private async begin(m: Message, task: boolean, go: () => Promise<string>) {
    this.starting++;
    let shown: Promise<void> | undefined;
    try {
      shown = this.started(await go(), m, task);
    } finally {
      if (!--this.starting) this.early.clear();
    }
    await shown;
  }

  private async started(id: string, m: Message, task: boolean) {
    const s = this.h.list().find((x) => x.id === id);
    if (!s) return;
    const early = this.early.get(id);
    this.early.delete(id);
    // It owes an answer from now on, also while its thread is still being made.
    const owes = { channel: '', message: '', at: Date.now() };
    if (task && !(early?.sent && early.kind !== 'waiting')) this.awaiting.set(id, owes);
    const thread = await this.inLine(id, () => this.introduce(s, m, task));
    if (early && !early.sent) return this.notify(s, early.kind, early.title, early.body, false);
    const now = this.h.list().find((x) => x.id === id);
    if (thread && this.awaiting.get(id) === owes && now?.alive && now.status !== 'waiting' && now.status !== 'error') this.waitFor(id, thread, '');
  }

  private async introduce(s: HubSession, m: Message, task: boolean): Promise<string | undefined> {
    // A thread under the user's own message, when it stands in the right channel.
    const p = this.h.projectOf(s);
    const here = p ? this.data.projects?.[m.channel_id]?.path === p.path : m.channel_id === this.data.mainId;
    const thread = await this.threadOf(s, here ? { channel: m.channel_id, message: m.id } : undefined);
    if (!thread) return undefined;
    if (!here) await this.post(m.channel_id, `Started: <#${thread}>`, { reply: m.id });
    await this.post(thread, `${AGENT_LABEL[asAgent(s.agent)]} ${task ? 'is on it. The answer comes here.' : 'is ready. Write here what it should do.'}`);
    return thread;
  }

  private async offerOpen(chat: string, s: HubSession | undefined, m: Message, text: string) {
    if (!s || this.h.where?.(s) || chat.startsWith('rc:')) return void (await this.post(m.channel_id, 'This chat is not there any more. Write in the channel to start a new one.', { reply: m.id }));
    const k = this.key();
    const id = await this.post(m.channel_id, 'This chat is closed. Open it again and send this?', { reply: m.id, rows: this.rows([{ label: 'Open and send', id: `c:${k}`, style: 1 }]) });
    if (id) this.closed.set(k, { chat, m, text, files: [], message: id, at: Date.now() });
  }

  /** What the user wrote goes to exactly this chat. */
  private give(s: HubSession, m: Message, text: string, channel: string): Promise<void> {
    const same = this.link();
    const may = () => same() && this.data.allowReplies !== false;
    return this.inLine(`to:${s.id}`, async () => {
      const no = (why: string) => this.post(channel, why, channel === m.channel_id ? { reply: m.id } : {});
      const x = this.h.list().find((y) => y.id === s.id);
      if (!x?.alive) return void (await no('That chat is not running any more, so nothing was sent.'));
      if (this.h.atShell(x.id)) return void (await no(`${AGENT_LABEL[asAgent(x.agent)]} is not running in this chat any more, so nothing was sent: it would run as a command there. Start it again in iAgentHub with Continue.`));
      if (/^(stop|stani|stopp|halt)$/.test(plain(text)) && !m.attachments?.length && x.status === 'working') {
        await no(this.h.stop(x.id) ? 'Stopped. It waits for you.' : 'It could not be stopped from here.');
        return;
      }
      if (await this.h.locked(x.id)) return void (await no(LOCKED));
      let body = text;
      try {
        if (m.attachments?.length) {
          const paths = await this.withFiles(m, (files) => this.h.giveFiles(x.id, files));
          body = `${text || 'Look at the files I added.'}\n\nFiles I added for this:\n${paths.map((p) => `- ${p}`).join('\n')}`;
        }
      } catch (e) {
        return void (await no(`Nothing was sent: ${(e as Error).message}`));
      }
      const reply = channel === m.channel_id ? m.id : '';
      if (await this.h.locked(x.id)) return void (await no(LOCKED));
      if (x.status === 'waiting') {
        this.waitFor(x.id, channel, reply);
        const how = await this.h.answer(x.id, body, may);
        if (how !== 'sent') {
          this.quiet(x.id);
          this.awaiting.delete(x.id);
          return void (await no(how === 'typed' ? NOT_SENT : NOT_TYPED));
        }
        this.closeAsks(x.id);
        return;
      } else {
        this.waitFor(x.id, channel, reply);
        if (await this.h.say(x.id, body, may)) return;
        this.quiet(x.id);
        this.awaiting.delete(x.id);
        return void (await no('It did not take the message: the text may be in its input, not sent. Look in iAgentHub and press Enter there.'));
      }
    });
  }

  private async long(channel: string, text: string) {
    for (let rest = visible(text), i = 0; rest && i < 6; i++) {
      const [head, more] = cutAt(rest, MAX_TEXT);
      if (!(await this.post(channel, head))) return;
      rest = more;
    }
  }

  private async sendList(m: Message) {
    const alive = inOrder(this.h);
    if (!alive.length) return void (await this.post(m.channel_id, 'No chat is running. Write in the channel of a project to start one, or **new chat: …** here.', { reply: m.id }));
    const lines: string[] = [];
    for (const s of alive.slice(0, 50)) {
      const t = await this.inLine(s.id, () => this.threadOf(s)).catch(() => undefined);
      const on = this.h.where?.(s);
      const doing = s.status === 'working' && s.activity ? `, ${flat(s.activity, 60)}` : s.status === 'waiting' && s.waitingReason ? `, ${flat(s.waitingReason, 60)}` : '';
      lines.push(`${statusMark(s)} ${s.status === 'waiting' ? 'needs you' : s.status === 'idle' ? 'ready' : s.status}${doing} · ${t ? `<#${t}>` : flat(this.h.name(s))} · ${AGENT_LABEL[asAgent(s.agent)]}${on ? ` on ${flat(on, 40)}` : ''}`);
    }
    if (alive.length > 50) lines.push(`… and ${alive.length - 50} more in iAgentHub`);
    await this.long(m.channel_id, lines.join('\n'));
  }

  /** Buttons are small here, so the chats stand in the text with a number. */
  private pastText(l: PastList): string {
    const view = pastView(l);
    return [l.open === undefined ? view.text : view.text.split('\n\n').map((x) => flat(x, 900)).join('\n\n'), view.items.map((x) => `**${Number(x.v.slice(1)) + 1}.** ${flat(x.label, 150)}`).join('\n')].filter(Boolean).join('\n\n').slice(0, 2000);
  }

  private pastRows(k: string, l: PastList): Row[] {
    const view = pastView(l);
    return [
      ...this.rows(view.items.map((x) => ({ label: String(Number(x.v.slice(1)) + 1), id: `h:${k}:${x.v}` }))),
      ...this.rows(view.buttons.map((x) => ({ label: x.label, id: `h:${k}:${x.v}`, ...(x.main ? { style: 1 } : {}) }))),
    ];
  }

  /** False: nothing fits and it may have been meant for the main conversation. */
  private async sendPast(m: Message, w: { find: string; sure: boolean }): Promise<boolean> {
    const all = findPast(await this.h.past!().catch(() => []), w.find);
    if (!all.length) {
      if (w.sure) await this.post(m.channel_id, w.find ? `No closed chat fits "${flat(w.find, 60)}". Send **closed** to see all.` : 'There is no closed chat.', { reply: m.id });
      return w.sure;
    }
    const k = this.key();
    const l: PastList = { all, find: w.find, page: 0 };
    const id = await this.post(m.channel_id, this.pastText(l), { reply: m.id, rows: this.pastRows(k, l) });
    if (id) this.pasts.set(k, { ...l, m, message: id, at: Date.now() });
    return true;
  }

  private async sendProjects(m: Message) {
    const list = (await this.h.projects?.().catch(() => [])) ?? [];
    if (!list.length) return void (await this.post(m.channel_id, 'Your projects folder has no projects yet.', { reply: m.id }));
    const has = Object.entries(this.data.projects ?? {});
    await this.long(m.channel_id, `${list.slice(0, 40).map((p) => { const c = has.find(([, x]) => x.path === p.path)?.[0]; return `- ${c ? `<#${c}>` : flat(p.name)}`; }).join('\n')}\n\n*new chat, project <name>: your text* starts one; its channel is made then.`);
  }
}
